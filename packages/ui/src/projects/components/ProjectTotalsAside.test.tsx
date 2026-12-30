/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectTotalsAside } from './ProjectTotalsAside';

const context = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('./projectDetailContext', () => ({ useProjectDetail: () => context.value }));

const breakdown = { materialsCost: 0, edgeTotal: 0, hardwareTotal: 0, directCost: 0, laborModular: 0, laborFixedCost: 300, marginFactor: 1.35, salePrice: 8300 };
const ready = { kind: 'ready', revisionNumber: 1, capturedAt: '2026-12-30T10:00:00Z', currency: 'MXN' };

function show(value: Record<string, unknown>) {
  context.value = { project: { currency: 'MXN', items: [] }, breakdown: null, exportErrors: [], showCosts: true, ...value };
  render(<ProjectTotalsAside />);
}

describe('ProjectTotalsAside de una tienda sin los costos de su fábrica (#455)', () => {
  afterEach(cleanup);

  it('says why there is no price', () => {
    show({ quoteAuthority: { kind: 'empty', message: 'Sin revisión' }, priceMissing: 'Falta el precio al público de Bajo.' });
    expect(screen.getByTestId('price-missing').textContent).toBe('Falta el precio al público de Bajo.');
  });

  it('shows the price without a stack of costs in zero', () => {
    show({ quoteAuthority: ready, breakdown, costsWithheld: true });
    expect(screen.getByText('$8,300.00 MXN')).toBeTruthy();
    expect(screen.queryByText('Costo directo')).toBeNull();
    cleanup();
    show({ quoteAuthority: ready, breakdown });
    expect(screen.getByText('Costo directo')).toBeTruthy();
  });
});
