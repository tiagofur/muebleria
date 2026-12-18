import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getAvailableTechnicalTransitions } from './technicalWorkflow';
import { roleCanUpdateTechnicalWorkflow } from '../rbac';
import type { ProjectTechnicalStatus } from '../types';

// #1831 — the server rejects any transition this map does not list; the Go
// side reads the same fixture (internal/domain/after_sales_rbac_test.go).
const fixturePath = resolve(
  __dirname,
  '../../../../contracts/fixtures/technicalWorkflowTransitions.contract.json',
);

describe('technical workflow transitions parity (TS↔Go)', () => {
  const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as {
    transitions: Record<string, string[]>;
    allRoles: string[];
    updateRoles: string[];
  };

  it('roles that may move the technical workflow', () => {
    for (const role of fixture.allRoles) {
      expect(roleCanUpdateTechnicalWorkflow(role)).toBe(fixture.updateRoles.includes(role));
    }
  });

  it('lists every status', () => {
    expect(Object.keys(fixture.transitions)).toHaveLength(8);
  });

  for (const [from, to] of Object.entries(fixture.transitions)) {
    it(`${from} → ${to.join(', ')}`, () => {
      expect(getAvailableTechnicalTransitions(from as ProjectTechnicalStatus)).toEqual(to);
    });
  }
});
