/**
 * catalog/shared — types + infrastructure shared by every catalog domain
 * slice (F117 split of the former monolithic catalogStore.ts).
 *
 * Domain slices (materials.ts, edges.ts, …) receive a CatalogStoreCtx and
 * return their portion of the zustand state. The public API of the store is
 * unchanged — see catalogStore.ts (combinator + singleton).
 */

import { CatalogEntityDeletedError, GraneteApiError, ModuleVersionUnknownError, type WorkshopKitTemplateRow } from '@granete/storage';
import { useWorkspaceStore } from '../workspaceStore';
import { notifyCatalogMutated } from '../../crossTabSync';
import { trackUnsavedWrite } from '../../unsavedWork';

import type {
  Agregado,
  AmbientCategory,
  AmbientMaterial,
  Catalog,
  Component,
  Customer,
  EdgeBand,
  Hardware,
  HardwareKitCreateRequest,
  HardwareKitResult,
  MaterialBoard,
  Module,
  ModuleCategory,
  OfferAgregadoKitModelsRequest,
  OptionGroup,
  Structure,
  RecipeChangeSimulationResponse,
  HardwareVisualAssetBinding,
} from '@granete/domain';
import {
  type ComponentDraft,
  type CustomerDraft,
  type EdgeDraft,
  type HardwareDraft,
  type MaterialDraft,
  type ModuleDraft,
  type OptionGroupDraft,
  type StructureDraft,
  type CategoryDraft,
  type AmbientMaterialDraft,
  type RecipeApplyResult,
  type RecipeSimRequest,
  type RecipeSimResult,
} from '@granete/ui';

/**
 * Toast callback signature. catalogStore no longer accepts toast as a dep
 * (F064) — it reads it from uiStore via getUiStoreState().
 */
export type ToastFn = (input: {
  readonly type: 'success' | 'info' | 'warning' | 'error';
  readonly message: string;
}) => void;

/**
 * #1369 — resultados del flujo de cambio de receta. La definición vive en el
 * modal (@granete/ui): el store mapea el transporte a ESA forma, por eso se
 * re-exporta en vez de duplicarla acá.
 */
export type { RecipeApplyResult, RecipeSimRequest, RecipeSimResult };

