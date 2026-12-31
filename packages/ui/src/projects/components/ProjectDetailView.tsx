/**
 * Project detail view (F058b) — extracted from ProjectsScreen.renderDetail.
 *
 * Renders the sticky workspace chrome (status + total + action buttons) and
 * the 2-column body (main with options/measure defaults/panels/items + aside
 * with totals + material summary).
 *
 * #193 — Props are forwarded into a React Context so child components
 * (items, panels, totals) can pull what they need without prop threading.
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type {
  Agregado,
  Component,
  Customer,
  ExportIssue,
  FurnitureType,
  Module,
  OptionChoices,
  OptionGroup,
  Project,
  ProjectMaterialSummary,
  ProjectPhoto,
  ProjectPhotoStage,
  ProjectTechnicalStatus,
  ProjectInternalMessage,
  ProjectInternalMessageType,
  ProjectTemplate,
  QuoteBreakdown,
  Structure,
  WarrantyPhotoKind,
  WarrantyTicket,
} from '@granete/domain';
import { releaseAuthorityOf } from '@granete/domain';
import { projectAllowsProductionChrome } from './projectDetailContext';

import {
  AlertTriangle,
  Copy,
  LayoutTemplate,
  Trash2,
} from 'lucide-react';
import {
  type DropdownMenuItem,
  type DropdownMenuSection,
} from '../../common';
import { ProjectFloorProgressStrip } from '../../production/ProjectFloorProgressStrip';
import { formatIsoDate } from '../helpers/projectFilterHelpers';

import { ProjectStalenessBanner } from './ProjectStalenessBanner';
import { CostingPanel } from './CostingPanel';
import type { CostingPanelView } from '../costingView';
import type { CostingHandlers } from './CostingPanel';
import type { SurveyHandlers } from './SiteSurveyPanel';
import type { ProjectOverviewNav } from './ProjectOverviewPanel';
import { ProductionReleaseModal } from './ProductionReleaseModal';
import { ChangeOrderModal } from './ChangeOrderModal';
import { ProjectItemsSection } from './ProjectItemsSection';
import { ProjectOptionsSection } from './ProjectOptionsSection';
import { ProjectMeasureDefaults } from './ProjectMeasureDefaults';
import { ProjectTotalsAside } from './ProjectTotalsAside';
import { allFootprints } from '../kitchenPlanHelpers';
import {
  ProjectDetailHeader,
  type ChromePrimary,
} from './detail/ProjectDetailHeader';
import {
  ProjectDetailToolsNav,
  QUOTE_TOOLS_PANEL_IDS,
  type QuoteToolsPanel,
} from './detail/ProjectDetailToolsNav';
import { ProjectDetailToolsContent } from './detail/ProjectDetailToolsContent';
import {
  ProjectDetailProvider,
  useProjectDetail,
  type ProjectDetailCatalogs,
  type ProjectDetailItemHandlers,
  type ProjectDetailRemoveConfirm,
  type ProjectDetail3DHandlers,
  type ProjectDetailContextValue,
  projectAllowsContentEdit,
} from './projectDetailContext';

/** #1599: «Creado en modo desarrollador … · desde 3 nov 2026» (date omitted, never invented, when unreadable). */
function devModeNote(markedAt: string): string {
  const day = formatIsoDate(markedAt);
  const base = 'Creado en modo desarrollador: se recomienda sólo para pruebas';
  return day && day !== '—' && day !== markedAt ? `${base} · desde ${day}` : base;
}

// ─── Re-export context types for external consumers ──────────────────
export type { ProjectDetailCatalogs, ProjectDetailItemHandlers, ProjectDetailRemoveConfirm, ProjectDetail3DHandlers };
export { useProjectDetail } from './projectDetailContext';

// ─── Props (unchanged — backward compatible) ────────────────────────

export interface ProjectDetailViewProps {
  // --- Project data ---
  readonly project: Project;
  readonly projectEstimates: Readonly<Record<string, number | null>>;

  // --- Catalog data ---
  readonly modules: readonly Module[];
  readonly optionGroups: readonly OptionGroup[];
  readonly catalogs: ProjectDetailCatalogs;
  /** Needed so line pickers resolve INTERIOR/FRENTE from structure components. */
  readonly catalogComponents?: readonly Component[];
  readonly catalogStructures?: readonly Structure[];
  readonly catalogAgregados?: readonly Agregado[];
  readonly customers: readonly Customer[];
  readonly ownerLabels: Readonly<Record<string, string>>;
  readonly quoteAuthority?: ProjectDetailContextValue['quoteAuthority'];

  // --- Breakdown / totals ---
  readonly breakdown?: QuoteBreakdown | null;
  readonly materialSummary?: ProjectMaterialSummary | null;
  readonly breakdownLoading?: boolean;
  readonly serverSalePrice?: number | null;
  readonly priceMissing?: string;
  readonly costsWithheld?: boolean;
  readonly breakdownError?: string | null;
  readonly previewBlocked?: boolean;
  readonly missingGroups?: readonly string[];
  readonly groupLabels?: Readonly<Record<string, string>>;
  readonly showCosts: boolean;

