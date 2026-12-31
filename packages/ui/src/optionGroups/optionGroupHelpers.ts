/**
 * Pure option-group UI helpers — member filtering + price-preview gate (no cost formulas).
 */

import type {
  Agregado,
  Component,
  ModuleAgregadoInstance,
  EdgeBand,
  Hardware,
  MaterialBoard,
  Module,
  ModuleBaseMode,
  OptionChoices,
  OptionGroup,
  OptionGroupKind,
  Structure,
} from '@granete/domain';
import {
  HINGE_DEMAND_ROLE,
  resolveEffectiveAgregadoId,
  PATAS_ROLE,
  ZOCLO_BOARD_ROLE,
  ZOCLO_STRIP_ROLE,
  isHardwareKitPart,
} from '@granete/domain';
import { filterActiveForPicker, normalizeCode } from '../catalogs/catalogHelpers';

/**
 * #1502 kit accesorio elegible: códigos de los grupos que declaran accesorios
 * para algún kit que la receta monta — el kit a nivel agregado o declarado por
 * CUALQUIER variante (la altura efectiva se elige después: el selector aparece
 * cuando el kit vinculado es alcanzable por la receta; las bahías cuyo kit no
 * declara el grupo simplemente no materializan accesorio).
 */
export function kitAccessoryGroupCodes(
  agr: Pick<Agregado, 'commercialKitHardwareId' | 'variantSets'>,
  catalogOptionGroups?: readonly OptionGroup[],
): string[] {
  if (!catalogOptionGroups || catalogOptionGroups.length === 0) return [];
  const kits = new Set<string>();
  const levelKit = (agr.commercialKitHardwareId ?? '').trim();
  if (levelKit) kits.add(levelKit);
  for (const vs of agr.variantSets ?? []) {
    for (const v of vs.variants ?? []) {
      const kit = (v.commercialKitHardwareId ?? '').trim();
      if (kit) kits.add(kit);
    }
  }
  if (kits.size === 0) return [];
  const codes: string[] = [];
  for (const og of catalogOptionGroups) {
    if (og.kind !== 'hardware') continue;
    const linked = (og.kitHardwareId ?? '').trim();
    if (linked && kits.has(linked)) codes.push(og.code);
  }
  return codes;
}

/**
 * Collect optionRoles from a module's component instances AND the component
 * instances of its referenced structure (when both catalogs are provided).
 * Modules no longer carry board parts, so roles come from components.
 * #1046: a placement por grupo (instance override with optionRole and no
 * concrete hardwareId) consumes the group's choice exactly like the export
 * validation does — the quote gate and the item picker must see the same
 * consumption, never less.
 */
function collectComponentRoles(
  componentInstances:
    | readonly {
        componentId: string;
        overrides?: {
          readonly hardwarePlacements?: readonly {
            readonly hardwareId?: string;
            readonly optionRole?: string;
          }[];
        };
      }[]
    | undefined,
  catalogComponents: readonly Component[] | undefined,
  out: Set<string>,
): void {
  if (!componentInstances) return;
  for (const inst of componentInstances) {
    // Static component roles need the catalog; placements por grupo do not —
    // the gate must see them even when catalogs were omitted (regression
    // guard: the old early-return hid hardware roles without catalogs).
    if (catalogComponents) {
      const comp = catalogComponents.find((c) => c.id === inst.componentId);
      if (comp) {
        for (const role of comp.optionRoles) {
          if (role.trim()) out.add(role.trim());
        }
      }
    }
    for (const placement of inst.overrides?.hardwarePlacements ?? []) {
      // Only a role-based placement consumes a group choice; a concrete
      // hardwareId never does.
      if (!placement.hardwareId && placement.optionRole?.trim()) {
        out.add(placement.optionRole.trim());
      }
    }
  }
}

/**
 * Collect optionRoles from hardwareLines, component instances and optionRole of Agregados.
 */
