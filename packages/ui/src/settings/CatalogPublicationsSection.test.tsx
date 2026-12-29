/**
 * Catálogo de la fábrica para sus tiendas (#454): qué se elige, qué se revisa y
 * qué viaja al publicar o retirar.
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CatalogPublication, CatalogPublicationReview } from '@granete/storage';
import { CatalogPublicationsSection } from './CatalogPublicationsSection';

const BASE = '10000000-0000-4000-8000-00000000000';
const products = [
  { id: `${BASE}1`, code: 'BJ-60', name: 'Bajo 60', category: 'Cocina' },
  { id: `${BASE}2`, code: 'BJ-80', name: 'Bajo 80', category: 'Cocina' },
  { id: `${BASE}3`, code: 'RP-90', name: 'Ropero 90', category: 'Recámara' },
];

const publication = (over: Partial<CatalogPublication> = {}): CatalogPublication => ({
  id: '20000000-0000-4000-8000-000000000001', status: 'published', version: 1, revision: 2, notes: '', product_ids: [products[0]!.id],
  content_fingerprint: 'c', retire_reason: null, created_at: '2026-01-01T12:00:00Z', updated_at: '2026-01-01T12:00:00Z', published_at: '2026-01-02T12:00:00Z', retired_at: null,
  ...over,
});
const draft = (over: Partial<CatalogPublication> = {}) =>
  publication({ id: '20000000-0000-4000-8000-000000000002', status: 'draft', version: null, revision: 1, content_fingerprint: null, published_at: null, ...over });
const review = (over: Partial<CatalogPublicationReview> = {}): CatalogPublicationReview => ({
  publication_id: draft().id, base_publication_id: null, base_version: null, product_count: 1, source_fingerprint: 'reviewed-1', breaking: false, changes: [], issues: [], ...over,
});

type Call = { readonly method: string; readonly path: string; readonly body: unknown; readonly ifMatch: string | null };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const apiError = (code: string, message: string, status: number) =>
  json({ code, message, fieldErrors: {}, requestId: 'request-454', retryable: false, details: {} }, status);

const factory = { id: `${BASE}8`, name: 'Fábrica Norte', slug: 'fabrica-norte', type: 'factory' };
const store = { id: `${BASE}9`, name: 'Tienda Sur', slug: 'tienda-sur', type: 'store' };
const subscription = (publicationId: string) => ({
  id: '30000000-0000-4000-8000-000000000001', relationship_id: '40000000-0000-4000-8000-000000000001', store, factory, status: 'active', publication_id: publicationId,
  catalog_version: 1, publication_status: 'published', update: null, can_update: true, created_at: '2026-01-03T12:00:00Z', last_applied_at: '2026-01-03T12:00:00Z', ended_at: null, version: 1,
});

function setup(items: readonly CatalogPublication[], respond: (call: Call) => Response, { canPublish = true, used = [] as readonly unknown[] } = {}) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
    const call = { method: init?.method ?? 'GET', path: String(url).replace('http://api', ''), body: init?.body ? JSON.parse(String(init.body)) : undefined,
      ifMatch: new Headers(init?.headers).get('If-Match') };
    calls.push(call);
    if (call.path === '/catalog-publications' && call.method === 'GET') return json({ items, next_cursor: null });
    if (call.path === '/catalog-subscriptions') return json({ items: used, next_cursor: null });
    return respond(call);
  }));
  render(<CatalogPublicationsSection baseUrl="http://api" token="token" products={products} canPublish={canPublish} />);
  return { commands: () => calls.filter((call) => call.method !== 'GET') };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('CatalogPublicationsSection', () => {
  it('elige, revisa y publica exactamente lo revisado', async () => {
    const user = userEvent.setup();
    const { commands } = setup([], (call) => {
      if (call.path.endsWith('/review')) return json(review({ product_count: 2 }));
      if (call.path.endsWith(':publish')) return json(publication({ id: draft().id }));
      return json(draft({ product_ids: [products[0]!.id, products[1]!.id] }), 201);
    });
    await user.click(await screen.findByRole('button', { name: 'Preparar una versión' }));
    const save = screen.getByRole('button', { name: 'Guardar y revisar' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await user.type(screen.getByRole('searchbox'), 'cocina');
    expect(screen.queryByLabelText(/Ropero 90/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Elegir los que se ven' }));
    expect(screen.getByText('2 muebles elegidos')).toBeTruthy();
    await user.click(save);
    await screen.findByText(/Es la primera que publicás/);
    await user.click(screen.getByRole('button', { name: 'Publicar versión' }));
    await screen.findByText(/La versión 1 está en oferta/);
    expect(commands().map((call) => call.body)).toEqual([
      { product_ids: [products[0]!.id, products[1]!.id], notes: '' },
      { source_fingerprint: 'reviewed-1' },
    ]);
    expect(commands()[1]!.ifMatch).toBe('"v1"');
  });

  it('dice qué falta y no deja publicarlo', async () => {
    const user = userEvent.setup();
    const { commands } = setup([draft()], () => json(review({ issues: [
      { code: 'choice_without_options', product_id: products[0]!.id, product_code: 'BJ-60', product_name: 'Bajo 60', role: 'CUERPO' }] })));
    await user.click(await screen.findByRole('button', { name: 'Seguir con el borrador' }));
    await user.click(screen.getByRole('button', { name: 'Guardar y revisar' }));
    await screen.findByText('Bajo 60: no hay ninguna opción activa para CUERPO.');
    expect((screen.getByRole('button', { name: 'Publicar versión' }) as HTMLButtonElement).disabled).toBe(true);
    // Nada cambió: revisar no guarda otra vez.
    expect(commands()).toHaveLength(0);
  });

  it('si el catálogo cambió, muestra la revisión nueva antes de publicar', async () => {
    const user = userEvent.setup();
    let read = 0;
    const { commands } = setup([publication(), draft()], (call) => {
      if (call.path.endsWith('/review')) {
        read += 1;
        return json(review({ base_version: 1, source_fingerprint: `reviewed-${read}`, breaking: read > 1, changes: read === 1 ? [] : [
          { kind: 'product_changed', id: products[0]!.id, code: 'BJ-60', name: 'Bajo 60', areas: ['measures', 'manufacturing'], breaking: true }] }));
      }
      return read === 1 ? apiError('CATALOG_DRAFT_STALE', 'El catálogo cambió después de la revisión', 409) : json(publication({ version: 2 }));
    });
    await user.click(await screen.findByRole('button', { name: 'Seguir con el borrador' }));
    await user.click(screen.getByRole('button', { name: 'Guardar y revisar' }));
    await user.click(await screen.findByRole('button', { name: 'Publicar versión' }));
    await screen.findByText('El catálogo cambió después de la revisión');
    expect(screen.getByRole('dialog').textContent).toContain('Bajo 60, cambia: medidas, fabricación No es compatible con la anterior');
    await user.click(screen.getByRole('button', { name: 'Publicar versión' }));
    await screen.findByText(/La versión 2 está en oferta/);
    expect(commands().map((call) => call.body)).toEqual([{ source_fingerprint: 'reviewed-1' }, { source_fingerprint: 'reviewed-2' }]);
  });

  it('ingeniería prepara y no publica ni retira', async () => {
    const user = userEvent.setup();
    setup([publication(), draft()], () => json(review()), { canPublish: false });
    await user.click(await screen.findByRole('button', { name: 'Seguir con el borrador' }));
    await user.click(screen.getByRole('button', { name: 'Guardar y revisar' }));
    await screen.findByText(/Publicarlo le toca a administración/);
    expect(screen.queryByRole('button', { name: 'Publicar versión' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Listo' }));
    expect(screen.queryByRole('button', { name: 'Retirar' })).toBeNull();
  });

  it('retirar pide motivo y dice qué tiendas siguen con esa versión', async () => {
    const user = userEvent.setup();
    const old = publication({ id: '20000000-0000-4000-8000-000000000005', version: 1 });
    const { commands } = setup([publication({ version: 2 }), old], () => json({ ...old, status: 'retired' }), { used: [subscription(old.id)] });
    const card = await screen.findByRole('listitem', { name: 'Versión 1' });
    expect(within(card).getByText('Anterior')).toBeTruthy();
    expect(within(screen.getByRole('listitem', { name: 'Versión 2' })).getByText('En oferta')).toBeTruthy();
    await user.click(within(card).getByRole('button', { name: 'Retirar' }));
    expect(screen.getByRole('dialog').textContent).toContain('Siguen con ella: Tienda Sur.');
    const submit = screen.getByRole('button', { name: 'Retirar versión' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    await user.type(screen.getByLabelText('Motivo'), 'fin de temporada');
    await user.click(submit);
    await waitFor(() => expect(commands().map((call) => call.body)).toEqual([{ reason: 'fin de temporada' }]));
  });

  it('un cambio ajeno cierra el paso y trae lo vigente', async () => {
    const user = userEvent.setup();
    setup([draft()], () => apiError('VERSION_CONFLICT', 'El borrador cambió', 409));
    await user.click(await screen.findByRole('button', { name: 'Seguir con el borrador' }));
    await user.click(screen.getByLabelText(/Ropero 90/));
    await user.click(screen.getByRole('button', { name: 'Guardar y revisar' }));
    expect((await screen.findByRole('alert')).textContent).toBe('El borrador cambió');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('un error de carga no se muestra como «sin versiones»', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => apiError('INTERNAL_ERROR', 'x', 500)));
    render(<CatalogPublicationsSection baseUrl="http://api" token="token" products={products} canPublish />);
    await screen.findByText('No se pudo cargar el catálogo para tiendas');
    expect(screen.queryByText(/Todavía no publicaste/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Preparar/ })).toBeNull();
  });
});
