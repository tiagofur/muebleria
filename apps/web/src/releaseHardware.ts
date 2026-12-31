import { useQuery, type QueryKey } from '@tanstack/react-query';
import { GraneteNetworkError, type GraneteApiClient } from '@granete/storage';
import {
  generateHardwareList,
  labelAuthorityOf,
  releaseHardwareList,
  type Catalog,
  type HardwarePurchaseRow,
  type Project,
  type ReleaseHardwareView,
} from '@granete/domain';

/**
 * #1990 — which hardware an obra mounts. A released obra reads what its
 * release froze; only the obras from before the releases resolve it from
 * their live data. Never one as the replacement of the other.
 */

export type ReleaseHardwareLoader = (
  releaseId: string,
  signal?: AbortSignal,
) => Promise<ReleaseHardwareView>;

export type ProjectHardware =
  | { readonly kind: 'live' }
  | { readonly kind: 'release'; readonly release: ReleaseHardwareView }
  | { readonly kind: 'unavailable'; readonly reason: string };

const NOT_RELEASED = 'La lista de herrajes queda fija al liberar la obra. Liberala a fabricación para verla.';
const OTHER_WORKSHOP =
  'Los herrajes de esta obra los ve el taller que la fabrica, con un rol de producción o ingeniería.';

export function createReleaseHardwareLoader(args: {
  readonly client: Pick<GraneteApiClient, 'getProjectProductionReleaseHardware'>;
  readonly token: string;
  readonly projectId: string;
}): ReleaseHardwareLoader {
  return async (releaseId, signal) => {
    const raw = await args.client
      .getProjectProductionReleaseHardware(args.token, args.projectId, releaseId, signal)
      .catch((err: unknown) => {
        throw err instanceof GraneteNetworkError
          ? new Error('No hay conexión con el servidor. Revisá la red y volvé a intentar.')
          : err;
      });
    if (raw.release_id !== releaseId) {
      throw new Error('Los herrajes recibidos no corresponden a la liberación solicitada');
    }
    const lines = (list: typeof raw.purchase) =>
      list.map((line) => ({ hardwareId: line.hardware_id, quantity: line.quantity }));
    return {
      releaseId: raw.release_id,
      releaseNumber: raw.release_number,
      units: raw.units.map((unit) => ({
        furnitureInstanceId: unit.furniture_instance_id,
        projectItemId: unit.project_item_id ?? null,
        lines: lines(unit.lines),
      })),
      purchase: lines(raw.purchase),
    };
  };
}

const reasonOf = (err: unknown): string =>
  err instanceof Error && err.message ? err.message : 'No se pudieron leer los herrajes de la liberación.';

/** The release whose hardware the obra shows, or what it shows instead. */
function hardwareAuthority(
  project: Project,
  releaseId: string | null | undefined,
  load: ReleaseHardwareLoader | undefined,
): ProjectHardware | { readonly kind: 'read'; readonly releaseId: string; readonly load: ReleaseHardwareLoader } {
  const authority = labelAuthorityOf(project);
  const exactId = releaseId ?? (authority.kind === 'release' ? authority.releaseId : null);
  if (exactId) {
    return load ? { kind: 'read', releaseId: exactId, load } : { kind: 'unavailable', reason: OTHER_WORKSHOP };
  }
  if (authority.kind === 'live') return { kind: 'live' };
  return { kind: 'unavailable', reason: authority.kind === 'external' ? OTHER_WORKSHOP : NOT_RELEASED };
}

/** Hardware an export of the obra prints. */
export async function loadProjectHardware(
  project: Project,
  load: ReleaseHardwareLoader | undefined,
): Promise<ProjectHardware> {
  const authority = hardwareAuthority(project, null, load);
  if (authority.kind !== 'read') return authority;
  try {
    return { kind: 'release', release: await authority.load(authority.releaseId) };
  } catch (err) {
    return { kind: 'unavailable', reason: reasonOf(err) };
  }
}

/** Hardware of the open obra; `null` while its release is being read. */
export function useProjectHardware(args: {
  readonly project: Project | undefined;
  /** Release pinned by the screen; otherwise the one that governs the obra. */
  readonly releaseId?: string | null;
  readonly load: ReleaseHardwareLoader | undefined;
  readonly scope: readonly unknown[];
}): ProjectHardware | null {
  const authority = args.project ? hardwareAuthority(args.project, args.releaseId, args.load) : null;
  const read = authority?.kind === 'read' ? authority : null;
  const queryKey: QueryKey = [
    ...args.scope, 'projects', args.project?.id ?? 'none', 'production-releases', read?.releaseId ?? 'none', 'hardware',
  ];
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => read!.load(read!.releaseId, signal),
    enabled: read !== null,
    retry: false,
  });
  if (authority === null) return null;
  if (authority.kind !== 'read') return authority;
  if (query.data) return { kind: 'release', release: query.data };
  return query.isError ? { kind: 'unavailable', reason: reasonOf(query.error) } : null;
}

/** Rows of the hardware list, narrowed to the lines of `project`. */
export function projectHardwareRows(
  project: Project,
  catalog: Catalog,
  hardware: ProjectHardware,
  scoped = false,
): HardwarePurchaseRow[] {
  if (hardware.kind === 'unavailable') throw new Error(hardware.reason);
  return hardware.kind === 'live'
    ? generateHardwareList(project, catalog)
    : releaseHardwareList(hardware.release, catalog, scoped ? new Set(project.items.map((item) => item.id)) : null);
}

/** What a hardware tab shows; without rows nor error it is still loading. */
export function hardwareTabOf(
  project: Project | undefined,
  catalog: Catalog | null,
  hardware: ProjectHardware | null,
  scoped = false,
): { readonly rows: readonly HardwarePurchaseRow[] | null; readonly error: string | null } {
  if (!project) return { rows: null, error: 'Proyecto no encontrado' };
  if (!catalog || !hardware) return { rows: null, error: null };
  try {
    return { rows: projectHardwareRows(project, catalog, hardware, scoped), error: null };
  } catch (err) {
    return { rows: null, error: err instanceof Error ? err.message : 'Error al resolver herrajes' };
  }
}
