/**
 * Factory construction policy & joinery configuration domain model (#875 / C1–C4).
 *
 * Defines the typed, versioned factory construction policy stored in the manufacturing
 * library overlay (library_overlays.overrides under the `joint.` namespace).
 *
 * Governs how a factory builds and drills cabinets on top of the shared Granete Standard
 * library without editing individual furniture definitions.
 */

import {
  HINGE_TABLE_MAX_HINGES,
  HINGE_TABLE_MIN_HINGES,
  type HingeDemandPolicy,
} from './hingeDemand';

export type JoinerySystemId =
  | 'minifix-dowel'
  | 'dowel-only'
  | 'screw-only'
  | 'minifix-only'
  | 'custom';

export type JoineryProvenance = 'library' | 'factory' | 'component' | 'exception';

export type ConstructiveRole =
  | 'lateral'
  | 'horizontal'
  | 'back'
  | 'door'
  | 'shelf'
  | 'divider'
  | 'custom';

export type ConnectionFace = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom';

export interface JointFamilyRule {
  readonly systemId: JoinerySystemId;
  readonly stationsCount: number;
  readonly startMarginMm: number;
  readonly endMarginMm: number;
  /** Spacing-derived alternative to stationsCount (#1065): each joint's
   * count derives from its real usable span (count = max(2, floor(span /
   * maxSpacing) + 1)), so furniture dimensions scale the fastener count.
   * Mutually exclusive with stationsCount; when set the engine ignores and
   * the editor must not persist stationsCount for the same rule. */
  readonly maxSpacingMm?: number;
  readonly minifixCode?: string;
  readonly dowelCode?: string;
  readonly screwCode?: string;
  readonly withDowels?: boolean;
  readonly provenance?: JoineryProvenance;
}

export interface BackPanelFamilyRule {
  readonly screwCode: string;
  readonly insetMm: number;
  readonly maxSpacingMm: number;
  /** Station margins along each perimeter run (#874 back-panel): corner
   * clearance from the run's ends, mirroring the joint families. */
  readonly startMarginMm: number;
  readonly endMarginMm: number;
  readonly provenance?: JoineryProvenance;
}

export interface ComponentConstructionOverride {
  readonly componentId: string;
  readonly constructiveRole?: ConstructiveRole;
  readonly connectionFaces?: readonly ConnectionFace[];
  readonly joinerySystemId?: string;
  readonly stationsCount?: number;
  readonly startMarginMm?: number;
  readonly endMarginMm?: number;
  /** Spacing exception (#1065): replaces the whole pattern — the resolved
   * rule derives counts from the contact span instead of a fixed count. */
  readonly maxSpacingMm?: number;
  /** #1078 C3: this component's hinge demand exception — replaces the
   * factory-wide doorHingeDemand family for this component's doors (the
   * Go override carries the same field; presence IS the override intent,
   * which is why a hingeDemand-only entry survives the readers). */
  readonly hingeDemand?: HingeDemandPolicy;
  readonly provenance?: JoineryProvenance;
}

export interface FactoryConstructionPolicy {
  readonly version: 1;
  readonly floorToSide: JointFamilyRule;
  readonly topToSide: JointFamilyRule;
  readonly shelfToSide: JointFamilyRule;
  readonly backPanel: BackPanelFamilyRule;
  /**
   * #1078/#1699: the factory-wide hinge demand policy (joint.constructionPolicy
   * .doorHingeDemand) — the rung between a hinge's own table and the library
   * ladder. Absent = inherit the library ladder. Band quantities answer to the
   * SAME 2..5 bound as a hinge table (validateConstructionPolicy flags them;
   * the Go parser rejects the overlay outright).
   */
  readonly doorHingeDemand?: HingeDemandPolicy;
  /**
   * #1714: clearance (mm, each side) a count-rule hinge keeps from a shelf or
   * an interior drawer behind its door. Absent = the library default
   * (DEFAULT_DOOR_HINGE_AVOID_CLEARANCE_MM); 0 is an explicit factory
   * decision. Go parity: FactoryConstructionPolicy.DoorHingeAvoidClearanceMm.
   */
  readonly doorHingeAvoidClearanceMm?: number;
  readonly componentOverrides?: Readonly<Record<string, ComponentConstructionOverride>>;
}

