/** Cancelar un pedido a la fábrica, diciendo por qué (#456). */
import { useState, type FormEvent, type ReactNode } from 'react';
import type { GraneteApiClient, ManufacturingOrder } from '@granete/storage';
import { Modal, submitBusyLabel } from '../common';
import { orderError, orderIsStale } from './manufacturingOrders';

export function CancelOrderDialog({ api, token, order, onClose, onCancelled, onStale }: {
  readonly api: GraneteApiClient;
  readonly token: string;
  readonly order: ManufacturingOrder;
  readonly onClose: () => void;
  readonly onCancelled: () => void;
  readonly onStale: (message: string) => void;
}): ReactNode {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.cancelManufacturingOrder(token, order.id, order.version, { note: note.trim() });
      onCancelled();
    } catch (cause) {
      if (orderIsStale(cause)) onStale(orderError(cause));
      else {
        setError(orderError(cause));
        setBusy(false);
      }
    }
  };

  return (
    <Modal open onClose={() => { if (!busy) onClose(); }} title="Cancelar el pedido" dataTestId="cancel-order-dialog">
      <form className="factory-order-form" onSubmit={(event) => void submit(event)}>
        <p>Se cancela el pedido de {order.project_name}. No se puede deshacer, pero la obra puede mandar otro.</p>
        <div className="catalog-form__field">
          <label htmlFor="cancel-order-note">Por qué</label>
          <textarea id="cancel-order-note" className="input" rows={3} maxLength={1000} required value={note} disabled={busy}
            onChange={(event) => setNote(event.target.value)} />
        </div>
        {error ? <p role="alert" className="factory-order__error">{error}</p> : null}
        <div className="factory-order-form__buttons">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Volver</button>
          <button type="submit" className="btn btn--primary" disabled={busy || note.trim() === ''}>{submitBusyLabel(busy, 'Cancelar pedido', 'Cancelando…')}</button>
        </div>
      </form>
    </Modal>
  );
}
