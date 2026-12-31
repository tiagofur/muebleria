/**
 * #1969: el juego de corredera que un agregado de cajón declara para todo el
 * conjunto se compra una vez por cajón. Espejo de Go drawer_kit.go.
 */
import type { Agregado, Component, Hardware } from './types';

export interface DrawerKitCatalog {
  readonly components?: readonly Component[];
  readonly hardware?: readonly Hardware[];
}

/** ¿Alguna variante (altura, largo) trae su propio juego? */
export function declaresVariantKit(agregado: Pick<Agregado, 'variantSets'>): boolean {
  return (agregado.variantSets ?? []).some((vs) =>
    (vs.variants ?? []).some((v) => (v.commercialKitHardwareId ?? '').trim() !== ''),
  );
}

/**
 * Lee lo que la receta declara, nunca su nombre ni su código: la marca de
 * familia de cajón, un miembro que viaja con el cajón o es su costado, un
 * frente de cajón, o un juego que se dibuja como corredera.
 */
function isDrawerAgregado(agregado: Agregado, kitId: string, catalog: DrawerKitCatalog): boolean {
  return (
    agregado.drawerSystem !== undefined ||
    (agregado.rigidMembers ?? []).some(
      (m) => m.actorMembership?.trim() === 'actor:drawer' || m.role.startsWith('drawer_side'),
    ) ||
    (agregado.components ?? []).some((inst) => {
      const component = catalog.components?.find((c) => c.id === inst.componentId);
      return component && (inst.placementOverride || component.placement) === 'frente_cajon';
    }) ||
    catalog.hardware?.find((h) => h.id === kitId)?.previewShape === 'slide'
  );
}

/**
 * Juego que se compra una vez por cajón, mida lo que mida. `undefined` cuando
 * no hay: las recetas con juego por variante responden por variante, y los
 * juegos de bisagra o de elevador no son de cajón (las puertas compran sus
 * bisagras por posición o por banda de altura).
 */
export function drawerCommercialKit(
  agregado: Agregado,
  catalog: DrawerKitCatalog,
): string | undefined {
  const kitId = agregado.commercialKitHardwareId?.trim();
  if (!kitId || declaresVariantKit(agregado)) return undefined;
  return isDrawerAgregado(agregado, kitId, catalog) ? kitId : undefined;
}
