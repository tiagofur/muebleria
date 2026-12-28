/**
 * «Cambiar modelo» de una parte de juego (#1435): la parte toma el diseño de
 * otro herraje del catálogo sin salir del juego ni recrearlo.
 */

import { useId, useState, type ReactNode } from 'react';
import type { Hardware, OptionGroup } from '@granete/domain';

import { kitPartModelCandidates } from './kitPartModel';

export interface KitPartModelSwapProps {
  readonly part: Hardware;
  readonly hardware: readonly Hardware[];
  readonly optionGroups?: readonly OptionGroup[];
  readonly onChangeModel: (part: Hardware, model: Hardware) => Promise<void>;
}

function modelLabel(model: Hardware): string {
  const hasDesign = Boolean(model.visualAsset) || (model.pieces ?? []).some((p) => p.asset);
  return `${model.code} — ${model.name}${hasDesign ? '' : ' (sin diseño 3D)'}`;
}

export function KitPartModelSwap({
  part,
  hardware,
  optionGroups,
  onChangeModel,
}: KitPartModelSwapProps): ReactNode {
  const [open, setOpen] = useState(false);
  const [modelId, setModelId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [appliedCode, setAppliedCode] = useState<string | null>(null);
  const selectId = useId();

  const { grouped, others } = kitPartModelCandidates(part, hardware, optionGroups);
  const candidates = [...grouped.flatMap((g) => g.models), ...others];

  const close = () => {
    setOpen(false);
    setModelId('');
    setError(null);
  };

  const apply = async () => {
    const model = candidates.find((h) => h.id === modelId);
    if (!model || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onChangeModel(part, model);
      setAppliedCode(model.code);
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cambiar el modelo.');
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <div className="catalog-form__inline-actions catalog-hw-part__model">
        <button
          type="button"
          className="btn btn--small"
          aria-label={`Cambiar modelo de ${part.code}`}
          onClick={() => {
            setAppliedCode(null);
            setOpen(true);
          }}
          data-testid={`hardware-form-kit-part-model-${part.code}`}
        >
          Cambiar modelo
        </button>
        {appliedCode ? (
          <span className="catalog-form__hint" role="status">
            Ahora usa el modelo {appliedCode}. Revisá el precio y el código del juego.
          </span>
        ) : null}
      </div>
    );
  }

  return (
    <div className="catalog-form__field catalog-hw-part__model">
      <label htmlFor={selectId}>Modelo nuevo para {part.code}</label>
      <select
        id={selectId}
        className="select select--sm"
        value={modelId}
        disabled={busy || candidates.length === 0}
        onChange={(e) => setModelId(e.target.value)}
        data-testid={`hardware-form-kit-part-model-select-${part.code}`}
      >
        <option value="">
          {candidates.length === 0 ? 'No hay otro herraje compatible' : 'Elegí un herraje…'}
        </option>
        {grouped.map(({ group, models }) => (
          <optgroup key={group.id} label={group.name}>
            {models.map((h) => (
              <option key={h.id} value={h.id}>
                {modelLabel(h)}
              </option>
            ))}
          </optgroup>
        ))}
        {others.length > 0 ? (
          <optgroup label={grouped.length > 0 ? 'Otros herrajes' : 'Herrajes'}>
            {others.map((h) => (
              <option key={h.id} value={h.id}>
                {modelLabel(h)}
              </option>
            ))}
          </optgroup>
        ) : null}
      </select>
      <p className="catalog-form__hint">
        La parte toma el diseño 3D, las medidas, los acabados y la perforación del
        herraje elegido. Conserva su código, su posición y su lugar en el juego. Se
        guarda al tocar «Usar este modelo».
      </p>
      {error ? (
        <p className="catalog-form__error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="catalog-form__inline-actions">
        <button
          type="button"
          className="btn btn--small btn--primary"
          disabled={busy || !modelId}
          onClick={() => void apply()}
          data-testid={`hardware-form-kit-part-model-apply-${part.code}`}
        >
          {busy ? 'Cambiando…' : 'Usar este modelo'}
        </button>
        <button type="button" className="btn btn--small" disabled={busy} onClick={close}>
          Cancelar
        </button>
      </div>
    </div>
  );
}
