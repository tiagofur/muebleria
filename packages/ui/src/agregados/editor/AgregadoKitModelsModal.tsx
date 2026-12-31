/**
 * «Ofrecer otros modelos» (#1435): el agregado se puede armar con otros juegos
 * de herraje y cada mueble elige el suyo. La regla vive en el dominio
 * (`offerAgregadoKitModels`); acá sólo se elige qué ofrecer.
 */

import { useId, useState, type ReactNode } from 'react';
import {
  agregadoChargesKit,
  agregadoKitModelCandidates,
  modulesPlacingAgregado,
  offeredAgregadoKitModels,
  type Agregado,
  type AgregadoKitModelsCatalog,
  type OfferAgregadoKitModelsRequest,
} from '@granete/domain';

import { Modal } from '../../common';

export interface AgregadoKitModelsModalProps {
  readonly agregado: Agregado;
  readonly catalog: AgregadoKitModelsCatalog;
  readonly onSubmit: (req: OfferAgregadoKitModelsRequest) => Promise<void>;
  readonly onClose: () => void;
}

export function AgregadoKitModelsModal({
  agregado,
  catalog,
  onSubmit,
  onClose,
}: AgregadoKitModelsModalProps): ReactNode {
  const searchId = useId();
  const chargeHintId = useId();
  const kitId = agregado.commercialKitHardwareId ?? '';
  const kit = catalog.hardware.find((h) => h.id === kitId);
  const kitCode = kit?.code ?? kitId;
  const candidates = agregadoKitModelCandidates(catalog, agregado);
  const { models, pendingPlacements } = offeredAgregadoKitModels(catalog, agregado);
  const modules = modulesPlacingAgregado(catalog, agregado.id);
  const alreadyCharged = agregadoChargesKit(agregado, catalog);
  const chargedByModule = modules.filter((m) =>
    m.hardwareLines.some((l) => l.hardwareId === kitId),
  );

  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<readonly string[]>([]);
  // Un mueble que ya cobra el juego a mano lo pagaría dos veces.
  const [chargeKit, setChargeKit] = useState(chargedByModule.length === 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const query = search.trim().toLocaleLowerCase('es');
  const visible = candidates.filter(
    (h) =>
      selected.includes(h.id) ||
      `${h.code} ${h.name} ${h.brand ?? ''}`.toLocaleLowerCase('es').includes(query),
  );
  const canSubmit = !busy && (selected.length > 0 || pendingPlacements);

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit({ agregadoId: agregado.id, kitIds: selected, chargeKit });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron guardar los modelos.');
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={busy ? () => undefined : onClose}
      title="Ofrecer otros modelos"
      dataTestId="agregado-kit-models-modal"
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => void submit()}
            disabled={!canSubmit}
            data-testid="agregado-kit-models-submit"
          >
            {busy ? 'Guardando…' : 'Ofrecer modelos'}
          </button>
        </>
      }
    >
      <p>
        {agregado.name} usa hoy el juego <strong>{kitCode}</strong>. Marcá con qué otros juegos se
        puede armar y después elegí uno en cada mueble. El que no elija sigue con {kitCode}.
      </p>

      {models.length > 0 ? (
        <p className="catalog-form__hint" data-testid="agregado-kit-models-offered">
          Ya se ofrece: {models.map((m) => m.name).join(', ')}.
        </p>
      ) : null}

      {candidates.length > 6 ? (
        <div className="catalog-form__field">
          <label htmlFor={searchId}>Buscar juego</label>
          <input
            id={searchId}
            type="search"
            className="input"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      ) : null}

      <fieldset className="agregado-kit-models" disabled={busy}>
        <legend>Juegos para ofrecer</legend>
        {visible.map((h) => (
          <label key={h.id} className="agregado-kit-models__option">
            <input
              type="checkbox"
              checked={selected.includes(h.id)}
              onChange={(e) =>
                setSelected(
                  e.target.checked ? [...selected, h.id] : selected.filter((id) => id !== h.id),
                )
              }
            />
            <span>
              <span className="agregado-kit-models__code">{h.code}</span> {h.name}
            </span>
          </label>
        ))}
        {visible.length === 0 ? (
          <p className="catalog-form__hint">
            {candidates.length === 0
              ? 'No hay otro juego en el catálogo. Crealo en Herrajes, con Nuevo, Juego.'
              : 'Ningún juego coincide con la búsqueda.'}
          </p>
        ) : null}
      </fieldset>

      {alreadyCharged ? (
        <>
          <p className="catalog-form__hint" data-testid="agregado-kit-models-charged">
            La cotización ya cobra el juego de este agregado. Cada modelo cobra el suyo.
          </p>
          {chargedByModule.length > 0 ? (
            <p className="catalog-form__warning" data-testid="agregado-kit-models-double-charge">
              {chargedByModule.map((m) => m.code).join(', ')} lleva {kitCode} en su lista de
              herrajes. Quitalo de ahí, o el mueble que elija otro modelo paga los dos juegos.
            </p>
          ) : null}
        </>
      ) : (
        <>
          <label className="agregado-kit-models__option">
            <input
              type="checkbox"
              checked={chargeKit}
              disabled={busy}
              aria-describedby={chargeHintId}
              onChange={(e) => setChargeKit(e.target.checked)}
              data-testid="agregado-kit-models-charge"
            />
            <span>Cobrar el juego en la cotización</span>
          </label>
          <p id={chargeHintId} className="catalog-form__hint">
            {chargeKit
              ? `Hoy el agregado no cobra su juego. Se suma uno por cada ${agregado.name}, también en los muebles que sigan con ${kitCode}.`
              : 'El precio del mueble no cambia al elegir otro modelo.'}
          </p>
          {chargedByModule.length > 0 ? (
            <p className="catalog-form__warning" data-testid="agregado-kit-models-double-charge">
              {chargedByModule.map((m) => m.code).join(', ')} ya cobra {kitCode} en su lista de
              herrajes. Quitalo de ahí antes de marcar esta casilla, o se cobra dos veces.
            </p>
          ) : null}
        </>
      )}

      <p className="catalog-form__hint" data-testid="agregado-kit-models-modules">
        {modules.length === 0
          ? 'Ningún mueble usa este agregado todavía.'
          : `Van a poder elegir: ${modules.map((m) => m.code).join(', ')}.`}
      </p>

      {error ? (
        <p className="catalog-form__error" role="alert">
          {error}
        </p>
      ) : null}
    </Modal>
  );
}
