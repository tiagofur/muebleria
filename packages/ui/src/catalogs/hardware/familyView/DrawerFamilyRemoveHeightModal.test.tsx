/**
 * #1633 «Quitar altura»: el veredicto del servidor habilita o bloquea la
 * confirmación con su razón accesible; «en uso» y 412 se explican.
 * @vitest-environment jsdom
 */

import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DrawerFamilyRemoveHeightModal, type RemoveHeightOutcome } from './DrawerFamilyRemoveHeightModal';

afterEach(cleanup);

const heights = [
  { kitHardwareId: 'kit-m', label: 'M', khMinMm: 108 },
  { kitHardwareId: 'kit-e', label: 'E', khMinMm: 209 },
];

function setup(
  onCheck = vi.fn().mockResolvedValue({ removable: true }),
  onRemove = vi.fn<(id: string) => Promise<RemoveHeightOutcome>>().mockResolvedValue({ status: 'removed' }),
  onReload = vi.fn().mockResolvedValue(undefined),
) {
  const onClose = vi.fn();
  render(
    <DrawerFamilyRemoveHeightModal open onClose={onClose} familyName="Cajón Sistema" heights={heights} onCheck={onCheck} onRemove={onRemove} onReload={onReload} />,
  );
  return { onCheck, onRemove, onReload, onClose, user: userEvent.setup() };
}

describe('#1633 DrawerFamilyRemoveHeightModal', () => {
  it('no se puede confirmar sin elegir altura', () => {
    setup();
    expect(screen.getByTestId('drawer-family-remove-height-confirm')).toBeDisabled();
  });

  it('al elegir una altura que se puede quitar habilita y quita', async () => {
    const { onCheck, onRemove, onClose, user } = setup();
    await user.click(screen.getByTestId('drawer-family-remove-height-option-M'));
    expect(onCheck).toHaveBeenCalledWith('kit-m');
    const confirm = screen.getByTestId('drawer-family-remove-height-confirm');
    await waitFor(() => expect(confirm).toBeEnabled());
    expect(confirm).toHaveTextContent('Quitar la altura M');
    await user.click(confirm);
    expect(onRemove).toHaveBeenCalledWith('kit-m');
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('una altura en uso queda bloqueada con su razón asociada al botón', async () => {
    const { onRemove, user } = setup(vi.fn().mockResolvedValue({ removable: false, reason: 'La usan 3 cotizaciones; desactivala en vez de borrarla.' }));
    await user.click(screen.getByTestId('drawer-family-remove-height-option-E'));
    const reason = await screen.findByTestId('drawer-family-remove-height-blocked');
    expect(reason).toHaveTextContent('La usan 3 cotizaciones');
    const confirm = screen.getByTestId('drawer-family-remove-height-confirm');
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveAttribute('aria-describedby', reason.id);
    expect(onRemove).not.toHaveBeenCalled();
  });

  it('una respuesta tardía de otra altura no pisa el veredicto de la elegida', async () => {
    let releaseM: (v: { removable: boolean; reason?: string }) => void = () => {};
    const onCheck = vi.fn((id: string) =>
      id === 'kit-m'
        ? new Promise<{ removable: boolean; reason?: string }>((r) => { releaseM = r; })
        : Promise.resolve({ removable: true }),
    );
    const { user } = setup(onCheck);
    await user.click(screen.getByTestId('drawer-family-remove-height-option-M'));
    await user.click(screen.getByTestId('drawer-family-remove-height-option-E'));
    await waitFor(() => expect(screen.getByTestId('drawer-family-remove-height-confirm')).toBeEnabled());
    releaseM({ removable: false, reason: 'tardía' });
    await Promise.resolve();
    expect(screen.queryByTestId('drawer-family-remove-height-blocked')).toBeNull();
    expect(screen.getByTestId('drawer-family-remove-height-confirm')).toBeEnabled();
  });

  it('un 412 ofrece «Recargar», que limpia la elección', async () => {
    const { onReload, user } = setup(undefined, vi.fn().mockResolvedValue({ status: 'stale', message: 'La familia cambió mientras editabas.' }));
    await user.click(screen.getByTestId('drawer-family-remove-height-option-M'));
    await waitFor(() => expect(screen.getByTestId('drawer-family-remove-height-confirm')).toBeEnabled());
    await user.click(screen.getByTestId('drawer-family-remove-height-confirm'));
    expect(await screen.findByTestId('drawer-family-remove-height-stale')).toHaveTextContent('La familia cambió');
    await user.click(screen.getByTestId('drawer-family-remove-height-reload'));
    expect(onReload).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByTestId('drawer-family-remove-height-stale')).toBeNull());
    expect(screen.getByTestId('drawer-family-remove-height-confirm')).toBeDisabled();
  });

  it('un fallo de red se muestra y deja reintentar', async () => {
    const { user } = setup(undefined, vi.fn().mockRejectedValue(new Error('offline')));
    await user.click(screen.getByTestId('drawer-family-remove-height-option-M'));
    await waitFor(() => expect(screen.getByTestId('drawer-family-remove-height-confirm')).toBeEnabled());
    await user.click(screen.getByTestId('drawer-family-remove-height-confirm'));
    expect(await screen.findByTestId('drawer-family-remove-height-error')).toBeInTheDocument();
    expect(screen.getByTestId('drawer-family-remove-height-confirm')).toBeEnabled();
  });
});
