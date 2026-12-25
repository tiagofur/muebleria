/**
 * #1850 E3 — a saved cut plan only describes the CURRENT demand when every
 * piece it places matches the live cut rows (material, part, module,
 * finished measures and banded sides) with the same counts. A plan saved
 * before a measure, quantity or material changed must never travel next to
 * a despiece built from the new data.
 */

import type { ProductionCutRow } from '../types';
import type { CutPlan, CutPlanPlacedPiece } from './types';

function pieceKey(parts: {
  readonly materialCode?: string;
  readonly materialName: string;
  readonly moduleCode?: string;
  readonly lengthMm: number;
  readonly widthMm: number;
  readonly L1: 0 | 1;
  readonly L2: 0 | 1;
  readonly W1: 0 | 1;
  readonly W2: 0 | 1;
}): string {
  return [
    parts.materialCode || parts.materialName,
    // partCode is not compared: the optimizer names uncoded parts by their
    // cut sequence, so it is not a property of the demand row.
    parts.moduleCode ?? '',
    parts.lengthMm,
    parts.widthMm,
    `${parts.L1}${parts.L2}${parts.W1}${parts.W2}`,
  ].join('|');
}

function placedKey(piece: CutPlanPlacedPiece): string {
  return pieceKey({
    materialCode: piece.materialCode,
    materialName: piece.materialName,
    moduleCode: piece.moduleCode,
    lengthMm: piece.originalLengthMm,
    widthMm: piece.originalWidthMm,
    L1: piece.L1,
    L2: piece.L2,
    W1: piece.W1,
    W2: piece.W2,
  });
}

export function cutPlanMatchesCutRows(plan: CutPlan, rows: readonly ProductionCutRow[]): boolean {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = pieceKey(row);
    counts.set(key, (counts.get(key) ?? 0) + row.quantity);
  }
  for (const sheet of plan.sheets) {
    for (const piece of sheet.pieces) {
      const key = placedKey(piece);
      const left = counts.get(key);
      if (!left) return false;
      if (left === 1) counts.delete(key);
      else counts.set(key, left - 1);
    }
  }
  return counts.size === 0;
}
