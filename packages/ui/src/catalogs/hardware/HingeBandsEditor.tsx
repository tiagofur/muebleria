/**
 * #1699 — el editor de bandas «bisagras por altura de puerta» (alto máximo →
 * cantidad + recargo por ancho) que comparten la ficha del herraje (#1579) y
 * la familia «Bisagras por altura» de Config de fábrica. Filas de texto: la
 * validación estricta corre afuera (la ficha al enviar; la política, en línea
 * contra el bound 2..5 del servidor). Sin filas muestra el botón de la tabla
 * sugerida; con filas muestra el recargo por ancho (tri-state: vacío hereda
 * la regla de librería 650, «0» lo desactiva).
 */

import { type ReactNode } from 'react';

import { suggestedHingeDemandRows, type HingeBandsDraftRow } from './hardwareDraft';

export interface HingeBandsEditorProps {
  /** Prefijo de id/htmlFor — único por instancia del formulario. */
  readonly idPrefix: string;
  /** Prefijo de data-testid de las filas (p.ej. «hardware-hinge-band»). */
  readonly testIdPrefix: string;
  readonly rows: readonly HingeBandsDraftRow[];
  readonly onRowsChange: (rows: HingeBandsDraftRow[]) => void;
  /** Recargo por ancho como texto del input: '' hereda, '0' desactiva. */
  readonly widthSurgeMm: string;
  readonly onWidthSurgeChange: (value: string) => void;
  readonly canMutate: boolean;
  /** Errores de validación en línea (español) bajo las filas. */
  readonly errors?: readonly string[];
  /** testid del input del recargo (default: el de la ficha). */
  readonly surgeTestId?: string;
}

/**
 * Errores de las filas ANTES de convertir a dato de dominio — copy en
 * español del MISMO contrato que valida el servidor (bandas ascendentes,
 * cantidad entera 2..5, recargo no negativo). Un helper de UI: la autoridad
 * del bound vive en validateConstructionPolicy / parseFactoryHingeDemand y
 * está fijada por contracts/hingeDemandBands.contract.json.
 */
export function hingeBandsDraftIssues(
  rows: readonly HingeBandsDraftRow[],
  widthSurgeMm: string,
): string[] {
  const issues: string[] = [];
  let previous = 0;
  rows.forEach((row, idx) => {
    const band = idx + 1;
    const height = Number(row.upToHeightMm);
    if (!row.upToHeightMm.trim() || !Number.isFinite(height) || height <= 0) {
      issues.push(`La banda ${band} necesita un alto en mm mayor a 0.`);
    } else if (height <= previous) {
      issues.push(`Los altos deben ascender: la banda ${band} repite o baja el alto (${row.upToHeightMm} mm).`);
    } else {
      previous = height;
    }
    const hinges = Number(row.hinges);
    if (!Number.isInteger(hinges) || hinges < 2 || hinges > 5) {
      issues.push(`La banda ${band} necesita una cantidad entera de bisagras entre 2 y 5.`);
    }
  });
  const surge = widthSurgeMm.trim();
  if (surge !== '') {
    const value = Number(surge);
    if (!Number.isFinite(value) || value < 0) {
      issues.push('El recargo por ancho debe ser un número mayor o igual a 0.');
    }
  }
  return issues;
}

export function HingeBandsEditor({
  idPrefix,
  testIdPrefix,
  rows,
  onRowsChange,
  widthSurgeMm,
  onWidthSurgeChange,
  canMutate,
  errors,
  surgeTestId = 'hardware-hinge-width-surge',
}: HingeBandsEditorProps): ReactNode {
  const hasTable = rows.length > 0;
  const updateRow = (idx: number, patch: Partial<HingeBandsDraftRow>) => {
    onRowsChange(rows.map((row, i) => (i === idx ? { ...row, ...patch } : row)));
  };
  const removeRow = (idx: number) => {
    onRowsChange(rows.filter((_, i) => i !== idx));
  };
  const addRow = () => {
    onRowsChange([...rows, { upToHeightMm: '', hinges: '2' }]);
  };
  const loadSuggested = () => {
    onRowsChange([...suggestedHingeDemandRows()]);
  };

  return (
    <>
      {rows.map((row, idx) => (
        <div key={idx} className="catalog-form__row" data-testid={`${testIdPrefix}-${idx}`}>
          <div className="catalog-form__field catalog-form__field--narrow">
            <label htmlFor={`${idPrefix}-height-${idx}`}>Puertas de hasta (mm)</label>
            <input
              id={`${idPrefix}-height-${idx}`}
              type="number"
              inputMode="numeric"
              min="1"
              step="1"
              value={row.upToHeightMm}
              onChange={(e) => updateRow(idx, { upToHeightMm: e.target.value })}
              disabled={!canMutate}
              data-testid={`${testIdPrefix}-${idx}-height`}
            />
          </div>
          <div className="catalog-form__field catalog-form__field--narrow">
            <label htmlFor={`${idPrefix}-hinges-${idx}`}>Bisagras</label>
            <input
              id={`${idPrefix}-hinges-${idx}`}
              type="number"
              inputMode="numeric"
              min={2}
              max={5}
              step="1"
              value={row.hinges}
              onChange={(e) => updateRow(idx, { hinges: e.target.value })}
              disabled={!canMutate}
              data-testid={`${testIdPrefix}-${idx}-hinges`}
            />
          </div>
          <div className="catalog-form__field">
            <button
              type="button"
              className="btn btn--ghost btn--small"
              onClick={() => removeRow(idx)}
              disabled={!canMutate}
              aria-label={`Quitar la banda ${idx + 1}`}
              data-testid={`${testIdPrefix}-${idx}-remove`}
            >
              Quitar
            </button>
          </div>
        </div>
      ))}

      <div className="catalog-form__row">
        <button
          type="button"
          className="btn btn--small"
          onClick={addRow}
          disabled={!canMutate}
          data-testid={`${testIdPrefix}-add`}
        >
          Añadir banda
        </button>
        {!hasTable ? (
          <button
            type="button"
            className="btn btn--ghost btn--small"
            onClick={loadSuggested}
            disabled={!canMutate}
            data-testid={`${testIdPrefix}-suggest`}
          >
            Usar la tabla sugerida
          </button>
        ) : null}
      </div>

      {errors && errors.length > 0 ? (
        <p className="catalog-form__error" role="alert" data-testid={`${testIdPrefix}-issues`}>
          {errors.map((issue, idx) => (
            <span key={idx} style={{ display: 'block' }}>
              {issue}
            </span>
          ))}
        </p>
      ) : null}

      {hasTable ? (
        <div className="catalog-form__field catalog-form__field--narrow">
          <label htmlFor={`${idPrefix}-width-surge`}>Recargo por ancho desde (mm)</label>
          <input
            id={`${idPrefix}-width-surge`}
            type="number"
            inputMode="numeric"
            min="0"
            step="1"
            placeholder="650"
            value={widthSurgeMm}
            onChange={(e) => onWidthSurgeChange(e.target.value)}
            disabled={!canMutate}
            data-testid={surgeTestId}
          />
          <p className="catalog-form__hint">
            +1 bisagra si la puerta es más ancha. Vacío usa 650 mm (regla de librería); 0
            desactiva el recargo.
          </p>
        </div>
      ) : null}
    </>
  );
}
