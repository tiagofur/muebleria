/**
 * catalog/entities — reusable library entities: module categories, modules,
 * structures (#108 revision bump), components and agregados.
 */

import {
  bumpStructureRevision,
  duplicateModule as deepCopyModule,
  offerAgregadoKitModels,
  suggestDuplicateCode,
  Agregado,
} from '@granete/domain';
import { GraneteApiError } from '@granete/storage';
import type { ModuleCategory } from '@granete/domain';

import { draftToComponent, draftToModule, draftToStructure } from '../catalogMappers';
import type { CatalogState, CatalogStoreCtx } from './shared';

type EntitiesSlice = Pick<
  CatalogState,
  | 'createCategory'
  | 'updateCategory'
  | 'deleteCategory'
  | 'createModule'
  | 'updateModule'
  | 'deleteModule'
  | 'duplicateModuleById'
  | 'createStructure'
  | 'updateStructure'
  | 'deleteStructure'
  | 'setStructureActive'
  | 'createComponent'
  | 'updateComponent'
  | 'toggleComponentActive'
  | 'createAgregado'
  | 'updateAgregado'
  | 'offerAgregadoKitModels'
  | 'simulateAgregadoRecipe'
  | 'applyAgregadoRecipe'
  | 'deleteAgregado'
>;

