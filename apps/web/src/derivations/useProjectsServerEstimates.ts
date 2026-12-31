import { useMemo, useRef } from 'react';

import { useQueries } from '@tanstack/react-query';

import { breakdownFromApi, type ServedBreakdown } from '@granete/storage';
import type { Project, Workspace } from '@granete/domain';

import { calcProjectBreakdownWithProfileDemand } from '@granete/domain';
import { canShowProjectPricePreview, PROJECT_SERVER_ESTIMATES_QUERY_KEY } from '@granete/ui';

type CatalogLike = Workspace['catalog'];

/**
 * Speculative fetches must never produce console noise: the browser logs a
 * NATIVE console.error for any non-2xx response, and several gate surfaces
 * are console-strict. The local mirror is the parity mirror of the served
 * calculation — a project it cannot compute is exactly one the server would
 * answer 400, so it is skipped instead of fetched.
 */
export function locallyComputable(
  project: Project,
  catalog: CatalogLike | undefined,
): boolean {
  if (!catalog) return false;
  // #454: without the recipe only the server can calculate; what the web still
  // knows is whether a required option is missing.
  const modules = new Map(catalog.modules.map((module) => [module.id, module]));
  if (project.items.some((item) => modules.get(item.moduleId)?.recipeWithheld)) {
    return canShowProjectPricePreview(
      project, catalog.modules, catalog.optionGroups, catalog.components,
      catalog.structures, catalog.agregados, catalog.optionGroups, catalog.hardware,
    ).ok;
  }
  try {
    calcProjectBreakdownWithProfileDemand(project, catalog);
    return true;
  } catch {
    return false;
  }
}

/**
 * #989 slice 2: demand-priced estimates for the project cards. Quote-less
 * drafts have no frozen snapshot, so their card estimate was local
 * manual-lines-only while the backend quote already priced the governed
 * joinery demand — the card under-priced exactly the hardware the factory
 * now resolves. This hook fetches the EXISTING server calculation
 * (POST /projects/{id}/calculate, demand-priced since the commercial merge)
 * lazily per quote-less project, cached per server-truth fingerprint. No new
 * server surface; the selected-project detail keeps its own frozen-authority
 * flow untouched.
 */

export type ProjectsServerEstimatesStatus = 'idle' | 'loading' | 'ready' | 'partial-error' | 'error';

export interface ProjectsServerEstimates {
  /** projectId → served breakdown. Only successfully fetched projects appear. */
  readonly estimates: Readonly<Record<string, ServedBreakdown>>;
  /** projectId → price per line of the projects a store sells at its retail
   * prices (#455). Empty while such a project is being priced again: the local
   * calculation is not its price. */
  readonly retailLines: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /** projectId → why a store has no price for it (#455). */
  readonly priceMissing: Readonly<Record<string, string>>;
  readonly status: ProjectsServerEstimatesStatus;
}

const NO_ESTIMATES: Readonly<Record<string, ServedBreakdown>> = {};
const NO_LINES: ProjectsServerEstimates['retailLines'] = {};
const NONE_MISSING: ProjectsServerEstimates['priceMissing'] = {};

interface ServerEstimatesDeps {
  readonly projects: readonly Project[];
  readonly catalog: CatalogLike | undefined;
  readonly enabled: boolean;
  readonly token: string;
  readonly baseUrl: string;
  readonly fetchImpl?: typeof fetch;
}

/** Quote-less projects are the ones whose card estimate comes from the live
 * calculation; projects with a frozen snapshot already carry the demand. */
export function quoteLessProjects(
  projects: readonly Project[],
  catalog: CatalogLike | undefined,
): Project[] {
  return projects.filter(
    (project) => !project.priceSnapshot && locallyComputable(project, catalog),
  );
}

export function estimateStatus(failures: number, total: number): ProjectsServerEstimatesStatus {
  if (failures === 0) return 'ready';
  return failures === total ? 'error' : 'partial-error';
}

/** `sold` remembers which projects were last sold at the retail prices of a
 * store: while one is priced again it has no lines, instead of local ones. */
export function retailLinesOf(
  ids: readonly string[],
  estimates: Readonly<Record<string, ServedBreakdown>>,
  sold: Set<string>,
): ProjectsServerEstimates['retailLines'] {
  const byProject: Record<string, Readonly<Record<string, number>>> = {};
  for (const id of ids) {
    const served = estimates[id];
    if (served?.retailLines || served?.priceMissing) sold.add(id);
    else if (served) sold.delete(id);
    if (sold.has(id)) byProject[id] = served?.retailLines ?? {};
  }
  return byProject;
}

export async function fetchProjectBreakdown(
  baseUrl: string,
  token: string,
  projectId: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<ServedBreakdown> {
  const res = await fetchImpl(`${baseUrl}/projects/${projectId}/calculate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    signal,
  });
  if (!res.ok) {
    throw new Error(`calculate ${projectId}: HTTP ${res.status}`);
  }
  return breakdownFromApi((await res.json()) as Record<string, unknown>);
}

export function useProjectsServerEstimates(deps: ServerEstimatesDeps): ProjectsServerEstimates {
  const { projects, catalog, enabled, token, baseUrl, fetchImpl = globalThis.fetch } = deps;
  const targets = quoteLessProjects(projects, catalog);

  // One query per project: editing one obra re-prices that one, never blanks
  // the others. `updatedAt` pins the served truth; a requote does not touch it
  // and invalidates PROJECT_SERVER_ESTIMATES_QUERY_KEY instead (#1884).
  const results = useQueries({
    queries: targets.map((project) => ({
      queryKey: [
        ...PROJECT_SERVER_ESTIMATES_QUERY_KEY,
        project.id,
        token ? 'auth' : 'guest',
        project.updatedAt,
      ],
      enabled,
      staleTime: 60_000,
      retry: false,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        fetchProjectBreakdown(baseUrl, token, project.id, fetchImpl, signal),
    })),
    combine: (queries) => ({
      data: queries.map((query) => (query.isError ? undefined : query.data)),
      pending: queries.some((query) => query.isPending),
      failures: queries.filter((query) => query.isError).length,
    }),
  });

  const { data, pending, failures } = results;
  const targetIds = targets.map((project) => project.id).join('|');
  const estimates = useMemo(() => {
    const byProject: Record<string, ServedBreakdown> = {};
    targetIds.split('|').forEach((id, index) => {
      const served = data[index];
      if (served) byProject[id] = served;
    });
    return byProject;
  }, [targetIds, data]);

  const priceMissing = useMemo(
    () => Object.fromEntries(Object.entries(estimates).flatMap(([id, served]) => (served.priceMissing ? [[id, served.priceMissing]] : []))),
    [estimates],
  );

  const soldAtRetail = useRef(new Set<string>());
  const retailLines = useMemo(
    () => retailLinesOf(targetIds.split('|'), estimates, soldAtRetail.current),
    [targetIds, estimates],
  );

  if (!enabled || targets.length === 0) return { estimates: NO_ESTIMATES, retailLines: NO_LINES, priceMissing: NONE_MISSING, status: 'idle' };
  if (pending) return { estimates, retailLines, priceMissing, status: 'loading' };
  return { estimates, retailLines, priceMissing, status: estimateStatus(failures, targets.length) };
}
