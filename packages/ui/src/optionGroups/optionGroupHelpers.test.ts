import { describe, expect, it } from 'vitest';
import type {
  Agregado,
  Component,
  EdgeBand,
  Hardware,
  MaterialBoard,
  OptionGroup,
} from '@granete/domain';
import {
  canShowPricePreview,
  filterOptionIdsByMembers,
  findOptionGroupCodeConflict,
  membersForKind,
  requiredGroupCodesForModule,
  selectableGroupCodesForModule,
  SEED_OPTION_GROUP_CODES,
  validateOptionGroupCode,
} from './optionGroupHelpers';

const materials: MaterialBoard[] = [
  {
    id: 'm1',
    code: 'TAB-A',
    name: 'Arauco',
    widthMm: 1830,
    lengthMm: 2440,
    thicknessMm: 15,
    grainDefault: false,
    boardPrice: 446.52,
    costPerM2: 100,
    wastePercent: 0,
    active: true,
  },
  {
    id: 'm2',
    code: 'TAB-OFF',
    name: 'Inactivo',
    widthMm: 1830,
    lengthMm: 2440,
    thicknessMm: 15,
    grainDefault: false,
    boardPrice: 446.52,
    costPerM2: 100,
    wastePercent: 0,
    active: false,
  },
];

const edges: EdgeBand[] = [
  {
    id: 'e1',
    code: 'CAN-A',
    name: 'Canto A',
    thicknessMm: 0.5,
    costPerMl: 10,
    active: true,
  },
];

const hardware: Hardware[] = [
  {
    id: 'h1',
    code: 'HER-B',
    name: 'Bisagra',
    unit: 'piece',
    costPerUnit: 20,
    active: true,
  },
  {
    id: 'h2',
    code: 'HER-OFF',
    name: 'Off',
    unit: 'piece',
    costPerUnit: 1,
    active: false,
  },
  {
    id: 'h3',
    code: '49402645-FIJ-I',
    name: 'Guía fija izquierda',
    unit: 'piece',
    costPerUnit: 0,
    active: true,
    kitHardwareId: 'kit-494',
  },
];

const groups: OptionGroup[] = [
  {
    id: 'og1',
    code: 'INTERIOR',
    name: 'Interiores',
    kind: 'board',
    required: true,
    optionIds: ['m1'],
  },
  {
    id: 'og2',
    code: 'BISAGRA',
    name: 'Bisagras',
    kind: 'hardware',
    required: true,
    optionIds: ['h1'],
  },
  {
    id: 'og3',
    code: 'EDGE-OPT',
    name: 'Cantos opcionales',
    kind: 'edge',
    required: false,
    optionIds: ['e1'],
  },
];

describe('membersForKind (OPT-02)', () => {
  it('returns only materials for board kind (active by default)', () => {
    const members = membersForKind('board', { materials, edges, hardware });
    expect(members.map((m) => m.id)).toEqual(['m1']);
  });

  it('returns only hardware for hardware kind', () => {
    const members = membersForKind('hardware', { materials, edges, hardware });
    expect(members.map((m) => m.id)).toEqual(['h1']);
  });

  it('#1436: kit design parts never list as hardware options', () => {
    const members = membersForKind('hardware', { materials, edges, hardware });
    expect(members.some((m) => m.id === 'h3')).toBe(false);
  });

  it('returns only edges for edge kind', () => {
    const members = membersForKind('edge', { materials, edges, hardware });
    expect(members.map((m) => m.id)).toEqual(['e1']);
  });

  it('returns active agregados for agregado kind (#1474)', () => {
    const agregados: Agregado[] = [
      { id: 'agr-1', code: 'A1', name: 'Agregado 1', active: true },
      { id: 'agr-2', code: 'A2', name: 'Agregado 2 Inactivo', active: false },
    ];
    const members = membersForKind('agregado', { materials, edges, hardware, agregados });
    expect(members.map((m) => m.id)).toEqual(['agr-1']);

    const allMembers = membersForKind('agregado', { materials, edges, hardware, agregados }, { includeInactive: true });
    expect(allMembers.map((m) => m.id)).toEqual(['agr-1', 'agr-2']);
  });

  it('can include inactive when requested', () => {
    const members = membersForKind(
      'board',
      { materials, edges, hardware },
      { includeInactive: true },
    );
    expect(members.map((m) => m.id).sort()).toEqual(['m1', 'm2']);
  });
});

