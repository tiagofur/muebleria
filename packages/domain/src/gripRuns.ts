/**
 * Gola runs across furniture (#1584, ADR-0009 Amendment 2, §15 of
 * docs/architecture/opening-front-system.md) — TS mirror of
 * backend-go/internal/domain/engine/opening_grip_runs.go. The server is the
 * authority; this mirror exists for parity (contracts/fixtures/
 * gripRuns.contract.json pins both sides, tolerances included).
 */
import {
  OPENING_CORNER_MEMBER_KEYS,
  resolveOpeningBOMMemberLine,
  type OpeningCornerMemberKey,
  type OpeningBOMMemberKey,
  type OpeningContractBOMMember,
  type OpeningResolvedBOMLine,
} from './openingBom';

export const GRIP_RUN_GAP_MIN_MM = -1;
export const GRIP_RUN_GAP_MAX_MM = 3;
export const GRIP_RUN_FRONT_TOLERANCE_MM = 2;
export const GRIP_RUN_TOP_TOLERANCE_MM = 2;
export const GRIP_RUN_ROTATION_TOLERANCE_DEG = 0.5;
export const GRIP_RUN_BOUNDARY_TOP = 'top';
export const GRIP_RUN_ISSUE_BAR_LENGTH_MISSING = 'GRIP_RUN_BAR_LENGTH_MISSING';
// #1584 slice 2 (§15.5) — corner pieces between two chains.
export const GRIP_CORNER_TOLERANCE_MM = 3;
export const GRIP_CORNER_ANGLE_TOLERANCE_DEG = 0.5;
export const GRIP_RUN_ISSUE_CORNER_PIECE_MISSING = 'GRIP_CORNER_PIECE_MISSING';
/** R10 (owner 2026-11-30): what each run end at a BLIND corner piece gives
 * up for the piece. PENDING: provisional until the AG8006 datasheet value. */
export const GRIP_CORNER_PIECE_ALLOWANCE_MM = 30;

export type GripRunEnd = 'first' | 'last';

export type GripCornerKind = 'internal' | 'external';

const EPSILON = 1e-6;
const MEMBER_KEYS: readonly OpeningBOMMemberKey[] = ['profile', 'supports', 'endCaps'];

export type GripRunBreak = 'left' | 'right';

export type GripRunCandidate = {
  readonly furnitureInstanceId: string;
  readonly roomId?: string;
  readonly translationMm: readonly [number, number, number];
  readonly rotationDeg: readonly [number, number, number];
  readonly widthMm: number;
  readonly depthMm: number;
  readonly heightMm: number;
  readonly sidePanelThicknessMm: number;
  /** Frozen top profile identity; '' never joins a run. */
  readonly profileKey: string;
  readonly breaks?: readonly GripRunBreak[];
  /** R10: the frozen top profile depth; absent/0 = no blind corner. */
  readonly profileDepthMm?: number;
};

export type GripRun = {
  readonly runId: string;
  readonly boundary: string;
  readonly memberIds: readonly string[];
  readonly lengthMm: number;
  /** Corner kind met at the first / last end (absent = exposed end). */
  readonly firstEndCorner?: GripCornerKind;
  readonly lastEndCorner?: GripCornerKind;
  /** The end whose corner piece this run buys (absent = none). */
  readonly cornerPieceEnd?: GripRunEnd;
};

export function gripRunId(boundary: string, memberIds: readonly string[]): string {
  return `gola-run:${boundary}:${[...memberIds].sort().join('+')}`;
}

const normalizeDeg = (deg: number): number => {
  let r = deg % 360;
  if (r > 180) r -= 360;
  else if (r <= -180) r += 360;
  return r;
};

const direction = (c: GripRunCandidate): [number, number] => {
  const rad = (c.rotationDeg[2] * Math.PI) / 180;
  return [Math.cos(rad), Math.sin(rad)];
};

const dot2 = (t: readonly [number, number, number], v: readonly [number, number]): number => t[0] * v[0] + t[1] * v[1];

const roomOf = (c: GripRunCandidate): string => c.roomId ?? '';

