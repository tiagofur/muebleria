/**
 * #1633 s2c-2 — resumen de una FAMILIA DE CAJÓN para su vista: alturas
 * (etiqueta efectiva, mínimo, juego con precio y diseños), insertos como
 * columnas (agrupados por sufijo de código entre alturas) y el estado de
 * cada celda, más lo que le falta a la familia para cotizar y fabricar.
 * Pura: sólo lee el catálogo; ninguna regla de motor nueva.
 */

import { effectiveVariantLabel } from './agregadoAssembly';
import { isDrawerSystemAgregado } from './hardwareKit';
import type { Agregado, Hardware, OptionGroup } from './types';

export interface DrawerFamilyKit {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly costPerUnit: number;
  /** Partes del juego (perfil fijo/móvil…) sin diseño 3D completo. */
  readonly designsMissing: number;
  /** El motor no monta herraje inactivo: cuenta como faltante. */
  readonly active: boolean;
}

export interface DrawerFamilyHeight {
  readonly label: string;
  /** La etiqueta se dedujo del nominal (variante previa a #1633, sin dato). */
  readonly labelDerived: boolean;
  /** Sin etiqueta propia ni letra deducible: se muestra la medida y el taller la nombra. */
  readonly needsLabel: boolean;
  readonly khMinMm: number;
  /** Altura de la trasera (mm), informativa; ausente si no se declaró. */
  readonly backHeightMm?: number;
  /** null: la variante apunta a un juego que no está en el catálogo. */
  readonly kit: DrawerFamilyKit | null;
  readonly selector: { readonly id: string; readonly code: string; readonly defaultNone: boolean } | null;
}

export interface DrawerFamilyCell {
  readonly hardwareId: string;
  readonly code: string;
  readonly costPerUnit: number;
  readonly active: boolean;
  readonly designMissing: boolean;
  /** Es la opción que monta el mueble si no elige (#1627). */
  readonly isDefault: boolean;
}

export interface DrawerFamilySummary {
  readonly agregadoId: string;
  readonly code: string;
  readonly name: string;
  readonly brand?: string;
  readonly line?: string;
  /** Medidas de la guía (ancho × fondo del ensamble), si están. */
  readonly guideWidthMm?: number;
  readonly guideDepthMm?: number;
  /** Grupos kind:agregado donde los muebles pueden elegir la familia. */
  readonly availableIn: readonly { readonly id: string; readonly code: string; readonly name: string }[];
  readonly heights: readonly DrawerFamilyHeight[];
  /** Columnas: un inserto por sufijo (la galería de M y la de E son la misma columna). */
  readonly inserts: readonly { readonly key: string; readonly label: string }[];
  /** cells[i][key]: el inserto `key` en la altura i, o ausente si no aplica. */
  readonly cells: readonly Readonly<Record<string, DrawerFamilyCell>>[];
  readonly missing: {
    /** Juegos inexistentes o inactivos. */
    readonly kits: number;
    readonly designs: number;
    readonly prices: number;
  };
  readonly complete: boolean;
}

/** Una parte o inserto tiene su diseño 3D si TODAS sus piezas traen asset. */
function designMissing(h: Hardware): boolean {
  const pieces = h.pieces ?? [];
  if (pieces.length === 0) return !h.visualAsset;
  return pieces.some((p) => !p.asset);
}

/** Rótulo de la columna: lo que sigue al «—» del nombre generado, o el nombre. */
function insertLabel(h: Hardware, suffix: string): string {
  const dash = h.name.lastIndexOf('—');
  const fromName = dash >= 0 ? h.name.slice(dash + 1).trim() : h.name.trim();
  return fromName || suffix;
}

