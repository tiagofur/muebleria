/**
 * Golden fixture derived from Plantilla_Muebles.xlsx (repo root).
 *
 * Source sheets:
 * - "⚙️ Configuración Costos" — material / edge / hardware unit costs
 * - "📋 Explosión y Despiece" — MOD-GAB-01 + MOD-CAJ-01 BOM rows
 * - "📊 Resumen y Cotización" — marginFactor=1.35 (B16), laborFixedCost=1200 (B17)
 *
 * Cached data_only values were empty; expected totals recomputed with PRD §13 /
 * Excel formulas (area, edge ML, boardCost without waste, edge by material name).
 *
 * Intentional divergences vs Excel workbook presentation:
 * - wastePercent = 0 (Excel has no merma column; F014 UI defaults 0%)
 * - laborModular = 0 (Excel only has project-level fixed labor B17)
 * - IVA none (Excel sale price is pre-tax)
 * - Edge resolution uses MaterialBoard.defaultEdgeBandId (FK), not display-name match
 */

import type {
  Catalog,
  Component,
  Customer,
  EdgeAssignment,
  Module,
  OptionChoices,
  Project,
  ProjectTemplate,
  QuoteBreakdown,
  Structure,
} from '../types';

const edgesAll = (
  L1: boolean,
  L2: boolean,
  W1: boolean,
  W2: boolean,
): readonly EdgeAssignment[] =>
  [
    { side: 'L1', enabled: L1 },
    { side: 'L2', enabled: L2 },
    { side: 'W1', enabled: W1 },
    { side: 'W2', enabled: W2 },
  ] as const;

// --- Catalog IDs (stable for tests) ---

export const IDS = {
  matArauco: 'mat-arauco-blanco',
  matMaderado: 'mat-maderado-frente',
  matMdf: 'mat-mdf-3mm',
  edgeArauco: 'edge-arauco-blanco',
  edgeMaderado: 'edge-maderado-frente',
  edgeMdf: 'edge-mdf-3mm',
  hwBisagra: 'hw-bisagra-cierre-lento',
  hwJaladera: 'hw-jaladera-acero',
  hwPata: 'hw-pata-regulable',
  hwTornillo: 'hw-tornillo-4x50',
  hwCorredera: 'hw-corredera-500',
  hwSoporte: 'hw-soporte-entrepano',
  /** F127 CNC drilling seeds: taquete, minifix (set) y placa base de bisagra. */
  hwTaquete: 'hw-taquete-8x30',
  hwMinifix: 'hw-minifix-15',
  hwPlacaBis: 'hw-placa-bisagra',
  /** Purchased plinth profile (plastic/aluminium look), unit meter. */
  hwZocloPerfil: 'hw-zoclo-perfil-alu',
  hwZocloPerfilBronce: 'hw-zoclo-perfil-bronce',
  hwZocloPerfilNegro: 'hw-zoclo-perfil-negro',
  ogInterior: 'og-interior',
  ogFrente: 'og-frente',
  ogFondo: 'og-fondo',
  ogBisagra: 'og-bisagra',
  ogCorredera: 'og-corredera',
  ogZoclo: 'og-zoclo',
  ogZocloPerfil: 'og-zoclo-perfil',
  modGab: 'mod-gab-01',
  modCaj: 'mod-caj-01',
  modBajoZoclo: 'mod-bajo-zoclo-600',
  /** Seed customers referenced by plantilla / demo projects. */
  custPlantilla1: 'cust-plantilla-1',
  custPlantilla2: 'cust-plantilla-2',
  project: 'proj-plantilla-demo',
  /** Seed first-open demo project (MOD-GAB-01 × 1 only). */
  projectDemo: 'proj-demo-plantilla',
  itemGab: 'item-gab-01',
  itemCaj: 'item-caj-01',
  itemDemoGab: 'item-demo-gab-01',
} as const;

export const plantillaChoices: OptionChoices = {
  INTERIOR: IDS.matArauco,
  FRENTE: IDS.matMaderado,
  FONDO: IDS.matMdf,
  BISAGRA: IDS.hwBisagra,
  CORREDERA: IDS.hwCorredera,
};

/**
 * Árbol de subgrupos de tableros compartido por los catálogos demo — los
 * `categoryId` de `plantillaCatalog.materials` apuntan a estos nodos.
 */
export const demoMaterialCategories: Catalog['materialCategories'] = [
  { id: 'cat-melamina', name: 'Melamina', sortOrder: 1 },
  { id: 'cat-mel-blancos', name: 'Blancos', parentId: 'cat-melamina', sortOrder: 1 },
  { id: 'cat-mel-maderados', name: 'Maderados', parentId: 'cat-melamina', sortOrder: 2 },
  { id: 'cat-mdf', name: 'MDF', sortOrder: 2 },
];

/**
 * #1507: subgrupos de herrajes demo — los `categoryId` de
 * `plantillaCatalog.hardware` apuntan a estos nodos (espejo de los tableros).
 */
export const demoHardwareCategories: Catalog['hardwareCategories'] = [
  { id: 'cat-hw-bisagras', name: 'Bisagras', sortOrder: 1 },
  { id: 'cat-hw-correderas', name: 'Correderas', sortOrder: 2 },
  { id: 'cat-hw-tiradores', name: 'Tiradores', sortOrder: 3 },
  { id: 'cat-hw-soportes', name: 'Soportes y patas', sortOrder: 4 },
];

