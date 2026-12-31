/**
 * BOM resolution: module template + option choices → concrete material/hardware IDs.
 *
 * Includes the composed-module path (Structure + Component instances), the
 * parametric component geometry expansion, and the legacy `resolveStructure`
 * gate (pure dim check; component parts are produced by `resolveComposedModule`).
 */

import { ResolutionError, ValidationError } from '../errors';
import {
  resolveLineMeasurePreset,
  resolveModuleMeasurePreset,
} from '../measurePresets';
import { applyPanelThicknessDim } from '../itemDims';
import {
  calculateAgregadoSubspaceUnits,
  hasHingeCountRuleDoor,
  resolveAgregadoSubspaceBox,
  resolveAgregadoInstance,
  resolveEffectiveAgregadoId,
  type HingeCountRuleContext,
  type SubspaceUnit,
} from '../agregados';
import {
  AssemblyVariantNotFoundError,
  effectiveKitHardwareId,
  evaluateDimensionRule,
  selectAgregadoVariants,
  type AgregadoAssemblyInput,
  type AssemblyResolutionParams,
  type SelectedAssemblyVariant,
} from '../agregadoAssembly';
import { declaresVariantKit, drawerCommercialKit } from '../drawerKit';
import { hingeDemandRole } from '../hingeDemand';
import { envelopeThicknessMm, getComponentThickness, LEGACY_ENVELOPE_THICKNESS_MM } from './envelopeThickness';
import { agregadoBayKey, effectiveAccessoryChoice, isNoAccessoryChoice } from '../hardwareKit';
import {
  applyBaseTreatment,
  baseTreatmentLacksDims,
  filterComponentInstancesForBaseMode,
  resolveBaseClearanceWithContext,
  resolveBaseModeWithContext,
  resolveBoardOptionChoiceId,
  type BaseResolutionContext,
  ZOCLO_BOARD_FALLBACK_ROLE,
  ZOCLO_BOARD_ROLE,
} from '../plinth';
import { defaultPoseForPlacement } from '../spatialPlacement';
import { materialBindingRole } from '../materialRole';
import { resolveStructureForPin } from '../structures/versioning';
import { placementCopyCount, resolvePlacementHardwareId } from '../hardwarePlacement';
import type {
  Agregado,
  ModuleAgregadoInstance,
  BoardPart,
  Catalog,
  Component,
  ComponentPlacement,
  Grain,
  HardwareLine,
  ItemCustomDims,
  MaterialBoard,
  Module,
  ModuleComponentInstance,
  OptionChoices,
  ResolvedBoardPart,
  ResolvedBom,
  ResolvedHardwareLine,
  Structure,
} from '../types';
import {
  EDGE_OPTION_ROLE,
  evaluatePartFormula,
  findEdgeBand,
  findHardware,
  findMaterial,
  findOptionGroup,
  hasAnyEdgeEnabled,
  roundMmLikeGo,
} from './shared';
import {
  validateBoardPart,
  validateHardwareLine,
  validateModule,
} from './validate';
import {
  collectHingeBandDemand,
  moduleHardwareWithoutHingeBand,
  withHingeBandDemand,
  hingePolicyForComponent,
} from './hingeBandDemand';

/**
 * Edge band resolution (PRD §13.5):
 * 1. Explicit project choice under option role EDGE
 * 2. Material.defaultEdgeBandId (FK link — never by display name)
 */
function resolveEdgeBandId(
  part: BoardPart,
  material: MaterialBoard,
  optionChoices: OptionChoices,
  catalog: Catalog,
  moduleCode: string,
): string | undefined {
  if (!hasAnyEdgeEnabled(part.edges)) {
    return undefined;
  }

  const explicitId = optionChoices[EDGE_OPTION_ROLE];
  if (explicitId) {
    const edge = findEdgeBand(catalog, explicitId);
    if (!edge) {
      throw new ResolutionError(
        `Edge band not found for choice: ${explicitId}`,
        {
          moduleCode,
          partId: part.id,
          partCode: part.code,
          edgeBandId: explicitId,
          field: 'edgeBandId',
        },
      );
    }
    if (!edge.active) {
      throw new ValidationError(
        `Inactive edge band cannot be used: ${edge.code}`,
        {
          moduleCode,
          partId: part.id,
          edgeBandId: edge.id,
          field: 'active',
        },
      );
    }
    return edge.id;
  }

  const defaultId = material.defaultEdgeBandId;
  if (!defaultId) {
    throw new ResolutionError(
      `Missing edge band for part with edges enabled (no EDGE choice and material "${material.code}" has no defaultEdgeBandId)`,
      {
        moduleCode,
        partId: part.id,
        partCode: part.code,
        materialId: material.id,
        materialName: material.name,
        field: 'defaultEdgeBandId',
      },
    );
  }

  const linked = findEdgeBand(catalog, defaultId);
  if (!linked) {
    throw new ResolutionError(
      `Default edge band not found: ${defaultId} (material "${material.code}")`,
      {
        moduleCode,
        partId: part.id,
        partCode: part.code,
        materialId: material.id,
        edgeBandId: defaultId,
        field: 'defaultEdgeBandId',
      },
    );
  }
  if (!linked.active) {
    throw new ValidationError(
      `Inactive default edge band cannot be used: ${linked.code}`,
      {
        moduleCode,
        partId: part.id,
        materialId: material.id,
        edgeBandId: linked.id,
        field: 'active',
      },
    );
  }
  return linked.id;
}

function requireMaterialChoice(
  part: BoardPart,
  optionChoices: OptionChoices,
  catalog: Catalog,
  moduleCode: string,
): MaterialBoard {
  const group = findOptionGroup(catalog, part.optionRole);
  const choiceId = resolveBoardOptionChoiceId(part.optionRole, optionChoices);

  if (!choiceId) {
    const required = group?.required !== false;
    // ZOCLO without choice is not required if FRENTE can supply — already tried.
    const zocloHint =
      part.optionRole === ZOCLO_BOARD_ROLE
        ? ` (ni fallback ${ZOCLO_BOARD_FALLBACK_ROLE})`
        : '';
    if (required && part.optionRole !== ZOCLO_BOARD_ROLE) {
      throw new ResolutionError(
        `Missing required option choice for role "${part.optionRole}" on part ${part.code ?? part.id}`,
        {
          moduleCode,
          partId: part.id,
          partCode: part.code,
          optionGroupCode: part.optionRole,
          field: 'optionChoices',
        },
      );
    }
    throw new ResolutionError(
      `Missing material choice for role "${part.optionRole}" on part ${part.code ?? part.id}${zocloHint}`,
      {
        moduleCode,
        partId: part.id,
        optionGroupCode: part.optionRole,
        field: 'optionChoices',
      },
    );
  }

  const material = findMaterial(catalog, choiceId);
  if (!material) {
    throw new ResolutionError(
      `Material not found for choice: ${choiceId}`,
      {
        moduleCode,
        partId: part.id,
        materialId: choiceId,
        optionGroupCode: part.optionRole,
        field: 'materialId',
      },
    );
  }

  if (!material.active) {
    throw new ValidationError(
      `Inactive material cannot be used: ${material.code}`,
      {
        moduleCode,
        partId: part.id,
        materialId: material.id,
        field: 'active',
      },
    );
  }

  return material;
}

