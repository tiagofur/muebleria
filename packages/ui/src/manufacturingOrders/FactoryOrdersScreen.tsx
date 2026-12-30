/**
 * FactoryOrdersScreen — los pedidos que las tiendas le hacen a la fábrica
 * (#456): la lista, con lo que espera algo primero, y cada pedido con lo que se
 * puede hacer ahora. Liberar la obra es un paso aparte del pedido aceptado.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { ArrowLeft, Inbox } from 'lucide-react';
import { GraneteApiClient, type ManufacturingOrder } from '@granete/storage';
import { EmptyState, PageHeader, PageLoading, WorkspaceTabs, formatMoneyDisplay } from '../common';
import { FACTORY_ACTIONS, FactoryOrderDialog, type FactoryOrderAction } from './FactoryOrderDialog';
import { FactoryRelease } from './FactoryRelease';
import { ProjectsWithoutOrder } from './ProjectsWithoutOrder';
import { OrderHistory, OrderSummary } from './OrderSummary';
import { MANUFACTURING_ORDERS_REFRESH_MS, ORDER_STATUS, orderDay, orderError, orderNeedsFactory } from './manufacturingOrders';
import './manufacturingOrders.css';

export interface FactoryOrdersScreenProps {
  readonly baseUrl: string;
  readonly token: string;
  readonly queryKey: QueryKey;
  /** El pedido abierto, que viaja en la dirección; sin él se ve la lista. */
  readonly orderId: string | null;
  readonly onOpenOrder: (orderId: string | null) => void;
  readonly canRelease: boolean;
  readonly onOpenEngineering: (projectId: string, releaseId: string) => void;
}

type State = 'open' | 'closed';
type Tab = State | 'missing';
const TABS = [{ id: 'open', label: 'Abiertos' }, { id: 'closed', label: 'Cerrados' }, { id: 'missing', label: 'Obras sin pedido' }] as const;

export function FactoryOrdersScreen({ orderId, ...props }: FactoryOrdersScreenProps): ReactNode {
  return (
    <div className="factory-orders" data-testid="factory-orders-screen">
      {orderId === null ? <OrderList {...props} /> : <OrderDetail key={orderId} {...props} orderId={orderId} />}
    </div>
  );
}

function OrderList(props: Omit<FactoryOrdersScreenProps, 'orderId'>): ReactNode {
  const [tab, setTab] = useState<Tab>('open');
  return (
    <>
      <PageHeader title="Pedidos de tiendas" subtitle="Lo que tus tiendas te mandan a fabricar. Aceptar un pedido no libera nada a producción." icon={<Inbox size={20} />} />
      <WorkspaceTabs tabs={TABS} activeTab={tab} onTabChange={setTab} ariaLabel="Pedidos de tiendas" idPrefix="factory-orders" ariaControlsPanelId="factory-orders-list" />
      <div id="factory-orders-list" className="factory-orders">
        {tab === 'missing' ? <ProjectsWithoutOrder {...props} /> : <Orders key={tab} {...props} state={tab} />}
      </div>
    </>
  );
}

function Orders({ baseUrl, token, queryKey, state, onOpenOrder }: Omit<FactoryOrdersScreenProps, 'orderId'> & { readonly state: State }): ReactNode {
  const api = useMemo(() => new GraneteApiClient(baseUrl), [baseUrl]);
  const orders = useInfiniteQuery({
    queryKey: [...queryKey, 'factory', state],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => api.listManufacturingOrdersPage(token, { side: 'factory', state, cursor: pageParam }, signal),
    getNextPageParam: (page) => page.next_cursor ?? null,
    refetchInterval: MANUFACTURING_ORDERS_REFRESH_MS,
  });
  const items = orders.data?.pages.flatMap((page) => page.items) ?? [];
  const groups = [
    { title: 'Esperan tu respuesta', items: items.filter((order) => orderNeedsFactory(order) === 'review') },
    { title: 'Falta ponerles fecha', items: items.filter((order) => orderNeedsFactory(order) === 'schedule') },
    { title: state === 'open' ? 'En marcha o esperando a la tienda' : 'Terminados, rechazados y cancelados', items: items.filter((order) => orderNeedsFactory(order) === null) },
  ].filter((group) => group.items.length > 0);

  return (
    <>
      {orders.isPending ? <PageLoading label="Cargando pedidos…" /> : null}
      {orders.isError ? (
        <p role="alert" className="factory-order__error">
          {orderError(orders.error)}{' '}
          <button type="button" className="btn btn--small" onClick={() => void orders.refetch()}>Reintentar</button>
        </p>
      ) : null}
      {orders.isSuccess && items.length === 0 ? (
        <EmptyState icon={Inbox} title={state === 'open' ? 'No hay pedidos abiertos' : 'Todavía no hay pedidos cerrados'}
          description="Los pedidos aparecen acá cuando una tienda te manda su cotización aceptada." />
      ) : null}
      {groups.map((group) => (
        <section key={group.title} className="factory-orders" aria-label={group.title}>
          <h3 className="factory-orders__title">{group.title}</h3>
          <ul className="factory-orders__list">
            {group.items.map((order) => <OrderRow key={order.id} order={order} onOpen={() => onOpenOrder(order.id)} />)}
          </ul>
        </section>
      ))}
      {orders.hasNextPage ? (
        <button type="button" className="btn" disabled={orders.isFetchingNextPage} onClick={() => void orders.fetchNextPage()}>
          {orders.isFetchingNextPage ? 'Cargando…' : 'Ver más'}
        </button>
      ) : null}
    </>
  );
}

