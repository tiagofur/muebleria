/**
 * @vitest-environment jsdom
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Agregado, Component, Hardware } from '@granete/domain';
import { AgregadoDetailView } from './AgregadoDetailView';
import { Agregado3DModal } from './Agregado3DModal';
import type { Module3DCatalogInput } from '../../modules/module3dPreview';

const mockAgregado: Agregado = {
  id: 'agr-1',
  code: 'AGR-01',
  name: 'Cajón Estándar',
  externalDims: { width: 500, height: 200, depth: 450 },
  components: [
    { componentId: 'comp-1', quantity: 2 },
  ],
  hardwareLines: [
    { id: 'hl-1', quantity: 1, optionRole: 'CORREDERA' },
  ],
};

const mockCatalogComponents: Component[] = [
  {
    id: 'comp-1',
    code: 'LAT-CAJ',
    name: 'Lateral de Cajón',
    placement: 'lateral_izquierdo',
    geometry: {
      kind: 'rectangular_board',
      lengthMm: 450,
      widthMm: 200,
      thicknessMm: 18,
    },
    defaultEdges: [],
    optionRoles: ['CAJON'],
    active: true,
  },
];

const mockCatalogHardware: Hardware[] = [
  {
    id: 'hw-1',
    code: 'CORR-450',
    name: 'Corredera Telescópica 450mm',
    unit: 'piece',
    costPerUnit: 15,
    active: true,
  },
];

const mockCatalogInput: Module3DCatalogInput = {
  modules: [],
  structures: [],
  components: mockCatalogComponents,
  materials: [
    {
      id: 'mat-1',
      code: 'MDF18',
      name: 'MDF 18mm',
      widthMm: 1830,
      lengthMm: 2600,
      thicknessMm: 18,
      grainDefault: true,
      boardPrice: 100,
      wastePercent: 10,
      costPerM2: 20,
      active: true,
    },
  ],
  edges: [],
  hardware: mockCatalogHardware,
  optionGroups: [
    {
      id: 'og-cajon',
      code: 'CAJON',
      name: 'Cajón',
      kind: 'board',
      required: true,
      optionIds: ['mat-1'],
    },
  ],
};

describe('AgregadoDetailView', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders chrome, composition summary, and pieces/hardware lists', () => {
    render(
      <AgregadoDetailView
        agregado={mockAgregado}
        catalogComponents={mockCatalogComponents}
        catalogHardware={mockCatalogHardware}
        onBack={vi.fn()}
        onEdit={vi.fn()}
        canMutate={true}
      />,
    );

    expect(screen.getByTestId('agregado-detail-chrome')).toBeTruthy();
    expect(screen.getByText('Cajón Estándar')).toBeTruthy();
    expect(screen.getByTestId('agregado-summary').textContent).toBe(
      '500 × 200 × 450 mm · Sin apertura',
    );
    expect(screen.getByTestId('agregado-detail-components')).toBeTruthy();
    expect(screen.getByTestId('agregado-detail-hardware')).toBeTruthy();
  });

  // #1369 P2: la tarjeta «Receta» es un resumen de referencia — vive en la
  // columna secundaria junto a las dimensiones, no delante de la composición.
  it('renders the recipe summary card in the secondary column (#1369)', () => {
    const { container } = render(
      <AgregadoDetailView
        agregado={{
          ...mockAgregado,
          rigidMembers: [
            {
              memberId: 'runner-left',
              role: 'runner_left',
              source: { kind: 'variant', variant: { variantSetId: 'vs-depth' } },
              placement: {
                x: { ref: 'min', offsetMm: 0 },
                y: { ref: 'min', offsetMm: 0 },
                z: { ref: 'min', offsetMm: 0 },
              },
              bomRole: 'included_in_kit',
            },
          ],
          variantSets: [
            { id: 'vs-depth', dimension: 'depth', variants: [{ nominalDimensionMm: 450, hardwareId: 'hw-1' }] },
          ],
          commercialKitHardwareId: 'hw-1',
        }}
        catalogComponents={mockCatalogComponents}
        catalogHardware={mockCatalogHardware}
        onBack={vi.fn()}
        onEdit={vi.fn()}
        canMutate={true}
      />,
    );

    const card = screen.getByTestId('agregado-detail-recipe-card');
    expect(card.textContent).toContain('1 miembro · 1 set de variantes · Kit: CORR-450');
    expect(container.querySelector('.eng-detail__secondary')?.contains(card)).toBe(true);
    expect(container.querySelector('.eng-detail__primary')?.contains(card)).toBe(false);
  });

  // #529: la apertura autorizada se ve en el detalle sin entrar a Editar.
  it('shows the authored opening in the detail without editing (#529)', () => {
    const withRotate: Agregado = {
      ...mockAgregado,
      presentationMotion: {
        kind: 'rotate',
        pivot: 'right',
        axis: { x: 0, y: 0, z: -1 },
        openAngleDeg: 95,
      },
    };
    const { rerender } = render(
      <AgregadoDetailView
        agregado={withRotate}
        catalogComponents={mockCatalogComponents}
        catalogHardware={mockCatalogHardware}
        onBack={vi.fn()}
        onEdit={vi.fn()}
        canMutate={true}
      />,
    );

    expect(screen.getByTestId('agregado-detail-apertura').textContent).toContain('Batiente derecha · 95°');
    expect(screen.getByTestId('agregado-summary').textContent).toContain('Batiente derecha · 95°');

    const withDrawer: Agregado = {
      ...mockAgregado,
      presentationMotion: { kind: 'translate', axis: { x: 0, y: 1, z: 0 }, distanceMm: 400 },
    };
    rerender(
      <AgregadoDetailView
        agregado={withDrawer}
        catalogComponents={mockCatalogComponents}
        catalogHardware={mockCatalogHardware}
        onBack={vi.fn()}
        onEdit={vi.fn()}
        canMutate={true}
      />,
    );
    expect(screen.getByTestId('agregado-detail-apertura').textContent).toContain('Cajón extraíble · 400 mm');
  });

  it('counts and displays both bulk hardware and positioned 3D hardware', () => {
    const agregadoWithPlacements: Agregado = {
      ...mockAgregado,
      components: [
        {
          componentId: 'comp-1',
          quantity: 1,
          overrides: {
            hardwarePlacements: [
              {
                hardwareId: 'hw-1',
                anchorFace: 'front',
                relativePosition: { xMm: 30, yMm: 0, yFormula: 'PH-30-HW/2' },
              },
            ],
          },
        },
      ],
      hardwareLines: [
        { id: 'hl-1', quantity: 2, hardwareId: 'hw-1', optionRole: 'HERRAJE' },
      ],
    };

    render(
      <AgregadoDetailView
        agregado={agregadoWithPlacements}
        catalogComponents={mockCatalogComponents}
        catalogHardware={mockCatalogHardware}
        onBack={vi.fn()}
        onEdit={vi.fn()}
        canMutate={true}
      />,
    );

    // Chrome total should show 2 herrajes (1 bulk + 1 positioned)
    expect(screen.getByText('1 piezas · 2 herrajes')).toBeTruthy();

    // Section title (#1451: nombre unificado con el editor)
    expect(screen.getByText('Herrajes (2)')).toBeTruthy();

    // Bulk hardware item rendered
    expect(screen.getByTestId('agregado-detail-bulk-hw-0')).toBeTruthy();
    expect(screen.getByText('Presupuesto / Cantidad')).toBeTruthy();

    // Positioned hardware item rendered with details
    expect(screen.getByTestId('agregado-detail-placement-0-0')).toBeTruthy();
    expect(screen.getByText(/Posicionado 3D en LAT-CAJ/)).toBeTruthy();
    expect(screen.getByText(/Cara: front · X: 30 · Y: PH-30-HW\/2/)).toBeTruthy();
  });

  it('shows the recipe rigid members as hardware of the aggregate level (#1451, subsume #1443)', () => {
    const agregadoWithMembers: Agregado = {
      ...mockAgregado,
      rigidMembers: [
        {
          memberId: 'fixed_rail_left',
          role: 'fixed_rail',
          source: { kind: 'fixed', fixed: { hardwareId: 'hw-1' } },
          placement: { x: { ref: 'min', offsetMm: 10 }, y: { ref: 'min', offsetMm: 0 }, z: { ref: 'min', offsetMm: 0 } },
          bomRole: 'included_in_kit',
          actorMembership: 'body',
        },
        {
          memberId: 'moving_rail_left',
          role: 'moving_rail',
          source: { kind: 'fixed', fixed: { hardwareId: 'hw-2' } },
          placement: { x: { ref: 'max', offsetMm: -10 }, y: { ref: 'min', offsetMm: 0 }, z: { ref: 'min', offsetMm: 0 } },
          bomRole: 'included_in_kit',
          actorMembership: 'actor:drawer',
        },
      ],
      commercialKitHardwareId: 'hw-1',
      components: [],
      hardwareLines: [],
    };

    render(
      <AgregadoDetailView
        agregado={agregadoWithMembers}
        catalogComponents={mockCatalogComponents}
        catalogHardware={[
          ...mockCatalogHardware,
          {
            id: 'hw-2',
            code: 'CORR-500',
            name: 'Corredera Telescópica 500mm',
            unit: 'piece',
            costPerUnit: 18,
            active: true,
          },
        ]}
        onBack={vi.fn()}
        onEdit={vi.fn()}
        canMutate={true}
      />,
    );

    // Members count in the chrome even with zero pieces (solo-herraje).
    expect(screen.getByText('0 piezas · 2 herrajes')).toBeTruthy();

    // The «Del agregado» group lists each member in workshop vocabulary.
    expect(screen.getByTestId('agregado-detail-hw-group-cajon')).toBeTruthy();
    expect(screen.getByTestId('agregado-detail-hw-member-0').textContent).toContain('borde izq. +10');
    expect(screen.getByTestId('agregado-detail-hw-member-0').textContent).toContain('fijo al agregado');
    expect(screen.getByTestId('agregado-detail-hw-member-0').textContent).toContain('incluido en el juego');
    expect(screen.getByTestId('agregado-detail-hw-member-1').textContent).toContain('borde der. -10');
    expect(screen.getByTestId('agregado-detail-hw-member-1').textContent).toContain('se mueve con «drawer»');

    // The commercial kit is named once.
    expect(screen.getByText(/Kit: CORR-450 — la cotización cobra un juego por cada uno\./)).toBeTruthy();
  });

  it('renders Vista 3D button when onView3D is provided and triggers callback on click', () => {
    const handleView3D = vi.fn();
    render(
      <AgregadoDetailView
        agregado={mockAgregado}
        catalogComponents={mockCatalogComponents}
        catalogHardware={mockCatalogHardware}
        onBack={vi.fn()}
        onEdit={vi.fn()}
        onView3D={handleView3D}
        canMutate={true}
      />,
    );

    const btn = screen.getByTestId('agregado-detail-view-3d');
    expect(btn).toBeTruthy();
    fireEvent.click(btn);
    expect(handleView3D).toHaveBeenCalledWith(mockAgregado);
  });

  // S1 #1009: Eliminar vive detrás de «Más ▾» (patrón F155 de Muebles), no
  // como botón destructivo siempre visible en el chrome.
  it('keeps Eliminar behind the Más overflow menu, never as a direct button', async () => {
    const user = userEvent.setup();
    const handleDelete = vi.fn();
    render(
      <AgregadoDetailView
        agregado={mockAgregado}
        catalogComponents={mockCatalogComponents}
        catalogHardware={mockCatalogHardware}
        onBack={vi.fn()}
        onEdit={vi.fn()}
        onDelete={handleDelete}
        canMutate={true}
      />,
    );

    // No direct destructive button in the chrome.
    expect(screen.queryByTestId('agregado-detail-delete')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Eliminar$/i })).toBeNull();

    await user.click(screen.getByRole('button', { name: /^Más$/i }));
    const deleteItem = screen.getByRole('menuitem', { name: /Eliminar/i });
    await user.click(deleteItem);
    expect(handleDelete).toHaveBeenCalledWith('agr-1');
  });

  // S5 #1009: Duplicar vive en el mismo menú (parity con ModuleDetailView).
  it('offers Duplicar in the Más menu and forwards the id', async () => {
    const user = userEvent.setup();
    const handleDuplicate = vi.fn();
    render(
      <AgregadoDetailView
        agregado={mockAgregado}
        catalogComponents={mockCatalogComponents}
        catalogHardware={mockCatalogHardware}
        onBack={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onDuplicate={handleDuplicate}
        canMutate={true}
      />,
    );

    await user.click(screen.getByRole('button', { name: /^Más$/i }));
    await user.click(screen.getByRole('menuitem', { name: /Duplicar/i }));
    expect(handleDuplicate).toHaveBeenCalledWith('agr-1');
  });

  it('hides the Más overflow when canMutate is false', () => {
    render(
      <AgregadoDetailView
        agregado={mockAgregado}
        catalogComponents={mockCatalogComponents}
        catalogHardware={mockCatalogHardware}
        onBack={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        canMutate={false}
      />,
    );

    expect(screen.queryByRole('button', { name: /^Más$/i })).toBeNull();
  });
});

describe('Agregado3DModal', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders modal body and viewer when open', () => {
    render(
      <Agregado3DModal
        open={true}
        agregado={mockAgregado}
        catalog={mockCatalogInput}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByTestId('agregado-3d-modal')).toBeTruthy();
    expect(screen.getByTestId('agregado-3d-modal-body')).toBeTruthy();
    expect(screen.getByTestId('agregado-3d-finishes')).toBeTruthy();
  });

  it('does not render modal content when closed', () => {
    render(
      <Agregado3DModal
        open={false}
        agregado={mockAgregado}
        catalog={mockCatalogInput}
        onClose={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('agregado-3d-modal-body')).toBeNull();
  });
});
