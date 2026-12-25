/**
 * #1855 — Control de choques común a los comandos del plano de Proyectar.
 * La regla es `placedModuleCollides` sobre el plano resuelto: isla, mismo muro
 * y esquina con una sola definición (piso contra colgado exento). Acá sólo se
 * decide qué pares mira un comando, cuáles son nuevos y dónde hay lugar.
 */

import {
  isFreePlacement,
  placedModuleAabb,
  placedModuleCollides,
  resolvePlacedModules,
  resolveWallFrames,
  wallDirectionYawDeg,
  type Aabb2D,
  type KitchenFootprint,
  type KitchenPlacedModule,
} from './kitchenLayout';
import type { ProjectItemPlacement, ProjectKitchenLayout } from './types';

type FootprintsByKey = ReadonlyMap<string, KitchenFootprint>;

export function footprintMap(
  footprints: readonly KitchenFootprint[],
): Map<string, KitchenFootprint> {
  return new Map(footprints.map((f) => [`${f.itemId}#${f.instanceIndex}`, f]));
}

export function widthOf(fpByKey: FootprintsByKey, key: string): number {
  return fpByKey.get(key)?.width ?? 600;
}

export function depthOf(fpByKey: FootprintsByKey, key: string): number {
  return fpByKey.get(key)?.depth ?? 600;
}

const keyOf = (p: { readonly itemId: string; readonly instanceIndex: number }): string =>
  `${p.itemId}#${p.instanceIndex}`;

/** Resuelve colocaciones; sin footprint usa el mismo default que los comandos. */
function resolve(
  layout: ProjectKitchenLayout,
  placements: readonly ProjectItemPlacement[],
  fpByKey: FootprintsByKey,
): readonly KitchenPlacedModule[] {
  const footprints = placements.map((p) => {
    const key = keyOf(p);
    return {
      itemId: p.itemId,
      instanceIndex: p.instanceIndex,
      width: widthOf(fpByKey, key),
      depth: depthOf(fpByKey, key),
      height: fpByKey.get(key)?.height ?? 720,
    };
  });
  return resolvePlacedModules({ ...layout, placements }, footprints);
}

function overlapAreaMm2(a: KitchenPlacedModule, b: KitchenPlacedModule): number {
  const boxA = placedModuleAabb(a);
  const boxB = placedModuleAabb(b);
  const x = Math.min(boxA.maxX, boxB.maxX) - Math.max(boxA.minX, boxB.minX);
  const y = Math.min(boxA.maxY, boxB.maxY) - Math.max(boxA.minY, boxB.minY);
  return Math.max(0, x) * Math.max(0, y);
}

/** Con qué chocaría, en palabras del usuario ("una isla", "un mueble de Muro B"). */
function describePeer(
  layout: ProjectKitchenLayout,
  touched: ProjectItemPlacement,
  peer: ProjectItemPlacement,
): string {
  if (isFreePlacement(peer)) return isFreePlacement(touched) ? 'otra isla' : 'una isla';
  const wall = layout.walls.find((w) => w.id === peer.wallId)?.name?.trim() || 'el muro';
  const sameWall = !isFreePlacement(touched) && touched.wallId === peer.wallId;
  return `${sameWall ? 'otros muebles' : 'un mueble'} de ${wall}`;
}

/**
 * Primer choque que el comando introduce entre lo que tocó (`touched`, ya en su
 * posición final) y el resto de `next`; null si no introduce ninguno. Un choque
 * que ya estaba en `previous` sólo cuenta si la superposición crece, así un
 * mueble mal ubicado se puede separar de a pasos.
 */
export function introducedCollision(params: {
  readonly previous: ProjectKitchenLayout;
  readonly next: ProjectKitchenLayout;
  readonly touched: readonly ProjectItemPlacement[];
  readonly fpByKey: FootprintsByKey;
}): { readonly peerLabel: string } | null {
  const { previous, next, touched, fpByKey } = params;
  const before = new Map(
    resolve(previous, previous.placements, fpByKey).map((m) => [m.instanceKey, m]),
  );
  const after = resolve(next, next.placements, fpByKey);
  const afterByKey = new Map(after.map((m) => [m.instanceKey, m]));
  for (const placement of touched) {
    const mod = afterByKey.get(keyOf(placement));
    if (!mod) continue;
    for (const peer of after) {
      if (!placedModuleCollides(mod, [peer])) continue;
      const modBefore = before.get(mod.instanceKey);
      const peerBefore = before.get(peer.instanceKey);
      const alreadyThere =
        modBefore !== undefined &&
        peerBefore !== undefined &&
        placedModuleCollides(modBefore, [peerBefore]) &&
        overlapAreaMm2(mod, peer) <= overlapAreaMm2(modBefore, peerBefore);
      if (alreadyThere) continue;
      const peerPlacement = next.placements.find((p) => keyOf(p) === peer.instanceKey)!;
      return { peerLabel: describePeer(next, placement, peerPlacement) };
    }
  }
  return null;
}