/** Whether B follows A in a run (§15.2); the gap along A's direction. */
function neighbours(a: GripRunCandidate, b: GripRunCandidate): number | null {
  if (a.profileKey === '' || a.profileKey !== b.profileKey || roomOf(a) !== roomOf(b)) return null;
  for (const c of [a, b]) {
    if (c.widthMm <= 0 || c.depthMm <= 0 || c.heightMm <= 0) return null;
    if (
      Math.abs(normalizeDeg(c.rotationDeg[0])) > GRIP_RUN_ROTATION_TOLERANCE_DEG + EPSILON ||
      Math.abs(normalizeDeg(c.rotationDeg[1])) > GRIP_RUN_ROTATION_TOLERANCE_DEG + EPSILON
    ) {
      return null;
    }
  }
  if (Math.abs(normalizeDeg(a.rotationDeg[2] - b.rotationDeg[2])) > GRIP_RUN_ROTATION_TOLERANCE_DEG + EPSILON) return null;
  if (a.breaks?.includes('right') || b.breaks?.includes('left')) return null;
  const u = direction(a);
  const normal: [number, number] = [-u[1], u[0]];
  const gap = dot2(b.translationMm, u) - (dot2(a.translationMm, u) + a.widthMm);
  if (gap < GRIP_RUN_GAP_MIN_MM - EPSILON || gap > GRIP_RUN_GAP_MAX_MM + EPSILON) return null;
  const frontA = dot2(a.translationMm, normal) + a.depthMm;
  const frontB = dot2(b.translationMm, normal) + b.depthMm;
  if (Math.abs(frontA - frontB) > GRIP_RUN_FRONT_TOLERANCE_MM + EPSILON) return null;
  const topA = a.translationMm[2] + a.heightMm;
  const topB = b.translationMm[2] + b.heightMm;
  if (Math.abs(topA - topB) > GRIP_RUN_TOP_TOLERANCE_MM + EPSILON) return null;
  return gap;
}

/** The runs of the candidates (two or more members), sorted by run id. */
export function detectGripRuns(candidates: readonly GripRunCandidate[]): GripRun[] {
  const n = candidates.length;
  if (n < 2) return [];
  const bestNext = new Array<number>(n).fill(-1);
  const bestPrev = new Array<number>(n).fill(-1);
  const nextGap = new Array<number>(n).fill(0);
  const prevGap = new Array<number>(n).fill(0);
  const better = (current: number, currentGap: number, candidate: number, gap: number): boolean => {
    if (current < 0) return true;
    if (Math.abs(gap - currentGap) > EPSILON) return Math.abs(gap) < Math.abs(currentGap);
    return candidates[candidate]!.furnitureInstanceId < candidates[current]!.furnitureInstanceId;
  };
  for (let a = 0; a < n; a++) {
    for (let b = 0; b < n; b++) {
      if (a === b) continue;
      const gap = neighbours(candidates[a]!, candidates[b]!);
      if (gap === null) continue;
      if (better(bestNext[a]!, nextGap[a]!, b, gap)) {
        bestNext[a] = b;
        nextGap[a] = gap;
      }
      if (better(bestPrev[b]!, prevGap[b]!, a, gap)) {
        bestPrev[b] = a;
        prevGap[b] = gap;
      }
    }
  }
  const next = new Array<number>(n).fill(-1);
  const hasPrev = new Array<boolean>(n).fill(false);
  for (let a = 0; a < n; a++) {
    const b = bestNext[a]!;
    if (b >= 0 && bestPrev[b] === a) {
      next[a] = b;
      hasPrev[b] = true;
    }
  }
  const runs: GripRun[] = [];
  for (let start = 0; start < n; start++) {
    if (hasPrev[start] || next[start]! < 0) continue;
    const chain = [start];
    for (let cur = next[start]!; cur >= 0 && chain.length <= n; cur = next[cur]!) chain.push(cur);
    const first = candidates[chain[0]!]!;
    const last = candidates[chain[chain.length - 1]!]!;
    const u = direction(first);
    const span = dot2(last.translationMm, u) + last.widthMm - dot2(first.translationMm, u);
    const length = span - first.sidePanelThicknessMm - last.sidePanelThicknessMm;
    const memberIds = chain.map((idx) => candidates[idx]!.furnitureInstanceId);
    runs.push({
      runId: gripRunId(GRIP_RUN_BOUNDARY_TOP, memberIds),
      boundary: GRIP_RUN_BOUNDARY_TOP,
      memberIds,
      lengthMm: Math.round(length),
    });
  }
  return runs.sort((x, y) => (x.runId < y.runId ? -1 : x.runId > y.runId ? 1 : 0));
}

