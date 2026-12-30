// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InstallationOrder, InstallationWork } from '@granete/storage';
import { AssignedInstallations, AssignedInstallationScreen, InstallationOrderPanel, InstallationOrdersInbox } from './index';

const PROJECT = '10000000-0000-4000-8000-000000000001';
const ORDER = '30000000-0000-4000-8000-000000000001';
const STORE = '60000000-0000-4000-8000-000000000001';
const PARTNER = '60000000-0000-4000-8000-000000000003';
const LINK = '40000000-0000-4000-8000-000000000001';
const UNIT = '50000000-0000-4000-8000-000000000001';

const order = (extra: Partial<InstallationOrder> = {}): InstallationOrder => ({
  id: ORDER, project_id: PROJECT, project_name: 'Cocina Ríos', seller: { id: STORE, name: 'Tienda' }, installer: { id: PARTNER, name: 'Montajes Sur' },
  assigns: true, installs: false, status: 'assigned', scheduled_from: '2027-03-04', scheduled_to: '2027-03-05', service_scope: 'Cocina completa', version: 1,
  actions: ['assign', 'plan', 'cancel'], events: [{ action: 'create', to_status: 'assigned', at: '2026-12-30T10:00:00Z' }],
  created_at: '2026-12-30T10:00:00Z', updated_at: '2026-12-30T10:00:00Z', ...extra,
});
const mine = (extra: Partial<InstallationOrder> = {}) => order({ assigns: false, installs: true, actions: ['accept', 'decline'], ...extra });
const job = (extra: Partial<InstallationWork> = {}): InstallationWork => ({
  order: mine({ status: 'accepted' }), customer_name: 'Familia Ríos', customer_phone: '555-1234', site_address: 'Calle 8',
  units: [{ id: UNIT, name: 'Bajo', quantity: 1, state: 'ready' }], job_status: 'planned', closeout_checks: [], closeout_ready: false, ...extra,
});
const relationship = (extra = {}) => ({ id: LINK, type: 'installation_partner', status: 'active', source: { id: STORE, name: 'Tienda', slug: 'tienda', type: 'store' },
  target: { id: PARTNER, name: 'Montajes Sur', slug: 'montajes', type: 'dealer' }, capabilities: ['installation_order:assign', 'installation_order:execute'],
  terms_version: 1, pending_terms: null, valid_from: '2026-12-30T10:00:00Z', valid_to: null, status_reason: null, usable: true, open_work_count: 0, actions: [],
  created_at: '2026-12-30T10:00:00Z', updated_at: '2026-12-30T10:00:00Z', version: 1, ...extra });

type Route = (body: Record<string, unknown>, url: URL) => { status?: number; body: unknown };
/** Contesta por método y final de la ruta; lo demás falla con ruido. */
function serve(routes: Record<string, Route>) {
  const calls: { key: string; body: Record<string, unknown>; version: string | null }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit) => {
    const url = new URL(input, 'http://test.local');
    const key = Object.keys(routes).find((name) => name.startsWith(`${init.method} `) && url.pathname.endsWith(name.slice(name.indexOf(' ') + 1)));
    if (!key) throw new Error(`sin respuesta para ${init.method} ${url.pathname}`);
    const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    calls.push({ key, body, version: new Headers(init.headers).get('If-Match') });
    const answer = routes[key]!(body, url);
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers: { 'Content-Type': 'application/json' } });
  }));
  return calls;
}
const refused = (status: number, code: string, message: string) =>
  ({ status, body: { code, message, fieldErrors: {}, requestId: 'r', retryable: false, details: {} } });
