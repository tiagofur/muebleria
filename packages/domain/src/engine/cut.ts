/**
 * Production cut plan + printable piece labels + edge-banding instructions.
 *
 * F046 (#96) piece labels, F048 (#98) optimizer part description, EXP-05 board
 * parts only, EXP-04 sorting, VAL-05 empty-cut-list gate.
 */

import { ResolutionError, ValidationError } from '../errors';
import type { ProjectItem } from '../types';
import { effectiveOptionChoices } from '../optionChoices';
import { baseContextForItem } from '../plinth';
import type {
  BomProjectContext,
  Catalog,
  EdgeAssignment,
  PieceLabel,
  ProductionCutRow,
  Project,
} from '../types';
import { resolveBom } from './bom';
import {
  edgeFlags,
  findEdgeBand,
  findMaterial,
  findModule,
} from './shared';

function edgeBinaryFlags(
  edges: readonly EdgeAssignment[],
): Pick<ProductionCutRow, 'L1' | 'L2' | 'W1' | 'W2'> {
  const flags = edgeFlags(edges);
  const bit = (n: number): 0 | 1 => (n ? 1 : 0);
  return {
    L1: bit(flags.L1),
    L2: bit(flags.L2),
    W1: bit(flags.W1),
    W2: bit(flags.W2),
  };
}

interface SortableCutRow {
  readonly moduleCode: string;
  readonly partCode: string;
  readonly partId: string;
  readonly description: string;
  readonly part: import('../types').ResolvedBoardPart;
  readonly row: ProductionCutRow;
}

/**
 * Optimizer column D text with stable codes (F048 / #98).
 * `{partCode} · {partName} · {moduleCode}` or `{partName} · {moduleCode}`.
 */
export function formatOptimizerPartDescription(
  moduleCode: string,
  partName: string,
  partCode?: string,
): string {
  const name = partName.trim();
  const mod = moduleCode.trim();
  const code = partCode?.trim();
  if (code) {
    return `${code} · ${name} · ${mod}`;
  }
  return `${name} · ${mod}`;
}

/** Check if a code is a raw internal ID / UUID or contains copy artifacts */
function isInternalUuidOrCopy(code?: string): boolean {
  if (!code || !code.trim()) return true;
  const c = code.trim();
  if (c.includes('-copy-') || c.includes('/copy-') || c.includes('_copy_')) return true;
  // standard UUID or long 32+ hex pattern
  if (/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}/.test(c)) return true;
  if (/^[0-9a-fA-F]{24,}$/.test(c)) return true;
  return false;
}

/**
 * #1061 — the release-unique workshop piece ID: `${unitOrdinal}-P${seq}`
 * (≤10 chars). The despiece authority behind machine filenames and the
 * label barcode: the unit ordinal is the frozen liberation order (#781
 * workshopOccurrenceOrdinal) and the sequence is the piece's position
 * within its unit. Pure projection — never replaces the deep partId
 * identity. Fails closed on non-positive inputs instead of inventing an
 * ambiguous id.
 */
export function workshopPieceId(unitOrdinal: number, seq: number): string {
  if (!Number.isInteger(unitOrdinal) || unitOrdinal < 1) {
    throw new RangeError(`ordinal de unidad inválido: ${unitOrdinal}`);
  }
  if (!Number.isInteger(seq) || seq < 1) {
    throw new RangeError(`secuencia de pieza inválida: ${seq}`);
  }
  return `${unitOrdinal}-P${String(seq).padStart(2, '0')}`;
}

/**
 * Format a human-readable, clean and unique piece code.
 * Ex: MOD-CAJ-01-P01, MOD-CAJ-01-LAT-DER, or MOD-CAJ-01-L2-P01 for duplicate lines.
 */
export function resolveCleanPieceCode(
  moduleCode: string,
  partCode: string | undefined,
  partIndexOneBased: number,
  moduleLineSuffix?: string,
): { partCode: string; labelRef: string } {
  const mod = moduleCode.trim() || 'MOD';
  const linePart = moduleLineSuffix?.trim() ? `-${moduleLineSuffix.trim()}` : '';
  const seqCode = `P${String(partIndexOneBased).padStart(2, '0')}`;

  let finalPartCode: string;
  if (partCode && !isInternalUuidOrCopy(partCode)) {
    finalPartCode = partCode.trim();
  } else {
    finalPartCode = seqCode;
  }

  const labelRef = `${mod}${linePart}-${finalPartCode}`;
  return { partCode: finalPartCode, labelRef };
}