describe('option group code uniqueness (OPT-01)', () => {
  it('detects code conflicts case-insensitively', () => {
    expect(findOptionGroupCodeConflict('interior', groups)?.id).toBe('og1');
    expect(validateOptionGroupCode('INTERIOR', groups)).not.toBeNull();
    expect(validateOptionGroupCode('NUEVO', groups)).toBeNull();
    expect(validateOptionGroupCode('INTERIOR', groups, 'og1')).toBeNull();
  });
});

describe('filterOptionIdsByMembers', () => {
  it('drops ids that are not in the member list', () => {
    expect(
      filterOptionIdsByMembers(['m1', 'ghost'], [
        { id: 'm1', code: 'TAB-A', name: 'A', active: true },
      ]),
    ).toEqual(['m1']);
  });
});

describe('canShowPricePreview (OPT-05)', () => {
  it('blocks when a required group has no choice', () => {
    const result = canShowPricePreview(['INTERIOR', 'BISAGRA'], {
      INTERIOR: 'm1',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.missingGroups).toEqual(['BISAGRA']);
    }
  });

  it('blocks empty string choices', () => {
    const result = canShowPricePreview(['INTERIOR'], { INTERIOR: '  ' });
    expect(result.ok).toBe(false);
  });

  it('allows preview when all required choices are present', () => {
    const result = canShowPricePreview(['INTERIOR', 'BISAGRA'], {
      INTERIOR: 'm1',
      BISAGRA: 'h1',
    });
    expect(result).toEqual({ ok: true, missingGroups: [] });
  });
});

describe('requiredGroupCodesForModule', () => {
  it('collects required roles used by components and variable hardware lines', () => {
    const catalogComponents = [
      {
        id: 'comp-side',
        code: 'C-LAT',
        name: 'Lateral',
        placement: 'lateral_izquierdo' as const,
        geometry: {
          kind: 'rectangular_board' as const,
          lengthMm: 720,
          widthMm: 560,
          thicknessMm: 18,
        },
        defaultEdges: [],
        optionRoles: ['INTERIOR', 'FRENTE'],
        active: true,
      },
    ];
    const codes = requiredGroupCodesForModule(
      {
        components: [{ componentId: 'comp-side' }],
        hardwareLines: [
          { optionRole: 'BISAGRA' },
          { optionRole: 'FIXED', hardwareId: 'h-fixed' },
        ],
      },
      [
        ...groups,
        {
          id: 'og-f',
          code: 'FRENTE',
          name: 'Frentes',
          kind: 'board',
          required: true,
          optionIds: ['m1'],
        },
      ],
      catalogComponents,
    );
    expect(codes.sort()).toEqual(['BISAGRA', 'FRENTE', 'INTERIOR']);
  });

  it('ignores optional groups even if used', () => {
    const codes = requiredGroupCodesForModule(
      {
        hardwareLines: [{ optionRole: 'EDGE-OPT' }],
      },
      groups,
    );
    expect(codes).toEqual([]);
  });

  it('collects board roles from structure components when catalogs are provided', () => {
    const catalogComponents = [
      {
        id: 'comp-base',
        code: 'C-BASE',
        name: 'Base',
        placement: 'base' as const,
        geometry: {
          kind: 'rectangular_board' as const,
          lengthMm: 600,
          widthMm: 560,
          thicknessMm: 18,
        },
        defaultEdges: [] as const,
        optionRoles: ['INTERIOR'] as const,
        active: true,
      },
      {
        id: 'comp-door',
        code: 'C-DOOR',
        name: 'Puerta',
        placement: 'puerta' as const,
        geometry: {
          kind: 'rectangular_board' as const,
          lengthMm: 700,
          widthMm: 400,
          thicknessMm: 18,
        },
        defaultEdges: [] as const,
        optionRoles: ['FRENTE'] as const,
        active: true,
      },
    ];
    const catalogStructures = [
      {
        id: 'str-1',
        code: 'STR-GAB',
        name: 'Cuerpo gabinete',
        components: [
          { id: 'i1', componentId: 'comp-base', quantity: 1 },
          { id: 'i2', componentId: 'comp-door', quantity: 1 },
        ],
        active: true,
      },
    ];
    const codes = requiredGroupCodesForModule(
      {
        structureId: 'str-1',
        components: [],
        hardwareLines: [{ optionRole: 'BISAGRA' }],
      },
      [
        ...groups,
        {
          id: 'og-f',
          code: 'FRENTE',
          name: 'Frentes',
          kind: 'board',
          required: true,
          optionIds: ['m1'],
        },
      ],
      catalogComponents,
      catalogStructures,
    );
    expect(codes.sort()).toEqual(['BISAGRA', 'FRENTE', 'INTERIOR']);
  });

  it('without component catalogs only hardware roles are discovered (regression)', () => {
    const codes = requiredGroupCodesForModule(
      {
        structureId: 'str-1',
        components: [{ componentId: 'comp-base' }],
        hardwareLines: [{ optionRole: 'BISAGRA' }],
      },
      groups,
      // catalogComponents / catalogStructures omitted on purpose
    );
    // Board roles on components/structures are invisible without catalogs —
    // callers MUST pass them (quote UI used to forget and only showed herrajes).
    expect(codes).toEqual(['BISAGRA']);
  });

  it('discovers optionRoles and hardware roles from agregados attached to module', () => {
    const catalogComponents = [
      {
        id: 'comp-door',
        code: 'DOOR-PANEL',
        name: 'Panel Puerta',
        placement: 'puerta' as const,
        geometry: { kind: 'rectangular_board' as const, lengthMm: 700, widthMm: 400, thicknessMm: 18 },
        defaultEdges: [],
        optionRoles: ['FRENTE'],
        active: true,
      },
    ];
    const catalogAgregados = [
      {
        id: 'agr-door-set',
        code: 'AGR-PUERTA',
        name: 'Juego de Puerta',
        components: [{ componentId: 'comp-door', quantity: 1 }],
        hardwareLines: [{ id: 'hw-1', quantity: 1, optionRole: 'JALADERA' }],
      },
    ];
    const optionGroups = [
      ...groups,
      { id: 'og-f', code: 'FRENTE', name: 'Frentes', kind: 'board' as const, required: true, optionIds: ['m1'] },
      { id: 'og-j', code: 'JALADERA', name: 'Jaladeras', kind: 'hardware' as const, required: true, optionIds: ['h1'] },
    ];

    const codes = requiredGroupCodesForModule(
      {
        hardwareLines: [],
        agregados: [{ agregadoId: 'agr-door-set' }],
      },
      optionGroups,
      catalogComponents,
      undefined,
      catalogAgregados,
    );

    expect(codes.sort()).toEqual(['FRENTE', 'JALADERA']);
  });
});

