/**
 * PurchasingScreen — Compras / Almacén workspace (Fase 3).
 *
 * Shows what each ACTIVE project needs per material type (herrajes /
 * tableros / cintillas) as picking lists derived from the domain — no
 * real stock management in the MVP. Warehouse operators mark a project's
 * list as "despachado"; supervisors (gerente_produccion) see it read-only.
 *
 * Picking state hydrates from `initialPicking` (persisted despachos) and
 * every toggle is reported through `onTogglePick` so the shell persists it.
 * Design: follows eng-landing pattern (purchasing.css, `.purch-` prefix).
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CircleDashed,
  Layers,
  LayoutDashboard,
  PackageCheck,
  Ruler,
  Warehouse,
  Wrench,
} from 'lucide-react';
import {
  computeProductionTotals,
  pickingKey,
  PICKING_STATUS_LABELS_ES,
  stockStatus,
  stockUnitLabel,
  stockUnitPlural,
  hasSheetCount,
  missingSheetFormatMessage,
  type BoardSheetEstimate,
  type CanonicalDispatch,
  type HardwarePurchaseRow,
  type MaterialStock,
  type PickingMaterial,
  type PickingStatus,
  type ProductionCutRow,
  type ProductionEdgeTotal,
  type ProductionMaterialTotal,
  type ProjectPickingState,
  type PurchaseOrder,
  type StockMaterialKind,
  type StockMovement,
  type StockMovementType,
  type Supplier,
} from '@granete/domain';
import { EmptyState, PageHeader, WorkspaceTabs } from '../common';
import { CanonicalDispatchCard, type CanonicalPickHandler } from './CanonicalDispatchCard';
import { StockPanel, type StockCatalogOption } from './StockPanel';
import {
  MaterialPlanningPanel,
  type MaterialPlanningHandlers,
} from './MaterialPlanningPanel';
import type { MaterialPlanningCardView } from './materialPlanningView';
import {
  PurchaseOrdersPanel,
  type PoLineInput,
} from './PurchaseOrdersPanel';
import { MissingRequirementsList, type MissingRequirementsProject } from './MissingRequirementsList';
import './purchasing.css';

/** Hardware unit labels (matches catalogs/HardwareCatalog). */
const HARDWARE_UNIT_LABELS: Readonly<Record<string, string>> = {
  piece: 'Pieza',
  set: 'Juego',
  meter: 'Metro',
};

/**
 * One active project with its material data pre-calculated by the shell.
 * cutRows feed both Tableros and Cintillas via `computeProductionTotals`.
 */
export type ActiveProjectMaterial = {
  readonly projectId: string;
  readonly projectName: string;
  /**
   * Canonical release (#1895): its lists carry frozen quantities, so
   * `hardware`/`cutRows` stay empty and never reach the picking list.
   */
  readonly dispatch?: CanonicalDispatch;
  readonly hardware: readonly HardwarePurchaseRow[];
  readonly cutRows: readonly ProductionCutRow[];
  /**
   * Estimated full sheets per material (catalog-sized, via
   * `estimateBoardSheets`). Optional — Tableros falls back to pieces/m².
   */
  readonly sheetEstimates?: readonly BoardSheetEstimate[];
};

