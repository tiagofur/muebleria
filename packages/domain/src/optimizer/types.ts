/**
 * 2D Guillotine Cut Plan & Optimization Types.
 *
 * Designed for professional cabinetmaking workshops (manual table saws,
 * vertical panel saws, beam saws, and CNC machine post-processing).
 */

import type { CutStrategy, Grain, ProductionCutRow } from '../types';
import type { CutProgramAxis, CutProgramInput, CutProgramRect } from './cutProgram';

/**
 * Configurable trim (refilado) margins per side (mm).
 * Can be specified individually for each of the 4 borders:
 * - top / bottom (largo)
 * - left / right (ancho)
 */
export interface CutTrimMargins {
  /** Top edge trim (mm) — largo superior */
  readonly topMm: number;
  /** Bottom edge trim (mm) — largo inferior */
  readonly bottomMm: number;
  /** Left edge trim (mm) — ancho izquierdo */
  readonly leftMm: number;
  /** Right edge trim (mm) — ancho derecho */
  readonly rightMm: number;
}

export const DEFAULT_CUT_TRIM_MARGINS: CutTrimMargins = {
  topMm: 10,
  bottomMm: 10,
  leftMm: 10,
  rightMm: 10,
};

export const DEFAULT_SAW_KERF_MM = 4;
export const DEFAULT_MIN_REMNANT_LENGTH_MM = 600;
export const DEFAULT_MIN_REMNANT_WIDTH_MM = 400;

/**
 * Cutting strategy for a board sheet. Saw cutting is guillotine-only (straight
 * cuts spanning the board); CNC nesting places pieces freely, mixing large and
 * small parts on the same sheet. Defined in ../types (WorkshopSettings also
 * references it) and re-exported here so existing import paths keep working.
 */
export type { CutStrategy };

/** CNC nesting spacing between pieces: 6mm router bit + 2mm safety margin. */
export const DEFAULT_TOOL_SPACING_MM = 8;

export interface CutPlanConfig {
  /** Saw blade kerf thickness (mm) — espesor de disco de corte */
  readonly sawKerfMm: number;
  /** Refilado / trim margins around the raw board */
  readonly trim: CutTrimMargins;
  /**
   * Descontar grosor de cintilla / tapacanto en el corte en crudo (sobrecorte negativo).
   * - true (default en pegado manual o estándar): descuenta el grosor del canto en cada lado aplicado (L1, L2, W1, W2).
   * - false (máquina enchapadora con pre-fresado / tupi): la pieza se corta exactamente a la medida final.
   */
  readonly deductEdgeBand: boolean;
  /** Allow 90° rotation when grain is 0 (sin veta / libre) */
  readonly allowRotationNoGrain: boolean;
  /** Minimum dimension to consider a leftover piece as a useful remnant (retazo útil) */
  readonly minRemnantWidthMm: number;
  readonly minRemnantLengthMm: number;
  /** When true, prefers longitudinal strip cuts first (rip cuts along length) */
  readonly preferLongitudinalRips: boolean;
  /**
   * When true, every sheet must START with a longitudinal rip: only the
   * rip-first strategies compete (best-fit with Y-first splits and strip).
   * Set from the selected cutting output when its receiver only accepts
   * rip-first patterns (PTX CADmatic 4 r6, #1769). Absent keeps all three.
   */
  readonly requireLongitudinalRipFirst?: boolean;
  /**
   * Cutting strategy dispatch (default 'saw-guillotine'). 'cnc-nesting' packs
   * pieces with the MaxRects engine using tool spacing instead of saw kerf.
   */
  readonly cutStrategy?: CutStrategy;
  /** CNC nesting: spacing between pieces = tool diameter + safety (mm). */
  readonly toolSpacingMm?: number;
  /** Name of the optimization heuristic used */
  readonly heuristic?: 'guillotine-strip' | 'guillotine-best-fit' | 'guillotine-hybrid';
}

export const DEFAULT_CUT_PLAN_CONFIG: CutPlanConfig = {
  sawKerfMm: DEFAULT_SAW_KERF_MM,
  trim: DEFAULT_CUT_TRIM_MARGINS,
  deductEdgeBand: true,
  allowRotationNoGrain: true,
  minRemnantWidthMm: DEFAULT_MIN_REMNANT_WIDTH_MM,
  minRemnantLengthMm: DEFAULT_MIN_REMNANT_LENGTH_MM,
  preferLongitudinalRips: true,
  heuristic: 'guillotine-hybrid',
};