function requireHardwareId(
  line: HardwareLine,
  optionChoices: OptionChoices,
  catalog: Catalog,
  moduleCode: string,
): string {
  const rawHwId = line.hardwareId?.trim();
  const hardwareId = rawHwId || optionChoices[line.optionRole];
  if (!hardwareId) {
    const group = findOptionGroup(catalog, line.optionRole);
    if (group?.required !== false) {
      throw new ResolutionError(
        `Missing required hardware choice for role "${line.optionRole}" on line ${line.id}`,
        {
          moduleCode,
          hardwareLineId: line.id,
          optionGroupCode: line.optionRole,
          field: 'optionChoices',
        },
      );
    }
    throw new ResolutionError(
      `Missing hardware for line ${line.id} (no fixed hardwareId and no choice for "${line.optionRole}")`,
      {
        moduleCode,
        hardwareLineId: line.id,
        optionGroupCode: line.optionRole,
        field: 'hardwareId',
      },
    );
  }

  const hardware = findHardware(catalog, hardwareId);
  if (!hardware) {
    throw new ResolutionError(`Hardware not found: ${hardwareId}`, {
      moduleCode,
      hardwareLineId: line.id,
      hardwareId,
      field: 'hardwareId',
    });
  }

  if (!hardware.active) {
    throw new ValidationError(
      `Inactive hardware cannot be used: ${hardware.code}`,
      {
        moduleCode,
        hardwareLineId: line.id,
        hardwareId: hardware.id,
        field: 'active',
      },
    );
  }

  return hardware.id;
}

/**
 * Resolve board parts + hardware lines into material/hardware IDs.
 * Extracted for reuse by both legacy and composed module paths.
 *
 * `componentCopies` (#1394) carries the effective copies per placed component
 * (the caller builds it from module + structure instances); a hardware line
 * linked through `componentId` is per-copy: its quantity multiplies by the
 * linked component's copies and drops when zero.
 */
function resolveBoardPartsAndHardware(
  boardParts: readonly BoardPart[],
  hardwareLines: readonly HardwareLine[],
  optionChoices: OptionChoices,
  catalog: Catalog,
  moduleCode: string,
  componentCopies?: ReadonlyMap<string, number>,
): ResolvedBom {
  const resolvedBoardParts: ResolvedBoardPart[] = boardParts.map((part) => {
    const material = requireMaterialChoice(
      part,
      optionChoices,
      catalog,
      moduleCode,
    );
    const edgeBandId = resolveEdgeBandId(
      part,
      material,
      optionChoices,
      catalog,
      moduleCode,
    );

    return {
      id: part.id,
      code: part.code,
      description: part.description,
      quantity: part.quantity,
      lengthMm: part.lengthMm,
      widthMm: part.widthMm,
      // Grain (veta) is inherited from the resolved material, never set per piece.
      grain: (material.grainDefault ? 1 : 0) as Grain,
      edges: part.edges,
      optionRole: part.optionRole,
      materialId: material.id,
      edgeBandId,
      x: part.x,
      y: part.y,
      z: part.z,
      rotateX: part.rotateX,
      rotateY: part.rotateY,
      rotateZ: part.rotateZ,
      componentPlacement: part.componentPlacement,
      thicknessMm: material.thicknessMm,
    };
  });

  // #1394: component-linked lines are per-copy. Zero effective copies
  // (component not placed, or its binding resolved to 0) mean the physical
  // piece the hardware belongs to does not exist — the demand drops instead
  // of shipping orphan hardware. Unlinked lines keep the exact previous
  // behavior.
  const resolvedHardwareLines: ResolvedHardwareLine[] = [];
  for (const line of hardwareLines) {
    let quantity = line.quantity;
    const linkedComponentId = line.componentId?.trim();
    if (linkedComponentId) {
      const copies = componentCopies?.get(linkedComponentId) ?? 0;
      if (copies <= 0) continue;
      quantity = quantity * copies;
    }
    const hardwareId = requireHardwareId(
      line,
      optionChoices,
      catalog,
      moduleCode,
    );
    resolvedHardwareLines.push({
      id: line.id,
      quantity,
      descriptionOverride: line.descriptionOverride,
      optionRole: line.optionRole,
      hardwareId,
      // #1579: el aviso del patrón/delinea viaja con la línea resuelta.
      ...(line.notice ? { notice: line.notice } : {}),
    });
  }

  return { boardParts: resolvedBoardParts, hardwareLines: resolvedHardwareLines };
}

/**
 * #1394 — effective copies per placed component: direct module instances
 * (their quantity already carries the applied componentQuantity/Condition
 * bindings — the same N of #1383/#1384) plus the structure's instances,
 * mirroring the Go effectiveComponentCopies and the #1210 placement scope.
 */
function effectiveComponentCopies(
  instances: readonly ModuleComponentInstance[],
): Map<string, number> {
  const copies = new Map<string, number>();
  for (const instance of instances) {
    if (!(instance.quantity > 0)) continue;
    copies.set(
      instance.componentId,
      (copies.get(instance.componentId) ?? 0) + instance.quantity,
    );
  }
  return copies;
}

/**
 * #1210 — placement-derived hardware demand for module/structure component
 * instances. Positions WIN over module bulk lines of the same resolved
 * hardware (single source of truth, mirroring the agregado rule in
 * agregados.ts); the counts become POSITIONED resolved lines that price
 * through the same validation and unit price as manual lines.
 *
 * A role without an effective choice contributes nothing (the quote gate
 * blocks required groups and the release gate fails closed); a placement
 * with NEITHER field throws — the editors guard it (#1147) and silencing it
 * would store unresolvable authoring again. Component-instance quantity
 * multiplies the count.
 */
export function collectPlacementHardwareCounts(
  componentInstances: readonly ModuleComponentInstance[],
  optionChoices: OptionChoices,
  moduleCode: string,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const inst of componentInstances) {
    const placements = inst.overrides?.hardwarePlacements ?? [];
    if (placements.length === 0) continue;
    const quantity = inst.quantity > 0 ? inst.quantity : 1;
    for (const placement of placements) {
      const resolution = resolvePlacementHardwareId(placement, optionChoices);
      if (resolution.status === 'invalid') {
        throw new ResolutionError(
          `Hardware placement on component "${inst.componentId}" has neither hardwareId nor optionRole`,
          { moduleCode, componentId: inst.componentId, field: 'hardwarePlacements' },
        );
      }
      if (resolution.status === 'unresolved') continue;
      // #1452: an aimed placement buys one unit, not one per copy.
      counts.set(
        resolution.hardwareId,
        (counts.get(resolution.hardwareId) ?? 0) +
          placementCopyCount(placement, quantity, inst.componentId),
      );
    }
  }
  return counts;
}

/** Module bulk lines the positions replace (same resolved hardware), kept verbatim otherwise. */
export function moduleHardwareLinesWithoutPositioned(
  moduleHardwareLines: readonly HardwareLine[],
  placementCounts: Map<string, number>,
  optionChoices: OptionChoices,
): HardwareLine[] {
  return moduleHardwareLines.filter((line) => {
    const resolution = resolvePlacementHardwareId(line, optionChoices);
    if (resolution.status === 'invalid' || resolution.status === 'unresolved') return true;
    return !placementCounts.has(resolution.hardwareId);
  });
}

