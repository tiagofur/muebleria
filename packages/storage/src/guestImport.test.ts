import { describe, it, expect } from 'vitest';
import type { Catalog, Project } from '@granete/domain';
import { createSeedWorkspace } from './seed';
import { planGuestImport } from './guestImport';

// #1846 W8 — the guest import is create-only and carries the demo seed only
// where imported work needs it.

const empty: Catalog = { materials: [], edges: [], hardware: [], optionGroups: [], modules: [] };

function ids(list: readonly { id: string }[] | undefined): string[] {
  return (list ?? []).map((e) => e.id).sort();
}

describe('planGuestImport', () => {
  const seed = createSeedWorkspace();
  const demoModule = seed.catalog.modules[0]!;

  it('skips the demo projects and anything the server already holds', () => {
    const own = { ...seed.projects[0]!, id: 'own-1' } as Project;
    const existing = { ...seed.projects[0]!, id: 'own-2' } as Project;
    const plan = planGuestImport(
      { catalog: seed.catalog, projects: [...seed.projects, own, existing] },
      { catalog: empty, projectIds: new Set(['own-2']), templateIds: new Set() },
    );
    expect(plan.projects.map((p) => p.id)).toEqual(['own-1']);
  });

  it('brings demo catalog entities only when imported work references them', () => {
    const own = {
      ...seed.projects[0]!,
      id: 'own-1',
      items: [{ id: 'line-1', moduleId: demoModule.id, quantity: 1, optionChoices: {} }],
    } as unknown as Project;
    const plan = planGuestImport(
      { catalog: seed.catalog, projects: [own] },
      { catalog: empty, projectIds: new Set(), templateIds: new Set() },
    );
    expect(ids(plan.catalog.modules)).toEqual([demoModule.id]);
    // The module's own references travel too (transitively).
    const referencedMaterials = seed.catalog.materials.filter((m) => JSON.stringify(demoModule).includes(m.id));
    for (const m of referencedMaterials) expect(ids(plan.catalog.materials)).toContain(m.id);
    // Unreferenced demo modules stay behind.
    expect(plan.catalog.modules.length).toBeLessThan(seed.catalog.modules.length);
  });

  it('always brings entities the guest created, never ones the server has', () => {
    const mine = { ...seed.catalog.materials[0]!, id: 'my-material' };
    const theirs = { ...seed.catalog.materials[0]!, id: 'server-material' };
    const plan = planGuestImport(
      { catalog: { ...seed.catalog, materials: [...seed.catalog.materials, mine, theirs] }, projects: [] },
      { catalog: { ...empty, materials: [theirs] }, projectIds: new Set(), templateIds: new Set() },
    );
    expect(ids(plan.catalog.materials)).toContain('my-material');
    expect(ids(plan.catalog.materials)).not.toContain('server-material');
  });

  it('plans nothing for the untouched demo seed', () => {
    const plan = planGuestImport(
      { catalog: seed.catalog, projects: seed.projects },
      { catalog: empty, projectIds: new Set(), templateIds: new Set() },
    );
    expect(plan.projects).toEqual([]);
    expect(Object.values(plan.catalog).every((v) => !Array.isArray(v) || v.length === 0)).toBe(true);
  });
});