/**
 * A piece placed on a board in the cut plan.
 */
export interface CutPlanPlacedPiece {
  readonly id: string;
  readonly partCode: string;
  readonly partName: string;
  readonly moduleCode: string;
  readonly labelRef: string;
  /** #1061 — release-unique workshop ID projected from the source cut row;
   * absent on legacy/live plans that predate it. */
  readonly workshopId?: string;
  readonly materialName: string;
  readonly materialCode?: string;
  /** X coordinate on board (mm), relative to raw board corner */
  readonly xMm: number;
  /** Y coordinate on board (mm), relative to raw board corner */
  readonly yMm: number;
  /** Cut length along X (mm) */
  readonly lengthMm: number;
  /** Cut width along Y (mm) */
  readonly widthMm: number;
  /** Original piece length before rotation */
  readonly originalLengthMm: number;
  /** Original piece width before rotation */
  readonly originalWidthMm: number;
  readonly grain: Grain;
  readonly rotated: boolean;
  /** Edge banding flags for the 4 sides */
  readonly L1: 0 | 1;
  readonly L2: 0 | 1;
  readonly W1: 0 | 1;
  readonly W2: 0 | 1;
  readonly edgeBandCode?: string;
  readonly edgeBandName?: string;
  readonly edgeBandThicknessMm?: number;
  readonly thicknessMm?: number;
  /** Sheet index (0-based) */
  readonly sheetIndex: number;
  /** Strip / rip index within sheet */
  readonly stripIndex: number;
  /** Order in which this piece is cut */
  readonly cutSequenceNumber: number;
  /** Workshop status tracking */
  readonly status?: 'pending' | 'cut' | 'damaged';
}

/**
 * Leftover rectangular area on a sheet.
 */
export interface CutPlanRemnant {
  readonly id: string;
  readonly sheetIndex: number;
  readonly xMm: number;
  readonly yMm: number;
  readonly lengthMm: number;
  readonly widthMm: number;
  readonly areaM2: number;
  readonly materialName: string;
  readonly materialCode?: string;
  readonly isUseful: boolean;
}

/**
 * Step-by-step guillotine cutting instruction for manual saw operators.
 *
 * Generated authoritatively from the executed guillotine program (#650 PR 3),
 * preserving program cutId, parent region, relative measures (never absolute
 * board positions), kerf footprint, and expected piece references.
 */
export interface CutInstruction {
  readonly step: number;
  readonly phase: 1 | 2 | 3; // 1: Trim, 2: Rip strip, 3: Cross cut
  readonly cutType: 'trim' | 'rip' | 'cross';
  readonly description: string;
  /**
   * Cut line position (mm) from the parent region's near origin along the
   * axis — same value as cutOffsetMm when the program projection produced
   * this instruction. Kept as the historical field name.
   */
  readonly positionMm: number;
  /** Cut line extent across the parent region (mm). */
  readonly lengthMm: number;
  /** Program-local division identity. */
  readonly cutId?: string;
  /** Program-local active parent region identity. */
  readonly parentRegionId?: string;
  /** Division axis of advance ('x' | 'y'). */
  readonly axis?: CutProgramAxis;
  /**
   * Position of the cut line measured from the NEAR ORIGIN of the parent
   * region along the axis (mm). Local to the parent — never a global board
   * coordinate. For normal layouts it equals the kept extent; for
   * leadingBand passes it is the distance from the parent's origin to the
   * blade (e.g. trim:left with margin 10 cuts at offset 10, kept 2430).
   */
  readonly cutOffsetMm?: number;
  /**
   * Total amount removed from that edge by a trim pass (mm): parent extent
   * minus kept extent. Only meaningful when cutType is 'trim'.
   */
  readonly trimAmountMm?: number;
  /**
   * Kept extent along the axis from the parent origin (mm) — the size of the
   * region the pass keeps, NOT the cut line position. Compat alias of the
   * program's keptExtentMm; kept explicit so future consumers (PTX) never
   * mistake it for cutOffsetMm.
   */
  readonly relativeMeasureMm?: number;
  /** Nominal saw blade kerf (mm). */
  readonly kerfMm?: number;
  /** Nominal saw blade kerf (mm). */
  readonly nominalKerfMm?: number;
  /** Consumed kerf band extent from the parent (mm). */
  readonly consumedKerfMm?: number;
  /** True when the blade overhangs the parent. */
  readonly bladeExitsParent?: boolean;
  /** True for near-side trims with mirrored layout. */
  readonly leadingBand?: boolean;
  /** Piece identity reference if this pass directly isolates a piece. */
  readonly pieceRef?: string;
  readonly partCode?: string;
  readonly partName?: string;
  /** Active parent region geometry. */
  readonly parentRect?: CutProgramRect;
  /** Kept child region geometry. */
  readonly keptRect?: CutProgramRect;
  /** Solid remainder child region geometry (null if kerf-only / blade-exit). */
  readonly restRect?: CutProgramRect | null;
  /** Consumed kerf band geometry inside the parent. */
  readonly kerfBandRect?: CutProgramRect;
}

