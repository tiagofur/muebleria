export type { OwnerPortfolioRow } from './dashboard/dashboardHelpers';
/**
 * Shared React UI components (no business logic).
 */

export { Placeholder } from './placeholder';
export const PACKAGE_NAME = '@granete/ui' as const;

export {
  ActiveBadge,
  AmbientMaterialsCatalog,
  CatalogPicker,
  CatalogTable,
  EdgesCatalog,
  filterActiveForPicker,
  filterCatalogItems,
  findActiveCodeConflict,
  HardwareCatalog,
  hingeDemandFromDraft,
  HardwareProfilesCatalog,
  OpeningProfilesCatalog,
  openingProfileWriteBody,
  LibraryConsumerViewPanel,
  LibraryDraftContextLine,
  LibraryDraftValidationPanel,
  LibraryPublishConfirmContent,
  LibraryPublishHistoryPanel,
  LibraryDraftWorkspaceBanner,
  MaterialsCatalog,
  matchesCodeOrName,
  normalizeCode,
  validateNonNegativeNumber,
  validateRequiredName,
  validateUniqueCode,
  type ActiveFilterable,
  type CatalogColumn,
  type CatalogPickerOption,
  type CatalogPickerProps,
  type CatalogStatusFilter,
  type CatalogTableProps,
  type CodedCatalogItem,
  type AmbientCategoryDraft,
  type AmbientMaterialDraft,
  type AmbientMaterialsCatalogProps,
  type EdgeDraft,
  type EdgesCatalogProps,
  type FilterCatalogOptions,
  type HingeBandsDraftRow,
  type HardwareDraft,
  type HardwareCatalogProps,
  type HardwareProfilesCatalogProps,
  type HardwareProfileRow,
  type HardwareProfileDraft,
  type HardwareProfileItemDraft,
  type OpeningProfilesCatalogProps,
  type OpeningProfileRow,
  type OpeningProfileDraft,
  type OpeningProfileBodyModifierLike,
  type LibraryConsumerViewPanelProps,
  type LibraryDraftContextLineProps,
  type LibraryDraftValidationPanelProps,
  type LibraryPublishConfirmContentProps,
  type LibraryPublishHistoryPanelProps,
  type LibraryDraftWorkspaceBannerProps,
  type MaterialDraft,
  type MaterialsCatalogProps,
  type SearchableCoded,
} from './catalogs';

export {
  LibraryWorkspaceScreen,
  type LibraryWorkspaceScreenProps,
} from './library/LibraryWorkspaceScreen';

export {
  canShowPricePreview,
  filterOptionIdsByMembers,
  findOptionGroupCodeConflict,
  membersForKind,
  optionGroupKindLabel,
  OptionGroupsScreen,
  PricePreviewGate,
  requiredGroupCodesForModule,
  selectableGroupCodesForModule,
  SEED_OPTION_GROUP_CODES,
  validateOptionGroupCode,
  type CatalogMember,
  type ModuleLikeForRoles,
  type OptionGroupDraft,
  type OptionGroupsScreenProps,
  type PricePreviewGateProps,
  type PricePreviewGateResult,
} from './optionGroups';

export {
  ModulesScreen,
  ModuleShowcase,
  boardPartToDraft,
  defaultOptionChoicesForModule,
  edgesFromFlags,
  emptyBoardPartDraft,
  emptyCategoryDraft,
  emptyHardwareLineDraft,
  emptyModuleDraft,
  filterModulesByQuery,
  flattenCategoriesForSelect,
  flagsFromEdges,
  findModuleCodeConflict,
  formatModuleMoney,
  hardwareLineToDraft,
  moduleToDraft,
  draftToModule,
  mergeBoardOverridesIntoDraft,
  moduleCompositionKey,
  patchInstanceOverrides,
  cleanInstanceOverrides,
  instanceOverridesSummary,
  instanceOverridesKey,
  optionGroupsByKind,
  optionGroupsForBoardParts,
  optionGroupsForHardware,
  parseOptionalNumber,
  SEED_MODULE_CODES,
  suggestPartCode,
  validateModuleCode,
  type BoardPartDraft,
  type CategoryDraft,
  type CostPreview,
  type HardwareLineDraft,
  type ModuleDraft,
  type ModulesScreenProps,
  type ModuleShowcaseProps,
} from './modules';

