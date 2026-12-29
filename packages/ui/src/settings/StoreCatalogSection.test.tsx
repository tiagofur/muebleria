/**
 * El catálogo de la fábrica visto desde la tienda (#454): qué se ofrece, qué
 * cambia y qué viaja al empezar, actualizar o dejar de usarlo.
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { StoreCatalogSubscription } from '@granete/storage';
import { StoreCatalogSection } from './StoreCatalogSection';

const uuid = (n: number) => `10000000-0000-4000-8000-00000000000${n}`;
const factory = { id: uuid(8), name: 'Fábrica Norte', slug: 'fabrica-norte', type: 'factory' as const };
const store = { id: uuid(9), name: 'Tienda Sur', slug: 'tienda-sur', type: 'store' as const };
const offer = (version: number, count = 12) => ({ publication_id: uuid(version), version, published_at: '2026-01-02T12:00:00Z', product_count: count });
const subscription = (over: Partial<StoreCatalogSubscription> = {}): StoreCatalogSubscription => ({
  id: uuid(7), relationship_id: uuid(6), store, factory, status: 'active', publication_id: uuid(1), catalog_version: 1, publication_status: 'published',
  update: null, can_update: false, created_at: '2026-01-03T12:00:00Z', last_applied_at: '2026-01-03T12:00:00Z', ended_at: null, version: 4, ...over,
});
const product = (n: number, name: string) => ({ product_id: uuid(n), source_version: 1, checksum: 'c', code: `BJ-${n}`, name, category_id: null, furniture_type: '',
  width_mm: 600, height_mm: 720, depth_mm: 560, base_mode: '', presets: [], parameters: [], choices: [] });

type Call = { readonly method: string; readonly path: string; readonly body: unknown; readonly ifMatch: string | null };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const apiError = (code: string, message: string, status: number) =>
  json({ code, message, fieldErrors: {}, requestId: 'request-454', retryable: false, details: {} }, status);

function setup({ offers = [] as readonly unknown[], used = [] as readonly StoreCatalogSubscription[], canManage = true }, respond: (call: Call) => Response = () => json({})) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
    const call = { method: init?.method ?? 'GET', path: String(url).replace('http://api', ''), body: init?.body ? JSON.parse(String(init.body)) : undefined,
      ifMatch: new Headers(init?.headers).get('If-Match') };
    calls.push(call);
    if (call.path === '/catalog-offers') return json({ items: offers });
    if (call.path === '/catalog-subscriptions' && call.method === 'GET') return json({ items: used, next_cursor: null });
    return respond(call);
  }));
  render(<StoreCatalogSection baseUrl="http://api" token="token" currency="MXN" canManage={canManage} />);
  return { calls, commands: () => calls.filter((call) => call.method !== 'GET') };
}

const update = { subscription_id: uuid(7), current_version: 1, update: offer(2), breaking: true, customized_product_ids: [uuid(3)], changes: [
  { kind: 'product_changed', id: uuid(3), code: 'BJ-3', name: 'Bajo 60', areas: ['measures'], breaking: true },
  { kind: 'product_added', id: uuid(4), code: 'BJ-4', name: 'Alacena', areas: [], breaking: false }] };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('StoreCatalogSection', () => {
  it('empieza con la versión que se le ofreció', async () => {
    const user = userEvent.setup();
    const { commands } = setup({ offers: [{ relationship_id: uuid(6), factory, offer: offer(1) }] }, () => json(subscription(), 201));
    await user.click(await screen.findByRole('button', { name: 'Empezar a usarlo' }));
    expect(commands()).toHaveLength(0);
    await user.click(screen.getAllByRole('button', { name: 'Empezar a usarlo' }).at(-1)!);
    await screen.findByText('Ya usás la versión 1 del catálogo de Fábrica Norte.');
    expect(commands().map((call) => call.body)).toEqual([{ relationship_id: uuid(6), publication_id: uuid(1) }]);
  });

  it('muestra qué cambia antes de aplicar, con lo propio de la tienda', async () => {
    const user = userEvent.setup();
    const { commands } = setup({ used: [subscription({ update: offer(2), can_update: true })] }, (call) =>
      call.path.endsWith('/update') ? json(update) : json(subscription({ catalog_version: 2, publication_id: uuid(2), version: 5 })));
    await user.click(await screen.findByRole('button', { name: 'Ver qué cambia' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('Bajo 60, cambia: medidas No es compatible con la anterior');
    expect(dialog.textContent).toContain('Tienen datos propios de tu tienda, que se conservan: Bajo 60.');
    await user.click(screen.getByRole('button', { name: 'Usar la versión 2' }));
    await screen.findByText('Ya usás la versión 2 del catálogo de Fábrica Norte.');
    expect(commands()).toMatchObject([{ path: `/catalog-subscriptions/${uuid(7)}:apply`, body: { publication_id: uuid(2) }, ifMatch: '"v4"' }]);
  });

  it('si la fábrica retiró esa versión, cierra y trae lo vigente', async () => {
    const user = userEvent.setup();
    const { calls } = setup({ used: [subscription({ update: offer(2), can_update: true })] }, (call) =>
      call.path.endsWith('/update') ? json(update) : apiError('CATALOG_VERSION_UNAVAILABLE', 'La fábrica no ofrece esa versión', 409));
    await user.click(await screen.findByRole('button', { name: 'Ver qué cambia' }));
    await user.click(await screen.findByRole('button', { name: 'Usar la versión 2' }));
    expect((await screen.findByRole('alert')).textContent).toBe('La fábrica no ofrece esa versión');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls.filter((call) => call.path === '/catalog-offers')).toHaveLength(2);
  });

  it('gerencia de ventas mira y no decide', async () => {
    const user = userEvent.setup();
    setup({ offers: [{ relationship_id: uuid(5), factory, offer: offer(1) }], used: [subscription({ update: offer(2), can_update: true })], canManage: false }, () => json(update));
    await screen.findByText('Administración decide cuándo empezar a usarlo.');
    expect(screen.queryByRole('button', { name: 'Empezar a usarlo' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Dejar de usarlo' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Ver qué cambia' }));
    await screen.findByRole('dialog');
    expect(screen.queryByRole('button', { name: /Usar la versión/ })).toBeNull();
  });

  it('dice por qué no puede actualizar', async () => {
    setup({ used: [
      subscription({ update: offer(2), publication_status: 'retired' }),
      subscription({ id: uuid(5), factory: { ...factory, name: 'Fábrica Oeste' }, status: 'suspended' })] });
    await screen.findByText(/tiene que incluir «Recibir actualizaciones del catálogo»/);
    expect(screen.getByText(/La fábrica ya no ofrece esta versión/)).toBeTruthy();
    expect(screen.getByText('En pausa')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Ver qué cambia' })).toBeNull();
  });

  it('junta todas las páginas de muebles, con el nombre de la tienda y los ocultos', async () => {
    const user = userEvent.setup();
    const overlay = { product_id: uuid(4), display_name: 'Alacena Premium', description: '', category_name: 'Cocinas', sort_order: null, hidden: true, unavailable: false,
      retail_price: null, retail_currency: null, notes: '', updated_at: '2026-01-03T12:00:00Z', version: 1 };
    const { calls } = setup({ used: [subscription()] }, (call) => json(call.path.includes('cursor=')
      ? { items: [{ product: product(4, 'Alacena'), overlay }], options: [], categories: [], next_cursor: null }
      : { items: [{ product: product(3, 'Bajo 60'), overlay: null }], options: [], categories: [], next_cursor: uuid(3) }));
    await user.click(await screen.findByRole('button', { name: 'Ver muebles' }));
    await screen.findByText('Alacena Premium');
    expect(screen.getByText('Bajo 60')).toBeTruthy();
    expect(screen.getByText('Oculto')).toBeTruthy();
    expect(calls.at(-1)!.path).toContain(`publication_id=${uuid(1)}&include_hidden=true`);
    await user.type(screen.getByRole('searchbox'), 'cocinas');
    expect(screen.queryByText('Bajo 60')).toBeNull();
  });

  it('guarda los datos de la tienda completos y sobre la versión que leyó', async () => {
    const user = userEvent.setup();
    const overlay = { product_id: uuid(3), display_name: 'Bajo Clásico', description: 'Con zócalo', category_name: '', sort_order: 5, hidden: false, unavailable: false,
      retail_price: 1500, retail_currency: 'USD', notes: '', updated_at: '2026-01-03T12:00:00Z', version: 3 };
    const { commands } = setup({ used: [subscription()], canManage: false }, (call) => call.method === 'PUT' ? json({ ...overlay, version: 4 })
      : json({ items: [{ product: product(3, 'Bajo 60'), overlay }, { product: product(4, 'Alacena'), overlay: null }], options: [], categories: [], next_cursor: null }));
    await user.click(await screen.findByRole('button', { name: 'Ver muebles' }));
    await user.click(await screen.findByRole('button', { name: 'Editar Bajo Clásico' }));
    const price = screen.getByLabelText('Precio de referencia (USD)');
    await user.clear(price);
    await user.type(price, '1750.5');
    await user.clear(screen.getByLabelText('Orden'));
    await user.click(screen.getByLabelText('Ocultarlo en tu tienda'));
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    await screen.findByText('Guardaste los datos de Bajo Clásico.');
    await user.click(screen.getByRole('button', { name: 'Editar Alacena' }));
    expect((screen.getByLabelText('Nombre en tu tienda') as HTMLInputElement).placeholder).toBe('Alacena');
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    await screen.findByText('Guardaste los datos de Alacena.');
    const empty = { display_name: '', category_name: '', description: '', notes: '', sort_order: null, hidden: false, unavailable: false, retail_price: null, retail_currency: null };
    expect(commands().map((call) => call.body)).toEqual([
      { ...empty, expected_version: 3, display_name: 'Bajo Clásico', description: 'Con zócalo', hidden: true, retail_price: 1750.5, retail_currency: 'USD' },
      { ...empty, expected_version: 0 },
    ]);
  });

  it('si otra persona cambió el mueble, vuelve a la lista y lo dice', async () => {
    const user = userEvent.setup();
    const { calls } = setup({ used: [subscription()] }, (call) => call.method === 'PUT' ? apiError('VERSION_CONFLICT', 'La suscripción cambió', 409)
      : json({ items: [{ product: product(3, 'Bajo 60'), overlay: null }], options: [], categories: [], next_cursor: null }));
    await user.click(await screen.findByRole('button', { name: 'Ver muebles' }));
    await user.click(await screen.findByRole('button', { name: 'Editar Bajo 60' }));
    await user.type(screen.getByLabelText('Nombre en tu tienda'), 'Otro');
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    expect((await screen.findByRole('alert')).textContent).toBe('La suscripción cambió');
    expect(screen.getByRole('button', { name: 'Editar Bajo 60' })).toBeTruthy();
    expect(calls.filter((call) => call.path.includes('/products?'))).toHaveLength(2);
  });

  it('dejar de usarlo se confirma', async () => {
    const user = userEvent.setup();
    const { commands } = setup({ used: [subscription()] }, () => json(subscription({ status: 'ended' })));
    await user.click(await screen.findByRole('button', { name: 'Dejar de usarlo' }));
    expect(commands()).toHaveLength(0);
    await user.click(screen.getAllByRole('button', { name: 'Dejar de usarlo' }).at(-1)!);
    await screen.findByText('Dejaste de usar el catálogo de Fábrica Norte.');
    expect(commands()).toMatchObject([{ path: `/catalog-subscriptions/${uuid(7)}:end`, ifMatch: '"v4"' }]);
  });

  it('un error de carga no se muestra como «nadie te ofrece»', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => apiError('INTERNAL_ERROR', 'x', 500)));
    render(<StoreCatalogSection baseUrl="http://api" token="token" currency="MXN" canManage />);
    await screen.findByText('No se pudo cargar el catálogo de la fábrica');
    expect(screen.queryByText(/Ninguna fábrica te ofrece/)).toBeNull();
  });
});
