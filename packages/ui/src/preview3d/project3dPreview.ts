/**
 * Resolve all (or one) project line items into a linear kitchen-run 3D layout.
 */

import type {
  Agregado,
  Catalog,
  Hardware,
  Module,
  ModuleBaseMode,
  ModuleComponentInstance,
  OptionChoices,
  Project,
  ProjectItem,
  ProjectedAssembly,
  ResolvedBoardPart,
  ResolvedModuleAssembly,
  Structure,
  VisualAssetLookup,
} from '@granete/domain';
import { doorHingeAvoidClearanceMm, eulerXyzMatrix, hasHingeCountRuleDoor, hingeAvoidObstaclesForDoor, hingeNoticeMessage, hingeYFromDoorBottom, kitPartDoorPlacement } from '@granete/domain';
import {
  defaultMeasurePresetId,
  evaluatePartFormula,
  layoutKitchenPlacements,
  plinthSidesForPlacement,
  projectModuleAssembliesFor3D,
  resolveAgregadoInstance,
  resolveBaseClearanceWithContext,
  resolveBaseModeWithContext,
  resolveBoardOptionChoiceId,
  resolveBom,
  resolveHardwarePlacement,
  resolvePlacementHardwareId,
  placementsForCopy,
  resolveItemDims,
  resolveModuleAgregadoAssemblies,
  resolveModuleAgregadoAssembliesDetailed,
  type ModuleAssemblyRejection,
  baseContextForItem,
  type BaseResolutionContext,
  type PlinthSides,
  ZOCLO_BOARD_ROLE,
  ZOCLO_STRIP_ROLE,
  PATAS_ROLE,
  type ResolvedHardwarePlacement,
  type ResolvedWallFrame,
} from '@granete/domain';
import { defaultOptionChoicesForModule } from '../modules/moduleHelpers';
import type { Module3DCatalogInput } from '../modules/module3dPreview';
import type { FurniturePreviewItemRequest } from '@granete/storage';
import {
  drawableFurniture,
  FURNITURE_PREVIEW_LOADING,
  type FurniturePreviewLookup,
} from './furniturePreview';
import {
  DEFAULT_MODULE_FOOTPRINT_MM,
  layoutProjectRun,
  PROJECT_RUN_GAP_MM,
  type PlacedModuleFootprint,
} from './project3dLayout';

export type ProjectModule3DInstance = {
  readonly instanceKey: string;
  readonly itemId: string;
  readonly moduleId: string;
  readonly label: string;
  readonly parts: readonly ResolvedBoardPart[];
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly originX: number;
  readonly originY: number;
  readonly originZ: number;
  /** Workshop plan yaw (degrees). Width follows wall; 0 = straight run. */
  readonly yawDeg: number;
  /** Plinth/legs clearance under floor units (mm); 0 if none / wall-hung. */
  readonly baseClearanceMm: number;
  /** Base treatment mode driving the 3D base (F087). */
  readonly baseMode: ModuleBaseMode;
  /** Resolved melamine material for the plinth board (board mode, F087). */
  readonly plinthMaterialId?: string;
  /** Preview color for purchased profile / legs hardware (F087). */
  readonly plinthHardwareColor?: string;
  /** Material thickness for thin plinth panels (F088). */
  readonly plinthMaterialThicknessMm?: number;
  /** Exposed plinth sides for this placement — returns to render (F088). */
  readonly plinthSides?: PlinthSides;
  readonly elevation: 'floor' | 'wall';
  /** Visual countertop slab (floor units only, presentation). */
  readonly showCountertop: boolean;
  /**
   * Parametric hardware placements (jaladeras) resolved to board-LOCAL mm
   * (Fase 2, WU3). Additive: `[]` when no component instance carries
   * `overrides.hardwarePlacements` or every hardware lacks a previewShape —
   * the `parts` output is byte-identical to the pre-Fase-2 bridge in that case
   * (VH-04 no-regression). Never reaches the Optimizer/cut path (VH-08).
   */
  readonly resolvedHardwarePlacements: readonly ResolvedHardwarePlacement[];
  readonly resolvedAssemblies?: readonly ResolvedModuleAssembly[];
  readonly assemblies?: readonly ProjectedAssembly[];
  /** #1493 slice 2: bahías sin ensamble (aviso visible en la UI). */
  readonly assemblyRejections?: readonly ModuleAssemblyRejection[];
  readonly error: string | null;
};

export type Project3DPreviewResult = {
  readonly modules: readonly ProjectModule3DInstance[];
  readonly totalWidth: number;
  readonly totalHeight: number;
  readonly totalDepth: number;
  readonly empty: boolean;
  readonly errors: readonly string[];
  /** How modules were positioned. */
  readonly layoutMode: 'linear' | 'kitchen';
  /** Count of instances anchored on walls (kitchen mode only). */
  readonly placedCount: number;
  /** Count of quote instances not on the plan (shown as linear tail when kitchen). */
  readonly unplacedCount: number;
  /** Resolved wall frames when layoutMode is kitchen (shifted to +X/+Y). */
  readonly walls: readonly ResolvedWallFrame[];
  /** #1493 slice 2: rechazos de ensamble agregados de todos los módulos. */
  readonly assemblyRejections: readonly ModuleAssemblyRejection[];
  /**
   * #1714: bisagras del patrón que siguen sobre un entrepaño o cajón interno
   * (extremos fijos, o intermedias sin hueco libre) — aviso visible.
   */
  readonly hingeNotices: readonly string[];
};

function dimsForModule(
  module: Module,
  measurePresetId: string | undefined,
  structures: Module3DCatalogInput['structures'],
  customDims?: ProjectItem['customDims'],
  /** #1496: contexto para derivar el eje del espesor del panel. */
  panelCtx?: Parameters<typeof resolveItemDims>[3],
): { width: number; height: number; depth: number } {
  // F144: single-source dims (customDims → preset → module/structure).
  const structure = module.structureId
    ? structures.find((s) => s.id === module.structureId)
    : undefined;
  const resolved = resolveItemDims(
    { customDims, measurePresetId },
    module,
    structure,
    panelCtx,
  );
  return {
    width: resolved.width,
    height: resolved.height,
    depth: resolved.depth,
  };
}

/** Everything a line's choices, size and base resolve to without a recipe. */
function resolveItemContext(
  item: ProjectItem,
  module: Module,
  project: Project,
  catalogInput: Module3DCatalogInput,
) {
  const measurePresetId =
    item.measurePresetId?.trim() ||
    defaultMeasurePresetId(module) ||
    undefined;
  const defaults = defaultOptionChoicesForModule(
    module,
    catalogInput.optionGroups,
    catalogInput.components,
    catalogInput.structures,
    catalogInput.agregados,
  );
  const choices: OptionChoices = {
    ...defaults,
    ...(project.projectLevelChoices ?? {}),
    ...item.optionChoices,
  };

  // #1496: dims del panel con el eje derivado del material de frentes —
  // mismas choices que verá el BOM del preview (defaults + proyecto + ítem).
  const dims = dimsForModule(
    module,
    measurePresetId,
    catalogInput.structures,
    item.customDims,
    { optionChoices: choices, materials: catalogInput.materials },
  );

  // F087 — base treatment for the 3D scene: mode (item → module) plus the
  // melamine material / purchased-hardware color the meshes should wear.
  const baseContext: BaseResolutionContext = baseContextForItem(project, item);
  const baseMode = resolveBaseModeWithContext(module, baseContext);
  const baseClearanceMm = resolveBaseClearanceWithContext(module, baseContext);
  const plinthMaterialId = resolveBoardOptionChoiceId(
    ZOCLO_BOARD_ROLE,
    choices,
  );
  const plinthHardwareId =
    choices[ZOCLO_STRIP_ROLE]?.trim() || choices[PATAS_ROLE]?.trim();
  const plinthHardware = plinthHardwareId
    ? catalogInput.hardware.find((h) => h.id === plinthHardwareId)
    : undefined;
  const plinthMaterial = plinthMaterialId
    ? catalogInput.materials.find((m) => m.id === plinthMaterialId)
    : undefined;

  return {
    measurePresetId,
    choices,
    dims,
    baseContext,
    base: {
      baseMode,
      baseClearanceMm,
      ...(plinthMaterialId ? { plinthMaterialId } : {}),
      ...(plinthHardware?.previewColor
        ? { plinthHardwareColor: plinthHardware.previewColor }
        : {}),
      ...(plinthMaterial?.thicknessMm
        ? { plinthMaterialThicknessMm: plinthMaterial.thicknessMm }
        : {}),
    },
  };
}

