/**
 * Production hub — Plan de Corte 2D, Requisición de Almacén y Exportaciones de Taller (F115).
 *
 * - Plan de corte 2D con dos estrategias (F126): sierra guillotina o CNC nesting
 *   (MaxRects, mezcla piezas grandes y chicas con espaciado de fresa).
 * - Requisición exacta de tableros completos para Almacén.
 * - Visor interactivo; secuencia de cortes paso a paso solo en modo sierra.
 * - Exportación exclusiva por estrategia: sierra → PDF + Optimizer XLSX;
 *   nesting → DXF R12 (tableros nesteados o piezas sueltas).
 */

import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { Zap } from 'lucide-react';
import type {
  MaterialBoard,
  Project,
  ProductionCutRow,
  CutPlan,
  CutPlanConfig,
  CutStrategy,
  ManufacturingLabelProjection,
  ReleaseCuttingDemandBase,
  CutTrimMargins,
} from '@granete/domain';
import { planMatchesReleaseBase } from '@granete/domain';
import type { ReleaseCutPlanSaveResult } from '@granete/storage';
import {
  estimateBoardSheets,
  hasSheetCount,
  generateProjectMaterialSummary,
  optimizeCutPlan,
  projectSheetCutProgram,
  DEFAULT_CUT_PLAN_CONFIG,
  DEFAULT_TOOL_SPACING_MM,
  type Catalog,
} from '@granete/domain';
import { ProductionBoardView } from './ProductionBoardView';
import { cutPlanOutdatedForMachine, MACHINE_CONFIG_BLOCKER_CODES } from './cutPlanMachineConfig';
import { machineOutputOriginLabel } from '../settings/machineOutputLabels';

const TRIM_FIELDS: readonly { readonly side: keyof CutTrimMargins; readonly label: string }[] = [
  { side: 'topMm', label: 'Sup:' },
  { side: 'bottomMm', label: 'Inf:' },
  { side: 'leftMm', label: 'Izq:' },
  { side: 'rightMm', label: 'Der:' },
];

/** #1818: a value the machine pins reads as locked, not as an open field. */
const PINNED_INPUT_STYLE: CSSProperties = {
  background: 'var(--surface-muted)',
  color: 'var(--text-secondary)',
  cursor: 'not-allowed',
};

/**
 * Display-only summary of the #591 configured cutting target (resolved by
 * the export-layer resolver in the app shell — the panel never infers
 * compatibility). `ready=false` carries the blocker reason to show BEFORE
 * any download attempt; null means no machine output configured (legacy
 * generic PTX path).
 */
export interface CuttingOutputTargetView {
  readonly status: 'loading' | 'error' | 'configured-ready' | 'configured-blocked' | 'stale';
  readonly machineLabel: string;
  readonly formatLabel: string;
  readonly profileLabel: string;
  readonly ready: boolean;
  readonly blockerMessage: string;
  readonly blockerCode?: string;
  readonly recoveryHint?: string;
  /**
   * #1769: the selected output only accepts sheets that open with a
   * longitudinal rip; the plan generated here must respect it.
   */
  readonly requiresLongitudinalRipFirst?: boolean;
  /**
   * The saw kerf (mm) the selected output's receiver pins (#1817). It governs
   * every generation and locks the field; a persisted plan with another kerf
   * is outdated for this machine (#1818).
   */
  readonly sawKerfMm?: number;
  /**
   * The trim margins (mm) the selected output's receiver pins (#1817; the
   * PTX gate rejects any other). Same rule as the kerf.
   */
  readonly cutTrimMm?: {
    readonly topMm: number;
    readonly bottomMm: number;
    readonly leftMm: number;
    readonly rightMm: number;
  };
  /**
   * #1769: the selected output was never validated on the machine — the
   * download must say so where it happens, not only in Settings.
   */
  readonly notMachineValidated?: boolean;
}

export type ProductionOrderOptimizationPanelProps = {
  readonly project: Project;
  readonly catalog: Catalog | null;
  readonly cutRows: readonly ProductionCutRow[] | null;
  /** Workshop-level default (F133); the project's persisted plan always wins. */
  readonly defaultCutStrategy?: CutStrategy;
  /**
   * #1818 — the machine's mounted-disc kerf and trims (Ajustes → Producción y
   * máquinas): new plans start with them where the output pins nothing.
   */
  readonly defaultSawKerfMm?: number;
  readonly defaultTrimMargins?: CutTrimMargins;
  /**
   * Persists the plan; may return the honest storage outcome — the panel only
   * reports success on a confirmed write (#739 review).
   */
  readonly onSaveCutPlan?: (cutPlan: CutPlan) => ReleaseCutPlanSaveResult | void;
  readonly onExportCutPlanPdf?: (cutPlan: CutPlan) => void;
  readonly onExportOptimizer?: () => void;
  readonly onExportCutPlanDxf?: (cutPlan: CutPlan, variant: 'sheets' | 'pieces') => void;
  readonly onExportCutPlanPtx?: (
    cutPlan: CutPlan,
    mode?: 'unified' | 'by-material',
    manufacturingLabels?: ManufacturingLabelProjection,
  ) => void;
  readonly cuttingOutputTarget?: CuttingOutputTargetView | null;
  readonly resolveCuttingOutputTarget?: (
    cutPlan: CutPlan,
    labels?: {
      readonly manufacturingLabels?: ManufacturingLabelProjection;
      readonly partLabels?: readonly unknown[];
    },
  ) => CuttingOutputTargetView | null;
  readonly exportBusy?: boolean;
  /**
   * #1005 K3 — machining target summary (KDT). Same view contract as the
   * cutting target; null = no machining selection configured.
   */
  readonly machiningOutputTarget?: CuttingOutputTargetView | null;
  /** Project-level KDT program export (frozen release authority inside). */
  readonly onExportMachiningKdt?: () => void | Promise<void>;
  /**
   * #793 — neutral frozen per-piece manufacturing label projection of the
   * release (when this panel prepares an exact liberation). Forwarded to the
   * PTX export so the r5 route consumes its PARTS_INF/PARTS_UDI authority
   * from frozen release truth; absent for legacy plans (r5 export then blocks
   * with the actionable reason instead of rebuilding labels from live data).
   */
  readonly manufacturingLabels?: ManufacturingLabelProjection;
  /**
   * #793 — the projection's export-layer label mapping (async digests for CNC
   * drawing refs), precomputed by the release screen. Feeds the readiness
   * resolver so the export button reflects the SAME labeled-job gate the
   * serialization route enforces (never a parallel truth).
   */
  readonly partLabels?: readonly unknown[];
  /**
   * #739 — plan persisted for the EXACT release this panel is preparing
   * (undefined = legacy project-scoped view; null = no stored plan).
   */
  readonly initialCutPlan?: CutPlan | null;
  /**
   * #739 review — the EXPLICIT context gate. `legacy` is the only mode where
   * the live project view may generate/export; a canonical obra must be
   * `ready` (verified frozen base) to generate or export at all. `loading`
   * and `error` are NOT a license to reuse a previously generated plan —
   * absence of a verified base never equals legacy.
   */
  readonly demandGate?: OptimizationDemandGate;
  /** #739 — shown when the Optimizer XLSX isn't connected to the exact plan. */
  readonly optimizerUnavailableReason?: string | null;
  /** #739 review — shown when DXF output is not connected to the exact plan. */
  readonly dxfUnavailableReason?: string | null;
};

