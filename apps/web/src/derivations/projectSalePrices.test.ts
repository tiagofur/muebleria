import { describe, expect, it } from 'vitest';

import type { Project, QuoteBreakdown } from '@granete/domain';
import { createSeedWorkspace } from '@granete/storage';

import { computeProjectSalePrices, computeSelectedProjectBreakdown } from './breakdown';

const served = (salePrice: number) => ({ salePrice }) as QuoteBreakdown;
const project = (id: string, extra: Partial<Project> = {}) =>
  ({
    id,
    name: id,
    currency: 'MXN',
    marginFactor: 1,
    laborFixedCost: 250,
    status: 'draft',
    items: [],
    ...extra,
  }) as unknown as Project;
const catalog = createSeedWorkspace().catalog;

describe('computeProjectSalePrices (#1884)', () => {
  it('has no price when the store lacks one (#455)', () => {
    expect(computeProjectSalePrices([project('a')], catalog, { a: { ...served(0), priceMissing: 'Falta' } }, true)).toEqual({ a: null });
  });

  it('with a server shows the served price, never the local total', () => {
    const prices = computeProjectSalePrices([project('a')], catalog, { a: served(900) }, true);
    expect(prices).toEqual({ a: 900 });
  });

  it('with a server and no answer there is no price', () => {
    // Without a server this same obra does have a local total.
    const seeded = createSeedWorkspace().projects.find(
      (p) => !p.priceSnapshot && computeSelectedProjectBreakdown(p, catalog).breakdown,
    )!;
    const id = seeded.id;
    expect(computeProjectSalePrices([seeded], catalog, {}, false)[id]).toBeGreaterThan(0);
    expect(computeProjectSalePrices([seeded], catalog, {}, true)).toEqual({ [id]: null });
  });

  it('a frozen snapshot wins over the served price', () => {
    const frozen = project('a', {
      priceSnapshot: { breakdown: served(700) } as Project['priceSnapshot'],
    });
    expect(computeProjectSalePrices([frozen], catalog, { a: served(900) }, true)).toEqual({
      a: 700,
    });
  });
});