export const plantillaCatalog: Catalog = {
  materialCategories: demoMaterialCategories,
  hardwareCategories: demoHardwareCategories,
  materials: [
    {
      id: IDS.matArauco,
      code: 'TAB-ARA-BLA',
      name: 'ARAUCO BLANCO',
      manufacturer: 'Arauco',
      categoryId: 'cat-mel-blancos',
      widthMm: 1830,
      lengthMm: 2440,
      thicknessMm: 15,
      grainDefault: false,
      boardPrice: 714.43,
      wastePercent: 0,
      costPerM2: 160,
      defaultEdgeBandId: IDS.edgeArauco,
      previewColor: '#F5F5F0',
      active: true,
    },
    {
      id: IDS.matMaderado,
      code: 'TAB-MAD-FRE',
      name: 'MADERADO FRENTE',
      manufacturer: 'Arauco',
      categoryId: 'cat-mel-maderados',
      widthMm: 1830,
      lengthMm: 2440,
      thicknessMm: 18,
      grainDefault: true,
      boardPrice: 1294.91,
      wastePercent: 0,
      costPerM2: 290,
      defaultEdgeBandId: IDS.edgeMaderado,
      previewColor: '#C4A574',
      active: true,
    },
    {
      id: IDS.matMdf,
      code: 'TAB-MDF-3',
      name: 'MDF 3MM',
      manufacturer: 'Masisa',
      categoryId: 'cat-mdf',
      widthMm: 1830,
      lengthMm: 2440,
      thicknessMm: 3,
      grainDefault: false,
      boardPrice: 334.89,
      wastePercent: 0,
      costPerM2: 75,
      defaultEdgeBandId: IDS.edgeMdf,
      previewColor: '#8B7355',
      active: true,
    },
  ],
  edges: [
    {
      id: IDS.edgeArauco,
      code: 'CAN-ARA-BLA',
      name: 'ARAUCO BLANCO',
      thicknessMm: 0.5,
      costPerMl: 12,
      active: true,
    },
    {
      id: IDS.edgeMaderado,
      code: 'CAN-MAD-FRE',
      name: 'MADERADO FRENTE',
      thicknessMm: 2,
      costPerMl: 25,
      active: true,
    },
    {
      id: IDS.edgeMdf,
      code: 'CAN-MDF-3',
      name: 'MDF 3MM',
      thicknessMm: 0,
      costPerMl: 0,
      active: true,
    },
  ],
  hardware: [
    {
      id: IDS.hwBisagra,
      code: 'HER-BIS-CL',
      name: 'Bisagra Cierre Lento',
      unit: 'piece',
      costPerUnit: 35,
      active: true,
      categoryId: 'cat-hw-bisagras',
      previewShape: 'hinge',
      previewColor: '#9aa0a6',
      previewMetalness: 0.85,
      previewRoughness: 0.3,
      previewSizeMm: 35,
      previewProjectionMm: 12,
      machining: {
        parts: [
          {
            id: 'cup',
            role: 'cup',
            operations: [
              {
                id: 'cup-35',
                kind: 'blind_hole',
                diameterMm: 35,
                depthMm: 12.5,
                xMm: 0,
                yMm: 0,
                face: 'anchor',
                label: 'Taza 35 mm',
              },
              {
                id: 'cup-fix-1',
                kind: 'screw_pilot',
                diameterMm: 5,
                depthMm: 10,
                xMm: 0,
                yMm: -22.5,
                face: 'anchor',
                label: 'Fijación taza 1',
              },
              {
                id: 'cup-fix-2',
                kind: 'screw_pilot',
                diameterMm: 5,
                depthMm: 10,
                xMm: 0,
                yMm: 22.5,
                face: 'anchor',
                label: 'Fijación taza 2',
              },
            ],
          },
        ],
      },
    },
    {
      id: IDS.hwJaladera,
      code: 'HER-JAL-INOX',
      name: 'Jaladera Acero Inox',
      unit: 'piece',
      costPerUnit: 45,
      active: true,
      categoryId: 'cat-hw-tiradores',
      brand: 'Blum',
      previewShape: 'bar-pull',
      previewColor: '#c8ccd0',
      previewMetalness: 0.9,
      previewRoughness: 0.18,
      previewSizeMm: 128,
      previewDiameterMm: 12,
      previewProjectionMm: 28,
    },
    {
      id: IDS.hwPata,
      code: 'HER-PATA-REG',
      name: 'Pata Regulable Plastica',
      unit: 'piece',
      costPerUnit: 15,
      active: true,
      previewShape: 'leg',
      previewColor: '#1a1a1a',
      previewMetalness: 0.3,
      previewRoughness: 0.6,
      previewSizeMm: 120,
      previewDiameterMm: 30,
    },
    {
      id: IDS.hwTornillo,
      code: 'HER-TOR-4X50',
      name: 'Tornillo 4x50 mm',
      unit: 'piece',
      costPerUnit: 0.5,
      active: true,
      machining: {
        parts: [
          {
            id: 'screw',
            role: 'screw',
            operations: [
              {
                id: 'pilot',
                kind: 'screw_pilot',
                diameterMm: 3,
                depthMm: 35,
                xMm: 0,
                yMm: 0,
                face: 'anchor',
                label: 'Piloto tornillo',
              },
            ],
          },
        ],
      },
    },
    {
      id: IDS.hwCorredera,
      code: 'HER-CORR-500',
      name: 'Corredera Telescópica 500mm',
      unit: 'set',
      costPerUnit: 120,
      active: true,
      previewShape: 'slide',
      previewColor: '#6a7080',
      previewMetalness: 0.7,
      previewRoughness: 0.35,
      previewSizeMm: 500,
      previewDiameterMm: 18,
    },
    {
      id: IDS.hwSoporte,
      code: 'HER-SOP-ENT',
      name: 'Soporte de Entrepaño',
      unit: 'piece',
      costPerUnit: 2,
      active: true,
    },
    {
      id: IDS.hwTaquete,
      code: 'HER-TAQ-8X30',
      name: 'Taquete Madera 8x30 mm',
      unit: 'piece',
      costPerUnit: 0.8,
      active: true,
      notes:
        'Perforación Ø8 × 15 mm por lado — el taquete de 30 mm se reparte entre ambas piezas.',
      machining: {
        parts: [
          {
            id: 'dowel',
            role: 'dowel',
            operations: [
              {
                id: 'dowel-8',
                kind: 'blind_hole',
                diameterMm: 8,
                depthMm: 15,
                xMm: 0,
                yMm: 0,
                face: 'anchor',
                label: 'Perforación por lado',
              },
            ],
          },
        ],
      },
    },
    {
      id: IDS.hwMinifix,
      code: 'HER-MIN-15',
      name: 'Minifix 15 mm (juego)',
      unit: 'set',
      costPerUnit: 4.5,
      active: true,
      notes:
        'Juego = cazuela + perno. La cazuela va en una pieza y el perno en la otra (unión costado-piso).',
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
                face: 'anchor',
                label: 'Piloto perno',
              },
            ],
          },
        ],
      },
    },
    {
      id: IDS.hwPlacaBis,
      code: 'HER-PLACA-BIS',
      name: 'Placa Base Bisagra',
      unit: 'piece',
      costPerUnit: 6,
      active: true,
      notes: 'Dos perforaciones a 32 mm (sistema 32) sobre el costado.',
      machining: {
        parts: [
          {
            id: 'plate',
            role: 'plate',
            operations: [
              {
                id: 'plate-fix-1',
                kind: 'screw_pilot',
                diameterMm: 5,
                depthMm: 10,
                xMm: 0,
                yMm: -16,
                face: 'anchor',
                label: 'Fijación placa 1',
              },
              {
                id: 'plate-fix-2',
                kind: 'screw_pilot',
                diameterMm: 5,
                depthMm: 10,
                xMm: 0,
                yMm: 16,
                face: 'anchor',
                label: 'Fijación placa 2',
              },
            ],
          },
        ],
      },
    },
    {
      id: IDS.hwZocloPerfil,
      code: 'HER-ZOC-ALU',
      name: 'Zoclo perfil aluminio natural',
      unit: 'meter',
      costPerUnit: 18,
      packageSize: 4,
      active: true,
      previewColor: '#c0c5cb',
      notes: 'Barra comercial 4 m — lista de compra redondea a barras.',
    },
    {
      id: IDS.hwZocloPerfilBronce,
      code: 'HER-ZOC-BRO',
      name: 'Zoclo perfil bronce',
      unit: 'meter',
      costPerUnit: 22,
      packageSize: 4,
      active: true,
      previewColor: '#8d6e42',
      notes: 'Barra comercial 4 m — acabado bronce.',
    },
    {
      id: IDS.hwZocloPerfilNegro,
      code: 'HER-ZOC-NEG',
      name: 'Zoclo perfil negro',
      unit: 'meter',
      costPerUnit: 22,
      packageSize: 4,
      active: true,
      previewColor: '#2c2f34',
      notes: 'Barra comercial 4 m — acabado negro mate.',
    },
  ],
  optionGroups: [
    {
      id: IDS.ogInterior,
      code: 'INTERIOR',
      name: 'Melamina de Interiores',
      kind: 'board',
      required: true,
      optionIds: [IDS.matArauco],
    },
    {
      id: IDS.ogFrente,
      code: 'FRENTE',
      name: 'Melamina de Frentes',
      kind: 'board',
      required: true,
      optionIds: [IDS.matMaderado],
    },
    {
      id: IDS.ogFondo,
      code: 'FONDO',
      name: 'Fondos delgados',
      kind: 'board',
      required: true,
      optionIds: [IDS.matMdf],
    },
    {
      id: IDS.ogBisagra,
      code: 'BISAGRA',
      name: 'Bisagras',
      kind: 'hardware',
      required: true,
      optionIds: [IDS.hwBisagra],
    },
    {
      id: IDS.ogCorredera,
      code: 'CORREDERA',
      name: 'Correderas',
      kind: 'hardware',
      required: true,
      optionIds: [IDS.hwCorredera],
    },
    {
      id: IDS.ogZoclo,
      code: 'ZOCLO',
      name: 'Melamina de zoclo',
      kind: 'board',
      required: false,
      // Front materials; if no choice, BOM falls back to FRENTE anyway.
      optionIds: [IDS.matMaderado, IDS.matArauco],
    },
    {
      id: IDS.ogZocloPerfil,
      code: 'ZOCLO_PERFIL',
      name: 'Zoclo perfil (ml)',
      kind: 'hardware',
      required: false,
      // Catalog-driven finishes: the workshop registers its own profiles
      // (aluminio / bronce / negro / …) as hardware options here.
      optionIds: [
        IDS.hwZocloPerfil,
        IDS.hwZocloPerfilBronce,
        IDS.hwZocloPerfilNegro,
      ],
    },
  ],
  customers: [
    {
      id: IDS.custPlantilla1,
      name: 'Cliente Plantilla',
      active: true,
    },
    {
      id: IDS.custPlantilla2,
      name: 'Cliente Demo',
      active: true,
    },
  ] satisfies readonly Customer[],
  modules: [], // filled below after module defs
};

