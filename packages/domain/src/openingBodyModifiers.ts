/**
 * Opening body modifiers resolver (#1132) — applies the body modifiers
 * DECLARED by the Opening Profiles (data, not logic) onto the #1131 layout
 * resolution, producing the exact per-role effects. Shared with the Go
 * engine through contracts/openingBodyModifiers.contract.json (one
 * authority; TS parity only, never a second resolver — ADR-0009).
 *
 * Addressing is by ConstructiveRole vocabulary (#1052: horizontal | lateral
 * | shelf | back | door | divider | custom) — never by name; a role outside
 * the vocabulary fails closed (the doc's conceptual «techo» is not an
 * address).
 *
 * Effect rules (pinned by the fixture):
 *   - depth_reduction: only at a top/bottom boundary (the horizontal panel
 *     sitting behind the profile at that edge is shortened by the exact
 *     declared value). The value is EITHER the modifier's explicit
 *     depthReductionMm OR — #1317, effect "depth_reduction" with no value —
 *     the profile's own declared profileDepthMm, so the discount follows
 *     the pinned datasheet and is never an engine constant. A depth
 *     reduction at a between boundary is an incompatible input; so is a
 *     valueless declaration on a profile whose datasheet depth is absent.
 *   - notch: requires height + depth + NotchAt complete; NotchAt must match
 *     the boundary kind (top_front⇒top at offset 0, bottom_front⇒bottom at
 *     the available-region end, front_boundary⇒between at the end of the
 *     zone below the boundary) and the profile must declare the boundary
 *     kind among its compatible placements.
 *   - bevel (#1327 slice 3): the italian gola's declared 45° door cut —
 *     angle + size + at complete, ONLY a 45° angle, at top_front/bottom_front
 *     matching the boundary kind. The door is the effect's only geometry
 *     consumer (the Go layout pass fail-closes any other role).
 *
 * The same effect on the same role+boundary applies ONCE: identical
 * duplicate declarations deduplicate; distinct values for the same target
 * are OPENING_BODY_MODIFIER_CONFLICT — L on top + C between never double a
 * reduction. Baseline (no grips) resolves to zero modifiers. Fail-closed:
 * unknown role, incomplete notch, incompatible position/effect/boundary
 * (OPENING_BODY_MODIFIER_INVALID), profile mounted at an undeclared boundary
 * kind (OPENING_BODY_MODIFIER_PLACEMENT_INVALID). Nothing is invented.
 */

import {
  OPENING_FRONT_CONTRACT,
  type OpeningResolutionErrorCode,
} from './openingFront';
import type { OpeningFrontLayout } from './openingFrontLayout';

export type OpeningModifierEffect = 'depth_reduction' | 'notch' | 'bevel';

/** #1327 slice 3: the only bevel angle with a geometry consumer — the
 * resolver refuses any other value instead of guessing an intent the
 * pipeline cannot materialize. */
export const OPENING_BEVEL_ANGLE_DEG_V1 = 45;

/** The position CLASS a profile declares; the resolver combines it with the
 * boundary into the exact offset. */
export type OpeningNotchAt = 'top_front' | 'bottom_front' | 'front_boundary';

/** Contract shape of a declared modifier (the persisted entity maps onto
 * this — one vocabulary, no third shape). */
export type OpeningContractBodyModifier = {
  /** Constructive role, never a name (#1052). */
  readonly role: string;
  /** Names the effect explicitly; with depthReductionMm absent it declares
   * the DERIVED reduction (#1317): the profile's own profileDepthMm.
   * Declared values must agree with the carried fields — a contradiction
   * fails closed. */
  readonly effect?: string;
  readonly depthReductionMm?: number;
  readonly notchHeightMm?: number;
  readonly notchDepthMm?: number;
  readonly notchAt?: string;
  /** #1530 (§14.6): 'strip_thickness' replaces notchDepthMm — the depth is
   * the thickness the furniture's strip resolves to. */
  readonly notchDepthSource?: string;
  /** Added to both notch dimensions. */
  readonly notchClearanceMm?: number;
  /** #1327 slice 3: the declared 45° door bevel (italian gola). bevelAt is
   * the door edge class (top_front | bottom_front, or front_boundary at a
   * between boundary since #1532) and must agree with the mounted boundary
   * kind. */
  readonly bevelAngleDeg?: number;
  readonly bevelSizeMm?: number;
  readonly bevelAt?: string;
};

