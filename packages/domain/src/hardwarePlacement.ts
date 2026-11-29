/**
 * Hardware placement resolver — pure domain.
 *
 * Resolves a {@link HardwarePlacement} (an mm-based face anchor) into a
 * concrete position + normal in the BOARD-LOCAL frame, given the host board's
 * local size. Mirrors the min-corner / local-box convention of `spatialAnchor`:
 * local X = width (W), Y = thickness (T), Z = length (L), and the board box
 * occupies [0,W] x [0,T] x [0,L].
 *
 * The output is intentionally LOCAL — it carries no global Euler or AABB math.
 * The PR2 renderer drops each placement as a child <group> of an already-posed
 * board mesh, so only face coordinates are needed here.
 */

import { evaluatePartFormula } from './engine/shared';
import { normalizePreviewColor } from './materialPreview';
import type { BoardLocalSize, Vec3 } from './spatialAnchor';
import type { Hardware, HardwareMachiningProfile, HardwarePlacement } from './types';

/**
 * Resolution of one placement's concrete hardware (#1046). Mirrors the Go
 * layout resolver and `HardwareLine` semantics: a concrete `hardwareId` wins;
 * otherwise the `optionRole` choice map decides; a role without a choice is
 * UNRESOLVED (fail-closed on required groups at every consume point) and a
 * placement with neither field is INVALID authoring.
 */
export type PlacementHardwareResolution =
  | { readonly status: 'concrete'; readonly hardwareId: string }
  | { readonly status: 'resolved'; readonly hardwareId: string }
  | { readonly status: 'unresolved'; readonly optionRole: string }
  | { readonly status: 'invalid' };

/** Effective choice map shape shared with `OptionChoices` (role → entity id). */
export type PlacementChoiceMap = Readonly<Record<string, string | undefined>>;

export function resolvePlacementHardwareId(
  placement: Pick<HardwarePlacement, 'hardwareId' | 'optionRole'>,
  choices?: PlacementChoiceMap,
): PlacementHardwareResolution {
  const hardwareId = placement.hardwareId?.trim() ?? '';
  if (hardwareId) return { status: 'concrete', hardwareId };
  const optionRole = placement.optionRole?.trim() ?? '';
  if (!optionRole) return { status: 'invalid' };
  const chosen = choices?.[optionRole]?.trim() ?? '';
  if (!chosen) return { status: 'unresolved', optionRole };
  return { status: 'resolved', hardwareId: chosen };
}

/**
 * Authoring identity error for one placement (#1147): a placement with
 * NEITHER a concrete `hardwareId` NOR an `optionRole` can never resolve —
 * `null` means usable (a concrete hardwareId wins when both are present).
 * Editors surface this as an invalid row and must never save it silently:
 * an identity-less placement stored in the catalog broke every resolve of
 * the furniture (AGR-PUE-IZQ, 2026-10-06).
 */
export function hardwarePlacementIdentityError(
  placement: Pick<HardwarePlacement, 'hardwareId' | 'optionRole'>,
): string | null {
  return resolvePlacementHardwareId(placement).status === 'invalid'
    ? 'placement has neither hardwareId nor optionRole'
    : null;
}

/** One identity-less placement found by {@link findHardwarePlacementsWithoutIdentity}. */
export interface HardwarePlacementIdentityIssue {
  readonly componentIndex: number;
  readonly placementIndex: number;
}

/**
 * Scan component instances for placements without authoring identity (#1147).
 * The save guards of the agregado/module/structure editors block on a
 * non-empty result with the offending row visible — never a silent store of
 * an unresolvable placement.
 */
export function findHardwarePlacementsWithoutIdentity(
  components: readonly {
    readonly overrides?: {
      readonly hardwarePlacements?: readonly HardwarePlacement[];
    };
  }[],
): HardwarePlacementIdentityIssue[] {
  const issues: HardwarePlacementIdentityIssue[] = [];
  components.forEach((component, componentIndex) => {
    (component.overrides?.hardwarePlacements ?? []).forEach((placement, placementIndex) => {
      if (hardwarePlacementIdentityError(placement)) {
        issues.push({ componentIndex, placementIndex });
      }
    });
  });
  return issues;
}