/** Append the POSITIONED demand lines to an already-resolved BOM. */
function withPlacementHardwareDemand(bom: ResolvedBom, counts: Map<string, number>): ResolvedBom {
  if (counts.size === 0) return bom;
  const positioned: ResolvedHardwareLine[] = [...counts].map(([hardwareId, quantity]) => ({
    id: `placement-mod-${hardwareId}`,
    quantity,
    optionRole: 'POSITIONED',
    hardwareId,
  }));
  return { ...bom, hardwareLines: [...bom.hardwareLines, ...positioned] };
}

/**
 * #1493: contexto de variantes por bahía — habilita las reglas declarativas
 * de dimensión (`overrides.lengthRule/widthRule` con `selected_variant`) sobre
 * los componentes del agregado. Ausente (estructura/módulo o selección que no
 * cabe) el camino de fórmulas queda intacto. Espejo de
 * dimensionRuleContext en Go (layout.go).
 */
export interface VariantDimensionRuleContext {
  readonly params: AssemblyResolutionParams;
  readonly selected: ReadonlyMap<string, SelectedAssemblyVariant>;
}

function expandComponentInstances(
  instances: readonly ModuleComponentInstance[],
  catalog: Catalog,
  idPrefix: string,
  dims: { width: number; height: number; depth: number },
  optionChoices?: OptionChoices,
  /** Plinth height B (mm) for formulas. */
  baseClearanceMm = 0,
  variantRules?: VariantDimensionRuleContext,
): BoardPart[] {
  const PW = dims.width;
  const PD = dims.depth;
  const PH = dims.height;
  const B = Math.max(0, baseClearanceMm);

  const parts: BoardPart[] = [];
  // #434: copy ids must be unique per component across the whole expansion —
  // two entries pointing at the same component used to re-emit
  // `<id>-copy-0` twice (colliding identity on the wire). The counter is
  // global per component within this list; the per-entry loop index below
  // still drives spatial formulas/poses (existing #414 semantics).
  const copyCounters = new Map<string, number>();
  for (const instance of instances) {
    const component = catalog.components?.find(
      (c) => c.id === instance.componentId,
    );
    if (!component) {
      throw new ResolutionError(
        `Component not found: ${instance.componentId}`,
        {
          componentId: instance.componentId,
          field: 'componentId',
        },
      );
    }

    const edges = instance.overrides?.edges ?? component.defaultEdges;
    // #403 / MT-2: the material binding role is single — a second declared
    // role would look configurable while never governing resolution, so an
    // ambiguous board fails loudly here.
    const optionRole = materialBindingRole(component);

    // Resolve component material thickness
    const T = getComponentThickness(component, optionChoices ?? {}, catalog);

    // Context for geometry evaluation (parent dims + T + B zoclo)
    // N = this instance's copy total (#1383), mirroring the Go geomDims.
    const geomDims = { W: PW, H: PH, D: PD, PW, PH, PD, T, B, N: instance.quantity };

    // Resolve dimensions (W and D of component)
    let lengthMm = 0; // component depth (D)
    let widthMm = 0;  // component width (W)
    if (component.geometry.kind === 'rectangular_board') {
      const lengthFormula =
        instance.overrides?.lengthFormula ?? component.geometry.lengthFormula;
      const widthFormula =
        instance.overrides?.widthFormula ?? component.geometry.widthFormula;
      lengthMm = lengthFormula
        ? evaluatePartFormula(lengthFormula, geomDims, {
            structureCode: component.code,
            partDescription: component.name,
            field: 'length',
          })
        : component.geometry.lengthMm;
      widthMm = widthFormula
        ? evaluatePartFormula(widthFormula, geomDims, {
            structureCode: component.code,
            partDescription: component.name,
            field: 'width',
          })
        : component.geometry.widthMm;
      // #1493: regla declarativa por variante — la regla de la instancia
      // MANDA sobre la fórmula del componente (el respaldo per-bahía: el
      // nominal de la variante de ESTA bahía no es expresable como fórmula
      // del envelope). Espejo del bloque Go en expandLayoutInstances.
      if (variantRules) {
        if (instance.overrides?.lengthRule) {
          lengthMm = roundMmLikeGo(evaluateDimensionRule(instance.overrides.lengthRule, variantRules.params, variantRules.selected));
        }
        if (instance.overrides?.widthRule) {
          widthMm = roundMmLikeGo(evaluateDimensionRule(instance.overrides.widthRule, variantRules.params, variantRules.selected));
        }
      }
    }

    // Spatial coords: per-axis formula when set; empty axes keep placement pose.
    const H = T; // part thickness available as H in spatial formulas (use PH for parent height)
    const xFormula = instance.overrides?.xFormula ?? component.xFormula;
    const yFormula = instance.overrides?.yFormula ?? component.yFormula;
    const zFormula = instance.overrides?.zFormula ?? component.zFormula;

    const placement =
      instance.placementOverride?.trim() || component.placement || 'custom';

    for (let i = 0; i < instance.quantity; i++) {
      const copyIndex = copyCounters.get(component.id) ?? 0;
      copyCounters.set(component.id, copyIndex + 1);
      // N = copies of THIS instance (#1383): a shelf row distributes with
      // z = PH/(N+1)*(i+1) without hardcoding the divisor.
      const spatialDims = { W: widthMm, H, D: lengthMm, PW, PH, PD, T, B, i, N: instance.quantity };
      const placementPose = defaultPoseForPlacement(
        placement,
        { PW, PH, PD, T },
        i,
        instance.quantity,
        { widthMm, lengthMm },
      );

      const x = xFormula?.trim()
        ? evaluatePartFormula(xFormula, spatialDims, {
            structureCode: component.code,
            partDescription: component.name,
            field: 'x',
          })
        : placementPose.x;
      const y = yFormula?.trim()
        ? evaluatePartFormula(yFormula, spatialDims, {
            structureCode: component.code,
            partDescription: component.name,
            field: 'y',
          })
        : placementPose.y;
      const z = zFormula?.trim()
        ? evaluatePartFormula(zFormula, spatialDims, {
            structureCode: component.code,
            partDescription: component.name,
            field: 'z',
          })
        : placementPose.z;
      // Explicit rotate on component/override wins over placement default.
      const rotateX =
        instance.overrides?.rotateX ??
        (placement === 'custom' || (component.rotateX && component.rotateX !== 0)
          ? component.rotateX
          : placementPose.rotateX);
      const rotateY =
        instance.overrides?.rotateY ??
        (placement === 'custom' || (component.rotateY && component.rotateY !== 0)
          ? component.rotateY
          : placementPose.rotateY);
      const rotateZ =
        instance.overrides?.rotateZ ??
        (placement === 'custom' || (component.rotateZ && component.rotateZ !== 0)
          ? component.rotateZ
          : placementPose.rotateZ);

      parts.push({
        id: `${idPrefix}${component.id}-copy-${copyIndex}`,
        description: component.name,
        quantity: 1,
        lengthMm,
        widthMm,
        edges,
        optionRole,
        componentPlacement: placement as ComponentPlacement,
        catalogComponentId: component.id,
        x,
        y,
        z,
        rotateX,
        rotateY,
        rotateZ,
      });
    }
  }
  return parts;
}

