/**
 * Pure presentation mappers for QuoteRevision commercial authority (#642).
 *
 * Joins frozen QuoteCommercialSnapshot lines and units with QuoteRevision items
 * strictly by quoteLineId and furnitureInstanceId. Never by name, index,
 * geometry, or live catalog defaults.
 */

import { compareByCommittedDelivery, type Customer, type Project } from '@granete/domain';
import type {
  ProjectCommercialQuoteStatus,
  ProjectCommercialSummary,
  QuoteCommercialGripRun,
  QuoteCommercialOpeningBom,
  QuoteCommercialOption,
  QuoteCommercialSnapshot,
  QuoteRevisionItem,
} from '@granete/storage';
import type { ProjectDetailQuoteAuthority } from './components/projectDetailContext';
import { filterProjectsByQuery } from './helpers/projectFilterHelpers';

export interface ProjectRevisionUnitView {
  readonly furnitureInstanceId: string;
  readonly quoteLineId: string;
  readonly moduleCode: string;
  readonly moduleName: string;
  readonly lifecycleStatus: string;
  readonly dimensionsFormatted: string | null;
  readonly options: ReadonlyArray<QuoteCommercialOption>;
}

export interface ProjectRevisionLineView {
  readonly quoteLineId: string;
  readonly quantity: number;
  readonly furnitureInstanceIds: ReadonlyArray<string>;
  readonly moduleName: string;
  readonly moduleCode: string;
  readonly salePrice: number | null;
  readonly units: ReadonlyArray<ProjectRevisionUnitView>;
  readonly isMultiUnit: boolean;
  /** #1330 — the frozen opening provenance of the line (null = the line
   * contributes no opening BOM; snapshots frozen before #1263/#1330 render
   * the truthful absences they carry). */
  readonly openingProvenance: ProjectRevisionOpeningProvenance | null;
  /** #1584 — the frozen gola run this line belongs to (null = none). */
  readonly gripRun: ProjectRevisionGripRunView | null;
}

/** #1584 — a frozen gola run across furniture, as one line sees it. */
export interface ProjectRevisionGripRunView {
  /** The anchor line carries the run's purchase; the others only belong. */
  readonly isAnchor: boolean;
  readonly memberCount: number;
  /** Plain summary, e.g. «1764 mm · 1 barra de 4100 mm · 6 soportes · 2 tapas». */
  readonly summary: string;
  /** True when the profile has no bar length (exact meters are quoted). */
  readonly barLengthMissing: boolean;
  /** #1584 slice 2 — the run ends at a corner whose piece the profile does
   * not declare (no piece is quoted). */
  readonly cornerPieceMissing: boolean;
  /** The sentence the line shows, e.g. «Gola en corrida de 3 muebles: …». */
  readonly headline: string;
}

const CORNER_LABELS: Readonly<Record<string, string>> = { internal: 'interna', external: 'externa' };

function gripRunViewOf(run: QuoteCommercialGripRun, quoteLineId: string): ProjectRevisionGripRunView {
  const memberCount = run.memberFurnitureInstanceIds.length;
  const parts = [`${run.lengthMm} mm`];
  if (run.bars > 0 && run.barLengthMm) {
    parts.push(`${run.bars} ${run.bars === 1 ? 'barra' : 'barras'} de ${run.barLengthMm} mm`);
  } else if (memberCount === 1) {
    // #1584 slice 2: a single at a corner keeps the meter quantity.
    parts.push('perfil al metro');
  } else {
    parts.push('perfil al metro (sin largo de barra)');
  }
  parts.push(`${run.supports} soportes`, `${run.endCaps} ${run.endCaps === 1 ? 'tapa' : 'tapas'}`);
  // #1584 R10: the piece is bought at cornerPieceEnd (slice-2 snapshots: the last end).
  const pieceCorner = run.cornerPieceEnd === 'first' ? run.firstEndCorner : run.lastEndCorner;
  if ((run.cornerPieces ?? 0) > 0 && pieceCorner) {
    parts.push(`1 esquina ${CORNER_LABELS[pieceCorner] ?? pieceCorner}`);
  }
  const isAnchor = run.anchorQuoteLineId === quoteLineId;
  const summary = parts.join(' · ');
  const headline =
    memberCount === 1
      ? `Gola en esquina: ${summary}`
      : isAnchor
        ? `Gola en corrida de ${memberCount} muebles: ${summary}`
        : `Gola en corrida de ${memberCount} muebles (cotizada en el primer mueble de la corrida)`;
  return {
    isAnchor,
    memberCount,
    summary,
    barLengthMissing: (run.issues ?? []).includes('GRIP_RUN_BAR_LENGTH_MISSING'),
    cornerPieceMissing: (run.issues ?? []).includes('GRIP_CORNER_PIECE_MISSING'),
    headline,
  };
}

