import { describe, expect, it } from 'vitest';
import {
  machineOutputSelectionRecordFromApi,
  machineOutputSelectionsReadModelFromApi,
  ambientCategoryFromApi,
  ambientCategoryToApi,
  materialCategoryToApi,
  materialCategoryFromApi,
  hardwareCategoryToApi,
  hardwareCategoryFromApi,
  ambientMaterialFromApi,
  ambientMaterialToApi,
  edgeFromApi,
  edgeToApi,
  catalogFromApi,
  installationJobFromApi,
  materialPlanningFromApi,
  materialPlanningToApi,
  materialCoverageFromApi,
  materialAvailabilityFromApi,
  releaseChecksFromApi,
  qualityJobFromApi,
  jobCostingFromApi,
  jobCostingToApi,
  jobCostSummaryFromApi,
  siteSurveyFromApi,
  siteSurveyToApi,
  surveyGateBlockersFromApi,
  materialCostValuationFromApi,
  qualityJobToApi,
  hardwareToApi,
  hardwareFromApi,
  materialToApi,
  materialFromApi,
  moduleToApi,
  moduleFromApi,
  categoryToApi,
  sortCategoriesForSave,
  projectToApi,
  projectFromApi,
  projectEventToApi,
  projectEventFromApi,
  designRevisionToApi,
  designRevisionFromApi,
  approvalToApi,
  approvalFromApi,
  productionReleaseToApi,
  productionReleaseFromApi,
  changeOrderToApi,
  changeOrderFromApi,
  projectTemplateToApi,
  projectTemplateFromApi,
  purchaseOrderFromApi,
  breakdownFromApi,
  componentToApi,
  componentFromApi,
  structureToApi,
  structureFromApi,
  workshopSettingsToApi,
  workshopSettingsFromApi,
  agregadoToApi,
  agregadoFromApi,
  openingProfileFromApi,
  openingProfileToApi,
} from './apiMappers';
import { MATERIAL_MANUFACTURER_UNSET } from '@granete/domain';
import type {
  AmbientCategory,
  AmbientMaterial,
  CommercialStatus,
  EdgeBand,
  Component,
  Hardware,
  MaterialBoard,
  Module,
  ModuleCategory,
  Project,
  ProjectEvent,
  DesignRevision,
  Approval,
  ProductionRelease,
  ChangeOrder,
  PartInstance,
  ModuleUnitExecution,
  InstallationJob,
  MaterialPlanning,
  QualityJob,
  ProjectTemplate,
  Structure,
  JobCosting,
  JobCostSummary,
  MaterialCostValuation,
  SiteSurvey,
  KitchenWall,
} from '@granete/domain';