function resolveItemBom(
  item: ProjectItem,
  module: Module,
  project: Project,
  catalogInput: Module3DCatalogInput,
  options: {
    readonly availableAssets?: ReadonlySet<string>;
    readonly visualAssetLookup?: VisualAssetLookup;
  } = {},
): {
  parts: readonly ResolvedBoardPart[];
  resolvedHardwarePlacements: readonly ResolvedHardwarePlacement[];
  resolvedAssemblies?: readonly ResolvedModuleAssembly[];
  assemblies?: readonly ProjectedAssembly[];
  /** #1493 slice 2: bahías que NO emitieron ensamble — la UI muestra el aviso. */
  assemblyRejections?: readonly ModuleAssemblyRejection[];
  /** #1714: bisagras que siguen sobre un obstáculo (aviso visible). */
  hingeNotices?: readonly string[];
  width: number;
  height: number;
  depth: number;
  error: string | null;
  baseMode: ModuleBaseMode;
  baseClearanceMm: number;
  plinthMaterialId?: string;
  plinthHardwareColor?: string;
  plinthMaterialThicknessMm?: number;
} {
  const { measurePresetId, choices, dims, baseContext, base } = resolveItemContext(
    item, module, project, catalogInput,
  );

  const catalog: Catalog = {
    materials: catalogInput.materials,
    edges: catalogInput.edges,
    hardware: catalogInput.hardware,
    optionGroups: catalogInput.optionGroups,
    modules: catalogInput.modules,
    structures: catalogInput.structures,
    components: catalogInput.components,
    // Thread agregados so resolveBom → resolveComposedModule can expand
    // module.agregados / structure.agregados into board parts. Without this,
    // agregado components never reach the preview BOM (engine/bom.ts reads
    // `catalog.agregados ?? []`).
    agregados: catalogInput.agregados,
    // #1579 PR2: la política del catálogo gobierna el conteo del patrón.
    constructionPolicy: catalogInput.constructionPolicy,
  };

  const detailed = resolveModuleAgregadoAssembliesDetailed(
    module,
    dims,
    catalogInput,
    {
      optionChoices: choices,
      visualAssetLookup: options.visualAssetLookup,
    },
  );
  const resolvedAssemblies = detailed.assemblies;
  const assemblies = projectModuleAssembliesFor3D(resolvedAssemblies, {
    availableAssets: options.availableAssets,
  });

  try {
    const bom = resolveBom(module, choices, catalog, measurePresetId, undefined, baseContext, item.customDims);
    const hingeNotices = new Set<string>();
    const resolvedHardwarePlacements = resolveModuleHardwarePlacements(
      // #1592: a fixed plate mounts on the side panel's inner face, which only
      // exists with the width this line resolved (server parity, #454).
      { ...module, widthMm: dims.width },
      bom.boardParts,
      catalogInput.hardware,
      {
        structures: catalogInput.structures,
        agregados: catalogInput.agregados,
        optionChoices: choices,
        constructionPolicy: catalogInput.constructionPolicy,
        // El aviso nombra el mueble: dos ítems con la misma puerta no se
        // funden en una sola línea.
        onHingeAvoidConflict: (notice) => hingeNotices.add(`${module.code} — ${module.name}: ${notice}`),
      },
    );
    return {
      parts: bom.boardParts,
      resolvedHardwarePlacements,
      ...(hingeNotices.size > 0 ? { hingeNotices: [...hingeNotices] } : {}),
      resolvedAssemblies,
      assemblies,
      // #1493 slice 2: rechazos explícitos por bahía — el preview nunca
      // omite un cajón sin decirlo (sólo viajan cuando existen).
      ...(detailed.rejections.length > 0 ? { assemblyRejections: detailed.rejections } : {}),
      ...dims,
      ...base,
      error:
        bom.boardParts.length === 0
          ? 'Sin piezas (faltan estructura/componentes).'
          : null,
    };
  } catch (e) {
    return {
      parts: [],
      resolvedHardwarePlacements: [],
      resolvedAssemblies: [],
      assemblies: [],
      // #1493 slice 2: aunque el BOM falle, los rechazos del ensamble ya se
      // resolvieron — se superficen igual (nunca ocultar una bahía).
      ...(detailed.rejections.length > 0 ? { assemblyRejections: detailed.rejections } : {}),
      ...dims,
      ...base,
      error: e instanceof Error ? e.message : 'Error al resolver el mueble.',
    };
  }
}

/**
 * #454: the server requests a project's 3D needs — one per distinct line whose
 * recipe the server withholds. Empty for a workshop with its own recipes.
 */
export function furniturePreviewRequests(
  project: Project,
  catalogInput: Module3DCatalogInput,
  itemId?: string,
): FurniturePreviewItemRequest[] {
  const modules = new Map(catalogInput.modules.map((m) => [m.id, m]));
  const requests: FurniturePreviewItemRequest[] = [];
  for (const item of project.items) {
    const module = modules.get(item.moduleId);
    if (!module?.recipeWithheld || (itemId && item.id !== itemId)) continue;
    requests.push(itemPreviewRequest(item, module, resolveItemContext(item, module, project, catalogInput)));
  }
  return requests;
}

function itemPreviewRequest(
  item: ProjectItem,
  module: Module,
  context: ReturnType<typeof resolveItemContext>,
): FurniturePreviewItemRequest {
  const { baseClearanceMm } = context.baseContext;
  return {
    furnitureDefinitionId: module.id,
    ...(context.measurePresetId ? { measurePresetId: context.measurePresetId } : {}),
    ...(item.customDims
      ? {
          customDims: {
            widthMm: item.customDims.widthMm,
            heightMm: item.customDims.heightMm,
            depthMm: item.customDims.depthMm,
          },
        }
      : {}),
    optionChoices: { ...context.choices },
    ...(item.baseMode ? { baseMode: item.baseMode } : {}),
    ...(baseClearanceMm === undefined ? {} : { baseClearanceMm }),
  };
}

/** #454: the same row, drawn from the server's answer. */
function resolveItemFromServer(
  item: ProjectItem,
  module: Module,
  project: Project,
  catalogInput: Module3DCatalogInput,
  options: ResolveProject3DOptions,
): ItemBomResult {
  const context = resolveItemContext(item, module, project, catalogInput);
  const answer = options.furniturePreviews?.(itemPreviewRequest(item, module, context));
  const preview = answer?.preview;
  if (!preview) {
    return {
      parts: [], resolvedHardwarePlacements: [], resolvedAssemblies: [], assemblies: [],
      ...context.dims, ...context.base,
      error: answer?.error ?? FURNITURE_PREVIEW_LOADING,
    };
  }
  const { assemblyRejections, ...drawable } = drawableFurniture(preview, catalogInput.hardware, options);
  return {
    ...drawable,
    ...(assemblyRejections.length > 0 ? { assemblyRejections } : {}),
    ...(preview.hingeNotices.length > 0
      ? { hingeNotices: preview.hingeNotices.map((notice) => `${module.code} — ${module.name}: ${notice}`) }
      : {}),
    ...context.base,
    width: preview.widthMm,
    height: preview.heightMm,
    depth: preview.depthMm,
    baseClearanceMm: preview.baseClearanceMm,
    error: preview.boards.length === 0 ? 'Este mueble no tiene piezas para mostrar.' : null,
  };
}