export interface ProjectRevisionOpeningProvenance {
  /** The pin's frozen code; null in snapshots frozen before #1330. */
  readonly profileCode: string | null;
  readonly profileVersion: number;
  /** Plain-workshop member summary, e.g. «perfil + 3 soportes + tapas». */
  readonly membersSummary: string;
}

const OPENING_MEMBER_LABELS: Readonly<Record<string, string>> = {
  profile: 'perfil',
  supports: 'soportes',
  endCaps: 'tapas',
  cornerInternal: 'esquina interna',
  cornerExternal: 'esquina externa',
};

function openingProvenanceOf(entry: QuoteCommercialOpeningBom): ProjectRevisionOpeningProvenance | null {
  const first = entry.lines[0];
  const quantities = new Map<string, number>();
  for (const line of entry.lines) {
    // #1584: the run's lines are summarized by the run itself.
    if (line.lineId.startsWith('run|')) continue;
    quantities.set(line.memberKey, (quantities.get(line.memberKey) ?? 0) + line.quantity);
  }
  const parts: string[] = [];
  for (const key of ['profile', 'supports', 'endCaps']) {
    const quantity = quantities.get(key);
    if (quantity == null) continue;
    const label = OPENING_MEMBER_LABELS[key] ?? key;
    parts.push(key === 'supports' && quantity !== 1 ? `${quantity} ${label}` : label);
  }
  // #1584: an anchor whose only lines are the run's shows the run alone.
  if (parts.length === 0 && entry.lines.length > 0) return null;
  return {
    profileCode: first?.profileCode ?? null,
    profileVersion: first?.profileVersion ?? 0,
    membersSummary: parts.join(' + '),
  };
}

function gripRunOfLine(
  runs: ReadonlyArray<QuoteCommercialGripRun> | undefined,
  quoteLineId: string,
  furnitureInstanceIds: ReadonlyArray<string>,
): ProjectRevisionGripRunView | null {
  const run = runs?.find(
    (candidate) =>
      candidate.anchorQuoteLineId === quoteLineId ||
      candidate.memberFurnitureInstanceIds.some((id) => furnitureInstanceIds.includes(id)),
  );
  return run ? gripRunViewOf(run, quoteLineId) : null;
}

function parseFiniteDim(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const num = Number(val);
    if (Number.isFinite(num) && num > 0) return num;
  }
  return null;
}

/**
 * Formats dimensions from item parameters.
 * Returns `${w}×${h}×${d} mm` when all 3 dimensions are present, or null.
 * Shows honest absence instead of falling back to catalog presets or project items.
 */
export function formatRevisionUnitDimensions(
  parameters?: Record<string, unknown> | null,
): string | null {
  if (!parameters) return null;
  const width = parseFiniteDim(parameters.widthMm ?? parameters.width);
  const height = parseFiniteDim(parameters.heightMm ?? parameters.height);
  const depth = parseFiniteDim(parameters.depthMm ?? parameters.depth);
  if (width == null || height == null || depth == null) return null;
  return `${width}×${height}×${depth} mm`;
}

/**
 * Formats a QuoteRevision lifecycle status into Spanish UI copy (#642/3).
 */
export function formatQuoteRevisionStatus(status: string): string {
  switch (status) {
    case 'draft':
      return 'Borrador';
    case 'published':
      return 'Publicada';
    case 'accepted':
      return 'Aceptada';
    case 'superseded':
      return 'Reemplazada';
    default:
      return status;
  }
}

