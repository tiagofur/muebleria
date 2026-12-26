import type { PickingCommandResult, WorkspaceRepository } from '@granete/storage';
import { describe, expect, it, vi } from 'vitest';

import { createPurchasingStore } from './purchasingStore';
import { getUiStoreState } from './uiStore';

// #680: one repository call per click; the store never sequences the stock,
// the list and the reservations itself.

const list = { projectId: 'p1', material: 'herrajes' } as const;
const lines = [{ materialId: 'a', quantity: 4 }, { materialId: 'x', quantity: 1 }];

function setup(overrides: Partial<WorkspaceRepository>) {
  const repo = {
    recordStockMovement: vi.fn(),
    listPickingStates: vi.fn(async () => []),
    getStock: vi.fn(async () => []),
    listStockMovements: vi.fn(async () => []),
    ...overrides,
  } as unknown as WorkspaceRepository;
  let current = repo;
  const store = createPurchasingStore({ deps: { getRepository: () => current } });
  return { repo, store, switchTo: (next: WorkspaceRepository) => { current = next; } };
}

const dispatched: PickingCommandResult = {
  picking: { ...list, status: 'despachado', markedAt: '2026-12-25T10:00:00Z' },
  untrackedMaterialIds: ['x'],
};

describe('purchasingStore.togglePick (#680)', () => {
  it('dispatches the whole list in one call and reports what had stock', async () => {
    const dispatchPicking = vi.fn(async () => dispatched);
    const { repo, store } = setup({ dispatchPicking });
    const onDespachado = vi.fn();
    await store.getState().togglePick({ ...list, status: 'despachado' }, () => lines, { onDespachado });
    expect(dispatchPicking).toHaveBeenCalledExactlyOnceWith({ ...list, lines });
    expect(repo.recordStockMovement).not.toHaveBeenCalled();
    expect(onDespachado).toHaveBeenCalledExactlyOnceWith('p1', [lines[0]], dispatched);
    expect(store.getState().pickingStates).toEqual([dispatched.picking]);
    expect(repo.getStock).toHaveBeenCalled();
  });

  it('reverts in one call, without reading the ledger to rebuild it', async () => {
    const revertPicking = vi.fn(async () => ({ picking: { ...list, status: 'pendiente' as const }, untrackedMaterialIds: [] }));
    const { repo, store } = setup({ revertPicking });
    await store.getState().togglePick({ ...list, status: 'pendiente' }, () => lines);
    expect(revertPicking).toHaveBeenCalledExactlyOnceWith(list);
    expect(repo.recordStockMovement).not.toHaveBeenCalled();
    expect(store.getState().pickingStates?.[0]?.status).toBe('pendiente');
  });

  it('a refusal shows the reason and re-hydrates the screen even if the reload fails', async () => {
    const { store } = setup({
      dispatchPicking: vi.fn(async () => { throw new Error('stock insuficiente: faltan 2'); }),
      listPickingStates: vi.fn(async () => { throw new Error('sin red'); }),
    });
    const pending = [{ ...list, status: 'pendiente' as const }];
    store.setState({ pickingStates: pending });
    const toast = vi.spyOn(getUiStoreState(), 'toast');
    const onDespachado = vi.fn();
    await store.getState().togglePick({ ...list, status: 'despachado' }, () => lines, { onDespachado });
    expect(onDespachado).not.toHaveBeenCalled();
    expect(store.getState().pickingStates).toEqual(pending);
    expect(store.getState().pickingStates).not.toBe(pending);
    expect(toast).toHaveBeenCalledWith({ type: 'error', message: 'stock insuficiente: faltan 2' });
    toast.mockRestore();
  });

  it('a fast second click is ignored and a late answer does not cross sessions', async () => {
    let answer: (r: PickingCommandResult) => void = () => {};
    const dispatchPicking = vi.fn(() => new Promise<PickingCommandResult>((resolve) => { answer = resolve; }));
    const { store, switchTo } = setup({ dispatchPicking });
    const first = store.getState().togglePick({ ...list, status: 'despachado' }, () => lines);
    await store.getState().togglePick({ ...list, status: 'despachado' }, () => lines);
    expect(dispatchPicking).toHaveBeenCalledTimes(1);
    switchTo({} as WorkspaceRepository);
    answer(dispatched);
    await first;
    expect(store.getState().pickingStates).toBeNull();
  });

  it('a canonical obra sends its release, never lines, and hands the refusal back (#1895)', async () => {
    const dispatchPicking = vi.fn(async () => { throw new Error('la planificación no corresponde'); });
    const { store } = setup({ dispatchPicking });
    const toast = vi.spyOn(getUiStoreState(), 'toast');
    const linesFor = vi.fn(() => lines);
    const onRefused = vi.fn();
    await store.getState().togglePick({ ...list, status: 'despachado', productionReleaseId: 'P1' }, linesFor, { onRefused });
    expect(dispatchPicking).toHaveBeenCalledExactlyOnceWith({ ...list, productionReleaseId: 'P1' });
    expect(linesFor).not.toHaveBeenCalled();
    expect(onRefused).toHaveBeenCalledExactlyOnceWith('la planificación no corresponde');
    expect(toast).not.toHaveBeenCalled();
    toast.mockRestore();
  });

  it('a failed read is unknown, not "nothing left"', async () => {
    const { store } = setup({ listPickingStates: vi.fn(async () => { throw new Error('sin red'); }) });
    await store.getState().loadAll();
    expect(store.getState()).toMatchObject({ pickingStates: null, pickingUnavailable: true });
  });
});