export const modGab01: Module = {
  id: IDS.modGab,
  code: 'MOD-GAB-01',
  name: 'Gabinete 1 Puerta 300 x 720 x 590 mm',
  externalDims: { width: 300, height: 720, depth: 590 },
  furnitureType: 'inferior',
  structureId: 'struct-gab-01',
  // Module-level components: door (front) + shelf (interior), beyond the body.
  components: [
    { componentId: 'comp-gab-puerta', quantity: 1 },
    { componentId: 'comp-gab-entrepano', quantity: 1 },
  ],
  // Excel has no per-module labor; project-level fixed only
  hardwareLines: [
    {
      id: 'gab-h01',
      quantity: 2,
      optionRole: 'BISAGRA',
    },
    {
      id: 'gab-h02',
      quantity: 1,
      optionRole: 'FIXED',
      hardwareId: IDS.hwJaladera,
    },
    {
      id: 'gab-h03',
      quantity: 4,
      optionRole: 'FIXED',
      hardwareId: IDS.hwPata,
    },
    {
      id: 'gab-h04',
      quantity: 40,
      optionRole: 'FIXED',
      hardwareId: IDS.hwTornillo,
    },
    {
      id: 'gab-h05',
      quantity: 4,
      optionRole: 'FIXED',
      hardwareId: IDS.hwSoporte,
    },
  ],
};

export const modCaj01: Module = {
  id: IDS.modCaj,
  code: 'MOD-CAJ-01',
  name: 'Cajonera 4 Cajones 500 x 720 x 590 mm',
  externalDims: { width: 500, height: 720, depth: 590 },
  furnitureType: 'inferior',
  structureId: 'struct-caj-01',
  components: [
    { componentId: 'comp-caj-frente', quantity: 4 },
    { componentId: 'comp-caj-lateral', quantity: 8 },
    { componentId: 'comp-caj-frentetras', quantity: 4 },
    { componentId: 'comp-caj-fondo', quantity: 4 },
  ],
  hardwareLines: [
    {
      id: 'caj-h01',
      quantity: 4,
      optionRole: 'CORREDERA',
    },
    {
      id: 'caj-h02',
      quantity: 4,
      optionRole: 'FIXED',
      hardwareId: IDS.hwJaladera,
    },
    {
      id: 'caj-h03',
      quantity: 4,
      optionRole: 'FIXED',
      hardwareId: IDS.hwPata,
    },
    {
      id: 'caj-h04',
      quantity: 60,
      optionRole: 'FIXED',
      hardwareId: IDS.hwTornillo,
    },
  ],
};

// --- Reusable component seeds (F049 / H07) ---

export const seedComponentPuerta: Component = {
  id: 'seed-comp-puerta',
  code: 'COM-PUE-01',
  name: 'Puerta',
  placement: 'puerta',
  geometry: { kind: 'rectangular_board', lengthMm: 717, widthMm: 296, thicknessMm: 18 },
  defaultEdges: edgesAll(true, true, true, true),
  optionRoles: ['FRENTE'],
  active: true,
};

export const seedComponentEntrepano: Component = {
  id: 'seed-comp-entrepano',
  code: 'COM-ENT-01',
  name: 'Entrepaño Regulable',
  placement: 'interno',
  geometry: { kind: 'rectangular_board', lengthMm: 462, widthMm: 550, thicknessMm: 15 },
  defaultEdges: edgesAll(false, false, false, true),
  optionRoles: ['INTERIOR'],
  active: true,
};

