/**
 * CatalogPublicationsSection — Ajustes › Red de Ventas: el catálogo que la
 * fábrica ofrece a sus tiendas (#454).
 *
 * Ingeniería y administración arman un borrador; administración publica una
 * versión, que ya no cambia, o la retira. El servidor proyecta el catálogo y
 * dice qué falta y qué cambia: acá sólo se elige y se confirma lo revisado.
 */
import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { BookOpen, Plus } from 'lucide-react';
import {
  GraneteApiClient,
  GraneteApiError,
  type CatalogPublication,
  type CatalogPublicationArea,
  type CatalogPublicationChange,
  type CatalogPublicationIssue,
  type CatalogPublicationReview,
  type StoreCatalogSubscription,
} from '@granete/storage';
import { EmptyState, InlineLoading, Modal, SearchInput, submitBusyLabel } from '../common';
import './catalogPublications.css';

export type PublishableProduct = {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly category: string;
};

export type CatalogPublicationsConfig = {
  readonly baseUrl: string;
  readonly organizationId: string;
  readonly token: string;
  readonly products: readonly PublishableProduct[];
  /** Sólo administración publica y retira; ingeniería prepara. */
  readonly canPublish: boolean;
};

const REASON_MAX = 500;
const NOTES_MAX = 1000;

const AREA_LABELS: Record<CatalogPublicationArea, string> = {
  name: 'nombre',
  category: 'categoría',
  appearance: 'imagen o color',
  furniture_type: 'tipo de mueble',
  measures: 'medidas',
  base: 'base',
  parameters: 'parámetros',
  choices: 'opciones para elegir',
  thickness: 'espesor',
  manufacturing: 'fabricación',
};

function issueLabel(issue: CatalogPublicationIssue): string {
  const product = issue.product_name ?? 'Un mueble';
  switch (issue.code) {
    case 'no_products': return 'Elegí al menos un mueble.';
    case 'unchanged': return 'Es igual a la última versión publicada: no hay nada nuevo que ofrecer.';
    case 'product_missing': return 'Un mueble elegido ya no está en tu catálogo. Volvé a elegir y guardá.';
    case 'measures_missing': return `${product}: le faltan medidas.`;
    case 'definition_incomplete': return `${product}: le falta parte de su composición. Revisalo en el catálogo.`;
    case 'choice_without_options': return `${product}: no hay ninguna opción activa para ${issue.role ?? 'una elección obligatoria'}.`;
  }
}

function changeLabel(change: CatalogPublicationChange): string {
  const areas = change.areas.map((area) => AREA_LABELS[area]).join(', ');
  switch (change.kind) {
    case 'product_added': return 'mueble nuevo';
    case 'product_removed': return 'ya no se ofrece';
    case 'product_changed': return `cambia: ${areas}`;
    case 'option_changed': return `cambia la opción: ${areas}`;
  }
}

const furnitureCount = (count: number) => (count === 1 ? '1 mueble' : `${count} muebles`);
const dateLabel = (iso: string | null) =>
  iso === null ? '' : new Date(iso).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' });

function errorMessage(error: unknown): string {
  return error instanceof GraneteApiError ? error.payload.message : 'No se pudo completar. Revisá tu conexión y volvé a intentar.';
}

type DialogState =
  | { readonly kind: 'edit'; readonly draft: CatalogPublication | null }
  | { readonly kind: 'review'; readonly draft: CatalogPublication; readonly review: CatalogPublicationReview }
  | { readonly kind: 'retire'; readonly publication: CatalogPublication };

