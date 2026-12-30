/** Cada paso de la fábrica sobre un pedido (#456). Decide el servidor. */
import { useState, type FormEvent, type ReactNode } from 'react';
import { localIsoDate } from '@granete/domain';
import type { GraneteApiClient, ManufacturingOrder, ManufacturingOrderAction } from '@granete/storage';
import { Modal, submitBusyLabel } from '../common';
import { orderDay, orderError, orderIsStale } from './manufacturingOrders';

export type FactoryOrderAction = Exclude<ManufacturingOrderAction, 'respond'>;

type Texts = {
  readonly button: string;
  readonly title: string;
  readonly busy: string;
  readonly done: string;
  readonly hint: string;
  readonly note: string;
  readonly needsNote?: boolean;
  readonly needsDate?: boolean;
};

const OPTIONAL = 'Nota para la tienda (opcional)';

export const FACTORY_ACTIONS: Record<FactoryOrderAction, Texts> = {
  start_review: { button: 'Empezar a revisar', title: 'Empezar a revisar', busy: 'Guardando…', done: 'Empezaste a revisar el pedido.', note: OPTIONAL,
    hint: 'La tienda ve que lo estás revisando. Todavía puede cancelarlo.' },
  accept: { button: 'Aceptar', title: 'Aceptar el pedido', busy: 'Aceptando…', done: 'Aceptaste el pedido. Falta ponerle fecha.', note: OPTIONAL,
    hint: 'La tienda ya no lo puede cancelar. No libera nada a producción: eso se hace después, desde este mismo pedido.' },
  request_clarification: { button: 'Pedir aclaración', title: 'Pedir una aclaración', busy: 'Enviando…', done: 'Le preguntaste a la tienda.', note: 'Qué necesitás saber', needsNote: true,
    hint: 'El pedido vuelve a la tienda hasta que responda.' },
  reject: { button: 'Rechazar', title: 'Rechazar el pedido', busy: 'Rechazando…', done: 'Rechazaste el pedido.', note: 'Por qué no', needsNote: true,
    hint: 'No se puede deshacer. La tienda puede mandar otro.' },
  schedule: { button: 'Poner fecha', title: 'Comprometer una fecha', busy: 'Guardando…', done: 'Le pusiste fecha al pedido.', note: OPTIONAL, needsDate: true,
    hint: 'Es el día en que el pedido va a estar listo.' },
  reschedule: { button: 'Cambiar fecha', title: 'Cambiar la fecha comprometida', busy: 'Guardando…', done: 'Cambiaste la fecha.', note: 'Por qué cambia', needsNote: true, needsDate: true,
    hint: 'La fecha anterior queda en el historial.' },
  start_production: { button: 'Marcar en producción', title: 'Marcar en producción', busy: 'Guardando…', done: 'El pedido está en producción.', note: OPTIONAL,
    hint: 'Desde acá el pedido ya no se puede cancelar. No libera la obra: eso es aparte.' },
  mark_ready: { button: 'Marcar listo', title: 'Marcar listo para entregar', busy: 'Guardando…', done: 'El pedido está listo para entregar.', note: OPTIONAL,
    hint: 'Los muebles están terminados y esperan la entrega.' },
  complete: { button: 'Completar', title: 'Completar el pedido', busy: 'Guardando…', done: 'Completaste el pedido.', note: OPTIONAL,
    hint: 'La tienda ya tiene sus muebles. No se puede deshacer.' },
  cancel: { button: 'Cancelar pedido', title: 'Cancelar el pedido', busy: 'Cancelando…', done: 'Cancelaste el pedido.', note: 'Por qué', needsNote: true,
    hint: 'No se puede deshacer. La tienda puede mandar otro.' },
};