/**
 * Formats a furniture instance lifecycle status into Spanish UI copy (#642).
 */
export function formatLifecycleStatus(status?: string): string {
  switch (status) {
    case 'active':
      return 'Activa';
    case 'removed':
      return 'Retirada';
    case 'cancelled':
      return 'Cancelada';
    default:
      return status || '—';
  }
}

export interface BuildRevisionLinesOptions {
  /**
   * Whether line amounts are authorized for display in the current context.
   * When false (e.g. cost-blind actor without cost visibility), salePrice is null
   * so line cards do not mislead users by showing hidden amounts as free ($0.00).
   * When true (default), legitimate zero prices (0.00) are faithfully preserved.
   */
  readonly amountsVisible?: boolean;
}

/**
 * Builds coherent presentation lines from the exact commercial snapshot and items.
 *
 * Rules:
 * 1. Each line in snapshot.lines maps to one ProjectRevisionLineView keyed by quoteLineId.
 * 2. Units match strictly by u.quoteLineId === line.quoteLineId.
 * 3. Parameters match strictly by item.furnitureInstanceId === unit.furnitureInstanceId.
 * 4. salePrice is included when amountsVisible is true (default); legitimate 0.00 is preserved,
 *    while hidden/unauthorized amounts (amountsVisible: false) map to null to prevent misleading
 *    users with "$0.00" items.
 * 5. Distinct lines with identical module names remain distinct.
 */
export function buildRevisionLines(
  snapshot: QuoteCommercialSnapshot,
  items?: ReadonlyArray<QuoteRevisionItem>,
  options?: BuildRevisionLinesOptions,
): ReadonlyArray<ProjectRevisionLineView> {
  const itemByInstance = new Map<string, QuoteRevisionItem>();
  if (items) {
    for (const item of items) {
      if (item.furnitureInstanceId) {
        itemByInstance.set(item.furnitureInstanceId, item);
      }
    }
  }

  const amountsVisible = options?.amountsVisible ?? true;

  return snapshot.lines.map((line) => {
    const lineUnits = snapshot.units.filter(
      (u) => u.quoteLineId === line.quoteLineId,
    );

    const units: ProjectRevisionUnitView[] = lineUnits.map((u) => {
      const item = itemByInstance.get(u.furnitureInstanceId);
      return {
        furnitureInstanceId: u.furnitureInstanceId,
        quoteLineId: u.quoteLineId,
        moduleCode: u.moduleCode,
        moduleName: u.moduleName,
        lifecycleStatus: u.lifecycleStatus,
        dimensionsFormatted: formatRevisionUnitDimensions(item?.parameters),
        options: u.options ?? [],
      };
    });

    const firstUnit = units[0];
    const moduleName = firstUnit?.moduleName ?? 'Mueble';
    const moduleCode = firstUnit?.moduleCode ?? '';

    let salePrice: number | null = null;
    if (
      amountsVisible &&
      line.amounts &&
      typeof line.amounts.salePrice === 'number' &&
      Number.isFinite(line.amounts.salePrice)
    ) {
      salePrice = line.amounts.salePrice;
    }

    // #1330: the frozen opening provenance joins strictly by quoteLineId —
    // the snapshot's own frozen code+version, never a live-catalog lookup.
    const openingEntry =
      snapshot.openingBom?.find((entry) => entry.quoteLineId === line.quoteLineId) ?? null;

    return {
      quoteLineId: line.quoteLineId,
      quantity: line.quantity,
      furnitureInstanceIds: line.furnitureInstanceIds,
      moduleName,
      moduleCode,
      salePrice,
      units,
      isMultiUnit: line.quantity > 1 || units.length > 1,
      openingProvenance: openingEntry ? openingProvenanceOf(openingEntry) : null,
      gripRun: gripRunOfLine(snapshot.gripRuns, line.quoteLineId, line.furnitureInstanceIds),
    };
  });
}

/**
 * Dataset state of the batch commercial summaries request (#642 / 2A).
 * Kept strictly separate from the per-project quoteStatus: an HTTP failure or
 * an in-flight request must never be read as `quoteStatus: 'none'`.
 * `unavailable` (#642 / 2C round 2): the session has no remote commercial
 * dataset at all (guest/local mode — the batch never fires). It is NOT a
 * pending request: nothing will resolve it inside this session.
 */
