/**
 * Gola runs across furniture (#1584, ADR-0009 Amendment 2, §15 of
 * docs/architecture/opening-front-system.md) — TS mirror of
 * backend-go/internal/domain/engine/opening_grip_runs.go. The server is the
 * authority; this mirror exists for parity (contracts/fixtures/
 * gripRuns.contract.json pins both sides, tolerances included).
 */
import {
  resolveOpeningBOMMemberLine,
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
};

export type GripRun = {
  readonly runId: string;
  readonly boundary: string;
  readonly memberIds: readonly string[];
  readonly lengthMm: number;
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
  readonly issues?: readonly string[];
};

export type GripRunBOMResult =
  | ({ readonly ok: true } & GripRunBOM)
  | { readonly ok: false; readonly errorCode: 'OPENING_BOM_INVALID'; readonly message: string };

export const gripRunLineId = (memberKey: string): string => `run|${GRIP_RUN_BOUNDARY_TOP}|${memberKey}`;

/** A run's lines over its length, both ends exposed, whole bars when the
 * profile declares its bar length (§15.3). */
export function resolveGripRunBOM(lengthMm: number, profile: GripRunBOMProfile | null): GripRunBOMResult {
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
    .filter(([key, member]) => !(MEMBER_KEYS as readonly string[]).includes(key) && !member.componentId)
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
  for (const key of MEMBER_KEYS) {
    const member = profile.bomMembers[key];
    if (!member) continue;
    const resolved = resolveOpeningBOMMemberLine(profile, key, member, GRIP_RUN_BOUNDARY_TOP, lengthMm, 2);
    if (!resolved.ok) return { ok: false, errorCode: 'OPENING_BOM_INVALID', message: resolved.message };
    let line: OpeningResolvedBOMLine = { ...resolved.line, lineId: gripRunLineId(key) };
    if (key === 'profile') {
      if (member.barLengthMm !== undefined && member.barLengthMm > 0) {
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
  return {
    ok: true,
    lines,
    bars,
    ...(barLengthMm !== undefined ? { barLengthMm } : {}),
    supports,
    endCaps,
    ...(issues.length > 0 ? { issues } : {}),
  };
}
