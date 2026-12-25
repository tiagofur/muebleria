import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CUT_PLAN_CONFIG,
  optimizeCutPlan,
  packSingleSheetGuillotineBestFit,
  type CutPlan,
  type CutPlanConfig,
  type MaterialBoard,
  type PartDrillingPattern,
  type ProductionCutRow,
} from '@granete/domain';
import { generatePtxString } from './ptxCutPlanExport';
import { cutsFromProgram } from './ptxPlanCuts';
import { generateDxfByPiece, generateDxfBySheet } from './dxfCutPlanExport';
import { compileCutPlanToPtxDocument } from './ptx/compileCutPlan';
import { GOLDEN_R4_OPTIONS } from './ptx/cutPlanPtxGoldenR4';

const MEL = {
  id: 'm18', code: 'MEL18', name: 'Melamina Blanca', costPerM2: 10, wastePercent: 10,
  lengthMm: 2440, widthMm: 1830, thicknessMm: 18, grainDefault: false, boardPrice: 10, active: true,
} as MaterialBoard;

const row = (overrides: Partial<ProductionCutRow> = {}): ProductionCutRow => ({
  quantity: 1, lengthMm: 600, widthMm: 400, description: 'Pieza', materialName: MEL.name,
  materialCode: MEL.code, grain: 0, L1: 0, L2: 0, W1: 0, W2: 0, partCode: 'LAT', labelRef: 'M-LAT',
  ...overrides,
});

/** A sheet from the crosscut-first strategy — the one the old export broke. */
function bestFitVPlan(): CutPlan {
  const rows = [
    row({ partCode: 'A', lengthMm: 1400, widthMm: 900 }),
    row({ partCode: 'B', lengthMm: 900, widthMm: 1400 }),
    row({ partCode: 'C', lengthMm: 700, widthMm: 500 }),
    row({ partCode: 'D', lengthMm: 600, widthMm: 350 }),
  ].map((r) => ({ ...r, grain: 1 as const }));
  const config: CutPlanConfig = DEFAULT_CUT_PLAN_CONFIG;
  const { sheet, remaining } = packSingleSheetGuillotineBestFit(
    rows.map((originalRow, index) => ({
      originalRow, indexInUnrolled: index + 1, length: originalRow.lengthMm, width: originalRow.widthMm,
      grain: 1 as const, id: `${originalRow.partCode}-${index + 1}`,
    })),
    0, 2440, 1830, config, MEL.code, MEL.name, 18, true,
  );
  expect(remaining).toEqual([]);
  const base = optimizeCutPlan('p', rows, [MEL]);
  return {
    ...base,
    sheets: [{ ...base.sheets[0]!, ...sheet, strategy: 'saw-guillotine' } as CutPlan['sheets'][number]],
  };
}

function cutRows(ptx: string): string[] {
  return ptx.split('[CUTS]')[1]!.split('[REMNANTS]')[0]!.split('\r\n').filter((l) => l.startsWith('"PAT_'));
}

describe('#1850 E4 — [CUTS] del .ptx genérico', () => {
  it('emite cada división del programa validado, en su orden y posición', () => {
    const plan = bestFitVPlan();
    const sheet = plan.sheets[0]!;
    const divisions = sheet.cutProgram!.divisions;
    const rects = new Map(sheet.cutProgram!.regions.map((r) => [r.regionId, r.rect]));
    const rows = cutRows(generatePtxString({ cutPlan: plan })).map((l) => l.split(', '));
    expect(rows).toHaveLength(divisions.length);
    divisions.forEach((division, index) => {
      const kept = rects.get(division.keptRegionId)!;
      const start = division.axis === 'x' ? kept.xMm : kept.yMm;
      const extent = division.axis === 'x' ? kept.lengthMm : kept.widthMm;
      expect(rows[index]![4]).toBe((division.leadingBand ? start : start + extent).toFixed(1));
    });
    for (const code of ['A', 'B', 'C', 'D']) {
      expect(rows.some((cells) => cells[6]!.includes(code))).toBe(true);
    }
  });

  it('ningún corte atraviesa una pieza', () => {
    const plan = bestFitVPlan();
    const sheet = plan.sheets[0]!;
    const cuts = cutsFromProgram(sheet);
    sheet.cutProgram!.divisions.forEach((division, index) => {
      const parent = sheet.cutProgram!.regions.find((r) => r.regionId === division.parentRegionId)!.rect;
      const at = cuts[index]!.positionMm;
      for (const p of sheet.pieces) {
        const [lo, hi, crossLo, crossHi, parentLo, parentHi] = division.axis === 'x'
          ? [p.xMm, p.xMm + p.lengthMm, p.yMm, p.yMm + p.widthMm, parent.yMm, parent.yMm + parent.widthMm]
          : [p.yMm, p.yMm + p.widthMm, p.xMm, p.xMm + p.lengthMm, parent.xMm, parent.xMm + parent.lengthMm];
        const reaches = crossLo < parentHi - 0.01 && crossHi > parentLo + 0.01;
        expect(reaches && at > lo + 0.01 && at < hi - 0.01, `${cuts[index]!.type}@${at} × ${p.partCode}`).toBe(false);
      }
    });
  });

  it('sin programa guardado rechaza la disposición que las tiras atravesarían', () => {
    const plan = bestFitVPlan();
    const bare = { ...plan, sheets: plan.sheets.map(({ cutProgram: _dropped, ...sheet }) => sheet) };
    expect(() => generatePtxString({ cutPlan: bare })).toThrow(/sin atravesar piezas/);
    // La ruta congelada r1 tampoco emite ese corte.
    expect(() => generatePtxString({ cutPlan: plan, frozenGenericR1: true })).toThrow(/sin atravesar piezas/);
  });

  it('no inventa espesor de tablero ni de canto', () => {
    const plan = optimizeCutPlan('p', [row({ L1: 1, L2: 1, edgeBandThicknessMm: 0.45 })], [MEL]);
    expect(generatePtxString({ cutPlan: plan })).toContain('"0.45", "0.45", "0.0", "0.0"');
    const unknown = optimizeCutPlan('p', [row({ L1: 1 })], [MEL]);
    expect(generatePtxString({ cutPlan: unknown })).toContain('"", "0.0", "0.0", "0.0"');
    const noThickness = { ...plan, sheets: plan.sheets.map((s) => ({ ...s, thicknessMm: undefined })) };
    expect(() => generatePtxString({ cutPlan: noThickness })).toThrow(/no tiene espesor/);
  });
});

