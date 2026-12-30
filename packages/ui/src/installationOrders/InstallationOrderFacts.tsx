/** Lo que se lee de una instalación encargada (#457), en la obra y en la pantalla de quien instala. */
import type { ReactNode } from 'react';
import type { InstallationOrder } from '@granete/storage';
import { INSTALLATION_EVENT, installationDays } from './installationOrders';

export function InstallationOrderFacts({ order }: { readonly order: InstallationOrder }): ReactNode {
  const days = installationDays(order);
  return (
    <dl className="factory-order__facts">
      {order.assigns ? <div><dt>Instala</dt><dd>{order.installs ? 'Nosotros' : order.installer?.name ?? 'Nadie todavía'}</dd></div>
        : <div><dt>Te la encarga</dt><dd>{order.seller.name}</dd></div>}
      {days ? <div><dt>Fecha</dt><dd>{days}</dd></div> : null}
      {order.service_scope ? <div><dt>Qué incluye</dt><dd>{order.service_scope}</dd></div> : null}
    </dl>
  );
}

export function InstallationHistory({ order }: { readonly order: InstallationOrder }): ReactNode {
  return (
    <ol>
      {(order.events ?? []).map((event, index) => (
        <li key={index}>
          <strong>{INSTALLATION_EVENT[event.action]}</strong>{' · '}{new Date(event.at).toLocaleDateString('es')}
          {event.note ? <span>{event.note}</span> : null}
        </li>
      ))}
    </ol>
  );
}
