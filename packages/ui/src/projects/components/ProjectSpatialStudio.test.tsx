/**
 * @vitest-environment jsdom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
} from '@testing-library/react';
import { useState } from 'react';
import { pruneKitchenLayout, type Module, type Project } from '@granete/domain';

vi.mock('../../preview3d', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../preview3d')>();
  return {
    ...actual,
    canUseWebGL: () => true,
    FurnitureScene3D: (props: {
      testId?: string;
      fillViewport?: boolean;
      className?: string;
      ambientFloor?: { readonly id?: string } | null;
      ambientWall?: { readonly id?: string } | null;
      showCeiling?: boolean;
      onPaintDrop?: (drop: import('../../preview3d').PaintDrop | null) => void;
      onPaintHover?: (
        surface: import('../../preview3d').PaintSurface | null,
      ) => void;
      paintHoverSurface?: import('../../preview3d').PaintSurface | null;
      onUnplacedDrop?: (drop: {
        readonly wallId: string | null;
        readonly offsetMm: number;
        readonly planXMm: number;
        readonly planYMm: number;
      }) => void;
      selectedModuleKeys?: readonly string[];
      modules?: readonly {
        readonly key: string;
        readonly assemblies?: readonly { readonly assemblyInstanceId: string }[];
      }[];
      selectedPartId?: string | null;
      selectedHardwareId?: string | null;
      showDragGuides?: boolean;
      onSelectModule?: (
        key: string | null,
        modifiers?: { shift?: boolean; ctrlOrMeta?: boolean },
      ) => void;
      onSelectPart?: (partId: string | null) => void;
      onSelectHardware?: (hardwareId: string | null) => void;
      selectedAssemblyMember?: import('../../preview3d').AssemblyMemberSelection | null;
      onSelectAssemblyMember?: (
        selection: import('../../preview3d').AssemblyMemberSelection,
      ) => void;
      cameraView?: { readonly type: string; readonly ts: number } | null;
      keyboardNavActive?: boolean;
      onModuleWallOffset?: (moduleKey: string, offsetMm: number) => void;
      onBoardPaintDrop?: (drop: {
        readonly moduleKey: string | null;
        readonly materialId: string;
      }) => void;
    }) => (
      <div
        data-testid={props.testId ?? 'furniture-scene-3d'}
        className={[
          'module-scene-3d',
          props.fillViewport ? 'module-scene-3d--fill' : '',
          props.className ?? '',
        ]
          .filter(Boolean)
          .join(' ')}
        data-ambient-floor={props.ambientFloor?.id ?? ''}
        data-ambient-wall={props.ambientWall?.id ?? ''}
        data-selected-keys={props.selectedModuleKeys?.join('|') ?? ''}
        data-assembly-ids={
          props.modules
            ?.flatMap((m) => (m.assemblies ?? []).map((a) => `${m.key}:${a.assemblyInstanceId}`))
            .join('|') ?? ''
        }
        data-camera-view={props.cameraView?.type ?? ''}
        data-keyboard-nav={props.keyboardNavActive === false ? 'false' : 'true'}
        data-fit-center-x={props.cameraView?.type === 'fit-selection' ? '1' : '0'}
        data-selected-part={props.selectedPartId ?? ''}
        data-selected-hardware={props.selectedHardwareId ?? ''}
        data-selected-assembly-member={
          props.selectedAssemblyMember
            ? `${props.selectedAssemblyMember.assemblyInstanceId}/${
                props.selectedAssemblyMember.kind === 'rigid'
                  ? props.selectedAssemblyMember.memberId
                  : props.selectedAssemblyMember.componentId
              }`
            : ''
        }
        data-show-guides={props.showDragGuides ? 'true' : 'false'}
        data-show-ceiling={props.showCeiling ? 'true' : 'false'}
        data-paint-hover={
          props.paintHoverSurface
            ? `${props.paintHoverSurface.kind}${
                props.paintHoverSurface.kind === 'wall'
                  ? `:${props.paintHoverSurface.wallId}`
                  : ''
              }`
            : ''
        }
      >
        {props.onModuleWallOffset ? (
          <button
            type="button"
            data-testid="mock-wall-offset"
            onClick={() => props.onModuleWallOffset!('it-a#0', 50)}
          >
            mock wall offset
          </button>
        ) : null}
        {props.onPaintDrop ? (
          <button
            type="button"
            data-testid="mock-paint-drop-floor"
            onClick={() =>
              props.onPaintDrop!({
                materialId: 'am-floor-1',
                surface: { kind: 'floor' },
              })
            }
          >
            mock drop floor
          </button>
        ) : null}
        {props.onPaintDrop ? (
          <button
            type="button"
            data-testid="mock-paint-drop-wall"
            onClick={() =>
              props.onPaintDrop!({
                materialId: 'am-wall-1',
                surface: { kind: 'wall', wallId: 'w1' },
              })
            }
          >
            mock drop wall
          </button>
        ) : null}
        {props.onPaintDrop ? (
          <button
            type="button"
            data-testid="mock-paint-drop-floor-to-wall"
            onClick={() =>
              props.onPaintDrop!({
                materialId: 'am-floor-1',
                surface: { kind: 'wall', wallId: 'w1' },
              })
            }
          >
            mock drop floor-to-wall mismatch
          </button>
        ) : null}
        {props.onUnplacedDrop ? (
          <button
            type="button"
            data-testid="mock-unplaced-drop-wall"
            onClick={() =>
              props.onUnplacedDrop!({
                wallId: 'w1',
                offsetMm: 100,
                planXMm: 0,
                planYMm: 0,
              })
            }
          >
            mock unplaced drop wall
          </button>
        ) : null}
        {props.onSelectModule ? (
          <>
            <button
              type="button"
              data-testid="mock-select-a"
              onClick={() => props.onSelectModule!('it-a#0')}
            >
              mock select A
            </button>
            <button
              type="button"
              data-testid="mock-select-a-ctrl"
              onClick={() =>
                props.onSelectModule!('it-a#0', { ctrlOrMeta: true })
              }
            >
              mock select A ctrl
            </button>
            <button
              type="button"
              data-testid="mock-select-b-ctrl"
              onClick={() =>
                props.onSelectModule!('it-b#0', { ctrlOrMeta: true })
              }
            >
              mock select B ctrl
            </button>
            <button
              type="button"
              data-testid="mock-select-empty"
              onClick={() => props.onSelectModule!(null)}
            >
              mock select empty
            </button>
            <button
              type="button"
              data-testid="mock-select-empty-shift"
              onClick={() => props.onSelectModule!(null, { shift: true })}
            >
              mock select empty shift
            </button>
          </>
        ) : null}
        {props.onSelectPart ? (
          <button
            type="button"
            data-testid="mock-select-part"
            onClick={() => props.onSelectPart!('part-x')}
          >
            mock select part
          </button>
        ) : null}
        {props.onSelectHardware ? (
          <button
            type="button"
            data-testid="mock-select-hardware"
            onClick={() => props.onSelectHardware!('comp-1:h-1:0')}
          >
            mock select hardware
          </button>
        ) : null}
        {props.onSelectAssemblyMember ? (
          <>
            <button
              type="button"
              data-testid="mock-select-assembly-member"
              onClick={() =>
                props.onSelectAssemblyMember!({
                  kind: 'rigid',
                  assemblyInstanceId: 'inst-drawer-1',
                  memberId: 'runner-left',
                })
              }
            >
              mock select assembly member
            </button>
            <button
              type="button"
              data-testid="mock-select-assembly-member-b"
              onClick={() =>
                props.onSelectAssemblyMember!({
                  kind: 'rigid',
                  assemblyInstanceId: 'inst-drawer-2',
                  memberId: 'runner-left',
                })
              }
            >
              mock select assembly member (other drawer)
            </button>
          </>
        ) : null}
        {props.onBoardPaintDrop ? (
          <button
            type="button"
            data-testid="mock-board-drop-hit"
            onClick={() =>
              props.onBoardPaintDrop!({
                moduleKey: 'it-a#0',
                materialId: 'mat-1',
              })
            }
          >
            mock board drop hit
          </button>
        ) : null}
        {props.onBoardPaintDrop ? (
          <button
            type="button"
            data-testid="mock-board-drop-miss"
            onClick={() =>
              props.onBoardPaintDrop!({ moduleKey: null, materialId: 'mat-1' })
            }
          >
            mock board drop miss
          </button>
        ) : null}
        {props.onUnplacedDrop ? (
          <button
            type="button"
            data-testid="mock-unplaced-drop-floor"
            onClick={() =>
              props.onUnplacedDrop!({
                wallId: null,
                offsetMm: 0,
                planXMm: 800,
                planYMm: 600,
              })
            }
          >
            mock unplaced drop floor
          </button>
        ) : null}
      </div>
    ),
  };
});

import {
  ProjectSpatialStudio,
  resolveHardwareDetailTarget,
} from './ProjectSpatialStudio';
import type { ResolvedHardwarePlacement } from '@granete/domain';

function hwPlacement(
  componentInstanceId: string,
  hardwareId: string,
): ResolvedHardwarePlacement {
  return {
    componentInstanceId,
    hardwareId,
    localPosition: [50, 18, 50],
    localNormal: [0, 1, 0],
    standoffMm: 25,
    scale: 1,
    rotationDeg: { x: 0, y: 0, z: 0 },
  };
}

describe('resolveHardwareDetailTarget — scene-format selection id (#813)', () => {
  // Mixed board: two hinges of one model + one handle between them.
  const boardPlacements = [
    hwPlacement('c-puerta-copy-0', 'h-hinge'),
    hwPlacement('c-puerta-copy-0', 'h-handle'),
    hwPlacement('c-puerta-copy-0', 'h-hinge'),
    hwPlacement('c-otra-copy-0', 'h-hinge'),
  ];

  it('resolves repeated hardware on one board by board-list index', () => {
    expect(resolveHardwareDetailTarget(boardPlacements, 'c-puerta-copy-0:h-hinge:0')).toBe(
      boardPlacements[0],
    );
    expect(resolveHardwareDetailTarget(boardPlacements, 'c-puerta-copy-0:h-hinge:2')).toBe(
      boardPlacements[2],
    );
  });

  it('rejects an id whose hardware differs at the indexed position', () => {
    // Index 1 on that board is the handle, not the hinge.
    expect(resolveHardwareDetailTarget(boardPlacements, 'c-puerta-copy-0:h-hinge:1')).toBeNull();
  });

  it('resolves a single placement of a hardware model', () => {
    expect(resolveHardwareDetailTarget(boardPlacements, 'c-puerta-copy-0:h-handle:1')).toBe(
      boardPlacements[1],
    );
    expect(resolveHardwareDetailTarget(boardPlacements, 'c-otra-copy-0:h-hinge:0')).toBe(
      boardPlacements[3],
    );
  });

  it('fails closed on malformed or out-of-range ids', () => {
    expect(resolveHardwareDetailTarget(boardPlacements, 'c-puerta-copy-0:h-hinge')).toBeNull();
    expect(resolveHardwareDetailTarget(boardPlacements, 'c-puerta-copy-0:h-hinge:x')).toBeNull();
    expect(resolveHardwareDetailTarget(boardPlacements, 'c-puerta-copy-0:h-hinge:9')).toBeNull();
    expect(resolveHardwareDetailTarget(boardPlacements, 'garbage')).toBeNull();
  });
});

beforeEach(() => {
  globalThis.localStorage?.clear();
});

afterEach(() => {
  cleanup();
  globalThis.localStorage?.clear();
});

const modA: Module = {
  id: 'm-a',
  code: 'MOD-A',
  name: 'Bajo 600',
  structureId: 'st1',
  components: [],
  hardwareLines: [{ id: 'h-frente', quantity: 1, optionRole: 'FRENTE' }],
  externalDims: { width: 600, height: 720, depth: 560 },
  furnitureType: 'inferior',
  presets: [
    { id: 'p600', name: '600', width: 600, height: 720, depth: 560 },
    { id: 'p800', name: '800', width: 800, height: 720, depth: 560 },
  ],
};

const project: Project = {
  id: 'prj-1',
  name: 'Cocina demo',
  customerId: 'c1',
  currency: 'UYU',
  marginFactor: 1.5,
  laborFixedCost: 0,
  status: 'draft',
  items: [
    {
      id: 'it-a',
      moduleId: 'm-a',
      quantity: 1,
      optionChoices: {},
      measurePresetId: 'p600',
    },
  ],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const matBoard = {
  id: 'mat-1',
  code: 'TAB-ARA-BLA',
  name: 'Arauco Blanco',
  manufacturer: 'Arauco',
  widthMm: 1830,
  lengthMm: 2440,
  thicknessMm: 15,
  grainDefault: false,
  boardPrice: 714,
  wastePercent: 0,
  costPerM2: 160,
  active: true,
};

const catalog = {
  modules: [modA],
  structures: [],
  components: [],
  materials: [matBoard],
  edges: [],
  hardware: [],
  optionGroups: [
    {
      id: 'g-frente',
      code: 'FRENTE',
      name: 'Frentes',
      kind: 'board' as const,
      required: true,
      optionIds: ['mat-1'],
    },
  ],
};

describe('ProjectSpatialStudio', () => {
  it('applies bootstrap filter unplaced when opening after add-item', () => {
    const projectWithWalls: Project = {
      ...project,
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [],
      },
    };
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
        bootstrap={{ listFilter: 'unplaced' }}
        quoteSalePrice={1500}
      />,
    );
    expect(screen.getByTestId('spatial-studio-filter-unplaced').className).toMatch(
      /filter--on/,
    );
    expect(screen.getByTestId('spatial-studio-quote-total').textContent).toMatch(
      /Total/,
    );
  });

  it('F141v2: bootstrap unplaced switchea de Biblioteca a De la obra cuando la biblioteca existe', () => {
    const projectWithWalls: Project = {
      ...project,
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [],
      },
    };
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
        onInsertFromCatalog={vi.fn(() => 'new-item-1')}
        bootstrap={{ listFilter: 'unplaced' }}
      />,
    );
    // El cue post-agregar aterriza en la sub-pestaña de ítems, no en Biblioteca.
    expect(screen.getByTestId('spatial-studio-filter-unplaced').className).toMatch(
      /filter--on/,
    );
    expect(screen.queryByTestId('module-library')).toBeNull();
  });

  it('re-applies bootstrap filter when bootstrap prop changes while open', () => {
    const projectWithWalls: Project = {
      ...project,
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [
          {
            itemId: 'it-a',
            instanceIndex: 0,
            wallId: 'w1',
            offsetMm: 0,
            elevation: 'floor',
          },
        ],
      },
    };
    const { rerender } = render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
        bootstrap={{ listFilter: 'all' }}
      />,
    );
    expect(screen.getByTestId('spatial-studio-filter-all').className).toMatch(
      /filter--on/,
    );

    rerender(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
        bootstrap={{ listFilter: 'unplaced', selectKey: null }}
      />,
    );
    expect(
      screen.getByTestId('spatial-studio-filter-unplaced').className,
    ).toMatch(/filter--on/);
  });

  it('seeds default L walls when open with empty kitchen layout', () => {
    const onChangeLayout = vi.fn();
    render(
      <ProjectSpatialStudio
        open
        project={project}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={onChangeLayout}
      />,
    );
    expect(onChangeLayout).toHaveBeenCalled();
    const seeded = onChangeLayout.mock.calls[0]![0] as {
      walls: { name?: string }[];
    };
    expect(seeded.walls).toHaveLength(2);
    expect(seeded.walls.map((w) => w.name)).toEqual(['Muro A', 'Muro B']);
    expect(screen.getByTestId('spatial-studio-default-walls-msg').textContent).toMatch(
      /Ambiente en L por defecto/,
    );
  });

  it('F141v2: sub-tabs Biblioteca/De la obra reemplazan el botón Agregar', () => {
    const projectWithWalls: Project = {
      ...project,
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [],
      },
    };
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
        onInsertFromCatalog={vi.fn(() => 'new-item-1')}
      />,
    );
    // El botón Agregar (modal) ya no existe: la biblioteca lo reemplaza.
    expect(screen.queryByTestId('spatial-studio-add-item')).toBeNull();
    // Default: Biblioteca activa; los ítems viven en su propia sub-pestaña.
    expect(screen.getByTestId('module-library')).toBeTruthy();
    expect(screen.queryByTestId('spatial-studio-filter-all')).toBeNull();

    fireEvent.click(screen.getByTestId('spatial-studio-modules-tab-items'));
    expect(screen.getByTestId('spatial-studio-filter-all')).toBeTruthy();
    expect(screen.queryByTestId('module-library')).toBeNull();
  });

  it('does not render when closed', () => {
    render(
      <ProjectSpatialStudio
        open={false}
        project={project}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('project-spatial-studio')).toBeNull();
  });

  it('renders viewer-only banner when canEdit is false and authoring surface is sketchup (#1375)', () => {
    const sketchupProject: Project = {
      ...project,
      authoringSurface: 'sketchup',
    };
    render(
      <ProjectSpatialStudio
        open
        project={sketchupProject}
        modules={[modA]}
        catalog={catalog}
        canEdit={false}
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
      />,
    );
    const frozen = screen.getByTestId('spatial-studio-frozen');
    expect(frozen.textContent).toContain('Modo visor (autoría en SketchUp)');
  });

  it('editing at the retail prices of a store: the line shows the served price or none (#455)', () => {
    const placed: Project = {
      ...project,
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [
          { itemId: 'it-a', instanceIndex: 0, wallId: 'w1', offsetMm: 0, elevation: 'floor' },
        ],
      },
    };
    const studio = (retailLinePrices: Readonly<Record<string, number>>) => (
      <ProjectSpatialStudio open project={placed} modules={[modA]} catalog={catalog} canEdit retailLinePrices={retailLinePrices} onClose={vi.fn()} onChangeLayout={vi.fn()} />
    );
    const { rerender } = render(studio({ 'it-a': 4321 }));
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    expect(screen.getByTestId('spatial-studio-line-price').textContent).toContain('4,321.00');

    rerender(studio({}));
    expect(screen.queryByTestId('spatial-studio-line-price')).toBeNull();
  });

  it('read-only: the line shows the quoted price or none, never a local estimate (#1884)', () => {
    const placed: Project = {
      ...project,
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [
          { itemId: 'it-a', instanceIndex: 0, wallId: 'w1', offsetMm: 0, elevation: 'floor' },
        ],
      },
    };
    const studio = (quotedLinePrices: Readonly<Record<string, number | null>>) => (
      <ProjectSpatialStudio
        open
        project={placed}
        modules={[modA]}
        catalog={catalog}
        canEdit={false}
        quotedLinePrices={quotedLinePrices}
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
      />
    );
    const { rerender } = render(studio({ 'it-a': 4321 }));
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    const line = screen.getByTestId('spatial-studio-line-price').textContent;
    expect(line).toContain('4,321.00');
    expect(line).toContain('cotizado');

    rerender(studio({}));
    expect(screen.getByTestId('spatial-studio-dims')).toBeTruthy();
    expect(screen.queryByTestId('spatial-studio-line-price')).toBeNull();
  });

  it('soft-locks plan when another user holds the session', () => {
    const onAcquire = vi.fn(() => false);
    const onChangeLayout = vi.fn();
    const held: Project = {
      ...project,
      planEditSession: {
        userId: 'u-other',
        userName: 'María',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [],
      },
    };
    render(
      <ProjectSpatialStudio
        open
        project={held}
        modules={[modA]}
        catalog={catalog}
        canEdit
        planActor={{ userId: 'u-me', userName: 'Yo' }}
        onAcquirePlanEdit={onAcquire}
        onClose={vi.fn()}
        onChangeLayout={onChangeLayout}
      />,
    );
    expect(onAcquire).toHaveBeenCalled();
    const banner = screen.getByTestId('spatial-studio-plan-locked');
    expect(banner.textContent).toMatch(/María|editando/i);
    expect(screen.queryByTestId('spatial-studio-add-space')).toBeNull();
    fireEvent.doubleClick(screen.getByTestId('spatial-studio-unplaced-it-a-0'));
    expect(onChangeLayout).not.toHaveBeenCalled();
  });

  it('acquires soft lock when free and shows no lock banner', () => {
    const onAcquire = vi.fn(() => true);
    render(
      <ProjectSpatialStudio
        open
        project={{
          ...project,
          kitchenLayout: {
            walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
            placements: [],
          },
        }}
        modules={[modA]}
        catalog={catalog}
        canEdit
        planActor={{ userId: 'u-me', userName: 'Yo' }}
        onAcquirePlanEdit={onAcquire}
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
      />,
    );
    expect(onAcquire).toHaveBeenCalled();
    expect(screen.queryByTestId('spatial-studio-plan-locked')).toBeNull();
    expect(screen.getByTestId('spatial-studio-add-space')).toBeTruthy();
  });

  it('does not re-acquire soft lock when parent re-renders with new callbacks', () => {
    const onAcquire = vi.fn(() => true);
    const onRelease = vi.fn();
    const projectWithWalls: Project = {
      ...project,
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [],
      },
    };
    const { rerender } = render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        planActor={{ userId: 'u-me', userName: 'Yo' }}
        onAcquirePlanEdit={onAcquire}
        onReleasePlanEdit={onRelease}
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
      />,
    );
    expect(onAcquire).toHaveBeenCalledTimes(1);

    // Simulate parent re-render with brand-new callback identities (inline arrows).
    rerender(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        planActor={{ userId: 'u-me', userName: 'Yo' }}
        onAcquirePlanEdit={() => onAcquire()}
        onReleasePlanEdit={() => onRelease()}
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
      />,
    );
    expect(onAcquire).toHaveBeenCalledTimes(1);
    expect(onRelease).not.toHaveBeenCalled();
  });

  it('filters list and places on double-click', () => {
    const onChangeLayout = vi.fn();
    const projectWithWalls: Project = {
      ...project,
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [],
      },
    };
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={onChangeLayout}
      />,
    );
    fireEvent.click(screen.getByTestId('spatial-studio-filter-unplaced'));
    expect(screen.getByTestId('spatial-studio-unplaced-it-a-0')).toBeTruthy();
    fireEvent.doubleClick(screen.getByTestId('spatial-studio-unplaced-it-a-0'));
    expect(onChangeLayout).toHaveBeenCalled();
    const next = onChangeLayout.mock.calls.at(-1)![0];
    expect(next.placements).toHaveLength(1);
    expect(next.placements[0]!.itemId).toBe('it-a');
  });

  it('imports DXF walls into the active space', async () => {
    const onChangeLayout = vi.fn();
    const projectWithWalls: Project = {
      ...project,
      kitchenLayout: {
        walls: [],
        placements: [],
      },
    };
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={onChangeLayout}
      />,
    );
    const input = screen.getByTestId(
      'spatial-studio-import-input',
    ) as HTMLInputElement;
    const dxf = `0
SECTION
2
ENTITIES
0
LINE
10
0
20
0
11
3000
21
0
0
ENDSEC
0
EOF
`;
    const file = new File([dxf], 'plano.dxf', { type: 'application/dxf' });
    fireEvent.change(input, { target: { files: [file] } });
    await vi.waitFor(() => {
      expect(onChangeLayout).toHaveBeenCalled();
      expect(screen.getByTestId('spatial-studio-import-msg').textContent).toMatch(
        /DXF/i,
      );
    });
    const next = onChangeLayout.mock.calls.at(-1)![0] as {
      walls: Array<{ lengthMm: number }>;
    };
    expect(next.walls.length).toBeGreaterThanOrEqual(1);
    expect(next.walls[0]!.lengthMm).toBe(3000);
  });

  it('shows PDF guidance without mutating layout', async () => {
    const onChangeLayout = vi.fn();
    // Pre-seeded walls so open-effect default L seed does not fire.
    render(
      <ProjectSpatialStudio
        open
        project={{
          ...project,
          kitchenLayout: {
            walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
            placements: [],
          },
        }}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={onChangeLayout}
      />,
    );
    const input = screen.getByTestId(
      'spatial-studio-import-input',
    ) as HTMLInputElement;
    const file = new File(['%PDF-1.4'], 'plano.pdf', {
      type: 'application/pdf',
    });
    fireEvent.change(input, { target: { files: [file] } });
    await vi.waitFor(() => {
      expect(screen.getByTestId('spatial-studio-import-msg').textContent).toMatch(
        /PDF/i,
      );
    });
    // PDF is guidance only — never commits walls/underlay.
    expect(onChangeLayout).not.toHaveBeenCalled();
  });

  it('adds a second environment (multi-ambiente)', () => {
    const onChangeLayout = vi.fn();
    const projectWithWalls: Project = {
      ...project,
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [
          {
            itemId: 'it-a',
            instanceIndex: 0,
            wallId: 'w1',
            offsetMm: 0,
            elevation: 'floor',
          },
        ],
      },
    };
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={onChangeLayout}
      />,
    );
    expect(screen.getByTestId('spatial-studio-space-tablist')).toBeTruthy();
    fireEvent.click(screen.getByTestId('spatial-studio-add-space'));
    expect(onChangeLayout).toHaveBeenCalled();
    const next = onChangeLayout.mock.calls.at(-1)![0] as {
      spaces?: Array<{ name: string; walls: unknown[]; placements: unknown[] }>;
      activeSpaceId?: string;
      walls: unknown[];
    };
    expect(next.spaces?.length).toBeGreaterThanOrEqual(2);
    expect(next.walls).toHaveLength(0); // new empty space is active
  });

  it('places unplaced unit as free island', () => {
    const onChangeLayout = vi.fn();
    const projectWithWalls: Project = {
      ...project,
      kitchenLayout: {
        walls: [
          { id: 'w1', lengthMm: 3000, angleDeg: 0, originXMm: 0, originYMm: 0 },
        ],
        placements: [],
      },
    };
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={onChangeLayout}
      />,
    );
    fireEvent.click(screen.getByTestId('spatial-studio-filter-unplaced'));
    fireEvent.click(screen.getByTestId('spatial-studio-place-island-it-a-0'));
    expect(onChangeLayout).toHaveBeenCalled();
    const next = onChangeLayout.mock.calls.at(-1)![0] as {
      placements: Array<{
        mode?: string;
        freeXMm?: number;
        freeYMm?: number;
        itemId: string;
      }>;
    };
    expect(next.placements).toHaveLength(1);
    expect(next.placements[0]!.itemId).toBe('it-a');
    expect(next.placements[0]!.mode).toBe('free');
    expect(typeof next.placements[0]!.freeXMm).toBe('number');
    expect(typeof next.placements[0]!.freeYMm).toBe('number');
  });

  it('exposes color and surface fill modes for 3D materials', () => {
    const projectWithWalls: Project = {
      ...project,
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [],
      },
    };
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
      />,
    );
    const colorSel = screen.getByTestId(
      'spatial-studio-color-mode',
    ) as HTMLSelectElement;
    expect(colorSel.value).toBe('material');
    const surfaceSel = screen.getByTestId(
      'spatial-studio-surface-mode',
    ) as HTMLSelectElement;
    expect(surfaceSel.value).toBeTruthy();
    fireEvent.change(surfaceSel, { target: { value: 'grain' } });
    expect(
      (screen.getByTestId('spatial-studio-surface-mode') as HTMLSelectElement)
        .value,
    ).toBe('grain');
    fireEvent.change(colorSel, { target: { value: 'role' } });
    // Surface fill only applies to material paint mode.
    expect(screen.queryByTestId('spatial-studio-surface-mode')).toBeNull();
  });

  it('exposes lighting mode selector for 3D scene', () => {
    render(
      <ProjectSpatialStudio
        open
        project={{
          ...project,
          kitchenLayout: {
            walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
            placements: [],
          },
        }}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
      />,
    );
    const sel = screen.getByTestId(
      'spatial-studio-lighting',
    ) as HTMLSelectElement;
    expect(sel.value).toBe('present');
    fireEvent.change(sel, { target: { value: 'workshop' } });
    expect(sel.value).toBe('workshop');
  });

  it('shows free-mode inspector for island placement', () => {
    const projectIsland: Project = {
      ...project,
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [
          {
            itemId: 'it-a',
            instanceIndex: 0,
            wallId: '',
            offsetMm: 0,
            elevation: 'floor',
            mode: 'free',
            freeXMm: 1000,
            freeYMm: 800,
            freeYawDeg: 90,
          },
        ],
      },
    };
    render(
      <ProjectSpatialStudio
        open
        project={projectIsland}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.click(screen.getByTestId('spatial-studio-inspector-tab-position'));
    expect(screen.getByTestId('spatial-studio-free-mode')).toBeTruthy();
    expect(screen.getByTestId('spatial-studio-free-x')).toBeTruthy();
    expect(
      (screen.getByTestId('spatial-studio-free-yaw') as HTMLSelectElement).value,
    ).toBe('90');
  });

  it('repacks wall and supports undo of plan edits', () => {
    const onChangeLayout = vi.fn();
    const projectWithTwo: Project = {
      ...project,
      items: [
        {
          id: 'it-a',
          moduleId: 'm-a',
          quantity: 1,
          optionChoices: {},
          measurePresetId: 'p600',
        },
        {
          id: 'it-b',
          moduleId: 'm-a',
          quantity: 1,
          optionChoices: {},
          measurePresetId: 'p600',
        },
      ],
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [
          {
            itemId: 'it-a',
            instanceIndex: 0,
            wallId: 'w1',
            offsetMm: 100,
            elevation: 'floor',
          },
          {
            itemId: 'it-b',
            instanceIndex: 0,
            wallId: 'w1',
            offsetMm: 900,
            elevation: 'floor',
          },
        ],
      },
    };
    const { rerender } = render(
      <ProjectSpatialStudio
        open
        project={projectWithTwo}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={onChangeLayout}
      />,
    );
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.click(screen.getByTestId('spatial-studio-inspector-tab-position'));
    fireEvent.click(screen.getByTestId('spatial-studio-repack-wall'));
    expect(onChangeLayout).toHaveBeenCalled();
    const packed = onChangeLayout.mock.calls.at(-1)![0];
    expect(packed.placements.find((p: { itemId: string }) => p.itemId === 'it-a')!.offsetMm).toBe(0);
    expect(packed.placements.find((p: { itemId: string }) => p.itemId === 'it-b')!.offsetMm).toBe(620);

    // Undo needs the studio to have recorded previous layout; re-render with packed state
    // and click undo after another edit that has history.
    rerender(
      <ProjectSpatialStudio
        open
        project={{ ...projectWithTwo, kitchenLayout: packed }}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={onChangeLayout}
      />,
    );
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-b-0'));
    fireEvent.click(screen.getByTestId('spatial-studio-inspector-tab-position'));
    fireEvent.click(screen.getByTestId('spatial-studio-nudge-right'));
    const undoBtn = screen.getByTestId(
      'spatial-studio-undo',
    ) as HTMLButtonElement;
    expect(undoBtn.disabled).toBe(false);
    fireEvent.click(undoBtn);
    const afterUndo = onChangeLayout.mock.calls.at(-1)![0];
    expect(
      afterUndo.placements.find((p: { itemId: string }) => p.itemId === 'it-a')!
        .offsetMm,
    ).toBe(0);
    expect(
      afterUndo.placements.find((p: { itemId: string }) => p.itemId === 'it-b')!
        .offsetMm,
    ).toBe(620);
  });

  it('updates wall offset from input field when current offset is 0 without snapping back to 0', () => {
    const onChangeLayout = vi.fn();
    const projectWithZeroOffset: Project = {
      ...project,
      items: [
        {
          id: 'it-a',
          moduleId: 'm1',
          quantity: 1,
          optionChoices: {},
          measurePresetId: 'p600',
        },
      ],
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [
          {
            itemId: 'it-a',
            instanceIndex: 0,
            wallId: 'w1',
            offsetMm: 0,
            elevation: 'floor',
          },
        ],
      },
    };
    render(
      <ProjectSpatialStudio
        open
        project={projectWithZeroOffset}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={onChangeLayout}
      />,
    );
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.click(screen.getByTestId('spatial-studio-inspector-tab-position'));
    const offsetInput = screen.getByTestId('spatial-studio-offset');
    // F144: el offset mm commitea en blur/Enter (una intención por edición).
    fireEvent.change(offsetInput, { target: { value: '10' } });
    expect(onChangeLayout).not.toHaveBeenCalled();
    fireEvent.blur(offsetInput);
    expect(onChangeLayout).toHaveBeenCalled();
    const updated = onChangeLayout.mock.calls.at(-1)![0];
    expect(updated.placements[0].offsetMm).toBe(10);
  });

  it('collapses list to rail with unplaced badge', () => {
    const projectWithWalls: Project = {
      ...project,
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [],
      },
    };
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('spatial-studio-collapse-list'));
    expect(screen.getByTestId('spatial-studio-list-rail')).toBeTruthy();
    expect(screen.getByTestId('spatial-studio-rail-unplaced').textContent).toBe(
      '1',
    );
  });

  it('shows scene toolbar and can toggle plan mini', async () => {
    const projectWithWalls: Project = {
      ...project,
      kitchenLayout: {
        walls: [
          { id: 'w1', lengthMm: 3000, angleDeg: 0, originXMm: 0, originYMm: 0 },
          {
            id: 'w2',
            lengthMm: 2500,
            angleDeg: 90,
            originXMm: 3000,
            originYMm: 0,
          },
        ],
        placements: [],
      },
    };
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
      />,
    );
    expect(
      await screen.findByTestId('spatial-studio-scene-toolbar'),
    ).toBeTruthy();
    expect(screen.getByTestId('spatial-studio-mode-pill')).toBeTruthy();
    fireEvent.click(screen.getByTestId('spatial-studio-toggle-plan2d'));
    expect(screen.getByTestId('spatial-studio-plan-mini')).toBeTruthy();
  });

  it('uses fillViewport studio layout class for hero 3D', async () => {
    const projectWithWalls: Project = {
      ...project,
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [
          {
            itemId: 'it-a',
            instanceIndex: 0,
            wallId: 'w1',
            offsetMm: 0,
            elevation: 'floor',
          },
        ],
      },
    };
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
      />,
    );
    // Lazy FurnitureScene3D + useEffect(canUseWebGL)
    const scene = await screen.findByTestId('spatial-studio-scene');
    expect(scene.className).toContain('module-scene-3d--fill');
  });

  it('creates L walls and places unplaced unit on wall', () => {
    const onChangeLayout = vi.fn();
    const { rerender } = render(
      <ProjectSpatialStudio
        open
        project={project}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={onChangeLayout}
      />,
    );

    expect(screen.getByTestId('project-spatial-studio')).toBeTruthy();
    fireEvent.click(screen.getByTestId('spatial-studio-create-l'));
    expect(onChangeLayout).toHaveBeenCalled();
    const withWalls = onChangeLayout.mock.calls[0]![0];
    expect(withWalls.walls).toHaveLength(2);

    const projectWithWalls: Project = {
      ...project,
      kitchenLayout: {
        walls: withWalls.walls,
        placements: [],
      },
    };
    onChangeLayout.mockClear();
    rerender(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={onChangeLayout}
      />,
    );

    fireEvent.click(screen.getByTestId('spatial-studio-tab-modules'));
    fireEvent.click(screen.getByTestId('spatial-studio-place-it-a-0'));
    expect(onChangeLayout).toHaveBeenCalled();
    const next = onChangeLayout.mock.calls[0]![0];
    expect(next.placements).toHaveLength(1);
    expect(next.placements[0]!.itemId).toBe('it-a');
    expect(next.placements[0]!.elevation).toBe('floor');
  });

  it('toggles countertop and sets wall cabinet install height', () => {
    const onChangeLayout = vi.fn();
    const projectWithWalls: Project = {
      ...project,
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [],
        showCountertop: true,
      },
    };
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={onChangeLayout}
      />,
    );
    fireEvent.click(screen.getByTestId('spatial-studio-wall-z-1500'));
    expect(onChangeLayout).toHaveBeenCalledWith(
      expect.objectContaining({ wallCabinetZMm: 1500 }),
    );
    // Countertop toggle lives in the room tab (ambience settings, not materials).
    fireEvent.click(screen.getByTestId('spatial-studio-toggle-countertop'));
    expect(onChangeLayout).toHaveBeenCalledWith(
      expect.objectContaining({ showCountertop: false }),
    );
  });

  it('sets layout base clearance (zoclo) for floor cabinets', () => {
    const onChangeLayout = vi.fn();
    const projectWithWalls: Project = {
      ...project,
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [],
      },
    };
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={onChangeLayout}
      />,
    );
    fireEvent.click(screen.getByTestId('spatial-studio-layout-plinth-120'));
    expect(onChangeLayout).toHaveBeenCalledWith(
      expect.objectContaining({ baseClearanceMm: 120 }),
    );
  });

  it('changes measure preset from properties panel (Promob-like)', () => {
    const onUpdateItem = vi.fn();
    const projectWithWalls: Project = {
      ...project,
      items: [
        {
          id: 'it-a',
          moduleId: 'm-a',
          quantity: 1,
          optionChoices: {},
          measurePresetId: 'p600',
        },
      ],
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [
          {
            itemId: 'it-a',
            instanceIndex: 0,
            wallId: 'w1',
            offsetMm: 0,
            elevation: 'floor',
          },
        ],
      },
    };

    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
        onUpdateItem={onUpdateItem}
      />,
    );

    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    expect(screen.getByTestId('spatial-studio-dims').textContent).toMatch(
      /600/,
    );
    fireEvent.click(screen.getByTestId('spatial-studio-preset-p800'));
    expect(onUpdateItem).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'it-a', measurePresetId: 'p800' }),
    );
  });

  it('zoclo card writes the base mode on the item (F087)', () => {
    const onUpdateItem = vi.fn();
    const projectWithWalls: Project = {
      ...project,
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [
          {
            itemId: 'it-a',
            instanceIndex: 0,
            wallId: 'w1',
            offsetMm: 0,
            elevation: 'floor',
          },
        ],
      },
    };

    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
        onUpdateItem={onUpdateItem}
      />,
    );

    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    const modeSelect = screen.getByTestId('spatial-studio-base-mode');
    expect(modeSelect).toBeTruthy();
    fireEvent.change(modeSelect, { target: { value: 'plinth_strip' } });
    expect(onUpdateItem).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'it-a', baseMode: 'plinth_strip' }),
    );
  });

  it('zoclo card offers the purchased profiles from the user catalog (F087)', () => {
    const onUpdateItem = vi.fn();
    const projectStrip: Project = {
      ...project,
      items: [
        {
          id: 'it-a',
          moduleId: 'm-a',
          quantity: 1,
          optionChoices: {},
          measurePresetId: 'p600',
          baseMode: 'plinth_strip',
        },
      ],
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [
          {
            itemId: 'it-a',
            instanceIndex: 0,
            wallId: 'w1',
            offsetMm: 0,
            elevation: 'floor',
          },
        ],
      },
    };
    const catalogWithProfiles = {
      ...catalog,
      hardware: [
        {
          id: 'hw-perfil-alu',
          code: 'ZOC-ALU',
          name: 'Perfil aluminio',
          unit: 'meter' as const,
          costPerUnit: 12,
          active: true,
        },
        {
          id: 'hw-perfil-bronce',
          code: 'ZOC-BRO',
          name: 'Perfil bronce',
          unit: 'meter' as const,
          costPerUnit: 15,
          active: true,
        },
      ],
      optionGroups: [
        {
          id: 'og-perfil',
          code: 'ZOCLO_PERFIL',
          name: 'Zoclo perfil',
          kind: 'hardware' as const,
          required: false,
          optionIds: ['hw-perfil-alu', 'hw-perfil-bronce'],
        },
      ],
    };

    render(
      <ProjectSpatialStudio
        open
        project={projectStrip}
        modules={[modA]}
        catalog={catalogWithProfiles}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
        onUpdateItem={onUpdateItem}
      />,
    );

    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    const finishSelect = screen.getByTestId(
      'spatial-studio-base-finish-ZOCLO_PERFIL',
    );
    expect(finishSelect).toBeTruthy();
    fireEvent.change(finishSelect, { target: { value: 'hw-perfil-bronce' } });
    expect(onUpdateItem).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'it-a',
        optionChoices: expect.objectContaining({
          ZOCLO_PERFIL: 'hw-perfil-bronce',
        }),
      }),
    );
  });
});

describe('ProjectSpatialStudio — ambient scene materials', () => {
  it('resolves floorMaterialId and passes ambientFloor to the scene', () => {
    const projectWithAmbient: Project = {
      ...project,
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [],
        floorMaterialId: 'am-floor-1',
      },
    };
    const catalogWithAmbient = {
      ...catalog,
      ambientMaterials: [
        {
          id: 'am-floor-1',
          code: 'CERAMIC',
          name: 'Cerámica',
          active: true,
          surfaceType: 'floor' as const,
          previewColor: '#222222',
        },
      ],
    };
    render(
      <ProjectSpatialStudio
        open
        project={projectWithAmbient}
        modules={[modA]}
        catalog={catalogWithAmbient}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
      />,
    );
    const scene = screen.getByTestId('spatial-studio-scene');
    expect(scene.getAttribute('data-ambient-floor')).toBe('am-floor-1');
  });

  it('does not pass ambientFloor when floorMaterialId is undefined', () => {
    const projectNoAmbient: Project = {
      ...project,
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [],
      },
    };
    render(
      <ProjectSpatialStudio
        open
        project={projectNoAmbient}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
      />,
    );
    const scene = screen.getByTestId('spatial-studio-scene');
    expect(scene.getAttribute('data-ambient-floor')).toBe('');
  });

  it('showCeiling toggle updates the layout ref', () => {
    const onChangeLayout = vi.fn();
    const projectWithWalls: Project = {
      ...project,
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [],
      },
    };
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={onChangeLayout}
      />,
    );
    // Ceiling toggle lives in the room tab (ambience settings, not materials).
    fireEvent.click(screen.getByTestId('spatial-studio-toggle-ceiling'));
    expect(onChangeLayout).toHaveBeenCalled();
    const next = onChangeLayout.mock.calls.at(-1)![0] as {
      showCeiling?: boolean;
    };
    expect(next.showCeiling).toBe(true);
  });

  it('paint drop floor material updates floorMaterialId (F067)', () => {
    const onChangeLayout = vi.fn();
    const projectWithWalls: Project = {
      ...project,
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [],
      },
    };
    const catalogWithAmbient = {
      ...catalog,
      ambientMaterials: [
        {
          id: 'am-floor-1',
          code: 'CERAMIC',
          name: 'Cerámica',
          active: true,
          surfaceType: 'floor' as const,
          previewColor: '#333333',
        },
        {
          id: 'am-wall-1',
          code: 'PINT',
          name: 'Pintura',
          active: true,
          surfaceType: 'wall' as const,
          previewColor: '#f5f5dc',
        },
      ],
    };
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalogWithAmbient}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={onChangeLayout}
      />,
    );
    // Simulate the FurnitureScene3D reporting a floor paint drop (the real
    // canvas would raycast + read dataTransfer; here we invoke the callback
    // the wired Studio passes down).
    fireEvent.click(screen.getByTestId('mock-paint-drop-floor'));
    expect(onChangeLayout).toHaveBeenCalled();
    const next = onChangeLayout.mock.calls.at(-1)![0] as {
      floorMaterialId?: string;
      wallMaterialId?: string;
    };
    expect(next.floorMaterialId).toBe('am-floor-1');
    expect(next.wallMaterialId).toBeUndefined();
  });

  it('paint drop wall material updates wallMaterialId (F067)', () => {
    const onChangeLayout = vi.fn();
    const projectWithWalls: Project = {
      ...project,
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [],
      },
    };
    const catalogWithAmbient = {
      ...catalog,
      ambientMaterials: [
        {
          id: 'am-floor-1',
          code: 'CERAMIC',
          name: 'Cerámica',
          active: true,
          surfaceType: 'floor' as const,
          previewColor: '#333333',
        },
        {
          id: 'am-wall-1',
          code: 'PINT',
          name: 'Pintura',
          active: true,
          surfaceType: 'wall' as const,
          previewColor: '#f5f5dc',
        },
      ],
    };
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalogWithAmbient}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={onChangeLayout}
      />,
    );
    fireEvent.click(screen.getByTestId('mock-paint-drop-wall'));
    const next = onChangeLayout.mock.calls.at(-1)![0] as {
      floorMaterialId?: string;
      wallMaterialId?: string;
      walls?: Array<{ id: string; wallMaterialId?: string }>;
    };
    expect(next.walls?.[0]?.wallMaterialId).toBe('am-wall-1');
    expect(next.floorMaterialId).toBeUndefined();
  });

  it('paint drop applies finish freely on wall (universal finish)', () => {
    const onChangeLayout = vi.fn();
    const projectWithWalls: Project = {
      ...project,
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [],
      },
    };
    const catalogWithAmbient = {
      ...catalog,
      ambientMaterials: [
        {
          id: 'am-floor-1',
          code: 'CERAMIC',
          name: 'Cerámica',
          active: true,
          previewColor: '#333333',
        },
      ],
    };
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalogWithAmbient}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={onChangeLayout}
      />,
    );
    fireEvent.click(screen.getByTestId('mock-paint-drop-floor-to-wall'));
    expect(onChangeLayout).toHaveBeenCalledWith(
      expect.objectContaining({
        walls: [expect.objectContaining({ id: 'w1', wallMaterialId: 'am-floor-1' })],
      }),
    );
  });

  it('switches sidebar tabs between Muebles and Materiales (Ambiente vive en el inspector)', () => {
    render(
      <ProjectSpatialStudio
        open
        project={project}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
      />,
    );

    const btnModules = screen.getByTestId('spatial-studio-tab-modules');
    const btnMaterials = screen.getByTestId('spatial-studio-tab-materials');

    expect(btnModules.getAttribute('aria-selected')).toBe('true');
    // Sin selección: el inspector derecho muestra las propiedades del ambiente.
    expect(screen.getByTestId('spatial-studio-space-name')).toBeTruthy();
    expect(screen.queryByTestId('spatial-studio-tab-room')).toBeNull();

    fireEvent.click(btnMaterials);
    expect(btnMaterials.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('spatial-studio-material-palette')).toBeTruthy();
    // El ambiente sigue accesible en el inspector con la pestaña Materiales activa.
    expect(screen.getByTestId('spatial-studio-space-name')).toBeTruthy();
  });

  it('sidebar tabs follow the shared tablist contract (roles, linkage, roving arrows)', () => {
    const onClose = vi.fn();
    render(
      <ProjectSpatialStudio
        open
        project={project}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={onClose}
        onChangeLayout={vi.fn()}
      />,
    );

    const tablist = screen.getByTestId('spatial-studio-tablist');
    expect(tablist.getAttribute('role')).toBe('tablist');
    expect(tablist.getAttribute('aria-label')).toBe(
      'Navegación del menú lateral',
    );

    const modulesTab = screen.getByTestId('spatial-studio-tab-modules');
    expect(modulesTab.getAttribute('role')).toBe('tab');
    expect(modulesTab.getAttribute('aria-selected')).toBe('true');
    expect(modulesTab.getAttribute('tabIndex')).toBe('0');
    expect(modulesTab.getAttribute('aria-controls')).toBe(
      'spatial-studio-sidebar-panel-modules',
    );
    const panel = document.getElementById(
      'spatial-studio-sidebar-panel-modules',
    );
    expect(panel?.getAttribute('role')).toBe('tabpanel');
    expect(panel?.getAttribute('aria-labelledby')).toBe(
      'spatial-studio-sidebar-tab-modules',
    );

    // Roving arrows move selection with focus (modules → materials)
    const materialsTab = screen.getByTestId('spatial-studio-tab-materials');
    expect(materialsTab.getAttribute('tabIndex')).toBe('-1');
    fireEvent.keyDown(tablist, { key: 'ArrowRight' });
    expect(materialsTab.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(materialsTab);
    fireEvent.keyDown(tablist, { key: 'ArrowRight' });
    expect(modulesTab.getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(tablist, { key: 'Home' });
    expect(modulesTab.getAttribute('aria-selected')).toBe('true');

    // Esc still closes the studio with the shared tabs mounted
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('spaces switcher links tabs to the viewport panel', () => {
    render(
      <ProjectSpatialStudio
        open
        project={project}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
      />,
    );

    const spacesTablist = screen.getByTestId('spatial-studio-space-tablist');
    expect(spacesTablist.getAttribute('role')).toBe('tablist');
    expect(spacesTablist.getAttribute('aria-label')).toBe(
      'Ambientes del plano',
    );

    const viewport = screen.getByTestId('spatial-studio-viewport');
    expect(viewport.getAttribute('role')).toBe('tabpanel');
    const labelledBy = viewport.getAttribute('aria-labelledby');
    expect(labelledBy).toMatch(/^spatial-studio-spaces-tab-/);
    expect(viewport.getAttribute('id')).toBe(
      labelledBy!.replace('-tab-', '-panel-'),
    );
    const firstTab = spacesTablist.querySelector('[role="tab"]');
    expect(firstTab?.getAttribute('aria-controls')).toBe(
      viewport.getAttribute('id'),
    );
  });
});

// ─── F141 Biblioteca lateral (#309) ──────────────────────────────────────────

describe('ProjectSpatialStudio — biblioteca (F141)', () => {
  const projectWithWalls: Project = {
    ...project,
    kitchenLayout: {
      walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
      placements: [],
    },
  };

  it('renderiza la biblioteca en el tab Muebles con búsqueda y tarjetas', () => {
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
        onInsertFromCatalog={vi.fn(() => 'new-item-1')}
      />,
    );
    expect(screen.getByTestId('module-library')).toBeTruthy();
    expect(screen.getByTestId('module-library-card-m-a')).toBeTruthy();
    expect(screen.getByText('Catálogo')).toBeTruthy();
    expect(screen.getByTestId('module-library-result-count').textContent).toBe('1 de 1');
  });

  it('no renderiza la biblioteca sin onInsertFromCatalog', () => {
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('module-library')).toBeNull();
  });

  it('click en tarjeta inserta y coloca en el muro activo (target predecible)', () => {
    const onInsertFromCatalog = vi.fn(() => 'new-item-1');
    const onChangeLayout = vi.fn();
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={onChangeLayout}
        onInsertFromCatalog={onInsertFromCatalog}
      />,
    );
    fireEvent.click(screen.getByTestId('module-library-card-m-a'));
    expect(onInsertFromCatalog).toHaveBeenCalledWith('m-a');
    expect(onChangeLayout).toHaveBeenCalled();
    const layout = onChangeLayout.mock.calls
      .map((c) => c[0] as { placements: { itemId: string }[] })
      .find((l) => l.placements.some((p) => p.itemId === 'new-item-1'));
    expect(layout).toBeTruthy();
    expect(layout!.placements).toEqual([
      expect.objectContaining({
        itemId: 'new-item-1',
        instanceIndex: 0,
        wallId: 'w1',
      }),
    ]);
  });

  it('click con creación fallida (null) no coloca nada', () => {
    const onInsertFromCatalog = vi.fn(() => null);
    const onChangeLayout = vi.fn();
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={onChangeLayout}
        onInsertFromCatalog={onInsertFromCatalog}
      />,
    );
    fireEvent.click(screen.getByTestId('module-library-card-m-a'));
    expect(onInsertFromCatalog).toHaveBeenCalledWith('m-a');
    // El proyecto ya tiene walls (sin seeding): cero commits de layout.
    expect(onChangeLayout).not.toHaveBeenCalled();
  });

  it('drag de tarjeta + drop en muro crea el ítem y lo coloca atómicamente', () => {
    const onInsertFromCatalog = vi.fn(() => 'new-item-2');
    const onChangeLayout = vi.fn();
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={onChangeLayout}
        onInsertFromCatalog={onInsertFromCatalog}
      />,
    );
    const dataTransfer = {
      setData: vi.fn(),
      effectAllowed: '',
    };
    fireEvent.dragStart(screen.getByTestId('module-library-card-m-a'), {
      dataTransfer,
    });
    expect(dataTransfer.setData).toHaveBeenCalledWith(
      'application/x-muebles-library',
      expect.any(String),
    );
    fireEvent.click(screen.getByTestId('mock-unplaced-drop-wall'));
    expect(onInsertFromCatalog).toHaveBeenCalledWith('m-a');
    const layout = onChangeLayout.mock.calls
      .map((c) => c[0] as { placements: { itemId: string }[] })
      .find((l) => l.placements.some((p) => p.itemId === 'new-item-2'));
    expect(layout).toBeTruthy();
    expect(layout!.placements[0]).toEqual(
      expect.objectContaining({
        itemId: 'new-item-2',
        wallId: 'w1',
      }),
    );
  });

  it('drop de biblioteca en piso crea el ítem como isla', () => {
    const onInsertFromCatalog = vi.fn(() => 'new-item-3');
    const onChangeLayout = vi.fn();
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={onChangeLayout}
        onInsertFromCatalog={onInsertFromCatalog}
      />,
    );
    fireEvent.dragStart(screen.getByTestId('module-library-card-m-a'), {
      dataTransfer: { setData: vi.fn(), effectAllowed: '' },
    });
    fireEvent.click(screen.getByTestId('mock-unplaced-drop-floor'));
    expect(onInsertFromCatalog).toHaveBeenCalledWith('m-a');
    const layout = onChangeLayout.mock.calls
      .map((c) => c[0] as { placements: { itemId: string }[] })
      .find((l) => l.placements.some((p) => p.itemId === 'new-item-3'));
    expect(layout).toBeTruthy();
    expect(layout!.placements[0]).toEqual(
      expect.objectContaining({ itemId: 'new-item-3', mode: 'free' }),
    );
  });

  it('drop inválido (muro sin espacio) no crea el ítem', () => {
    const onInsertFromCatalog = vi.fn(() => 'new-item-4');
    // Muro de 700 mm ya ocupado por un módulo de 600: no queda espacio.
    const tightProject: Project = {
      ...project,
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 700, angleDeg: 0 }],
        placements: [
          {
            itemId: 'it-a',
            instanceIndex: 0,
            wallId: 'w1',
            offsetMm: 0,
            elevation: 'floor',
          },
        ],
      },
    };
    render(
      <ProjectSpatialStudio
        open
        project={tightProject}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
        onInsertFromCatalog={onInsertFromCatalog}
      />,
    );
    fireEvent.dragStart(screen.getByTestId('module-library-card-m-a'), {
      dataTransfer: { setData: vi.fn(), effectAllowed: '' },
    });
    fireEvent.click(screen.getByTestId('mock-unplaced-drop-wall'));
    expect(onInsertFromCatalog).not.toHaveBeenCalled();
  });

  it('ESC durante drag de biblioteca cancela sin crear el ítem', () => {
    const onInsertFromCatalog = vi.fn(() => 'new-item-5');
    const { container } = render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
        onInsertFromCatalog={onInsertFromCatalog}
      />,
    );
    expect(container).toBeTruthy();
    fireEvent.dragStart(screen.getByTestId('module-library-card-m-a'), {
      dataTransfer: { setData: vi.fn(), effectAllowed: '' },
    });
    fireEvent.keyDown(window, { key: 'Escape' });
    // Tras ESC el ghost se limpia: un drop posterior no crea nada.
    fireEvent.click(screen.getByTestId('mock-unplaced-drop-wall'));
    expect(onInsertFromCatalog).not.toHaveBeenCalled();
  });
});

// ── F143: selección multi/jerárquica + clipboard/align ──────────────────────

const placedProject: Project = {
  ...project,
  items: [
    project.items[0]!,
    {
      id: 'it-b',
      moduleId: 'm-a',
      quantity: 1,
      optionChoices: {},
      measurePresetId: 'p600',
    },
  ],
  kitchenLayout: {
    walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0, name: 'Muro A' }],
    placements: [
      {
        itemId: 'it-a',
        instanceIndex: 0,
        wallId: 'w1',
        offsetMm: 0,
        elevation: 'floor',
      },
      {
        itemId: 'it-b',
        instanceIndex: 0,
        wallId: 'w1',
        offsetMm: 900,
        elevation: 'floor',
      },
    ],
  },
};

const soloProject: Project = {
  ...project,
  items: [
    project.items[0]!,
    {
      id: 'it-b',
      moduleId: 'm-a',
      quantity: 1,
      optionChoices: {},
      measurePresetId: 'p600',
    },
  ],
  kitchenLayout: {
    walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0, name: 'Muro A' }],
    placements: [
      {
        itemId: 'it-a',
        instanceIndex: 0,
        wallId: 'w1',
        offsetMm: 1000,
        elevation: 'floor',
      },
    ],
  },
};

function lastLayout(cb: ReturnType<typeof vi.fn>): Project['kitchenLayout'] {
  const calls = cb.mock.calls;
  return calls[calls.length - 1]![0] as Project['kitchenLayout'];
}

describe('ProjectSpatialStudio F143 — multi-selección', () => {
  function setup(over?: { project?: Project }) {
    const onChangeLayout = vi.fn();
    const onUpdateItem = vi.fn();
    const onClose = vi.fn();
    render(
      <ProjectSpatialStudio
        open
        project={over?.project ?? placedProject}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={onClose}
        onChangeLayout={onChangeLayout}
        onUpdateItem={onUpdateItem}
      />,
    );
    return { onChangeLayout, onUpdateItem, onClose };
  }

  it('ctrl+click en la lista acumula selección y muestra la barra con N', () => {
    setup();
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    expect(screen.getByTestId('spatial-studio-selection-count').textContent).toBe(
      '1 seleccionado',
    );
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-b-0'), {
      ctrlKey: true,
    });
    expect(screen.getByTestId('spatial-studio-selection-count').textContent).toBe(
      '2 seleccionados',
    );
    // sincronizado canvas ↔ lista: la escena recibe las dos claves
    expect(
      screen.getByTestId('spatial-studio-scene').getAttribute('data-selected-keys'),
    ).toBe('it-a#0|it-b#0');
    // inspector contextual de selección múltiple
    expect(
      screen.getByTestId('spatial-studio-multi-panel').textContent,
    ).toContain('Muro A');
  });

  it('shift+click en la lista hace rango con el orden visible', () => {
    const three: Project = {
      ...placedProject,
      items: [
        ...placedProject.items,
        {
          id: 'it-c',
          moduleId: 'm-a',
          quantity: 1,
          optionChoices: {},
          measurePresetId: 'p600',
        },
      ],
      kitchenLayout: {
        walls: placedProject.kitchenLayout!.walls,
        placements: [
          ...placedProject.kitchenLayout!.placements,
          {
            itemId: 'it-c',
            instanceIndex: 0,
            wallId: 'w1',
            offsetMm: 1800,
            elevation: 'floor',
          },
        ],
      },
    };
    setup({ project: three });
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-c-0'), {
      shiftKey: true,
    });
    expect(screen.getByTestId('spatial-studio-selection-count').textContent).toBe(
      '3 seleccionados',
    );
  });

  it('click en vacío del canvas limpia; con Shift no', () => {
    setup();
    fireEvent.click(screen.getByTestId('mock-select-a'));
    expect(screen.getByTestId('spatial-studio-selection-count')).toBeTruthy();
    fireEvent.click(screen.getByTestId('mock-select-empty-shift'));
    expect(screen.getByTestId('spatial-studio-selection-count')).toBeTruthy();
    fireEvent.click(screen.getByTestId('mock-select-empty'));
    expect(
      screen.queryByTestId('spatial-studio-selection-count'),
    ).toBeNull();
  });

  it('la selección se auto-purga cuando el ítem desaparece', () => {
    const { rerender } = render(
      <ProjectSpatialStudio
        open
        project={placedProject}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    expect(screen.getByTestId('spatial-studio-selection-count')).toBeTruthy();
    const withoutB: Project = {
      ...placedProject,
      items: [placedProject.items[0]!],
      kitchenLayout: {
        walls: placedProject.kitchenLayout!.walls,
        placements: [placedProject.kitchenLayout!.placements[0]!],
      },
    };
    rerender(
      <ProjectSpatialStudio
        open
        project={withoutB}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
      />,
    );
    // it-a sigue válido; probamos con la inversa: borrar it-a seleccionado
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    const withoutA: Project = {
      ...placedProject,
      items: [placedProject.items[1]!],
      kitchenLayout: {
        walls: placedProject.kitchenLayout!.walls,
        placements: [placedProject.kitchenLayout!.placements[1]!],
      },
    };
    rerender(
      <ProjectSpatialStudio
        open
        project={withoutA}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
      />,
    );
    expect(
      screen.queryByTestId('spatial-studio-selection-count'),
    ).toBeNull();
  });

  it('Escape limpia la selección antes de cerrar el studio', () => {
    const { onClose } = setup();
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(
      screen.queryByTestId('spatial-studio-selection-count'),
    ).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});

describe('ProjectSpatialStudio F143 — comandos', () => {
  function setup(over?: { project?: Project }) {
    const onChangeLayout = vi.fn();
    const onUpdateItem = vi.fn();
    const onClose = vi.fn();
    render(
      <ProjectSpatialStudio
        open
        project={over?.project ?? placedProject}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={onClose}
        onChangeLayout={onChangeLayout}
        onUpdateItem={onUpdateItem}
      />,
    );
    return { onChangeLayout, onUpdateItem, onClose };
  }

  it('duplicar crea instancia (quantity+1) colocada a la derecha con gap', () => {
    const { onChangeLayout, onUpdateItem } = setup();
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.click(screen.getByTestId('spatial-studio-cmd-duplicate'));
    expect(onUpdateItem).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'it-a', quantity: 2 }),
    );
    // it-b@900 ocupa 900–1500: la copia trasladada (620) chocaría y cae al
    // primer hueco libre del muro (tras it-b, con gap).
    const layout = lastLayout(onChangeLayout);
    const copy = layout?.placements.find(
      (p) => p.itemId === 'it-a' && p.instanceIndex === 1,
    );
    expect(copy?.offsetMm).toBe(1520);
    // la copia queda seleccionada
    expect(screen.getByTestId('spatial-studio-selection-count').textContent).toBe(
      '1 seleccionado',
    );
  });

  it('duplicar y deshacer restaura layout Y quantity (una intención)', () => {
    const { onChangeLayout, onUpdateItem } = setup({ project: soloProject });
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.click(screen.getByTestId('spatial-studio-cmd-duplicate'));
    expect(onUpdateItem).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'it-a', quantity: 2 }),
    );
    fireEvent.click(screen.getByTestId('spatial-studio-undo'));
    expect(onUpdateItem).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'it-a', quantity: 1 }),
    );
    const layout = lastLayout(onChangeLayout);
    expect(
      layout?.placements.some(
        (p) => p.itemId === 'it-a' && p.instanceIndex === 1,
      ),
    ).toBe(false);
  });

  it('Delete pregunta el alcance; default (sólo plano) quita del plano', () => {
    const { onChangeLayout } = setup();
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.keyDown(window, { key: 'Delete' });
    fireEvent.click(screen.getByTestId('studio-delete-confirm'));
    const layout = lastLayout(onChangeLayout);
    expect(
      layout?.placements.some((p) => p.itemId === 'it-a' && p.instanceIndex === 0),
    ).toBe(false);
    // it-b queda intacto y la cotización no se toca (scope plano)
    expect(layout?.placements.some((p) => p.itemId === 'it-b')).toBe(true);
  });

  it('copiar + pegar marcha a la derecha del último pegado', () => {
    const { onChangeLayout, onUpdateItem } = setup({ project: soloProject });
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.click(screen.getByTestId('spatial-studio-cmd-copy'));
    fireEvent.click(screen.getByTestId('spatial-studio-cmd-paste'));
    expect(onUpdateItem).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'it-a', quantity: 2 }),
    );
    const layout = lastLayout(onChangeLayout);
    const copy1 = layout?.placements.find(
      (p) => p.itemId === 'it-a' && p.instanceIndex === 1,
    );
    // fuente en 1000 → copia pegada al costado derecho (1620)
    expect(copy1?.offsetMm).toBe(1620);
  });

  it('pegar a la esquina usa la referencia primaria', () => {
    const { onChangeLayout, onUpdateItem } = setup({ project: soloProject });
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.click(screen.getByTestId('spatial-studio-cmd-copy'));
    fireEvent.click(screen.getByTestId('spatial-studio-cmd-paste-corner'));
    expect(onUpdateItem).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'it-a', quantity: 2 }),
    );
    const layout = lastLayout(onChangeLayout);
    const copy = layout?.placements.find(
      (p) => p.itemId === 'it-a' && p.instanceIndex === 1,
    );
    expect(copy?.offsetMm).toBe(0);
  });

  it('alinear (compactar) junta la corrida con gap 20', () => {
    const { onChangeLayout } = setup();
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-b-0'), {
      ctrlKey: true,
    });
    fireEvent.click(screen.getByTestId('spatial-studio-cmd-compact'));
    const layout = lastLayout(onChangeLayout);
    const a = layout?.placements.find((p) => p.itemId === 'it-a');
    const b = layout?.placements.find((p) => p.itemId === 'it-b');
    expect(a?.offsetMm).toBe(0);
    expect(b?.offsetMm).toBe(620);
  });

  it('centrar en muro centra la selección', () => {
    const { onChangeLayout } = setup({ project: soloProject });
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.click(screen.getByTestId('spatial-studio-cmd-center'));
    const layout = lastLayout(onChangeLayout);
    const a = layout?.placements.find((p) => p.itemId === 'it-a');
    expect(a?.offsetMm).toBe(1200);
  });

  it('centrar que chocaría rechaza con mensaje que enseña (sin tocar el plano)', () => {
    const { onChangeLayout } = setup();
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.click(screen.getByTestId('spatial-studio-cmd-center'));
    // it-b@900 ocupa el centro del muro: el comando no debe aplicar nada.
    expect(onChangeLayout).not.toHaveBeenCalled();
    expect(
      screen.getByTestId('spatial-studio-cmd-status').textContent,
    ).toContain('otros muebles');
  });

  it('pegar sin clipboard está bloqueado con explicación', () => {
    setup();
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    const paste = screen.getByTestId('spatial-studio-cmd-paste');
    expect((paste as HTMLButtonElement).disabled).toBe(true);
    expect(paste.getAttribute('title')).toContain('Copiá');
  });
});

describe('ProjectSpatialStudio F143 — modo detalle', () => {
  it('Ver piezas activa selección de pieza/herraje en el canvas', () => {
    render(
      <ProjectSpatialStudio
        open
        project={placedProject}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    // sin modo detalle, la escena no recibe part-pick
    expect(screen.getByTestId('spatial-studio-scene').getAttribute('data-selected-part')).toBe('');
    fireEvent.click(screen.getByTestId('spatial-studio-detail-toggle'));
    expect(
      screen.getByTestId('spatial-studio-detail-hint').textContent,
    ).toContain('pieza, herraje o miembro de conjunto');
    fireEvent.click(screen.getByTestId('mock-select-part'));
    expect(
      screen.getByTestId('spatial-studio-scene').getAttribute('data-selected-part'),
    ).toBe('part-x');
    fireEvent.click(screen.getByTestId('mock-select-hardware'));
    expect(
      screen.getByTestId('spatial-studio-scene').getAttribute('data-selected-hardware'),
    ).toBe('comp-1:h-1:0');
    // ESC baja un nivel: del detalle a la unidad (no cierra el studio)
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(
      screen.getByTestId('spatial-studio-scene').getAttribute('data-selected-part'),
    ).toBe('');
    expect(screen.getByTestId('spatial-studio-selection-count')).toBeTruthy();
  });
});

// ── #670: miembro exacto de un conjunto en modo detalle ─────────────────────

describe('ProjectSpatialStudio #670 — miembro de conjunto en modo detalle', () => {
  // Rigid-members-only recipe: enough to project assemblies without boards.
  const runner = {
    id: 'hw-runner-500',
    code: 'RUN-500',
    name: 'Corredera 500',
    unit: 'piece' as const,
    costPerUnit: 10,
    active: true,
    previewShape: 'slide' as const,
    previewSizeMm: 500,
    previewDiameterMm: 45,
    previewColor: '#888888',
  };
  const drawerKit = {
    id: 'hw-kit-drawer',
    code: 'KIT-D',
    name: 'Kit cajón',
    unit: 'set' as const,
    costPerUnit: 40,
    active: true,
  };
  const drawerRecipe = {
    id: 'agr-drawer',
    code: 'AGR-D',
    name: 'Cajón',
    active: true,
    components: [],
    hardwareLines: [],
    commercialKitHardwareId: 'hw-kit-drawer',
    rigidMembers: [
      {
        memberId: 'runner-left',
        role: 'guide_left',
        source: { kind: 'fixed' as const, fixed: { hardwareId: 'hw-runner-500' } },
        placement: {
          x: { ref: 'min' as const, offsetMm: 0 },
          y: { ref: 'min' as const, offsetMm: 0 },
          z: { ref: 'min' as const, offsetMm: 0 },
        },
        bomRole: 'included_in_kit' as const,
      },
    ],
  };
  const drawerInstance = (id: string, zFormula: string) => ({
    id,
    agregadoId: 'agr-drawer',
    quantity: 1,
    position: { xFormula: '0', yFormula: '0', zFormula },
    dimensions: { widthFormula: 'PW', heightFormula: '200', depthFormula: 'PD' },
  });
  // Two drawers from ONE recipe on the same unit: identical memberIds, distinct instances.
  const modDrawer: Module = {
    ...modA,
    id: 'm-drawer',
    code: 'MOD-D',
    // modA's FRENTE hardware line targets a board group; the BOM would reject it.
    hardwareLines: [],
    agregados: [drawerInstance('inst-drawer-1', '100'), drawerInstance('inst-drawer-2', '350')],
  };
  // The shared fixture has no structure 'st1'; a resolvable BOM is required
  // here because resolveItemBom drops assemblies when the BOM throws.
  const sideComponent = {
    id: 'c-costado',
    code: 'CST',
    name: 'Costado',
    placement: 'lateral_izquierdo' as const,
    geometry: {
      kind: 'rectangular_board' as const,
      lengthMm: 720,
      widthMm: 560,
      thicknessMm: 15,
      lengthFormula: 'H',
      widthFormula: 'D',
    },
    defaultEdges: [
      { side: 'L1' as const, enabled: false },
      { side: 'L2' as const, enabled: false },
      { side: 'W1' as const, enabled: false },
      { side: 'W2' as const, enabled: false },
    ],
    optionRoles: ['FRENTE'],
    active: true,
  };
  const carcass = {
    id: 'st1',
    code: 'ST-1',
    name: 'Casco',
    components: [{ componentId: 'c-costado', quantity: 2 }],
  };
  const catalogDrawer = {
    ...catalog,
    modules: [modDrawer],
    structures: [carcass],
    components: [sideComponent],
    hardware: [runner, drawerKit],
    agregados: [drawerRecipe],
  };
  const projectDrawer: Project = {
    ...placedProject,
    items: placedProject.items.map((it) => ({ ...it, moduleId: 'm-drawer' })),
  };

  async function setup() {
    render(
      <ProjectSpatialStudio
        open
        project={projectDrawer}
        modules={[modDrawer]}
        catalog={catalogDrawer}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
      />,
    );
    // The scene is React.lazy: wait for it instead of racing the Suspense fallback.
    await screen.findByTestId('spatial-studio-scene');
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
  }

  const sceneAttr = () =>
    screen.getByTestId('spatial-studio-scene').getAttribute('data-selected-assembly-member');

  it('fuera del modo detalle la escena no recibe el pick de miembro', async () => {
    await setup();
    expect(screen.queryByTestId('mock-select-assembly-member')).toBeNull();
    expect(sceneAttr()).toBe('');
  });

  it('en modo detalle, un clic sobre un miembro abre el inspector del nodo exacto y sigue a la instancia correcta', async () => {
    await setup();
    fireEvent.click(screen.getByTestId('spatial-studio-detail-toggle'));
    expect(screen.getByTestId('spatial-studio-detail-hint').textContent).toContain(
      'miembro de conjunto',
    );

    // Both drawers are projected into the unit's scene entry.
    expect(
      screen.getByTestId('spatial-studio-scene').getAttribute('data-assembly-ids'),
    ).toBe('it-a#0:inst-drawer-1|it-a#0:inst-drawer-2|it-b#0:inst-drawer-1|it-b#0:inst-drawer-2');

    fireEvent.click(screen.getByTestId('mock-select-assembly-member'));
    expect(sceneAttr()).toBe('inst-drawer-1/runner-left');
    const ins = 'spatial-studio-assembly-member-inspector';
    expect(screen.getByTestId(ins).getAttribute('data-kind')).toBe('rigid');
    expect(screen.getByTestId(`${ins}-instance`).textContent).toBe('inst-drawer-1');
    expect(screen.getByTestId(`${ins}-agregado`).textContent).toBe('agr-drawer');
    expect(screen.getByTestId(`${ins}-code`).textContent).toBe('runner-left');
    expect(screen.getByTestId(`${ins}-hardware`).textContent).toBe('RUN-500 · Corredera 500');
    // The compact part/hardware card is replaced by the member inspector.
    expect(screen.queryByTestId('spatial-studio-detail-card')).toBeNull();

    // Same memberId on the sibling drawer → the inspector moves to THAT instance.
    fireEvent.click(screen.getByTestId('mock-select-assembly-member-b'));
    expect(sceneAttr()).toBe('inst-drawer-2/runner-left');
    expect(screen.getByTestId(`${ins}-instance`).textContent).toBe('inst-drawer-2');

    // Re-clicking the selected node toggles it off.
    fireEvent.click(screen.getByTestId('mock-select-assembly-member-b'));
    expect(sceneAttr()).toBe('');
    expect(screen.queryByTestId(ins)).toBeNull();
  });

  it('seleccionar una pieza o herraje reemplaza al miembro, y ESC vuelve a la unidad', async () => {
    await setup();
    fireEvent.click(screen.getByTestId('spatial-studio-detail-toggle'));
    const ins = 'spatial-studio-assembly-member-inspector';

    fireEvent.click(screen.getByTestId('mock-select-assembly-member'));
    expect(screen.getByTestId(ins)).toBeTruthy();
    fireEvent.click(screen.getByTestId('mock-select-part'));
    expect(sceneAttr()).toBe('');
    expect(screen.queryByTestId(ins)).toBeNull();
    expect(screen.getByTestId('spatial-studio-scene').getAttribute('data-selected-part')).toBe(
      'part-x',
    );

    fireEvent.click(screen.getByTestId('mock-select-assembly-member'));
    expect(screen.getByTestId('spatial-studio-scene').getAttribute('data-selected-part')).toBe('');
    fireEvent.click(screen.getByTestId('mock-select-hardware'));
    expect(sceneAttr()).toBe('');

    fireEvent.click(screen.getByTestId('mock-select-assembly-member'));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(sceneAttr()).toBe('');
    expect(screen.queryByTestId(ins)).toBeNull();
    expect(screen.getByTestId('spatial-studio-selection-count')).toBeTruthy();
  });

  it('el botón de limpiar del inspector y salir del modo detalle descartan la selección', async () => {
    await setup();
    fireEvent.click(screen.getByTestId('spatial-studio-detail-toggle'));
    const ins = 'spatial-studio-assembly-member-inspector';

    fireEvent.click(screen.getByTestId('mock-select-assembly-member'));
    fireEvent.click(screen.getByTestId(`${ins}-clear`));
    expect(sceneAttr()).toBe('');
    expect(screen.queryByTestId(ins)).toBeNull();

    fireEvent.click(screen.getByTestId('mock-select-assembly-member'));
    expect(sceneAttr()).toBe('inst-drawer-1/runner-left');
    fireEvent.click(screen.getByTestId('spatial-studio-detail-toggle'));
    expect(sceneAttr()).toBe('');
    expect(screen.queryByTestId('mock-select-assembly-member')).toBeNull();
  });

  it('cerrar y reabrir el studio descarta el miembro seleccionado (sin estado fantasma #670)', async () => {
    const onClose = vi.fn();
    const base = (open: boolean) => (
      <ProjectSpatialStudio
        open={open}
        project={projectDrawer}
        modules={[modDrawer]}
        catalog={catalogDrawer}
        canEdit
        onClose={onClose}
        onChangeLayout={vi.fn()}
      />
    );
    const { rerender } = render(base(true));
    await screen.findByTestId('spatial-studio-scene');
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.click(screen.getByTestId('spatial-studio-detail-toggle'));
    fireEvent.click(screen.getByTestId('mock-select-assembly-member'));
    expect(
      screen.getByTestId('spatial-studio-assembly-member-inspector'),
    ).toBeTruthy();

    // Se cierra con el miembro todavía seleccionado: el contenedor mantiene el
    // studio montado con open=false entre sesiones.
    rerender(base(false));
    expect(screen.queryByTestId('project-spatial-studio')).toBeNull();
    rerender(base(true));
    await screen.findByTestId('spatial-studio-scene');

    // El miembro no sobrevive: el primer ESC limpia la selección (sin click
    // nuevo) y el segundo cierra. Con el estado fantasma, el primer ESC lo
    // consumía en silencio y el studio necesitaba un ESC extra para cerrar.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

// ── F144: precisión + dimensiones libres + undo por intención ──────────────

describe('ProjectSpatialStudio F144 — precisión y a medida', () => {
  function setup(over?: { project?: Project }) {
    const onChangeLayout = vi.fn();
    const onUpdateItem = vi.fn();
    const onClose = vi.fn();
    try {
      window.localStorage?.removeItem?.('proyectar.precision.v1');
    } catch {
      /* jsdom sin origin → sin storage */
    }
    render(
      <ProjectSpatialStudio
        open
        project={over?.project ?? placedProject}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={onClose}
        onChangeLayout={onChangeLayout}
        onUpdateItem={onUpdateItem}
      />,
    );
    return { onChangeLayout, onUpdateItem, onClose };
  }

  const offsetsOf = (layout: { placements: { itemId: string; offsetMm: number }[] }) =>
    layout.placements
      .filter((p) => p.itemId === 'it-a' || p.itemId === 'it-b')
      .map((p) => `${p.itemId}:${p.offsetMm}`)
      .sort();

  it('flechas hacen nudge de la selección con el paso configurado (10 mm default)', () => {
    const { onChangeLayout } = setup();
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(onChangeLayout).toHaveBeenCalled();
    expect(offsetsOf(onChangeLayout.mock.calls.at(-1)![0])).toEqual([
      'it-a:10',
      'it-b:900',
    ]);
  });

  it('Shift+flecha usa paso grueso (×5)', () => {
    const { onChangeLayout } = setup();
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.keyDown(window, { key: 'ArrowRight', shiftKey: true });
    expect(offsetsOf(onChangeLayout.mock.calls.at(-1)![0])).toEqual([
      'it-a:50',
      'it-b:900',
    ]);
  });

  it('nudge multi-selección conserva el arreglo relativo', () => {
    const { onChangeLayout } = setup();
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-b-0'), {
      ctrlKey: true,
    });
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(offsetsOf(onChangeLayout.mock.calls.at(-1)![0])).toEqual([
      'it-a:10',
      'it-b:910',
    ]);
  });

  it('ráfaga de nudge = UNA entrada de undo que restaura el original', () => {
    // Host con estado: cada nudge re-renderiza con el layout actual (como el padre real).
    const spy = vi.fn();
    function Host() {
      const [proj, setProj] = useState<Project>(placedProject);
      return (
        <ProjectSpatialStudio
          open
          project={proj}
          modules={[modA]}
          catalog={catalog}
          canEdit
          onClose={vi.fn()}
          onChangeLayout={(next) => {
            spy(next);
            setProj((p) => ({ ...p, kitchenLayout: next }));
          }}
        />
      );
    }
    render(<Host />);
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    // coalescing: el paso 3 llegó y UNA entrada de undo restaura el original
    expect(offsetsOf(spy.mock.calls.at(-1)![0])).toEqual(['it-a:30', 'it-b:900']);
    fireEvent.click(screen.getByTestId('spatial-studio-undo'));
    expect(offsetsOf(spy.mock.calls.at(-1)![0])).toEqual(['it-a:0', 'it-b:900']);
  });

  it('nudge que desborda el muro no commitea (all-or-nothing)', () => {
    const edgeProject: Project = {
      ...placedProject,
      kitchenLayout: {
        walls: placedProject.kitchenLayout!.walls,
        placements: [
          { itemId: 'it-a', instanceIndex: 0, wallId: 'w1', offsetMm: 2400, elevation: 'floor' },
          { itemId: 'it-b', instanceIndex: 0, wallId: 'w1', offsetMm: 900, elevation: 'floor' },
        ],
      },
    };
    const { onChangeLayout } = setup({ project: edgeProject });
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(onChangeLayout).not.toHaveBeenCalled();
  });

  it('flechas se ignoran cuando el foco está en un input', () => {
    const { onChangeLayout } = setup();
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.click(screen.getByTestId('spatial-studio-inspector-tab-position'));
    const input = screen.getByTestId('spatial-studio-offset');
    fireEvent.focus(input);
    fireEvent.keyDown(input, { key: 'ArrowRight' });
    expect(onChangeLayout).not.toHaveBeenCalled();
  });

  it('drag de grupo: los compañeros seleccionados del muro viajan con el módulo tomado', () => {
    const { onChangeLayout } = setup();
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-b-0'), {
      ctrlKey: true,
    });
    fireEvent.click(screen.getByTestId('mock-wall-offset'));
    expect(offsetsOf(onChangeLayout.mock.calls.at(-1)![0])).toEqual([
      'it-a:50',
      'it-b:950',
    ]);
  });

  it('Enfocar selección dispara la cámara fit-selection (y funciona sin selección previa imposible)', () => {
    setup();
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.click(screen.getByTestId('spatial-studio-cmd-fit'));
    const scene = screen.getByTestId('spatial-studio-scene');
    expect(scene.getAttribute('data-camera-view')).toBe('fit-selection');
    // la órbita por teclado cede ante la selección
    expect(scene.getAttribute('data-keyboard-nav')).toBe('false');
  });

  it('a medida: commitea W validado como una intención y undo la restaura', () => {
    const { onUpdateItem, onChangeLayout } = setup();
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    const widthInput = screen.getByTestId('spatial-studio-dim-widthMm');
    fireEvent.change(widthInput, { target: { value: '800' } });
    fireEvent.blur(widthInput);
    expect(onUpdateItem).toHaveBeenCalledTimes(1);
    expect(onUpdateItem.mock.calls[0]![0].customDims).toEqual({
      widthMm: 800,
      heightMm: 720,
      depthMm: 560,
    });
    fireEvent.click(screen.getByTestId('spatial-studio-undo'));
    expect(onUpdateItem).toHaveBeenCalledTimes(2);
    expect(onUpdateItem.mock.calls[1]![0].customDims).toBeUndefined();
    // la entrada también reaplica el layout (idéntico aquí — snapshot).
    expect(onChangeLayout).toHaveBeenCalled();
  });

  it('a medida inválida no commitea y enseña el problema', () => {
    const { onUpdateItem } = setup();
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    const widthInput = screen.getByTestId('spatial-studio-dim-widthMm');
    fireEvent.change(widthInput, { target: { value: '10' } });
    fireEvent.blur(widthInput);
    expect(onUpdateItem).not.toHaveBeenCalled();
    expect(
      screen.getByTestId('spatial-studio-dim-error').textContent,
    ).toContain('entre 50 y 3000');
  });

  it('preset comercial limpia el override a medida', () => {
    const customProject: Project = {
      ...placedProject,
      items: [
        {
          ...placedProject.items[0]!,
          customDims: { widthMm: 900, heightMm: 720, depthMm: 500 },
        },
        placedProject.items[1]!,
      ],
    };
    const { onUpdateItem } = setup({ project: customProject });
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.click(screen.getByTestId('spatial-studio-preset-p800'));
    expect(onUpdateItem).toHaveBeenCalledTimes(1);
    const updated = onUpdateItem.mock.calls[0]![0];
    expect(updated.measurePresetId).toBe('p800');
    expect('customDims' in updated && updated.customDims !== undefined).toBe(false);
  });

  it('popover de precisión persiste el paso y el nudge lo usa', () => {
    const { onChangeLayout } = setup();
    fireEvent.click(screen.getByTestId('spatial-studio-precision-toggle'));
    const stepInput = screen.getByTestId('spatial-studio-precision-nudge');
    fireEvent.change(stepInput, { target: { value: '25' } });
    fireEvent.blur(stepInput);
    try {
      const raw = window.localStorage?.getItem?.('proyectar.precision.v1');
      if (typeof raw === 'string') expect(raw).toContain('"nudgeStepMm":25');
    } catch {
      /* sin storage: el paso se valida por el nudge */
    }
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(offsetsOf(onChangeLayout.mock.calls.at(-1)![0])).toEqual([
      'it-a:25',
      'it-b:900',
    ]);
  });
});