/**
 * F147 / #312 (P3D-6) — memoización de resolución BOM por ítem.
 *
 * Sin esto, cada commit de layout (incluido cada move de drag/nudge) recrea el
 * proyecto y `resolveProject3DPreview` re-corre `resolveBom` para TODOS los
 * ítems: N×resolveBom por actualización de plano. El cache clavea por identidad
 * de inmutables (item → projectLevelChoices → catalogInput), preservando la
 * pureza referencial: mismas entradas ⇒ mismo resultado; los cambios de layout
 * no tocan los ítems ⇒ cache hit. WeakMap ⇒ los ítems borrados se colectan.
 *
 * `project3dPreviewStats` es telemetría (smoke de performance) y gate de tests:
 * una regresión que reintroduzca resolución por layout-change falla el test.
 */
export const project3dPreviewStats = {
  resolutions: 0,
  cacheHits: 0,
  /** Telemetría de diagnóstico: qué nivel del cache falló (identidad cambiada). */
  missReasons: { item: 0, projectLevelChoices: 0, catalog: 0 } as Record<
    'item' | 'projectLevelChoices' | 'catalog',
    number
  >,
};

export function resetProject3dPreviewStatsForTests(): void {
  project3dPreviewStats.resolutions = 0;
  project3dPreviewStats.cacheHits = 0;
  project3dPreviewStats.missReasons = {
    item: 0,
    projectLevelChoices: 0,
    catalog: 0,
  };
}

/** Sentinel de cache para proyectos sin projectLevelChoices (WeakMap no acepta undefined). */
const NO_PROJECT_LEVEL_CHOICES: Record<string, never> = {};

type ItemBomResult = ReturnType<typeof resolveItemBom>;

/**
 * Identidad estable por CONTENIDO para objetos de catálogo: los selectores de
 * arriba reconstruyen arrays/objetos en cada render aunque el contenido no
 * cambie (firma observada en #312: 2.175 misses "catalog" en un drag). El id
 * numérico por elemento hace la firma inmune a la clonación de contenedores
 * y sensible a cambios reales de contenido (edición de catálogo ⇒ re-resolve).
 */
const objectIdCache = new WeakMap<object, number>();
let nextObjectId = 1;
function objectContentId(o: readonly object[] | object): number {
  let id = objectIdCache.get(o as object);
  if (id === undefined) {
    id = nextObjectId++;
    objectIdCache.set(o as object, id);
  }
  return id;
}

const EMPTY_ARRAY: readonly unknown[] = [];

function catalogSignature(c: Module3DCatalogInput): string {
  const arr = (x: readonly object[] | undefined): readonly object[] =>
    (x as readonly object[] | undefined) ?? (EMPTY_ARRAY as readonly object[]);
  return [
    c.modules.map(objectContentId).join('.'),
    arr(c.structures).map(objectContentId).join('.'),
    arr(c.components).map(objectContentId).join('.'),
    arr(c.materials).map(objectContentId).join('.'),
    arr(c.edges).map(objectContentId).join('.'),
    arr(c.hardware).map(objectContentId).join('.'),
    arr(c.optionGroups).map(objectContentId).join('.'),
    arr(c.agregados).map(objectContentId).join('.'),
  ].join('|');
}

/** Nivel catálogo acotado (LRU): firmas de catálogo vivas simultáneamente. */
const MAX_CATALOG_CACHE_ENTRIES = 8;
const itemBomCache = new WeakMap<
  ProjectItem,
  WeakMap<object, Map<string, ItemBomResult>>
>();

function resolveItemBomCached(
  item: ProjectItem,
  module: Module,
  project: Project,
  catalogInput: Module3DCatalogInput,
  options: {
    readonly availableAssets?: ReadonlySet<string>;
    readonly visualAssetLookup?: VisualAssetLookup;
  } = {},
): ItemBomResult {
  const plcKey: object =
    project.projectLevelChoices ?? NO_PROJECT_LEVEL_CHOICES;
  let byPlc = itemBomCache.get(item);
  if (!byPlc) {
    project3dPreviewStats.missReasons.item += 1;
    byPlc = new WeakMap();
    itemBomCache.set(item, byPlc);
  }
  let byCatalog = byPlc.get(plcKey);
  if (!byCatalog) {
    project3dPreviewStats.missReasons.projectLevelChoices += 1;
    byCatalog = new Map();
    byPlc.set(plcKey, byCatalog);
  }
  const sig = catalogSignature(catalogInput);
  const hit = byCatalog.get(sig);
  if (hit) {
    project3dPreviewStats.cacheHits += 1;
    return hit;
  }
  project3dPreviewStats.missReasons.catalog += 1;
  const resolved = resolveItemBom(item, module, project, catalogInput, options);
  project3dPreviewStats.resolutions += 1;
  if (byCatalog.size >= MAX_CATALOG_CACHE_ENTRIES) {
    const oldest = byCatalog.keys().next().value;
    if (oldest !== undefined) byCatalog.delete(oldest);
  }
  byCatalog.set(sig, resolved);
  return resolved;
}

/**
 * Resolves all Agregado hardware assemblies attached to a module/structure into
 * projected 3D assemblies (Refs #670-C).
 *
 * Invariants:
 * - Rigid hardware members are projected without parametric scaling (scale = [1,1,1], det = +1).
 * - Fabricated components recalculate from authoritative dimensions and bound materials.
 * - Historical snapshots are projected via projectPublishedAssemblySnapshotFor3D (fails closed on missing asset).
 * - Live previews resolve deterministically via resolveAgregadoAssembly -> projectResolvedAssemblyFor3D.
 */
export function resolveModuleAssemblies(
  module: Module,
  moduleDims: { width: number; height: number; depth: number },
  catalogInput: Module3DCatalogInput,
  options: {
    readonly optionChoices?: OptionChoices;
    readonly availableAssets?: ReadonlySet<string>;
    readonly visualAssetLookup?: VisualAssetLookup;
  } = {},
): readonly ProjectedAssembly[] {
  const resolved = resolveModuleAgregadoAssemblies(module, moduleDims, catalogInput, {
    optionChoices: options.optionChoices,
    visualAssetLookup: options.visualAssetLookup,
  });
  return projectModuleAssembliesFor3D(resolved, {
    availableAssets: options.availableAssets,
  });
}

