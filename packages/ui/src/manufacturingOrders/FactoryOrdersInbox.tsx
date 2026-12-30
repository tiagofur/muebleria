/** En el Inicio de la fábrica, los pedidos de tiendas que esperan algo suyo (#456). */
import { useMemo, type ReactNode } from 'react';
import { useQuery, type QueryKey } from '@tanstack/react-query';
import { Inbox } from 'lucide-react';
import { GraneteApiClient } from '@granete/storage';
import { OrderRow } from './FactoryOrdersScreen';
import { MANUFACTURING_ORDERS_REFRESH_MS, orderNeedsFactory } from './manufacturingOrders';
import './manufacturingOrders.css';

const SHOWN = 5;

export interface FactoryOrdersInboxProps {
  readonly baseUrl: string;
  readonly token: string;
  readonly queryKey: QueryKey;
  /** Sin pedido, abre la lista completa. */
  readonly onOpenOrder: (orderId: string | null) => void;
}

export function FactoryOrdersInbox({ baseUrl, token, queryKey, onOpenOrder }: FactoryOrdersInboxProps): ReactNode {
  const api = useMemo(() => new GraneteApiClient(baseUrl), [baseUrl]);
  const orders = useQuery({
    queryKey: [...queryKey, 'factory-home'],
    queryFn: ({ signal }) => api.listManufacturingOrdersPage(token, { side: 'factory', state: 'open' }, signal),
    refetchInterval: MANUFACTURING_ORDERS_REFRESH_MS,
  });
  if (orders.isError && orders.data === undefined) {
    return (
      <section className="dashboard__section factory-orders" aria-label="Pedidos de tiendas">
        <p role="alert" className="factory-order__error">
          No se pudieron cargar los pedidos de tus tiendas.{' '}
          <button type="button" className="btn btn--small" onClick={() => void orders.refetch()}>Reintentar</button>
        </p>
      </section>
    );
  }
  const items = orders.data?.items ?? [];
  const waiting = [...items.filter((order) => orderNeedsFactory(order) === 'review'), ...items.filter((order) => orderNeedsFactory(order) === 'schedule')];
  if (waiting.length === 0) return null;
  const more = orders.data?.next_cursor !== undefined;
  return (
    <section className="dashboard__section factory-orders" aria-label="Pedidos de tiendas" data-testid="factory-orders-inbox">
      <h3 className="dashboard__section-title factory-orders__title">
        <Inbox size={18} aria-hidden /> Pedidos de tiendas por atender <span className="status-badge status-badge--warning">{more ? `${waiting.length}+` : waiting.length}</span>
      </h3>
      <ul className="factory-orders__list">
        {waiting.slice(0, SHOWN).map((order) => <OrderRow key={order.id} order={order} onOpen={() => onOpenOrder(order.id)} />)}
      </ul>
      {waiting.length > SHOWN || more ? <button type="button" className="btn btn--small" onClick={() => onOpenOrder(null)}>Ver todos</button> : null}
    </section>
  );
}
