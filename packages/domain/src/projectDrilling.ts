/**
 * Project drilling assembler (F130) — the real data source.
 *
 * Walks the project like generateCutRows does, and for every piece merges
 * MANUAL hardware placements (component instances) with DERIVED joint
 * placements (F129 rules), then resolves them through the F128 engine.
 * Output keys on the workshop labelRef so DXF exports join losslessly, and
 * degrades to the F074 heuristics per piece when nothing better exists.
 */

import { generateCutRowsWithLinks, type CutRowPieceLink } from './engine/cut';
import { componentIdFromComposedPartId, resolveBom } from './engine/bom';
import { hingePolicyForDoor } from './engine/hingeBandDemand';
import { hingeDemandRole, resolveHingeCount } from './hingeDemand';
import { expandHingeCountRulePositions } from './agregados';
import { avoidHingeZoneYs, hingeAvoidObstaclesForDoor } from './hingeAvoidZones';
import { doorHingeAvoidClearanceMm } from './factoryConstructionPolicy';
import { placementsForCopy, resolvePlacementHardwareId, rowCopyOfPart } from './hardwarePlacement';
import { resolveLineMeasurePreset } from './measurePresets';
import {
  deriveJointHardwarePlacements,
  type DerivedJointPlacement,
  type JointPart,
} from './jointDrillingRules';
import { resolvePartDrilling, type ResolvedPartDrilling } from './partDrillingResolver';
import { effectiveOptionChoices } from './optionChoices';
import {
  calculateAgregadoSubspaceUnits,
  resolveEffectiveAgregadoId,
  type SubspaceUnit,
} from './agregados';
import { resolveModuleAgregadoAssembliesDetailed } from './agregadoAssembly';
import {
  memberHostHoleIsEquivalent,
  projectMemberHostDrilling,
  type MemberHostDrillingResult,
} from './memberHostDrilling';
import type {
  Agregado,
  Catalog,
  Hardware,
  HardwarePlacement,
  JointDrillingRules,
  Module,
  ModuleComponentInstance,
  OptionChoices,
  Project,
  ProjectItem,
  ResolvedBoardPart,
  Structure,
} from './types';
import type { PartDrillingPattern, ProjectDrillingData } from './partDrilling';

export interface ResolveProjectDrillingParams {
  readonly project: Project;
  readonly catalog: Catalog;
  /** Workshop/structure rules for derived joints (F129); defaults when omitted. */
  readonly jointRules?: JointDrillingRules;
  readonly generatedAt?: string;
}

export interface ProjectDrillingResult {
  /** Full engine output per piece (issues + fallback flag included). */
  readonly patterns: readonly ResolvedPartDrilling[];
  /** Internal resolution failures; deliberately excluded from data serialization. */
  readonly resolutionIssues: readonly ProjectDrillingResolutionIssue[];
  /** Schema `muebles.drilling-data.v1` payload (same shape the report exports). */
  readonly data: ProjectDrillingData;
  readonly links: readonly CutRowPieceLink[];
}

export interface ProjectDrillingResolutionIssue {
  readonly code:
    | 'DRILLING_BOM_RESOLUTION_FAILED'
    | 'DRILLING_AGREGADO_HOST_UNRESOLVED'
    | 'DRILLING_MEMBER_HOST_UNRESOLVED';
  readonly message: string;
  readonly projectId: string;
  readonly projectItemId: string;
  readonly moduleId: string;
  readonly stage: 'secondary-bom' | 'agregado-host' | 'member-host';
  readonly blocking: true;
}

/**
 * Manual placements for one expanded part id: instances of the source
 * component carry overrides.hardwarePlacements that apply to every copy.
 * Structure + module level instances; agregado-scoped placements resolve
 * through `agregadoManualPlacementsForPart` (F131).
 */
