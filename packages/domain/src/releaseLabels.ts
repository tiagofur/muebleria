/**
 * #682 — labels of one exact ProductionRelease.
 *
 * The server owns the frozen content (getProjectProductionReleaseLabels); this
 * module only turns it into the PieceLabel/ModuleLabel shapes the PDF, ZPL and
 * preview renderers already print. Workshop codes come from the same walk as
 * the cut plan and the machine files, so the three always agree. The current
 * catalog and project are never consulted: what the release did not freeze is
 * printed as its frozen code, never guessed.
 */

import { formatEdgeBandingInstruction, workshopPieceId } from './engine/cut';
import {
  iterateReleaseDemandPieces,
  iterateReleaseDemandUnits,
  type ReleaseCuttingDemandView,
} from './engineeringCuttingDemand';
import { ResolutionError } from './errors';
import type { ParsedPieceLabelScan } from './pieceLabelQr';
import { releaseAuthorityOf, type ReleaseAuthorityInput } from './releaseAuthority';
import { RELEASE_WORK_STATUS_LABELS_ES, stoppedReleaseWorkOf } from './releaseWork';
import type { LabelReleaseRef, ModuleLabel, PieceLabel, Project } from './types';

/** Structural view of the generated ReleaseLabels contract. */
export interface ReleaseLabelsContentView {
  readonly demand: ReleaseCuttingDemandView;
  readonly units: readonly ReleaseLabelUnitView[];
  readonly project_name?: string | null;
  readonly customer_name?: string | null;
}

export interface ReleaseLabelUnitView {
  readonly furniture_instance_id: string;
  readonly unit_id: string;
  readonly hardware_count: number;
  readonly pieces: readonly ReleaseLabelPieceView[];
  readonly project_item_id?: string | null;
  readonly space_name?: string | null;
  readonly wall_name?: string | null;
}

export interface ReleaseLabelPieceView {
  readonly part_id: string;
  readonly part_instance_ids: readonly string[];
  readonly cnc_required: boolean;
  readonly material_name?: string | null;
  readonly edge_band_name?: string | null;
  readonly edge_band_thickness_mm?: number | null;
}

const NO_CATALOG: ReadonlyMap<string, never> = new Map<string, never>();
const NO_CODE = 'Sin código en la liberación';

/** Older releases did not freeze the module code: its ordinal names it. */
function namedDemand(demand: ReleaseCuttingDemandView): ReleaseCuttingDemandView {
  return {
    ...demand,
    units: demand.units.map((unit) =>
      unit.frozenModuleCode?.trim()
        ? unit
        : { ...unit, frozenModuleCode: `M${unit.workshopOccurrenceOrdinal}` },
    ),
  };
}

function releaseRef(demand: ReleaseCuttingDemandView): LabelReleaseRef {
  return {
    releaseNumber: demand.releaseNumber,
    designRevisionNumber: demand.designRevisionNumber,
  };
}

function unitsByInstance(
  content: ReleaseLabelsContentView,
): (furnitureInstanceId: string) => ReleaseLabelUnitView {
  const units = new Map(content.units.map((unit) => [unit.furniture_instance_id, unit]));
  return (id) => {
    const unit = units.get(id);
    if (!unit) {
      throw new ResolutionError('Las etiquetas de la liberación llegaron incompletas.', {
        releaseId: content.demand.releaseId,
        field: 'units',
      });
    }
    return unit;
  };
}

/** Narrows a printed set to some quote lines; codes and numbering never move. */
export interface ReleaseLabelsScope {
  readonly itemIds?: ReadonlySet<string> | null;
}

function inScope(unit: ReleaseLabelUnitView, scope: ReleaseLabelsScope): boolean {
  return !scope.itemIds || scope.itemIds.has(unit.project_item_id ?? '');
}