export const seedComponentCostado: Component = {
  id: 'seed-comp-costado',
  code: 'COM-COS-01',
  name: 'Costado Lateral',
  placement: 'lateral_izquierdo',
  geometry: { kind: 'rectangular_board', lengthMm: 720, widthMm: 560, thicknessMm: 18 },
  defaultEdges: edgesAll(false, false, false, false),
  optionRoles: ['INTERIOR'],
  active: true,
};

export const seedComponentBase: Component = {
  id: 'seed-comp-base',
  code: 'COM-BAS-01',
  name: 'Base Estructura',
  placement: 'base',
  geometry: { kind: 'rectangular_board', lengthMm: 564, widthMm: 560, thicknessMm: 18 },
  defaultEdges: edgesAll(false, false, false, false),
  optionRoles: ['INTERIOR'],
  active: true,
};

/**
 * Frontal melamine plinth (zoclo). length along PW (W), height = B (plinth mm).
 * Material role ZOCLO → falls back to FRENTE when no choice.
 */
export const seedComponentZoclo: Component = {
  id: 'seed-comp-zoclo',
  code: 'COM-ZOC-01',
  name: 'Zoclo frontal',
  placement: 'custom',
  geometry: {
    kind: 'rectangular_board',
    lengthMm: 600,
    widthMm: 100,
    thicknessMm: 18,
    lengthFormula: 'PW',
    widthFormula: 'B',
  },
  defaultEdges: edgesAll(true, false, false, false),
  optionRoles: ['ZOCLO'],
  active: true,
  xFormula: '0',
  yFormula: '0',
  zFormula: '0',
  notes: 'Altura B desde Module.baseClearanceMm. En BOM solo si baseMode=plinth_board.',
};

// --- Parametric components for MOD-GAB-01 / MOD-CAJ-01 (Fase 2+3) ---
// Geometry formulas reproduce the exact Excel dimensions at each module's
// preset (W=width, H=height, D=depth in mm), so golden cost numbers are
// preserved while pieces become reusable + parametric.

/** Gabinete body: costado (L=H, W=D), respaldo, piso, manguetes. */
/** Gabinete body: costado (L=H, W=D), respaldo, piso, manguetes. */
const compGabCostado: Component = {
  id: 'comp-gab-costado',
  code: 'COM-GAB-COS',
  name: 'Costado Gabinete',
  placement: 'lateral_izquierdo',
  geometry: { kind: 'rectangular_board', lengthMm: 720, widthMm: 590, thicknessMm: 18, lengthFormula: 'PH', widthFormula: 'PD' },
  defaultEdges: edgesAll(true, true, true, true),
  optionRoles: ['INTERIOR'],
  active: true,
  xFormula: 'i * (PW - T)',
  yFormula: '0',
  zFormula: '0',
  // Match defaultPoseForPlacement laterals: vertical panel (thickness on X, length on Z-up).
  rotateX: 90,
  rotateY: 180,
  rotateZ: 90,
};
const compGabRespaldo: Component = {
  id: 'comp-gab-respaldo',
  code: 'COM-GAB-RES',
  name: 'Respaldo Gabinete',
  placement: 'trasera',
  geometry: { kind: 'rectangular_board', lengthMm: 689, widthMm: 269, thicknessMm: 18, lengthFormula: 'PH - 31', widthFormula: 'PW - 31' },
  defaultEdges: edgesAll(false, false, false, false),
  optionRoles: ['INTERIOR'],
  active: true,
  // Min-corner anchor: left=T, back=0. [90,180,0] rotation; mesh offset handles −X.
  xFormula: 'T',
  yFormula: '0',
  zFormula: 'T',
  rotateX: 90,
  rotateY: 180,
  rotateZ: 0,
};
const compGabPiso: Component = {
  id: 'comp-gab-piso',
  code: 'COM-GAB-PIS',
  name: 'Piso Gabinete',
  placement: 'base',
  // L along PW (grain left→right); W along PD. Edges swapped with L/W.
  geometry: { kind: 'rectangular_board', lengthMm: 269, widthMm: 590, thicknessMm: 18, lengthFormula: 'PW - 31', widthFormula: 'PD' },
  defaultEdges: edgesAll(true, true, false, false),
  optionRoles: ['INTERIOR'],
  active: true,
  xFormula: 'T',
  yFormula: '0',
  zFormula: '0',
  rotateX: 0,
  rotateY: 90,
  rotateZ: 0,
};
const compGabManguete: Component = {
  id: 'comp-gab-manguete',
  code: 'COM-GAB-MAN',
  name: 'Manguete',
  placement: 'frontal',
  geometry: { kind: 'rectangular_board', lengthMm: 269, widthMm: 120, thicknessMm: 18, lengthFormula: 'PW - 31', widthFormula: '120' },
  defaultEdges: edgesAll(true, true, false, false),
  optionRoles: ['INTERIOR'],
  active: true,
  xFormula: 'T',
  yFormula: 'i * (PD - 120)',
  zFormula: 'PH - T',
  rotateX: 0,
  rotateY: 0,
  rotateZ: 0,
};
/** Gabinete module-level components: door + shelf. */
const compGabPuerta: Component = {
  id: 'comp-gab-puerta',
  code: 'COM-GAB-PUE',
  name: 'Puerta Gabinete',
  placement: 'puerta',
  geometry: { kind: 'rectangular_board', lengthMm: 717, widthMm: 296, thicknessMm: 18, lengthFormula: 'PH - 3', widthFormula: 'PW - 4' },
  defaultEdges: edgesAll(true, true, true, true),
  optionRoles: ['FRENTE'],
  active: true,
  // Min-corner overlay: left=2, depth=PD (thickness grows outside to PD+T).
  xFormula: '2',
  yFormula: 'PD',
  zFormula: '2',
  rotateX: 90,
  rotateY: 180,
  rotateZ: 0,
};
const compGabEntrepano: Component = {
  id: 'comp-gab-entrepano',
  code: 'COM-GAB-ENT',
  name: 'Entrepaño Gabinete',
  placement: 'interno',
  geometry: { kind: 'rectangular_board', lengthMm: 520, widthMm: 269, thicknessMm: 18, lengthFormula: 'PH - 200', widthFormula: 'PW - 31' },
  defaultEdges: edgesAll(false, false, false, true),
  optionRoles: ['INTERIOR'],
  active: true,
  xFormula: 'T',
  yFormula: '0',
  zFormula: '150 + i * 200',
  rotateX: 0,
  rotateY: 0,
  rotateZ: 0,
};

