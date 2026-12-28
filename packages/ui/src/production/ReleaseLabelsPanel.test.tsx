/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Project } from '@granete/domain';
import {
  RELEASE_LABELS_PROJECT_ID as PROJECT,
  RELEASE_LABELS_RELEASE_ID as P1,
  releaseLabelsFixture,
} from '@granete/domain/fixtures';
import type { RecordReleaseLabelPrintRequest, ReleaseLabelPrint } from '@granete/storage';
import {
  WorkshopLabelsTab,
  type ReleaseLabelsData,
  type ReleaseLabelsSource,
  type WorkshopLabelsTabProps,
} from './ReleaseLabelsPanel';

const P2 = '11111111-1111-4111-8111-222222222222';

afterEach(cleanup);

function obra(over: Partial<Project> = {}): Project {
  return {
    id: PROJECT,
    name: 'Nombre actual',
    customerId: 'c1',
    currency: 'MXN',
    marginFactor: 1.35,
    laborFixedCost: 0,
    status: 'accepted',
    items: [],
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
    resolvedProductionRelease: { source: 'canonical', releaseId: P2, releaseNumber: 2 },
    ...over,
  } as Project;
}

function receipt(number: number, print: RecordReleaseLabelPrintRequest): ReleaseLabelPrint {
  return {
    print_number: number,
    kind: print.kind,
    format: print.format,
    label_count: print.label_ids.length,
    reprinted_count: 0,
    state: 'current',
    content_sha256: 'sha256-content',
    printed_at: '2026-12-27T18:00:00Z',
    printed_by_name: 'Ana',
  };
}

function content(releaseId: string, over: Partial<ReleaseLabelsData> = {}): ReleaseLabelsData {
  const number = releaseId === P1 ? 1 : 2;
  return {
    ...releaseLabelsFixture({ releaseId, releaseNumber: number }),
    state: number === 1 ? 'superseded' : 'current',
    current_release_number: 2,
    work_status: 'active',
    releases: [
      { release_id: P2, release_number: 2 },
      { release_id: P1, release_number: 1 },
    ],
    prints: [],
    ...over,
  } as unknown as ReleaseLabelsData;
}

type SourceMocks = { [K in keyof ReleaseLabelsSource]: Mock<ReleaseLabelsSource[K]> };

function harness(over: Partial<SourceMocks> = {}, props: Partial<WorkshopLabelsTabProps> = {}) {
  const steps: string[] = [];
  const source = {
    load: vi.fn<ReleaseLabelsSource['load']>(async (releaseId) => content(releaseId)),
    recordPrint: vi.fn<ReleaseLabelsSource['recordPrint']>(async (_id, print) => {
      steps.push('receipt');
      return receipt(1, print);
    }),
    buildPiecesPdf: vi.fn(async () => {
      steps.push('build');
      return { bytes: new Uint8Array([1]), fileName: 'e.pdf' };
    }),
    buildModulesPdf: vi.fn(async () => ({ bytes: new Uint8Array([2]), fileName: 'm.pdf' })),
    deliver: vi.fn(async () => {
      steps.push('deliver');
    }),
    ...over,
  };
  const onDownloadZpl = vi.fn(() => {
    steps.push('zpl');
  });
  render(
    <WorkshopLabelsTab
      project={obra()}
      labels={[]}
      onDownloadZpl={onDownloadZpl}
      releaseLabels={source}
      {...props}
    />,
  );
  return { source, steps, onDownloadZpl, user: userEvent.setup() };
}

