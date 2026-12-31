/**
 * Domain package entry — pure TypeScript (no UI, fs, or Excel).
 */

export const PACKAGE_NAME = '@granete/domain' as const;

export type {
  HardwareUnit,
  OptionGroupKind,
  Grain,
  EdgeSide,
  ProjectStatus,
  OptionChoices,
  AmbientSurfaceType,
  AmbientMaterial,
  AmbientCategory,
  CategoryNode,
  MaterialBoard,
  MaterialCategory,
  EdgeBand,
  Hardware,
  HardwareCategoryNode,
  HardwareDimensions,
  HardwarePiece,
  HardwarePieceOffset,
  HardwareVisualAssetBinding,
  HardwareVisualGlbBinding,
  HardwareVisualMountFrameBinding,
  User,
  UserRole,
  Customer,
  OptionGroup,
  ModuleCategory,
  EdgeAssignment,
  BoardPart,
  HardwareLine,
  AnchorFace,
  HardwarePlacement,
  DoorAffinity,
  ExternalDims,
  Module,
  Structure,
  StructureRevision,
  FurnitureType,
  PanelThicknessDim,
  DimensionPreset,
  ComponentPlacement,
  ComponentGeometry,
  Perforation,
  MachiningOperationKind,
  MachiningEntryFace,
  MachiningOperation,
  HardwareMachiningPart,
  HardwareMachiningProfile,
  JointKind,
  PanelJointRule,
  BackPanelRule,
  DoorHingeRule,
  JointDrillingRules,
  Component,
  ComponentConstruction,
  ModuleComponentInstance,
  Agregado,
  AgregadoPivotSide,
  AgregadoLocalAxis,
  AgregadoRotateMotion,
  AgregadoTranslateMotion,
  AgregadoMotionKeyframe,
  AgregadoKeyframedMotion,
  AgregadoPresentationMotion,
  ModuleAgregadoInstance,
  ProjectItem,
  ItemCustomDims,
  ItemFloorStatus,
  FloorEventSource,
  FloorStatusEvent,
  ProjectProductionState,
  Project,
  ProjectAuthoringSurface,
  ProjectVersion,
  ProjectTemplate,
  PlacementElevation,
  PlacementMode,
  KitchenWall,
  WallOpening,
  WallOpeningKind,
  ProjectItemPlacement,
  KitchenPlanUnderlay,
  KitchenSpace,
  ProjectKitchenLayout,
  ModuleBaseMode,
  ProjectPlanEditSession,
  InstallationChecklistItem,
  QuotePriceSnapshot,
  Catalog,
  WorkshopSettings,
  Workspace,
  ResolvedBoardPart,
  ResolvedHardwareLine,
  ResolvedBom,
  QuoteBreakdown,
  ProductionCutRow,
  HardwarePurchaseRow,
  PieceLabel,
  ModuleLabel,
  MaterialUsageRow,
  EdgeUsageRow,
  ProjectMaterialSummary,
  ProjectPhotoStage,
  ProjectPhoto,
  ProjectTechnicalStatus,
  ProjectInternalMessageType,
  ProjectInternalMessage,
  WarrantyTicketCategory,
  WarrantyTicketPriority,
  WarrantyTicketStatus,
  WarrantyPhotoKind,
  WarrantyRefabricationPiece,
  WarrantyTicketPhoto,
  WarrantyTicket,
} from './types';



export * from './crm';
export * from './metrics/workshopMetrics';


export {
  DEFAULT_QUOTE_VALIDITY_DAYS,
  DEFAULT_WORKSHOP_SETTINGS,
  DEFAULT_WORKSHOP_TIME_ZONE,
  QUOTE_VALIDITY_DAYS_MAX,
  isValidTimeZone,
  resolveWorkshopSettings,
  withWorkshopSettings,
} from './workshopSettings';

export { effectiveOptionChoices } from './optionChoices';

export {
  canAccessOwnedResource,
  canAccessOwnedResourceRoles,
  resolveOwnerOnCreate,
  resolveOwnerOnCreateRoles,
  resolveOwnerOnUpdate,
  resolveOwnerOnUpdateRoles,
  roleCanAssignOwner,
  rolesCanAssignOwner,
  roleSeesAllOwners,
  rolesSeesAllOwners,
} from './ownership';

export {
  ORGANIZATION_TYPES,
  allowedRolesForOrgType,
  isValidOrganizationType,
  roleAllowedInOrg,
  rolesAllowedInOrg,
} from './organization';
export type { OrganizationType } from './organization';

export type { EffectivePermissionCategory, EffectivePermissionWarning, MembershipReassignmentField, ProductRole, TeamCapability } from './rbac';
export {
  ASSIGNABLE_ROLES,
  PRODUCT_ROLES,
  USER_ROLES,
  isValidUserRole,
  navIdsForRole,
  roleCanAccessCatalogNav,
  roleCanAccessCustomers,
  roleCanAccessModulesNav,
  roleCanAccessShowcaseNav,
  roleCanAccessNav,
  roleCanAccessProjects,
  roleCanAccessSettings,
  roleCanDeleteProject,
  canExportProductionForProject,
  canExportProductionForProjectRecord,
  projectAllowsProductionExport,
  roleCanExportProduction,
  roleCanManageUsers,
  roleCanManageProductionStaff,
  roleCanManageSalesStaff,
  teamCapabilitiesForRoles,
  hasTeamCapability,
  roleCanMarkProduced,
  roleCanMutateCatalog,
  roleCanMutateCustomers,
  roleCanMutateModules,
  roleCanMutateProjects,
  roleCanAcceptQuoteRevisions,
  roleCanDecideQuoteDiscounts,
  roleCanAssignInstallation,
  roleCanReadStoreOrders,
  roleCanSeeStorePrices,
  roleCanApproveDesignRevisions,
  roleCanReleaseProduction,
  roleCanCancelReleaseWork,
  roleCanReopenProject,
  roleCanViewCosts,
  roleCanViewPortfolioDashboard,
  roleLabelEs,
  primaryRoleOf,
  roleUsesProductionQueue,
  roleCanAccessProductionNav,
  roleCanAccessProductionDashboard,
  roleCanAccessEngineeringDashboard,
  roleCanAccessEngineeringNav,
  roleCanAccessSalesDashboard,
  roleCanClaimProductionJob,
  roleIsScopedBySector,
  roleCanAccessFabricNav,
  roleCanAccessShippingNav,
  roleCanAccessEmbarquesNav,
  sectorsAllowedForRole,
  roleCanAdvanceStation,
  roleCanAccessPurchasingNav,
  roleCanAccessWarehouseDashboard,
  roleCanMarkPicking,
  roleCanManageStock,
  roleCanManagePurchasing,
  roleCanAppendProjectEvent,
  type CostVisibilityOptions,
  type UserSector,
  roleCanSuperviseFloor,
  roleCanUpdateTechnicalWorkflow,
  anyRole,
  navIdsForRoles,
  rolesCanAccessNav,
  rolesCanViewCosts,
  effectivePermissionPreviewForRoles,
  rolesCanReceiveMembershipReassignment,
  rolesAllScopedBySector,
  rolesOfUser,
} from './rbac';

export type { CategoryFilterId } from './categories';
export {
  MAX_CATEGORY_DEPTH,
  UNCATEGORIZED_FILTER,
  assertCategoryPlacement,
  canPlaceCategory,
  cascadeFromCategoryId,
  cascadeOptions,
  cascadeSelectedCategoryId,
  categoryDepth,
  categoryFilterIdSet,
  categoryPath,
  childrenOf,
  collectDescendantIds,
  filterModulesByCategory,
  filterAmbientMaterialsByCategory,
  filterMaterialBoardsByCategory,
  filterHardwareByCategory,
  subtreeHeight,
  materialManufacturer,
  MATERIAL_MANUFACTURER_UNSET,
} from './categories';

