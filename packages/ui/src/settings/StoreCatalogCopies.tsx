/**
 * Los muebles que la tienda ya tenía, comparados con los publicados (#454).
 * El servidor compara y nunca decide: administración dice cuáles son los de la
 * fábrica y cuáles son propios. No cambia ningún mueble.
 */
import { useEffect, useState, type ReactNode } from 'react';
import {
  GraneteApiError,
  type GraneteApiClient,
  type StoreCatalogCopy,
  type StoreCatalogCopyDecision,
  type StoreCatalogCopySummary,
  type StoreCatalogSubscription,
} from '@granete/storage';
import { EmptyState, InlineLoading, Modal, SearchInput, submitBusyLabel } from '../common';
import { areasLabel, errorMessage, furnitureCount } from './catalogChanges';
import { useLiveProjectPricesRefresh } from './liveProjectPrices';
import './catalogPublications.css';

/** Lo más que el servidor acepta por pedido. */
const DECISIONS_MAX = 500;

const DECISION_LABELS: Record<StoreCatalogCopyDecision, string> = {
  pending: 'Sin decidir',
  linked: 'Es el de la fábrica',
  own: 'Es propio de la tienda',
};

function comparison(copy: StoreCatalogCopy): string {
  switch (copy.classification) {
    case 'equivalent': return `Se fabrica igual que ${copy.product_name}.`;
    case 'commercial': return `Se fabrica igual que ${copy.product_name}. Cambia: ${areasLabel(copy.areas)}.`;
    case 'manufacturing': return `No se fabrica igual que ${copy.product_name}. Cambia: ${areasLabel(copy.areas)}.`;
    case 'unverified': return `La versión que usás no dice cómo se fabrica ${copy.product_name}. Se podrá comparar cuando uses una más nueva.`;
    case 'unmatched': return 'La fábrica no publica ningún mueble con este código.';
  }
}

type Report = { readonly summary: StoreCatalogCopySummary; readonly copies: readonly StoreCatalogCopy[] };