/**
 * Resolve parametric hardware placements (jaladeras) for one module into
 * board-LOCAL mm (Fase 2, WU3). Pure — no Three.js.
 *
 * For each component instance that carries `overrides.hardwarePlacements`, each
 * placement is resolved against the board part the instance produced. The link
 * between a component instance and its board part is the engine part-id
 * convention `${idPrefix}${componentId}-copy-${i}` (engine/bom.ts
 * `expandComponentInstances`). Structure components use `idPrefix='st-'`,
 * module components `idPrefix='mod-'` (Go #736 namespaces, #995 K3-parity);
 * each agregado unit uses `idPrefix='agr-${agrId}-${instanceTag}u${i}-'`
 * (AH-03, collision-safe). The resolver mirrors that per-source prefix so the
 * resolved `componentInstanceId` equals the part id and the renderer attaches the handle
 * to the matching board mesh by id.
 *
 * The instance set iterated is the FULL set that produced board parts: the
 * module's structure components, the module's own components, AND the resolved
 * components of every agregado attached to the structure/module
 * (`resolveAgregadoInstance` multiplies quantity and applies mirror). The
 * PO's workflow is agregado-centric (doors/drawers modeled as agregados), so
 * omitting agregado instances silently dropped their placements — the gap this
 * closes.
 *
 * Returns `[]` (VH-04 no-regression) when:
 *  - no component instance (structure/module/agregado) carries `hardwarePlacements`,
 *  - the referenced hardware is missing from the catalog (swapped/removed), or
 *  - the hardware has no valid `previewShape` (resolver returns null — VH-09).
 *
 * Placements never feed the Optimizer/cut path (VH-08): this array is consumed
 * only by the 3D preview.
 *
 * AH-03 part-id partitioning (collision-safe). Two agregados that reference
 * components sharing a componentId expand to DISTINCT part ids because
 * engine/bom.ts namespaces each agregado unit (`agr-<id>-…u<N>-`, with the
 * `instance-<iid>-` tag when the same agregado is instantiated more than
 * once, #388). The resolver iterates each source
 * set (structure / module / per-agregado-unit) with its own prefix and
 * looks the part up against the now-unique `partById` Map, so a placement
 * always links to its OWN board — never the wrong/collapsed one.
 */
/**
 * #1592: the fixed plate of a door hinge kit (kit child with body
 * membership) mounts ON the hinge-side panel's inner face — world x =
 * W − tSide when the placement sits on the world-max half, tSide on the
 * world-min half. Pure, fixture-tested (kitPlateFaceParity.contract.json)
 * with Go parity (resolveHardwareOrKitToWorld emits the same absolute X).
 */
export function kitPlateWorldTargetX(
  xMm: number,
  boardWidthMm: number,
  furnitureWidthMm: number,
  sideThicknessMm: number,
): number {
  return xMm <= boardWidthMm / 2
    ? furnitureWidthMm - sideThicknessMm
    : sideThicknessMm;
}

/** Panel-local x for a world target on a rotateY-180 (X-flipping) board. */
export function kitPlatePanelLocalX(
  boardXMm: number,
  boardWidthMm: number,
  worldTargetX: number,
): number {
  return boardXMm + boardWidthMm - worldTargetX;
}

/**
 * #1719: panel-local x of a fixed door-kit piece whose workshop DECLARED its
 * anchor (`pos:` label, #1702/#1715). Mirror of the declared branches of
 * resolveHardwareOrKitToWorld (layout.go): min/max pin the inner face of that
 * side, center keeps the mount point, hinge derives the hinge-side panel from
 * the placement half (the #1592 threshold). A positive offset always moves
 * INTO the cabinet, away from the reference panel — verbatim Go.
 */
export function kitPlateDeclaredPanelLocalX(
  declared: { readonly xRef: 'min' | 'max' | 'center' | 'hinge'; readonly xOffsetMm: number },
  xMm: number,
  boardXMm: number,
  boardWidthMm: number,
  furnitureWidthMm: number,
  sideThicknessMm: number,
): number {
  let target: number;
  switch (declared.xRef) {
    case 'hinge':
      target = kitPlateWorldTargetX(xMm, boardWidthMm, furnitureWidthMm, sideThicknessMm);
      break;
    case 'min':
      target = sideThicknessMm;
      break;
    case 'max':
      target = furnitureWidthMm - sideThicknessMm;
      break;
    case 'center':
      target = boardXMm + boardWidthMm - xMm;
      break;
  }
  return kitPlatePanelLocalX(
    boardXMm,
    boardWidthMm,
    target + kitPieceFurnitureDeltaX(declared, xMm <= boardWidthMm / 2),
  );
}

/**
 * #1702: the declared X offset in the furniture frame (Go furnitureDeltaX):
 * positive moves away from the reference panel, into the cabinet.
 */
export function kitPieceFurnitureDeltaX(
  declared: { readonly xRef: 'min' | 'max' | 'center' | 'hinge'; readonly xOffsetMm: number },
  hingeAtMax: boolean,
): number {
  const fromMax = declared.xRef === 'max' || (declared.xRef === 'hinge' && hingeAtMax);
  return fromMax ? -declared.xOffsetMm : declared.xOffsetMm;
}

/**
 * #1719: the declared depth (y) / height (z) deltas of a door-kit piece — and
 * the X one of a piece that moves with the door (#1702) — ride in the WORKSHOP
 * frame (Go applyKitPieceDeltas adds them to the resolved world translation).
 * The preview mounts hardware in the board group's local frame, so the delta goes workshop → render (swap Y/Z) →
 * board-local through the inverse (transpose) of the board's Euler XYZ.
 */
export function kitPieceWorkshopDeltaToBoardLocal(
  depthDeltaMm: number,
  heightDeltaMm: number,
  rotation: { readonly rotateX?: number; readonly rotateY?: number; readonly rotateZ?: number },
  widthDeltaMm = 0,
): readonly [number, number, number] {
  const m = eulerXyzMatrix(rotation.rotateX ?? 0, rotation.rotateY ?? 0, rotation.rotateZ ?? 0);
  const r = [widthDeltaMm, heightDeltaMm, depthDeltaMm];
  const clean = (v: number) => (Math.abs(v) < 1e-9 ? 0 : v);
  return [
    clean(m[0]! * r[0]! + m[3]! * r[1]! + m[6]! * r[2]!),
    clean(m[1]! * r[0]! + m[4]! * r[1]! + m[7]! * r[2]!),
    clean(m[2]! * r[0]! + m[5]! * r[1]! + m[8]! * r[2]!),
  ];
}

