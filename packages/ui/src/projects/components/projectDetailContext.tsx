/**
 * React Context for ProjectDetailView — eliminates prop drilling (#193).
 *
 * Groups all shared state + callbacks into a single context so child
 * components (items, totals, panels) access what they need directly
 * instead of receiving 40+ props threaded through intermediate components.
 */

import { createContext, useContext, type ReactNode } from 'react';
import type {
  Agregado,
  Component,
  Customer,
  EdgeBand,
  ExportIssue,
  FurnitureType,
  Hardware,
  MaterialBoard,
  Module,
  OptionChoices,
  OptionGroup,
  Project,
  ProjectItem,
  ProjectMaterialSummary,
  ProjectPhoto,
  ProjectPhotoStage,
  ProjectTemplate,
  QuoteBreakdown,
  Structure,
} from '@granete/domain';
import { releaseAuthorityOf } from '@granete/domain';

import type { DropdownMenuSection } from '../../common';
import type { CostingHandlers } from './CostingPanel';
import type { CostingPanelView } from '../costingView';
import type { SurveyHandlers } from './SiteSurveyPanel';
import type { ProjectOverviewNav } from './ProjectOverviewPanel';

// ─── Catalogs ───────────────────────────────────────────────────────

export interface ProjectDetailCatalogs {
  readonly materials: readonly MaterialBoard[];
  readonly edges: readonly EdgeBand[];
  readonly hardware: readonly Hardware[];
  readonly agregados?: readonly Agregado[];
}

export type ProjectDetailQuoteAuthority =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string; readonly onRetry: () => void }
  | { readonly kind: 'empty'; readonly message: string }
  | {
      readonly kind: 'legacy';
      readonly revisionId: string;
      readonly revisionNumber: number;
      readonly status: 'draft' | 'published' | 'accepted' | 'superseded';
      /**
       * #642 legacy recovery: the persisted per-unit rows of the legacy
       * revision (quote_revision_items), shown read-only as the honest
       * recoverable truth. Commercial amounts and frozen customer-facing
       * labels never existed for this revision and are never fabricated.
       */
      readonly items?: ReadonlyArray<import('@granete/storage').QuoteRevisionItem>;
      readonly createdAt?: string;
      readonly publishedAt?: string | null;
      readonly acceptedAt?: string | null;
      /** #642 re-entry: a newer revision exists — continue it, never re-mint. */
      readonly newerRevisionNumber?: number;
      readonly message: string;
      readonly staleMessage?: string;
      readonly onRetry: () => void;
    }
  | {
      readonly kind: 'ready';
      readonly revisionId: string;
      readonly revisionNumber: number;
      readonly status: 'draft' | 'published' | 'accepted' | 'superseded';
      readonly projectName: string;
      readonly customerId: string;
      readonly customerName: string;
      readonly furnitureQuantity: number;
      readonly currency: string;
      readonly capturedAt: string;
      /**
       * #642/3: org-policy redaction (manufacturing-only caller) — the served
       * snapshot copy carries zeroed retail amounts. Honest absence in the
       * totals aside and per-line prices, never a misleading 0.
       */
      readonly amountsWithheld?: boolean;
      readonly staleMessage?: string;
      readonly onRetry: () => void;
      readonly snapshot?: import('@granete/storage').QuoteCommercialSnapshot;
      readonly items?: ReadonlyArray<import('@granete/storage').QuoteRevisionItem>;
    };

/**
 * #642/#577 review: does the Cotizaciones production chrome (`Abrir en
 * Producción`, production exports) apply to this project? The answer follows
 * the MANUFACTURING authority — the canonical ProductionRelease the server
 * resolved (`releaseAuthorityOf`) — never commercial acceptance: an accepted
 * QuoteRevision is a precondition for creating a release, not a substitute
 * for having one.
 *
 * Legacy `accepted|produced` statuses stay compatibility-only and apply ONLY
 * when we positively know the project has no Digital Thread quote authority:
 * the authority surface is not wired at all (`undefined`, true pre-DT/local
 * mode) or the server answered that no quote revision exists (`empty`).
 * `loading` and `error` mean UNKNOWN, not pre-Digital-Thread: they fail
 * closed — a residual legacy status must never unlock production while we
 * still don't know whether a modern quote exists.
 */