export type GripRunBOMProfile = {
  readonly profileId: string;
  readonly version: number;
  readonly bomMembers: Readonly<Record<string, OpeningContractBOMMember>>;
};

export type GripRunBOM = {
  readonly lines: readonly OpeningResolvedBOMLine[];
  readonly bars: number;
  readonly barLengthMm?: number;
  readonly supports: number;
  readonly endCaps: number;
  readonly cornerPieces?: number;
  readonly issues?: readonly string[];
};

export type GripRunEnds = {
  readonly firstCorner?: GripCornerKind;
  readonly lastCorner?: GripCornerKind;
  /** A one-member run (a single at a corner) keeps the meter quantity. */
  readonly single?: boolean;
  /** The end whose corner piece the run buys. */
  readonly cornerPieceEnd?: GripRunEnd;
};

export type GripRunBOMResult =
  | ({ readonly ok: true } & GripRunBOM)
  | { readonly ok: false; readonly errorCode: 'OPENING_BOM_INVALID'; readonly message: string };

export const gripRunLineId = (memberKey: string): string => `run|${GRIP_RUN_BOUNDARY_TOP}|${memberKey}`;

/** A run's lines over its length, whole bars when the profile declares its
 * bar length (§15.3). An end that meets a corner takes no cap; the corner at
 * the LAST end adds one corner piece of its kind (§15.5). */
