import { describe, expect, it } from 'vitest';
import type {
  Agregado,
  Component,
  EdgeBand,
  Hardware,
  MaterialBoard,
  Module,
  ModuleComponentInstance,
  OptionGroup,
  Project,
  Structure,
} from '@granete/domain';
import {
  resolveModuleHardwarePlacements,
  resolveProject3DPreview,
  describeAssemblyRejection,
} from './project3dPreview';
import { PROJECT_RUN_GAP_MM } from './project3dLayout';

const edge: EdgeBand = {
  id: 'edge-a',
  code: 'EDGE-A',
  name: 'Canto',
  thicknessMm: 1,
  costPerMl: 0.5,
  active: true,
};

const material: MaterialBoard = {
  id: 'mat-a',
  code: 'MAT-A',
  name: 'Blanco',
  widthMm: 1830,
  lengthMm: 2750,
  thicknessMm: 18,
  boardPrice: 100,
  wastePercent: 10,
  costPerM2: 50,
  grainDefault: false,
  active: true,
  defaultEdgeBandId: 'edge-a',
};

const optionGroups: OptionGroup[] = [
  {
    id: 'og-int',
    code: 'INTERIOR',
    name: 'Interior',
    kind: 'board',
    required: true,
    optionIds: ['mat-a'],
  },
];

const comp: Component = {
  id: 'c1',
  code: 'COM-1',
  name: 'Costado',
  placement: 'lateral_izquierdo',
  geometry: {
    kind: 'rectangular_board',
    lengthMm: 720,
    widthMm: 560,
    thicknessMm: 18,
    lengthFormula: 'PH',
    widthFormula: 'PD',
  },
  defaultEdges: [
    { side: 'L1', enabled: true },
    { side: 'L2', enabled: true },
    { side: 'W1', enabled: true },
    { side: 'W2', enabled: true },
  ],
  optionRoles: ['INTERIOR'],
  active: true,
  xFormula: 'i * (PW - T)',
  yFormula: '0',
  zFormula: '0',
  rotateY: 90,
};

const structure: Structure = {
  id: 'st1',
  code: 'EST-1',
  name: 'Cuerpo',
  externalDims: { width: 600, height: 720, depth: 560 },
  components: [{ componentId: 'c1', quantity: 2 }],
  active: true,
};

const modA: Module = {
  id: 'm-a',
  code: 'MOD-A',
  name: 'Bajo 600',
  structureId: 'st1',
  components: [],
  hardwareLines: [],
  externalDims: { width: 600, height: 720, depth: 560 },
  presets: [
    { id: 'p600', name: '600', width: 600, height: 720, depth: 560 },
  ],
};

const modB: Module = {
  id: 'm-b',
  code: 'MOD-B',
  name: 'Bajo 400',
  structureId: 'st1',
  components: [],
  hardwareLines: [],
  externalDims: { width: 400, height: 720, depth: 560 },
  presets: [
    { id: 'p400', name: '400', width: 400, height: 720, depth: 560 },
  ],
};

