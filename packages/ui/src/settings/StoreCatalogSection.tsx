/**
 * StoreCatalogSection — Ajustes › Talleres vinculados: el catálogo publicado
 * por la fábrica, visto desde la tienda (#454).
 *
 * La administración empieza a usarlo, pasa a una versión nueva después de ver
 * qué cambia, o deja de usarlo. También gerencia de ventas
 * decide cómo presenta la tienda cada mueble. El servidor
 * dice qué se ofrece, qué cambia y qué permite el vínculo.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { BookOpen } from 'lucide-react';
import {
  GraneteApiClient,
  GraneteApiError,
  type CatalogFactoryOffer,
  type CatalogOffer,
  type CatalogSubscriptionUpdate,
  type StoreCatalogProduct,
  type StoreCatalogProductRequest,
  type StoreCatalogSubscription,
} from '@granete/storage';
import { EmptyState, InlineLoading, Modal, SearchInput, submitBusyLabel } from '../common';
import { CatalogChanges, dateLabel, errorMessage, furnitureCount } from './catalogChanges';
import { useLiveProjectPricesRefresh } from './liveProjectPrices';
import { StoreCatalogCopiesDialog } from './StoreCatalogCopies';
import { StoreCatalogProductForm } from './StoreCatalogProductForm';
import './catalogPublications.css';

export type StoreCatalogConfig = {
  readonly baseUrl: string;
  readonly organizationId: string;
  readonly token: string;
  /** Moneda del taller, para el precio de referencia. */
  readonly currency: string;
  /** Sólo administración empieza, actualiza o deja de usar un catálogo. */
  readonly canManage: boolean;
  /** Empezó, actualizó o dejó de usar un catálogo: cambian los precios que valen. */
  readonly onChanged?: () => void;
};

type DialogState =
  | { readonly kind: 'start'; readonly offer: CatalogFactoryOffer }
  | { readonly kind: 'update'; readonly subscription: StoreCatalogSubscription; readonly offer: CatalogOffer; readonly review: CatalogSubscriptionUpdate }
  | { readonly kind: 'end'; readonly subscription: StoreCatalogSubscription }
  | { readonly kind: 'products' | 'copies'; readonly subscription: StoreCatalogSubscription };