describe('consumption por banda de bisagras (#1078)', () => {
  const moduleWithDoor = {
    hardwareLines: [],
    components: [
      {
        componentId: 'comp-pue',
        // The ONLY signal: the authored door placement. No bulk line, no
        // catalog needed — the band consumes the group choice at quote time.
        placementOverride: 'puerta' as const,
      },
    ],
  };

  it('a door module without authored lines still demands the hinge group', () => {
    const codes = requiredGroupCodesForModule(moduleWithDoor, groups);
    expect(codes).toEqual(['BISAGRA']);
    const blocked = canShowPricePreview(codes, {});
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.missingGroups).toEqual(['BISAGRA']);
    }
    const open = canShowPricePreview(codes, { BISAGRA: 'h1' });
    expect(open).toEqual({ ok: true, missingGroups: [] });
  });

  it('the item picker offers the hinge group for a door module', () => {
    expect(selectableGroupCodesForModule(moduleWithDoor, groups)).toEqual([
      'BISAGRA',
    ]);
  });

  it('a door placed only inside the referenced structure demands too', () => {
    const catalogStructures = [
      {
        id: 'str-1',
        code: 'STR-GAB',
        name: 'Cuerpo gabinete',
        components: [
          {
            id: 'i1',
            componentId: 'comp-pue',
            quantity: 1,
            placementOverride: 'puerta' as const,
          },
        ],
        active: true,
      },
    ];
    const codes = requiredGroupCodesForModule(
      { hardwareLines: [], structureId: 'str-1', components: [] },
      groups,
      undefined,
      catalogStructures,
    );
    expect(codes).toEqual(['BISAGRA']);
  });

  it('a doorless module does not invent hinge demand', () => {
    const doorless = {
      hardwareLines: [],
      components: [
        { componentId: 'comp-ent', placementOverride: 'interno' as const },
      ],
    };
    expect(requiredGroupCodesForModule(doorless, groups)).toEqual([]);
  });

  // #1983: the instance may leave the placement to its component.
  const placedComponent = (placement: Component['placement']) =>
    ({ id: 'comp-pue', placement, optionRoles: ['FRENTES'] }) as unknown as Component;

  it('a door whose placement comes from the component demands the hinge group', () => {
    const inherited = { hardwareLines: [], components: [{ componentId: 'comp-pue' }] };
    expect(
      requiredGroupCodesForModule(inherited, groups, [placedComponent('puerta')]),
    ).toContain('BISAGRA');
    expect(
      requiredGroupCodesForModule(inherited, groups, [placedComponent('frente_cajon')]),
    ).not.toContain('BISAGRA');

    const structure = {
      id: 'str-1',
      code: 'STR-GAB',
      name: 'Cuerpo gabinete',
      components: [{ id: 'i1', componentId: 'comp-pue', quantity: 1 }],
      active: true,
    };
    expect(
      requiredGroupCodesForModule(
        { hardwareLines: [], structureId: 'str-1', components: [] },
        groups,
        [placedComponent('puerta')],
        [structure],
      ),
    ).toContain('BISAGRA');
  });

  it('the instance placement wins over the component placement', () => {
    const moved = {
      hardwareLines: [],
      components: [{ componentId: 'comp-pue', placementOverride: 'interno' as const }],
    };
    expect(
      requiredGroupCodesForModule(moved, groups, [placedComponent('puerta')]),
    ).not.toContain('BISAGRA');
  });
});

