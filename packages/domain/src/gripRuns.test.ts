import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  GRIP_RUN_FRONT_TOLERANCE_MM,
  GRIP_RUN_GAP_MAX_MM,
  GRIP_RUN_GAP_MIN_MM,
  GRIP_RUN_ROTATION_TOLERANCE_DEG,
  GRIP_RUN_TOP_TOLERANCE_MM,
  GRIP_CORNER_ANGLE_TOLERANCE_DEG,
  GRIP_CORNER_TOLERANCE_MM,
  GRIP_CORNER_PIECE_ALLOWANCE_MM,
  detectGripCorners,
  detectGripRuns,
  resolveGripRunBOM,
  type GripCorner,
  type GripRun,
  type GripRunCandidate,
  type GripRunEnds,
} from './gripRuns';
import type { OpeningContractBOMMember } from './openingBom';

// #1584 slice 1: paridad TS↔Go de las corridas de gola. Autoridad única:
// contracts/fixtures/gripRuns.contract.json. El espejo Go vive en
// backend-go/internal/domain/engine/opening_grip_runs_parity_test.go.

interface GripRunsFixture {
  tolerances: {
    gapMinMm: number;
    gapMaxMm: number;
    frontMm: number;
    topMm: number;
    rotationDeg: number;
    cornerMm: number;
    cornerAngleDeg: number;
    cornerPieceAllowanceMm: number;
  };
  detection: { name: string; candidates: GripRunCandidate[]; runs: Omit<GripRun, 'boundary'>[] }[];
  corners: { name: string; candidates: GripRunCandidate[]; runs: Omit<GripRun, 'boundary'>[]; corners: GripCorner[] }[];
  profile: { profileId: string; version: number; bomMembers: Record<string, OpeningContractBOMMember> };
  bom: {
    name: string;
    lengthMm: number;
    barLengthMm?: number;
    ends?: GripRunEnds;
    expect: {
      bars: number;
      barLengthMm?: number;
      supports: number;
      endCaps: number;
      cornerPieces?: number;
      issues?: string[];
      lines: { lineId: string; memberKey: string; hardwareId: string; quantity: number; unit: string; cutLengthMm?: number }[];
    };
  }[];
}

const fixture = JSON.parse(
  readFileSync(resolve(__dirname, '../../../contracts/fixtures/gripRuns.contract.json'), 'utf-8'),
) as GripRunsFixture;

describe('corridas de gola — paridad (#1584)', () => {
  it('las tolerancias coinciden con el contrato', () => {
    expect([
      GRIP_RUN_GAP_MIN_MM,
      GRIP_RUN_GAP_MAX_MM,
      GRIP_RUN_FRONT_TOLERANCE_MM,
      GRIP_RUN_TOP_TOLERANCE_MM,
      GRIP_RUN_ROTATION_TOLERANCE_DEG,
      GRIP_CORNER_TOLERANCE_MM,
      GRIP_CORNER_ANGLE_TOLERANCE_DEG,
      GRIP_CORNER_PIECE_ALLOWANCE_MM,
    ]).toEqual([
      fixture.tolerances.gapMinMm,
      fixture.tolerances.gapMaxMm,
      fixture.tolerances.frontMm,
      fixture.tolerances.topMm,
      fixture.tolerances.rotationDeg,
      fixture.tolerances.cornerMm,
      fixture.tolerances.cornerAngleDeg,
      fixture.tolerances.cornerPieceAllowanceMm,
    ]);
  });

  for (const tc of fixture.detection) {
    it(`detección: ${tc.name}`, () => {
      expect(detectGripRuns(tc.candidates)).toEqual(tc.runs.map((run) => ({ ...run, boundary: 'top' })));
    });
  }

  for (const tc of fixture.corners) {
    it(`esquinas: ${tc.name}`, () => {
      const got = detectGripCorners(tc.candidates, detectGripRuns(tc.candidates));
      expect(got.runs).toEqual(tc.runs.map((run) => ({ ...run, boundary: 'top' })));
      expect(got.corners).toEqual(tc.corners);
    });
  }

  for (const tc of fixture.bom) {
    it(`compra: ${tc.name}`, () => {
      const members = Object.fromEntries(
        Object.entries(fixture.profile.bomMembers).map(([key, member]) => {
          if (key !== 'profile') return [key, member];
          const { barLengthMm: _ignored, ...rest } = member;
          return [key, tc.barLengthMm !== undefined ? { ...rest, barLengthMm: tc.barLengthMm } : rest];
        }),
      );
      const result = resolveGripRunBOM(tc.lengthMm, { ...fixture.profile, bomMembers: members }, tc.ends ?? {});
      if (!result.ok) throw new Error(result.message);
      const { ok: _ok, lines, ...summary } = result;
      const { lines: expectedLines, ...expectedSummary } = tc.expect;
      expect(summary).toEqual(expectedSummary);
      expect(
        lines.map((l) => ({
          lineId: l.lineId,
          memberKey: l.memberKey,
          hardwareId: l.hardwareId,
          quantity: l.quantity,
          unit: l.unit,
          ...(l.cutLengthMm !== undefined ? { cutLengthMm: l.cutLengthMm } : {}),
        })),
      ).toEqual(expectedLines);
      for (const line of lines) {
        expect([line.profileId, line.profileVersion, line.boundary]).toEqual([fixture.profile.profileId, fixture.profile.version, 'top']);
      }
    });
  }
});
