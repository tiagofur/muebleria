/**
 * useExportHandlers — the 14 export/workflow handlers of the shell (F120
 * extract from App.tsx). Thin configuration over runExport: project
 * resolution, RBAC gate, builder args and stamps stay per-handler; the
 * shared flow (busy + issues + deliver + toaths + guard) lives in runExport.
 */

import { useCallback } from 'react';

import type {
  Catalog,
  Customer,
  Project,
  ProjectTechnicalStatus,
  WorkshopSettings,
} from '@granete/domain';
import {
  canExportProductionForProject,
  canExportProductionForProjectRecord,
  labelAuthorityOf,
  releasePieceLabels,
} from '@granete/domain';
import { printedLabelIds, resolveCustomerName, type ReleaseLabelsSource } from '@granete/ui';
import { loadPackLabels, recordPackLabels } from '../releaseLabels';
import { loadProjectHardware, type ReleaseHardwareLoader } from '../releaseHardware';

import type { SessionMode } from '../session';
import type { ToastFn } from '../stores/catalogStore';
import { useUiStore } from '../stores/uiStore';

import { buildCommercialQuoteExport } from '../exportCommercialQuote';
import { buildCommercialQuotePdfExport } from '../exportCommercialQuotePdf';
import {
  resolveExactRevisionExportSource,
} from './exactCommercialQuoteModel';
import type { QuoteRevisionDetail } from '@granete/storage';
import { buildHardwareListExport } from '../exportHardwareList';
import {
  buildPieceLabelsExport,
  type PieceLabelsExportOptions,
} from '../exportPieceLabels';
import {
  buildModuleLabelsExport,
  type ModuleLabelsExportOptions,
} from '../exportModuleLabels';
import {
  buildOptimizerExport,
  downloadOptimizerXlsx,
} from '../exportOptimizer';
import {
  buildProductionPackExport,
  composeFrozenDrilling,
  describeManualOperations,
  describeRoutingLeftOut,
  type ProductionPackPlanPdf,
} from '../exportProductionPack';
import { buildReleasedPlanPdf, RELEASE_REQUIRED_MESSAGE, type ReleasedPlanFetcher } from '../exportPlanSheet';
import { buildCutListCsvExport } from '../exportCutListCsv';
import { buildCncPilotExport } from '../exportCncPilot';
import { buildAssemblySheetsExport } from '../exportAssemblySheets';
import { downloadDespiecePdf } from '../exportDespiecePdf';
import { downloadCutPlanPdf } from '../exportCutPlanPdf';
import { downloadCutPlanDxf } from '../exportCutPlanDxf';
import { resolveProjectDrilling } from '@granete/domain';
import {
  downloadCutPlanPtx,
  downloadCuttingArtifactBundles,
  type CuttingDownloadResult,
} from '../exportCutPlanPtx';
import { generateSelectedCuttingOutput, generateSelectedMachiningOutput } from '@granete/excel';
import { runExport, type ExportDelivery } from './runExport';
import {
  runWithCuttingOutputAuthority,
  type CuttingOutputSelectionState,
} from './cuttingOutputAuthority';

export interface ExportHandlersDeps {
  readonly projects: readonly Project[];
  /** #995: fetches the canonical release's frozen routing program for a
   * project, or null when the project has no canonical release authority. */
  readonly frozenDrillingFetcher?: (
    projectId: string,
  ) => Promise<
    | null
    | import('../exportProductionPack').FrozenDrillingSource
  >;
  /**
   * #1673: the plan scene of a project's canonical release — the «Elevaciones»
   * export and the pack print it (never the live project). Absent/null = no
   * canonical release.
   */
  readonly releasedPlanFetcher?: ReleasedPlanFetcher;
  /** #682: frozen labels of an obra's releases; absent when this session has none. */
  readonly releaseLabelsFor?: (projectId: string) => ReleaseLabelsSource | undefined;
  /** #1990: reads the frozen hardware of an obra's release. */
  readonly releaseHardwareFor?: (projectId: string) => ReleaseHardwareLoader | undefined;
  readonly selectedProject: Project | null | undefined;
  readonly catalog: Catalog | null;
  readonly customers: readonly Customer[];
  readonly session: SessionMode | null;
  readonly actorRole: Parameters<typeof canExportProductionForProject>[0];
  readonly workspaceSettings: WorkshopSettings | undefined;
  /** #691: scoped request truth; only confirmed-empty may use legacy PTX. */
  readonly cuttingOutputSelectionState: CuttingOutputSelectionState;
  /**
   * #1005 K3 — machining twin of the cutting state. There is NO legacy
   * machining route: without a configured target the KDT export explains
   * how to configure it (never heuristic holes to a machine).
   */
  readonly machiningOutputSelectionState: CuttingOutputSelectionState;
  /**
   * #642/3: existing COST-01/COST-02 shell policy — when false, line amounts
   * are not authorized and render as absence in commercial exports.
   */
  readonly showCosts?: boolean;
  readonly toast: ToastFn;
  /** Stamps generatedBy/At on the project's engineering log. */
  readonly stampEngineeringGeneration: (projectId?: string) => void;
  /** PROD-3.2 OP export revision stamp. */
  readonly recordProductionExport: (projectId: string) => void;
  readonly updateProjectTechnicalWorkflow: (
    projectId: string,
    updates: {
      technicalStatus?: ProjectTechnicalStatus;
      comment?: string;
    },
  ) => Promise<boolean>;
}

