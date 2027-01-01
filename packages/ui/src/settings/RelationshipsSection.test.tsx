/**
 * Vínculos entre talleres (#459): qué se ve, qué se confirma y qué viaja.
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { OrganizationRelationship } from '@granete/storage';
import { RelationshipsSection, type RelationshipsSectionProps } from './RelationshipsSection';

const factory = { id: '10000000-0000-4000-8000-000000000001', name: 'Fábrica Norte', slug: 'fabrica-norte', type: 'factory' as const };
const store = { id: '10000000-0000-4000-8000-000000000002', name: 'Tienda Sur', slug: 'tienda-sur', type: 'store' as const };

const relationship = (over: Partial<OrganizationRelationship> = {}): OrganizationRelationship => ({
  id: '20000000-0000-4000-8000-000000000001', type: 'sales_channel', status: 'active', source: factory, target: store,
  capabilities: ['quote:submit', 'quote:view', 'manufacturing_order:create'], terms_version: 1, pending_terms: null,
  valid_from: '2026-01-01T00:00:00Z', valid_to: null, status_reason: null, usable: true, open_work_count: 2,
  actions: ['suspend', 'update_terms', 'terminate'], created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', version: 4,
  ...over,
});

type Call = { readonly method: string; readonly path: string; readonly body: unknown; readonly headers: Headers };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const apiError = (code: string, message: string, status: number) =>
  json({ code, message, fieldErrors: {}, requestId: 'request-459', retryable: false, details: {} }, status);

function setup(items: readonly OrganizationRelationship[], respond: (call: Call) => Response = () => json(relationship()), props: Partial<RelationshipsSectionProps> = {}) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
    const call = { method: init?.method ?? 'GET', path: String(url).replace('http://api', ''), body: init?.body ? JSON.parse(String(init.body)) : undefined, headers: new Headers(init?.headers) };
    calls.push(call);
    return call.method === 'GET' && call.path === '/organization-relationships' ? json({ items, next_cursor: null }) : respond(call);
  }));
  render(<RelationshipsSection baseUrl="http://api" token="token" organization={store} canManage {...props} />);
  return { calls, commands: () => calls.filter((call) => call.method === 'POST') };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('RelationshipsSection', () => {
  it('dice qué puede hacer cada taller según su lado', async () => {
    setup([relationship()]);
    const card = await screen.findByRole('listitem', { name: 'Vínculo con Fábrica Norte' });
    expect(card.textContent).toContain('Fabrica para nosotros');
    expect(within(card).getByText('Activo')).toBeTruthy();
    expect(within(card).getByRole('group', { name: 'Tu taller puede', hidden: true }).textContent).toContain('Encargar obras a la fábrica');
    expect(within(card).getByRole('group', { name: 'Fábrica Norte puede', hidden: true }).textContent).toBe('Fábrica Norte puedeVer las cotizaciones que recibe');
  });

  it('quien no administra consulta sin acciones', async () => {
    setup([relationship()], undefined, { canManage: false });
    await screen.findByText('Fábrica Norte');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('el historial de un vínculo terminado se puede leer, y sólo pide el suyo', async () => {
    const { calls } = setup([relationship({ status: 'terminated', usable: false, actions: [] })], () => json({ next_cursor: null, items: [{
      id: '30000000-0000-4000-8000-000000000001', event_type: 'relationship_terminated', category: 'organization', known: true, attention: true, restricted: false,
      occurred_at: '2026-03-10T18:30:00Z', actor_kind: 'external', actor_name: 'Una persona de otro taller', actor_user_id: null,
      sentence: 'Una persona de otro taller terminó el vínculo entre los talleres.', details: [], ip: null, request_id: null,
    }] }));
    await userEvent.click(await screen.findByText('Terminados (1)'));
    await userEvent.click(screen.getByRole('button', { name: 'Ver el historial con Fábrica Norte' }));
    const dialog = screen.getByRole('dialog', { name: 'Historial con Fábrica Norte' });
    expect(await within(dialog).findByText(/terminó el vínculo entre los talleres/)).toBeTruthy();
    expect(calls.at(-1)!.path).toBe(`/org/audit?relationshipId=${relationship().id}`);
  });

  it('un error de carga no se muestra como «sin vínculos»', async () => {
    let fail = true;
    vi.stubGlobal('fetch', vi.fn(async () => (fail ? apiError('INTERNAL_ERROR', 'x', 500) : json({ items: [], next_cursor: null }))));
    render(<RelationshipsSection baseUrl="http://api" token="token" organization={store} canManage />);
    await screen.findByText('No se pudieron cargar los vínculos');
    expect(screen.queryByText(/no tiene vínculos/)).toBeNull();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: /Reintentar/ }));
    await screen.findByText(/no tiene vínculos/);
  });

  it('distingue quitar de sumar antes de enviar, y manda la versión leída', async () => {
    const user = userEvent.setup();
    const { commands } = setup([relationship()], () => json(relationship({ capabilities: ['quote:submit', 'quote:view'], version: 5 })));
    await user.click(await screen.findByRole('button', { name: 'Cambiar permisos' }));
    const dialog = screen.getByRole('dialog', { name: 'Permisos con Fábrica Norte' });
    expect((within(dialog).getByRole('button', { name: 'Aplicar cambio' }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(within(dialog).getByLabelText('Ver el avance de sus obras'));
    expect(within(dialog).getByRole('status').textContent).toContain('Fábrica Norte tiene que aceptarlo');
    expect(within(dialog).getByRole('button', { name: 'Enviar propuesta' })).toBeTruthy();
    await user.click(within(dialog).getByLabelText('Ver el avance de sus obras'));
    await user.click(within(dialog).getByLabelText('Encargar obras a la fábrica'));
    expect(within(dialog).getByRole('status').textContent).toContain('vale al instante');
    await user.click(within(dialog).getByRole('button', { name: 'Aplicar cambio' }));
    await screen.findByText('El cambio ya vale.');
    expect(commands()).toHaveLength(1);
    expect(commands()[0]!.path).toContain(':update-terms');
    expect(commands()[0]!.body).toEqual({ capabilities: ['quote:submit', 'quote:view'], valid_to: null });
    expect(commands()[0]!.headers.get('If-Match')).toBe('"v4"');
    expect(commands()[0]!.headers.get('Idempotency-Key')).toBeTruthy();
  });

  it('una fecha que no se tocó viaja con el instante exacto', async () => {
    const user = userEvent.setup();
    const until = '2099-05-10T15:04:05.123456Z';
    const { commands } = setup([relationship({ valid_to: until })]);
    await user.click(await screen.findByRole('button', { name: 'Cambiar permisos' }));
    await user.click(screen.getByLabelText('Encargar obras a la fábrica'));
    await user.click(screen.getByRole('button', { name: 'Aplicar cambio' }));
    await waitFor(() => expect(commands()).toHaveLength(1));
    expect((commands()[0]!.body as { valid_to: string }).valid_to).toBe(until);
  });

  it('muestra qué cambia la propuesta del otro y acepta esa versión', async () => {
    const user = userEvent.setup();
    const { commands } = setup([relationship({
      capabilities: ['quote:submit', 'quote:view'], terms_version: 2, actions: ['suspend', 'accept_terms', 'decline_terms', 'terminate'],
      pending_terms: { terms_version: 3, proposed_by_organization_id: factory.id, proposed_at: '2026-02-01T00:00:00Z', capabilities: ['quote:submit', 'manufacturing_order:create'], valid_to: null },
    })]);
    expect((await screen.findByText(/Fábrica Norte propuso cambiar/)).textContent).toContain('siguen los de ahora');
    await user.click(screen.getByRole('button', { name: 'Revisar el cambio' }));
    const text = screen.getByRole('dialog').textContent ?? '';
    expect(text).toMatch(/Se suma.*Encargar obras a la fábrica.*Se quita.*Ver las cotizaciones que recibe/);
    await user.click(screen.getByRole('button', { name: 'Aceptar cambio' }));
    await waitFor(() => expect(commands()).toHaveLength(1));
    expect(commands()[0]!.path).toContain(':accept-terms');
    expect(commands()[0]!.body).toEqual({ terms_version: 3 });
  });

  it('terminar pide motivo, muestra las obras y vuelve a mostrar el número si cambió', async () => {
    const user = userEvent.setup();
    let first = true;
    const { commands } = setup([relationship()], (call) => {
      if (call.method === 'GET') return json(relationship({ open_work_count: 3 }));
      if (first) { first = false; return apiError('RELATIONSHIP_OPEN_WORK', 'Hay obras abiertas entre los talleres', 409); }
      return json(relationship({ status: 'terminated', actions: [], usable: false, version: 5 }));
    });
    await user.click(await screen.findByRole('button', { name: 'Terminar' }));
    const submit = () => screen.getByRole('button', { name: 'Terminar vínculo' }) as HTMLButtonElement;
    expect(submit().disabled).toBe(true);
    expect(screen.getByRole('dialog').textContent).toContain('Hay 2 obras abiertas');
    await user.type(screen.getByLabelText('Motivo'), 'fin');
    await user.click(submit());
    await screen.findByText(/Hay 3 obras abiertas/);
    expect(screen.getByRole('alert').textContent).toContain('Hay obras abiertas');
    await user.type(screen.getByLabelText('Motivo'), 'fin');
    await user.click(submit());
    await screen.findByText('Terminados (1)');
    expect(commands().map((call) => (call.body as { open_work_count: number }).open_work_count)).toEqual([2, 3]);
  });

  it('un vínculo que cambió no se confirma a ciegas', async () => {
    const user = userEvent.setup();
    setup([relationship({ status: 'invited', actions: ['accept', 'terminate'], usable: false })], (call) => (call.method === 'GET'
      ? json(relationship({ status: 'terminated', actions: [], usable: false }))
      : apiError('VERSION_CONFLICT', 'El vínculo cambió; actualizá e intentá de nuevo', 409)));
    await user.click(await screen.findByRole('button', { name: 'Revisar y aceptar' }));
    await user.click(screen.getByRole('button', { name: 'Aceptar vínculo' }));
    await screen.findByText('Terminados (1)');
    expect(screen.getByText('El vínculo cambió; actualizá e intentá de nuevo')).toBeTruthy();
  });

  it('una tienda no puede proponerse como fábrica, y propone por identificador', async () => {
    const user = userEvent.setup();
    const { commands } = setup([], () => json(relationship({ type: 'manufacturer', status: 'invited', source: store, target: factory, usable: false, actions: ['terminate'] }), 201));
    await user.click(await screen.findByRole('button', { name: 'Proponer vínculo' }));
    const options = within(screen.getByLabelText('El otro taller')).getAllByRole('option').map((option) => option.textContent);
    expect(options).toEqual(['Fabrica para nosotros', 'Instala para nosotros']);
    await user.type(screen.getByLabelText('Identificador del otro taller'), ' fabrica-norte ');
    fireEvent.change(screen.getByLabelText('Último día (opcional)'), { target: { value: '2020-01-01' } });
    expect((screen.getByRole('button', { name: 'Enviar propuesta' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Último día (opcional)'), { target: { value: '' } });
    await user.click(screen.getByRole('button', { name: 'Enviar propuesta' }));
    await screen.findByText('Espera su respuesta');
    const body = commands()[0]!.body as Record<string, unknown>;
    expect(body).toMatchObject({ type: 'manufacturer', counterparty_slug: 'fabrica-norte' });
    expect(body).not.toHaveProperty('valid_to');
    expect(body.capabilities).toHaveLength(8);
  });
});