/** The library slice the body-modifier resolution consumes (a projection of
 * the #1130 entity — the storage layer maps it). profileDepthMm /
 * profileHeightMm (#1317) are the datasheet envelope the depth reduction
 * derives from; zero/absent = the declaration does not exist (the truthful
 * absence, never an invented default). */
export type OpeningProfileBodyData = {
  readonly profileId: string;
  readonly compatiblePlacements: readonly string[];
  readonly profileDepthMm?: number;
  readonly profileHeightMm?: number;
  readonly bodyModifiers: readonly OpeningContractBodyModifier[];
};

/** One exact effect: stable identity (effect|role|boundary), target
 * constructive role, provenance (profile + boundary) and the complete
 * geometry the manufacturing pipeline consumes. */
export type ResolvedOpeningBodyModifier = {
  readonly effect: OpeningModifierEffect;
  readonly role: string;
  readonly profileId: string;
  readonly boundary: string;
  readonly depthReductionMm?: number;
  /** The profile's declared vertical envelope: the front band the layout
   * consumer computes the reduction with (#1317). Absent on notches. */
  readonly profileHeightMm?: number;
  readonly notchHeightMm?: number;
  readonly notchDepthMm?: number;
  /** 'strip_thickness' leaves notchDepthMm absent: the layout pass completes
   * it with the strip's effective thickness plus notchClearanceMm.
   * notchHeightMm already includes the clearance. */
  readonly notchDepthSource?: string;
  readonly notchClearanceMm?: number;
  /** Offset along the front axis from the available-region start (same
   * coordinate system as the #1131 fronts' offsetMm). */
  readonly notchOffsetMm?: number;
  /** #1327 slice 3: the resolved bevel — always 45 in v1 with the wedge's
   * equal legs in mm; the door edge comes from the carried boundary kind. */
  readonly bevelAngleDeg?: number;
  readonly bevelSizeMm?: number;
};

export type OpeningBodyModifierErrorCode =
  | OpeningResolutionErrorCode
  | 'OPENING_BODY_MODIFIER_INVALID'
  | 'OPENING_BODY_MODIFIER_CONFLICT'
  | 'OPENING_BODY_MODIFIER_PLACEMENT_INVALID';

export type OpeningBodyModifierResolutionResult =
  | { readonly ok: true; readonly modifiers: readonly ResolvedOpeningBodyModifier[] }
  | { readonly ok: false; readonly errorCode: OpeningBodyModifierErrorCode; readonly message: string };

/** The #1052 ConstructiveRole vocabulary (mirrors the editor's select
 * options and the Go engine's validate map). */
const CONSTRUCTIVE_ROLES: readonly string[] = [
  'horizontal',
  'lateral',
  'shelf',
  'back',
  'door',
  'divider',
  'custom',
];

const boundaryKindOf = (boundaryKey: string): string => {
  const index = boundaryKey.indexOf(':');
  return index === -1 ? boundaryKey : boundaryKey.slice(0, index);
};

const placementCompatible = (placements: readonly string[], kind: string): boolean =>
  placements.some((placement) => placement === kind);

const identityOf = (modifier: ResolvedOpeningBodyModifier): string =>
  `${modifier.effect}|${modifier.role}|${modifier.boundary}`;

const sameEffect = (
  a: ResolvedOpeningBodyModifier,
  b: ResolvedOpeningBodyModifier,
): boolean => {
  if (a.effect !== b.effect) {
    return false;
  }
  if (a.effect === 'depth_reduction') {
    return a.depthReductionMm === b.depthReductionMm && a.profileHeightMm === b.profileHeightMm;
  }
  if (a.effect === 'bevel') {
    return a.bevelAngleDeg === b.bevelAngleDeg && a.bevelSizeMm === b.bevelSizeMm;
  }
  return (
    a.notchHeightMm === b.notchHeightMm &&
    a.notchDepthMm === b.notchDepthMm &&
    a.notchDepthSource === b.notchDepthSource &&
    a.notchClearanceMm === b.notchClearanceMm &&
    a.notchOffsetMm === b.notchOffsetMm
  );
};

/**
 * Resolve the declared body modifiers of every profile mounted in the
 * layout onto exact per-role effects. Pure, deterministic; identical to the
 * Go engine through the shared fixture.
 */
