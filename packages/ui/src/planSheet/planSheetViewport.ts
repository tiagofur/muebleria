/**
 * #1667 PS-4 — viewport of the plan sheet (zoom, pan, fit) in plan mm. Pure
 * presentation math; the plan's geometry comes from @granete/domain.
 * SVG y grows downwards, so plan points are drawn as (x, −y).
 */
import type { PlanBounds } from '@granete/domain';

export interface PlanViewport {
  /** Centre of the view in plan mm (plan orientation, y up). */
  readonly cx: number;
  readonly cy: number;
  /** Visible width in mm. */
  readonly widthMm: number;
}

export const PLAN_FIT_MARGIN_MM = 1300;
export const PLAN_MIN_WIDTH_MM = 400;
export const PLAN_MAX_WIDTH_MM = 60000;

export function fitViewport(bounds: PlanBounds, aspect: number): PlanViewport {
  const width = Math.max(bounds.maxX - bounds.minX, 1) + 2 * PLAN_FIT_MARGIN_MM;
  const height = Math.max(bounds.maxY - bounds.minY, 1) + 2 * PLAN_FIT_MARGIN_MM;
  const safeAspect = aspect > 0 ? aspect : 1.6;
  const widthMm = clampWidth(Math.max(width, height * safeAspect));
  return { cx: (bounds.minX + bounds.maxX) / 2, cy: (bounds.minY + bounds.maxY) / 2, widthMm };
}

function clampWidth(width: number): number {
  return Math.min(PLAN_MAX_WIDTH_MM, Math.max(PLAN_MIN_WIDTH_MM, width));
}

/** Zoom by a factor (> 1 acerca) keeping the centre. */
export function zoomViewport(view: PlanViewport, factor: number): PlanViewport {
  return { ...view, widthMm: clampWidth(view.widthMm / factor) };
}

/** Pan by a fraction of the visible width (dx/dy in plan orientation). */
export function panViewport(view: PlanViewport, dxMm: number, dyMm: number): PlanViewport {
  return { ...view, cx: view.cx + dxMm, cy: view.cy + dyMm };
}

/** SVG viewBox for a viewport and the container aspect (width / height). */
export function viewBoxOf(view: PlanViewport, aspect: number): { x: number; y: number; w: number; h: number } {
  const w = view.widthMm;
  const h = w / (aspect > 0 ? aspect : 1.6);
  return { x: view.cx - w / 2, y: -view.cy - h / 2, w, h };
}

/** Approximate printed scale 1:N for a viewport shown at a pixel width (96 dpi). */
export function approximateScale(view: PlanViewport, pixelWidth: number): number | null {
  if (!(pixelWidth > 0)) return null;
  const mmPerCssPixel = 25.4 / 96;
  const raw = view.widthMm / (pixelWidth * mmPerCssPixel);
  const steps = [10, 20, 25, 50, 75, 100, 150, 200, 250, 500, 1000];
  return steps.find((s) => s >= raw) ?? Math.round(raw);
}