export function projectAllowsProductionChrome(
  project: Project,
  quoteAuthority: ProjectDetailQuoteAuthority | undefined,
): boolean {
  if (releaseAuthorityOf(project)?.source === 'canonical') {
    return true;
  }
  const allowLegacyCompatibility =
    quoteAuthority === undefined || quoteAuthority.kind === 'empty';
  return (
    allowLegacyCompatibility &&
    (project.status === 'accepted' || project.status === 'produced')
  );
}

/**
 * #1124: ONE shared rule for content editing (meta, items, options) — the
 * header chrome and every panel MUST agree. Modern Digital Thread projects
 * edit through revisions (Reconciliation), never through the live workspace:
 * content editing requires no quote authority (pre-Digital-Thread) or an
 * explicit empty answer. loading/error are UNKNOWN and fail closed.
 */
export function projectAllowsContentEdit(
  project: Project,
  quoteAuthority: ProjectDetailQuoteAuthority | undefined,
  canMutate: boolean,
): boolean {
  return (
    canMutate &&
    project.status === 'draft' &&
    (quoteAuthority === undefined || quoteAuthority.kind === 'empty')
  );
}

// ─── Item handlers ──────────────────────────────────────────────────

export interface ProjectDetailItemHandlers {
  readonly onUpdateItemQuantity: (item: ProjectItem, quantity: number) => void;
  readonly onUpdateItemMeasurePreset: (
    item: ProjectItem,
    measurePresetId: string,
  ) => void;
  readonly onUpdateItemChoice: (
    item: ProjectItem,
    groupCode: string,
    optionId: string,
  ) => void;
  readonly onUpdateItemFinish: (
    item: ProjectItem,
    groupCode: string,
    finishId: string,
  ) => void;
  readonly onRemoveItem: (projectId: string, itemId: string) => void;
  /** When provided, enables drag & drop reordering of items. */
  readonly onReorderItems?: (fromIndex: number, toIndex: number) => void;
}

// ─── Remove confirm ─────────────────────────────────────────────────

export interface ProjectDetailRemoveConfirm {
  readonly confirmRemoveItemId: string | null;
  readonly onRequestRemoveItem: (itemId: string) => void;
  readonly onCancelRemoveItem: () => void;
  readonly onConfirmRemoveItem: (projectId: string, itemId: string) => void;
}

// ─── 3D handlers ────────────────────────────────────────────────────

export interface ProjectDetail3DHandlers {
  readonly onOpenQuote3D: () => void;
  readonly onOpenItem3D: (item: ProjectItem, mod: Module) => void;
}

// ─── Full context value ─────────────────────────────────────────────

export interface ProjectDetailContextValue {
  // --- Project data ---
  readonly project: Project;
  readonly projectEstimates: Readonly<Record<string, number | null>>;

  // --- Catalog data ---
  readonly modules: readonly Module[];
  readonly optionGroups: readonly OptionGroup[];
  readonly catalogs: ProjectDetailCatalogs;
  /**
   * Required for board/edge option roles on composed modules (structure +
   * components). Without these, pickers only show hardware groups.
   */
  readonly catalogComponents: readonly Component[];
  readonly catalogStructures: readonly Structure[];
  readonly catalogAgregados?: readonly Agregado[];
  readonly customers: readonly Customer[];
  readonly ownerLabels: Readonly<Record<string, string>>;
  readonly quoteAuthority?: ProjectDetailQuoteAuthority;