export function resolveOpeningBodyModifiers(
  layout: OpeningFrontLayout,
  profiles: readonly OpeningProfileBodyData[],
): OpeningBodyModifierResolutionResult {
  const profileByID = new Map(profiles.map((p) => [p.profileId, p] as const));
  const profileByBoundary = new Map<string, string>();
  for (const front of layout.fronts) {
    for (const grip of front.grips) {
      profileByBoundary.set(grip.boundary, grip.profileId);
    }
  }

  const resolved: ResolvedOpeningBodyModifier[] = [];
  const seen = new Map<string, ResolvedOpeningBodyModifier>();
  for (const boundary of layout.resolution.boundaries) {
    const profileId = profileByBoundary.get(boundary.boundary);
    if (profileId === undefined) {
      continue;
    }
    const profile = profileByID.get(profileId);
    if (!profile) {
      return fail('OPENING_PROFILE_UNKNOWN', `perfil desconocido ${profileId}`);
    }
    // #1287: an ABSENT declared slice resolves no effects and guards
    // nothing — the truthful absence, never a blocked resolution.
    if (profile.bodyModifiers.length === 0) {
      continue;
    }
    const kind = boundaryKindOf(boundary.boundary);
    if (!placementCompatible(profile.compatiblePlacements, kind)) {
      return fail(
        'OPENING_BODY_MODIFIER_PLACEMENT_INVALID',
        `el perfil ${profileId} no declara compatible la frontera ${kind}`,
      );
    }
    for (const modifier of profile.bodyModifiers) {
      const effect = resolveEffect(modifier, kind, layout.resolution.availableFrontHeightMm, layout.fronts, boundary.boundary, profile);
      if (!effect.ok) {
        return effect;
      }
      const resolvedModifier: ResolvedOpeningBodyModifier = {
        ...effect.modifier,
        profileId,
        boundary: boundary.boundary,
      };
      const key = identityOf(resolvedModifier);
      const previous = seen.get(key);
      if (previous) {
        if (sameEffect(previous, resolvedModifier)) {
          continue;
        }
        return fail(
          'OPENING_BODY_MODIFIER_CONFLICT',
          `el perfil ${profileId} declara valores distintos para ${key}`,
        );
      }
      seen.set(key, resolvedModifier);
      resolved.push(resolvedModifier);
    }
  }
  return { ok: true, modifiers: resolved };
}

