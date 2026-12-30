/**
 * useQuoteDerivations — quote/estimate derivations for the shell (F120
 * extract from App.tsx): workshop settings + cost visibility, module preview
 * & card estimates, selected-project quote, material summary, project card
 * estimates, and the dashboard stats/recent/portfolio derivations.
 */

import { useMemo } from 'react';

import type {
  Catalog,
  Customer,
  MaterialBoard,
  Module,
  Project,
  ProjectMaterialSummary,
  QuoteBreakdown,
  WorkshopSettings,
} from '@granete/domain';
import {
  generateProjectMaterialSummary,
  resolveWorkshopSettings,
  roleLabelEs,
  rolesCanViewCosts,
} from '@granete/domain';
import {
  computeModuleCostPreview,
  computeProjectSalePrices,
  computeSelectedProjectBreakdown,
} from './breakdown';
import type { ProjectProfileDemandState, ProjectProfileDemandStatus } from './useProjectProfileDemand';
import type { ProjectsServerEstimates } from './useProjectsServerEstimates';
import {
  aggregatePortfolioByOwner,
  countActiveMaterials,
  countActiveProjects,
  countModules,
  countMonthlyUnpriced,
  resolveCustomerName,
  selectRecentProjects,
  sumMonthlyQuotedTotal,
} from '@granete/ui';
import type { SessionMode } from '../session';

export interface QuoteDerivationsDeps {
  readonly workspaceSettings: WorkshopSettings | undefined;
  readonly session: SessionMode;
  readonly actorRoles: readonly string[] | null | undefined;
  readonly catalog: Catalog | null;
  readonly modules: readonly Module[];
  readonly materials: readonly MaterialBoard[];
  readonly customers: readonly Customer[];
  readonly projects: readonly Project[];
  readonly selectedProject: Project | undefined | null;
  readonly editingModuleId: string | null;
  readonly canViewPortfolioDashboard: boolean;
  readonly assignableOwners: readonly { id: string; name: string; role?: string }[];
  /** Governed joinery demand for the selected project (#989): server-derived
   * by the authoring resolve at the shell boundary; absent = no demand path. */
  readonly profileDemand?: ProjectProfileDemandState;
  /** Served (demand-priced) breakdowns for quote-less projects (#989 slice 2):
   * with a server these are the only live prices shown (#1884). */
  readonly serverEstimates?: ProjectsServerEstimates;
}