export { DomainError, ValidationError, ResolutionError } from './errors';

export {
  defaultMeasurePresetId,
  moduleHasMeasurePresets,
  pickPresetByMeasureDefaults,
  resolveLineMeasurePreset,
  resolveModuleMeasurePreset,
  validateModulePresets,
} from './measurePresets';

export {
  CUSTOM_DIMS_BOUNDS,
  moduleAcceptsCustomDims,
  resolveItemDims,
  validateItemCustomDims,
  applyPanelThicknessDim,
  panelThicknessAxis,
  type PanelDimsContext,
} from './itemDims';
export type {
  CustomDimsIssue,
  ItemDims,
  ItemDimsSource,
} from './itemDims';

export {
  DEFAULT_MATERIAL_PREVIEW_COLOR,
  DEFAULT_AMBIENT_MATERIALS,
  resolveAmbientMaterials,
  isValidPreviewColor,
  normalizePreviewColor,
} from './materialPreview';

export {
  defaultPoseForPlacement,
  type PlacementDims,
  type SpatialPose,
} from './spatialPlacement';

export {
  eulerXyzMatrix,
  localBoxMinCornerRenderOffset,
  localOriginWorkshopFromMinCorner,
  groupPositionFromMinCorner,
  type BoardLocalSize,
  type SpatialRotation,
  type Vec3,
} from './spatialAnchor';

export {
  resolveHardwarePlacement,
  resolvePlacementHardwareId,
  hardwarePlacementIdentityError,
  findHardwarePlacementsWithoutIdentity,
  placementsForCopy,
  placementCopyCount,
  rowCopyOfPart,
  normalizeHardwarePreview,
  resolveHardwareDimensions,
  DEFAULT_HARDWARE_PROJECTION_MM,
  DEFAULT_HARDWARE_SIZE_MM,
  snapValue,
  convertWorldDeltaToFaceMm,
  type ResolveHardwarePlacementParams,
  type ResolvedHardwarePlacement,
  type NormalizedHardwarePreview,
  type EffectiveHardwareDimensions,
  type PlacementChoiceMap,
  type PlacementHardwareResolution,
  type HardwarePlacementIdentityIssue,
} from './hardwarePlacement';
export {
  HARDWARE_FINISHES,
  HARDWARE_PART_ROLES,
  HARDWARE_PART_ROLE_LABELS_ES,
  getHardwareFinish,
  isHardwareFinishId,
  hardwarePartRolesForShape,
  matchHardwareFinish,
  normalizeHardwarePartFinishes,
  resolveHardwarePartFinish,
  type HardwareFinish,
  type HardwareFinishId,
} from './hardwareFinishes';
export {
  relationshipCapabilities,
  relationshipTermsWithin,
  type RelationshipCapabilityHolder,
  type RelationshipParty,
  type RelationshipTerms,
} from './organizationRelationship';

export {
  previewPartForComponent,
  type ComponentPreviewInput,
  type ComponentPreviewOptions,
} from './previewComponentPart';

export type { BoardLineCost, HardwareLineCost, LineCost, ComposedModuleInput, ComposedModuleResult, WorkshopOccurrenceAssignment, WorkshopOccurrenceOrdering, WorkshopOccurrenceProjection } from './engine';

export {
  resolveBom,
  componentIdFromComposedPartId,
  workshopPieceId,
  resolveComposedModule,
  calcMaterialCostPerM2,
  calcBoardLineMetrics,
  calcBoardLineCost,
  calcHardwareLineCost,
  calcLineCost,
  calcProjectBreakdown,
  calcProjectBreakdownWithProfileDemand,
  calcProfileDemandHardwareTotal,
  type ProfileDemandLine,
  type ProfileDemandMatrix,
  isProjectClosed,
  projectAllowsContentMutation,
  projectAllowsReopenToDraft,
  projectAllowsReopenToDraftRoles,
  captureQuoteSnapshot,
  transitionProjectStatus,
  generateCutRows,
  generateCutRowsWithLinks,
  applyFrozenWorkshopOccurrenceOrdinals,
  canonicalWorkshopOccurrences,
  canonicalWorkshopParts,
  validateFrozenWorkshopOccurrenceOrdinals,
  formatOptimizerPartDescription,
  generatePieceLabels,
  formatEdgeBandingInstruction,
  generateHardwareList,
  generateProjectMaterialSummary,
  validateAmbientRefs,
  validateBoardPart,
  validateComponent,
  validateHardwareLine,
  validateModule,
  validateStructure,
  validateCatalogEntityCodes,
  evaluatePartFormula,
  resolveStructure,
} from './engine';

export type { ExportIssue } from './exportIssues';
export {
  collectExportIssues,
  collectModuleOptionRoles,
  domainErrorToExportIssue,
} from './exportIssues';

export type {
  CreateProjectFromTemplateOptions,
  DuplicateAgregadoOptions,
  DuplicateComponentOptions,
  DuplicateModuleOptions,
  DuplicateProjectOptions,
  ProjectToTemplateOptions,
} from './duplicate';
export {
  suggestDuplicateCode,
  duplicateModule,
  duplicateAgregado,
  duplicateComponent,
  duplicateProject,
  createProjectFromTemplate,
  projectToTemplate,
} from './duplicate';

export {
  DEFAULT_WALL_CABINET_Z_MM,
  DEFAULT_BASE_CLEARANCE_MM,
  BASE_CLEARANCE_PRESETS_MM,
  WALL_CABINET_Z_PRESETS_MM,
  emptyKitchenLayout,
  DEFAULT_KITCHEN_SPACE_ID,
  DEFAULT_KITCHEN_SPACE_NAME,
  ensureKitchenSpaces,
  syncActiveKitchenSpace,
  setActiveKitchenSpace,
  addKitchenSpace,
  renameKitchenSpace,
  removeKitchenSpace,
  allKitchenPlacements,
  isFreePlacement,
  resolveWallFrames,
  kitchenLayoutWarnings,
  pruneKitchenLayout,
  pruneKitchenLayoutOrClear,
  isKitchenLayoutEmpty,
  wallDirectionYawDeg,
  placementAabb,
  reorderPlacementOnWall,
  offsetMmFromPlanPoint,
  snapOffsetOnWall,
  repackPlacementsOnWall,
  resolveBaseClearanceMm,
  resolveWallCabinetZMm,
  layoutKitchenPlacements,
  nextOffsetOnWall,
  createDefaultLWalls,
  seedDefaultLWallsIfEmpty,
  aabbOverlap2D,
  placedModuleAabb,
  placedModuleCollides,
} from './kitchenLayout';
export type { WallOffsetPeer } from './kitchenLayout';
export type {
  KitchenFootprint,
  ResolvedWallFrame,
  KitchenPlacedModule,
  KitchenLayoutResult,
  Aabb2D,
  CollisionPeer,
} from './kitchenLayout';

