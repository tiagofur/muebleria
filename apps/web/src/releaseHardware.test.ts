import { beforeEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import type { Project, ReleaseHardwareView } from '@granete/domain';
import { plantillaCatalogWithModules as catalog, plantillaProject } from '@granete/domain/fixtures';
import { useExportHandlers, type ExportHandlersDeps } from './exports/useExportHandlers';
import {
  createReleaseHardwareLoader,
  hardwareTabOf,
  loadProjectHardware,
  type ReleaseHardwareLoader,
} from './releaseHardware';

// #1990 — the workshop reads the hardware its release bought, or why it cannot.

const state = vi.hoisted(() => ({
  deliver: vi.fn(async (_bytes: Uint8Array, _fileName: string) => 'downloaded' as const),
  ui: { setExportBusy: vi.fn(), setExportErrors: vi.fn(), toast: vi.fn() },
}));

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useCallback: (callback: unknown) => callback,
}));
vi.mock('./stores/uiStore', () => ({
  useUiStore: (selector: (value: typeof state.ui) => unknown) => selector(state.ui),
  getUiStoreState: () => state.ui,
}));
vi.mock('./exportOptimizer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./exportOptimizer')>()),
  deliverExcelFile: state.deliver,
}));

const only = catalog.hardware[0]!;
const view: ReleaseHardwareView = {
  releaseId: 'P1',
  releaseNumber: 1,
  units: [{ furnitureInstanceId: 'u1', projectItemId: plantillaProject.items[0]!.id, lines: [{ hardwareId: only.id, quantity: 77 }] }],
  purchase: [{ hardwareId: only.id, quantity: 77 }],
};
const released: Project = {
  ...plantillaProject,
  resolvedProductionRelease: { source: 'canonical', releaseId: 'P1', releaseNumber: 1 },
};

function handlers(project: Project, load: ReleaseHardwareLoader | undefined) {
  return useExportHandlers({
    projects: [project], selectedProject: project, catalog, customers: [], toast: state.ui.toast,
    recordProductionExport: vi.fn(), stampEngineeringGeneration: vi.fn(),
    releaseHardwareFor: () => load,
  } as unknown as ExportHandlersDeps);
}

describe('herrajes de la obra (#1990)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('cada obra lee los suyos o dice por qué no', async () => {
    const load = vi.fn(async () => view);
    expect(await loadProjectHardware(released, load)).toEqual({ kind: 'release', release: view });
    expect(load).toHaveBeenCalledWith('P1');
    expect(await loadProjectHardware({ ...plantillaProject, hasDigitalThreadContext: false }, load)).toEqual({ kind: 'live' });
    expect(await loadProjectHardware({ ...plantillaProject, hasDigitalThreadContext: true }, load)).toMatchObject({
      kind: 'unavailable', reason: expect.stringContaining('al liberar la obra'),
    });
    expect(await loadProjectHardware(released, undefined)).toMatchObject({ kind: 'unavailable' });
  });

  it('la pestaña muestra lo liberado, y nunca la receta viva si falla la lectura', () => {
    expect(hardwareTabOf(released, catalog, { kind: 'release', release: view }).rows).toMatchObject([
      { hardwareId: only.id, quantity: 77 },
    ]);
    expect(hardwareTabOf(released, catalog, { kind: 'unavailable', reason: 'Sin conexión' })).toEqual({
      rows: null, error: 'Sin conexión',
    });
    expect(hardwareTabOf(released, catalog, null)).toEqual({ rows: null, error: null });
  });

  it('no acepta los herrajes de otra liberación', async () => {
    const client = { getProjectProductionReleaseHardware: vi.fn(async () => ({ release_id: 'otra', release_number: 1, units: [], purchase: [] })) };
    const load = createReleaseHardwareLoader({ client, token: 't', projectId: 'p' });
    await expect(load('P1')).rejects.toThrow('no corresponden a la liberación');
  });

  it('exporta lo liberado y no entrega archivo si no se puede leer', async () => {
    await handlers(released, async () => view).handleExportHardwareList(released.id);
    const book = await JSZip.loadAsync(state.deliver.mock.calls[0]![0]);
    expect(await book.file('xl/worksheets/sheet1.xml')!.async('string')).toContain('77');
    state.deliver.mockClear();
    const failing = handlers(released, async () => { throw new Error('Sin conexión'); });
    await failing.handleExportHardwareList(released.id);
    await failing.handleExportAssemblySheets(released.id);
    expect(state.deliver).not.toHaveBeenCalled();
    expect(state.ui.toast).toHaveBeenCalledWith({ type: 'error', message: 'Sin conexión' });
  });

  it('el pack sale sin herrajes ni hojas de armado y lo dice', async () => {
    await handlers(released, async () => { throw new Error('Sin conexión'); }).handleExportProductionPack(released.id);
    const files = Object.keys((await JSZip.loadAsync(state.deliver.mock.calls[0]![0])).files);
    expect(files.some((name) => /^(herrajes|armado)_/.test(name))).toBe(false);
    expect(JSON.stringify(state.ui.toast.mock.calls)).toContain('lista de herrajes (Sin conexión)');
  });
});