export type PurchasingScreenProps = {
  /** Active projects (accepted/produced), already role-filtered. */
  readonly projects: readonly ActiveProjectMaterial[];
  /**
   * Current user role. `gerente_produccion` = read-only (no dispatch
   * button); `admin`/`almacen`/guest (null) can mark despachado.
   */
  readonly role: string | null;
  /**
   * Assigned material sectors (almacen). Null/empty = unrestricted
   * (supervisors and local mode see all tabs — consistent with FabricScreen).
   */
  readonly assignedSectors?: readonly string[] | null;
  /**
   * Persisted picking states (despachos already marked) — hydrates the
   * component when it mounts or the shell reloads them. Absence = pendiente.
   */
  readonly initialPicking?: readonly ProjectPickingState[] | null;
  /**
   * Called after every optimistic toggle with the new state, so the shell
   * persists it (localStorage / API). Optional: local-only fallback keeps
   * the screen working without a repository.
   */
  readonly onTogglePick?: (state: {
    projectId: string;
    material: PickingMaterial;
    status: PickingStatus;
  }) => void;
  /** Dispatches or unmarks a list of an obra with a canonical release. */
  readonly onPickCanonical?: CanonicalPickHandler;
  /** The picking states could not be read: what left is unknown. */
  readonly pickingUnavailable?: boolean;
  /** Open warehouse analytics dashboard. */
  readonly onOpenDashboard?: () => void;
  /**
   * Process stage gating — releases a project's materials to the production
   * floor ("Material completo"). Projects passed to this screen are already
   * in the almacén stage (engineering sent, materials not released). Only
   * called for roles that can mark picking (admin/almacen).
   */
  readonly onReleaseMaterials?: (projectId: string) => void;

  // --- Material planning evidence (OC-050..OC-054, F138) ---

  /**
   * Resolved planning evidence per project (coverage + release gates). When
   * present, "Material completo" opens the planning panel instead of
   * releasing blindly — the release runs through the evidence checks.
   */
  readonly planningByProject?: Readonly<Record<string, MaterialPlanningCardView>>;
  readonly planningHandlers?: MaterialPlanningHandlers;
  /** Engineering ended but the material list is missing (#1965). */
  readonly missingRequirements?: readonly MissingRequirementsProject[];
  /** `${kind}:${materialId}` → unit label for the coverage table. */
  readonly planningUnits?: Readonly<Record<string, string>>;

  // --- Stock (Fase 3b): saldos + movimientos para chips y el tab Compras ---

  /** Live balances per tracked material (null = not loaded yet). */
  readonly stock?: readonly MaterialStock[] | null;
  /** Ledger (newest first) para la columna "Último" del panel. */
  readonly stockMovements?: readonly StockMovement[] | null;
  /** `${kind}:${materialId}` → label de catálogo (resuelto por el shell). */
  readonly stockLabels?: Readonly<Record<string, string>>;
  /** Opciones de catálogo por tipo para el modal de movimientos. */
  readonly stockCatalogOptions?: ReadonlyArray<{
    kind: StockMaterialKind;
    items: readonly StockCatalogOption[];
  }>;
  /** code → catalog id para matchear filas de picking contra el stock. */
  readonly materialIdByCode?: Readonly<Record<string, string>>;
  readonly edgeIdByCode?: Readonly<Record<string, string>>;
  readonly onRecordStockMovement?: (payload: {
    kind: StockMaterialKind;
    materialId: string;
    type: StockMovementType;
    quantity: number;
    note?: string;
  }) => Promise<void>;
  readonly onUpsertStockMin?: (payload: {
    kind: StockMaterialKind;
    materialId: string;
    minStock: number;
  }) => Promise<void>;
  /**
   * `${kind}:${materialId}` → precio unitario del catálogo (costPerUnit /
   * boardPrice / costPerMl) para el valor de inventario (Fase 3c).
   */
  readonly stockPrices?: Readonly<Record<string, number>>;
  /**
   * Cost visibility (COST-01/02): cuando es false el panel omite las
   * columnas de costo y el total de inventario. Default false.
   */
  readonly showStockCosts?: boolean;
  /** Código de moneda para el total de inventario. */
  readonly currency?: string;

  // --- Proveedores + órdenes de compra (Fase 3c) ---

  /** Supplier directory (active + inactive). */
  readonly suppliers?: readonly Supplier[] | null;
  /** Purchase orders, newest first, with their items. */
  readonly purchaseOrders?: readonly PurchaseOrder[] | null;
  readonly onSaveSupplier?: (data: {
    id?: string;
    name: string;
    contactName?: string;
    email?: string;
    phone?: string;
    notes?: string;
    active?: boolean;
  }) => Promise<void>;
  readonly onDeactivateSupplier?: (id: string) => Promise<void>;
  readonly onSavePurchaseOrder?: (data: {
    id?: string;
    supplierId: string;
    notes?: string;
    items: readonly PoLineInput[];
  }) => Promise<void>;
  readonly onEmitPurchaseOrder?: (id: string) => Promise<void>;
  readonly onCancelPurchaseOrder?: (id: string) => Promise<void>;
  readonly onReceivePurchaseOrder?: (
    id: string,
    lines: readonly PoLineInput[],
    /** #1834 M15: one key per receive intent; a retried submit replays it. */
    idempotencyKey?: string,
  ) => Promise<void>;
};

type MaterialTab = PickingMaterial;
type ScreenTab = MaterialTab | 'compras';

const MATERIAL_TABS: readonly MaterialTab[] = ['herrajes', 'tableros', 'cintillas'];

/** #1173 P0: handoff «Ver picking» del dashboard de almacén → obra enfocada. */
const PICKING_FOCUS_KEY = 'warehouse_picking_focus';

const TAB_LABELS: Readonly<Record<ScreenTab, string>> = {
  herrajes: 'Herrajes',
  tableros: 'Tableros',
  cintillas: 'Cintillas',
  compras: 'Compras',
};

/** Filas de material/canto con id de catálogo resuelto (para matchear stock). */
type MaterialTotalView = ProductionMaterialTotal & { readonly materialId?: string };
type EdgeTotalView = ProductionEdgeTotal & { readonly edgeId?: string };

type ProjectView = ActiveProjectMaterial & {
  readonly materials: readonly MaterialTotalView[];
  readonly edges: readonly EdgeTotalView[];
  readonly totalAreaM2: number;
  readonly totalEdgeMl: number;
};


/** #1165 P1: checkbox de línea individual para el picking. */
function PickLineToggle({
  checked,
  onToggle,
  testId,
}: {
  readonly checked: boolean;
  readonly onToggle: () => void;
  readonly testId: string;
}): ReactNode {
  return (
    <label className="purch-pick-line" data-testid={testId}>
      <input
        type="checkbox"
        checked={checked}
        onChange={onToggle}
        aria-label={checked ? 'Marcar como no surtida' : 'Marcar como surtida'}
      />
    </label>
  );
}

/** #1165 P1: progreso «N/M surtidas» de una card. */
function PickProgress({ picked, total }: { readonly picked: number; readonly total: number }): ReactNode {
  return (
    <span
      className="purch-pick-progress"
      data-testid={`purch-pick-progress-${picked}-${total}`}
      aria-label={`${picked} de ${total} líneas surtidas`}
    >
      {picked}/{total} surtidas
    </span>
  );
}