/**
 * Expand project board parts into Optimizer cut-list rows (PRD §14).
 * Board parts only (EXP-05). Quantity = part.quantity × item.quantity (EXP-02).
 * Sorted by module code, then part code (EXP-04). Never includes hardware.
 * Description includes part/module codes for workshop ID (F048) without new columns.
 */
/**
 * One drilling link per cut row line (F130): the resolved part behind the row
 * plus the workshop-unique labelRef that DXF drilling patterns key on.
 * Quantity-collapsed like the row itself (holes are identical across copies).
 */
export interface CutRowPieceLink {
  readonly partId: string;
  readonly labelRef: string;
  readonly partCode: string;
  readonly moduleCode: string;
  readonly part: import('../types').ResolvedBoardPart;
}


/**
 * #781 — canonical workshop-code assignment rule, SHARED by every flow that
 * produces manufacturing codes (BOM rows, piece labels, release demand).
 *
 * Rule: occurrences (muebles) are ordered by the FROZEN manufacturing
 * occurrence ordinal (`workshopOccurrenceOrdinal` — the release lane always
 * carries it, decided when the work was liberated; project items may carry
 * it when the payload froze it) and the parts inside an occurrence by
 * partId, BEFORE the `-L<n>` line suffix and the sequential `Pnn` are
 * assigned. When no entry carries an ordinal, the durable id order is the
 * documented fallback. The same physical occurrence therefore keeps the
 * same code in every flow regardless of array or lexical id order.
 */
export interface WorkshopOccurrenceOrdering {
  readonly id: string;
  /** #781 — frozen manufacturing occurrence ordinal (1-based, shared authority). */
  readonly workshopOccurrenceOrdinal?: number;
}

/**
 * #781 review (validation hardening): PARTIAL ordinals never fall back
 * silently. When ANY entry carries a workshop occurrence ordinal, every
 * entry must carry a valid one (integer >= 1, no duplicates) — a mixed
 * context means an upstream propagation bug and fails closed. The durable-id
 * fallback only applies when NO entry carries an ordinal (live/legacy
 * contexts that were never frozen).
 */
export function canonicalWorkshopOccurrences<T extends WorkshopOccurrenceOrdering>(
  occurrences: readonly T[],
): T[] {
  const frozen = occurrences.filter(
    (entry) => entry.workshopOccurrenceOrdinal !== undefined,
  );
  if (frozen.length === 0) {
    return [...occurrences].sort((a, b) => a.id.localeCompare(b.id));
  }
  if (frozen.length !== occurrences.length) {
    throw new ResolutionError(
      'Contexto de ocurrencias mixto: algunas unidades llevan ordinal de fabricación congelado y otras no — la propagación upstream debe ser completa o nula, nunca parcial',
      { frozen: frozen.length, total: occurrences.length },
    );
  }
  validateFrozenWorkshopOccurrenceOrdinals(occurrences);
  return [...occurrences].sort(
    (a, b) =>
      (a.workshopOccurrenceOrdinal! - b.workshopOccurrenceOrdinal!) || a.id.localeCompare(b.id),
  );
}

/**
 * #781 review — explicit guard for FROZEN contexts: every occurrence must
 * carry an integer ordinal >= 1 and two physical occurrences can never share
 * one (the ordinal IS the manufacturing occurrence authority).
 */
export function validateFrozenWorkshopOccurrenceOrdinals(
  occurrences: readonly WorkshopOccurrenceOrdering[],
): void {
  const seen = new Map<number, string>();
  for (const entry of occurrences) {
    const ordinal = entry.workshopOccurrenceOrdinal;
    if (ordinal === undefined || !Number.isInteger(ordinal) || ordinal < 1) {
      throw new ResolutionError(
        'Ordinal de ocurrencia de fabricación inválido: debe ser entero >= 1',
        { id: entry.id, ordinal },
      );
    }
    const previous = seen.get(ordinal);
    if (previous !== undefined) {
      throw new ResolutionError(
        'Dos ocurrencias físicas comparten el mismo ordinal de fabricación: la autoridad de ocurrencia no puede duplicarse',
        { ordinal, first: previous, second: entry.id },
      );
    }
    seen.set(ordinal, entry.id);
  }
}

