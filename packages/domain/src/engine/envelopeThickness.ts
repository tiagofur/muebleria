import { materialBindingRole } from '../materialRole';
import { resolveBoardOptionChoiceId } from '../plinth';
import type { Catalog, Component, OptionChoices, Structure } from '../types';

/** Thickness of a component board: its selected material, else its own geometry. */
export function getComponentThickness(
  component: Component,
  optionChoices: OptionChoices,
  catalog: Partial<Pick<Catalog, 'materials'>>,
): number {
  // #403 / MT-2: single canonical binding role — multiple distinct roles are
  // ambiguous and fail loudly instead of silently honoring only the first.
  const role = materialBindingRole(component);
  const choiceId = resolveBoardOptionChoiceId(role, optionChoices);
  if (choiceId) {
    const materials = catalog.materials ?? [];
    const material = materials.find((m) => m.id === choiceId);
    if (material) {
      return material.thicknessMm;
    }
  }
  return component.geometry.kind === 'rectangular_board'
    ? component.geometry.thicknessMm
    : 18;
}

/**
 * Thickness T an agregado envelope sees (#1852): the box has no board of its
 * own, so `PW-2*T` means the furniture body — the effective thickness of the
 * structure's first side panel. LEGACY_ENVELOPE_THICKNESS_MM stays only for a
 * furniture without side panels. Mirrors Go envelopeThicknessMm.
 */
export const LEGACY_ENVELOPE_THICKNESS_MM = 18;

export function envelopeThicknessMm(
  structure: Pick<Structure, 'components'>,
  optionChoices: OptionChoices,
  catalog: Partial<Pick<Catalog, 'components' | 'materials'>>,
): number {
  for (const instance of structure.components ?? []) {
    const component = catalog.components?.find((c) => c.id === instance.componentId);
    if (!component) continue;
    const placement = instance.placementOverride?.trim() || component.placement;
    if (placement !== 'lateral_izquierdo' && placement !== 'lateral_derecho') continue;
    const thickness = getComponentThickness(component, optionChoices, catalog);
    if (thickness > 0) return thickness;
  }
  return LEGACY_ENVELOPE_THICKNESS_MM;
}