describe('consumption por placements de herrajes (#1046)', () => {
  const moduleWithPlacements = {
    hardwareLines: [],
    components: [
      {
        componentId: 'comp-any',
        overrides: {
          hardwarePlacements: [
            // The only consumption in this module: a placement por grupo.
            { optionRole: 'BISAGRA' },
            // A concrete placement never consumes a group choice.
            { optionRole: 'BISAGRA', hardwareId: 'h1' },
          ],
        },
      },
    ],
  };

  it('a required group consumed only by a placement por grupo blocks the price gate', () => {
    const codes = requiredGroupCodesForModule(moduleWithPlacements, groups);

    expect(codes).toEqual(['BISAGRA']);
    const blocked = canShowPricePreview(codes, {});
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.missingGroups).toEqual(['BISAGRA']);
    }
    const open = canShowPricePreview(codes, { BISAGRA: 'h1' });
    expect(open).toEqual({ ok: true, missingGroups: [] });
  });

  it('the item picker offers the group consumed only by a placement por grupo', () => {
    expect(selectableGroupCodesForModule(moduleWithPlacements, groups)).toEqual([
      'BISAGRA',
    ]);
  });

  it('placement roles inside the referenced structure consume too', () => {
    const catalogStructures = [
      {
        id: 'str-1',
        code: 'STR-GAB',
        name: 'Cuerpo gabinete',
        components: [
          {
            id: 'i1',
            componentId: 'comp-any',
            quantity: 1,
            overrides: {
              hardwarePlacements: [
                {
                  optionRole: 'BISAGRA',
                  anchorFace: 'front' as const,
                  relativePosition: { xMm: 10, yMm: 20 },
                },
              ],
            },
          },
        ],
        active: true,
      },
    ];

    const codes = requiredGroupCodesForModule(
      { hardwareLines: [], structureId: 'str-1', components: [] },
      groups,
      undefined,
      catalogStructures,
    );

    expect(codes).toEqual(['BISAGRA']);
  });

  it('an all-concrete placement set consumes nothing', () => {
    const codes = requiredGroupCodesForModule(
      {
        hardwareLines: [],
        components: [
          {
            componentId: 'comp-any',
            overrides: {
              hardwarePlacements: [{ hardwareId: 'h1' }, { optionRole: '', hardwareId: 'h1' }],
            },
          },
        ],
      },
      groups,
    );

    expect(codes).toEqual([]);
  });
});

describe('SEED_OPTION_GROUP_CODES (OPT-03)', () => {
  it('lists the four seed group codes required by product', () => {
    expect(SEED_OPTION_GROUP_CODES).toEqual([
      'INTERIOR',
      'FRENTE',
      'BISAGRA',
      'CORREDERA',
    ]);
  });
});

