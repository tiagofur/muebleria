import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FACTORY_CONSTRUCTION_POLICY,
  overlayOverridesToPolicy,
  policyToOverlayOverrides,
  restoreInheritance,
  validateConstructionPolicy,
  type FactoryConstructionPolicy,
} from './factoryConstructionPolicy';

describe('FactoryConstructionPolicy (#875)', () => {
  it('DEFAULT_FACTORY_CONSTRUCTION_POLICY matches library defaults with library provenance', () => {
    expect(DEFAULT_FACTORY_CONSTRUCTION_POLICY.version).toBe(1);
    expect(DEFAULT_FACTORY_CONSTRUCTION_POLICY.floorToSide.provenance).toBe('library');
    expect(DEFAULT_FACTORY_CONSTRUCTION_POLICY.floorToSide.stationsCount).toBe(2);
    expect(DEFAULT_FACTORY_CONSTRUCTION_POLICY.floorToSide.systemId).toBe('minifix-dowel');
    expect(DEFAULT_FACTORY_CONSTRUCTION_POLICY.backPanel.provenance).toBe('library');
  });

  it('validates a correct policy without issues', () => {
    const res = validateConstructionPolicy(DEFAULT_FACTORY_CONSTRUCTION_POLICY);
    expect(res.valid).toBe(true);
    expect(res.issues).toHaveLength(0);
  });

  it('detects invalid station counts and margins', () => {
    const invalid: FactoryConstructionPolicy = {
      ...DEFAULT_FACTORY_CONSTRUCTION_POLICY,
      floorToSide: {
        ...DEFAULT_FACTORY_CONSTRUCTION_POLICY.floorToSide,
        stationsCount: 0,
        startMarginMm: 5,
      },
    };
    const res = validateConstructionPolicy(invalid);
    expect(res.valid).toBe(false);
    expect(res.issues).toContain('floorToSide: stationsCount must be between 1 and 10');
    expect(res.issues).toContain('floorToSide: startMarginMm must be between 10mm and 300mm');
  });

  it('round-trips custom factory policy to flattened overlay overrides under joint namespace', () => {
    const customPolicy: FactoryConstructionPolicy = {
      version: 1,
      floorToSide: {
        systemId: 'screw-only',
        stationsCount: 4,
        startMarginMm: 40,
        endMarginMm: 40,
        screwCode: 'HER-TOR-4X50',
        provenance: 'factory',
      },
      topToSide: {
        systemId: 'minifix-dowel',
        stationsCount: 3,
        startMarginMm: 45,
        endMarginMm: 45,
        minifixCode: 'HER-MIN-15',
        dowelCode: 'HER-TAQ-8X30',
        provenance: 'factory',
      },
      shelfToSide: {
        systemId: 'dowel-only',
        stationsCount: 2,
        startMarginMm: 50,
        endMarginMm: 50,
        dowelCode: 'HER-TAQ-8X30',
        provenance: 'factory',
      },
      backPanel: {
        screwCode: 'HER-TOR-3.5X30',
        insetMm: 14,
        maxSpacingMm: 350,
        startMarginMm: 50,
        endMarginMm: 50,
        provenance: 'factory',
      },
      componentOverrides: {
        'comp-1': {
          componentId: 'comp-1',
          constructiveRole: 'shelf',
          joinerySystemId: 'dowel-only',
          stationsCount: 2,
          provenance: 'component',
        },
      },
    };

    const overrides = policyToOverlayOverrides(customPolicy);
    expect(overrides['joint.floorToSide.systemId']).toBe('screw-only');
    expect(overrides['joint.floorToSide.stationsCount']).toBe(4);
    expect(overrides['joint.topToSide.stationsCount']).toBe(3);
    expect(overrides['joint.shelfToSide.systemId']).toBe('dowel-only');
    expect(overrides['joint.backPanel.screwCode']).toBe('HER-TOR-3.5X30');

    // Parse back
    const reconstituted = overlayOverridesToPolicy(overrides);
    expect(reconstituted.floorToSide.systemId).toBe('screw-only');
    expect(reconstituted.floorToSide.stationsCount).toBe(4);
    expect(reconstituted.floorToSide.provenance).toBe('factory');
    expect(reconstituted.topToSide.stationsCount).toBe(3);
    expect(reconstituted.shelfToSide.systemId).toBe('dowel-only');
    expect(reconstituted.backPanel.screwCode).toBe('HER-TOR-3.5X30');
    expect(reconstituted.componentOverrides?.['comp-1']?.constructiveRole).toBe('shelf');
  });

  it('falls back to defaults when overlay overrides are empty or undefined', () => {
    const policy = overlayOverridesToPolicy(null);
    expect(policy).toEqual(DEFAULT_FACTORY_CONSTRUCTION_POLICY);
  });

  it('round-trips a spacing-derived factory rule (#1065): maxSpacingMm replaces the count key', () => {
    const spacingPolicy: FactoryConstructionPolicy = {
      ...DEFAULT_FACTORY_CONSTRUCTION_POLICY,
      floorToSide: {
        ...DEFAULT_FACTORY_CONSTRUCTION_POLICY.floorToSide,
        stationsCount: 0,
        maxSpacingMm: 250,
        provenance: 'factory',
      },
    };

    const overrides = policyToOverlayOverrides(spacingPolicy);
    expect(overrides['joint.floorToSide.maxSpacingMm']).toBe(250);
    expect(overrides['joint.floorToSide.stationsCount']).toBeUndefined();

    const reconstituted = overlayOverridesToPolicy(overrides);
    expect(reconstituted.floorToSide.maxSpacingMm).toBe(250);
    expect(reconstituted.floorToSide.stationsCount).toBe(0);
    expect(reconstituted.floorToSide.provenance).toBe('factory');
    expect(validateConstructionPolicy(reconstituted).valid).toBe(true);
  });

  it('reads granular spacing keys and zeroes the count like the Go parser (#1065)', () => {
    const policy = overlayOverridesToPolicy({
      'joint.shelfToSide.systemId': 'minifix-dowel',
      'joint.shelfToSide.maxSpacingMm': 400,
      'joint.shelfToSide.startMarginMm': 40,
      'joint.shelfToSide.endMarginMm': 60,
    });
    expect(policy.shelfToSide.provenance).toBe('factory');
    expect(policy.shelfToSide.maxSpacingMm).toBe(400);
    expect(policy.shelfToSide.stationsCount).toBe(0);
  });

  it('flags a rule declaring both patterns and an invalid spacing (#1065)', () => {
    const both: FactoryConstructionPolicy = {
      ...DEFAULT_FACTORY_CONSTRUCTION_POLICY,
      floorToSide: {
        ...DEFAULT_FACTORY_CONSTRUCTION_POLICY.floorToSide,
        stationsCount: 3,
        maxSpacingMm: 250,
        provenance: 'factory',
      },
    };
    const res = validateConstructionPolicy(both);
    expect(res.valid).toBe(false);
    expect(res.issues).toContain('floorToSide: declare either stationsCount or maxSpacingMm, never both');

    const invalidSpacing: FactoryConstructionPolicy = {
      ...DEFAULT_FACTORY_CONSTRUCTION_POLICY,
      shelfToSide: {
        ...DEFAULT_FACTORY_CONSTRUCTION_POLICY.shelfToSide,
        stationsCount: 0,
        maxSpacingMm: -1,
        provenance: 'factory',
      },
    };
    const spacingRes = validateConstructionPolicy(invalidSpacing);
    expect(spacingRes.valid).toBe(false);
    expect(spacingRes.issues).toContain('shelfToSide: maxSpacingMm must be a positive finite number');
  });

  it('keeps a component spacing exception through the structured blob (#1065)', () => {
    const policy: FactoryConstructionPolicy = {
      ...DEFAULT_FACTORY_CONSTRUCTION_POLICY,
      componentOverrides: {
        'comp-1': {
          componentId: 'comp-1',
          maxSpacingMm: 300,
          startMarginMm: 45,
          provenance: 'component',
        },
      },
    };
    const overrides = policyToOverlayOverrides(policy);
    const blob = overrides['joint.constructionPolicy'] as { componentOverrides?: Record<string, { maxSpacingMm?: number }> };
    expect(blob.componentOverrides?.['comp-1']?.maxSpacingMm).toBe(300);
    const reconstituted = overlayOverridesToPolicy(overrides);
    expect(reconstituted.componentOverrides?.['comp-1']?.maxSpacingMm).toBe(300);
  });

  it('restoreInheritance cleanly removes an override without copying the current value', () => {
    const customPolicy: FactoryConstructionPolicy = {
      ...DEFAULT_FACTORY_CONSTRUCTION_POLICY,
      floorToSide: {
        systemId: 'screw-only',
        stationsCount: 5,
        startMarginMm: 40,
        endMarginMm: 40,
        provenance: 'factory',
      },
      componentOverrides: {
        'comp-1': {
          componentId: 'comp-1',
          constructiveRole: 'horizontal',
          provenance: 'component',
        },
      },
    };

    const restoredFloor = restoreInheritance(customPolicy, 'floorToSide');
    expect(restoredFloor.floorToSide).toEqual(DEFAULT_FACTORY_CONSTRUCTION_POLICY.floorToSide);
    expect(restoredFloor.floorToSide.provenance).toBe('library');

    const restoredComponent = restoreInheritance(restoredFloor, 'comp-1');
    expect(restoredComponent.componentOverrides?.['comp-1']).toBeUndefined();
  });

  it('sigue validando los bounds de componentOverrides junto a la familia nueva (#1699)', () => {
    // Regresión: la validación de excepciones por componente existía en base
    // y no debe perderse al añadir doorHingeDemand.
    const invalid: FactoryConstructionPolicy = {
      ...DEFAULT_FACTORY_CONSTRUCTION_POLICY,
      componentOverrides: {
        'comp-locura': {
          componentId: 'comp-locura',
          stationsCount: 11,
          maxSpacingMm: -5,
          startMarginMm: 2,
          endMarginMm: 900,
          provenance: 'component',
        },
      },
    };
    const issues = validateConstructionPolicy(invalid).issues;
    expect(issues.some((issue) => issue.includes('componentOverrides.comp-locura: stationsCount must be between 1 and 10'))).toBe(true);
    expect(issues.some((issue) => issue.includes('componentOverrides.comp-locura: maxSpacingMm must be a positive finite number'))).toBe(true);
    expect(issues.some((issue) => issue.includes('componentOverrides.comp-locura: declare either stationsCount or maxSpacingMm, never both'))).toBe(true);
    expect(issues.some((issue) => issue.includes('componentOverrides.comp-locura: startMarginMm must be between 10mm and 300mm'))).toBe(true);
    expect(issues.some((issue) => issue.includes('componentOverrides.comp-locura: endMarginMm must be between 10mm and 300mm'))).toBe(true);
    expect(validateConstructionPolicy(DEFAULT_FACTORY_CONSTRUCTION_POLICY).valid).toBe(true);
  });

  it('la excepción hingeDemand de un componente responde al mismo bound 2..5 (#1699)', () => {
    const invalid: FactoryConstructionPolicy = {
      ...DEFAULT_FACTORY_CONSTRUCTION_POLICY,
      componentOverrides: {
        'comp-pue': {
          componentId: 'comp-pue',
          hingeDemand: {
            bands: [
              { upToHeightMm: 900, hinges: 6 },
              { upToHeightMm: 400, hinges: 1 },
            ],
            widthSurgeOverMm: -3,
          },
          provenance: 'component',
        },
      },
    };
    const issues = validateConstructionPolicy(invalid).issues;
    expect(issues.some((issue) => issue.includes('componentOverrides.comp-pue.hingeDemand: bands[0].hinges must be an integer between 2 and 5'))).toBe(true);
    expect(issues.some((issue) => issue.includes('componentOverrides.comp-pue.hingeDemand: bands[1].upToHeightMm must be positive and ascending'))).toBe(true);
    expect(issues.some((issue) => issue.includes('componentOverrides.comp-pue.hingeDemand: bands[1].hinges must be an integer between 2 and 5'))).toBe(true);
    expect(issues.some((issue) => issue.includes('componentOverrides.comp-pue.hingeDemand: widthSurgeOverMm must be a non-negative number'))).toBe(true);
    expect(
      validateConstructionPolicy({
        ...DEFAULT_FACTORY_CONSTRUCTION_POLICY,
        componentOverrides: {
          'comp-pue': {
            componentId: 'comp-pue',
            hingeDemand: { bands: [{ upToHeightMm: 2400, hinges: 5 }] },
            provenance: 'component',
          },
        },
      }).valid,
    ).toBe(true);
  });
});
