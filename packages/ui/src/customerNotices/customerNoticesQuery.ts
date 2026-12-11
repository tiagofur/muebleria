/**
 * #1691 — the project's customer notices, read once and shared by the tab
 * counter and the panel (same query key + function: they never disagree).
 */
import { useQuery, type QueryKey } from '@tanstack/react-query';
import type { CustomerNotice, CustomerNoticeList, GraneteApiClient } from '@granete/storage';

/** A queued email older than this is shown as stuck (the worker is not delivering). */
export const CUSTOMER_NOTICE_STALE_MS = 15 * 60 * 1000;

export function isStaleQueuedNotice(n: CustomerNotice, now: number): boolean {
  return n.status === 'queued' && n.requestedAt != null && now - new Date(n.requestedAt).getTime() > CUSTOMER_NOTICE_STALE_MS;
}

/** Pending or prepared (WhatsApp sin confirmar): still waiting on the seller. */
export function isOpenNotice(n: CustomerNotice): boolean {
  return n.status === 'pending' || n.status === 'prepared';
}

export function useCustomerNoticesQuery(api: GraneteApiClient, token: string, projectId: string, queryKey: QueryKey) {
  return useQuery<CustomerNoticeList>({
    queryKey,
    queryFn: ({ signal }) => api.listProjectCustomerNotices(token, projectId, signal),
    retry: false,
    // A queued email becomes «Enviado» when the worker delivers it.
    refetchInterval: (q) => {
      const now = Date.now();
      return q.state.data?.items.some((n) => n.status === 'queued' && !isStaleQueuedNotice(n, now)) ? 4000 : false;
    },
  });
}

const SHORT_DATE: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' };

/** «12 dic 2026» from an ISO instant (local calendar). */
export function formatNoticeInstant(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('es-MX', SHORT_DATE).replace(/\./g, '');
}

/** «18 dic 2026» from a calendar date (YYYY-MM-DD), never shifted by the time zone. */
export function formatNoticeDate(date: string | undefined): string {
  if (!date) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return date;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.toLocaleDateString('es-MX', SHORT_DATE).replace(/\./g, '');
}

/** The real fact behind a notice, for its card and history row. */
export function noticeFact(n: CustomerNotice): string {
  if (n.milestone === 'installation_scheduled') {
    return `Instalación agendada para el ${formatNoticeDate(n.installationDate)}`;
  }
  return `Todas las unidades embaladas · ${formatNoticeInstant(n.occurredAt)}`;
}

export function noticeTitle(n: CustomerNotice): string {
  return n.milestone === 'installation_scheduled' ? 'Instalación agendada' : 'Pedido listo para entregar';
}

const STATUS_LABELS: Readonly<Record<string, string>> = {
  pending: 'Pendiente',
  prepared: 'WhatsApp preparado, sin confirmar',
  queued: 'En cola de envío',
  sent: 'Enviado',
  failed: 'No se pudo enviar',
  dismissed: 'Descartado',
  superseded: 'Reemplazado por la nueva fecha',
};

export function noticeStatusLabel(n: CustomerNotice, now: number): string {
  if (isStaleQueuedNotice(n, now)) return 'Sigue en cola hace más de 15 minutos: el servidor de correo no lo aceptó todavía';
  if (n.status === 'sent' && n.channel === 'whatsapp') return 'Enviado por WhatsApp (confirmado)';
  if (n.status === 'dismissed' && n.closeReason === 'project_opted_out') return 'Descartado: no avisar a este cliente';
  if (n.status === 'superseded' && n.closeReason === 'date_cleared') return 'Reemplazado: se quitó la fecha de instalación';
  return STATUS_LABELS[n.status] ?? n.status;
}
