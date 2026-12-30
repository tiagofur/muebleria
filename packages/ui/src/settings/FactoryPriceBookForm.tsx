/**
 * Una lista de precios de la fábrica (#455): se escribe sobre una versión
 * publicada del catálogo, se revisa con los costos de hoy y se activa.
 */
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import type {
  CatalogPublication,
  CatalogPublicationProduct,
  FactoryPriceBook,
  FactoryPriceBookDraftRequest,
  FactoryPriceBookReview,
  FactoryPriceLine,
} from '@granete/storage';
import { EmptyState, InlineLoading, Modal, SearchInput, formatMoneyDisplay, submitBusyLabel } from '../common';
import { dayOf, endOfDay, numberOf, priceIssueLabel, startOfDay, textOf } from './factoryPrices';

const NAME_MAX = 100;
const NOTES_MAX = 1000;
const FACTOR_MAX = 100;
const PRICE_MAX = 1e12;

type RuleMode = 'general' | 'factor' | 'price';
type Rule = { readonly mode: RuleMode; readonly value: string };
const GENERAL: Rule = { mode: 'general', value: '' };

export function FactoryPriceBookForm({ draft, base, publications, currency, loadProducts, busy, error, onClose, onSave }: {
  /** El borrador que se sigue, o null para una lista nueva. */
  readonly draft: FactoryPriceBook | null;
  /** De dónde arranca una lista nueva: la última que se activó. */
  readonly base: FactoryPriceBook | null;
  /** Las versiones en oferta, la más nueva primero. */
  readonly publications: readonly CatalogPublication[];
  readonly currency: string;
  readonly loadProducts: (publicationId: string, signal: AbortSignal) => Promise<readonly CatalogPublicationProduct[]>;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onSave: (body: FactoryPriceBookDraftRequest) => void;
}): ReactNode {
  const source = draft ?? base;
  // Un importe escrito en otra moneda no se reinterpreta: hay que ponerlo de nuevo.
  const dropped = source !== null && source.summary.currency !== currency && source.lines.some((line) => line.price !== undefined);
  const offered = draft !== null && publications.some((item) => item.id === draft.summary.publication_id);
  const [publicationId, setPublicationId] = useState(offered ? draft.summary.publication_id : publications[0]!.id);
  const [name, setName] = useState(draft?.summary.name ?? '');
  const [notes, setNotes] = useState(draft?.summary.notes ?? '');
  const [factor, setFactor] = useState(textOf(source?.summary.factor));
  const [from, setFrom] = useState(dayOf(draft?.summary.effective_from ?? null));
  const [to, setTo] = useState(dayOf(draft?.summary.effective_to ?? null));
  const [search, setSearch] = useState('');
  const [rules, setRules] = useState<Readonly<Record<string, Rule>>>(() => Object.fromEntries((source?.lines ?? [])
    .filter((line) => line.factor !== undefined || !dropped)
    .map((line): [string, Rule] => [line.product_id, line.factor !== undefined ? { mode: 'factor', value: String(line.factor) } : { mode: 'price', value: textOf(line.price) }])));
  const [products, setProducts] = useState<readonly CatalogPublicationProduct[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setProducts(null);
    setLoadError(false);
    loadProducts(publicationId, controller.signal).then(
      (items) => { if (!controller.signal.aborted) setProducts(items); },
      () => { if (!controller.signal.aborted) setLoadError(true); },
    );
    return () => controller.abort();
  }, [attempt, loadProducts, publicationId]);

  const visible = useMemo(() => {
    const wanted = search.trim().toLocaleLowerCase('es');
    return (products ?? []).filter((product) => !wanted || `${product.code} ${product.name}`.toLocaleLowerCase('es').includes(wanted));
  }, [products, search]);
  const setRule = (productId: string, rule: Rule) => setRules((current) => ({ ...current, [productId]: rule }));

  // Los que tienen modo propio y ningún número todavía frenan el guardado.
  const lines: FactoryPriceLine[] = [];
  let unfinished = 0;
  for (const product of products ?? []) {
    const rule = rules[product.product_id] ?? GENERAL;
    if (rule.mode === 'general') continue;
    const value = numberOf(rule.value);
    if (value === null || value <= 0) unfinished += 1;
    else lines.push(rule.mode === 'factor' ? { product_id: product.product_id, factor: value } : { product_id: product.product_id, price: value });
  }
  const known = new Set((products ?? []).map((product) => product.product_id));
  const gone = products === null ? 0 : Object.entries(rules).filter(([id, rule]) => rule.mode !== 'general' && !known.has(id)).length;
  const datesCrossed = from !== '' && to !== '' && to < from;
  const ready = !busy && products !== null && name.trim() !== '' && unfinished === 0 && !datesCrossed;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    const general = numberOf(factor);
    const effectiveFrom = startOfDay(from);
    const effectiveTo = endOfDay(to);
    onSave({
      publication_id: publicationId,
      name: name.trim(),
      notes: notes.trim(),
      currency,
      ...(general === null ? {} : { factor: general }),
      lines,
      ...(effectiveFrom ? { effective_from: effectiveFrom } : {}),
      ...(effectiveTo ? { effective_to: effectiveTo } : {}),
    });
  };

  return (
    <Modal open onClose={onClose} title="Lista de precios para tus tiendas" size="lg" dataTestId="factory-price-form">
      <form className="catalog-publication-form" onSubmit={submit}>
        {dropped ? (
          <p role="status" className="catalog-publication-form__effect">
            Los precios fijos estaban en {source.summary.currency} y tu taller usa {currency}. Escribilos de nuevo.
          </p>
        ) : null}
        <div className="catalog-publication-form__pair">
          <div className="catalog-form__field">
            <label htmlFor="price-book-name">Nombre de la lista</label>
            <input id="price-book-name" className="input" required maxLength={NAME_MAX} value={name} onChange={(event) => setName(event.target.value)}
              aria-describedby="price-book-name-hint" />
            <p id="price-book-name-hint" className="settings-hint">Tus tiendas no lo ven.</p>
          </div>
          <div className="catalog-form__field">
            <label htmlFor="price-book-publication">Versión del catálogo</label>
            <select id="price-book-publication" className="input" value={publicationId} onChange={(event) => setPublicationId(event.target.value)}>
              {publications.map((item) => <option key={item.id} value={item.id}>Versión {item.version}</option>)}
            </select>
          </div>
        </div>
        <div className="catalog-form__field">
          <label htmlFor="price-book-factor">Factor general sobre el costo</label>
          <input id="price-book-factor" className="input" type="number" inputMode="decimal" min={0.0001} max={FACTOR_MAX} step={0.0001} value={factor}
            onChange={(event) => setFactor(event.target.value)} aria-describedby="price-book-factor-hint" />
          <p id="price-book-factor-hint" className="settings-hint">
            Con 1.3 cobrás el material con 30 % más. La mano de obra del mueble se suma tal cual. Vale para los muebles sin precio propio.
          </p>
        </div>
        <div>
          <p className="catalog-publication-form__category">Precio por mueble ({currency})</p>
          {gone > 0 ? (
            <p role="status" className="settings-hint">
              {gone === 1 ? 'Un mueble con precio no está en esta versión y sale al guardar.' : `${gone} muebles con precio no están en esta versión y salen al guardar.`}
            </p>
          ) : null}
          {loadError ? (
            <EmptyState title="No se pudieron cargar los muebles" description="Revisá tu conexión y volvé a intentar." actionLabel="Reintentar"
              onAction={() => setAttempt((value) => value + 1)} />
          ) : products === null ? <InlineLoading label="Cargando muebles…" /> : (
            <>
              <SearchInput value={search} onChange={setSearch} placeholder="Buscar por nombre o código" />
              <ul className="factory-price-rules">
                {visible.map((product) => {
                  const rule = rules[product.product_id] ?? GENERAL;
                  return (
                    <li key={product.product_id} className="factory-price-rule">
                      <span className="factory-price-rule__name">{product.name} <span className="settings-hint">{product.code}</span></span>
                      <select className="catalog-publication__select" aria-label={`Cómo se cobra ${product.name}`} value={rule.mode}
                        onChange={(event) => setRule(product.product_id, { mode: event.target.value as RuleMode, value: '' })}>
                        <option value="general">Factor general</option>
                        <option value="factor">Factor propio</option>
                        <option value="price">Precio fijo</option>
                      </select>
                      {rule.mode === 'general' ? null : (
                        <input className="catalog-publication__select factory-price-rule__value" type="number" inputMode="decimal" required
                          min={rule.mode === 'factor' ? 0.0001 : 0.01} max={rule.mode === 'factor' ? FACTOR_MAX : PRICE_MAX} step={rule.mode === 'factor' ? 0.0001 : 0.01}
                          aria-label={rule.mode === 'factor' ? `Factor de ${product.name}` : `Precio de ${product.name}`} value={rule.value}
                          onChange={(event) => setRule(product.product_id, { mode: rule.mode, value: event.target.value })} />
                      )}
                    </li>
                  );
                })}
              </ul>
              {visible.length === 0 ? <p className="settings-hint">Ningún mueble coincide con la búsqueda.</p> : null}
              <p className="settings-hint">Un precio fijo vale sólo para las medidas publicadas.</p>
            </>
          )}
        </div>
        <div className="catalog-publication-form__pair">
          <div className="catalog-form__field">
            <label htmlFor="price-book-from">Vale desde (opcional)</label>
            <input id="price-book-from" className="input" type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
          </div>
          <div className="catalog-form__field">
            <label htmlFor="price-book-to">Último día (opcional)</label>
            <input id="price-book-to" className="input" type="date" min={from || undefined} value={to} onChange={(event) => setTo(event.target.value)} />
          </div>
        </div>
        <div className="catalog-form__field">
          <label htmlFor="price-book-notes">Notas (opcional)</label>
          <textarea id="price-book-notes" className="input" rows={2} maxLength={NOTES_MAX} value={notes} onChange={(event) => setNotes(event.target.value)} />
        </div>
        {error ? <p role="alert" className="catalog-publications__error">{error}</p> : null}
        <div className="catalog-publication-form__actions">
          {unfinished > 0 ? (
            <span className="catalog-publication-form__count" role="status">
              {unfinished === 1 ? 'Falta el número de 1 mueble.' : `Faltan los números de ${unfinished} muebles.`}
            </span>
          ) : null}
          {datesCrossed ? <span className="catalog-publication-form__count" role="status">El último día es anterior al primero.</span> : null}
          <button type="button" className="btn btn--secondary" onClick={onClose} disabled={busy}>Cancelar</button>
          <button type="submit" className="btn btn--primary" disabled={!ready}>{submitBusyLabel(busy, 'Guardar y revisar', 'Revisando…')}</button>
        </div>
      </form>
    </Modal>
  );
}

