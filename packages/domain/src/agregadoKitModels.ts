/**
 * #1435: ofrecer otros modelos de juego en un agregado, para elegirlos mueble
 * por mueble.
 *
 * No agrega ninguna regla al motor: arma con una sola acción lo que ya resuelve
 * la elección de agregado por grupo (#1472). Cada modelo es una copia del
 * agregado que monta otro juego, y las colocaciones que lo usan pasan a elegir
 * dentro de un grupo de tipo `agregado`. Sin elección, el mueble conserva el
 * agregado original (`resolveEffectiveAgregadoId`).
 */

import { declaresVariantKit, drawerCommercialKit } from './drawerKit';
import { suggestDuplicateCode, duplicateAgregado } from './duplicate';
import {
  accessoryKitMemberHardwareIds,
  agregadoKitHardwareIds,
  ensureAgregadoKitParts,
} from './hardwareKit';
import { bumpStructureRevision } from './structures/versioning';
import type {
  Agregado,
  Catalog,
  Hardware,
  Module,
  ModuleAgregadoInstance,
  OptionGroup,
  Structure,
} from './types';

const MAX_CODE_LENGTH = 50;

/** Lo que hace falta del catálogo para decidir qué se puede ofrecer. */
export type AgregadoKitModelsCatalog = Pick<
  Catalog,
  'modules' | 'structures' | 'optionGroups' | 'agregados' | 'hardware' | 'components'
>;

/** Por qué un agregado no puede ofrecer otros juegos (undefined = sí puede). */
export type AgregadoKitModelsBlocker = 'no_kit' | 'has_variants';

export function agregadoKitModelsBlocker(
  agregado: Agregado,
): AgregadoKitModelsBlocker | undefined {
  // Las variantes (alturas, largos) apuntan a herrajes del juego original: el
  // reemplazo del juego no las puede adivinar.
  if ((agregado.variantSets ?? []).length > 0) return 'has_variants';
  if (!agregado.commercialKitHardwareId?.trim()) return 'no_kit';
  return undefined;
}

function placesAgregado(
  instances: readonly ModuleAgregadoInstance[] | undefined,
  agregadoId: string,
): boolean {
  return (instances ?? []).some((i) => i.agregadoId === agregadoId);
}

function ownGroupCodeOf(agregado: Agregado): string {
  return `MODELO-${agregado.code}`.slice(0, MAX_CODE_LENGTH);
}

/** ¿Hay colocaciones del agregado que todavía no eligen dentro de un grupo? */
function hasPlacementWithoutGroup(
  catalog: Pick<Catalog, 'modules' | 'structures'>,
  agregadoId: string,
): boolean {
  return [...(catalog.structures ?? []), ...catalog.modules].some((owner) =>
    (owner.agregados ?? []).some((i) => i.agregadoId === agregadoId && !i.optionRole?.trim()),
  );
}

/** Muebles que montan el agregado, directo o a través de su estructura. */
export function modulesPlacingAgregado(
  catalog: Pick<Catalog, 'modules' | 'structures'>,
  agregadoId: string,
): Module[] {
  const structureIds = new Set(
    (catalog.structures ?? [])
      .filter((s) => placesAgregado(s.agregados, agregadoId))
      .map((s) => s.id),
  );
  return catalog.modules.filter(
    (m) =>
      placesAgregado(m.agregados, agregadoId) ||
      (m.structureId !== undefined && structureIds.has(m.structureId)),
  );
}

/**
 * ¿La cotización ya cobra el juego de este agregado? Un cajón cobra siempre el
 * suyo (#1969) y las variantes con juego, el de la variante; los demás, sólo
 * si su receta lo lista o lo coloca.
 */
export function agregadoChargesKit(
  agregado: Agregado,
  catalog: Pick<Catalog, 'components' | 'hardware'>,
): boolean {
  const kitId = agregado.commercialKitHardwareId?.trim();
  if (!kitId) return false;
  return (
    declaresVariantKit(agregado) ||
    drawerCommercialKit(agregado, catalog) !== undefined ||
    (agregado.hardwareLines ?? []).some((l) => l.hardwareId === kitId) ||
    (agregado.components ?? []).some((c) =>
      (c.overrides?.hardwarePlacements ?? []).some((p) => p.hardwareId === kitId),
    )
  );
}

function agregadoGroupsFor(catalog: AgregadoKitModelsCatalog, agregado: Agregado): OptionGroup[] {
  const groups = catalog.optionGroups.filter((g) => g.kind === 'agregado');
  const roles = new Set<string>();
  for (const owner of [...(catalog.structures ?? []), ...catalog.modules]) {
    for (const inst of owner.agregados ?? []) {
      const role = inst.optionRole?.trim();
      if (inst.agregadoId === agregado.id && role) roles.add(role);
    }
  }
  return groups.filter((g) => roles.has(g.code) || g.optionIds.includes(agregado.id));
}

