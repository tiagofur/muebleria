import type {
  Catalog,
  Customer,
  Project,
  WorkshopSettings,
  ProjectInternalMessage,
  ProjectInternalMessageType,
  ProjectPhoto,
  ProjectPhotoStage,
  ProjectTechnicalStatus,
  ProjectTemplate,
  QuotePriceSnapshot,
  WarrantyPhotoKind,
  WarrantyTicket,
  WarrantyTicketPhoto,
  ShowcasePhotoItem,
  Workspace,
  ItemFloorStatus,
  FloorStatusEvent,
  LoadingProgress,
  PickingMaterial,
  ProjectPickingState,
  MaterialStock,
  StockMaterialKind,
  StockMovement,
  StockMovementType,
  PurchaseOrder,
  Supplier,
  PartInstance,
  PartOperationType,
  ModuleUnitExecution,
  ModuleUnitStatus,
  InstallationJob,
  InstallationJobStatus,
  ClientCloseout,
  MaterialPlanning,
  MaterialRequirementLine,
  MaterialsReleaseCheck,
  ProjectMaterialLineCoverage,
  MaterialAvailability,
  QualityJob,
  QualityIssue,
  QualityIssueStatus,
  ReworkAction,
  UnitQcChecklistItem,
  JobCosting,
  JobCostSummary,
  MaterialCostValuation,
  TimeEntry,
  OtherActualCost,
  SiteSurvey,
  SurveyGateBlocker,
  SurveyElementInput,
  SpaceMeasures,
  CommercialStatus,
  DepositCommandInput,
  DeliveryCommitmentInput,
  DeliveryCommitmentOutcome,
  ProjectEvent,
} from '@granete/domain';

/** Derived closeout gate check as returned by the installation endpoints. */
export interface InstallationCloseoutCheck {
  readonly code: string;
  readonly label: string;
  readonly passed: boolean;
  readonly required: boolean;
  readonly details: string;
}

/** Derived view of an installation job (OC-070..OC-074). */
export interface InstallationView {
  readonly installation: InstallationJob | null;
  readonly jobStatus: InstallationJobStatus;
  readonly units: { readonly mode: string; readonly installed: number; readonly total: number };
  readonly closeoutChecks: readonly InstallationCloseoutCheck[];
  readonly closeoutReady: boolean;
}

/** Error thrown when the OC-074 closeout gates block sign-off/close. */
export class CloseoutGateError extends Error {
  readonly checks: readonly InstallationCloseoutCheck[];
  constructor(checks: readonly InstallationCloseoutCheck[], message: string) {
    super(message);
    this.name = 'CloseoutGateError';
    this.checks = checks;
  }
}

/** Derived evidence view of a project's material planning (OC-050..OC-054). */
export interface MaterialPlanningView {
  readonly planning: MaterialPlanning | null;
  readonly coverage: readonly ProjectMaterialLineCoverage[];
  readonly availability: readonly MaterialAvailability[];
  readonly releaseChecks: readonly MaterialsReleaseCheck[];
  readonly releaseReady: boolean;
  readonly released: boolean;
  readonly eventsAppended?: number;
}

/** Committed outcome of a picking dispatch or its reversal (#680). */
export type PickingDispatchCommand = {
  readonly projectId: string;
  readonly material: PickingMaterial;
} & (
  | { readonly lines: readonly { materialId: string; quantity: number }[] }
  | { readonly productionReleaseId: string }
);

export interface PickingCommandResult {
  readonly picking: ProjectPickingState;
  /** Lines without a stock row: dispatched, but there was no balance to debit. */
  readonly untrackedMaterialIds: readonly string[];
  /** Present when the dispatch consumed reservations on the server. */
  readonly planning?: MaterialPlanning;
}

/** Error thrown when the OC-054 release gates block the materials release. */
export class MaterialsReleaseGateError extends Error {
  readonly checks: readonly MaterialsReleaseCheck[];
  constructor(checks: readonly MaterialsReleaseCheck[], message: string) {
    super(message);
    this.name = 'MaterialsReleaseGateError';
    this.checks = checks;
  }
}

/** HTTP failure from the atomic quote + inline-customer update command. */
export class ProjectInlineUpdateHttpError extends Error {
  constructor(
    readonly status: number,
    readonly responseText: string,
  ) {
    super(`Failed to update project: ${status} ${responseText}`);
    this.name = 'ProjectInlineUpdateHttpError';
  }
}

