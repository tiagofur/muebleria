import type {
  Catalog,
  Hardware,
  Customer,
  Project,
  ProjectInternalMessage,
  ProjectInternalMessageType,
  ProjectPhoto,
  ProjectPhotoStage,
  ProjectTechnicalStatus,
  ProjectTemplate,
  WarrantyPhotoKind,
  WarrantyTicket,
  WarrantyTicketPhoto,
  ShowcasePhotoItem,
  Workspace,
  WorkshopSettings,
  ItemFloorStatus,
  FloorStatusEvent,
  LoadingProgress,
  PartInstance,
  PartOperationType,
  ModuleUnitExecution,
  ModuleUnitStatus,
  InstallationJob,
  ClientCloseout,
  PickingMaterial,
  ProjectPickingState,
  MaterialStock,
  StockMaterialKind,
  StockMovement,
  StockMovementType,
  PurchaseOrder,
  Supplier,
  MaterialRequirementLine,
  ReleaseBomItem,
  QualityIssue,
  QualityIssueStatus,
  TimeEntry,
  OtherActualCost,
  ReworkAction,
  UnitQcChecklistItem,
  SurveyElementInput,
  RecipeChangeSimulationResponse,
  Agregado,
  HardwareKitTemplate,
  CommercialStatus,
  DepositCommandInput,
  DeliveryCommitmentInput,
  DeliveryCommitmentOutcome,
  ProjectEvent,
  SpaceMeasures,
} from '@granete/domain';
import {
  DEFAULT_WORKSHOP_SETTINGS,
  withWorkshopSettings,
  type ManufacturingOperation,
  type MachineOutputSelection,
  type MachineOutputSelectionRecord,
  type Module,
} from '@granete/domain';
import type {
  WorkspaceRepository,
  InstallationView,
  InstallationCloseoutCheck,
  MaterialPlanningView,
  PickingCommandResult,
  PickingDispatchCommand,
  SavedProject,
  QualityView,
  JobCostingView,
  SiteSurveyView,
} from './workspaceRepository';
import {
  CloseoutGateError,
  MaterialsReleaseGateError,
  ProjectInlineUpdateHttpError,
} from './workspaceRepository';
import { GraneteApiClient, newIdempotencyKey } from './apiClient';
import type { ApiError, PickingDispatchRequest, ProjectLifecycleEvent, RecordProjectDepositRequest } from './openapi/generated/types';
import { parseGenerated } from './openapi/generated/types';
import { CatalogEntityDeletedError, CatalogEntityVersionUnknownError, GraneteApiError, HardwareVersionUnknownError, ModuleVersionUnknownError, GraneteNetworkError, ProjectRevisionConflictError } from './apiErrors';

/** The typed refusal of a project's factory (#453), whose message is for the person. */
function factoryRefusal(status: number, text: string): GraneteApiError | null {
  try {
    const body = JSON.parse(text) as ApiError;
    return typeof body.code === 'string' && body.code.startsWith('FACTORY_') ? new GraneteApiError(status, body) : null;
  } catch {
    return null;
  }
}

/**
 * #1422 slice 2 — one workshop kit template row (org-scoped, If-Match
 * guarded). Shape-compatible with the domain HardwareKitTemplate (embedded
 * templates omit code; workshop rows always carry it).
 */
export type WorkshopKitTemplateRow = HardwareKitTemplate & {
  readonly code: string;
  readonly active: boolean;
  readonly version: number;
};

import { parseRecipeChangeSimulationResponse } from '@granete/domain';
import type {
  CatalogModule,
  ProductionRelease,
  ReserveMaterialsRequest,
  ReleaseMaterialsRequest,
} from './openapi/generated/types';

/** #577 / OPS-DT-1 — exact release + immutable revision items a derivation runs against. */
export interface ReleaseBomContextView {
  readonly release: ProductionRelease;
  readonly items: readonly ReleaseBomItem[];
}


import {
  agregadoFromApi,
  agregadoToApi,
  hardwareFromApi,
  ambientCategoryToApi,
  ambientMaterialToApi,
  openingProfileToApi,
  catalogFromApi,
  moduleFromApi,
  moduleUnitFromApi,
  moduleUnitToApi,
  moduleUnitsFromApi,
  partInstanceFromApi,
  partInstanceToApi,
  partInstancesFromApi,
  installationJobFromApi,
  installationJobToApi,
  materialPlanningFromApi,
  materialCoverageFromApi,
  materialAvailabilityFromApi,
  releaseChecksFromApi,
  qualityJobFromApi,
  closeoutChecksFromApi,
  categoryToApi,
  componentToApi,
  customerToApi,
  customerFromApi,
  edgeToApi,
  hardwareToApi,
  hardwareCategoryToApi,
  materialToApi,
  materialCategoryToApi,
  moduleToApi,
  structureToApi,
  optionGroupToApi,
  projectFromApi,
  projectInternalMessageFromApi,
  projectPhotoFromApi,
  showcasePhotoItemFromApi,
  pickingStateFromApi,
  stockFromApi,
  stockMovementFromApi,
  supplierFromApi,
  supplierToApi,
  purchaseOrderFromApi,
  poItemToApi,
  projectTemplateFromApi,
  projectTemplateToApi,
  projectToApi,
  sortCategoriesForSave,
  warrantyTicketFromApi,
  warrantyTicketPhotoFromApi,
  warrantyTicketPhotoToApi,
  warrantyTicketToApi,
  workshopSettingsFromApi,
  workshopSettingsToApi,
  jobCostingFromApi,
  jobCostSummaryFromApi,
  materialCostValuationFromApi,
  siteSurveyFromApi,
  surveyGateBlockersFromApi,
  machineOutputSelectionRecordFromApi,
  machineOutputSelectionToApi,
  machineOutputSelectionsReadModelFromApi,
  surveyUtilityPlacementToApi,
  spaceMeasuresToApi,
  priceSnapshotFromApi,
} from './apiMappers';

import { SCHEMA_VERSION } from './seed';

/** Snake_case floor event from the Go API → domain shape (F092). */
function floorEventFromApi(
  raw: unknown,
): FloorStatusEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = String(r.id ?? '');
  if (!id) return null;
  return {
    id,
    projectId: String(r.project_id ?? ''),
    itemId: String(r.item_id ?? ''),
    from: (r.from_status as FloorStatusEvent['from']) ?? 'pending',
    to: (r.to_status as FloorStatusEvent['to']) ?? 'pending',
    at: String(r.at ?? ''),
    byUserId: r.by_user_id ? String(r.by_user_id) : undefined,
    byName: r.by_name ? String(r.by_name) : undefined,
    source: (r.source as FloorStatusEvent['source']) ?? 'api',
    note: r.note ? String(r.note) : undefined,
  };
}

function activeJobFromApi(raw: Record<string, unknown>): {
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
} {
  const optionalString = (value: unknown): string | undefined =>
    typeof value === 'string' && value !== '' ? value : undefined;

  return {
    activityId: String(raw.activity_id ?? ''),
    projectId: String(raw.project_id ?? ''),
    projectName: String(raw.project_name ?? ''),
    sector: String(raw.sector ?? ''),
    itemId: optionalString(raw.item_id),
    moduleCode: optionalString(raw.module_code),
    operatorId: String(raw.operator_id ?? ''),
    operatorName: String(raw.operator_name ?? ''),
    machineId: optionalString(raw.machine_id),
    machineName: optionalString(raw.machine_name),
    startedAt: String(raw.started_at ?? ''),
    durationMin: typeof raw.duration_min === 'number' ? raw.duration_min : 0,
  };
}

function dashboardMetricsFromApi(raw: Record<string, unknown>): {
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
} {
  const num = (v: unknown): number =>
    typeof v === 'number' ? v : 0;
  const sectors = Array.isArray(raw.sectors)
    ? (raw.sectors as Record<string, unknown>[]).map((s) => ({
        sector: String(s.sector ?? ''),
        label: String(s.label ?? ''),
        activeOperators: num(s.active_operators),
        queueLength: num(s.queue_length),
        itemsInProgress: num(s.items_in_progress),
        itemsCompletedToday: num(s.items_completed_today),
        avgTimeMinutes: num(s.avg_time_minutes),
        activeJobs: Array.isArray(s.active_jobs)
          ? (s.active_jobs as Record<string, unknown>[]).map(activeJobFromApi)
          : [],
      }))
    : [];

  return {
    totalProjects: num(raw.total_projects),
    totalItems: num(raw.total_items),
    totalInstalled: num(raw.total_installed),
    avgProgress: num(raw.avg_progress),
    todayCompleted: num(raw.today_completed),
    todayDamages: num(raw.today_damages),
    sectors,
  };
}

function claimedProductionActivityFromApi(raw: Record<string, unknown>): {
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
} {
  const optionalString = (value: unknown): string | undefined =>
    typeof value === 'string' && value !== '' ? value : undefined;

  return {
    id: String(raw.id ?? ''),
    projectId: String(raw.project_id ?? ''),
    projectName: String(raw.project_name ?? ''),
    itemId: optionalString(raw.item_id),
    moduleCode: optionalString(raw.module_code),
    sector: String(raw.sector ?? ''),
    type: String(raw.type ?? ''),
    operatorId: String(raw.operator_id ?? ''),
    operatorName: String(raw.operator_name ?? ''),
    startedAt: String(raw.started_at ?? ''),
    createdAt: String(raw.created_at ?? ''),
  };
}


/** Surfaces the server's actionable error message verbatim — the #740
 * operational gate blockers (Ingeniería pendiente / Material pendiente /
 * liberación anterior) arrive as {code,message} JSON; showing the raw body
 * would hide the reason behind a generic failure. */
function apiActionableErrorMessage(status: number, text: string): string {
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    const message = typeof raw.message === 'string' ? raw.message.trim() : '';
    if (message) return message;
    if (typeof raw.error === 'string' && raw.error.trim()) return raw.error.trim();
  } catch {
    // not JSON — fall through to the raw text
  }
  return `Error ${status}${text ? `: ${text}` : ''}`;
}

export class APIWorkspaceRepository implements WorkspaceRepository {
  private readonly baseUrl: string;
  private readonly injectedFetch?: typeof fetch;
  private readonly getAccessToken?: () => string | null;
  private readonly generatedClient: GraneteApiClient;
  /**
   * #497: server versions of catalog modules this session has seen (seeded by
   * getCatalog, refreshed from every accepted write response). The expected
   * version for a module PUT comes from here — never from the request body.
   */
  private readonly moduleVersions = new Map<string, number>();
  /**
   * #1832 (A4): aggregate_revision of each project as this session last read
   * or wrote it. Every PUT names it (expected_aggregate_revision) so a save
   * built on a stale copy is refused (412) instead of overwriting.
   */
  private readonly projectRevisions = new Map<string, number>();
  /** Latest not-yet-sent payload per project (saves coalesce). */
  private readonly pendingProjectSaves = new Map<string, Project>();
  /** One project PUT in flight per project, chained in order. */
  private readonly projectSaveChains = new Map<string, Promise<SavedProject>>();
  // #1084 (#443 slice 1): server-owned hardware versions for If-Match writes.
  private readonly hardwareVersions = new Map<string, number>();
  // #1091 (#443 slice 2): session version cache for the simple catalog
  // families, keyed "family:id". Seeded by getCatalog, refreshed from every
  // accepted write response.
  private readonly entityVersions = new Map<string, number>();
  // #1168: JSON body of the last successful write per entity — byte-identical
  // re-saves are skipped instead of rewritten catalog-wide. getCatalog seeds
  // it with the bodies a save WOULD send for the loaded server state (see
  // collectSentBodies), so the first save after a reload PUTs only entities
  // whose serialized body actually differs, never the whole catalog.
  private readonly lastSentBody = new Map<string, string>();
  // #1168: while set, upsert* only RECORDS the body it would send instead of
  // writing — the collection pass that seeds lastSentBody. Running the real
  // saveCatalog iteration keeps the recorded baseline from drifting from what
  // a real save serializes (same families, same builders, one code path).
  private dryRunBodies: Map<string, string> | null = null;

  /**
   * #460 SEC-4B: el repository NO conoce storage de credenciales. El access
   * token llega por dependencia (memoria del caller — webAuthRuntime en la
   * Web) y todo fetch pasa por este boundary, que el caller puede inyectar
   * para sumar refresh/retry (authenticatedApiFetch). Sin token disponible
   * no se envía Authorization alguna.
   */
  constructor(
    baseUrl: string = 'http://localhost:8080/api',
    deps: {
      readonly getAccessToken?: () => string | null;
      readonly fetchImpl?: typeof fetch;
    } = {},
  ) {
    this.baseUrl = baseUrl;
    this.getAccessToken = deps.getAccessToken;
    this.generatedClient = new GraneteApiClient(baseUrl, (input, init) =>
      this.fetch(input as string, init));
    this.injectedFetch = deps.fetchImpl;
  }

  private fetch(input: string | URL, init?: RequestInit): Promise<Response> {
    const doFetch = this.injectedFetch ?? globalThis.fetch;
    return doFetch(input, init);
  }