function collectAgregadoRoles(
  agregadoInstances:
    | readonly {
        readonly agregadoId: string;
        readonly optionRole?: string;
        readonly optionOverrides?: Readonly<Record<string, string>>;
      }[]
    | undefined,
  catalogAgregados: readonly Agregado[] | undefined,
  catalogComponents: readonly Component[] | undefined,
  out: Set<string>,
  // #1502: grupos declarados por los kits que la receta monta.
  catalogOptionGroups?: readonly OptionGroup[],
  // #1519 F2: las elecciones del mueble — el accesorio sigue la ELECCIÓN de
  // CAJÓN (misma regla que el motor: resolveEffectiveAgregadoID).
  optionChoices?: OptionChoices | null,
): void {
  if (!agregadoInstances || !catalogAgregados) return;
  for (const inst of agregadoInstances) {
    if (inst.optionRole?.trim()) {
      out.add(inst.optionRole.trim());
    }
    // #1519 F2: el accesorio sigue la ELECCIÓN de CAJÓN, no el agregado
    // default de la instancia (paridad con ResolveEffectiveAgregadoID —
    // la función lee sólo estos 3 campos; cast estructural seguro).
    const effectiveId = resolveEffectiveAgregadoId(
      inst as ModuleAgregadoInstance,
      optionChoices,
    );
    const agregado = catalogAgregados.find((a) => a.id === effectiveId);
    if (agregado) {
      if (agregado.hardwareLines) {
        for (const line of agregado.hardwareLines) {
          if (line.hardwareId) continue;
          if (line.optionRole?.trim()) out.add(line.optionRole.trim());
        }
      }
      for (const code of kitAccessoryGroupCodes(agregado, catalogOptionGroups)) {
        out.add(code);
      }
      collectComponentRoles(agregado.components, catalogComponents, out);
    }
  }
}

/**
 * #454: the groups of a furniture whose recipe the server withholds. The
 * server says which ones the fixed part asks for; the ones of a swappable
 * sub-assembly follow the pick, as with the recipe.
 */
export function withheldOptionRoles(
  module: Pick<Module, 'optionRoles' | 'agregadoChoices'>,
  catalogAgregados?: readonly Agregado[],
  optionChoices?: OptionChoices | null,
): string[] {
  const roles = new Set(module.optionRoles ?? []);
  for (const { optionRole, agregadoId } of module.agregadoChoices ?? []) {
    const picked = optionChoices?.[optionRole]?.trim() || agregadoId;
    for (const role of catalogAgregados?.find((a) => a.id === picked)?.optionRoles ?? []) {
      roles.add(role);
    }
  }
  return [...roles];
}

export type CatalogMember = {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly active: boolean;
};

export type PricePreviewGateResult =
  | { readonly ok: true; readonly missingGroups: readonly [] }
  | { readonly ok: false; readonly missingGroups: readonly string[] };

const KIND_LABELS: Record<OptionGroupKind, string> = {
  board: 'Tablero',
  hardware: 'Herraje',
  edge: 'Canto',
  agregado: 'Agregado',
};

export function optionGroupKindLabel(kind: OptionGroupKind): string {
  return KIND_LABELS[kind];
}

/**
 * OPT-02: members available for a group kind (active catalog items only by default).
 * #1436: kit design parts never list for hardware groups — the part is not
 * purchasable on its own, the whole kit travels (owner decision 10-31).
 * #1506: the exclusion is the shared `isHardwareKitPart` rule, not a local filter.
 */
export function membersForKind(
  kind: OptionGroupKind,
  catalogs: {
    readonly materials: readonly MaterialBoard[];
    readonly edges: readonly EdgeBand[];
    readonly hardware: readonly Hardware[];
    readonly agregados?: readonly Agregado[];
  },
  options?: { readonly includeInactive?: boolean },
): CatalogMember[] {
  const source: readonly CatalogMember[] =
    kind === 'board'
      ? catalogs.materials
      : kind === 'hardware'
        ? catalogs.hardware.filter((h) => !isHardwareKitPart(h))
        : kind === 'agregado'
          ? (catalogs.agregados ?? []).map((a) => ({
              id: a.id,
              code: a.code,
              name: a.name,
              active: a.active !== false,
            }))
          : catalogs.edges;
  return filterActiveForPicker(source, options).map((item) => ({
    id: item.id,
    code: item.code,
    name: item.name,
    active: item.active,
  }));
}

/** Keep only optionIds that still exist among candidates of the current kind. */
export function filterOptionIdsByMembers(
  optionIds: readonly string[],
  members: readonly CatalogMember[],
): string[] {
  const allowed = new Set(members.map((m) => m.id));
  return optionIds.filter((id) => allowed.has(id));
}

export function findOptionGroupCodeConflict(
  code: string,
  groups: readonly OptionGroup[],
  excludeId?: string,
): OptionGroup | undefined {
  const normalized = normalizeCode(code);
  if (!normalized) return undefined;
  return groups.find(
    (g) => g.id !== excludeId && normalizeCode(g.code) === normalized,
  );
}