/** #1714 owner decision: 40 mm each side (mounting plate + arm). */
export const DEFAULT_DOOR_HINGE_AVOID_CLEARANCE_MM = 40;
/** #1714: upper bound — a larger clearance swallows every gap of a door. */
export const MAX_DOOR_HINGE_AVOID_CLEARANCE_MM = 300;

/** #1714: the effective hinge clearance (factory decision or default). */
export function doorHingeAvoidClearanceMm(policy: Pick<FactoryConstructionPolicy, 'doorHingeAvoidClearanceMm'> | undefined): number {
  return policy?.doorHingeAvoidClearanceMm ?? DEFAULT_DOOR_HINGE_AVOID_CLEARANCE_MM;
}

export const DEFAULT_FACTORY_CONSTRUCTION_POLICY: FactoryConstructionPolicy = {
  version: 1,
  floorToSide: {
    systemId: 'minifix-dowel',
    stationsCount: 2,
    startMarginMm: 50,
    endMarginMm: 50,
    withDowels: true,
    minifixCode: 'HER-MIN-15',
    dowelCode: 'HER-TAQ-8X30',
    provenance: 'library',
  },
  topToSide: {
    systemId: 'minifix-dowel',
    stationsCount: 2,
    startMarginMm: 50,
    endMarginMm: 50,
    withDowels: true,
    minifixCode: 'HER-MIN-15',
    dowelCode: 'HER-TAQ-8X30',
    provenance: 'library',
  },
  shelfToSide: {
    systemId: 'minifix-dowel',
    stationsCount: 2,
    startMarginMm: 50,
    endMarginMm: 50,
    withDowels: true,
    minifixCode: 'HER-MIN-15',
    dowelCode: 'HER-TAQ-8X30',
    provenance: 'library',
  },
  backPanel: {
    screwCode: 'HER-TOR-4X50',
    insetMm: 16,
    maxSpacingMm: 400,
    startMarginMm: 50,
    endMarginMm: 50,
    provenance: 'library',
  },
};

/**
 * The only overlay key prefixes this policy owns. A policy save upserts
 * exactly these and never touches other overlay keys — foreign `joint.*`
 * overrides (e.g. component-level exceptions stored outside the structured
 * blob) must survive every save (#943 review: namespace-wide stripping
 * silently destroyed them).
 */
export const CONSTRUCTION_POLICY_OWNED_KEY_PREFIXES = [
  'joint.floorToSide.',
  'joint.topToSide.',
  'joint.shelfToSide.',
  'joint.backPanel.',
] as const;

/**
 * Keys the policy owns EXACTLY (not by prefix). The structured blob must be
 * cleaned on an all-inherited save, or a stale blob resurrects factory
 * provenance after "Restaurar herencia".
 */
export const CONSTRUCTION_POLICY_OWNED_KEYS = ['joint.constructionPolicy'] as const;

/** Whether an overlay key belongs to this policy (owned keys are cleaned on save). */
export function isConstructionPolicyOwnedKey(key: string): boolean {
  return (
    CONSTRUCTION_POLICY_OWNED_KEYS.includes(key as (typeof CONSTRUCTION_POLICY_OWNED_KEYS)[number]) ||
    CONSTRUCTION_POLICY_OWNED_KEY_PREFIXES.some((prefix) => key.startsWith(prefix))
  );
}

/**
 * Flatten one joint family into its granular overlay keys. A spacing-derived
 * rule (#1065) replaces the count key — the two patterns are mutually
 * exclusive and the engine refuses a rule carrying both.
 */