/** @internal exported for the #1452 per-copy tests. */
export function manualPlacementsForPart(
  instances: readonly ModuleComponentInstance[],
  partId: string,
  scopes?: {
    readonly structure: readonly ModuleComponentInstance[];
    readonly module: readonly ModuleComponentInstance[];
  },
): HardwarePlacement[] {
  const out: HardwarePlacement[] = [];
  // Composed ids carry the #736 scope prefixes (st-/mod- for structure and
  // module copies, #995 K3-parity); strip before matching the source
  // component. Legacy flat ids equal the componentId verbatim.
  const stem =
    componentIdFromComposedPartId(partId) ?? partId.replace(/^(?:st|mod)-/, '');
  // #1452: the row and copy THIS part is — within its own scope list, whose
  // copy numbers run per component across that list (#434).
  const scopeRows = partId.startsWith('st-')
    ? scopes?.structure
    : partId.startsWith('mod-')
      ? scopes?.module
      : undefined;
  const owner = rowCopyOfPart(scopeRows ?? instances, stem, partId);
  for (const instance of instances) {
    const placements = instance.overrides?.hardwarePlacements;
    if (!placements || placements.length === 0) continue;
    if (stem !== instance.componentId) continue;
    for (const placement of placements) {
      if (placement.copyIndex === undefined || placement.copyIndex === null) {
        out.push(placement);
        continue;
      }
      // An aimed placement lands only on its own row's copy; out of range
      // fails closed exactly like the engine.
      placementsForCopy([placement], 0, Math.max(0, instance.quantity), instance.componentId);
      if (owner && owner.row === instance && owner.copyIndex === placement.copyIndex) {
        out.push(placement);
      }
    }
  }
  return out;
}

export interface AgregadoPlacementLookup {
  readonly placements: readonly HardwarePlacement[];
  /**
   * #1579 PR2: la regla de cantidad del patrón en esta pieza (sólo puertas).
   * El caller la expande con las medidas REALES de la pieza (que este lookup
   * no conoce) y la política efectiva.
   */
  readonly countRule?: {
    readonly rule: NonNullable<HardwarePlacement['countRule']>;
    /** Identidad CONCRETA del patrón (hardwareId → override → elección). */
    readonly hardwareId: string;
    /** Componente de la receta que porta el patrón (rung de excepción). */
    readonly componentId: string;
  };
  /** Overrides de la INSTANCIA (pierna de override de las fijas). */
  readonly instanceOptionOverrides?: Readonly<Record<string, string>>;
  /**
   * Set ONLY for an `agr-*` part id that could not resolve to its host
   * component (broken link, missing definition or missing component) — the
   * fail-closed signal: the piece's manual drilling is NOT computed and the
   * caller must surface it explicitly, never skip silently.
   */
  readonly unresolved?: string;
}

/**
 * Manual placements authored on an AGREGADO definition's board components
 * (F131). An agregado part id is built as
 * `agr-<agregadoId>-[instance-<iid>-]u<unit>-<componentId>-copy-<k>`
 * (engine/bom.ts resolveComposedModule, #388/#995 K3-parity); placements live
 * on the catalog agregado's components and apply to EVERY unit and copy —
 * identical holes per physical unit, same identity rule as module copies.
 *
 * The id is matched by EXACT PREFIX enumeration (per agregado instance, its
 * repeated-instance tag and its unit range) instead of parsing backwards:
 * commercial ids carry dashes, so a generic regex is ambiguous by
 * construction. Returns `unresolved` when an `agr-*` id matches no instance
 * prefix, definition or component — a data-integrity failure, never a
 * silently-drillless piece.
 */
