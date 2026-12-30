/**
 * Cómo pasa una tienda de lo que paga a lo que cobra (#455): aumento, redondeo,
 * impuestos, promociones y descuentos que da cada puesto. Antes de guardar se
 * ve el precio y la ganancia de cada mueble. La fábrica no ve nada de esto.
 */
import { useState, type FormEvent, type ReactNode } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { StorePrice, StoreRetailExample, StoreRetailPolicy, StoreRetailPolicyRequest, StoreRetailPreview } from '@granete/storage';
import { Modal, SearchInput, formatMoneyDisplay, submitBusyLabel } from '../common';
import { dayOf, endOfDay, numberOf, startOfDay, tomorrow } from './factoryPrices';

const MARKUP_MAX = 1000;
const PROMOTIONS_MAX = 50;
const NAME_MAX = 100;
const ROUNDINGS = [0.01, 1, 5, 10, 50, 100] as const;
type Rounding = (typeof ROUNDINGS)[number];

type PromotionDraft = {
  readonly key: number;
  readonly name: string;
  readonly discount: string;
  readonly from: string;
  readonly to: string;
  readonly some: boolean;
  readonly productIds: readonly string[];
};

const percent = (value: number | undefined) => (value ? String(value) : '');

/** Las mismas condiciones, para calcular con ellas o partir de ellas. */
export const requestOf = (relationshipId: string, version: number, policy: StoreRetailPolicy): StoreRetailPolicyRequest => ({
  relationship_id: relationshipId,
  expected_version: version,
  currency: policy.currency,
  markup_percent: policy.markup_percent,
  products: policy.products,
  promotions: policy.promotions,
  rounding: policy.rounding,
  tax_percent: policy.tax_percent,
  tax_included: policy.tax_included,
  seller_discount_percent: policy.seller_discount_percent,
  manager_discount_percent: policy.manager_discount_percent,
});