  // --- Breakdown / totals ---
  readonly breakdown: QuoteBreakdown | null;
  readonly materialSummary: ProjectMaterialSummary | null;
  readonly breakdownLoading: boolean;
  /** Live server price; see QuoteScenarioCompare `serverSalePrice` (#1884). */
  readonly serverSalePrice?: number | null;
  /** Why this store has no price for the project (#455). */
  readonly priceMissing?: string;
  /** The factory did not give its costs to this store (#455). */
  readonly costsWithheld?: boolean;
  readonly breakdownError: string | null;
  readonly previewBlocked: boolean;
  readonly missingGroups: readonly string[];
  readonly groupLabels: Readonly<Record<string, string>>;
  readonly showCosts: boolean;

  // --- Export ---
  readonly exportMenu: {
    readonly sections: readonly DropdownMenuSection[];
    readonly onClose?: () => void;
  };
  readonly exportBlockMessage: ReactNode;
  readonly exportErrors: readonly ExportIssue[];
  readonly exportBusy: boolean;
  readonly exportBlocked: boolean;
  readonly productionExportDisabled: boolean;
  readonly productionExportOk: boolean;
  readonly onExport?: () => void | Promise<void>;
  readonly onExportProductionPack?: () => void | Promise<void>;
  readonly onOpenInProduction?: (projectId: string) => void;
  /**
   * #738 — open Engineering pinned to the obra's exact canonical release
   * (preparation available; the release itself doesn't complete engineering).
   */
  readonly onOpenInEngineering?: (projectId: string, releaseId: string) => void;
  /** WEB-DT-1 (#500): open the server-backed Project Furniture matrix. */
  readonly onOpenFurnitureMatrix?: (projectId: string) => void;
  /** WEB-DT-2 (#501): open the server-backed Designs and revisions workspace. */
  readonly onOpenDesigns?: (projectId: string) => void;
  readonly onOpenReconciliation?: (projectId: string, quoteRevisionId?: string) => void;

  // --- Item handlers ---
  readonly itemHandlers: ProjectDetailItemHandlers;
  readonly removeConfirm: ProjectDetailRemoveConfirm;

  // --- Project-level choices / measures ---
  readonly updateProjectLevelChoice: (
    groupCode: string,
    optionId: string,
  ) => void;
  readonly onUpdateMeasureDefaults?: (
    projectId: string,
    defaults:
      | {
          readonly [type in FurnitureType]?: {
            readonly depth?: number;
            readonly height?: number;
          };
        }
      | undefined,
  ) => void;

  // --- 3D viewer ---
  readonly viewer3D: ProjectDetail3DHandlers;

  // --- Item error / add modal ---
  readonly itemError: string | null;
  readonly addItemModalOpen: boolean;
  readonly onOpenAddItemModal: () => void;

  // --- Navigation / chrome ---
  readonly onBackToList: () => void;
  readonly onOpenPresentation: () => void;
  /** Full-screen spatial studio (place/move on walls). */
  readonly onOpenSpatialStudio?: () => void;
  /**
   * After adding furniture from quote: soft cue to place in Proyectar
   * (never auto-opens studio).
   */
  readonly postAddPlaceCue?: boolean;
  readonly onDismissPostAddPlaceCue?: () => void;
  /** Open Proyectar focused on unplaced units (CTA from cue / tools). */
  readonly onOpenSpatialStudioUnplaced?: () => void;
  readonly onEditMeta: (project: Project) => void;
  readonly onDuplicate?: (id: string) => void;
  readonly onSaveAsTemplate?: (projectId: string) => void;
  readonly onRequestDelete: () => void;