  // --- Export menu (precomputed by parent) ---
  readonly exportMenu: {
    readonly sections: readonly DropdownMenuSection[];
    readonly onClose?: () => void;
  };
  readonly exportBlockMessage: ReactNode;
  readonly exportErrors: readonly ExportIssue[];
  readonly exportBusy: boolean;
  readonly exportBlocked: boolean;
  readonly productionExportDisabled: boolean;
  readonly productionExportOk: boolean;
  readonly onExport?: () => void | Promise<void>;
  readonly onExportProductionPack?: () => void | Promise<void>;
  /** Navigate to production order hub (PROD-0.1). Only when plant-ready. */
  readonly onOpenInProduction?: (projectId: string) => void;
  /**
   * #738 — open Engineering pinned to the obra's exact canonical release
   * (preparation available; the release itself doesn't complete engineering).
   */
  readonly onOpenInEngineering?: (projectId: string, releaseId: string) => void;
  /** WEB-DT-1 (#500): open the server-backed Project Furniture matrix. */
  readonly onOpenFurnitureMatrix?: (projectId: string) => void;
  readonly onOpenReconciliation?: (projectId: string, quoteRevisionId?: string) => void;
  /** WEB-DT-2 (#501): open the server-backed Designs and revisions workspace. */
  readonly onOpenDesigns?: (projectId: string) => void;

  // --- Item handlers + inline-remove confirm ---
  readonly itemHandlers: ProjectDetailItemHandlers;
  readonly removeConfirm: ProjectDetailRemoveConfirm;

  // --- Project-level choice / measure handlers ---
  readonly updateProjectLevelChoice: (
    groupCode: string,
    optionId: string,
  ) => void;
  readonly onUpdateMeasureDefaults?: (
    projectId: string,
    defaults:
      | {
          readonly [type in FurnitureType]?: {
            readonly depth?: number;
            readonly height?: number;
          };
        }
      | undefined,
  ) => void;

  // --- 3D viewer ---
  readonly viewer3D: ProjectDetail3DHandlers;

  // --- Item error (detail-side quantity/measure errors) ---
  readonly itemError: string | null;
  readonly addItemModalOpen: boolean;

  // --- Add-item modal trigger ---
  readonly onOpenAddItemModal: () => void;

  // --- Navigation / chrome action handlers ---
  readonly onBackToList: () => void;
  readonly onOpenPresentation: () => void;
  readonly onOpenSpatialStudio?: () => void;
  readonly postAddPlaceCue?: boolean;
  readonly onDismissPostAddPlaceCue?: () => void;
  readonly onOpenSpatialStudioUnplaced?: () => void;
  readonly onEditMeta: (project: Project) => void;
  readonly onDuplicate?: (id: string) => void;
  readonly onSaveAsTemplate?: (projectId: string) => void;
  readonly onRequestDelete: () => void;

  // --- Kitchen layout / scenarios / checklist / nesting callbacks ---
  readonly onUpdateKitchenLayout?: (
    projectId: string,
    layout: import('@granete/domain').ProjectKitchenLayout,
  ) => void;
  readonly onApplyScenarioB?: (
    projectId: string,
    role: string,
    choiceId: string,
  ) => void;
  readonly onDuplicateWithScenarioB?: (
    projectId: string,
    role: string,
    choiceId: string,
  ) => void;
  readonly onExportScenarioPdf?: (
    projectId: string,
    role: string,
    choiceId: string,
  ) => void;
  readonly onUpdateInstallationChecklist?: (
    projectId: string,
    items: readonly import('@granete/domain').InstallationChecklistItem[],
  ) => void;
  readonly onImportNesting?: (
    projectId: string,
    nestingImport: NonNullable<Project['nestingImport']>,
  ) => void;

  // --- Job costing (OC-080..OC-084, #304): estimate vs actual panel ---
  readonly costingView?: CostingPanelView | null;
  readonly costingHandlers?: CostingHandlers;
  readonly canManageCosting?: boolean;
  readonly canCaptureCosting?: boolean;
  readonly canRecordOtherCosting?: boolean;
  readonly canVoidCosting?: boolean;
  readonly costingLabelsByMaterial?: Readonly<Record<string, string>>;
  // --- Structured site survey (OC-040/OC-041, #305) ---
  readonly surveyHandlers?: SurveyHandlers;
  readonly canCaptureSurvey?: boolean;
  readonly canVerifySurvey?: boolean;
  readonly canApproveSurvey?: boolean;
  readonly canUpdateTechnicalWorkflow?: boolean;
  /** Transversal workspace navigation for the overview panel (OC-091). */
  readonly overviewNav?: ProjectOverviewNav;
  readonly onUpdateProjectLevelChoices?: (
    projectId: string,
    choices: OptionChoices,
  ) => void;

  // --- Version history (#200) ---
  readonly onRestoreVersion?: (version: number) => void;

  // --- Permission flags ---
  readonly canMutate: boolean;
  readonly canDelete: boolean;
  readonly projectTemplates?: readonly ProjectTemplate[];