/**
 * Recover the source component id from a composed part id, mirroring the
 * construction at expandComponentInstances (`${idPrefix}${componentId}-copy-N`)
 * and Go's #736 namespaces: structure copies live under `st-`, module-instance
 * copies under `mod-` (#995 K3-parity). Agregado-unit ids carry the `agr-…`
 * family prefix and never resolve to a plain component id (their placements
 * are F131). Returns null when the id is not a composed `-copy-` id at all.
 */
export function componentIdFromComposedPartId(partId: string): string | null {
  const match = partId.match(/^(?:(?:st|mod)-)?(.+)-copy-\d+$/);
  return match ? match[1]! : null;
}

export interface ComposedModuleInput {
  readonly structure: Structure;
  readonly componentInstances: readonly ModuleComponentInstance[];
  readonly catalog: Catalog;
  readonly dims: { width: number; height: number; depth: number };
  readonly optionChoices?: OptionChoices;
  /** When set, filters zoclo components and supplies B to formulas. */
  readonly module?: Pick<
    Module,
    'baseMode' | 'baseClearanceMm' | 'furnitureType' | 'agregados'
  > &
    // What the furniture buys by itself: a drawer kit listed or placed there
    // is not bought again (#1969).
    Partial<Pick<Module, 'hardwareLines' | 'components'>>;
  /** Quote-line base context (F087): item baseMode + plan height B. */
  readonly baseContext?: BaseResolutionContext;
}

export interface ComposedModuleResult {
  readonly boardParts: readonly BoardPart[];
  readonly hardwareLines: readonly HardwareLine[];
  /** #1852: bays the resolve could not complete as authored (unique, in order). */
  readonly notices: readonly string[];
  /** #1969: hardware bought by position, per agregado board id prefix (`agr-<id>-`). */
  readonly positionedByAgregado: ReadonlyMap<string, ReadonlySet<string>>;
}

/** Warning for a bay where no variant fits. Mirrors Go variantNotFittingNotice byte for byte. */
function variantNotFittingNotice(
  agregadoCode: string,
  error: AssemblyVariantNotFoundError,
  declaresVariantKit: boolean,
): string {
  return `Agregado ${agregadoCode}: ninguna variante de «${error.variantSetId}» entra en el espacio de ${roundMmLikeGo(error.requestedSpaceMm)} mm. Se usan las medidas base${declaresVariantKit ? ' y no se compra el kit de la variante' : ''}.`;
}

/**
 * Resolve a composed module (structure + component instances) into board parts.
 *
 * Since F053 a Structure no longer carries its own board parts; instead it
 * composes reusable Component instances. So the composed board parts come from
 * BOTH the structure's component instances and the module's own component
 * instances, each expanded per quantity.
 */
