import { describe, expect, it } from 'vitest';
import type { FurnitureParameter, Module, OptionGroup } from '@granete/domain';
import {
  boardFinishPickerGroupsForModule,
  defaultOptionChoicesForModule,
  draftToModule,
  edgesFromFlags,
  emptyModuleDraft,
  filterModulesByQuery,
  flattenCategoriesForSelect,
  flagsFromEdges,
  findModuleCodeConflict,
  formatModuleMoney,
  instanceOverridesSummary,
  isModuleDraft,
  mergeBoardOverridesIntoDraft,
  moduleCompositionKey,
  nextGridEnterTarget,
  modulePartGridInputId,
  moduleToDraft,
  moduleToDuplicateDraft,
  patchInstanceOverrides,
  optionGroupsForBoardParts,
  optionGroupsForHardware,
  usedOptionRolesForModule,
  SEED_MODULE_CODES,
  suggestPartCode,
  validateModuleCode,
} from './moduleHelpers';

const groups: OptionGroup[] = [
  {
    id: 'g1',
    code: 'INTERIOR',
    name: 'Interior',
    kind: 'board',
    required: true,
    optionIds: ['mat-a', 'mat-b'],
  },
  {
    id: 'g2',
    code: 'FRENTE',
    name: 'Frente',
    kind: 'board',
    required: true,
    optionIds: ['mat-c'],
  },
  {
    id: 'g3',
    code: 'BISAGRA',
    name: 'Bisagra',
    kind: 'hardware',
    required: true,
    optionIds: ['hw-1'],
  },
  {
    id: 'g4',
    code: 'EDGE-DEF',
    name: 'Canto',
    kind: 'edge',
    required: false,
    optionIds: ['e1'],
  },
];

const modules: Module[] = [
  {
    id: 'm1',
    code: 'MOD-GAB-01',
    name: 'Gabinete',
    hardwareLines: [
      { id: 'h1', quantity: 2, optionRole: 'BISAGRA' },
      {
        id: 'h2',
        quantity: 1,
        optionRole: 'FIXED',
        hardwareId: 'hw-fixed',
      },
    ],
  },
];

describe('optionGroupsForBoardParts / optionGroupsForHardware', () => {
  it('board picker shows only board and edge groups', () => {
    const roles = optionGroupsForBoardParts(groups).map((g) => g.code);
    expect(roles).toEqual(['INTERIOR', 'FRENTE', 'EDGE-DEF']);
    expect(roles).not.toContain('BISAGRA');
  });

  it('hardware picker shows only hardware groups', () => {
    const roles = optionGroupsForHardware(groups).map((g) => g.code);
    expect(roles).toEqual(['BISAGRA']);
    expect(roles).not.toContain('INTERIOR');
  });
});

describe('validateModuleCode', () => {
  it('requires non-empty code', () => {
    expect(validateModuleCode('  ', modules)).toBe('El código es obligatorio.');
  });

  it('detects duplicate codes case-insensitively', () => {
    expect(validateModuleCode('mod-gab-01', modules)).toMatch(/Ya existe/);
    expect(findModuleCodeConflict('MOD-GAB-01', modules)?.id).toBe('m1');
  });

  it('allows same code when excluding self', () => {
    expect(validateModuleCode('MOD-GAB-01', modules, 'm1')).toBeNull();
  });

  it('allows new unique codes', () => {
    expect(validateModuleCode('MOD-NEW-01', modules)).toBeNull();
  });
});