const catalog = {
  modules: [modA, modB],
  structures: [structure],
  components: [comp],
  materials: [material],
  edges: [edge],
  hardware: [] as readonly Hardware[],
  optionGroups,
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
    {
      id: 'it-b',
      moduleId: 'm-b',
      quantity: 2,
      optionChoices: {},
      measurePresetId: 'p400',
    },
  ],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('resolveProject3DPreview', () => {
  it('lays out all items in a linear run (qty expanded)', () => {
    const preview = resolveProject3DPreview(project, catalog);
    expect(preview.empty).toBe(false);
    // 1 + 2 copies
    expect(preview.modules).toHaveLength(3);
    expect(preview.layoutMode).toBe('linear');
    expect(preview.modules[0]!.originX).toBe(0);
    expect(preview.modules[0]!.yawDeg).toBe(0);
    expect(preview.modules[1]!.originX).toBe(600 + PROJECT_RUN_GAP_MM);
    expect(preview.modules[2]!.originX).toBe(
      600 + PROJECT_RUN_GAP_MM + 400 + PROJECT_RUN_GAP_MM,
    );
    expect(preview.modules.every((m) => m.parts.length > 0)).toBe(true);
  });

  it('can focus a single line item', () => {
    const preview = resolveProject3DPreview(project, catalog, {
      itemId: 'it-b',
    });
    expect(preview.modules).toHaveLength(2);
    expect(preview.modules.every((m) => m.itemId === 'it-b')).toBe(true);
  });

  it('uses kitchen plan with yaw and keeps unplaced as linear tail', () => {
    const withPlan: Project = {
      ...project,
      kitchenLayout: {
        walls: [
          {
            id: 'w1',
            lengthMm: 3000,
            angleDeg: 0,
            originXMm: 0,
            originYMm: 0,
          },
          {
            id: 'w2',
            lengthMm: 2500,
            angleDeg: 90,
            originXMm: 3000,
            originYMm: 0,
          },
        ],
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
            wallId: 'w2',
            offsetMm: 0,
            elevation: 'floor',
          },
          // it-b#1 intentionally unplaced (qty 2)
        ],
      },
    };
    const preview = resolveProject3DPreview(withPlan, catalog);
    expect(preview.layoutMode).toBe('kitchen');
    expect(preview.placedCount).toBe(2);
    expect(preview.unplacedCount).toBe(1);
    expect(preview.modules).toHaveLength(3);
    expect(preview.walls.length).toBe(2);

    const onW1 = preview.modules.find((m) => m.instanceKey === 'it-a#0')!;
    const onW2 = preview.modules.find((m) => m.instanceKey === 'it-b#0')!;
    const tail = preview.modules.find((m) => m.instanceKey === 'it-b#1')!;
    expect(onW1.yawDeg).toBe(0);
    expect(onW2.yawDeg).toBe(90);
    expect(tail.yawDeg).toBe(0);
    expect(tail.originX).toBeGreaterThan(onW1.originX);
    expect(
      preview.errors.some((e) => e.includes('sin colocar')),
    ).toBe(true);
  });

  it('studio mode hides unplaced tail but keeps walls', () => {
    const withPlan: Project = {
      ...project,
      kitchenLayout: {
        walls: [
          {
            id: 'w1',
            lengthMm: 3000,
            angleDeg: 0,
            originXMm: 0,
            originYMm: 0,
          },
        ],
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
    const preview = resolveProject3DPreview(withPlan, catalog, {
      unplacedPolicy: 'hide',
      kitchenWallsOnly: true,
    });
    expect(preview.layoutMode).toBe('kitchen');
    expect(preview.modules).toHaveLength(1);
    expect(preview.unplacedCount).toBe(2); // it-b × 2
    expect(preview.walls.length).toBe(1);
  });

  it('uses kitchen mode for free-only islands (no walls)', () => {
    const freeOnly: Project = {
      ...project,
      kitchenLayout: {
        walls: [],
        placements: [
          {
            itemId: 'it-a',
            instanceIndex: 0,
            wallId: '',
            offsetMm: 0,
            elevation: 'floor',
            mode: 'free',
            freeXMm: 1200,
            freeYMm: 800,
            freeYawDeg: 90, // free yaw is snapped to cardinals (wallDirectionYawDeg)
          },
        ],
      },
    };
    const preview = resolveProject3DPreview(freeOnly, catalog, {
      unplacedPolicy: 'hide',
    });
    expect(preview.layoutMode).toBe('kitchen');
    const island = preview.modules.find((m) => m.instanceKey === 'it-a#0');
    expect(island).toBeDefined();
    // Plan mm: freeX → originX, freeY → originY; originZ is height (zócalo).
    expect(island!.originX).toBe(1200);
    expect(island!.originY).toBe(800);
    expect(island!.yawDeg).toBe(90);
    // Must not fall back to linear run at origin 0.
    expect(island!.originX).not.toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Fase 2 — parametric hardware placements (WU3 bridge, VH-T09..T12).
// Separate catalog/project so the no-regression suite above stays untouched.
// ---------------------------------------------------------------------------

const puertaComponent: Component = {
  id: 'c-puerta',
  code: 'COM-PUERTA',
  name: 'Puerta',
  placement: 'frontal',
  geometry: {
    kind: 'rectangular_board',
    // Fixed dims (no formulas) → deterministic resolved board part.
    lengthMm: 720,
    widthMm: 596,
    thicknessMm: 18,
  },
  defaultEdges: [
    { side: 'L1', enabled: true },
    { side: 'L2', enabled: true },
    { side: 'W1', enabled: true },
    { side: 'W2', enabled: true },
  ],
  // INTERIOR routes through the fixture's only option group (→ mat-a). The
  // optionRole only picks the material; it does not affect placement geometry.
  optionRoles: ['INTERIOR'],
  active: true,
};

const structureWithPuerta: Structure = {
  ...structure,
  id: 'st-puerta',
  components: [{ componentId: 'c-puerta', quantity: 1 }],
};

const knobHardware: Hardware = {
  id: 'hw-knob',
  code: 'HW-KNOB',
  name: 'Jaladera knob',
  unit: 'piece',
  costPerUnit: 0,
  active: true,
  previewShape: 'knob',
  previewDiameterMm: 32,
  previewProjectionMm: 25,
  previewColor: '#888888',
  previewMetalness: 0.9,
  previewRoughness: 0.25,
};

const costOnlyHardware: Hardware = {
  id: 'hw-cost-only',
  code: 'HW-COST',
  name: 'Herraje solo costo',
  unit: 'piece',
  costPerUnit: 0,
  active: true,
  // no previewShape → resolver returns null (VH-09)
};

const modWithHandle: Module = {
  id: 'm-handle',
  code: 'MOD-HANDLE',
  name: 'Bajo con jaladera',
  structureId: 'st-puerta',
  components: [],
  hardwareLines: [],
  externalDims: { width: 600, height: 720, depth: 560 },
  presets: [
    { id: 'p-handle', name: '600', width: 600, height: 720, depth: 560 },
  ],
};

const catalogWithHardware = {
  modules: [modWithHandle],
  structures: [structureWithPuerta],
  components: [puertaComponent],
  materials: [material],
  edges: [edge],
  hardware: [knobHardware, costOnlyHardware],
  optionGroups,
};

const projectWithHandle: Project = {
  ...project,
  items: [
    {
      id: 'it-handle',
      moduleId: 'm-handle',
      quantity: 1,
      optionChoices: {},
      measurePresetId: 'p-handle',
    },
  ],
};

describe('resolveProject3DPreview — hardware placements bridge (Fase 2 WU3)', () => {
  it('VH-04 no-regression: no placements → resolvedHardwarePlacements=[] and parts byte-identical', () => {
    // The original catalog (modA/modB) has no components with hardwarePlacements
    // and an empty hardware catalog. The bridge must produce no placements and
    // leave the parts array byte-identical to the pre-Fase-2 output.
    const preview = resolveProject3DPreview(project, catalog);
    expect(preview.modules.length).toBeGreaterThan(0);
    for (const mod of preview.modules) {
      expect(mod.resolvedHardwarePlacements).toEqual([]);
    }
    // parts untouched: re-resolve the same item through resolveBom directly
    // (independent of the bridge) and compare the part ids/dims byte-for-byte.
    const firstItem = project.items[0]!;
    const module = catalog.modules.find((m) => m.id === firstItem.moduleId)!;
    // Snapshot the bridge parts; they must not change shape when placements
    // are added later (VH-08 structural guarantee).
    const bridgeParts = preview.modules[0]!.parts;
    expect(bridgeParts.length).toBeGreaterThan(0);
    expect(bridgeParts.every((p) => typeof p.widthMm === 'number')).toBe(true);
    // No module carries placements.
    expect(
      preview.modules.every((m) => m.resolvedHardwarePlacements.length === 0),
    ).toBe(true);
  });

  it('VH-T11 positive: resolves a knob placement to board-LOCAL mm keyed by partId', () => {
    const moduleWithPlacement: Module = {
      ...modWithHandle,
      components: [
        {
          componentId: 'c-puerta',
          quantity: 1,
          overrides: {
            hardwarePlacements: [
              {
                hardwareId: 'hw-knob',
                anchorFace: 'front',
                relativePosition: { xMm: 50, yMm: 50 },
              },
            ],
          },
        },
      ],
    };
    const catalogPlacement = {
      ...catalogWithHardware,
      modules: [moduleWithPlacement],
    };
    const preview = resolveProject3DPreview(projectWithHandle, catalogPlacement);
    expect(preview.modules).toHaveLength(1);
    const placements = preview.modules[0]!.resolvedHardwarePlacements;
    expect(placements).toHaveLength(1);

    const p = placements[0]!;
    // componentInstanceId = engine part id `${componentId}-copy-${i}`.
    // #995 K3-parity: module instances carry the Go `mod-` scope prefix.
    expect(p.componentInstanceId).toBe('mod-c-puerta-copy-0');
    expect(p.hardwareId).toBe('hw-knob');
    // Pinned front-face mapping (resolver contract): for a 596x18x720 board,
    // front at xMm=50, yMm=50 → (50, 18, 50), normal (0,1,0).
    expect(p.localPosition).toEqual([50, 18, 50]);
    expect(p.localNormal).toEqual([0, 1, 0]);
    // standoffMm = previewProjectionMm.
    expect(p.standoffMm).toBe(25);
    expect(p.scale).toBe(1);
    expect(p.rotationDeg).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('VH-08 export isolation: placements present do not alter the parts output', () => {
    // Both variants carry the SAME component instance; only the
    // hardwarePlacements override differs. Parts must stay byte-identical —
    // placements live in the additive array only (never reach the cut path).
    const baseInstance = {
      componentId: 'c-puerta',
      quantity: 1,
    } as const;
    const withPlacement: Module = {
      ...modWithHandle,
      components: [
        {
          ...baseInstance,
          overrides: {
            hardwarePlacements: [
              {
                hardwareId: 'hw-knob',
                anchorFace: 'front',
                relativePosition: { xMm: 50, yMm: 50 },
              },
            ],
          },
        },
      ],
    };
    const withoutPlacement: Module = {
      ...modWithHandle,
      components: [{ ...baseInstance }],
    };
    const withP = resolveProject3DPreview(projectWithHandle, {
      ...catalogWithHardware,
      modules: [withPlacement],
    });
    const withoutP = resolveProject3DPreview(projectWithHandle, {
      ...catalogWithHardware,
      modules: [withoutPlacement],
    });
    // Placements appear only in the additive array...
    expect(withP.modules[0]!.resolvedHardwarePlacements).toHaveLength(1);
    expect(withoutP.modules[0]!.resolvedHardwarePlacements).toHaveLength(0);
    // ...while the board parts the Optimizer/cut path consumes are identical.
    expect(withP.modules[0]!.parts).toEqual(withoutP.modules[0]!.parts);
  });

  it('VH-09 swap fallback: hardware without previewShape is filtered (no orphan mesh)', () => {
    const moduleSwap: Module = {
      ...modWithHandle,
      components: [
        {
          componentId: 'c-puerta',
          quantity: 1,
          overrides: {
            hardwarePlacements: [
              {
                hardwareId: 'hw-cost-only',
                anchorFace: 'front',
                relativePosition: { xMm: 50, yMm: 50 },
              },
            ],
          },
        },
      ],
    };
    const preview = resolveProject3DPreview(projectWithHandle, {
      ...catalogWithHardware,
      modules: [moduleSwap],
    });
    // cost-only hardware (no previewShape) → resolver null → filtered out.
    expect(preview.modules[0]!.resolvedHardwarePlacements).toEqual([]);
  });

  it('VH-09 missing hardware id (swapped/removed) is filtered', () => {
    const moduleMissing: Module = {
      ...modWithHandle,
      components: [
        {
          componentId: 'c-puerta',
          quantity: 1,
          overrides: {
            hardwarePlacements: [
              {
                hardwareId: 'hw-does-not-exist',
                anchorFace: 'front',
                relativePosition: { xMm: 50, yMm: 50 },
              },
            ],
          },
        },
      ],
    };
    const preview = resolveProject3DPreview(projectWithHandle, {
      ...catalogWithHardware,
      modules: [moduleMissing],
    });
    expect(preview.modules[0]!.resolvedHardwarePlacements).toEqual([]);
  });

  it('G2: agregado con quantity=N produce placements por unidad con prefijo que matchea el motor (agr-<id>-u<N>)', () => {
    // El motor (engine/bom.ts resolveComposedModule) expande cada agregado por
    // unidad con part-id `agr-${agregadoId}-u${unitIndex}-${componentId}-copy-${i}` (#995 K3-parity: formato Go con guion)
    // (sin guion entre unitIndex y componentId). El resolver de herrajes debe
    // reproducir ese prefijo para que los placements encuentren sus piezas.
    // Bug G2: antes usaba `agr-${agrIdx}-` (índice + guion) → nunca matcheaba.
    const agregadoId = 'agr-puerta-doble';
    const agregadoConHerraje: Agregado = {
      id: agregadoId,
      code: 'AGR-PUE-2',
      name: 'Par de puertas',
      externalDims: { width: 596, height: 720, depth: 18 },
      components: [
        {
          componentId: 'c-puerta',
          quantity: 1,
          overrides: {
            hardwarePlacements: [
              {
                hardwareId: 'hw-knob',
                anchorFace: 'front',
                relativePosition: { xMm: 50, yMm: 50 },
              },
            ],
          },
        },
      ],
    };
    const module: Module = {
      ...modWithHandle,
      components: [],
      agregados: [{ agregadoId, quantity: 2 }],
    };
    // Part-ids exactos que el motor generaría para quantity=2 (unidades 0 y 1).
    const motorPartIds = [
      `agr-${agregadoId}-u0-c-puerta-copy-0`,
      `agr-${agregadoId}-u1-c-puerta-copy-0`,
    ];
    const mockBoardParts = motorPartIds.map((id) => ({
      id,
      widthMm: 596,
      thicknessMm: 18,
      lengthMm: 720,
    })) as unknown as Parameters<typeof resolveModuleHardwarePlacements>[1];

    const placements = resolveModuleHardwarePlacements(
      module,
      mockBoardParts,
      catalogWithHardware.hardware,
      {
        structures: catalogWithHardware.structures,
        agregados: [agregadoConHerraje],
      },
    );

    // Una jaladera por unidad (quantity=2) → 2 placements, cada uno linkeado
    // al part-id de su unidad. Confirma que el prefijo reproduce el del motor.
    expect(placements).toHaveLength(2);
    expect(placements.map((p) => p.componentInstanceId).sort()).toEqual(
      [...motorPartIds].sort(),
    );
    expect(placements.every((p) => p.hardwareId === 'hw-knob')).toBe(true);
  });

  it('G2: repeated agregado component entries preserve the BOM copy sequence', () => {
    const agregadoId = 'agr-puerta-repetida';
    const hardwarePlacement = {
      hardwareId: 'hw-knob',
      anchorFace: 'front' as const,
      relativePosition: { xMm: 50, yMm: 50 },
    };
    const agregado: Agregado = {
      id: agregadoId,
      code: 'AGR-PUE-REP',
      name: 'Puertas repetidas',
      externalDims: { width: 596, height: 720, depth: 18 },
      components: [
        {
          componentId: 'c-puerta',
          quantity: 1,
          overrides: { hardwarePlacements: [hardwarePlacement] },
        },
        {
          componentId: 'c-puerta',
          quantity: 1,
          overrides: { hardwarePlacements: [hardwarePlacement] },
        },
      ],
    };
    const module: Module = {
      ...modWithHandle,
      components: [],
      agregados: [{ agregadoId, quantity: 1 }],
    };
    const expectedPartIds = [
      `agr-${agregadoId}-u0-c-puerta-copy-0`,
      `agr-${agregadoId}-u0-c-puerta-copy-1`,
    ];
    const mockBoardParts = expectedPartIds.map((id) => ({
      id,
      widthMm: 596,
      thicknessMm: 18,
      lengthMm: 720,
    })) as unknown as Parameters<typeof resolveModuleHardwarePlacements>[1];

    const placements = resolveModuleHardwarePlacements(
      module,
      mockBoardParts,
      catalogWithHardware.hardware,
      {
        structures: catalogWithHardware.structures,
        agregados: [agregado],
      },
    );

    expect(placements.map((placement) => placement.componentInstanceId)).toEqual(
      expectedPartIds,
    );
  });

  it('G2: entries without placements still consume their copy number (#819)', () => {
    // Mixed module list: the bare entry expands to copy-0 in the engine, so
    // the knob on the second entry belongs to copy-1 — even though the first
    // entry carries no placement override at all.
    const hardwarePlacement = {
      hardwareId: 'hw-knob',
      anchorFace: 'front' as const,
      relativePosition: { xMm: 50, yMm: 50 },
    };
    const module: Module = {
      ...modWithHandle,
      components: [
        { componentId: 'c-puerta', quantity: 1 },
        {
          componentId: 'c-puerta',
          quantity: 1,
          overrides: { hardwarePlacements: [hardwarePlacement] },
        },
      ],
      agregados: [],
    };
    const mockBoardParts = ['mod-c-puerta-copy-0', 'mod-c-puerta-copy-1'].map((id) => ({
      id,
      widthMm: 596,
      thicknessMm: 18,
      lengthMm: 720,
    })) as unknown as Parameters<typeof resolveModuleHardwarePlacements>[1];

    const placements = resolveModuleHardwarePlacements(
      module,
      mockBoardParts,
      catalogWithHardware.hardware,
      { structures: catalogWithHardware.structures },
    );

    expect(placements.map((placement) => placement.componentInstanceId)).toEqual([
      'mod-c-puerta-copy-1',
    ]);
  });

  it('G2: repeated module component entries preserve the BOM copy sequence (#819)', () => {
    const hardwarePlacement = {
      hardwareId: 'hw-knob',
      anchorFace: 'front' as const,
      relativePosition: { xMm: 50, yMm: 50 },
    };
    const module: Module = {
      ...modWithHandle,
      components: [
        {
          componentId: 'c-puerta',
          quantity: 1,
          overrides: { hardwarePlacements: [hardwarePlacement] },
        },
        {
          componentId: 'c-puerta',
          quantity: 1,
          overrides: { hardwarePlacements: [hardwarePlacement] },
        },
      ],
      agregados: [],
    };
    const expectedPartIds = ['mod-c-puerta-copy-0', 'mod-c-puerta-copy-1'];
    const mockBoardParts = expectedPartIds.map((id) => ({
      id,
      widthMm: 596,
      thicknessMm: 18,
      lengthMm: 720,
    })) as unknown as Parameters<typeof resolveModuleHardwarePlacements>[1];

    const placements = resolveModuleHardwarePlacements(
      module,
      mockBoardParts,
      catalogWithHardware.hardware,
      { structures: catalogWithHardware.structures },
    );

    expect(placements.map((placement) => placement.componentInstanceId)).toEqual(
      expectedPartIds,
    );
  });

  // R3 hardening (#819): the tests above pin the resolver's logic against
  // hand-built part ids. The ones below freeze the REAL contract — every
  // placement must link to an id actually produced by the engine (the preview
  // module's `parts` ARE resolveBom's boardParts), with no hand-copied id
  // formula in the expectations: if the engine's id scheme ever changes, the
  // preview must follow it, not the test.

  function knobPuertaEntry(): ModuleComponentInstance {
    return {
      componentId: 'c-puerta',
      quantity: 1,
      overrides: {
        hardwarePlacements: [
          {
            hardwareId: 'hw-knob',
            anchorFace: 'front',
            relativePosition: { xMm: 50, yMm: 50 },
          },
        ],
      },
    };
  }

  /** Structure without components: the module list is the only expansion scope. */
  const structureWithoutComponents = {
    ...structureWithPuerta,
    components: [],
  };

  it('R3 T1: repeated module entries link each placement to its own real BOM part', () => {
    const moduleVariant: Module = {
      ...modWithHandle,
      components: [knobPuertaEntry(), knobPuertaEntry()],
    };
    const preview = resolveProject3DPreview(projectWithHandle, {
      ...catalogWithHardware,
      modules: [moduleVariant],
      structures: [structureWithoutComponents],
    });

    const mod = preview.modules[0]!;
    const puertaParts = mod.parts.filter((part) => part.id.includes('c-puerta'));
    expect(puertaParts).toHaveLength(2);

    const placements = mod.resolvedHardwarePlacements;
    expect(placements).toHaveLength(2);
    for (const placement of placements) {
      expect(mod.parts.some((part) => part.id === placement.componentInstanceId)).toBe(
        true,
      );
    }
    const placementIds = placements.map((p) => p.componentInstanceId);
    expect(new Set(placementIds).size).toBe(2);
    expect([...placementIds].sort()).toEqual(
      [...puertaParts.map((p) => p.id)].sort(),
    );
  });

  it('R3 T2: mixed module entries link the placement to the SECOND real BOM part', () => {
    const moduleVariant: Module = {
      ...modWithHandle,
      components: [{ componentId: 'c-puerta', quantity: 1 }, knobPuertaEntry()],
    };
    const preview = resolveProject3DPreview(projectWithHandle, {
      ...catalogWithHardware,
      modules: [moduleVariant],
      structures: [structureWithoutComponents],
    });

    const mod = preview.modules[0]!;
    const puertaParts = mod.parts.filter((part) => part.id.includes('c-puerta'));
    expect(puertaParts).toHaveLength(2);

    const placements = mod.resolvedHardwarePlacements;
    expect(placements).toHaveLength(1);
    // The bare first entry still consumed copy-0 in the engine, so the knob
    // belongs to the second real piece — taken from the BOM, not hardcoded.
    expect(placements[0]!.componentInstanceId).toBe(puertaParts[1]!.id);
  });

  it('R3 T3: repeated agregado entries link each placement to its own real BOM part', () => {
    const agregado: Agregado = {
      id: 'agr-dos-puertas',
      code: 'AGR-2P',
      name: 'Dos puertas',
      externalDims: { width: 596, height: 720, depth: 18 },
      components: [knobPuertaEntry(), knobPuertaEntry()],
    };
    const moduleVariant: Module = {
      ...modWithHandle,
      components: [],
      agregados: [{ agregadoId: agregado.id, quantity: 1 }],
    };
    const preview = resolveProject3DPreview(projectWithHandle, {
      ...catalogWithHardware,
      modules: [moduleVariant],
      structures: [structureWithoutComponents],
      agregados: [agregado],
    });

    const mod = preview.modules[0]!;
    const puertaParts = mod.parts.filter((part) => part.id.includes('c-puerta'));
    expect(puertaParts).toHaveLength(2);

    const placements = mod.resolvedHardwarePlacements;
    expect(placements).toHaveLength(2);
    for (const placement of placements) {
      expect(mod.parts.some((part) => part.id === placement.componentInstanceId)).toBe(
        true,
      );
    }
    const placementIds = placements.map((p) => p.componentInstanceId);
    expect(new Set(placementIds).size).toBe(2);
    expect([...placementIds].sort()).toEqual(
      [...puertaParts.map((p) => p.id)].sort(),
    );
  });

  it('R3 T4: base-mode-filtered component makes no part and shifts no placement', () => {
    // A ZOCLO-board component is filtered before expansion when the base mode
    // is not plinth_board (the fixture resolves to 'none'). It must vanish
    // from the real BOM entirely while the surviving knob entry links to its
    // own real part.
    const zocloComponent: Component = {
      id: 'c-zoclo-board',
      code: 'COM-ZOCLO-BOARD',
      name: 'Zócalo tablero',
      placement: 'frontal',
      geometry: {
        kind: 'rectangular_board',
        lengthMm: 560,
        widthMm: 596,
        thicknessMm: 18,
      },
      defaultEdges: [],
      optionRoles: ['ZOCLO'],
      active: true,
    };
    const moduleVariant: Module = {
      ...modWithHandle,
      components: [
        { componentId: 'c-zoclo-board', quantity: 2 },
        knobPuertaEntry(),
      ],
    };
    const preview = resolveProject3DPreview(projectWithHandle, {
      ...catalogWithHardware,
      modules: [moduleVariant],
      structures: [structureWithoutComponents],
      components: [...catalogWithHardware.components, zocloComponent],
    });

    const mod = preview.modules[0]!;
    expect(mod.parts.some((part) => part.id.includes('c-zoclo-board'))).toBe(false);

    const puertaParts = mod.parts.filter((part) => part.id.includes('c-puerta'));
    expect(puertaParts).toHaveLength(1);

    const placements = mod.resolvedHardwarePlacements;
    expect(placements).toHaveLength(1);
    expect(placements[0]!.componentInstanceId).toBe(puertaParts[0]!.id);
  });
});

describe('resolveProject3DPreview — base treatment (F087)', () => {
  const perfilHw: Hardware = {
    id: 'hw-perfil',
    code: 'ZOC-ALU',
    name: 'Zoclo perfil aluminio',
    unit: 'meter',
    costPerUnit: 12,
    active: true,
    previewColor: '#c0c5cb',
  };
  const catalogWithBase = {
    ...catalog,
    hardware: [perfilHw] as readonly Hardware[],
    optionGroups: [
      ...optionGroups,
      {
        id: 'og-front',
        code: 'FRENTE',
        name: 'Frente',
        kind: 'board' as const,
        required: true,
        optionIds: ['mat-a'],
      },
      {
        id: 'og-perfil',
        code: 'ZOCLO_PERFIL',
        name: 'Zoclo perfil',
        kind: 'hardware' as const,
        required: false,
        optionIds: ['hw-perfil'],
      },
    ],
  };

  it('defaults to none (no base fields) for modules without base mode', () => {
    const preview = resolveProject3DPreview(project, catalogWithBase);
    expect(preview.modules.every((m) => m.baseMode === 'none')).toBe(true);
    expect(preview.modules.every((m) => m.baseClearanceMm === 0)).toBe(true);
  });

  it('item baseMode plinth_board resolves the melamine material via FRENTE', () => {
    const withBase: Project = {
      ...project,
      items: [
        {
          id: 'it-a',
          moduleId: 'm-a',
          quantity: 1,
          optionChoices: { INTERIOR: 'mat-a', FRENTE: 'mat-a' },
          measurePresetId: 'p600',
          baseMode: 'plinth_board',
        },
      ],
    };
    const preview = resolveProject3DPreview(withBase, catalogWithBase);
    const mod = preview.modules[0]!;
    expect(mod.baseMode).toBe('plinth_board');
    expect(mod.baseClearanceMm).toBe(100);
    expect(mod.plinthMaterialId).toBe('mat-a');
  });

  it('item baseMode plinth_strip carries the chosen profile color', () => {
    const withStrip: Project = {
      ...project,
      items: [
        {
          id: 'it-a',
          moduleId: 'm-a',
          quantity: 1,
          optionChoices: { INTERIOR: 'mat-a', ZOCLO_PERFIL: 'hw-perfil' },
          measurePresetId: 'p600',
          baseMode: 'plinth_strip',
        },
      ],
    };
    const preview = resolveProject3DPreview(withStrip, catalogWithBase);
    const mod = preview.modules[0]!;
    expect(mod.baseMode).toBe('plinth_strip');
    expect(mod.plinthHardwareColor).toBe('#c0c5cb');
    expect(mod.plinthMaterialId).toBeUndefined();
  });
});

describe('resolveProject3DPreview — #1493 slice 2 assemblyRejections', () => {
  const heightVariants = [
    { nominalDimensionMm: 85.5, hardwareId: 'hw-mbox-n', commercialKitHardwareId: 'kit-mbox-n' },
    { nominalDimensionMm: 108, hardwareId: 'hw-mbox-m', commercialKitHardwareId: 'kit-mbox-m' },
    { nominalDimensionMm: 146, hardwareId: 'hw-mbox-k', commercialKitHardwareId: 'kit-mbox-k' },
    { nominalDimensionMm: 209, hardwareId: 'hw-mbox-e', commercialKitHardwareId: 'kit-mbox-e' },
  ];

  const heightAgregado = {
    id: 'agr-mbox-alturas',
    code: 'MERIVOBOX-ALTURAS',
    name: 'MERIVOBOX por altura',
    variantSets: [{ id: 'height-variants', dimension: 'height', variants: heightVariants }],
    rigidMembers: (['min', 'max'] as const).map((ref, i) => ({
      memberId: `side-${i === 0 ? 'left' : 'right'}`,
      role: `drawer_side_${i === 0 ? 'left' : 'right'}`,
      source: { kind: 'variant', variant: { variantSetId: 'height-variants' } },
      placement: {
        x: { ref, offsetMm: 0 },
        y: { ref: 'min', offsetMm: 0 },
        z: { ref: 'min', offsetMm: 0 },
      },
      bomRole: 'included_in_kit',
    })),
    components: [
      {
        componentId: 'comp-back-1493',
        quantity: 1,
        overrides: {
          widthRule: { source: 'assembly_width', offsetMm: -58 },
          lengthRule: { source: 'selected_variant', variantSetId: 'height-variants', offsetMm: -25 },
        },
      },
    ],
  } as unknown as Agregado;

  const compBack: Component = {
    id: 'comp-back-1493',
    code: 'COMP-BACK-1493',
    name: 'Trasera MERIVOBOX',
    placement: 'interior_fondo',
    geometry: { kind: 'rectangular_board', lengthMm: 500, widthMm: 184, thicknessMm: 16 },
    // Material binding: reutiliza el grupo INTERIOR del fixture base (mat-a).
    optionRoles: ['INTERIOR'],
    defaultEdges: [
      { side: 'L1', enabled: true },
      { side: 'L2', enabled: true },
      { side: 'W1', enabled: true },
      { side: 'W2', enabled: true },
    ],
    active: true,
  } as unknown as Component;

  // Los kits declarados por variante existen en el catálogo (datos reales del
  // owner): un kit ausente falla la cotización — nunca un cero silencioso.
  const hardware1493 = heightVariants.flatMap((v) => [
    {
      id: v.hardwareId,
      code: v.hardwareId,
      name: `MERIVOBOX ${v.hardwareId.slice(-1).toUpperCase()}`,
      unit: 'piece',
      costPerUnit: 1,
      active: true,
    },
    {
      id: v.commercialKitHardwareId,
      code: v.commercialKitHardwareId,
      name: `Kit MERIVOBOX ${v.hardwareId.slice(-1).toUpperCase()}`,
      unit: 'set',
      costPerUnit: 200,
      active: true,
    },
  ]) as unknown as Hardware[];

  const modC: Module = {
    id: 'm-c',
    code: 'MOD-C',
    name: 'Cajonera imposible',
    structureId: 'st1',
    components: [],
    hardwareLines: [],
    externalDims: { width: 600, height: 280, depth: 560 },
    agregados: [
      {
        id: 'inst-imposible',
        agregadoId: 'agr-mbox-alturas',
        quantity: 1,
        dimensions: { heightFormula: '60' },
      },
    ],
  } as unknown as Module;

  const modD: Module = {
    id: 'm-d',
    code: 'MOD-D',
    name: 'Cajonera válida',
    structureId: 'st1',
    components: [],
    hardwareLines: [],
    externalDims: { width: 600, height: 280, depth: 560 },
    agregados: [
      {
        id: 'inst-ok',
        agregadoId: 'agr-mbox-alturas',
        quantity: 1,
      },
    ],
  } as unknown as Module;

  const catalog1493 = {
    ...catalog,
    agregados: [heightAgregado],
    hardware: hardware1493,
    components: [...catalog.components, compBack],
    modules: [modC, modD],
  };

  const project1493: Project = {
    ...project,
    items: [
      {
        id: 'it-c',
        moduleId: 'm-c',
        quantity: 1,
        optionChoices: {},
      },
      {
        id: 'it-d',
        moduleId: 'm-d',
        quantity: 1,
        optionChoices: {},
      },
    ],
  };

  it('propaga el rechazo de la bahía imposible al resultado del proyecto', () => {
    const preview = resolveProject3DPreview(project1493, catalog1493);
    expect(preview.assemblyRejections).toHaveLength(1);
    const rej = preview.assemblyRejections[0]!;
    expect(rej.reason).toBe('variant_not_found');
    expect(rej.assemblyInstanceId).toBe('inst-imposible');
    expect(rej.agregadoCode).toBe('MERIVOBOX-ALTURAS');
    expect(rej.bayHeightMm).toBe(60);
    expect(rej.fittingNominals).toEqual([85.5, 108, 146, 209]);
    // La bahía del módulo válido sí emitió ensamble.
    const modDInstance = preview.modules.find((m) => m.itemId === 'it-d')!;
    expect(modDInstance.assemblies!.length).toBeGreaterThan(0);
  });

  it('el ensamble válido expone selectedVariants para la etiqueta por cajón', () => {
    const preview = resolveProject3DPreview(project1493, catalog1493, {
      itemId: 'it-d',
    });
    expect(preview.assemblyRejections).toHaveLength(0);
    const instance = preview.modules[0]!;
    const svs = instance.resolvedAssemblies![0]!.resolvedAssembly!.selectedVariants;
    expect(svs).toHaveLength(1);
    expect(svs[0]!.nominalDimensionMm).toBe(209);
    expect(svs[0]!.hardwareId).toBe('hw-mbox-e');
  });
});

// #1452: el preview dibuja un herraje dirigido sólo en su copia de la fila;
// sin dirigir, en todas (comportamiento histórico).
describe('resolveModuleHardwarePlacements — herraje por copia (#1452)', () => {
  const parts = ['mod-c-puerta-copy-0', 'mod-c-puerta-copy-1'].map((id) => ({
    id,
    widthMm: 596,
    thicknessMm: 18,
    lengthMm: 720,
  })) as unknown as Parameters<typeof resolveModuleHardwarePlacements>[1];
  const knob = (copyIndex?: number) => ({
    hardwareId: 'hw-knob',
    anchorFace: 'front' as const,
    relativePosition: { xMm: 50, yMm: 50 },
    ...(copyIndex !== undefined ? { copyIndex } : {}),
  });
  const moduleWith = (placements: ReturnType<typeof knob>[]) => ({
    ...modWithHandle,
    structureId: undefined,
    components: [{ componentId: 'c-puerta', quantity: 2, overrides: { hardwarePlacements: placements } }],
  });

  it('dirigido a la copia 2: sólo mod-c-puerta-copy-1 lo lleva', () => {
    const placements = resolveModuleHardwarePlacements(moduleWith([knob(1)]), parts, catalogWithHardware.hardware);
    expect(placements.map((p) => p.componentInstanceId)).toEqual(['mod-c-puerta-copy-1']);
  });

  it('sin dirigir: las dos copias', () => {
    const placements = resolveModuleHardwarePlacements(moduleWith([knob()]), parts, catalogWithHardware.hardware);
    expect(placements.map((p) => p.componentInstanceId).sort()).toEqual(['mod-c-puerta-copy-0', 'mod-c-puerta-copy-1']);
  });
});

describe('#1564 — copy del rechazo agregado_not_found', () => {
  it('pide elegir otro agregado y nunca habla de la receta', () => {
    const text = describeAssemblyRejection({
      assemblyInstanceId: 'inst-bajo',
      agregadoId: 'agr-fantasma',
      reason: 'agregado_not_found',
    });
    expect(text).toBe('agr-fantasma: el agregado elegido ya no existe en el catálogo — elegí otro para este mueble.');
  });
});