export function resolveComposedModule(
  input: ComposedModuleInput,
): ComposedModuleResult {
  const {
    structure,
    componentInstances,
    catalog,
    dims,
    optionChoices,
    module,
    baseContext,
  } = input;

  // Validate the selected dims against presets/externalDims (throws on mismatch).
  resolveStructure(structure, dims);

  const baseMode = module
    ? resolveBaseModeWithContext(module, baseContext)
    : 'none';
  const B = module ? resolveBaseClearanceWithContext(module, baseContext) : 0;

  const structureInstances = filterComponentInstancesForBaseMode(
    structure.components ?? [],
    catalog.components,
    baseMode,
  );
  const moduleInstances = filterComponentInstancesForBaseMode(
    componentInstances ?? [],
    catalog.components,
    baseMode,
  );

  // Structure component instances + module component instances, expanded.
  // #995 K3-parity: the scope prefixes MUST mirror Go's expandComponentInstances
  // (#736) byte for byte — the frozen release BOM, cutting demand, routing and
  // the #477 authoring contract all name composed parts `st-<id>-copy-N` /
  // `mod-<id>-copy-N`; the unprefixed live ids could never join the frozen
  // program (composeFrozenDrilling) for composed modules.
  const structureParts = expandComponentInstances(
    structureInstances,
    catalog,
    'st-',
    dims,
    optionChoices,
    B,
  );
  const moduleParts = expandComponentInstances(
    moduleInstances,
    catalog,
    'mod-',
    dims,
    optionChoices,
    B,
  );

  // Expand sub-assemblies (agregados) attached to structure or module.
  let agregadosParts: BoardPart[] = [];
  const positionedByAgregado = new Map<string, Set<string>>();
  let agregadosHardware: HardwareLine[] = [];
  const notices: string[] = [];
  const catalogAgregados = catalog.agregados ?? [];
  const moduleOwnHardware = new Set(
    [
      ...(module?.hardwareLines ?? []),
      ...[...(structure.components ?? []), ...(module?.components ?? componentInstances)].flatMap(
        (c) => c.overrides?.hardwarePlacements ?? [],
      ),
    ].map((demand) => demand.hardwareId?.trim() || optionChoices?.[demand.optionRole ?? '']?.trim()),
  );
  const allAgregadoInstances = [
    ...(structure.agregados ?? []),
    ...(module?.agregados ?? []),
  ];

  // #388/#995 K3-parity — repeated agregado instances disambiguate with the
  // persisted instance id, mirroring Go's BOM resolve byte for byte
  // (resolve.go instanceTag): `agr-<id>-instance-<iid>-u<N>-`. Single
  // instances keep the historical tagless prefix. A repeated instance without
  // a stable id is a data-integrity error, never a silent collision.
  // #1472/#1473: counts and identity keys use the effectiveAgregadoId resolved by role.
  const agregadoInstanceCount = new Map<string, number>();
  for (const agrInst of allAgregadoInstances) {
    const effectiveId = resolveEffectiveAgregadoId(agrInst, optionChoices);
    agregadoInstanceCount.set(
      effectiveId,
      (agregadoInstanceCount.get(effectiveId) ?? 0) + 1,
    );
  }
  const seenAgregadoInstanceIds = new Set<string>();

  const PW = dims.width;
  const PH = dims.height;
  const PD = dims.depth;
  const envelopeT = envelopeThicknessMm(structure, optionChoices ?? {}, catalog);

  for (const agrInst of allAgregadoInstances) {
    const effectiveAgregadoId = resolveEffectiveAgregadoId(agrInst, optionChoices);
    if (!effectiveAgregadoId) {
      throw new ResolutionError(
        `Agregado role '${agrInst.optionRole}' has no selection and instance has no fallback agregadoId`,
        {
          optionRole: agrInst.optionRole,
          field: 'agregadoId',
        },
      );
    }
    const agregado = catalogAgregados.find((a) => a.id === effectiveAgregadoId);
    // R-5: throw loudly when an agregadoId references nothing in the catalog.
    // A silent `continue` here would produce an incomplete BOM without any
    // warning — the worst kind of data-integrity bug (typo → missing pieces).
    if (!agregado) {
      throw new ResolutionError(
        `Agregado not found: ${effectiveAgregadoId}`,
        {
          agregadoId: effectiveAgregadoId,
          optionRole: agrInst.optionRole,
          field: 'agregadoId',
        },
      );
    }

    let instanceTag = '';
    if ((agregadoInstanceCount.get(effectiveAgregadoId) ?? 0) > 1) {
      const instanceId = (agrInst.id ?? '').trim();
      if (!instanceId) {
        throw new ResolutionError(
          `repeated agregado ${effectiveAgregadoId} requires a stable instance id`,
          { agregadoId: effectiveAgregadoId, field: 'id' },
        );
      }
      const identityKey = `${effectiveAgregadoId}\u0000${instanceId}`;
      if (seenAgregadoInstanceIds.has(identityKey)) {
        throw new ResolutionError(
          `repeated agregado ${effectiveAgregadoId} has duplicate instance id ${instanceId}`,
          { agregadoId: effectiveAgregadoId, field: 'id' },
        );
      }
      seenAgregadoInstanceIds.add(identityKey);
      instanceTag = `instance-${instanceId}-`;
    }

    // Evaluate sub-assembly space bounding box and origin position in parent furniture space
    const parentDims = { W: PW, H: PH, D: PD, PW, PH, PD, T: envelopeT, B };
    const { width: spaceW, height: spaceH, depth: spaceD } = resolveAgregadoSubspaceBox(agrInst, agregado, parentDims);

    const spaceX = agrInst.position?.xFormula
      ? evaluatePartFormula(agrInst.position.xFormula, parentDims, {
          structureCode: agregado.code,
          partDescription: agregado.name,
          field: 'x',
        })
      : 0;

    const spaceY = agrInst.position?.yFormula
      ? evaluatePartFormula(agrInst.position.yFormula, parentDims, {
          structureCode: agregado.code,
          partDescription: agregado.name,
          field: 'y',
        })
      : 0;

    const spaceZ = agrInst.position?.zFormula
      ? evaluatePartFormula(agrInst.position.zFormula, parentDims, {
          structureCode: agregado.code,
          partDescription: agregado.name,
          field: 'z',
        })
      : 0;

    // #1386: pose formulas referencing the copy variables (i, N) position
    // every unit BY FORMULA at full sub-space size — the layout_direction
    // split stays off so the two distribution mechanisms never stack. This
    // mirrors Go expandLayoutAgregado/resolve so dims and unit ids match.
    const quantity = Math.max(1, agrInst.quantity);
    const poseUsesCopyIndex = [agrInst.position?.xFormula, agrInst.position?.yFormula, agrInst.position?.zFormula]
      .some((formula) => /[iN]/.test(formula ?? ''));
    const units: readonly SubspaceUnit[] = poseUsesCopyIndex
      ? Array.from({ length: quantity }, (_, unitIndex) => {
          const poseDims = { ...parentDims, i: unitIndex, N: quantity };
          const evalPose = (formula: string | undefined, field: 'x' | 'y' | 'z') =>
            formula
              ? evaluatePartFormula(formula, poseDims, {
                  structureCode: agregado.code,
                  partDescription: agregado.name,
                  field,
                })
              : 0;
          return {
            unitIndex,
            x: evalPose(agrInst.position?.xFormula, 'x'),
            y: evalPose(agrInst.position?.yFormula, 'y'),
            z: evalPose(agrInst.position?.zFormula, 'z'),
            width: spaceW,
            height: spaceH,
            depth: spaceD,
          };
        })
      : calculateAgregadoSubspaceUnits(
          agrInst.quantity,
          { width: spaceW, height: spaceH, depth: spaceD },
          { x: spaceX, y: spaceY, z: spaceZ },
          agrInst.layoutDirection ?? 'none',
          agrInst.gapMm ?? 0,
        );

    for (const unit of units) {
      // #1493 slice 3: el kit comercial de la variante se resuelve POR BAHÍA
      // contra las dimensiones de la unidad (una altura = un kit). Una bahía
      // donde nada cabe no aporta kit — el layout la rechaza visiblemente.
      const unitAgregado = catalogAgregados.find((a) => a.id === effectiveAgregadoId);
      const hasVariantKit = unitAgregado !== undefined && declaresVariantKit(unitAgregado);
      // #1969: el kit que un CAJÓN declara para todo el conjunto se compra una
      // vez por cajón, quepan o no sus variantes; con kits por variante manda
      // la variante (abajo). Espejo de collectVariantKitHardwareLines en Go.
      const drawerKitId = unitAgregado && drawerCommercialKit(unitAgregado, catalog);
      let unitKitId: string | undefined = drawerKitId;
      // #1493: la selección de variantes de ESTA bahía alimenta el kit
      // comercial Y las reglas de dimensión declarativas de los componentes
      // (el respaldo per-bahía) — mismo criterio que el layout Go.
      let unitVariantRules: VariantDimensionRuleContext | undefined;
      if (unitAgregado && (unitAgregado.variantSets?.length ?? 0) > 0) {
        try {
          const unitParams: AssemblyResolutionParams = {
            widthMm: unit.width,
            depthMm: unit.depth,
            heightMm: unit.height,
            hardwareDimensions: {},
          };
          const selected = selectAgregadoVariants(
            unitAgregado as unknown as AgregadoAssemblyInput,
            unitParams,
          );
          unitVariantRules = {
            params: unitParams,
            selected: new Map(selected.map((sv) => [sv.variantSetId, sv] as const)),
          };
          if (hasVariantKit) {
            const kit = effectiveKitHardwareId(
              unitAgregado as unknown as AgregadoAssemblyInput,
              selected,
            );
            if (kit) unitKitId = kit;
          }
        } catch (error) {
          // The bay still quotes with its base measures, but never in silence.
          // A broken recipe (ambiguous kit, unknown dimension) is not a bay
          // that does not fit: its own reason is what the user must read.
          if (error instanceof AssemblyVariantNotFoundError) {
            unitVariantRules = undefined;
          }
          const notice =
            error instanceof AssemblyVariantNotFoundError
              ? variantNotFittingNotice(agregado.code, error, hasVariantKit)
              : `Agregado ${agregado.code}: ${error instanceof Error ? error.message : String(error)}`;
          if (!notices.includes(notice)) notices.push(notice);
        }
      }

      const unitInst = { ...agrInst, agregadoId: effectiveAgregadoId, quantity: 1 };
      // #1579 PR2: medidas REALES de la puerta de esta bahía — la fórmula del
      // componente puerta evaluada contra la caja de la unidad (mismo marco
      // que expandComponentInstances: PW/PH de la unidad, T efectivo). Sin formulas
      // → la caja de la unidad. Con ellas, la banda no se equivoca de peldaño
      // por 3 mm de repliegue (L=PH-3).
      // #1969: la receta puede traer varias puertas; cada una con las suyas.
      const doorDimsAt = (componentIndex: number): { heightMm: number; widthMm: number } | undefined => {
        const countRuleDoor = unitAgregado?.components?.[componentIndex];
        if (!countRuleDoor) return undefined;
        // Las fórmulas reales de la puerta viven en la GEOMETRÍA del
        // componente de catálogo (COM-PUE-*: L=PH-3, W=PW-3); los overrides
        // de la instancia pueden reemplazarlas. Mismo marco de evaluación
        // que expandComponentInstances: PW/PH de la unidad, T efectivo.
        const catalogDoor = (catalog.components ?? []).find(
          (c) => c.id === countRuleDoor.componentId,
        );
        const doorDimsForCount = {
          W: roundMmLikeGo(unit.width),
          H: roundMmLikeGo(unit.height),
          D: roundMmLikeGo(unit.depth),
          PW: roundMmLikeGo(unit.width),
          PH: roundMmLikeGo(unit.height),
          PD: roundMmLikeGo(unit.depth),
          // #1852: the door's own effective thickness — the T its cut uses.
          T: catalogDoor
            ? getComponentThickness(catalogDoor, optionChoices ?? {}, catalog)
            : LEGACY_ENVELOPE_THICKNESS_MM,
        };
        const evalDim = (
          formula: string | undefined,
          fallback: number,
          field: 'length' | 'width',
        ): number => {
          const v = formula
            ? evaluatePartFormula(formula, doorDimsForCount, {
                structureCode: unitAgregado?.code ?? '',
                partDescription: 'Puerta (countRule)',
                field,
              })
            : NaN;
          return Number.isFinite(v) && v > 0 ? v : fallback;
        };
        const lenFormula =
          countRuleDoor.overrides?.lengthFormula ||
          catalogDoor?.geometry.lengthFormula ||
          undefined;
        const widthFormula =
          countRuleDoor.overrides?.widthFormula ||
          catalogDoor?.geometry.widthFormula ||
          undefined;
        const heightFallback =
          catalogDoor?.geometry.lengthMm && catalogDoor.geometry.lengthMm > 0
            ? catalogDoor.geometry.lengthMm
            : unit.height;
        const widthFallback =
          catalogDoor?.geometry.widthMm && catalogDoor.geometry.widthMm > 0
            ? catalogDoor.geometry.widthMm
            : unit.width;
        return {
          heightMm: evalDim(lenFormula, heightFallback, 'length'),
          widthMm: evalDim(widthFormula, widthFallback, 'width'),
        };
      };
      const countRuleContext: HingeCountRuleContext = {
        forDoor: (componentIndex) => ({ doorDims: doorDimsAt(componentIndex) }),
        effectiveChoices: optionChoices,
        catalogHardware: catalog.hardware,
        policySource: catalog.constructionPolicy,
      };
      if (unitAgregado) assertAgregadoHardwareChosen(unitAgregado, agrInst, optionChoices, catalog);
      const res = resolveAgregadoInstance(
        unitInst,
        catalogAgregados,
        unit.unitIndex,
        // Item 2: las puertas-agregado compran con la MISMA banda de
        // fábrica que el servidor cotiza.
        catalog.constructionPolicy?.doorHingeDemand,
        // Un juego que el mueble ya lleva en su propia lista o en una
        // posición no se compra otra vez; sus insertos sí.
        drawerKitId && moduleOwnHardware.has(drawerKitId) ? undefined : unitKitId,
        countRuleContext,
      );
      agregadosHardware.push(...res.hardwareLines);
      const doorPrefix = `agr-${effectiveAgregadoId}-`;
      const positioned = positionedByAgregado.get(doorPrefix) ?? new Set<string>();
      for (const line of res.hardwareLines) {
        if (line.optionRole === 'POSITIONED' && line.hardwareId) positioned.add(line.hardwareId);
      }
      positionedByAgregado.set(doorPrefix, positioned);

      // #1502: los accesorios elegidos para ESTE kit se cotizan por bahía —
      // demanda adicional que NO participa del dedupe contra bulk del kit
      // principal (cotiza lo dibujado, mismo criterio del layout; espejo de
      // collectAccessoryKitHardwareLines en accessory_kit.go). Sin elección
      // cotiza la primera opción activa, la misma que el layout dibuja
      // (effectiveAccessoryChoice).
      const accInstanceKey = (agrInst.id ?? '').trim() || effectiveAgregadoId;
      const accessoryGroups = (catalog.optionGroups ?? [])
        .filter(
          (og) => og.kind === 'hardware' && (og.kitHardwareId ?? '').trim() === (unitKitId ?? '').trim() && unitKitId,
        )
        .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
      // #1583: la excepción de inserto de ESTA bahía gana sobre la del mueble.
      const bayKey = agregadoBayKey(agrInst, quantity, unit.unitIndex);
      for (const og of accessoryGroups) {
        const choice = effectiveAccessoryChoice(og, catalog.hardware, optionChoices, bayKey);
        if (isNoAccessoryChoice(choice)) continue;
        const isActiveMember =
          og.optionIds.includes(choice) &&
          (catalog.hardware ?? []).some((h) => h.id === choice && h.active);
        if (!isActiveMember) continue;
        agregadosHardware.push({
          id: `kit-acc-${accInstanceKey}-u${unit.unitIndex}-${og.code.toLowerCase()}`,
          quantity: 1,
          optionRole: 'COMMERCIAL_KIT',
          hardwareId: choice,
        });
      }

      const filteredComponents = filterComponentInstancesForBaseMode(
        res.components ?? [],
        catalog.components ?? [],
        baseMode,
      );

      const unitParts = expandComponentInstances(
        filteredComponents,
        catalog,
        `agr-${effectiveAgregadoId}-${instanceTag}u${unit.unitIndex}-`,
        // Formulas see whole millimetres, like Go's unitDims (#1852).
        {
          width: roundMmLikeGo(unit.width),
          height: roundMmLikeGo(unit.height),
          depth: roundMmLikeGo(unit.depth),
        },
        optionChoices,
        B,
        unitVariantRules,
      );

      // Apply unit origin offset (spaceX + unit.x, spaceY + unit.y, spaceZ + unit.z)
      const offsetParts = unitParts.map((p) => ({
        ...p,
        x: (p.x ?? 0) + unit.x,
        y: (p.y ?? 0) + unit.y,
        z: (p.z ?? 0) + unit.z,
      }));

      agregadosParts.push(...offsetParts);
    }
  }

  const allParts = [...structureParts, ...moduleParts, ...agregadosParts];

  return {
    boardParts: allParts,
    hardwareLines: agregadosHardware,
    notices,
    positionedByAgregado,
  };
}