/**
 * Juegos que se pueden ofrecer: comerciales, activos, que no sean insertos de
 * otro juego y que el agregado todavía no ofrezca.
 */
export function agregadoKitModelCandidates(
  catalog: AgregadoKitModelsCatalog,
  agregado: Agregado,
): Hardware[] {
  const taken = new Set(agregadoKitHardwareIds(agregado));
  const byId = new Map((catalog.agregados ?? []).map((a) => [a.id, a] as const));
  for (const group of agregadoGroupsFor(catalog, agregado)) {
    for (const id of group.optionIds) {
      const offered = byId.get(id);
      for (const kitId of offered ? agregadoKitHardwareIds(offered) : []) taken.add(kitId);
    }
  }
  const accessories = new Set(
    catalog.optionGroups
      .filter((g) => g.kind === 'hardware' && g.kitHardwareId?.trim())
      .flatMap((g) => g.optionIds),
  );
  return catalog.hardware.filter(
    (h) =>
      h.active &&
      h.unit === 'set' &&
      !h.kitHardwareId?.trim() &&
      !taken.has(h.id) &&
      !accessories.has(h.id),
  );
}

/** Modelos que el agregado ya ofrece (sin contarse a sí mismo). */
export function offeredAgregadoKitModels(
  catalog: AgregadoKitModelsCatalog,
  agregado: Agregado,
): { readonly models: readonly Agregado[]; readonly pendingPlacements: boolean } {
  const groups = agregadoGroupsFor(catalog, agregado);
  const ids = new Set(groups.flatMap((g) => g.optionIds));
  return {
    models: (catalog.agregados ?? []).filter((a) => a.id !== agregado.id && ids.has(a.id)),
    pendingPlacements:
      groups.some((g) => g.code === ownGroupCodeOf(agregado)) &&
      hasPlacementWithoutGroup(catalog, agregado.id),
  };
}

function uniqueCode(base: string, taken: string[]): string {
  const fits = base.slice(0, MAX_CODE_LENGTH);
  const used = new Set(taken.map((c) => c.trim().toLowerCase()));
  const code = used.has(fits.toLowerCase())
    ? suggestDuplicateCode(fits.slice(0, MAX_CODE_LENGTH - 8), taken)
    : fits;
  taken.push(code);
  return code;
}

function withKit(
  source: Agregado,
  kit: Hardware,
  catalog: Catalog,
  identity: { readonly id: string; readonly code: string },
  newId: () => string,
): Agregado {
  const originalKitId = source.commercialKitHardwareId!.trim();
  const kitByHardware = new Map(
    catalog.hardware.map((h) => [h.id, h.kitHardwareId?.trim() ?? ''] as const),
  );
  const copy = duplicateAgregado(source, {
    newId: identity.id,
    newCode: identity.code,
    nextNestedId: newId,
  });
  const base = {
    ...copy,
    name: `${source.name} · ${kit.name}`,
    commercialKitHardwareId: kit.id,
    hardwareLines: copy.hardwareLines?.map((l) =>
      l.hardwareId === originalKitId ? { ...l, hardwareId: kit.id } : l,
    ),
    components: copy.components?.map((c) =>
      c.overrides?.hardwarePlacements
        ? {
            ...c,
            overrides: {
              ...c.overrides,
              hardwarePlacements: c.overrides.hardwarePlacements.map((p) =>
                p.hardwareId === originalKitId ? { ...p, hardwareId: kit.id } : p,
              ),
            },
          }
        : c,
    ),
    // Las partes del juego original se van con él; los herrajes sueltos quedan.
    rigidMembers: (copy.rigidMembers ?? []).filter((m) => {
      const hardwareId = m.source.fixed?.hardwareId ?? '';
      return hardwareId !== originalKitId && !kitByHardware.get(hardwareId);
    }),
  };
  const parts = catalog.hardware.filter((h) => h.active && h.kitHardwareId?.trim() === kit.id);
  return ensureAgregadoKitParts(
    base,
    parts,
    accessoryKitMemberHardwareIds(catalog.hardware, catalog.optionGroups, kit.id),
  ) as Agregado;
}

export interface OfferAgregadoKitModelsRequest {
  readonly agregadoId: string;
  readonly kitIds: readonly string[];
  /**
   * Cobrar el juego de cada modelo (y el del original) una vez por agregado.
   * Sin efecto cuando la receta ya lo cobra.
   */
  readonly chargeKit: boolean;
}

/**
 * Devuelve el catálogo con los modelos ofrecidos. Lanza un error en español si
 * el pedido no se puede cumplir; nunca aplica una parte.
 */
