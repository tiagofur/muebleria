/**
 * [CUTS] rows of the generic PTX export (#1850 E4).
 *
 * The rows come from the cut program the optimizer validated. Rebuilding them
 * from piece coordinates put a rip through a placed piece on best-fit-v
 * layouts, so coordinates are only accepted for sheets WITHOUT a program and
 * only when the strip reading is proven to respect every placed piece.
 */

import {
  executeCutProgram,
  ValidationError,
  type CutPlanPlacedPiece,
  type CutPlanSheet,
  type CutProgramRect,
  type CutProgramTraceDivision,
} from '@granete/domain';

/** One [CUTS] row, before number formatting. */
export interface PtxPlanCut {
  /** 0 for trims; from 1, one level per change of cutting direction. */
  readonly phase: number;
  readonly type: string;
  /** Absolute board coordinate of the kept edge along the cut axis (mm). */
  readonly positionMm: number;
  readonly lengthMm: number;
  readonly pieceRef: string;
}

/** Decimal-representation noise only; not a machining clearance. */
const NOISE_MM = 0.001;

function pieceLabel(piece: CutPlanPlacedPiece): string {
  return piece.partCode || piece.id;
}

function trimType(division: CutProgramTraceDivision): string {
  if (division.axis === 'x') return division.leadingBand ? 'TRIM_LEFT' : 'TRIM_RIGHT';
  return division.leadingBand ? 'TRIM_BOTTOM' : 'TRIM_TOP';
}

function keptEdge(division: CutProgramTraceDivision): number {
  const rect: CutProgramRect = division.keptRect;
  const start = division.axis === 'x' ? rect.xMm : rect.yMm;
  const extent = division.axis === 'x' ? rect.lengthMm : rect.widthMm;
  return division.leadingBand ? start : start + extent;
}

/** Projects the validated program, in execution order. */
export function cutsFromProgram(sheet: CutPlanSheet): PtxPlanCut[] {
  const trace = executeCutProgram(sheet.cutProgram!);
  const pieces = new Map(sheet.pieces.map((piece) => [piece.id, piece]));
  const refByRegion = new Map<string, string>();
  for (const terminal of trace.terminals) {
    if (terminal.kind !== 'piece') continue;
    const piece = pieces.get(terminal.pieceRef ?? '');
    if (!piece) {
      throw new ValidationError(
        `El programa de corte del tablero ${sheet.sheetIndex + 1} no corresponde con sus piezas. Regenerá el plan de corte.`,
        { code: 'ptx_export.program_piece_mismatch', pieceRef: terminal.pieceRef },
      );
    }
    refByRegion.set(terminal.regionId, pieceLabel(piece));
  }
  if (refByRegion.size !== sheet.pieces.length) {
    throw new ValidationError(
      `El programa de corte del tablero ${sheet.sheetIndex + 1} no cubre todas sus piezas. Regenerá el plan de corte.`,
      { code: 'ptx_export.program_piece_mismatch', sheetIndex: sheet.sheetIndex },
    );
  }

  const levels = new Map<string, { axis: 'x' | 'y' | null; level: number }>();
  let strips = 0;
  return trace.divisions.map((division) => {
    const parent = levels.get(division.parentRegionId) ?? { axis: null, level: 0 };
    const lengthMm =
      division.axis === 'x' ? division.parentRect.widthMm : division.parentRect.lengthMm;
    const positionMm = keptEdge(division);
    if (division.trim) {
      return { phase: 0, type: trimType(division), positionMm, lengthMm, pieceRef: '' };
    }
    const level = parent.axis === division.axis ? parent.level : parent.level + 1;
    for (const regionId of [division.keptRegionId, division.restRegionId]) {
      if (regionId) levels.set(regionId, { axis: division.axis, level });
    }
    const produced = [division.keptRegionId, division.restRegionId]
      .map((regionId) => (regionId ? refByRegion.get(regionId) : undefined))
      .filter((ref): ref is string => ref !== undefined)
      .join(' + ');
    if (division.axis === 'x') {
      return { phase: level, type: 'CROSS_CUT', positionMm, lengthMm, pieceRef: produced };
    }
    if (level > 1) {
      return { phase: level, type: 'RIP_CUT', positionMm, lengthMm, pieceRef: produced };
    }
    strips += 1;
    return {
      phase: level,
      type: `RIP_STRIP_${strips}`,
      positionMm,
      lengthMm,
      pieceRef: produced || `STRIP_${strips}`,
    };
  });
}

