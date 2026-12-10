// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { GraneteApiClient } from '@granete/storage';
import { CustomerNoticesSettingsSection } from './CustomerNoticesSettingsSection';

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function apiError(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
  return json(status, { code, message, fieldErrors: {}, requestId: 'req-1', retryable: false, details });
}

const DEFAULTS = {
  orderReady: { subject: 'Tu pedido de {obra} está listo', body: 'Hola {cliente}:\n\nYa está listo.\n\n— {taller}' },
  installation: { subject: 'Instalación de {obra} agendada para el {fecha}', body: 'Hola {cliente}: instalamos el {fecha}.' },
};

function settings(overrides: Record<string, unknown> = {}) {
  return {
    enabled: false,
    version: 0,
    orderReady: { ...DEFAULTS.orderReady },
    installation: { ...DEFAULTS.installation },
    defaults: DEFAULTS,
    variables: ['cliente', 'obra', 'fecha', 'taller'],
    emailDeliveryAvailable: true,
    ...overrides,
  };
}

function renderSection(fetchMock: ReturnType<typeof vi.fn>) {
  vi.stubGlobal('fetch', fetchMock);
  render(<CustomerNoticesSettingsSection api={new GraneteApiClient('http://api.test/api')} token="tok" />);
}

const preview = (init?: RequestInit) => {
  const b = JSON.parse(String(init?.body));
  return json(200, { subject: String(b.subject).replace('{obra}', 'Cocina Norte'), body: String(b.body).replace('{cliente}', 'Ana') });
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('CustomerNoticesSettingsSection (#1691)', () => {
  it('turns notices on, edits a template with a variable chip and saves with the expected version', async () => {
    let saved: Record<string, unknown> | null = null;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('settings:preview')) return preview(init);
      if (init?.method === 'PUT') {
        saved = JSON.parse(String(init.body));
        const { expectedVersion: _v, ...rest } = saved as Record<string, unknown>;
        return json(200, settings({ ...rest, version: 1 }));
      }
      return json(200, settings());
    });
    renderSection(fetchMock);

    expect(await screen.findByTestId('customer-notices-off-note')).toBeTruthy();
    const save = screen.getByTestId('customer-notices-save') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(document.querySelectorAll('.btn--primary')).toHaveLength(1);

    fireEvent.click(screen.getByRole('switch', { name: 'Avisar a los clientes de los hitos de su pedido' }));
    expect(screen.queryByTestId('customer-notices-off-note')).toBeNull();

    const block = screen.getByTestId('customer-notice-template-orderReady');
    const body = within(block).getByLabelText('Mensaje') as HTMLTextAreaElement;
    fireEvent.change(body, { target: { value: 'Hola ' } });
    fireEvent.focus(body);
    body.setSelectionRange(5, 5);
    fireEvent.click(within(block).getByRole('button', { name: 'Insertar variable cliente' }));
    expect(body.value).toBe('Hola {cliente}');
    // The preview is the server's render, refreshed after a pause.
    await waitFor(() => expect(within(screen.getByTestId('customer-notice-preview-orderReady')).getByText('Hola Ana')).toBeTruthy());

    fireEvent.click(save);
    await waitFor(() => expect(saved).not.toBeNull());
    expect(saved).toMatchObject({ enabled: true, expectedVersion: 0, orderReady: { body: 'Hola {cliente}' } });
    expect(await screen.findByTestId('customer-notices-saved')).toBeTruthy();
    expect((screen.getByTestId('customer-notices-save') as HTMLButtonElement).disabled).toBe(true);
  });

  it('restores the default text of one template', async () => {
    renderSection(vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith('settings:preview')
        ? preview(init)
        : json(200, settings({ enabled: true, version: 3, installation: { subject: 'Propio', body: 'Propio' } })),
    ));
    const block = await screen.findByTestId('customer-notice-template-installation');
    fireEvent.click(within(block).getByRole('button', { name: 'Restaurar el texto por defecto' }));
    expect((within(block).getByLabelText('Asunto') as HTMLInputElement).value).toBe(DEFAULTS.installation.subject);
    expect((within(block).getByRole('button', { name: 'Restaurar el texto por defecto' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('points a template error at its field', async () => {
    renderSection(vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('settings:preview')) return preview(init);
      if (init?.method === 'PUT') {
        return apiError(422, 'CUSTOMER_NOTICE_TEMPLATE_INVALID', 'La variable {fecha} no existe en «Pedido listo».', { field: 'orderReady.body' });
      }
      return json(200, settings({ enabled: true }));
    }));
    const block = await screen.findByTestId('customer-notice-template-orderReady');
    const body = within(block).getByLabelText('Mensaje');
    fireEvent.change(body, { target: { value: 'Llegamos el {fecha}' } });
    fireEvent.click(screen.getByTestId('customer-notices-save'));
    await waitFor(() => expect(body.getAttribute('aria-invalid')).toBe('true'));
    const errorId = body.getAttribute('aria-describedby')?.split(' ').find((id) => id.endsWith('-error'));
    expect(document.getElementById(errorId ?? '')?.textContent).toContain('{fecha} no existe');
  });

  it('shows a concurrent change and reloads the current version', async () => {
    let version = 0;
    renderSection(vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('settings:preview')) return preview(init);
      if (init?.method === 'PUT') return apiError(409, 'VERSION_CONFLICT', 'conflict');
      return json(200, settings({ version, enabled: version > 0 }));
    }));
    fireEvent.click(await screen.findByRole('switch', { name: /Avisar a los clientes/ }));
    version = 2;
    fireEvent.click(screen.getByTestId('customer-notices-save'));
    expect((await screen.findByTestId('customer-notices-conflict')).textContent).toContain('Otra persona cambió estos avisos');
    expect((screen.getByTestId('customer-notices-save') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Recargar' }));
    await waitFor(() => expect((screen.getByRole('switch', { name: /Avisar a los clientes/ }) as HTMLInputElement).checked).toBe(true));
    expect(screen.queryByTestId('customer-notices-conflict')).toBeNull();
  });

  it('warns when this server does not send email yet, and explains a load failure', async () => {
    renderSection(vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith('settings:preview') ? preview(init) : json(200, settings({ emailDeliveryAvailable: false })),
    ));
    expect((await screen.findByTestId('customer-notices-no-smtp')).textContent).toContain('todavía no envía correos');
    cleanup();

    let fail = true;
    renderSection(vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith('settings:preview') ? preview(init) : fail ? apiError(500, 'INTERNAL', 'boom') : json(200, settings()),
    ));
    expect((await screen.findByRole('alert')).textContent).toBe('No se pudieron cargar los avisos al cliente.');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByTestId('customer-notices-off-note')).toBeTruthy();
  });
});
