/**
 * QuoteDiscountPanel — el descuento de la última cotización de una obra de
 * tienda (#455), al lado de donde se publica. Sólo existe cuando la cotización
 * se vendió a los precios al público de la tienda.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { BadgePercent } from 'lucide-react';
import { GraneteApiClient, type QuoteDiscountRequest, type QuoteRevisionDetail } from '@granete/storage';
import { formatMoneyDisplay } from '../common';
import { DiscountDecisionDialog, type DiscountDecision } from './DiscountDecisionDialog';
import { QuoteDiscountDialog } from './QuoteDiscountDialog';
import { QUOTE_DISCOUNTS_REFRESH_MS, percentLabel } from './quoteDiscounts';
import './quoteDiscounts.css';

export interface QuoteDiscountPanelProps {
  readonly baseUrl: string;
  readonly token: string;
  readonly projectId: string;
  /** La última cotización de la obra. */
  readonly quoteRevision: QuoteRevisionDetail;
  readonly queryKey: QueryKey;
  /** Administración y gerencia de ventas; el servidor controla además el límite. */
  readonly canDecide: boolean;
  /** Hay una cotización nueva, en borrador, con el descuento o sin él. */
  readonly onNewQuote: (quoteRevisionId: string, notice: string) => void;
}

type Open = { readonly kind: 'discount'; readonly remove: boolean } | { readonly kind: DiscountDecision; readonly request: QuoteDiscountRequest };

export function QuoteDiscountPanel({ baseUrl, token, projectId, quoteRevision, queryKey, canDecide, onNewQuote }: QuoteDiscountPanelProps): ReactNode {
  const api = useMemo(() => new GraneteApiClient(baseUrl), [baseUrl]);
  const queryClient = useQueryClient();
  const [open, setOpen] = useState<Open | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const requests = useQuery({
    queryKey: [...queryKey, 'project', projectId],
    queryFn: ({ signal }) => api.listQuoteDiscountsPage(token, { projectId }, signal),
    refetchInterval: QUOTE_DISCOUNTS_REFRESH_MS,
  });

  const snapshot = quoteRevision.commercialSnapshot;
  const given = snapshot?.retail?.discountPercent ?? 0;
  const money = (value: number) => formatMoneyDisplay(value, { currency: snapshot?.currency });
  const own = (requests.data?.items ?? []).filter((item) => item.quoteRevisionId === quoteRevision.id);
  const pending = own.find((item) => item.state === 'pending') ?? null;
  const rejected = pending === null ? own.find((item) => item.state === 'rejected') ?? null : null;
  const refresh = () => void queryClient.invalidateQueries({ queryKey });

  return (
    <section className="pd-card pr-panel" data-testid="quote-discount-panel" aria-labelledby="quote-discount-title">
      <div className="pd-card__header">
        <div className="pd-card__title">
          <BadgePercent size={18} aria-hidden />
          <h3 id="quote-discount-title">Descuento (Q{quoteRevision.revisionNumber})</h3>
        </div>
        <span className={`status-badge status-badge--${pending ? 'warning' : given > 0 ? 'done' : 'neutral'}`}>
          {pending ? 'Esperando aprobación' : given > 0 ? percentLabel(given) : 'Sin descuento'}
        </span>
      </div>
      {notice ? <p role="status" className="pr-panel__hint">{notice}</p> : null}
      {given > 0 ? (
        <p className="pr-panel__hint">Esta cotización ya descuenta {percentLabel(given)} de los muebles: {money(snapshot?.retail?.discountAmount ?? 0)} menos.</p>
      ) : null}
      {pending ? (
        <p className="pr-panel__hint">
          {pending.mine ? 'Pediste' : `${pending.requestedBy || 'Alguien de la tienda'} pidió`} <strong>{percentLabel(pending.discountPercent)}</strong>.
          Quedaría en {money(pending.total)}. Motivo: {pending.reason}
        </p>
      ) : null}
      {rejected ? (
        <p className="pr-panel__hint">
          {rejected.decidedBy || 'Otra persona'} no aprobó {percentLabel(rejected.discountPercent)}: {rejected.decisionNote}
        </p>
      ) : null}
      {requests.isError ? (
        <p role="alert" className="quote-discounts__error">
          No se pudieron cargar los pedidos de descuento.{' '}
          <button type="button" className="btn btn--ghost btn--small" onClick={() => void requests.refetch()}>Reintentar</button>
        </p>
      ) : null}
      <div className="quote-discounts__actions">
        {pending ? (
          <>
            {!pending.mine && canDecide ? (
              <>
                <button type="button" className="btn btn--primary btn--small" onClick={() => setOpen({ kind: 'approve', request: pending })}>Aprobar</button>
                <button type="button" className="btn btn--small" onClick={() => setOpen({ kind: 'reject', request: pending })}>Rechazar</button>
              </>
            ) : null}
            {pending.mine ? <button type="button" className="btn btn--small" onClick={() => setOpen({ kind: 'cancel', request: pending })}>Retirar pedido</button> : null}
          </>
        ) : (
          <>
            <button type="button" className="btn btn--small" disabled={requests.isPending} onClick={() => setOpen({ kind: 'discount', remove: false })}>
              {given > 0 ? 'Cambiar descuento' : 'Dar descuento'}
            </button>
            {given > 0 ? (
              <button type="button" className="btn btn--ghost btn--small" disabled={requests.isPending} onClick={() => setOpen({ kind: 'discount', remove: true })}>Quitar descuento</button>
            ) : null}
          </>
        )}
      </div>

      {open?.kind === 'discount' ? (
        <QuoteDiscountDialog api={api} token={token} projectId={projectId} quoteRevisionId={quoteRevision.id} revisionNumber={quoteRevision.revisionNumber}
          remove={open.remove} onClose={() => setOpen(null)}
          onDone={(result) => {
            setOpen(null);
            refresh();
            if (result.quoteRevision) {
              onNewQuote(result.quoteRevision.id, `Revisión Q${result.quoteRevision.revisionNumber} creada en borrador ${open.remove ? 'sin el descuento' : `con ${percentLabel(result.terms.discountPercent)} de descuento`}. Publicala para enviarla.`);
            } else setNotice('Pedido enviado. Administración y gerencia de ventas lo ven en su Inicio.');
          }} />
      ) : open !== null ? (
        <DiscountDecisionDialog api={api} token={token} request={open.request} decision={open.kind} onClose={() => setOpen(null)}
          onDecided={(decided) => {
            setOpen(null);
            setNotice(null);
            refresh();
            if (decided.resultQuoteRevisionId) {
              onNewQuote(decided.resultQuoteRevisionId, `Aprobaste ${percentLabel(decided.discountPercent)} de descuento. La cotización nueva quedó en borrador: publicala para enviarla.`);
            }
          }}
          onStale={(message) => { setOpen(null); setNotice(message); refresh(); }} />
      ) : null}
    </section>
  );
}