/**
 * #1452: the placements of one recipe row that land on copy `copyIndex` of
 * its `copies` copies — every placement without `copyIndex`, an aimed one
 * only on its copy. An aimed index outside the row throws: the recipe names
 * a copy that does not exist (mirrors Go `placementsForCopy`, fail closed).
 */
export function placementsForCopy<P extends Pick<HardwarePlacement, 'copyIndex'>>(
  placements: readonly P[],
  copyIndex: number,
  copies: number,
  host: string,
): P[] {
  const out: P[] = [];
  for (const placement of placements) {
    if (placement.copyIndex === undefined || placement.copyIndex === null) {
      out.push(placement);
      continue;
    }
    assertPlacementCopyInRange(placement.copyIndex, copies, host);
    if (placement.copyIndex === copyIndex) out.push(placement);
  }
  return out;
}

/**
 * #1452: how many copies of a row with `quantity` copies one placement lands
 * on — all of them without `copyIndex`, exactly one when aimed (mirrors Go
 * `placementCopyCount`). An aimed index outside the row throws.
 */
export function placementCopyCount(
  placement: Pick<HardwarePlacement, 'copyIndex'>,
  quantity: number,
  host: string,
): number {
  if (placement.copyIndex === undefined || placement.copyIndex === null) return quantity;
  assertPlacementCopyInRange(placement.copyIndex, quantity, host);
  return 1;
}

function assertPlacementCopyInRange(copyIndex: number, copies: number, host: string): void {
  if (!Number.isInteger(copyIndex) || copyIndex < 0 || copyIndex >= copies) {
    throw new Error(
      `herraje dirigido a la copia ${copyIndex + 1} de ${host}, que tiene ${copies} copia(s)`,
    );
  }
}

/**
 * #1452: which row and which copy of it a composed part id
 * (`<prefix><componentId>-copy-<N>`) is. `N` is the scope-global counter
 * per component (#434): rows of the same component consume consecutive
 * numbers in list order, so the row is the one whose range holds `N`.
 * Null when the id carries no copy number or `N` is past every row.
 */
export function rowCopyOfPart<R extends { readonly componentId: string; readonly quantity: number }>(
  rows: readonly R[],
  componentId: string,
  partId: string,
): { readonly row: R; readonly copyIndex: number } | null {
  const match = partId.match(/-copy-(\d+)$/);
  if (!match) return null;
  const globalCopy = Number(match[1]);
  let offset = 0;
  for (const row of rows) {
    if (row.componentId !== componentId) continue;
    const copies = Math.max(0, Math.floor(row.quantity) || 0);
    if (globalCopy < offset + copies) return { row, copyIndex: globalCopy - offset };
    offset += copies;
  }
  return null;
}

/**
 * Default hardware projection (mm) when the hardware has no previewProjectionMm.
 * The renderer positions each hardware's group at `face + projection` so the
 * primitive (authored +Y-outward, body extending toward the face in −Y) sits
 * OUTSIDE the board. Without this default, hardware lacking previewProjectionMm
 * would sit flush (standoff 0) and appear embedded into the board.
 */
export const DEFAULT_HARDWARE_PROJECTION_MM = 25;

/**
 * Default hardware size (mm) for the formula variable `HW` when the hardware
 * has neither explicit `dimensions.widthMm` nor a positive `previewSizeMm`.
 * Historical value — changing it moves every legacy placement formula.
 */
export const DEFAULT_HARDWARE_SIZE_MM = 96;

/**
 * Effective hardware dimensions (mm) for the HW/HH/HD formula variables and
 * drawing (#1453 F1). Explicit `dimensions` win per axis; otherwise the
 * preview* scalars feed their natural axis with the historical defaults:
 * `HW` stays byte-identical with `previewSizeMm ?? 96`, while `HH`/`HD` are
 * new variables and default to 0 (= axis not modeled) when unknown. The
 * projection fallback accepts 0 (flush standoff is a real value).
 * Shape-agnostic on purpose — parity twin of Go `hardwareFormulaDims`.
 */