/** Derived view of a project's quality job (OC-060..OC-062). */
export interface QualityView {
  readonly quality: QualityJob | null;
  readonly openIssues: number;
  readonly reworkCost: { readonly materialCost: number; readonly laborMinutes: number };
  readonly unitGates: readonly {
    readonly unitId: string;
    readonly status: string;
    readonly gate: { readonly ready: boolean; readonly overridden: boolean };
  }[];
  readonly eventsAppended?: number;
}

/** Derived estimate vs actual view of a project's costing (OC-080..OC-084). */
export interface JobCostingView {
  readonly costing: JobCosting | null;
  readonly summary: JobCostSummary;
  readonly material: MaterialCostValuation;
  readonly eventsAppended?: number;
}

/** What the server decided in a save and the caller has to take back. */
export interface SavedProject {
  /** The price the project was closed at: a store's is the server's (#455). */
  readonly priceSnapshot?: QuotePriceSnapshot;
}

/** Survey view of a project (OC-040/OC-041): payload + fabrication blockers. */
export interface SiteSurveyView {
  readonly survey: SiteSurvey | null;
  readonly blockers: readonly SurveyGateBlocker[];
  readonly eventsAppended?: number;
}
export interface WorkspaceRepository {
  /** #591 — exact machine output selection read model (server mode only). */
  getMachineOutputSelections?(): Promise<import('./apiMappers').MachineOutputSelectionsReadModelView>;
  /** #591 — versioned upsert of the exact selection (server mode only). */
  saveMachineOutputSelection?(
    operation: import('@granete/domain').ManufacturingOperation,
    selection: import('@granete/domain').MachineOutputSelection,
    expectedVersion: number,
  ): Promise<import('@granete/domain').MachineOutputSelectionRecord>;
  /**
   * #1369 — dry-run de cambio de receta de un agregado (server mode only;
   * ausente en modo guest: sin backend no hay resolución autoritativa).
   */
  simulateAgregadoRecipeChange?(
    id: string,
    req: {
      readonly candidate: import('@granete/domain').Agregado;
      readonly params?: { readonly widthMm: number; readonly depthMm: number; readonly heightMm: number };
      readonly variantSelections?: Record<string, number>;
    },
  ): Promise<import('@granete/domain').RecipeChangeSimulationResponse>;
  /**
   * #1369 — aplicar la receta candidata con If-Match (server mode only).
   */
  applyAgregadoRecipe?(
    id: string,
    expectedVersion: number,
    agregado: import('@granete/domain').Agregado,
  ): Promise<import('@granete/domain').Agregado>;
  /**
   * #1625 — añade una altura a un sistema de cajones existente en una
   * transacción (server mode only).
   */
  addHardwareKitSystemHeight?(
    agregadoId: string,
    req: import('./openapi/generated/types').HardwareKitSystemHeightAddRequest,
  ): Promise<import('./openapi/generated/types').HardwareKitSystemHeightAdded>;

  /** #1633 «Editar familia»: identidad y alturas existentes, en una transacción (server mode only). */
  updateHardwareKitSystem?(
    agregadoId: string,
    req: import('./openapi/generated/types').HardwareKitSystemUpdateRequest,
  ): Promise<import('./openapi/generated/types').HardwareKitSystemUpdated>;
  /** #1633 «Quitar altura»: ¿se puede quitar? (server mode only). */
  checkHardwareKitSystemHeightRemoval?(
    agregadoId: string,
    kitHardwareId: string,
  ): Promise<import('./openapi/generated/types').HardwareKitSystemHeightRemovalCheck>;
  /** #1633 «Quitar altura»: variante, juego y selector, en una transacción (server mode only). */
  removeHardwareKitSystemHeight?(
    agregadoId: string,
    kitHardwareId: string,
  ): Promise<import('./openapi/generated/types').HardwareKitSystemHeightRemoved>;
  /** #1633: relee una familia (ensamble + juegos) tras un 412 (server mode only). */
  refreshHardwareKitSystem?(
    agregadoId: string,
  ): Promise<{ readonly agregado: import('@granete/domain').Agregado; readonly kits: readonly import('@granete/domain').Hardware[] }>;

