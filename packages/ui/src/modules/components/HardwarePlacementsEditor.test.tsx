/**
 * @vitest-environment jsdom
 */
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Hardware, HardwarePlacement } from '@granete/domain';
import { HardwarePlacementsEditor } from './HardwarePlacementsEditor';

afterEach(() => {
  cleanup();
});

const mockHardware: readonly Hardware[] = [
  {
    id: 'hw-1',
    code: 'HW1',
    name: 'Jaladera',
    unit: 'piece',
    costPerUnit: 10,
    active: true,
    previewShape: 'bar-pull',
  },
  {
    id: 'hw-2',
    code: 'HW2',
    name: 'Bisagra',
    unit: 'piece',
    costPerUnit: 5,
    active: true,
    previewShape: 'hinge',
  },
];

function Harness({
  initial = [],
}: {
  readonly initial?: readonly HardwarePlacement[];
}) {
  const [placements, setPlacements] = useState<readonly HardwarePlacement[]>(
    initial,
  );
  return (
    <HardwarePlacementsEditor
      placements={placements}
      catalogHardware={mockHardware}
      onChange={(next) => setPlacements(next ?? [])}
    />
  );
}

describe('HardwarePlacementsEditor', () => {
  it('shows empty state when there are no placements', () => {
    render(<Harness />);
    expect(
      screen.getByTestId('instance-hardware-placements').textContent,
    ).toContain('Sin herrajes posicionados');
  });

  it('adds a placement with sensible defaults (front, 50/50) and no hidden hardware (#1460)', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByTestId('instance-hardware-placements-add'));

    expect(
      screen.getByTestId('instance-hardware-placement-0'),
    ).toBeTruthy();
    // Default cara = front, X/Y = 50.
    expect(
      (screen.getByTestId('instance-hardware-placement-0-face') as HTMLSelectElement)
        .value,
    ).toBe('front');
    expect(
      (screen.getByTestId('instance-hardware-placement-0-x') as HTMLInputElement)
        .value,
    ).toBe('50');
    expect(
      (screen.getByTestId('instance-hardware-placement-0-y') as HTMLInputElement)
        .value,
    ).toBe('50');
    // Sin default encubierto: la fila nace sin identidad y el error visible
    // obliga a elegir (patrón #1451).
    const identity = screen.getByTestId(
      'instance-hardware-placement-0-identity-error',
    );
    expect(identity.textContent).toContain('Sin identidad');
  });

  it('updates X (mm) on the first placement', async () => {
    const user = userEvent.setup();
    render(
      <Harness
        initial={[
          {
            hardwareId: 'hw-1',
            anchorFace: 'front',
            relativePosition: { xMm: 50, yMm: 50 },
          },
        ]}
      />,
    );

    const xInput = screen.getByTestId(
      'instance-hardware-placement-0-x',
    ) as HTMLInputElement;
    await user.clear(xInput);
    await user.type(xInput, '25');

    expect(xInput.value).toBe('25');
  });

  it('removes a placement and goes back to empty state', async () => {
    const user = userEvent.setup();
    render(
      <Harness
        initial={[
          {
            hardwareId: 'hw-1',
            anchorFace: 'front',
            relativePosition: { xMm: 50, yMm: 50 },
          },
        ]}
      />,
    );

    await user.click(
      screen.getByTestId('instance-hardware-placement-0-remove'),
    );

    expect(
      screen.getByTestId('instance-hardware-placements').textContent,
    ).toContain('Sin herrajes posicionados');
  });

  it('allows typing a formula into Y position field (e.g. L - 80)', async () => {
    const user = userEvent.setup();
    render(
      <Harness
        initial={[
          {
            hardwareId: 'hw-1',
            anchorFace: 'front',
            relativePosition: { xMm: 50, yMm: 50 },
          },
        ]}
      />,
    );

    const yInput = screen.getByTestId(
      'instance-hardware-placement-0-y',
    ) as HTMLInputElement;
    await user.clear(yInput);
    await user.type(yInput, 'L - 80');

    expect(yInput.value).toBe('L - 80');
  });

  it('supports long parametric formulas in both X and Y position fields without truncation', async () => {
    const user = userEvent.setup();
    render(
      <Harness
        initial={[
          {
            hardwareId: 'hw-1',
            anchorFace: 'front',
            relativePosition: { xMm: 50, yMm: 50 },
          },
        ]}
      />,
    );

    const xInput = screen.getByTestId(
      'instance-hardware-placement-0-x',
    ) as HTMLInputElement;
    const yInput = screen.getByTestId(
      'instance-hardware-placement-0-y',
    ) as HTMLInputElement;

    await user.clear(xInput);
    await user.type(xInput, 'PW / 2 - 30');

    await user.clear(yInput);
    await user.type(yInput, 'PH-30-HW/2');

    expect(xInput.value).toBe('PW / 2 - 30');
    expect(yInput.value).toBe('PH-30-HW/2');
    expect(xInput.parentElement?.classList.contains('catalog-form__field--narrow')).toBe(false);
    expect(yInput.parentElement?.classList.contains('catalog-form__field--narrow')).toBe(false);
  });
});