export interface ApiCatalogDeps {
  readonly simulateAgregadoRecipeChange: (
    id: string,
    req: {
      readonly candidate: Agregado;
      readonly params?: { readonly widthMm: number; readonly depthMm: number; readonly heightMm: number };
      readonly variantSelections?: Record<string, number>;
    },
  ) => Promise<RecipeChangeSimulationResponse>;
  readonly applyAgregadoRecipe: (id: string, expectedVersion: number, agregado: Agregado) => Promise<Agregado>;
  /**
   * #1553 — alta transaccional del sistema generador (M4): el plan
   * materializado se aplica en UNA transacción server-side. Shape
   * estructural del contrato (yaml HardwareKitSystemCreateRequest /
   * HardwareKitSystemCreated); la respuesta llega validada por el parser
   * fail-closed del repositorio.
   */
  /** #1625: añadir una altura a un sistema de cajones existente (contrato generado). */
  readonly addHardwareKitSystemHeight?: (
    agregadoId: string,
    req: import('@granete/storage').HardwareKitSystemHeightAddRequest,
  ) => Promise<import('@granete/storage').HardwareKitSystemHeightAdded>;
  /** #1633 «Editar familia»: identidad y alturas existentes, en una transacción. */
  readonly updateHardwareKitSystem?: (
    agregadoId: string,
    req: import('@granete/storage').HardwareKitSystemUpdateRequest,
  ) => Promise<import('@granete/storage').HardwareKitSystemUpdated>;
  /** #1633 «Quitar altura»: veredicto previo (se puede / razón). */
  readonly checkHardwareKitSystemHeightRemoval?: (
    agregadoId: string,
    kitHardwareId: string,
  ) => Promise<import('@granete/storage').HardwareKitSystemHeightRemovalCheck>;
  /** #1633 «Quitar altura»: variante, juego y selector, en una transacción. */
  readonly removeHardwareKitSystemHeight?: (
    agregadoId: string,
    kitHardwareId: string,
  ) => Promise<import('@granete/storage').HardwareKitSystemHeightRemoved>;
  /** #1633: relee una familia (ensamble + juegos) tras un 412. */
  readonly refreshHardwareKitSystem?: (
    agregadoId: string,
  ) => Promise<{ readonly agregado: Agregado; readonly kits: readonly import('@granete/domain').Hardware[] }>;
  readonly createHardwareKitSystem?: (req: {
    readonly expected_existing_codes: readonly string[];
    readonly hardware: readonly {
      readonly id: string;
      readonly code: string;
      readonly name: string;
      readonly unit: 'set' | 'piece';
      readonly cost_per_unit: number;
      readonly active: boolean;
      readonly preview_shape?: string | null;
      readonly notes?: string | null;
      readonly kit_hardware_id?: string | null;
      readonly pieces?: readonly {
        readonly anchor: 'left' | 'right' | 'center';
        readonly asset?: { readonly assetId: string; readonly assetRevisionId: string };
        /** #1596: offsets explícitos (mostrado = guardado). */
        readonly offsetMm?: { readonly x: number; readonly y: number; readonly z: number };
      }[];
      /** #1596: la declaración de movimiento que el motor ya lee (DesignParts). */
      readonly design_parts?: readonly {
        readonly component_name: string;
        readonly actor_membership: 'body' | 'actor:drawer' | 'actor:door';
        readonly label?: string | null;
        readonly finish_key?: string | null;
      }[];
    }[];
    readonly agregado: {
      readonly id: string;
      readonly code: string;
      readonly name: string;
      readonly active: boolean;
      readonly width_mm: number;
      readonly height_mm: number;
      readonly depth_mm: number;
      readonly commercial_kit_hardware_id: string;
      readonly presentation_motion?: Record<string, unknown> | null;
      readonly variant_sets: readonly {
        readonly id: string;
        readonly dimension: 'width' | 'height' | 'depth';
        readonly variants: readonly {
          readonly nominalDimensionMm: number;
          readonly hardwareId: string;
          readonly commercialKitHardwareId?: string | null;
          /** #1633: etiqueta libre de la altura. */
          readonly label?: string;
          /** #1633: altura de la trasera (mm), informativa. */
          readonly backHeightMm?: number;
        }[];
      }[];
      /** #1633: marcador de familia de cajón. */
      readonly drawer_system?: { readonly brand?: string; readonly line?: string };
    };
    readonly option_group?: {
      readonly id: string;
      readonly code: string;
      readonly name: string;
      readonly kind: 'hardware';
      readonly required: boolean;
      readonly option_ids: readonly string[];
      readonly kit_hardware_id: string;
    } | null;
    /** #1633: un selector de insertos por altura (excluyente con option_group). */
    readonly option_groups?: readonly {
      readonly id: string;
      readonly code: string;
      readonly name: string;
      readonly kind: 'hardware';
      readonly required: boolean;
      readonly option_ids: readonly string[];
      readonly kit_hardware_id: string;
      readonly default_choice?: 'first_active' | 'none';
    }[];
    /** #1596 decisión 9: elegibilidad del ensamble en la misma transacción. */
    readonly eligibility_group?: {
      readonly existing_group_id?: string;
      readonly id?: string;
      readonly code?: string;
      readonly name?: string;
    } | null;
  }) => Promise<{
    readonly created_codes: readonly string[];
    readonly reused_codes: readonly string[];
    readonly agregado_id: string;
    readonly agregado_code: string;
    readonly variant_set_ids: readonly string[];
  }>;
}

/** #1596 alcance 10: una altura nueva para un sistema EXISTENTE (decisión 8). */
/** #1633: resultado de «Editar familia»; los demás errores se lanzan. */
/** #1633 «Quitar altura»: veredicto previo. */
export type DrawerFamilyHeightRemovalCheck = { readonly removable: boolean; readonly reason?: string };
/** #1633 «Quitar altura»: `blocked` = algo la usa; `stale` = la familia cambió. */
export type RemoveDrawerFamilyHeightResult =
  | { readonly status: 'removed' }
  | { readonly status: 'stale'; readonly message: string }
  | { readonly status: 'blocked'; readonly message: string };
export type EditDrawerFamilyResult = { readonly status: 'saved' } | { readonly status: 'stale'; readonly message: string };

