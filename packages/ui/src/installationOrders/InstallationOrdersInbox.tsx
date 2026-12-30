/**
 * InstallationOrdersInbox — en el Inicio, las instalaciones que esperan algo
 * nuestro (#457): las que nos encargaron y no contestamos, y las que nos
 * devolvieron. Sin ninguna no ocupa lugar; la mayoría de los talleres no usa esto,
 * así que si no carga lo dice Instalaciones y no el Inicio.
 */
import { useMemo, type ReactNode } from 'react';
import { useQuery, type QueryKey } from '@tanstack/react-query';
import { Hammer } from 'lucide-react';
import { GraneteApiClient, type InstallationOrder } from '@granete/storage';
import { INSTALLATION_ORDERS_REFRESH_MS, installationDays } from './installationOrders';
import '../manufacturingOrders/manufacturingOrders.css';

export interface InstallationOrdersInboxProps {
  readonly baseUrl: string;
  readonly token: string;
  readonly queryKey: QueryKey;
  /** La persona tiene Instalaciones, donde se contesta. */
  readonly canAnswer: boolean;
  readonly onOpenOrder: (orderId: string) => void;
  readonly onOpenProject: (projectId: string) => void;
}

export function InstallationOrdersInbox({ baseUrl, token, queryKey, canAnswer, onOpenOrder, onOpenProject }: InstallationOrdersInboxProps): ReactNode {
  const api = useMemo(() => new GraneteApiClient(baseUrl), [baseUrl]);
  const orders = useQuery({
    queryKey: [...queryKey, 'home'],
    queryFn: ({ signal }) => api.listInstallationOrdersPage(token, { state: 'open' }, signal),
    refetchInterval: INSTALLATION_ORDERS_REFRESH_MS,
  });
  const items = orders.data?.items ?? [];
  const asked = canAnswer ? items.filter((order) => !order.assigns && order.actions.includes('accept')) : [];
  const returned = items.filter((order) => order.status === 'planning' && order.actions.includes('assign'));
  if (asked.length === 0 && returned.length === 0) return null;

  const group = (title: string, list: readonly InstallationOrder[], button: string, text: (order: InstallationOrder) => string, open: (order: InstallationOrder) => void) => list.length === 0 ? null : (
    <>
      <h3 className="dashboard__section-title factory-orders__title">
        <Hammer size={18} aria-hidden /> {title} <span className="status-badge status-badge--warning">{list.length}</span>
      </h3>
      <ul className="factory-orders__list">
        {list.map((order) => (
          <li key={order.id} className="factory-orders__item" aria-label={`Instalación de ${order.project_name}`}>
            <strong>{order.project_name}</strong>
            <p>{text(order)}</p>
            <div className="factory-order__actions">
              <button type="button" className="btn btn--primary btn--small" onClick={() => open(order)}>{button}</button>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
  return (
    <section className="dashboard__section factory-orders" aria-label="Instalaciones entre talleres" data-testid="installation-orders-inbox">
      {group('Te encargaron una instalación', asked, 'Ver y contestar', (order) => `${order.seller.name} · ${installationDays(order) ?? 'sin fecha'}`, (order) => onOpenOrder(order.id))}
      {group('Falta elegir quién instala', returned, 'Elegir quién instala', () => 'El taller que la tenía la devolvió. El motivo está en el historial.', (order) => onOpenProject(order.project_id))}
    </section>
  );
}
