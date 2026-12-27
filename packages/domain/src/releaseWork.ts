/**
 * Control over the WORK of one exact ProductionRelease (#741).
 *
 * READ-ONLY mirror of the server projection `release_work`: the server owns
 * every rule (who decides, what is blocked, when it can resume) and rejects
 * the commands of a stopped work whatever the client shows. Stopping the
 * work is neither cancelling the deal (`Project.commercialStatus`) nor
 * revoking the release, which stays immutable and readable.
 */

import { releaseAuthorityOf } from './releaseAuthority';
import type { Project } from './types';

export type ReleaseWorkStatus = 'active' | 'suspended' | 'cancelled';
export type ReleaseWorkAction = 'suspend' | 'resume' | 'cancel';

/** Limit of a decision's reason; parity with Go ReleaseWorkReasonMaxLength. */
export const RELEASE_WORK_REASON_MAX_LENGTH = 500;

export interface ReleaseWorkDecisionSummary {
  readonly action: ReleaseWorkAction;
  readonly version: number;
  readonly reason: string;
  readonly decidedBy: string;
  readonly decidedByName: string;
  readonly decidedAt: string;
}

/** State of the release that owns the obra's work right now. */
export interface ReleaseWorkState {
  readonly releaseId: string;
  readonly releaseNumber: number;
  readonly status: ReleaseWorkStatus;
  readonly version: number;
  readonly lastDecision?: ReleaseWorkDecisionSummary;
}

export type StoppedReleaseWork = ReleaseWorkState & {
  readonly status: 'suspended' | 'cancelled';
};

export const RELEASE_WORK_STATUS_LABELS_ES: Readonly<Record<ReleaseWorkStatus, string>> = {
  active: 'Trabajo activo',
  suspended: 'Trabajo suspendido',
  cancelled: 'Trabajo cancelado',
};

/** The obra's work when it is suspended or cancelled; `undefined` otherwise. */
export function stoppedReleaseWorkOf(
  project: Pick<Project, 'releaseWork'>,
): StoppedReleaseWork | undefined {
  const work = project.releaseWork;
  if (!work || work.status === 'active') return undefined;
  return work as StoppedReleaseWork;
}

/**
 * The stopped work, only when it is the work of the CURRENT authority. An
 * older release's stopped work never hides the preparation of the new one.
 */
export function stoppedAuthorityWorkOf(project: Project): StoppedReleaseWork | undefined {
  const stopped = stoppedReleaseWorkOf(project);
  if (!stopped) return undefined;
  return releaseAuthorityOf(project)?.releaseId === stopped.releaseId ? stopped : undefined;
}
