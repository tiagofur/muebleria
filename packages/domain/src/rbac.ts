/**
 * Product RBAC matrix (F035 / #67).
 * Portfolio ownership (F034) layers on top for vendedor.
 */

import type { ItemFloorStatus, UserRole } from './types';
import { releaseAuthorityOf, type ReleaseAuthorityInput } from './releaseAuthority';
import {
  PRODUCTION_SECTORS,
  sectorForFloorStatus,
  type ProductionSector,
} from './productionSectors';

export type { UserRole };
export type ProductRole = UserRole;

export const USER_ROLES: readonly UserRole[] = [
  'admin',
  'user',
  'vendedor',
  'gerente_ventas',
  'gerente_produccion',
  'ingeniero',
  'produccion',
  'almacen',
] as const;

export const PRODUCT_ROLES: readonly ProductRole[] = USER_ROLES;

export type TeamCapability =
  | 'team:view'
  | 'team:invite:sales'
  | 'team:invite:production'
  | 'team:manage:sales'
  | 'team:manage:production'
  | 'team:manage:all'
  | 'team:assign:admin'
  | 'team:transfer_admin'
  | 'team:manage:sectors'
  | 'team:revoke_sessions';

const TEAM_CAPABILITY_ORDER: readonly TeamCapability[] = [
  'team:view',
  'team:invite:sales',
  'team:invite:production',
  'team:manage:sales',
  'team:manage:production',
  'team:manage:all',
  'team:assign:admin',
  'team:transfer_admin',
  'team:manage:sectors',
  'team:revoke_sessions',
];

const TEAM_CAPABILITIES: Readonly<Record<string, Partial<Record<ProductRole, readonly TeamCapability[]>>>> = {
  factory: {
    admin: TEAM_CAPABILITY_ORDER,
    gerente_ventas: ['team:view', 'team:invite:sales', 'team:manage:sales'],
    gerente_produccion: ['team:view', 'team:invite:production', 'team:manage:production', 'team:manage:sectors'],
  },
  store: {
    admin: ['team:view', 'team:invite:sales', 'team:manage:sales', 'team:manage:all', 'team:assign:admin', 'team:transfer_admin', 'team:revoke_sessions'],
    gerente_ventas: ['team:view', 'team:invite:sales', 'team:manage:sales'],
  },
  dealer: {
    admin: ['team:view', 'team:invite:sales', 'team:manage:sales', 'team:manage:all', 'team:assign:admin', 'team:transfer_admin', 'team:revoke_sessions'],
    gerente_ventas: ['team:view', 'team:invite:sales', 'team:manage:sales'],
  },
};

export function teamCapabilitiesForRoles(
  roles: readonly (string | null | undefined)[],
  organizationType: string | null | undefined,
): readonly TeamCapability[] {
  const policy = TEAM_CAPABILITIES[organizationType ?? ''];
  if (!policy) return [];
  const granted = new Set<TeamCapability>();
  for (const role of roles) {
    if (!isValidUserRole(role)) continue;
    for (const capability of policy[role] ?? []) granted.add(capability);
  }
  return TEAM_CAPABILITY_ORDER.filter((capability) => granted.has(capability));
}

export function hasTeamCapability(
  roles: readonly (string | null | undefined)[],
  organizationType: string | null | undefined,
  capability: TeamCapability,
): boolean {
  return teamCapabilitiesForRoles(roles, organizationType).includes(capability);
}

/** Assignable job titles from admin panel (includes sin puesto). */
export const ASSIGNABLE_ROLES: readonly ProductRole[] = PRODUCT_ROLES;

export function isValidUserRole(role: string | null | undefined): role is ProductRole {
  return (
    role === 'admin' ||
    role === 'user' ||
    role === 'vendedor' ||
    role === 'gerente_ventas' ||
    role === 'gerente_produccion' ||
    role === 'ingeniero' ||
    role === 'produccion' ||
    role === 'almacen'
  );
}

export function roleCanManageUsers(role: string | null | undefined): boolean {
  return role === 'admin';
}

export function roleCanManageProductionStaff(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'gerente_produccion';
}

export function roleCanManageSalesStaff(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'gerente_ventas';
}

export function roleCanMutateCatalog(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'ingeniero';
}

export function roleCanMutateModules(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'ingeniero';
}

export function roleCanAccessCustomers(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'gerente_ventas' || role === 'vendedor';
}

export function roleCanMutateCustomers(role: string | null | undefined): boolean {
  return roleCanAccessCustomers(role);
}

export function roleCanAccessProjects(role: string | null | undefined): boolean {
  return (
    role === 'admin' ||
    role === 'gerente_ventas' ||
    role === 'gerente_produccion' ||
    role === 'vendedor' ||
    role === 'ingeniero' ||
    role === 'produccion'
  );
}

export function roleCanMutateProjects(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'gerente_ventas' || role === 'vendedor';
}

