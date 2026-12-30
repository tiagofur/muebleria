/**
 * App section + entity detail URL paths.
 * Keep section keys in sync with AppNavId in @granete/ui shell.
 */

import type { AppNavId } from '@granete/ui';
import { rolesCanAccessNav } from '@granete/domain';

/** Canonical path for each sidebar destination. URLs name the screen. */
export const NAV_PATHS: Readonly<Record<AppNavId, string>> = {
  home: '/',
  quotes: '/quotes',
  customers: '/customers',
  showcase: '/showcase',
  storeOrders: '/store-orders',
  plantBoard: '/plant-board',
  production: '/production',
  shipments: '/shipments',
  installations: '/installations',
  orders: '/orders',
  productionDashboard: '/production-dashboard',
  salesDashboard: '/sales-dashboard',
  engineeringDashboard: '/engineering-dashboard',
  engineering: '/engineering',
  warehouseDashboard: '/warehouse-dashboard',
  warehouse: '/warehouse',
  library: '/library',
  modules: '/modules',
  structures: '/structures',
  components: '/components',
  addOns: '/add-ons',
  materials: '/materials',
  edges: '/edges',
  hardware: '/hardware',
  hardwareProfiles: '/hardware-profiles',
  openingProfiles: '/opening-profiles',
  finishes: '/finishes',
  optionGroups: '/option-groups',
  settings: '/settings',
  devices: '/devices',
  security: '/security',
  users: '/users',
  platform: '/platform',
} as const;

/**
 * Deep-link guard (design.md §4.1): a route the current session can't open
 * must bounce to home instead of rendering an empty screen. Guest (local
 * mode) has a narrower nav set — no Órdenes/Fábrica workspace — so a guest
 * hitting /orders/* directly gets redirected, not a blank main.
 */
export function navBlockedForSession(
  session: 'guest' | 'auth',
  roles: readonly (string | null | undefined)[] | string | null | undefined,
  navId: AppNavId,
  isPlatformAdmin?: boolean,
  libraryType?: string | null,
): boolean {
  if (navId === 'platform') {
    return session !== 'auth' || !isPlatformAdmin;
  }
  // #1184: el hub de la biblioteca es del bibliotecario (platform admin) —
  // misma regla que /platform; el RBAC por roles no conoce este destino.
  if (navId === 'library') {
    return session !== 'auth' || !isPlatformAdmin;
  }
  // Multi-role union (ADR-0005): accept a legacy single role too.
  const roleSet =
    typeof roles === 'string' ? [roles] : session === 'auth' ? (roles ?? []) : [];
  return !rolesCanAccessNav(roleSet, navId, { libraryType });
}

/** Sections that support `/section/:id` deep links for entity rows. */
export type EntitySection = Exclude<
  AppNavId,
  | 'home'
  | 'users'
  | 'platform'
  | 'library'
  | 'settings'
  | 'showcase'
  | 'storeOrders'
  | 'plantBoard'
  | 'production'
  | 'shipments'
  | 'installations'
  | 'orders'
  | 'productionDashboard'
  | 'salesDashboard'
  | 'engineeringDashboard'
  | 'engineering'
  | 'warehouseDashboard'
  | 'warehouse'
>;

/**
 * Production order hub tabs (PROD-0.1). Kept local to routes so web shell
 * can deep-link without importing the full UI model at parse time.
 * URL slugs are English (i18n-ready); tab keys stay in sync with
 * PRODUCTION_ORDER_TABS in @granete/ui.
 */
export const PRODUCTION_PATH_TABS = [
  'resumen',
  'modulos',
  'piso',
  'despiece',
  'etiquetas',
  'herrajes',
  'vistas',
  'optimizacion',
  'documentos',
] as const;

export type ProductionPathTab = (typeof PRODUCTION_PATH_TABS)[number];

/** English URL slug for each hub tab. */
const TAB_URL_SLUGS: Readonly<Record<ProductionPathTab, string>> = {
  resumen: 'summary',
  modulos: 'modules',
  piso: 'floor',
  despiece: 'cutlist',
  etiquetas: 'labels',
  herrajes: 'hardware',
  vistas: 'views',
  optimizacion: 'optimization',
  documentos: 'documents',
};

const SLUG_TO_TAB = new Map<string, ProductionPathTab>(
  (Object.entries(TAB_URL_SLUGS) as [ProductionPathTab, string][]).map(
    ([tab, slug]) => [slug, tab],
  ),
);