const mockOptionGroups = [
  {
    id: 'og-bisagra',
    code: 'BISAGRA',
    name: 'Bisagras',
    kind: 'hardware' as const,
    required: true,
    optionIds: ['hw-2', 'hw-1'],
  },
  {
    id: 'og-interior',
    code: 'INTERIOR',
    name: 'Interiores',
    kind: 'board' as const,
    required: true,
    optionIds: [],
  },
];

function GroupHarness({
  initial = [],
}: {
  readonly initial?: readonly HardwarePlacement[];
}) {
  const [placements, setPlacements] = useState<readonly HardwarePlacement[]>(
    initial,
  );
  return (
    <HardwarePlacementsEditor
      placements={placements}
      catalogHardware={mockHardware}
      optionGroups={mockOptionGroups}
      onChange={(next) => setPlacements(next ?? [])}
    />
  );
}

describe('HardwarePlacementsEditor — modo por grupo (#1046)', () => {
  it('hides the Modo selector when no option groups exist (backwards compatible)', () => {
    render(<Harness initial={[{ hardwareId: 'hw-2', anchorFace: 'front', relativePosition: { xMm: 1, yMm: 2 } }]} />);
    expect(screen.queryByTestId('instance-hardware-placement-0-mode')).toBeNull();
  });

  it('switches a specific placement to group mode: clears hardwareId, sets the role and lists members', async () => {
    const user = userEvent.setup();
    render(
      <GroupHarness
        initial={[{ hardwareId: 'hw-2', anchorFace: 'front', relativePosition: { xMm: 1, yMm: 2 } }]}
      />,
    );

    await user.selectOptions(screen.getByTestId('instance-hardware-placement-0-mode'), 'grupo');

    const groupSelect = screen.getByTestId(
      'instance-hardware-placement-0-group',
    ) as HTMLSelectElement;
    expect(groupSelect.value).toBe('BISAGRA');
    expect(screen.getByTestId('instance-hardware-placement-0-members').textContent).toContain(
      'HW2 — Bisagra',
    );
    expect(screen.getByTestId('instance-hardware-placement-0-members').textContent).toContain(
      'Se elige al cotizar',
    );
    // #1046: the member hint carries the unit cost — what the author sees is
    // what each member costs when the quote picks it.
    expect(screen.getByTestId('instance-hardware-placement-0-members').textContent).toContain(
      'HW2 — Bisagra ($5.00)',
    );
  });

  it('keeps a saved role that is no longer in the catalog visible without rewriting it', () => {
    render(
      <GroupHarness
        initial={[{ optionRole: 'CORREDERA_VIEJA', anchorFace: 'front', relativePosition: { xMm: 1, yMm: 2 } }]}
      />,
    );
    const groupSelect = screen.getByTestId(
      'instance-hardware-placement-0-group',
    ) as HTMLSelectElement;
    expect(groupSelect.value).toBe('CORREDERA_VIEJA');
    expect(groupSelect.textContent).toContain('CORREDERA_VIEJA (guardado)');
  });

  it('switches back to specific mode: clears the role and selects concrete hardware', async () => {
    const user = userEvent.setup();
    render(
      <GroupHarness
        initial={[{ optionRole: 'BISAGRA', anchorFace: 'front', relativePosition: { xMm: 1, yMm: 2 } }]}
      />,
    );

    await user.selectOptions(screen.getByTestId('instance-hardware-placement-0-mode'), 'especifico');

    const picker = screen.getByTestId('instance-hardware-placement-0-hw');
    expect(picker.textContent).toContain('HW1');
  });
});