function jointFamilyOverlayEntries(
  prefix: string,
  rule: JointFamilyRule,
): Record<string, unknown> {
  const overrides: Record<string, unknown> = {};
  overrides[`${prefix}.systemId`] = rule.systemId;
  if (rule.maxSpacingMm !== undefined) {
    overrides[`${prefix}.maxSpacingMm`] = rule.maxSpacingMm;
  } else {
    overrides[`${prefix}.stationsCount`] = rule.stationsCount;
  }
  overrides[`${prefix}.startMarginMm`] = rule.startMarginMm;
  overrides[`${prefix}.endMarginMm`] = rule.endMarginMm;
  if (rule.minifixCode) overrides[`${prefix}.minifixCode`] = rule.minifixCode;
  if (rule.dowelCode) overrides[`${prefix}.dowelCode`] = rule.dowelCode;
  if (rule.screwCode) overrides[`${prefix}.screwCode`] = rule.screwCode;
  if (rule.withDowels !== undefined) overrides[`${prefix}.withDowels`] = rule.withDowels;
  return overrides;
}

/** Convert a typed FactoryConstructionPolicy into flattened overlay overrides with `joint.` prefix. */
export function policyToOverlayOverrides(policy: FactoryConstructionPolicy): Record<string, unknown> {
  const overrides: Record<string, unknown> = {};

  // #1065 — the projected family rule omits stationsCount when the rule is
  // spacing-derived (mutually exclusive; the release compiler refuses a
  // rule declaring both).
  type ProjectedJointFamilyRule = Omit<JointFamilyRule, 'stationsCount'> &
    Partial<Pick<JointFamilyRule, 'stationsCount'>>;
  const structuredPolicy: {
    version: 1;
    floorToSide?: ProjectedJointFamilyRule;
    topToSide?: ProjectedJointFamilyRule;
    shelfToSide?: ProjectedJointFamilyRule;
    backPanel?: BackPanelFamilyRule;
    doorHingeDemand?: HingeDemandPolicy;
    doorHingeAvoidClearanceMm?: number;
    componentOverrides?: Readonly<Record<string, ComponentConstructionOverride>>;
  } = {
    version: policy.version,
  };

  // #1065 — the structured projection carries the spacing/count pattern
  // EXACTLY as the rule declares it: a spacing-derived rule must not persist
  // `stationsCount` (the release compiler refuses a rule declaring both),
  // so the spread drops it when maxSpacingMm is set.
  const structuredFamily = (rule: JointFamilyRule): ProjectedJointFamilyRule => {
    const { stationsCount: _omitted, ...rest } = { ...rule, provenance: 'factory' as const };
    return rule.maxSpacingMm !== undefined ? rest : { ...rule, provenance: 'factory' as const };
  };

  if (policy.floorToSide.provenance === 'factory') {
    structuredPolicy.floorToSide = structuredFamily(policy.floorToSide);
    Object.assign(overrides, jointFamilyOverlayEntries('joint.floorToSide', policy.floorToSide));
  }

  if (policy.topToSide.provenance === 'factory') {
    structuredPolicy.topToSide = structuredFamily(policy.topToSide);
    Object.assign(overrides, jointFamilyOverlayEntries('joint.topToSide', policy.topToSide));
  }

  if (policy.shelfToSide.provenance === 'factory') {
    structuredPolicy.shelfToSide = structuredFamily(policy.shelfToSide);
    Object.assign(overrides, jointFamilyOverlayEntries('joint.shelfToSide', policy.shelfToSide));
  }

  if (policy.backPanel.provenance === 'factory') {
    structuredPolicy.backPanel = { ...policy.backPanel, provenance: 'factory' };
    overrides['joint.backPanel.screwCode'] = policy.backPanel.screwCode;
    overrides['joint.backPanel.insetMm'] = policy.backPanel.insetMm;
    overrides['joint.backPanel.maxSpacingMm'] = policy.backPanel.maxSpacingMm;
    overrides['joint.backPanel.startMarginMm'] = policy.backPanel.startMarginMm;
    overrides['joint.backPanel.endMarginMm'] = policy.backPanel.endMarginMm;
  }

  // #1699 — the hinge demand family rides the structured blob (the granular
  // surface has no band-array form). Absent → the key is omitted and the
  // wholesale blob replacement IS the inheritance restore.
  if (policy.doorHingeDemand) {
    structuredPolicy.doorHingeDemand = policy.doorHingeDemand;
  }

  // #1714 — the hinge clearance is a factory decision only when set;
  // absent inherits the library default (the key is omitted).
  if (policy.doorHingeAvoidClearanceMm !== undefined) {
    structuredPolicy.doorHingeAvoidClearanceMm = policy.doorHingeAvoidClearanceMm;
  }

  if (policy.componentOverrides && Object.keys(policy.componentOverrides).length > 0) {
    structuredPolicy.componentOverrides = policy.componentOverrides;
  }

  if (
    structuredPolicy.floorToSide ||
    structuredPolicy.topToSide ||
    structuredPolicy.shelfToSide ||
    structuredPolicy.backPanel ||
    structuredPolicy.doorHingeDemand ||
    structuredPolicy.doorHingeAvoidClearanceMm !== undefined ||
    structuredPolicy.componentOverrides
  ) {
    overrides['joint.constructionPolicy'] = structuredPolicy;
  }

  return overrides;
}