/** Resolve an English URL segment to a hub tab. */
function productionTabFromSegment(segment: string): ProductionPathTab | null {
  return SLUG_TO_TAB.get(segment) ?? null;
}

const ENTITY_SECTIONS: readonly EntitySection[] = [
  'quotes',
  'customers',
  'modules',
  'structures',
  'components',
  'addOns',
  'materials',
  'edges',
  'hardware',
  'finishes',
  'optionGroups',
] as const;

export function pathForNav(id: AppNavId): string {
  return NAV_PATHS[id];
}

/** Los pedidos de las tiendas (#456); el que está abierto viaja en la dirección. */
export function storeOrdersPath(orderId: string | null): string {
  return orderId === null ? NAV_PATHS.storeOrders : `${NAV_PATHS.storeOrders}?order=${encodeURIComponent(orderId)}`;
}

export function isEntitySection(id: AppNavId): id is EntitySection {
  return (ENTITY_SECTIONS as readonly string[]).includes(id);
}

/** `/projects/:id`, `/materials/:id`, … */
export function entityPath(section: EntitySection, id: string): string {
  return `${NAV_PATHS[section]}/${encodeURIComponent(id)}`;
}

export function projectPath(projectId: string): string {
  return entityPath('quotes', projectId);
}

export function modulePath(moduleId: string): string {
  return entityPath('modules', moduleId);
}

export function structurePath(structureId: string): string {
  return entityPath('structures', structureId);
}

/**
 * Editor paths `/section/:id/edit` (Fase 3 UI). Used for entities whose editor
 * is too big for a Modal LG (ModuleEditorForm, StructureEditorForm,
 * ComponentEditorForm). The "Nuevo" flow uses sentinel id `new`
 * (e.g. `/modules/new/edit`).
 */
export function moduleEditPath(moduleId: string): string {
  return `${entityPath('modules', moduleId)}/edit`;
}

export function structureEditPath(structureId: string): string {
  return `${entityPath('structures', structureId)}/edit`;
}

export function componentEditPath(componentId: string): string {
  return `${entityPath('components', componentId)}/edit`;
}

/**
 * Sentinel id used in editor URLs for "create new" flow (no real id yet).
 * `/modules/new/edit` → ModulesScreen renders an empty draft.
 */
export const NEW_ENTITY_ID = 'new';

/** Extract detail id from a `/section/:id` OR `/section/:id/edit` path. */
function entityRouteFromPath(
  pathname: string,
  section: EntitySection,
): { id: string; edit: boolean } | null {
  const base = NAV_PATHS[section];
  const normalized = normalizePathname(pathname);
  if (normalized === base) return null;
  if (!normalized.startsWith(`${base}/`)) return null;
  const rest = normalized.slice(base.length + 1);
  if (!rest) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rest);
  } catch {
    decoded = rest;
  }
  // Strip optional /edit suffix.
  const editMatch = decoded.match(/^(.*)\/edit$/);
  if (editMatch) {
    const id = editMatch[1];
    if (!id || id.includes('/')) return null;
    return { id, edit: true };
  }
  if (decoded.includes('/')) return null;
  return { id: decoded, edit: false };
}

/** True if the path is `/section/:id/edit` for the given section. */
export function isEntityEditPath(
  pathname: string,
  section: EntitySection,
): boolean {
  const route = entityRouteFromPath(pathname, section);
  return route !== null && route.edit;
}

/** Detail id when path is `/section/:id/edit` for an entity section. */
export function entityEditIdFromPath(
  pathname: string,
  section: EntitySection,
): string | null {
  const route = entityRouteFromPath(pathname, section);
  if (!route || !route.edit) return null;
  return route.id;
}

export function moduleEditIdFromPath(pathname: string): string | null {
  return entityEditIdFromPath(pathname, 'modules');
}

export function structureEditIdFromPath(pathname: string): string | null {
  return entityEditIdFromPath(pathname, 'structures');
}

export function componentEditIdFromPath(pathname: string): string | null {
  return entityEditIdFromPath(pathname, 'components');
}

/** True if path matches `/section/new/edit` (create-new editor route). */
export function isNewEntityEditPath(
  pathname: string,
  section: EntitySection,
): boolean {
  return entityEditIdFromPath(pathname, section) === NEW_ENTITY_ID;
}