export function agregadoManualPlacementsForPart(
  partId: string,
  structure: Structure | undefined,
  module: Pick<Module, 'agregados'> | undefined,
  catalogAgregados: readonly Agregado[],
  optionChoices?: OptionChoices,
  // #1579 PR2 (juicio): el catálogo para el rol POLICY-AWARE del patrón.
  catalog?: Pick<Catalog, 'constructionPolicy'>,
): AgregadoPlacementLookup {
  if (!partId.startsWith('agr-')) return { placements: [] };

  const instances = [
    ...(structure?.agregados ?? []),
    ...(module?.agregados ?? []),
  ];
  const countByAgregadoId = new Map<string, number>();
  for (const inst of instances) {
    const effectiveId = resolveEffectiveAgregadoId(inst, optionChoices);
    countByAgregadoId.set(
      effectiveId,
      (countByAgregadoId.get(effectiveId) ?? 0) + 1,
    );
  }

  for (const inst of instances) {
    const effectiveAgregadoId = resolveEffectiveAgregadoId(inst, optionChoices);
    if (!effectiveAgregadoId) continue;
    // Mirrors bom.ts instanceTag: only repeated instances disambiguate with
    // the persisted instance id (a repeated instance without one throws in
    // the BOM long before drilling runs).
    const tags =
      (countByAgregadoId.get(effectiveAgregadoId) ?? 0) > 1
        ? [`instance-${(inst.id ?? '').trim()}-`]
        : [''];
    for (const tag of tags) {
      const units = Math.max(1, inst.quantity);
      for (let unit = 0; unit < units; unit++) {
        const prefix = `agr-${effectiveAgregadoId}-${tag}u${unit}-`;
        if (!partId.startsWith(prefix)) continue;
        const componentId = partId.slice(prefix.length).match(/^(.+)-copy-\d+$/)?.[1];
        const agregado = catalogAgregados.find((a) => a.id === effectiveAgregadoId);
        // #1452: the recipe row (and its copy) this part is — copy numbers
        // run per component across the agregado's component list (#434).
        const owner = componentId
          ? rowCopyOfPart(agregado?.components ?? [], componentId, partId)
          : null;
        const component =
          owner?.row ??
          agregado?.components?.find((c) => c.componentId === componentId);
        if (!componentId || !component) {
          return { placements: [], unresolved: partId };
        }
        const rowPlacements = component.overrides?.hardwarePlacements ?? [];
        // Without a resolvable copy, only the row-wide placements apply: an
        // aimed one is never guessed onto an unknown copy.
        const placements = owner
          ? placementsForCopy(rowPlacements, owner.copyIndex, Math.max(0, component.quantity), component.componentId)
          : rowPlacements.filter((p) => p.copyIndex === undefined || p.copyIndex === null);
        const pattern = placements.find((p) => p.countRule);
        if (!pattern?.countRule) {
          return { placements };
        }
        // #1579 PR2 (juicio): la identidad del patrón se resuelve con la
        // MISMA cadena que la demanda — hardwareId → override de instancia →
        // elección efectiva — con rol POLICY-AWARE (la política puede
        // declarar otro grupo), y se devuelven el componente de la receta
        // (rung de excepción) y los overrides de la instancia (fijas).
        const patternRole =
          pattern.optionRole?.trim() ||
          hingeDemandRole(catalog?.constructionPolicy?.doorHingeDemand);
        const patternHardwareId =
          pattern.hardwareId?.trim() ||
          inst.optionOverrides?.[patternRole]?.trim() ||
          optionChoices?.[patternRole]?.trim() ||
          '';
        return {
          placements,
          countRule: {
            rule: pattern.countRule,
            hardwareId: patternHardwareId,
            componentId: component.componentId,
          },
          instanceOptionOverrides: inst.optionOverrides,
        };
      }
    }
  }
  return { placements: [], unresolved: partId };
}

function instancesForModule(
  module: { readonly structureId?: string },
  structures: readonly Structure[],
  moduleInstances: readonly ModuleComponentInstance[] | undefined,
): readonly ModuleComponentInstance[] {
  const structure = structures.find((s) => s.id === module.structureId);
  return [
    ...(structure?.components ?? []),
    ...(moduleInstances ?? []),
  ];
}

/**
 * #1579: the hinge the DEMAND buys for the band role under these choices —
 * the hardware whose own table governs the cups. Undefined when the role has
 * no concrete choice or it points outside the catalog (the band collector
 * owns failing closed on that; drilling simply keeps its usual source).
 */
function chosenBandHinge(
  catalog: Catalog,
  choices: OptionChoices | undefined,
): Hardware | undefined {
  const role = hingeDemandRole(catalog.constructionPolicy?.doorHingeDemand);
  const resolution = resolvePlacementHardwareId({ optionRole: role }, choices);
  if (resolution.status !== 'resolved' && resolution.status !== 'concrete') {
    return undefined;
  }
  return catalog.hardware.find((hw) => hw.id === resolution.hardwareId);
}

/**
 * #1579 PR2: expande el patrón de bisagras de una pieza-agregado a las
 * posiciones reales para PERFORAR — mismo conteo que la demanda compra
 * (escalera: excepción → tabla de la bisagra elegida → fábrica → escalera).
 * Perforado = comprado: si el patrón no aporta demanda (sin elección para su
 * rol, o posiciones fijas del mismo herraje que ya ganan), tampoco se taladra.
 * Las posiciones fijas del autor pasan intactas.
 */