/**
 * #781 review — frozen occurrence assignment projected from a
 * ProductionRelease: which physical instance backs each project item, with
 * the release's frozen ordinal (snapshot unit order, index + 1). Server
 * projection joins the release snapshot units with the CURRENT
 * quote-line↔instance links; `coversAllCurrentInstances` lets the caller
 * decide freeze-vs-live without re-deriving coverage.
 */
export interface WorkshopOccurrenceAssignment {
  readonly furnitureInstanceId: string;
  readonly projectItemId: string;
  readonly workshopOccurrenceOrdinal: number;
}

export interface WorkshopOccurrenceProjection {
  readonly releaseId: string;
  readonly releaseNumber: number;
  readonly coversAllCurrentInstances: boolean;
  readonly assignments: readonly WorkshopOccurrenceAssignment[];
}

/**
 * Builds the DERIVED BOM/Engineering context for a released project (#781
 * review §5): items are expanded per physical instance — an item with
 * quantity N and N linked instances becomes N derived items of quantity 1,
 * each keyed by its furniture instance id and carrying the FROZEN workshop
 * occurrence ordinal. The persisted Project is never mutated; callers that
 * only want the live view pass an UNDEFINED projection (pre-release) and get
 * the items back unchanged. An EXISTING projection is always a frozen claim:
 * empty assignments, partial coverage, or unconsumed assignments all fail
 * closed (never a silent mix, never a silent pass-through).
 *
 * #781 FIX — ProjectItem.id is NEVER mutated; furnitureInstanceId is
 * transported as a separate field so the original quote-line identity is
 * preserved for downstream consumers (pricing, project persistence, etc.).
 *
 * #781 FIX — Dense ordinal validation: ordinals must be exactly 1..N with
 * no gaps, no duplicates, no missing. All assignments must be consumed.
 * Per-projectItem assignment count must match item.quantity exactly.
 */