export interface AddSystemHeightRequest {
  /** Ensamble del sistema (code *-CAJON con variant set height). */
  readonly agregadoId: string;
  readonly heightCode: string; // #1633: etiqueta de altura
    /** #1633: altura interior mínima de la altura nueva (dato, no la tabla Blum). */
    readonly khMinMm: number;
  /** #1633: altura de la trasera (mm), opcional e informativa. */
  readonly backHeightMm?: number;
  readonly kitCostPerUnit: number;
  readonly widthMm: number;
  readonly depthMm: number;
  /** Uploads: clave `${kitCode}:${hand}:${partCode}` → binding. */
  readonly designs?: Record<string, HardwareVisualAssetBinding>;
  /** #1596 decisión 9: por si el ensamble aún no está en ningún grupo. */
  readonly eligibilityGroup?: import('@granete/domain').HardwareKitSystemEligibilityRequest;
  /**
   * #1625: insertos de la altura (sólo E, igual que el asistente): cada uno
   * nace como par con «Al abrir» y desfases explícitos, y entra al selector
   * vinculado al juego nuevo. Uploads: clave `${insertoCode}:${anchor}`.
   */
  readonly insertos?: readonly import('@granete/domain').HardwareKitSystemAccessory[];
}

export interface RecipeChangeActions {
  readonly simulate: (req: RecipeSimRequest) => Promise<RecipeSimResult>;
  readonly apply: (req: {
    readonly id: string;
    readonly expectedVersion: number;
    readonly candidate: Agregado;
  }) => Promise<RecipeApplyResult>;
}


export interface CatalogStoreDeps {
  /** Generates UUIDs for new entities. Default: crypto.randomUUID. */
  readonly newId?: () => string;
  /** Persists catalog changes (fire-and-forget OK). */
  readonly saveCatalog: (catalog: Catalog) => Promise<void>;
  /** Reads auth token for media helpers. */
  readonly getAuthToken: () => string | null;
  /** Reads session for hard-delete backend call gate. */
  readonly getSession: () => 'guest' | 'auth' | null;
  /** Reads draft projects count for #138 alert. */
  readonly getDraftProjectsCount: () => number;
  /** Fetch impl for catalog hard-delete (structures, option groups, modules, categories). */
  readonly fetchImpl?: typeof fetch;
  /**
   * #1659: last server-confirmed version of a catalog entity (repository
   * If-Match cache). The domain copy of `version` is not refreshed after a
   * save, so deletes that pin a version read it from here.
   */
  readonly getKnownEntityVersion?: (family: string, id: string) => number | undefined;
  /** #1615: forget cached versions of entities the server changed as a side effect. */
  readonly forgetEntityVersions?: (family: string, ids: readonly string[]) => void;
  /** Base URL of the backend API. */
  readonly baseUrl: string;
  /** #1369: dry-run de cambio de receta de un agregado (backend dry-run, sin mutar). */
  readonly simulateAgregadoRecipeChange?: ApiCatalogDeps['simulateAgregadoRecipeChange'];
  /** #1369: aplicar la receta candidata con If-Match (PUT por entidad, #443). */
  readonly applyAgregadoRecipe?: ApiCatalogDeps['applyAgregadoRecipe'];
  /** #1553: alta transaccional del sistema generador en el servidor. */
  readonly createHardwareKitSystem?: ApiCatalogDeps['createHardwareKitSystem'];
  /** #1625: añadir una altura a un sistema, en una transacción del servidor. */
  readonly addHardwareKitSystemHeight?: ApiCatalogDeps['addHardwareKitSystemHeight'];
  /** #1633 «Editar familia» (servidor). */
  readonly updateHardwareKitSystem?: ApiCatalogDeps['updateHardwareKitSystem'];
  /** #1633 «Quitar altura» (servidor). */
  readonly checkHardwareKitSystemHeightRemoval?: ApiCatalogDeps['checkHardwareKitSystemHeightRemoval'];
  readonly removeHardwareKitSystemHeight?: ApiCatalogDeps['removeHardwareKitSystemHeight'];
  /** #1633: relectura de una familia tras un 412. */
  readonly refreshHardwareKitSystem?: ApiCatalogDeps['refreshHardwareKitSystem'];
}

export interface CatalogState {
  readonly catalog: Catalog | null;

  // --- Lifecycle ---
  readonly setCatalog: (catalog: Catalog | null) => void;

