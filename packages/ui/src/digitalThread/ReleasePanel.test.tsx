// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { FactoryReleasePanel, ReleasePanel, type ReleasePanelProps } from './ReconciliationCommandPanels';

// #1820 — the release panel recognises an already-released pair.

afterEach(cleanup);

function props(overrides: Partial<ReleasePanelProps> = {}): ReleasePanelProps {
  return {
    canRelease: true,
    revisionApproved: true,
    quoteAccepted: true,
    quoteLabel: 'Q2',
    preflightReady: true,
    submitting: false,
    error: null,
    preflightIssues: [],
    onOpenReview: vi.fn(),
    ...overrides,
  };
}

describe('FactoryReleasePanel (#456)', () => {
  it('la tienda lee quién la libera y no tiene con qué hacerlo', () => {
    const { rerender } = render(<FactoryReleasePanel pairRelease={null} />);
    expect(screen.getByText(/La libera la fábrica, cuando acepta tu pedido/)).toBeTruthy();
    rerender(<FactoryReleasePanel pairRelease={{ releaseNumber: 1, releasedAtLabel: '30 dic 2026' }} />);
    expect(screen.getByText(/Liberada · liberación 1/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('ReleasePanel — par ya liberado (#1820)', () => {
  it('sin liberación del par, crear la liberación es la acción principal', () => {
    render(<ReleasePanel {...props()} />);
    expect(screen.queryByTestId('release-pair-released')).toBeNull();
    const create = screen.getByTestId('open-release-review-btn');
    expect(create.textContent).toContain('Crear liberación de producción');
    expect(create.className).toContain('btn--primary');
  });

  it('con el par liberado lo dice, abre Ingeniería como principal y deja volver a liberar como secundaria', () => {
    const onOpenPairRelease = vi.fn();
    const onOpenReview = vi.fn();
    render(
      <ReleasePanel
        {...props({
          onOpenReview,
          pairRelease: { releaseNumber: 4, releasedAtLabel: '12 dic 2026' },
          onOpenPairRelease,
        })}
      />,
    );
    expect(screen.getByTestId('release-pair-released').textContent).toContain('liberación 4 · 12 dic 2026');

    const engineering = screen.getByTestId('release-pair-open-engineering');
    expect(engineering.className).toContain('btn--primary');
    fireEvent.click(engineering);
    expect(onOpenPairRelease).toHaveBeenCalledTimes(1);

    const again = screen.getByTestId('open-release-review-btn');
    expect(again.textContent).toContain('Volver a liberar este par');
    expect(again.className).not.toContain('btn--primary');
    fireEvent.click(again);
    expect(onOpenReview).toHaveBeenCalledTimes(1);
  });

  it('volver a liberar respeta los mismos bloqueos que crear (preflight)', () => {
    render(
      <ReleasePanel
        {...props({ preflightReady: false, pairRelease: { releaseNumber: 4, releasedAtLabel: '12 dic 2026' } })}
      />,
    );
    expect((screen.getByTestId('open-release-review-btn') as HTMLButtonElement).disabled).toBe(true);
  });
});
