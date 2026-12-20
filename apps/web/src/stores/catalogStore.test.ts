import { afterEach, describe, expect, it, vi } from 'vitest';

import { CatalogEntityDeletedError, createSeedWorkspace, GraneteApiError } from '@granete/storage';
import type { ApiError } from '@granete/storage';
import type { Agregado, Catalog } from '@granete/domain';

import { createCatalogStore, type CatalogStoreDeps } from './catalogStore';
import { useUiStore } from './uiStore';
import { useWorkspaceStore } from './workspaceStore';

afterEach(() => {
  useUiStore.getState().disposeUi();
  // F118 S2 tests: restore the no-session default.
  useWorkspaceStore.setState({ session: null, activeOrg: null, workspaceSeq: 0 });
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeDeps(overrides: Partial<CatalogStoreDeps> = {}): {
  deps: CatalogStoreDeps;
  saved: Catalog[];
  toasts: Array<{ type: string; message: string }>;
} {
  const saved: Catalog[] = [];
  const toasts: Array<{ type: string; message: string }> = [];
  // F064: catalogStore reads toast from uiStore. Replace the action with a
  // capture mock for the duration of this test run. Restored by afterEach
  // calling disposeUi() (which resets state) — we restore manually here too.
  useUiStore.setState({
    toast: (input) => {
      toasts.push(input);
    },
  });
  // F118 S2: the patch error-toast guard silences saves that raced a logout
  // (session === null). Simulate an active session for these tests.
  useWorkspaceStore.setState({ session: 'guest', activeOrg: null, workspaceSeq: 0 });
  const deps: CatalogStoreDeps = {
    newId: () => `id-${Math.random().toString(36).slice(2, 8)}`,
    saveCatalog: async (c) => {
      saved.push(c);
    },
    getAuthToken: () => null,
    getSession: () => 'guest',
    getDraftProjectsCount: () => 0,
    fetchImpl: vi.fn() as unknown as typeof fetch,
    baseUrl: 'http://test/api',
    ...overrides,
  };
  return { deps, saved, toasts };
}

function seedCatalog(): Catalog {
  return createSeedWorkspace().catalog;
}

const materialDraft = {
  code: 'MAT-NEW',
  name: 'New Material',
      manufacturer: 'Arauco',
      categoryId: '',
  widthMm: 2440,
  lengthMm: 1220,
  thicknessMm: 18,
  grainDefault: false,
  boardPrice: 100,
  wastePercent: 10,
  // costPerM2 is required by MaterialDraft type even though the store
  // recomputes it from boardPrice + wastePercent.
  costPerM2: 0,
  defaultEdgeBandId: '',
  imageUrl: '',
  previewColor: '',
  previewTextureUrl: '',
      previewTextureTileWidthMm: 0,
      previewTextureTileLengthMm: 0,
  notes: '',
} as const;

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

describe('catalogStore — setCatalog', () => {
  it('replaces the catalog', () => {
    const { deps } = makeDeps();
    const store = createCatalogStore({ deps });
    expect(store.getState().catalog).toBeNull();
    const cat = seedCatalog();
    store.getState().setCatalog(cat);
    expect(store.getState().catalog).toBe(cat);
  });
});

// ---------------------------------------------------------------------------
// Materials
// ---------------------------------------------------------------------------

describe('catalogStore — materials', () => {
  async function flush(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
  }

  it('createMaterial appends + persists + toasts success', async () => {
    const { deps, saved, toasts } = makeDeps();
    const store = createCatalogStore({ deps });
    store.getState().setCatalog(seedCatalog());
    const before = store.getState().catalog!.materials.length;

    store.getState().createMaterial(materialDraft);
    await flush();

    expect(store.getState().catalog!.materials).toHaveLength(before + 1);
    const added = store.getState().catalog!.materials[before]!;
    expect(added.code).toBe('MAT-NEW');
    expect(added.active).toBe(true);
    // costPerM2 derived from formula (issue #14)
    expect(added.costPerM2).toBeGreaterThan(0);
    expect(saved).toHaveLength(1);
    expect(toasts[0]).toMatchObject({ type: 'success' });
    expect(toasts[0]!.message).toContain('MAT-NEW');
  });

  it('updateMaterial persists texture tile X/Y mm into catalog + save payload', async () => {
    const { deps, saved } = makeDeps();
    const store = createCatalogStore({ deps });
    const cat = seedCatalog();
    store.getState().setCatalog(cat);
    const first = cat.materials[0]!;

    store.getState().updateMaterial(first.id, {
      ...materialDraft,
      code: first.code,
      name: first.name,
      manufacturer: 'Arauco',
      categoryId: '',
      widthMm: first.widthMm,
      lengthMm: first.lengthMm,
      thicknessMm: first.thicknessMm,
      grainDefault: true,
      boardPrice: first.boardPrice ?? 100,
      wastePercent: first.wastePercent ?? 0,
      defaultEdgeBandId: first.defaultEdgeBandId ?? '',
      imageUrl: '/api/media/wood.webp',
      previewColor: '#C4A574',
      previewTextureUrl: '/api/media/wood.webp',
      previewTextureTileWidthMm: 400,
      previewTextureTileLengthMm: 600,
      notes: '',
    });
    await flush();

    const updated = store
      .getState()
      .catalog!.materials.find((m) => m.id === first.id)!;
    expect(updated.previewTextureTileWidthMm).toBe(400);
    expect(updated.previewTextureTileLengthMm).toBe(600);
    expect(updated.previewTextureUrl).toBe('/api/media/wood.webp');

    // Last saveCatalog call includes the tile sizes on the material.
    const last = saved[saved.length - 1]!;
    const savedMat = last.materials.find((m) => m.id === first.id)!;
    expect(savedMat.previewTextureTileWidthMm).toBe(400);
    expect(savedMat.previewTextureTileLengthMm).toBe(600);
  });

  it('createMaterial is a no-op when catalog is null', () => {
    const { deps, saved, toasts } = makeDeps();
    const store = createCatalogStore({ deps });
    store.getState().createMaterial(materialDraft);
    expect(saved).toHaveLength(0);
    expect(toasts).toHaveLength(0);
  });

  it('updateMaterial #138: emits info toast when price changed AND drafts > 0', async () => {
    const { deps, toasts } = makeDeps({
      getDraftProjectsCount: () => 3,
    });
    const store = createCatalogStore({ deps });
    const cat = seedCatalog();
    store.getState().setCatalog(cat);
    const first = cat.materials[0]!;

    store.getState().updateMaterial(first.id, {
      ...materialDraft,
      code: first.code,
      name: first.name,
      manufacturer: 'Arauco',
      categoryId: '',
      widthMm: first.widthMm,
      lengthMm: first.lengthMm,
      thicknessMm: first.thicknessMm,
      grainDefault: first.grainDefault ?? false,
      boardPrice: (first.boardPrice ?? 0) + 1000, // big price change
      wastePercent: first.wastePercent ?? 0,
      defaultEdgeBandId: first.defaultEdgeBandId ?? '',
      imageUrl: '',
      previewColor: '',
      previewTextureUrl: '',
      previewTextureTileWidthMm: 0,
      previewTextureTileLengthMm: 0,
      notes: '',
    });
    await flush();

    const infoToast = toasts.find((t) => t.type === 'info');
    expect(infoToast).toBeDefined();
    expect(infoToast!.message).toContain('3 cotizaciones');
  });

  it('updateMaterial #138: NO info toast when no drafts', async () => {
    const { deps, toasts } = makeDeps({
      getDraftProjectsCount: () => 0,
    });
    const store = createCatalogStore({ deps });
    const cat = seedCatalog();
    store.getState().setCatalog(cat);
    const first = cat.materials[0]!;

    store.getState().updateMaterial(first.id, {
      ...materialDraft,
      code: first.code,
      name: first.name,
      manufacturer: 'Arauco',
      categoryId: '',
      widthMm: first.widthMm,
      lengthMm: first.lengthMm,
      thicknessMm: first.thicknessMm,
      grainDefault: first.grainDefault ?? false,
      boardPrice: (first.boardPrice ?? 0) + 1000,
      wastePercent: first.wastePercent ?? 0,
      defaultEdgeBandId: '',
      imageUrl: '',
      previewColor: '',
      previewTextureUrl: '',
      previewTextureTileWidthMm: 0,
      previewTextureTileLengthMm: 0,
      notes: '',
    });
    await flush();

    expect(toasts.find((t) => t.type === 'info')).toBeUndefined();
  });

  it('setMaterialActive toggles + toasts info with arrow', async () => {
    const { deps, toasts } = makeDeps();
    const store = createCatalogStore({ deps });
    const cat = seedCatalog();
    store.getState().setCatalog(cat);
    const first = cat.materials[0]!;

    store.getState().setMaterialActive(first.id, false);
    await flush();

    const updated = store.getState().catalog!.materials.find((m) => m.id === first.id)!;
    expect(updated.active).toBe(false);
    // F116 C7: the info toast fires only after the save resolves.
    expect(toasts[0]).toMatchObject({ type: 'info' });
    expect(toasts[0]!.message).toContain('↓');
  });

  it('saveCatalog failure emits error toast and NO success toast', async () => {
    const { deps, toasts } = makeDeps({
      saveCatalog: async () => {
        throw new Error('disk full');
      },
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const store = createCatalogStore({ deps });
      store.getState().setCatalog(seedCatalog());
      // K1 #1032: the rejection surfaces to the caller — accept it here.
      store.getState().createMaterial(materialDraft).catch(() => {});
      await flush();
      expect(toasts.find((t) => t.type === 'error')).toBeDefined();
      expect(toasts.find((t) => t.type === 'success')).toBeUndefined();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('business 4xx surfaces the server message instead of a connection error (#1215)', async () => {
    const { deps, toasts } = makeDeps({
      saveCatalog: async () => {
        throw new GraneteApiError(409, {
          code: 'CONFLICT',
          message:
            'herraje en uso: 1 línea(s) de muebles plantilla; quitá esas referencias antes de desactivarlo',
          fieldErrors: {},
          requestId: 'req-guard-test',
          retryable: false,
          details: {},
        });
      },
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const store = createCatalogStore({ deps });
      const cat = seedCatalog();
      store.getState().setCatalog(cat);
      const hw = cat.hardware[0]!;
      store.getState().setHardwareActive(hw.id, false).catch(() => {});
      await flush();
      const errorToast = toasts.find((t) => t.type === 'error');
      expect(errorToast?.message).toContain('herraje en uso');
      expect(errorToast?.message).not.toContain('Error de conexión');
    } finally {
      errorSpy.mockRestore();
    }
  });
});

// ---------------------------------------------------------------------------
// Edges — createEdge returns id
// ---------------------------------------------------------------------------

describe('catalogStore — edges', () => {
  it('createEdge returns the new id once the save settles (K1 #1032)', async () => {
    const { deps } = makeDeps({ newId: () => 'edge-1' });
    const store = createCatalogStore({ deps });
    store.getState().setCatalog(seedCatalog());
    const id = await store.getState().createEdge({
      code: 'EDG-1',
      name: 'Canto 1',
      thicknessMm: 1,
      costPerMl: 5,
      previewColor: '',
      notes: '',
    }).catch(() => {});
    expect(id).toBe('edge-1');
    expect(store.getState().catalog!.edges.some((e) => e.id === 'edge-1')).toBe(true);
  });

  it('setEdgeActive toggles active', () => {
    const { deps } = makeDeps();
    const store = createCatalogStore({ deps });
    const cat = seedCatalog();
    store.getState().setCatalog(cat);
    const first = cat.edges[0]!;
    store.getState().setEdgeActive(first.id, false);
    expect(
      store.getState().catalog!.edges.find((e) => e.id === first.id)!.active,
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Hardware + option groups + components
// ---------------------------------------------------------------------------

describe('catalogStore — hardware / optionGroups / components', () => {
  it('createHardware appends', () => {
    const { deps } = makeDeps();
    const store = createCatalogStore({ deps });
    store.getState().setCatalog(seedCatalog());
    store.getState().createHardware({
      code: 'HW-1',
      name: 'Bisagra',
      unit: 'piece',
      costPerUnit: 5,
      packageSize: '',
      imageUrl: '',
      notes: '',
      previewShape: '',
      previewColor: '',
      previewSizeMm: '',
      previewDiameterMm: '',
      previewProjectionMm: '',
      dimensionWidthMm: '',
      dimensionHeightMm: '',
      dimensionDepthMm: '',
      previewRoughness: '',
      previewMetalness: '',
      previewClearcoat: '',
      partFinishes: { body: '', base: '', grip: '' },
      machining: null,
      visualAsset: null,
    });
    expect(
      store.getState().catalog!.hardware.some((h) => h.code === 'HW-1'),
    ).toBe(true);
  });

  it('createHardware preserva el perfil de maquinado del draft (F127)', () => {
    const { deps } = makeDeps();
    const store = createCatalogStore({ deps });
    store.getState().setCatalog(seedCatalog());
    store.getState().createHardware({
      code: 'HW-MIN',
      name: 'Minifix demo',
      unit: 'set',
      costPerUnit: 4.5,
      packageSize: '',
      imageUrl: '',
      notes: '',
      previewShape: '',
      previewColor: '',
      previewSizeMm: '',
      previewDiameterMm: '',
      previewProjectionMm: '',
      dimensionWidthMm: '',
      dimensionHeightMm: '',
      dimensionDepthMm: '',
      previewRoughness: '',
      previewMetalness: '',
      previewClearcoat: '',
      partFinishes: { body: '', base: '', grip: '' },
      machining: {
        parts: [
          {
            id: 'cam',
            role: 'cam',
            operations: [
              {
                id: 'cam-15',
                kind: 'blind_hole',
                diameterMm: 15,
                depthMm: 13,
                xMm: 0,
                yMm: 0,
                face: 'anchor',
              },
            ],
          },
        ],
      },
      visualAsset: null,
    });
    const created = store
      .getState()
      .catalog!.hardware.find((h) => h.code === 'HW-MIN');
    expect(created?.machining).toEqual({
      parts: [
        {
          id: 'cam',
          role: 'cam',
          operations: [
            {
              id: 'cam-15',
              kind: 'blind_hole',
              diameterMm: 15,
              depthMm: 13,
              xMm: 0,
              yMm: 0,
              face: 'anchor',
            },
          ],
        },
      ],
    });
  });

  it('createHardware y updateHardware gestionan visualAsset (#667 M2)', async () => {
    const { deps } = makeDeps();
    const store = createCatalogStore({ deps });
    store.getState().setCatalog(seedCatalog());

    const binding = {
      assetId: '11111111-1111-4111-8111-111111111111',
      assetRevisionId: '22222222-2222-4222-8222-222222222222',
      representation: 'skp' as const,
      sha256: 'sha256-abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
      validationState: 'pending' as const,
    };

    await store.getState().createHardware({
      code: 'HW-3D',
      name: 'Manija 3D',
      unit: 'piece',
      costPerUnit: 12,
      packageSize: '',
      imageUrl: '',
      notes: '',
      previewShape: 'bar-pull',
      previewColor: '#ffffff',
      previewSizeMm: '128',
      previewDiameterMm: '10',
      previewProjectionMm: '25',
      dimensionWidthMm: '',
      dimensionHeightMm: '',
      dimensionDepthMm: '',
      previewRoughness: '0.4',
      previewMetalness: '0.8',
      previewClearcoat: '0',
      partFinishes: { body: '', base: '', grip: '' },
      machining: null,
      visualAsset: binding,
    });

    const created = store
      .getState()
      .catalog!.hardware.find((h) => h.code === 'HW-3D');
    expect(created).toBeDefined();
    expect(created?.visualAsset).toEqual(binding);

    // Editing only non-visual fields keeps visualAsset intact
    await store.getState().updateHardware(created!.id, {
      code: 'HW-3D-EDITED',
      name: 'Manija 3D Editada',
      unit: 'piece',
      costPerUnit: 15,
      packageSize: '',
      imageUrl: '',
      notes: 'Notas actualizadas',
      previewShape: 'bar-pull',
      previewColor: '#ffffff',
      previewSizeMm: '128',
      previewDiameterMm: '10',
      previewProjectionMm: '25',
      dimensionWidthMm: '',
      dimensionHeightMm: '',
      dimensionDepthMm: '',
      previewRoughness: '0.4',
      previewMetalness: '0.8',
      previewClearcoat: '0',
      partFinishes: { body: '', base: '', grip: '' },
      machining: null,
      visualAsset: created!.visualAsset ?? null,
    });

    const updated = store
      .getState()
      .catalog!.hardware.find((h) => h.id === created!.id);
    expect(updated?.name).toBe('Manija 3D Editada');
    expect(updated?.visualAsset).toEqual(binding);

    // Unbinding explicitly removes visualAsset
    await store.getState().updateHardware(created!.id, {
      code: 'HW-3D-EDITED',
      name: 'Manija 3D Sin Modelo',
      unit: 'piece',
      costPerUnit: 15,
      packageSize: '',
      imageUrl: '',
      notes: '',
      previewShape: 'bar-pull',
      previewColor: '#ffffff',
      previewSizeMm: '128',
      previewDiameterMm: '10',
      previewProjectionMm: '25',
      dimensionWidthMm: '',
      dimensionHeightMm: '',
      dimensionDepthMm: '',
      previewRoughness: '0.4',
      previewMetalness: '0.8',
      previewClearcoat: '0',
      partFinishes: { body: '', base: '', grip: '' },
      machining: null,
      visualAsset: null,
    });

    const unbound = store
      .getState()
      .catalog!.hardware.find((h) => h.id === created!.id);
    expect(unbound?.visualAsset).toBeUndefined();
  });

  it('createHardware y updateHardware llevan la tabla de bisagras por altura (#1579)', async () => {
    const { deps } = makeDeps();
    const store = createCatalogStore({ deps });
    store.getState().setCatalog(seedCatalog());

    const hingeDraft = {
      code: 'BIS-TABLA',
      name: 'Bisagra con tabla',
      unit: 'piece' as const,
      costPerUnit: 68,
      packageSize: '',
      imageUrl: '',
      notes: '',
      previewShape: 'hinge',
      previewColor: '',
      previewSizeMm: '',
      previewDiameterMm: '',
      previewProjectionMm: '',
      dimensionWidthMm: '',
      dimensionHeightMm: '',
      dimensionDepthMm: '',
      previewRoughness: '',
      previewMetalness: '',
      previewClearcoat: '',
      partFinishes: { body: '', base: '', grip: '' },
      machining: null,
      visualAsset: null,
      hingeDemandRows: [
        { upToHeightMm: '900', hinges: '2' },
        { upToHeightMm: '2400', hinges: '5' },
      ],
      hingeDemandWidthSurgeMm: '600',
    };

    await store.getState().createHardware(hingeDraft);
    const created = store.getState().catalog!.hardware.find((h) => h.code === 'BIS-TABLA');
    expect(created?.hingeDemand).toEqual({
      bands: [
        { upToHeightMm: 900, hinges: 2 },
        { upToHeightMm: 2400, hinges: 5 },
      ],
      widthSurgeOverMm: 600,
    });

    // Sin filas el form declara «sin tabla»: el update la quita del registro.
    // El PUT viaja con el null explícito que el servidor exige para borrarla
    // (una clave omitida la conservaría) — fijado en el test del mapper
    // hardwareToApi de @granete/storage.
    await store
      .getState()
      .updateHardware(created!.id, { ...hingeDraft, hingeDemandRows: [], hingeDemandWidthSurgeMm: '' });
    const cleared = store.getState().catalog!.hardware.find((h) => h.id === created!.id);
    expect(cleared?.hingeDemand).toBeUndefined();

    // Y un guardado SIN las filas no deja la tabla vieja en el registro (el
    // update descarta la anterior antes de re-aplicar el form).
    await store
      .getState()
      .updateHardware(created!.id, { ...hingeDraft, hingeDemandRows: [{ upToHeightMm: '900', hinges: '2' }] });
    const { hingeDemandRows: _rows, hingeDemandWidthSurgeMm: _surge, ...formWithoutTable } = hingeDraft;
    await store.getState().updateHardware(created!.id, formWithoutTable);
    const afterLegacyForm = store
      .getState()
      .catalog!.hardware.find((h) => h.id === created!.id);
    expect(afterLegacyForm?.hingeDemand).toBeUndefined();
  });

  it('deleteOptionGroup removes by id (guest, no backend DELETE)', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const { deps } = makeDeps({
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const store = createCatalogStore({ deps });
    const cat = seedCatalog();
    store.getState().setCatalog(cat);
    const first = cat.optionGroups[0]!;
    const before = cat.optionGroups.length;
    await store.getState().deleteOptionGroup(first.id);
    expect(store.getState().catalog!.optionGroups).toHaveLength(before - 1);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('deleteOptionGroup (auth) calls backend DELETE with If-Match token', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response('{}', { status: 200 }),
    );
    const { deps } = makeDeps({
      getSession: () => 'auth',
      getAuthToken: () => 'jwt-xyz',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const store = createCatalogStore({ deps });
    const cat = seedCatalog();
    const first = { ...cat.optionGroups[0]!, version: 1 };
    store.getState().setCatalog({ ...cat, optionGroups: [first, ...cat.optionGroups.slice(1)] });

    await store.getState().deleteOptionGroup(first.id);

    expect(fetchImpl).toHaveBeenCalledWith(
      `http://test/api/catalog/option-groups/${first.id}`,
      expect.objectContaining({
        method: 'DELETE',
        headers: expect.objectContaining({
          Authorization: 'Bearer jwt-xyz',
          'If-Match': '"v1"',
        }),
      }),
    );
    expect(
      store.getState().catalog!.optionGroups.some((g) => g.id === first.id),
    ).toBe(false);
  });

  it('deleteOptionGroup (auth) learns version via GET when not present, then DELETEs with If-Match', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'og-unknown', version: 3 }), {
          status: 200,
          headers: { ETag: '"v3"', 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));

    const { deps } = makeDeps({
      getSession: () => 'auth',
      getAuthToken: () => 'jwt-xyz',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const store = createCatalogStore({ deps });
    const cat = seedCatalog();
    const groupWithoutVersion = { ...cat.optionGroups[0]!, id: 'og-unknown', version: undefined };
    store.getState().setCatalog({ ...cat, optionGroups: [groupWithoutVersion] });

    await store.getState().deleteOptionGroup('og-unknown');

    expect(fetchImpl).toHaveBeenNthCalledWith(
      1,
      'http://test/api/catalog/option-groups/og-unknown',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ Authorization: 'Bearer jwt-xyz' }),
      }),
    );
    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      'http://test/api/catalog/option-groups/og-unknown',
      expect.objectContaining({
        method: 'DELETE',
        headers: expect.objectContaining({
          Authorization: 'Bearer jwt-xyz',
          'If-Match': '"v3"',
        }),
      }),
    );
    expect(
      store.getState().catalog!.optionGroups.some((g) => g.id === 'og-unknown'),
    ).toBe(false);
  });

  it('deleteOptionGroup (auth) failure does NOT remove optionGroup from local state (#1606)', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'server error' }), { status: 500 }),
    );
    const { deps, toasts } = makeDeps({
      getSession: () => 'auth',
      getAuthToken: () => 'jwt-xyz',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const store = createCatalogStore({ deps });
    const cat = seedCatalog();
    const target = { ...cat.optionGroups[0]!, version: 1 };
    store.getState().setCatalog({ ...cat, optionGroups: [target] });

    await store.getState().deleteOptionGroup(target.id);

    // Group remains in state — never disappears "sólo en pantalla"
    expect(
      store.getState().catalog!.optionGroups.some((g) => g.id === target.id),
    ).toBe(true);
    expect(toasts.some((t) => t.type === 'error')).toBe(true);
  });

  it('toggleComponentActive flips active (silent, no toast)', () => {
    const { deps, toasts } = makeDeps();
    const store = createCatalogStore({ deps });
    const cat = seedCatalog();
    store.getState().setCatalog(cat);
    const first = cat.components?.[0];
    if (!first) return; // seed may not include components
    const prevActive = first.active;
    store.getState().toggleComponentActive(first.id);
    const updated = store.getState().catalog!.components?.find((c) => c.id === first.id);
    expect(updated?.active).toBe(!prevActive);
    expect(toasts).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Categories — atypical: validation + module cleanup
// ---------------------------------------------------------------------------

describe('catalogStore — categories (atypical)', () => {
  it('deleteCategory blocked when has subcategories', async () => {
    const { deps, toasts } = makeDeps({ newId: () => 'cat-1' });
    const store = createCatalogStore({ deps });
    store.getState().setCatalog(seedCatalog());
    // Seed has no categories by default — create a parent first.
    store.getState().createCategory({
      name: 'Parent',
      parentId: '',
      sortOrder: '0',
    });
    // Add a child category pointing at parent
    store.getState().createCategory({
      name: 'Child',
      parentId: 'cat-1',
      sortOrder: '0',
    });

    await store.getState().deleteCategory('cat-1');

    // Parent still there
    expect(
      store.getState().catalog!.categories?.some((c) => c.id === 'cat-1'),
    ).toBe(true);
    const warning = toasts.find((t) => t.type === 'warning');
    expect(warning).toMatchObject({
      message: 'No se puede eliminar: tiene subcategorías',
    });
  });

  it('deleteCategory clears categoryId from modules pointing at it', async () => {
    const { deps } = makeDeps({ newId: () => 'cat-1' });
    const store = createCatalogStore({ deps });
    const cat = seedCatalog();
    store.getState().setCatalog(cat);
    store.getState().createCategory({
      name: 'Solo',
      parentId: '',
      sortOrder: '0',
    });
    // Force a module to point at this category
    const target = cat.modules[0]!;
    store.getState().updateModule(target.id, {
      code: target.code,
      name: target.name,
      notes: target.notes ?? '',
      categoryId: 'cat-1',
      furnitureType: target.furnitureType ?? 'inferior',
      panelThicknessDim: '',
      baseMode: '' as const,
      baseClearanceMm: '',
      baseLaborCost: String(target.baseLaborCost ?? ''),
      imageUrl: target.imageUrl ?? '',
      externalWidth: '',
      externalHeight: '',
      externalDepth: '',
      hardwareLines: [],
      structureId: '',
      components: [],
      agregados: [],
      presets: [],
      parameterDefinitions: [],
    });

    await store.getState().deleteCategory('cat-1');

    const updatedModule = store
      .getState()
      .catalog!.modules.find((m) => m.id === target.id)!;
    expect(updatedModule.categoryId).toBeUndefined();
  });

  it('deleteCategory (auth) calls backend DELETE with token', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response('{}', { status: 200 }),
    );
    const { deps } = makeDeps({
      newId: () => 'cat-auth-1',
      getSession: () => 'auth',
      getAuthToken: () => 'jwt-xyz',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const store = createCatalogStore({ deps });
    store.getState().setCatalog(seedCatalog());
    store.getState().createCategory({
      name: 'ToDelete',
      parentId: '',
      sortOrder: '0',
    });

    await store.getState().deleteCategory('cat-auth-1');

    expect(fetchImpl).toHaveBeenCalledWith(
      'http://test/api/catalog/categories/cat-auth-1',
      expect.objectContaining({
        method: 'DELETE',
        headers: expect.objectContaining({
          Authorization: 'Bearer jwt-xyz',
        }),
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// Modules — deleteModule callback
// ---------------------------------------------------------------------------

describe('catalogStore — modules', () => {
  async function flush(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  }

  it('deleteModule invokes onModuleDeleted callback (guest, no backend DELETE)', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const { deps } = makeDeps({
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const store = createCatalogStore({ deps });
    const cat = seedCatalog();
    store.getState().setCatalog(cat);
    const first = cat.modules[0]!;
    const spy = vi.fn();

    await store.getState().deleteModule(first.id, spy);

    expect(spy).toHaveBeenCalledWith(first.id);
    expect(
      store.getState().catalog!.modules.some((m) => m.id === first.id),
    ).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('deleteModule (auth) calls backend DELETE with token', async () => {
    // #1511: version probe (GET) then DELETE under If-Match.
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{}', { status: 200, headers: { ETag: '"v1"' } }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    const { deps } = makeDeps({
      getSession: () => 'auth',
      getAuthToken: () => 'jwt-xyz',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const store = createCatalogStore({ deps });
    const cat = seedCatalog();
    store.getState().setCatalog(cat);
    const first = cat.modules[0]!;

    await store.getState().deleteModule(first.id);

    expect(fetchImpl).toHaveBeenCalledWith(
      `http://test/api/catalog/modules/${first.id}`,
      expect.objectContaining({
        method: 'DELETE',
        headers: expect.objectContaining({
          Authorization: 'Bearer jwt-xyz',
        }),
      }),
    );
    expect(
      store.getState().catalog!.modules.some((m) => m.id === first.id),
    ).toBe(false);
  });

  it('duplicateModuleById creates a copy with suggested code', async () => {
    const { deps, toasts } = makeDeps();
    const store = createCatalogStore({ deps });
    const cat = seedCatalog();
    store.getState().setCatalog(cat);
    const first = cat.modules[0]!;
    const before = cat.modules.length;

    store.getState().duplicateModuleById(first.id);
    await flush();

    expect(store.getState().catalog!.modules).toHaveLength(before + 1);
    const copy = store.getState().catalog!.modules[before]!;
    expect(copy.id).not.toBe(first.id);
    expect(copy.code).toContain(first.code);
    expect(toasts[0]!.message).toContain('Duplicado');
  });
});

// ---------------------------------------------------------------------------
// Structures — async deleteStructure
// ---------------------------------------------------------------------------

describe('catalogStore — structures', () => {
  it('deleteStructure (auth) calls backend DELETE with token', async () => {
    // #1659: version probe (GET) then DELETE under If-Match.
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{}', { status: 200, headers: { ETag: '"v1"' } }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    const { deps } = makeDeps({
      getSession: () => 'auth',
      getAuthToken: () => 'jwt-xyz',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const store = createCatalogStore({ deps });
    const cat = seedCatalog();
    store.getState().setCatalog(cat);
    const first = cat.structures?.[0];
    if (!first) {
      // Seed without structures — skip this assertion path.
      return;
    }

    await store.getState().deleteStructure(first.id);

    expect(fetchImpl).toHaveBeenCalledWith(
      `http://test/api/catalog/structures/${first.id}`,
      expect.objectContaining({
        method: 'DELETE',
        headers: expect.objectContaining({
          Authorization: 'Bearer jwt-xyz',
        }),
      }),
    );
    expect(
      store.getState().catalog!.structures?.some((s) => s.id === first.id),
    ).toBe(false);
  });

  it('deleteStructure (guest) skips backend call', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const { deps } = makeDeps({
      getSession: () => 'guest',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const store = createCatalogStore({ deps });
    const cat = seedCatalog();
    store.getState().setCatalog(cat);
    const first = cat.structures?.[0];
    if (!first) return;

    await store.getState().deleteStructure(first.id);

    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('updateStructure bumps revision (#108)', () => {
    const { deps } = makeDeps();
    const store = createCatalogStore({ deps });
    const cat = seedCatalog();
    store.getState().setCatalog(cat);
    const first = cat.structures?.[0];
    if (!first) return;
    const prevRevision = first.revision ?? 1;

    store.getState().updateStructure(first.id, {
      code: first.code,
      name: first.name + ' (edited)',
      notes: first.notes ?? '',
      active: first.active ?? true,
      widthMm: first.externalDims?.width ?? 0,
      heightMm: first.externalDims?.height ?? 0,
      depthMm: first.externalDims?.depth ?? 0,
      presets: [],
      components: [],
      agregados: [],
    });

    const updated = store.getState().catalog!.structures?.find((s) => s.id === first.id);
    expect(updated?.revision).toBe(prevRevision + 1);
  });
});

// ---------------------------------------------------------------------------
// Customers — cross-store upsert
// ---------------------------------------------------------------------------

describe('catalogStore — customers', () => {
  it('createCustomer resolves owner via actor + appends', () => {
    const { deps } = makeDeps({ newId: () => 'cust-1' });
    const store = createCatalogStore({ deps });
    store.getState().setCatalog(seedCatalog());

    store.getState().createCustomer(
      {
        name: 'Juan',
        email: 'j@x',
        phone: '',
        address: '',
        notes: '',
        ownerUserId: '',
      },
      { id: 'user-1', role: 'admin' },
    );

    const added = store.getState().catalog!.customers?.find((c) => c.id === 'cust-1');
    expect(added?.name).toBe('Juan');
    expect(added?.ownerUserId).toBe('user-1');
  });

  it('upsertCustomers replaces entire customers list (cross-store from projects)', () => {
    const { deps } = makeDeps();
    const store = createCatalogStore({ deps });
    store.getState().setCatalog(seedCatalog());

    store.getState().upsertCustomers([
      {
        id: 'new-cust',
        name: 'From Project',
        active: true,
      },
    ]);

    expect(store.getState().catalog!.customers).toHaveLength(1);
    expect(store.getState().catalog!.customers?.[0]?.id).toBe('new-cust');
  });
});

// ---------------------------------------------------------------------------
// Ambient materials
// ---------------------------------------------------------------------------

describe('catalogStore — ambient materials', () => {
  async function flush(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
  }

  it('createAmbientMaterial appends + persists + toasts', async () => {
    const { deps, saved, toasts } = makeDeps();
    const store = createCatalogStore({ deps });
    store.getState().setCatalog({
      ...seedCatalog(),
      ambientMaterials: [],
    });
    store.getState().createAmbientMaterial({
      code: 'CERAMIC',
      name: 'Cerámica negra',
      surfaceType: 'floor',
      previewColor: '#222222',
      previewTextureUrl: '',
      previewTextureTileWidthMm: 0,
      previewTextureTileLengthMm: 0,
    });
    await flush();
    const cat = store.getState().catalog!;
    const added = cat.ambientMaterials ?? [];
    expect(added).toHaveLength(1);
    expect(added[0]!.code).toBe('CERAMIC');
    expect(added[0]!.surfaceType).toBe('floor');
    expect(added[0]!.active).toBe(true);
    expect(saved).toHaveLength(1);
    expect(toasts.some((t) => /CERAMIC/.test(t.message))).toBe(true);
  });

  it('createAmbientMaterial coerces empty-string PBR to undefined and clamps', async () => {
    const { deps } = makeDeps();
    const store = createCatalogStore({ deps });
    store.getState().setCatalog({
      ...seedCatalog(),
      ambientMaterials: [],
    });
    // Form inputs yield `number | ''`: empty string, valid, and out-of-range.
    store.getState().createAmbientMaterial({
      code: 'PBR',
      name: 'Pbr test',
      surfaceType: 'floor',
      previewColor: '',
      previewTextureUrl: '',
      previewTextureTileWidthMm: 0,
      previewTextureTileLengthMm: 0,
      previewRoughness: '',
      previewMetalness: 0.5,
      previewClearcoat: 2,
    });
    await flush();
    const added = store.getState().catalog!.ambientMaterials![0]!;
    // Empty-string form value excluded (no "" persisted to domain type).
    expect(added.previewRoughness).toBeUndefined();
    // Valid number passed through.
    expect(added.previewMetalness).toBe(0.5);
    // Out-of-range clamped to [0, 1].
    expect(added.previewClearcoat).toBe(1);
  });

  it('updateAmbientMaterial patches the matching id', async () => {
    const { deps } = makeDeps();
    const store = createCatalogStore({ deps });
    store.getState().setCatalog({
      ...seedCatalog(),
      ambientMaterials: [
        {
          id: 'am-1',
          code: 'OLD',
          name: 'Viejo',
          active: true,
          surfaceType: 'wall',
        },
      ],
    });
    store.getState().updateAmbientMaterial('am-1', {
      code: 'NEW',
      name: 'Nuevo',
      surfaceType: 'wall',
      previewColor: '',
      previewTextureUrl: '',
      previewTextureTileWidthMm: 0,
      previewTextureTileLengthMm: 0,
    });
    await flush();
    const am = store.getState().catalog!.ambientMaterials!;
    expect(am[0]!.code).toBe('NEW');
    expect(am[0]!.name).toBe('Nuevo');
  });

  it('setAmbientMaterialActive toggles active', () => {
    const { deps } = makeDeps();
    const store = createCatalogStore({ deps });
    store.getState().setCatalog({
      ...seedCatalog(),
      ambientMaterials: [
        {
          id: 'am-1',
          code: 'CERAMIC',
          name: 'Cerámica',
          active: true,
          surfaceType: 'floor',
        },
      ],
    });
    store.getState().setAmbientMaterialActive('am-1', false);
    const am = store.getState().catalog!.ambientMaterials!;
    expect(am[0]!.active).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Media helpers
// ---------------------------------------------------------------------------

describe('catalogStore — media helpers', () => {
  it('resolveMediaUrl returns undefined for empty input', () => {
    const { deps } = makeDeps();
    const store = createCatalogStore({ deps });
    expect(store.getState().resolveMediaUrl(undefined)).toBeUndefined();
    expect(store.getState().resolveMediaUrl('')).toBeUndefined();
  });

  it('uploadCatalogImage throws when no auth token', async () => {
    const { deps } = makeDeps({ getAuthToken: () => null });
    const store = createCatalogStore({ deps });
    await expect(
      store.getState().uploadCatalogImage(new File([], 'x.png')),
    ).rejects.toThrow('no auth');
  });

  it('uploadCatalogImage POSTs and returns url', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ url: '/api/media/x.png' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const { deps } = makeDeps({
      getAuthToken: () => 'jwt',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const store = createCatalogStore({ deps });

    const url = await store.getState().uploadCatalogImage(
      new File(['data'], 'x.png'),
    );

    expect(url).toBe('/api/media/x.png');
    expect(fetchImpl).toHaveBeenCalledWith(
      'http://test/api/media',
      expect.objectContaining({
        method: 'POST',
        headers: { Authorization: 'Bearer jwt' },
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// F116 — critical catalog bugfixes
// ---------------------------------------------------------------------------

describe('catalogStore — F116 bugfixes', () => {
  async function flush(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  }

  it('C1: createMaterial persists PBR finish fields (roughness/metalness/clearcoat)', async () => {
    const { deps } = makeDeps();
    const store = createCatalogStore({ deps });
    store.getState().setCatalog(seedCatalog());
    const before = store.getState().catalog!.materials.length;

    store.getState().createMaterial({
      ...materialDraft,
      previewRoughness: 0.4,
      previewMetalness: 0.8,
      previewClearcoat: 1.5, // clamped to 1
    } as typeof materialDraft & { previewRoughness?: number; previewMetalness?: number; previewClearcoat?: number });
    await flush();

    const added = store.getState().catalog!.materials[before]!;
    expect(added.previewRoughness).toBe(0.4);
    expect(added.previewMetalness).toBe(0.8);
    expect(added.previewClearcoat).toBe(1);
  });

  it('C1: updateMaterial can set PBR fields on an existing material', async () => {
    const { deps } = makeDeps();
    const store = createCatalogStore({ deps });
    const cat = seedCatalog();
    store.getState().setCatalog(cat);
    const target = cat.materials[0]!;

    store.getState().updateMaterial(target.id, {
      ...materialDraft,
      code: target.code,
      previewRoughness: 0.25,
    } as typeof materialDraft & { previewRoughness?: number });
    await flush();

    const updated = store
      .getState()
      .catalog!.materials.find((m) => m.id === target.id)!;
    expect(updated.previewRoughness).toBe(0.25);
  });

  it('C5: invalid previewColor is dropped, never stored raw', async () => {
    const { deps } = makeDeps();
    const store = createCatalogStore({ deps });
    store.getState().setCatalog(seedCatalog());
    const before = store.getState().catalog!.materials.length;

    store.getState().createMaterial({
      ...materialDraft,
      previewColor: 'not-a-color',
    });
    await flush();

    const added = store.getState().catalog!.materials[before]!;
    expect(added.previewColor).toBeUndefined();
  });

  it('C7: createEdge does not toast success when the save fails', async () => {
    const failing = makeDeps({
      saveCatalog: async () => {
        throw new Error('boom');
      },
    });
    const store = createCatalogStore({ deps: failing.deps });
    store.getState().setCatalog(seedCatalog());

    // K1 #1032: the rejection surfaces to the caller — accept it here.
    store.getState().createEdge({
      code: 'EDGE-X',
      name: 'Edge X',
      thicknessMm: 0.5,
      costPerMl: 10,
      notes: '',
      previewColor: '',
    }).catch(() => {});
    await flush();

    const messages = failing.toasts.map((t) => t.message);
    expect(messages.some((m) => m.includes('EDGE-X') && m.includes('✓'))).toBe(
      false,
    );
    expect(
      failing.toasts.some((t) => t.type === 'error'),
    ).toBe(true);
  });

  it('C4: deleteAgregado hits the REST endpoint when authenticated', async () => {
    const fetchImpl = vi.fn(
      async () =>
        ({ ok: true, text: async () => '' }) as unknown as Response,
    );
    const { deps } = makeDeps({
      getSession: () => 'auth',
      getAuthToken: () => 'jwt',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const store = createCatalogStore({ deps });
    const cat = seedCatalog();
    store.getState().setCatalog(cat);
    const target = (cat.agregados ?? [])[0];
    if (!target) return; // seed without agregados: nothing to assert

    await store.getState().deleteAgregado(target.id);
    await flush();

    expect(fetchImpl).toHaveBeenCalledWith(
      'http://test/api/catalog/agregados/' + target.id,
      expect.objectContaining({
        method: 'DELETE',
        headers: expect.objectContaining({ Authorization: 'Bearer jwt' }),
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// P1-4 (pre-demo audit): save serialization
// ---------------------------------------------------------------------------

describe('catalogStore — save serialization (P1-4)', () => {
  it('rapid patches never interleave saveCatalog calls', async () => {
    let active = 0;
    let maxConcurrent = 0;
    const saved: Catalog[] = [];
    const { deps } = makeDeps({
      saveCatalog: async (c) => {
        active++;
        maxConcurrent = Math.max(maxConcurrent, active);
        await new Promise((r) => setTimeout(r, 0));
        active--;
        saved.push(c);
      },
    });
    const store = createCatalogStore({ deps });
    store.getState().setCatalog(seedCatalog());

    // Triple-click: three mutations before any save settles.
    store.getState().createMaterial(materialDraft);
    store.getState().createMaterial({ ...materialDraft, code: 'MAT-NEW-2' });
    store.getState().createMaterial({ ...materialDraft, code: 'MAT-NEW-3' });

    // Poll for the serialized chain to settle instead of a fixed 10 ms
    // window: under a loaded CI runner the debounced saves legitimately
    // need longer, and asserting early turned this test flaky.
    const carriesAllThree = () => {
      const last = saved[saved.length - 1];
      return (
        last !== undefined &&
        last.materials.filter((m) => m.code.startsWith('MAT-NEW')).length === 3
      );
    };
    const deadline = Date.now() + 2000;
    while (!carriesAllThree() && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 5));
    }

    expect(saved.length).toBeGreaterThan(0);
    expect(maxConcurrent).toBe(1);
    // The last save carries the whole accumulated catalog.
    expect(carriesAllThree()).toBe(true);
  });

  it('a failed save does not poison the chain — the next mutation still saves', async () => {
    let calls = 0;
    const saved: Catalog[] = [];
    const { deps } = makeDeps({
      saveCatalog: async (c) => {
        calls++;
        if (calls === 1) throw new Error('boom');
        saved.push(c);
      },
    });
    const store = createCatalogStore({ deps });
    store.getState().setCatalog(seedCatalog());

    // K1 #1032: createMaterial surfaces the rejection to the caller — the
    // fire-and-forget queue exercise must accept it explicitly.
    store.getState().createMaterial(materialDraft).catch(() => {});
    await new Promise((r) => setTimeout(r, 0));
    store.getState().createMaterial({ ...materialDraft, code: 'MAT-NEW-2' });
    await new Promise((r) => setTimeout(r, 0));

    expect(calls).toBe(2);
    expect(saved.length).toBe(1);
  });

  it('keeps C behind B after A settles', async () => {
    const releases: Array<() => void> = [];
    let active = 0;
    let maxConcurrent = 0;
    let started = 0;
    const { deps } = makeDeps({
      saveCatalog: async () => {
        started++;
        active++;
        maxConcurrent = Math.max(maxConcurrent, active);
        await new Promise<void>((resolve) => releases.push(resolve));
        active--;
      },
    });
    const store = createCatalogStore({ deps });
    store.getState().setCatalog(seedCatalog());

    store.getState().createMaterial(materialDraft); // A starts.
    store.getState().createMaterial({ ...materialDraft, code: 'MAT-B' }); // B queues.
    expect(started).toBe(1);

    releases.shift()!();
    await vi.waitFor(() => expect(started).toBe(2)); // B is active after A settled.

    store.getState().createMaterial({ ...materialDraft, code: 'MAT-C' });
    expect(started).toBe(2); // C must stay queued, never overlap B.
    expect(maxConcurrent).toBe(1);

    releases.shift()!();
    await vi.waitFor(() => expect(started).toBe(3));
    expect(maxConcurrent).toBe(1);

    releases.shift()!();
    await Promise.resolve();
  });

  it('deduplicates an in-flight customer submission with production-like UUIDs', async () => {
    const known = new Set(seedCatalog().customers?.map((customer) => customer.id));
    let customerCreates = 0;
    let releaseSave: (() => void) | undefined;
    const generatedIds: string[] = [];
    const saveCatalog = vi.fn(async (catalog: Catalog) => {
      for (const customer of catalog.customers ?? []) {
        if (known.has(customer.id)) continue;
        customerCreates++;
        known.add(customer.id);
      }
      await new Promise<void>((resolve) => {
        releaseSave = resolve;
      });
    });
    const { deps } = makeDeps({
      newId: () => {
        const id = `customer-${generatedIds.length + 1}`;
        generatedIds.push(id);
        return id;
      },
      saveCatalog,
    });
    const store = createCatalogStore({ deps });
    const initialCatalog = seedCatalog();
    const initialCount = initialCatalog.customers?.length ?? 0;
    store.getState().setCatalog(initialCatalog);
    const draft = {
      name: 'Cliente doble click',
      email: '',
      phone: '',
      address: '',
      notes: '',
      ownerUserId: '',
    };

    store.getState().createCustomer(draft, { id: 'seller-1', role: 'vendedor' });
    store.getState().createCustomer(draft, { id: 'seller-1', role: 'vendedor' });

    expect(generatedIds).toEqual(['customer-1', 'customer-2']);
    expect(store.getState().catalog?.customers).toHaveLength(initialCount + 1);
    expect(saveCatalog).toHaveBeenCalledTimes(1);
    expect(customerCreates).toBe(1);

    releaseSave?.();
    await Promise.resolve();
    await Promise.resolve();

    expect(customerCreates).toBe(1);
  });

  describe('C1 — save reconciliation and rollback isolation', () => {
    it('queued mutation B is preserved and persisted when prior mutation A fails', async () => {
      let resolveA: () => void = () => {};
      let rejectA: (err: Error) => void = () => {};
      const promiseA = new Promise<void>((res, rej) => {
        resolveA = res;
        rejectA = rej;
      });

      let resolveB: () => void = () => {};
      const promiseB = new Promise<void>((res) => {
        resolveB = res;
      });

      const savedPayloads: Catalog[] = [];
      let callCount = 0;
      const { deps } = makeDeps({
        saveCatalog: async (c) => {
          callCount++;
          savedPayloads.push(c);
          if (callCount === 1) {
            await promiseA;
          } else {
            await promiseB;
          }
        },
      });

      const store = createCatalogStore({ deps });
      store.getState().setCatalog(seedCatalog());

      // 1. A starts a write and its response is held pending
      // (K1 #1032: its eventual rejection surfaces to the caller — accepted here).
      store.getState().createMaterial({ ...materialDraft, code: 'MAT-FAIL-A' }).catch(() => {});
      expect(callCount).toBe(1);

      // 2. B applies a different change and is queued
      store.getState().createMaterial({ ...materialDraft, code: 'MAT-KEEP-B' });
      expect(callCount).toBe(1); // B is queued behind A

      // 3. A fails
      rejectA(new Error('Network error on save A'));

      // Wait for B's task to be triggered
      await vi.waitFor(() => expect(callCount).toBe(2));

      // 4. B finishes
      resolveB();
      await vi.waitFor(() => {
        const finalCatalog = store.getState().catalog!;
        expect(finalCatalog.materials.some((m) => m.code === 'MAT-KEEP-B')).toBe(true);
      });

      const finalCatalog = store.getState().catalog!;
      expect(finalCatalog.materials.some((m) => m.code === 'MAT-FAIL-A')).toBe(false);
      expect(finalCatalog.materials.some((m) => m.code === 'MAT-KEEP-B')).toBe(true);

      // Verify payload actually sent by B: contains B, does NOT contain A
      const payloadB = savedPayloads[1]!;
      expect(payloadB.materials.some((m) => m.code === 'MAT-KEEP-B')).toBe(true);
      expect(payloadB.materials.some((m) => m.code === 'MAT-FAIL-A')).toBe(false);
    });

    it('queued mutation B is rejected and never declared saved if B itself fails', async () => {
      let rejectA: (err: Error) => void = () => {};
      const promiseA = new Promise<void>((_, rej) => {
        rejectA = rej;
      });

      let rejectB: (err: Error) => void = () => {};
      const promiseB = new Promise<void>((_, rej) => {
        rejectB = rej;
      });

      let callCount = 0;
      const { deps } = makeDeps({
        saveCatalog: async () => {
          callCount++;
          if (callCount === 1) {
            await promiseA;
          } else {
            await promiseB;
          }
        },
      });

      const store = createCatalogStore({ deps });
      store.getState().setCatalog(seedCatalog());

      // K1 #1032: the rejection surfaces to the caller — accept it here.
      store.getState().createMaterial({ ...materialDraft, code: 'MAT-FAIL-A' }).catch(() => {});
      const bPromise = store.getState().createHardware({
        code: 'HW-B',
        name: 'Hardware B',
        unit: 'piece',
        costPerUnit: 10,
        packageSize: '',
        imageUrl: '',
        notes: '',
        previewShape: '',
        previewColor: '',
        previewSizeMm: '',
        previewDiameterMm: '',
        previewProjectionMm: '',
        dimensionWidthMm: '',
        dimensionHeightMm: '',
        dimensionDepthMm: '',
        previewRoughness: '',
        previewMetalness: '',
        previewClearcoat: '',
        partFinishes: { body: '', base: '', grip: '' },
        machining: null,
        visualAsset: null,
      });

      rejectA(new Error('A failed'));
      await vi.waitFor(() => expect(callCount).toBe(2));

      rejectB(new Error('B failed'));
      await expect(bPromise).rejects.toThrow('B failed');

      const finalCatalog = store.getState().catalog!;
      expect(finalCatalog.materials.some((m) => m.code === 'MAT-FAIL-A')).toBe(false);
      expect(finalCatalog.hardware.some((h) => h.code === 'HW-B')).toBe(false);
    });

    it('save rejection racing logout does not restore catalog into logged out context', async () => {
      let rejectA: (err: Error) => void = () => {};
      const promiseA = new Promise<void>((_, rej) => {
        rejectA = rej;
      });

      const { deps, toasts } = makeDeps({
        saveCatalog: async () => {
          await promiseA;
        },
      });

      const store = createCatalogStore({ deps });
      store.getState().setCatalog(seedCatalog());

      // K1 #1032: the post-logout ContextInvalidated rejection surfaces to
      // the caller — the silence after logout is exactly what's under test.
      store.getState().createMaterial({ ...materialDraft, code: 'MAT-A' }).catch(() => {});

      // User logs out before rejection
      useWorkspaceStore.setState({ session: null });
      store.getState().setCatalog(null);

      // Now A fails
      rejectA(new Error('A failed late'));
      await new Promise((r) => setTimeout(r, 10));

      // Catalog in store must remain null! Not repopulated with old catalog snapshot!
      expect(store.getState().catalog).toBeNull();
      // No error toast on logout screen
      expect(toasts).toHaveLength(0);
    });

    it('save rejection racing organization switch does not overwrite new organization catalog', async () => {
      let rejectA: (err: Error) => void = () => {};
      const promiseA = new Promise<void>((_, rej) => {
        rejectA = rej;
      });

      const { deps } = makeDeps({
        saveCatalog: async () => {
          await promiseA;
        },
      });

      const store = createCatalogStore({ deps });
      store.getState().setCatalog(seedCatalog());

      // K1 #1032: the post-switch ContextInvalidated rejection is accepted
      // here — not overwriting the new org catalog is what's under test.
      store.getState().createMaterial({ ...materialDraft, code: 'MAT-A' }).catch(() => {});

      // Org switch happens before rejection
      const newOrgCatalog: Catalog = {
        ...seedCatalog(),
        materials: [],
      };
      useWorkspaceStore.setState({
        activeOrg: {
          id: 'org-target-2',
          name: 'Target 2',
          slug: 'target-2',
          type: 'factory',
          status: 'active',
          license: { plan: 'pro', status: 'active', expires_at: null },
        },
        workspaceSeq: 99,
      });
      store.getState().setCatalog(newOrgCatalog);

      // Now A fails
      rejectA(new Error('A failed late'));
      await new Promise((r) => setTimeout(r, 10));

      // Must remain newOrgCatalog, NOT restored to old Org 1 snapshot!
      expect(store.getState().catalog).toBe(newOrgCatalog);
      expect(store.getState().catalog?.materials).toHaveLength(0);
    });

    it('R1 — payload enviado y confirmedCatalog representan exactamente la misma unidad de confirmación', async () => {
      const initialCatalog: Catalog = {
        ...seedCatalog(),
        hardware: [
          {
            id: 'hw-a',
            code: 'HW-A',
            name: 'A initial',
            unit: 'piece',
            costPerUnit: 10,
            active: true,
          },
          {
            id: 'hw-b',
            code: 'HW-B',
            name: 'B initial',
            unit: 'piece',
            costPerUnit: 20,
            active: true,
          },
          {
            id: 'hw-c',
            code: 'HW-C',
            name: 'C initial',
            unit: 'piece',
            costPerUnit: 30,
            active: true,
          },
        ],
      };

      let resolveA!: () => void;
      const promiseA = new Promise<void>((r) => { resolveA = r; });
      let resolveB!: () => void;
      const promiseB = new Promise<void>((r) => { resolveB = r; });

      const savedPayloads: Catalog[] = [];
      let callCount = 0;
      const { deps } = makeDeps({
        saveCatalog: async (cat: Catalog) => {
          callCount++;
          const snapshot = JSON.parse(JSON.stringify(cat)) as Catalog;
          savedPayloads.push(snapshot);
          if (callCount === 1) {
            await promiseA;
          } else if (callCount === 2) {
            await promiseB;
          } else if (callCount === 3) {
            throw new Error('C network failure before server write');
          }
        },
      });

      const store = createCatalogStore({ deps });
      store.getState().setCatalog(initialCatalog);

      // 1. Change A, holding its save in promiseA
      const pA = store.getState().updateHardware('hw-a', {
        code: 'HW-A',
        name: 'A updated',
        unit: 'piece',
        costPerUnit: 10,
        packageSize: '',
        imageUrl: '',
        notes: '',
        previewShape: '',
        previewColor: '',
        previewSizeMm: '',
        previewDiameterMm: '',
        previewProjectionMm: '',
        dimensionWidthMm: '',
        dimensionHeightMm: '',
        dimensionDepthMm: '',
        previewRoughness: '',
        previewMetalness: '',
        previewClearcoat: '',
        partFinishes: { body: '', base: '', grip: '' },
        machining: null,
        visualAsset: null,
      });

      // 2. Change B and C; both operations get queued in pendingOps
      const pB = store.getState().updateHardware('hw-b', {
        code: 'HW-B',
        name: 'B updated',
        unit: 'piece',
        costPerUnit: 20,
        packageSize: '',
        imageUrl: '',
        notes: '',
        previewShape: '',
        previewColor: '',
        previewSizeMm: '',
        previewDiameterMm: '',
        previewProjectionMm: '',
        dimensionWidthMm: '',
        dimensionHeightMm: '',
        dimensionDepthMm: '',
        previewRoughness: '',
        previewMetalness: '',
        previewClearcoat: '',
        partFinishes: { body: '', base: '', grip: '' },
        machining: null,
        visualAsset: null,
      });

      const pC = store.getState().updateHardware('hw-c', {
        code: 'HW-C',
        name: 'C updated',
        unit: 'piece',
        costPerUnit: 30,
        packageSize: '',
        imageUrl: '',
        notes: '',
        previewShape: '',
        previewColor: '',
        previewSizeMm: '',
        previewDiameterMm: '',
        previewProjectionMm: '',
        dimensionWidthMm: '',
        dimensionHeightMm: '',
        dimensionDepthMm: '',
        previewRoughness: '',
        previewMetalness: '',
        previewClearcoat: '',
        partFinishes: { body: '', base: '', grip: '' },
        machining: null,
        visualAsset: null,
      });

      // 3. Confirm A
      resolveA();
      await pA;

      // 4. B is now executing. Check B's payload!
      await vi.waitFor(() => expect(callCount).toBe(2));
      const payloadB = savedPayloads[1]!;
      expect(payloadB.hardware.find((h) => h.id === 'hw-a')?.name).toBe('A updated');
      expect(payloadB.hardware.find((h) => h.id === 'hw-b')?.name).toBe('B updated');
      // B must NOT include C's unconfirmed optimistic changes
      expect(payloadB.hardware.find((h) => h.id === 'hw-c')?.name).toBe('C initial');

      // 5. Confirm B
      resolveB();
      await pB;

      const simulatedServerState = JSON.parse(JSON.stringify(payloadB)) as Catalog;

      // 6. C fails before any write of its own
      await expect(pC).rejects.toThrow('C network failure before server write');

      // 7. Verification of final state
      const storeCatalog = store.getState().catalog!;
      expect(storeCatalog.hardware.find((h) => h.id === 'hw-c')?.name).toBe('C initial');
      expect(simulatedServerState.hardware.find((h) => h.id === 'hw-c')?.name).toBe('C initial');
      expect(storeCatalog.hardware.find((h) => h.id === 'hw-b')?.name).toBe('B updated');
      expect(simulatedServerState.hardware.find((h) => h.id === 'hw-b')?.name).toBe('B updated');
    });

    it('R2 — guard posterior a await no resuelve patch ni emite toast de éxito tras logout', async () => {
      let resolveSave!: () => void;
      const savePromise = new Promise<void>((r) => { resolveSave = r; });

      const { deps, toasts } = makeDeps({
        saveCatalog: async () => {
          await savePromise;
        },
      });

      const store = createCatalogStore({ deps });
      const catalog = seedCatalog();
      const targetHw = catalog.hardware[0]!;
      store.getState().setCatalog(catalog);

      const updatePromise = store.getState().updateHardware(targetHw.id, {
        code: targetHw.code,
        name: 'Hardware Updated',
        unit: targetHw.unit,
        costPerUnit: targetHw.costPerUnit,
        packageSize: '',
        imageUrl: '',
        notes: '',
        previewShape: '',
        previewColor: '',
        previewSizeMm: '',
        previewDiameterMm: '',
        previewProjectionMm: '',
        dimensionWidthMm: '',
        dimensionHeightMm: '',
        dimensionDepthMm: '',
        previewRoughness: '',
        previewMetalness: '',
        previewClearcoat: '',
        partFinishes: { body: '', base: '', grip: '' },
        machining: null,
        visualAsset: null,
      });

      // User logs out and clears catalog while save is in flight
      useWorkspaceStore.setState({ session: null });
      store.getState().setCatalog(null);

      // Now save resolves on the server
      resolveSave();

      // updatePromise must reject, NOT resolve as success
      await expect(updatePromise).rejects.toThrow(/sesión|organización|ContextInvalidated/i);

      // Must NOT toast "✓ Cambios guardados"
      expect(toasts).toHaveLength(0);

      // Catalog must remain null in logged out context
      expect(store.getState().catalog).toBeNull();
    });

    it('R2 — guard posterior a await no resuelve patch ni emite toast de éxito tras cambio de organización', async () => {
      let resolveSave!: () => void;
      const savePromise = new Promise<void>((r) => { resolveSave = r; });

      const { deps, toasts } = makeDeps({
        saveCatalog: async () => {
          await savePromise;
        },
      });

      // Start in Org 1
      useWorkspaceStore.setState({
        session: 'auth',
        activeOrg: {
          id: 'org-source-1',
          name: 'Source 1',
          slug: 'source-1',
          type: 'factory',
          status: 'active',
          license: { plan: 'pro', status: 'active', expires_at: null },
        },
        workspaceSeq: 1,
      });

      const store = createCatalogStore({ deps });
      const catalog = seedCatalog();
      const targetHw = catalog.hardware[0]!;
      store.getState().setCatalog(catalog);

      const updatePromise = store.getState().updateHardware(targetHw.id, {
        code: targetHw.code,
        name: 'Hardware Updated Org1',
        unit: targetHw.unit,
        costPerUnit: targetHw.costPerUnit,
        packageSize: '',
        imageUrl: '',
        notes: '',
        previewShape: '',
        previewColor: '',
        previewSizeMm: '',
        previewDiameterMm: '',
        previewProjectionMm: '',
        dimensionWidthMm: '',
        dimensionHeightMm: '',
        dimensionDepthMm: '',
        previewRoughness: '',
        previewMetalness: '',
        previewClearcoat: '',
        partFinishes: { body: '', base: '', grip: '' },
        machining: null,
        visualAsset: null,
      });

      // Org switch happens while save is in flight: switch to Org 2
      const org2Catalog: Catalog = {
        ...seedCatalog(),
        hardware: [],
      };
      useWorkspaceStore.setState({
        activeOrg: {
          id: 'org-target-2',
          name: 'Target 2',
          slug: 'target-2',
          type: 'factory',
          status: 'active',
          license: { plan: 'pro', status: 'active', expires_at: null },
        },
        workspaceSeq: 2,
      });
      store.getState().setCatalog(org2Catalog);

      // Now save resolves
      resolveSave();

      // Must reject, NOT succeed
      await expect(updatePromise).rejects.toThrow(/sesión|organización|ContextInvalidated/i);

      // Must NOT toast success
      expect(toasts).toHaveLength(0);

      // Catalog in store must remain org2Catalog with 0 hardware
      expect(store.getState().catalog?.hardware).toHaveLength(0);
    });

    it('R2 — si el contexto cambia mientras el DELETE está en vuelo, no se toca el catálogo nuevo ni se avisa éxito (#1511)', async () => {
      let resolveDelete!: (res: Response) => void;
      const deleteInFlight = new Promise<Response>((r) => { resolveDelete = r; });
      const saves: Catalog[] = [];
      const { deps, toasts } = makeDeps({
        saveCatalog: async (c) => {
          saves.push(c);
        },
        fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) =>
          init?.method === 'DELETE'
            ? deleteInFlight
            : new Response('{}', { status: 200, headers: { ETag: '"v1"' } })) as unknown as typeof fetch,
        getSession: () => 'auth',
        getAuthToken: () => 'token-test',
      });
      useWorkspaceStore.setState({ session: 'auth' });

      const store = createCatalogStore({ deps });
      const initialCat: Catalog = {
        ...seedCatalog(),
        categories: [{ id: 'cat-to-delete', name: 'Cat Delete', sortOrder: 0 }],
      };
      store.getState().setCatalog(initialCat);

      const deletePromise = store.getState().deleteCategory('cat-to-delete');
      await Promise.resolve();
      await Promise.resolve();

      // User logs out or changes org while the server DELETE is in flight.
      useWorkspaceStore.setState({ session: null });
      const otherOrg: Catalog = { ...seedCatalog(), categories: [{ id: 'other', name: 'Otra org', sortOrder: 0 }] };
      store.getState().setCatalog(otherOrg);

      resolveDelete(new Response(null, { status: 204 }));
      await deletePromise;

      expect(store.getState().catalog).toBe(otherOrg);
      expect(saves).toHaveLength(0);
      expect(toasts.some((t) => t.message === 'Categoría eliminada')).toBe(false);
    });
  });
});

// ---------------------------------------------------------------------------
// #497 T2 — module optimistic concurrency
// ---------------------------------------------------------------------------

describe('catalogStore — module version concurrency (#497)', () => {
  const moduleDraft = {
    code: 'MOD-497',
    name: 'Mueble versionado',
    notes: '',
    categoryId: '',
    furnitureType: 'inferior' as const,
    panelThicknessDim: '' as const,
    baseMode: '' as const,
    baseClearanceMm: '',
    baseLaborCost: '',
    imageUrl: '',
    externalWidth: '',
    externalHeight: '',
    externalDepth: '',
    hardwareLines: [],
    structureId: '',
    components: [],
    agregados: [],
    presets: [],
    parameterDefinitions: [],
  };

  function catalogWithVersion(version: number | undefined): Catalog {
    const cat = seedCatalog();
    return {
      ...cat,
      modules: cat.modules.map((m, i) => (i === 0 ? { ...m, version } : m)),
    };
  }

  it('updateModule keeps the loaded server version on the edited module', async () => {
    const { deps, saved } = makeDeps();
    const store = createCatalogStore({ deps });
    const cat = catalogWithVersion(5);
    store.getState().setCatalog(cat);
    const target = cat.modules[0]!;

    await store.getState().updateModule(target.id, {
      ...moduleDraft,
      code: target.code,
      name: 'Editado',
    });

    const last = saved[saved.length - 1]!;
    const edited = last.modules.find((m) => m.id === target.id)!;
    expect(edited.name).toBe('Editado');
    expect(edited.version).toBe(5);
  });

  // #1847 W1: an entity deleted in another session is never recreated.
  it('an edit of an entity deleted elsewhere rolls back with the deleted-elsewhere warning', async () => {
    const { deps, toasts } = makeDeps({
      saveCatalog: async () => {
        throw new CatalogEntityDeletedError('modules', 'x');
      },
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const store = createCatalogStore({ deps });
      store.getState().setCatalog(catalogWithVersion(3));
      const target = store.getState().catalog!.modules[0]!;

      await expect(
        store.getState().updateModule(target.id, { ...moduleDraft, code: target.code, name: 'Editado' }),
      ).rejects.toBeInstanceOf(CatalogEntityDeletedError);

      const warning = toasts.find((t) => t.type === 'warning');
      expect(warning?.message).toMatch(/se borró en otra sesión/);
      expect(store.getState().catalog!.modules.find((m) => m.id === target.id)!.name).toBe(target.name);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('maps a server VERSION_CONFLICT to the stale-catalog warning toast', async () => {
    const payload = {
      code: 'VERSION_CONFLICT',
      message: 'El mueble cambió en otra sesión.',
      fieldErrors: {},
      requestId: 'req-497',
      retryable: false,
      details: {},
    } as const;
    const { deps, toasts } = makeDeps({
      saveCatalog: async () => {
        throw new GraneteApiError(412, payload);
      },
    });
    const store = createCatalogStore({ deps });
    store.getState().setCatalog(catalogWithVersion(3));
    const target = store.getState().catalog!.modules[0]!;

    await expect(
      store.getState().updateModule(target.id, {
        ...moduleDraft,
        code: target.code,
        name: 'Escritura vieja',
      }),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });

    const stale = toasts.find((t) => t.type === 'warning');
    expect(stale?.message).toMatch(/otra sesión/);
    // The optimistic edit was rolled back: the module keeps its old name.
    expect(store.getState().catalog!.modules.find((m) => m.id === target.id)!.name).toBe(target.name);
  });

  it('keeps the generic connection-error toast for transport failures', async () => {
    const { deps, toasts } = makeDeps({
      saveCatalog: async () => {
        throw new Error('network down');
      },
    });
    const store = createCatalogStore({ deps });
    store.getState().setCatalog(catalogWithVersion(3));
    const target = store.getState().catalog!.modules[0]!;

    store.getState().updateModule(target.id, {
      ...moduleDraft,
      code: target.code,
      name: 'X',
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(toasts.find((t) => t.type === 'error')?.message).toMatch(/Error de conexión/);
  });
});

// ---------------------------------------------------------------------------
// #1369 P2 — simulate de receta de agregado: errores mapeados a copy en
// español por tipo (mismo patrón que el apply); el mensaje crudo del servidor
// (inglés) no va al banner salvo como detalle del 422.
// ---------------------------------------------------------------------------

describe('catalogStore — simulate receta de agregado (#1369)', () => {
  const simReq = {
    id: 'agr-1',
    candidate: { id: 'agr-1', code: 'AGR-1', name: 'Cajón' } as Agregado,
  };

  function apiError(status: number, message: string): GraneteApiError {
    return new GraneteApiError(status, {
      code: 'BAD_REQUEST',
      message,
      fieldErrors: {},
      requestId: 'req-test',
      retryable: false,
      details: {},
    });
  }

  it('404 → «El agregado ya no existe. Recargá el catálogo.» (no el mensaje crudo)', async () => {
    const { deps } = makeDeps({
      simulateAgregadoRecipeChange: async () => {
        throw apiError(404, 'agregado not found');
      },
    });
    const store = createCatalogStore({ deps });
    const res = await store.getState().simulateAgregadoRecipe(simReq);
    expect(res).toEqual({ ok: false, kind: 'invalid', message: 'El agregado ya no existe. Recargá el catálogo.' });
  });

  it('422 → «La receta candidata no es válida.» conservando el detalle del servidor', async () => {
    const { deps } = makeDeps({
      simulateAgregadoRecipeChange: async () => {
        throw apiError(422, 'RECIPE_CANDIDATE_INVALID: unknown variant set vs-ghost');
      },
    });
    const store = createCatalogStore({ deps });
    const res = await store.getState().simulateAgregadoRecipe(simReq);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.message).toBe('La receta candidata no es válida. RECIPE_CANDIDATE_INVALID: unknown variant set vs-ghost');
    }
  });

  it('otro error de API (500) → «No se pudo simular el cambio. Probá de nuevo.»', async () => {
    const { deps } = makeDeps({
      simulateAgregadoRecipeChange: async () => {
        throw apiError(500, 'internal server error');
      },
    });
    const store = createCatalogStore({ deps });
    const res = await store.getState().simulateAgregadoRecipe(simReq);
    expect(res).toEqual({ ok: false, kind: 'invalid', message: 'No se pudo simular el cambio. Probá de nuevo.' });
  });

  it('red cortada → mensaje de red existente', async () => {
    const { deps } = makeDeps({
      simulateAgregadoRecipeChange: async () => {
        throw new TypeError('fetch failed');
      },
    });
    const store = createCatalogStore({ deps });
    const res = await store.getState().simulateAgregadoRecipe(simReq);
    expect(res).toEqual({
      ok: false,
      kind: 'network',
      message: 'Sin conexión. Revisá tu conexión e intentá de nuevo.',
    });
  });
});

describe('#1493 sync de kit declarado por VARIANTE en updateHardware', () => {
  const hardwareDraftFull = (overrides: Record<string, unknown>) => ({
    code: 'X',
    name: 'X',
    unit: 'piece' as const,
    costPerUnit: 10,
    packageSize: '',
    imageUrl: '',
    notes: '',
    previewShape: '',
    previewColor: '',
    previewSizeMm: '',
    previewDiameterMm: '',
    previewProjectionMm: '',
    dimensionWidthMm: '',
    dimensionHeightMm: '',
    dimensionDepthMm: '',
    previewRoughness: '',
    previewMetalness: '',
    previewClearcoat: '',
    partFinishes: { body: '', base: '', grip: '' },
    machining: null,
    visualAsset: null,
    kitHardwareId: '',
    ...overrides,
  });

  const catalogMultiKit = (): Catalog =>
    ({
      ...seedCatalog(),
      hardware: [
        {
          id: 'hw-parte-m',
          code: 'KIT-MBX-M-PARTE',
          name: 'Parte kit M',
          unit: 'piece',
          costPerUnit: 10,
          active: true,
          kitHardwareId: 'kit-mbox-m',
        },
        {
          id: 'hw-galeria-e',
          code: 'KIT-MBX-E-GALERIA',
          name: 'Galería cacerolera E',
          unit: 'piece',
          costPerUnit: 20,
          active: true,
          kitHardwareId: 'kit-mbox-e',
        },
      ],
      agregados: [
        {
          id: 'agr-alturas',
          code: 'MERIVOBOX-ALTURAS',
          name: 'Cajón MERIVOBOX por altura',
          active: true,
          createdAt: new Date('2026-11-04T00:00:00Z'),
          updatedAt: new Date('2026-11-04T00:00:00Z'),
          version: 1,
          variantSets: [
            {
              id: 'height-variants',
              dimension: 'height',
              variants: [
                { nominalDimensionMm: 108, hardwareId: 'hw-mbox-m', commercialKitHardwareId: 'kit-mbox-m' },
                { nominalDimensionMm: 209, hardwareId: 'hw-mbox-e', commercialKitHardwareId: 'kit-mbox-e' },
              ],
            },
          ],
          rigidMembers: [
            {
              memberId: 'side-left',
              role: 'drawer_side_left',
              source: { kind: 'variant', variant: { variantSetId: 'height-variants' } },
              placement: { x: { ref: 'min', offsetMm: 0 }, y: { ref: 'min', offsetMm: 0 }, z: { ref: 'min', offsetMm: 0 } },
              bomRole: 'included_in_kit',
            },
            {
              memberId: 'part_kit_mbx_e_galeria',
              role: 'part',
              source: { kind: 'fixed', fixed: { hardwareId: 'hw-galeria-e' } },
              placement: { x: { ref: 'min', offsetMm: 20 }, y: { ref: 'min', offsetMm: 0 }, z: { ref: 'min', offsetMm: 0 } },
              bomRole: 'included_in_kit',
              actorMembership: 'body',
            },
          ],
        } as unknown as Agregado,
      ],
    }) as unknown as Catalog;

  it('editar parte del kit-M añade su parte a la receta y CONSERVA la galería del kit-E', async () => {
    const { deps } = makeDeps();
    const store = createCatalogStore({ deps });
    store.getState().setCatalog(catalogMultiKit());

    await store.getState().updateHardware('hw-parte-m', hardwareDraftFull({
      code: 'KIT-MBX-M-PARTE',
      name: 'Parte kit M renombrada',
      kitHardwareId: 'kit-mbox-m',
    }));

    const agr = store.getState().catalog!.agregados![0]!;
    const memberIds = (agr.rigidMembers ?? []).map((m) => m.source?.fixed?.hardwareId);
    // Sync aditivo: la parte del kit-M entró a la receta...
    expect(memberIds).toContain('hw-parte-m');
    // ...y la galería del kit-E NO fue removida (invariante nunca-remueve).
    expect(memberIds).toContain('hw-galeria-e');
    expect((agr.rigidMembers ?? []).length).toBe(3);
  });

  it('editar la galería del kit-E refresca su miembro sin tocar el resto', async () => {
    const { deps } = makeDeps();
    const store = createCatalogStore({ deps });
    store.getState().setCatalog(catalogMultiKit());

    await store.getState().updateHardware('hw-galeria-e', hardwareDraftFull({
      code: 'KIT-MBX-E-GALERIA',
      name: 'Galería E actualizada',
      kitHardwareId: 'kit-mbox-e',
    }));

    const agr = store.getState().catalog!.agregados![0]!;
    const galeria = (agr.rigidMembers ?? []).find(
      (m) => m.source?.fixed?.hardwareId === 'hw-galeria-e',
    );
    expect(galeria).toBeDefined();
    // La parte del kit-M no fue añadida ni tocada: el sync fue SOLO del kit-E.
    expect((agr.rigidMembers ?? []).some((m) => m.source?.fixed?.hardwareId === 'hw-parte-m')).toBe(false);
  });
});

describe('catalogStore — createComponent/createAgregado awaitable persistence (#1610)', () => {
  it('propagates rejection from createComponent and createAgregado so editors keep drafts open', async () => {
    const { deps } = makeDeps({
      saveCatalog: async () => {
        throw new Error('409 duplicate code');
      },
    });
    const store = createCatalogStore({ deps });
    store.getState().setCatalog(seedCatalog());

    await expect(
      store.getState().createComponent({
        code: 'COM-NEW',
        name: 'Nueva puerta',
        placement: 'puerta',
        lengthMm: 717,
        widthMm: 396,
        thicknessMm: 18,
        lengthFormula: '',
        widthFormula: '',
        xFormula: '',
        yFormula: '',
        zFormula: '',
        rotateX: null,
        rotateY: null,
        rotateZ: null,
        edgeL1: true,
        edgeL2: false,
        edgeW1: false,
        edgeW2: false,
        optionRoles: 'FRENTE',
        notes: '',
        active: true,
      }),
    ).rejects.toThrow('409 duplicate code');

    const agregado: Agregado = {
      id: 'agr-new-test',
      code: 'AGR-NEW',
      name: 'Agregado test',
      components: [],
      hardwareLines: [],
    };
    await expect(store.getState().createAgregado(agregado)).rejects.toThrow('409 duplicate code');
  });
});

describe('#1511 — borrado de categorías y muebles: servidor primero bajo If-Match', () => {
  type Family = {
    readonly name: string;
    readonly path: string;
    readonly listKey: 'categories' | 'materialCategories' | 'hardwareCategories' | 'ambientCategories';
    readonly childKey?: 'modules' | 'materials' | 'hardware' | 'ambientMaterials';
    readonly run: (store: ReturnType<typeof createCatalogStore>, id: string) => Promise<void>;
  };
  const families: readonly Family[] = [
    { name: 'muebles (categorías)', path: 'categories', listKey: 'categories', childKey: 'modules', run: (s, id) => s.getState().deleteCategory(id) },
    { name: 'tableros', path: 'material-categories', listKey: 'materialCategories', childKey: 'materials', run: (s, id) => s.getState().deleteMaterialCategory(id) },
    { name: 'herrajes', path: 'hardware-categories', listKey: 'hardwareCategories', childKey: 'hardware', run: (s, id) => s.getState().deleteHardwareCategory(id) },
    { name: 'ambiente', path: 'ambient-categories', listKey: 'ambientCategories', run: (s, id) => s.getState().deleteAmbientCategory(id) },
  ];
  const CAT_ID = 'cat-1511';

  function authStore(fetchImpl: ReturnType<typeof vi.fn<typeof fetch>>) {
    const made = makeDeps({
      getSession: () => 'auth',
      getAuthToken: () => 'jwt-xyz',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    useWorkspaceStore.setState({ session: 'auth' });
    return { store: createCatalogStore({ deps: made.deps }), ...made };
  }

  function seedWithCategory(store: ReturnType<typeof createCatalogStore>, family: Family): string | undefined {
    const cat = seedCatalog();
    const node = { id: CAT_ID, name: 'Categoría 1511', parentId: undefined, sortOrder: 0 };
    let childId: string | undefined;
    const next: Record<string, unknown> = { ...cat, [family.listKey]: [node] };
    if (family.childKey) {
      const list = (cat[family.childKey] ?? []) as ReadonlyArray<{ id: string; categoryId?: string }>;
      const first = list[0];
      if (first) {
        childId = first.id;
        next[family.childKey] = [{ ...first, categoryId: CAT_ID }, ...list.slice(1)];
      }
    }
    store.getState().setCatalog(next as unknown as Catalog);
    return childId;
  }

  for (const family of families) {
    it(`${family.name}: DELETE con la versión del servidor y recién después se quita de la pantalla`, async () => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ id: CAT_ID, version: 3 }), {
            status: 200,
            headers: { ETag: '"v3"', 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      const { store, toasts } = authStore(fetchImpl);
      const childId = seedWithCategory(store, family);

      await family.run(store, CAT_ID);

      expect(fetchImpl).toHaveBeenNthCalledWith(
        2,
        `http://test/api/catalog/${family.path}/${CAT_ID}`,
        expect.objectContaining({ method: 'DELETE', headers: expect.objectContaining({ 'If-Match': '"v3"' }) }),
      );
      const catalog = store.getState().catalog as unknown as Record<string, ReadonlyArray<{ id: string; categoryId?: string }>>;
      expect((catalog[family.listKey] ?? []).some((c) => c.id === CAT_ID)).toBe(false);
      if (family.childKey && childId) {
        expect(catalog[family.childKey]!.find((c) => c.id === childId)?.categoryId).toBeUndefined();
      }
      expect(toasts.at(-1)).toMatchObject({ type: 'info', message: 'Categoría eliminada' });
    });

    it(`${family.name}: si el servidor rechaza (412) la categoría sigue en pantalla y nada se guarda`, async () => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ id: CAT_ID, version: 3 }), {
            status: 200,
            headers: { ETag: '"v3"', 'Content-Type': 'application/json' },
          }),
        )
        .mockResolvedValueOnce(new Response('{"message":"stale"}', { status: 412 }));
      const { store, saved, toasts } = authStore(fetchImpl);
      const childId = seedWithCategory(store, family);

      await family.run(store, CAT_ID);

      const catalog = store.getState().catalog as unknown as Record<string, ReadonlyArray<{ id: string; categoryId?: string }>>;
      expect((catalog[family.listKey] ?? []).some((c) => c.id === CAT_ID)).toBe(true);
      if (family.childKey && childId) {
        expect(catalog[family.childKey]!.find((c) => c.id === childId)?.categoryId).toBe(CAT_ID);
      }
      expect(saved).toHaveLength(0);
      expect(toasts.at(-1)).toMatchObject({
        type: 'error',
        message: 'El elemento cambió en el servidor. Recargá la página antes de eliminarlo.',
      });
    });
  }

  it('un guardado ya encolado (renombrar) llega al servidor ANTES del DELETE', async () => {
    const order: string[] = [];
    let releaseSave!: () => void;
    const saveGate = new Promise<void>((r) => { releaseSave = r; });
    const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => {
      order.push(init?.method ?? 'GET');
      return init?.method === 'DELETE'
        ? new Response(null, { status: 204 })
        : new Response('{}', { status: 200, headers: { ETag: '"v2"' } });
    });
    const made = makeDeps({
      getSession: () => 'auth',
      getAuthToken: () => 'jwt-xyz',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      saveCatalog: async () => {
        order.push('save:start');
        await saveGate;
        order.push('save:end');
      },
    });
    useWorkspaceStore.setState({ session: 'auth' });
    const store = createCatalogStore({ deps: made.deps });
    store.getState().setCatalog({
      ...seedCatalog(),
      materialCategories: [{ id: CAT_ID, name: 'Vieja', sortOrder: 0 }],
    } as Catalog);

    // A rename is queued and still saving when the user deletes.
    void store.getState().updateMaterialCategory(CAT_ID, { name: 'Renombrada', parentId: '', sortOrder: '0' });
    const deleting = store.getState().deleteMaterialCategory(CAT_ID);
    await Promise.resolve();
    expect(order).not.toContain('DELETE');
    releaseSave();
    await deleting;

    expect(order.indexOf('save:end')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('DELETE')).toBeGreaterThan(order.indexOf('save:end'));
    expect(store.getState().catalog!.materialCategories!.some((c) => c.id === CAT_ID)).toBe(false);
  });

  it('mueble: un DELETE fallido no lo quita de la pantalla ni avisa que se eliminó', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ version: 2 }), {
          status: 200,
          headers: { ETag: '"v2"', 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(new Response('{"message":"boom"}', { status: 500 }));
    const { store, saved, toasts } = authStore(fetchImpl);
    const cat = seedCatalog();
    store.getState().setCatalog(cat);
    const target = cat.modules[0]!;
    const onDeleted = vi.fn();

    await store.getState().deleteModule(target.id, onDeleted);

    expect(store.getState().catalog!.modules.some((m) => m.id === target.id)).toBe(true);
    expect(onDeleted).not.toHaveBeenCalled();
    expect(saved).toHaveLength(0);
    expect(toasts.at(-1)?.type).toBe('error');
  });

  it('mueble: borrado correcto llama al callback y lo quita', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ version: 2 }), { status: 200, headers: { ETag: '"v2"' } }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const { store } = authStore(fetchImpl);
    const cat = seedCatalog();
    store.getState().setCatalog(cat);
    const target = cat.modules[0]!;
    const onDeleted = vi.fn();

    await store.getState().deleteModule(target.id, onDeleted);

    expect(store.getState().catalog!.modules.some((m) => m.id === target.id)).toBe(false);
    expect(onDeleted).toHaveBeenCalledWith(target.id);
  });
});

describe('#1659 — estructuras/agregados servidor primero y grupo de opciones sin falso 412', () => {
  function authStore(fetchImpl: ReturnType<typeof vi.fn<typeof fetch>>, extra: Partial<CatalogStoreDeps> = {}) {
    const made = makeDeps({
      getSession: () => 'auth',
      getAuthToken: () => 'jwt-xyz',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      ...extra,
    });
    useWorkspaceStore.setState({ session: 'auth' });
    return { store: createCatalogStore({ deps: made.deps }), ...made };
  }
  const probeThen = (deleteRes: Response) =>
    vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{}', { status: 200, headers: { ETag: '"v4"' } }))
      .mockResolvedValueOnce(deleteRes);

  for (const kind of ['structure', 'agregado'] as const) {
    const listKey = kind === 'structure' ? 'structures' : 'agregados';
    const path = kind === 'structure' ? 'structures' : 'agregados';
    const run = (store: ReturnType<typeof createCatalogStore>, id: string) =>
      kind === 'structure' ? store.getState().deleteStructure(id) : store.getState().deleteAgregado(id);
    const seed = (store: ReturnType<typeof createCatalogStore>): string => {
      const cat = seedCatalog();
      const list = (cat[listKey] ?? []) as ReadonlyArray<{ id: string }>;
      const item = list[0] ?? ({ id: `${kind}-1659` } as { id: string });
      const next = { ...cat, [listKey]: list.length ? list : [item] } as unknown as Catalog;
      store.getState().setCatalog(next);
      return item.id;
    };

    it(`${kind}: un DELETE rechazado deja el elemento en pantalla, sin guardar ni avisar éxito`, async () => {
      const fetchImpl = probeThen(new Response('{"message":"en uso"}', { status: 409 }));
      const { store, saved, toasts } = authStore(fetchImpl);
      const id = seed(store);

      await run(store, id);

      const list = (store.getState().catalog as unknown as Record<string, ReadonlyArray<{ id: string }>>)[listKey] ?? [];
      expect(list.some((x) => x.id === id)).toBe(true);
      expect(saved).toHaveLength(0);
      expect(toasts.at(-1)?.type).toBe('error');
    });

    it(`${kind}: borrado correcto con If-Match y recién después se quita`, async () => {
      const fetchImpl = probeThen(new Response(null, { status: 204 }));
      const { store } = authStore(fetchImpl);
      const id = seed(store);

      await run(store, id);

      expect(fetchImpl).toHaveBeenNthCalledWith(
        2,
        `http://test/api/catalog/${path}/${id}`,
        expect.objectContaining({ method: 'DELETE', headers: expect.objectContaining({ 'If-Match': '"v4"' }) }),
      );
      const list = (store.getState().catalog as unknown as Record<string, ReadonlyArray<{ id: string }>>)[listKey] ?? [];
      expect(list.some((x) => x.id === id)).toBe(false);
    });
  }

  it('grupo de opciones: usa la versión confirmada por el servidor (caché del repositorio), no la del dominio', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 204 }));
    const known = new Map<string, number>();
    const { store } = authStore(fetchImpl, { getKnownEntityVersion: (family, id) => known.get(`${family}:${id}`) });
    const cat = seedCatalog();
    const group = { ...cat.optionGroups[0]!, version: 1 };
    store.getState().setCatalog({ ...cat, optionGroups: [group, ...cat.optionGroups.slice(1)] });
    // An edit in this session was saved: the repository now knows v2; the
    // domain copy still says v1.
    known.set(`option-groups:${group.id}`, 2);

    await store.getState().deleteOptionGroup(group.id);

    expect(fetchImpl).toHaveBeenCalledWith(
      `http://test/api/catalog/option-groups/${group.id}`,
      expect.objectContaining({ method: 'DELETE', headers: expect.objectContaining({ 'If-Match': '"v2"' }) }),
    );
    expect(store.getState().catalog!.optionGroups.some((g) => g.id === group.id)).toBe(false);
  });

  it('grupo de opciones: la versión se lee DESPUÉS de que aterrice el guardado encolado', async () => {
    let releaseSave!: () => void;
    const saveGate = new Promise<void>((r) => { releaseSave = r; });
    const known = new Map<string, number>();
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
    const cat = seedCatalog();
    const group = { ...cat.optionGroups[0]!, version: 1 };
    known.set(`option-groups:${group.id}`, 1);
    const { store } = authStore(fetchImpl, {
      getKnownEntityVersion: (family, id) => known.get(`${family}:${id}`),
      saveCatalog: async () => {
        await saveGate;
        known.set(`option-groups:${group.id}`, 2); // the save bumped it
      },
    });
    store.getState().setCatalog({ ...cat, optionGroups: [group, ...cat.optionGroups.slice(1)] });

    void store.getState().updateOptionGroup(group.id, {
      code: group.code,
      name: `${group.name} editado`,
      kind: group.kind,
      required: group.required,
      optionIds: [...group.optionIds],
      kitHardwareId: group.kitHardwareId ?? '',
    });
    const deleting = store.getState().deleteOptionGroup(group.id);
    await Promise.resolve();
    expect(fetchImpl).not.toHaveBeenCalled();
    releaseSave();
    await deleting;

    expect(fetchImpl).toHaveBeenCalledWith(
      `http://test/api/catalog/option-groups/${group.id}`,
      expect.objectContaining({ method: 'DELETE', headers: expect.objectContaining({ 'If-Match': '"v2"' }) }),
    );
  });

  it('grupo de opciones: si la sesión no conoce la versión (invalidada), consulta la vigente en vez de mandar la vieja del dominio', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{}', { status: 200, headers: { ETag: '"v5"' } }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const { store } = authStore(fetchImpl, { getKnownEntityVersion: () => undefined });
    const cat = seedCatalog();
    const group = { ...cat.optionGroups[0]!, version: 1 };
    store.getState().setCatalog({ ...cat, optionGroups: [group, ...cat.optionGroups.slice(1)] });

    await store.getState().deleteOptionGroup(group.id);

    expect(fetchImpl).toHaveBeenNthCalledWith(1, `http://test/api/catalog/option-groups/${group.id}`, expect.objectContaining({ method: 'GET' }));
    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      `http://test/api/catalog/option-groups/${group.id}`,
      expect.objectContaining({ method: 'DELETE', headers: expect.objectContaining({ 'If-Match': '"v5"' }) }),
    );
  });

  it('el rechazo por estar en uso (409) lo dice, sin prometer que «reaparece»', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{}', { status: 200, headers: { ETag: '"v4"' } }))
      .mockResolvedValueOnce(new Response('{"message":"agregado in use"}', { status: 409 }));
    const { store, toasts } = authStore(fetchImpl);
    const cat = seedCatalog();
    const id = (cat.agregados ?? [])[0]?.id ?? 'agr-1659';
    if (!(cat.agregados ?? []).length) store.getState().setCatalog({ ...cat, agregados: [{ id } as never] });
    else store.getState().setCatalog(cat);

    await store.getState().deleteAgregado(id);

    expect(toasts.at(-1)).toMatchObject({
      type: 'error',
      message: 'No se puede eliminar: está en uso. Quitalo de donde se usa y probá de nuevo.',
    });
  });

  it('grupo de opciones: un cambio de OTRA sesión sigue dando 412 y el grupo queda', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('{"message":"stale"}', { status: 412 }));
    const { store, toasts } = authStore(fetchImpl, { getKnownEntityVersion: () => 2 });
    const cat = seedCatalog();
    const group = { ...cat.optionGroups[0]!, version: 2 };
    store.getState().setCatalog({ ...cat, optionGroups: [group, ...cat.optionGroups.slice(1)] });

    await store.getState().deleteOptionGroup(group.id);

    expect(store.getState().catalog!.optionGroups.some((g) => g.id === group.id)).toBe(true);
    expect(toasts.at(-1)).toMatchObject({
      type: 'error',
      message: 'El elemento cambió en el servidor. Recargá la página antes de eliminarlo.',
    });
  });
});

describe('#1615 — eliminar herraje físicamente', () => {
  function authStore(fetchImpl: ReturnType<typeof vi.fn<typeof fetch>>, extra: Partial<CatalogStoreDeps> = {}) {
    const made = makeDeps({ getSession: () => 'auth', getAuthToken: () => 'jwt', fetchImpl: fetchImpl as unknown as typeof fetch, ...extra });
    useWorkspaceStore.setState({ session: 'auth' });
    return { store: createCatalogStore({ deps: made.deps }), ...made };
  }
  function seedWithKit(store: ReturnType<typeof createCatalogStore>) {
    const cat = seedCatalog();
    const kit = { ...cat.hardware[0]!, id: 'hw-kit-1615', code: 'KIT-1615' };
    const part = { ...cat.hardware[0]!, id: 'hw-part-1615', code: 'PART-1615', kitHardwareId: kit.id };
    const group = { ...cat.optionGroups[0]!, id: 'og-1615', optionIds: [kit.id, part.id, 'otro'] };
    store.getState().setCatalog({ ...cat, hardware: [...cat.hardware, kit, part], optionGroups: [group, ...cat.optionGroups.slice(1)] });
    return { kit, part, group };
  }

  it('con partes: DELETE ?deleteParts=true, quita kit + partes y las membresías, y olvida la versión de los grupos tocados', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{}', { status: 200, headers: { ETag: '"v2"' } }))
      .mockResolvedValueOnce(new Response('{"deleted_ids":[]}', { status: 200 }));
    const forgotten: Array<[string, readonly string[]]> = [];
    const { store, toasts } = authStore(fetchImpl, { forgetEntityVersions: (family, ids) => forgotten.push([family, ids]) });
    const { kit, part, group } = seedWithKit(store);

    await store.getState().deleteHardware(kit.id, { deleteParts: true });

    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      `http://test/api/catalog/hardware/${kit.id}?deleteParts=true`,
      expect.objectContaining({ method: 'DELETE', headers: expect.objectContaining({ 'If-Match': '"v2"' }) }),
    );
    const catalog = store.getState().catalog!;
    expect(catalog.hardware.some((h) => h.id === kit.id || h.id === part.id)).toBe(false);
    expect(catalog.optionGroups.find((g) => g.id === group.id)!.optionIds).toEqual(['otro']);
    expect(forgotten).toEqual([['option-groups', [group.id]]]);
    expect(toasts.at(-1)).toMatchObject({ type: 'info', message: 'Herraje y 1 parte(s) eliminados' });
  });

  it('en uso (409): muestra el motivo del servidor y no toca nada', async () => {
    const message = 'herraje en uso: el herraje KIT-1615 está en uso en 2 ubicaciones en componentes; quitá o reasigná esas referencias antes de eliminarlo';
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{}', { status: 200, headers: { ETag: '"v2"' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'CONFLICT', message, details: { reason: 'in_use' } }), { status: 409 }));
    const { store, saved, toasts } = authStore(fetchImpl);
    const { kit } = seedWithKit(store);

    await store.getState().deleteHardware(kit.id);

    expect(store.getState().catalog!.hardware.some((h) => h.id === kit.id)).toBe(true);
    expect(saved).toHaveLength(0);
    expect(toasts.at(-1)).toMatchObject({ type: 'error', message });
  });
});