export function resolveGripRunBOM(
  lengthMm: number,
  profile: GripRunBOMProfile | null,
  ends: GripRunEnds = {},
): GripRunBOMResult {
  if (lengthMm <= 0) {
    return { ok: false, errorCode: 'OPENING_BOM_INVALID', message: 'la corrida de gola debe tener un largo mayor a 0' };
  }
  if (!profile || Object.keys(profile.bomMembers).length === 0) {
    return { ok: true, lines: [], bars: 0, supports: 0, endCaps: 0 };
  }
  if (profile.version <= 0) {
    return { ok: false, errorCode: 'OPENING_BOM_INVALID', message: `el perfil ${profile.profileId} no tiene revisión referenciable` };
  }
  const unknown = Object.entries(profile.bomMembers)
    .filter(
      ([key, member]) =>
        !(MEMBER_KEYS as readonly string[]).includes(key) &&
        !(OPENING_CORNER_MEMBER_KEYS as readonly string[]).includes(key) &&
        !member.componentId,
    )
    .map(([key]) => key)
    .sort();
  if (unknown.length > 0) {
    return {
      ok: false,
      errorCode: 'OPENING_BOM_INVALID',
      message: `el perfil ${profile.profileId} declara claves de BOM desconocidas [${unknown.join(' ')}]`,
    };
  }
  const lines: OpeningResolvedBOMLine[] = [];
  const issues: string[] = [];
  let bars = 0;
  let barLengthMm: number | undefined;
  let supports = 0;
  let endCaps = 0;
  const exposedEnds = (ends.firstCorner ? 0 : 1) + (ends.lastCorner ? 0 : 1);
  for (const key of MEMBER_KEYS) {
    const member = profile.bomMembers[key];
    if (!member) continue;
    const resolved = resolveOpeningBOMMemberLine(profile, key, member, GRIP_RUN_BOUNDARY_TOP, lengthMm, exposedEnds);
    if (!resolved.ok) return { ok: false, errorCode: 'OPENING_BOM_INVALID', message: resolved.message };
    let line: OpeningResolvedBOMLine = { ...resolved.line, lineId: gripRunLineId(key) };
    if (key === 'profile') {
      if (ends.single) {
        // a single is never rounded to bars (§15.6)
      } else if (member.barLengthMm !== undefined && member.barLengthMm > 0) {
        bars = Math.ceil(lengthMm / member.barLengthMm);
        barLengthMm = member.barLengthMm;
        line = { ...line, quantity: (bars * member.barLengthMm) / 1000 };
      } else {
        issues.push(GRIP_RUN_ISSUE_BAR_LENGTH_MISSING);
      }
    } else if (key === 'supports') {
      supports = line.quantity;
    } else {
      endCaps = line.quantity;
    }
    lines.push(line);
  }
  let cornerPieces = 0;
  const pieceCorner =
    ends.cornerPieceEnd === 'first' ? ends.firstCorner : ends.cornerPieceEnd === 'last' ? ends.lastCorner : undefined;
  if (pieceCorner) {
    const key: OpeningCornerMemberKey = pieceCorner === 'external' ? 'cornerExternal' : 'cornerInternal';
    const member = profile.bomMembers[key];
    if (!member) {
      issues.push(GRIP_RUN_ISSUE_CORNER_PIECE_MISSING);
    } else {
      const invalid = (message: string): GripRunBOMResult => ({ ok: false, errorCode: 'OPENING_BOM_INVALID', message });
      if (member.hardwareId === '') return invalid(`el miembro ${key} del perfil ${profile.profileId} no declara SKU`);
      if (member.rule !== 'per_corner') {
        return invalid(`la esquina del perfil ${profile.profileId} declara la regla desconocida "${member.rule}"`);
      }
      if (member.unit !== undefined && member.unit !== '' && member.unit !== 'piece') {
        return invalid(`la esquina del perfil ${profile.profileId} no puede presentarse en "${member.unit}"`);
      }
      cornerPieces = 1;
      lines.push({
        lineId: gripRunLineId(key),
        memberKey: key,
        hardwareId: member.hardwareId,
        profileId: profile.profileId,
        profileVersion: profile.version,
        boundary: GRIP_RUN_BOUNDARY_TOP,
        rule: member.rule,
        quantity: 1,
        unit: 'piece',
      });
    }
  }
  return {
    ok: true,
    lines,
    bars,
    ...(barLengthMm !== undefined ? { barLengthMm } : {}),
    supports,
    endCaps,
    ...(cornerPieces > 0 ? { cornerPieces } : {}),
    ...(issues.length > 0 ? { issues } : {}),
  };
}

export type GripCorner = {
  readonly cornerId: string;
  readonly kind: GripCornerKind;
  readonly lastMemberId: string;
  readonly firstMemberId: string;
  /** R10: lastMemberId is the cut corner cabinet, firstMemberId the one in front. */
  readonly blind?: boolean;
};

export const gripCornerId = (boundary: string, lastMemberId: string, firstMemberId: string): string =>
  `gola-corner:${boundary}:${lastMemberId}>${firstMemberId}`;

type Chain = {
  readonly first: GripRunCandidate;
  readonly last: GripRunCandidate;
  readonly runIndex: number;
  readonly u: readonly [number, number];
  readonly n: readonly [number, number];
  readonly firstPt: readonly [number, number];
  readonly lastPt: readonly [number, number];
  readonly topMm: number;
};

const upright = (c: GripRunCandidate): boolean =>
  Math.abs(normalizeDeg(c.rotationDeg[0])) <= GRIP_RUN_ROTATION_TOLERANCE_DEG + EPSILON &&
  Math.abs(normalizeDeg(c.rotationDeg[1])) <= GRIP_RUN_ROTATION_TOLERANCE_DEG + EPSILON;

const cornerCandidate = (c: GripRunCandidate): boolean =>
  c.profileKey !== '' &&
  c.widthMm > 0 &&
  c.depthMm > 0 &&
  c.heightMm > 0 &&
  c.widthMm - 2 * c.sidePanelThicknessMm > 0 &&
  upright(c);

