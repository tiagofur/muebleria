/**
 * Shared engine helpers: catalog lookups, edge-band flag math, and the parametric
 * formula evaluator.
 *
 * Extracted from the original engine.ts so that bom / pricing / cut / labels can
 * all reuse them without creating import cycles between those modules.
 */

import { ValidationError } from '../errors';
import type {
  Catalog,
  EdgeAssignment,
  EdgeBand,
  Grain,
  Hardware,
  MaterialBoard,
  Module,
  OptionGroup,
} from '../types';
import { evaluateFormulaExpression } from './formulaParser';

/** Option-role convention for board-edge band choices (PRD §13.5). */
export const EDGE_OPTION_ROLE = 'EDGE';

export function findOptionGroup(
  catalog: Catalog,
  code: string,
): OptionGroup | undefined {
  return catalog.optionGroups.find((g) => g.code === code);
}

export function findMaterial(catalog: Catalog, id: string): MaterialBoard | undefined {
  return catalog.materials.find((m) => m.id === id);
}

export function findEdgeBand(catalog: Catalog, id: string): EdgeBand | undefined {
  return catalog.edges.find((e) => e.id === id);
}

export function findHardware(catalog: Catalog, id: string): Hardware | undefined {
  return catalog.hardware.find((h) => h.id === id);
}

export function findModule(catalog: Catalog, id: string): Module | undefined {
  return catalog.modules.find((m) => m.id === id);
}

export function edgeFlags(edges: readonly EdgeAssignment[]): {
  L1: number;
  L2: number;
  W1: number;
  W2: number;
} {
  const bySide = Object.fromEntries(
    edges.map((e) => [e.side, e.enabled ? 1 : 0]),
  ) as Record<string, number>;
  return {
    L1: bySide.L1 ?? 0,
    L2: bySide.L2 ?? 0,
    W1: bySide.W1 ?? 0,
    W2: bySide.W2 ?? 0,
  };
}

export function hasAnyEdgeEnabled(edges: readonly EdgeAssignment[]): boolean {
  return edges.some((e) => e.enabled);
}

// Grain kept as type-only import so the formula evaluator stays decoupled.
// (Referenced indirectly via the W/H/D substitution below.)
export type { Grain };

/** Go's math.Round: nearest integer, half away from zero (Math.round goes half up). */
export function roundMmLikeGo(value: number): number {
  return value < 0 ? -Math.round(-value) : Math.round(value);
}

/**
 * Safely evaluates simple math formulas involving W, H, D, T, B, PW, PH, PD, N variables and numbers.
 * B = plinth / toe-kick height (zoclo), mm.
 * IW = interior width, derived inside the evaluator as PW (or W fallback) − 2*T
 * (#1470); contexts without T (agregados) resolve IW = PW, same as writing PW-2*T there.
 * HW/HH/HD = hardware effective dimensions (#1453 F1); missing → 0.
 */
export function evaluatePartFormula(
  formula: string,
  dims: {
    W: number;
    H: number;
    D: number;
    PW?: number;
    PH?: number;
    PD?: number;
    T?: number;
    B?: number;
    i?: number;
    /** Total copies of the component instance (#1383); 0 where it doesn't apply. */
    N?: number;
    /** Hardware effective width/height/depth in mm (#1453 F1); undefined → 0. */
    HW?: number;
    HH?: number;
    HD?: number;
  },
  contextInfo?: { structureCode: string; partDescription: string; field: 'length' | 'width' | 'x' | 'y' | 'z' }
): number {
  const trimmed = formula.trim();
  if (!trimmed) {
    throw new ValidationError('La fórmula no puede estar vacía', {
      ...contextInfo,
      field: contextInfo?.field,
    });
  }

  // Validate allowed characters: digits, decimal point, W/H/D/P/T/B/L/I/i, operators, whitespace.
  // Decimal point is required for literals like "1.5" or "W * 1.5" (half-thickness, margins, etc.).
  const clean = trimmed.replace(/\s+/g, '');
  if (!/^[0-9.WHDTPBLINi+\-*/()]+$/.test(clean)) {
    throw new ValidationError(`La fórmula "${formula}" contiene caracteres no válidos. Solo se permiten números (con decimal), W, H, D, P, T, B, L, I, i, N y operadores (+, -, *, /, paréntesis).`, {
      ...contextInfo,
      field: contextInfo?.field,
    });
  }

  // Determine parent vs component variables
  const pw = dims.PW !== undefined ? dims.PW : dims.W;
  const ph = dims.PH !== undefined ? dims.PH : dims.H;
  const pd = dims.PD !== undefined ? dims.PD : dims.D;
  const t = dims.T !== undefined ? dims.T : 0;
  const b = dims.B !== undefined ? dims.B : 0;
  // Interior width (#1470): derived, never an input — mirrors the Go parser token.
  const iw = pw - 2 * t;

  try {
    const result = evaluateFormulaExpression(clean, {
      IW: iw,
      PW: pw,
      PH: ph,
      PD: pd,
      HW: dims.HW ?? 0,
      HH: dims.HH ?? 0,
      HD: dims.HD ?? 0,
      W: dims.W,
      H: dims.H,
      D: dims.D,
      L: dims.D,
      T: t,
      B: b,
      i: dims.i ?? 0,
      N: dims.N ?? 0,
    });
    // #1418 paridad con el evaluador Go: half AWAY FROM ZERO (−24.5 → −25).
    return roundMmLikeGo(result);
  } catch (err) {
    throw new ValidationError(`La fórmula "${formula}" no se pudo evaluar correctamente.`, {
      ...contextInfo,
      field: contextInfo?.field,
    });
  }
}
