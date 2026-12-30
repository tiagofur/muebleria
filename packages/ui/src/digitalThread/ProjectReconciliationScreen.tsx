import { isoDateInTimeZone } from '@granete/domain';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import {
  ArrowRightLeft,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  Factory,
  FileText,
  GitCompareArrows,
  History,
  Plus,
  RefreshCw,
  TriangleAlert,
} from 'lucide-react';
import {
  GraneteApiClient,
  GraneteApiError,
  type Design,
  type DesignRevision,
  type ManufacturingPreflightIssue,
  type ProductionRelease,
  type QuoteRevision,
  type QuoteRevisionDetail,
  type ReconciliationItem,
} from '@granete/storage';
import { EmptyState, PageHeader, PageLoading } from '../common';
import {
  AcceptQuoteModal,
  ApprovalPanel,
  CommandErrorAlert,
  PreflightPanel,
  QuoteLifecyclePanel,
  ReleaseHistoryList,
  FactoryReleasePanel,
  ReleasePanel,
  ReleaseReviewModal,
  RequoteReviewModal,
  describeCommandError,
  preflightIssuesFromError,
  quoteStatusLabelOf,
  type CommandErrorView,
  PriceRefreshModal,
  type PriceRefreshPreviewView,
} from './ReconciliationCommandPanels';
import {
  PREFLIGHT_STATUS_LABELS,
  RECONCILIATION_STATUS_LABELS,
  impactChips,
  formatQuoteRevisionLabel,
  formatDesignRevisionLabel,
  formatDifferencePath,
  formatDifferenceValue,
  findContextualRelease,
  isHistoricalComparison,
  isIncorporableChange,
} from './reconciliationWorkspace';
import { InstallationOrderPanel, installationOrdersQueryKey } from '../installationOrders';
import { ManufacturingOrderPanel, manufacturingOrdersQueryKey } from '../manufacturingOrders';
import { QuoteDiscountPanel, quoteDiscountsQueryKey } from '../quoteDiscounts';
import './digitalThread.css';

/**
 * #502 / WEB-DT-3 — Reconciliation, approval and exact ProductionRelease
 * workspace.
 *
 * Third visible React surface of the Digital Thread (#396 / #384). It chains
 * the explicit, auditable flow:
 *
 *   exact QuoteRevision → exact DesignRevision → authoritative reconciliation
 *   → explicit requote (new immutable draft) → authoritative preflight
 *   → exact DesignRevision approval → exact ProductionRelease → durable history.
 *
 * Authority contract:
 * - every classification, impact, blocker, count and verdict comes verbatim
 *   from the generated backend contracts (#393/#394/#466/#395); this screen
 *   never compares parameters or infers impact;
 * - every action sends exact revision IDs — never `latest`/`current`;
 * - success only renders after the authoritative response (no optimistic
 *   business success);
 * - an accepted QuoteRevision is never mutated: requote always creates a new
 *   draft revision;
 * - #499 SketchUp handoff and #503 machine evidence are deferred.
 */

export interface ProjectReconciliationContextState {
  readonly quoteRevisionId: string | null;
  readonly designId: string | null;
  readonly designRevisionId: string | null;
}

export interface ProjectReconciliationQueryKeys {
  readonly root: QueryKey;
  readonly quoteAuthority: QueryKey;
  /** Batch commercial summaries of the Cotizaciones list (#642 / 2A); tenant/session-scoped, project-independent. */
  readonly commercialSummaries: QueryKey;
  /** #455: discounts asked in the store, shared with the home screen. */
  readonly quoteDiscounts: QueryKey;
  /** #456: orders to the factory, shared with the home screen. */
  readonly manufacturingOrders: QueryKey;
  /** #457: who installs, shared with Instalaciones. */
  readonly installationOrders: QueryKey;
  readonly quoteRevisions: QueryKey;
  readonly designs: QueryKey;
  readonly designRevisions: (designId: string) => QueryKey;
  readonly reconciliation: (quoteRevisionId: string, designRevisionId: string) => QueryKey;
  readonly preflight: (designId: string, designRevisionId: string) => QueryKey;
  readonly productionReleases: QueryKey;
}

/**
 * Prefix of the live server prices (#1884); the project id follows it. Shared so
 * a quote change can refresh a price whose project `updatedAt` it does not touch.
 */
export const PROJECT_SERVER_ESTIMATES_QUERY_KEY = ['project-server-estimates'] as const;

export function projectReconciliationQueryKeys(
  scopeKey: readonly unknown[],
  projectId: string,
): ProjectReconciliationQueryKeys {
  const root: QueryKey = ['project-reconciliation', ...scopeKey, projectId];
  return {
    root,
    quoteAuthority: ['quote-revision-authority', ...scopeKey, projectId],
    commercialSummaries: ['project-commercial-summaries', ...scopeKey],
    quoteDiscounts: quoteDiscountsQueryKey(scopeKey),
    manufacturingOrders: manufacturingOrdersQueryKey(scopeKey),
    installationOrders: installationOrdersQueryKey(scopeKey),
    quoteRevisions: [...root, 'quote-revisions'],
    designs: [...root, 'designs'],
    designRevisions: (designId: string) => [...root, 'designs', designId, 'revisions'],
    // Each exact Q/R pair gets its own cache entry: Q1/R1, Q2/R1 and Q1/R2
    // never share reconciliation truth.
    reconciliation: (quoteRevisionId: string, designRevisionId: string) => [
      ...root,
      'reconciliation',
      quoteRevisionId,
      designRevisionId,
    ],
    preflight: (designId: string, designRevisionId: string) => [
      ...root,
      'designs',
      designId,
      'revisions',
      designRevisionId,
      'preflight',
    ],
    productionReleases: [...root, 'production-releases'],
  };
}

export interface ProjectReconciliationScreenProps {
  readonly baseUrl: string;
  readonly token: string;
  readonly projectId: string;
  readonly queryKeys: ProjectReconciliationQueryKeys;
  readonly initialContext?: ProjectReconciliationContextState | null;
  readonly onContextChange?: (context: ProjectReconciliationContextState) => void;
  readonly onBack?: () => void;
  readonly onOpenDesigns?: (context: { designId: string | null; revisionId: string | null }) => void;
  readonly onOpenFurnitureMatrix?: (context: {
    quoteRevisionId: string | null;
    designId: string | null;
    revisionId: string | null;
  }) => void;
  /**
   * Contextual exit after an exact ProductionRelease exists: opens the
   * factory order workspace. Wired only when the shell exposes it.
   */
  readonly onOpenInProduction?: (projectId: string) => void;
  /**
   * #738 — contextual MAIN exit after a release exists: opens Engineering
   * with the EXACT release the command returned (preparation available; the
   * release does not complete engineering by itself).
   */
  readonly onOpenInEngineering?: (projectId: string, releaseId: string) => void;
  /** Role hints (server remains the authority for every command). */
  readonly canRequote?: boolean;
  /** #1648: factory default quote validity (days), shown on drafts. */
  readonly quoteValidityDays?: number;
  /** #1648: factory IANA zone — "today" for validity is its calendar day. */
  readonly workshopTimeZone?: string;
  readonly canApprove?: boolean;
  readonly canRelease?: boolean;
  readonly canMutateQuote?: boolean;
  readonly canAcceptQuote?: boolean;
  /** #455: may approve or reject a discount asked by somebody else. */
  readonly canDecideDiscounts?: boolean;
  /** #456: a store that may give its accepted quote to a factory. */
  readonly canOrderFromFactory?: boolean;
  /** #457: our workshop, when it sold this project and the person chooses who installs it. */
  readonly installationAssignedBy?: string;
  /** #456: another workshop makes this project, so only that workshop releases it. */
  readonly manufacturedByFactory?: boolean;
}