const newChain = (first: GripRunCandidate, last: GripRunCandidate, runIndex: number): Chain => {
  const u = direction(first);
  const n: [number, number] = [-u[1], u[0]];
  return {
    first,
    last,
    runIndex,
    u,
    n,
    firstPt: [first.translationMm[0] + n[0] * first.depthMm, first.translationMm[1] + n[1] * first.depthMm],
    lastPt: [
      last.translationMm[0] + u[0] * last.widthMm + n[0] * last.depthMm,
      last.translationMm[1] + u[1] * last.widthMm + n[1] * last.depthMm,
    ],
    topMm: first.translationMm[2] + first.heightMm,
  };
};

/** Whether A's last end meets B's first end at a corner; the plan distance. */
function cornerMeets(a: Chain, b: Chain): number | null {
  if (a.last.profileKey === '' || a.last.profileKey !== b.first.profileKey || roomOf(a.last) !== roomOf(b.first)) return null;
  if (a.last.breaks?.includes('right') || b.first.breaks?.includes('left')) return null;
  if (Math.abs(a.topMm - b.topMm) > GRIP_RUN_TOP_TOLERANCE_MM + EPSILON) return null;
  const turn = Math.abs(normalizeDeg(b.first.rotationDeg[2] - a.last.rotationDeg[2]));
  if (Math.abs(turn - 90) > GRIP_CORNER_ANGLE_TOLERANCE_DEG + EPSILON) return null;
  const dist = Math.hypot(a.lastPt[0] - b.firstPt[0], a.lastPt[1] - b.firstPt[1]);
  return dist > GRIP_CORNER_TOLERANCE_MM + EPSILON ? null : dist;
}

/** The corners between the candidates' chains (runs and singles), and the
 * runs with their corner ends; a cornered single becomes a one-member run. */
export function detectGripCorners(
  candidates: readonly GripRunCandidate[],
  runs: readonly GripRun[],
): { runs: GripRun[]; corners: GripCorner[] } {
  const byId = new Map(candidates.map((c) => [c.furnitureInstanceId, c] as const));
  type MutableRun = { -readonly [K in keyof GripRun]: GripRun[K] };
  const out: MutableRun[] = runs.map((run) => ({ ...run }));
  const inRun = new Set<string>();
  const chains: Chain[] = [];
  out.forEach((run, i) => {
    run.memberIds.forEach((id) => inRun.add(id));
    const first = byId.get(run.memberIds[0]!);
    const last = byId.get(run.memberIds[run.memberIds.length - 1]!);
    if (first && last) chains.push(newChain(first, last, i));
  });
  for (const c of candidates) {
    if (!inRun.has(c.furnitureInstanceId) && cornerCandidate(c)) chains.push(newChain(c, c, -1));
  }
  const n = chains.length;
  if (n < 2) return { runs: out, corners: [] };
  const bestFirst = new Array<number>(n).fill(-1);
  const bestLast = new Array<number>(n).fill(-1);
  const firstDist = new Array<number>(n).fill(0);
  const lastDist = new Array<number>(n).fill(0);
  const better = (current: number, currentDist: number, candidate: number, dist: number): boolean => {
    if (current < 0) return true;
    if (Math.abs(dist - currentDist) > EPSILON) return dist < currentDist;
    return chains[candidate]!.first.furnitureInstanceId < chains[current]!.first.furnitureInstanceId;
  };
  for (let a = 0; a < n; a++) {
    for (let b = 0; b < n; b++) {
      if (a === b) continue;
      const dist = cornerMeets(chains[a]!, chains[b]!);
      if (dist === null) continue;
      if (better(bestFirst[a]!, firstDist[a]!, b, dist)) {
        bestFirst[a] = b;
        firstDist[a] = dist;
      }
      if (better(bestLast[b]!, lastDist[b]!, a, dist)) {
        bestLast[b] = a;
        lastDist[b] = dist;
      }
    }
  }
  const promoted = new Map<number, number>();
  const runIndex = (chain: number): number => {
    const ch = chains[chain]!;
    if (ch.runIndex >= 0) return ch.runIndex;
    const known = promoted.get(chain);
    if (known !== undefined) return known;
    const c = ch.first;
    out.push({
      runId: gripRunId(GRIP_RUN_BOUNDARY_TOP, [c.furnitureInstanceId]),
      boundary: GRIP_RUN_BOUNDARY_TOP,
      memberIds: [c.furnitureInstanceId],
      lengthMm: Math.round(c.widthMm - 2 * c.sidePanelThicknessMm),
    });
    promoted.set(chain, out.length - 1);
    return out.length - 1;
  };
  const corners: GripCorner[] = [];
  for (let a = 0; a < n; a++) {
    const b = bestFirst[a]!;
    if (b < 0 || bestLast[b] !== a) continue;
    const ca = chains[a]!;
    const cb = chains[b]!;
    const kind: GripCornerKind = ca.n[0] * cb.u[0] + ca.n[1] * cb.u[1] > 0 ? 'internal' : 'external';
    const ra = runIndex(a);
    const rb = runIndex(b);
    out[ra]!.lastEndCorner = kind;
    out[ra]!.cornerPieceEnd = 'last';
    out[rb]!.firstEndCorner = kind;
    const lastMemberId = ca.last.furnitureInstanceId;
    const firstMemberId = cb.first.furnitureInstanceId;
    corners.push({ cornerId: gripCornerId(GRIP_RUN_BOUNDARY_TOP, lastMemberId, firstMemberId), kind, lastMemberId, firstMemberId });
  }
  const existingRun = (chain: number): number => {
    const ch = chains[chain]!;
    if (ch.runIndex >= 0) return ch.runIndex;
    return promoted.get(chain) ?? -1;
  };
  corners.push(...detectBlindCorners(chains, out, runIndex, existingRun));
  const byKey = <T>(key: (x: T) => string) => (x: T, y: T) => (key(x) < key(y) ? -1 : key(x) > key(y) ? 1 : 0);
  return {
    runs: out.sort(byKey<GripRun>((r) => r.runId)),
    corners: corners.sort(byKey<GripCorner>((c) => c.cornerId)),
  };
}

