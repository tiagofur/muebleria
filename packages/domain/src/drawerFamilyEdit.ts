/**
 * #1633 «Editar familia» — borrador editable de una familia de cajón:
 * identidad (nombre, marca, línea) y sus alturas EXISTENTES (etiqueta,
 * altura interior mínima, trasera, precio del juego y orden). Pura: arma el
 * borrador desde el catálogo, lo valida con las mismas reglas que el
 * servidor (PUT /catalog/hardware-kit-systems/{id}) y aplica el resultado
 * al ensamble. Añadir alturas sigue siendo «Añadir altura».
 */

import { effectiveVariantLabel, MAX_VARIANT_LABEL_LENGTH } from './agregadoAssembly';
import { isDrawerSystemAgregado } from './hardwareKit';
import type { ProductVariant } from './agregadoAssembly';
import type { Agregado, Hardware } from './types';

export const MAX_DRAWER_FAMILY_NAME_LENGTH = 200;

export interface DrawerFamilyHeightDraft {
  readonly kitHardwareId: string;
  /** Código del juego (sólo para mostrar). */
  readonly kitCode: string;
  readonly label: string;
  /** Texto del campo: se valida y convierte al guardar. */
  readonly khMinMm: string;
  readonly backHeightMm: string;
  readonly kitCostPerUnit: string;
  /** Valores al abrir: para avisar si cambia un mínimo. */
  readonly originalKhMinMm: number;
}

export interface DrawerFamilyEditDraft {
  readonly agregadoId: string;
  readonly name: string;
  readonly brand: string;
  readonly line: string;
  readonly heights: readonly DrawerFamilyHeightDraft[];
}

/**
 * El borrador inicial, o la razón por la que la familia no se puede editar
 * (estado bloqueado): una altura sin juego en el catálogo no tiene precio
 * que editar y el servidor la rechazaría.
 */
export function drawerFamilyEditDraft(
  agregado: Agregado,
  hardware: readonly Hardware[],
): { readonly draft: DrawerFamilyEditDraft } | { readonly blocked: string } {
  if (!isDrawerSystemAgregado(agregado)) {
    return { blocked: `«${agregado.code}» no es una familia de cajón.` };
  }
  const byId = new Map(hardware.map((h) => [h.id, h] as const));
  const variants = (agregado.variantSets ?? []).find((vs) => vs.dimension === 'height')?.variants ?? [];
  if (variants.length === 0) return { blocked: 'La familia no tiene alturas para editar.' };
  const heights: DrawerFamilyHeightDraft[] = [];
  for (const v of variants) {
    const kitId = v.commercialKitHardwareId || v.hardwareId;
    const kit = byId.get(kitId);
    const shown = effectiveVariantLabel(v) || `${v.nominalDimensionMm} mm`;
    if (!kit) {
      return { blocked: `La altura ${shown} apunta a un juego que ya no está en el catálogo: revisá el ensamble antes de editar la familia.` };
    }
    heights.push({
      kitHardwareId: kit.id,
      kitCode: kit.code,
      label: effectiveVariantLabel(v),
      khMinMm: String(v.nominalDimensionMm),
      backHeightMm: v.backHeightMm && v.backHeightMm > 0 ? String(v.backHeightMm) : '',
      kitCostPerUnit: String(kit.costPerUnit),
      originalKhMinMm: v.nominalDimensionMm,
    });
  }
  return {
    draft: {
      agregadoId: agregado.id,
      name: agregado.name,
      brand: agregado.drawerSystem?.brand ?? '',
      line: agregado.drawerSystem?.line ?? '',
      heights,
    },
  };
}

export interface DrawerFamilyHeightProblems {
  readonly label?: string;
  readonly khMinMm?: string;
  readonly backHeightMm?: string;
  readonly kitCostPerUnit?: string;
}

export interface DrawerFamilyEditValidation {
  readonly name?: string;
  readonly heights: readonly DrawerFamilyHeightProblems[];
  /** Hay al menos un problema: guardar queda deshabilitado. */
  readonly invalid: boolean;
}

function parseMm(text: string): number {
  const t = text.trim().replace(',', '.');
  return t === '' ? Number.NaN : Number(t);
}

