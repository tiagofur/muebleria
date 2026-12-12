/**
 * HPP250 CAD4 r5 lab receiver-specific PTX emission policy (#790).
 *
 * The policy centralizes machine/profile-driven numeric overrides and record-shape
 * decisions that the generic cut-plan compiler projects without inferring from
 * names, geometry, or implicit defaults.
 */

export const PTX_RECEIVER_FIELD_SOURCE = {
  FROM_MACHINE_PROFILE: 'FROM_MACHINE_PROFILE',
  FROM_MATERIAL: 'FROM_MATERIAL',
  FROM_CUTPLAN_GEOMETRY: 'FROM_CUTPLAN_GEOMETRY',
  OMIT_NO_OVERRIDE: 'OMIT_NO_OVERRIDE',
} as const;

export type PtxReceiverFieldSource =
  (typeof PTX_RECEIVER_FIELD_SOURCE)[keyof typeof PTX_RECEIVER_FIELD_SOURCE];

export type PtxReceiverMaterialFieldName =
  | 'BOOK'
  | 'KERF_RIP'
  | 'KERF_XCT'
  | 'TRIM_FRIP'
  | 'TRIM_VRIP'
  | 'TRIM_FXCT'
  | 'TRIM_VXCT'
  | 'TRIM_HEAD'
  | 'TRIM_FRCT'
  | 'TRIM_VRCT'
  | 'RULE1'
  | 'RULE2'
  | 'RULE3'
  | 'RULE4';

export type PtxReceiverRecordFamily =
  | 'JOBS'
  | 'PARTS_REQ'
  | 'PARTS_INF'
  | 'PARTS_UDI'
  | 'BOARDS'
  | 'MATERIALS'
  | 'OFFCUTS'
  | 'PATTERNS'
  | 'CUTS';

export interface PtxReceiverNumberFieldPolicy {
  readonly source: PtxReceiverFieldSource;
  /**
   * Source-dependent numeric policy:
   * - FROM_MACHINE_PROFILE: supported now; required emitted value.
   * - FROM_CUTPLAN_GEOMETRY: supported now only for executed geometry TRIM
   *   fields; optional expected receiver value used only as a constraint;
   *   emitted bytes still come from executed geometry.
   * - OMIT_NO_OVERRIDE: supported now; must be absent.
   * - FROM_MATERIAL: reserved contract; fail-closed until real material
   *   resolution wiring exists.
   */
  readonly value?: number;
}

export type PtxReceiverMaterialFieldPolicies = Readonly<
  Record<PtxReceiverMaterialFieldName, PtxReceiverNumberFieldPolicy>
>;

export interface PtxReceiverRecordShapePolicy {
  readonly familyOrder: readonly PtxReceiverRecordFamily[];
  readonly requireBookMaxBookCoherence: boolean;
  readonly emitCutComments: boolean;
}

export interface PtxReceiverPolicy {
  readonly id: string;
  readonly materialFields: PtxReceiverMaterialFieldPolicies;
  readonly recordShape: PtxReceiverRecordShapePolicy;
}

export const HPP250_CAD4_R5_LAB_RECEIVER_POLICY = {
  id: 'HPP250_CAD4_R5_LAB',
  materialFields: {
    BOOK: { source: PTX_RECEIVER_FIELD_SOURCE.FROM_MACHINE_PROFILE, value: 3 },
    KERF_RIP: {
      source: PTX_RECEIVER_FIELD_SOURCE.FROM_MACHINE_PROFILE,
      value: 4.4,
    },
    KERF_XCT: {
      source: PTX_RECEIVER_FIELD_SOURCE.FROM_MACHINE_PROFILE,
      value: 4.4,
    },
    TRIM_FRIP: {
      source: PTX_RECEIVER_FIELD_SOURCE.FROM_CUTPLAN_GEOMETRY,
      value: 10,
    },
    TRIM_VRIP: { source: PTX_RECEIVER_FIELD_SOURCE.FROM_CUTPLAN_GEOMETRY, value: 0 },
    TRIM_FXCT: {
      source: PTX_RECEIVER_FIELD_SOURCE.FROM_CUTPLAN_GEOMETRY,
      value: 10,
    },
    TRIM_VXCT: { source: PTX_RECEIVER_FIELD_SOURCE.FROM_CUTPLAN_GEOMETRY, value: 0 },
    TRIM_HEAD: {
      source: PTX_RECEIVER_FIELD_SOURCE.OMIT_NO_OVERRIDE,
    },
    TRIM_FRCT: {
      source: PTX_RECEIVER_FIELD_SOURCE.OMIT_NO_OVERRIDE,
    },
    TRIM_VRCT: { source: PTX_RECEIVER_FIELD_SOURCE.OMIT_NO_OVERRIDE },
    RULE1: { source: PTX_RECEIVER_FIELD_SOURCE.FROM_MACHINE_PROFILE, value: 6 },
    RULE2: { source: PTX_RECEIVER_FIELD_SOURCE.FROM_MACHINE_PROFILE, value: 1 },
    RULE3: { source: PTX_RECEIVER_FIELD_SOURCE.FROM_MACHINE_PROFILE, value: 1 },
    RULE4: { source: PTX_RECEIVER_FIELD_SOURCE.FROM_MACHINE_PROFILE, value: 1 },
  },
  recordShape: {
    familyOrder: [
      'JOBS',
      'PARTS_REQ',
      'PARTS_INF',
      'PARTS_UDI',
      'BOARDS',
      'MATERIALS',
      'OFFCUTS',
      'PATTERNS',
      'CUTS',
    ],
    requireBookMaxBookCoherence: true,
    emitCutComments: false,
  },
} as const satisfies PtxReceiverPolicy;

