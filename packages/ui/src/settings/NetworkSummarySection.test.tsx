/**
 * Resumen de la red de ventas (#459): qué dice cuando hay números y cuando no.
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SalesNetworkFigures, SalesNetworkPartner, SalesNetworkReadModel } from '@granete/storage';
import { NetworkSummarySection, type NetworkSummarySectionProps } from './NetworkSummarySection';

const figures = (over: Partial<SalesNetworkFigures> = {}): SalesNetworkFigures => ({
  needs_answer: 0, needs_date: 0, waits_store: 0, underway: 0, late: 0, received: 0, accepted: 0, rejected: 0, cancelled: 0, pending: 0, answers: 0,
  installations_unassigned: 0, installations_unanswered: 0, installations_scheduled: 0, orders_without_total: 0, ...over,
});
const partner = (over: Partial<SalesNetworkPartner> = {}): SalesNetworkPartner => ({
  store: { id: '10000000-0000-4000-8000-000000000002', name: 'Tienda Sur' }, status: 'active', ready: true, catalog_version: 2, catalog_behind: false, figures: figures(), ...over,
});
const network = (totals: SalesNetworkFigures, partners: readonly SalesNetworkPartner[] = [partner({ figures: totals })]): SalesNetworkReadModel => ({
  as_of: '2027-01-10T12:00:00Z', period_days: 90, totals, partners: [...partners],
});

function show(answers: readonly (SalesNetworkReadModel | null)[], props: Partial<NetworkSummarySectionProps> = {}) {
  const queue = [...answers];
  vi.stubGlobal('fetch', vi.fn(async () => {
    const answer = queue.length > 1 ? queue.shift() : queue[0];
    return answer === null
      ? new Response(JSON.stringify({ code: 'INTERNAL_ERROR', message: 'x', fieldErrors: {}, requestId: 'r', retryable: false, details: {} }), { status: 500, headers: { 'Content-Type': 'application/json' } })
      : new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }));
  const view = (more: Partial<NetworkSummarySectionProps> = {}) => <NetworkSummarySection baseUrl="http://api" token="token" {...props} {...more} />;
  const { rerender, container } = render(view());
  return { container, update: (more: Partial<NetworkSummarySectionProps>) => rerender(view(more)) };
}
const said = (label: string) => screen.getByText(label).closest('div')!.textContent;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('NetworkSummarySection', () => {
  it('dice qué espera a la fábrica, los pedidos del período y cada tienda', async () => {
    const onOpenOrders = vi.fn();
    const onShowSteps = vi.fn();
    const totals = figures({ needs_answer: 2, oldest_unanswered_at: '2027-01-07T12:00:00Z', late: 1, underway: 3, received: 6, accepted: 3, rejected: 1, pending: 2, answers: 4, average_answer_hours: 5.2,
      amounts: [{ currency: 'MXN', tax_included: false, total: 1500, orders: 2 }, { currency: 'USD', tax_included: true, total: 80, orders: 1 }], orders_without_total: 1, installations_scheduled: 1 });
    show([network(totals, [partner({ figures: totals, catalog_behind: true }),
      partner({ store: { id: '10000000-0000-4000-8000-000000000003', name: 'Tienda Nueva' }, ready: false, catalog_version: undefined })])], { onOpenOrders, onShowSteps });
    expect(await screen.findByText('El más viejo, hace 3 días')).toBeTruthy();
    expect(said('Esperan tu respuesta')).toContain('2');
    expect(said('Atrasados')).toContain('1');
    expect(said('Pedidos')).toBe('Pedidos6 · 2 sin resolver');
    expect(said('Aceptados')).toContain('3 de 4 (75 %)');
    // Dos monedas no se suman.
    expect(said('Valor de los aceptados')).toMatch(/1,500\.00.*más impuestos · .*80\.00.*con impuestos · 1 pedido sin total/);
    expect(said('Tu respuesta tarda en promedio')).toContain('5 horas');
    await userEvent.click(screen.getByRole('button', { name: 'Ver los pedidos' }));
    expect(onOpenOrders).toHaveBeenCalledOnce();

    await userEvent.click(screen.getByText('Ver por tienda (2)'));
    expect(screen.getByRole('listitem', { name: 'Resumen de Tienda Sur' }).textContent).toContain('usa la versión 2, y hay una más nueva');
    const fresh = screen.getByRole('listitem', { name: 'Resumen de Tienda Nueva' });
    expect(fresh.textContent).toContain('todavía no lo usa');
    await userEvent.click(within(fresh).getByRole('button'));
    expect(onShowSteps).toHaveBeenCalledWith('10000000-0000-4000-8000-000000000003');
  });

  it('lo que no se sabe no es cero', async () => {
    show([network(figures({ orders_without_total: undefined }))]);
    expect(await screen.findByText('Ninguno decidido todavía')).toBeTruthy();
    expect(said('Tu respuesta tarda en promedio')).toContain('Sin datos');
    // Quien no puede ver precios no ve la fila.
    expect(screen.queryByText('Valor de los aceptados')).toBeNull();
  });

  it('un error no muestra números, y reintentar los trae', async () => {
    const good = network(figures({ needs_date: 1 }));
    const { update } = show([good, null, good]);
    await screen.findByText('Falta ponerles fecha');
    update({ refreshKey: 1 });
    expect(await screen.findByText('No se pudo cargar el resumen de la red')).toBeTruthy();
    expect(screen.queryByText('Falta ponerles fecha')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Falta ponerles fecha')).toBeTruthy();
  });

  it('sin tiendas no ocupa lugar', async () => {
    const { container } = show([network(figures(), [])]);
    await vi.waitFor(() => expect(container.childElementCount).toBe(0));
  });
});
