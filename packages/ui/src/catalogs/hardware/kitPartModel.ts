/**
 * Cambio de modelo de una parte de juego (#1435). La parte COPIA el diseño del
 * herraje elegido y sigue siendo la misma fila: conserva id, código, vínculo al
 * juego y posición. Por eso ni la receta del ensamble ni los muebles que usan
 * el juego cambian de referencia, y el herraje elegido se sigue vendiendo suelto
 * (vincularlo al juego lo dejaría fuera de las compras, #1436).
 */

import { isHardwareKitPart, type Hardware, type OptionGroup } from '@granete/domain';

import { toDraft, type HardwareDraft } from './hardwareDraft';

const MODEL_NOTE_PREFIX = 'Modelo tomado de ';

/** «left|right»; vacío = una sola pieza. */
function sidesKey(h: Pick<Hardware, 'pieces'>): string {
  return (h.pieces ?? []).map((p) => p.anchor).sort().join('|');
}

/**
 * Otro herraje activo, comprable suelto y con los mismos lados: con otros
 * lados la receta del ensamble quedaría con miembros de más o de menos.
 */
export function canTakeModelFrom(part: Hardware, model: Hardware): boolean {
  return (
    model.id !== part.id &&
    model.active &&
    model.unit !== 'set' &&
    !isHardwareKitPart(model) &&
    sidesKey(model) === sidesKey(part)
  );
}

export interface KitPartModelCandidates {
  readonly grouped: readonly { readonly group: OptionGroup; readonly models: readonly Hardware[] }[];
  readonly others: readonly Hardware[];
}

/** Candidatos por grupo de opciones (Bisagra, Corredera…) y el resto suelto. */
export function kitPartModelCandidates(
  part: Hardware,
  hardware: readonly Hardware[],
  optionGroups: readonly OptionGroup[] = [],
): KitPartModelCandidates {
  const pending = new Map(
    hardware.filter((h) => canTakeModelFrom(part, h)).map((h) => [h.id, h] as const),
  );
  const grouped: { group: OptionGroup; models: Hardware[] }[] = [];
  for (const group of optionGroups) {
    // Los accesorios de un juego (Galería…) no son modelos intercambiables.
    if (group.kind !== 'hardware' || group.kitHardwareId) continue;
    const models: Hardware[] = [];
    for (const id of group.optionIds) {
      const model = pending.get(id);
      if (!model) continue;
      models.push(model);
      pending.delete(id);
    }
    if (models.length > 0) grouped.push({ group, models });
  }
  return { grouped, others: [...pending.values()] };
}

/**
 * Draft de la parte con el diseño del modelo. La foto no se copia: es un
 * archivo propio de cada herraje y se borra al reemplazarla.
 */
export function kitPartDraftWithModel(part: Hardware, model: Hardware): HardwareDraft {
  const own = toDraft(part);
  const from = toDraft(model);
  const { pieces: _ownPieces, ...rest } = own;
  const pieces = model.pieces?.map((piece) => {
    const offsetMm = part.pieces?.find((p) => p.anchor === piece.anchor)?.offsetMm;
    const { offsetMm: _modelOffset, ...design } = piece;
    return offsetMm ? { ...design, offsetMm } : design;
  });
  const notes = own.notes
    .split('\n')
    .filter((line) => !line.startsWith(MODEL_NOTE_PREFIX));
  return {
    ...rest,
    previewShape: from.previewShape,
    previewColor: from.previewColor,
    previewSizeMm: from.previewSizeMm,
    previewDiameterMm: from.previewDiameterMm,
    previewProjectionMm: from.previewProjectionMm,
    previewRoughness: from.previewRoughness,
    previewMetalness: from.previewMetalness,
    previewClearcoat: from.previewClearcoat,
    dimensionWidthMm: from.dimensionWidthMm,
    dimensionHeightMm: from.dimensionHeightMm,
    dimensionDepthMm: from.dimensionDepthMm,
    partFinishes: from.partFinishes,
    machining: from.machining,
    visualAsset: from.visualAsset,
    maxOpeningAngleDeg: from.maxOpeningAngleDeg,
    brand: from.brand,
    ...(pieces ? { pieces } : {}),
    notes: [...notes, `${MODEL_NOTE_PREFIX}${model.code} — ${model.name}`]
      .join('\n')
      .trim(),
  };
}
