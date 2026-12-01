/**
 * #1672 PS-9 (ADR-0011) — the side views of a plan scene: the corner view at
 * every wall junction and the four axis views (A/B/C/D) of every island.
 * Pure presentation derived from the scene (no React, no resolve): the same
 * scene always yields the same views and letters, whatever order the units
 * arrive in. View ids come from source ids (wall ids, the island's anchor
 * furnitureInstanceId), never from names or geometry.
 *
 * Screen convention of every view: x grows to the viewer's right (mm), z up
 * from the floor (mm). Fronts are mapped onto x exactly as the server sent
 * them; a unit's hinge sides are never re-decided here.
 */
import { footprintCorners } from './project';
import type { PlanSceneFootprintInput, PlanSceneFrontInput, PlanSceneInput, PlanSceneWallInput } from './types';
import { planWallDirection } from './walls';

type Vec = readonly [number, number];

/** How far from the junction a corner view looks along each wall (mm). */
export const CORNER_REACH_MM = 1200;
/** Free units closer than this (mm) belong to the same island. */
export const ISLAND_CONTACT_MM = 5;
/** Distance of an island axis marker from the island's edge (mm). */
export const ISLAND_MARKER_GAP_MM = 450;
const ENDPOINT_TOLERANCE_MM = 1;
const COLLINEAR_SIN = 0.02;

export type PlanSideViewFacing = 'front' | 'side' | 'back';
export type PlanIslandAxis = 'A' | 'B' | 'C' | 'D';

export interface PlanSideViewFront extends PlanSceneFrontInput {
  /** Screen x of the leaf on this view. */
  readonly xFromMm: number;
  readonly xToMm: number;
}

export interface PlanSideViewUnit {
  readonly furnitureInstanceId: string;
  readonly label: string;
  readonly commercialCode: string;
  readonly elevation: 'floor' | 'wall' | 'tall';
  /** What the viewer sees of the unit: its front, a side or its back. */
  readonly facing: PlanSideViewFacing;
  readonly xFromMm: number;
  readonly xToMm: number;
  readonly bottomZMm: number;
  readonly heightMm: number;
  readonly plinthMm: number | null;
  /** Only for `facing: 'front'`; empty otherwise. */
  readonly fronts: readonly PlanSideViewFront[];
  /** Distance from the viewer (mm); far units are drawn first. */
  readonly depthMm: number;
}

export interface PlanSideView {
  readonly viewId: string;
  readonly kind: 'corner' | 'island';
  readonly spaceId: string;
  /** Corner: the wall looked along and the wall seen at the back. */
  readonly wallInId?: string;
  readonly wallOutId?: string;
  /** Island: the anchor unit and the axis letter. */
  readonly islandId?: string;
  readonly axis?: PlanIslandAxis;
  /** Corner: screen x of the near wall's face (the junction), else null. */
  readonly wallLineXMm: number | null;
  readonly widthMm: number;
  readonly heightMm: number;
  /** Units far → near. */
  readonly units: readonly PlanSideViewUnit[];
}

export interface PlanIslandAxisMarker {
  readonly axis: PlanIslandAxis;
  /** Where the viewer stands (plan mm) and the direction it looks. */
  readonly pointMm: Vec;
  readonly lookMm: Vec;
}

export interface PlanIsland {
  readonly islandId: string;
  readonly spaceId: string;
  readonly furnitureInstanceIds: readonly string[];
  readonly axes: readonly PlanIslandAxisMarker[];
}

export interface PlanSpaceViews {
  readonly corners: readonly PlanSideView[];
  readonly islands: readonly PlanIsland[];
  readonly islandViews: readonly PlanSideView[];
}

const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1];
const sub = (a: Vec, b: Vec): [number, number] => [a[0] - b[0], a[1] - b[1]];
/** Rotate 90° clockwise (y up). */
const cw = (v: Vec): [number, number] => [v[1], -v[0]];
/** 0.1 mm, without signed zeros. */
const round = (v: number): number => Math.round(v * 10) / 10 + 0;

interface UnitFrame {
  readonly f: PlanSceneFootprintInput;
  readonly corners: readonly Vec[];
  readonly origin: Vec;
  /** Unit +x (width) and front normal (+depth) in plan. */
  readonly ux: Vec;
  readonly front: Vec;
}

