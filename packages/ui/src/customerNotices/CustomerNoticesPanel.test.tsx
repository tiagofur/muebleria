// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CustomerNoticesBadge } from './CustomerNoticesBadge';
import { CustomerNoticesPanel } from './CustomerNoticesPanel';
import { formatNoticeDate } from './customerNoticesQuery';

const PROJECT = '16910000-0000-4000-8000-000000000001';
const READY = '16910000-0000-4000-8000-000000000002';
const INSTALL = '16910000-0000-4000-8000-000000000003';

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function apiError(status: number, code: string, message: string) {
  return json(status, { code, message, fieldErrors: {}, requestId: 'req-1', retryable: false, details: {} });
}

const pendingReady = (overrides: Record<string, unknown> = {}) => ({
  id: READY, projectId: PROJECT, milestone: 'order_ready', occurredAt: '2026-12-10T18:30:00Z',
  status: 'pending', channel: 'email', attempts: 0,
  email: { subject: 'Tu pedido de Cocina Norte está listo', body: 'Hola Ana:\n\nYa está.\n\n— Taller Norte' },
  ...overrides,
});

const pendingInstall = (overrides: Record<string, unknown> = {}) => ({
  id: INSTALL, projectId: PROJECT, milestone: 'installation_scheduled', installationDate: '2026-12-18',
  occurredAt: '2026-12-09T10:00:00Z', status: 'pending', channel: 'email', attempts: 0,
  email: { subject: 'Instalación agendada', body: 'Hola' },
  ...overrides,
});

function list(overrides: Record<string, unknown> = {}) {
  return {
    items: [],
    organizationEnabled: true,
    projectEnabled: true,
    emailDeliveryAvailable: true,
    customerEmailAvailable: true,
    customerEmail: 'ana@cliente.test',
    ...overrides,
  };
}