function run(api: GraneteApiClient, token: string, order: ManufacturingOrder, action: FactoryOrderAction, note: string, day: string): Promise<ManufacturingOrder> {
  const body = note === '' ? {} : { note };
  const dated = { ...body, committed_date: day };
  switch (action) {
    case 'start_review': return api.startManufacturingOrderReview(token, order.id, order.version, body);
    case 'accept': return api.acceptManufacturingOrder(token, order.id, order.version, body);
    case 'request_clarification': return api.requestManufacturingOrderClarification(token, order.id, order.version, body);
    case 'reject': return api.rejectManufacturingOrder(token, order.id, order.version, body);
    case 'schedule': return api.scheduleManufacturingOrder(token, order.id, order.version, dated);
    case 'reschedule': return api.rescheduleManufacturingOrder(token, order.id, order.version, dated);
    case 'start_production': return api.startManufacturingOrderProduction(token, order.id, order.version, body);
    case 'mark_ready': return api.markManufacturingOrderReady(token, order.id, order.version, body);
    case 'complete': return api.completeManufacturingOrder(token, order.id, order.version, body);
    case 'cancel': return api.cancelManufacturingOrder(token, order.id, order.version, body);
  }
}

export function FactoryOrderDialog({ api, token, order, action, onClose, onDone, onStale }: {
  readonly api: GraneteApiClient;
  readonly token: string;
  readonly order: ManufacturingOrder;
  readonly action: FactoryOrderAction;
  readonly onClose: () => void;
  readonly onDone: (message: string) => void;
  /** La tienda u otra persona se adelantó. */
  readonly onStale: (message: string) => void;
}): ReactNode {
  const texts = FACTORY_ACTIONS[action];
  const today = localIsoDate(new Date());
  const asked = order.current.requested_date ?? '';
  const [day, setDay] = useState(action === 'schedule' && asked >= today ? asked : '');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const incomplete = (texts.needsNote === true && note.trim() === '') || (texts.needsDate === true && (day === '' || day === order.committed_date));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || incomplete) return;
    setBusy(true);
    setError(null);
    try {
      await run(api, token, order, action, note.trim(), day);
      onDone(texts.done);
    } catch (cause) {
      if (orderIsStale(cause)) onStale(orderError(cause));
      else {
        setError(orderError(cause));
        setBusy(false);
      }
    }
  };

  return (
    <Modal open onClose={() => { if (!busy) onClose(); }} title={texts.title} dataTestId="factory-order-dialog">
      <form className="factory-order-form" onSubmit={(event) => void submit(event)}>
        <p><strong>{order.project_name}</strong>, de {order.store.name}. {texts.hint}</p>
        {texts.needsDate ? (
          <div className="catalog-form__field">
            <label htmlFor="factory-order-day">Fecha comprometida</label>
            <input id="factory-order-day" className="input" type="date" required min={today} value={day} disabled={busy} aria-describedby="factory-order-day-hint"
              onChange={(event) => setDay(event.target.value)} />
            <p id="factory-order-day-hint" className="settings-hint">
              {order.committed_date ? `Ahora es el ${orderDay(order.committed_date)}.` : asked ? `La tienda lo pidió para el ${orderDay(asked)}.` : 'La tienda no pidió una fecha.'}
            </p>
          </div>
        ) : null}
        <div className="catalog-form__field">
          <label htmlFor="factory-order-note">{texts.note}</label>
          <textarea id="factory-order-note" className="input" rows={3} maxLength={1000} required={texts.needsNote === true} value={note} disabled={busy}
            aria-describedby="factory-order-note-hint" onChange={(event) => setNote(event.target.value)} />
          <p id="factory-order-note-hint" className="settings-hint">La tienda lo lee.</p>
        </div>
        {error ? <p role="alert" className="factory-order__error">{error}</p> : null}
        <div className="factory-order-form__buttons">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Volver</button>
          <button type="submit" className="btn btn--primary" disabled={busy || incomplete}>{submitBusyLabel(busy, texts.button, texts.busy)}</button>
        </div>
      </form>
    </Modal>
  );
}