function unitFrame(f: PlanSceneFootprintInput): UnitFrame {
  const corners = footprintCorners(f.transform.translationMm, f.transform.yawDeg, f.footprintMm.widthMm, f.footprintMm.depthMm);
  const rad = (f.transform.yawDeg * Math.PI) / 180;
  return { f, corners, origin: corners[0]!, ux: [Math.cos(rad), Math.sin(rad)], front: [-Math.sin(rad), Math.cos(rad)] };
}

/**
 * One unit as seen by a viewer looking along `look` (unit vector), with
 * screen-right `right`; x is measured from `xOrigin` along `right`.
 */
function viewUnit(frame: UnitFrame, look: Vec, right: Vec, xOrigin: Vec): PlanSideViewUnit {
  const { f } = frame;
  const xs = frame.corners.map((c) => dot(sub(c, xOrigin), right));
  const toward = -dot(frame.front, look); // > 0: the front faces the viewer
  const facing: PlanSideViewFacing = toward > 0.7 ? 'front' : toward < -0.7 ? 'back' : 'side';
  const screenX = (along: number): number =>
    dot(sub([frame.origin[0] + frame.ux[0] * along, frame.origin[1] + frame.ux[1] * along], xOrigin), right);
  const fronts: PlanSideViewFront[] =
    facing === 'front'
      ? (f.fronts ?? []).map((front) => {
          const a = screenX(front.fromMm);
          const b = screenX(front.toMm);
          return { ...front, xFromMm: round(Math.min(a, b)), xToMm: round(Math.max(a, b)) };
        })
      : [];
  return {
    furnitureInstanceId: f.furnitureInstanceId,
    label: f.label,
    commercialCode: f.commercialCode,
    elevation: f.elevation,
    facing,
    xFromMm: round(Math.min(...xs)),
    xToMm: round(Math.max(...xs)),
    bottomZMm: f.transform.translationMm[2] ?? 0,
    heightMm: f.footprintMm.heightMm,
    plinthMm: f.plinthMm ?? null,
    fronts,
    depthMm: round(Math.min(...frame.corners.map((c) => dot(c, look)))),
  };
}

function finishView(base: Omit<PlanSideView, 'widthMm' | 'heightMm' | 'units'>, units: PlanSideViewUnit[]): PlanSideView {
  const ordered = units.sort((a, b) => b.depthMm - a.depthMm || a.furnitureInstanceId.localeCompare(b.furnitureInstanceId));
  const xMax = Math.max(base.wallLineXMm ?? 0, ...ordered.map((u) => u.xToMm));
  const zMax = Math.max(0, ...ordered.map((u) => u.bottomZMm + u.heightMm));
  return { ...base, widthMm: round(xMax), heightMm: round(zMax), units: ordered };
}

/** The corner view of the junction where `wallIn` ends and `wallOut` starts. */
function cornerView(spaceId: string, wallIn: PlanSceneWallInput, wallOut: PlanSceneWallInput, units: readonly UnitFrame[]): PlanSideView | null {
  const look = planWallDirection(wallIn);
  const along = planWallDirection(wallOut);
  const cross = look[0] * along[1] - look[1] * along[0];
  if (Math.abs(cross) < COLLINEAR_SIN) return null; // a straight continuation is not a corner
  const junction: Vec = [wallIn.end[0] ?? 0, wallIn.end[1] ?? 0];
  // Screen right of a viewer looking along the near wall; the far wall runs
  // to its right or its left — the shift below starts x at the left edge.
  const right = cw(look);
  const picked = units.filter((u) => {
    if (u.f.placement !== 'wall') return false;
    if (u.f.wallId === wallIn.wallId) {
      // Near-wall units that reach the junction: within the reach before it.
      return Math.max(...u.corners.map((c) => dot(sub(c, junction), look))) >= -CORNER_REACH_MM;
    }
    if (u.f.wallId === wallOut.wallId) {
      return Math.min(...u.corners.map((c) => dot(sub(c, junction), along))) <= CORNER_REACH_MM;
    }
    return false;
  });
  if (picked.length === 0) return null;
  const viewed = picked.map((u) => viewUnit(u, look, right, junction));
  const xs = viewed.flatMap((u) => [u.xFromMm, u.xToMm]).concat(0);
  const shift = -Math.min(...xs);
  const shifted = viewed.map((u) => ({
    ...u,
    xFromMm: round(u.xFromMm + shift),
    xToMm: round(u.xToMm + shift),
    fronts: u.fronts.map((front) => ({ ...front, xFromMm: round(front.xFromMm + shift), xToMm: round(front.xToMm + shift) })),
  }));
  return finishView(
    { viewId: `corner:${wallIn.wallId}:${wallOut.wallId}`, kind: 'corner', spaceId, wallInId: wallIn.wallId, wallOutId: wallOut.wallId, wallLineXMm: round(shift) },
    shifted,
  );
}