export function StoreCatalogCopiesDialog({ api, token, subscription, canManage, onClose }: {
  readonly api: GraneteApiClient;
  readonly token: string;
  readonly subscription: StoreCatalogSubscription;
  readonly canManage: boolean;
  readonly onClose: () => void;
}): ReactNode {
  const [report, setReport] = useState<Report | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [choices, setChoices] = useState<ReadonlyMap<string, StoreCatalogCopyDecision>>(new Map());
  const [search, setSearch] = useState('');
  const [onlyPending, setOnlyPending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      setFailed(false);
      try {
        const copies: StoreCatalogCopy[] = [];
        let summary: StoreCatalogCopySummary;
        let cursor: string | null = null;
        do {
          const page = await api.listStoreCatalogCopiesPage(token, subscription.id, cursor, controller.signal);
          copies.push(...page.items);
          summary = page.summary;
          cursor = page.next_cursor;
        } while (cursor !== null);
        if (!controller.signal.aborted) setReport({ summary, copies });
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    })();
    return () => controller.abort();
  }, [api, token, subscription.id, attempt]);

  const refreshProjects = useLiveProjectPricesRefresh();
  const reload = () => {
    // Lo elegido se pensó sobre lo que se veía: con otros datos se elige de nuevo.
    setChoices(new Map());
    setAttempt((current) => current + 1);
  };
  const choose = (items: readonly StoreCatalogCopy[], decision: StoreCatalogCopyDecision) => {
    setNotice(null);
    setChoices((current) => {
      const next = new Map(current);
      for (const copy of items) {
        if (copy.decision === decision) next.delete(copy.module_id);
        else next.set(copy.module_id, decision);
      }
      return next;
    });
  };
  const save = async (current: Report) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    const decisions = current.copies.flatMap((copy) => {
      const decision = choices.get(copy.module_id);
      return decision === undefined ? [] : [{ module_id: copy.module_id, decision, expected_version: copy.version }];
    });
    try {
      for (let from = 0; from < decisions.length; from += DECISIONS_MAX) {
        await api.decideStoreCatalogCopies(token, subscription.id, {
          publication_id: current.summary.publication_id, decisions: decisions.slice(from, from + DECISIONS_MAX) });
      }
      setNotice(decisions.length === 1 ? 'Guardaste 1 decisión.' : `Guardaste ${decisions.length} decisiones.`);
      refreshProjects();
      reload();
    } catch (cause) {
      setError(errorMessage(cause));
      // Cambió la versión, un mueble o la decisión de otra persona, o quedó una parte guardada.
      if (decisions.length > DECISIONS_MAX || (cause instanceof GraneteApiError && [404, 409, 422].includes(cause.status))) reload();
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    if (!busy) onClose();
  };

  const copies = report?.copies ?? [];
  const wanted = search.trim().toLocaleLowerCase('es');
  const visible = copies.filter((copy) => (!onlyPending || copy.decision === 'pending')
    && `${copy.name} ${copy.code} ${copy.product_name ?? ''}`.toLocaleLowerCase('es').includes(wanted));
  const same = copies.filter((copy) => copy.linkable && copy.decision === 'pending' && !choices.has(copy.module_id));
  return (
    <Modal open onClose={close} title="Tus muebles y los de la fábrica" size="lg" dataTestId="store-catalog-copies-dialog">
      <div className="catalog-publication-form">
        {notice ? <p role="status" className="settings-saved">{notice}</p> : null}
        {error ? <p role="alert" className="catalog-publications__error">{error}</p> : null}
        {failed ? (
          <EmptyState title="No se pudieron comparar los muebles" description="Revisá tu conexión y volvé a intentar." actionLabel="Reintentar" onAction={reload} />
        ) : report === null ? <InlineLoading label="Comparando muebles…" /> : copies.length === 0 ? (
          <p className="settings-hint">Tu tienda no tiene muebles en su propio catálogo.</p>
        ) : (
          <>
            <p>
              Tu tienda tiene {furnitureCount(report.summary.total)}: {report.summary.linked} de la fábrica, {report.summary.own} {report.summary.own === 1 ? 'propio' : 'propios'} y
              {' '}{report.summary.pending} sin decidir.
            </p>
            <p className="catalog-publication-form__effect">
              Al decir cuáles son los de la fábrica, cada cotización nueva guarda qué mueble publicado se vendió. Tus muebles y tus precios no cambian.
            </p>
            <SearchInput value={search} onChange={setSearch} placeholder="Buscar por nombre o código" />
            <label className="catalog-publication-form__option">
              <input type="checkbox" checked={onlyPending} onChange={(event) => setOnlyPending(event.target.checked)} /> Ver sólo los que faltan decidir
            </label>
            {canManage && same.length > 0 ? (
              <div>
                <button type="button" className="btn btn--secondary btn--small" disabled={busy} onClick={() => choose(same, 'linked')}>
                  {same.length === 1 ? 'Marcar como de la fábrica el que se fabrica igual' : `Marcar como de la fábrica los ${same.length} que se fabrican igual`}
                </button>
              </div>
            ) : null}
            {visible.length === 0 ? <p className="settings-hint">Ningún mueble coincide.</p> : (
              <ul className="catalog-publications__list catalog-publication-form__products" aria-label="Muebles de la tienda">
                {visible.map((copy) => (
                  <CopyItem key={copy.module_id} copy={copy} choice={choices.get(copy.module_id) ?? copy.decision} canManage={canManage} busy={busy}
                    onChoose={(decision) => choose([copy], decision)} />
                ))}
              </ul>
            )}
          </>
        )}
        <div className="catalog-publication-form__actions">
          {report !== null && !failed ? <span className="catalog-publication-form__count">{furnitureCount(visible.length)}</span> : null}
          <button type="button" className="btn btn--secondary" onClick={close} disabled={busy}>Cerrar</button>
          {canManage && report !== null && copies.length > 0 ? (
            <button type="button" className="btn btn--primary" onClick={() => void save(report)} disabled={busy || failed || choices.size === 0}>
              {submitBusyLabel(busy, choices.size === 1 ? 'Guardar 1 decisión' : `Guardar ${choices.size} decisiones`, 'Guardando…')}
            </button>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}

function CopyItem({ copy, choice, canManage, busy, onChoose }: {
  readonly copy: StoreCatalogCopy;
  readonly choice: StoreCatalogCopyDecision;
  readonly canManage: boolean;
  readonly busy: boolean;
  readonly onChoose: (decision: StoreCatalogCopyDecision) => void;
}): ReactNode {
  return (
    <li className="catalog-publication__head">
      <div className="catalog-publication__name catalog-publication__name--wide">
        <span>{copy.name} <span className="settings-hint">{copy.code}</span></span>
        <span className="settings-hint">{comparison(copy)}</span>
        {copy.decision === 'linked' && !copy.linkable ? (
          <span className="status-badge status-badge--warning">Ya no coincide con lo que confirmaste</span>
        ) : null}
      </div>
      {canManage ? (
        <select className="catalog-publication__select" aria-label={`Qué es ${copy.name}`} value={choice} disabled={busy}
          onChange={(event) => onChoose(event.target.value as StoreCatalogCopyDecision)}>
          <option value="pending">{DECISION_LABELS.pending}</option>
          <option value="linked" disabled={!copy.linkable}>{DECISION_LABELS.linked}</option>
          <option value="own">{DECISION_LABELS.own}</option>
        </select>
      ) : <span className="settings-hint">{DECISION_LABELS[copy.decision]}</span>}
    </li>
  );
}