  /**
   * #1553 — alta transaccional del sistema generador de cajones
   * (server mode only). Shape estructural espejo del contrato OpenAPI
   * (HardwareKitSystemCreateRequest / HardwareKitSystemCreated).
   */
  createHardwareKitSystem?(req: {
    readonly expected_existing_codes: readonly string[];
    readonly hardware: readonly {
      readonly id: string;
      readonly code: string;
      readonly name: string;
      readonly unit: 'set' | 'piece';
      readonly cost_per_unit: number;
      readonly active: boolean;
      readonly preview_shape?: string | null;
      readonly notes?: string | null;
      readonly kit_hardware_id?: string | null;
      readonly pieces?: readonly {
        readonly anchor: 'left' | 'right' | 'center';
        readonly asset?: { readonly assetId: string; readonly assetRevisionId: string };
      }[];
    }[];
    readonly agregado: {
      readonly id: string;
      readonly code: string;
      readonly name: string;
      readonly active: boolean;
      readonly width_mm: number;
      readonly height_mm: number;
      readonly depth_mm: number;
      readonly commercial_kit_hardware_id: string;
      readonly presentation_motion?: Record<string, unknown> | null;
      readonly variant_sets: readonly {
        readonly id: string;
        readonly dimension: 'width' | 'height' | 'depth';
        readonly variants: readonly {
          readonly nominalDimensionMm: number;
          readonly hardwareId: string;
          readonly commercialKitHardwareId?: string | null;
          /** #1633: etiqueta libre de la altura. */
          readonly label?: string;
          /** #1633: altura de la trasera (mm), informativa. */
          readonly backHeightMm?: number;
        }[];
      }[];
      /** #1633: marcador de familia de cajón. */
      readonly drawer_system?: { readonly brand?: string; readonly line?: string };
    };
    readonly option_group?: {
      readonly id: string;
      readonly code: string;
      readonly name: string;
      readonly kind: 'hardware';
      readonly required: boolean;
      readonly option_ids: readonly string[];
      readonly kit_hardware_id: string;
    } | null;
    /** #1633: un selector de insertos por altura (excluyente con option_group). */
    readonly option_groups?: readonly {
      readonly id: string;
      readonly code: string;
      readonly name: string;
      readonly kind: 'hardware';
      readonly required: boolean;
      readonly option_ids: readonly string[];
      readonly kit_hardware_id: string;
      readonly default_choice?: 'first_active' | 'none';
    }[];
  }): Promise<{
    readonly created_codes: readonly string[];
    readonly reused_codes: readonly string[];
    readonly agregado_id: string;
    readonly agregado_code: string;
    readonly variant_set_ids: readonly string[];
  }>;
  /** Load full workspace; missing file → seed workspace. */
  load(): Promise<Workspace>;

  /** Persist full workspace (atomic on file adapters). */
  save(workspace: Workspace): Promise<void>;

  getCatalog(): Promise<Catalog>;
  saveCatalog(catalog: Catalog): Promise<void>;

  /**
   * Persist ONLY workshop settings. F118 S1: adapters must patch the stored
   * settings in place — never re-save a whole workspace snapshot built from
   * possibly-stale in-memory catalog/projects (that clobbered server data).
   */
  saveWorkshopSettings(settings: WorkshopSettings): Promise<void>;

  getProjects(): Promise<readonly Project[]>;
  /**
   * #1832 — reads one project from the server (the authoritative copy after
   * a ProjectRevisionConflictError). Optional: local repositories have no
   * competing writer.
   */
  getProject?(projectId: string): Promise<Project | null>;
  /** Create a new project (POST). Prefer this over saveProject for first write. */
  createProject(project: Project): Promise<void>;
  /**
   * #712 — atomic "new quote + new customer" create (server adapters only):
   * ONE backend transaction persists both, the customer id is minted by the
   * server, and a failure rolls the pair back. Returns the authoritative
   * persisted identities so the caller reconciles local state. Local/guest
   * adapters leave this unset — their single local store needs no transition.
   */
  createProjectWithInlineCustomer?(
    project: Project,
    inlineCustomerName: string,
  ): Promise<{ project: Project; customer: Customer }>;
  /**
   * #714 — atomic "edit quote + new customer" update (server adapters only):
   * ONE backend transaction persists the customer (server-minted id) and the
   * repointed project, guarded by a durable idempotency receipt keyed by the
   * caller's intention. replacesCustomerId is the caller's base view of the
   * current assignment ('' = none): a stale base converges with an explicit
   * conflict instead of duplicating customers. Local/guest adapters leave
   * this unset — their single local store needs no transition.
   */
  updateProjectWithInlineCustomer?(
    project: Project,
    inlineCustomerName: string,
    context: {
      readonly replacesCustomerId: string;
      readonly expectedProjectUpdatedAt: string;
      readonly idempotencyKey: string;
    },
  ): Promise<{ project: Project; customer: Customer }>;
  /**
   * #1647 — server-authored commercial commands (server adapters only). The
   * server validates the payload, mints the event id, stamps the actor and
   * writes event + commercial_status + audit atomically behind the caller's
   * idempotency key, so a retry replays instead of duplicating. Local/guest
   * adapters leave these unset and keep their single local store.
   */
  recordProjectDeposit?(
    projectId: string,
    deposit: DepositCommandInput,
    idempotencyKey: string,
  ): Promise<ProjectEvent>;
  setProjectCommercialStatus?(
    projectId: string,
    status: CommercialStatus,
    idempotencyKey: string,
  ): Promise<{ commercialStatus: CommercialStatus; event: ProjectEvent }>;
  /**
   * #1659: version this session last confirmed with the server for a catalog
   * entity (the If-Match cache the guarded upserts refresh after every
   * accepted write). Undefined when the session never learned it.
   */
  knownEntityVersion?(family: string, id: string): number | undefined;
  /** #1615: forget cached versions of entities changed server-side. */
  forgetEntityVersions?(family: string, ids: readonly string[]): void;
  /** #1648 — committed delivery date (server-authored; API adapter only). */
  commitProjectDeliveryDate?(
    projectId: string,
    input: DeliveryCommitmentInput,
    idempotencyKey: string,
  ): Promise<DeliveryCommitmentOutcome>;
  /** Update existing project (upsert PUT→POST fallback for other adapters). */
  saveProject(project: Project): Promise<SavedProject | void>;
  /**
   * #1847 W2/W7 (server adapters): true while a project edit has not reached
   * the server — queued, in flight, or left behind by a transport failure.
   */
  hasUnsentProjectSaves?(): boolean;
  /** #1847 W2: re-send the project edits a transport failure left pending. */
  retryUnsentProjectSaves?(): Promise<void>;
  deleteProject(projectId: string): Promise<void>;