export {
  COMMAND_GAP_MM,
  copySelectionToClipboard,
  duplicateSelectionCommand,
  pasteClipboardCommand,
  pasteRelativeCommand,
  firstFreeOffsetOnWall,
  parsePlacementKey,
  placementKeyOf,
} from './kitchenLayoutCommands';
export {
  alignSelectionCommand,
  centerSelectionOnWallCommand,
  compactSelectionOnWallCommand,
  distributeSelectionCommand,
} from './kitchenArrangementCommands';
export { nudgeSelectionCommand } from './kitchenPrecisionCommands';
export {
  WALL_OPENING_KINDS,
  WALL_OPENING_KIND_LABELS_ES,
  WALL_OPENING_DEFAULTS_MM,
} from './kitchenEnvironmentCommands';
export {
  addWall,
  updateWall,
  removeWall,
  addOpening,
  updateOpening,
  removeOpening,
  splitWallSegments,
  wallInwardNormal,
  wallsOccludingCamera,
  ROOM_WALL_HEIGHT_MM,
  MIN_WALL_LENGTH_MM,
  MIN_OPENING_WIDTH_MM,
} from './kitchenEnvironmentCommands';
export type {
  EnvironmentCommandErrorReason,
  EnvironmentCommandResult,
  WallSolidSegment,
} from './kitchenEnvironmentCommands';
export type {
  ClipboardEntry,
  ItemQuantityPatch,
  LayoutCommandErrorReason,
  LayoutCommandResult,
  PlacementKey,
  WallSpan,
} from './kitchenLayoutCommands';

export { roundHardwarePurchaseQuantity } from './engine/labels';

export {
  PLAN_EDIT_SESSION_TTL_MS,
  isPlanEditSessionExpired,
  planEditSessionHeldByOther,
  acquirePlanEditSession,
  renewPlanEditSession,
  releasePlanEditSession,
} from './planEditSession';
export type { PlanEditActor } from './planEditSession';

export {
  parseDxfToKitchenWalls,
  createPlanUnderlay,
  scalePlanUnderlay,
  DEFAULT_UNDERLAY_WIDTH_MM,
  DEFAULT_UNDERLAY_HEIGHT_MM,
} from './planImport';
export type { DxfImportResult, ParseDxfOptions } from './planImport';

export {
  ZOCLO_BOARD_ROLE,
  ZOCLO_STRIP_ROLE,
  PATAS_ROLE,
  ZOCLO_BOARD_FALLBACK_ROLE,
  isModuleBaseMode,
  resolveModuleBaseMode,
  resolveModuleBaseClearanceMm,
  resolveBoardOptionChoiceId,
  plinthStripMeters,
  filterComponentInstancesForBaseMode,
  applyBaseModeToHardwareLines,
  isZocloBoardRole,
  isZocloStripRole,
  isPatasRole,
  defaultBaseModeForFurnitureType,
  resolveBaseModeWithContext,
  resolveBaseClearanceWithContext,
  synthesizeBaseBoardPart,
  synthesizeBaseHardwareLine,
  applyBaseTreatment,
  baseContextForItem,
  plinthSidesForPlacement,
  plinthReturnDepthMm,
  PLINTH_SIDE_GAP_MM,
  SYNTHETIC_ZOCLO_PART_ID_SUFFIX,
  SYNTHETIC_ZOCLO_PART_CODE,
  SYNTHETIC_ZOCLO_SIDE_CODE,
  computeWallRunPlinthMap,
  type BaseResolutionContext,
  type PlinthSides,
  type PlinthRunInfo,
} from './plinth';

export {
  distinctOptionRoles,
  hasAmbiguousOptionRoles,
  materialBindingRole,
  legacyFrontAliasTargets,
} from './materialRole';

export { estimateBoardSheets, hasSheetCount, missingSheetFormatMessage } from './boardSheetEstimate';
export type { BoardSheetEstimate, KnownBoardSheetEstimate } from './boardSheetEstimate';

export {
  buildProductionElevations,
  hasProductionElevations,
  groupProductionElevationsBySpace,
  type ProductionElevationUnit,
  type ProductionWallElevation,
  type ProductionUnplacedUnit,
  type ProductionIslandUnit,
  type ProductionElevationSpaceGroup,
  type ProductionElevationsResult,
} from './productionElevations';

export {
  ITEM_FLOOR_STATUSES,
  ITEM_FLOOR_STATUS_LABELS_ES,
  isItemFloorStatus,
  normalizeItemFloorStatus,
  nextItemFloorStatus,
  setProjectItemFloorStatus,
  countFloorStatuses,
  allModulesPackaged,
  allModulesLoaded,
  calculateLoadingProgress,
  projectFloorLines,
  type FloorLine,
  type LoadingProgressResult,
  type LoadingProgress,
} from './productionFloor';

export {
  PRODUCTION_SECTORS,
  PIPELINE_SECTORS,
  PRODUCTION_SECTOR_LABELS_ES,
  isProductionSector,
  sectorForFloorStatus,
  floorStatusForSector,
  itemsWaitingForSector,
  buildProjectFloorSummary,
  type ProductionSector,
  type PipelineSector,
  type FloorStageProgress,
  type ProjectFloorSummary,
} from './productionSectors';

export {
  advanceFloorStatus,
  appendFloorEvent,
  floorTimelineForItem,
  latestFloorEvent,
  type AdvanceFloorStatusInput,
  type AdvanceFloorStatusResult,
} from './productionFloorEvents';

export {
  generateModuleLabels,
  type GenerateModuleLabelsOptions,
} from './moduleLabels';

export {
  computeProductionTotals,
  summarizeProductionTotals,
  type ProductionTotals,
  type ProductionMaterialTotal,
  type ProductionEdgeTotal,
} from './productionTotals';

export {
  PICKING_MATERIALS,
  PICKING_STATUS_LABELS_ES,
  pickingKey,
  activeDespachosFor,
  computeWarehouseDashboardStats,
  type PickingMaterial,
  type PickingStatus,
  type ProjectPickingState,
  type WarehouseProjectMetrics,
  type WarehouseStockAlert,
  type WarehouseDashboardStats,
  type WarehouseProjectInput,
} from './purchasing';
export {
  awaitsMaterialRequirements,
  canonicalDispatchOf,
  type CanonicalDispatch,
  type CanonicalDispatchList,
  type CanonicalDispatchStage,
} from './canonicalDispatch';

export {
  STOCK_KIND_LABELS_ES,
  STOCK_MATERIAL_KINDS,
  STOCK_MOVEMENT_LABELS_ES,
  STOCK_MOVEMENT_TYPES,
  STOCK_STATUS_LABELS_ES,
  applyStockMovement,
  stockMovementDelta,
  stockStatus,
  stockUnitLabel,
  stockUnitPlural,
  stockValue,
  type MaterialStock,
  type StockMaterialKind,
  type StockMovement,
  type StockMovementType,
  type StockStatus,
} from './stock';

export {
  PO_STATUSES,
  PO_STATUS_LABELS_ES,
  isValidPoStatus,
  poCanCancel,
  poCanEmit,
  poCanReceive,
  poFullyReceived,
  poRemaining,
  poLineCost,
  poTotalCost,
  type PurchaseOrder,
  type PurchaseOrderItem,
  type PurchaseOrderStatus,
  type Supplier,
} from './purchasingOrders';

export {
  computeProductionDesignFingerprint,
  ensureProductionRevision,
  recordProductionExport,
  getProductionStaleInfo,
  type ProductionStaleInfo,
} from './productionRevision';

export {
  engineeringStatus,
  engineeringEntryStatus,
  canSendToProduction,
  createEngineeringLog,
  recordGeneration,
  recordSentToProduction,
  computeEngineeringDashboardStats,
  ENGINEERING_STATUS_LABELS_ES,
  ENGINEERING_ENTRY_STATUS_LABELS_ES,
  type EngineeringLog,
  type EngineeringStatus,
  type EngineeringEntryStatus,
  type ReleaseEngineeringState,
  type EngineeringDashboardProjectMetrics,
  type EngineerWorkloadSummary,
  type EngineeringDashboardStats,
} from './engineering';