function normalizePathname(pathname: string): string {
  const raw = pathname.split('?')[0]?.split('#')[0] ?? '/';
  return raw.replace(/\/+$/, '') === '' ? '/' : raw.replace(/\/+$/, '');
}

/** Detail id when path is `/section/:id` (view) for a known entity section. */
export function entityIdFromPath(
  pathname: string,
  section: EntitySection,
): string | null {
  const route = entityRouteFromPath(pathname, section);
  if (!route || route.edit) return null;
  return route.id;
}

export function projectIdFromPath(pathname: string): string | null {
  return entityIdFromPath(pathname, 'quotes');
}

export function moduleIdFromPath(pathname: string): string | null {
  return entityIdFromPath(pathname, 'modules');
}

export function structureIdFromPath(pathname: string): string | null {
  return entityIdFromPath(pathname, 'structures');
}

/**
 * Resolve sidebar id from a location pathname.
 * Nested routes (`/projects/:id`, `/materials/:id`, …) map to their section.
 */
export function navFromPath(pathname: string): AppNavId | null {
  const normalized = normalizePathname(pathname);

  if (normalized === '/' || normalized === '/home') {
    return 'home';
  }

  const entries = (Object.entries(NAV_PATHS) as [AppNavId, string][])
    .filter(([, path]) => path !== '/')
    .sort((a, b) => b[1].length - a[1].length);

  for (const [id, path] of entries) {
    if (normalized === path || normalized.startsWith(`${path}/`)) {
      return id;
    }
  }
  return null;
}

/**
 * Engineering project deep link: `/engineering/:projectId`. The exact
 * ProductionRelease context travels as a `release` query param (#738) so a
 * historical view stays pinned to the liberation the user opened — a newer
 * release never retargets it silently and a reload keeps the selection.
 * The active tab travels as `tab` (#1183) so a reload keeps the workspace tab.
 */
export interface EngineeringProjectRouteContext {
  readonly releaseId: string | null;
  readonly tab?: string | null;
}

export function engineeringProjectPath(
  projectId: string,
  context?: EngineeringProjectRouteContext | null,
): string {
  const base = `${NAV_PATHS.engineering}/${encodeURIComponent(projectId)}`;
  const params = new URLSearchParams();
  if (context?.releaseId) params.set('release', context.releaseId);
  if (context?.tab) params.set('tab', context.tab);
  const query = params.toString();
  return query ? `${base}?${query}` : base;
}

export function engineeringProjectFromPath(
  pathname: string,
  search = '',
): { projectId: string; releaseId: string | null; tab: string | null } | null {
  const base = NAV_PATHS.engineering;
  const normalized = normalizePathname(pathname);
  if (normalized === base) return null;
  if (!normalized.startsWith(`${base}/`)) return null;
  const rest = normalized.slice(base.length + 1);
  if (!rest) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rest);
  } catch {
    decoded = rest;
  }
  if (decoded.includes('/')) return null;
  const params = new URLSearchParams(search);
  const release = params.get('release');
  const tab = params.get('tab');
  return {
    projectId: decoded,
    releaseId: release && release.length > 0 ? release : null,
    tab: tab && tab.length > 0 ? tab : null,
  };
}

/**
 * Production order deep link: `/orders/:projectId` or
 * `/orders/:projectId/:tab` with English tab slugs (PROD-0.1).
 * (`/production` is the factory floor screen — nav id `fabric`.)
 */
export function productionOrderPath(
  projectId: string,
  tab?: ProductionPathTab | null,
): string {
  const base = `${NAV_PATHS.orders}/${encodeURIComponent(projectId)}`;
  if (!tab || tab === 'resumen') return base;
  return `${base}/${TAB_URL_SLUGS[tab]}`;
}

export function productionOrderFromPath(pathname: string): {
  readonly projectId: string;
  readonly tab: ProductionPathTab;
} | null {
  const base = NAV_PATHS.orders;
  const normalized = normalizePathname(pathname);
  if (normalized === base) return null;
  if (!normalized.startsWith(`${base}/`)) return null;
  const rest = normalized.slice(base.length + 1);
  if (!rest) return null;
  const parts = rest.split('/').filter(Boolean);
  if (parts.length === 0 || parts.length > 2) return null;
  let projectId: string;
  try {
    projectId = decodeURIComponent(parts[0]!);
  } catch {
    projectId = parts[0]!;
  }
  if (!projectId || projectId.includes('/')) return null;
  const tabRaw = parts[1];
  const tab: ProductionPathTab | null = tabRaw
    ? productionTabFromSegment(tabRaw)
    : 'resumen';
  // Unknown second segment → treat as invalid (not an order route).
  if (tab === null) return null;
  return { projectId, tab };
}