/** Reconstitute a FactoryConstructionPolicy from overlay overrides, falling back to Standard defaults. */
export function overlayOverridesToPolicy(overrides: Record<string, unknown> | null | undefined): FactoryConstructionPolicy {
  if (!overrides) {
    return DEFAULT_FACTORY_CONSTRUCTION_POLICY;
  }

  // Check structured constructionPolicy first
  const structured = overrides['joint.constructionPolicy'] as Partial<FactoryConstructionPolicy> | undefined;
  if (structured && structured.version === 1) {
    return {
      version: 1,
      floorToSide: structured.floorToSide && structured.floorToSide.provenance === 'factory'
        ? storedFamilyRule(DEFAULT_FACTORY_CONSTRUCTION_POLICY.floorToSide, structured.floorToSide)
        : DEFAULT_FACTORY_CONSTRUCTION_POLICY.floorToSide,
      topToSide: structured.topToSide && structured.topToSide.provenance === 'factory'
        ? storedFamilyRule(DEFAULT_FACTORY_CONSTRUCTION_POLICY.topToSide, structured.topToSide)
        : DEFAULT_FACTORY_CONSTRUCTION_POLICY.topToSide,
      shelfToSide: structured.shelfToSide && structured.shelfToSide.provenance === 'factory'
        ? storedFamilyRule(DEFAULT_FACTORY_CONSTRUCTION_POLICY.shelfToSide, structured.shelfToSide)
        : DEFAULT_FACTORY_CONSTRUCTION_POLICY.shelfToSide,
      backPanel: structured.backPanel && structured.backPanel.provenance === 'factory'
        ? {
            ...DEFAULT_FACTORY_CONSTRUCTION_POLICY.backPanel,
            ...structured.backPanel,
            provenance: 'factory',
          }
        : DEFAULT_FACTORY_CONSTRUCTION_POLICY.backPanel,
      // #1699: read the stored factory hinge demand back — a save from the
      // web must never silently drop a policy the server governs by (#943,
      // same class as the stripped component exceptions). Deep usability is
      // the server parser's job; the editor surfaces it as validation.
      doorHingeDemand: storedHingeDemandPolicy(structured.doorHingeDemand),
      // #1714: keep the stored clearance verbatim (a save must not drop it);
      // the Go parser is the usability authority, the editor validates.
      ...(structured.doorHingeAvoidClearanceMm !== undefined && structured.doorHingeAvoidClearanceMm !== null
        ? { doorHingeAvoidClearanceMm: structured.doorHingeAvoidClearanceMm }
        : {}),
      componentOverrides: pickStoredComponentOverrides(structured.componentOverrides),
    };
  }

  // Check granular keys
  const hasFloor =
    'joint.floorToSide.systemId' in overrides
    || 'joint.floorToSide.stationsCount' in overrides
    || 'joint.floorToSide.maxSpacingMm' in overrides;
  const hasTop =
    'joint.topToSide.systemId' in overrides
    || 'joint.topToSide.stationsCount' in overrides
    || 'joint.topToSide.maxSpacingMm' in overrides;
  const hasShelf =
    'joint.shelfToSide.systemId' in overrides
    || 'joint.shelfToSide.stationsCount' in overrides
    || 'joint.shelfToSide.maxSpacingMm' in overrides;
  const hasBack =
    'joint.backPanel.screwCode' in overrides
    || 'joint.backPanel.insetMm' in overrides
    || 'joint.backPanel.maxSpacingMm' in overrides
    || 'joint.backPanel.startMarginMm' in overrides;

  return {
    version: 1,
    floorToSide: hasFloor
      ? readGranularJointFamily(overrides, 'floorToSide', DEFAULT_FACTORY_CONSTRUCTION_POLICY.floorToSide)
      : DEFAULT_FACTORY_CONSTRUCTION_POLICY.floorToSide,
    topToSide: hasTop
      ? readGranularJointFamily(overrides, 'topToSide', DEFAULT_FACTORY_CONSTRUCTION_POLICY.topToSide)
      : DEFAULT_FACTORY_CONSTRUCTION_POLICY.topToSide,
    shelfToSide: hasShelf
      ? readGranularJointFamily(overrides, 'shelfToSide', DEFAULT_FACTORY_CONSTRUCTION_POLICY.shelfToSide)
      : DEFAULT_FACTORY_CONSTRUCTION_POLICY.shelfToSide,
    backPanel: hasBack
      ? {
          screwCode: (overrides['joint.backPanel.screwCode'] as string) ?? DEFAULT_FACTORY_CONSTRUCTION_POLICY.backPanel.screwCode,
          insetMm: Number(overrides['joint.backPanel.insetMm'] ?? DEFAULT_FACTORY_CONSTRUCTION_POLICY.backPanel.insetMm),
          maxSpacingMm: Number(overrides['joint.backPanel.maxSpacingMm'] ?? DEFAULT_FACTORY_CONSTRUCTION_POLICY.backPanel.maxSpacingMm),
          startMarginMm: Number(overrides['joint.backPanel.startMarginMm'] ?? DEFAULT_FACTORY_CONSTRUCTION_POLICY.backPanel.startMarginMm),
          endMarginMm: Number(overrides['joint.backPanel.endMarginMm'] ?? DEFAULT_FACTORY_CONSTRUCTION_POLICY.backPanel.endMarginMm),
          provenance: 'factory',
        }
      : DEFAULT_FACTORY_CONSTRUCTION_POLICY.backPanel,
  };
}

