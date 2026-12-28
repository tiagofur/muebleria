import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Catalog } from '@granete/domain';

import { createCatalogStore } from './catalogStore';
import { useUiStore } from './uiStore';
import { useWorkspaceStore } from './workspaceStore';

afterEach(() => {
  useUiStore.getState().disposeUi();
  useWorkspaceStore.setState({ session: null, activeOrg: null, workspaceSeq: 0 });
});

describe('#1435 offerAgregadoKitModels', () => {
  it('lo guardado y lo que muestra la pantalla usan los mismos ids', async () => {
    useUiStore.setState({ toast: () => {} });
    useWorkspaceStore.setState({ session: 'guest', activeOrg: null, workspaceSeq: 0 });
    let n = 0;
    const saveCatalog = vi.fn(async (_catalog: Catalog) => {});
    const store = createCatalogStore({
      deps: {
        newId: () => `id-${++n}`,
        saveCatalog,
        getAuthToken: () => null,
        getSession: () => 'guest',
        getDraftProjectsCount: () => 0,
        fetchImpl: vi.fn() as unknown as typeof fetch,
        baseUrl: 'http://test/api',
      },
    });
    store.getState().setCatalog({
      materials: [], edges: [], optionGroups: [], modules: [],
      hardware: [
        { id: 'kit-a', code: 'A', name: 'A', unit: 'set', costPerUnit: 1, active: true },
        { id: 'kit-b', code: 'B', name: 'B', unit: 'set', costPerUnit: 1, active: true },
      ],
      agregados: [{ id: 'agr', code: 'CAJ', name: 'Cajón', commercialKitHardwareId: 'kit-a' }],
      structures: [{ id: 'st', code: 'ST', name: 'ST', agregados: [{ agregadoId: 'agr', quantity: 1 }] }],
    } as unknown as Catalog);

    await store.getState().offerAgregadoKitModels({ agregadoId: 'agr', kitIds: ['kit-b'], chargeKit: true });

    const saved = saveCatalog.mock.calls[0]![0];
    expect(saved.agregados).toHaveLength(2);
    expect(saved.agregados).toEqual(store.getState().catalog!.agregados);
    expect(saved.optionGroups).toEqual(store.getState().catalog!.optionGroups);
  });

  it('un pedido inválido no llega al guardado', async () => {
    const saveCatalog = vi.fn(async () => {});
    const store = createCatalogStore({
      deps: {
        newId: () => 'x', saveCatalog, getAuthToken: () => null, getSession: () => 'guest',
        getDraftProjectsCount: () => 0, fetchImpl: vi.fn() as unknown as typeof fetch, baseUrl: 'http://test/api',
      },
    });
    store.getState().setCatalog({
      materials: [], edges: [], optionGroups: [], modules: [], hardware: [], agregados: [],
    } as unknown as Catalog);
    await expect(
      store.getState().offerAgregadoKitModels({ agregadoId: 'no', kitIds: [], chargeKit: true }),
    ).rejects.toThrow('ya no existe');
    expect(saveCatalog).not.toHaveBeenCalled();
  });
});
