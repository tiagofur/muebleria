/**
 * Moves drilling from the FINISHED piece frame to the CUT contour (#1850 E6).
 *
 * Drilling patterns are measured on the finished piece. With `deductEdgeBand`
 * the board is cut smaller by the band on each banded side, so every hole has
 * to move by the band removed at its origin side.
 *
 * Which physical side L1/W1 is, relative to the drilling origin, is not
 * verified yet (owner decision 2026-12-24). When both opposite sides carry the
 * band the shift is the same either way; when only one does, the export stops
 * instead of guessing.
 */

import {
  ValidationError,
  type CutPlanPlacedPiece,
  type PartDrillingPattern,
} from '@granete/domain';

/** Numeric comparison only; this is not a machining clearance. */
export const FRAME_TOLERANCE_MM = 0.01;

function sameMeasure(a: number, b: number): boolean {
  return Math.abs(a - b) <= FRAME_TOLERANCE_MM;
}

function isMeasure(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

export type DrillingFrameResult =
  | { readonly kind: 'ready'; readonly pattern: PartDrillingPattern }
  | { readonly kind: 'side-unverified' };

/**
 * Returns the pattern expressed on the piece's unrotated cut contour. The
 * pattern comes back untouched when both frames already match.
 */
export function drillingOnCutContour(
  piece: CutPlanPlacedPiece,
  pattern: PartDrillingPattern,
  deductEdgeBand: boolean,
): DrillingFrameResult {
  const cutLength = piece.rotated ? piece.widthMm : piece.lengthMm;
  const cutWidth = piece.rotated ? piece.lengthMm : piece.widthMm;
  if (
    pattern.holes.length === 0 ||
    ![cutLength, cutWidth, pattern.lengthMm, pattern.widthMm].every(isMeasure) ||
    (sameMeasure(cutLength, pattern.lengthMm) && sameMeasure(cutWidth, pattern.widthMm))
  ) {
    return { kind: 'ready', pattern };
  }

  // Same rule as unrollRows (#1768): W1/W2 shorten the length, L1/L2 the width.
  const band = deductEdgeBand ? Math.max(0, piece.edgeBandThicknessMm ?? 0) : 0;
  const lengthSides = piece.W1 + piece.W2;
  const widthSides = piece.L1 + piece.L2;
  if (
    band === 0 ||
    !sameMeasure(cutLength + band * lengthSides, pattern.lengthMm) ||
    !sameMeasure(cutWidth + band * widthSides, pattern.widthMm)
  ) {
    throw new ValidationError('DXF drilling frame differs from placed cut contour', {
      pieceId: piece.id,
      patternKey: pattern.pieceCode,
      length: cutLength,
      width: cutWidth,
      patternLength: pattern.lengthMm,
      patternWidth: pattern.widthMm,
    });
  }
  if (lengthSides === 1 || widthSides === 1) return { kind: 'side-unverified' };

  const alongLength = lengthSides === 2 ? band : 0;
  const alongWidth = widthSides === 2 ? band : 0;
  return {
    kind: 'ready',
    pattern: {
      ...pattern,
      lengthMm: cutLength,
      widthMm: cutWidth,
      holes: pattern.holes.map((hole) => ({
        ...hole,
        // On left/right x is the thickness; on top/bottom y is the thickness.
        xMm: hole.face === 'left' || hole.face === 'right' ? hole.xMm : hole.xMm - alongWidth,
        yMm: hole.face === 'top' || hole.face === 'bottom' ? hole.yMm : hole.yMm - alongLength,
      })),
    },
  };
}
