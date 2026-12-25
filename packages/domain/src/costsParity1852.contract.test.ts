import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveModuleAgregadoAssembliesDetailed } from './agregadoAssembly';
import { resolveBom } from './engine/bom';
import { calcProjectBreakdownWithProfileDemand, captureQuoteSnapshot, transitionProjectStatus } from './engine/pricing';
import { evaluatePartFormula } from './engine/shared';
import { computeJobCostSummary, valueMaterialConsumptions, type MaterialConsumptionInput, type TimeEntry } from './jobCosting';
import type { Catalog, Module, Project } from './types';

// #1852 — costos y medidas idénticos en la web y en el servidor. Autoridad
// única: contracts/costsParity1852.contract.json. El espejo Go vive en
// backend-go/internal/domain/engine/costs_parity_1852_test.go y
// backend-go/internal/domain/jobCostingParity_test.go.

interface EngineCase {
  name: string;
  withoutStructure?: boolean;
  agregado: { widthMm: number; heightMm: number; depthMm: number; variantNominalMm?: number };
  instance: { quantity: number; widthFormula?: string; heightFormula?: string; depthFormula?: string; layoutDirection?: string };
  part: { lengthFormula: string; widthFormula: string; lengthRuleFactor?: number };
  expectedParts: { lengthMm: number; widthMm: number }[];
  expectedNotices?: string[];
}
interface Fixture {
  jobCosting: { name: string; laborRatePerHour: number; entries: { minutes: number; ratePerHour: number; removed?: boolean }[]; reworkMinutes: number; expectedLaborCost: number | null }[];
  materialTruth: { name: string; inputs: MaterialConsumptionInput[]; expectedTruth: string }[];
  formulas: { formula: string; dims: { W: number; H: number; D: number }; expected?: number; error?: boolean }[];
  module: { widthMm: number; heightMm: number; depthMm: number; carcassThicknessMm: number; frontThicknessMm: number };
  cases: EngineCase[];
  hingeException: { doorHeightMm: number; exceptionHinges: number; expectedHinges: number; expectedWithoutException: number };
  frozenQuote: { marginFactor: number; itemQuantity: number; profileDemand: { hardwareId: string; quantity: number }[]; hardwareCostPerUnit: number; expectedDemandInSalePrice: number };
}

const f = JSON.parse(
  readFileSync(resolve(__dirname, '../../../contracts/costsParity1852.contract.json'), 'utf8'),
) as Fixture;

const NO_EDGES = ['L1', 'L2', 'W1', 'W2'].map((side) => ({ side, enabled: false }));
const CHOICES = { CUERPO: 'mat-cuerpo', FRENTE: 'mat-frente', BISAGRA: 'hw-bisagra' };

function board(id: string, placement: string, role: string, length: string, width: string) {
  return {
    id, code: id, name: id, placement,
    geometry: { kind: 'rectangular_board', lengthMm: 500, widthMm: 500, thicknessMm: 18, lengthFormula: length, widthFormula: width },
    optionRoles: [role], defaultEdges: NO_EDGES, active: true,
  };
}

function material(id: string, thicknessMm: number) {
  return { id, code: id, name: id, widthMm: 1830, lengthMm: 2440, thicknessMm, grainDefault: false, boardPrice: 100, wastePercent: 0, costPerM2: 100, active: true };
}