export function StoreCatalogSection({ baseUrl, token, currency, canManage, onChanged }: Omit<StoreCatalogConfig, 'organizationId'>): ReactNode {
  const api = useMemo(() => new GraneteApiClient(baseUrl), [baseUrl]);
  const [data, setData] = useState<{ readonly offers: readonly CatalogFactoryOffer[]; readonly used: readonly StoreCatalogSubscription[] } | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoadError(false);
    try {
      const [offers, subscriptions] = await Promise.all([api.listCatalogOffers(token, signal), api.listCatalogSubscriptions(token, signal)]);
      if (signal?.aborted) return;
      setData({ offers: offers.items, used: subscriptions.items.filter((item) => item.status !== 'ended') });
    } catch {
      if (!signal?.aborted) setLoadError(true);
    }
  }, [api, token]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const open = (next: DialogState) => {
    setError(null);
    setNotice(null);
    setDialog(next);
  };
  const close = () => {
    if (busy) return;
    setDialog(null);
    setError(null);
  };

  const run = async (command: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await command();
    } catch (cause) {
      setError(errorMessage(cause));
      // La fábrica u otra persona se adelantó: lo que se ve ya no es lo vigente.
      if (cause instanceof GraneteApiError && (cause.status === 403 || cause.status === 404 || cause.status === 409)) {
        setDialog(null);
        await load();
      }
    } finally {
      setBusy(false);
    }
  };
  const refreshProjects = useLiveProjectPricesRefresh();
  const finish = async (message: string) => {
    setDialog(null);
    setNotice(message);
    onChanged?.();
    refreshProjects();
    await load();
  };

  const start = ({ relationship_id, factory, offer }: CatalogFactoryOffer) => run(async () => {
    const started = await api.createCatalogSubscription(token, { relationship_id, publication_id: offer.publication_id });
    await finish(`Ya usás la versión ${started.catalog_version} del catálogo de ${factory.name}.`);
  });
  const review = (subscription: StoreCatalogSubscription) => run(async () => {
    const next = await api.reviewCatalogSubscriptionUpdate(token, subscription.id);
    if (next.update === null) await finish('Ya no hay una versión nueva para usar.');
    else setDialog({ kind: 'update', subscription, offer: next.update, review: next });
  });
  const apply = (subscription: StoreCatalogSubscription, offer: CatalogOffer) => run(async () => {
    await api.applyCatalogSubscriptionUpdate(token, subscription.id, subscription.version, { publication_id: offer.publication_id });
    await finish(`Ya usás la versión ${offer.version} del catálogo de ${subscription.factory.name}.`);
  });
  const end = (subscription: StoreCatalogSubscription) => run(async () => {
    await api.endCatalogSubscription(token, subscription.id, subscription.version);
    await finish(`Dejaste de usar el catálogo de ${subscription.factory.name}.`);
  });

  return (
    <section className="catalog-publications" aria-labelledby="store-catalog-title" data-testid="store-catalog">
      <header>
        <h2 id="store-catalog-title" className="catalog-publications__title">
          <BookOpen size={16} aria-hidden /> Catálogo de la fábrica
        </h2>
        <p className="settings-hint">
          La fábrica publica versiones de su catálogo. Vos decidís cuándo empezar a usar cada una; no cambia sola.
        </p>
      </header>

      {notice ? <p role="status" className="settings-saved">{notice}</p> : null}
      {error && dialog === null ? <p role="alert" className="catalog-publications__error">{error}</p> : null}

      {loadError ? (
        <EmptyState
          title="No se pudo cargar el catálogo de la fábrica"
          description="Revisá tu conexión y volvé a intentar."
          actionLabel="Reintentar"
          onAction={() => void load()}
        />
      ) : data === null ? (
        <InlineLoading label="Cargando catálogos…" />
      ) : data.offers.length === 0 && data.used.length === 0 ? (
        <p className="settings-hint">
          Ninguna fábrica te ofrece su catálogo todavía. Aparece acá cuando publica una versión y el vínculo incluye «Vender con el catálogo de la fábrica».
        </p>
      ) : (
        <ul className="catalog-publications__list">
          {data.used.map((subscription) => (
            <SubscriptionCard
              key={subscription.id}
              subscription={subscription}
              canManage={canManage}
              busy={busy}
              onReview={() => void review(subscription)}
              onProducts={() => open({ kind: 'products', subscription })}
              onCopies={() => open({ kind: 'copies', subscription })}
              onEnd={() => open({ kind: 'end', subscription })}
            />
          ))}
          {data.offers.map((item) => (
            <li key={item.relationship_id} className="catalog-publication" aria-label={`Catálogo de ${item.factory.name}`}>
              <div className="catalog-publication__head">
                <div className="catalog-publication__name">
                  <strong>{item.factory.name}</strong>
                  <span className="settings-hint">
                    Versión {item.offer.version} · {furnitureCount(item.offer.product_count)} · publicada el {dateLabel(item.offer.published_at)}
                  </span>
                </div>
                <span className="status-badge status-badge--info">Disponible</span>
              </div>
              {canManage ? (
                <div>
                  <button type="button" className="btn btn--primary btn--small" disabled={busy} onClick={() => open({ kind: 'start', offer: item })}>
                    Empezar a usarlo
                  </button>
                </div>
              ) : <p className="catalog-publications__line">Administración decide cuándo empezar a usarlo.</p>}
            </li>
          ))}
        </ul>
      )}

      {dialog?.kind === 'start' ? (
        <ConfirmDialog
          title={`Usar el catálogo de ${dialog.offer.factory.name}`}
          testId="store-catalog-start-dialog"
          action="Empezar a usarlo"
          busyAction="Guardando…"
          busy={busy}
          error={error}
          onClose={close}
          onConfirm={() => void start(dialog.offer)}
        >
          <p>Empezás con la versión {dialog.offer.offer.version}, que tiene {furnitureCount(dialog.offer.offer.product_count)}.</p>
          <p className="catalog-publication-form__effect">
            Cada cotización nueva guarda con qué versión se hizo. Tus muebles, tus precios y las cotizaciones hechas no cambian.
          </p>
        </ConfirmDialog>
      ) : null}
      {dialog?.kind === 'update' ? (
        <UpdateDialog
          current={dialog.subscription.catalog_version}
          offer={dialog.offer}
          review={dialog.review}
          canManage={canManage}
          busy={busy}
          error={error}
          onClose={close}
          onApply={() => void apply(dialog.subscription, dialog.offer)}
        />
      ) : null}
      {dialog?.kind === 'end' ? (
        <ConfirmDialog
          title={`Dejar de usar el catálogo de ${dialog.subscription.factory.name}`}
          testId="store-catalog-end-dialog"
          action="Dejar de usarlo"
          busyAction="Guardando…"
          danger
          busy={busy}
          error={error}
          onClose={close}
          onConfirm={() => void end(dialog.subscription)}
        >
          <p>
            Las cotizaciones nuevas ya no guardarán una versión del catálogo. Las hechas conservan la suya, y el vínculo con la fábrica sigue igual.
          </p>
          <p>Más adelante podés volver a empezar, con la versión que la fábrica ofrezca ese día.</p>
        </ConfirmDialog>
      ) : null}
      {dialog?.kind === 'products' ? (
        <ProductsDialog api={api} token={token} currency={currency} subscription={dialog.subscription} onClose={close} />
      ) : null}
      {dialog?.kind === 'copies' ? (
        <StoreCatalogCopiesDialog api={api} token={token} subscription={dialog.subscription} canManage={canManage}
          onClose={() => { close(); onChanged?.(); }} />
      ) : null}
    </section>
  );
}

