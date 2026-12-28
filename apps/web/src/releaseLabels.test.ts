import { beforeEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import type { Project } from '@granete/domain';
import {
  RELEASE_LABELS_PROJECT_ID,
  RELEASE_LABELS_RELEASE_ID as P1,
  plantillaCatalogWithModules,
  plantillaProject,
  releaseLabelsFixture,
} from '@granete/domain/fixtures';
import { GraneteNetworkError } from '@granete/storage';
import type { ReleaseLabelsData, ReleaseLabelsSource } from '@granete/ui';
import { useExportHandlers, type ExportHandlersDeps } from './exports/useExportHandlers';
import { createReleaseLabelsSource, loadPackLabels, recordPackLabels } from './releaseLabels';

// #682 — the browser prints what the release froze, and only with a receipt.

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

const content = releaseLabelsFixture() as unknown as ReleaseLabelsData;
const released: Project = {
  ...plantillaProject,
  resolvedProductionRelease: { source: 'canonical', releaseId: P1, releaseNumber: 1 },
};

function sourceMock() {
  return {
    load: vi.fn<ReleaseLabelsSource['load']>(async () => content),
    recordPrint: vi.fn<ReleaseLabelsSource['recordPrint']>(async () => ({}) as never),
    buildPiecesPdf: vi.fn<ReleaseLabelsSource['buildPiecesPdf']>(async () => ({
      bytes: new Uint8Array([1]),
      fileName: 'etiquetas-lib-1.pdf',
    })),
    buildModulesPdf: vi.fn<ReleaseLabelsSource['buildModulesPdf']>(),
    deliver: vi.fn<ReleaseLabelsSource['deliver']>(async () => undefined),
  };
}

function handlers(project: Project, source: ReleaseLabelsSource | undefined) {
  const deps = {
    projects: [project],
    selectedProject: project,
    catalog: plantillaCatalogWithModules,
    customers: [],
    toast: state.ui.toast,
    recordProductionExport: vi.fn(),
    stampEngineeringGeneration: vi.fn(),
    releaseLabelsFor: () => source,
  } as unknown as ExportHandlersDeps;
  return { h: useExportHandlers(deps) };
}

async function deliveredPack(): Promise<JSZip> {
  expect(state.deliver).toHaveBeenCalledTimes(1);
  return JSZip.loadAsync(state.deliver.mock.calls[0]![0]);
}

describe('createReleaseLabelsSource (#682)', () => {
  const project = { id: RELEASE_LABELS_PROJECT_ID, name: 'Nombre actual' };

  it('el PDF lleva el número de liberación en el archivo', async () => {
    const source = createReleaseLabelsSource({ client: {} as never, token: 't', project });
    const file = await source.buildPiecesPdf(content, []).catch((err: Error) => err);
    expect(file).toBeInstanceOf(Error); // nothing to print is never an empty file
    const { releaseModuleLabels } = await import('@granete/domain');
    const built = await source.buildModulesPdf(content, releaseModuleLabels(content, project.id));
    expect(built.fileName).toMatch(/-lib-1\.pdf$/);
  });

  it('no acepta el contenido de otra liberación y explica la falta de red', async () => {
    const wire = { demand: { release_id: 'otra', units: [] } };
    const client = {
      getProjectProductionReleaseLabels: vi
        .fn()
        .mockResolvedValueOnce(wire)
        .mockRejectedValueOnce(new GraneteNetworkError(new TypeError('fetch failed'))),
      recordProjectProductionReleaseLabelPrint: vi.fn(),
    };
    const source = createReleaseLabelsSource({ client: client as never, token: 't', project });
    await expect(source.load(P1)).rejects.toThrow('no corresponden a la liberación');
    await expect(source.load(P1)).rejects.toThrow('No hay conexión con el servidor');
  });
});

describe('etiquetas del pack de producción (#682)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('cada obra lleva las suyas o dice por qué no las lleva', async () => {
    const source = sourceMock();
    expect(await loadPackLabels({ ...plantillaProject, hasDigitalThreadContext: false }, source)).toBeUndefined();
    expect(await loadPackLabels({ ...plantillaProject, hasDigitalThreadContext: true }, source)).toMatchObject({
      kind: 'omitted',
    });
    expect(await loadPackLabels(released, undefined)).toMatchObject({ kind: 'omitted' });
    source.load.mockRejectedValueOnce(new Error('liberación sin etiquetas'));
    expect(await loadPackLabels(released, source)).toEqual({
      kind: 'omitted',
      reason: 'etiquetas (liberación sin etiquetas)',
    });
    const labels = await loadPackLabels(released, source);
    if (labels?.kind !== 'release') throw new Error('expected frozen labels');
    expect(await recordPackLabels(source, labels, ['pieces', 'modules'])).toEqual([]);
    expect(source.recordPrint.mock.calls.map(([id, print]) => [id, print.kind, print.format, print.label_ids.length])).toEqual([
      [P1, 'pieces', 'pack', 6],
      [P1, 'modules', 'pack', 2],
    ]);
  });

  it('lleva las etiquetas congeladas con su registro', async () => {
    const source = sourceMock();
    const { h } = handlers(released, source);
    await h.handleExportProductionPack(released.id);
    const zip = await deliveredPack();
    const zplName = Object.keys(zip.files).find((name) => name.endsWith('.zpl'))!;
    const zpl = await zip.file(zplName)!.async('string');
    expect(zpl.match(/\^XA/g)).toHaveLength(6);
    expect(zpl).toContain('Lib. #1 | Diseño R3');
    expect(source.recordPrint).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(state.ui.toast.mock.calls)).not.toContain('sin: etiquetas');
  });

  it('sin registro el pack sale sin etiquetas y lo dice', async () => {
    const source = sourceMock();
    source.recordPrint.mockRejectedValue(new Error('sin red'));
    const { h } = handlers(released, source);
    await h.handleExportProductionPack(released.id);
    const zip = await deliveredPack();
    expect(Object.keys(zip.files).filter((name) => name.startsWith('etiquetas'))).toEqual([]);
    expect(JSON.stringify(state.ui.toast.mock.calls)).toContain(
      'etiquetas de piezas (no se pudo registrar su impresión), etiquetas de muebles (no se pudo registrar su impresión)',
    );
  });

  it('si falla solo un registro, salen las etiquetas del otro', async () => {
    const source = sourceMock();
    source.recordPrint.mockImplementation(async (_id, print) => {
      if (print.kind === 'modules') throw new Error('sin red');
      return {} as never;
    });
    const { h } = handlers(released, source);
    await h.handleExportProductionPack(released.id);
    const names = Object.keys((await deliveredPack()).files).filter((name) => name.startsWith('etiquetas'));
    expect(names.some((name) => name.endsWith('.zpl'))).toBe(true);
    expect(names.filter((name) => name.startsWith('etiquetas_muebles'))).toEqual([]);
  });
});

describe('PDF de etiquetas de pieza desde una liberación (#682)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('usa la liberación exacta y no entrega sin registro', async () => {
    const source = sourceMock();
    const { h } = handlers(released, source);
    await h.handleExportPieceLabels(released.id);
    expect(source.load).toHaveBeenCalledWith(P1);
    expect(source.recordPrint.mock.calls[0]![1]).toMatchObject({ kind: 'pieces', format: 'pdf' });
    const deliveries = () => state.deliver.mock.calls.length + source.deliver.mock.calls.length;
    expect(deliveries()).toBe(1);

    source.recordPrint.mockRejectedValue(new Error('sin red'));
    await h.handleExportPieceLabels(released.id);
    expect(deliveries()).toBe(1);
  });
});
