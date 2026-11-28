/**
 * #875 slice 2 contract parity: the shared fixture at
 * contracts/factoryConstructionPolicyParity.contract.json pins the TS client
 * overlay reading (overlayOverridesToPolicy) and the Go resolver's
 * ParseFactoryConstructionPolicy to the same effective factory station rules.
 * Go enforces engine usability beyond this reading (see the contract
 * description); these cases pin the shared value semantics so the UI badges
 * and the industrial resolve can never diverge.
 *
 * #1699: the same fixture pins the doorHingeDemand family pass-through (the
 * web read→save cycle must be lossless) and the 2..5 quantity bound shared
 * with a hinge's own table (rejects cases from
 * contracts/hingeDemandBands.contract.json → validateConstructionPolicy).
 */

import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_FACTORY_CONSTRUCTION_POLICY,
  overlayOverridesToPolicy,
  policyToOverlayOverrides,
  validateConstructionPolicy,
  type ComponentConstructionOverride,
  type FactoryConstructionPolicy,
} from './factoryConstructionPolicy';
import type { HingeDemandPolicy } from './hingeDemand';

interface ParityRule {
  stationsCount: number;
  startMarginMm: number;
  endMarginMm: number;
  maxSpacingMm?: number;
}

interface ParityComponentOverride {
  stationsCount?: number;
  startMarginMm?: number;
  endMarginMm?: number;
  maxSpacingMm?: number;
  hingeDemand?: HingeDemandPolicy;
}

interface ParityCase {
  name: string;
  overrides: Record<string, unknown>;
  expected: {
    floorToSide: ParityRule | null;
    shelfToSide: ParityRule | null;
    doorHingeDemand?: HingeDemandPolicy | null;
    componentOverrides?: Record<string, ParityComponentOverride>;
  };
}

const here = dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(
  readFileSync(join(here, '../../..', 'contracts', 'factoryConstructionPolicyParity.contract.json'), 'utf8'),
) as { cases: ParityCase[] };
const hingeFixture = JSON.parse(
  readFileSync(resolve(here, '../../../contracts/hingeDemandBands.contract.json'), 'utf8'),
) as {
  factoryPolicyValidationCases: {
    name: string;
    overrides: Record<string, unknown>;
    rejects: boolean;
  }[];
};

function effectiveRule(rule: {
  stationsCount: number;
  startMarginMm: number;
  endMarginMm: number;
  maxSpacingMm?: number;
  provenance?: string;
} | null | undefined): ParityRule | null {
  if (!rule || rule.provenance !== 'factory') {
    return null;
  }
  return {
    stationsCount: rule.stationsCount,
    startMarginMm: rule.startMarginMm,
    endMarginMm: rule.endMarginMm,
    ...(rule.maxSpacingMm !== undefined ? { maxSpacingMm: rule.maxSpacingMm } : {}),
  };
}

/**
 * The readers keep the stored component entries verbatim (both sides drop
 * entries with no station scalar and no hinge demand); resolving them against
 * the factory family rule happens where the relationship kind is known.
 */
function storedComponentOverrides(
  overrides: FactoryConstructionPolicy['componentOverrides'],
): Record<string, ParityComponentOverride> | undefined {
  if (!overrides) return undefined;
  const out: Record<string, ParityComponentOverride> = {};
  for (const [id, entry] of Object.entries(overrides)) {
    out[id] = {
      stationsCount: entry.stationsCount,
      startMarginMm: entry.startMarginMm,
      endMarginMm: entry.endMarginMm,
      maxSpacingMm: entry.maxSpacingMm,
      ...(entry.hingeDemand !== undefined ? { hingeDemand: entry.hingeDemand } : {}),
    };
  }
  return out;
}

describe('#875 factory construction policy TS/Go parity', () => {
  test.each(fixture.cases)('$name', ({ overrides, expected }) => {
    const policy = overlayOverridesToPolicy(overrides);
    expect({
      floorToSide: effectiveRule(policy.floorToSide),
      shelfToSide: effectiveRule(policy.shelfToSide),
      doorHingeDemand: policy.doorHingeDemand ?? null,
      componentOverrides: storedComponentOverrides(policy.componentOverrides),
    }).toEqual({
      floorToSide: expected.floorToSide,
      shelfToSide: expected.shelfToSide,
      doorHingeDemand: expected.doorHingeDemand ?? null,
      componentOverrides: expected.componentOverrides,
    });
  });
});

describe('#1699 factory doorHingeDemand parity (bound 2..5)', () => {
  test.each(hingeFixture.factoryPolicyValidationCases.map((c) => [c.name, c] as const))(
    '%s',
    (_name, testCase) => {
      const policy = overlayOverridesToPolicy(testCase.overrides);
      const validation = validateConstructionPolicy(policy);
      expect(validation.valid).toBe(!testCase.rejects);
      if (!testCase.rejects) {
        // The save cycle is lossless: what the editor projects into the
        // structured blob reads back as the same policy.
        const written = policyToOverlayOverrides({
          ...DEFAULT_FACTORY_CONSTRUCTION_POLICY,
          doorHingeDemand: policy.doorHingeDemand,
        });
        expect(overlayOverridesToPolicy(written).doorHingeDemand).toEqual(policy.doorHingeDemand);
      }
    },
  );

  test('the editor flags the hinge demand family before any save (2..5 + ascending)', () => {
    const invalid: FactoryConstructionPolicy = {
      ...DEFAULT_FACTORY_CONSTRUCTION_POLICY,
      doorHingeDemand: {
        bands: [
          { upToHeightMm: 900, hinges: 6 },
          { upToHeightMm: 400, hinges: 2 },
        ],
      },
    };
    const issues = validateConstructionPolicy(invalid).issues;
    expect(issues.some((issue) => issue.includes('hinges must be an integer between 2 and 5'))).toBe(true);
    expect(issues.some((issue) => issue.includes('upToHeightMm must be positive and ascending'))).toBe(true);
    expect(validateConstructionPolicy({ ...invalid, doorHingeDemand: undefined }).valid).toBe(true);
  });
});
