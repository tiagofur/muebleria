/**
 * Precios de la fábrica para sus tiendas (#455): qué se escribe, qué se revisa y
 * qué viaja al activar, retirar y asignar.
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FactoryPriceBook, FactoryPriceBookSummary, PartnerPricePolicy } from '@granete/storage';
import { FactoryPricesSection } from './FactoryPricesSection';

const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const AT = '2026-01-01T12:00:00Z';
const factory = { id: id(1), name: 'Fábrica Norte', slug: 'fabrica-norte', type: 'factory' };
const store = { id: id(2), name: 'Tienda Sur', slug: 'tienda-sur', type: 'store' };
const relationship = (over: Record<string, unknown> = {}) => ({
  id: id(3), type: 'sales_channel', status: 'active', source: factory, target: store, capabilities: ['catalog:consume'], terms_version: 1, pending_terms: null,
  valid_from: AT, valid_to: null, status_reason: null, usable: true, open_work_count: 0, actions: [], created_at: AT, updated_at: AT, version: 1, ...over,
});
const publication = (version: number, over: Record<string, unknown> = {}) => ({
  id: id(10 + version), status: 'published', version, revision: 2, notes: '', product_ids: [id(20), id(21)], content_fingerprint: 'c', retire_reason: null,
  created_at: AT, updated_at: AT, published_at: AT, retired_at: null, ...over,
});
const product = (n: number, code: string, name: string) => ({
  product_id: id(n), source_version: 1, checksum: 'x', code, name, category_id: null, furniture_type: '', width_mm: 600, height_mm: 720, depth_mm: 560, base_mode: '',
  presets: [], parameters: [], choices: [],
});
const summary = (over: Partial<FactoryPriceBookSummary> = {}): FactoryPriceBookSummary => ({
  id: id(30), status: 'active', version: 1, revision: 2, publication_id: id(11), name: 'Mayoreo', notes: '', currency: 'MXN', factor: 1.3, line_count: 0,
  effective_from: null, effective_to: null, retire_reason: null, created_at: AT, updated_at: AT, activated_at: AT, retired_at: null, ...over,
});
const draftOf = (over: Partial<FactoryPriceBookSummary> = {}, lines: FactoryPriceBook['lines'] = []): FactoryPriceBook =>
  ({ summary: summary({ id: id(31), status: 'draft', version: null, revision: 1, activated_at: null, ...over }), lines });
const review = (over: Record<string, unknown> = {}) => ({
  price_book_id: id(31), currency: 'MXN', basis_fingerprint: 'reviewed-1', issues: [],
  products: [{ product_id: id(20), product_code: 'BJ-60', product_name: 'Bajo 60', factor: 1.3, fixed_price: null, cost: 1000, price: 1300, below_cost: false }], ...over,
});
const policy = (over: Partial<PartnerPricePolicy> = {}) => ({
  id: id(40), relationship_id: id(3), store, version: 1, state: 'in_force', price_book_id: id(30), price_book_name: 'Mayoreo', price_book_version: 1,
  discount_percent: 10, minimum_markup_percent: null, payment_terms: '30 días', tax_included: false, visible_to_sellers: false, product_count: 2,
  effective_from: AT, created_at: AT, ...over,
});

type Call = { readonly method: string; readonly path: string; readonly body: unknown; readonly ifMatch: string | null };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const apiError = (code: string, message: string, status: number) => json({ code, message, fieldErrors: {}, requestId: 'request-455', retryable: false, details: {} }, status);
const page = (items: readonly unknown[]) => json({ items, next_cursor: null });

function setup({ books = [], policies = [], relationships = [relationship()], publications = [publication(2), publication(1)], canCommit = true, respond = () => undefined }: {
  readonly books?: readonly unknown[];
  readonly policies?: readonly unknown[];
  readonly relationships?: readonly unknown[];
  readonly publications?: readonly unknown[];
  readonly canCommit?: boolean;
  readonly respond?: (call: Call) => Response | undefined;
} = {}) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
    const call = { method: init?.method ?? 'GET', path: String(url).replace('http://api', ''), body: init?.body ? JSON.parse(String(init.body)) : undefined,
      ifMatch: new Headers(init?.headers).get('If-Match') };
    calls.push(call);
    const special = respond(call);
    if (special) return special;
    if (call.path.startsWith('/factory-price-books?')) return page(books);
    if (call.path.startsWith('/organization-relationships')) return page(relationships);
    if (call.path.startsWith('/partner-prices?')) return page(policies);
    if (call.path === '/catalog-publications') return page(publications);
    if (call.path.includes('/products?')) return json({ items: [product(20, 'BJ-60', 'Bajo 60'), product(21, 'RP-90', 'Ropero 90')], options: [], categories: [], next_cursor: null });
    throw new Error(`sin respuesta: ${call.method} ${call.path}`);
  }));
  render(<FactoryPricesSection baseUrl="http://api" organizationId={factory.id} token="token" currency="MXN" canCommit={canCommit} />);
  return { commands: () => calls.filter((call) => call.method !== 'GET') };
}

const value = (label: string | RegExp) => (screen.getByLabelText(label) as HTMLInputElement).value;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('FactoryPricesSection', () => {
  it('arma, revisa y activa exactamente lo revisado', async () => {
    const user = userEvent.setup();
    const { commands } = setup({ respond: (call) => {
      if (call.path.endsWith('/review')) return json(review());
      if (call.path.endsWith(':activate')) return json({ summary: summary({ id: id(31) }), lines: [] });
      return call.method === 'POST' ? json(draftOf(), 201) : undefined;
    } });
    await user.click(await screen.findByRole('button', { name: 'Preparar una lista' }));
    await user.type(await screen.findByLabelText('Nombre de la lista'), 'Mayoreo');
    await user.type(screen.getByLabelText('Factor general sobre el costo'), '1.3');
    await user.selectOptions(await screen.findByLabelText('Cómo se cobra Ropero 90'), 'price');
    // Un precio propio sin número no se guarda como si fuera el general.
    expect((screen.getByRole('button', { name: 'Guardar y revisar' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Falta el número de 1 mueble.')).toBeTruthy();
    await user.type(screen.getByLabelText('Precio de Ropero 90'), '4500.5');
    await user.click(screen.getByRole('button', { name: 'Guardar y revisar' }));
    await screen.findByText('$1,300.00 MXN');
    expect(screen.getByText('Te cuesta $1,000.00 MXN')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Activar lista' }));
    await screen.findByText(/La lista 1 está activa/);
    expect(commands()).toEqual([
      { method: 'POST', path: '/factory-price-books', ifMatch: null,
        body: { publication_id: id(12), name: 'Mayoreo', notes: '', currency: 'MXN', factor: 1.3, lines: [{ product_id: id(21), price: 4500.5 }] } },
      { method: 'POST', path: `/factory-price-books/${id(31)}:activate`, body: { basis_fingerprint: 'reviewed-1' }, ifMatch: '"v1"' },
    ]);
  });

  it('dice qué falta, avisa lo que pierde plata y no deja activar', async () => {
    const user = userEvent.setup();
    setup({ books: [draftOf().summary], respond: (call) => {
      if (call.path.endsWith('/review')) return json(review({
        issues: [{ code: 'no_rule', product_id: id(21), product_code: 'RP-90', product_name: 'Ropero 90', option_name: null }],
        products: [{ ...review().products[0], price: 900, below_cost: true }],
      }));
      return call.path === `/factory-price-books/${id(31)}` ? json(draftOf()) : undefined;
    } });
    await user.click(await screen.findByRole('button', { name: 'Seguir con la lista' }));
    await screen.findByLabelText('Cómo se cobra Bajo 60');
    await user.click(screen.getByRole('button', { name: 'Guardar y revisar' }));
    await screen.findByText('Ropero 90: le falta el precio. Poné uno o un factor general.');
    expect(screen.getByText('Un mueble queda por debajo de lo que te cuesta.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Activar lista' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('si los costos cambiaron muestra la revisión nueva antes de activar', async () => {
    const user = userEvent.setup();
    let reviews = 0;
    const { commands } = setup({ books: [draftOf().summary], respond: (call) => {
      if (call.path.endsWith('/review')) return json(review({ basis_fingerprint: `reviewed-${++reviews}` }));
      if (call.path.endsWith(':activate')) return apiError('PRICE_BOOK_DRAFT_STALE', 'Los costos cambiaron', 409);
      return call.path === `/factory-price-books/${id(31)}` ? json(draftOf()) : undefined;
    } });
    await user.click(await screen.findByRole('button', { name: 'Seguir con la lista' }));
    await screen.findByLabelText('Cómo se cobra Bajo 60');
    await user.click(screen.getByRole('button', { name: 'Guardar y revisar' }));
    await user.click(await screen.findByRole('button', { name: 'Activar lista' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Los costos cambiaron');
    await user.click(screen.getByRole('button', { name: 'Activar lista' }));
    await vi.waitFor(() => expect(commands().filter((call) => call.path.endsWith(':activate')).map((call) => call.body))
      .toEqual([{ basis_fingerprint: 'reviewed-1' }, { basis_fingerprint: 'reviewed-2' }]));
  });

  it('una lista nueva arranca de la última, sin arrastrar precios en otra moneda', async () => {
    const user = userEvent.setup();
    setup({ books: [summary({ currency: 'USD' })], respond: (call) => (call.path === `/factory-price-books/${id(30)}`
      ? json({ summary: summary({ currency: 'USD' }), lines: [{ product_id: id(20), price: 90 }, { product_id: id(21), factor: 2 }] }) : undefined) });
    await user.click(await screen.findByRole('button', { name: 'Preparar una lista' }));
    await screen.findByText(/Los precios fijos estaban en USD y tu taller usa MXN/);
    expect(value('Factor general sobre el costo')).toBe('1.3');
    expect((await screen.findByLabelText('Cómo se cobra Bajo 60') as HTMLSelectElement).value).toBe('general');
    expect(value('Factor de Ropero 90')).toBe('2');
  });

  it('sin una versión publicada dice qué hacer primero', async () => {
    const user = userEvent.setup();
    setup({ publications: [publication(1, { status: 'retired' })] });
    await user.click(await screen.findByRole('button', { name: 'Preparar una lista' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Primero hay que publicar una versión del catálogo');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('muestra cuánto paga la tienda antes de guardar, y guarda eso mismo', async () => {
    const user = userEvent.setup();
    const { commands } = setup({ books: [summary()], policies: [policy(), policy({ id: id(41), version: 2, state: 'replaced' })], respond: (call) => {
      if (call.path === '/partner-prices/preview') return json({ currency: 'MXN',
        products: [{ product_id: id(20), product_code: 'BJ-60', product_name: 'Bajo 60', cost: 1000, list_price: 1300, store_price: 1100, raised_to_minimum: true, below_cost: false }] });
      return call.method === 'POST' ? json(policy({ version: 3 }), 201) : undefined;
    } });
    const row = await screen.findByRole('listitem', { name: 'Precios de Tienda Sur' });
    expect(within(row).getByText(/Compra con la lista 1 «Mayoreo» · 2 muebles · 10 % de descuento · más impuestos/)).toBeTruthy();
    await user.click(within(row).getByRole('button', { name: 'Cambiar precios de Tienda Sur' }));
    expect(value('Condiciones de pago (opcional)')).toBe('30 días');
    await user.clear(screen.getByLabelText('Descuento sobre la lista (%)'));
    await user.type(screen.getByLabelText('Descuento sobre la lista (%)'), '20');
    await user.type(screen.getByLabelText('Ganancia mínima sobre el costo (%)'), '10');
    await user.click(screen.getByLabelText('Los vendedores de la tienda también los ven'));
    await user.click(screen.getByRole('button', { name: 'Ver cuánto paga' }));
    await screen.findByText('$1,100.00 MXN');
    expect(screen.getByText('Tu mínimo')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Guardar precios' }));
    await screen.findByText('Tienda Sur compra con la lista 1 desde ahora.');
    const body = { relationship_id: id(3), expected_version: 2, price_book_id: id(30), discount_percent: 20, minimum_markup_percent: 10, payment_terms: '30 días',
      tax_included: false, visible_to_sellers: true };
    expect(commands()).toEqual([
      { method: 'POST', path: '/partner-prices/preview', body, ifMatch: null },
      { method: 'POST', path: '/partner-prices', body, ifMatch: null },
    ]);
  });

  it('con el vínculo suspendido sólo deja quitar los precios', async () => {
    const user = userEvent.setup();
    const { commands } = setup({ books: [summary()], policies: [policy()], relationships: [relationship({ status: 'suspended', usable: false })],
      respond: (call) => (call.method === 'POST' ? json(policy({ version: 2, price_book_id: null, price_book_name: null, price_book_version: null }), 201) : undefined) });
    const row = await screen.findByRole('listitem', { name: 'Precios de Tienda Sur' });
    expect(within(row).getByText('Sin precios')).toBeTruthy();
    await user.click(within(row).getByRole('button', { name: /Cambiar precios/ }));
    expect(within(screen.getByLabelText('Lista de precios')).getAllByRole('option').map((option) => option.textContent)).toEqual(['Quitar los precios']);
    await user.click(screen.getByRole('button', { name: 'Quitar precios' }));
    await screen.findByText('Tienda Sur queda sin precios desde ahora.');
    expect(commands()).toEqual([{ method: 'POST', path: '/partner-prices', body: { relationship_id: id(3), expected_version: 1 }, ifMatch: null }]);
  });

  it('una lista retirada no se muestra como si la tienda tuviera precios', async () => {
    setup({ books: [summary({ status: 'retired', retire_reason: 'Fin de año' })], policies: [policy()] });
    const row = await screen.findByRole('listitem', { name: 'Precios de Tienda Sur' });
    expect(within(row).getByText('Sin precios')).toBeTruthy();
    expect(within(row).getByText(/Esa lista se retiró o venció/)).toBeTruthy();
  });

  it('retirar pide motivo y dice qué tiendas se quedan sin precios', async () => {
    const user = userEvent.setup();
    const { commands } = setup({ books: [summary()], policies: [policy()], respond: (call) => (call.method === 'POST' ? json({ summary: summary({ status: 'retired' }), lines: [] }) : undefined) });
    await user.click(await screen.findByRole('button', { name: 'Retirar' }));
    expect(screen.getByText(/Se quedan sin precios hasta que les asignes otra: Tienda Sur/)).toBeTruthy();
    await user.type(screen.getByLabelText('Motivo'), 'Subieron los tableros');
    await user.click(screen.getByRole('button', { name: 'Retirar lista' }));
    await screen.findByText('La lista 1 se retiró.');
    expect(commands()).toEqual([{ method: 'POST', path: `/factory-price-books/${id(30)}:retire`, body: { reason: 'Subieron los tableros' }, ifMatch: '"v2"' }]);
  });

  it('gerencia de ventas ve cuánto paga la tienda y no guarda', async () => {
    const user = userEvent.setup();
    const { commands } = setup({ canCommit: false, books: [summary()], respond: (call) => (call.path === '/partner-prices/preview' ? json({ currency: 'MXN', products: [] }) : undefined) });
    expect(screen.queryByRole('button', { name: 'Retirar' })).toBeNull();
    await user.click(await screen.findByRole('button', { name: 'Elegir precios de Tienda Sur' }));
    await user.click(screen.getByRole('button', { name: 'Ver cuánto paga' }));
    await screen.findByText('Guardar estos precios le toca a administración.');
    expect(screen.queryByRole('button', { name: 'Guardar precios' })).toBeNull();
    expect(commands().map((call) => call.path)).toEqual(['/partner-prices/preview']);
  });

  const costs = (over: Record<string, unknown> = {}) => ({ state: 'with_costs', removable: true, blockers: [], cost_count: 12, furniture_count: 5, unpriced_furniture_count: 2, ...over });
  const costsPath = `/partner-prices/${id(3)}/costs`;

  it('quita los costos de una tienda con lo que se revisó y se confirmó', async () => {
    const user = userEvent.setup();
    const reviews = [costs({ unpriced_furniture_count: 1 }), costs()];
    let removals = 0;
    const { commands } = setup({ respond: (call) => {
      if (call.path === costsPath) return json(reviews.shift());
      if (call.path !== `${costsPath}/remove`) return undefined;
      removals += 1;
      return removals === 1 ? apiError('VERSION_CONFLICT', 'Cambió la cantidad de muebles sin precio; revisala antes de confirmar', 409)
        : json(costs({ state: 'without_costs', removable: false, cost_count: 0 }));
    } });
    await user.click(await screen.findByRole('button', { name: 'Ver si Tienda Sur tiene tus costos' }));
    await screen.findByText(/1 mueble de 5 no tiene precio de compra/);
    const remove = () => screen.getByRole('button', { name: 'Quitar los costos' }) as HTMLButtonElement;
    expect(remove().disabled).toBe(true);
    await user.click(screen.getByLabelText('Entiendo que no se puede deshacer'));
    await user.click(remove());
    // Cambió mientras tanto: se vuelve a leer y a confirmar.
    await screen.findByText(/2 muebles de 5 no tienen precio de compra/);
    expect(screen.getByRole('alert').textContent).toContain('Cambió la cantidad');
    expect(remove().disabled).toBe(true);
    await user.click(screen.getByLabelText('Entiendo que no se puede deshacer'));
    await user.click(remove());
    await screen.findByText('Tienda Sur ya no tiene tus costos.');
    expect(commands().map((call) => [call.path, call.body])).toEqual([
      [`${costsPath}/remove`, { unpriced_furniture_count: 1 }],
      [`${costsPath}/remove`, { unpriced_furniture_count: 2 }],
    ]);
  });

  it.each([
    ['dice qué falta', costs({ removable: false, blockers: ['purchase_prices_missing', 'store_not_ready'] }), true, /todavía no terminó de definir sus precios al público/],
    ['no hay nada que quitar', costs({ state: 'without_costs', removable: false, cost_count: 0 }), true, /Esta tienda no tiene tus costos/],
    ['no la creó esta fábrica', costs({ state: 'not_copied', removable: false, cost_count: 0 }), true, /Tu fábrica no creó esta tienda/],
    ['gerencia de ventas sólo mira', costs(), false, /Quitar los costos le toca a administración/],
  ])('costos de una tienda: %s', async (_name, answer, canCommit, text) => {
    const user = userEvent.setup();
    setup({ canCommit, respond: (call) => (call.path === costsPath ? json(answer) : undefined) });
    await user.click(await screen.findByRole('button', { name: 'Ver si Tienda Sur tiene tus costos' }));
    await screen.findByText(text);
    expect(screen.queryByRole('button', { name: 'Quitar los costos' })).toBeNull();
  });

  const recipes = (over: Record<string, unknown> = {}) => ({ state: 'with_recipes', withholdable: true, blockers: [], furniture_count: 5, ...over });
  const recipesPath = `/partner-prices/${id(3)}/recipes`;

  it('oculta las recetas a una tienda después de confirmarlo', async () => {
    const user = userEvent.setup();
    let asked = 0;
    const { commands } = setup({ respond: (call) => {
      if (call.path === recipesPath) return json(recipes());
      if (call.path !== `${recipesPath}/withhold`) return undefined;
      asked += 1;
      return asked === 1 ? apiError('CONFLICT', 'Todavía no se le pueden ocultar las recetas a esta tienda; revisá qué falta', 409)
        : json(recipes({ state: 'without_recipes', withholdable: false }));
    } });
    await user.click(await screen.findByRole('button', { name: 'Ver si Tienda Sur ve tus recetas' }));
    await screen.findByText(/cómo se arma cada mueble: 5 muebles/);
    const hide = () => screen.getByRole('button', { name: 'Ocultar las recetas' }) as HTMLButtonElement;
    expect(hide().disabled).toBe(true);
    await user.click(screen.getByLabelText('Entiendo que no se puede deshacer'));
    await user.click(hide());
    expect((await screen.findByRole('alert')).textContent).toContain('Todavía no se le pueden ocultar');
    await user.click(hide());
    await screen.findByText('Tienda Sur ya no ve tus recetas.');
    expect(commands().map((call) => call.path)).toEqual([`${recipesPath}/withhold`, `${recipesPath}/withhold`]);
  });

  it.each([
    ['primero los costos', recipes({ withholdable: false, blockers: ['costs_not_removed'] }), true, /Primero quitáselos/],
    ['tiene muebles propios', recipes({ withholdable: false, blockers: ['store_has_own_recipes'] }), true, /también dejaría de ver esas recetas/],
    ['ya no las ve', recipes({ state: 'without_recipes', withholdable: false }), true, /Esta tienda no ve tus recetas/],
    ['no la creó esta fábrica', recipes({ state: 'not_copied', withholdable: false, furniture_count: 0 }), true, /Tu fábrica no creó esta tienda/],
    ['gerencia de ventas sólo mira', recipes(), false, /Ocultar las recetas le toca a administración/],
  ])('recetas de una tienda: %s', async (_name, answer, canCommit, text) => {
    const user = userEvent.setup();
    setup({ canCommit, respond: (call) => (call.path === recipesPath ? json(answer) : undefined) });
    await user.click(await screen.findByRole('button', { name: 'Ver si Tienda Sur ve tus recetas' }));
    await screen.findByText(text);
    expect(screen.queryByRole('button', { name: 'Ocultar las recetas' })).toBeNull();
  });

  it('un error de carga no se muestra como «sin listas»', async () => {
    setup({ respond: () => apiError('INTERNAL_ERROR', 'x', 500) });
    await screen.findByText('No se pudieron cargar los precios');
    expect(screen.queryByText(/Todavía no/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Preparar/ })).toBeNull();
  });
});
