/**
 * purchasingStore — Compras/Almacén (Fase 3/3b/3c): picking states, stock
 * balances + ledger, suppliers and purchase orders.
 *
 * F119: migrated verbatim from App.tsx (the ~450-line block that F057–F064
 * never moved). The store owns persistence via the per-session repository
 * from workspaceStore; RBAC gates stay at the call sites in the shell
 * (canManagePurchasing) and picking-line derivation (needs live projects +
 * catalog) is passed into togglePick by the caller.
 */

import { create } from 'zustand';

import {
  pickingKey,
  type MaterialStock,
  type PickingMaterial,
  type PickingStatus,
  type ProjectPickingState,
  type PurchaseOrder,
  type StockMaterialKind,
  type StockMovement,
  type StockMovementType,
  type Supplier,
} from '@granete/domain';
import type { PickingCommandResult, WorkspaceRepository } from '@granete/storage';
import type { PoLineInput } from '@granete/ui';

import { getUiStoreState } from './uiStore';
import { useWorkspaceStore } from './workspaceStore';
import type { ToastFn } from './catalogStore';

/** In-flight picking guards per project x material to serialize fast clicks */
const inFlightPicks = new Set<string>();

export interface PurchasingStoreDeps {
  /** Repository for the current session (from workspaceStore). */
  readonly getRepository: () => WorkspaceRepository;
  /** Generates client-minted ids for suppliers/POs. */
  readonly newId?: (prefix: string) => string;
}

/** One material the picking list hands over, tracked by the warehouse or not. */
export interface PickingLine {
  readonly materialId: string;
  readonly quantity: number;
}

export type TogglePickInput = {
  readonly projectId: string;
  readonly material: PickingMaterial;
  readonly status: PickingStatus;
  /** Canonical release being dispatched: its frozen quantities leave (#1895). */
  readonly productionReleaseId?: string;
};

export interface PurchasingState {
  readonly pickingStates: ProjectPickingState[] | null;
  /** The last read failed: which lists left is unknown. */
  readonly pickingUnavailable: boolean;
  readonly stockRows: MaterialStock[] | null;
  readonly stockMovements: StockMovement[] | null;
  readonly suppliers: Supplier[] | null;
  readonly purchaseOrders: PurchaseOrder[] | null;

  /** Bulk load of everything (App calls this on session/workspace change). */
  readonly loadAll: () => Promise<void>;
  /** Clears back to null (App calls when RBAC denies purchasing). */
  readonly clear: () => void;
  readonly reloadPicking: () => Promise<void>;
  readonly refreshStock: () => Promise<void>;
  readonly refreshPurchasing: () => Promise<void>;

  readonly recordStockMovement: (payload: {
    kind: StockMaterialKind;
    materialId: string;
    type: StockMovementType;
    quantity: number;
    note?: string;
  }) => Promise<void>;
  readonly upsertStockMin: (payload: {
    kind: StockMaterialKind;
    materialId: string;
    minStock: number;
  }) => Promise<void>;

  readonly saveSupplier: (data: {
    id?: string;
    name: string;
    contactName?: string;
    email?: string;
    phone?: string;
    notes?: string;
    active?: boolean;
  }) => Promise<void>;
  readonly deactivateSupplier: (id: string) => Promise<void>;
  readonly savePurchaseOrder: (data: {
    id?: string;
    supplierId: string;
    notes?: string;
    requiredBy?: string;
    expectedAt?: string;
    items: readonly PoLineInput[];
  }) => Promise<void>;
  readonly emitPurchaseOrder: (id: string) => Promise<void>;
  readonly cancelPurchaseOrder: (id: string) => Promise<void>;
  readonly receivePurchaseOrder: (
    id: string,
    lines: readonly PoLineInput[],
    /** #1834 M15: one key per receive intent; a retried submit replays it. */
    idempotencyKey?: string,
  ) => Promise<void>;

  /**
   * Toggle de picking (#680): UNA operación del repositorio despacha la lista
   * completa o la revierte — stock, estado y reservas juntos. Si se rechaza,
   * nada cambió: la pantalla vuelve al estado real y se muestra el motivo.
   */
  readonly togglePick: (
    input: TogglePickInput,
    linesFor: (projectId: string, material: PickingMaterial) => readonly PickingLine[],
    hooks?: {
      /** The committed dispatch, with the lines that had stock to debit. */
      onDespachado?: (
        projectId: string,
        debited: readonly PickingLine[],
        result: PickingCommandResult,
      ) => void;
      /** Shows the refusal itself, instead of the toast. */
      onRefused?: (message: string) => void;
    },
  ) => Promise<void>;
}

interface InternalOptions {
  readonly deps: PurchasingStoreDeps;
}

function defaultNewId(prefix: string): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? `${prefix}-${crypto.randomUUID().slice(0, 8)}`
    : `${prefix}-${Date.now().toString(36)}`;
}

function wrapError(err: unknown, message: string): Error {
  return err instanceof Error ? err : new Error(message);
}

