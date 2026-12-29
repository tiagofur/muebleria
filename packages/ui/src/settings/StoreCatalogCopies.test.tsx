/**
 * Comparar los muebles de la tienda con los publicados (#454).
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GraneteApiClient, type StoreCatalogCopy, type StoreCatalogSubscription } from '@granete/storage';
import { StoreCatalogCopiesDialog } from './StoreCatalogCopies';

const uuid = (n: number) => `10000000-0000-4000-8000-00000000000${n}`;
const party = { id: uuid(8), name: 'Fábrica Norte', slug: 'fabrica-norte', type: 'factory' as const };
const subscription: StoreCatalogSubscription = { id: uuid(7), relationship_id: uuid(6), store: party, factory: party, status: 'active', publication_id: uuid(1),
  catalog_version: 1, publication_status: 'published', update: null, can_update: false, created_at: '2026-01-03T12:00:00Z', last_applied_at: '2026-01-03T12:00:00Z', ended_at: null, version: 4 };
const copy = (n: number, name: string, over: Partial<StoreCatalogCopy> = {}): StoreCatalogCopy => ({ module_id: uuid(n), code: `BJ-${n}`, name, product_id: uuid(1),
  product_name: name, classification: 'equivalent', areas: [], linkable: true, decision: 'pending', version: 0, ...over });
const COPIES = [
  copy(2, 'Bajo 60'),
  copy(3, 'Bajo 80', { classification: 'commercial', areas: ['name'] }),
  copy(4, 'Alacena', { classification: 'manufacturing', areas: ['measures'], linkable: false }),
  copy(5, 'Ropero', { classification: 'manufacturing', areas: ['manufacturing'], linkable: false, decision: 'linked', version: 2 }),
];
const summary = { publication_id: uuid(1), catalog_version: 1, total: 4, equivalent: 1, commercial: 1, manufacturing: 2, unverified: 0, unmatched: 0, pending: 3, linked: 1, own: 0,
  products_without_copy: 0 };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function setup({ canManage = true, decide = () => json(summary) } = {}) {
  const calls: { readonly method: string; readonly url: string; readonly body: unknown }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
    calls.push({ method: init?.method ?? 'GET', url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (init?.method === 'POST') return decide();
    // Dos páginas: la segunda trae las que ya no caben en la primera.
    return json(String(url).includes('cursor=')
      ? { summary, items: COPIES.slice(2), next_cursor: null }
      : { summary, items: COPIES.slice(0, 2), next_cursor: uuid(3) });
  }));
  render(<StoreCatalogCopiesDialog api={new GraneteApiClient('http://api')} token="token" subscription={subscription} canManage={canManage} onClose={() => undefined} />);
  return { posts: () => calls.filter((call) => call.method === 'POST'), reads: () => calls.filter((call) => call.method === 'GET').length };
}
const choice = (name: string) => screen.getByLabelText(`Qué es ${name}`) as HTMLSelectElement;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('StoreCatalogCopiesDialog', () => {
  it('marca juntos los que se fabrican igual y guarda sólo lo que cambió', async () => {
    const user = userEvent.setup();
    const { posts } = setup();
    await user.click(await screen.findByRole('button', { name: 'Marcar como de la fábrica los 2 que se fabrican igual' }));
    expect(choice('Alacena').value).toBe('pending');
    expect((choice('Alacena').querySelector('option[value="linked"]') as HTMLOptionElement).disabled).toBe(true);
    await user.selectOptions(choice('Alacena'), 'own');
    await user.selectOptions(choice('Bajo 80'), 'pending');
    await user.click(screen.getByRole('button', { name: 'Guardar 2 decisiones' }));
    await screen.findByText('Guardaste 2 decisiones.');
    expect(posts().map((call) => call.body)).toEqual([{ publication_id: uuid(1), decisions: [
      { module_id: uuid(2), decision: 'linked', expected_version: 0 },
      { module_id: uuid(4), decision: 'own', expected_version: 0 }] }]);
  });

  it('explica la diferencia y avisa si un confirmado dejó de coincidir', async () => {
    const user = userEvent.setup();
    setup();
    await screen.findByText('Se fabrica igual que Bajo 80. Cambia: nombre.');
    expect(screen.getByText('No se fabrica igual que Alacena. Cambia: medidas.')).toBeTruthy();
    expect(screen.getByText('Ya no coincide con lo que confirmaste')).toBeTruthy();
    await user.click(screen.getByLabelText('Ver sólo los que faltan decidir'));
    expect(screen.queryByLabelText('Qué es Ropero')).toBeNull();
  });

  it('si algo cambió, no guarda nada y vuelve a comparar', async () => {
    const user = userEvent.setup();
    const { reads } = setup({ decide: () => json({ code: 'CATALOG_COPY_NOT_EQUIVALENT', message: 'Hay muebles que no se fabrican igual', fieldErrors: {},
      requestId: 'r', retryable: false, details: {} }, 422) });
    await screen.findByText('Se fabrica igual que Bajo 60.');
    await user.selectOptions(choice('Bajo 60'), 'linked');
    await user.click(screen.getByRole('button', { name: 'Guardar 1 decisión' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Hay muebles que no se fabrican igual');
    expect(choice('Bajo 60').value).toBe('pending');
    expect(reads()).toBe(4);
  });

  it('gerencia de ventas mira y no decide', async () => {
    setup({ canManage: false });
    await screen.findByText('Se fabrica igual que Bajo 60.');
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button', { name: /Guardar|Marcar/ })).toBeNull();
    expect(screen.getAllByText('Sin decidir')).toHaveLength(3);
  });
});
