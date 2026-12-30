/**
 * Quitar los costos de la fábrica a una tienda que ya existía (#455). Primero
 * dice si se puede y qué cambia; quitarlos no se deshace.
 */
import { useState, type FormEvent, type ReactNode } from 'react';
import type { StoreCostsBlocker, StoreCostsReview } from '@granete/storage';
import { Modal, submitBusyLabel } from '../common';
import { furnitureCount } from './catalogChanges';

const BLOCKERS: Record<StoreCostsBlocker, string> = {
  relationship_not_usable: 'El vínculo con esta tienda no está activo o no incluye vender con tu catálogo.',
  purchase_prices_missing: 'La tienda no tiene precios de compra vigentes. Asignale una lista y pedile que use la versión del catálogo sobre la que la armaste.',
  furniture_not_linked: 'La tienda todavía no confirmó qué muebles suyos son los tuyos. Lo hace en Ajustes, Talleres vinculados.',
  store_not_ready: 'La tienda todavía no terminó de definir sus precios al público. Lo hace en Ajustes, Talleres vinculados.',
};

export function StoreCostsDialog({ storeName, review, canCommit, busy, error, onClose, onRemove }: {
  readonly storeName: string;
  readonly review: StoreCostsReview;
  readonly canCommit: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onRemove: () => void;
}): ReactNode {
  const [confirmed, setConfirmed] = useState(false);
  const unpriced = review.unpriced_furniture_count;
  const offers = review.removable && canCommit;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!busy && confirmed) onRemove();
  };
  return (
    <Modal open onClose={onClose} title={`Tus costos en ${storeName}`} size="md" dataTestId="store-costs-dialog">
      <form className="catalog-publication-form" onSubmit={submit}>
        {review.state === 'without_costs' ? <p>Esta tienda no tiene tus costos. Cotiza sólo con sus precios al público.</p> : null}
        {review.state === 'not_copied' ? <p>Tu fábrica no creó esta tienda, así que no recibió una copia de tu catálogo con costos.</p> : null}
        {review.state === 'with_costs' ? (
          <>
            <p>
              Esta tienda recibió una copia de tu catálogo con lo que te cuesta.
              {' '}{review.cost_count === 1 ? 'Queda 1 costo' : `Quedan ${review.cost_count} costos`} entre tableros, cantos, herrajes y mano de obra.
            </p>
            {review.blockers.length > 0 ? (
              <div>
                <p className="catalog-publication-form__category">Qué falta para poder quitarlos</p>
                <ul className="catalog-publication-form__changes">
                  {review.blockers.map((blocker) => <li key={blocker}>{BLOCKERS[blocker]}</li>)}
                </ul>
              </div>
            ) : (
              <div className="catalog-publication-form__effect">
                <p>Desde ese momento la tienda cotiza sólo con sus precios al público. Lo que cargó con códigos propios no se toca.</p>
                <p>Las cotizaciones hechas y su historial de precios quedan como están, con los costos de entonces.</p>
              </div>
            )}
            {review.removable && unpriced > 0 ? (
              <p role="status" className="catalog-publications__error">
                {furnitureCount(unpriced)} de {review.furniture_count} no {unpriced === 1 ? 'tiene' : 'tienen'} precio de compra: la tienda no va a poder {unpriced === 1 ? 'cotizarlo' : 'cotizarlos'} hasta que lo {unpriced === 1 ? 'tenga' : 'tengan'}.
              </p>
            ) : null}
            {review.removable && !canCommit ? <p role="status" className="settings-hint">Quitar los costos le toca a administración.</p> : null}
            {offers ? (
              <label className="catalog-publication-form__option">
                <input type="checkbox" checked={confirmed} disabled={busy} onChange={(event) => setConfirmed(event.target.checked)} /> Entiendo que no se puede deshacer
              </label>
            ) : null}
          </>
        ) : null}
        {error ? <p role="alert" className="catalog-publications__error">{error}</p> : null}
        <div className="catalog-publication-form__actions">
          <button type="button" className="btn btn--secondary" onClick={onClose} disabled={busy}>{offers ? 'Cancelar' : 'Cerrar'}</button>
          {offers ? <button type="submit" className="btn btn--danger" disabled={busy || !confirmed}>{submitBusyLabel(busy, 'Quitar los costos', 'Quitando…')}</button> : null}
        </div>
      </form>
    </Modal>
  );
}