function formatWhen(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('es-AR', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function ProjectReconciliationScreen({
  baseUrl,
  token,
  projectId,
  queryKeys,
  initialContext,
  onContextChange,
  onBack,
  onOpenDesigns,
  onOpenFurnitureMatrix,
  onOpenInProduction,
  onOpenInEngineering,
  canRequote = false,
  quoteValidityDays,
  workshopTimeZone,
  canApprove = false,
  canRelease = false,
  canMutateQuote = false,
  canAcceptQuote = false,
  canDecideDiscounts = false,
  canOrderFromFactory = false,
  installationAssignedBy,
  manufacturedByFactory = false,
}: ProjectReconciliationScreenProps): ReactNode {
  const queryClient = useQueryClient();
  const api = useMemo(() => new GraneteApiClient(baseUrl), [baseUrl]);

  const [quoteRevisionId, setQuoteRevisionId] = useState<string | null>(
    () => initialContext?.quoteRevisionId ?? null,
  );
  const [designId, setDesignId] = useState<string | null>(() => initialContext?.designId ?? null);
  const [designRevisionId, setDesignRevisionId] = useState<string | null>(
    () => initialContext?.designRevisionId ?? null,
  );

  // Commercial QuoteRevision lifecycle state (#571 / WEB-DT-4)
  const [createQuoteSubmitting, setCreateQuoteSubmitting] = useState(false);
  const [createQuoteError, setCreateQuoteError] = useState<CommandErrorView | null>(null);

  const [publishQuoteSubmitting, setPublishQuoteSubmitting] = useState(false);
  const [publishQuoteError, setPublishQuoteError] = useState<CommandErrorView | null>(null);

  const [acceptModalOpen, setAcceptModalOpen] = useState(false);
  const [acceptQuoteSubmitting, setAcceptQuoteSubmitting] = useState(false);
  const [acceptQuoteError, setAcceptQuoteError] = useState<CommandErrorView | null>(null);
  const [quoteLifecycleNotice, setQuoteLifecycleNotice] = useState<string | null>(null);

  // Requote flow state
  const [requoteOpen, setRequoteOpen] = useState(false);
  const [requoteSelected, setRequoteSelected] = useState<readonly string[]>([]);
  const [requoteSubmitting, setRequoteSubmitting] = useState(false);
  const [requoteError, setRequoteError] = useState<CommandErrorView | null>(null);
  const [requoteResult, setRequoteResult] = useState<{
    readonly quoteRevision: QuoteRevision;
    readonly sourceQuoteRevisionId: string;
    readonly sourceDesignRevisionId: string;
  } | null>(null);

  // Approval flow state
  const [approveSubmitting, setApproveSubmitting] = useState(false);
  const [approveError, setApproveError] = useState<CommandErrorView | null>(null);
  const [approveResult, setApproveResult] = useState<{ readonly revision: DesignRevision } | null>(null);

  // Release flow state
  const [releaseOpen, setReleaseOpen] = useState(false);
  const [releaseSubmitting, setReleaseSubmitting] = useState(false);
  const [releaseError, setReleaseError] = useState<CommandErrorView | null>(null);
  const [releasePreflightIssues, setReleasePreflightIssues] = useState<
    readonly ManufacturingPreflightIssue[]
  >([]);
  const [releaseResult, setReleaseResult] = useState<{ readonly release: ProductionRelease } | null>(null);

  const [showTechnicalAudit, setShowTechnicalAudit] = useState(false);

  const pinContext = (next: ProjectReconciliationContextState) => {
    setQuoteRevisionId(next.quoteRevisionId);
    setDesignId(next.designId);
    setDesignRevisionId(next.designRevisionId);
    onContextChange?.(next);
  };

  // ---- Read models -------------------------------------------------------------

  const quoteRevisionsQuery = useQuery({
    queryKey: queryKeys.quoteRevisions,
    queryFn: ({ signal }) => api.listProjectQuoteRevisions(token, projectId, signal),
  });
  const quoteRevisions: readonly QuoteRevisionDetail[] = quoteRevisionsQuery.data ?? [];

  const designsQuery = useQuery({
    queryKey: queryKeys.designs,
    queryFn: ({ signal }) => api.listProjectDesigns(token, projectId, signal),
  });
  const designs: readonly Design[] = designsQuery.data ?? [];

  const selectedDesign = useMemo(() => {
    if (!designId) return designs[0] ?? null;
    return designs.find((d) => d.id === designId) ?? null;
  }, [designs, designId]);
  const isInvalidExplicitDesign = Boolean(
    designId && designsQuery.isSuccess && designs.length > 0 && !selectedDesign,
  );
  const activeDesignId = selectedDesign?.id ?? null;

  const designRevisionsQuery = useQuery({
    queryKey: activeDesignId
      ? queryKeys.designRevisions(activeDesignId)
      : ['project-reconciliation', 'revisions', 'none'],
    queryFn: ({ signal }) => api.listDesignRevisions(token, activeDesignId as string, signal),
    enabled: activeDesignId !== null,
  });
  const designRevisions: readonly DesignRevision[] = designRevisionsQuery.data ?? [];

  // Convenience defaults ONLY while the context is unpinned: newest quote
  // revision and newest published design revision. Once pinned, an ID that
  // disappears fails closed below — never retargets to latest.
  useEffect(() => {
    if (quoteRevisionsQuery.isSuccess && quoteRevisions.length > 0 && !quoteRevisionId) {
      const newest = quoteRevisions[quoteRevisions.length - 1]!;
      setQuoteRevisionId(newest.id);
      onContextChange?.({
        quoteRevisionId: newest.id,
        designId: activeDesignId,
        designRevisionId,
      });
    }
  }, [quoteRevisionsQuery.isSuccess, quoteRevisions, quoteRevisionId, activeDesignId, designRevisionId, onContextChange]);

  useEffect(() => {
    if (designsQuery.isSuccess && designs.length > 0 && !designId) {
      setDesignId(designs[0]!.id);
      onContextChange?.({ quoteRevisionId, designId: designs[0]!.id, designRevisionId: null });
    }
  }, [designsQuery.isSuccess, designs, designId, quoteRevisionId, designRevisionId, onContextChange]);

  useEffect(() => {
    if (designRevisionsQuery.isSuccess && designRevisions.length > 0 && !designRevisionId) {
      const newest = [...designRevisions].sort(
        (a, b) => b.revision_number - a.revision_number,
      )[0]!;
      setDesignRevisionId(newest.id);
      onContextChange?.({ quoteRevisionId, designId: activeDesignId, designRevisionId: newest.id });
    }
  }, [designRevisionsQuery.isSuccess, designRevisions, designRevisionId, quoteRevisionId, activeDesignId, onContextChange]);

  const selectedQuoteRevision = useMemo(
    () => quoteRevisions.find((q) => q.id === quoteRevisionId) ?? null,
    [quoteRevisions, quoteRevisionId],
  );
  // #642 legacy recovery: the selected revision predates canonical commercial
  // snapshots — its persisted furniture stays readable, but the modern
  // continuation is minting the NEXT revision from the current editable state.
  // Modernization is only valid while the legacy revision is the EXACT latest:
  // if a newer revision exists (e.g. a modern draft already minted from it),
  // the honest continuation is resuming that revision — never a second mint
  // (the backend rejects a stale base regardless; #642 review).
  const selectedQuoteIsLegacy = Boolean(
    selectedQuoteRevision && !selectedQuoteRevision.commercialSnapshot,
  );
  const latestQuoteRevision = useMemo(
    () =>
      quoteRevisions.reduce<typeof quoteRevisions[number] | null>(
        (latest, revision) =>
          !latest || revision.revisionNumber > latest.revisionNumber ? revision : latest,
        null,
      ),
    [quoteRevisions],
  );
  const selectedLegacyIsLatest = Boolean(
    selectedQuoteIsLegacy &&
      selectedQuoteRevision &&
      selectedQuoteRevision.id === latestQuoteRevision?.id,
  );
  const newerRevisionThanSelectedLegacy =
    selectedQuoteIsLegacy && !selectedLegacyIsLatest ? latestQuoteRevision : null;
  const isInvalidExplicitQuote = Boolean(
    quoteRevisionId &&
      quoteRevisionsQuery.isSuccess &&
      !quoteRevisionsQuery.isLoading &&
      quoteRevisions.length > 0 &&
      !selectedQuoteRevision,
  );

  const selectedDesignRevision = useMemo(
    () => designRevisions.find((r) => r.id === designRevisionId) ?? null,
    [designRevisions, designRevisionId],
  );
  const isInvalidExplicitRevision = Boolean(
    designRevisionId &&
      designRevisionsQuery.isSuccess &&
      !designRevisionsQuery.isLoading &&
      !selectedDesignRevision,
  );

  // ---- Authoritative reconciliation (exact Q/R pair) --------------------------

  const reconciliationQuery = useQuery({
    queryKey:
      quoteRevisionId && designRevisionId
        ? queryKeys.reconciliation(quoteRevisionId, designRevisionId)
        : ['project-reconciliation', 'reconciliation', 'none'],
    queryFn: ({ signal }) =>
      api.reconcileProjectDesign(
        token,
        projectId,
        { quoteRevisionId: quoteRevisionId as string, designRevisionId: designRevisionId as string },
        signal,
      ),
    enabled: quoteRevisionId !== null && designRevisionId !== null,
  });
  const reconciliation = reconciliationQuery.data ?? null;

  // ---- Authoritative preflight (exact revision) --------------------------------

  // #830: when the selected quote is the accepted baseline the release would
  // pin, the preflight evaluates under that exact quote's frozen base
  // authority — the same verdict createProductionRelease enforces. Any other
  // selection (draft/superseded historical comparison) keeps the quote-less
  // manufacturing verdict; the backend would reject the pair itself.
  const preflightQuotePin =
    selectedQuoteRevision?.status === 'accepted' && quoteRevisionId
      ? quoteRevisionId
      : null;
  const preflightQuery = useQuery({
    queryKey:
      activeDesignId && designRevisionId
        ? ['project-reconciliation', 'preflight', activeDesignId, designRevisionId, preflightQuotePin]
        : ['project-reconciliation', 'preflight', 'none'],
    queryFn: ({ signal }) =>
      api.evaluateDesignRevisionPreflight(
        token,
        activeDesignId as string,
        designRevisionId as string,
        preflightQuotePin ? { quoteRevisionId: preflightQuotePin } : {},
        signal,
      ),
    enabled: activeDesignId !== null && designRevisionId !== null,
  });
  const preflight = preflightQuery.data ?? null;
  const frozenBasePreflightError =
    preflightQuotePin &&
    preflightQuery.error instanceof GraneteApiError &&
    preflightQuery.error.status === 409 &&
    (preflightQuery.error.payload.details as Record<string, unknown>).blocker === 'frozen_base_context'
      ? preflightQuery.error.message
      : null;

  // ---- Releases ----------------------------------------------------------------

  const releasesQuery = useQuery({
    queryKey: queryKeys.productionReleases,
    queryFn: ({ signal }) => api.listProjectProductionReleases(token, projectId, signal),
  });
  const releases: readonly ProductionRelease[] = releasesQuery.data ?? [];
  // #1820 — the latest release of the EXACT selected pair, if any.
  const pairRelease =
    designRevisionId && selectedQuoteRevision
      ? releases
          .filter(
            (release) =>
              release.design_revision_id === designRevisionId &&
              release.quote_revision_id === selectedQuoteRevision.id,
          )
          .reduce<ProductionRelease | null>(
            (latest, release) =>
              latest === null || release.release_number > latest.release_number ? release : latest,
            null,
          )
      : null;
  const contextualRelease = useMemo(
    () => findContextualRelease(releases, quoteRevisionId, designRevisionId),
    [releases, quoteRevisionId, designRevisionId],
  );

  const historicalComparison = isHistoricalComparison(
    selectedQuoteRevision?.status,
    selectedDesignRevision?.status,
  );

  const incorporableItems = useMemo(
    () => (reconciliation ? reconciliation.items.filter(isIncorporableChange) : []),
    [reconciliation],
  );

  // Verbatim server classification of the SELECTED Q/R pair (#502 gate):
  // the same requiresResolution/requiresRequote truth the server enforces on
  // approve/release. `null` = reconciliation not loaded (or failed) — the UI
  // then adds no claim of its own and the server stays the fail-closed gate.
  const pairImpact = reconciliation?.impact ?? null;
  const pairCommercialBlock: 'conflict' | 'commercial' | null = !pairImpact
    ? null
    : pairImpact.requiresResolution
      ? 'conflict'
      : pairImpact.requiresRequote
        ? 'commercial'
        : null;

  // ---- Commands (no optimistic business success) ---------------------------------

  const invalidateQuoteRevisionReads = async () => {
    // #1884: the live price sells what the latest revision quoted. Not awaited:
    // no command result on this screen depends on that recalculation.
    void queryClient.invalidateQueries({
      queryKey: [...PROJECT_SERVER_ESTIMATES_QUERY_KEY, projectId],
    });
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.quoteRevisions }),
      queryClient.invalidateQueries({ queryKey: queryKeys.quoteAuthority }),
      // #642 / 2A: every commercial revision transition refreshes the
      // Cotizaciones list summaries in the same invalidation pass.
      queryClient.invalidateQueries({ queryKey: queryKeys.commercialSummaries }),
      queryClient.invalidateQueries({ queryKey: [...queryKeys.root, 'reconciliation'] }),
    ]);
  };

  // Commercial QuoteRevision lifecycle commands (#571 / WEB-DT-4)
  const handleCreateInitialQuote = async () => {
    setCreateQuoteSubmitting(true);
    setCreateQuoteError(null);
    setQuoteLifecycleNotice(null);
    try {
      // #642 legacy recovery: when the selected revision is a snapshot-less
      // legacy row that is still the EXACT latest, the create command
      // modernizes it — the next revision is minted from the CURRENT editable
      // state with a canonical snapshot, pinned to that exact legacy latest.
      // When a newer revision exists, the UI routes to resume it instead of
      // offering this command (the backend would reject a stale base).
      const modernizeLegacy = selectedQuoteIsLegacy && selectedLegacyIsLatest && selectedQuoteRevision;
      const created = await api.createInitialProjectQuoteRevision(
        token,
        projectId,
        modernizeLegacy ? { baseQuoteRevisionId: selectedQuoteRevision.id } : {},
      );
      await invalidateQuoteRevisionReads();
      setQuoteRevisionId(created.id);
      onContextChange?.({
        quoteRevisionId: created.id,
        designId: activeDesignId,
        designRevisionId,
      });
      setQuoteLifecycleNotice(
        modernizeLegacy
          ? `Revisión Q${created.revisionNumber} creada como borrador moderno a partir de la cotización anterior.`
          : `Revisión Q${created.revisionNumber} creada como borrador.`,
      );
    } catch (err) {
      setCreateQuoteError(describeCommandError(err));
    } finally {
      setCreateQuoteSubmitting(false);
    }
  };

  const handlePublishQuote = async () => {
    if (!selectedQuoteRevision) return;
    setPublishQuoteSubmitting(true);
    setPublishQuoteError(null);
    setQuoteLifecycleNotice(null);
    try {
      const published = await api.publishProjectQuoteRevision(
        token,
        projectId,
        selectedQuoteRevision.id,
      );
      await invalidateQuoteRevisionReads();
      setQuoteLifecycleNotice(`Revisión Q${published.revisionNumber} publicada.`);
    } catch (err) {
      setPublishQuoteError(describeCommandError(err));
    } finally {
      setPublishQuoteSubmitting(false);
    }
  };

  const handleConfirmAcceptQuote = async (acknowledgeExpired: boolean) => {
    if (!selectedQuoteRevision) return;
    setAcceptQuoteSubmitting(true);
    setAcceptQuoteError(null);
    try {
      // #1648: the explicit acknowledgement travels only when the user ticked
      // it for an expired quote; the server records it in the audit.
      const accepted = await api.acceptProjectQuoteRevision(
        token,
        projectId,
        selectedQuoteRevision.id,
        acknowledgeExpired ? { acknowledgeExpired: true } : {},
      );
      await invalidateQuoteRevisionReads();
      if (activeDesignId && designRevisionId) {
        await queryClient.invalidateQueries({
          queryKey: queryKeys.preflight(activeDesignId, designRevisionId),
        });
      }
      setAcceptModalOpen(false);
      setApproveError(null);
      setReleaseError(null);
      setQuoteLifecycleNotice(
        `Revisión Q${accepted.revisionNumber} aceptada y fijada como base comercial autoritativa.`,
      );
    } catch (err) {
      setAcceptQuoteError(describeCommandError(err));
    } finally {
      setAcceptQuoteSubmitting(false);
    }
  };

  // #1662: price-only requote — preview first (nothing written), then the
  // explicit command; continue on the exact new draft the server created.
  const [priceRefreshOpen, setPriceRefreshOpen] = useState(false);
  const [priceRefreshPreview, setPriceRefreshPreview] = useState<PriceRefreshPreviewView | null>(null);
  const [priceRefreshLoading, setPriceRefreshLoading] = useState(false);
  const [priceRefreshSubmitting, setPriceRefreshSubmitting] = useState(false);
  const [priceRefreshError, setPriceRefreshError] = useState<CommandErrorView | null>(null);

  const handleOpenPriceRefresh = async () => {
    if (!selectedQuoteRevision) return;
    setPriceRefreshOpen(true);
    setPriceRefreshPreview(null);
    setPriceRefreshError(null);
    setPriceRefreshLoading(true);
    try {
      const preview = await api.previewProjectQuotePriceRefresh(token, projectId, selectedQuoteRevision.id);
      setPriceRefreshPreview(preview);
    } catch (err) {
      setPriceRefreshError(describeCommandError(err));
    } finally {
      setPriceRefreshLoading(false);
    }
  };

  const handleConfirmPriceRefresh = async () => {
    if (!selectedQuoteRevision) return;
    setPriceRefreshSubmitting(true);
    setPriceRefreshError(null);
    try {
      const result = await api.priceRefreshProjectQuote(token, projectId, selectedQuoteRevision.id);
      await invalidateQuoteRevisionReads();
      setQuoteRevisionId(result.quoteRevision.id);
      onContextChange?.({
        quoteRevisionId: result.quoteRevision.id,
        designId: activeDesignId,
        designRevisionId,
      });
      setPriceRefreshOpen(false);
      setQuoteLifecycleNotice(
        `Revisión Q${result.quoteRevision.revisionNumber} creada en borrador con los precios de hoy. Revisala y publicala para enviarla.`,
      );
    } catch (err) {
      setPriceRefreshError(describeCommandError(err));
    } finally {
      setPriceRefreshSubmitting(false);
    }
  };

  // #455: the discount is another draft; continue on the exact one that was created.
  const handleDiscountedQuote = async (newQuoteRevisionId: string, notice: string) => {
    await invalidateQuoteRevisionReads();
    setQuoteRevisionId(newQuoteRevisionId);
    onContextChange?.({ quoteRevisionId: newQuoteRevisionId, designId: activeDesignId, designRevisionId });
    setQuoteLifecycleNotice(notice);
  };

  const handleOpenRequote = () => {
    // Pre-select every incorporable unit: the user reviews and may unselect —
    // the server revalidates the final selection fail-closed.
    setRequoteSelected(incorporableItems.map((i) => i.furnitureInstanceId));
    setRequoteError(null);
    setRequoteOpen(true);
  };

  const handleToggleRequoteItem = (furnitureInstanceId: string, checked: boolean) => {
    setRequoteSelected((prev) =>
      checked ? [...prev, furnitureInstanceId] : prev.filter((id) => id !== furnitureInstanceId),
    );
  };

  const handleRequote = async () => {
    if (!quoteRevisionId || !designRevisionId) return;
    setRequoteSubmitting(true);
    setRequoteError(null);
    try {
      const result = await api.requoteProjectQuote(token, projectId, {
        baseQuoteRevisionId: quoteRevisionId,
        designRevisionId,
        includeFurnitureInstanceIds: requoteSelected.length > 0 ? [...requoteSelected] : undefined,
      });
      // Success only AFTER the authoritative response: refresh the exact
      // scopes (quote revisions + every reconciliation pair of this project).
      await invalidateQuoteRevisionReads();
      // #642 demo flow: continue on the EXACT new revision the server just
      // created (publish/accept act on it next) — no manual re-selection.
      setQuoteRevisionId(result.quoteRevision.id);
      onContextChange?.({
        quoteRevisionId: result.quoteRevision.id,
        designId: activeDesignId,
        designRevisionId,
      });
      setRequoteResult({
        quoteRevision: result.quoteRevision,
        sourceQuoteRevisionId: quoteRevisionId,
        sourceDesignRevisionId: designRevisionId,
      });
      setRequoteOpen(false);
    } catch (err) {
      setRequoteError(describeCommandError(err));
    } finally {
      setRequoteSubmitting(false);
    }
  };

  const handleApprove = async () => {
    if (!activeDesignId || !designRevisionId) return;
    setApproveSubmitting(true);
    setApproveError(null);
    setApproveResult(null);
    try {
      // #502 production approval: the always-gated command REQUIRES the
      // exact QuoteRevision — the server enforces the same authoritative
      // commercial + preflight gates as the release command (typed 409
      // blockers on any violation; there is no skip mode).
      if (!quoteRevisionId) {
        setApproveError({
          kind: 'validation',
          title: 'Cotización exacta requerida',
          message: 'Seleccioná la cotización exacta que aprueba esta revisión para producción.',
        });
        return;
      }
      const revision = await api.approveProjectDesignRevisionForProduction(
        token,
        projectId,
        activeDesignId,
        designRevisionId,
        { quoteRevisionId },
      );
      await queryClient.invalidateQueries({ queryKey: queryKeys.designRevisions(activeDesignId) });
      setApproveResult({ revision });
    } catch (err) {
      setApproveError(describeCommandError(err));
    } finally {
      setApproveSubmitting(false);
    }
  };

  const handleRelease = async () => {
    if (!designRevisionId) return;
    setReleaseSubmitting(true);
    setReleaseError(null);
    setReleasePreflightIssues([]);
    try {
      // #502: the release always pins the exact selected commercial baseline
      // (the panel/review only allow accepted quotes; the server re-verifies).
      const release = await api.createProductionRelease(token, projectId, {
        design_revision_id: designRevisionId,
        quote_revision_id: quoteRevisionId,
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.productionReleases });
      setReleaseResult({ release });
      setReleaseOpen(false);
    } catch (err) {
      setReleaseError(describeCommandError(err));
      setReleasePreflightIssues(preflightIssuesFromError(err));
    } finally {
      setReleaseSubmitting(false);
    }
  };

  // ---- Loading / error gates -----------------------------------------------------

  if (designsQuery.isLoading || quoteRevisionsQuery.isLoading) {
    return <PageLoading label="Cargando contexto de reconciliación…" />;
  }

  const loadError = designsQuery.error ?? quoteRevisionsQuery.error;
  if (loadError) {
    const msg =
      loadError instanceof GraneteApiError && loadError.code === 'FORBIDDEN'
        ? 'No tenés permiso para ver esta obra.'
        : 'Error al cargar el contexto de la obra. Verificá tu conexión.';
    return (
      <div className="pd-error-container" role="alert">
        <TriangleAlert size={28} className="text-danger" />
        <p>{msg}</p>
        {onBack && (
          <button type="button" className="btn" onClick={onBack}>
            Volver al proyecto
          </button>
        )}
      </div>
    );
  }

  const quoteLabel = formatQuoteRevisionLabel(selectedQuoteRevision);
  const revLabel = formatDesignRevisionLabel(selectedDesignRevision);
  const summary = reconciliation?.summary ?? null;
  const impactSummary = reconciliation?.impact ?? null;

  // The commercial cycle does not need a design: a store that only quotes has
  // none, and still publishes, accepts and discounts its quotes here.
  const quoteSelect = (
    <div className="pr-context-bar__field">
      <label htmlFor="pr-quote-select">Cotización (exacta)</label>
      <select
        id="pr-quote-select"
        className="form-control"
        data-testid="quote-revision-select"
        value={quoteRevisionId ?? ''}
        onChange={(e) => {
          // Exact Q→R linkage (#642): a requote records the design
          // revision it was minted from. When the user picks that Q,
          // pin its origin revision so the default pair is the
          // compatible one — an explicit R choice still wins.
          const nextQuoteId = e.target.value || null;
          const linkedDesignRevisionId =
            quoteRevisions.find((q) => q.id === nextQuoteId)
              ?.sourceDesignRevisionId ?? null;
          pinContext({
            quoteRevisionId: nextQuoteId,
            designId: activeDesignId,
            designRevisionId:
              linkedDesignRevisionId &&
              designRevisions.some((r) => r.id === linkedDesignRevisionId)
                ? linkedDesignRevisionId
                : designRevisionId,
          });
        }}
      >
        {quoteRevisions.map((q) => (
          <option key={q.id} value={q.id}>
            Q{q.revisionNumber} · {quoteStatusLabelOf(q)}
          </option>
        ))}
      </select>
    </div>
  );
  const quoteNotice = quoteLifecycleNotice ? (
    <div className="pd-alert pd-alert--success" role="status" data-testid="quote-lifecycle-success">
      <strong>{quoteLifecycleNotice}</strong>
    </div>
  ) : null;
  const quotePanels = (
    <>
      <QuoteLifecyclePanel
        quoteRevision={selectedQuoteRevision}
        previousAcceptedRevision={quoteRevisions.find(
          (q) => q.status === 'accepted' && q.id !== selectedQuoteRevision?.id,
        )}
        canMutateQuote={canMutateQuote}
        canAcceptQuote={canAcceptQuote}
        publishing={publishQuoteSubmitting}
        accepting={acceptQuoteSubmitting}
        publishError={publishQuoteError}
        acceptError={acceptQuoteError}
        onPublish={() => void handlePublishQuote()}
        quoteValidityDays={quoteValidityDays}
        today={workshopTimeZone ? isoDateInTimeZone(new Date(), workshopTimeZone) : undefined}
        onRequote={canRequote && incorporableItems.length > 0 ? handleOpenRequote : undefined}
        onPriceRefresh={
          canRequote &&
          selectedQuoteRevision &&
          selectedQuoteRevision.commercialSnapshot &&
          latestQuoteRevision?.id === selectedQuoteRevision.id
            ? () => void handleOpenPriceRefresh()
            : undefined
        }
        onOpenAccept={() => {
          setAcceptQuoteError(null);
          setAcceptModalOpen(true);
        }}
      />
      {canMutateQuote && selectedQuoteRevision?.commercialSnapshot?.retail && latestQuoteRevision?.id === selectedQuoteRevision.id ? (
        <QuoteDiscountPanel
          key={selectedQuoteRevision.id}
          baseUrl={baseUrl}
          token={token}
          projectId={projectId}
          quoteRevision={selectedQuoteRevision}
          queryKey={queryKeys.quoteDiscounts}
          canDecide={canDecideDiscounts}
          onNewQuote={(id, notice) => void handleDiscountedQuote(id, notice)}
        />
      ) : null}
      {canOrderFromFactory ? (
        <ManufacturingOrderPanel
          baseUrl={baseUrl}
          token={token}
          projectId={projectId}
          quoteRevisions={quoteRevisions}
          queryKey={queryKeys.manufacturingOrders}
        />
      ) : null}
      {installationAssignedBy !== undefined ? (
        <InstallationOrderPanel
          baseUrl={baseUrl}
          token={token}
          projectId={projectId}
          organizationId={installationAssignedBy}
          factoryMakesIt={manufacturedByFactory}
          sold={quoteRevisions.some((quote) => quote.status === 'accepted')}
          queryKey={queryKeys.installationOrders}
        />
      ) : null}
    </>
  );

  return (
    <div className="pr-workspace" data-testid="project-reconciliation-workspace">
      <PageHeader
        title="Reconciliación y liberación"
        subtitle="Comparación exacta cotización ↔ diseño, re-cotización explícita, preflight autoritativo, aprobación y liberación inmutable."
        secondaryActions={
          <div className="pd-header-actions">
            {onOpenDesigns && (
              <button
                type="button"
                className="btn"
                data-testid="open-designs-btn"
                onClick={() =>
                  onOpenDesigns({ designId: activeDesignId, revisionId: designRevisionId })
                }
              >
                <History size={16} />
                <span>Ver diseños</span>
              </button>
            )}
            {onOpenFurnitureMatrix && (
              <button
                type="button"
                className="btn"
                data-testid="open-furniture-btn"
                onClick={() =>
                  onOpenFurnitureMatrix({
                    quoteRevisionId,
                    designId: activeDesignId,
                    revisionId: designRevisionId,
                  })
                }
              >
                <ArrowRightLeft size={16} />
                <span>Ver muebles</span>
              </button>
            )}
            {onBack && (
              <button type="button" className="btn" onClick={onBack}>
                Volver
              </button>
            )}
          </div>
        }
      />

      {/* #642 legacy recovery: modernize panel for a snapshot-less selected
          revision — ONLY while it is the exact latest. If a newer revision
          already exists (a modern draft was already minted), the honest path
          is resuming it, never minting another one. Rendered independently of
          design context. */}
      {selectedQuoteIsLegacy && selectedQuoteRevision && selectedLegacyIsLatest ? (
        <div
          className="pd-card pr-panel"
          data-testid="legacy-modernize-panel"
          style={{ marginBottom: '1rem', alignItems: 'flex-start' }}
        >
          <h4 className="pr-panel__title">
            Q{selectedQuoteRevision.revisionNumber} · Cotización anterior
          </h4>
          <p className="pr-panel__why" style={{ margin: 0 }}>
            Esta revisión fue creada antes del historial comercial congelado: sus muebles y
            configuraciones siguen disponibles en el detalle, pero no puede publicarse ni
            aceptarse. Creá la siguiente revisión para fijar una nueva base comercial exacta.
          </p>
          <CommandErrorAlert error={createQuoteError} />
          <button
            type="button"
            className="btn btn--primary"
            data-testid="legacy-modernize-btn"
            disabled={createQuoteSubmitting || !canMutateQuote}
            onClick={() => void handleCreateInitialQuote()}
          >
            {createQuoteSubmitting ? 'Creando revisión…' : 'Crear nueva revisión actualizada'}
          </button>
        </div>
      ) : null}
      {newerRevisionThanSelectedLegacy ? (
        <div
          className="pd-card pr-panel"
          data-testid="legacy-resume-latest-panel"
          style={{ marginBottom: '1rem', alignItems: 'flex-start' }}
        >
          <h4 className="pr-panel__title">
            Q{selectedQuoteRevision!.revisionNumber} · Cotización anterior
          </h4>
          <p className="pr-panel__why" style={{ margin: 0 }}>
            Ya existe una revisión moderna más reciente: Q{newerRevisionThanSelectedLegacy.revisionNumber} ·{' '}
            {quoteStatusLabelOf(newerRevisionThanSelectedLegacy)}. Continuá el trabajo sobre esa
            revisión para fijar la nueva base comercial.
          </p>
          <button
            type="button"
            className="btn btn--primary"
            data-testid="legacy-resume-latest-btn"
            onClick={() => {
              setQuoteRevisionId(newerRevisionThanSelectedLegacy.id);
              onContextChange?.({
                quoteRevisionId: newerRevisionThanSelectedLegacy.id,
                designId: activeDesignId,
                designRevisionId,
              });
            }}
          >
            Abrir Q{newerRevisionThanSelectedLegacy.revisionNumber}
          </button>
        </div>
      ) : null}

      {designs.length === 0 && quoteRevisions.length > 0 ? (
        <>
          <section className="pd-card pr-context-bar" aria-label="Cotización">{quoteSelect}</section>
          <p className="pr-panel__why" data-testid="quote-without-design-hint">
            Esta obra no tiene diseños para comparar. Podés seguir con la cotización.
          </p>
          {quoteNotice}
          <div className="pr-panels-grid">{quotePanels}</div>
        </>
      ) : quoteRevisions.length === 0 ? (
        <div className="pd-card pr-panel" style={{ padding: '2rem', alignItems: 'center' }}>
          <EmptyState
            icon={GitCompareArrows}
            title="Falta contexto para reconciliar"
            description="Esta obra no tiene revisiones de cotización todavía."
          />
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '8px', marginTop: '16px' }}>
            <CommandErrorAlert error={createQuoteError} />
            <button
              type="button"
              className="btn btn--primary"
              data-testid="create-initial-quote-btn"
              disabled={createQuoteSubmitting || !canMutateQuote}
              onClick={() => void handleCreateInitialQuote()}
            >
              {createQuoteSubmitting ? <RefreshCw size={14} className="spin" /> : <Plus size={14} />}
              <span>{createQuoteSubmitting ? 'Creando Q1…' : 'Crear revisión de cotización (Q1)'}</span>
            </button>
            {!canMutateQuote && (
              <p className="pr-panel__why" data-testid="create-quote-permission-hint">
                Tu rol no tiene permiso para crear revisiones de cotización.
              </p>
            )}
          </div>
        </div>
      ) : (
        <>
          {/* Exact context selectors */}
          <section className="pd-card pr-context-bar" data-testid="reconciliation-context-bar">
            {quoteSelect}
            <div className="pr-context-bar__field">
              <label htmlFor="pr-design-select">Diseño</label>
              <select
                id="pr-design-select"
                className="form-control"
                data-testid="design-select"
                value={activeDesignId ?? ''}
                onChange={(e) =>
                  pinContext({
                    quoteRevisionId,
                    designId: e.target.value || null,
                    designRevisionId: null,
                  })
                }
              >
                {designs.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="pr-context-bar__field">
              <label htmlFor="pr-revision-select">Revisión de diseño (exacta)</label>
              <select
                id="pr-revision-select"
                className="form-control"
                data-testid="design-revision-select"
                value={designRevisionId ?? ''}
                onChange={(e) =>
                  pinContext({
                    quoteRevisionId,
                    designId: activeDesignId,
                    designRevisionId: e.target.value || null,
                  })
                }
              >
                {designRevisions.map((r) => (
                  <option key={r.id} value={r.id}>
                    R{r.revision_number} ·{' '}
                    {r.status === 'approved'
                      ? 'Aprobada'
                      : r.status === 'superseded'
                        ? 'Reemplazada'
                        : 'Publicada'}
                    {selectedQuoteRevision?.sourceDesignRevisionId === r.id
                      ? ' · origen de esta cotización'
                      : ''}
                  </option>
                ))}
              </select>
            </div>
          </section>

          {/* Fail-closed notices — an explicit ID that no longer exists never retargets */}
          {isInvalidExplicitQuote && (
            <div className="pd-context-invalid" data-testid="invalid-quote-notice">
              <div className="pd-alert pd-alert--error">
                <strong>Cotización no disponible</strong>
                <p>La revisión de cotización seleccionada no existe en esta obra.</p>
              </div>
            </div>
          )}
          {isInvalidExplicitDesign && (
            <div className="pd-context-invalid" data-testid="invalid-design-notice">
              <div className="pd-alert pd-alert--error">
                <strong>Diseño no disponible</strong>
                <p>El diseño seleccionado ya no está disponible en esta obra.</p>
              </div>
            </div>
          )}
          {isInvalidExplicitRevision && (
            <div className="pd-context-invalid" data-testid="invalid-revision-notice">
              <div className="pd-alert pd-alert--error">
                <strong>Revisión no disponible</strong>
                <p>La revisión seleccionada no pertenece a este diseño o ya no existe.</p>
              </div>
            </div>
          )}

          {!isInvalidExplicitQuote && !isInvalidExplicitDesign && !isInvalidExplicitRevision && (
            <>
              {/* Exact context header */}
              <section className="pr-exact-header" data-testid="exact-context-header">
                <div className="pr-exact-header__side">
                  <span className="pr-exact-header__kind">Cotización</span>
                  <strong>
                    {quoteLabel} · {quoteStatusLabelOf(selectedQuoteRevision)}
                  </strong>
                </div>
                <span className="pr-exact-header__vs">vs</span>
                <div className="pr-exact-header__side">
                  <span className="pr-exact-header__kind">Diseño</span>
                  <strong>
                    {revLabel} ·{' '}
                    {selectedDesignRevision
                      ? selectedDesignRevision.status === 'approved'
                        ? 'Aprobada'
                        : selectedDesignRevision.status === 'superseded'
                          ? 'Reemplazada'
                          : 'Publicada'
                      : '—'}
                  </strong>
                </div>
                {contextualRelease && (
                  <span
                    className="pd-inspector__release-badge"
                    data-testid="contextual-release-badge"
                    title={`Fijada a ${quoteLabel} + ${revLabel}`}
                  >
                    <CheckCircle2 size={14} />
                    Liberación contextual #{contextualRelease.release_number}
                  </span>
                )}
              </section>

              {historicalComparison && (
                <div className="pd-alert pd-alert--warning" data-testid="historical-comparison-note">
                  Esta comparación es histórica: una o ambas revisiones fueron reemplazadas. Los
                  comandos basados en ellas serán validados por el servidor.
                </div>
              )}

              {/* Reconciliation (server-owned truth) */}
              {reconciliationQuery.isLoading ? (
                <div className="pd-detail-loading" data-testid="reconciliation-loading">
                  <RefreshCw size={20} className="spin" />
                  <span>Calculando reconciliación autoritativa {quoteLabel} ↔ {revLabel}…</span>
                </div>
              ) : reconciliationQuery.isError ? (
                <div className="pd-context-invalid" data-testid="reconciliation-error">
                  <div className="pd-alert pd-alert--error">
                    <strong>Error al reconciliar</strong>
                    <p>
                      El servidor no pudo comparar {quoteLabel} con {revLabel}.
                      {(reconciliationQuery.error instanceof GraneteApiError &&
                        reconciliationQuery.error.message) ||
                        ''}
                    </p>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void reconciliationQuery.refetch()}
                    >
                      Reintentar
                    </button>
                  </div>
                </div>
              ) : reconciliation ? (
                <>
                  {/* Happy-path verdict (#642 demo flow): one plain sentence
                      from the verbatim server classification, before any
                      technical counters. The detailed grid stays below for
                      whoever needs it. */}
                  {impactSummary && (
                    <div
                      className={`pd-alert ${
                        pairCommercialBlock === 'conflict'
                          ? 'pd-alert--error'
                          : pairCommercialBlock === 'commercial'
                            ? 'pd-alert--warning'
                            : 'pd-alert--success'
                      }`}
                      data-testid="reconciliation-next-action"
                    >
                      {pairCommercialBlock === 'conflict' ? (
                        <>
                          <strong>
                            El diseño tiene conflictos frente a {quoteLabel}.
                          </strong>{' '}
                          <span>
                            Resolví las unidades en conflicto antes de continuar: el servidor
                            bloquea la aprobación y la liberación con conflictos pendientes.
                          </span>
                        </>
                      ) : pairCommercialBlock === 'commercial' ? (
                        <>
                          <strong>
                            El cambio del diseño afecta el precio o la configuración comercial.
                          </strong>{' '}
                          <span>
                            Creá la cotización actualizada, publicala y aceptala para poder
                            aprobar {revLabel}.
                          </span>
                          {canRequote && incorporableItems.length > 0 ? (
                            <div style={{ marginTop: '8px' }}>
                              <button
                                type="button"
                                className="btn btn--primary"
                                data-testid="next-action-requote-btn"
                                onClick={handleOpenRequote}
                              >
                                <GitCompareArrows size={14} />
                                <span>Crear cotización actualizada desde {quoteLabel}</span>
                              </button>
                            </div>
                          ) : null}
                        </>
                      ) : (
                        <>
                          <strong>
                            El diseño está comercialmente sincronizado con {quoteLabel}.
                          </strong>{' '}
                          <span>
                            {impactSummary.manufacturingChanges > 0 ||
                            impactSummary.spatialChanges > 0
                              ? 'Los cambios del diseño son técnicos o espaciales: no afectan la cotización.'
                              : 'Sin cambios que requieran acción.'}
                          </span>
                        </>
                      )}
                    </div>
                  )}

                  {/* Summary — server counts, verbatim */}
                  <section className="pd-card pr-summary" data-testid="reconciliation-summary">
                    <div className="pd-card__header">
                      <div className="pd-card__title">
                        <GitCompareArrows size={18} />
                        <h3>Resumen de reconciliación</h3>
                      </div>
                      {impactSummary && (
                        <span className="pr-summary__state" data-testid="reconciliation-state">
                          {impactSummary.requiresResolution
                            ? 'Conflictos requieren resolución'
                            : impactSummary.requiresRequote
                              ? 'Cambios comerciales requieren atención'
                              : 'Sin cambios que requieran acción'}
                        </span>
                      )}
                    </div>
                    <dl className="pr-summary__grid">
                      <div>
                        <dt>Sincronizados</dt>
                        <dd data-testid="summary-synced">{summary?.synced ?? 0}</dd>
                      </div>
                      <div>
                        <dt>Cambios (modificados)</dt>
                        <dd data-testid="summary-modified">{summary?.modified ?? 0}</dd>
                      </div>
                      <div>
                        <dt>Cotizados no modelados</dt>
                        <dd data-testid="summary-quoted-not-modeled">
                          {summary?.quotedNotModeled ?? 0}
                        </dd>
                      </div>
                      <div>
                        <dt>Modelados no cotizados</dt>
                        <dd data-testid="summary-modeled-not-quoted">
                          {summary?.modeledNotQuoted ?? 0}
                        </dd>
                      </div>
                      <div>
                        <dt>Conflictos</dt>
                        <dd data-testid="summary-conflict">{summary?.conflict ?? 0}</dd>
                      </div>
                      {impactSummary && (
                        <>
                          <div>
                            <dt>Cambios comerciales</dt>
                            <dd>{impactSummary.commercialChanges}</dd>
                          </div>
                          <div>
                            <dt>Cambios de fabricación</dt>
                            <dd>{impactSummary.manufacturingChanges}</dd>
                          </div>
                          <div>
                            <dt>Sólo espaciales</dt>
                            <dd>{impactSummary.spatialChanges}</dd>
                          </div>
                        </>
                      )}
                    </dl>
                  </section>

                  {/* Unit list — keyed by furnitureInstanceId */}
                  <section className="pd-card pr-units" data-testid="reconciliation-units">
                    <div className="pd-card__header">
                      <div className="pd-card__title">
                        <FileText size={18} />
                        <h3>Unidades físicas ({reconciliation.items.length})</h3>
                      </div>
                      {canRequote && impactSummary && !impactSummary.requiresResolution && (
                        <button
                          type="button"
                          className="btn btn--primary"
                          data-testid="open-requote-btn"
                          disabled={incorporableItems.length === 0}
                          onClick={handleOpenRequote}
                        >
                          <GitCompareArrows size={14} />
                          <span>Nueva cotización desde {quoteLabel}</span>
                        </button>
                      )}
                    </div>
                    {incorporableItems.length === 0 && canRequote && !impactSummary?.requiresResolution && (
                      <p className="pr-panel__why" data-testid="requote-unavailable-hint">
                        {impactSummary?.requiresRequote
                          ? 'Los cambios actuales no son incorporables a una nueva cotización.'
                          : 'Sin cambios comerciales que incorporar: no hace falta re-cotizar.'}
                      </p>
                    )}
                    {reconciliation.items.length === 0 ? (
                      <p className="pd-empty-hint">Ninguna unidad física participa en esta comparación.</p>
                    ) : (
                      <div className="pd-table-container">
                        <table className="pd-items-table" data-testid="reconciliation-items-table">
                          <thead>
                            <tr>
                              <th scope="col">Unidad física</th>
                              <th scope="col">Estado</th>
                              <th scope="col">Diferencias</th>
                              <th scope="col">Impacto</th>
                            </tr>
                          </thead>
                          <tbody>
                            {reconciliation.items.map((item) => (
                              <ReconciliationUnitRow key={item.furnitureInstanceId} item={item} />
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </section>
                </>
              ) : (
                <p className="pd-empty-hint">Seleccioná una cotización y una revisión publicada.</p>
              )}

              {/* Command results (only after authoritative responses) */}
              {requoteResult && (
                <div className="pd-alert pd-alert--success" data-testid="requote-success">
                  <strong>
                    Nueva cotización Q{requoteResult.quoteRevision.revisionNumber} creada como
                    borrador.
                  </strong>{' '}
                  <span>
                    La cotización base Q
                    {quoteRevisions.find((q) => q.id === requoteResult.sourceQuoteRevisionId)
                      ?.revisionNumber ?? '?'}{' '}
                    permanece intacta. Origen de diseño:{' '}
                    {formatDesignRevisionLabel(selectedDesignRevision)}.
                  </span>
                  <button
                    type="button"
                    className="btn btn--small"
                    data-testid="compare-new-quote-btn"
                    onClick={() => {
                      setRequoteResult(null);
                      pinContext({
                        quoteRevisionId: requoteResult.quoteRevision.id,
                        designId: activeDesignId,
                        designRevisionId: requoteResult.sourceDesignRevisionId,
                      });
                    }}
                  >
                    Comparar Q{requoteResult.quoteRevision.revisionNumber} con{' '}
                    {formatDesignRevisionLabel(selectedDesignRevision)}
                  </button>
                </div>
              )}
              {quoteNotice}
              {approveResult && (
                <div className="pd-alert pd-alert--success" data-testid="approval-success">
                  <strong>
                    Revisión R{approveResult.revision.revision_number} aprobada
                    {approveResult.revision.approved_at
                      ? ` el ${formatWhen(approveResult.revision.approved_at)}`
                      : ''}
                    .
                  </strong>
                </div>
              )}
              {releaseResult && (
                <div className="pd-alert pd-alert--success" data-testid="release-success">
                  <strong>Liberación #{releaseResult.release.release_number} creada.</strong>{' '}
                  <span>
                    Fijada a {releaseResult.release.quote_revision_id ? quoteLabel : 'sin cotización'}{' '}
                    + R{releaseResult.release.design_revision_number} · Contexto de fabricación:{' '}
                    {releaseResult.release.manufacturing_fingerprint.slice(0, 19)}…
                  </span>
                  {/* #738 — the next step after liberating is preparing the
                      released content in Engineering, pinned to the release
                      the command just returned. The production hub stays one
                      click away as a read/execution context — a different
                      intention, not the highlighted next action. */}
                  {onOpenInEngineering ? (
                    <div style={{ marginTop: '8px', display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn btn--primary"
                        data-testid="release-success-open-engineering"
                        onClick={() =>
                          onOpenInEngineering(projectId, releaseResult.release.id)
                        }
                      >
                        <ClipboardCheck size={14} />
                        <span>Abrir Ingeniería</span>
                      </button>
                      {onOpenInProduction ? (
                        <button
                          type="button"
                          className="btn"
                          data-testid="release-success-open-production"
                          onClick={() => onOpenInProduction(projectId)}
                        >
                          <Factory size={14} />
                          <span>Abrir en Producción</span>
                        </button>
                      ) : null}
                    </div>
                  ) : onOpenInProduction ? (
                    <div style={{ marginTop: '8px' }}>
                      <button
                        type="button"
                        className="btn btn--primary"
                        data-testid="release-success-open-production"
                        onClick={() => onOpenInProduction(projectId)}
                      >
                        <Factory size={14} />
                        <span>Abrir en Producción</span>
                      </button>
                    </div>
                  ) : null}
                </div>
              )}

              {/* Command panels */}
              <div className="pr-panels-grid">
                {quotePanels}
                <PreflightPanel
                  preflight={preflight}
                  loading={preflightQuery.isLoading && designRevisionId !== null}
                  error={preflightQuery.isError && designRevisionId !== null}
                  frozenBaseBlockerMessage={frozenBasePreflightError}
                  onRetry={() => void preflightQuery.refetch()}
                />
                <ApprovalPanel
                  canApprove={canApprove}
                  revisionStatus={selectedDesignRevision?.status ?? null}
                  approvedBy={selectedDesignRevision?.approved_by}
                  approvedAt={selectedDesignRevision?.approved_at}
                  quoteAccepted={selectedQuoteRevision?.status === 'accepted'}
                  quoteLabel={quoteLabel}
                  designRevisionLabel={revLabel}
                  pairCommercialBlocked={pairCommercialBlock}
                  preflightBlocked={frozenBasePreflightError ? true : preflight ? preflight.status === 'blocked' : null}
                  submitting={approveSubmitting}
                  error={approveError}
                  onApprove={() => void handleApprove()}
                />
                {manufacturedByFactory ? (
                <FactoryReleasePanel
                  pairRelease={
                    pairRelease
                      ? { releaseNumber: pairRelease.release_number, releasedAtLabel: formatWhen(pairRelease.released_at) }
                      : null
                  }
                />
                ) : (
                <ReleasePanel
                  canRelease={canRelease}
                  revisionApproved={selectedDesignRevision?.status === 'approved'}
                  quoteAccepted={selectedQuoteRevision?.status === 'accepted'}
                  quoteLabel={quoteLabel}
                  preflightReady={frozenBasePreflightError ? false : preflight ? preflight.status === 'ready' : null}
                  submitting={releaseSubmitting}
                  error={releaseError}
                  preflightIssues={releasePreflightIssues}
                  onOpenReview={() => {
                    setReleaseError(null);
                    setReleasePreflightIssues([]);
                    setReleaseOpen(true);
                  }}
                  pairRelease={
                    pairRelease
                      ? { releaseNumber: pairRelease.release_number, releasedAtLabel: formatWhen(pairRelease.released_at) }
                      : null
                  }
                  {...(pairRelease && onOpenInEngineering
                    ? { onOpenPairRelease: () => onOpenInEngineering(projectId, pairRelease.id) }
                    : {})}
                />
                )}
              </div>

              {/* Release history (exact pins, durable) */}
              <ReleaseHistoryList
                releases={releases}
                quoteRevisions={quoteRevisions}
                latestRelease={releases[0] ?? null}
              />

              {/* Technical audit drawer */}
              <div className="pd-technical-drawer">
                <button
                  type="button"
                  className="pd-toggle-btn"
                  onClick={() => setShowTechnicalAudit(!showTechnicalAudit)}
                  data-testid="toggle-technical-audit"
                >
                  <ChevronRight
                    size={16}
                    className={`pd-toggle-icon ${showTechnicalAudit ? 'rotate-90' : ''}`}
                  />
                  <span>Detalles técnicos de auditoría</span>
                </button>
                {showTechnicalAudit && (
                  <dl className="pd-audit-grid" data-testid="technical-audit-details">
                    <dt>QuoteRevision ID</dt>
                    <dd>{quoteRevisionId ?? '—'}</dd>
                    <dt>Design ID</dt>
                    <dd>{activeDesignId ?? '—'}</dd>
                    <dt>DesignRevision ID</dt>
                    <dd>{designRevisionId ?? '—'}</dd>
                    <dt>Preflight scope</dt>
                    <dd>{preflight?.scope ?? '—'}</dd>
                    {contextualRelease && (
                      <>
                        <dt>ProductionRelease ID</dt>
                        <dd>{contextualRelease.id}</dd>
                        <dt>Manufacturing fingerprint</dt>
                        <dd>{contextualRelease.manufacturing_fingerprint}</dd>
                      </>
                    )}
                    {reconciliation?.items.map((item) => (
                      <FragmentRow key={item.furnitureInstanceId} id={item.furnitureInstanceId} />
                    ))}
                  </dl>
                )}
              </div>
            </>
          )}
        </>
      )}

      {/* Modals */}
      <RequoteReviewModal
        open={requoteOpen}
        onClose={() => setRequoteOpen(false)}
        items={reconciliation?.items ?? []}
        selectedIds={requoteSelected}
        onToggle={handleToggleRequoteItem}
        quoteLabel={quoteLabel}
        quoteStatusLabel={quoteStatusLabelOf(selectedQuoteRevision)}
        designRevisionLabel={revLabel}
        submitting={requoteSubmitting}
        error={requoteError}
        onSubmit={() => void handleRequote()}
      />
      <AcceptQuoteModal
        open={acceptModalOpen}
        onClose={() => setAcceptModalOpen(false)}
        quoteRevision={selectedQuoteRevision}
        previousAcceptedRevision={quoteRevisions.find(
          (q) => q.status === 'accepted' && q.id !== selectedQuoteRevision?.id,
        )}
        submitting={acceptQuoteSubmitting}
        error={acceptQuoteError}
        onConfirm={(ack) => void handleConfirmAcceptQuote(ack)}
        today={workshopTimeZone ? isoDateInTimeZone(new Date(), workshopTimeZone) : undefined}
      />
      <PriceRefreshModal
        open={priceRefreshOpen}
        onClose={() => setPriceRefreshOpen(false)}
        preview={priceRefreshPreview}
        loadingPreview={priceRefreshLoading}
        submitting={priceRefreshSubmitting}
        error={priceRefreshError}
        onConfirm={() => void handleConfirmPriceRefresh()}
      />
      <ReleaseReviewModal
        open={releaseOpen}
        onClose={() => setReleaseOpen(false)}
        projectName={selectedDesign?.name ?? null}
        quoteLabel={quoteLabel}
        quoteStatusLabel={quoteStatusLabelOf(selectedQuoteRevision)}
        designRevisionLabel={revLabel}
        preflightStatus={
          preflight ? (PREFLIGHT_STATUS_LABELS[preflight.status] ?? preflight.status) : null
        }
        approvalStatus={
          selectedDesignRevision?.status === 'approved' ? 'Aprobada' : selectedDesignRevision?.status ?? '—'
        }
        submitting={releaseSubmitting}
        error={releaseError}
        onSubmit={() => void handleRelease()}
      />
    </div>
  );
}

function FragmentRow({ id }: { readonly id: string }): ReactNode {
  return (
    <>
      <dt>FurnitureInstance ID</dt>
      <dd>{id}</dd>
    </>
  );
}

function ReconciliationUnitRow({ item }: { readonly item: ReconciliationItem }): ReactNode {
  const statusLabel = RECONCILIATION_STATUS_LABELS[item.status] ?? item.status;
  const badgeClass =
    item.status === 'synced'
      ? 'status-badge--done'
      : item.status === 'conflict'
        ? 'status-badge--danger'
        : item.status === 'modified' || item.status === 'modeled_not_quoted'
          ? 'status-badge--warning'
          : 'status-badge--open';
  const chips = impactChips(item.impact);
  return (
    <tr data-testid={`reconciliation-item-${item.furnitureInstanceId}`}>
      <td>
        <span className="pd-code-pill" title={item.furnitureInstanceId}>
          {item.furnitureInstanceId.slice(0, 13)}…
        </span>
      </td>
      <td>
        <span className={`status-badge ${badgeClass}`}>{statusLabel}</span>
        {item.notes && <div className="text-muted">{item.notes}</div>}
      </td>
      <td>
        {item.differences.length === 0 ? (
          <span className="text-muted">Sin diferencias</span>
        ) : (
          <ul className="pr-diff-list">
            {item.differences.map((diff, index) => (
              <li key={`${diff.path}-${index}`} className="pr-diff-list__item">
                <span className="pr-diff-list__path">{formatDifferencePath(diff.path)}</span>
                <span className="pr-diff-list__values">
                  {formatDifferenceValue(diff.quoteValue)} → {formatDifferenceValue(diff.designValue)}
                </span>
                <span className="pr-diff-list__code">{diff.path}</span>
              </li>
            ))}
          </ul>
        )}
      </td>
      <td>
        {chips.length === 0 ? (
          <span className="text-muted">—</span>
        ) : (
          <span className="pr-impact-chips" data-testid={`impact-${item.furnitureInstanceId}`}>
            {chips.join(' + ')}
          </span>
        )}
      </td>
    </tr>
  );
}
