/**
 * #1666 PS-3 (ADR-0011) — the plan domain: pure presentation derived from the
 * generated `PlanScene` (no React, no resolve, no pricing). Consumed by
 * `<PlanSheet>` (PS-4) and the elevation/PDF exports.
 */
export type * from './types';
export { chainWallSegments, offsetAlongWall, planWallDirection, planWallLength, type ChainableWall, type ChainedWallSegment } from './walls';
export { chainSumMm, dimensionChains, type DimensionChain, type DimensionChainKind, type DimensionSegment, type DimensionSegmentKind } from './dimensions';
export { layerSet, type PlanLayerSet } from './layers';
export { elevationBottomZ, elevationOf, orderElevationUnits, type PlanElevationOpening, type PlanElevationUnit, type PlanWallElevation } from './elevation';
export { footprintCorners, projectToPlan, type PlanBounds, type PlanDrawing, type PlanDrawnFootprint, type PlanDrawnOpening, type PlanDrawnSpace, type PlanDrawnUtility, type PlanDrawnWall } from './project';
export {
  CORNER_REACH_MM,
  ISLAND_CONTACT_MM,
  ISLAND_MARKER_GAP_MM,
  planSpaceViews,
  type PlanIsland,
  type PlanIslandAxis,
  type PlanIslandAxisMarker,
  type PlanSideView,
  type PlanSideViewFacing,
  type PlanSideViewFront,
  type PlanSideViewOpening,
  type PlanSideViewUnit,
  type PlanSpaceViews,
} from './views';
export { PLAN_PRINT_AREA_MM, PLAN_PRINT_SCALES, PLAN_PRINT_TEXT_MM, planPrintScale } from './print';