export function validateOptionGroupCode(
  code: string,
  groups: readonly OptionGroup[],
  excludeId?: string,
): string | null {
  const trimmed = code.trim();
  if (!trimmed) {
    return 'El código es obligatorio.';
  }
  const conflict = findOptionGroupCodeConflict(trimmed, groups, excludeId);
  if (conflict) {
    return `Ya existe un grupo con el código "${conflict.code}".`;
  }
  return null;
}

/**
 * OPT-05: required option groups without a non-empty choice block price preview.
 * Pure gate — does not compute costs.
 */
export function canShowPricePreview(
  requiredGroupCodes: readonly string[],
  optionChoices: OptionChoices,
): PricePreviewGateResult {
  const missing = requiredGroupCodes.filter((code) => {
    const choice = optionChoices[code];
    return choice === undefined || choice.trim() === '';
  });
  if (missing.length === 0) {
    return { ok: true, missingGroups: [] };
  }
  return { ok: false, missingGroups: missing };
}

/** Module shape the role collectors read (hardware, components, base mode). */
export type ModuleLikeForRoles = Pick<Module, 'recipeWithheld' | 'optionRoles' | 'agregadoChoices'> & {
  readonly hardwareLines: readonly {
    readonly optionRole: string;
    readonly hardwareId?: string;
  }[];
  readonly components?: readonly {
    readonly componentId: string;
    /** #1078: authored placement drives the door presence check. */
    readonly placementOverride?: string;
    readonly overrides?: {
      readonly hardwarePlacements?: readonly {
        readonly hardwareId?: string;
        readonly optionRole?: string;
      }[];
    };
  }[];
  readonly structureId?: string;
  readonly agregados?: readonly { readonly agregadoId: string }[];
  readonly baseMode?: ModuleBaseMode;
};

/**
 * Codes of groups that are `required` and appear as an optionRole used by the
 * module — via hardware lines without a fixed hardwareId, or via the optionRoles
 * of the module's component instances and its referenced structure's components.
 * Modules no longer carry board parts directly.
 */
export function requiredGroupCodesForModule(
  module: ModuleLikeForRoles,
  optionGroups: readonly OptionGroup[],
  catalogComponents?: readonly Component[],
  catalogStructures?: readonly Structure[],
  catalogAgregados?: readonly Agregado[],
  // #1502: grupos de accesorios declarados por los kits de los agregados.
  catalogOptionGroups?: readonly OptionGroup[],
  // #1519 F2: elecciones del mueble — los accesorios siguen la elección de
  // CAJÓN (paridad con el motor).
  optionChoices?: OptionChoices | null,
  // #1627: herrajes del catálogo para saber qué opciones de insertos están
  // activas (el motor sólo monta activas). Ausente = se cuentan todas.
  catalogHardware?: readonly { readonly id: string; readonly active?: boolean }[],
): string[] {
  const usedRoles = collectUsedOptionRoles(
    module,
    catalogComponents,
    catalogStructures,
    catalogAgregados,
    catalogOptionGroups,
    optionChoices,
  );

  // Un grupo de insertos vinculado a un juego (kitHardwareId) no bloquea
  // mientras el motor pueda montar su default: sin elección monta la primera
  // opción ACTIVA (effectiveAccessoryChoice). Sigue exigible el requerido sin
  // opciones activas y el que declara default «ninguno» (#1627) — el motor
  // los rechaza visibles hasta que el mueble elija.
  const hasActiveOption = (g: OptionGroup): boolean =>
    catalogHardware
      ? g.optionIds.some((id) => catalogHardware.some((h) => h.id === id && h.active !== false))
      : g.optionIds.length > 0;
  const mountsDefault = (g: OptionGroup): boolean =>
    Boolean(g.kitHardwareId) && g.defaultChoice !== 'none' && hasActiveOption(g);
  const required = optionGroups
    .filter((g) => g.required && usedRoles.has(g.code) && !mountsDefault(g))
    .map((g) => g.code);

  return [...new Set(required)];
}

/**
 * F087 / pre-demo audit P0-2b: a plinth_board module consumes a ZOCLO board
 * choice even when no component declares the role — the engine synthesizes
 * the ZOCLO-AUTO part. The engine falls back to the FRENTE choice when ZOCLO
 * is unset, so the line resolves with either; without both the quote accepts
 * (and exports) explode with ResolutionError. This tells the UI when the
 * zoclo still needs a choice the same way the engine sees it.
 */
export function plinthZocloNeedsChoice(
  module: Pick<ModuleLikeForRoles, 'baseMode'>,
  effectiveChoices: Readonly<Record<string, string | undefined>>,
): boolean {
  if (module.baseMode !== 'plinth_board') return false;
  return (
    !effectiveChoices[ZOCLO_BOARD_ROLE]?.trim() &&
    !effectiveChoices['FRENTE']?.trim()
  );
}