function build(c?: EngineCase, extra: object = {}): { module: Module; catalog: Catalog } {
  const module = {
    id: 'mod', code: 'MOD', name: 'Mueble', structureId: c?.withoutStructure ? undefined : 'st', baseMode: 'none',
    externalDims: { width: f.module.widthMm, height: f.module.heightMm, depth: f.module.depthMm },
    components: [], hardwareLines: [],
    agregados: c
      ? [{ id: 'inst-1', agregadoId: 'agr', quantity: c.instance.quantity, layoutDirection: c.instance.layoutDirection,
          dimensions: { widthFormula: c.instance.widthFormula, heightFormula: c.instance.heightFormula, depthFormula: c.instance.depthFormula } }]
      : [],
    ...extra,
  } as unknown as Module;
  const nominal = c?.agregado.variantNominalMm;
  const catalog = {
    structures: [{ id: 'st', code: 'ST', name: 'Cuerpo', active: true, agregados: [], components: [{ componentId: 'lateral', quantity: 1 }] }],
    components: [
      board('lateral', 'lateral_izquierdo', 'CUERPO', 'PH', 'PD'),
      board('pieza', 'interno', 'FRENTE', c?.part.lengthFormula ?? 'PH', c?.part.widthFormula ?? 'PW'),
      board('puerta', 'puerta', 'FRENTE', String(f.hingeException.doorHeightMm), '400'),
    ],
    agregados: c
      ? [{
          id: 'agr', code: 'AGR-1', name: 'Agregado', active: true, hardwareLines: [],
          externalDims: { width: c.agregado.widthMm, height: c.agregado.heightMm, depth: c.agregado.depthMm },
          ...(nominal ? { variantSets: [{ id: 'set-1', dimension: 'depth', variants: [{ hardwareId: 'hw-x', nominalDimensionMm: nominal }] }] } : {}),
          components: [{
            componentId: 'pieza', quantity: 1,
            ...(c.part.lengthRuleFactor
              ? { overrides: { lengthRule: { source: 'selected_variant', variantSetId: 'set-1', multiplier: c.part.lengthRuleFactor, offsetMm: 0 } } }
              : {}),
          }],
        }]
      : [],
    materials: [material('mat-cuerpo', f.module.carcassThicknessMm), material('mat-frente', f.module.frontThicknessMm)],
    edges: [],
    hardware: [
      { id: 'hw-bisagra', code: 'BIS', name: 'Bisagra', unit: 'piece', costPerUnit: 1, active: true },
      { id: 'hw-prof', code: 'PRF', name: 'Minifix', unit: 'piece', costPerUnit: f.frozenQuote.hardwareCostPerUnit, active: true },
    ],
    optionGroups: [], categories: [], modules: [module],
  } as unknown as Catalog;
  return { module, catalog };
}

describe('#1852 — costeo de obra', () => {
  it.each(f.jobCosting)('$name', (c) => {
    const summary = computeJobCostSummary({
      timeEntries: c.entries.map((e, i) => ({
        id: `t${i}`, category: 'cut', minutes: e.minutes, ratePerHour: e.ratePerHour, at: '2026-12-24T00:00:00Z',
        ...(e.removed ? { removedAt: '2026-12-24T01:00:00Z' } : {}),
      })) as TimeEntry[],
      laborRatePerHour: c.laborRatePerHour,
      rework: { materialCost: 0, laborMinutes: c.reworkMinutes },
      otherCosts: [],
    });
    expect(summary.actualLaborCost).toBe(c.expectedLaborCost);
    if (c.expectedLaborCost === null) expect(summary.actualDirectCost).toBeNull();
  });

  it.each(f.materialTruth)('$name', (c) => {
    const material = valueMaterialConsumptions(c.inputs);
    expect(material.truth).toBe(c.expectedTruth);
    const summary = computeJobCostSummary({ timeEntries: [], laborRatePerHour: 0, otherCosts: [], material });
    expect(summary.actualMaterialTruth).toBe(c.expectedTruth);
  });
});

describe('#1852 — evaluador de fórmulas', () => {
  it.each(f.formulas)('$formula', (c) => {
    if (c.error) expect(() => evaluatePartFormula(c.formula, c.dims)).toThrow();
    else expect(evaluatePartFormula(c.formula, c.dims)).toBe(c.expected);
  });
});