const show = (node: ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
const reads = (current: () => InstallationOrder | null, partners: readonly unknown[] = [relationship()]): Record<string, Route> => ({
  'GET /installation-orders': () => ({ body: { items: current() ? [current()] : [] } }),
  'GET 000000000001': () => ({ body: current() }),
  'GET /organization-relationships': () => ({ body: { items: partners, next_cursor: null } }),
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('InstallationOrderPanel', () => {
  const panel = (extra = {}) => (
    <InstallationOrderPanel baseUrl="http://test.local/api" token="t" projectId={PROJECT} organizationId={STORE} factoryMakesIt sold queryKey={['installation-orders']} {...extra} />
  );

  it('encarga la obra a un taller vinculado, con fecha', async () => {
    let current: InstallationOrder | null = null;
    const calls = serve({ ...reads(() => current, [relationship(), relationship({ id: UNIT, usable: false, target: { id: UNIT, name: 'Suspendido', slug: 's', type: 'dealer' } }),
      relationship({ id: PROJECT, source: { id: UNIT, name: 'Otro', slug: 'o', type: 'store' }, target: { id: STORE, name: 'Nos encarga', slug: 'n', type: 'store' } })]),
    'POST /installation-orders': () => ({ body: (current = order()) }) });
    show(panel());
    fireEvent.click(await screen.findByRole('button', { name: 'Elegir quién instala' }));
    const dialog = within(screen.getByRole('dialog'));
    const select = dialog.getByLabelText('Quién instala');
    await within(select).findByRole('option', { name: 'Montajes Sur' });
    expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual(['Elegí un taller', 'Nosotros', 'La fábrica que hace la obra', 'Montajes Sur']);
    fireEvent.change(select, { target: { value: LINK } });
    fireEvent.change(dialog.getByLabelText('Desde (opcional)'), { target: { value: '2027-03-04' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Encargar instalación' }));
    expect(await screen.findByText('Elegiste quién instala.')).toBeTruthy();
    expect(calls.find((call) => call.key.startsWith('POST'))!.body).toEqual({ project_id: PROJECT, installer: 'partner', relationship_id: LINK, scheduled_from: '2027-03-04' });
    expect(await screen.findByText('Montajes Sur')).toBeTruthy();
    expect(screen.getByText('Falta que acepte')).toBeTruthy();
  });

  it('cambiar pide motivo y muestra por qué no se puede', async () => {
    const calls = serve({ ...reads(() => order({ status: 'accepted' })), 'POST /assign': () => refused(409, 'INSTALLATION_OPEN_VISITS', 'Hay visitas agendadas') });
    show(panel());
    fireEvent.click(await screen.findByRole('button', { name: 'Cambiar quién instala' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Quién instala'), { target: { value: 'seller' } });
    const save = dialog.getByRole('button', { name: 'Cambiar' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(dialog.getByLabelText('Por qué cambia'), { target: { value: 'No llegan' } });
    fireEvent.click(save);
    expect((await dialog.findByRole('alert')).textContent).toBe('Hay visitas agendadas');
    expect(calls.find((call) => call.key === 'POST /assign')).toMatchObject({ body: { installer: 'seller', note: 'No llegan' }, version: expect.stringContaining('1') });
  });

  it('no aparece en un taller que fabrica e instala lo suyo', async () => {
    const calls = serve(reads(() => null, []));
    const { container } = show(panel({ factoryMakesIt: false }));
    await vi.waitFor(() => expect(calls.some((call) => call.key === 'GET /organization-relationships')).toBe(true));
    await vi.waitFor(() => expect(container.textContent).toBe(''));
  });

  it('antes de vender la obra no deja encargarla', async () => {
    serve(reads(() => null));
    show(panel({ sold: false }));
    expect(await screen.findByText(/cuando el cliente acepte la cotización/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Elegir quién instala' })).toBeNull();
  });
});

describe('AssignedInstallations', () => {
  it('muestra lo encargado por otros, no lo propio', async () => {
    const onOpen = vi.fn();
    serve({ 'GET /installation-orders': () => ({ body: { items: [mine(), order({ id: UNIT, project_name: 'Propia', installs: true })] } }) });
    show(<AssignedInstallations baseUrl="http://test.local/api" token="t" queryKey={['installation-orders']} onOpenOrder={onOpen} empty={<p>vacío</p>} />);
    const group = await screen.findByRole('group', { name: 'Esperan tu respuesta' });
    expect(screen.queryByText('Propia')).toBeNull();
    expect(screen.queryByText('vacío')).toBeNull();
    fireEvent.click(within(group).getByRole('button', { name: 'Ver instalación' }));
    expect(onOpen).toHaveBeenCalledWith(ORDER);
  });

  it('sin encargos deja lo de siempre', async () => {
    const calls = serve({ 'GET /installation-orders': () => ({ body: { items: [] } }) });
    show(<AssignedInstallations baseUrl="http://test.local/api" token="t" queryKey={['installation-orders']} onOpenOrder={vi.fn()} empty={<p>vacío</p>} />);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(await screen.findByText('vacío')).toBeTruthy();
    expect(screen.queryByTestId('assigned-installations')).toBeNull();
  });
});

describe('InstallationOrdersInbox', () => {
  const inbox = (extra = {}) => (
    <InstallationOrdersInbox baseUrl="http://test.local/api" token="t" queryKey={['installation-orders']} canAnswer onOpenOrder={vi.fn()} onOpenProject={vi.fn()} {...extra} />
  );

  it('avisa lo que nos encargaron y lo que nos devolvieron', async () => {
    const onOpenOrder = vi.fn();
    const onOpenProject = vi.fn();
    serve({ 'GET /installation-orders': () => ({ body: { items: [mine(), order({ id: UNIT, project_name: 'Devuelta', status: 'planning', installer: undefined }), order({ id: LINK, project_name: 'Esperando' })] } }) });
    show(inbox({ onOpenOrder, onOpenProject }));
    fireEvent.click(await screen.findByRole('button', { name: 'Ver y contestar' }));
    expect(onOpenOrder).toHaveBeenCalledWith(ORDER);
    fireEvent.click(within(screen.getByRole('listitem', { name: 'Instalación de Devuelta' })).getByRole('button', { name: 'Elegir quién instala' }));
    expect(onOpenProject).toHaveBeenCalledWith(PROJECT);
    expect(screen.queryByText('Esperando')).toBeNull();
  });

  it('no ocupa lugar sin nada que hacer', async () => {
    const calls = serve({ 'GET /installation-orders': () => ({ body: { items: [mine()] } }) });
    const { container } = show(inbox({ canAnswer: false }));
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(container.textContent).toBe('');
  });
});

describe('AssignedInstallationScreen', () => {
  const view = (extra = {}) => (
    <AssignedInstallationScreen baseUrl="http://test.local/api" token="t" queryKey={['installation-orders']} orderId={ORDER} organizationId={PARTNER} canWork canSignOff
      onBack={vi.fn()} hasProject={() => false} onOpenProject={vi.fn()} {...extra} />
  );

  it('se acepta y recién ahí aparecen los datos del cliente y el trabajo', async () => {
    let current = mine();
    const calls = serve({ ...reads(() => current), 'GET /work': () => current.status === 'accepted' ? { body: job() } : refused(409, 'INSTALLATION_NOT_IN_CHARGE', 'Todavía no la aceptó'),
      'POST /accept': () => ({ body: (current = mine({ status: 'accepted', version: 2, actions: ['decline'] })) }) });
    show(view());
    expect(await screen.findByText(/aparecen cuando la aceptás/)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Programar visita' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Aceptar' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Aceptar' }));
    expect(await screen.findByText('Calle 8')).toBeTruthy();
    expect(screen.getByText('Bajo')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Programar visita' })).toBeTruthy();
    expect(calls.find((call) => call.key === 'POST /accept')!.body).toEqual({});
  });

  it('programa una visita y marca muebles instalados', async () => {
    const calls = serve({ ...reads(() => mine({ status: 'accepted', actions: ['decline'] })), 'GET /work': () => ({ body: job() }),
      'PUT /work': (body) => ({ body: job({ installation: body as unknown as NonNullable<InstallationWork['installation']> }) }),
      'POST /install-units': () => ({ body: job({ units: [{ id: UNIT, name: 'Bajo', quantity: 1, state: 'installed' }] }) }) });
    show(view());
    fireEvent.click(await screen.findByRole('button', { name: 'Programar visita' }));
    fireEvent.change(screen.getByLabelText('Fecha de la visita'), { target: { value: '2027-03-04' } });
    fireEvent.change(screen.getByLabelText('Crew de la visita'), { target: { value: 'Ana, Beto' } });
    fireEvent.click(screen.getByRole('button', { name: 'Programar' }));
    expect(await screen.findByText('Programaste la visita.')).toBeTruthy();
    expect(calls.find((call) => call.key === 'PUT /work')!.body).toMatchObject({ project_id: PROJECT, visits: [{ date: '2027-03-04', crew: ['Ana', 'Beto'], status: 'scheduled' }] });
    expect(screen.getByText(/Ana, Beto/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Marcar instalado Bajo' }));
    expect(await screen.findByText('Marcaste un mueble instalado.')).toBeTruthy();
    expect(calls.find((call) => call.key === 'POST /install-units')!.body).toEqual({ unit_ids: [UNIT] });
    expect(screen.queryByRole('button', { name: /Marcar instalado/ })).toBeNull();
  });

  it('firma la conformidad pero no cierra la obra', async () => {
    const signed = { id: 'j', project_id: PROJECT, visits: [], field_issues: [], punch_items: [], created_at: '2026-12-30T10:00:00Z', closeout: { signed_off_by: 'Ríos', signed_off_at: '2026-12-30T10:00:00Z' } };
    serve({ ...reads(() => mine({ status: 'accepted', actions: ['decline'] })), 'GET /work': () => ({ body: job({ job_status: 'completed', installation: signed, units: [{ id: UNIT, name: 'Bajo', quantity: 1, state: 'installed' }] }) }) });
    show(view());
    expect(await screen.findByText(/Conformidad firmada por Ríos\. La obra la cierra el taller que te la encargó/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cerrar proyecto' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Completar instalación' })).toBeNull();
  });

  it('una obra que ya tenemos se trabaja donde siempre', async () => {
    const onOpenProject = vi.fn();
    const calls = serve(reads(() => mine({ status: 'accepted', actions: ['decline'] })));
    show(view({ hasProject: () => true, onOpenProject }));
    fireEvent.click(await screen.findByRole('button', { name: 'Ver visitas y pendientes' }));
    expect(onOpenProject).toHaveBeenCalledWith(PROJECT);
    expect(calls.some((call) => call.key.endsWith('/work'))).toBe(false);
  });
});