  // --- Materials ---
  /** K1 #1032: settle promises so screens can await the save. */
  readonly createMaterial: (draft: MaterialDraft) => Promise<void>;
  readonly updateMaterial: (id: string, draft: MaterialDraft) => Promise<void>;
  readonly setMaterialActive: (id: string, active: boolean) => void;
  readonly createMaterialCategory: (draft: CategoryDraft) => void;
  readonly updateMaterialCategory: (id: string, draft: CategoryDraft) => void;
  /** Auth: also DELETE /catalog/material-categories/{id}. */
  readonly deleteMaterialCategory: (id: string) => Promise<void>;

  // --- Edges ---
  /** K1 #1032: settles when the save landed; resolves with the created id. */
  readonly createEdge: (draft: EdgeDraft) => Promise<string>;
  readonly updateEdge: (id: string, draft: EdgeDraft) => Promise<void>;
  readonly setEdgeActive: (id: string, active: boolean) => void;

  // --- Hardware ---
  /** #1596: resuelve con el id creado (el alta de inserto lo necesita). */
  readonly createHardware: (draft: HardwareDraft) => Promise<string>;
  /**
   * #1596 alcance 3: alta de inserto para un juego existente en UNA
   * mutación — herraje + selector del juego (creado si falta) + opción.
   */
  readonly createInsertoForKit: (
    draft: HardwareDraft,
    kitId: string,
    selectorName?: string,
  ) => Promise<string>;
  readonly updateHardware: (id: string, draft: HardwareDraft) => Promise<void>;
  readonly setHardwareActive: (id: string, active: boolean) => Promise<void>;
  /** #1615: physical delete (auth: DELETE under If-Match; guest: local). */
  readonly deleteHardware: (id: string, options?: { readonly deleteParts?: boolean }) => Promise<void>;
  // #1507: subgrupos de herrajes (mismo patrón que los tableros F142).
  readonly createHardwareCategory: (draft: CategoryDraft) => void;
  readonly updateHardwareCategory: (id: string, draft: CategoryDraft) => void;
  readonly deleteHardwareCategory: (id: string) => Promise<void>;
  /** #1546 M4: sistema generador de cajones. */
  readonly createHardwareKitSystem: (
    req: import('@granete/domain').HardwareKitSystemCreateRequest,
  ) => Promise<import('@granete/domain').HardwareKitResult>;
  /** #1596 alcance 10: altura faltante para un sistema existente. */
  readonly addSystemHeight: (req: AddSystemHeightRequest) => Promise<{ readonly kitCode: string; readonly agregadoCode: string }>;
  /** #1633 «Editar familia»: 'stale' si otro guardó la familia (412). */
  readonly editDrawerFamily: (edit: import('@granete/domain').DrawerFamilyEdit) => Promise<EditDrawerFamilyResult>;
  /** #1633: trae la familia fresca del servidor (botón «Recargar» del 412). */
  readonly refreshDrawerFamily: (agregadoId: string) => Promise<void>;
  /** #1633 «Quitar altura»: ¿se puede? (en guest siempre; sin cotizaciones que lo impidan). */
  readonly checkDrawerFamilyHeightRemoval: (agregadoId: string, kitHardwareId: string) => Promise<DrawerFamilyHeightRemovalCheck>;
  /** #1633 «Quitar altura»: quita variante, juego y selector. */
  readonly removeDrawerFamilyHeight: (agregadoId: string, kitHardwareId: string) => Promise<RemoveDrawerFamilyHeightResult>;

  // --- Ambient materials (presentation-only: finishes & scene textures) ---
  /** K1 #1032: settle promises so screens can await the save. */
  readonly createAmbientMaterial: (draft: AmbientMaterialDraft) => Promise<void>;
  readonly updateAmbientMaterial: (id: string, draft: AmbientMaterialDraft) => Promise<void>;
  readonly setAmbientMaterialActive: (id: string, active: boolean) => void;
  readonly createAmbientCategory: (draft: CategoryDraft) => void;
  readonly updateAmbientCategory: (id: string, draft: CategoryDraft) => void;
  /** Auth: also DELETE /catalog/ambient-categories/{id}. */
  readonly deleteAmbientCategory: (id: string) => Promise<void>;

  // --- Option groups ---
  readonly createOptionGroup: (draft: OptionGroupDraft) => void;
  readonly updateOptionGroup: (id: string, draft: OptionGroupDraft) => void;
  /** Auth: also DELETE /catalog/option-groups/{id} so the row does not reappear on refresh. */
  readonly deleteOptionGroup: (id: string) => Promise<void>;