  // --- Project templates (#110 / H15) ---

  getProjectTemplates(): Promise<readonly ProjectTemplate[]>;
  /** Create a new template (POST). Prefer this over saveProjectTemplate. */
  createProjectTemplate(template: ProjectTemplate): Promise<void>;
  /** Update existing template (upsert PUT→POST fallback). */
  saveProjectTemplate(template: ProjectTemplate): Promise<void>;
  deleteProjectTemplate(templateId: string): Promise<void>;

  // --- Project gallery photos (CRM Phase 1) ---

  getProjectPhotos?(projectId: string): Promise<readonly ProjectPhoto[]>;
  uploadProjectPhoto?(
    projectId: string,
    file: File | Blob,
    data?: { stage?: ProjectPhotoStage; caption?: string; isShowcase?: boolean },
  ): Promise<ProjectPhoto>;
  createProjectPhoto?(photo: {
    projectId: string;
    stage: ProjectPhotoStage;
    url: string;
    caption?: string;
    isShowcase?: boolean;
  }): Promise<ProjectPhoto>;
  updateProjectPhoto?(
    projectId: string,
    photoId: string,
    updates: { stage?: ProjectPhotoStage; caption?: string; isShowcase?: boolean },
  ): Promise<ProjectPhoto>;
  deleteProjectPhoto?(projectId: string, photoId: string): Promise<void>;
  listShowcasePhotos?(onlyShowcase?: boolean): Promise<readonly ShowcasePhotoItem[]>;


  // --- Internal messages & technical workflow (CRM Phase 2) ---

  getProjectInternalMessages?(projectId: string): Promise<readonly ProjectInternalMessage[]>;
  createProjectInternalMessage?(message: {
    projectId: string;
    messageType?: ProjectInternalMessageType;
    content: string;
    senderName?: string;
    attachments?: readonly string[];
  }): Promise<ProjectInternalMessage>;
  updateProjectTechnicalWorkflow?(
    projectId: string,
    updates: {
      assignedEngineerId?: string;
      technicalStatus?: ProjectTechnicalStatus;
      surveyCompletedAt?: string;
      installationScheduledDate?: string;
      comment?: string;
      forceRelease?: boolean;
    },
  ): Promise<Project>;

  // --- Floor scan & Loading status (PROD-3.1 / F092) ---

  floorScan?(
    projectId: string,
    payload: {
      module?: string;
      factoryCode?: string;
      itemId?: string;
      targetStatus?: ItemFloorStatus;
      advance?: boolean;
    },
  ): Promise<{
    projectId: string;
    projectName: string;
    itemId: string;
    factoryCode: string;
    moduleCode: string;
    moduleName: string;
    statusBefore: ItemFloorStatus;
    statusAfter: ItemFloorStatus;
    nextStatus: string;
    loadingProgress: LoadingProgress;
    /** Audit entry written for the transition (F092); null on no-op. */
    event?: FloorStatusEvent | null;
  }>;

  getProjectLoadingStatus?(projectId: string): Promise<{
    projectId: string;
    projectName: string;
    loadingProgress: LoadingProgress;
  }>;