describe('edges / draft mapping', () => {
  it('round-trips edge flags', () => {
    const edges = edgesFromFlags(true, false, true, false);
    expect(flagsFromEdges(edges)).toEqual({
      edgeL1: true,
      edgeL2: false,
      edgeW1: true,
      edgeW2: false,
    });
  });

  it('moduleToDraft maps seed-like module fields', () => {
    const draft = moduleToDraft(modules[0]!);
    expect(draft.code).toBe('MOD-GAB-01');
    expect(draft.hardwareLines).toHaveLength(2);
    expect(draft.hardwareLines[0]!.mode).toBe('role');
    expect(draft.hardwareLines[1]!.mode).toBe('fixed');
    expect(draft.hardwareLines[1]!.hardwareId).toBe('hw-fixed');
    // Modules compose structures + components instead of board parts.
    expect(draft.components).toEqual([]);
    expect(draft.structureId).toBe('');
  });

  it('emptyModuleDraft starts empty', () => {
    const d = emptyModuleDraft();
    expect(d.hardwareLines).toEqual([]);
    expect(d.components).toEqual([]);
    expect(d.code).toBe('');
    expect(d.categoryId).toBe('');
    expect(d.baseMode).toBe('');
    expect(d.baseClearanceMm).toBe('');
  });

  it('draftToModule maps baseMode and baseClearanceMm (zoclo)', () => {
    const draft = {
      ...emptyModuleDraft(),
      code: 'MOD-Z',
      name: 'Bajo zoclo',
      baseMode: 'plinth_board' as const,
      baseClearanceMm: '120',
    };
    const mod = draftToModule('mod-z', draft);
    expect(mod.baseMode).toBe('plinth_board');
    expect(mod.baseClearanceMm).toBe(120);

    const none = draftToModule('mod-n', {
      ...emptyModuleDraft(),
      code: 'N',
      name: 'N',
      baseMode: '',
    });
    expect(none.baseMode).toBeUndefined();

    const roundTrip = moduleToDraft(mod);
    expect(roundTrip.baseMode).toBe('plinth_board');
    expect(roundTrip.baseClearanceMm).toBe('120');
  });

  it('draftToModule maps structure + component instances (live board path)', () => {
    const draft = {
      ...emptyModuleDraft(),
      code: 'MOD-X',
      name: 'Test',
      structureId: 'struct-1',
      externalWidth: '600',
      externalHeight: '720',
      externalDepth: '560',
      components: [
        {
          componentId: 'comp-door',
          quantity: 2,
          placementOverride: 'puerta',
        },
      ],
    };
    const mod = draftToModule('mod-1', draft);
    expect(mod.structureId).toBe('struct-1');
    expect(mod.components).toEqual([
      {
        componentId: 'comp-door',
        quantity: 2,
        placementOverride: 'puerta',
        overrides: undefined,
      },
    ]);
    expect(mod.externalDims).toEqual({ width: 600, height: 720, depth: 560 });

    const withOv = mergeBoardOverridesIntoDraft(draft, {
      'comp-door': { xFormula: '10', rotateY: 90 },
    });
    expect(withOv.components[0]?.overrides).toEqual({
      xFormula: '10',
      rotateY: 90,
    });
    const modOv = draftToModule('mod-1', withOv);
    expect(modOv.components?.[0]?.overrides).toEqual({
      xFormula: '10',
      rotateY: 90,
    });

    // Formula overrides change composition key (list editor re-resolve).
    expect(moduleCompositionKey(mod)).not.toBe(moduleCompositionKey(modOv));
    expect(moduleCompositionKey(mod)).toContain('struct-1');
    expect(moduleCompositionKey(mod)).toContain('comp-door:2:puerta');

    const moreComps = draftToModule('mod-1', {
      ...draft,
      components: [
        ...draft.components,
        { componentId: 'comp-shelf', quantity: 1 },
      ],
    });
    expect(moduleCompositionKey(moreComps)).not.toBe(moduleCompositionKey(mod));
  });

  it('patchInstanceOverrides clears empty fields and summarizes', () => {
    const withX = patchInstanceOverrides(undefined, { xFormula: 'PW - T' });
    expect(withX).toEqual({ xFormula: 'PW - T' });
    expect(instanceOverridesSummary(withX)).toContain('X=PW - T');

    const cleared = patchInstanceOverrides(withX, { xFormula: '' });
    expect(cleared).toBeUndefined();
    expect(instanceOverridesSummary(undefined)).toBe('automático');

    const withRot = patchInstanceOverrides(undefined, { rotateY: 90 });
    expect(withRot).toEqual({ rotateY: 90 });
    expect(patchInstanceOverrides(withRot, { rotateY: null })).toBeUndefined();
  });

  it('moduleToDraft preserves instance overrides', () => {
    const draft = moduleToDraft({
      id: 'm1',
      code: 'M',
      name: 'N',
      components: [
        {
          componentId: 'c1',
          quantity: 1,
          overrides: { yFormula: '50' },
        },
      ],
      hardwareLines: [],
    });
    expect(draft.components[0]?.overrides).toEqual({ yFormula: '50' });
  });

  it('flattens category tree for selects', () => {
    const flat = flattenCategoriesForSelect([
      { id: 'r', name: 'Cocina', sortOrder: 0 },
      { id: 'c', name: 'Alacenas', parentId: 'r', sortOrder: 0 },
    ]);
    expect(flat.map((x) => x.id)).toEqual(['r', 'c']);
    expect(flat[1]?.depth).toBe(1);
  });
});

