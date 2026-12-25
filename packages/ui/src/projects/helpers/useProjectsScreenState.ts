/**
 * State hook for ProjectsScreen (search, filters, selection, modals, handlers).
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type {
  Agregado,
  AmbientCategory,
  AmbientMaterial,
  Component,
  Customer,
  EdgeBand,
  FurnitureType,
  Hardware,
  MaterialBoard,
  Module,
  ModuleBaseMode,
  OptionChoices,
  OptionGroup,
  Project,
  ProjectItem,
  ProjectTemplate,
  Structure,
  WorkshopSettings,
} from '@granete/domain';
import { isDeliveryAttention, localIsoDate, projectDeliveryInfo } from '@granete/domain';
import type { ProjectCommercialSummary } from '@granete/storage';
import { trackUsability } from '../../preview3d/usabilityBenchmark';
import { useDebouncedValue } from '../../common';
import { consumeRequestCreateKey } from '../../common/consumeRequestCreateKey';
import {
  emptyProjectDraft,
  projectToDraft,
  quickAddPayloadForModule,
  setItemOptionChoice,
  setItemOptionFinish,
  setProjectLevelChoice,
  validateItemQuantity,
  type ProjectDraft,
} from '../projectHelpers';
import {
  filterProjectsByCommercialStatus,
  sortProjectsForList,
  type CommercialSummariesStatus,
  type ProjectListSortKey,
  type QuoteCommercialStatusFilter,
} from '../quoteRevisionPresentation';

export interface UseProjectsScreenStateProps {
  readonly projects: readonly Project[];
  readonly commercialSummaries?: ReadonlyMap<string, ProjectCommercialSummary> | undefined;
  /** Dataset state of the summaries batch request (#642 / 2A): error/loading never filter as 'none'. */
  readonly commercialSummariesStatus?: CommercialSummariesStatus;
  readonly modules: readonly Module[];
  readonly materials: readonly MaterialBoard[];
  readonly edges: readonly EdgeBand[];
  readonly hardware: readonly Hardware[];
  readonly ambientMaterials?: readonly AmbientMaterial[];
  readonly ambientCategories?: readonly AmbientCategory[];
  readonly catalogComponents?: readonly Component[];
  readonly catalogStructures?: readonly Structure[];
  readonly catalogAgregados?: readonly Agregado[];
  readonly customers?: readonly Customer[];
  readonly optionGroups: readonly OptionGroup[];
  readonly workshopSettings?: WorkshopSettings | null;
  readonly requestCreateKey?: number;
  readonly openProjectId?: string | null;
  /** #1648: start with «Entregas en riesgo» active (dashboard deep link). */
  readonly initialDeliveryRiskOnly?: boolean;
  readonly autoPresentId?: string | null;
  readonly projectTemplates?: readonly ProjectTemplate[];
  readonly canMutate?: boolean;
  readonly onCreate: (draft: ProjectDraft) => void;
  readonly onUpdate: (id: string, draft: ProjectDraft) => void;
  readonly onDelete: (id: string) => void;
  readonly onDuplicate?: (id: string, draft?: ProjectDraft) => void | Promise<void>;
  readonly onCreateFromTemplate?: (templateId: string, draft: ProjectDraft) => void;
  readonly onDeleteTemplate?: (templateId: string) => void;
  readonly onAddItem: (
    projectId: string,
    input: {
      moduleId: string;
      quantity: number;
      optionChoices: OptionChoices;
      measurePresetId?: string;
      baseMode?: ModuleBaseMode;
    },
    /** F141: id del ítem creado, para colocar desde la biblioteca de Proyectar. */
  ) => string | undefined;
  readonly onUpdateItem: (projectId: string, item: ProjectItem) => void;
  readonly onUpdateKitchenLayout?: (
    projectId: string,
    layout: import('@granete/domain').ProjectKitchenLayout,
  ) => void;
  readonly onAcquirePlanEdit?: (projectId: string) => boolean;
  readonly onRenewPlanEdit?: (projectId: string) => boolean;
  readonly onReleasePlanEdit?: (projectId: string) => void;
  readonly onUpdateProjectLevelChoices?: (
    projectId: string,
    choices: OptionChoices,
  ) => void;
  readonly onSelectionChange?: (projectId: string | null) => void;
}