  // --- CRM & Project Photos (CRM Phase 1) ---
  readonly photos?: readonly ProjectPhoto[];
  readonly onUploadPhotos?: (
    files: File[],
    stage: ProjectPhotoStage,
    caption?: string,
  ) => Promise<void>;
  readonly onUpdatePhoto?: (
    photoId: string,
    updates: { stage?: ProjectPhotoStage; caption?: string; isShowcase?: boolean },
  ) => Promise<void>;
  readonly onDeletePhoto?: (photoId: string) => Promise<void>;
  readonly workshopName?: string;

  // --- CRM & Internal Comms (CRM Phase 2) ---
  readonly internalMessages?: readonly ProjectInternalMessage[];
  readonly onSendInternalMessage?: (msg: {
    messageType: ProjectInternalMessageType;
    content: string;
    senderName?: string;
  }) => Promise<void> | void;
  readonly onUpdateTechnicalWorkflow?: (updates: {
    assignedEngineerId?: string;
    technicalStatus?: ProjectTechnicalStatus;
    surveyCompletedAt?: string;
    installationScheduledDate?: string;
    comment?: string;
  }) => void | Promise<unknown>;
  readonly assignableOwners?: readonly { readonly id: string; readonly name: string; readonly role?: string }[];
  readonly currentUserId?: string;

  // --- CRM & Warranty Desk (CRM Phase 3) ---
  readonly warranties?: readonly WarrantyTicket[];
  readonly availableCutRows?: readonly import('@granete/domain').ProductionCutRow[];
  readonly onCreateWarrantyTicket?: (
    ticket: Partial<WarrantyTicket> & {
      projectId: string;
      title: string;
      category: import('@granete/domain').WarrantyTicketCategory;
      priority: import('@granete/domain').WarrantyTicketPriority;
    },
  ) => Promise<void>;

  readonly onUpdateWarrantyTicket?: (
    ticketId: string,
    updates: Partial<WarrantyTicket>,
  ) => Promise<void>;
  readonly onDeleteWarrantyTicket?: (ticketId: string) => Promise<void>;
  readonly onUploadWarrantyPhoto?: (
    ticketId: string,
    file: File,
    kind?: WarrantyPhotoKind,
    caption?: string,
  ) => Promise<void>;
  readonly onExportWarrantyRefabricationOptimizer?: (
    ticket: WarrantyTicket,
  ) => void;

  // --- Project Lifecycle & Operational Core (OC-010..OC-024) ---
  readonly onReleaseToProduction?: (
    projectId: string,
    note?: string,
    options?: import('@granete/domain').ProductionReleaseOptions,
  ) => void | Promise<void>;
  readonly onRevokeProductionRelease?: (
    projectId: string,
    reason: string,
  ) => void | Promise<void>;
  readonly onCreateChangeOrder?: (
    projectId: string,
    params: {
      reason: string;
      description?: string;
      impact?: import('@granete/domain').ChangeOrderImpact;
    },
  ) => void | Promise<void>;
  readonly onSubmitChangeOrder?: (
    projectId: string,
    changeOrderId: string,
  ) => void | Promise<void>;
  readonly onApproveChangeOrder?: (
    projectId: string,
    changeOrderId: string,
    decisionNotes?: string,
  ) => void | Promise<void>;
  readonly onRejectChangeOrder?: (
    projectId: string,
    changeOrderId: string,
    reason: string,
  ) => void | Promise<void>;
  readonly onCreateDesignRevision?: (
    projectId: string,
    name?: string,
    description?: string,
  ) => void | Promise<void>;
  readonly onDecideApproval?: (
    projectId: string,
    approvalId: string,
    decision: 'approved' | 'rejected',
    notes?: string,
  ) => void | Promise<void>;
  readonly onRequestApproval?: (
    projectId: string,
    type: import('@granete/domain').ApprovalType,
    notes?: string,
  ) => void | Promise<void>;
  readonly onChangeCommercialStatus?: (
    projectId: string,
    status: import('@granete/domain').CommercialStatus,
  ) => boolean | void | Promise<boolean | void>;
  readonly onRecordDeposit?: (
    projectId: string,
    params: import('@granete/domain').DepositReceivedPayload & { note?: string },
  ) => boolean | void | Promise<boolean | void>;
  /** #1649: server-backed «Cobros» panel of the project (auth sessions only). */
  readonly renderPaymentsPanel?: (projectId: string) => import('react').ReactNode;
  /** #1650: «Enviar cotización» panel of the project (auth sessions only). */
  readonly renderQuoteSendPanel?: (projectId: string) => import('react').ReactNode;
  /** #1691: «Avisos al cliente» panel + tab counter for the project. */
  readonly renderCustomerNoticesPanel?: (projectId: string) => import('react').ReactNode;
  readonly renderCustomerNoticesBadge?: (projectId: string) => import('react').ReactNode;
  /** #1648: server-authored committed delivery date (absent → read-only). */
  readonly onCommitDelivery?: (projectId: string, input: import('@granete/domain').DeliveryCommitmentInput) => Promise<import('../delivery').DeliveryCommitResult>;
}

// ─── Inner component (consumes context) ─────────────────────────────