describe('suggestPartCode / defaultOptionChoicesForModule', () => {
  it('suggests {module}-Pnn codes', () => {
    expect(suggestPartCode('MOD-GAB-01', 1)).toBe('MOD-GAB-01-P01');
    expect(suggestPartCode('MOD-GAB-01', 8)).toBe('MOD-GAB-01-P08');
  });

  it('defaults choices to first optionId of each used required role', () => {
    // Option roles now come from component instances (resolved via the
    // components catalog) plus variable hardware lines.
    const catalogComponents = [
      {
        id: 'comp-side',
        code: 'C-LAT',
        name: 'Lateral',
        placement: 'lateral_izquierdo' as const,
        geometry: {
          kind: 'rectangular_board' as const,
          lengthMm: 720,
          widthMm: 590,
          thicknessMm: 18,
        },
        defaultEdges: edgesFromFlags(true, true, true, true),
        optionRoles: ['INTERIOR', 'FRENTE'],
        active: true,
      },
    ];
    const choices = defaultOptionChoicesForModule(
      {
        components: [{ componentId: 'comp-side' }],
        hardwareLines: modules[0]!.hardwareLines,
      },
      groups,
      catalogComponents,
    );
    expect(choices).toEqual({
      INTERIOR: 'mat-a',
      FRENTE: 'mat-c',
      BISAGRA: 'hw-1',
    });
    // FIXED hardware lines with hardwareId must not force a choice
    expect(choices.FIXED).toBeUndefined();
  });

  it('F087: fills defaults for base-treatment roles consumed by baseMode', () => {
    const baseGroups = [
      ...groups,
      {
        id: 'og-zoclo',
        code: 'ZOCLO',
        name: 'Melamina de zoclo',
        kind: 'board' as const,
        required: false,
        optionIds: ['mat-a'],
      },
      {
        id: 'og-perfil',
        code: 'ZOCLO_PERFIL',
        name: 'Zoclo perfil (ml)',
        kind: 'hardware' as const,
        required: false,
        optionIds: ['hw-1'],
      },
      {
        id: 'og-patas',
        code: 'PATAS',
        name: 'Patas',
        kind: 'hardware' as const,
        required: false,
        optionIds: ['hw-1'],
      },
    ];
    const strip = defaultOptionChoicesForModule(
      { baseMode: 'plinth_strip', hardwareLines: [] },
      baseGroups,
    );
    expect(strip.ZOCLO_PERFIL).toBe('hw-1');
    expect(strip.ZOCLO).toBeUndefined();

    const board = defaultOptionChoicesForModule(
      { baseMode: 'plinth_board', hardwareLines: [] },
      baseGroups,
    );
    expect(board.ZOCLO).toBe('mat-a');
    expect(board.ZOCLO_PERFIL).toBeUndefined();

    const legs = defaultOptionChoicesForModule(
      { baseMode: 'legs', hardwareLines: [] },
      baseGroups,
    );
    expect(legs.PATAS).toBe('hw-1');
  });

  it('#1700: defaults the hinge group when the module has a placed door', () => {
    const groups: OptionGroup[] = [
      {
        id: 'og-bis',
        code: 'BISAGRA',
        name: 'Bisagras',
        kind: 'hardware' as const,
        required: true,
        optionIds: ['hw-blum', 'hw-eco'],
      },
    ];
    const withDoor = defaultOptionChoicesForModule(
      {
        components: [{ componentId: 'comp-door', placementOverride: 'puerta' }],
        hardwareLines: [],
      },
      groups,
    );
    expect(withDoor.BISAGRA).toBe('hw-blum');

    const noDoor = defaultOptionChoicesForModule(
      { components: [{ componentId: 'comp-side' }], hardwareLines: [] },
      groups,
    );
    expect(noDoor.BISAGRA).toBeUndefined();
  });

  it('lists board finish picker groups with materials (not hardware)', () => {
    const catalogComponents = [
      {
        id: 'comp-side',
        code: 'C-LAT',
        name: 'Lateral',
        placement: 'lateral_izquierdo' as const,
        geometry: {
          kind: 'rectangular_board' as const,
          lengthMm: 720,
          widthMm: 590,
          thicknessMm: 18,
        },
        defaultEdges: edgesFromFlags(true, true, true, true),
        optionRoles: ['INTERIOR', 'FRENTE'],
        active: true,
      },
    ];
    const materials = [
      {
        id: 'mat-a',
        code: 'MAT-A',
        name: 'Blanco',
        previewColor: '#F5F5F0',
        grainDefault: false,
      },
      {
        id: 'mat-b',
        code: 'MAT-B',
        name: 'Gris',
        previewColor: '#CCCCCC',
        grainDefault: false,
      },
      {
        id: 'mat-c',
        code: 'MAT-C',
        name: 'Madera',
        previewColor: '#C4A574',
        grainDefault: true,
      },
    ];
    const finishGroups = boardFinishPickerGroupsForModule(
      {
        components: [{ componentId: 'comp-side' }],
        hardwareLines: modules[0]!.hardwareLines,
      },
      groups,
      materials,
      catalogComponents,
    );
    expect(finishGroups.map((g) => g.code)).toEqual(['INTERIOR', 'FRENTE']);
    expect(finishGroups[0]!.options.map((o) => o.id)).toEqual([
      'mat-a',
      'mat-b',
    ]);
    expect(finishGroups[1]!.options[0]!.grainDefault).toBe(true);
    // Hardware groups are excluded from finish pickers
    expect(finishGroups.some((g) => g.code === 'BISAGRA')).toBe(false);
  });

  it('collects option roles from agregados attached to module or structure', () => {
    const catalogAgregados = [
      {
        id: 'agr-pue',
        code: 'AGR-PUE',
        name: 'Puerta',
        components: [{ componentId: 'comp-door', quantity: 1 }],
      },
    ];
    const catalogComponents = [
      {
        id: 'comp-door',
        code: 'PUE-01',
        name: 'Hoja Puerta',
        placement: 'puerta' as const,
        geometry: { kind: 'rectangular_board' as const, lengthMm: 700, widthMm: 600, thicknessMm: 18 },
        defaultEdges: [],
        optionRoles: ['PUERTA'],
        active: true,
      },
    ];
    const roles = usedOptionRolesForModule(
      { agregados: [{ agregadoId: 'agr-pue' }] },
      catalogComponents,
      [],
      catalogAgregados,
    );
    expect(Array.from(roles)).toContain('PUERTA');
  });

  // #1502 kit accesorio elegible: los grupos con kit_hardware_id declarado
  // por los kits de la receta se descubren desde el agregado — el kit a
  // nivel agregado o el declarado por cualquier variante.
  it('descubre grupos de accesorio desde los kits que la receta monta (#1502)', () => {
    const catalogAgregados = [
      {
        id: 'agr-mbox',
        code: 'AGR-MBOX',
        name: 'MERIVOBOX por altura',
        variantSets: [
          {
            id: 'height-variants',
            dimension: 'height' as const,
            variants: [
              { nominalDimensionMm: 209, hardwareId: 'hw-e', commercialKitHardwareId: 'kit-mbox-e' },
              { nominalDimensionMm: 108, hardwareId: 'hw-m', commercialKitHardwareId: 'kit-mbox-m' },
            ],
          },
        ],
      },
    ];
    const catalogOptionGroups: OptionGroup[] = [
      {
        id: 'og-le',
        code: 'LATERAL_E',
        name: 'Lateral superior E',
        kind: 'hardware',
        required: true,
        optionIds: ['kit-acc-gal'],
        kitHardwareId: 'kit-mbox-e',
      },
      {
        id: 'og-lx',
        code: 'LATERAL_X',
        name: 'Lateral de otro kit',
        kind: 'hardware',
        required: true,
        optionIds: ['kit-acc-x'],
        kitHardwareId: 'kit-otro',
      },
      {
        id: 'og-comun',
        code: 'BISAGRA',
        name: 'Bisagras',
        kind: 'hardware',
        required: false,
        optionIds: ['bis-1'],
      },
    ];
    const roles = usedOptionRolesForModule(
      { agregados: [{ agregadoId: 'agr-mbox' }] },
      [],
      [],
      catalogAgregados,
      catalogOptionGroups,
    );
    expect(roles.has('LATERAL_E')).toBe(true);
    expect(roles.has('LATERAL_X')).toBe(false);
    expect(roles.has('BISAGRA')).toBe(false);

    // Sin elección de default para accesorios: la elección es explícita.
    const defaults = defaultOptionChoicesForModule(
      { agregados: [{ agregadoId: 'agr-mbox' }] },
      catalogOptionGroups,
      [],
      [],
      catalogAgregados,
      catalogOptionGroups,
    );
    expect(defaults['LATERAL_E']).toBeUndefined();
  });
});

