// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { DesignInnerEdits, DesignWorkingCopyItem, FurnitureInstance } from '@granete/storage';
import { WorkingInnerEditsPanel } from './InnerEditsPanel';
import { describeInnerEdits, hasInnerEdits } from './innerEditsSummary';

const edits: DesignInnerEdits = {
  components: {
    'mod-shelf': [
      { component_instance_id: 'mod-shelf-copy-0', position_mm: [null, null, 420.5] },
      { component_instance_id: 'ci-1' },
    ],
    'mod-divider': [],
  },
  hardware: { h1: { catalog_hardware_id: 'hw-1', offset_mm: [40, -12.5] }, h2: { catalog_hardware_id: 'hw-gone' } },
};
const catalog = {
  components: [{ id: 'shelf', name: 'Entrepaño' }],
  hardware: [{ id: 'hw-1', name: 'Jaladera 160' }],
};

afterEach(cleanup);

describe('inner edits (#1863)', () => {
  it('names what was edited and never shows a raw identifier', () => {
    expect(describeInnerEdits(edits, catalog)).toEqual([
      'Entrepaño: 2 piezas · colocadas en Z 420.5 mm',
      'Pieza interna: sin piezas (se quitaron todas)',
      'Herraje cambiado por Jaladera 160 y reubicado a 40 mm × -12.5 mm',
      'Herraje cambiado por otro del catálogo',
    ]);
  });

  it('a furniture that follows its definition has no edits', () => {
    expect(hasInnerEdits(undefined)).toBe(false);
    expect(hasInnerEdits({ components: {}, hardware: {} })).toBe(false);
    expect(hasInnerEdits({ components: { 'mod-shelf': [] } })).toBe(true);
  });

  it('lists only the edited furniture by its name', () => {
    const items = [
      { id: 'i1', furniture_instance_id: 'f1' },
      { id: 'i2', furniture_instance_id: 'f2', inner_edits: edits },
    ] as unknown as DesignWorkingCopyItem[];
    const instances = [{ id: 'f2', display: { name: 'Alacena 900' } }] as unknown as FurnitureInstance[];
    const { rerender } = render(<WorkingInnerEditsPanel items={items} instances={instances} catalog={catalog} />);
    expect(screen.getByRole('heading', { name: 'Muebles editados por dentro (1)' })).toBeTruthy();
    expect(screen.getByText('Alacena 900')).toBeTruthy();
    rerender(<WorkingInnerEditsPanel items={items.slice(0, 1)} />);
    expect(screen.queryByTestId('working-inner-edits')).toBeNull();
  });
});
