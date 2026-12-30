/**
 * Lo que la tienda dice de un mueble de su fábrica (#454): nombre, categoría,
 * descripción, precio de referencia y si lo muestra. Un campo vacío vuelve al
 * dato de la fábrica; la fábrica no ve nada de esto.
 */
import { useState, type FormEvent, type ReactNode } from 'react';
import type { StoreCatalogOverlay, StoreCatalogProductRequest } from '@granete/storage';
import { submitBusyLabel } from '../common';

const NAME_MAX = 200;
const CATEGORY_MAX = 100;
const TEXT_MAX = 2000;
const ORDER_MAX = 1_000_000;

const numberText = (value: number | null | undefined) => (value === null || value === undefined ? '' : String(value));

export function StoreCatalogProductForm({ name, category, overlay, currency, busy, error, onBack, onSave }: {
  /** Los datos de la fábrica, que se usan mientras la tienda no ponga otros. */
  readonly name: string;
  readonly category: string;
  readonly overlay: StoreCatalogOverlay | null;
  readonly currency: string;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onBack: () => void;
  readonly onSave: (body: StoreCatalogProductRequest) => void;
}): ReactNode {
  const [displayName, setDisplayName] = useState(overlay?.display_name ?? '');
  const [categoryName, setCategoryName] = useState(overlay?.category_name ?? '');
  const [description, setDescription] = useState(overlay?.description ?? '');
  const [price, setPrice] = useState(numberText(overlay?.retail_price));
  const [order, setOrder] = useState(numberText(overlay?.sort_order));
  const [notes, setNotes] = useState(overlay?.notes ?? '');
  const [hidden, setHidden] = useState(overlay?.hidden ?? false);
  const [unavailable, setUnavailable] = useState(overlay?.unavailable ?? false);
  // El precio guardado conserva su moneda aunque el taller haya cambiado la suya.
  const priceCurrency = overlay?.retail_currency ?? currency;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    onSave({
      expected_version: overlay?.version ?? 0,
      display_name: displayName.trim(),
      category_name: categoryName.trim(),
      description: description.trim(),
      notes: notes.trim(),
      sort_order: order === '' ? null : Number(order),
      hidden,
      unavailable,
      retail_price: price === '' ? null : Number(price),
      retail_currency: price === '' ? null : priceCurrency,
    });
  };

  return (
    <form className="catalog-publication-form" onSubmit={submit}>
      <p className="settings-hint">Un campo vacío usa el dato de la fábrica. La fábrica no ve lo que ponés acá.</p>
      <div className="catalog-form__field">
        <label htmlFor="store-product-name">Nombre en tu tienda</label>
        <input id="store-product-name" className="input" maxLength={NAME_MAX} placeholder={name} value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
      </div>
      <div className="catalog-form__field">
        <label htmlFor="store-product-category">Categoría en tu tienda</label>
        <input id="store-product-category" className="input" maxLength={CATEGORY_MAX} placeholder={category} value={categoryName} onChange={(event) => setCategoryName(event.target.value)} />
      </div>
      <div className="catalog-form__field">
        <label htmlFor="store-product-description">Descripción</label>
        <textarea id="store-product-description" className="input" rows={2} maxLength={TEXT_MAX} value={description} onChange={(event) => setDescription(event.target.value)} />
      </div>
      <div className="catalog-publication-form__pair">
        <div className="catalog-form__field">
          <label htmlFor="store-product-price">Precio de referencia ({priceCurrency})</label>
          <input id="store-product-price" className="input" type="number" inputMode="decimal" min={0} step="0.01" value={price} onChange={(event) => setPrice(event.target.value)}
            aria-describedby="store-product-price-hint" />
          <p id="store-product-price-hint" className="settings-hint">Si definiste lo que cobrás, este precio manda sobre el calculado.</p>
        </div>
        <div className="catalog-form__field">
          <label htmlFor="store-product-order">Orden</label>
          <input id="store-product-order" className="input" type="number" inputMode="numeric" min={0} max={ORDER_MAX} step={1} value={order} onChange={(event) => setOrder(event.target.value)}
            aria-describedby="store-product-order-hint" />
          <p id="store-product-order-hint" className="settings-hint">Los números más bajos van primero.</p>
        </div>
      </div>
      <div>
        <label className="catalog-publication-form__option">
          <input type="checkbox" checked={hidden} onChange={(event) => setHidden(event.target.checked)} /> Ocultarlo en tu tienda
        </label>
        <label className="catalog-publication-form__option">
          <input type="checkbox" checked={unavailable} onChange={(event) => setUnavailable(event.target.checked)} /> Mostrarlo como no disponible por ahora
        </label>
      </div>
      <div className="catalog-form__field">
        <label htmlFor="store-product-notes">Notas internas</label>
        <textarea id="store-product-notes" className="input" rows={2} maxLength={TEXT_MAX} value={notes} onChange={(event) => setNotes(event.target.value)} />
      </div>
      {error ? <p role="alert" className="catalog-publications__error">{error}</p> : null}
      <div className="catalog-publication-form__actions">
        <button type="button" className="btn btn--secondary" onClick={onBack} disabled={busy}>Volver a la lista</button>
        <button type="submit" className="btn btn--primary" disabled={busy}>{submitBusyLabel(busy, 'Guardar', 'Guardando…')}</button>
      </div>
    </form>
  );
}
