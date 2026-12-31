import { describe, expect, it, vi } from 'vitest';

import {
  estimateStatus,
  fetchProjectBreakdown,
  quoteLessProjects,
  retailLinesOf,
} from './useProjectsServerEstimates';
import type { Project, QuoteBreakdown } from '@granete/domain';

const project = (overrides: Partial<Project> & { id: string }): Project =>
  ({
    name: 'P',
    customerId: 'C',
    currency: 'MXN',
    marginFactor: 1.35,
    laborFixedCost: 0,
    status: 'draft',
    quantity: 1,
    items: [],
    createdAt: '2026-10-03T00:00:00.000Z',
    updatedAt: '2026-10-03T00:00:00.000Z',
    ...overrides,
  }) as Project;

const breakdown = (salePrice: number): QuoteBreakdown =>
  ({
    materialsCost: 0,
    edgeTotal: 0,
    hardwareTotal: 0,
    directCost: 0,
    laborModular: 0,
    laborFixedCost: 0,
    marginFactor: 1,
    salePrice,
  }) as QuoteBreakdown;

describe('quoteLessProjects', () => {
  const catalog = { modules: [{ id: 'mod-1' }] } as never;

  it('only targets projects without a frozen snapshot', () => {
    const frozen = project({ id: 'frozen', priceSnapshot: { breakdown: breakdown(10) } as Project['priceSnapshot'] });
    const draft = project({ id: 'draft' });
    expect(quoteLessProjects([frozen, draft], catalog).map((p) => p.id)).toEqual(['draft']);
  });

  it('skips projects the local mirror cannot compute (the server would 400 them)', () => {
    const uncomputable = project({
      id: 'junk',
      items: [{ id: 'i1', moduleId: 'mod-missing', quantity: 1, optionChoices: {} } as Project['items'][number]],
    });
    const computable = project({
      id: 'ok',
      items: [],
    });
    expect(quoteLessProjects([uncomputable, computable], catalog).map((p) => p.id)).toEqual(['ok']);
    // #454: sin la receta sólo se mira que no falte una opción obligatoria.
    const store = {
      materials: [], edges: [], hardware: [],
      optionGroups: [{ id: 'g', code: 'CUERPO', name: 'Cuerpo', kind: 'board', required: true, optionIds: ['m'] }],
      modules: [{ id: 'm1', code: 'M1', name: 'Bajo', hardwareLines: [], recipeWithheld: true, optionRoles: ['CUERPO'] }],
    } as never;
    const sold = (id: string, optionChoices: Record<string, string>) =>
      project({ id, items: [{ id: 'i1', moduleId: 'm1', quantity: 1, optionChoices } as Project['items'][number]] });
    expect(quoteLessProjects([sold('full', { CUERPO: 'm' }), sold('short', {})], store).map((p) => p.id)).toEqual(['full']);
    // Without a catalog nothing is provably computable: skip everything.
    expect(quoteLessProjects([computable], undefined)).toEqual([]);
  });
});

describe('estimateStatus', () => {
  it('maps failure counts honestly', () => {
    expect(estimateStatus(0, 3)).toBe('ready');
    expect(estimateStatus(1, 3)).toBe('partial-error');
    expect(estimateStatus(3, 3)).toBe('error');
  });
});

describe('fetchProjectBreakdown', () => {
  it('maps the served JSON through breakdownFromApi', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(new Response(JSON.stringify(breakdown(400)), { status: 200 })),
    );
    const result = await fetchProjectBreakdown(
      'http://api.test',
      'token-1',
      'draft-1',
      fetchImpl as unknown as typeof fetch,
      new AbortController().signal,
    );
    expect(result.salePrice).toBe(400);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(url)).toBe('http://api.test/projects/draft-1/calculate');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer token-1');
  });

  it('throws on non-ok responses (the project shows no price)', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(new Response('boom', { status: 500 })));
    await expect(
      fetchProjectBreakdown(
        'http://api.test',
        'token-1',
        'broken',
        fetchImpl as unknown as typeof fetch,
        new AbortController().signal,
      ),
    ).rejects.toThrow('HTTP 500');
  });
});

describe('retailLinesOf (#455)', () => {
  it('has no lines, instead of local ones, when the store lacks a price', () => {
    const served = { p1: { priceMissing: 'Falta' } } as unknown as Parameters<typeof retailLinesOf>[1];
    expect(retailLinesOf(['p1'], served, new Set())).toEqual({ p1: {} });
  });

  it('knows a project of a store while it is priced again, until the server says otherwise', () => {
    const sold = new Set<string>();
    const served = { p1: { ...breakdown(907.6), retailLines: { a: 657.6 } }, p2: breakdown(10) };
    expect(retailLinesOf(['p1', 'p2'], served, sold)).toEqual({ p1: { a: 657.6 } });
    expect(retailLinesOf(['p1', 'p2'], {}, sold)).toEqual({ p1: {} });
    expect(retailLinesOf(['p1'], { p1: breakdown(10) }, sold)).toEqual({});
    expect(retailLinesOf(['p1'], {}, sold)).toEqual({});
  });
});