/**
 * #1969 — a group the agregado's recipe places hardware by, with nothing
 * chosen, blocks by name: it never costs zero in silence. A group the workshop
 * declared optional contributes nothing. Mirrors Go missingAgregadoHardwareChoice.
 */
function assertAgregadoHardwareChosen(
  agregado: Agregado,
  instance: ModuleAgregadoInstance,
  optionChoices: OptionChoices | undefined,
  catalog: Catalog,
): void {
  for (const component of agregado.components ?? []) {
    for (const placement of component.overrides?.hardwarePlacements ?? []) {
      if (placement.hardwareId?.trim()) continue;
      if (placement.countRule && component.placementOverride !== 'puerta') continue;
      const role =
        placement.optionRole?.trim() ||
        (placement.countRule
          ? hingeDemandRole(hingePolicyForComponent(catalog.constructionPolicy, component.componentId))
          : '');
      if (!role) {
        throw new ResolutionError(
          `Hardware placement on component "${component.componentId}" has neither hardwareId nor optionRole`,
          { componentId: component.componentId, field: 'hardwarePlacements' },
        );
      }
      if (instance.optionOverrides?.[role]?.trim() || optionChoices?.[role]?.trim()) continue;
      const group = (catalog.optionGroups ?? []).find(
        (og) => og.code.toUpperCase() === role.toUpperCase(),
      );
      if (group && !group.required) continue;
      throw new ResolutionError(
        `falta elegir el herraje del grupo "${role}" que lleva el agregado ${agregado.code}`,
        { optionRole: role, field: 'hardwarePlacements' },
      );
    }
  }
}

/**
 * The doors the module band still has to count: those whose agregado already
 * bought their hinges (count pattern #1579, fixed positions #1969) stay out,
 * or the same hinge would be charged twice. Mirrors Go doorsOutsideAgregadoDemand.
 */
