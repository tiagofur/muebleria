/**
 * ShellView — the AppShell render of the web shell (F121 extract from
 * App.tsx): sidebar chrome + the navId screen branches, guest-import
 * handoff modal and onboarding tour. Receives every live value through one
 * context object; `C` is inferred at the call site so the ctx stays fully
 * typed without a hand-written interface.
 */

/**
 * Thin web shell — holds catalog state; presentation lives in @granete/ui.
 * Price formulas call @granete/domain only here (not in UI package).
 */

import {
  useCallback,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useLocation } from 'react-router-dom';
import type { RecipeChangeActions } from './stores/catalog/shared';
import type {
  Catalog,
  Component,
  Customer,
  EdgeBand,
  ExportIssue,
  Hardware,
  ProductionCutRow,
  MaterialBoard,
  Module,
  OptionChoices,
  OfferAgregadoKitModelsRequest,
  OptionGroup,
  Project,
  ProjectItem,
  ProjectMaterialSummary,
  ProjectTemplate,
  QuoteBreakdown,
  Structure,
  WorkshopSettings,
  HardwareKitCreateRequest,
  HardwareKitResult,
  ProjectPickingState,
  PickingStatus,
  MaterialStock,
  StockMovement,
  PurchaseOrder,
  Supplier,
  OpsException,
  DeliveryRiskSummary,
} from '@granete/domain';
import {
  generateCutRows,
  anyRole,
  roleCanExportProduction,
  roleCanMutateProjects,
  roleCanApproveDesignRevisions,
  manufacturesProject,
  roleCanReleaseProduction,
  roleCanCancelReleaseWork,
  roleCanAcceptQuoteRevisions,
  roleCanDecideQuoteDiscounts,
  roleCanAssignInstallation,
  roleCanReadStoreOrders,
  roleCanSeeStorePrices,
  type AnalyticsPeriodDays,
  type WarrantyTicket,
  type ItemFloorStatus,
  roleCanAccessShippingNav,
  roleCanAccessEmbarquesNav,
  projectAllowsProductionAccess,
  type ManufacturingLabelProjection,
  type WarehouseProjectInput,
  roleCanAppendProjectEvent,
} from '@granete/domain';


import {
  AppShell,
  EdgesCatalog,
  HardwareCatalog,
  HardwareProfilesCatalog,
  OpeningProfilesCatalog,
  AmbientMaterialsCatalog,
  MaterialsCatalog,
  LibraryDraftContextLine,
  LibraryWorkspaceScreen,
  ModulesScreen,
  RetailPriceLookup,
  ShowcaseScreen,
  OptionGroupsScreen,

  ProjectsScreen,
  ProductionWorkspace,
  PlantBoardScreen,
  FabricScreen,
  EmbarquesScreen,
  EmbarquesProjectDetail,
  InstalacionesScreen,
  InstalacionesProjectDetail,
  type DashboardMetrics,
  type FabricActiveClaim,
  type FabricProjectMetrics,
  type FabricStation,
  EmptyState,
  ScreenBoundary,
  EngineeringDashboard,
  EngineeringScreen,
  SalesDashboard,
  ProductionManagerDashboard,
  filterProductionVisible,
  Dashboard,
  SettingsScreen,
  DevicesScreen,
  SecurityScreen,
  UsersScreen,
  PlatformScreen,
  ProjectFurnitureScreen,
  projectFurnitureQueryKeys,
  ProjectDesignsScreen,
  projectDesignsQueryKeys,
  ProjectReconciliationScreen,
  FactoryOrdersInbox,
  FactoryOrdersScreen,
  StoreOrdersInbox,
  manufacturingOrdersQueryKey,
  AssignedInstallations,
  AssignedInstallationScreen,
  InstallationOrdersInbox,
  installationOrdersQueryKey,
  projectReconciliationQueryKeys,
  Modal,
  OnboardingTourModal,
  UsabilityBenchmarkPanel,
  resolveCustomerName,
  type AppNavId,
  type EdgeDraft,
  type HardwareDraft,
  type MaterialDraft,
  type ModuleDraft,
  type CategoryDraft,
  type OptionGroupDraft,
  type ProjectDraft,
  type ActiveProjectMaterial,
  type CanonicalPickHandler,
  PurchasingScreen,
  WarehouseDashboard,
  type PoLineInput,
  CustomersScreen,
  type CustomerDraft,
  StructuresScreen,
  type StructureDraft,
  ComponentsScreen,
  type ComponentDraft,
  AgregadosScreen,
  PageLoading,
  type CommandPaletteItem,
  type InstallationJobPanelHandlers,
  type MaterialPlanningCardView,
  type MaterialPlanningHandlers,
  type MissingRequirementsProject,
  type QualityPanelView,
  type QualityHandlers,
  type CostingPanelView,
  type CostingHandlers,
  type SurveyHandlers,
  type ProjectOverviewNav,
} from '@granete/ui';
import {
  GraneteApiClient,
  createApiHardwareAssetService,
  type WorkshopKitTemplateRow,
} from '@granete/storage';
import { FurniturePreviewSourceProvider, GlbAssetSourceProvider, PlanSceneSourceProvider, type ExportPlanPdf } from '@granete/ui';
import { makeUsePlanScene } from './engineeringPlanScene';
import { downloadPlanSheetPdf, type PlanPdfFacts } from './exportPlanSheet';
import { useApiFurniturePreviewSource } from './furniturePreviewSource';
import { useApiGlbAssetSource } from './glbAssetSource';
import { overlayOverridesToPolicy } from '@granete/domain';
import {
  type PieceLabelsExportOptions,
} from './exportPieceLabels';
import {
  type ModuleLabelsExportOptions,
} from './exportModuleLabels';
import {
  engineeringProjectPath,
  NAV_PATHS,
  pathForNav,
  productionOrderPath,
  projectFurniturePath,
  projectDesignsPath,
  projectReconciliationPath,
  storeOrdersPath,
  assignedInstallationPath,
  installationDetailPath,
  shipmentDetailPath,
  projectPath,
  type EntitySection,
} from './routes';
import { organizationKeys } from './shared/query/queryKeys';
import { sessionScopeKey } from './shared/query/sessionScope';
import { QuoteDiscountsHome } from './quoteDiscounts/QuoteDiscountsHome';
import { useQuoteSendRenderer } from './quoteSend/useQuoteSendRenderer';
import { useCustomerNoticesRenderer } from './customerNotices/useCustomerNoticesRenderer';
import { usePaymentRenderers } from './payments/usePaymentRenderers';
import { usePriceUpdateActions } from './catalog/usePriceUpdateActions';
import { getUiStoreState } from './stores/uiStore';
import type { SessionScope } from './shared/query/sessionScope';
import {
  type QuoteRevisionsQuery,
} from './quoteRevisionAuthority';
import { useProjectsCommercialSummaries } from './projectsCommercialSummaries';
import { createReleaseWorkControls } from './releaseWorkControls';
import { useStandardLibraryWorkspace } from './useStandardLibraryWorkspace';
import { homeCommercialSummariesProps } from './homeCommercialSummaries';
import {
  DEFAULT_API_BASE,
  type SessionMode,
} from './session';
import {
  useWorkspaceStore,
} from './stores';
import { BoardEditor } from './components/BoardEditor';




import type {
  Agregado,
  AmbientMaterial,
  CategoryNode,
  CutPlan,
  InstallationChecklistItem,
  ModuleBaseMode,
  ProjectKitchenLayout,
  ShowcasePhotoItem,
  WorkshopAnalytics,
} from '@granete/domain';
import type { AmbientMaterialDraft, CuttingOutputTargetView, MachineOutputConfigProps } from '@granete/ui';
import type { OwnerPortfolioRow } from '@granete/ui';
import type { Manufacturer, WorkspaceRepository } from '@granete/storage';
import type { AuthUser, MembershipChoice, OrgSummary } from './session';
import type { AssignableOwner } from './stores/workspaceStore';
import type { StockCatalogView } from './derivations/stockCatalog';
import type { ProjectState } from './stores/projectStore';
import type { Dispatch, SetStateAction } from 'react';
import type { NavigateFunction } from 'react-router-dom';
import { useEngineeringShellState } from './engineering/useEngineeringShellState';
import { EngineeringWorkspaceView } from './engineering/EngineeringWorkspaceView';
import { hardwareTabOf, useProjectHardware, type ReleaseHardwareLoader } from './releaseHardware';