export interface EffectiveHardwareDimensions {
  readonly widthMm: number;
  readonly heightMm: number;
  readonly depthMm: number;
}

function nonNegativeFinite(value: number | undefined): value is number {
  return value != null && Number.isFinite(value) && value >= 0;
}

export function resolveHardwareDimensions(hardware: Hardware): EffectiveHardwareDimensions {
  const dims = hardware.dimensions;
  const width = isPositiveFinite(dims?.widthMm)
    ? dims!.widthMm
    : isPositiveFinite(hardware.previewSizeMm)
      ? hardware.previewSizeMm!
      : DEFAULT_HARDWARE_SIZE_MM;
  const height = isPositiveFinite(dims?.heightMm)
    ? dims!.heightMm
    : isPositiveFinite(hardware.previewDiameterMm)
      ? hardware.previewDiameterMm!
      : 0;
  const depth = isPositiveFinite(dims?.depthMm)
    ? dims!.depthMm
    : nonNegativeFinite(hardware.previewProjectionMm)
      ? hardware.previewProjectionMm!
      : 0;
  return { widthMm: width, heightMm: height, depthMm: depth };
}

/**
 * Resolver output (D4). All coordinates are in the BOARD-LOCAL frame so the
 * renderer can attach this directly as a child of the board group.
 */
export interface ResolvedHardwarePlacement {
  /** Component instance the host board belongs to (attaches the child group). */
  readonly componentInstanceId: string;
  /** Hardware being rendered (the mesh reads its own preview* fields). */
  readonly hardwareId: string;
  /** Local position on the anchor face, in mm. */
  readonly localPosition: Vec3;
  /** Unit normal of the anchor face, in the local frame. */
  readonly localNormal: Vec3;
  /** Standoff of the handle from the face (dimensions.depthMm → previewProjectionMm → 25). */
  readonly standoffMm: number;
  /** Per-instance scale (placement.scale, default 1). */
  readonly scale: number;
  /** Per-instance Euler rotation in degrees (defaults 0 on every axis). */
  readonly rotationDeg: { readonly x: number; readonly y: number; readonly z: number };
}

/** Normalized preview descriptor (VH-07). Undefined fields mean "not renderable". */
export interface NormalizedHardwarePreview {
  readonly shape?: 'knob' | 'bar-pull' | 'cup-pull' | 'hinge' | 'slide' | 'rail' | 'leg';
  readonly sizeMm?: number;
  readonly projectionMm?: number;
  readonly diameterMm?: number;
  readonly color?: string;
  readonly metalness?: number;
  readonly roughness?: number;
  readonly clearcoat?: number;
}

const PREVIEW_SHAPES = new Set(['knob', 'bar-pull', 'cup-pull', 'hinge', 'slide', 'rail', 'leg']);

function isPositiveFinite(value: number | undefined): value is number {
  return value != null && Number.isFinite(value) && value > 0;
}

/** Clamp a PBR scalar into [0,1]; non-finite/missing → undefined. */
function clampPbr(value: number | undefined): number | undefined {
  if (value == null || !Number.isFinite(value)) return undefined;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

/** Clamp millimeters into [0, max] (keep the hardware on the face); non-finite → 0. */
function clampMm(value: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > max) return max;
  return value;
}

/** Snap near-zero noise so -0 / 1e-16 don't leak into poses (mirrors spatialAnchor). */
function snap(n: number): number {
  return Math.abs(n) < 1e-9 ? 0 : n;
}

/**
 * Validate + clamp a Hardware's preview descriptor (VH-07). Non-throwing.
 *
 * - `shape` must be one of the enum values, else it is dropped (cost-only fallback).
 * - `sizeMm`/`projectionMm`/`diameterMm` must be finite and > 0.
 * - PBR scalars are clamped into [0,1]; NaN/±Infinity → undefined.
 * - `color` reuses the MaterialBoard preview-color hex path.
 *
 * A cost-only hardware (no preview fields) normalizes to an empty object.
 */
