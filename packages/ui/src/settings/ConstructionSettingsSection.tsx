/**
 * Construction & Joinery Settings Section (#875).
 * Enables workshop administrators to self-serve joint drilling rules,
 * hardware recipes, and back panel geometry overrides on top of Granete Standard
 * via the organization manufacturing overlay.
 *
 * #1699 — familia «Bisagras por altura de puerta»: la política de fábrica
 * (doorHingeDemand) con el MISMO editor de bandas que la ficha del herraje,
 * el mismo ciclo borrador → activar y validación en línea antes de guardar
 * (el bound 2..5 del servidor manda en la activación).
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  type FactoryConstructionPolicy,
  type HingeDemandPolicy,
  type JoinerySystemId,
  type JointFamilyRule,
  type BackPanelFamilyRule,
  DEFAULT_DOOR_HINGE_AVOID_CLEARANCE_MM,
  MAX_DOOR_HINGE_AVOID_CLEARANCE_MM,
  restoreInheritance,
  validateConstructionPolicy,
} from '@granete/domain';
import { RefreshCw, Factory, AlertTriangle, ArrowUpCircle, History } from 'lucide-react';
import type { LibraryOverlayDetail, LibraryReleaseSummary, LibraryOverlayConflictDetail } from '@granete/storage';
import { HingeBandsEditor, hingeBandsDraftIssues } from '../catalogs/hardware/HingeBandsEditor';
import type { HingeBandsDraftRow } from '../catalogs/hardware/hardwareDraft';

export interface ConstructionSettingsSectionProps {
  readonly policy: FactoryConstructionPolicy;
  readonly activeOverlay: LibraryOverlayDetail | null;
  readonly baseRelease?: LibraryReleaseSummary | null;
  readonly releases?: ReadonlyArray<LibraryReleaseSummary>;
  readonly latestRelease?: LibraryReleaseSummary | null;
  readonly hasUpstreamUpdate?: boolean;
  readonly conflicts?: ReadonlyArray<LibraryOverlayConflictDetail>;
  readonly rebasing?: boolean;
  readonly resolvingConflictId?: string | null;
  readonly onRebase?: (targetReleaseId: string) => void | Promise<unknown>;
  readonly onResolveConflict?: (conflictId: string, action: 'keep_custom' | 'adopt_upstream') => void | Promise<unknown>;
  readonly onChange: (nextPolicy: FactoryConstructionPolicy) => void;
  readonly saving?: boolean;
  readonly disabled?: boolean;
  /** #875 slice 5: the staged draft policy (from the overlay's policyDraft) —
   * what activation WOULD make effective. Null = no draft staged. */
  readonly policyDraft?: FactoryConstructionPolicy | null;
  readonly drafting?: boolean;
  readonly onSaveDraft?: (nextPolicy: FactoryConstructionPolicy) => void | Promise<unknown>;
  readonly onActivateDraft?: () => void | Promise<unknown>;
}

const SYSTEM_OPTIONS: readonly { value: JoinerySystemId; label: string; description: string }[] = [
  { value: 'minifix-dowel', label: 'Minifix + Tarugo', description: 'Caja excéntrica + espiga de madera (desmontable y rígido)' },
  { value: 'screw-only', label: 'Tornillo directo', description: 'Tornillo de ensamble directo (ej. Confirmat 7x50)' },
  { value: 'dowel-only', label: 'Tarugo solo', description: 'Espiga de madera para encolado en prensa' },
  { value: 'minifix-only', label: 'Minifix solo', description: 'Solo perno y caja excéntrica sin tarugos de guía' },
  { value: 'custom', label: 'Personalizado', description: 'Herraje o ensamble especial de taller' },
];

/** Typical usable span for the live preview: a 590mm-deep floor joint with
 * 50/50mm margins (#1065 acceptance: the UI shows the derived count). */
const PATTERN_PREVIEW_SPAN_MM = 490;

/**
 * Pattern fields for one joint family (#1065): a fixed station count or a
 * maximum spacing that derives the count from each joint's real span, so
 * a 400mm and a 1000mm cabinet scale automatically. The derived count for
 * a typical 490mm usable span is previewed live next to the spacing input.
 */