  // --- Categories ---
  readonly createCategory: (draft: CategoryDraft) => void;
  readonly updateCategory: (id: string, draft: CategoryDraft) => void;
  /** Auth: also DELETE /catalog/categories/{id}. */
  readonly deleteCategory: (id: string) => Promise<void>;

  // --- Modules ---
  // The save promise resolves after the server accepts the write (or rejects
  // with the typed failure — e.g. #497 stale VERSION_CONFLICT) so callers can
  // react beyond the shared toast.
  readonly createModule: (draft: ModuleDraft) => Promise<void>;
  readonly updateModule: (id: string, draft: ModuleDraft) => Promise<void>;
  /** Auth: also DELETE /catalog/modules/{id}. */
  readonly deleteModule: (
    id: string,
    onModuleDeleted?: (id: string) => void,
  ) => Promise<void>;
  readonly duplicateModuleById: (id: string) => void;

  // --- Structures ---
  readonly createStructure: (draft: StructureDraft) => void;
  readonly updateStructure: (id: string, draft: StructureDraft) => void;
  readonly deleteStructure: (id: string) => Promise<void>;
  readonly setStructureActive: (id: string, active: boolean) => void;

  // --- Components ---
  readonly createComponent: (draft: ComponentDraft) => Promise<void>;
  readonly updateComponent: (id: string, draft: ComponentDraft) => Promise<void>;
  readonly toggleComponentActive: (id: string) => void;

  // --- Agregados ---
  readonly createAgregado: (item: Agregado) => Promise<void>;
  /**
   * #1416: kit wizard — executes the pure domain plan against live catalog
   * state (kit + design-only hardware + agregado with recipe, one atomic
   * catalog mutation). Throws with a workshop-facing message when blocked.
   */
  readonly createHardwareKit: (
    req: HardwareKitCreateRequest,
  ) => Promise<HardwareKitResult>;
  // --- Plantillas de juego del taller (#1422 slice 2) ---
  readonly kitTemplates: readonly WorkshopKitTemplateRow[];
  readonly kitTemplatesLoading: boolean;
  readonly kitTemplatesError: string | null;
  readonly loadKitTemplates: () => Promise<void>;
  readonly saveKitTemplate: (row: WorkshopKitTemplateRow) => Promise<WorkshopKitTemplateRow>;
  readonly deleteKitTemplate: (id: string, expectedVersion: number) => Promise<void>;
  readonly updateAgregado: (item: Agregado) => Promise<void>;
  /** #1435: ofrecer otros juegos en un agregado, a elegir mueble por mueble. */
  readonly offerAgregadoKitModels: (req: OfferAgregadoKitModelsRequest) => Promise<void>;
  /** #1369: simular un cambio de receta (dry-run clasificado; server authority). */
  readonly simulateAgregadoRecipe: RecipeChangeActions['simulate'];
  /** #1369: aplicar la receta candidata con If-Match; 412 → re-simular. */
  readonly applyAgregadoRecipe: RecipeChangeActions['apply'];
  /** Auth: also DELETE /catalog/agregados/{id}. */
  readonly deleteAgregado: (id: string) => Promise<void>;

  // --- Customers ---
  readonly createCustomer: (
    draft: CustomerDraft,
    actor: { readonly id?: string; readonly role?: string; readonly roles?: readonly (string | null | undefined)[] },
  ) => void;
  readonly updateCustomer: (
    id: string,
    draft: CustomerDraft,
    actor: { readonly role?: string; readonly roles?: readonly (string | null | undefined)[] },
  ) => void;
  readonly setCustomerActive: (id: string, active: boolean) => void;
  /** Cross-store: persists resolved customers from project flows. */
  readonly upsertCustomers: (customers: readonly Customer[]) => void;

  // --- Media ---
  readonly resolveMediaUrl: (url: string | undefined) => string | undefined;
  readonly uploadCatalogImage: (file: File) => Promise<string>;
}

/** Entity payload types re-exported for convenience of the slices. */
export type {
  Agregado,
  AmbientCategory,
  AmbientMaterial,
  Component,
  Customer,
  EdgeBand,
  Hardware,
  MaterialBoard,
  Module,
  ModuleCategory,
  OptionGroup,
  Structure,
};