describe('HardwarePlacementsEditor — fila sin identidad (#1147)', () => {
  it('flags a placement with neither hardwareId nor optionRole as invalid, visibly', () => {
    render(
      <GroupHarness
        initial={[{ anchorFace: 'front', relativePosition: { xMm: 1, yMm: 2 } }]}
      />,
    );

    const error = screen.getByTestId('instance-hardware-placement-0-identity-error');
    expect(error.textContent).toContain('Sin identidad');
    expect(error.textContent).toContain('no resuelve');
  });

  it('a valid row shows no identity error', () => {
    render(
      <GroupHarness
        initial={[
          { hardwareId: 'hw-1', anchorFace: 'front', relativePosition: { xMm: 1, yMm: 2 } },
        ]}
      />,
    );
    expect(
      screen.queryByTestId('instance-hardware-placement-0-identity-error'),
    ).toBeNull();
  });

  it('an identity-less row fixes itself by switching to group mode (auto-picks the first group)', async () => {
    const user = userEvent.setup();
    render(
      <GroupHarness
        initial={[{ anchorFace: 'front', relativePosition: { xMm: 1, yMm: 2 } }]}
      />,
    );
    expect(screen.getByTestId('instance-hardware-placement-0-identity-error')).toBeTruthy();

    // The fix path: switch to group mode — the editor auto-picks the first
    // group, so the row NEVER stays identity-less after a mode change.
    await user.selectOptions(screen.getByTestId('instance-hardware-placement-0-mode'), 'grupo');

    expect(screen.queryByTestId('instance-hardware-placement-0-identity-error')).toBeNull();
    const groupSelect = screen.getByTestId(
      'instance-hardware-placement-0-group',
    ) as HTMLSelectElement;
    expect(groupSelect.value).toBe('BISAGRA');
  });
});

describe('HardwarePlacementsEditor — anclaje panel↔herraje (#1453 F2)', () => {
  const machinedHardware: readonly Hardware[] = [
    {
      ...mockHardware[0]!,
      id: 'hw-mach',
      machining: {
        parts: [
          {
            id: 'grip',
            role: 'grip',
            operations: [
              { id: 'h1', kind: 'blind_hole', diameterMm: 5, depthMm: 10, xMm: 10, yMm: -20, face: 'anchor' },
            ],
          },
        ],
      },
    },
  ];

  function AnchoringHarness({ initial }: { readonly initial: readonly HardwarePlacement[] }) {
    const [placements, setPlacements] = useState<readonly HardwarePlacement[]>(initial);
    return (
      <HardwarePlacementsEditor
        placements={placements}
        catalogHardware={machinedHardware}
        onChange={(next) => setPlacements(next ?? [])}
      />
    );
  }

  it('el preset «Cajón centrado» fija X desde centro + 0 y ancla de montaje', async () => {
    const user = userEvent.setup();
    render(
      <AnchoringHarness
        initial={[
          { hardwareId: 'hw-mach', anchorFace: 'front', relativePosition: { xMm: 40, yMm: 50 } },
        ]}
      />,
    );

    await user.click(screen.getByTestId('instance-hardware-placement-0-preset-drawer'));

    const xref = screen.getByTestId('instance-hardware-placement-0-xref') as HTMLSelectElement;
    expect(xref.value).toBe('center');
    const x = screen.getByTestId('instance-hardware-placement-0-x') as HTMLInputElement;
    expect(x.value).toBe('0');
    const anchor = screen.getByTestId('instance-hardware-placement-0-anchor') as HTMLSelectElement;
    expect(anchor.value).toBe('mount');
  });

  it('el preset «Puerta borde» ancla X/Y a los bordes opuestos con offsets editables', async () => {
    const user = userEvent.setup();
    render(
      <AnchoringHarness
        initial={[
          { hardwareId: 'hw-mach', anchorFace: 'front', relativePosition: { xMm: 0, yMm: 0 } },
        ]}
      />,
    );

    await user.click(screen.getByTestId('instance-hardware-placement-0-preset-door'));

    const xref = screen.getByTestId('instance-hardware-placement-0-xref') as HTMLSelectElement;
    const yref = screen.getByTestId('instance-hardware-placement-0-yref') as HTMLSelectElement;
    const x = screen.getByTestId('instance-hardware-placement-0-x') as HTMLInputElement;
    expect(xref.value).toBe('max');
    expect(yref.value).toBe('max');
    expect(x.value).toBe('-40');
  });

  it('los agujeros del maquinado se ofrecen como anclas hole:<id>', async () => {
    const user = userEvent.setup();
    render(
      <AnchoringHarness
        initial={[
          { hardwareId: 'hw-mach', anchorFace: 'front', relativePosition: { xMm: 100, yMm: 100 } },
        ]}
      />,
    );

    const anchor = screen.getByTestId('instance-hardware-placement-0-anchor') as HTMLSelectElement;
    const holeOption = Array.from(anchor.options).find((o) => o.value === 'hole:h1');
    expect(holeOption).toBeDefined();

    await user.selectOptions(anchor, 'hole:h1');
    expect(anchor.value).toBe('hole:h1');
  });
});