export {
  ProjectsScreen,
  ExportIssueList,
  PROJECT_STATUSES,
  buildRevisionLines,
  canShowProjectPricePreview,
  countItemsWithModule,
  customersForProjectPicker,
  defaultChoicesForNewItem,
  emptyAddItemDraft,
  emptyProjectDraft,
  filterProjectsByQuery,
  findModuleById,
  formatIsoDate,
  formatLifecycleStatus,
  formatProjectMoney,
  formatRevisionUnitDimensions,
  groupsForModuleItem,
  optionsForGroup,
  projectStatusBadgeClass,
  projectStatusLabel,
  projectToDraft,
  resolveCustomerName,
  validateItemQuantity,
  validateProjectDraft,
  type BuildRevisionLinesOptions,
  type CommercialSummariesStatus,
  type ProjectRevisionLineView,
  type ProjectRevisionUnitView,
  InternalCommsPanel,
  ProjectPhotosGallery,
  WarrantyTicketsPanel,
  type InternalCommsPanelProps,
  type ProjectPhotosGalleryProps,
  type WarrantyTicketsPanelProps,
  type AddItemDraft,
  type ExportIssueListProps,
  type ProjectDraft,
  type ProjectsScreenProps,
  CostingPanel,
  type CostingHandlers,
  costingPanelView,
  MATERIAL_TRUTH_LABELS_ES,
  MATERIAL_BASIS_LABELS_ES,
  type CostingPanelView,
  type SurveyHandlers,
  type ProjectOverviewNav,
} from './projects';

export {
  ProjectFurnitureScreen,
  projectFurnitureQueryKeys,
  ProjectDesignsScreen,
  projectDesignsQueryKeys,
  PROJECT_SERVER_ESTIMATES_QUERY_KEY,
  ProjectReconciliationScreen,
  projectReconciliationQueryKeys,
  type ProjectFurnitureContextState,
  type ProjectFurnitureQueryKeys,
  type ProjectFurnitureScreenProps,
  type ProjectDesignsContextState,
  type ProjectDesignsQueryKeys,
  type ProjectDesignsScreenProps,
} from './digitalThread';

export {
  ShowcaseScreen,
  type ShowcaseScreenProps,
} from './showcase/ShowcaseScreen';
export { RetailPriceLookup, type RetailPriceLookupProps } from './showcase/RetailPriceLookup';
export {
  ProjectsPortfolioView,
  type ProjectsPortfolioViewProps,
} from './showcase/ProjectsPortfolioView';


export {
  WhatsAppButton,
  WhatsAppModal,

  type WhatsAppButtonProps,
  type WhatsAppModalProps,
} from './crm';


export {
  AppShell,
  APP_NAV_SECTIONS,
  SessionDeadlineBanner,
  CommandPalette,
  labelForNavId,
  resolveNavSections,
  useCommandPaletteHotkey,
  type AppNavId,
  type AppShellProps,
  type AppShellSessionUser,
  type CommandPaletteItem,
  type CommandPaletteProps,
  type SessionDeadlineBannerProps,
} from './shell';

export {
  SalesNetworkSection,
  SettingsScreen,
  type SettingsScreenProps,
  DevicesScreen,
  type DevicesScreenProps,
} from './settings';

export { SecurityScreen, type SecurityScreenProps } from './security';
export {
  useStepUp,
  isStepUpChallenge,
  isMFARequired,
  MFAEnrollmentHint,
  type StepUpScope,
  type UseStepUpOptions,
} from './security';

export {
  BrandMark,
  CatalogImage,
  EmptyState,
  ErrorBoundary,
  FullscreenDialog,
  ScreenBoundary,
  formatMoneyDisplay,
  InlineLoading,
  ListSkeleton,
  Modal,
  PageLoading,
  SearchInput,
  Spinner,
  StatusChips,
  submitBusyLabel,
  clearRegisteredDraftSessions,
  draftSessionKey,
  registerDraftSessionBaseline,
  registerDraftSessionScope,
  useDebouncedValue,
  SEARCH_DEBOUNCE_MS,
  type BrandMarkProps,
  type EmptyStateProps,
  type ErrorBoundaryProps,
  type ScreenBoundaryProps,
  type FormatMoneyDisplayOptions,
  type InlineLoadingProps,
  type ListSkeletonProps,
  type PageLoadingProps,
  type SpinnerProps,
  type SpinnerSize,
  type FullscreenDialogProps,
  type ModalProps,
  type ModalSize,
  type SearchInputProps,
  type StatusChipsProps,
  Furniture3DViewer,
  type Furniture3DViewerProps,
} from './common';

