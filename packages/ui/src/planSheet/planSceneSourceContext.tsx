/**
 * #1670 PS-7 — where a <PlanSheet> gets its scene from. The app provides one
 * hook (PlanSceneSourceProvider) that reads the plan scene for a request —
 * the draft (designRevisionId null) or an exact revision — keyed by its own
 * session. UI components never fetch: they ask this source, and without a
 * provider they show the plan as unavailable instead of guessing.
 */
import { createContext, useContext, type ReactNode } from 'react';
import type { PlanVariant } from '@granete/domain';
import { PlanSheet, type PlanSheetState } from './PlanSheet';

export interface PlanSceneRequest {
  readonly projectId: string;
  /** null = the draft (Venta); otherwise the exact pinned revision. */
  readonly designRevisionId: string | null;
}

/** A React hook supplied by the app (same identity per session). */
export type UsePlanSceneState = (request: PlanSceneRequest | null) => PlanSheetState | null;

const PlanSceneSourceContext = createContext<UsePlanSceneState | null>(null);

export function PlanSceneSourceProvider({ usePlanScene, children }: { readonly usePlanScene: UsePlanSceneState; readonly children: ReactNode }): ReactNode {
  return <PlanSceneSourceContext.Provider value={usePlanScene}>{children}</PlanSceneSourceContext.Provider>;
}

const useNoPlanScene: UsePlanSceneState = () => null;

/** The state of a request through the app's source (null without a provider). */
export function usePlanSceneState(request: PlanSceneRequest | null): PlanSheetState | null {
  const useSource = useContext(PlanSceneSourceContext) ?? useNoPlanScene;
  return useSource(request);
}

export interface ConnectedPlanSheetProps {
  readonly projectId: string;
  readonly designRevisionId: string | null;
  readonly variant: PlanVariant;
  readonly pinnedLabel?: string;
  /** Controlled ambient (host tabs); see PlanSheetProps.spaceId. */
  readonly spaceId?: string;
  readonly 'data-testid'?: string;
}

/** A <PlanSheet> fed by the app's plan scene source. */
export function ConnectedPlanSheet({ projectId, designRevisionId, variant, pinnedLabel, spaceId, 'data-testid': testId }: ConnectedPlanSheetProps): ReactNode {
  const state = usePlanSceneState({ projectId, designRevisionId });
  if (!state) {
    return (
      <p className="plan-sheet__unavailable" data-testid={`${testId ?? 'plan-sheet'}-unavailable`}>
        El plano no está disponible acá.
      </p>
    );
  }
  return <PlanSheet state={state} variant={variant} pinnedLabel={pinnedLabel} spaceId={spaceId} data-testid={testId} />;
}
