/**
 * #1675 PS-12 — the walls a survey utility can be placed on: the Proyectar
 * plan's walls (the project layout) and the walls SketchUp published with the
 * project's released revision. Ids come from their source, never derived
 * from names or geometry; the legacy single-space layout uses the same
 * default space id as the server's plan scene ('space-main').
 */
import type { PlanSceneInput, ProjectKitchenLayout, SurveyUtilityWallSource } from '@granete/domain';

export interface UtilityWallOption {
  /** «source|space|wall»: the select value. */
  readonly key: string;
  readonly source: SurveyUtilityWallSource;
  readonly spaceId: string;
  readonly spaceName: string;
  readonly wallId: string;
  readonly label: string;
  readonly lengthMm: number;
}

export const LEGACY_PLAN_SPACE_ID = 'space-main';
const LEGACY_PLAN_SPACE_NAME = 'Cocina';

export function utilityWallKey(source: SurveyUtilityWallSource, spaceId: string, wallId: string): string {
  return `${source}|${spaceId}|${wallId}`;
}

export function proyectarUtilityWalls(layout: ProjectKitchenLayout | undefined): UtilityWallOption[] {
  if (!layout) return [];
  const spaces =
    layout.spaces && layout.spaces.length > 0
      ? layout.spaces.map((s) => ({ id: s.id, name: s.name, walls: s.walls }))
      : layout.walls.length > 0
        ? [{ id: LEGACY_PLAN_SPACE_ID, name: LEGACY_PLAN_SPACE_NAME, walls: layout.walls }]
        : [];
  return spaces.flatMap((space) =>
    space.walls.map((wall, index) => ({
      key: utilityWallKey('proyectar', space.id, wall.id),
      source: 'proyectar' as const,
      spaceId: space.id,
      spaceName: space.name,
      wallId: wall.id,
      label: wall.name?.trim() || `Muro ${index + 1}`,
      lengthMm: Math.round(wall.lengthMm),
    })),
  );
}

/** Walls of a scene whose room geometry SketchUp published (else none). */
export function sketchupUtilityWalls(scene: PlanSceneInput | null | undefined): UtilityWallOption[] {
  if (scene?.roomGeometry.provenance?.source !== 'sketchup') return [];
  return scene.roomGeometry.spaces.flatMap((space) =>
    space.walls.map((wall, index) => ({
      key: utilityWallKey('sketchup', space.spaceId, wall.wallId),
      source: 'sketchup' as const,
      spaceId: space.spaceId,
      spaceName: space.name,
      wallId: wall.wallId,
      label: `Muro ${index + 1}`,
      lengthMm: Math.round(Math.hypot((wall.end[0] ?? 0) - (wall.start[0] ?? 0), (wall.end[1] ?? 0) - (wall.start[1] ?? 0))),
    })),
  );
}
