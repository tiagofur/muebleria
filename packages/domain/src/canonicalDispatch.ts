/**
 * What the warehouse still owes an obra with a canonical ProductionRelease
 * (#1895): its lists carry the quantities frozen by that exact release, and the
 * obra stays in the warehouse until every one of them was handed over.
 */

import { warehouseQuantity, type MaterialRequirementLine } from './materialPlanning';
import { materialEvidenceCorrelatesWithRelease } from './processStage';
import { PICKING_MATERIALS, type PickingMaterial, type PickingStatus, type ProjectPickingState } from './purchasing';
import { projectIsCancelled, releaseAuthorityOf } from './releaseAuthority';
import { stoppedAuthorityWorkOf } from './releaseWork';
import type { Project } from './types';

export type CanonicalDispatchStage =
  /** Material not authorized yet; its lists can already leave. */
  | 'preparing'
  /** Authorized, with lists still in the warehouse. */
  | 'pending'
  /** Authorized and every list handed over. */
  | 'complete'
  /** Lists handed over for requirements that are not this release's. */
  | 'superseded';

export interface CanonicalDispatchList {
  readonly material: PickingMaterial;
  readonly status: PickingStatus;
  /** Frozen quantities as the warehouse hands them over; empty when `superseded`. */
  readonly lines: readonly MaterialRequirementLine[];
}

export interface CanonicalDispatch {
  readonly stage: CanonicalDispatchStage;
  /** Exact release a dispatch command must name. */
  readonly releaseId: string;
  readonly releaseNumber?: number;
  readonly designRevisionNumber?: number;
  /** Only the lists this obra needs. */
  readonly lists: readonly CanonicalDispatchList[];
  /**
   * Released before the reservation lasted until dispatch: its material may
   * have left without a record and the balance corrected by hand.
   */
  readonly unrecorded: boolean;
}

/**
 * Engineering ended for the exact release, but its material list was never
 * calculated (#1965): without it the obra has nothing to reserve or dispatch.
 */
export function awaitsMaterialRequirements(project: Project): boolean {
  const authority = releaseAuthorityOf(project);
  if (projectIsCancelled(project) || authority?.source !== 'canonical' || stoppedAuthorityWorkOf(project)) return false;
  const engineering = project.releaseEngineering;
  return engineering?.status === 'completed'
    && engineering.releaseId === authority.releaseId
    && !materialEvidenceCorrelatesWithRelease(project.materialPlanning?.requirements, authority);
}

/** `undefined` = nothing for the warehouse to dispatch or to undo here. */
export function canonicalDispatchOf(
  project: Project,
  pickingStates: readonly ProjectPickingState[],
): CanonicalDispatch | undefined {
  const authority = releaseAuthorityOf(project);
  if (project.cancelledAt || authority?.source !== 'canonical') return undefined;
  const dispatched = new Set(
    pickingStates
      .filter((pick) => pick.projectId === project.id && pick.status === 'despachado')
      .map((pick) => pick.material),
  );
  const base = {
    releaseId: authority.releaseId,
    releaseNumber: authority.releaseNumber,
    designRevisionNumber: authority.designRevisionNumber,
  };
  const planning = project.materialPlanning;
  const linesOf = (material: PickingMaterial): readonly MaterialRequirementLine[] =>
    (planning?.requirements?.lines ?? [])
      .filter((line) => line.kind === material)
      .map((line) => ({ ...line, quantity: warehouseQuantity(line.quantity) }));
  if (!materialEvidenceCorrelatesWithRelease(planning?.requirements, authority)) {
    if (dispatched.size === 0) return undefined;
    return {
      ...base,
      stage: 'superseded',
      unrecorded: false,
      lists: PICKING_MATERIALS.filter((m) => dispatched.has(m)).map((material) => ({ material, status: 'despachado', lines: [] })),
    };
  }
  // #741: a cancelled work dispatches nothing more and its reservations were
  // freed; what already left stays reachable to be unmarked.
  if (stoppedAuthorityWorkOf(project)?.status === 'cancelled') {
    if (dispatched.size === 0) return undefined;
    return {
      ...base,
      stage: 'complete',
      unrecorded: false,
      lists: PICKING_MATERIALS.filter((m) => dispatched.has(m)).map((material) => ({
        material,
        status: 'despachado',
        lines: linesOf(material),
      })),
    };
  }
  const lists = PICKING_MATERIALS.map((material): CanonicalDispatchList => ({
    material,
    status: dispatched.has(material) ? 'despachado' : 'pendiente',
    lines: linesOf(material),
  })).filter((list) => list.lines.length > 0);
  const stage = !project.materialsRelease
    ? 'preparing'
    : lists.some((list) => list.status !== 'despachado') ? 'pending' : 'complete';
  return {
    ...base,
    stage,
    lists,
    unrecorded: stage === 'pending' && (planning?.reservations.some((r) => r.status === 'released') ?? false),
  };
}