export function defaultNewId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // Fallback for environments without crypto.randomUUID.
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function optionalNotes(notes: string | undefined): string | undefined {
  const trimmed = notes?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Coerces an ambient PBR form field (`number | ''`) to a domain-safe
 * `number | undefined`, clamped to [0, 1].
 */
export function parsePbr(v: number | '' | undefined): number | undefined {
  return typeof v === 'number' && Number.isFinite(v)
    ? Math.min(1, Math.max(0, v))
    : undefined;
}

/**
 * Parses a numeric form field (string or number) → `number | undefined`.
 * For PBR fields (roughness/metalness/clearcoat), clamps to [0, 1].
 */
export function parseDraftNum(
  v: string | number | undefined,
  clamp01 = false,
): number | undefined {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return undefined;
  return clamp01 ? Math.min(1, Math.max(0, n)) : n;
}

/**
 * Context handed to every domain slice: zustand setters plus the shared
 * persistence helpers and deps.
 */
export interface CatalogStoreCtx {
  readonly set: (partial: Partial<CatalogState>) => void;
  readonly get: () => CatalogState;
  readonly deps: CatalogStoreDeps;
  readonly toast: ToastFn;
  readonly newId: () => string;

  /**
   * Common patch: compute next catalog from updater, set state, persist.
   * Returns the save promise so callers can toast success only after the
   * server accepts the write (F116 C7).
   */
  patch(updater: (catalog: Catalog) => Catalog): Promise<void>;

  /**
   * patch + success toast only after the save resolves. On failure the error
   * toast is already emitted by patch, so nothing is claimed here.
   */
  saveAndToast(
    updater: (catalog: Catalog) => Catalog,
    message: string | null,
    type?: 'success' | 'info',
  ): Promise<void>;

  /**
   * Awaits a patch and reports whether the save landed. Use in async actions
   * that follow up with a REST hard-delete: skip the delete when the local
   * save already failed.
   */
  patchSaved(updater: (catalog: Catalog) => Catalog): Promise<boolean>;

  /**
   * Hard-delete on the API when authenticated. Guest mode only needs the
   * local catalog rewrite (saveCatalog is upsert-only and never DELETEs).
   *
   * #1606: The backend requires `If-Match: "v<version>"` for catalog DELETE endpoints (#1091).
   * When expectedVersion is omitted, probes GET to learn the current version.
   *
   * @returns false when the server delete failed (caller should not claim success).
   */
  hardDeleteOnAuth(
    path: string,
    options?: { expectedVersion?: number | (() => number | undefined) },
  ): Promise<boolean>;

  /**
   * Resets confirmed base catalog and clears in-flight pending ops
   * on wholesale catalog replacement (e.g. login, logout, org switch).
   */
  resetCatalog(catalog: Catalog | null): void;
}

export class ContextInvalidatedError extends Error {
  constructor(message = 'Operación cancelada: sesión u organización no coinciden') {
    super(message);
    this.name = 'ContextInvalidatedError';
  }
}

interface PendingOp {
  readonly id: number;
  readonly updater: (catalog: Catalog) => Catalog;
  readonly scope: string;
}

function getContextScope(): string {
  const ws = useWorkspaceStore.getState();
  return `${ws.session ?? 'none'}|${ws.activeOrg?.id ?? 'none'}|${ws.workspaceSeq}`;
}

export function makeCatalogStoreCtx(
  set: (partial: Partial<CatalogState>) => void,
  get: () => CatalogState,
  deps: CatalogStoreDeps,
  toast: ToastFn,
): CatalogStoreCtx {
  const saveCatalog = deps.saveCatalog;
  const getAuthToken = deps.getAuthToken;
  const getSession = deps.getSession;
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const baseUrl = deps.baseUrl;

  let saveInFlight: Promise<void> | null = null;
  let confirmedCatalog: Catalog | null = null;
  const pendingOps: PendingOp[] = [];
  let nextOpId = 1;

  function resetCatalog(catalog: Catalog | null): void {
    confirmedCatalog = catalog;
    pendingOps.length = 0;
    saveInFlight = null;
  }

  function patch(updater: (catalog: Catalog) => Catalog): Promise<void> {
    const current = get().catalog;
    if (!current) return Promise.resolve();
    if (confirmedCatalog === null) {
      confirmedCatalog = current;
    }

    const scope = getContextScope();
    const opId = nextOpId++;
    const op: PendingOp = { id: opId, updater, scope };
    pendingOps.push(op);

    const nextCatalog = updater(current);
    set({ catalog: nextCatalog });

    const task = async (): Promise<void> => {
      // Guard against stale session / organization
      if (getContextScope() !== scope || useWorkspaceStore.getState().session === null) {
        const idx = pendingOps.findIndex((p) => p.id === opId);
        if (idx !== -1) pendingOps.splice(idx, 1);
        throw new ContextInvalidatedError();
      }

      // R1: A coherent unit of confirmation:
      // We send confirmedCatalog + this op's mutation. Subsequent queued optimistic
      // mutations remain separate in pendingOps and are NOT leaked into this payload.
      const base = confirmedCatalog ?? current;
      let catalogToSave: Catalog;
      try {
        catalogToSave = op.updater(base);
      } catch {
        catalogToSave = base;
      }

      try {
        await saveCatalog(catalogToSave);

        // Guard against scope change that occurred during saveCatalog (R2)
        if (getContextScope() !== scope || useWorkspaceStore.getState().session === null) {
          const idx = pendingOps.findIndex((p) => p.id === opId);
          if (idx !== -1) pendingOps.splice(idx, 1);
          throw new ContextInvalidatedError();
        }

        // Mutation saved successfully!
        const idx = pendingOps.findIndex((p) => p.id === opId);
        if (idx !== -1) pendingOps.splice(idx, 1);

        confirmedCatalog = catalogToSave;

        notifyCatalogMutated();
      } catch (err: unknown) {
        const currentSession = useWorkspaceStore.getState().session;
        // Do NOT rollback or toast if session ended or organization changed
        if (
          err instanceof ContextInvalidatedError ||
          getContextScope() !== scope ||
          currentSession === null
        ) {
          const idx = pendingOps.findIndex((p) => p.id === opId);
          if (idx !== -1) pendingOps.splice(idx, 1);
          throw err instanceof ContextInvalidatedError
            ? err
            : new ContextInvalidatedError();
        }

        console.error('Error al guardar catálogo:', err);

        // Remove failed op
        const idx = pendingOps.findIndex((p) => p.id === opId);
        if (idx !== -1) pendingOps.splice(idx, 1);

        // Recompute optimistic catalog from confirmed base + remaining pending ops
        if (confirmedCatalog) {
          let recomputed = confirmedCatalog;
          for (const remaining of pendingOps) {
            try {
              recomputed = remaining.updater(recomputed);
            } catch {
              // Ignore updater failure against rolled-back base
            }
          }
          set({ catalog: recomputed });
        }

        // #497: a stale editor must not read like a transport failure — the
        // local change was rolled back and the user needs the reload path.
        const staleCatalogWrite =
          (err instanceof GraneteApiError && err.code === 'VERSION_CONFLICT') ||
          err instanceof ModuleVersionUnknownError;
        // #1215: a business 4xx carries an actionable server message (e.g. a
        // hardware that cannot be deactivated while referenced) — show it
        // instead of pretending the connection failed. Transport failures and
        // 5xx keep the generic connection copy.
        const businessError =
          err instanceof GraneteApiError &&
          err.status >= 400 &&
          err.status < 500 &&
          !staleCatalogWrite;
        // #1847 W1: deleted in another session — rolled back, never recreated.
        const deletedElsewhere = err instanceof CatalogEntityDeletedError;
        toast({
          type: staleCatalogWrite || deletedElsewhere ? 'warning' : 'error',
          message: deletedElsewhere
            ? err.message
            : staleCatalogWrite
            ? 'El catálogo cambió en otra sesión. Recargá la pantalla antes de volver a guardar este mueble.'
            : businessError && err instanceof GraneteApiError
              ? err.message
              : 'Error de conexión al sincronizar cambios',
        });
        throw err;
      }
    };

    if (!saveInFlight) {
      const run = trackUnsavedWrite(task());
      const tracked = run.catch(() => undefined);
      saveInFlight = tracked;
      void tracked.then(() => {
        if (saveInFlight === tracked) saveInFlight = null;
      });
      return run;
    }

    const run = trackUnsavedWrite(saveInFlight.then(task, task));
    const tracked = run.catch(() => undefined);
    saveInFlight = tracked;
    void tracked.then(() => {
      if (saveInFlight === tracked) saveInFlight = null;
    });
    return run;
  }

  function saveAndToast(
    updater: (catalog: Catalog) => Catalog,
    message: string | null,
    type: 'success' | 'info' = 'success',
  ): Promise<void> {
    const scope = getContextScope();
    const promise = patch(updater).then(
      () => {
        if (getContextScope() !== scope || useWorkspaceStore.getState().session === null) {
          throw new ContextInvalidatedError();
        }
        if (message) toast({ type, message });
      },
    );
    promise.catch((err) => {
      if (err instanceof ContextInvalidatedError) {
        return;
      }
    });
    return promise;
  }

  async function patchSaved(
    updater: (catalog: Catalog) => Catalog,
  ): Promise<boolean> {
    try {
      await patch(updater);
      if (useWorkspaceStore.getState().session === null) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  async function hardDeleteOnAuth(
    path: string,
    options?: { expectedVersion?: number | (() => number | undefined) },
  ): Promise<boolean> {
    if (getSession() !== 'auth') return true;
    const token = getAuthToken();
    if (!token) return true;
    // #1511: callers delete on the server FIRST and only then patch locally.
    // If the session/org changed while the DELETE was in flight, the local
    // follow-up must not touch the new context's catalog (nor claim success).
    const scope = getContextScope();
    const contextStillValid = () =>
      getContextScope() === scope && useWorkspaceStore.getState().session !== null;
    // Saves queued BEFORE the delete (e.g. a rename of this same category)
    // must land first: a PUT arriving after the DELETE would get 404 and the
    // guarded upsert recreates on 404 — the deleted item would come back.
    if (saveInFlight) await saveInFlight;
    if (!contextStillValid()) return false;
    try {
      let ifMatch: string | null = null;
      // #1659: a function is resolved AFTER the save-queue wait, so a save of
      // this same entity that landed first contributes its fresh version.
      const expectedVersion =
        typeof options?.expectedVersion === 'function'
          ? options.expectedVersion()
          : options?.expectedVersion;
      if (typeof expectedVersion === 'number' && expectedVersion > 0) {
        ifMatch = `"v${expectedVersion}"`;
      } else {
        // #1606: The backend requires `If-Match: "v<version>"` for catalog DELETE endpoints (#1091).
        // Probe GET to learn the current ETag/version (or detect 404 if already deleted).
        const getRes = await fetchImpl(`${baseUrl}${path}`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });
        if (getRes.status === 404) {
          // Already gone on server
          return contextStillValid();
        }
        if (getRes.ok) {
          const etag = getRes.headers.get('ETag');
          if (etag) {
            ifMatch = etag;
          } else {
            const data = (await getRes.json().catch(() => null)) as { version?: unknown } | null;
            if (data && typeof data.version === 'number' && data.version > 0) {
              ifMatch = `"v${data.version}"`;
            }
          }
        }
      }

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      };
      if (ifMatch) {
        headers['If-Match'] = ifMatch;
      }

      const res = await fetchImpl(`${baseUrl}${path}`, {
        method: 'DELETE',
        headers,
      });
      if (res.status === 404) {
        return contextStillValid();
      }
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        console.error(`Error deleting ${path}: ${res.status} ${text}`);
        // #1615: a TYPED 409 (details.reason) carries the actionable Spanish
        // reason (where the item is in use, which groups/parts) — show it
        // verbatim. Untyped 409s may carry raw technical text: keep the copy.
        let serverMessage = '';
        try {
          const parsed = JSON.parse(text) as { message?: unknown; details?: { reason?: unknown } };
          if (typeof parsed.message === 'string' && typeof parsed.details?.reason === 'string') {
            serverMessage = parsed.message.trim();
          }
        } catch {
          serverMessage = '';
        }
        toast({
          type: 'error',
          // #1659: deletes go to the server first, so a refusal never removes
          // anything — the copy must not promise it «may reappear».
          message:
            res.status === 412
              ? 'El elemento cambió en el servidor. Recargá la página antes de eliminarlo.'
              : res.status === 409
                ? serverMessage || 'No se puede eliminar: está en uso. Quitalo de donde se usa y probá de nuevo.'
                : 'No se pudo eliminar en el servidor; no se borró nada. Probá de nuevo.',
        });
        return false;
      }
      return contextStillValid();
    } catch (err) {
      console.error(`Error deleting ${path}:`, err);
      toast({
        type: 'error',
        message: 'Error de conexión al eliminar',
      });
      return false;
    }
  }

  return {
    set,
    get,
    deps,
    toast,
    newId: deps.newId ?? defaultNewId,
    patch,
    saveAndToast,
    patchSaved,
    hardDeleteOnAuth,
    resetCatalog,
  };
}