/** One label per physical piece, each with its own identity. */
export function releasePieceLabels(
  content: ReleaseLabelsContentView,
  scope: ReleaseLabelsScope = {},
): PieceLabel[] {
  const release = releaseRef(content.demand);
  const unitOf = unitsByInstance(content);
  const labels: PieceLabel[] = [];
  for (const entry of iterateReleaseDemandPieces(namedDemand(content.demand), NO_CATALOG)) {
    const { piece } = entry;
    const unit = unitOf(entry.unit.furnitureInstanceId);
    if (!inScope(unit, scope)) continue;
    const frozen = unit.pieces.find(
      (candidate) => candidate.part_id === piece.partId,
    );
    if (!frozen || frozen.part_instance_ids.length !== piece.quantity) {
      throw new ResolutionError('Las etiquetas de la liberación llegaron incompletas.', {
        releaseId: content.demand.releaseId,
        partId: piece.partId,
        field: 'pieces',
      });
    }
    const sides = {
      L1: piece.l1 === 1,
      L2: piece.l2 === 1,
      W1: piece.w1 === 1,
      W2: piece.w2 === 1,
    };
    const materialName = frozen.material_name?.trim();
    const materialCode = piece.frozenMaterialCode?.trim() || materialName || NO_CODE;
    const edgeName = frozen.edge_band_name?.trim();
    const edgeCode = piece.edgeBandId
      ? piece.frozenEdgeBandCode?.trim() || edgeName || NO_CODE
      : undefined;
    const workshopId = workshopPieceId(entry.unit.workshopOccurrenceOrdinal, entry.partIdx);
    const shared: PieceLabel = {
      moduleCode: entry.moduleCode,
      moduleName: entry.unit.frozenModuleName?.trim() || entry.moduleCode,
      partCode: entry.cleanPartCode,
      description: piece.description,
      quantity: 1,
      lengthMm: piece.lengthMm,
      widthMm: piece.widthMm,
      thicknessMm: piece.thicknessMm,
      grain: piece.grain,
      materialCode,
      materialName: materialName || materialCode,
      edgeBandCode: edgeCode,
      edgeBandName: edgeName || edgeCode,
      edgeBandThicknessMm: frozen.edge_band_thickness_mm ?? undefined,
      ...sides,
      edgeBandingInstruction: formatEdgeBandingInstruction(
        sides,
        edgeCode
          ? {
              code: edgeCode,
              name: edgeName || edgeCode,
              thicknessMm: frozen.edge_band_thickness_mm ?? undefined,
            }
          : null,
      ),
      cncRequired: frozen.cnc_required,
      itemId: unit.project_item_id ?? undefined,
      release,
    };
    frozen.part_instance_ids.forEach((partInstanceId, index) => {
      labels.push({
        ...shared,
        partInstanceId,
        // #1850 E8: same `-C<n>` rule as the cut plan (copy 1 stays bare).
        workshopId: index > 0 ? `${workshopId}-C${index + 1}` : workshopId,
      });
    });
  }
  return labels;
}

/** One label per physical unit of the release. */
export function releaseModuleLabels(
  content: ReleaseLabelsContentView,
  projectId: string,
  scope: ReleaseLabelsScope = {},
): ModuleLabel[] {
  const release = releaseRef(content.demand);
  const unitOf = unitsByInstance(content);
  const perItem = new Map<string, number>();
  for (const unit of content.units) {
    const itemId = unit.project_item_id ?? '';
    perItem.set(itemId, (perItem.get(itemId) ?? 0) + 1);
  }
  const seenPerItem = new Map<string, number>();
  const labels: ModuleLabel[] = [];
  let packageIndex = 0;
  for (const entry of iterateReleaseDemandUnits(namedDemand(content.demand), NO_CATALOG)) {
    const { unit, moduleCode, lineSuffix } = entry;
    const frozen = unitOf(unit.furnitureInstanceId);
    const itemId = frozen.project_item_id ?? '';
    const unitIndex = (seenPerItem.get(itemId) ?? 0) + 1;
    seenPerItem.set(itemId, unitIndex);
    packageIndex += 1;
    if (!inScope(frozen, scope)) continue;
    const width = unit.frozenModuleWidthMm ?? null;
    const height = unit.frozenModuleHeightMm ?? null;
    const depth = unit.frozenModuleDepthMm ?? null;
    labels.push({
      itemId,
      moduleUnitId: frozen.unit_id,
      factoryCode: lineSuffix ? `${moduleCode}-${lineSuffix}` : moduleCode,
      moduleCode,
      moduleName: unit.frozenModuleName?.trim() || moduleCode,
      projectId,
      projectName: content.project_name?.trim() || 'Obra sin nombre en la liberación',
      customerName: content.customer_name?.trim() || undefined,
      packageIndex,
      totalPackages: content.units.length,
      unitIndex: itemId ? unitIndex : 1,
      unitQuantity: itemId ? (perItem.get(itemId) ?? 1) : 1,
      widthMm: width,
      heightMm: height,
      depthMm: depth,
      measuresLabel:
        width !== null && height !== null && depth !== null
          ? `${width}×${height}×${depth} mm`
          : 'Sin medidas',
      spaceName: frozen.space_name?.trim() || undefined,
      wallName: frozen.wall_name?.trim() || undefined,
      boardPartCount: unit.pieces.reduce((sum, piece) => sum + piece.quantity, 0),
      hardwareCount: frozen.hardware_count,
      release,
    });
  }
  return labels;
}