/**
 * Explicit DesignRevision approval for production (#395 / digital-thread
 * §22 `design:approve`). Publishing (roleCanMutateProjects) and approving are
 * different capabilities: vendedor sells and publishes design history, but
 * authorizing production is a commercial/technical sign-off — least
 * privilege, never "editor ⇒ approver". Parity with Go
 * RoleCanApproveDesignRevisions.
 */
export function roleCanApproveDesignRevisions(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'gerente_ventas' || role === 'ingeniero';
}

/**
 * Create ProductionReleases (#395 / digital-thread §22 `production:release`).
 * Mirrors the legacy production_released event policy: releasing to the floor
 * is a plant call, separate from design approval. Parity with Go
 * RoleCanReleaseProduction.
 */
export function roleCanReleaseProduction(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'gerente_produccion' || role === 'ingeniero';
}

/**
 * Final cancellation of a release's work (#741). Suspending and resuming stay
 * with roleCanReleaseProduction; cancelling cannot be undone, so it is
 * narrower. Parity with Go RoleCanCancelReleaseWork.
 */
export function roleCanCancelReleaseWork(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'gerente_produccion';
}

/**
 * Explicit commercial acceptance of an exact QuoteRevision (#571 /
 * digital-thread §16 `quote:accept`). Publishing (roleCanMutateProjects) and
 * accepting are different capabilities, mirroring roleCanApproveDesignRevisions:
 * vendedor sells and publishes quote history, but accepting the commercial
 * baseline production will be released against is a commercial sign-off —
 * least privilege, never "editor ⇒ acceptor". Parity with Go
 * RoleCanAcceptQuoteRevisions.
 */
export function roleCanAcceptQuoteRevisions(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'gerente_ventas';
}

/** Read the prices of the store (#455). Parity with Go RoleCanSeeStorePrices. */
export function roleCanSeeStorePrices(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'gerente_ventas' || role === 'vendedor';
}

/** Approve or reject a discount over somebody's limit (#455). Parity with Go RoleCanDecideQuoteDiscounts. */
export function roleCanDecideQuoteDiscounts(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'gerente_ventas';
}

/** Read what stores order from the factory (#456). Parity with Go ManufacturingOrderSide.CanRead; the server says who decides. */
export function roleCanReadStoreOrders(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'gerente_ventas' || role === 'gerente_produccion' || role === 'ingeniero';
}

/** Choose who installs what the workshop sold (#457). Parity with Go RoleCanAssignInstallation. */
export function roleCanAssignInstallation(role: string | null | undefined): boolean {
  return roleCanMutateProjects(role) || role === 'gerente_produccion';
}

export function roleCanDeleteProject(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'gerente_ventas';
}

/**
 * Reopen **quoted** → draft (client wants changes before accept).
 * Vendedor (own portfolio) + gerente + admin. Not after accepted/produced
 * (that gate is status-based: `projectAllowsReopenToDraft`).
 * #257 refinement — previously gerente-only for all closed statuses.
 */
export function roleCanReopenProject(role: string | null | undefined): boolean {
  return (
    role === 'admin' ||
    role === 'gerente_ventas' ||
    role === 'vendedor'
  );
}

/**
 * Mark accepted → produced (click-only, no export gate).
 * Admin, gerentes, ingeniero y produccion (F036). Almacén NO: closing a
 * factory order is a plant-supervisor call, not a warehouse one (F094).
 */
export function roleCanMarkProduced(role: string | null | undefined): boolean {
  return (
    role === 'admin' ||
    role === 'gerente_ventas' ||
    role === 'gerente_produccion' ||
    role === 'ingeniero' ||
    role === 'produccion'
  );
}

/**
 * Factory exports / OP hub (F041 + F094). Almacén stays OUT of the hub:
 * their surface is the station queue (staging + assigned sectors), not
 * Optimizer/pack/documentos de fábrica.
 */
export function roleCanExportProduction(role: string | null | undefined): boolean {
  return (
    role === 'admin' ||
    role === 'ingeniero' ||
    role === 'produccion' ||
    role === 'gerente_produccion' ||
    role === 'gerente_ventas'
  );
}

/**
 * Production Excel (Optimizer / herrajes) only for plant-ready statuses (F041).
 * Draft/quoted are commercial only — not production cut lists.
 */
export function projectAllowsProductionExport(
  status: string | null | undefined,
): boolean {
  return status === 'accepted' || status === 'produced';
}

/** Combined gate: role may export production AND project status allows it. */
export function canExportProductionForProject(
  role: string | null | undefined,
  status: string | null | undefined,
): boolean {
  return roleCanExportProduction(role) && projectAllowsProductionExport(status);
}

/**
 * #1819 — the production export gate for a project record: the exporting
 * role AND either the legacy accepted/produced status OR a canonical
 * production release. A Digital Thread obra (quote accepted → revision
 * approved → released) never advances the legacy `status`, so the status
 * alone kept it in `draft` and blocked every export of a released obra. The
 * canonical release is the manufacturing authority (the same one
 * `projectAllowsProductionAccess` honours); commercial acceptance is a
 * precondition of creating it.
 */