/**
 * Merge one stored structured family entry over its library default,
 * mirroring the Go parser: a stored maxSpacingMm (#1065) owns the pattern
 * and zeroes the count (`usableFactoryRule`).
 */
function storedFamilyRule(fallback: JointFamilyRule, stored: JointFamilyRule): JointFamilyRule {
  const merged: JointFamilyRule = { ...fallback, ...stored, provenance: 'factory' };
  if (merged.maxSpacingMm !== undefined) {
    return { ...merged, stationsCount: 0 };
  }
  return merged;
}

/**
 * Read one joint family from the flat editor keys, mirroring the Go granular
 * parser: a stored maxSpacingMm (#1065) owns the pattern and zeroes the
 * count, exactly like `usableFactoryRule` on the server.
 */
function readGranularJointFamily(
  overrides: Record<string, unknown>,
  family: 'floorToSide' | 'topToSide' | 'shelfToSide',
  fallback: JointFamilyRule,
): JointFamilyRule {
  // The flat keys are a MULTI-WRITER merge surface: a stale spacing key
  // next to an explicit count resolves to the count (#1065: stationCount
  // explícito gana), mirroring the Go granular parser.
  const hasCountKey = `joint.${family}.stationsCount` in overrides;
  const maxSpacingMmRaw = overrides[`joint.${family}.maxSpacingMm`];
  const maxSpacingMm = !hasCountKey && maxSpacingMmRaw !== undefined ? Number(maxSpacingMmRaw) : undefined;
  return {
    systemId: (overrides[`joint.${family}.systemId`] as JoinerySystemId) ?? fallback.systemId,
    stationsCount: maxSpacingMm !== undefined
      ? 0
      : Number(overrides[`joint.${family}.stationsCount`] ?? fallback.stationsCount),
    startMarginMm: Number(overrides[`joint.${family}.startMarginMm`] ?? fallback.startMarginMm),
    endMarginMm: Number(overrides[`joint.${family}.endMarginMm`] ?? fallback.endMarginMm),
    maxSpacingMm,
    minifixCode: overrides[`joint.${family}.minifixCode`] as string | undefined,
    dowelCode: overrides[`joint.${family}.dowelCode`] as string | undefined,
    screwCode: overrides[`joint.${family}.screwCode`] as string | undefined,
    withDowels: overrides[`joint.${family}.withDowels`] as boolean | undefined,
    provenance: 'factory',
  };
}