describe('SEED_MODULE_CODES', () => {
  it('documents plantilla reference modules (MOD-07)', () => {
    expect(SEED_MODULE_CODES).toEqual(['MOD-GAB-01', 'MOD-CAJ-01']);
  });
});

describe('filterModulesByQuery / formatModuleMoney (F021)', () => {
  it('filters by code or name (case-insensitive)', () => {
    const list: Module[] = [
      modules[0]!,
      {
        id: 'm2',
        code: 'MOD-CAJ-01',
        name: 'Cajón standard',
        hardwareLines: [],
      },
    ];
    expect(filterModulesByQuery(list, '')).toHaveLength(2);
    expect(filterModulesByQuery(list, 'gab')).toEqual([list[0]]);
    expect(filterModulesByQuery(list, 'cajón')).toEqual([list[1]]);
    expect(filterModulesByQuery(list, 'zzz')).toEqual([]);
  });

  it('formats money with 2 decimals', () => {
    expect(formatModuleMoney(202.5)).toBe('$202.50 MXN');
    expect(formatModuleMoney(0)).toBe('$0.00 MXN');
  });
});

describe('module grid keyboard helpers (F033 / #39)', () => {
  it('moves Enter focus to same field on next row', () => {
    expect(
      nextGridEnterTarget({
        rowIds: ['a', 'b', 'c'],
        currentRowId: 'a',
        field: 'qty',
      }),
    ).toEqual({ kind: 'focus', rowId: 'b', field: 'qty' });
    expect(
      nextGridEnterTarget({
        rowIds: ['a', 'b'],
        currentRowId: 'b',
        field: 'length',
      }),
    ).toEqual({ kind: 'addRow', field: 'length' });
  });

  it('builds stable part input ids', () => {
    expect(modulePartGridInputId('p1', 'qty')).toBe('part-qty-p1');
    expect(modulePartGridInputId('p1', 'length')).toBe('part-l-p1');
    expect(modulePartGridInputId('p1', 'width')).toBe('part-w-p1');
  });
});