function notRepresentable(sheet: CutPlanSheet): never {
  throw new ValidationError(
    `El tablero ${sheet.sheetIndex + 1} (${sheet.materialName}) no se puede cortar por tiras sin atravesar piezas. Regenerá el plan de corte antes de exportar.`,
    { code: 'ptx_export.cuts_not_representable', sheetIndex: sheet.sheetIndex },
  );
}

/**
 * Historical strip reading for sheets saved without a program. Refuses any
 * layout where a rip or crosscut, blade included, would touch a placed piece.
 */
export function cutsFromVerifiedStrips(
  sheet: CutPlanSheet,
  trim: { topMm: number; bottomMm: number; leftMm: number; rightMm: number },
  kerfMm: number,
): PtxPlanCut[] {
  if (sheet.strategy === 'cnc-nesting') notRepresentable(sheet);
  const { sheetLengthMm: length, sheetWidthMm: width } = sheet;
  const cuts: PtxPlanCut[] = [];
  const pushTrim = (type: string, margin: number, positionMm: number, lengthMm: number) => {
    if (margin > 0) cuts.push({ phase: 0, type, positionMm, lengthMm, pieceRef: '' });
  };
  pushTrim('TRIM_BOTTOM', trim.bottomMm, trim.bottomMm, length);
  pushTrim('TRIM_LEFT', trim.leftMm, trim.leftMm, width);
  pushTrim('TRIM_TOP', trim.topMm, width - trim.topMm, length);
  pushTrim('TRIM_RIGHT', trim.rightMm, length - trim.rightMm, width);

  const rows = [...new Set(sheet.pieces.map((piece) => piece.yMm))].sort((a, b) => a - b);
  let nextFreeY = -Infinity;
  rows.forEach((y, index) => {
    if (y < nextFreeY - NOISE_MM) notRepresentable(sheet);
    const strip = sheet.pieces
      .filter((piece) => piece.yMm === y)
      .sort((a, b) => a.xMm - b.xMm);
    const ripAt = y + Math.max(...strip.map((piece) => piece.widthMm));
    nextFreeY = ripAt + kerfMm;
    cuts.push({
      phase: 1,
      type: `RIP_STRIP_${index + 1}`,
      positionMm: ripAt,
      lengthMm: length,
      pieceRef: `STRIP_${index + 1}`,
    });
    let nextFreeX = -Infinity;
    for (const piece of strip) {
      if (piece.xMm < nextFreeX - NOISE_MM) notRepresentable(sheet);
      nextFreeX = piece.xMm + piece.lengthMm + kerfMm;
      cuts.push({
        phase: 2,
        type: 'CROSS_CUT',
        positionMm: piece.xMm + piece.lengthMm,
        lengthMm: piece.widthMm,
        pieceRef: pieceLabel(piece),
      });
    }
  });
  for (const remnant of sheet.remnants) {
    if (!remnant.isUseful) continue;
    cuts.push({
      phase: 2,
      type: 'REMNANT_USEFUL',
      positionMm: remnant.xMm + remnant.lengthMm,
      lengthMm: remnant.widthMm,
      pieceRef: `REM_${remnant.lengthMm.toFixed(1)}x${remnant.widthMm.toFixed(1)}`,
    });
  }
  return cuts;
}