describe('WorkshopLabelsTab (#682)', () => {
  it('muestra lo que congeló la liberación vigente, no los datos actuales', async () => {
    const { source } = harness();
    await screen.findByTestId('release-labels');
    expect(source.load).toHaveBeenCalledWith(P2, expect.anything());
    expect(screen.getByTestId('release-labels-detail').textContent).toContain('Diseño R3');
    expect(screen.getByTestId('prod-labels-lineage').textContent).toBe('1-P01 · Lib. #2 · Diseño R3 · CNC');
    expect(screen.getByTestId('prod-labels-count').textContent).toContain('6');
    // Every label is one physical piece already: nothing to multiply.
    expect(screen.queryByTestId('prod-labels-per-unit')).toBeNull();
    expect(screen.queryByTestId('release-labels-superseded')).toBeNull();
  });

  it('registra la impresión antes de entregar el PDF y la suma al historial', async () => {
    const { source, steps, user } = harness();
    await user.click(await screen.findByTestId('prod-labels-download-pdf'));
    await waitFor(() => expect(steps).toEqual(['build', 'receipt', 'deliver']));
    const [releaseId, print] = source.recordPrint.mock.calls[0]!;
    expect(releaseId).toBe(P2);
    expect(print).toMatchObject({ kind: 'pieces', format: 'pdf' });
    expect(new Set(print.label_ids).size).toBe(6);
    const row = await screen.findByTestId('release-labels-print-1');
    expect(within(row).getByText('Ana')).toBeTruthy();
    expect(row.textContent).toContain('Piezas: 6');
  });

  it('el .zpl también sale solo con su registro', async () => {
    const { source, steps, user } = harness();
    await user.click(await screen.findByTestId('prod-labels-download-zpl'));
    await waitFor(() => expect(steps).toEqual(['receipt', 'zpl']));
    expect(source.recordPrint.mock.calls[0]![1].format).toBe('zpl');
  });

  it('si el registro falla no se entrega nada y se dice por qué', async () => {
    const failing = vi.fn<ReleaseLabelsSource['recordPrint']>(async () => {
      throw new Error('No hay conexión con el servidor.');
    });
    const { source, onDownloadZpl, user } = harness({ recordPrint: failing });
    await user.click(await screen.findByTestId('prod-labels-download-pdf'));
    expect((await screen.findByTestId('release-labels-pdf-error')).textContent).toContain(
      'No hay conexión',
    );
    expect(source.deliver).not.toHaveBeenCalled();
    await user.click(screen.getByTestId('prod-labels-download-zpl'));
    expect((await screen.findByTestId('prod-labels-print-feedback')).textContent).toContain(
      'No hay conexión',
    );
    expect(onDownloadZpl).not.toHaveBeenCalled();
  });

  it('permite reimprimir una liberación reemplazada, avisando que no está vigente', async () => {
    const { source, user } = harness();
    await user.selectOptions(await screen.findByTestId('release-labels-select'), P1);
    expect((await screen.findByTestId('release-labels-superseded')).textContent).toContain(
      'La liberación #1 fue reemplazada por la #2',
    );
    await user.click(screen.getByTestId('prod-labels-download-pdf'));
    await waitFor(() => expect(source.recordPrint).toHaveBeenCalled());
    expect(source.recordPrint.mock.calls[0]![0]).toBe(P1);
  });

  it('avisa cuando el trabajo está suspendido', async () => {
    harness({ load: vi.fn<ReleaseLabelsSource['load']>(async (id) => content(id, { work_status: 'suspended' })) });
    expect((await screen.findByTestId('release-labels-stopped')).textContent).toContain(
      'escanearlas no hace avanzar',
    );
  });

  it('si otra liberación ya la reemplazó, el registro lo revela y la pantalla lo dice', async () => {
    let state = 'current';
    const load = vi.fn<ReleaseLabelsSource['load']>(async (id) =>
      content(id, { state } as Partial<ReleaseLabelsData>),
    );
    const recordPrint = vi.fn<ReleaseLabelsSource['recordPrint']>(async (_id, print) => {
      state = 'superseded';
      return { ...receipt(1, print), state: 'superseded' };
    });
    const { user } = harness({ load, recordPrint });
    await user.click(await screen.findByTestId('prod-labels-download-pdf'));
    expect(await screen.findByTestId('release-labels-superseded')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('un registro que llega tarde no aparece en el historial de otra liberación', async () => {
    let finish!: () => void;
    const recordPrint = vi.fn<ReleaseLabelsSource['recordPrint']>(
      (_id, print) => new Promise((resolve) => (finish = () => resolve(receipt(7, print)))),
    );
    const { source, user } = harness({ recordPrint });
    await user.click(await screen.findByTestId('prod-labels-download-pdf'));
    await waitFor(() => expect(recordPrint).toHaveBeenCalled());
    await user.selectOptions(screen.getByTestId('release-labels-select'), P1);
    await screen.findByTestId('release-labels-superseded');
    finish();
    await waitFor(() => expect(source.deliver).toHaveBeenCalled());
    expect(screen.queryByTestId('release-labels-print-7')).toBeNull();
  });

  it('un error de lectura se puede reintentar', async () => {
    const load = vi
      .fn<ReleaseLabelsSource['load']>()
      .mockRejectedValueOnce(new Error('Esta liberación no congeló sus etiquetas'))
      .mockImplementation(async (id) => content(id));
    const { user } = harness({ load });
    expect((await screen.findByTestId('release-labels-error')).textContent).toContain('no congeló');
    await user.click(screen.getByTestId('release-labels-retry'));
    expect(await screen.findByTestId('release-labels')).toBeTruthy();
  });

  it('sin liberación, sin acceso u obra anterior: cada caso lo dice', () => {
    harness({}, { project: obra({ resolvedProductionRelease: undefined, hasDigitalThreadContext: true }) });
    expect(screen.getByTestId('release-labels-blocked')).toBeTruthy();
    cleanup();
    harness({}, {
      project: obra({
        resolvedProductionRelease: undefined,
        hasDigitalThreadContext: true,
        organizationId: 'a',
        manufacturingOrganizationId: 'b',
      }),
    });
    expect(screen.getByTestId('release-labels-external').textContent).toContain('Otro taller fabrica');
    cleanup();
    harness({}, { releaseLabels: undefined });
    expect(screen.getByTestId('release-labels-unavailable')).toBeTruthy();
    cleanup();
    harness({}, { project: obra({ resolvedProductionRelease: undefined, hasDigitalThreadContext: false }) });
    expect(screen.getByTestId('release-labels-legacy')).toBeTruthy();
  });
});