/** Cajonera body: costados, piso, respaldo. */
const compCajCostado: Component = {
  id: 'comp-caj-costado',
  code: 'COM-CAJ-COS',
  name: 'Costado Cajonera',
  placement: 'lateral_izquierdo',
  geometry: { kind: 'rectangular_board', lengthMm: 720, widthMm: 590, thicknessMm: 18, lengthFormula: 'PH', widthFormula: 'PD' },
  defaultEdges: edgesAll(true, true, true, true),
  optionRoles: ['INTERIOR'],
  active: true,
  xFormula: 'i * (PW - T)',
  yFormula: '0',
  zFormula: '0',
  // Match defaultPoseForPlacement laterals: vertical panel (thickness on X, length on Z-up).
  rotateX: 90,
  rotateY: 180,
  rotateZ: 90,
};
const compCajPiso: Component = {
  id: 'comp-caj-piso',
  code: 'COM-CAJ-PIS',
  name: 'Piso Cajonera',
  placement: 'base',
  // L along PW (grain left→right); W along PD. Edges swapped with L/W.
  geometry: { kind: 'rectangular_board', lengthMm: 469, widthMm: 590, thicknessMm: 18, lengthFormula: 'PW - 31', widthFormula: 'PD' },
  defaultEdges: edgesAll(true, true, false, false),
  optionRoles: ['INTERIOR'],
  active: true,
  xFormula: 'T',
  yFormula: '0',
  zFormula: '0',
  rotateX: 0,
  rotateY: 90,
  rotateZ: 0,
};
const compCajRespaldo: Component = {
  id: 'comp-caj-respaldo',
  code: 'COM-CAJ-RES',
  name: 'Respaldo Cajonera',
  placement: 'trasera',
  geometry: { kind: 'rectangular_board', lengthMm: 689, widthMm: 469, thicknessMm: 18, lengthFormula: 'PH - 31', widthFormula: 'PW - 31' },
  defaultEdges: edgesAll(false, false, false, false),
  optionRoles: ['INTERIOR'],
  active: true,
  xFormula: 'T',
  yFormula: '0',
  zFormula: 'T',
  rotateX: 90,
  rotateY: 180,
  rotateZ: 0,
};
/** Cajonera module-level components: drawer parts. */
const compCajFrente: Component = {
  id: 'comp-caj-frente',
  code: 'COM-CAJ-FRE',
  name: 'Frente de Cajón',
  placement: 'frente_cajon',
  geometry: { kind: 'rectangular_board', lengthMm: 175, widthMm: 496, thicknessMm: 18 },
  defaultEdges: edgesAll(true, true, true, true),
  optionRoles: ['FRENTE'],
  active: true,
  xFormula: '2',
  yFormula: 'PD',
  zFormula: 'i * 175',
  rotateX: 90,
  rotateY: 180,
  rotateZ: 0,
};
const compCajLateral: Component = {
  id: 'comp-caj-lateral',
  code: 'COM-CAJ-LAT',
  name: 'Lateral de Cajón',
  placement: 'interno',
  geometry: { kind: 'rectangular_board', lengthMm: 500, widthMm: 120, thicknessMm: 18, lengthFormula: 'PW', widthFormula: '120' },
  defaultEdges: edgesAll(true, false, false, false),
  optionRoles: ['INTERIOR'],
  active: true,
  xFormula: 'i * (PW - T)',
  yFormula: '0',
  zFormula: '0',
  // Vertical board along run (same mesh convention as cabinet costados).
  rotateX: 90,
  rotateY: 90,
  rotateZ: 0,
};
const compCajFrenteTras: Component = {
  id: 'comp-caj-frentetras',
  code: 'COM-CAJ-FTC',
  name: 'Frente/Tras Cajón',
  placement: 'interno',
  geometry: { kind: 'rectangular_board', lengthMm: 412, widthMm: 120, thicknessMm: 18, lengthFormula: 'PW - 88', widthFormula: '120' },
  defaultEdges: edgesAll(true, false, false, false),
  optionRoles: ['INTERIOR'],
  active: true,
  xFormula: 'T',
  yFormula: 'i * (PD - 120)',
  zFormula: '0',
  rotateX: 0,
  rotateY: 0,
  rotateZ: 0,
};
const compCajFondo: Component = {
  id: 'comp-caj-fondo',
  code: 'COM-CAJ-FON',
  name: 'Fondo de Cajón',
  placement: 'trasera',
  geometry: { kind: 'rectangular_board', lengthMm: 500, widthMm: 442, thicknessMm: 3, lengthFormula: 'PW', widthFormula: 'PW - 58' },
  defaultEdges: edgesAll(false, false, false, false),
  optionRoles: ['FONDO'],
  active: true,
  xFormula: '29',
  yFormula: '0',
  zFormula: '0',
  rotateX: 0,
  rotateY: 0,
  rotateZ: 0,
};

/** Bodies (structures) for the two seed modules. */
const structGab01: Structure = {
  id: 'struct-gab-01',
  code: 'EST-GAB-01',
  name: 'Cuerpo Gabinete 1 Puerta',
  externalDims: { width: 300, height: 720, depth: 590 },
  components: [
    { componentId: 'comp-gab-costado', quantity: 2 },
    { componentId: 'comp-gab-respaldo', quantity: 1 },
    { componentId: 'comp-gab-piso', quantity: 1 },
    { componentId: 'comp-gab-manguete', quantity: 2 },
  ],
  presets: [{ id: 'preset-gab-300', name: '300×720×590', width: 300, height: 720, depth: 590 }],
  active: true,
};
const structCaj01: Structure = {
  id: 'struct-caj-01',
  code: 'EST-CAJ-01',
  name: 'Cuerpo Cajonera 4 Cajones',
  externalDims: { width: 500, height: 720, depth: 590 },
  components: [
    { componentId: 'comp-caj-costado', quantity: 2 },
    { componentId: 'comp-caj-piso', quantity: 1 },
    { componentId: 'comp-caj-respaldo', quantity: 1 },
  ],
  presets: [{ id: 'preset-caj-500', name: '500×720×590', width: 500, height: 720, depth: 590 }],
  active: true,
};

// --- Composed module seed ---

export const seedComposedModule: Module = {
  id: 'seed-mod-comp-001',
  code: 'MOD-COMP-001',
  name: 'Gabinete Compuesto 600',
  externalDims: { width: 600, height: 720, depth: 560 },
  furnitureType: 'inferior',
  structureId: 'seed-struct-test',
  components: [
    { componentId: 'seed-comp-puerta', quantity: 1 },
    { componentId: 'seed-comp-entrepano', quantity: 2 },
  ],
  // Commercial multi-size options for quote (#104). Base 600 remains the default size.
  presets: [
    { id: 'mod-preset-300', name: 'Ancho 300', width: 300, height: 720, depth: 560 },
    { id: 'mod-preset-400', name: 'Ancho 400', width: 400, height: 720, depth: 560 },
    { id: 'mod-preset-600', name: 'Ancho 600', width: 600, height: 720, depth: 560 },
  ],
  hardwareLines: [],
  notes: 'Mueble compuesto demo: estructura + puerta + entrepaños + presets 300/400/600',
};