describe('selectableGroupCodesForModule (F087)', () => {
  const baseGroups: OptionGroup[] = [
    ...groups,
    {
      id: 'og-zoclo',
      code: 'ZOCLO',
      name: 'Zoclo',
      kind: 'board',
      required: false,
      optionIds: ['m1'],
    },
    {
      id: 'og-perfil',
      code: 'ZOCLO_PERFIL',
      name: 'Zoclo perfil',
      kind: 'hardware',
      required: false,
      optionIds: ['h1'],
    },
  ];
  const bareModule = {
    hardwareLines: [] as { optionRole: string; hardwareId?: string }[],
    components: [],
  };

  it('includes optional base-role groups when the base mode consumes them', () => {
    expect(
      selectableGroupCodesForModule(
        { ...bareModule, baseMode: 'plinth_strip' },
        baseGroups,
      ),
    ).toEqual(expect.arrayContaining(['ZOCLO_PERFIL']));
    expect(
      selectableGroupCodesForModule(
        { ...bareModule, baseMode: 'plinth_board' },
        baseGroups,
      ),
    ).toEqual(expect.arrayContaining(['ZOCLO']));
  });

  it('excludes base groups for modes that do not consume them', () => {
    const codes = selectableGroupCodesForModule(
      { ...bareModule, baseMode: 'legs' },
      baseGroups,
    );
    expect(codes).not.toContain('ZOCLO');
    expect(codes).not.toContain('ZOCLO_PERFIL');
  });

  it('keeps required groups out of scope when unused and optional groups of unused roles hidden', () => {
    const codes = selectableGroupCodesForModule(bareModule, baseGroups);
    expect(codes).not.toContain('BISAGRA');
    expect(codes).not.toContain('EDGE-OPT');
  });

  // #1502 kit accesorio elegible: el grupo con kit_hardware_id entra al
  // selector (y al gate de requeridos) SÓLO cuando un agregado del módulo
  // monta ese kit — a nivel agregado o por cualquiera de sus variantes.
  it('descubre grupos de accesorio desde los kits montados por los agregados (#1502)', () => {
    const agrConKit = {
      id: 'agr-mbox',
      code: 'AGR-MBOX',
      name: 'MERIVOBOX',
      variantSets: [
        {
          id: 'height-variants',
          dimension: 'height',
          variants: [
            { nominalDimensionMm: 209, hardwareId: 'hw-e', commercialKitHardwareId: 'kit-mbox-e' },
          ],
        },
      ],
      components: [],
      hardwareLines: [],
    } as unknown as Agregado;
    const kitGroups: OptionGroup[] = [
      ...baseGroups,
      {
        id: 'og-lateral-e',
        code: 'LATERAL_E',
        name: 'Lateral superior E',
        kind: 'hardware',
        required: true,
        optionIds: ['kit-acc-gal'],
        kitHardwareId: 'kit-mbox-e',
      },
      {
        id: 'og-otro',
        code: 'LATERAL_OTRO',
        name: 'Lateral de otro kit',
        kind: 'hardware',
        required: true,
        optionIds: ['kit-acc-x'],
        kitHardwareId: 'kit-otro',
      },
    ];
    const moduleConAgregado = {
      hardwareLines: [],
      components: [],
      agregados: [{ agregadoId: 'agr-mbox' }],
    };

    const codes = selectableGroupCodesForModule(
      moduleConAgregado,
      kitGroups,
      [],
      [],
      [agrConKit],
      kitGroups,
    );
    expect(codes).toContain('LATERAL_E');
    expect(codes).not.toContain('LATERAL_OTRO');

    // El grupo es elegible pero no EXIGIBLE mientras ofrezca opciones: sin
    // elección el motor monta la primera. Sin opciones, el requerido sí
    // bloquea (el motor lo rechaza visible).
    expect(
      requiredGroupCodesForModule(
        moduleConAgregado,
        kitGroups,
        [],
        [],
        [agrConKit],
        kitGroups,
      ),
    ).not.toContain('LATERAL_E');
    const sinOpciones = kitGroups.map((g) =>
      g.code === 'LATERAL_E' ? { ...g, optionIds: [] } : g,
    );
    expect(
      requiredGroupCodesForModule(
        moduleConAgregado,
        sinOpciones,
        [],
        [],
        [agrConKit],
        sinOpciones,
      ),
    ).toContain('LATERAL_E');

    // Sin agregados en el módulo: el grupo vinculado queda fuera.
    expect(
      selectableGroupCodesForModule(bareModule, kitGroups, [], [], [agrConKit], kitGroups),
    ).not.toContain('LATERAL_E');
  });

  // #1519 F2: los accesorios SIGUEN la elección de CAJÓN — con la elección
  // del mueble, el grupo accesorio del agregado ELEGIDO entra al selector y
  // el del default queda fuera; sin elección, el default manda (paridad con
  // ResolveEffectiveAgregadoID del motor).
  it('el accesorio sigue la elección de CAJÓN con optionChoices (#1519)', () => {
    const agrDefault = {
      id: 'agr-mbox-m',
      code: 'AGR-MBOX-M',
      name: 'MERIVOBOX M',
      commercialKitHardwareId: 'kit-mbox-m',
      components: [],
      hardwareLines: [],
    } as unknown as Agregado;
    const agrElegido = {
      id: 'agr-mbox-e',
      code: 'AGR-MBOX-E',
      name: 'MERIVOBOX E',
      commercialKitHardwareId: 'kit-mbox-e',
      components: [],
      hardwareLines: [],
    } as unknown as Agregado;
    const kitGroups: OptionGroup[] = [
      ...baseGroups,
      {
        id: 'og-m',
        code: 'ACC_M',
        name: 'Accesorio del kit M',
        kind: 'hardware',
        required: false,
        optionIds: ['kit-acc-m'],
        kitHardwareId: 'kit-mbox-m',
      },
      {
        id: 'og-e',
        code: 'LATERAL_E',
        name: 'Lateral superior E',
        kind: 'hardware',
        required: true,
        optionIds: ['kit-acc-gal'],
        kitHardwareId: 'kit-mbox-e',
      },
    ];
    // La instancia monta el M por default, pero el CAJÓN del mueble eligió el E.
    const moduleConAgregado = {
      hardwareLines: [],
      components: [],
      agregados: [{ agregadoId: 'agr-mbox-m', optionRole: 'CAJON' }],
    };

    // Con la elección CAJON=agr-mbox-e: el accesorio del kit E entra, el del M fuera.
    const conEleccion = selectableGroupCodesForModule(
      moduleConAgregado,
      kitGroups,
      [],
      [],
      [agrDefault, agrElegido],
      kitGroups,
      { CAJON: 'agr-mbox-e' },
    );
    expect(conEleccion).toContain('LATERAL_E');
    expect(conEleccion).not.toContain('ACC_M');

    // Sin elecciones: el default (kit M) manda.
    const sinEleccion = selectableGroupCodesForModule(
      moduleConAgregado,
      kitGroups,
      [],
      [],
      [agrDefault, agrElegido],
      kitGroups,
    );
    expect(sinEleccion).toContain('ACC_M');
    expect(sinEleccion).not.toContain('LATERAL_E');
  });
});

