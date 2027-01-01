/**
 * AppContent — the authenticated/guest shell orchestration (F121 extract
 * from App.tsx): store wiring, effects, handlers, derivations and the ctx
 * for ShellView. App.tsx is the thin composition root.
 */

/**
 * Thin web shell — holds catalog state; presentation lives in @granete/ui.
 * Price formulas call @granete/domain only here (not in UI package).
 */

import type { ReleasedPlanFetcher } from './exportPlanSheet';
import { createReleaseLabelsSource } from './releaseLabels';
import { createReleaseHardwareLoader } from './releaseHardware';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type {
  Component,
  Project,
  Structure,
  WorkshopSettings,
  Workspace,
  StockMaterialKind,
  StockMovementType,
} from '@granete/domain';
import { useWorkspaceLoad } from './shared/query/useWorkspaceLoad';
import { useHasStoreOrders } from './manufacturingOrders/useHasStoreOrders';
import {
  generateCutRows,
  navIdsForRoles,
  anyRole,
  rolesAllScopedBySector,
  rolesCanAssignOwner,
  rolesOfUser,
  roleCanDeleteProject,
  roleCanReadStoreOrders,
  roleCanExportProduction,
  manufacturesProject,
  roleCanReleaseProduction,
  roleCanMarkProduced,
  roleCanMutateCatalog,
  roleCanMutateCustomers,
  roleCanAccessPurchasingNav,
  roleCanManagePurchasing,
  roleCanMutateModules,
  roleCanMutateProjects,
  roleCanAppendProjectEvent,
  roleCanUpdateTechnicalWorkflow,
  roleCanViewPortfolioDashboard,
  roleCanSuperviseFloor,
  type ItemFloorStatus,
  ITEM_FLOOR_STATUS_LABELS_ES,
  roleUsesProductionQueue,
  roleCanAccessProductionNav,
  roleCanAccessEngineeringNav,
  roleCanAccessFabricNav,
  releaseAuthorityOf,
  consumePlannedMaterials,
} from '@granete/domain';


import {
  ModulesScreen,

  FabricScreen,
  type DashboardMetrics,
  type FabricActiveClaim,
  type FabricStation,
  filterProductionVisible,
  parseProductionOrderTab,
  Modal,
  getHasSeenOnboardingTour,
  setHasSeenOnboardingTour,
  resolveCustomerName,
  type AppNavId,
  type ProjectDraft,
  type PoLineInput,
  type CustomerDraft,
  StructuresScreen,
  ComponentsScreen,
  PageLoading,
  type ProjectOverviewNav,
} from '@granete/ui';
import {
  GraneteApiClient,
  GraneteApiError,
} from '@granete/storage';
import { useExportHandlers } from './exports/useExportHandlers';
import { useMachineOutputSelections } from './exports/useMachineOutputSelections';
import { useProductionActions } from './production/useProductionActions';
import { useMaterialPlanning } from './materials/useMaterialPlanning';
import { useQualityActions } from './quality/useQualityActions';
import { useJobCosting } from './costing/useJobCosting';
import { useSiteSurvey } from './survey/useSiteSurvey';
import { useDashboardData } from './dashboard/useDashboardData';
import { buildStockCatalog } from './derivations/stockCatalog';
import { usePurchasingDerivations } from './derivations/usePurchasingDerivations';
import { useQuoteDerivations } from './derivations/useQuoteDerivations';
import { useProjectProfileDemand } from './derivations/useProjectProfileDemand';
import { useProjectsServerEstimates } from './derivations/useProjectsServerEstimates';
import { buildCommercialScenarioPdfExport } from './exportScenarioPdf';
import {
  deliverExcelFile,
} from './exportOptimizer';
import {
  componentEditIdFromPath,
  entityIdFromPath,
  entityPath,
  engineeringProjectFromPath,
  engineeringProjectPath,
  isEntityEditPath,
  isEntitySection,
  moduleEditIdFromPath,
  moduleEditPath,
  NAV_PATHS,
  navBlockedForSession,
  navFromPath,
  pathForNav,
  productionOrderFromPath,
  productionOrderPath,
  shipmentDetailFromPath,
  installationDetailPath,
  installationDetailFromPath,
  shipmentDetailPath,
  projectPath,
  structureEditIdFromPath,
  type EntitySection,
} from './routes';
import {
  DEFAULT_API_BASE,
  isAdminRole,
  type SessionMode,
} from './session';
import {
  useCatalogStore,
  useWorkspaceStore,
  ensureCatalogStore,
  getCatalogStoreState,
  resetCatalogStore,
  useProjectStore,
  ensureProjectStore,
  getProjectStoreState,
  resetProjectStore,
  useBackendBreakdownEffect,
  useUiStore,
  usePurchasingStore,
  ensurePurchasingStore,
  getPurchasingStoreState,
  resetPurchasingStore,
  type PurchasingState,
  type TogglePickInput,
} from './stores';
import { SessionGate } from './SessionGate';
import { ShellView } from './ShellView';
import { ToastViewport } from './components/ToastViewport';
import { BoardEditor } from './components/BoardEditor';
import { SessionDeadlineNotice } from './SessionDeadlineNotice';
import { SupportBanner } from './SupportBanner';


function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Thin web shell — wiring only; cost formulas only via domain engine. */
export function App(): ReactNode {
  // F064: ToastViewport reads from uiStore and portals toasts to document.body.
  // No ToastProvider wrapper — uiStore is the single source of truth.

  // F118 S2: feature stores are module singletons that outlive SessionGate —
  // clear them when the session ends so the previous user's catalog/projects
  // never sit in memory behind the login screen.
  const appSession = useWorkspaceStore((s) => s.session);
  useEffect(() => {
    if (appSession === null) {
      resetCatalogStore();
      resetProjectStore();
      resetPurchasingStore();
    }
  }, [appSession]);

  const logout = useWorkspaceStore((s) => s.logout);

  return (
    <>
      {appSession != null ? (
        <SessionGate>
          <AppContent session={appSession} onLogout={logout} />
        </SessionGate>
      ) : (
        <SessionGate>
          <span />
        </SessionGate>
      )}
      <ToastViewport />
    </>
  );
}