export function summarizeDrawerFamily(
  agregado: Agregado,
  catalog: { readonly hardware: readonly Hardware[]; readonly optionGroups: readonly OptionGroup[] },
): DrawerFamilySummary {
  const byId = new Map(catalog.hardware.map((h) => [h.id, h] as const));
  const heightSet = (agregado.variantSets ?? []).find((vs) => vs.dimension === 'height');
  const variants = heightSet?.variants ?? [];

  const insertColumns = new Map<string, string>(); // key → label
  const cells: Record<string, DrawerFamilyCell>[] = [];
  let kitsMissing = 0;
  let designs = 0;
  let prices = 0;

  const heights: DrawerFamilyHeight[] = variants.map((v) => {
    const kitHw = byId.get(v.commercialKitHardwareId || v.hardwareId);
    const row: Record<string, DrawerFamilyCell> = {};
    cells.push(row);
    const labelDerived = !(v.label ?? '').trim();
    const needsLabel = !effectiveVariantLabel(v);
    const label = effectiveVariantLabel(v) || `${v.nominalDimensionMm} mm`;
    const back = v.backHeightMm && v.backHeightMm > 0 ? { backHeightMm: v.backHeightMm } : {};
    if (!kitHw) {
      kitsMissing += 1;
      return { label, labelDerived, needsLabel, khMinMm: v.nominalDimensionMm, ...back, kit: null, selector: null };
    }
    const kitActive = kitHw.active !== false;
    if (!kitActive) kitsMissing += 1;
    const parts = catalog.hardware.filter((h) => h.kitHardwareId === kitHw.id && h.active !== false);
    const kitDesignsMissing = parts.filter(designMissing).length;
    designs += kitDesignsMissing;
    if (!(kitHw.costPerUnit > 0)) prices += 1;

    const group = catalog.optionGroups.find((g) => g.kind === 'hardware' && g.kitHardwareId === kitHw.id);
    if (group) {
      const defaultNone = group.defaultChoice === 'none';
      let defaultTaken = defaultNone;
      for (const optionId of group.optionIds) {
        const opt = byId.get(optionId);
        if (!opt) continue;
        const active = opt.active !== false;
        // Columna: sufijo tras el código del juego (datos del asistente); si
        // el inserto no sigue ese patrón, su nombre normalizado — así dos
        // «Galería» de alturas distintas comparten columna.
        const suffix = opt.code.startsWith(`${kitHw.code}-`)
          ? opt.code.slice(kitHw.code.length + 1)
          : `nombre:${insertLabel(opt, opt.code).toLowerCase()}`;
        if (!insertColumns.has(suffix)) insertColumns.set(suffix, insertLabel(opt, opt.code));
        const missingDesign = designMissing(opt);
        const isDefault = active && !defaultTaken;
        if (isDefault) defaultTaken = true;
        if (active) {
          if (missingDesign) designs += 1;
          if (!(opt.costPerUnit > 0)) prices += 1;
        }
        row[suffix] = {
          hardwareId: opt.id,
          code: opt.code,
          costPerUnit: opt.costPerUnit,
          active,
          designMissing: missingDesign,
          isDefault,
        };
      }
    }
    return {
      label,
      labelDerived,
      needsLabel,
      khMinMm: v.nominalDimensionMm,
      ...back,
      kit: {
        id: kitHw.id,
        code: kitHw.code,
        name: kitHw.name,
        costPerUnit: kitHw.costPerUnit,
        designsMissing: kitDesignsMissing,
        active: kitActive,
      },
      selector: group ? { id: group.id, code: group.code, defaultNone: group.defaultChoice === 'none' } : null,
    };
  });

  const ds = agregado.drawerSystem;
  const dims = agregado.externalDims;
  return {
    agregadoId: agregado.id,
    code: agregado.code,
    name: agregado.name,
    ...(ds?.brand ? { brand: ds.brand } : {}),
    ...(ds?.line ? { line: ds.line } : {}),
    ...(dims && dims.width > 0 ? { guideWidthMm: dims.width } : {}),
    ...(dims && dims.depth > 0 ? { guideDepthMm: dims.depth } : {}),
    availableIn: catalog.optionGroups
      .filter((g) => g.kind === 'agregado' && g.optionIds.includes(agregado.id))
      .map((g) => ({ id: g.id, code: g.code, name: g.name })),
    heights,
    inserts: [...insertColumns].map(([key, label]) => ({ key, label })),
    cells,
    missing: { kits: kitsMissing, designs, prices },
    complete: kitsMissing === 0 && designs === 0 && prices === 0 && heights.length > 0,
  };
}

/** Las familias de cajón del catálogo (marcador o, en datos previos, -CAJON). */
export function drawerFamilies(
  agregados: readonly Agregado[],
  catalog: { readonly hardware: readonly Hardware[]; readonly optionGroups: readonly OptionGroup[] },
): DrawerFamilySummary[] {
  return agregados
    .filter((a) => a.active !== false && isDrawerSystemAgregado(a))
    .map((a) => summarizeDrawerFamily(a, catalog));
}

/**
 * #1633 «Confirmar etiquetas»: las alturas guardadas antes de que la etiqueta
 * fuera un dato muestran la letra Blum deducida de su medida. Confirmar la
 * persiste como dato (y el marcador de familia, si el ensamble sólo se
 * reconocía por su código). Una altura sin letra deducible no se toca: su
 * etiqueta la escribe el taller.
 */
export interface DrawerFamilyLabelConfirmation {
  /** El ensamble con las etiquetas confirmadas; null si no hay nada que confirmar. */
  readonly agregado: Agregado | null;
  /** Etiquetas que se confirman, en orden. */
  readonly confirmed: readonly string[];
  /** Alturas sin etiqueta y sin letra deducible (necesitan una del taller). */
  readonly unlabeled: number;
}

export function confirmDrawerFamilyLabels(agregado: Agregado): DrawerFamilyLabelConfirmation {
  const confirmed: string[] = [];
  let unlabeled = 0;
  const variantSets = (agregado.variantSets ?? []).map((vs) => {
    if (vs.dimension !== 'height') return vs;
    return {
      ...vs,
      variants: vs.variants.map((v) => {
        if ((v.label ?? '').trim()) return v;
        const derived = effectiveVariantLabel(v);
        if (!derived) {
          unlabeled += 1;
          return v;
        }
        confirmed.push(derived);
        return { ...v, label: derived };
      }),
    };
  });
  if (confirmed.length === 0) return { agregado: null, confirmed, unlabeled };
  return {
    agregado: { ...agregado, variantSets, drawerSystem: agregado.drawerSystem ?? {} },
    confirmed,
    unlabeled,
  };
}

/**
 * #1633 (UX Brief, supuesto 6): los registros que la familia agrupa — sus
 * juegos y sus insertos. En la lista de Herrajes no van sueltos: se ven
 * dentro de la familia y sólo la búsqueda los lista planos. Las partes de
 * diseño de cada juego ya viven anidadas en su juego (#1422).
 */
export function drawerFamilyMemberHardwareIds(family: DrawerFamilySummary): string[] {
  const ids = new Set<string>();
  for (const h of family.heights) if (h.kit) ids.add(h.kit.id);
  for (const row of family.cells) for (const cell of Object.values(row)) ids.add(cell.hardwareId);
  return [...ids];
}