export function normalizeHardwarePreview(hardware: Hardware): NormalizedHardwarePreview {
  const result: {
    shape?: 'knob' | 'bar-pull' | 'cup-pull' | 'hinge' | 'slide' | 'rail' | 'leg';
    sizeMm?: number;
    projectionMm?: number;
    diameterMm?: number;
    color?: string;
    metalness?: number;
    roughness?: number;
    clearcoat?: number;
  } = {};

  const shape = hardware.previewShape;
  if (shape != null && PREVIEW_SHAPES.has(shape)) {
    result.shape = shape;
  }

  if (isPositiveFinite(hardware.previewSizeMm)) result.sizeMm = hardware.previewSizeMm;
  if (isPositiveFinite(hardware.previewProjectionMm)) {
    result.projectionMm = hardware.previewProjectionMm;
  }
  if (isPositiveFinite(hardware.previewDiameterMm)) result.diameterMm = hardware.previewDiameterMm;

  const color = normalizePreviewColor(hardware.previewColor);
  if (color !== undefined) result.color = color;

  const metalness = clampPbr(hardware.previewMetalness);
  if (metalness !== undefined) result.metalness = metalness;
  const roughness = clampPbr(hardware.previewRoughness);
  if (roughness !== undefined) result.roughness = roughness;
  const clearcoat = clampPbr(hardware.previewClearcoat);
  if (clearcoat !== undefined) result.clearcoat = clearcoat;

  return result;
}

/**
 * Panel-side reference base for one face axis (#1453 F2): absent/'min' = the
 * face's origin corner (historical behavior), 'max' = the far edge, 'center'
 * = the face midpoint.
 */
function panelRefBaseMm(
  ref: 'min' | 'max' | 'center' | undefined,
  faceDimMm: number,
): number {
  switch (ref) {
    case 'max':
      return faceDimMm;
    case 'center':
      return faceDimMm / 2;
    default:
      return 0;
  }
}

function findMachiningOperationOffset(
  profile: HardwareMachiningProfile | undefined,
  operationId: string,
): { readonly xMm: number; readonly yMm: number } | undefined {
  for (const part of profile?.parts ?? []) {
    for (const op of part.operations) {
      if (op.id === operationId) {
        return { xMm: op.xMm, yMm: op.yMm };
      }
    }
  }
  return undefined;
}

export interface ResolveHardwareFacePointParams {
  readonly placement: HardwarePlacement;
  readonly hardware: Hardware | undefined;
  /** Machining profile for `hole:<opId>` anchors (derived ?? catalog). */
  readonly machining?: HardwareMachiningProfile;
  /** In-plane extent of the ANCHOR face along its x and y axes, mm. */
  readonly faceDimXMm: number;
  readonly faceDimYMm: number;
  /** Formula env (board + HW/HH/HD), shared with the caller's own evaluation. */
  readonly env: Parameters<typeof evaluatePartFormula>[1];
}

/**
 * Resolve a placement's face-plane MOUNT point (#1453 F2): the point where
 * the hardware ORIGIN lands. Panel point = panel-ref base + mm/formula
 * offset; the `hwAnchor` point then shifts it (rotated by rotZ exactly like
 * the drilling offsets). Only the FINAL point clamps into the face, so
 * historical placements (no refs, no anchor) resolve byte-identically.
 * Consumed by both the 3D placement resolution and the drilling resolver —
 * preview and CNC can never disagree.
 */
