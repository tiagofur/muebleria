/**
 * #1670 PS-7 — where a <PlanSheet> gets its scene from. The app provides one
 * hook (PlanSceneSourceProvider) that reads the plan scene for a request —
 * the draft (designRevisionId null) or an exact revision — keyed by its own
 * session. UI components never fetch: they ask this source, and without a
 * provider they show the plan as unavailable instead of guessing.
 */
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { PlanSceneInput, PlanVariant } from '@granete/domain';
import { PlanSheet, type PlanSheetState } from './PlanSheet';

export interface PlanSceneRequest {
  readonly projectId: string;
  /** null = the draft (Venta); otherwise the exact pinned revision. */
  readonly designRevisionId: string | null;
}

/** A React hook supplied by the app (same identity per session). */
export type UsePlanSceneState = (request: PlanSceneRequest | null) => PlanSheetState | null;

/** #1673 PS-10 — the app's PDF export of a scene shown by a connected sheet. */
export type ExportPlanPdf = (request: PlanSceneRequest & { readonly scene: PlanSceneInput; readonly variant: PlanVariant; readonly pinnedLabel?: string }) => Promise<void>;

interface PlanSceneSource {
  readonly usePlanScene: UsePlanSceneState;
  readonly exportPlanPdf?: ExportPlanPdf;
}

const PlanSceneSourceContext = createContext<PlanSceneSource | null>(null);

export function PlanSceneSourceProvider({
  usePlanScene,
  exportPlanPdf,
  children,
}: {
  readonly usePlanScene: UsePlanSceneState;
  readonly exportPlanPdf?: ExportPlanPdf;
  readonly children: ReactNode;
}): ReactNode {
  const value = useMemo(() => ({ usePlanScene, exportPlanPdf }), [usePlanScene, exportPlanPdf]);
  return <PlanSceneSourceContext.Provider value={value}>{children}</PlanSceneSourceContext.Provider>;
}

const useNoPlanScene: UsePlanSceneState = () => null;

/** The state of a request through the app's source (null without a provider). */
export function usePlanSceneState(request: PlanSceneRequest | null): PlanSheetState | null {
  const useSource = useContext(PlanSceneSourceContext)?.usePlanScene ?? useNoPlanScene;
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
  const exportPlanPdf = useContext(PlanSceneSourceContext)?.exportPlanPdf;
  if (!state) {
    return (
      <p className="plan-sheet__unavailable" data-testid={`${testId ?? 'plan-sheet'}-unavailable`}>
        El plano no está disponible acá.
      </p>
    );
  }
  return (
    <PlanSheet
      state={state}
      variant={variant}
      pinnedLabel={pinnedLabel}
      spaceId={spaceId}
      onExportPdf={exportPlanPdf ? (scene) => exportPlanPdf({ projectId, designRevisionId, scene, variant, pinnedLabel }) : undefined}
      data-testid={testId}
    />
  );
}