export function StoreRetailForm({ relationshipId, factoryName, version, policy, scheduledFrom, products, currency, canCommit, busy, error, preview, onBack, onClose, onPreview, onSave }: {
  readonly relationshipId: string;
  readonly factoryName: string;
  readonly version: number;
  /** Lo último que decidió la tienda, o null si nunca definió precios. */
  readonly policy: StoreRetailPolicy | null;
  /** Cuándo empieza lo último decidido, si todavía no rige. */
  readonly scheduledFrom: string | null;
  /** Los muebles que tienen precio de compra. */
  readonly products: readonly StorePrice[];
  readonly currency: string;
  readonly canCommit: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly preview: StoreRetailPreview | null;
  readonly onBack: () => void;
  readonly onClose: () => void;
  readonly onPreview: (body: StoreRetailPolicyRequest) => void;
  readonly onSave: (body: StoreRetailPolicyRequest) => void;
}): ReactNode {
  const [markup, setMarkup] = useState(policy ? String(policy.markup_percent) : '');
  const [rounding, setRounding] = useState<Rounding>(policy?.rounding ?? 1);
  const [tax, setTax] = useState(percent(policy?.tax_percent));
  const [taxIncluded, setTaxIncluded] = useState(policy?.tax_included ?? false);
  const [seller, setSeller] = useState(percent(policy?.seller_discount_percent));
  const [manager, setManager] = useState(percent(policy?.manager_discount_percent));
  const [from, setFrom] = useState(dayOf(scheduledFrom));
  const [search, setSearch] = useState('');
  const [own, setOwn] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries((policy?.products ?? []).map((item) => [item.product_id, String(item.markup_percent)])));
  const [promotions, setPromotions] = useState<readonly PromotionDraft[]>(() => (policy?.promotions ?? []).map((item, index) => ({
    key: index, name: item.name, discount: String(item.discount_percent), from: dayOf(item.starts_at), to: dayOf(item.ends_at),
    some: item.product_ids.length > 0, productIds: item.product_ids,
  })));

  const wanted = search.trim().toLocaleLowerCase('es');
  const visible = products.filter((product) => !wanted || `${product.product_code} ${product.product_name}`.toLocaleLowerCase('es').includes(wanted));
  const change = (key: number, next: Partial<PromotionDraft>) =>
    setPromotions((list) => list.map((item) => (item.key === key ? { ...item, ...next } : item)));

  const limitsCrossed = (numberOf(seller) ?? 0) > (numberOf(manager) ?? 0);
  const datesCrossed = promotions.some((item) => item.from !== '' && item.to !== '' && item.to < item.from);
  // Sin muebles el servidor entiende «todos»: no puede salir de un olvido.
  const nobodyChosen = promotions.some((item) => item.some && item.productIds.length === 0);
  const problem = limitsCrossed ? 'El descuento de ventas no puede pasar el de gerencia.'
    : datesCrossed ? 'Una promoción termina antes de empezar.'
      : nobodyChosen ? 'Elegí los muebles de la promoción.' : null;

  const effectiveFrom = startOfDay(from);
  const body: StoreRetailPolicyRequest = {
    relationship_id: relationshipId,
    expected_version: version,
    currency,
    markup_percent: numberOf(markup) ?? 0,
    products: Object.entries(own).flatMap(([id, text]) => {
      const value = numberOf(text);
      return value === null ? [] : [{ product_id: id, markup_percent: value }];
    }),
    promotions: promotions.map((item) => ({
      name: item.name.trim(),
      discount_percent: numberOf(item.discount) ?? 0,
      starts_at: startOfDay(item.from) ?? '',
      ends_at: endOfDay(item.to) ?? '',
      product_ids: item.some ? item.productIds : [],
    })),
    rounding,
    tax_percent: numberOf(tax) ?? 0,
    tax_included: taxIncluded,
    seller_discount_percent: numberOf(seller) ?? 0,
    manager_discount_percent: numberOf(manager) ?? 0,
    ...(effectiveFrom ? { effective_from: effectiveFrom } : {}),
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!busy && problem === null && numberOf(markup) !== null) onPreview(body);
  };

  return (
    <Modal open onClose={onClose} title="Tus precios al público" size="lg" dataTestId="store-retail-dialog">
      {preview ? (
        <div className="catalog-publication-form">
          <RetailPrices preview={preview} taxIncluded={taxIncluded} />
          <p className="catalog-publication-form__effect">
            Valen para las cotizaciones nuevas; las hechas no cambian. {factoryName} no ve tus precios ni tu ganancia.
          </p>
          <p className="settings-hint">Se usan al crear la cotización. El total de la obra mientras la armás todavía sale de tu propio catálogo.</p>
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
          <div className="catalog-publication-form__pair">
            <div className="catalog-form__field">
              <label htmlFor="store-retail-markup">Aumento sobre lo que pagás (%)</label>
              <input id="store-retail-markup" className="input" type="number" inputMode="decimal" required min={0} max={MARKUP_MAX} step={0.01} value={markup}
                onChange={(event) => setMarkup(event.target.value)} aria-describedby="store-retail-markup-hint" />
              <p id="store-retail-markup-hint" className="settings-hint">Con 40, lo que pagás $1,000 lo cobrás $1,400.</p>
            </div>
            <div className="catalog-form__field">
              <label htmlFor="store-retail-rounding">Redondear hacia arriba</label>
              <select id="store-retail-rounding" className="input" value={rounding} onChange={(event) => setRounding(Number(event.target.value) as Rounding)}>
                {ROUNDINGS.map((value) => <option key={value} value={value}>{value === 0.01 ? 'Sin redondear' : `A ${formatMoneyDisplay(value, { currency })}`}</option>)}
              </select>
            </div>
          </div>
          <div className="catalog-publication-form__pair">
            <div className="catalog-form__field">
              <label htmlFor="store-retail-tax">Impuesto (%)</label>
              <input id="store-retail-tax" className="input" type="number" inputMode="decimal" min={0} max={100} step={0.01} placeholder="0" value={tax}
                onChange={(event) => setTax(event.target.value)} />
              <label className="catalog-publication-form__option">
                <input type="checkbox" checked={taxIncluded} onChange={(event) => setTaxIncluded(event.target.checked)} /> Tus precios ya lo llevan
              </label>
            </div>
          </div>
          <div className="catalog-publication-form__pair">
            <div className="catalog-form__field">
              <label htmlFor="store-retail-seller">Descuento que da ventas (%)</label>
              <input id="store-retail-seller" className="input" type="number" inputMode="decimal" min={0} max={99.99} step={0.01} placeholder="0" value={seller}
                onChange={(event) => setSeller(event.target.value)} aria-describedby="store-retail-limit-hint" />
            </div>
            <div className="catalog-form__field">
              <label htmlFor="store-retail-manager">Descuento que da gerencia (%)</label>
              <input id="store-retail-manager" className="input" type="number" inputMode="decimal" min={0} max={99.99} step={0.01} placeholder="0" value={manager}
                onChange={(event) => setManager(event.target.value)} aria-describedby="store-retail-limit-hint" />
            </div>
          </div>
          <p id="store-retail-limit-hint" className="settings-hint">Es lo que cada puesto puede dar sin pedir permiso. Administración no tiene límite.</p>

          {products.length > 0 ? (
            <div>
              <p className="catalog-publication-form__category">Aumento propio de un mueble (%)</p>
              <SearchInput value={search} onChange={setSearch} placeholder="Buscar por nombre o código" />
              <ul className="factory-price-rules">
                {visible.map((product) => (
                  <li key={product.product_id} className="factory-price-rule">
                    <span className="factory-price-rule__name">{product.product_name} <span className="settings-hint">{product.product_code}</span></span>
                    <input className="catalog-publication__select factory-price-rule__value" type="number" inputMode="decimal" min={0} max={MARKUP_MAX} step={0.01}
                      placeholder={markup === '' ? 'General' : `General: ${markup}`} aria-label={`Aumento de ${product.product_name}`} value={own[product.product_id] ?? ''}
                      onChange={(event) => setOwn((current) => ({ ...current, [product.product_id]: event.target.value }))} />
                  </li>
                ))}
              </ul>
              {visible.length === 0 ? <p className="settings-hint">Ningún mueble coincide con la búsqueda.</p> : null}
              <p className="settings-hint">El precio de referencia que le pusiste a un mueble en «Ver muebles» manda sobre este cálculo.</p>
            </div>
          ) : null}

          <div className="store-promotions">
            <p className="catalog-publication-form__category">Promociones</p>
            {promotions.map((item, index) => (
              <fieldset key={item.key} className="store-promotion" aria-label={`Promoción ${index + 1}`}>
                <div className="catalog-publication-form__pair">
                  <div className="catalog-form__field">
                    <label htmlFor={`promotion-name-${item.key}`}>Nombre</label>
                    <input id={`promotion-name-${item.key}`} className="input" required maxLength={NAME_MAX} value={item.name} onChange={(event) => change(item.key, { name: event.target.value })} />
                  </div>
                  <div className="catalog-form__field">
                    <label htmlFor={`promotion-discount-${item.key}`}>Rebaja (%)</label>
                    <input id={`promotion-discount-${item.key}`} className="input" type="number" inputMode="decimal" required min={0.01} max={99.99} step={0.01} value={item.discount}
                      onChange={(event) => change(item.key, { discount: event.target.value })} />
                  </div>
                  <div className="catalog-form__field">
                    <label htmlFor={`promotion-from-${item.key}`}>Primer día</label>
                    <input id={`promotion-from-${item.key}`} className="input" type="date" required value={item.from} onChange={(event) => change(item.key, { from: event.target.value })} />
                  </div>
                  <div className="catalog-form__field">
                    <label htmlFor={`promotion-to-${item.key}`}>Último día</label>
                    <input id={`promotion-to-${item.key}`} className="input" type="date" required min={item.from || undefined} value={item.to} onChange={(event) => change(item.key, { to: event.target.value })} />
                  </div>
                </div>
                {products.length > 0 || item.some ? (
                  <label className="catalog-publication-form__option">
                    <input type="checkbox" checked={item.some} onChange={(event) => change(item.key, { some: event.target.checked })} /> Sólo para algunos muebles
                  </label>
                ) : null}
                {item.some ? (
                  <div className="store-promotion__products" role="group" aria-label="Muebles de la promoción">
                    {products.map((product) => (
                      <label key={product.product_id} className="catalog-publication-form__option">
                        <input type="checkbox" checked={item.productIds.includes(product.product_id)}
                          onChange={(event) => change(item.key, { productIds: event.target.checked
                            ? [...item.productIds, product.product_id] : item.productIds.filter((id) => id !== product.product_id) })} />
                        <span>{product.product_name} <span className="settings-hint">{product.product_code}</span></span>
                      </label>
                    ))}
                  </div>
                ) : null}
                <div>
                  <button type="button" className="btn btn--secondary btn--small" onClick={() => setPromotions((list) => list.filter((other) => other.key !== item.key))}
                    aria-label={`Quitar la promoción ${item.name || index + 1}`}>
                    <Trash2 size={14} aria-hidden /> Quitar
                  </button>
                </div>
              </fieldset>
            ))}
            {promotions.length < PROMOTIONS_MAX ? (
              <div>
                <button type="button" className="btn btn--secondary btn--small" onClick={() => setPromotions((list) => [...list,
                  { key: Math.max(-1, ...list.map((item) => item.key)) + 1, name: '', discount: '', from: '', to: '', some: false, productIds: [] }])}>
                  <Plus size={14} aria-hidden /> Agregar promoción
                </button>
              </div>
            ) : null}
            {promotions.length > 1 ? <p className="settings-hint">No se suman: vale la mejor para el cliente.</p> : null}
          </div>

          <div className="catalog-form__field">
            <label htmlFor="store-retail-from">Rigen desde (opcional)</label>
            <input id="store-retail-from" className="input" type="date" min={tomorrow()} value={from} onChange={(event) => setFrom(event.target.value)} aria-describedby="store-retail-from-hint" />
            <p id="store-retail-from-hint" className="settings-hint">Vacío: desde ahora.</p>
          </div>
          {error ? <p role="alert" className="catalog-publications__error">{error}</p> : null}
          <div className="catalog-publication-form__actions">
            {problem ? <span className="catalog-publication-form__count" role="status">{problem}</span> : null}
            <button type="button" className="btn btn--secondary" onClick={onClose} disabled={busy}>Cancelar</button>
            <button type="submit" className="btn btn--primary" disabled={busy || problem !== null}>{submitBusyLabel(busy, 'Calcular precios', 'Calculando…')}</button>
          </div>
        </form>
      )}
    </Modal>
  );
}