export function CatalogPublicationsSection({ baseUrl, token, products, canPublish }: Omit<CatalogPublicationsConfig, 'organizationId'>): ReactNode {
  const api = useMemo(() => new GraneteApiClient(baseUrl), [baseUrl]);
  const [items, setItems] = useState<readonly CatalogPublication[] | null>(null);
  const [subscriptions, setSubscriptions] = useState<readonly StoreCatalogSubscription[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoadError(false);
    try {
      const [publications, used] = await Promise.all([
        api.listCatalogPublications(token, signal),
        api.listCatalogSubscriptions(token, signal),
      ]);
      if (signal?.aborted) return;
      setItems(publications.items);
      setSubscriptions(used.items.filter((item) => item.status !== 'ended'));
    } catch {
      if (!signal?.aborted) setLoadError(true);
    }
  }, [api, token]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const draft = items?.find((item) => item.status === 'draft') ?? null;
  const versions = (items ?? []).filter((item) => item.status !== 'draft');
  const offered = versions.filter((item) => item.status === 'published')
    .reduce<CatalogPublication | null>((latest, item) => (latest === null || (item.version ?? 0) > (latest.version ?? 0) ? item : latest), null);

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

  const save = (current: CatalogPublication | null, productIds: readonly string[], notes: string) => run(async () => {
    const body = { product_ids: productIds, notes };
    const same = current !== null && current.notes === notes && current.product_ids.length === productIds.length
      && productIds.every((id) => current.product_ids.includes(id));
    const saved = current === null
      ? await api.createCatalogPublicationDraft(token, body)
      : same ? current : await api.updateCatalogPublicationDraft(token, current.id, current.revision, body);
    setItems((list) => [saved, ...(list ?? []).filter((item) => item.id !== saved.id)]);
    // Si la revisión falla, el borrador ya quedó guardado y se sigue desde ahí.
    setDialog({ kind: 'edit', draft: saved });
    setDialog({ kind: 'review', draft: saved, review: await api.reviewCatalogPublication(token, saved.id) });
  });

  const publish = (current: CatalogPublication, reviewed: CatalogPublicationReview) => run(async () => {
    try {
      const published = await api.publishCatalogPublication(token, current.id, current.revision, { source_fingerprint: reviewed.source_fingerprint });
      setDialog(null);
      setNotice(`La versión ${published.version} está en oferta. Cada tienda decide cuándo empezar a usarla.`);
      await load();
    } catch (cause) {
      const code = cause instanceof GraneteApiError ? cause.payload.code : null;
      if (code !== 'CATALOG_DRAFT_STALE' && code !== 'CATALOG_DRAFT_NOT_READY') throw cause;
      // El catálogo cambió mientras se revisaba: se muestra la revisión nueva.
      setDialog({ kind: 'review', draft: current, review: await api.reviewCatalogPublication(token, current.id) });
      setError(errorMessage(cause));
    }
  });

  const retire = (publication: CatalogPublication, reason: string) => run(async () => {
    await api.retireCatalogPublication(token, publication.id, publication.revision, { reason });
    setDialog(null);
    setNotice(`La versión ${publication.version} ya no se ofrece.`);
    await load();
  });

  const storesOf = (publication: CatalogPublication) =>
    subscriptions.filter((item) => item.publication_id === publication.id).map((item) => item.store.name);

  return (
    <section className="catalog-publications" aria-labelledby="catalog-publications-title" data-testid="catalog-publications">
      <header className="catalog-publications__head">
        <div>
          <h2 id="catalog-publications-title" className="catalog-publications__title">
            <BookOpen size={16} aria-hidden /> Catálogo para tus tiendas
          </h2>
          <p className="settings-hint">
            Elegí qué muebles ofrecés y publicá una versión. Lleva nombre, medidas y opciones; no lleva costos ni recetas.
          </p>
        </div>
        {items !== null && !loadError ? (
          <button type="button" className="btn btn--primary" disabled={busy} onClick={() => open({ kind: 'edit', draft })}>
            {draft === null ? <><Plus size={14} aria-hidden /> Preparar una versión</> : 'Seguir con el borrador'}
          </button>
        ) : null}
      </header>

      {notice ? <p role="status" className="settings-saved">{notice}</p> : null}
      {error && dialog === null ? <p role="alert" className="catalog-publications__error">{error}</p> : null}

      {loadError ? (
        <EmptyState
          title="No se pudo cargar el catálogo para tiendas"
          description="Revisá tu conexión y volvé a intentar."
          actionLabel="Reintentar"
          onAction={() => void load()}
        />
      ) : items === null ? (
        <InlineLoading label="Cargando versiones…" />
      ) : (
        <>
          {draft ? (
            <p className="catalog-publications__line">
              Hay un borrador con {furnitureCount(draft.product_ids.length)}, guardado el {dateLabel(draft.updated_at)}. Las tiendas no lo ven.
            </p>
          ) : null}
          {versions.length === 0 ? (
            <p className="settings-hint">Todavía no publicaste ninguna versión.</p>
          ) : (
            <ul className="catalog-publications__list">
              {versions.map((publication) => {
                const stores = storesOf(publication);
                const isOffered = publication.id === offered?.id;
                return (
                  <li key={publication.id} className="catalog-publication" aria-label={`Versión ${publication.version}`}>
                    <div className="catalog-publication__head">
                      <div className="catalog-publication__name">
                        <strong>Versión {publication.version}</strong>
                        <span className="settings-hint">
                          {furnitureCount(publication.product_ids.length)} · publicada el {dateLabel(publication.published_at)}
                        </span>
                      </div>
                      <span className={`status-badge status-badge--${isOffered ? 'success' : 'neutral'}`}>
                        {publication.status === 'retired' ? 'Retirada' : isOffered ? 'En oferta' : 'Anterior'}
                      </span>
                    </div>
                    {publication.notes ? <p className="catalog-publications__line">{publication.notes}</p> : null}
                    {publication.retire_reason ? <p className="catalog-publications__line">Motivo del retiro: {publication.retire_reason}</p> : null}
                    <p className="catalog-publications__line">
                      {stores.length === 0 ? 'Ninguna tienda la usa.' : `La usan: ${stores.join(', ')}.`}
                    </p>
                    {canPublish && publication.status === 'published' ? (
                      <div>
                        <button type="button" className="btn btn--secondary btn--small" disabled={busy} onClick={() => open({ kind: 'retire', publication })}>
                          Retirar
                        </button>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}

      {dialog?.kind === 'edit' ? (
        <DraftDialog
          key={`${dialog.draft?.id}:${dialog.draft?.revision}`}
          draft={dialog.draft}
          initial={dialog.draft?.product_ids ?? versions[0]?.product_ids ?? []}
          products={products}
          busy={busy}
          error={error}
          onClose={close}
          onSave={(ids, notes) => void save(dialog.draft, ids, notes)}
        />
      ) : null}
      {dialog?.kind === 'review' ? (
        <ReviewDialog
          review={dialog.review}
          canPublish={canPublish}
          busy={busy}
          error={error}
          onClose={close}
          onEdit={() => open({ kind: 'edit', draft: dialog.draft })}
          onPublish={() => void publish(dialog.draft, dialog.review)}
        />
      ) : null}
      {dialog?.kind === 'retire' ? (
        <RetireDialog
          publication={dialog.publication}
          stores={storesOf(dialog.publication)}
          busy={busy}
          error={error}
          onClose={close}
          onRetire={(reason) => void retire(dialog.publication, reason)}
        />
      ) : null}
    </section>
  );
}

function DraftDialog({ draft, initial, products, busy, error, onClose, onSave }: {
  readonly draft: CatalogPublication | null;
  readonly initial: readonly string[];
  readonly products: readonly PublishableProduct[];
  readonly busy: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onSave: (productIds: readonly string[], notes: string) => void;
}): ReactNode {
  const known = useMemo(() => new Set(products.map((product) => product.id)), [products]);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(initial.filter((id) => known.has(id))));
  const [notes, setNotes] = useState(draft?.notes ?? '');
  const [search, setSearch] = useState('');
  const gone = initial.filter((id) => !known.has(id)).length;

  const groups = useMemo(() => {
    const wanted = search.trim().toLocaleLowerCase('es');
    const byCategory = new Map<string, PublishableProduct[]>();
    for (const product of products) {
      if (wanted && !`${product.code} ${product.name} ${product.category}`.toLocaleLowerCase('es').includes(wanted)) continue;
      byCategory.set(product.category, [...(byCategory.get(product.category) ?? []), product]);
    }
    return [...byCategory.entries()]
      .sort(([a], [b]) => a.localeCompare(b, 'es'))
      .map(([category, list]) => ({ category, list: list.sort((a, b) => a.name.localeCompare(b.name, 'es')) }));
  }, [products, search]);
  const visible = groups.flatMap((group) => group.list);
  const allVisible = visible.length > 0 && visible.every((product) => chosen.has(product.id));

  const set = (ids: readonly string[], on: boolean) => setChosen((current) => {
    const next = new Set(current);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    return next;
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!busy && chosen.size > 0) onSave([...chosen], notes.trim());
  };

  return (
    <Modal open onClose={onClose} title="Muebles que ofrecés a tus tiendas" size="lg" dataTestId="catalog-draft-dialog">
      <form className="catalog-publication-form" onSubmit={submit}>
        {gone > 0 ? (
          <p role="status" className="catalog-publication-form__effect">
            {gone === 1 ? 'Un mueble elegido antes ya no está en tu catálogo y sale al guardar.' : `${gone} muebles elegidos antes ya no están en tu catálogo y salen al guardar.`}
          </p>
        ) : null}
        <div className="catalog-publication-form__bar">
          <SearchInput value={search} onChange={setSearch} placeholder="Buscar por nombre, código o categoría" />
          <button type="button" className="btn btn--secondary btn--small" disabled={visible.length === 0}
            onClick={() => set(visible.map((product) => product.id), !allVisible)}>
            {allVisible ? 'Quitar los que se ven' : 'Elegir los que se ven'}
          </button>
        </div>
        <div className="catalog-publication-form__products">
          {products.length === 0 ? <p className="settings-hint">Tu catálogo no tiene muebles todavía.</p> : null}
          {products.length > 0 && visible.length === 0 ? <p className="settings-hint">Ningún mueble coincide con la búsqueda.</p> : null}
          {groups.map((group) => (
            <div key={group.category} role="group" aria-label={group.category}>
              <p className="catalog-publication-form__category">{group.category}</p>
              {group.list.map((product) => (
                <label key={product.id} className="catalog-publication-form__option">
                  <input type="checkbox" checked={chosen.has(product.id)} onChange={(event) => set([product.id], event.target.checked)} />
                  <span>{product.name} <span className="settings-hint">{product.code}</span></span>
                </label>
              ))}
            </div>
          ))}
        </div>
        <div className="catalog-form__field">
          <label htmlFor="catalog-draft-notes">Notas de la versión (opcional)</label>
          <textarea id="catalog-draft-notes" className="input" rows={2} maxLength={NOTES_MAX} value={notes} onChange={(event) => setNotes(event.target.value)}
            aria-describedby="catalog-draft-notes-hint" />
          <p id="catalog-draft-notes-hint" className="settings-hint">Sólo las ve tu fábrica.</p>
        </div>
        {error ? <p role="alert" className="catalog-publications__error">{error}</p> : null}
        <div className="catalog-publication-form__actions">
          <span className="catalog-publication-form__count" aria-live="polite">
            {chosen.size === 1 ? '1 mueble elegido' : `${chosen.size} muebles elegidos`}
          </span>
          <button type="button" className="btn btn--secondary" onClick={onClose} disabled={busy}>Cancelar</button>
          <button type="submit" className="btn btn--primary" disabled={busy || chosen.size === 0}>
            {submitBusyLabel(busy, 'Guardar y revisar', 'Revisando…')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function ReviewDialog({ review, canPublish, busy, error, onClose, onEdit, onPublish }: {
  readonly review: CatalogPublicationReview;
  readonly canPublish: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onEdit: () => void;
  readonly onPublish: () => void;
}): ReactNode {
  const ready = review.issues.length === 0;
  return (
    <Modal open onClose={onClose} title="Revisar antes de publicar" size="lg" dataTestId="catalog-review-dialog">
      <div className="catalog-publication-form">
        <p>
          Versión con {furnitureCount(review.product_count)}.
          {' '}{review.base_version === null ? 'Es la primera que publicás.' : `Se compara con la versión ${review.base_version}.`}
        </p>
        {!ready ? (
          <div>
            <p className="catalog-publication-form__category">Falta resolver</p>
            <ul className="catalog-publication-form__changes">
              {review.issues.map((issue, index) => <li key={`${issue.code}:${issue.product_id}:${issue.role}:${index}`}>{issueLabel(issue)}</li>)}
            </ul>
          </div>
        ) : null}
        {review.base_version !== null && review.changes.length > 0 ? (
          <div>
            <p className="catalog-publication-form__category">Qué cambia</p>
            <ul className="catalog-publication-form__changes">
              {review.changes.map((change) => (
                <li key={`${change.kind}:${change.id}`}>
                  <strong>{change.name}</strong>, {changeLabel(change)}
                  {change.breaking ? <> <span className="status-badge status-badge--warning">No es compatible con la anterior</span></> : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <p className="catalog-publication-form__effect">
          Una versión publicada ya no se modifica. Las tiendas siguen con la que usan hasta que la cambien, y las cotizaciones hechas no se mueven.
        </p>
        {!canPublish && ready ? <p role="status" className="settings-hint">El borrador quedó guardado. Publicarlo le toca a administración.</p> : null}
        {error ? <p role="alert" className="catalog-publications__error">{error}</p> : null}
        <div className="catalog-publication-form__actions">
          <button type="button" className="btn btn--secondary" onClick={onEdit} disabled={busy}>Volver a elegir</button>
          {canPublish ? (
            <button type="button" className="btn btn--primary" onClick={onPublish} disabled={busy || !ready}>
              {submitBusyLabel(busy, 'Publicar versión', 'Publicando…')}
            </button>
          ) : (
            <button type="button" className="btn btn--primary" onClick={onClose}>Listo</button>
          )}
        </div>
      </div>
    </Modal>
  );
}

function RetireDialog({ publication, stores, busy, error, onClose, onRetire }: {
  readonly publication: CatalogPublication;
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
    <Modal open onClose={onClose} title={`Retirar la versión ${publication.version}`} size="md" dataTestId="catalog-retire-dialog">
      <form className="catalog-publication-form" onSubmit={submit}>
        <p>
          No se puede deshacer: ninguna tienda podrá empezar a usarla.
          {' '}{stores.length === 0 ? 'Hoy no la usa ninguna.' : `Siguen con ella: ${stores.join(', ')}.`} Las cotizaciones hechas no cambian.
        </p>
        <div className="catalog-form__field">
          <label htmlFor="catalog-retire-reason">Motivo</label>
          <textarea id="catalog-retire-reason" className="input" rows={3} maxLength={REASON_MAX} value={reason} onChange={(event) => setReason(event.target.value)} />
        </div>
        {error ? <p role="alert" className="catalog-publications__error">{error}</p> : null}
        <div className="catalog-publication-form__actions">
          <button type="button" className="btn btn--secondary" onClick={onClose} disabled={busy}>Cancelar</button>
          <button type="submit" className="btn btn--danger" disabled={busy || reason.trim() === ''}>
            {submitBusyLabel(busy, 'Retirar versión', 'Retirando…')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
