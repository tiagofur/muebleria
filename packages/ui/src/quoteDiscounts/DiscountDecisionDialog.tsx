/** Aprobar, rechazar o retirar un pedido de descuento (#455). Decide el servidor. */
import { useState, type FormEvent, type ReactNode } from 'react';
import type { GraneteApiClient, QuoteDiscountRequest } from '@granete/storage';
import { Modal, formatMoneyDisplay, submitBusyLabel } from '../common';
import { discountError, discountIsStale, percentLabel } from './quoteDiscounts';

export type DiscountDecision = 'approve' | 'reject' | 'cancel';

const TEXTS = {
  approve: { title: 'Aprobar el descuento', submit: 'Aprobar', busy: 'Aprobando…', note: 'Comentario (opcional)' },
  reject: { title: 'Rechazar el descuento', submit: 'Rechazar', busy: 'Rechazando…', note: 'Por qué no' },
  cancel: { title: 'Retirar el pedido', submit: 'Retirar pedido', busy: 'Retirando…', note: 'Comentario (opcional)' },
} as const;

export function DiscountDecisionDialog({ api, token, request, decision, onClose, onDecided, onStale }: {
  readonly api: GraneteApiClient;
  readonly token: string;
  readonly request: QuoteDiscountRequest;
  readonly decision: DiscountDecision;
  readonly onClose: () => void;
  readonly onDecided: (request: QuoteDiscountRequest) => void;
  /** Otra persona se adelantó o hay una cotización más nueva. */
  readonly onStale: (message: string) => void;
}): ReactNode {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const texts = TEXTS[decision];
  const money = (value: number) => formatMoneyDisplay(value, { currency: request.currency });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const body = note.trim() === '' ? {} : { note: note.trim() };
    try {
      const decided = decision === 'approve' ? await api.approveQuoteDiscount(token, request.id, body)
        : decision === 'reject' ? await api.rejectQuoteDiscount(token, request.id, body)
          : await api.cancelQuoteDiscount(token, request.id, body);
      onDecided(decided);
    } catch (cause) {
      if (discountIsStale(cause)) onStale(discountError(cause));
      else {
        setError(discountError(cause));
        setBusy(false);
      }
    }
  };

  return (
    <Modal open onClose={() => { if (!busy) onClose(); }} title={texts.title} dataTestId="discount-decision-dialog">
      <form className="quote-discount-form" onSubmit={(event) => void submit(event)}>
        <p>
          <strong>{percentLabel(request.discountPercent)}</strong> en {request.projectName}, Q{request.revisionNumber}:
          de {money(request.currentTotal)} a <strong>{money(request.total)}</strong>.
        </p>
        {decision === 'approve' ? (
          <p className="settings-hint">Se crea la cotización con el descuento, en borrador. Hay que publicarla para mandarla al cliente.</p>
        ) : null}
        <div className="catalog-form__field">
          <label htmlFor="discount-decision-note">{texts.note}</label>
          <textarea id="discount-decision-note" className="input" rows={3} maxLength={500} required={decision === 'reject'} value={note}
            onChange={(event) => setNote(event.target.value)} />
        </div>
        {error ? <p role="alert" className="quote-discounts__error">{error}</p> : null}
        <div className="quote-discount-form__buttons">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Volver</button>
          <button type="submit" className="btn btn--primary" disabled={busy || (decision === 'reject' && note.trim() === '')}>
            {submitBusyLabel(busy, texts.submit, texts.busy)}
          </button>
        </div>
      </form>
    </Modal>
  );
}
