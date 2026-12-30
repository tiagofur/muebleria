/**
 * Dar un descuento a una cotización (#455). El servidor dice cuánto queda y si
 * alcanza el límite de la persona; lo que pasa de ahí queda pedido.
 */
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { GraneteApiClient, QuoteDiscountResult, QuoteDiscountTerms } from '@granete/storage';
import { Modal, formatMoneyDisplay, submitBusyLabel } from '../common';
import { discountError, percentLabel } from './quoteDiscounts';

export function QuoteDiscountDialog({ api, token, projectId, quoteRevisionId, revisionNumber, remove, onClose, onDone }: {
  readonly api: GraneteApiClient;
  readonly token: string;
  readonly projectId: string;
  readonly quoteRevisionId: string;
  readonly revisionNumber: number;
  /** Quitar el descuento que ya tiene. */
  readonly remove: boolean;
  readonly onClose: () => void;
  readonly onDone: (result: QuoteDiscountResult) => void;
}): ReactNode {
  const [percent, setPercent] = useState('');
  const [reason, setReason] = useState('');
  const [terms, setTerms] = useState<QuoteDiscountTerms | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (command: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await command();
    } catch (cause) {
      setError(discountError(cause));
    } finally {
      setBusy(false);
    }
  };
  const preview = (discountPercent: number) =>
    run(async () => setTerms(await api.previewProjectQuoteDiscount(token, projectId, quoteRevisionId, { discountPercent })));

  // Quitarlo no necesita ningún número: el total se muestra al abrir.
  const started = useRef(false);
  useEffect(() => {
    if (!remove || started.current) return;
    started.current = true;
    void preview(0);
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (terms === null) {
      if (!remove && percent.trim() === '') return;
      void preview(remove ? 0 : Number(percent));
      return;
    }
    void run(async () => onDone(await api.discountProjectQuote(token, projectId, quoteRevisionId, {
      discountPercent: terms.discountPercent, ...(reason.trim() === '' ? {} : { reason: reason.trim() }),
    })));
  };

  const money = (value: number) => formatMoneyDisplay(value, { currency: terms?.currency });
  const asks = terms?.needsApproval === true;
  return (
    <Modal open onClose={() => { if (!busy) onClose(); }} title={remove ? 'Quitar el descuento' : `Descuento para Q${revisionNumber}`} dataTestId="quote-discount-dialog">
      <form className="quote-discount-form" onSubmit={submit}>
        {remove ? null : (
          <div className="catalog-form__field">
            <label htmlFor="quote-discount-percent">Descuento sobre los muebles (%)</label>
            <input id="quote-discount-percent" className="input" type="number" inputMode="decimal" required min={0.01} max={99.99} step={0.01} value={percent} disabled={busy}
              onChange={(event) => { setPercent(event.target.value); setTerms(null); }} aria-describedby="quote-discount-percent-hint" />
            <p id="quote-discount-percent-hint" className="settings-hint">Reemplaza al que tenga la cotización. La mano de obra fija no lleva descuento.</p>
          </div>
        )}
        {terms ? (
          <>
            <dl className="quote-discount-form__totals" data-testid="quote-discount-terms">
              <div><dt>Ahora</dt><dd>{money(terms.currentTotal)}</dd></div>
              {terms.fullTotal !== terms.currentTotal && terms.fullTotal !== terms.total ? <div><dt>Sin descuento</dt><dd>{money(terms.fullTotal)}</dd></div> : null}
              <div><dt>{remove ? 'Sin el descuento' : `Con ${percentLabel(terms.discountPercent)}`}</dt><dd><strong>{money(terms.total)}</strong></dd></div>
            </dl>
            <p className={asks ? 'pd-alert pd-alert--warning' : 'settings-hint'} role="status">
              {asks
                ? `Podés dar hasta ${percentLabel(terms.limitPercent)} sin pedir permiso. Este lo tiene que aprobar otra persona de la tienda.`
                : 'Se crea una cotización nueva en borrador. La actual no se modifica.'}
            </p>
            {remove ? null : (
              <div className="catalog-form__field">
                <label htmlFor="quote-discount-reason">{asks ? 'Motivo' : 'Motivo (opcional)'}</label>
                <textarea id="quote-discount-reason" className="input" rows={3} maxLength={500} required={asks} value={reason} disabled={busy}
                  onChange={(event) => setReason(event.target.value)} />
              </div>
            )}
          </>
        ) : null}
        {error ? <p role="alert" className="quote-discounts__error">{error}</p> : null}
        <div className="quote-discount-form__buttons">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancelar</button>
          <button type="submit" className="btn btn--primary" disabled={busy || (asks && reason.trim() === '')}>
            {terms === null ? submitBusyLabel(busy, 'Calcular', 'Calculando…')
              : asks ? submitBusyLabel(busy, 'Pedir aprobación', 'Enviando…')
                : submitBusyLabel(busy, remove ? 'Quitar descuento' : 'Aplicar descuento', 'Guardando…')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