function renderPanel(fetchMock: ReturnType<typeof vi.fn>, onOpenSettings?: () => void, withBadge = false) {
  vi.stubGlobal('fetch', fetchMock);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      {withBadge ? (
        <button type="button">
          Avisos al cliente
          <CustomerNoticesBadge baseUrl="http://api.test/api" token="tok" projectId={PROJECT} queryKey={['cn', PROJECT]} />
        </button>
      ) : null}
      <CustomerNoticesPanel baseUrl="http://api.test/api" token="tok" projectId={PROJECT} queryKey={['cn', PROJECT]} onOpenSettings={onOpenSettings} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('CustomerNoticesPanel (#1691)', () => {
  it('sends a pending notice once, moves it to the history and moves focus on', async () => {
    let listed = list({ items: [pendingReady(), pendingInstall()] });
    const sends: string[] = [];
    const keys: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(':send')) {
        sends.push(url);
        keys.push(new Headers(init?.headers).get('Idempotency-Key') ?? '');
        const queued = pendingReady({ status: 'queued', recipient: 'ana@cliente.test', requestedAt: new Date().toISOString(), attempts: 1 });
        listed = list({ items: [queued, pendingInstall()] });
        return json(200, queued);
      }
      return json(200, listed);
    });
    renderPanel(fetchMock, undefined, true);

    // The counter shares the panel's query and announces itself as text.
    expect((await screen.findByTestId('customer-notices-badge')).textContent).toBe('2');
    expect(screen.getByRole('button', { name: /Avisos al cliente.*2 avisos pendientes/ })).toBeTruthy();

    const card = await screen.findByTestId('customer-notice-pending-order_ready');
    expect(within(card).getByText(/Todas las unidades embaladas · 10 dic 2026/)).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: 'Ver el email' }));
    expect(within(card).getByText('Tu pedido de Cocina Norte está listo')).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Ocultar el email' }).getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(within(card).getByRole('button', { name: 'Enviar aviso' }));
    await waitFor(() => expect(sends).toHaveLength(1));
    expect(sends[0]).toContain(`/customer-notices/${READY}:send`);
    expect(keys[0]).toMatch(/^customer-notice-send-/);
    expect((await screen.findByTestId('customer-notices-status')).textContent).toContain('en cola para ana@cliente.test');
    expect(await screen.findByTestId('customer-notice-queued')).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId('customer-notice-pending-order_ready')).toBeNull());
    // Focus goes to the next pending card's action.
    const next = screen.getByTestId('customer-notice-pending-installation_scheduled');
    await waitFor(() => expect(document.activeElement).toBe(within(next).getByRole('button', { name: 'Enviar aviso' })));
    expect(screen.getByTestId('customer-notices-badge').textContent).toBe('1');
  });

  it('blocks sending with a visible, announced reason', async () => {
    renderPanel(vi.fn(async () => json(200, list({ items: [pendingReady()], customerEmailAvailable: false, customerEmail: undefined }))));
    const send = await screen.findByRole('button', { name: 'Enviar aviso' });
    expect((send as HTMLButtonElement).disabled).toBe(true);
    const reason = document.getElementById(send.getAttribute('aria-describedby') ?? '');
    expect(reason?.textContent).toBe('El cliente no tiene email guardado. Agregalo en Clientes.');
    cleanup();
    renderPanel(vi.fn(async () => json(200, list({ items: [pendingReady()], emailDeliveryAvailable: false }))));
    expect((await screen.findByTestId('customer-notice-send-blocked')).textContent).toBe('Este servidor todavía no envía correos.');
  });

  it('shows a refused send and refreshes to the truth (stale milestone)', async () => {
    let calls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith(':send')) {
        return apiError(409, 'CUSTOMER_NOTICE_MILESTONE_STALE', 'el hito de este aviso ya no se cumple: revisá el estado de la obra');
      }
      calls += 1;
      return json(200, list({ items: [pendingReady()] }));
    });
    renderPanel(fetchMock);
    fireEvent.click(await screen.findByRole('button', { name: 'Enviar aviso' }));
    expect((await screen.findByTestId('customer-notices-error')).textContent).toContain('ya no se cumple');
    await waitFor(() => expect(calls).toBeGreaterThan(1));
  });

  it('dismisses only after an inline confirmation', async () => {
    let listed = list({ items: [pendingReady()] });
    const dismissed: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(':dismiss')) {
        dismissed.push(url);
        const d = pendingReady({ status: 'dismissed', closedAt: new Date().toISOString(), closeReason: 'dismissed' });
        listed = list({ items: [d] });
        return json(200, d);
      }
      return json(200, listed);
    });
    renderPanel(fetchMock);
    fireEvent.click(await screen.findByTestId('customer-notice-dismiss'));
    expect(screen.getByText('¿Descartar este aviso? No se va a enviar.')).toBeTruthy();
    expect(dismissed).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Descartar aviso' }));
    await waitFor(() => expect(dismissed).toHaveLength(1));
    expect(await screen.findByTestId('customer-notice-dismissed')).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Avisos'));
  });

  it('turning the project off asks first when notices are pending, then shows the reason', async () => {
    let listed = list({ items: [pendingReady()] });
    const bodies: unknown[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/customer-notices/preference')) {
        bodies.push(JSON.parse(String(init?.body)));
        listed = list({
          projectEnabled: false,
          items: [pendingReady({ status: 'dismissed', closedAt: new Date().toISOString(), closeReason: 'project_opted_out' })],
        });
        return json(200, listed);
      }
      return json(200, listed);
    });
    renderPanel(fetchMock);
    fireEvent.click(await screen.findByRole('switch', { name: 'Avisar a este cliente' }));
    expect(screen.getByText('Se va a descartar el aviso pendiente. ¿Dejar de avisar a este cliente?')).toBeTruthy();
    expect(bodies).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Dejar de avisar' }));
    await waitFor(() => expect(bodies).toEqual([{ enabled: false }]));
    expect(await screen.findByText(/Descartado: no avisar a este cliente/)).toBeTruthy();
    expect((screen.getByRole('switch', { name: 'Avisar a este cliente' }) as HTMLInputElement).checked).toBe(false);
  });

  it('retries a failed notice from the history', async () => {
    const failed = pendingInstall({ status: 'failed', failureReason: '550 mailbox unavailable', recipient: 'ana@cliente.test', requestedAt: '2026-12-09T11:00:00Z', attempts: 1 });
    const sends: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(':send')) {
        sends.push(url);
        return json(200, { ...failed, status: 'queued', failureReason: undefined, attempts: 2 });
      }
      return json(200, list({ items: [failed] }));
    });
    renderPanel(fetchMock);
    const row = await screen.findByTestId('customer-notice-failed');
    expect(within(row).getByText('550 mailbox unavailable')).toBeTruthy();
    expect(within(row).getByText(/Instalación agendada para el 18 dic 2026/)).toBeTruthy();
    fireEvent.click(within(row).getByRole('button', { name: 'Reintentar envío' }));
    await waitFor(() => expect(sends).toEqual([expect.stringContaining(`/customer-notices/${INSTALL}:send`)]));
  });

  it('explains the empty, workshop-off, forbidden and error states', async () => {
    renderPanel(vi.fn(async () => json(200, list())));
    expect((await screen.findByTestId('customer-notices-empty')).textContent).toContain('Se preparan solos');
    cleanup();

    const openSettings = vi.fn();
    renderPanel(vi.fn(async () => json(200, list({ organizationEnabled: false }))), openSettings);
    expect((await screen.findByTestId('customer-notices-org-off')).textContent).toContain('apagados para el taller');
    fireEvent.click(screen.getByRole('button', { name: 'Activarlos en Ajustes' }));
    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('switch')).toBeNull();
    cleanup();

    renderPanel(vi.fn(async () => apiError(403, 'FORBIDDEN', 'sólo la organización que le vende al cliente le envía los avisos')));
    expect((await screen.findByRole('alert')).textContent).toBe('Sólo la organización que le vende al cliente le envía los avisos.');
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
    cleanup();

    let fail = true;
    renderPanel(vi.fn(async () => (fail ? apiError(500, 'INTERNAL', 'boom') : json(200, list()))));
    expect((await screen.findByRole('alert')).textContent).toBe('No se pudieron cargar los avisos.');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByTestId('customer-notices-empty')).toBeTruthy();
  });
});

describe('formatNoticeDate', () => {
  it('never shifts a calendar date by the time zone', () => {
    expect(formatNoticeDate('2026-12-01')).toBe('1 dic 2026');
  });
});