/**
 * The stored factory hinge demand blob (#1699): read back when it is
 * structurally a band policy so the read→save cycle is lossless; anything
 * else is dead data the validator never sees — the Go parser is the one that
 * fails closed on it.
 */
function storedHingeDemandPolicy(raw: unknown): HingeDemandPolicy | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const candidate = raw as Partial<HingeDemandPolicy>;
  if (!Array.isArray(candidate.bands)) return undefined;
  return candidate as HingeDemandPolicy;
}

/**
 * Remove an override for a family or component, restoring inheritance from Granete Standard.
 * Does not copy the current value as a hidden override.
 */
export function restoreInheritance(
  policy: FactoryConstructionPolicy,
  target: 'floorToSide' | 'topToSide' | 'shelfToSide' | 'backPanel' | 'doorHingeDemand' | 'doorHingeAvoidClearanceMm' | string
): FactoryConstructionPolicy {
  if (target === 'floorToSide') {
    return { ...policy, floorToSide: DEFAULT_FACTORY_CONSTRUCTION_POLICY.floorToSide };
  }
  if (target === 'topToSide') {
    return { ...policy, topToSide: DEFAULT_FACTORY_CONSTRUCTION_POLICY.topToSide };
  }
  if (target === 'shelfToSide') {
    return { ...policy, shelfToSide: DEFAULT_FACTORY_CONSTRUCTION_POLICY.shelfToSide };
  }
  if (target === 'backPanel') {
    return { ...policy, backPanel: DEFAULT_FACTORY_CONSTRUCTION_POLICY.backPanel };
  }
  if (target === 'doorHingeAvoidClearanceMm') {
    // #1714: vuelve al estándar de librería (40 mm).
    const { doorHingeAvoidClearanceMm: _dropped, ...rest } = policy;
    return rest;
  }
  if (target === 'doorHingeDemand') {
    // #1699: no hidden copy — the family falls back to the library ladder.
    return { ...policy, doorHingeDemand: undefined };
  }

  // Component-level override removal
  if (policy.componentOverrides && target in policy.componentOverrides) {
    const next = { ...policy.componentOverrides };
    delete next[target];
    return { ...policy, componentOverrides: next };
  }

  return policy;
}