/**
 * Inferior with melamine plinth (zoclo) demo — baseMode plinth_board + COM-ZOC-01.
 * Material inherits FRENTE when ZOCLO is not chosen on the quote line.
 */
export const seedModBajoZoclo: Module = {
  id: IDS.modBajoZoclo,
  code: 'MOD-BAJO-ZOCLO-600',
  name: 'Bajo 600 con zoclo melamina',
  externalDims: { width: 600, height: 720, depth: 560 },
  furnitureType: 'inferior',
  baseMode: 'plinth_board',
  baseClearanceMm: 100,
  structureId: 'seed-struct-test',
  components: [
    { componentId: 'seed-comp-puerta', quantity: 1 },
    { componentId: 'seed-comp-zoclo', quantity: 1 },
  ],
  hardwareLines: [
    { id: 'bz-h01', quantity: 2, optionRole: 'BISAGRA' },
  ],
  presets: [
    {
      id: 'bz-preset-600',
      name: 'Ancho 600',
      width: 600,
      height: 720,
      depth: 560,
    },
  ],
  notes:
    'Demo zoclo melamina: baseMode=plinth_board, B=100, componente COM-ZOC-01 (rol ZOCLO → fallback FRENTE).',
};

/**
 * Same body with purchased plinth profile (ml) — no melamine zoclo piece.
 */
export const seedModBajoPerfil: Module = {
  id: 'mod-bajo-perfil-600',
  code: 'MOD-BAJO-PERFIL-600',
  name: 'Bajo 600 con zoclo perfil (ml)',
  externalDims: { width: 600, height: 720, depth: 560 },
  furnitureType: 'inferior',
  baseMode: 'plinth_strip',
  baseClearanceMm: 100,
  structureId: 'seed-struct-test',
  components: [{ componentId: 'seed-comp-puerta', quantity: 1 }],
  hardwareLines: [
    { id: 'bp-h01', quantity: 2, optionRole: 'BISAGRA' },
    {
      id: 'bp-h-zoclo',
      quantity: 1,
      optionRole: 'ZOCLO_PERFIL',
      hardwareId: IDS.hwZocloPerfil,
      descriptionOverride: 'Zoclo perfil (ml frontal)',
    },
  ],
  notes:
    'Demo zoclo perfil: baseMode=plinth_strip; herraje HER-ZOC-ALU en ml = W/1000.',
};

/**
 * Valid structure fixture for seed/testing.
 *
 * Since F053 a Structure composes reusable Component instances instead of
 * carrying its own board parts. This fixture references the costado and base
 * components so the structure contributes those pieces to composed modules.
 */
const SEED_STRUCTURE: Structure = {
  id: 'seed-struct-test',
  code: 'EST-COMP-600',
  name: 'Estructura Compuesta 600',
  externalDims: { width: 600, height: 720, depth: 560 },
  components: [
    { componentId: 'seed-comp-costado', quantity: 2 },
    { componentId: 'seed-comp-base', quantity: 1 },
  ],
  presets: [
    { id: 'preset-600', name: 'Ancho 600', width: 600, height: 720, depth: 560 },
  ],
  active: true,
};

// --- Superior (Alacena) and Alto (Despensa) seed modules (#109 / H14) ---
// Minimal-but-valid parametric bodies. Components use PH/PW/PD formulas so the
// resolved pieces adapt to any preset dims. Not a "correct" alacena/despensa
// model — they exist so the seed showcases the three furniture types and the
// project measure-defaults UI has something to pre-select for each type.

/** Superior (alacena): costados + base + respaldo. Shallow depth (~320). */
const compAlacenaCostado: Component = {
  id: 'comp-alacena-costado',
  code: 'COM-ALA-COS',
  name: 'Costado Alacena',
  placement: 'lateral_izquierdo',
  geometry: { kind: 'rectangular_board', lengthMm: 720, widthMm: 320, thicknessMm: 18, lengthFormula: 'PH', widthFormula: 'PD' },
  defaultEdges: edgesAll(true, true, true, true),
  optionRoles: ['INTERIOR'],
  active: true,
  xFormula: 'i * (PW - T)',
  yFormula: '0',
  zFormula: '0',
  rotateX: 90,
  rotateY: 180,
  rotateZ: 90,
};
const compAlacenaBase: Component = {
  id: 'comp-alacena-base',
  code: 'COM-ALA-BAS',
  name: 'Base Alacena',
  placement: 'base',
  // L along PW (grain left→right); W along PD. Edges swapped with L/W.
  geometry: { kind: 'rectangular_board', lengthMm: 569, widthMm: 320, thicknessMm: 18, lengthFormula: 'PW - 31', widthFormula: 'PD' },
  defaultEdges: edgesAll(true, true, false, false),
  optionRoles: ['INTERIOR'],
  active: true,
  xFormula: 'T',
  yFormula: '0',
  zFormula: '0',
  rotateX: 0,
  rotateY: 90,
  rotateZ: 0,
};
const compAlacenaRespaldo: Component = {
  id: 'comp-alacena-respaldo',
  code: 'COM-ALA-RES',
  name: 'Respaldo Alacena',
  placement: 'trasera',
  geometry: { kind: 'rectangular_board', lengthMm: 689, widthMm: 569, thicknessMm: 18, lengthFormula: 'PH - 31', widthFormula: 'PW - 31' },
  defaultEdges: edgesAll(false, false, false, false),
  optionRoles: ['INTERIOR'],
  active: true,
  xFormula: 'T',
  yFormula: '0',
  zFormula: 'T',
  rotateX: 90,
  rotateY: 180,
  rotateZ: 0,
};
const structAlacena: Structure = {
  id: 'struct-alacena-600',
  code: 'EST-ALA-600',
  name: 'Cuerpo Alacena 600',
  externalDims: { width: 600, height: 720, depth: 320 },
  components: [
    { componentId: 'comp-alacena-costado', quantity: 2 },
    { componentId: 'comp-alacena-base', quantity: 1 },
    { componentId: 'comp-alacena-respaldo', quantity: 1 },
  ],
  presets: [{ id: 'preset-alacena-600', name: '600×720×320', width: 600, height: 720, depth: 320 }],
  active: true,
};
export const seedModAlacena: Module = {
  id: 'seed-mod-alacena-001',
  code: 'MOD-ALA-001',
  name: 'Alacena 1 Puerta 600 x 720 x 320 mm',
  externalDims: { width: 600, height: 720, depth: 320 },
  furnitureType: 'superior',
  structureId: 'struct-alacena-600',
  hardwareLines: [
    { id: 'ala-h01', quantity: 2, optionRole: 'BISAGRA' },
  ],
  presets: [
    { id: 'ala-preset-600', name: 'Ancho 600', width: 600, height: 720, depth: 320 },
    { id: 'ala-preset-800', name: 'Ancho 800', width: 800, height: 720, depth: 320 },
  ],
  notes: 'Alacena (superior) demo: cuerpo poco profundo para colgar.',
};

