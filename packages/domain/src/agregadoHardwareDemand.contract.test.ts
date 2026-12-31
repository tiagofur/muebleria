import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveBom } from './engine/bom';
import type { Catalog, ComponentPlacement, Module, OptionChoices } from './types';

// #1969 — the same fixture runs in Go (agregado_hardware_demand_contract_test.go).
const fixture = JSON.parse(
  readFileSync(resolve(__dirname, '../../../contracts/agregadoHardwareDemand.contract.json'), 'utf8'),
) as {
  readonly schemaId: string;
  readonly catalog: Catalog;
  readonly doorRule: {
    readonly cases: readonly {
      readonly placement: ComponentPlacement;
      readonly placementOverride?: ComponentPlacement;
      readonly role: string;
      readonly hinges: number;
    }[];
  };
  readonly scenarios: readonly {
    readonly name: string;
    readonly agregados: Module['agregados'];
    readonly moduleHardwareLines?: Module['hardwareLines'];
    readonly choices: OptionChoices;
    readonly expected?: Readonly<Record<string, number>>;
    readonly expectedError?: string;
  }[];
};

describe('agregadoHardwareDemand contract (#1969)', () => {
  it('reads the schema it was written for', () => {
    expect(fixture.schemaId).toBe('granete.agregadoHardwareDemand.v1');
  });

  it.each(['st-base', undefined])('buys what the recipe carries (structure: %s)', (structureId) => {
    for (const scenario of fixture.scenarios) {
      const module: Module = {
        id: 'mod', code: 'MOD', name: 'Mueble', structureId,
        externalDims: { width: 800, height: 720, depth: 560 },
        agregados: scenario.agregados, hardwareLines: scenario.moduleHardwareLines ?? [],
      };
      const resolveIt = () => resolveBom(module, scenario.choices, fixture.catalog);
      if (scenario.expectedError) {
        expect(resolveIt, scenario.name).toThrow(scenario.expectedError);
        continue;
      }
      const totals: Record<string, number> = {};
      for (const line of resolveIt().hardwareLines) {
        totals[line.hardwareId] = (totals[line.hardwareId] ?? 0) + line.quantity;
      }
      expect(totals, scenario.name).toEqual(scenario.expected);
    }
  });
});

describe('door rule contract (#1983)', () => {
  it.each(fixture.doorRule.cases)(
    '$placement (override $placementOverride) with role $role buys $hinges hinges',
    ({ placement, placementOverride, role, hinges }) => {
      const catalog: Catalog = {
        ...fixture.catalog,
        components: (fixture.catalog.components ?? []).map((component) =>
          component.id === 'door' ? { ...component, placement, optionRoles: [role] } : component,
        ),
      };
      const module: Module = {
        id: 'mod', code: 'MOD', name: 'Mueble', structureId: 'st-base',
        externalDims: { width: 800, height: 720, depth: 560 },
        components: [{ componentId: 'door', quantity: 1, placementOverride }],
        hardwareLines: [],
      };
      const bom = resolveBom(module, { [role]: 'mat-18', BISAGRA: 'hw-hinge' }, catalog);
      const bought = bom.hardwareLines
        .filter((line) => line.hardwareId === 'hw-hinge')
        .reduce((total, line) => total + line.quantity, 0);
      expect(bought).toBe(hinges);
    },
  );
});
