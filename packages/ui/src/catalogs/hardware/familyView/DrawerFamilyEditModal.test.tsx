/**
 * #1633 «Editar familia»: validación por campo, orden, confirmación al
 * cambiar un mínimo y el estado stale (412) con «Recargar» que conserva lo
 * escrito.
 * @vitest-environment jsdom
 */

import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DrawerFamilyEditDraft } from '@granete/domain';

import { DrawerFamilyEditModal, type DrawerFamilyEditOutcome } from './DrawerFamilyEditModal';

afterEach(cleanup);

const draft: DrawerFamilyEditDraft = {
  agregadoId: 'agr',
  name: 'Cajón Sistema',
  brand: 'Blum',
  line: '',
  heights: [
    { kitHardwareId: 'kit-m', kitCode: 'SYS-M', label: 'M', khMinMm: '108', backHeightMm: '', kitCostPerUnit: '300', originalKhMinMm: 108 },
    { kitHardwareId: 'kit-e', kitCode: 'SYS-E', label: 'E', khMinMm: '209', backHeightMm: '185', kitCostPerUnit: '420', originalKhMinMm: 209 },
  ],
};

function setup(onSave = vi.fn<(e: unknown) => Promise<DrawerFamilyEditOutcome>>().mockResolvedValue({ status: 'saved' }), onReload = vi.fn().mockResolvedValue(undefined)) {
  const onClose = vi.fn();
  render(<DrawerFamilyEditModal open onClose={onClose} currentDraft={draft} onSave={onSave} onReload={onReload} />);
  return { onSave, onReload, onClose, user: userEvent.setup() };
}

describe('#1633 DrawerFamilyEditModal', () => {
  it('guarda identidad, etiquetas, precio y orden en una edición', async () => {
    const { onSave, onClose, user } = setup();
    await user.clear(screen.getByTestId('drawer-family-edit-name'));
    await user.type(screen.getByTestId('drawer-family-edit-name'), 'Legrabox');
    await user.clear(screen.getByTestId('drawer-family-edit-label-1'));
    await user.type(screen.getByTestId('drawer-family-edit-label-1'), 'E alta');
    await user.clear(screen.getByTestId('drawer-family-edit-kitCostPerUnit-0'));
    await user.type(screen.getByTestId('drawer-family-edit-kitCostPerUnit-0'), '310');
    await user.click(screen.getByRole('button', { name: 'Subir la altura E alta' }));
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(onSave).toHaveBeenCalledWith({
      agregadoId: 'agr',
      name: 'Legrabox',
      brand: 'Blum',
      line: '',
      heights: [
        { kitHardwareId: 'kit-e', label: 'E alta', khMinMm: 209, backHeightMm: 185, kitCostPerUnit: 420 },
        { kitHardwareId: 'kit-m', label: 'M', khMinMm: 108, kitCostPerUnit: 310 },
      ],
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('muestra el problema al lado del campo y no guarda', async () => {
    const { onSave, user } = setup();
    await user.clear(screen.getByTestId('drawer-family-edit-label-1'));
    await user.type(screen.getByTestId('drawer-family-edit-label-1'), 'm');
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(onSave).not.toHaveBeenCalled();
    const field = screen.getByTestId('drawer-family-edit-label-1');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAccessibleDescription('Otra altura ya se llama «m».');
    expect(screen.getByRole('button', { name: 'Guardar' })).toBeDisabled();
  });

  it('cambiar un mínimo pide confirmación antes de guardar', async () => {
    const { onSave, user } = setup();
    await user.clear(screen.getByTestId('drawer-family-edit-khMinMm-0'));
    await user.type(screen.getByTestId('drawer-family-edit-khMinMm-0'), '106');
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByTestId('drawer-family-edit-confirm-minimums')).toHaveTextContent('Cambiás el mínimo de M');
    await user.click(screen.getByRole('button', { name: 'Guardar igual' }));
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('stale: banner con «Recargar»; recargar conserva lo escrito y adopta lo fresco', async () => {
    const onSave = vi.fn<(e: unknown) => Promise<DrawerFamilyEditOutcome>>()
      .mockResolvedValueOnce({ status: 'stale', message: 'La familia cambió mientras editabas.' })
      .mockResolvedValueOnce({ status: 'saved' });
    // El padre recalcula el borrador desde el catálogo fresco tras recargar.
    const fresh: DrawerFamilyEditDraft = {
      ...draft,
      name: 'Nombre de otro',
      heights: [...draft.heights.map((h) => (h.kitHardwareId === 'kit-m' ? { ...h, kitCostPerUnit: '470' } : h)), { kitHardwareId: 'kit-k', kitCode: 'SYS-K', label: 'K', khMinMm: '146', backHeightMm: '', kitCostPerUnit: '350', originalKhMinMm: 146 }],
    };
    let reloadParent: () => void = () => {};
    function Host() {
      const [current, setCurrent] = useState(draft);
      reloadParent = () => setCurrent(fresh);
      return (
        <DrawerFamilyEditModal
          open
          onClose={vi.fn()}
          currentDraft={current}
          onSave={onSave}
          onReload={async () => { reloadParent(); }}
        />
      );
    }
    render(<Host />);
    const user = userEvent.setup();
    await user.clear(screen.getByTestId('drawer-family-edit-name'));
    await user.type(screen.getByTestId('drawer-family-edit-name'), 'Mío');
    await user.click(screen.getByRole('button', { name: 'Guardar' }));

    expect(await screen.findByTestId('drawer-family-edit-stale')).toHaveTextContent('La familia cambió mientras editabas.');
    expect(screen.getByRole('button', { name: 'Guardar' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Recargar' }));

    expect(await screen.findByRole('status')).toHaveTextContent('Tus cambios siguen acá');
    expect(screen.queryByTestId('drawer-family-edit-stale')).toBeNull();
    expect(screen.getByTestId('drawer-family-edit-name')).toHaveValue('Mío');
    expect(screen.getByTestId('drawer-family-edit-label-2')).toHaveValue('K');
    // Lo que no tocaste toma lo fresco del servidor (no pisa al otro).
    expect(screen.getByTestId('drawer-family-edit-kitCostPerUnit-0')).toHaveValue('470');
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
  });

  it('un error de guardado queda en el modal, con lo escrito', async () => {
    const { user } = setup(vi.fn<(e: unknown) => Promise<DrawerFamilyEditOutcome>>().mockRejectedValue(new Error('No se pudo guardar.')));
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo guardar.');
    expect(screen.getByTestId('drawer-family-edit-modal')).toBeInTheDocument();
  });
});
