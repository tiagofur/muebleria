import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Agregado, Catalog, Hardware, OptionGroup } from '@granete/domain';
import { GraneteApiError } from '@granete/storage';

import { createCatalogStore, type CatalogStoreDeps } from './catalogStore';
import { useUiStore } from './uiStore';
import { useWorkspaceStore } from './workspaceStore';

// #1633 «Quitar altura»: con sesión, UNA baja del servidor (juego, partes y
// selector salen del catálogo local; el insert se conserva); «en uso» vuelve
// como bloqueada y el 412 como desactualizada sin tocar nada; sin servidor,
// la misma baja local.

afterEach(() => {
  useUiStore.getState().disposeUi();
  useWorkspaceStore.setState({ session: null, activeOrg: null, workspaceSeq: 0 });
});

const hw = (id: string, code: string, extra: Partial<Hardware> = {}): Hardware =>
  ({ id, code, name: code, unit: 'set', costPerUnit: 1, active: true, ...extra }) as Hardware;

function familyCatalog(): Catalog {
  const agregado = {
    id: 'agr', code: 'SYS-CAJON', name: 'Cajón Sistema', active: true,
    externalDims: { width: 570, height: 209, depth: 530 },
    drawerSystem: {},
    variantSets: [{ id: 'vs', dimension: 'height', variants: [
      { nominalDimensionMm: 108, hardwareId: 'kit-m', commercialKitHardwareId: 'kit-m', label: 'M' },
      { nominalDimensionMm: 209, hardwareId: 'kit-e', commercialKitHardwareId: 'kit-e', label: 'E' },
    ] }],
  } as unknown as Agregado;
  const selector = { id: 'sel-m', code: 'SYS-M_INSERTOS', name: 'Insertos M', kind: 'hardware', kitHardwareId: 'kit-m', optionIds: ['ins'] } as unknown as OptionGroup;
  return {
    materials: [], edges: [], modules: [],
    optionGroups: [selector],
    hardware: [hw('kit-m', 'SYS-M'), hw('kit-e', 'SYS-E'), hw('fij-m', 'SYS-M-FIJ', { unit: 'piece', kitHardwareId: 'kit-m' }), hw('ins', 'SYS-GAL', { unit: 'piece' })],
    agregados: [agregado],
  } as unknown as Catalog;
}

const api = (status: number, code: string, message = 'x') =>
  new GraneteApiError(status, { code, message, fieldErrors: {}, requestId: '', retryable: false, details: {} } as never);

function setup(session: 'auth' | 'guest', overrides: Partial<CatalogStoreDeps> = {}) {
  const saved: Catalog[] = [];
  useUiStore.setState({ toast: () => {} });
  useWorkspaceStore.setState({ session, activeOrg: null, workspaceSeq: 0 });
  const deps: CatalogStoreDeps = {
    newId: () => 'id',
    saveCatalog: async (c) => { saved.push(c); },
    getAuthToken: () => null,
    getSession: () => session,
    getDraftProjectsCount: () => 0,
    fetchImpl: vi.fn() as unknown as typeof fetch,
    baseUrl: 'http://test/api',
    ...overrides,
  };
  const store = createCatalogStore({ deps });
  store.getState().setCatalog(familyCatalog());
  return { store, saved };
}