export function canExportProductionForProjectRecord(
  role: string | null | undefined,
  project: ReleaseAuthorityInput & { readonly status?: string | null },
): boolean {
  if (!roleCanExportProduction(role)) return false;
  return projectAllowsProductionExport(project.status) || releaseAuthorityOf(project)?.source === 'canonical';
}

export function roleCanAccessSettings(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'gerente_ventas' || role === 'ingeniero';
}

/**
 * Home portfolio dashboard: totals + breakdown by owner (F037).
 * Admin and gerente see all owners; others do not get the multi-owner table.
 */
export function roleCanViewPortfolioDashboard(
  role: string | null | undefined,
): boolean {
  return role === 'admin' || role === 'gerente_ventas' || role === 'gerente_produccion';
}

/**
 * Production Manager Dashboard: full visibility across all areas, operators,
 * machines, queues, and metrics. Distinct from the basic plant board (F093)
 * which is read-only for all roles.
 * 
 * The gerente_produccion can:
 * - See all queues and who is working on what
 * - Move items between queues
 * - Reassign items to different operators
 * - Change priorities
 * - View metrics and time tracking
 */
export function roleCanAccessProductionDashboard(
  role: string | null | undefined,
): boolean {
  return role === 'admin' || role === 'gerente_produccion' || role === 'produccion';
}

/**
 * Engineering workspace: documentation, optimization, and production prep.
 * Engineers and admins can access it; guest/local cannot.
 */
export function roleCanAccessEngineeringNav(
  role: string | null | undefined,
): boolean {
  return role === 'admin' || role === 'ingeniero';
}

/**
 * Engineering Dashboard: analytics, queue wait times, cycle times, workload.
 * Accessible by admin, ingeniero, and gerente_produccion.
 */
export function roleCanAccessEngineeringDashboard(
  role: string | null | undefined,
): boolean {
  return (
    role === 'admin' ||
    role === 'ingeniero' ||
    role === 'gerente_produccion'
  );
}

/**
 * Sales dashboard: pipeline, summary cards, project list, alerts.
 * Vendedor sees own portfolio; gerente_ventas and admin see all.
 */
export function roleCanAccessSalesDashboard(
  role: string | null | undefined,
): boolean {
  return role === 'admin' || role === 'gerente_ventas' || role === 'vendedor';
}

/**
 * Role whose *project list* is plant-filtered (accepted/produced only).
 * Historically F038: only `produccion` works the floor queue as portfolio.
 * Do not expand this without revisiting `projectsForRole` filtering.
 */
export function roleUsesProductionQueue(
  role: string | null | undefined,
): boolean {
  return role === 'produccion' || role === 'gerente_produccion';
}

/**
 * Sidebar «Producción» + OP hub (PROD-0.1).
 * Export roles (F041) can open the factory workspace; guest/local stays off.
 * Distinct from `roleUsesProductionQueue` so ingeniero keeps full quote list.
 */
export function roleCanAccessProductionNav(
  role: string | null | undefined,
): boolean {
  return roleCanExportProduction(role);
}

/**
 * Compras / Almacén workspace (Fase 3): picking lists per active project.
 * - admin: full access (can mark despachado).
 * - gerente_produccion: read-only (no dispatch button).
 * - almacen: own assigned material sectors (herrajes/tableros/cintillas).
 * Everyone else stays out — engineering/sales work upstream of picking.
 */
export function roleCanAccessPurchasingNav(
  role: string | null | undefined,
): boolean {
  return (
    role === 'admin' ||
    role === 'gerente_produccion' ||
    role === 'almacen'
  );
}

/**
 * Warehouse Dashboard: analytics, material demand, stock health, PO summary.
 * Accessible by admin, almacen, and gerente_produccion.
 */
export function roleCanAccessWarehouseDashboard(
  role: string | null | undefined,
): boolean {
  return (
    role === 'admin' ||
    role === 'almacen' ||
    role === 'gerente_produccion'
  );
}

/**
 * Production/warehouse workers can claim/finish jobs in their assigned sectors.
 * Distinct from gerente_produccion which sees everything.
 */
export function roleCanClaimProductionJob(
  role: string | null | undefined,
): boolean {
  return role === 'admin' || role === 'produccion';
}

/**
 * May write a project × material picking state (Fase 3 persistence).
 * Gerente_produccion reads the workspace but does not dispatch — the screen
 * shows it read-only; admin and almacen mark despachado.
 */
export function roleCanMarkPicking(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'almacen';
}

/**
 * May write stock (movements, mínimos) in Compras/Almacén (Fase 3b).
 * Gerente_produccion reads the stock dashboard; admin and almacen manage it.
 */
export function roleCanManageStock(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'almacen';
}