/** Las mismas reglas que el servidor, por campo, para mostrarlas al lado de cada uno. */
export function validateDrawerFamilyEdit(draft: DrawerFamilyEditDraft): DrawerFamilyEditValidation {
  const name = draft.name.trim();
  const nameProblem = !name
    ? 'La familia necesita un nombre.'
    : [...name].length > MAX_DRAWER_FAMILY_NAME_LENGTH
      ? `El nombre supera ${MAX_DRAWER_FAMILY_NAME_LENGTH} caracteres.`
      : undefined;
  const labels = new Map<string, number>();
  const minimums = new Map<number, number>();
  draft.heights.forEach((h, i) => {
    const l = h.label.trim().toLowerCase();
    if (l && !labels.has(l)) labels.set(l, i);
    const m = parseMm(h.khMinMm);
    if (m > 0 && !minimums.has(m)) minimums.set(m, i);
  });
  const heights = draft.heights.map((h, i): DrawerFamilyHeightProblems => {
    const out: { -readonly [K in keyof DrawerFamilyHeightProblems]: DrawerFamilyHeightProblems[K] } = {};
    const label = h.label.trim();
    if (!label) out.label = 'Escribí una etiqueta.';
    else if ([...label].length > MAX_VARIANT_LABEL_LENGTH) out.label = `Máximo ${MAX_VARIANT_LABEL_LENGTH} caracteres.`;
    else if (labels.get(label.toLowerCase()) !== i) out.label = `Otra altura ya se llama «${label}».`;
    const m = parseMm(h.khMinMm);
    if (!(m > 0) || !Number.isFinite(m)) out.khMinMm = 'Tiene que ser mayor que 0 mm.';
    else if (minimums.get(m) !== i) out.khMinMm = `Otra altura ya tiene ${m} mm: la selección automática no podría distinguirlas.`;
    if (h.backHeightMm.trim() !== '') {
      const b = parseMm(h.backHeightMm);
      if (!(b > 0) || !Number.isFinite(b)) out.backHeightMm = 'Tiene que ser mayor que 0 mm, o dejalo vacío.';
    }
    const c = parseMm(h.kitCostPerUnit);
    if (!(c >= 0) || !Number.isFinite(c)) out.kitCostPerUnit = 'Escribí un precio (0 o más).';
    return out;
  });
  const invalid = Boolean(nameProblem) || heights.some((p) => Object.keys(p).length > 0);
  return { ...(nameProblem ? { name: nameProblem } : {}), heights, invalid };
}

/** Alturas cuyo mínimo cambia (la selección automática de muebles nuevos puede cambiar). */
export function drawerFamilyChangedMinimums(draft: DrawerFamilyEditDraft): string[] {
  return draft.heights
    .filter((h) => parseMm(h.khMinMm) !== h.originalKhMinMm)
    .map((h) => h.label.trim() || h.kitCode);
}

export interface DrawerFamilyEdit {
  readonly agregadoId: string;
  readonly name: string;
  readonly brand: string;
  readonly line: string;
  readonly heights: readonly {
    readonly kitHardwareId: string;
    readonly label: string;
    readonly khMinMm: number;
    readonly backHeightMm?: number;
    readonly kitCostPerUnit: number;
  }[];
}

/** El borrador validado, con números; null si es inválido. */
export function drawerFamilyEditFromDraft(draft: DrawerFamilyEditDraft): DrawerFamilyEdit | null {
  if (validateDrawerFamilyEdit(draft).invalid) return null;
  return {
    agregadoId: draft.agregadoId,
    name: draft.name.trim(),
    brand: draft.brand.trim(),
    line: draft.line.trim(),
    heights: draft.heights.map((h) => {
      const back = h.backHeightMm.trim() === '' ? undefined : parseMm(h.backHeightMm);
      return {
        kitHardwareId: h.kitHardwareId,
        label: h.label.trim(),
        khMinMm: parseMm(h.khMinMm),
        ...(back !== undefined ? { backHeightMm: back } : {}),
        kitCostPerUnit: parseMm(h.kitCostPerUnit),
      };
    }),
  };
}

/**
 * El ensamble con la edición aplicada — misma regla que el servidor: las
 * alturas son exactamente las de la familia (reordenadas), el marcador queda
 * explícito y la altura externa sube o baja al mínimo más alto. null si las
 * alturas no coinciden con las del ensamble.
 */
