import type { DesignInnerEdits } from '@granete/storage';

/**
 * #1863 — lo editado DENTRO de un mueble en SketchUp, en palabras. Sólo
 * describe el conjunto que guarda el servidor: no resuelve geometría ni precio.
 */
export interface InnerEditsCatalog {
  readonly components?: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly hardware?: ReadonlyArray<{ readonly id: string; readonly name: string }>;
}

const MODULE_COMPONENT_PREFIX = 'mod-';
const AXES = ['X', 'Y', 'Z'] as const;
const millimeters = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 1 });

function nameOf(list: InnerEditsCatalog['components'], id: string): string | undefined {
  return list?.find((entry) => entry.id === id)?.name;
}

export function hasInnerEdits(edits: DesignInnerEdits | undefined): edits is DesignInnerEdits {
  return Object.keys(edits?.components ?? {}).length > 0 || Object.keys(edits?.hardware ?? {}).length > 0;
}

export function describeInnerEdits(edits: DesignInnerEdits | undefined, catalog: InnerEditsCatalog = {}): string[] {
  const lines: string[] = [];
  for (const [definitionId, occurrences] of Object.entries(edits?.components ?? {})) {
    const componentId = definitionId.startsWith(MODULE_COMPONENT_PREFIX)
      ? definitionId.slice(MODULE_COMPONENT_PREFIX.length)
      : definitionId;
    const name = nameOf(catalog.components, componentId) ?? 'Pieza interna';
    if (occurrences.length === 0) {
      lines.push(`${name}: sin piezas (se quitaron todas)`);
      continue;
    }
    // Una coordenada nula sigue a la definición: no fue editada.
    const positions = occurrences.flatMap((occurrence) => {
      const edited = (occurrence.position_mm ?? []).flatMap((value, axis) =>
        value == null ? [] : [`${AXES[axis]} ${millimeters.format(value)} mm`]);
      return edited.length > 0 ? [edited.join(', ')] : [];
    });
    const count = `${occurrences.length} ${occurrences.length === 1 ? 'pieza' : 'piezas'}`;
    lines.push(`${name}: ${count}${positions.length > 0 ? ` · colocadas en ${positions.join(' / ')}` : ''}`);
  }
  for (const change of Object.values(edits?.hardware ?? {})) {
    const changes: string[] = [];
    if (change.catalog_hardware_id) {
      const name = nameOf(catalog.hardware, change.catalog_hardware_id);
      changes.push(name ? `cambiado por ${name}` : 'cambiado por otro del catálogo');
    }
    if (change.offset_mm) {
      changes.push(`reubicado a ${change.offset_mm.map((value) => `${millimeters.format(value)} mm`).join(' × ')}`);
    }
    lines.push(`Herraje ${changes.join(' y ')}`);
  }
  return lines;
}