describe('#1633 removeDrawerFamilyHeight — con sesión', () => {
  it('quita la altura en el servidor y la saca del catálogo local con su juego, partes y selector', async () => {
    const server = vi.fn().mockResolvedValue({ agregado_id: 'agr', agregado_version: 5, height_mm: 108, deleted_ids: ['kit-e', 'x'] });
    const { store, saved } = setup('auth', { removeHardwareKitSystemHeight: server });

    await expect(store.getState().removeDrawerFamilyHeight('agr', 'kit-e')).resolves.toEqual({ status: 'removed' });

    expect(server).toHaveBeenCalledWith('agr', 'kit-e');
    expect(saved).toHaveLength(0);
    const c = store.getState().catalog!;
    expect(c.agregados![0]!.variantSets![0]!.variants.map((v) => v.label)).toEqual(['M']);
    expect(c.agregados![0]!.externalDims!.height).toBe(108);
    expect(c.hardware!.map((h) => h.id)).toEqual(['kit-m', 'fij-m', 'ins']);
  });

  it('quitar M borra su juego, su parte y su selector pero conserva el inserto', async () => {
    const server = vi.fn().mockResolvedValue({ agregado_id: 'agr', agregado_version: 5, height_mm: 209, deleted_ids: [] });
    const { store } = setup('auth', { removeHardwareKitSystemHeight: server });
    await store.getState().removeDrawerFamilyHeight('agr', 'kit-m');
    const c = store.getState().catalog!;
    expect(c.hardware!.map((h) => h.id)).toEqual(['kit-e', 'ins']);
    expect(c.optionGroups).toHaveLength(0);
  });

  it('«en uso» vuelve como bloqueada con la razón y no toca el catálogo', async () => {
    const server = vi.fn().mockRejectedValue(api(409, 'HARDWARE_KIT_SYSTEM_HEIGHT_IN_USE', 'La usan 3 cotizaciones'));
    const { store } = setup('auth', { removeHardwareKitSystemHeight: server });
    const before = store.getState().catalog;
    await expect(store.getState().removeDrawerFamilyHeight('agr', 'kit-e')).resolves.toEqual({ status: 'blocked', message: 'La usan 3 cotizaciones' });
    expect(store.getState().catalog).toBe(before);
  });

  it('un 412 vuelve como desactualizada', async () => {
    const server = vi.fn().mockRejectedValue(api(412, 'VERSION_CONFLICT'));
    const { store } = setup('auth', { removeHardwareKitSystemHeight: server });
    const r = await store.getState().removeDrawerFamilyHeight('agr', 'kit-e');
    expect(r.status).toBe('stale');
  });

  it('la última altura se rechaza sin llamar de nuevo al servidor', async () => {
    const server = vi.fn().mockResolvedValue({ agregado_id: 'agr', agregado_version: 5, height_mm: 108, deleted_ids: [] });
    const { store } = setup('auth', { removeHardwareKitSystemHeight: server });
    await store.getState().removeDrawerFamilyHeight('agr', 'kit-e');
    const r = await store.getState().removeDrawerFamilyHeight('agr', 'kit-m');
    expect(r.status).toBe('blocked');
    expect(server).toHaveBeenCalledTimes(1);
  });

  it('un fallo de red se lanza (la UI muestra el error y deja reintentar)', async () => {
    const server = vi.fn().mockRejectedValue(new Error('offline'));
    const { store } = setup('auth', { removeHardwareKitSystemHeight: server });
    await expect(store.getState().removeDrawerFamilyHeight('agr', 'kit-e')).rejects.toThrow('offline');
  });

  it('la comprobación llama al servidor; la única altura se explica sin llamar', async () => {
    const check = vi.fn().mockResolvedValue({ removable: false, reason: 'La usan 2 cotizaciones' });
    const { store } = setup('auth', { checkHardwareKitSystemHeightRemoval: check });
    await expect(store.getState().checkDrawerFamilyHeightRemoval('agr', 'kit-e')).resolves.toEqual({ removable: false, reason: 'La usan 2 cotizaciones' });
    expect(check).toHaveBeenCalledWith('agr', 'kit-e');
  });
});

describe('#1633 removeDrawerFamilyHeight — sin servidor', () => {
  it('hace la misma baja local y guarda el catálogo', async () => {
    const { store, saved } = setup('guest');
    await expect(store.getState().removeDrawerFamilyHeight('agr', 'kit-e')).resolves.toEqual({ status: 'removed' });
    expect(saved).toHaveLength(1);
    expect(saved[0]!.hardware!.map((h) => h.id)).toEqual(['kit-m', 'fij-m', 'ins']);
  });
});
