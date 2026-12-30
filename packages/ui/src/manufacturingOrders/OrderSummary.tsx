/** Lo que los dos talleres leen de un pedido (#456), dicho para quien mira. */
import type { ReactNode } from 'react';
import type { ManufacturingOrder, ManufacturingOrderAction } from '@granete/storage';
import { formatMoneyDisplay } from '../common';
import { ORDER_STATUS, orderDay, orderIsOver, orderPartyName } from './manufacturingOrders';

export function OrderSummary({ order }: { readonly order: ManufacturingOrder }): ReactNode {
  const { current } = order;
  const store = order.side === 'store';
  const last = order.events?.at(-1);
  return (
    <>
      <dl className="factory-order__facts">
        <div><dt>{store ? 'Fábrica' : 'Tienda'}</dt><dd>{store ? order.factory.name : order.store.name}</dd></div>
        <div><dt>Cotización</dt><dd>Q{current.quote_revision_number}</dd></div>
        {current.total !== undefined ? (
          <div><dt>{store ? 'Compra' : 'Te compran por'}</dt><dd>{formatMoneyDisplay(current.total, { currency: current.currency })}{current.tax_included ? ' con impuesto' : ' sin impuesto'}</dd></div>
        ) : null}
        {current.requested_date ? <div><dt>{store ? 'La pediste para' : 'La piden para'}</dt><dd>{orderDay(current.requested_date)}</dd></div> : null}
        {order.committed_date ? <div><dt>{store ? 'La fábrica se comprometió para' : 'Te comprometiste para'}</dt><dd><strong>{orderDay(order.committed_date)}</strong></dd></div> : null}
      </dl>
      {order.last_note ? (
        <p className={store && order.status === 'clarification_required' ? 'pd-alert pd-alert--warning' : 'pr-panel__hint'}>
          {orderPartyName(order, last?.by ?? 'store')}: {order.last_note}
        </p>
      ) : null}
      {order.quote_replaced && !orderIsOver(order) ? <p className="pr-panel__hint">{replaced(order)}</p> : null}
      {store && !order.progress_shared && order.status === 'accepted' ? (
        <p className="pr-panel__hint">El avance no se ve acá porque el vínculo con la fábrica no incluye «Ver el avance de sus obras».</p>
      ) : null}
      {!store && !order.progress_shared && !orderIsOver(order) && order.actions.some((action) => AFTER_ACCEPTING.includes(action)) ? (
        <p className="pr-panel__hint">La tienda no ve la fecha ni el avance: el vínculo no incluye «Ver el avance de sus obras».</p>
      ) : null}
    </>
  );
}

const AFTER_ACCEPTING: readonly ManufacturingOrderAction[] = ['schedule', 'reschedule', 'start_production', 'mark_ready', 'complete'];

function replaced(order: ManufacturingOrder): string {
  const sent = `Q${order.current.quote_revision_number}`;
  if (order.side === 'factory') {
    return order.status === 'factory_review'
      ? `La tienda aceptó otra cotización después de enviar ${sent}. Pedile una aclaración para que te mande la nueva.`
      : `La tienda aceptó otra cotización después de enviarlo. El pedido sigue con ${sent}.`;
  }
  return order.status === 'clarification_required' ? 'Aceptaste otra cotización después de enviarlo. Al responder se manda la nueva.'
    : `Aceptaste otra cotización después de enviarlo. El pedido sigue con ${sent}.`;
}

export function OrderHistory({ order }: { readonly order: ManufacturingOrder }): ReactNode {
  return (
    <>
      <ol>
        {(order.events ?? []).map((event, index) => (
          <li key={index}>
            <strong>{event.from_status === event.to_status ? 'Cambio de fecha' : ORDER_STATUS[event.to_status].label}</strong>
            {' · '}{orderPartyName(order, event.by)}{' · '}{new Date(event.at).toLocaleDateString('es')}
            {event.committed_date ? <span>Para el {orderDay(event.committed_date)}</span> : null}
            {event.note ? <span>{event.note}</span> : null}
          </li>
        ))}
      </ol>
      <p className="factory-order__units">Muebles</p>
      <OrderUnits order={order} />
    </>
  );
}

export function OrderUnits({ order }: { readonly order: ManufacturingOrder }): ReactNode {
  const { current } = order;
  return (
    <ul>
      {current.items.map((item) => (
        <li key={item.furniture_instance_id}>
          {item.product_name} ({item.product_code}){item.price !== undefined ? ` · ${formatMoneyDisplay(item.price, { currency: current.currency })}` : ''}
        </li>
      ))}
    </ul>
  );
}