describe('parameterDefinitions verbatim round-trip (#497)', () => {
  const shelfParams: readonly FurnitureParameter[] = [
    {
      name: 'shelfCount',
      label: 'Cantidad de estantes',
      type: 'number',
      defaultValue: 2,
      unit: 'count',
      min: 0,
      max: 10,
      step: 1,
      integer: true,
      required: true,
      category: 'configuration',
      binding: { version: 1, kind: 'componentQuantity', componentId: 'def-shelf' },
    },
    {
      name: 'softClose',
      label: 'Cierre suave',
      type: 'boolean',
      defaultValue: false,
      category: 'metadata',
    },
  ];

  const paramModule: Module = {
    id: 'm-params',
    code: 'MOD-PARAM-01',
    name: 'Con parámetros',
    hardwareLines: [],
    parameterDefinitions: shelfParams,
  };

  it('emptyModuleDraft starts with an empty definition list', () => {
    expect(emptyModuleDraft().parameterDefinitions).toEqual([]);
  });

  it('moduleToDraft carries definitions verbatim', () => {
    expect(moduleToDraft(paramModule).parameterDefinitions).toEqual(shelfParams);
    expect(moduleToDraft(modules[0]!).parameterDefinitions).toEqual([]);
  });

  it('draftToModule restores definitions and omits empty lists', () => {
    const restored = draftToModule('m-params', moduleToDraft(paramModule));
    expect(restored.parameterDefinitions).toEqual(shelfParams);
    expect(
      draftToModule('m1', moduleToDraft(modules[0]!)).parameterDefinitions,
    ).toBeUndefined();
  });

  it('edit-save round-trip preserves the authoring contract byte-for-byte', () => {
    const saved = draftToModule('m-params', moduleToDraft(paramModule));
    // Byte-for-byte (not deep-equal) so an explicit `false` default can never
    // be silently dropped as `undefined` by the draft pipeline.
    expect(JSON.stringify(saved.parameterDefinitions)).toBe(
      JSON.stringify(paramModule.parameterDefinitions),
    );
  });

  it('isModuleDraft accepts restored drafts carrying definitions', () => {
    expect(isModuleDraft(moduleToDraft(paramModule))).toBe(true);
    expect(
      isModuleDraft({
        ...moduleToDraft(paramModule),
        parameterDefinitions: 'shelfParams' as unknown as readonly FurnitureParameter[],
      }),
    ).toBe(false);
  });
});