function formatQty(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function formatAreaM2(value: number): string {
  return `${value.toLocaleString('es-AR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} m²`;
}

function unitLabel(unit: string): string {
  return HARDWARE_UNIT_LABELS[unit] ?? unit;
}

export function PurchasingScreen({
  projects,
  role,
  assignedSectors = null,
  initialPicking = null,
  onTogglePick,
  onPickCanonical,
  pickingUnavailable = false,
  onOpenDashboard,
  onReleaseMaterials,
  planningByProject,
  planningHandlers,
  missingRequirements = [],
  planningUnits = {},
  stock = null,
  stockMovements = null,
  stockLabels = {},
  stockCatalogOptions = [],
  materialIdByCode = undefined,
  edgeIdByCode = undefined,
  onRecordStockMovement,
  onUpsertStockMin,
  stockPrices = {},
  showStockCosts = false,
  currency,
  suppliers = null,
  purchaseOrders = null,
  onSaveSupplier,
  onDeactivateSupplier,
  onSavePurchaseOrder,
  onEmitPurchaseOrder,
  onCancelPurchaseOrder,
  onReceivePurchaseOrder,
}: PurchasingScreenProps): ReactNode {
  const [picking, setPicking] = useState<Record<string, PickingStatus>>({});
  const [activeTab, setActiveTab] = useState<ScreenTab>('herrajes');
  // #1173 P0: deep link «Ver picking» — obra enfocada al montar (una vez).
  const [pickingFocus, setPickingFocus] = useState<{ projectId: string } | null>(
    () => {
      try {
        const raw = sessionStorage.getItem(PICKING_FOCUS_KEY);
        if (!raw) return null;
        sessionStorage.removeItem(PICKING_FOCUS_KEY);
        return { projectId: raw };
      } catch {
        return null;
      }
    },
  );
  const [focusedProjectId, setFocusedProjectId] = useState<string | null>(null);
  const [comprasTab, setComprasTab] = useState<'stock' | 'purchase'>('stock');
  const [showComplete, setShowComplete] = useState(false);
  const [expandedPlanning, setExpandedPlanning] = useState<Record<string, boolean>>({});
  // #1165 P1: progreso de picking por línea — la unidad de trabajo pasa de
  // obra×material a línea individual. Estado local de sesión; «Material
  // completo» persiste el estado obra×material como antes.
  const [pickedLines, setPickedLines] = useState<ReadonlySet<string>>(new Set());
  const togglePickedLine = (rowKey: string): void => {
    setPickedLines((prev) => {
      const next = new Set(prev);
      if (next.has(rowKey)) next.delete(rowKey);
      else next.add(rowKey);
      return next;
    });
  };

  // Fase 5.2 — ARIA tabs keyboard pattern (arrows/Home/End + roving tabindex).
  // Wired below once visibleMaterialTabs resolves to the effective tabs.

  // Hydrate from persisted states (mount + shell reloads). Rebuilds the map
  // from the prop so server truth wins over any stale optimistic update.
  useEffect(() => {
    const map: Record<string, PickingStatus> = {};
    for (const s of initialPicking ?? []) {
      map[pickingKey(s.projectId, s.material)] = s.status;
    }
    setPicking(map);
  }, [initialPicking]);

  /** gerente_produccion (and no one else besides admin/almacen) is read-only. */
  const canMarkPicked = role == null || role === 'admin' || role === 'almacen';

  // Sector-scoped tabs: almacen with assigned sectors sees only those.
  const visibleMaterialTabs = useMemo<MaterialTab[]>(() => {
    const assigned = assignedSectors ?? [];
    if (assigned.length === 0) return [...MATERIAL_TABS];
    return MATERIAL_TABS.filter((t) => assigned.includes(t));
  }, [assignedSectors]);

  const visibleTabs = useMemo<ScreenTab[]>(
    () => [...visibleMaterialTabs, 'compras'],
    [visibleMaterialTabs],
  );

  const effectiveTab = visibleTabs.includes(activeTab)
    ? activeTab
    : (visibleTabs[0] ?? 'compras');


  // Per-project derived totals (materials + edges) — computed once. Las filas
  // llevan el id de catálogo resuelto (materialId/edgeId) para el stock.
  const projectViews = useMemo<ProjectView[]>(
    () =>
      projects.filter((p) => !p.dispatch).map((p) => {
        const totals = computeProductionTotals(p.cutRows);
        return {
          ...p,
          materials: totals.materials.map((m) => ({
            ...m,
            materialId: materialIdByCode?.[m.materialCode ?? m.key],
          })),
          edges: totals.edges.map((e) => ({
            ...e,
            edgeId: edgeIdByCode?.[e.edgeBandCode ?? e.key],
          })),
          totalAreaM2: totals.totalAreaM2,
          totalEdgeMl: totals.totalEdgeMl,
        };
      }),
    [projects, materialIdByCode, edgeIdByCode],
  );

  /** Listas con cantidades congeladas de un material, por entregar o ya completas. */
  const canonicalLists = (material: MaterialTab, complete: boolean) =>
    projects.flatMap((project) => {
      const list = project.dispatch?.lists.find((l) => l.material === material);
      return project.dispatch && list && (project.dispatch.stage === 'complete') === complete
        ? [{ project, dispatch: project.dispatch, list }]
        : [];
    });

  /** Stock row de un material, o undefined si no está trackeado. */
  const stockFor = (
    kind: StockMaterialKind,
    materialId: string | undefined,
  ): MaterialStock | undefined =>
    materialId
      ? (stock ?? []).find((s) => s.kind === kind && s.materialId === materialId)
      : undefined;

  /** Chip de stock para una fila de picking. */
  const renderStockChip = (
    kind: StockMaterialKind,
    materialId: string | undefined,
    hardwareUnit?: string,
  ): ReactNode => {
    const row = stockFor(kind, materialId);
    if (!row) {
      // #1165 P1: «sin registro» ≠ «agotado» — el material no está trackeado.
      return (
        <span className="purch-stock-chip purch-stock-chip--none" data-testid={`purch-stock-none-${kind}-${materialId}`}>
          sin registro
        </span>
      );
    }
    const unit = stockUnitLabel(kind, hardwareUnit);
    const status = stockStatus(row.quantity, row.minStock);
    return (
      <span
        className={`purch-stock-chip purch-stock-chip--${status}`}
        data-testid={`purch-stock-chip-${kind}-${materialId}`}
      >
        stock {formatQty(row.quantity)} {stockUnitPlural(unit, row.quantity)}
      </span>
    );
  };


  /** #1165 P1: rowKeys de picking por material — DEBEN matchear las keys del render. */
  const pickRowKeys = (projectId: string, material: MaterialTab): readonly string[] => {
    const view = projectViews.find((v) => v.projectId === projectId);
    if (!view) return [];
    if (material === 'herrajes') return view.hardware.map((row) => row.hardwareId);
    if (material === 'tableros') return view.materials.map((m) => m.key);
    return view.edges.map((e) => e.key);
  };


  /** #1165 P1: progreso de picking por línea — «N/M surtidas» para una card. */
  const pickProgress = (projectId: string, material: MaterialTab, total: number): {
    picked: number;
    total: number;
    complete: boolean;
  } => {
    const keys = pickRowKeys(projectId, material);
    const picked = keys.filter((k) => pickedLines.has(`${projectId}:${material}:${k}`)).length;
    return { picked, total, complete: picked >= total };
  };

  const togglePickLine = (projectId: string, material: MaterialTab, rowKey: string): void => {
    togglePickedLine(`${projectId}:${material}:${rowKey}`);
  };

  const statusFor = (projectId: string, material: MaterialTab): PickingStatus =>
    picking[pickingKey(projectId, material)] ?? 'pendiente';

  const togglePick = (projectId: string, material: MaterialTab): void => {
    const key = pickingKey(projectId, material);
    const next: PickingStatus =
      picking[key] === 'despachado' ? 'pendiente' : 'despachado';
    // Optimistic local update first — the badge/stat feedback is instant.
    setPicking((prev) => ({ ...prev, [key]: next }));
    // Report the new state so the shell persists it (no-op without repo).
    onTogglePick?.({ projectId, material, status: next });
  };

  /** Projects with a pending pick per material (tab badges). */
  const pendingCounts = useMemo<Record<ScreenTab, number>>(() => {
    const counts: Record<ScreenTab, number> = {
      herrajes: 0,
      tableros: 0,
      cintillas: 0,
      compras: 0,
    };
    for (const p of projectViews) {
      if (
        p.hardware.length > 0 &&
        picking[pickingKey(p.projectId, 'herrajes')] !== 'despachado'
      ) {
        counts.herrajes += 1;
      }
      if (
        p.materials.length > 0 &&
        picking[pickingKey(p.projectId, 'tableros')] !== 'despachado'
      ) {
        counts.tableros += 1;
      }
      if (
        p.edges.length > 0 &&
        picking[pickingKey(p.projectId, 'cintillas')] !== 'despachado'
      ) {
        counts.cintillas += 1;
      }
    }
    for (const p of projects) {
      for (const list of p.dispatch?.lists ?? []) {
        if (list.status !== 'despachado') counts[list.material] += 1;
      }
    }
    return counts;
  }, [projectViews, projects, picking]);

  const stats = useMemo(
    () => ({
      // A list that left for an older release may still be shown for the same obra.
      projects: new Set([
        ...projects.filter((p) => p.dispatch?.stage !== 'complete').map((p) => p.projectId),
        ...missingRequirements.map((p) => p.projectId),
      ]).size,
      hardwareLines: projectViews.reduce((s, p) => s + p.hardware.length, 0),
      areaM2: projectViews.reduce((s, p) => s + p.totalAreaM2, 0),
      edgeMl: projectViews.reduce((s, p) => s + p.totalEdgeMl, 0),
    }),
    [projectViews, projects, missingRequirements],
  );

  const projectsWithHardware = projectViews.filter((p) => p.hardware.length > 0);
  const projectsWithMaterials = projectViews.filter((p) => p.materials.length > 0);
  const projectsWithEdges = projectViews.filter((p) => p.edges.length > 0);

  // #1173 P0: deep link «Ver picking» — aterriza en el tab correcto de la obra
  // (uno con picking pendiente antes que uno despachado), scrollea al card y
  // lo resalta unos segundos. Una sola vez por handoff; sin obra visible es
  // un no-op honesto. Sin cleanup que cancele el rAF: la re-ejecución que
  // consume el handoff no debe desarmar el scroll ya programado (B1 review).
  useEffect(() => {
    const pid = pickingFocus?.projectId;
    if (!pid) return;
    setPickingFocus(null);
    const inTab = (t: MaterialTab): boolean =>
      projects.some((p) => p.projectId === pid && p.dispatch?.lists.some((l) => l.material === t))
      || (t === 'herrajes'
        ? projectsWithHardware.some((p) => p.projectId === pid)
        : t === 'tableros'
          ? projectsWithMaterials.some((p) => p.projectId === pid)
          : projectsWithEdges.some((p) => p.projectId === pid));
    const presentTabs = visibleMaterialTabs.filter(inTab);
    if (presentTabs.length === 0) return;
    // La preferencia se lee del prop: al montar el estado `picking` todavía
    // no se hidrató, y `initialPicking` es la verdad disponible síncrona.
    const hydrated = new Map(
      (initialPicking ?? []).map((s) => [pickingKey(s.projectId, s.material), s.status]),
    );
    const pending = presentTabs.find(
      (t) => hydrated.get(pickingKey(pid, t)) !== 'despachado',
    );
    setActiveTab(pending ?? presentTabs[0] ?? 'herrajes');
    setFocusedProjectId(pid);
    requestAnimationFrame(() => {
      const el = document.querySelector(`[data-testid="purch-project-${pid}"]`);
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    });
    // Corre una sola vez por handoff; las listas ya están resueltas al montar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickingFocus]);

  // El resaltado expira en su propio efecto, keyed por obra: consumir el
  // handoff (setPickingFocus) no cancela este timer.
  useEffect(() => {
    if (focusedProjectId == null) return;
    const timer = window.setTimeout(() => setFocusedProjectId(null), 2400);
    return () => window.clearTimeout(timer);
  }, [focusedProjectId]);

  /** Release-to-production action shown on every project card. */
  const renderReleaseAction = (
    projectId: string,
    material?: MaterialTab,
  ): ReactNode => {
    if (!canMarkPicked || !onReleaseMaterials) return null;
    // #1165 P1: gate por líneas — si hay líneas y no todas están surtidas,
    // el release se deshabilita con explicación.
    if (material) {
      const total = pickRowKeys(projectId, material).length;
      if (total > 0) {
        const prog = pickProgress(projectId, material, total);
        if (!prog.complete) {
          return (
            <button
              type="button"
              className="btn btn--primary btn--small"
              disabled
              title={`Faltan ${total - prog.picked} de ${total} líneas por surtir`}
              data-testid={`purch-release-blocked-${projectId}`}
            >
              <PackageCheck size={14} strokeWidth={1.5} aria-hidden />
              Material completo ({prog.picked}/{total})
            </button>
          );
        }
      }
    }
    const hasPlanning = planningByProject?.[projectId] !== undefined;
    if (hasPlanning) {
      return (
        <button
          type="button"
          className="btn btn--primary btn--small"
          onClick={() =>
            setExpandedPlanning((prev) => ({ ...prev, [projectId]: !prev[projectId] }))
          }
          aria-expanded={Boolean(expandedPlanning[projectId])}
          data-testid={`purch-release-${projectId}`}
          title="Abre la planificación de materiales: cobertura, reservas y liberación con evidencia"
        >
          <PackageCheck size={14} strokeWidth={1.5} aria-hidden />
          Planificar y liberar
        </button>
      );
    }
    return (
      <button
        type="button"
        className="btn btn--primary btn--small"
        onClick={() => onReleaseMaterials(projectId)}
        data-testid={`purch-release-${projectId}`}
        title="Marca el material de la obra como completo y la libera al piso de producción"
      >
        <PackageCheck size={14} strokeWidth={1.5} aria-hidden />
        Material completo
      </button>
    );
  };

  /** Evidence panel rendered inside a project card when expanded (OC-054). */
  const renderPlanningSection = (projectId: string): ReactNode => {
    const view = planningByProject?.[projectId];
    if (!view || !expandedPlanning[projectId] || !planningHandlers) return null;
    return (
      <MaterialPlanningPanel
        view={view}
        handlers={planningHandlers}
        unitByMaterial={planningUnits}
        labelsByMaterial={stockLabels ?? {}}
        canManage={canMarkPicked}
        testId={`purch-plan-panel-${projectId}`}
      />
    );
  };

  const renderProjectActions = (
    projectId: string,
    material: MaterialTab,
  ): ReactNode => {
    const status = statusFor(projectId, material);
    if (!canMarkPicked) {
      return (
        <span
          className={`status-badge status-badge--${status}`}
          data-testid={`purch-status-${projectId}-${material}`}
        >
          {PICKING_STATUS_LABELS_ES[status]}
        </span>
      );
    }
    if (status === 'despachado') {
      return (
        <div className="purch-card__actions">
          <span
            className="status-badge status-badge--done"
            data-testid={`purch-status-${projectId}-${material}`}
          >
            <CheckCircle2 size={12} strokeWidth={1.5} aria-hidden />
            {PICKING_STATUS_LABELS_ES.despachado}
          </span>
          <button
            type="button"
            className="btn btn--secondary btn--small"
            onClick={() => togglePick(projectId, material)}
            data-testid={`purch-unmark-${projectId}-${material}`}
          >
            Desmarcar
          </button>
        </div>
      );
    }
    return (
      <div className="purch-card__actions">
        <span
          className="status-badge status-badge--open"
          data-testid={`purch-status-${projectId}-${material}`}
        >
          <CircleDashed size={12} strokeWidth={1.5} aria-hidden />
          {PICKING_STATUS_LABELS_ES.pendiente}
        </span>
        <button
          type="button"
          className="btn btn--secondary btn--small"
          onClick={() => togglePick(projectId, material)}
          data-testid={`purch-mark-${projectId}-${material}`}
        >
          <PackageCheck size={14} strokeWidth={1.5} aria-hidden />
          Marcar despachado
        </button>
      </div>
    );
  };

  const renderCanonicalCards = (material: MaterialTab, complete: boolean): ReactNode => (
    <ul className="purch-project-list">
      {canonicalLists(material, complete).map(({ project, dispatch, list }) => {
        const { projectId } = project;
        const view = planningByProject?.[projectId];
        // Released before the rule: its reservations never held balance, so
        // the coverage has nothing true to add to the card.
        const planningUseful = dispatch.stage === 'preparing'
          || (dispatch.stage === 'pending' && !dispatch.unrecorded && view?.coverage.some((line) => line.pendingReserve > 0));
        return (
          <CanonicalDispatchCard
            key={projectId}
            projectId={projectId}
            projectName={project.projectName}
            dispatch={dispatch}
            list={list}
            stock={stock}
            labels={stockLabels}
            units={planningUnits}
            canMark={canMarkPicked}
            focused={focusedProjectId === projectId}
            onPick={onPickCanonical}
            planning={canMarkPicked && view && planningUseful ? {
              expanded: Boolean(expandedPlanning[projectId]),
              onToggle: () => setExpandedPlanning((prev) => ({ ...prev, [projectId]: !prev[projectId] })),
              panel: renderPlanningSection(projectId),
            } : undefined}
          />
        );
      })}
    </ul>
  );

  /** Obras entregadas por completo: fuera de la cola, a mano para corregir. */
  const renderCompleteSection = (material: MaterialTab): ReactNode => {
    const count = canonicalLists(material, true).length;
    if (count === 0) return null;
    return (
      <details
        className="purch-complete"
        open={showComplete}
        onToggle={(event) => setShowComplete(event.currentTarget.open)}
        data-testid={`purch-complete-${material}`}
      >
        <summary>Despacho completo ({count})</summary>
        {renderCanonicalCards(material, true)}
      </details>
    );
  };

  const renderHardwareTab = (): ReactNode => {
    if (projectsWithHardware.length === 0) {
      if (canonicalLists('herrajes', false).length > 0) return null;
      return (
        <EmptyState
          icon={Wrench}
          title="Sin herrajes por despachar"
          description="Los proyectos activos con herrajes resueltos aparecen acá como listas de picking."
        />
      );
    }
    return (
      <ul className="purch-project-list">
        {projectsWithHardware.map((p) => (
          <li
            key={p.projectId}
            className={
              focusedProjectId === p.projectId
                ? 'purch-card purch-card--focus'
                : 'purch-card'
            }
            data-testid={`purch-project-${p.projectId}`}
          >
            <div className="purch-card__header">
              <div className="purch-card__titles">
                <span className="purch-card__name">{p.projectName}</span>
                <span className="purch-card__sub">
                  {p.hardware.length} {p.hardware.length === 1 ? 'línea' : 'líneas'}
                </span>
              </div>
              {renderReleaseAction(p.projectId, 'herrajes')}
              {renderProjectActions(p.projectId, 'herrajes')}
            </div>
            {/* #1165 P1: progreso por línea */}
            <PickProgress picked={pickProgress(p.projectId, 'herrajes', p.hardware.length).picked} total={p.hardware.length} />
            {/* #1165 P2: badge de bloqueo si hay agotados */}
            {(() => {
              const agotados = p.hardware.filter((row) => {
                const row_ = stockFor('herrajes', row.hardwareId);
                return row_ && row_.quantity <= 0;
              }).length;
              return agotados > 0 ? (
                <div className="purch-card__blocker" role="status" data-testid={`purch-blocker-${p.projectId}`}>
                  <AlertTriangle size={14} strokeWidth={1.5} aria-hidden />
                  {agotados} {agotados === 1 ? 'material agotado' : 'materiales agotados'} — creá una OC para cubrir el faltante.
                </div>
              ) : null;
            })()}
            <ul className="purch-card__rows">
              {p.hardware.map((row, i) => {
                const rowKey = row.hardwareId ?? `${p.projectId}-h-${i}`;
                const lineKey = `${p.projectId}:herrajes:${rowKey}`;
                return (
                  <li
                    key={rowKey}
                    className="purch-row"
                  >
                    <PickLineToggle
                      checked={pickedLines.has(lineKey)}
                      onToggle={() => togglePickLine(p.projectId, 'herrajes', rowKey)}
                      testId={`purch-pick-line-${rowKey}`}
                    />
                    <span className="purch-row__name">
                      {row.description}
                      <code className="purch-row__code">{row.code}</code>
                    </span>
                    <div className="purch-row__right">
                      <span className="purch-row__qty">
                        {formatQty(row.purchaseQuantity)} {unitLabel(row.unit)}
                        {row.purchasePackages
                          ? ` · ${row.purchasePackages} paq.`
                          : ''}
                      </span>
                      {renderStockChip('herrajes', row.hardwareId, row.unit)}
                    </div>
                  </li>
                );
              })}
            </ul>
            {renderPlanningSection(p.projectId)}
          </li>
        ))}
      </ul>
    );
  };

  const renderTablerosTab = (): ReactNode => {
    if (projectsWithMaterials.length === 0) {
      if (canonicalLists('tableros', false).length > 0) return null;
      return (
        <EmptyState
          icon={Layers}
          title="Sin tableros por despachar"
          description="Los tableros necesarios por proyecto activo aparecen acá, derivados del despiece."
        />
      );
    }
    return (
      <ul className="purch-project-list">
        {projectsWithMaterials.map((p) => (
          <li
            key={p.projectId}
            className={
              focusedProjectId === p.projectId
                ? 'purch-card purch-card--focus'
                : 'purch-card'
            }
            data-testid={`purch-project-${p.projectId}`}
          >
            <div className="purch-card__header">
              <div className="purch-card__titles">
                <span className="purch-card__name">{p.projectName}</span>
                <span className="purch-card__sub">{formatAreaM2(p.totalAreaM2)}</span>
              </div>
              {renderReleaseAction(p.projectId, 'tableros')}
              {renderProjectActions(p.projectId, 'tableros')}
            </div>
            <PickProgress picked={pickProgress(p.projectId, 'tableros', p.materials.length).picked} total={p.materials.length} />
            <ul className="purch-card__rows">
              {p.materials.map((m) => {
                const lineKey = `${p.projectId}:tableros:${m.key}`;
                return (
                <li key={m.key} className="purch-row">
                  <PickLineToggle
                    checked={pickedLines.has(lineKey)}
                    onToggle={() => togglePickLine(p.projectId, 'tableros', m.key)}
                    testId={`purch-pick-line-${m.key}`}
                  />
                  <span className="purch-row__name">
                    {m.name}
                    {m.thicknessMm ? ` · ${m.thicknessMm} mm` : ''}
                  </span>
                  <div className="purch-row__right">
                    <span className="purch-row__qty">
                      {m.pieces} {m.pieces === 1 ? 'pieza' : 'piezas'} ·{' '}
                      {formatAreaM2(m.areaM2)}
                    </span>
                    {renderStockChip('tableros', m.materialId)}
                  </div>
                </li>
                );
              })}
            </ul>
            {p.sheetEstimates && p.sheetEstimates.length > 0 ? (
              <div className="purch-card__sheets">
                <span className="purch-card__sheets-title">
                  Planchas estimadas
                </span>
                {p.sheetEstimates.map((s) => (
                  <div key={s.materialId} className="purch-card__sheets-row">
                    <span>
                      {hasSheetCount(s)
                        ? `${s.name} · ~${s.estimatedSheets} plancha${s.estimatedSheets === 1 ? '' : 's'} (${s.sheetWidthMm}×${s.sheetLengthMm} mm)`
                        : missingSheetFormatMessage([s])}
                    </span>
                    {renderStockChip('tableros', s.materialId)}
                  </div>
                ))}
                <span className="purch-card__sheets-note">
                  Estimado — nesting real en software de corte
                </span>
              </div>
            ) : null}
            {renderPlanningSection(p.projectId)}
          </li>
        ))}
      </ul>
    );
  };

  const renderCintillasTab = (): ReactNode => {
    if (projectsWithEdges.length === 0) {
      if (canonicalLists('cintillas', false).length > 0) return null;
      return (
        <EmptyState
          icon={Ruler}
          title="Sin cintillas por despachar"
          description="Los cantos en metros lineales por proyecto activo aparecen acá."
        />
      );
    }
    return (
      <ul className="purch-project-list">
        {projectsWithEdges.map((p) => (
          <li
            key={p.projectId}
            className={
              focusedProjectId === p.projectId
                ? 'purch-card purch-card--focus'
                : 'purch-card'
            }
            data-testid={`purch-project-${p.projectId}`}
          >
            <div className="purch-card__header">
              <div className="purch-card__titles">
                <span className="purch-card__name">{p.projectName}</span>
                <span className="purch-card__sub">
                  {p.totalEdgeMl.toLocaleString('es-AR', { maximumFractionDigits: 2 })}{' '}
                  ml
                </span>
              </div>
              {renderReleaseAction(p.projectId, 'cintillas')}
              {renderProjectActions(p.projectId, 'cintillas')}
            </div>
            <PickProgress picked={pickProgress(p.projectId, 'cintillas', p.edges.length).picked} total={p.edges.length} />
            <ul className="purch-card__rows">
              {p.edges.map((e) => {
                const lineKey = `${p.projectId}:cintillas:${e.key}`;
                return (
                <li key={e.key} className="purch-row">
                  <PickLineToggle
                    checked={pickedLines.has(lineKey)}
                    onToggle={() => togglePickLine(p.projectId, 'cintillas', e.key)}
                    testId={`purch-pick-line-${e.key}`}
                  />
                  <span className="purch-row__name">
                    {e.name}
                    {e.thicknessMm ? ` · ${e.thicknessMm} mm` : ''}
                  </span>
                  <div className="purch-row__right">
                    <span className="purch-row__qty">
                      {e.ml.toLocaleString('es-AR', { maximumFractionDigits: 2 })}{' '}
                      ml
                    </span>
                    {renderStockChip('cintillas', e.edgeId)}
                  </div>
                </li>
                );
              })}
            </ul>
            {renderPlanningSection(p.projectId)}
          </li>
        ))}
      </ul>
    );
  };

  const renderComprasTab = (): ReactNode => {
    const canEditStock =
      canMarkPicked && onRecordStockMovement != null && onUpsertStockMin != null;
    const canEditPurchasing =
      canMarkPicked &&
      onSaveSupplier != null &&
      onSavePurchaseOrder != null &&
      onEmitPurchaseOrder != null &&
      onCancelPurchaseOrder != null &&
      onReceivePurchaseOrder != null;
    return (
      <div className="purch-compras">
        <WorkspaceTabs
          tabs={[
            { id: 'stock', label: 'Stock' },
            { id: 'purchase', label: 'Órdenes y proveedores' },
          ]}
          activeTab={comprasTab}
          onTabChange={setComprasTab}
          ariaLabel="Compras"
          idPrefix="purch-compras"
          testIdPrefix="purch-compras"
        />
        <div
          id={`purch-compras-panel-${comprasTab}`}
          role="tabpanel"
          aria-labelledby={`purch-compras-tab-${comprasTab}`}
        >
        {comprasTab === 'stock' ? (
          <StockPanel
            stock={stock ?? []}
            movements={stockMovements}
            labels={stockLabels}
            catalogOptions={stockCatalogOptions}
            canEdit={canEditStock}
            onRecordMovement={async (payload) => {
              if (onRecordStockMovement) await onRecordStockMovement(payload);
            }}
            onSetMin={async (payload) => {
              if (onUpsertStockMin) await onUpsertStockMin(payload);
            }}
            prices={stockPrices}
            showCosts={showStockCosts}
            currency={currency}
          />
        ) : (
          <PurchaseOrdersPanel
            suppliers={suppliers ?? []}
            orders={purchaseOrders ?? []}
            canEdit={canEditPurchasing}
            catalogOptions={stockCatalogOptions}
            onSaveSupplier={async (data) => {
              if (onSaveSupplier) await onSaveSupplier(data);
            }}
            onDeactivateSupplier={async (id) => {
              if (onDeactivateSupplier) await onDeactivateSupplier(id);
            }}
            onSavePurchaseOrder={async (data) => {
              if (onSavePurchaseOrder) await onSavePurchaseOrder(data);
            }}
            onEmitPurchaseOrder={async (id) => {
              if (onEmitPurchaseOrder) await onEmitPurchaseOrder(id);
            }}
            onCancelPurchaseOrder={async (id) => {
              if (onCancelPurchaseOrder) await onCancelPurchaseOrder(id);
            }}
            onReceivePurchaseOrder={async (id, lines, idempotencyKey) => {
              if (onReceivePurchaseOrder) await onReceivePurchaseOrder(id, lines, idempotencyKey);
            }}
          />
        )}
        </div>
      </div>
    );
  };

  return (
    <section className="purch-landing" aria-label="Compras y almacén">
      <PageHeader
        title="Almacén"
        subtitle="Listas de picking de herrajes, tableros y cintillas, gestión de stock y órdenes de compra."
        icon={<Warehouse size={16} strokeWidth={1.5} />}
        secondaryActions={
          onOpenDashboard ? (
            <button
              type="button"
              className="btn btn--secondary btn--small"
              onClick={onOpenDashboard}
              data-testid="purch-goto-dashboard"
            >
              <LayoutDashboard size={14} strokeWidth={1.5} />
              Dashboard
            </button>
          ) : undefined
        }
        contextualControls={
          <span className="purch-landing__badge">
            <Warehouse size={14} strokeWidth={1.5} aria-hidden />
            {stats.projects} {stats.projects === 1 ? 'proyecto activo' : 'proyectos activos'}
          </span>
        }
      />

      {/* Tabs */}
      <WorkspaceTabs
        tabs={visibleTabs.map((tab) => ({
          id: tab,
          label: TAB_LABELS[tab],
          count:
            tab !== 'compras' && pendingCounts[tab] > 0
              ? pendingCounts[tab]
              : undefined,
        }))}
        activeTab={effectiveTab}
        onTabChange={setActiveTab}
        ariaLabel="Tabs de compras y almacén"
        idPrefix="purch"
        testIdPrefix="purch"
      />

      <div
        className="purch-panel"
        id={`purch-panel-${effectiveTab}`}
        role="tabpanel"
        aria-labelledby={`purch-tab-${effectiveTab}`}
        data-testid={`purch-panel-${effectiveTab}`}
      >
        {effectiveTab === 'compras' ? null : (
          <>
            {pickingUnavailable ? (
              <div className="purch-card__blocker" role="alert" data-testid="purch-picking-unavailable">
                <AlertTriangle size={14} strokeWidth={1.5} aria-hidden />
                No se pudo leer qué listas ya salieron. Las obras con liberación de producción no se muestran hasta
                recargar la pantalla.
              </div>
            ) : null}
            <MissingRequirementsList
              projects={missingRequirements}
              canManage={canMarkPicked}
              onDerive={planningHandlers?.onDerive}
            />
            {canonicalLists(effectiveTab, false).length > 0 ? renderCanonicalCards(effectiveTab, false) : null}
            {effectiveTab === 'herrajes' ? renderHardwareTab() : null}
            {effectiveTab === 'tableros' ? renderTablerosTab() : null}
            {effectiveTab === 'cintillas' ? renderCintillasTab() : null}
            {renderCompleteSection(effectiveTab)}
          </>
        )}
        {effectiveTab === 'compras' ? renderComprasTab() : null}
      </div>
    </section>
  );
}
