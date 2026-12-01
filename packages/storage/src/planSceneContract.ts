/**
 * #1664 PS-1 (ADR-0011) — the PlanScene contract on the client: the generated
 * schema check (parseGenerated) plus the integrity rules beyond the schema.
 * TS twin of backend-go/internal/api/plan_scene_contract.go; the shared
 * fixture contracts/fixtures/planScene.contract.json pins the issue codes.
 */
import { parseGenerated, type PlanScene } from './openapi/generated/types';

export const PLAN_SCENE_ISSUE_CODES = [
  'DUPLICATE_ID',
  'POINT_INVALID',
  'WALL_DEGENERATE',
  'UNKNOWN_WALL',
  'UNKNOWN_SPACE',
  'OPENING_OUT_OF_WALL',
  'ANCHOR_AMBIGUOUS',
  'FOOTPRINT_INVALID',
  'REVISION_PIN_MISMATCH',
  'FRONT_INVALID',
] as const;
export type PlanSceneIssueCode = (typeof PLAN_SCENE_ISSUE_CODES)[number];

const LENGTH_TOLERANCE_MM = 0.5;
const UNMEASURABLE = -1;

/** The sorted, de-duplicated integrity issues of a schema-valid scene. */
export function planSceneIssues(scene: PlanScene): PlanSceneIssueCode[] {
  const issues = new Set<PlanSceneIssueCode>();
  const add = (code: PlanSceneIssueCode): void => {
    issues.add(code);
  };

  // Revision pinning (ADR-0011 §5).
  const revision = scene.designRevisionId ?? null;
  if (scene.isDraft !== (revision === null)) add('REVISION_PIN_MISMATCH');
  const provenance = scene.roomGeometry.provenance;
  if (provenance.source === 'sketchup') {
    const ref = provenance.revisionRef ?? null;
    if (ref === null || revision === null || ref !== revision) add('REVISION_PIN_MISMATCH');
  }

  const ids = new Set<string>();
  const unique = (id: string): boolean => {
    const duplicate = ids.has(id);
    if (duplicate) add('DUPLICATE_ID');
    ids.add(id);
    return duplicate;
  };
  const anchor = (
    walls: ReadonlyMap<string, number>,
    wallId: string | null | undefined,
    offsetMm: number | null | undefined,
    positionMm: ReadonlyArray<number> | null | undefined,
  ): void => {
    const onWall = wallId !== null && wallId !== undefined;
    const free = positionMm !== null && positionMm !== undefined;
    const hasOffset = offsetMm !== null && offsetMm !== undefined;
    if (onWall === free || (onWall && !hasOffset) || (!onWall && hasOffset)) {
      add('ANCHOR_AMBIGUOUS');
      return;
    }
    if (free) {
      if (positionMm!.length !== 2) add('POINT_INVALID');
      return;
    }
    const length = walls.get(wallId!);
    if (length === undefined) {
      add('UNKNOWN_WALL');
      return;
    }
    if (offsetMm! < 0 || (length !== UNMEASURABLE && offsetMm! > length + LENGTH_TOLERANCE_MM)) add('OPENING_OUT_OF_WALL');
  };

  const spaces = new Map<string, Map<string, number>>();
  for (const space of scene.roomGeometry.spaces) {
    unique(`space:${space.spaceId}`);
    const walls = new Map<string, number>();
    const heights = new Map<string, number>();
    for (const wall of space.walls) {
      if (unique(`wall:${wall.wallId}`)) continue;
      walls.set(wall.wallId, UNMEASURABLE);
      if (wall.start.length !== 2 || wall.end.length !== 2) {
        add('POINT_INVALID');
        continue;
      }
      const length = Math.hypot(wall.end[0]! - wall.start[0]!, wall.end[1]! - wall.start[1]!);
      if (length <= 0 || wall.thicknessMm <= 0 || wall.heightMm <= 0) {
        add('WALL_DEGENERATE');
        continue;
      }
      walls.set(wall.wallId, length);
      heights.set(wall.wallId, wall.heightMm);
    }
    spaces.set(space.spaceId, walls);
    for (const opening of space.openings) {
      unique(`opening:${opening.openingId}`);
      const length = walls.get(opening.wallId);
      if (length === undefined) {
        add('UNKNOWN_WALL');
        continue;
      }
      if (
        opening.offsetMm < 0 ||
        opening.widthMm <= 0 ||
        opening.heightMm <= 0 ||
        opening.sillMm < 0 ||
        (length !== UNMEASURABLE &&
          (opening.offsetMm + opening.widthMm > length + LENGTH_TOLERANCE_MM ||
            opening.sillMm + opening.heightMm > (heights.get(opening.wallId) ?? 0) + LENGTH_TOLERANCE_MM))
      ) {
        add('OPENING_OUT_OF_WALL');
      }
    }
    for (const utility of space.utilities) {
      unique(`utility:${utility.utilityId}`);
      anchor(walls, utility.wallId, utility.offsetMm, utility.positionMm);
    }
    for (const obstacle of space.obstacles) {
      unique(`obstacle:${obstacle.obstacleId}`);
      anchor(walls, obstacle.wallId, obstacle.offsetMm, obstacle.positionMm);
    }
  }

  for (const furniture of scene.furniture) {
    unique(`furniture:${furniture.furnitureInstanceId}`);
    const walls = spaces.get(furniture.spaceId);
    if (!walls) add('UNKNOWN_SPACE');
    if (furniture.transform.translationMm.length !== 3) add('POINT_INVALID');
    const size = furniture.footprintMm;
    if (size.widthMm <= 0 || size.depthMm <= 0 || size.heightMm <= 0) add('FOOTPRINT_INVALID');
    const wallId = furniture.wallId ?? null;
    if (furniture.placement === 'wall') {
      if (wallId === null) add('FOOTPRINT_INVALID');
      else if (walls && !walls.has(wallId)) add('UNKNOWN_WALL');
    } else if (wallId !== null) {
      add('FOOTPRINT_INVALID');
    }
    // #1671 PS-8: every front leaf lies on the unit's front face.
    for (const front of furniture.fronts ?? []) {
      unique(`front:${furniture.furnitureInstanceId}:${front.frontId}`);
      if (
        front.fromMm < -LENGTH_TOLERANCE_MM ||
        front.toMm > size.widthMm + LENGTH_TOLERANCE_MM ||
        front.fromMm >= front.toMm ||
        front.bottomMm < -LENGTH_TOLERANCE_MM ||
        front.topMm > size.heightMm + LENGTH_TOLERANCE_MM ||
        front.bottomMm >= front.topMm
      ) {
        add('FRONT_INVALID');
      }
    }
  }

  return [...issues].sort();
}

/** Thrown when a payload passes the schema but breaks the integrity rules. */
export class PlanSceneContractError extends Error {
  constructor(readonly issues: readonly PlanSceneIssueCode[]) {
    super(`PlanScene inválida: ${issues.join(', ')}`);
    this.name = 'PlanSceneContractError';
  }
}

/** Parses an untrusted payload into a PlanScene: schema first, then rules. */
export function parsePlanScene(value: unknown): PlanScene {
  const scene = parseGenerated<PlanScene>('PlanScene', value);
  const issues = planSceneIssues(scene);
  if (issues.length > 0) throw new PlanSceneContractError(issues);
  return scene;
}