export function AppContent({
  session,
  onLogout,
}: {
  readonly session: SessionMode;
  readonly onLogout: () => void;
}): ReactNode {
  // F064: toast comes from uiStore (no more Provider/context).
  const toast = useUiStore((s) => s.toast);
  // F057: workspace lifecycle state lives in workspaceStore.
  const workspace = useWorkspaceStore((s) => s.workspace);
  const workspaceLoadError = useWorkspaceStore((s) => s.workspaceLoadError);
  const assignableOwners = useWorkspaceStore((s) => s.assignableOwners);
  // Latest workspace for patches — avoids stale closures (#15).
  // Still maintained locally until F062/F063 move catalog/projects to their
  // own stores; keep in sync with the store.
  const workspaceRef = useRef<Workspace | null>(workspace);
  workspaceRef.current = workspace;
  const setWorkspaceFromStore = useWorkspaceStore((s) => s.setWorkspace);
  const setWorkspaceLoadError = useWorkspaceStore(
    (s) => s.setWorkspaceLoadError,
  );
  const loadWorkspace = useWorkspaceStore((s) => s.loadWorkspace);
  const workspaceLoading = useWorkspaceStore((s) => s.workspaceLoading);
  const loadAssignableOwners = useWorkspaceStore(
    (s) => s.loadAssignableOwners,
  );
  /**
   * Wrapper that accepts both a direct value and an updater function — many
   * catalog/project handlers use the `setWorkspace((prev) => ...)` pattern.
   * The store action only accepts direct values; we read latest state via
   * `getState()` to avoid stale closures. (F062/F063 will deprecate this
   * pattern entirely when catalog/project mutations move to their own stores.)
   */
  const setWorkspace = useCallback(
    (
      next:
        | Workspace
        | null
        | ((prev: Workspace | null) => Workspace | null),
    ) => {
      const resolved =
        typeof next === 'function'
          ? (next as (prev: Workspace | null) => Workspace | null)(
              useWorkspaceStore.getState().workspace,
            )
          : next;
      setWorkspaceFromStore(resolved);
      workspaceRef.current = resolved;
    },
    [setWorkspaceFromStore],
  );
  const getAuthToken = useWorkspaceStore((s) => s.getAuthToken);
  const getAuthUser = useWorkspaceStore((s) => s.getAuthUser);
  const authUserSeq = useWorkspaceStore((s) => s.authUserSeq);
  const getRepository = useWorkspaceStore((s) => s.getRepository);
  const saveWorkshopSettingsAction = useWorkspaceStore(
    (s) => s.saveWorkshopSettings,
  );
  const resolveMediaUrlFromStore = useWorkspaceStore((s) => s.resolveMediaUrl);
  // #460 SEC-3: signed media grants land asynchronously; subscribing to the
  // bump re-renders the shell so media consumers resolve again with fresh
  // grant URLs instead of staying on placeholders.
  const mediaSeq = useWorkspaceStore((s) => s.mediaSeq);
  const uploadCatalogImageFromStore = useWorkspaceStore(
    (s) => s.uploadCatalogImage,
  );

  // --- F062: catalogStore init + sync ---
  // catalogStore owns the catalog slice; workspaceStore drops it.
  // Init runs in the component body (NOT a useEffect) so the store exists
  // before any `useCatalogStore()` hook reads from it on first render.
  // `ensureCatalogStore` is idempotent — safe to call every render.
  ensureCatalogStore({
    newId,
    saveCatalog: (c) => getRepository().saveCatalog(c) as Promise<void>,
    getKnownEntityVersion: (family, id) => getRepository().knownEntityVersion?.(family, id),
    forgetEntityVersions: (family, ids) => getRepository().forgetEntityVersions?.(family, ids),
    getAuthToken: () => useWorkspaceStore.getState().getAuthToken(),
    getSession: () => useWorkspaceStore.getState().session,
    getDraftProjectsCount: () =>
      // F063: projectStore owns projects now; read via getState().
      (
        getProjectStoreState().projects ?? []
      ).filter((p) => p.status === 'draft').length,
    baseUrl: DEFAULT_API_BASE,
    // #1553: en guest (LocalStorageRepository) el dep queda ausente y la
    // acción usa su camino local; con sesión, el plan viaja al endpoint
    // transaccional del sistema generador.
    createHardwareKitSystem: (req) => {
      const repo = getRepository();
      if (typeof repo.createHardwareKitSystem !== 'function') {
        return Promise.reject(
          new GraneteApiError(501, {
            code: 'METHOD_NOT_ALLOWED',
            message: 'El sistema generador requiere una sesión con servidor.',
            fieldErrors: {},
            requestId: '',
            retryable: false,
            details: {},
          }),
        );
      }
      return repo.createHardwareKitSystem(req);
    },
    // #1625: añadir altura transaccional; en guest el dep falla y la acción
    // no lo llama (usa su camino local).
    addHardwareKitSystemHeight: (agregadoId, req) => {
      const repo = getRepository();
      if (typeof repo.addHardwareKitSystemHeight !== 'function') {
        return Promise.reject(
          new GraneteApiError(501, {
            code: 'METHOD_NOT_ALLOWED',
            message: 'Añadir una altura requiere una sesión con servidor.',
            fieldErrors: {},
            requestId: '',
            retryable: false,
            details: {},
          }),
        );
      }
      return repo.addHardwareKitSystemHeight(agregadoId, req);
    },
    // #1633 «Editar familia»: sólo con servidor; en guest la acción edita local.
    updateHardwareKitSystem: (agregadoId, req) => {
      const repo = getRepository();
      if (typeof repo.updateHardwareKitSystem !== 'function') {
        return Promise.reject(
          new GraneteApiError(501, {
            code: 'METHOD_NOT_ALLOWED',
            message: 'Editar una familia requiere una sesión con servidor.',
            fieldErrors: {},
            requestId: '',
            retryable: false,
            details: {},
          }),
        );
      }
      return repo.updateHardwareKitSystem(agregadoId, req);
    },
    checkHardwareKitSystemHeightRemoval: (agregadoId, kitHardwareId) => {
      const repo = getRepository();
      if (typeof repo.checkHardwareKitSystemHeightRemoval !== 'function') {
        return Promise.reject(new Error('Comprobar una altura requiere una sesión con servidor.'));
      }
      return repo.checkHardwareKitSystemHeightRemoval(agregadoId, kitHardwareId);
    },
    removeHardwareKitSystemHeight: (agregadoId, kitHardwareId) => {
      const repo = getRepository();
      if (typeof repo.removeHardwareKitSystemHeight !== 'function') {
        return Promise.reject(new Error('Quitar una altura requiere una sesión con servidor.'));
      }
      return repo.removeHardwareKitSystemHeight(agregadoId, kitHardwareId);
    },
    refreshHardwareKitSystem: (agregadoId) => {
      const repo = getRepository();
      if (typeof repo.refreshHardwareKitSystem !== 'function') {
        return Promise.reject(new Error('Recargar una familia requiere una sesión con servidor.'));
      }
      return repo.refreshHardwareKitSystem(agregadoId);
    },
    // #1369: en guest (LocalStorageRepository) no hay backend: el store
    // responde 'invalid' con el mensaje y la UI lo explica.
    simulateAgregadoRecipeChange: (id, req) => {
      const repo = getRepository();
      if (typeof repo.simulateAgregadoRecipeChange !== 'function') {
        return Promise.reject(
          new GraneteApiError(501, {
            code: 'METHOD_NOT_ALLOWED',
            message: 'La simulación de receta requiere una sesión con servidor.',
            fieldErrors: {},
            requestId: '',
            retryable: false,
            details: {},
          }),
        );
      }
      return repo.simulateAgregadoRecipeChange(id, req);
    },
    applyAgregadoRecipe: (id, expectedVersion, a) => {
      const repo = getRepository();
      if (typeof repo.applyAgregadoRecipe !== 'function') {
        return Promise.reject(
          new GraneteApiError(501, {
            code: 'METHOD_NOT_ALLOWED',
            message: 'La aplicación de receta requiere una sesión con servidor.',
            fieldErrors: {},
            requestId: '',
            retryable: false,
            details: {},
          }),
        );
      }
      return repo.applyAgregadoRecipe(id, expectedVersion, a);
    },
  });
  const catalog = useCatalogStore((s) => s.catalog);
  const catalogActions = useCatalogStore();
  // Keep catalogStore in sync with workspace LOADS (one-way: workspace →
  // catalog). F118 S1: keyed on workspaceSeq (bumped only on wholesale
  // replacements), so a settings-only save can never re-inject the stale
  // load-time catalog into the store.
  const workspaceSeq = useWorkspaceStore((s) => s.workspaceSeq);
  useEffect(() => {
    const ws = useWorkspaceStore.getState().workspace;
    if (ws?.catalog) {
      getCatalogStoreState().setCatalog(ws.catalog);
    } else {
      getCatalogStoreState().setCatalog(null);
    }
  }, [workspaceSeq]);

  // --- F063: projectStore init + sync ---
  // projectStore owns projects + projectTemplates + backend breakdown.
  // Init in body (idempotent) so hooks read a populated store on first paint.
  ensureProjectStore({
    newId,
    createProject: (p) => getRepository().createProject(p) as Promise<void>,
    canCreateProjectWithInlineCustomer: () =>
      getRepository().createProjectWithInlineCustomer != null,
    createProjectWithInlineCustomer: (p, name) => {
      const repo = getRepository();
      if (!repo.createProjectWithInlineCustomer) {
        return Promise.reject(
          new Error('El repositorio activo no soporta crear cliente inline'),
        );
      }
      return repo.createProjectWithInlineCustomer(p, name);
    },
    canUpdateProjectWithInlineCustomer: () =>
      getRepository().updateProjectWithInlineCustomer != null,
    updateProjectWithInlineCustomer: (p, name, context) => {
      const repo = getRepository();
      if (!repo.updateProjectWithInlineCustomer) {
        return Promise.reject(
          new Error('El repositorio activo no soporta actualizar cliente inline'),
        );
      }
      return repo.updateProjectWithInlineCustomer(p, name, context);
    },
    // #1647: deposits and commercial status are server-authored commands.
    canRunCommercialCommands: () => getRepository().recordProjectDeposit != null,
    recordProjectDeposit: (projectId, deposit, key) => {
      const repo = getRepository();
      if (!repo.recordProjectDeposit) {
        return Promise.reject(new Error('El repositorio activo no registra anticipos en el servidor'));
      }
      return repo.recordProjectDeposit(projectId, deposit, key);
    },
    setProjectCommercialStatus: (projectId, status, key) => {
      const repo = getRepository();
      if (!repo.setProjectCommercialStatus) {
        return Promise.reject(new Error('El repositorio activo no cambia el estado comercial en el servidor'));
      }
      return repo.setProjectCommercialStatus(projectId, status, key);
    },
    commitProjectDeliveryDate: (projectId, input, key) => {
      const repo = getRepository();
      if (!repo.commitProjectDeliveryDate) {
        return Promise.reject(new Error('El repositorio activo no registra la fecha comprometida en el servidor'));
      }
      return repo.commitProjectDeliveryDate(projectId, input, key);
    },
    saveProject: (p) => getRepository().saveProject(p),
    reloadProject: (id) => {
      const repo = getRepository();
      return repo.getProject ? repo.getProject(id) : Promise.resolve(null);
    },
    deleteProject: (id) => getRepository().deleteProject(id) as Promise<void>,
    createProjectTemplate: (t) =>
      getRepository().createProjectTemplate(t) as Promise<void>,
    deleteProjectTemplate: (id) =>
      getRepository().deleteProjectTemplate(id) as Promise<void>,
    getAuthToken: () => useWorkspaceStore.getState().getAuthToken(),
    baseUrl: DEFAULT_API_BASE,
    getProjectPhotos: (id) => {
      const repo = getRepository();
      return repo?.getProjectPhotos ? repo.getProjectPhotos(id) : Promise.resolve([]);
    },
    uploadProjectPhoto: (id, file, stage, caption) => {
      const repo = getRepository();
      return repo?.uploadProjectPhoto
        ? repo.uploadProjectPhoto(id, file, { stage, caption })
        : Promise.reject(new Error('No storage'));
    },
    updateProjectPhoto: (id, photoId, updates) => {
      const repo = getRepository();
      return repo?.updateProjectPhoto
        ? repo.updateProjectPhoto(id, photoId, updates)
        : Promise.reject(new Error('No storage'));
    },
    deleteProjectPhoto: (id, photoId) => {
      const repo = getRepository();
      return repo?.deleteProjectPhoto
        ? repo.deleteProjectPhoto(id, photoId)
        : Promise.resolve();
    },
    getProjectInternalMessages: (id) => {
      const repo = getRepository();
      return repo?.getProjectInternalMessages ? repo.getProjectInternalMessages(id) : Promise.resolve([]);
    },
    createProjectInternalMessage: (msg) => {
      const repo = getRepository();
      return repo?.createProjectInternalMessage
        ? repo.createProjectInternalMessage(msg)
        : Promise.reject(new Error('No storage'));
    },
    updateProjectTechnicalWorkflow: (id, updates) => {
      const repo = getRepository();
      return repo?.updateProjectTechnicalWorkflow
        ? repo.updateProjectTechnicalWorkflow(id, updates)
        : Promise.reject(new Error('No storage'));
    },
    getWarrantyTickets: (filter) => {
      const repo = getRepository();
      return repo?.getWarrantyTickets ? repo.getWarrantyTickets(filter) : Promise.resolve([]);
    },
    createWarrantyTicket: (ticket) => {
      const repo = getRepository();
      return repo?.createWarrantyTicket
        ? repo.createWarrantyTicket(ticket)
        : Promise.reject(new Error('No storage'));
    },
    updateWarrantyTicket: (id, updates) => {
      const repo = getRepository();
      return repo?.updateWarrantyTicket
        ? repo.updateWarrantyTicket(id, updates)
        : Promise.reject(new Error('No storage'));
    },
    deleteWarrantyTicket: (id) => {
      const repo = getRepository();
      return repo?.deleteWarrantyTicket
        ? repo.deleteWarrantyTicket(id)
        : Promise.resolve();
    },
    uploadWarrantyTicketPhoto: (ticketId, file, data) => {
      const repo = getRepository();
      return repo?.uploadWarrantyTicketPhoto
        ? repo.uploadWarrantyTicketPhoto(ticketId, file, data)
        : Promise.reject(new Error('No storage'));
    },
    listShowcasePhotos: (onlyShowcase) => {
      const repo = getRepository();
      return repo?.listShowcasePhotos
        ? repo.listShowcasePhotos(onlyShowcase)
        : Promise.resolve([]);
    },
  });

  const projects = useProjectStore((s) => s.projects);
  const projectTemplates = useProjectStore((s) => s.projectTemplates);
  const showcasePhotos = useProjectStore((s) => s.showcasePhotos);
  const isLoadingShowcase = useProjectStore((s) => s.isLoadingShowcase);
  const projectActions = useProjectStore();

  // Keep projectStore in sync with workspace load (one-way: workspace → projectStore).
  // Project mutations go through projectStore only; workspace.projects becomes
  // stale after first mutation (intentional — F064 will fully decouple workspace).
  useEffect(() => {
    // F118 S1: same seq-keying as the catalog sync above.
    const ws = useWorkspaceStore.getState().workspace;
    if (ws?.projects) {
      getProjectStoreState().setProjects(ws.projects);
      getProjectStoreState().setProjectTemplates(
        ws.projectTemplates ?? [],
      );
    } else {
      getProjectStoreState().setProjects([]);
      getProjectStoreState().setProjectTemplates([]);
    }
  }, [workspaceSeq]);

  const sessionScope = useWorkspaceStore((st) => st.sessionScope);

  const authUser = useMemo(
    () => (session === 'auth' ? getAuthUser() : null),
    [session, getAuthUser, authUserSeq],
  );
  const authToken = useMemo(

    () => (session === 'auth' ? getAuthToken() : null),
    [session, getAuthToken, authUserSeq],
  );
  // R5 #1066 — machine-output cluster lives in ./exports/useMachineOutputSelections
  // (verbatim move; same session/repository inputs, same scoped truth).
  const {
    refreshMachineOutput,
    machineOutputReadModel,
    machineOutputLoadError,
    machineOutputSelections,
    machineOutputResolved,
    cuttingOutputSelectionState,
    machiningOutputSelectionState,
    cuttingOutputTarget,
    machiningOutputTarget,
    resolveCuttingOutputTargetForPlan,
    saveMachineOutputSelection,
  } = useMachineOutputSelections({ session, authToken, authUserSeq, getRepository });
  // Multi-role union (ADR-0005): fallback al rol único para sesiones viejas.
  const actorRoles = session === 'auth' ? rolesOfUser(authUser ?? { role: null }) : [];
  const actorRole = session === 'auth' ? (actorRoles[0] ?? null) : null;
  const showAdminUsers =
    session === 'auth' && anyRole(actorRoles, (r) => isAdminRole(r));
  const canAssignOwner =
    session === 'auth' && rolesCanAssignOwner(actorRoles);
  /** Guest (local) has full tool; auth uses product RBAC (F035). */
  const supportInfo = useWorkspaceStore((st) => st.supportInfo);
  const supportExiting = useWorkspaceStore((st) => st.supportExiting);
  const exitSupport = useWorkspaceStore((st) => st.exitSupport);
  const activeOrg = useWorkspaceStore((st) => st.activeOrg);
  const organizationChoices = useWorkspaceStore((st) => st.organizationChoices);
  const organizationSwitchLoading = useWorkspaceStore((st) => st.orgSelectionLoading);
  const organizationSwitchError = useWorkspaceStore((st) => st.orgSelectionError);
  const organizationSwitchRecoveryAvailable = useWorkspaceStore((st) => st.orgSelectionRecoveryAvailable);
  const selectOrg = useWorkspaceStore((st) => st.selectOrg);
  const refreshOrganizationChoices = useWorkspaceStore((st) => st.refreshOrganizationChoices);
  const hydrateSessionInfo = useWorkspaceStore((st) => st.hydrateSessionInfo);
  useEffect(() => {
    if (session === 'auth') void hydrateSessionInfo();
  }, [session, hydrateSessionInfo]);
  const enterSupportSession = useWorkspaceStore((st) => st.enterSupportSession);
  const isPlatformAdmin = Boolean(authUser?.platform_admin);
  const hasStoreOrders = useHasStoreOrders({
    baseUrl: DEFAULT_API_BASE, token: authToken, sessionScope,
    enabled: session === 'auth' && activeOrg?.type === 'factory' && anyRole(actorRoles, roleCanReadStoreOrders),
  });
  // #454: the recipes of a store belong to its factory, whatever its library.
  const recipesWithheld = session === 'auth' && workspace?.settings?.catalogRecipesWithheld === true;
  const libraryType = recipesWithheld ? 'factory' : activeOrg?.library_type;
  const allowedNavIds = useMemo(() => {
    const ids = new Set(
      navIdsForRoles(session === 'auth' ? rolesOfUser(authUser ?? { role: null }) : [], {
        libraryType: session === 'auth' ? libraryType : null,
      }),
    );
    if (session === 'auth' && authUser?.platform_admin) {
      ids.add('platform');
      // #1184: el hub Biblioteca también es del bibliotecario.
      ids.add('library');
    }
    if (!hasStoreOrders) ids.delete('storeOrders');
    return ids;
  }, [session, authUser, libraryType, hasStoreOrders]);
  // F094 — own station assignments (Mi Estación). Loaded for scoped
  // operator roles; null = unrestricted / local mode.
  const isSectorScoped = rolesAllScopedBySector(actorRoles);
  const [mySectors, setMySectors] = useState<string[] | null>(null);
  useEffect(() => {
    if (session !== 'auth' || !isSectorScoped) {
      setMySectors(null);
      return;
    }
    const repo = getRepository();
    if (!repo.getMySectors) {
      setMySectors(null);
      return;
    }
    let cancelled = false;
    repo
      .getMySectors()
      .then((sectors) => {
        if (cancelled) return;
        setMySectors(sectors.map((s) => s.sector));
      })
      .catch(() => {
        if (!cancelled) setMySectors(null);
      });
    return () => {
      cancelled = true;
    };
  }, [session, isSectorScoped]);

  // ─── F119: Compras/Almacén lives in purchasingStore ─────────────────────
  const canAccessPurchasing =
    session === 'guest' || anyRole(actorRoles, roleCanAccessPurchasingNav);
  ensurePurchasingStore({ deps: { getRepository } });
  const pickingStates = usePurchasingStore((s) => s.pickingStates);
  const pickingUnavailable = usePurchasingStore((s) => s.pickingUnavailable);
  const stockRows = usePurchasingStore((s) => s.stockRows);
  const stockMovements = usePurchasingStore((s) => s.stockMovements);
  const suppliers = usePurchasingStore((s) => s.suppliers);
  const purchaseOrders = usePurchasingStore((s) => s.purchaseOrders);

  // Bulk load per workspace/session (seq bumps on login/logout/reload).
  useEffect(() => {
    if (!canAccessPurchasing) {
      resetPurchasingStore();
      return;
    }
    void getPurchasingStoreState().loadAll();
  }, [canAccessPurchasing, workspaceSeq]);

  const canManagePurchasing = session === 'guest' || anyRole(actorRoles, roleCanManagePurchasing);

  const handleRecordStockMovement = useCallback(
    (payload: {
      kind: StockMaterialKind;
      materialId: string;
      type: StockMovementType;
      quantity: number;
      note?: string;
    }) => getPurchasingStoreState().recordStockMovement(payload),
    [],
  );

  const handleUpsertStockMin = useCallback(
    (payload: {
      kind: StockMaterialKind;
      materialId: string;
      minStock: number;
    }) => getPurchasingStoreState().upsertStockMin(payload),
    [],
  );

  const handleSaveSupplier = useCallback(
    async (data: Parameters<PurchasingState['saveSupplier']>[0]) => {
      if (!canManagePurchasing) return;
      await getPurchasingStoreState().saveSupplier(data);
    },
    [canManagePurchasing],
  );

  const handleDeactivateSupplier = useCallback(
    async (id: string) => {
      if (!canManagePurchasing) return;
      await getPurchasingStoreState().deactivateSupplier(id);
    },
    [canManagePurchasing],
  );

  const handleSavePurchaseOrder = useCallback(
    async (data: Parameters<PurchasingState['savePurchaseOrder']>[0]) => {
      if (!canManagePurchasing) return;
      await getPurchasingStoreState().savePurchaseOrder(data);
    },
    [canManagePurchasing],
  );

  const handleEmitPurchaseOrder = useCallback(
    async (id: string) => {
      if (!canManagePurchasing) return;
      await getPurchasingStoreState().emitPurchaseOrder(id);
    },
    [canManagePurchasing],
  );

  const handleCancelPurchaseOrder = useCallback(
    async (id: string) => {
      if (!canManagePurchasing) return;
      await getPurchasingStoreState().cancelPurchaseOrder(id);
    },
    [canManagePurchasing],
  );

  const handleReceivePurchaseOrder = useCallback(
    async (id: string, lines: readonly PoLineInput[], idempotencyKey?: string) => {
      if (!canManagePurchasing) return;
      await getPurchasingStoreState().receivePurchaseOrder(id, lines, idempotencyKey);
    },
    [canManagePurchasing],
  );

  /** Catálogo para el panel de stock (derivación pura, F119). */
  const stockCatalog = useMemo(() => buildStockCatalog(catalog), [catalog]);
  const canMutateCatalog =
    session === 'guest' || anyRole(actorRoles, roleCanMutateCatalog);
  // #1127: los clientes mutan con la autoridad del fan-out (admin|gerente_ventas|vendedor)
  // — NO canMutateCatalog (admin|ingeniero), que además no tiene nav a la pantalla.
  const canMutateCustomers =
    session === 'guest' || anyRole(actorRoles, roleCanMutateCustomers);
  const canMutateModules =
    session === 'guest' || anyRole(actorRoles, roleCanMutateModules);
  const canMutateProjects =
    session === 'guest' || anyRole(actorRoles, roleCanMutateProjects);
  const canDeleteProjects =
    session === 'guest' || anyRole(actorRoles, roleCanDeleteProject);
  const canMarkProduced =
    session === 'guest' || anyRole(actorRoles, roleCanMarkProduced);
  const canExportProduction =
    session === 'guest' || anyRole(actorRoles, roleCanExportProduction);
  const canViewPortfolioDashboard =
    session === 'guest' || anyRole(actorRoles, roleCanViewPortfolioDashboard);
  /** F038: producción role only sees plant-ready quotes in project list. */
  const filterProjectsToPlant =
    session === 'auth' && anyRole(actorRoles, roleUsesProductionQueue);
  /** PROD-0.1: factory workspace nav (export roles). */
  const useProductionWorkspace =
    session === 'auth' && anyRole(actorRoles, roleCanAccessProductionNav);
  /** #738: Engineering workspace nav (admin/ingeniero; guest = full tool). */
  const useEngineeringWorkspace =
    session === 'guest' || anyRole(actorRoles, roleCanAccessEngineeringNav);

  useEffect(() => {
    if (!canAssignOwner || !authToken) {
      // Store keeps last value; we don't auto-clear here to avoid races —
      // loadAssignableOwners short-circuits when not authed.
      return;
    }
    // loadAssignableOwners handles fetch + fallback + filtering.
    void loadAssignableOwners();
  }, [canAssignOwner, authToken, authUser, loadAssignableOwners]);

  const ownerLabels = useMemo(() => {
    const map: Record<string, string> = {};
    for (const u of assignableOwners) {
      map[u.id] = u.name;
    }
    if (authUser) {
      map[authUser.id] = authUser.name || authUser.email;
    }
    return map;
  }, [assignableOwners, authUser]);

  // Load workspace from repository on semantic session-scope changes.
  // Note: catalog/projects mutations still go through local `workspace` state
  // below (until F062/F063 move them to their own stores). We sync via
  // setWorkspace from the store after load.
  const resetWorkspaceForLoad = useCallback(() => {
    setWorkspace(null);
    setWorkspaceLoadError(null);
  }, [setWorkspace, setWorkspaceLoadError]);
  useWorkspaceLoad({
    session,
    sessionScope,
    loadWorkspace,
    resetWorkspace: resetWorkspaceForLoad,
  });
  const loadDemoWorkspace = useWorkspaceStore((s) => s.loadDemoWorkspace);
  const pendingGuestImport = useWorkspaceStore((s) => s.pendingGuestImport);
  const guestImportLoading = useWorkspaceStore((s) => s.guestImportLoading);
  const guestImportError = useWorkspaceStore((s) => s.guestImportError);
  const dismissGuestImport = useWorkspaceStore((s) => s.dismissGuestImport);
  const importGuestWorkspace = useWorkspaceStore(
    (s) => s.importGuestWorkspace,
  );

  const location = useLocation();
  const navigate = useNavigate();
  const locationPathnameRef = useRef(location.pathname);
  locationPathnameRef.current = location.pathname;

  // Fase 3 slice 3.5: detect ?present=projectId for shared presentation links.
  const presentId = useMemo(() => {
    const params = new URLSearchParams(location.search);
    return params.get('present') ?? null;
  }, [location.search]);
  const navId: AppNavId = navFromPath(location.pathname) ?? 'home';

  // F118 A1: export error lists are context-bound — never let them follow
  // the user to another screen.
  useEffect(() => {
    if (useUiStore.getState().exportErrors.length > 0) {
      useUiStore.getState().setExportErrors([]);
    }
  }, [navId]);

  // Fase 4.1 — Fábrica metrics for supervisors (admin / gerente_produccion):
  // fetched only when they open the screen; sector-scoped operators never do
  // (no toggle for them). Null until loaded or on failure → queue view only.
  const canOpenFabric = anyRole(actorRoles, roleCanAccessFabricNav);
  const [fabricMetrics, setFabricMetrics] = useState<DashboardMetrics | null>(null);
  const [fabricActiveClaims, setFabricActiveClaims] = useState<readonly FabricActiveClaim[]>([]);
  useEffect(() => {
    if (navId !== 'production' || isSectorScoped) return;
    const repo = getRepository();
    if (!repo.getProductionDashboard) return;
    let cancelled = false;
    setFabricMetrics(null);
    repo
      .getProductionDashboard()
      .then((metrics) => {
        if (!cancelled) setFabricMetrics(metrics);
      })
      .catch(() => {
        if (!cancelled) setFabricMetrics(null);
      });
    return () => {
      cancelled = true;
    };
  }, [navId, isSectorScoped, getRepository]);

  useEffect(() => {
    if (navId !== 'production' && navId !== 'orders') return;
    const repo = getRepository();
    if (!repo.getProductionActiveJobs) return;
    let cancelled = false;
    repo.getProductionActiveJobs().then((jobs) => {
      if (cancelled) return;
      setFabricActiveClaims(jobs.flatMap((job) => {
        if (!['cutting', 'edge_banding', 'assembly', 'packaging'].includes(job.sector) || job.itemId) return [];
        return [{
          activityId: job.activityId,
          projectId: job.projectId,
          sector: job.sector as FabricStation,
          operatorName: job.operatorName,
          startedAt: job.startedAt,
        }];
      }));
    }).catch(() => {
      if (!cancelled) setFabricActiveClaims([]);
    });
    return () => { cancelled = true; };
  }, [navId, getRepository]);

  // Fase 5.4 — screen error boundaries' escape hatch (keeps the shell alive).
  const goHomeFromScreen = useCallback(() => {
    const target = pathForNav('home');
    if (location.pathname !== target) navigate(target);
  }, [location.pathname, navigate]);

  const routeEntityId =
    isEntitySection(navId)
      ? entityIdFromPath(location.pathname, navId)
      : null;
  const routeProjectId =
    navId === 'quotes' ? routeEntityId : null;
  const routeModuleId = navId === 'modules' ? routeEntityId : null;
  const routeStructureId = navId === 'structures' ? routeEntityId : null;
  const routeComponentId = navId === 'components' ? routeEntityId : null;
  const productionOrderRoute =
    navId === 'orders' ? productionOrderFromPath(location.pathname) : null;
  const routeProductionOrderId = productionOrderRoute?.projectId ?? null;
  const routeProductionOrderTab = parseProductionOrderTab(
    productionOrderRoute?.tab ?? 'resumen',
  );
  const routeShipmentProjectId =
    navId === 'shipments' ? shipmentDetailFromPath(location.pathname) : null;
  const routeInstallationProjectId =
    navId === 'installations' ? installationDetailFromPath(location.pathname) : null;
  const routeEngineeringProject =
    navId === 'engineering'
      ? engineeringProjectFromPath(location.pathname, location.search)
      : null;
  const routeEngineeringProjectId = routeEngineeringProject?.projectId ?? null;
  const routeEngineeringReleaseId = routeEngineeringProject?.releaseId ?? null;
  const routeEngineeringTab = routeEngineeringProject?.tab ?? null;
  // Fase 3 UI: editor routes /section/:id/edit (separate from view /section/:id).
  const routeModuleEditId =
    navId === 'modules' ? moduleEditIdFromPath(location.pathname) : null;
  const routeStructureEditId =
    navId === 'structures' ? structureEditIdFromPath(location.pathname) : null;
  const routeComponentEditId =
    navId === 'components' ? componentEditIdFromPath(location.pathname) : null;

  // Keep the address bar on a known section path (bookmarkable SPA routes).
  useEffect(() => {
    const resolved = navFromPath(location.pathname);
    if (resolved === null) {
      navigate(pathForNav('home'), { replace: true });
      return;
    }
    const blocked =
      (session === 'auth' || session === 'guest') &&
      navBlockedForSession(session, actorRoles, resolved, isPlatformAdmin, libraryType);
    if (blocked) {
      const standardLibraryBlock =
        session === 'auth' &&
        (recipesWithheld || libraryType === 'standard') &&
        !navBlockedForSession(session, actorRoles, resolved, isPlatformAdmin, null);
      toast({
        type: 'error',
        message:
          session === 'guest'
            ? 'Esta sección necesita sesión con el servidor. Salí del modo local y entrá con tu cuenta.'
            : standardLibraryBlock
              ? recipesWithheld
                ? 'Los muebles de tu catálogo son de tu fábrica. Esta sección la usa ella para armarlos.'
                : 'Tu taller usa la biblioteca estándar de Granete. Esta sección requiere el módulo de personalización de biblioteca.'
              : 'No tenés permiso para esta sección. Pedile a un admin que te asigne el puesto correcto.',
      });
      navigate(pathForNav('home'), { replace: true });
    }
  }, [location.pathname, navigate, session, actorRole, toast, actorRoles, isPlatformAdmin, libraryType, recipesWithheld]);

  const [editingModuleId, setEditingModuleId] = useState<string | null>(null);
  const [showOnboardingTour, setShowOnboardingTour] = useState(false);

  // #1116 §4.9: el tour es opt-in — Inicio ofrece una card una sola vez;
  // el modal sólo abre por CTA explícito (card o Ajustes), nunca automático.
  const [onboardingOffered, setOnboardingOffered] = useState(false);
  useEffect(() => {
    if (navId === 'home' && !getHasSeenOnboardingTour()) {
      setOnboardingOffered(true);
    }
  }, [navId]);
  const dismissOnboardingOffer = useCallback(() => {
    setHasSeenOnboardingTour(true);
    setOnboardingOffered(false);
  }, []);

  // Load commercial portfolio photos when visiting showcase
  useEffect(() => {
    if (navId === 'showcase') {
      getProjectStoreState().loadShowcasePhotos();
    }
  }, [navId]);


  const handleLoadCocinaLopezDemo = useCallback(() => {
    // F118 S6: the hardcoded seed id only exists in guest/demo workspaces —
    // resolve the real project (or fall back to the quotes list) so auth
    // users don't land on a dead end.
    const allProjects = getProjectStoreState().projects;
    const demo =
      allProjects.find((p) => p.id === 'proj-cocina-lopez-demo') ??
      allProjects.find((p) => /cocina\s*lopez/i.test(p.name));
    if (!demo) {
      navigate(NAV_PATHS.quotes);
      return;
    }
    const targetPath = projectPath(demo.id);
    if (location.pathname !== targetPath) {
      navigate(targetPath);
    }
  }, [location.pathname, navigate]);

  // Gap #1: BoardEditor overrides bridge — the editor reports pose/dim edits,
  // merged into the module draft on save.
  const [boardOverrides, setBoardOverrides] = useState<Readonly<Record<string, unknown>>>({});
  const handleOverridesChange = useCallback(
    (overrides: Readonly<Record<string, unknown>>) => {
      setBoardOverrides(overrides);
    },
    [],
  );
  // Reset overrides when switching/closing the module editor.
  useEffect(() => {
    if (!editingModuleId) setBoardOverrides({});
  }, [editingModuleId]);
  // Calculate / export target follows URL detail when present.
  const selectedProjectId = routeProjectId;
  // F064: export UI + create keys live in uiStore.
  const exportErrors = useUiStore((s) => s.exportErrors);
  const exportBusy = useUiStore((s) => s.exportBusy);
  const setExportErrors = useUiStore((s) => s.setExportErrors);
  const setExportBusy = useUiStore((s) => s.setExportBusy);
  const projectsCreateKey = useUiStore((s) => s.projectsCreateKey);
  const modulesCreateKey = useUiStore((s) => s.modulesCreateKey);
  const materialsCreateKey = useUiStore((s) => s.materialsCreateKey);

  // F063: backend breakdown state lives in projectStore; hook drives fetch.
  const backendBreakdown = useProjectStore((s) => s.backendBreakdown);
  const breakdownLoading = useProjectStore((s) => s.breakdownLoading);
  const breakdownError = useProjectStore((s) => s.breakdownError);

  const selectedProject = useMemo(() => {
    if (!projects) return undefined;
    return projects.find((p) => p.id === selectedProjectId);
  }, [projects, selectedProjectId]);

  useBackendBreakdownEffect(selectedProjectId, selectedProject, session);

  useEffect(() => {
    if (selectedProjectId) {
      void getProjectStoreState().loadProjectPhotos(selectedProjectId);
      void getProjectStoreState().loadProjectMessages(selectedProjectId);
      void getProjectStoreState().loadProjectWarranties(selectedProjectId);
    }
  }, [selectedProjectId]);

  const selectedProjectCutRows = useMemo(() => {
    if (!selectedProject || !catalog) return [];
    try {
      return generateCutRows(selectedProject, catalog);
    } catch {
      return [];
    }
  }, [selectedProject, catalog]);




  // Derive catalog slices safely so hooks below always run (Rules of Hooks).
  // Early return for loading MUST stay after every useCallback/useMemo.
  // F062: catalog now lives in catalogStore; workspace still owns projects.
  const materials = catalog?.materials ?? [];
  const edges = catalog?.edges ?? [];
  const hardware = catalog?.hardware ?? [];
  const ambientMaterials = catalog?.ambientMaterials ?? [];
  const ambientCategories = catalog?.ambientCategories ?? [];
  const materialCategories = catalog?.materialCategories ?? [];
  const hardwareCategories = catalog?.hardwareCategories ?? [];
  const optionGroups = catalog?.optionGroups ?? [];
  const modules = catalog?.modules ?? [];
  const structures = catalog?.structures ?? [];
  const agregados = catalog?.agregados ?? [];
  const components = catalog?.components ?? [];
  const categories = catalog?.categories ?? [];
  const customers = catalog?.customers ?? [];
  // F063: `projects` and `projectTemplates` come from projectStore (line above).
  /** F038: producción only works accepted/produced quotes. */
  const projectsForRole = useMemo(
    () =>
      filterProjectsToPlant ? filterProductionVisible(projects) : projects,
    [filterProjectsToPlant, projects],
  );

  // F120: production/purchasing derivations live in usePurchasingDerivations.
  const {
    purchasingProjects,
    warehouseProjects,
    fabricMetricsByProject,
    moduleLabelForFabric,
    pickingLinesFor,
    requirementLinesFor,
  } = usePurchasingDerivations({
    catalog,
    projects,
    materials,
    customers,
    edges,
    modules,
    stockRows,
    stockCatalog,
    pickingStates,
  });

  /**
   * F119/#680: the store runs the dispatch as one operation; the lines derive
   * from live projects/catalog so they're computed here. The server already
   * consumed the project's reservations in that transaction and returns the
   * planning; the local workspace keeps projects in the store, so it runs the
   * same pure action. A revert never revokes consumption (R2 F138).
   */
  const runTogglePick = useCallback(
    (input: TogglePickInput, onRefused?: (message: string) => void) =>
      getPurchasingStoreState().togglePick(input, pickingLinesFor, {
        onRefused,
        onDespachado: (projectId, debited, result) => {
          const store = getProjectStoreState();
          const project = store.projects.find((p) => p.id === projectId);
          if (!project?.materialPlanning) return;
          const materialPlanning = session === 'auth'
            ? result.planning
            : consumePlannedMaterials(project.materialPlanning, debited.map((line) => ({ kind: input.material, ...line })));
          if (materialPlanning && materialPlanning !== project.materialPlanning) {
            store.applyMaterialPlanningProject(projectId, { ...project, materialPlanning }, session === 'auth');
          }
        },
      }),
    [pickingLinesFor, session],
  );
  const handleTogglePick = useCallback((input: TogglePickInput) => { void runTogglePick(input); }, [runTogglePick]);
  /** #1895: the card shows the refusal itself, so it comes back as the result. */
  const handlePickCanonical = useCallback(async (input: TogglePickInput) => {
    let refusal: string | undefined;
    await runTogglePick(input, (message) => { refusal = message; });
    return refusal;
  }, [runTogglePick]);
  // F120: quote/dashboard derivations live in useQuoteDerivations.
  // #989: governed demand + demand-priced card estimates, server-derived at
  // the shell boundary. The client owns no state — one per shell is safe.
  const shellApiClient = useMemo(() => new GraneteApiClient(DEFAULT_API_BASE), []);
  // #453 — a factory manufactures its own work; the others choose one.
  const choosesManufacturer = session === 'auth' && Boolean(activeOrg?.type) && activeOrg?.type !== 'factory';
  const loadManufacturers = useMemo(
    () => (choosesManufacturer && authToken ? () => shellApiClient.listManufacturers(authToken) : undefined),
    [choosesManufacturer, authToken, shellApiClient],
  );
  const profileDemand = useProjectProfileDemand({
    project: selectedProject ?? undefined,
    catalog: catalog ?? undefined,
    // #454: sin la receta el precio lo da el servidor, no hay demanda que sumar acá.
    enabled: session === 'auth' && Boolean(authToken) && !recipesWithheld,
    token: authToken ?? '',
    transports: {
      resolve: (token, request, signal) =>
        shellApiClient.resolveFurnitureAuthoring(token, request, signal),
      getCatalogRevision: (token, signal) =>
        shellApiClient.getFurnitureCatalogRevision(token, signal),
    },
  });
  const serverEstimates = useProjectsServerEstimates({
    projects,
    catalog: catalog ?? undefined,
    enabled: session === 'auth' && Boolean(authToken),
    token: authToken ?? '',
    baseUrl: DEFAULT_API_BASE,
  });

  const {
    workshopSettings,
    showCosts,
    showFactoryCosts,
    modulePreview,
    moduleEstimates,
    projectQuote,
    materialSummary,
    projectEstimates,
    dashboardStats,
    dashboardRecent,
    dashboardOwnerBreakdown,
  } = useQuoteDerivations({
    workspaceSettings: workspace?.settings,
    session,
    actorRoles,
    catalog,
    modules,
    materials,
    customers,
    projects,
    selectedProject,
    editingModuleId,
    canViewPortfolioDashboard,
    assignableOwners,
    profileDemand,
    serverEstimates,
  });

  /** F090: workshop analytics — funnel + warranties for gerente/admin. */
  // R5 #1085 — dashboard/palette data lives in ./dashboard/useDashboardData
  // (verbatim move; called at the cluster's exact position to preserve
  // effect order — the warranty loader effect moved with the cluster).
  const {
    analyticsPeriod,
    setAnalyticsPeriod,
    warrantyTickets,
    workshopAnalytics,
    opsExceptions,
    deliveryRisk,
    onDashboardOpenProject,
    onDashboardNewProject,
    onDashboardNewModule,
    onDashboardNewMaterial,
    onDashboardOpenShowcase,
    onDashboardOpenMaterials,
    onDashboardOpenModules,
    onShowcaseUseInQuote,
    onShowcaseUseProjectAsReference,
    dashboardHomeMode,
    modulesWithoutPhotoCount,
    commandItems,
    onCommandItem,
    groupLabels,
    getMaterialCostPerM2,
  } = useDashboardData({ session, actorRoles, canViewPortfolioDashboard });

  // F062: catalog handlers delegate to catalogStore. App.tsx no longer owns
  // the catalog reducer wrapper, draftToModule/Structure/Component mappers, or
  // workspaceRef reads for catalog — they live in the store + catalogMappers.
  const createMaterial = catalogActions.createMaterial;
  const updateMaterial = catalogActions.updateMaterial;
  const setMaterialActive = catalogActions.setMaterialActive;
  const createEdge = catalogActions.createEdge;
  const updateEdge = catalogActions.updateEdge;
  const setEdgeActive = catalogActions.setEdgeActive;
  const createHardware = catalogActions.createHardware;
  const createHardwareKitSystem = catalogActions.createHardwareKitSystem;
  // #1596: inserto para un juego + altura de sistema existente.
  const createInsertoForKit = catalogActions.createInsertoForKit;
  const addSystemHeight = catalogActions.addSystemHeight;
  const editDrawerFamily = catalogActions.editDrawerFamily;
  const refreshDrawerFamily = catalogActions.refreshDrawerFamily;
  const checkDrawerFamilyHeightRemoval = catalogActions.checkDrawerFamilyHeightRemoval;
  const removeDrawerFamilyHeight = catalogActions.removeDrawerFamilyHeight;
  const updateHardware = catalogActions.updateHardware;
  const setHardwareActive = catalogActions.setHardwareActive;
  const deleteHardware = catalogActions.deleteHardware;
  const createAmbientMaterial = catalogActions.createAmbientMaterial;
  const updateAmbientMaterial = catalogActions.updateAmbientMaterial;
  const setAmbientMaterialActive = catalogActions.setAmbientMaterialActive;
  const createAmbientCategory = catalogActions.createAmbientCategory;
  const updateAmbientCategory = catalogActions.updateAmbientCategory;
  const deleteAmbientCategory = catalogActions.deleteAmbientCategory;
  const createMaterialCategory = catalogActions.createMaterialCategory;
  const updateMaterialCategory = catalogActions.updateMaterialCategory;
  const deleteMaterialCategory = catalogActions.deleteMaterialCategory;
  const createHardwareCategory = catalogActions.createHardwareCategory;
  const updateHardwareCategory = catalogActions.updateHardwareCategory;
  const deleteHardwareCategory = catalogActions.deleteHardwareCategory;
  const createOptionGroup = catalogActions.createOptionGroup;
  const updateOptionGroup = catalogActions.updateOptionGroup;
  const deleteOptionGroup = catalogActions.deleteOptionGroup;
  const createCategory = catalogActions.createCategory;
  const updateCategory = catalogActions.updateCategory;
  const deleteCategory = catalogActions.deleteCategory;
  const createModule = catalogActions.createModule;
  const updateModule = catalogActions.updateModule;
  const deleteModule = useCallback(
    (id: string) => {
      catalogActions.deleteModule(id, (deletedId) => {
        if (editingModuleId === deletedId) {
          setEditingModuleId(null);
        }
      });
    },
    [catalogActions, editingModuleId],
  );
  const createStructure = catalogActions.createStructure;
  const updateStructure = catalogActions.updateStructure;
  const deleteStructure = catalogActions.deleteStructure;
  const setStructureActive = catalogActions.setStructureActive;
  const createComponent = catalogActions.createComponent;
  const updateComponent = catalogActions.updateComponent;
  const toggleComponentActive = catalogActions.toggleComponentActive;
  const createAgregado = catalogActions.createAgregado;
  const updateAgregado = catalogActions.updateAgregado;
  const offerAgregadoKitModels = catalogActions.offerAgregadoKitModels;
  const simulateAgregadoRecipe = catalogActions.simulateAgregadoRecipe;
  const applyAgregadoRecipe = catalogActions.applyAgregadoRecipe;
  const deleteAgregado = catalogActions.deleteAgregado;
  const createCustomer = useCallback(
    (draft: CustomerDraft) => {
      catalogActions.createCustomer(draft, {
        id: authUser?.id,
        role: authUser?.role,
        roles: authUser?.roles,
      });
    },
    [catalogActions, authUser?.id, authUser?.role, authUser?.roles],
  );
  const updateCustomer = useCallback(
    (id: string, draft: CustomerDraft) => {
      catalogActions.updateCustomer(id, draft, { role: authUser?.role, roles: authUser?.roles });
    },
    [catalogActions, authUser?.role, authUser?.roles],
  );
  const setCustomerActive = catalogActions.setCustomerActive;

  const saveWorkshopSettings = useCallback(
    async (settings: WorkshopSettings) => {
      try {
        await saveWorkshopSettingsAction(settings);
        // Sync local workspaceRef with the new state from the store.
        workspaceRef.current = useWorkspaceStore.getState().workspace ?? null;
        toast({ type: 'success', message: '✓ Preferencias del taller guardadas' });
      } catch {
        toast({
          type: 'error',
          message: 'No se pudieron guardar los ajustes',
        });
      }
    },
    [saveWorkshopSettingsAction, toast],
  );

  // F063: project handlers delegate to projectStore. App.tsx no longer owns
  // project reducer wrapper, draftToProjectMeta/resolveCustomerFromDraft helpers,
  // or workspaceRef reads for projects — they live in the store.
  // Cross-store handlers (createProject/updateProject/createFromTemplate) need
  // `catalog` + `authUser`; App.tsx wraps them in useCallback to inject those.
  const createProject = useCallback(
    (draft: ProjectDraft) => {
      if (!catalog) return;
      projectActions.createProject(draft, catalog, {
        id: authUser?.id,
        role: authUser?.role,
        roles: authUser?.roles,
      });
    },
    [projectActions, catalog, authUser?.id, authUser?.role, authUser?.roles],
  );
  const updateProject = useCallback(
    (id: string, draft: ProjectDraft) => {
      if (!catalog) return;
      projectActions.updateProject(id, draft, catalog, {
        role: authUser?.role,
        roles: authUser?.roles,
      });
    },
    [projectActions, catalog, authUser?.role, authUser?.roles],
  );
  const deleteProject = useCallback(
    (id: string) => {
      projectActions.deleteProject(id, (deletedId) => {
        if (selectedProjectId === deletedId) {
          navigate(pathForNav('quotes'));
        }
      });
    },
    [projectActions, selectedProjectId, navigate],
  );
  const markProjectProduced = useCallback(
    (id: string) => {
      if (!catalog) return;
      projectActions.markProjectProduced(
        id,
        catalog,
        selectedProjectId === id && profileDemand.status === 'ready' ? profileDemand.matrix : undefined,
      );
    },
    [projectActions, catalog, selectedProjectId, profileDemand],
  );
  const startEngineering = useCallback(
    (projectId: string) => {
      // Store action persists via saveProject (engineering_log column).
      projectActions.startEngineering(projectId, authUser?.id ?? 'unknown');
      navigate(engineeringProjectPath(projectId));
    },
    [authUser?.id, projectActions, navigate],
  );
  const restoreProjectVersion = useCallback(
    (id: string, version: number) => {
      projectActions.restoreProjectVersion(id, version);
    },
    [projectActions],
  );
  const duplicateProjectById = useCallback(
    async (id: string, draft?: ProjectDraft) => {
      await projectActions.duplicateProjectById(id, draft, catalog ?? undefined, {
        id: authUser?.id,
        role: authUser?.role,
        roles: authUser?.roles,
      });
    },
    [projectActions, catalog, authUser?.id, authUser?.role, authUser?.roles],
  );
  const saveAsTemplate = projectActions.saveAsTemplate;
  const createFromTemplate = useCallback(
    (templateId: string, draft: ProjectDraft) => {
      if (!catalog) return;
      projectActions.createFromTemplate(templateId, draft, catalog, {
        id: authUser?.id,
        role: authUser?.role,
        roles: authUser?.roles,
      });
    },
    [projectActions, catalog, authUser?.id, authUser?.role, authUser?.roles],
  );
  const deleteTemplate = projectActions.deleteTemplate;
  const addProjectItem = projectActions.addProjectItem;
  const updateProjectItem = projectActions.updateProjectItem;
  const removeProjectItem = projectActions.removeProjectItem;
  const restoreProjectItems = projectActions.restoreProjectItems;
  const updateProjectLevelChoices = projectActions.updateProjectLevelChoices;
  const updateMeasureDefaults = projectActions.updateMeasureDefaults;
  const updateInstallationChecklist = projectActions.updateInstallationChecklist;
  const updateKitchenLayout = projectActions.updateKitchenLayout;
  const planActor = useMemo(
    () =>
      authUser
        ? {
            userId: authUser.id,
            userName: authUser.name?.trim() || authUser.email || 'Usuario',
          }
        : undefined,
    [authUser],
  );
  // Use getState() so callbacks stay stable when project store patches
  // (useProjectStore() whole-state would change identity every save).
  const acquirePlanEditSession = useCallback(
    (projectId: string) => {
      if (!planActor) return false;
      return getProjectStoreState().acquirePlanEditSession(projectId, planActor);
    },
    [planActor],
  );
  const renewPlanEditSession = useCallback(
    (projectId: string) => {
      if (!planActor) return false;
      return getProjectStoreState().renewPlanEditSession(projectId, planActor);
    },
    [planActor],
  );
  const releasePlanEditSession = useCallback(
    (projectId: string) => {
      if (!planActor) return;
      getProjectStoreState().releasePlanEditSession(projectId, planActor.userId);
    },
    [planActor],
  );
  const applyScenarioB = projectActions.applyScenarioB;
  const importNestingResult = projectActions.importNestingResult;
  const setItemFloorStatus = projectActions.setItemFloorStatus;
  const recordProductionExport = projectActions.recordProductionExport;
  const ensureProductionRevisionOnProject =
    projectActions.ensureProductionRevision;

  // R5 #1068 — production/installation actions live in ./production/useProductionActions
  // (verbatim move; the actor roles are the only external input).
  const {
    handleFloorAdvance,
    handleAdvancePart,
    handleAdvanceUnit,
    handleGeneratePartExecutions,
    installationJobHandlers,
  } = useProductionActions({ actorRole, actorRoles });
  // R5 #1072 — material planning actions live in ./materials/useMaterialPlanning
  // (verbatim move; session user + purchasing derivations are the only externals).
  const { missingRequirements, planningByProject, planningHandlers } = useMaterialPlanning({
    authUser,
    requirementLinesFor,
  });

  // R5 #1074 — quality actions live in ./quality/useQualityActions (verbatim move).
  const { qualityHandlers, qualityByProject } = useQualityActions();

  // R5 #1080 — job costing lives in ./costing/useJobCosting (verbatim move;
  // the server-views loader effect below keeps its position and consumes the
  // server-view state from the hook).
  const {
    costingViewByProject,
    costingLabelsByMaterial,
    costingHandlers,
    costingServerViews,
    setCostingServerViews,
  } = useJobCosting({ authUser, showCosts: showFactoryCosts });

  // R5 #1082 — site survey actions live in ./survey/useSiteSurvey (verbatim move).
  const { surveyHandlers } = useSiteSurvey({ authUser });

  const canCaptureSurvey =
    session === 'auth' && anyRole(actorRoles, (r) => roleCanAppendProjectEvent(r, 'survey_captured'));
  const canVerifySurvey =
    session === 'auth' && anyRole(actorRoles, (r) => roleCanAppendProjectEvent(r, 'survey_verified'));
  const canApproveSurvey =
    session === 'auth' && anyRole(actorRoles, (r) => roleCanAppendProjectEvent(r, 'survey_measures_approved'));
  // #1831 — the server rejects technical workflow moves from other roles.
  const canUpdateTechnicalWorkflow =
    session === 'auth' && anyRole(actorRoles, roleCanUpdateTechnicalWorkflow);

  // OC-091 — transversal workspace navigation from the overview panel.
  const overviewNav = useMemo<ProjectOverviewNav>(
    () => ({
      onOpenInProduction: (projectId) => navigate(productionOrderPath(projectId, 'resumen')),
      onOpenEngineering: (projectId) => navigate(engineeringProjectPath(projectId)),
      onOpenShipments: (projectId) => navigate(shipmentDetailPath(projectId)),
      onOpenInstallation: (projectId) => navigate(installationDetailPath(projectId)),
    }),
    [navigate],
  );

  // Refresh the server costing views (real material valuation) for obras that
  // already have a costing payload — the baseline capture responses keep them
  // fresh afterwards.
  useEffect(() => {
    if (!showFactoryCosts) return;
    const repo = getRepository();
    if (!repo.getJobCosting) return;
    for (const project of projectActions.projects) {
      if (!project.costing || costingServerViews[project.id]) continue;
      void repo
        .getJobCosting(project.id)
        .then((view) => setCostingServerViews((prev) => ({ ...prev, [project.id]: view })))
        .catch(() => undefined);
    }
  }, [showFactoryCosts, getRepository, projectActions.projects, costingServerViews]);

  const costingView = showFactoryCosts;
  const canManageCosting =
    costingView &&
    session === 'auth' &&
    anyRole(actorRoles, (r) => roleCanAppendProjectEvent(r, 'cost_time_recorded'));
  const canCaptureCosting =
    costingView &&
    session === 'auth' &&
    anyRole(actorRoles, (r) => roleCanAppendProjectEvent(r, 'cost_baseline_captured'));
  const canRecordOtherCosting =
    costingView &&
    session === 'auth' &&
    anyRole(actorRoles, (r) => roleCanAppendProjectEvent(r, 'cost_other_recorded'));
  const canVoidCosting =
    costingView &&
    session === 'auth' &&
    anyRole(actorRoles, (r) => roleCanAppendProjectEvent(r, 'cost_entry_voided'));

  const handleFabricClaim = useCallback(async (projectId: string, sector: FabricStation): Promise<void> => {
    const repo = getRepository();
    if (!repo.claimProductionActivity) return;
    try {
      const activity = await repo.claimProductionActivity({ projectId, sector });
      setFabricActiveClaims((previous) => [...previous, {
        activityId: activity.id,
        projectId: activity.projectId,
        sector,
        operatorName: activity.operatorName,
        startedAt: activity.startedAt,
      }]);
    } catch (err) {
      toast({ type: 'error', message: err instanceof Error ? err.message : 'No se pudo iniciar la estación' });
    }
  }, [getRepository, toast]);

  const handleFabricFinish = useCallback(async (activityId: string, piecesCount: number): Promise<void> => {
    const repo = getRepository();
    if (!repo.finishProductionActivity) return;
    try {
      await repo.finishProductionActivity(activityId, { piecesCount });
      setFabricActiveClaims((previous) => previous.filter((claim) => claim.activityId !== activityId));
    } catch (err) {
      toast({ type: 'error', message: err instanceof Error ? err.message : 'No se pudo terminar la estación' });
      throw err;
    }
  }, [getRepository, toast]);

  const handleFabricBatchAdvance = useCallback(
    (projectId: string, itemIds: readonly string[], target: ItemFloorStatus) => {
      for (const itemId of itemIds) handleFloorAdvance(projectId, itemId, target);
    },
    [handleFloorAdvance],
  );

  // F120: batch confirmation renders a design-system modal in FabricScreen;
  // the shell only provides the message.
  const fabricBatchConfirmMessage = useCallback(
    (itemCount: number, target: ItemFloorStatus): string =>
      `¿Marcar ${itemCount} módulos como ${ITEM_FLOOR_STATUS_LABELS_ES[target]}? Cada avance queda registrado por separado.`,
    [],
  );

  // PROD-3.2: freeze OP revision when opening a plant-ready order.
  useEffect(() => {
    if (!routeProductionOrderId) return;
    ensureProductionRevisionOnProject(routeProductionOrderId);
  }, [routeProductionOrderId, ensureProductionRevisionOnProject]);

  const duplicateWithScenarioB = useCallback(
    (projectId: string, role: string, choiceId: string) => {
      projectActions.duplicateWithScenarioB(
        projectId,
        role,
        choiceId,
        (newId) => navigate(entityPath('quotes', newId)),
      );
    },
    [projectActions, navigate],
  );

  const exportCommercialScenarioPdf = useCallback(
    async (projectId: string, role: string, choiceId: string) => {
      const project = projects.find((p) => p.id === projectId);
      if (!project) return;
      const customerName = resolveCustomerName(project.customerId, customers);
      const res = await buildCommercialScenarioPdfExport(
        project,
        catalog!,
        role,
        choiceId,
        customerName,
      );
      if (res.ok) {
        deliverExcelFile(res.bytes, res.fileName);
        toast({ type: 'success', message: '✓ PDF Comparativo A/B descargado' });
      } else {
        toast({ type: 'error', message: res.message });
      }
    },
    [projects, customers, catalog, toast],
  );


  // F062: media helpers now delegate to catalogStore (which reads authToken
  // from workspaceStore). Toast on upload success/error stays here.
  // #460 SEC-3: the identity re-binds on mediaSeq so grant resolution during
  // this render is observable by memoized consumers down the tree.
  const resolveMediaUrl = useMemo(
    () => (url: string | undefined) => catalogActions.resolveMediaUrl(url),
    [catalogActions, mediaSeq],
  );
  const uploadCatalogImage = useCallback(
    async (file: File): Promise<string> => {
      try {
        const url = await catalogActions.uploadCatalogImage(file);
        toast({ type: 'success', message: '✓ Imagen subida' });
        return url;
      } catch (err) {
        toast({ type: 'error', message: 'No se pudo subir la imagen' });
        throw err;
      }
    },
    [catalogActions, toast],
  );


  /**
   * roadmap-screens 2a — every successful engineering export stamps
   * generatedBy/At on the project's engineering log (makes "Documentado"
   * reachable and dated on the landing).
   */
  const stampEngineeringGeneration = useCallback(
    (projectId?: string) => {
      const id = projectId ?? selectedProject?.id;
      if (!id) return;
      projectActions.recordEngineeringGeneration(id, authUser?.id ?? 'unknown');
    },
    [projectActions, authUser?.id, selectedProject?.id],
  );


  // #995: the canonical release's frozen routing program for the pack's
  // drilling annex — server truth for the exact released holes.
  const frozenDrillingFetcher = useCallback(
    async (projectId: string) => {
      if (session !== 'auth' || !authToken) return null;
      const project = projects.find((p) => p.id === projectId);
      const authority = project ? releaseAuthorityOf(project) : undefined;
      if (authority?.source !== 'canonical') return null;
      const snapshot = await shellApiClient.getProjectProductionManufacturingSnapshot(
        authToken,
        projectId,
        authority.releaseId,
      );
      return {
        releaseId: authority.releaseId,
        manufacturingFingerprint:
          authority.manufacturingFingerprint ??
          snapshot.release.manufacturingFingerprint,
        snapshot,
      };
    },
    [session, authToken, projects, shellApiClient],
  );

  // #1673: the plan scene of the project's canonical release (its exact
  // design revision) for the «Elevaciones» export and the pack — never the
  // live project. No canonical release (or local mode) → null.
  const releasedPlanFetcher = useCallback<ReleasedPlanFetcher>(
    async (projectId: string) => {
      if (session !== 'auth' || !authToken) return null;
      const project = projects.find((p) => p.id === projectId);
      const authority = project ? releaseAuthorityOf(project) : undefined;
      if (authority?.source !== 'canonical' || !authority.designRevisionId) return null;
      const scene = await shellApiClient.getPinnedPlanScene(authToken, projectId, authority.designRevisionId);
      return { scene, releaseNumber: authority.releaseNumber, releasedAt: authority.releasedAt ?? null };
    },
    [session, authToken, projects, shellApiClient],
  );

  const canPrintReleaseLabels =
    anyRole(actorRoles, roleCanExportProduction) || anyRole(actorRoles, roleCanReleaseProduction);
  // #682: the frozen labels of an obra's releases. Only the organization that
  // manufactures the obra prints them; any other one gets none.
  const releaseLabelsFor = useCallback(
    (projectId: string) => {
      const project = projects.find((p) => p.id === projectId);
      return session === 'auth' && authToken && project && canPrintReleaseLabels &&
        manufacturesProject(project, activeOrg?.id)
        ? createReleaseLabelsSource({ client: shellApiClient, token: authToken, project })
        : undefined;
    },
    [session, authToken, projects, shellApiClient, activeOrg?.id, canPrintReleaseLabels],
  );

  // #1990: the frozen hardware goes to the same roles and organization.
  const releaseHardwareFor = useCallback(
    (projectId: string) => {
      const project = projects.find((p) => p.id === projectId);
      return session === 'auth' && authToken && project && canPrintReleaseLabels &&
        manufacturesProject(project, activeOrg?.id)
        ? createReleaseHardwareLoader({ client: shellApiClient, token: authToken, projectId })
        : undefined;
    },
    [session, authToken, projects, shellApiClient, activeOrg?.id, canPrintReleaseLabels],
  );

  // F120: the 14 export/workflow handlers live in useExportHandlers.
  const {
    handleExportOptimizer,
    handleExportHardwareList,
    handleExportPieceLabels,
    handleExportModuleLabels,
    handleExportElevations,
    handleExportCncPilot,
    handleExportAssemblySheets,
    handleExportCutListCsv,
    handleExportDespiecePdf,
    handleExportCutPlanPdf,
    handleExportCutPlanDxf,
    handleExportCutPlanPtx,
    handleExportMachiningKdt,
    handleReleaseToDelivery,
    handleExportProductionPack,
    handleExportCommercialQuote,
    handleExportCommercialQuotePdf,
    buildCommercialQuotePdfForRevision,
  } = useExportHandlers({
    projects,
    selectedProject,
    catalog,
    frozenDrillingFetcher,
    releasedPlanFetcher,
    releaseLabelsFor,
    releaseHardwareFor,
    customers,
    session,
    actorRole,
    workspaceSettings: workspace?.settings,
    cuttingOutputSelectionState,
    machiningOutputSelectionState,
    showCosts,
    toast,
    stampEngineeringGeneration,
    recordProductionExport,
    updateProjectTechnicalWorkflow: projectActions.updateProjectTechnicalWorkflow,
  });

  const onEntitySelectionChange = useCallback(
    (section: EntitySection, id: string | null) => {
      if (section === 'quotes') {
        setExportErrors([]);
      }
      // Fase 3 UI: do not navigate away from /section/:id/edit. The editor
      // owns the URL while open; ModulesScreen's onSelectionChange effect can
      // still fire (e.g. when selectedId changes from null → id), but if we
      // are currently in edit mode we keep the URL stable.
      const currentPathname = locationPathnameRef.current;
      if (isEntityEditPath(currentPathname, section)) {
        return;
      }
      const target = id ? entityPath(section, id) : pathForNav(section);
      if (currentPathname !== target) {
        navigate(target);
      }
    },
    [navigate],
  );

  /** Screen-level selection callback for sections without a bespoke one. */
  const onAddOnsSelectionChange = useCallback(
    (id: string | null) => onEntitySelectionChange('addOns', id),
    [onEntitySelectionChange],
  );

  const onFinishesSelectionChange = useCallback(
    (id: string | null) => onEntitySelectionChange('finishes', id),
    [onEntitySelectionChange],
  );

  /**
   * Navigate to the inline editor route `/section/:id/edit` (Fase 3 UI).
   * Used by ModulesScreen / StructuresScreen / ComponentsScreen when the user
   * clicks "Editar" on the read-only detail. Replaces the old Modal LG flow.
   * For "Nuevo", the screen passes the NEW_ENTITY_ID sentinel.
   */
  const onEntityEditRequest = useCallback(
    (section: EntitySection, id: string | null) => {
      const currentPathname = locationPathnameRef.current;
      if (!id) {
        if (currentPathname !== pathForNav(section)) {
          navigate(pathForNav(section));
        }
        return;
      }
      const target =
        section === 'modules'
          ? moduleEditPath(id)
          : section === 'structures'
            ? `${entityPath(section, id)}/edit`
            : `${entityPath(section, id)}/edit`;
      if (currentPathname !== target) {
        navigate(target);
      }
    },
    [navigate],
  );

  const onProjectSelectionChange = useCallback(
    (projectId: string | null) => {
      onEntitySelectionChange('quotes', projectId);
    },
    [onEntitySelectionChange],
  );

  const onModuleSelectionChange = useCallback(
    (moduleId: string | null) => {
      onEntitySelectionChange('modules', moduleId);
    },
    [onEntitySelectionChange],
  );

  const onStructureSelectionChange = useCallback(
    (structureId: string | null) => {
      onEntitySelectionChange('structures', structureId);
    },
    [onEntitySelectionChange],
  );

  const onComponentSelectionChange = useCallback(
    (componentId: string | null) => {
      onEntitySelectionChange('components', componentId);
    },
    [onEntitySelectionChange],
  );

  // #326: enter a connected sales org — switch the org scope, then land on
  // the team screen to invite the store team.
  const onEnterConnectedOrg = useCallback(
    async (orgId: string, orgName: string, destination: 'users' | 'settings' = 'users') => {
      await selectOrg(orgId);
      if (useWorkspaceStore.getState().activeOrg?.id === orgId) {
        toast({ type: 'info', message: destination === 'users' ? `Estás en ${orgName}. Invitá al equipo del taller.` : `Estás en ${orgName}. Seguí en la pestaña Talleres vinculados.` });
        navigate(pathForNav(destination));
      } else {
        toast({
          type: 'error',
          message: 'No se pudo entrar al taller (¿tenés membresía activa?).',
        });
      }
    },
    [selectOrg, navigate],
  );

  const onNavigate = useCallback(
    (id: AppNavId) => {
      if (id === 'users' && !showAdminUsers) return;
      navigate(pathForNav(id));
    },
    [navigate, showAdminUsers],
  );

  // Loading / recover gate AFTER all hooks — never return early before useCallback/useMemo.
  if (workspaceLoadError) {
    return (
      <div
        className="workspace-load-error"
        role="alert"
        data-testid="workspace-load-error"
      >
        <div className="workspace-load-error__card">
          <h1 className="workspace-load-error__title">
            No se pudo cargar el espacio de trabajo
          </h1>
          <p className="workspace-load-error__message">{workspaceLoadError}</p>
          <div className="workspace-load-error__actions">
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => {
                window.location.reload();
              }}
            >
              Reintentar
            </button>
            <button
              type="button"
              className="btn btn--secondary"
              onClick={() => {
                // F118 S6: consistent demo recovery — clears error/loading
                // state and persists the seed in guest mode.
                void loadDemoWorkspace();
              }}
            >
              Usar datos demo
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!workspace || !catalog) {
    return (
      <PageLoading
        fullPage
        label="Cargando espacio de trabajo…"
        data-testid="workspace-loading"
      />
    );
  }

  const shellViewCtx = {
    refreshWorkspace: async () => {
      await loadWorkspace();
    },
    acquirePlanEditSession,
    actorRole,
    // #591: config object exists whenever the feature is reachable — on load
    // error it carries loadError + onRetry so the section stays visible.
    machineOutputConfig: {
      catalog: machineOutputReadModel?.catalog ?? null,
      selections: machineOutputSelections,
      resolved: machineOutputResolved,
      onSave: saveMachineOutputSelection,
      loadError: machineOutputLoadError,
      onRetry: refreshMachineOutput,
    },
    cuttingOutputTarget,
    machiningOutputTarget,
    resolveCuttingOutputTarget: resolveCuttingOutputTargetForPlan,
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
    authUser,
    onEnterConnectedOrg,
    actorRoles,
    activeOrg,
    organizationChoices,
    organizationSwitchLoading,
    organizationSwitchError,
    refreshOrganizationChoices: organizationSwitchRecoveryAvailable
      ? refreshOrganizationChoices
      : undefined,
    selectOrg,
    orgType: activeOrg?.type ?? null,
    loadManufacturers,
    backendBreakdown,
    boardOverrides,
    breakdownError,
    breakdownLoading,
    canAssignOwner,
    canDeleteProjects,
    canExportProduction,
    canMarkProduced,
    canMutateCatalog,
    canMutateCustomers,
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
    createHardwareKit: catalogActions.createHardwareKit,
    kitTemplates: catalogActions.kitTemplates,
    kitTemplatesLoading: catalogActions.kitTemplatesLoading,
    kitTemplatesError: catalogActions.kitTemplatesError,
    loadKitTemplates: catalogActions.loadKitTemplates,
    saveKitTemplate: catalogActions.saveKitTemplate,
    deleteKitTemplate: catalogActions.deleteKitTemplate,
    createMaterial,
    createMaterialCategory,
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
    handleExportMachiningKdt,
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
    canOverrideQc: session === 'auth' && anyRole(actorRoles, roleCanSuperviseFloor),
    handleLoadCocinaLopezDemo,
    handleOverridesChange,
    handleReceivePurchaseOrder,
    handleRecordStockMovement,
    handleReleaseToDelivery,
    handleSavePurchaseOrder,
    handleSaveSupplier,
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
    onProjectSelectionChange,
    onShowcaseUseInQuote,
    onShowcaseUseProjectAsReference,
    onStructureSelectionChange,
    optionGroups,
    ownerLabels,
    pendingGuestImport,
    pickingStates,
    pickingUnavailable,
    handlePickCanonical,
    planActor,
    presentId,
    projectActions,
    projectEstimates,
    projectRetailLines: serverEstimates.retailLines,
    projectPriceMissing: serverEstimates.priceMissing,
    projectQuote,
    projectTemplates,
    projects,
    projectsCreateKey,
    workspaceLoading,
    projectsForRole,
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
    sessionScope,
    setAmbientMaterialActive,
    setAnalyticsPeriod,
    setCustomerActive,
    setEdgeActive,
    setEditingModuleId,
    setHardwareActive,
    deleteHardware,
    createHardwareCategory,
    updateHardwareCategory,
    deleteHardwareCategory,
    createHardwareKitSystem,
    createInsertoForKit,
    addSystemHeight,
    editDrawerFamily,
    refreshDrawerFamily,
    checkDrawerFamilyHeightRemoval,
    removeDrawerFamilyHeight,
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
    enterSupportSession,
    isPlatformAdmin,
  };

  return (
    <>
      {supportInfo ? (
        <SupportBanner
          support={supportInfo}
          organization={activeOrg}
          exiting={supportExiting}
          onExit={() => void exitSupport()}
        />
      ) : null}
      <SessionDeadlineNotice />
      <ShellView ctx={shellViewCtx} />
    </>
  );
}
