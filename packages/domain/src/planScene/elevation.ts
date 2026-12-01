/**
 * #1666 PS-3 — elevation rules: the bottom of a unit and the order of units
 * on a wall (shared with productionElevations), and `elevationOf`, the
 * frontal view of one wall of a plan scene.
 */
import type { PlanSceneFrontInput, PlanSceneInput } from './types';
import { offsetAlongWall, planWallLength } from './walls';

/** Bottom Z of a unit: wall cabinets hang at the plan's height, floor/tall units stand on their plinth. */
export function elevationBottomZ(elevation: 'floor' | 'wall' | 'tall', baseClearanceMm: number, wallCabinetZMm: number): number {
  return elevation === 'wall' ? wallCabinetZMm : baseClearanceMm;
}

/** Units of a wall sorted along it (then by instance), the order every sheet uses. */
export function orderElevationUnits<T extends { readonly offsetMm: number; readonly instanceIndex: number }>(units: T[]): T[] {
  return units.sort((a, b) => a.offsetMm - b.offsetMm || a.instanceIndex - b.instanceIndex);
}

export interface PlanElevationUnit {
  readonly furnitureInstanceId: string;
  readonly label: string;
  readonly commercialCode: string;
  readonly offsetMm: number;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly bottomZMm: number;
  readonly elevation: 'floor' | 'wall' | 'tall';
  /** Server-resolved front leaves, in the unit frame (#1671 PS-8). */
  readonly fronts: readonly PlanSceneFrontInput[];
  readonly plinthMm: number | null;
}

export interface PlanElevationOpening {
  readonly openingId: string;
  readonly kind: 'window' | 'door' | 'pass';
  readonly offsetMm: number;
  readonly widthMm: number;
  readonly sillMm: number;
  readonly heightMm: number;
}

export interface PlanWallElevation {
  readonly spaceId: string;
  readonly wallId: string;
  readonly lengthMm: number;
  readonly heightMm: number;
  readonly units: readonly PlanElevationUnit[];
  readonly openings: readonly PlanElevationOpening[];
}

/** The frontal view of one wall: its units (by offset) and openings. Null when the wall does not exist. */
export function elevationOf(scene: PlanSceneInput, spaceId: string, wallId: string): PlanWallElevation | null {
  const space = scene.roomGeometry.spaces.find((s) => s.spaceId === spaceId);
  const wall = space?.walls.find((w) => w.wallId === wallId);
  if (!space || !wall) return null;
  const units = scene.furniture
    .filter((f) => f.spaceId === spaceId && f.placement === 'wall' && f.wallId === wallId)
    .map((f, instanceIndex) => ({
      furnitureInstanceId: f.furnitureInstanceId,
      label: f.label,
      commercialCode: f.commercialCode,
      offsetMm: offsetAlongWall(wall, f.transform.translationMm),
      widthMm: f.footprintMm.widthMm,
      heightMm: f.footprintMm.heightMm,
      bottomZMm: f.transform.translationMm[2] ?? 0,
      elevation: f.elevation,
      fronts: f.fronts ?? [],
      plinthMm: f.plinthMm ?? null,
      instanceIndex,
    }));
  return {
    spaceId,
    wallId,
    lengthMm: planWallLength(wall),
    heightMm: wall.heightMm,
    units: orderElevationUnits(units).map(({ instanceIndex: _index, ...unit }) => unit),
    openings: space.openings
      .filter((o) => o.wallId === wallId)
      .map((o) => ({ openingId: o.openingId, kind: o.kind, offsetMm: o.offsetMm, widthMm: o.widthMm, sillMm: o.sillMm, heightMm: o.heightMm }))
      .sort((a, b) => a.offsetMm - b.offsetMm),
  };
}
