/**
 * Con qué lista y condiciones compra una tienda (#455). Primero muestra cuánto
 * pagaría por cada mueble; recién ahí se guarda.
 */
import { useState, type FormEvent, type ReactNode } from 'react';
import type { FactoryPriceBookSummary, PartnerPricePreview, PartnerPriceRequest } from '@granete/storage';
import { Modal, formatMoneyDisplay, submitBusyLabel } from '../common';
import { dayOf, numberOf, startOfDay, textOf, tomorrow, type StorePrices } from './factoryPrices';

const TERMS_MAX = 500;

export function PartnerPricesForm({ target, books, canCommit, busy, error, preview, onBack, onClose, onPreview, onSave }: {
  readonly target: StorePrices;
  /** Las listas que se pueden dar hoy. */
  readonly books: readonly FactoryPriceBookSummary[];
  readonly canCommit: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly preview: PartnerPricePreview | null;
  readonly onBack: () => void;
  readonly onClose: () => void;
  readonly onPreview: (body: PartnerPriceRequest) => void;
  readonly onSave: (body: PartnerPriceRequest) => void;
}): ReactNode {
  // Lo último que se decidió, aunque todavía no rija.
  const last = target.next ?? target.current;
  const choices = target.open ? books : [];
  const canWithdraw = canCommit && last !== null && last.price_book_id !== null;
  const [bookId, setBookId] = useState(choices.find((book) => book.id === last?.price_book_id)?.id ?? choices[0]?.id ?? '');
  const [discount, setDiscount] = useState(last && last.discount_percent > 0 ? String(last.discount_percent) : '');
  const [minimum, setMinimum] = useState(textOf(last?.minimum_markup_percent));
  const [terms, setTerms] = useState(last?.payment_terms ?? '');
  const [taxIncluded, setTaxIncluded] = useState(last?.tax_included ?? false);
  const [visible, setVisible] = useState(last?.visible_to_sellers ?? false);
  const [from, setFrom] = useState(target.next ? dayOf(target.next.effective_from) : '');
  const withdrawing = bookId === '';

  const effectiveFrom = startOfDay(from);
  const body: PartnerPriceRequest = {
    relationship_id: target.relationship.id,
    expected_version: target.version,
    ...(withdrawing ? {} : {
      price_book_id: bookId,
      discount_percent: numberOf(discount) ?? 0,
      minimum_markup_percent: numberOf(minimum),
      payment_terms: terms.trim(),
      tax_included: taxIncluded,
      visible_to_sellers: visible,
    }),
    ...(effectiveFrom ? { effective_from: effectiveFrom } : {}),
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (withdrawing) onSave(body);
    else onPreview(body);
  };
  const money = (value: number) => formatMoneyDisplay(value, { currency: preview?.currency });

  return (
    <Modal open onClose={onClose} title={`Precios para ${target.store.name}`} size="lg" dataTestId="partner-prices-dialog">
      {preview ? (
        <div className="catalog-publication-form">
          {preview.products.some((product) => product.below_cost) ? (
            <p role="status" className="catalog-publications__error">Hay muebles por debajo de lo que te cuestan.</p>
          ) : null}
          <div>
            <p className="catalog-publication-form__category">Lo que paga la tienda, con las medidas publicadas</p>
            <ul className="factory-price-examples">
              {preview.products.map((product) => (
                <li key={product.product_id} className="factory-price-example">
                  <span className="factory-price-rule__name">{product.product_name} <span className="settings-hint">{product.product_code}</span></span>
                  <span className="settings-hint">
                    Te cuesta {money(product.cost)}{product.list_price !== product.store_price ? ` · en la lista ${money(product.list_price)}` : ''}
                  </span>
                  <strong>{money(product.store_price)}</strong>
                  {product.raised_to_minimum ? <span className="status-badge status-badge--info">Tu mínimo</span> : null}
                  {product.below_cost ? <span className="status-badge status-badge--warning">Bajo el costo</span> : null}
                </li>
              ))}
            </ul>
          </div>
          <p className="catalog-publication-form__effect">
            La tienda ve el precio, si lleva impuestos y las condiciones de pago. No ve tu costo, el descuento, el mínimo ni el nombre de la lista.
            Las cotizaciones hechas no cambian.
          </p>
          {!canCommit ? <p role="status" className="settings-hint">Guardar estos precios le toca a administración.</p> : null}
          {error ? <p role="alert" className="catalog-publications__error">{error}</p> : null}
          <div className="catalog-publication-form__actions">
            <button type="button" className="btn btn--secondary" onClick={onBack} disabled={busy}>Volver</button>
            {canCommit ? (
              <button type="button" className="btn btn--primary" onClick={() => onSave(body)} disabled={busy}>{submitBusyLabel(busy, 'Guardar precios', 'Guardando…')}</button>
            ) : <button type="button" className="btn btn--primary" onClick={onClose}>Listo</button>}
          </div>
        </div>
      ) : (
        <form className="catalog-publication-form" onSubmit={submit}>
          {!target.open ? (
            <p role="status" className="catalog-publication-form__effect">
              El vínculo con esta tienda no está activo o no incluye vender con tu catálogo. Sólo podés quitarle los precios.
            </p>
          ) : null}
          <div className="catalog-form__field">
            <label htmlFor="partner-price-book">Lista de precios</label>
            <select id="partner-price-book" className="input" value={bookId} onChange={(event) => setBookId(event.target.value)}>
              {choices.map((book) => <option key={book.id} value={book.id}>Lista {book.version}: {book.name}</option>)}
              {canWithdraw ? <option value="">Quitar los precios</option> : null}
            </select>
          </div>
          {withdrawing ? (
            <p className="catalog-publication-form__effect">La tienda deja de ver precios de compra y sus cotizaciones nuevas quedan sin ellos. Las hechas no cambian.</p>
          ) : (
            <>
              <div className="catalog-publication-form__pair">
                <div className="catalog-form__field">
                  <label htmlFor="partner-price-discount">Descuento sobre la lista (%)</label>
                  <input id="partner-price-discount" className="input" type="number" inputMode="decimal" min={0} max={99.99} step={0.01} placeholder="0" value={discount}
                    onChange={(event) => setDiscount(event.target.value)} />
                </div>
                <div className="catalog-form__field">
                  <label htmlFor="partner-price-minimum">Ganancia mínima sobre el costo (%)</label>
                  <input id="partner-price-minimum" className="input" type="number" inputMode="decimal" min={0} max={1000} step={0.01} value={minimum}
                    onChange={(event) => setMinimum(event.target.value)} aria-describedby="partner-price-minimum-hint" />
                  <p id="partner-price-minimum-hint" className="settings-hint">Si el descuento baja de ahí, manda este mínimo. Vacío: sin mínimo.</p>
                </div>
              </div>
              <div className="catalog-form__field">
                <label htmlFor="partner-price-terms">Condiciones de pago (opcional)</label>
                <textarea id="partner-price-terms" className="input" rows={2} maxLength={TERMS_MAX} value={terms} onChange={(event) => setTerms(event.target.value)}
                  aria-describedby="partner-price-terms-hint" />
                <p id="partner-price-terms-hint" className="settings-hint">La tienda las lee tal cual.</p>
              </div>
              <div>
                <label className="catalog-publication-form__option">
                  <input type="checkbox" checked={taxIncluded} onChange={(event) => setTaxIncluded(event.target.checked)} /> Los precios ya llevan impuestos
                </label>
                <label className="catalog-publication-form__option">
                  <input type="checkbox" checked={visible} onChange={(event) => setVisible(event.target.checked)} /> Los vendedores de la tienda también los ven
                </label>
              </div>
            </>
          )}
          <div className="catalog-form__field">
            <label htmlFor="partner-price-from">Rige desde (opcional)</label>
            <input id="partner-price-from" className="input" type="date" min={tomorrow()} value={from} onChange={(event) => setFrom(event.target.value)}
              aria-describedby="partner-price-from-hint" />
            <p id="partner-price-from-hint" className="settings-hint">Vacío: desde ahora.</p>
          </div>
          {error ? <p role="alert" className="catalog-publications__error">{error}</p> : null}
          <div className="catalog-publication-form__actions">
            <button type="button" className="btn btn--secondary" onClick={onClose} disabled={busy}>Cancelar</button>
            {withdrawing ? (
              <button type="submit" className="btn btn--danger" disabled={busy || !canWithdraw}>{submitBusyLabel(busy, 'Quitar precios', 'Quitando…')}</button>
            ) : (
              <button type="submit" className="btn btn--primary" disabled={busy}>{submitBusyLabel(busy, 'Ver cuánto paga', 'Calculando…')}</button>
            )}
          </div>
        </form>
      )}
    </Modal>
  );
}
