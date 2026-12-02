/**
 * #1675 PS-12 — the utilities of one survey space positioned on plan walls:
 * list, add, edit and remove. The wall is chosen among the Proyectar walls
 * and the walls SketchUp published with the released revision (options from
 * the host); the server draws them on the plan and warns on clashes. The
 * component never computes positions or clashes.
 */
import { useState, type ReactNode } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import {
  SURVEY_UTILITY_KINDS,
  SURVEY_UTILITY_KIND_LABELS_ES,
  type SurveyElement,
  type SurveyElementInput,
  type SurveySpace,
  type SurveyUtilityKind,
} from '@granete/domain';
import { utilityWallKey, type UtilityWallOption } from './surveyUtilityWalls';

const SOURCE_LABELS: Readonly<Record<UtilityWallOption['source'], string>> = {
  proyectar: 'Plano de Proyectar',
  sketchup: 'Muros de SketchUp (liberación)',
};

interface Draft {
  readonly id?: string;
  readonly utilityKind: SurveyUtilityKind;
  readonly label: string;
  readonly wallKey: string;
  readonly offsetMm: string;
  readonly mountHeightMm: string;
}

function toInput(el: SurveyElement): SurveyElementInput {
  return {
    id: el.id,
    kind: el.kind,
    label: el.label,
    widthMm: el.widthMm,
    heightMm: el.heightMm,
    distanceMm: el.distanceMm,
    notes: el.notes,
    ...(el.placement ? { placement: el.placement } : {}),
  };
}

function mm(value: number): string {
  return `${value.toLocaleString('es-MX')} mm`;
}

export interface SurveyUtilitiesEditorProps {
  readonly space: SurveySpace;
  readonly walls: readonly UtilityWallOption[];
  readonly canEdit: boolean;
  /** Saves the space's full element list (the survey upsert replaces it). */
  readonly onSaveElements?: (elements: readonly SurveyElementInput[]) => void | Promise<void>;
}