  setProjectItemFloorStatus?(
    projectId: string,
    itemId: string,
    status?: ItemFloorStatus,
  ): Promise<{
    projectId: string;
    itemId: string;
    floorStatus: ItemFloorStatus;
    nextStatus: string;
    /** Audit entry written for the transition (F092); null on no-op. */
    event?: FloorStatusEvent | null;
  }>;

  /** Shop-floor transition log of a project, oldest first (F092). */
  listFloorEvents?(projectId: string): Promise<readonly FloorStatusEvent[]>;

  // --- Physical part/unit execution (#301 / OC-030..OC-034) ---

  /** Read the physical executions + per-unit assembly readiness. */
  getPartExecutions?(projectId: string): Promise<{
    partInstances: readonly PartInstance[];
    moduleUnits: readonly ModuleUnitExecution[];
    assemblyReadiness: readonly Record<string, unknown>[];
  }>;

  /**
   * Generate/replace physical executions (server validates + guards).
   * Canonical releases (#577) derive server-side from the frozen snapshot +
   * routing program (empty payload) and return the authoritative instances.
   */
  generatePartExecutions?(projectId: string, payload: {
    partInstances: readonly PartInstance[];
    moduleUnits: readonly ModuleUnitExecution[];
    force?: boolean;
  }): Promise<{
    partInstances: number;
    moduleUnits: number;
    forced: boolean;
    canonicalParts?: readonly PartInstance[];
    canonicalUnits?: readonly ModuleUnitExecution[];
  }>;

  /** Complete one operation of a piece (current op when operationType omitted). */
  advancePartOperation?(projectId: string, partId: string, payload: {
    operationType?: PartOperationType;
    advance?: boolean;
    operatorName?: string;
    machineId?: string;
    notes?: string;
    source?: string;
  }): Promise<{ part: PartInstance; assemblyReadiness?: Record<string, unknown> }>;

  /** Advance one module unit through the server-side assembly gate. */
  advanceModuleUnit?(projectId: string, unitId: string, payload: {
    targetStatus?: ModuleUnitStatus;
    advance?: boolean;
    notes?: string;
    source?: string;
    packageCount?: number;
  }): Promise<{
    unit: ModuleUnitExecution;
    nextStatus: string;
    assemblyReadiness?: Record<string, unknown>;
  }>;

  // --- Installation job (OC-070..OC-074) ---

  /** Read the installation job + derived closeout view. */
  getInstallation?(projectId: string): Promise<InstallationView>;

  /**
   * Replace the installation job (server validates transitions and derives
   * the audit lifecycle events; closeout facts are rejected here).
   */
  saveInstallation?(
    projectId: string,
    job: InstallationJob,
  ): Promise<InstallationView & { eventsAppended: number }>;

  /**
   * Server-authoritative client sign-off / project close behind the OC-074
   * gates. Throws CloseoutGateError (with the failing checks) on 409.
   */
  installationCloseout?(
    projectId: string,
    payload: {
      action: 'complete_installation' | 'sign_off' | 'close';
      signedOffBy?: string;
      notes?: string;
      photoIds?: readonly string[];
    },
  ): Promise<{ installation: InstallationJob; closeout?: ClientCloseout } & InstallationView>;

  // --- Material planning (OC-050..OC-054) ---

  /** Read the planning + derived evidence view (coverage, release gates). */
  getMaterialPlanning?(projectId: string): Promise<MaterialPlanningView>;

  /**
   * Materialize requirements from the released BOM. When the project has a
   * canonical ProductionRelease the derivation MUST target it by exact id
   * (#577 / OPS-DT-1); `productionReleaseId` is omitted only on the
   * legacy-only compatibility path.
   */
  deriveMaterialRequirements?(
    projectId: string,
    lines: readonly MaterialRequirementLine[],
    opts?: { readonly productionReleaseId?: string },
  ): Promise<MaterialPlanningView>;

  /**
   * #577 / OPS-DT-1 — the newest canonical ProductionRelease plus the
   * immutable DesignRevision items it pins (generated-client reads). `null`
   * when the project has no canonical release.
   */
  getReleaseBomContext?(projectId: string, releaseId: string): Promise<import('./apiWorkspaceRepository').ReleaseBomContextView>;

  /** Reserve against warehouse availability; shortage remainder is audited. */
  reserveMaterials?(
    projectId: string,
    lines?: readonly { kind: StockMaterialKind; materialId: string; quantity: number }[],
    opts?: { readonly productionReleaseId?: string },
  ): Promise<MaterialPlanningView>;

