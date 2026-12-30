/**
 * Container for all secondary modals in ProjectsScreen (CRUD, templates, 3D, etc.).
 */

import { useMemo, type ReactNode } from 'react';
import type {
  Agregado,
  Component,
  Customer,
  EdgeBand,
  FurnitureType,
  Hardware,
  MaterialBoard,
  MaterialCategory,
  Module,
  ModuleBaseMode,
  ModuleCategory,
  OptionChoices,
  OptionGroup,
  Project,
  ProjectItem,
  ProjectTemplate,
  QuoteBreakdown,
  Structure,
  WorkshopSettings,
} from '@granete/domain';
import { Project3DModal } from './Project3DModal';
import { ProjectAddItemModal } from './ProjectAddItemModal';
import { ProjectConfirmDeleteModal } from './ProjectConfirmDeleteModal';
import type { LoadManufacturers } from './ProjectManufacturerField';
import { ProjectMetaModal } from './ProjectMetaModal';
import { ProjectSaveAsTemplateModal } from './ProjectSaveAsTemplateModal';
import { ProjectTemplatePickerModal } from './ProjectTemplatePickerModal';
import { ProjectTemplatesManagementModal } from './ProjectTemplatesManagementModal';
import { ProjectPresentationMode } from './ProjectPresentationMode';
import { ProjectSpatialStudio } from './ProjectSpatialStudio';
import type { ProjectDraft } from '../projectHelpers';
import { quotedLinePrices } from '../quoteRevisionPresentation';
import type { ProjectDetailQuoteAuthority } from './projectDetailContext';

export interface ProjectModalsContainerProps {
  readonly selectedProject: Project | null;
  readonly modules: readonly Module[];
  readonly categories: readonly ModuleCategory[];
  readonly optionGroups: readonly OptionGroup[];
  readonly materials: readonly MaterialBoard[];
  readonly edges: readonly EdgeBand[];
  readonly hardware: readonly Hardware[];
  readonly catalogComponents?: readonly Component[];
  readonly catalogStructures?: readonly Structure[];
  readonly catalogAgregados?: readonly Agregado[];
  readonly customers: readonly Customer[];
  readonly workshopSettings?: WorkshopSettings | null;
  readonly canAssignOwner?: boolean;
  /** #1832 — passes through to ProjectMetaModal. */
  readonly canUpdateTechnicalWorkflow?: boolean;
  readonly assignableOwners?: readonly {
    readonly id: string;
    readonly name: string;
    readonly role?: string;
  }[];
  readonly loadManufacturers?: LoadManufacturers;
  readonly showCosts?: boolean;
  readonly canMutate?: boolean;
  readonly metaModalOpen: boolean;
  readonly metaEditingId: string | null;
  /** #1610: el modal opera sobre un duplicado (título propio + guardado asentado). */
  readonly metaDuplicateMode?: boolean;
  readonly metaDraft: ProjectDraft;
  readonly addItemModalOpen: boolean;
  readonly confirmDelete: boolean;
  readonly showPresentation: boolean;
  readonly showSpatialStudio: boolean;
  readonly show3DModal: boolean;
  readonly viewerItem: { item: ProjectItem; mod: Module } | null;
  readonly viewerQuoteRun: boolean;
  readonly templatePickerOpen: boolean;
  readonly saveAsTemplateOpen: boolean;
  readonly templatesManagementOpen: boolean;
  readonly projectTemplates?: readonly ProjectTemplate[];
  readonly catalogs: {
    readonly materials: readonly MaterialBoard[];
    readonly edges: readonly EdgeBand[];
    readonly hardware: readonly Hardware[];
  };
  readonly project3dCatalog: {
    readonly modules: readonly Module[];
    readonly structures?: readonly Structure[];
    readonly components?: readonly Component[];
    readonly materials: readonly MaterialBoard[];
    readonly edges: readonly EdgeBand[];
    readonly hardware: readonly Hardware[];
    readonly optionGroups: readonly OptionGroup[];
    readonly ambientMaterials?: readonly import('@granete/domain').AmbientMaterial[];
    readonly ambientCategories?: readonly import('@granete/domain').AmbientCategory[];
    readonly agregados?: readonly Agregado[];
  };
  readonly breakdown?: QuoteBreakdown | null;
  readonly projectEstimates?: Readonly<Record<string, number | null>>;
  /** projectId → price per line at the retail prices of a store (#455). */
  readonly projectRetailLines?: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly quoteAuthority?: ProjectDetailQuoteAuthority;
  readonly spatialBootstrap: {
    listFilter?: 'all' | 'unplaced' | 'placed';
    selectKey?: string | null;
  } | null;
  readonly planActor?: {
    readonly userId: string;
    readonly userName: string;
  };
  readonly resolveImageUrl?: (url: string | undefined) => string | undefined;
  readonly onCloseMetaModal: () => void;
  /** #1610: may return a promise — the modal awaits it to keep the draft on rejection. */
  readonly onSubmitMeta: (payload: ProjectDraft) => void | Promise<void>;
  readonly onCloseAddItemModal: () => void;
  readonly onAddItemSubmit: (payload: {
    moduleId: string;
    quantity: number;
    optionChoices: OptionChoices;
    measurePresetId?: string;
    baseMode?: ModuleBaseMode;
  }) => void;
  readonly onCancelDelete: () => void;
  readonly onConfirmDelete: (projectId: string) => void;
  readonly onClosePresentation: () => void;
  readonly onGoToProyectar?: () => void;
  /** F141 (#309): insert desde la biblioteca de Proyectar; devuelve el id del ítem creado. */
  readonly onInsertCatalogItem?: (moduleId: string) => string | null;
  /** F142: choice a nivel proyecto desde el dock de tableros. */
  readonly onUpdateProjectLevelChoice?: (
    groupCode: string,
    optionId: string,
  ) => void;
  /** F142: subgrupos de tableros para el dock de Proyectar. */
  readonly materialCategories?: readonly MaterialCategory[];
  readonly onAcquirePlanEdit?: () => boolean;
  readonly onRenewPlanEdit?: () => boolean;
  readonly onReleasePlanEdit?: () => void;
  readonly onCloseSpatialStudio: () => void;
  readonly onUpdateKitchenLayout?: (
    projectId: string,
    layout: import('@granete/domain').ProjectKitchenLayout,
  ) => void;
  readonly onUpdateItem?: (projectId: string, item: ProjectItem) => void;
  /** Elimina una línea de la cotización desde Proyectar (scope obra). */
  readonly onRemoveItem?: (projectId: string, itemId: string) => void;
  /** Re-inserta ítems eliminados (undo de Proyectar), con su id original. */
  readonly onRestoreItems?: (
    projectId: string,
    items: readonly ProjectItem[],
    order?: readonly string[],
  ) => void;
  readonly onClose3DModal: () => void;
  readonly onCloseTemplatePicker: () => void;
  readonly onConfirmFromTemplate: (payload: {
    templateId: string;
    draft: ProjectDraft;
  }) => void;
  readonly onCloseSaveAsTemplate: () => void;
  readonly onSaveAsTemplate?: (projectId: string, name: string) => void;
  readonly onCloseTemplatesManagement: () => void;
  readonly onDeleteTemplate: (templateId: string) => void;
}