export function applyFrozenWorkshopOccurrenceOrdinals(
  items: readonly ProjectItem[],
  projection: WorkshopOccurrenceProjection | undefined,
): readonly ProjectItem[] {
  // #781 micro-task #2B — undefined ALONE means pre-release (no frozen
  // context exists): live items pass through. An EXISTING projection is a
  // frozen claim and never degrades silently, even with zero assignments.
  if (projection === undefined) {
    return items;
  }
  // Validate coversAllCurrentInstances FIRST: a released-but-drifted context
  // fails closed even when it carries no assignments at all.
  if (!projection.coversAllCurrentInstances) {
    throw new ResolutionError(
      'La proyección de ocurrencias no cubre todas las instancias actuales: el contexto BOM no puede mezclar instancias congeladas y vivas',
      { releaseId: projection.releaseId },
    );
  }
  if (projection.assignments.length === 0) {
    // Degenerate frozen claim: a release context exists but projects no
    // occurrences. Vacuously consistent only over an empty project;
    // otherwise the frozen claim contradicts the live items → fail closed.
    if (items.length === 0) {
      return [];
    }
    throw new ResolutionError(
      'La proyección congelada no contiene ocurrencias pero el proyecto tiene ítems: el contexto BOM no puede ignorar la liberación en silencio',
      { releaseId: projection.releaseId, itemCount: items.length },
    );
  }
  // Validate ordinal integrity: integer >= 1, no duplicates, dense 1..N.
  validateFrozenWorkshopOccurrenceOrdinals(
    projection.assignments.map((assignment) => ({
      id: assignment.furnitureInstanceId,
      workshopOccurrenceOrdinal: assignment.workshopOccurrenceOrdinal,
    })),
  );
  // Validate dense 1..N (no gaps): ordinals must be exactly {1, 2, ..., N}.
  const ordinals = projection.assignments
    .map((a) => a.workshopOccurrenceOrdinal)
    .sort((a, b) => a - b);
  for (let i = 0; i < ordinals.length; i++) {
    if (ordinals[i] !== i + 1) {
      throw new ResolutionError(
        'Ordinal denso inválido: los ordinales de fabricación deben ser exactamente 1..N sin huecos',
        { expected: i + 1, actual: ordinals[i], total: ordinals.length },
      );
    }
  }
  // #781 micro-task #2 — physical identity guards (defense in depth: the TS
  // validation is autonomous and never trusts coversAllCurrentInstances
  // alone). Every assignment must carry a non-empty furnitureInstanceId and
  // projectItemId, and each physical identity may appear exactly once.
  const seenInstances = new Set<string>();
  for (const assignment of projection.assignments) {
    if (!assignment.furnitureInstanceId) {
      throw new ResolutionError(
        'Asignación de ocurrencia sin identidad física: furnitureInstanceId vacío',
        { releaseId: projection.releaseId },
      );
    }
    if (!assignment.projectItemId) {
      throw new ResolutionError(
        'Asignación de ocurrencia sin ítem de proyecto: projectItemId vacío (una unidad frozen sin link actual nunca puede aplicarse)',
        { furnitureInstanceId: assignment.furnitureInstanceId, releaseId: projection.releaseId },
      );
    }
    if (seenInstances.has(assignment.furnitureInstanceId)) {
      throw new ResolutionError(
        'Dos asignaciones comparten la misma identidad física: cada ocurrencia es única',
        { furnitureInstanceId: assignment.furnitureInstanceId, releaseId: projection.releaseId },
      );
    }
    seenInstances.add(assignment.furnitureInstanceId);
  }
  // Group assignments by projectItemId, validate per-item count == quantity.
  const byItem = new Map<string, WorkshopOccurrenceAssignment[]>();
  for (const assignment of projection.assignments) {
    const list = byItem.get(assignment.projectItemId) ?? [];
    list.push(assignment);
    byItem.set(assignment.projectItemId, list);
  }
  const derived: ProjectItem[] = [];
  const consumed = new Set<string>();
  for (const item of items) {
    const assignments = byItem.get(item.id);
    if (!assignments || assignments.length === 0) {
      throw new ResolutionError(
        'La liberación congelada no cubre este ítem del proyecto: el contexto BOM no puede mezclar ítems con y sin ordinal de fabricación',
        { projectItemId: item.id, releaseId: projection.releaseId },
      );
    }
    if (assignments.length !== item.quantity) {
      throw new ResolutionError(
        'El número de instancias congeladas para este ítem no coincide con su cantidad',
        {
          projectItemId: item.id,
          expectedQuantity: item.quantity,
          frozenAssignments: assignments.length,
          releaseId: projection.releaseId,
        },
      );
    }
    // Sort by ordinal to ensure deterministic order.
    assignments.sort((a, b) => a.workshopOccurrenceOrdinal - b.workshopOccurrenceOrdinal);
    // #781 FIX: ProjectItem.id is NEVER mutated. furnitureInstanceId is
    // transported as a separate field; workshopOccurrenceOrdinal stays separate.
    derived.push(
      ...assignments.map((assignment) => {
        consumed.add(assignment.furnitureInstanceId);
        return {
          ...item,
          furnitureInstanceId: assignment.furnitureInstanceId,
          quantity: 1,
          workshopOccurrenceOrdinal: assignment.workshopOccurrenceOrdinal,
        };
      }),
    );
  }
  // #781 micro-task #2 — 100% consumption: every frozen assignment must be
  // consumed exactly once by the derived BOM context. An assignment pointing
  // at an unknown/removed item (or any other drift) fails closed instead of
  // being silently ignored.
  if (consumed.size !== projection.assignments.length) {
    throw new ResolutionError(
      'La proyección congelada contiene ocurrencias que no corresponden a ningún ítem actual del proyecto: el contexto BOM no puede ignorarlas en silencio',
      {
        assigned: projection.assignments.length,
        consumed: consumed.size,
        releaseId: projection.releaseId,
      },
    );
  }
  return derived;
}

/** #781 — canonical part order inside one occurrence (see above). */