export function resolveModuleHardwarePlacements(
  /** Pick: synthetic drafts (agregado/structure editor previews) pass only these fields. */
  module: Pick<Module, 'structureId' | 'components' | 'agregados'> & {
    /** #1592: the cabinet width — required for the kit-plate inner-face target. */
    readonly widthMm?: number;
  },
  boardParts: readonly ResolvedBoardPart[],
  hardwareCatalog: readonly Hardware[],
  /**
   * Optional sources needed to resolve agregado and structure component
   * instances. When omitted (e.g. the single-module editor modal), only
   * `module.components` is iterated — preserving the pre-agregado behavior.
   */
  options: {
    readonly structures?: readonly Structure[];
    readonly agregados?: readonly Agregado[];
    readonly optionChoices?: OptionChoices;
    /** #1579 PR2: la política del catálogo para el conteo del patrón. */
    readonly constructionPolicy?: import('@granete/domain').Catalog['constructionPolicy'];
    /**
     * #1714: recibe el aviso (copy en español) de cada bisagra del patrón que
     * sigue sobre un entrepaño o cajón interno tras correr las intermedias.
     */
    readonly onHingeAvoidConflict?: (notice: string) => void;
  } = {},
): ResolvedHardwarePlacement[] {
  // AH-03: part ids are collision-free. Structure + module components expand
  // with the Go #736 scope prefixes (`st-` / `mod-`, #995 K3-parity); each
  // agregado unit expands with `agr-<id>-<tag>u<N>-`. The resolver mirrors
  // that per-source prefix so each placement links to its own board (two
  // agregados sharing a componentId no longer collapse).
  const partById = new Map(boardParts.map((p) => [p.id, p]));
  const out: ResolvedHardwarePlacement[] = [];

  const structure = options.structures?.find(
    (s) => s.id === module.structureId,
  );
  const agregadosCatalog = options.agregados ?? [];
  const allAgregadoInstances = [
    ...(structure?.agregados ?? []),
    ...(module.agregados ?? []),
  ];

  // Build the source groups tagged with the idPrefix engine/bom.ts used for
  // each expansion scope. The engine runs ONE expandComponentInstances call
  // per scope — the structure list, the module list, and each agregado unit
  // — and #434 made copy ids unique per component ACROSS each list (global
  // per-scope counters), so two entries pointing at the same component no
  // longer re-emit `-copy-0`. #995 K3-parity: structure + module carry the
  // Go #736 scope prefixes (`st-` / `mod-`) — the resolved ids must equal the
  // BOM ids or every manual placement silently misses its board. Each
  // agregado instance is expanded per unit with
  // `agr-${agregadoId}-${instanceTag}u${unitIndex}-`, instanceTag mirroring
  // the engine's repeated-instance disambiguation (#388).
  // Base-mode filtering need NOT be replicated here: parts bom.ts filtered
  // out are absent from `partById`, so the lookup below skips them naturally
  // (and, like the engine — which filters the entry BEFORE expanding —, a
  // skipped entry consumes no copy number).
  type Source = { inst: ModuleComponentInstance; prefix: string };
  const sourceGroups: Source[][] = [
    (structure?.components ?? []).map((inst) => ({ inst, prefix: 'st-' })),
    (module.components ?? []).map((inst) => ({ inst, prefix: 'mod-' })),
  ];
  const agregadoInstanceCount = new Map<string, number>();
  for (const agrInst of allAgregadoInstances) {
    agregadoInstanceCount.set(
      agrInst.agregadoId,
      (agregadoInstanceCount.get(agrInst.agregadoId) ?? 0) + 1,
    );
  }
  allAgregadoInstances.forEach((agrInst) => {
    // The engine THROWS on a repeated instance without a stable id; a module
    // like that never produces a BOM, so there is nothing to preview — fail
    // the same way instead of reconstructing ids the engine never emitted.
    let instanceTag = '';
    if ((agregadoInstanceCount.get(agrInst.agregadoId) ?? 0) > 1) {
      const instanceId = (agrInst.id ?? '').trim();
      if (!instanceId) {
        throw new Error(
          `repeated agregado ${agrInst.agregadoId} requires a stable instance id`,
        );
      }
      instanceTag = `instance-${instanceId}-`;
    }
    const qty = Math.max(1, Math.floor(agrInst.quantity) || 1);
    for (let unitIndex = 0; unitIndex < qty; unitIndex++) {
      const prefix = `agr-${agrInst.agregadoId}-${instanceTag}u${unitIndex}-`;
      const unitInst = { ...agrInst, quantity: 1 };
      // #1579 PR2: el patrón de bisagras se expande con las medidas REALES
      // del tablero-puerta de esta unidad (la parte ya resuelta la trae) y
      // la política del catálogo — mismo conteo que la cotización.
      let countRuleContext: import('@granete/domain').HingeCountRuleContext | undefined;
      const agrDef = agregadosCatalog.find((a) => a.id === agrInst.agregadoId);
      if (agrDef && hasHingeCountRuleDoor(agrDef)) {
        const onConflict = options.onHingeAvoidConflict;
        const recipe = agrDef.components ?? [];
        countRuleContext = {
          // #1969: cada puerta de la receta con SU tablero (el id numera las
          // copias por componente a lo largo de la lista, como el motor).
          forDoor: (componentIndex) => {
            const componentId = recipe[componentIndex]?.componentId;
            const copy = recipe
              .slice(0, componentIndex)
              .filter((c) => c.componentId === componentId)
              .reduce((sum, c) => sum + Math.max(1, Math.floor(c.quantity) || 1), 0);
            const doorPart = partById.get(`${prefix}${componentId}-copy-${copy}`);
            if (!doorPart) return undefined;
            return {
              doorDims: { heightMm: doorPart.lengthMm, widthMm: doorPart.widthMm },
              // #1714: las intermedias esquivan lo que hay detrás de ESTA puerta
              // (mismas zonas que el layout Go y la perforación).
              avoid: {
                obstacles: hingeAvoidObstaclesForDoor(doorPart, boardParts, agregadosCatalog),
                clearanceMm: doorHingeAvoidClearanceMm(options.constructionPolicy),
                ...(onConflict
                  ? {
                      onConflict: (y: number) =>
                        onConflict(hingeNoticeMessage(hingeYFromDoorBottom(doorPart, y), doorPart.description)),
                    }
                  : {}),
              },
            };
          },
          effectiveChoices: options.optionChoices,
          catalogHardware: hardwareCatalog,
          policySource: options.constructionPolicy,
        };
      }
      sourceGroups.push(
        resolveAgregadoInstance(
          unitInst,
          agregadosCatalog,
          unitIndex,
          options.constructionPolicy?.doorHingeDemand,
          undefined,
          countRuleContext,
        ).components.map((inst) => ({ inst, prefix })),
      );
    }
  });

  for (const group of sourceGroups) {
    // Mirrors engine/bom.ts expandComponentInstances (#434): one counter map
    // per expansion scope; the copy index is global per component within the
    // scope's list, not per entry. Every EXPANDED entry consumes one number
    // per copy — placements or not (the engine numbers components, and the
    // placement override is a preview-only concern riding the instance).
    const copyCounters = new Map<string, number>();
    for (const { inst, prefix } of group) {
      const placements = inst.overrides?.hardwarePlacements;
      const qty = Math.max(1, Math.floor(inst.quantity) || 1);
      for (let i = 0; i < qty; i++) {
        const copyIndex = copyCounters.get(inst.componentId) ?? 0;
        const componentInstanceId = `${prefix}${inst.componentId}-copy-${copyIndex}`;
        const part = partById.get(componentInstanceId);
        if (!part) continue; // filtered by base mode / not a board — skip.

        copyCounters.set(inst.componentId, copyIndex + 1);
        if (!placements || placements.length === 0) continue;

        // #1452: a placement aimed at one copy draws only on that copy.
        for (const placement of placementsForCopy(placements, i, qty, inst.componentId)) {
          // #1046: role-based placements render their chosen member once the
          // choice exists; unresolved (no choice yet) renders nothing — the
          // same explicit absence as swapped-to-cost-only hardware (VH-09).
          const resolvedPlacement = resolvePlacementHardwareId(
            placement,
            options.optionChoices,
          );
          if (
            resolvedPlacement.status === 'unresolved' ||
            resolvedPlacement.status === 'invalid'
          ) {
            continue;
          }
          const targetId =
            options.optionChoices?.[resolvedPlacement.hardwareId] ??
            resolvedPlacement.hardwareId;
          const hardware = hardwareCatalog.find((h) => h.id === targetId);
          // VH-09: swapped-to-cost-only or removed hardware renders nothing.
          if (!hardware) continue;
          const kitChildren = hardwareCatalog
            .filter((h) => h.active && h.kitHardwareId === hardware.id)
            .sort((a, b) => a.code.localeCompare(b.code) || a.id.localeCompare(b.id));
          const targetsToResolve = kitChildren.length > 0 ? kitChildren : [hardware];
          const sidePart = boardParts.find(
            (bp) =>
              bp.componentPlacement === 'lateral_izquierdo' ||
              bp.componentPlacement === 'lateral_derecho',
          );
          const sideThicknessMm =
            sidePart && sidePart.thicknessMm > 0
              ? sidePart.thicknessMm
              : part.thicknessMm;
          const effectiveBoardPlacement =
            inst.placementOverride ?? part.componentPlacement;
          const isDoorPart =
            effectiveBoardPlacement === 'puerta' ||
            part.optionRole?.toUpperCase() === 'FRENTE' ||
            part.optionRole?.toUpperCase() === 'FRENTES';
          for (const targetHw of targetsToResolve) {
            let effectivePlacement = placement;
            // #1719/#1702: workshop-frame deltas of a declared kit piece (Go
            // applyKitPieceDeltas), applied after the resolve in board-local
            // frame.
            let declaredLocalDelta: readonly [number, number, number] | null = null;
            if (kitChildren.length > 0 && isDoorPart) {
              const explicitActor = targetHw.designParts?.[0]?.actorMembership?.trim();
              const lowerText = `${targetHw.code} ${targetHw.name}`.toLowerCase();
              const isBodyActor =
                explicitActor === 'body' ||
                (!explicitActor &&
                  (lowerText.includes('fija al mueble') ||
                    lowerText.includes('fijo al mueble') ||
                    lowerText.includes('copa') ||
                    lowerText.includes('placa') ||
                    lowerText.includes('base')));
              const w = Math.max(part.widthMm, 0);
              const l = Math.max(part.lengthMm, 0);
              const t = Math.max(part.thicknessMm, 0);
              const hwSize = targetHw.previewSizeMm ?? 96;
              const boardEnv = {
                W: Math.round(w),
                H: Math.round(l),
                D: Math.round(l),
                PW: Math.round(w),
                PH: Math.round(l),
                PD: Math.round(l),
                T: Math.round(t),
                HW: Math.round(hwSize),
              };
              let xMm = placement.relativePosition.xMm;
              if (placement.relativePosition.xFormula) {
                try {
                  xMm = evaluatePartFormula(
                    placement.relativePosition.xFormula,
                    boardEnv,
                    {
                      structureCode: targetHw.code,
                      partDescription: targetHw.name,
                      field: 'x',
                    },
                  );
                } catch {
                  // keep fallback xMm
                }
              }
              // A drawer front shares the FRENTE role but has no hinge side:
              // only the label applies there (Go parity).
              const hinged = effectiveBoardPlacement !== 'frente_cajon';
              const declaredPosition = kitPartDoorPlacement(
                hinged ? targetHw : { designParts: targetHw.designParts },
                xMm <= w / 2,
              );
              if (!isBodyActor && hinged && declaredPosition) {
                // #1702: a piece that moves with the door has no panel to sit
                // on — its mount point is the reference and 0/0/0 (what the
                // editor seeds) keeps it in place.
                declaredLocalDelta = kitPieceWorkshopDeltaToBoardLocal(
                  declaredPosition.yOffsetMm,
                  declaredPosition.zOffsetMm,
                  part,
                  kitPieceFurnitureDeltaX(declaredPosition, xMm <= w / 2),
                );
              }
              if (isBodyActor) {
                // #1592: with the cabinet width known, the plate lands on
                // the hinge-side panel's inner face (world target converted
                // to panel-local through the rotateY-180 flip). Isolated
                // editor drafts (no furniture width) keep the historic
                // in-context shift.
                const hasFurnitureWidth =
                  typeof module.widthMm === 'number' && module.widthMm > 0;
                // #1719 (Go parity #1702/#1715): a piece that DECLARES its
                // position (piece of the hinge side or `pos:` label) rules the X
                // reference; the #1592 half heuristic stays for pieces
                // without a declaration. 0/0/0 = no shift (no defaults).
                const declared = hasFurnitureWidth ? declaredPosition : null;
                const shiftedX = declared
                  ? kitPlateDeclaredPanelLocalX(
                      declared,
                      xMm,
                      part.x ?? 0,
                      w,
                      module.widthMm!,
                      sideThicknessMm,
                    )
                  : hasFurnitureWidth
                    ? kitPlatePanelLocalX(
                        part.x ?? 0,
                        w,
                        kitPlateWorldTargetX(xMm, w, module.widthMm, sideThicknessMm),
                      )
                    : xMm <= w / 2
                      ? xMm + sideThicknessMm
                      : xMm - sideThicknessMm;
                // #1453 F2 (review P2): the shift assumes corner-based
                // offsets. A placement with explicit panel refs or a
                // hwAnchor carries authored intent — preserve every field
                // and skip the heuristic instead of silently rewriting it.
                const hasAuthoredAnchoring =
                  placement.relativePosition.xRef != null ||
                  placement.relativePosition.yRef != null ||
                  placement.hwAnchor != null;
                if (declared && !hasAuthoredAnchoring && (declared.yOffsetMm !== 0 || declared.zOffsetMm !== 0)) {
                  declaredLocalDelta = kitPieceWorkshopDeltaToBoardLocal(
                    declared.yOffsetMm,
                    declared.zOffsetMm,
                    part,
                  );
                }
                effectivePlacement = hasAuthoredAnchoring
                  ? placement
                  : {
                      ...placement,
                      relativePosition: {
                        xMm: shiftedX,
                        yMm: placement.relativePosition.yMm,
                        ...(placement.relativePosition.yFormula
                          ? { yFormula: placement.relativePosition.yFormula }
                          : {}),
                      },
                    };
              }
            }
            const resolved = resolveHardwarePlacement({
              componentInstanceId,
              placement: effectivePlacement,
              board: {
                widthMm: part.widthMm,
                thicknessMm: part.thicknessMm,
                lengthMm: part.lengthMm,
              },
              hardware: targetHw,
            });
            if (resolved && declaredLocalDelta) {
              const [dx, dy, dz] = declaredLocalDelta;
              const [px, py, pz] = resolved.localPosition;
              out.push({ ...resolved, localPosition: [px + dx, py + dy, pz + dz] });
            } else if (resolved) out.push(resolved);
          }
        }
      }
    }
  }

  return out;
}