function doorsOutsideAgregadoDemand(
  parts: readonly BoardPart[],
  instances: readonly ModuleAgregadoInstance[],
  positionedByAgregado: ReadonlyMap<string, ReadonlySet<string>>,
  optionChoices: OptionChoices,
  catalog: Catalog,
): readonly BoardPart[] {
  const patternPrefixes = instances.flatMap((instance) => {
    const id = resolveEffectiveAgregadoId(instance, optionChoices);
    const agregado = (catalog.agregados ?? []).find((a) => a.id === id);
    return agregado && hasHingeCountRuleDoor(agregado) ? [`agr-${id}-`] : [];
  });
  if (patternPrefixes.length === 0 && positionedByAgregado.size === 0) return parts;
  return parts.filter((part) => {
    if (patternPrefixes.some((prefix) => part.id.startsWith(prefix))) return false;
    const role = hingeDemandRole(hingePolicyForComponent(catalog.constructionPolicy, part.catalogComponentId));
    const hinge = optionChoices?.[role]?.trim();
    if (!hinge) return true;
    return ![...positionedByAgregado].some(
      ([prefix, positioned]) => part.id.startsWith(prefix) && positioned.has(hinge),
    );
  });
}

function missingExternalDimsError(module: Module, purpose: string): ResolutionError {
  return new ResolutionError(
    `El mueble "${module.name}" (${module.code}) no tiene medidas externas y hacen falta para ${purpose}. Cargá ancho, alto y fondo.`,
    { moduleCode: module.code, field: 'externalDims' },
  );
}

/** Attach the resolve warnings; a BOM without warnings keeps its exact shape. */
function withNotices(bom: ResolvedBom, notices: readonly string[]): ResolvedBom {
  return notices.length > 0 ? { ...bom, notices } : bom;
}

/**
 * Resolve module template + option choices into concrete material/hardware IDs.
 *
 * Since Fase 2 a Module no longer carries board parts of its own — it composes
 * a Structure body + component instances. A module without a structureId yields
 * no board parts (it may still carry hardware lines). VAL-05 (empty cut list
 * on export) is enforced by the export path.
 *
 * Optional measurePresetId selects commercial size from Module.presets (H09).
 * Falls back to Module.externalDims when no commercial presets are defined.
 */