describe('ProjectSpatialStudio F145 — environment authoring + multi-ambiente', () => {
  function setup(over?: { project?: Project }) {
    const onChangeLayout = vi.fn();
    render(
      <ProjectSpatialStudio
        open
        project={over?.project ?? placedProject}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={onChangeLayout}
      />,
    );
    return { onChangeLayout };
  }

  const openWallEditor = () => {
    fireEvent.click(screen.getByTestId('spatial-studio-wall-w1'));
    return screen.getByTestId('spatial-studio-wall-editor-w1');
  };

  it('agregar muro encadena desde el último extremo girando 90°', () => {
    const { onChangeLayout } = setup();
    fireEvent.change(screen.getByTestId('spatial-studio-new-wall-length'), {
      target: { value: '2500' },
    });
    fireEvent.click(screen.getByTestId('spatial-studio-add-wall'));
    const layout = onChangeLayout.mock.calls.at(-1)![0];
    expect(layout.walls).toHaveLength(2);
    expect(layout.walls[1]!.lengthMm).toBe(2500);
    expect(layout.walls[1]!.angleDeg).toBe(90);
    expect(layout.walls[1]!.originXMm).toBe(3000);
  });

  it('editar largo del muro commitea en blur como una intención', () => {
    const { onChangeLayout } = setup();
    openWallEditor();
    const length = screen.getByTestId('spatial-studio-wall-length');
    fireEvent.change(length, { target: { value: '4000' } });
    // Tipear no commitea (bar F144: una intención por edición).
    expect(onChangeLayout).not.toHaveBeenCalled();
    fireEvent.blur(length);
    const layout = onChangeLayout.mock.calls.at(-1)![0];
    expect(layout.walls[0]!.lengthMm).toBe(4000);
  });

  it('rechaza acortar por debajo de un hueco y enseña por qué', () => {
    const withOpening: Project = {
      ...placedProject,
      kitchenLayout: {
        ...placedProject.kitchenLayout!,
        walls: [
          {
            ...placedProject.kitchenLayout!.walls[0]!,
            openings: [
              { id: 'o1', kind: 'window', offsetMm: 2600, widthMm: 300 },
            ],
          },
        ],
      },
    };
    const { onChangeLayout } = setup({ project: withOpening });
    openWallEditor();
    const length = screen.getByTestId('spatial-studio-wall-length');
    fireEvent.change(length, { target: { value: '2000' } });
    fireEvent.blur(length);
    expect(onChangeLayout).not.toHaveBeenCalled();
    expect(
      screen.getByTestId('spatial-studio-env-msg').textContent,
    ).toContain('fuera del muro');
  });

  it('quitar muro descoloca sus muebles y el mensaje enseña el conteo', () => {
    const { onChangeLayout } = setup();
    openWallEditor();
    fireEvent.click(screen.getByTestId('spatial-studio-remove-wall'));
    const layout = onChangeLayout.mock.calls.at(-1)![0];
    expect(layout.walls).toHaveLength(0);
    expect(layout.placements).toHaveLength(0);
    expect(screen.getByTestId('spatial-studio-env-msg').textContent).toMatch(
      /2 muebles quedaron? sin colocar/,
    );
  });

  it('agregar ventana usa defaults en el primer tramo libre', () => {
    const { onChangeLayout } = setup();
    openWallEditor();
    fireEvent.click(screen.getByTestId('spatial-studio-add-opening-window'));
    const layout = onChangeLayout.mock.calls.at(-1)![0];
    const openings = layout.walls[0]!.openings!;
    expect(openings).toHaveLength(1);
    expect(openings[0]!.kind).toBe('window');
    expect(openings[0]!.widthMm).toBe(1200);
    expect(openings[0]!.heightMm).toBe(1200);
    expect(openings[0]!.sillMm).toBe(900);
    expect(openings[0]!.offsetMm).toBe(0);
    // Sin error: el mensaje de ambiente no aparece.
    expect(screen.queryByTestId('spatial-studio-env-msg')).toBeNull();
  });

  it('hueco sin lugar libre no commitea y enseña a resolverlo', () => {
    const tight: Project = {
      ...placedProject,
      kitchenLayout: {
        walls: [
          {
            id: 'w1',
            lengthMm: 1500,
            angleDeg: 0,
            name: 'Muro A',
            openings: [
              { id: 'o1', kind: 'door', offsetMm: 0, widthMm: 800 },
            ],
          },
        ],
        placements: [],
      },
    };
    const { onChangeLayout } = setup({ project: tight });
    openWallEditor();
    // 1500 − 800 (puerta) = 700 < 1200 (ventana) → no cabe.
    fireEvent.click(screen.getByTestId('spatial-studio-add-opening-window'));
    expect(onChangeLayout).not.toHaveBeenCalled();
    expect(screen.getByTestId('spatial-studio-env-msg').textContent).toContain(
      'No queda lugar libre',
    );
  });

  it('toolbar: Ajustar (fit room) y Ocultar muros con estado presionado', () => {
    setup();
    expect(
      screen.getByTestId('spatial-studio-cam-fit-room'),
    ).toBeDefined();
    const toggle = screen.getByTestId('spatial-studio-toggle-hide-walls');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
  });

  it('multi-ambiente: switch re-encuadra, agrega muro sólo en el espacio activo y no mezcla', () => {
    const spy = vi.fn();
    const multiSpaceProject: Project = {
      ...placedProject,
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0, name: 'Muro A' }],
        placements: [],
        activeSpaceId: 'sp-1',
        spaces: [
          {
            id: 'sp-1',
            name: 'Cocina',
            walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0, name: 'Muro A' }],
            placements: [],
          },
          { id: 'sp-2', name: 'Baño', walls: [], placements: [] },
        ],
      },
    };
    function Host() {
      const [proj, setProj] = useState<Project>(multiSpaceProject);
      return (
        <ProjectSpatialStudio
          open
          project={proj}
          modules={[modA]}
          catalog={catalog}
          canEdit
          onClose={vi.fn()}
          onChangeLayout={(next) => {
            spy(next);
            setProj((p) => ({ ...p, kitchenLayout: next }));
          }}
        />
      );
    }
    render(<Host />);

    // Switch a Baño: el ambiente activo cambia y Baño arranca vacío.
    fireEvent.click(screen.getByTestId('spatial-studio-space-tab-sp-2'));
    let layout = spy.mock.calls.at(-1)![0];
    expect(layout.activeSpaceId).toBe('sp-2');
    expect(layout.walls).toHaveLength(0);

    // Agregar muro en Baño: sólo ese espacio gana el muro.
    fireEvent.click(screen.getByTestId('spatial-studio-add-wall'));
    layout = spy.mock.calls.at(-1)![0];
    expect(layout.walls).toHaveLength(1);
    const cocina = layout.spaces!.find((s: { id: string }) => s.id === 'sp-1')!;
    const banio = layout.spaces!.find((s: { id: string }) => s.id === 'sp-2')!;
    expect(cocina.walls).toHaveLength(1);
    expect(cocina.walls[0]!.id).toBe('w1');
    expect(banio.walls).toHaveLength(1);

    // Volver a Cocina: muro original intacto, sin mezclar geometrías.
    fireEvent.click(screen.getByTestId('spatial-studio-space-tab-sp-1'));
    layout = spy.mock.calls.at(-1)![0];
    expect(layout.activeSpaceId).toBe('sp-1');
    expect(layout.walls).toHaveLength(1);
    expect(layout.walls[0]!.id).toBe('w1');
  });
});