/**
 * May write suppliers + purchase orders (Fase 3c): the same roles that
 * manage stock. Gerente_produccion reads the directory and the orders.
 */
export function roleCanManagePurchasing(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'almacen';
}

/** Check if role is scoped by user_sectors (produccion or almacen). */
export function roleIsScopedBySector(role: string | null | undefined): boolean {
  return role === 'produccion' || role === 'almacen';
}

/**
 * May open Fábrica (roadmap-screens Fase 4.4 — cross-dashboard view).
 *
 * - Sector-scoped operators (produccion/almacen): their assigned tabs.
 * - admin / gerente_produccion: all tabs + the [Cola]/[Métricas] toggle
 *   (03-fabrica.md §1 — supervisors work the full floor).
 */
export function roleCanAccessFabricNav(role: string | null | undefined): boolean {
  return (
    roleIsScopedBySector(role) ||
    role === 'admin' ||
    role === 'gerente_produccion'
  );
}

/**
 * May open the logistics screens: Embarques (despacho/carga) and
 * Instalaciones (instalación en obra).
 *
 * Those stations belong to the production floor and its supervisors;
 */
export function roleCanAccessShippingNav(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'gerente_produccion' || role === 'produccion';
}

/**
 * Embarques — staging + loading of finished goods (moved to Almacén scope
 * 2026-08-18). Warehouse handles dispatch logistics.
 */
export function roleCanAccessEmbarquesNav(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'gerente_produccion' || role === 'almacen';
}

/**
 * Sectors a role may be assigned to (F094 — role↔sector binding).
 *
 * - `produccion`: all pipeline stations + warehouse + cnc (full floor).
 * - `almacen`: material sectors — herrajes, tableros, cintillas (each a
 *   first-class sector, no sub-sector nesting).
 * - Supervisors / others: not scoped by sector (return empty — they see
 *   everything via role, not sector membership).
 */
export function sectorsAllowedForRole(
  role: string | null | undefined,
): readonly ProductionSector[] {
  if (role === 'produccion') {
    return PRODUCTION_SECTORS; // all sectors
  }
  if (role === 'almacen') {
    return ['herrajes', 'tableros', 'cintillas'];
  }
  return [];
}

/**
 * May `role` advance an item INTO `target`, given the user's assigned
 * sectors (F094 — station separation)?
 *
 * - Supervisors (admin / gerente_ventas / gerente_produccion / ingeniero):
 *   full pipeline.
 * - `produccion`: only sectors assigned via user_sectors. NO assignments =
 *   no access (fail-closed) (existing operators keep working every station).
 * - `almacen`: ONLY explicitly assigned sectors — never unrestricted
 *   (warehouse staging produces no floor status of its own).
 * - Everyone else (vendedor / user / guest): no floor advancement.
 */
export function roleCanAdvanceStation(
  role: string | null | undefined,
  target: ItemFloorStatus,
  assignedSectors?: readonly string[] | null,
): boolean {
  const sector = sectorForFloorStatus(target);
  // 'pending' is nobody's station output — it is the queue, not a step.
  if (sector === null) return false;

  if (
    role === 'admin' ||
    role === 'gerente_produccion' ||
    role === 'gerente_ventas' ||
    role === 'ingeniero'
  ) {
    return true;
  }
  if (role === 'produccion') {
    if (!assignedSectors || assignedSectors.length === 0) return false;
    return assignedSectors.includes(sector);
  }
  if (role === 'almacen') {
    return (assignedSectors ?? []).includes(sector);
  }
  return false;
}

/** User-sector assignment for operators. */
export type UserSector = {
  readonly userId: string;
  readonly sector: string;
  readonly subSector?: string;
};

/**
 * Optional workshop setting for COST-02 (F044).
 * When true, vendedor/user may see the cost stack; default is hide (COST-01).
 */
export type CostVisibilityOptions = {
  readonly vendedorCanViewCosts?: boolean;
};

/**
 * Workshop cost structure (unit costs, margin, direct cost) — COST-01 / F039
 * + COST-02 / F044 workshop flag for vendedor.
 * Vendedor (and sin puesto) only see sale price unless `vendedorCanViewCosts`.
 */
export function roleCanViewCosts(
  role: string | null | undefined,
  options?: CostVisibilityOptions,
): boolean {
  if (role === 'vendedor' || role === 'user') {
    return options?.vendedorCanViewCosts === true;
  }
  // Guest / local shell passes null — full workshop tool.
  if (role == null) return true;
  return (
    role === 'admin' ||
    role === 'gerente_ventas' ||
    role === 'gerente_produccion' ||
    role === 'ingeniero' ||
    role === 'produccion'
  );
}

export function roleCanAccessCatalogNav(role: string | null | undefined): boolean {
  return (
    role === 'admin' ||
    role === 'ingeniero' ||
    role === 'gerente_ventas' ||
    role === 'vendedor'
  );
}

