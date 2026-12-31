/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Agregado, AgregadoKitModelsCatalog } from '@granete/domain';

import { AgregadoKitModelsModal } from './AgregadoKitModelsModal';

afterEach(cleanup);

const agregado: Agregado = { id: 'agr', code: 'CAJ', name: 'Cajón', commercialKitHardwareId: 'kit-a' };

function catalog(moduleChargesKit = false): AgregadoKitModelsCatalog {
  return {
    agregados: [agregado],
    optionGroups: [],
    structures: [],
    hardware: [
      { id: 'kit-a', code: 'KIT-A', name: 'Juego A', unit: 'set', costPerUnit: 1, active: true },
      { id: 'kit-b', code: 'KIT-B', name: 'Juego B', unit: 'set', costPerUnit: 1, active: true },
    ],
    modules: [
      {
        id: 'm', code: 'MOD-1', name: 'Mueble', agregados: [{ agregadoId: 'agr', quantity: 1 }],
        hardwareLines: moduleChargesKit
          ? [{ id: 'l', quantity: 1, optionRole: 'FIXED', hardwareId: 'kit-a' }]
          : [],
      },
    ],
  } as unknown as AgregadoKitModelsCatalog;
}

describe('AgregadoKitModelsModal (#1435)', () => {
  it('ofrece los juegos marcados y cobra el juego por defecto', async () => {
    const onSubmit = vi.fn(async () => {});
    const onClose = vi.fn();
    render(<AgregadoKitModelsModal agregado={agregado} catalog={catalog()} onSubmit={onSubmit} onClose={onClose} />);

    expect(screen.getByTestId('agregado-kit-models-submit')).toHaveProperty('disabled', true);
    screen.getByText('Van a poder elegir: MOD-1.');
    await userEvent.click(screen.getByRole('checkbox', { name: 'KIT-B Juego B' }));
    await userEvent.click(screen.getByTestId('agregado-kit-models-submit'));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onSubmit).toHaveBeenCalledWith({ agregadoId: 'agr', kitIds: ['kit-b'], chargeKit: true });
  });

  it('no marca el cobro cuando un mueble ya paga el juego a mano', () => {
    render(<AgregadoKitModelsModal agregado={agregado} catalog={catalog(true)} onSubmit={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByTestId('agregado-kit-models-charge')).toHaveProperty('checked', false);
    expect(screen.getByTestId('agregado-kit-models-double-charge').textContent).toContain('MOD-1 ya cobra KIT-A');
  });

  it('un cajón ya cobra su juego: no pregunta y avisa del que está a mano (#1969)', () => {
    const drawer: Agregado = { ...agregado, drawerSystem: {} };
    render(<AgregadoKitModelsModal agregado={drawer} catalog={catalog(true)} onSubmit={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByTestId('agregado-kit-models-charge')).toBeNull();
    screen.getByTestId('agregado-kit-models-charged');
    expect(screen.getByTestId('agregado-kit-models-double-charge').textContent).toContain('MOD-1 lleva KIT-A');
  });

  it('un guardado rechazado deja la ventana abierta con el motivo', async () => {
    const onClose = vi.fn();
    render(
      <AgregadoKitModelsModal agregado={agregado} catalog={catalog()} onClose={onClose}
        onSubmit={async () => { throw new Error('Sin conexión.'); }} />,
    );
    await userEvent.click(screen.getByRole('checkbox', { name: 'KIT-B Juego B' }));
    await userEvent.click(screen.getByTestId('agregado-kit-models-submit'));
    expect((await screen.findByRole('alert')).textContent).toContain('Sin conexión.');
    expect(onClose).not.toHaveBeenCalled();
  });
});
