/**
 * F144/#310 — Intenciones de precisión del plano: nudge de teclado y
 * traslación de grupo (drag). Funciones puras con las mismas reglas que
 * kitchenLayoutCommands/kitchenArrangementCommands: all-or-nothing, un
 * comando = una intención = una entrada de undo, y ningún resultado produce
 * colisiones ni overflow (North Star §§10.2/§12).
 */

import { footprintMap, introducedCollision, widthOf } from './kitchenCommandCollisions';
import { isFreePlacement, type KitchenFootprint } from './kitchenLayout';
import type {
  ProjectItemPlacement,
  ProjectKitchenLayout,
} from './types';
import {
  findPlacement,
  type LayoutCommandResult,
  type PlacementKey,
} from './kitchenLayoutCommands';

function wallNameOf(layout: ProjectKitchenLayout, wallId: string): string {
  return layout.walls.find((w) => w.id === wallId)?.name?.trim() || 'el muro';
}

function replacePlacements(
  layout: ProjectKitchenLayout,
  next: readonly ProjectItemPlacement[],
): ProjectKitchenLayout {
  const replace = new Map(
    next.map((p) => [`${p.itemId}#${p.instanceIndex}`, p]),
  );
  return {
    ...layout,
    placements: layout.placements.map((p) =>
      replace.get(`${p.itemId}#${p.instanceIndex}`) ?? p,
    ),
  };
}

/**
 * Trasladar la selección: unidades de muro se deslizan por SU muro
 * (multi-muro OK: cada muro valida contra sus propios pares), islas se
 * mueven en el plano por (deltaXMm, deltaYMm). Mezclar muro+isla en la
 * misma selección está permitido: cada uno usa su delta.
 *
 * All-or-nothing: si algún miembro desborda su muro o queda sobre otro mueble
 * del plano (muro, isla o esquina), el comando falla sin tocar nada y el
 * mensaje enseña cómo resolverlo. Un choque previo no bloquea si no crece.
 */
export function nudgeSelectionCommand(params: {
  readonly layout: ProjectKitchenLayout;
  readonly footprints: readonly KitchenFootprint[];
  readonly keys: readonly PlacementKey[];
  /** Delta (mm) a lo largo del muro para unidades ancladas (+= hacia el final). */
  readonly deltaWallMm?: number;
  /** Delta (mm) en plano X para islas. */
  readonly deltaXMm?: number;
  /** Delta (mm) en plano Y para islas. */
  readonly deltaYMm?: number;
  /** Etiqueta de la acción para mensajes (default "Mover"). */
  readonly action?: string;
}): LayoutCommandResult {
  const { layout, keys } = params;
  const action = params.action ?? 'Mover';
  const deltaWall = Math.round(params.deltaWallMm ?? 0);
  const deltaX = Math.round(params.deltaXMm ?? 0);
  const deltaY = Math.round(params.deltaYMm ?? 0);
  if (keys.length === 0) {
    return {
      ok: false,
      reason: 'empty-selection',
      message: 'No hay muebles seleccionados.',
    };
  }
  const fpByKey = footprintMap(params.footprints);

  // 1) Wall members, grouped per wall to validate span + overflow together.
  const byWall = new Map<string, ProjectItemPlacement[]>();
  for (const key of keys) {
    const p = findPlacement(layout, key);
    if (!p) continue;
    if (isFreePlacement(p)) continue;
    const list = byWall.get(p.wallId) ?? [];
    list.push(p);
    byWall.set(p.wallId, list);
  }
  const nextWallPlacements: ProjectItemPlacement[] = [];
  for (const [wallId, members] of byWall) {
    const wall = layout.walls.find((w) => w.id === wallId);
    if (!wall) {
      return {
        ok: false,
        reason: 'missing-wall',
        message: `El muro donde estaba un mueble seleccionado ya no existe (${wallNameOf(layout, wallId)}).`,
      };
    }
    const start = Math.min(
      ...members.map((p) => p.offsetMm + deltaWall),
    );
    const end = Math.max(
      ...members.map(
        (p) => p.offsetMm + deltaWall + widthOf(fpByKey, `${p.itemId}#${p.instanceIndex}`),
      ),
    );
    if (start < 0 || end > wall.lengthMm + 1) {
      return {
        ok: false,
        reason: 'no-space',
        message: `${action} ahí sacaría la selección de ${wallNameOf(layout, wallId)}.`,
      };
    }
    for (const m of members) {
      nextWallPlacements.push({ ...m, offsetMm: m.offsetMm + deltaWall });
    }
  }

  // 2) Islands: move in plan.
  const islandNext: ProjectItemPlacement[] = [];
  for (const key of keys) {
    const p = findPlacement(layout, key);
    if (!p || !isFreePlacement(p)) continue;
    islandNext.push({
      ...p,
      freeXMm: (p.freeXMm ?? 0) + deltaX,
      freeYMm: (p.freeYMm ?? 0) + deltaY,
    });
  }
  if (nextWallPlacements.length === 0 && islandNext.length === 0) {
    return {
      ok: false,
      reason: 'not-placed',
      message: 'La selección no tiene muebles colocados en el plano.',
    };
  }

  // 3) Moved units against the whole plan: same wall, corner and islands.
  const touched = [...nextWallPlacements, ...islandNext];
  const next = replacePlacements(layout, touched);
  const clash = introducedCollision({ previous: layout, next, touched, fpByKey });
  if (clash) {
    return {
      ok: false,
      reason: 'overlap',
      message: `${action} ahí chocaría con ${clash.peerLabel}. Liberá espacio o seleccioná juntos los muebles o islas que quieras mover.`,
    };
  }

  return {
    ok: true,
    layout: next,
    itemPatches: [],
    createdKeys: [],
  };
}
