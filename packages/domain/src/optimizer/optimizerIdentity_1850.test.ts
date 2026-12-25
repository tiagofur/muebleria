import { describe, expect, it } from 'vitest';
import type { MaterialBoard, ProductionCutRow } from '../types';
import { ValidationError } from '../errors';
import { optimizeCutPlan } from './guillotine';
import { DEFAULT_CUT_PLAN_CONFIG } from './types';

// #1850 E1/E2/E5/E9 — the cut plan never mixes boards that share a name,
// never invents a board, never loses a piece and keeps ids unique.

const board = (overrides: Partial<MaterialBoard>): MaterialBoard => ({
  id: 'mat',
  code: 'MAT',
  name: 'Melamina Blanca',
  costPerM2: 10,
  wastePercent: 10,
  lengthMm: 2440,
  widthMm: 1830,
  thicknessMm: 18,
  grainDefault: false,
  boardPrice: 10,
  active: true,
  ...overrides,
});

const row = (overrides: Partial<ProductionCutRow>): ProductionCutRow => ({
  quantity: 1,
  lengthMm: 600,
  widthMm: 400,
  description: 'Pieza',
  materialName: 'Melamina Blanca',
  grain: 0,
  L1: 0,
  L2: 0,
  W1: 0,
  W2: 0,
  partCode: 'LAT',
  ...overrides,
});

const MEL15 = board({ id: 'm15', code: 'MEL15', thicknessMm: 15, lengthMm: 2440 });
const MEL18 = board({ id: 'm18', code: 'MEL18', thicknessMm: 18, lengthMm: 2750 });

describe('cut plan material identity (#1850 E1)', () => {
  it('two boards with the same name are planned apart, each with its own format', () => {
    const plan = optimizeCutPlan('p', [row({ materialCode: 'MEL15' }), row({ materialCode: 'MEL18' })], [MEL15, MEL18]);
    expect(plan.sheets).toHaveLength(2);
    const byCode = new Map(plan.sheets.map((s) => [s.materialCode, s]));
    expect(byCode.get('MEL15')).toMatchObject({ sheetLengthMm: 2440, thicknessMm: 15 });
    expect(byCode.get('MEL18')).toMatchObject({ sheetLengthMm: 2750, thicknessMm: 18 });
    for (const sheet of plan.sheets) expect(sheet.pieces).toHaveLength(1);
  });

  it('a material missing from the catalog fails closed instead of a 2440×1830 board', () => {
    expect(() => optimizeCutPlan('p', [row({ materialCode: 'GONE' })], [MEL15])).toThrow(ValidationError);
  });

  it('a board without format fails closed', () => {
    const flat = board({ code: 'FLAT', widthMm: 0 });
    expect(() => optimizeCutPlan('p', [row({ materialCode: 'FLAT' })], [flat])).toThrow(/formato de tablero/);
  });

  it('a legacy row without code resolves by name only when the name is unique', () => {
    expect(() => optimizeCutPlan('p', [row({})], [MEL15, MEL18])).toThrow(ValidationError);
    expect(optimizeCutPlan('p', [row({})], [MEL15]).sheets[0]?.materialCode).toBe('MEL15');
  });
});

describe('cnc nesting never drops a piece (#1850 E2)', () => {
  it('a piece larger than the board rejects naming it', () => {
    const rows = [
      row({ materialCode: 'MEL15', partCode: 'BIG', lengthMm: 2600, widthMm: 600, grain: 1 }),
      row({ materialCode: 'MEL15', partCode: 'S' }),
    ];
    let caught: unknown;
    try {
      optimizeCutPlan('p', rows, [MEL15], { ...DEFAULT_CUT_PLAN_CONFIG, cutStrategy: 'cnc-nesting' });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ValidationError);
    expect((caught as ValidationError).message).toContain('BIG');
    expect((caught as ValidationError).context?.code).toBe('cut_plan.pieces_not_placed');
  });
});

describe('ids unique across the plan (#1850 E5)', () => {
  for (const cutStrategy of ['saw-guillotine', 'cnc-nesting'] as const) {
    it(`${cutStrategy}: the same partCode in two materials gives distinct piece, remnant and sheet ids`, () => {
      const plan = optimizeCutPlan(
        'p',
        [row({ materialCode: 'MEL15' }), row({ materialCode: 'MEL18' })],
        [MEL15, MEL18],
        { ...DEFAULT_CUT_PLAN_CONFIG, cutStrategy },
      );
      const pieceIds = plan.sheets.flatMap((s) => s.pieces.map((p) => p.id));
      expect(new Set(pieceIds).size).toBe(pieceIds.length);
      const remnantIds = plan.sheets.flatMap((s) => s.remnants.map((r) => r.id));
      expect(new Set(remnantIds).size).toBe(remnantIds.length);
      for (const sheet of plan.sheets) {
        for (const piece of sheet.pieces) expect(piece.sheetIndex).toBe(sheet.sheetIndex);
        for (const rem of sheet.remnants) expect(rem.sheetIndex).toBe(sheet.sheetIndex);
      }
    });
  }
});

describe('quantities (#1850 E9)', () => {
  it.each([0, -1, Number.NaN, 1.5])('quantity %s is rejected, never one piece', (quantity) => {
    expect(() => optimizeCutPlan('p', [row({ materialCode: 'MEL15', quantity })], [MEL15])).toThrow(/cantidad inválida/);
  });
});
