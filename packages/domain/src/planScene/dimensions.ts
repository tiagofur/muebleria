/**
 * #1666 PS-3 — dimension chains of a wall. Every chain covers the wall from
 * 0 to its length with consecutive segments (modules or openings and the gaps
 * between them), so a chain always adds up to the wall length exactly: the
 * segments are differences of one ordered list of boundaries.
 */
import type { PlanSceneInput, PlanSceneWallInput } from './types';
import { offsetAlongWall, planWallLength } from './walls';

export type DimensionSegmentKind = 'module' | 'opening' | 'gap';

export interface DimensionSegment {
  readonly kind: DimensionSegmentKind;
  readonly fromMm: number;
  readonly toMm: number;
  readonly lengthMm: number;
  /** furnitureInstanceId or openingId; absent for gaps. */
  readonly ref?: string;
}

export type DimensionChainKind = 'total' | 'base' | 'upper' | 'openings';

export interface DimensionChain {
  readonly kind: DimensionChainKind;
  readonly totalMm: number;
  readonly segments: readonly DimensionSegment[];
}

/** Rounds to a tenth of a millimetre (the plan's drawing resolution). */
const tenth = (value: number): number => Math.round(value * 10) / 10;

/**
 * Builds one chain from intervals along the wall. Intervals are clipped to
 * [0, length] and to the previous interval's end (an overlap never makes the
 * chain longer than the wall).
 */
function chainOf(kind: DimensionChainKind, lengthMm: number, intervals: { from: number; to: number; ref: string; kind: DimensionSegmentKind }[]): DimensionChain {
  const length = tenth(lengthMm);
  const sorted = [...intervals].sort((a, b) => a.from - b.from || a.ref.localeCompare(b.ref));
  const segments: DimensionSegment[] = [];
  let cursor = 0;
  const push = (segmentKind: DimensionSegmentKind, from: number, to: number, ref?: string): void => {
    if (to <= from) return;
    segments.push({ kind: segmentKind, fromMm: from, toMm: to, lengthMm: tenth(to - from), ...(ref ? { ref } : {}) });
  };
  for (const interval of sorted) {
    const from = Math.min(length, Math.max(cursor, tenth(interval.from)));
    const to = Math.min(length, Math.max(from, tenth(interval.to)));
    push('gap', cursor, from);
    push(interval.kind, from, to, interval.ref);
    cursor = to;
  }
  push('gap', cursor, length);
  return { kind, totalMm: length, segments };
}

/**
 * The chains of one wall: the total, the base units (floor and tall), the
 * upper units (wall cabinets) and the openings. Empty chains (no units) are
 * omitted except the total.
 */
export function dimensionChains(scene: PlanSceneInput, spaceId: string, wall: PlanSceneWallInput): DimensionChain[] {
  const length = planWallLength(wall);
  const chains: DimensionChain[] = [chainOf('total', length, [])];
  const onWall = scene.furniture.filter((f) => f.spaceId === spaceId && f.placement === 'wall' && f.wallId === wall.wallId);
  const intervalsOf = (units: typeof onWall) =>
    units.map((f) => {
      const from = offsetAlongWall(wall, f.transform.translationMm);
      return { from, to: from + f.footprintMm.widthMm, ref: f.furnitureInstanceId, kind: 'module' as const };
    });
  const base = onWall.filter((f) => f.elevation !== 'wall');
  const upper = onWall.filter((f) => f.elevation === 'wall');
  if (base.length > 0) chains.push(chainOf('base', length, intervalsOf(base)));
  if (upper.length > 0) chains.push(chainOf('upper', length, intervalsOf(upper)));
  const space = scene.roomGeometry.spaces.find((s) => s.spaceId === spaceId);
  const openings = (space?.openings ?? []).filter((o) => o.wallId === wall.wallId);
  if (openings.length > 0) {
    chains.push(
      chainOf(
        'openings',
        length,
        openings.map((o) => ({ from: o.offsetMm, to: o.offsetMm + o.widthMm, ref: o.openingId, kind: 'opening' as const })),
      ),
    );
  }
  return chains;
}

/** Sum of a chain's segments — equals `totalMm` by construction. */
export function chainSumMm(chain: DimensionChain): number {
  return tenth(chain.segments.reduce((sum, segment) => sum + segment.lengthMm, 0));
}
