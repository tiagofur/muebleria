/**
 * projectStore — proyectos + templates + backend breakdown.
 *
 * Sub-slice 3 de 4 de la Fase 0 (Perfect App Roadmap §5.0.1). Migra de App.tsx
 * el slice de proyecto con sus 19 handlers + el hook de backend breakdown.
 *
 * Invariante: projectStore POSEE `{ projects, projectTemplates, backendBreakdown,
 * breakdownLoading, breakdownError }`. workspaceStore dropea `projects` y
 * `projectTemplates` de su workspace.
 *
 * Cross-store:
 * - createProject/updateProject/createFromTemplate llaman `catalogStore.getState().upsertCustomers()`
 *   para persistir customers creados inline (bug fix F062).
 * - Lee `useWorkspaceStore.getState()` para authToken y session (hook de breakdown).
 */

import { useEffect } from 'react';
import { create } from 'zustand';

import type {
  Catalog,
  Customer,
  InstallationChecklistItem,
  ItemFloorStatus,
  ModuleBaseMode,
  OptionChoices,
  Project,
  ProjectItem,
  ProjectKitchenLayout,
  ProjectPhoto,
  ProjectPhotoStage,
  ProjectStatus,
  ProjectTechnicalStatus,
  ProjectInternalMessage,
  ProjectInternalMessageType,
  ProjectTemplate,
  QuoteBreakdown,
  WarrantyPhotoKind,
  WarrantyRefabricationPiece,
  WarrantyTicket,
  WarrantyTicketCategory,
  WarrantyTicketPriority,
  WarrantyTicketStatus,
  ShowcasePhotoItem,
  ApprovalType,
  CommercialStatus,
  DepositCommandInput,
  DeliveryCommitmentInput,
  DeliveryCommitmentOutcome,
  ProjectEvent,
  ProductionReleaseOptions,
  ChangeOrderImpact,
} from '@granete/domain';

import {
  exportWarrantyRefabricationOptimizer,
  warrantyRefabricationFilename,
} from '@granete/excel';



import {
  acquirePlanEditSession as acquirePlanEditSessionDomain,
  applyRoleChoiceToProject,
  createProjectFromTemplate,
  duplicateProject as deepCopyProject,
  ensureProductionRevision as ensureProductionRevisionDomain,
  isKitchenLayoutEmpty,
  projectAllowsContentMutation,
  projectAllowsReopenToDraftRoles,
  projectToTemplate,
  pruneKitchenLayoutOrClear,
  recordProductionExport as recordProductionExportDomain,
  releasePlanEditSession as releasePlanEditSessionDomain,
  renewPlanEditSession as renewPlanEditSessionDomain,
  releaseAuthorityOf,
  resolveOwnerOnCreateRoles,
  resolveOwnerOnUpdateRoles,
  rolesOfUser,
  advanceFloorStatus,
  appendFloorEvent,
  ResolutionError,
  setProjectItemFloorStatus,
  transitionProjectStatus,
  snapshotOnStatusChange,
  createEngineeringLog,
  recordGeneration,
  recordSentToProduction,
  canReleaseMaterials,
  canSendToProduction,
  restoreProjectVersion,
  createProductionRelease,
  revokeProductionRelease,
  createChangeOrder,
  submitChangeOrder,
  approveChangeOrder,
  rejectChangeOrder,
  createDesignRevision,
  createApproval,
  setProjectCommercialStatus,
  recordDepositReceived,
  validateDepositPayload,
  advancePartOperation as advancePartOperationDomain,
  advanceModuleUnitStatus as advanceModuleUnitStatusDomain,
  checkAssemblyReadiness,
  evaluateUnitQcGate,
  deriveLegacyItemFloorStatus,
  nextModuleUnitStatus,
  type ModuleUnitExecution,
  type InstallationJob,
  type ProfileDemandMatrix,
  type PartInstance,
} from '@granete/domain';
import {
  breakdownFromApi,
  newIdempotencyKey,
  ProjectInlineUpdateHttpError,
  ProjectRevisionConflictError,
  GraneteApiError,
  GraneteNetworkError,
  type SavedProject,
} from '@granete/storage';
import type { ProjectDraft } from '@granete/ui';

import type { ToastFn } from './catalogStore';
import { getCatalogStoreState } from './catalogStore';
import { getUiStoreState } from './uiStore';
import { useWorkspaceStore } from './workspaceStore';

// ---------------------------------------------------------------------------
// Helpers (migrated from App.tsx)
// ---------------------------------------------------------------------------

function optionalNotes(notes: string): string | undefined {
  const trimmed = notes.trim();
  return trimmed ? trimmed : undefined;
}

function draftToProjectMeta(
  draft: ProjectDraft,
  customerId: string,
): Pick<
  Project,
  | 'name'
  | 'customerId'
  | 'currency'
  | 'marginFactor'
  | 'laborFixedCost'
  | 'status'
  | 'notes'
  | 'assignedEngineerId'
  | 'technicalStatus'
  | 'surveyCompletedAt'
  | 'installationScheduledDate'
  | 'authoringSurface'
  | 'manufacturingOrganizationId'
> {
  return {
    name: draft.name.trim(),
    customerId,
    currency: draft.currency.trim(),
    marginFactor: Number(draft.marginFactor),
    laborFixedCost: Number(draft.laborFixedCost),
    status: draft.status,
    notes: optionalNotes(draft.notes),
    assignedEngineerId: draft.assignedEngineerId?.trim() || undefined,
    technicalStatus: draft.technicalStatus,
    surveyCompletedAt: draft.surveyCompletedAt || undefined,
    installationScheduledDate: draft.installationScheduledDate || undefined,
    authoringSurface: draft.authoringSurface ?? 'sketchup',
    ...(draft.manufacturingOrganizationId
      ? { manufacturingOrganizationId: draft.manufacturingOrganizationId }
      : {}),
  };
}


/**
 * Identity reconciliation for server-authoritative entities (#712 review):
 * replaces the entry with the same id in place, or appends when absent — a
 * blind append could duplicate an identity that a concurrent load/refresh
 * already brought into local state.
 */
function upsertById<T extends { readonly id: string }>(
  list: readonly T[],
  next: T,
): readonly T[] {
  const index = list.findIndex((item) => item.id === next.id);
  if (index === -1) return [...list, next];
  const copy = [...list];
  copy[index] = next;
  return copy;
}

/**
 * Prefer an existing catalog customer id from the draft. Only create when the
 * "Nuevo cliente" path sends a name without a selected id.
 * Returns resolved customerId + the new customers list (caller persists).
 */
