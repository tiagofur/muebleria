/**
 * Production workspace shell: queue list OR order hub (PROD-0.1).
 */

import { useMemo, useState, type ReactNode } from 'react';
import type {
  Catalog,
  HardwarePurchaseRow,
  ItemFloorStatus,
  Module,
  NestingImportResult,
  PieceLabel,
  ModuleLabel,
  ProductionCutRow,
  Project,
} from '@granete/domain';
import {
  ensureProductionRevision,
  generateCutRows,
  generateHardwareList,
  generatePieceLabels,
  generateModuleLabels,
  getProductionStaleInfo,
  labelAuthorityOf,
  listProductionSpaceOptions,
  PRODUCTION_SCOPE_ALL,
  projectScopedToProductionSpace,
  releaseAuthorityOf,
  releaseWorkContinuityOf,
} from '@granete/domain';
import { EmptyState, PageLoading } from '../common';
import { Factory } from 'lucide-react';
import { ProductionQueue, type ProductionQueueProps } from './ProductionQueue';
import {
  ProductionOrderHub,
  type EngineeringReleaseStateEvidence,
} from './ProductionOrderHub';
import type { ReleaseLabelsSource } from './ReleaseLabelsPanel';
import type { ReleaseWorkControls } from './ReleaseWorkControl';
import type { FabricActiveClaim } from './fabricProjectCards';
import type { Module3DCatalogInput } from '../modules/module3dPreview';
import {
  buildProductionOrderReadiness,
  PRODUCTION_ORDER_TAB_LABELS,
  HUB_TABS,
  projectAllowsProductionOrder,
  type ProductionOrderTab,
} from './productionOrderModel';

export type ProductionWorkspaceProps = {
  readonly projects: readonly Project[];
  /** When set, shows hub for this project id. */
  readonly orderProjectId: string | null;
  readonly orderTab: ProductionOrderTab;
  readonly onOrderTabChange: (tab: ProductionOrderTab) => void;
  readonly onOpenOrder: (projectId: string) => void;
  readonly onBackToQueue: () => void;
  readonly onOpenDesign: (projectId: string) => void;
  readonly customerLabelFor: (customerId: string) => string;
  readonly salePriceFor: (projectId: string) => number | null;
  /**
   * Resolve cut rows for readiness. Return null on domain failure
   * (optional error message via second form).
   */
  readonly resolveCutRows: (projectId: string) => {
    readonly rows: readonly ProductionCutRow[] | null;
    readonly error?: string | null;
  };
  readonly resolveHardware?: (projectId: string) => {
    readonly rows: readonly HardwarePurchaseRow[] | null;
    readonly error?: string | null;
  };
  readonly onExportOptimizer: (projectId: string) => void | Promise<void>;
  readonly onExportHardware: (projectId: string) => void | Promise<void>;
  /** Etiquetas tab / labels PDF — hub passes scoped labels + copy mode. */
  readonly onExportPieceLabels?: (
    projectId: string,
    labels: readonly PieceLabel[],
    options: { readonly perUnit: boolean },
  ) => void | Promise<void>;
  readonly onExportModuleLabels?: (
    projectId: string,
    labels: readonly ModuleLabel[],
  ) => void | Promise<void>;
  readonly onExportProductionPack?: (projectId: string) => void | Promise<void>;
  readonly onExportElevations?: (projectId: string) => void | Promise<void>;
  readonly onExportCutListCsv?: (projectId: string) => void | Promise<void>;
  readonly onMarkProduced: (projectId: string) => void;
  readonly exportBusy?: boolean;
  readonly loading?: boolean;
  readonly cutRowsFor?: ProductionQueueProps['cutRowsFor'];
  /** PROD-0.4 / 1.x / 2.x */
  readonly modules?: readonly Module[];
  readonly catalog3d?: Module3DCatalogInput | null;
  readonly catalog?: Catalog | null;
  readonly resolveMediaUrl?: (url: string | undefined) => string | undefined;
  readonly hideHardwareCosts?: boolean;
  /** #1151 P2: gate del dato comercial «Cotizado» en el hub. */
  readonly showCosts?: boolean;
  readonly onImportNesting?: (
    projectId: string,
    nesting: NestingImportResult,
  ) => void;
  readonly canImportNesting?: boolean;
  readonly onSetFloorStatus?: (
    projectId: string,
    itemId: string,
    status: ItemFloorStatus,
  ) => void;
  readonly canSetFloorStatus?: boolean;
  readonly onExportCncPilot?: (projectId: string) => void | Promise<void>;
  readonly onExportAssemblySheets?: (projectId: string) => void | Promise<void>;
  /** Active cutting/floor claims — used to filter the "Ya en producción" queue. */
  readonly activeClaims?: readonly FabricActiveClaim[];
  /**
   * P0-2c (pre-demo audit): resolves an order id against the UNFILTERED
   * project list. An accepted project without materialsRelease is filtered
   * out of the queue; without this lookup the order screen dead-ended with
   * "Orden no encontrada" instead of explaining the missing warehouse
   * release step.
   */
  readonly lookupProject?: (projectId: string) => Project | undefined;
  /** Navigate to the warehouse queue where materials can be released. */
  readonly onOpenWarehouse?: () => void;
  /**
   * #768 — navigate to the engineering workspace of the obra's canonical
   * release authority (next step / new revision; navigation only).
   */
  readonly onOpenEngineering?: (projectId: string, releaseId: string) => void;
  /**
   * #768 — durable per-release Engineering state of the ORDER project's
   * canonical authority, resolved by the shell through the existing read.
   */
  readonly orderEngineeringState?: EngineeringReleaseStateEvidence;
  /** #741 — commands over the work of the exact release that owns it. */
  readonly releaseWorkControlsFor?: (
    projectId: string,
    releaseId: string,
  ) => ReleaseWorkControls | undefined;
  /** #682 — frozen labels of the releases of an obra. */
  readonly releaseLabelsFor?: (projectId: string) => ReleaseLabelsSource | undefined;
};

