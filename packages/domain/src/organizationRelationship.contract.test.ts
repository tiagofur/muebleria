import { describe, expect, it } from 'vitest';
import fixture from '../../../contracts/relationshipCapabilities.contract.json';
import { relationshipCapabilities, relationshipTermsWithin } from './organizationRelationship';

describe('permisos de un vínculo entre talleres', () => {
  it('coincide con el contrato compartido con Go', () => {
    for (const [type, entries] of Object.entries(fixture.types)) {
      expect(relationshipCapabilities(type), type).toEqual(entries);
    }
    expect(relationshipCapabilities('otro')).toEqual([]);
  });

  it('distingue quitar de sumar', () => {
    const both = ['a', 'b'];
    const early = '2027-01-01T00:00:00Z';
    const late = '2028-01-01T00:00:00Z';
    const within = (capabilities: string[], validTo: string | null, base: string[], baseTo: string | null) =>
      relationshipTermsWithin({ capabilities, validTo }, { capabilities: base, validTo: baseTo });
    expect(within(both, early, both, early)).toBe(true);
    expect(within(['a'], null, both, null)).toBe(true);
    expect(within(both, null, ['a'], null)).toBe(false);
    expect(within(both, early, both, late)).toBe(true);
    expect(within(both, late, both, early)).toBe(false);
    expect(within(both, late, both, null)).toBe(true);
    expect(within(both, null, both, late)).toBe(false);
    expect(within(['a'], late, both, early)).toBe(false);
  });
});
