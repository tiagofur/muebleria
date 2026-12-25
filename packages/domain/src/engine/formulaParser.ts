/**
 * Recursive-descent evaluator of the parametric formulas — the same grammar as
 * the Go `formulaParser` (backend-go/internal/domain/engine/resolve.go).
 *
 * #1852 (D7): the previous evaluator pasted the values into the text and ran
 * the result as JavaScript. A negative value broke the expression (`PH-H` with
 * H = −5 became `100--5`) and glued tokens became a different number (`2W` →
 * `2600`). Values never touch the text here, and anything Go rejects fails.
 */

/** Longest token first: `PW` must not be read as `P` + `W`, nor `HW` as `H` + `W`. */
const TOKENS = ['IW', 'PW', 'PH', 'PD', 'HW', 'HH', 'HD', 'W', 'H', 'D', 'L', 'T', 'B', 'i', 'N'] as const;

export type FormulaToken = (typeof TOKENS)[number];

/** Evaluates `source` (whitespace already removed). Throws on any malformed input. */
export function evaluateFormulaExpression(
  source: string,
  variables: Readonly<Record<FormulaToken, number>>,
): number {
  let at = 0;

  const factor = (): number => {
    const char = source[at];
    if (char === undefined) throw new Error('fórmula incompleta');
    if (char === '+') {
      at += 1;
      return factor();
    }
    if (char === '-') {
      at += 1;
      return -factor();
    }
    if (char === '(') {
      at += 1;
      const value = expression();
      if (source[at] !== ')') throw new Error('paréntesis sin cerrar');
      at += 1;
      return value;
    }
    const token = TOKENS.find((candidate) => source.startsWith(candidate, at));
    if (token) {
      at += token.length;
      return variables[token];
    }
    const start = at;
    while (/[0-9.]/.test(source[at] ?? '')) at += 1;
    const literal = Number(source.slice(start, at));
    if (start === at || !Number.isFinite(literal)) throw new Error('número o variable esperada');
    return literal;
  };

  const term = (): number => {
    let left = factor();
    while (source[at] === '*' || source[at] === '/') {
      const operator = source[at];
      at += 1;
      const right = factor();
      if (operator === '/' && right === 0) throw new Error('división por cero');
      left = operator === '*' ? left * right : left / right;
    }
    return left;
  };

  const expression = (): number => {
    let left = term();
    while (source[at] === '+' || source[at] === '-') {
      const operator = source[at];
      at += 1;
      const right = term();
      left = operator === '+' ? left + right : left - right;
    }
    return left;
  };

  const result = expression();
  if (at !== source.length) throw new Error('texto de más en la fórmula');
  if (!Number.isFinite(result)) throw new Error('no es un número válido');
  return result;
}