export type CommercialSummariesStatus =
  | 'loading'
  | 'ready'
  | 'error'
  | 'unavailable';

/**
 * Filter value for the Cotizaciones list screen (#642 / 2A).
 * Canonical QuoteRevision status authority replaces mutable Project.status filtering.
 */
export type QuoteCommercialStatusFilter =
  | 'all'
  | 'draft'
  | 'published'
  | 'accepted'
  | 'superseded'
  | 'none';

export interface QuoteCommercialFilterOption {
  readonly value: QuoteCommercialStatusFilter;
  readonly label: string;
}

export const QUOTE_COMMERCIAL_FILTER_OPTIONS: ReadonlyArray<QuoteCommercialFilterOption> = [
  { value: 'all', label: 'Todas' },
  { value: 'draft', label: 'Borrador' },
  { value: 'published', label: 'Publicada' },
  { value: 'accepted', label: 'Aceptada' },
  { value: 'superseded', label: 'Reemplazada' },
  { value: 'none', label: 'Sin cotización' },
];

export interface CommercialBadgeView {
  readonly label: string;
  readonly modifier: string;
  readonly ariaLabel: string;
}

export interface CommercialCardIdentity {
  readonly name: string;
  readonly customer: string | null;
}

/**
 * Card identity under commercial authority (#642).
 *
 * A valid frozen snapshot owns the historical name/customer; projects without
 * a revision (`none`) or with a legacy revision keep their CURRENT project
 * identity — the only identity the contract can assert there. While the batch
 * dataset is not ready the customer falls back to nothing rather than guessing
 * from stale commercial data. Shared by the Cotizaciones list and the Inicio
 * recent cards so both surfaces resolve identity by the same rule.
 */
export function resolveCommercialCardIdentity(
  project: Pick<Project, 'name'>,
  summary: ProjectCommercialSummary | undefined,
  summariesReady: boolean,
  fallbackCustomer: () => string | null,
): CommercialCardIdentity {
  const frozen =
    summariesReady &&
    summary != null &&
    !summary.isLegacy &&
    summary.quoteStatus !== 'none';
  return {
    name: frozen ? summary.projectName : project.name,
    customer: !summariesReady
      ? null
      : frozen && summary.customerName != null
        ? summary.customerName
        : fallbackCustomer(),
  };
}

/**
 * Formats badge presentation data for a project's authoritative commercial revision (#642).
 */
export function formatCommercialSummaryBadge(
  summary?: ProjectCommercialSummary,
): CommercialBadgeView {
  if (!summary || summary.quoteStatus === 'none') {
    return {
      label: 'Sin cotización',
      modifier: 'status-badge--draft',
      ariaLabel: 'Estado comercial: sin cotización',
    };
  }

  const revPrefix =
    summary.quoteRevisionNumber != null ? `Q${summary.quoteRevisionNumber} · ` : '';

  switch (summary.quoteStatus) {
    case 'accepted':
      return {
        label: `${revPrefix}Aceptada`,
        modifier: 'status-badge--accepted',
        ariaLabel: `Estado comercial: Q${summary.quoteRevisionNumber ?? ''} aceptada`,
      };
    case 'published':
      return {
        label: `${revPrefix}Publicada`,
        modifier: 'status-badge--quoted',
        ariaLabel: `Estado comercial: Q${summary.quoteRevisionNumber ?? ''} publicada`,
      };
    case 'draft':
      return {
        label: `${revPrefix}Borrador`,
        modifier: 'status-badge--draft',
        ariaLabel: `Estado comercial: Q${summary.quoteRevisionNumber ?? ''} borrador`,
      };
    case 'superseded':
      return {
        label: `${revPrefix}Reemplazada`,
        modifier: 'status-badge--inactive',
        ariaLabel: `Estado comercial: Q${summary.quoteRevisionNumber ?? ''} reemplazada`,
      };
    default:
      return {
        label: `${revPrefix}${summary.quoteStatus}`,
        modifier: 'status-badge--draft',
        ariaLabel: `Estado comercial: ${summary.quoteStatus}`,
      };
  }
}