export function ProductionWorkspace({
  projects,
  orderProjectId,
  orderTab,
  onOrderTabChange,
  onOpenOrder,
  onBackToQueue,
  onOpenDesign,
  customerLabelFor,
  salePriceFor,
  resolveCutRows,
  onExportOptimizer,
  onExportHardware,
  onExportPieceLabels,
  onExportModuleLabels,
  onExportProductionPack,
  onExportElevations,
  onExportCutListCsv,
  onMarkProduced,
  exportBusy = false,
  loading = false,
  cutRowsFor,
  modules = [],
  catalog3d = null,
  catalog = null,
  resolveMediaUrl,
  resolveHardware,
  hideHardwareCosts = false,
  showCosts = false,
  onImportNesting,
  canImportNesting = false,
  onSetFloorStatus,
  canSetFloorStatus = false,
  onExportCncPilot,
  onExportAssemblySheets,
  activeClaims = [],
  lookupProject,
  onOpenWarehouse,
  onOpenEngineering,
  orderEngineeringState,
  releaseWorkControlsFor,
  releaseLabelsFor,
}: ProductionWorkspaceProps): ReactNode {
  const [productionScopeId, setProductionScopeId] =
    useState<string>(PRODUCTION_SCOPE_ALL);

  const orderProject = useMemo(() => {
    if (!orderProjectId) return null;
    return projects.find((p) => p.id === orderProjectId) ?? null;
  }, [orderProjectId, projects]);

  const labelItemIds = useMemo(
    () =>
      orderProject && productionScopeId !== PRODUCTION_SCOPE_ALL
        ? new Set(
            projectScopedToProductionSpace(orderProject, productionScopeId).items.map(
              (item) => item.id,
            ),
          )
        : null,
    [orderProject, productionScopeId],
  );

  // #1151 P1: deep links a tabs técnicas (modulos/despiece/vistas/
  // optimizacion) son rutas válidas pero el hub sólo pinta HUB_TABS —
  // clamp a Resumen + aviso con salida a Proyectos.
  const orderTabIsTechnical = !(HUB_TABS as readonly string[]).includes(orderTab);
  const hubTab = (orderTabIsTechnical ? 'resumen' : orderTab) as ProductionOrderTab;

  if (orderProjectId && loading && !orderProject) {
    // #1151 P1: datos en vuelo con deep link — nunca «Orden no encontrada».
    return (
      <section className="prod-hub" aria-label="Producción">
        <PageLoading label="Cargando orden de producción…" />
      </section>
    );
  }

  if (orderProjectId) {
    if (!orderProject) {
      // P0-2c: the queue filter (isProductionReady) hides accepted projects
      // without materialsRelease and non-accepted ones. Resolve the id
      // against the unfiltered list and explain the real next step instead
      // of claiming the order does not exist.
      const unfiltered = lookupProject?.(orderProjectId);
      if (unfiltered && projectAllowsProductionOrder(unfiltered)) {
        return (
          <section className="prod-hub" data-testid="prod-order-pending-release">
            <EmptyState
              variant="empty"
              icon={Factory}
              title="Falta liberar materiales"
              description="Paso 1: abrí Almacén y completá el picking. Paso 2: liberá los materiales al piso. La obra entrará automáticamente a la cola de producción."
              actionLabel={onOpenWarehouse ? 'Ir a Almacén' : 'Ver cotización'}
              onAction={() =>
                onOpenWarehouse ? onOpenWarehouse() : onOpenDesign(unfiltered.id)
              }
              secondaryActionLabel="Volver a la cola"
              onSecondaryAction={onBackToQueue}
            />
          </section>
        );
      }
      if (unfiltered && !projectAllowsProductionOrder(unfiltered)) {
        return (
          <section className="prod-hub" data-testid="prod-order-not-ready">
            <EmptyState
              variant="empty"
              icon={Factory}
              title="Aún no está en fábrica"
              description="La orden de producción se habilita cuando la cotización está aceptada o ya en producción."
              actionLabel="Ver cotización / diseño"
              onAction={() => onOpenDesign(unfiltered.id)}
              secondaryActionLabel="Volver a la cola"
              onSecondaryAction={onBackToQueue}
            />
          </section>
        );
      }
      return (
        <section className="prod-hub" data-testid="prod-order-missing">
          <EmptyState
            variant="empty"
            icon={Factory}
            title="Orden no encontrada"
            description="Esa obra no está en la cola de producción o no tenés acceso."
            actionLabel="Volver a la cola"
            onAction={onBackToQueue}
          />
        </section>
      );
    }

    if (!projectAllowsProductionOrder(orderProject)) {
      return (
        <section className="prod-hub" data-testid="prod-order-not-ready">
          <EmptyState
            variant="empty"
            icon={Factory}
            title="Aún no está en fábrica"
            description="La orden de producción se habilita cuando la cotización está aceptada o ya en producción."
            actionLabel="Ver cotización / diseño"
            onAction={() => onOpenDesign(orderProject.id)}
            secondaryActionLabel="Volver a la cola"
            onSecondaryAction={onBackToQueue}
          />
        </section>
      );
    }

    const spaceOptions = listProductionSpaceOptions(orderProject);
    const scopedProject = projectScopedToProductionSpace(
      orderProject,
      productionScopeId,
    );

    // Full-project cut for export readiness path; scoped UI recomputes from items.
    const cut = resolveCutRows(orderProject.id);
    let scopedCutRows = cut.rows;
    let scopedCutError = cut.error;
    if (
      productionScopeId !== PRODUCTION_SCOPE_ALL &&
      catalog &&
      scopedProject.items.length >= 0
    ) {
      try {
        scopedCutRows = generateCutRows(scopedProject, catalog);
        scopedCutError = null;
      } catch (err) {
        scopedCutRows = null;
        scopedCutError =
          err instanceof Error ? err.message : 'Error al resolver despiece';
      }
    }

    const readiness = buildProductionOrderReadiness({
      project: scopedProject,
      cutRows: scopedCutRows,
      cutListError: scopedCutError,
    });
    let hardware: {
      readonly rows: readonly HardwarePurchaseRow[] | null;
      readonly error?: string | null;
    } = resolveHardware
      ? resolveHardware(orderProject.id)
      : { rows: null, error: null };
    if (productionScopeId !== PRODUCTION_SCOPE_ALL && catalog) {
      try {
        hardware = { rows: generateHardwareList(scopedProject, catalog), error: null };
      } catch (err) {
        hardware = {
          rows: null,
          error:
            err instanceof Error ? err.message : 'Error al resolver herrajes',
        };
      }
    }
    // #682 — an obra with a release prints its frozen labels; only the obras
    // from before the releases resolve them from the live data.
    let pieceLabels: readonly PieceLabel[] | null = null;
    let pieceLabelsError: string | null = null;
    let moduleLabels: readonly ModuleLabel[] | null = null;
    let moduleLabelsError: string | null = null;
    if (catalog && labelAuthorityOf(orderProject).kind === 'live') {
      try {
        pieceLabels = generatePieceLabels(scopedProject, catalog);
      } catch (err) {
        pieceLabelsError =
          err instanceof Error ? err.message : 'Error al resolver etiquetas de piezas';
      }
      try {
        moduleLabels = generateModuleLabels(scopedProject, catalog, {
          customerName: customerLabelFor(orderProject.customerId),
          revision: orderProject.production?.revision?.toString(),
        });
      } catch (err) {
        moduleLabelsError =
          err instanceof Error ? err.message : 'Error al resolver etiquetas de muebles';
      }
    }
    // Ensure OP revision exists for plant-ready projects (display only; persist via store on export/floor).
    const projectForHubBase =
      orderProject.status === 'accepted' || orderProject.status === 'produced'
        ? ensureProductionRevision(orderProject, new Date().toISOString())
        : orderProject;
    const projectForHub = {
      ...projectScopedToProductionSpace(projectForHubBase, productionScopeId),
      production: projectForHubBase.production,
    };
    const staleInfo = getProductionStaleInfo(projectForHubBase);
    // #741 PR 1: work-release continuity — the executions belong to a
    // release older than the canonical authority while physical progress
    // exists. Informative banner only; the server owns the blocking.
    const releaseContinuity = releaseWorkContinuityOf(orderProject);
    // #768 — navigation targets for the stepper's next step and the
    // continuity banner: the obra's canonical authority release.
    const authority = releaseAuthorityOf(orderProject);
    const openAuthorityEngineering = onOpenEngineering
      ? () => {
          if (authority) onOpenEngineering(orderProject.id, authority.releaseId);
        }
      : undefined;

    return (
      <>
        {orderTabIsTechnical ? (
          <div className="alert alert--info" role="status" data-testid="prod-hub-technical-tab-notice">
            <span>
              La vista «{PRODUCTION_ORDER_TAB_LABELS[orderTab]}» se trabaja en Ingeniería — acá está el estado de la orden.
            </span>
            <button
              type="button"
              className="btn btn--small btn--ghost"
              onClick={() => onOpenDesign(orderProject.id)}
              data-testid="prod-hub-technical-tab-projects"
            >
              Abrir en Proyectos
            </button>
          </div>
        ) : null}
      <ProductionOrderHub
        project={projectForHub}
        catalog={catalog}
        customerLabel={customerLabelFor(orderProject.customerId)}
        salePrice={salePriceFor(orderProject.id)}
        readiness={readiness}
        activeTab={hubTab}
        onTabChange={onOrderTabChange}
        onBackToQueue={onBackToQueue}
        onOpenDesign={() => onOpenDesign(orderProject.id)}
        onExportOptimizer={() => onExportOptimizer(orderProject.id)}
        onExportHardware={() => onExportHardware(orderProject.id)}
        pieceLabels={pieceLabels}
        pieceLabelsError={pieceLabelsError}
        moduleLabels={moduleLabels}
        moduleLabelsError={moduleLabelsError}
        releaseLabels={releaseLabelsFor?.(orderProject.id)}
        labelItemIds={labelItemIds}
        onExportPieceLabels={
          onExportPieceLabels
            ? (labels, options) =>
                onExportPieceLabels(orderProject.id, labels, {
                  perUnit: options?.perUnit ?? false,
                })
            : undefined
        }
        onExportModuleLabels={
          onExportModuleLabels
            ? (labels) => onExportModuleLabels(orderProject.id, labels)
            : undefined
        }
        onExportProductionPack={
          onExportProductionPack
            ? () => onExportProductionPack(orderProject.id)
            : undefined
        }
        onExportElevations={
          onExportElevations
            ? () => onExportElevations(orderProject.id)
            : undefined
        }
        onExportCutListCsv={
          onExportCutListCsv
            ? () => onExportCutListCsv(orderProject.id)
            : undefined
        }
        onMarkProduced={
          orderProject.status === 'accepted'
            ? () => onMarkProduced(orderProject.id)
            : undefined
        }
        exportBusy={exportBusy}
        modules={modules}
        cutRows={scopedCutRows}
        cutListError={cut.error}
        hardwareRows={hardware.rows}
        hardwareError={hardware.error}
        hideHardwareCosts={hideHardwareCosts}
        // #1673: the plan PDF prints the canonical release's exact revision.
        elevationsAvailable={authority?.source === 'canonical' && Boolean(authority.designRevisionId)}
        onSetFloorStatus={
          onSetFloorStatus
            ? (itemId, status) =>
                onSetFloorStatus(orderProject.id, itemId, status)
            : undefined
        }
        canSetFloorStatus={canSetFloorStatus}
        staleInfo={staleInfo}
        releaseContinuity={releaseContinuity}
        onOpenNewRevision={openAuthorityEngineering}
        releaseWorkControls={
          orderProject.releaseWork
            ? releaseWorkControlsFor?.(orderProject.id, orderProject.releaseWork.releaseId)
            : undefined
        }
        engineeringState={orderEngineeringState}
        onOpenEngineering={openAuthorityEngineering}
        onOpenMaterialsSurface={onOpenWarehouse}
        onExportCncPilot={
          onExportCncPilot
            ? () => onExportCncPilot(orderProject.id)
            : undefined
        }
        onExportAssemblySheets={
          onExportAssemblySheets
            ? () => onExportAssemblySheets(orderProject.id)
            : undefined
        }
        spaceOptions={spaceOptions}
        productionScopeId={productionScopeId}
        onProductionScopeChange={setProductionScopeId}
        showCosts={showCosts}
      />
      </>
    );
  }

  return (
    <ProductionQueue
      projects={projects}
      customerLabelFor={customerLabelFor}
      salePriceFor={salePriceFor}
      onOpenOrder={onOpenOrder}
      onExportOptimizer={onExportOptimizer}
      onExportProductionPack={onExportProductionPack}
      onMarkProduced={onMarkProduced}
      exportBusy={exportBusy}
      loading={loading}
      cutRowsFor={cutRowsFor}
      activeClaims={activeClaims}
    />
  );
}