const missingLabel = (product: StoreRetailExample) =>
  product.missing === 'other_currency' ? 'Su precio está en otra moneda' : 'La fábrica no le puso precio';

export function RetailPrices({ preview, taxIncluded }: { readonly preview: StoreRetailPreview; readonly taxIncluded: boolean }): ReactNode {
  const money = (value: number) => formatMoneyDisplay(value, { currency: preview.currency });
  const losing = preview.products.filter((product) => product.gain !== null && product.gain < 0).length;
  if (preview.products.length === 0) return <p className="settings-hint">La versión del catálogo que usás no tiene muebles.</p>;
  return (
    <>
      {losing > 0 ? (
        <p role="status" className="catalog-publications__error">
          {losing === 1 ? 'Un mueble se vende por menos de lo que pagás.' : `${losing} muebles se venden por menos de lo que pagás.`}
        </p>
      ) : null}
      <div>
        <p className="catalog-publication-form__category">Con las medidas publicadas, {taxIncluded ? 'con impuesto' : 'sin impuesto'}</p>
        <ul className="factory-price-examples">
          {preview.products.map((product) => (
            <li key={product.product_id} className="factory-price-example">
              <span className="factory-price-rule__name">
                {product.product_name} <span className="settings-hint">{product.product_code}{product.hidden ? ' · oculto' : ''}</span>
              </span>
              {product.price === null ? <span className="status-badge status-badge--warning">{missingLabel(product)}</span> : (
                <>
                  <span className="settings-hint">
                    {[product.purchase_price === null ? 'Sin precio de compra' : `Pagás ${money(product.purchase_price)}`,
                      product.gain === null ? null : `ganás ${money(product.gain)}`].filter(Boolean).join(' · ')}
                  </span>
                  {product.promotion !== null && product.list_price !== null ? <s className="settings-hint">{money(product.list_price)}</s> : null}
                  <strong>{money(product.price)}</strong>
                  {product.fixed ? <span className="status-badge status-badge--info">Precio tuyo</span> : null}
                  {product.promotion !== null ? <span className="status-badge status-badge--success">{product.promotion}</span> : null}
                </>
              )}
            </li>
          ))}
        </ul>
        <p className="settings-hint">La ganancia es lo que cobrás menos lo que pagás, las dos sin impuesto.</p>
      </div>
    </>
  );
}