type BlindRun = { lengthMm: number; firstEndCorner?: GripCornerKind; lastEndCorner?: GripCornerKind; cornerPieceEnd?: GripRunEnd };

/** R10 — whether chain C's end meets chain D as a blind corner: D's cut end,
 * the distance of C's end point to D's front line and its position along D. */
function blindCornerMeets(c: Chain, cEnd: GripRunEnd, d: Chain): { dEnd: GripRunEnd; dist: number; e: number } | null {
  const cm = cEnd === 'last' ? c.last : c.first;
  const point = cEnd === 'last' ? c.lastPt : c.firstPt;
  const along = cEnd === 'last' ? -1 : 1;
  const depth = d.first.profileDepthMm ?? 0;
  if (cm.profileKey === '' || cm.profileKey !== d.first.profileKey || roomOf(cm) !== roomOf(d.first) || depth <= 0) return null;
  if (cm.breaks?.includes(cEnd === 'last' ? 'right' : 'left')) return null;
  if (Math.abs(c.topMm - d.topMm) > GRIP_RUN_TOP_TOLERANCE_MM + EPSILON) return null;
  const turn = Math.abs(normalizeDeg(cm.rotationDeg[2] - d.first.rotationDeg[2]));
  if (Math.abs(turn - 90) > GRIP_CORNER_ANGLE_TOLERANCE_DEG + EPSILON) return null;
  if (along * (c.u[0] * d.n[0] + c.u[1] * d.n[1]) < 0.5) return null;
  const offset: [number, number] = [point[0] - d.firstPt[0], point[1] - d.firstPt[1]];
  const dist = Math.abs(offset[0] * d.n[0] + offset[1] * d.n[1]);
  if (dist > GRIP_CORNER_TOLERANCE_MM + EPSILON) return null;
  const e = offset[0] * d.u[0] + offset[1] * d.u[1];
  const span = dot2(d.last.translationMm, d.u) + d.last.widthMm - dot2(d.first.translationMm, d.u);
  if (e <= GRIP_CORNER_TOLERANCE_MM || e >= span - GRIP_CORNER_TOLERANCE_MM) return null;
  const dEnd: GripRunEnd = -(c.n[0] * d.u[0] + c.n[1] * d.u[1]) < 0 ? 'first' : 'last';
  if (dEnd === 'last' && e < dot2(d.last.translationMm, d.u) - dot2(d.first.translationMm, d.u)) return null;
  if (dEnd === 'first' && e > d.first.widthMm) return null;
  const dm = dEnd === 'last' ? d.last : d.first;
  if (dm.breaks?.includes(dEnd === 'last' ? 'right' : 'left')) return null;
  return { dEnd, dist, e };
}

