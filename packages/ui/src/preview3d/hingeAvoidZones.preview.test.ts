import { describe, expect, it } from 'vitest';
import { resolveBom, type Agregado, type Catalog, type Component, type EdgeAssignment, type Module, type OptionChoices } from '@granete/domain';
import { resolveModuleHardwarePlacements } from './project3dPreview';

// #1714 — el preview web dibuja las bisagras donde el layout Go y la
// perforación las ponen: las intermedias esquivan entrepaños y cajones
// internos; sin hueco libre, el aviso es visible.

const NO_EDGES: readonly EdgeAssignment[] = [
  { side: 'L1', enabled: false },
  { side: 'L2', enabled: false },
  { side: 'W1', enabled: false },
  { side: 'W2', enabled: false },
];

function fixture(shelfZ?: string, twoColumns = false): { module: Module; catalog: Catalog; choices: OptionChoices } {
  const door: Component = {
    id: 'comp-door', code: 'PUERTA', name: 'Puerta', placement: 'puerta',
    geometry: { kind: 'rectangular_board', lengthMm: 2100, widthMm: 600, thicknessMm: 18, lengthFormula: 'PH - 3', widthFormula: 'PW - 3' },
    defaultEdges: NO_EDGES, optionRoles: ['FRENTES'], active: true,
  };
  const shelf: Component = {
    id: 'comp-shelf', code: 'ENT', name: 'Entrepaño', placement: 'interno',
    geometry: { kind: 'rectangular_board', lengthMm: 540, widthMm: 564, thicknessMm: 18, lengthFormula: 'PD - 20', widthFormula: 'PW - 36' },
    defaultEdges: NO_EDGES, optionRoles: ['FRENTES'], active: true,
  };
  const agregado: Agregado = {
    id: 'agr-pue', code: 'AGR-PUE-DER', name: 'Puerta Derecha', active: true,
    externalDims: { width: 597, height: 2097, depth: 18 },
    components: [{
      componentId: 'comp-door', quantity: 1, placementOverride: 'puerta',
      overrides: { hardwarePlacements: [
        {
          optionRole: 'BISAGRA', anchorFace: 'back',
          countRule: { kind: 'hingeDemand', endOffsetBottomMm: 90, endOffsetTopMm: 90 },
          relativePosition: { xMm: 20.5, yMm: 90, xFormula: 'PW-20.5' },
        },
        // 2P: una segunda columna del patrón en la misma puerta.
        ...(twoColumns
          ? [{
              optionRole: 'BISAGRA', anchorFace: 'back' as const,
              countRule: { kind: 'hingeDemand' as const, endOffsetBottomMm: 90, endOffsetTopMm: 90 },
              relativePosition: { xMm: 20.5, yMm: 90, xFormula: '20.5' },
            }]
          : []),
      ] },
    }],
    hardwareLines: [],
  };
  const module: Module = {
    id: 'mod-1', code: 'MOD-PUE', name: 'Con puerta patrón', structureId: 'st-1',
    externalDims: { width: 600, height: 2100, depth: 560 },
    agregados: [{ id: 'inst-door', agregadoId: 'agr-pue', quantity: 1 }],
    hardwareLines: [],
  };
  const catalog: Catalog = {
    materials: [{ id: 'mat-1', code: 'MEL-18', name: 'Melamina 18', widthMm: 1830, lengthMm: 2440, thicknessMm: 18, grainDefault: true, boardPrice: 100, wastePercent: 0, costPerM2: 100, active: true }],
    edges: [],
    hardware: [{
      id: 'hw-standard', code: 'BIS-STD', name: 'Bisagra estándar', unit: 'piece', costPerUnit: 40, active: true, previewShape: 'hinge',
      hingeDemand: { bands: [{ upToHeightMm: 900, hinges: 2 }, { upToHeightMm: 1600, hinges: 3 }, { upToHeightMm: 2000, hinges: 4 }, { upToHeightMm: 2400, hinges: 5 }], widthSurgeOverMm: 650 },
    }],
    optionGroups: [
      { id: 'og-frentes', code: 'FRENTES', name: 'Frentes', kind: 'board', required: true, optionIds: ['mat-1'] },
      { id: 'og-bisagra', code: 'BISAGRA', name: 'Bisagra', kind: 'hardware', required: true, optionIds: ['hw-standard'] },
    ],
    components: [door, shelf],
    structures: [{
      id: 'st-1', code: 'EST', name: 'Cuerpo', active: true, agregados: [],
      components: shelfZ ? [{ componentId: 'comp-shelf', quantity: 1, overrides: { zFormula: shelfZ } }] : [],
    }],
    agregados: [agregado],
    modules: [module],
  };
  return { module, catalog, choices: { FRENTES: 'mat-1', BISAGRA: 'hw-standard' } };
}

function previewHinges(shelfZ?: string, twoColumns = false) {
  const { module, catalog, choices } = fixture(shelfZ, twoColumns);
  const parts = resolveBom(module, choices, catalog).boardParts;
  const notices: string[] = [];
  const placements = resolveModuleHardwarePlacements(module, parts, catalog.hardware, {
    structures: catalog.structures,
    agregados: catalog.agregados,
    optionChoices: choices,
    constructionPolicy: catalog.constructionPolicy,
    onHingeAvoidConflict: (notice) => notices.push(notice),
  });
  return { hinges: placements.filter((p) => p.hardwareId === 'hw-standard'), notices };
}

describe('#1714 — preview 3D: bisagras del patrón frente a entrepaños', () => {
  it('el entrepaño mueve sólo la intermedia que pisa (1047 → 998.5 sobre el largo de la puerta)', () => {
    const base = previewHinges();
    const moved = previewHinges('1040');
    expect(base.hinges).toHaveLength(5);
    expect(moved.hinges).toHaveLength(5);
    // La coordenada local que cambia es la del largo de la puerta: el
    // conjunto de valores debe ser el del layout Go.
    const axis = [0, 1, 2].find((k) =>
      base.hinges.some((h, i) => h.localPosition[k] !== moved.hinges[i]!.localPosition[k]),
    )!;
    const delta = base.hinges
      .map((h, i) => Math.abs(h.localPosition[axis]! - moved.hinges[i]!.localPosition[axis]!))
      .filter((d) => d > 0);
    expect(delta).toEqual([48.5]);
    expect(moved.notices).toEqual([]);
  });

  it('una bisagra extrema sobre un entrepaño no se mueve y deja un aviso visible', () => {
    const base = previewHinges();
    const { hinges, notices } = previewHinges('80');
    expect(hinges.map((h) => h.localPosition)).toEqual(base.hinges.map((h) => h.localPosition));
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('a 90 mm del borde inferior');
    expect(notices[0]).toContain('se conserva su posición nominal');
  });

  it('2P: las dos columnas del patrón se corren juntas y el aviso no se duplica en el modal', () => {
    const one = previewHinges('1040');
    const two = previewHinges('1040', true);
    expect(two.hinges).toHaveLength(10);
    const lengthAxisValues = (hs: typeof one.hinges) =>
      new Set(hs.map((h) => JSON.stringify(h.localPosition.filter((_, k) => k !== 0))));
    // Cada Y de la columna única aparece en la doble (misma posición sobre el largo).
    const singleYs = [...lengthAxisValues(one.hinges)];
    for (const y of singleYs) expect(lengthAxisValues(two.hinges).has(y)).toBe(true);
    const extreme = previewHinges('80', true);
    expect(new Set(extreme.notices).size).toBe(1);
  });
});