  // --- Kitchen / scenarios / checklist / nesting ---
  readonly onUpdateKitchenLayout?: (
    projectId: string,
    layout: import('@granete/domain').ProjectKitchenLayout,
  ) => void;
  readonly onApplyScenarioB?: (
    projectId: string,
    role: string,
    choiceId: string,
  ) => void;
  readonly onDuplicateWithScenarioB?: (
    projectId: string,
    role: string,
    choiceId: string,
  ) => void;
  readonly onExportScenarioPdf?: (
    projectId: string,
    role: string,
    choiceId: string,
  ) => void;
  readonly onUpdateInstallationChecklist?: (
    projectId: string,
    items: readonly import('@granete/domain').InstallationChecklistItem[],
  ) => void;
  // --- Job costing (OC-080..OC-084, #304) ---
  readonly costingView?: CostingPanelView | null;
  readonly costingHandlers?: CostingHandlers;
  readonly canManageCosting?: boolean;
  readonly canCaptureCosting?: boolean;
  readonly canRecordOtherCosting?: boolean;
  readonly canVoidCosting?: boolean;
  readonly costingLabelsByMaterial?: Readonly<Record<string, string>>;
  // --- Structured site survey (OC-040/OC-041, #305) ---
  readonly surveyHandlers?: SurveyHandlers;
  readonly canCaptureSurvey?: boolean;
  readonly canVerifySurvey?: boolean;
  readonly canApproveSurvey?: boolean;
  /** #1831 — engineer assignment / technical status moves. */
  readonly canUpdateTechnicalWorkflow?: boolean;
  /** Transversal workspace navigation from the overview panel (OC-091). */
  readonly overviewNav?: ProjectOverviewNav;

  readonly onImportNesting?: (
    projectId: string,
    nestingImport: NonNullable<Project['nestingImport']>,
  ) => void;
  readonly onUpdateProjectLevelChoices?: (
    projectId: string,
    choices: OptionChoices,
  ) => void;

  // --- Version history (#200) ---
  readonly onRestoreVersion?: (version: number) => void;

  // --- Permissions ---
  /** Role can mutate projects (vendedor/gerente/admin). */
  readonly canMutate: boolean;
  /**
   * Content edits (items, options, meta comercial): draft only + canMutate.
   * #257 freeze.
   */
  readonly canEditContent: boolean;
  readonly canDelete: boolean;
  readonly projectTemplates?: readonly ProjectTemplate[];

  // --- CRM & Project Photos (CRM Phase 1) ---
  readonly photos?: readonly ProjectPhoto[];
  readonly onUploadPhotos?: (
    files: File[],
    stage: ProjectPhotoStage,
    caption?: string,
  ) => Promise<void>;
  readonly onUpdatePhoto?: (
    photoId: string,
    updates: { stage?: ProjectPhotoStage; caption?: string; isShowcase?: boolean },
  ) => Promise<void>;
  readonly onDeletePhoto?: (photoId: string) => Promise<void>;
  readonly workshopName?: string;

  // --- CRM & Internal Comms (CRM Phase 2) ---
  readonly internalMessages?: readonly import('@granete/domain').ProjectInternalMessage[];
  readonly onSendInternalMessage?: (msg: {
    messageType: import('@granete/domain').ProjectInternalMessageType;
    content: string;
    senderName?: string;
  }) => Promise<void> | void;
  readonly onUpdateTechnicalWorkflow?: (updates: {
    assignedEngineerId?: string;
    technicalStatus?: import('@granete/domain').ProjectTechnicalStatus;
    surveyCompletedAt?: string;
    installationScheduledDate?: string;
    comment?: string;
  }) => void | Promise<unknown>;
  readonly assignableOwners?: readonly { readonly id: string; readonly name: string; readonly role?: string }[];
  readonly currentUserId?: string;

  // --- CRM & Warranty Desk (CRM Phase 3) ---
  readonly warranties?: readonly import('@granete/domain').WarrantyTicket[];
  readonly availableCutRows?: readonly import('@granete/domain').ProductionCutRow[];
  readonly onCreateWarrantyTicket?: (
    ticket: Partial<import('@granete/domain').WarrantyTicket> & {
      projectId: string;
      title: string;
      category: import('@granete/domain').WarrantyTicketCategory;
      priority: import('@granete/domain').WarrantyTicketPriority;
    },
  ) => Promise<void>;