  /**
   * Evidence-backed materials release (OC-054). Failing gates require an
   * override reason; throws MaterialsReleaseGateError (with the checks) on 409.
   */
  releaseMaterials?(
    projectId: string,
    overrideReason?: string,
    opts?: { readonly productionReleaseId?: string },
  ): Promise<MaterialPlanningView>;

  // --- Quality job (OC-060..OC-062) ---

  /** Read the quality job + derived view (open issues, rework cost, QC gates). */
  getQuality?(projectId: string): Promise<QualityView>;

  /** Report a quality issue linked to a piece/unit (OC-060). */
  reportQualityIssue?(
    projectId: string,
    payload: {
      description: string;
      category: QualityIssue['category'];
      projectItemId?: string;
      partInstanceId?: string;
      moduleUnitId?: string;
      station?: QualityIssue['station'];
      notes?: string;
      photoIds?: readonly string[];
    },
  ): Promise<QualityView>;

  /** Resolve / verify / reopen a quality issue. */
  transitionQualityIssue?(
    projectId: string,
    issueId: string,
    toStatus: QualityIssueStatus,
    notes?: string,
  ): Promise<QualityView>;

  /** Record the OC-061 resolution with costing + physical piece effect. */
  recordQualityRework?(
    projectId: string,
    payload: {
      issueId: string;
      action: ReworkAction['action'];
      reason?: string;
      partInstanceId?: string;
      targetOperation?: string;
      materialCost?: number;
      laborMinutes?: number;
    },
  ): Promise<QualityView>;

  /** Per-unit QC checklist (OC-062); packaging reads it through the gate. */
  recordQualityUnitQc?(
    projectId: string,
    unitId: string,
    checklist: readonly UnitQcChecklistItem[],
    notes?: string,
  ): Promise<QualityView>;

  /** Supervisor-only audited override to package without approved QC. */
  overrideQualityUnitQc?(
    projectId: string,
    unitId: string,
    reason: string,
  ): Promise<QualityView>;

  // --- Job costing (OC-080..OC-084) ---

  /** Read the costing + server-computed estimate vs actual view (OC-084). */
  getJobCosting?(projectId: string): Promise<JobCostingView>;

  /** Freeze the baseline from the quote snapshot + release (OC-080). */
  captureCostBaseline?(projectId: string): Promise<JobCostingView>;

  /** Set the shop hourly rate in force for new time entries. */
  setCostingLaborRate?(projectId: string, ratePerHour: number): Promise<JobCostingView>;

  /** Record actual labor time, freezing the current hourly rate (OC-081). */
  recordCostingTime?(
    projectId: string,
    payload: { category: TimeEntry['category']; minutes: number; note?: string },
  ): Promise<JobCostingView>;

  /** Soft-void a time entry (supervisors, audited). */
  voidCostingTime?(projectId: string, entryId: string, reason?: string): Promise<JobCostingView>;

  /** Record an out-of-production actual cost (OC-083). */
  recordCostingOtherCost?(
    projectId: string,
    payload: { kind: OtherActualCost['kind']; amount: number; vendor?: string; note?: string },
  ): Promise<JobCostingView>;

  /** Soft-void an other actual cost (supervisors, audited). */
  voidCostingOtherCost?(projectId: string, costId: string, reason?: string): Promise<JobCostingView>;

  // --- Structured site survey (OC-040/OC-041) ---

  /** Read the survey + OC-041 fabrication blockers. */
  getSiteSurvey?(projectId: string): Promise<SiteSurveyView>;

  /** Start the structured survey of the obra. */
  startSiteSurvey?(projectId: string): Promise<SiteSurveyView>;

  /** Create or update a space (commercial entry starts as preliminary). */
  upsertSurveySpace?(
    projectId: string,
    input: { id?: string; name: string; elements?: readonly SurveyElementInput[]; plumbNote?: string; levelNote?: string; squareNote?: string; photoIds?: readonly string[] },
  ): Promise<SiteSurveyView>;

  /** Remove a space (fabrication-frozen spaces are protected server-side). */
  removeSurveySpace?(projectId: string, spaceId: string): Promise<SiteSurveyView>;

  /** Capture field measures on site (preliminary → field, revision bump). */
  captureSurveyMeasures?(
    projectId: string,
    spaceId: string,
    measures: SpaceMeasures,
  ): Promise<SiteSurveyView>;

  /** Verify the whole survey (OC-040 verifiedAt/verifiedBy). */
  verifySiteSurvey?(projectId: string): Promise<SiteSurveyView>;

  /** Approve one space's measures against the design (field → approved). */
  approveSurveyMeasures?(projectId: string, spaceId: string): Promise<SiteSurveyView>;

  /** Freeze approved measures as the fabrication basis. */
  freezeSurveyMeasures?(projectId: string): Promise<SiteSurveyView>;