describe('#1627 — gate de precio de un selector de insertos', () => {
  const group = (over: Partial<OptionGroup>): OptionGroup => ({
    id: 'og-ins', code: 'INSERTOS_E', name: 'Insertos', kind: 'hardware', required: true,
    optionIds: ['hw-gal'], kitHardwareId: 'kit-e', ...over,
  });
  const agr = {
    id: 'agr-e', code: 'AGR-E', name: 'Cajón E', active: true, commercialKitHardwareId: 'kit-e',
  } as unknown as Agregado;
  const mod = { hardwareLines: [], components: [], agregados: [{ agregadoId: 'agr-e' }] };
  const required = (g: OptionGroup, hardware?: readonly { id: string; active?: boolean }[]) =>
    requiredGroupCodesForModule(mod, [g], [], [], [agr], [g], null, hardware);

  it('con una opción activa no bloquea (el motor monta la primera)', () => {
    expect(required(group({}), [{ id: 'hw-gal', active: true }])).not.toContain('INSERTOS_E');
  });
  it('con todas las opciones inactivas bloquea (el motor la rechaza)', () => {
    expect(required(group({}), [{ id: 'hw-gal', active: false }])).toContain('INSERTOS_E');
  });
  it('con default «ninguno» bloquea hasta que el mueble elija', () => {
    expect(required(group({ defaultChoice: 'none' }), [{ id: 'hw-gal', active: true }])).toContain('INSERTOS_E');
  });
});
