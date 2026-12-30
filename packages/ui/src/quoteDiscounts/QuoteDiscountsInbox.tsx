/**
 * QuoteDiscountsInbox — en Inicio, los descuentos que esperan una decisión y lo
 * que contestaron a quien los pidió (#455). Sin pedidos no ocupa lugar.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { BadgePercent } from 'lucide-react';
import { GraneteApiClient, type QuoteDiscountRequest } from '@granete/storage';
import { formatMoneyDisplay } from '../common';
import { DiscountDecisionDialog, type DiscountDecision } from './DiscountDecisionDialog';
import { QUOTE_DISCOUNTS_REFRESH_MS, answeredLately, percentLabel } from './quoteDiscounts';
import './quoteDiscounts.css';

export interface QuoteDiscountsInboxProps {
  readonly baseUrl: string;
  readonly token: string;
  readonly queryKey: QueryKey;
  readonly canDecide: boolean;
  readonly onOpenQuote: (projectId: string, quoteRevisionId: string) => void;
  /** Al aprobar aparece una cotización nueva: lo que la muestra se pide de nuevo. */
  readonly onNewQuote?: (projectId: string) => void;
}

export function QuoteDiscountsInbox({ baseUrl, token, queryKey, canDecide, onOpenQuote, onNewQuote }: QuoteDiscountsInboxProps): ReactNode {
  const api = useMemo(() => new GraneteApiClient(baseUrl), [baseUrl]);
  const queryClient = useQueryClient();
  const [open, setOpen] = useState<{ readonly decision: DiscountDecision; readonly request: QuoteDiscountRequest } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const pending = useQuery({
    queryKey: [...queryKey, 'pending'],
    queryFn: ({ signal }) => api.listQuoteDiscountsPage(token, { state: 'pending' }, signal),
    refetchInterval: QUOTE_DISCOUNTS_REFRESH_MS,
  });
  const decided = useQuery({
    queryKey: [...queryKey, 'decided'],
    queryFn: ({ signal }) => api.listQuoteDiscountsPage(token, { state: 'decided' }, signal),
    refetchInterval: QUOTE_DISCOUNTS_REFRESH_MS,
  });

  const waiting = pending.data?.items ?? [];
  const toDecide = canDecide ? waiting.filter((item) => !item.mine) : [];
  const mine = [...waiting.filter((item) => item.mine), ...answeredLately(decided.data?.items ?? [])];
  const more = pending.data?.nextCursor !== undefined;
  const refresh = () => void queryClient.invalidateQueries({ queryKey });

  if (pending.isError && pending.data === undefined) {
    return (
      <section className="dashboard__section quote-discounts" aria-label="Descuentos">
        <p role="alert" className="quote-discounts__error">
          No se pudieron cargar los pedidos de descuento.{' '}
          <button type="button" className="btn btn--small" onClick={() => void pending.refetch()}>Reintentar</button>
        </p>
      </section>
    );
  }
  if (toDecide.length === 0 && mine.length === 0 && notice === null) return null;

  const row = (item: QuoteDiscountRequest, actions: ReactNode, state: ReactNode) => (
    <li key={item.id} className="quote-discounts__item" aria-label={`Descuento de ${item.projectName}`}>
      <div className="quote-discounts__head">
        <strong>{item.projectName}</strong>
        {state}
      </div>
      <p>
        {item.mine ? 'Pediste' : `${item.requestedBy || 'Alguien de la tienda'} pide`} <strong>{percentLabel(item.discountPercent)}</strong> en Q{item.revisionNumber}:
        de {formatMoneyDisplay(item.currentTotal, { currency: item.currency })} a <strong>{formatMoneyDisplay(item.total, { currency: item.currency })}</strong>.
      </p>
      <p className="quote-discounts__note">Motivo: {item.reason}</p>
      {item.decisionNote ? <p className="quote-discounts__note">{item.decidedBy || 'Respuesta'}: {item.decisionNote}</p> : null}
      <div className="quote-discounts__actions">
        {actions}
        <button type="button" className="btn btn--ghost btn--small" onClick={() => onOpenQuote(item.projectId, item.resultQuoteRevisionId ?? item.quoteRevisionId)}>Ver cotización</button>
      </div>
    </li>
  );

  return (
    <section className="dashboard__section quote-discounts" aria-label="Descuentos" data-testid="quote-discounts-inbox">
      {notice ? <p role="status" className="settings-hint">{notice}</p> : null}
      {toDecide.length > 0 ? (
        <>
          <h3 className="dashboard__section-title quote-discounts__title">
            <BadgePercent size={18} aria-hidden /> Descuentos por aprobar <span className="status-badge status-badge--warning">{more ? `${toDecide.length}+` : toDecide.length}</span>
          </h3>
          <ul className="quote-discounts__list">
            {toDecide.map((item) => row(item, (
              <>
                <button type="button" className="btn btn--primary btn--small" onClick={() => setOpen({ decision: 'approve', request: item })}>Aprobar</button>
                <button type="button" className="btn btn--small" onClick={() => setOpen({ decision: 'reject', request: item })}>Rechazar</button>
              </>
            ), null))}
          </ul>
        </>
      ) : null}
      {mine.length > 0 ? (
        <>
          <h3 className="dashboard__section-title quote-discounts__title"><BadgePercent size={18} aria-hidden /> Tus pedidos de descuento</h3>
          <ul className="quote-discounts__list">
            {mine.map((item) => row(item,
              item.state === 'pending' ? <button type="button" className="btn btn--small" onClick={() => setOpen({ decision: 'cancel', request: item })}>Retirar pedido</button> : null,
              <span className={`status-badge status-badge--${item.state === 'approved' ? 'done' : item.state === 'rejected' ? 'danger' : 'warning'}`}>
                {item.state === 'approved' ? 'Aprobado' : item.state === 'rejected' ? 'No aprobado' : 'Esperando aprobación'}
              </span>))}
          </ul>
        </>
      ) : null}
      {open ? (
        <DiscountDecisionDialog api={api} token={token} request={open.request} decision={open.decision} onClose={() => setOpen(null)}
          onDecided={(request) => {
            setOpen(null);
            setNotice(request.state === 'approved' ? `Aprobaste el descuento de ${request.projectName}. La cotización nueva quedó en borrador.`
              : request.state === 'rejected' ? `Rechazaste el descuento de ${request.projectName}.` : `Retiraste tu pedido de ${request.projectName}.`);
            refresh();
            if (request.resultQuoteRevisionId) onNewQuote?.(request.projectId);
          }}
          onStale={(message) => { setOpen(null); setNotice(message); refresh(); }} />
      ) : null}
    </section>
  );
}