/**
 * #793 — PRODUCTIVE r5 receiver policy candidate. Same approved values as the
 * frozen LAB policy (#790/#791 golden), but a SEPARATE identity so the lab
 * golden's policy stays byte-frozen while the productive route pins its own
 * receiverPolicyId in the profile dimension and the field pack manifests.
 *
 * Deliberately NOT copied from the field samples (THICK+0.3, BOARDS.COST,
 * STK_FLAG, NOTES, TRIM_HEAD=20/TRIM_FRCT=20/TRIM_VRCT=0): those carry no new
 * authority — the recut trio stays OMIT_NO_OVERRIDE per the #790 contract.
 */
export const HPP250_CAD4_R5_CANDIDATE_RECEIVER_POLICY = {
  id: 'HPP250-CAD4-R5-CANDIDATE',
  materialFields: {
    BOOK: { source: PTX_RECEIVER_FIELD_SOURCE.FROM_MACHINE_PROFILE, value: 3 },
    KERF_RIP: {
      source: PTX_RECEIVER_FIELD_SOURCE.FROM_MACHINE_PROFILE,
      value: 4.4,
    },
    KERF_XCT: {
      source: PTX_RECEIVER_FIELD_SOURCE.FROM_MACHINE_PROFILE,
      value: 4.4,
    },
    TRIM_FRIP: {
      source: PTX_RECEIVER_FIELD_SOURCE.FROM_CUTPLAN_GEOMETRY,
      value: 10,
    },
    TRIM_VRIP: { source: PTX_RECEIVER_FIELD_SOURCE.FROM_CUTPLAN_GEOMETRY, value: 0 },
    TRIM_FXCT: {
      source: PTX_RECEIVER_FIELD_SOURCE.FROM_CUTPLAN_GEOMETRY,
      value: 10,
    },
    TRIM_VXCT: { source: PTX_RECEIVER_FIELD_SOURCE.FROM_CUTPLAN_GEOMETRY, value: 0 },
    TRIM_HEAD: {
      source: PTX_RECEIVER_FIELD_SOURCE.OMIT_NO_OVERRIDE,
    },
    TRIM_FRCT: {
      source: PTX_RECEIVER_FIELD_SOURCE.OMIT_NO_OVERRIDE,
    },
    TRIM_VRCT: { source: PTX_RECEIVER_FIELD_SOURCE.OMIT_NO_OVERRIDE },
    RULE1: { source: PTX_RECEIVER_FIELD_SOURCE.FROM_MACHINE_PROFILE, value: 6 },
    RULE2: { source: PTX_RECEIVER_FIELD_SOURCE.FROM_MACHINE_PROFILE, value: 1 },
    RULE3: { source: PTX_RECEIVER_FIELD_SOURCE.FROM_MACHINE_PROFILE, value: 1 },
    RULE4: { source: PTX_RECEIVER_FIELD_SOURCE.FROM_MACHINE_PROFILE, value: 1 },
  },
  recordShape: {
    familyOrder: [
      'JOBS',
      'PARTS_REQ',
      'PARTS_INF',
      'PARTS_UDI',
      'BOARDS',
      'MATERIALS',
      'OFFCUTS',
      'PATTERNS',
      'CUTS',
    ],
    requireBookMaxBookCoherence: true,
    emitCutComments: false,
  },
} as const satisfies PtxReceiverPolicy;

/** Receiver policy identity the productive r5 profile dimension pins. */
export const HPP250_CAD4_R5_CANDIDATE_POLICY_ID = 'HPP250-CAD4-R5-CANDIDATE' as const;

export const PTX_RECEIVER_REQUIRED_MATERIAL_FIELDS: readonly PtxReceiverMaterialFieldName[] = [
  'BOOK',
  'KERF_RIP',
  'KERF_XCT',
  'TRIM_FRIP',
  'TRIM_VRIP',
  'TRIM_FXCT',
  'TRIM_VXCT',
  'TRIM_HEAD',
  'TRIM_FRCT',
  'TRIM_VRCT',
  'RULE1',
  'RULE2',
  'RULE3',
  'RULE4',
];