/**
 * #1061 — the unit ordinal behind each item's workshop IDs: the frozen
 * ordinal carried on the items when the walk is frozen (identical to the
 * release lane's frozen liberation order), else the 1-based traversal
 * position inside the canonical occurrence order. Partial contexts throw in
 * canonicalWorkshopOccurrences before this is ever read — never mixed.
 */
function workshopUnitOrdinals(items: readonly WorkshopOccurrenceOrdering[]): Map<string, number> {
  const ordered = canonicalWorkshopOccurrences(items);
  const positions = new Map<string, number>();
  ordered.forEach((entry, index) => {
    positions.set(entry.id, entry.workshopOccurrenceOrdinal ?? index + 1);
  });
  return positions;
}

export function canonicalWorkshopParts<T extends { readonly id: string }>(
  parts: readonly T[],
): T[] {
  return [...parts].sort((a, b) => a.id.localeCompare(b.id));
}

export function generateCutRowsWithLinks(
  project: BomProjectContext,
  catalog: Catalog,
): { rows: ProductionCutRow[]; links: CutRowPieceLink[] } {
  const sortable: SortableCutRow[] = [];
  const moduleCounts = new Map<string, number>();
  // #1061 — the live lane carries the workshop ID too: the frozen ordinal
  // when every item carries it (identical to the release lane's frozen
  // liberation order), else the 1-based position inside this canonical
  // walk. #995 K3-parity uses the live lane's workshopId for the
  // machine-file naming fallback contract.
  const unitPositions = workshopUnitOrdinals(project.items);
  let occurrenceIndex = 0;

  // #781 — canonical occurrence order (see canonicalWorkshopOccurrences).
  for (const item of canonicalWorkshopOccurrences(project.items)) {
    occurrenceIndex++;
    const unitOrdinal = unitPositions.get(item.id) ?? occurrenceIndex;
    if (!(item.quantity > 0)) {
      throw new ValidationError(
        `Project item quantity must be > 0 (got ${item.quantity})`,
        {
          projectId: project.id,
          projectItemId: item.id,
          field: 'quantity',
        },
      );
    }

    const module = findModule(catalog, item.moduleId);
    if (!module) {
      throw new ResolutionError(
        `Module not found for project item: ${item.moduleId}`,
        {
          projectId: project.id,
          projectItemId: item.id,
          moduleId: item.moduleId,
          field: 'moduleId',
        },
      );
    }

    const seenMod = (moduleCounts.get(module.code) ?? 0) + 1;
    moduleCounts.set(module.code, seenMod);
    const lineSuffix = seenMod === 1 ? undefined : `L${seenMod}`;

    const bom = resolveBom(
      module,
      effectiveOptionChoices(item.optionChoices, project.projectLevelChoices),
      catalog,
      item.measurePresetId,
      item.structureRevisionPin,
      baseContextForItem(project, item, catalog),
      item.customDims,
    );

    let partIdx = 0;
    // #781 — canonical part order: Pnn follows partId, never array order.
    for (const part of canonicalWorkshopParts(bom.boardParts)) {
      partIdx++;
      const material = findMaterial(catalog, part.materialId);
      if (!material) {
        throw new ResolutionError(
          `Material not found: ${part.materialId}`,
          {
            projectId: project.id,
            partId: part.id,
            materialId: part.materialId,
            field: 'materialId',
          },
        );
      }

      const edgeBits = edgeBinaryFlags(part.edges);
      const { partCode: cleanPartCode, labelRef } = resolveCleanPieceCode(
        module.code,
        part.code,
        partIdx,
        lineSuffix,
      );
      const description = formatOptimizerPartDescription(
        module.code,
        part.description,
        part.code,
      );
      const edgeBand = part.edgeBandId
        ? findEdgeBand(catalog, part.edgeBandId)
        : undefined;
      sortable.push({
        moduleCode: module.code,
        partCode: part.code ?? '',
        partId: part.id,
        description: part.description,
        part,
        row: {
          quantity: part.quantity * item.quantity,
          lengthMm: part.lengthMm,
          widthMm: part.widthMm,
          description,
          materialName: material.name,
          grain: part.grain,
          ...edgeBits,
          partName: part.description,
          partCode: cleanPartCode,
          moduleCode: module.code,
          labelRef,
          materialCode: material.code,
          thicknessMm: part.thicknessMm,
          edgeBandCode: edgeBand?.code,
          edgeBandName: edgeBand?.name,
          edgeBandThicknessMm: edgeBand?.thicknessMm,
          // #1061 — the live lane's workshop ID: frozen ordinal when frozen,
          // else the canonical walk position. The machine-name fallback
          // contract matches the release lane when frozen.
          workshopId: workshopPieceId(unitOrdinal, partIdx),
        },
      });
    }
  }

  // VAL-05
  if (sortable.length === 0) {
    throw new ValidationError('no hay piezas de tablero para exportar', {
      projectId: project.id,
      field: 'boardParts',
    });
  }

  sortable.sort((a, b) => {
    const byModule = a.moduleCode.localeCompare(b.moduleCode);
    if (byModule !== 0) return byModule;
    const byPartCode = a.partCode.localeCompare(b.partCode);
    if (byPartCode !== 0) return byPartCode;
    const byDescription = a.description.localeCompare(b.description);
    if (byDescription !== 0) return byDescription;
    return a.partId.localeCompare(b.partId);
  });

  return {
    rows: sortable.map((entry) => entry.row),
    links: sortable.map((entry) => ({
      partId: entry.partId,
      labelRef: entry.row.labelRef ?? entry.row.partCode ?? entry.partId,
      partCode: entry.row.partCode ?? '',
      moduleCode: entry.moduleCode,
      part: entry.part,
    })),
  };
}

