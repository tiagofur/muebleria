// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ManufacturingOrder, QuoteRevisionDetail } from '@granete/storage';
import { FactoryOrdersInbox, FactoryOrdersScreen, ManufacturingOrderPanel, StoreOrdersInbox } from './index';

const PROJECT = '10000000-0000-4000-8000-000000000001';
const Q1 = '20000000-0000-4000-8000-000000000001';
const LINK = '40000000-0000-4000-8000-000000000001';
const UNIT = '50000000-0000-4000-8000-000000000001';

const order = (extra: Partial<ManufacturingOrder> = {}): ManufacturingOrder => ({
  id: '30000000-0000-4000-8000-000000000001', project_id: PROJECT, project_name: 'Cocina Ríos', relationship_id: LINK, side: 'store',
  store: { id: '60000000-0000-4000-8000-000000000001', name: 'Tienda' }, factory: { id: '60000000-0000-4000-8000-000000000002', name: 'Fábrica Norte' },
  status: 'submitted', version: 1, quote_replaced: false, progress_shared: true, actions: ['cancel'],
  current: { number: 1, quote_revision_id: Q1, quote_revision_number: 1, catalog_publication_id: Q1, catalog_version: 1, price_policy_id: Q1, price_version: 1,
    currency: 'MXN', tax_included: false, total: 4000, requested_date: '2027-03-04', submitted_by: 'Vera', submitted_at: '2026-12-30T10:00:00Z',
    items: [{ furniture_instance_id: UNIT, product_id: Q1, product_code: 'BJ-60', product_name: 'Bajo', source_version: 1, price: 4000 }] },
  submissions: [], events: [{ to_status: 'submitted', by: 'store', submission_number: 1, at: '2026-12-30T10:00:00Z' }],
  created_at: '2026-12-30T10:00:00Z', updated_at: new Date().toISOString(), ...extra,
});
const quote = (extra: Partial<QuoteRevisionDetail> = {}) => ({ id: Q1, revisionNumber: 1, status: 'accepted', items: [{ furnitureInstanceId: UNIT, lifecycleStatus: 'active' }, { furnitureInstanceId: Q1, lifecycleStatus: 'removed' }],
  storePrices: { relationshipId: LINK, units: [], purchase: { version: 1, currency: 'MXN', taxIncluded: false, total: 4000 } }, ...extra }) as unknown as QuoteRevisionDetail;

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
const refused = (status: number, code: string, message: string, details = {}) =>
  ({ status, body: { code, message, fieldErrors: {}, requestId: 'r', retryable: false, details } });
