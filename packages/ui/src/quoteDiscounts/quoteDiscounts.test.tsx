// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { QuoteDiscountRequest, QuoteRevisionDetail } from '@granete/storage';
import { QuoteDiscountPanel, QuoteDiscountsInbox } from './index';

const PROJECT = '10000000-0000-4000-8000-000000000001';
const Q1 = '20000000-0000-4000-8000-000000000001';
const Q2 = '20000000-0000-4000-8000-000000000002';

const request = (extra: Partial<QuoteDiscountRequest> = {}): QuoteDiscountRequest => ({
  id: '30000000-0000-4000-8000-000000000001', projectId: PROJECT, projectName: 'Cocina Ríos', quoteRevisionId: Q1, revisionNumber: 1,
  discountPercent: 12, reason: 'Cliente frecuente', currency: 'MXN', currentTotal: 5320, total: 4717.6, state: 'pending', requestedBy: 'Vera',
  mine: false, createdAt: '2026-12-30T10:00:00Z', ...extra,
});

type Route = (body: Record<string, unknown>, url: URL) => { status?: number; body: unknown };
/** Contesta por método y final de la ruta; lo demás falla con ruido. */
function serve(routes: Record<string, Route>) {
  const calls: { key: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit) => {
    const url = new URL(input, 'http://test.local');
    const key = Object.keys(routes).find((name) => name.startsWith(`${init.method} `) && url.pathname.endsWith(name.slice(name.indexOf(' ') + 1)));
    if (!key) throw new Error(`sin respuesta para ${init.method} ${url.pathname}`);
    const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    calls.push({ key, body });
    const answer = routes[key]!(body, url);
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers: { 'Content-Type': 'application/json' } });
  }));
  return calls;
}
const show = (node: ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('QuoteDiscountsInbox', () => {
  const inbox = (props: Partial<Parameters<typeof QuoteDiscountsInbox>[0]> = {}) => (
    <QuoteDiscountsInbox baseUrl="http://test.local/api" token="t" queryKey={['quote-discounts']} canDecide onOpenQuote={vi.fn()} {...props} />);
  const lists = (pending: readonly QuoteDiscountRequest[], decided: readonly QuoteDiscountRequest[] = []): Route =>
    (_, url) => ({ body: { items: url.searchParams.get('state') === 'pending' ? pending : decided } });

  it('cuenta los que esperan, aprueba y avisa que hay otra cotización', async () => {
    let items = [request()];
    const calls = serve({
      'GET /quote-discounts': (body, url) => lists(items)(body, url),
      'POST /approve': () => { items = []; return { body: request({ state: 'approved', resultQuoteRevisionId: Q2, decidedAt: '2026-12-30T11:00:00Z' }) }; },
    });
    const onNewQuote = vi.fn();
    show(inbox({ onNewQuote }));
    expect((await screen.findByRole('heading', { name: /Descuentos por aprobar/ })).textContent).toContain('1');
    const item = screen.getByRole('listitem', { name: 'Descuento de Cocina Ríos' });
    expect(item.textContent).toContain('Vera pide 12 % en Q1: de $5,320.00 MXN a $4,717.60 MXN');
    expect(item.textContent).toContain('Motivo: Cliente frecuente');
    fireEvent.click(within(item).getByRole('button', { name: 'Aprobar' }));
    expect(calls.some((call) => call.key === 'POST /approve')).toBe(false);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Aprobar' }));
    expect((await screen.findByRole('status')).textContent).toContain('Aprobaste el descuento de Cocina Ríos');
    expect(onNewQuote).toHaveBeenCalledWith(PROJECT);
    await waitFor(() => expect(screen.queryByRole('listitem')).toBeNull());
  });

  it('para rechazar hay que decir por qué', async () => {
    const calls = serve({ 'GET /quote-discounts': lists([request()]), 'POST /reject': () => ({ body: request({ state: 'rejected' }) }) });
    show(inbox());
    fireEvent.click(await screen.findByRole('button', { name: 'Rechazar' }));
    const dialog = within(screen.getByRole('dialog'));
    expect((dialog.getByRole('button', { name: 'Rechazar' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(dialog.getByLabelText('Por qué no'), { target: { value: ' Ya tiene promoción ' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Rechazar' }));
    await screen.findByRole('status');
    expect(calls.find((call) => call.key === 'POST /reject')!.body).toEqual({ note: 'Ya tiene promoción' });
  });

  it('dice lo que contestó el servidor cuando pasa el límite, sin cerrar', async () => {
    serve({ 'GET /quote-discounts': lists([request()]), 'POST /approve': () => ({ status: 403, body: { code: 'FORBIDDEN',
      message: 'Ese descuento pasa tu límite', fieldErrors: {}, requestId: 'r', retryable: false, details: {} } }) });
    show(inbox());
    fireEvent.click(await screen.findByRole('button', { name: 'Aprobar' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Aprobar' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Ese descuento pasa tu límite');
  });

  it('quien pide ve lo suyo y la respuesta reciente, sin botones para decidir', async () => {
    const now = new Date().toISOString();
    serve({ 'GET /quote-discounts': lists([request({ mine: true })], [
      request({ id: '30000000-0000-4000-8000-000000000002', projectName: 'Baño', mine: true, state: 'rejected', decidedAt: now, decidedBy: 'Ana', decisionNote: 'Es mucho' }),
      request({ id: '30000000-0000-4000-8000-000000000003', projectName: 'Vieja', mine: true, state: 'rejected', decidedAt: '2020-01-01T00:00:00Z' }),
      request({ id: '30000000-0000-4000-8000-000000000004', projectName: 'Vencida', mine: true, state: 'expired' }),
    ]) });
    show(inbox({ canDecide: false }));
    expect((await screen.findByRole('listitem', { name: 'Descuento de Baño' })).textContent).toContain('Ana: Es mucho');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Aprobar' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Retirar pedido' })).toBeTruthy();
  });

  it('sin pedidos no ocupa lugar', async () => {
    const calls = serve({ 'GET /quote-discounts': lists([]) });
    const { container } = show(inbox());
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(container.textContent).toBe('');
  });
});

describe('QuoteDiscountPanel', () => {
  const quote = (discountPercent?: number) => ({ id: Q1, revisionNumber: 1, status: 'draft',
    commercialSnapshot: { currency: 'MXN', retail: { policyVersion: 1, taxPercent: 0, taxIncluded: false, ...(discountPercent ? { discountPercent, discountAmount: 251 } : {}) } },
  }) as unknown as QuoteRevisionDetail;
  const panel = (props: Partial<Parameters<typeof QuoteDiscountPanel>[0]> = {}) => (
    <QuoteDiscountPanel baseUrl="http://test.local/api" token="t" projectId={PROJECT} quoteRevision={quote()} queryKey={['quote-discounts']} canDecide={false} onNewQuote={vi.fn()} {...props} />);
  const terms = (discountPercent: number, needsApproval: boolean) =>
    ({ discountPercent, currency: 'MXN', currentTotal: 5320, fullTotal: 5320, total: 4717.6, limitPercent: 5, needsApproval });
  const ready = async (name: string) => {
    const button = await screen.findByRole('button', { name });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(button);
  };

  it('por encima del límite pide aprobación con un motivo', async () => {
    let items: QuoteDiscountRequest[] = [];
    const calls = serve({
      'GET /quote-discounts': () => ({ body: { items } }),
      'POST :discount-preview': (body) => ({ body: terms(body.discountPercent as number, true) }),
      'POST :discount': () => { items = [request({ mine: true })]; return { status: 201, body: { outcome: 'approval_requested', terms: terms(12, true), request: items[0] } }; },
    });
    show(panel());
    await ready('Dar descuento');
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Descuento sobre los muebles (%)'), { target: { value: '12' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Calcular' }));
    const ask = await dialog.findByRole('button', { name: 'Pedir aprobación' });
    expect(dialog.getByRole('status').textContent).toContain('hasta 5 % sin pedir permiso');
    expect((ask as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(dialog.getByLabelText('Motivo'), { target: { value: 'Cliente frecuente' } });
    fireEvent.click(ask);
    expect(await screen.findByRole('button', { name: 'Retirar pedido' })).toBeTruthy();
    expect(calls.find((call) => call.key === 'POST :discount')!.body).toEqual({ discountPercent: 12, reason: 'Cliente frecuente' });
    expect(screen.queryByRole('button', { name: 'Dar descuento' })).toBeNull();
  });

  it('cambiar el número borra el cálculo anterior', async () => {
    serve({ 'GET /quote-discounts': () => ({ body: { items: [] } }), 'POST :discount-preview': () => ({ body: terms(4, false) }) });
    show(panel());
    await ready('Dar descuento');
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Descuento sobre los muebles (%)'), { target: { value: '4' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Calcular' }));
    await dialog.findByRole('button', { name: 'Aplicar descuento' });
    fireEvent.change(dialog.getByLabelText('Descuento sobre los muebles (%)'), { target: { value: '40' } });
    expect(dialog.queryByRole('button', { name: 'Aplicar descuento' })).toBeNull();
    expect(dialog.getByRole('button', { name: 'Calcular' })).toBeTruthy();
  });

  it('quitarlo calcula solo y muestra cuánto queda', async () => {
    const calls = serve({ 'GET /quote-discounts': () => ({ body: { items: [] } }), 'POST :discount-preview': () => ({ body: terms(0, false) }) });
    show(panel({ quoteRevision: quote(5) }));
    expect(screen.getByTestId('quote-discount-panel').textContent).toContain('$251.00 MXN menos');
    await ready('Quitar descuento');
    await screen.findByTestId('quote-discount-terms');
    expect(calls.filter((call) => call.key === 'POST :discount-preview').map((call) => call.body)).toEqual([{ discountPercent: 0 }]);
  });

  it('quien decide aprueba desde la cotización y pasa a la nueva', async () => {
    serve({ 'GET /quote-discounts': () => ({ body: { items: [request()] } }), 'POST /approve': () => ({ body: request({ state: 'approved', resultQuoteRevisionId: Q2 }) }) });
    const onNewQuote = vi.fn();
    show(panel({ canDecide: true, onNewQuote }));
    await ready('Aprobar');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Aprobar' }));
    await waitFor(() => expect(onNewQuote).toHaveBeenCalledWith(Q2, expect.stringContaining('Aprobaste 12 %')));
  });

  it('cuenta por qué no se aprobó el último', async () => {
    serve({ 'GET /quote-discounts': () => ({ body: { items: [request({ mine: true, state: 'rejected', decidedBy: 'Ana', decisionNote: 'Es mucho' })] } }) });
    show(panel());
    expect(await screen.findByText(/Ana no aprobó 12 %: Es mucho/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Dar descuento' })).toBeTruthy();
  });
});