/**
 * Project Furniture matrix deep link (WEB-DT-1 / #500): `/quotes/:id/muebles`.
 * The exact commercial/design context travels as query params (`qrev`,
 * `design`, `rev=work|<revisionId>`) so a historical view stays pinned to the
 * revisions the user selected — a newer revision never retargets it silently.
 */
export interface ProjectFurnitureRouteContext {
  readonly quoteRevisionId: string | null;
  readonly designId: string | null;
  readonly designContextKind: 'none' | 'working' | 'revision';
  readonly designRevisionId: string | null;
  /**
   * #1203 P1: la URL pina un estado explícito (algún param presente). Un
   * deep link `rev=none` es una ELECCIÓN de «Sin diseño» y nunca se
   * re-targeta; sin params el default automático puede poblar el contexto.
   */
  readonly pinned?: boolean;
}

export function projectFurniturePath(
  projectId: string,
  context?: ProjectFurnitureRouteContext | null,
): string {
  const base = `${entityPath('quotes', projectId)}/muebles`;
  if (!context) return base;
  const params = new URLSearchParams();
  if (context.quoteRevisionId) params.set('qrev', context.quoteRevisionId);
  if (context.designId) params.set('design', context.designId);
  if (context.designContextKind === 'working') params.set('rev', 'work');
  if (context.designContextKind === 'revision' && context.designRevisionId) {
    params.set('rev', context.designRevisionId);
  }
  if (context.designContextKind === 'none' && context.pinned) params.set('rev', 'none');
  const query = params.toString();
  return query ? `${base}?${query}` : base;
}

export function projectFurnitureFromPath(
  pathname: string,
  search = '',
): { projectId: string; context: ProjectFurnitureRouteContext } | null {
  const base = NAV_PATHS.quotes;
  const normalized = normalizePathname(pathname);
  if (!normalized.startsWith(`${base}/`)) return null;
  const rest = normalized.slice(base.length + 1);
  const parts = rest.split('/').filter(Boolean);
  if (parts.length !== 2 || parts[1] !== 'muebles') return null;
  let projectId: string;
  try {
    projectId = decodeURIComponent(parts[0] as string);
  } catch {
    projectId = parts[0] as string;
  }
  if (!projectId) return null;

  const params = new URLSearchParams(search);
  const qrev = params.get('qrev');
  const design = params.get('design');
  const rev = params.get('rev');
  const context: ProjectFurnitureRouteContext = {
    quoteRevisionId: qrev && qrev.length > 0 ? qrev : null,
    designId: design && design.length > 0 ? design : null,
    designContextKind:
      rev === 'work'
        ? 'working'
        : rev === 'none'
          ? 'none'
          : rev && rev.length > 0
            ? 'revision'
            : 'none',
    designRevisionId:
      rev && rev !== 'work' && rev !== 'none' && rev.length > 0 ? rev : null,
    pinned: params.toString().length > 0,
  };
  return { projectId, context };
}

/**
 * Project Designs and immutable revisions deep link (WEB-DT-2 / #501): `/quotes/:id/disenos`.
 * The exact design and revision context travels as query params (`design`, `rev`)
 * so historical views stay pinned without silent mutation on subsequent publications.
 */
export interface ProjectDesignsRouteContext {
  readonly designId: string | null;
  readonly revisionId: string | null;
}

export function projectDesignsPath(
  projectId: string,
  context?: ProjectDesignsRouteContext | null,
): string {
  const base = `${entityPath('quotes', projectId)}/disenos`;
  if (!context) return base;
  const params = new URLSearchParams();
  if (context.designId) params.set('design', context.designId);
  if (context.revisionId) params.set('rev', context.revisionId);
  const query = params.toString();
  return query ? `${base}?${query}` : base;
}

export function projectDesignsFromPath(
  pathname: string,
  search = '',
): { projectId: string; context: ProjectDesignsRouteContext } | null {
  const base = NAV_PATHS.quotes;
  const normalized = normalizePathname(pathname);
  if (!normalized.startsWith(`${base}/`)) return null;
  const rest = normalized.slice(base.length + 1);
  const parts = rest.split('/').filter(Boolean);
  if (parts.length !== 2 || parts[1] !== 'disenos') return null;
  let projectId: string;
  try {
    projectId = decodeURIComponent(parts[0] as string);
  } catch {
    projectId = parts[0] as string;
  }
  if (!projectId) return null;

  const params = new URLSearchParams(search);
  const design = params.get('design');
  const rev = params.get('rev');
  const context: ProjectDesignsRouteContext = {
    designId: design && design.length > 0 ? design : null,
    revisionId: rev && rev.length > 0 ? rev : null,
  };
  return { projectId, context };
}