export function expandAgregadoCountRulePlacements(
  placements: readonly HardwarePlacement[],
  params: {
    readonly countRule?: {
      readonly rule: NonNullable<HardwarePlacement['countRule']>;
      /** Identidad CONCRETA del patrón (hardwareId → override → elección). */
      readonly hardwareId: string;
      /** Componente de la receta que porta el patrón (rung de excepción). */
      readonly componentId: string;
    };
    /** Overrides de la INSTANCIA (pierna de override de las fijas). */
    readonly instanceOptionOverrides?: Readonly<Record<string, string>>;
    readonly catalog: Catalog;
    readonly choices: OptionChoices | undefined;
    readonly partLengthMm: number;
    readonly partWidthMm: number;
    /**
     * #1714: door-local obstacles behind this door + factory clearance — the
     * cups drill where the hinges moved (the SAME positions the preview and
     * the Go layout use). Absent ⇒ the even spread.
     */
    readonly avoid?: {
      readonly obstacles: readonly (readonly [number, number])[];
      readonly clearanceMm: number;
    };
  },
): readonly HardwarePlacement[] {
  const pattern = params.countRule;
  if (!pattern) return placements;
  // Perforado = comprado: el patrón gobierna su herraje con SU identidad
  // (hardwareId → override de instancia → elección) y SU componente (rung
  // de excepción), ambos resueltos en el lookup.
  const hinge = pattern.hardwareId
    ? params.catalog.hardware.find((hw) => hw.id === pattern.hardwareId)
    : undefined;
  if (!hinge || !hinge.active) {
    return placements.filter((p) => !p.countRule); // sin identidad → sin patrón (ni demanda)
  }
  const policy = hingePolicyForDoor(
    params.catalog.constructionPolicy,
    pattern.componentId,
    hinge,
  );
  const count = resolveHingeCount(
    params.partLengthMm,
    params.partWidthMm,
    policy,
  );
  const fixedSameHardware = placements.some((p) => {
    if (p.countRule) return false;
    const resolved =
      p.hardwareId ||
      params.instanceOptionOverrides?.[p.optionRole ?? ''] ||
      params.choices?.[p.optionRole ?? ''] ||
      '';
    return resolved === hinge.id;
  });
  const nominal = expandHingeCountRulePositions(
    pattern.rule,
    params.partLengthMm,
    count.hinges,
  );
  const positions = params.avoid
    ? avoidHingeZoneYs(nominal, params.avoid.obstacles, params.avoid.clearanceMm).ys
    : nominal;
  return placements.flatMap((p) => {
    if (!p.countRule) return [p];
    if (fixedSameHardware || positions.length === 0) return []; // perforado = comprado: el fijo gana, el patrón no taladra
    return positions.map((y) => ({
      ...p,
      relativePosition: { ...p.relativePosition, yMm: y, yFormula: undefined },
    }));
  });
}

/**
 * #1714: the avoidance context of one door piece for drilling — the
 * obstacles behind it in its module's resolved parts plus the factory
 * clearance. Empty when the piece is not among the parts (nothing to avoid
 * is ever invented).
 */
export function countRuleAvoidForPart(
  partId: string,
  moduleParts: readonly ResolvedBoardPart[],
  catalog: Pick<Catalog, 'agregados' | 'constructionPolicy'>,
): { avoid?: { obstacles: [number, number][]; clearanceMm: number } } {
  const doorPart = moduleParts.find((p) => p.id === partId);
  if (!doorPart) return {};
  return {
    avoid: {
      obstacles: hingeAvoidObstaclesForDoor(doorPart, moduleParts, catalog.agregados ?? []),
      clearanceMm: doorHingeAvoidClearanceMm(catalog.constructionPolicy),
    },
  };
}

/**
 * Resolve real drilling data for a whole project. Pure: same inputs → same
 * output. Pieces whose hardware yields no placements keep the F074 fallback
 * (marked `fallbackUsed`) so downstream exports never lose their drilling.
 */