const show = (node: ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
const reads = (current: () => ManufacturingOrder | null): Record<string, Route> => ({
  'GET /manufacturing-orders': () => ({ body: { items: current() ? [current()] : [] } }),
  'GET 000000000001': () => ({ body: current() }),
  'GET /production-releases': () => ({ body: [] }),
  'GET /designs': () => ({ body: [] }),
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('ManufacturingOrderPanel', () => {
  const panel = (quotes = [quote()]) => (
    <ManufacturingOrderPanel baseUrl="http://test.local/api" token="t" projectId={PROJECT} quoteRevisions={quotes} queryKey={['manufacturing-orders']} />);

  it('manda la cotización aceptada y recién avisa cuando el servidor contesta', async () => {
    let current: ManufacturingOrder | null = null;
    const calls = serve({ ...reads(() => current), 'POST /manufacturing-orders': () => { current = order(); return { status: 201, body: current }; } });
    show(panel());
    fireEvent.click(await screen.findByRole('button', { name: 'Enviar a la fábrica' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(screen.getByRole('dialog').textContent).toContain('1 mueble, $4,000.00 MXN de compra, sin impuesto');
    fireEvent.change(dialog.getByLabelText('Para cuándo lo querés (opcional)'), { target: { value: '2027-03-04' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Enviar pedido' }));
    expect(screen.queryByText(/Pedido enviado/)).toBeNull();
    expect((await screen.findByRole('status')).textContent).toBe('Pedido enviado a Fábrica Norte.');
    expect(calls.find((call) => call.key === 'POST /manufacturing-orders')!.body).toEqual({ relationship_id: LINK, quote_revision_id: Q1, requested_date: '2027-03-04' });
    expect(await screen.findByText('04/03/2027')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Enviar a la fábrica' })).toBeNull();
  });

  it('nombra los muebles que frenan el pedido y no lo da por enviado', async () => {
    serve({ ...reads(() => null), 'POST /manufacturing-orders': () => refused(409, 'MANUFACTURING_ORDER_QUOTE_INCOMPLETE', 'Hay muebles que la fábrica no publica',
      { units: [{ furniture_instance_id: UNIT, name: 'Bajo', reason: 'needs_factory_quote' }] }) });
    show(panel());
    fireEvent.click(await screen.findByRole('button', { name: 'Enviar a la fábrica' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Enviar pedido' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Bajo: lleva medidas u opciones que la fábrica tiene que cotizar');
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('contesta la pregunta de la fábrica con la cotización aceptada ahora', async () => {
    let current = order({ status: 'clarification_required', version: 3, quote_replaced: true, last_note: '¿Con zócalo?', actions: ['respond', 'cancel'],
      events: [{ from_status: 'factory_review', to_status: 'clarification_required', by: 'factory', submission_number: 1, note: '¿Con zócalo?', at: '2026-12-30T11:00:00Z' }] });
    const calls = serve({ ...reads(() => current), 'POST /respond': () => { current = order({ status: 'resubmitted', version: 4 }); return { body: current }; } });
    const next = '20000000-0000-4000-8000-000000000002';
    show(panel([quote({ status: 'superseded' as never }), quote({ id: next, revisionNumber: 2 })]));
    fireEvent.click(await screen.findByRole('button', { name: 'Responder' }));
    expect(screen.getByText('Fábrica Norte: ¿Con zócalo?')).toBeTruthy();
    const dialog = within(screen.getByRole('dialog'));
    const send = dialog.getByRole('button', { name: 'Reenviar pedido' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.change(dialog.getByLabelText('Tu respuesta'), { target: { value: ' Sí, blanco ' } });
    fireEvent.click(send);
    await screen.findByText('Reenviado');
    const sent = calls.find((call) => call.key === 'POST /respond')!;
    expect(sent.body).toEqual({ quote_revision_id: next, requested_date: '2027-03-04', note: 'Sí, blanco' });
    expect(sent.version).toContain('3');
  });

  it('si la fábrica se adelantó, cierra y muestra cómo quedó', async () => {
    let current = order();
    serve({ ...reads(() => current), 'POST /cancel': () => { current = order({ status: 'accepted', version: 3, actions: [] }); return refused(409, 'VERSION_CONFLICT', 'El pedido cambió'); } });
    show(panel());
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar pedido' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Por qué'), { target: { value: 'El cliente desistió' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Cancelar pedido' }));
    expect((await screen.findByRole('status')).textContent).toBe('El pedido cambió');
    await screen.findByText('Aceptado');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancelar pedido' })).toBeNull();
  });

  it('muestra la fecha comprometida, y tras un rechazo deja mandar otro', async () => {
    serve(reads(() => order({ status: 'scheduled', committed_date: '2027-04-10', actions: [] })));
    const { unmount } = show(panel());
    expect(await screen.findByText('10/04/2027')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    unmount();
    serve(reads(() => order({ status: 'rejected', last_note: 'No llegamos', actions: [] })));
    show(panel());
    expect(await screen.findByRole('button', { name: 'Enviar otro pedido' })).toBeTruthy();
  });

  it('sin cotización aceptada explica qué falta, y sin fábrica no aparece', async () => {
    serve(reads(() => null));
    const { unmount } = show(panel([quote({ status: 'published' as never })]));
    expect(await screen.findByText(/Cuando el cliente acepte/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    unmount();
    const { container } = show(panel([quote({ storePrices: undefined })]));
    expect(container.textContent).toBe('');
  });

  it('si no se puede leer el pedido no ofrece mandar otro', async () => {
    serve({ 'GET /manufacturing-orders': () => refused(500, 'INTERNAL_ERROR', 'x') });
    show(panel());
    expect((await screen.findByRole('alert')).textContent).toContain('No se pudo cargar');
    expect(screen.queryByRole('button', { name: 'Enviar a la fábrica' })).toBeNull();
  });
});

describe('StoreOrdersInbox', () => {
  const inbox = (onOpenQuote = vi.fn()) => <StoreOrdersInbox baseUrl="http://test.local/api" token="t" queryKey={['manufacturing-orders']} onOpenQuote={onOpenQuote} />;

  it('pone primero lo que espera una respuesta y después lo reciente', async () => {
    const lists: Record<string, readonly ManufacturingOrder[]> = {
      open: [order({ status: 'clarification_required', last_note: '¿Con zócalo?' }), order({ id: 'b', project_name: 'Enviada' }),
        order({ id: 'c', project_name: 'Baño', status: 'scheduled', committed_date: '2027-04-10' })],
      closed: [order({ id: 'd', project_name: 'Vieja', status: 'rejected', updated_at: '2020-01-01T00:00:00Z' })],
    };
    serve({ 'GET /manufacturing-orders': (_, url) => ({ body: { items: lists[url.searchParams.get('state')!] } }) });
    const onOpenQuote = vi.fn();
    show(inbox(onOpenQuote));
    fireEvent.click(await screen.findByRole('button', { name: 'Responder' }));
    expect(onOpenQuote).toHaveBeenCalledWith(PROJECT, Q1);
    expect(screen.getAllByRole('listitem').map((item) => item.getAttribute('aria-label'))).toEqual(['Pedido de Cocina Ríos', 'Pedido de Baño']);
    expect(screen.getByText('10/04/2027')).toBeTruthy();
  });

  it('sin novedades no ocupa lugar', async () => {
    const calls = serve({ 'GET /manufacturing-orders': () => ({ body: { items: [order()] } }) });
    const { container } = show(inbox());
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(container.textContent).toBe('');
  });
});

describe('la fábrica', () => {
  const ID = '30000000-0000-4000-8000-000000000001';
  const theirs = (extra: Partial<ManufacturingOrder> = {}) => order({ side: 'factory', actions: ['start_review'], ...extra });
  const screenOf = (orderId: string | null, onOpenOrder = vi.fn(), canRelease = true, onOpenEngineering = vi.fn()) => (
    <FactoryOrdersScreen baseUrl="http://test.local/api" token="t" queryKey={['manufacturing-orders']} orderId={orderId} onOpenOrder={onOpenOrder}
      canRelease={canRelease} onOpenEngineering={onOpenEngineering} />);

  it('pone primero lo que espera una respuesta y abre el pedido', async () => {
    serve({ 'GET /manufacturing-orders': (_, url) => {
      expect(url.searchParams.get('side')).toBe('factory');
      return { body: { items: [theirs({ id: 'c', project_name: 'Baño', status: 'in_production', committed_date: '2027-04-10' }), theirs({ id: 'b', project_name: 'Placard', status: 'accepted' }), theirs()] } };
    } });
    const onOpenOrder = vi.fn();
    show(screenOf(null, onOpenOrder));
    const first = within(await screen.findByRole('region', { name: 'Esperan tu respuesta' }));
    expect(first.getByRole('listitem').textContent).toContain('Tienda · 1 mueble · $4,000.00 MXN · lo piden para el 04/03/2027');
    expect(screen.getAllByRole('listitem').map((item) => item.getAttribute('aria-label'))).toEqual(['Pedido de Cocina Ríos', 'Pedido de Placard', 'Pedido de Baño']);
    fireEvent.click(first.getByRole('button', { name: 'Ver pedido' }));
    expect(onOpenOrder).toHaveBeenCalledWith(ID);
  });

  it('ofrece sólo lo que dice el servidor, con el paso que sigue primero', async () => {
    serve(reads(() => theirs({ status: 'factory_review', version: 2, quote_replaced: true, actions: ['request_clarification', 'reject'] })));
    show(screenOf(ID));
    expect(await screen.findByText(/Pedile una aclaración/)).toBeTruthy();
    const actions = within(screen.getByRole('region', { name: 'Pedido' })).getAllByRole('button').map((button) => button.textContent);
    expect(actions).toEqual(['Pedir aclaración', 'Rechazar']);
  });

  it('compromete la fecha que pidió la tienda y avisa cuando quedó', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-30T12:00:00Z'), toFake: ['Date'] });
    let current = theirs({ status: 'accepted', version: 3, actions: ['cancel', 'schedule'] });
    const calls = serve({ ...reads(() => current), 'POST /schedule': () => { current = theirs({ status: 'scheduled', version: 4, committed_date: '2027-03-04', actions: ['cancel', 'reschedule', 'start_production'] }); return { body: current }; } });
    show(screenOf(ID));
    fireEvent.click(await screen.findByRole('button', { name: 'Poner fecha' }));
    const dialog = within(screen.getByRole('dialog'));
    expect((dialog.getByLabelText('Fecha comprometida') as HTMLInputElement).value).toBe('2027-03-04');
    fireEvent.click(dialog.getByRole('button', { name: 'Poner fecha' }));
    expect((await screen.findByRole('status')).textContent).toBe('Le pusiste fecha al pedido.');
    expect(calls.find((call) => call.key === 'POST /schedule')).toMatchObject({ body: { committed_date: '2027-03-04' } });
    expect(await screen.findByRole('button', { name: 'Marcar en producción' })).toBeTruthy();
    // Otra fecha necesita ser otra, y un motivo.
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar fecha' }));
    const change = within(screen.getByRole('dialog'));
    const save = change.getByRole('button', { name: 'Cambiar fecha' }) as HTMLButtonElement;
    fireEvent.change(change.getByLabelText('Fecha comprometida'), { target: { value: '2027-03-04' } });
    fireEvent.change(change.getByLabelText('Por qué cambia'), { target: { value: 'Falta material' } });
    expect(save.disabled).toBe(true);
    fireEvent.change(change.getByLabelText('Fecha comprometida'), { target: { value: '2027-03-11' } });
    expect(save.disabled).toBe(false);
    vi.useRealTimers();
  });

  describe('libera a producción', () => {
    const DESIGN = '70000000-0000-4000-8000-000000000001';
    const revision = (n: number, status = 'approved') => ({ id: `80000000-0000-4000-8000-00000000000${n}`, design_id: DESIGN, revision_number: n, source_type: 'sketchup', status, created_at: '2026-12-30T10:00:00Z', items: [] });
    const release = (n: number, organization: string) => ({ id: `90000000-0000-4000-8000-00000000000${n}`, project_id: PROJECT, organization_id: organization, release_number: n,
      design_revision_id: revision(n).id, design_revision_number: n, quote_revision_id: Q1, manufacturing_fingerprint: `sha256-${'0'.repeat(64)}`, status: 'active',
      released_by: Q1, released_at: '2026-12-30T12:00:00Z', staleness: { manufacturing_stale: false, current_design_revision_id: null, current_design_revision_number: null } });
    const accepted = theirs({ status: 'accepted', version: 3, actions: ['schedule'] });
    const designs = { 'GET /designs': () => ({ body: [{ id: DESIGN, project_id: PROJECT, name: 'Cocina', status: 'active', created_at: '2026-12-30T10:00:00Z', updated_at: '2026-12-30T10:00:00Z' }] }) };
    const section = async () => within(await screen.findByRole('region', { name: 'Liberación a producción' }));

    it('sin un diseño aprobado dice qué falta, y antes de aceptar no aparece', async () => {
      serve({ ...reads(() => accepted), ...designs, 'GET /revisions': () => ({ body: [revision(1, 'published')] }) });
      const { unmount } = show(screenOf(ID));
      expect(await (await section()).findByText('Falta que la tienda publique y apruebe el diseño de la obra.')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Liberar a producción' })).toBeNull();
      unmount();
      serve(reads(() => theirs()));
      show(screenOf(ID));
      await screen.findByRole('region', { name: 'Pedido' });
      expect(screen.queryByRole('region', { name: 'Liberación a producción' })).toBeNull();
    });

    it('libera la última revisión aprobada con la cotización del pedido, y dice qué mueble la frena', async () => {
      const releases: unknown[] = [release(1, accepted.store.id)];
      let answer: ReturnType<Route> = refused(409, 'CONFLICT', 'La revisión no puede resolverse para fabricación', { blocker: 'release_snapshot_resolution', furnitureInstanceId: UNIT, reason: 'los materiales del diseño no son los del pedido' });
      const calls = serve({ ...reads(() => accepted), ...designs, 'GET /revisions': () => ({ body: [revision(1), revision(2)] }),
        'GET /production-releases': () => ({ body: releases }), 'POST /production-releases': () => answer });
      const onOpenEngineering = vi.fn();
      show(screenOf(ID, vi.fn(), true, onOpenEngineering));
      const release1 = await section();
      expect(await release1.findByText(/La tienda también liberó esta obra/)).toBeTruthy();
      fireEvent.click(release1.getByRole('button', { name: 'Liberar a producción' }));
      const dialog = within(screen.getByRole('dialog'));
      expect(dialog.getByText('Diseño: Cocina, revisión 2.')).toBeTruthy();
      fireEvent.click(dialog.getByRole('button', { name: 'Liberar a producción' }));
      expect((await dialog.findByRole('alert')).textContent).toContain('Bajo: los materiales del diseño no son los del pedido');
      const done = release(2, accepted.factory.id);
      answer = { status: 201, body: done };
      releases.push(done);
      fireEvent.click(dialog.getByRole('button', { name: 'Liberar a producción' }));
      expect((await screen.findByRole('status')).textContent).toBe('Liberaste la obra a producción. Es la liberación 2.');
      expect(calls.filter((call) => call.key === 'POST /production-releases').at(-1)!.body).toEqual({ design_revision_id: revision(2).id, quote_revision_id: Q1 });
      fireEvent.click(await screen.findByRole('button', { name: 'Ver en Ingeniería' }));
      expect(onOpenEngineering).toHaveBeenCalledWith(PROJECT, done.id);
      expect(screen.queryByRole('button', { name: 'Liberar a producción' })).toBeNull();
    });

    it('quien no libera lo lee y no tiene el botón', async () => {
      serve({ ...reads(() => accepted), ...designs, 'GET /revisions': () => ({ body: [revision(1)] }) });
      show(screenOf(ID, vi.fn(), false));
      expect(await screen.findByText('La liberan administración, gerencia de producción o ingeniería.')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Liberar a producción' })).toBeNull();
    });
  });

  it('avisa cuando la tienda no va a ver el avance', async () => {
    serve(reads(() => theirs({ status: 'accepted', version: 3, progress_shared: false, actions: ['cancel', 'schedule'] })));
    show(screenOf(ID));
    expect(await screen.findByText(/La tienda no ve la fecha ni el avance/)).toBeTruthy();
  });

  it('un rechazo del servidor queda en el diálogo; si la tienda se adelantó, muestra cómo quedó', async () => {
    let current = theirs({ status: 'factory_review', version: 2, actions: ['accept', 'reject'] });
    let answer = refused(409, 'RELATIONSHIP_NOT_ACTIVE', 'El vínculo no está activo');
    serve({ ...reads(() => current), 'POST /accept': () => answer });
    show(screenOf(ID));
    fireEvent.click(await screen.findByRole('button', { name: 'Aceptar' }));
    const accept = () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Aceptar' }));
    accept();
    expect((await screen.findByRole('alert')).textContent).toBe('El vínculo no está activo');
    answer = refused(409, 'VERSION_CONFLICT', 'El pedido cambió');
    current = theirs({ status: 'cancelled', version: 3, last_note: 'El cliente desistió', actions: [] });
    accept();
    expect((await screen.findByRole('status')).textContent).toBe('El pedido cambió');
    expect(await screen.findByText(/El cliente desistió/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Aceptar' })).toBeNull();
  });

  it('las obras sin pedido dicen qué hay registrado y qué le falta a la tienda', async () => {
    const project = (name: string, extra: object) => ({ project_id: name, project_name: name, store: { id: 's', name: 'Tienda' }, created_at: '2026-05-04T12:00:00Z', ...extra });
    serve({
      'GET /manufacturing-orders': () => ({ body: { items: [] } }),
      'GET /missing': (_, url) => url.searchParams.get('cursor')
        ? { body: { items: [project('Vestidor', { evidence: 'sold_without_quote' })] } }
        : { body: { next_cursor: 'c', items: [project('Cocina', { evidence: 'ready_to_send', quote_revision_number: 2 }),
          project('Baño', { evidence: 'quote_without_catalog', quote_revision_number: 1 }), project('Placard', { evidence: 'released', quote_revision_number: 1, released_at: '2026-06-10T12:00:00Z' })] } },
    });
    show(screenOf(null));
    fireEvent.click(await screen.findByRole('tab', { name: 'Obras sin pedido' }));
    const said = async (name: string) => (await screen.findByRole('listitem', { name: `Obra ${name}` })).textContent;
    expect(await said('Cocina')).toContain('Q2 aceptada');
    expect(await said('Cocina')).toContain('Falta que la tienda te mande el pedido.');
    expect(await said('Baño')).toContain('tiene que cotizarla de nuevo');
    expect(await said('Placard')).toContain('Liberada a producción el');
    fireEvent.click(screen.getByRole('button', { name: 'Ver más' }));
    expect(await said('Vestidor')).toContain('no tiene una cotización aceptada');
  });

  it('el Inicio cuenta lo que hay que atender y sin eso no ocupa lugar', async () => {
    let items = [theirs(), theirs({ id: 'b', project_name: 'Placard', status: 'accepted' }), theirs({ id: 'c', status: 'in_production' })];
    const calls = serve({ 'GET /manufacturing-orders': () => ({ body: { items } }) });
    const inbox = () => <FactoryOrdersInbox baseUrl="http://test.local/api" token="t" queryKey={['manufacturing-orders']} onOpenOrder={vi.fn()} />;
    const { unmount } = show(inbox());
    expect((await screen.findByRole('heading', { name: /Pedidos de tiendas por atender/ })).textContent).toContain('2');
    unmount();
    items = [items[2]!];
    const { container } = show(inbox());
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(container.textContent).toBe('');
  });
});
