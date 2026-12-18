/**
 * Organization-admin view of a member's SketchUp devices (#1830 M3).
 * @vitest-environment jsdom
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GraneteApiClient } from '@granete/storage';
import { MemberDevicesModal, type MemberDevicesModalProps } from './MemberDevicesModal';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const membershipId = '40000000-0000-0000-0000-0000000000aa';
const active = {
  id: '10000000-0000-0000-0000-0000000000a1',
  client_type: 'sketchup',
  display_name: 'PC del taller',
  created_at: '2026-09-01T12:00:00Z',
  last_seen_at: '2026-12-01T12:00:00Z',
  revoked_at: null,
  status: 'active',
  expires_at: '2027-03-01T12:00:00Z',
  revocable: true,
};
const foreign = {
  ...active,
  id: '10000000-0000-0000-0000-0000000000a2',
  display_name: 'Notebook compartida',
  revocable: false,
};

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function setup(responder: (url: string, init?: RequestInit) => Response) {
  const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => responder(String(url), init));
  vi.stubGlobal('fetch', fetchMock);
  const runStepUp = vi.fn((_label: string, action: (key: string) => Promise<unknown>) => action('web:step-up-key'));
  const runStepUpTyped = runStepUp as unknown as MemberDevicesModalProps['runStepUp'];
  const onRevoked = vi.fn();
  render(
    <MemberDevicesModal
      api={new GraneteApiClient('http://test')}
      token="token-admin"
      member={{ membership_id: membershipId, label: 'Ana' }}
      runStepUp={runStepUpTyped}
      onClose={() => undefined}
      onRevoked={onRevoked}
    />,
  );
  return { fetchMock, runStepUp, onRevoked };
}

describe('MemberDevicesModal (#1830 M3)', () => {
  it('revokes a device through the step-up with the admin reason and reloads the directory', async () => {
    const user = userEvent.setup();
    let revoked = false;
    const { fetchMock, runStepUp, onRevoked } = setup((url, init) => {
      if (url.endsWith(`/org/memberships/${membershipId}/devices/${active.id}/revoke`)) {
        expect(new Headers(init?.headers).get('Idempotency-Key')).toBe('web:step-up-key');
        expect(JSON.parse(String(init?.body))).toEqual({ reason: 'equipo robado' });
        revoked = true;
        return jsonResponse({ device: { ...active, status: 'revoked', revoked_at: '2026-12-18T12:00:00Z', expires_at: null, revoke_reason: 'equipo robado' }, revoked: true });
      }
      if (url.endsWith(`/org/memberships/${membershipId}/devices`)) {
        return jsonResponse({ devices: [revoked ? { ...active, status: 'revoked', revoked_at: '2026-12-18T12:00:00Z', expires_at: null, revoke_reason: 'equipo robado' } : active] });
      }
      return jsonResponse({}, 500);
    });

    await user.click(await screen.findByRole('button', { name: 'Revocar PC del taller' }));
    expect(screen.getByText(/SketchUp deja de funcionar en ese equipo/)).toBeTruthy();
    const confirm = screen.getByRole('button', { name: 'Revocar dispositivo' });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await user.type(screen.getByLabelText(/Motivo/), 'equipo robado');
    await user.click(confirm);

    expect(runStepUp).toHaveBeenCalledWith('revocar el dispositivo de SketchUp', expect.any(Function));
    expect(onRevoked).toHaveBeenCalledWith('PC del taller');
    expect(await screen.findByText(/Revocado el .* motivo: equipo robado/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Revocar PC del taller/ })).toBeNull();
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/revoke'))).toHaveLength(1);
  });

  it('offers no revoke for a device the server marks out of scope', async () => {
    setup((url) => {
      if (url.endsWith('/devices')) return jsonResponse({ devices: [foreign] });
      return jsonResponse({}, 500);
    });
    const list = await screen.findByRole('list', { name: 'Dispositivos de SketchUp' });
    expect(within(list).getByText(/Solo la persona puede desvincularlo/)).toBeTruthy();
    expect(within(list).queryByRole('button')).toBeNull();
  });

  it('explains a 403 from the server instead of a generic failure', async () => {
    const user = userEvent.setup();
    setup((url) => {
      if (url.endsWith('/revoke')) {
        return jsonResponse({ code: 'FORBIDDEN', message: 'fuera de alcance', fieldErrors: {}, requestId: '', retryable: false }, 403);
      }
      if (url.endsWith('/devices')) return jsonResponse({ devices: [active] });
      return jsonResponse({}, 500);
    });
    await user.click(await screen.findByRole('button', { name: 'Revocar PC del taller' }));
    await user.type(screen.getByLabelText(/Motivo/), 'baja');
    await user.click(screen.getByRole('button', { name: 'Revocar dispositivo' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText(/también da acceso a otra organización/)).toBeTruthy();
  });

  it('shows a load failure instead of an empty directory', async () => {
    setup(() => jsonResponse({}, 500));
    expect(await screen.findByText(/No se pudieron cargar los dispositivos/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeTruthy();
  });
});
