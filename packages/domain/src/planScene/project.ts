/**
 * #1666 PS-3 — `projectToPlan`: the drawable model of a plan scene for one
 * moment. Presentation derived from the DTO: no resolve, no pricing. A moment
 * that pins a revision never draws a draft (the caller shows its blocked state).
 */
import type { PlanSceneFrontInput, PlanSceneInput, PlanVariant } from './types';
import { dimensionChains, type DimensionChain } from './dimensions';
import { layerSet, type PlanLayerSet } from './layers';
import { planWallDirection, planWallLength } from './walls';

export interface PlanDrawnWall {
  readonly wallId: string;
  readonly start: readonly [number, number];
  readonly end: readonly [number, number];
  readonly lengthMm: number;
  readonly thicknessMm: number;
  readonly faceSide: 'left' | 'right';
  readonly chains: readonly DimensionChain[];
  /** Openings of the wall with their plan endpoints (start → end along the wall). */
  readonly openings: readonly PlanDrawnOpening[];
}

export interface PlanDrawnOpening {
  readonly openingId: string;
  readonly kind: 'window' | 'door' | 'pass';
  readonly widthMm: number;
  readonly from: readonly [number, number];
  readonly to: readonly [number, number];
}

export interface PlanDrawnUtility {
  readonly utilityId: string;
  readonly kind: string;
  readonly label: string;
  readonly heightMm: number;
  /** Plan point: on its wall at the offset, or its free position. Null when unplaceable. */
  readonly point: readonly [number, number] | null;
}

export interface PlanDrawnFootprint {
  readonly furnitureInstanceId: string;
  readonly label: string;
  readonly elevation: 'floor' | 'wall' | 'tall';
  readonly placement: 'wall' | 'free';
  readonly commercialCode: string;
  readonly name: string;
  readonly widthMm: number;
  readonly depthMm: number;
  readonly heightMm: number;
  readonly wallId: string | null;
  /** Plan corners (mm): origin, +width, +width+depth, +depth in the unit frame. */
  readonly corners: readonly (readonly [number, number])[];
  /** Server-resolved front leaves (#1671 PS-8); the front face is corners[3] → corners[2]. */
  readonly fronts: readonly PlanSceneFrontInput[];
  /** Plinth height (mm) for floor/tall units; null when the unit hangs or has none. */
  readonly plinthMm: number | null;
}

export interface PlanDrawnSpace {
  readonly spaceId: string;
  readonly name: string;
  readonly walls: readonly PlanDrawnWall[];
  readonly footprints: readonly PlanDrawnFootprint[];
  readonly utilities: readonly PlanDrawnUtility[];
}

export interface PlanBounds {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export type PlanDrawing =
  | { readonly status: 'ready'; readonly layers: PlanLayerSet; readonly isDraft: boolean; readonly designRevisionId: string | null; readonly spaces: readonly PlanDrawnSpace[]; readonly bounds: PlanBounds }
  | { readonly status: 'draft_not_allowed'; readonly layers: PlanLayerSet };

/** The four plan corners of a footprint: T + R(yaw)·{(0,0),(w,0),(w,d),(0,d)}. */
export function footprintCorners(translation: ReadonlyArray<number>, yawDeg: number, widthMm: number, depthMm: number): [number, number][] {
  const rad = (yawDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const round = (v: number): number => Math.round(v * 1000) / 1000;
  return [
    [0, 0],
    [widthMm, 0],
    [widthMm, depthMm],
    [0, depthMm],
  ].map(([x, y]) => [round((translation[0] ?? 0) + x! * cos - y! * sin), round((translation[1] ?? 0) + x! * sin + y! * cos)]);
}

export function projectToPlan(scene: PlanSceneInput, variant: PlanVariant): PlanDrawing {
  const layers = layerSet(variant);
  if (scene.isDraft && !layers.draftAllowed) return { status: 'draft_not_allowed', layers };
  const points: [number, number][] = [];
  const spaces: PlanDrawnSpace[] = scene.roomGeometry.spaces.map((space) => {
    const walls: PlanDrawnWall[] = space.walls.map((wall) => {
      const start: [number, number] = [wall.start[0] ?? 0, wall.start[1] ?? 0];
      const end: [number, number] = [wall.end[0] ?? 0, wall.end[1] ?? 0];
      points.push(start, end);
      const chains = dimensionChains(scene, space.spaceId, wall);
      const [ux, uy] = planWallDirection(wall);
      const along = (offset: number): [number, number] => [start[0] + ux * offset, start[1] + uy * offset];
      const openings: PlanDrawnOpening[] = space.openings
        .filter((o) => o.wallId === wall.wallId)
        .map((o) => ({ openingId: o.openingId, kind: o.kind, widthMm: o.widthMm, from: along(o.offsetMm), to: along(o.offsetMm + o.widthMm) }));
      return {
        wallId: wall.wallId,
        start,
        end,
        lengthMm: planWallLength(wall),
        thicknessMm: wall.thicknessMm,
        faceSide: wall.faceSide,
        chains: layers.dimensions === 'full' ? chains : chains.filter((c) => c.kind === 'total'),
        openings,
      };
    });
    const footprints: PlanDrawnFootprint[] = scene.furniture
      .filter((f) => f.spaceId === space.spaceId)
      .map((f) => {
        const corners = footprintCorners(f.transform.translationMm, f.transform.yawDeg, f.footprintMm.widthMm, f.footprintMm.depthMm);
        points.push(...corners);
        return {
          furnitureInstanceId: f.furnitureInstanceId,
          label: layers.furnitureLabel === 'name' ? f.label : f.commercialCode,
          elevation: f.elevation,
          placement: f.placement,
          commercialCode: f.commercialCode,
          name: f.label,
          widthMm: f.footprintMm.widthMm,
          depthMm: f.footprintMm.depthMm,
          heightMm: f.footprintMm.heightMm,
          wallId: f.wallId ?? null,
          corners,
          fronts: f.fronts ?? [],
          plinthMm: f.plinthMm ?? null,
        };
      });
    return {
      spaceId: space.spaceId,
      name: space.name,
      walls,
      footprints,
      utilities: layers.utilities
        ? space.utilities.map((u): PlanDrawnUtility => {
            let point: [number, number] | null = null;
            if (u.positionMm && u.positionMm.length === 2) {
              point = [u.positionMm[0]!, u.positionMm[1]!];
            } else if (u.wallId && u.offsetMm !== null && u.offsetMm !== undefined) {
              const wall = space.walls.find((w) => w.wallId === u.wallId);
              if (wall) {
                const [ux, uy] = planWallDirection(wall);
                point = [(wall.start[0] ?? 0) + ux * u.offsetMm, (wall.start[1] ?? 0) + uy * u.offsetMm];
              }
            }
            return { utilityId: u.utilityId, kind: u.kind, label: u.label, heightMm: u.heightMm, point };
          })
        : [],
    };
  });
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const bounds: PlanBounds =
    points.length === 0
      ? { minX: 0, minY: 0, maxX: 0, maxY: 0 }
      : { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
  return { status: 'ready', layers, isDraft: scene.isDraft, designRevisionId: scene.designRevisionId ?? null, spaces, bounds };
}
