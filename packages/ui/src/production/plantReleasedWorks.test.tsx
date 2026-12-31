/**
 * @vitest-environment jsdom
 *
 * #1966 — the current flow never writes `Project.status`: every plant surface
 * must recognise the canonical release, and follow the physical units.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  deriveProjectStage,
  moduleLabelQrFields,
  moduleLabelQrPayload,
  releaseModuleLabels,
  type ModuleUnitStatus,
  type Project,
} from '@granete/domain';
import { RELEASE_LABELS_PROJECT_ID, releaseLabelsFixture } from '@granete/domain/fixtures';
import { EmbarquesProjectDetail } from './EmbarquesProjectDetail';
import { embarquesProjects } from './EmbarquesScreen';
import { fabricProjectCards } from './fabricProjectCards';
import { InstalacionesProjectDetail } from './InstalacionesProjectDetail';
import { instalacionesProjects } from './InstalacionesScreen';
import { PlantBoardScreen } from './PlantBoardScreen';
import { ProductionQueue } from './ProductionQueue';
import type { ReleaseLabelsData, ReleaseLabelsSource } from './ReleaseLabelsPanel';

vi.mock('../planSheet', () => ({ ConnectedPlanSheet: () => null }));
afterEach(cleanup);

const RELEASE = 'rel-1';

/** A work of the current flow: `status` stays draft for its whole life. */
function obra(id: string, over: Partial<Project> = {}): Project {
  return {
    id,
    name: `Obra ${id}`,
    customerId: 'c1',
    currency: 'MXN',
    marginFactor: 1.3,
    laborFixedCost: 0,
    status: 'draft',
    hasDigitalThreadContext: true,
    items: [{ id: `${id}-line`, moduleId: 'm1', quantity: 1, optionChoices: {} }],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z',
    ...over,
  } as Project;
}

const released = (over: Partial<Project> = {}): Partial<Project> => ({
  resolvedProductionRelease: { source: 'canonical', releaseId: RELEASE, releaseNumber: 1 } as Project['resolvedProductionRelease'],
  ...over,
});

function physical(status: ModuleUnitStatus, stage: 'queued' | 'completed' = 'completed'): Partial<Project> {
  return {
    materialsRelease: { releasedBy: 'a', releasedAt: '2026-12-02T00:00:00.000Z' } as Project['materialsRelease'],
    partInstances: [{
      id: 'part-1', projectItemId: 'inst-1', unitIndex: 1, partCode: 'P1', status: stage === 'queued' ? 'pending' : 'assembled',
      currentOperationIndex: 0, requiredOperations: [{ id: 'op', type: 'cut', sequence: 1, status: stage }],
    }],
    moduleUnits: [{ id: 'unit-1', projectItemId: 'inst-1', unitIndex: 1, status, productionRevision: RELEASE }],
  } as unknown as Partial<Project>;
}

const WORKS = [
  obra('liberada', released(physical('awaiting_parts', 'queued'))),
  obra('sin-liberar', { status: 'accepted' }),
  obra('cancelada', released({ cancelledAt: '2026-12-03T00:00:00.000Z', ...physical('loaded') })),
  // Así llega del servidor: sólo el estado comercial, sin fecha de cancelación.
  obra('cancelada-servidor', released({ commercialStatus: 'cancelled', ...physical('loaded') })),
  obra('anterior', { status: 'accepted', hasDigitalThreadContext: false }),
];

const QUEUE = {
  onOpenOrder: vi.fn(),
  onMarkProduced: vi.fn(),
  customerLabelFor: () => 'Cliente',
  salePriceFor: () => null,
};

describe('#1966 — obras del flujo actual en la planta', () => {
  it('Órdenes: la liberada y la anterior; ni la aceptada sin liberar ni la cancelada', () => {
    render(<ProductionQueue projects={WORKS} {...QUEUE} />);
    expect(screen.getByText('Obra liberada')).toBeTruthy();
    expect(screen.getByText('Obra anterior')).toBeTruthy();
    expect(screen.queryByText('Obra sin-liberar')).toBeNull();
    expect(screen.queryByText(/^Obra cancelada/)).toBeNull();
    expect(screen.queryByText('Borrador')).toBeNull();
    expect(screen.getByText('Liberada')).toBeTruthy();
  });

  it('dice quién la tiene mientras no puede cortarse', () => {
    render(<ProductionQueue projects={[obra('nueva', released())]} {...QUEUE} />);
    expect(screen.getByTestId('prod-signal-stage-nueva').textContent).toBe('En Ingeniería');
  });

  it('con piezas ya cortadas pasa a «Ya en producción» sin que nadie la tome', async () => {
    const user = userEvent.setup();
    render(<ProductionQueue projects={[obra('x', released(physical('awaiting_parts')))]} {...QUEUE} />);
    expect(screen.queryByText('Obra x')).toBeNull();
    await user.click(screen.getByText('Ya en producción'));
    expect(screen.getByText('Obra x')).toBeTruthy();
  });

  it('Estado de Planta y Producción usan la misma regla', () => {
    render(<PlantBoardScreen projects={WORKS} />);
    expect(screen.getByText('Obra liberada')).toBeTruthy();
    expect(screen.queryByText('Obra sin-liberar')).toBeNull();
    expect(screen.queryByText(/^Obra cancelada/)).toBeNull();

    const cards = fabricProjectCards({
      projects: WORKS, station: 'cutting', metricsByProject: {}, pickingStates: [], activeClaims: [],
    });
    expect(cards.map((card) => card.projectId)).toEqual(['liberada']);
  });

  it('Embarques e Instalaciones siguen a los muebles físicos, no al renglón', () => {
    const ids = (works: readonly { projectId: string }[]) => works.map((work) => work.projectId);
    const at = (status: ModuleUnitStatus) => [obra('x', released(physical(status)))];
    expect(ids(embarquesProjects(at('module_qc')))).toEqual([]);
    expect(ids(embarquesProjects(at('packaged')))).toEqual(['x']);
    expect(ids(instalacionesProjects(at('packaged')))).toEqual([]);
    expect(ids(instalacionesProjects(at('loaded')))).toEqual(['x']);
    expect(embarquesProjects(WORKS)).toEqual([]);
    expect(instalacionesProjects(WORKS)).toEqual([]);
  });

  it('la etapa de una obra liberada deja de ser comercial', () => {
    expect(deriveProjectStage(obra('x'))).not.toBe('engineering');
    expect(deriveProjectStage(obra('x', released()))).toBe('engineering');
  });
});