export function createPurchasingStore(options: InternalOptions) {
  const getRepository = options.deps.getRepository;
  const newId = options.deps.newId ?? defaultNewId;
  const toast: ToastFn = (input) => getUiStoreState().toast(input);

  return create<PurchasingState>()((set, get) => ({
    pickingStates: null,
    pickingUnavailable: false,
    stockRows: null,
    stockMovements: null,
    suppliers: null,
    purchaseOrders: null,

    loadAll: async () => {
      const repo = getRepository();
      if (!repo.listPickingStates && !repo.getStock && !repo.listSuppliers) {
        set({ pickingStates: null, stockRows: null, suppliers: null });
        return;
      }
      try {
        const [states, rows, moves, sps, pos] = await Promise.all([
          repo.listPickingStates
            ? repo.listPickingStates()
            : Promise.resolve([] as readonly ProjectPickingState[]),
          repo.getStock
            ? repo.getStock()
            : Promise.resolve([] as readonly MaterialStock[]),
          repo.listStockMovements
            ? repo.listStockMovements({ limit: 50 })
            : Promise.resolve([] as readonly StockMovement[]),
          repo.listSuppliers
            ? repo.listSuppliers()
            : Promise.resolve([] as readonly Supplier[]),
          repo.listPurchaseOrders
            ? repo.listPurchaseOrders()
            : Promise.resolve([] as readonly PurchaseOrder[]),
        ]);
        set({
          pickingStates: [...states],
          pickingUnavailable: false,
          stockRows: [...rows],
          stockMovements: [...moves],
          suppliers: [...sps],
          purchaseOrders: [...pos],
        });
      } catch (err) {
        // Si la sesión expiró (401), delegar a workspaceStore
        if (err instanceof Error && (err.message.includes('401') || err.message.includes('Unauthorized'))) {
          useWorkspaceStore.getState().markSessionEnded('expired');
        }
        // Read failure → resetear a [] para no arrastrar arrays de la sesión previa
        set({
          pickingStates: null,
          pickingUnavailable: true,
          stockRows: [],
          stockMovements: [],
          suppliers: [],
          purchaseOrders: [],
        });
      }
    },

    clear: () =>
      set({
        pickingStates: null,
        pickingUnavailable: false,
        stockRows: null,
        stockMovements: null,
        suppliers: null,
        purchaseOrders: null,
      }),

    reloadPicking: async () => {
      const repo = getRepository();
      if (!repo.listPickingStates) return;
      try {
        set({ pickingStates: [...await repo.listPickingStates()], pickingUnavailable: false });
      } catch {
        // keep previous state
      }
    },

    refreshStock: async () => {
      const repo = getRepository();
      if (!repo.getStock) return;
      try {
        const [rows, moves] = await Promise.all([
          repo.getStock(),
          repo.listStockMovements
            ? repo.listStockMovements({ limit: 50 })
            : Promise.resolve([]),
        ]);
        set({ stockRows: [...rows], stockMovements: [...moves] });
      } catch {
        // keep previous state
      }
    },

    refreshPurchasing: async () => {
      const repo = getRepository();
      try {
        const [sps, pos] = await Promise.all([
          repo.listSuppliers
            ? repo.listSuppliers()
            : Promise.resolve([] as readonly Supplier[]),
          repo.listPurchaseOrders
            ? repo.listPurchaseOrders()
            : Promise.resolve([] as readonly PurchaseOrder[]),
        ]);
        set({ suppliers: [...sps], purchaseOrders: [...pos] });
      } catch {
        // keep previous state
      }
    },

    recordStockMovement: async (payload) => {
      const repo = getRepository();
      if (!repo.recordStockMovement) return;
      try {
        await repo.recordStockMovement(payload);
        await get().refreshStock();
      } catch (err) {
        // Rethrow so the modal keeps the form open and shows the message.
        throw wrapError(err, 'No se pudo registrar el movimiento');
      }
    },

    upsertStockMin: async (payload) => {
      const repo = getRepository();
      if (!repo.upsertStockMin) return;
      try {
        await repo.upsertStockMin(payload);
        await get().refreshStock();
      } catch (err) {
        throw wrapError(err, 'No se pudo guardar el mínimo');
      }
    },

    saveSupplier: async (data) => {
      const repo = getRepository();
      try {
        if (data.id && repo.updateSupplier) {
          await repo.updateSupplier({ id: data.id, ...data });
        } else if (repo.createSupplier) {
          await repo.createSupplier({ id: data.id ?? newId('sp'), ...data });
        }
        await get().refreshPurchasing();
      } catch (err) {
        throw wrapError(err, 'No se pudo guardar el proveedor');
      }
    },

    deactivateSupplier: async (id) => {
      const repo = getRepository();
      if (!repo.deactivateSupplier) return;
      try {
        await repo.deactivateSupplier(id);
        await get().refreshPurchasing();
      } catch (err) {
        throw wrapError(err, 'No se pudo desactivar el proveedor');
      }
    },

    savePurchaseOrder: async (data) => {
      const repo = getRepository();
      try {
        if (data.id && repo.updatePurchaseOrder) {
          await repo.updatePurchaseOrder({ id: data.id, ...data });
        } else if (repo.createPurchaseOrder) {
          await repo.createPurchaseOrder({ id: data.id ?? newId('po'), ...data });
        }
        await get().refreshPurchasing();
      } catch (err) {
        throw wrapError(err, 'No se pudo guardar la orden de compra');
      }
    },

    emitPurchaseOrder: async (id) => {
      const repo = getRepository();
      if (!repo.emitPurchaseOrder) return;
      try {
        await repo.emitPurchaseOrder(id);
        await get().refreshPurchasing();
      } catch (err) {
        throw wrapError(err, 'No se pudo emitir la orden');
      }
    },

    cancelPurchaseOrder: async (id) => {
      const repo = getRepository();
      if (!repo.cancelPurchaseOrder) return;
      try {
        await repo.cancelPurchaseOrder(id);
        await get().refreshPurchasing();
      } catch (err) {
        throw wrapError(err, 'No se pudo cancelar la orden');
      }
    },

    receivePurchaseOrder: async (id, lines, idempotencyKey) => {
      const repo = getRepository();
      if (!repo.receivePurchaseOrder) return;
      try {
        await repo.receivePurchaseOrder(id, lines, idempotencyKey);
        // La recepción registra entradas de stock → refrescar ambos.
        await Promise.all([get().refreshPurchasing(), get().refreshStock()]);
      } catch (err) {
        throw wrapError(err, 'No se pudo registrar la recepción');
      }
    },

    togglePick: async ({ projectId, material, status, productionReleaseId }, linesFor, hooks) => {
      const lockKey = pickingKey(projectId, material);
      if (inFlightPicks.has(lockKey)) return;
      inFlightPicks.add(lockKey);
      const repo = getRepository();
      try {
        let result: PickingCommandResult | undefined;
        if (status === 'despachado') {
          const lines = productionReleaseId ? [] : linesFor(projectId, material);
          result = await repo.dispatchPicking?.({
            projectId, material, ...(productionReleaseId ? { productionReleaseId } : { lines }),
          });
          if (getRepository() !== repo) return;
          if (result) {
            const untracked = new Set(result.untrackedMaterialIds);
            hooks?.onDespachado?.(projectId, lines.filter((l) => !untracked.has(l.materialId)), result);
          }
        } else {
          result = await repo.revertPicking?.({ projectId, material });
          if (getRepository() !== repo) return;
        }
        const committed = result?.picking ?? { projectId, material, status };
        set((prev) => ({
          pickingStates: [
            ...(prev.pickingStates ?? []).filter(
              (p) => !(p.projectId === projectId && p.material === material),
            ),
            committed,
          ],
        }));
        await get().refreshStock();
      } catch (err) {
        // A late answer never crosses into another session's workspace.
        if (getRepository() !== repo) return;
        // The screen already shows the click: hand it the last known states
        // again so it re-hydrates even when the reload below also fails.
        set((prev) => ({ pickingStates: [...(prev.pickingStates ?? [])] }));
        const message = err instanceof Error ? err.message : 'No se pudo completar el despacho';
        if (hooks?.onRefused) hooks.onRefused(message);
        else toast({ type: 'error', message });
        await Promise.all([get().reloadPicking(), get().refreshStock()]);
      } finally {
        inFlightPicks.delete(lockKey);
      }
    },
  }));
}

