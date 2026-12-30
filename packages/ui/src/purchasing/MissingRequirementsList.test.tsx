/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PurchasingScreen } from './PurchasingScreen';

afterEach(cleanup);
const OBRA = { projectId: 'o1', projectName: 'Cocina', releaseNumber: 2, designRevisionNumber: 3 };

describe('obras sin materiales calculados (#1965)', () => {
  it('la obra está en Almacén y se calcula desde su tarjeta', () => {
    const onDerive = vi.fn();
    render(<PurchasingScreen projects={[]} role="almacen" missingRequirements={[OBRA]} planningHandlers={{ onDerive }} />);
    const card = screen.getByTestId('purch-missing-o1');
    expect(card.textContent).toContain('Liberación #2 · Diseño R3');
    expect(card.textContent).toContain('Falta calcular materiales');
    expect(screen.getByText('1 proyecto activo')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Calcular materiales de Cocina' }));
    expect(onDerive).toHaveBeenCalledWith('o1');
  });

  it('un fallo deja el motivo y el reintento; mientras calcula no se repite', () => {
    const props = { projects: [], role: 'almacen', planningHandlers: { onDerive: vi.fn() } };
    const view = render(<PurchasingScreen {...props} missingRequirements={[{ ...OBRA, error: 'Falta el formato del tablero' }]} />);
    expect(screen.getByRole('alert').textContent).toContain('Falta el formato del tablero');
    expect(screen.getByTestId('purch-missing-derive-o1').textContent).toBe('Reintentar');
    view.rerender(<PurchasingScreen {...props} missingRequirements={[{ ...OBRA, busy: true }]} />);
    expect((screen.getByTestId('purch-missing-derive-o1') as HTMLButtonElement).disabled).toBe(true);
  });

  it('quien sólo consulta ve qué falta y a quién le toca', () => {
    render(<PurchasingScreen projects={[]} role="gerente_produccion" missingRequirements={[OBRA]} planningHandlers={{ onDerive: vi.fn() }} />);
    expect(screen.queryByTestId('purch-missing-derive-o1')).toBeNull();
    expect(screen.getByTestId('purch-missing-o1').textContent).toContain('Almacén tiene que calcular');
  });
});
