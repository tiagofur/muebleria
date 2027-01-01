/**
 * Puesta en marcha de las tiendas (#459): qué se ve de cada lado y a dónde lleva.
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { StoreSetup, StoreSetupStepKey, StoreSetupStepStatus } from '@granete/storage';
import { StoreSetupSection, type StoreSetupSectionProps } from './StoreSetupSection';

const store = { id: '10000000-0000-4000-8000-000000000002', name: 'Tienda Sur' };
const factory = { id: '10000000-0000-4000-8000-000000000001', name: 'Fábrica Norte' };
const OWNERS = { relationship: 'either', team: 'store', catalog_published: 'factory', catalog_in_use: 'store', furniture_confirmed: 'store', purchase_prices: 'factory', retail_prices: 'store' } as const;
const KEYS = Object.keys(OWNERS) as StoreSetupStepKey[];

const setup = (status: Partial<Record<StoreSetupStepKey, StoreSetupStepStatus>> = {}, over: Partial<StoreSetup> = {}): StoreSetup => ({
  relationship_id: '20000000-0000-4000-8000-000000000001', store, factory, ready: false, can_enter_store: true, own_costs: false, product_count: 3, sellable_count: 0,
  steps: KEYS.map((key) => ({ key, owner: OWNERS[key], status: status[key] ?? 'done' })), ...over,
});

function show(answers: readonly (readonly StoreSetup[] | null)[], props: Partial<StoreSetupSectionProps> = {}) {
  const queue = [...answers];
  vi.stubGlobal('fetch', vi.fn(async () => {
    const answer = queue.length > 1 ? queue.shift() : queue[0];
    return answer === null
      ? new Response(JSON.stringify({ code: 'INTERNAL_ERROR', message: 'x', fieldErrors: {}, requestId: 'r', retryable: false, details: {} }), { status: 500, headers: { 'Content-Type': 'application/json' } })
      : new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }));
  const view = (more: Partial<StoreSetupSectionProps> = {}) => (
    <>
      <StoreSetupSection baseUrl="http://api" token="token" organizationId={factory.id} canManage places={{ relationship: 'links', catalog_published: 'publish', purchase_prices: 'prices' }} {...props} {...more} />
      <h2 id="prices">Precios para tus tiendas</h2>
    </>
  );
  const { rerender, container } = render(view());
  return { update: (more: Partial<StoreSetupSectionProps>) => rerender(view(more)), container };
}

const open = async (name = 'Tienda Sur') => userEvent.click(await screen.findByRole('button', { name: `Ver los pasos con ${name}` }));
const row = (text: string) => within(screen.getByRole('dialog')).getByText(text).closest('li')!;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('StoreSetupSection', () => {
  it('la fábrica ve qué falta, quién lo hace y va al lugar donde se hace', async () => {
    const onEnterStore = vi.fn();
    show([[setup({ team: 'waiting', catalog_in_use: 'todo', furniture_confirmed: 'todo', purchase_prices: 'todo', retail_prices: 'todo' })]], { onEnterStore });
    expect((await screen.findByRole('listitem', { name: 'Puesta en marcha con Tienda Sur' })).textContent).toContain('2 de 7 pasos · sigue: La tienda usa el catálogo');
    await open();
    expect(screen.getByText('Hasta terminar no puede cotizar.')).toBeTruthy();
    expect(row('Equipo de la tienda').textContent).toContain('todavía no aceptaron');
    // No ofrece lo que todavía no se puede hacer.
    expect(row('Muebles confirmados').textContent).toContain('Primero hace falta: la tienda usa el catálogo.');
    expect(within(row('Muebles confirmados')).queryByRole('button')).toBeNull();
    await userEvent.click(within(row('La tienda usa el catálogo')).getByRole('button', { name: /Entrar a la tienda/ }));
    await userEvent.click(within(row('Equipo de la tienda')).getByRole('button', { name: /Entrar e invitar/ }));
    expect(onEnterStore.mock.calls).toEqual([[store.id, store.name, 'settings'], [store.id, store.name, 'users']]);
    await userEvent.click(screen.getByRole('button', { name: 'Ir a Precios de compra' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement?.id).toBe('prices'));
  });

  it('sin ser parte de la tienda dice dónde lo hace ella', async () => {
    show([[setup({ retail_prices: 'todo' }, { can_enter_store: false })]], { onEnterStore: vi.fn() });
    await open();
    expect(row('Precios al público').textContent).toContain('Lo hace la tienda en Ajustes, Talleres vinculados.');
    expect(within(row('Precios al público')).queryByRole('button')).toBeNull();
  });

  it('la tienda ve sus pasos y los que dependen de la fábrica', async () => {
    show([[setup({ purchase_prices: 'todo', retail_prices: 'todo' }, { own_costs: true })]], { organizationId: store.id, places: { retail_prices: 'prices' } });
    await open('Fábrica Norte');
    expect(screen.getByText(/costos de su propio catálogo/)).toBeTruthy();
    expect(row('Precios de compra').textContent).toContain('Lo hace Fábrica Norte.');
    expect(within(row('Precios de compra')).queryByRole('button')).toBeNull();
    expect(within(row('Precios al público')).getByRole('button')).toBeTruthy();
  });

  it('desaparece para la tienda que terminó y queda como lista para la fábrica', async () => {
    const ready = setup({}, { ready: true, sellable_count: 2 });
    const { container } = show([[ready]], { organizationId: store.id });
    await waitFor(() => expect(container.querySelector('section')).toBeNull());
    cleanup();
    show([[ready]]);
    await screen.findByText('Lista para cotizar');
    await open();
    expect(screen.getByText('Puede cotizar 2 de los 3 muebles que ofrece la fábrica.')).toBeTruthy();
  });

  it('con todos los pasos y ningún precio que sirva no dice que está lista', async () => {
    show([[setup()]]);
    await open();
    expect(screen.queryByText('Lista para cotizar')).toBeNull();
    expect(screen.getByText('Ninguno de los muebles confirmados tiene precio de compra.')).toBeTruthy();
  });

  it('gerencia de ventas consulta sin acciones', async () => {
    show([[setup({ purchase_prices: 'todo' })]], { canManage: false });
    await open();
    expect(within(row('Precios de compra')).queryByRole('button')).toBeNull();
  });

  it('un error de carga no se muestra como «sin tiendas» y se puede reintentar', async () => {
    show([null, [setup({ team: 'todo' })]]);
    await screen.findByText('No se pudo cargar la puesta en marcha');
    await userEvent.click(screen.getByRole('button', { name: /Reintentar/ }));
    await screen.findByText('Tienda Sur');
  });

  it('abre los pasos de la tienda recién creada y se actualiza cuando algo cambia', async () => {
    const { update } = show([[], [setup({ team: 'todo' })], [setup({}, { ready: true, sellable_count: 3 })]]);
    update({ refreshKey: 1, openStoreId: store.id });
    expect((await screen.findByRole('dialog')).textContent).toContain('Puesta en marcha con Tienda Sur');
    update({ refreshKey: 2, openStoreId: store.id });
    await screen.findByText('Puede cotizar todos los muebles que ofrece la fábrica.');
  });
});