export function applyDrawerFamilyEdit(agregado: Agregado, edit: DrawerFamilyEdit): Agregado | null {
  const sets = agregado.variantSets ?? [];
  const idx = sets.findIndex((vs) => vs.dimension === 'height');
  if (idx < 0) return null;
  const current = new Map(sets[idx]!.variants.map((v) => [v.commercialKitHardwareId || v.hardwareId, v] as const));
  if (current.size !== edit.heights.length) return null;
  const variants: ProductVariant[] = [];
  for (const h of edit.heights) {
    const v = current.get(h.kitHardwareId);
    if (!v) return null;
    const { backHeightMm: _drop, ...rest } = v;
    variants.push({
      ...rest,
      label: h.label,
      nominalDimensionMm: h.khMinMm,
      ...(h.backHeightMm !== undefined ? { backHeightMm: h.backHeightMm } : {}),
    });
  }
  const variantSets = sets.map((vs, i) => (i === idx ? { ...vs, variants } : vs));
  const tallest = Math.max(...edit.heights.map((h) => h.khMinMm));
  return {
    ...agregado,
    name: edit.name,
    drawerSystem: {
      ...(edit.brand ? { brand: edit.brand } : {}),
      ...(edit.line ? { line: edit.line } : {}),
    },
    externalDims: {
      width: agregado.externalDims?.width ?? 0,
      height: Math.ceil(tallest),
      depth: agregado.externalDims?.depth ?? 0,
    },
    variantSets,
  };
}

/**
 * #1633 «Quitar altura»: la familia sin la altura cuyo juego es `kitHardwareId`
 * (la altura externa baja al mayor mínimo restante). `last` = es la única
 * altura (la familia necesita al menos una); `mismatch` = esa altura no es
 * de la familia. Mismas reglas que el servidor.
 */
export function removeDrawerFamilyHeight(
  agregado: Agregado,
  kitHardwareId: string,
): { readonly agregado: Agregado } | { readonly error: 'last' | 'mismatch' } {
  const sets = agregado.variantSets ?? [];
  const idx = sets.findIndex((vs) => vs.dimension === 'height');
  if (idx < 0) return { error: 'mismatch' };
  const all = sets[idx]!.variants;
  const kept = all.filter((v) => (v.commercialKitHardwareId || v.hardwareId) !== kitHardwareId);
  if (kept.length === all.length) return { error: 'mismatch' };
  if (kept.length === 0) return { error: 'last' };
  const tallest = Math.max(...kept.map((v) => v.nominalDimensionMm));
  return {
    agregado: {
      ...agregado,
      externalDims: {
        width: agregado.externalDims?.width ?? 0,
        height: Math.ceil(tallest),
        depth: agregado.externalDims?.depth ?? 0,
      },
      variantSets: sets.map((vs, i) => (i === idx ? { ...vs, variants: kept } : vs)),
    },
  };
}

/**
 * Stale (412) → «Recargar» sin perder lo escrito: un campo que el usuario
 * cambió respecto de `base` (el borrador con el que abrió o recargó) se
 * conserva; uno que no tocó toma el valor fresco, así no pisa lo que guardó
 * el otro. Se suman las alturas que el otro añadió, se sueltan las que ya no
 * están y los mínimos frescos son la referencia del aviso de cambio. El
 * orden es el del usuario; las nuevas, al final.
 */
export function rebaseDrawerFamilyEditDraft(
  mine: DrawerFamilyEditDraft,
  base: DrawerFamilyEditDraft,
  fresh: DrawerFamilyEditDraft,
): DrawerFamilyEditDraft {
  const pick = (m: string, b: string | undefined, f: string): string => (b !== undefined && m === b ? f : m);
  const baseById = new Map(base.heights.map((h) => [h.kitHardwareId, h] as const));
  const freshById = new Map(fresh.heights.map((h) => [h.kitHardwareId, h] as const));
  const kept = mine.heights
    .filter((h) => freshById.has(h.kitHardwareId))
    .map((h): DrawerFamilyHeightDraft => {
      const f = freshById.get(h.kitHardwareId)!;
      const b = baseById.get(h.kitHardwareId);
      return {
        ...h,
        kitCode: f.kitCode,
        label: pick(h.label, b?.label, f.label),
        khMinMm: pick(h.khMinMm, b?.khMinMm, f.khMinMm),
        backHeightMm: pick(h.backHeightMm, b?.backHeightMm, f.backHeightMm),
        kitCostPerUnit: pick(h.kitCostPerUnit, b?.kitCostPerUnit, f.kitCostPerUnit),
        originalKhMinMm: f.originalKhMinMm,
      };
    });
  const keptIds = new Set(kept.map((h) => h.kitHardwareId));
  return {
    ...mine,
    name: pick(mine.name, base.name, fresh.name),
    brand: pick(mine.brand, base.brand, fresh.brand),
    line: pick(mine.line, base.line, fresh.line),
    heights: [...kept, ...fresh.heights.filter((h) => !keptIds.has(h.kitHardwareId))],
  };
}
