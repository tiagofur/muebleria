/**
 * #1673 PS-10 (ADR-0011) — the printable sheets of a plan scene as SVG
 * markup, rendered from the SAME primitives the screen draws
 * (`PlanDrawingContent`, `SideViewSvg`). Each sheet carries the standard scale
 * it was laid out for: text and margins are sized so they print at
 * PLAN_PRINT_TEXT_MM, and the PDF builder draws at exactly that scale.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import {
  PLAN_PRINT_TEXT_MM,
  planPrintScale,
  planSpaceViews,
  projectToPlan,
  type PlanDrawnSpace,
  type PlanSceneInput,
  type PlanSideView,
  type PlanSpaceViews,
  type PlanVariant,
} from '@granete/domain';
import { PlanDrawingContent } from './PlanDrawingContent';
import { SideViewSvg, sideViewMarginMm } from './PlanSideViews';

export type PlanPrintSheetKind = 'plan' | 'wall' | 'corner' | 'island';

export interface PlanPrintSheet {
  readonly sheetId: string;
  readonly kind: PlanPrintSheetKind;
  readonly spaceName: string;
  readonly title: string;
  /** Standard scale the sheet was laid out for (1:scale). */
  readonly scale: number;
  /** Root `<svg>` markup; its viewBox is in real mm. */
  readonly svg: string;
}

/** Distance of the outermost dimension chain from a wall face (mm), see DimensionChain. */
const CHAIN_GAP_MM = 260;

function planBounds(space: PlanDrawnSpace, views: PlanSpaceViews): { minX: number; minY: number; maxX: number; maxY: number } | null {
  const points = [
    ...space.walls.flatMap((w) => [w.start, w.end]),
    ...space.footprints.flatMap((f) => f.corners),
    ...views.islands.flatMap((i) => i.axes.map((a) => a.pointMm)),
  ];
  if (points.length === 0) return null;
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

function planSheet(space: PlanDrawnSpace, views: PlanSpaceViews, frontsLayer: 'simple' | 'full'): PlanPrintSheet | null {
  const bounds = planBounds(space, views);
  if (!bounds) return null;
  const rings = Math.max(1, ...space.walls.map((w) => w.chains.length));
  const thickness = Math.max(0, ...space.walls.map((w) => w.thicknessMm));
  const marginFor = (fontMm: number): number => thickness + CHAIN_GAP_MM * rings + fontMm * 3;
  const w = bounds.maxX - bounds.minX;
  const h = bounds.maxY - bounds.minY;
  // Lay out once with a first guess, then once more with the scale it gives.
  let scale = planPrintScale(w + 2 * marginFor(PLAN_PRINT_TEXT_MM * 50), h + 2 * marginFor(PLAN_PRINT_TEXT_MM * 50));
  scale = planPrintScale(w + 2 * marginFor(PLAN_PRINT_TEXT_MM * scale), h + 2 * marginFor(PLAN_PRINT_TEXT_MM * scale));
  const fontMm = PLAN_PRINT_TEXT_MM * scale;
  const margin = marginFor(fontMm);
  // SVG y is the plan y flipped (svgPoint).
  const viewBox = [bounds.minX - margin, -bounds.maxY - margin, w + 2 * margin, h + 2 * margin].map((v) => Math.round(v * 10) / 10).join(' ');
  const svg = renderToStaticMarkup(
    <svg xmlns="http://www.w3.org/2000/svg" viewBox={viewBox} data-scale={scale} data-sheet={`plan:${space.spaceId}`}>
      <PlanDrawingContent space={space} fontMm={fontMm} frontsLayer={frontsLayer} islands={views.islands} />
    </svg>,
  );
  return { sheetId: `plan:${space.spaceId}`, kind: 'plan', spaceName: space.name, title: `Planta · ${space.name}`, scale, svg };
}

function sideSheet(view: PlanSideView, kind: PlanPrintSheetKind, spaceName: string, title: string): PlanPrintSheet {
  const extentFor = (fontMm: number): [number, number] => {
    const margin = sideViewMarginMm(fontMm);
    return [Math.max(view.widthMm, 1) + 2 * margin, Math.max(view.heightMm, 1) + 2 * margin + fontMm * 2];
  };
  let scale = planPrintScale(...extentFor(PLAN_PRINT_TEXT_MM * 25));
  scale = planPrintScale(...extentFor(PLAN_PRINT_TEXT_MM * scale));
  const markup = renderToStaticMarkup(<SideViewSvg view={view} title={title} fontMm={PLAN_PRINT_TEXT_MM * scale} />);
  // The shared SVG + the print attributes the builder reads.
  const svg = markup.replace('<svg ', `<svg xmlns="http://www.w3.org/2000/svg" data-scale="${scale}" data-sheet="${view.viewId}" `);
  return { sheetId: view.viewId, kind, spaceName, title, scale, svg };
}

/**
 * Every printable sheet of the scene for a moment, ambient by ambient:
 * plan, wall elevations, corners, then each island's A–D views. A moment
 * that cannot show a draft returns no sheets (never a draft printed as
 * pinned).
 */
export function renderPlanPrintSheets(scene: PlanSceneInput, variant: PlanVariant, spaceId?: string): PlanPrintSheet[] {
  const drawing = projectToPlan(scene, variant);
  if (drawing.status !== 'ready') return [];
  const sheets: PlanPrintSheet[] = [];
  for (const space of drawing.spaces) {
    if (spaceId !== undefined && space.spaceId !== spaceId) continue;
    const views = planSpaceViews(scene, space.spaceId);
    const plan = planSheet(space, views, drawing.layers.fronts);
    if (plan) sheets.push(plan);
    for (const view of views.walls) sheets.push(sideSheet(view, 'wall', space.name, `Elevación · Muro ${view.wallId ?? ''}`));
    for (const view of views.corners) sheets.push(sideSheet(view, 'corner', space.name, `Esquina ${view.wallInId ?? ''} → ${view.wallOutId ?? ''}`));
    for (const view of views.islandViews) sheets.push(sideSheet(view, 'island', space.name, `Isla · Vista ${view.axis ?? ''}`));
  }
  return sheets;
}