  private getHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    const token = this.getAccessToken?.();
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    return headers;
  }

  async load(): Promise<Workspace> {
    const catalog = await this.getCatalog();
    const projects = await this.getProjects();
    const settings = await this.getWorkshopSettings();
    const projectTemplates = await this.getProjectTemplates();
    return withWorkshopSettings({
      schemaVersion: SCHEMA_VERSION,
      catalog,
      projects,
      projectTemplates,
      settings,
    });
  }

  async save(workspace: Workspace): Promise<void> {
    if (workspace.settings) {
      await this.saveWorkshopSettings(workspace.settings);
    }
    await this.saveCatalog(workspace.catalog);
    for (const p of workspace.projects) {
      await this.saveProject(p);
    }
    for (const t of workspace.projectTemplates ?? []) {
      await this.saveProjectTemplate(t);
    }
  }

  async getWorkshopSettings(): Promise<WorkshopSettings> {
    const headers = this.getHeaders();
    try {
      const res = await this.fetch(`${this.baseUrl}/settings`, { headers });
      if (!res.ok) {
        return { ...DEFAULT_WORKSHOP_SETTINGS };
      }
      return workshopSettingsFromApi(await res.json());
    } catch {
      return { ...DEFAULT_WORKSHOP_SETTINGS };
    }
  }

  async saveWorkshopSettings(settings: WorkshopSettings): Promise<void> {
    const headers = this.getHeaders();
    const res = await this.fetch(`${this.baseUrl}/settings`, {
      method: 'PUT',
      headers,
      body: JSON.stringify(workshopSettingsToApi(settings)),
    });
    if (!res.ok) {
      throw new Error(
        `Failed to save settings: ${res.status} ${res.statusText}`,
      );
    }
  }

  async getCatalog(): Promise<Catalog> {
    const headers = this.getHeaders();
    const fetchJson = async (path: string): Promise<unknown> => {
      const res = await this.fetch(`${this.baseUrl}${path}`, { headers });
      if (!res.ok) {
        throw new Error(`Failed to load ${path}: ${res.status} ${res.statusText}`);
      }
      return res.json();
    };

    // Modules ride the generated contract (#497 T3): every listed module is
    // runtime-validated against CatalogModule before it reaches the store.
    const modules = await this.generatedClient.listCatalogModules(
      this.getAccessToken?.() ?? '',
    );
    const [
      materials,
      edges,
      hardware,
      optionGroups,
      customers,
      categories,
      structures,
      components,
      agregados,
      ambientMaterials,
      ambientCategories,
      materialCategories,
      hardwareCategories,
      constructionPolicy,
      openingProfiles,
    ] = await Promise.all([
      fetchJson('/catalog/materials'),
      fetchJson('/catalog/edges'),
      this.generatedClient.listHardware(this.getAccessToken?.() ?? ''),
      fetchJson('/catalog/option-groups'),
      fetchJson('/customers'),
      fetchJson('/catalog/categories'),
      fetchJson('/catalog/structures').catch(() => []),
      fetchJson('/catalog/components').catch(() => []),
      fetchJson('/catalog/agregados').catch(() => []),
      // Ambient materials are presentation-only (floor/wall textures for the 3D
      // room scene). `.catch(() => [])` keeps older backends (without the
      // endpoint) working — ambient renders as none, same as today.
      fetchJson('/catalog/ambient-materials').catch(() => []),
      fetchJson('/catalog/ambient-categories').catch(() => []),
      // F142: subgrupos de tableros. `.catch(() => [])` = backend viejo.
      fetchJson('/catalog/material-categories').catch(() => []),
      // #1507: subgrupos de herrajes. `.catch(() => [])` = backend viejo.
      fetchJson('/catalog/hardware-categories').catch(() => []),
      // #1218: política de construcción de fábrica (overlay parseado).
      // La respuesta viaja envuelta (`{"construction_policy": …}`) — se
      // desenvuelve acá porque el mapper espera la política DIRECTA
      // (#1699: con el wrapper entero `doorHingeDemand` no estaba y el
      // preview resolvía siempre la escalera de librería).
      // `.catch(() => null)` = backend viejo — previews con la escalera de
      // librería, jamás un fallo de catálogo por la familia nueva.
      fetchJson('/catalog/construction-policy')
        .then((res) =>
          res && typeof res === 'object' && 'construction_policy' in res
            ? (res as { construction_policy: unknown }).construction_policy
            : res,
        )
        .catch(() => null),
      // #1130: perfiles de apertura (gola L/C…) para el sistema de apertura.
      fetchJson('/catalog/opening-profiles').catch(() => []),
    ]);

    const catalog = catalogFromApi({
      materials,
      edges,
      hardware,
      optionGroups,
      modules,
      structures,
      categories,
      customers,
      components,
      agregados,
      ambientMaterials,
      ambientCategories,
      materialCategories,
      hardwareCategories,
      constructionPolicy,
      openingProfiles,
    });
    for (const mod of catalog.modules) {
      if (typeof mod.version === 'number' && mod.version > 0) {
        this.moduleVersions.set(mod.id, mod.version);
      }
    }
    // #1091 (#443 slice 2): seed the session version cache for the simple
    // catalog families straight from the wire payloads (the mapped domain
    // shapes carry no version), so every guarded save goes out under
    // If-Match against the loaded server state.
    const seedEntityVersions = (family: string, raw: unknown): void => {
      if (!Array.isArray(raw)) return;
      for (const item of raw as Array<{ id?: unknown; version?: unknown }>) {
        if (typeof item?.id === 'string' && typeof item.version === 'number' && item.version > 0) {
          this.entityVersions.set(this.versionKey(family, item.id), item.version);
        }
      }
    };
    seedEntityVersions('components', components);
    seedEntityVersions('agregados', agregados);
    seedEntityVersions('structures', structures);
    seedEntityVersions('materials', materials);
    seedEntityVersions('edges', edges);
    seedEntityVersions('option-groups', optionGroups);
    seedEntityVersions('categories', categories);
    seedEntityVersions('customers', customers);
    seedEntityVersions('ambient-materials', ambientMaterials);
    seedEntityVersions('ambient-categories', ambientCategories);
    seedEntityVersions('material-categories', materialCategories);
    seedEntityVersions('hardware-categories', hardwareCategories);
    // #1084 (#443 slice 1): seed the hardware version cache straight from the
    // validated wire payload (the mapped domain shape carries no version), so
    // every save goes out under If-Match against the loaded server state.
    for (const hw of hardware) {
      const version = (hw as { version?: unknown }).version;
      const id = (hw as { id?: unknown }).id;
      if (typeof version === 'number' && version > 0 && typeof id === 'string') {
        this.hardwareVersions.set(id, version);
      }
    }
    await this.collectSentBodies(catalog);
    return catalog;
  }

  /**
   * #1168: a fresh session used to turn the first catalog edit after a load
   * into a full-workspace rewrite (observed: one duplicated agregado emitted
   * 116 writes — every material, edge, hardware, option group, component,
   * agregado, structure, category, module, customer and material category in
   * the catalog). The skip-unchanged cache only knew bodies this session had
   * SENT, and a reload forgets them. The fix records the baseline by running
   * saveCatalog itself in dry-run mode: the same iteration, families and
   * builders as a real save, so the recorded "would-send" bodies can never
   * drift from what a real save serializes. The next save then writes only
   * entities whose body actually differs from loaded server state — exactly
   * the entity the user edited.
   */
  private async collectSentBodies(catalog: Catalog): Promise<void> {
    this.dryRunBodies = new Map();
    try {
      await this.saveCatalog(catalog);
      for (const [key, body] of this.dryRunBodies) {
        if (!this.lastSentBody.has(key)) {
          this.lastSentBody.set(key, body);
        }
      }
    } finally {
      this.dryRunBodies = null;
    }
  }

  /**
   * Upsert entity: PUT by id; only POST when missing (404) or transport error.
   * Avoids POST-on-500 which caused duplicate-key / cascade noise.
   *
   * Conflict handling (F116 C2): a 409 (or 400 with a duplicate-key message)
   * from either PUT or POST means the payload's code collides with another
   * row. It is rethrown so saveCatalog rejects and the shell surfaces an
   * error — swallowing it made the UI claim "✓ creado" for entities the
   * server never accepted (they vanished on refresh).
   */
  /**
   * #497: module writes are guarded by optimistic concurrency through the
   * generated contract. Every PUT carries If-Match from the session version
   * cache (seeded by getCatalog, refreshed from every accepted write
   * response); a 412 surfaces as the server's typed GraneteApiError /
   * VERSION_CONFLICT so the UI can tell a stale editor apart from a transport
   * failure. Without a cached version the module is learned FIRST: a 404
   * keeps the POST-create fallback alive for locally-created modules, and a
   * hit (e.g. a module seeded server-side mid-session) hands back the current
   * version so the write still goes out under If-Match. Only a version the
   * server never declares fails closed (ModuleVersionUnknownError) — a blind
   * write can never clobber a concurrent authoring change.
   */
  private async upsertModule(mod: Module): Promise<void> {
    const token = this.getAccessToken?.() ?? '';
    const body = moduleToApi(mod) as never;
    const bodyKey = this.versionKey('modules', mod.id);
    const bodyJson = JSON.stringify(body);
    if (this.dryRunBodies) {
      this.dryRunBodies.set(bodyKey, bodyJson);
      return;
    }
    // #1168: same skip-unchanged contract as upsertGuarded.
    if (
      this.moduleVersions.get(mod.id) !== undefined &&
      this.lastSentBody.get(bodyKey) === bodyJson
    ) {
      return;
    }

    let expected = this.moduleVersions.get(mod.id);
    if (expected === undefined) {
      let learned: CatalogModule;
      try {
        learned = await this.generatedClient.getCatalogModule(token, mod.id);
      } catch (err) {
        if (err instanceof GraneteApiError && err.status === 404) {
          await this.createModuleThroughContract(token, body, mod.id);
          return;
        }
        throw err;
      }
      expected = learned.version;
      if (typeof expected !== 'number' || expected < 1) {
        throw new ModuleVersionUnknownError(mod.id);
      }
      this.moduleVersions.set(mod.id, expected);
    }

    try {
      const saved = await this.generatedClient.updateCatalogModule(token, mod.id, expected, body);
      this.rememberModuleVersion(mod.id, moduleFromApi(saved as unknown as Record<string, unknown>));
      this.lastSentBody.set(bodyKey, bodyJson);
    } catch (err) {
      if (err instanceof GraneteApiError && err.status === 404) {
        // #1847 W1: deleted in another session — never resurrect it.
        this.moduleVersions.delete(mod.id);
        this.lastSentBody.delete(bodyKey);
        throw new CatalogEntityDeletedError('modules', mod.id);
      }
      throw err;
    }
  }

  private async createModuleThroughContract(
    token: string,
    body: never,
    moduleId: string,
  ): Promise<void> {
    try {
      const created = await this.generatedClient.createCatalogModule(token, body);
      this.rememberModuleVersion(moduleId, moduleFromApi(created as unknown as Record<string, unknown>));
    } catch (err) {
      // Surface the typed 422 envelope untouched; everything else keeps the
      // historical create-failure shape.
      if (err instanceof GraneteApiError && err.status === 422) throw err;
      throw err;
    }
  }

  private rememberModuleVersion(moduleId: string, saved: { readonly version?: number }): void {
    if (typeof saved.version === 'number' && saved.version > 0) {
      this.moduleVersions.set(moduleId, saved.version);
    }
  }

  /**
   * #1084 (#443 slice 1): hardware writes are guarded by optimistic
   * concurrency through the generated contract. Every PUT carries If-Match
   * from the hardware version cache (seeded by getCatalog, refreshed from
   * every accepted write response); a 412 surfaces as the server's typed
   * GraneteApiError / VERSION_CONFLICT so the UI can tell a stale editor
   * apart from a transport failure. Without a cached version the herraje is
   * learned FIRST: a 404 keeps the POST-create fallback alive for
   * locally-created herrajes, and a hit hands back the current version so
   * the write still goes out under If-Match. Only a version the server never
   * declares fails closed (HardwareVersionUnknownError) — a blind write can
   * never clobber a concurrent catalog change.
   */
  private async upsertHardware(h: Hardware): Promise<void> {
    const token = this.getAccessToken?.() ?? '';
    const body = hardwareToApi(h) as never;
    const bodyKey = this.versionKey('hardware', h.id);
    const bodyJson = JSON.stringify(body);
    if (this.dryRunBodies) {
      this.dryRunBodies.set(bodyKey, bodyJson);
      return;
    }
    // #1168: same skip-unchanged contract as upsertGuarded — a hardware the
    // session already stored byte-identically is not re-PUT (and If-Match is
    // only meaningful for a real change anyway).
    if (
      this.hardwareVersions.get(h.id) !== undefined &&
      this.lastSentBody.get(bodyKey) === bodyJson
    ) {
      return;
    }

    let expected = this.hardwareVersions.get(h.id);
    if (expected === undefined) {
      let learned: { readonly version?: unknown };
      try {
        learned = await this.generatedClient.getHardware(token, h.id);
      } catch (err) {
        if (err instanceof GraneteApiError && err.status === 404) {
          await this.createHardwareThroughContract(token, body, h.id);
          return;
        }
        throw err;
      }
      const learnedVersion = learned.version;
      if (typeof learnedVersion !== 'number' || learnedVersion < 1) {
        throw new HardwareVersionUnknownError(h.id);
      }
      expected = learnedVersion;
      this.hardwareVersions.set(h.id, learnedVersion);
    }

    try {
      const saved = await this.generatedClient.updateHardware(token, h.id, expected, body);
      this.rememberHardwareVersion(h.id, saved as unknown as Record<string, unknown>);
      this.lastSentBody.set(bodyKey, bodyJson);
    } catch (err) {
      if (err instanceof GraneteApiError && err.status === 404) {
        // #1847 W1: deleted in another session — never resurrect it.
        this.hardwareVersions.delete(h.id);
        this.lastSentBody.delete(bodyKey);
        throw new CatalogEntityDeletedError('hardware', h.id);
      }
      throw err;
    }
  }

  private async createHardwareThroughContract(
    token: string,
    body: never,
    hardwareId: string,
  ): Promise<void> {
    const created = await this.generatedClient.createHardware(token, body);
    this.rememberHardwareVersion(hardwareId, created as unknown as Record<string, unknown>);
  }

  private rememberHardwareVersion(hardwareId: string, saved: { readonly version?: unknown }): void {
    const version = saved.version;
    if (typeof version === 'number' && version > 0) {
      this.hardwareVersions.set(hardwareId, version);
    }
  }

  private versionKey(family: string, id: string): string {
    return `${family}:${id}`;
  }

  /**
   * #1615: forget the cached If-Match version (and skip-unchanged baseline)
   * of entities the SERVER just changed as a side effect (e.g. option groups
   * a hardware delete removed it from), so the next save learns the current
   * version instead of failing with a stale If-Match.
   */
  forgetEntityVersions(family: string, ids: readonly string[]): void {
    for (const id of ids) {
      const key = this.versionKey(family, id);
      this.entityVersions.delete(key);
      this.lastSentBody.delete(key);
    }
  }

  /** #1659: last server-confirmed version of a catalog entity this session. */
  knownEntityVersion(family: string, id: string): number | undefined {
    return this.entityVersions.get(this.versionKey(family, id));
  }

  private rememberEntityVersion(family: string, id: string, saved: { readonly version?: unknown }): void {
    const version = saved.version;
    if (typeof version === 'number' && version > 0) {
      this.entityVersions.set(this.versionKey(family, id), version);
    }
  }

  /**
   * #1091 (#443 slice 2): optimistic-concurrency write for the simple
   * catalog families over the existing REST endpoints. Every PUT carries
   * If-Match from the session version cache; an unknown version is learned
   * first with a GET (404 keeps the POST-create fallback alive for
   * locally-created entities); a stale write surfaces the server's typed
   * GraneteApiError / VERSION_CONFLICT (412) so the shell can tell a stale
   * editor apart from a transport failure — never a silent overwrite. The
   * accepted write's response refreshes the cached version, so the next save
   * of the same entity does not fail with a stale local version.
   */
  private async upsertGuarded(
    pathById: string,
    collection: string,
    body: Record<string, unknown>,
    family: string,
    id: string,
  ): Promise<void> {
    const key = this.versionKey(family, id);
    // #1168: a catalog edit re-runs saveCatalog for EVERY entity; re-PUTting
    // byte-identical bodies turned any client-side mapping loss into
    // catalog-wide data damage (and spammed server-side versions). Skip
    // writes this session already stored unchanged — only when the version
    // is known, so a fresh session still learns before deciding. getCatalog
    // seeds the baseline (collectSentBodies), so the skip also holds for the
    // first save after a reload.
    const bodyJson = JSON.stringify(body);
    if (this.dryRunBodies) {
      this.dryRunBodies.set(key, bodyJson);
      return;
    }
    if (
      this.entityVersions.get(key) !== undefined &&
      this.lastSentBody.get(key) === bodyJson
    ) {
      return;
    }
    let expected = this.entityVersions.get(key);
    if (expected === undefined) {
      const learnRes = await this.fetch(`${this.baseUrl}${pathById}`, { method: 'GET', headers: this.getHeaders() });
      if (learnRes.status === 404) {
        await this.createThroughApi(collection, body, family, id);
        return;
      }
      if (!learnRes.ok) {
        throw new Error(`API learn failed ${pathById}: ${learnRes.status}`);
      }
      const learned = (await learnRes.json()) as { version?: unknown };
      if (typeof learned.version !== 'number' || learned.version < 1) {
        throw new CatalogEntityVersionUnknownError(family, id);
      }
      expected = learned.version;
      this.entityVersions.set(key, expected);
    }

    const headers = this.getHeaders();
    headers['If-Match'] = `"v${expected}"`;
    const res = await this.fetch(`${this.baseUrl}${pathById}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      if (res.status === 404) {
        // #1847 W1: deleted in another session — never resurrect it.
        this.entityVersions.delete(key);
        this.lastSentBody.delete(key);
        throw new CatalogEntityDeletedError(family, id);
      }
      if (res.status === 412 || res.status === 409 || res.status >= 400) {
        const payload = (await res.json().catch(() => null)) as
          | { code?: string; message?: string; fieldErrors?: Record<string, string>; requestId?: string; retryable?: boolean; details?: Record<string, unknown> }
          | null;
        if (payload && payload.code) {
          throw new GraneteApiError(res.status, {
            code: payload.code as ApiError['code'],
            message: payload.message ?? 'conflicto de versión',
            fieldErrors: payload.fieldErrors ?? {},
            requestId: payload.requestId ?? '',
            retryable: payload.retryable ?? res.status >= 500,
            details: payload.details ?? {},
          });
        }
      }
      throw new Error(`API upsert failed ${pathById}: ${res.status}`);
    }
    const saved = (await res.json().catch(() => ({}))) as { version?: unknown };
    this.rememberEntityVersion(family, id, saved);
    this.lastSentBody.set(key, bodyJson);
  }

  private async createThroughApi(
    collection: string,
    body: Record<string, unknown>,
    family: string,
    id: string,
  ): Promise<void> {
    const created = await this.fetch(`${this.baseUrl}${collection}`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify(body),
    });
    if (!created.ok) {
      const text = await created.text().catch(() => '');
      throw new Error(`API create failed ${collection}: ${created.status} ${text}`);
    }
    const saved = (await created.json().catch(() => ({}))) as { version?: unknown };
    this.rememberEntityVersion(family, id, saved);
    this.lastSentBody.set(this.versionKey(family, id), JSON.stringify(body));
  }

  private async upsert(
    pathById: string,
    pathCollection: string,
    body: Record<string, unknown>,
  ): Promise<void> {
    let res: Response;
    try {
      res = await this.fetch(`${this.baseUrl}${pathById}`, {
        method: 'PUT',
        headers: this.getHeaders(),
        body: JSON.stringify(body),
      });
    } catch (err) {
      // #1847 W2: a transport failure says nothing about existence — never
      // answer it with a POST. The caller learns the write did not land.
      if (err instanceof TypeError) throw new GraneteNetworkError(err);
      throw err;
    }

    if (res.ok) return;

    const putBody = await res.text().catch(() => '');
    if (isConflict(res.status, putBody)) {
      const msg = `API upsert conflict ${pathById}: el código ya existe en el servidor`;
      console.error(msg);
      throw new Error(msg);
    }

    const missing =
      res.status === 404 ||
      res.status === 405 ||
      // Legacy Go handlers returned 500 "no rows" before not-found mapping.
      (res.status === 500 && /not found|no rows/i.test(putBody));

    if (!missing) {
      const msg = `API upsert failed ${pathById}: ${res.status} ${putBody}`;
      console.error(msg);
      // Must throw so saveCatalog rejects and the shell toasts — silent
      // return left materials looking saved in UI until refresh (e.g. new
      // columns not yet migrated / old server binary).
      throw new Error(msg);
    }

    try {
      const created = await this.fetch(`${this.baseUrl}${pathCollection}`, {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify(body),
      });
      if (!created.ok) {
        const text = await created.text().catch(() => '');
        const msg = `API create failed ${pathCollection}: ${created.status} ${text}`;
        console.error(msg);
        throw new Error(msg);
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('API create failed')) {
        throw err;
      }
      console.error(`API create error ${pathCollection}:`, err);
      throw err instanceof Error ? err : new Error(String(err));
    }
  }

  /**
   * #1369 — dry-run de cambio de receta de un agregado: POST
   * /catalog/agregados/{id}/recipe-change/simulate. El backend resuelve
   * actual y candidata y devuelve el diff clasificado; nunca muta. La
   * respuesta se valida con el parser fail-closed del contrato
   * (parseRecipeChangeSimulationResponse) antes de salir del repositorio.
   */
  async simulateAgregadoRecipeChange(
    id: string,
    req: {
      readonly candidate: Agregado;
      readonly params?: { readonly widthMm: number; readonly depthMm: number; readonly heightMm: number };
      readonly variantSelections?: Record<string, number>;
    },
  ): Promise<RecipeChangeSimulationResponse> {
    let res: Response;
    try {
      res = await this.fetch(
        `${this.baseUrl}/catalog/agregados/${encodeURIComponent(id)}/recipe-change/simulate`,
        {
          method: 'POST',
          headers: this.getHeaders(),
          body: JSON.stringify({
            candidate: agregadoToApi(req.candidate),
            ...(req.params ? { params: req.params } : {}),
            ...(req.variantSelections ? { variantSelections: req.variantSelections } : {}),
          }),
        },
      );
    } catch (err) {
      if (err instanceof TypeError) throw new GraneteNetworkError(err);
      throw err;
    }
    if (!res.ok) {
      const payload = (await res.json().catch(() => null)) as
        | { code?: string; message?: string; fieldErrors?: Record<string, string>; requestId?: string; retryable?: boolean; details?: Record<string, unknown> }
        | null;
      if (payload && payload.code) {
        throw new GraneteApiError(res.status, {
          code: payload.code as ApiError['code'],
          message: payload.message ?? 'la operación sobre la receta falló',
          fieldErrors: payload.fieldErrors ?? {},
          requestId: payload.requestId ?? '',
          retryable: payload.retryable ?? res.status >= 500,
          details: payload.details ?? {},
        });
      }
      throw new Error(`recipe change failed: ${res.status}`);
    }
    return parseRecipeChangeSimulationResponse(await res.json());
  }

  /**
   * #1369 — aplicar la receta candidata: PUT por entidad con el If-Match de la
   * simulación (la versión congelada al simular). Stale → 412 GraneteApiError:
   * la UI ofrece re-simular; nunca sobrescribe en silencio (#443).
   */
  async applyAgregadoRecipe(id: string, expectedVersion: number, agregado: Agregado): Promise<Agregado> {
    const headers = this.getHeaders();
    headers['If-Match'] = `"v${expectedVersion}"`;
    let res: Response;
    try {
      res = await this.fetch(`${this.baseUrl}/catalog/agregados/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify(agregadoToApi(agregado)),
      });
    } catch (err) {
      if (err instanceof TypeError) throw new GraneteNetworkError(err);
      throw err;
    }
    if (!res.ok) {
      const payload = (await res.json().catch(() => null)) as
        | { code?: string; message?: string; fieldErrors?: Record<string, string>; requestId?: string; retryable?: boolean; details?: Record<string, unknown> }
        | null;
      if (payload && payload.code) {
        throw new GraneteApiError(res.status, {
          code: payload.code as ApiError['code'],
          message: payload.message ?? 'la operación sobre la receta falló',
          fieldErrors: payload.fieldErrors ?? {},
          requestId: payload.requestId ?? '',
          retryable: payload.retryable ?? res.status >= 500,
          details: payload.details ?? {},
        });
      }
      throw new Error(`recipe change failed: ${res.status}`);
    }
    return agregadoFromApi((await res.json()) as Record<string, unknown>);
  }

  /**
   * #1625 — añade UNA altura a un sistema de cajones existente en una
   * transacción server-side (juego + diseños + variante del ensamble +
   * insertos/selector + elegibilidad; todo o nada). El If-Match sale de la
   * caché de versiones de la sesión (aprendida con un GET si falta) y la
   * versión nueva del ensamble se recuerda: el próximo guardado del catálogo
   * no puede tropezar con un 412 por una versión vieja.
   */
  async addHardwareKitSystemHeight(
    agregadoId: string,
    req: import('./openapi/generated/types').HardwareKitSystemHeightAddRequest,
  ): Promise<import('./openapi/generated/types').HardwareKitSystemHeightAdded> {
    const key = this.versionKey('agregados', agregadoId);
    let expected = this.entityVersions.get(key);
    let res: Response;
    try {
      if (expected === undefined) {
        const learnRes = await this.fetch(`${this.baseUrl}/catalog/agregados/${encodeURIComponent(agregadoId)}`, {
          method: 'GET',
          headers: this.getHeaders(),
        });
        if (!learnRes.ok) throw new Error(`API learn failed agregado ${agregadoId}: ${learnRes.status}`);
        const learned = (await learnRes.json()) as { version?: unknown };
        if (typeof learned.version !== 'number' || learned.version < 1) {
          throw new CatalogEntityVersionUnknownError('agregados', agregadoId);
        }
        expected = learned.version;
      }
      res = await this.fetch(
        `${this.baseUrl}/catalog/hardware-kit-systems/${encodeURIComponent(agregadoId)}/heights`,
        {
          method: 'POST',
          headers: { ...this.getHeaders(), 'If-Match': `"v${expected}"` },
          body: JSON.stringify(req),
        },
      );
    } catch (err) {
      if (err instanceof TypeError) throw new GraneteNetworkError(err);
      throw err;
    }
    const payload = (await res.json().catch(() => null)) as unknown;
    if (!res.ok) {
      const apiPayload = payload as
        | { code?: string; message?: string; fieldErrors?: Record<string, string>; requestId?: string; retryable?: boolean; details?: Record<string, unknown> }
        | null;
      if (apiPayload && apiPayload.code) {
        throw new GraneteApiError(res.status, {
          code: apiPayload.code as ApiError['code'],
          message: apiPayload.message ?? 'no se pudo añadir la altura',
          fieldErrors: apiPayload.fieldErrors ?? {},
          requestId: apiPayload.requestId ?? '',
          retryable: apiPayload.retryable ?? res.status >= 500,
          details: apiPayload.details ?? {},
        });
      }
      throw new Error(`hardware kit system height add failed: ${res.status}`);
    }
    const added = parseGenerated<import('./openapi/generated/types').HardwareKitSystemHeightAdded>(
      'HardwareKitSystemHeightAdded',
      payload,
    );
    this.entityVersions.set(key, added.agregado_version);
    // Review #1626 (major): with an EXISTING eligibility group the server
    // appended the ensamble to it in the same transaction, bumping its
    // version. Forget the cached version and baseline body so the next
    // catalog save learns the current version first — never a stale
    // If-Match that would 412 every later save of the session.
    const existingGroupId = req.eligibility_group?.existing_group_id;
    if (existingGroupId) {
      const groupKey = this.versionKey('option-groups', existingGroupId);
      this.entityVersions.delete(groupKey);
      this.lastSentBody.delete(groupKey);
    }
    return added;
  }

  /**
   * #1633 «Editar familia» — identidad y alturas existentes de una familia de
   * cajón en UNA transacción del servidor. El If-Match sale de la caché de
   * versiones (aprendida con un GET si falta); tras el éxito se recuerdan las
   * versiones nuevas del ensamble y de cada juego, y se olvida su último
   * cuerpo enviado: el próximo guardado parte del estado del servidor.
   */
  async updateHardwareKitSystem(
    agregadoId: string,
    req: import('./openapi/generated/types').HardwareKitSystemUpdateRequest,
  ): Promise<import('./openapi/generated/types').HardwareKitSystemUpdated> {
    const key = this.versionKey('agregados', agregadoId);
    let expected = this.entityVersions.get(key);
    let res: Response;
    try {
      if (expected === undefined) {
        const learnRes = await this.fetch(`${this.baseUrl}/catalog/agregados/${encodeURIComponent(agregadoId)}`, {
          method: 'GET',
          headers: this.getHeaders(),
        });
        if (!learnRes.ok) throw new Error(`API learn failed agregado ${agregadoId}: ${learnRes.status}`);
        const learned = (await learnRes.json()) as { version?: unknown };
        if (typeof learned.version !== 'number' || learned.version < 1) {
          throw new CatalogEntityVersionUnknownError('agregados', agregadoId);
        }
        expected = learned.version;
      }
      res = await this.fetch(`${this.baseUrl}/catalog/hardware-kit-systems/${encodeURIComponent(agregadoId)}`, {
        method: 'PUT',
        headers: { ...this.getHeaders(), 'If-Match': `"v${expected}"` },
        body: JSON.stringify(req),
      });
    } catch (err) {
      if (err instanceof TypeError) throw new GraneteNetworkError(err);
      throw err;
    }
    const payload = (await res.json().catch(() => null)) as unknown;
    if (!res.ok) {
      const apiPayload = payload as
        | { code?: string; message?: string; fieldErrors?: Record<string, string>; requestId?: string; retryable?: boolean; details?: Record<string, unknown> }
        | null;
      if (apiPayload && apiPayload.code) {
        throw new GraneteApiError(res.status, {
          code: apiPayload.code as ApiError['code'],
          message: apiPayload.message ?? 'no se pudo guardar la familia',
          fieldErrors: apiPayload.fieldErrors ?? {},
          requestId: apiPayload.requestId ?? '',
          retryable: apiPayload.retryable ?? res.status >= 500,
          details: apiPayload.details ?? {},
        });
      }
      throw new Error(`hardware kit system update failed: ${res.status}`);
    }
    const updated = parseGenerated<import('./openapi/generated/types').HardwareKitSystemUpdated>(
      'HardwareKitSystemUpdated',
      payload,
    );
    this.entityVersions.set(key, updated.agregado_version);
    this.lastSentBody.delete(key);
    for (const kit of updated.kits) {
      const kitKey = this.versionKey('hardware', kit.id);
      this.entityVersions.set(kitKey, kit.version);
      this.lastSentBody.delete(kitKey);
    }
    return updated;
  }

  /**
   * #1633 «Quitar altura» — ¿se puede quitar? (GET previo; la UI muestra la
   * razón en vez de un botón que fallaría).
   */
  async checkHardwareKitSystemHeightRemoval(
    agregadoId: string,
    kitHardwareId: string,
  ): Promise<import('./openapi/generated/types').HardwareKitSystemHeightRemovalCheck> {
    let res: Response;
    try {
      res = await this.fetch(
        `${this.baseUrl}/catalog/hardware-kit-systems/${encodeURIComponent(agregadoId)}/heights/${encodeURIComponent(kitHardwareId)}/removal`,
        { method: 'GET', headers: this.getHeaders() },
      );
    } catch (err) {
      if (err instanceof TypeError) throw new GraneteNetworkError(err);
      throw err;
    }
    const payload = (await res.json().catch(() => null)) as unknown;
    if (!res.ok) throw this.apiErrorFromPayload(res.status, payload, 'no se pudo comprobar la altura');
    return parseGenerated<import('./openapi/generated/types').HardwareKitSystemHeightRemovalCheck>(
      'HardwareKitSystemHeightRemovalCheck',
      payload,
    );
  }

  /**
   * #1633 «Quitar altura» — quita la altura (variante, juego con sus partes y
   * selector) en UNA transacción del servidor. If-Match del ensamble; tras el
   * éxito se recuerda su versión nueva y se olvidan los herrajes borrados.
   */
  async removeHardwareKitSystemHeight(
    agregadoId: string,
    kitHardwareId: string,
  ): Promise<import('./openapi/generated/types').HardwareKitSystemHeightRemoved> {
    const key = this.versionKey('agregados', agregadoId);
    let expected = this.entityVersions.get(key);
    let res: Response;
    try {
      if (expected === undefined) {
        const learnRes = await this.fetch(`${this.baseUrl}/catalog/agregados/${encodeURIComponent(agregadoId)}`, {
          method: 'GET',
          headers: this.getHeaders(),
        });
        if (!learnRes.ok) throw new Error(`API learn failed agregado ${agregadoId}: ${learnRes.status}`);
        const learned = (await learnRes.json()) as { version?: unknown };
        if (typeof learned.version !== 'number' || learned.version < 1) {
          throw new CatalogEntityVersionUnknownError('agregados', agregadoId);
        }
        expected = learned.version;
      }
      res = await this.fetch(
        `${this.baseUrl}/catalog/hardware-kit-systems/${encodeURIComponent(agregadoId)}/heights/${encodeURIComponent(kitHardwareId)}`,
        { method: 'DELETE', headers: { ...this.getHeaders(), 'If-Match': `"v${expected}"` } },
      );
    } catch (err) {
      if (err instanceof TypeError) throw new GraneteNetworkError(err);
      throw err;
    }
    const payload = (await res.json().catch(() => null)) as unknown;
    if (!res.ok) throw this.apiErrorFromPayload(res.status, payload, 'no se pudo quitar la altura');
    const removed = parseGenerated<import('./openapi/generated/types').HardwareKitSystemHeightRemoved>(
      'HardwareKitSystemHeightRemoved',
      payload,
    );
    this.entityVersions.set(key, removed.agregado_version);
    this.lastSentBody.delete(key);
    for (const id of removed.deleted_ids) {
      const hwKey = this.versionKey('hardware', id);
      this.entityVersions.delete(hwKey);
      this.lastSentBody.delete(hwKey);
    }
    return removed;
  }

  private apiErrorFromPayload(status: number, payload: unknown, fallback: string): Error {
    const api = payload as
      | { code?: string; message?: string; fieldErrors?: Record<string, string>; requestId?: string; retryable?: boolean; details?: Record<string, unknown> }
      | null;
    if (api && api.code) {
      return new GraneteApiError(status, {
        code: api.code as ApiError['code'],
        message: api.message ?? fallback,
        fieldErrors: api.fieldErrors ?? {},
        requestId: api.requestId ?? '',
        retryable: api.retryable ?? status >= 500,
        details: api.details ?? {},
      });
    }
    return new Error(`${fallback}: ${status}`);
  }

  /**
   * #1633 — relee del servidor UNA familia (su ensamble con receta y los
   * juegos de sus alturas) para recuperarse de un 412 sin recargar todo el
   * catálogo: sólo esas entidades renuevan su versión en caché, así que los
   * guardados pendientes de otras entidades conservan su control de versión.
   */
  async refreshHardwareKitSystem(
    agregadoId: string,
  ): Promise<{ readonly agregado: Agregado; readonly kits: readonly import('@granete/domain').Hardware[] }> {
    const getJson = async (path: string): Promise<Record<string, unknown>> => {
      let res: Response;
      try {
        res = await this.fetch(`${this.baseUrl}${path}`, { method: 'GET', headers: this.getHeaders() });
      } catch (err) {
        if (err instanceof TypeError) throw new GraneteNetworkError(err);
        throw err;
      }
      if (!res.ok) throw new Error(`API read failed ${path}: ${res.status}`);
      return (await res.json()) as Record<string, unknown>;
    };
    const rememberVersion = (family: string, id: string, raw: Record<string, unknown>): void => {
      const key = this.versionKey(family, id);
      if (typeof raw.version === 'number' && raw.version > 0) this.entityVersions.set(key, raw.version);
      this.lastSentBody.delete(key);
    };
    const rawAgregado = await getJson(`/catalog/agregados/${encodeURIComponent(agregadoId)}`);
    const agregado = agregadoFromApi(rawAgregado);
    rememberVersion('agregados', agregadoId, rawAgregado);
    const kitIds = new Set<string>();
    for (const vs of agregado.variantSets ?? []) {
      if (vs.dimension !== 'height') continue;
      for (const v of vs.variants) kitIds.add(v.commercialKitHardwareId ?? v.hardwareId);
    }
    const kits = await Promise.all(
      [...kitIds].map(async (id) => {
        const raw = await getJson(`/catalog/hardware/${encodeURIComponent(id)}`);
        rememberVersion('hardware', id, raw);
        return hardwareFromApi(raw);
      }),
    );
    return { agregado, kits };
  }

  /**
   * #1553 — alta transaccional del sistema generador de cajones: el plan
   * materializado del asistente se aplica en UNA transacción server-side
   * (409 tipado con los códigos en conflicto, 422 fail-closed, rollback
   * total ante cualquier falla). La respuesta se valida con el parser
   * fail-closed del contrato antes de salir del repositorio.
   */
  async createHardwareKitSystem(
    req: import('./openapi/generated/types').HardwareKitSystemCreateRequest,
  ): Promise<import('./openapi/generated/types').HardwareKitSystemCreated> {
    let res: Response;
    try {
      res = await this.fetch(`${this.baseUrl}/catalog/hardware-kit-systems`, {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify(req),
      });
    } catch (err) {
      if (err instanceof TypeError) throw new GraneteNetworkError(err);
      throw err;
    }
    const payload = (await res.json().catch(() => null)) as unknown;
    if (!res.ok) {
      const apiPayload = payload as
        | { code?: string; message?: string; fieldErrors?: Record<string, string>; requestId?: string; retryable?: boolean; details?: Record<string, unknown> }
        | null;
      if (apiPayload && apiPayload.code) {
        throw new GraneteApiError(res.status, {
          code: apiPayload.code as ApiError['code'],
          message: apiPayload.message ?? 'la creación del sistema falló',
          fieldErrors: apiPayload.fieldErrors ?? {},
          requestId: apiPayload.requestId ?? '',
          retryable: apiPayload.retryable ?? res.status >= 500,
          details: apiPayload.details ?? {},
        });
      }
      throw new Error(`hardware kit system create failed: ${res.status}`);
    }
    return parseGenerated<import('./openapi/generated/types').HardwareKitSystemCreated>(
      'HardwareKitSystemCreated',
      payload,
    );
  }

  async saveCatalog(catalog: Catalog): Promise<void> {
    for (const m of catalog.materials) {
      await this.upsertGuarded(
        `/catalog/materials/${m.id}`,
        '/catalog/materials',
        materialToApi(m),
        'materials',
        m.id,
      );
    }

    for (const e of catalog.edges) {
      await this.upsertGuarded(
        `/catalog/edges/${e.id}`,
        '/catalog/edges',
        edgeToApi(e),
        'edges',
        e.id,
      );
    }

    for (const h of catalog.hardware) {
      await this.upsertHardware(h);
    }

    for (const og of catalog.optionGroups) {
      await this.upsertGuarded(
        `/catalog/option-groups/${og.id}`,
        '/catalog/option-groups',
        optionGroupToApi(og),
        'option-groups',
        og.id,
      );
    }

    // #454: a store that reads its catalog without recipes never writes one
    // back: what it holds is empty, not edited.
    const ownRecipes = !catalog.modules.some((mod) => mod.recipeWithheld);

    // Components before structures/modules: structure_components and
    // module_components FK reference components(id).
    for (const c of ownRecipes ? (catalog.components ?? []) : []) {
      await this.upsertGuarded(
        `/catalog/components/${c.id}`,
        '/catalog/components',
        componentToApi(c),
        'components',
        c.id,
      );
    }

    for (const a of ownRecipes ? (catalog.agregados ?? []) : []) {
      await this.upsertGuarded(
        `/catalog/agregados/${a.id}`,
        '/catalog/agregados',
        agregadoToApi(a),
        'agregados',
        a.id,
      );
    }

    for (const st of ownRecipes ? (catalog.structures ?? []) : []) {
      await this.upsertGuarded(
        `/catalog/structures/${st.id}`,
        '/catalog/structures',
        structureToApi(st),
        'structures',
        st.id,
      );
    }

    // #1130: opening profiles (grip profile catalog).
    for (const profile of catalog.openingProfiles ?? []) {
      await this.upsertGuarded(
        `/catalog/opening-profiles/${profile.id}`,
        '/catalog/opening-profiles',
        openingProfileToApi(profile),
        'opening-profiles',
        profile.id,
      );
    }

    // Categories before modules (FK); parents before children.
    if (catalog.categories) {
      for (const cat of sortCategoriesForSave(catalog.categories)) {
        await this.upsertGuarded(
          `/catalog/categories/${cat.id}`,
          '/catalog/categories',
          categoryToApi(cat),
          'categories',
          cat.id,
        );
      }
    }

    for (const mod of ownRecipes ? catalog.modules : []) {
      await this.upsertModule(mod);
    }

    if (catalog.customers) {
      for (const c of catalog.customers) {
        await this.upsertGuarded(
          `/customers/${c.id}`,
          '/customers',
          customerToApi(c),
          'customers',
          c.id,
        );
      }
    }

    // Ambient categories (finishes taxonomy, max 3 levels).
    if (catalog.ambientCategories) {
      for (const cat of sortCategoriesForSave(catalog.ambientCategories)) {
        await this.upsertGuarded(
          `/catalog/ambient-categories/${cat.id}`,
          '/catalog/ambient-categories',
          ambientCategoryToApi(cat),
          'ambient-categories',
          cat.id,
        );
      }
    }

    // Material categories (F142: subgrupos de tableros, padres primero).
    // #1149: the server requires If-Match on PUT (same family batch as #1091),
    // so the unguarded upsert turned every edit of an existing category into
    // a 428 that failed the whole autosave.
    if (catalog.materialCategories) {
      for (const cat of sortCategoriesForSave(catalog.materialCategories)) {
        await this.upsertGuarded(
          `/catalog/material-categories/${cat.id}`,
          '/catalog/material-categories',
          materialCategoryToApi(cat),
          'material-categories',
          cat.id,
        );
      }
    }

    // Hardware categories (#1507: subgrupos de herrajes, padres primero).
    if (catalog.hardwareCategories) {
      for (const cat of sortCategoriesForSave(catalog.hardwareCategories)) {
        await this.upsertGuarded(
          `/catalog/hardware-categories/${cat.id}`,
          '/catalog/hardware-categories',
          hardwareCategoryToApi(cat),
          'hardware-categories',
          cat.id,
        );
      }
    }

    // Ambient materials (floor/wall/ceiling textures and finishes). Without this loop,
    // create/update in the UI mutates the in-memory catalog but never reaches
    // the DB — the material vanishes on reload (getCatalog fetches []).
    // #1149: guarded like the rest — the server requires If-Match on PUT.
    if (catalog.ambientMaterials) {
      for (const am of catalog.ambientMaterials) {
        await this.upsertGuarded(
          `/catalog/ambient-materials/${am.id}`,
          '/catalog/ambient-materials',
          ambientMaterialToApi(am),
          'ambient-materials',
          am.id,
        );
      }
    }
  }

  async getProjects(): Promise<readonly Project[]> {
    const res = await this.fetch(`${this.baseUrl}/projects`, {
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      throw new Error(`Failed to load projects: ${res.statusText}`);
    }
    const raw = await res.json();
    const list = Array.isArray(raw) ? raw : [];
    return list.map((p) => {
      this.rememberProjectRevision(p as Record<string, unknown>);
      return projectFromApi(p as Record<string, unknown>);
    });
  }

  async getProject(projectId: string): Promise<Project | null> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}`, {
      headers: this.getHeaders(),
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`Failed to load project: ${res.status}`);
    }
    const raw = (await res.json()) as Record<string, unknown>;
    this.rememberProjectRevision(raw);
    return projectFromApi(raw);
  }

  private rememberProjectRevision(raw: Record<string, unknown>): void {
    const id = raw.id;
    const revision = raw.aggregate_revision;
    if (typeof id === 'string' && typeof revision === 'number' && revision >= 1) {
      this.projectRevisions.set(id, revision);
    }
  }

  /**
   * Create path — POST only. Avoids the upsert PUT probe that always 404s for
   * brand-new ids (noisy console) and is the correct verb for first insert.
   */
  async createProject(project: Project): Promise<void> {
    const res = await this.fetch(`${this.baseUrl}/projects`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify(projectToApi(project)),
    });
    if (res.ok) {
      const raw = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (raw) this.rememberProjectRevision(raw);
      return;
    }
    const text = await res.text().catch(() => '');
    if (isConflict(res.status, text)) return;
    console.error(`API create failed /projects: ${res.status} ${text}`);
    throw factoryRefusal(res.status, text) ?? new Error(`Failed to create project: ${res.status} ${text}`);
  }

  /**
   * #712 — atomic "new quote + new customer" create. The server persists both
   * in ONE transaction and returns the project plus the customer it minted;
   * the project sent by the caller must NOT carry a customer_id (the UI never
   * fabricates one). A 409 means the project id already exists — the existing
   * conflict-as-idempotent-success contract — so the retry is reconciled by
   * reading the persisted pair back instead of creating duplicates.
   */
  async createProjectWithInlineCustomer(
    project: Project,
    inlineCustomerName: string,
  ): Promise<{ project: Project; customer: Customer }> {
    const res = await this.fetch(`${this.baseUrl}/projects`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify({
        ...projectToApi(project),
        customer_id: '',
        inline_customer_name: inlineCustomerName,
      }),
    });
    if (res.ok) {
      const raw = (await res.json()) as Record<string, unknown>;
      this.rememberProjectRevision(raw);
      const inline = raw.inline_customer as Record<string, unknown> | undefined;
      if (!inline) {
        throw new Error('Server did not return the inline customer identity');
      }
      return {
        project: projectFromApi(raw),
        customer: customerFromApi(inline),
      };
    }
    const text = await res.text().catch(() => '');
    if (isConflict(res.status, text)) {
      // Same intention replayed with the same project id: reconcile from the
      // server truth instead of creating a second customer.
      const projectRes = await this.fetch(
        `${this.baseUrl}/projects/${project.id}`,
        { headers: this.getHeaders() },
      );
      if (!projectRes.ok) {
        throw new Error(
          `Failed to reconcile project after conflict: ${projectRes.status}`,
        );
      }
      const existing = projectFromApi(
        (await projectRes.json()) as Record<string, unknown>,
      );
      if (!existing.customerId) {
        throw new Error(
          `Conflict on /projects without a resolvable customer for ${project.id}`,
        );
      }
      const customerRes = await this.fetch(
        `${this.baseUrl}/customers/${existing.customerId}`,
        { headers: this.getHeaders() },
      );
      if (!customerRes.ok) {
        throw new Error(
          `Failed to reconcile inline customer after conflict: ${customerRes.status}`,
        );
      }
      const customerRaw = (await customerRes.json()) as Record<string, unknown>;
      return {
        project: existing,
        customer: customerFromApi(customerRaw),
      };
    }
    console.error(`API create failed /projects: ${res.status} ${text}`);
    throw factoryRefusal(res.status, text) ?? new Error(`Failed to create project: ${res.status} ${text}`);
  }

  /**
   * #714 — atomic "edit quote + new customer" update. The server persists
   * both in ONE transaction behind a durable idempotency receipt keyed by
   * context.idempotencyKey: a retry after a lost response replays the
   * committed answer instead of minting a second customer. The payload must
   * NOT carry a customer_id (the UI never fabricates one); the server mints
   * the identity and returns the authoritative read-back pair.
   */
  async updateProjectWithInlineCustomer(
    project: Project,
    inlineCustomerName: string,
    context: {
      readonly replacesCustomerId: string;
      readonly expectedProjectUpdatedAt: string;
      readonly idempotencyKey: string;
    },
  ): Promise<{ project: Project; customer: Customer }> {
    const res = await this.fetch(`${this.baseUrl}/projects/${project.id}`, {
      method: 'PUT',
      headers: { ...this.getHeaders(), 'Idempotency-Key': context.idempotencyKey },
      body: JSON.stringify({
        ...projectToApi(project),
        customer_id: '',
        inline_customer_name: inlineCustomerName,
        inline_customer_replaces: context.replacesCustomerId,
        expected_project_updated_at: context.expectedProjectUpdatedAt,
      }),
    });
    if (res.ok) {
      const raw = (await res.json()) as Record<string, unknown>;
      this.rememberProjectRevision(raw);
      const inline = raw.inline_customer as Record<string, unknown> | undefined;
      if (!inline) {
        throw new Error('Server did not return the inline customer identity');
      }
      return {
        project: projectFromApi(raw),
        customer: customerFromApi(inline),
      };
    }
    const text = await res.text().catch(() => '');
    console.error(`API update failed /projects/${project.id}: ${res.status} ${text}`);
    throw new ProjectInlineUpdateHttpError(res.status, text);
  }

  /** #1647 — server-authored deposit (generated command, idempotent). */
  async recordProjectDeposit(
    projectId: string,
    deposit: DepositCommandInput,
    idempotencyKey: string,
  ): Promise<ProjectEvent> {
    const body: RecordProjectDepositRequest = {
      amount: deposit.amount,
      currency: deposit.currency,
      ...(deposit.paymentMethod ? { paymentMethod: deposit.paymentMethod as RecordProjectDepositRequest['paymentMethod'] } : {}),
      ...(deposit.reference ? { reference: deposit.reference } : {}),
      ...(deposit.note ? { note: deposit.note } : {}),
    };
    const event = await this.generatedClient.recordProjectDeposit(
      this.getAccessToken?.() ?? '',
      projectId,
      body,
      idempotencyKey,
    );
    return projectLifecycleEventFromApi(event);
  }

  /** #1647 — server-authored commercial status (generated command, idempotent). */
  async setProjectCommercialStatus(
    projectId: string,
    status: CommercialStatus,
    idempotencyKey: string,
  ): Promise<{ commercialStatus: CommercialStatus; event: ProjectEvent }> {
    const result = await this.generatedClient.setProjectCommercialStatus(
      this.getAccessToken?.() ?? '',
      projectId,
      { status },
      idempotencyKey,
    );
    return {
      commercialStatus: result.commercialStatus,
      event: projectLifecycleEventFromApi(result.event),
    };
  }

  /** #1648 — server-authored committed delivery date (generated command, idempotent). */
  async commitProjectDeliveryDate(
    projectId: string,
    input: DeliveryCommitmentInput,
    idempotencyKey: string,
  ): Promise<DeliveryCommitmentOutcome> {
    const result = await this.generatedClient.commitProjectDeliveryDate(
      this.getAccessToken?.() ?? '',
      projectId,
      input.reason ? { date: input.date, reason: input.reason } : { date: input.date },
      idempotencyKey,
    );
    return {
      committedDeliveryDate: result.committedDeliveryDate,
      previousDate: result.previousDate,
      event: projectLifecycleEventFromApi(result.event),
    };
  }

  /**
   * #1832 (A4): project saves are serialized per project — one PUT in flight,
   * later edits coalesce into the next one (each payload is the whole
   * aggregate, so the newest contains every earlier edit). Each PUT carries
   * the revision this session holds; the server answers the next one, or 412
   * when someone else saved first (ProjectRevisionConflictError).
   */
  async saveProject(project: Project): Promise<SavedProject> {
    this.pendingProjectSaves.set(project.id, project);
    const previous = this.projectSaveChains.get(project.id) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(() => this.flushProjectSave(project.id));
    this.projectSaveChains.set(project.id, next);
    try {
      return await next;
    } finally {
      if (this.projectSaveChains.get(project.id) === next) {
        this.projectSaveChains.delete(project.id);
      }
    }
  }

  private async flushProjectSave(projectId: string): Promise<SavedProject> {
    const project = this.pendingProjectSaves.get(projectId);
    if (!project) return {}; // already sent by a coalesced flush
    this.pendingProjectSaves.delete(projectId);
    const body: Record<string, unknown> = projectToApi(project);
    const expected = this.projectRevisions.get(projectId);
    if (expected !== undefined) body.expected_aggregate_revision = expected;

    let res: Response;
    try {
      res = await this.fetch(`${this.baseUrl}/projects/${projectId}`, {
        method: 'PUT',
        headers: this.getHeaders(),
        body: JSON.stringify(body),
      });
    } catch (err) {
      // #1847 W2: the PUT never reached the server. The project stays
      // pending (unless a newer edit already queued, which contains this
      // one) and is never answered with a POST: a transport failure says
      // nothing about whether the project exists.
      if (!this.pendingProjectSaves.has(projectId)) this.pendingProjectSaves.set(projectId, project);
      if (err instanceof TypeError) throw new GraneteNetworkError(err);
      throw err;
    }
    if (res.ok) {
      const raw = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (!raw) return {};
      this.rememberProjectRevision(raw);
      return { priceSnapshot: priceSnapshotFromApi(raw.price_snapshot) };
    }
    if (res.status === 412) {
      // Edits queued behind this one were built on the same stale copy.
      this.pendingProjectSaves.delete(projectId);
      throw new ProjectRevisionConflictError(projectId);
    }
    const putBody = await res.text().catch(() => '');
    const missing =
      res.status === 404 ||
      res.status === 405 ||
      (res.status === 500 && /not found|no rows/i.test(putBody));
    if (!missing) {
      const msg = `API upsert failed /projects/${projectId}: ${res.status} ${putBody}`;
      console.error(msg);
      throw new Error(msg);
    }
    // Not on the server yet: create it (the response carries revision 1).
    await this.createProject(project);
    return {};
  }

  /**
   * #1847 W2/W7: projects whose last edit has not reached the server
   * (queued, in flight, or left behind by a transport failure).
   */
  hasUnsentProjectSaves(): boolean {
    return this.pendingProjectSaves.size > 0;
  }

  /** #1847 W2: re-send every project a transport failure left pending. */
  async retryUnsentProjectSaves(): Promise<void> {
    const ids = [...this.pendingProjectSaves.keys()];
    await Promise.allSettled(
      ids.map((id) => {
        const project = this.pendingProjectSaves.get(id);
        return project ? this.saveProject(project).then(() => undefined) : Promise.resolve();
      }),
    );
  }

  async deleteProject(projectId: string): Promise<void> {
    // #1846 W3: the server can refuse (409 a project with history, 403 a
    // non-owner organization). The caller must learn it — never report a
    // deletion that did not happen. 404 means it is already gone.
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}`, {
      method: 'DELETE',
      headers: this.getHeaders(),
    });
    if (res.ok || res.status === 404) {
      this.projectRevisions.delete(projectId);
      return;
    }
    const payload = await res.json().catch(() => null);
    throw this.apiErrorFromPayload(res.status, payload, 'No se pudo eliminar la cotización');
  }

  // --- Project templates (#110 / H15) ---

  async getProjectTemplates(): Promise<readonly ProjectTemplate[]> {
    const res = await this.fetch(`${this.baseUrl}/project-templates`, {
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      // Endpoint may not exist yet on older backends → treat as empty.
      return [];
    }
    const raw = await res.json();
    const list = Array.isArray(raw) ? raw : [];
    return list.map((t) =>
      projectTemplateFromApi(t as Record<string, unknown>),
    );
  }

  async createProjectTemplate(template: ProjectTemplate): Promise<void> {
    const res = await this.fetch(`${this.baseUrl}/project-templates`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify(projectTemplateToApi(template)),
    });
    if (res.ok) return;
    const text = await res.text().catch(() => '');
    if (isConflict(res.status, text)) return;
    console.error(
      `API create failed /project-templates: ${res.status} ${text}`,
    );
    throw new Error(`Failed to create project template: ${res.status} ${text}`);
  }

  async saveProjectTemplate(template: ProjectTemplate): Promise<void> {
    await this.upsert(
      `/project-templates/${template.id}`,
      '/project-templates',
      projectTemplateToApi(template),
    );
  }

  async deleteProjectTemplate(templateId: string): Promise<void> {
    const res = await this.fetch(`${this.baseUrl}/project-templates/${templateId}`, {
      method: 'DELETE',
      headers: this.getHeaders(),
    });
    if (res.ok || res.status === 404) return;
    const payload = await res.json().catch(() => null);
    throw this.apiErrorFromPayload(res.status, payload, 'No se pudo eliminar la plantilla');
  }

  // --- Project gallery photos (CRM Phase 1) ---

  async getProjectPhotos(projectId: string): Promise<readonly ProjectPhoto[]> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/photos`, {
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      if (res.status === 404) return [];
      throw new Error(`Failed to load project photos: ${res.statusText}`);
    }
    const raw = await res.json();
    const list = Array.isArray(raw) ? raw : [];
    return list.map((p) => projectPhotoFromApi(p as Record<string, unknown>));
  }

  async uploadProjectPhoto(
    projectId: string,
    file: File | Blob,
    data?: { stage?: ProjectPhotoStage; caption?: string; isShowcase?: boolean },
  ): Promise<ProjectPhoto> {
    const formData = new FormData();
    formData.append('file', file);
    if (data?.stage) formData.append('stage', data.stage);
    if (data?.caption) formData.append('caption', data.caption);
    if (data?.isShowcase !== undefined) formData.append('is_showcase', String(data.isShowcase));

    // FormData sets its own multipart boundary; auth comes from the same
    // memory-only dependency as every other request (SEC-4B: never storage).
    const headers: Record<string, string> = {};
    const token = this.getAccessToken?.();
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/photos`, {
      method: 'POST',
      headers,
      body: formData,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to upload project photo: ${res.status} ${text}`);
    }
    const raw = await res.json();
    return projectPhotoFromApi(raw as Record<string, unknown>);
  }

  async createProjectPhoto(photo: {
    projectId: string;
    stage: ProjectPhotoStage;
    url: string;
    caption?: string;
    isShowcase?: boolean;
  }): Promise<ProjectPhoto> {
    const res = await this.fetch(`${this.baseUrl}/projects/${photo.projectId}/photos`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify({
        stage: photo.stage,
        url: photo.url,
        caption: photo.caption,
        is_showcase: photo.isShowcase,
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to create project photo: ${res.status} ${text}`);
    }
    const raw = await res.json();
    return projectPhotoFromApi(raw as Record<string, unknown>);
  }

  async updateProjectPhoto(
    projectId: string,
    photoId: string,
    updates: { stage?: ProjectPhotoStage; caption?: string; isShowcase?: boolean },
  ): Promise<ProjectPhoto> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/photos/${photoId}`, {
      method: 'PATCH',
      headers: this.getHeaders(),
      body: JSON.stringify({
        stage: updates.stage,
        caption: updates.caption,
        is_showcase: updates.isShowcase,
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to update project photo: ${res.status} ${text}`);
    }
    const raw = await res.json();
    return projectPhotoFromApi(raw as Record<string, unknown>);
  }

  async deleteProjectPhoto(projectId: string, photoId: string): Promise<void> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/photos/${photoId}`, {
      method: 'DELETE',
      headers: this.getHeaders(),
    });
    if (!res.ok && res.status !== 404) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to delete project photo: ${res.status} ${text}`);
    }
  }

  async listShowcasePhotos(onlyShowcase = false): Promise<readonly ShowcasePhotoItem[]> {
    const url = `${this.baseUrl}/showcase/photos${onlyShowcase ? '?only_showcase=true' : ''}`;
    const res = await this.fetch(url, {
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      if (res.status === 404) return [];
      throw new Error(`Failed to load showcase photos: ${res.statusText}`);
    }
    const raw = await res.json();
    const list = Array.isArray(raw) ? raw : [];
    return list.map((p) => showcasePhotoItemFromApi(p as Record<string, unknown>));
  }


  async getProjectInternalMessages(projectId: string): Promise<readonly ProjectInternalMessage[]> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/messages`, {
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      if (res.status === 404) return [];
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to load project internal messages: ${res.status} ${text}`);
    }
    const raw = await res.json();
    if (!Array.isArray(raw)) return [];
    return raw.map((r) => projectInternalMessageFromApi(r as Record<string, unknown>));
  }

  async createProjectInternalMessage(message: {
    projectId: string;
    messageType?: ProjectInternalMessageType;
    content: string;
    senderName?: string;
    attachments?: readonly string[];
  }): Promise<ProjectInternalMessage> {
    const res = await this.fetch(`${this.baseUrl}/projects/${message.projectId}/messages`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify({
        message_type: message.messageType ?? 'comment',
        content: message.content,
        sender_name: message.senderName,
        attachments: message.attachments ? [...message.attachments] : [],
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to create internal message: ${res.status} ${text}`);
    }
    const raw = await res.json();
    return projectInternalMessageFromApi(raw as Record<string, unknown>);
  }

  async updateProjectTechnicalWorkflow(
    projectId: string,
    updates: {
      assignedEngineerId?: string;
      technicalStatus?: ProjectTechnicalStatus;
      surveyCompletedAt?: string;
      installationScheduledDate?: string;
      comment?: string;
      forceRelease?: boolean;
    },
  ): Promise<Project> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/technical-workflow`, {
      method: 'PATCH',
      headers: this.getHeaders(),
      body: JSON.stringify({
        assigned_engineer_id: updates.assignedEngineerId,
        technical_status: updates.technicalStatus,
        survey_completed_at: updates.surveyCompletedAt,
        installation_scheduled_date: updates.installationScheduledDate,
        comment: updates.comment,
        force_release: updates.forceRelease,
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to update technical workflow: ${res.status} ${text}`);
    }
    const raw = await res.json();
    return projectFromApi(raw as Record<string, unknown>);
  }

  // --- Floor scan & Loading status (PROD-3.1 / F092) ---

  async floorScan(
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
    event?: FloorStatusEvent | null;
  }> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/floor-scan`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify({
        module: payload.module,
        factory_code: payload.factoryCode,
        item_id: payload.itemId,
        target_status: payload.targetStatus,
        advance: payload.advance,
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(apiActionableErrorMessage(res.status, text));
    }
    const raw = (await res.json()) as Record<string, unknown>;
    const progressRaw = (raw.loading_progress ?? {}) as Record<string, unknown>;
    return {
      projectId: String(raw.project_id ?? ''),
      projectName: String(raw.project_name ?? ''),
      itemId: String(raw.item_id ?? ''),
      factoryCode: String(raw.factory_code ?? ''),
      moduleCode: String(raw.module_code ?? ''),
      moduleName: String(raw.module_name ?? ''),
      statusBefore: (raw.status_before as ItemFloorStatus) ?? 'pending',
      statusAfter: (raw.status_after as ItemFloorStatus) ?? 'pending',
      nextStatus: String(raw.next_status ?? ''),
      loadingProgress: {
        totalUnits: Number(progressRaw.total_packages ?? 0),
        loadedUnits: Number(progressRaw.loaded_packages ?? 0),
        percentage: Number(progressRaw.loading_percentage ?? 0),
        isComplete: Boolean(progressRaw.all_loaded),
        totalPackages: Number(progressRaw.total_packages ?? 0),
        packagedPackages: Number(progressRaw.packaged_packages ?? 0),
        loadedPackages: Number(progressRaw.loaded_packages ?? 0),
        installedPackages: Number(progressRaw.installed_packages ?? 0),
        packagingPercentage: Number(progressRaw.packaging_percentage ?? 0),
        loadingPercentage: Number(progressRaw.loading_percentage ?? 0),
        allPackaged: Boolean(progressRaw.all_packaged),
        allLoaded: Boolean(progressRaw.all_loaded),
        canReleaseToDelivery: Boolean(progressRaw.can_release_to_delivery),
      },
      event: floorEventFromApi(raw.event),
    };
  }

  // --- Physical part & unit execution (OC-030..OC-034 / #301) ---

  /**
   * Raw assembly readiness payload returned by the part-executions endpoints.
   * Mirrors domain AssemblyReadiness (snake_case over the wire).
   */
  async getPartExecutions(projectId: string): Promise<{
    partInstances: readonly PartInstance[];
    moduleUnits: readonly ModuleUnitExecution[];
    assemblyReadiness: readonly Record<string, unknown>[];
  }> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/part-executions`, {
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to get part executions: ${res.status} ${text}`);
    }
    const raw = (await res.json()) as Record<string, unknown>;
    const partsRaw = Array.isArray(raw.part_instances) ? raw.part_instances : [];
    const unitsRaw = Array.isArray(raw.module_units) ? raw.module_units : [];
    const readinessRaw = Array.isArray(raw.assembly_readiness) ? raw.assembly_readiness : [];
    return {
      partInstances: partsRaw.map((p) => partInstanceFromApi(p as Record<string, unknown>)),
      moduleUnits: unitsRaw.map((u) => moduleUnitFromApi(u as Record<string, unknown>)),
      assemblyReadiness: readinessRaw as Record<string, unknown>[],
    };
  }

  async advancePartOperation(
    projectId: string,
    partId: string,
    payload: {
      /** Station advance: the explicit operation to complete. Omit it to let
       * the server complete the piece's CURRENT operation (scanner mode). */
      operationType?: PartOperationType;
      advance?: boolean;
      operatorName?: string;
      machineId?: string;
      notes?: string;
      source?: string;
    },
  ): Promise<{ part: PartInstance; assemblyReadiness?: Record<string, unknown> }> {
    return this.postPartExecution(
      `/projects/${projectId}/parts/${encodeURIComponent(partId)}/advance`,
      {
        operation_type: payload.operationType,
        advance: payload.advance ?? payload.operationType === undefined,
        operator_name: payload.operatorName,
        machine_id: payload.machineId,
        notes: payload.notes,
        source: payload.source,
      },
    );
  }

  async advanceModuleUnit(
    projectId: string,
    unitId: string,
    payload: {
      targetStatus?: ModuleUnitStatus;
      advance?: boolean;
      notes?: string;
      source?: string;
      /** Bulto count recorded when the unit enters `packaged`. */
      packageCount?: number;
    },
  ): Promise<{
    unit: ModuleUnitExecution;
    nextStatus: string;
    assemblyReadiness?: Record<string, unknown>;
  }> {
    return this.postPartExecution(
      `/projects/${projectId}/units/${encodeURIComponent(unitId)}/advance`,
      {
        target_status: payload.targetStatus,
        advance: payload.advance,
        notes: payload.notes,
        source: payload.source,
        package_count: payload.packageCount,
      },
    );
  }

  async assemblyOverride(
    projectId: string,
    unitId: string,
    reason: string,
  ): Promise<{ unit: ModuleUnitExecution }> {
    return this.postPartExecution(
      `/projects/${projectId}/units/${encodeURIComponent(unitId)}/assembly-override`,
      { reason },
    );
  }

  async reworkPart(
    projectId: string,
    partId: string,
    payload: {
      action: 'rework' | 'refabricate';
      reason: string;
      targetOperation?: PartOperationType;
      /** OC-061 job costing: affected material cost and labor minutes. */
      materialCost?: number;
      laborMinutes?: number;
    },
  ): Promise<{ part: PartInstance }> {
    return this.postPartExecution(
      `/projects/${projectId}/parts/${encodeURIComponent(partId)}/rework`,
      {
        action: payload.action,
        reason: payload.reason,
        target_operation: payload.targetOperation,
        material_cost: payload.materialCost,
        labor_minutes: payload.laborMinutes,
      },
    );
  }

  /**
   * Generate/replace the physical executions of a project (#301). Legacy
   * projects send the TS-derived instances (the server validates
   * lines/quantities/released revision). Canonical releases (#577) send EMPTY
   * arrays: the server derives the executions exclusively from the frozen
   * snapshot + schema-v2 routing program and returns them as the
   * authoritative readback. Refuses to discard floor progress without an
   * explicit supervisor force.
   */
  async generatePartExecutions(
    projectId: string,
    payload: {
      partInstances: readonly PartInstance[];
      moduleUnits: readonly ModuleUnitExecution[];
      force?: boolean;
    },
  ): Promise<{
    partInstances: number;
    moduleUnits: number;
    forced: boolean;
    canonicalParts?: readonly PartInstance[];
    canonicalUnits?: readonly ModuleUnitExecution[];
  }> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/part-executions`, {
      method: 'PUT',
      headers: this.getHeaders(),
      body: JSON.stringify({
        part_instances: payload.partInstances.map(partInstanceToApi),
        module_units: payload.moduleUnits.map(moduleUnitToApi),
        force: payload.force,
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Generate part executions failed: ${res.status} ${text}`);
    }
    const raw = (await res.json()) as Record<string, unknown>;
    const canonicalParts = partInstancesFromApi(raw.part_instances);
    const canonicalUnits = moduleUnitsFromApi(raw.module_units);
    return {
      partInstances: Array.isArray(canonicalParts) ? canonicalParts.length : 0,
      moduleUnits: Array.isArray(canonicalUnits) ? canonicalUnits.length : 0,
      forced: raw.forced === true,
      canonicalParts: Array.isArray(canonicalParts) && canonicalParts.length > 0 ? canonicalParts : undefined,
      canonicalUnits: Array.isArray(canonicalUnits) && canonicalUnits.length > 0 ? canonicalUnits : undefined,
    };
  }

  // --- Installation job (OC-070..OC-074) ---

  /** Parse the derived installation view shared by GET/PUT/closeout. */
  private parseInstallationView(raw: Record<string, unknown>): InstallationView {
    const unitsRaw = (raw.units ?? {}) as Record<string, unknown>;
    return {
      installation: installationJobFromApi(raw.installation) ?? null,
      jobStatus: (String(raw.job_status ?? 'planned')) as InstallationView['jobStatus'],
      units: {
        mode: String(unitsRaw.mode ?? 'none'),
        installed: Number(unitsRaw.installed ?? 0),
        total: Number(unitsRaw.total ?? 0),
      },
      closeoutChecks: closeoutChecksFromApi(raw.closeout_checks ?? raw.closeoutChecks),
      closeoutReady: Boolean(raw.closeout_ready ?? raw.closeoutReady),
    };
  }

  async getInstallation(projectId: string): Promise<InstallationView> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/installation`, {
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to get installation: ${res.status} ${text}`);
    }
    return this.parseInstallationView((await res.json()) as Record<string, unknown>);
  }

  async saveInstallation(
    projectId: string,
    job: InstallationJob,
  ): Promise<InstallationView & { eventsAppended: number }> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/installation`, {
      method: 'PUT',
      headers: this.getHeaders(),
      body: JSON.stringify(installationJobToApi(job)),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Save installation failed: ${res.status} ${text}`);
    }
    const raw = (await res.json()) as Record<string, unknown>;
    return {
      ...this.parseInstallationView(raw),
      eventsAppended: Number(raw.events_appended ?? raw.eventsAppended ?? 0),
    };
  }

  async installationCloseout(
    projectId: string,
    payload: {
      action: 'complete_installation' | 'sign_off' | 'close';
      signedOffBy?: string;
      notes?: string;
      photoIds?: readonly string[];
    },
  ): Promise<{ installation: InstallationJob; closeout?: ClientCloseout } & InstallationView> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/installation/closeout`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify({
        action: payload.action,
        signed_off_by: payload.signedOffBy,
        notes: payload.notes,
        photo_ids: payload.photoIds,
      }),
    });
    const raw = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const checks: readonly InstallationCloseoutCheck[] = closeoutChecksFromApi(
        raw.closeout_checks ?? raw.closeoutChecks,
      );
      if (res.status === 409 && checks.length > 0) {
        throw new CloseoutGateError(checks, String(raw.error ?? 'gates de cierre pendientes'));
      }
      throw new Error(`Installation closeout failed: ${res.status} ${JSON.stringify(raw)}`);
    }
    const view = this.parseInstallationView(raw);
    const installation =
      installationJobFromApi(raw.installation) ??
      view.installation ??
      (() => {
        throw new Error('Installation closeout failed: respuesta sin installation');
      })();
    return {
      ...view,
      installation,
      closeout: installation.closeout,
    };
  }


  /** Shared POST + parse for the part-executions endpoints. */
  private async postPartExecution<T>(path: string, body: Record<string, unknown>): Promise<T> {
    const res = await this.fetch(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(apiActionableErrorMessage(res.status, text));
    }
    const raw = (await res.json()) as Record<string, unknown>;
    const part = raw.part ? partInstanceFromApi(raw.part as Record<string, unknown>) : undefined;
    const unit = raw.unit ? moduleUnitFromApi(raw.unit as Record<string, unknown>) : undefined;
    return {
      ...(part ? { part } : {}),
      ...(unit ? { unit } : {}),
      ...(raw.next_status !== undefined ? { nextStatus: String(raw.next_status ?? '') } : {}),
      ...(raw.assembly_readiness !== undefined && raw.assembly_readiness !== null
        ? { assemblyReadiness: raw.assembly_readiness as Record<string, unknown> }
        : {}),
    } as T;
  }

  async getProjectLoadingStatus(projectId: string): Promise<{
    projectId: string;
    projectName: string;
    loadingProgress: LoadingProgress;
  }> {
    const res = await this.fetch(
      `${this.baseUrl}/projects/${projectId}/loading-status`,
      {
        headers: this.getHeaders(),
      },
    );
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to get loading status: ${res.status} ${text}`);
    }
    const raw = (await res.json()) as Record<string, unknown>;
    const progressRaw = (raw.loading_progress ?? {}) as Record<string, unknown>;
    return {
      projectId: String(raw.project_id ?? ''),
      projectName: String(raw.project_name ?? ''),
      loadingProgress: {
        totalUnits: Number(progressRaw.total_packages ?? 0),
        loadedUnits: Number(progressRaw.loaded_packages ?? 0),
        percentage: Number(progressRaw.loading_percentage ?? 0),
        isComplete: Boolean(progressRaw.all_loaded),
        totalPackages: Number(progressRaw.total_packages ?? 0),
        packagedPackages: Number(progressRaw.packaged_packages ?? 0),
        loadedPackages: Number(progressRaw.loaded_packages ?? 0),
        installedPackages: Number(progressRaw.installed_packages ?? 0),
        packagingPercentage: Number(progressRaw.packaging_percentage ?? 0),
        loadingPercentage: Number(progressRaw.loading_percentage ?? 0),
        allPackaged: Boolean(progressRaw.all_packaged),
        allLoaded: Boolean(progressRaw.all_loaded),
        canReleaseToDelivery: Boolean(progressRaw.can_release_to_delivery),
      },
    };
  }

  async setProjectItemFloorStatus(
    projectId: string,
    itemId: string,
    status?: ItemFloorStatus,
  ): Promise<{
    projectId: string;
    itemId: string;
    floorStatus: ItemFloorStatus;
    nextStatus: string;
    event?: FloorStatusEvent | null;
  }> {
    const res = await this.fetch(
      `${this.baseUrl}/projects/${projectId}/items/${itemId}/floor-status`,
      {
        method: 'PATCH',
        headers: this.getHeaders(),
        body: JSON.stringify({ status }),
      },
    );
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(apiActionableErrorMessage(res.status, text));
    }
    const raw = (await res.json()) as Record<string, unknown>;
    return {
      projectId: String(raw.project_id ?? ''),
      itemId: String(raw.item_id ?? ''),
      floorStatus: (raw.floor_status as ItemFloorStatus) ?? 'pending',
      nextStatus: String(raw.next_status ?? ''),
      event: floorEventFromApi(raw.event),
    };
  }

  async listFloorEvents(
    projectId: string,
  ): Promise<readonly FloorStatusEvent[]> {
    const res = await this.fetch(
      `${this.baseUrl}/projects/${projectId}/floor-events`,
      { headers: this.getHeaders() },
    );
    if (!res.ok) {
      if (res.status === 404) return [];
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to list floor events: ${res.status} ${text}`);
    }
    const raw = (await res.json()) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw
      .map((e) => floorEventFromApi(e as Record<string, unknown>))
      .filter((e): e is FloorStatusEvent => e !== null);
  }

  // --- Warranty Desk & Post-Sale (CRM Phase 3) ---

  async getWarrantyTickets(filter?: {
    projectId?: string;
    customerId?: string;
    status?: string;
  }): Promise<readonly WarrantyTicket[]> {
    const params = new URLSearchParams();
    if (filter?.projectId) params.set('project_id', filter.projectId);
    if (filter?.customerId) params.set('customer_id', filter.customerId);
    if (filter?.status) params.set('status', filter.status);

    const query = params.toString() ? `?${params.toString()}` : '';
    const res = await this.fetch(`${this.baseUrl}/warranties${query}`, {
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      if (res.status === 404) return [];
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to list warranty tickets: ${res.status} ${text}`);
    }
    const raw = await res.json();
    if (!Array.isArray(raw)) return [];
    return raw.map((t) => warrantyTicketFromApi(t as Record<string, unknown>));
  }

  async getWarrantyTicket(ticketId: string): Promise<WarrantyTicket | null> {
    const res = await this.fetch(`${this.baseUrl}/warranties/${ticketId}`, {
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      if (res.status === 404) return null;
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to get warranty ticket: ${res.status} ${text}`);
    }
    const raw = await res.json();
    return warrantyTicketFromApi(raw as Record<string, unknown>);
  }

  async createWarrantyTicket(
    ticket: Partial<WarrantyTicket> & Pick<WarrantyTicket, 'projectId' | 'title'>,
  ): Promise<WarrantyTicket> {
    const res = await this.fetch(`${this.baseUrl}/warranties`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify({
        id: ticket.id,
        ticket_number: ticket.ticketNumber,
        project_id: ticket.projectId,
        customer_id: ticket.customerId,
        title: ticket.title,
        description: ticket.description,
        category: ticket.category,
        priority: ticket.priority,
        status: ticket.status,
        assigned_technician_id: ticket.assignedTechnicianId,
        scheduled_date: ticket.scheduledDate,
        refabrication_pieces: ticket.refabricationPieces,
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to create warranty ticket: ${res.status} ${text}`);
    }
    const raw = await res.json();
    return warrantyTicketFromApi(raw as Record<string, unknown>);
  }

  async updateWarrantyTicket(
    ticketId: string,
    updates: Partial<WarrantyTicket>,
  ): Promise<WarrantyTicket> {
    const res = await this.fetch(`${this.baseUrl}/warranties/${ticketId}`, {
      method: 'PATCH',
      headers: this.getHeaders(),
      body: JSON.stringify({
        title: updates.title,
        description: updates.description,
        category: updates.category,
        priority: updates.priority,
        status: updates.status,
        assigned_technician_id: updates.assignedTechnicianId,
        scheduled_date: updates.scheduledDate,
        resolved_at: updates.resolvedAt,
        resolution_notes: updates.resolutionNotes,
        refabrication_pieces: updates.refabricationPieces,
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to update warranty ticket: ${res.status} ${text}`);
    }
    const raw = await res.json();
    return warrantyTicketFromApi(raw as Record<string, unknown>);
  }

  async deleteWarrantyTicket(ticketId: string): Promise<void> {
    const res = await this.fetch(`${this.baseUrl}/warranties/${ticketId}`, {
      method: 'DELETE',
      headers: this.getHeaders(),
    });
    if (!res.ok && res.status !== 404) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to delete warranty ticket: ${res.status} ${text}`);
    }
  }

  async uploadWarrantyTicketPhoto(
    ticketId: string,
    file: File | Blob,
    data?: { kind?: WarrantyPhotoKind; caption?: string },
  ): Promise<WarrantyTicketPhoto> {
    const formData = new FormData();
    formData.append('file', file);
    if (data?.kind) formData.append('kind', data.kind);
    if (data?.caption) formData.append('caption', data.caption);

    const headers = this.getHeaders();
    delete headers['Content-Type'];

    const res = await this.fetch(`${this.baseUrl}/warranties/${ticketId}/photos`, {
      method: 'POST',
      headers,
      body: formData,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to upload warranty photo: ${res.status} ${text}`);
    }
    const raw = await res.json();
    return warrantyTicketPhotoFromApi(raw as Record<string, unknown>);
  }

  async createWarrantyTicketPhoto(photo: {
    ticketId: string;
    url: string;
    kind?: WarrantyPhotoKind;
    caption?: string;
  }): Promise<WarrantyTicketPhoto> {
    const res = await this.fetch(`${this.baseUrl}/warranties/${photo.ticketId}/photos`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify({
        kind: photo.kind,
        url: photo.url,
        caption: photo.caption,
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to create warranty photo: ${res.status} ${text}`);
    }
    const raw = await res.json();
    return warrantyTicketPhotoFromApi(raw as Record<string, unknown>);
  }

  async deleteWarrantyTicketPhoto(ticketId: string, photoId: string): Promise<void> {
    const res = await this.fetch(`${this.baseUrl}/warranties/${ticketId}/photos/${photoId}`, {
      method: 'DELETE',
      headers: this.getHeaders(),
    });
    if (!res.ok && res.status !== 404) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to delete warranty photo: ${res.status} ${text}`);
    }
  }

  // ─── Production Activity Tracking (gerente_produccion) ──────────────────────

  async getProductionDashboard(): Promise<{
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
  }> {
    const res = await this.fetch(`${this.baseUrl}/production/dashboard`, {
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to fetch production dashboard: ${res.status} ${text}`);
    }
    const data = await res.json() as { metrics: Record<string, unknown> };
    return dashboardMetricsFromApi(data.metrics ?? {});
  }

  async getProductionActiveJobs(): Promise<Array<{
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
  }>> {
    const res = await this.fetch(`${this.baseUrl}/production/active`, {
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to fetch active jobs: ${res.status} ${text}`);
    }
    const data = await res.json() as { jobs: readonly Record<string, unknown>[] };
    return (data.jobs ?? []).map(activeJobFromApi);
  }

  async claimProductionActivity(payload: {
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
  }> {
    const res = await this.fetch(`${this.baseUrl}/production/activity/claim`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify({
        project_id: payload.projectId,
        item_id: payload.itemId,
        sector: payload.sector,
        machine_id: payload.machineId,
        machine_name: payload.machineName,
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to claim activity: ${res.status} ${text}`);
    }
    const raw = await res.json() as { activity: Record<string, unknown> };
    return claimedProductionActivityFromApi(raw.activity);
  }

  async finishProductionActivity(activityId: string, payload: { piecesCount: number; notes?: string }): Promise<{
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
  }> {
    const res = await this.fetch(`${this.baseUrl}/production/activity/finish/${activityId}`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to finish activity: ${res.status} ${text}`);
    }
    const raw = await res.json() as { activity: Record<string, unknown> };
    return raw.activity as ReturnType<typeof this.finishProductionActivity> extends Promise<infer R> ? R : never;
  }

  async reportProductionDamage(payload: {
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
  }> {
    const res = await this.fetch(`${this.baseUrl}/production/activity/damage`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to report damage: ${res.status} ${text}`);
    }
    const raw = await res.json() as { report: Record<string, unknown> };
    return raw.report as ReturnType<typeof this.reportProductionDamage> extends Promise<infer R> ? R : never;
  }

  async resolveProductionDamage(damageId: string): Promise<void> {
    const res = await this.fetch(`${this.baseUrl}/production/damage/${damageId}/resolve`, {
      method: 'PATCH',
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to resolve damage: ${res.status} ${text}`);
    }
  }

  async getMySectors(): Promise<Array<{
    userId: string;
    sector: string;
    subSector?: string;
  }>> {
    const res = await this.fetch(`${this.baseUrl}/me/sectors`, {
      method: 'GET',
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to get my sectors: ${res.status} ${text}`);
    }
    const raw = await res.json();
    if (!Array.isArray(raw)) return [];
    return (raw as Array<Record<string, unknown>>).map((s) => ({
      userId: (s.user_id as string) ?? '',
      sector: s.sector as string,
      subSector: (s.sub_sector as string) || undefined,
    }));
  }

  async getOperatorsBySector(sector: string): Promise<Array<{
    id: string;
    name: string;
    email: string;
  }>> {
    const res = await this.fetch(`${this.baseUrl}/production/operators?sector=${encodeURIComponent(sector)}`, {
      method: 'GET',
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to get operators by sector: ${res.status} ${text}`);
    }
    const raw = await res.json();
    return (raw as Array<Record<string, unknown>>).map((u) => ({
      id: u.id as string,
      name: u.name as string,
      email: u.email as string,
    }));
  }

  // --- Compras / Almacén picking (Fase 3) ---

  async listPickingStates(): Promise<readonly ProjectPickingState[]> {
    const res = await this.fetch(`${this.baseUrl}/picking`, {
      method: 'GET',
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      if (res.status === 404) return [];
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to list picking states: ${res.status} ${text}`);
    }
    const raw = await res.json();
    if (!Array.isArray(raw)) return [];
    return raw
      .map((r) => pickingStateFromApi(r as Record<string, unknown>))
      .filter((p): p is ProjectPickingState => Boolean(p.projectId));
  }

  async dispatchPicking(command: PickingDispatchCommand): Promise<PickingCommandResult> {
    const body: PickingDispatchRequest = {
      project_id: command.projectId,
      material: command.material,
      ...('productionReleaseId' in command
        ? { production_release_id: command.productionReleaseId }
        : { lines: command.lines.map((l) => ({ material_id: l.materialId, quantity: l.quantity })) }),
    };
    return this.pickingCommand('dispatch', body);
  }

  async revertPicking(command: {
    projectId: string;
    material: PickingMaterial;
  }): Promise<PickingCommandResult> {
    return this.pickingCommand('revert', { project_id: command.projectId, material: command.material });
  }

  private async pickingCommand(action: 'dispatch' | 'revert', body: unknown): Promise<PickingCommandResult> {
    const res = await this.fetch(`${this.baseUrl}/picking/${action}`, {
      method: 'POST',
      headers: { ...this.getHeaders(), 'Idempotency-Key': newIdempotencyKey() },
      body: JSON.stringify(body),
    });
    const raw = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      // The operator reads this one: show the server's reason, not the JSON.
      throw new Error(typeof raw.message === 'string' && raw.message ? raw.message : 'No se pudo completar el despacho');
    }
    return {
      picking: pickingStateFromApi((raw.picking ?? {}) as Record<string, unknown>),
      untrackedMaterialIds: Array.isArray(raw.untracked_material_ids) ? raw.untracked_material_ids.map(String) : [],
      planning: materialPlanningFromApi(raw.planning),
    };
  }

  // --- Compras / Almacén stock (Fase 3b) ---

  async getStock(): Promise<readonly MaterialStock[]> {
    const res = await this.fetch(`${this.baseUrl}/stock`, {
      method: 'GET',
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      if (res.status === 404) return [];
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to get stock: ${res.status} ${text}`);
    }
    const raw = await res.json();
    if (!Array.isArray(raw)) return [];
    return raw
      .map((r) => stockFromApi(r as Record<string, unknown>))
      .filter((s): s is MaterialStock => Boolean(s.materialId));
  }

  async upsertStockMin(stock: {
    kind: StockMaterialKind;
    materialId: string;
    minStock: number;
  }): Promise<MaterialStock> {
    const res = await this.fetch(`${this.baseUrl}/stock`, {
      method: 'PUT',
      headers: this.getHeaders(),
      body: JSON.stringify({
        kind: stock.kind,
        material_id: stock.materialId,
        min_stock: stock.minStock,
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to set stock minimum: ${res.status} ${text}`);
    }
    const raw = await res.json();
    return stockFromApi(raw as Record<string, unknown>);
  }

  async recordStockMovement(payload: {
    kind: StockMaterialKind;
    materialId: string;
    type: StockMovementType;
    quantity: number;
    projectId?: string;
    note?: string;
    idempotencyKey?: string;
  }): Promise<StockMovement> {
    const res = await this.fetch(`${this.baseUrl}/stock/movements`, {
      method: 'POST',
      headers: { ...this.getHeaders(), 'Idempotency-Key': payload.idempotencyKey ?? newIdempotencyKey() },
      body: JSON.stringify({
        kind: payload.kind,
        material_id: payload.materialId,
        type: payload.type,
        quantity: payload.quantity,
        project_id: payload.projectId ?? '',
        note: payload.note ?? '',
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to record stock movement: ${res.status} ${text}`);
    }
    const raw = await res.json();
    return stockMovementFromApi(raw as Record<string, unknown>);
  }

  async listStockMovements(filter?: {
    kind?: StockMaterialKind;
    materialId?: string;
    projectId?: string;
    limit?: number;
  }): Promise<readonly StockMovement[]> {
    const params = new URLSearchParams();
    if (filter?.kind) params.set('kind', filter.kind);
    if (filter?.materialId) params.set('material_id', filter.materialId);
    if (filter?.projectId) params.set('project_id', filter.projectId);
    if (filter?.limit) params.set('limit', String(filter.limit));
    const query = params.toString() ? `?${params.toString()}` : '';
    const res = await this.fetch(`${this.baseUrl}/stock/movements${query}`, {
      method: 'GET',
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      if (res.status === 404) return [];
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to list stock movements: ${res.status} ${text}`);
    }
    const raw = await res.json();
    if (!Array.isArray(raw)) return [];
    return raw
      .map((m) => stockMovementFromApi(m as Record<string, unknown>))
      .filter((m): m is StockMovement => Boolean(m.id));
  }

  // --- Compras / Almacén proveedores + órdenes de compra (Fase 3c) ---

  async listSuppliers(): Promise<readonly Supplier[]> {
    const res = await this.fetch(`${this.baseUrl}/suppliers`, {
      method: 'GET',
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      if (res.status === 404) return [];
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to list suppliers: ${res.status} ${text}`);
    }
    const raw = await res.json();
    if (!Array.isArray(raw)) return [];
    return raw
      .map((r) => supplierFromApi(r as Record<string, unknown>))
      .filter((s): s is Supplier => Boolean(s.id));
  }

  async createSupplier(supplier: {
    id: string;
    name: string;
    contactName?: string;
    email?: string;
    phone?: string;
    notes?: string;
    active?: boolean;
  }): Promise<Supplier> {
    const res = await this.fetch(`${this.baseUrl}/suppliers`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify(supplierToApi(supplier)),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to create supplier: ${res.status} ${text}`);
    }
    const raw = await res.json();
    return supplierFromApi(raw as Record<string, unknown>);
  }

  async updateSupplier(supplier: {
    id: string;
    name: string;
    contactName?: string;
    email?: string;
    phone?: string;
    notes?: string;
    active?: boolean;
  }): Promise<Supplier> {
    const res = await this.fetch(`${this.baseUrl}/suppliers/${supplier.id}`, {
      method: 'PUT',
      headers: this.getHeaders(),
      body: JSON.stringify(supplierToApi(supplier)),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to update supplier: ${res.status} ${text}`);
    }
    const raw = await res.json();
    return supplierFromApi(raw as Record<string, unknown>);
  }

  async deactivateSupplier(id: string): Promise<void> {
    const res = await this.fetch(`${this.baseUrl}/suppliers/${id}`, {
      method: 'DELETE',
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to deactivate supplier: ${res.status} ${text}`);
    }
  }

  async listPurchaseOrders(): Promise<readonly PurchaseOrder[]> {
    const res = await this.fetch(`${this.baseUrl}/purchase-orders`, {
      method: 'GET',
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      if (res.status === 404) return [];
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to list purchase orders: ${res.status} ${text}`);
    }
    const raw = await res.json();
    if (!Array.isArray(raw)) return [];
    return raw
      .map((r) => purchaseOrderFromApi(r as Record<string, unknown>))
      .filter((p): p is PurchaseOrder => Boolean(p.id));
  }

  async getPurchaseOrder(id: string): Promise<PurchaseOrder | null> {
    const res = await this.fetch(`${this.baseUrl}/purchase-orders/${id}`, {
      method: 'GET',
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      if (res.status === 404) return null;
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to get purchase order: ${res.status} ${text}`);
    }
    const raw = await res.json();
    return purchaseOrderFromApi(raw as Record<string, unknown>);
  }

  async createPurchaseOrder(po: {
    id: string;
    supplierId: string;
    notes?: string;
    requiredBy?: string;
    expectedAt?: string;
    items: readonly {
      kind: StockMaterialKind;
      materialId: string;
      quantity: number;
      unitCost?: number;
      allocatedProjectId?: string;
    }[];
  }): Promise<PurchaseOrder> {
    const res = await this.fetch(`${this.baseUrl}/purchase-orders`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify({
        id: po.id,
        supplier_id: po.supplierId,
        notes: po.notes ?? '',
        ...(po.requiredBy ? { required_by: po.requiredBy } : {}),
        ...(po.expectedAt ? { expected_at: po.expectedAt } : {}),
        items: po.items.map(poItemToApi),
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to create purchase order: ${res.status} ${text}`);
    }
    const raw = await res.json();
    return purchaseOrderFromApi(raw as Record<string, unknown>);
  }

  async updatePurchaseOrder(po: {
    id: string;
    supplierId: string;
    notes?: string;
    requiredBy?: string;
    expectedAt?: string;
    items: readonly {
      kind: StockMaterialKind;
      materialId: string;
      quantity: number;
      unitCost?: number;
      allocatedProjectId?: string;
    }[];
  }): Promise<PurchaseOrder> {
    const res = await this.fetch(`${this.baseUrl}/purchase-orders/${po.id}`, {
      method: 'PUT',
      headers: this.getHeaders(),
      body: JSON.stringify({
        supplier_id: po.supplierId,
        notes: po.notes ?? '',
        ...(po.requiredBy ? { required_by: po.requiredBy } : {}),
        ...(po.expectedAt ? { expected_at: po.expectedAt } : {}),
        items: po.items.map(poItemToApi),
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to update purchase order: ${res.status} ${text}`);
    }
    const raw = await res.json();
    return purchaseOrderFromApi(raw as Record<string, unknown>);
  }

  async emitPurchaseOrder(id: string): Promise<PurchaseOrder> {
    const res = await this.fetch(`${this.baseUrl}/purchase-orders/${id}/emit`, {
      method: 'POST',
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to emit purchase order: ${res.status} ${text}`);
    }
    const raw = await res.json();
    return purchaseOrderFromApi(raw as Record<string, unknown>);
  }

  async cancelPurchaseOrder(id: string): Promise<PurchaseOrder> {
    const res = await this.fetch(`${this.baseUrl}/purchase-orders/${id}/cancel`, {
      method: 'POST',
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to cancel purchase order: ${res.status} ${text}`);
    }
    const raw = await res.json();
    return purchaseOrderFromApi(raw as Record<string, unknown>);
  }

  async receivePurchaseOrder(
    id: string,
    lines: readonly { kind: StockMaterialKind; materialId: string; quantity: number }[],
    idempotencyKey?: string,
  ): Promise<PurchaseOrder> {
    const res = await this.fetch(`${this.baseUrl}/purchase-orders/${id}/receive`, {
      method: 'POST',
      headers: { ...this.getHeaders(), 'Idempotency-Key': idempotencyKey ?? newIdempotencyKey() },
      body: JSON.stringify({ lines: lines.map(poItemToApi) }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to receive purchase order: ${res.status} ${text}`);
    }
    const raw = await res.json();
    return purchaseOrderFromApi(raw as Record<string, unknown>);
  }

  // ─── Material planning (OC-050..OC-054) ─────────────────────────────────────

  private parseMaterialPlanningView(raw: Record<string, unknown>): MaterialPlanningView {
    return {
      planning: materialPlanningFromApi(raw.planning) ?? null,
      coverage: materialCoverageFromApi(raw.coverage),
      availability: materialAvailabilityFromApi(raw.availability),
      releaseChecks: releaseChecksFromApi(raw.release_checks ?? raw.releaseChecks),
      releaseReady: Boolean(raw.release_ready ?? raw.releaseReady),
      released: Boolean(raw.released),
      eventsAppended: Number(raw.events_appended ?? raw.eventsAppended ?? 0) || undefined,
    };
  }

  async getMaterialPlanning(projectId: string): Promise<MaterialPlanningView> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/materials`, {
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to get material planning: ${res.status} ${text}`);
    }
    return this.parseMaterialPlanningView((await res.json()) as Record<string, unknown>);
  }

  async deriveMaterialRequirements(
    projectId: string,
    lines: readonly MaterialRequirementLine[],
    opts?: { readonly productionReleaseId?: string },
  ): Promise<MaterialPlanningView> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/materials/derive`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify({
        ...(opts?.productionReleaseId ? { production_release_id: opts.productionReleaseId } : {}),
        lines: lines.map((l) => ({ kind: l.kind, material_id: l.materialId, quantity: l.quantity })),
      }),
    });
    if (!res.ok) {
      throw this.apiErrorFromPayload(res.status, await res.json().catch(() => null), 'No se pudieron calcular los materiales');
    }
    return this.parseMaterialPlanningView((await res.json()) as Record<string, unknown>);
  }

  /**
   * #577 / OPS-DT-1 — the EXACT canonical release context an operational
   * derivation runs against: the explicitly selected ProductionRelease and its
   * immutable DesignRevision snapshot items it pins. Served through the
   * generated OpenAPI client (getProjectProductionRelease +
   * getDesignRevision), never a handwritten fetch or an implicit latest.
   */
  async getReleaseBomContext(projectId: string, releaseId: string): Promise<ReleaseBomContextView> {
    const client = new GraneteApiClient(this.baseUrl, this.injectedFetch ?? globalThis.fetch);
    const token = this.getAccessToken?.() ?? '';
    const release = await client.getProjectProductionRelease(token, projectId, releaseId);
    if (release.id !== releaseId || release.project_id !== projectId || !release.design_id) {
      throw new Error('La liberación no corresponde al contexto solicitado');
    }
    const revision = await client.getDesignRevision(token, release.design_id, release.design_revision_id);
    if (revision.id !== release.design_revision_id) {
      throw new Error('El diseño no corresponde a la revisión liberada');
    }
    const items: ReleaseBomItem[] = revision.items.map((item) => {
      if (!item.furniture_definition_id) {
        throw new Error('La revisión liberada contiene un mueble sin definición');
      }
      return {
        furnitureInstanceId: item.furniture_instance_id,
        furnitureDefinitionId: item.furniture_definition_id,
        parameters: item.parameters ?? {},
        materialChoices: item.material_choices ?? {},
      };
    });
    return { release, items };
  }

  async reserveMaterials(
    projectId: string,
    lines?: readonly { kind: StockMaterialKind; materialId: string; quantity: number }[],
    opts?: { readonly productionReleaseId?: string },
  ): Promise<MaterialPlanningView> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/materials/reserve`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify({
        production_release_id: opts?.productionReleaseId,
        lines: (lines ?? []).map((l) => ({ kind: l.kind, material_id: l.materialId, quantity: l.quantity })),
      } satisfies ReserveMaterialsRequest),
    });
    if (!res.ok) {
      throw this.apiErrorFromPayload(res.status, await res.json().catch(() => null), 'No se pudo reservar el material');
    }
    return this.parseMaterialPlanningView((await res.json()) as Record<string, unknown>);
  }

  async releaseMaterials(projectId: string, overrideReason?: string, opts?: { readonly productionReleaseId?: string }): Promise<MaterialPlanningView> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/materials/release`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify({ override_reason: overrideReason, production_release_id: opts?.productionReleaseId } satisfies ReleaseMaterialsRequest),
    });
    if (res.status === 409) {
      const raw = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      throw new MaterialsReleaseGateError(
        releaseChecksFromApi(raw.release_checks ?? raw.releaseChecks),
        String(raw.error ?? 'la liberación de material requiere evidencia completa'),
      );
    }
    if (!res.ok) {
      throw this.apiErrorFromPayload(res.status, await res.json().catch(() => null), 'No se pudo liberar el material');
    }
    return this.parseMaterialPlanningView((await res.json()) as Record<string, unknown>);
  }

  // ─── Quality job (OC-060..OC-062) ────────────────────────────────────────────

  private parseQualityView(raw: Record<string, unknown>): QualityView {
    const costRaw = (raw.rework_cost ?? {}) as Record<string, unknown>;
    const gates = Array.isArray(raw.unit_gates ?? raw.unitGates)
      ? ((raw.unit_gates ?? raw.unitGates) as readonly Record<string, unknown>[])
      : [];
    return {
      quality: qualityJobFromApi(raw.quality) ?? null,
      openIssues: Number(raw.open_issues ?? raw.openIssues ?? 0),
      reworkCost: {
        materialCost: Number(costRaw.material_cost ?? costRaw.materialCost ?? 0),
        laborMinutes: Number(costRaw.labor_minutes ?? costRaw.laborMinutes ?? 0),
      },
      unitGates: gates.map((g) => {
        const gate = (g.gate ?? {}) as Record<string, unknown>;
        return {
          unitId: String(g.unit_id ?? g.unitId ?? ''),
          status: String(g.status ?? ''),
          gate: { ready: Boolean(gate.ready), overridden: Boolean(gate.overridden) },
        };
      }),
      eventsAppended: Number(raw.events_appended ?? raw.eventsAppended ?? 0) || undefined,
    };
  }

  async getQuality(projectId: string): Promise<QualityView> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/quality`, {
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to get quality: ${res.status} ${text}`);
    }
    return this.parseQualityView((await res.json()) as Record<string, unknown>);
  }

  async reportQualityIssue(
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
  ): Promise<QualityView> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/quality/issue`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify({
        description: payload.description,
        category: payload.category,
        ...(payload.projectItemId ? { project_item_id: payload.projectItemId } : {}),
        ...(payload.partInstanceId ? { part_instance_id: payload.partInstanceId } : {}),
        ...(payload.moduleUnitId ? { module_unit_id: payload.moduleUnitId } : {}),
        ...(payload.station ? { station: payload.station } : {}),
        ...(payload.notes ? { notes: payload.notes } : {}),
        ...(payload.photoIds?.length ? { photo_ids: payload.photoIds } : {}),
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to report quality issue: ${res.status} ${text}`);
    }
    return this.parseQualityView((await res.json()) as Record<string, unknown>);
  }

  async transitionQualityIssue(
    projectId: string,
    issueId: string,
    toStatus: QualityIssueStatus,
    notes?: string,
  ): Promise<QualityView> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/quality/issue/${issueId}/transition`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify({ to_status: toStatus, ...(notes ? { notes } : {}) }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to transition quality issue: ${res.status} ${text}`);
    }
    return this.parseQualityView((await res.json()) as Record<string, unknown>);
  }

  async recordQualityRework(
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
  ): Promise<QualityView> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/quality/rework`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify({
        issue_id: payload.issueId,
        action: payload.action,
        ...(payload.reason ? { reason: payload.reason } : {}),
        ...(payload.partInstanceId ? { part_instance_id: payload.partInstanceId } : {}),
        ...(payload.targetOperation ? { target_operation: payload.targetOperation } : {}),
        ...(payload.materialCost !== undefined ? { material_cost: payload.materialCost } : {}),
        ...(payload.laborMinutes !== undefined ? { labor_minutes: payload.laborMinutes } : {}),
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to record rework: ${res.status} ${text}`);
    }
    return this.parseQualityView((await res.json()) as Record<string, unknown>);
  }

  async recordQualityUnitQc(
    projectId: string,
    unitId: string,
    checklist: readonly UnitQcChecklistItem[],
    notes?: string,
  ): Promise<QualityView> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/quality/qc/${unitId}`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify({
        checklist: checklist.map((c) => ({ code: c.code, passed: c.passed })),
        ...(notes ? { notes } : {}),
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to record unit QC: ${res.status} ${text}`);
    }
    return this.parseQualityView((await res.json()) as Record<string, unknown>);
  }

  async overrideQualityUnitQc(projectId: string, unitId: string, reason: string): Promise<QualityView> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/quality/qc/${unitId}/override`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify({ reason }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to override unit QC: ${res.status} ${text}`);
    }
    return this.parseQualityView((await res.json()) as Record<string, unknown>);
  }

  private parseJobCostingView(raw: Record<string, unknown>): JobCostingView {
    return {
      costing: jobCostingFromApi(raw.costing) ?? null,
      summary: jobCostSummaryFromApi(raw.summary),
      material: materialCostValuationFromApi(raw.material),
      eventsAppended: Number(raw.events_appended ?? raw.eventsAppended ?? 0) || undefined,
    };
  }

  async getJobCosting(projectId: string): Promise<JobCostingView> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/costing`, {
      headers: this.getHeaders(),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to get job costing: ${res.status} ${text}`);
    }
    return this.parseJobCostingView((await res.json()) as Record<string, unknown>);
  }

  async captureCostBaseline(projectId: string): Promise<JobCostingView> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/costing/baseline`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify({}),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to capture cost baseline: ${res.status} ${text}`);
    }
    return this.parseJobCostingView((await res.json()) as Record<string, unknown>);
  }

  async setCostingLaborRate(projectId: string, ratePerHour: number): Promise<JobCostingView> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/costing/labor-rate`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify({ rate_per_hour: ratePerHour }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to set labor rate: ${res.status} ${text}`);
    }
    return this.parseJobCostingView((await res.json()) as Record<string, unknown>);
  }

  async recordCostingTime(
    projectId: string,
    payload: { category: TimeEntry['category']; minutes: number; note?: string },
  ): Promise<JobCostingView> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/costing/time`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify({
        category: payload.category,
        minutes: payload.minutes,
        ...(payload.note ? { note: payload.note } : {}),
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to record costing time: ${res.status} ${text}`);
    }
    return this.parseJobCostingView((await res.json()) as Record<string, unknown>);
  }

  async voidCostingTime(projectId: string, entryId: string, reason?: string): Promise<JobCostingView> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/costing/time/${entryId}/void`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify({ ...(reason ? { reason } : {}) }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to void costing time: ${res.status} ${text}`);
    }
    return this.parseJobCostingView((await res.json()) as Record<string, unknown>);
  }

  async recordCostingOtherCost(
    projectId: string,
    payload: { kind: OtherActualCost['kind']; amount: number; vendor?: string; note?: string },
  ): Promise<JobCostingView> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/costing/other`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify({
        kind: payload.kind,
        amount: payload.amount,
        ...(payload.vendor ? { vendor: payload.vendor } : {}),
        ...(payload.note ? { note: payload.note } : {}),
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to record other cost: ${res.status} ${text}`);
    }
    return this.parseJobCostingView((await res.json()) as Record<string, unknown>);
  }

  async voidCostingOtherCost(projectId: string, costId: string, reason?: string): Promise<JobCostingView> {
    const res = await this.fetch(`${this.baseUrl}/projects/${projectId}/costing/other/${costId}/void`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify({ ...(reason ? { reason } : {}) }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to void other cost: ${res.status} ${text}`);
    }
    return this.parseJobCostingView((await res.json()) as Record<string, unknown>);
  }

  /* ── Structured site survey (OC-040/OC-041) ─────────────────────────────── */

  private parseSiteSurveyView(raw: Record<string, unknown>): SiteSurveyView {
    return {
      survey: siteSurveyFromApi(raw.survey) ?? null,
      blockers: surveyGateBlockersFromApi(raw.blockers),
      eventsAppended: Number(raw.events_appended ?? raw.eventsAppended ?? 0) || undefined,
    };
  }

  private async surveyRequest(
    path: string,
    method: string,
    failureLabel: string,
    body?: Record<string, unknown>,
  ): Promise<SiteSurveyView> {
    const res = await this.fetch(`${this.baseUrl}${path}`, {
      method,
      headers: this.getHeaders(),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Failed to ${failureLabel}: ${res.status} ${text}`);
    }
    return this.parseSiteSurveyView((await res.json()) as Record<string, unknown>);
  }

  async getSiteSurvey(projectId: string): Promise<SiteSurveyView> {
    return this.surveyRequest(`/projects/${projectId}/site-survey`, 'GET', 'get site survey');
  }

  async startSiteSurvey(projectId: string): Promise<SiteSurveyView> {
    return this.surveyRequest(`/projects/${projectId}/site-survey`, 'POST', 'start site survey', {});
  }

  async upsertSurveySpace(
    projectId: string,
    input: { id?: string; name: string; elements?: readonly SurveyElementInput[]; plumbNote?: string; levelNote?: string; squareNote?: string; photoIds?: readonly string[] },
  ): Promise<SiteSurveyView> {
    return this.surveyRequest(`/projects/${projectId}/site-survey/spaces`, 'PUT', 'upsert survey space', {
      ...(input.id ? { id: input.id } : {}),
      name: input.name,
      ...(input.elements
        ? {
            elements: input.elements.map((el) => ({
              ...(el.id ? { id: el.id } : {}),
              kind: el.kind,
              label: el.label,
              width_mm: el.widthMm,
              height_mm: el.heightMm,
              distance_mm: el.distanceMm,
              notes: el.notes,
              ...(el.placement ? { placement: surveyUtilityPlacementToApi(el.placement) } : {}),
            })),
          }
        : {}),
      plumb_note: input.plumbNote,
      level_note: input.levelNote,
      square_note: input.squareNote,
      ...(input.photoIds ? { photo_ids: input.photoIds } : {}),
    });
  }

  async removeSurveySpace(projectId: string, spaceId: string): Promise<SiteSurveyView> {
    return this.surveyRequest(
      `/projects/${projectId}/site-survey/spaces/${spaceId}`,
      'DELETE',
      'remove survey space',
    );
  }

  async captureSurveyMeasures(
    projectId: string,
    spaceId: string,
    measures: SpaceMeasures,
  ): Promise<SiteSurveyView> {
    return this.surveyRequest(
      `/projects/${projectId}/site-survey/spaces/${spaceId}/capture`,
      'POST',
      'capture survey measures',
      spaceMeasuresToApi(measures),
    );
  }

  async verifySiteSurvey(projectId: string): Promise<SiteSurveyView> {
    return this.surveyRequest(`/projects/${projectId}/site-survey/verify`, 'POST', 'verify site survey', {});
  }

  async approveSurveyMeasures(projectId: string, spaceId: string): Promise<SiteSurveyView> {
    return this.surveyRequest(
      `/projects/${projectId}/site-survey/spaces/${spaceId}/approve`,
      'POST',
      'approve survey measures',
      {},
    );
  }

  async freezeSurveyMeasures(projectId: string): Promise<SiteSurveyView> {
    return this.surveyRequest(`/projects/${projectId}/site-survey/freeze`, 'POST', 'freeze survey measures', {});
  }

  // --- Machine output selections (#591 / WEB-MFG-2): generated API only ---

  async getMachineOutputSelections(): Promise<ReturnType<typeof machineOutputSelectionsReadModelFromApi>> {
    const token = this.getAccessToken?.() ?? '';
    const raw = await this.generatedClient.listMachineOutputSelections(token);
    return machineOutputSelectionsReadModelFromApi(raw);
  }

  async saveMachineOutputSelection(
    operation: ManufacturingOperation,
    selection: MachineOutputSelection,
    expectedVersion: number,
  ): Promise<MachineOutputSelectionRecord> {
    const token = this.getAccessToken?.() ?? '';
    const raw = await this.generatedClient.upsertMachineOutputSelection(token, operation, {
      selection: machineOutputSelectionToApi(selection) as never,
      expectedVersion,
    });
    return machineOutputSelectionRecordFromApi(raw);
  }
}

/**
 * Reports whether a response indicates a duplicate/conflict — i.e. the entity
 * already exists, so an upsert has nothing to do. Matches the backend's two
 * shapes: HTTP 409 Conflict, and the legacy 400 "ya está registrado" message
 * some handlers emitted before the 409 unification.
 */
function isConflict(status: number, body: string): boolean {
  if (status === 409) return true;
  if (status === 400 && /ya est.a registrado|already registered|already exists/i.test(body)) {
    return true;
  }
  return false;
}

/** #1647 — generated lifecycle event DTO → domain ProjectEvent. */
export function projectLifecycleEventFromApi(event: ProjectLifecycleEvent): ProjectEvent {
  return {
    id: event.id,
    projectId: event.projectId,
    type: event.type as ProjectEvent['type'],
    at: event.at,
    byUserId: event.byUserId,
    source: event.source,
    ...(event.note !== undefined ? { note: event.note } : {}),
    ...(event.payload !== undefined ? { payload: { ...event.payload } } : {}),
  };
}
