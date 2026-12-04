/**
 * #1714 — the count-rule hinge pattern (#1579) avoids what sits behind its
 * door: an intermediate hinge never lands on a shelf or an interior drawer.
 * Pure arithmetic mirrored from Go (backend-go/internal/domain/engine/
 * hinge_avoid_zones.go avoidHingeZoneYs), pinned by
 * contracts/hingeAvoidZones.contract.json. The Go layout pass is the
 * authority that derives the obstacles from the resolved geometry; this
 * twin exists so TS consumers that hold the same spans compute the same
 * positions.
 *
 * Rules: the COUNT never changes; the first and last hinge keep their end
 * offsets (reported if they collide); a colliding intermediate moves to the
 * nearest free zone edge between the extremes that keeps ≥ 2×clearance
 * (min 1 mm) from every other hinge, ties → lower; with no such edge it
 * keeps its nominal position and is reported.
 */

import { eulerXyzMatrix, type Vec3 } from './spatialAnchor';
import type { Agregado, ResolvedBoardPart } from './types';

const EPSILON_MM = 1e-6;

export interface HingeAvoidResult {
  /** Final door-local positions, ascending, same length as the input. */
  readonly ys: number[];
  /** Hinges that still sit on an obstacle (kept at their position). */
  readonly conflicts: number[];
}

export function mergeHingeAvoidZones(
  obstacles: readonly (readonly [number, number])[],
  clearanceMm: number,
): [number, number][] {
  const spans = obstacles
    .map(([a, b]): [number, number] => [Math.min(a, b) - clearanceMm, Math.max(a, b) + clearanceMm])
    .sort((x, y) => x[0] - y[0]);
  const merged: [number, number][] = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (last && span[0] <= last[1] + EPSILON_MM) {
      last[1] = Math.max(last[1], span[1]);
      continue;
    }
    merged.push([span[0], span[1]]);
  }
  return merged;
}

export function avoidHingeZoneYs(
  nominalYs: readonly number[],
  obstacles: readonly (readonly [number, number])[],
  clearanceMm: number,
): HingeAvoidResult {
  const ys = [...nominalYs].sort((a, b) => a - b);
  if (ys.length === 0 || obstacles.length === 0) return { ys, conflicts: [] };
  const clearance = Math.max(0, clearanceMm);
  const zones = mergeHingeAvoidZones(obstacles, clearance);
  const inside = (y: number) =>
    zones.some(([low, high]) => y > low + EPSILON_MM && y < high - EPSILON_MM);
  const separation = Math.max(2 * clearance, 1);
  const first = ys[0]!;
  const last = ys[ys.length - 1]!;

  const final = [...ys];
  let colliding: number[] = [];
  const conflicts: number[] = [];
  ys.forEach((y, i) => {
    if (!inside(y)) return;
    if (i === 0 || i === ys.length - 1) {
      conflicts.push(y);
      return;
    }
    colliding.push(i);
  });
  const settled = (skip: number, c: number) =>
    final.every(
      (y, j) => j === skip || colliding.includes(j) || Math.abs(y - c) >= separation - EPSILON_MM,
    );
  for (const i of [...colliding]) {
    const y = ys[i]!;
    let best = 0;
    let found = false;
    for (const [low, high] of zones) {
      for (const c of [low, high]) {
        if (c < first - EPSILON_MM || c > last + EPSILON_MM || inside(c)) continue;
        if (!settled(i, c)) continue;
        const d = Math.abs(c - y);
        const bestD = Math.abs(best - y);
        if (!found || d < bestD - EPSILON_MM || (Math.abs(d - bestD) <= EPSILON_MM && c < best)) {
          best = c;
          found = true;
        }
      }
    }
    colliding = colliding.filter((j) => j !== i);
    if (!found) {
      conflicts.push(y);
      continue;
    }
    final[i] = best;
  }
  final.sort((a, b) => a - b);
  conflicts.sort((a, b) => a - b);
  return { ys: final, conflicts };
}

/**
 * #1714: door-local obstacle spans [low, high] (mm from the door's bottom
 * edge) behind a door, derived from the resolved parts — the TS mirror of
 * the Go layout pass (applyHingeAvoidZonesToBoards). An obstacle is a
 * horizontal interior board (a shelf) or any non-door board of a
 * drawer-family agregado (DrawerSystem); a drawer is ONE span, the vertical
 * union of its unit's boards. Only parts overlapping the door in X count;
 * a door that is not vertical yields none.
 */