/** Trabajo → Vitrina (catálogo comercial). */
export function roleCanAccessShowcaseNav(
  role: string | null | undefined,
): boolean {
  return (
    role === 'admin' ||
    role === 'ingeniero' ||
    role === 'gerente_ventas' ||
    role === 'vendedor'
  );
}

/**
 * Ingeniería → Muebles (plantillas ABM).
 * Mutate is still gated by `roleCanMutateModules` on the screen.
 */
export function roleCanAccessModulesNav(role: string | null | undefined): boolean {
  return roleCanMutateModules(role);
}

/** Spanish labels for taller UI. */
export function roleLabelEs(role: string | null | undefined): string {
  const map: Record<string, string> = {
    admin: 'Admin',
    user: 'Sin puesto',
    vendedor: 'Vendedor',
    gerente_ventas: 'Gerente de ventas',
    gerente_produccion: 'Gerente de producción',
    ingeniero: 'Ingeniero',
    produccion: 'Producción',
    almacen: 'Almacén',
  };
  if (!role) return '—';
  return map[role] ?? role;
}

/**
 * Deterministic display pick for multi-role members (union semantics keep
 * every permission — this is ONLY for labels/badges, never for gating).
 * Chooses by canonical USER_ROLES order; null when the set holds no
 * canonical role. TS-only helper (display), so no Go parity fixture.
 */
export function primaryRoleOf(
  roles: readonly (string | null | undefined)[] | null | undefined,
): UserRole | null {
  if (!roles) return null;
  for (const canonical of USER_ROLES) {
    if (roles.includes(canonical)) return canonical;
  }
  return null;
}

/** Nav section ids that a role may open (guest = all). */
export function navIdsForRole(role: string | null | undefined): ReadonlySet<string> {
  if (role == null) {
    // guest / local mode — full tool (no `orders` nav, no RBAC to plant queue).
    // F118 S5: NO 'users' — the screen requires an authenticated admin, so
    // the nav item was dead (click did nothing).
    return new Set([
      'home',
      'quotes',
      'customers',
      'showcase',
      'plantBoard',
      'modules',
      'structures',
      'components',
      'addOns',
      'materials',
      'edges',
      'hardware',
      'hardwareProfiles',
      'openingProfiles',
      'finishes',
      'optionGroups',
      'settings',
    ]);
  }
  const ids = new Set<string>(['home', 'devices', 'security']);
  // F093 — Estado de Planta: factory progress is visible to EVERY role
  // (sales answers "where is my project"); read-only board.
  ids.add('plantBoard');
  if (roleCanAccessProjects(role)) ids.add('quotes');
  if (roleCanAccessCustomers(role)) ids.add('customers');
  if (roleCanAccessShowcaseNav(role)) ids.add('showcase');
  // #456: the shell also asks that a store has ordered from this factory.
  if (roleCanReadStoreOrders(role)) ids.add('storeOrders');
  // Ingeniería: Muebles + Estructuras + Componentes + Agregados + Acabados (admin / ingeniero)
  if (roleCanAccessModulesNav(role)) ids.add('modules');
  if (roleCanMutateModules(role)) {
    ids.add('structures');
    ids.add('components');
    ids.add('addOns');
    ids.add('finishes');
  }
  if (roleCanAccessCatalogNav(role)) {
    ids.add('materials');
    ids.add('edges');
    ids.add('hardware');
    ids.add('hardwareProfiles');
    ids.add('openingProfiles');
    ids.add('optionGroups');
  }
  if (roleCanAccessSettings(role)) ids.add('settings');
  if (roleCanManageUsers(role)) ids.add('users');
  // Fábrica: work queue for sector-scoped operators and supervisors —
  // manufacturing stations only (corte→embalaje); despacho/instalación live
  // in Embarques.
  // Nav id `production` = Producción (factory floor screen).
  if (roleCanAccessFabricNav(role)) ids.add('production');
  // Embarques: staging + loading of finished goods (Almacén scope).
  if (roleCanAccessEmbarquesNav(role)) ids.add('shipments');
  // Instalaciones: last-mile delivery + installation (Producción scope).
  if (roleCanAccessShippingNav(role)) ids.add('installations');
  // PROD-0.1: Órdenes — per-project factory workspace for production-export roles.
  if (roleCanAccessProductionNav(role)) ids.add('orders');
  // Production Manager Dashboard: full visibility for gerente_produccion
  if (roleCanAccessProductionDashboard(role)) ids.add('productionDashboard');
  // Dashboard Ingeniería: analytics + cycle times for engineers and management.
  if (roleCanAccessEngineeringDashboard(role)) ids.add('engineeringDashboard');
  // Ingeniería: documentation workspace for engineers and admins.
  if (roleCanAccessEngineeringNav(role)) ids.add('engineering');
  // Dashboard Ventas: pipeline + summary for sales roles.
  if (roleCanAccessSalesDashboard(role)) ids.add('salesDashboard');
  // Dashboard Almacén: analytics, material demand, stock health for warehouse roles.
  if (roleCanAccessWarehouseDashboard(role)) ids.add('warehouseDashboard');
  // Compras/Almacén: picking lists for warehouse + supervisors (Fase 3).
  if (roleCanAccessPurchasingNav(role)) ids.add('warehouse');
  return ids;
}

