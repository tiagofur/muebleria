// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreCatalogSubscription, StoreRetailPrice, StoreRetailPriceList } from '@granete/storage';
import { RetailPriceLookup } from './RetailPriceLookup';

const id = (n: number) => `10000000-0000-4000-8000-00000000000${n}`;
const subscription = (n: number, name: string, status: StoreCatalogSubscription['status'] = 'active'): StoreCatalogSubscription => ({
  id: id(n), relationship_id: id(n), store: { id: id(9), name: 'Tienda', slug: 'tienda', type: 'store' }, factory: { id: id(n), name, slug: 'f', type: 'factory' },
  status, publication_id: id(n), catalog_version: 1, publication_status: 'published', update: null, can_update: true,
  created_at: '2026-12-01T00:00:00Z', last_applied_at: '2026-12-01T00:00:00Z', ended_at: null, version: 1,
});
const product = (n: number, name: string, extra: Partial<StoreRetailPrice> = {}): StoreRetailPrice => ({
  product_id: id(n), product_code: `M-${n}`, product_name: name, hidden: false, unavailable: false, missing: null,
  list_price: 1400, price: 1400, fixed: false, promotion: null, ...extra,
});
const list = (products: StoreRetailPrice[]): StoreRetailPriceList => ({ version: 1, effective_from: '2026-12-01T00:00:00Z', currency: 'MXN',
  tax_percent: 16, tax_included: true, max_discount_percent: 5, products });

function show(subscriptions: StoreCatalogSubscription[], prices: (relationship: string) => { status?: number; body: unknown }) {
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const answer = input.includes('/catalog-subscriptions') ? { body: { items: subscriptions, next_cursor: null } } : prices(input.split('/').pop()!);
    return new Response(JSON.stringify(answer.body), { status: ('status' in answer && answer.status) || 200, headers: { 'Content-Type': 'application/json' } });
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RetailPriceLookup baseUrl="http://test.local/api" token="t" queryKey={['prices']} />
    </QueryClientProvider>);
}
const failure = (status: number, code: string, message: string) => ({ status, body: { code, message, fieldErrors: {}, requestId: 'r', retryable: false, details: {} } });

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('RetailPriceLookup', () => {
  it('muestra precio, promoción, impuesto y límite, y busca por nombre o código', async () => {
    show([subscription(1, 'Fábrica')], () => ({ body: list([
      product(1, 'Bajo', { price: 1260, promotion: 'Apertura' }), product(2, 'Alacena'), product(3, 'Oculto', { hidden: true }),
      product(4, 'Torre', { list_price: null, price: null, missing: 'no_purchase_price' as StoreRetailPrice['missing'], unavailable: true }),
    ]) }));
    const view = within(await screen.findByTestId('retail-price-lookup'));
    expect(view.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Bajo M-1 · Promoción «Apertura»$1,400.00 MXN$1,260.00 MXN', 'Alacena M-2$1,400.00 MXN', 'Torre M-4No disponibleSin precio']);
    expect(view.getByText(/incluyen 16 % de impuesto.*hasta 5 % de descuento sin pedir permiso/)).toBeTruthy();
    fireEvent.change(view.getByLabelText('Buscar un precio'), { target: { value: 'm-2' } });
    expect(await view.findAllByRole('listitem')).toHaveLength(1);
  });

  it('una fábrica sin precios lo explica y no tapa a las demás', async () => {
    show([subscription(1, 'Norte'), subscription(2, 'Sur'), subscription(3, 'Este', 'suspended'), subscription(4, 'Vieja', 'ended')], (relationship) =>
      (relationship === id(1) ? { body: list([product(1, 'Bajo')]) } : failure(404, 'NOT_FOUND', 'Tu tienda todavía no definió sus precios al público')));
    expect((await screen.findByRole('region', { name: 'Precios de Norte' })).textContent).toContain('$1,400.00 MXN');
    expect(screen.getByRole('region', { name: 'Precios de Sur' }).textContent).toContain('todavía no definió sus precios al público.');
    expect(screen.getByRole('region', { name: 'Precios de Este' }).textContent).toContain('en pausa');
    expect(screen.queryByRole('region', { name: 'Precios de Vieja' })).toBeNull();
  });

  it('distingue una falla de carga de no tener precios', async () => {
    show([subscription(1, 'Norte')], () => failure(500, 'INTERNAL_ERROR', 'x'));
    expect(await screen.findByRole('button', { name: 'Reintentar' })).toBeTruthy();
    cleanup();
    show([], () => failure(500, 'INTERNAL_ERROR', 'x'));
    expect(await screen.findByText('Todavía no hay precios para consultar')).toBeTruthy();
  });
});