/**
 * A single board sheet in the cut plan.
 */
export interface CutPlanSheet {
  readonly sheetIndex: number;
  /** Engine that produced this sheet; persisted pre-F124 plans default to saw. */
  readonly strategy?: CutStrategy;
  readonly materialId?: string;
  readonly materialCode: string;
  readonly materialName: string;
  readonly sheetWidthMm: number;
  readonly sheetLengthMm: number;
  readonly thicknessMm?: number;
  readonly pieces: readonly CutPlanPlacedPiece[];
  readonly remnants: readonly CutPlanRemnant[];
  readonly instructions: readonly CutInstruction[];
  /** Sum of placed piece areas (m²) */
  readonly netPiecesAreaM2: number;
  /** Total sheet area (m²) */
  readonly grossSheetAreaM2: number;
  /** Usable leftover area (m²) for remnants >= threshold */
  readonly usableRemnantAreaM2: number;
  /** Pure scrap waste area (m²) */
  readonly wasteAreaM2: number;
  /** Waste percentage (0–100%) */
  readonly wastePercent: number;
  /** Material yield percentage (net area / gross area * 100) */
  readonly yieldPercent: number;
  /**
   * Guillotine cut program registered while packing (#650 PR 2). Serializable
   * CutProgramInput, validated with executeCutProgram at generation time for
   * accepted saw-guillotine candidates. Absent for legacy persisted plans and
   * cnc-nesting sheets; absence never means a verified program exists, and no
   * program may be derived retrospectively from stored piece coordinates.
   */
  readonly cutProgram?: CutProgramInput;
}

/**
 * Aggregate material summary for warehouse requisition.
 */
export interface CutPlanMaterialStat {
  readonly materialCode: string;
  readonly materialName: string;
  /** Exact full boards required by the 2D guillotine nesting */
  readonly sheetsNeeded: number;
  readonly piecesCount: number;
  readonly netAreaM2: number;
  readonly grossAreaM2: number;
  readonly wastePercent: number;
  readonly yieldPercent: number;
  readonly usefulRemnantsCount: number;
  readonly usefulRemnantsAreaM2: number;
}

/**
 * Global cut plan statistics.
 */
export interface CutPlanStats {
  readonly totalSheets: number;
  readonly totalPieces: number;
  readonly totalGrossAreaM2: number;
  readonly totalNetPiecesAreaM2: number;
  readonly totalUsefulRemnantsAreaM2: number;
  readonly totalWasteAreaM2: number;
  readonly globalWastePercent: number;
  readonly globalYieldPercent: number;
  readonly byMaterial: readonly CutPlanMaterialStat[];
}

/**
 * #739 — the exact frozen release base a plan was generated from. Present
 * only when the demand came from a ProductionRelease cutting-demand
 * projection; changing the release (or its manufacturing fingerprint)
 * invalidates the plan instead of retargeting it.
 */
export interface CutPlanReleaseBase {
  readonly releaseId: string;
  readonly releaseNumber: number;
  readonly designRevisionId: string;
  readonly designRevisionNumber: number;
  readonly manufacturingFingerprint: string;
}

/**
 * Complete immutable Cut Plan data model.
 */
export interface CutPlan {
  readonly id: string;
  readonly projectId: string;
  readonly projectName?: string;
  readonly generatedAt: string; // ISO
  readonly version: number;
  readonly isFrozen: boolean;
  readonly config: CutPlanConfig;
  readonly sheets: readonly CutPlanSheet[];
  readonly stats: CutPlanStats;
  readonly usefulRemnants: readonly CutPlanRemnant[];
  /** #739 — frozen release pin; see CutPlanReleaseBase. */
  readonly releaseBase?: CutPlanReleaseBase;
}
