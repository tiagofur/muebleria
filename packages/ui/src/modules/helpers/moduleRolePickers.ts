/**
 * Role discoverers and option group pickers for modules.
 */

import type {
  Agregado,
  Component,
  Module,
  ModuleBaseMode,
  OptionGroup,
  OptionGroupKind,
  Structure,
} from '@granete/domain';
import {
  HINGE_DEMAND_ROLE,
  PATAS_ROLE,
  ZOCLO_BOARD_ROLE,
  ZOCLO_STRIP_ROLE,
} from '@granete/domain';
import { kitAccessoryGroupCodes, moduleHasPlacedDoor, withheldOptionRoles } from '../../optionGroups/optionGroupHelpers';

export type ModuleRolesSource = Pick<Module, 'recipeWithheld' | 'optionRoles' | 'agregadoChoices'> & {
  readonly components?: readonly {
    readonly componentId: string;
    /** #1700: authored placement drives the door presence check. */
    readonly placementOverride?: string;
  }[];
  readonly structureId?: string;
  readonly agregados?: readonly {
    readonly agregadoId: string;
    readonly optionRole?: string;
  }[];
  readonly hardwareLines?: readonly {
    readonly optionRole: string;
    readonly hardwareId?: string;
  }[];
  readonly baseMode?: ModuleBaseMode;
};

export function optionGroupsForBoardParts(
  groups: readonly OptionGroup[],
): OptionGroup[] {
  return groups.filter((g) => g.kind === 'board' || g.kind === 'edge');
}

export function optionGroupsForHardware(
  groups: readonly OptionGroup[],
): OptionGroup[] {
  return groups.filter((g) => g.kind === 'hardware');
}

export function optionGroupsByKind(
  groups: readonly OptionGroup[],
  kind: OptionGroupKind,
): OptionGroup[] {
  return groups.filter((g) => g.kind === kind);
}

export function usedOptionRolesForModule(
  module: ModuleRolesSource,
  catalogComponents?: readonly Component[],
  catalogStructures?: readonly Structure[],
  catalogAgregados?: readonly Agregado[],
  // #1502: grupos de accesorios declarados por los kits que los agregados montan.
  catalogOptionGroups?: readonly OptionGroup[],
): Set<string> {
  const usedRoles = new Set<string>(
    module.recipeWithheld ? withheldOptionRoles(module, catalogAgregados) : [],
  );

  const addComponentRoles = (componentId: string) => {
    if (!catalogComponents) return;
    const comp = catalogComponents.find((c) => c.id === componentId);
    if (comp) {
      for (const role of comp.optionRoles) {
        if (role.trim()) usedRoles.add(role.trim());
      }
    }
  };

  const addAgregadoRoles = (agregadoId: string) => {
    if (!catalogAgregados) return;
    const agr = catalogAgregados.find((a) => a.id === agregadoId);
    if (!agr) return;
    for (const cInst of agr.components ?? []) {
      addComponentRoles(cInst.componentId);
    }
    for (const hLine of agr.hardwareLines ?? []) {
      if (!hLine.hardwareId && hLine.optionRole?.trim()) {
        usedRoles.add(hLine.optionRole.trim());
      }
    }
    // #1502: grupos con kit_hardware_id declarado por los kits de la receta —
    // la elección de accesorio viaja por optionChoices como cualquier grupo.
    for (const code of kitAccessoryGroupCodes(agr, catalogOptionGroups)) {
      usedRoles.add(code);
    }
  };

  for (const line of module.hardwareLines ?? []) {
    if (line.hardwareId) continue;
    if (line.optionRole?.trim()) usedRoles.add(line.optionRole.trim());
  }
  if (module.components) {
    for (const inst of module.components) {
      addComponentRoles(inst.componentId);
    }
  }
  if (module.agregados) {
    for (const agrInst of module.agregados) {
      if (agrInst.optionRole?.trim()) {
        usedRoles.add(agrInst.optionRole.trim());
      }
      addAgregadoRoles(agrInst.agregadoId);
    }
  }
  if (module.structureId && catalogStructures) {
    const structure = catalogStructures.find((s) => s.id === module.structureId);
    if (structure) {
      for (const inst of structure.components ?? []) {
        addComponentRoles(inst.componentId);
      }
      for (const agrInst of structure.agregados ?? []) {
        if (agrInst.optionRole?.trim()) {
          usedRoles.add(agrInst.optionRole.trim());
        }
        addAgregadoRoles(agrInst.agregadoId);
      }
    }
  }
  if (module.baseMode === 'plinth_board') usedRoles.add(ZOCLO_BOARD_ROLE);
  if (module.baseMode === 'plinth_strip') usedRoles.add(ZOCLO_STRIP_ROLE);
  if (module.baseMode === 'legs') usedRoles.add(PATAS_ROLE);
  // #1700 — same condition as the option gate (#1078): a module with a placed
  // door consumes the hinge group, so the preview defaults must pick it too or
  // the cost preview is born blocked with «faltan grupos: Bisagras».
  if (moduleHasPlacedDoor(module, catalogStructures, catalogComponents)) {
    usedRoles.add(HINGE_DEMAND_ROLE);
  }
  return usedRoles;
}

