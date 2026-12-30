/**
 * Precios de compra y de venta de la tienda (#455): qué se muestra, qué se
 * calcula antes de guardar y qué viaja.
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { StoreRetailPolicy } from '@granete/storage';
import { PROJECT_SERVER_ESTIMATES_QUERY_KEY } from '../digitalThread/ProjectReconciliationScreen';
import { StorePricesSection } from './StorePricesSection';

const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const AT = '2026-01-01T12:00:00Z';
const factory = { id: id(1), name: 'Fábrica Norte', slug: 'fabrica-norte', type: 'factory' };
const store = { id: id(2), name: 'Tienda Sur', slug: 'tienda-sur', type: 'store' };
const REL = id(3);
const subscription = (over: Record<string, unknown> = {}) => ({
  id: id(4), relationship_id: REL, store, factory, status: 'active', publication_id: id(5), catalog_version: 1, publication_status: 'published', update: null,
  can_update: true, created_at: AT, last_applied_at: AT, ended_at: null, version: 1, ...over,
});
const bought = { relationship_id: REL, factory, version: 1, effective_from: AT, valid_to: null, currency: 'MXN', tax_included: false, payment_terms: '30 días', product_count: 2 };
const products = [
  { product_id: id(20), product_code: 'BJ-60', product_name: 'Bajo 60', price: 1000 },
  { product_id: id(21), product_code: 'RP-90', product_name: 'Ropero 90', price: 4000 },
];
const policy = (over: Partial<StoreRetailPolicy> = {}): StoreRetailPolicy => ({
  id: id(30), version: 1, state: 'in_force', currency: 'MXN', markup_percent: 40, products: [], promotions: [], rounding: 10, tax_percent: 16, tax_included: true,
  seller_discount_percent: 5, manager_discount_percent: 10, effective_from: AT, created_at: AT, ...over,
});
const example = (over: Record<string, unknown> = {}) => ({
  product_id: id(20), product_code: 'BJ-60', product_name: 'Bajo 60', hidden: false, unavailable: false, missing: null, list_price: 1400, price: 1400, fixed: false,
  promotion: null, purchase_price: 1000, gain: 400, ...over,
});

type Call = { readonly method: string; readonly path: string; readonly body: unknown };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const apiError = (code: string, message: string, status: number) => json({ code, message, fieldErrors: {}, requestId: 'request-455', retryable: false, details: {} }, status);

function setup({ used = [subscription()], purchases = [bought], policies = [], preview = [example()], canCommit = true, respond = () => undefined }: {
  readonly used?: readonly unknown[];
  readonly purchases?: readonly unknown[];
  readonly policies?: readonly unknown[];
  readonly preview?: readonly unknown[];
  readonly canCommit?: boolean;
  readonly respond?: (call: Call) => Response | undefined;
} = {}) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
    const call = { method: init?.method ?? 'GET', path: String(url).replace('http://api', ''), body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    const special = respond(call);
    if (special) return special;
    if (call.path === '/catalog-subscriptions') return json({ items: used, next_cursor: null });
    if (call.path === '/store-prices') return json({ items: purchases });
    if (call.path === `/store-prices/${REL}`) return json({ summary: bought, products });
    if (call.path.startsWith(`/store-retail-policies?relationship_id=${REL}`)) return json({ items: policies, next_cursor: null });
    if (call.path === '/store-retail-policies/preview') return json({ currency: 'MXN', products: preview });
    if (call.path === '/store-retail-policies') return json(policy({ version: 2 }), 201);
    throw new Error(`sin respuesta: ${call.method} ${call.path}`);
  }));
  const client = new QueryClient();
  client.setQueryData([...PROJECT_SERVER_ESTIMATES_QUERY_KEY, 'p1'], {});
  const { container } = render(
    <QueryClientProvider client={client}><StorePricesSection baseUrl="http://api" token="token" currency="MXN" canCommit={canCommit} /></QueryClientProvider>);
  const pricedAgain = () => client.getQueryState([...PROJECT_SERVER_ESTIMATES_QUERY_KEY, 'p1'])!.isInvalidated;
  return { container, pricedAgain, commands: () => calls.filter((call) => call.method !== 'GET') };
}
const row = () => screen.findByRole('listitem', { name: 'Precios con Fábrica Norte' });
const value = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('StorePricesSection', () => {
  it('define los precios al público, los muestra y guarda eso mismo', async () => {
    const user = userEvent.setup();
    const { pricedAgain, commands } = setup();
    expect(within(await row()).getByText('30 días', { exact: false })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Definir lo que cobrás' }));
    await user.type(await screen.findByLabelText('Aumento sobre lo que pagás (%)'), '40');
    await user.type(screen.getByLabelText('Aumento de Ropero 90'), '25');
    await user.type(screen.getByLabelText('Impuesto (%)'), '16');
    await user.type(screen.getByLabelText('Descuento que da ventas (%)'), '8');
    // Ventas no puede dar más que gerencia.
    expect(screen.getByText('El descuento de ventas no puede pasar el de gerencia.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Calcular precios' }) as HTMLButtonElement).disabled).toBe(true);
    await user.type(screen.getByLabelText('Descuento que da gerencia (%)'), '10');
    await user.click(screen.getByRole('button', { name: 'Calcular precios' }));
    await screen.findByText('$1,400.00 MXN');
    expect(screen.getByText('Pagás $1,000.00 MXN · ganás $400.00 MXN')).toBeTruthy();
    expect(pricedAgain()).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Guardar precios' }));
    await screen.findByText('Guardaste tus precios al público. Rigen desde ahora.');
    expect(pricedAgain()).toBe(true);
    const body = { relationship_id: REL, expected_version: 0, currency: 'MXN', markup_percent: 40, products: [{ product_id: id(21), markup_percent: 25 }], promotions: [],
      rounding: 1, tax_percent: 16, tax_included: false, seller_discount_percent: 8, manager_discount_percent: 10 };
    expect(commands()).toEqual([
      { method: 'POST', path: '/store-retail-policies/preview', body },
      { method: 'POST', path: '/store-retail-policies', body },
    ]);
  });

  it('una promoción para algunos muebles no sale sin elegirlos', async () => {
    const user = userEvent.setup();
    const { commands } = setup({ policies: [policy()] });
    await user.click(within(await row()).getByRole('button', { name: 'Cambiar lo que cobrás' }));
    await user.click(await screen.findByRole('button', { name: 'Agregar promoción' }));
    await user.type(screen.getByLabelText('Nombre'), 'Buen Fin');
    await user.type(screen.getByLabelText('Rebaja (%)'), '15');
    fireEvent.change(screen.getByLabelText('Primer día'), { target: { value: '2027-11-19' } });
    fireEvent.change(screen.getByLabelText('Último día'), { target: { value: '2027-11-22' } });
    await user.click(screen.getByLabelText('Sólo para algunos muebles'));
    expect(screen.getByText('Elegí los muebles de la promoción.')).toBeTruthy();
    await user.click(within(screen.getByRole('group', { name: 'Muebles de la promoción' })).getByLabelText(/Ropero 90/));
    await user.click(screen.getByRole('button', { name: 'Calcular precios' }));
    await screen.findByText('$1,400.00 MXN');
    expect(commands()[0]!.body).toMatchObject({ expected_version: 1, markup_percent: 40, rounding: 10, tax_included: true, promotions: [{
      name: 'Buen Fin', discount_percent: 15, product_ids: [id(21)],
      // El último día vale entero, en la hora local.
      starts_at: new Date('2027-11-19T00:00:00').toISOString(), ends_at: new Date('2027-11-22T23:59:59').toISOString() }] });
  });

  it('parte de lo último decidido aunque todavía no rija, y conserva lo que no se ve', async () => {
    const user = userEvent.setup();
    const hidden = { product_id: id(99), markup_percent: 70 };
    const { commands } = setup({ policies: [policy(), policy({ id: id(31), version: 2, state: 'scheduled', markup_percent: 55, products: [hidden], effective_from: '2090-05-02T12:00:00Z' })] });
    expect(within(await row()).getByText(/Desde el 2 may 2090: 55 % sobre lo que pagás/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Cambiar lo que cobrás' }));
    expect((await screen.findByLabelText('Aumento sobre lo que pagás (%)') as HTMLInputElement).value).toBe('55');
    expect(value('Rigen desde (opcional)')).toBe('2090-05-02');
    await user.click(screen.getByRole('button', { name: 'Calcular precios' }));
    await screen.findByText('$1,400.00 MXN');
    expect(commands()[0]!.body).toMatchObject({ expected_version: 2, products: [hidden] });
  });

  it('muestra los precios de hoy, lo que falta y lo que se vende a pérdida', async () => {
    const user = userEvent.setup();
    setup({ policies: [policy()], preview: [
      example({ price: 900, promotion: 'Remate', gain: -100 }),
      example({ product_id: id(21), product_name: 'Ropero 90', missing: 'no_purchase_price', list_price: null, price: null, purchase_price: null, gain: null }),
    ] });
    await user.click(within(await row()).getByRole('button', { name: 'Ver precios' }));
    await screen.findByText('Un mueble se vende por menos de lo que pagás.');
    expect(screen.getByText('Remate')).toBeTruthy();
    expect(screen.getByText('La fábrica no le puso precio')).toBeTruthy();
  });

  it('sin precios al público todavía muestra lo que se paga', async () => {
    const user = userEvent.setup();
    const { commands } = setup();
    await user.click(within(await row()).getByRole('button', { name: 'Ver precios' }));
    await screen.findByText('$4,000.00 MXN');
    expect(commands()).toEqual([]);
  });

  it('gerencia de ventas prueba y no guarda', async () => {
    const user = userEvent.setup();
    const { commands } = setup({ policies: [policy()], canCommit: false });
    await user.click(within(await row()).getByRole('button', { name: 'Cambiar lo que cobrás' }));
    await user.click(await screen.findByRole('button', { name: 'Calcular precios' }));
    await screen.findByText('Guardar estos precios le toca a administración.');
    expect(screen.queryByRole('button', { name: 'Guardar precios' })).toBeNull();
    expect(commands().map((call) => call.path)).toEqual(['/store-retail-policies/preview']);
  });

  it('si otra persona los cambió, cierra y trae lo vigente', async () => {
    const user = userEvent.setup();
    setup({ policies: [policy()], respond: (call) => (call.path === '/store-retail-policies' ? apiError('VERSION_CONFLICT', 'Los precios al público cambiaron', 409) : undefined) });
    await user.click(within(await row()).getByRole('button', { name: 'Cambiar lo que cobrás' }));
    await user.click(await screen.findByRole('button', { name: 'Calcular precios' }));
    await user.click(await screen.findByRole('button', { name: 'Guardar precios' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Los precios al público cambiaron');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('con el vínculo en pausa no ofrece cambiar nada, y sin catálogo no aparece', async () => {
    setup({ used: [subscription({ status: 'suspended' })], policies: [policy()] });
    expect(within(await row()).queryByRole('button')).toBeNull();
    cleanup();
    const { container } = setup({ used: [subscription({ status: 'ended' })] });
    await vi.waitFor(() => expect(container.childElementCount).toBe(0));
  });

  it('un error de carga no se muestra como «sin precios»', async () => {
    setup({ respond: () => apiError('INTERNAL_ERROR', 'x', 500) });
    await screen.findByText('No se pudieron cargar los precios');
    expect(screen.queryByText(/todavía no/)).toBeNull();
  });
});