export {
  DATA_TRUTH_ORIGIN_LABELS_ES,
  type DataTruthOrigin,
  type DataTruthMetric,
} from './dataTruth';

export {
  labelLineage,
  labelNameWithCode,
  labelSetOrigin,
  releaseLabelItemId,
  releaseLabelRefusal,
  releaseModuleLabels,
  releasePieceLabels,
  type ReleaseLabelPieceView,
  type ReleaseLabelsContentView,
  type ReleaseLabelsScope,
  type ReleaseLabelUnitView,
} from './releaseLabels';

export {
  releaseCutRowsFromDemand,
  releaseBaseFromDemand,
  planMatchesReleaseBase,
  type ReleaseCuttingDemandBase,
  type ReleaseCuttingDemandView,
  type ReleaseCuttingDemandUnitView,
  type ReleaseCuttingDemandPieceView,
} from './engineeringCuttingDemand';

export {
  manufacturingCncScope,
  manufacturingLabelProjectionFromDemand,
  type ManufacturingLabelProjection,
  type ManufacturingMachiningAuthority,
  type ManufacturingPieceLabel,
} from './manufacturingLabelProjection';

export {
  projectProcessStage,
  filterProjectsByProcessStage,
  canReleaseMaterials,
  isProductionReady,
  sentToProduction,
  PROCESS_STAGE_LABELS_ES,
  type ProjectProcessStage,
  type MaterialsRelease,
} from './processStage';

export {
  RELEASE_WORK_REASON_MAX_LENGTH,
  RELEASE_WORK_STATUS_LABELS_ES,
  stoppedAuthorityWorkOf,
  stoppedReleaseWorkOf,
  type ReleaseWorkAction,
  type ReleaseWorkDecisionSummary,
  type ReleaseWorkState,
  type ReleaseWorkStatus,
  type StoppedReleaseWork,
} from './releaseWork';

export {
  releaseAuthorityOf,
  projectAllowsProductionAccess,
  projectIsCancelled,
  projectIsInPlant,
  releaseAuthorityLabel,
  releaseWorkContinuityOf,
  labelAuthorityOf,
  manufacturesProject,
  type LabelAuthority,
  type ProductionReleaseAuthority,
  type ProductionReleaseAuthoritySource,
  type ReleaseWorkContinuity,
  type ReleaseWorkContinuityInput,
} from './releaseAuthority';

export {
  fabricationFlowOf,
  hasMaterializedPhysicalWork,
  FABRICATION_ENGINEERING_STATE_LABELS_ES,
  FABRICATION_UNCONFIRMED_LABEL_ES,
  FABRICATION_LOADING_LABEL_ES,
  type FabricationEngineeringEvidence,
  type FabricationFlow,
  type FabricationFlowResult,
  type FabricationFlowStep,
  type FabricationFlowStepId,
  type FabricationNextAction,
  type FabricationStepStatus,
} from './fabricationFlow';

export {
  buildReleaseBomContext,
  releaseBomItemsToProjectItems,
  requirementLinesFromContext,
  type BomProjectContext,
  type ReleaseBomItem,
  type ReleaseRequirementLine,
} from './releaseBomContext';
export {
  releaseHardwareList,
  releaseItemHardware,
  type ReleaseHardwareLine,
  type ReleaseHardwareUnitView,
  type ReleaseHardwareView,
} from './releaseHardware';

export {
  buildCncPilotDocument,
  cncPilotDocumentToJson,
  type CncPilotDocument,
  type CncPilotPiece,
  type CncPilotOutline,
} from './cncPilot';

export {
  buildAssemblySheets,
  type AssemblySheet,
  type AssemblySheetHardwareLine,
} from './assemblySheets';

export {
  PRODUCTION_SCOPE_ALL,
  listProductionSpaceOptions,
  itemIdsForProductionSpace,
  unplacedItemIdsForProduction,
  projectScopedToProductionSpace,
  type ProductionSpaceOption,
} from './productionScope';

export {
  projectWithRoleChoice,
  compareRoleScenario,
  applyRoleChoiceToProject,
} from './scenarioCompare';
export type {
  ScenarioCompareResult,
  ScenarioCompareError,
} from './scenarioCompare';

export { DEFAULT_INSTALLATION_CHECKLIST } from './types';

export {
  DEFAULT_STRUCTURE_REVISION,
  bumpStructureRevision,
  captureProjectItemStructurePins,
  reifyResolvedStructure,
  resolveStructureForPin,
  resolveStructureRevision,
  snapshotStructureRevision,
  structureRevision,
} from './structures/versioning';
export type { ResolvedStructureRevision } from './structures/versioning';

export {
  PIECE_LABEL_QR_SCHEME,
  parsePieceLabelScan,
  pieceLabelQrPayload,
  pieceLabelQrPayloadUrl,
  pieceLabelQrFields,
  moduleLabelQrFields,
  moduleLabelQrPayload,
  moduleLabelQrPayloadUrl,
  unwrapPieceLabelQrUrl,
} from './pieceLabelQr';
export type {
  ParsedPieceLabelScan,
  PieceLabelQrFields,
  ModuleLabelQrFields,
} from './pieceLabelQr';

export {
  parseNestingImportCsv,
  nestingImportFromRows,
} from './nestingImport';
export type {
  NestingImportRow,
  NestingImportResult,
} from './nestingImport';

// --- Command pattern + undo/redo (PRD §4.3, F061) ---
export { CommandManager, type Command } from './commandManager';
export {
  addProjectItemCommand,
  removeProjectItemWithSnapshotCommand,
  changeOptionChoiceWithSnapshotCommand,
  updateProjectItemCommand,
  changeQuantityCommand,
  reorderProjectItemsCommand,
} from './projectCommands';

// --- Workshop rules (Fase 5 slice 5.1) ---
export {
  suggestHingeCount,
  suggestSlideLength,
  suggestShelfCount,
  suggestHandleCount,
  suggestLegCount,
  suggestHardwareForModule,
  type WorkshopSuggestion,
} from './workshopRules';

// --- Opening Profile entity (#1130) ---
export type {
  OpeningProfile,
  OpeningProfileGripType,
  OpeningProfileCrossSection,
  OpeningProfilePlacement,
  OpeningProfileDatasheetStatus,
  OpeningBodyModifier,
  OpeningBOMMember,
  GolaProfileMaterial,
  GolaProfilePosition,
  GolaProfilePositionUsage,
} from './types';

// --- Opening / Front contract v1 (#1129) ---
export { OPENING_FRONT_CONTRACT } from './openingFront';
export type {
  OpeningLayoutDirection,
  OpeningZoneAccess,
  OpeningZone,
  OpeningLayout,
  OpeningGripBoundaryKind,
  OpeningGrip,
  OpeningPositioning,
  OpeningIntent,
  OpeningProfileData,
  OpeningResolvedZone,
  OpeningResolvedBoundary,
  OpeningResolution,
  OpeningResolutionErrorCode,
  OpeningResolutionResult,
} from './openingFront';
export { resolveOpeningFront } from './openingFront';

// --- Opening front layout resolver (#1131) ---
export type {
  OpeningGripSide,
  OpeningResolvedFrontGrip,
  OpeningResolvedFrontRules,
  OpeningResolvedFront,
  OpeningFrontLayout,
  OpeningFrontLayoutResult,
} from './openingFrontLayout';
export { resolveOpeningFrontLayout } from './openingFrontLayout';