export function generateCutRows(
  project: BomProjectContext,
  catalog: Catalog,
): ProductionCutRow[] {
  return generateCutRowsWithLinks(project, catalog).rows;
}

const EDGE_SIDE_ORDER = ['L1', 'L2', 'W1', 'W2'] as const;

/**
 * Human-readable edge-banding instruction for workshop labels (F046 / #96).
 * Uses Optimizer side codes L1/L2/W1/W2.
 */
export function formatEdgeBandingInstruction(
  sides: Readonly<{
    L1: boolean;
    L2: boolean;
    W1: boolean;
    W2: boolean;
  }>,
  edge?: Readonly<{
    code: string;
    name: string;
    thicknessMm?: number;
  }> | null,
): string {
  const enabled = EDGE_SIDE_ORDER.filter((s) => sides[s]);
  if (enabled.length === 0) {
    return 'Sin encintar';
  }

  let sidesText: string;
  if (enabled.length === 1) {
    sidesText = enabled[0]!;
  } else if (enabled.length === 2) {
    sidesText = `${enabled[0]} y ${enabled[1]}`;
  } else {
    sidesText = `${enabled.slice(0, -1).join(', ')} y ${enabled[enabled.length - 1]}`;
  }

  if (edge) {
    const thickness = edge.thicknessMm === undefined ? '' : ` ${edge.thicknessMm} mm`;
    const code = edge.code === edge.name ? '' : ` (${edge.code})`;
    return `Encintar ${sidesText} con ${edge.name}${thickness}${code}`;
  }
  return `Encintar ${sidesText} (definir canto)`;
}

interface SortablePieceLabel {
  readonly moduleCode: string;
  readonly partCode: string;
  readonly partId: string;
  readonly description: string;
  readonly label: PieceLabel;
}

/**
 * Build printable piece labels from resolved board parts (F046 / #96).
 * Never includes hardware. Quantity = part.quantity × item.quantity.
 * Sorted like cut rows (module code, part code, description).
 */
