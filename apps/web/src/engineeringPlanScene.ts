/**
 * #1668 PS-5 (ADR-0011) — the plan of the EXACT pinned production release:
 * the plan scene of its design revision (never latest, never the draft),
 * mapped onto the <PlanSheet> states. Fetched only once the release context
 * is verified, keyed by session/project/release like the frozen demand.
 */
import { useQuery, type QueryKey } from '@tanstack/react-query';
import { GraneteApiClient, GraneteApiError, GraneteNetworkError, PlanSceneContractError, type PlanScene } from '@granete/storage';
import type { PlanSceneRequest, PlanSheetState, UsePlanSceneState } from '@granete/ui';

export function engineeringPlanSceneQueryKey(scope: readonly unknown[], projectId: string, designRevisionId: string): QueryKey {
  return [...scope, 'projects', projectId, 'plan-scene', designRevisionId];
}

/** The pin of the release: its design revision and whether a newer one exists. */
export interface EngineeringPlanPin {
  readonly designRevisionId: string;
  /** The design's current revision (release staleness); null = unknown. */
  readonly currentDesignRevisionId: string | null;
}

/** Maps a failed plan read onto the sheet's distinct states. */
export function planSheetErrorState(error: unknown, retry: () => void): PlanSheetState {
  if (error instanceof GraneteNetworkError) return { status: 'error', offline: true, onRetry: retry };
  if (error instanceof PlanSceneContractError) return { status: 'inconsistent', issues: error.issues };
  if (error instanceof GraneteApiError && error.status === 409) {
    const issues = error.payload.details?.planSceneIssues;
    if (Array.isArray(issues) && issues.every((code) => typeof code === 'string')) {
      return { status: 'inconsistent', issues: issues as string[] };
    }
  }
  return { status: 'error', onRetry: retry };
}

/** The ready state of a pinned scene: stale when the design moved on. */
export function planSheetReadyState(scene: PlanScene, pin: EngineeringPlanPin): PlanSheetState {
  return {
    status: 'ready',
    scene,
    warnings: scene.warnings.map((warning) => ({ code: warning.code, message: warning.message })),
    stale: pin.currentDesignRevisionId !== null && pin.currentDesignRevisionId !== pin.designRevisionId,
  };
}

/**
 * #1670 PS-7 — the app's plan scene source for every <ConnectedPlanSheet>
 * (Venta draft, Instalación pinned): one hook per session. The draft key is
 * «draft» and a pinned key carries the exact revision, so a session or a
 * revision change never serves another plan.
 */
export function planSceneQueryKey(scope: readonly unknown[], request: PlanSceneRequest | null): QueryKey {
  return [...scope, 'projects', request?.projectId ?? 'none', 'plan-scene', request?.designRevisionId ?? 'draft'];
}

/** Reads one plan scene (draft or exact revision) through the client. */
export function fetchPlanScene(baseUrl: string, token: string, request: PlanSceneRequest, signal?: AbortSignal): Promise<PlanScene> {
  return new GraneteApiClient(baseUrl).getPinnedPlanScene(token, request.projectId, request.designRevisionId, signal);
}

export function makeUsePlanScene(baseUrl: string, token: string | null, scope: readonly unknown[]): UsePlanSceneState {
  return function usePlanScene(request: PlanSceneRequest | null): PlanSheetState | null {
    const query = useQuery({
      queryKey: planSceneQueryKey(scope, request),
      queryFn: ({ signal }) => fetchPlanScene(baseUrl, token as string, request as PlanSceneRequest, signal),
      enabled: Boolean(token && request),
      retry: false,
    });
    if (!token || !request) return null;
    const retry = (): void => void query.refetch();
    if (query.isPending) return { status: 'loading' };
    if (query.isError || !query.data) return planSheetErrorState(query.error, retry);
    if ((query.data.designRevisionId ?? null) !== request.designRevisionId) return { status: 'inconsistent', issues: ['REVISION_PIN_MISMATCH'] };
    return {
      status: 'ready',
      scene: query.data,
      warnings: query.data.warnings.map((warning) => ({ code: warning.code, message: warning.message })),
    };
  };
}

export function useEngineeringPlanScene(args: {
  readonly baseUrl: string;
  readonly token: string | null;
  readonly projectId: string | null;
  readonly pin: EngineeringPlanPin | null;
  readonly queryKey: QueryKey;
}): PlanSheetState | null {
  const designRevisionId = args.pin?.designRevisionId ?? null;
  const query = useQuery({
    queryKey: args.queryKey,
    queryFn: ({ signal }) =>
      new GraneteApiClient(args.baseUrl).getPinnedPlanScene(args.token as string, args.projectId as string, designRevisionId as string, signal),
    enabled: Boolean(args.token && args.projectId && designRevisionId),
    retry: false,
  });
  if (!args.token || !args.projectId || !args.pin) return null;
  const retry = (): void => void query.refetch();
  if (query.isPending) return { status: 'loading' };
  if (query.isError || !query.data) return planSheetErrorState(query.error, retry);
  // Defensive pin check: the scene must be the revision that was asked for.
  if (query.data.designRevisionId !== args.pin.designRevisionId) return { status: 'inconsistent', issues: ['REVISION_PIN_MISMATCH'] };
  return planSheetReadyState(query.data, args.pin);
}