/** «Lib. #2 · Diseño R3 · CNC»: which exact release the label belongs to. */
export function labelLineage(
  label: Pick<PieceLabel, 'release' | 'cncRequired'>,
  separator = ' · ',
): string {
  if (!label.release) return '';
  return [
    `Lib. #${label.release.releaseNumber}`,
    `Diseño R${label.release.designRevisionNumber}`,
    label.cncRequired ? 'CNC' : '',
  ]
    .filter(Boolean)
    .join(separator);
}

/** Header suffix of a printed set: the exact release, or the legacy OP revision. */
export function labelSetOrigin(
  labels: readonly { readonly release?: LabelReleaseRef }[],
  revision?: string,
): string {
  const release = labels[0]?.release;
  if (release) return ` · Liberación #${release.releaseNumber}`;
  return revision ? ` · OP rev. ${revision}` : '';
}

/** Name and code, once when they are the same (older releases froze only the code). */
export function labelNameWithCode(name: string, code: string): string {
  return name === code ? code : `${name} (${code})`;
}

/**
 * Why a scanned release label must not move work of this obra; null when it
 * may, or when the label predates the releases. A quick notice for the screen:
 * the server keeps deciding every command.
 */
export function releaseLabelRefusal(
  parsed: ParsedPieceLabelScan | null,
  project: ReleaseAuthorityInput & Pick<Project, 'id' | 'releaseWork'>,
): string | null {
  if (!parsed || parsed.kind === 'plainCode' || parsed.version !== 3) return null;
  const { projectId, releaseNumber } = parsed.fields;
  if (projectId !== project.id) return 'Esta etiqueta es de otra obra.';
  const identity =
    parsed.kind === 'payload' ? parsed.fields.partInstanceId : parsed.fields.moduleUnitId;
  const authority = releaseAuthorityOf(project);
  if (!identity || !authority || identity.split(':')[0] !== authority.releaseId) {
    const current =
      authority?.releaseNumber !== undefined ? ` por la liberación #${authority.releaseNumber}` : '';
    return `Etiqueta de la liberación #${releaseNumber ?? '?'}, reemplazada${current}. No avances con ella: buscá la etiqueta vigente o consultá a producción.`;
  }
  const stopped = stoppedReleaseWorkOf(project);
  if (stopped && stopped.releaseId === authority.releaseId) {
    return `${RELEASE_WORK_STATUS_LABELS_ES[stopped.status]}: escanear la etiqueta no avanza nada.`;
  }
  return null;
}

/**
 * Quote line a release label belongs to, among those of the obra; null when
 * none does. It never guesses: without its line, the label only matches a code
 * that a single line has. `undefined` = a label from before the releases.
 */
export function releaseLabelItemId(
  parsed: ParsedPieceLabelScan | null,
  lines: readonly { readonly itemId: string; readonly moduleCode: string }[],
): string | null | undefined {
  if (!parsed || parsed.kind === 'plainCode' || parsed.version !== 3) return undefined;
  const { itemId, moduleCode } = parsed.fields;
  if (itemId) return lines.some((line) => line.itemId === itemId) ? itemId : null;
  const matches = new Set(
    lines.filter((line) => line.moduleCode === moduleCode).map((line) => line.itemId),
  );
  return matches.size === 1 ? [...matches][0]! : null;
}