export function SurveyUtilitiesEditor({ space, walls, canEdit, onSaveElements }: SurveyUtilitiesEditorProps): ReactNode {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const placed = space.elements.filter((el) => el.kind === 'utility' && el.placement);
  const wallByKey = new Map(walls.map((w) => [w.key, w]));
  const testId = `survey-utilities-${space.id}`;

  const startNew = (): void => {
    setError(null);
    setDraft({ utilityKind: 'water_cold', label: '', wallKey: walls[0]?.key ?? '', offsetMm: '', mountHeightMm: '' });
  };
  const startEdit = (el: SurveyElement): void => {
    if (!el.placement) return;
    setError(null);
    setDraft({
      id: el.id,
      utilityKind: el.placement.utilityKind,
      label: el.label,
      wallKey: utilityWallKey(el.placement.wallSource, el.placement.planSpaceId, el.placement.planWallId),
      offsetMm: String(el.placement.offsetMm),
      mountHeightMm: String(el.placement.mountHeightMm),
    });
  };

  const save = (): void => {
    if (!draft) return;
    const wall = wallByKey.get(draft.wallKey);
    const offset = Number(draft.offsetMm);
    const height = Number(draft.mountHeightMm);
    if (!draft.label.trim()) return setError('El servicio necesita una etiqueta (por ejemplo «Agua fría tarja»).');
    if (!wall) return setError('Elegí el muro donde está el servicio.');
    if (draft.offsetMm.trim() === '' || !Number.isFinite(offset) || offset < 0) return setError('La distancia desde el inicio del muro debe ser 0 o más (mm).');
    if (offset > wall.lengthMm) return setError(`La distancia supera el largo del muro (${mm(wall.lengthMm)}).`);
    if (draft.mountHeightMm.trim() === '' || !Number.isFinite(height) || height < 0) return setError('La altura desde el piso debe ser 0 o más (mm).');
    const element: SurveyElementInput = {
      ...(draft.id ? { id: draft.id } : {}),
      kind: 'utility',
      label: draft.label.trim(),
      placement: {
        utilityKind: draft.utilityKind,
        wallSource: wall.source,
        planSpaceId: wall.spaceId,
        planWallId: wall.wallId,
        offsetMm: offset,
        mountHeightMm: height,
      },
    };
    const others = space.elements.filter((el) => el.id !== draft.id).map(toInput);
    void onSaveElements?.(draft.id ? space.elements.map((el) => (el.id === draft.id ? element : toInput(el))) : [...others, element]);
    setDraft(null);
    setError(null);
  };

  const remove = (id: string): void => {
    void onSaveElements?.(space.elements.filter((el) => el.id !== id).map(toInput));
  };

  const sources = (['proyectar', 'sketchup'] as const).filter((source) => walls.some((w) => w.source === source));

  return (
    <section className="site-survey__utilities" aria-label={`Servicios ubicados en muros de ${space.name}`} data-testid={testId}>
      <div className="site-survey__utilities-head">
        <h5 className="site-survey__utilities-title">Servicios en muros</h5>
        {canEdit && onSaveElements && !draft ? (
          <button type="button" className="btn btn--small" onClick={startNew} disabled={walls.length === 0} data-testid={`${testId}-add`}>
            <Plus size={14} aria-hidden="true" /> Ubicar servicio
          </button>
        ) : null}
      </div>

      {walls.length === 0 ? (
        <p className="site-survey__hint" data-testid={`${testId}-no-walls`}>
          Para ubicar servicios hacen falta muros: dibujalos en Proyectar o publicalos desde SketchUp.
        </p>
      ) : null}

      {placed.length > 0 ? (
        <ul className="site-survey__utility-list">
          {placed.map((el) => {
            const p = el.placement!;
            const wall = wallByKey.get(utilityWallKey(p.wallSource, p.planSpaceId, p.planWallId));
            return (
              <li key={el.id} className="site-survey__utility" data-testid={`${testId}-row-${el.id}`}>
                <span className="site-survey__element-kind">{SURVEY_UTILITY_KIND_LABELS_ES[p.utilityKind]}</span>
                <span>
                  {el.label} · {wall ? `${wall.label} (${wall.spaceName})` : 'muro que ya no está en el plano'} · a {mm(p.offsetMm)} · altura {mm(p.mountHeightMm)}
                </span>
                {canEdit && onSaveElements ? (
                  <span className="site-survey__utility-actions">
                    <button type="button" className="btn btn--ghost btn--small btn--icon" aria-label={`Editar ${el.label}`} onClick={() => startEdit(el)}>
                      <Pencil size={14} aria-hidden="true" />
                    </button>
                    <button type="button" className="btn btn--ghost btn--small btn--icon" aria-label={`Quitar ${el.label}`} onClick={() => remove(el.id)}>
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : walls.length > 0 ? (
        <p className="site-survey__hint">Todavía no hay servicios ubicados en este espacio.</p>
      ) : null}

      {draft ? (
        <div className="site-survey__utility-form" data-testid={`${testId}-form`}>
          <label className="field">
            <span className="field__label">Tipo</span>
            <select
              className="input"
              value={draft.utilityKind}
              onChange={(e) => setDraft({ ...draft, utilityKind: e.target.value as SurveyUtilityKind })}
              data-testid={`${testId}-kind`}
            >
              {SURVEY_UTILITY_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {SURVEY_UTILITY_KIND_LABELS_ES[kind]}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field__label">Etiqueta</span>
            <input className="input" value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} data-testid={`${testId}-label`} />
          </label>
          <label className="field">
            <span className="field__label">Muro</span>
            <select className="input" value={draft.wallKey} onChange={(e) => setDraft({ ...draft, wallKey: e.target.value })} data-testid={`${testId}-wall`}>
              {sources.map((source) => (
                <optgroup key={source} label={SOURCE_LABELS[source]}>
                  {walls
                    .filter((w) => w.source === source)
                    .map((w) => (
                      <option key={w.key} value={w.key}>
                        {w.spaceName} · {w.label} ({mm(w.lengthMm)})
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field__label">Distancia desde el inicio del muro (mm)</span>
            <input
              type="number"
              min={0}
              className="input"
              value={draft.offsetMm}
              onChange={(e) => setDraft({ ...draft, offsetMm: e.target.value })}
              data-testid={`${testId}-offset`}
            />
          </label>
          <label className="field">
            <span className="field__label">Altura desde el piso (mm)</span>
            <input
              type="number"
              min={0}
              className="input"
              value={draft.mountHeightMm}
              onChange={(e) => setDraft({ ...draft, mountHeightMm: e.target.value })}
              data-testid={`${testId}-height`}
            />
          </label>
          {error ? (
            <p className="site-survey__error" role="alert" data-testid={`${testId}-error`}>
              {error}
            </p>
          ) : null}
          <div className="site-survey__utility-form-actions">
            <button type="button" className="btn btn--primary btn--small" onClick={save} data-testid={`${testId}-save`}>
              Guardar servicio
            </button>
            <button type="button" className="btn btn--ghost btn--small" onClick={() => setDraft(null)}>
              Cancelar
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