// #1452: piezas con cantidad > 1 — «Aplica a» por herraje y «Duplicar
// espejada» como registro independiente (nunca un espejo implícito).
describe('HardwarePlacementsEditor — herraje por copia (#1452)', () => {
  function CopiesHarness({ copies, initial }: { readonly copies: number; readonly initial: readonly HardwarePlacement[] }) {
    const [placements, setPlacements] = useState<readonly HardwarePlacement[]>(initial);
    return (
      <>
        <HardwarePlacementsEditor
          placements={placements}
          catalogHardware={mockHardware}
          copies={copies}
          onChange={(next) => setPlacements(next ?? [])}
        />
        <pre data-testid="copies-state">{JSON.stringify(placements)}</pre>
      </>
    );
  }
  const state = () => JSON.parse(screen.getByTestId('copies-state').textContent ?? '[]') as HardwarePlacement[];
  const base: HardwarePlacement = { hardwareId: 'hw-1', anchorFace: 'front', relativePosition: { xMm: 40, yMm: 300 } };

  it('con una sola copia no se ofrece «Aplica a» ni el espejado (editor como siempre)', () => {
    render(<CopiesHarness copies={1} initial={[base]} />);
    expect(screen.queryByTestId('instance-hardware-placement-0-copy')).toBeNull();
    expect(screen.queryByTestId('instance-hardware-placement-0-mirror')).toBeNull();
  });

  it('el default honesto es «Todas las copias»; elegir una copia la guarda y volver la quita', async () => {
    const user = userEvent.setup();
    render(<CopiesHarness copies={2} initial={[base]} />);
    const select = screen.getByTestId('instance-hardware-placement-0-copy') as HTMLSelectElement;
    expect(select.value).toBe('all');
    expect(select.textContent).toContain('Todas las copias (2)');

    await user.selectOptions(select, '0');
    expect(state()[0]?.copyIndex).toBe(0);

    await user.selectOptions(select, 'all');
    expect('copyIndex' in (state()[0] ?? {})).toBe(false);
  });

  it('«Duplicar espejada» crea otro registro en la cara opuesta de la otra copia, independiente', async () => {
    const user = userEvent.setup();
    render(<CopiesHarness copies={2} initial={[{ ...base, copyIndex: 0 }]} />);

    await user.click(screen.getByTestId('instance-hardware-placement-0-mirror'));
    const [left, right] = state();
    expect(left).toMatchObject({ anchorFace: 'front', copyIndex: 0 });
    expect(right).toMatchObject({ anchorFace: 'back', copyIndex: 1, relativePosition: { xMm: 40, yMm: 300 } });

    // Editar el espejado no toca el original.
    await user.selectOptions(screen.getByTestId('instance-hardware-placement-1-face'), 'left');
    expect(state()[0]?.anchorFace).toBe('front');
    expect(state()[1]?.anchorFace).toBe('left');
  });

  it('una copia que ya no existe (bajó la cantidad) se muestra como error visible', () => {
    render(<CopiesHarness copies={2} initial={[{ ...base, copyIndex: 3 }]} />);
    expect(screen.getByTestId('instance-hardware-placement-0-copy-error').textContent).toContain('2 copia(s)');
  });
});