/** Free units grouped by contact; each group is an island. */
function islandGroups(units: readonly UnitFrame[]): UnitFrame[][] {
  const free = units.filter((u) => u.f.placement === 'free').sort((a, b) => a.f.furnitureInstanceId.localeCompare(b.f.furnitureInstanceId));
  const box = (u: UnitFrame): [number, number, number, number] => {
    const xs = u.corners.map((c) => c[0]);
    const ys = u.corners.map((c) => c[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  };
  const parent = free.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  for (let i = 0; i < free.length; i += 1) {
    for (let j = i + 1; j < free.length; j += 1) {
      const [a0, a1, a2, a3] = box(free[i]!);
      const [b0, b1, b2, b3] = box(free[j]!);
      const touch = a0 <= b2 + ISLAND_CONTACT_MM && b0 <= a2 + ISLAND_CONTACT_MM && a1 <= b3 + ISLAND_CONTACT_MM && b1 <= a3 + ISLAND_CONTACT_MM;
      if (touch) parent[find(j)] = find(i);
    }
  }
  const groups = new Map<number, UnitFrame[]>();
  free.forEach((u, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), u]));
  return [...groups.values()];
}

const AXES: readonly PlanIslandAxis[] = ['A', 'B', 'C', 'D'];

function islandOf(spaceId: string, group: UnitFrame[]): { island: PlanIsland; views: PlanSideView[] } {
  // The anchor is the island's first unit by source id: its front side is A.
  const anchor = group[0]!;
  let outward: Vec = anchor.front;
  const corners = group.flatMap((u) => u.corners);
  const center: Vec = [
    corners.reduce((s, c) => s + c[0], 0) / corners.length,
    corners.reduce((s, c) => s + c[1], 0) / corners.length,
  ];
  const axes: PlanIslandAxisMarker[] = [];
  const views: PlanSideView[] = [];
  for (const axis of AXES) {
    const look: Vec = [-outward[0], -outward[1]];
    const right = cw(look);
    const reach = Math.max(...corners.map((c) => dot(sub(c, center), outward)));
    axes.push({
      axis,
      pointMm: [round(center[0] + outward[0] * (reach + ISLAND_MARKER_GAP_MM)), round(center[1] + outward[1] * (reach + ISLAND_MARKER_GAP_MM))],
      lookMm: [round(look[0]), round(look[1])],
    });
    const left = Math.min(...corners.map((c) => dot(c, right)));
    const origin: Vec = [right[0] * left, right[1] * left];
    views.push(
      finishView(
        { viewId: `island:${anchor.f.furnitureInstanceId}:${axis}`, kind: 'island', spaceId, islandId: anchor.f.furnitureInstanceId, axis, wallLineXMm: null },
        group.map((u) => viewUnit(u, look, right, origin)),
      ),
    );
    outward = cw(outward); // A → B → C → D clockwise around the island
  }
  return {
    island: { islandId: anchor.f.furnitureInstanceId, spaceId, furnitureInstanceIds: group.map((u) => u.f.furnitureInstanceId), axes },
    views,
  };
}

/** Corner and island views of one ambient. Unknown space → no views. */
export function planSpaceViews(scene: PlanSceneInput, spaceId: string): PlanSpaceViews {
  const space = scene.roomGeometry.spaces.find((s) => s.spaceId === spaceId);
  if (!space) return { corners: [], islands: [], islandViews: [] };
  const units = scene.furniture.filter((f) => f.spaceId === spaceId).map(unitFrame);
  const corners: PlanSideView[] = [];
  for (const wallIn of space.walls) {
    for (const wallOut of space.walls) {
      if (wallIn === wallOut) continue;
      const meets = Math.hypot((wallIn.end[0] ?? 0) - (wallOut.start[0] ?? 0), (wallIn.end[1] ?? 0) - (wallOut.start[1] ?? 0)) <= ENDPOINT_TOLERANCE_MM;
      if (!meets) continue;
      const view = cornerView(spaceId, wallIn, wallOut, units);
      if (view) corners.push(view);
    }
  }
  const islands: PlanIsland[] = [];
  const islandViews: PlanSideView[] = [];
  for (const group of islandGroups(units)) {
    const { island, views } = islandOf(spaceId, group);
    islands.push(island);
    islandViews.push(...views);
  }
  return { corners, islands, islandViews };
}
