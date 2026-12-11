/**
 * #1633 «Editar familia» — acciones del catálogo para editar una familia de
 * cajón existente. Con sesión: UNA transacción del servidor (If-Match del
 * ensamble); un 412 vuelve como `stale` para que la UI ofrezca «Recargar» sin
 * perder lo escrito. Sin servidor: la misma edición, local.
 */

import { applyDrawerFamilyEdit, removeDrawerFamilyHeight, type Catalog, type DrawerFamilyEdit } from '@granete/domain';
import { GraneteApiError } from '@granete/storage';

import type {
  CatalogStoreCtx,
  DrawerFamilyHeightRemovalCheck,
  EditDrawerFamilyResult,
  RemoveDrawerFamilyHeightResult,
} from './shared';

export type DrawerFamilySlice = {
  readonly editDrawerFamily: (edit: DrawerFamilyEdit) => Promise<EditDrawerFamilyResult>;
  readonly refreshDrawerFamily: (agregadoId: string) => Promise<void>;
  readonly checkDrawerFamilyHeightRemoval: (agregadoId: string, kitHardwareId: string) => Promise<DrawerFamilyHeightRemovalCheck>;
  readonly removeDrawerFamilyHeight: (agregadoId: string, kitHardwareId: string) => Promise<RemoveDrawerFamilyHeightResult>;
};

const STALE_MESSAGE = 'La familia cambió mientras editabas.';
const LAST_HEIGHT_MESSAGE = 'Es la única altura de la familia: desactivala en vez de quitarla.';

/**
 * El catálogo sin la altura: la variante sale del ensamble y se borran el
 * juego, sus partes y los selectores que lo usan (los insertos se conservan).
 */
function withoutHeight(catalog: Catalog, agregadoId: string, kitHardwareId: string, externalHeight?: number): Catalog {
  return {
    ...catalog,
    hardware: (catalog.hardware ?? []).filter((h) => h.id !== kitHardwareId && h.kitHardwareId !== kitHardwareId),
    optionGroups: (catalog.optionGroups ?? [])
      .filter((g) => g.kitHardwareId !== kitHardwareId)
      .map((g) => ({ ...g, optionIds: g.optionIds.filter((id) => id !== kitHardwareId) })),
    agregados: (catalog.agregados ?? []).map((a) => {
      if (a.id !== agregadoId) return a;
      const r = removeDrawerFamilyHeight(a, kitHardwareId);
      if (!('agregado' in r)) return a;
      return externalHeight !== undefined && r.agregado.externalDims
        ? { ...r.agregado, externalDims: { ...r.agregado.externalDims, height: externalHeight } }
        : r.agregado;
    }),
  };
}

/** El catálogo con la familia editada y los precios de sus juegos. */
function mergeEdit(catalog: Catalog, edit: DrawerFamilyEdit, externalHeight?: number): Catalog {
  const prices = new Map(edit.heights.map((h) => [h.kitHardwareId, h.kitCostPerUnit] as const));
  return {
    ...catalog,
    hardware: (catalog.hardware ?? []).map((h) =>
      prices.has(h.id) && prices.get(h.id) !== h.costPerUnit ? { ...h, costPerUnit: prices.get(h.id)! } : h,
    ),
    agregados: (catalog.agregados ?? []).map((a) => {
      if (a.id !== edit.agregadoId) return a;
      const next = applyDrawerFamilyEdit(a, edit) ?? a;
      return externalHeight !== undefined && next.externalDims
        ? { ...next, externalDims: { ...next.externalDims, height: externalHeight } }
        : next;
    }),
  };
}