function resolveChromePrimary(args: {
  hasProductionReleaseAuthority: boolean;
  hasExport: boolean;
  hasOpenInProduction: boolean;
}): ChromePrimary {
  const { hasProductionReleaseAuthority, hasExport, hasOpenInProduction } = args;
  // #642/#577: advancing to production from Cotizaciones follows the
  // MANUFACTURING authority — the canonical ProductionRelease the server
  // resolved for this project. Commercial acceptance (an accepted
  // QuoteRevision) is a precondition for creating a release, never a
  // substitute for having one. hasProductionReleaseAuthority keeps the
  // legacy accepted/produced statuses only as pre-Digital-Thread
  // compatibility. The literal legacy "mark produced" transition lives in
  // the Production workspace (operational lifecycle), never in this chrome.
  if (hasProductionReleaseAuthority && hasOpenInProduction) {
    return 'open-production';
  }
  if (hasProductionReleaseAuthority && hasExport) {
    return 'export';
  }
  return null;
}

function ProjectDetailViewInner(): ReactNode {
  const ctx = useProjectDetail();
  const {
    project,
    modules,
    ownerLabels,
    breakdown,
    exportMenu,
    productionExportOk,
    onOpenInProduction,
    onOpenInEngineering,
    onOpenFurnitureMatrix,
    onOpenDesigns,
    onOpenReconciliation,
    onOpenPresentation,
    onDuplicate,
    onSaveAsTemplate,
    onRequestDelete,
    canMutate,
    canDelete,
  } = ctx;

  // #642/3 — WITHHELD ≠ ZERO: when the caller's organization reaches the obra
  // only as manufacturing org, the server redacts the retail amounts to 0 in
  // the served snapshot copy. That internal 0 is NOT a real price: the
  // commercial amount maps to absence here so the header total, WhatsApp and
  // every other chromeSale consumer omit the amount entirely. This is
  // org-level retail redaction — a different policy from showCosts (internal
  // cost visibility); owner/sales orgs keep the real price.
  const retailWithheld =
    ctx.quoteAuthority?.kind === 'ready' &&
    ctx.quoteAuthority.amountsWithheld === true;
  const chromeSale = retailWithheld ? null : breakdown?.salePrice ?? null;
  // #1124: el panel activo vive en la URL (?panel=garantias) — deep-linkable
  // y restaurable; sólo IDs conocidos.
  const [toolsPanel, setToolsPanelState] = useState<QuoteToolsPanel>(() => {
    if (typeof window === 'undefined') return null;
    const panel = new URLSearchParams(window.location.search).get('panel');
    return QUOTE_TOOLS_PANEL_IDS.includes(panel as Exclude<QuoteToolsPanel, null>)
      ? (panel as Exclude<QuoteToolsPanel, null>)
      : null;
  });
  const setToolsPanel = (panel: QuoteToolsPanel): void => {
    setToolsPanelState(panel);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (panel) {
        url.searchParams.set('panel', panel);
      } else {
        url.searchParams.delete('panel');
      }
      window.history.replaceState(null, '', url);
    }
  };
  // #1124 re-critique: cerrar el detalle limpia el panel — la obra siguiente
  // nunca monta con el panel de la anterior ni un share lo filtra.
  useEffect(
    () => () => {
      if (typeof window !== 'undefined' && window.location.search.includes('panel=')) {
        const url = new URL(window.location.href);
        url.searchParams.delete('panel');
        window.history.replaceState(null, '', url);
      }
    },
    [],
  );
  const [releaseModalOpen, setReleaseModalOpen] = useState(false);
  const [changeOrderModalOpen, setChangeOrderModalOpen] = useState(false);

  const kitchenUnplacedCount = useMemo(() => {
    const fps = allFootprints(project, modules);
    const layout = project.kitchenLayout;
    if (!layout || layout.walls.length === 0) {
      return fps.length > 0 ? fps.length : 0;
    }
    const placed = new Set(
      layout.placements.map((p) => `${p.itemId}#${p.instanceIndex}`),
    );
    return fps.filter((f) => !placed.has(`${f.itemId}#${f.instanceIndex}`))
      .length;
  }, [project, modules]);

  const hasOpenInProduction = Boolean(onOpenInProduction);
  // #1124: UNA regla compartida de edición de contenido — el header y los
  // paneles nunca pueden diverger (el status queda draft eterno en DT).
  const canEditContent = projectAllowsContentEdit(
    project,
    ctx.quoteAuthority,
    canMutate,
  );
  // #642/#577: ONE shared rule with the list chrome (projectAllowsProductionChrome):
  // canonical ProductionRelease for modern projects; legacy statuses only when
  // we POSITIVELY know there is no Digital Thread quote authority (undefined /
  // empty). loading and error are UNKNOWN, not pre-DT — fail closed.
  const hasProductionReleaseAuthority = projectAllowsProductionChrome(
    project,
    ctx.quoteAuthority,
  );
  const manufacturingPrimary = resolveChromePrimary({
    hasProductionReleaseAuthority,
    hasExport: Boolean(ctx.onExport),
    hasOpenInProduction,
  });
  // #1124: el detalle es el hub comercial — la acción del ciclo de vida de la
  // cotización gana la primaria; la manufactura pierde a secundaria (§4.1a:
  // exactamente una primaria por nivel, en cualquier estado del ciclo).
  const reconciliationPrimary: ChromePrimary | null =
    ctx.quoteAuthority?.kind === 'ready' &&
    Boolean(onOpenReconciliation) &&
    ctx.quoteAuthority.status !== 'accepted'
      ? 'manage-quote'
      : (ctx.quoteAuthority?.kind === 'empty' ||
           ctx.quoteAuthority?.kind === 'legacy') &&
          Boolean(onOpenReconciliation)
        ? 'quote-revision'
        : null;
  const chromePrimary = reconciliationPrimary ?? manufacturingPrimary;

  const moreSections = useMemo((): readonly DropdownMenuSection[] => {
    const sections: DropdownMenuSection[] = [];

    // #738 — liberated obra: preparing the released content in Engineering
    // is the product's next step; the menu names the exact release.
    const engineeringReleaseId =
      releaseAuthorityOf(project)?.source === 'canonical'
        ? releaseAuthorityOf(project)?.releaseId
        : undefined;
    if (onOpenInEngineering && engineeringReleaseId) {
      sections.push({
        id: 'engineering-entry',
        label: 'Ingeniería',
        items: [
          {
            id: 'open-engineering',
            label: 'Abrir Ingeniería',
            hint: 'Preparación técnica de la liberación',
            onSelect: () => onOpenInEngineering(project.id, engineeringReleaseId),
          },
        ],
      });
    }

    if (hasOpenInProduction && productionExportOk && onOpenInProduction) {
      sections.push({
        id: 'production-hub',
        label: 'Producción',
        items: [
          {
            id: 'open-production',
            label: 'Abrir en Producción',
            hint: 'Pack, corte, checklist de fábrica',
            onSelect: () => onOpenInProduction(project.id),
          },
        ],
      });
    }

    // WEB-DT-1 (#500): the physical-unit matrix is a server-backed Digital
    // Thread view; available to any session that can open the project.
    // Digital Thread menu items (#500, #501)
    const dtItems: DropdownMenuItem[] = [];
    if (onOpenFurnitureMatrix) {
      dtItems.push({
        id: 'open-furniture-matrix',
        label: 'Muebles del proyecto',
        hint: 'Unidades físicas, cotización y diseño',
        onSelect: () => onOpenFurnitureMatrix(project.id),
      });
    }
    if (onOpenDesigns) {
      dtItems.push({
        id: 'open-designs',
        label: 'Diseños 3D y revisiones',
        hint: 'Historial inmutable de alternativas, revisiones y artefactos',
        onSelect: () => onOpenDesigns(project.id),
      });
    }
    if (onOpenReconciliation) {
      dtItems.push({
        id: 'open-reconciliation',
        label: 'Reconciliación y liberación',
        hint: 'Comparación exacta, re-cotización, aprobación y liberación',
        onSelect: () => onOpenReconciliation(project.id),
      });
    }
    if (dtItems.length > 0) {
      sections.push({
        id: 'digital-thread',
        label: 'Hilo digital',
        items: dtItems,
      });
    }

    sections.push(...exportMenu.sections);

    const metaItems: DropdownMenuItem[] = [];
    if (onOpenPresentation) {
      metaItems.push({
        id: 'present',
        label: 'Presentar al cliente',
        onSelect: onOpenPresentation,
      });
    }
    if (canMutate && onDuplicate) {
      metaItems.push({
        id: 'duplicate',
        label: 'Duplicar',
        icon: <Copy size={16} strokeWidth={1.5} aria-hidden />,
        onSelect: () => onDuplicate(project.id),
      });
    }
    if (canMutate && onSaveAsTemplate) {
      metaItems.push({
        id: 'save-template',
        label: 'Guardar como plantilla',
        icon: <LayoutTemplate size={16} strokeWidth={1.5} aria-hidden />,
        onSelect: () => onSaveAsTemplate(project.id),
      });
    }
    if (canDelete) {
      metaItems.push({
        id: 'delete',
        label: 'Eliminar',
        icon: <Trash2 size={16} strokeWidth={1.5} aria-hidden />,
        onSelect: () => onRequestDelete(),
      });
    }
    if (metaItems.length > 0) {
      sections.push({ id: 'meta', label: 'Cotización', items: metaItems });
    }

    return sections;
  }, [
    canDelete,
    canMutate,
    exportMenu.sections,
    hasOpenInProduction,
    onDuplicate,
    onOpenInProduction,
    onOpenInEngineering,
    onOpenFurnitureMatrix,
    onOpenDesigns,
    onOpenReconciliation,
    onRequestDelete,
    onSaveAsTemplate,
    productionExportOk,
    project.id,
    project.resolvedProductionRelease,
    onOpenPresentation,
  ]);

  const toggleTools = (panel: Exclude<QuoteToolsPanel, null>): void => {
    setToolsPanel(toolsPanel === panel ? null : panel);
  };

  return (
    <div className="project-detail" data-testid="project-detail">
      <ProjectDetailHeader
        chromePrimary={chromePrimary}
        chromeSale={chromeSale}
        moreSections={moreSections}
        exportMenuClose={exportMenu.onClose}
      />

      {/* #1599: permanent provenance note, not a banner (nothing to act on). */}
      {project.devModeMarkedAt ? (
        <p className="project-detail__notes project-detail__notes--caution" data-testid="project-dev-mode-note">
          <AlertTriangle size={14} aria-hidden="true" />
          {devModeNote(project.devModeMarkedAt)}
        </p>
      ) : null}

      {/* #642 demo flow: the floor strip follows the MANUFACTURING authority
          (canonical ProductionRelease, or legacy accepted/produced only for
          pre-Digital-Thread projects) — never the literal Project.status,
          which stays draft forever on modern Digital Thread projects. */}
      {hasProductionReleaseAuthority ? (
        <ProjectFloorProgressStrip project={project} />
      ) : null}

      {project.ownerUserId ? (
        <p className="project-detail__notes" data-testid="project-owner-label">
          Responsable: {ownerLabels[project.ownerUserId] || project.ownerUserId}
        </p>
      ) : null}
      {project.notes ? (
        <p className="project-detail__notes">{project.notes}</p>
      ) : null}

      {/* The legacy OC-022 re-release modal is pre-Digital-Thread
          compatibility ONLY: a project with Digital Thread quote authority
          re-releases through Reconciliation (approve + release), never
          through the legacy blob modal. */}
      <ProjectStalenessBanner
        project={project}
        onOpenReleaseModal={
          !ctx.quoteAuthority || ctx.quoteAuthority.kind === 'empty'
            ? () => setReleaseModalOpen(true)
            : undefined
        }
        onOpenChangeOrderModal={() => setChangeOrderModalOpen(true)}
      />

      <div className="project-detail__body">
        <div className="project-detail__main">
          <ProjectOptionsSection />
          <ProjectMeasureDefaults />
          <ProjectItemsSection />

          {/* #1124 P0: los paneles son de LECTURA cuando la cotización vive en
              el Digital Thread — ocultarlos amputaba Comunicaciones/Fotos/
              Garantías justo al publicar, cuando el seguimiento empieza. Sólo
              loading/error (UNKNOWN) falla cerrado; la edición interna sigue
              gated por canEditContent. */}
          {(!ctx.quoteAuthority ||
            ctx.quoteAuthority.kind === 'empty' ||
            ctx.quoteAuthority.kind === 'ready') ? (
            <section
              className="project-detail__tools"
              data-testid="project-quote-tools"
              aria-label="Herramientas de cotización"
            >
              {ctx.quoteAuthority?.kind === 'ready' && !canEditContent ? (
                <p
                  className="project-detail__tools-readonly"
                  data-testid="project-tools-readonly-note"
                >
                  Modo lectura: el contenido se edita por revisión.
                </p>
              ) : null}
              <ProjectDetailToolsNav
                toolsPanel={toolsPanel}
                onToggleTools={toggleTools}
                kitchenUnplacedCount={kitchenUnplacedCount}
              />

              <ProjectDetailToolsContent
                toolsPanel={toolsPanel}
                canEditContent={canEditContent}
              />
            </section>
          ) : null}

          {ctx.costingView && ctx.showCosts ? (
            <CostingPanel
              view={ctx.costingView}
              handlers={ctx.costingHandlers ?? {}}
              labelsByMaterial={ctx.costingLabelsByMaterial}
              canManage={ctx.canManageCosting ?? false}
              canCapture={ctx.canCaptureCosting ?? false}
              canRecordOther={ctx.canRecordOtherCosting ?? false}
              canVoid={ctx.canVoidCosting ?? false}
            />
          ) : null}
        </div>

        <ProjectTotalsAside />
      </div>

      <ProductionReleaseModal
        project={project}
        isOpen={releaseModalOpen}
        onClose={() => setReleaseModalOpen(false)}
        onRelease={async (note, options) => {
          if (ctx.onReleaseToProduction) {
            await ctx.onReleaseToProduction(project.id, note, options);
          }
        }}
        onRevoke={async (reason) => {
          if (ctx.onRevokeProductionRelease) {
            await ctx.onRevokeProductionRelease(project.id, reason);
          }
        }}
      />

      <ChangeOrderModal
        project={project}
        isOpen={changeOrderModalOpen}
        onClose={() => setChangeOrderModalOpen(false)}
        onCreateChangeOrder={async (params) => {
          if (ctx.onCreateChangeOrder) {
            await ctx.onCreateChangeOrder(project.id, params);
          }
        }}
        onSubmitChangeOrder={async (coId) => {
          if (ctx.onSubmitChangeOrder) {
            await ctx.onSubmitChangeOrder(project.id, coId);
          }
        }}
        onApproveChangeOrder={async (coId, notes) => {
          if (ctx.onApproveChangeOrder) {
            await ctx.onApproveChangeOrder(project.id, coId, notes);
          }
        }}
        onRejectChangeOrder={async (coId, reason) => {
          if (ctx.onRejectChangeOrder) {
            await ctx.onRejectChangeOrder(project.id, coId, reason);
          }
        }}
      />
    </div>
  );
}