describe('#1404 hardware line component link', () => {
  it('moduleToDraft carries componentId and draftToModule round-trips it', () => {
    const linked: Module = {
      id: 'm2',
      code: 'MOD-SOP',
      name: 'Despensa',
      hardwareLines: [
        { id: 'h1', quantity: 4, optionRole: 'BISAGRA', componentId: 'comp-ent' },
        { id: 'h2', quantity: 2, optionRole: 'FRENTE' },
      ],
    };
    const draft = moduleToDraft(linked);
    expect(draft.hardwareLines[0]!.componentId).toBe('comp-ent');
    expect(draft.hardwareLines[1]!.componentId).toBe('');

    const domain = draftToModule('m2', draft);
    expect(domain.hardwareLines[0]!.componentId).toBe('comp-ent');
    expect(domain.hardwareLines[1]!.componentId).toBeUndefined();
  });

  it('unbinding in the draft drops the link instead of sending an empty id', () => {
    const draft = moduleToDraft({
      id: 'm2',
      code: 'MOD-SOP',
      name: 'Despensa',
      hardwareLines: [
        { id: 'h1', quantity: 4, optionRole: 'BISAGRA', componentId: 'comp-ent' },
      ],
    });
    const unbound = {
      ...draft,
      hardwareLines: draft.hardwareLines.map((l) =>
        l.id === 'h1' ? { ...l, componentId: '' } : l,
      ),
    };
    expect(
      draftToModule('m2', unbound).hardwareLines[0]!.componentId,
    ).toBeUndefined();
  });

  it('isModuleDraft accepts restored drafts with and without componentId, rejects junk', () => {
    const draft = moduleToDraft({
      id: 'm2',
      code: 'MOD-SOP',
      name: 'Despensa',
      hardwareLines: [
        { id: 'h1', quantity: 4, optionRole: 'BISAGRA', componentId: 'comp-ent' },
      ],
    });
    expect(isModuleDraft(draft)).toBe(true);
    // Session drafts saved before #1404 carry no componentId key at all.
    const legacy = {
      ...draft,
      hardwareLines: draft.hardwareLines.map(
        ({ componentId: _dropped, ...rest }) => rest,
      ),
    };
    expect(isModuleDraft(legacy)).toBe(true);
    expect(
      isModuleDraft({
        ...draft,
        hardwareLines: [
          { ...draft.hardwareLines[0]!, componentId: 42 as unknown as string },
        ],
      }),
    ).toBe(false);
  });

  it('isModuleDraft and draftToModule preserve optionRole on agregado instances (#1482)', () => {
    const draft = moduleToDraft({
      id: 'm-agr',
      code: 'MOD-AGR',
      name: 'Mueble con rol de agregado',
      hardwareLines: [],
      agregados: [
        {
          id: 'inst-1',
          agregadoId: 'agr-caj',
          optionRole: 'SISTEMA_CAJON',
          quantity: 2,
        },
      ],
    });
    expect(isModuleDraft(draft)).toBe(true);
    const mod = draftToModule('m-agr', draft);
    expect(mod.agregados).toHaveLength(1);
    expect(mod.agregados![0]!.optionRole).toBe('SISTEMA_CAJON');
  });

  it('moduleToDuplicateDraft prefills -COPY, regenerates nested ids and isolates clones (#1610)', () => {
    let seq = 0;
    const source: Module = {
      id: 'mod-src',
      code: 'MOD-GAB-01',
      name: 'Bajo 600',
      structureId: 'struct-1',
      externalDims: { width: 600, height: 720, depth: 560 },
      components: [
        {
          componentId: 'comp-1',
          quantity: 1,
          overrides: {
            edges: [{ side: 'L1', enabled: true }],
          },
        },
      ],
      hardwareLines: [{ id: 'hl-orig', quantity: 2, optionRole: 'BISAGRA' }],
      presets: [{ id: 'pre-orig', name: 'Estándar', width: 600, height: 720, depth: 560 }],
      agregados: [{ id: 'agr-inst-1', agregadoId: 'agr-1', quantity: 1 }],
      parameterDefinitions: [
        { name: 'gap', label: 'Luz', type: 'number', defaultValue: 3, category: 'metadata' },
      ],
    };

    const dup = moduleToDuplicateDraft(
      source,
      ['MOD-GAB-01', 'MOD-GAB-01-COPY'],
      () => `nested-${++seq}`,
    );

    expect(dup.code).toBe('MOD-GAB-01-COPY2');
    expect(dup.name).toBe('Bajo 600 (copia)');
    expect(dup.hardwareLines[0]!.id).toBe('nested-1');
    expect(dup.presets[0]!.id).toBe('nested-2');
    expect(dup.components[0]).not.toBe(source.components![0]);
    expect(dup.components[0]!.overrides).not.toBe(source.components![0]!.overrides);
    expect(dup.agregados[0]).not.toBe(source.agregados![0]);
    expect(dup.parameterDefinitions[0]).not.toBe(source.parameterDefinitions![0]);
  });
});