export function defaultOptionChoicesForModule(
  module: ModuleRolesSource,
  optionGroups: readonly OptionGroup[],
  catalogComponents?: readonly Component[],
  catalogStructures?: readonly Structure[],
  catalogAgregados?: readonly Agregado[],
  // #1502: grupos de accesorios declarados por los kits de los agregados.
  catalogOptionGroups?: readonly OptionGroup[],
): Record<string, string> {
  const usedRoles = usedOptionRolesForModule(
    module,
    catalogComponents,
    catalogStructures,
    catalogAgregados,
    catalogOptionGroups,
  );

  const choices: Record<string, string> = {};
  for (const group of optionGroups) {
    if (!usedRoles.has(group.code)) continue;
    // #1502: los accesorios de kit NO tienen default — la elección es
    // explícita (opcional sin elección = nada; requerido sin elección =
    // rechazo visible, nunca un accesorio silencioso).
    if (group.kitHardwareId) continue;
    const first = group.optionIds[0];
    if (first) {
      choices[group.code] = first;
    }
  }
  return choices;
}

export type BoardFinishPickerOption = {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly previewColor?: string;
  readonly grainDefault: boolean;
};

export type BoardFinishPickerGroup = {
  readonly code: string;
  readonly name: string;
  readonly options: readonly BoardFinishPickerOption[];
};

export function boardFinishPickerGroupsForModule(
  module: ModuleRolesSource,
  optionGroups: readonly OptionGroup[],
  materials: readonly {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly previewColor?: string;
    readonly grainDefault: boolean;
    readonly active?: boolean;
  }[],
  catalogComponents?: readonly Component[],
  catalogStructures?: readonly Structure[],
  catalogAgregados?: readonly Agregado[],
  // #1502: grupos de accesorios declarados por los kits de los agregados.
  catalogOptionGroups?: readonly OptionGroup[],
): BoardFinishPickerGroup[] {
  const usedRoles = usedOptionRolesForModule(
    module,
    catalogComponents,
    catalogStructures,
    catalogAgregados,
    catalogOptionGroups,
  );
  const byId = new Map(materials.map((m) => [m.id, m]));
  const result: BoardFinishPickerGroup[] = [];

  for (const group of optionGroups) {
    if (group.kind !== 'board') continue;
    if (!usedRoles.has(group.code)) continue;
    const options: BoardFinishPickerOption[] = [];
    for (const id of group.optionIds) {
      const mat = byId.get(id);
      if (!mat) continue;
      if (mat.active === false) continue;
      options.push({
        id: mat.id,
        code: mat.code,
        name: mat.name,
        previewColor: mat.previewColor,
        grainDefault: mat.grainDefault,
      });
    }
    if (options.length === 0) continue;
    result.push({
      code: group.code,
      name: group.name,
      options,
    });
  }
  return result;
}