function FamilyPatternFields({
  idPrefix,
  rule,
  disabled,
  saving,
  onChange,
}: {
  readonly idPrefix: string;
  readonly rule: JointFamilyRule;
  readonly disabled: boolean;
  readonly saving: boolean;
  readonly onChange: (partial: Partial<JointFamilyRule>) => void;
}): ReactNode {
  const spacingMode = rule.maxSpacingMm !== undefined;
  const previewCount = spacingMode && rule.maxSpacingMm > 0
    ? Math.max(2, Math.floor(Math.max(0, PATTERN_PREVIEW_SPAN_MM - rule.startMarginMm - rule.endMarginMm) / rule.maxSpacingMm) + 1)
    : null;
  return (
    <>
      <div className="catalog-form__field">
        <label htmlFor={`${idPrefix}-pattern`}>Patrón de estaciones</label>
        <select
          id={`${idPrefix}-pattern`}
          value={spacingMode ? 'spacing' : 'count'}
          onChange={(e) => {
            if (e.target.value === 'spacing') {
              onChange({ maxSpacingMm: 250, stationsCount: 0 });
            } else {
              onChange({ maxSpacingMm: undefined, stationsCount: 2 });
            }
          }}
          disabled={disabled || saving}
          data-testid={`${idPrefix}-pattern-select`}
        >
          <option value="count">Cantidad fija</option>
          <option value="spacing">Separación máxima (según medida)</option>
        </select>
      </div>

      {spacingMode ? (
        <div className="catalog-form__field">
          <label htmlFor={`${idPrefix}-max-spacing`}>Separación máxima (mm)</label>
          <input
            id={`${idPrefix}-max-spacing`}
            type="number"
            min={50}
            max={1000}
            step={10}
            value={rule.maxSpacingMm}
            onChange={(e) => onChange({ maxSpacingMm: Number(e.target.value) })}
            disabled={disabled || saving}
            data-testid={`${idPrefix}-max-spacing-input`}
          />
          <p className="settings-hint" style={{ margin: 0 }} data-testid={`${idPrefix}-derived-count`}>
            {previewCount !== null
              ? `Ej.: unión de 490mm útiles → ${previewCount} estaciones (escala con la medida del mueble)`
              : 'Declara una separación positiva: la cantidad se deriva de la medida real de cada unión.'}
          </p>
        </div>
      ) : (
        <div className="catalog-form__field">
          <label htmlFor={`${idPrefix}-stations`}>Estaciones de fijación</label>
          <input
            id={`${idPrefix}-stations`}
            type="number"
            min={2}
            max={8}
            value={rule.stationsCount || 2}
            onChange={(e) => onChange({ stationsCount: Number(e.target.value) })}
            disabled={disabled || saving}
            data-testid={`${idPrefix}-stations-input`}
          />
        </div>
      )}
    </>
  );
}

/** #1699: la tabla guardada como filas de texto del editor compartido. */
function doorHingeDemandToRows(demand: HingeDemandPolicy | undefined): HingeBandsDraftRow[] {
  return (demand?.bands ?? []).map((band) => ({
    upToHeightMm: String(band.upToHeightMm),
    hinges: String(band.hinges),
  }));
}

/** Tri-state del recargo: vacío hereda la regla de librería, «0» desactiva. */
function widthSurgeToDraft(value: number | null | undefined): string {
  if (value === undefined) return '';
  return String(value ?? 0);
}

/** Filas + recargo → dato de dominio; sin filas = sin política (hereda).
 * El optionRole del dato guardado viaja intacto: esta pantalla no lo edita. */
function rowsToDoorHingeDemand(
  rows: readonly HingeBandsDraftRow[],
  widthSurgeMm: string,
  optionRole?: string,
): HingeDemandPolicy | undefined {
  if (rows.length === 0) return undefined;
  const surge = widthSurgeMm.trim();
  return {
    ...(optionRole ? { optionRole } : {}),
    bands: rows.map((row) => ({
      upToHeightMm: Number(row.upToHeightMm),
      hinges: Number(row.hinges),
    })),
    ...(surge === '' ? {} : { widthSurgeOverMm: Number(surge) }),
  };
}