  // --- Production Activity Tracking (gerente_produccion) ---

  /** Full dashboard metrics: sectors, active jobs, damage counts. */
  getProductionDashboard?(): Promise<{
    totalProjects: number;
    totalItems: number;
    totalInstalled: number;
    avgProgress: number;
    todayCompleted: number;
    todayDamages: number;
    sectors: Array<{
      sector: string;
      label: string;
      activeOperators: number;
      queueLength: number;
      itemsInProgress: number;
      itemsCompletedToday: number;
      avgTimeMinutes: number;
      activeJobs: Array<{
        activityId: string;
        projectId: string;
        projectName: string;
        sector: string;
        itemId?: string;
        moduleCode?: string;
        operatorId: string;
        operatorName: string;
        machineId?: string;
        machineName?: string;
        startedAt: string;
        durationMin: number;
      }>;
    }>;
  }>;

  /** All active jobs right now across all sectors. */
  getProductionActiveJobs?(): Promise<Array<{
    activityId: string;
    projectId: string;
    projectName: string;
    sector: string;
    itemId?: string;
    moduleCode?: string;
    operatorId: string;
    operatorName: string;
    machineId?: string;
    machineName?: string;
    startedAt: string;
    durationMin: number;
  }>>;

  /** Operator claims a job (starts working). */
  claimProductionActivity?(payload: {
    projectId: string;
    itemId?: string;
    sector: string;
    machineId?: string;
    machineName?: string;
  }): Promise<{
    id: string;
    projectId: string;
    projectName: string;
    itemId?: string;
    moduleCode?: string;
    sector: string;
    type: string;
    operatorId: string;
    operatorName: string;
    startedAt: string;
    createdAt: string;
  }>;

  /** Operator finishes a job (records pieces count). */
  finishProductionActivity?(
    activityId: string,
    payload: { piecesCount: number; notes?: string },
  ): Promise<{
    id: string;
    projectId: string;
    projectName: string;
    itemId: string;
    moduleCode: string;
    sector: string;
    type: string;
    operatorId: string;
    operatorName: string;
    startedAt: string;
    finishedAt: string;
    durationMs: number;
    piecesCount: number;
    notes: string;
  }>;

  /** Report a damaged piece. */
  reportProductionDamage?(payload: {
    projectId: string;
    itemId: string;
    sector: string;
    damageType: string;
    description: string;
    photoUrl?: string;
    needsReplace: boolean;
  }): Promise<{
    id: string;
    projectId: string;
    projectName: string;
    itemId: string;
    sector: string;
    damageType: string;
    description: string;
    reportedBy: string;
    reportedByName: string;
    reportedAt: string;
    needsReplace: boolean;
  }>;

  /** Mark damage report as resolved. */
  resolveProductionDamage?(damageId: string): Promise<void>;

  /** List operators assigned to a specific sector. */
  getOperatorsBySector?(sector: string): Promise<Array<{
    id: string;
    name: string;
    email: string;
  }>>;

  /** Own station assignments (Mi Estación, F094) — GET /api/me/sectors. */
  getMySectors?(): Promise<Array<{
    userId: string;
    sector: string;
    subSector?: string;
  }>>;

  // --- Compras / Almacén picking (Fase 3) ---

  /**
   * Every project × material picking state (persisted despacho). Returns
   * rows for all projects — the screen derives pendiente from absence.
   */
  listPickingStates?(): Promise<readonly ProjectPickingState[]>;
  /**
   * Dispatch one project × material list as ONE operation (#680): debits the
   * stock of every tracked line, consumes the project's reservations and marks
   * the list despachado — all of it or none. Send every line of the list; the
   * adapter decides which materials are tracked. Rejects when a balance would
   * go negative or the list is already dispatched. An obra with a canonical
   * release names it instead of sending lines: its quantities are the frozen
   * ones and only the server knows them (#1895).
   */
  dispatchPicking?(command: PickingDispatchCommand): Promise<PickingCommandResult>;
  /**
   * Undo a dispatch as ONE operation (#680): credits back the exact movements
   * it recorded and returns the list to pendiente. Consumed reservations are
   * history and stay consumed.
   */
  revertPicking?(command: {
    projectId: string;
    material: PickingMaterial;
  }): Promise<PickingCommandResult>;

  // --- Compras / Almacén stock (Fase 3b) ---

