/**
 * Storage port/adapters — versioned JSON workspace (local-first).
 */

export const PACKAGE_NAME = '@granete/storage' as const;

export type { PickingCommandResult, PickingDispatchCommand, SavedProject, WorkspaceRepository } from './workspaceRepository';
export type { JobCostingView, SiteSurveyView } from './workspaceRepository';
export { ProjectInlineUpdateHttpError } from './workspaceRepository';
export { APIWorkspaceRepository } from './apiWorkspaceRepository';
export type { WorkshopKitTemplateRow } from './apiWorkspaceRepository';
export {
  LocalStorageWorkspaceRepository,
  GUEST_WORKSPACE_STORAGE_KEY,
} from './localStorageWorkspaceRepository';
export { SCHEMA_VERSION, createSeedWorkspace } from './seed';
export {
  planGuestImport,
  guestOwnProjects,
  hasPendingGuestWork,
  markGuestProjectsImported,
  readImportedGuestProjectIds,
  type GuestImportPlan,
  type GuestImportServerState,
} from './guestImport';
export { migrateLegacyStorageKeys } from './legacyStorageKeys';
export { GraneteApiClient, newIdempotencyKey, type AuditExportFormat, type AuditFilters } from './apiClient';
export { GeneratedGraneteApiClient } from './openapi/generated/client';
export { CatalogEntityDeletedError, GraneteApiError, GraneteNetworkError, ModuleVersionUnknownError, ProjectRevisionConflictError, parseApiError } from './apiErrors';
export type * from './openapi/generated/types';
export { parseGenerated, parseGeneratedArray } from './openapi/generated/types';
export {
  PLAN_SCENE_ISSUE_CODES,
  PlanSceneContractError,
  parsePlanScene,
  planSceneIssues,
  type PlanSceneIssueCode,
} from './planSceneContract';
export {
  breakdownFromApi,
  type ServedBreakdown,
  catalogFromApi,
  projectToApi,
  projectFromApi,
  projectEventToApi,
  projectEventFromApi,
  installationJobFromApi,
  installationJobRequest,
} from './apiMappers';
export {
  resolveHardwareAssetFileUrl,
  UnsupportedHardwareAssetUrlError,
} from './hardwareAssetUrl';
export {
  type HardwareAssetService,
  createApiHardwareAssetService,
} from './hardwareAssetService';
export {
  uploadHardwareAssetBinding,
  type UploadHardwareAssetBindingRequest,
} from './hardwareAssetUpload';
export {
  loadReleaseCutPlan,
  saveReleaseCutPlan,
  type ReleaseCutPlanScope,
  type ReleaseCutPlanSaveResult,
} from './releaseCutPlanStore';
