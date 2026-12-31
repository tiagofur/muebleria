import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Module, OptionChoices } from '@granete/domain';
import { catalogFromApi } from '@granete/storage';
import { canShowProjectPricePreview } from '../projects/helpers/projectOptionHelpers';
import { requiredGroupCodesForModule, selectableGroupCodesForModule } from './optionGroupHelpers';
import { usedOptionRolesForModule } from '../modules/helpers/moduleRolePickers';

const contract = JSON.parse(
  readFileSync(resolve(__dirname, '../../../../contracts/withheldRecipes.contract.json'), 'utf8'),
);
const read = (rows: Record<string, unknown>) =>
  catalogFromApi({ materials: [], edges: [], categories: [], customers: [], ...rows } as never);
const factory = read(contract.catalog);
const store = read(contract.withheld);

const groupsOf = (catalog: typeof factory, module: Module, choices: OptionChoices) => {
  const args = [
    module, catalog.optionGroups, catalog.components, catalog.structures, catalog.agregados,
    catalog.optionGroups, choices,
  ] as const;
  return { selectable: selectableGroupCodesForModule(...args), required: requiredGroupCodesForModule(...args) };
};

describe('un catálogo sin recetas pide las mismas opciones (#454)', () => {
  const picks: OptionChoices[] = [{}, { CAJON: 'drawer-a' }, { CAJON: 'drawer-b' }];
  factory.modules.forEach((module, index) => {
    const withheld = store.modules[index]!;
    it(module.name, () => {
      expect(withheld.recipeWithheld).toBe(true);
      for (const choices of picks) {
        for (const baseMode of [undefined, 'none', 'plinth_board', 'legs'] as const) {
          const base = baseMode ? { baseMode } : {};
          const own = groupsOf(factory, { ...module, ...base }, choices);
          expect(own.selectable.length).toBeGreaterThan(0);
          expect(groupsOf(store, { ...withheld, ...base }, choices)).toEqual(own);
        }
      }
      // The 3D defaults may name more groups than with the recipe, never fewer.
      const pickers = (m: Module, c: typeof factory) =>
        usedOptionRolesForModule(m, c.components, c.structures, c.agregados, c.optionGroups);
      expect([...pickers(withheld, store)]).toEqual(expect.arrayContaining([...pickers(module, factory)]));
    });
  });

  it('el accesorio del cajón sigue la elección', () => {
    const drawers = store.modules.find((m) => m.id === 'doors')!;
    expect(groupsOf(store, drawers, { CAJON: 'drawer-a' }).required).toContain('CORREDERA');
    expect(groupsOf(store, drawers, { CAJON: 'drawer-a' }).required).not.toContain('INSERTO');
    expect(groupsOf(store, drawers, { CAJON: 'drawer-b' }).required).toContain('INSERTO');
  });

  it('la cotización avisa la opción que falta', () => {
    const project = { items: [{ id: 'i', moduleId: 'plain', quantity: 1, optionChoices: {} }] } as never;
    expect(canShowProjectPricePreview(project, store.modules, store.optionGroups, [], store.structures, store.agregados, store.optionGroups))
      .toEqual({ ok: false, missingGroups: ['CORREDERA'] });
  });
});
