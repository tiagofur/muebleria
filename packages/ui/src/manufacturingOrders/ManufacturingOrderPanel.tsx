/**
 * ManufacturingOrderPanel — el pedido de una obra de tienda a su fábrica (#456),
 * al lado de la cotización. Manda la cotización aceptada, muestra qué contestó la
 * fábrica y deja responderle o cancelar. Qué se puede hacer lo dice el servidor.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { Factory } from 'lucide-react';
import { GraneteApiClient, type ManufacturingOrder, type QuoteRevisionDetail } from '@granete/storage';
import { CancelOrderDialog } from './CancelOrderDialog';
import { OrderHistory, OrderSummary } from './OrderSummary';
import { SendOrderDialog } from './SendOrderDialog';
import { MANUFACTURING_ORDERS_REFRESH_MS, ORDER_STATUS, orderIsOver } from './manufacturingOrders';
import './manufacturingOrders.css';

export interface ManufacturingOrderPanelProps {
  readonly baseUrl: string;
  readonly token: string;
  readonly projectId: string;
  readonly quoteRevisions: readonly QuoteRevisionDetail[];
  readonly queryKey: QueryKey;
}

const relationshipOf = (quote: QuoteRevisionDetail) => quote.storePrices?.relationshipId ?? quote.catalog?.relationshipId;

export function ManufacturingOrderPanel({ baseUrl, token, projectId, quoteRevisions, queryKey }: ManufacturingOrderPanelProps): ReactNode {
  const api = useMemo(() => new GraneteApiClient(baseUrl), [baseUrl]);
  const queryClient = useQueryClient();
  const [open, setOpen] = useState<'send' | 'respond' | 'cancel' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const latest = useQuery({
    queryKey: [...queryKey, 'project', projectId],
    queryFn: async ({ signal }): Promise<ManufacturingOrder | null> => {
      const [last] = (await api.listManufacturingOrdersPage(token, { side: 'store', project_id: projectId, limit: 1 }, signal)).items;
      return last ? api.getManufacturingOrder(token, last.id, signal) : null;
    },
    refetchInterval: MANUFACTURING_ORDERS_REFRESH_MS,
  });

  const order = latest.data ?? null;
  const accepted = quoteRevisions.find((quote) => quote.status === 'accepted') ?? null;
  const relationshipId = accepted ? relationshipOf(accepted) : undefined;
  // Una tienda que no usa el catálogo de una fábrica no tiene a quién pedirle.
  if (order === null && !quoteRevisions.some(relationshipOf)) return null;

  const refresh = () => void queryClient.invalidateQueries({ queryKey });
  const done = (message: string) => { setOpen(null); setNotice(message); refresh(); };
  const canSend = latest.isSuccess && (order === null || orderIsOver(order));
  const status = order ? ORDER_STATUS[order.status] : null;
  const actions = order?.actions ?? [];

  return (
    <section className="pd-card pr-panel" data-testid="manufacturing-order-panel" aria-labelledby="manufacturing-order-title">
      <div className="pd-card__header">
        <div className="pd-card__title">
          <Factory size={18} aria-hidden />
          <h3 id="manufacturing-order-title">Pedido a la fábrica</h3>
        </div>
        {latest.isSuccess ? <span className={`status-badge status-badge--${status?.tone ?? 'neutral'}`}>{status?.label ?? 'Sin enviar'}</span> : null}
      </div>
      {notice ? <p role="status" className="pr-panel__hint">{notice}</p> : null}
      {latest.isPending ? <p className="pr-panel__hint">Cargando el pedido…</p> : null}
      {latest.isError ? (
        <p role="alert" className="factory-order__error">
          No se pudo cargar el pedido a la fábrica.{' '}
          <button type="button" className="btn btn--ghost btn--small" onClick={() => void latest.refetch()}>Reintentar</button>
        </p>
      ) : null}

      {order ? (
        <>
          <OrderSummary order={order} />
          <details className="factory-order__history">
            <summary>Ver historial y muebles</summary>
            <OrderHistory order={order} />
          </details>
        </>
      ) : null}
      {canSend ? (
        <p className="pr-panel__hint">
          {accepted === null ? 'Cuando el cliente acepte la cotización vas a poder mandársela a la fábrica.'
            : relationshipId === undefined ? `Q${accepted.revisionNumber} no usa el catálogo y los precios de tu fábrica. Cotizá de nuevo la obra para poder enviarla.`
              : order ? `Podés mandar otro pedido con Q${accepted.revisionNumber}, la cotización aceptada.`
                : `Q${accepted.revisionNumber} está aceptada. Mandásela a la fábrica para que la revise.`}
        </p>
      ) : null}

      <div className="factory-order__actions">
        {canSend && accepted && relationshipId ? (
          <button type="button" className="btn btn--primary btn--small" onClick={() => setOpen('send')}>{order ? 'Enviar otro pedido' : 'Enviar a la fábrica'}</button>
        ) : null}
        {actions.includes('respond') && accepted ? <button type="button" className="btn btn--primary btn--small" onClick={() => setOpen('respond')}>Responder</button> : null}
        {actions.includes('cancel') ? <button type="button" className="btn btn--small" onClick={() => setOpen('cancel')}>Cancelar pedido</button> : null}
      </div>

      {(open === 'send' && accepted && relationshipId) || (open === 'respond' && accepted && order) ? (
        <SendOrderDialog api={api} token={token} quote={accepted} relationshipId={relationshipId ?? ''} order={open === 'respond' ? order : null}
          onClose={() => setOpen(null)} onStale={done}
          onSent={(sent) => done(open === 'respond' ? `Le contestaste a ${sent.factory.name}. Lo va a revisar de nuevo.` : `Pedido enviado a ${sent.factory.name}.`)} />
      ) : null}
      {open === 'cancel' && order ? (
        <CancelOrderDialog api={api} token={token} order={order} onClose={() => setOpen(null)} onStale={done} onCancelled={() => done('Cancelaste el pedido.')} />
      ) : null}
    </section>
  );
}