describe('#1850 E5 — PTX unificado con el mismo código de pieza en dos materiales', () => {
  it('compila con referencias de pieza distintas', () => {
    const other = { ...MEL, id: 'm15', code: 'MEL15', name: 'Melamina Gris', thicknessMm: 15 };
    const plan = optimizeCutPlan(
      'p',
      [
        row({ moduleCode: 'MODA', labelRef: 'MODA-LAT' }),
        row({ moduleCode: 'MODB', labelRef: 'MODB-LAT', materialCode: 'MEL15', materialName: other.name }),
      ],
      [MEL, other],
    );
    const ids = plan.sheets.flatMap((s) => s.pieces.map((p) => p.id));
    expect(new Set(ids).size).toBe(2);
    expect(() => compileCutPlanToPtxDocument(plan, GOLDEN_R4_OPTIONS)).not.toThrow();
  });
});

describe('#1850 E6 — DXF con perforación y canto descontado', () => {
  const BAND = 2;
  const pattern: PartDrillingPattern = {
    pieceCode: 'M-LAT', moduleCode: 'M', partName: 'Lateral', lengthMm: 600, widthMm: 400,
    materialName: MEL.name,
    holes: [
      { face: 'front', xMm: 37, yMm: 100, diameterMm: 5, depthMm: 10, type: 'shelf' },
      { face: 'back', xMm: 50, yMm: 200, diameterMm: 8, depthMm: 10, type: 'dowel' },
      { face: 'left', xMm: 9, yMm: 300, diameterMm: 8, depthMm: 30, type: 'dowel' },
      { face: 'top', xMm: 60, yMm: 9, diameterMm: 8, depthMm: 30, type: 'dowel' },
    ],
  };
  const circles = (dxf: string) =>
    [...dxf.matchAll(/0\nCIRCLE\n8\n(\w+)\n10\n([\d.-]+)\n20\n([\d.-]+)\n/g)]
      .map((m) => [m[1], Number(m[2]), Number(m[3])]);
  const planFor = (edges: Partial<ProductionCutRow>, grain: 0 | 1 = 1) =>
    optimizeCutPlan('p', [row({ grain, edgeBandThicknessMm: BAND, ...edges })], [MEL]);

  it('canto en los cuatro lados: los agujeros se corren el espesor del canto', () => {
    const plan = planFor({ L1: 1, L2: 1, W1: 1, W2: 1 });
    const [file] = generateDxfByPiece({ cutPlan: plan, drilling: [pattern] });
    expect([file!.lengthMm, file!.widthMm]).toEqual([596, 396]);
    // Medido en la pieza terminada menos 2 mm; el posterior espeja sobre 396.
    expect(circles(file!.dxfContent)).toEqual([
      ['PERF_F5', 98, 35],
      ['PERF_B8', 198, 348],
      ['PERF_CANTO8', 298, 0],
      ['PERF_CANTO8', 596, 58],
    ]);
  });

  it('canto sólo en los lados largos: corre el ancho y no el largo', () => {
    const plan = planFor({ L1: 1, L2: 1 });
    const [file] = generateDxfByPiece({ cutPlan: plan, drilling: [pattern] });
    expect(circles(file!.dxfContent)[0]).toEqual(['PERF_F5', 100, 35]);
  });

  it('una copia usa el mismo corrimiento', () => {
    const plan = planFor({ L1: 1, L2: 1, W1: 1, W2: 1, quantity: 2 });
    const files = generateDxfByPiece({ cutPlan: plan, drilling: [pattern] });
    expect(files).toHaveLength(2);
    expect(circles(files[1]!.dxfContent)).toEqual(circles(files[0]!.dxfContent));
  });

  it('canto en un solo lado: no adivina, nombra la pieza', () => {
    for (const edges of [{ L1: 1 }, { W2: 1 }, { L1: 1, L2: 1, W1: 1 }] as const) {
      expect(() => generateDxfBySheet({ cutPlan: planFor(edges), drilling: [pattern] })).toThrow(
        /M-LAT: lleva canto en un solo lado/,
      );
    }
  });

  it('sin descontar el canto exporta aunque esté en un solo lado', () => {
    const plan = optimizeCutPlan('p', [row({ grain: 1, L1: 1, edgeBandThicknessMm: BAND })], [MEL], {
      ...DEFAULT_CUT_PLAN_CONFIG, deductEdgeBand: false,
    });
    const [file] = generateDxfByPiece({ cutPlan: plan, drilling: [pattern] });
    expect(circles(file!.dxfContent)[0]).toEqual(['PERF_F5', 100, 37]);
  });

  it('una diferencia que el canto no explica sigue bloqueando', () => {
    const plan = planFor({ L1: 1, L2: 1, W1: 1, W2: 1 });
    expect(() => generateDxfByPiece({ cutPlan: plan, drilling: [{ ...pattern, lengthMm: 610 }] })).toThrow(
      /frame differs/,
    );
  });
});