export function FactoryPriceReview({ review, canCommit, busy, error, onClose, onEdit, onActivate }: {
  readonly review: FactoryPriceBookReview;
  readonly canCommit: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onEdit: () => void;
  readonly onActivate: () => void;
}): ReactNode {
  const ready = review.issues.length === 0;
  const money = (value: number) => formatMoneyDisplay(value, { currency: review.currency });
  const losing = review.products.filter((product) => product.below_cost).length;
  return (
    <Modal open onClose={onClose} title="Revisar la lista de precios" size="lg" dataTestId="factory-price-review">
      <div className="catalog-publication-form">
        {!ready ? (
          <div>
            <p className="catalog-publication-form__category">Falta resolver</p>
            <ul className="catalog-publication-form__changes">
              {review.issues.map((issue, index) => <li key={`${issue.code}:${issue.product_id}:${index}`}>{priceIssueLabel(issue)}</li>)}
            </ul>
          </div>
        ) : null}
        {losing > 0 ? (
          <p role="status" className="catalog-publications__error">
            {losing === 1 ? 'Un mueble queda por debajo de lo que te cuesta.' : `${losing} muebles quedan por debajo de lo que te cuestan.`}
          </p>
        ) : null}
        {review.products.length > 0 ? (
          <div>
            <p className="catalog-publication-form__category">Con las medidas publicadas y la primera opción de cada elección</p>
            <ul className="factory-price-examples">
              {review.products.map((product) => (
                <li key={product.product_id} className="factory-price-example">
                  <span className="factory-price-rule__name">{product.product_name} <span className="settings-hint">{product.product_code}</span></span>
                  <span className="settings-hint">Te cuesta {money(product.cost)}</span>
                  <strong>{money(product.price)}</strong>
                  {product.below_cost ? <span className="status-badge status-badge--warning">Bajo el costo</span> : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <p className="catalog-publication-form__effect">
          Al activarla quedan fijos sus precios y los costos de hoy. Ninguna tienda la usa hasta que se la asignes, y nunca ve tus costos.
        </p>
        {!canCommit && ready ? <p role="status" className="settings-hint">El borrador quedó guardado. Activarlo le toca a administración.</p> : null}
        {error ? <p role="alert" className="catalog-publications__error">{error}</p> : null}
        <div className="catalog-publication-form__actions">
          <button type="button" className="btn btn--secondary" onClick={onEdit} disabled={busy}>Volver a la lista</button>
          {canCommit ? (
            <button type="button" className="btn btn--primary" onClick={onActivate} disabled={busy || !ready}>
              {submitBusyLabel(busy, 'Activar lista', 'Activando…')}
            </button>
          ) : <button type="button" className="btn btn--primary" onClick={onClose}>Listo</button>}
        </div>
      </div>
    </Modal>
  );
}
