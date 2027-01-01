/**
 * FactoryPricesSection — Ajustes › Red de Ventas: cuánto cobra la fábrica a sus
 * tiendas (#455).
 *
 * Gerencia de ventas y administración arman una lista sobre una versión del
 * catálogo publicado; administración la activa, la retira y decide con qué
 * condiciones compra cada tienda. El servidor calcula todos los importes.
 */
import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Plus, Tags } from 'lucide-react';
import {
  GraneteApiClient,
  GraneteApiError,
  type CatalogPublication,
  type FactoryPriceBook,
  type FactoryPriceBookDraftRequest,
  type FactoryPriceBookReview,
  type FactoryPriceBookSummary,
  type PartnerPricePolicy,
  type PartnerPricePreview,
  type PartnerPriceRequest,
  type StoreCostsReview,
  type StoreRecipesReview,
} from '@granete/storage';
import { EmptyState, InlineLoading, Modal, submitBusyLabel } from '../common';
import { dateLabel, errorMessage } from './catalogChanges';
import { FactoryPriceBookForm, FactoryPriceReview } from './FactoryPriceBookForm';
import { PartnerPricesForm } from './PartnerPricesForm';
import { StoreCostsDialog } from './StoreCostsDialog';
import { StoreRecipesDialog } from './StoreRecipesDialog';
import { allPages, policyLabel, priceBookInForce, storesWithPrices, validityLabel, type StorePrices } from './factoryPrices';
import './catalogPublications.css';
import './factoryPrices.css';

export type FactoryPricesConfig = {
  readonly baseUrl: string;
  readonly organizationId: string;
  readonly token: string;
  /** La moneda del taller, en la que están sus costos. */
  readonly currency: string;
  /** Sólo administración activa, retira y decide los precios de una tienda. */
  readonly canCommit: boolean;
  /** Algo que puede acercar a una tienda a su primera cotización (#459). */
  readonly onChanged?: () => void;
};

const REASON_MAX = 500;

type DialogState =
  | { readonly kind: 'edit'; readonly draft: FactoryPriceBook | null; readonly base: FactoryPriceBook | null; readonly publications: readonly CatalogPublication[] }
  | { readonly kind: 'review'; readonly draft: FactoryPriceBook; readonly review: FactoryPriceBookReview }
  | { readonly kind: 'retire'; readonly book: FactoryPriceBookSummary }
  | { readonly kind: 'store'; readonly target: StorePrices; readonly preview: PartnerPricePreview | null }
  | { readonly kind: 'costs'; readonly target: StorePrices; readonly review: StoreCostsReview }
  | { readonly kind: 'recipes'; readonly target: StorePrices; readonly review: StoreRecipesReview };