  /** All tracked materials with live balance + minimum. */
  getStock?(): Promise<readonly MaterialStock[]>;
  /**
   * Set the minimum-stock threshold of a material (creates the row when the
   * material was never tracked — it shows as agotado until an entrada).
   */
  upsertStockMin?(stock: {
    kind: StockMaterialKind;
    materialId: string;
    minStock: number;
  }): Promise<MaterialStock>;
  /**
   * Append a ledger movement and update the balance atomically. `quantity` is
   * positive for entrada/salida (sign decided by type); `ajuste` is signed by
   * the caller. A despacho is refused: it only leaves through dispatchPicking.
   * Rejects when the balance would go negative or the material is untracked.
   */
  recordStockMovement?(payload: {
    kind: StockMaterialKind;
    materialId: string;
    type: StockMovementType;
    quantity: number;
    projectId?: string;
    note?: string;
    /** #1834 M15: the same key replays the movement instead of doubling it. */
    idempotencyKey?: string;
  }): Promise<StockMovement>;
  /** Ledger, newest first, optionally filtered by kind/material_id/projectId. */
  listStockMovements?(filter?: {
    kind?: StockMaterialKind;
    materialId?: string;
    projectId?: string;
    limit?: number;
  }): Promise<readonly StockMovement[]>;

  // --- Compras / Almacén proveedores + órdenes de compra (Fase 3c) ---

  /** All suppliers (active + inactive). */
  listSuppliers?(): Promise<readonly Supplier[]>;
  /** Create a supplier (POST /api/suppliers). */
  createSupplier?(supplier: {
    id: string;
    name: string;
    contactName?: string;
    email?: string;
    phone?: string;
    notes?: string;
    active?: boolean;
  }): Promise<Supplier>;
  /** Update an existing supplier. */
  updateSupplier?(supplier: {
    id: string;
    name: string;
    contactName?: string;
    email?: string;
    phone?: string;
    notes?: string;
    active?: boolean;
  }): Promise<Supplier>;
  /** Deactivate a supplier (soft delete). */
  deactivateSupplier?(id: string): Promise<void>;
  /** All purchase orders, newest first. */
  listPurchaseOrders?(): Promise<readonly PurchaseOrder[]>;
  /** One purchase order with its items. */
  getPurchaseOrder?(id: string): Promise<PurchaseOrder | null>;
  /** Create a PO (borrador; number/status created server-side). */
  createPurchaseOrder?(po: {
    id: string;
    supplierId: string;
    notes?: string;
    items: readonly { kind: StockMaterialKind; materialId: string; quantity: number }[];
  }): Promise<PurchaseOrder>;
  /** Edit a borrador PO (supplier + items replaced). */
  updatePurchaseOrder?(po: {
    id: string;
    supplierId: string;
    notes?: string;
    items: readonly { kind: StockMaterialKind; materialId: string; quantity: number }[];
  }): Promise<PurchaseOrder>;
  /** borrador → emitida. */
  emitPurchaseOrder?(id: string): Promise<PurchaseOrder>;
  /** borrador/emitida → cancelada. */
  cancelPurchaseOrder?(id: string): Promise<PurchaseOrder>;
  /**
   * Receive lines of an emitted PO: records stock entradas (note references
   * the OC number) and advances received_quantity; fully received → recibida.
   */
  receivePurchaseOrder?(
    id: string,
    lines: readonly { kind: StockMaterialKind; materialId: string; quantity: number }[],
    /** #1834 M15: the same key replays the reception instead of doubling it. */
    idempotencyKey?: string,
  ): Promise<PurchaseOrder>;

  // --- Warranty Desk & Post-Sale (CRM Phase 3) ---

  getWarrantyTickets?(filter?: {
    projectId?: string;
    customerId?: string;
    status?: string;
  }): Promise<readonly WarrantyTicket[]>;
  getWarrantyTicket?(ticketId: string): Promise<WarrantyTicket | null>;
  createWarrantyTicket?(
    ticket: Partial<WarrantyTicket> & Pick<WarrantyTicket, 'projectId' | 'title'>,
  ): Promise<WarrantyTicket>;
  updateWarrantyTicket?(
    ticketId: string,
    updates: Partial<WarrantyTicket>,
  ): Promise<WarrantyTicket>;
  deleteWarrantyTicket?(ticketId: string): Promise<void>;
  uploadWarrantyTicketPhoto?(
    ticketId: string,
    file: File | Blob,
    data?: { kind?: WarrantyPhotoKind; caption?: string },
  ): Promise<WarrantyTicketPhoto>;
  createWarrantyTicketPhoto?(photo: {
    ticketId: string;
    url: string;
    kind?: WarrantyPhotoKind;
    caption?: string;
  }): Promise<WarrantyTicketPhoto>;
  deleteWarrantyTicketPhoto?(ticketId: string, photoId: string): Promise<void>;
}