  readonly onUpdateWarrantyTicket?: (
    ticketId: string,
    updates: Partial<import('@granete/domain').WarrantyTicket>,
  ) => Promise<void>;
  readonly onDeleteWarrantyTicket?: (ticketId: string) => Promise<void>;
  readonly onUploadWarrantyPhoto?: (
    ticketId: string,
    file: File,
    kind?: import('@granete/domain').WarrantyPhotoKind,
    caption?: string,
  ) => Promise<void>;
  readonly onExportWarrantyRefabricationOptimizer?: (
    ticket: import('@granete/domain').WarrantyTicket,
  ) => void;

  // --- Project Lifecycle & Operational Core (OC-010..OC-024) ---
  readonly onOpenChangeOrderModal?: () => void;
  readonly onReleaseToProduction?: (
    projectId: string,
    note?: string,
    options?: import('@granete/domain').ProductionReleaseOptions,
  ) => void | Promise<void>;
  readonly onRevokeProductionRelease?: (
    projectId: string,
    reason: string,
  ) => void | Promise<void>;
  readonly onCreateChangeOrder?: (
    projectId: string,
    params: {
      reason: string;
      description?: string;
      impact?: import('@granete/domain').ChangeOrderImpact;
    },
  ) => void | Promise<void>;
  readonly onSubmitChangeOrder?: (
    projectId: string,
    changeOrderId: string,
  ) => void | Promise<void>;
  readonly onApproveChangeOrder?: (
    projectId: string,
    changeOrderId: string,
    decisionNotes?: string,
  ) => void | Promise<void>;
  readonly onRejectChangeOrder?: (
    projectId: string,
    changeOrderId: string,
    reason: string,
  ) => void | Promise<void>;
  readonly onCreateRevision?: (name?: string, description?: string) => void | Promise<void>;
  readonly onDecideApproval?: (
    approvalId: string,
    decision: 'approved' | 'rejected',
    notes?: string,
  ) => void | Promise<void>;
  readonly onRequestApproval?: (
    type: import('@granete/domain').ApprovalType,
    notes?: string,
  ) => void | Promise<void>;
  readonly onChangeCommercialStatus?: (
    status: import('@granete/domain').CommercialStatus,
  ) => boolean | void | Promise<boolean | void>;
  readonly onRecordDeposit?: (
    params: import('@granete/domain').DepositReceivedPayload & { note?: string },
  ) => boolean | void | Promise<boolean | void>;
  /** #1649: «Cobros» panel rendered by the shell (server-backed). */
  readonly renderPaymentsPanel?: () => import('react').ReactNode;
  /** #1650: «Enviar cotización» panel (auth sessions with commercial authority). */
  readonly renderQuoteSendPanel?: () => import('react').ReactNode;
  /** #1691: «Avisos al cliente» panel and its tab counter (same authority as sending quotes). */
  readonly renderCustomerNoticesPanel?: () => import('react').ReactNode;
  readonly renderCustomerNoticesBadge?: () => import('react').ReactNode;
  /** #1648: committed delivery date command (absent → read-only). */
  readonly onCommitDelivery?: (input: import('@granete/domain').DeliveryCommitmentInput) => Promise<import('../delivery').DeliveryCommitResult>;
}




// ─── Context + hook ─────────────────────────────────────────────────

const ProjectDetailContext = createContext<ProjectDetailContextValue | null>(
  null,
);

export function useProjectDetail(): ProjectDetailContextValue {
  const ctx = useContext(ProjectDetailContext);
  if (!ctx) {
    throw new Error(
      'useProjectDetail must be used within a <ProjectDetailProvider>',
    );
  }
  return ctx;
}

export function ProjectDetailProvider({
  value,
  children,
}: {
  readonly value: ProjectDetailContextValue;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <ProjectDetailContext.Provider value={value}>
      {children}
    </ProjectDetailContext.Provider>
  );
}

export { ProjectDetailContext };