export function useProjectsScreenState({
  projects,
  commercialSummaries,
  commercialSummariesStatus = 'ready',
  modules,
  materials,
  edges,
  hardware,
  ambientMaterials = [],
  ambientCategories = [],
  catalogComponents = [],
  catalogStructures = [],
  catalogAgregados = [],
  customers = [],
  optionGroups,
  workshopSettings = null,
  requestCreateKey = 0,
  openProjectId = null,
  initialDeliveryRiskOnly = false,
  autoPresentId = null,
  projectTemplates,
  canMutate = true,
  onCreate,
  onUpdate,
  onDelete,
  onDuplicate,
  onCreateFromTemplate,
  onDeleteTemplate,
  onAddItem,
  onUpdateItem,
  onUpdateKitchenLayout,
  onAcquirePlanEdit,
  onRenewPlanEdit,
  onReleasePlanEdit,
  onUpdateProjectLevelChoices,
  onSelectionChange,
}: UseProjectsScreenStateProps) {
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search);
  const [statusFilter, setStatusFilter] =
    useState<QuoteCommercialStatusFilter>('all');
  // #1118 «¿qué mando hoy?» — actividad comercial descendente por defecto.
  const [sortKey, setSortKey] = useState<ProjectListSortKey>('recent');
  // #1648: «Entregas en riesgo» — atrasadas o que vencen esta semana.
  const [deliveryRiskOnly, setDeliveryRiskOnly] = useState(initialDeliveryRiskOnly);
  const today = localIsoDate(new Date());
  // Deep-link mount (refresh / post-login remount): seed from the URL so the
  // first paint already shows the detail instead of flashing the list.
  const [selectedId, setSelectedIdState] = useState<string | null>(() =>
    openProjectId && openProjectId !== '' ? openProjectId : null,
  );
  const [metaModalOpen, setMetaModalOpen] = useState(false);
  const [metaEditingId, setMetaEditingId] = useState<string | null>(null);
  const [duplicatingProjectId, setDuplicatingProjectId] = useState<string | null>(null);
  const [metaDraft, setMetaDraft] = useState<ProjectDraft>(() =>
    emptyProjectDraft(workshopSettings),
  );
  const [addItemModalOpen, setAddItemModalOpen] = useState(false);
  const [itemError, setItemError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showPresentation, setShowPresentationRaw] = useState(false);
  // F148 — única puerta de la presentación: toda apertura/cierre (menú, URL
  // ?present=, Escape, onGoToProyectar) queda como evento del benchmark.
  const setShowPresentation = (open: boolean) => {
    setShowPresentationRaw(open);
    trackUsability(open ? 'present_open' : 'present_close');
  };
  const [showSpatialStudio, setShowSpatialStudio] = useState(false);
  const [spatialBootstrap, setSpatialBootstrap] = useState<{
    listFilter?: 'all' | 'unplaced' | 'placed';
    selectKey?: string | null;
  } | null>(null);
  const [postAddPlaceCue, setPostAddPlaceCue] = useState(false);

  // Auto-open presentation when autoPresentId matches
  useEffect(() => {
    if (autoPresentId && selectedId === autoPresentId && !showPresentation) {
      setShowPresentation(true);
    }
  }, [autoPresentId, selectedId, showPresentation]);

  const [show3DModal, setShow3DModal] = useState(false);
  const [viewerItem, setViewerItem] = useState<{
    item: ProjectItem;
    mod: Module;
  } | null>(null);
  const [viewerQuoteRun, setViewerQuoteRun] = useState(false);
  const [confirmRemoveItemId, setConfirmRemoveItemId] = useState<string | null>(
    null,
  );
  const [templatePickerOpen, setTemplatePickerOpen] = useState(false);
  const [saveAsTemplateOpen, setSaveAsTemplateOpen] = useState(false);
  const [templatesManagementOpen, setTemplatesManagementOpen] = useState(false);

  const catalogs = useMemo(
    () => ({ materials, edges, hardware, agregados: catalogAgregados }),
    [materials, edges, hardware, catalogAgregados],
  );

  const project3dCatalog = useMemo(
    () => ({
      modules,
      structures: catalogStructures,
      components: catalogComponents,
      materials,
      edges,
      hardware,
      optionGroups,
      ambientMaterials,
      ambientCategories,
      agregados: catalogAgregados,
    }),
    [
      modules,
      catalogStructures,
      catalogComponents,
      materials,
      edges,
      hardware,
      optionGroups,
      ambientMaterials,
      ambientCategories,
      catalogAgregados,
    ],
  );

  // Commercial status chips only apply to a READY dataset: while loading or
  // failed, filtering by status would misclassify projects as 'none' (#642/2A).
  const commercialFiltersDisabled = commercialSummariesStatus !== 'ready';
  const deliveryRiskCount = useMemo(
    () => projects.filter((p) => isDeliveryAttention(projectDeliveryInfo(p, today))).length,
    [projects, today],
  );
  const filtered = useMemo(
    () =>
      sortProjectsForList(
        filterProjectsByCommercialStatus(
          projects,
          debouncedSearch,
          statusFilter,
          customers,
          commercialSummaries,
          commercialSummariesStatus,
        ).filter((p) => !deliveryRiskOnly || isDeliveryAttention(projectDeliveryInfo(p, today))),
        commercialSummaries,
        commercialSummariesStatus === 'ready',
        sortKey,
      ),
    [projects, debouncedSearch, statusFilter, customers, commercialSummaries, commercialSummariesStatus, sortKey, deliveryRiskOnly, today],
  );

  const selectedProject =
    selectedId !== null
      ? (projects.find((p) => p.id === selectedId) ?? null)
      : null;

  const selectedProjectId = selectedProject?.id;
  const handleAcquirePlanEdit = useCallback((): boolean => {
    if (!selectedProjectId || !onAcquirePlanEdit) return false;
    return onAcquirePlanEdit(selectedProjectId);
  }, [selectedProjectId, onAcquirePlanEdit]);

  const handleRenewPlanEdit = useCallback((): boolean => {
    if (!selectedProjectId || !onRenewPlanEdit) return false;
    return onRenewPlanEdit(selectedProjectId);
  }, [selectedProjectId, onRenewPlanEdit]);

  const handleReleasePlanEdit = useCallback((): void => {
    if (!selectedProjectId || !onReleasePlanEdit) return;
    onReleasePlanEdit(selectedProjectId);
  }, [selectedProjectId, onReleasePlanEdit]);

  // Selection contract (mirrors useRoutableEntitySelection): URL → state
  // restores WITHOUT notifying the shell again (it owns the URL already);
  // only local intent (clicks, deletes) publishes state → URL. The previous
  // unconditional publish effect echoed the mount-time null/restore back to
  // the router and produced a /quotes ↔ /quotes/:id navigation loop.
  const selectProject = useCallback(
    (id: string | null) => {
      setSelectedIdState(id);
      onSelectionChange?.(id);
    },
    [onSelectionChange],
  );

  // URL → state restore. Deliberately uses the raw setter (no publish):
  // the shell already owns the URL for this id. Open dialogs are reset only
  // when the URL moves to another project: `projects` also changes on every
  // save response, and that must not close a form the user is filling in. The
  // same holds on the list (no id), and when the URL only confirms the project
  // the user already opened here.
  const restoredIdRef = useRef<string | null>(null);
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  useEffect(() => {
    if (openProjectId == null || openProjectId === '') {
      if (restoredIdRef.current === null) return;
      restoredIdRef.current = null;
      setSelectedIdState(null);
      setConfirmDelete(false);
      setConfirmRemoveItemId(null);
      setItemError(null);
      setAddItemModalOpen(false);
      setMetaModalOpen(false);
      return;
    }
    if (!projects.some((p) => p.id === openProjectId)) return;
    const alreadyOpen =
      restoredIdRef.current === openProjectId || selectedIdRef.current === openProjectId;
    restoredIdRef.current = openProjectId;
    setSelectedIdState(openProjectId);
    if (alreadyOpen) return;
    setConfirmDelete(false);
    setConfirmRemoveItemId(null);
    setItemError(null);
    setAddItemModalOpen(false);
    setMetaModalOpen(false);
  }, [openProjectId, projects]);

  useEffect(() => {
    if (!consumeRequestCreateKey('projects', requestCreateKey)) return;
    setMetaEditingId(null);
    setDuplicatingProjectId(null);
    setMetaDraft(emptyProjectDraft(workshopSettings));
    setMetaModalOpen(true);
  }, [requestCreateKey, workshopSettings]);

  // Ids observed in previous renders: lets us distinguish "project deleted"
  // (was known, now gone → clear + notify) from "projects still loading"
  // (deep-linked id not seen yet → wait, never wipe the URL handoff).
  const seenProjectIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    for (const project of projects) seenProjectIdsRef.current.add(project.id);
  }, [projects]);

  useEffect(() => {
    if (
      selectedId &&
      seenProjectIdsRef.current.has(selectedId) &&
      !projects.some((p) => p.id === selectedId)
    ) {
      setSelectedIdState(null);
      onSelectionChange?.(null);
      setConfirmDelete(false);
    }
  }, [projects, selectedId, onSelectionChange]);

  const closeMetaModal = () => {
    setMetaModalOpen(false);
    setMetaEditingId(null);
    setDuplicatingProjectId(null);
  };

  const closeAddItemModal = () => {
    setAddItemModalOpen(false);
  };

  const startCreate = () => {
    setMetaEditingId(null);
    setDuplicatingProjectId(null);
    setMetaDraft(emptyProjectDraft(workshopSettings));
    setMetaModalOpen(true);
  };

  const startFromTemplate = () => {
    if (!projectTemplates || projectTemplates.length === 0) return;
    setTemplatePickerOpen(true);
  };

  const confirmFromTemplate = (payload: {
    templateId: string;
    draft: ProjectDraft;
  }) => {
    if (!onCreateFromTemplate) return;
    onCreateFromTemplate(payload.templateId, payload.draft);
    setTemplatePickerOpen(false);
  };

  const startSaveAsTemplate = () => {
    if (!selectedProject) return;
    setSaveAsTemplateOpen(true);
  };

  const requestDeleteTemplate = (templateId: string) => {
    if (!onDeleteTemplate) return;
    onDeleteTemplate(templateId);
  };

  const startEditMeta = (project: Project) => {
    setMetaEditingId(project.id);
    setDuplicatingProjectId(null);
    setMetaDraft(projectToDraft(project, customers));
    setMetaModalOpen(true);
  };

  const startDuplicate = (project: Project) => {
    setMetaEditingId(null);
    setDuplicatingProjectId(project.id);
    setMetaDraft({
      ...projectToDraft(project, customers),
      name: `${project.name} (copia)`,
      status: 'draft',
    });
    setMetaModalOpen(true);
  };

  const openDetail = (project: Project) => {
    selectProject(project.id);
    setConfirmDelete(false);
    setConfirmRemoveItemId(null);
    setItemError(null);
  };

  const backToList = () => {
    setPostAddPlaceCue(false);
    selectProject(null);
    setConfirmDelete(false);
    setConfirmRemoveItemId(null);
    setItemError(null);
    setAddItemModalOpen(false);
    setMetaModalOpen(false);
    setDuplicatingProjectId(null);
  };

  const handleSubmitMeta = async (payload: ProjectDraft) => {
    if (metaEditingId) {
      onUpdate(metaEditingId, payload);
      closeMetaModal();
      return;
    }
    if (duplicatingProjectId) {
      try {
        await onDuplicate?.(duplicatingProjectId, payload);
      } catch {
        // Rechazo del servidor: el modal queda ABIERTO con lo editado intacto
        // (#1610, paridad #1009 S3/#1019 C1); el error ya viaja por el toast
        // del store y el usuario puede corregir y reintentar.
        return;
      }
      closeMetaModal();
      return;
    }
    onCreate(payload);
    closeMetaModal();
  };

  const openAddItemModal = () => {
    setItemError(null);
    setAddItemModalOpen(true);
  };

  const handleAddItemSubmit = (payload: {
    moduleId: string;
    quantity: number;
    optionChoices: OptionChoices;
    measurePresetId?: string;
    baseMode?: ModuleBaseMode;
  }) => {
    if (!selectedId) return;
    onAddItem(selectedId, payload);
    closeAddItemModal();
    if (onUpdateKitchenLayout && canMutate) {
      if (showSpatialStudio) {
        setSpatialBootstrap({ listFilter: 'unplaced', selectKey: null });
      } else {
        setPostAddPlaceCue(true);
      }
    }
  };

  /**
   * F141 (#309): inserción rápida desde la biblioteca de Proyectar. Mismo
   * seeding que el modal (quickAddPayloadForModule) y mismo camino de
   * persistencia (onAddItem); devuelve el id del ítem creado para que el
   * studio lo coloque, o null si no se pudo crear.
   */
  const insertCatalogItem = (moduleId: string): string | null => {
    if (!selectedId || !selectedProject || !canMutate) return null;
    const mod = modules.find((m) => m.id === moduleId);
    if (!mod) return null;
    const payload = quickAddPayloadForModule(mod, {
      optionGroups,
      catalogComponents,
      catalogStructures,
      catalogAgregados,
      projectLevelChoices: selectedProject.projectLevelChoices,
      measureDefaults: selectedProject.measureDefaults,
    });
    return onAddItem(selectedId, payload) ?? null;
  };

  const openSpatialStudioUnplaced = () => {
    setPostAddPlaceCue(false);
    setSpatialBootstrap({ listFilter: 'unplaced', selectKey: null });
    setShowSpatialStudio(true);
  };

  const updateItemMeasurePreset = (item: ProjectItem, measurePresetId: string) => {
    if (!selectedId) return;
    setItemError(null);
    onUpdateItem(selectedId, {
      ...item,
      measurePresetId: measurePresetId || undefined,
    });
  };

  const updateItemQuantity = (item: ProjectItem, quantity: number) => {
    if (!selectedId) return;
    const qtyErr = validateItemQuantity(quantity);
    if (qtyErr) {
      setItemError(qtyErr);
      return;
    }
    setItemError(null);
    onUpdateItem(selectedId, { ...item, quantity });
  };

  const updateItemChoice = (
    item: ProjectItem,
    groupCode: string,
    optionId: string,
  ) => {
    if (!selectedId) return;
    const optionChoices = setItemOptionChoice(
      item.optionChoices,
      groupCode,
      optionId,
    );
    // #1209: a hardware change orphans the finish choice of the old
    // hardware — drop it instead of freezing a finish against the wrong
    // offer (the freeze would reject it anyway).
    const optionFinishes = setItemOptionFinish(
      item.optionFinishes,
      groupCode,
      '',
    );
    onUpdateItem(selectedId, { ...item, optionChoices, optionFinishes });
  };

  const updateItemFinish = (
    item: ProjectItem,
    groupCode: string,
    finishId: string,
  ) => {
    if (!selectedId) return;
    const optionFinishes = setItemOptionFinish(
      item.optionFinishes,
      groupCode,
      finishId,
    );
    onUpdateItem(selectedId, { ...item, optionFinishes });
  };

  const updateProjectLevelChoice = (groupCode: string, optionId: string) => {
    if (!selectedId || !selectedProject || !onUpdateProjectLevelChoices) return;
    const choices = setProjectLevelChoice(
      selectedProject.projectLevelChoices,
      groupCode,
      optionId,
    );
    onUpdateProjectLevelChoices(selectedId, choices);
  };

  const handleDelete = (id: string) => {
    // #1846 W3: the project stays selected until the server confirms the
    // deletion — the shell leaves the detail on success; a refusal keeps the
    // user on the project with the server's reason.
    onDelete(id);
    setConfirmDelete(false);
  };

  const isTrulyEmpty = projects.length === 0;
  const isFilterEmpty = !isTrulyEmpty && filtered.length === 0;

  return {
    search,
    setSearch,
    statusFilter,
    setStatusFilter,
    sortKey,
    setSortKey,
    deliveryRiskOnly,
    setDeliveryRiskOnly,
    deliveryRiskCount,
    today,
    commercialFiltersDisabled,
    selectedId,
    /** Local intent selection (state + URL). Raw state stays internal. */
    setSelectedId: selectProject,
    selectedProject,
    metaModalOpen,
    metaEditingId,
    duplicatingProjectId,
    metaDraft,
    addItemModalOpen,
    itemError,
    setItemError,
    confirmDelete,
    setConfirmDelete,
    showPresentation,
    setShowPresentation,
    showSpatialStudio,
    setShowSpatialStudio,
    spatialBootstrap,
    setSpatialBootstrap,
    postAddPlaceCue,
    setPostAddPlaceCue,
    show3DModal,
    setShow3DModal,
    viewerItem,
    setViewerItem,
    viewerQuoteRun,
    setViewerQuoteRun,
    confirmRemoveItemId,
    setConfirmRemoveItemId,
    templatePickerOpen,
    setTemplatePickerOpen,
    saveAsTemplateOpen,
    setSaveAsTemplateOpen,
    templatesManagementOpen,
    setTemplatesManagementOpen,
    catalogs,
    project3dCatalog,
    filtered,
    isTrulyEmpty,
    isFilterEmpty,
    handleAcquirePlanEdit,
    handleRenewPlanEdit,
    handleReleasePlanEdit,
    closeMetaModal,
    closeAddItemModal,
    startCreate,
    startFromTemplate,
    confirmFromTemplate,
    startSaveAsTemplate,
    requestDeleteTemplate,
    startEditMeta,
    startDuplicate,
    openDetail,
    backToList,
    handleSubmitMeta,
    openAddItemModal,
    handleAddItemSubmit,
    insertCatalogItem,
    openSpatialStudioUnplaced,
    updateItemMeasurePreset,
    updateItemQuantity,
    updateItemChoice,
    updateItemFinish,
    updateProjectLevelChoice,
    handleDelete,
  };
}