describe('apiMappers', () => {
  it('round-trips edge preview color', () => {
    const edge: EdgeBand = {
      id: 'e1', code: 'CAN-BLA', name: 'Blanco', thicknessMm: 1,
      costPerMl: 2, previewColor: '#F5F5F0', active: true,
    };
    const api = edgeToApi(edge);
    expect(api.preview_color).toBe('#F5F5F0');
    expect(edgeFromApi(api)).toMatchObject({ previewColor: '#F5F5F0' });
  });

  it('round-trips agregado presentationMotion (snake_case wire, #529)', () => {
    const base = {
      id: 'agr-1', code: 'AGR-PUE-IZQ', name: 'Puerta Izquierda', active: true,
    } as import('@granete/domain').Agregado;
    const motion = {
      kind: 'rotate' as const,
      pivot: 'left' as const,
      axis: { x: 0, y: 0, z: 1 },
      openAngleDeg: 110,
    };
    const api = agregadoToApi({ ...base, presentationMotion: motion });
    expect(api.presentation_motion).toEqual(motion);
    expect(agregadoFromApi(api).presentationMotion).toEqual(motion);

    // camelCase wire tolerated on read
    expect(agregadoFromApi({ ...api, presentation_motion: undefined, presentationMotion: motion }).presentationMotion)
      .toEqual(motion);

    // absent → undefined; malformed blob dropped, never poisoned
    expect(agregadoFromApi({ ...api, presentation_motion: undefined }).presentationMotion).toBeUndefined();
    expect(agregadoFromApi({ ...api, presentation_motion: { kind: 'spin' } }).presentationMotion).toBeUndefined();
    expect(agregadoFromApi({ ...api, presentation_motion: 'rotate' }).presentationMotion).toBeUndefined();

    // absent on write → no wire key (backend NULLs the column on update)
    expect(agregadoToApi(base).presentation_motion).toBeUndefined();
  });

  it('maps material camelCase ↔ snake_case', () => {
    const m: MaterialBoard = {
      id: 'm1',
      code: 'TAB-1',
      name: 'Board',
      manufacturer: 'Arauco',
      categoryId: 'mc-1',
      widthMm: 1830,
      lengthMm: 2440,
      thicknessMm: 15,
      grainDefault: true,
      boardPrice: 100,
      wastePercent: 10,
      costPerM2: 25,
      defaultEdgeBandId: 'edge-1',
      active: true,
    };
    const api = materialToApi(m);
    expect(api.width_mm).toBe(1830);
    expect(api.board_price).toBe(100);
    expect(api.default_edge_band_id).toBe('edge-1');
    expect(api.manufacturer).toBe('Arauco');
    expect(api.category_id).toBe('mc-1');
    expect(materialFromApi(api as Record<string, unknown>)).toMatchObject({
      widthMm: 1830,
      boardPrice: 100,
      grainDefault: true,
      defaultEdgeBandId: 'edge-1',
      manufacturer: 'Arauco',
      categoryId: 'mc-1',
    });
    // Datos previos a F142 sin manufacturer/category → undefined en la entidad.
    const { manufacturer: _m, categoryId: _c, ...legacyRaw } = m;
    const legacy = materialFromApi(legacyRaw as unknown as Record<string, unknown>);
    expect(legacy.manufacturer).toBeUndefined();
    expect(legacy.categoryId).toBeUndefined();
    // Los writes legacy nunca rompen la validación del server: vacío → unset.
    expect(materialToApi(legacy).manufacturer).toBe(MATERIAL_MANUFACTURER_UNSET);
  });

  it('round-trips PBR finish properties (roughness, metalness, clearcoat)', () => {
    const m: MaterialBoard = {
      id: 'm-pbr',
      code: 'TAB-GLOSS',
      name: 'Blanco Alto Brillo',
      widthMm: 1830,
      lengthMm: 2440,
      thicknessMm: 18,
      grainDefault: false,
      boardPrice: 150,
      wastePercent: 10,
      costPerM2: 35,
      previewColor: '#ffffff',
      previewRoughness: 0.08,
      previewMetalness: 0.1,
      previewClearcoat: 0.85,
      active: true,
    };
    const api = materialToApi(m);
    expect(api.preview_roughness).toBe(0.08);
    expect(api.preview_metalness).toBe(0.1);
    expect(api.preview_clearcoat).toBe(0.85);

    const round = materialFromApi(api as Record<string, unknown>);
    expect(round.previewRoughness).toBe(0.08);
    expect(round.previewMetalness).toBe(0.1);
    expect(round.previewClearcoat).toBe(0.85);

    // Test zero values are preserved (e.g. 0 roughness for perfect mirror)
    const mZero: MaterialBoard = {
      ...m,
      previewRoughness: 0,
      previewMetalness: 0,
      previewClearcoat: 0,
    };
    const roundZero = materialFromApi(materialToApi(mZero) as Record<string, unknown>);
    expect(roundZero.previewRoughness).toBe(0);
    expect(roundZero.previewMetalness).toBe(0);
    expect(roundZero.previewClearcoat).toBe(0);
  });

  it('round-trips texture tile size X/Y mm', () => {
    const m: MaterialBoard = {
      id: 'm2',
      code: 'MAD-1',
      name: 'Maderado',
      widthMm: 1830,
      lengthMm: 2440,
      thicknessMm: 18,
      grainDefault: true,
      boardPrice: 120,
      wastePercent: 8,
      costPerM2: 30,
      previewTextureUrl: '/api/media/wood.webp',
      previewTextureTileWidthMm: 400,
      previewTextureTileLengthMm: 600,
      active: true,
    };
    const api = materialToApi(m);
    expect(api.preview_texture_tile_width_mm).toBe(400);
    expect(api.preview_texture_tile_length_mm).toBe(600);
    expect(materialFromApi(api as Record<string, unknown>)).toMatchObject({
      previewTextureUrl: '/api/media/wood.webp',
      previewTextureTileWidthMm: 400,
      previewTextureTileLengthMm: 600,
    });
  });

  it('maps module components + structureId to API and back', () => {
    const mod: Module = {
      id: 'mod1',
      code: 'GAB-01',
      name: 'Gab',
      categoryId: 'cat1',
      structureId: 'struct-1',
      components: [
        { componentId: 'comp-1', quantity: 2, placementOverride: 'puerta' },
      ],
      baseLaborCost: 50,
      hardwareLines: [
        {
          id: 'h1',
          quantity: 2,
          optionRole: 'BISAGRA',
          hardwareId: 'hw1',
        },
      ],
    };
    const api = moduleToApi(mod);
    expect(api.base_labor_cost).toBe(50);
    expect(api.categoryId).toBe('cat1');
    expect(api.structure_id).toBe('struct-1');
    const comps = api.components as Record<string, unknown>[];
    expect(comps[0]?.componentId).toBe('comp-1');
    expect(comps[0]?.quantity).toBe(2);
    const lines = api.hardware_lines as Record<string, unknown>[];
    expect(lines[0]?.hardware_id).toBe('hw1');

    const round = moduleFromApi(api as Record<string, unknown>);
    expect(round.structureId).toBe('struct-1');
    expect(round.components?.[0]?.componentId).toBe('comp-1');
    expect(round.components?.[0]?.quantity).toBe(2);
    expect(round.baseLaborCost).toBe(50);
    expect(round.hardwareLines[0]?.hardwareId).toBe('hw1');
  });

  it('round-trips the module version and keeps legacy payloads versionless (#497)', () => {
    const mod: Module = {
      id: 'mod-497',
      code: 'M-497',
      name: 'Gabinete versionado',
      baseLaborCost: 0,
      hardwareLines: [],
      version: 7,
    };
    const api = moduleToApi(mod);
    expect(api.version).toBe(7);
    const round = moduleFromApi(api as Record<string, unknown>);
    expect(round.version).toBe(7);

    // A payload without a version (legacy backend) stays versionless so the
    // repository can fail closed instead of blind-writing.
    const legacy = moduleFromApi({ ...api, version: undefined });
    expect(legacy.version).toBeUndefined();
  });

  it('round-trips module parameter_definitions verbatim (#905)', () => {
    const mod: Module = {
      id: 'mod-905',
      code: 'M-905',
      name: 'Gabinete 905',
      baseLaborCost: 0,
      hardwareLines: [],
      parameterDefinitions: [
        {
          name: 'baseJointStations',
          label: 'Fijaciones base por unión',
          sortOrder: 10,
          type: 'number',
          defaultValue: 3,
          required: true,
          unit: 'count',
          category: 'configuration',
          integer: true,
          binding: {
            version: 1,
            kind: 'structureRelationship',
            componentId: 'comp-floor',
            relationship: {
              kind: 'floor-side',
              sourceRole: 'floor-edge',
              targets: [{ componentId: 'comp-side', role: 'inside-face', face: 'front' }],
              station: { startMarginMm: 40, endMarginMm: 40 },
            },
          },
        },
      ],
    } as unknown as Module;
    const api = moduleToApi(mod);
    const definitions = api.parameter_definitions as Record<string, unknown>[];
    expect(definitions).toHaveLength(1);
    expect(definitions[0]?.name).toBe('baseJointStations');
    const binding = definitions[0]?.binding as Record<string, unknown>;
    expect(binding.kind).toBe('structureRelationship');

    const round = moduleFromApi(api as Record<string, unknown>);
    expect(round.parameterDefinitions).toEqual(mod.parameterDefinitions);
  });

  it('round-trips structure component spatial overrides (slice 3)', () => {
    const st: Structure = {
      id: 's1',
      code: 'EST-01',
      name: 'Cuerpo',
      components: [
        {
          componentId: 'lat-1',
          quantity: 1,
          placementOverride: 'lateral_izquierdo',
          overrides: {
            xFormula: '0',
            yFormula: '0',
            zFormula: '0',
            lengthFormula: 'PH',
            widthFormula: 'PD',
            rotateX: 90,
            rotateY: 180,
            rotateZ: 90,
          },
        },
      ],
    };
    const api = structureToApi(st);
    const comps = api.components as Record<string, unknown>[];
    expect(comps[0]?.overrides).toMatchObject({
      xFormula: '0',
      lengthFormula: 'PH',
      rotateX: 90,
      rotateY: 180,
      rotateZ: 90,
    });
    const round = structureFromApi(api as Record<string, unknown>);
    expect(round.components?.[0]?.overrides).toEqual({
      edges: undefined,
      notes: undefined,
      lengthFormula: 'PH',
      widthFormula: 'PD',
      xFormula: '0',
      yFormula: '0',
      zFormula: '0',
      rotateX: 90,
      rotateY: 180,
      rotateZ: 90,
    });
  });

  it('sorts categories parents before children', () => {
    const cats: ModuleCategory[] = [
      { id: 'child', name: 'Child', parentId: 'root', sortOrder: 0 },
      { id: 'root', name: 'Root', sortOrder: 0 },
      { id: 'grand', name: 'Grand', parentId: 'child', sortOrder: 0 },
    ];
    expect(sortCategoriesForSave(cats).map((c) => c.id)).toEqual([
      'root',
      'child',
      'grand',
    ]);
  });

  it('maps project customerId and items', () => {
    const p: Project = {
      id: 'pr1',
      name: 'Cotiz',
      customerId: 'c1',
      currency: 'UYU',
      marginFactor: 1.4,
      laborFixedCost: 100,
      status: 'draft',
      projectLevelChoices: { INTERIOR: 'mat1', FRENTE: 'mat2' },
      items: [
        {
          id: 'i1',
          moduleId: 'm1',
          quantity: 2,
          optionChoices: { INTERIOR: 'mat1' },
        },
      ],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const api = projectToApi(p);
    expect(api.customer_id).toBe('c1');
    expect(api.project_level_choices).toEqual({
      INTERIOR: 'mat1',
      FRENTE: 'mat2',
    });
    expect(projectFromApi(api as Record<string, unknown>).projectLevelChoices).toEqual({
      INTERIOR: 'mat1',
      FRENTE: 'mat2',
    });
    const items = api.items as Record<string, unknown>[];
    expect(items[0]?.module_id).toBe('m1');
    expect(projectFromApi(api as Record<string, unknown>).customerId).toBe('c1');
    expect(api.authoring_surface).toBe('sketchup');
    expect(projectFromApi(api as Record<string, unknown>).authoringSurface).toBe('sketchup');

    const pProyectar = { ...p, authoringSurface: 'proyectar' as const };
    const apiProyectar = projectToApi(pProyectar);
    expect(apiProyectar.authoring_surface).toBe('proyectar');
    expect(projectFromApi(apiProyectar as Record<string, unknown>).authoringSurface).toBe('proyectar');
  });

  it('#1704: the item\'s own measures travel to the server and back', () => {
    const base = { id: 'pr-dims', name: 'A medida', customer_id: 'c1', currency: 'MXN', status: 'draft' };
    const item = { id: 'i1', module_id: 'm1', quantity: 1, option_choices: {} };
    const p = projectFromApi({
      ...base,
      items: [{ ...item, custom_dims: { widthMm: 600, heightMm: 2100, depthMm: 560 } }, { ...item, id: 'i2' }],
    });
    expect(p.items[0]!.customDims).toEqual({ widthMm: 600, heightMm: 2100, depthMm: 560 });
    expect(p.items[1]!).not.toHaveProperty('customDims');

    const out = projectToApi(p).items as Record<string, unknown>[];
    expect(out[0]!.custom_dims).toEqual({ widthMm: 600, heightMm: 2100, depthMm: 560 });
    // null clears the measure: the item goes back to its preset/module envelope.
    expect(out[1]!.custom_dims).toBeNull();

    // A malformed stored measure fails loudly instead of pricing the envelope.
    expect(() =>
      projectFromApi({ ...base, items: [{ ...item, custom_dims: { widthMm: 600, heightMm: 0, depthMm: 560 } }] }),
    ).toThrow(/custom_dims inválido/);
    // Whole millimetres only, as the server stores them.
    expect(() =>
      projectFromApi({ ...base, items: [{ ...item, custom_dims: { widthMm: 600.5, heightMm: 2100, depthMm: 560 } }] }),
    ).toThrow(/custom_dims inválido/);
  });

  it('#1704 review: a template keeps its items\' own measures', () => {
    const template = projectTemplateFromApi({
      id: 't1',
      name: 'Despensa a medida',
      items: [{ id: 'i1', module_id: 'm1', quantity: 1, custom_dims: { widthMm: 600, heightMm: 2100, depthMm: 560 } }],
    });
    expect(template.items[0]!.customDims).toEqual({ widthMm: 600, heightMm: 2100, depthMm: 560 });
    const out = projectTemplateToApi(template).items as Record<string, unknown>[];
    expect(out[0]!.custom_dims).toEqual({ widthMm: 600, heightMm: 2100, depthMm: 560 });
  });

  it('#1599: reads the server-stamped dev-mode mark and never writes it back', () => {
    const base = { id: 'pr-dev', name: 'Dev', customer_id: 'c1', currency: 'MXN', status: 'draft', items: [] };
    const marked = projectFromApi({ ...base, dev_mode_marked_at: '2026-11-03T15:00:00Z' });
    expect(marked.devModeMarkedAt).toBe('2026-11-03T15:00:00Z');
    expect(projectFromApi(base).devModeMarkedAt).toBeUndefined();
    expect(projectFromApi({ ...base, dev_mode_marked_at: null }).devModeMarkedAt).toBeUndefined();
    const out = projectToApi(marked) as Record<string, unknown>;
    expect(out).not.toHaveProperty('dev_mode_marked_at');
    expect(out).not.toHaveProperty('devModeMarkedAt');
  });

  it('narrows the server-owned Digital Thread context projection to booleans', () => {
    const raw = {
      id: 'pr-dt',
      name: 'DT projection',
      customer_id: 'c1',
      status: 'accepted',
      items: [],
      has_digital_thread_context: false,
    };

    expect(projectFromApi(raw).hasDigitalThreadContext).toBe(false);
    expect(
      projectFromApi({
        ...raw,
        has_digital_thread_context: true,
      }).hasDigitalThreadContext,
    ).toBe(true);
    expect(
      projectFromApi({
        ...raw,
        has_digital_thread_context: 'false',
      }).hasDigitalThreadContext,
    ).toBeUndefined();
    expect(
      projectFromApi({
        ...raw,
        has_digital_thread_context: null,
        hasDigitalThreadContext: false,
      }).hasDigitalThreadContext,
    ).toBe(false);
    expect(
      projectToApi({
        ...projectFromApi(raw),
        hasDigitalThreadContext: true,
      }),
    ).not.toHaveProperty('has_digital_thread_context');
  });

  it('round-trips module baseMode + baseClearanceMm (zoclo)', () => {
    const mod: Module = {
      id: 'mod-z',
      code: 'BAJO-Z',
      name: 'Bajo con zoclo',
      furnitureType: 'inferior',
      baseMode: 'plinth_board',
      baseClearanceMm: 120,
      hardwareLines: [],
    };
    const api = moduleToApi(mod);
    expect(api.base_mode).toBe('plinth_board');
    expect(api.base_clearance_mm).toBe(120);
    const round = moduleFromApi(api as Record<string, unknown>);
    expect(round.baseMode).toBe('plinth_board');
    expect(round.baseClearanceMm).toBe(120);
  });

  it('round-trips panel furnitureType + panelThicknessDim (#1496)', () => {
    const mod: Module = {
      id: 'mod-panel',
      code: 'TER-COST',
      name: 'Panel Costado',
      furnitureType: 'panel',
      panelThicknessDim: 'width',
      externalDims: { width: 15, height: 720, depth: 560 },
      hardwareLines: [],
    };
    const api = moduleToApi(mod);
    expect(api.furniture_type).toBe('panel');
    expect(api.panel_thickness_dim).toBe('width');
    const round = moduleFromApi(api as Record<string, unknown>);
    expect(round.furnitureType).toBe('panel');
    expect(round.panelThicknessDim).toBe('width');

    // Eje desconocido → no declarado (fail-closed del mapper)
    const invalid = moduleFromApi({
      ...mod,
      id: 'mod-panel-2',
      panel_thickness_dim: 'diagonal',
    } as unknown as Record<string, unknown>);
    expect(invalid.panelThicknessDim).toBeUndefined();

    // Sin eje → campo ausente, no ''
    const noAxis = moduleFromApi({
      ...mod,
      id: 'mod-panel-3',
      panel_thickness_dim: '',
    } as unknown as Record<string, unknown>);
    expect(noAxis.panelThicknessDim).toBeUndefined();
    expect(moduleToApi(noAxis).panel_thickness_dim).toBe('');
  });

  it('round-trips module furnitureType (snake + camel read) (#109)', () => {
    const mod: Module = {
      id: 'mod1',
      code: 'ALA-01',
      name: 'Alacena',
      furnitureType: 'superior',
      hardwareLines: [],
    };
    const api = moduleToApi(mod);
    expect(api.furniture_type).toBe('superior');
    const round = moduleFromApi(api as Record<string, unknown>);
    expect(round.furnitureType).toBe('superior');

    // camelCase read path (legacy / JS shell) — snake key absent
    const { furniture_type: _omit, ...apiNoSnake } = api as Record<string, unknown>;
    const camel = moduleFromApi({ ...apiNoSnake, furnitureType: 'alto' });
    expect(camel.furnitureType).toBe('alto');

    // Invalid value → undefined (treated as legacy inferior)
    const invalid = moduleFromApi({
      id: 'x',
      code: 'X',
      name: 'X',
      furniture_type: 'bogus',
      hardware_lines: [],
    } as Record<string, unknown>);
    expect(invalid.furnitureType).toBeUndefined();
  });

  it('round-trips project measureDefaults keyed by furnitureType (#109)', () => {
    const p: Project = {
      id: 'pr1',
      name: 'Cotiz',
      customerId: 'c1',
      currency: 'MXN',
      marginFactor: 1.35,
      laborFixedCost: 0,
      status: 'draft',
      measureDefaults: {
        inferior: { depth: 560, height: 720 },
        superior: { depth: 320 },
      },
      items: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const api = projectToApi(p);
    expect(api.measure_defaults).toEqual({
      inferior: { depth: 560, height: 720 },
      superior: { depth: 320 },
    });
    const round = projectFromApi(api as Record<string, unknown>);
    expect(round.measureDefaults).toEqual({
      inferior: { depth: 560, height: 720 },
      superior: { depth: 320 },
    });
  });

  it('round-trips kitchen plan underlay', () => {
    const p: Project = {
      id: 'pr-underlay',
      name: 'Con plano',
      customerId: 'c1',
      currency: 'UYU',
      marginFactor: 1.5,
      laborFixedCost: 0,
      status: 'draft',
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [],
        underlay: {
          imageUrl: '/api/media/plan.png',
          widthMm: 5000,
          heightMm: 4000,
          originXMm: 0,
          originYMm: 0,
          opacity: 0.4,
          fileName: 'plan.png',
        },
      },
      items: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const api = projectToApi(p);
    const kl = api.kitchen_layout as Record<string, unknown>;
    const u = kl.underlay as Record<string, unknown>;
    expect(u.image_url).toBe('/api/media/plan.png');
    expect(u.width_mm).toBe(5000);
    const round = projectFromApi(api as Record<string, unknown>);
    expect(round.kitchenLayout?.underlay?.imageUrl).toBe('/api/media/plan.png');
    expect(round.kitchenLayout?.underlay?.heightMm).toBe(4000);
  });

  it('round-trips multi-space kitchen layouts', () => {
    const p: Project = {
      id: 'pr-multi',
      name: 'Cocina + Baño',
      customerId: 'c1',
      currency: 'UYU',
      marginFactor: 1.5,
      laborFixedCost: 0,
      status: 'draft',
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [
          {
            itemId: 'i1',
            instanceIndex: 0,
            wallId: 'w1',
            offsetMm: 0,
            elevation: 'floor',
          },
        ],
        activeSpaceId: 'sp-cocina',
        spaces: [
          {
            id: 'sp-cocina',
            name: 'Cocina',
            walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
            placements: [
              {
                itemId: 'i1',
                instanceIndex: 0,
                wallId: 'w1',
                offsetMm: 0,
                elevation: 'floor',
              },
            ],
          },
          {
            id: 'sp-bath',
            name: 'Baño',
            walls: [{ id: 'wb', lengthMm: 2000, angleDeg: 0 }],
            placements: [
              {
                itemId: 'i2',
                instanceIndex: 0,
                wallId: 'wb',
                offsetMm: 100,
                elevation: 'floor',
              },
            ],
          },
        ],
      },
      items: [
        { id: 'i1', moduleId: 'm1', quantity: 1, optionChoices: {} },
        { id: 'i2', moduleId: 'm1', quantity: 1, optionChoices: {} },
      ],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const api = projectToApi(p);
    const kl = api.kitchen_layout as Record<string, unknown>;
    expect(kl.active_space_id).toBe('sp-cocina');
    const spaces = kl.spaces as Record<string, unknown>[];
    expect(spaces).toHaveLength(2);
    expect(spaces[1]!.name).toBe('Baño');

    const round = projectFromApi(api as Record<string, unknown>);
    expect(round.kitchenLayout?.spaces).toHaveLength(2);
    expect(round.kitchenLayout?.spaces?.[1]?.placements[0]?.itemId).toBe('i2');
    expect(round.kitchenLayout?.activeSpaceId).toBe('sp-cocina');
  });

  it('round-trips wall openings (F145) and tolera walls sin openings', () => {
    const withOpenings: KitchenWall = {
      id: 'w1',
      lengthMm: 3000,
      angleDeg: 0,
      openings: [
        { id: 'o1', kind: 'window', offsetMm: 1000, widthMm: 1200, heightMm: 1200, sillMm: 900 },
        { id: 'o2', kind: 'door', offsetMm: 0, widthMm: 900 },
      ],
    };
    const p: Project = {
      id: 'pr-openings',
      name: 'Huecos',
      customerId: 'c1',
      currency: 'UYU',
      marginFactor: 1.5,
      laborFixedCost: 0,
      status: 'draft',
      kitchenLayout: {
        walls: [withOpenings, { id: 'w2', lengthMm: 2000, angleDeg: 90 }],
        placements: [],
      },
      items: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const api = projectToApi(p);
    const kl = api.kitchen_layout as Record<string, unknown>;
    const walls = kl.walls as Record<string, unknown>[];
    expect(walls[0]!.openings).toEqual([
      { id: 'o1', kind: 'window', offset_mm: 1000, width_mm: 1200, height_mm: 1200, sill_mm: 900 },
      { id: 'o2', kind: 'door', offset_mm: 0, width_mm: 900, height_mm: null, sill_mm: null },
    ]);
    // Wall sin openings serializa [] (no null) y round-trip no la inventa.
    expect(walls[1]!.openings).toEqual([]);

    const round = projectFromApi(api as Record<string, unknown>);
    const w1 = round.kitchenLayout?.walls[0]!;
    expect(w1.openings).toHaveLength(2);
    expect(w1.openings?.[0]).toEqual({
      id: 'o1', kind: 'window', offsetMm: 1000, widthMm: 1200, heightMm: 1200, sillMm: 900,
    });
    expect(w1.openings?.[1]?.heightMm).toBeUndefined();
    expect(round.kitchenLayout?.walls[1]!.openings).toBeUndefined();
  });

  it('round-trips free-place (island) kitchen placements', () => {
    const p: Project = {
      id: 'pr-free',
      name: 'Con isla',
      customerId: 'c1',
      currency: 'UYU',
      marginFactor: 1.5,
      laborFixedCost: 0,
      status: 'draft',
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [
          {
            itemId: 'i1',
            instanceIndex: 0,
            wallId: '',
            offsetMm: 0,
            elevation: 'floor',
            mode: 'free',
            freeXMm: 1400,
            freeYMm: 1100,
            freeYawDeg: 90,
          },
        ],
      },
      items: [
        {
          id: 'i1',
          moduleId: 'm1',
          quantity: 1,
          optionChoices: {},
        },
      ],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const api = projectToApi(p);
    const kl = api.kitchen_layout as Record<string, unknown>;
    const placements = kl.placements as Record<string, unknown>[];
    expect(placements[0]!.mode).toBe('free');
    expect(placements[0]!.free_x_mm).toBe(1400);
    expect(placements[0]!.free_y_mm).toBe(1100);
    expect(placements[0]!.free_yaw_deg).toBe(90);

    const round = projectFromApi(api as Record<string, unknown>);
    const free = round.kitchenLayout?.placements[0];
    expect(free?.mode).toBe('free');
    expect(free?.freeXMm).toBe(1400);
    expect(free?.freeYMm).toBe(1100);
    expect(free?.freeYawDeg).toBe(90);
  });

  it('omits measure_defaults when empty and reads camelCase (#109)', () => {
    const p: Project = {
      id: 'pr1',
      name: 'Cotiz',
      customerId: 'c1',
      currency: 'MXN',
      marginFactor: 1.35,
      laborFixedCost: 0,
      status: 'draft',
      items: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    expect(projectToApi(p).measure_defaults).toBeNull();
    expect(projectFromApi({ ...p }).measureDefaults).toBeUndefined();

    // camelCase read + partial dims (only height)
    const fromCamel = projectFromApi({
      ...p,
      measureDefaults: { alto: { height: 2100 } },
    } as Record<string, unknown>);
    expect(fromCamel.measureDefaults).toEqual({ alto: { height: 2100 } });

    // zero/negative dims are dropped (treated as unset)
    const zeroDropped = projectFromApi({
      ...p,
      measure_defaults: { inferior: { depth: 0, height: 720 } },
    } as Record<string, unknown>);
    expect(zeroDropped.measureDefaults).toEqual({ inferior: { height: 720 } });
  });

  it('categoryToApi keeps parentId camelCase for Go', () => {
    expect(
      categoryToApi({
        id: 'c1',
        name: 'Root',
        sortOrder: 2,
      }),
    ).toEqual({ id: 'c1', name: 'Root', parentId: '', sortOrder: 2 });
  });

  it('maps breakdown snake_case (Go calculate) to camelCase', () => {
    const api = {
      materials_cost: 100.5,
      edge_total: 12.25,
      hardware_total: 8,
      direct_cost: 120.75,
      labor_modular: 40,
      labor_fixed_cost: 15.5,
      margin_factor: 1.35,
      sale_price: 200.1,
    };
    const bd = breakdownFromApi(api as Record<string, unknown>);
    expect(bd).toEqual({
      materialsCost: 100.5,
      edgeTotal: 12.25,
      hardwareTotal: 8,
      directCost: 120.75,
      laborModular: 40,
      laborFixedCost: 15.5,
      marginFactor: 1.35,
      salePrice: 200.1,
    });
  });

  it('says why a store without the costs of its factory has no price (#455)', () => {
    expect(breakdownFromApi({ sale_price: 0, price_missing: 'Falta el precio' }).priceMissing).toBe('Falta el precio');
    expect(breakdownFromApi({ sale_price: 10 })).not.toHaveProperty('priceMissing');
    expect(workshopSettingsFromApi({ catalog_costs_withheld: true }).catalogCostsWithheld).toBe(true);
    expect(workshopSettingsFromApi({ catalog_recipes_withheld: true }).catalogRecipesWithheld).toBe(true);
    expect(workshopSettingsFromApi({})).not.toHaveProperty('catalogRecipesWithheld');
    expect(workshopSettingsFromApi({})).not.toHaveProperty('catalogCostsWithheld');
    expect(workshopSettingsToApi(workshopSettingsFromApi({ catalog_costs_withheld: true }))).not.toHaveProperty('catalog_costs_withheld');
  });

  it('breakdownFromApi tolerates missing fields', () => {
    const bd = breakdownFromApi({});
    expect(bd.materialsCost).toBe(0);
    expect(bd.salePrice).toBe(0);
    // marginFactor defaults to 1 (no margin) rather than 0 (which would zero the price).
    expect(bd.marginFactor).toBe(1);
  });

  it('round-trips structure revision + history (#108)', () => {
    const st: Structure = {
      id: 's1',
      code: 'EST-1',
      name: 'Body',
      externalDims: { width: 600, height: 720, depth: 560 },
      revision: 3,
      history: [
        {
          revision: 2,
          code: 'EST-1',
          name: 'Body v2',
          externalDims: { width: 600, height: 700, depth: 560 },
        },
        {
          revision: 1,
          code: 'EST-1',
          name: 'Body v1',
        },
      ],
      active: true,
    };
    const api = structureToApi(st);
    expect(api.revision).toBe(3);
    const history = api.history as Record<string, unknown>[];
    expect(history).toHaveLength(2);
    expect(history[0]?.revision).toBe(2);
    expect(history[0]?.width_mm).toBe(600);
    expect(history[0]?.height_mm).toBe(700);
    expect(history[1]?.revision).toBe(1);

    const round = structureFromApi(api as Record<string, unknown>);
    expect(round.revision).toBe(3);
    expect(round.history).toHaveLength(2);
    expect(round.history?.[0]?.revision).toBe(2);
    expect(round.history?.[0]?.externalDims?.height).toBe(700);
    expect(round.history?.[1]?.name).toBe('Body v1');
  });

  it('structureToApi defaults missing revision to 1 (#108 legacy payloads)', () => {
    // Legacy structures that never carried a revision must be emitted as
    // revision: 1 so the Go backend never sees a zero revision.
    const st: Structure = {
      id: 's-legacy',
      code: 'EST-OLD',
      name: 'Legacy',
      active: true,
    };
    const api = structureToApi(st);
    expect(api.revision).toBe(1);
    expect(api.history).toEqual([]);
  });

  it('structureFromApi defaults missing revision/history safely (#108)', () => {
    const round = structureFromApi({
      id: 's2',
      code: 'EST-2',
      name: 'Body',
      // no revision, no history — must default, never throw
    });
    expect(round.revision).toBe(1);
    expect(round.history).toBeUndefined();
  });

  it('round-trips project item structureRevisionPin (#108)', () => {
    const p: Project = {
      id: 'pr-pin',
      name: 'Cotiz',
      customerId: 'c1',
      currency: 'MXN',
      marginFactor: 1.35,
      laborFixedCost: 0,
      status: 'quoted',
      items: [
        {
          id: 'i-pinned',
          moduleId: 'm1',
          quantity: 1,
          optionChoices: {},
          structureRevisionPin: 3,
        },
        {
          id: 'i-live',
          moduleId: 'm2',
          quantity: 1,
          optionChoices: {},
          // no pin — live revision
        },
      ],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const api = projectToApi(p);
    const items = api.items as Record<string, unknown>[];
    expect(items[0]?.structure_revision_pin).toBe(3);
    // Unpinned → null on the wire (nullable number, not undefined).
    expect(items[1]?.structure_revision_pin).toBeNull();

    const round = projectFromApi(api as Record<string, unknown>);
    expect(round.items[0]?.structureRevisionPin).toBe(3);
    expect(round.items[1]?.structureRevisionPin).toBeUndefined();
  });

  it('projectFromApi tolerates null/absent structure_revision_pin (#108)', () => {
    // Go backend emits `null` for the nullable column; older payloads omit it.
    const fromNull = projectFromApi({
      id: 'p',
      name: 'n',
      customer_id: 'c',
      currency: 'MXN',
      margin_factor: 1.35,
      labor_fixed_cost: 0,
      status: 'draft',
      items: [
        {
          id: 'i',
          module_id: 'm',
          quantity: 1,
          option_choices: {},
          structure_revision_pin: null,
        },
      ],
    });
    expect(fromNull.items[0]?.structureRevisionPin).toBeUndefined();
  });

  it('round-trips project item baseMode (F087)', () => {
    const p: Project = {
      id: 'pr-base',
      name: 'Cotiz',
      customerId: 'c1',
      currency: 'MXN',
      marginFactor: 1.35,
      laborFixedCost: 0,
      status: 'draft',
      items: [
        {
          id: 'i-strip',
          moduleId: 'm1',
          quantity: 1,
          optionChoices: {},
          baseMode: 'plinth_strip',
        },
        {
          id: 'i-default',
          moduleId: 'm2',
          quantity: 1,
          optionChoices: {},
          // no baseMode — module default
        },
      ],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const api = projectToApi(p);
    const items = api.items as Record<string, unknown>[];
    expect(items[0]?.base_mode).toBe('plinth_strip');
    // No override → '' on the wire (module default).
    expect(items[1]?.base_mode).toBe('');

    const round = projectFromApi(api as Record<string, unknown>);
    expect(round.items[0]?.baseMode).toBe('plinth_strip');
    expect(round.items[1]?.baseMode).toBeUndefined();
  });

  it('projectFromApi rejects unknown base_mode values (F087)', () => {
    const round = projectFromApi({
      id: 'p',
      name: 'n',
      customer_id: 'c',
      currency: 'MXN',
      margin_factor: 1.35,
      labor_fixed_cost: 0,
      status: 'draft',
      items: [
        {
          id: 'i',
          module_id: 'm',
          quantity: 1,
          option_choices: {},
          base_mode: 'floating',
        },
      ],
    });
    expect(round.items[0]?.baseMode).toBeUndefined();
  });
});

describe('component formula mappers', () => {
  it('round-trips component length/width formulas', () => {
    const c: Component = {
      id: 'c1',
      code: 'COM-1',
      name: 'Puerta',
      placement: 'puerta',
      geometry: {
        kind: 'rectangular_board',
        lengthMm: 700,
        widthMm: 300,
        thicknessMm: 18,
        lengthFormula: 'H-3',
        widthFormula: 'W/2-2',
      },
      defaultEdges: [
        { side: 'L1', enabled: true },
        { side: 'L2', enabled: true },
        { side: 'W1', enabled: false },
        { side: 'W2', enabled: false },
      ],
      optionRoles: ['FRENTE'],
      active: true,
    };
    const api = componentToApi(c);
    expect(api.length_formula).toBe('H-3');
    expect(api.width_formula).toBe('W/2-2');
    const round = componentFromApi(api as Record<string, unknown>);
    expect(round.geometry.lengthFormula).toBe('H-3');
    expect(round.geometry.widthFormula).toBe('W/2-2');
  });

  it('round-trips component spatial formulas and rotates', () => {
    const c: Component = {
      id: 'c-spatial',
      code: 'LAT',
      name: 'Lateral',
      placement: 'lateral_izquierdo',
      geometry: {
        kind: 'rectangular_board',
        lengthMm: 720,
        widthMm: 560,
        thicknessMm: 18,
        lengthFormula: 'PH',
        widthFormula: 'PD',
      },
      defaultEdges: [],
      optionRoles: ['INTERIOR'],
      active: true,
      xFormula: '0',
      yFormula: 'T',
      zFormula: 'PH/2',
      rotateX: 90,
      rotateY: 90,
      rotateZ: 0,
    };
    const api = componentToApi(c);
    expect(api.x_formula).toBe('0');
    expect(api.y_formula).toBe('T');
    expect(api.z_formula).toBe('PH/2');
    expect(api.rotate_x).toBe(90);
    expect(api.rotate_y).toBe(90);
    const round = componentFromApi(api as Record<string, unknown>);
    expect(round.xFormula).toBe('0');
    expect(round.yFormula).toBe('T');
    expect(round.zFormula).toBe('PH/2');
    expect(round.rotateX).toBe(90);
    expect(round.rotateY).toBe(90);
    expect(round.rotateZ).toBe(0);
  });

  it('round-trips module component instance formula overrides', () => {
    const mod: Module = {
      id: 'mod1',
      code: 'GAB-01',
      name: 'Gab',
      structureId: 'struct-1',
      components: [
        {
          componentId: 'comp-1',
          quantity: 1,
          placementOverride: 'puerta',
          overrides: {
            lengthFormula: 'H-5',
            widthFormula: 'W-10',
            xFormula: 'T',
            zFormula: '100',
            rotateY: 0,
          },
        },
      ],
      hardwareLines: [],
    };
    const api = moduleToApi(mod);
    const comps = api.components as Record<string, unknown>[];
    // #497 T3: the legacy snake_case duplicates are gone from the wire —
    // formulas live only in the camelCase overrides bag the server reads.
    expect(comps[0]?.length_formula).toBeUndefined();
    const overrides = comps[0]?.overrides as Record<string, unknown>;
    expect(overrides.lengthFormula).toBe('H-5');
    expect(overrides.xFormula).toBe('T');
    const round = moduleFromApi(api as Record<string, unknown>);
    expect(round.components?.[0]?.overrides?.lengthFormula).toBe('H-5');
    expect(round.components?.[0]?.overrides?.widthFormula).toBe('W-10');
    expect(round.components?.[0]?.overrides?.xFormula).toBe('T');
    expect(round.components?.[0]?.overrides?.zFormula).toBe('100');
    expect(round.components?.[0]?.overrides?.rotateY).toBe(0);
  });
});

describe('apiMappers — project templates (#110)', () => {
  it('round-trips ProjectTemplate with items + kitchenLayout + measureDefaults', () => {
    const t: ProjectTemplate = {
      id: 'tmpl-1',
      name: 'Cocina estándar 3 m',
      currency: 'MXN',
      marginFactor: 1.4,
      laborFixedCost: 100,
      items: [
        {
          id: 'ti-1',
          moduleId: 'mod-gab',
          quantity: 2,
          optionChoices: { INTERIOR: 'mat-a' },
          measurePresetId: 'preset-560',
        },
      ],
      projectLevelChoices: { INTERIOR: 'mat-a' },
      measureDefaults: { inferior: { depth: 560, height: 720 } },
      kitchenLayout: {
        walls: [
          { id: 'w1', lengthMm: 3000, angleDeg: 0 },
        ],
        placements: [
          {
            itemId: 'ti-1',
            instanceIndex: 0,
            wallId: 'w1',
            offsetMm: 0,
            elevation: 'floor',
          },
        ],
      },
      installationChecklist: [
        { id: 'c1', label: 'Verificar', done: false },
      ],
      notes: 'Template de cocina',
      createdAt: '2026-07-01T00:00:00.000Z',
      updatedAt: '2026-07-01T00:00:00.000Z',
    };
    const api = projectTemplateToApi(t);
    expect(api.name).toBe('Cocina estándar 3 m');
    expect(api.margin_factor).toBe(1.4);
    expect(api.measure_defaults).toEqual({
      inferior: { depth: 560, height: 720 },
    });
    expect(api.kitchen_layout).not.toBeNull();
    // Items carry no structure_revision_pin (templates never pin).
    const items = api.items as Record<string, unknown>[];
    expect(items[0]!.module_id).toBe('mod-gab');
    expect('structure_revision_pin' in items[0]!).toBe(false);

    const round = projectTemplateFromApi(api as Record<string, unknown>);
    expect(round.id).toBe('tmpl-1');
    expect(round.name).toBe('Cocina estándar 3 m');
    expect(round.items).toHaveLength(1);
    expect(round.items[0]!.moduleId).toBe('mod-gab');
    expect(round.items[0]!.measurePresetId).toBe('preset-560');
    expect(round.measureDefaults).toEqual({
      inferior: { depth: 560, height: 720 },
    });
    expect(round.kitchenLayout?.placements[0]!.itemId).toBe('ti-1');
    expect(round.installationChecklist).toEqual([
      { id: 'c1', label: 'Verificar', done: false },
    ]);
  });

  it('omits optionals cleanly and reads camelCase', () => {
    const api = projectTemplateToApi({
      id: 'tmpl-2',
      name: 'Vacía',
      currency: 'UYU',
      marginFactor: 1.35,
      laborFixedCost: 0,
      items: [],
      createdAt: '2026-07-01T00:00:00.000Z',
      updatedAt: '2026-07-01T00:00:00.000Z',
    });
    expect(api.kitchen_layout).toBeNull();
    expect(api.measure_defaults).toBeNull();
    expect(api.installation_checklist).toBeNull();
    expect(api.project_level_choices).toEqual({});

    const round = projectTemplateFromApi(api as Record<string, unknown>);
    expect(round.kitchenLayout).toBeUndefined();
    expect(round.measureDefaults).toBeUndefined();
    expect(round.installationChecklist).toBeUndefined();
    expect(round.projectLevelChoices).toBeUndefined();
    expect(round.items).toEqual([]);
  });

  it('dual-reads snake/camel keys', () => {
    const fromCamel = projectTemplateFromApi({
      id: 't3',
      name: 'X',
      currency: 'MXN',
      marginFactor: 1.5,
      laborFixedCost: 200,
      items: [],
      measureDefaults: { alto: { height: 2100 } },
      createdAt: '2026-07-01T00:00:00.000Z',
      updatedAt: '2026-07-01T00:00:00.000Z',
    } as Record<string, unknown>);
    expect(fromCamel.measureDefaults).toEqual({ alto: { height: 2100 } });
    expect(fromCamel.marginFactor).toBe(1.5);
  });
});

describe('ambient material + kitchen space refs mappers (#4150)', () => {
  it('round-trips an AmbientMaterial with all preview fields', () => {
    const m: AmbientMaterial = {
      id: 'amb-1',
      code: 'CERAM-1',
      name: 'Cerámica blanca',
      active: true,
      surfaceType: 'floor',
      previewColor: '#eeeeee',
      previewTextureUrl: '/api/media/ceram.webp',
      previewTextureTileWidthMm: 400,
      previewTextureTileLengthMm: 400,
      previewRoughness: 0.6,
      previewMetalness: 0.1,
      previewClearcoat: 0.2,
    };
    const api = ambientMaterialToApi(m);
    // snake_case emission (spec #4150)
    expect(api.surface_type).toBe('floor');
    expect(api.preview_color).toBe('#eeeeee');
    expect(api.preview_texture_url).toBe('/api/media/ceram.webp');
    expect(api.preview_texture_tile_width_mm).toBe(400);
    expect(api.preview_roughness).toBe(0.6);
    expect(api.preview_clearcoat).toBe(0.2);

    const round = ambientMaterialFromApi(api as Record<string, unknown>);
    expect(round).toEqual(m);
  });

  it('emits null for omitted preview fields and round-trips to undefined', () => {
    const m: AmbientMaterial = {
      id: 'amb-2',
      code: 'PINT-N',
      name: 'Pared neutra',
      active: false,
      surfaceType: 'wall',
    };
    const api = ambientMaterialToApi(m);
    expect(api.preview_color).toBeNull();
    expect(api.preview_texture_tile_width_mm).toBeNull();
    expect(api.preview_roughness).toBeNull();

    expect(ambientMaterialFromApi(api as Record<string, unknown>)).toEqual(m);
  });

  it('preserves previewRoughness === 0 (valid value, not undefined)', () => {
    const m: AmbientMaterial = {
      id: 'amb-0',
      code: 'GLOSS',
      name: 'Gloss',
      active: true,
      surfaceType: 'wall',
      previewRoughness: 0,
    };
    const round = ambientMaterialFromApi(
      ambientMaterialToApi(m) as Record<string, unknown>,
    );
    expect(round.previewRoughness).toBe(0);
  });

  it('accepts camelCase keys on read (dual-key in)', () => {
    const round = ambientMaterialFromApi({
      id: 'amb-3',
      code: 'WOOD-1',
      name: 'Madera',
      active: true,
      surfaceType: 'floor',
      previewColor: '#3a2a1a',
      previewTextureTileWidthMm: 200,
    });
    expect(round.surfaceType).toBe('floor');
    expect(round.previewColor).toBe('#3a2a1a');
    expect(round.previewTextureTileWidthMm).toBe(200);
  });

  it('catalogFromApi composes ambientMaterials from the part payload', () => {

describe('openingProfileFromApi/ToApi (#1130)', () => {
  it('mapea la familia con geometría ausente = bloqueada, nunca default', () => {
    const cat = catalogFromApi({
      materials: [],
      edges: [],
      hardware: [],
      optionGroups: [],
      modules: [],
      categories: [],
      customers: [],
      opening_profiles: [
        {
          id: 'op-1',
          code: 'GOLA-L-ALU',
          name: 'Gola L aluminio',
          grip_type: 'gola',
          cross_section_shape: 'L',
          compatible_placements: ['top'],
          datasheet_status: 'pending',
          body_modifiers: [{ role: 'top', depth_reduction_mm: 18 }],
          bom_members: { profile: { hardware_id: '', rule: 'interior_width', unit: 'meter' } },
          active: true,
          version: 3,
        },
      ],
    });
    const profile = cat.openingProfiles?.[0];
    expect(profile?.gripType).toBe('gola');
    expect(profile?.datasheetStatus).toBe('pending');
    expect(profile?.frontReductionMm).toBeUndefined();
    expect(profile?.bodyModifiers?.[0]?.depthReductionMm).toBe(18);
    expect(profile?.bomMembers?.profile?.rule).toBe('interior_width');

    const wire = openingProfileToApi(profile!) as Record<string, unknown>;
    expect(wire.grip_type).toBe('gola');
    expect(wire.front_reduction_mm).toBeNull();
    expect((wire.body_modifiers as unknown[]).length).toBe(1);
  });
});

describe('openingProfileFromApi/ToApi — gola v2 (#1530)', () => {
  it('lee material, posiciones, descuentos, uso del servidor y la tira; reescribe la forma v2', () => {
    const profile = openingProfileFromApi({
      id: 'op-it',
      code: 'GOLA-IT',
      name: 'Gola italiana',
      grip_type: 'gola',
      cross_section_shape: 'flat',
      compatible_placements: ['top', 'between'],
      datasheet_status: 'pending',
      door_reduction_mm: 36,
      material: 'melamine',
      positions: ['top', 'between', 'bottom'],
      front_discount_top_mm: 36,
      front_discount_between_mm: null,
      usage: {
        top: { usable: true, missing: [] },
        between: {
          usable: false,
          missing: ['front_discount_between_mm'],
          message: 'No se puede usar entre frentes: falta el descuento',
        },
      },
      body_modifiers: [
        { role: 'lateral', notch_height_mm: 70, notch_depth_source: 'strip_thickness', notch_clearance_mm: 1 },
      ],
      bom_members: { strip: { hardware_id: '', component_id: 'comp-tira', rule: 'interior_width', height_mm: 70 } },
      active: true,
      version: 2,
    });
    expect(profile.material).toBe('melamine');
    expect(profile.positions).toEqual(['top', 'between']);
    expect(profile.frontDiscountTopMm).toBe(36);
    expect(profile.frontDiscountBetweenMm).toBeUndefined();
    expect(profile.usage?.between?.usable).toBe(false);
    expect(profile.usage?.between?.missing).toEqual(['front_discount_between_mm']);
    expect(profile.usage?.top?.usable).toBe(true);
    expect(profile.bomMembers?.strip?.componentId).toBe('comp-tira');
    expect(profile.bomMembers?.strip?.heightMm).toBe(70);
    expect(profile.bodyModifiers?.[0]?.notchDepthSource).toBe('strip_thickness');

    const wire = openingProfileToApi(profile) as Record<string, unknown>;
    expect(wire.material).toBe('melamine');
    expect(wire.positions).toEqual(['top', 'between']);
    expect(wire.front_discount_top_mm).toBe(36);
    expect(wire.front_discount_between_mm).toBeNull();
    const strip = (wire.bom_members as Record<string, Record<string, unknown>>).strip;
    expect(strip).toMatchObject({ component_id: 'comp-tira', height_mm: 70 });
    const notch = (wire.body_modifiers as Record<string, unknown>[])[0];
    expect(notch).toMatchObject({ notch_depth_source: 'strip_thickness', notch_clearance_mm: 1 });
  });

  it('sin material escribe la forma heredada (el servidor deriva los campos v2)', () => {
    const profile = openingProfileFromApi({
      id: 'op-old',
      code: 'GOLA-OLD',
      name: 'Gola vieja',
      grip_type: 'handle',
      compatible_placements: ['top'],
      datasheet_status: 'pending',
      active: false,
      version: 2,
    });
    expect(profile.material).toBeUndefined();
    expect(profile.positions).toEqual([]);
    const wire = openingProfileToApi(profile) as Record<string, unknown>;
    expect('material' in wire).toBe(false);
  });
});

describe('catalogFromApi — construcción policy (#1218)', () => {
  it('mapea la política de fábrica con surge tri-estado y filtrado de excepciones vacías', () => {
    const cat = catalogFromApi({
      materials: [],
      edges: [],
      hardware: [],
      optionGroups: [],
      modules: [],
      categories: [],
      customers: [],
      construction_policy: {
        doorHingeDemand: {
          optionRole: 'BISAGRA',
          bands: [
            { upToHeightMm: 900, hinges: 2 },
            { upToHeightMm: 2400, hinges: 5 },
          ],
          widthSurgeOverMm: null,
        },
        componentOverrides: {
          'comp-puerta': { hingeDemand: { bands: [{ upToHeightMm: 2400, hinges: 3 }] } },
          'comp-vacio': {},
        },
      },
    });
    expect(cat.constructionPolicy?.doorHingeDemand?.bands).toEqual([
      { upToHeightMm: 900, hinges: 2 },
      { upToHeightMm: 2400, hinges: 5 },
    ]);
    // null = desactivado (no hereda el surge de librería).
    expect(cat.constructionPolicy?.doorHingeDemand?.widthSurgeOverMm).toBeNull();
    expect(cat.constructionPolicy?.componentOverrides?.['comp-puerta']?.hingeDemand?.bands).toEqual([
      { upToHeightMm: 2400, hinges: 3 },
    ]);
    // Una excepción sin política útil se descarta, no se inventa.
    expect(cat.constructionPolicy?.componentOverrides?.['comp-vacio']).toBeUndefined();
  });

  it('sin política en el payload el catálogo no la inventa', () => {
    const cat = catalogFromApi({
      materials: [],
      edges: [],
      hardware: [],
      optionGroups: [],
      modules: [],
      categories: [],
      customers: [],
    });
    expect(cat.constructionPolicy).toBeUndefined();
  });
});

    const cat = catalogFromApi({
      materials: [],
      edges: [],
      hardware: [],
      optionGroups: [],
      modules: [],
      categories: [],
      customers: [],
      ambientMaterials: [
        {
          id: 'amb-x',
          code: 'C',
          name: 'Cotto',
          active: true,
          surface_type: 'floor',
          preview_color: '#aa8866',
        },
      ],
    });
    expect(cat.ambientMaterials).toHaveLength(1);
    expect(cat.ambientMaterials?.[0]?.surfaceType).toBe('floor');
    expect(cat.ambientMaterials?.[0]?.previewColor).toBe('#aa8866');
  });

  it('catalogFromApi also reads the snake ambient_materials part key', () => {
    const cat = catalogFromApi({
      materials: [],
      edges: [],
      hardware: [],
      optionGroups: [],
      modules: [],
      categories: [],
      customers: [],
      ambient_materials: [
        { id: 'a', code: 'X', name: 'Y', active: true, surface_type: 'wall' },
      ],
    });
    expect(cat.ambientMaterials).toHaveLength(1);
    expect(cat.ambientMaterials?.[0]?.surfaceType).toBe('wall');
  });

  it('catalogFromApi resolves ambientMaterials to [] on legacy payloads', () => {
    const cat = catalogFromApi({
      materials: [],
      edges: [],
      hardware: [],
      optionGroups: [],
      modules: [],
      categories: [],
      customers: [],
    });
    expect(cat.ambientMaterials).toEqual([]);
    expect(cat.ambientCategories).toEqual([]);
  });

  it('ambientCategoryToApi and ambientCategoryFromApi round-trip correctly', () => {
    const c: AmbientCategory = {
      id: 'cat-1',
      name: 'Maderas',
      parentId: 'root-cat',
      sortOrder: 2,
    };
    const api = ambientCategoryToApi(c);
    expect(api.id).toBe('cat-1');
    expect(api.name).toBe('Maderas');
    expect(api.parent_id).toBe('root-cat');
    expect(api.sort_order).toBe(2);

    const round = ambientCategoryFromApi(api as Record<string, unknown>);
    expect(round).toEqual(c);
  });

  it('ambientMaterialToApi and fromApi preserve categoryId', () => {
    const m: AmbientMaterial = {
      id: 'mat-c',
      code: 'WOOD-OAK',
      name: 'Roble Claro',
      active: true,
      surfaceType: 'floor',
      categoryId: 'cat-wood',
    };
    const api = ambientMaterialToApi(m);
    expect(api.category_id).toBe('cat-wood');

    const round = ambientMaterialFromApi(api as Record<string, unknown>);
    expect(round.categoryId).toBe('cat-wood');
    expect(round).toEqual(m);
  });

  it('catalogFromApi composes ambientCategories from payload', () => {
    const cat = catalogFromApi({
      materials: [],
      edges: [],
      hardware: [],
      optionGroups: [],
      modules: [],
      categories: [],
      customers: [],
      ambient_categories: [
        { id: 'ac-1', name: 'Metales', sort_order: 1 },
      ],
    });
    expect(cat.ambientCategories).toHaveLength(1);
    expect(cat.ambientCategories?.[0]?.name).toBe('Metales');
  });

  it('round-trips kitchen space ambient refs (floor/wall/showCeiling)', () => {
    const p: Project = {
      id: 'pr-amb',
      name: 'Cocina con piso',
      customerId: 'c1',
      currency: 'MXN',
      marginFactor: 1.35,
      laborFixedCost: 0,
      status: 'draft',
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [],
        activeSpaceId: 'sp-1',
        spaces: [
          {
            id: 'sp-1',
            name: 'Cocina',
            walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0, wallMaterialId: 'amb-wall-accent' }],
            placements: [],
            floorMaterialId: 'amb-floor',
            wallMaterialId: 'amb-wall',
            ceilingMaterialId: 'amb-ceiling',
            countertopMaterialId: 'amb-countertop',
            showCeiling: true,
          },
        ],
      },
      items: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const api = projectToApi(p);
    const kl = api.kitchen_layout as Record<string, unknown>;
    const space = (kl.spaces as Record<string, unknown>[])[0]!;
    const wall1 = (space.walls as Record<string, unknown>[])[0]!;
    expect(space.floor_material_id).toBe('amb-floor');
    expect(space.wall_material_id).toBe('amb-wall');
    expect(space.ceiling_material_id).toBe('amb-ceiling');
    expect(space.countertop_material_id).toBe('amb-countertop');
    expect(space.show_ceiling).toBe(true);
    expect(wall1.wall_material_id).toBe('amb-wall-accent');

    const round = projectFromApi(api as Record<string, unknown>);
    expect(round.kitchenLayout?.spaces?.[0]?.floorMaterialId).toBe('amb-floor');
    expect(round.kitchenLayout?.spaces?.[0]?.wallMaterialId).toBe('amb-wall');
    expect(round.kitchenLayout?.spaces?.[0]?.ceilingMaterialId).toBe('amb-ceiling');
    expect(round.kitchenLayout?.spaces?.[0]?.countertopMaterialId).toBe('amb-countertop');
    expect(round.kitchenLayout?.spaces?.[0]?.showCeiling).toBe(true);
    expect(round.kitchenLayout?.spaces?.[0]?.walls[0]?.wallMaterialId).toBe('amb-wall-accent');
  });

  it('legacy kitchen layout without ambient refs loads as undefined (no crash)', () => {
    const p: Project = {
      id: 'pr-legacy',
      name: 'Legacy',
      customerId: 'c1',
      currency: 'MXN',
      marginFactor: 1.35,
      laborFixedCost: 0,
      status: 'draft',
      kitchenLayout: {
        walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
        placements: [],
        spaces: [
          {
            id: 'sp-1',
            name: 'Cocina',
            walls: [{ id: 'w1', lengthMm: 3000, angleDeg: 0 }],
            placements: [],
          },
        ],
      },
      items: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const round = projectFromApi(projectToApi(p) as Record<string, unknown>);
    expect(round.kitchenLayout?.spaces?.[0]?.floorMaterialId).toBeUndefined();
    expect(round.kitchenLayout?.spaces?.[0]?.wallMaterialId).toBeUndefined();
    expect(round.kitchenLayout?.spaces?.[0]?.countertopMaterialId).toBeUndefined();
    expect(round.kitchenLayout?.spaces?.[0]?.showCeiling).toBeUndefined();
  });

  it('structureToApi and structureFromApi preserve agregados roundtrip', () => {
    const st: Structure = {
      id: 'st-caj',
      code: 'EST-CAJ',
      name: 'Estructura con Cajones',
      components: [],
      agregados: [
        {
          id: 'inst-1',
          agregadoId: 'agr-caj-3',
          optionRole: 'SISTEMA_CAJON',
          name: 'Columna de 3 Cajones',
          quantity: 3,
          layoutDirection: 'vertical',
          gapMm: 3,
          position: { zFormula: '100' },
          dimensions: { widthFormula: 'W - 36', heightFormula: '600' },
          mirrored: true,
          optionOverrides: { PLACA: 'mat-mdf' },
        },
      ],
    };

    const api = structureToApi(st);
    expect(api.agregados).toHaveLength(1);

    const round = structureFromApi(api);
    expect(round.agregados).toHaveLength(1);
    expect(round.agregados![0]!.agregadoId).toBe('agr-caj-3');
    expect(round.agregados![0]!.optionRole).toBe('SISTEMA_CAJON');
    expect(round.agregados![0]!.quantity).toBe(3);
    expect(round.agregados![0]!.layoutDirection).toBe('vertical');
    expect(round.agregados![0]!.gapMm).toBe(3);
    expect(round.agregados![0]!.mirrored).toBe(true);
    expect(round.agregados![0]!.position?.zFormula).toBe('100');
    expect(round.agregados![0]!.dimensions?.widthFormula).toBe('W - 36');
    expect(round.agregados![0]!.optionOverrides).toEqual({ PLACA: 'mat-mdf' });
  });
});

describe('hardwareToApi / hardwareFromApi — available finishes round-trip (#1209)', () => {
  const base: Hardware = {
    id: 'hw-1',
    code: 'HW-BIS',
    name: 'Bisagra',
    unit: 'piece',
    costPerUnit: 5,
    active: true,
  };

  it('round-trips the selectable preset list', () => {
    const hw: Hardware = {
      ...base,
      availableFinishes: ['chrome', 'black-matte'],
    };
    const api = hardwareToApi(hw);
    expect(api.available_finishes).toEqual(['chrome', 'black-matte']);

    const round = hardwareFromApi(api as Record<string, unknown>);
    expect(round.availableFinishes).toEqual(['chrome', 'black-matte']);
  });

  it('writes null for legacy rows without an offer', () => {
    expect(hardwareToApi(base).available_finishes).toBeNull();
    expect(
      hardwareFromApi({ ...base, available_finishes: null }).availableFinishes,
    ).toBeUndefined();
  });

  it('drops unknown preset ids on ingest', () => {
    const round = hardwareFromApi({
      ...base,
      available_finishes: ['chrome', 'rose-gold'],
    });
    expect(round.availableFinishes).toEqual(['chrome']);
  });
});

describe('hardwareToApi / hardwareFromApi — dimensions round-trip (#1453 F1)', () => {
  const base: Hardware = {
    id: 'hw-1',
    code: 'HW-PULL',
    name: 'Jaladera',
    unit: 'piece',
    costPerUnit: 5,
    active: true,
  };

  it('round-trips the complete bounding box', () => {
    const hw: Hardware = {
      ...base,
      dimensions: { widthMm: 128, heightMm: 32, depthMm: 35 },
    };
    const api = hardwareToApi(hw);
    expect(api.dimensions).toEqual({ widthMm: 128, heightMm: 32, depthMm: 35 });

    const round = hardwareFromApi(api as Record<string, unknown>);
    expect(round.dimensions).toEqual({ widthMm: 128, heightMm: 32, depthMm: 35 });
  });

  it('writes null and drops null on legacy rows (derive from preview*)', () => {
    expect(hardwareToApi(base).dimensions).toBeNull();
    expect(
      hardwareFromApi({ ...base, dimensions: null }).dimensions,
    ).toBeUndefined();
  });

  it('never ingests partial or non-positive dimensions', () => {
    expect(
      hardwareFromApi({ ...base, dimensions: { widthMm: 128, heightMm: 32 } })
        .dimensions,
    ).toBeUndefined();
    expect(
      hardwareFromApi({
        ...base,
        dimensions: { widthMm: 128, heightMm: 32, depthMm: 0 },
      }).dimensions,
    ).toBeUndefined();
  });
});

describe('hardwareToApi / hardwareFromApi — hinge table round-trip (#1579)', () => {
  const base: Hardware = {
    id: 'hw-1',
    code: 'HW-BIS',
    name: 'Bisagra',
    unit: 'piece',
    costPerUnit: 68,
    active: true,
  };
  const bands = [
    { upToHeightMm: 900, hinges: 2 },
    { upToHeightMm: 2400, hinges: 5 },
  ];

  it('round-trips the bands and keeps the surge tri-state', () => {
    // Absent surge = inherit the library rule.
    const inherit: Hardware = { ...base, hingeDemand: { bands } };
    const inheritApi = hardwareToApi(inherit);
    expect(inheritApi.hinge_demand).toEqual({ bands });
    expect(hardwareFromApi(inheritApi as Record<string, unknown>).hingeDemand).toEqual(inherit.hingeDemand);

    // An explicit null = no width surge; it must reach the wire as null.
    const disabled: Hardware = { ...base, hingeDemand: { bands, widthSurgeOverMm: null } };
    const disabledApi = hardwareToApi(disabled);
    expect(disabledApi.hinge_demand).toEqual({ bands, widthSurgeOverMm: null });
    expect(hardwareFromApi(disabledApi as Record<string, unknown>).hingeDemand).toEqual(disabled.hingeDemand);

    const custom: Hardware = { ...base, hingeDemand: { bands, widthSurgeOverMm: 600 } };
    expect(hardwareToApi(custom).hinge_demand).toEqual({ bands, widthSurgeOverMm: 600 });
  });

  it('always sends the key: null when the hinge declares no table', () => {
    // The PUT keeps the stored table only when the key is omitted, so a
    // client that means "no table" has to say it with an explicit null.
    expect(hardwareToApi(base).hinge_demand).toBeNull();
    expect(
      hardwareFromApi({ ...base, hinge_demand: null }).hingeDemand,
    ).toBeUndefined();
  });

  it('never ingests a table without usable bands', () => {
    expect(
      hardwareFromApi({ ...base, hinge_demand: { bands: [] } }).hingeDemand,
    ).toBeUndefined();
    expect(
      hardwareFromApi({ ...base, hinge_demand: 'basura' }).hingeDemand,
    ).toBeUndefined();
    expect(
      hardwareFromApi({
        ...base,
        hinge_demand: { bands: [{ upToHeightMm: 900, hinges: 'dos' }] },
      }).hingeDemand,
    ).toBeUndefined();
    // S-A2 (juicio #1579): una fila inválida tira la TABLA entera — nunca una
    // tabla recortada que clamparía antes y cambiaría el conteo de puertas.
    expect(
      hardwareFromApi({
        ...base,
        hinge_demand: {
          bands: [{ upToHeightMm: 900, hinges: 2 }, { upToHeightMm: 1600, hinges: 'tres' }],
        },
      }).hingeDemand,
    ).toBeUndefined();
  });
});

describe('hardwareToApi / hardwareFromApi — PBR round-trip (F069)', () => {
  it('round-trips preview fields (shape + PBR)', () => {
    const hw: Hardware = {
      id: 'hw-1',
      code: 'HW-KNOB',
      name: 'Jaladera cromada',
      unit: 'piece',
      costPerUnit: 5,
      active: true,
      previewShape: 'knob',
      previewColor: '#c0c0c0',
      previewSizeMm: 28,
      previewDiameterMm: 28,
      previewProjectionMm: 25,
      previewRoughness: 0.15,
      previewMetalness: 0.9,
      previewClearcoat: 0.8,
    };
    const api = hardwareToApi(hw);
    expect(api.preview_shape).toBe('knob');
    expect(api.preview_color).toBe('#c0c0c0');
    expect(api.preview_metalness).toBe(0.9);
    expect(api.preview_clearcoat).toBe(0.8);

    const round = hardwareFromApi(api as Record<string, unknown>);
    expect(round.previewShape).toBe('knob');
    expect(round.previewColor).toBe('#c0c0c0');
    expect(round.previewMetalness).toBe(0.9);
    expect(round.previewClearcoat).toBe(0.8);
    expect(round.previewRoughness).toBe(0.15);
  });

  it('preserves PBR value 0 (not undefined)', () => {
    const hw: Hardware = {
      id: 'hw-2',
      code: 'HW-BLACK',
      name: 'Negro mate',
      unit: 'piece',
      costPerUnit: 3,
      active: true,
      previewShape: 'bar-pull',
      previewColor: '#1a1a1a',
      previewMetalness: 0.1,
      previewRoughness: 0.7,
      previewClearcoat: 0,
    };
    const round = hardwareFromApi(hardwareToApi(hw) as Record<string, unknown>);
    expect(round.previewClearcoat).toBe(0);
    expect(round.previewMetalness).toBe(0.1);
  });

  it('omits preview fields when absent (backward-compat)', () => {
    const hw: Hardware = {
      id: 'hw-3',
      code: 'HW-PLAIN',
      name: 'Tornillo',
      unit: 'piece',
      costPerUnit: 0.5,
      active: true,
    };
    const round = hardwareFromApi(hardwareToApi(hw) as Record<string, unknown>);
    expect(round.previewShape).toBeUndefined();
    expect(round.previewColor).toBeUndefined();
    expect(round.previewMetalness).toBeUndefined();
  });

  it('rejects invalid shape strings', () => {
    const api = hardwareToApi({
      id: 'hw-4',
      code: 'HW-X',
      name: 'Bad',
      unit: 'piece',
      costPerUnit: 1,
      active: true,
      previewShape: 'ring' as Hardware['previewShape'],
    });
    const round = hardwareFromApi(api as Record<string, unknown>);
    expect(round.previewShape).toBeUndefined();
  });
});

describe('hardwareToApi / hardwareFromApi — part finishes (F080)', () => {
  it('round-trips part finishes (role → preset id)', () => {
    const hw: Hardware = {
      id: 'hw-pf',
      code: 'HW-BAR-MIX',
      name: 'Tirador barra bicolor',
      unit: 'piece',
      costPerUnit: 8,
      active: true,
      previewShape: 'bar-pull',
      previewColor: '#c0c0c0',
      partFinishes: { grip: 'gold', base: 'black-matte' },
    };
    const api = hardwareToApi(hw);
    expect(api.part_finishes).toEqual({ grip: 'gold', base: 'black-matte' });

    const round = hardwareFromApi(api as Record<string, unknown>);
    expect(round.partFinishes).toEqual({ grip: 'gold', base: 'black-matte' });
  });

  it('null part_finishes stays undefined (legacy rows)', () => {
    const round = hardwareFromApi({
      id: 'hw-legacy',
      code: 'HW-L',
      name: 'Legacy',
      unit: 'piece',
      cost_per_unit: 1,
      active: true,
      part_finishes: null,
    });
    expect(round.partFinishes).toBeUndefined();
  });

  it('drops unknown roles and preset ids from the API payload', () => {
    const round = hardwareFromApi({
      id: 'hw-dirty',
      code: 'HW-D',
      name: 'Dirty',
      unit: 'piece',
      cost_per_unit: 1,
      active: true,
      part_finishes: { body: 'chrome', rotor: 'gold', base: 'no-existe' },
    });
    expect(round.partFinishes).toEqual({ body: 'chrome' });
  });
});

describe('hardwareToApi / hardwareFromApi — machining profile (F127)', () => {
  const machinedHw: Hardware = {
    id: 'hw-min',
    code: 'HER-MIN-15',
    name: 'Minifix 15 mm (juego)',
    unit: 'set',
    costPerUnit: 4.5,
    active: true,
    machining: {
      parts: [
        {
          id: 'cam',
          role: 'cam',
          operations: [
            {
              id: 'cam-15',
              kind: 'blind_hole',
              diameterMm: 15,
              depthMm: 13,
              xMm: 0,
              yMm: 0,
              face: 'anchor',
              label: 'Cazuela minifix',
            },
          ],
        },
        {
          id: 'bolt',
          role: 'bolt',
          operations: [
            {
              id: 'bolt-pilot',
              kind: 'screw_pilot',
              diameterMm: 5,
              depthMm: 12,
              xMm: 0,
              yMm: 0,
              face: 'opposite',
            },
          ],
        },
      ],
    },
  };

  it('round-trips the machining footprint through the API shape', () => {
    const api = hardwareToApi(machinedHw);
    expect(api.machining).toEqual(machinedHw.machining);

    const round = hardwareFromApi(api as Record<string, unknown>);
    expect(round.machining).toEqual(machinedHw.machining);
  });

  it('null/absent machining stays undefined (legacy rows)', () => {
    const round = hardwareFromApi({
      id: 'hw-legacy',
      code: 'HW-L2',
      name: 'Legacy',
      unit: 'piece',
      cost_per_unit: 1,
      active: true,
      machining: null,
    });
    expect(round.machining).toBeUndefined();

    const costOnly = hardwareToApi({
      id: 'hw-plain',
      code: 'HW-P',
      name: 'Plain',
      unit: 'piece',
      costPerUnit: 1,
      active: true,
    });
    expect(costOnly.machining).toBeNull();
  });

  it('drops garbage operations from the API payload instead of failing', () => {
    const round = hardwareFromApi({
      id: 'hw-dirty-mach',
      code: 'HW-DM',
      name: 'Dirty machining',
      unit: 'piece',
      cost_per_unit: 1,
      active: true,
      machining: {
        parts: [
          {
            id: 'cup',
            role: 'cup',
            operations: [
              { id: 'ok', kind: 'blind_hole', diameterMm: 35, depthMm: 12.5, xMm: 0, yMm: 0, face: 'anchor' },
              { id: 'bad', kind: 'no-existe', diameterMm: 35, depthMm: 12.5, xMm: 0, yMm: 0, face: 'anchor' },
            ],
          },
          { id: 'empty', role: 'vacio', operations: [] },
        ],
      },
    });
    expect(round.machining).toEqual({
      parts: [
        {
          id: 'cup',
          role: 'cup',
          operations: [
            { id: 'ok', kind: 'blind_hole', diameterMm: 35, depthMm: 12.5, xMm: 0, yMm: 0, face: 'anchor' },
          ],
        },
      ],
    });
  });

  describe('hardwareToApi / hardwareFromApi — versioned 3D visual asset binding (#667 M1/M2)', () => {
    it('serializes visualAsset into visual_asset with assetId and assetRevisionId', () => {
      const api = hardwareToApi({
        id: 'hw-vis',
        code: 'HW-V1',
        name: 'Tirador Con Modelo',
        unit: 'piece',
        costPerUnit: 25,
        active: true,
        visualAsset: {
          assetId: '74000000-0000-0000-0000-000000000001',
          assetRevisionId: '75000000-0000-0000-0000-000000000001',
          representation: 'skp',
          sha256: 'sha256-test',
          validationState: 'pending',
        },
      });

      expect(api.visual_asset).toEqual({
        assetId: '74000000-0000-0000-0000-000000000001',
        assetRevisionId: '75000000-0000-0000-0000-000000000001',
      });
    });

    it('emits visual_asset: null when visualAsset is absent', () => {
      const api = hardwareToApi({
        id: 'hw-novis',
        code: 'HW-V0',
        name: 'Tirador Sin Modelo',
        unit: 'piece',
        costPerUnit: 10,
        active: true,
      });

      expect(api.visual_asset).toBeNull();
    });

    it('maps visual_asset from API with server-resolved facts', () => {
      const hw = hardwareFromApi({
        id: 'hw-vis',
        code: 'HW-V1',
        name: 'Tirador',
        unit: 'piece',
        cost_per_unit: 25,
        active: true,
        visual_asset: {
          asset_id: '74000000-0000-0000-0000-000000000001',
          asset_revision_id: '75000000-0000-0000-0000-000000000001',
          representation: 'skp',
          sha256: 'sha256-abcdef0123456789',
          validation_state: 'pending',
        },
      });

      expect(hw.visualAsset).toEqual({
        assetId: '74000000-0000-0000-0000-000000000001',
        assetRevisionId: '75000000-0000-0000-0000-000000000001',
        representation: 'skp',
        sha256: 'sha256-abcdef0123456789',
        validationState: 'pending',
      });
    });

    it('drops malformed or empty visual asset from API payload', () => {
      const hwEmpty = hardwareFromApi({
        id: 'hw-1',
        code: 'HW-1',
        name: 'Tirador',
        unit: 'piece',
        cost_per_unit: 25,
        active: true,
        visual_asset: {},
      });
      expect(hwEmpty.visualAsset).toBeUndefined();

      const hwNoRev = hardwareFromApi({
        id: 'hw-2',
        code: 'HW-2',
        name: 'Tirador',
        unit: 'piece',
        cost_per_unit: 25,
        active: true,
        visual_asset: { asset_id: 'asset-1' },
      });
      expect(hwNoRev.visualAsset).toBeUndefined();
    });
  });
});

describe('apiMappers — engineering log round-trip (roadmap-screens 2a.4)', () => {
  const base = {
    id: 'p1',
    name: 'Cocina López',
    customerId: 'c1',
    currency: 'MXN',
    marginFactor: 1.35,
    laborFixedCost: 100,
    status: 'accepted',
    items: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };

  it('serializes the log to snake_case and back', () => {
    const p = {
      ...base,
      engineeringLog: {
        startedBy: 'u1',
        startedAt: '2026-08-17T10:00:00.000Z',
        generatedBy: 'u2',
        generatedAt: '2026-08-17T11:00:00.000Z',
        sentToProductionBy: 'u2',
        sentToProductionAt: '2026-08-17T12:00:00.000Z',
        revision: 2,
      },
    } as unknown as Project;
    const api = projectToApi(p);
    const log = api.engineering_log as Record<string, unknown>;
    expect(log.started_by).toBe('u1');
    expect(log.generated_at).toBe('2026-08-17T11:00:00.000Z');
    expect(log.sent_to_production_by).toBe('u2');
    expect(log.revision).toBe(2);

    const back = projectFromApi(api as Record<string, unknown>);
    expect(back.engineeringLog).toEqual(p.engineeringLog);
  });

  it('serializes the materials release stamp to snake_case and back', () => {
    const p = {
      ...base,
      materialsRelease: {
        releasedBy: 'alm-1',
        releasedAt: '2026-08-18T09:30:00.000Z',
      },
    } as unknown as Project;
    const api = projectToApi(p);
    const release = api.materials_release as Record<string, unknown>;
    expect(release.released_by).toBe('alm-1');
    expect(release.released_at).toBe('2026-08-18T09:30:00.000Z');

    const back = projectFromApi(api as Record<string, unknown>);
    expect(back.materialsRelease).toEqual(p.materialsRelease);
  });

  it('keeps an absent materials release undefined (null on the wire)', () => {
    const p = { ...base } as unknown as Project;
    const api = projectToApi(p);
    expect(api.materials_release).toBeNull();
    expect(projectFromApi(api as Record<string, unknown>).materialsRelease).toBeUndefined();
  });

  it('keeps undefined log absent (null on the wire, undefined back)', () => {
    const p = { ...base } as unknown as Project;
    const api = projectToApi(p);
    expect(api.engineering_log).toBeNull();
    expect(projectFromApi(api as Record<string, unknown>).engineeringLog).toBeUndefined();
  });

  it('drops malformed logs instead of crashing', () => {
    const back = projectFromApi({
      ...base,
      engineering_log: { revision: 0 },
    } as unknown as Record<string, unknown>);
    expect(back.engineeringLog).toBeUndefined();
  });
});

describe('workshopSettingsToApi / workshopSettingsFromApi — cut strategy (F133)', () => {
  it('round-trips cnc-nesting through snake_case', () => {
    const base = workshopSettingsFromApi({});
    const api = workshopSettingsToApi({
      ...base,
      defaultCutStrategy: 'cnc-nesting',
    });
    expect(api.default_cut_strategy).toBe('cnc-nesting');
    expect(workshopSettingsFromApi(api).defaultCutStrategy).toBe('cnc-nesting');
  });

  it('estrategia basura del payload resuelve a sierra al ingerir', () => {
    const round = workshopSettingsFromApi({
      default_cut_strategy: 'laser-cut',
    });
    expect(round.defaultCutStrategy).toBe('saw-guillotine');
  });

  it('sin campo en el payload el default sigue siendo sierra', () => {
    expect(workshopSettingsFromApi({}).defaultCutStrategy).toBe(
      'saw-guillotine',
    );
  });
});

describe('structureToApi / structureFromApi — joint drilling rules (F129)', () => {
  it('round-trips el override de reglas de unión (snake_case JSONB)', () => {
    const st = structureFromApi({
      id: 'st-1',
      code: 'EST-1',
      name: 'Cuerpo',
      revision: 1,
    });
    const withRules = {
      ...st,
      jointDrillingRules: {
        gridMm: 32,
        sideToFloor: { endMarginMm: 80, withDowels: false },
        doorHinge: { systemLineMm: 37, endMarginMm: 120 },
      },
    };
    const api = structureToApi(withRules);
    expect(api.joint_drilling_rules).toEqual(withRules.jointDrillingRules);

    const round = structureFromApi(api as Record<string, unknown>);
    expect(round.jointDrillingRules).toEqual(withRules.jointDrillingRules);
  });

  it('null/ausente = sin override (defaults del taller)', () => {
    const round = structureFromApi({
      id: 'st-2',
      code: 'EST-2',
      name: 'Cuerpo',
      joint_drilling_rules: null,
    });
    expect(round.jointDrillingRules).toBeUndefined();
  });
});

describe('projectEventToApi / projectEventFromApi (OC-010)', () => {
  it('round-trips full project event', () => {
    const ev: ProjectEvent = {
      id: 'evt-1',
      projectId: 'p-1',
      type: 'deposit_received',
      at: '2026-08-20T10:00:00.000Z',
      byUserId: 'u-1',
      source: 'web',
      note: 'Anticipo 50%',
      payload: { amount: 1500, currency: 'USD', reference: 'REC-001' },
    };

    const api = projectEventToApi(ev);
    expect(api.id).toBe('evt-1');
    expect(api.project_id).toBe('p-1');
    expect(api.type).toBe('deposit_received');
    expect(api.by_user_id).toBe('u-1');
    expect(api.payload).toEqual({ amount: 1500, currency: 'USD', reference: 'REC-001' });

    const round = projectEventFromApi(api);
    expect(round).toEqual(ev);
  });

  it('handles optional fields gracefully', () => {
    const raw = {
      id: 'evt-2',
      project_id: 'p-1',
      type: 'quote_created',
      at: '2026-08-20T11:00:00.000Z',
    };
    const ev = projectEventFromApi(raw);
    expect(ev.id).toBe('evt-2');
    expect(ev.projectId).toBe('p-1');
    expect(ev.type).toBe('quote_created');
    expect(ev.source).toBe('web');
    expect(ev.byUserId).toBeUndefined();
    expect(ev.note).toBeUndefined();
    expect(ev.payload).toBeUndefined();
  });
});

describe('projectToApi / projectFromApi — commercialStatus and events (OC-010..OC-011)', () => {
  it('round-trips project with commercialStatus and events stream', () => {
    const p: Project = {
      id: 'p-test',
      name: 'Cocina Integral',
      customerId: 'cust-1',
      currency: 'USD',
      marginFactor: 1.4,
      laborFixedCost: 500,
      status: 'accepted',
      commercialStatus: 'won',
      events: [
        {
          id: 'evt-1',
          projectId: 'p-test',
          type: 'quote_created',
          at: '2026-08-19T09:00:00.000Z',
          source: 'web',
        },
        {
          id: 'evt-2',
          projectId: 'p-test',
          type: 'deposit_received',
          at: '2026-08-20T14:30:00.000Z',
          source: 'web',
          payload: { amount: 2000, currency: 'USD' },
        },
      ],
      items: [],
      createdAt: '2026-08-19T09:00:00.000Z',
      updatedAt: '2026-08-20T14:30:00.000Z',
    };

    const api = projectToApi(p);
    expect(api.commercial_status).toBe('won');
    expect(api.events).toHaveLength(2);

    const round = projectFromApi(api as Record<string, unknown>);
    expect(round.commercialStatus).toBe('won');
    expect(round.events).toHaveLength(2);
    expect(round.events?.[0]?.type).toBe('quote_created');
    expect(round.events?.[1]?.type).toBe('deposit_received');
    expect(round.events?.[1]?.payload).toEqual({ amount: 2000, currency: 'USD' });
  });

  it('handles null / undefined commercialStatus and empty events', () => {
    const raw = {
      id: 'p-simple',
      name: 'Mueble Simple',
      customer_id: 'cust-2',
      status: 'draft',
      commercial_status: null,
      events: [],
    };
    const p = projectFromApi(raw);
    expect(p.commercialStatus).toBeUndefined();
    expect(p.events).toBeUndefined();
  });

  it('round-trips design revisions, approvals, and production release (OC-020..022)', () => {
    const p: Project = {
      id: 'p-full-phase3',
      name: 'Cocina Integral Release',
      customerId: 'cust-99',
      status: 'accepted',
      commercialStatus: 'won',
      currency: 'MXN',
      marginFactor: 1.4,
      laborFixedCost: 800,
      designRevisions: [
        {
          id: 'drev-1',
          projectId: 'p-full-phase3',
          revision: 1,
          name: 'Diseño Inicial',
          bomFingerprint: 'fp_abc123',
          createdBy: 'user-1',
          createdAt: '2026-08-20T10:00:00.000Z',
        },
      ],
      approvals: [
        {
          id: 'appr-1',
          projectId: 'p-full-phase3',
          designRevisionId: 'drev-1',
          type: 'customer',
          status: 'approved',
          notes: 'Firma recibida',
          decidedBy: 'user-1',
          decidedAt: '2026-08-20T11:00:00.000Z',
          createdAt: '2026-08-20T11:00:00.000Z',
        },
      ],
      productionRelease: {
        id: 'rel-1',
        projectId: 'p-full-phase3',
        projectVersion: 2,
        designRevisionId: 'drev-1',
        bomFingerprint: 'fp_abc123',
        releasedBy: 'user-supervisor',
        releasedAt: '2026-08-20T12:00:00.000Z',
        checks: [
          { code: 'commercial_won', label: 'Cotización ganada', passed: true, required: true },
          { code: 'deposit_received', label: 'Anticipo', passed: true, required: true },
        ],
        note: 'Liberado a taller',
      },
      items: [],
      createdAt: '2026-08-19T09:00:00.000Z',
      updatedAt: '2026-08-20T12:00:00.000Z',
    };

    const api = projectToApi(p);
    expect(api.design_revisions).toHaveLength(1);
    expect(api.approvals).toHaveLength(1);
    expect(api.production_release).toBeDefined();

    const round = projectFromApi(api as Record<string, unknown>);
    expect(round.designRevisions).toHaveLength(1);
    expect(round.designRevisions?.[0]?.name).toBe('Diseño Inicial');
    expect(round.designRevisions?.[0]?.bomFingerprint).toBe('fp_abc123');

    expect(round.approvals).toHaveLength(1);
    expect(round.approvals?.[0]?.status).toBe('approved');
    expect(round.approvals?.[0]?.type).toBe('customer');

    expect(round.productionRelease?.id).toBe('rel-1');
    expect(round.productionRelease?.releasedBy).toBe('user-supervisor');
    expect(round.productionRelease?.checks).toHaveLength(2);
    expect(round.productionRelease?.checks[0]?.passed).toBe(true);
  });

  it('round-trips change orders (OC-024)', () => {
    const co: ChangeOrder = {
      id: 'co-101',
      projectId: 'p-full-phase4',
      number: 1,
      status: 'submitted',
      reason: 'Agregar cajón oculto',
      description: 'Cliente solicitó cajón interior en mueble bajo',
      impact: {
        costDelta: 450,
        priceDelta: 750,
        leadTimeDaysDelta: 2,
        scopeDescription: '1 cajón Blum Legrabox extra',
      },
      previousBomFingerprint: 'fp_prev_123',
      newBomFingerprint: 'fp_new_456',
      requestedBy: 'user-designer',
      requestedAt: '2026-08-20T15:00:00.000Z',
      createdAt: '2026-08-20T15:00:00.000Z',
    };

    const p: Project = {
      id: 'p-full-phase4',
      name: 'Cocina OC',
      customerId: 'cust-10',
      status: 'accepted',
      currency: 'USD',
      marginFactor: 1.35,
      laborFixedCost: 600,
      changeOrders: [co],
      items: [],
      createdAt: '2026-08-19T09:00:00.000Z',
      updatedAt: '2026-08-20T15:00:00.000Z',
    };

    const api = projectToApi(p);
    expect(api.change_orders).toHaveLength(1);

    const round = projectFromApi(api as Record<string, unknown>);
    expect(round.changeOrders).toHaveLength(1);
    const roundCo = round.changeOrders?.[0];
    expect(roundCo?.id).toBe('co-101');
    expect(roundCo?.number).toBe(1);
    expect(roundCo?.status).toBe('submitted');
    expect(roundCo?.impact?.costDelta).toBe(450);
    expect(roundCo?.impact?.priceDelta).toBe(750);
    expect(roundCo?.impact?.scopeDescription).toBe('1 cajón Blum Legrabox extra');
  });

  it('preserves missing execution revisions as missing, never fabricates rev-1', () => {
    const project = projectFromApi({
      id: 'missing-revision', part_instances: [{ id: 'part' }], module_units: [{ id: 'unit' }],
    });
    expect(project.partInstances?.[0]?.productionRevision).toBe('');
    expect(project.moduleUnits?.[0]?.productionRevision).toBe('');
  });

  it('round-trips part instances and module units (OC-030..OC-034)', () => {
    const part: PartInstance = {
      id: 'p1_i1_u1_LAT_1',
      projectId: 'p-prod-phase2',
      productionRevision: 'rev-1',
      projectItemId: 'item-1',
      unitIndex: 1,
      partCode: 'LAT-IZQ',
      description: 'Lateral Izquierdo',
      materialId: 'mat-mdf-18',
      lengthMm: 720,
      widthMm: 560,
      thicknessMm: 18,
      grain: 1,
      edges: [
        { side: 'L1', enabled: true },
        { side: 'L2', enabled: false },
      ],
      requiredOperations: [
        {
          id: 'op-1',
          type: 'cut',
          sequence: 1,
          status: 'completed',
          operatorName: 'Carlos',
          completedAt: '2026-08-21T11:00:00Z',
        },
        {
          id: 'op-2',
          type: 'edge_banding',
          sequence: 2,
          status: 'queued',
        },
      ],
      currentOperationIndex: 1,
      status: 'in_progress',
    };

    const unit: ModuleUnitExecution = {
      id: 'p-prod-phase2_item-1_u1',
      projectId: 'p-prod-phase2',
      projectItemId: 'item-1',
      unitIndex: 1,
      productionRevision: 'rev-1',
      status: 'awaiting_parts',
      packageCount: 2,
      notes: 'Frente en alto brillo',
      supervisorOverride: {
        overriddenBy: 'user-sup',
        overriddenAt: '2026-08-21T12:00:00.000Z',
        reason: 'Frente llega mañana, armar estructura hoy',
        missingPartsCount: 1,
      },
    };

    const p: Project = {
      id: 'p-prod-phase2',
      name: 'Cocina Integral O2',
      customerId: 'cust-20',
      status: 'produced',
      currency: 'MXN',
      marginFactor: 1.35,
      laborFixedCost: 500,
      partInstances: [part],
      moduleUnits: [unit],
      items: [],
      createdAt: '2026-08-21T10:00:00.000Z',
      updatedAt: '2026-08-21T11:00:00.000Z',
    };

    const api = projectToApi(p);
    expect(api.part_instances).toHaveLength(1);
    expect(api.module_units).toHaveLength(1);

    const round = projectFromApi(api as Record<string, unknown>);
    expect(round.partInstances).toHaveLength(1);
    const roundPart = round.partInstances?.[0];
    expect(roundPart?.id).toBe('p1_i1_u1_LAT_1');
    expect(roundPart?.partCode).toBe('LAT-IZQ');
    expect(roundPart?.lengthMm).toBe(720);
    expect(roundPart?.widthMm).toBe(560);
    expect(roundPart?.grain).toBe(1);
    expect(roundPart?.edges).toHaveLength(2);
    expect(roundPart?.edges[0]?.side).toBe('L1');
    expect(roundPart?.edges[0]?.enabled).toBe(true);
    expect(roundPart?.requiredOperations).toHaveLength(2);
    expect(roundPart?.requiredOperations[0]?.status).toBe('completed');
    expect(roundPart?.requiredOperations[0]?.operatorName).toBe('Carlos');

    expect(round.moduleUnits).toHaveLength(1);
    const roundUnit = round.moduleUnits?.[0];
    expect(roundUnit?.id).toBe('p-prod-phase2_item-1_u1');
    expect(roundUnit?.status).toBe('awaiting_parts');
    expect(roundUnit?.packageCount).toBe(2);
    expect(roundUnit?.notes).toBe('Frente en alto brillo');
    // OC-032: el override supervisor es audit — no puede perderse en el roundtrip.
    expect(roundUnit?.supervisorOverride?.overriddenBy).toBe('user-sup');
    expect(roundUnit?.supervisorOverride?.reason).toBe('Frente llega mañana, armar estructura hoy');
    expect(roundUnit?.supervisorOverride?.missingPartsCount).toBe(1);
  });
});


describe('installation job roundtrip (OC-070..OC-074)', () => {
  it('project ↔ API survives visits, field issues, punch items and closeout', () => {
    const job: InstallationJob = {
      id: 'ijob-1',
      projectId: 'p-prod-phase2',
      visits: [
        {
          id: 'ivis-1',
          date: '2026-09-02',
          crew: ['Juan', 'Pedro'],
          arrivalAt: '2026-09-02T08:10:00.000Z',
          startAt: '2026-09-02T08:30:00.000Z',
          endAt: '2026-09-02T14:00:00.000Z',
          notes: 'Tercer piso, ascensor ocupado',
          photoIds: ['photo-1'],
          unitIds: ['p-prod-phase2_item-1_u1'],
          status: 'completed',
          result: 'partial',
          resultNotes: 'Falta ajustar bisagra superior',
          createdAt: '2026-09-01T10:00:00.000Z',
        },
      ],
      fieldIssues: [
        {
          id: 'fiss-1',
          description: 'Puerta rayada en traslado',
          status: 'action_required',
          projectItemId: 'item-1',
          partInstanceId: 'p1_i1_u1_LAT_1',
          photoIds: ['photo-2'],
          reportedBy: 'user-1',
          reportedAt: '2026-09-02T12:00:00.000Z',
          notes: 'Cliente lo notó en el momento',
        },
      ],
      punchItems: [
        {
          id: 'pnch-1',
          description: 'Cambiar manija del cajón 3',
          owner: 'Instalación — Carlos',
          dueDate: '2026-09-10',
          severity: 'major',
          isBlocker: true,
          status: 'closed',
          openedBy: 'user-1',
          openedAt: '2026-09-02T15:00:00.000Z',
          closedAt: '2026-09-05T11:00:00.000Z',
          closedBy: 'user-2',
          resolutionNotes: 'Manija reemplazada y verificada',
          resolutionPhotoIds: ['photo-3'],
        },
      ],
      closeout: {
        signedOffBy: 'María González',
        signedOffAt: '2026-09-05T12:00:00.000Z',
        signedOffByUserId: 'user-2',
        closedAt: '2026-09-05T12:30:00.000Z',
      },
      createdAt: '2026-09-01T10:00:00.000Z',
    };

    const p: Project = {
      id: 'p-prod-phase2',
      name: 'Cocina Integral O2',
      customerId: 'cust-20',
      status: 'produced',
      currency: 'MXN',
      marginFactor: 1.35,
      laborFixedCost: 500,
      installation: job,
      items: [],
      createdAt: '2026-08-21T10:00:00.000Z',
      updatedAt: '2026-08-21T11:00:00.000Z',
    };

    const api = projectToApi(p);
    const apiJob = api.installation as Record<string, unknown>;
    expect(apiJob).toBeTruthy();
    expect(apiJob.field_issues).toHaveLength(1);
    expect(apiJob.punch_items).toHaveLength(1);
    expect((apiJob.closeout as Record<string, unknown>).signed_off_by).toBe('María González');

    const round = projectFromApi(api as Record<string, unknown>);
    expect(round.installation?.id).toBe('ijob-1');
    
    expect(round.installation?.visits[0]?.status).toBe('completed');
    expect(round.installation?.visits[0]?.crew).toEqual(['Juan', 'Pedro']);
    expect(round.installation?.visits[0]?.result).toBe('partial');
    expect(round.installation?.fieldIssues[0]?.status).toBe('action_required');
    expect(round.installation?.fieldIssues[0]?.partInstanceId).toBe('p1_i1_u1_LAT_1');
    // OC-073: la evidencia de resolución no puede perderse en el roundtrip.
    expect(round.installation?.punchItems[0]?.isBlocker).toBe(true);
    expect(round.installation?.punchItems[0]?.resolutionNotes).toBe('Manija reemplazada y verificada');
    expect(round.installation?.punchItems[0]?.resolutionPhotoIds).toEqual(['photo-3']);
    // OC-074: los hechos de closeout auditados sobreviven el roundtrip.
    expect(round.installation?.closeout?.signedOffBy).toBe('María González');
    expect(round.installation?.closeout?.closedAt).toBe('2026-09-05T12:30:00.000Z');
  });

  it('installationJobFromApi tolera ausencia y null (obras sin job)', () => {
    expect(installationJobFromApi(undefined)).toBeUndefined();
    expect(installationJobFromApi(null)).toBeUndefined();
  });
});

describe('material planning roundtrip (OC-050..OC-054)', () => {
  it('materialPlanningToApi/FromApi preserve requirements, reservations and release evidence', () => {
    const planning: MaterialPlanning = {
      id: 'mplan-1',
      projectId: 'p-prod-phase2',
      requirements: {
        releaseId: 'rel-1',
        bomFingerprint: 'fp-abc123',
        derivedAt: '2026-08-21T10:00:00.000Z',
        derivedBy: 'alm-1',
        lines: [
          { kind: 'herrajes', materialId: 'hw-1', quantity: 10 },
          { kind: 'tableros', materialId: 'board-1', quantity: 4 },
          { kind: 'cintillas', materialId: 'edge-1', quantity: 25.15 },
        ],
      },
      reservations: [
        {
          id: 'mres-1',
          kind: 'herrajes',
          materialId: 'hw-1',
          quantity: 10,
          status: 'released',
          reservedBy: 'alm-1',
          reservedAt: '2026-08-21T11:00:00.000Z',
          releasedAt: '2026-08-21T12:00:00.000Z',
        },
      ],
      release: {
        releasedBy: 'alm-1',
        releasedAt: '2026-08-21T12:00:00.000Z',
        override: {
          reason: 'Cliente trae herrajes propios',
          byUserId: 'alm-1',
          at: '2026-08-21T12:00:00.000Z',
          failingChecks: ['lines_reserved'],
        },
      },
      createdAt: '2026-08-21T10:00:00.000Z',
    };
    const back = materialPlanningFromApi(materialPlanningToApi(planning));
    expect(back).toEqual(planning);
  });

  it('coverage and release checks survive the wire format', () => {
    const coverage = materialCoverageFromApi([
      {
        kind: 'herrajes',
        material_id: 'hw-1',
        required: 10,
        reserved: 6,
        dispatched: 1,
        pending_reserve: 4,
        available: 2,
        incoming_allocated: 10,
        shortage: 0,
        covered: false,
      },
    ]);
    expect(coverage[0]).toEqual({
      kind: 'herrajes',
      materialId: 'hw-1',
      required: 10,
      reserved: 6,
      dispatched: 1,
      pendingReserve: 4,
      available: 2,
      incomingAllocated: 10,
      shortage: 0,
      covered: false,
    });
    const checks = releaseChecksFromApi([
      { code: 'requirements_derived', label: 'x', passed: true, required: true, details: 'd' },
    ]);
    expect(checks[0]?.code).toBe('requirements_derived');
    const availability = materialAvailabilityFromApi([
      { kind: 'tableros', material_id: 'b-1', on_hand: 3, reserved: 1, available: 2, incoming: 5, required: 4, shortage: 0 },
    ]);
    expect(availability[0]).toMatchObject({ kind: 'tableros', materialId: 'b-1', onHand: 3, shortage: 0 });
  });

  it('purchaseOrderFromApi keeps the OC-052/053 allocation, cost snapshot and dates', () => {
    const po = purchaseOrderFromApi({
      id: 'po-1',
      number: 'OC-0001',
      supplier_id: 'sup-1',
      status: 'emitida',
      items: [
        {
          kind: 'herrajes',
          material_id: 'hw-1',
          quantity: 20,
          received_quantity: 5,
          unit_cost: 12.5,
          allocated_project_id: 'p-prod-phase2',
        },
      ],
      required_by: '2026-09-01',
      expected_at: '2026-08-30',
      created_at: '2026-08-21T10:00:00Z',
      updated_at: '2026-08-21T10:00:00Z',
    });
    expect(po.items[0]?.unitCost).toBe(12.5);
    expect(po.items[0]?.allocatedProjectId).toBe('p-prod-phase2');
    expect(po.requiredBy).toBe('2026-09-01');
    expect(po.expectedAt).toBe('2026-08-30');
  });
});

describe('quality job roundtrip (OC-060..OC-062)', () => {
  it('qualityJobToApi/FromApi preserve issues, rework costing and unit QC', () => {
    const job: QualityJob = {
      id: 'qjob-1',
      projectId: 'p-prod-phase2',
      issues: [
        {
          id: 'qiss-1',
          description: 'Canto despegado',
          category: 'acabado_canto',
          status: 'resolved',
          partInstanceId: 'p1_i1_u1_LAT_1',
          moduleUnitId: 'p-prod-phase2_item-1_u1',
          station: 'module_qc',
          reportedBy: 'qc-1',
          reportedAt: '2026-08-21T11:00:00.000Z',
          resolvedAt: '2026-08-21T12:00:00.000Z',
          resolvedBy: 'sup-1',
          resolutionNotes: 'Retrabajar: pegado de nuevo',
        },
      ],
      reworkActions: [
        {
          id: 'rwrk-1',
          issueId: 'qiss-1',
          action: 'rework',
          reason: 'Canto mal pegado',
          materialCost: 25.5,
          laborMinutes: 30,
          partInstanceId: 'p1_i1_u1_LAT_1',
          byUserId: 'sup-1',
          at: '2026-08-21T12:00:00.000Z',
        },
      ],
      unitQc: [
        {
          unitId: 'p-prod-phase2_item-1_u1',
          checklist: [
            { code: 'square', passed: true },
            { code: 'finish', passed: true },
          ],
          passedAt: '2026-08-21T13:00:00.000Z',
          passedBy: 'qc-1',
          override: {
            reason: 'Despacho urgente',
            byUserId: 'sup-1',
            at: '2026-08-21T13:30:00.000Z',
          },
        },
      ],
      createdAt: '2026-08-21T10:00:00.000Z',
    };
    const back = qualityJobFromApi(qualityJobToApi(job));
    expect(back).toEqual(job);
  });
});

describe('job costing roundtrip (OC-080..OC-084)', () => {
  it('jobCostingToApi/FromApi preserve baseline, time entries and other costs', () => {
    const costing: JobCosting = {
      id: 'jc-1',
      projectId: 'p-cost-1',
      baseline: {
        id: 'cb-1',
        projectId: 'p-cost-1',
        capturedAt: '2026-08-21T12:00:00.000Z',
        capturedByUserId: 'mgr-1',
        source: {
          quoteSnapshotCapturedAt: '2026-08-20T10:00:00.000Z',
          projectVersion: 3,
          releaseId: 'rel-1',
          bomFingerprint: 'fp-abc123',
        },
        revenue: 400,
        materialsCost: 100,
        edgeTotal: 20,
        hardwareTotal: 30,
        laborModular: 50,
        laborFixedCost: 10,
        estimatedDirectCost: 210,
        expectedGrossMargin: 190,
        expectedMarginPercent: 47.5,
      },
      laborRatePerHour: 30,
      timeEntries: [
        {
          id: 'tme-1',
          category: 'cut',
          minutes: 60,
          at: '2026-08-21T14:00:00.000Z',
          byUserId: 'op-1',
          byName: 'Operario',
          note: 'Corte de frentes',
          ratePerHour: 30,
        },
        {
          id: 'tme-2',
          category: 'assembly',
          minutes: 45,
          at: '2026-08-21T16:00:00.000Z',
          ratePerHour: 30,
          removedAt: '2026-08-21T17:00:00.000Z',
          removedByUserId: 'mgr-1',
          removedByName: 'Gerente',
        },
      ],
      otherCosts: [
        {
          id: 'oth-1',
          kind: 'freight',
          amount: 80.5,
          at: '2026-08-21T18:00:00.000Z',
          vendor: 'Transporte SRL',
          note: 'Entrega en obra',
        },
      ],
      createdAt: '2026-08-21T12:00:00.000Z',
    };
    const back = jobCostingFromApi(jobCostingToApi(costing));
    expect(back).toEqual(costing);
  });

  it('jobCostSummaryFromApi keeps explicit nulls (Data Truth) and breakdowns', () => {
    const summary = jobCostSummaryFromApi({
      revenue: null,
      estimated_direct_cost: null,
      actual_material_cost: 78,
      actual_material_truth: 'proxy',
      actual_labor_minutes: 180,
      actual_labor_cost: null,
      actual_other_cost: 105,
      actual_direct_cost: null,
      variance: null,
      expected_gross_margin: null,
      expected_margin_percent: null,
      actual_gross_margin: null,
      actual_margin_percent: null,
      minutes_by_category: { cut: 60, assembly: 90 },
      other_cost_by_kind: { freight: 80 },
    });
    expect(summary.revenue).toBeNull();
    expect(summary.actualLaborCost).toBeNull();
    expect(summary.actualDirectCost).toBeNull();
    expect(summary.actualMaterialCost).toBe(78);
    expect(summary.actualMaterialTruth).toBe('proxy');
    expect(summary.minutesByCategory.cut).toBe(60);
    expect(summary.minutesByCategory.warranty).toBe(0);
    expect(summary.otherCostByKind.freight).toBe(80);
  });

  it('materialCostValuationFromApi preserves valuation truth per line', () => {
    const valuation = materialCostValuationFromApi({
      lines: [
        { material_id: 'mat-1', quantity: 5, unit_cost: 10, amount: 50, basis: 'po_unit_cost', truth: 'actual' },
        { material_id: 'mat-2', quantity: 2, unit_cost: 8, amount: 16, basis: 'catalog', truth: 'proxy' },
      ],
      total: 66,
      truth: 'proxy',
      missing_valuation_material_ids: ['mat-3'],
    });
    expect(valuation.total).toBe(66);
    expect(valuation.truth).toBe('proxy');
    expect(valuation.lines[1]?.basis).toBe('catalog');
    expect(valuation.missingValuationMaterialIds).toEqual(['mat-3']);
  });
});

describe('site survey roundtrip (OC-040/OC-041)', () => {
  it('siteSurveyToApi/FromApi preserve spaces, intents, elements and authorship', () => {
    const survey: SiteSurvey = {
      id: 'svy-1',
      projectId: 'p-sv-1',
      revision: 3,
      createdAt: '2026-08-21T10:00:00.000Z',
      capturedByUserId: 'vend-1',
      verifiedAt: '2026-08-21T12:00:00.000Z',
      verifiedByUserId: 'ing-1',
      spaces: [
        {
          id: 'spc-1',
          name: 'Cocina',
          intent: 'fabrication',
          measures: {
            widthMm: 3200,
            heightMm: 2600,
            depthMm: 600,
            notes: 'Pared derecha con desplome',
            wallLengths: [{ wallSource: 'sketchup', planSpaceId: 'space-cocina', planWallId: 'wall-a', lengthMm: 2985 }],
          },
          preliminaryMeasures: { widthMm: 3150, heightMm: 2600 },
          elements: [
            { id: 'elm-1', kind: 'opening', label: 'Ventana', widthMm: 1200, heightMm: 900, distanceMm: 800 },
            { id: 'elm-2', kind: 'utility', label: 'Toma de agua', notes: 'Esquina NE' },
            {
              id: 'elm-3',
              kind: 'utility',
              label: 'Desagüe tarja',
              heightMm: 500,
              placement: { utilityKind: 'drain', wallSource: 'proyectar', planSpaceId: 'space-cocina', planWallId: 'wall-a', offsetMm: 1500, mountHeightMm: 350 },
            },
          ],
          plumbNote: 'Pared izquierda fuera de plomo 8mm',
          levelNote: 'Piso con caída al desagüe',
          squareNote: 'Esquina noroeste descuadrada',
          photoIds: ['ph-1', 'ph-2'],
          capturedAt: '2026-08-21T11:00:00.000Z',
          capturedByUserId: 'vend-1',
          approvedAt: '2026-08-21T12:30:00.000Z',
          approvedByUserId: 'ing-1',
        },
        {
          id: 'spc-2',
          name: 'Closet',
          intent: 'preliminary',
          elements: [],
          photoIds: [],
        },
      ],
    };
    const back = siteSurveyFromApi(siteSurveyToApi(survey));
    expect(back).toEqual(survey);
    // #1675 PS-12: the placement travels snake_case; an unplaced utility carries none.
    const wire = siteSurveyToApi(survey) as { spaces: { elements: Record<string, unknown>[] }[] };
    expect(wire.spaces[0]!.elements[2]!.placement).toEqual({
      utility_kind: 'drain', wall_source: 'proyectar', plan_space_id: 'space-cocina', plan_wall_id: 'wall-a', offset_mm: 1500, mount_height_mm: 350,
    });
    expect('placement' in wire.spaces[0]!.elements[1]!).toBe(false);
    // #1676 PS-13: the field wall lengths travel snake_case inside the measures; none → no key.
    const measuresWire = siteSurveyToApi(survey) as { spaces: { measures?: Record<string, unknown>; preliminary_measures?: Record<string, unknown> }[] };
    expect(measuresWire.spaces[0]!.measures!.wall_lengths).toEqual([
      { wall_source: 'sketchup', plan_space_id: 'space-cocina', plan_wall_id: 'wall-a', length_mm: 2985 },
    ]);
    expect('wall_lengths' in measuresWire.spaces[0]!.preliminary_measures!).toBe(false);
  });

  it('siteSurveyFromApi accepts camelCase payloads defensively and returns undefined for missing', () => {
    const back = siteSurveyFromApi({
      id: 'svy-2',
      projectId: 'p-2',
      revision: 1,
      spaces: [{ id: 'spc-1', name: 'Cocina', intent: 'field', elements: [], photoIds: [] }],
      createdAt: '2026-08-21T10:00:00.000Z',
      verifiedAt: null,
    });
    expect(back?.spaces[0]?.intent).toBe('field');
    expect(back?.verifiedAt).toBeUndefined();
    expect(siteSurveyFromApi(null)).toBeUndefined();
  });

  it('surveyGateBlockersFromApi maps the OC-041 blocker payload', () => {
    const blockers = surveyGateBlockersFromApi([
      { kind: 'preliminary_space', space_id: 'spc-2', space_name: 'Closet', message: '«Closet» sólo tiene medidas preliminares (comerciales)' },
      { kind: 'not_verified', message: 'El levantamiento no tiene verificación con autor' },
    ]);
    expect(blockers).toHaveLength(2);
    expect(blockers[0]?.spaceName).toBe('Closet');
    expect(blockers[1]?.kind).toBe('not_verified');
    expect(surveyGateBlockersFromApi(undefined)).toEqual([]);
  });
});

// ─── F142: categorías de materiales (subgrupos de tableros) ─────────────────

describe('materialCategoryToApi / materialCategoryFromApi', () => {
  it('round-trips snake_case parent/sort preserving optional parent', () => {
    const cat = { id: 'mc-1', name: 'Blancos', parentId: 'mc-root', sortOrder: 2 };
    const api = materialCategoryToApi(cat);
    expect(api.parent_id).toBe('mc-root');
    expect(api.sort_order).toBe(2);
    expect(materialCategoryFromApi(api as Record<string, unknown>)).toEqual(cat);

    const root = { id: 'mc-root', name: 'Melamina', sortOrder: 1 };
    const rootApi = materialCategoryToApi(root);
    expect(rootApi.parent_id).toBeNull();
    expect(materialCategoryFromApi(rootApi as Record<string, unknown>)).toEqual(root);
  });
});

describe('hardwareCategoryToApi / hardwareCategoryFromApi (#1507)', () => {
  it('round-trips snake_case parent/sort preserving optional parent', () => {
    const cat = { id: 'hc-1', name: 'Bisagras', parentId: 'hc-root', sortOrder: 2 };
    const api = hardwareCategoryToApi(cat);
    expect(api.parent_id).toBe('hc-root');
    expect(api.sort_order).toBe(2);
    expect(hardwareCategoryFromApi(api as Record<string, unknown>)).toEqual(cat);

    const root = { id: 'hc-root', name: 'Correderas', sortOrder: 1 };
    const rootApi = hardwareCategoryToApi(root);
    expect(rootApi.parent_id).toBeNull();
    expect(hardwareCategoryFromApi(rootApi as Record<string, unknown>)).toEqual(root);
  });
});

describe('hardwareToApi / hardwareFromApi — pieces round-trip (#1518)', () => {
  const base: Hardware = {
    id: 'hw-m',
    code: 'MBOX-IGM-M',
    name: 'Perfil MERIVOBOX M',
    unit: 'piece',
    costPerUnit: 80,
    active: true,
  };

  it('write lleva sólo identifiers + anchor + offsets; read conserva la forma', () => {
    const hw: Hardware = {
      ...base,
      visualAsset: { assetId: 'a0', assetRevisionId: 'r0', sha256: 'f'.repeat(64), representation: 'skp' } as Hardware['visualAsset'],
      pieces: [
        { anchor: 'left', asset: { assetId: 'a1', assetRevisionId: 'r1', sha256: 'e'.repeat(64) } as Hardware['visualAsset'], offsetMm: { x: 10, y: 0, z: 120 } },
        { anchor: 'right', asset: { assetId: 'a2', assetRevisionId: 'r2' } },
        { anchor: 'center' },
      ],
    };
    const api = hardwareToApi(hw) as Record<string, unknown>;
    const pieces = api.pieces as Record<string, unknown>[];
    expect(pieces).toHaveLength(3);
    expect(pieces[0]).toMatchObject({ anchor: 'left', offsetMm: { x: 10, y: 0, z: 120 } });
    // El write NUNCA persiste facts: sólo identifiers.
    expect(Object.keys(pieces[0]!.asset as Record<string, unknown>)).toEqual(['assetId', 'assetRevisionId']);
    expect(pieces[2]).toEqual({ anchor: 'center' });

    const round = hardwareFromApi(api);
    expect(round.pieces?.map((pc) => pc.anchor)).toEqual(['left', 'right', 'center']);
    expect(round.pieces?.[0]?.offsetMm).toEqual({ x: 10, y: 0, z: 120 });
  });

  it('herraje sin piezas: null en wire, undefined en dominio (legacy)', () => {
    const api = hardwareToApi(base) as Record<string, unknown>;
    expect(api.pieces).toBeNull();
    expect(hardwareFromApi(api).pieces).toBeUndefined();
  });

  it('anchors inválidos y duplicados no entran (fail-honest)', () => {
    const round = hardwareFromApi({
      ...base,
      pieces: [{ anchor: 'left', asset: { assetId: 'a1', assetRevisionId: 'r1' } }, { anchor: 'left' }, { anchor: 'far' }],
    });
    expect(round.pieces).toEqual([{ anchor: 'left', asset: { assetId: 'a1', assetRevisionId: 'r1' } }]);
  });
});

describe('hardwareToApi / hardwareFromApi — category + brand round-trip (#1507)', () => {
  const base: Hardware = {
    id: 'hw-1',
    code: 'HW-BIS',
    name: 'Bisagra',
    unit: 'piece',
    costPerUnit: 5,
    active: true,
  };

  it('round-trips categoryId and brand; legacy rows stay unset', () => {
    const hw: Hardware = {
      ...base,
      categoryId: 'hc-1',
      brand: 'Blum',
    };
    const api = hardwareToApi(hw);
    expect(api.category_id).toBe('hc-1');
    expect(api.brand).toBe('Blum');

    const round = hardwareFromApi(api as Record<string, unknown>);
    expect(round.categoryId).toBe('hc-1');
    expect(round.brand).toBe('Blum');
  });

  it("writes null/'' for unset category and brand (legacy shape)", () => {
    const api = hardwareToApi(base);
    expect(api.category_id).toBeNull();
    expect(api.brand).toBe('');
    const round = hardwareFromApi(api as Record<string, unknown>);
    expect(round.categoryId).toBeUndefined();
    expect(round.brand).toBeUndefined();
  });
});

describe('machine output selection mappers (#591)', () => {
  const flatRecord = {
    operation: 'cutting',
    machineProfileId: 'client-a-machine-b-hpp250',
    machineProfileRevisionId: 'r1',
    outputProfileId: 'ptx-generic',
    outputProfileRevisionId: 'r1',
    adapterId: 'granete-ptx',
    adapterVersion: '1.0.0',
    adapterImplementationDigest: '39df10ba24528b5d402a940ac2e6f9fc20b735011468013090cfc78f88511a28',
    version: 2,
    updatedAt: '2026-09-07T15:00:00Z',
    updatedBy: 'owner@example.com',
  };

  it('maps the FLAT record DTO (PUT response shape)', () => {
    const record = machineOutputSelectionRecordFromApi(flatRecord);
    expect(record.selection.operation).toBe('cutting');
    expect(record.selection.outputCompatibilityProfileId).toBe('ptx-generic');
    expect(record.selection.postprocessorAdapterId).toBe('granete-ptx');
    expect(record.selection.outputCompatibilityProfileDigest).toBeNull();
    expect(record.version).toBe(2);
    expect(record.updatedBy).toBe('owner@example.com');
  });

  it('maps the read model with flat records nested under selections (GET shape)', () => {
    const view = machineOutputSelectionsReadModelFromApi({
      selections: [
        {
          selection: flatRecord,
          machineLabel: 'HOLZMA (HOMAG) HPP 250',
          profileLabel: 'ptx-generic@r1',
          adapterLabel: 'granete-ptx · 1.0.0',
          supportStatus: 'NOT_TESTED',
          blockers: [{ code: 'SERIALIZER_NOT_IMPLEMENTED', detail: 'x' }],
        },
      ],
      catalog: {
        schemaId: 'granete.machine-output-catalog.v1',
        formatFamilyOperations: { ptx: ['cutting'] },
        machines: [],
        outputProfiles: [],
        adapters: [],
      },
    });
    expect(view.selections).toHaveLength(1);
    expect(view.selections[0]!.selection.selection.outputCompatibilityProfileId).toBe('ptx-generic');
    expect(view.selections[0]!.selection.version).toBe(2);
    expect(view.selections[0]!.blockers[0]!.code).toBe('SERIALIZER_NOT_IMPLEMENTED');
    expect(view.catalog.formatFamilyOperations.ptx).toEqual(['cutting']);
  });

  it('rejects a record missing required exact references', () => {
    expect(() => machineOutputSelectionRecordFromApi({ ...flatRecord, adapterId: '' })).toThrow();
  });
});

describe('component construction block round-trip (#1052 slice 1)', () => {
  const baseComponent = {
    id: 'c-const',
    code: 'PISO',
    name: 'Piso',
    placement: 'interno' as const,
    geometry: {
      kind: 'rectangular_board' as const,
      lengthMm: 568,
      widthMm: 560,
      thicknessMm: 18,
    },
    defaultEdges: [],
    optionRoles: ['INTERIOR'],
    active: true,
  };

  it('round-trips role, faces and joinery system', () => {
    const c: Component = {
      ...baseComponent,
      construction: {
        constructiveRole: 'horizontal',
        connectionFaces: ['left', 'right'],
        joinerySystemId: 'screw-only',
      },
    };
    const api = componentToApi(c);
    expect(api.construction).toEqual({
      constructive_role: 'horizontal',
      connection_faces: ['left', 'right'],
      joinery_system_id: 'screw-only',
    });
    const round = componentFromApi(api as Record<string, unknown>);
    expect(round.construction).toEqual({
      constructiveRole: 'horizontal',
      connectionFaces: ['left', 'right'],
      joinerySystemId: 'screw-only',
    });
  });

  it('never emits or reads a phantom empty block', () => {
    const empty = componentToApi({ ...baseComponent, construction: {} });
    expect(empty.construction).toBeUndefined();
    const absent = componentFromApi({ id: 'x', code: 'X', name: 'X', placement: 'base' } as Record<string, unknown>);
    expect(absent.construction).toBeUndefined();
    const emptyBlock = componentFromApi({
      id: 'x', code: 'X', name: 'X', placement: 'base',
      construction: { constructive_role: '', connection_faces: [], joinery_system_id: '' },
    } as Record<string, unknown>);
    expect(emptyBlock.construction).toBeUndefined();
  });
});

describe('agregado round-trip — elecciones de grupo sobreviven (#1168)', () => {
  // Payload con el shape EXACTO que sirve el backend (tags Go): placements
  // de componente con optionRole camelCase y líneas de herraje snake_case.
  // El bug #1168: hardwarePlacementFromApi descartaba optionRole (y
  // partRole/derivedMachining/doorAffinity), degradando cada elección de
  // grupo a "herraje específico" vacío al recargar, y el re-save del
  // catálogo completo persistía la degradación.
  const backendPayload = {
    id: 'b0000005-0000-0000-0000-000000000001',
    code: 'AGR-PUE-IZQ',
    name: 'Puerta Izquierda Gabinete',
    width_mm: 600,
    height_mm: 720,
    depth_mm: 18,
    components: [
      {
        componentId: 'b0000004-0000-0000-0000-00000000000e',
        quantity: 1,
        placementOverride: 'puerta',
        overrides: {
          hardwarePlacements: [
            {
              optionRole: 'JALADERA',
              anchorFace: 'front',
              relativePosition: { xMm: 30, yMm: 0, xFormula: 'PW-30', yFormula: 'PH-30' },
              rotationDeg: { y: 90 },
            },
            {
              optionRole: 'BISAGRA',
              partRole: 'cam',
              anchorFace: 'back',
              relativePosition: { xMm: 20.5, yMm: 90 },
            },
          ],
        },
      },
    ],
    hardware_lines: [
      { id: 'l1', quantity: 1, option_role: 'JALADERA', hardware_id: '' },
      { id: 'l2', quantity: 4, option_role: 'BISAGRA', hardware_id: '' },
      { id: 'l3', quantity: 1, option_role: '', hardware_id: 'hw-tornillo-35' },
    ],
  };

  it('preserva optionRole/partRole de los placements a través del round-trip', () => {
    const parsed = agregadoFromApi(backendPayload as Record<string, unknown>);
    const placements = parsed.components?.[0]?.overrides?.hardwarePlacements ?? [];
    expect(placements).toHaveLength(2);
    expect(placements[0]?.optionRole).toBe('JALADERA');
    expect(placements[0]?.hardwareId).toBe('');
    expect(placements[0]?.rotationDeg).toEqual({ x: 0, y: 90, z: 0 });
    expect(placements[0]?.relativePosition.xFormula).toBe('PW-30');
    expect(placements[1]?.optionRole).toBe('BISAGRA');
    expect(placements[1]?.partRole).toBe('cam');

    // Re-serializado: lo que va por PUT conserva la elección.
    const out = agregadoToApi(parsed);
    const outPlacements = (out.components as Record<string, unknown>[])[0] as Record<
      string,
      unknown
    >;
    const hw = (
      (outPlacements.overrides as Record<string, unknown>).hardwarePlacements as Record<
        string,
        unknown
      >[]
    );
    expect(hw[0]?.optionRole).toBe('JALADERA');
    expect(hw[1]?.optionRole).toBe('BISAGRA');
    expect(hw[1]?.partRole).toBe('cam');
  });

  it('preserva líneas de herraje de grupo (option_role sin hardware_id) y específicas', () => {
    const parsed = agregadoFromApi(backendPayload as Record<string, unknown>);
    expect(parsed.hardwareLines).toHaveLength(3);
    expect(parsed.hardwareLines?.[0]).toMatchObject({ optionRole: 'JALADERA', hardwareId: undefined });
    expect(parsed.hardwareLines?.[2]).toMatchObject({ hardwareId: 'hw-tornillo-35' });

    const out = agregadoToApi(parsed);
    const lines = out.hardware_lines as Record<string, unknown>[];
    expect(lines[0]?.option_role).toBe('JALADERA');
    expect(lines[0]?.hardware_id).toBe('');
    expect(lines[2]?.hardware_id).toBe('hw-tornillo-35');
  });
});

describe('#1633 familia de cajón en el mapper de agregados', () => {
  const family = {
    id: 'agr-lgx',
    code: 'LEGRABOX',
    name: 'Cajón Legrabox',
    drawerSystem: { brand: 'Blum', line: 'Legrabox' },
    variantSets: [
      {
        id: 'vs',
        dimension: 'height' as const,
        variants: [{ nominalDimensionMm: 90, hardwareId: 'k-n', label: 'N' }],
      },
    ],
  };

  it('drawer_system y la etiqueta de altura hacen el viaje de ida y vuelta', () => {
    const api = agregadoToApi(family);
    expect(api.drawer_system).toEqual({ brand: 'Blum', line: 'Legrabox' });
    const back = agregadoFromApi(api as unknown as Record<string, unknown>);
    expect(back.drawerSystem).toEqual(family.drawerSystem);
    expect(back.variantSets?.[0]?.variants[0]?.label).toBe('N');
  });

  it('un marcador vacío sigue marcando; su ausencia no inventa uno', () => {
    expect(agregadoFromApi({ id: 'a', code: 'A', name: 'A', drawer_system: {} }).drawerSystem).toEqual({});
    expect(agregadoFromApi({ id: 'b', code: 'B', name: 'B' }).drawerSystem).toBeUndefined();
    expect('drawer_system' in agregadoToApi({ id: 'c', code: 'C', name: 'C' })).toBe(false);
  });
});