function detectBlindCorners(
  chains: readonly Chain[],
  out: BlindRun[],
  runIndex: (chain: number) => number,
  existingRun: (chain: number) => number,
): GripCorner[] {
  const order = chains.map((_, i) => i).sort((x, y) => {
    const a = chains[x]!.first.furnitureInstanceId;
    const b = chains[y]!.first.furnitureInstanceId;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  const endTaken = (chain: number, end: GripRunEnd): boolean => {
    const idx = existingRun(chain);
    if (idx < 0) return false;
    return end === 'first' ? !!out[idx]!.firstEndCorner : !!out[idx]!.lastEndCorner;
  };
  const taken = new Set<string>();
  const key = (chain: number, end: GripRunEnd): string => `${chain}|${end}`;
  const corners: GripCorner[] = [];
  for (const c of order) {
    for (const cEnd of ['first', 'last'] as const) {
      if (taken.has(key(c, cEnd)) || endTaken(c, cEnd)) continue;
      let best = -1;
      let bestEnd: GripRunEnd = 'last';
      let bestDist = 0;
      let bestE = 0;
      for (const d of order) {
        if (d === c) continue;
        const hit = blindCornerMeets(chains[c]!, cEnd, chains[d]!);
        if (!hit || taken.has(key(d, hit.dEnd)) || endTaken(d, hit.dEnd)) continue;
        if (best < 0 || hit.dist < bestDist - EPSILON) {
          best = d;
          bestEnd = hit.dEnd;
          bestDist = hit.dist;
          bestE = hit.e;
        }
      }
      if (best < 0) continue;
      taken.add(key(c, cEnd));
      taken.add(key(best, bestEnd));
      const rc = runIndex(c);
      const rd = runIndex(best);
      const cc = chains[c]!;
      const dc = chains[best]!;
      const depth = dc.first.profileDepthMm ?? 0;
      const cSide = cEnd === 'last' ? cc.last.sidePanelThicknessMm : cc.first.sidePanelThicknessMm;
      out[rc]!.lengthMm = Math.round(out[rc]!.lengthMm + cSide + depth - GRIP_CORNER_PIECE_ALLOWANCE_MM);
      const span = dot2(dc.last.translationMm, dc.u) + dc.last.widthMm - dot2(dc.first.translationMm, dc.u);
      const beyond = bestEnd === 'first' ? bestE : span - bestE;
      const dSide = bestEnd === 'first' ? dc.first.sidePanelThicknessMm : dc.last.sidePanelThicknessMm;
      out[rd]!.lengthMm = Math.round(out[rd]!.lengthMm - beyond + dSide + depth - GRIP_CORNER_PIECE_ALLOWANCE_MM);
      if (cEnd === 'first') out[rc]!.firstEndCorner = 'internal';
      else out[rc]!.lastEndCorner = 'internal';
      if (bestEnd === 'first') out[rd]!.firstEndCorner = 'internal';
      else out[rd]!.lastEndCorner = 'internal';
      out[rd]!.cornerPieceEnd = bestEnd;
      const dMember = bestEnd === 'first' ? dc.first.furnitureInstanceId : dc.last.furnitureInstanceId;
      const cMember = cEnd === 'last' ? cc.last.furnitureInstanceId : cc.first.furnitureInstanceId;
      corners.push({
        cornerId: gripCornerId(GRIP_RUN_BOUNDARY_TOP, dMember, cMember),
        kind: 'internal',
        lastMemberId: dMember,
        firstMemberId: cMember,
        blind: true,
      });
    }
  }
  return corners;
}