export function generatePieceLabels(
  project: Project,
  catalog: Catalog,
): PieceLabel[] {
  const sortable: SortablePieceLabel[] = [];
  const moduleCounts = new Map<string, number>();
  // #1061 — the label carries the same workshop ID the despiece computes
  // for this (unit, part): frozen whenever the walk is frozen.
  const unitPositions = workshopUnitOrdinals(project.items);
  let occurrenceIndex = 0;

  // #781 — canonical occurrence order (see canonicalWorkshopOccurrences).
  for (const item of canonicalWorkshopOccurrences(project.items)) {
    occurrenceIndex++;
    const unitOrdinal = unitPositions.get(item.id) ?? occurrenceIndex;
    if (!(item.quantity > 0)) {
      throw new ValidationError(
        `Project item quantity must be > 0 (got ${item.quantity})`,
        {
          projectId: project.id,
          projectItemId: item.id,
          field: 'quantity',
        },
      );
    }

    const module = findModule(catalog, item.moduleId);
    if (!module) {
      throw new ResolutionError(
        `Module not found for project item: ${item.moduleId}`,
        {
          projectId: project.id,
          projectItemId: item.id,
          moduleId: item.moduleId,
          field: 'moduleId',
        },
      );
    }

    const seenMod = (moduleCounts.get(module.code) ?? 0) + 1;
    moduleCounts.set(module.code, seenMod);
    const lineSuffix = seenMod === 1 ? undefined : `L${seenMod}`;

    const bom = resolveBom(
      module,
      effectiveOptionChoices(item.optionChoices, project.projectLevelChoices),
      catalog,
      item.measurePresetId,
      item.structureRevisionPin,
      baseContextForItem(project, item, catalog),
      item.customDims,
    );

    let partIdx = 0;
    // #781 — canonical part order: Pnn follows partId, never array order.
    for (const part of canonicalWorkshopParts(bom.boardParts)) {
      partIdx++;
      const material = findMaterial(catalog, part.materialId);
      if (!material) {
        throw new ResolutionError(
          `Material not found: ${part.materialId}`,
          {
            projectId: project.id,
            partId: part.id,
            materialId: part.materialId,
            field: 'materialId',
          },
        );
      }

      const flags = edgeBinaryFlags(part.edges);
      const sides = {
        L1: flags.L1 === 1,
        L2: flags.L2 === 1,
        W1: flags.W1 === 1,
        W2: flags.W2 === 1,
      };

      let edgeBandCode: string | undefined;
      let edgeBandName: string | undefined;
      let edgeForInstruction: {
        code: string;
        name: string;
        thicknessMm: number;
      } | null = null;

      if (part.edgeBandId) {
        const edge = findEdgeBand(catalog, part.edgeBandId);
        if (!edge) {
          throw new ResolutionError(
            `Edge band not found: ${part.edgeBandId}`,
            {
              projectId: project.id,
              partId: part.id,
              edgeBandId: part.edgeBandId,
              field: 'edgeBandId',
            },
          );
        }
        edgeBandCode = edge.code;
        edgeBandName = edge.name;
        edgeForInstruction = {
          code: edge.code,
          name: edge.name,
          thicknessMm: edge.thicknessMm,
        };
      }

      const { partCode: cleanPartCode } = resolveCleanPieceCode(
        module.code,
        part.code,
        partIdx,
        lineSuffix,
      );

      sortable.push({
        moduleCode: module.code,
        partCode: cleanPartCode,
        partId: part.id,
        description: part.description,
        label: {
          moduleCode: module.code,
          moduleName: module.name,
          partCode: cleanPartCode,
          description: part.description,
          quantity: part.quantity * item.quantity,
          lengthMm: part.lengthMm,
          widthMm: part.widthMm,
          thicknessMm: part.thicknessMm,
          grain: part.grain,
          materialCode: material.code,
          materialName: material.name,
          edgeBandCode,
          edgeBandName,
          edgeBandThicknessMm: edgeForInstruction?.thicknessMm,
          L1: sides.L1,
          L2: sides.L2,
          W1: sides.W1,
          W2: sides.W2,
          edgeBandingInstruction: formatEdgeBandingInstruction(
            sides,
            edgeForInstruction,
          ),
          workshopId: workshopPieceId(unitOrdinal, partIdx),
        },
      });
    }
  }

  if (sortable.length === 0) {
    throw new ValidationError('no hay piezas de tablero para etiquetar', {
      projectId: project.id,
      field: 'boardParts',
    });
  }

  sortable.sort((a, b) => {
    const byModule = a.moduleCode.localeCompare(b.moduleCode);
    if (byModule !== 0) return byModule;
    const byPartCode = a.partCode.localeCompare(b.partCode);
    if (byPartCode !== 0) return byPartCode;
    const byDescription = a.description.localeCompare(b.description);
    if (byDescription !== 0) return byDescription;
    return a.partId.localeCompare(b.partId);
  });

  return sortable.map((entry) => entry.label);
}