export function useQuoteDerivations(deps: QuoteDerivationsDeps) {
  const {
    workspaceSettings,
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
  } = deps;

  const workshopSettings = resolveWorkshopSettings(workspaceSettings);
  /** Guest/local: full costs; auth uses COST-01 + COST-02 flag (F039/F044). */
  const showCosts =
    session === 'guest' ||
    rolesCanViewCosts(actorRoles ?? [], {
      vendedorCanViewCosts: workshopSettings.vendedorCanViewCosts,
    });

  /** #455: the zeros of a store's copied catalog are not costs, so nothing
   * calculated with them is shown. */
  const costsWithheld = workshopSettings.catalogCostsWithheld === true;
  const showFactoryCosts = showCosts && !costsWithheld;

  const modulePreview = useMemo(() => {
    if (!editingModuleId || !catalog || costsWithheld) {
      return {
        costPreview: null as QuoteBreakdown | null,
        previewBlocked: false,
        missingGroups: [] as readonly string[],
        previewError: null as string | null,
      };
    }
    const mod = modules.find((m) => m.id === editingModuleId);
    if (!mod) {
      return {
        costPreview: null,
        previewBlocked: true,
        missingGroups: [] as readonly string[],
        previewError: null as string | null,
      };
    }
    return computeModuleCostPreview(mod, catalog);
  }, [editingModuleId, modules, catalog, costsWithheld]);

  /** Sale-price estimates for module cards — domain only in the shell (F021). */
  const moduleEstimates = useMemo(() => {
    const map: Record<string, number | null> = {};
    if (!catalog || costsWithheld) return map;
    for (const mod of modules) {
      const preview = computeModuleCostPreview(mod, catalog);
      map[mod.id] = preview.costPreview?.salePrice ?? null;
    }
    return map;
  }, [modules, catalog, costsWithheld]);

  const projectQuote = useMemo(
    () =>
      catalog
        ? computeSelectedProjectBreakdown(
            selectedProject ?? undefined,
            catalog,
            profileDemand?.status === 'ready' ? profileDemand.matrix : undefined,
          )
        : {
            breakdown: null as QuoteBreakdown | null,
            previewBlocked: false,
            missingGroups: [] as readonly string[],
            breakdownError: null as string | null,
          },
    [selectedProject, catalog, profileDemand],
  );
  /** #989: honest demand state for the display — 'loading' must never read as
   * a quiet $0 hardware line; 'unavailable' means the org has no governed
   * demand path and the preview is complete as-is. */
  const projectDemandStatus: ProjectProfileDemandStatus = profileDemand?.status ?? 'unavailable';

  /** F047: m² / herrajes summary — same gate as price preview. */
  const materialSummary = useMemo((): ProjectMaterialSummary | null => {
    if (!catalog || !selectedProject) return null;
    if (projectQuote.previewBlocked || !projectQuote.breakdown) return null;
    try {
      return generateProjectMaterialSummary(selectedProject ?? undefined, catalog);
    } catch {
      return null;
    }
  }, [catalog, selectedProject, projectQuote.previewBlocked, projectQuote.breakdown]);

  /** Sale price per project: Inicio, Producción, presentation and Proyectar. */
  const projectEstimates = useMemo(
    () =>
      catalog
        ? computeProjectSalePrices(
            projects,
            catalog,
            serverEstimates?.estimates ?? {},
            session === 'auth',
          )
        : {},
    [projects, catalog, serverEstimates?.estimates, session],
  );

  /**
   * Dashboard stats (F023). PENDING #642 surface: monthlyQuotedTotal still
   * sums projectEstimates (priceSnapshot / live catalog) over
   * Project.status+updatedAt — a reliable replacement needs an event-dated
   * read model (which revision event defines “cotizado del mes”) plus a
   * currency aggregation policy; do NOT silently relabel the legacy metric.
   */
  const dashboardStats = useMemo(
    () => ({
      activeProjects: countActiveProjects(projects),
      monthlyQuotedTotal: sumMonthlyQuotedTotal(projects, projectEstimates),
      monthlyUnpriced: countMonthlyUnpriced(projects, projectEstimates),
      pricesLoading: serverEstimates?.status === 'loading',
      modulesCount: countModules(modules),
      activeMaterials: countActiveMaterials(materials),
    }),
    [projects, projectEstimates, modules, materials, serverEstimates?.status],
  );

  /**
   * Recent navigation entries for the Inicio cards (#642): workspace order
   * (selectRecentProjects) plus live fallback identity only. The commercial
   * representation — status badge, frozen identity, exact total, activity
   * date — is resolved by the Dashboard from the batch commercial summaries,
   * the same server authority the Cotizaciones list consumes.
   */
  const dashboardRecent = useMemo(() => {
    return selectRecentProjects(projects, 5).map((project) => ({
      id: project.id,
      name: project.name,
      customerLabel: resolveCustomerName(project.customerId, customers),
    }));
  }, [projects, customers]);

  /**
   * F037: multi-owner portfolio table for gerente/admin only.
   * PENDING #642 surface (with dashboardStats/countActiveProjects): still
   * aggregates projectEstimates over Project.status — needs the same
   * event-dated revision read model before it can follow commercial truth.
   */
  const dashboardOwnerBreakdown = useMemo(() => {
    if (!canViewPortfolioDashboard) return undefined;
    return aggregatePortfolioByOwner(
      projects,
      projectEstimates,
      assignableOwners,
      (role) => roleLabelEs(role),
    );
  }, [
    canViewPortfolioDashboard,
    projects,
    projectEstimates,
    assignableOwners,
  ]);


  return {
    workshopSettings,
    showCosts,
    showFactoryCosts,
    modulePreview,
    moduleEstimates,
    projectQuote,
    projectDemandStatus,
    materialSummary,
    projectEstimates,
    dashboardStats,
    dashboardRecent,
    dashboardOwnerBreakdown,
  };
}