function resolveEffect(
  modifier: OpeningContractBodyModifier,
  boundaryKind: string,
  availableFrontHeightMm: number,
  fronts: OpeningFrontLayout['fronts'],
  boundaryKey: string,
  profile: OpeningProfileBodyData,
): { readonly ok: true; readonly modifier: Omit<ResolvedOpeningBodyModifier, 'profileId' | 'boundary'> } | { readonly ok: false; readonly errorCode: OpeningBodyModifierErrorCode; readonly message: string } {
  if (!CONSTRUCTIVE_ROLES.includes(modifier.role)) {
    return fail(
      'OPENING_BODY_MODIFIER_INVALID',
      `el rol constructivo "${modifier.role}" no es válido (vocabulario ConstructiveRole, nunca nombres)`,
    );
  }
  const declaresNotch =
    modifier.notchHeightMm !== undefined ||
    modifier.notchDepthMm !== undefined ||
    modifier.notchAt !== undefined ||
    modifier.notchDepthSource !== undefined ||
    modifier.notchClearanceMm !== undefined;
  const declaresBevel =
    modifier.bevelAngleDeg !== undefined ||
    modifier.bevelSizeMm !== undefined ||
    modifier.bevelAt !== undefined;
  // The declared effect must agree with the carried fields — a contradiction
  // fails closed, never a guessed intent.
  if (
    modifier.effect !== undefined &&
    modifier.effect !== 'depth_reduction' &&
    modifier.effect !== 'notch' &&
    modifier.effect !== 'bevel'
  ) {
    return fail('OPENING_BODY_MODIFIER_INVALID', `el efecto "${modifier.effect}" no es válido`);
  }
  const band = profile.profileHeightMm ?? 0;
  // Go marshals profileHeightMm omitempty: 0 stays absent on the wire — the
  // truthful absence of a declared band, not a zero one.
  const depthModifier = (depthReductionMm: number): Omit<ResolvedOpeningBodyModifier, 'profileId' | 'boundary'> =>
    band > 0
      ? { effect: 'depth_reduction', role: modifier.role, depthReductionMm, profileHeightMm: band }
      : { effect: 'depth_reduction', role: modifier.role, depthReductionMm };
  const declaresDepth = modifier.depthReductionMm !== undefined || modifier.effect === 'depth_reduction';
  if (declaresDepth) {
    if (modifier.effect !== undefined && modifier.effect !== 'depth_reduction') {
      return fail('OPENING_BODY_MODIFIER_INVALID', `el efecto "${modifier.effect}" contradice los campos declarados del modifier`);
    }
    if (declaresNotch) {
      return fail('OPENING_BODY_MODIFIER_INVALID', 'un modifier declara reducción de profundidad y saque a la vez');
    }
    if (declaresBevel) {
      return fail('OPENING_BODY_MODIFIER_INVALID', 'un modifier declara reducción de profundidad y bisel a la vez');
    }
    if (boundaryKind !== 'top' && boundaryKind !== 'bottom') {
      return fail(
        'OPENING_BODY_MODIFIER_INVALID',
        `la reducción de profundidad no aplica en la frontera ${boundaryKind}`,
      );
    }
    if (modifier.depthReductionMm !== undefined) {
      if (modifier.depthReductionMm <= 0) {
        return fail('OPENING_BODY_MODIFIER_INVALID', 'la reducción de profundidad debe ser mayor a 0');
      }
      return { ok: true, modifier: depthModifier(modifier.depthReductionMm) };
    }
    // #1317: the value IS the pinned datasheet depth — one source of truth,
    // no engine constant. A profile whose datasheet depth is absent has no
    // derivation source (fail-closed; the band's height, a geometry
    // concern, fails closed in the layout pass).
    const source = profile.profileDepthMm ?? 0;
    if (source <= 0) {
      return fail(
        'OPENING_BODY_MODIFIER_INVALID',
        `el perfil ${profile.profileId} no declara profile_depth_mm; la reducción derivada no tiene fuente`,
      );
    }
    return { ok: true, modifier: depthModifier(source) };
  }
  if (modifier.effect === 'notch' || declaresNotch) {
    if (declaresBevel) {
      return fail('OPENING_BODY_MODIFIER_INVALID', 'un modifier declara saque y bisel a la vez');
    }
    const fromStrip = modifier.notchDepthSource === 'strip_thickness';
    if (modifier.notchDepthSource !== undefined && !fromStrip) {
      return fail('OPENING_BODY_MODIFIER_INVALID', `la fuente de profundidad del saque "${modifier.notchDepthSource}" no es válida`);
    }
    if (fromStrip && modifier.notchDepthMm !== undefined) {
      return fail('OPENING_BODY_MODIFIER_INVALID', 'el saque toma su profundidad del espesor de la tira; no declares otra');
    }
    if (
      modifier.notchHeightMm === undefined ||
      (modifier.notchDepthMm === undefined && !fromStrip) ||
      modifier.notchAt === undefined
    ) {
      return fail('OPENING_BODY_MODIFIER_INVALID', 'el saque exige alto, profundidad y posición completos');
    }
    if (modifier.notchHeightMm <= 0 || (modifier.notchDepthMm !== undefined && modifier.notchDepthMm <= 0)) {
      return fail('OPENING_BODY_MODIFIER_INVALID', 'el saque exige alto y profundidad mayores a 0');
    }
    const clearance = modifier.notchClearanceMm ?? 0;
    if (clearance < 0) {
      return fail('OPENING_BODY_MODIFIER_INVALID', 'la holgura del saque no puede ser negativa');
    }
    const offset = resolveNotchOffset(modifier.notchAt as OpeningNotchAt, boundaryKind, availableFrontHeightMm, fronts, boundaryKey);
    if (typeof offset !== 'number') {
      return offset;
    }
    return {
      ok: true,
      modifier: {
        effect: 'notch',
        role: modifier.role,
        notchHeightMm: modifier.notchHeightMm + clearance,
        ...(modifier.notchDepthMm !== undefined
          ? { notchDepthMm: modifier.notchDepthMm + clearance }
          : { notchDepthSource: 'strip_thickness', ...(clearance > 0 ? { notchClearanceMm: clearance } : {}) }),
        notchOffsetMm: offset,
      },
    };
  }
  // #1327 slice 3: the bevel declares angle + size + edge COMPLETE, and v1
  // materializes only the italian gola's 45° cut — any other angle is a
  // declared intent without a geometry consumer, never a default.
  if (modifier.effect === 'bevel' || declaresBevel) {
    if (modifier.bevelAngleDeg === undefined || modifier.bevelSizeMm === undefined || modifier.bevelAt === undefined) {
      return fail('OPENING_BODY_MODIFIER_INVALID', 'el bisel exige ángulo, tamaño y posición completos');
    }
    if (modifier.bevelAngleDeg !== OPENING_BEVEL_ANGLE_DEG_V1) {
      return fail(
        'OPENING_BODY_MODIFIER_INVALID',
        `el bisel a ${modifier.bevelAngleDeg}° no tiene consumidor de geometría en v1 (sólo 45°)`,
      );
    }
    if (modifier.bevelSizeMm <= 0) {
      return fail('OPENING_BODY_MODIFIER_INVALID', 'el bisel exige un tamaño mayor a 0');
    }
    if (modifier.bevelAt === 'top_front') {
      // #1532: at a between boundary the bevel cuts the TOP edge of every
      // front just below the edge (§14.4.1) — the layout pass reads the real
      // edge from the boards' stack.
      if (boundaryKind !== 'top' && boundaryKind !== 'between') {
        return fail('OPENING_BODY_MODIFIER_INVALID', `el bisel top_front no aplica en la frontera ${boundaryKind}`);
      }
    } else if (modifier.bevelAt === 'front_boundary') {
      if (boundaryKind !== 'between') {
        return fail('OPENING_BODY_MODIFIER_INVALID', `el bisel front_boundary no aplica en la frontera ${boundaryKind}`);
      }
    } else if (modifier.bevelAt === 'bottom_front') {
      if (boundaryKind !== 'bottom') {
        return fail('OPENING_BODY_MODIFIER_INVALID', `el bisel bottom_front no aplica en la frontera ${boundaryKind}`);
      }
    } else {
      return fail('OPENING_BODY_MODIFIER_INVALID', `la posición de bisel "${modifier.bevelAt}" no es válida`);
    }
    return {
      ok: true,
      modifier: {
        effect: 'bevel',
        role: modifier.role,
        bevelAngleDeg: modifier.bevelAngleDeg,
        bevelSizeMm: modifier.bevelSizeMm,
      },
    };
  }
  return fail('OPENING_BODY_MODIFIER_INVALID', 'el modifier no declara ningún efecto');
}

