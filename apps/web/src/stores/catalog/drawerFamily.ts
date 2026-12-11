/**
 * #1633 «Editar familia» — acciones del catálogo para editar una familia de
 * cajón existente. Con sesión: UNA transacción del servidor (If-Match del
 * ensamble); un 412 vuelve como `stale` para que la UI ofrezca «Recargar» sin
 * perder lo escrito. Sin servidor: la misma edición, local.
 */

import { applyDrawerFamilyEdit, type Catalog, type DrawerFamilyEdit } from '@granete/domain';
import { GraneteApiError } from '@granete/storage';

import type { CatalogStoreCtx, EditDrawerFamilyResult } from './shared';

export type DrawerFamilySlice = {
  readonly editDrawerFamily: (edit: DrawerFamilyEdit) => Promise<EditDrawerFamilyResult>;
  readonly refreshDrawerFamily: (agregadoId: string) => Promise<void>;
};

const STALE_MESSAGE = 'La familia cambió mientras editabas.';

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
