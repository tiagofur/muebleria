import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Agregado, Catalog, DrawerFamilyEdit, Hardware } from '@granete/domain';
import { GraneteApiError } from '@granete/storage';

import { createCatalogStore, type CatalogStoreDeps } from './catalogStore';
import { useUiStore } from './uiStore';
import { useWorkspaceStore } from './workspaceStore';

// #1633 «Editar familia»: con sesión, UNA transacción del servidor y el 412
// vuelve como «desactualizado» (sin tocar el catálogo local); «Recargar»
// trae sólo la familia; sin servidor, la misma edición local.

afterEach(() => {
  useUiStore.getState().disposeUi();
  useWorkspaceStore.setState({ session: null, activeOrg: null, workspaceSeq: 0 });
});

const kit = (id: string, code: string, costPerUnit: number): Hardware =>
  ({ id, code, name: code, unit: 'set', costPerUnit, active: true }) as Hardware;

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
  return {
    materials: [], edges: [], optionGroups: [], modules: [],
    hardware: [kit('kit-m', 'SYS-M', 300), kit('kit-e', 'SYS-E', 420)],
    agregados: [agregado],
  } as unknown as Catalog;
}

const edit: DrawerFamilyEdit = {
  agregadoId: 'agr',
  name: 'Legrabox',
  brand: 'Blum',
  line: '',
  heights: [
    { kitHardwareId: 'kit-e', label: 'E', khMinMm: 212, kitCostPerUnit: 450 },
    { kitHardwareId: 'kit-m', label: 'M', khMinMm: 108, backHeightMm: 90, kitCostPerUnit: 300 },
  ],
};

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

describe('#1633 editDrawerFamily — con sesión', () => {
  it('manda la edición en UNA petición y adopta lo persistido', async () => {
    const server = vi.fn().mockResolvedValue({ agregado_id: 'agr', agregado_version: 4, height_mm: 212, kits: [] });
    const { store, saved } = setup('auth', { updateHardwareKitSystem: server });

    await expect(store.getState().editDrawerFamily(edit)).resolves.toEqual({ status: 'saved' });

    expect(saved).toHaveLength(0);
    expect(server).toHaveBeenCalledWith('agr', {
      name: 'Legrabox',
      drawer_system: { brand: 'Blum' },
      heights: [
        { kit_hardware_id: 'kit-e', label: 'E', nominalDimensionMm: 212, cost_per_unit: 450 },
        { kit_hardware_id: 'kit-m', label: 'M', nominalDimensionMm: 108, backHeightMm: 90, cost_per_unit: 300 },
      ],
    });
    const catalog = store.getState().catalog!;
    const agr = catalog.agregados![0]!;
    expect(agr.name).toBe('Legrabox');
    expect(agr.variantSets![0]!.variants.map((v) => [v.label, v.nominalDimensionMm, v.backHeightMm])).toEqual([
      ['E', 212, undefined],
      ['M', 108, 90],
    ]);
    expect(agr.externalDims!.height).toBe(212);
    expect(catalog.hardware!.find((h) => h.id === 'kit-e')!.costPerUnit).toBe(450);
  });

  it('un 412 vuelve como desactualizado y no toca el catálogo local', async () => {
    const server = vi.fn().mockRejectedValue(new GraneteApiError(412, {
      code: 'VERSION_CONFLICT', message: 'cambió', fieldErrors: {}, requestId: '', retryable: false, details: {},
    }));
    const { store } = setup('auth', { updateHardwareKitSystem: server });
    const before = store.getState().catalog;

    await expect(store.getState().editDrawerFamily(edit)).resolves.toEqual({
      status: 'stale',
      message: 'La familia cambió mientras editabas.',
    });
    expect(store.getState().catalog).toBe(before);
  });

  it('otros errores se lanzan (la UI los muestra en el modal)', async () => {
    const server = vi.fn().mockRejectedValue(new Error('500'));
    const { store } = setup('auth', { updateHardwareKitSystem: server });
    await expect(store.getState().editDrawerFamily(edit)).rejects.toThrow('500');
  });

  it('«Recargar» reemplaza sólo la familia y sus juegos', async () => {
    const freshAgregado = { ...familyCatalog().agregados![0]!, name: 'Editada por otro' } as Agregado;
    const refresh = vi.fn().mockResolvedValue({ agregado: freshAgregado, kits: [kit('kit-e', 'SYS-E', 999)] });
    const { store } = setup('auth', { refreshHardwareKitSystem: refresh });

    await store.getState().refreshDrawerFamily('agr');

    const catalog = store.getState().catalog!;
    expect(refresh).toHaveBeenCalledWith('agr');
    expect(catalog.agregados![0]!.name).toBe('Editada por otro');
    expect(catalog.hardware!.map((h) => [h.id, h.costPerUnit])).toEqual([['kit-m', 300], ['kit-e', 999]]);
  });
});

describe('#1633 editDrawerFamily — sin servidor', () => {
  it('aplica la misma edición local', async () => {
    const server = vi.fn();
    const { store, saved } = setup('guest', { updateHardwareKitSystem: server });

    await expect(store.getState().editDrawerFamily(edit)).resolves.toEqual({ status: 'saved' });

    expect(server).not.toHaveBeenCalled();
    expect(saved).toHaveLength(1);
    expect(saved[0]!.agregados![0]!.variantSets![0]!.variants[0]!.nominalDimensionMm).toBe(212);
    expect(saved[0]!.hardware!.find((h) => h.id === 'kit-e')!.costPerUnit).toBe(450);
  });

  it('alturas que ya no son las de la familia → desactualizado', async () => {
    const { store } = setup('guest');
    await expect(store.getState().editDrawerFamily({ ...edit, heights: edit.heights.slice(0, 1) })).resolves.toMatchObject({ status: 'stale' });
  });
});