function resolveNotchOffset(
  notchAt: OpeningNotchAt,
  boundaryKind: string,
  availableFrontHeightMm: number,
  fronts: OpeningFrontLayout['fronts'],
  boundaryKey: string,
): number | { readonly ok: false; readonly errorCode: OpeningBodyModifierErrorCode; readonly message: string } {
  switch (notchAt) {
    case 'top_front':
      // #1532: at a between boundary the side notch hangs from the bottom
      // edge of the front above each between edge — the layout pass reads
      // the real edges from the boards' stack, so the offset stays 0.
      if (boundaryKind !== 'top' && boundaryKind !== 'between') {
        return fail(
          'OPENING_BODY_MODIFIER_INVALID',
          `el saque top_front no aplica en la frontera ${boundaryKind}`,
        );
      }
      return 0;
    case 'bottom_front':
      if (boundaryKind !== 'bottom') {
        return fail(
          'OPENING_BODY_MODIFIER_INVALID',
          `el saque bottom_front no aplica en la frontera ${boundaryKind}`,
        );
      }
      return availableFrontHeightMm;
    case 'front_boundary': {
      if (boundaryKind !== 'between') {
        return fail(
          'OPENING_BODY_MODIFIER_INVALID',
          `el saque front_boundary no aplica en la frontera ${boundaryKind}`,
        );
      }
      // The boundary sits at the end of the zone it grips from below.
      for (const front of fronts) {
        for (const grip of front.grips) {
          if (grip.boundary === boundaryKey && grip.side === 'below') {
            return front.offsetMm + front.heightMm;
          }
        }
      }
      return fail(
        'OPENING_BODY_MODIFIER_INVALID',
        `la frontera ${boundaryKey} no tiene zona debajo declarada`,
      );
    }
    default:
      return fail('OPENING_BODY_MODIFIER_INVALID', `la posición de saque "${notchAt}" no es válida`);
  }
}

function fail(
  errorCode: OpeningBodyModifierErrorCode,
  message: string,
): { readonly ok: false; readonly errorCode: OpeningBodyModifierErrorCode; readonly message: string } {
  return { ok: false, errorCode, message };
}

/** The contract id the resolution belongs to (re-exported for consumers). */
export const OPENING_BODY_MODIFIERS_CONTRACT = OPENING_FRONT_CONTRACT;