// --- Opening front contract v2: A3 edge stack (#1529) ---
export type {
  OpeningEdgeStackRow,
  OpeningEdgeBetweenGrip,
  OpeningEdgeStackInput,
  OpeningEdgeStackResolvedRow,
  OpeningEdgeStackResolution,
  OpeningEdgeStackResult,
} from './openingEdgeStack';
export { OPENING_FRONT_CONTRACT_V2, resolveOpeningEdgeStack } from './openingEdgeStack';

// --- Opening body modifiers resolver (#1132) ---
export type {
  OpeningModifierEffect,
  OpeningNotchAt,
  OpeningContractBodyModifier,
  OpeningProfileBodyData,
  ResolvedOpeningBodyModifier,
  OpeningBodyModifierErrorCode,
  OpeningBodyModifierResolutionResult,
} from './openingBodyModifiers';
export {
  resolveOpeningBodyModifiers,
  OPENING_BODY_MODIFIERS_CONTRACT,
} from './openingBodyModifiers';

// --- Opening BOM resolver (#1133) ---
export type {
  OpeningBOMErrorCode,
  OpeningBOMMemberKey,
  OpeningBOMUnit,
  OpeningEndCondition,
  OpeningContractBOMMember,
  OpeningProfileBOMData,
  OpeningBOMEndConditions,
  OpeningResolvedBOMLine,
  OpeningBOMResolutionResult,
} from './openingBom';
export { resolveOpeningBOM, OPENING_BOM_INVALID } from './openingBom';

// --- Gola runs across furniture (#1584, ADR-0009 Amendment 2) ---
export type { GripRun, GripRunBOM, GripRunBOMProfile, GripRunBOMResult, GripRunBreak, GripRunCandidate } from './gripRuns';
export {
  detectGripRuns,
  resolveGripRunBOM,
  gripRunId,
  gripRunLineId,
  GRIP_RUN_GAP_MIN_MM,
  GRIP_RUN_GAP_MAX_MM,
  GRIP_RUN_FRONT_TOLERANCE_MM,
  GRIP_RUN_TOP_TOLERANCE_MM,
  GRIP_RUN_ROTATION_TOLERANCE_DEG,
  GRIP_RUN_ISSUE_BAR_LENGTH_MISSING,
} from './gripRuns';

// --- Opening capabilities (#1134; projected from the grip styles since #1531) ---
export type {
  OpeningGripSystem,
  FurnitureTypeKey,
  OpeningPlacementKey,
  OpeningGolaSectionKey,
  OpeningGripCapability,
  OpeningFurnitureTypeGrip,
  OpeningFurnitureTypeCapabilities,
  OpeningCapabilities,
} from './openingCapabilities';

// --- Opening overhang rule (#1138, caso C; from the grip styles since #1531) ---
export type { OpeningOverhangRule } from './openingOverhangRule';

// --- Opening configuration validator (#1135) ---
export type {
  OpeningConfigurationSelection,
  OpeningProfileSelectionData,
  OpeningConfigurationValidation,
} from './openingConfigurationValidation';
export {
  validateOpeningConfiguration,
  openingSelectionReasonMessage,
  OPENING_REASON,
} from './openingConfigurationValidation';

// --- Joinery system ladder (#1052 slice 2 / #1219) ---
export {
  effectiveJoinerySystem,
  connectionFaceViolatesCapacity,
} from './joinerySystem';

// --- Hinge demand by door height band (#1078, per-hinge table #1579) ---
export {
  HINGE_DEMAND_ROLE,
  HINGE_DEMAND_DESCRIPTION,
  HINGE_DEMAND_LINE_PREFIX,
  DEFAULT_HINGE_DEMAND_POLICY,
  hingesForDoor,
  resolveHingeCount,
  hingeDemandNotice,
  hingeDemandRole,
  HINGE_TABLE_MIN_HINGES,
  HINGE_TABLE_MAX_HINGES,
  validateHingeDemandTable,
  resolvedHardwareNotices,
  type HingeCount,
  type HingeDemandBand,
  type HingeDemandPolicy,
} from './hingeDemand';

// --- Tiered pricing / volume discounts (#202) ---
export type { DiscountTier } from './types';
export {
  resolveDiscountTier,
  applyTieredDiscount,
  totalItemQuantity,
} from './tieredPricing';
export type { ResolvedDiscount } from './tieredPricing';

// --- Project versioning / history (#200) ---
export {
  currentVersion,
  snapshotProjectVersion,
  restoreProjectVersion,
  snapshotOnStatusChange,
  diffVersions,
} from './projectVersioning';

// --- ZPL Thermal Labels (F071) ---
export { pieceLabelEdgeSides } from './pieceLabelEdges';
export {
  pieceToZpl,
  pieceBatchToZpl,
  moduleToZpl,
  moduleBatchToZpl,
  sanitizeZplText,
  dotsPerMm,
  ZPL_SIZE_PRESETS,
  type ZplSizePreset,
  type ZplDpi,
  type ZplExportOptions,
  type ZplSizeDimensions,
} from './zplLabels';

// --- Configurable CSV Cut List (F073) ---
export {
  cutListConfigurableCsvExport,
  type CsvDelimiter,
  type CsvOptimizerPreset,
  type CutListCsvExportOptions,
} from './cutListConfigurableCsv';

// --- Part Drilling Data (F074) ---
export {
  DEFAULT_BOARD_THICKNESS_MM,
  generatePartDrillingData,
  inferHolesForPiece,
  type HoleFace,
  type HoleType,
  type HoleDefinition,
  type PartDrillingPattern,
  type ProjectDrillingData,
} from './partDrilling';

// --- Member-host drilling (#1429 slice B): preview mirror of the Go
// derivation. The closed host vocabulary (AGREGADO_MEMBER_HOST_PLACEMENTS)
// rides the agregadoAssembly export above. ---
export {
  projectMemberHostDrilling,
  memberHostHoleIsEquivalent,
  type MemberHostDrillingIssue,
  type MemberHostDrillingIssueCode,
} from './memberHostDrilling';

// --- Neutral machine-output contract (#351 foundation) ---
export {
  AdapterSerializationBlocked,
  type AdapterBlockReason,
  type AdapterReadiness,
  type ArtifactCompatibilityEvidence,
  type ArtifactKind,
  type ArtifactManifest,
  type CompatibilityEvidenceClaim,
  type FieldProvenance,
  type FormatDimensionStatus,
  type MachineArtifact,
  type MachineOutputSupportStatus,
  type MachiningOperationDescriptor,
  type ManufacturingJobProvenance,
  type OutputCompatibilityProfile,
  type OutputCompatibilityProfileRef,
  type OutputFormatFamily,
  type ExportPresentation,
  type PostprocessorAdapter,
  type PartRoutingPattern,
  type ProjectRoutingData,
  type ResolvedCuttingJob,
  type ResolvedMachiningJob,
  type RoutingCutDefinition,
} from './machineOutput';

// --- Symbolic six-face machining geometry (#879 B2a) ---
export {
  invertRigidFrame,
  isProperRigidFrame,
  pieceToSetupFrame,
  setupEnvelopeMm,
  transformDirection,
  transformPoint,
  validPieceDimensions,
  type MachiningFace,
  type PieceDimensions3,
  type Point3,
  type RigidFrame,
} from './neutralMachiningGeometry';

// --- Synthetic, non-fabricable bore geometry (#879 B2b-a) ---
export {
  evaluateNeutralBoreGeometry,
  type NeutralBoreGeometryInput,
  type NeutralBoreGeometryReason,
  type NeutralBoreGeometryResult,
} from './neutralBoreGeometry';