export type ResolveProject3DOptions = {
  /** If set, only this line item (and its quantity copies). */
  readonly itemId?: string;
  /**
   * When kitchen plan is active: `tail` appends unplaced units as a linear run
   * (quote preview). `hide` only shows wall placements (spatial studio).
   */
  readonly unplacedPolicy?: 'tail' | 'hide';
  /**
   * Use kitchen framing when walls exist even if no placements yet
   * (empty room for spatial studio).
   */
  readonly kitchenWallsOnly?: boolean;
  readonly availableAssets?: ReadonlySet<string>;
  readonly visualAssetLookup?: VisualAssetLookup;
  /** #454: server answers for furnitures whose recipe is withheld. */
  readonly furniturePreviews?: FurniturePreviewLookup;
};

/**
 * #1493 slice 2: copy español para un rechazo de ensamble — el aviso del
 * visor 3D nombra la bahía, la causa y qué revisar. Data-driven: el código del
 * agregado viene del rechazo, nunca un mapeo duro de herrajes.
 */
export function describeAssemblyRejection(rej: ModuleAssemblyRejection): string {
  const bay = rej.bayHeightMm ? ` (bahía de ${rej.bayHeightMm} mm)` : '';
  const who = rej.agregadoCode || rej.agregadoId;
  switch (rej.reason) {
    case 'variant_not_found':
      return `${who}: ninguna altura de cajón cabe en la bahía${bay} — revisá las dimensiones del mueble o la receta del agregado.`;
    case 'ambiguous_kit':
      return `${who}: dos juegos comerciales declarados entre las variantes seleccionadas — corregí la receta del agregado.`;
    case 'definition_invalid':
      return `${who}: la receta del ensamble es inválida — corregila en Catálogos${rej.detail ? ` (${rej.detail})` : ''}.`;
    // #1502 kit accesorio elegible: el juego montado exige un inserto de un
    // grupo obligatorio que no tiene ninguna opción activa (con opciones, el
    // motor monta la primera) — se corrige en el catálogo, no en el mueble.
    case 'accessory_choice_required':
      return `${who}: este juego lleva un inserto obligatorio y su grupo no tiene opciones activas${bay} — añadí o activá una en Catálogos${rej.detail ? ` (${rej.detail})` : ''}.`;
    // #1564: la elección apunta a un agregado que ya no está en el catálogo;
    // se corrige eligiendo otro en el mueble, no se cae al default en silencio.
    case 'agregado_not_found':
      return `${who}: el agregado elegido ya no existe en el catálogo — elegí otro para este mueble.`;
    default:
      return `${who}: el ensamble no se pudo resolver${bay} — revisá la receta${rej.detail ? ` (${rej.detail})` : ''}.`;
  }
}

