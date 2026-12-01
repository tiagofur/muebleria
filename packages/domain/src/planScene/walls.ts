/**
 * #1666 PS-3 — wall geometry shared by the plan and the Proyectar layout.
 * `chainWallSegments` is the single wall-chaining rule: each wall starts where
 * the previous one ends unless it declares its own origin (resolveWallFrames
 * delegates here).
 */
import type { PlanPoint, PlanSceneWallInput } from './types';

export interface ChainableWall {
  readonly lengthMm: number;
  readonly angleDeg: number;
  readonly originXMm?: number;
  readonly originYMm?: number;
}

export interface ChainedWallSegment {
  readonly lengthMm: number;
  readonly angleDeg: number;
  readonly originXMm: number;
  readonly originYMm: number;
  readonly endXMm: number;
  readonly endYMm: number;
}

export function chainWallSegments(walls: readonly ChainableWall[]): ChainedWallSegment[] {
  const out: ChainedWallSegment[] = [];
  let cursorX = 0;
  let cursorY = 0;
  for (const w of walls) {
    const lengthMm = Math.max(1, Math.round(w.lengthMm) || 1);
    const angleDeg = Number.isFinite(w.angleDeg) ? w.angleDeg : 0;
    const rad = (angleDeg * Math.PI) / 180;
    const originXMm = w.originXMm !== undefined && Number.isFinite(w.originXMm) ? w.originXMm : cursorX;
    const originYMm = w.originYMm !== undefined && Number.isFinite(w.originYMm) ? w.originYMm : cursorY;
    const endXMm = originXMm + Math.cos(rad) * lengthMm;
    const endYMm = originYMm + Math.sin(rad) * lengthMm;
    out.push({ lengthMm, angleDeg, originXMm, originYMm, endXMm, endYMm });
    cursorX = endXMm;
    cursorY = endYMm;
  }
  return out;
}

/** Length of a plan wall (start → end), mm. */
export function planWallLength(wall: Pick<PlanSceneWallInput, 'start' | 'end'>): number {
  return Math.hypot((wall.end[0] ?? 0) - (wall.start[0] ?? 0), (wall.end[1] ?? 0) - (wall.start[1] ?? 0));
}

/** Unit direction of a wall (start → end); [1, 0] for a degenerate wall. */
export function planWallDirection(wall: Pick<PlanSceneWallInput, 'start' | 'end'>): [number, number] {
  const length = planWallLength(wall);
  if (length <= 0) return [1, 0];
  return [((wall.end[0] ?? 0) - (wall.start[0] ?? 0)) / length, ((wall.end[1] ?? 0) - (wall.start[1] ?? 0)) / length];
}

/** Distance of a plan point along a wall from its start (projection), mm. */
export function offsetAlongWall(wall: Pick<PlanSceneWallInput, 'start' | 'end'>, point: PlanPoint): number {
  const [ux, uy] = planWallDirection(wall);
  return ((point[0] ?? 0) - (wall.start[0] ?? 0)) * ux + ((point[1] ?? 0) - (wall.start[1] ?? 0)) * uy;
}