export function hingeAvoidObstaclesForDoor(
  door: Pick<ResolvedBoardPart, 'id' | 'x' | 'y' | 'z' | 'rotateX' | 'rotateY' | 'rotateZ' | 'widthMm' | 'thicknessMm' | 'lengthMm'>,
  parts: readonly ResolvedBoardPart[],
  agregados: readonly Pick<Agregado, 'id' | 'drawerSystem'>[],
): [number, number][] {
  const m = eulerXyzMatrix(door.rotateX ?? 0, door.rotateY ?? 0, door.rotateZ ?? 0);
  const lengthAxisZ = m[5]!; // furniture Z (render Y) of the local length axis
  if (Math.abs(Math.abs(lengthAxisZ) - 1) > 1e-6) return [];
  const doorBox = workshopBox(door);
  const toLocal = (z: number) => (lengthAxisZ > 0 ? z - doorBox.min[2] : doorBox.max[2] - z);

  const drawerFamilies = agregados.filter((a) => a.drawerSystem);
  const drawerUnitKey = (id: string): string | undefined => {
    for (const agr of drawerFamilies) {
      const prefix = `agr-${agr.id}-`;
      if (!id.startsWith(prefix)) continue;
      const unit = /^((?:instance-.+?-)?u\d+)-/.exec(id.slice(prefix.length));
      return `${prefix}${unit?.[1] ?? ''}`;
    }
    return undefined;
  };

  const spans: Box[] = [];
  const drawers = new Map<string, Box>();
  for (const part of parts) {
    if (part.id === door.id || part.componentPlacement === 'puerta') continue;
    const box = workshopBox(part);
    const drawerKey = drawerUnitKey(part.id);
    if (drawerKey !== undefined) {
      const current = drawers.get(drawerKey);
      drawers.set(
        drawerKey,
        current
          ? {
              min: [0, 1, 2].map((k) => Math.min(current.min[k]!, box.min[k]!)) as unknown as Vec3,
              max: [0, 1, 2].map((k) => Math.max(current.max[k]!, box.max[k]!)) as unknown as Vec3,
            }
          : box,
      );
      continue;
    }
    const horizontal = Math.abs(box.max[2] - box.min[2] - part.thicknessMm) < 0.5;
    if (part.componentPlacement === 'interno' && horizontal) spans.push(box);
  }
  spans.push(...drawers.values());

  const obstacles: [number, number][] = [];
  for (const o of spans) {
    const overlapX = Math.min(o.max[0], doorBox.max[0]) - Math.max(o.min[0], doorBox.min[0]);
    if (overlapX <= 0.5) continue;
    let low = toLocal(o.min[2]);
    let high = toLocal(o.max[2]);
    if (high < low) [low, high] = [high, low];
    if (high <= 0 || low >= door.lengthMm) continue;
    obstacles.push([low, high]);
  }
  return obstacles;
}

interface Box {
  readonly min: Vec3;
  readonly max: Vec3;
}

/** Workshop AABB (X width, Y depth, Z height) of a resolved part. */
function workshopBox(
  part: Pick<ResolvedBoardPart, 'x' | 'y' | 'z' | 'rotateX' | 'rotateY' | 'rotateZ' | 'widthMm' | 'thicknessMm' | 'lengthMm'>,
): Box {
  const m = eulerXyzMatrix(part.rotateX ?? 0, part.rotateY ?? 0, part.rotateZ ?? 0);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const aw of [0, part.widthMm]) {
    for (const at of [0, part.thicknessMm]) {
      for (const al of [0, part.lengthMm]) {
        const p = [
          m[0]! * aw + m[1]! * at + m[2]! * al,
          m[3]! * aw + m[4]! * at + m[5]! * al,
          m[6]! * aw + m[7]! * at + m[8]! * al,
        ];
        for (let k = 0; k < 3; k++) {
          lo[k] = Math.min(lo[k]!, p[k]!);
          hi[k] = Math.max(hi[k]!, p[k]!);
        }
      }
    }
  }
  // Render (X, Y-up, Z) → workshop (X, Y depth, Z height): swap Y/Z.
  const size: Vec3 = [hi[0]! - lo[0]!, hi[2]! - lo[2]!, hi[1]! - lo[1]!];
  const min: Vec3 = [part.x ?? 0, part.y ?? 0, part.z ?? 0];
  return { min, max: [min[0] + size[0], min[1] + size[1], min[2] + size[2]] };
}

/**
 * #1714: the door-local Y of a hinge expressed from the door's BOTTOM edge
 * in the furniture (a door whose length axis runs downward measures from
 * its top). Go parity: applyHingeAvoidZonesToBoards' notice conversion.
 */
export function hingeYFromDoorBottom(
  door: Pick<ResolvedBoardPart, 'rotateX' | 'rotateY' | 'rotateZ' | 'lengthMm'>,
  yMm: number,
): number {
  const m = eulerXyzMatrix(door.rotateX ?? 0, door.rotateY ?? 0, door.rotateZ ?? 0);
  return m[5]! < 0 ? door.lengthMm - yMm : yMm;
}

/**
 * #1714: the Spanish copy of a hinge notice — identical to the Go
 * hingeNoticeMessage (same text, one decimal, half away from zero).
 */
export function hingeNoticeMessage(fromBottomMm: number, doorName: string): string {
  const rounded = Math.sign(fromBottomMm) * Math.round(Math.abs(fromBottomMm) * 10) / 10;
  return `La bisagra a ${rounded} mm del borde inferior de la puerta «${doorName.trim()}» cae sobre un entrepaño o cajón interno y no tiene hueco libre: se conserva su posición nominal.`;
}