function resolveCustomerFromDraft(
  draft: ProjectDraft,
  customers: readonly Customer[],
  newId: () => string,
): { customerId: string; customers: Customer[] } {
  const selectedId = draft.customerId.trim();
  if (selectedId) {
    return { customerId: selectedId, customers: [...customers] };
  }

  const trimmed = (draft.customerName ?? '').trim();
  if (!trimmed) {
    return { customerId: '', customers: [...customers] };
  }

  const key = trimmed.toLocaleLowerCase('es-UY');
  const existing = customers.find(
    (c) => c.name.trim().toLocaleLowerCase('es-UY') === key,
  );
  if (existing) {
    return { customerId: existing.id, customers: [...customers] };
  }
  const created: Customer = {
    id: newId(),
    name: trimmed,
    active: true,
    ownerUserId: draft.ownerUserId?.trim() || undefined,
  };
  return { customerId: created.id, customers: [...customers, created] };
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export interface ProjectStoreDeps {
  /** Generates UUIDs for new entities. Default: crypto.randomUUID. */
  readonly newId?: () => string;
  /** Persists a single project (fire-and-forget OK). */
  readonly createProject: (project: Project) => Promise<void>;
  /**
   * #712 — true when the ACTIVE repository owns the atomic server-side
   * "new quote + new customer" transition (server mode). Guest/local adapters
   * report false and the store keeps the local-optimistic path.
   */
  readonly canCreateProjectWithInlineCustomer?: () => boolean;
  /**
   * #712 — atomic inline-customer create. The payload must not carry a
   * customer_id: the server mints the authoritative identity and returns the
   * persisted pair for local reconciliation.
   */
  readonly createProjectWithInlineCustomer?: (
    project: Project,
    inlineCustomerName: string,
  ) => Promise<{ project: Project; customer: Customer }>;
  /**
   * #714 — true when the ACTIVE repository owns the atomic server-side
   * "edit quote + new customer" transition (server mode). Guest/local
   * adapters report false and the store keeps the local-optimistic path.
   */
  readonly canUpdateProjectWithInlineCustomer?: () => boolean;
  /**
   * #714 — atomic inline-customer update. The payload must not carry a
   * customer_id; the caller supplies its base view of the current assignment
   * plus the idempotency key minted for this intention. The server commits
   * both entities in one transaction and returns the persisted pair.
   */
  readonly updateProjectWithInlineCustomer?: (
    project: Project,
    inlineCustomerName: string,
    context: {
      readonly replacesCustomerId: string;
      readonly expectedProjectUpdatedAt: string;
      readonly idempotencyKey: string;
    },
  ) => Promise<{ project: Project; customer: Customer }>;
  /**
   * #1647 — server-authored commercial commands. Present only when the active
   * repository is server-backed; guest/local mode keeps the local path.
   */
  readonly canRunCommercialCommands?: () => boolean;
  readonly recordProjectDeposit?: (
    projectId: string,
    deposit: DepositCommandInput,
    idempotencyKey: string,
  ) => Promise<ProjectEvent>;
  readonly setProjectCommercialStatus?: (
    projectId: string,
    status: CommercialStatus,
    idempotencyKey: string,
  ) => Promise<{ commercialStatus: CommercialStatus; event: ProjectEvent }>;
  /** #1648 — server-authored committed delivery date. */
  readonly commitProjectDeliveryDate?: (
    projectId: string,
    input: DeliveryCommitmentInput,
    idempotencyKey: string,
  ) => Promise<DeliveryCommitmentOutcome>;
  /** Persists a single project (PUT). */
  readonly saveProject: (project: Project) => Promise<SavedProject | void>;
  /**
   * #1832 — reads the authoritative copy of one project after a save was
   * refused as stale (ProjectRevisionConflictError). Absent in local mode.
   */
  readonly reloadProject?: (projectId: string) => Promise<Project | null>;
  /** Deletes a project by id. */
  readonly deleteProject: (projectId: string) => Promise<void>;
  /** Persists a new project template. */
  readonly createProjectTemplate: (template: ProjectTemplate) => Promise<void>;
  /** Deletes a project template by id. */
  readonly deleteProjectTemplate: (templateId: string) => Promise<void>;
  /** Reads auth token for backend breakdown fetch. */
  readonly getAuthToken: () => string | null;
  /** Backend API base URL. */
  readonly baseUrl: string;
  /** Fetch impl (for tests). */
  readonly fetchImpl?: typeof fetch;
  /** Project photos (CRM Phase 1). */
  readonly getProjectPhotos?: (projectId: string) => Promise<readonly ProjectPhoto[]>;
  readonly uploadProjectPhoto?: (
    projectId: string,
    file: File,
    stage: ProjectPhotoStage,
    caption?: string,
  ) => Promise<ProjectPhoto>;
  readonly updateProjectPhoto?: (
    projectId: string,
    photoId: string,
    updates: { stage?: ProjectPhotoStage; caption?: string; isShowcase?: boolean },
  ) => Promise<ProjectPhoto>;
  readonly deleteProjectPhoto?: (
    projectId: string,
    photoId: string,
  ) => Promise<void>;
  /** Project internal messages and technical workflow (CRM Phase 2). */
  readonly getProjectInternalMessages?: (projectId: string) => Promise<readonly ProjectInternalMessage[]>;
  readonly createProjectInternalMessage?: (message: {
    projectId: string;
    messageType?: ProjectInternalMessageType;
    content: string;
    senderName?: string;
    attachments?: readonly string[];
  }) => Promise<ProjectInternalMessage>;
  readonly updateProjectTechnicalWorkflow?: (
    projectId: string,
    updates: {
      assignedEngineerId?: string;
      technicalStatus?: ProjectTechnicalStatus;
      surveyCompletedAt?: string;
      installationScheduledDate?: string;
      comment?: string;
    },
  ) => Promise<Project>;
  /** Warranty Desk (CRM Phase 3). */
  readonly getWarrantyTickets?: (filter?: {
    projectId?: string;
    customerId?: string;
    status?: string;
  }) => Promise<readonly WarrantyTicket[]>;
  readonly createWarrantyTicket?: (
    ticket: Partial<WarrantyTicket> & Pick<WarrantyTicket, 'projectId' | 'title'>,
  ) => Promise<WarrantyTicket>;
  readonly updateWarrantyTicket?: (
    ticketId: string,
    updates: Partial<WarrantyTicket>,
  ) => Promise<WarrantyTicket>;
  readonly deleteWarrantyTicket?: (ticketId: string) => Promise<void>;
  readonly uploadWarrantyTicketPhoto?: (
    ticketId: string,
    file: File,
    data?: { kind?: WarrantyPhotoKind; caption?: string },
  ) => Promise<any>;
  /** Commercial Showcase / Portfolio (CRM Phase 4). */
  readonly listShowcasePhotos?: (onlyShowcase?: boolean) => Promise<readonly ShowcasePhotoItem[]>;
}






export type ProjectActor = {
  readonly id?: string;
  readonly role?: string;
  readonly roles?: readonly (string | null | undefined)[];
};

export interface ProjectState {
  readonly projects: readonly Project[];
  readonly projectTemplates: readonly ProjectTemplate[];
  readonly backendBreakdown: QuoteBreakdown | null;
  readonly breakdownLoading: boolean;
  readonly breakdownError: string | null;

  // --- Lifecycle ---
  readonly setProjects: (projects: readonly Project[]) => void;
  readonly setProjectTemplates: (
    templates: readonly ProjectTemplate[],
  ) => void;
  readonly clearBreakdown: () => void;

  // --- Project CRUD ---
  readonly createProject: (
    draft: ProjectDraft,
    catalog: Catalog,
    actor: ProjectActor,
  ) => void;
  readonly updateProject: (
    id: string,
    draft: ProjectDraft,
    catalog: Catalog,
    actor: ProjectActor,
  ) => void;
  readonly deleteProject: (
    id: string,
    onProjectDeleted?: (id: string) => void,
  ) => void;
  readonly duplicateProjectById: (
    id: string,
    draft?: ProjectDraft,
    catalog?: Catalog,
    actor?: ProjectActor,
  ) => Promise<void>;
  /**
   * `profileDemand` is the governed joinery demand the preview priced: a quote
   * frozen here must cost the same (#1852). The server freezes its own when a
   * closed project had no stored snapshot.
   */
  readonly markProjectProduced: (
    id: string,
    catalog: Catalog,
    profileDemand?: ProfileDemandMatrix,
  ) => void;
  /** roadmap-screens 2a.6 — create + persist the engineering log. */
  readonly startEngineering: (id: string, byUserId: string) => void;
  /** roadmap-screens 2a — stamp generatedBy/At when docs are exported. */
  readonly recordEngineeringGeneration: (id: string, byUserId: string) => void;
  /**
   * roadmap-screens 2a.15 — the engineering→factory handshake: records
   * sentToProductionBy/At, bumps the log revision, and transitions
   * accepted → produced (same snapshot machinery as markProjectProduced).
   */
  readonly sendProjectToProduction: (
    id: string,
    byUserId: string,
    catalog: Catalog,
  ) => void;
  /**
   * Process stage gating — Almacén stamps "materials complete" to release
   * the project to the production floor. Requires engineering sent first
   * (`canReleaseMaterials`).
   */
  readonly releaseProjectMaterials: (id: string, byUserId: string) => void;
  readonly cancelProject: (id: string) => void;
  /** Generic status transition: draft→quoted, quoted→accepted (gap #3). */
  readonly changeProjectStatus: (
    id: string,
    status: ProjectStatus,
    catalog: Catalog,
    profileDemand?: ProfileDemandMatrix,
  ) => void;
  readonly reopenProject: (
    id: string,
    catalog: Catalog,
    actorRoles?: readonly (string | null | undefined)[],
  ) => void;
  readonly restoreProjectVersion: (id: string, version: number) => void;

  // --- Templates ---
  readonly saveAsTemplate: (projectId: string, name: string) => void;
  readonly createFromTemplate: (
    templateId: string,
    draft: ProjectDraft,
    catalog: Catalog,
    actor: ProjectActor,
  ) => void;
  readonly deleteTemplate: (templateId: string) => void;

  // --- Item mutations ---
  readonly addProjectItem: (
    projectId: string,
    input: {
      readonly moduleId: string;
      readonly quantity: number;
      readonly optionChoices: OptionChoices;
      readonly measurePresetId?: string;
      /** Base treatment default resolved by the caller (F087). */
      readonly baseMode?: ModuleBaseMode;
    },
    /** F141: id del ítem creado (para colocar desde la biblioteca de Proyectar). */
  ) => string | undefined;
  readonly updateProjectItem: (projectId: string, item: ProjectItem) => void;
  readonly removeProjectItem: (projectId: string, itemId: string) => void;
  /**
   * Re-inserta ítems eliminados (undo de "Eliminar del proyecto" en
   * Proyectar) conservando su id original para que los placements del
   * layout restaurado vuelvan a resolver. Idempotente por id. `order` (ids
   * en el orden anterior a eliminar) restaura cada línea en su posición
   * original: antes de su primer sobreviviente posterior — así no pisa
   * reordenamientos hechos entretanto en el resto de la lista.
   */
  readonly restoreProjectItems: (
    projectId: string,
    items: readonly ProjectItem[],
    order?: readonly string[],
  ) => void;
  readonly updateProjectLevelChoices: (
    projectId: string,
    choices: OptionChoices,
  ) => void;
  readonly updateMeasureDefaults: (
    projectId: string,
    defaults: Project['measureDefaults'],
  ) => void;
  readonly updateInstallationChecklist: (
    projectId: string,
    installationChecklist: readonly InstallationChecklistItem[],
  ) => void;
  readonly updateKitchenLayout: (
    projectId: string,
    kitchenLayout: ProjectKitchenLayout,
  ) => void;
  /** Soft lock for Proyectar multi-user. Returns false if another user holds it. */
  readonly acquirePlanEditSession: (
    projectId: string,
    actor: { readonly userId: string; readonly userName: string },
  ) => boolean;
  readonly renewPlanEditSession: (
    projectId: string,
    actor: { readonly userId: string; readonly userName: string },
  ) => boolean;
  readonly releasePlanEditSession: (
    projectId: string,
    userId: string,
  ) => void;
  readonly applyScenarioB: (
    projectId: string,
    role: string,
    choiceId: string,
  ) => void;
  readonly importNestingResult: (
    projectId: string,
    nestingImport: NonNullable<Project['nestingImport']>,
  ) => void;
  readonly saveCutPlan: (
    projectId: string,
    cutPlan: import('@granete/domain').CutPlan,
  ) => void;
  /** PROD-3.1 — shop-floor status per line item. */
  readonly setItemFloorStatus: (
    projectId: string,
    itemId: string,
    status: ItemFloorStatus,
  ) => void;
  // --- Physical part/unit execution (#301 / OC-030..OC-034) ---
  /** Complete the current operation of one piece (local/offline mirror). */
  readonly advancePartInstanceLocal: (projectId: string, partId: string) => void;
  /** Advance one unit through the assembly gate (local/offline mirror).
   * Returns the gate blockers when the transition is not allowed. */
  readonly advanceModuleUnitLocal: (
    projectId: string,
    unitId: string,
  ) => { ok: true } | { ok: false; blockers: readonly string[] };
  /** Replace the physical executions of a project (local/offline path; persists). */
  readonly setPartExecutions: (
    projectId: string,
    parts: readonly PartInstance[],
    units: readonly ModuleUnitExecution[],
  ) => void;
  /** #1846 W5: mirror executions the server already persisted (memory only, no save). */
  readonly applyServerPartExecutions: (
    projectId: string,
    parts: readonly PartInstance[],
    units: readonly ModuleUnitExecution[],
  ) => void;
  /** #1846 W5: mirror a floor advance the server already persisted (memory only). */
  readonly applyServerItemFloorStatus: (
    projectId: string,
    itemId: string,
    status: ItemFloorStatus,
  ) => void;
  /** #1846 W5: mirror one piece the station endpoint returned (memory only). */
  readonly applyServerPart: (projectId: string, part: PartInstance) => void;
  /** #1846 W5: mirror one unit the station endpoint returned (memory only). */
  readonly applyServerModuleUnit: (projectId: string, unit: ModuleUnitExecution) => void;
  // --- Installation job (#303 / OC-070..OC-074) ---
  /** Mirror the server-persisted installation job (events stay server-side). */
  readonly setInstallationJob: (projectId: string, job: InstallationJob) => void;
  /** Apply a locally-computed installation action (offline/local workspace):
   * job plus the pure-action lifecycle events, persisted by the normal channel. */
  readonly applyInstallationProject: (projectId: string, project: Project) => void;
  /** `savedByServer`: the server already stored it, so it is shown, not saved again. */
  readonly applyMaterialPlanningProject: (projectId: string, project: Project, savedByServer?: boolean) => void;
  readonly applyQualityProject: (projectId: string, project: Project) => void;
  /** Job costing (#304): apply a costing action result to the stored project. */
  readonly applyCostingProject: (projectId: string, project: Project) => void;
  /** PROD-3.2 — stamp export revision after factory pack/export. */
  readonly recordProductionExport: (projectId: string) => void;
  /** PROD-3.2 — ensure OP revision when opening plant-ready order. */
  readonly ensureProductionRevision: (projectId: string) => void;
  readonly duplicateWithScenarioB: (
    projectId: string,
    role: string,
    choiceId: string,
    onNavigateToNewProject?: (id: string) => void,
  ) => void;

  // --- Project Photos (CRM Phase 1) ---
  readonly photos: Readonly<Record<string, readonly ProjectPhoto[]>>;
  readonly loadProjectPhotos: (projectId: string) => Promise<void>;
  readonly uploadProjectPhotos: (
    projectId: string,
    files: File[],
    stage: ProjectPhotoStage,
    caption?: string,
  ) => Promise<void>;
  readonly updateProjectPhoto: (
    projectId: string,
    photoId: string,
    updates: { stage?: ProjectPhotoStage; caption?: string; isShowcase?: boolean },
  ) => Promise<void>;
  readonly deleteProjectPhoto: (projectId: string, photoId: string) => Promise<void>;

  // --- Internal Communications & Technical Handoff (CRM Phase 2) ---
  readonly internalMessages: Readonly<Record<string, readonly ProjectInternalMessage[]>>;
  readonly loadProjectMessages: (projectId: string) => Promise<void>;
  readonly sendProjectMessage: (message: {
    projectId: string;
    messageType?: ProjectInternalMessageType;
    content: string;
    senderName?: string;
    attachments?: readonly string[];
  }) => Promise<void>;
  /** Answers whether the server took it; a refusal was already shown. */
  readonly updateProjectTechnicalWorkflow: (
    projectId: string,
    updates: {
      assignedEngineerId?: string;
      technicalStatus?: ProjectTechnicalStatus;
      surveyCompletedAt?: string;
      installationScheduledDate?: string;
      comment?: string;
    },
  ) => Promise<boolean>;

  // --- Warranty Desk & Refabrication (CRM Phase 3) ---
  readonly warranties: Readonly<Record<string, readonly WarrantyTicket[]>>;
  readonly loadProjectWarranties: (projectId: string) => Promise<void>;
  readonly createWarrantyTicket: (
    ticket: Partial<WarrantyTicket> & Pick<WarrantyTicket, 'projectId' | 'title'>,
  ) => Promise<void>;
  readonly updateWarrantyTicket: (
    ticketId: string,
    updates: Partial<WarrantyTicket>,
  ) => Promise<void>;
  readonly deleteWarrantyTicket: (ticketId: string, projectId: string) => Promise<void>;
  readonly uploadWarrantyPhoto: (
    ticketId: string,
    projectId: string,
    file: File,
    kind?: WarrantyPhotoKind,
    caption?: string,
  ) => Promise<void>;
  readonly exportWarrantyRefabricationOptimizer: (
    ticket: WarrantyTicket,
  ) => Promise<void>;

  // --- Showcase & Commercial Portfolio (CRM Phase 4) ---
  readonly showcasePhotos: readonly ShowcasePhotoItem[];
  readonly isLoadingShowcase: boolean;
  readonly showcasePhotosError: string | null;
  readonly loadShowcasePhotos: (onlyShowcase?: boolean) => Promise<void>;

  // --- Project Lifecycle & Operational Core (OC-010..OC-024) ---
  readonly releaseToProduction: (
    projectId: string,
    note?: string,
    options?: ProductionReleaseOptions,
    actor?: ProjectActor,
  ) => Promise<void>;
  readonly revokeProductionRelease: (
    projectId: string,
    reason: string,
    actor?: ProjectActor,
  ) => Promise<void>;
  readonly createChangeOrder: (
    projectId: string,
    params: {
      reason: string;
      description?: string;
      impact?: ChangeOrderImpact;
    },
    actor?: ProjectActor,
  ) => Promise<void>;
  readonly submitChangeOrder: (
    projectId: string,
    changeOrderId: string,
    actor?: ProjectActor,
  ) => Promise<void>;
  readonly approveChangeOrder: (
    projectId: string,
    changeOrderId: string,
    decisionNotes?: string,
    actor?: ProjectActor,
  ) => Promise<void>;
  readonly rejectChangeOrder: (
    projectId: string,
    changeOrderId: string,
    reason: string,
    actor?: ProjectActor,
  ) => Promise<void>;
  readonly createDesignRevision: (
    projectId: string,
    name?: string,
    description?: string,
    actor?: ProjectActor,
  ) => Promise<void>;
  readonly decideApproval: (
    projectId: string,
    approvalId: string,
    decision: 'approved' | 'rejected',
    notes?: string,
    actor?: ProjectActor,
  ) => Promise<void>;
  readonly requestApproval: (
    projectId: string,
    type: ApprovalType,
    notes?: string,
    actor?: ProjectActor,
  ) => Promise<void>;
  /** #1647: resolves false when the change was NOT recorded. */
  readonly changeCommercialStatus: (
    projectId: string,
    status: CommercialStatus,
    actor?: ProjectActor,
  ) => Promise<boolean>;
  readonly recordDeposit: (
    projectId: string,
    params: {
      amount: number;
      currency: string;
      paymentMethod?: string;
      reference?: string;
      note?: string;
    },
    actor?: ProjectActor,
  ) => Promise<boolean>;
  /**
   * #1648: commits/moves the delivery date through the server command. The
   * result carries the server verdict so the form can show it inline.
   */
  readonly commitDeliveryDate: (
    projectId: string,
    input: DeliveryCommitmentInput,
  ) => Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>;
}





interface InternalOptions {
  readonly deps: ProjectStoreDeps;
}

function defaultNewId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * #1647 — merges a server-recorded commercial event into local state WITHOUT
 * persisting (the server already owns it). A late response for a project no
 * longer in the store (session/tenant switch) is dropped.
 */
function applyServerCommercialEvent(
  set: (partial: Partial<ProjectState>) => void,
  get: () => ProjectState,
  projectId: string,
  event: ProjectEvent,
  commercialStatus?: CommercialStatus,
): void {
  const current = get().projects;
  if (!current.some((pr) => pr.id === projectId)) return;
  set({
    projects: current.map((pr) => {
      if (pr.id !== projectId) return pr;
      const events = pr.events ?? [];
      const merged = events.some((ev) => ev.id === event.id) ? events : [...events, event];
      return {
        ...pr,
        events: merged,
        ...(commercialStatus !== undefined ? { commercialStatus } : {}),
      };
    }),
  });
}

function commercialCommandErrorMessage(prefix: string, err: unknown): string {
  const detail = err instanceof Error && err.message ? err.message : '';
  return detail ? `${prefix}: ${detail}` : `${prefix}. Revisá tu conexión e intentá de nuevo.`;
}

export function createProjectStore(options: InternalOptions) {
  const newId = options.deps.newId ?? defaultNewId;
  const persistCreateProject = options.deps.createProject;
  const canPersistInlineCustomer =
    options.deps.canCreateProjectWithInlineCustomer;
  const persistCreateProjectWithInlineCustomer =
    options.deps.createProjectWithInlineCustomer;
  const canPersistUpdateInlineCustomer =
    options.deps.canUpdateProjectWithInlineCustomer;
  const persistUpdateProjectWithInlineCustomer =
    options.deps.updateProjectWithInlineCustomer;
  const persistSaveProject = options.deps.saveProject;
  const reloadProjectFromServer = options.deps.reloadProject;
  const commercialCommands = {
    available: options.deps.canRunCommercialCommands,
    recordDeposit: options.deps.recordProjectDeposit,
    setStatus: options.deps.setProjectCommercialStatus,
    commitDelivery: options.deps.commitProjectDeliveryDate,
  };
  const persistDeleteProject = options.deps.deleteProject;
  const persistCreateTemplate = options.deps.createProjectTemplate;
  const persistDeleteTemplate = options.deps.deleteProjectTemplate;
  type PendingInlineUpdate = {
    readonly signature: string;
    readonly idempotencyKey: string;
    readonly project: Project;
    readonly replacesCustomerId: string;
    readonly expectedProjectUpdatedAt: string;
  };
  // Keep the exact request identity and payload after a transport failure. A
  // repeated click for the same semantic edit reuses both, so the durable
  // server receipt can replay a commit whose first response was lost.
  const pendingInlineUpdates = new Map<string, PendingInlineUpdate>();
  // #1846 W4: one Idempotency-Key per command intention. A retry of the same
  // command with the same payload (the first response was lost) reuses it,
  // so the server replays its receipt instead of recording twice. Changed
  // data, a success or a definitive refusal start a new intention.
  const commandIntentKeys = new Map<string, { readonly signature: string; readonly key: string }>();
  function commandIntentKey(command: string, projectId: string, payload: unknown): string {
    const scope = `${command}:${projectId}`;
    const signature = JSON.stringify(payload);
    const held = commandIntentKeys.get(scope);
    if (held && held.signature === signature) return held.key;
    const key = newIdempotencyKey();
    commandIntentKeys.set(scope, { signature, key });
    return key;
  }
  function settleCommandIntent(command: string, projectId: string, err?: unknown): void {
    const retryable =
      err !== undefined &&
      !(err instanceof GraneteApiError && err.status >= 400 && err.status < 500);
    if (!retryable) commandIntentKeys.delete(`${command}:${projectId}`);
  }
  // F064: toast comes from uiStore (single source of truth). Reading fresh
  // each call avoids stale closures across re-renders.
  const toast: ToastFn = (input) => getUiStoreState().toast(input);

  /**
   * P0-2b (pre-demo audit): status transitions freeze prices through the
   * engine, and a line with missing option choices throws ResolutionError
   * synchronously. The throw used to bubble out of the click handler — the
   * ConfirmDialog stayed open with zero feedback and the user retried
   * forever. Toast an actionable message instead; callers keep their state.
   */
  function toastTransitionError(action: string, err: unknown): void {
    console.error(`Error al ${action}:`, err);
    if (err instanceof ResolutionError) {
      toast({
        type: 'error',
        message:
          'No se pudo cambiar el estado: faltan materiales/herrajes por elegir en los muebles. Revisá la lista de muebles y completá las opciones.',
      });
      return;
    }
    toast({
      type: 'error',
      message: `No se pudo cambiar el estado: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  /**
   * Replace the physical executions of a project and re-derive the legacy
   * item floor statuses from the physical truth (OC-034 bridge — same
   * derivation the server persists on every advance). Persists through the
   * regular project save channel.
   */
  function patchPartExecutions(
    set: (partial: Partial<ProjectState>) => void,
    get: () => ProjectState,
    projectId: string,
    parts: readonly PartInstance[],
    units: readonly ModuleUnitExecution[],
  ): void {
    const project = get().projects.find((p) => p.id === projectId);
    if (!project) return;
    const updated = withPartExecutions(project, parts, units);
    if (updated === project) return;
    patch(set, get, (ps) => ps.map((p) => (p.id === projectId ? updated : p)));
  }

  function withItemFloorStatus(
    project: Project,
    itemId: string,
    status: ItemFloorStatus,
  ): Project {
    const item = project.items.find((it) => it.id === itemId);
    if (!item) return project;
    const now = new Date().toISOString();
    // F092 — unified transition + audit event (manual path keeps arbitrary
    // targets for the Modules select; jumps are recorded in the note).
    const advance = advanceFloorStatus({
      projectId: project.id,
      itemId,
      current: item.floorStatus,
      target: status,
      allowJump: true,
      source: 'manual',
      now,
    });
    if (!advance.ok) return project;
    let updated = setProjectItemFloorStatus(project, itemId, advance.status, now);
    if (advance.event) updated = appendFloorEvent(updated, advance.event);
    return updated;
  }

  /**
   * #1846 W5: the station endpoints already persisted (gate + audit) what
   * the server returned. Mirror it in memory only — re-sending the whole
   * project would bump its revision on every scan and make every other
   * station and editor hit a false "someone else saved" conflict.
   */
  function mirrorServerExecutions(
    set: (partial: Partial<ProjectState>) => void,
    get: () => ProjectState,
    projectId: string,
    parts: readonly PartInstance[],
    units: readonly ModuleUnitExecution[],
  ): void {
    const project = get().projects.find((p) => p.id === projectId);
    if (!project) return;
    const updated = withPartExecutions(project, parts, units);
    if (updated === project) return;
    set({ projects: get().projects.map((p) => (p.id === projectId ? updated : p)) });
  }

  function withPartExecutions(
    project: Project,
    parts: readonly PartInstance[],
    units: readonly ModuleUnitExecution[],
  ): Project {
    let updated: Project = { ...project, partInstances: parts, moduleUnits: units };
    const itemIds = new Set<string>([
      ...parts.map((p) => p.projectItemId),
      ...units.map((u) => u.projectItemId),
    ]);
    for (const itemId of itemIds) {
      const derived = deriveLegacyItemFloorStatus(
        units.filter((u) => u.projectItemId === itemId),
        parts.filter((p) => p.projectItemId === itemId),
      );
      updated = setProjectItemFloorStatus(updated, itemId, derived, new Date().toISOString());
    }
    return updated;
  }

  /**
   * #1832 (A4): someone else saved this project after we read it; the server
   * wrote nothing. Replace the local copy with the server's (a plain set, so
   * it is not re-saved) and say so — the user repeats the last change on the
   * current version instead of overwriting it.
   */
  function recoverFromRevisionConflict(
    set: (partial: Partial<ProjectState>) => void,
    get: () => ProjectState,
    err: ProjectRevisionConflictError,
  ): void {
    toast({ type: 'error', message: err.message });
    if (!reloadProjectFromServer) return;
    reloadProjectFromServer(err.projectId)
      .then((fresh) => {
        if (!fresh) return;
        set({
          projects: get().projects.map((p) => (p.id === fresh.id ? fresh : p)),
        });
      })
      .catch((reloadErr: unknown) => {
        console.error('Error al recargar la cotización:', reloadErr);
      });
  }

  /**
   * Projects updater (reducer style). Saves only projects whose reference
   * changed vs previous list (#15). Replaces App.tsx `patchProjects` wrapper.
   */
  function patch(
    set: (partial: Partial<ProjectState>) => void,
    get: () => ProjectState,
    updater: (
      projects: readonly Project[],
    ) => readonly Project[],
  ): void {
    const prev = get().projects;
    const nextProjects = updater(prev);
    set({ projects: nextProjects });
    const prevById = new Map(prev.map((p) => [p.id, p]));
    for (const p of nextProjects) {
      if (prevById.get(p.id) !== p) {
        persistSaveProject(p).then((saved) => adoptServerPrice(set, get, p.id, saved)).catch((err: unknown) => {
          if (err instanceof ProjectRevisionConflictError) {
            recoverFromRevisionConflict(set, get, err);
            return;
          }
          console.error('Error al guardar proyecto:', err);
          // F118 S2: a save that fails because the session ended must expire
          // the session, and must not toast on the login screen after logout.
          const message = err instanceof Error ? err.message : String(err);
          const workspaceState = useWorkspaceStore.getState();
          if (workspaceState.session === null) return;
          if (/401|unauthorized/i.test(message) && workspaceState.session === 'auth') {
            workspaceState.markSessionEnded('expired');
            return;
          }
          toast(projectSaveFailureToast(err, 'No se pudieron guardar los cambios en el servidor.'));
        });
      }
    }
  }

  return create<ProjectState>()((set, get) => ({
    projects: [],
    projectTemplates: [],
    backendBreakdown: null,
    breakdownLoading: false,
    breakdownError: null,
    photos: {},

    // --- Lifecycle ---

    setProjects: (projects) => set({ projects }),
    setProjectTemplates: (templates) =>
      set({ projectTemplates: templates }),
    clearBreakdown: () =>
      set({
        backendBreakdown: null,
        breakdownLoading: false,
        breakdownError: null,
      }),

    // --- Project CRUD ---
    createProject: (draft, catalog, actor) => {
      const now = new Date().toISOString();
      // #712: "Nuevo cliente" on a server-backed session must run as ONE
      // backend transaction. The UI never mints a customer id for this path —
      // the project goes out with customer_id '' + inline_customer_name and
      // the server returns the persisted identity. Guest/local sessions keep
      // the legacy local resolution (single local store, no FK boundary).
      const inlineCustomerName =
        draft.customerId.trim() === ''
          ? (draft.customerName ?? '').trim()
          : '';
      const useAtomicInline =
        inlineCustomerName !== '' &&
        (canPersistInlineCustomer?.() ?? false) &&
        !!persistCreateProjectWithInlineCustomer;
      const resolved = useAtomicInline
        ? { customerId: '', customers: [...(catalog.customers ?? [])] }
        : resolveCustomerFromDraft(draft, catalog.customers ?? [], newId);
      const updatedCatalog = { ...catalog, customers: resolved.customers };
      const meta = draftToProjectMeta(draft, resolved.customerId);
      const ownerUserId = resolveOwnerOnCreateRoles(
        actor.id,
        rolesOfUser(actor),
        draft.ownerUserId,
      );
      const base: Project = {
        id: newId(),
        ...meta,
        ownerUserId,
        createdBy: actor.id,
        status: 'draft',
        items: [],
        createdAt: now,
        updatedAt: now,
        // #738 review: a project born into the guest/local tool gets the
        // POSITIVE pre-Digital-Thread signal (the local tool is DT-free by
        // construction). On server-backed sessions the field stays absent on
        // this optimistic object — the server response carries the
        // authoritative projection.
        ...(useWorkspaceStore.getState().session === 'guest'
          ? { hasDigitalThreadContext: false as const }
          : {}),
      };
      // Capture snapshot if created already as quoted/accepted (PRD §7.4).
      let project: Project;
      try {
        project = transitionProjectStatus(
          base,
          meta.status,
          updatedCatalog,
          now,
        );
      } catch (err) {
        toastTransitionError('crear la cotización', err);
        return;
      }

      if (useAtomicInline) {
        // No optimistic state: the pair exists only after the server commits.
        // On success, local state adopts the ENTITIES the server returned —
        // the 201 payload is the authority (server-resolved identity,
        // timestamps, orgs, defaults and caller-scoped projections), never a
        // local reconstruction of what was sent. Both reconcile BY ID so a
        // concurrent refresh/reconciliation can never leave two entries for
        // the same identity. On failure nothing local survives and the server
        // rolled the customer back too (#712 atomicity).
        void persistCreateProjectWithInlineCustomer!(
          project,
          inlineCustomerName,
        ).then(
          (created) => {
            set({ projects: upsertById(get().projects, created.project) });
            // Local-only catalog upsert — the server already persisted the
            // pair; re-saving the whole catalog would resurrect the unordered
            // parallel channel that caused the original FK failure.
            const currentCatalog = getCatalogStoreState().catalog;
            if (currentCatalog) {
              getCatalogStoreState().setCatalog({
                ...currentCatalog,
                customers: upsertById(
                  currentCatalog.customers ?? [],
                  created.customer,
                ),
              });
            }
            toast({ type: 'success', message: `✓ "${meta.name}" creado` });
          },
          (err) => {
            console.error('Error al crear proyecto con cliente nuevo:', err);
            toast({
              type: 'error',
              message: factoryRefusalMessage(err) ?? 'No se pudo guardar la cotización en el servidor',
            });
          },
        );
        return;
      }

      // Persist only a newly created customer. Re-saving an unchanged list
      // rewrites the entire catalog during unrelated draft quote creation.
      if (resolved.customers.length > (catalog.customers ?? []).length) {
        getCatalogStoreState().upsertCustomers(resolved.customers);
      }

      set({ projects: [...get().projects, project] });

      persistCreateProject(project).catch((err) => {
        console.error('Error al crear proyecto:', err);
        const refusal = factoryRefusalMessage(err);
        // The server did not create it: nothing to keep on screen (#453).
        if (refusal) set({ projects: get().projects.filter((p) => p.id !== project.id) });
        toast({
          type: 'error',
          message: refusal ?? 'No se pudo guardar la cotización en el servidor',
        });
      });
      toast({ type: 'success', message: `✓ "${meta.name}" creado` });
    },

    updateProject: (id, draft, catalog, actor) => {
      const now = new Date().toISOString();
      // #714: "Nuevo cliente" while EDITING must run as ONE backend
      // transaction on server-backed sessions — a locally minted customer id
      // may never travel in the PUT (the FK race #712 fixed for create).
      // Guest/local sessions keep the legacy local resolution (single local
      // store, no FK boundary).
      const inlineCustomerName =
        draft.customerId.trim() === ''
          ? (draft.customerName ?? '').trim()
          : '';
      const useAtomicInline =
        inlineCustomerName !== '' &&
        (canPersistUpdateInlineCustomer?.() ?? false) &&
        !!persistUpdateProjectWithInlineCustomer;
      const resolved = useAtomicInline
        ? { customerId: '', customers: [...(catalog.customers ?? [])] }
        : resolveCustomerFromDraft(draft, catalog.customers ?? [], newId);
      const updatedCatalog = { ...catalog, customers: resolved.customers };
      const meta = draftToProjectMeta(draft, resolved.customerId);

      const existing = get().projects.find((p) => p.id === id);
      if (!existing) return;
      // #257: commercial meta only while draft (status via workflow buttons).
      if (!projectAllowsContentMutation(existing.status)) {
        toast({
          type: 'error',
          message: 'Cotización cerrada: no se puede editar. Reabrí a borrador (gerente).',
        });
        return;
      }

      const withMeta: Project = {
        ...existing,
        name: meta.name,
        customerId: meta.customerId,
        currency: meta.currency,
        marginFactor: meta.marginFactor,
        laborFixedCost: meta.laborFixedCost,
        notes: meta.notes,
        // Keep existing status — meta form no longer changes lifecycle (#257).
        ownerUserId: resolveOwnerOnUpdateRoles(
          rolesOfUser(actor),
          existing.ownerUserId,
          draft.ownerUserId,
        ),
        updatedAt: now,
      };
      // Status stays draft; no transition via meta.
      const withTransition = transitionProjectStatus(
        withMeta,
        existing.status,
        updatedCatalog,
        now,
      );
      const updatedProject = snapshotOnStatusChange(
        withTransition,
        existing.status,
      );

      if (useAtomicInline && persistUpdateProjectWithInlineCustomer) {
        const signature = JSON.stringify({
          id,
          replacesCustomerId: existing.customerId,
          expectedProjectUpdatedAt: existing.updatedAt,
          inlineCustomerName,
          name: meta.name,
          currency: meta.currency,
          marginFactor: meta.marginFactor,
          laborFixedCost: meta.laborFixedCost,
          notes: meta.notes,
          ownerUserId: updatedProject.ownerUserId,
        });
        const previous = pendingInlineUpdates.get(id);
        const intention: PendingInlineUpdate =
          previous?.signature === signature
            ? previous
            : {
                signature,
                idempotencyKey: newIdempotencyKey(),
                project: updatedProject,
                replacesCustomerId: existing.customerId,
                expectedProjectUpdatedAt: existing.updatedAt,
              };
        pendingInlineUpdates.set(id, intention);

        persistUpdateProjectWithInlineCustomer(
          intention.project,
          inlineCustomerName,
          {
            replacesCustomerId: intention.replacesCustomerId,
            expectedProjectUpdatedAt: intention.expectedProjectUpdatedAt,
            idempotencyKey: intention.idempotencyKey,
          },
        ).then(
          ({ project: serverProject, customer: serverCustomer }) => {
            // A later edit owns the local state; never let an older response
            // overwrite it. Its server result will be observed on refresh.
            if (pendingInlineUpdates.get(id)?.idempotencyKey !== intention.idempotencyKey) {
              return;
            }
            pendingInlineUpdates.delete(id);
            set({ projects: upsertById(get().projects, serverProject) });
            const currentCatalog = getCatalogStoreState().catalog;
            if (currentCatalog) {
              getCatalogStoreState().setCatalog({
                ...currentCatalog,
                customers: upsertById(
                  currentCatalog.customers ?? [],
                  serverCustomer,
                ),
              });
            }
            toast({ type: 'success', message: '✓ Cambios guardados' });
          },
          (err) => {
            if (pendingInlineUpdates.get(id)?.idempotencyKey !== intention.idempotencyKey) {
              return;
            }
            console.error('Error al actualizar proyecto con cliente nuevo:', err);
            toast({
              type: 'error',
              message:
                err instanceof ProjectInlineUpdateHttpError && err.status === 409
                  ? 'La cotización cambió en el servidor. Recargá antes de volver a guardar.'
                  : 'No se pudo guardar el proyecto. Reintentá en unos segundos.',
            });
          },
        );
        return;
      }

      // F062 bug fix: persist customers via catalogStore.
      getCatalogStoreState().upsertCustomers(resolved.customers);

      set({
        projects: get().projects.map((p) =>
          p.id === id ? updatedProject : p,
        ),
      });

      persistSaveProject(updatedProject).catch((err) => {
        if (err instanceof ProjectRevisionConflictError) {
          recoverFromRevisionConflict(set, get, err);
          return;
        }
        console.error('Error al guardar proyecto:', err);
        toast(projectSaveFailureToast(err, 'No se pudo guardar el proyecto. Reintentá en unos segundos.'));
      });
      toast({ type: 'success', message: '✓ Cambios guardados' });
    },

    deleteProject: (id, onProjectDeleted) => {
      // #1846 W3: the project leaves the list only once the server deleted
      // it. A refusal (409 history, 403 not the owner organization) keeps it
      // where it was and shows the server's reason.
      persistDeleteProject(id).then(
        () => {
          set({ projects: get().projects.filter((p) => p.id !== id) });
          onProjectDeleted?.(id);
          toast({ type: 'info', message: 'Cotización eliminada' });
        },
        (err: unknown) => {
          console.error('Error al eliminar proyecto:', err);
          if (useWorkspaceStore.getState().session === null) return;
          toast({ type: 'error', message: deleteRefusalMessage(err, 'No se pudo eliminar la cotización. Reintentá en unos segundos.') });
        },
      );
    },

    duplicateProjectById: async (id, draft, catalog, actor) => {
      const source = get().projects.find((p) => p.id === id);
      if (!source) return;
      const now = new Date().toISOString();
      if (!draft) {
        const copy = deepCopyProject(source, {
          newId: newId(),
          itemIdFactory: newId,
          nowIso: now,
        });
        set({ projects: [...get().projects, copy] });
        try {
          await persistCreateProject(copy);
        } catch (err) {
          // Rollback del insert optimista: el rechazo del servidor nunca
          // deja una cotización fantasma (#1610).
          set({ projects: get().projects.filter((p) => p.id !== copy.id) });
          console.error('Error al duplicar proyecto:', err);
          toast({
            type: 'error',
            message: factoryRefusalMessage(err) ?? 'No se pudo guardar el duplicado en el servidor',
          });
          throw err;
        }
        toast({ type: 'success', message: `✓ Duplicado como ${copy.name}` });
        return;
      }

      const inlineCustomerName =
        draft.customerId.trim() === ''
          ? (draft.customerName ?? '').trim()
          : '';
      const useAtomicInline =
        inlineCustomerName !== '' &&
        (canPersistInlineCustomer?.() ?? false) &&
        !!persistCreateProjectWithInlineCustomer;
      const resolved = useAtomicInline
        ? { customerId: '', customers: [...(catalog?.customers ?? [])] }
        : resolveCustomerFromDraft(draft, catalog?.customers ?? [], newId);
      const meta = draftToProjectMeta(draft, resolved.customerId);
      const ownerUserId = actor
        ? resolveOwnerOnCreateRoles(actor.id, rolesOfUser(actor), draft.ownerUserId)
        : (draft.ownerUserId.trim() || source.ownerUserId);

      const baseCopy = deepCopyProject(source, {
        newId: newId(),
        itemIdFactory: newId,
        nowIso: now,
        newName: meta.name,
      });
      const copy: Project = {
        ...baseCopy,
        // Mismos metadatos editables que createProject (#1610): superficie de
        // autoría, ingeniero asignado, fecha de instalación, etc.
        ...meta,
        status: 'draft',
        ownerUserId,
        createdBy: actor?.id ?? source.createdBy,
        ...(source.measureDefaults ? { measureDefaults: source.measureDefaults } : {}),
        ...(useWorkspaceStore.getState().session === 'guest'
          ? { hasDigitalThreadContext: false as const }
          : {}),
      };

      if (useAtomicInline) {
        try {
          const created = await persistCreateProjectWithInlineCustomer!(
            copy,
            inlineCustomerName,
          );
          set({ projects: upsertById(get().projects, created.project) });
          const currentCatalog = getCatalogStoreState().catalog;
          if (currentCatalog) {
            getCatalogStoreState().setCatalog({
              ...currentCatalog,
              customers: upsertById(
                currentCatalog.customers ?? [],
                created.customer,
              ),
            });
          }
          toast({
            type: 'success',
            message: `✓ Duplicado como ${created.project.name}`,
          });
        } catch (err) {
          console.error('Error al duplicar proyecto con cliente nuevo:', err);
          toast({
            type: 'error',
            message: factoryRefusalMessage(err) ?? 'No se pudo guardar el duplicado en el servidor',
          });
          throw err;
        }
        return;
      }

      if (resolved.customers.length > (catalog?.customers ?? []).length) {
        getCatalogStoreState().upsertCustomers(resolved.customers);
      }

      set({ projects: [...get().projects, copy] });
      try {
        await persistCreateProject(copy);
      } catch (err) {
        set({ projects: get().projects.filter((p) => p.id !== copy.id) });
        console.error('Error al duplicar proyecto:', err);
        toast({
          type: 'error',
          message: factoryRefusalMessage(err) ?? 'No se pudo guardar el duplicado en el servidor',
        });
        throw err;
      }
      toast({ type: 'success', message: `✓ Duplicado como ${copy.name}` });
    },

    /** F036: accepted → produced (click-only; no export gate). */
    markProjectProduced: (id, catalog, profileDemand) => {
      const project = get().projects.find((p) => p.id === id);
      if (!project || project.status !== 'accepted') return;
      const now = new Date().toISOString();
      const cat = catalog ?? getCatalogStoreState().catalog ?? {
        materials: [],
        edges: [],
        hardware: [],
        categories: [],
        optionGroups: [],
        modules: [],
      };
      let withTransition: Project;
      try {
        withTransition = transitionProjectStatus(project, 'produced', cat, now, profileDemand);
      } catch (err) {
        toastTransitionError('marcar la producción', err);
        return;
      }
      const updated = snapshotOnStatusChange(withTransition, 'produced');
      patch(set, get, (ps) => ps.map((p) => (p.id === id ? updated : p)));
      toast({ type: 'success', message: '✓ Marcada en producción' });
    },

    // --- Engineering lifecycle (roadmap-screens 2a). All persist via
    // patch() → saveProject PUT → engineering_log column (migration 000053).

    startEngineering: (id, byUserId) => {
      const project = get().projects.find((p) => p.id === id);
      if (!project || project.engineeringLog) return;
      const now = new Date().toISOString();
      const log = createEngineeringLog(byUserId, now);
      patch(set, get, (ps) =>
        ps.map((p) =>
          p.id === id ? { ...p, engineeringLog: log, updatedAt: now } : p,
        ),
      );
    },

    recordEngineeringGeneration: (id, byUserId) => {
      const project = get().projects.find((p) => p.id === id);
      if (!project?.engineeringLog) return;
      const now = new Date().toISOString();
      const log = recordGeneration(project.engineeringLog, byUserId, now);
      patch(set, get, (ps) =>
        ps.map((p) =>
          p.id === id ? { ...p, engineeringLog: log, updatedAt: now } : p,
        ),
      );
    },

    sendProjectToProduction: (id, byUserId, catalog) => {
      const project = get().projects.find((p) => p.id === id);
      // project-lifecycle.md §3 — engineering must be documented before the
      // handshake; no bypass without a log.
      if (!project || !canSendToProduction(project)) return;
      const now = new Date().toISOString();
      const cat = catalog ?? getCatalogStoreState().catalog ?? {
        materials: [],
        edges: [],
        hardware: [],
        categories: [],
        optionGroups: [],
        modules: [],
      };
      // Guard guarantees engineeringLog exists and is documented.
      const log = recordSentToProduction(project.engineeringLog!, byUserId, now);
      let withTransition: Project;
      try {
        withTransition = transitionProjectStatus(project, 'produced', cat, now);
      } catch (err) {
        toastTransitionError('enviar a producción', err);
        return;
      }
      const updated = snapshotOnStatusChange(withTransition, 'produced');
      patch(set, get, (ps) =>
        ps.map((p) =>
          p.id === id
            ? { ...updated, engineeringLog: log }
            : p,
        ),
      );
      toast({
        type: 'success',
        message: `✓ Enviada a producción · rev. ${log.revision}`,
      });
    },

    /** Process stage gating — Almacén releases materials to the floor. */
    releaseProjectMaterials: (id, byUserId) => {
      const project = get().projects.find((p) => p.id === id);
      if (!project || !canReleaseMaterials(project)) return;
      const now = new Date().toISOString();
      patch(set, get, (ps) =>
        ps.map((p) =>
          p.id === id
            ? {
                ...p,
                materialsRelease: { releasedBy: byUserId, releasedAt: now },
                updatedAt: now,
              }
            : p,
        ),
      );
      toast({ type: 'success', message: '✓ Material completo — liberada a producción' });
    },

    /** Explicit cancel: stamps cancelledAt, excludes from pipeline. */
    cancelProject: (id) => {
      const project = get().projects.find((p) => p.id === id);
      if (!project || project.cancelledAt) return;
      const now = new Date().toISOString();
      patch(set, get, (ps) =>
        ps.map((p) => (p.id === id ? { ...p, cancelledAt: now } : p)),
      );
      toast({ type: 'info', message: 'Cotización cancelada' });
    },

    /** Gap #3: draft→quoted, quoted→accepted. Reuses the same transition +
     *  snapshot machinery as markProduced/reopen. */
    changeProjectStatus: (id, status, catalog, profileDemand) => {
      const project = get().projects.find((p) => p.id === id);
      if (!project || project.status === status) return;
      const now = new Date().toISOString();
      const cat = catalog ?? getCatalogStoreState().catalog ?? {
        materials: [],
        edges: [],
        hardware: [],
        categories: [],
        optionGroups: [],
        modules: [],
      };
      let withTransition: Project;
      try {
        withTransition = transitionProjectStatus(project, status, cat, now, profileDemand);
      } catch (err) {
        toastTransitionError('cambiar el estado de la cotización', err);
        return;
      }
      const updated = snapshotOnStatusChange(withTransition, status);
      patch(set, get, (ps) => ps.map((p) => (p.id === id ? updated : p)));
      const label =
        status === 'quoted'
          ? '✓ Cotización enviada (precios congelados)'
          : status === 'accepted'
            ? '✓ Cotización aceptada'
            : `✓ Estado: ${status}`;
      toast({ type: 'success', message: label });
    },

    /**
     * #257: quoted → draft (vendedor OK); accepted/produced → draft only if
     * role is admin/gerente (pass actor via optional 3rd arg; store uses workspace).
     */
    reopenProject: (id, catalog, actorRoles?: readonly (string | null | undefined)[]) => {
      const project = get().projects.find((p) => p.id === id);
      if (!project) return;
      if (project.status === 'draft') return;
      if (!projectAllowsReopenToDraftRoles(project.status, actorRoles)) {
        toast({
          type: 'error',
          message:
            project.status === 'quoted'
              ? 'No se pudo reabrir la cotización.'
              : 'Después de aceptar, solo admin/gerente puede reabrir a borrador.',
        });
        return;
      }
      const now = new Date().toISOString();
      const cat = catalog ?? getCatalogStoreState().catalog ?? {
        materials: [],
        edges: [],
        hardware: [],
        categories: [],
        optionGroups: [],
        modules: [],
      };
      let withTransition: Project;
      try {
        withTransition = transitionProjectStatus(project, 'draft', cat, now);
      } catch (err) {
        toastTransitionError('reabrir la cotización', err);
        return;
      }
      const updated = snapshotOnStatusChange(withTransition, 'draft');
      patch(set, get, (ps) => ps.map((p) => (p.id === id ? updated : p)));
      toast({
        type: 'info',
        message: 'Cotización reabierta a borrador (precios descongelados)',
      });
    },

    /** Restore a project to a previous version (#200). */
    restoreProjectVersion: (id, version) => {
      const project = get().projects.find((p) => p.id === id);
      if (!project) return;
      const updated = restoreProjectVersion(project, version);
      patch(set, get, (ps) => ps.map((p) => (p.id === id ? updated : p)));
      toast({
        type: 'success',
        message: `✓ Versión ${version} restaurada`,
      });
    },

    // --- Templates ---
    saveAsTemplate: (projectId, name) => {
      const source = get().projects.find((p) => p.id === projectId);
      if (!source) return;
      const now = new Date().toISOString();
      const template: ProjectTemplate = projectToTemplate(source, {
        newId: newId(),
        name,
        nowIso: now,
      });
      set({
        projectTemplates: [...get().projectTemplates, template],
      });
      persistCreateTemplate(template).catch((err) => {
        console.error('Error al guardar plantilla:', err);
        toast({
          type: 'error',
          message: 'No se pudo guardar la plantilla en el servidor',
        });
      });
      toast({ type: 'success', message: `✓ Plantilla "${name}" guardada` });
    },

    createFromTemplate: (templateId, draft, catalog, actor) => {
      const template = get().projectTemplates.find((t) => t.id === templateId);
      if (!template) return;
      const now = new Date().toISOString();
      const resolved = resolveCustomerFromDraft(
        draft,
        catalog.customers ?? [],
        newId,
      );
      const ownerUserId = resolveOwnerOnCreateRoles(
        actor.id,
        rolesOfUser(actor),
        draft.ownerUserId,
      );
      const fromTemplate = createProjectFromTemplate(template, {
        newId: newId(),
        itemIdFactory: newId,
        nowIso: now,
        customerId: resolved.customerId,
        name: draft.name,
        ownerUserId,
        createdBy: actor.id,
      });
      const project: Project = draft.manufacturingOrganizationId
        ? { ...fromTemplate, manufacturingOrganizationId: draft.manufacturingOrganizationId }
        : fromTemplate;

      // F062 bug fix: persist customers via catalogStore.
      getCatalogStoreState().upsertCustomers(resolved.customers);

      set({ projects: [...get().projects, project] });

      persistCreateProject(project).catch((err) => {
        console.error('Error al crear proyecto desde plantilla:', err);
        const refusal = factoryRefusalMessage(err);
        if (refusal) set({ projects: get().projects.filter((p) => p.id !== project.id) });
        toast({
          type: 'error',
          message: refusal ?? 'No se pudo crear la cotización en el servidor',
        });
      });
      toast({
        type: 'success',
        message: `✓ Cotización "${draft.name}" creada desde plantilla`,
      });
    },

    deleteTemplate: (templateId) => {
      persistDeleteTemplate(templateId).then(
        () => {
          set({
            projectTemplates: get().projectTemplates.filter(
              (t) => t.id !== templateId,
            ),
          });
          toast({ type: 'info', message: '↓ Plantilla eliminada' });
        },
        (err: unknown) => {
          console.error('Error al borrar plantilla:', err);
          if (useWorkspaceStore.getState().session === null) return;
          toast({ type: 'error', message: deleteRefusalMessage(err, 'No se pudo eliminar la plantilla. Reintentá en unos segundos.') });
        },
      );
    },

    // --- Item mutations (draft only — #257) ---
    addProjectItem: (projectId, input) => {
      const existing = get().projects.find((p) => p.id === projectId);
      if (!existing || !projectAllowsContentMutation(existing.status)) {
        return undefined;
      }
      const now = new Date().toISOString();
      const item: ProjectItem = {
        id: newId(),
        moduleId: input.moduleId,
        quantity: input.quantity,
        optionChoices: input.optionChoices,
        measurePresetId: input.measurePresetId,
        ...(input.baseMode ? { baseMode: input.baseMode } : {}),
      };
      patch(set, get, (ps) =>
        ps.map((p) =>
          p.id === projectId
            ? { ...p, items: [...p.items, item], updatedAt: now }
            : p,
        ),
      );
      return item.id;
    },

    updateProjectItem: (projectId, item) => {
      const existing = get().projects.find((p) => p.id === projectId);
      if (!existing || !projectAllowsContentMutation(existing.status)) return;
      const now = new Date().toISOString();
      patch(set, get, (ps) =>
        ps.map((p) => {
          if (p.id !== projectId) return p;
          const items = p.items.map((i) => (i.id === item.id ? item : i));
          return {
            ...p,
            items,
            kitchenLayout: pruneKitchenLayoutOrClear(p.kitchenLayout, items),
            updatedAt: now,
          };
        }),
      );
    },

    removeProjectItem: (projectId, itemId) => {
      const existing = get().projects.find((p) => p.id === projectId);
      if (!existing || !projectAllowsContentMutation(existing.status)) return;
      const now = new Date().toISOString();
      patch(set, get, (ps) =>
        ps.map((p) => {
          if (p.id !== projectId) return p;
          const items = p.items.filter((i) => i.id !== itemId);
          return {
            ...p,
            items,
            kitchenLayout: pruneKitchenLayoutOrClear(p.kitchenLayout, items),
            updatedAt: now,
          };
        }),
      );
    },

    restoreProjectItems: (projectId, items, order) => {
      const existing = get().projects.find((p) => p.id === projectId);
      if (!existing || !projectAllowsContentMutation(existing.status)) return;
      if (items.length === 0) return;
      const now = new Date().toISOString();
      patch(set, get, (ps) =>
        ps.map((p) => {
          if (p.id !== projectId) return p;
          const known = new Set(p.items.map((i) => i.id));
          const restored = items.filter((it) => !known.has(it.id));
          if (restored.length === 0) return p;
          let next = [...p.items];
          if (order && order.length > 0) {
            const orderIndex = new Map(order.map((id, idx) => [id, idx]));
            const byOriginalPos = [...restored].sort(
              (a, b) =>
                (orderIndex.get(a.id) ?? order.length) -
                (orderIndex.get(b.id) ?? order.length),
            );
            for (const item of byOriginalPos) {
              const myIdx = orderIndex.get(item.id);
              let insertAt = next.length;
              if (myIdx !== undefined) {
                const successors = new Set(order.slice(myIdx + 1));
                const anchor = next.findIndex((cur) => successors.has(cur.id));
                if (anchor >= 0) insertAt = anchor;
              }
              next.splice(insertAt, 0, item);
            }
          } else {
            next = [...next, ...restored];
          }
          return { ...p, items: next, updatedAt: now };
        }),
      );
    },

    updateProjectLevelChoices: (projectId, choices) => {
      const existing = get().projects.find((p) => p.id === projectId);
      if (!existing || !projectAllowsContentMutation(existing.status)) return;
      const now = new Date().toISOString();
      patch(set, get, (ps) =>
        ps.map((p) =>
          p.id === projectId
            ? {
                ...p,
                projectLevelChoices:
                  Object.keys(choices).length > 0 ? choices : undefined,
                updatedAt: now,
              }
            : p,
        ),
      );
    },

    updateMeasureDefaults: (projectId, defaults) => {
      const existing = get().projects.find((p) => p.id === projectId);
      if (!existing || !projectAllowsContentMutation(existing.status)) return;
      const now = new Date().toISOString();
      patch(set, get, (ps) =>
        ps.map((p) =>
          p.id === projectId
            ? { ...p, measureDefaults: defaults, updatedAt: now }
            : p,
        ),
      );
    },

    updateInstallationChecklist: (projectId, installationChecklist) => {
      // Installation checklist is commercial prep — draft only (#257).
      const existing = get().projects.find((p) => p.id === projectId);
      if (!existing || !projectAllowsContentMutation(existing.status)) return;
      const now = new Date().toISOString();
      patch(set, get, (ps) =>
        ps.map((p) =>
          p.id === projectId
            ? {
                ...p,
                installationChecklist: [...installationChecklist],
                updatedAt: now,
              }
            : p,
        ),
      );
    },

    updateKitchenLayout: (projectId, kitchenLayout) => {
      const existing = get().projects.find((p) => p.id === projectId);
      if (!existing || !projectAllowsContentMutation(existing.status)) return;
      const now = new Date().toISOString();
      patch(set, get, (ps) =>
        ps.map((p) =>
          p.id === projectId
            ? {
                ...p,
                // Multi-space: empty active space must NOT wipe other ambientes.
                kitchenLayout: isKitchenLayoutEmpty(kitchenLayout)
                  ? undefined
                  : kitchenLayout,
                updatedAt: now,
              }
            : p,
        ),
      );
    },

    acquirePlanEditSession: (projectId, actor) => {
      const project = get().projects.find((p) => p.id === projectId);
      if (!project) return false;
      const next = acquirePlanEditSessionDomain(project.planEditSession, actor);
      if (!next) return false;
      // Already hold a live session: skip patch so open Proyectar does not
      // thrash project → re-render → effect loops (Maximum update depth).
      const cur = project.planEditSession;
      if (
        cur &&
        cur.userId === next.userId &&
        cur.userName === next.userName
      ) {
        const exp = Date.parse(cur.expiresAt);
        if (Number.isFinite(exp) && exp > Date.now()) {
          return true;
        }
      }
      const now = new Date().toISOString();
      patch(set, get, (ps) =>
        ps.map((p) =>
          p.id === projectId
            ? { ...p, planEditSession: next, updatedAt: now }
            : p,
        ),
      );
      return true;
    },

    renewPlanEditSession: (projectId, actor) => {
      const project = get().projects.find((p) => p.id === projectId);
      if (!project) return false;
      const next = renewPlanEditSessionDomain(project.planEditSession, actor);
      if (!next) return false;
      const now = new Date().toISOString();
      patch(set, get, (ps) =>
        ps.map((p) =>
          p.id === projectId
            ? { ...p, planEditSession: next, updatedAt: now }
            : p,
        ),
      );
      return true;
    },

    releasePlanEditSession: (projectId, userId) => {
      const project = get().projects.find((p) => p.id === projectId);
      if (!project) return;
      const next = releasePlanEditSessionDomain(project.planEditSession, userId);
      const now = new Date().toISOString();
      patch(set, get, (ps) =>
        ps.map((p) => {
          if (p.id !== projectId) return p;
          if (next === undefined) {
            const { planEditSession: _drop, ...rest } = p;
            return { ...rest, updatedAt: now };
          }
          return { ...p, planEditSession: next, updatedAt: now };
        }),
      );
    },

    applyScenarioB: (projectId, role, choiceId) => {
      const now = new Date().toISOString();
      const project = get().projects.find((p) => p.id === projectId);
      if (!project || project.status !== 'draft') {
        toast({
          type: 'error',
          message: 'Solo se puede aplicar el escenario B en borrador',
        });
        return;
      }
      const updated = applyRoleChoiceToProject(project, role, choiceId, now);
      patch(set, get, (ps) => ps.map((p) => (p.id === projectId ? updated : p)));
      toast({
        type: 'success',
        message: '✓ Escenario B aplicado a la cotización',
      });
    },

    importNestingResult: (projectId, nestingImport) => {
      const now = new Date().toISOString();
      patch(set, get, (ps) =>
        ps.map((p) =>
          p.id === projectId
            ? { ...p, nestingImport, updatedAt: now }
            : p,
        ),
      );
      toast({ type: 'success', message: '✓ Nesting importado' });
    },

    saveCutPlan: (projectId, cutPlan) => {
      const now = new Date().toISOString();
      patch(set, get, (ps) =>
        ps.map((p) =>
          p.id === projectId
            ? { ...p, cutPlan, updatedAt: now }
            : p,
        ),
      );
      toast({ type: 'success', message: '✓ Plan de corte guardado en el proyecto' });
    },

    setItemFloorStatus: (projectId, itemId, status) => {
      const project = get().projects.find((p) => p.id === projectId);
      if (!project) return;
      const updated = withItemFloorStatus(project, itemId, status);
      if (updated === project) return;
      patch(set, get, (ps) =>
        ps.map((p) => (p.id === projectId ? updated : p)),
      );
    },

    applyServerItemFloorStatus: (projectId, itemId, status) => {
      // #1846 W5: the floor endpoint already persisted the advance and its
      // audit event; mirror it in memory without re-saving the project.
      const project = get().projects.find((p) => p.id === projectId);
      if (!project) return;
      const updated = withItemFloorStatus(project, itemId, status);
      if (updated === project) return;
      set({ projects: get().projects.map((p) => (p.id === projectId ? updated : p)) });
    },

    // --- Physical part/unit execution (#301) — local mirrors of the
    // server endpoints; the API path calls the endpoints and then these
    // setters with the server-returned entities (single source of truth).
    advancePartInstanceLocal: (projectId, partId) => {
      const project = get().projects.find((p) => p.id === projectId);
      if (!project?.partInstances) return;
      const idx = project.partInstances.findIndex((p) => p.id === partId);
      if (idx === -1) return;
      const part = project.partInstances[idx];
      if (!part) return;
      const currentOp = part.requiredOperations[part.currentOperationIndex];
      if (!currentOp) return;
      const advanced = advancePartOperationDomain(part, currentOp.type, {
        at: new Date().toISOString(),
      });
      if (advanced === part) return;
      const parts = project.partInstances.map((p) => (p.id === partId ? advanced : p));
      patchPartExecutions(set, get, projectId, parts, project.moduleUnits ?? []);
    },

    advanceModuleUnitLocal: (projectId, unitId) => {
      const project = get().projects.find((p) => p.id === projectId);
      if (!project?.moduleUnits) return { ok: false, blockers: ['sin unidades físicas'] };
      const idx = project.moduleUnits.findIndex((u) => u.id === unitId);
      if (idx === -1) return { ok: false, blockers: ['unidad no encontrada'] };
      const unit = project.moduleUnits[idx];
      if (!unit) return { ok: false, blockers: ['unidad no encontrada'] };
      const next = nextModuleUnitStatus(unit.status);
      if (!next) return { ok: false, blockers: ['la unidad ya está instalada'] };
      if (next === 'assembly' && unit.status === 'awaiting_parts') {
        const readiness = checkAssemblyReadiness(unit, project.partInstances ?? [], {
          currentProductionRevision: releaseAuthorityOf(project)?.releaseId,
        });
        if (!readiness.isReady) {
          return { ok: false, blockers: readiness.blockers };
        }
      }
      // QC gate (OC-062): packaging requires the approved per-unit checklist —
      // local mirror of the server-side gate.
      if (next === 'packaged' && unit.status === 'module_qc') {
        const gate = evaluateUnitQcGate(unit, project.quality);
        if (!gate.ready) {
          return { ok: false, blockers: gate.checks.filter((c) => !c.passed).map((c) => c.details) };
        }
      }
      const advanced = advanceModuleUnitStatusDomain(unit, next, { at: new Date().toISOString() });
      if (advanced === unit) return { ok: false, blockers: ['transición inválida'] };
      const units = project.moduleUnits.map((u) => (u.id === unitId ? advanced : u));
      patchPartExecutions(set, get, projectId, project.partInstances ?? [], units);
      return { ok: true };
    },

    setPartExecutions: (projectId, parts, units) => {
      patchPartExecutions(set, get, projectId, parts, units);
    },

    applyServerPartExecutions: (projectId, parts, units) => {
      mirrorServerExecutions(set, get, projectId, parts, units);
    },

    applyServerPart: (projectId, part) => {
      const project = get().projects.find((p) => p.id === projectId);
      if (!project?.partInstances?.some((p) => p.id === part.id)) return;
      mirrorServerExecutions(
        set,
        get,
        projectId,
        project.partInstances.map((p) => (p.id === part.id ? part : p)),
        project.moduleUnits ?? [],
      );
    },

    applyServerModuleUnit: (projectId, unit) => {
      const project = get().projects.find((p) => p.id === projectId);
      if (!project?.moduleUnits?.some((u) => u.id === unit.id)) return;
      mirrorServerExecutions(
        set,
        get,
        projectId,
        project.partInstances ?? [],
        project.moduleUnits.map((u) => (u.id === unit.id ? unit : u)),
      );
    },

    // --- Installation job (#303) — mirrors of the server endpoints; the API
    // path calls the installation endpoints and then these setters with the
    // server-returned job (audit events are server-authoritative).
    setInstallationJob: (projectId, job) => {
      const project = get().projects.find((p) => p.id === projectId);
      if (!project || project.installation === job) return;
      // #1846 W5: the installation endpoints persisted the job (the project
      // PUT ignores a client copy anyway); mirror it without re-saving.
      set({
        projects: get().projects.map((p) =>
          p.id === projectId ? { ...p, installation: job } : p,
        ),
      });
    },

    applyInstallationProject: (projectId, updated) => {
      const project = get().projects.find((p) => p.id === projectId);
      if (!project || updated === project) return;
      patch(set, get, (ps) => ps.map((p) => (p.id === projectId ? updated : p)));
    },

    // --- Material planning + quality (#302) — same mirror pattern: the API
    // path calls the dedicated endpoints and applies the server-returned
    // project; local mode runs the pure actions and applies the result.
    applyMaterialPlanningProject: (projectId, updated, savedByServer = false) => {
      const project = get().projects.find((p) => p.id === projectId);
      if (!project || updated === project) return;
      if (savedByServer) {
        set({ projects: get().projects.map((p) => (p.id === projectId ? updated : p)) });
        return;
      }
      patch(set, get, (ps) => ps.map((p) => (p.id === projectId ? updated : p)));
    },

    applyQualityProject: (projectId, updated) => {
      const project = get().projects.find((p) => p.id === projectId);
      if (!project || updated === project) return;
      patch(set, get, (ps) => ps.map((p) => (p.id === projectId ? updated : p)));
    },

    applyCostingProject: (projectId, updated) => {
      const project = get().projects.find((p) => p.id === projectId);
      if (!project || updated === project) return;
      patch(set, get, (ps) => ps.map((p) => (p.id === projectId ? updated : p)));
    },

    recordProductionExport: (projectId) => {
      const project = get().projects.find((p) => p.id === projectId);
      if (!project) return;
      const now = new Date().toISOString();
      const updated = recordProductionExportDomain(project, now);
      patch(set, get, (ps) =>
        ps.map((p) => (p.id === projectId ? updated : p)),
      );
    },

    ensureProductionRevision: (projectId) => {
      const project = get().projects.find((p) => p.id === projectId);
      if (!project) return;
      if (project.status !== 'accepted' && project.status !== 'produced') return;
      const now = new Date().toISOString();
      const updated = ensureProductionRevisionDomain(project, now);
      if (updated === project) return;
      patch(set, get, (ps) =>
        ps.map((p) => (p.id === projectId ? updated : p)),
      );
    },

    duplicateWithScenarioB: (projectId, role, choiceId, onNavigateToNewProject) => {
      const source = get().projects.find((p) => p.id === projectId);
      if (!source) return;
      const now = new Date().toISOString();
      const copy = deepCopyProject(source, {
        newId: newId(),
        itemIdFactory: newId,
        nowIso: now,
      });
      const withB = applyRoleChoiceToProject(copy, role, choiceId, now);
      set({ projects: [...get().projects, withB] });
      persistCreateProject(withB).catch((err) => {
        console.error('Error al duplicar con escenario B:', err);
        toast({
          type: 'error',
          message: factoryRefusalMessage(err) ?? 'No se pudo guardar el duplicado en el servidor',
        });
      });
      toast({
        type: 'success',
        message: '✓ Cotización duplicada con escenario B',
      });
      onNavigateToNewProject?.(withB.id);
    },

    // --- Project Photos (CRM Phase 1) ---
    loadProjectPhotos: async (projectId: string) => {
      if (!options.deps.getProjectPhotos) return;
      try {
        const items = await options.deps.getProjectPhotos(projectId);
        set((state) => ({
          photos: { ...state.photos, [projectId]: items },
        }));
      } catch (err) {
        console.error('Error loading project photos:', err);
      }
    },

    uploadProjectPhotos: async (
      projectId: string,
      files: File[],
      stage: ProjectPhotoStage,
      caption?: string,
    ) => {
      if (!options.deps.uploadProjectPhoto) return;
      try {
        const uploaded = await Promise.all(
          files.map((f) => options.deps.uploadProjectPhoto!(projectId, f, stage, caption)),
        );
        set((state) => {
          const existing = state.photos[projectId] ?? [];
          return {
            photos: {
              ...state.photos,
              [projectId]: [...uploaded, ...existing],
            },
          };
        });
        toast({ type: 'success', message: `${files.length} foto(s) subida(s) con éxito` });
      } catch (err) {
        console.error('Error uploading project photos:', err);
        toast({ type: 'error', message: 'Error al subir fotos' });
      }
    },

    updateProjectPhoto: async (
      projectId: string,
      photoId: string,
      updates: { stage?: ProjectPhotoStage; caption?: string; isShowcase?: boolean },
    ) => {
      // Optimistic update
      set((state) => {
        const existing = state.photos[projectId] ?? [];
        const next = existing.map((p) => (p.id === photoId ? { ...p, ...updates } : p));
        return {
          photos: { ...state.photos, [projectId]: next },
        };
      });
      if (options.deps.updateProjectPhoto) {
        try {
          await options.deps.updateProjectPhoto(projectId, photoId, updates);
        } catch (err) {
          console.error('Error updating project photo:', err);
          void get().loadProjectPhotos(projectId);
        }
      }
    },

    deleteProjectPhoto: async (projectId: string, photoId: string) => {
      // Optimistic delete
      set((state) => {
        const existing = state.photos[projectId] ?? [];
        const next = existing.filter((p) => p.id !== photoId);
        return {
          photos: { ...state.photos, [projectId]: next },
        };
      });
      if (options.deps.deleteProjectPhoto) {
        try {
          await options.deps.deleteProjectPhoto(projectId, photoId);
          toast({ type: 'success', message: 'Foto eliminada' });
        } catch (err) {
          console.error('Error deleting project photo:', err);
          toast({ type: 'error', message: 'Error al eliminar foto' });
          void get().loadProjectPhotos(projectId);
        }
      }
    },

    // --- Internal Communications & Technical Handoff (CRM Phase 2) ---
    internalMessages: {},

    loadProjectMessages: async (projectId: string) => {
      if (!options.deps.getProjectInternalMessages) return;
      try {
        const msgs = await options.deps.getProjectInternalMessages(projectId);
        set((state) => ({
          internalMessages: {
            ...state.internalMessages,
            [projectId]: msgs,
          },
        }));
      } catch (err) {
        console.error('Failed to load project internal messages', err);
      }
    },

    sendProjectMessage: async (message) => {
      if (!options.deps.createProjectInternalMessage) return;
      try {
        const created = await options.deps.createProjectInternalMessage(message);
        set((state) => {
          const current = state.internalMessages[message.projectId] ?? [];
          return {
            internalMessages: {
              ...state.internalMessages,
              [message.projectId]: [...current, created],
            },
          };
        });
        toast({ type: 'success', message: 'Mensaje enviado correctamente' });
      } catch (err) {
        toast({
          type: 'error',
          message: `Error al enviar mensaje: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    },

    updateProjectTechnicalWorkflow: async (projectId, updates) => {
      if (!options.deps.updateProjectTechnicalWorkflow) {
        patch(set, get, (prev) =>
          prev.map((p) => {
            if (p.id !== projectId) return p;
            return {
              ...p,
              assignedEngineerId:
                updates.assignedEngineerId !== undefined
                  ? updates.assignedEngineerId
                  : p.assignedEngineerId,
              technicalStatus: updates.technicalStatus ?? p.technicalStatus,
              surveyCompletedAt: updates.surveyCompletedAt ?? p.surveyCompletedAt,
              installationScheduledDate:
                updates.installationScheduledDate ?? p.installationScheduledDate,
              updatedAt: new Date().toISOString(),
            };
          }),
        );
        return true;
      }
      try {
        const updated = await options.deps.updateProjectTechnicalWorkflow(
          projectId,
          updates,
        );
        patch(set, get, (prev) =>
          prev.map((p) => (p.id === projectId ? updated : p)),
        );

        if (options.deps.getProjectInternalMessages) {
          const msgs = await options.deps.getProjectInternalMessages(projectId);
          set((state) => ({
            internalMessages: {
              ...state.internalMessages,
              [projectId]: msgs,
            },
          }));
        }
        toast({ type: 'success', message: 'Flujo técnico actualizado' });
        return true;
      } catch (err) {
        toast({
          type: 'error',
          message: `Error al actualizar flujo técnico: ${err instanceof Error ? err.message : String(err)}`,
        });
        return false;
      }
    },

    // --- Warranty Desk (CRM Phase 3) ---
    warranties: {},

    loadProjectWarranties: async (projectId: string) => {
      if (!options.deps.getWarrantyTickets) return;
      try {
        const tickets = await options.deps.getWarrantyTickets({ projectId });
        set((state) => ({
          warranties: {
            ...state.warranties,
            [projectId]: tickets,
          },
        }));
      } catch (err) {
        console.error('Failed to load project warranty tickets', err);
      }
    },

    createWarrantyTicket: async (ticket) => {
      if (!options.deps.createWarrantyTicket) return;
      try {
        const created = await options.deps.createWarrantyTicket(ticket);
        set((state) => {
          const current = state.warranties[ticket.projectId] ?? [];
          return {
            warranties: {
              ...state.warranties,
              [ticket.projectId]: [created, ...current],
            },
          };
        });
        toast({ type: 'success', message: 'Ticket de garantía creado' });
      } catch (err) {
        toast({
          type: 'error',
          message: `Error al crear ticket: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    },

    updateWarrantyTicket: async (ticketId, updates) => {
      if (!options.deps.updateWarrantyTicket) return;
      try {
        const updated = await options.deps.updateWarrantyTicket(ticketId, updates);
        set((state) => {
          const projectId = updated.projectId;
          const current = state.warranties[projectId] ?? [];
          return {
            warranties: {
              ...state.warranties,
              [projectId]: current.map((t) => (t.id === ticketId ? updated : t)),
            },
          };
        });
        toast({ type: 'success', message: 'Ticket de garantía actualizado' });
      } catch (err) {
        toast({
          type: 'error',
          message: `Error al actualizar ticket: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    },

    deleteWarrantyTicket: async (ticketId, projectId) => {
      if (!options.deps.deleteWarrantyTicket) return;
      try {
        await options.deps.deleteWarrantyTicket(ticketId);
        set((state) => {
          const current = state.warranties[projectId] ?? [];
          return {
            warranties: {
              ...state.warranties,
              [projectId]: current.filter((t) => t.id !== ticketId),
            },
          };
        });
        toast({ type: 'success', message: 'Ticket eliminado' });
      } catch (err) {
        toast({
          type: 'error',
          message: `Error al eliminar ticket: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    },

    uploadWarrantyPhoto: async (ticketId, projectId, file, kind, caption) => {
      if (!options.deps.uploadWarrantyTicketPhoto) return;
      try {
        await options.deps.uploadWarrantyTicketPhoto(ticketId, file, { kind, caption });
        if (options.deps.getWarrantyTickets) {
          const tickets = await options.deps.getWarrantyTickets({ projectId });
          set((state) => ({
            warranties: {
              ...state.warranties,
              [projectId]: tickets,
            },
          }));
        }
        toast({ type: 'success', message: 'Foto adjuntada al ticket' });
      } catch (err) {
        toast({
          type: 'error',
          message: `Error al subir foto: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    },

    exportWarrantyRefabricationOptimizer: async (ticket) => {
      try {
        const bytes = await exportWarrantyRefabricationOptimizer(ticket);
        const filename = warrantyRefabricationFilename(ticket);
        const blob = new Blob([bytes as BlobPart], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        });

        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        toast({ type: 'success', message: `Descargado: ${filename}` });
      } catch (err) {
        console.error('Error exportando re-corte a optimizer:', err);
        toast({
          type: 'error',
          message: `Error al exportar re-corte: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    },

    // --- Showcase & Commercial Portfolio (CRM Phase 4) ---
    showcasePhotos: [],
    isLoadingShowcase: false,
    showcasePhotosError: null as string | null,

    loadShowcasePhotos: async (onlyShowcase = false) => {
      if (!options.deps.listShowcasePhotos) return;
      set({ isLoadingShowcase: true, showcasePhotosError: null });
      try {
        const photos = await options.deps.listShowcasePhotos(onlyShowcase);
        set({ showcasePhotos: photos, isLoadingShowcase: false });
      } catch (err) {
        // #1142: el fallo es un estado propio — nunca se disfraza de
        // «portafolio vacío» con instrucciones de recuperación equivocadas.
        console.error('Error loading showcase photos:', err);
        set({
          isLoadingShowcase: false,
          showcasePhotosError:
            'No se pudo cargar el portafolio comercial. Revisá tu conexión e intentá de nuevo.',
        });
      }
    },

    // --- Project Lifecycle & Operational Core (OC-010..OC-024) ---

    releaseToProduction: async (projectId, note, releaseOptions, actor) => {
      const p = get().projects.find((pr) => pr.id === projectId);
      if (!p) return;
      const releasedBy = actor?.id ?? 'usuario';
      const result = createProductionRelease(p, releasedBy, note, releaseOptions);
      patch(set, get, (list) => list.map((pr) => (pr.id === projectId ? result.project : pr)));
      toast({ type: 'success', message: 'Proyecto liberado a producción exitosamente.' });
    },

    revokeProductionRelease: async (projectId, reason, actor) => {
      const p = get().projects.find((pr) => pr.id === projectId);
      if (!p) return;
      const revokedBy = actor?.id ?? 'usuario';
      const result = revokeProductionRelease(p, { revokedBy, reason });
      patch(set, get, (list) => list.map((pr) => (pr.id === projectId ? result.project : pr)));
      toast({ type: 'info', message: 'Liberación a producción revocada.' });
    },

    createChangeOrder: async (projectId, params, actor) => {
      const p = get().projects.find((pr) => pr.id === projectId);
      if (!p) return;
      const requestedBy = actor?.id ?? 'usuario';
      const result = createChangeOrder(p, {
        reason: params.reason,
        description: params.description,
        impact: params.impact,
        requestedBy,
      });
      patch(set, get, (list) => list.map((pr) => (pr.id === projectId ? result.project : pr)));
      toast({ type: 'success', message: `Orden de cambio #${result.changeOrder.number} creada.` });
    },

    submitChangeOrder: async (projectId, changeOrderId, actor) => {
      const p = get().projects.find((pr) => pr.id === projectId);
      if (!p) return;
      const submittedBy = actor?.id ?? 'usuario';
      const result = submitChangeOrder(p, changeOrderId, { submittedBy });
      patch(set, get, (list) => list.map((pr) => (pr.id === projectId ? result.project : pr)));
      toast({ type: 'info', message: 'Orden de cambio enviada para aprobación.' });
    },

    approveChangeOrder: async (projectId, changeOrderId, decisionNotes, actor) => {
      const p = get().projects.find((pr) => pr.id === projectId);
      if (!p) return;
      const approvedBy = actor?.id ?? 'usuario';
      const result = approveChangeOrder(p, changeOrderId, { approvedBy, notes: decisionNotes });
      patch(set, get, (list) => list.map((pr) => (pr.id === projectId ? result.project : pr)));
      toast({ type: 'success', message: `Orden de cambio aprobada y versionada a v${result.project.version ?? 1}.` });
    },

    rejectChangeOrder: async (projectId, changeOrderId, reason, actor) => {
      const p = get().projects.find((pr) => pr.id === projectId);
      if (!p) return;
      const rejectedBy = actor?.id ?? 'usuario';
      const result = rejectChangeOrder(p, changeOrderId, { rejectedBy, reason });
      patch(set, get, (list) => list.map((pr) => (pr.id === projectId ? result.project : pr)));
      toast({ type: 'info', message: 'Orden de cambio rechazada.' });
    },

    createDesignRevision: async (projectId, name, description, actor) => {
      const p = get().projects.find((pr) => pr.id === projectId);
      if (!p) return;
      const createdBy = actor?.id ?? 'usuario';
      const result = createDesignRevision(p, createdBy, { name, description });
      patch(set, get, (list) => list.map((pr) => (pr.id === projectId ? result.project : pr)));
      toast({ type: 'success', message: `Revisión ${result.revision.revision} creada.` });
    },

    decideApproval: async (projectId, approvalId, decision, notes, actor) => {
      const p = get().projects.find((pr) => pr.id === projectId);
      if (!p) return;
      const decidedBy = actor?.id ?? 'usuario';
      const targetApproval = p.approvals?.find((a) => a.id === approvalId);
      const result = createApproval(p, {
        type: targetApproval?.type ?? 'customer',
        status: decision === 'approved' ? 'approved' : 'rejected',
        decidedBy,
        notes,
      });
      patch(set, get, (list) => list.map((pr) => (pr.id === projectId ? result.project : pr)));
      toast({ type: 'success', message: `Aprobación ${decision === 'approved' ? 'registrada' : 'rechazada'}.` });
    },

    requestApproval: async (projectId, type, notes, actor) => {
      const p = get().projects.find((pr) => pr.id === projectId);
      if (!p) return;
      const requestedBy = actor?.id ?? 'usuario';
      const result = createApproval(p, {
        type,
        status: 'pending',
        decidedBy: requestedBy,
        notes,
      });
      patch(set, get, (list) => list.map((pr) => (pr.id === projectId ? result.project : pr)));
      toast({ type: 'info', message: `Aprobación solicitada (${type}).` });
    },

    commitDeliveryDate: async (projectId, input) => {
      if (!get().projects.some((pr) => pr.id === projectId)) {
        return { ok: false, message: 'La obra ya no está en la lista.' };
      }
      if (!commercialCommands.available?.() || !commercialCommands.commitDelivery) {
        return { ok: false, message: 'La fecha comprometida se registra en el servidor: iniciá sesión con conexión.' };
      }
      try {
        // #1648: server-authored — no optimistic date, no PUT.
        const key = commandIntentKey('delivery', projectId, input);
        const result = await commercialCommands.commitDelivery(projectId, input, key);
        settleCommandIntent('delivery', projectId);
        applyServerCommercialEvent(set, get, projectId, result.event);
        const current = get().projects;
        set({
          projects: current.map((pr) =>
            pr.id === projectId ? { ...pr, committedDeliveryDate: result.committedDeliveryDate } : pr,
          ),
        });
        toast({ type: 'success', message: 'Fecha de entrega comprometida registrada.' });
        return { ok: true };
      } catch (err) {
        settleCommandIntent('delivery', projectId, err);
        const detail = err instanceof Error && err.message ? err.message : 'Revisá tu conexión e intentá de nuevo.';
        return { ok: false, message: `No se guardó la fecha: ${detail}` };
      }
    },

    changeCommercialStatus: async (projectId, status, actor) => {
      const p = get().projects.find((pr) => pr.id === projectId);
      if (!p) return false;
      if (commercialCommands.available?.() && commercialCommands.setStatus) {
        // #1647: server-authored command — no optimistic state, no PUT.
        try {
          const key = commandIntentKey('status', projectId, status);
          const result = await commercialCommands.setStatus(projectId, status, key);
          settleCommandIntent('status', projectId);
          applyServerCommercialEvent(set, get, projectId, result.event, result.commercialStatus);
          toast({ type: 'info', message: `Estado comercial actualizado: ${result.commercialStatus}` });
          return true;
        } catch (err) {
          settleCommandIntent('status', projectId, err);
          toast({ type: 'error', message: commercialCommandErrorMessage('No se cambió el estado comercial', err) });
          return false;
        }
      }
      const byUserId = actor?.id ?? 'usuario';
      const result = setProjectCommercialStatus(p, status, byUserId);
      patch(set, get, (list) => list.map((pr) => (pr.id === projectId ? result.project : pr)));
      toast({ type: 'info', message: `Estado comercial actualizado: ${status}` });
      return true;
    },

    recordDeposit: async (projectId, params, actor) => {
      const p = get().projects.find((pr) => pr.id === projectId);
      if (!p) return false;
      const validation = validateDepositPayload({
        amount: params.amount,
        currency: params.currency || p.currency,
        paymentMethod: params.paymentMethod,
        reference: params.reference,
        note: params.note,
      });
      if (!validation.ok) {
        toast({ type: 'error', message: validation.message });
        return false;
      }
      const deposit = validation.value;
      if (commercialCommands.available?.() && commercialCommands.recordDeposit) {
        // #1647: server-authored command — the deposit exists only once the
        // server recorded it; a retry with the same key replays, never duplicates.
        try {
          const key = commandIntentKey('deposit', projectId, deposit);
          const event = await commercialCommands.recordDeposit(projectId, deposit, key);
          settleCommandIntent('deposit', projectId);
          applyServerCommercialEvent(set, get, projectId, event);
          toast({ type: 'success', message: 'Anticipo registrado en el historial del proyecto.' });
          return true;
        } catch (err) {
          settleCommandIntent('deposit', projectId, err);
          toast({ type: 'error', message: commercialCommandErrorMessage('No se registró el anticipo', err) });
          return false;
        }
      }
      const updated = recordDepositReceived(
        p,
        {
          amount: deposit.amount,
          currency: deposit.currency,
          paymentMethod: deposit.paymentMethod,
          reference: deposit.reference,
        },
        actor?.id,
        undefined,
        'web',
        deposit.note,
      );
      patch(set, get, (list) => list.map((pr) => (pr.id === projectId ? updated : pr)));
      toast({ type: 'success', message: 'Anticipo registrado en el historial del proyecto.' });
      return true;
    },
  }));
}





/**
 * A business refusal (4xx) carries the server's actionable reason — e.g.
 * "cancelala en su lugar" for a project with history (#1834). Transport
 * failures and 5xx keep the generic retry copy.
 */
/**
 * #1847 W2: a save that never reached the server is not lost — the
 * repository keeps it pending and re-sends it when the connection returns.
 * Say so instead of a generic failure.
 */
function projectSaveFailureToast(
  err: unknown,
  fallback: string,
): { type: 'warning' | 'error'; message: string } {
  if (err instanceof GraneteNetworkError) {
    return {
      type: 'warning',
      message: 'Sin conexión: el cambio no se guardó todavía. Se reenvía al volver la conexión; no cierres la pestaña.',
    };
  }
  return { type: 'error', message: fallback };
}

/** Why the server refused the factory of a new project, or null (#453). */
function factoryRefusalMessage(err: unknown): string | null {
  return err instanceof GraneteApiError && err.code.startsWith('FACTORY_') ? err.message : null;
}

function deleteRefusalMessage(err: unknown, fallback: string): string {
  if (err instanceof GraneteApiError && err.status >= 400 && err.status < 500 && err.message) {
    return err.message;
  }
  return fallback;
}

// ---------------------------------------------------------------------------
// Singleton + hook (same pattern as catalogStore)
// ---------------------------------------------------------------------------

let _singleton: ReturnType<typeof createProjectStore> | null = null;
let _lastDepsKey: string | null = null;
/**
 * Last deps captured by `ensureProjectStore`. Used by `useBackendBreakdownEffect`
 * to read fetchImpl / baseUrl / getAuthToken without re-passing them. Always
 * fresh because `ensureProjectStore` is idempotent per depsKey.
 */
let _lastDeps: ProjectStoreDeps | null = null;

function depsKey(deps: ProjectStoreDeps): string {
  return [
    deps.baseUrl,
    String(deps.createProject),
    String(deps.saveProject),
    String(deps.deleteProject),
    String(deps.createProjectTemplate),
    String(deps.deleteProjectTemplate),
    String(deps.getAuthToken),
  ].join('|');
}

export function ensureProjectStore(deps: ProjectStoreDeps): void {
  const key = depsKey(deps);
  if (_singleton && key === _lastDepsKey) {
    _lastDeps = deps; // refresh ref (functions may be stable but safer to refresh)
    return;
  }
  _singleton = createProjectStore({ deps });
  _lastDepsKey = key;
  _lastDeps = deps;
}

export function useProjectStore<T = ProjectState>(
  selector: (s: ProjectState) => T = identitySelector as (s: ProjectState) => T,
): T {
  if (!_singleton) {
    throw new Error(
      'projectStore not initialized — call ensureProjectStore(deps) first',
    );
  }
  return _singleton(selector);
}

function identitySelector<T>(s: T): T {
  return s;
}

export function getProjectStoreState(): ProjectState {
  if (!_singleton) {
    throw new Error(
      'projectStore not initialized — call ensureProjectStore(deps) first',
    );
  }
  return _singleton.getState();
}

/**
 * F118 S2: clear project data when the session ends. The store is a module
 * singleton that would otherwise keep the previous user's projects in
 * memory behind the login screen. No-op when not initialized yet.
 */
export function resetProjectStore(): void {
  if (!_singleton) return;
  _singleton.getState().setProjects([]);
  _singleton.getState().setProjectTemplates([]);
  _singleton.setState({
    backendBreakdown: null,
    breakdownLoading: false,
    breakdownError: null,
  });
}

// ---------------------------------------------------------------------------
// Backend breakdown hook (with debounce)
// ---------------------------------------------------------------------------

const BACKEND_BREAKDOWN_DEBOUNCE_MS = 300;

export async function readBackendCalculationErrorMessage(
  response: Response,
): Promise<string> {
  const fallback = `No se pudo recalcular (${response.status})`;
  try {
    const body: unknown = await response.json();
    if (
      typeof body === 'object' &&
      body !== null &&
      'message' in body &&
      typeof body.message === 'string' &&
      body.message.trim()
    ) {
      return body.message;
    }
  } catch {
    // Non-JSON body — keep the status-based fallback.
  }
  return fallback;
}

/**
 * Marks an error whose message came from the calculation endpoint's error
 * envelope — the only detail worth surfacing to the user. Network failures
 * (the fetch rejects with "Failed to fetch") and other non-HTTP errors carry
 * transport noise, not an actionable cause; those keep the generic message.
 */
export class BackendCalculationHttpError extends Error {}

const BACKEND_CALCULATION_FAILURE_MESSAGE =
  'No se pudo recalcular en el servidor; mostrando valores locales';

export function notifyBackendCalculationFailure(
  error: unknown,
  toast: ToastFn,
): string {
  const detail =
    error instanceof BackendCalculationHttpError ? error.message.trim() : '';
  const message =
    detail && !/^No se pudo recalcular \(\d+\)$/.test(detail)
      ? `${BACKEND_CALCULATION_FAILURE_MESSAGE}: ${detail}`
      : BACKEND_CALCULATION_FAILURE_MESSAGE;
  toast({ type: 'error', message });
  return message;
}

/**
 * #455: only the server knows the retail prices of a store, so the price a
 * project closed at may not be the one this browser calculated.
 */
function adoptServerPrice(
  set: (partial: Partial<ProjectState>) => void,
  get: () => ProjectState,
  projectId: string,
  saved: SavedProject | void,
): void {
  const served = saved?.priceSnapshot;
  if (!served) return;
  const local = get().projects.find((p) => p.id === projectId)?.priceSnapshot;
  if (!local || Math.abs(local.breakdown.salePrice - served.breakdown.salePrice) < 0.01) return;
  set({ projects: get().projects.map((p) => (p.id === projectId ? { ...p, priceSnapshot: served } : p)) });
}

/**
 * Fetches backend breakdown for the selected project with 300ms debounce.
 * - On success: sets `backendBreakdown`.
 * - On failure: clears breakdown, sets friendly `breakdownError`, emits toast,
 *   App.tsx falls back to local `projectQuote.breakdown`.
 * - When session !== 'auth' or no project selected: clears all breakdown state.
 *
 * Hook form: lives in the store module because the deps (fetch, baseUrl,
 * authToken) are already in the store, and toast is read from uiStore.
 * App.tsx wires it with the router-derived `selectedProjectId` +
 * `selectedProject` + `session`.
 */
export function useBackendBreakdownEffect(
  projectId: string | null,
  project: Project | undefined,
  session: 'guest' | 'auth' | null,
): void {
  useEffect(() => {
    if (!_singleton || !_lastDeps) return;
    const store = _singleton;
    const fetchImpl = _lastDeps.fetchImpl ?? globalThis.fetch;
    const baseUrl = _lastDeps.baseUrl;
    const getAuthToken = _lastDeps.getAuthToken;
    // F064: toast read from uiStore inside the effect.
    const toast: ToastFn = (input) => getUiStoreState().toast(input);

    if (session !== 'auth' || !projectId || !project) {
      store.setState({
        backendBreakdown: null,
        breakdownLoading: false,
        breakdownError: null,
      });
      return;
    }

    let active = true;
    store.setState({
      breakdownLoading: true,
      breakdownError: null,
    });

    const fetchBreakdown = async () => {
      try {
        const token = getAuthToken();
        const res = await fetchImpl(
          `${baseUrl}/projects/${projectId}/calculate`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
          },
        );
        if (!res.ok) {
          throw new BackendCalculationHttpError(
            await readBackendCalculationErrorMessage(res),
          );
        }
        const data = breakdownFromApi(
          (await res.json()) as Record<string, unknown>,
        );
        if (active) {
          store.setState({
            backendBreakdown: data,
            breakdownError: null,
          });
        }
      } catch (err) {
        console.error('Backend calculation error:', err);
        if (active) {
          const message = notifyBackendCalculationFailure(err, toast);
          store.setState({
            backendBreakdown: null,
            breakdownError: message,
          });
        }
      } finally {
        if (active) {
          store.setState({ breakdownLoading: false });
        }
      }
    };

    const timeoutId = setTimeout(() => {
      void fetchBreakdown();
    }, BACKEND_BREAKDOWN_DEBOUNCE_MS);

    return () => {
      active = false;
      clearTimeout(timeoutId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, project, session]);
}
