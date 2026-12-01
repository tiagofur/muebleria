/**
 * #1673 PS-10 (ADR-0011) — the print rule of a plan sheet, shared by the
 * renderer (which sizes text and margins for the chosen scale) and the PDF
 * builder (which draws at exactly that scale): A4 landscape with a fixed
 * drawing area above the title block, and the standard architectural scales.
 */

/** Drawing area of a sheet on paper, mm (A4 landscape minus margins and title block). */
export const PLAN_PRINT_AREA_MM = { widthMm: 273, heightMm: 150 } as const;

/** Standard scales, finest first (1:n). */
export const PLAN_PRINT_SCALES = [10, 20, 25, 50, 75, 100, 125, 150, 200, 250, 500, 1000] as const;

/** Printed text height on paper (mm) the renderer targets. */
export const PLAN_PRINT_TEXT_MM = 2.2;

/**
 * The finest standard scale at which a drawing of `widthMm × heightMm` (real
 * mm, margins included) fits the print area. Larger than every scale → the
 * coarsest one (the builder still fits it, marked as such).
 */
export function planPrintScale(widthMm: number, heightMm: number): number {
  for (const scale of PLAN_PRINT_SCALES) {
    if (widthMm / scale <= PLAN_PRINT_AREA_MM.widthMm && heightMm / scale <= PLAN_PRINT_AREA_MM.heightMm) return scale;
  }
  return 1000;
}