function collectUsedOptionRoles(
  module: ModuleLikeForRoles,
  catalogComponents?: readonly Component[],
  catalogStructures?: readonly Structure[],
  catalogAgregados?: readonly Agregado[],
  catalogOptionGroups?: readonly OptionGroup[],
  optionChoices?: OptionChoices | null,
): Set<string> {
  const usedRoles = new Set<string>(
    module.recipeWithheld ? withheldOptionRoles(module, catalogAgregados, optionChoices) : [],
  );
  for (const line of module.hardwareLines ?? []) {
    if (line.hardwareId) continue;
    if (line.optionRole?.trim()) usedRoles.add(line.optionRole.trim());
  }
  collectComponentRoles(module.components, catalogComponents, usedRoles);
  collectAgregadoRoles(module.agregados, catalogAgregados, catalogComponents, usedRoles, catalogOptionGroups, optionChoices);
  if (module.structureId && catalogStructures) {
    const structure = catalogStructures.find((s) => s.id === module.structureId);
    collectComponentRoles(structure?.components, catalogComponents, usedRoles);
    collectAgregadoRoles(
      (structure as any)?.agregados,
      catalogAgregados,
      catalogComponents,
      usedRoles,
      catalogOptionGroups,
      optionChoices,
    );
  }
  // F087 — the base treatment consumes a role even when its part/line is
  // synthesized by the engine (no manual component / hardware line).
  if (module.baseMode === 'plinth_board') usedRoles.add(ZOCLO_BOARD_ROLE);
  if (module.baseMode === 'plinth_strip') usedRoles.add(ZOCLO_STRIP_ROLE);
  if (module.baseMode === 'legs') usedRoles.add(PATAS_ROLE);
  // #1078 — a module with a placed door buys hinges by height band even when
  // no bulk line authors them anymore: the band consumes the group's choice
  // at quote time exactly like a placement does, so the gate (and the item
  // picker) must see the group. An instance placement needs no catalog (same
  // regression guard as the placement roles above).
  if (moduleHasPlacedDoor(module, catalogStructures, catalogComponents)) {
    usedRoles.add(HINGE_DEMAND_ROLE);
  }
  return usedRoles;
}

/**
 * #1078: does any component instance (module or its referenced structure)
 * place a door? The instance placement wins; without one the component's own
 * placement decides (#1983), exactly like the engine places the piece.
 */
export function moduleHasPlacedDoor(
  module: Pick<ModuleLikeForRoles, 'components' | 'structureId'>,
  catalogStructures?: readonly Structure[],
  catalogComponents?: readonly Component[],
): boolean {
  const isDoor = (instance: {
    readonly componentId: string;
    readonly placementOverride?: string;
  }): boolean => {
    const placement =
      instance.placementOverride?.trim() ||
      catalogComponents?.find((c) => c.id === instance.componentId)?.placement;
    return placement === 'puerta';
  };
  if (module.components?.some(isDoor)) return true;
  if (!module.structureId) return false;
  const structure = catalogStructures?.find((s) => s.id === module.structureId);
  return structure?.components?.some(isDoor) ?? false;
}

/**
 * F087 — groups the item picker offers for a module: every group whose code is
 * a used role, required OR optional. Optional groups (ZOCLO material, purchased
 * profile finishes, legs) render with an inherit/default empty option; the
 * price gate still only demands the required ones.
 */
export function selectableGroupCodesForModule(
  module: Parameters<typeof requiredGroupCodesForModule>[0],
  optionGroups: readonly OptionGroup[],
  catalogComponents?: readonly Component[],
  catalogStructures?: readonly Structure[],
  catalogAgregados?: readonly Agregado[],
  // #1502: grupos de accesorios declarados por los kits de los agregados.
  catalogOptionGroups?: readonly OptionGroup[],
  // #1519 F2: elecciones del mueble (el accesorio sigue la elección de CAJÓN).
  optionChoices?: OptionChoices | null,
): string[] {
  const usedRoles = collectUsedOptionRoles(
    module,
    catalogComponents,
    catalogStructures,
    catalogAgregados,
    catalogOptionGroups,
    optionChoices,
  );
  return optionGroups
    .filter((g) => usedRoles.has(g.code))
    .map((g) => g.code);
}

export const SEED_OPTION_GROUP_CODES = [
  'INTERIOR',
  'FRENTE',
  'BISAGRA',
  'CORREDERA',
] as const;