function SubscriptionCard({ subscription, canManage, busy, onReview, onProducts, onCopies, onEnd }: {
  readonly subscription: StoreCatalogSubscription;
  readonly canManage: boolean;
  readonly busy: boolean;
  readonly onReview: () => void;
  readonly onProducts: () => void;
  readonly onCopies: () => void;
  readonly onEnd: () => void;
}): ReactNode {
  const { factory, update } = subscription;
  const paused = subscription.status === 'suspended';
  return (
    <li className="catalog-publication" aria-label={`Catálogo de ${factory.name}`}>
      <div className="catalog-publication__head">
        <div className="catalog-publication__name">
          <strong>{factory.name}</strong>
          <span className="settings-hint">Usás la versión {subscription.catalog_version} desde el {dateLabel(subscription.last_applied_at)}</span>
        </div>
        <span className={`status-badge status-badge--${paused ? 'warning' : 'success'}`}>{paused ? 'En pausa' : 'En uso'}</span>
      </div>
      {paused ? (
        <p className="catalog-publications__line">
          El vínculo no permite usar el catálogo ahora, así que no llega nada nuevo. Conservás la versión que usabas.
        </p>
      ) : null}
      {subscription.publication_status === 'retired' ? (
        <p className="catalog-publications__line">La fábrica ya no ofrece esta versión. La seguís usando hasta que la cambies.</p>
      ) : null}
      {update !== null ? (
        <p className="catalog-publications__line">
          Hay una versión {update.version} con {furnitureCount(update.product_count)}, publicada el {dateLabel(update.published_at)}.
          {!subscription.can_update && !paused ? ' Para usarla, el vínculo tiene que incluir «Recibir actualizaciones del catálogo».' : ''}
        </p>
      ) : null}
      <div className="catalog-publication__actions">
        {update !== null && subscription.can_update ? (
          <button type="button" className="btn btn--primary btn--small" disabled={busy} onClick={onReview}>Ver qué cambia</button>
        ) : null}
        <button type="button" className="btn btn--secondary btn--small" disabled={busy} onClick={onProducts}>Ver muebles</button>
        <button type="button" className="btn btn--secondary btn--small" disabled={busy} onClick={onCopies}>Comparar con los míos</button>
        {canManage ? <button type="button" className="btn btn--ghost btn--small" disabled={busy} onClick={onEnd}>Dejar de usarlo</button> : null}
      </div>
    </li>
  );
}

