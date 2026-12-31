import { describe, expect, it } from 'vitest';

import { awaitsMaterialRequirements, canonicalDispatchOf } from './canonicalDispatch';
import type { PickingMaterial } from './purchasing';
import type { Project } from './types';

const at = '2026-12-26T10:00:00Z';

function obra(over: Partial<Project> = {}, releaseId = 'P1', status: 'active' | 'released' = 'active'): Project {
  return {
    id: 'o1', name: 'Obra', status: 'accepted', items: [],
    resolvedProductionRelease: { source: 'canonical', releaseId: 'P1', releaseNumber: 3, designRevisionNumber: 2 },
    materialPlanning: {
      id: 'mp', projectId: 'o1', createdAt: at,
      requirements: {
        releaseId, derivedAt: at,
        lines: [
          { kind: 'tableros', materialId: 't', quantity: 7 },
          { kind: 'herrajes', materialId: 'h', quantity: 4 },
        ],
      },
      reservations: [{ id: 'r', kind: 'tableros', materialId: 't', quantity: 7, status, reservedAt: at }],
    },
    ...over,
  } as unknown as Project;
}
const out = (...materials: PickingMaterial[]) =>
  materials.map((material) => ({ projectId: 'o1', material, status: 'despachado' as const }));
const released = { materialsRelease: { releasedAt: at, releasedBy: 'u' } };

describe('canonicalDispatchOf (#1895)', () => {
  it('lists only what the release froze, with its exact identity', () => {
    const view = canonicalDispatchOf(obra(), []);
    expect(view).toMatchObject({ stage: 'preparing', releaseId: 'P1', releaseNumber: 3, designRevisionNumber: 2, unrecorded: false });
    expect(view?.lists.map((l) => [l.material, l.status, l.lines[0]?.quantity])).toEqual([
      ['herrajes', 'pendiente', 4], ['tableros', 'pendiente', 7],
    ]);
  });

  it('a released obra is pending until its last needed list leaves, and again when one is unmarked', () => {
    expect(canonicalDispatchOf(obra(released), [])?.stage).toBe('pending');
    expect(canonicalDispatchOf(obra(released), out('tableros'))?.stage).toBe('pending');
    expect(canonicalDispatchOf(obra(released), out('tableros', 'herrajes'))?.stage).toBe('complete');
    expect(canonicalDispatchOf(obra(), out('tableros', 'herrajes'))?.stage).toBe('preparing');
  });

  it('flags an obra released before the rule, only while something is pending', () => {
    expect(canonicalDispatchOf(obra(released, 'P1', 'released'), [])?.unrecorded).toBe(true);
    expect(canonicalDispatchOf(obra(released, 'P1', 'released'), out('tableros', 'herrajes'))?.unrecorded).toBe(false);
  });

  it('un trabajo cancelado no espera despacho ni acusa salidas sin registrar (#741)', () => {
    const cancelled = {
      ...released,
      releaseWork: { releaseId: 'P1', releaseNumber: 3, status: 'cancelled' as const, version: 2 },
    };
    expect(canonicalDispatchOf(obra(cancelled, 'P1', 'released'), [])).toBeUndefined();
    expect(canonicalDispatchOf(obra(cancelled, 'P1', 'released'), out('tableros'))).toMatchObject({
      stage: 'complete', unrecorded: false, lists: [{ material: 'tableros', status: 'despachado' }],
    });
  });

  it('lists handed over for other requirements stay reachable to be unmarked', () => {
    expect(canonicalDispatchOf(obra({}, 'P0'), [])).toBeUndefined();
    expect(canonicalDispatchOf(obra({}, 'P0'), out('cintillas'))).toMatchObject({
      stage: 'superseded', lists: [{ material: 'cintillas', status: 'despachado', lines: [] }],
    });
  });

  it('ignores cancelled obras, legacy releases and other obras’ lists', () => {
    expect(canonicalDispatchOf(obra({ cancelledAt: at }), out('tableros'))).toBeUndefined();
    expect(canonicalDispatchOf(obra({ resolvedProductionRelease: { source: 'legacy', releaseId: 'P1' } }), [])).toBeUndefined();
    const other = [{ projectId: 'o2', material: 'tableros' as const, status: 'despachado' as const }];
    expect(canonicalDispatchOf(obra(), other)?.lists.every((l) => l.status === 'pendiente')).toBe(true);
  });
});

describe('awaitsMaterialRequirements (#1965)', () => {
  const engineering = (status: 'in_progress' | 'completed', releaseId = 'P1') =>
    ({ releaseEngineering: { releaseId, status, startedBy: 'u', startedAt: at, version: 2 } }) as Partial<Project>;
  const without = { materialPlanning: undefined };

  it('starts when Engineering ends and stops once the list of that release exists', () => {
    expect(awaitsMaterialRequirements(obra({ ...without, ...engineering('completed') }))).toBe(true);
    expect(awaitsMaterialRequirements(obra(engineering('completed')))).toBe(false);
    expect(awaitsMaterialRequirements(obra({ ...without, ...engineering('completed'), commercialStatus: 'cancelled' }))).toBe(false);
  });

  it('a list or an Engineering of another release does not count', () => {
    expect(awaitsMaterialRequirements(obra(engineering('completed'), 'P0'))).toBe(true);
    expect(awaitsMaterialRequirements(obra({ ...without, ...engineering('completed', 'P0') }))).toBe(false);
  });

  it('never asks for it before Engineering ends, nor for stopped, cancelled or unreleased obras', () => {
    expect(awaitsMaterialRequirements(obra({ ...without, ...engineering('in_progress') }))).toBe(false);
    expect(awaitsMaterialRequirements(obra(without))).toBe(false);
    expect(awaitsMaterialRequirements(obra({ ...without, ...engineering('completed'), cancelledAt: at }))).toBe(false);
    expect(awaitsMaterialRequirements(obra({ ...without, ...engineering('completed'), resolvedProductionRelease: undefined }))).toBe(false);
    expect(awaitsMaterialRequirements(obra({
      ...without, ...engineering('completed'),
      releaseWork: { releaseId: 'P1', releaseNumber: 3, status: 'suspended', version: 2 },
    }))).toBe(false);
  });
});