// ─── F142 Dock de tableros (#309) ────────────────────────────────────────────

describe('ProjectSpatialStudio — dock de tableros (F142)', () => {
  const projectWithWalls: Project = {
    ...project,
    kitchenLayout: {
      walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
      placements: [],
    },
  };

  function openBoardsTab(): void {
    fireEvent.click(screen.getByTestId('spatial-studio-tab-materials'));
    fireEvent.click(screen.getByTestId('spatial-studio-materials-tab-boards'));
  }

  it('sub-tabs Ambiente|Tableros: default ambiental, Tableros muestra el dock', () => {
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('spatial-studio-tab-materials'));
    expect(screen.getByTestId('spatial-studio-material-palette')).toBeTruthy();
    expect(screen.queryByTestId('board-material-palette')).toBeNull();

    fireEvent.click(screen.getByTestId('spatial-studio-materials-tab-boards'));
    expect(screen.getByTestId('board-material-palette')).toBeTruthy();
    expect(screen.queryByTestId('spatial-studio-material-palette')).toBeNull();
  });

  it('drop de tablero sobre un mueble con selección aplica FRENTE y confirma en el dock', () => {
    const onUpdateItem = vi.fn();
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
        onUpdateItem={onUpdateItem}
      />,
    );
    // Seleccionar el ítem sin colocar y arrastrar el tablero al canvas.
    fireEvent.click(screen.getByTestId('spatial-studio-unplaced-it-a-0'));
    openBoardsTab();
    fireEvent.dragStart(screen.getByTestId('board-palette-card-mat-1'), {
      dataTransfer: { setData: vi.fn(), effectAllowed: '' },
    });
    fireEvent.click(screen.getByTestId('mock-board-drop-hit'));
    expect(onUpdateItem).toHaveBeenCalledTimes(1);
    const updated = onUpdateItem.mock.calls[0]![0] as {
      optionChoices: Record<string, string>;
    };
    expect(updated.optionChoices.FRENTE).toBe('mat-1');
    expect(screen.getByTestId('board-palette-status').textContent).toMatch(
      /Arauco Blanco aplicado a frentes del mueble/,
    );
  });

  it('drag + drop sobre un mueble aplica aunque no haya selección previa', () => {
    const onUpdateItem = vi.fn();
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
        onUpdateItem={onUpdateItem}
      />,
    );
    openBoardsTab();
    fireEvent.dragStart(screen.getByTestId('board-palette-card-mat-1'), {
      dataTransfer: { setData: vi.fn(), effectAllowed: '' },
    });
    fireEvent.click(screen.getByTestId('mock-board-drop-hit'));
    expect(onUpdateItem).toHaveBeenCalledTimes(1);
    const updated = onUpdateItem.mock.calls[0]![0] as {
      optionChoices: Record<string, string>;
    };
    expect(updated.optionChoices.FRENTE).toBe('mat-1');
  });

  it('drop fuera de un mueble se rechaza con mensaje que enseña (anti-leak)', () => {
    const onUpdateItem = vi.fn();
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
        onUpdateItem={onUpdateItem}
      />,
    );
    openBoardsTab();
    fireEvent.dragStart(screen.getByTestId('board-palette-card-mat-1'), {
      dataTransfer: { setData: vi.fn(), effectAllowed: '' },
    });
    fireEvent.click(screen.getByTestId('mock-board-drop-miss'));
    expect(onUpdateItem).not.toHaveBeenCalled();
    expect(screen.getByTestId('board-palette-status').textContent).toMatch(
      /Los tableros se aplican a los muebles/,
    );
  });

  it('scope obra aplica a nivel proyecto (projectLevelChoices) via drop', () => {
    const onUpdateProjectLevelChoice = vi.fn();
    render(
      <ProjectSpatialStudio
        open
        project={projectWithWalls}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
        onUpdateProjectLevelChoice={onUpdateProjectLevelChoice}
      />,
    );
    openBoardsTab();
    fireEvent.change(screen.getByTestId('board-palette-scope'), {
      target: { value: 'project' },
    });
    fireEvent.dragStart(screen.getByTestId('board-palette-card-mat-1'), {
      dataTransfer: { setData: vi.fn(), effectAllowed: '' },
    });
    fireEvent.click(screen.getByTestId('mock-board-drop-hit'));
    expect(onUpdateProjectLevelChoice).toHaveBeenCalledWith('FRENTE', 'mat-1');
  });
});