function ConfirmDialog({ title, testId, action, busyAction, danger = false, busy, error, onClose, onConfirm, children }: {
  readonly title: string;
  readonly testId: string;
  readonly action: string;
  readonly busyAction: string;
  readonly danger?: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <Modal open onClose={onClose} title={title} size="md" dataTestId={testId}>
      <div className="catalog-publication-form">
        {children}
        {error ? <p role="alert" className="catalog-publications__error">{error}</p> : null}
        <div className="catalog-publication-form__actions">
          <button type="button" className="btn btn--secondary" onClick={onClose} disabled={busy}>Cancelar</button>
          <button type="button" className={`btn btn--${danger ? 'danger' : 'primary'}`} onClick={onConfirm} disabled={busy}>
            {submitBusyLabel(busy, action, busyAction)}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function UpdateDialog({ current, offer, review, canManage, busy, error, onClose, onApply }: {
  readonly current: number;
  readonly offer: CatalogOffer;
  readonly review: CatalogSubscriptionUpdate;
  readonly canManage: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onApply: () => void;
}): ReactNode {
  const customized = review.changes.filter((change) => review.customized_product_ids.includes(change.id)).map((change) => change.name);
  return (
    <Modal open onClose={onClose} title={`Pasar de la versión ${current} a la ${offer.version}`} size="lg" dataTestId="store-catalog-update-dialog">
      <div className="catalog-publication-form">
        {review.changes.length === 0 ? <p>Los muebles y sus opciones son los mismos.</p> : (
          <div>
            <p className="catalog-publication-form__category">Qué cambia</p>
            <CatalogChanges changes={review.changes} />
          </div>
        )}
        {customized.length > 0 ? <p>Tienen datos propios de tu tienda, que se conservan: {customized.join(', ')}.</p> : null}
        <p className="catalog-publication-form__effect">
          Vale para las cotizaciones nuevas; las hechas siguen con su versión. No se puede volver a la versión {current}.
        </p>
        {!canManage ? <p role="status" className="settings-hint">Administración decide cuándo usarla.</p> : null}
        {error ? <p role="alert" className="catalog-publications__error">{error}</p> : null}
        <div className="catalog-publication-form__actions">
          <button type="button" className="btn btn--secondary" onClick={onClose} disabled={busy}>{canManage ? 'Ahora no' : 'Cerrar'}</button>
          {canManage ? (
            <button type="button" className="btn btn--primary" onClick={onApply} disabled={busy}>
              {submitBusyLabel(busy, `Usar la versión ${offer.version}`, 'Guardando…')}
            </button>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}

type ProductRow = {
  readonly item: StoreCatalogProduct;
  readonly name: string;
  readonly category: string;
  /** La de la fábrica, sin lo que ponga la tienda. */
  readonly factoryCategory: string;
};

function ProductsDialog({ api, token, currency, subscription, onClose }: {
  readonly api: GraneteApiClient;
  readonly token: string;
  readonly currency: string;
  readonly subscription: StoreCatalogSubscription;
  readonly onClose: () => void;
}): ReactNode {
  const [rows, setRows] = useState<readonly ProductRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<ProductRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      setFailed(false);
      try {
        const found: ProductRow[] = [];
        let cursor: string | null = null;
        do {
          const page = await api.listStoreCatalogProductsPage(token, subscription.id, subscription.publication_id, cursor, controller.signal);
          found.push(...page.items.map((item) => productRow(item, page.categories)));
          cursor = page.next_cursor;
        } while (cursor !== null);
        if (!controller.signal.aborted) setRows(found);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    })();
    return () => controller.abort();
  }, [api, token, subscription.id, subscription.publication_id, attempt]);

  const reload = () => setAttempt((current) => current + 1);
  const edit = (row: ProductRow | null) => {
    setError(null);
    setNotice(null);
    setEditing(row);
  };
  const refreshProjects = useLiveProjectPricesRefresh();
  const save = async (row: ProductRow, body: StoreCatalogProductRequest) => {
    setBusy(true);
    setError(null);
    try {
      await api.setStoreCatalogProduct(token, subscription.id, row.item.product.product_id, body);
      setEditing(null);
      setNotice(`Guardaste los datos de ${body.display_name || row.item.product.name}.`);
      refreshProjects();
      reload();
    } catch (cause) {
      setError(errorMessage(cause));
      // Otra persona lo cambió: se vuelve a la lista para partir de lo vigente.
      if (cause instanceof GraneteApiError && (cause.status === 404 || cause.status === 409)) {
        setEditing(null);
        reload();
      }
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    if (!busy) onClose();
  };

  const wanted = search.trim().toLocaleLowerCase('es');
  const visible = (rows ?? []).filter((row) =>
    `${row.name} ${row.item.product.name} ${row.item.product.code} ${row.category}`.toLocaleLowerCase('es').includes(wanted));
  return (
    <Modal open onClose={close} title={editing ? `${editing.item.product.name} en tu tienda` : `Muebles de la versión ${subscription.catalog_version}`} size="lg"
      dataTestId="store-catalog-products-dialog">
      {editing ? (
        <StoreCatalogProductForm
          name={editing.item.product.name}
          category={editing.factoryCategory}
          overlay={editing.item.overlay}
          currency={currency}
          busy={busy}
          error={error}
          onBack={() => edit(null)}
          onSave={(body) => void save(editing, body)}
        />
      ) : (
        <div className="catalog-publication-form">
          {notice ? <p role="status" className="settings-saved">{notice}</p> : null}
          {error ? <p role="alert" className="catalog-publications__error">{error}</p> : null}
          {failed ? (
            <EmptyState title="No se pudieron cargar los muebles" description="Revisá tu conexión y volvé a intentar." actionLabel="Reintentar" onAction={reload} />
          ) : rows === null ? <InlineLoading label="Cargando muebles…" /> : (
            <>
              <SearchInput value={search} onChange={setSearch} placeholder="Buscar por nombre, código o categoría" />
              {visible.length === 0 ? <p className="settings-hint">Ningún mueble coincide con la búsqueda.</p> : (
                <ul className="catalog-publications__list catalog-publication-form__products" aria-label="Muebles">
                  {visible.map((row) => <ProductItem key={row.item.product.product_id} row={row} onEdit={() => edit(row)} />)}
                </ul>
              )}
            </>
          )}
          <div className="catalog-publication-form__actions">
            {rows !== null && !failed ? <span className="catalog-publication-form__count">{furnitureCount(visible.length)}</span> : null}
            <button type="button" className="btn btn--secondary" onClick={close}>Cerrar</button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function ProductItem({ row, onEdit }: { readonly row: ProductRow; readonly onEdit: () => void }): ReactNode {
  const { product, overlay } = row.item;
  const price = overlay?.retail_price ?? null;
  return (
    <li className="catalog-publication__head">
      <div className="catalog-publication__name">
        <span>{row.name} <span className="settings-hint">{product.code}</span></span>
        <span className="settings-hint">
          {row.category} · {product.width_mm} × {product.height_mm} × {product.depth_mm} mm
          {price !== null ? ` · ${price.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${overlay?.retail_currency}` : ''}
        </span>
      </div>
      <div className="catalog-publication__side">
        {overlay?.hidden ? <span className="status-badge status-badge--neutral">Oculto</span> : null}
        {overlay?.unavailable ? <span className="status-badge status-badge--warning">No disponible</span> : null}
        <button type="button" className="btn btn--secondary btn--small" aria-label={`Editar ${row.name}`} onClick={onEdit}>Editar</button>
      </div>
    </li>
  );
}

function productRow(item: StoreCatalogProduct, categories: readonly { readonly id: string; readonly name: string }[]): ProductRow {
  const factoryCategory = categories.find((category) => category.id === item.product.category_id)?.name ?? 'Sin categoría';
  return { item, name: item.overlay?.display_name || item.product.name, category: item.overlay?.category_name || factoryCategory, factoryCategory };
}
