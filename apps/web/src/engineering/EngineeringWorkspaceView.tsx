// R5-10 #1095 — engineering workspace view moved verbatim out of
// ShellView's render. Pattern (b) of the #1095 scoping: the shell passes its
// ctx and the useEngineeringShellState bundle as typed objects; this view
// destructures the identical names so the JSX below is the block, unchanged.
// The `navId === 'engineering' && routeEngineeringProjectId` gate stays in
// ShellView.
import type { ReactNode } from 'react';
import { FileQuestion } from 'lucide-react';
import type { ProductionCutRow, ReleaseCuttingDemandBase } from '@granete/domain';
import { awaitsMaterialRequirements, generateHardwareList, releaseBaseFromDemand, releaseCutRowsFromDemand } from '@granete/domain';
import { EmptyState, ScreenBoundary, EngineeringWorkspace, resolveCustomerName, buildProductionOrderReadiness } from '@granete/ui';
import { downloadPlanSheetPdf } from '../exportPlanSheet';
import { deriveEngineeringWorkshopOccurrenceView, resolveEffectiveOccurrenceContext } from '../workshopOccurrenceContext';
import { completeEngineeringCommand, startEngineeringCommand } from '../engineeringState';
import { engineeringProjectPath, pathForNav } from '../routes';
import { DEFAULT_API_BASE } from '../session';
import { loadReleaseCutPlan, saveReleaseCutPlan } from '@granete/storage';
import { getProjectStoreState } from '../stores';
import type { ShellViewCtx } from '../ShellView';
import type { useEngineeringShellState } from './useEngineeringShellState';

export interface EngineeringWorkspaceViewProps {
  readonly ctx: ShellViewCtx;
  readonly engineeringShell: ReturnType<typeof useEngineeringShellState>;
  readonly runPlanPdf: (run: () => ReturnType<typeof downloadPlanSheetPdf>) => Promise<void>;
  readonly canExportProductionUnion: boolean;
}