export function roleCanAccessNav(
  role: string | null | undefined,
  navId: string,
): boolean {
  return navIdsForRole(role).has(navId);
}

/**
 * OC-010..OC-024 — who may append which lifecycle event to the audit log.
 * Server authority: mirrored in backend-go/internal/domain/rbac.go
 * (RoleCanAppendProjectEvent) and enforced on POST /api/projects/{id}/events
 * and on new events arriving via PUT /api/projects/{id}.
 *
 * Policy follows the same ownership split as the rest of the matrix:
 * - commercial staff (vendedor/gerente_ventas) own quote, deposit and
 *   customer-facing approval events;
 * - ingeniero owns technical/engineering gates and co-signs production release;
 * - plant roles (produccion/almacen/gerente_produccion) own physical
 *   milestones (materials, floor, shipping, installation);
 * - closeout and change-order decisions are gerente/admin calls.
 */
const PROJECT_EVENT_APPEND_ROLES: Readonly<Record<string, readonly UserRole[]>> = {
  // Commercial pipeline + real deposit (OC-011/OC-013).
  quote_created: ['admin', 'gerente_ventas', 'vendedor'],
  quote_sent: ['admin', 'gerente_ventas', 'vendedor'],
  quote_won: ['admin', 'gerente_ventas', 'vendedor'],
  quote_lost: ['admin', 'gerente_ventas', 'vendedor'],
  quote_expired: ['admin', 'gerente_ventas', 'vendedor'],
  quote_cancelled: ['admin', 'gerente_ventas', 'vendedor'],
  deposit_received: ['admin', 'gerente_ventas', 'vendedor'],
  // #1649: voiding a recorded deposit is the same commercial authority.
  deposit_voided: ['admin', 'gerente_ventas', 'vendedor'],
  // #1648: committed delivery date — sales agrees it, the production manager
  // moves it when the plan changes; only the server command writes it.
  delivery_date_committed: ['admin', 'gerente_ventas', 'vendedor', 'gerente_produccion'],
  delivery_date_changed: ['admin', 'gerente_ventas', 'vendedor', 'gerente_produccion'],
  // Survey: ventas or ingeniería can be on site.
  survey_started: ['admin', 'gerente_ventas', 'vendedor', 'ingeniero'],
  survey_completed: ['admin', 'gerente_ventas', 'vendedor', 'ingeniero'],
  // Structured site survey (OC-040/OC-041): field capture keeps the on-site
  // roles; verification is technical (no vendedor); approval for fabrication
  // is engineering's release authority (docs/architecture.md §11).
  survey_captured: ['admin', 'gerente_ventas', 'vendedor', 'ingeniero'],
  survey_verified: ['admin', 'gerente_ventas', 'ingeniero'],
  survey_measures_approved: ['admin', 'ingeniero'],
  // Design authoring/iteration.
  design_revision_created: ['admin', 'gerente_ventas', 'vendedor', 'ingeniero'],
  design_submitted: ['admin', 'gerente_ventas', 'vendedor', 'ingeniero'],
  design_approved: ['admin', 'gerente_ventas', 'vendedor', 'ingeniero'],
  design_changes_requested: ['admin', 'gerente_ventas', 'vendedor', 'ingeniero'],
  // Multi-role sign-offs (OC-021): each lane decides its own.
  customer_approved: ['admin', 'gerente_ventas', 'vendedor'],
  customer_rejected: ['admin', 'gerente_ventas', 'vendedor'],
  engineering_approved: ['admin', 'gerente_produccion', 'ingeniero'],
  engineering_rejected: ['admin', 'gerente_produccion', 'ingeniero'],
  project_approved: ['admin', 'gerente_ventas', 'gerente_produccion'],
  // Engineering execution + formal release gate (OC-022).
  engineering_started: ['admin', 'gerente_produccion', 'ingeniero'],
  engineering_documented: ['admin', 'gerente_produccion', 'ingeniero'],
  production_released: ['admin', 'gerente_produccion', 'ingeniero'],
  production_release_revoked: ['admin', 'gerente_produccion', 'ingeniero'],
  // Materials / warehouse (OC-010 materials events).
  materials_required: ['admin', 'gerente_produccion', 'almacen', 'ingeniero'],
  materials_reserved: ['admin', 'gerente_produccion', 'almacen', 'ingeniero'],
  materials_shortage_detected: ['admin', 'gerente_produccion', 'almacen', 'ingeniero'],
  materials_ready: ['admin', 'gerente_produccion', 'almacen', 'ingeniero'],
  materials_release_overridden: ['admin', 'gerente_produccion', 'almacen'],
  // Physical milestones.
  production_started: ['admin', 'gerente_produccion', 'produccion'],
  production_completed: ['admin', 'gerente_produccion', 'produccion'],
  // Quality / rework (OC-060/061): supervisors and floor report damage.
  quality_issue_reported: ['admin', 'gerente_produccion', 'produccion'],
  rework_started: ['admin', 'gerente_produccion', 'produccion'],
  // Job costing (OC-080..084): gerencia freezes the baseline; anyone operating
  // logs labor time; supervisors void wrong entries.
  cost_baseline_captured: ['admin', 'gerente_ventas', 'gerente_produccion'],
  cost_time_recorded: [
    'admin',
    'gerente_ventas',
    'vendedor',
    'gerente_produccion',
    'ingeniero',
    'produccion',
    'almacen',
  ],
  cost_other_recorded: ['admin', 'gerente_ventas', 'gerente_produccion', 'almacen'],
  cost_entry_voided: ['admin', 'gerente_ventas', 'gerente_produccion'],
  shipment_loaded: ['admin', 'gerente_produccion', 'produccion', 'almacen'],
  shipment_departed: ['admin', 'gerente_produccion', 'produccion', 'almacen'],
  installation_started: ['admin', 'gerente_ventas', 'gerente_produccion', 'produccion'],
  installation_completed: ['admin', 'gerente_ventas', 'gerente_produccion', 'produccion'],
  // Closeout.
  punch_opened: ['admin', 'gerente_ventas', 'gerente_produccion'],
  punch_closed: ['admin', 'gerente_ventas', 'gerente_produccion'],
  client_signed_off: ['admin', 'gerente_ventas', 'gerente_produccion'],
  project_closed: ['admin', 'gerente_ventas', 'gerente_produccion'],
  warranty_opened: ['admin', 'gerente_ventas', 'gerente_produccion', 'vendedor'],
  // Change orders (OC-024): anyone in the deal can request; decisions are
  // gerente/admin because they carry price/schedule impact.
  change_order_created: ['admin', 'gerente_ventas', 'vendedor', 'ingeniero'],
  change_order_submitted: ['admin', 'gerente_ventas', 'vendedor', 'ingeniero'],
  change_order_cancelled: ['admin', 'gerente_ventas', 'vendedor', 'ingeniero'],
  change_order_approved: ['admin', 'gerente_ventas', 'gerente_produccion'],
  change_order_rejected: ['admin', 'gerente_ventas', 'gerente_produccion'],
};