// --- Synthetic, non-fabricable per-operation setup coverage (#879 B2b-b) ---
export {
  planNeutralMachining,
  type NeutralMachiningInput,
  type SyntheticDrillOperation,
  type SyntheticMachiningSetup,
  type NeutralMachiningBlocker,
  type NeutralOperationCoverage,
  type NeutralMachiningCandidate,
} from './neutralMachiningPlan';

// --- Machine output selection (#591 / WEB-MFG-2) ---
export {
  machineOutputBlockerMessageEs,
  type MachineOutputBlocker,
  type MachineOutputBlockerCode,
  type MachineOutputSelection,
  type MachineOutputSelectionRecord,
  type ManufacturingOperation,
  type ResolvedManufacturingOutputTarget,
} from './machineOutputSelection';

// --- Part Drilling Resolution Engine (F128) ---
export {
  resolvePartDrilling,
  assertDrillingValid,
  validateDrillingHoles,
  deduplicateHoles,
  getFaceDimensions,
  OPPOSITE_FACE,
  type DrillingIssue,
  type DrillingIssueCode,
  type ResolvedPartDrilling,
  type ResolvePartDrillingParams,
  type HardwareCatalogLookup,
  type PieceDescriptor,
} from './partDrillingResolver';

// --- Project Drilling Assembler (F130) ---
export {
  resolveProjectDrilling,
  type ResolveProjectDrillingParams,
  type ProjectDrillingResult,
} from './projectDrilling';

// --- Joint Drilling Rules (F129) ---
export {
  DEFAULT_JOINT_DRILLING_RULES,
  deriveJointHardwarePlacements,
  hingePositions,
  jointFastenerPositions,
  type DerivedJointPlacement,
  type DeriveJointPlacementsParams,
  type JointPart,
} from './jointDrillingRules';

// --- Hardware Machining Profiles (F127) ---
export {
  MACHINING_OPERATION_KINDS,
  MACHINING_ENTRY_FACES,
  countMachiningOperations,
  normalizeMachiningProfile,
  validateMachiningProfile,
} from './hardwareMachining';

// --- Agregados helpers ---
export {
  mirrorComponentPlacement,
  mirrorComponentInstance,
  resolveAgregadoInstance,
  calculateAgregadoSubspaceUnits,
  expandHingeCountRulePositions,
  hasHingeCountRuleDoor,
  resolveEffectiveAgregadoId,
  type HingeCountRuleContext,
  type SubspaceUnit,
} from './agregados';

// --- Fixtures & Demo Seeds (F076) ---
export {
  createCocinaLopezDemoProject,
  seedCatalogExpandedLatAm,
  seedAmbientMaterials,
} from './__fixtures__/cocinaLopezDemo';
export {
  createPlantillaDemoProject,
  plantillaCatalogWithModules,
  seedCocinaEstandarTemplate,
} from './__fixtures__/plantillaDemo';
export {
  buildPerfReferenceProject,
  perfReferenceCatalog,
  PERF_REFERENCE_PROJECT_ID,
} from './__fixtures__/perfReferenceScene';

// --- CRM Showcase & Portfolio (CRM Phase 4) ---
export {
  filterShowcasePhotos,
  groupShowcasePhotosByProject,
  type ShowcasePhotoItem,
  type ShowcaseFilter,
  type ProjectShowcaseGroup,
} from './crm/showcase';

// --- 2D Guillotine Cut Plan & Optimization Engine (F115) ---
export * from './optimizer';

// --- Project Lifecycle, Events, Commercial Status, Design Revisions & Production Release (OC-010..OC-022) ---
export {
  COMMERCIAL_STATUS_LABELS_ES,
  COMMERCIAL_STATUS_TRANSITIONS,
  canTransitionCommercialStatus,
  PROJECT_STAGE_LABELS_ES,
  PROJECT_EVENT_TYPE_LABELS_ES,
  APPROVAL_STATUS_LABELS_ES,
  APPROVAL_TYPE_LABELS_ES,
  RELEASE_CHECK_LABELS_ES,
  generateEventId,
  createProjectEvent,
  appendProjectEvent,
  findLatestEvent,
  filterEventsByType,
  isEventRecorded,
  deriveCommercialStatus,
  setProjectCommercialStatus,
  mapLegacyStatusToCommercial,
  mapCommercialToLegacyStatus,
  deriveProjectStage,
  recordDepositReceived,
  getLatestDeposit,
  getVoidedDepositEventIds,
  validateDepositPayload,
  DEPOSIT_PAYMENT_METHODS,
  DEPOSIT_MAX_AMOUNT,
  DEPOSIT_MAX_REFERENCE_LENGTH,
  DEPOSIT_MAX_NOTE_LENGTH,
  inferBackfillEvents,
  calcLifecycleKpis,
  calcBomFingerprint,
  createDesignRevision,
  getLatestDesignRevision,
  getProjectDesignRevisions,
  createApproval,
  getProjectApprovals,
  isCustomerApproved,
  isTechnicalApproved,
  evaluateProductionReleaseGates,
  canReleaseToProduction,
  createProductionRelease,
  getLatestProductionRelease,
  revokeProductionRelease,
  getProjectStalenessReport,
  isProjectStaleForProduction,
  getProjectChangeOrders,
  getActiveChangeOrder,
  createChangeOrder,
  submitChangeOrder,
  approveChangeOrder,
  rejectChangeOrder,
  cancelChangeOrder,
  CHANGE_ORDER_STATUS_LABELS_ES,
  STALENESS_REASON_LABELS_ES,
  PROJECT_EVENT_TYPES,
  isProjectEventType,
  type ProductionReleaseOptions,
  type ProjectEventSource,
  type CommercialEventType,
  type SurveyDesignApprovalEventType,
  type EngineeringReleaseEventType,
  type MaterialsEventType,
  type ProductionLogisticsEventType,
  type InstallationCloseEventType,
  type ProjectEventType,
  type ProjectEvent,
  type DepositReceivedPayload,
  type DepositCommandInput,
  type DepositValidationResult,
  type DepositPaymentMethod,
  type CommercialStatus,
  type ProjectStage,
  type LifecycleKpiResult,
  type DesignRevision,
  type ApprovalStatus,
  type ApprovalType,
  type Approval,
  type ProductionReleaseCheckCode,
  type ProductionReleaseCheck,
  type ProductionRelease,
  type StalenessReason,
  type ProductionStalenessReport,
  type ChangeOrderStatus,
  type ChangeOrderImpact,
  type ChangeOrder,
} from './projectLifecycle';

export {
  PART_OPERATION_TYPES,
  isPartOperationType,
  PART_OPERATION_STATUSES,
  isPartOperationStatus,
  MODULE_UNIT_STATUSES,
  isModuleUnitStatus,
  MODULE_UNIT_STATUS_TRANSITIONS,
  canTransitionModuleUnitStatus,
  nextModuleUnitStatus,
  resolvePartRequiredOperations,
  derivePartInstancesForProject,
  deriveModuleUnitsForProject,
  advancePartOperation,
  checkAssemblyReadiness,
  aggregateAssemblyReadiness,
  recordSupervisorAssemblyOverride,
  partsWaitingForSector,
  unitsWaitingForSector,
  advanceModuleUnitStatus,
  triggerPartRework,
  deriveLegacyItemFloorStatus,
  physicalStationQueue,
  describeMissingPieces,
  type PhysicalStationSector,
  type PhysicalStationRow,
  type MissingPieceInfo,
  type PartOperationType,
  type PartOperationStatus,
  type ModuleUnitStatus,
  type PartOperation,
  type PartInstanceStatus,
  type PartInstance,
  type ModuleUnitExecution,
  type SupervisorAssemblyOverride,
  type AssemblyReadiness,
  type DerivePartInstancesOptions,
} from './partExecution';

