/**
 * Ocultar las recetas de la fábrica a una tienda que ya existía (#454).
 * Primero dice si se puede y qué cambia; ocultarlas no se deshace.
 */
import { useState, type FormEvent, type ReactNode } from 'react';
import type { StoreRecipesBlocker, StoreRecipesReview } from '@granete/storage';
import { Modal, submitBusyLabel } from '../common';
import { furnitureCount } from './catalogChanges';

const BLOCKERS: Record<StoreRecipesBlocker, string> = {
  relationship_not_usable: 'El vínculo con esta tienda no está activo o no incluye vender con tu catálogo.',
  costs_not_removed: 'La tienda todavía tiene tus costos y calcula sus precios con la receta. Primero quitáselos desde «¿Tiene tus costos?».',
  store_has_own_recipes: 'La tienda creó muebles, estructuras, componentes o agregados propios, y también dejaría de ver esas recetas. Para ocultar las tuyas, la tienda tiene que borrarlos antes.',
};

export function StoreRecipesDialog({ storeName, review, canCommit, busy, error, onClose, onWithhold }: {
  readonly storeName: string;
  readonly review: StoreRecipesReview;
  readonly canCommit: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onWithhold: () => void;
}): ReactNode {
  const [confirmed, setConfirmed] = useState(false);
  const offers = review.withholdable && canCommit;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!busy && confirmed) onWithhold();
  };
  return (
    <Modal open onClose={onClose} title={`Tus recetas en ${storeName}`} size="md" dataTestId="store-recipes-dialog">
      <form className="catalog-publication-form" onSubmit={submit}>
        {review.state === 'without_recipes' ? <p>Esta tienda no ve tus recetas. Elige, cotiza y ve en 3D tus muebles.</p> : null}
        {review.state === 'not_copied' ? <p>Tu fábrica no creó esta tienda, así que no recibió una copia de tus recetas.</p> : null}
        {review.state === 'with_recipes' ? (
          <>
            <p>Esta tienda recibió una copia de tu catálogo y puede ver cómo se arma cada mueble: {furnitureCount(review.furniture_count)}.</p>
            {review.blockers.length > 0 ? (
              <div>
                <p className="catalog-publication-form__category">Qué falta para poder ocultarlas</p>
                <ul className="catalog-publication-form__changes">
                  {review.blockers.map((blocker) => <li key={blocker}>{BLOCKERS[blocker]}</li>)}
                </ul>
              </div>
            ) : (
              <div className="catalog-publication-form__effect">
                <p>La tienda sigue eligiendo, cotizando y viendo en 3D tus muebles. Deja de ver fórmulas, uniones, perforaciones, listas de herrajes y despiece, y ya no puede cambiar cómo se arman.</p>
                <p>En SketchUp sigue recibiendo las piezas, porque el modelo se arma con ellas: ahí las puede medir. Lo que ya haya copiado o descargado no se puede recuperar.</p>
              </div>
            )}
            {review.withholdable && !canCommit ? <p role="status" className="settings-hint">Ocultar las recetas le toca a administración.</p> : null}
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
          {offers ? <button type="submit" className="btn btn--danger" disabled={busy || !confirmed}>{submitBusyLabel(busy, 'Ocultar las recetas', 'Ocultando…')}</button> : null}
        </div>
      </form>
    </Modal>
  );
}