// ─── Outer wrapper (provides context) ───────────────────────────────

export function ProjectDetailView(props: ProjectDetailViewProps): ReactNode {
  const {
    project,
    projectEstimates,
    modules,
    optionGroups,
    catalogs,
    catalogComponents = [],
    catalogStructures = [],
    catalogAgregados = [],
    customers,
    ownerLabels,
    quoteAuthority,
    breakdown = null,
    materialSummary = null,
    breakdownLoading = false,
    serverSalePrice,
    priceMissing,
    costsWithheld,
    breakdownError = null,
    previewBlocked = false,
    missingGroups = [],
    groupLabels = {},
    showCosts,
    exportMenu,
    exportBlockMessage,
    exportErrors,
    exportBusy,
    exportBlocked,
    productionExportDisabled,
    productionExportOk,
    onExport,
    onExportProductionPack,
    onOpenInProduction,
    onOpenInEngineering,
    onOpenFurnitureMatrix,
    onOpenDesigns,
    onOpenReconciliation,
    itemHandlers,
    removeConfirm,
    updateProjectLevelChoice,
    onUpdateMeasureDefaults,
    viewer3D,
    itemError,
    addItemModalOpen,
    onOpenAddItemModal,
    onBackToList,
    onOpenPresentation,
    onOpenSpatialStudio,
    postAddPlaceCue = false,
    onDismissPostAddPlaceCue,
    onOpenSpatialStudioUnplaced,
    onEditMeta,
    onDuplicate,
    onSaveAsTemplate,
    onRequestDelete,
    onUpdateKitchenLayout,
    onApplyScenarioB,
    onDuplicateWithScenarioB,
    onExportScenarioPdf,
    onUpdateInstallationChecklist,
    onImportNesting,
    costingView = null,
    costingHandlers,
    canManageCosting = false,
    canCaptureCosting = false,
    canRecordOtherCosting = false,
    canVoidCosting = false,
    costingLabelsByMaterial = {},
    surveyHandlers,
    canCaptureSurvey = false,
    canVerifySurvey = false,
    canApproveSurvey = false,
    canUpdateTechnicalWorkflow = false,
    overviewNav,
    onUpdateProjectLevelChoices,
    onRestoreVersion,
    canMutate,
    canDelete,
    projectTemplates,
    photos,
    onUploadPhotos,
    onUpdatePhoto,
    onDeletePhoto,
    workshopName,
    internalMessages,
    onSendInternalMessage,
    onUpdateTechnicalWorkflow,
    assignableOwners,
    currentUserId,
    warranties,
    availableCutRows,
    onCreateWarrantyTicket,
    onUpdateWarrantyTicket,
    onDeleteWarrantyTicket,
    onUploadWarrantyPhoto,
    onExportWarrantyRefabricationOptimizer,
    onReleaseToProduction,
    onRevokeProductionRelease,
    onCreateChangeOrder,
    onSubmitChangeOrder,
    onApproveChangeOrder,
    onRejectChangeOrder,
    onCreateDesignRevision,
    onDecideApproval,
    onRequestApproval,
    onChangeCommercialStatus,
    onRecordDeposit,
    renderPaymentsPanel,
    renderQuoteSendPanel,
    renderCustomerNoticesPanel,
    renderCustomerNoticesBadge,
    onCommitDelivery,
  } = props;

  // #1124: UNA regla compartida de edición de contenido — el header y los
  // paneles nunca pueden diverger (el status queda draft eterno en DT).
  const canEditContent = projectAllowsContentEdit(
    project,
    quoteAuthority,
    canMutate,
  );

  const contextValue = useMemo(
    (): ProjectDetailContextValue => ({
      project,
      projectEstimates,
      modules,
      optionGroups,
      catalogs,
      catalogComponents,
      catalogStructures,
      catalogAgregados,
      customers,
      ownerLabels,
      quoteAuthority,
      breakdown,
      materialSummary,
      breakdownLoading,
      serverSalePrice,
      priceMissing,
      costsWithheld,
      breakdownError,
      previewBlocked,
      missingGroups,
      groupLabels,
      showCosts,
    costingView,
    costingHandlers,
    canManageCosting,
    canCaptureCosting,
    canRecordOtherCosting,
    canVoidCosting,
    costingLabelsByMaterial,
    surveyHandlers,
    canCaptureSurvey,
    canVerifySurvey,
    canApproveSurvey,
    canUpdateTechnicalWorkflow,
    overviewNav,
      exportMenu,
      exportBlockMessage,
      exportErrors,
      exportBusy,
      exportBlocked,
      productionExportDisabled,
      productionExportOk,
      onExport,
      onExportProductionPack,
      onOpenInProduction,
      onOpenFurnitureMatrix,
      onOpenDesigns,
      onOpenReconciliation,
      itemHandlers,
      removeConfirm,
      updateProjectLevelChoice,
      onUpdateMeasureDefaults,
      viewer3D,
      itemError,
      addItemModalOpen,
      onOpenAddItemModal,
      onBackToList,
      onOpenPresentation,
      onOpenSpatialStudio,
      postAddPlaceCue,
      onDismissPostAddPlaceCue,
      onOpenSpatialStudioUnplaced,
      onEditMeta,
      onDuplicate,
      onSaveAsTemplate,
      onRequestDelete,
      onUpdateKitchenLayout,
      onApplyScenarioB,
      onDuplicateWithScenarioB,
      onExportScenarioPdf,
      onUpdateInstallationChecklist,
      onImportNesting,
      onUpdateProjectLevelChoices,
      onRestoreVersion,
      canMutate,
      canEditContent,
      canDelete,
      projectTemplates,
      photos,
      onUploadPhotos,
      onUpdatePhoto,
      onDeletePhoto,
      workshopName,
      internalMessages,
      onSendInternalMessage,
      onUpdateTechnicalWorkflow,
      assignableOwners,
      currentUserId,
      warranties,
      availableCutRows,
      onCreateWarrantyTicket,
      onUpdateWarrantyTicket,
      onDeleteWarrantyTicket,
      onUploadWarrantyPhoto,
      onExportWarrantyRefabricationOptimizer,
      onCreateRevision: onCreateDesignRevision
        ? (name, desc) => onCreateDesignRevision(project.id, name, desc)
        : undefined,
      onDecideApproval: onDecideApproval
        ? (appId, dec, notes) => onDecideApproval(project.id, appId, dec, notes)
        : undefined,
      onRequestApproval: onRequestApproval
        ? (type, notes) => onRequestApproval(project.id, type, notes)
        : undefined,
      onChangeCommercialStatus: onChangeCommercialStatus
        ? (status) => onChangeCommercialStatus(project.id, status)
        : undefined,
      onRecordDeposit: onRecordDeposit
        ? (params) => onRecordDeposit(project.id, params)
        : undefined,
      onCommitDelivery: onCommitDelivery
        ? (input) => onCommitDelivery(project.id, input)
        : undefined,
      renderPaymentsPanel: renderPaymentsPanel
        ? () => renderPaymentsPanel(project.id)
        : undefined,
      renderQuoteSendPanel: renderQuoteSendPanel
        ? () => renderQuoteSendPanel(project.id)
        : undefined,
      renderCustomerNoticesPanel: renderCustomerNoticesPanel
        ? () => renderCustomerNoticesPanel(project.id)
        : undefined,
      renderCustomerNoticesBadge: renderCustomerNoticesBadge
        ? () => renderCustomerNoticesBadge(project.id)
        : undefined,
    }),
    [
      project,
      projectEstimates,
      modules,
      optionGroups,
      catalogs,
      catalogComponents,
      catalogStructures,
      catalogAgregados,
      customers,
      ownerLabels,
      quoteAuthority,
      breakdown,
      materialSummary,
      breakdownLoading,
      serverSalePrice,
      priceMissing,
      costsWithheld,
      breakdownError,
      previewBlocked,
      missingGroups,
      groupLabels,
      showCosts,
      exportMenu,
      exportBlockMessage,
      exportErrors,
      exportBusy,
      exportBlocked,
      productionExportDisabled,
      productionExportOk,
      onExport,
      onExportProductionPack,
      onOpenInProduction,
      onOpenFurnitureMatrix,
      onOpenDesigns,
      onOpenReconciliation,
      itemHandlers,
      removeConfirm,
      updateProjectLevelChoice,
      onUpdateMeasureDefaults,
      viewer3D,
      itemError,
      addItemModalOpen,
      onOpenAddItemModal,
      onBackToList,
      onOpenPresentation,
      onOpenSpatialStudio,
      postAddPlaceCue,
      onDismissPostAddPlaceCue,
      onOpenSpatialStudioUnplaced,
      onEditMeta,
      onDuplicate,
      onSaveAsTemplate,
      onRequestDelete,
      onUpdateKitchenLayout,
      onApplyScenarioB,
      onDuplicateWithScenarioB,
      onExportScenarioPdf,
      onUpdateInstallationChecklist,
      onImportNesting,
      onUpdateProjectLevelChoices,
      onRestoreVersion,
      canMutate,
      canEditContent,
      canDelete,
      projectTemplates,
      photos,
      onUploadPhotos,
      onUpdatePhoto,
      onDeletePhoto,
      workshopName,
      internalMessages,
      onSendInternalMessage,
      onUpdateTechnicalWorkflow,
      assignableOwners,
      currentUserId,
      warranties,
      availableCutRows,
      onCreateWarrantyTicket,
      onUpdateWarrantyTicket,
      onDeleteWarrantyTicket,
      onUploadWarrantyPhoto,
      onExportWarrantyRefabricationOptimizer,
      onCreateDesignRevision,
      onDecideApproval,
      onRequestApproval,
      onChangeCommercialStatus,
      onRecordDeposit,
      renderPaymentsPanel,
      renderQuoteSendPanel,
      renderCustomerNoticesPanel,
      renderCustomerNoticesBadge,
      onCommitDelivery,
    ],
  );

  return (
    <ProjectDetailProvider value={contextValue}>
      <ProjectDetailViewInner />
    </ProjectDetailProvider>
  );
}
