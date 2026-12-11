/**
 * #1691 — Obra › «Avisos al cliente».
 *
 * A real milestone (every unit packed; the installation scheduled) prepares a
 * pending notice on the server. The seller sees it already written and sends
 * it by email with one click, or prepares it for WhatsApp (fase 2) and
 * confirms «Ya lo envié», or dismisses it. Every action is idempotent per
 * notice; «Enviado» means the mail server accepted it, or the seller
 * confirmed the WhatsApp.
 */
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { GraneteApiClient, GraneteApiError, type CustomerNotice } from '@granete/storage';
import {
  formatNoticeInstant,
  isOpenNotice,
  isStaleQueuedNotice,
  noticeFact,
  noticeStatusLabel,
  noticeTitle,
  useCustomerNoticesQuery,
} from './customerNoticesQuery';
import './customerNotices.css';

export interface CustomerNoticesPanelProps {
  readonly baseUrl: string;
  readonly token: string;
  readonly projectId: string;
  /** Session/tenant-scoped key shared with the tab counter. */
  readonly queryKey: QueryKey;
  /** Opens Ajustes (only for roles that may change the workshop's notices). */
  readonly onOpenSettings?: () => void;
}

function newIntentKey(prefix: string): string {
  const id = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${id}`;
}

function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof GraneteApiError) {
    if (err.status === 403) return 'No tenés permiso para avisar a este cliente.';
    if (err.status === 404) return 'El aviso ya no está disponible.';
    if (err.message) return err.message;
  }
  return fallback;
}

interface PendingCardProps {
  readonly notice: CustomerNotice;
  /** Why an email cannot go now (null = it can). */
  readonly emailBlocked: string | null;
  /** Why a WhatsApp cannot be prepared now (null = it can). */
  readonly whatsappBlocked: string | null;
  readonly busy: boolean;
  readonly sending: boolean;
  readonly preparing: boolean;
  readonly onSend: () => void;
  readonly onPrepareWhatsApp: () => void;
  readonly onConfirmWhatsApp: () => void;
  readonly onDismiss: () => void;
  /** The card's main action, for focus after another card closes. */
  readonly actionRef: (el: HTMLElement | null) => void;
}

function PendingCard({
  notice,
  emailBlocked,
  whatsappBlocked,
  busy,
  sending,
  preparing,
  onSend,
  onPrepareWhatsApp,
  onConfirmWhatsApp,
  onDismiss,
  actionRef,
}: PendingCardProps): ReactNode {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const prepared = notice.status === 'prepared' && notice.whatsapp ? notice.whatsapp : null;
  // One primary per card: «Ya lo envié» once prepared; otherwise email,
  // unless only WhatsApp can go.
  const whatsappPrimary = !prepared && Boolean(emailBlocked) && !whatsappBlocked;
  const describedBy = (blocked: string | null, suffix: string) => (blocked ? `${id}-${suffix}` : undefined);

  const emailButton = (primary: boolean) => (
    <button
      ref={primary ? actionRef : undefined}
      type="button"
      className={`btn ${primary ? 'btn--primary' : prepared ? 'btn--ghost' : 'btn--secondary'} btn--small`}
      disabled={Boolean(emailBlocked) || busy}
      aria-describedby={describedBy(emailBlocked, 'email-blocked')}
      onClick={onSend}
      data-testid="customer-notice-send"
    >
      {sending ? 'Enviando…' : 'Enviar por email'}
    </button>
  );

  return (
    <li className="customer-notices__card" data-testid={`customer-notice-pending-${notice.milestone}`}>
      <div className="customer-notices__card-head">
        <h5 className="customer-notices__card-title">{noticeTitle(notice)}</h5>
        <span className="customer-notices__muted">{noticeFact(notice)}</span>
      </div>
      {prepared ? (
        <div className="customer-notices__whatsapp" data-testid="customer-notice-whatsapp">
          <p className="customer-notices__muted">Mensaje de WhatsApp preparado para {notice.recipient}:</p>
          <blockquote className="customer-notices__message">{prepared.message}</blockquote>
          <p className="customer-notices__muted">
            Abrí WhatsApp y envialo. Después confirmá acá: hasta entonces el aviso no figura como enviado.
          </p>
        </div>
      ) : (
        <>
          <button
            type="button"
            className="btn btn--ghost btn--small customer-notices__toggle"
            aria-expanded={open}
            aria-controls={`${id}-email`}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? 'Ocultar el mensaje' : 'Ver el mensaje'}
          </button>
          {open && notice.email ? (
            <div id={`${id}-email`} className="customer-notices__email" data-testid="customer-notice-email">
              <p className="customer-notices__email-subject">{notice.email.subject}</p>
              <p className="customer-notices__email-body">{notice.email.body}</p>
            </div>
          ) : null}
        </>
      )}
      {confirming ? (
        <div className="customer-notices__confirm" role="group" aria-label="Confirmar descarte">
          <span>¿Descartar este aviso? No se va a enviar.</span>
          <div className="customer-notices__actions">
            <button type="button" className="btn btn--danger btn--small" disabled={busy} onClick={onDismiss}>
              Descartar aviso
            </button>
            <button type="button" className="btn btn--ghost btn--small" onClick={() => setConfirming(false)}>
              Cancelar
            </button>
          </div>
        </div>
      ) : prepared ? (
        <div className="customer-notices__actions">
          {prepared.url ? (
            <a
              className="btn btn--secondary btn--small"
              href={prepared.url}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="customer-notice-open-whatsapp"
            >
              Abrir WhatsApp
            </a>
          ) : null}
          <button
            ref={actionRef}
            type="button"
            className="btn btn--primary btn--small"
            disabled={busy}
            onClick={onConfirmWhatsApp}
            data-testid="customer-notice-confirm-whatsapp"
          >
            Ya lo envié
          </button>
          {emailButton(false)}
          <button
            type="button"
            className="btn btn--ghost btn--small"
            disabled={busy}
            onClick={() => setConfirming(true)}
            data-testid="customer-notice-dismiss"
          >
            Descartar
          </button>
        </div>
      ) : (
        <div className="customer-notices__actions">
          {emailButton(!whatsappPrimary)}
          <button
            ref={whatsappPrimary ? actionRef : undefined}
            type="button"
            className={`btn ${whatsappPrimary ? 'btn--primary' : 'btn--secondary'} btn--small`}
            disabled={Boolean(whatsappBlocked) || busy}
            aria-describedby={describedBy(whatsappBlocked, 'whatsapp-blocked')}
            onClick={onPrepareWhatsApp}
            data-testid="customer-notice-prepare-whatsapp"
          >
            {preparing ? 'Preparando…' : 'Preparar WhatsApp'}
          </button>
          <button
            type="button"
            className="btn btn--ghost btn--small"
            disabled={busy}
            onClick={() => setConfirming(true)}
            data-testid="customer-notice-dismiss"
          >
            Descartar
          </button>
        </div>
      )}
      {emailBlocked ? (
        <p id={`${id}-email-blocked`} className="customer-notices__muted" data-testid="customer-notice-send-blocked">
          Email: {emailBlocked}
        </p>
      ) : null}
      {whatsappBlocked && !prepared ? (
        <p id={`${id}-whatsapp-blocked`} className="customer-notices__muted" data-testid="customer-notice-whatsapp-blocked">
          WhatsApp: {whatsappBlocked}
        </p>
      ) : null}
    </li>
  );
}

export function CustomerNoticesPanel({ baseUrl, token, projectId, queryKey, onOpenSettings }: CustomerNoticesPanelProps): ReactNode {
  const api = useMemo(() => new GraneteApiClient(baseUrl), [baseUrl]);
  const queryClient = useQueryClient();
  const query = useCustomerNoticesQuery(api, token, projectId, queryKey);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmingOff, setConfirmingOff] = useState(false);
  const intentKeys = useRef(new Map<string, string>());
  const actionRefs = useRef(new Map<string, HTMLElement>());
  const historyTitle = useRef<HTMLHeadingElement>(null);
  // After an action: focus the next open card, or the same card's next step.
  const focusAfter = useRef<{ readonly kind: 'next' } | { readonly kind: 'same'; readonly id: string } | null>(null);
  const switchId = useId();

  // An Idempotency-Key belongs to ONE intent on ONE notice: a lost response
  // retried replays it; a definitive refusal starts a new intent.
  const intentFor = (action: string, noticeId: string) => {
    const k = `${action}:${noticeId}`;
    let key = intentKeys.current.get(k);
    if (!key) {
      key = newIntentKey(`customer-notice-${action}`);
      intentKeys.current.set(k, key);
    }
    return key;
  };
  const settle = (action: string, noticeId: string, err?: unknown) => {
    const keep = err !== undefined && (!(err instanceof GraneteApiError) || err.status >= 500);
    if (!keep) intentKeys.current.delete(`${action}:${noticeId}`);
  };
  const refresh = () => queryClient.invalidateQueries({ queryKey });

  const send = useMutation({
    mutationFn: (noticeId: string) => api.sendProjectCustomerNotice(token, projectId, noticeId, intentFor('send', noticeId)),
    onSuccess: async (sent, noticeId) => {
      settle('send', noticeId);
      setError(null);
      setNotice(`Aviso en cola para ${sent.recipient ?? 'el cliente'}. Figura «Enviado» cuando el servidor de correo lo acepte.`);
      focusAfter.current = { kind: 'next' };
      await refresh();
    },
    onError: async (err, noticeId) => {
      settle('send', noticeId, err);
      setNotice(null);
      setError(errorMessage(err, 'No se pudo enviar el aviso. Revisá tu conexión e intentá de nuevo.'));
      // A conflict means the notice or its milestone changed: show the truth.
      if (err instanceof GraneteApiError && err.status === 409) await refresh();
    },
  });

  const dismiss = useMutation({
    mutationFn: (noticeId: string) => api.dismissProjectCustomerNotice(token, projectId, noticeId, intentFor('dismiss', noticeId)),
    onSuccess: async (_d, noticeId) => {
      settle('dismiss', noticeId);
      setError(null);
      setNotice('Aviso descartado. Queda en el historial.');
      focusAfter.current = { kind: 'next' };
      await refresh();
    },
    onError: async (err, noticeId) => {
      settle('dismiss', noticeId, err);
      setNotice(null);
      setError(errorMessage(err, 'No se pudo descartar el aviso.'));
      if (err instanceof GraneteApiError && err.status === 409) await refresh();
    },
  });

  const prepareWhatsApp = useMutation({
    mutationFn: (noticeId: string) =>
      api.prepareProjectCustomerNoticeWhatsApp(token, projectId, noticeId, intentFor('prepare-whatsapp', noticeId)),
    onSuccess: async (_p, noticeId) => {
      settle('prepare-whatsapp', noticeId);
      setError(null);
      setNotice('Mensaje de WhatsApp preparado. Abrí WhatsApp, envialo y confirmá con «Ya lo envié».');
      focusAfter.current = { kind: 'same', id: noticeId };
      await refresh();
    },
    onError: async (err, noticeId) => {
      settle('prepare-whatsapp', noticeId, err);
      setNotice(null);
      setError(errorMessage(err, 'No se pudo preparar el mensaje de WhatsApp.'));
      if (err instanceof GraneteApiError && err.status === 409) await refresh();
    },
  });

  const confirmWhatsApp = useMutation({
    mutationFn: (noticeId: string) =>
      api.confirmProjectCustomerNoticeWhatsApp(token, projectId, noticeId, intentFor('confirm-whatsapp', noticeId)),
    onSuccess: async (sent, noticeId) => {
      settle('confirm-whatsapp', noticeId);
      setError(null);
      setNotice(`Aviso por WhatsApp a ${sent.recipient ?? 'el cliente'} confirmado como enviado.`);
      focusAfter.current = { kind: 'next' };
      await refresh();
    },
    onError: async (err, noticeId) => {
      settle('confirm-whatsapp', noticeId, err);
      setNotice(null);
      setError(errorMessage(err, 'No se pudo confirmar el envío por WhatsApp.'));
      if (err instanceof GraneteApiError && err.status === 409) await refresh();
    },
  });

  const preference = useMutation({
    mutationFn: (enabled: boolean) => api.setProjectCustomerNoticePreference(token, projectId, { enabled }),
    onSuccess: (list, enabled) => {
      queryClient.setQueryData(queryKey, list);
      setConfirmingOff(false);
      setError(null);
      setNotice(enabled ? 'Se va a avisar a este cliente en los próximos hitos.' : 'No se va a avisar a este cliente. Los avisos pendientes se descartaron.');
    },
    onError: (err) => setError(errorMessage(err, 'No se pudo cambiar la preferencia de la obra.')),
  });

  const items = query.data?.items;
  const pending = useMemo(() => (items ?? []).filter(isOpenNotice), [items]);
  const history = useMemo(() => (items ?? []).filter((n) => !isOpenNotice(n)), [items]);

  // After an action: the same card's next step (prepared → «Ya lo envié»),
  // else the next open card, else the history title.
  useEffect(() => {
    const target = focusAfter.current;
    if (!target || !items) return;
    focusAfter.current = null;
    const usable = (el: HTMLElement | null | undefined) =>
      el && !(el instanceof HTMLButtonElement && el.disabled) ? el : null;
    const same = target.kind === 'same' ? usable(actionRefs.current.get(target.id)) : null;
    const next = same ?? (pending[0] ? usable(actionRefs.current.get(pending[0].id)) : null);
    if (next) next.focus();
    else historyTitle.current?.focus();
  }, [items, pending]);

  if (query.isPending) {
    return (
      <div className="customer-notices" data-testid="customer-notices-panel" aria-busy="true">
        <p className="customer-notices__muted">Cargando avisos…</p>
      </div>
    );
  }
  if (query.isError && !query.data) {
    const forbidden = query.error instanceof GraneteApiError && query.error.status === 403;
    const gone = query.error instanceof GraneteApiError && query.error.status === 404;
    return (
      <div className="customer-notices" data-testid="customer-notices-panel">
        <p className="customer-notices__error" role="alert">
          {forbidden
            ? 'Sólo la organización que le vende al cliente le envía los avisos.'
            : gone
              ? 'La obra ya no está disponible.'
              : 'No se pudieron cargar los avisos.'}
        </p>
        {!forbidden && !gone ? (
          <button type="button" className="btn btn--ghost btn--small" onClick={() => void query.refetch()}>
            Reintentar
          </button>
        ) : null}
      </div>
    );
  }

  const list = query.data!;
  const now = Date.now();
  const busy = send.isPending || dismiss.isPending || preference.isPending || prepareWhatsApp.isPending || confirmWhatsApp.isPending;
  const sendBlocked = !list.emailDeliveryAvailable
    ? 'Este servidor todavía no envía correos.'
    : !list.customerEmailAvailable
      ? 'El cliente no tiene email guardado. Agregalo en Clientes.'
      : null;
  const whatsappBlocked = list.customerWhatsappAvailable
    ? null
    : list.customerPhone
      ? 'El teléfono del cliente no tiene código de país (por ejemplo +52 …). Corregilo en Clientes.'
      : 'El cliente no tiene teléfono guardado. Agregalo en Clientes.';

  return (
    <div className="customer-notices" data-testid="customer-notices-panel">
      {query.isError ? (
        <p className="customer-notices__warning" role="status">
          No se pudo actualizar. Se muestran los últimos datos.
        </p>
      ) : null}

      {!list.organizationEnabled ? (
        <div className="customer-notices__info" data-testid="customer-notices-org-off">
          <span>Los avisos al cliente están apagados para el taller.</span>
          {onOpenSettings ? (
            <button type="button" className="btn btn--ghost btn--small" onClick={onOpenSettings}>
              Activarlos en Ajustes
            </button>
          ) : null}
        </div>
      ) : (
        <div className="customer-notices__project-switch">
          <label className="customer-notices__switch" htmlFor={switchId}>
            <input
              id={switchId}
              type="checkbox"
              role="switch"
              checked={list.projectEnabled}
              aria-checked={list.projectEnabled}
              disabled={busy}
              data-testid="customer-notices-project-enabled"
              onChange={(e) => {
                if (e.target.checked) preference.mutate(true);
                else if (pending.length > 0) setConfirmingOff(true);
                else preference.mutate(false);
              }}
            />
            <span>Avisar a este cliente</span>
          </label>
          {list.customerEmail ? <span className="customer-notices__muted">Email: {list.customerEmail}</span> : null}
        </div>
      )}
      {confirmingOff ? (
        <div className="customer-notices__confirm" role="group" aria-label="Confirmar dejar de avisar">
          <span>
            {pending.length === 1
              ? 'Se va a descartar el aviso pendiente. ¿Dejar de avisar a este cliente?'
              : `Se van a descartar ${pending.length} avisos pendientes. ¿Dejar de avisar a este cliente?`}
          </span>
          <div className="customer-notices__actions">
            <button type="button" className="btn btn--danger btn--small" disabled={busy} onClick={() => preference.mutate(false)}>
              Dejar de avisar
            </button>
            <button type="button" className="btn btn--ghost btn--small" onClick={() => setConfirmingOff(false)}>
              Cancelar
            </button>
          </div>
        </div>
      ) : null}

      {error ? (
        <p className="customer-notices__error" role="alert" data-testid="customer-notices-error">
          {error}
        </p>
      ) : null}
      <p className="customer-notices__notice" role="status" data-testid="customer-notices-status">
        {notice ?? ''}
      </p>

      {pending.length > 0 ? (
        <section aria-labelledby={`${switchId}-pending`}>
          <h4 id={`${switchId}-pending`} className="customer-notices__title">
            Avisos pendientes
          </h4>
          <ul className="customer-notices__cards">
            {pending.map((n) => (
              <PendingCard
                key={n.id}
                notice={n}
                emailBlocked={sendBlocked}
                whatsappBlocked={whatsappBlocked}
                busy={busy}
                sending={send.isPending && send.variables === n.id}
                preparing={prepareWhatsApp.isPending && prepareWhatsApp.variables === n.id}
                onSend={() => send.mutate(n.id)}
                onPrepareWhatsApp={() => prepareWhatsApp.mutate(n.id)}
                onConfirmWhatsApp={() => confirmWhatsApp.mutate(n.id)}
                onDismiss={() => dismiss.mutate(n.id)}
                actionRef={(el) => {
                  if (el) actionRefs.current.set(n.id, el);
                  else actionRefs.current.delete(n.id);
                }}
              />
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby={`${switchId}-history`}>
        <h4 id={`${switchId}-history`} ref={historyTitle} tabIndex={-1} className="customer-notices__title">
          Avisos
        </h4>
        {list.items.length === 0 ? (
          <p className="customer-notices__muted" data-testid="customer-notices-empty">
            Todavía no hay avisos para esta obra. Se preparan solos cuando todas las unidades quedan embaladas o cuando se
            agenda la instalación.
          </p>
        ) : history.length === 0 ? (
          <p className="customer-notices__muted">Todavía no se envió ningún aviso de esta obra.</p>
        ) : (
          <ul className="customer-notices__history" data-testid="customer-notices-history">
            {history.map((n) => (
              <li
                key={n.id}
                className={`customer-notices__item customer-notices__item--${isStaleQueuedNotice(n, now) ? 'stuck' : n.status}`}
                data-testid={`customer-notice-${n.status}`}
              >
                <span className="customer-notices__item-main">
                  <strong>{noticeTitle(n)}</strong> · {noticeFact(n)}
                </span>
                <span>
                  {noticeStatusLabel(n, now)}
                  {n.recipient ? ` · ${n.channel === 'whatsapp' ? 'WhatsApp' : 'Email'} a ${n.recipient}` : ''}
                  {n.sentAt
                    ? ` · ${formatNoticeInstant(n.sentAt)}`
                    : n.requestedAt
                      ? ` · pedido ${formatNoticeInstant(n.requestedAt)}`
                      : n.closedAt
                        ? ` · ${formatNoticeInstant(n.closedAt)}`
                        : ''}
                </span>
                {n.status === 'failed' && n.failureReason ? (
                  <span className="customer-notices__error">{n.failureReason}</span>
                ) : null}
                {n.status === 'failed' ? (
                  <span className="customer-notices__actions">
                    <button
                      type="button"
                      className="btn btn--secondary btn--small"
                      disabled={Boolean(sendBlocked) || busy}
                      onClick={() => send.mutate(n.id)}
                      data-testid="customer-notice-retry"
                    >
                      {send.isPending && send.variables === n.id ? 'Enviando…' : 'Reintentar envío'}
                    </button>
                    <button type="button" className="btn btn--ghost btn--small" disabled={busy} onClick={() => dismiss.mutate(n.id)}>
                      Descartar
                    </button>
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