// ── Eliminar con alcance: sólo del plano vs obra ────────────────────────────

describe('ProjectSpatialStudio — eliminar con alcance', () => {
  function setup(over?: { project?: Project }) {
    const onChangeLayout = vi.fn();
    const onUpdateItem = vi.fn();
    const onRemoveItem = vi.fn();
    const onRestoreItems = vi.fn();
    render(
      <ProjectSpatialStudio
        open
        project={over?.project ?? placedProject}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={onChangeLayout}
        onUpdateItem={onUpdateItem}
        onRemoveItem={onRemoveItem}
        onRestoreItems={onRestoreItems}
      />,
    );
    return { onChangeLayout, onUpdateItem, onRemoveItem, onRestoreItems };
  }

  const chooseProjectScope = () => {
    fireEvent.click(
      screen.getByTestId('studio-delete-option-project').querySelector('input')!,
    );
  };

  it('Delete abre el diálogo de alcance; Cancelar no toca nada', () => {
    const { onChangeLayout, onRemoveItem } = setup();
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.keyDown(window, { key: 'Delete' });
    // ambos alcances disponibles para una selección colocada
    expect(screen.getByTestId('studio-delete-option-plan')).toBeTruthy();
    expect(screen.getByTestId('studio-delete-option-project')).toBeTruthy();
    fireEvent.click(screen.getByTestId('studio-delete-cancel'));
    expect(onRemoveItem).not.toHaveBeenCalled();
    expect(onChangeLayout).not.toHaveBeenCalled();
    // el diálogo se desmonta (animación de cierre del Modal)
    return waitFor(() =>
      expect(screen.queryByTestId('studio-delete-confirm')).toBeNull(),
    );
  });

  it('eliminar del proyecto quita la línea completa (todas las copias)', () => {
    const qtyProject: Project = {
      ...placedProject,
      items: [
        { ...placedProject.items[0]!, quantity: 2 },
        placedProject.items[1]!,
      ],
    };
    const { onRemoveItem } = setup({ project: qtyProject });
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.click(screen.getByTestId('spatial-studio-cmd-delete'));
    chooseProjectScope();
    // la línea se muestra con su cantidad total antes de confirmar
    expect(screen.getByTestId('studio-delete-targets').textContent).toContain(
      '×2',
    );
    fireEvent.click(screen.getByTestId('studio-delete-confirm'));
    expect(onRemoveItem).toHaveBeenCalledTimes(1);
    expect(onRemoveItem).toHaveBeenCalledWith('it-a');
  });

  it('eliminar del proyecto: undo restaura ítems y plano; redo vuelve a eliminar', () => {
    const onRemoveItem = vi.fn();
    const onRestoreItems = vi.fn();
    // Host con estado: replica el store real (remove poda plano, restore
    // re-inserta con el id original) para ejercitar undo/redo de verdad.
    function Host() {
      const [proj, setProj] = useState<Project>(placedProject);
      return (
        <ProjectSpatialStudio
          open
          project={proj}
          modules={[modA]}
          catalog={catalog}
          canEdit
          onClose={vi.fn()}
          onChangeLayout={(next) =>
            setProj((p) => ({ ...p, kitchenLayout: next }))
          }
          onRemoveItem={(itemId) => {
            onRemoveItem(itemId);
            setProj((p) => {
              const items = p.items.filter((i) => i.id !== itemId);
              return {
                ...p,
                items,
                kitchenLayout: p.kitchenLayout
                  ? pruneKitchenLayout(p.kitchenLayout, items)
                  : p.kitchenLayout,
              };
            });
          }}
          onRestoreItems={(items, order) => {
            onRestoreItems(items, order);
            setProj((p) => {
              const known = new Set(p.items.map((i) => i.id));
              const restored = items.filter((it) => !known.has(it.id));
              // mismo contrato que el store: insertar antes del primer
              // sobreviviente posterior en el orden original
              let next = [...p.items];
              for (const it of restored) {
                const idx = order?.indexOf(it.id) ?? -1;
                const successors = new Set(
                  idx >= 0 && order ? order.slice(idx + 1) : [],
                );
                const at = next.findIndex((cur) => successors.has(cur.id));
                next.splice(at >= 0 ? at : next.length, 0, it);
              }
              return { ...p, items: next };
            });
          }}
        />
      );
    }
    render(<Host />);
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.click(screen.getByTestId('spatial-studio-cmd-delete'));
    chooseProjectScope();
    fireEvent.click(screen.getByTestId('studio-delete-confirm'));
    expect(onRemoveItem).toHaveBeenCalledWith('it-a');
    // la fila colocada desaparece con la línea
    expect(screen.queryByTestId('spatial-studio-placed-it-a-0')).toBeNull();

    // undo: la línea vuelve con su id original y su colocación en el plano,
    // y viaja el orden original de la lista para restaurar la posición
    fireEvent.click(screen.getByTestId('spatial-studio-undo'));
    expect(onRestoreItems).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ id: 'it-a' })]),
      ['it-a', 'it-b'],
    );
    expect(screen.getByTestId('spatial-studio-placed-it-a-0')).toBeTruthy();

    // redo: la eliminación se vuelve a aplicar
    fireEvent.click(screen.getByTestId('spatial-studio-redo'));
    expect(onRemoveItem).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('spatial-studio-placed-it-a-0')).toBeNull();

    // undo tras redo: restaura de nuevo y el orden de la lista sigue
    // viajando (la contracara de la contracara conserva itemOrderBefore)
    fireEvent.click(screen.getByTestId('spatial-studio-undo'));
    expect(onRestoreItems).toHaveBeenCalledTimes(2);
    expect(onRestoreItems).toHaveBeenLastCalledWith(
      expect.arrayContaining([expect.objectContaining({ id: 'it-a' })]),
      ['it-a', 'it-b'],
    );
    expect(screen.getByTestId('spatial-studio-placed-it-a-0')).toBeTruthy();
  });

  it('selección sin colocar: sólo ofrece quitar de la obra', () => {
    const unplacedOnly: Project = {
      ...placedProject,
      kitchenLayout: {
        walls: placedProject.kitchenLayout!.walls,
        placements: [placedProject.kitchenLayout!.placements[1]!],
      },
    };
    const { onRemoveItem } = setup({ project: unplacedOnly });
    fireEvent.click(screen.getByTestId('spatial-studio-unplaced-it-a-0'));
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(screen.queryByTestId('studio-delete-option-plan')).toBeNull();
    fireEvent.click(screen.getByTestId('studio-delete-confirm'));
    expect(onRemoveItem).toHaveBeenCalledWith('it-a');
  });

  it('multi-selección elimina las líneas de ambos ítems', () => {
    const { onRemoveItem } = setup();
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-b-0'), {
      ctrlKey: true,
    });
    fireEvent.keyDown(window, { key: 'Delete' });
    chooseProjectScope();
    fireEvent.click(screen.getByTestId('studio-delete-confirm'));
    expect(onRemoveItem).toHaveBeenCalledWith('it-a');
    expect(onRemoveItem).toHaveBeenCalledWith('it-b');
  });

  it('sin onRemoveItem el alcance obra se bloquea y explica por qué', () => {
    render(
      <ProjectSpatialStudio
        open
        project={placedProject}
        modules={[modA]}
        catalog={catalog}
        canEdit
        onClose={vi.fn()}
        onChangeLayout={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('spatial-studio-placed-it-a-0'));
    fireEvent.keyDown(window, { key: 'Delete' });
    const radio = screen
      .getByTestId('studio-delete-option-project')
      .querySelector('input')! as HTMLInputElement;
    expect(radio.disabled).toBe(true);
    expect(screen.getByTestId('studio-delete-option-project').textContent).toContain(
      'La obra no permite quitar muebles de la cotización',
    );
    // el alcance plano (default) sigue disponible
    expect(
      (screen.getByTestId('studio-delete-confirm') as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });
});