export function createEntitiesActions(ctx: CatalogStoreCtx): EntitiesSlice {
  return {
    // --- Categories ---
    createCategory: (draft) => {
      const item: ModuleCategory = {
        id: ctx.newId(),
        name: draft.name.trim(),
        parentId: draft.parentId.trim() || undefined,
        sortOrder: Number(draft.sortOrder) || 0,
      };
      ctx.saveAndToast(
        (c) => ({
          ...c,
          categories: [...(c.categories ?? []), item],
        }),
        `✓ Categoría "${item.name}" creada`,
      );
    },

    updateCategory: (id, draft) => {
      ctx.saveAndToast(
        (cat) => ({
          ...cat,
          categories: (cat.categories ?? []).map((c) =>
            c.id === id
              ? {
                  ...c,
                  name: draft.name.trim(),
                  parentId: draft.parentId.trim() || undefined,
                  sortOrder: Number(draft.sortOrder) || 0,
                }
              : c,
          ),
        }),
        'Categoría actualizada',
      );
    },

    deleteCategory: async (id) => {
      const cats = ctx.get().catalog?.categories ?? [];
      const hasChildren = cats.some((c) => c.parentId === id);
      if (hasChildren) {
        ctx.toast({
          type: 'warning',
          message: 'No se puede eliminar: tiene subcategorías',
        });
        return;
      }
      // #1511: server first (same contract as #1606) — a failed DELETE
      // (412/409/5xx/network) never removes the category only on screen. The
      // server SETs children's category to NULL; the local patch mirrors it.
      const ok = await ctx.hardDeleteOnAuth(`/catalog/categories/${id}`);
      if (!ok) return;
      const saved = await ctx.patchSaved((c) => ({
        ...c,
        categories: (c.categories ?? []).filter((cat) => cat.id !== id),
        modules: c.modules.map((m) =>
          m.categoryId === id ? { ...m, categoryId: undefined } : m,
        ),
      }));
      if (!saved) return;
      ctx.toast({ type: 'info', message: 'Categoría eliminada' });
    },

    // --- Modules ---
    createModule: (draft) => {
      const item = draftToModule(ctx.newId(), draft);
      return ctx.saveAndToast(
        (c) => ({ ...c, modules: [...c.modules, item] }),
        `✓ "${item.code}" creado`,
      );
    },

    updateModule: (id, draft) => {
      return ctx.saveAndToast(
        (c) => ({
          ...c,
          // The draft pipeline doesn't model the server version (#497): keep
          // the loaded one so the edited module stays version-tracked.
          modules: c.modules.map((m) =>
            m.id === id ? { ...draftToModule(id, draft), version: m.version } : m,
          ),
        }),
        '✓ Cambios guardados',
      );
    },

    deleteModule: async (id, onModuleDeleted) => {
      // #1511: server first (same contract as #1606) — a failed DELETE never
      // removes the module only on screen while it survives on the server.
      const ok = await ctx.hardDeleteOnAuth(`/catalog/modules/${id}`);
      if (!ok) return;
      const saved = await ctx.patchSaved((c) => ({
        ...c,
        modules: c.modules.filter((m) => m.id !== id),
      }));
      if (!saved) return;
      onModuleDeleted?.(id);
      ctx.toast({ type: 'info', message: 'Módulo eliminado' });
    },

    duplicateModuleById: (id) => {
      const source = ctx.get().catalog?.modules.find((m) => m.id === id);
      if (!source) return;
      const newCode = suggestDuplicateCode(
        source.code,
        ctx.get().catalog?.modules.map((m) => m.code) ?? [],
      );
      const copy = deepCopyModule(source, {
        newId: ctx.newId(),
        newCode,
        nextNestedId: ctx.newId,
      });
      ctx.saveAndToast(
        (c) => ({ ...c, modules: [...c.modules, copy] }),
        `✓ Duplicado como ${newCode}`,
      );
    },

    // --- Structures ---
    createStructure: (draft) => {
      const item = draftToStructure(ctx.newId(), draft);
      ctx.saveAndToast(
        (c) => ({
          ...c,
          structures: [...(c.structures ?? []), item],
        }),
        `✓ "${item.code}" creado`,
      );
    },

    updateStructure: (id, draft) => {
      ctx.saveAndToast(
        (c) => ({
          ...c,
          structures: (c.structures ?? []).map((s) => {
            if (s.id !== id) return s;
            // #108: editing a structure bumps its revision and pushes an immutable
            // snapshot of the previous revision into history. Quotes that already
            // pinned a prior revision keep resolving to the frozen snapshot.
            const { structure } = bumpStructureRevision(
              s,
              draftToStructure(id, draft),
            );
            return structure;
          }),
        }),
        '✓ Cambios guardados',
      );
    },

    deleteStructure: async (id) => {
      // #1659: server first (contract #1606/#1511) — a refused DELETE never
      // removes the structure only on screen.
      const ok = await ctx.hardDeleteOnAuth(`/catalog/structures/${id}`);
      if (!ok) return;
      const saved = await ctx.patchSaved((c) => ({
        ...c,
        structures: (c.structures ?? []).filter((s) => s.id !== id),
      }));
      if (!saved) return;
      ctx.toast({ type: 'info', message: 'Estructura eliminada' });
    },

    setStructureActive: (id, active) => {
      ctx.saveAndToast(
        (c) => ({
          ...c,
          structures: (c.structures ?? []).map((s) =>
            s.id === id ? { ...s, active } : s,
          ),
        }),
        active ? 'Estructura activada' : 'Estructura desactivada',
        'info',
      );
    },

    // --- Components ---
    createComponent: (draft) => {
      const item = draftToComponent(ctx.newId(), draft);
      return ctx.saveAndToast(
        (c) => ({
          ...c,
          components: [...(c.components ?? []), item],
        }),
        `✓ "${item.code}" creado`,
      );
    },

    updateComponent: (id, draft) => {
      return ctx.saveAndToast(
        (c) => ({
          ...c,
          components: (c.components ?? []).map((comp) =>
            comp.id === id ? draftToComponent(id, draft) : comp,
          ),
        }),
        '✓ Cambios guardados',
      );
    },

    toggleComponentActive: (id) => {
      void ctx.patch((c) => ({
        ...c,
        components: (c.components ?? []).map((comp) =>
          comp.id === id ? { ...comp, active: !comp.active } : comp,
        ),
      }));
    },

    // --- Agregados ---
    createAgregado: (item) => {
      return ctx.saveAndToast(
        (c) => ({
          ...c,
          agregados: [...(c.agregados ?? []), item],
        }),
        `✓ "${item.code}" creado`,
      );
    },

    updateAgregado: (item) => {
      return ctx.saveAndToast(
        (c) => ({
          ...c,
          agregados: (c.agregados ?? []).map((a) => (a.id === item.id ? item : a)),
        }),
        '✓ Cambios guardados',
      );
    },

    // #1435: una sola mutación — modelos, grupo y colocaciones viajan juntos.
    offerAgregadoKitModels: async (req) => {
      const catalog = ctx.get().catalog;
      if (!catalog) throw new Error('El catálogo no está cargado.');
      // El guardado vuelve a ejecutar la mutación sobre el catálogo confirmado:
      // los ids se deciden una vez para que cada pasada cree lo mismo.
      const ids: string[] = [];
      const apply = (c: typeof catalog) => {
        let next = 0;
        return offerAgregadoKitModels(c, req, () => {
          ids[next] ??= ctx.newId();
          return ids[next++]!;
        });
      };
      // Un pedido inválido falla acá, antes de encolar el guardado.
      apply(catalog);
      await ctx.saveAndToast(
        apply,
        '✓ Modelos listos para elegir en cada mueble',
      );
    },

    // #1369: dry-run de cambio de receta — el backend resuelve y clasifica; nunca muta.
    simulateAgregadoRecipe: async (req) => {
      const sim = ctx.deps.simulateAgregadoRecipeChange;
      if (!sim) {
        return { ok: false, kind: 'invalid', message: 'La simulación de receta no está disponible en esta sesión.' };
      }
      try {
        const response = await sim(req.id, {
          candidate: req.candidate,
          params: req.params,
          variantSelections: req.variantSelections,
        });
        return { ok: true, response };
      } catch (err) {
        // Mismo patrón que el apply: copy en español por tipo de error; el
        // mensaje crudo del servidor (inglés) no va al banner salvo como
        // detalle secundario del 422, que dice POR QUÉ la candidata no vale.
        if (err instanceof GraneteApiError) {
          if (err.status === 404) {
            return { ok: false, kind: 'invalid', message: 'El agregado ya no existe. Recargá el catálogo.' };
          }
          if (err.status === 422) {
            return {
              ok: false,
              kind: 'invalid',
              message: `La receta candidata no es válida. ${err.payload.message}`,
            };
          }
          return { ok: false, kind: 'invalid', message: 'No se pudo simular el cambio. Probá de nuevo.' };
        }
        return { ok: false, kind: 'network', message: 'Sin conexión. Revisá tu conexión e intentá de nuevo.' };
      }
    },

    // #1369: aplicar la candidata con el If-Match de la simulación; 412 stale
    // ⇒ conflicto y re-simular. El PUT ya persistió: el estado local se
    // actualiza sin re-persistir.
    applyAgregadoRecipe: async (req) => {
      const apply = ctx.deps.applyAgregadoRecipe;
      if (!apply) {
        return { ok: false, kind: 'network', message: 'La aplicación de receta no está disponible en esta sesión.' };
      }
      let applied: Agregado;
      try {
        applied = await apply(req.id, req.expectedVersion, req.candidate);
      } catch (err) {
        if (err instanceof GraneteApiError) {
          if (err.status === 412 || err.status === 409) {
            return { ok: false, kind: 'conflict', message: 'Otra persona modificó esta receta mientras la revisabas. No se aplicó ningún cambio.' };
          }
          if (err.status === 404) {
            return { ok: false, kind: 'not_found', message: 'El agregado ya no existe en el servidor.' };
          }
          return { ok: false, kind: 'network', message: err.payload.message };
        }
        return { ok: false, kind: 'network', message: 'Se cortó la conexión al aplicar. El agregado quedó como estaba.' };
      }
      const st = ctx.get();
      if (st.catalog) {
        ctx.set({
          catalog: {
            ...st.catalog,
            agregados: (st.catalog.agregados ?? []).map((a) => (a.id === applied.id ? applied : a)),
          },
        });
      }
      ctx.toast({ type: 'success', message: `✓ Receta de "${applied.code}" actualizada` });
      return { ok: true, applied };
    },

    deleteAgregado: async (id) => {
      // #1659: server first (contract #1606/#1511) — a refused DELETE never
      // removes the agregado only on screen.
      const ok = await ctx.hardDeleteOnAuth(`/catalog/agregados/${id}`);
      if (!ok) return;
      const saved = await ctx.patchSaved((c) => ({
        ...c,
        agregados: (c.agregados ?? []).filter((a) => a.id !== id),
      }));
      if (!saved) return;
      ctx.toast({ type: 'info', message: 'Agregado eliminado' });
    },
  };
}