export function ProjectModalsContainer({
  selectedProject,
  modules,
  categories,
  optionGroups,
  materials,
  edges,
  hardware,
  catalogComponents,
  catalogStructures,
  catalogAgregados,
  customers,
  workshopSettings,
  canAssignOwner,
  canUpdateTechnicalWorkflow,
  assignableOwners,
  loadManufacturers,
  showCosts,
  canMutate,
  metaModalOpen,
  metaEditingId,
  metaDuplicateMode = false,
  metaDraft,
  addItemModalOpen,
  confirmDelete,
  showPresentation,
  showSpatialStudio,
  show3DModal,
  viewerItem,
  viewerQuoteRun,
  templatePickerOpen,
  saveAsTemplateOpen,
  templatesManagementOpen,
  projectTemplates,
  catalogs,
  project3dCatalog,
  breakdown,
  projectEstimates = {},
  projectRetailLines,
  quoteAuthority,
  spatialBootstrap,
  planActor,
  resolveImageUrl,
  onCloseMetaModal,
  onSubmitMeta,
  onCloseAddItemModal,
  onAddItemSubmit,
  onCancelDelete,
  onConfirmDelete,
  onClosePresentation,
  onGoToProyectar,
  onInsertCatalogItem,
  onUpdateProjectLevelChoice,
  materialCategories = [],
  onAcquirePlanEdit,
  onRenewPlanEdit,
  onReleasePlanEdit,
  onCloseSpatialStudio,
  onUpdateKitchenLayout,
  onUpdateItem,
  onRemoveItem,
  onRestoreItems,
  onClose3DModal,
  onCloseTemplatePicker,
  onConfirmFromTemplate,
  onCloseSaveAsTemplate,
  onSaveAsTemplate,
  onCloseTemplatesManagement,
  onDeleteTemplate,
}: ProjectModalsContainerProps): ReactNode {
  // F147 — identidad estable del catálogo 3D: el literal inline rompía el
  // cache de resolveItemBom en cada render (cada move de drag re-resolvía el
  // BOM de TODOS los ítems).
  const studio3dCatalog = useMemo(
    () => ({
      ...project3dCatalog,
      structures: catalogStructures ?? [],
      components: catalogComponents ?? [],
    }),
    [project3dCatalog, catalogStructures, catalogComponents],
  );
  return (
    <>
      <ProjectMetaModal
        open={metaModalOpen}
        editingId={metaEditingId}
        duplicateMode={metaDuplicateMode}
        initialDraft={metaDraft}
        onClose={onCloseMetaModal}
        onSubmit={onSubmitMeta}
        customers={customers}
        canAssignOwner={canAssignOwner ?? false}
        assignableOwners={assignableOwners ?? []}
        loadManufacturers={loadManufacturers}
        showCosts={showCosts ?? false}
        canUpdateTechnicalWorkflow={canUpdateTechnicalWorkflow ?? false}
      />

      <ProjectAddItemModal
        open={addItemModalOpen}
        onClose={onCloseAddItemModal}
        onSubmit={onAddItemSubmit}
        modules={modules}
        categories={categories}
        optionGroups={optionGroups}
        catalogs={catalogs}
        catalogComponents={catalogComponents ?? []}
        catalogStructures={catalogStructures ?? []}
        catalogAgregados={catalogAgregados}
        projectLevelChoices={selectedProject?.projectLevelChoices ?? {}}
        measureDefaults={selectedProject?.measureDefaults}
      />

      <ProjectConfirmDeleteModal
        open={confirmDelete && selectedProject != null}
        projectName={selectedProject?.name ?? ''}
        onCancel={onCancelDelete}
        onConfirm={() => {
          if (selectedProject) onConfirmDelete(selectedProject.id);
        }}
      />

      {selectedProject ? (
        <ProjectPresentationMode
          open={showPresentation}
          project={selectedProject}
          modules={modules}
          customers={customers}
          optionGroups={optionGroups}
          catalog={{
            modules,
            structures: catalogStructures ?? [],
            components: catalogComponents ?? [],
            materials,
            edges,
            hardware,
            optionGroups,
          }}
          salePrice={
            breakdown?.salePrice ??
            (typeof projectEstimates[selectedProject.id] === 'number'
              ? (projectEstimates[selectedProject.id] as number)
              : null)
          }
          workshopName={workshopSettings?.workshopName}
          resolveMediaUrl={resolveImageUrl}
          onClose={onClosePresentation}
          onGoToProyectar={onGoToProyectar}
        />
      ) : null}

      {selectedProject && onUpdateKitchenLayout ? (() => {
        // #1375: if the project's authoring surface is SketchUp, Proyectar opens in viewer mode.
        // For guest/demo projects without an organization, Proyectar remains authoring by default.
        const isProyectar =
          selectedProject.authoringSurface === 'proyectar' ||
          (selectedProject.authoringSurface === undefined && !selectedProject.organizationId);
        const canEditProyectar = Boolean(canMutate && selectedProject.status === 'draft' && isProyectar);
        return (
          <ProjectSpatialStudio
            open={showSpatialStudio}
            project={selectedProject}
            modules={modules}
            categories={categories}
            catalog={studio3dCatalog}
            canEdit={canEditProyectar}
            resolveMediaUrl={resolveImageUrl}
            quoteSalePrice={
              breakdown?.salePrice ??
              (typeof projectEstimates[selectedProject.id] === 'number'
                ? (projectEstimates[selectedProject.id] as number)
                : null)
            }
            quotedLinePrices={quotedLinePrices(quoteAuthority, showCosts ?? false)}
            retailLinePrices={projectRetailLines?.[selectedProject.id]}
            bootstrap={spatialBootstrap}
            onInsertFromCatalog={
              canEditProyectar ? onInsertCatalogItem : undefined
            }
            onUpdateProjectLevelChoice={
              canEditProyectar ? onUpdateProjectLevelChoice : undefined
            }
            materialCategories={materialCategories}
            planActor={planActor}
            onAcquirePlanEdit={onAcquirePlanEdit}
            onRenewPlanEdit={onRenewPlanEdit}
            onReleasePlanEdit={onReleasePlanEdit}
            onClose={onCloseSpatialStudio}
            onChangeLayout={(layout) =>
              onUpdateKitchenLayout(selectedProject.id, layout)
            }
            onUpdateItem={
              canEditProyectar && onUpdateItem
                ? (item) => onUpdateItem(selectedProject.id, item)
                : undefined
            }
            onRemoveItem={
              canEditProyectar && onRemoveItem
                ? (itemId) => onRemoveItem(selectedProject.id, itemId)
                : undefined
            }
            onRestoreItems={
              canEditProyectar && onRestoreItems
                ? (items, order) =>
                    onRestoreItems(selectedProject.id, items, order)
                : undefined
            }
          />
        );
      })() : null}

      <Project3DModal
        open={show3DModal}
        project={selectedProject}
        catalog={studio3dCatalog}
        resolveMediaUrl={resolveImageUrl}
        focus={
          viewerQuoteRun || !viewerItem
            ? null
            : { item: viewerItem.item, module: viewerItem.mod }
        }
        onClose={onClose3DModal}
      />

      <ProjectTemplatePickerModal
        open={templatePickerOpen}
        templates={projectTemplates ?? []}
        customers={customers}
        workshopSettings={workshopSettings ?? null}
        onClose={onCloseTemplatePicker}
        onConfirm={onConfirmFromTemplate}
        loadManufacturers={loadManufacturers}
      />

      <ProjectSaveAsTemplateModal
        open={saveAsTemplateOpen}
        initialName={selectedProject?.name ?? ''}
        onClose={onCloseSaveAsTemplate}
        onConfirm={(name) => {
          if (selectedProject) {
            onSaveAsTemplate?.(selectedProject.id, name);
          }
        }}
      />

      <ProjectTemplatesManagementModal
        open={templatesManagementOpen}
        templates={projectTemplates ?? []}
        onClose={onCloseTemplatesManagement}
        onDeleteTemplate={onDeleteTemplate}
      />
    </>
  );
}