export function resolveProjectDrilling(
  params: ResolveProjectDrillingParams,
): ProjectDrillingResult {
  const { project, catalog, jointRules, generatedAt } = params;
  const { links } = generateCutRowsWithLinks(project, catalog);

  // Resolve each unique module ONCE (placements + derived joints are per
  // module template; identical copies share the same holes). F144: items with
  // customDims of the same module are distinct templates — the cache key
  // carries the dims signature so a "800 a medida" line never reuses the
  // holes of a preset line.
  const cacheKeyFor = (
    module: { readonly id: string },
    item: ProjectItem,
  ): string =>
    item.customDims
      ? `${module.id}|${item.customDims.widthMm}x${item.customDims.heightMm}x${item.customDims.depthMm}`
      : module.id;
  const derivedByKey = new Map<string, DerivedJointPlacement[]>();
  const partsByKey = new Map<string, readonly ResolvedBoardPart[]>();
  const moduleIdByKey = new Map<string, string>();
  const itemIdByKey = new Map<string, string>();
  const choicesByKey = new Map<string, ReturnType<typeof effectiveOptionChoices>>();
  // #1429 slice B: member-host projection per template (assemblies resolved
  // with the SAME dims the BOM resolved, mirroring the Go authoring input).
  const memberHostByKey = new Map<string, MemberHostDrillingResult>();
  const resolutionIssues: ProjectDrillingResolutionIssue[] = [];

  for (const item of project.items) {
    if (!(item.quantity > 0)) continue;
    const module = catalog.modules.find((m) => m.id === item.moduleId);
    if (!module) continue;
    const cacheKey = cacheKeyFor(module, item);
    if (partsByKey.has(cacheKey)) continue;

    const choices = effectiveOptionChoices(
      item.optionChoices,
      project.projectLevelChoices,
    );
    let parts: readonly ResolvedBoardPart[];
    try {
      parts = resolveBom(
        module,
        choices,
        catalog,
        item.measurePresetId,
        undefined,
        undefined,
        item.customDims,
      ).boardParts;
    } catch {
      // Primary cut rows may have resolved with a different BOM context. Keep
      // partial patterns for diagnostics, but never imply complete drilling.
      resolutionIssues.push({
        code: 'DRILLING_BOM_RESOLUTION_FAILED',
        message: 'No se pudo resolver el BOM secundario para las perforaciones del ítem del proyecto.',
        projectId: project.id,
        projectItemId: item.id,
        moduleId: module.id,
        stage: 'secondary-bom',
        blocking: true,
      });
      continue;
    }
    partsByKey.set(cacheKey, parts);
    moduleIdByKey.set(cacheKey, module.id);
    // Exact attribution for resolution issues: the FIRST item that resolved
    // this template owns it (same identity rule as the partId→module map).
    itemIdByKey.set(cacheKey, item.id);
    // #1046: role-based placements resolve holes through the effective
    // choices. Templates are first-wins per module (same identity rule as the
    // canonical piece codes — duplicated module lines share holes), so the
    // first item's effective choices govern the shared template.
    choicesByKey.set(cacheKey, choices);

    // #1429 slice B: members declaring an external host (hostPlacement) drill
    // that module board with their hardware's catalog profile — the TS mirror
    // of deriveMemberHostMachining. Dims follow the same chain the BOM used
    // (customDims → preset → module.externalDims → structure.externalDims).
    try {
      const structure = catalog.structures?.find((s) => s.id === module.structureId);
      const preset = resolveLineMeasurePreset(module, item.measurePresetId, item.customDims);
      const dims = item.customDims
        ? { width: item.customDims.widthMm, height: item.customDims.heightMm, depth: item.customDims.depthMm }
        : preset
          ? { width: preset.width, height: preset.height, depth: preset.depth }
          : module.externalDims
            ? { width: module.externalDims.width, height: module.externalDims.height, depth: module.externalDims.depth }
            : structure?.externalDims
              ? { width: structure.externalDims.width, height: structure.externalDims.height, depth: structure.externalDims.depth }
              : undefined;
      if (dims) {
        const detailed = resolveModuleAgregadoAssembliesDetailed(module, dims, catalog, {
          optionChoices: choices,
        });
        // #1429 slice B (review): a recipe that declares external hosts but
        // fails to resolve (definition_invalid, variant_not_found…) must not
        // mute the projection — surface its rejections once per template.
        // Accessory sub-assemblies (`-acc-`, #1504) are NOT surfaced: their
        // rejection leaves the PARENT bay resolved, so the member-host holes
        // of the drawer ARE projected — claiming otherwise would be false.
        const declaresHost = (agrId: string): boolean =>
          (catalog.agregados ?? [])
            .filter((a) => a.id === agrId)
            .some((a) => (a.rigidMembers ?? []).some((m) => (m.hostPlacement ?? '').trim() !== ''));
        for (const rej of detailed.rejections) {
          if (!declaresHost(rej.agregadoId)) continue;
          if (rej.assemblyInstanceId.includes('-acc-')) continue;
          resolutionIssues.push({
            code: 'DRILLING_MEMBER_HOST_UNRESOLVED',
            message: `el ensamble ${rej.assemblyInstanceId} (${rej.agregadoCode || rej.agregadoId}) no resolvió (${rej.reason})${rej.detail ? `: ${rej.detail}` : ''}; las perforaciones member-host de esa bahía no se proyectan.`,
            projectId: project.id,
            projectItemId: item.id,
            moduleId: module.id,
            stage: 'member-host',
            blocking: true,
          });
        }
        memberHostByKey.set(
          cacheKey,
          projectMemberHostDrilling({
            assemblies: detailed.assemblies,
            parts,
            hardwareCatalog: catalog.hardware,
          }),
        );
      } else {
        memberHostByKey.set(cacheKey, { holesByPartId: new Map(), issues: [] });
      }
    } catch {
      // The assemblies failed to resolve for this template: report it
      // fail-closed — the pieces keep their manual/derived drilling but the
      // member-host projection is NOT silently dropped.
      memberHostByKey.set(cacheKey, { holesByPartId: new Map(), issues: [] });
      resolutionIssues.push({
        code: 'DRILLING_MEMBER_HOST_UNRESOLVED',
        message: 'No se pudo resolver el ensamble del agregado para proyectar sus perforaciones member-host; revise la receta.',
        projectId: project.id,
        projectItemId: item.id,
        moduleId: module.id,
        stage: 'member-host',
        blocking: true,
      });
    }

    derivedByKey.set(
      cacheKey,
      deriveJointHardwarePlacements({
        parts: parts as readonly JointPart[],
        hardware: catalog.hardware,
        rules:
          jointRules ??
          catalog.structures?.find((s) => s.id === module.structureId)
            ?.jointDrillingRules,
        // #1218: the cup count rides the SAME demand policy the server
        // quotes with — factory overrides govern previews too.
        hingeDemandPolicy: catalog.constructionPolicy?.doorHingeDemand,
        // #1579: a hinge that declares its own table governs the cups of the
        // doors it hangs (the component exception still wins). Without a
        // table the factory source above stands: drilling is unchanged.
        hingeDemandPolicyForDoor: (door) => {
          const hinge = chosenBandHinge(catalog, choices);
          if (!hinge?.hingeDemand) return undefined;
          return hingePolicyForDoor(
            catalog.constructionPolicy,
            componentIdFromComposedPartId(door.id) ?? undefined,
            hinge,
          );
        },
      }),
    );
  }

  // Map partId → module for link joins (first module owning the part wins;
  // duplicated module lines share geometry so holes are identical).
  const keyByPartId = new Map<string, string>();
  for (const [key, parts] of partsByKey) {
    for (const part of parts) {
      if (!keyByPartId.has(part.id)) keyByPartId.set(part.id, key);
    }
  }

  const patterns: ResolvedPartDrilling[] = [];
  let totalHoles = 0;
  const reportedUnresolvedHosts = new Set<string>();
  const reportedMemberHostKeys = new Set<string>();
  for (const link of links) {
    const cacheKey = keyByPartId.get(link.partId);
    const moduleId = cacheKey ? moduleIdByKey.get(cacheKey) : undefined;
    const module = moduleId ? catalog.modules.find((m) => m.id === moduleId) : undefined;
    const instances = module
      ? instancesForModule(module, catalog.structures ?? [], module.components)
      : [];
    const structure = module?.structureId
      ? catalog.structures?.find((s) => s.id === module.structureId)
      : undefined;
    // F131: only evaluated when the secondary BOM resolved — a BOM failure
    // already reports its own blocking issue and must not double-report.
    const agregadoForPart: import('./projectDrilling').AgregadoPlacementLookup | undefined = cacheKey
      ? agregadoManualPlacementsForPart(
          link.partId,
          structure,
          module,
          catalog.agregados ?? [],
          choicesByKey.get(cacheKey),
          catalog,
        )
      : undefined;
    if (agregadoForPart?.unresolved && !reportedUnresolvedHosts.has(agregadoForPart.unresolved)) {
      reportedUnresolvedHosts.add(agregadoForPart.unresolved);
      resolutionIssues.push({
        code: 'DRILLING_AGREGADO_HOST_UNRESOLVED',
        message: `La pieza de agregado ${link.partId} no resolvió su componente anfitrión; sus perforaciones de herraje no se calculan. Verifique la receta del agregado y sus instancias en el módulo.`,
        projectId: project.id,
        projectItemId: cacheKey ? (itemIdByKey.get(cacheKey) ?? '') : '',
        moduleId: moduleId ?? '',
        stage: 'agregado-host',
        blocking: true,
      });
    }
    const manualForPart = expandAgregadoCountRulePlacements(
      [
        ...manualPlacementsForPart(instances, link.partId, {
          structure: structure?.components ?? [],
          module: module?.components ?? [],
        }),
        ...(agregadoForPart?.placements ?? []),
      ],
      {
        countRule: agregadoForPart?.countRule,
        instanceOptionOverrides: agregadoForPart?.instanceOptionOverrides,
        catalog,
        choices: cacheKey ? choicesByKey.get(cacheKey) : undefined,
        partLengthMm: link.part.lengthMm,
        partWidthMm: link.part.widthMm,
        ...(agregadoForPart?.countRule && cacheKey
          ? countRuleAvoidForPart(link.partId, partsByKey.get(cacheKey) ?? [], catalog)
          : {}),
      },
    );
    const derivedForPart = (cacheKey ? derivedByKey.get(cacheKey) ?? [] : []).filter(
      (p) => p.partId === link.partId,
    );

    const resolved = resolvePartDrilling({
      piece: link.part,
      placements: [...manualForPart, ...derivedForPart],
      hardwareCatalog: catalog.hardware,
      // #1046: role-based placements drill with the chosen catalog hardware.
      optionChoices: cacheKey ? choicesByKey.get(cacheKey) : undefined,
    });

    // #1429 slice B: declared external hosts report fail-closed ONCE per
    // template (missing board / profile / identity basis — mirror of the Go
    // derivation issues), and the projected holes join the piece with the
    // manual-placement dedupe: the owner's explicit authoring wins.
    const memberHost = cacheKey ? memberHostByKey.get(cacheKey) : undefined;
    if (cacheKey && memberHost && memberHost.issues.length > 0 && !reportedMemberHostKeys.has(cacheKey)) {
      reportedMemberHostKeys.add(cacheKey);
      for (const issue of memberHost.issues) {
        resolutionIssues.push({
          code: 'DRILLING_MEMBER_HOST_UNRESOLVED',
          message: issue.message,
          projectId: project.id,
          projectItemId: itemIdByKey.get(cacheKey) ?? '',
          moduleId: moduleId ?? '',
          stage: 'member-host',
          blocking: true,
        });
      }
    }
    const memberHostHoles = (cacheKey ? memberHost?.holesByPartId.get(link.partId) : undefined) ?? [];
    const addedHoles = memberHostHoles.filter((h) => !memberHostHoleIsEquivalent(h, resolved.holes));

    patterns.push({
      ...resolved,
      holes: [...resolved.holes, ...addedHoles],
      pieceCode: link.labelRef,
      moduleCode: link.moduleCode,
      partName: link.part.description,
    });
    totalHoles += resolved.holes.length + addedHoles.length;
  }

  const plain: readonly PartDrillingPattern[] = patterns.map((p) => ({
    pieceCode: p.pieceCode,
    moduleCode: p.moduleCode,
    partName: p.partName,
    lengthMm: p.lengthMm,
    widthMm: p.widthMm,
    materialName: p.materialName,
    holes: p.holes,
  }));

  return {
    patterns,
    resolutionIssues,
    links,
    data: {
      schema: 'muebles.drilling-data.v1',
      projectId: project.id,
      projectName: project.name,
      generatedAt: generatedAt ?? new Date().toISOString(),
      totalPiecesCount: plain.length,
      totalHolesCount: totalHoles,
      patterns: plain,
    },
  };
}