export {
  CustomersScreen,
  type CustomerDraft,
  type CustomersScreenProps,
} from './customers';

export {
  Dashboard,
  countActiveMaterials,
  aggregatePortfolioByOwner,
  countActiveProjects,
  countModules,
  formatDashboardMoney,
  selectRecentProjects,
  countMonthlyUnpriced,
  sumMonthlyQuotedTotal,
  type DashboardProps,
  type DashboardRecentProject,
  type DashboardStats,
} from './dashboard';

export {
  ProductionQueue,
  ProductionWorkspace,
  ProductionOrderHub,
  ProjectFloorProgressStrip,
  ProjectFloorStageChip,
  PlantBoardScreen,
  FabricScreen,
  summarizeFabricMetrics,
  EmbarquesScreen,
  embarquesProjects,
  EmbarquesProjectDetail,
  type EmbarquesProjectDetailProps,
  InstalacionesScreen,
  instalacionesProjects,
  InstalacionesProjectDetail,
  type InstalacionesProjectDetailProps,
  InstallationJobPanel,
  type InstallationJobPanelHandlers,
  QualityPanel,
  qualityPanelView,
  type QualityPanelView,
  type QualityHandlers,
  installationJobCardView,
  canCompleteInstallationNow,
  type InstallationJobCardView,
  type DashboardMetrics,
  type SectorDashboard,
  type FabricActiveClaim,
  type FabricProjectMetrics,
  type FabricStation,
  ProductionManagerDashboard,
  filterProductionVisible,
  type ProductionQueueProps,
  type ProductionWorkspaceProps,
  type ProductionOrderHubProps,
  type EngineeringReleaseStateEvidence,
  ProductionBoardView,
  type ProductionBoardViewProps,
  type CuttingOutputTargetView,
  ProductionOrderDispatchPanel,
  type ProductionOrderDispatchPanelProps,
  PRODUCTION_ORDER_TABS,
  parseProductionOrderTab,
  projectAllowsProductionOrder,
  buildProductionOrderReadiness,
  type ProductionOrderTab,
  type ProductionOrderReadiness,
  type ReleaseWorkCommitmentKind,
  type ReleaseWorkCommitmentView,
  type ReleaseWorkControls,
  ReleaseLabelsPanel,
  WorkshopLabelsTab,
  printedLabelIds,
  type ReleaseLabelsData,
  type ReleaseLabelsFile,
  type ReleaseLabelsSource,
  type ReleaseWorkDecisionInput,
  type ReleaseWorkDetailView,
} from './production';

export {
  EngineeringScreen,
  EngineeringWorkspace,
  EngineeringDashboard,
  type EngineeringDashboardProps,
} from './engineering';

export {
  PurchasingScreen,
  WarehouseDashboard,
  PurchaseOrdersPanel,
  MaterialPlanningPanel,
  materialPlanningCardView,
  shortagePoLines,
  type ActiveProjectMaterial,
  type CanonicalPickCommand,
  type CanonicalPickHandler,
  type PurchasingScreenProps,
  type WarehouseDashboardProps,
  type PoLineInput,
  type MaterialPlanningCardView,
  type MaterialPlanningHandlers,
  type MissingRequirementsProject,
} from './purchasing';

export {
  SalesDashboard,
} from './sales';

export {
  BulkPriceUpdateDialog,
  PriceHistoryPanel,
  type BulkPriceUpdateDialogProps,
  type PriceListReader,
  type PriceHistoryPanelProps,
} from './catalogs/prices';

export {
  ProjectPaymentsPanel,
  ReceivablesPanel,
  PAYMENT_METHOD_LABELS_ES,
  formatPaymentMoney,
  receivableAgeDays,
  receivableTotalsByCurrency,
  type ProjectPaymentsPanelProps,
  type ReceivablesPanelProps,
} from './payments';

