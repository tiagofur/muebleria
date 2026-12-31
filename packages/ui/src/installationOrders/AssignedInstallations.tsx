/** En Instalaciones, las obras que otros talleres nos encargaron instalar (#457). */
import { useMemo, useState, type ReactNode } from 'react';
import { useInfiniteQuery, type QueryKey } from '@tanstack/react-query';
import { GraneteApiClient, type InstallationOrder } from '@granete/storage';
import { orderError } from '../manufacturingOrders/manufacturingOrders';
import { INSTALLATION_ORDERS_REFRESH_MS, INSTALLATION_STATUS, installationDays } from './installationOrders';
import '../manufacturingOrders/manufacturingOrders.css';

export interface AssignedInstallationsProps {
  readonly baseUrl: string;
  readonly token: string;
  readonly queryKey: QueryKey;
  readonly onOpenOrder: (orderId: string) => void;
  /** Lo que se ve cuando nadie nos encargó nada. */
  readonly empty?: ReactNode;
}

export function AssignedInstallations({ baseUrl, token, queryKey, onOpenOrder, empty = null }: AssignedInstallationsProps): ReactNode {
  const api = useMemo(() => new GraneteApiClient(baseUrl), [baseUrl]);
  const [state, setState] = useState<'open' | 'closed'>('open');
  const orders = useInfiniteQuery({
    queryKey: [...queryKey, 'assigned', state],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => api.listInstallationOrdersPage(token, { side: 'installer', state, cursor: pageParam }, signal),
    getNextPageParam: (page) => page.next_cursor ?? null,
    refetchInterval: INSTALLATION_ORDERS_REFRESH_MS,
  });
  // Las que nos encargamos nosotros mismos ya están en la lista de siempre.
  const items = (orders.data?.pages.flatMap((page) => page.items) ?? []).filter((order) => !order.assigns);
  const waiting = items.filter((order) => order.status === 'assigned');
  const groups = [{ title: 'Esperan tu respuesta', items: waiting }, { title: state === 'open' ? 'A tu cargo' : 'Terminadas y canceladas', items: items.filter((order) => order.status !== 'assigned') }]
    .filter((group) => group.items.length > 0);

  if (orders.isError && orders.data === undefined) {
    return (
      <>
        <p role="alert" className="factory-order__error">
          {orderError(orders.error)}{' '}
          <button type="button" className="btn btn--small" onClick={() => void orders.refetch()}>Reintentar</button>
        </p>
        {empty}
      </>
    );
  }
  if (orders.isPending || (state === 'open' && items.length === 0 && !orders.hasNextPage)) return empty;
  return (
    <section className="factory-orders" aria-label="Encargadas por otros talleres" data-testid="assigned-installations">
      <div className="factory-orders__head">
        <h3 className="factory-orders__title">Encargadas por otros talleres</h3>
        <button type="button" className="btn btn--small" onClick={() => setState(state === 'open' ? 'closed' : 'open')}>{state === 'open' ? 'Ver terminadas' : 'Ver abiertas'}</button>
      </div>
      {items.length === 0 ? <p>No hay instalaciones terminadas.</p> : null}
      {groups.map((group) => (
        <div key={group.title} role="group" className="factory-orders" aria-label={group.title}>
          <h4 className="factory-orders__title">{group.title}</h4>
          <ul className="factory-orders__list">
            {group.items.map((order) => <OrderRow key={order.id} order={order} over={state === 'closed'} onOpen={() => onOpenOrder(order.id)} />)}
          </ul>
        </div>
      ))}
      {orders.hasNextPage ? (
        <button type="button" className="btn" disabled={orders.isFetchingNextPage} onClick={() => void orders.fetchNextPage()}>{orders.isFetchingNextPage ? 'Cargando…' : 'Ver más'}</button>
      ) : null}
    </section>
  );
}

function OrderRow({ order, over, onOpen }: { readonly order: InstallationOrder; readonly over: boolean; readonly onOpen: () => void }): ReactNode {
  const days = installationDays(order);
  const status = INSTALLATION_STATUS[order.status];
  return (
    <li className="factory-orders__item" aria-label={`Instalación de ${order.project_name}`}>
      <div className="factory-orders__head">
        <strong>{order.project_name}</strong>
        <span className={`status-badge status-badge--${status.tone}`}>{order.status === 'assigned' ? 'Falta tu respuesta' : over && order.status === 'accepted' ? 'Terminada' : status.label}</span>
      </div>
      <p>{order.seller.name}{days ? ` · ${days}` : ' · sin fecha'}</p>
      <div className="factory-order__actions">
        <button type="button" className="btn btn--small" onClick={onOpen}>Ver instalación</button>
      </div>
    </li>
  );
}