/**
 * Filter projects by query and authoritative QuoteRevision commercial status (#642 / 2A).
 *
 * The status filter only applies when the summaries dataset is READY: a failed
 * or in-flight request never classifies projects as `none` (BLOCKER #5 of the
 * 2A review — request error ≠ Sin cotización).
 */
export function filterProjectsByCommercialStatus(
  projects: readonly Project[],
  query: string,
  status: QuoteCommercialStatusFilter,
  customers: readonly Customer[] = [],
  commercialSummaries?: ReadonlyMap<string, ProjectCommercialSummary>,
  summariesStatus: CommercialSummariesStatus = 'ready',
): Project[] {
  const byQuery = filterProjectsByQuery(projects, query, customers);
  if (status === 'all' || summariesStatus !== 'ready') return byQuery;

  // Ready dataset: a project missing from the batch is one with no revision
  // (e.g. just created) — 'none'. Loading/error never reach this branch.
  return byQuery.filter((project) => {
    const summary = commercialSummaries?.get(project.id);
    const quoteStatus = summary?.quoteStatus ?? 'none';
    return quoteStatus === status;
  });
}

/** #1118: criterios de orden de la lista de Cotizaciones. */
/** #1648: 'delivery' = entrega comprometida más próxima primero. */
export type ProjectListSortKey = 'recent' | 'amount' | 'customer' | 'delivery';

export const PROJECT_LIST_SORT_OPTIONS: readonly {
  readonly value: ProjectListSortKey;
  readonly label: string;
}[] = [
  { value: 'recent', label: 'Recientes' },
  { value: 'amount', label: 'Monto' },
  { value: 'customer', label: 'Cliente' },
  { value: 'delivery', label: 'Entrega comprometida' },
];

/**
 * #1118 «¿qué mando hoy?»: el orden por defecto es actividad comercial
 * descendente. Sin dataset ready no hay verdad comercial — el fallback es
 * estable (nombre), nunca Project.updatedAt.
 */
export function sortProjectsForList(
  projects: readonly Project[],
  commercialSummaries: ReadonlyMap<string, ProjectCommercialSummary> | undefined,
  summariesReady: boolean,
  key: ProjectListSortKey,
): Project[] {
  const collator = new Intl.Collator('es');
  const activity = (project: Project): string =>
    summariesReady
      ? (commercialSummaries?.get(project.id)?.commercialActivityAt ?? '')
      : '';
  const amount = (project: Project): number =>
    summariesReady ? (commercialSummaries?.get(project.id)?.saleTotal ?? -1) : -1;
  const customerName = (project: Project): string =>
    summariesReady
      ? (commercialSummaries?.get(project.id)?.customerName ?? project.name)
      : project.name;
  const sorted = [...projects];
  switch (key) {
    case 'amount':
      sorted.sort((a, b) => amount(b) - amount(a) || collator.compare(a.name, b.name));
      break;
    case 'customer':
      sorted.sort((a, b) => collator.compare(customerName(a), customerName(b)));
      break;
    case 'delivery':
      sorted.sort((a, b) => compareByCommittedDelivery(a, b) || collator.compare(a.name, b.name));
      break;
    case 'recent':
    default:
      sorted.sort(
        (a, b) =>
          activity(b).localeCompare(activity(a)) ||
          collator.compare(a.name, b.name),
      );
      break;
  }
  return sorted;
}

/**
 * Quoted sale price per quote line for the read-only Proyectar (#1884).
 * `undefined` = no quote authority (guest). Any other state without visible
 * amounts gives no prices, never a local estimate in their place.
 */
export function quotedLinePrices(
  authority: ProjectDetailQuoteAuthority | undefined,
  showCosts: boolean,
): Readonly<Record<string, number | null>> | undefined {
  if (!authority) return undefined;
  if (authority.kind !== 'ready' || !authority.snapshot) return {};
  const lines = buildRevisionLines(authority.snapshot, authority.items, {
    amountsVisible: showCosts && authority.amountsWithheld !== true,
  });
  return Object.fromEntries(lines.map((line) => [line.quoteLineId, line.salePrice]));
}
