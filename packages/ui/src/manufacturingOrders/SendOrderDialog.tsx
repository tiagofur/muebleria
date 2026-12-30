/** Mandar la cotización aceptada a la fábrica, o contestarle con ella (#456). */
import { useState, type FormEvent, type ReactNode } from 'react';
import type { GraneteApiClient, ManufacturingOrder, QuoteRevisionDetail } from '@granete/storage';
import { Modal, formatMoneyDisplay, submitBusyLabel } from '../common';
import { orderBlockers, orderError, orderIsStale } from './manufacturingOrders';

export function SendOrderDialog({ api, token, quote, relationshipId, order, onClose, onSent, onStale }: {
  readonly api: GraneteApiClient;
  readonly token: string;
  /** La cotización aceptada de la obra. */
  readonly quote: QuoteRevisionDetail;
  readonly relationshipId: string;
  /** El pedido que se contesta; sin él se manda uno nuevo. */
  readonly order: ManufacturingOrder | null;
  readonly onClose: () => void;
  readonly onSent: (order: ManufacturingOrder) => void;
  /** Otra persona se adelantó. */
  readonly onStale: (message: string) => void;
}): ReactNode {
  const [day, setDay] = useState(order?.current.requested_date ?? '');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const units = quote.items.filter((item) => item.lifecycleStatus === 'active').length;
  const purchase = quote.storePrices?.purchase;
  const blockers = orderBlockers(failure);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFailure(null);
    const body = { quote_revision_id: quote.id, ...(day === '' ? {} : { requested_date: day }), ...(note.trim() === '' ? {} : { note: note.trim() }) };
    try {
      onSent(order === null
        ? await api.submitManufacturingOrder(token, { relationship_id: relationshipId, ...body })
        : await api.respondManufacturingOrder(token, order.id, order.version, body));
    } catch (cause) {
      if (orderIsStale(cause)) onStale(orderError(cause));
      else {
        setFailure(cause);
        setBusy(false);
      }
    }
  };

  return (
    <Modal open onClose={() => { if (!busy) onClose(); }} title={order === null ? 'Enviar a la fábrica' : 'Responder a la fábrica'} dataTestId="send-order-dialog">
      <form className="factory-order-form" onSubmit={(event) => void submit(event)}>
        {order?.last_note ? <p className="pd-alert pd-alert--warning">{order.factory.name} pregunta: {order.last_note}</p> : null}
        <p>
          Se manda <strong>Q{quote.revisionNumber}</strong>, la cotización aceptada: {units === 1 ? '1 mueble' : `${units} muebles`}
          {purchase && purchase.total !== null ? <>, <strong>{formatMoneyDisplay(purchase.total, { currency: purchase.currency })}</strong> de compra{purchase.taxIncluded ? ', con impuesto' : ', sin impuesto'}</> : null}.
        </p>
        <p className="settings-hint">La fábrica ve los muebles y lo que le comprás. No ve lo que le cobrás al cliente.</p>
        <div className="catalog-form__field">
          <label htmlFor="send-order-day">Para cuándo lo querés (opcional)</label>
          <input id="send-order-day" className="input" type="date" value={day} disabled={busy} aria-describedby="send-order-day-hint"
            onChange={(event) => setDay(event.target.value)} />
          <p id="send-order-day-hint" className="settings-hint">Es un pedido tuyo: la fecha la compromete la fábrica.</p>
        </div>
        <div className="catalog-form__field">
          <label htmlFor="send-order-note">{order === null ? 'Nota para la fábrica (opcional)' : 'Tu respuesta'}</label>
          <textarea id="send-order-note" className="input" rows={3} maxLength={1000} required={order !== null} value={note} disabled={busy}
            onChange={(event) => setNote(event.target.value)} />
        </div>
        {failure !== null ? (
          <div role="alert" className="factory-order__error">
            <p>{orderError(failure)}</p>
            {blockers.length > 0 ? <ul>{blockers.map((item) => <li key={item.id}>{item.text}</li>)}</ul> : null}
          </div>
        ) : null}
        <div className="factory-order-form__buttons">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Volver</button>
          <button type="submit" className="btn btn--primary" disabled={busy || (order !== null && note.trim() === '')}>
            {submitBusyLabel(busy, order === null ? 'Enviar pedido' : 'Reenviar pedido', 'Enviando…')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
