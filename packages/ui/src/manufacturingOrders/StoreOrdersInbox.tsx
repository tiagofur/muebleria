/**
 * StoreOrdersInbox — en el Inicio de la tienda, los pedidos que esperan una
 * respuesta suya y lo que la fábrica contestó hace poco (#456). Sin novedades no
 * ocupa lugar.
 */
import { useMemo, type ReactNode } from 'react';
import { useQuery, type QueryKey } from '@tanstack/react-query';
import { Factory } from 'lucide-react';
import { GraneteApiClient, type ManufacturingOrder } from '@granete/storage';
import { MANUFACTURING_ORDERS_REFRESH_MS, ORDER_STATUS, orderDay, orderNews } from './manufacturingOrders';
import './manufacturingOrders.css';

export interface StoreOrdersInboxProps {
  readonly baseUrl: string;
  readonly token: string;
  readonly queryKey: QueryKey;
  readonly onOpenQuote: (projectId: string, quoteRevisionId: string) => void;
}

export function StoreOrdersInbox({ baseUrl, token, queryKey, onOpenQuote }: StoreOrdersInboxProps): ReactNode {
  const api = useMemo(() => new GraneteApiClient(baseUrl), [baseUrl]);
  const orders = useQuery({
    queryKey: [...queryKey, 'store'],
    queryFn: async ({ signal }) => {
      const [open, closed] = await Promise.all((['open', 'closed'] as const).map((state) => api.listManufacturingOrdersPage(token, { side: 'store', state }, signal)));
      return [...open!.items, ...closed!.items];
    },
    refetchInterval: MANUFACTURING_ORDERS_REFRESH_MS,
  });

  if (orders.isError && orders.data === undefined) {
    return (
      <section className="dashboard__section factory-orders" aria-label="Pedidos a la fábrica">
        <p role="alert" className="factory-order__error">
          No se pudieron cargar los pedidos a la fábrica.{' '}
          <button type="button" className="btn btn--small" onClick={() => void orders.refetch()}>Reintentar</button>
        </p>
      </section>
    );
  }
  const asked = (orders.data ?? []).filter((order) => order.status === 'clarification_required');
  const news = orderNews(orders.data ?? []);
  if (asked.length === 0 && news.length === 0) return null;

  const row = (order: ManufacturingOrder) => (
    <li key={order.id} className="factory-orders__item" aria-label={`Pedido de ${order.project_name}`}>
      <div className="factory-orders__head">
        <strong>{order.project_name}</strong>
        <span className={`status-badge status-badge--${ORDER_STATUS[order.status].tone}`}>{ORDER_STATUS[order.status].label}</span>
      </div>
      {order.committed_date ? <p>{order.factory.name} se comprometió para el <strong>{orderDay(order.committed_date)}</strong>.</p> : null}
      {order.last_note ? <p>{order.status === 'clarification_required' ? `${order.factory.name} pregunta: ` : ''}{order.last_note}</p> : null}
      <div className="factory-order__actions">
        <button type="button" className={`btn btn--small${order.status === 'clarification_required' ? ' btn--primary' : ' btn--ghost'}`}
          onClick={() => onOpenQuote(order.project_id, order.current.quote_revision_id)}>
          {order.status === 'clarification_required' ? 'Responder' : 'Ver pedido'}
        </button>
      </div>
    </li>
  );
  return (
    <section className="dashboard__section factory-orders" aria-label="Pedidos a la fábrica" data-testid="store-orders-inbox">
      {asked.length > 0 ? (
        <>
          <h3 className="dashboard__section-title factory-orders__title">
            <Factory size={18} aria-hidden /> La fábrica espera tu respuesta <span className="status-badge status-badge--warning">{asked.length}</span>
          </h3>
          <ul className="factory-orders__list">{asked.map(row)}</ul>
        </>
      ) : null}
      {news.length > 0 ? (
        <>
          <h3 className="dashboard__section-title factory-orders__title"><Factory size={18} aria-hidden /> Novedades de tus pedidos a la fábrica</h3>
          <ul className="factory-orders__list">{news.map(row)}</ul>
        </>
      ) : null}
    </section>
  );
}
