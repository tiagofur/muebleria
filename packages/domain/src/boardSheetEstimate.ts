/**
 * Heuristic board sheet count from material usage (#135).
 * Not nesting — estimate only for workshop planning.
 */

import type { MaterialBoard, MaterialUsageRow } from './types';

export type BoardSheetEstimate = {
  readonly materialId: string;
  readonly code: string;
  readonly name: string;
  /** Net board area from BOM (m²). */
  readonly areaM2: number;
  /** Sheet size from catalog (mm). */
  readonly sheetWidthMm: number;
  readonly sheetLengthMm: number;
  /** Useful area of one sheet (m²), raw (no waste). */
  readonly sheetAreaM2: number;
  /** Waste % from material catalog. */
  readonly wastePercent: number;
  /**
   * Estimated sheets: ceil(areaM2 * (1 + waste/100) / sheetAreaM2).
   * Minimum 1 when areaM2 > 0. `null` when the catalog has no board format for
   * the material (#1852): the quantity is unknown, not zero.
   */
  readonly estimatedSheets: number | null;
};

/** An estimate with a known sheet count. */
export type KnownBoardSheetEstimate = BoardSheetEstimate & { readonly estimatedSheets: number };

export function hasSheetCount(sheet: BoardSheetEstimate): sheet is KnownBoardSheetEstimate {
  return sheet.estimatedSheets !== null;
}

/** The one sentence every surface shows for a material without a board format. */
export function missingSheetFormatMessage(sheets: readonly Pick<BoardSheetEstimate, 'code' | 'name'>[]): string {
  const names = sheets.map((sheet) => `${sheet.code} · ${sheet.name}`).join(', ');
  return `No se pueden calcular los tableros de ${names}: falta el formato (ancho y largo) en el catálogo.`;
}

/**
 * Estimate full sheets needed per material from aggregated m² usage.
 * Uses catalog board width × length as one sheet; applies material waste %.
 *
 * @param wastePercentOverride — PROD-4.3 what-if: when set (0–100), replaces
 *   each material's catalog waste for estimation only (does not mutate catalog).
 */
export function estimateBoardSheets(
  materials: readonly MaterialUsageRow[],
  catalogMaterials: readonly MaterialBoard[],
  wastePercentOverride?: number | null,
): BoardSheetEstimate[] {
  const byId = new Map(catalogMaterials.map((m) => [m.id, m]));
  const out: BoardSheetEstimate[] = [];
  const override =
    wastePercentOverride != null && Number.isFinite(wastePercentOverride)
      ? Math.min(100, Math.max(0, wastePercentOverride))
      : null;

  for (const row of materials) {
    if (!(row.areaM2 > 0)) continue;
    const mat = byId.get(row.materialId);
    const sheetWidthMm = mat && mat.widthMm > 0 ? mat.widthMm : 0;
    const sheetLengthMm = mat && mat.lengthMm > 0 ? mat.lengthMm : 0;
    const sheetAreaM2 =
      sheetWidthMm > 0 && sheetLengthMm > 0
        ? (sheetWidthMm * sheetLengthMm) / 1_000_000
        : 0;
    const wastePercent =
      override != null ? override : (mat?.wastePercent ?? 0);
    let estimatedSheets: number | null = null;
    if (sheetAreaM2 > 0) {
      const withWaste = row.areaM2 * (1 + Math.max(0, wastePercent) / 100);
      estimatedSheets = Math.max(1, Math.ceil(withWaste / sheetAreaM2 - 1e-12));
    }

    out.push({
      materialId: row.materialId,
      code: row.code,
      name: row.name,
      areaM2: row.areaM2,
      sheetWidthMm,
      sheetLengthMm,
      sheetAreaM2,
      wastePercent,
      estimatedSheets,
    });
  }

  return out.sort((a, b) => a.code.localeCompare(b.code, 'es'));
}