export function FactoryPricesSection({ baseUrl, organizationId, token, currency, canCommit, onChanged }: FactoryPricesConfig): ReactNode {
  const api = useMemo(() => new GraneteApiClient(baseUrl), [baseUrl]);
  const [books, setBooks] = useState<readonly FactoryPriceBookSummary[] | null>(null);
  const [stores, setStores] = useState<readonly StorePrices[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoadError(false);
    try {
      const [priceBooks, relationships, policies] = await Promise.all([
        allPages((cursor) => api.listFactoryPriceBooksPage(token, cursor, signal)),
        allPages((cursor) => api.listOrganizationRelationshipsPage(token, cursor, signal)),
        allPages((cursor) => api.listPartnerPricesPage(token, cursor, signal)),
      ]);
      if (signal?.aborted) return;
      setBooks(priceBooks);
      setStores(storesWithPrices(organizationId, relationships, policies));
    } catch {
      if (!signal?.aborted) setLoadError(true);
    }
  }, [api, organizationId, token]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const loadProducts = useCallback(
    (publicationId: string, signal: AbortSignal) => allPages((cursor) => api.listCatalogPublicationProductsPage(token, publicationId, cursor, signal)),
    [api, token],
  );

  const draft = books?.find((book) => book.status === 'draft') ?? null;
  const versions = (books ?? []).filter((book) => book.status !== 'draft').sort((a, b) => (b.version ?? 0) - (a.version ?? 0));
  const usable = versions.filter(priceBookInForce);
  const bookOf = (policy: PartnerPricePolicy) => versions.find((book) => book.id === policy.price_book_id) ?? null;
  const storesOf = (book: FactoryPriceBookSummary) =>
    stores.filter((item) => item.current?.price_book_id === book.id || item.next?.price_book_id === book.id).map((item) => item.store.name);

  const close = () => {
    if (busy) return;
    setDialog(null);
    setError(null);
  };
  const open = (next: DialogState) => {
    setError(null);
    setNotice(null);
    setDialog(next);
  };

  const run = async (command: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await command();
    } catch (cause) {
      setError(errorMessage(cause));
      // Otra persona se adelantó: lo que se ve ya no es lo vigente.
      if (cause instanceof GraneteApiError && cause.status === 409) {
        setDialog(null);
        await load();
      }
    } finally {
      setBusy(false);
    }
  };

  const edit = () => run(async () => {
    const [publications, current, base] = await Promise.all([
      api.listCatalogPublications(token),
      draft ? api.getFactoryPriceBook(token, draft.id) : null,
      !draft && versions[0] ? api.getFactoryPriceBook(token, versions[0].id) : null,
    ]);
    const offered = publications.items.filter((item) => item.status === 'published').sort((a, b) => (b.version ?? 0) - (a.version ?? 0));
    if (offered.length === 0) {
      setError('Primero hay que publicar una versión del catálogo para tus tiendas: los precios van sobre ella.');
      return;
    }
    setDialog({ kind: 'edit', draft: current, base, publications: offered });
  });

  const save = (state: Extract<DialogState, { kind: 'edit' }>, body: FactoryPriceBookDraftRequest) => run(async () => {
    const saved = state.draft === null
      ? await api.createFactoryPriceBookDraft(token, body)
      : await api.updateFactoryPriceBookDraft(token, state.draft.summary.id, state.draft.summary.revision, body);
    setBooks((list) => [saved.summary, ...(list ?? []).filter((item) => item.id !== saved.summary.id)]);
    // Si la revisión falla, el borrador ya quedó guardado y se sigue desde ahí.
    setDialog({ ...state, draft: saved });
    setDialog({ kind: 'review', draft: saved, review: await api.reviewFactoryPriceBook(token, saved.summary.id) });
  });

  const activate = (current: FactoryPriceBook, reviewed: FactoryPriceBookReview) => run(async () => {
    const { id, revision } = current.summary;
    try {
      const active = await api.activateFactoryPriceBook(token, id, revision, { basis_fingerprint: reviewed.basis_fingerprint });
      setDialog(null);
      setNotice(`La lista ${active.summary.version} está activa. Elegí qué tiendas compran con ella.`);
      await load();
    } catch (cause) {
      const code = cause instanceof GraneteApiError ? cause.payload.code : null;
      if (code !== 'PRICE_BOOK_DRAFT_STALE' && code !== 'PRICE_BOOK_DRAFT_NOT_READY') throw cause;
      // Los costos cambiaron mientras se revisaba: se muestra la revisión nueva.
      setDialog({ kind: 'review', draft: current, review: await api.reviewFactoryPriceBook(token, id) });
      setError(errorMessage(cause));
    }
  });

  const retire = (book: FactoryPriceBookSummary, reason: string) => run(async () => {
    await api.retireFactoryPriceBook(token, book.id, book.revision, { reason });
    setDialog(null);
    setNotice(`La lista ${book.version} se retiró.`);
    onChanged?.();
    await load();
  });

  const previewStore = (target: StorePrices, body: PartnerPriceRequest) => run(async () => {
    setDialog({ kind: 'store', target, preview: await api.previewPartnerPrices(token, body) });
  });

  const assign = (target: StorePrices, body: PartnerPriceRequest) => run(async () => {
    const policy = await api.assignPartnerPrices(token, body);
    setDialog(null);
    const when = policy.state === 'scheduled' ? `desde el ${dateLabel(policy.effective_from)}` : 'desde ahora';
    setNotice(policy.price_book_id === null
      ? `${target.store.name} queda sin precios ${when}.`
      : `${target.store.name} compra con la lista ${policy.price_book_version} ${when}.`);
    onChanged?.();
    await load();
  });

  const reviewCosts = (target: StorePrices) => run(async () => {
    setDialog({ kind: 'costs', target, review: await api.reviewStoreCosts(token, target.relationship.id) });
  });

  const removeCosts = (target: StorePrices, reviewed: StoreCostsReview) => run(async () => {
    try {
      await api.removeStoreCosts(token, target.relationship.id, { unpriced_furniture_count: reviewed.unpriced_furniture_count });
      setDialog(null);
      setNotice(`${target.store.name} ya no tiene tus costos.`);
    } catch (cause) {
      if (!(cause instanceof GraneteApiError) || cause.status !== 409) throw cause;
      // Algo cambió mientras se revisaba: se muestra cómo está ahora.
      setDialog({ kind: 'costs', target, review: await api.reviewStoreCosts(token, target.relationship.id) });
      setError(errorMessage(cause));
    }
  });

  const reviewRecipes = (target: StorePrices) => run(async () => {
    setDialog({ kind: 'recipes', target, review: await api.reviewStoreRecipes(token, target.relationship.id) });
  });

  const withholdRecipes = (target: StorePrices) => run(async () => {
    try {
      await api.withholdStoreRecipes(token, target.relationship.id);
      setDialog(null);
      setNotice(`${target.store.name} ya no ve tus recetas.`);
    } catch (cause) {
      if (!(cause instanceof GraneteApiError) || cause.status !== 409) throw cause;
      setDialog({ kind: 'recipes', target, review: await api.reviewStoreRecipes(token, target.relationship.id) });
      setError(errorMessage(cause));
    }
  });

  return (
    <section className="catalog-publications" aria-labelledby="factory-prices-title" data-testid="factory-prices">
      <header className="catalog-publications__head">
        <div>
          <h2 id="factory-prices-title" className="catalog-publications__title">
            <Tags size={16} aria-hidden /> Precios para tus tiendas
          </h2>
          <p className="settings-hint">
            Armá una lista sobre una versión de tu catálogo y elegí con cuál compra cada tienda. Tus costos no salen de la fábrica.
          </p>
        </div>
        {books !== null && !loadError ? (
          <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void edit()}>
            {draft === null ? <><Plus size={14} aria-hidden /> Preparar una lista</> : 'Seguir con la lista'}
          </button>
        ) : null}
      </header>

      {notice ? <p role="status" className="settings-saved">{notice}</p> : null}
      {error && dialog === null ? <p role="alert" className="catalog-publications__error">{error}</p> : null}

      {loadError ? (
        <EmptyState title="No se pudieron cargar los precios" description="Revisá tu conexión y volvé a intentar." actionLabel="Reintentar" onAction={() => void load()} />
      ) : books === null ? (
        <InlineLoading label="Cargando precios…" />
      ) : (
        <>
          {draft ? <p className="catalog-publications__line">Hay una lista en borrador, «{draft.name}», guardada el {dateLabel(draft.updated_at)}. No la usa ninguna tienda.</p> : null}
          {versions.length === 0 ? <p className="settings-hint">Todavía no activaste ninguna lista.</p> : (
            <ul className="catalog-publications__list" aria-label="Listas de precios">
              {versions.map((book) => {
                const buyers = storesOf(book);
                const inForce = priceBookInForce(book);
                const validity = validityLabel(book);
                return (
                  <li key={book.id} className="catalog-publication" aria-label={`Lista ${book.version}`}>
                    <div className="catalog-publication__head">
                      <div className="catalog-publication__name">
                        <strong>Lista {book.version}: {book.name}</strong>
                        <span className="settings-hint">
                          {book.currency}{book.factor === null ? '' : ` · factor general ${book.factor}`}
                          {book.line_count === 0 ? '' : ` · ${book.line_count === 1 ? '1 mueble' : `${book.line_count} muebles`} con precio propio`}
                          {validity ? ` · ${validity}` : ''}
                        </span>
                      </div>
                      <span className={`status-badge status-badge--${inForce ? 'success' : 'neutral'}`}>
                        {book.status === 'retired' ? 'Retirada' : inForce ? 'Activa' : 'Vencida'}
                      </span>
                    </div>
                    {book.notes ? <p className="catalog-publications__line">{book.notes}</p> : null}
                    {book.retire_reason ? <p className="catalog-publications__line">Motivo del retiro: {book.retire_reason}</p> : null}
                    {book.status === 'active' ? (
                      <p className="catalog-publications__line">{buyers.length === 0 ? 'Ninguna tienda la tiene asignada.' : `La tienen asignada: ${buyers.join(', ')}.`}</p>
                    ) : null}
                    {canCommit && book.status === 'active' ? (
                      <div>
                        <button type="button" className="btn btn--secondary btn--small" disabled={busy} onClick={() => open({ kind: 'retire', book })}>Retirar</button>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}

          <h3 className="factory-prices__subtitle">Con qué compra cada tienda</h3>
          {stores.length === 0 ? <p className="settings-hint">Todavía no tenés tiendas vinculadas.</p> : (
            <ul className="catalog-publications__list" aria-label="Precios de cada tienda">
              {stores.map((item) => (
                <StoreRow key={item.relationship.id} item={item} bookOf={bookOf} busy={busy}
                  canChange={(item.open && usable.length > 0) || (canCommit && Boolean((item.next ?? item.current)?.price_book_id))}
                  onChange={() => open({ kind: 'store', target: item, preview: null })} onCosts={() => void reviewCosts(item)} onRecipes={() => void reviewRecipes(item)} />
              ))}
            </ul>
          )}
        </>
      )}

      {dialog?.kind === 'edit' ? (
        <FactoryPriceBookForm
          draft={dialog.draft}
          base={dialog.base}
          publications={dialog.publications}
          currency={currency}
          loadProducts={loadProducts}
          busy={busy}
          error={error}
          onClose={close}
          onSave={(body) => void save(dialog, body)}
        />
      ) : null}
      {dialog?.kind === 'review' ? (
        <FactoryPriceReview review={dialog.review} canCommit={canCommit} busy={busy} error={error} onClose={close}
          onEdit={() => void edit()} onActivate={() => void activate(dialog.draft, dialog.review)} />
      ) : null}
      {dialog?.kind === 'retire' ? (
        <RetireDialog book={dialog.book} stores={storesOf(dialog.book)} busy={busy} error={error} onClose={close}
          onRetire={(reason) => void retire(dialog.book, reason)} />
      ) : null}
      {dialog?.kind === 'store' ? (
        <PartnerPricesForm key={dialog.target.relationship.id} target={dialog.target} books={usable} canCommit={canCommit} busy={busy} error={error}
          preview={dialog.preview}
          onBack={() => open({ ...dialog, preview: null })}
          onClose={close}
          onPreview={(body) => void previewStore(dialog.target, body)}
          onSave={(body) => void assign(dialog.target, body)} />
      ) : null}
      {dialog?.kind === 'costs' ? (
        // Una revisión nueva se confirma de nuevo.
        <StoreCostsDialog key={JSON.stringify(dialog.review)} storeName={dialog.target.store.name} review={dialog.review} canCommit={canCommit} busy={busy} error={error}
          onClose={close} onRemove={() => void removeCosts(dialog.target, dialog.review)} />
      ) : null}
      {dialog?.kind === 'recipes' ? (
        <StoreRecipesDialog key={JSON.stringify(dialog.review)} storeName={dialog.target.store.name} review={dialog.review} canCommit={canCommit} busy={busy} error={error}
          onClose={close} onWithhold={() => void withholdRecipes(dialog.target)} />
      ) : null}
    </section>
  );
}

function StoreRow({ item, bookOf, busy, canChange, onChange, onCosts, onRecipes }: {
  readonly item: StorePrices;
  readonly bookOf: (policy: PartnerPricePolicy) => FactoryPriceBookSummary | null;
  readonly busy: boolean;
  readonly canChange: boolean;
  readonly onChange: () => void;
  readonly onCosts: () => void;
  readonly onRecipes: () => void;
}): ReactNode {
  const { current, next, store, open } = item;
  const book = current ? bookOf(current) : null;
  const priced = current !== null && current.price_book_id !== null;
  const inForce = priced && open && book !== null && priceBookInForce(book);
  return (
    <li className="catalog-publication" aria-label={`Precios de ${store.name}`}>
      <div className="catalog-publication__head">
        <div className="catalog-publication__name catalog-publication__name--wide">
          <strong>{store.name}</strong>
          <span className="settings-hint">{priced ? `Compra con la ${policyLabel(current)}` : 'No tiene precios.'}</span>
        </div>
        <span className={`status-badge status-badge--${inForce ? 'success' : priced ? 'warning' : 'neutral'}`}>{inForce ? 'Con precios' : 'Sin precios'}</span>
      </div>
      {priced && !open ? <p className="catalog-publications__line">El vínculo no está activo o no incluye vender con tu catálogo: hoy la tienda no ve estos precios.</p> : null}
      {priced && open && !inForce ? <p className="catalog-publications__line">Esa lista se retiró o venció: hoy la tienda no ve precios. Asignale otra.</p> : null}
      {next ? <p className="catalog-publications__line">Desde el {dateLabel(next.effective_from)}: {policyLabel(next)}</p> : null}
      <div className="factory-prices__actions">
        {canChange ? (
          <button type="button" className="btn btn--secondary btn--small" disabled={busy} onClick={onChange} aria-label={`${priced ? 'Cambiar' : 'Elegir'} precios de ${store.name}`}>
            {priced ? 'Cambiar precios' : 'Elegir precios'}
          </button>
        ) : null}
        <button type="button" className="btn btn--secondary btn--small" disabled={busy} onClick={onCosts} aria-label={`Ver si ${store.name} tiene tus costos`}>
          ¿Tiene tus costos?
        </button>
        <button type="button" className="btn btn--secondary btn--small" disabled={busy} onClick={onRecipes} aria-label={`Ver si ${store.name} ve tus recetas`}>
          ¿Ve tus recetas?
        </button>
      </div>
    </li>
  );
}

function RetireDialog({ book, stores, busy, error, onClose, onRetire }: {
  readonly book: FactoryPriceBookSummary;
  readonly stores: readonly string[];
  readonly busy: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onRetire: (reason: string) => void;
}): ReactNode {
  const [reason, setReason] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!busy && reason.trim() !== '') onRetire(reason.trim());
  };
  return (
    <Modal open onClose={onClose} title={`Retirar la lista ${book.version}`} size="md" dataTestId="factory-price-retire">
      <form className="catalog-publication-form" onSubmit={submit}>
        <p>
          No se puede deshacer.
          {' '}{stores.length === 0 ? 'Ninguna tienda la tiene asignada.' : `Se quedan sin precios hasta que les asignes otra: ${stores.join(', ')}.`} Las cotizaciones hechas no cambian.
        </p>
        <div className="catalog-form__field">
          <label htmlFor="factory-price-retire-reason">Motivo</label>
          <textarea id="factory-price-retire-reason" className="input" rows={3} maxLength={REASON_MAX} value={reason} onChange={(event) => setReason(event.target.value)} />
        </div>
        {error ? <p role="alert" className="catalog-publications__error">{error}</p> : null}
        <div className="catalog-publication-form__actions">
          <button type="button" className="btn btn--secondary" onClick={onClose} disabled={busy}>Cancelar</button>
          <button type="submit" className="btn btn--danger" disabled={busy || reason.trim() === ''}>{submitBusyLabel(busy, 'Retirar lista', 'Retirando…')}</button>
        </div>
      </form>
    </Modal>
  );
}