export function resolveHardwareFacePoint(
  params: ResolveHardwareFacePointParams,
): { readonly xMm: number; readonly yMm: number } {
  const { placement, hardware, machining, faceDimXMm, faceDimYMm, env } = params;
  const rp = placement.relativePosition;

  let x = rp.xMm;
  if (rp.xFormula?.trim()) {
    try {
      x = evaluatePartFormula(rp.xFormula, env);
    } catch {
      x = rp.xMm;
    }
  }
  let y = rp.yMm;
  if (rp.yFormula?.trim()) {
    try {
      y = evaluatePartFormula(rp.yFormula, env);
    } catch {
      y = rp.yMm;
    }
  }

  const panelX = panelRefBaseMm(rp.xRef, faceDimXMm) + x;
  const panelY = panelRefBaseMm(rp.yRef, faceDimYMm) + y;

  // Hardware-side anchor: which hardware point lands on the panel point. The
  // anchor offset lives in the hardware's own face frame, so it rotates with
  // the placement's z-rotation like every machining offset.
  const anchor = placement.hwAnchor?.trim();
  let anchorX = 0;
  let anchorY = 0;
  if (anchor === 'center') {
    if (hardware != null) {
      const dims = resolveHardwareDimensions(hardware);
      anchorX = dims.widthMm / 2;
      anchorY = dims.heightMm / 2;
    }
  } else if (anchor != null && anchor.startsWith('hole:')) {
    const op = findMachiningOperationOffset(machining, anchor.slice('hole:'.length));
    if (op) {
      anchorX = op.xMm;
      anchorY = op.yMm;
    }
  }
  const rotZ = Number.isFinite(placement.rotationDeg?.z) ? placement.rotationDeg!.z! : 0;
  const theta = (rotZ * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const shiftedX = panelX - (anchorX * cos - anchorY * sin);
  const shiftedY = panelY - (anchorX * sin + anchorY * cos);

  // Deterministic parity: rotation trig noise (cos 90° ≈ 6e-17) must never
  // leak into the mount point — Go rounds identically.
  const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
  return {
    xMm: round6(clampMm(shiftedX, faceDimXMm)),
    yMm: round6(clampMm(shiftedY, faceDimYMm)),
  };
}

export interface ResolveHardwarePlacementParams {
  readonly componentInstanceId: string;
  readonly placement: HardwarePlacement;
  readonly board: BoardLocalSize;
  readonly hardware: Hardware;
}

/**
 * Resolve a hardware placement to board-LOCAL coordinates.
 *
 * Returns `null` when:
 *  - the hardware has no valid `previewShape` (VH-09 cost-only fallback), or
 *  - a board dimension is non-finite (cannot place on the face), or
 *  - the anchor face is unknown.
 *
 * Negative board dimensions are clamped to 0 (mirrors spatialAnchor). The
 * `relativePosition` millimeter offsets are clamped into the face bounds
 * ([0, faceDim]) so the hardware never leaves the board surface.
 */
export function resolveHardwarePlacement(
  params: ResolveHardwarePlacementParams,
): ResolvedHardwarePlacement | null {
  const { componentInstanceId, placement, board, hardware } = params;

  const normalized = normalizeHardwarePreview(hardware);
  // VH-09: hardware without a valid preview shape renders nothing (cost-only).
  if (normalized.shape === undefined) return null;

  if (
    !Number.isFinite(board.widthMm) ||
    !Number.isFinite(board.thicknessMm) ||
    !Number.isFinite(board.lengthMm)
  ) {
    return null;
  }

  const w = Math.max(board.widthMm, 0);
  const t = Math.max(board.thicknessMm, 0);
  const l = Math.max(board.lengthMm, 0);

  // Millimeter offsets from the face's origin corner along the two in-plane
  // axes (same axis mapping as before), clamped per-face so the hardware never
  // leaves the board surface.
  const hwDims = resolveHardwareDimensions(hardware);
  const boardEnv = {
    W: w,
    L: l,
    H: l,
    D: l,
    T: t,
    PW: w,
    PL: l,
    PH: l,
    PD: l,
    PT: t,
    HW: hwDims.widthMm,
    HH: hwDims.heightMm,
    HD: hwDims.depthMm,
  };

  // Face-plane mount point (#1453 F2): panel refs + formula offsets − the
  // hwAnchor shift, clamped into the face. The per-face axis mapping below
  // decides which board dimension feeds each in-plane axis.
  const validFaces = ['front', 'back', 'left', 'right', 'top', 'bottom'];
  if (!validFaces.includes(placement.anchorFace)) return null;
  const [faceDimX, faceDimY] =
    placement.anchorFace === 'left' || placement.anchorFace === 'right'
      ? [t, l]
      : placement.anchorFace === 'top' || placement.anchorFace === 'bottom'
        ? [w, t]
        : [w, l];
  const { xMm, yMm } = resolveHardwareFacePoint({
    placement,
    hardware,
    // hole:<opId> anchors must resolve identically to the drilling path
    // (#1453 F2 review P1): the 3D preview sees the same profile precedence
    // (derived ?? catalog) as partDrillingResolver.
    machining: placement.derivedMachining ?? hardware.machining,
    faceDimXMm: faceDimX,
    faceDimYMm: faceDimY,
    env: boardEnv,
  });

  let localPosition: Vec3;
  let localNormal: Vec3;
  switch (placement.anchorFace) {
    case 'front':
      // Face plane W x L on the +thickness surface. xMm along width, yMm along length.
      localPosition = [xMm, t, yMm];
      localNormal = [0, 1, 0];
      break;
    case 'back':
      // Face plane W x L on the 0-thickness surface.
      localPosition = [xMm, 0, yMm];
      localNormal = [0, -1, 0];
      break;
    case 'left':
      // Face plane T x L on the 0-width surface. xMm along thickness, yMm along length.
      localPosition = [0, xMm, yMm];
      localNormal = [-1, 0, 0];
      break;
    case 'right':
      // Face plane T x L on the +width surface.
      localPosition = [w, xMm, yMm];
      localNormal = [1, 0, 0];
      break;
    case 'top':
      // Face plane W x T on the +length surface. xMm along width, yMm along thickness.
      localPosition = [xMm, yMm, l];
      localNormal = [0, 0, 1];
      break;
    case 'bottom':
      // Face plane W x T on the 0-length surface.
      localPosition = [xMm, yMm, 0];
      localNormal = [0, 0, -1];
      break;
    default:
      return null;
  }

  const scale =
    placement.scale != null && Number.isFinite(placement.scale) ? placement.scale : 1;

  return {
    componentInstanceId,
    hardwareId: hardware.id,
    localPosition: [snap(localPosition[0]), snap(localPosition[1]), snap(localPosition[2])],
    localNormal,
    standoffMm: isPositiveFinite(hardware.dimensions?.depthMm)
      ? hardware.dimensions!.depthMm
      : normalized.projectionMm ?? DEFAULT_HARDWARE_PROJECTION_MM,
    scale,
    rotationDeg: {
      x: Number.isFinite(placement.rotationDeg?.x) ? placement.rotationDeg!.x! : 0,
      y: Number.isFinite(placement.rotationDeg?.y) ? placement.rotationDeg!.y! : 0,
      z: Number.isFinite(placement.rotationDeg?.z) ? placement.rotationDeg!.z! : 0,
    },
  };
}

/**
 * Snap a value (mm or degrees) to the nearest step grid (default 5mm or 5°).
 * If step <= 0 or non-finite, returns value rounded to 2 decimals.
 */
export function snapValue(value: number, step = 5): number {
  if (!Number.isFinite(value)) return 0;
  if (!Number.isFinite(step) || step <= 0) return Math.round(value * 100) / 100;
  return Math.round(value / step) * step;
}

/**
 * Convert a 3D movement delta in board-local space to face-relative millimeter deltas (dxMm, dyMm).
 */
export function convertWorldDeltaToFaceMm(
  delta: readonly [number, number, number],
  anchorFace: 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom',
): { readonly dxMm: number; readonly dyMm: number } {
  const [dx, dy, dz] = delta;
  switch (anchorFace) {
    case 'front':
    case 'back':
      return { dxMm: dx, dyMm: dz };
    case 'left':
    case 'right':
      return { dxMm: dy, dyMm: dz };
    case 'top':
    case 'bottom':
      return { dxMm: dx, dyMm: dy };
    default:
      return { dxMm: dx, dyMm: dy };
  }
}
