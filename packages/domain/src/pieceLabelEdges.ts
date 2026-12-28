import type { PieceLabel } from './types';

/** "L1+W2" shorthand for the edge-banded sides of a label. */
export function pieceLabelEdgeSides(label: PieceLabel): string {
  const sides = [
    label.L1 ? 'L1' : null,
    label.L2 ? 'L2' : null,
    label.W1 ? 'W1' : null,
    label.W2 ? 'W2' : null,
  ].filter(Boolean);
  return sides.length > 0 ? sides.join('+') : '';
}