/**
 * Reconciliation, approval and exact ProductionRelease workspace deep link
 * (WEB-DT-3 / #502): `/quotes/:id/reconciliacion`. Every comparison and
 * command is pinned to the exact commercial/design revisions via query
 * params (`qrev`, `design`, `rev`) — reconciliation, approval and release
 * never operate on an implicit latest, and a later revision never retargets
 * a pinned view or an existing release.
 */
export interface ProjectReconciliationRouteContext {
  readonly quoteRevisionId: string | null;
  readonly designId: string | null;
  readonly designRevisionId: string | null;
}

export function projectReconciliationPath(
  projectId: string,
  context?: ProjectReconciliationRouteContext | null,
): string {
  const base = `${entityPath('quotes', projectId)}/reconciliacion`;
  if (!context) return base;
  const params = new URLSearchParams();
  if (context.quoteRevisionId) params.set('qrev', context.quoteRevisionId);
  if (context.designId) params.set('design', context.designId);
  if (context.designRevisionId) params.set('rev', context.designRevisionId);
  const query = params.toString();
  return query ? `${base}?${query}` : base;
}

export function projectReconciliationFromPath(
  pathname: string,
  search = '',
): { projectId: string; context: ProjectReconciliationRouteContext } | null {
  const base = NAV_PATHS.quotes;
  const normalized = normalizePathname(pathname);
  if (!normalized.startsWith(`${base}/`)) return null;
  const rest = normalized.slice(base.length + 1);
  const parts = rest.split('/').filter(Boolean);
  if (parts.length !== 2 || parts[1] !== 'reconciliacion') return null;
  let projectId: string;
  try {
    projectId = decodeURIComponent(parts[0] as string);
  } catch {
    projectId = parts[0] as string;
  }
  if (!projectId) return null;

  const params = new URLSearchParams(search);
  const qrev = params.get('qrev');
  const design = params.get('design');
  const rev = params.get('rev');
  const context: ProjectReconciliationRouteContext = {
    quoteRevisionId: qrev && qrev.length > 0 ? qrev : null,
    designId: design && design.length > 0 ? design : null,
    designRevisionId: rev && rev.length > 0 ? rev : null,
  };
  return { projectId, context };
}

/**
 * Embarques detail deep link: `/shipings/:projectId`.
 */
export function shipmentDetailPath(projectId: string): string {
  return `${NAV_PATHS.shipments}/${encodeURIComponent(projectId)}`;
}

export function shipmentDetailFromPath(pathname: string): string | null {
  const base = NAV_PATHS.shipments;
  const normalized = normalizePathname(pathname);
  if (normalized === base) return null;
  if (!normalized.startsWith(`${base}/`)) return null;
  const rest = normalized.slice(base.length + 1);
  if (!rest) return null;
  let projectId: string;
  try {
    projectId = decodeURIComponent(rest);
  } catch {
    projectId = rest;
  }
  if (!projectId || projectId.includes('/')) return null;
  return projectId;
}

/**
 * Instalaciones detail deep link: `/installations/:projectId`.
 */
/** La instalación que encargó otro taller (#457); la abierta viaja en la dirección. */
export function assignedInstallationPath(orderId: string): string {
  return `${NAV_PATHS.installations}?order=${encodeURIComponent(orderId)}`;
}

export function installationDetailPath(projectId: string): string {
  return `${NAV_PATHS.installations}/${encodeURIComponent(projectId)}`;
}

export function installationDetailFromPath(pathname: string): string | null {
  const base = NAV_PATHS.installations;
  const normalized = normalizePathname(pathname);
  if (normalized === base) return null;
  if (!normalized.startsWith(`${base}/`)) return null;
  const rest = normalized.slice(base.length + 1);
  if (!rest) return null;
  let projectId: string;
  try {
    projectId = decodeURIComponent(rest);
  } catch {
    projectId = rest;
  }
  if (!projectId || projectId.includes('/')) return null;
  return projectId;
}