export function ConstructionSettingsSection({
  policy,
  activeOverlay,
  baseRelease,
  releases,
  latestRelease,
  hasUpstreamUpdate = false,
  conflicts,
  rebasing = false,
  resolvingConflictId,
  onRebase,
  onResolveConflict,
  onChange,
  saving = false,
  disabled = false,
  policyDraft = null,
  drafting = false,
  onSaveDraft,
  onActivateDraft,
}: ConstructionSettingsSectionProps): ReactNode {
  const validation = validateConstructionPolicy(policy);
  const draftValidation = policyDraft ? validateConstructionPolicy(policyDraft) : null;

  // #1699 — la familia se edita como filas de texto (el mismo draft de la
  // ficha del herraje); cada cambio viaja al policy tipado. El re-sync SOLO
  // corre cuando el doorHingeDemand viene de afuera (carga inicial, guardado,
  // activación, «Restaurar herencia»): el objeto emitido por el propio
  // editor se recuerda y se salta, porque re-derivar del tipado convertiría
  // el vacío intermedio de un campo en «0» y pisaría el tecleo (revisión B).
  const [hingeRows, setHingeRows] = useState<HingeBandsDraftRow[]>(() =>
    doorHingeDemandToRows(policy.doorHingeDemand),
  );
  const [hingeSurge, setHingeSurge] = useState<string>(() =>
    widthSurgeToDraft(policy.doorHingeDemand?.widthSurgeOverMm),
  );
  const emittedHingeDemandRef = useRef<HingeDemandPolicy | undefined>(undefined);
  useEffect(() => {
    if (policy.doorHingeDemand === emittedHingeDemandRef.current) return;
    emittedHingeDemandRef.current = policy.doorHingeDemand;
    setHingeRows(doorHingeDemandToRows(policy.doorHingeDemand));
    setHingeSurge(widthSurgeToDraft(policy.doorHingeDemand?.widthSurgeOverMm));
  }, [policy.doorHingeDemand]);
  const hingeIssues = hingeBandsDraftIssues(hingeRows, hingeSurge);

  // #1714 — holgura de las bisagras del patrón frente a entrepaños y cajones
  // internos. Texto en el borrador (vacío = hereda el default de 40 mm); el
  // re-sync sólo corre cuando el valor llega de afuera, para no pisar el
  // tecleo con la normalización numérica.
  const [clearanceDraft, setClearanceDraft] = useState<string>(() =>
    policy.doorHingeAvoidClearanceMm === undefined ? '' : String(policy.doorHingeAvoidClearanceMm),
  );
  useEffect(() => {
    const value = policy.doorHingeAvoidClearanceMm;
    setClearanceDraft((current) => {
      const trimmed = current.trim();
      if (value === undefined) return trimmed === '' ? current : '';
      return trimmed !== '' && Number(trimmed) === value ? current : String(value);
    });
  }, [policy.doorHingeAvoidClearanceMm]);
  const clearanceValue = clearanceDraft.trim() === '' ? undefined : Number(clearanceDraft.trim());
  const clearanceError =
    clearanceValue !== undefined &&
    (!Number.isFinite(clearanceValue) || clearanceValue < 0 || clearanceValue > MAX_DOOR_HINGE_AVOID_CLEARANCE_MM)
      ? `La holgura va de 0 a ${MAX_DOOR_HINGE_AVOID_CLEARANCE_MM} mm.`
      : null;
  const updateClearance = (value: string) => {
    setClearanceDraft(value);
    const trimmed = value.trim();
    onChange({
      ...policy,
      doorHingeAvoidClearanceMm: trimmed === '' ? undefined : Number(trimmed),
    });
  };

  const updateHingeDemand = (rows: readonly HingeBandsDraftRow[], surge: string) => {
    setHingeRows([...rows]);
    setHingeSurge(surge);
    const next = rowsToDoorHingeDemand(rows, surge, policy.doorHingeDemand?.optionRole);
    emittedHingeDemandRef.current = next;
    onChange({
      ...policy,
      doorHingeDemand: next,
    });
  };

  const updateFloor = (partial: Partial<JointFamilyRule>) => {
    onChange({
      ...policy,
      floorToSide: {
        ...policy.floorToSide,
        ...partial,
        provenance: 'factory',
      },
    });
  };

  const updateTop = (partial: Partial<JointFamilyRule>) => {
    onChange({
      ...policy,
      topToSide: {
        ...policy.topToSide,
        ...partial,
        provenance: 'factory',
      },
    });
  };

  const updateShelf = (partial: Partial<JointFamilyRule>) => {
    onChange({
      ...policy,
      shelfToSide: {
        ...policy.shelfToSide,
        ...partial,
        provenance: 'factory',
      },
    });
  };

  const updateBack = (partial: Partial<BackPanelFamilyRule>) => {
    onChange({
      ...policy,
      backPanel: {
        ...policy.backPanel,
        ...partial,
        provenance: 'factory',
      },
    });
  };

  const handleRestore = (family: 'floorToSide' | 'topToSide' | 'shelfToSide' | 'backPanel' | 'doorHingeDemand') => {
    onChange(restoreInheritance(policy, family));
  };

  const handleRestoreAll = () => {
    let next = restoreInheritance(policy, 'floorToSide');
    next = restoreInheritance(next, 'topToSide');
    next = restoreInheritance(next, 'shelfToSide');
    next = restoreInheritance(next, 'backPanel');
    next = restoreInheritance(next, 'doorHingeDemand');
    next = restoreInheritance(next, 'doorHingeAvoidClearanceMm');
    onChange(next);
  };

  return (
    <fieldset
      className="catalog-form__section"
      data-testid="settings-section-construction"
      style={{ display: 'grid', gap: 'var(--space-4)' }}
    >
      <legend className="catalog-form__section-title">
        Construcción y uniones de fábrica
      </legend>

      {/* Banner de Estado del Catálogo y Overlay */}
      <div
        style={{
          border: '1px solid var(--border-default)',
          borderRadius: 'var(--radius-md)',
          padding: 'var(--space-3)',
          background: 'var(--surface-hover)',
          display: 'grid',
          gap: 'var(--space-2)',
        }}
        data-testid="construction-overlay-status"
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Factory size={18} style={{ color: 'var(--color-primary-600)' }} aria-hidden />
            <strong>Política de Fabricación Activa</strong>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 'var(--text-xs)' }}>
            <span
              style={{
                padding: '2px 8px',
                borderRadius: 'var(--radius-full)',
                background: activeOverlay ? 'var(--color-success-100, #e6f7ed)' : 'var(--color-neutral-200, #eee)',
                color: activeOverlay ? 'var(--color-success-800, #155724)' : 'var(--text-secondary)',
                fontWeight: 600,
              }}
              data-testid="overlay-active-badge"
            >
              {activeOverlay ? 'Personalizado (Overlay Activo)' : 'Estándar Granete (Heredado)'}
            </span>
            {baseRelease ? (
              <span style={{ color: 'var(--text-muted)' }}>
                Base: {baseRelease.version}
              </span>
            ) : null}
          </div>
        </div>
        <p className="settings-hint" style={{ margin: 0 }}>
          Define el criterio de perforado, herrajes y ensamble para todos los muebles del taller.
          Las modificaciones se guardan en el overlay de tu fábrica sin alterar Granete Standard ni afectar proyectos ya publicados.
        </p>
      </div>

      {/* Banner de Actualización Upstream Disponible (#944) */}
      {hasUpstreamUpdate && latestRelease && activeOverlay?.status !== 'rebase_conflict' ? (
        <div
          style={{
            border: '1px solid var(--color-primary-300, #b4c6fc)',
            borderRadius: 'var(--radius-md)',
            padding: 'var(--space-3)',
            background: 'var(--color-primary-50, #f0f4fe)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 'var(--space-3)',
          }}
          data-testid="upstream-update-banner"
        >
          <div style={{ display: 'grid', gap: 4 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--color-primary-800, #1e429f)' }}>
              <ArrowUpCircle size={18} aria-hidden />
              <strong>Nueva versión disponible: Granete Estándar v{latestRelease.version}</strong>
            </div>
            {latestRelease.changelog ? (
              <p style={{ margin: 0, fontSize: 'var(--text-xs)', color: 'var(--color-primary-700, #2b56cb)' }}>
                {latestRelease.changelog}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            className="btn btn--primary btn--small"
            onClick={() => onRebase?.(latestRelease.id)}
            disabled={disabled || saving || rebasing}
            data-testid="rebase-library-btn"
            style={{ display: 'flex', alignItems: 'center', gap: 6 }}
          >
            {rebasing ? (
              <>
                <RefreshCw size={14} className="spin" aria-hidden />
                Actualizando...
              </>
            ) : (
              <>
                <ArrowUpCircle size={14} aria-hidden />
                Actualizar biblioteca a v{latestRelease.version}
              </>
            )}
          </button>
        </div>
      ) : null}

      {/* Panel de Resolución de Conflictos de Rebase (#944) */}
      {(activeOverlay?.status === 'rebase_conflict' || (conflicts && conflicts.length > 0)) ? (
        <div
          role="alert"
          className="machine-output-card"
          style={{
            border: '1px solid var(--color-warning-400, #f6ad55)',
            background: 'var(--color-warning-50, #fffaf0)',
            display: 'grid',
            gap: 'var(--space-3)',
          }}
          data-testid="rebase-conflicts-panel"
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--color-warning-900, #7b341e)' }}>
            <AlertTriangle size={20} aria-hidden />
            <h4 style={{ margin: 0, fontSize: 'var(--text-base)' }}>
              Conflictos de actualización detectados ({conflicts?.length ?? 0})
            </h4>
          </div>
          <p style={{ margin: 0, fontSize: 'var(--text-sm)', color: 'var(--color-warning-800, #9c4221)' }}>
            La nueva versión estándar de Granete actualizó reglas que habías personalizado en tu taller.
            Revisa cada regla en colisión para decidir si mantienes tu personalización o adoptas el nuevo estándar.
          </p>
          <div style={{ display: 'grid', gap: 'var(--space-3)' }}>
            {(conflicts ?? []).map((conflict) => (
              <div
                key={conflict.id}
                style={{
                  border: '1px solid var(--border-default)',
                  borderRadius: 'var(--radius-md)',
                  padding: 'var(--space-3)',
                  background: 'var(--surface-primary, #fff)',
                  display: 'grid',
                  gap: 'var(--space-2)',
                }}
                data-testid={`conflict-card-${conflict.id}`}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <strong style={{ fontSize: 'var(--text-sm)', fontFamily: 'monospace' }}>{conflict.path}</strong>
                  <span
                    style={{
                      fontSize: 'var(--text-xs)',
                      padding: '2px 6px',
                      borderRadius: 4,
                      background: 'var(--color-warning-100, #feebc8)',
                      color: 'var(--color-warning-800, #9c4221)',
                      fontWeight: 600,
                    }}
                  >
                    Colisión de valores
                  </span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 'var(--space-2)', fontSize: 'var(--text-xs)' }}>
                  <div style={{ padding: 'var(--space-2)', background: 'var(--surface-hover)', borderRadius: 'var(--radius-sm)' }}>
                    <div style={{ color: 'var(--text-muted)', marginBottom: 2 }}>Valor actual de tu taller:</div>
                    <strong>{JSON.stringify(conflict.customValue)}</strong>
                  </div>
                  <div style={{ padding: 'var(--space-2)', background: 'var(--surface-hover)', borderRadius: 'var(--radius-sm)' }}>
                    <div style={{ color: 'var(--text-muted)', marginBottom: 2 }}>Nuevo estándar Granete:</div>
                    <strong>{JSON.stringify(conflict.newBaseValue)}</strong>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 'var(--space-2)', justifyContent: 'flex-end', marginTop: 4 }}>
                  <button
                    type="button"
                    className="btn btn--secondary btn--small"
                    onClick={() => onResolveConflict?.(conflict.id, 'keep_custom')}
                    disabled={disabled || resolvingConflictId === conflict.id}
                    data-testid={`btn-resolve-keep-${conflict.id}`}
                  >
                    {resolvingConflictId === conflict.id ? 'Resolviendo...' : 'Mantener valor de taller'}
                  </button>
                  <button
                    type="button"
                    className="btn btn--primary btn--small"
                    onClick={() => onResolveConflict?.(conflict.id, 'adopt_upstream')}
                    disabled={disabled || resolvingConflictId === conflict.id}
                    data-testid={`btn-resolve-adopt-${conflict.id}`}
                  >
                    {resolvingConflictId === conflict.id ? 'Resolviendo...' : 'Adoptar estándar Granete'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* Alerta de Validación */}
      {!validation.valid ? (
        <div
          role="alert"
          style={{
            padding: 'var(--space-3)',
            borderRadius: 'var(--radius-md)',
            background: 'var(--color-danger-50, #fdf2f2)',
            border: '1px solid var(--color-danger-300, #f8b4b4)',
            color: 'var(--color-danger-800, #9b1c1c)',
            display: 'flex',
            gap: 8,
            alignItems: 'flex-start',
          }}
          data-testid="construction-validation-alert"
        >
          <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden />
          <div style={{ display: 'grid', gap: 4, fontSize: 'var(--text-sm)' }}>
            <strong>La política contiene errores de configuración:</strong>
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {validation.issues.map((issue, idx) => (
                <li key={idx}>{issue}</li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}

      {/* #875 slice 5: the DRAFT workflow — edits stage as a draft; the
          ACTIVE policy keeps governing production until the explicit,
          server-validated activation. */}
      <div
        style={{
          border: '1px solid var(--border-default)',
          borderRadius: 'var(--radius-md)',
          padding: 'var(--space-3)',
          background: 'var(--surface-hover)',
          display: 'grid',
          gap: 'var(--space-2)',
        }}
        data-testid="construction-draft-banner"
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <strong data-testid="construction-draft-badge">
            {policyDraft ? '📋 Borrador guardado — no gobierna la producción' : 'Sin borrador: la política activa rige los cálculos'}
          </strong>
          <div style={{ display: 'flex', gap: 8 }}>
            {onSaveDraft ? (
              <button
                type="button"
                className="btn btn--secondary btn--small"
                disabled={drafting || disabled || !validation.valid || hingeIssues.length > 0}
                onClick={() => void onSaveDraft(policy)}
                data-testid="construction-save-draft-btn"
                title={validation.valid && hingeIssues.length === 0
                  ? 'Guarda estos valores como borrador; la política activa no cambia hasta que actives'
                  : 'Corregí los errores de la política antes de guardar el borrador'}
              >
                {drafting ? 'Guardando…' : 'Guardar borrador'}
              </button>
            ) : null}
            {onActivateDraft ? (
              <button
                type="button"
                className="btn btn--primary btn--small"
                disabled={drafting || !policyDraft || !draftValidation?.valid}
                onClick={() => void onActivateDraft?.()}
                data-testid="construction-activate-btn"
                title={policyDraft ? 'Hace efectiva la política del borrador para los nuevos cálculos' : 'No hay borrador para activar'}
              >
                {drafting ? 'Activando…' : 'Activar política'}
              </button>
            ) : null}
          </div>
        </div>
        <p className="settings-hint" style={{ margin: 0 }}>
          {policyDraft
            ? draftValidation && !draftValidation.valid
              ? 'El borrador tiene errores y no puede activarse: corregilos y guardá el borrador de nuevo.'
              : 'El borrador está listo: «Activar política» lo hace efectivo para los nuevos cálculos.'
            : validation.valid && hingeIssues.length === 0
              ? '«Guardar borrador» guarda estos valores sin cambiar la política activa; activarlos es un paso explícito.'
              : 'La política tiene errores: corregilos para poder guardar el borrador o activarla.'}
        </p>
      </div>

      {/* Regla 1: Piso con Laterales */}
      <div
        className="machine-output-card"
        data-testid="construction-family-floor"
        style={{ display: 'grid', gap: 12 }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <h4 style={{ margin: 0 }}>Piso con Laterales</h4>
            <span
              style={{
                fontSize: 'var(--text-xs)',
                padding: '2px 6px',
                borderRadius: 4,
                background: policy.floorToSide.provenance === 'factory' ? 'var(--color-primary-100, #ebf5ff)' : 'var(--surface-hover)',
                color: policy.floorToSide.provenance === 'factory' ? 'var(--color-primary-800, #1e429f)' : 'var(--text-muted)',
                fontWeight: 600,
              }}
              data-testid="floor-provenance-badge"
            >
              {policy.floorToSide.provenance === 'factory' ? 'Fábrica' : 'Estándar'}
            </span>
          </div>
          {policy.floorToSide.provenance === 'factory' ? (
            <button
              type="button"
              className="btn btn--secondary btn--small"
              onClick={() => handleRestore('floorToSide')}
              disabled={disabled || saving}
              data-testid="restore-floor-inheritance"
              style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 'var(--text-xs)' }}
            >
              <RefreshCw size={12} aria-hidden />
              Restaurar herencia
            </button>
          ) : null}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
          <div className="catalog-form__field">
            <label htmlFor="floor-system">Sistema de unión</label>
            <select
              id="floor-system"
              value={policy.floorToSide.systemId}
              onChange={(e) => updateFloor({ systemId: e.target.value as JoinerySystemId })}
              disabled={disabled || saving}
              data-testid="floor-system-select"
            >
              {SYSTEM_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <FamilyPatternFields
            idPrefix="floor"
            rule={policy.floorToSide}
            disabled={disabled}
            saving={saving}
            onChange={updateFloor}
          />

          <div className="catalog-form__field">
            <label htmlFor="floor-start-margin">Margen frontal (mm)</label>
            <input
              id="floor-start-margin"
              type="number"
              min={20}
              max={200}
              step={1}
              value={policy.floorToSide.startMarginMm}
              onChange={(e) => updateFloor({ startMarginMm: Number(e.target.value) })}
              disabled={disabled || saving}
              data-testid="floor-start-margin-input"
            />
          </div>

          <div className="catalog-form__field">
            <label htmlFor="floor-end-margin">Margen posterior (mm)</label>
            <input
              id="floor-end-margin"
              type="number"
              min={20}
              max={200}
              step={1}
              value={policy.floorToSide.endMarginMm}
              onChange={(e) => updateFloor({ endMarginMm: Number(e.target.value) })}
              disabled={disabled || saving}
              data-testid="floor-end-margin-input"
            />
          </div>
        </div>
      </div>

      {/* Regla 2: Techo con Laterales */}
      <div
        className="machine-output-card"
        data-testid="construction-family-top"
        style={{ display: 'grid', gap: 12 }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <h4 style={{ margin: 0 }}>Techo con Laterales</h4>
            <span
              style={{
                fontSize: 'var(--text-xs)',
                padding: '2px 6px',
                borderRadius: 4,
                background: policy.topToSide.provenance === 'factory' ? 'var(--color-primary-100, #ebf5ff)' : 'var(--surface-hover)',
                color: policy.topToSide.provenance === 'factory' ? 'var(--color-primary-800, #1e429f)' : 'var(--text-muted)',
                fontWeight: 600,
              }}
              data-testid="top-provenance-badge"
            >
              {policy.topToSide.provenance === 'factory' ? 'Fábrica' : 'Estándar'}
            </span>
          </div>
          {policy.topToSide.provenance === 'factory' ? (
            <button
              type="button"
              className="btn btn--secondary btn--small"
              onClick={() => handleRestore('topToSide')}
              disabled={disabled || saving}
              data-testid="restore-top-inheritance"
              style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 'var(--text-xs)' }}
            >
              <RefreshCw size={12} aria-hidden />
              Restaurar herencia
            </button>
          ) : null}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
          <div className="catalog-form__field">
            <label htmlFor="top-system">Sistema de unión</label>
            <select
              id="top-system"
              value={policy.topToSide.systemId}
              onChange={(e) => updateTop({ systemId: e.target.value as JoinerySystemId })}
              disabled={disabled || saving}
              data-testid="top-system-select"
            >
              {SYSTEM_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <FamilyPatternFields
            idPrefix="top"
            rule={policy.topToSide}
            disabled={disabled}
            saving={saving}
            onChange={updateTop}
          />

          <div className="catalog-form__field">
            <label htmlFor="top-start-margin">Margen frontal (mm)</label>
            <input
              id="top-start-margin"
              type="number"
              min={20}
              max={200}
              step={1}
              value={policy.topToSide.startMarginMm}
              onChange={(e) => updateTop({ startMarginMm: Number(e.target.value) })}
              disabled={disabled || saving}
              data-testid="top-start-margin-input"
            />
          </div>

          <div className="catalog-form__field">
            <label htmlFor="top-end-margin">Margen posterior (mm)</label>
            <input
              id="top-end-margin"
              type="number"
              min={20}
              max={200}
              step={1}
              value={policy.topToSide.endMarginMm}
              onChange={(e) => updateTop({ endMarginMm: Number(e.target.value) })}
              disabled={disabled || saving}
              data-testid="top-end-margin-input"
            />
          </div>
        </div>
      </div>

      {/* Regla 3: Estante con Laterales */}
      <div
        className="machine-output-card"
        data-testid="construction-family-shelf"
        style={{ display: 'grid', gap: 12 }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <h4 style={{ margin: 0 }}>Estante con Laterales</h4>
            <span
              style={{
                fontSize: 'var(--text-xs)',
                padding: '2px 6px',
                borderRadius: 4,
                background: policy.shelfToSide.provenance === 'factory' ? 'var(--color-primary-100, #ebf5ff)' : 'var(--surface-hover)',
                color: policy.shelfToSide.provenance === 'factory' ? 'var(--color-primary-800, #1e429f)' : 'var(--text-muted)',
                fontWeight: 600,
              }}
              data-testid="shelf-provenance-badge"
            >
              {policy.shelfToSide.provenance === 'factory' ? 'Fábrica' : 'Estándar'}
            </span>
          </div>
          {policy.shelfToSide.provenance === 'factory' ? (
            <button
              type="button"
              className="btn btn--secondary btn--small"
              onClick={() => handleRestore('shelfToSide')}
              disabled={disabled || saving}
              data-testid="restore-shelf-inheritance"
              style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 'var(--text-xs)' }}
            >
              <RefreshCw size={12} aria-hidden />
              Restaurar herencia
            </button>
          ) : null}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
          <div className="catalog-form__field">
            <label htmlFor="shelf-system">Sistema de unión</label>
            <select
              id="shelf-system"
              value={policy.shelfToSide.systemId}
              onChange={(e) => updateShelf({ systemId: e.target.value as JoinerySystemId })}
              disabled={disabled || saving}
              data-testid="shelf-system-select"
            >
              {SYSTEM_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <FamilyPatternFields
            idPrefix="shelf"
            rule={policy.shelfToSide}
            disabled={disabled}
            saving={saving}
            onChange={updateShelf}
          />

          <div className="catalog-form__field">
            <label htmlFor="shelf-start-margin">Margen frontal (mm)</label>
            <input
              id="shelf-start-margin"
              type="number"
              min={20}
              max={200}
              step={1}
              value={policy.shelfToSide.startMarginMm}
              onChange={(e) => updateShelf({ startMarginMm: Number(e.target.value) })}
              disabled={disabled || saving}
              data-testid="shelf-start-margin-input"
            />
          </div>

          <div className="catalog-form__field">
            <label htmlFor="shelf-end-margin">Margen posterior (mm)</label>
            <input
              id="shelf-end-margin"
              type="number"
              min={20}
              max={200}
              step={1}
              value={policy.shelfToSide.endMarginMm}
              onChange={(e) => updateShelf({ endMarginMm: Number(e.target.value) })}
              disabled={disabled || saving}
              data-testid="shelf-end-margin-input"
            />
          </div>
        </div>
      </div>

      {/* Regla 4: Fondo / Respaldo */}
      <div
        className="machine-output-card"
        data-testid="construction-family-back"
        style={{ display: 'grid', gap: 12 }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <h4 style={{ margin: 0 }}>Fondo / Respaldo</h4>
            <span
              style={{
                fontSize: 'var(--text-xs)',
                padding: '2px 6px',
                borderRadius: 4,
                background: policy.backPanel.provenance === 'factory' ? 'var(--color-primary-100, #ebf5ff)' : 'var(--surface-hover)',
                color: policy.backPanel.provenance === 'factory' ? 'var(--color-primary-800, #1e429f)' : 'var(--text-muted)',
                fontWeight: 600,
              }}
              data-testid="back-provenance-badge"
            >
              {policy.backPanel.provenance === 'factory' ? 'Fábrica' : 'Estándar'}
            </span>
          </div>
          {policy.backPanel.provenance === 'factory' ? (
            <button
              type="button"
              className="btn btn--secondary btn--small"
              onClick={() => handleRestore('backPanel')}
              disabled={disabled || saving}
              data-testid="restore-back-inheritance"
              style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 'var(--text-xs)' }}
            >
              <RefreshCw size={12} aria-hidden />
              Restaurar herencia
            </button>
          ) : null}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
          <div className="catalog-form__field">
            <label htmlFor="back-screw-code">Código de tornillo / fijación</label>
            <input
              id="back-screw-code"
              type="text"
              value={policy.backPanel.screwCode}
              onChange={(e) => updateBack({ screwCode: e.target.value })}
              disabled={disabled || saving}
              data-testid="back-screw-code-input"
            />
          </div>

          <div className="catalog-form__field">
            <label htmlFor="back-inset">Retiro / Inset (mm)</label>
            <input
              id="back-inset"
              type="number"
              min={0}
              max={50}
              step={1}
              value={policy.backPanel.insetMm}
              onChange={(e) => updateBack({ insetMm: Number(e.target.value) })}
              disabled={disabled || saving}
              data-testid="back-inset-input"
            />
          </div>

          <div className="catalog-form__field">
            <label htmlFor="back-max-spacing">Espaciado máximo entre tornillos (mm)</label>
            <input
              id="back-max-spacing"
              type="number"
              min={100}
              max={800}
              step={50}
              value={policy.backPanel.maxSpacingMm}
              onChange={(e) => updateBack({ maxSpacingMm: Number(e.target.value) })}
              disabled={disabled || saving}
              data-testid="back-max-spacing-input"
            />
            <p className="settings-hint" style={{ margin: 0 }}>
              La cantidad se deriva de cada tramo del perímetro (#874): verticales según el alto del mueble,
              horizontales según el ancho.
            </p>
          </div>

          <div className="catalog-form__field">
            <label htmlFor="back-start-margin">Margen esquina inicial (mm)</label>
            <input
              id="back-start-margin"
              type="number"
              min={20}
              max={200}
              step={1}
              value={policy.backPanel.startMarginMm}
              onChange={(e) => updateBack({ startMarginMm: Number(e.target.value) })}
              disabled={disabled || saving}
              data-testid="back-start-margin-input"
            />
          </div>

          <div className="catalog-form__field">
            <label htmlFor="back-end-margin">Margen esquina final (mm)</label>
            <input
              id="back-end-margin"
              type="number"
              min={20}
              max={200}
              step={1}
              value={policy.backPanel.endMarginMm}
              onChange={(e) => updateBack({ endMarginMm: Number(e.target.value) })}
              disabled={disabled || saving}
              data-testid="back-end-margin-input"
            />
          </div>
        </div>
      </div>

      {/* Regla 5 (#1699): Bisagras por altura — la política de fábrica
          (doorHingeDemand), el peldaño entre la tabla de cada bisagra y la
          escalera de librería. Las excepciones por componente se editan en la
          ficha del componente, no acá. */}
      <div
        className="machine-output-card"
        data-testid="construction-family-hinge-demand"
        style={{ display: 'grid', gap: 12 }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <h4 style={{ margin: 0 }}>Bisagras por altura de puerta</h4>
            <span
              style={{
                fontSize: 'var(--text-xs)',
                padding: '2px 6px',
                borderRadius: 4,
                background: policy.doorHingeDemand ? 'var(--color-primary-100, #ebf5ff)' : 'var(--surface-hover)',
                color: policy.doorHingeDemand ? 'var(--color-primary-800, #1e429f)' : 'var(--text-muted)',
                fontWeight: 600,
              }}
              data-testid="hinge-demand-provenance-badge"
            >
              {policy.doorHingeDemand ? 'Fábrica' : 'Estándar'}
            </span>
          </div>
          {policy.doorHingeDemand ? (
            <button
              type="button"
              className="btn btn--secondary btn--small"
              onClick={() => handleRestore('doorHingeDemand')}
              disabled={disabled || saving}
              data-testid="restore-hinge-demand-inheritance"
              style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 'var(--text-xs)' }}
            >
              <RefreshCw size={12} aria-hidden />
              Restaurar herencia
            </button>
          ) : null}
        </div>

        <p className="settings-hint" style={{ margin: 0 }}>
          Cuántas bisagras lleva una PUERTA según su alto, para todo el taller. Gana la
          excepción del componente (se edita en su ficha) y la tabla de la bisagra elegida;
          sin tabla en el herraje, manda esta política y después la escalera de librería.
          La cantidad por banda va de 2 a 5, igual que la tabla de cada bisagra.
        </p>

        <HingeBandsEditor
          idPrefix="settings-hinge"
          testIdPrefix="construction-hinge-band"
          rows={hingeRows}
          onRowsChange={(rows) => updateHingeDemand(rows, hingeSurge)}
          widthSurgeMm={hingeSurge}
          onWidthSurgeChange={(value) => updateHingeDemand(hingeRows, value)}
          canMutate={!disabled && !saving}
          errors={hingeIssues}
          surgeTestId="construction-hinge-width-surge"
        />

        <div className="catalog-form__field">
          <label htmlFor="settings-hinge-avoid-clearance">
            Holgura de bisagras frente a entrepaños y cajones internos (mm)
          </label>
          <input
            id="settings-hinge-avoid-clearance"
            type="number"
            inputMode="decimal"
            min={0}
            max={MAX_DOOR_HINGE_AVOID_CLEARANCE_MM}
            step={1}
            placeholder={`${DEFAULT_DOOR_HINGE_AVOID_CLEARANCE_MM} (estándar)`}
            value={clearanceDraft}
            onChange={(e) => updateClearance(e.target.value)}
            disabled={disabled || saving}
            aria-invalid={clearanceError ? true : undefined}
            aria-describedby={
              clearanceError
                ? 'settings-hinge-avoid-clearance-hint settings-hinge-avoid-clearance-error'
                : 'settings-hinge-avoid-clearance-hint'
            }
            data-testid="construction-hinge-avoid-clearance"
          />
          <p id="settings-hinge-avoid-clearance-hint" className="settings-hint" style={{ margin: 0 }}>
            Las bisagras intermedias se corren al hueco libre más cercano para no caer sobre un
            entrepaño o un cajón interno; esta holgura se deja a cada lado del obstáculo. La primera
            y la última bisagra no se mueven y la cantidad comprada no cambia. Vacío usa el
            estándar de {DEFAULT_DOOR_HINGE_AVOID_CLEARANCE_MM} mm.
          </p>
          {clearanceError ? (
            <p id="settings-hinge-avoid-clearance-error" data-testid="construction-hinge-avoid-clearance-error" className="settings-hint" style={{ margin: 0, color: 'var(--color-danger-800, #9b1c1c)' }}>
              {clearanceError}
            </p>
          ) : null}
        </div>
      </div>

      {/* Historial de Versiones Oficiales de Biblioteca (#944) */}
      {releases && releases.length > 0 ? (
        <details
          className="settings-disclosure"
          data-testid="library-releases-history"
          style={{
            border: '1px solid var(--border-default)',
            borderRadius: 'var(--radius-md)',
            padding: 'var(--space-3)',
            background: 'var(--surface-hover)',
          }}
        >
          <summary
            style={{
              cursor: 'pointer',
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 'var(--text-sm)',
            }}
          >
            <History size={16} aria-hidden />
            Historial de versiones oficiales de biblioteca ({releases.length})
          </summary>
          <div style={{ display: 'grid', gap: 'var(--space-2)', marginTop: 'var(--space-3)' }}>
            {releases.map((rel) => {
              const isCurrentBase = activeOverlay?.baseReleaseId === rel.id;
              const isLatest = latestRelease?.id === rel.id;
              return (
                <div
                  key={rel.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    padding: 'var(--space-2) var(--space-3)',
                    background: 'var(--surface-primary, #fff)',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border-default)',
                    fontSize: 'var(--text-xs)',
                    flexWrap: 'wrap',
                    gap: 8,
                  }}
                  data-testid={`release-item-${rel.version}`}
                >
                  <div style={{ display: 'grid', gap: 2 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <strong>v{rel.version}</strong>
                      {isCurrentBase ? (
                        <span
                          style={{
                            padding: '1px 6px',
                            borderRadius: 4,
                            background: 'var(--color-success-100, #e6f7ed)',
                            color: 'var(--color-success-800, #155724)',
                            fontWeight: 600,
                          }}
                          data-testid={`badge-active-${rel.version}`}
                        >
                          Activa en taller
                        </span>
                      ) : null}
                      {isLatest ? (
                        <span
                          style={{
                            padding: '1px 6px',
                            borderRadius: 4,
                            background: 'var(--color-primary-100, #ebf5ff)',
                            color: 'var(--color-primary-800, #1e429f)',
                            fontWeight: 600,
                          }}
                        >
                          Última oficial
                        </span>
                      ) : null}
                    </div>
                    {rel.changelog ? (
                      <span style={{ color: 'var(--text-muted)' }}>{rel.changelog}</span>
                    ) : null}
                  </div>
                  {!isCurrentBase && onRebase ? (
                    <button
                      type="button"
                      className="btn btn--secondary btn--xs"
                      onClick={() => onRebase(rel.id)}
                      disabled={disabled || rebasing}
                      data-testid={`rebase-to-${rel.version}-btn`}
                    >
                      Cambiar a v{rel.version}
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        </details>
      ) : null}

      {/* Acción Global: Restaurar Todo */}
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 'var(--space-2)' }}>
        <button
          type="button"
          className="btn btn--secondary"
          onClick={handleRestoreAll}
          disabled={disabled || saving}
          data-testid="restore-all-construction-inheritance"
          style={{ display: 'flex', alignItems: 'center', gap: 6 }}
        >
          <RefreshCw size={14} aria-hidden />
          Restaurar todas las reglas a Estándar Granete
        </button>
      </div>
    </fieldset>
  );
}