export interface ShellViewCtx {
  readonly acquirePlanEditSession: (projectId: string) => boolean;
  readonly actorRole: string | null | undefined;
  /** Multi-role union (ADR-0005) — gates must use this, not actorRole. */
  readonly actorRoles: readonly string[];
  readonly activeOrg: OrgSummary | null;
  readonly organizationChoices: readonly MembershipChoice[];
  readonly organizationSwitchLoading: boolean;
  readonly organizationSwitchError: string | null;
  readonly refreshOrganizationChoices?: () => Promise<void>;
  readonly selectOrg: (organizationId: string) => Promise<void>;
  readonly addProjectItem: (projectId: string, input: { readonly moduleId: string; readonly quantity: number; readonly optionChoices: OptionChoices; readonly measurePresetId?: string | undefined; readonly baseMode?: ModuleBaseMode | undefined; }) => string | undefined;
  readonly agregados: readonly Agregado[];
  readonly allowedNavIds: ReadonlySet<string>;
  readonly ambientCategories: readonly CategoryNode[];
  /** F142: subgrupos de materiales del taller (árbol de categorías). */
  readonly materialCategories: readonly CategoryNode[];
  /** #1507: subgrupos de herrajes del taller (árbol de categorías). */
  readonly hardwareCategories: readonly CategoryNode[];
  readonly ambientMaterials: readonly AmbientMaterial[];
  readonly analyticsPeriod: AnalyticsPeriodDays;
  readonly applyScenarioB: (projectId: string, role: string, choiceId: string) => void;
  readonly assignableOwners: readonly AssignableOwner[];
  readonly authToken: string | null;
  readonly sessionScope: SessionScope | null;
  /** Active organization type (factory/store/dealer) — org-type role gates. */
  readonly orgType: string | null | undefined;
  /** #453 — factories a store can choose; absent when it manufactures. */
  readonly loadManufacturers?: () => Promise<readonly Manufacturer[]>;
  readonly authUser: AuthUser | null;
  readonly backendBreakdown: QuoteBreakdown | null;
  readonly boardOverrides: Readonly<Record<string, unknown>>;
  readonly breakdownError: string | null;
  readonly breakdownLoading: boolean;
  readonly canAssignOwner: boolean;
  readonly canDeleteProjects: boolean;
  readonly canExportProduction: boolean;
  readonly canMarkProduced: boolean;
  readonly canMutateCatalog: boolean;
  readonly canMutateCustomers: boolean;
  readonly canMutateModules: boolean;
  readonly canMutateProjects: boolean;
  readonly canOpenFabric: boolean;
  readonly catalog: Catalog;
  readonly categories: readonly CategoryNode[];
  readonly commandItems: CommandPaletteItem[];
  readonly components: readonly Component[];
  readonly createAgregado: (item: Agregado) => Promise<void>;
  readonly simulateAgregadoRecipe: RecipeChangeActions['simulate'];
  readonly applyAgregadoRecipe: RecipeChangeActions['apply'];
  readonly createAmbientCategory: (draft: CategoryDraft) => void;
  readonly createAmbientMaterial: (draft: AmbientMaterialDraft) => Promise<void>;
  readonly createCategory: (draft: CategoryDraft) => void;
  readonly createComponent: (draft: ComponentDraft) => Promise<void>;
  readonly createCustomer: (draft: CustomerDraft) => void;
  readonly createEdge: (draft: EdgeDraft) => Promise<string>;
  readonly createFromTemplate: (templateId: string, draft: ProjectDraft) => void;
  readonly createHardware: (draft: HardwareDraft) => void;
  readonly createHardwareKit: (req: HardwareKitCreateRequest) => Promise<HardwareKitResult>;
  readonly createHardwareKitSystem: (
    req: import('@granete/domain').HardwareKitSystemCreateRequest,
  ) => Promise<HardwareKitResult>;
  /** #1596 alcance 3: inserto nuevo para un juego — herraje + selector en una mutación. */
  readonly createInsertoForKit: (
    draft: HardwareDraft,
    kitId: string,
    selectorName?: string,
  ) => Promise<string>;
  /** #1633 «Editar familia» y su relectura tras un 412. */
  readonly editDrawerFamily: (
    edit: import('@granete/domain').DrawerFamilyEdit,
  ) => Promise<{ readonly status: 'saved' } | { readonly status: 'stale'; readonly message: string }>;
  readonly refreshDrawerFamily: (agregadoId: string) => Promise<void>;
  readonly checkDrawerFamilyHeightRemoval: (
    agregadoId: string,
    kitHardwareId: string,
  ) => Promise<import('./stores/catalog/shared').DrawerFamilyHeightRemovalCheck>;
  readonly removeDrawerFamilyHeight: (
    agregadoId: string,
    kitHardwareId: string,
  ) => Promise<import('./stores/catalog/shared').RemoveDrawerFamilyHeightResult>;
  /** #1596 alcance 10: altura faltante para un sistema existente. */
  readonly addSystemHeight: (req: {
    readonly agregadoId: string;
    readonly heightCode: string; // #1633: etiqueta de altura
    /** #1633: altura interior mínima de la altura nueva (dato, no la tabla Blum). */
    readonly khMinMm: number;
    readonly backHeightMm?: number;
    readonly kitCostPerUnit: number;
    readonly widthMm: number;
    readonly depthMm: number;
    readonly designs?: Record<string, import('@granete/domain').HardwareVisualAssetBinding>;
    readonly eligibilityGroup?: import('@granete/domain').HardwareKitSystemEligibilityRequest;
  }) => Promise<{ readonly kitCode: string; readonly agregadoCode: string }>;
  readonly kitTemplates: readonly WorkshopKitTemplateRow[];
  readonly kitTemplatesLoading: boolean;
  readonly kitTemplatesError: string | null;
  readonly loadKitTemplates: () => Promise<void>;
  readonly saveKitTemplate: (row: WorkshopKitTemplateRow) => Promise<WorkshopKitTemplateRow>;
  readonly deleteKitTemplate: (id: string, expectedVersion: number) => Promise<void>;
  readonly createMaterial: (draft: MaterialDraft) => Promise<void>;
  readonly createMaterialCategory: (draft: CategoryDraft) => void;
  readonly createHardwareCategory: (draft: CategoryDraft) => void;
  readonly createModule: (draft: ModuleDraft) => Promise<void>;
  readonly createOptionGroup: (draft: OptionGroupDraft) => void;
  readonly createProject: (draft: ProjectDraft) => void;
  readonly createStructure: (draft: StructureDraft) => void;
  readonly customers: readonly Customer[];
  readonly dashboardHomeMode: "default" | "sales" | "engineering";
  readonly dashboardOwnerBreakdown: readonly OwnerPortfolioRow[] | undefined;
  readonly dashboardRecent: { id: string; name: string; customerLabel: string }[];
  readonly dashboardStats: { activeProjects: number; monthlyQuotedTotal: number; monthlyUnpriced?: number; pricesLoading?: boolean; modulesCount: number; activeMaterials: number; };
  readonly deleteAgregado: (id: string) => Promise<void>;
  readonly deleteAmbientCategory: (id: string) => Promise<void>;
  readonly deleteCategory: (id: string) => Promise<void>;
  readonly deleteMaterialCategory: (id: string) => Promise<void>;
  readonly deleteHardwareCategory: (id: string) => Promise<void>;
  readonly deleteModule: (id: string) => void;
  readonly deleteOptionGroup: (id: string) => Promise<void>;
  readonly deleteProject: (id: string) => void;
  readonly deleteStructure: (id: string) => Promise<void>;
  readonly deleteTemplate: (templateId: string) => void;
  readonly dismissGuestImport: () => void;
  readonly duplicateProjectById: (id: string, draft?: ProjectDraft) => Promise<void>;
  readonly duplicateWithScenarioB: (projectId: string, role: string, choiceId: string) => void;
  readonly edges: readonly EdgeBand[];
  readonly exportBusy: boolean;
  readonly exportCommercialScenarioPdf: (projectId: string, role: string, choiceId: string) => Promise<void>;
  readonly exportErrors: readonly ExportIssue[];
  readonly fabricActiveClaims: readonly FabricActiveClaim[];
  readonly fabricBatchConfirmMessage: (itemCount: number, target: ItemFloorStatus) => string;
  readonly fabricMetrics: DashboardMetrics | null;
  readonly fabricMetricsByProject: Readonly<Record<string, FabricProjectMetrics>>;
  readonly filterProjectsToPlant: boolean;
  readonly getMaterialCostPerM2: (input: { widthMm: number; lengthMm: number; boardPrice: number; wastePercent: number; }) => number;
  readonly getRepository: () => WorkspaceRepository;
  readonly goHomeFromScreen: () => void;
  readonly groupLabels: Record<string, string>;
  readonly guestImportError: string | null;
  readonly guestImportLoading: boolean;
  readonly handleCancelPurchaseOrder: (id: string) => Promise<void>;
  readonly handleDeactivateSupplier: (id: string) => Promise<void>;
  readonly handleEmitPurchaseOrder: (id: string) => Promise<void>;
  readonly handleExportAssemblySheets: (projectId?: string | undefined) => Promise<void>;
  readonly handleExportCncPilot: (projectId?: string | undefined) => Promise<void>;
  readonly handleExportCommercialQuote: (revisions: QuoteRevisionsQuery["revisions"], quoteRevisionId: string) => Promise<void>;
  readonly handleExportCommercialQuotePdf: (revisions: QuoteRevisionsQuery["revisions"], quoteRevisionId: string, variant: "detailed" | "summary") => Promise<void>;
  readonly buildCommercialQuotePdfForRevision: (revisions: QuoteRevisionsQuery["revisions"], quoteRevisionId: string, variant: "detailed" | "summary") => Promise<
    | { readonly ok: true; readonly bytes: Uint8Array; readonly fileName: string }
    | { readonly ok: false; readonly issues: ReadonlyArray<{ readonly message: string }> }
  >;
  readonly handleExportCutListCsv: (projectId?: string | undefined) => Promise<void>;
  readonly handleExportCutPlanPdf: (cutPlan: CutPlan) => Promise<void>;
  readonly handleExportCutPlanDxf: (cutPlan: CutPlan, variant: 'sheets' | 'pieces') => Promise<void>;
  readonly handleExportCutPlanPtx: (
    cutPlan: CutPlan,
    mode?: 'unified' | 'by-material',
    manufacturingLabels?: ManufacturingLabelProjection,
  ) => Promise<void>;
  /** #591 display summary of the configured cutting target (Optimización). */
  readonly cuttingOutputTarget?: CuttingOutputTargetView | null;
  /** #1005 K3 — machining (KDT) target summary + project-level export. */
  readonly machiningOutputTarget?: CuttingOutputTargetView | null;
  readonly handleExportMachiningKdt: (
    projectId?: string | undefined,
    manufacturingLabels?: import('@granete/domain').ManufacturingLabelProjection,
  ) => Promise<void>;
  readonly resolveCuttingOutputTarget?: (
    cutPlan: import('@granete/domain').CutPlan,
  ) => CuttingOutputTargetView | null;
  readonly handleExportDespiecePdf: (projectId?: string | undefined) => Promise<void>;
  readonly handleExportElevations: (projectId?: string | undefined) => Promise<void>;
  readonly handleExportHardwareList: (projectId?: string | undefined) => Promise<void>;
  readonly handleExportModuleLabels: (projectId?: string | undefined, labelOptions?: ModuleLabelsExportOptions | undefined) => Promise<void>;
  readonly handleExportOptimizer: (projectId?: string | undefined) => Promise<void>;
  readonly releaseLabelsFor: (projectId: string) => import('@granete/ui').ReleaseLabelsSource | undefined;
  readonly releaseHardwareFor: (projectId: string) => ReleaseHardwareLoader | undefined;
  readonly handleExportPieceLabels: (projectId?: string | undefined, labelOptions?: PieceLabelsExportOptions | undefined) => Promise<void>;
  readonly handleExportProductionPack: (projectId?: string | undefined) => Promise<void>;
  readonly handleFabricBatchAdvance: (projectId: string, itemIds: readonly string[], target: ItemFloorStatus) => void;
  readonly handleFabricClaim: (projectId: string, sector: FabricStation) => Promise<void>;
  readonly handleFabricFinish: (activityId: string, piecesCount: number) => Promise<void>;
  readonly handleFloorAdvance: (projectId: string, itemId: string, target: ItemFloorStatus) => void;
  /** #301 — advance one PIECE's current operation (physical stations). */
  readonly handleAdvancePart: (projectId: string, partId: string) => void;
  /** #301 — advance one UNIT through the server-side assembly gate. */
  readonly handleAdvanceUnit: (projectId: string, unitId: string) => void;
  /** #301 — generate physical executions after a production release. */
  readonly handleGeneratePartExecutions: (projectId: string) => void;
  /** #303 — installation job mutations (visits, issues, punch, closeout). */
  readonly installationJobHandlers: InstallationJobPanelHandlers;
  readonly missingRequirements: readonly MissingRequirementsProject[];
  readonly planningByProject: Readonly<Record<string, MaterialPlanningCardView>>;
  readonly planningHandlers: MaterialPlanningHandlers;
  readonly qualityByProject: Readonly<Record<string, QualityPanelView>>;
  readonly qualityHandlers: QualityHandlers;
  readonly canOverrideQc: boolean;
  /** #304 — job costing: estimate vs actual per obra (roles con costos). */
  readonly costingViewByProject: Readonly<Record<string, CostingPanelView>>;
  readonly costingHandlers: CostingHandlers;
  readonly costingLabelsByMaterial: Readonly<Record<string, string>>;
  readonly canManageCosting: boolean;
  readonly canCaptureCosting: boolean;
  readonly canRecordOtherCosting: boolean;
  readonly canVoidCosting: boolean;
  /** #305 — structured site survey (OC-040/OC-041) + workspace nav (OC-091). */
  readonly surveyHandlers: SurveyHandlers;
  readonly canCaptureSurvey: boolean;
  readonly canVerifySurvey: boolean;
  readonly canApproveSurvey: boolean;
  readonly canUpdateTechnicalWorkflow: boolean;
  readonly overviewNav: ProjectOverviewNav;
  /** #305 — OC-090 exception-first list (owner/manager home). */
  readonly opsExceptions: readonly OpsException[];
  /** #1648 — late / due-this-week counts for the home dashboard (portfolio roles). */
  readonly deliveryRisk: DeliveryRiskSummary | undefined;
  readonly handleLoadCocinaLopezDemo: () => void;
  readonly handleOverridesChange: (overrides: Readonly<Record<string, unknown>>) => void;
  readonly handleReceivePurchaseOrder: (id: string, lines: readonly PoLineInput[]) => Promise<void>;
  readonly handleRecordStockMovement: (payload: { kind: "herrajes" | "tableros" | "cintillas"; materialId: string; type: "entrada" | "salida" | "ajuste" | "despacho"; quantity: number; note?: string | undefined; }) => Promise<void>;
  readonly handleReleaseToDelivery: (projectId: string) => Promise<void>;
  readonly handleSavePurchaseOrder: (data: { id?: string | undefined; supplierId: string; notes?: string | undefined; items: readonly PoLineInput[]; }) => Promise<void>;
  readonly handleSaveSupplier: (data: { id?: string | undefined; name: string; contactName?: string | undefined; email?: string | undefined; phone?: string | undefined; notes?: string | undefined; active?: boolean | undefined; }) => Promise<void>;
  readonly handlePickCanonical: CanonicalPickHandler;
  readonly handleTogglePick: (input: { projectId: string; material: "herrajes" | "tableros" | "cintillas"; status: PickingStatus; }) => void;
  readonly handleUpsertStockMin: (payload: { kind: "herrajes" | "tableros" | "cintillas"; materialId: string; minStock: number; }) => Promise<void>;
  readonly hardware: readonly Hardware[];
  readonly importGuestWorkspace: () => Promise<void>;
  readonly importNestingResult: (projectId: string, nestingImport: { readonly importedAt: string; readonly sourceName?: string | undefined; readonly rows: readonly { readonly materialCode: string; readonly sheetsUsed: number; readonly areaM2?: number | undefined; }[]; }) => void;
  readonly isLoadingShowcase: boolean;
  readonly isSectorScoped: boolean;
  readonly location: ReturnType<typeof useLocation>;
  readonly markProjectProduced: (id: string) => void;
  readonly materialSummary: ProjectMaterialSummary | null;
  readonly materials: readonly MaterialBoard[];
  readonly materialsCreateKey: number;
  readonly moduleEstimates: Record<string, number | null>;
  readonly moduleLabelForFabric: (moduleId: string) => string;
  readonly modulePreview: { costPreview: QuoteBreakdown | null; previewBlocked: boolean; missingGroups: readonly string[]; previewError: string | null; };
  readonly modules: readonly Module[];
  readonly modulesCreateKey: number;
  readonly modulesWithoutPhotoCount: number;
  readonly mySectors: string[] | null;
  readonly navId: AppNavId;
  readonly navigate: NavigateFunction;
  readonly onAddOnsSelectionChange: (id: string | null) => void;
  readonly onCommandItem: (id: string) => void;
  readonly onComponentSelectionChange: (componentId: string | null) => void;
  readonly onDashboardNewMaterial: () => void;
  readonly onDashboardNewModule: () => void;
  readonly onDashboardNewProject: () => void;
  readonly onDashboardOpenMaterials: () => void;
  readonly onDashboardOpenModules: () => void;
  readonly onDashboardOpenProject: (projectId: string) => void;
  readonly onDashboardOpenShowcase: () => void;
  readonly onEntityEditRequest: (section: EntitySection, id: string | null) => void;
  readonly onEntitySelectionChange: (section: EntitySection, id: string | null) => void;
  readonly onFinishesSelectionChange: (id: string | null) => void;
  readonly onLogout: () => void;
  readonly onModuleSelectionChange: (moduleId: string | null) => void;
  readonly onNavigate: (id: AppNavId) => void;
  /** #326: enter a connected sales org (switch org) to invite its team. */
  readonly onEnterConnectedOrg?: (orgId: string, orgName: string, destination?: 'users' | 'settings') => void;
  readonly onProjectSelectionChange: (projectId: string | null) => void;
  readonly onShowcaseUseInQuote: (moduleId: string) => void;
  readonly onShowcaseUseProjectAsReference: (projectId: string) => void;
  readonly onStructureSelectionChange: (structureId: string | null) => void;
  readonly optionGroups: readonly OptionGroup[];
  readonly ownerLabels: Record<string, string>;
  readonly pendingGuestImport: boolean;
  readonly pickingStates: ProjectPickingState[] | null;
  readonly pickingUnavailable: boolean;
  readonly planActor: { userId: string; userName: string; } | undefined;
  readonly presentId: string | null;
  readonly projectActions: ProjectState;
  readonly projectEstimates: Record<string, number | null>;
  readonly projectRetailLines: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly projectPriceMissing: Readonly<Record<string, string>>;
  readonly projectQuote: { breakdown: QuoteBreakdown | null; previewBlocked: boolean; missingGroups: readonly string[]; breakdownError: string | null; };
  readonly projectTemplates: readonly ProjectTemplate[];
  readonly projects: readonly Project[];
  readonly projectsCreateKey: number;
  /** Refresh the workspace read model (server-authoritative) before opening Producción. */
  readonly refreshWorkspace: () => Promise<void>;
  readonly projectsForRole: readonly Project[];
  readonly workspaceLoading: boolean;
  readonly purchaseOrders: PurchaseOrder[] | null;
  readonly purchasingProjects: ActiveProjectMaterial[];
  readonly releasePlanEditSession: (projectId: string) => void;
  readonly removeProjectItem: (projectId: string, itemId: string) => void;
  readonly renewPlanEditSession: (projectId: string) => boolean;
  readonly resolveMediaUrl: (url: string | undefined) => string | undefined;
  readonly restoreProjectItems: (
    projectId: string,
    items: readonly import('@granete/domain').ProjectItem[],
    order?: readonly string[],
  ) => void;
  readonly restoreProjectVersion: (id: string, version: number) => void;
  readonly routeComponentEditId: string | null;
  readonly routeComponentId: string | null;
  readonly routeEngineeringProjectId: string | null;
  /** #738: exact ProductionRelease pinned in the URL (`?release=`). */
  readonly routeEngineeringReleaseId: string | null;
  /** #1183: active workspace tab pinned in the URL (`?tab=`). */
  readonly routeEngineeringTab: string | null;
  readonly routeEntityId: string | null;
  readonly routeModuleEditId: string | null;
  readonly routeModuleId: string | null;
  readonly routeProductionOrderId: string | null;
  readonly routeProductionOrderTab: "herrajes" | "resumen" | "modulos" | "piso" | "despiece" | "etiquetas" | "vistas" | "optimizacion" | "documentos";
  readonly routeProjectId: string | null;
  readonly routeShipmentProjectId: string | null;
  /** #303 — selected project in /installations/:projectId (detail screen). */
  readonly routeInstallationProjectId: string | null;
  readonly routeStructureEditId: string | null;
  readonly routeStructureId: string | null;
  readonly saveAsTemplate: (projectId: string, name: string) => void;
  readonly saveWorkshopSettings: (settings: WorkshopSettings) => Promise<void>;
  readonly machineOutputConfig?: MachineOutputConfigProps | null;
  readonly selectedProjectCutRows: ProductionCutRow[];
  readonly selectedProjectId: string | null;
  readonly session: SessionMode;
  readonly setAmbientMaterialActive: (id: string, active: boolean) => void;
  readonly setAnalyticsPeriod: Dispatch<SetStateAction<AnalyticsPeriodDays>>;
  readonly setCustomerActive: (id: string, active: boolean) => void;
  readonly setEdgeActive: (id: string, active: boolean) => void;
  readonly setEditingModuleId: Dispatch<SetStateAction<string | null>>;
  readonly setHardwareActive: (id: string, active: boolean) => void;
  readonly deleteHardware: (id: string, options?: { readonly deleteParts?: boolean }) => Promise<void>;
  readonly setItemFloorStatus: (projectId: string, itemId: string, status: ItemFloorStatus) => void;
  readonly setMaterialActive: (id: string, active: boolean) => void;
  readonly setShowOnboardingTour: Dispatch<SetStateAction<boolean>>;
  readonly setStructureActive: (id: string, active: boolean) => void;
  readonly showAdminUsers: boolean;
  readonly showCosts: boolean;
  /** `showCosts`, unless the factory did not give its costs to this store (#455). */
  readonly showFactoryCosts: boolean;
  readonly showOnboardingTour: boolean;
  readonly onboardingOffered: boolean;
  readonly dismissOnboardingOffer: () => void;
  readonly showcasePhotos: readonly ShowcasePhotoItem[];
  readonly startEngineering: (projectId: string) => void;
  readonly stockCatalog: StockCatalogView;
  readonly stockMovements: StockMovement[] | null;
  readonly stockRows: MaterialStock[] | null;
  readonly structures: readonly Structure[];
  readonly suppliers: Supplier[] | null;
  readonly toggleComponentActive: (id: string) => void;
  readonly updateAgregado: (item: Agregado) => void | Promise<void>;
  readonly offerAgregadoKitModels: (req: OfferAgregadoKitModelsRequest) => Promise<void>;
  readonly updateAmbientCategory: (id: string, draft: CategoryDraft) => void;
  readonly updateAmbientMaterial: (id: string, draft: AmbientMaterialDraft) => Promise<void>;
  readonly updateCategory: (id: string, draft: CategoryDraft) => void;
  readonly updateComponent: (id: string, draft: ComponentDraft) => void;
  readonly updateCustomer: (id: string, draft: CustomerDraft) => void;
  readonly updateEdge: (id: string, draft: EdgeDraft) => Promise<void>;
  readonly updateHardware: (id: string, draft: HardwareDraft) => void;
  readonly updateHardwareCategory: (id: string, draft: CategoryDraft) => void;
  readonly updateInstallationChecklist: (projectId: string, installationChecklist: readonly InstallationChecklistItem[]) => void;
  readonly updateKitchenLayout: (projectId: string, kitchenLayout: ProjectKitchenLayout) => void;
  readonly updateMaterial: (id: string, draft: MaterialDraft) => Promise<void>;
  readonly updateMaterialCategory: (id: string, draft: CategoryDraft) => void;
  readonly updateMeasureDefaults: (projectId: string, defaults: { readonly inferior?: { readonly depth?: number | undefined; readonly height?: number | undefined; } | undefined; readonly superior?: { readonly depth?: number | undefined; readonly height?: number | undefined; } | undefined; readonly alto?: { readonly depth?: number | undefined; readonly height?: number | undefined; } | undefined; } | undefined) => void;
  readonly updateModule: (id: string, draft: ModuleDraft) => Promise<void>;
  readonly updateOptionGroup: (id: string, draft: OptionGroupDraft) => void;
  readonly updateProject: (id: string, draft: ProjectDraft) => void;
  readonly updateProjectItem: (projectId: string, item: ProjectItem) => void;
  readonly updateProjectLevelChoices: (projectId: string, choices: OptionChoices) => void;
  readonly updateStructure: (id: string, draft: StructureDraft) => void;
  readonly uploadCatalogImage: (file: File) => Promise<string>;
  readonly useProductionWorkspace: boolean;
  /** #738: whether this session can open the Engineering workspace. */
  readonly useEngineeringWorkspace: boolean;
  readonly warehouseProjects: readonly WarehouseProjectInput[];
  readonly warrantyTickets: readonly WarrantyTicket[] | null;
  readonly workshopAnalytics: WorkshopAnalytics | undefined;
  readonly workshopSettings: WorkshopSettings;
  readonly enterSupportSession?: (token: string, orgId: string) => Promise<void>;
  readonly isPlatformAdmin?: boolean;
}

