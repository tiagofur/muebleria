import {
  GraneteApiClient,
  GraneteNetworkError,
  type ReleaseWork as GeneratedReleaseWork,
} from '@granete/storage';
import type { ReleaseWorkControls, ReleaseWorkDetailView } from '@granete/ui';

/**
 * #741 — suspend/resume/cancel of the work of ONE exact release through the
 * generated client. Only explicit user decisions write; the version read when
 * the decision was opened travels as If-Match, so a decision taken over a
 * stale state is refused and never retried silently.
 */

export function releaseWorkDetailFromApi(raw: GeneratedReleaseWork): ReleaseWorkDetailView {
  return {
    version: raw.version,
    commitments: raw.commitments.map((commitment) => ({
      kind: commitment.kind,
      count: commitment.count,
      releaseLinked: commitment.release_linked,
    })),
  };
}

/** The client's own errors are not in Spanish; the server's messages are. */
function readable(err: unknown): unknown {
  return err instanceof GraneteNetworkError
    ? new Error('No hay conexión con el servidor. Revisá la red y volvé a intentar.')
    : err;
}

export function createReleaseWorkControls(args: {
  readonly client: Pick<
    GraneteApiClient,
    'getProjectProductionReleaseWork' | 'decideProjectProductionReleaseWork'
  >;
  readonly token: string;
  readonly projectId: string;
  readonly releaseId: string;
  readonly canSuspend: boolean;
  readonly canCancel: boolean;
  /** Reload the read model that every surface shows. */
  readonly refresh: () => Promise<void>;
}): ReleaseWorkControls {
  const { client, token, projectId, releaseId } = args;
  return {
    canSuspend: args.canSuspend,
    canCancel: args.canCancel,
    loadDetail: async () => {
      try {
        const raw = await client.getProjectProductionReleaseWork(token, projectId, releaseId);
        if (raw.release_id !== releaseId) {
          throw new Error('El estado del trabajo no corresponde a la liberación solicitada');
        }
        return releaseWorkDetailFromApi(raw);
      } catch (err) {
        throw readable(err);
      }
    },
    decide: async ({ action, reason, version, acknowledgeCommitments }) => {
      try {
        await client.decideProjectProductionReleaseWork(token, projectId, releaseId, version, {
          action,
          ...(reason ? { reason } : {}),
          ...(acknowledgeCommitments ? { acknowledge_commitments: true } : {}),
        });
      } catch (err) {
        // A refusal usually means the state moved: show the current one.
        await args.refresh().catch(() => undefined);
        throw readable(err);
      }
      await args.refresh();
    },
  };
}