/** Plano contra el que se busca lugar para una copia nueva. */
export type CopyObstacles = {
  readonly fits: (candidate: ProjectItemPlacement) => boolean;
  /** Fin (mm sobre el muro) de cada obstáculo de fuera de ese muro. */
  readonly foreignEndsOnWall: (wallId: string, elevation: ProjectItemPlacement['elevation']) => number[];
  /** Primera posición libre para una isla, a la derecha o debajo de la fuente. */
  readonly freeIslandPosition: (
    copy: ProjectItemPlacement,
    gapMm: number,
  ) => { readonly freeXMm: number; readonly freeYMm: number } | null;
};

export function copyObstacles(
  layout: ProjectKitchenLayout,
  fpByKey: FootprintsByKey,
  extraPlacements: readonly ProjectItemPlacement[],
): CopyObstacles {
  const placements = [...layout.placements, ...extraPlacements];
  const peers = resolve(layout, placements, fpByKey);
  const frames = resolveWallFrames(layout.walls);

  const fits = (candidate: ProjectItemPlacement): boolean => {
    const [mod] = resolve(layout, [candidate], fpByKey);
    return mod !== undefined && !placedModuleCollides(mod, peers);
  };

  const foreignEndsOnWall: CopyObstacles['foreignEndsOnWall'] = (wallId, elevation) => {
    const wall = frames.find((w) => w.id === wallId);
    if (!wall) return [];
    const yaw = wallDirectionYawDeg(wall.angleDeg);
    const anchored = new Set(
      placements.filter((p) => !isFreePlacement(p) && p.wallId === wallId).map(keyOf),
    );
    return peers
      .filter((m) => m.elevation === elevation && !anchored.has(m.instanceKey))
      .map((m) => {
        const box = placedModuleAabb(m);
        if (yaw === 90) return box.maxY - wall.originYMm;
        if (yaw === 180) return wall.originXMm - box.minX;
        if (yaw === 270) return wall.originYMm - box.minY;
        return box.maxX - wall.originXMm;
      });
  };

  const freeIslandPosition: CopyObstacles['freeIslandPosition'] = (copy, gapMm) => {
    const [own] = resolve(layout, [copy], fpByKey);
    if (!own) return null;
    const box = placedModuleAabb(own);
    const x = copy.freeXMm ?? 0;
    const y = copy.freeYMm ?? 0;
    const peerBoxes = peers.filter((m) => m.elevation === own.elevation).map(placedModuleAabb);
    // Deltas que dejan la copia justo después de la fuente y de cada obstáculo.
    const stepsPast = (min: 'minX' | 'minY', max: 'maxX' | 'maxY'): number[] => {
      const first = box[max] - box[min] + gapMm;
      return [first, ...peerBoxes.map((b) => b[max] + gapMm - box[min]).filter((d) => d > first)]
        .sort((a, b) => a - b);
    };
    const right = stepsPast('minX', 'maxX').map((d) => ({ dx: d, dy: 0 }));
    const below = stepsPast('minY', 'maxY').map((d) => ({ dx: 0, dy: d }));
    const further = [...right.slice(1), ...below.slice(1)].sort(
      (a, b) => a.dx + a.dy - (b.dx + b.dy),
    );
    const free = [right[0]!, below[0]!, ...further].filter(({ dx, dy }) =>
      fits({ ...copy, freeXMm: x + dx, freeYMm: y + dy }),
    );
    // Primero dentro de lo que ya ocupa el plano: que no cruce un muro habiendo lugar.
    const extents: Aabb2D[] = [
      ...peers.map(placedModuleAabb),
      ...frames.map((w) => ({
        minX: Math.min(w.originXMm, w.endXMm),
        maxX: Math.max(w.originXMm, w.endXMm),
        minY: Math.min(w.originYMm, w.endYMm),
        maxY: Math.max(w.originYMm, w.endYMm),
      })),
    ];
    const maxX = Math.max(...extents.map((e) => e.maxX));
    const maxY = Math.max(...extents.map((e) => e.maxY));
    const chosen =
      free.find(({ dx, dy }) => box.maxX + dx <= maxX + 1 && box.maxY + dy <= maxY + 1) ?? free[0];
    return chosen ? { freeXMm: x + chosen.dx, freeYMm: y + chosen.dy } : null;
  };

  return { fits, foreignEndsOnWall, freeIslandPosition };
}