/** Alto (despensa): tall body (~2100 height). */
const compDespensaCostado: Component = {
  id: 'comp-despensa-costado',
  code: 'COM-DES-COS',
  name: 'Costado Despensa',
  placement: 'lateral_izquierdo',
  geometry: { kind: 'rectangular_board', lengthMm: 2100, widthMm: 600, thicknessMm: 18, lengthFormula: 'PH', widthFormula: 'PD' },
  defaultEdges: edgesAll(true, true, true, true),
  optionRoles: ['INTERIOR'],
  active: true,
  xFormula: 'i * (PW - T)',
  yFormula: '0',
  zFormula: '0',
  rotateX: 90,
  rotateY: 180,
  rotateZ: 90,
};
const compDespensaBase: Component = {
  id: 'comp-despensa-base',
  code: 'COM-DES-BAS',
  name: 'Base Despensa',
  placement: 'base',
  // L along PW (grain left→right); W along PD. Edges swapped with L/W.
  geometry: { kind: 'rectangular_board', lengthMm: 569, widthMm: 600, thicknessMm: 18, lengthFormula: 'PW - 31', widthFormula: 'PD' },
  defaultEdges: edgesAll(true, true, false, false),
  optionRoles: ['INTERIOR'],
  active: true,
  xFormula: 'T',
  yFormula: '0',
  zFormula: '0',
  rotateX: 0,
  rotateY: 90,
  rotateZ: 0,
};
const compDespensaRespaldo: Component = {
  id: 'comp-despensa-respaldo',
  code: 'COM-DES-RES',
  name: 'Respaldo Despensa',
  placement: 'trasera',
  geometry: { kind: 'rectangular_board', lengthMm: 2069, widthMm: 569, thicknessMm: 18, lengthFormula: 'PH - 31', widthFormula: 'PW - 31' },
  defaultEdges: edgesAll(false, false, false, false),
  optionRoles: ['INTERIOR'],
  active: true,
  xFormula: 'T',
  yFormula: '0',
  zFormula: 'T',
  rotateX: 90,
  rotateY: 180,
  rotateZ: 0,
};
// #1389: mirrors the REAL catalog's COM-ENT-REG v25 (Taller inicial) so the
// demo despensa distributes shelves exactly like the authored one. H in spatial
// formulas is the part thickness, so z centers each board on PH/(N+1)*(i+1).
const compDespensaEntrepano: Component = {
  id: 'comp-despensa-entrepano',
  code: 'COM-DES-ENT',
  name: 'Entrepaño Despensa',
  placement: 'interno',
  geometry: {
    kind: 'rectangular_board',
    lengthMm: 418,
    widthMm: 570,
    thicknessMm: 15,
    lengthFormula: 'PW - 2*T',
    widthFormula: 'PD - 5 - T - 35',
  },
  defaultEdges: edgesAll(true, true, true, true),
  optionRoles: ['INTERIOR'],
  active: true,
  xFormula: 'T',
  yFormula: 'T+5',
  zFormula: 'PH/(N+1)*(i+1) - H/2',
  rotateX: 0,
  rotateY: 90,
  rotateZ: 0,
};
const structDespensa: Structure = {
  id: 'struct-despensa-600',
  code: 'EST-DES-600',
  name: 'Cuerpo Despensa 600',
  externalDims: { width: 600, height: 2100, depth: 600 },
  components: [
    { componentId: 'comp-despensa-costado', quantity: 2 },
    { componentId: 'comp-despensa-base', quantity: 1 },
    { componentId: 'comp-despensa-respaldo', quantity: 1 },
  ],
  presets: [{ id: 'preset-despensa-600', name: '600×2100×600', width: 600, height: 2100, depth: 600 }],
  active: true,
};
export const seedModDespensa: Module = {
  id: 'seed-mod-despensa-001',
  code: 'MOD-DES-001',
  name: 'Despensa 2 Puertas 600 x 2100 x 600 mm',
  externalDims: { width: 600, height: 2100, depth: 600 },
  furnitureType: 'alto',
  structureId: 'struct-despensa-600',
  hardwareLines: [
    { id: 'des-h01', quantity: 4, optionRole: 'BISAGRA' },
  ],
  // #1389: shelf row at module level (like the REAL MOD-DES-2P v194 — the body
  // comes from the structure, the entrepaño is a module component so the
  // componentQuantity binding can drive its count).
  components: [
    { componentId: 'comp-despensa-entrepano', quantity: 4 },
  ],
  parameterDefinitions: [
    {
      name: 'entrepanos',
      label: 'Entrepaños',
      type: 'number',
      defaultValue: 4,
      unit: 'count',
      integer: true,
      min: 0,
      max: 8,
      step: 1,
      category: 'configuration',
      required: true,
      sortOrder: 10,
      binding: { version: 1, kind: 'componentQuantity', componentId: 'comp-despensa-entrepano' },
    },
  ],
  // El preset se conserva SOLO en este fixture TS (preview/demo del editor);
  // el seed Go siembra MOD-DES-001 sin presets a propósito — divergencia
  // intencional, no drift (#1398): los ids de presets son identidad del
  // cliente y un clon de plantilla no debe arrastrarlos.
  presets: [
    { id: 'des-preset-2100', name: 'Alto 2100', width: 600, height: 2100, depth: 600 },
  ],
  notes: 'Despensa (alto) demo: cuerpo alto tipo pantry.',
};

export const plantillaCatalogWithModules: Catalog = {
  ...plantillaCatalog,
  modules: [
    modGab01,
    modCaj01,
    seedComposedModule,
    seedModBajoZoclo,
    seedModBajoPerfil,
    seedModAlacena,
    seedModDespensa,
  ],
  structures: [structGab01, structCaj01, SEED_STRUCTURE, structAlacena, structDespensa],
  components: [
    seedComponentPuerta,
    seedComponentEntrepano,
    seedComponentCostado,
    seedComponentBase,
    seedComponentZoclo,
    compGabCostado,
    compGabRespaldo,
    compGabPiso,
    compGabManguete,
    compGabPuerta,
    compGabEntrepano,
    compCajCostado,
    compCajPiso,
    compCajRespaldo,
    compCajFrente,
    compCajLateral,
    compCajFrenteTras,
    compCajFondo,
    compAlacenaCostado,
    compAlacenaBase,
    compAlacenaRespaldo,
    compDespensaCostado,
    compDespensaBase,
    compDespensaRespaldo,
    compDespensaEntrepano,
  ],
};