/** #739 review — discriminates legacy from canonical loading/error/ready. */
export type OptimizationDemandGate =
  | { readonly mode: 'legacy' }
  | { readonly mode: 'canonical'; readonly status: 'loading' }
  | { readonly mode: 'canonical'; readonly status: 'error'; readonly message: string }
  | {
      readonly mode: 'canonical';
      readonly status: 'ready';
      readonly base: ReleaseCuttingDemandBase;
    };

export function ProductionOrderOptimizationPanel({
  project,
  catalog,
  cutRows,
  defaultCutStrategy,
  defaultSawKerfMm,
  defaultTrimMargins,
  onSaveCutPlan,
  onExportCutPlanPdf,
  onExportOptimizer,
  onExportCutPlanDxf,
  onExportCutPlanPtx,
  machiningOutputTarget,
  onExportMachiningKdt,
  cuttingOutputTarget = null,
  resolveCuttingOutputTarget,
  exportBusy = false,
  initialCutPlan,
  demandGate = { mode: 'legacy' },
  manufacturingLabels,
  partLabels,
  optimizerUnavailableReason = null,
  dxfUnavailableReason = null,
}: ProductionOrderOptimizationPanelProps): ReactNode {
  // #739 — the release-scoped plan (when this panel prepares an exact
  // liberation) wins over the project's legacy single-slot plan.
  const seededPlan = initialCutPlan !== undefined ? initialCutPlan : project.cutPlan;
  // Cut strategy dispatch (F126 saw/nesting + F133 workshop default):
  // the project's persisted plan wins, then the taller default, then sierra.
  const [cutStrategy, setCutStrategy] = useState<CutStrategy>(
    seededPlan?.config.cutStrategy ?? defaultCutStrategy ?? 'saw-guillotine',
  );
  const [toolSpacingMm, setToolSpacingMm] = useState<number>(
    seededPlan?.config.toolSpacingMm ?? DEFAULT_TOOL_SPACING_MM,
  );
  const isNesting = cutStrategy === 'cnc-nesting';
  // Cut Configuration parameters.
  // #1818: one source of truth. What the selected output's receiver pins wins
  // always (and its field is locked); then what the user typed, the persisted
  // plan, the workshop's machine setting and the optimizer default. `null` =
  // the user did not touch the field, so a selection that loads late applies.
  const machineCut = isNesting ? null : cuttingOutputTarget;
  const pinnedKerfMm = machineCut?.sawKerfMm;
  const pinnedTrim = machineCut?.cutTrimMm;
  const machineOrigin = cuttingOutputTarget
    ? machineOutputOriginLabel(
        cuttingOutputTarget.machineLabel,
        cuttingOutputTarget.profileLabel,
        cuttingOutputTarget.formatLabel,
      )
    : '';
  const [typedKerfMm, setTypedKerfMm] = useState<number | null>(null);
  const [typedTrim, setTypedTrim] = useState<Partial<CutTrimMargins>>({});
  const sawKerfMm =
    pinnedKerfMm ??
    typedKerfMm ??
    seededPlan?.config.sawKerfMm ??
    defaultSawKerfMm ??
    DEFAULT_CUT_PLAN_CONFIG.sawKerfMm;
  const trimValue = (side: keyof CutTrimMargins): number =>
    pinnedTrim?.[side] ??
    typedTrim[side] ??
    seededPlan?.config.trim[side] ??
    defaultTrimMargins?.[side] ??
    DEFAULT_CUT_PLAN_CONFIG.trim[side];
  const trimTopMm = trimValue('topMm');
  const trimBottomMm = trimValue('bottomMm');
  const trimLeftMm = trimValue('leftMm');
  const trimRightMm = trimValue('rightMm');
  const [allowRotationNoGrain, setAllowRotationNoGrain] = useState<boolean>(
    seededPlan?.config.allowRotationNoGrain ?? DEFAULT_CUT_PLAN_CONFIG.allowRotationNoGrain,
  );
  const [deductEdgeBand, setDeductEdgeBand] = useState<boolean>(
    seededPlan?.config.deductEdgeBand ?? DEFAULT_CUT_PLAN_CONFIG.deductEdgeBand,
  );

  // Current active CutPlan (stored in state or loaded from project/release)
  const [cutPlanState, setCutPlanState] = useState<CutPlan | null>(seededPlan ?? null);
  const [activeSheetIndex, setActiveSheetIndex] = useState<number>(0);
  const [selectedStepIndex, setSelectedStepIndex] = useState<number | null>(null);
  // #739 — honest save lifecycle: never claim success before persistence
  // actually resolves, and surface real failures.
  const [saveState, setSaveState] = useState<
    { kind: 'idle' } | { kind: 'saving' } | { kind: 'ok' } | { kind: 'error'; message: string }
  >({ kind: 'idle' });
  // Operational choice for THIS download (the only place bundling is chosen).
  const [ptxMode, setPtxMode] = useState<'unified' | 'by-material'>('unified');

  const currentCutPlan = cutPlanState ?? seededPlan ?? null;

  // Distinct materials of the active plan (same grouping key as the export:
  // materialCode with materialName fallback) — drives the download preview.
  const planMaterials = useMemo(() => {
    const sheets = currentCutPlan?.sheets ?? [];
    const byKey = new Map<string, string>();
    for (const sheet of sheets) {
      const key = sheet.materialCode || sheet.materialName || 'DEFAULT';
      if (!byKey.has(key)) byKey.set(key, sheet.materialName || key);
    }
    return [...byKey.entries()].map(([code, name]) => ({ code, name }));
  }, [currentCutPlan]);

  const activeCuttingOutputTarget = useMemo(
    () =>
      currentCutPlan && resolveCuttingOutputTarget
        ? resolveCuttingOutputTarget(currentCutPlan, manufacturingLabels ? {
            manufacturingLabels,
            ...(partLabels !== undefined ? { partLabels } : {}),
          } : undefined)
        : cuttingOutputTarget,
    [currentCutPlan, cuttingOutputTarget, resolveCuttingOutputTarget, manufacturingLabels, partLabels],
  );

  // #739 — with a frozen release demand the pre-plan estimate must NOT be
  // derived from the live project; the exact requisition comes from the
  // generated plan itself.
  const isCanonical = demandGate.mode === 'canonical';
  const summary = useMemo(() => {
    if (!catalog || isCanonical) return null;
    try {
      return generateProjectMaterialSummary(project, catalog);
    } catch {
      return null;
    }
  }, [project, catalog, isCanonical]);

  const sheetEstimates = useMemo(() => {
    if (!summary || !catalog) return [];
    return estimateBoardSheets(
      summary.materials,
      catalog.materials,
      null,
    );
  }, [summary, catalog]);

  // #1769 review: a demand the optimizer cannot represent (e.g. a piece as
  // wide as the board under a rip-first output) shows its named reason here
  // instead of escaping the click handler.
  const [generateError, setGenerateError] = useState<string | null>(null);

  const handleGenerateCutPlan = () => {
    // #739 review — canonical generation REQUIRES the verified frozen base:
    // loading/error/absent demand never authorizes a plan from live rows.
    if (isCanonical && demandGate.status !== 'ready') return;
    if (!cutRows || cutRows.length === 0) return;
    const config: CutPlanConfig = {
      sawKerfMm: Math.max(0, sawKerfMm),
      trim: {
        topMm: Math.max(0, trimTopMm),
        bottomMm: Math.max(0, trimBottomMm),
        leftMm: Math.max(0, trimLeftMm),
        rightMm: Math.max(0, trimRightMm),
      },
      deductEdgeBand,
      allowRotationNoGrain,
      minRemnantLengthMm: DEFAULT_CUT_PLAN_CONFIG.minRemnantLengthMm,
      minRemnantWidthMm: DEFAULT_CUT_PLAN_CONFIG.minRemnantWidthMm,
      preferLongitudinalRips: true,
      ...(cuttingOutputTarget?.requiresLongitudinalRipFirst === true
        ? { requireLongitudinalRipFirst: true }
        : {}),
      heuristic: 'guillotine-hybrid',
      cutStrategy,
      ...(cutStrategy === 'cnc-nesting' ? { toolSpacingMm: Math.max(0, toolSpacingMm) } : {}),
    };

    let generated: ReturnType<typeof optimizeCutPlan>;
    try {
      generated = optimizeCutPlan(
        project.id,
        cutRows,
        catalog?.materials ?? [],
        config,
        project.name,
      );
    } catch (error) {
      setGenerateError(
        error instanceof Error && error.message
          ? error.message
          : 'No se pudo generar el plan de corte con esta demanda.',
      );
      return;
    }
    setGenerateError(null);
    // #739 — a plan generated from the frozen demand carries its exact
    // release pin: changing the liberation invalidates the plan, never
    // retargets it.
    const base = demandGate.mode === 'canonical' && demandGate.status === 'ready'
      ? demandGate.base
      : null;
    const newPlan = base ? { ...generated, releaseBase: base } : generated;

    // The fields keep describing the plan on screen even if the machine
    // selection is reloading and briefly pins nothing.
    if (!isNesting) setTypedKerfMm(config.sawKerfMm);
    setTypedTrim(config.trim);
    setCutPlanState(newPlan);
    setActiveSheetIndex(0);
    setSelectedStepIndex(null);
    setSaveState({ kind: 'idle' });
  };

  const handleSavePlan = () => {
    if (!currentCutPlan) return;
    if (!onSaveCutPlan) return;
    // Defense in depth: the button is disabled, but the handler itself must
    // never persist while the canonical base is unverified or the plan
    // belongs to another liberation.
    if (saveBlocked) return;
    setSaveState({ kind: 'saving' });
    try {
      const result = onSaveCutPlan(currentCutPlan);
      // #739 review — success is declared ONLY on a confirmed write. A
      // storage failure keeps the plan usable on this screen, but that is
      // memory, not a saved plan — and the user must hear the difference.
      if (result && result.kind === 'memory-only') {
        setSaveState({
          kind: 'error',
          message:
            'No se pudo guardar en este navegador. El plan sigue disponible en esta pantalla, pero puede perderse al recargar.',
        });
        return;
      }
      // #739 review R2 — canonical persistence must CONFIRM the write. The
      // canonical callback returning void is a composition defect, never a
      // success; only the legacy project-scoped view may resolve on void.
      if (isCanonical && result?.kind !== 'saved') {
        setSaveState({
          kind: 'error',
          message:
            'El guardado no confirmó la escritura del plan. El plan sigue en esta pantalla; reintentá desde la liberación verificada.',
        });
        return;
      }
      setSaveState({ kind: 'ok' });
    } catch (err) {
      setSaveState({
        kind: 'error',
        message:
          err instanceof Error
            ? `No se pudo guardar el plan: ${err.message}`
            : 'No se pudo guardar el plan',
      });
    }
  };

  const handleExportPdf = () => {
    if (!currentCutPlan) return;
    onExportCutPlanPdf?.(currentCutPlan);
  };

  const handleExportDxf = (variant: 'sheets' | 'pieces') => {
    if (!currentCutPlan) return;
    onExportCutPlanDxf?.(currentCutPlan, variant);
  };

  const handleExportPtx = () => {
    if (!currentCutPlan) return;
    onExportCutPlanPtx?.(currentCutPlan, ptxMode, manufacturingLabels);
  };

  const activeSheet = currentCutPlan?.sheets[activeSheetIndex] ?? null;
  // The sequence sidebar is governed by the SAME validated projection the
  // board view uses: stale sheet.instructions are never a visual authority
  // when a cutProgram exists and must be validated (#650 PR #655 R3).
  const activeProjection = useMemo(
    () => (activeSheet ? projectSheetCutProgram(activeSheet) : null),
    [activeSheet],
  );
  // Result rendering follows the GENERATED plan, not the live selector: the
  // selector only sets the parameters of the NEXT generation (R4).
  const activePlanIsNesting = activeSheet?.strategy === 'cnc-nesting';
  // Exports follow the GENERATED plan, not the live selector: the file must
  // always match the strategy that produced the layout on screen.
  const planStrategy = currentCutPlan?.config.cutStrategy ?? cutStrategy;

  // #739 review — a canonical context that is not VERIFIED (loading or
  // failed demand) must not leave a previously generated plan exportable:
  // "sin base verificada" never behaves like legacy.
  const canonicalBase =
    demandGate.mode === 'canonical' && demandGate.status === 'ready' ? demandGate.base : null;
  const canonicalBlocked = isCanonical && canonicalBase == null;
  const canonicalBlockedReason =
    demandGate.mode === 'canonical' && demandGate.status === 'loading'
      ? 'Esperando el despiece congelado de la liberación…'
      : demandGate.mode === 'canonical' && demandGate.status === 'error'
        ? demandGate.message
        : null;
  // #739 — a saved/generated plan only applies to the EXACT release it was
  // generated from (defense in depth: the shell already keys storage and
  // remounts by release, but a mismatched pin must never silently govern
  // exports).
  const planBaseMismatch =
    currentCutPlan != null &&
    canonicalBase != null &&
    !planMatchesReleaseBase(currentCutPlan, canonicalBase);
  // #739 — parameter drift: the selectors describe the NEXT generation; if
  // they differ from the active plan's config, the on-screen result does NOT
  // include them and exporting it would misrepresent the configuration.
  const configDrift = useMemo(() => {
    if (!currentCutPlan) return false;
    const c = currentCutPlan.config;
    // Legacy plans predate cutStrategy/toolSpacingMm in the persisted config:
    // an absent strategy means saw-guillotine and an absent spacing means the
    // default — normalizing both sides avoids a false drift on old plans.
    return (
      (c.cutStrategy ?? 'saw-guillotine') !== cutStrategy ||
      c.sawKerfMm !== Math.max(0, sawKerfMm) ||
      c.trim.topMm !== Math.max(0, trimTopMm) ||
      c.trim.bottomMm !== Math.max(0, trimBottomMm) ||
      c.trim.leftMm !== Math.max(0, trimLeftMm) ||
      c.trim.rightMm !== Math.max(0, trimRightMm) ||
      c.deductEdgeBand !== deductEdgeBand ||
      c.allowRotationNoGrain !== allowRotationNoGrain ||
      (cutStrategy === 'cnc-nesting' &&
        (c.toolSpacingMm ?? DEFAULT_TOOL_SPACING_MM) !== Math.max(0, toolSpacingMm))
    );
  }, [currentCutPlan, cutStrategy, sawKerfMm, trimTopMm, trimBottomMm, trimLeftMm, trimRightMm, deductEdgeBand, allowRotationNoGrain, toolSpacingMm]);
  // #1818 — a saw plan generated with parameters the selected output does not
  // accept is flagged here, before any download attempt. The compiler gates
  // stay as the safety net; the plan is never regenerated on its own.
  const machineOutdated =
    !planBaseMismatch && cutPlanOutdatedForMachine(currentCutPlan, machineCut);
  const machineConfigBlocker =
    machineOutdated &&
    MACHINE_CONFIG_BLOCKER_CODES.has(activeCuttingOutputTarget?.blockerCode ?? '');
  const generateDisabled =
    exportBusy || !cutRows || cutRows.length === 0 || canonicalBlocked;
  // Exports are blocked while the visible result does not represent the
  // current configuration, the current release, or while the canonical base
  // is not verified (loading/error) — the previous plan is not exportable.
  const exportsStale =
    configDrift || machineOutdated || planBaseMismatch || canonicalBlocked;
  // #739 review R2 — saving is blocked under the SAME base conditions: with
  // an unverified base (or a plan from another liberation) there is nothing
  // that can be persisted honestly for THIS screen.
  const saveBlocked = canonicalBlocked || planBaseMismatch;

  return (
    <div className="prod-opt" data-testid="prod-hub-optimizacion">
      {/* 1. CONFIGURATION BAR */}
      <section
        className="prod-opt__config-section"
        data-testid="prod-opt-config"
        style={{
          background: 'var(--surface-card)',
          border: '1px solid var(--border-default)',
          borderRadius: 'var(--radius-lg, 8px)',
          padding: '16px 20px',
          marginBottom: '20px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <div>
            <h3 style={{ margin: 0, fontSize: '1.1em', fontWeight: 600 }}>Parámetros del Plan de Corte 2D</h3>
            <p style={{ margin: '2px 0 0', fontSize: '0.85em', color: 'var(--text-muted)' }}>
              {isNesting
                ? 'El nesting CNC mezcla piezas grandes y chicas en el mismo tablero; ajustá el espaciado de fresa y el refilado.'
                : 'Ajustá el disco de corte, refilado de 4 lados y sobrecorte para optimizar el material.'}
            </p>
          </div>
          {currentCutPlan && (
            <span style={{ fontSize: '0.82em', color: 'var(--text-muted)', background: 'var(--surface-muted)', padding: '4px 8px', borderRadius: 4 }}>
              Plan activo · {new Date(currentCutPlan.generatedAt).toLocaleString()}
            </span>
          )}
        </div>

        {machineOutdated ? (
          <div
            role="alert"
            data-testid="prod-opt-machine-outdated"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: 12,
              alignItems: 'center',
              justifyContent: 'space-between',
              margin: '0 0 12px',
              padding: '12px 16px',
              background: 'var(--surface-muted)',
              border: '1px solid var(--warning-700)',
              borderRadius: 'var(--radius-md)',
            }}
          >
            <div style={{ flex: '1 1 260px', fontSize: '0.9em' }}>
              <strong style={{ color: 'var(--warning-700)' }}>Plan desactualizado para esta máquina</strong>
              <p style={{ margin: '4px 0 0', color: 'var(--text-secondary)' }}>
                Se generó con otra configuración de corte que la de {machineOrigin}. Regeneralo antes de descargar.
              </p>
            </div>
            <button
              type="button"
              className="btn btn--primary btn--small"
              onClick={handleGenerateCutPlan}
              disabled={generateDisabled}
              data-testid="prod-opt-machine-regenerate"
              title={canonicalBlockedReason ?? undefined}
            >
              Regenerar con la configuración de la máquina
            </button>
          </div>
        ) : null}

        {/* Strategy selector (F126/F133) — same radio pattern as Ajustes →
            Ingeniería y Producción so both screens read identically. */}
        <div style={{ marginBottom: 12 }} role="radiogroup" aria-label="Tipo de corte" data-testid="prod-opt-strategy">
          <label style={{ display: 'block', fontSize: '0.85em', fontWeight: 500, marginBottom: 4 }}>
            Tipo de corte
          </label>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 'var(--text-sm)' }}>
              <input
                type="radio"
                name="cutStrategy"
                value="saw-guillotine"
                checked={!isNesting}
                onChange={() => setCutStrategy('saw-guillotine')}
                data-testid="prod-opt-strategy-saw"
              />
              <span><strong>Sierra (guillotina):</strong> cortes rectos de borde a borde, con kerf y secuencia paso a paso.</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 'var(--text-sm)' }}>
              <input
                type="radio"
                name="cutStrategy"
                value="cnc-nesting"
                checked={isNesting}
                onChange={() => setCutStrategy('cnc-nesting')}
                data-testid="prod-opt-strategy-nesting"
              />
              <span><strong>CNC nesting:</strong> piezas anidadas libremente con espaciado de fresa; el plan se exporta en DXF.</span>
            </label>
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '16px',
            alignItems: 'center',
            background: 'var(--surface-muted)',
            padding: '12px 16px',
            borderRadius: 'var(--radius-md)',
          }}
        >
          {isNesting ? (
            <label
              style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: '0.85em' }}
              title="Distancia mínima entre piezas: diámetro de fresa + margen de seguridad."
            >
              <span>Espaciado fresa (mm)</span>
              <input
                type="number"
                min={0}
                max={30}
                step={0.5}
                value={toolSpacingMm}
                onChange={(e) => setToolSpacingMm(Number(e.target.value))}
                style={{ width: 75, padding: '4px 6px', borderRadius: 4, border: '1px solid var(--border-default)' }}
              />
            </label>
          ) : (
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: '0.85em' }}>
              <span>Disco / Kerf (mm)</span>
              <input
                type="number"
                min={0}
                max={15}
                step={0.1}
                value={sawKerfMm}
                readOnly={pinnedKerfMm !== undefined}
                aria-describedby={pinnedKerfMm !== undefined ? 'prod-opt-machine-pinned' : undefined}
                onChange={(e) => setTypedKerfMm(Number(e.target.value))}
                style={{
                  width: 75,
                  padding: '4px 6px',
                  borderRadius: 4,
                  border: '1px solid var(--border-default)',
                  ...(pinnedKerfMm !== undefined ? PINNED_INPUT_STYLE : {}),
                }}
              />
            </label>
          )}

          {/* 4-sided Trim Margins */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <span style={{ fontSize: '0.85em', fontWeight: 500 }}>Refilados (mm):</span>
            {TRIM_FIELDS.map(({ side, label }) => (
              <label key={side} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: '0.8em' }}>
                <span>{label}</span>
                <input
                  type="number"
                  min={0}
                  max={50}
                  value={trimValue(side)}
                  readOnly={pinnedTrim !== undefined}
                  aria-describedby={pinnedTrim !== undefined ? 'prod-opt-machine-pinned' : undefined}
                  onChange={(e) => {
                    const value = Number(e.target.value);
                    setTypedTrim((prev) => ({ ...prev, [side]: value }));
                  }}
                  style={{ width: 50, padding: '3px 4px', ...(pinnedTrim ? PINNED_INPUT_STYLE : {}) }}
                />
              </label>
            ))}
          </div>

          <label
            style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.85em', cursor: 'pointer' }}
            title="Descuenta el grosor del tapacanto en el corte. Desactívalo si tu enchapadora tiene pre-fresado que rebaja la cintilla."
          >
            <input
              type="checkbox"
              checked={deductEdgeBand}
              onChange={(e) => setDeductEdgeBand(e.target.checked)}
            />
            <span>Descontar cintilla (Sobrecorte)</span>
          </label>

          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.85em', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={allowRotationNoGrain}
              onChange={(e) => setAllowRotationNoGrain(e.target.checked)}
            />
            <span>Giro libre en piezas sin veta</span>
          </label>

          <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
            <button
              type="button"
              className={`btn btn--small ${machineOutdated ? 'btn--secondary' : 'btn--primary'}`}
              onClick={handleGenerateCutPlan}
              disabled={generateDisabled}
              data-testid="prod-opt-generate"
              title={canonicalBlockedReason ?? undefined}
            >
              ⚡ Generar Plan de Corte 2D
            </button>
            {currentCutPlan && onSaveCutPlan && (
              <button
                type="button"
                className="btn btn--secondary btn--small"
                onClick={handleSavePlan}
                disabled={saveBlocked || saveState.kind === 'saving'}
                data-testid="prod-opt-save"
                title={
                  canonicalBlockedReason ??
                  (planBaseMismatch
                    ? 'El plan activo pertenece a otra liberación; regenerá antes de guardar.'
                    : undefined)
                }
              >
                💾 Guardar Plan
              </button>
            )}
          </div>
        </div>

        {canonicalBlocked ? (
          <p
            role="alert"
            data-testid="prod-opt-demand-gate"
            style={{ margin: '8px 0 0', fontSize: '0.9em', fontWeight: 500, color: 'var(--status-warning, #b45309)' }}
          >
            {canonicalBlockedReason ?? 'El despiece congelado de la liberación no está verificado.'}{' '}
            No se puede generar ni exportar un plan para esta liberación hasta verificar su despiece exacto.
          </p>
        ) : null}
        {pinnedKerfMm !== undefined || pinnedTrim ? (
          <p
            id="prod-opt-machine-pinned"
            data-testid="prod-opt-machine-pinned"
            style={{ margin: '8px 0 0', fontSize: '0.85em', color: 'var(--text-muted)' }}
          >
            {pinnedKerfMm !== undefined && pinnedTrim
              ? 'Disco y refilados: fijado por '
              : pinnedTrim
                ? 'Refilados: fijado por '
                : 'Disco: fijado por '}
            <strong>{machineOrigin}</strong>. La salida se elige en Ajustes → Producción y Máquinas.
          </p>
        ) : null}
        {generateError ? (
          <p
            role="alert"
            data-testid="prod-opt-generate-error"
            style={{ margin: '8px 0 0', fontSize: '0.9em', fontWeight: 500, color: 'var(--danger-700, #991b1b)' }}
          >
            {generateError}
          </p>
        ) : null}
        {saveState.kind === 'saving' ? (
          <p style={{ fontSize: '0.9em', fontWeight: 500, margin: '8px 0 0', color: 'var(--text-secondary)' }} data-testid="prod-opt-save-saving">
            Guardando plan…
          </p>
        ) : null}
        {saveState.kind === 'ok' ? (
          <p style={{ color: '#16a34a', fontSize: '0.9em', fontWeight: 500, margin: '8px 0 0' }} data-testid="prod-opt-save-ok">
            ✓ Plan de corte guardado
          </p>
        ) : null}
        {saveState.kind === 'error' ? (
          <p role="alert" style={{ color: 'var(--danger-700, #991b1b)', fontSize: '0.9em', fontWeight: 500, margin: '8px 0 0' }} data-testid="prod-opt-save-error">
            {saveState.message}
          </p>
        ) : null}
        {planBaseMismatch ? (
          <p role="alert" style={{ color: 'var(--danger-700, #991b1b)', fontSize: '0.9em', fontWeight: 500, margin: '8px 0 0' }} data-testid="prod-opt-plan-base-mismatch">
            El plan activo pertenece a otra liberación. Regenerá el plan con las piezas de la liberación actual antes de guardar o exportar.
          </p>
        ) : null}
        {configDrift && !planBaseMismatch && !machineOutdated ? (
          <p role="alert" style={{ color: 'var(--status-warning, #b45309)', fontSize: '0.9em', fontWeight: 500, margin: '8px 0 0' }} data-testid="prod-opt-config-drift">
            Configuración modificada: el plan activo no incluye los valores nuevos. Regenerá el plan antes de exportar.
          </p>
        ) : null}
      </section>

      {/* 2. WAREHOUSE REQUISITION SUMMARY */}
      <section
        className="prod-opt__layer"
        data-testid="prod-opt-summary"
        aria-label="Requisición de almacén"
        style={{ marginBottom: '24px' }}
      >
        <div className="prod-opt__layer-head" style={{ marginBottom: 8 }}>
          <h3 style={{ margin: 0, fontSize: '1.05em', fontWeight: 600 }}>Requisición para Almacén (Tableros Enteros)</h3>
        </div>

        {currentCutPlan ? (
          <div className="prod-opt__exact-summary" style={{ margin: '8px 0' }}>
            <ul className="prod-opt__list">
              {currentCutPlan.stats.byMaterial.map((m) => (
                <li key={m.materialCode} style={{ borderLeft: '4px solid var(--accent-primary, #3b82f6)' }}>
                  <span className="prod-opt__name">{m.materialName} ({m.materialCode})</span>
                  <span className="prod-opt__meta">
                    <strong style={{ color: 'var(--text-primary)', fontSize: '1.05em' }}>
                      {m.sheetsNeeded} tablero{m.sheetsNeeded === 1 ? '' : 's'} completo{m.sheetsNeeded === 1 ? '' : 's'} a despachar
                    </strong>
                    {` · ${m.piecesCount} piezas · ${m.netAreaM2} m² netos · ${m.yieldPercent}% rendimiento (merma: ${m.wastePercent}%)`}
                    {m.usefulRemnantsCount > 0 ? ` · ${m.usefulRemnantsCount} retazos útiles a inventario (${m.usefulRemnantsAreaM2} m²)` : ''}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : isCanonical ? (
          <p className="prod-opt__disclaimer" data-testid="prod-opt-release-requisition-note">
            La requisición exacta se calcula con las piezas congeladas de la liberación al generar el plan de corte.
          </p>
        ) : (
          <div>
            <p className="prod-opt__disclaimer">
              Estimación previa. Hacé clic en <strong>⚡ Generar Plan de Corte 2D</strong> arriba para obtener la requisición geométrica 100% exacta.
            </p>
            {sheetEstimates.length > 0 ? (
              <ul className="prod-opt__list">
                {sheetEstimates.map((s) => (
                  <li key={s.materialId}>
                    <span className="prod-opt__name">{s.name}</span>
                    <span className="prod-opt__meta">
                      {hasSheetCount(s)
                        ? `~${s.estimatedSheets} pliego${s.estimatedSheets === 1 ? '' : 's'} · ${s.sheetWidthMm}×${s.sheetLengthMm} mm`
                        : 'Falta el formato del tablero en el catálogo'}
                      {` · merma base ${s.wastePercent}%`}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="prod-hub__placeholder-body">
                Sin datos de piezas para estimar pliegos.
              </p>
            )}
          </div>
        )}
      </section>

      {/* 3. 2D CUT PLAN & WORKSHOP WORKSPACE */}
      <section
        className="prod-opt__layer"
        data-testid="prod-opt-workspace"
        aria-label="Diagramas de corte para taller"
        style={{ marginBottom: '24px' }}
      >
        <div className="prod-opt__layer-head" style={{ marginBottom: 8 }}>
          <h3 style={{ margin: 0, fontSize: '1.05em', fontWeight: 600 }}>Diagramas y Secuencia de Corte para Taller</h3>
        </div>

        {!cutRows || cutRows.length === 0 ? (
          <p className="prod-hub__placeholder-body">
            Sin piezas de corte para optimizar. Revisá el despiece o el BOM en cotización.
          </p>
        ) : currentCutPlan && currentCutPlan.sheets.length > 0 ? (
          <div>
            {/* Sheet Selector */}
            <div
              style={{
                display: 'flex',
                gap: 8,
                alignItems: 'center',
                margin: '10px 0 14px',
                overflowX: 'auto',
                paddingBottom: 4,
              }}
            >
              <span style={{ fontSize: '0.85em', fontWeight: 600 }}>Tableros:</span>
              {currentCutPlan.sheets.map((s, idx) => (
                <button
                  key={idx}
                  type="button"
                  className={`btn btn--small ${activeSheetIndex === idx ? 'btn--primary' : 'btn--ghost'}`}
                  onClick={() => {
                    setActiveSheetIndex(idx);
                    setSelectedStepIndex(null);
                  }}
                >
                  #{idx + 1} · {s.materialCode} ({s.yieldPercent}% uso)
                </button>
              ))}
            </div>

            {/* Board Diagram + Step-by-Step Cuts Sidebar (saw only: nesting has no cut sequence) */}
            {activeSheet && (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: !activePlanIsNesting ? '1fr 300px' : '1fr',
                  gap: 16,
                }}
              >
                <div>
                  <ProductionBoardView
                    sheet={activeSheet}
                    selectedStepIndex={selectedStepIndex}
                    onSelectStep={setSelectedStepIndex}
                    onRegeneratePlan={handleGenerateCutPlan}
                  />
                </div>
                {activeProjection && !activePlanIsNesting && activeProjection.status === 'valid' && activeProjection.steps.length > 0 ? (
                  <div
                    style={{
                      background: 'var(--surface-card)',
                      border: '1px solid var(--border-default)',
                      borderRadius: 'var(--radius-md)',
                      padding: 14,
                      fontSize: '0.85em',
                      maxHeight: 520,
                      overflowY: 'auto',
                    }}
                    data-testid="prod-opt-cut-sequence-sidebar"
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        marginBottom: 10,
                      }}
                    >
                      <h4 style={{ margin: 0, fontSize: '0.95em', fontWeight: 600 }}>
                        Secuencia de Corte ({activeProjection.steps.length} pasos)
                      </h4>
                      {selectedStepIndex !== null && (
                        <button
                          type="button"
                          className="btn btn--small btn--ghost"
                          onClick={() => setSelectedStepIndex(null)}
                        >
                          Vista general
                        </button>
                      )}
                    </div>
                    <ol style={{ margin: 0, paddingLeft: 18, lineHeight: 1.45 }}>
                      {activeProjection.steps.map((step, idx) => {
                        const isSelected = selectedStepIndex === idx;
                        return (
                          <li
                            key={step.instruction.step}
                            style={{
                              marginBottom: 6,
                              cursor: 'pointer',
                              padding: '4px 6px',
                              borderRadius: 'var(--radius-sm)',
                              background: isSelected ? 'var(--surface-selected)' : 'transparent',
                              outline: isSelected ? '1px solid var(--border-brand)' : 'none',
                            }}
                            onClick={() => setSelectedStepIndex(idx)}
                            role="button"
                            tabIndex={0}
                            aria-current={isSelected ? 'step' : undefined}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                setSelectedStepIndex(idx);
                              }
                            }}
                          >
                            <span style={{ fontWeight: step.instruction.phase === 1 || isSelected ? 600 : 400 }}>
                              {step.instruction.description}
                            </span>
                          </li>
                        );
                      })}
                    </ol>
                  </div>
                ) : activeProjection && !activePlanIsNesting && activeProjection.status === 'invalid' ? (
                  <div
                    style={{
                      background: 'var(--surface-card)',
                      border: '1px solid var(--danger-500)',
                      borderRadius: 'var(--radius-md)',
                      padding: 14,
                      fontSize: '0.85em',
                      color: 'var(--danger-700)',
                    }}
                    data-testid="prod-opt-invalid-program-sidebar"
                  >
                    <h4 style={{ margin: '0 0 8px 0', fontSize: '0.95em', fontWeight: 600 }}>
                      Secuencia bloqueada
                    </h4>
                    <p style={{ margin: '0 0 10px 0', lineHeight: 1.4 }}>
                      El programa de corte de este tablero no es válido: {activeProjection.errorMessage}. Regenerá el plan para volver a disponer de la secuencia.
                    </p>
                    <button
                      type="button"
                      className="btn btn--small"
                      onClick={handleGenerateCutPlan}
                    >
                      <Zap size={14} strokeWidth={1.5} aria-hidden /> Regenerar plan
                    </button>
                  </div>
                ) : activeProjection && !activePlanIsNesting && activeProjection.status === 'missing' ? (
                  <div
                    style={{
                      background: 'var(--surface-card)',
                      border: '1px solid var(--border-default)',
                      borderRadius: 'var(--radius-md)',
                      padding: 14,
                      fontSize: '0.85em',
                      color: 'var(--text-secondary)',
                    }}
                    data-testid="prod-opt-missing-program-sidebar"
                  >
                    <h4 style={{ margin: '0 0 8px 0', fontSize: '0.95em', fontWeight: 600 }}>
                      Secuencia no disponible
                    </h4>
                    <p style={{ margin: '0 0 10px 0', lineHeight: 1.4 }}>
                      Este plan no cuenta con un programa de corte verificado. Regenerá el plan para obtener la secuencia exacta de pasadas.
                    </p>
                    <button
                      type="button"
                      className="btn btn--small"
                      onClick={handleGenerateCutPlan}
                    >
                      <Zap size={14} strokeWidth={1.5} aria-hidden /> Regenerar plan
                    </button>
                  </div>
                ) : null}
              </div>
            )}
          </div>
        ) : (
          <div className="prod-opt__boards">
            <p className="prod-opt__disclaimer">
              Hacé clic en <strong>⚡ Generar Plan de Corte 2D</strong> arriba para generar los diagramas acotados de taller.
            </p>
          </div>
        )}
      </section>

      {/* 4. WORKSHOP EXPORTS AREA */}
      <section
        className="prod-opt__exports-section"
        data-testid="prod-opt-exports"
        style={{
          background: 'var(--surface-card)',
          border: '1px solid var(--border-default)',
          borderRadius: 'var(--radius-lg, 8px)',
          padding: '18px 20px',
          marginTop: '16px',
        }}
      >
        <div style={{ marginBottom: 14 }}>
          <h3 style={{ margin: 0, fontSize: '1.05em', fontWeight: 600 }}>Exportaciones para Taller y Maquinaria</h3>
          <p style={{ margin: '2px 0 0', fontSize: '0.85em', color: 'var(--text-muted)' }}>
            Descargá los planos de corte para máquinas manuales o enviá los archivos a seccionadoras automáticas.
          </p>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 14 }}>
          {planStrategy === 'cnc-nesting' ? (
            /* CNC Nesting: DXF exclusivo del modo (F125/F126) */
            <div
              style={{
                border: '1px solid var(--border-default)',
                borderRadius: 'var(--radius-md)',
                padding: '14px 16px',
                background: 'var(--surface-card)',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
              }}
            >
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                  <span style={{ fontSize: '1.2em' }}>⚙</span>
                  <strong style={{ fontSize: '0.95em' }}>DXF para CNC Nesting</strong>
                </div>
                <p style={{ margin: '4px 0 12px', fontSize: '0.82em', color: 'var(--text-muted)', lineHeight: 1.35 }}>
                  Geometría DXF R12 del plan nesteado: contornos, etiquetas con cantos y dirección de veta.
                  «Tableros nesteados» genera 1 DXF por tablero (o ZIP si son varios) en coordenadas locales (0,0);
                  «Piezas sueltas» genera un ZIP con 1 DXF por cada pieza para software CAM/nesting externo.
                </p>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn--primary btn--small"
                  onClick={() => handleExportDxf('sheets')}
                  disabled={exportBusy || !currentCutPlan || !onExportCutPlanDxf || exportsStale}
                  data-testid="prod-opt-export-dxf-sheets"
                  title={dxfUnavailableReason ?? undefined}
                >
                  Descargar DXF (tableros)
                </button>
                <button
                  type="button"
                  className="btn btn--small"
                  onClick={() => handleExportDxf('pieces')}
                  disabled={exportBusy || !currentCutPlan || !onExportCutPlanDxf || exportsStale}
                  data-testid="prod-opt-export-dxf-pieces"
                  title={dxfUnavailableReason ?? undefined}
                >
                  Descargar DXF (piezas)
                </button>
                {dxfUnavailableReason ? (
                  <p
                    style={{ margin: '8px 0 0', fontSize: '0.8em', color: 'var(--text-muted)' }}
                    data-testid="prod-opt-dxf-unavailable"
                  >
                    {dxfUnavailableReason}
                  </p>
                ) : null}
              </div>
            </div>
          ) : (
            /* Sierra: PDF de taller + Optimizer XLSX; el DXF no aplica */
            <>
              <div
                style={{
                  border: '1px solid var(--border-default)',
                  borderRadius: 'var(--radius-md)',
                  padding: '14px 16px',
                  background: 'var(--surface-card)',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                    <span style={{ fontSize: '1.2em' }}>📄</span>
                    <strong style={{ fontSize: '0.95em' }}>PDF Plan de Corte Manual</strong>
                  </div>
                  <p style={{ margin: '4px 0 12px', fontSize: '0.82em', color: 'var(--text-muted)', lineHeight: 1.35 }}>
                    Diagramas vectoriales acotados con cantos resaltados en color, marcas de veta, retazos útiles y carátula para Almacén.
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn--primary btn--small"
                  onClick={handleExportPdf}
                  disabled={exportBusy || !currentCutPlan || !onExportCutPlanPdf || exportsStale}
                  data-testid="prod-opt-export-pdf-manual"
                  style={{ alignSelf: 'flex-start' }}
                  title={
                    canonicalBlockedReason ??
                    (configDrift || planBaseMismatch
                      ? 'La configuración cambió desde la generación: regenerá el plan antes de exportar.'
                      : undefined)
                  }
                >
                  Descargar PDF de Taller
                </button>
              </div>

              <div
                style={{
                  border: '1px solid var(--border-default)',
                  borderRadius: 'var(--radius-md)',
                  padding: '14px 16px',
                  background: 'var(--surface-card)',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                    <span style={{ fontSize: '1.2em' }}>📊</span>
                    <strong style={{ fontSize: '0.95em' }}>Optimizer XLSX (sierra)</strong>
                  </div>
                  <p style={{ margin: '4px 0 12px', fontSize: '0.82em', color: 'var(--text-muted)', lineHeight: 1.35 }}>
                    Planilla Optimizer con cantos y referencias — la fuente de verdad de corte para sierra
                    y seccionadoras.
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn--small"
                  onClick={() => onExportOptimizer?.()}
                  disabled={exportBusy || !onExportOptimizer}
                  data-testid="prod-opt-export-optimizer-xlsx"
                  style={{ alignSelf: 'flex-start' }}
                  title={optimizerUnavailableReason ?? undefined}
                >
                  Descargar Optimizer XLSX
                </button>
                {optimizerUnavailableReason ? (
                  <p
                    style={{ margin: '8px 0 0', fontSize: '0.8em', color: 'var(--text-muted)' }}
                    data-testid="prod-opt-optimizer-unavailable"
                  >
                    {optimizerUnavailableReason}
                  </p>
                ) : null}
              </div>

              {/* Automatic Panel Saws (PTX v1.14) — la ÚNICA superficie donde
                  se elige el modo de descarga (unificado vs por material). */}
              <div
                style={{
                  border: '1px solid var(--border-default)',
                  borderRadius: 'var(--radius-md)',
                  padding: '14px 16px',
                  background: 'var(--surface-card)',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                    <span style={{ fontSize: '1.2em' }}>⚡</span>
                    <strong style={{ fontSize: '0.95em' }}>Programa de corte para seccionadora (PTX)</strong>
                  </div>
                  {/* #1769 F4: no brand list here — compatibility is whatever
                      the configured output proves, never this header. */}
                  <p style={{ margin: '4px 0 8px', fontSize: '0.82em', color: 'var(--text-muted)', lineHeight: 1.35 }}>
                    Patrón de corte pre-optimizado para la salida de máquina configurada.
                  </p>
                  {/* Salida configurada (#591): derivada del MachineOutputSelection
                      real — nunca compatibilidad inventada. */}
                  <p
                    style={{ margin: '0 0 8px', fontSize: '0.8em', color: 'var(--text-muted)' }}
                    data-testid="prod-opt-cutting-output"
                  >
                    Salida configurada:{' '}
                    {activeCuttingOutputTarget ? (
                      <strong
                        style={{ color: 'var(--text-primary)' }}
                        data-state={activeCuttingOutputTarget.status}
                      >
                        {activeCuttingOutputTarget.machineLabel} · {activeCuttingOutputTarget.formatLabel} · {activeCuttingOutputTarget.profileLabel}
                      </strong>
                    ) : (
                      <strong style={{ color: 'var(--text-primary)' }}>PTX genérico v1.14 (sin salida de máquina configurada)</strong>
                    )}
                  </p>
                  {activeCuttingOutputTarget?.notMachineValidated ? (
                    <p
                      className="field-hint"
                      style={{ margin: '0 0 8px', fontSize: '0.8em', color: 'var(--warning-700)' }}
                      data-testid="prod-opt-cutting-output-candidate"
                    >
                      Candidato — no validado en máquina. Probá el archivo en la máquina antes de cortar.
                    </p>
                  ) : null}
                  {activeCuttingOutputTarget?.requiresLongitudinalRipFirst ? (
                    <p
                      style={{ margin: '0 0 8px', fontSize: '0.8em', color: 'var(--text-muted)' }}
                      data-testid="prod-opt-cutting-output-rip-first"
                    >
                      Esta salida exige que cada hoja empiece con un corte longitudinal; el plan se genera así.
                    </p>
                  ) : null}
                  {machineOutdated ? (
                    <p
                      style={{ margin: '0 0 8px', fontSize: '0.8em', color: 'var(--warning-700)' }}
                      data-testid="prod-opt-cutting-output-outdated"
                    >
                      Plan desactualizado para esta máquina: regeneralo arriba para poder descargar.
                    </p>
                  ) : null}
                  {activeCuttingOutputTarget && !activeCuttingOutputTarget.ready && !machineConfigBlocker ? (
                    <p
                      role="alert"
                      style={{
                        margin: '0 0 8px',
                        fontSize: '0.8em',
                        color: 'var(--status-warning, #b45309)',
                        background: 'var(--surface-muted)',
                        padding: '6px 8px',
                        borderRadius: 4,
                      }}
                      data-testid="prod-opt-cutting-output-blocked"
                      data-blocker-code={activeCuttingOutputTarget.blockerCode}
                    >
                      ⚠ {activeCuttingOutputTarget.blockerMessage}{' '}
                      {activeCuttingOutputTarget.recoveryHint ?? 'Revisá el plan antes de descargar.'}
                    </p>
                  ) : null}
                  <div role="radiogroup" aria-label="Modo de descarga" data-testid="prod-opt-ptx-mode" style={{ marginBottom: 8 }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: '0.85em' }}>
                      <input
                        type="radio"
                        name="ptxMode"
                        value="unified"
                        checked={ptxMode === 'unified'}
                        onChange={() => setPtxMode('unified')}
                        data-testid="prod-opt-ptx-mode-unified"
                      />
                      <span>Un archivo {activeCuttingOutputTarget?.formatLabel ?? 'PTX'}</span>
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: '0.85em' }}>
                      <input
                        type="radio"
                        name="ptxMode"
                        value="by-material"
                        checked={ptxMode === 'by-material'}
                        onChange={() => setPtxMode('by-material')}
                        data-testid="prod-opt-ptx-mode-by-material"
                      />
                      <span>Separado por material (.zip)</span>
                    </label>
                  </div>
                  {/* Preview honesto de lo que va a descargarse. */}
                  <p style={{ margin: 0, fontSize: '0.8em', color: 'var(--text-muted)' }} data-testid="prod-opt-ptx-preview">
                    {ptxMode === 'unified'
                      ? `Se descargará 1 archivo ${activeCuttingOutputTarget?.formatLabel ?? 'PTX'}`
                      : planMaterials.length > 0
                        ? `${planMaterials.length} ${planMaterials.length === 1 ? 'material' : 'materiales'} → ${planMaterials.length} ${planMaterials.length === 1 ? 'archivo' : 'archivos'} ${activeCuttingOutputTarget?.formatLabel ?? 'PTX'} dentro de un ZIP`
                        : 'Sin materiales en el plan para separar'}
                  </p>
                  {ptxMode === 'by-material' && planMaterials.length > 0 ? (
                    <ul
                      style={{
                        margin: '6px 0 0',
                        padding: 0,
                        listStyle: 'none',
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 6,
                      }}
                      data-testid="prod-opt-ptx-materials"
                    >
                      {planMaterials.map((m) => (
                        <li
                          key={m.code}
                          style={{
                            fontSize: '0.75em',
                            color: 'var(--text-muted)',
                            background: 'var(--surface-muted)',
                            padding: '2px 8px',
                            borderRadius: 10,
                          }}
                        >
                          {m.name}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
                  <button
                    type="button"
                    className="btn btn--primary btn--small"
                    onClick={handleExportPtx}
                    disabled={
                      exportBusy ||
                      !currentCutPlan ||
                      !onExportCutPlanPtx ||
                      exportsStale ||
                      (ptxMode === 'by-material' && planMaterials.length === 0) ||
                      (activeCuttingOutputTarget != null && !activeCuttingOutputTarget.ready)
                    }
                    data-testid="prod-opt-export-ptx"
                    title={
                      activeCuttingOutputTarget != null && !activeCuttingOutputTarget.ready
                        ? 'La salida configurada está bloqueada: revisá el motivo arriba.'
                        : undefined
                    }
                  >
                    Descargar {activeCuttingOutputTarget?.formatLabel ?? 'PTX'}
                  </button>
                </div>
              </div>
              {onExportMachiningKdt ? (
                <div
                  style={{
                    border: '1px solid var(--border, #ddd)',
                    borderRadius: 6,
                    padding: 12,
                    marginTop: 12,
                  }}
                  data-testid="prod-opt-machining-output"
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                    <span style={{ fontSize: '1.2em' }}>🪛</span>
                    <strong style={{ fontSize: '0.95em' }}>Programas KDT (Flexdrill 1200)</strong>
                  </div>
                  <p style={{ margin: '4px 0 8px', fontSize: '0.82em', color: 'var(--text-muted)', lineHeight: 1.35 }}>
                    XML KDTPanelFormat — un programa por pieza/cara de mecanizado, desde las perforaciones congeladas de la liberación.
                  </p>
                  <p
                    style={{ margin: '0 0 8px', fontSize: '0.8em', color: 'var(--text-muted)' }}
                    data-testid="prod-opt-machining-output-summary"
                  >
                    Salida configurada:{' '}
                    {machiningOutputTarget ? (
                      <strong
                        style={{ color: 'var(--text-primary)' }}
                        data-state={machiningOutputTarget.status}
                      >
                        {machiningOutputTarget.machineLabel} · {machiningOutputTarget.formatLabel} · {machiningOutputTarget.profileLabel}
                      </strong>
                    ) : (
                      <strong style={{ color: 'var(--text-primary)' }}>sin salida de mecanizado configurada</strong>
                    )}
                  </p>
                  {machiningOutputTarget && !machiningOutputTarget.ready ? (
                    <p
                      role="alert"
                      style={{
                        margin: '0 0 8px',
                        fontSize: '0.8em',
                        color: 'var(--status-warning, #b45309)',
                        background: 'var(--surface-muted)',
                        padding: '6px 8px',
                        borderRadius: 4,
                      }}
                      data-testid="prod-opt-machining-output-blocked"
                      data-blocker-code={machiningOutputTarget.blockerCode}
                    >
                      ⚠ {machiningOutputTarget.blockerMessage}{' '}
                      {machiningOutputTarget.recoveryHint ?? 'Configurá la salida de mecanizado en Ajustes → Ingeniería.'}
                    </p>
                  ) : null}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
                    {/* #1070 — the click never dies: a not-ready target keeps
                    the button enabled so the handler explains the exact
                    blocker (sin salida / fetch fallido / snapshot ausente) as
                    a toast; only an in-flight export disables it. */}
                    <button
                      type="button"
                      className="btn btn--primary btn--small"
                      onClick={() => {
                        void onExportMachiningKdt?.();
                      }}
                      disabled={exportBusy}
                      data-testid="prod-opt-export-kdt"
                    >
                      Descargar programas KDT (.zip)
                    </button>
                  </div>
                </div>
              ) : null}
            </>
          )}
        </div>
      </section>
    </div>
  );
}