export {
  QuoteSendPanel,
  bytesToBase64,
  isQuoteRevisionSendable,
  sha256Hex,
  type QuoteSendPanelProps,
  type QuoteSendPdfResult,
  type QuoteSendRevision,
} from './quoteSend';
export { AssignedInstallations, AssignedInstallationScreen, InstallationOrderPanel, InstallationOrdersInbox, installationOrdersQueryKey } from './installationOrders';
export { FactoryOrdersInbox, FactoryOrdersScreen, ManufacturingOrderPanel, StoreOrdersInbox, manufacturingOrdersQueryKey } from './manufacturingOrders';
export { QuoteDiscountPanel, QuoteDiscountsInbox, quoteDiscountsQueryKey } from './quoteDiscounts';
export {
  CustomerNoticesPanel,
  CustomerNoticesBadge,
  CustomerNoticesSettingsSection,
  type CustomerNoticesPanelProps,
  type CustomerNoticesBadgeProps,
  type CustomerNoticesSettingsSectionProps,
} from './customerNotices';

export {
  LoginScreen,
  AcceptInvitationScreen,
  ResetPasswordScreen,
  ForgotPasswordScreen,
  type LoginScreenProps,
  type AcceptInvitationScreenProps,
} from './auth';

export {
  UsersScreen,
  TeamScreen,
  type UserFilter,
  type UserRow,
  type UsersScreenProps,
  type OrgInvitationRow,
} from './users';

export {
  PlatformScreen,
  type PlatformScreenProps,
  type OrganizationRow,
  type PlatformUserRow,
} from './platform';

export {
  StructuresScreen,
  type StructureDraft,
  type StructuresScreenProps,
} from './structures';

export {
  ComponentsScreen,
  draftToComponent,
  type ComponentDraft,
  type ComponentsScreenProps,
} from './components';

export {
  AgregadosScreen,
  type AgregadosScreenProps,
  type AgregadoDraft,
  type RecipeApplyResult,
  type RecipeSimRequest,
  type RecipeSimResult,
} from './agregados';

export {
  ModuleScene3D,
  FurnitureScene3D,
  PartInspector,
  PartList,
  canUseWebGL,
  boardPartToVisual,
  boardPartsToVisuals,
  colorForOptionRole,
  colorForMaterialId,
  materialColorMap,
  materialTextureMap,
  resolveMaterialSurface,
  resolvePartColor,
  sceneFraming,
  layoutProjectRun,
  resolveProject3DPreview,
  DEFAULT_MATERIAL_SURFACE_MODE,
  DEFAULT_TEXTURE_TILE_MM,
  type ModuleScene3DProps,
  type FurnitureScene3DProps,
  type FurnitureSceneModule,
  type PartInspectorProps,
  type PartListProps,
  type BoardPartVisual,
  type BoardColorMode,
  type MaterialColorLookup,
  type MaterialSurfaceMode,
  type MaterialTextureEntry,
  type MaterialTextureLookup,
  type Project3DPreviewResult,
  FurniturePreviewSourceProvider,
  type FurniturePreviewSource,
  type GlbAssetSource,
  type GlbAssetAuthority,
  GlbAssetSourceProvider,
  useGlbAssetAuthority,
  useGlbAssetSource,
} from './preview3d';

// --- Board-first editor (Fase 1) ---
export {
  BoardCanvas,
  type BoardCanvasProps,
  BoardPropertiesPanel,
  type BoardPropertiesPanelProps,
  BoardCostSummary,
  type BoardCostSummaryProps,
  type PartPose,
  type PartDimensions,
  isoProject,
  isoBox,
  boxCorners,
  projectedBounds,
  viewBoxFromBounds,
  type Point2D,
  type Point3D,
  type IsoFace,
} from './editor';

// --- Onboarding Tour (F076) ---
export {
  OnboardingTourModal,
  getHasSeenOnboardingTour,
  setHasSeenOnboardingTour,
  type OnboardingTourModalProps,
} from './onboarding/OnboardingTourModal';

// --- Benchmark de usabilidad Proyectar (F148 / #314) ---
export { UsabilityBenchmarkPanel } from './usability/UsabilityBenchmarkPanel';
export {
  USABILITY_BENCHMARK_FLAG,
  USABILITY_TASKS,
  USABILITY_TASKS_VERSION,
  summarizeUsabilitySessions,
  type UsabilitySession,
  type UsabilitySummary,
  type UsabilityTaskSummary,
  type UsabilityTargetResult,
} from './preview3d/usabilityBenchmark';

export type { MachineOutputConfigProps, MachineOutputCatalogView } from './settings/MachineOutputSelectionSection';

// #1648 — entrega comprometida
export {
  DeliveryCommitmentCard,
  DeliveryStatusChip,
  type DeliveryCommitmentCardProps,
  type DeliveryCommitResult,
  type DeliveryStatusChipProps,
} from './projects/delivery';
export * from './planSheet';
