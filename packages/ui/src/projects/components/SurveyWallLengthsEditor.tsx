/**
 * #1676 PS-13 — the field length of each SketchUp wall of one survey space:
 * list, add, edit and remove. The lengths live in the space's measures, so
 * saving re-captures them (the space returns to «Levantada en obra» and needs
 * approval again). Only approved/frozen lengths are compared with the design,
 * on the server: this component never computes differences or tolerances.
 */
import { useState, type ReactNode } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import type { SpaceMeasures, SurveySpace, SurveyWallLength } from '@granete/domain';
import { utilityWallKey, type UtilityWallOption } from './surveyUtilityWalls';

interface Draft {
  /** Key of the wall being edited (absent = new). */
  readonly editingKey?: string;
  readonly wallKey: string;
  readonly lengthMm: string;
}

function mm(value: number): string {
  return `${value.toLocaleString('es-MX')} mm`;
}

function lengthKey(wl: SurveyWallLength): string {
  return utilityWallKey(wl.wallSource, wl.planSpaceId, wl.planWallId);
}

export interface SurveyWallLengthsEditorProps {
  readonly space: SurveySpace;
  /** SketchUp walls of the released revision (other sources are ignored). */
  readonly walls: readonly UtilityWallOption[];
  readonly canEdit: boolean;
  /** Re-captures the space's measures with the new wall lengths. */
  readonly onSaveMeasures?: (measures: SpaceMeasures) => void | Promise<void>;
}

export function SurveyWallLengthsEditor({ space, walls, canEdit, onSaveMeasures }: SurveyWallLengthsEditorProps): ReactNode {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sketchupWalls = walls.filter((w) => w.source === 'sketchup');
  const lengths = space.measures?.wallLengths ?? [];
  const wallByKey = new Map(sketchupWalls.map((w) => [w.key, w]));
  const testId = `survey-wall-lengths-${space.id}`;
  if (sketchupWalls.length === 0 && lengths.length === 0) return null;

  const editable = canEdit && Boolean(onSaveMeasures) && Boolean(space.measures) && space.intent !== 'fabrication';
  const measuredKeys = new Set(lengths.map(lengthKey));
  const freeWalls = (editingKey?: string): UtilityWallOption[] =>
    sketchupWalls.filter((w) => w.key === editingKey || !measuredKeys.has(w.key));

  const persist = (next: readonly SurveyWallLength[]): void => {
    if (!space.measures) return;
    const { wallLengths: _previous, ...rest } = space.measures;
    void onSaveMeasures?.(next.length > 0 ? { ...rest, wallLengths: next } : rest);
  };

  const startNew = (): void => {
    setError(null);
    setDraft({ wallKey: freeWalls()[0]?.key ?? '', lengthMm: '' });
  };

  const save = (): void => {
    if (!draft) return;
    const wall = wallByKey.get(draft.wallKey);
    const length = Number(draft.lengthMm);
    if (!wall) return setError('Elegí el muro que mediste.');
    if (draft.lengthMm.trim() === '' || !Number.isFinite(length) || length <= 0) return setError('El largo medido debe ser mayor a cero (mm).');
    const entry: SurveyWallLength = { wallSource: 'sketchup', planSpaceId: wall.spaceId, planWallId: wall.wallId, lengthMm: length };
    const kept = lengths.filter((wl) => lengthKey(wl) !== draft.editingKey && lengthKey(wl) !== wall.key);
    persist([...kept, entry]);
    setDraft(null);
    setError(null);
  };

  return (
    <section className="site-survey__utilities" aria-label={`Largo de muros medido en obra en ${space.name}`} data-testid={testId}>
      <div className="site-survey__utilities-head">
        <h5 className="site-survey__utilities-title">Largo de muros (SketchUp)</h5>
        {editable && !draft ? (
          <button type="button" className="btn btn--small" onClick={startNew} disabled={freeWalls().length === 0} data-testid={`${testId}-add`}>
            <Plus size={14} aria-hidden="true" /> Medir muro
          </button>
        ) : null}
      </div>

      <p className="site-survey__hint">
        Se comparan con el diseño cuando el ambiente está aprobado; una diferencia de más de 5 mm aparece como aviso en el plano.
      </p>
      {canEdit && !space.measures ? (
        <p className="site-survey__hint" data-testid={`${testId}-needs-measures`}>
          Primero levantá las medidas del ambiente en obra.
        </p>
      ) : null}
      {editable && space.intent === 'approved' ? (
        <p className="site-survey__hint" data-testid={`${testId}-reapprove`}>
          Guardar una medida vuelve el ambiente a «Levantada en obra»: hay que aprobarlo de nuevo.
        </p>
      ) : null}

      {lengths.length > 0 ? (
        <ul className="site-survey__utility-list">
          {lengths.map((wl) => {
            const key = lengthKey(wl);
            const wall = wallByKey.get(key);
            const name = wall ? `${wall.label} (${wall.spaceName})` : 'muro que ya no está en el plano';
            return (
              <li key={key} className="site-survey__utility" data-testid={`${testId}-row-${wl.planWallId}`}>
                <span>
                  {name} · medido {mm(wl.lengthMm)}
                </span>
                {editable ? (
                  <span className="site-survey__utility-actions">
                    {wall ? (
                      <button
                        type="button"
                        className="btn btn--ghost btn--small btn--icon"
                        aria-label={`Editar la medida de ${name}`}
                        onClick={() => {
                          setError(null);
                          setDraft({ editingKey: key, wallKey: key, lengthMm: String(wl.lengthMm) });
                        }}
                      >
                        <Pencil size={14} aria-hidden="true" />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn btn--ghost btn--small btn--icon"
                      aria-label={`Quitar la medida de ${name}`}
                      onClick={() => persist(lengths.filter((other) => lengthKey(other) !== key))}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {draft ? (
        <div className="site-survey__utility-form" data-testid={`${testId}-form`}>
          <label className="field">
            <span className="field__label">Muro</span>
            <select className="input" value={draft.wallKey} onChange={(e) => setDraft({ ...draft, wallKey: e.target.value })} data-testid={`${testId}-wall`}>
              {freeWalls(draft.editingKey).map((w) => (
                <option key={w.key} value={w.key}>
                  {w.spaceName} · {w.label} (diseño {mm(w.lengthMm)})
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field__label">Largo medido en obra (mm)</span>
            <input
              type="number"
              min={1}
              className="input"
              value={draft.lengthMm}
              onChange={(e) => setDraft({ ...draft, lengthMm: e.target.value })}
              data-testid={`${testId}-length`}
            />
          </label>
          {error ? (
            <p className="site-survey__error" role="alert" data-testid={`${testId}-error`}>
              {error}
            </p>
          ) : null}
          <div className="site-survey__utility-form-actions">
            <button type="button" className="btn btn--primary btn--small" onClick={save} data-testid={`${testId}-save`}>
              Guardar medida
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
