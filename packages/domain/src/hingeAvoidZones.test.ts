import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { avoidHingeZoneYs } from './hingeAvoidZones';
import {
  DEFAULT_DOOR_HINGE_AVOID_CLEARANCE_MM,
  doorHingeAvoidClearanceMm,
  overlayOverridesToPolicy,
  policyToOverlayOverrides,
  validateConstructionPolicy,
} from './factoryConstructionPolicy';

interface Fixture {
  readonly defaultClearanceMm: number;
  readonly cases: readonly {
    readonly name: string;
    readonly ys: number[];
    readonly obstacles: [number, number][];
    readonly clearanceMm: number;
    readonly expectedYs: number[];
    readonly expectedConflicts: number[];
  }[];
  readonly policyCases: readonly {
    readonly name: string;
    readonly overrides: Record<string, unknown>;
    readonly expectedClearanceMm?: number;
    readonly expectedError?: boolean;
  }[];
}

const fixture = JSON.parse(
  readFileSync(resolve(__dirname, '../../../contracts/hingeAvoidZones.contract.json'), 'utf8'),
) as Fixture;

describe('#1714 — bisagras que esquivan entrepaños y cajones internos (paridad Go)', () => {
  it('el default de fábrica es el del contrato', () => {
    expect(DEFAULT_DOOR_HINGE_AVOID_CLEARANCE_MM).toBe(fixture.defaultClearanceMm);
    expect(doorHingeAvoidClearanceMm(undefined)).toBe(fixture.defaultClearanceMm);
  });

  for (const tc of fixture.cases) {
    it(tc.name, () => {
      const result = avoidHingeZoneYs(tc.ys, tc.obstacles, tc.clearanceMm);
      expect(result.ys).toHaveLength(tc.ys.length);
      expect(result.ys).toEqual(tc.expectedYs);
      expect(result.conflicts).toEqual(tc.expectedConflicts);
    });
  }

  for (const tc of fixture.policyCases) {
    it(`política: ${tc.name}`, () => {
      const policy = overlayOverridesToPolicy(tc.overrides);
      const validation = validateConstructionPolicy(policy);
      if (tc.expectedError) {
        expect(validation.valid).toBe(false);
        return;
      }
      expect(validation.valid).toBe(true);
      expect(doorHingeAvoidClearanceMm(policy)).toBe(tc.expectedClearanceMm);
    });
  }

  it('la holgura de fábrica sobrevive el guardado y la ausencia no escribe la clave', () => {
    const saved = policyToOverlayOverrides({
      ...overlayOverridesToPolicy(undefined),
      doorHingeAvoidClearanceMm: 25,
    });
    expect(doorHingeAvoidClearanceMm(overlayOverridesToPolicy(saved))).toBe(25);
    const inherited = policyToOverlayOverrides(overlayOverridesToPolicy(undefined));
    expect(inherited['joint.constructionPolicy']).toBeUndefined();
  });
});