describe('#1852 — piezas de un mueble compuesto', () => {
  it.each(f.cases)('$name', (c) => {
    const { module, catalog } = build(c);
    const bom = resolveBom(module, CHOICES, catalog);
    const parts = bom.boardParts.filter((p) => p.id.includes('pieza-copy-'));
    expect(parts.map((p) => ({ lengthMm: p.lengthMm, widthMm: p.widthMm }))).toEqual(c.expectedParts);
    expect(bom.notices ?? []).toEqual(c.expectedNotices ?? []);
  });

  // #1857: la vista 3D usa el mismo vano que el despiece: espesor real del
  // cuerpo en T y medidas propias de la receta.
  it.each([
    { widthFormula: 'PW-2*T', own: 500, expected: 570 },
    { widthFormula: undefined, own: 500, expected: 500 },
  ])('el ensamble dibujado mide como el despiece ($expected)', ({ widthFormula, own, expected }) => {
    const { module, catalog } = build({ ...f.cases[0]!, agregado: { widthMm: own, heightMm: 0, depthMm: 18 }, instance: { quantity: 1, widthFormula } });
    const [agregado] = catalog.agregados!;
    const at = (ref: string) => ({ ref, offsetMm: 0 });
    const withMember = {
      ...catalog,
      agregados: [{
        ...agregado,
        rigidMembers: [{ memberId: 'm', role: 'slide', source: { kind: 'fixed', fixed: { hardwareId: 'hw-prof' } }, placement: { x: at('max'), y: at('min'), z: at('min') }, bomRole: 'non_purchasing' }],
      }],
    } as unknown as Catalog;
    const dims = module.externalDims!;
    const { assemblies, rejections } = resolveModuleAgregadoAssembliesDetailed(module, dims, withMember, { optionChoices: CHOICES });
    expect(rejections).toEqual([]);
    expect(assemblies[0]!.resolvedAssembly!.rigidMembers[0]!.localTransform.translationMm[0]).toBe(expected);
    expect(resolveBom(module, CHOICES, withMember).boardParts.find((p) => p.id.includes('pieza-copy-'))!.widthMm).toBe(expected);
  });

  it('la excepción de bisagras del componente llega a la compra', () => {
    const { module, catalog } = build(undefined, { components: [{ componentId: 'puerta', quantity: 1 }] });
    const hinges = (cat: Catalog) =>
      resolveBom(module, CHOICES, cat).hardwareLines.find((l) => l.hardwareId === 'hw-bisagra')?.quantity;
    expect(hinges(catalog)).toBe(f.hingeException.expectedWithoutException);
    const withException = {
      ...catalog,
      constructionPolicy: {
        componentOverrides: {
          puerta: { hingeDemand: { bands: [{ upToHeightMm: 2400, hinges: f.hingeException.exceptionHinges }] } },
        },
      },
    } as unknown as Catalog;
    expect(hinges(withException)).toBe(f.hingeException.expectedHinges);
  });

  it('un mueble sin estructura ni medidas falla con nombre en vez de usar 600×720×560', () => {
    const { module, catalog } = build(f.cases[0]);
    const sinMedidas = { ...module, structureId: undefined, externalDims: undefined } as unknown as Module;
    expect(() => resolveBom(sinMedidas, CHOICES, catalog)).toThrow(/medidas externas/);
    const conZocalo = { ...sinMedidas, agregados: [], baseMode: 'plinth_board' } as unknown as Module;
    expect(() => resolveBom(conZocalo, { ...CHOICES, ZOCLO: 'mat-cuerpo' }, catalog)).toThrow(/medidas externas/);
    // Sin nada que dependa de la medida, el mueble sigue cotizando.
    const soloHerraje = { ...sinMedidas, agregados: [], hardwareLines: [{ id: 'l', quantity: 2, optionRole: 'BISAGRA' }] } as unknown as Module;
    expect(resolveBom(soloHerraje, CHOICES, catalog).hardwareLines).toHaveLength(1);
  });
});

describe('#1852 — precio congelado = vista previa', () => {
  it('incluye los herrajes por perfil', () => {
    const { catalog } = build();
    const q = f.frozenQuote;
    const project = {
      id: 'p', name: 'P', status: 'draft', marginFactor: q.marginFactor, laborFixedCost: 0, currency: 'MXN',
      items: [{ id: 'i', moduleId: 'mod', quantity: q.itemQuantity, optionChoices: CHOICES }],
    } as unknown as Project;
    const demand = [q.profileDemand];
    const preview = calcProjectBreakdownWithProfileDemand(project, catalog, demand);
    const closed = transitionProjectStatus(project, 'quoted', catalog, '2026-12-24T00:00:00Z', demand);
    expect(closed.priceSnapshot?.breakdown).toEqual(preview);
    expect(closed.priceSnapshot?.hardwareCostPerUnit?.['hw-prof']).toBe(q.hardwareCostPerUnit);
    const without = captureQuoteSnapshot(project, catalog);
    expect(preview.salePrice - without.breakdown.salePrice).toBeCloseTo(q.expectedDemandInSalePrice, 9);
  });
});