export const PTX_RECEIVER_GEOMETRY_TRIM_FIELDS = [
  'TRIM_FRIP',
  'TRIM_VRIP',
  'TRIM_FXCT',
  'TRIM_VXCT',
] as const satisfies readonly PtxReceiverMaterialFieldName[];

export function requiredReceiverNumber(
  policy: PtxReceiverPolicy,
  fieldName: PtxReceiverMaterialFieldName,
): number {
  const fieldPolicy = policy.materialFields[fieldName];

  if (
    !fieldPolicy ||
    fieldPolicy.source === PTX_RECEIVER_FIELD_SOURCE.OMIT_NO_OVERRIDE
  ) {
    throw new Error(`Missing required PTX receiver numeric field: ${fieldName}`);
  }

  if (fieldPolicy.value === undefined || !Number.isFinite(fieldPolicy.value)) {
    throw new Error(`Missing required PTX receiver numeric value: ${fieldName}`);
  }

  return fieldPolicy.value;
}

export function optionalReceiverExpectedNumber(
  policy: PtxReceiverPolicy,
  fieldName: PtxReceiverMaterialFieldName,
): number | undefined {
  const fieldPolicy = policy.materialFields[fieldName];
  if (!fieldPolicy || fieldPolicy.source === PTX_RECEIVER_FIELD_SOURCE.OMIT_NO_OVERRIDE) {
    return undefined;
  }
  if (fieldPolicy.value !== undefined && !Number.isFinite(fieldPolicy.value)) {
    throw new Error(`Invalid PTX receiver numeric value: ${fieldName}`);
  }
  return fieldPolicy.value;
}

/**
 * #1817 — the single saw kerf a receiver policy pins, keyed by the policy id
 * a profile dimension declares. The plan generated for that output must use
 * exactly this kerf (the compiler's `kerf_not_uniform` gate), so the cutting
 * panel seeds a NEW plan with it. Undefined when the id is unknown or the
 * policy's rip and crosscut kerfs differ (no single value to seed).
 */
export function receiverPolicyUniformKerfMm(policyId: unknown): number | undefined {
  const policy: PtxReceiverPolicy | undefined =
    policyId === HPP250_CAD4_R5_CANDIDATE_POLICY_ID ? HPP250_CAD4_R5_CANDIDATE_RECEIVER_POLICY : undefined;
  if (!policy) return undefined;
  const rip = optionalReceiverExpectedNumber(policy, 'KERF_RIP');
  const crosscut = optionalReceiverExpectedNumber(policy, 'KERF_XCT');
  if (rip === undefined || crosscut === undefined || rip !== crosscut) return undefined;
  return rip;
}

/** #1817 — the cut plan's trim margins, in the optimizer's sheet frame. */
export interface ReceiverPolicyCutTrimMm {
  readonly topMm: number;
  readonly bottomMm: number;
  readonly leftMm: number;
  readonly rightMm: number;
}

/**
 * #1817 — the trim margins a receiver policy pins from the cut-plan geometry,
 * projected onto the optimizer's trim config: the leading rip band (TRIM_FRIP)
 * is the bottom margin, the trailing one (TRIM_VRIP) the top; the leading
 * crosscut band (TRIM_FXCT) the left, the trailing one (TRIM_VXCT) the right —
 * the same frame the compiler reads back as `trim_geometry_mismatch`.
 * Undefined unless all four slots are pinned from geometry.
 */
export function cutTrimFromReceiverPolicy(policy: PtxReceiverPolicy): ReceiverPolicyCutTrimMm | undefined {
  const geometry = (field: PtxReceiverMaterialFieldName): number | undefined => {
    const fieldPolicy = policy.materialFields[field];
    return fieldPolicy?.source === PTX_RECEIVER_FIELD_SOURCE.FROM_CUTPLAN_GEOMETRY
      ? optionalReceiverExpectedNumber(policy, field)
      : undefined;
  };
  const bottomMm = geometry('TRIM_FRIP');
  const topMm = geometry('TRIM_VRIP');
  const leftMm = geometry('TRIM_FXCT');
  const rightMm = geometry('TRIM_VXCT');
  if (bottomMm === undefined || topMm === undefined || leftMm === undefined || rightMm === undefined) {
    return undefined;
  }
  return { topMm, bottomMm, leftMm, rightMm };
}

/** #1817 — `cutTrimFromReceiverPolicy` keyed by a profile's policy id. */
export function receiverPolicyCutTrimMm(policyId: unknown): ReceiverPolicyCutTrimMm | undefined {
  return policyId === HPP250_CAD4_R5_CANDIDATE_POLICY_ID
    ? cutTrimFromReceiverPolicy(HPP250_CAD4_R5_CANDIDATE_RECEIVER_POLICY)
    : undefined;
}