// #1102 LIB-AUTH Slice A / #1184: superficies de autoría del catálogo
// (Catálogos + Librería) donde el bibliotecario compone la próxima versión de
// la biblioteca — sobre ellas la línea contextual identifica el borrador; el
// ciclo completo (probar/publicar/historial/consumidor) vive en el hub
// Biblioteca (navId 'library').
const LIBRARY_AUTHORING_NAV_IDS: readonly AppNavId[] = [
  'materials',
  'edges',
  'hardware',
  'hardwareProfiles',
  'finishes',
  'modules',
  'structures',
  'addOns',
  'components',
  'optionGroups',
];

export function ShellView({ ctx }: { readonly ctx: ShellViewCtx }): ReactNode {
  const {
    acquirePlanEditSession,
    actorRole,
    actorRoles,
    activeOrg,
    organizationChoices,
    organizationSwitchLoading,
    organizationSwitchError,
    refreshOrganizationChoices,
    selectOrg,
    addProjectItem,
    agregados,
    allowedNavIds,
    ambientCategories,
    ambientMaterials,
    materialCategories,
    hardwareCategories,
    analyticsPeriod,
    applyScenarioB,
    assignableOwners,
    authToken,
    sessionScope,
    authUser,
    orgType,
    loadManufacturers,
    boardOverrides,
    canAssignOwner,
    canDeleteProjects,
    canExportProduction,
    canMarkProduced,
    canMutateCatalog,
    canMutateCustomers,
    kitTemplates,
    kitTemplatesError,
    kitTemplatesLoading,
    loadKitTemplates,
    saveKitTemplate,
    deleteKitTemplate,
    canMutateModules,
    canMutateProjects,
    canOpenFabric,
    catalog,
    categories,
    commandItems,
    components,
    createAgregado,
    simulateAgregadoRecipe,
    applyAgregadoRecipe,
    createAmbientCategory,
    createAmbientMaterial,
    createCategory,
    createComponent,
    createCustomer,
    createEdge,
    createFromTemplate,
    createHardware,
    createHardwareKit,
    createHardwareKitSystem,
    createInsertoForKit,
    addSystemHeight,
    editDrawerFamily,
    refreshDrawerFamily,
    checkDrawerFamilyHeightRemoval,
    removeDrawerFamilyHeight,
    createMaterial,
    createMaterialCategory,
    createHardwareCategory,
    createModule,
    createOptionGroup,
    createProject,
    createStructure,
    customers,
    dashboardHomeMode,
    dashboardOwnerBreakdown,
    dashboardRecent,
    dashboardStats,
    deleteAgregado,
    deleteAmbientCategory,
    deleteCategory,
    deleteMaterialCategory,
    deleteHardwareCategory,
    deleteModule,
    deleteOptionGroup,
    deleteProject,
    deleteStructure,
    deleteTemplate,
    dismissGuestImport,
    duplicateProjectById,
    duplicateWithScenarioB,
    edges,
    exportBusy,
    exportCommercialScenarioPdf,
    exportErrors,
    fabricActiveClaims,
    fabricBatchConfirmMessage,
    fabricMetrics,
    fabricMetricsByProject,
    filterProjectsToPlant,
    getMaterialCostPerM2,
    getRepository,
    goHomeFromScreen,
    groupLabels,
    guestImportError,
    guestImportLoading,
    handleCancelPurchaseOrder,
    handleDeactivateSupplier,
    handleEmitPurchaseOrder,
    handleExportAssemblySheets,
    handleExportCncPilot,
    handleExportCommercialQuote,
    handleExportCommercialQuotePdf,
    buildCommercialQuotePdfForRevision,
    handleExportCutListCsv,
    handleExportCutPlanPdf,
    handleExportCutPlanDxf,
    handleExportCutPlanPtx,
    cuttingOutputTarget = null,
    machiningOutputTarget = null,
    handleExportMachiningKdt,
    resolveCuttingOutputTarget,
    handleExportDespiecePdf,
    handleExportElevations,
    handleExportHardwareList,
    handleExportModuleLabels,
    handleExportOptimizer,
    handleExportPieceLabels,
    releaseLabelsFor,
    releaseHardwareFor,
    handleExportProductionPack,
    handleFabricBatchAdvance,
    handleFabricClaim,
    handleFabricFinish,
    handleFloorAdvance,
    handleAdvancePart,
    handleAdvanceUnit,
    handleGeneratePartExecutions,
    installationJobHandlers,
    missingRequirements,
    planningByProject,
    planningHandlers,
    qualityByProject,
    qualityHandlers,
    costingViewByProject,
    costingHandlers,
    costingLabelsByMaterial,
    canManageCosting,
    canCaptureCosting,
    canRecordOtherCosting,
    canVoidCosting,
    surveyHandlers,
    canCaptureSurvey,
    canVerifySurvey,
    canApproveSurvey,
    canUpdateTechnicalWorkflow,
    overviewNav,
    opsExceptions,
    deliveryRisk,
    canOverrideQc,
    handleLoadCocinaLopezDemo,
    handleOverridesChange,
    handleReceivePurchaseOrder,
    handleRecordStockMovement,
    handleReleaseToDelivery,
    handleSavePurchaseOrder,
    handleSaveSupplier,
    handlePickCanonical,
    handleTogglePick,
    handleUpsertStockMin,
    hardware,
    importGuestWorkspace,
    importNestingResult,
    isLoadingShowcase,
    isSectorScoped,
    location,
    markProjectProduced,
    materialSummary,
    materials,
    materialsCreateKey,
    moduleEstimates,
    moduleLabelForFabric,
    modulePreview,
    modules,
    modulesCreateKey,
    modulesWithoutPhotoCount,
    mySectors,
    navId,
    navigate,
    onAddOnsSelectionChange,
    onCommandItem,
    onComponentSelectionChange,
    onDashboardNewMaterial,
    onDashboardNewModule,
    onDashboardNewProject,
    onDashboardOpenMaterials,
    onDashboardOpenModules,
    onDashboardOpenProject,
    onDashboardOpenShowcase,
    onEntityEditRequest,
    onEntitySelectionChange,
    onFinishesSelectionChange,
    onLogout,
    onModuleSelectionChange,
    onNavigate,
    onEnterConnectedOrg,
    onProjectSelectionChange,
    onShowcaseUseInQuote,
    onShowcaseUseProjectAsReference,
    onStructureSelectionChange,
    optionGroups,
    ownerLabels,
    pendingGuestImport,
    pickingStates,
    pickingUnavailable,
    planActor,
    presentId,
    projectActions,
    projectEstimates,
    projectRetailLines,
    projectPriceMissing,
    projectQuote,
    projectTemplates,
    projects,
    refreshWorkspace,
    projectsCreateKey,
    projectsForRole,
    workspaceLoading,
    purchaseOrders,
    purchasingProjects,
    releasePlanEditSession,
    removeProjectItem,
    renewPlanEditSession,
    resolveMediaUrl,
    restoreProjectItems,
    restoreProjectVersion,
    routeComponentEditId,
    routeComponentId,
    routeEngineeringProjectId,
    routeEngineeringReleaseId,
    routeEngineeringTab,
    routeEntityId,
    routeModuleEditId,
    routeModuleId,
    routeProductionOrderId,
    routeProductionOrderTab,
    routeProjectId,
    routeShipmentProjectId,
    routeInstallationProjectId,
    routeStructureEditId,
    routeStructureId,
    saveAsTemplate,
    saveWorkshopSettings,
    selectedProjectCutRows,
    selectedProjectId,
    session,
    setAmbientMaterialActive,
    setAnalyticsPeriod,
    setCustomerActive,
    setEdgeActive,
    setEditingModuleId,
    setHardwareActive,
    deleteHardware,
    setItemFloorStatus,
    setMaterialActive,
    setShowOnboardingTour,
    setStructureActive,
    dismissOnboardingOffer,
    onboardingOffered,
    showAdminUsers,
    showCosts,
    showFactoryCosts,
    showOnboardingTour,
    showcasePhotos,
    startEngineering,
    stockCatalog,
    stockMovements,
    stockRows,
    structures,
    suppliers,
    toggleComponentActive,
    updateAgregado,
    offerAgregadoKitModels,
    updateAmbientCategory,
    updateAmbientMaterial,
    updateCategory,
    updateComponent,
    updateCustomer,
    updateEdge,
    updateHardware,
    updateInstallationChecklist,
    updateKitchenLayout,
    updateMaterial,
    updateMaterialCategory,
    updateHardwareCategory,
    updateMeasureDefaults,
    updateModule,
    updateOptionGroup,
    updateProject,
    updateProjectItem,
    updateProjectLevelChoices,
    updateStructure,
    uploadCatalogImage,
    useProductionWorkspace,
    useEngineeringWorkspace,
    warehouseProjects,
    warrantyTickets,
    workshopAnalytics,
    workshopSettings,
    machineOutputConfig = null,
    enterSupportSession,
    isPlatformAdmin,
  } = ctx;
  // F178: post users.role drop, gates read the union — actorRole alone is
  // undefined for fresh sessions and hid whole sections (embarques,
  // instalaciones) for every authenticated user.
  const canAccessEmbarques = anyRole(actorRoles, roleCanAccessEmbarquesNav);
  const canAccessShipping = anyRole(actorRoles, roleCanAccessShippingNav);
  // #1649: server-backed Cobros / Por cobrar / cuenta corriente.
  // #1651: server-backed bulk price updates and price history.
  const priceUpdateActions = usePriceUpdateActions({
    enabled: session === 'auth' && canMutateCatalog,
    baseUrl: DEFAULT_API_BASE,
    authToken,
    sessionScope,
    materialCategories,
    hardwareCategories,
    materials,
    hardware,
    onApplied: async (applied) => {
      getUiStoreState().toast({ type: 'success', message: `Precios actualizados: ${applied} cambio(s). Las cotizaciones aceptadas no cambian.` });
      await useWorkspaceStore.getState().loadWorkspace();
    },
  });
  // #1670 PS-7 — the plan scene source of every <ConnectedPlanSheet> (Venta
  // draft, Instalación pinned), keyed by this session.
  const planSceneScopeKey = sessionScope ? sessionScopeKey(sessionScope) : null;
  const usePlanScene = useMemo(
    () => makeUsePlanScene(DEFAULT_API_BASE, session === 'auth' ? authToken : null, planSceneScopeKey ?? ['no-session']),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [session, authToken, JSON.stringify(planSceneScopeKey)],
  );
  // #1673 PS-10 — «Descargar PDF» of every plan sheet: the scene on screen,
  // the project's name, the customer's name and the EXACT pinned release's
  // own releasedAt (no other date stands in for it).
  const runPlanPdf = useCallback(async (run: () => ReturnType<typeof downloadPlanSheetPdf>) => {
    const result = await run();
    const toast = getUiStoreState().toast;
    if (!result.ok) {
      toast({ type: 'error', message: result.message });
      return;
    }
    toast({ type: 'success', message: `✓ ${result.fileName} ${result.delivery === 'saved' ? 'guardado' : 'descargado'} (${result.pages} ${result.pages === 1 ? 'hoja' : 'hojas'})` });
  }, []);
  const exportPlanPdf = useCallback<ExportPlanPdf>(
    async ({ projectId, designRevisionId, scene, variant, pinnedLabel }) => {
      const project = projects.find((p) => p.id === projectId);
      const release = project?.resolvedProductionRelease;
      const facts: PlanPdfFacts = {
        projectName: project?.name ?? 'Proyecto',
        customerName: project ? resolveCustomerName(project.customerId, customers) : null,
        pinnedLabel,
        // Only the release this sheet is pinned to dates it.
        releasedAt: designRevisionId && release?.designRevisionId === designRevisionId ? release.releasedAt ?? null : null,
      };
      await runPlanPdf(() => downloadPlanSheetPdf(scene, variant, facts));
    },
    [projects, customers, runPlanPdf],
  );
  const paymentRenderers = usePaymentRenderers({
    session,
    authToken,
    sessionScope,
    actorRoles,
    baseUrl: DEFAULT_API_BASE,
    workshopName: workshopSettings?.workshopName,
    projects: projectsForRole,
    customerName: (customerId) => resolveCustomerName(customerId, customers),
    onOpenProject: (projectId) => navigate(projectPath(projectId)),
  });
  const canStartInstallation = anyRole(actorRoles, (r) =>
    roleCanAppendProjectEvent(r, 'installation_started'),
  );
  const assignedInstallationId = new URLSearchParams(location.search).get('order');
  const canClientSignOff = anyRole(actorRoles, (r) =>
    roleCanAppendProjectEvent(r, 'client_signed_off'),
  );
  const canExportProductionUnion = anyRole(actorRoles, roleCanExportProduction);

  // WEB-DT-1 (#500): the Project Furniture matrix route pins its exact
  // commercial/design context in the URL query string.
  // #497 T7: stateless draft preview for the Parámetros tab (constructing the
  // client once per shell is safe — it owns no state).
  const modulePreviewClient = useMemo(
    () => new GraneteApiClient(DEFAULT_API_BASE),
    [],
  );
  // #1533: the Ajustes › Agarres section reads/writes grip styles through
  // the generated client (one instance per shell; it owns no state).
  const settingsClient = useMemo(
    () => new GraneteApiClient(DEFAULT_API_BASE),
    [],
  );

  // R5 #1088 — engineering workspace state lives in
  // ./engineering/useEngineeringShellState (verbatim move; invoked at the
  // cluster's exact position to preserve effect order).
  const engineeringShell = useEngineeringShellState({
    navId,
    session,
    authToken,
    sessionScope,
    projects,
    routeEngineeringProjectId,
    routeEngineeringReleaseId,
    routeComponentEditId,
    routeProductionOrderId,
    selectedProjectId,
    refreshWorkspace,
  });
  const {
    componentSideAssignments,
    editingComponentId,
    engManufacturingLabels,
    engManufacturingLabelsError,
    engPartLabels,
    engineeringCommandBusy,
    engineeringCommandError,
    engineeringDemandContext,
    engineeringPlanState,
    engineeringReleaseContext,
    engineeringStateContext,
    factoryConstructionPolicy,
    hardwareProfiles,
    hardwareProfilesForPicker,
    openingProfiles,
    openInEngineeringGuarded,
    orderEngineeringState,
    projectDesignsRoute,
    projectFurnitureRoute,
    projectReconciliationRoute,
    projectWorkshopOccurrences,
    quoteAuthority,
    quoteRevisions,
    runReleaseEngineeringCommand,
    saveComponentConstructionException,
  } = engineeringShell;
  // #1990: hardware of the obra open in Producción or Ingeniería.
  const hardwareProjectId = routeEngineeringProjectId ?? routeProductionOrderId;
  const openProjectHardware = useProjectHardware({
    project: projects.find((p) => p.id === hardwareProjectId),
    releaseId: routeEngineeringProjectId ? routeEngineeringReleaseId : null,
    load: hardwareProjectId ? releaseHardwareFor(hardwareProjectId) : undefined,
    scope: sessionScope ? sessionScopeKey(sessionScope) : ['no-session'],
  });
  const refreshAfterQuoteSent = useCallback(() => {
    void refreshWorkspace?.();
  }, [refreshWorkspace]);
  const renderQuoteSendPanel = useQuoteSendRenderer({
    session,
    authToken,
    sessionScope,
    actorRoles,
    baseUrl: DEFAULT_API_BASE,
    revisions: filterProjectsToPlant || quoteAuthority.kind === 'idle' ? undefined : quoteRevisions,
    buildPdf: buildCommercialQuotePdfForRevision,
    onDeliverySent: refreshAfterQuoteSent,
  });
  const openSettingsForNotices = useCallback(() => onNavigate('settings'), [onNavigate]);
  const customerNotices = useCustomerNoticesRenderer({
    session,
    authToken,
    sessionScope,
    actorRoles,
    baseUrl: DEFAULT_API_BASE,
    onOpenSettings: openSettingsForNotices,
  });
  // #642 / 2A: ONE batch summaries request per session/organization scope
  // feeds every Cotizaciones list card (no per-card revision fetches).
  const commercialSummaries = useProjectsCommercialSummaries({
    baseUrl: DEFAULT_API_BASE,
    token: session === 'auth' ? authToken : null,
    queryKey: projectReconciliationQueryKeys(
      sessionScope ? sessionScopeKey(sessionScope) : ['no-session'],
      selectedProjectId ?? 'no-project',
    ).commercialSummaries,
  });
  const hardwareAssetService = useMemo(() => {
    if (session !== 'auth' || !authToken) return undefined;
    return createApiHardwareAssetService(
      new GraneteApiClient(DEFAULT_API_BASE),
      authToken,
    );
  }, [session, authToken]);
  // #1102 LIB-AUTH Slice A: workspace de autoría de la biblioteca — identidad
  // del borrador y versión publicada para el bibliotecario (platform admin).
  // Los edits de Catálogos siguen por catalogStore sin cambios.
  const libraryWorkspace = useStandardLibraryWorkspace({
    baseUrl: DEFAULT_API_BASE,
    token: session === 'auth' ? authToken : null,
    enabled: isPlatformAdmin === true,
  });
  const libraryAuthoringSurface =
    isPlatformAdmin === true && LIBRARY_AUTHORING_NAV_IDS.includes(navId);
  // #669: session-scoped GLB byte source for every 3D consumer (Proyectar,
  // mueble, Agregado, herraje). Guest sessions fall back to the test seam /
  // procedural representations.
  const glbAssetSource = useApiGlbAssetSource(
    hardwareAssetService,
    DEFAULT_API_BASE,
    sessionScope ? `${sessionScope.userId}:${sessionScope.organizationId ?? 'none'}` : session,
  );
  // #454: the 3D view of a furniture whose recipe this workshop does not have.
  const furniturePreviewSource = useApiFurniturePreviewSource(
    modulePreviewClient,
    session === 'auth' ? authToken : null,
    sessionScope ? `${sessionScope.userId}:${sessionScope.organizationId ?? 'none'}` : session,
  );
  const quoteAuthorityView = quoteAuthority.kind === 'idle'
    ? undefined
    : quoteAuthority.kind === 'ready'
      ? {
          kind: 'ready' as const,
          revisionId: quoteAuthority.revision.id,
          revisionNumber: quoteAuthority.revision.revisionNumber,
          status: quoteAuthority.revision.status,
          projectName: quoteAuthority.snapshot.project.name,
          customerId: quoteAuthority.snapshot.customer.id,
          customerName: quoteAuthority.snapshot.customer.name,
          furnitureQuantity: quoteAuthority.snapshot.lines.reduce(
            (total, line) => total + line.quantity,
            0,
          ),
          currency: quoteAuthority.snapshot.currency,
          capturedAt: quoteAuthority.snapshot.capturedAt,
          amountsWithheld: quoteAuthority.amountsWithheld === true,
          staleMessage: quoteAuthority.staleMessage,
          onRetry: quoteAuthority.retry,
          snapshot: quoteAuthority.snapshot,
          items: quoteAuthority.revision.items,
        }
      : quoteAuthority.kind === 'legacy'
        ? {
            kind: 'legacy' as const,
            revisionId: quoteAuthority.revision.id,
            revisionNumber: quoteAuthority.revision.revisionNumber,
            status: quoteAuthority.revision.status,
            // #642 legacy recovery: the persisted per-unit rows travel with
            // the authority so the detail can render them read-only.
            items: quoteAuthority.revision.items,
            createdAt: quoteAuthority.revision.createdAt,
            publishedAt: quoteAuthority.revision.publishedAt,
            acceptedAt: quoteAuthority.revision.acceptedAt,
            newerRevisionNumber: quoteAuthority.newerRevisionNumber,
            message: quoteAuthority.message,
            staleMessage: quoteAuthority.staleMessage,
            onRetry: quoteAuthority.retry,
          }
        : quoteAuthority.kind === 'error'
          ? { kind: 'error' as const, message: quoteAuthority.message, onRetry: quoteAuthority.retry }
          : quoteAuthority.kind === 'empty'
            ? { kind: 'empty' as const, message: quoteAuthority.message }
            : { kind: 'loading' as const };
  const canRequoteDesignChanges = session === 'auth' && anyRole(actorRoles, roleCanMutateProjects);
  const canApproveDesignRevisionsHint =
    session === 'auth' && anyRole(actorRoles, roleCanApproveDesignRevisions);
  const canReleaseProductionHint =
    session === 'auth' && anyRole(actorRoles, roleCanReleaseProduction);
  const canMutateQuoteRevisionsHint =
    session === 'auth' && anyRole(actorRoles, roleCanMutateProjects);
  const canAcceptQuoteRevisionsHint =
    session === 'auth' && anyRole(actorRoles, roleCanAcceptQuoteRevisions);
  // #1648: committed delivery date — server command, same roles as the event.
  const canCommitDeliveryHint =
    session === 'auth' && anyRole(actorRoles, (r) => roleCanAppendProjectEvent(r, 'delivery_date_changed'));

  return (

    <GlbAssetSourceProvider source={glbAssetSource}>
    <FurniturePreviewSourceProvider source={furniturePreviewSource}>
    <PlanSceneSourceProvider usePlanScene={usePlanScene} exportPlanPdf={exportPlanPdf}>
    <AppShell
      activeId={navId}
      onNavigate={onNavigate}
      hrefForNav={pathForNav}
      onLogout={onLogout}
      sessionMode={sessionScope?.mode === 'support' ? 'support' : session}
      organization={activeOrg}
      organizationChoices={organizationChoices}
      organizationSwitchLoading={organizationSwitchLoading}
      organizationSwitchError={organizationSwitchError}
      onOrganizationChoicesRefresh={refreshOrganizationChoices}
      onOrganizationChange={selectOrg}
      user={
        authUser
          ? {
              email: authUser.email,
              // N9: user.role is gone (000090) — label the union's first role
              // with the legacy single role as fallback for stale sessions.
              role: actorRoles[0] ?? authUser.role,
              roles: actorRoles,
            }
          : null
      }
      showAdminUsers={showAdminUsers}
      allowedNavIds={allowedNavIds}
      navMode={workshopSettings.navMode === 'simplified' ? 'simplified' : 'departmental'}
      commandItems={commandItems}
      onCommandItem={onCommandItem}
    >
      {/* #1184: en las superficies de autoría el stack de revisiones se
          reduce a una línea contextual — el ciclo completo vive en el hub
          Biblioteca (navId 'library'), no se repite por pantalla. */}
      {libraryAuthoringSurface && libraryWorkspace.currentDraft && !libraryWorkspace.error ? (
        <LibraryDraftContextLine
          draftVersion={libraryWorkspace.currentDraft.version}
          href={pathForNav('library')}
        />
      ) : null}
      {navId === 'library' && isPlatformAdmin === true ? (
        <LibraryWorkspaceScreen
          onGoHome={goHomeFromScreen}
          currentPublished={libraryWorkspace.currentPublished}
          currentDraft={libraryWorkspace.currentDraft}
          suggestedVersion={libraryWorkspace.suggestedVersion}
          loading={libraryWorkspace.loading}
          opening={libraryWorkspace.opening}
          error={libraryWorkspace.error}
          onOpenDraft={() => {
            void libraryWorkspace.openDraft();
          }}
          onValidateDraft={() => {
            void libraryWorkspace.validateDraft();
          }}
          publishedReleases={libraryWorkspace.publishedReleases}
          currentValidation={libraryWorkspace.currentValidation}
          validating={libraryWorkspace.validating}
          currentDiff={libraryWorkspace.currentDiff}
          diffLoading={libraryWorkspace.diffLoading}
          onRequestDiff={() => {
            void libraryWorkspace.requestDiff();
          }}
          publishing={libraryWorkspace.publishing}
          onPublish={() => libraryWorkspace.publishDraft()}
          consumerPin={libraryWorkspace.consumerPin}
          consumerProfiles={libraryWorkspace.consumerProfiles}
          consumerLoading={libraryWorkspace.consumerLoading}
          consumerError={libraryWorkspace.consumerError}
          onPinConsumer={(releaseId) => libraryWorkspace.pinConsumerRelease(releaseId)}
        />
      ) : null}
      {navId === 'home' ? (
        <Dashboard
          stats={dashboardStats}
          recentProjects={dashboardRecent}
          {...homeCommercialSummariesProps(session, commercialSummaries)}
          projectsCount={projects.length}
          onOpenProject={onDashboardOpenProject}
          onOpenQuotes={() => onNavigate('quotes')}
          onOpenTour={() => {
            dismissOnboardingOffer();
            setShowOnboardingTour(true);
          }}
          onboardingOffered={onboardingOffered}
          onDismissOnboardingOffer={dismissOnboardingOffer}
          isDemoWorkspace={session === 'guest'}
          factoryOrders={
            (orgType === 'store' || orgType === 'dealer') && session === 'auth' && authToken && sessionScope && anyRole(actorRoles, roleCanMutateProjects) ? (
              <StoreOrdersInbox
                key={JSON.stringify(sessionScopeKey(sessionScope))}
                baseUrl={DEFAULT_API_BASE}
                token={authToken}
                queryKey={manufacturingOrdersQueryKey(sessionScopeKey(sessionScope))}
                onOpenQuote={(projectId, quoteRevisionId) => navigate(projectReconciliationPath(projectId, { quoteRevisionId, designId: null, designRevisionId: null }))}
              />
            ) : orgType === 'factory' && session === 'auth' && authToken && sessionScope && anyRole(actorRoles, roleCanReadStoreOrders) ? (
              <FactoryOrdersInbox
                key={JSON.stringify(sessionScopeKey(sessionScope))}
                baseUrl={DEFAULT_API_BASE}
                token={authToken}
                queryKey={manufacturingOrdersQueryKey(sessionScopeKey(sessionScope))}
                onOpenOrder={(orderId) => navigate(storeOrdersPath(orderId))}
              />
            ) : null
          }
          installationOrders={
            session === 'auth' && authToken && sessionScope && anyRole(actorRoles, roleCanAssignInstallation) ? (
              // Al lado va otro aviso con la clave de la sesión: ésta tiene que ser distinta.
              <InstallationOrdersInbox
                key={`installations:${JSON.stringify(sessionScopeKey(sessionScope))}`}
                baseUrl={DEFAULT_API_BASE}
                token={authToken}
                queryKey={installationOrdersQueryKey(sessionScopeKey(sessionScope))}
                canAnswer={canAccessShipping}
                onOpenOrder={(orderId) => navigate(assignedInstallationPath(orderId))}
                onOpenProject={(projectId) => navigate(projectReconciliationPath(projectId, { quoteRevisionId: null, designId: null, designRevisionId: null }))}
              />
            ) : null
          }
          quoteDiscounts={
            (orgType === 'store' || orgType === 'dealer') && session === 'auth' && authToken && sessionScope && anyRole(actorRoles, roleCanMutateProjects) ? (
              <QuoteDiscountsHome
                baseUrl={DEFAULT_API_BASE}
                token={authToken}
                sessionScope={sessionScope}
                actorRoles={actorRoles}
                onOpenQuote={(projectId, quoteRevisionId) => navigate(projectReconciliationPath(projectId, { quoteRevisionId, designId: null, designRevisionId: null }))}
              />
            ) : null
          }
          onNewProject={canMutateProjects ? onDashboardNewProject : undefined}
          onNewModule={canMutateModules ? onDashboardNewModule : undefined}
          onNewMaterial={canMutateCatalog ? onDashboardNewMaterial : undefined}
          ownerBreakdown={dashboardOwnerBreakdown}
          homeMode={dashboardHomeMode}
          analytics={workshopAnalytics}
          analyticsPeriod={analyticsPeriod}
          onAnalyticsPeriodChange={
            workshopAnalytics ? setAnalyticsPeriod : undefined
          }
          analyticsLoading={warrantyTickets === null}
          opsExceptions={workshopAnalytics ? opsExceptions : undefined}
          deliveryRisk={workshopAnalytics ? deliveryRisk : undefined}
          onOpenDeliveryRisk={() => navigate('/quotes?entregas=riesgo')}
          onOpenShowcase={
            dashboardHomeMode === 'sales'
              ? onDashboardOpenShowcase
              : undefined
          }
          onOpenMaterials={onDashboardOpenMaterials}
          onOpenModules={onDashboardOpenModules}
          modulesWithoutPhotoCount={
            dashboardHomeMode === 'engineering'
              ? modulesWithoutPhotoCount
              : undefined
          }
        />
      ) : null}
      {navId === 'production' && canOpenFabric ? (
        <ScreenBoundary screenLabel="Producción" onGoHome={goHomeFromScreen}>
        <FabricScreen
          projects={projectsForRole}
          assignedSectors={isSectorScoped ? mySectors : null}
          metrics={isSectorScoped ? undefined : fabricMetrics}
          canAdvance={
            session === 'auth' &&
            (canMarkProduced || canExportProductionUnion)
          }
          onGeneratePartExecutions={handleGeneratePartExecutions}
          onAdvance={handleFloorAdvance}
          onAdvancePart={handleAdvancePart}
          onAdvanceUnit={handleAdvanceUnit}
          customerLabelFor={(customerId) =>
            resolveCustomerName(customerId, customers)
          }
          moduleLabelFor={moduleLabelForFabric}
          metricsByProject={fabricMetricsByProject}
          pickingStates={pickingStates ?? []}
          activeClaims={fabricActiveClaims}
          onClaim={session === 'auth' ? handleFabricClaim : undefined}
          onFinish={session === 'auth' ? handleFabricFinish : undefined}
          onAdvanceBatch={handleFabricBatchAdvance}
          confirmBatchMessage={fabricBatchConfirmMessage}
          qualityByProject={qualityByProject}
          qualityHandlers={qualityHandlers}
          canOverrideQc={canOverrideQc}
        />
        </ScreenBoundary>
      ) : null}
      {navId === 'shipments' && canAccessEmbarques ? (
        <ScreenBoundary screenLabel="Embarques" onGoHome={goHomeFromScreen}>
        {routeShipmentProjectId ? (() => {
          const shipmentProject = projectsForRole.find(
            (p) => p.id === routeShipmentProjectId,
          );
          if (!shipmentProject) {
            return (
              <EmptyState
                title="Obra no encontrada"
                description="Esa obra no está en embarques o no tenés acceso."
                actionLabel="Volver a Embarques"
                onAction={() => navigate(pathForNav('shipments'))}
              />
            );
          }
          return (
            <EmbarquesProjectDetail
              project={shipmentProject}
              modules={modules}
              catalog={catalog}
              customerName={resolveCustomerName(
                shipmentProject.customerId,
                customers,
              )}
              releaseLabels={releaseLabelsFor(shipmentProject.id)}
              onSetFloorStatus={
                session === 'auth'
                  ? (itemId, status) =>
                      handleFloorAdvance(shipmentProject.id, itemId, status)
                  : undefined
              }
              canSetFloorStatus={
                session === 'auth' &&
                canAccessEmbarques
              }
              onReleaseToDelivery={() => {
                void handleReleaseToDelivery(shipmentProject.id);
              }}
              canReleaseToDelivery={
                session === 'auth' &&
                canAccessEmbarques
              }
              onBack={() => navigate(pathForNav('shipments'))}
            />
          );
        })() : (
          <EmbarquesScreen
            projects={projectsForRole}
            customerLabelFor={(customerId) =>
              resolveCustomerName(customerId, customers)
            }
            onOpenProject={(id) => {
              const target = shipmentDetailPath(id);
              if (location.pathname !== target) navigate(target);
            }}
          />
        )}
        </ScreenBoundary>
      ) : null}
      {navId === 'installations' && canAccessShipping ? (
        <ScreenBoundary screenLabel="Instalaciones" onGoHome={goHomeFromScreen}>
        {routeInstallationProjectId ? (() => {
          const installationProject = projectsForRole.find(
            (p) => p.id === routeInstallationProjectId,
          );
          if (!installationProject) {
            return (
              <EmptyState
                title="Obra no encontrada"
                description="Esa obra no está en instalaciones o no tenés acceso."
                actionLabel="Volver a Instalaciones"
                onAction={() => navigate(pathForNav('installations'))}
              />
            );
          }
          const installationCustomer = customers.find(
            (customer) => customer.id === installationProject.customerId,
          );
          return (
            <InstalacionesProjectDetail
              project={installationProject}
              customerName={installationCustomer?.name}
              customerAddress={installationCustomer?.address}
              customerPhone={installationCustomer?.phone}
              customerEmail={installationCustomer?.email}
              canAdvance={
                session === 'auth' &&
                (canMarkProduced || canExportProductionUnion)
              }
              onAdvance={handleFloorAdvance}
              releaseLabels={releaseLabelsFor(installationProject.id)}
              canManageJob={
                session === 'auth' &&
                canStartInstallation
              }
              canCloseout={
                session === 'auth' &&
                canClientSignOff
              }
              jobHandlers={installationJobHandlers}
              onBack={() => navigate(pathForNav('installations'))}
            />
          );
        })() : session === 'auth' && authToken && sessionScope && activeOrg && assignedInstallationId ? (
          <AssignedInstallationScreen
            key={`${JSON.stringify(sessionScopeKey(sessionScope))}:${assignedInstallationId}`}
            baseUrl={DEFAULT_API_BASE}
            token={authToken}
            queryKey={installationOrdersQueryKey(sessionScopeKey(sessionScope))}
            orderId={assignedInstallationId}
            organizationId={activeOrg.id}
            canWork={canStartInstallation}
            canSignOff={canClientSignOff}
            onBack={() => navigate(pathForNav('installations'))}
            hasProject={(projectId) => projectsForRole.some((project) => project.id === projectId)}
            onOpenProject={(projectId) => navigate(installationDetailPath(projectId))}
          />
        ) : (
          <InstalacionesScreen
            projects={projectsForRole}
            renderAssigned={session === 'auth' && authToken && sessionScope ? (empty) => (
              <AssignedInstallations
                key={JSON.stringify(sessionScopeKey(sessionScope))}
                baseUrl={DEFAULT_API_BASE}
                token={authToken}
                queryKey={installationOrdersQueryKey(sessionScopeKey(sessionScope))}
                onOpenOrder={(orderId) => navigate(assignedInstallationPath(orderId))}
                empty={empty}
              />
            ) : undefined}
            onOpenProject={(id) => {
              const target = installationDetailPath(id);
              if (location.pathname !== target) navigate(target);
            }}
            customerFor={(customerId) =>
              customers.find((customer) => customer.id === customerId)
            }
          />
        )}
        </ScreenBoundary>
      ) : null}
      {navId === 'engineeringDashboard' ? (
        <ScreenBoundary screenLabel="Dashboard de Ingeniería" onGoHome={goHomeFromScreen}>
        <EngineeringDashboard
          projects={projectsForRole.map((p) => ({
            ...p,
            customerLabel: resolveCustomerName(p.customerId, customers),
          }))}
          onOpenProject={(id) => {
            const target = engineeringProjectPath(id);
            if (location.pathname !== target) navigate(target);
          }}
          onOpenQueue={() => {
            const target = pathForNav('engineering');
            if (location.pathname !== target) navigate(target);
          }}
          assignableEngineers={assignableOwners.map((u) => ({ id: u.id, name: u.name }))}
          engineerLabels={ownerLabels}
        />
        </ScreenBoundary>
      ) : null}
      {navId === 'engineering' && !routeEngineeringProjectId ? (
        <ScreenBoundary screenLabel="Ingeniería" onGoHome={goHomeFromScreen}>
        <EngineeringScreen
          projects={projectsForRole.map((p) => ({
            ...p,
            customerLabel: resolveCustomerName(p.customerId, customers),
          }))}
          onStartEngineering={startEngineering}
          onOpenProject={(id) => {
            const target = engineeringProjectPath(id);
            if (location.pathname !== target) navigate(target);
          }}
          onOpenDashboard={() => {
            const target = pathForNav('engineeringDashboard');
            if (location.pathname !== target) navigate(target);
          }}
          currentUserId={authUser?.id}
        />
        </ScreenBoundary>
      ) : null}
      {navId === 'engineering' && routeEngineeringProjectId ? (
        <EngineeringWorkspaceView
          ctx={ctx}
          engineeringShell={engineeringShell}
          projectHardware={openProjectHardware}
          runPlanPdf={runPlanPdf}
          canExportProductionUnion={canExportProductionUnion}
        />
      ) : null}
      {navId === 'warehouseDashboard' ? (
        <ScreenBoundary screenLabel="Dashboard de Almacén" onGoHome={goHomeFromScreen}>
        <WarehouseDashboard
          projects={warehouseProjects}
          stock={stockRows}
          purchaseOrders={purchaseOrders}
          initialPicking={pickingStates}
          onOpenQueue={() => {
            const target = pathForNav('warehouse');
            if (location.pathname !== target) navigate(target);
          }}
          onOpenProject={(id) => {
            // #1173 P0: «Ver picking» respeta la obra — el deep link enfoca
            // su card de picking en el almacén (PurchasingScreen lo consume).
            try {
              sessionStorage.setItem('warehouse_picking_focus', id);
            } catch {
              /* sin storage el deep link degrada a la cola general */
            }
            const target = pathForNav('warehouse');
            if (location.pathname !== target) navigate(target);
          }}
          materialLabels={stockCatalog.labels}
        />
        </ScreenBoundary>
      ) : null}
      {navId === 'warehouse' ? (
        <ScreenBoundary screenLabel="Compras y Almacén" onGoHome={goHomeFromScreen}>
        <PurchasingScreen
          projects={purchasingProjects}
          role={actorRole ?? null}
          assignedSectors={mySectors}
          initialPicking={pickingStates}
          onTogglePick={handleTogglePick}
          onPickCanonical={handlePickCanonical}
          pickingUnavailable={pickingUnavailable}
          onOpenDashboard={() => {
            const target = pathForNav('warehouseDashboard');
            if (location.pathname !== target) navigate(target);
          }}
          onReleaseMaterials={(projectId) =>
            projectActions.releaseProjectMaterials(
              projectId,
              authUser?.id ?? 'unknown',
            )
          }
          planningByProject={planningByProject}
          planningHandlers={planningHandlers}
          missingRequirements={missingRequirements}
          planningUnits={stockCatalog.units}
          stock={stockRows}
          stockMovements={stockMovements}
          stockLabels={stockCatalog.labels}
          stockCatalogOptions={stockCatalog.options}
          materialIdByCode={stockCatalog.materialIdByCode}
          edgeIdByCode={stockCatalog.edgeIdByCode}
          stockPrices={stockCatalog.prices}
          showStockCosts={showFactoryCosts}
          currency={workshopSettings.defaultCurrency ?? undefined}
          onRecordStockMovement={handleRecordStockMovement}
          onUpsertStockMin={handleUpsertStockMin}
          suppliers={suppliers}
          purchaseOrders={purchaseOrders}
          onSaveSupplier={handleSaveSupplier}
          onDeactivateSupplier={handleDeactivateSupplier}
          onSavePurchaseOrder={handleSavePurchaseOrder}
          onEmitPurchaseOrder={handleEmitPurchaseOrder}
          onCancelPurchaseOrder={handleCancelPurchaseOrder}
          onReceivePurchaseOrder={handleReceivePurchaseOrder}
        />
        </ScreenBoundary>
      ) : null}
      {navId === 'salesDashboard' ? (
        <ScreenBoundary screenLabel="Dashboard de Ventas" onGoHome={goHomeFromScreen}>
        <SalesDashboard
          projects={projectsForRole.map((p) => ({
            ...p,
            customerLabel: resolveCustomerName(p.customerId, customers),
          }))}
          onOpenProject={(id) => {
            const target = projectPath(id);
            if (location.pathname !== target) navigate(target);
          }}
          onCancelProject={(id) => {
            void projectActions.changeCommercialStatus(id, 'cancelled', authUser ? { id: authUser.id, role: authUser.role } : undefined);
          }}
          isVendedor={actorRoles.includes('vendedor')}
          currentUserId={authUser?.id}
          vendedores={assignableOwners.map((u) => ({ id: u.id, name: u.name }))}
          ownerLabels={ownerLabels}
          onOpenShowcase={() => navigate(pathForNav('showcase'))}
          receivablesPanel={paymentRenderers.receivablesPanel}
          onNewProject={
            canMutateProjects ? onDashboardNewProject : undefined
          }
        />
        </ScreenBoundary>
      ) : null}
      {navId === 'plantBoard' ? (
        <ScreenBoundary screenLabel="Estado de Planta" onGoHome={goHomeFromScreen}>
        <PlantBoardScreen
          projects={projectsForRole}
          customerLabelFor={(customerId) =>
            resolveCustomerName(customerId, customers)
          }
          onOpenOrder={
            useProductionWorkspace
              ? (id) => {
                  const target = productionOrderPath(id);
                  if (location.pathname !== target) navigate(target);
                }
              : undefined
          }
          onOpenProject={(id) => {
            const target = projectPath(id);
            if (location.pathname !== target) navigate(target);
          }}
        />
        </ScreenBoundary>
      ) : null}
      {navId === 'productionDashboard' ? (
        <ScreenBoundary screenLabel="Panel de producción">
        <ProductionManagerDashboard
          projects={projectsForRole}
          customerLabelFor={(customerId) =>
            resolveCustomerName(customerId, customers)
          }
          onOpenOrder={
            useProductionWorkspace
              ? (id) => {
                  const target = productionOrderPath(id);
                  if (location.pathname !== target) navigate(target);
                }
              : undefined
          }
          onOpenProject={(id) => {
            const target = projectPath(id);
            if (location.pathname !== target) navigate(target);
          }}
          repo={getRepository()}
        />
        </ScreenBoundary>
      ) : null}
      {navId === 'orders' && useProductionWorkspace ? (
        <ProductionWorkspace
          projects={(filterProjectsToPlant ? projectsForRole : filterProductionVisible(projects)).filter(
            projectAllowsProductionAccess,
          )}
          lookupProject={(id) =>
            (filterProjectsToPlant ? projectsForRole : filterProductionVisible(projects)).find((p) => p.id === id)
          }
          onOpenWarehouse={() => navigate(pathForNav('warehouse'))}
          orderProjectId={routeProductionOrderId}
          orderEngineeringState={orderEngineeringState}
          releaseWorkControlsFor={(projectId, releaseId) =>
            // The server only takes decisions from the organization that owns
            // the obra; an external workshop sees the state without commands.
            authToken &&
            canReleaseProductionHint &&
            projects.find((p) => p.id === projectId)?.organizationId === activeOrg?.id
              ? createReleaseWorkControls({
                  client: settingsClient,
                  token: authToken,
                  projectId,
                  releaseId,
                  canSuspend: canReleaseProductionHint,
                  canCancel: anyRole(actorRoles, roleCanCancelReleaseWork),
                  refresh: refreshWorkspace,
                })
              : undefined
          }
          releaseLabelsFor={releaseLabelsFor}
          onOpenEngineering={(projectId, releaseId) => {
            const target = engineeringProjectPath(projectId, { releaseId });
            if (location.pathname + location.search !== target) navigate(target);
          }}
          orderTab={routeProductionOrderTab}
          onOrderTabChange={(tab) => {
            if (!routeProductionOrderId) return;
            const target = productionOrderPath(routeProductionOrderId, tab);
            if (location.pathname !== target) navigate(target);
          }}
          onOpenOrder={(id) => {
            const target = productionOrderPath(id);
            if (location.pathname !== target) navigate(target);
          }}
          onBackToQueue={() => {
            const target = pathForNav('orders');
            if (location.pathname !== target) navigate(target);
          }}
          onOpenDesign={(id) => {
            const target = projectPath(id);
            if (location.pathname !== target) navigate(target);
          }}
          customerLabelFor={(customerId) =>
            resolveCustomerName(customerId, customers)
          }
          salePriceFor={(id) => projectEstimates[id] ?? null}
          resolveCutRows={(projectId) => {
            if (!catalog) {
              return { rows: null, error: 'Catálogo no disponible' };
            }
            const project = projects.find((p) => p.id === projectId);
            if (!project) {
              return { rows: null, error: 'Proyecto no encontrado' };
            }
            try {
              return { rows: generateCutRows(project, catalog) };
            } catch (err) {
              const message =
                err instanceof Error ? err.message : 'Error al resolver despiece';
              return { rows: null, error: message };
            }
          }}
          onExportOptimizer={(id) => {
            void handleExportOptimizer(id);
          }}
          onExportHardware={(id) => {
            void handleExportHardwareList(id);
          }}
          onExportPieceLabels={(id, labels, options) => {
            void handleExportPieceLabels(id, { labels, perUnit: options.perUnit });
          }}
          onExportModuleLabels={(id, labels) => {
            void handleExportModuleLabels(id, { labels });
          }}
          onExportProductionPack={(id) => {
            void handleExportProductionPack(id);
          }}
          onExportElevations={(id) => {
            void handleExportElevations(id);
          }}
          onExportCutListCsv={(id) => {
            void handleExportCutListCsv(id);
          }}
          onMarkProduced={markProjectProduced}
          exportBusy={exportBusy}
          cutRowsFor={
            catalog
              ? (projectId) => {
                  const project = projects.find((p) => p.id === projectId);
                  if (!project) return undefined;
                  try {
                    return generateCutRows(project, catalog);
                  } catch {
                    return undefined;
                  }
                }
              : undefined
          }
          resolveHardware={(project, scoped) =>
            hardwareTabOf(project, catalog, openProjectHardware, scoped)
          }
          modules={modules}
          catalog={catalog}
          catalog3d={
            catalog
              ? {
                  modules,
                  structures,
                  components,
                  agregados,
                  materials,
                  edges,
                  hardware,
                  optionGroups,
                  ambientMaterials,
                  ambientCategories,
                }
              : null
          }
          resolveMediaUrl={resolveMediaUrl}
          loading={workspaceLoading}
          hideHardwareCosts={!showFactoryCosts}
          onImportNesting={importNestingResult}
          canImportNesting={canMutateProjects || canMarkProduced}
          onSetFloorStatus={(projectId, itemId, status) => {
            // #740: the order screen's status select goes through the gated
            // server endpoint (409 + actionable reason when the operational
            // gate blocks) instead of the local-only mirror, so the server —
            // not React — decides.
            handleFloorAdvance(projectId, itemId, status);
          }}
          canSetFloorStatus={
            session === 'auth' &&
            (canMarkProduced || canExportProductionUnion)
          }
          onExportCncPilot={(id) => {
            void handleExportCncPilot(id);
          }}
          onExportAssemblySheets={(id) => {
            void handleExportAssemblySheets(id);
          }}
          activeClaims={fabricActiveClaims}
        />
      ) : null}
      {navId === 'materials' ? (
        <MaterialsCatalog
          priceUpdateAction={priceUpdateActions.materialsAction}
          renderPriceHistory={priceUpdateActions.renderMaterialPriceHistory}
          materials={materials}
          edges={edges}
          materialCategories={materialCategories}
          onCreate={createMaterial}
          onCreateEdge={createEdge}
          onUpdate={updateMaterial}
          onDeactivate={(id) => setMaterialActive(id, false)}
          onReactivate={(id) => setMaterialActive(id, true)}
          onCreateCategory={createMaterialCategory}
          onUpdateCategory={updateMaterialCategory}
          onDeleteCategory={deleteMaterialCategory}
          getCostPerM2={getMaterialCostPerM2}
          openEntityId={routeEntityId}
          onSelectionChange={(id) => onEntitySelectionChange('materials', id)}
          requestCreateKey={materialsCreateKey}
          canMutate={canMutateCatalog}
          showCosts={showFactoryCosts}
          resolveImageUrl={resolveMediaUrl}
          onUploadImage={
            canMutateCatalog && session === 'auth' && authToken
              ? uploadCatalogImage
              : undefined
          }
        />
      ) : null}
      {navId === 'edges' ? (
        <EdgesCatalog
          priceUpdateAction={priceUpdateActions.edgesAction}
          edges={edges}
          onCreate={createEdge}
          onUpdate={updateEdge}
          onDeactivate={(id) => setEdgeActive(id, false)}
          onReactivate={(id) => setEdgeActive(id, true)}
          openEntityId={routeEntityId}
          onSelectionChange={(id) => onEntitySelectionChange('edges', id)}
          canMutate={canMutateCatalog}
          showCosts={showFactoryCosts}
        />
      ) : null}
      {navId === 'hardware' ? (
        <HardwareCatalog
          priceUpdateAction={priceUpdateActions.hardwareAction}
          hardware={hardware}
          onCreate={createHardware}
          onCreateKit={createHardwareKit}
          kitTemplates={kitTemplates}
          kitTemplatesStatus={{ loading: kitTemplatesLoading, notice: kitTemplatesError }}
          onSaveKitTemplate={canMutateCatalog ? saveKitTemplate : undefined}
          onDeleteKitTemplate={canMutateCatalog ? deleteKitTemplate : undefined}
          onReloadKitTemplates={loadKitTemplates}
          agregadoCodes={agregados.map((a) => a.code)}
          agregados={agregados}
          onUpdateAgregado={canMutateCatalog ? updateAgregado : undefined}
          onUpdate={updateHardware}
          onDeactivate={(id) => setHardwareActive(id, false)}
          onReactivate={(id) => setHardwareActive(id, true)}
          onDelete={canMutateCatalog ? (id, options) => deleteHardware(id, options) : undefined}
          openEntityId={routeEntityId}
          onSelectionChange={(id) => onEntitySelectionChange('hardware', id)}
          canMutate={canMutateCatalog}
          showCosts={showFactoryCosts}
          resolveImageUrl={resolveMediaUrl}
          assetService={hardwareAssetService}
          hardwareCategories={hardwareCategories}
          onCreateCategory={canMutateCatalog ? createHardwareCategory : undefined}
          onUpdateCategory={canMutateCatalog ? updateHardwareCategory : undefined}
          onDeleteCategory={canMutateCatalog ? deleteHardwareCategory : undefined}
          onCreateKitSystem={canMutateCatalog ? createHardwareKitSystem : undefined}
          onCreateInserto={canMutateCatalog ? createInsertoForKit : undefined}
          onAddSystemHeight={canMutateCatalog ? addSystemHeight : undefined}
          onEditDrawerFamily={canMutateCatalog ? editDrawerFamily : undefined}
          onRefreshDrawerFamily={refreshDrawerFamily}
          onCheckDrawerFamilyHeightRemoval={canMutateCatalog ? checkDrawerFamilyHeightRemoval : undefined}
          onRemoveDrawerFamilyHeight={canMutateCatalog ? removeDrawerFamilyHeight : undefined}
          optionGroups={optionGroups}
          onCreateOptionGroup={
            canMutateCatalog
              ? (draft) =>
                  createOptionGroup({ ...draft, kind: 'hardware', optionIds: [] })
              : undefined
          }
          onUpdateOptionGroup={
            canMutateCatalog
              ? (id, draft) =>
                  updateOptionGroup(id, { ...draft, kind: 'hardware', code: draft.code })
              : undefined
          }
          onDeleteOptionGroup={canMutateCatalog ? deleteOptionGroup : undefined}
          onUploadImage={
            canMutateCatalog && session === 'auth' && authToken
              ? uploadCatalogImage
              : undefined
          }
        />
      ) : null}
      {navId === 'hardwareProfiles' ? (
        <HardwareProfilesCatalog
          profiles={hardwareProfiles.profiles}
          hardware={hardware}
          onCreate={hardwareProfiles.create}
          onUpdate={hardwareProfiles.update}
          onDeactivate={hardwareProfiles.deactivate}
          canMutate={canMutateCatalog}
        />
      ) : null}
      {navId === 'openingProfiles' ? (
        <OpeningProfilesCatalog
          api={settingsClient}
          token={session === 'auth' ? authToken : null}
          profiles={openingProfiles.profiles}
          onCreate={openingProfiles.create}
          onUpdate={openingProfiles.update}
          onDeactivate={openingProfiles.deactivate}
          canMutate={canMutateCatalog}
          hardwareOptions={hardware.map((item) => ({ id: item.id, code: item.code, name: item.name, active: item.active }))}
          componentOptions={components.map((item) => ({ id: item.id, code: item.code, name: item.name, active: item.active }))}
        />
      ) : null}
      {navId === 'finishes' ? (
        <AmbientMaterialsCatalog
          openEntityId={navId === 'finishes' ? routeEntityId : null}
          onSelectionChange={onFinishesSelectionChange}
          materials={ambientMaterials}
          categories={ambientCategories}
          onCreate={createAmbientMaterial}
          onUpdate={updateAmbientMaterial}
          onDeactivate={(id) => setAmbientMaterialActive(id, false)}
          onReactivate={(id) => setAmbientMaterialActive(id, true)}
          onCreateCategory={createAmbientCategory}
          onUpdateCategory={updateAmbientCategory}
          onDeleteCategory={deleteAmbientCategory}
          canMutate={canMutateCatalog}
          resolveImageUrl={resolveMediaUrl}
          onUploadImage={
            canMutateCatalog && session === 'auth' && authToken
              ? uploadCatalogImage
              : undefined
          }
        />
      ) : null}
      {navId === 'optionGroups' ? (
        <OptionGroupsScreen
          optionGroups={optionGroups}
          materials={materials}
          edges={edges}
          hardware={hardware}
          agregados={agregados}
          modules={modules}
          catalogComponents={components}
          catalogStructures={structures}
          onCreate={createOptionGroup}
          onUpdate={updateOptionGroup}
          onDelete={deleteOptionGroup}
          openEntityId={routeEntityId}
          onSelectionChange={(id) =>
            onEntitySelectionChange('optionGroups', id)
          }
          canMutate={canMutateCatalog}
        />
      ) : null}
      {navId === 'customers' ? (
        <CustomersScreen
          customers={customers}
          projects={projectsForRole}
          onOpenProject={(projectId) => {
            // F118 S4: '/cotizaciones' does not exist in NAV_PATHS — the
            // guard bounced this to Home. Use the route helper.
            navigate(projectPath(projectId));
          }}
          workshopName={workshopSettings?.workshopName}
          // #1127: autoridad propia del fan-out de clientes
          // (admin|gerente_ventas|vendedor — roleCanMutateCustomers), NO
          // canMutateCatalog; sin permiso la pantalla es lectura.
          canMutateCustomers={canMutateCustomers}
          renderCustomerAccount={paymentRenderers.renderCustomerAccount}
          onCreate={createCustomer}
          onUpdate={updateCustomer}
          onDeactivate={(id) => setCustomerActive(id, false)}
          onReactivate={(id) => setCustomerActive(id, true)}
          openEntityId={routeEntityId}
          onSelectionChange={(id) => onEntitySelectionChange('customers', id)}
          canAssignOwner={canAssignOwner}
          assignableOwners={assignableOwners}
          currentUserId={authUser?.id ?? ''}
          ownerLabels={ownerLabels}
        />
      ) : null}

      {navId === 'users' && showAdminUsers && authToken && sessionScope ? (
        <UsersScreen
          key={JSON.stringify(organizationKeys.all(sessionScope))}
          baseUrl={DEFAULT_API_BASE}
          token={authToken}
          orgType={orgType}
          queryKeys={{
            root: organizationKeys.all(sessionScope),
            team: organizationKeys.team(sessionScope),
            invitations: organizationKeys.invitations(sessionScope),
          }}
        />
      ) : navId === 'users' && showAdminUsers && authToken ? (
        <PageLoading label="Validando sesión del taller…" />
      ) : null}
      {navId === 'platform' && isPlatformAdmin && authToken ? (
        <PlatformScreen
          baseUrl={DEFAULT_API_BASE}
          token={authToken}
          onSupportSessionStart={(token, orgId) => {
            if (enterSupportSession) {
              void enterSupportSession(token, orgId);
            }
            onNavigate('home');
          }}
        />
      ) : null}
      {navId === 'settings' ? (
        <SettingsScreen
          api={settingsClient}
          token={session === 'auth' ? authToken : null}
          settings={workshopSettings}
          onSave={async (newSettings) => {
            await saveWorkshopSettings(newSettings);
            if (factoryConstructionPolicy.policy && authToken) {
              await factoryConstructionPolicy.savePolicy(factoryConstructionPolicy.policy);
              // #1699 (revisión B): la política horneada en el catálogo
              // alimenta los previews; sin recargar el workspace, la
              // navegación SPA seguiría resolviendo con la política previa.
              await useWorkspaceStore.getState().loadWorkspace();
            }
          }}
          machineOutput={machineOutputConfig}
          onOpenOnboardingTour={() => setShowOnboardingTour(true)}
          constructionPolicyConfig={
            session === 'auth' && authToken
              ? {
                  policy: factoryConstructionPolicy.policy,
                  activeOverlay: factoryConstructionPolicy.activeOverlay,
                  baseRelease: factoryConstructionPolicy.baseRelease,
                  releases: factoryConstructionPolicy.releases,
                  latestRelease: factoryConstructionPolicy.latestRelease,
                  hasUpstreamUpdate: factoryConstructionPolicy.hasUpstreamUpdate,
                  conflicts: factoryConstructionPolicy.conflicts,
                  rebasing: factoryConstructionPolicy.rebasing,
                  resolvingConflictId: factoryConstructionPolicy.resolvingConflictId,
                  onRebase: factoryConstructionPolicy.rebaseToRelease,
                  onResolveConflict: factoryConstructionPolicy.resolveConflict,
                  onChange: factoryConstructionPolicy.setPolicy,
                  saving: factoryConstructionPolicy.saving,
                  policyDraft:
                    factoryConstructionPolicy.activeOverlay?.policyDraft != null
                      ? overlayOverridesToPolicy(
                          factoryConstructionPolicy.activeOverlay.policyDraft as Record<string, unknown>,
                        )
                      : null,
                  drafting: factoryConstructionPolicy.drafting,
                  onSaveDraft: async (nextPolicy) => {
                    await factoryConstructionPolicy.savePolicyDraft(nextPolicy);
                  },
                  // #1699 (revisión B): activar hace efectiva la política del
                  // catálogo — el workspace se recarga para que los previews
                  // en navegación SPA (sin F5) resuelvan con la nueva.
                  onActivateDraft: async () => {
                    await factoryConstructionPolicy.activatePolicyDraft();
                    await useWorkspaceStore.getState().loadWorkspace();
                  },
                }
              : null
          }
          catalogPublications={
            orgType === 'factory' && authToken && activeOrg && anyRole(actorRoles, (role) => role === 'admin' || role === 'ingeniero')
              ? {
                  baseUrl: DEFAULT_API_BASE,
                  organizationId: activeOrg.id,
                  token: authToken,
                  products: modules.map((module) => ({
                    id: module.id,
                    code: module.code,
                    name: module.name,
                    category: categories.find((category) => category.id === module.categoryId)?.name ?? 'Sin categoría',
                  })),
                  canPublish: actorRoles.includes('admin'),
                }
              : null
          }
          factoryPrices={
            // Muestra costos: el servidor sólo los da a administración y gerencia de ventas.
            orgType === 'factory' && authToken && activeOrg && anyRole(actorRoles, (role) => role === 'admin' || role === 'gerente_ventas')
              ? {
                  baseUrl: DEFAULT_API_BASE,
                  organizationId: activeOrg.id,
                  token: authToken,
                  canCommit: actorRoles.includes('admin'),
                }
              : null
          }
          storeCatalog={
            (orgType === 'store' || orgType === 'dealer') && authToken && activeOrg && anyRole(actorRoles, (role) => role === 'admin' || role === 'gerente_ventas')
              ? {
                  baseUrl: DEFAULT_API_BASE,
                  organizationId: activeOrg.id,
                  token: authToken,
                  canManage: actorRoles.includes('admin'),
                }
              : null
          }
          relationships={
            // El servidor sólo muestra los vínculos a administración y gerencia de ventas.
            authToken && activeOrg && anyRole(actorRoles, (role) => role === 'admin' || role === 'gerente_ventas')
              ? {
                  baseUrl: DEFAULT_API_BASE,
                  token: authToken,
                  organization: activeOrg,
                  canManage: actorRoles.includes('admin'),
                }
              : null
          }
          salesNetwork={
            orgType === 'factory' && authToken && onEnterConnectedOrg
              ? {
                  baseUrl: DEFAULT_API_BASE,
                  token: authToken,
                  onEnterOrg: onEnterConnectedOrg,
                  onOpenOrders: () => navigate(storeOrdersPath(null)),
                }
              : null
          }
        />
      ) : null}
      {navId === 'devices' ? (
        authToken ? (
          <DevicesScreen baseUrl={DEFAULT_API_BASE} token={authToken} />
        ) : (
          <p className="settings-hint">Iniciá sesión para administrar tus dispositivos.</p>
        )
      ) : null}
      {navId === 'security' ? (
        authToken ? (
          <SecurityScreen baseUrl={DEFAULT_API_BASE} token={authToken} />
        ) : (
          <p className="settings-hint">Iniciá sesión para administrar tu seguridad.</p>
        )
      ) : null}
      {navId === 'storeOrders' ? (
        orgType === 'factory' && authToken && sessionScope ? (
          <FactoryOrdersScreen
            key={JSON.stringify(sessionScopeKey(sessionScope))}
            baseUrl={DEFAULT_API_BASE}
            token={authToken}
            queryKey={manufacturingOrdersQueryKey(sessionScopeKey(sessionScope))}
            orderId={new URLSearchParams(location.search).get('order')}
            onOpenOrder={(orderId) => navigate(storeOrdersPath(orderId))}
            canRelease={anyRole(actorRoles, roleCanReleaseProduction)}
            onOpenEngineering={(projectId, releaseId) => navigate(engineeringProjectPath(projectId, { releaseId }))}
          />
        ) : (
          <p className="settings-hint">Esta sección es para fábricas que venden por tiendas.</p>
        )
      ) : null}
      {navId === 'showcase' ? (
        <ShowcaseScreen
          photos={showcasePhotos}
          modules={modules}
          categories={categories}
          resolveImageUrl={resolveMediaUrl}
          isLoadingPhotos={isLoadingShowcase}
          photosError={projectActions.showcasePhotosError}
          onRetryPhotos={() => void projectActions.loadShowcasePhotos()}
          retailPrices={
            (orgType === 'store' || orgType === 'dealer') && session === 'auth' && authToken && sessionScope && anyRole(actorRoles, roleCanSeeStorePrices) ? (
              <RetailPriceLookup baseUrl={DEFAULT_API_BASE} token={authToken} queryKey={['store-retail-prices', ...sessionScopeKey(sessionScope)]} />
            ) : null
          }
          onUseModuleInQuote={
            canMutateProjects ? onShowcaseUseInQuote : undefined
          }
          onUseProjectAsReference={
            canMutateProjects ? onShowcaseUseProjectAsReference : undefined
          }
        />
      ) : null}

      {navId === 'modules' ? (
        <ModulesScreen
          modules={modules}
          optionGroups={optionGroups}
          hardware={hardware}
          categories={categories}
          onCreate={createModule}
          onUpdate={updateModule}
          onDelete={deleteModule}
          onCreateCategory={createCategory}
          onUpdateCategory={updateCategory}
          onDeleteCategory={deleteCategory}
          onEditingChange={setEditingModuleId}
          onSelectionChange={onModuleSelectionChange}
          openModuleId={routeModuleId}
          openModuleEditId={routeModuleEditId}
          onRequestEdit={(id) => onEntityEditRequest('modules', id)}
          costPreview={showFactoryCosts ? modulePreview.costPreview : null}
          previewBlocked={modulePreview.previewBlocked}
          previewError={modulePreview.previewError}
          missingGroups={modulePreview.missingGroups}
          groupLabels={groupLabels}
          moduleEstimates={moduleEstimates}
          requestCreateKey={modulesCreateKey}
          structures={structures}
          catalogComponents={components}
          catalogAgregados={agregados}
          materials={materials}
          edges={edges}
          canMutate={canMutateModules}
          resolveImageUrl={resolveMediaUrl}
          onPreviewAuthoring={
            session === 'auth' && authToken
              ? (request) =>
                  modulePreviewClient.previewFurnitureAuthoring(authToken, request)
              : undefined
          }
          onDiscardStaleEditor={() => {
            void useWorkspaceStore.getState().loadWorkspace();
          }}
          onUploadImage={
            canMutateModules && session === 'auth' && authToken
              ? uploadCatalogImage
              : undefined
          }
          renderBoardEditor={
            catalog
              ? ({ module, compositionKey }) => (
                  <BoardEditor
                    module={module}
                    catalog={catalog}
                    moduleWidth={module.externalDims?.width}
                    moduleHeight={module.externalDims?.height}
                    moduleDepth={module.externalDims?.depth}
                    compositionKey={compositionKey}
                    onOverridesChange={handleOverridesChange}
                  />
                )
              : undefined
          }
          boardOverrides={boardOverrides}
        />
      ) : null}
      {navId === 'structures' ? (
        <StructuresScreen
          structures={structures}
          optionGroups={optionGroups}
          catalogComponents={components}
          catalogAgregados={agregados}
          catalogMaterials={materials}
          catalogEdges={edges}
          catalogHardware={hardware}
          onCreate={createStructure}
          onUpdate={updateStructure}
          onDelete={deleteStructure}
          onDeactivate={(id) => setStructureActive(id, false)}
          onReactivate={(id) => setStructureActive(id, true)}
          openStructureId={routeStructureId}
          openStructureEditId={routeStructureEditId}
          onRequestEdit={(id) => onEntityEditRequest('structures', id)}
          onSelectionChange={onStructureSelectionChange}
          canMutate={canMutateModules}
          resolveImageUrl={resolveMediaUrl}
        />
      ) : null}
      {navId === 'components' ? (
        <ComponentsScreen
          components={components}
          optionGroups={optionGroups}
          materials={materials}
          onCreate={createComponent}
          onUpdate={updateComponent}
          onToggleActive={toggleComponentActive}
          openComponentId={routeComponentId}
          openComponentEditId={routeComponentEditId}
          onRequestEdit={(id) => onEntityEditRequest('components', id)}
          onSelectionChange={onComponentSelectionChange}
          canMutate={canMutateModules}
          factoryPolicy={factoryConstructionPolicy.policy}
          constructionException={{
            componentId: editingComponentId,
            canMutate: canMutateModules,
            stored:
              editingComponentId != null
                ? factoryConstructionPolicy.policy.componentOverrides?.[editingComponentId] ?? null
                : null,
            saving: factoryConstructionPolicy.saving,
            error: factoryConstructionPolicy.error,
            onSave: (override) => saveComponentConstructionException(editingComponentId, override),
          }}
          profileOptions={hardwareProfilesForPicker.profiles.map((p) => ({
            id: p.id, code: p.code, name: p.name, revision: p.revision, active: p.active,
          }))}
          sideAssignments={{
            authenticated: session === 'auth',
            canMutate: canMutateCatalog,
            componentId: editingComponentId,
            assignments: componentSideAssignments.assignments,
            savingSide: null,
            error: componentSideAssignments.error,
            onSet: componentSideAssignments.set,
            onRemove: componentSideAssignments.remove,
          }}
        />
      ) : null}
      {navId === 'addOns' ? (
        // #1369 P2: el id viaja en la request que arma AgregadosScreen
        // (saved.id, el agregado objetivo del modal). Sobrescribirlo acá con
        // routeEntityId lo aplastaba a '' cuando la ruta no tenía entidad
        // seleccionada y el simulate fallaba con «not found».
        <AgregadosScreen
          agregados={agregados}
          openAgregadoId={navId === 'addOns' ? routeEntityId : null}
          onSelectionChange={onAddOnsSelectionChange}
          catalogComponents={components}
          catalogHardware={hardware}
          onCreate={createAgregado}
          onUpdate={updateAgregado}
          onOfferKitModels={canMutateCatalog && canMutateModules ? offerAgregadoKitModels : undefined}
          catalogModules={modules}
          catalogStructures={structures}
          onSimulateRecipe={simulateAgregadoRecipe}
          onApplyRecipe={applyAgregadoRecipe}
          onDelete={deleteAgregado}
          canMutate={canMutateModules}
          optionGroups={optionGroups}
          catalogMaterials={materials}
          catalogEdges={edges}
          resolveImageUrl={resolveMediaUrl}
          onEditKit={(kitHardwareId) => {
            onEntitySelectionChange('hardware', kitHardwareId);
            onNavigate('hardware');
          }}
        />
      ) : null}
      {navId === 'quotes' && projectFurnitureRoute ? (
        authToken ? (
          sessionScope ? (
            <ProjectFurnitureScreen
              key={`pf-${projectFurnitureRoute.projectId}-${JSON.stringify(
                organizationKeys.all(sessionScope),
              )}`}
              baseUrl={DEFAULT_API_BASE}
              token={authToken}
              projectId={projectFurnitureRoute.projectId}
              queryKeys={projectFurnitureQueryKeys(
                sessionScopeKey(sessionScope),
                projectFurnitureRoute.projectId,
              )}
              initialContext={projectFurnitureRoute.context}
              onContextChange={(context) => {
                const target = projectFurniturePath(projectFurnitureRoute.projectId, context);
                if (location.pathname + location.search !== target) {
                  navigate(target, { replace: true });
                }
              }}
              onOpenDesigns={(context) => {
                const target = projectDesignsPath(projectFurnitureRoute.projectId, context);
                if (location.pathname + location.search !== target) {
                  navigate(target);
                }
              }}
              onBack={() => {
                const target = projectPath(projectFurnitureRoute.projectId);
                if (location.pathname !== target) navigate(target);
              }}
            />
          ) : (
            <PageLoading label="Validando sesión del taller…" />
          )
        ) : (
          <p className="settings-hint">Iniciá sesión para ver los muebles de la obra.</p>
        )
      ) : null}

      {navId === 'quotes' && projectDesignsRoute ? (
        authToken ? (
          sessionScope ? (
            <ProjectDesignsScreen
              key={`pd-${projectDesignsRoute.projectId}-${JSON.stringify(
                organizationKeys.all(sessionScope),
              )}`}
              baseUrl={DEFAULT_API_BASE}
              token={authToken}
              projectId={projectDesignsRoute.projectId}
              projectName={
                projects.find((p) => p.id === projectDesignsRoute.projectId)?.name
              }
              canMutate={canMutateProjects}
              catalogMaterials={materials}
              innerEditsCatalog={{ components, hardware }}
              recipesWithheld={workshopSettings.catalogRecipesWithheld === true}
              queryKeys={projectDesignsQueryKeys(
                sessionScopeKey(sessionScope),
                projectDesignsRoute.projectId,
              )}
              initialContext={projectDesignsRoute.context}
              onContextChange={(context) => {
                const target = projectDesignsPath(projectDesignsRoute.projectId, context);
                if (location.pathname + location.search !== target) {
                  navigate(target, { replace: true });
                }
              }}
              onOpenFurnitureMatrix={(context) => {
                const target = projectFurniturePath(projectDesignsRoute.projectId, {
                  quoteRevisionId: null,
                  designId: context.designId,
                  designContextKind: context.revisionId
                    ? 'revision'
                    : context.designId
                    ? 'working'
                    : 'none',
                  designRevisionId: context.revisionId,
                });
                if (location.pathname + location.search !== target) {
                  navigate(target);
                }
              }}
              onOpenReconciliation={(context) => {
                const target = projectReconciliationPath(projectDesignsRoute.projectId, {
                  quoteRevisionId: null,
                  designId: context.designId,
                  designRevisionId: context.revisionId,
                });
                if (location.pathname + location.search !== target) navigate(target);
              }}
              onBack={() => {
                const target = projectPath(projectDesignsRoute.projectId);
                if (location.pathname !== target) navigate(target);
              }}
            />
          ) : (
            <PageLoading label="Validando sesión del taller…" />
          )
        ) : (
          <p className="settings-hint">Iniciá sesión para ver los diseños de la obra.</p>
        )
      ) : null}

      {navId === 'quotes' && projectReconciliationRoute ? (
        authToken ? (
          sessionScope ? (
            <ProjectReconciliationScreen
              key={`pr-${projectReconciliationRoute.projectId}-${JSON.stringify(
                organizationKeys.all(sessionScope),
              )}`}
              baseUrl={DEFAULT_API_BASE}
              token={authToken}
              projectId={projectReconciliationRoute.projectId}
              quoteValidityDays={workshopSettings.quoteValidityDays}
              workshopTimeZone={workshopSettings.timeZone}
              queryKeys={projectReconciliationQueryKeys(
                sessionScopeKey(sessionScope),
                projectReconciliationRoute.projectId,
              )}
              initialContext={projectReconciliationRoute.context}
              onContextChange={(context) => {
                const target = projectReconciliationPath(projectReconciliationRoute.projectId, context);
                if (location.pathname + location.search !== target) {
                  navigate(target, { replace: true });
                }
              }}
              onOpenDesigns={(context) => {
                const target = projectDesignsPath(projectReconciliationRoute.projectId, {
                  designId: context.designId,
                  revisionId: context.revisionId,
                });
                if (location.pathname + location.search !== target) navigate(target);
              }}
              onOpenFurnitureMatrix={(context) => {
                const target = projectFurniturePath(projectReconciliationRoute.projectId, {
                  quoteRevisionId: context.quoteRevisionId,
                  designId: context.designId,
                  designContextKind: context.revisionId ? 'revision' : 'none',
                  designRevisionId: context.revisionId,
                });
                if (location.pathname + location.search !== target) navigate(target);
              }}
              onOpenInProduction={
                useProductionWorkspace
                  ? (projectId) => {
                      void refreshWorkspace().finally(() => {
                        const target = productionOrderPath(projectId);
                        if (location.pathname !== target) navigate(target);
                      });
                    }
                  : undefined
              }
              onOpenInEngineering={
                useEngineeringWorkspace
                  ? (projectId, releaseId) => {
                      // #738: open Engineering pinned to the release the
                      // command returned, guarded against a superseded
                      // context (see openInEngineeringGuarded).
                      openInEngineeringGuarded(projectId, releaseId);
                    }
                  : undefined
              }
              canRequote={canRequoteDesignChanges}
              canApprove={canApproveDesignRevisionsHint}
              canRelease={canReleaseProductionHint}
              manufacturedByFactory={projects.some((project) => project.id === projectReconciliationRoute.projectId
                && project.organizationId !== undefined && !manufacturesProject(project, project.organizationId))}
              canMutateQuote={canMutateQuoteRevisionsHint}
              canAcceptQuote={canAcceptQuoteRevisionsHint}
              canDecideDiscounts={anyRole(actorRoles, roleCanDecideQuoteDiscounts)}
              installationAssignedBy={activeOrg && anyRole(actorRoles, roleCanAssignInstallation) && projects.some((project) => project.id === projectReconciliationRoute.projectId
                && (project.salesOrganizationId ?? project.organizationId) === activeOrg.id) ? activeOrg.id : undefined}
              canOrderFromFactory={(orgType === 'store' || orgType === 'dealer') && anyRole(actorRoles, roleCanMutateProjects)}
              onBack={() => {
                const target = projectPath(projectReconciliationRoute.projectId);
                if (location.pathname !== target) navigate(target);
              }}
            />
          ) : (
            <PageLoading label="Validando sesión del taller…" />
          )
        ) : (
          <p className="settings-hint">Iniciá sesión para ver la reconciliación de la obra.</p>
        )
      ) : null}

      {navId === 'quotes' &&
      !projectFurnitureRoute &&
      !projectDesignsRoute &&
      !projectReconciliationRoute ? (
        <ProjectsScreen
          projects={projectsForRole}
          commercialSummaries={
            commercialSummaries.kind === 'ready'
              ? commercialSummaries.summaries
              : undefined
          }
          commercialSummariesStatus={
            commercialSummaries.kind === 'ready'
              ? 'ready'
              : commercialSummaries.kind === 'error'
                ? 'error'
                : // #1118: sesión local (invitado/demo) nunca consulta el
                  // batch — estado explícito, no «Cargando…» eterno.
                commercialSummaries.kind === 'idle'
                  ? 'unavailable'
                  : 'loading'
          }
          commercialSummariesStale={
            commercialSummaries.kind === 'ready'
              ? (commercialSummaries.staleMessage ?? null)
              : null
          }
          commercialSummariesError={
            commercialSummaries.kind === 'error'
              ? commercialSummaries.message
              : null
          }
          onRetryCommercialSummaries={
            commercialSummaries.kind === 'error'
              ? commercialSummaries.retry
              : // #1118 re-critique: el stale también tiene salida — sin esto
                // el Reintentar del banner nunca renderiza en producción.
                commercialSummaries.kind === 'ready' &&
                  commercialSummaries.staleMessage
                ? commercialSummaries.retry
                : undefined
          }
          modules={modules}
          categories={categories}
          optionGroups={optionGroups}
          materials={materials}
          materialCategories={materialCategories}
          edges={edges}
          hardware={hardware}
          ambientMaterials={ambientMaterials}
          ambientCategories={ambientCategories}
          catalogStructures={structures}
          catalogComponents={components}
          catalogAgregados={agregados}
          resolveImageUrl={resolveMediaUrl}
          customers={customers}
          canAssignOwner={canAssignOwner}
          assignableOwners={assignableOwners}
          loadManufacturers={loadManufacturers}
          ownerLabels={ownerLabels}
          quoteAuthority={quoteAuthorityView}
          onCreate={createProject}
          onUpdate={updateProject}
          onDelete={deleteProject}
          onDuplicate={duplicateProjectById}
          projectTemplates={projectTemplates}
          onSaveAsTemplate={saveAsTemplate}
          onCreateFromTemplate={createFromTemplate}
          onDeleteTemplate={deleteTemplate}
          onAddItem={addProjectItem}
          onUpdateItem={updateProjectItem}
          onRemoveItem={removeProjectItem}
          onRestoreItems={restoreProjectItems}
          onUpdateProjectLevelChoices={updateProjectLevelChoices}
          onUpdateMeasureDefaults={updateMeasureDefaults}
          onUpdateKitchenLayout={updateKitchenLayout}
          planActor={planActor}
          onAcquirePlanEdit={
            planActor ? acquirePlanEditSession : undefined
          }
          onRenewPlanEdit={planActor ? renewPlanEditSession : undefined}
          onReleasePlanEdit={
            planActor ? releasePlanEditSession : undefined
          }
          onApplyScenarioB={applyScenarioB}
          onDuplicateWithScenarioB={duplicateWithScenarioB}
          onExportScenarioPdf={exportCommercialScenarioPdf}
          onUpdateInstallationChecklist={updateInstallationChecklist}
          onImportNesting={importNestingResult}
          onSelectionChange={onProjectSelectionChange}
          breakdown={quoteAuthority.kind === 'ready' ? quoteAuthority.snapshot.breakdown : null}
          materialSummary={materialSummary}
          breakdownLoading={quoteAuthority.kind === 'loading'}
          breakdownError={'message' in quoteAuthority ? quoteAuthority.message : null}
          previewBlocked={false}
          missingGroups={projectQuote.missingGroups}
          groupLabels={groupLabels}
          onExport={
            canExportProduction
              ? () => {
                  void handleExportOptimizer();
                }
              : undefined
          }
          onExportHardware={
            canExportProduction
              ? () => {
                  void handleExportHardwareList();
                }
              : undefined
          }
          onExportPieceLabels={
            canExportProduction
              ? () => {
                  void handleExportPieceLabels();
                }
              : undefined
          }
          onExportProductionPack={
            canExportProduction
              ? () => {
                  void handleExportProductionPack();
                }
              : undefined
          }
          onOpenInProduction={
            useProductionWorkspace
              ? (projectId) => {
                  // #642 demo flow: the release may have been created moments
                  // ago through the Digital Thread commands — refresh the
                  // server read model so the factory order resolves the
                  // canonical authority without a manual reload.
                  void refreshWorkspace().finally(() => {
                    const target = productionOrderPath(projectId);
                    if (location.pathname !== target) navigate(target);
                  });
                }
              : undefined
          }
          onOpenInEngineering={
            useEngineeringWorkspace
              ? (projectId, releaseId) => {
                  // #738: open Engineering pinned to the obra's exact
                  // release (the detail menu passes the resolved
                  // authority), guarded against a superseded context.
                  openInEngineeringGuarded(projectId, releaseId);
                }
              : undefined
          }
          onOpenFurnitureMatrix={(projectId) => {
            const target = projectFurniturePath(projectId);
            if (location.pathname + location.search !== target) navigate(target);
          }}
          onOpenReconciliation={(projectId, quoteRevisionId) => {
            const target = projectReconciliationPath(projectId, {
              quoteRevisionId:
                quoteRevisionId ??
                (quoteAuthority.kind === 'ready' || quoteAuthority.kind === 'legacy'
                  ? quoteAuthority.revision.id
                  : null),
              designId: null,
              designRevisionId: null,
            });
            if (location.pathname !== target) navigate(target);
          }}
          onOpenDesigns={(projectId) => {
            const target = projectDesignsPath(projectId);
            if (location.pathname + location.search !== target) navigate(target);
          }}
          onExportCommercialQuote={
            // #642/3: client exports act on ONE exact revision picked from the
            // cached revision list. Idle authority (guest/local session or no
            // obra selected) has no exact revisions to export — the buttons
            // are absent rather than pretending. Every other state stays
            // visible and fails closed with an actionable message.
            filterProjectsToPlant || quoteAuthority.kind === 'idle'
              ? undefined
              : (quoteRevisionId) =>
                  handleExportCommercialQuote(quoteRevisions, quoteRevisionId)
          }
          onExportCommercialQuotePdf={
            filterProjectsToPlant || quoteAuthority.kind === 'idle'
              ? undefined
              : (quoteRevisionId, variant) => {
                  void handleExportCommercialQuotePdf(quoteRevisions, quoteRevisionId, variant);
                }
          }
          quoteRevisions={
            filterProjectsToPlant || quoteAuthority.kind === 'idle'
              ? undefined
              : quoteRevisions
          }
          exportErrors={exportErrors}
          exportBusy={exportBusy}
          projectEstimates={projectEstimates}
          projectRetailLines={projectRetailLines}
          projectPriceMissing={projectPriceMissing}
          openProjectId={routeProjectId}
          initialDeliveryRiskOnly={new URLSearchParams(location.search).get('entregas') === 'riesgo'}
          requestCreateKey={projectsCreateKey}
          workshopSettings={workshopSettings}
          canMutate={canMutateProjects}
          canDelete={canDeleteProjects}
          onRestoreVersion={restoreProjectVersion}
          showCosts={showCosts}
          costingViewByProject={costingViewByProject}
          costingHandlers={costingHandlers}
          costingLabelsByMaterial={costingLabelsByMaterial}
          canManageCosting={canManageCosting}
          canCaptureCosting={canCaptureCosting}
          canRecordOtherCosting={canRecordOtherCosting}
          canVoidCosting={canVoidCosting}
          surveyHandlers={surveyHandlers}
          canCaptureSurvey={canCaptureSurvey}
          canVerifySurvey={canVerifySurvey}
          canApproveSurvey={canApproveSurvey}
          canUpdateTechnicalWorkflow={canUpdateTechnicalWorkflow}
          overviewNav={overviewNav}
          autoPresentId={presentId}
          photos={selectedProjectId ? projectActions.photos[selectedProjectId] : undefined}
          onUploadPhotos={projectActions.uploadProjectPhotos}
          onUpdatePhoto={projectActions.updateProjectPhoto}
          onDeletePhoto={projectActions.deleteProjectPhoto}
          workshopName={workshopSettings?.workshopName}
          internalMessages={selectedProjectId ? projectActions.internalMessages[selectedProjectId] : undefined}
          onSendInternalMessage={projectActions.sendProjectMessage}
          onUpdateTechnicalWorkflow={projectActions.updateProjectTechnicalWorkflow}
          currentUserId={authUser?.id}
          warranties={selectedProjectId ? projectActions.warranties[selectedProjectId] : undefined}
          availableCutRows={selectedProjectCutRows}
          onCreateWarrantyTicket={projectActions.createWarrantyTicket}
          onUpdateWarrantyTicket={projectActions.updateWarrantyTicket}
          onDeleteWarrantyTicket={(ticketId) => {
            if (selectedProjectId) {
              return projectActions.deleteWarrantyTicket(ticketId, selectedProjectId);
            }
            return Promise.resolve();
          }}
          onUploadWarrantyPhoto={(ticketId, file, kind, caption) => {
            if (selectedProjectId) {
              return projectActions.uploadWarrantyPhoto(ticketId, selectedProjectId, file, kind, caption);
            }
            return Promise.resolve();
          }}
          onExportWarrantyRefabricationOptimizer={projectActions.exportWarrantyRefabricationOptimizer}
          onReleaseToProduction={(projectId, note, options) =>
            projectActions
              .releaseToProduction(projectId, note, options, authUser ? { id: authUser.id, role: authUser.role } : undefined)
              .then(() => handleGeneratePartExecutions(projectId))
          }
          onRevokeProductionRelease={(projectId, reason) =>
            projectActions.revokeProductionRelease(projectId, reason, authUser ? { id: authUser.id, role: authUser.role } : undefined)
          }
          onCreateChangeOrder={(projectId, params) =>
            projectActions.createChangeOrder(projectId, params, authUser ? { id: authUser.id, role: authUser.role } : undefined)
          }
          onSubmitChangeOrder={(projectId, changeOrderId) =>
            projectActions.submitChangeOrder(projectId, changeOrderId, authUser ? { id: authUser.id, role: authUser.role } : undefined)
          }
          onApproveChangeOrder={(projectId, changeOrderId, notes) =>
            projectActions.approveChangeOrder(projectId, changeOrderId, notes, authUser ? { id: authUser.id, role: authUser.role } : undefined)
          }
          onRejectChangeOrder={(projectId, changeOrderId, reason) =>
            projectActions.rejectChangeOrder(projectId, changeOrderId, reason, authUser ? { id: authUser.id, role: authUser.role } : undefined)
          }
          onCreateDesignRevision={(projectId, name, desc) =>
            projectActions.createDesignRevision(projectId, name, desc, authUser ? { id: authUser.id, role: authUser.role } : undefined)
          }
          onDecideApproval={(projectId, approvalId, dec, notes) =>
            projectActions.decideApproval(projectId, approvalId, dec, notes, authUser ? { id: authUser.id, role: authUser.role } : undefined)
          }
          onRequestApproval={(projectId, type, notes) =>
            projectActions.requestApproval(projectId, type, notes, authUser ? { id: authUser.id, role: authUser.role } : undefined)
          }
          onChangeCommercialStatus={(projectId, status) =>
            projectActions.changeCommercialStatus(projectId, status, authUser ? { id: authUser.id, role: authUser.role } : undefined)
          }
          renderPaymentsPanel={paymentRenderers.renderPaymentsPanel}
          renderQuoteSendPanel={renderQuoteSendPanel}
          renderCustomerNoticesPanel={customerNotices.renderPanel}
          renderCustomerNoticesBadge={customerNotices.renderBadge}
          onRecordDeposit={(projectId, params) =>
            projectActions.recordDeposit(projectId, params, authUser ? { id: authUser.id, role: authUser.role } : undefined)
          }
          onCommitDelivery={
            canCommitDeliveryHint ? (projectId, input) => projectActions.commitDeliveryDate(projectId, input) : undefined
          }
        />





      ) : null}

      {/* F118 S3: guest → auth handoff — offer to bring guest work in
          instead of discarding it silently. */}
      <Modal
        open={pendingGuestImport}
        onClose={dismissGuestImport}
        title="Tenés trabajo como invitado"
        size="sm"
        dataTestId="guest-import-modal"
        footer={
          <>
            <button
              type="button"
              className="btn"
              onClick={dismissGuestImport}
              disabled={guestImportLoading}
            >
              Dejarlo local
            </button>
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => {
                void importGuestWorkspace();
              }}
              disabled={guestImportLoading}
              data-testid="guest-import-confirm"
            >
              {guestImportLoading ? 'Importando…' : 'Traer a mi cuenta'}
            </button>
          </>
        }
      >
        <div className="catalog-form">
          <p>
            Encontramos cotizaciones hechas en modo invitado en este
            navegador. Podés importarlas a tu cuenta (catálogo, proyectos y
            plantillas) o dejarlas guardadas localmente para volver al modo
            invitado.
          </p>
          {guestImportError ? (
            <p className="catalog-form__error" data-testid="guest-import-error">
              {guestImportError}
            </p>
          ) : null}
        </div>
      </Modal>

      <OnboardingTourModal
        isOpen={showOnboardingTour}
        onClose={() => setShowOnboardingTour(false)}
        onLoadDemoProject={handleLoadCocinaLopezDemo}
      />

      {/* F148 / #314 — panel del facilitador del benchmark de usabilidad
          (sólo se monta con el flag localStorage del benchmark). */}
      <UsabilityBenchmarkPanel />
    </AppShell>
    </PlanSceneSourceProvider>
    </FurniturePreviewSourceProvider>
    </GlbAssetSourceProvider>
  );
}