/**
 * Default singleton — production wiring. Idempotent per getRepository
 * identity (the workspaceStore action is stable).
 */
let _singleton: ReturnType<typeof createPurchasingStore> | null = null;

export function ensurePurchasingStore(options: {
  readonly deps: PurchasingStoreDeps;
}): void {
  if (_singleton && options.deps.getRepository === _lastGetRepository) return;
  _singleton = createPurchasingStore({ deps: options.deps });
  _lastGetRepository = options.deps.getRepository;
}

let _lastGetRepository: (() => WorkspaceRepository) | null = null;

export function usePurchasingStore<T = PurchasingState>(
  selector: (s: PurchasingState) => T = identitySelector as (s: PurchasingState) => T,
): T {
  if (!_singleton) {
    throw new Error(
      'purchasingStore not initialized — call ensurePurchasingStore(deps) first',
    );
  }
  return _singleton(selector);
}

function identitySelector<T>(s: T): T {
  return s;
}

/** Direct access (non-React code paths). */
export function getPurchasingStoreState(): PurchasingState {
  if (!_singleton) {
    throw new Error(
      'purchasingStore not initialized — call ensurePurchasingStore(deps) first',
    );
  }
  return _singleton.getState();
}

/** F118 S2 pattern: clear purchasing data when the session ends. */
export function resetPurchasingStore(): void {
  if (!_singleton) return;
  _singleton.getState().clear();
}