export function offerAgregadoKitModels(
  catalog: Catalog,
  req: OfferAgregadoKitModelsRequest,
  newId: () => string,
): Catalog {
  const agregados = catalog.agregados ?? [];
  const source = agregados.find((a) => a.id === req.agregadoId);
  if (!source) throw new Error('El agregado ya no existe. Recargá el catálogo.');
  const blocker = agregadoKitModelsBlocker(source);
  if (blocker === 'no_kit') throw new Error('Este agregado no tiene un juego comercial.');
  if (blocker) throw new Error('Este agregado elige su herraje por medida y no admite otros juegos.');

  const candidates = new Map(
    agregadoKitModelCandidates(catalog, source).map((h) => [h.id, h] as const),
  );
  const kits = [...new Set(req.kitIds)].map((id) => {
    const kit = candidates.get(id);
    if (!kit) throw new Error('Uno de los juegos ya no está disponible. Recargá el catálogo.');
    return kit;
  });
  const charged = (agregado: Agregado, chargeKit = req.chargeKit): Agregado =>
    chargeKit && !agregadoKitModelsBlocker(agregado) && !agregadoChargesKit(agregado, catalog)
      ? {
          ...agregado,
          hardwareLines: [
            ...(agregado.hardwareLines ?? []),
            {
              id: newId(),
              quantity: 1,
              optionRole: 'FIXED',
              hardwareId: agregado.commercialKitHardwareId!.trim(),
            },
          ],
        }
      : agregado;
  const original = charged(source);

  const agregadoCodes = agregados.map((a) => a.code);
  // Si el original cobra su juego, cada modelo cobra el suyo.
  const chargesKit = agregadoChargesKit(original, catalog);
  const models = kits.map((kit) =>
    charged(
      withKit(
        original,
        kit,
        catalog,
        { id: newId(), code: uniqueCode(`${source.code}-${kit.code}`, agregadoCodes) },
        newId,
      ),
      chargesKit,
    ),
  );
  const modelIds = models.map((m) => m.id);

  const existing = agregadoGroupsFor(catalog, source);
  const existingIds = new Set(existing.map((g) => g.id));
  const hasRolelessPlacement = hasPlacementWithoutGroup(catalog, source.id);
  // Una colocación sin grupo recibe uno PROPIO de este agregado. Sumarla a un
  // grupo compartido le aplicaría lo que las obras ya eligieron en ese grupo.
  const ownGroupCode = ownGroupCodeOf(source);
  const ownGroup = existing.find((g) => g.code === ownGroupCode);
  // Sin juegos nuevos sólo queda sumar colocaciones a los modelos ya ofrecidos.
  if (kits.length === 0 && !(ownGroup && hasRolelessPlacement)) {
    throw new Error('Elegí al menos un juego.');
  }
  // Los modelos ofrecidos antes desde aquí cobran igual que los nuevos.
  const siblingIds = new Set(ownGroup?.optionIds ?? []);
  const createsGroup = !ownGroup && (hasRolelessPlacement || existing.length === 0);
  const role = ownGroup
    ? ownGroup.code
    : createsGroup
      ? uniqueCode(ownGroupCode, catalog.optionGroups.map((g) => g.code))
      : undefined;

  const liveIds = new Set(agregados.map((a) => a.id));
  const optionGroups: OptionGroup[] = catalog.optionGroups.map((g) =>
    existingIds.has(g.id)
      ? {
          ...g,
          optionIds: [
            ...new Set([...g.optionIds.filter((id) => liveIds.has(id)), source.id, ...modelIds]),
          ],
        }
      : g,
  );
  if (createsGroup) {
    optionGroups.push({
      id: newId(),
      code: role!,
      name: `Modelo de ${source.name}`,
      kind: 'agregado',
      required: false,
      optionIds: [source.id, ...modelIds],
    });
  }

  const withRole = (
    instances: readonly ModuleAgregadoInstance[] | undefined,
  ): readonly ModuleAgregadoInstance[] | undefined =>
    role && (instances ?? []).some((i) => i.agregadoId === source.id && !i.optionRole?.trim())
      ? instances!.map((i) =>
          i.agregadoId === source.id && !i.optionRole?.trim() ? { ...i, optionRole: role } : i,
        )
      : instances;

  return {
    ...catalog,
    agregados: [
      ...agregados.map((a) =>
        a.id === source.id ? original : siblingIds.has(a.id) ? charged(a) : a,
      ),
      ...models,
    ],
    optionGroups,
    structures: (catalog.structures ?? []).map((s): Structure => {
      const next = withRole(s.agregados);
      return next === s.agregados
        ? s
        : bumpStructureRevision(s, { ...s, agregados: next }).structure;
    }),
    modules: catalog.modules.map((m): Module => {
      const next = withRole(m.agregados);
      return next === m.agregados ? m : { ...m, agregados: next };
    }),
  };
}
