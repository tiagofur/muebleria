import { describe, it, expect, beforeEach, vi } from 'vitest';
import { LocalStorageWorkspaceRepository } from './localStorageWorkspaceRepository';

/** Minimal Storage-compatible fake backed by a plain map. */
function createStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    key: (index: number) => [...store.keys()][index] ?? null,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
  } as Storage;
}

describe('LocalStorageWorkspaceRepository — picking (Fase 3)', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createStorage());
  });

  it('starts with no picking states', async () => {
    const repo = new LocalStorageWorkspaceRepository();
    expect(await repo.listPickingStates()).toEqual([]);
  });

  const seeded = async (stock: Record<string, number>): Promise<LocalStorageWorkspaceRepository> => {
    const repo = new LocalStorageWorkspaceRepository();
    for (const [materialId, quantity] of Object.entries(stock)) {
      await repo.recordStockMovement({ kind: 'herrajes', materialId, type: 'entrada', quantity });
    }
    return repo;
  };
  const balances = async (repo: LocalStorageWorkspaceRepository): Promise<Record<string, number>> =>
    Object.fromEntries((await repo.getStock()).map((r) => [r.materialId, r.quantity]));
  const list = { projectId: 'p1', material: 'herrajes' } as const;

  it('a dispatch debits the list, reports untracked lines and survives a reload', async () => {
    const repo = await seeded({ a: 10, b: 0.3 });
    const out = await repo.dispatchPicking({
      ...list,
      lines: [
        { materialId: 'a', quantity: 4 },
        { materialId: 'b', quantity: 0.1 },
        { materialId: 'b', quantity: 0.2 },
        { materialId: 'x', quantity: 1 },
      ],
    });
    expect(out.untrackedMaterialIds).toEqual(['x']);
    const reloaded = new LocalStorageWorkspaceRepository();
    expect(await balances(reloaded)).toEqual({ a: 6, b: 0 });
    expect(await reloaded.listPickingStates()).toEqual([
      { ...list, status: 'despachado', markedAt: expect.any(String) },
    ]);
    await expect(reloaded.dispatchPicking({ ...list, lines: [] })).rejects.toThrow(/ya está despachada/);
  });

  it('one short line leaves stock, ledger and list untouched', async () => {
    const repo = await seeded({ a: 10, b: 1 });
    const ledger = await repo.listStockMovements();
    await expect(
      repo.dispatchPicking({ ...list, lines: [{ materialId: 'a', quantity: 4 }, { materialId: 'b', quantity: 2 }] }),
    ).rejects.toThrow(/stock insuficiente/);
    expect(await balances(repo)).toEqual({ a: 10, b: 1 });
    expect(await repo.listStockMovements()).toEqual(ledger);
    expect(await repo.listPickingStates()).toEqual([]);
  });

  it('a revert credits each movement once and clears the stamp', async () => {
    const repo = await seeded({ a: 10 });
    await expect(repo.revertPicking(list)).rejects.toThrow(/no está despachada/);
    await repo.dispatchPicking({ ...list, lines: [{ materialId: 'a', quantity: 4 }] });
    const [dispatched] = await repo.listStockMovements({ projectId: 'p1' });
    await repo.revertPicking(list);
    expect((await repo.listStockMovements({ projectId: 'p1' }))[0]).toMatchObject({ delta: 4, revertsId: dispatched?.id });
    expect(await balances(repo)).toEqual({ a: 10 });
    expect(await repo.listPickingStates()).toEqual([{ ...list, status: 'pendiente' }]);
    await expect(repo.revertPicking(list)).rejects.toThrow(/no está despachada/);
  });
});