/**
 * Supervisor-only floor actions (OC-032 assembly override, OC-061 rework,
 * OC-062 QC override): the unrestricted roles of roleCanAdvanceStation.
 * Scoped station operators (produccion/almacen) never qualify — parity with
 * Go RoleCanSuperviseFloor.
 */
export function roleCanSuperviseFloor(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'gerente_ventas' || role === 'gerente_produccion' || role === 'ingeniero';
}

/**
 * #1831 — engineer assignment and technical status of a project (review,
 * approval for production, workshop, installation). Not vendedor nor almacén.
 * Parity with Go RoleCanUpdateTechnicalWorkflow through
 * contracts/fixtures/technicalWorkflowTransitions.contract.json.
 */
export function roleCanUpdateTechnicalWorkflow(role: string | null | undefined): boolean {
  return (
    role === 'admin' ||
    role === 'gerente_ventas' ||
    role === 'gerente_produccion' ||
    role === 'ingeniero' ||
    role === 'produccion'
  );
}

export function roleCanAppendProjectEvent(
  role: string | null | undefined,
  type: string,
): boolean {
  const allowed = PROJECT_EVENT_APPEND_ROLES[type];
  if (!allowed) return false;
  return allowed.includes(role as UserRole);
}

/**
 * Multi-role union semantics (ADR-0005): a membership may carry several
 * canonical roles and the effective permissions are the union — mirrored in
 * backend-go/internal/domain/rbac.go (AnyRole). Fail-closed on empty sets.
 */
export function anyRole(
  roles: readonly (string | null | undefined)[],
  can: (role: string) => boolean,
): boolean {
  for (const role of roles) {
    if (role != null && can(role)) return true;
  }
  return false;
}

/**
 * Nav sections that author catalog geometry. Hidden for organizations on the
 * canonical Granete Standard library (#1382); the server enforces the same rule.
 */
export const GEOMETRY_AUTHORING_NAV_IDS: readonly string[] = [
  'modules',
  'structures',
  'components',
  'addOns',
  'finishes',
];

export interface NavAccessOptions {
  /** Organization library entitlement; 'standard' hides geometry authoring. */
  libraryType?: string | null;
}