export function useExportHandlers(deps: ExportHandlersDeps) {
  const {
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
    workspaceSettings,
    cuttingOutputSelectionState,
    machiningOutputSelectionState,
    showCosts = true,
    toast,
    stampEngineeringGeneration,
    recordProductionExport,
    updateProjectTechnicalWorkflow,
  } = deps;
  const setExportBusy = useUiStore((s) => s.setExportBusy);

  const handleExportOptimizer = useCallback(
    async (projectId?: string) => {
      const project =
        projectId != null
          ? projects.find((p) => p.id === projectId)
          : selectedProject;
      if (!project || !catalog) return;
      if (
        session === 'auth' &&
        !canExportProductionForProjectRecord(actorRole, project)
      ) {
        toast({
          type: 'error',
          message:
            'Export de producción solo para Aceptado/En producción y roles de planta/ingeniería',
        });
        return;
      }
      const stampId = projectId ?? project.id;
      await runExport({
        build: () => buildOptimizerExport(project, catalog),
        onIssues:
          projectId != null
            ? () =>
                toast({
                  type: 'error',
                  message:
                    'No se pudo exportar el corte: revisá las opciones del pedido',
                })
            : undefined,
        stamp: () => stampEngineeringGeneration(stampId),
      });
    },
    [selectedProject, projects, catalog, toast, session, actorRole],
  );

  const handleExportHardwareList = useCallback(
    async (projectId?: string) => {
      const project =
        projectId != null
          ? projects.find((p) => p.id === projectId)
          : selectedProject;
      if (!project || !catalog) return;
      if (
        session === 'auth' &&
        !canExportProductionForProjectRecord(actorRole, project)
      ) {
        toast({
          type: 'error',
          message:
            'Export de producción solo para Aceptado/En producción y roles de planta/ingeniería',
        });
        return;
      }
      const stampId = projectId ?? project.id;
      await runExport({
        build: async () =>
          buildHardwareListExport(
            project,
            catalog,
            await loadProjectHardware(project, releaseHardwareFor?.(project.id)),
          ),
        onIssues:
          projectId != null
            ? (issues) =>
                toast({
                  type: 'error',
                  message:
                    issues.find((issue) => issue.field === 'releaseHardware')?.message ??
                    'No se pudo exportar herrajes: revisá el pedido',
                })
            : undefined,
        stamp: () => stampEngineeringGeneration(stampId),
      });
    },
    [selectedProject, projects, catalog, toast, session, actorRole, releaseHardwareFor],
  );

  const handleExportPieceLabels = useCallback(
    async (
      projectId?: string,
      labelOptions?: PieceLabelsExportOptions,
    ) => {
            const project =
        projectId != null
          ? projects.find((p) => p.id === projectId)
          : selectedProject;
      if (!project || !catalog) return;
            if (
        session === 'auth' &&
        !canExportProductionForProjectRecord(actorRole, project)
      ) {
        toast({
          type: 'error',
          message:
            'Export de producción solo para Aceptado/En producción y roles de planta/ingeniería',
        });
        return;
      }
      const stampId = projectId ?? project.id;
      // #682: an obra with a release prints its frozen labels and nothing else.
      const authority = labelAuthorityOf(project);
      if (authority.kind !== 'live') {
        const source = releaseLabelsFor?.(project.id);
        if (authority.kind !== 'release' || !source) {
          toast({
            type: 'error',
            message:
              authority.kind === 'blocked'
                ? 'Todavía no hay etiquetas: liberá la obra a fabricación para imprimirlas'
                : 'Las etiquetas de esta obra las imprime el taller que la fabrica',
          });
          return;
        }
        await runExport({
          build: async () => {
            try {
              const content = await source.load(authority.releaseId);
              const labels = releasePieceLabels(content);
              const file = await source.buildPiecesPdf(content, labels);
              await source.recordPrint(authority.releaseId, {
                kind: 'pieces',
                format: 'pdf',
                label_ids: printedLabelIds(labels),
              });
              return { ok: true as const, ...file };
            } catch (err) {
              return {
                ok: false as const,
                issues: [
                  {
                    message: err instanceof Error ? err.message : 'No se pudieron generar las etiquetas',
                    field: 'labels',
                  },
                ],
              };
            }
          },
          onIssues: (issues) =>
            toast({ type: 'error', message: issues[0]?.message ?? 'No se pudo exportar etiquetas' }),
          stamp: () => stampEngineeringGeneration(stampId),
        });
        return;
      }
      await runExport({
        build: () =>
          buildPieceLabelsExport(project, catalog, customers, labelOptions ?? {}),
        onIssues:
          projectId != null
            ? () =>
                toast({
                  type: 'error',
                  message: 'No se pudo exportar etiquetas: revisá el pedido',
                })
            : undefined,
        stamp: () => stampEngineeringGeneration(stampId),
      });
    },
    [selectedProject, projects, catalog, customers, toast, session, actorRole, releaseLabelsFor],
  );

  const handleExportModuleLabels = useCallback(
    async (
      projectId?: string,
      labelOptions?: ModuleLabelsExportOptions,
    ) => {
            const project =
        projectId != null
          ? projects.find((p) => p.id === projectId)
          : selectedProject;
      if (!project || !catalog) return;
            if (
        session === 'auth' &&
        !canExportProductionForProjectRecord(actorRole, project)
      ) {
        toast({
          type: 'error',
          message:
            'Export de producción solo para Aceptado/En producción y roles de planta/ingeniería',
        });
        return;
      }
      if (labelAuthorityOf(project).kind !== 'live') {
        toast({
          type: 'error',
          message: 'Las etiquetas de esta obra se imprimen desde la pestaña Etiquetas de su liberación',
        });
        return;
      }
      const stampId = projectId ?? project.id;
      await runExport({
        build: () =>
          buildModuleLabelsExport(project, catalog, customers, labelOptions ?? {}),
        onIssues:
          projectId != null
            ? () =>
                toast({
                  type: 'error',
                  message: 'No se pudo exportar etiquetas de módulo: revisá el pedido',
                })
            : undefined,
        stamp: () => stampEngineeringGeneration(stampId),
      });
    },
    [selectedProject, projects, catalog, customers, toast, session, actorRole],
  );

  const handleExportElevations = useCallback(
    async (projectId?: string) => {
            const project =
        projectId != null
          ? projects.find((p) => p.id === projectId)
          : selectedProject;
      if (!project || !catalog) return;
            if (
        session === 'auth' &&
        !canExportProductionForProjectRecord(actorRole, project)
      ) {
        toast({
          type: 'error',
          message:
            'Export de producción solo para Aceptado/En producción y roles de planta/ingeniería',
        });
        return;
      }
      await runExport({
        // #1673: the canonical release's plan PDF (plano, elevaciones por
        // muro, esquinas e islas) — no release, no PDF, said in words.
        build: async () => {
          let released;
          try {
            released = releasedPlanFetcher ? await releasedPlanFetcher(project.id) : null;
          } catch {
            return { ok: false, issues: [{ field: 'elevations', message: 'No se pudo leer el plano de la liberación. Probá de nuevo.' }] };
          }
          if (!released) return { ok: false, issues: [{ field: 'elevations', message: RELEASE_REQUIRED_MESSAGE }] };
          const result = await buildReleasedPlanPdf(project.name, resolveCustomerName(project.customerId, customers), released);
          return result.ok
            ? { ok: true, bytes: result.bytes, fileName: result.fileName }
            : { ok: false, issues: [{ field: 'elevations', message: result.message }] };
        },
        onIssues: (issues) =>
          toast({
            type: 'error',
            message: issues[0]?.message ?? 'No se pudo exportar el plano y las elevaciones.',
          }),
        stamp: () => recordProductionExport(project.id),
      });
    },
    [selectedProject, projects, catalog, customers, toast, session, actorRole, recordProductionExport, releasedPlanFetcher],
  );

  const handleExportCncPilot = useCallback(
    async (projectId?: string) => {
            const project =
        projectId != null
          ? projects.find((p) => p.id === projectId)
          : selectedProject;
      if (!project || !catalog) return;
            if (
        session === 'auth' &&
        !canExportProductionForProjectRecord(actorRole, project)
      ) {
        toast({
          type: 'error',
          message:
            'Export de producción solo para Aceptado/En producción y roles de planta/ingeniería',
        });
        return;
      }
      const stampId = projectId ?? project.id;
      await runExport({
        build: () => buildCncPilotExport(project, catalog),
        onIssues: () =>
          toast({ type: 'error', message: 'No se pudo generar CNC pilot JSON' }),
        stamp: () => stampEngineeringGeneration(stampId),
      });
    },
    [selectedProject, projects, catalog, toast, session, actorRole],
  );

  const handleExportAssemblySheets = useCallback(
    async (projectId?: string) => {
            const project =
        projectId != null
          ? projects.find((p) => p.id === projectId)
          : selectedProject;
      if (!project || !catalog) return;
            if (
        session === 'auth' &&
        !canExportProductionForProjectRecord(actorRole, project)
      ) {
        toast({
          type: 'error',
          message:
            'Export de producción solo para Aceptado/En producción y roles de planta/ingeniería',
        });
        return;
      }
      const stampId = projectId ?? project.id;
      await runExport({
        build: async () =>
          buildAssemblySheetsExport(
            project,
            catalog,
            resolveCustomerName(project.customerId, customers),
            await loadProjectHardware(project, releaseHardwareFor?.(project.id)),
          ),
        onIssues: (issues) =>
          toast({
            type: 'error',
            message:
              issues.find((issue) => issue.field === 'releaseHardware')?.message ??
              'No se pudo generar hojas de armado',
          }),
        stamp: () => stampEngineeringGeneration(stampId),
      });
    },
    [selectedProject, projects, catalog, customers, toast, session, actorRole, releaseHardwareFor],
  );

  const handleExportCutListCsv = useCallback(
    async (projectId?: string) => {
            const project =
        projectId != null
          ? projects.find((p) => p.id === projectId)
          : selectedProject;
      if (!project || !catalog) return;
            if (
        session === 'auth' &&
        !canExportProductionForProjectRecord(actorRole, project)
      ) {
        toast({
          type: 'error',
          message:
            'Export de producción solo para Aceptado/En producción y roles de planta/ingeniería',
        });
        return;
      }
      const stampId = projectId ?? project.id;
      await runExport({
        build: () => buildCutListCsvExport(project, catalog),
        onIssues: () =>
          toast({ type: 'error', message: 'No se pudo exportar cut-list CSV' }),
        stamp: () => stampEngineeringGeneration(stampId),
      });
    },
    [selectedProject, projects, catalog, toast, session, actorRole],
  );

  const handleExportDespiecePdf = useCallback(
    async (projectId?: string) => {
            const project =
        projectId != null
          ? projects.find((p) => p.id === projectId)
          : selectedProject;
      if (!project || !catalog) return;
            if (
        session === 'auth' &&
        !canExportProductionForProjectRecord(actorRole, project)
      ) {
        toast({
          type: 'error',
          message:
            'Export de producción solo para Aceptado/En producción y roles de planta/ingeniería',
        });
        return;
      }
      const stampId = projectId ?? project.id;
      // downloadDespiecePdf performs its own delivery and reports the mode.
      let performed: ExportDelivery = 'cancelled';
      await runExport({
        build: async () => {
          const result = await downloadDespiecePdf(
            project,
            catalog,
            resolveCustomerName(project.customerId, customers),
          );
          if (!result.ok) return result;
          performed = result.delivery === 'saved' ? 'saved' : 'downloaded';
          return { ok: true, bytes: result.fileName, fileName: result.fileName };
        },
        deliver: async () => performed,
        onIssues: () =>
          toast({ type: 'error', message: 'No se pudo exportar despiece PDF' }),
        stamp: () => stampEngineeringGeneration(stampId),
      });
    },
    [selectedProject, projects, catalog, customers, toast, session, actorRole],
  );

  const handleExportCutPlanPdf = useCallback(
    async (cutPlan: import('@granete/domain').CutPlan) => {
      setExportBusy(true);
      try {
        const fileName = `${cutPlan.projectName || 'proyecto'}-plan-de-corte.pdf`;
        await downloadCutPlanPdf(cutPlan, fileName);
        toast({
          type: 'success',
          message: `✓ ${fileName} descargado`,
        });
      } catch (err) {
        toast({
          type: 'error',
          message:
            err instanceof Error
              ? err.message
              : 'Error al exportar plan de corte PDF',
        });
      } finally {
        setExportBusy(false);
      }
    },
    [toast],
  );

  const handleExportCutPlanDxf = useCallback(
    async (cutPlan: import('@granete/domain').CutPlan, variant: 'sheets' | 'pieces') => {
      setExportBusy(true);
      try {
        const suffix = variant === 'sheets' ? 'tableros' : 'piezas';
        // F130: a drilling resolution failure must not become a geometry-only DXF.
        const project =
          projects.find((p) => p.id === cutPlan.projectId) ??
          (selectedProject?.id === cutPlan.projectId ? selectedProject : undefined);
        if (!project || !catalog) {
          throw new Error('No se puede resolver la perforación del proyecto para exportar DXF');
        }
        const resolved = resolveProjectDrilling({ project, catalog });
        const resolutionIssue = resolved.resolutionIssues[0];
        if (resolutionIssue) {
          throw new Error(`No se puede exportar DXF: ${resolutionIssue.message} Revise el ítem ${resolutionIssue.projectItemId}.`);
        }
        const drillingIssue = resolved.patterns.find((pattern) => pattern.issues.length > 0);
        if (drillingIssue) {
          throw new Error(`No se puede exportar DXF: perforación inválida en ${drillingIssue.pieceCode}`);
        }
        // #995 K2: when the project's canonical release governs, the DXF
        // drilling layer draws the FROZEN routing holes — never the heuristic
        // chain. Fail-closed both ways: a transport failure throws (no DXF is
        // better than wrong holes) and any frozen join/coverage mismatch
        // throws inside the composer. No canonical authority ⇒ legacy
        // behavior unchanged.
        let drilling = resolved.data.patterns;
        if (frozenDrillingFetcher) {
          let frozen;
          try {
            frozen = await frozenDrillingFetcher(project.id);
          } catch {
            throw new Error(
              'No se pudo obtener el programa de perforación congelado de la liberación canónica: no se exporta un DXF con perforaciones no verificadas',
            );
          }
          if (frozen) {
            drilling = composeFrozenDrilling(project, frozen, resolved).drilling.patterns;
          }
        }
        await downloadCutPlanDxf(cutPlan, variant, undefined, undefined, { drilling });
        toast({
          type: 'success',
          message: `✓ Exportación DXF (${suffix}) descargada`,
        });
      } catch (err) {
        toast({
          type: 'error',
          message:
            err instanceof Error
              ? err.message
              : 'Error al exportar plan de corte DXF',
        });
      } finally {
        setExportBusy(false);
      }
    },
    [projects, selectedProject, catalog, toast, setExportBusy],
  );

  const handleExportCutPlanPtx = useCallback(
    async (
      cutPlan: import('@granete/domain').CutPlan,
      mode?: 'unified' | 'by-material',
      manufacturingLabels?: import('@granete/domain').ManufacturingLabelProjection,
    ) => {
      setExportBusy(true);
      try {
        // The explicit per-click choice from Optimización is the single source
        // of truth for bundling (unified vs per-material) — never a hidden
        // global preference.
        const selectedMode = mode ?? 'unified';
        let notMachineValidated = false;
        // #591: when a machine output target is configured, normal generation
        // uses ONLY that tuple — blocked targets produce zero outputs (exact
        // reason surfaced) and never fall back to the legacy generic PTX. The
        // bundling mode still applies: by-material yields one file per
        // material, bundled in a .zip.
        // #793: the release flow forwards the frozen manufacturing label
        // projection so the r5 route consumes its PARTS_INF/PARTS_UDI
        // authority from release truth; without it r5 blocks (fail-closed).
        const result: CuttingDownloadResult = await runWithCuttingOutputAuthority(
          cuttingOutputSelectionState,
          {
            selected: async (selection) => {
              const bundles = await generateSelectedCuttingOutput(
                cutPlan,
                selection,
                selectedMode,
                manufacturingLabels ? { manufacturingLabels } : undefined,
              );
              notMachineValidated = bundles.some(
                (bundle) => bundle.manifest.validationStatus !== 'VALIDATED',
              );
              return downloadCuttingArtifactBundles(
                bundles,
                cutPlan.projectName || cutPlan.projectId,
                undefined,
                selectedMode,
              );
            },
            legacy: () =>
              downloadCutPlanPtx(cutPlan, {
                projectName: cutPlan.projectName,
                projectCode: cutPlan.projectId,
                mode: selectedMode,
              }),
          },
        );
        const kindLabel = result.kind.toUpperCase();
        // #1769 F4: a candidate output says so at the moment of download.
        const candidateNote = notMachineValidated ? ' — candidato, no validado en máquina' : '';
        toast({
          type: 'success',
          message: result.zipped
            ? `✓ ${result.filesCount} ${result.filesCount === 1 ? 'archivo' : 'archivos'} ${kindLabel} ${result.filesCount === 1 ? 'generado' : 'generados'} para ${result.materialsCount} ${result.materialsCount === 1 ? 'material' : 'materiales'}${candidateNote}`
            : `✓ ${kindLabel} generado${candidateNote}`,
        });
      } catch (err) {
        toast({
          type: 'error',
          message:
            err instanceof Error
              ? err.message
              : 'Error al exportar plan de corte PTX',
        });
      } finally {
        setExportBusy(false);
      }
    },
    [toast, cuttingOutputSelectionState],
  );

  // #1005 K3 — KDTPanelFormat programs for the canonical release. The ONLY
  // drilling source that may reach a machine is the frozen routing program
  // (legacy F074 heuristics never fabricate): no canonical authority, a
  // fetch failure or a join/coverage mismatch is a hard error with zero
  // files — never a fallback to live/heuristic data.
  const handleExportMachiningKdt = useCallback(
    async (
      projectId?: string,
      // #1822 — the frozen labels of the release: the KDT names each piece by
      // the SAME code the PTX and the labels print.
      manufacturingLabels?: import('@granete/domain').ManufacturingLabelProjection,
    ) => {
      const project =
        projectId != null
          ? projects.find((p) => p.id === projectId)
          : selectedProject;
      // #1070 — never a mute return: every exit of this handler is a download
      // or an explained toast.
      if (!project || !catalog) {
        toast({
          type: 'error',
          message:
            'No se encontró el proyecto o el catálogo activo para exportar programas KDT.',
        });
        return;
      }
      if (
        session === 'auth' &&
        !canExportProductionForProjectRecord(actorRole, project)
      ) {
        toast({
          type: 'error',
          message:
            'Export de producción solo para Aceptado/En producción y roles de planta/ingeniería',
        });
        return;
      }
      setExportBusy(true);
      try {
        if (!frozenDrillingFetcher) {
          throw new Error(
            'La salida KDT requiere una liberación con autoridad canónica (snapshot congelado); no hay ruta congelada para este contexto.',
          );
        }
        const frozen = await frozenDrillingFetcher(project.id);
        if (!frozen) {
          throw new Error(
            'La salida KDT requiere una liberación liberada con snapshot congelado; este proyecto no tiene autoridad canónica.',
          );
        }
        const resolved = resolveProjectDrilling({ project, catalog });
        const resolutionIssue = resolved.resolutionIssues[0];
        if (resolutionIssue) {
          throw new Error(
            `No se puede exportar KDT: ${resolutionIssue.message} Revise el ítem ${resolutionIssue.projectItemId}.`,
          );
        }
        const composed = composeFrozenDrilling(project, frozen, resolved, manufacturingLabels);
        const machiningJob: import('@granete/domain').ResolvedMachiningJob = {
          jobId: `${project.id}--kdt`,
          provenance: {
            projectId: project.id,
            generatedAt: new Date().toISOString(),
            productionReleaseId: frozen.releaseId,
            bomFingerprint: frozen.manufacturingFingerprint,
          },
          drilling: composed.drilling,
          // #1822 — the KDT writer has no routing representation (the
          // Flexdrill evidences hole TypeNos only): the frozen routing cuts
          // stay OUT of its programs and are named in the download notice as
          // manual work — never dropped silently (#1302/§13.3).
        };
        const routingLeftOut = describeRoutingLeftOut(composed.routing);
        const result: CuttingDownloadResult = await runWithCuttingOutputAuthority(
          machiningOutputSelectionState,
          {
            selected: async (selection) => {
              const bundles = await generateSelectedMachiningOutput(machiningJob, selection);
              return downloadCuttingArtifactBundles(
                bundles,
                project.name,
                undefined,
                'by-material',
                `programas-kdt-${(project.name || project.id)
                  .toLowerCase()
                  .replace(/[^a-z0-9]+/g, '-')
                  .replace(/^-|-$/g, '')}.zip`,
              );
            },
            legacy: async () => {
              throw new Error(
                'Configurá la salida de mecanizado (KDT) en Configuración → Salida de máquina antes de exportar programas.',
              );
            },
          },
        );
        // #1822 — operations the machine cannot make are named, never dropped silently.
        const manualNote =
          [describeManualOperations(composed.manualOperations), routingLeftOut]
            .filter((note): note is string => note !== null)
            .join(' ') || null;
        const downloaded = result.zipped
          ? // #1822 — programs, not files: every program ships with its manifest.
            `✓ ${result.materialsCount} programa${result.materialsCount === 1 ? '' : 's'} KDT en ${result.fileName}`
          : `✓ ${result.fileName}`;
        toast({
          type: manualNote ? 'warning' : 'success',
          message: manualNote ? `${downloaded}. ${manualNote}` : downloaded,
        });
      } catch (err) {
        toast({
          type: 'error',
          message:
            err instanceof Error ? err.message : 'Error al exportar programas KDT',
        });
      } finally {
        setExportBusy(false);
      }
    },
    [
      projects,
      selectedProject,
      catalog,
      toast,
      session,
      actorRole,
      frozenDrillingFetcher,
      machiningOutputSelectionState,
    ],
  );

  const handleReleaseToDelivery = useCallback(
    async (projectId: string) => {
      const project = projects.find((p) => p.id === projectId);
      if (!project) return;
      try {
        const released = await updateProjectTechnicalWorkflow(projectId, {
          technicalStatus: 'ready_to_install',
          comment:
            '✓ 100% de los bultos cargados en el transporte. Orden liberada para entrega.',
        });
        if (!released) return;
        toast({
          type: 'success',
          message: '✓ Orden liberada exitosamente a entrega / transporte',
        });
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Error al liberar orden a entrega';
        toast({
          type: 'error',
          message: msg,
        });
      }
    },
    [projects, updateProjectTechnicalWorkflow, toast],
  );

  const handleExportProductionPack = useCallback(
    async (projectId?: string) => {
      const project =
        projectId != null
          ? projects.find((p) => p.id === projectId)
          : selectedProject;
      if (!project || !catalog) return;
      if (
        session === 'auth' &&
        !canExportProductionForProjectRecord(actorRole, project)
      ) {
        toast({
          type: 'error',
          message:
            'Export de producción solo para Aceptado/En producción y roles de planta/ingeniería',
        });
        return;
      }
      // Optional annexes that failed are listed — never silently missing.
      let omissionNote = '';
      let candidateNote = '';
      await runExport({
        build: async () => {
          // #995: when the project's canonical release governs, the drilling
          // annex composes from the FROZEN routing program. A fetch failure
          // degrades to the legacy annex and is surfaced in the omissions
          // note — never a silent downgrade.
          let frozen: import('../exportProductionPack').FrozenDrillingSource | null | undefined;
          if (frozenDrillingFetcher) {
            try {
              frozen = await frozenDrillingFetcher(project.id);
            } catch (error) {
              omissionNote = ' (perforaciones congeladas no disponibles: fallback local)';
              if (session === 'auth') {
                console.warn('[export] frozen drilling fetch failed', error);
              }
            }
          }
          // #1673: the pack's plan PDF comes from the canonical release.
          let plan: ProductionPackPlanPdf = { omission: 'plano y elevaciones (sin liberación)' };
          try {
            const released = releasedPlanFetcher ? await releasedPlanFetcher(project.id) : null;
            if (released) {
              const built = await buildReleasedPlanPdf(project.name, resolveCustomerName(project.customerId, customers), released);
              plan = built.ok ? { bytes: built.bytes } : { omission: `plano y elevaciones (${built.message})` };
            }
          } catch (error) {
            plan = { omission: 'plano y elevaciones (no se pudo leer el plano de la liberación)' };
            if (session === 'auth') console.warn('[export] released plan fetch failed', error);
          }
          // #682: the pack carries the frozen labels of the release with
          // their receipt; those without a receipt stay out of it.
          const labelSource = releaseLabelsFor?.(project.id);
          const labels = await loadPackLabels(project, labelSource);
          const hardware = await loadProjectHardware(project, releaseHardwareFor?.(project.id));
          const buildPack = (packLabels: typeof labels) =>
            buildProductionPackExport(
              project,
              catalog,
              resolveCustomerName(project.customerId, customers),
              { cuttingOutputState: cuttingOutputSelectionState },
              frozen ?? undefined,
              plan,
              packLabels,
              hardware,
            );
          let result = await buildPack(labels);
          if (result.ok && labels?.kind === 'release' && labelSource) {
            const unregistered = await recordPackLabels(labelSource, labels, result.includedLabels);
            if (unregistered.length > 0) result = await buildPack({ ...labels, unregistered });
          }
          if (result.ok && result.omissions.length > 0) {
            omissionNote = ` (sin: ${result.omissions.join(', ')})`;
          }
          // #1769 F4: the pack's machine file says it is a candidate at download.
          if (result.ok && result.includesMachineCandidate) {
            candidateNote = ' — incluye archivo de máquina candidato, no validado en máquina';
          }
          return result;
        },
        onIssues: (issues) =>
          toast({
            type: 'error',
            message:
              issues.find((issue) => issue.field === 'machineOutputSelection')
                ?.message ??
              'No se pudo armar el pack: revisá el pedido (falta el corte Optimizer)',
          }),
        // PROD-3.2 — stamp OP export revision so stale detection works.
        stamp: () => {
          recordProductionExport(project.id);
          stampEngineeringGeneration(project.id);
        },
        successMessage: (fileName, delivery) =>
          delivery === 'saved'
            ? `✓ ${fileName} guardado${omissionNote}${candidateNote}`
            : `✓ ${fileName} descargado${omissionNote}${candidateNote}`,
      });
    },
    [
      selectedProject,
      projects,
      catalog,
      customers,
      toast,
      session,
      actorRole,
      recordProductionExport,
      cuttingOutputSelectionState,
      releasedPlanFetcher,
      releaseLabelsFor,
      releaseHardwareFor,
    ],
  );

  /**
   * #642/3: commercial exports act on ONE exact QuoteRevision selected by id
   * from the shell's cached revision list (blocker 1) — never on the mutable
   * Project, an implicit "latest", or the visible authority only. Unknown
   * ids, legacy snapshot-less revisions and org-withheld retail amounts
   * (manufacturing-only callers) fail closed with an actionable inline issue.
   */
  const handleExportCommercialQuote = useCallback(
    async (revisions: ReadonlyArray<QuoteRevisionDetail>, quoteRevisionId: string) => {
      const resolved = resolveExactRevisionExportSource(revisions, quoteRevisionId);
      if (!resolved.ok) {
        await runExport({ build: async () => resolved });
        return;
      }
      await runExport({
        build: () =>
          buildCommercialQuoteExport(resolved.source, { amountsVisible: showCosts }),
      });
    },
    [showCosts],
  );

  /**
   * #1650: the ONE builder of the client PDF for an exact revision — the
   * download and «Enviar por email» call it with the same options, so the
   * emailed attachment is byte-identical to the downloaded file.
   */
  const buildCommercialQuotePdfForRevision = useCallback(
    async (
      revisions: ReadonlyArray<QuoteRevisionDetail>,
      quoteRevisionId: string,
      variant: 'detailed' | 'summary',
    ) => {
      const resolved = resolveExactRevisionExportSource(revisions, quoteRevisionId);
      if (!resolved.ok) return resolved;
      return buildCommercialQuotePdfExport(resolved.source, {
        amountsVisible: showCosts,
        variant,
        workshopName: workspaceSettings?.workshopName,
      });
    },
    [showCosts, workspaceSettings],
  );

  const handleExportCommercialQuotePdf = useCallback(
    async (
      revisions: ReadonlyArray<QuoteRevisionDetail>,
      quoteRevisionId: string,
      variant: 'detailed' | 'summary',
    ) => {
      await runExport({
        build: () => buildCommercialQuotePdfForRevision(revisions, quoteRevisionId, variant),
      });
    },
    [buildCommercialQuotePdfForRevision],
  );

  return {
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
  };
}
