import type { Catalog, Project, ProjectTemplate } from '@granete/domain';
import { createSeedWorkspace } from './seed';

/**
 * #1846 W8 — "Traer a mi cuenta" for the guest workspace is create-only.
 *
 * The guest tool always starts from the demo seed (fixed ids). The import
 * brings the guest's OWN work into the account without ever overwriting what
 * the server already has:
 *   - the two demo projects never travel;
 *   - a project, template or catalog entity whose id the server already
 *     holds is skipped (never a blind PUT over newer server data);
 *   - demo catalog entities travel only when something imported references
 *     them (by id, transitively); entities the guest created always travel.
 */

export interface GuestImportServerState {
  readonly catalog: Catalog;
  readonly projectIds: ReadonlySet<string>;
  readonly templateIds: ReadonlySet<string>;
}

export interface GuestImportPlan {
  /** Only the catalog entities to create; every array family filtered. */
  readonly catalog: Catalog;
  readonly projects: readonly Project[];
  readonly templates: readonly ProjectTemplate[];
}

const GUEST_IMPORTED_KEY = 'granete_guest_imported_v1';

type Entity = { readonly id: string };

function isEntityArray(value: unknown): value is readonly Entity[] {
  return (
    Array.isArray(value) &&
    value.every((v) => v !== null && typeof v === 'object' && typeof (v as Entity).id === 'string')
  );
}

function catalogFamilies(catalog: Catalog): Array<[string, readonly Entity[]]> {
  return Object.entries(catalog).filter((entry): entry is [string, readonly Entity[]] =>
    isEntityArray(entry[1]),
  );
}

/** Every string inside a value: the ids it may reference. */
function collectStrings(value: unknown, into: Set<string>): void {
  if (typeof value === 'string') {
    into.add(value);
  } else if (Array.isArray(value)) {
    for (const v of value) collectStrings(v, into);
  } else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      into.add(k);
      collectStrings(v, into);
    }
  }
}

function seedIds(): { projects: Set<string>; catalog: Set<string> } {
  const seed = createSeedWorkspace();
  const catalog = new Set<string>();
  for (const [, list] of catalogFamilies(seed.catalog)) {
    for (const e of list) catalog.add(e.id);
  }
  return { projects: new Set(seed.projects.map((p) => p.id)), catalog };
}

/** Guest projects that are the guest's own work (not the demo seed). */
export function guestOwnProjects(projects: readonly Project[]): readonly Project[] {
  const seed = seedIds();
  return projects.filter((p) => !seed.projects.has(p.id));
}

export function planGuestImport(
  guest: { readonly catalog: Catalog; readonly projects: readonly Project[]; readonly projectTemplates?: readonly ProjectTemplate[] },
  server: GuestImportServerState,
): GuestImportPlan {
  const seed = seedIds();
  const projects = guestOwnProjects(guest.projects).filter((p) => !server.projectIds.has(p.id));
  const templates = (guest.projectTemplates ?? []).filter((t) => !server.templateIds.has(t.id));

  const serverIds = new Set<string>();
  for (const [, list] of catalogFamilies(server.catalog)) {
    for (const e of list) serverIds.add(e.id);
  }

  // Needed set: the guest's own entities, plus whatever imported work
  // references, followed transitively through the catalog.
  const families = catalogFamilies(guest.catalog);
  const byId = new Map<string, Entity>();
  for (const [, list] of families) for (const e of list) byId.set(e.id, e);

  const needed = new Set<string>();
  const referenced = new Set<string>();
  collectStrings(projects, referenced);
  collectStrings(templates, referenced);
  for (const [, list] of families) {
    for (const e of list) {
      if (!seed.catalog.has(e.id)) {
        needed.add(e.id);
        collectStrings(e, referenced);
      }
    }
  }
  // A Set iterates the members added during the loop, so this walks the
  // transitive closure in one pass.
  for (const id of referenced) {
    if (needed.has(id)) continue;
    const entity = byId.get(id);
    if (!entity) continue;
    needed.add(id);
    collectStrings(entity, referenced);
  }

  const catalog: Record<string, unknown> = {};
  for (const [family, list] of families) {
    catalog[family] = list.filter((e) => needed.has(e.id) && !serverIds.has(e.id));
  }
  for (const required of ['materials', 'edges', 'hardware', 'optionGroups', 'modules']) {
    catalog[required] ??= [];
  }
  return { catalog: catalog as unknown as Catalog, projects, templates };
}

/** Project ids this browser already brought into an account. */
export function readImportedGuestProjectIds(
  store: Storage | null | undefined = globalThis.localStorage,
): ReadonlySet<string> {
  try {
    const raw = store?.getItem(GUEST_IMPORTED_KEY);
    const parsed = raw ? (JSON.parse(raw) as { projectIds?: unknown }) : null;
    const ids = Array.isArray(parsed?.projectIds) ? parsed.projectIds : [];
    return new Set(ids.filter((id): id is string => typeof id === 'string'));
  } catch {
    return new Set();
  }
}

export function markGuestProjectsImported(
  projectIds: readonly string[],
  store: Storage | null | undefined = globalThis.localStorage,
): void {
  const merged = new Set([...readImportedGuestProjectIds(store), ...projectIds]);
  try {
    store?.setItem(
      GUEST_IMPORTED_KEY,
      JSON.stringify({ at: new Date().toISOString(), projectIds: [...merged] }),
    );
  } catch {
    // Storage full or disabled: the worst case is the offer coming back,
    // and a second import is create-only, so it cannot overwrite anything.
  }
}

/** True when the guest has own projects this browser never imported. */
export function hasPendingGuestWork(projects: readonly Project[]): boolean {
  const imported = readImportedGuestProjectIds();
  return guestOwnProjects(projects).some((p) => !imported.has(p.id));
}