/** Union of the nav sections each role may open (guest = all). */
export function navIdsForRoles(
  roles: readonly (string | null | undefined)[],
  options?: NavAccessOptions,
): ReadonlySet<string> {
  const hasNull = roles.length === 0 || roles.some((r) => r == null);
  if (hasNull) {
    // guest / local mode — full tool (same set as navIdsForRole(null)).
    return navIdsForRole(null);
  }
  const out = new Set<string>();
  for (const role of roles) {
    for (const id of navIdsForRole(role)) out.add(id);
  }
  // Fail closed on any known entitlement other than 'custom'. A null/undefined
  // value (organization not loaded yet) keeps the previous behaviour so a
  // custom workshop is not bounced off a deep link while its org hydrates;
  // the server guard is the authority either way.
  if (options?.libraryType != null && options.libraryType !== 'custom') {
    for (const id of GEOMETRY_AUTHORING_NAV_IDS) out.delete(id);
  }
  return out;
}

/** Nav access for a multi-role actor (union). */
export function rolesCanAccessNav(
  roles: readonly (string | null | undefined)[],
  navId: string,
  options?: NavAccessOptions,
): boolean {
  return navIdsForRoles(roles, options).has(navId);
}

/**
 * Sector gates apply only when EVERY role is sector-scoped: a supervisor-style
 * role in the set bypasses the gate (mirrors domain.RolesAllScopedBySector).
 */
export function rolesAllScopedBySector(
  roles: readonly (string | null | undefined)[],
): boolean {
  const nonNull = roles.filter((r): r is string => r != null);
  if (nonNull.length === 0) return false;
  return nonNull.every((r) => roleIsScopedBySector(r));
}

/** The actor's effective role set: explicit multi-role or the single role. */
export function rolesOfUser(user: {
  role?: string | null | undefined;
  roles?: readonly (string | null | undefined)[] | null;
}): readonly string[] {
  const explicit = (user.roles ?? []).filter((r): r is string => r != null);
  if (explicit.length > 0) return explicit;
  return user.role != null ? [user.role] : [];
}

/**
 * Cost visibility for a multi-role actor (COST-01/COST-02 with union
 * semantics): one cost-privileged role in the set is enough — mirrors the
 * server-side actorCanViewCosts / AnyRole(RoleCanViewCosts) in Go.
 */
export function rolesCanViewCosts(
  roles: readonly (string | null | undefined)[],
  opts?: { vendedorCanViewCosts?: boolean },
): boolean {
  return anyRole(roles, (r) => roleCanViewCosts(r, opts));
}

export type EffectivePermissionCategory =
  | 'quotes' | 'sales_team' | 'catalog_mutation' | 'production' | 'costs'
  | 'assign_admin' | 'transfer_admin' | 'revoke_sessions';
export type EffectivePermissionWarning = 'sales_cost_visibility' | 'organization_administration';

/** Review-facing projection of canonical RBAC union rules; never an authorization gate. */
export function effectivePermissionPreviewForRoles(
  roles: readonly (string | null | undefined)[],
  organizationType: string | null | undefined,
): { readonly permissions: Readonly<Record<EffectivePermissionCategory, boolean>>; readonly warnings: readonly EffectivePermissionWarning[] } {
  const team = teamCapabilitiesForRoles(roles, organizationType);
  const permissions = {
    quotes: anyRole(roles, roleCanAccessProjects),
    sales_team: team.includes('team:manage:sales') || team.includes('team:manage:all'),
    catalog_mutation: anyRole(roles, roleCanMutateCatalog),
    production: roles.length > 0 && rolesCanAccessNav(roles, 'production'),
    costs: rolesCanViewCosts(roles),
    assign_admin: team.includes('team:assign:admin'),
    transfer_admin: team.includes('team:transfer_admin'),
    revoke_sessions: team.includes('team:revoke_sessions'),
  } satisfies Record<EffectivePermissionCategory, boolean>;
  const warnings: EffectivePermissionWarning[] = [];
  if (permissions.quotes && permissions.costs) warnings.push('sales_cost_visibility');
  if (permissions.assign_admin || permissions.transfer_admin || permissions.revoke_sessions) warnings.push('organization_administration');
  return { permissions, warnings };
}

export type MembershipReassignmentField =
  | 'customer_owner_membership_id' | 'sales_project_owner_membership_id'
  | 'engineer_membership_id' | 'warranty_technician_membership_id';

const MEMBERSHIP_REASSIGNMENT_ROLES: Readonly<Record<MembershipReassignmentField, readonly ProductRole[]>> = {
  customer_owner_membership_id: ['admin', 'gerente_ventas', 'vendedor'],
  sales_project_owner_membership_id: ['admin', 'gerente_ventas', 'vendedor'],
  engineer_membership_id: ['admin', 'ingeniero'],
  warranty_technician_membership_id: ['admin', 'gerente_produccion', 'produccion'],
};

/** UI projection of the backend's canonical offboarding target role policy. */
export function rolesCanReceiveMembershipReassignment(
  roles: readonly (string | null | undefined)[],
  field: MembershipReassignmentField,
): boolean {
  return roles.some((role) => isValidUserRole(role) && MEMBERSHIP_REASSIGNMENT_ROLES[field].includes(role));
}