export {
  deriveProjectPartExecutions,
  CANONICAL_PART_ROUTING_BLOCKER,
  type ProjectPartExecutions,
  type DeriveProjectPartExecutionsResult,
  type DeriveProjectPartExecutionsError,
} from './partExecutionDerivation';

export {
  INSTALLATION_JOB_STATUSES,
  INSTALLATION_VISIT_STATUSES,
  INSTALLATION_VISIT_RESULTS,
  FIELD_ISSUE_STATUSES,
  FIELD_ISSUE_STATUS_TRANSITIONS,
  PUNCH_ITEM_STATUSES,
  PUNCH_SEVERITIES,
  INSTALLATION_JOB_STATUS_LABELS_ES,
  INSTALLATION_VISIT_STATUS_LABELS_ES,
  INSTALLATION_VISIT_RESULT_LABELS_ES,
  FIELD_ISSUE_STATUS_LABELS_ES,
  PUNCH_ITEM_STATUS_LABELS_ES,
  PUNCH_SEVERITY_LABELS_ES,
  CLOSEOUT_CHECK_LABELS_ES,
  canTransitionFieldIssueStatus,
  openInstallationVisits,
  openFieldIssues,
  openPunchItems,
  blockingPunchItems,
  isInstallationCloseoutSigned,
  isInstallationClosed,
  deriveInstallationJobStatus,
  installationUnitsSummary,
  evaluateCloseoutGates,
  evaluateCloseoutReadiness,
  validateCloseoutEventAppend,
  scheduleInstallationVisit,
  startInstallationVisit,
  completeInstallationVisit,
  cancelInstallationVisit,
  reportFieldIssue,
  transitionFieldIssue,
  openPunchItem,
  closePunchItem,
  completeInstallation,
  recordClientSignOff,
  closeProjectCloseout,
  type InstallationJobStatus,
  type InstallationVisitStatus,
  type InstallationVisitResult,
  type FieldIssueStatus,
  type PunchItemStatus,
  type PunchSeverity,
  type InstallationVisit,
  type FieldIssue,
  type PunchItem,
  type ClientCloseout,
  type InstallationJob,
  type InstallationUnitsSummary,
  type CloseoutCheckCode,
  type CloseoutCheck,
  type CloseoutReadiness,
  type ScheduleVisitParams,
  type ReportFieldIssueParams,
  type OpenPunchItemParams,
} from './installation';

export {
  MATERIAL_RESERVATION_STATUSES,
  MATERIAL_RESERVATION_STATUS_LABELS_ES,
  MATERIALS_RELEASE_CHECK_LABELS_ES,
  buildMaterialRequirements,
  materializeRequirements,
  computeWarehouseAvailability,
  computeProjectMaterialCoverage,
  planShortagePurchaseLines,
  withDispatchedKinds,
  reserveProjectMaterials,
  consumePlannedMaterials,
  evaluateMaterialsReleaseReadiness,
  releaseProjectMaterials,
  isMaterialReservationStatus,
  activeReservations,
  type MaterialReservationStatus,
  type MaterialsReleaseCheckCode,
  type MaterialRequirementLine,
  type MaterialRequirementsSnapshot,
  type MaterialReservation,
  type MaterialsReleaseEvidence,
  type MaterialPlanning,
  type BuildRequirementsInput,
  type MaterialAvailability,
  type WarehouseAvailabilityInput,
  type ProjectMaterialLineCoverage,
  type ProjectCoverageInput,
  type ShortagePurchaseLine,
  type ReserveResult,
  type MaterialsReleaseCheck,
  type MaterialsReleaseReadiness,
} from './materialPlanning';

export {
  QUALITY_ISSUE_CATEGORIES,
  QUALITY_ISSUE_CATEGORY_LABELS_ES,
  QUALITY_ISSUE_STATUSES,
  QUALITY_ISSUE_STATUS_LABELS_ES,
  QUALITY_ISSUE_STATUS_TRANSITIONS,
  REWORK_ACTION_TYPES,
  REWORK_ACTION_LABELS_ES,
  QC_CHECK_CODES,
  QC_CHECK_LABELS_ES,
  QC_GATE_CHECK_LABELS_ES,
  openQualityIssues,
  openIssuesForUnit,
  unitQcRecord,
  reworkCostSummary,
  evaluateUnitQcGate,
  isQualityIssueCategory,
  isReworkActionType,
  canTransitionQualityIssueStatus,
  reportQualityIssue,
  transitionQualityIssue,
  recordReworkAction,
  recordUnitQc,
  overrideUnitQc,
  type QualityIssueCategory,
  type QualityIssueStatus,
  type ReworkActionType,
  type QcCheckCode,
  type QualityStation,
  type QualityIssue,
  type ReworkAction,
  type UnitQcChecklistItem,
  type UnitQcRecord,
  type QualityJob,
  type QcGateCheckCode,
  type QcGateCheck,
  type UnitQcGateResult,
  type ReportQualityIssueParams,
  type RecordReworkActionParams,
  type RecordUnitQcParams,
} from './quality';

export {
  TIME_ENTRY_CATEGORIES,
  TIME_ENTRY_CATEGORY_LABELS_ES,
  OTHER_COST_KINDS,
  OTHER_COST_KIND_LABELS_ES,
  MATERIAL_VALUATION_BASES,
  isTimeEntryCategory,
  isOtherCostKind,
  activeTimeEntries,
  activeOtherCosts,
  valueMaterialConsumptions,
  computeJobCostSummary,
  timeEntryCost,
  captureCostBaseline,
  setLaborRate,
  recordTimeEntry,
  voidTimeEntry,
  recordOtherCost,
  voidOtherCost,
  validateJobCostingShape,
  type TimeEntryCategory,
  type OtherCostKind,
  type MaterialValuationBasis,
  type CostTruth,
  type CostBaseline,
  type TimeEntry,
  type OtherActualCost,
  type JobCosting,
  type MaterialConsumptionInput,
  type ValuedMaterialLine,
  type MaterialCostValuation,
  type ReworkCostInput,
  type JobCostSummaryInput,
  type JobCostSummary,
  type CaptureCostBaselineParams,
  type SetLaborRateParams,
  type RecordTimeEntryParams,
  type RecordOtherCostParams,
  type VoidEntryParams,
} from './jobCosting';











export {
  MEASURE_INTENTS,
  MEASURE_INTENT_LABELS_ES,
  SURVEY_ELEMENT_KINDS,
  SURVEY_ELEMENT_KIND_LABELS_ES,
  SURVEY_UTILITY_KINDS,
  SURVEY_UTILITY_KIND_LABELS_ES,
  SURVEY_UTILITY_WALL_SOURCES,
  isMeasureIntent,
  isSurveyElementKind,
  isSurveyUtilityKind,
  isSurveyUtilityWallSource,
  surveyUtilityPlacementIssue,
  SURVEY_WALL_LENGTH_SOURCES,
  isSurveyWallLengthSource,
  surveyWallLengthsIssue,
  surveyFabricationBlockers,
  isSurveyApprovedForFabrication,
  createSiteSurvey,
  upsertSurveySpace,
  captureSpaceMeasures,
  removeSurveySpace,
  verifySiteSurvey,
  approveSpaceMeasures,
  freezeMeasuresForFabrication,
  validateSiteSurveyShape,
  type MeasureIntent,
  type SurveyElementKind,
  type SurveyElement,
  type SurveyUtilityKind,
  type SurveyUtilityWallSource,
  type SurveyUtilityPlacement,
  type SurveyWallLengthSource,
  type SurveyWallLength,
  type SpaceMeasures,
  type SurveySpace,
  type SiteSurvey,
  type SurveyGateBlocker,
  type CreateSiteSurveyParams,
  type UpsertSurveySpaceInput,
  type SurveyElementInput,
  type CaptureSpaceMeasuresParams,
  type VerifySiteSurveyParams,
  type ApproveSpaceMeasuresParams,
  type FreezeMeasuresParams,
} from './siteSurvey';