/**
 * #1493 slice 2: etiquetas de cajón por altura resuelta a partir de
 * selectedVariants — el nombre viene del herraje de la variante en el
 * catálogo (data-driven, nunca un mapeo duro de marcas). `[]` cuando el
 * módulo no tiene ensambles con variantes.
 */
export function drawerHeightLabels(
  resolvedAssemblies: readonly ResolvedModuleAssembly[] | undefined,
  hardwareById: ReadonlyMap<string, { readonly name: string; readonly code: string }>,
): string[] {
  const labels: string[] = [];
  for (const assembly of resolvedAssemblies ?? []) {
    const variants = assembly.resolvedAssembly?.selectedVariants ?? [];
    for (const sv of variants) {
      const hw = hardwareById.get(sv.hardwareId);
      labels.push(hw ? `${hw.name} (${hw.code})` : sv.hardwareId);
    }
  }
  return labels;
}

/**
 * Build a linear run of cabinets from a project quote.
 */
export function resolveProject3DPreview(
  project: Project,
  catalogInput: Module3DCatalogInput,
  options: ResolveProject3DOptions = {},
): Project3DPreviewResult {
  const unplacedPolicy = options.unplacedPolicy ?? 'tail';
  const items = options.itemId
    ? project.items.filter((it) => it.id === options.itemId)
    : project.items;

  type ResolvedRow = {
    item: ProjectItem;
    module: Module | undefined;
    parts: readonly ResolvedBoardPart[];
    resolvedHardwarePlacements: readonly ResolvedHardwarePlacement[];
    resolvedAssemblies?: readonly ResolvedModuleAssembly[];
    assemblies?: readonly ProjectedAssembly[];
    assemblyRejections?: readonly ModuleAssemblyRejection[];
    hingeNotices?: readonly string[];
    width: number;
    height: number;
    depth: number;
    error: string | null;
    label: string;
    baseMode: ModuleBaseMode;
    baseClearanceMm: number;
    plinthMaterialId?: string;
    plinthHardwareColor?: string;
    plinthMaterialThicknessMm?: number;
  };

  const rows: ResolvedRow[] = items.map((item) => {
    const module = catalogInput.modules.find((m) => m.id === item.moduleId);
    if (!module) {
      return {
        item,
        module: undefined,
        parts: [],
        resolvedHardwarePlacements: [],
        assemblies: [],
        width: 600,
        height: 720,
        depth: 560,
        error: `Mueble no encontrado (${item.moduleId}).`,
        label: item.moduleId,
        baseMode: 'none' as const,
        baseClearanceMm: 0,
      };
    }
    const resolved = module.recipeWithheld
      ? resolveItemFromServer(item, module, project, catalogInput, options)
      : resolveItemBomCached(item, module, project, catalogInput, {
          availableAssets: options.availableAssets,
          visualAssetLookup: options.visualAssetLookup,
        });
    return {
      item,
      module,
      parts: resolved.parts,
      resolvedHardwarePlacements: resolved.resolvedHardwarePlacements,
      resolvedAssemblies: resolved.resolvedAssemblies,
      assemblies: resolved.assemblies,
      assemblyRejections: resolved.assemblyRejections,
      hingeNotices: resolved.hingeNotices,
      width: resolved.width,
      height: resolved.height,
      depth: resolved.depth,
      error: resolved.error,
      label: `${module.code} — ${module.name}`,
      baseMode: resolved.baseMode,
      baseClearanceMm: resolved.baseClearanceMm,
      ...(resolved.plinthMaterialId
        ? { plinthMaterialId: resolved.plinthMaterialId }
        : {}),
      ...(resolved.plinthHardwareColor
        ? { plinthHardwareColor: resolved.plinthHardwareColor }
        : {}),
      ...(resolved.plinthMaterialThicknessMm
        ? { plinthMaterialThicknessMm: resolved.plinthMaterialThicknessMm }
        : {}),
    };
  });

  const byItemId = new Map(rows.map((r) => [r.item.id, r]));
  const kitchen = project.kitchenLayout;
  const hasFreeOnlyKitchen =
    Boolean(kitchen) &&
    kitchen!.walls.length === 0 &&
    kitchen!.placements.some((p) => p.mode === 'free');
  const useKitchen =
    !options.itemId &&
    kitchen &&
    ((kitchen.walls.length > 0 &&
      (kitchen.placements.length > 0 || Boolean(options.kitchenWallsOnly))) ||
      hasFreeOnlyKitchen);

  let modules: ProjectModule3DInstance[];
  let totalWidth: number;
  let totalHeight: number;
  let totalDepth: number;
  let layoutMode: 'linear' | 'kitchen' = 'linear';
  let placedCount = 0;
  let unplacedCount = 0;
  let walls: readonly ResolvedWallFrame[] = [];
  const layoutWarnings: string[] = [];

  if (useKitchen && kitchen) {
    layoutMode = 'kitchen';
    const fps = kitchen.placements.map((p) => {
      const row = byItemId.get(p.itemId);
      return {
        itemId: p.itemId,
        instanceIndex: p.instanceIndex,
        width: row?.width ?? DEFAULT_MODULE_FOOTPRINT_MM.width,
        height: row?.height ?? DEFAULT_MODULE_FOOTPRINT_MM.height,
        depth: row?.depth ?? DEFAULT_MODULE_FOOTPRINT_MM.depth,
      };
    });
    const layout = layoutKitchenPlacements(kitchen, fps);
    walls = layout.walls;
    layoutWarnings.push(...layout.warnings);
    const showCountertop = kitchen.showCountertop !== false;
    // F088 — per-placement side exposure (neighbors / wall ends / islands).
    const widthOf = (id: string): number | undefined => byItemId.get(id)?.width;
    const plinthSidesForInstance = (
      itemId: string,
      instanceKey: string,
    ): PlinthSides | undefined => {
      const hash = instanceKey.lastIndexOf('#');
      const idx = hash >= 0 ? Number(instanceKey.slice(hash + 1)) || 0 : 0;
      const placement = kitchen.placements.find(
        (p) => p.itemId === itemId && p.instanceIndex === idx,
      );
      return placement
        ? plinthSidesForPlacement(kitchen, placement, widthOf)
        : undefined;
    };
    const placedModules: ProjectModule3DInstance[] = layout.placements.map(
      (place) => {
        const row = byItemId.get(place.itemId);
        const plinthSides =
          row && row.baseMode !== 'none'
            ? plinthSidesForInstance(place.itemId, place.instanceKey)
            : undefined;
        return {
          instanceKey: place.instanceKey,
          itemId: place.itemId,
          moduleId: row?.module?.id ?? row?.item.moduleId ?? place.itemId,
          label: row?.label ?? place.itemId,
          parts: row?.parts ?? [],
          width: place.width,
          height: place.height,
          depth: place.depth,
          originX: place.originX,
          originY: place.originY,
          originZ: place.originZ,
          yawDeg: place.yawDeg,
          baseClearanceMm: place.baseClearanceMm,
          baseMode: row?.baseMode ?? 'none',
          ...(row?.plinthMaterialId
            ? { plinthMaterialId: row.plinthMaterialId }
            : {}),
          ...(row?.plinthHardwareColor
            ? { plinthHardwareColor: row.plinthHardwareColor }
            : {}),
          ...(row?.plinthMaterialThicknessMm
            ? { plinthMaterialThicknessMm: row.plinthMaterialThicknessMm }
            : {}),
          ...(plinthSides ? { plinthSides } : {}),
          elevation: place.elevation,
          showCountertop:
            showCountertop && place.elevation === 'floor',
          resolvedHardwarePlacements: row?.resolvedHardwarePlacements ?? [],
          resolvedAssemblies: row?.resolvedAssemblies,
          assemblies: row?.assemblies,
          assemblyRejections: row?.assemblyRejections,
          error: row?.error ?? null,
        };
      },
    );
    placedCount = placedModules.length;

    // Count unplaced instances (always); optionally append as linear tail.
    const placedKeys = new Set(placedModules.map((m) => m.instanceKey));
    const unplacedFootprints: {
      id: string;
      width: number;
      height: number;
      depth: number;
      quantity: number;
      instanceIndex: number;
    }[] = [];
    for (const row of rows) {
      const qty = Math.max(1, Math.floor(row.item.quantity) || 1);
      for (let i = 0; i < qty; i++) {
        const key = `${row.item.id}#${i}`;
        if (placedKeys.has(key)) continue;
        unplacedFootprints.push({
          id: row.item.id,
          width: row.width,
          height: row.height,
          depth: row.depth,
          quantity: 1,
          instanceIndex: i,
        });
      }
    }
    unplacedCount = unplacedFootprints.length;
    if (unplacedCount > 0 && unplacedPolicy === 'tail') {
      layoutWarnings.push(
        `${unplacedCount} unidad${unplacedCount === 1 ? '' : 'es'} sin colocar en el plano (se muestran al final de la vista).`,
      );
    } else if (unplacedCount > 0 && unplacedPolicy === 'hide') {
      layoutWarnings.push(
        `${unplacedCount} unidad${unplacedCount === 1 ? '' : 'es'} sin colocar — elegilas en la lista.`,
      );
    }

    let tailModules: ProjectModule3DInstance[] = [];
    if (unplacedPolicy === 'tail' && unplacedFootprints.length > 0) {
      const tailLayout = layoutProjectRun(
        unplacedFootprints.map((f) => ({
          id: `${f.id}#${f.instanceIndex}`,
          width: f.width,
          height: f.height,
          depth: f.depth,
          quantity: 1,
        })),
      );
      const tailStartX = layout.totalWidth + PROJECT_RUN_GAP_MM;
      tailModules = tailLayout.placements.map((place: PlacedModuleFootprint) => {
        // place.id is itemId#instanceIndex from synthetic footprints
        const hash = place.id.lastIndexOf('#');
        const itemId = hash >= 0 ? place.id.slice(0, hash) : place.id;
        const instanceIndex =
          hash >= 0 ? Number(place.id.slice(hash + 1)) || 0 : 0;
        const row = byItemId.get(itemId)!;
        return {
          instanceKey: `${itemId}#${instanceIndex}`,
          itemId,
          moduleId: row.module?.id ?? row.item.moduleId,
          label: row.label,
          parts: row.parts,
          width: place.width,
          height: place.height,
          depth: place.depth,
          originX: place.originX + tailStartX,
          originY: place.originY,
          originZ: place.originZ,
          yawDeg: 0,
          baseClearanceMm: row.baseClearanceMm,
          baseMode: row.baseMode,
          ...(row.plinthMaterialId
            ? { plinthMaterialId: row.plinthMaterialId }
            : {}),
          ...(row.plinthHardwareColor
            ? { plinthHardwareColor: row.plinthHardwareColor }
            : {}),
          ...(row.plinthMaterialThicknessMm
            ? { plinthMaterialThicknessMm: row.plinthMaterialThicknessMm }
            : {}),
          elevation: 'floor' as const,
          showCountertop: false,
          resolvedHardwarePlacements: row.resolvedHardwarePlacements,
          resolvedAssemblies: row.resolvedAssemblies,
          assemblies: row.assemblies,
          assemblyRejections: row.assemblyRejections,
          error: row.error,
        };
      });
      totalWidth =
        tailStartX +
        (tailLayout.placements.length > 0 ? tailLayout.totalWidth : 0);
      totalHeight = Math.max(layout.totalHeight, tailLayout.totalHeight);
      totalDepth = Math.max(layout.totalDepth, tailLayout.totalDepth);
    } else {
      totalWidth = layout.totalWidth;
      totalHeight = Math.max(layout.totalHeight, 2400);
      totalDepth = layout.totalDepth;
    }

    modules = [...placedModules, ...tailModules];
  } else {
    const footprints = rows.map((row) => ({
      id: row.item.id,
      width: row.width,
      height: row.height,
      depth: row.depth,
      quantity: row.item.quantity,
    }));
    const layout = layoutProjectRun(footprints);
    modules = layout.placements.map((place: PlacedModuleFootprint) => {
      const row = byItemId.get(place.id)!;
      return {
        instanceKey: place.instanceKey,
        itemId: place.id,
        moduleId: row.module?.id ?? row.item.moduleId,
        label: row.label,
        parts: row.parts,
        width: place.width,
        height: place.height,
        depth: place.depth,
        originX: place.originX,
        originY: place.originY,
        originZ: place.originZ,
        yawDeg: 0,
        baseClearanceMm: row.baseClearanceMm,
        baseMode: row.baseMode,
        ...(row.plinthMaterialId
          ? { plinthMaterialId: row.plinthMaterialId }
          : {}),
        ...(row.plinthHardwareColor
          ? { plinthHardwareColor: row.plinthHardwareColor }
          : {}),
        ...(row.plinthMaterialThicknessMm
          ? { plinthMaterialThicknessMm: row.plinthMaterialThicknessMm }
          : {}),
        elevation: 'floor' as const,
        showCountertop: false,
        resolvedHardwarePlacements: row.resolvedHardwarePlacements,
        resolvedAssemblies: row.resolvedAssemblies,
        assemblies: row.assemblies,
        assemblyRejections: row.assemblyRejections,
        error: row.error,
      };
    });
    totalWidth = layout.totalWidth;
    totalHeight = layout.totalHeight;
    totalDepth = layout.totalDepth;
    placedCount = 0;
    unplacedCount = modules.length;
    walls = [];
  }

  const errors = [
    ...new Set(
      [
        ...rows.map((r) => r.error).filter((e): e is string => Boolean(e)),
        ...layoutWarnings,
      ],
    ),
  ];

  const hasAnyParts = modules.some((m) => m.parts.length > 0);
  const empty =
    layoutMode === 'kitchen'
      ? modules.length === 0 && walls.length === 0
      : !hasAnyParts;

  return {
    modules,
    totalWidth,
    totalHeight,
    totalDepth,
    layoutMode,
    placedCount,
    unplacedCount,
    walls,
    assemblyRejections: rows.flatMap((row) => row.assemblyRejections ?? []),
    hingeNotices: [...new Set(rows.flatMap((row) => row.hingeNotices ?? []))],
    empty,
    errors,
  };
}