export function EngineeringWorkspaceView({
  ctx,
  engineeringShell,
  runPlanPdf,
  canExportProductionUnion,
}: EngineeringWorkspaceViewProps): ReactNode {
  const {
    activeOrg,
    agregados,
    ambientCategories,
    ambientMaterials,
    authToken,
    authUser,
    canExportProduction,
    canMarkProduced,
    catalog,
    components,
    customers,
    cuttingOutputTarget = null,
    edges,
    exportBusy,
    goHomeFromScreen,
    handleExportAssemblySheets,
    handleExportCncPilot,
    handleExportCutListCsv,
    handleExportCutPlanDxf,
    handleExportCutPlanPdf,
    handleExportCutPlanPtx,
    handleExportDespiecePdf,
    handleExportElevations,
    handleExportHardwareList,
    handleExportMachiningKdt,
    handleExportModuleLabels,
    handleExportOptimizer,
    handleExportPieceLabels,
    handleExportProductionPack,
    hardware,
    importNestingResult,
    location,
    machiningOutputTarget = null,
    materials,
    modules,
    navigate,
    optionGroups,
    projectActions,
    projects,
    releaseLabelsFor,
    resolveCuttingOutputTarget,
    resolveMediaUrl,
    routeEngineeringProjectId,
    routeEngineeringReleaseId,
    routeEngineeringTab,
    structures,
    workshopSettings,
  } = ctx;
  const {
    engManufacturingLabels,
    engManufacturingLabelsError,
    engPartLabels,
    engineeringCommandBusy,
    engineeringCommandError,
    engineeringDemandContext,
    engineeringPlanState,
    engineeringReleaseContext,
    engineeringStateContext,
    projectWorkshopOccurrences,
    runReleaseEngineeringCommand,
  } = engineeringShell;
  return (
        <ScreenBoundary screenLabel="Ingeniería" onGoHome={goHomeFromScreen}>
        {(() => {
        const engProject = projects.find((p) => p.id === routeEngineeringProjectId);
        if (!engProject) {
          return (
            <EmptyState
              icon={FileQuestion}
              title="Proyecto no encontrado"
              description="Puede haberse eliminado o el enlace es de otra obra."
              actionLabel="Volver a Ingeniería"
              onAction={() => navigate(pathForNav('engineering'))}
            />
          );
        }
        // #738 — an explicitly pinned release that cannot be verified
        // (unknown, foreign to this obra or not authorized for this session)
        // fails SAFE: never fall back to an implicit "latest" context.
        if (routeEngineeringReleaseId && engineeringReleaseContext.kind === 'error') {
          return (
            <EmptyState
              icon={FileQuestion}
              title="Liberación no disponible"
              description={engineeringReleaseContext.message}
              actionLabel="Reintentar"
              secondaryActionLabel="Volver a Ingeniería"
              onAction={engineeringReleaseContext.retry}
              onSecondaryAction={() => navigate(pathForNav('engineering'))}
            />
          );
        }
        // #738 — pinned release context for the workspace. When ready it is
        // the EXACT liberation this screen was opened with (the URL param,
        // pinned from the server authority on general entry); the data tabs
        // below keep reading the live editable state and are labeled as a
        // working view, never as frozen release content (#739 owns that).
        const engReleaseContext =
          engineeringReleaseContext.kind === 'ready'
            ? {
                state: 'ready' as const,
                view: {
                  releaseNumber: engineeringReleaseContext.release.release_number,
                  designRevisionNumber:
                    engineeringReleaseContext.release.design_revision_number,
                  quoteLabel: engineeringReleaseContext.quoteLabel,
                  releasedAt: engineeringReleaseContext.release.released_at,
                },
              }
            : engineeringReleaseContext.kind === 'loading'
              ? { state: 'loading' as const }
              : undefined;
        // #781 micro-task #3B — the workshop query only starts after the
        // exact release verifies, so while the URL already pins a releaseId
        // but the release context still loads, the occurrence context would
        // read `idle` (live allowed). That window reads `loading` instead —
        // the fetch itself never starts early, only the view states combine.
        const effectiveOccurrenceContext = resolveEffectiveOccurrenceContext({
          routeReleaseId: routeEngineeringReleaseId,
          releaseContextKind: engineeringReleaseContext.kind,
          occurrenceContext: projectWorkshopOccurrences,
        });
        // #781 micro-task #3 — the occurrence-gated BOM view: while the
        // exact release's frozen authority is still loading, NOTHING
        // live-derived is produced (no BOM, no cut rows, no labels) — the
        // screen waits for the frozen authority instead of flashing live
        // content. Pre-release/legacy (idle) keeps the live working view.
        const engWorkshopView = deriveEngineeringWorkshopOccurrenceView({
          project: engProject,
          catalog,
          modules,
          occurrenceContext: effectiveOccurrenceContext,
          moduleLabelsMeta: {
            customerName: resolveCustomerName(engProject.customerId, customers),
            revision: engProject.production?.revision?.toString(),
          },
        });
        const engBomProject = engWorkshopView.bomProject;
        const engModules = engWorkshopView.modules;
        const engCutRows = engWorkshopView.cutRows;
        const engCutError = engWorkshopView.cutError;
        // #739 — with a verified release context the despiece/optimización
        // demand comes from the FROZEN cutting-demand projection of the exact
        // release — never from the live project/catálogo. Mapping failures
        // (a frozen material/canto no longer in the catalog) are honest
        // blockers; the live rows stay untouched for the working-view tabs.
        let engFrozenDemand:
          | {
              readonly status: 'loading';
            }
          | {
              readonly status: 'error';
              readonly message: string;
              readonly retry: () => void;
            }
          | {
              readonly status: 'ready';
              readonly rows: readonly ProductionCutRow[];
              readonly base: ReleaseCuttingDemandBase;
            }
          | undefined;
        if (engReleaseContext?.state === 'ready') {
          if (engineeringDemandContext.kind === 'loading') {
            engFrozenDemand = { status: 'loading' };
          } else if (engineeringDemandContext.kind === 'error') {
            engFrozenDemand = {
              status: 'error',
              message: engineeringDemandContext.message,
              retry: engineeringDemandContext.retry,
            };
          } else if (engineeringDemandContext.kind === 'ready') {
            try {
              engFrozenDemand = {
                status: 'ready',
                rows: releaseCutRowsFromDemand(
                  engineeringDemandContext.demand,
                  catalog ?? null,
                ),
                base: releaseBaseFromDemand(engineeringDemandContext.demand),
              };
            } catch (err) {
              engFrozenDemand = {
                status: 'error',
                message:
                  err instanceof Error
                    ? err.message
                    : 'No se pudo resolver el despiece congelado de la liberación',
                retry: engineeringDemandContext.retry,
              };
            }
          }
        }
        // The readiness gate for the release context reports the FROZEN rows
        // (what must be manufactured); the live derivation keeps feeding the
        // legacy working view only.
        const engReadiness = buildProductionOrderReadiness({
          project: engProject,
          cutRows: engFrozenDemand?.status === 'ready' ? engFrozenDemand.rows : engCutRows,
          cutListError:
            engFrozenDemand?.status === 'error'
              ? engFrozenDemand.message
              : (engCutError ?? null),
        });
        // #740 — durable Engineering state of the pinned release for the
        // workspace chip + commands. Fail-closed: while loading (or on error)
        // no command is offered. The completion fact renders the server date
        // and the actor when this session can name it honestly.
        let engEngineeringState:
          | { readonly status: 'loading' }
          | { readonly status: 'error'; readonly message: string; readonly retry: () => void }
          | {
              readonly status: 'ready';
              readonly phase: 'pending' | 'in_progress' | 'completed';
              readonly version: number;
              readonly completedByLabel: string | null;
              readonly completedAtLabel: string | null;
            }
          | undefined;
        if (engReleaseContext?.state === 'ready' && routeEngineeringReleaseId) {
          if (engineeringStateContext.kind === 'loading') {
            engEngineeringState = { status: 'loading' };
          } else if (engineeringStateContext.kind === 'error') {
            engEngineeringState = {
              status: 'error',
              message: engineeringStateContext.message,
              retry: engineeringStateContext.retry,
            };
          } else if (engineeringStateContext.kind === 'ready') {
            const engState = engineeringStateContext.state;
            engEngineeringState = {
              status: 'ready',
              phase: engState.phase,
              version: engState.version,
              completedAtLabel: engState.completedAt
                ? new Intl.DateTimeFormat('es-AR', {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  }).format(new Date(engState.completedAt))
                : null,
              completedByLabel:
                engState.completedBy && engState.completedBy === authUser?.id
                  ? (authUser.name || 'vos')
                  : null,
            };
          }
        }
        // engLabels/engLabelsError/engModuleLabels/engModuleLabelsError come
        // from the occurrence-gated view above (all null while any release
        // authority loads — never live labels).
        const engLabels = engWorkshopView.labels;
        const engLabelsError = engWorkshopView.labelsError;
        const engModuleLabels = engWorkshopView.moduleLabels;
        const engModuleLabelsError = engWorkshopView.moduleLabelsError;
        let engHardwareRows: ReturnType<typeof generateHardwareList> | null = null;
        let engHardwareError: string | null = null;
        if (catalog) {
          try {
            engHardwareRows = generateHardwareList(engProject, catalog);
          } catch (err) {
            engHardwareError = err instanceof Error ? err.message : 'Error al resolver herrajes';
          }
        }
        return (
          <>
            {/* #781 micro-task #3 — while the exact release's frozen
                occurrence authority resolves, the BOM/labels surfaces below
                are all null (never live content): say so explicitly. */}
            {engWorkshopView.occurrencesLoading ? (
              <p className="eng-workspace__live-notice" data-testid="eng-occurrences-loading">
                Cargando ocurrencias congeladas de la liberación…
              </p>
            ) : null}
            <EngineeringWorkspace
            key={`${engProject.id}:${routeEngineeringReleaseId ?? 'legacy'}`}
            project={engProject}
            releaseContext={engReleaseContext}
            plan={
              engineeringPlanState && engineeringReleaseContext.kind === 'ready'
                ? {
                    state: engineeringPlanState,
                    releaseLabel: `Liberación ${engineeringReleaseContext.release.release_number}`,
                    revisionLabel: `Revisión ${engineeringReleaseContext.release.design_revision_number}`,
                    onExportPdf: (scene, variant) =>
                      runPlanPdf(() =>
                        downloadPlanSheetPdf(scene, variant, {
                          projectName: engProject.name,
                          customerName: resolveCustomerName(engProject.customerId, customers),
                          // The sheet is pinned through the release: name both.
                          pinnedLabel: `Liberación ${engineeringReleaseContext.release.release_number} · Revisión ${engineeringReleaseContext.release.design_revision_number}`,
                          releasedAt: engineeringReleaseContext.release.released_at,
                        }),
                      ),
                  }
                : undefined
            }
            modules={engModules}
            catalog={catalog}
            catalog3d={
              catalog
                ? {
                    modules,
                    structures,
                    components,
                    agregados,
                    materials,
                    edges,
                    hardware,
                    optionGroups,
                    ambientMaterials,
                    ambientCategories,
                  }
                : null
            }
            cutRows={engCutRows}
            cutError={engCutError}
            readiness={engReadiness}
            labels={engLabels}
            labelsError={engLabelsError}
            moduleLabels={engModuleLabels}
            moduleLabelsError={engModuleLabelsError}
            pinnedReleaseId={routeEngineeringReleaseId}
            releaseLabels={releaseLabelsFor(engProject.id)}
            hardwareRows={engHardwareRows}
            hardwareError={engHardwareError}
            customerLabel={resolveCustomerName(engProject.customerId, customers)}
            initialTab={routeEngineeringTab ?? undefined}
            onTabChange={(tab) => {
              // #1183 P3: tab persistido en la URL (replace, sin ruido).
              const target = engineeringProjectPath(engProject.id, {
                releaseId: routeEngineeringReleaseId,
                tab,
              });
              if (location.pathname + location.search !== target) {
                navigate(target, { replace: true });
              }
            }}
            defaultCutStrategy={workshopSettings.defaultCutStrategy}
            defaultSawKerfMm={workshopSettings.defaultSawKerfMm}
            defaultTrimMargins={workshopSettings.defaultTrimMargins}
            onBack={() => navigate(pathForNav('engineering'))}
            resolveMediaUrl={resolveMediaUrl}
            onExportModulePdf={(labels) => { void handleExportModuleLabels(engProject.id, { labels }); }}
            onExportHardware={() => { void handleExportHardwareList(engProject.id); }}
            onExportElevations={() => { void handleExportElevations(engProject.id); }}
            onExportOptimizer={() => { void handleExportOptimizer(engProject.id); }}
            onExportProductionPack={() => { void handleExportProductionPack(engProject.id); }}
            onExportCutListCsv={() => { void handleExportCutListCsv(engProject.id); }}
            onExportPieceLabels={(lbls, opts) => { void handleExportPieceLabels(engProject.id, { labels: lbls, perUnit: opts.perUnit }); }}
            onExportModuleLabels={(lbls) => { void handleExportModuleLabels(engProject.id, { labels: lbls }); }}
            onExportAssemblySheets={() => { void handleExportAssemblySheets(engProject.id); }}
            onExportCncPilot={() => { void handleExportCncPilot(engProject.id); }}
            onExportDespiecePdf={() => { void handleExportDespiecePdf(engProject.id); }}
            onSaveCutPlan={(plan) => { projectActions.saveCutPlan(engProject.id, plan); }}
            onExportCutPlanPdf={(plan) => { void handleExportCutPlanPdf(plan); }}
            onExportCutPlanDxf={(plan, variant) => { void handleExportCutPlanDxf(plan, variant); }}
            onExportCutPlanPtx={(plan, mode, manufacturingLabels) => {
              void handleExportCutPlanPtx(plan, mode, manufacturingLabels);
            }}
            /* #739 — frozen release demand + release-scoped plan persistence:
               the optimización/despiece surfaces consume the exact release
               content; every other tab keeps its live working view. */
            releaseCuttingDemand={engFrozenDemand}
            manufacturingLabels={engManufacturingLabels}
            partLabels={engPartLabels}
            releaseCutPlan={
              engFrozenDemand?.status === 'ready'
                ? loadReleaseCutPlan(
                    { organizationId: activeOrg?.id ?? 'no-org' },
                    engProject.id,
                    engFrozenDemand.base.releaseId,
                  )
                : undefined
            }
            onSaveReleaseCutPlan={(plan) => {
              // #739 review R2 — the canonical callback never resolves with a
              // silent void: saving without the verified base of THIS screen
              // is a defect and must fail loudly (the panel also blocks the
              // button, this is the second lock on the same door).
              if (engFrozenDemand?.status !== 'ready') {
                throw new Error(
                  'La liberación de esta pantalla no está verificada; no se puede guardar el plan',
                );
              }
              return saveReleaseCutPlan(
                { organizationId: activeOrg?.id ?? 'no-org' },
                engProject.id,
                engFrozenDemand.base.releaseId,
                plan,
              );
            }}
            cuttingOutputTarget={cuttingOutputTarget}
            machiningOutputTarget={machiningOutputTarget}
            onExportMachiningKdt={
              canExportProduction
                ? () => {
                    void handleExportMachiningKdt(engProject.id, engManufacturingLabels ?? undefined);
                  }
                : undefined
            }
            resolveCuttingOutputTarget={
              resolveCuttingOutputTarget && engManufacturingLabelsError
                ? (plan, ...rest: unknown[]) => {
                    // The panel forwards its labels as a second argument.
                    const target = (
                      resolveCuttingOutputTarget as (
                        ...args: unknown[]
                      ) => ReturnType<NonNullable<typeof resolveCuttingOutputTarget>>
                    )(plan, ...rest);
                    // #1769 F6: name the real cause of the missing label authority.
                    return target && target.blockerCode === 'ptx_compile.label_authority_missing'
                      ? {
                          ...target,
                          // Keep every reason the resolver gave; add the real cause.
                          blockerMessage: `${target.blockerMessage} Causa: ${engManufacturingLabelsError}`,
                          recoveryHint: 'Volvé a liberar la producción para congelar los códigos de las piezas.',
                        }
                      : target;
                  }
                : resolveCuttingOutputTarget
            }
            canImportNesting={canMarkProduced || canExportProductionUnion}
            onImportNesting={(result) => { importNestingResult(engProject.id, result); }}
            exportBusy={exportBusy}
            onSendToProduction={() => {
              if (!catalog) return;
              projectActions.sendProjectToProduction(
                engProject.id,
                authUser?.id ?? 'unknown',
                catalog,
              );
            }}
            onMarkDocumented={() => {
              projectActions.recordEngineeringGeneration(
                engProject.id,
                authUser?.id ?? 'unknown',
              );
            }}
            /* #740 — durable per-release Engineering state + the EXPLICIT
               start/complete commands (exact pinned release; server actor +
               timestamps; nothing fires on reads/navigation/exports). */
            releaseEngineeringState={engEngineeringState}
            releaseEngineeringBusy={engineeringCommandBusy}
            releaseEngineeringError={engineeringCommandError}
            onStartReleaseEngineering={() => {
              if (!authToken || !routeEngineeringReleaseId) return;
              void runReleaseEngineeringCommand(() =>
                startEngineeringCommand({
                  baseUrl: DEFAULT_API_BASE,
                  token: authToken,
                  projectId: engProject.id,
                  releaseId: routeEngineeringReleaseId,
                }),
              );
            }}
            onCompleteReleaseEngineering={() => {
              if (!authToken || !routeEngineeringReleaseId) return;
              if (engineeringStateContext.kind !== 'ready') return;
              void runReleaseEngineeringCommand(() =>
                completeEngineeringCommand({
                  baseUrl: DEFAULT_API_BASE,
                  token: authToken,
                  projectId: engProject.id,
                  releaseId: routeEngineeringReleaseId,
                  expectedVersion: engineeringStateContext.state.version,
                }),
              ).then((done) => {
                // #1965: finishing Engineering hands Almacén the exact list to
                // reserve. If it fails, the obra waits there with the reason.
                const current = getProjectStoreState().projects.find((p) => p.id === engProject.id);
                if (done && current && awaitsMaterialRequirements(current)) {
                  return ctx.planningHandlers.onDerive?.(engProject.id);
                }
              });
            }}
          />
          </>
        );
        })()}
        </ScreenBoundary>
  );
}