export {
  OPS_EXCEPTION_KINDS,
  deriveOpsExceptions,
  type OpsException,
  type OpsExceptionKind,
  type OpsExceptionSeverity,
  type OpsExceptionsOptions,
} from './opsExceptions';

export {
  SKETCHUP_AUTHORING_SCHEMA_ID,
  SKETCHUP_AUTHORING_SCHEMA_NAME,
  SKETCHUP_AUTHORING_SCHEMA_VERSION,
  fingerprintEnvelope,
  roundToPrecisionMm,
  type AuthoringEnvelopeV1,
  type AuthoringRoundTripResponseV1,
  type AuthoringSource,
  type AppliedSchemaMigration,
  type ContractIssue,
  type CoordinateSystem,
  type DesignAssembly,
  type DesignComponent,
  type EntityTombstone,
  type HardwarePlacementIntent,
  type MutationReceipt,
  type ParameterValue,
  type PartRelationshipIntent,
  type ReadonlyAuthoringSnapshot,
  type RelationshipAnchor,
  type SchemaIdentityV1,
  type StableEntityId,
  type Transform3D,
  type TransformFrame,
  type UnitSystem,
} from './sketchupAuthoringSchema';
export {
  validateAuthoringEnvelope,
  hasErrors,
  type AuthoringCatalogIndex,
} from './sketchupAuthoringValidation';
export {
  EMPTY_AUTHORING_STATE,
  applyAuthoringEnvelope,
  envelopeFromSnapshot,
  type AuthoringExchangeState,
  type IdempotencyRecord,
} from './sketchupAuthoringExchange';
export { applyRegisteredMigrations } from './sketchupAuthoringMigrations';
export {
  isValidDerivedOperationProvenance,
  type DerivedHardwarePlacement,
  type DerivedMachiningOperation,
  type DerivedOperationProvenance,
  type JointProvenance,
  type ManufacturingIdentity,
  type ManualHardwarePlacementProvenance,
  type RelationshipProvenance,
  type ResolvedManufacturingFeedback,
} from './sketchupAuthoringSchema';
export { entityKey, type TombstoneableEntityType } from './sketchupAuthoringExchange';

export {
  DEFAULT_SHELF_SUPPORT_RULE,
  type BoardLocalKind,
  type ManualHardwareRule,
  type ShelfSupportRule,
  type SketchUpComponentGeometry,
  type SketchUpJoineryCatalog,
} from "./sketchupJoineryCatalog";
export {
  deriveRelationshipMachining,
  diffRelationshipMachining,
  isFingerprintStale,
  provenanceKey,
  relationshipBomFingerprint,
  type JoineryContactStatus,
  type JoineryRelationshipStatus,
  type JoineryResolutionStage,
  type JoineryStationPlanStatus,
  type RelationshipMachiningDiff,
  type RelationshipMachiningResult,
  type ResolvedRelationshipOperation,
} from "./sketchupRelationshipMachining";

export {
  DRILLING_CAPABILITY_ID,
  PANEL_GEOMETRY_CAPABILITY_ID,
  runManufacturingPreflight,
  type MachineProfile,
  type ManufacturingPreflightResult,
  type PreflightOverride,
  type PreflightPolicyContext,
  type ReleaseState,
} from "./sketchupPreflight";
export {
  type CapabilityNegotiation,
  type MachineCapability,
  type MachineProfileRef,
} from './sketchupAuthoringSchema';
export {
  AUTHORING_RESOLVE_ISSUE_CODES,
  MANUFACTURING_PREFLIGHT_CONTRACT,
  SKETCHUP_AUTHORING_RESOLVE_CONTRACT,
  SKETCHUP_AUTHORING_RESOLVE_SCHEMA_ID,
  SKETCHUP_AUTHORING_RESOLVE_SCHEMA_NAME,
  SKETCHUP_AUTHORING_RESOLVE_SCHEMA_VERSION,
  authoringResolveFingerprint,
  isAuthoringResolveIssueCode,
  parseAuthoringResolveResponse,
  validateAuthoringResolveRequest,
  type AuthoringComponentOccurrenceV1,
  type AuthoringFurnitureIntentV1,
  type AuthoringHardwarePlacementV1,
  type FingerprintBoard,
  type FingerprintJoineryStatus,
  type FingerprintPlacement,
  type AuthoringOccurrenceTransformV1,
  type AuthoringResolveIssueCode,
  type AuthoringResolveRequestV1,
  type AuthoringResolveResponseV1,
  type NormalizedAuthoringIntentV1,
  type ResolveHoleV1,
  type ResolvedLayoutWireV1,
  type ResolvedMachiningOperationV1,
  type ResolvedMachiningV1,
  type ResolvedPreflightV1,
} from './sketchupAuthoringResolve';

// #875 web authoring-resolve adapter (request builder + fail-closed projection).
export {
  WEB_AUTHORING_RESOLVE_CLIENT,
  WEB_AUTHORING_RESOLVE_CLIENT_VERSION,
  WEB_AUTHORING_RESOLVE_HOST,
  WebAuthoringResolveError,
  buildWebAuthoringResolveRequest,
  projectJoineryFromResolveResponse,
  validateWebAuthoringResolveRequest,
  type WebAuthoringResolveInput,
  type WebJoineryProjection,
} from './webAuthoringResolve';
export {
  FURNITURE_AUTHORING_PREVIEW_PATH,
  FURNITURE_AUTHORING_PREVIEW_MAX_BODY_BYTES,
  FurnitureAuthoringPreviewValidationError,
  buildFurnitureAuthoringPreviewRequest,
  parseFurnitureAuthoringPreviewResponse,
} from './furnitureAuthoringPreview';
export type {
  FurnitureAuthoringPreviewRequest,
  FurnitureAuthoringPreviewResolved,
  FurnitureAuthoringPreviewResponse,
} from './furnitureAuthoringPreview';

// Smart Parametric Furniture Library (#349, #350, ADR-0002)
export * from "./smartFurnitureDomain";
export * from "./furnitureParameters";
export {
  instantiateFurniture,
  validateInteractiveParameters,
  resolveFurnitureLayout,
  type InstantiationOptions,
  type InstantiationResult,
} from "./furnitureCompositionEngine";
export {
  repositionHardwarePlacement,
  type RepositionHardwareOptions,
  type SyncHardwareResult,
} from "./sketchupHardwareSync";

// Agregado Hardware Assembly (#670)
export * from "./agregadoAssembly";
export * from "./recipeChangeDiff";

// Hardware kit wizard plan (#1416)
export * from "./hardwareKit";
export * from "./agregadoKitModels";

// Hardware design parts (#1417)
export * from "./hardwareDesignParts";

// GLB representation contract (#669)
export * from "./glbRepresentation";

// Factory Construction Policy (#875)
export * from "./factoryConstructionPolicy";
export * from "./hingeAvoidZones";
export * from "./hardwareProfile";
export * from "./drawerFamily";
export * from "./drawerFamilyEdit";

// Committed delivery date (#1648)
export * from "./projectDelivery";
export * from "./quoteValidity";
export * from "./planScene";