export const plantillaProject: Project = {
  id: IDS.project,
  name: 'Mobiliario Residencial Estándar',
  customerId: IDS.custPlantilla1,
  authoringSurface: 'proyectar',
  currency: 'MXN',
  marginFactor: 1.35,
  laborFixedCost: 1200,
  status: 'draft',
  items: [
    {
      id: IDS.itemGab,
      moduleId: IDS.modGab,
      quantity: 1,
      optionChoices: plantillaChoices,
    },
    {
      id: IDS.itemCaj,
      moduleId: IDS.modCaj,
      quantity: 1,
      optionChoices: plantillaChoices,
    },
  ],
  createdAt: '2026-07-15T00:00:00.000Z',
  updatedAt: '2026-07-15T00:00:00.000Z',
};

/**
 * Seed / acceptance project: MOD-GAB-01 × 1 only with plantilla option choices.
 * Same margin + laborFixed as plantilla workbook (B16/B17); BOM is GAB-only.
 */
export const plantillaGabOnlyProject: Project = {
  id: IDS.projectDemo,
  name: 'Demo plantilla',
  customerId: IDS.custPlantilla2,
  authoringSurface: 'proyectar',
  currency: 'MXN',
  marginFactor: 1.35,
  laborFixedCost: 1200,
  status: 'draft',
  items: [
    {
      id: IDS.itemDemoGab,
      moduleId: IDS.modGab,
      quantity: 1,
      optionChoices: plantillaChoices,
    },
  ],
  createdAt: '2026-07-15T00:00:00.000Z',
  updatedAt: '2026-07-15T00:00:00.000Z',
};

/** Fresh copy for seed workspace (avoids accidental mutation of fixture). */
export function createPlantillaDemoProject(): Project {
  return {
    ...plantillaGabOnlyProject,
    items: plantillaGabOnlyProject.items.map((item) => ({
      ...item,
      optionChoices: { ...item.optionChoices },
    })),
  };
}

/**
 * Expected totals recomputed from Plantilla_Muebles.xlsx input rows.
 * Resumen B15 = directCost; B18 = (B15 * B16) + B17 with B16=1.35, B17=1200.
 */
export const plantillaExpected: Pick<
  QuoteBreakdown,
  | 'materialsCost'
  | 'edgeTotal'
  | 'hardwareTotal'
  | 'directCost'
  | 'laborModular'
  | 'laborFixedCost'
  | 'marginFactor'
  | 'salePrice'
> = {
  materialsCost: 792.5836,
  edgeTotal: 412.238,
  hardwareTotal: 953,
  directCost: 2157.8216,
  laborModular: 0,
  laborFixedCost: 1200,
  marginFactor: 1.35,
  salePrice: 4113.05916,
};

/**
 * GAB-only expected totals (MOD-GAB-01 × 1, plantillaChoices, waste 0).
 * Same formula as dual golden; laborFixedCost still project-level 1200.
 * Not the dual-module Resumen sheet total (that includes CAJ).
 */
export const plantillaGabOnlyExpected: Pick<
  QuoteBreakdown,
  | 'materialsCost'
  | 'edgeTotal'
  | 'hardwareTotal'
  | 'directCost'
  | 'laborModular'
  | 'laborFixedCost'
  | 'marginFactor'
  | 'salePrice'
> = {
  materialsCost: 285.24184,
  edgeTotal: 136.126,
  hardwareTotal: 203,
  directCost: 624.36784,
  laborModular: 0,
  laborFixedCost: 1200,
  marginFactor: 1.35,
  salePrice: 2042.896584,
};

export const GOLDEN_FIXTURE = {
  catalog: plantillaCatalogWithModules,
  project: plantillaProject,
  expected: plantillaExpected,
  source: {
    workbook: 'Plantilla_Muebles.xlsx',
    materials: 'Configuración Costos!A5:B7',
    edges: 'Configuración Costos!E5:F7',
    hardware: 'Configuración Costos!A13:B18',
    bom: 'Explosión y Despiece!A5:J30',
    margin: 'Resumen y Cotización!B16',
    laborFixed: 'Resumen y Cotización!B17',
  },
} as const;

/**
 * Seed project template (#110 / H15): "Cocina estándar 3 m". Mixes the three
 * furniture types (inferior + superior + alto) so it doubles as a demo of the
 * project measure-defaults feature (#109). A fresh-open workspace exposes it so
 * the user can start a quote from a recipe instead of from scratch.
 *
 * Items reference seed modules by id; optionChoices carry INTERIOR/FRENTE/FONDO/
 * BISAGRA defaults so resolveBom doesn't throw. No customer/status — a template
 * is a recipe, not a quote.
 */
export const seedCocinaEstandarTemplate: ProjectTemplate = {
  id: 'tmpl-cocina-estandar-3m',
  name: 'Cocina estándar 3 m',
  currency: 'MXN',
  marginFactor: 1.35,
  laborFixedCost: 1200,
  items: [
    {
      id: 'tmpl-item-gab',
      moduleId: IDS.modGab,
      quantity: 2,
      optionChoices: plantillaChoices,
    },
    {
      id: 'tmpl-item-caj',
      moduleId: IDS.modCaj,
      quantity: 1,
      optionChoices: plantillaChoices,
    },
    {
      id: 'tmpl-item-alacena',
      moduleId: 'seed-mod-alacena-001',
      quantity: 2,
      optionChoices: plantillaChoices,
      measurePresetId: 'ala-preset-600',
    },
  ],
  measureDefaults: {
    inferior: { depth: 590, height: 720 },
    superior: { depth: 320, height: 720 },
  },
  notes: 'Plantilla demo: 2 gabinetes + 1 cajonera (inferiores) + 2 alacenas (superiores).',
  createdAt: '2026-07-01T00:00:00.000Z',
  updatedAt: '2026-07-01T00:00:00.000Z',
};

/** F011 GAB-only golden (seed demo quotation path). */
export const GAB_ONLY_GOLDEN = {
  catalog: plantillaCatalogWithModules,
  project: plantillaGabOnlyProject,
  expected: plantillaGabOnlyExpected,
  source: {
    workbook: 'Plantilla_Muebles.xlsx',
    module: 'MOD-GAB-01',
    bom: 'Explosión y Despiece (GAB rows only)',
    margin: 'Resumen y Cotización!B16',
    laborFixed: 'Resumen y Cotización!B17',
  },
} as const;

export * from './releaseLabels';
