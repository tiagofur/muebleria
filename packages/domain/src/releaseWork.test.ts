import { describe, expect, it } from 'vitest';
import { fabricationFlowOf } from './fabricationFlow';
import { roleCanCancelReleaseWork } from './rbac';
import {
  stoppedAuthorityWorkOf,
  stoppedReleaseWorkOf,
  type ReleaseWorkState,
} from './releaseWork';
import type { Project } from './types';

function obra(work?: Partial<ReleaseWorkState>, overrides: Partial<Project> = {}): Project {
  return {
    id: 'p1',
    status: 'accepted',
    items: [],
    resolvedProductionRelease: {
      source: 'canonical',
      releaseId: 'rel-2',
      releaseNumber: 2,
      designRevisionNumber: 2,
      manufacturingFingerprint: 'fp-2',
    },
    materialPlanning: {
      requirements: { releaseId: 'rel-2', bomFingerprint: 'fp-2', lines: [] },
    },
    releaseWork: work
      ? { releaseId: 'rel-2', releaseNumber: 2, status: 'active', version: 1, ...work }
      : undefined,
    ...overrides,
  } as unknown as Project;
}

const authorized = { materialsRelease: { releasedBy: 'u1', releasedAt: '2026-09-06T10:00:00Z' } };
const progress = {
  partInstances: [{ id: 'part-1', requiredOperations: [{ status: 'completed' }] }],
} as unknown as Partial<Project>;

function flowOf(project: Project, phase: 'pending' | 'completed' = 'completed') {
  const result = fabricationFlowOf(project, { kind: 'phase', phase });
  if (result.kind !== 'flow') throw new Error('expected a flow');
  const production = result.flow.steps.find((s) => s.id === 'production')!;
  return { nextAction: result.flow.nextAction, production };
}

describe('trabajo de la liberación (#741)', () => {
  it('sólo un trabajo suspendido o cancelado cuenta como detenido', () => {
    expect(stoppedReleaseWorkOf(obra())).toBeUndefined();
    expect(stoppedReleaseWorkOf(obra({ status: 'active' }))).toBeUndefined();
    expect(stoppedReleaseWorkOf(obra({ status: 'suspended' }))?.status).toBe('suspended');
    expect(stoppedReleaseWorkOf(obra({ status: 'cancelled' }))?.status).toBe('cancelled');
  });

  it('el trabajo detenido de otra liberación no es el de la autoridad', () => {
    expect(stoppedAuthorityWorkOf(obra({ status: 'suspended' }))?.releaseId).toBe('rel-2');
    expect(
      stoppedAuthorityWorkOf(obra({ status: 'suspended', releaseId: 'rel-1', releaseNumber: 1 })),
    ).toBeUndefined();
  });

  it('suspendido: sin próxima acción y Producción lo dice, aunque todo esté listo', () => {
    expect(flowOf(obra({ status: 'suspended' }), 'pending').nextAction).toBeNull();
    const { production, nextAction } = flowOf(obra({ status: 'suspended' }, authorized));
    expect(nextAction).toBeNull();
    expect(production).toMatchObject({ status: 'pending', label: 'Producción suspendida' });
  });

  it('reanudado: vuelve a mostrar el paso real', () => {
    expect(flowOf(obra({ status: 'active', version: 3 }, authorized)).production).toMatchObject({
      status: 'current',
      label: 'Listo para producción',
    });
  });

  it('cancelado con avance: nunca se muestra como «En producción»', () => {
    expect(flowOf(obra({ status: 'cancelled' }, { ...authorized, ...progress })).production.label).toBe(
      'Producción cancelada',
    );
  });

  it('la liberación nueva sigue preparándose con el trabajo anterior suspendido', () => {
    const older = { status: 'suspended', releaseId: 'rel-1', releaseNumber: 1 } as const;
    expect(flowOf(obra(older), 'pending').nextAction).toBe('start-engineering');
    // …pero no puede producir hasta que se decida sobre el anterior.
    expect(flowOf(obra(older, authorized)).production.label).toBe('Producción suspendida');
  });

  it('el trabajo anterior cancelado sin avance no frena a la liberación nueva', () => {
    const older = { status: 'cancelled', releaseId: 'rel-1', releaseNumber: 1 } as const;
    expect(flowOf(obra(older, authorized)).production.label).toBe('Listo para producción');
    expect(flowOf(obra(older, { ...authorized, ...progress })).production.label).toBe(
      'Producción cancelada',
    );
  });

  it('cancelar es de administración y gerencia de producción', () => {
    expect(roleCanCancelReleaseWork('admin')).toBe(true);
    expect(roleCanCancelReleaseWork('gerente_produccion')).toBe(true);
    expect(roleCanCancelReleaseWork('ingeniero')).toBe(false);
    expect(roleCanCancelReleaseWork('produccion')).toBe(false);
    expect(roleCanCancelReleaseWork(undefined)).toBe(false);
  });
});