export function createDrawerFamilyActions(ctx: CatalogStoreCtx): DrawerFamilySlice {
  return {
    editDrawerFamily: async (edit) => {
      const catalog = ctx.get().catalog;
      if (!catalog) throw new Error('El catálogo no está cargado.');
      const agregado = (catalog.agregados ?? []).find((a) => a.id === edit.agregadoId);
      if (!agregado) throw new Error('La familia ya no existe.');
      // Misma regla que el servidor: sólo las alturas de la familia.
      if (!applyDrawerFamilyEdit(agregado, edit)) {
        return { status: 'stale', message: STALE_MESSAGE };
      }

      const serverApply = ctx.deps.updateHardwareKitSystem;
      if (serverApply && ctx.deps.getSession() === 'auth') {
        try {
          const updated = await serverApply(edit.agregadoId, {
            name: edit.name,
            drawer_system: {
              ...(edit.brand ? { brand: edit.brand } : {}),
              ...(edit.line ? { line: edit.line } : {}),
            },
            heights: edit.heights.map((h) => ({
              kit_hardware_id: h.kitHardwareId,
              label: h.label,
              nominalDimensionMm: h.khMinMm,
              ...(h.backHeightMm !== undefined ? { backHeightMm: h.backHeightMm } : {}),
              cost_per_unit: h.kitCostPerUnit,
            })),
          });
          // El estado local adopta lo que el servidor ya persistió.
          const current = ctx.get().catalog;
          if (current) ctx.set({ catalog: mergeEdit(current, edit, updated.height_mm) });
        } catch (err) {
          if (
            err instanceof GraneteApiError &&
            (err.status === 412 || (err.payload.code as string) === 'HARDWARE_KIT_SYSTEM_HEIGHTS_MISMATCH')
          ) {
            return { status: 'stale', message: STALE_MESSAGE };
          }
          throw err;
        }
        ctx.toast({ type: 'success', message: `✓ Familia ${edit.name} guardada` });
        return { status: 'saved' };
      }

      // Guest (sin servidor): la misma edición, local.
      await ctx.saveAndToast((c) => mergeEdit(c, edit), `✓ Familia ${edit.name} guardada`);
      return { status: 'saved' };
    },

    checkDrawerFamilyHeightRemoval: async (agregadoId, kitHardwareId) => {
      const catalog = ctx.get().catalog;
      const agregado = (catalog?.agregados ?? []).find((a) => a.id === agregadoId);
      if (!agregado) return { removable: false, reason: 'La familia ya no existe.' };
      const local = removeDrawerFamilyHeight(agregado, kitHardwareId);
      if ('error' in local) {
        return { removable: false, reason: local.error === 'last' ? LAST_HEIGHT_MESSAGE : STALE_MESSAGE };
      }
      const check = ctx.deps.checkHardwareKitSystemHeightRemoval;
      if (!check || ctx.deps.getSession() !== 'auth') return { removable: true };
      const verdict = await check(agregadoId, kitHardwareId);
      return verdict.reason !== undefined
        ? { removable: verdict.removable, reason: verdict.reason }
        : { removable: verdict.removable };
    },

    removeDrawerFamilyHeight: async (agregadoId, kitHardwareId) => {
      const catalog = ctx.get().catalog;
      if (!catalog) throw new Error('El catálogo no está cargado.');
      const agregado = (catalog.agregados ?? []).find((a) => a.id === agregadoId);
      if (!agregado) throw new Error('La familia ya no existe.');
      const local = removeDrawerFamilyHeight(agregado, kitHardwareId);
      if ('error' in local) {
        return local.error === 'last'
          ? { status: 'blocked', message: LAST_HEIGHT_MESSAGE }
          : { status: 'stale', message: STALE_MESSAGE };
      }
      const label = (agregado.variantSets ?? [])
        .flatMap((vs) => vs.variants)
        .find((v) => (v.commercialKitHardwareId || v.hardwareId) === kitHardwareId)?.label;

      const serverRemove = ctx.deps.removeHardwareKitSystemHeight;
      if (serverRemove && ctx.deps.getSession() === 'auth') {
        try {
          const removed = await serverRemove(agregadoId, kitHardwareId);
          const current = ctx.get().catalog;
          if (current) ctx.set({ catalog: withoutHeight(current, agregadoId, kitHardwareId, removed.height_mm) });
        } catch (err) {
          if (err instanceof GraneteApiError) {
            const code = err.payload.code as string;
            if (err.status === 412 || code === 'HARDWARE_KIT_SYSTEM_HEIGHTS_MISMATCH') {
              return { status: 'stale', message: STALE_MESSAGE };
            }
            if (code === 'HARDWARE_KIT_SYSTEM_HEIGHT_IN_USE' || code === 'HARDWARE_KIT_SYSTEM_LAST_HEIGHT') {
              return { status: 'blocked', message: err.payload.message };
            }
          }
          throw err;
        }
        ctx.toast({ type: 'success', message: `✓ Altura${label ? ` ${label}` : ''} quitada` });
        return { status: 'removed' };
      }

      // Guest (sin servidor): la misma baja, local.
      await ctx.saveAndToast((c) => withoutHeight(c, agregadoId, kitHardwareId), `✓ Altura${label ? ` ${label}` : ''} quitada`);
      return { status: 'removed' };
    },

    refreshDrawerFamily: async (agregadoId) => {
      const refresh = ctx.deps.refreshHardwareKitSystem;
      if (!refresh || ctx.deps.getSession() !== 'auth') return;
      const { agregado, kits } = await refresh(agregadoId);
      const current = ctx.get().catalog;
      if (!current) return;
      const fresh = new Map(kits.map((k) => [k.id, k] as const));
      ctx.set({
        catalog: {
          ...current,
          hardware: (current.hardware ?? []).map((h) => fresh.get(h.id) ?? h),
          agregados: (current.agregados ?? []).map((a) => (a.id === agregadoId ? agregado : a)),
        },
      });
    },
  };
}