/**
 * The Go parser (#875 slice 3) stores a component entry only when it carries
 * at least one station-pattern scalar or a hinge demand exception (#1078 C3 /
 * #1699: a hingeDemand-only entry is a real factory decision) — presence of a
 * stored field IS the override intent. The client reader mirrors that drop so
 * both sides derive identical policy from one overlay, and a web save can
 * never silently strip an exception the engine governs by. Editor-only fields
 * (role, faces, system) never fabricate an entry the engine would not see.
 */
function pickStoredComponentOverrides(
  raw: unknown,
): FactoryConstructionPolicy['componentOverrides'] {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: Record<string, ComponentConstructionOverride> = {};
  for (const [componentId, entry] of Object.entries(
    raw as Record<string, Partial<ComponentConstructionOverride>>,
  )) {
    if (!entry || typeof entry !== 'object') continue;
    if (
      entry.stationsCount === undefined &&
      entry.startMarginMm === undefined &&
      entry.endMarginMm === undefined &&
      entry.maxSpacingMm === undefined &&
      // #1699 (revisión B): JSON null carries no demand — Go's parser yields
      // (nil, nil) for it and drops the entry; mirror that exactly.
      entry.hingeDemand == null
    ) {
      continue;
    }
    out[componentId] = entry as ComponentConstructionOverride;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Band rules shared by the factory-wide doorHingeDemand family and the
 * per-component hinge demand exceptions (#1699): non-empty, ascending
 * positive heights, whole quantities within the SAME 2..5 bound as a hinge's
 * own table, non-negative surge. `prefix` names the surface so the message
 * points at the offending path.
 */
function pushHingeDemandIssues(
  hingeDemand: HingeDemandPolicy,
  prefix: string,
  issues: string[],
): void {
  const bands = hingeDemand.bands ?? [];
  if (bands.length === 0) {
    issues.push(`${prefix}: bands must have at least one band`);
  }
  let previous = 0;
  bands.forEach((band, i) => {
    if (!Number.isFinite(band.upToHeightMm) || band.upToHeightMm <= 0 || band.upToHeightMm <= previous) {
      issues.push(`${prefix}: bands[${i}].upToHeightMm must be positive and ascending (previous ${previous})`);
    } else {
      previous = band.upToHeightMm;
    }
    if (
      !Number.isInteger(band.hinges) ||
      band.hinges < HINGE_TABLE_MIN_HINGES ||
      band.hinges > HINGE_TABLE_MAX_HINGES
    ) {
      issues.push(`${prefix}: bands[${i}].hinges must be an integer between ${HINGE_TABLE_MIN_HINGES} and ${HINGE_TABLE_MAX_HINGES}`);
    }
  });
  if (
    typeof hingeDemand.widthSurgeOverMm === 'number' &&
    (!Number.isFinite(hingeDemand.widthSurgeOverMm) || hingeDemand.widthSurgeOverMm < 0)
  ) {
    issues.push(`${prefix}: widthSurgeOverMm must be a non-negative number`);
  }
}

/** Validate construction policy parameters. */
export function validateConstructionPolicy(policy: FactoryConstructionPolicy): { valid: boolean; issues: string[] } {
  const issues: string[] = [];

  const checkJoint = (family: string, rule: JointFamilyRule) => {
    if (rule.maxSpacingMm !== undefined) {
      // Spacing-derived pattern (#1065): the count is derived per joint, so
      // the count bounds do not apply — but a stored count alongside a
      // spacing is the same decision made twice.
      if (!Number.isFinite(rule.maxSpacingMm) || rule.maxSpacingMm <= 0) {
        issues.push(`${family}: maxSpacingMm must be a positive finite number`);
      }
      if (rule.stationsCount > 0) {
        issues.push(`${family}: declare either stationsCount or maxSpacingMm, never both`);
      }
    } else if (rule.stationsCount < 1 || rule.stationsCount > 10) {
      issues.push(`${family}: stationsCount must be between 1 and 10`);
    }
    if (rule.startMarginMm < 10 || rule.startMarginMm > 300) {
      issues.push(`${family}: startMarginMm must be between 10mm and 300mm`);
    }
    if (rule.endMarginMm < 10 || rule.endMarginMm > 300) {
      issues.push(`${family}: endMarginMm must be between 10mm and 300mm`);
    }
    if (!rule.systemId) {
      issues.push(`${family}: systemId is required`);
    }
  };

  checkJoint('floorToSide', policy.floorToSide);
  checkJoint('topToSide', policy.topToSide);
  checkJoint('shelfToSide', policy.shelfToSide);

  if (policy.backPanel.insetMm < 0 || policy.backPanel.insetMm > 100) {
    issues.push('backPanel: insetMm must be between 0mm and 100mm');
  }
  if (policy.backPanel.maxSpacingMm < 50 || policy.backPanel.maxSpacingMm > 1000) {
    issues.push('backPanel: maxSpacingMm must be between 50mm and 1000mm');
  }
  if (policy.backPanel.startMarginMm < 10 || policy.backPanel.startMarginMm > 300) {
    issues.push('backPanel: startMarginMm must be between 10mm and 300mm');
  }
  if (policy.backPanel.endMarginMm < 10 || policy.backPanel.endMarginMm > 300) {
    issues.push('backPanel: endMarginMm must be between 10mm and 300mm');
  }

  // #1699 — the factory hinge demand family: same band rules as a hinge's
  // own table (non-empty, ascending positive heights, non-negative surge)
  // tightened to the SAME 2..5 quantity bound. Unlike a hinge table, the
  // factory family MAY name an optionRole (it consumes the group for every
  // door). The Go parser rejects the same overlay server-side — including
  // the per-component exceptions, which delegate to the same parse.
  const hingeDemand = policy.doorHingeDemand;
  if (hingeDemand) {
    pushHingeDemandIssues(hingeDemand, 'doorHingeDemand', issues);
  }

  // #1714 — same bound the Go parser enforces.
  const clearance = policy.doorHingeAvoidClearanceMm;
  if (
    clearance !== undefined &&
    (typeof clearance !== 'number' || !Number.isFinite(clearance) || clearance < 0 || clearance > MAX_DOOR_HINGE_AVOID_CLEARANCE_MM)
  ) {
    issues.push(`doorHingeAvoidClearanceMm must be between 0mm and ${MAX_DOOR_HINGE_AVOID_CLEARANCE_MM}mm`);
  }

  for (const [componentId, entry] of Object.entries(policy.componentOverrides ?? {})) {
    if (entry.stationsCount !== undefined && (entry.stationsCount < 1 || entry.stationsCount > 10)) {
      issues.push(`componentOverrides.${componentId}: stationsCount must be between 1 and 10`);
    }
    if (entry.maxSpacingMm !== undefined) {
      if (!Number.isFinite(entry.maxSpacingMm) || entry.maxSpacingMm <= 0) {
        issues.push(`componentOverrides.${componentId}: maxSpacingMm must be a positive finite number`);
      }
      if (entry.stationsCount !== undefined) {
        issues.push(`componentOverrides.${componentId}: declare either stationsCount or maxSpacingMm, never both`);
      }
    }
    if (entry.startMarginMm !== undefined && (entry.startMarginMm < 10 || entry.startMarginMm > 300)) {
      issues.push(`componentOverrides.${componentId}: startMarginMm must be between 10mm and 300mm`);
    }
    if (entry.endMarginMm !== undefined && (entry.endMarginMm < 10 || entry.endMarginMm > 300)) {
      issues.push(`componentOverrides.${componentId}: endMarginMm must be between 10mm and 300mm`);
    }
    // #1699 (revisión B): the component's hinge demand exception rides the
    // SAME 2..5 band rules — Go rejects it at parse time, so the editor must
    // flag it before any save instead of discovering it at activation.
    if (entry.hingeDemand) {
      pushHingeDemandIssues(entry.hingeDemand, `componentOverrides.${componentId}.hingeDemand`, issues);
    }
  }

  return { valid: issues.length === 0, issues };
}