/** Obra whose units are the ones of the frozen labels fixture. */
function withFrozenUnits() {
  const content = releaseLabelsFixture() as unknown as ReleaseLabelsData;
  const labels = releaseModuleLabels(content, RELEASE_LABELS_PROJECT_ID);
  const source = { load: vi.fn(async () => content) } as unknown as ReleaseLabelsSource;
  const project = (statuses: readonly ModuleUnitStatus[]) => obra(RELEASE_LABELS_PROJECT_ID, {
    resolvedProductionRelease: { source: 'canonical', releaseId: content.demand.releaseId, releaseNumber: 1 } as Project['resolvedProductionRelease'],
    moduleUnits: labels.map((label, i) => ({
      id: label.moduleUnitId, projectItemId: `inst-${i}`, unitIndex: 1, status: statuses[i] ?? 'assembly', productionRevision: content.demand.releaseId,
    })) as unknown as Project['moduleUnits'],
  });
  return { labels, source, project };
}

describe('#1966 — cargar e instalar por mueble físico', () => {
  it('carga la unidad exacta, con su nombre congelado, y no ofrece volver atrás', async () => {
    const user = userEvent.setup();
    const { labels, source, project } = withFrozenUnits();
    const onSet = vi.fn();
    const [first, second] = labels as [typeof labels[0], typeof labels[0]];
    const view = render(
      <EmbarquesProjectDetail project={project(['packaged', 'assembly'])} modules={[]} releaseLabels={source} onSetFloorStatus={onSet} />,
    );
    const card = () => screen.getByTestId(`prod-dispatch-card-${first.moduleUnitId}`);
    await waitFor(() => expect(card().textContent).toContain(first.moduleName));
    expect(screen.queryByTestId(`prod-dispatch-mark-loaded-${second.moduleUnitId}`)).toBeNull();
    expect(screen.getByTestId(`prod-dispatch-card-${second.moduleUnitId}`).textContent).toContain('Todavía en el taller');
    await user.click(screen.getByTestId(`prod-dispatch-mark-loaded-${first.moduleUnitId}`));
    expect(onSet).toHaveBeenCalledExactlyOnceWith(first.moduleUnitId, 'loaded');

    view.rerender(
      <EmbarquesProjectDetail project={project(['loaded', 'loaded'])} modules={[]} releaseLabels={source} onSetFloorStatus={onSet} />,
    );
    expect(within(card()).queryByText(/Deshacer/)).toBeNull();
    expect(source.load).toHaveBeenCalledTimes(1);
  });

  it('el QR nombra la unidad: la embalada se carga y la que falta embalar se rechaza', async () => {
    const user = userEvent.setup();
    const { labels, project } = withFrozenUnits();
    const onSet = vi.fn();
    render(<EmbarquesProjectDetail project={project(['packaged', 'assembly'])} modules={[]} onSetFloorStatus={onSet} />);
    const scan = async (index: number) => {
      const input = screen.getByTestId('prod-dispatch-scan-input');
      await user.clear(input);
      await user.click(input);
      await user.paste(moduleLabelQrPayload(moduleLabelQrFields(labels[index]!)));
      await user.click(screen.getByTestId('prod-dispatch-scan-submit'));
    };
    await scan(1);
    expect(screen.getByTestId('prod-dispatch-scan-refused').textContent).toContain('todavía no está embalado');
    expect(onSet).not.toHaveBeenCalled();
    await scan(0);
    expect(onSet).toHaveBeenCalledExactlyOnceWith(labels[0]!.moduleUnitId, 'loaded');
  });

  it('instala la unidad cargada; sin acceso a la liberación la numera', async () => {
    const user = userEvent.setup();
    const { labels, project } = withFrozenUnits();
    const onAdvance = vi.fn();
    render(<InstalacionesProjectDetail project={project(['loaded', 'packaged'])} canAdvance onAdvance={onAdvance} />);
    const row = screen.getByTestId(`instalaciones-install-${labels[0]!.moduleUnitId}`);
    expect(row.textContent).toContain('Mueble 1');
    expect(screen.queryByTestId(`instalaciones-install-${labels[1]!.moduleUnitId}`)).toBeNull();
    await user.click(screen.getByTestId(`instalaciones-advance-${labels[0]!.moduleUnitId}`));
    expect(onAdvance).toHaveBeenCalledExactlyOnceWith(RELEASE_LABELS_PROJECT_ID, labels[0]!.moduleUnitId, 'installed');
    expect(screen.queryByTestId('instalaciones-undo')).toBeNull();
  });
});