export function resolveBom(
  module: Module,
  optionChoices: OptionChoices,
  catalog: Catalog,
  measurePresetId?: string,
  /**
   * Pinned structure revision (#108). When the caller has a closed project,
   * pass `item.structureRevisionPin` so the BOM resolves against the frozen
   * revision rather than the live catalog structure. Omit for draft/live use.
   */
  structureRevisionPin?: number,
  /**
   * Quote-line base treatment context (F087): item baseMode override and the
   * plinth height B resolved from the plan. Omit to use module defaults.
   */
  baseContext?: BaseResolutionContext,
  /**
   * Free per-item dimensions override (F144 / #310), mm. Wins over the
   * commercial preset; rejected on non-composed modules (they cannot honor
   * arbitrary dims). Pass `item.customDims`.
   */
  dimsOverride?: ItemCustomDims,
): ResolvedBom {
  // #454: an empty recipe would resolve to a furniture without pieces, and a
  // cut list or a price made with it would be wrong instead of missing.
  if (module.recipeWithheld) {
    throw new ResolutionError(
      `La receta de "${module.name}" (${module.code}) es de tu fábrica: este dato lo tiene ella.`,
      { moduleCode: module.code, field: 'recipeWithheld' },
    );
  }
  validateModule(module);
  if (dimsOverride && !module.structureId) {
    throw new ResolutionError(
      `El mueble "${module.name}" (${module.code}) no es paramétrico; no admite medidas a medida.`,
      { moduleCode: module.code, field: 'customDims' },
    );
  }

  // Resolve the composed body (structure components) + module components.
  let allParts: BoardPart[] = [];
  let composedHardware: HardwareLine[] = [];
  let notices: readonly string[] = [];
  if (module.structureId) {
    const found = catalog.structures?.find(
      (s) => s.id === module.structureId,
    );
    if (!found) {
      throw new ResolutionError(
        `Structure not found: ${module.structureId}`,
        {
          moduleCode: module.code,
          structureId: module.structureId,
          field: 'structureId',
        },
      );
    }

    // #108 — honor a pinned revision when present. Falls back to live
    // structure when the pin is undefined. Throws ResolutionError for an
    // unknown pin (deleted structure without snapshot, etc.).
    const structure = resolveStructureForPin(found, structureRevisionPin);

    // #1821 — exact dims without a preset (a line born in the design) need no preset.
    const preset = resolveLineMeasurePreset(module, measurePresetId, dimsOverride);
    const dims = dimsOverride
      ? {
          width: dimsOverride.widthMm,
          height: dimsOverride.heightMm,
          depth: dimsOverride.depthMm,
        }
      : preset
      ? {
          width: preset.width,
          height: preset.height,
          depth: preset.depth,
        }
      : module.externalDims
        ? {
            width: module.externalDims.width,
            height: module.externalDims.height,
            depth: module.externalDims.depth,
          }
        : structure.externalDims
          ? {
              width: structure.externalDims.width,
              height: structure.externalDims.height,
              depth: structure.externalDims.depth,
            }
          : undefined;

    if (!dims) {
      throw new ResolutionError(
        'Composed module requires a measure preset or externalDims',
        {
          moduleCode: module.code,
          field: measurePresetId ? 'measurePresetId' : 'externalDims',
        },
      );
    }

    // #1496 — panel: el eje del espesor sale del material de frentes, no del
    // número autoreado (misma regla que el espejo Go en resolveBomCommon).
    const panelDims = applyPanelThicknessDim(module, dims, optionChoices, catalog);

    const composed = resolveComposedModule({
      structure,
      componentInstances: module.components ?? [],
      catalog,
      dims: panelDims,
      optionChoices,
      module,
      baseContext,
    });
    allParts = [...composed.boardParts];
    composedHardware = [...composed.hardwareLines];
    notices = composed.notices;

    // #1210: module/structure component-instance placements are hardware
    // demand — positions win over module bulk lines of the same resolved
    // hardware (agregado instances keep their own dedupe inside
    // resolveAgregadoInstance).
    const placementCounts = collectPlacementHardwareCounts(
      [...(structure.components ?? []), ...(module.components ?? [])],
      optionChoices,
      module.code,
    );
    const moduleHardware = moduleHardwareLinesWithoutPositioned(
      module.hardwareLines ?? [],
      placementCounts,
      optionChoices,
    );

    // #1078: door height bands are the MIDDLE rung of the demand ladder —
    // placements (#1210) win over the band, the band replaces bulk BISAGRA
    // lines of the same resolved hardware (the fixed seed line stops
    // governing), and a role without a choice contributes nothing (the
    // quote gate owns that failure). Band demand rides pre-treatment parts
    // (doors are never base parts) — same order as the Go resolve.
    // #1579 PR2: las puertas de instancias con countRule cotizan su demanda
    // en la línea del agregado (hingeband-agr-…) — el colector de módulo las
    // excluye para no emitir el mismo herraje dos veces.
    const hingeBand = collectHingeBandDemand({
      parts: doorsOutsideAgregadoDemand(
        allParts,
        [...(structure.agregados ?? []), ...(module.agregados ?? [])],
        composed.positionedByAgregado,
        optionChoices,
        catalog,
      ),
      catalogHardware: catalog.hardware,
      policySource: catalog.constructionPolicy,
      optionChoices,
      placementCounts,
      moduleCode: module.code,
    });
    const bandedHardware = moduleHardwareWithoutHingeBand(
      moduleHardware,
      hingeBand.counts,
      optionChoices,
    );

    // Synthesize the base parts the mode needs, then apply mode rules
    // (zoclo strip ml, legs qty) over composed + module hardware.
    // #1496: base treatment rides the DERIVED dims (panel axis already
    // replaced) — mirror of Go resolveBomCommon, which feeds the
    // expandComposedModulePartsWithDims dims into applyBaseTreatment.
    const treatment = applyBaseTreatment(
      module.code,
      allParts,
      [...composedHardware, ...bandedHardware],
      resolveBaseModeWithContext(module, baseContext),
      resolveBaseClearanceWithContext(module, baseContext),
      panelDims.width,
      panelDims.depth,
      baseContext?.plinthSides,
      optionChoices,
      baseContext?.plinthRun,
    );
    allParts = treatment.parts;
    composedHardware = treatment.hardwareLines;

    for (const part of allParts) validateBoardPart(part, module.code);
    for (const line of composedHardware) validateHardwareLine(line, module.code);

    // #1394: copies of every component placed in the module (structure body +
    // direct instances) govern the per-copy hardware lines resolved below.
    const componentCopies = effectiveComponentCopies([
      ...(structure.components ?? []),
      ...(module.components ?? []),
    ]);

    return withNotices(withHingeBandDemand(
      withPlacementHardwareDemand(
        resolveBoardPartsAndHardware(
          allParts,
          composedHardware,
          optionChoices,
          catalog,
          module.code,
          componentCopies,
        ),
        placementCounts,
      ),
      hingeBand.lines,
    ), notices);
  }

  // Fixed / non-composed path: still validate measurePresetId if presets exist.
  resolveModuleMeasurePreset(module, measurePresetId);

  // #1852: without external dims there is no measure to invent. 0 means
  // "unknown": it only matters to agregados and to the base treatment, and
  // both reject it by name below.
  const dimsFallback = {
    width: module.externalDims?.width ?? 0,
    height: module.externalDims?.height ?? 0,
    depth: module.externalDims?.depth ?? 0,
  };

  // R-4: expand agregados even when the module has no structureId. A synthetic
  // empty structure lets resolveComposedModule handle the agregado expansion
  // (subspace, offsets, hardware) — same logic as the composed path. Without
  // this, a non-composed module's agregados were silently dropped from the BOM.
  // The vehicle structure carries NO agregados of its own: they flow through
  // the `module` argument, and listing them twice would double-count the
  // instances (and now trip the repeated-instance id guard).
  let positionedByAgregado: ReadonlyMap<string, ReadonlySet<string>> = new Map();
  const hasAgregados = module.agregados && module.agregados.length > 0;
  if (hasAgregados) {
    if (!(dimsFallback.width > 0 && dimsFallback.height > 0 && dimsFallback.depth > 0)) {
      throw missingExternalDimsError(module, 'ubicar sus agregados');
    }
    const syntheticStructure: Structure = {
      id: `synthetic-${module.id}`,
      code: module.code,
      name: module.name,
      externalDims: dimsFallback,
      components: [],
      agregados: [],
      active: true,
    };
    const composed = resolveComposedModule({
      structure: syntheticStructure,
      componentInstances: [],
      catalog,
      dims: dimsFallback,
      optionChoices,
      module,
      baseContext,
    });
    allParts = [...composed.boardParts];
    composedHardware = [...composed.hardwareLines];
    positionedByAgregado = composed.positionedByAgregado;
    notices = composed.notices;
  }

  // #1210: module component-instance placements are hardware demand here too
  // (usually empty on non-composed modules — the guard is structural).
  const placementCounts = collectPlacementHardwareCounts(
    module.components ?? [],
    optionChoices,
    module.code,
  );
  const moduleHardware = moduleHardwareLinesWithoutPositioned(
    module.hardwareLines ?? [],
    placementCounts,
    optionChoices,
  );

  // #1078: band demand on the non-composed arm too (synthetic-agregado parts
  // or none — doorless modules contribute nothing, mirrors the Go resolve).
  const hingeBand = collectHingeBandDemand({
    parts: doorsOutsideAgregadoDemand(
      allParts,
      module.agregados ?? [],
      positionedByAgregado,
      optionChoices,
      catalog,
    ),
    catalogHardware: catalog.hardware,
    policySource: catalog.constructionPolicy,
    optionChoices,
    placementCounts,
    moduleCode: module.code,
  });
  const bandedHardware = moduleHardwareWithoutHingeBand(
    moduleHardware,
    hingeBand.counts,
    optionChoices,
  );

  if (
    baseTreatmentLacksDims(
      allParts,
      [...composedHardware, ...bandedHardware],
      resolveBaseModeWithContext(module, baseContext),
      resolveBaseClearanceWithContext(module, baseContext),
      dimsFallback.width,
      dimsFallback.depth,
      baseContext?.plinthSides,
      optionChoices,
    )
  ) {
    throw missingExternalDimsError(module, 'calcular el zócalo y las patas');
  }
  const treatment = applyBaseTreatment(
    module.code,
    allParts,
    [...composedHardware, ...bandedHardware],
    resolveBaseModeWithContext(module, baseContext),
    resolveBaseClearanceWithContext(module, baseContext),
    dimsFallback.width,
    dimsFallback.depth,
    baseContext?.plinthSides,
    optionChoices,
    baseContext?.plinthRun,
  );
  allParts = treatment.parts;
  const allHardware = treatment.hardwareLines;

  for (const part of allParts) validateBoardPart(part, module.code);
  for (const line of allHardware) validateHardwareLine(line, module.code);

  // #1394: non-composed arm — only direct module instances exist (the
  // synthetic agregado structure carries no components).
  const componentCopies = effectiveComponentCopies(module.components ?? []);

  return withNotices(withHingeBandDemand(
    withPlacementHardwareDemand(
      resolveBoardPartsAndHardware(
        allParts,
        allHardware,
        optionChoices,
        catalog,
        module.code,
        componentCopies,
      ),
      placementCounts,
    ),
    hingeBand.lines,
  ), notices);
}

/**
 * Validates selected outer dimensions for a structure body.
 * Pure parametric gate (dims > 0) — commercial allowlists live on Module.presets.
 * Structure.presets are engineering preview only and are not enforced here.
 *
 * Since F053 a Structure no longer carries board parts — it composes reusable
 * Component instances (see resolveComposedModule). Returns an empty array;
 * component-derived parts are produced by resolveComposedModule.
 */
export function resolveStructure(
  structure: Structure,
  selectedDims: { width: number; height: number; depth: number },
): BoardPart[] {
  if (
    selectedDims.width <= 0 ||
    selectedDims.height <= 0 ||
    selectedDims.depth <= 0
  ) {
    throw new ValidationError(
      'Las medidas de la estructura deben ser mayores a 0',
      {
        structureCode: structure.code,
        selectedDims,
        field: 'selectedDims',
      },
    );
  }

  // Structures contribute no board parts of their own — component instances
  // are expanded by resolveComposedModule using the catalog Component geometry.
  return [];
}