/** Un pedido en la lista y en el Inicio de la fábrica. */
export function OrderRow({ order, onOpen }: { readonly order: ManufacturingOrder; readonly onOpen: () => void }): ReactNode {
  const units = order.current.items.length;
  const { current } = order;
  return (
    <li className="factory-orders__item" aria-label={`Pedido de ${order.project_name}`}>
      <div className="factory-orders__head">
        <strong>{order.project_name}</strong>
        <span className={`status-badge status-badge--${ORDER_STATUS[order.status].tone}`}>{ORDER_STATUS[order.status].label}</span>
      </div>
      <p>
        {order.store.name} · {units === 1 ? '1 mueble' : `${units} muebles`}
        {current.total !== undefined ? ` · ${formatMoneyDisplay(current.total, { currency: current.currency })}` : ''}
        {order.committed_date ? ` · comprometido para el ${orderDay(order.committed_date)}` : current.requested_date ? ` · lo piden para el ${orderDay(current.requested_date)}` : ''}
      </p>
      <div className="factory-order__actions">
        <button type="button" className="btn btn--small" onClick={onOpen}>Ver pedido</button>
      </div>
    </li>
  );
}

function OrderDetail({ baseUrl, token, queryKey, orderId, onOpenOrder, canRelease, onOpenEngineering }: Omit<FactoryOrdersScreenProps, 'orderId'> & { readonly orderId: string }): ReactNode {
  const api = useMemo(() => new GraneteApiClient(baseUrl), [baseUrl]);
  const queryClient = useQueryClient();
  const [open, setOpen] = useState<FactoryOrderAction | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const query = useQuery({
    queryKey: [...queryKey, 'order', orderId],
    queryFn: ({ signal }) => api.getManufacturingOrder(token, orderId, signal),
    refetchInterval: MANUFACTURING_ORDERS_REFRESH_MS,
  });
  const order = query.data;
  const back = <button type="button" className="btn" onClick={() => onOpenOrder(null)}><ArrowLeft size={16} aria-hidden /> Todos los pedidos</button>;
  const done = (message: string) => {
    setOpen(null);
    setNotice(message);
    void queryClient.invalidateQueries({ queryKey });
  };

  if (order === undefined || order.side !== 'factory') {
    return (
      <>
        <PageHeader title="Pedido de una tienda" secondaryActions={back} />
        {query.isPending ? <PageLoading label="Cargando el pedido…" /> : (
          <p role="alert" className="factory-order__error">
            {query.isError ? orderError(query.error) : 'Este pedido no es para tu fábrica.'}{' '}
            {query.isError ? <button type="button" className="btn btn--small" onClick={() => void query.refetch()}>Reintentar</button> : null}
          </p>
        )}
      </>
    );
  }

  const actions = order.actions.filter((action): action is FactoryOrderAction => action !== 'respond');
  // El paso que sigue es el principal; los que frenan van al final.
  const next = (['start_review', 'accept', 'schedule', 'start_production', 'mark_ready', 'complete'] as const).find((action) => actions.includes(action));
  const stops: readonly FactoryOrderAction[] = ['reject', 'cancel'];
  const ordered = [...actions.filter((action) => action === next), ...actions.filter((action) => action !== next && !stops.includes(action)), ...actions.filter((action) => stops.includes(action))];

  return (
    <>
      <PageHeader title={order.project_name} subtitle={`Pedido de ${order.store.name}`} secondaryActions={back}
        contextualControls={<span className={`status-badge status-badge--${ORDER_STATUS[order.status].tone}`}>{ORDER_STATUS[order.status].label}</span>} />
      {notice ? <p role="status" className="pd-alert">{notice}</p> : null}
      {query.isError ? <p role="alert" className="factory-order__error">No se pudo actualizar: {orderError(query.error)}</p> : null}
      <section className="factory-orders__item" aria-label="Pedido">
        <OrderSummary order={order} />
        {ordered.length > 0 ? (
          <div className="factory-order__actions">
            {ordered.map((action) => (
              <button key={action} type="button" className={`btn btn--small${action === next ? ' btn--primary' : ''}`} onClick={() => { setNotice(null); setOpen(action); }}>
                {FACTORY_ACTIONS[action].button}
              </button>
            ))}
          </div>
        ) : order.status === 'clarification_required' ? <p>Falta que la tienda responda.</p> : null}
      </section>
      {['accepted', 'scheduled', 'in_production', 'ready_to_ship', 'completed'].includes(order.status) ? (
        <FactoryRelease baseUrl={baseUrl} token={token} queryKey={queryKey} order={order} canRelease={canRelease} onOpenEngineering={onOpenEngineering} onReleased={done} />
      ) : null}
      <section className="factory-orders__item factory-order__history" aria-label="Historial y muebles">
        <h3 className="factory-orders__title">Historial</h3>
        <OrderHistory order={order} />
      </section>
      {open !== null ? (
        <FactoryOrderDialog key={open} api={api} token={token} order={order} action={open} onClose={() => setOpen(null)} onDone={done} onStale={done} />
      ) : null}
    </>
  );
}
