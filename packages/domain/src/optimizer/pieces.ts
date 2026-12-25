/**
 * Shared piece unrolling and placement plumbing for cut plan optimizers
 * (guillotine saw + CNC nesting).
 */

import { ValidationError } from '../errors';
import type { ProductionCutRow } from '../types';
import type { CutProgramInput } from './cutProgram';
import type {
  CutInstruction,
  CutPlanConfig,
  CutPlanPlacedPiece,
  CutPlanRemnant,
  CutStrategy,
} from './types';

export interface PieceToPlace {
  originalRow: ProductionCutRow;
  indexInUnrolled: number;
  length: number;
  width: number;
  grain: 0 | 1;
  id: string;
  /**
   * #781 — per-placement workshop label. Same as the row's clean labelRef for
   * single-copy rows; copies 2..N of a row with quantity > 1 get the `-C<n>`
   * suffix so every physical piece keeps a unique manufacturing code (one
   * PARTS_REQ row per piece; CNC files key per piece). Copy 1 stays bare to
   * match what the app displays for the row. Optional: unrollRows always sets
   * it; hand-built candidates fall back to the row's labelRef/id.
   */
  labelRef?: string;
  /**
   * #1061 — per-placement workshop ID: the row's workshopId, with the SAME
   * `-C<n>` disambiguation as labelRef for copies 2..N. Set by unrollRows
   * when the row carries one; absent on legacy rows.
   */
  workshopId?: string;
}

export interface PlacementResult {
  pieces: CutPlanPlacedPiece[];
  remnants: CutPlanRemnant[];
  instructions: CutInstruction[];
  sheetIndex: number;
  sheetWidthMm: number;
  sheetLengthMm: number;
  materialCode: string;
  materialName: string;
  thicknessMm?: number;
  strategy?: CutStrategy;
  /**
   * Guillotine cut program registered while packing (saw strategies only,
   * #650 PR 2). Serializable CutProgramInput, validated with
   * executeCutProgram before a candidate is accepted. Absent for cnc-nesting
   * results and legacy placements; absence never means a verified program
   * exists.
   */
  cutProgram?: CutProgramInput;
}

/**
 * Shared useful-remnant (retazo útil) rule for both engines: big enough on
 * both axes (either orientation) and at least 0.24 m² of usable area.
 */
export function isUsefulRemnant(lengthMm: number, widthMm: number, config: CutPlanConfig): boolean {
  return (
    ((lengthMm >= config.minRemnantLengthMm && widthMm >= config.minRemnantWidthMm) ||
      (lengthMm >= config.minRemnantWidthMm && widthMm >= config.minRemnantLengthMm)) &&
    (lengthMm * widthMm) / 1_000_000 >= 0.24
  );
}

export function unrollRows(
  rows: readonly ProductionCutRow[],
  deductEdgeBand = true,
  /**
   * #1850 E5: pieces already numbered by earlier materials of the same plan,
   * so ids stay unique across the whole plan (`LAT-1` of two materials
   * collided and blocked the unified PTX).
   */
  seqBase = 0,
): PieceToPlace[] {
  const result: PieceToPlace[] = [];
  let seq = seqBase;
  for (const row of rows) {
    // #1850 E9: a non-positive quantity is a broken demand, not one piece.
    if (!(row.quantity > 0) || !Number.isInteger(row.quantity)) {
      throw new ValidationError(
        `La fila de corte ${row.partCode || row.description || row.materialName} tiene una cantidad inválida (${row.quantity}).`,
        { code: 'cut_plan.invalid_quantity', quantity: row.quantity },
      );
    }
    const qty = row.quantity;
    const edgeThick = Math.max(0, row.edgeBandThicknessMm ?? 0);

    // Si deductEdgeBand es true (pegado manual / sin pre-fresado), descontar el espesor
    // de cintilla en cada lado que tenga tapacanto. Si es false (máquina con
    // pre-fresado / tupi), la medida de corte es exactamente la final.
    // L1/L2 son los cantos LARGOS (corren a lo largo del largo): su espesor se
    // suma al ANCHO terminado, así que se descuenta del ancho. W1/W2 corren a
    // lo largo del ancho y se descuentan del largo (#1768).
    const l1Deduct = deductEdgeBand && row.L1 ? edgeThick : 0;
    const l2Deduct = deductEdgeBand && row.L2 ? edgeThick : 0;
    const w1Deduct = deductEdgeBand && row.W1 ? edgeThick : 0;
    const w2Deduct = deductEdgeBand && row.W2 ? edgeThick : 0;

    const rawLength = Math.max(1, row.lengthMm - w1Deduct - w2Deduct);
    const rawWidth = Math.max(1, row.widthMm - l1Deduct - l2Deduct);

    for (let i = 0; i < qty; i++) {
      seq++;
      const rowLabel = row.labelRef?.trim() || '';
      const rowWorkshop = row.workshopId?.trim() || '';
      result.push({
        originalRow: row,
        indexInUnrolled: seq,
        length: rawLength,
        width: rawWidth,
        grain: row.grain,
        id: `${row.partCode || 'P'}-${seq}`,
        labelRef:
          rowLabel !== '' && qty > 1 && i > 0 ? `${rowLabel}-C${i + 1}` : rowLabel,
        workshopId:
          rowWorkshop !== '' && qty > 1 && i > 0 ? `${rowWorkshop}-C${i + 1}` : rowWorkshop || undefined,
      });
    }
  }
  return result;
}
