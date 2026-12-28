/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SessionDeadlineBanner } from './SessionDeadlineBanner';

afterEach(cleanup);

describe('SessionDeadlineBanner (#460)', () => {
  const endsAtMs = new Date(2026, 11, 28, 18, 40).getTime();
  const time = new Date(endsAtMs).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });

  it('dice a qué hora termina la sesión y qué hacer', () => {
    render(<SessionDeadlineBanner endsAtMs={endsAtMs} imminent={false} onDismiss={() => {}} />);
    const banner = screen.getByRole('status');
    expect(banner.textContent).toContain(`A las ${time} termina tu sesión.`);
    expect(banner.textContent).toContain('Guardá tu trabajo');
  });

  it('en los últimos minutos lo dice, y se puede ocultar', () => {
    const onDismiss = vi.fn();
    render(<SessionDeadlineBanner endsAtMs={endsAtMs} imminent onDismiss={onDismiss} />);
    expect(screen.getByRole('status').textContent).toContain('En unos minutos');
    fireEvent.click(screen.getByRole('button', { name: 'Ocultar aviso' }));
    expect(onDismiss).toHaveBeenCalledOnce();
  });
});
