/**
 * Module draft types and bidirectional domain <-> draft transforms.
 */

import type {
  BoardPart,
  ComponentPlacement,
  EdgeAssignment,
  EdgeSide,
  FurnitureParameter,
  FurnitureType,
  HardwareLine,
  HardwarePlacement,
  Module,
  ModuleAgregadoInstance,
  ModuleBaseMode,
  PanelThicknessDim,
} from '@granete/domain';
import {
  isModuleBaseMode,
  suggestDuplicateCode,
} from '@granete/domain';
import { parseOptionalNumber } from './moduleValidation';
import {
  arrayRule, booleanRule, enumRule, numberRule, objectRule, optionalRule,
  recordValuesRule, stringFields, stringRule, type DraftRule,
} from '../../common/draftValidation';

export type BoardPartDraft = {
  id: string;
  code: string;
  description: string;
  quantity: number;
  lengthMm: number;
  widthMm: number;
  edgeL1: boolean;
  edgeL2: boolean;
  edgeW1: boolean;
  edgeW2: boolean;
  optionRole: string;
  lengthFormula?: string;
  widthFormula?: string;
};

export type HardwareLineDraft = {
  id: string;
  quantity: number;
  descriptionOverride: string;
  /** 'role' uses optionRole only; 'fixed' uses hardwareId (+ optionRole FIXED). */
  mode: 'role' | 'fixed';
  optionRole: string;
  hardwareId: string;
  /**
   * #1404 — optional catalog component this line belongs to (empty = none).
   * Set ⇒ the line is per-copy: its quantity scales ×N with that component's
   * effective copies (e.g. shelf supports). Same value as HardwareLine.componentId.
   */
  componentId: string;
};

export interface ComponentInstanceDraft {
  componentId: string;
  quantity: number;
  placementOverride?: string;
  /**
   * Board-editor overrides: poses + dimensions edited in the
   * BoardEditor are persisted here so they survive save.
   */
  readonly overrides?: {
    readonly lengthFormula?: string;
    readonly widthFormula?: string;
    readonly xFormula?: string;
    readonly yFormula?: string;
    readonly zFormula?: string;
    readonly rotateX?: number;
    readonly rotateY?: number;
    readonly rotateZ?: number;
    readonly hardwarePlacements?: readonly HardwarePlacement[];
  };
}

export type MeasurePresetDraft = {
  id: string;
  name: string;
  width: number;
  height: number;
  depth: number;
};

export type ModuleDraft = {
  code: string;
  name: string;
  notes: string;
  /** Optional module category (any depth). Empty string = uncategorized. */
  categoryId: string;
  /** Fundamental furniture type for project measure defaults (#109). */
  furnitureType: FurnitureType;
  /**
   * #1496: for furnitureType 'panel' — which external dim is the panel's
   * thickness (derived from the FRENTE material at resolve time).
   * Empty string = not declared.
   */
  panelThicknessDim: PanelThicknessDim | '';
  /**
   * Floor base: none | plinth_board | plinth_strip | legs.
   * Empty string treated as none.
   */
  baseMode: ModuleBaseMode | '';
  /** Plinth/legs height B (mm) as string for the form. Empty = domain default. */
  baseClearanceMm: string;
  externalWidth: string;
  externalHeight: string;
  externalDepth: string;
  baseLaborCost: string;
  /** Relative media path (F040). */
  imageUrl: string;
  hardwareLines: HardwareLineDraft[];
  /** Structure reference for composed modules. */
  structureId: string;
  /** Component instances for composed modules. */
  components: ComponentInstanceDraft[];
  /** Sub-assembly instances placed directly on this module (doors, drawers, …). */
  agregados: ModuleAgregadoInstance[];
  /** Commercial measure options for sales (H09 / #104). */
  presets: MeasurePresetDraft[];
  /**
   * Authoritative typed authoring contract, carried verbatim (#905/#497):
   * the draft layer never transforms or validates its content — the server
   * owns definition validation and identity.
   */
  parameterDefinitions: readonly FurnitureParameter[];
};

const placementRule = enumRule('base', 'superior', 'lateral_izquierdo', 'lateral_derecho',
  'frontal', 'trasera', 'interno', 'puerta', 'frente_cajon', 'custom');
const machiningOperationRule = objectRule({
  ...stringFields('id', 'label'), kind: enumRule('blind_hole', 'through_hole', 'counterbore', 'screw_pilot'),
  diameterMm: numberRule, depthMm: optionalRule(numberRule), innerDiameterMm: optionalRule(numberRule),
  xMm: numberRule, yMm: numberRule, face: enumRule('anchor', 'opposite'), label: optionalRule(stringRule) });
const hardwarePlacementRule = objectRule({
  // hardwareId es opcional en el dominio: un placement por grupo (#1046) sólo
  // lleva optionRole — exigirlo descartaba drafts legítimos al restaurar.
  hardwareId: optionalRule(stringRule), optionRole: optionalRule(stringRule),
  anchorFace: enumRule('front', 'back', 'left', 'right', 'top', 'bottom'),
  relativePosition: objectRule({ xMm: numberRule, yMm: numberRule, xFormula: optionalRule(stringRule), yFormula: optionalRule(stringRule),
    // #1453 F2: referencia panel-side por eje (min/max/center).
    xRef: optionalRule(enumRule('min', 'max', 'center')), yRef: optionalRule(enumRule('min', 'max', 'center')) }),
  // #1453 F2: 'mount' | 'center' | 'hole:<opId>' — stringRule cubre el id compuesto.
  hwAnchor: optionalRule(stringRule),
  rotationDeg: optionalRule(objectRule({ x: optionalRule(numberRule), y: optionalRule(numberRule), z: optionalRule(numberRule) })),
  scale: optionalRule(numberRule), partRole: optionalRule(stringRule),
  doorAffinity: optionalRule(objectRule({
    // Espejo completo del tipo vivo (#1460 fix JD-001): doorSlotIndex y
    // doorLabel viajan en TODO payload canónico (autoría de vaivén) — sin
    // ellos, el objectRule de forma cerrada descartaba el draft otra vez.
    doorSlotIndex: numberRule, doorLabel: stringRule,
    swingSide: enumRule('left', 'right'), accessoryRole: enumRule('hinge', 'handle'), accessoryIndex: numberRule })),
  derivedMachining: optionalRule(objectRule({ parts: arrayRule(objectRule({ ...stringFields('id', 'role'),
    operations: arrayRule(machiningOperationRule) })) })),
  // #1579 PR2: patrón de bisagras por altura — el motor expande con las
  // medidas reales de la bahía. Cerrado a hingeDemand (único kind hoy).
  countRule: optionalRule(objectRule({ kind: enumRule('hingeDemand'),
    endOffsetBottomMm: numberRule, endOffsetTopMm: numberRule })),
  // #1452: copia de la fila a la que apunta el herraje (ausente = todas).
  copyIndex: optionalRule(numberRule) });
export const componentInstanceDraftRule: DraftRule = objectRule({
  ...stringFields('componentId'), quantity: numberRule, placementOverride: optionalRule(placementRule),
  overrides: optionalRule(objectRule({ ...Object.fromEntries(
    ['lengthFormula', 'widthFormula', 'xFormula', 'yFormula', 'zFormula'].map((key) => [key, optionalRule(stringRule)])),
    edges: optionalRule(arrayRule(objectRule({ side: enumRule('L1', 'L2', 'W1', 'W2'), enabled: booleanRule }))), notes: optionalRule(stringRule),
    rotateX: optionalRule(numberRule), rotateY: optionalRule(numberRule), rotateZ: optionalRule(numberRule),
    hardwarePlacements: optionalRule(arrayRule(hardwarePlacementRule)) })) });
export const agregadoInstanceDraftRule: DraftRule = objectRule({
  id: optionalRule(stringRule), ...stringFields('agregadoId'), optionRole: optionalRule(stringRule), name: optionalRule(stringRule),
  position: optionalRule(objectRule({ xFormula: optionalRule(stringRule), yFormula: optionalRule(stringRule), zFormula: optionalRule(stringRule) })),
  dimensions: optionalRule(objectRule({ widthFormula: optionalRule(stringRule), heightFormula: optionalRule(stringRule), depthFormula: optionalRule(stringRule) })),
  quantity: numberRule, layoutDirection: optionalRule(enumRule('vertical', 'horizontal', 'none')),
  gapMm: optionalRule(numberRule), mirrored: optionalRule(booleanRule), optionOverrides: optionalRule(recordValuesRule(stringRule)) });
const presetRule = objectRule({ ...stringFields('id', 'name'), width: numberRule, height: numberRule, depth: numberRule });
const hardwareLineDraftRule = objectRule({ ...stringFields('id', 'descriptionOverride', 'optionRole', 'hardwareId'),
  quantity: numberRule, mode: enumRule('role', 'fixed'), componentId: optionalRule(stringRule) });
/**
 * Structural-only guard for verbatim parameter definitions (#497): each entry
 * must be an object, but content is NOT mirrored here — the server owns
 * definition validation, and a closed-shape mirror would silently discard
 * restored drafts whenever the domain contract grows a field.
 */
const parameterDefinitionRefRule: DraftRule = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const moduleDraftRule = objectRule({
  ...stringFields('code', 'name', 'notes', 'categoryId', 'baseClearanceMm', 'externalWidth', 'externalHeight', 'externalDepth', 'baseLaborCost', 'imageUrl', 'structureId'),
  furnitureType: enumRule('inferior', 'superior', 'alto', 'panel'), panelThicknessDim: enumRule('', 'width', 'height', 'depth'), baseMode: enumRule('', 'none', 'plinth_board', 'plinth_strip', 'legs'),
  hardwareLines: arrayRule(hardwareLineDraftRule), components: arrayRule(componentInstanceDraftRule),
  agregados: arrayRule(agregadoInstanceDraftRule), presets: arrayRule(presetRule),
  parameterDefinitions: arrayRule(parameterDefinitionRefRule) });
export function isModuleDraft(value: unknown): value is ModuleDraft { return moduleDraftRule(value); }

const EDGE_SIDES: readonly EdgeSide[] = ['L1', 'L2', 'W1', 'W2'];

export function emptyModuleDraft(): ModuleDraft {
  return {
    code: '',
    name: '',
    notes: '',
    categoryId: '',
    furnitureType: 'inferior',
    panelThicknessDim: '',
    baseMode: '',
    baseClearanceMm: '',
    externalWidth: '',
    externalHeight: '',
    externalDepth: '',
    baseLaborCost: '',
    imageUrl: '',
    hardwareLines: [],
    structureId: '',
    components: [],
    agregados: [],
    presets: [],
    parameterDefinitions: [],
  };
}

export function emptyMeasurePresetDraft(id: string): MeasurePresetDraft {
  return {
    id,
    name: '',
    width: 0,
    height: 0,
    depth: 0,
  };
}

export function emptyBoardPartDraft(id: string): BoardPartDraft {
  return {
    id,
    code: '',
    description: '',
    quantity: 1,
    lengthMm: 0,
    widthMm: 0,
    edgeL1: false,
    edgeL2: false,
    edgeW1: false,
    edgeW2: false,
    optionRole: '',
    lengthFormula: '',
    widthFormula: '',
  };
}

export function emptyHardwareLineDraft(id: string): HardwareLineDraft {
  return {
    id,
    quantity: 1,
    descriptionOverride: '',
    mode: 'role',
    optionRole: '',
    hardwareId: '',
    componentId: '',
  };
}

export function edgesFromFlags(
  edgeL1: boolean,
  edgeL2: boolean,
  edgeW1: boolean,
  edgeW2: boolean,
): EdgeAssignment[] {
  const flags: Record<EdgeSide, boolean> = {
    L1: edgeL1,
    L2: edgeL2,
    W1: edgeW1,
    W2: edgeW2,
  };
  return EDGE_SIDES.map((side) => ({ side, enabled: flags[side] }));
}

export function flagsFromEdges(edges: readonly EdgeAssignment[]): {
  edgeL1: boolean;
  edgeL2: boolean;
  edgeW1: boolean;
  edgeW2: boolean;
} {
  const map = new Map(edges.map((e) => [e.side, e.enabled]));
  return {
    edgeL1: map.get('L1') ?? false,
    edgeL2: map.get('L2') ?? false,
    edgeW1: map.get('W1') ?? false,
    edgeW2: map.get('W2') ?? false,
  };
}

export function boardPartToDraft(part: BoardPart): BoardPartDraft {
  const flags = flagsFromEdges(part.edges);
  return {
    id: part.id,
    code: part.code ?? '',
    description: part.description,
    quantity: part.quantity,
    lengthMm: part.lengthMm,
    widthMm: part.widthMm,
    ...flags,
    optionRole: part.optionRole,
    lengthFormula: part.lengthFormula ?? '',
    widthFormula: part.widthFormula ?? '',
  };
}

export function hardwareLineToDraft(line: HardwareLine): HardwareLineDraft {
  const hasFixed = Boolean(line.hardwareId?.trim());
  return {
    id: line.id,
    quantity: line.quantity,
    descriptionOverride: line.descriptionOverride ?? '',
    mode: hasFixed ? 'fixed' : 'role',
    optionRole: line.optionRole,
    hardwareId: line.hardwareId ?? '',
    componentId: line.componentId ?? '',
  };
}

/**
 * #1496: pre-sugerencia del eje del espesor — la dimensión base más delgada
 * (para un costado 15×720×560 es el ancho). El valor declarado explícito
 * siempre gana; sin medidas base no hay sugerencia.
 */
function suggestPanelThicknessDim(
  dims: Module['externalDims'],
): PanelThicknessDim | '' {
  if (!dims) return '';
  const candidates: Array<[PanelThicknessDim, number]> = [
    ['width', dims.width],
    ['height', dims.height],
    ['depth', dims.depth],
  ];
  const present = candidates.filter(([, mm]) => mm > 0);
  if (present.length === 0) return '';
  return present.reduce((best, cur) => (cur[1] < best[1] ? cur : best))[0];
}

export function moduleToDraft(mod: Module): ModuleDraft {
  return {
    code: mod.code,
    name: mod.name,
    notes: mod.notes ?? '',
    categoryId: mod.categoryId ?? '',
    furnitureType: mod.furnitureType ?? 'inferior',
    panelThicknessDim:
      mod.panelThicknessDim ??
      (mod.furnitureType === 'panel'
        ? suggestPanelThicknessDim(mod.externalDims)
        : ''),
    baseMode: mod.baseMode && isModuleBaseMode(mod.baseMode) ? mod.baseMode : '',
    baseClearanceMm:
      mod.baseClearanceMm !== undefined ? String(mod.baseClearanceMm) : '',
    externalWidth: mod.externalDims ? String(mod.externalDims.width) : '',
    externalHeight: mod.externalDims ? String(mod.externalDims.height) : '',
    externalDepth: mod.externalDims ? String(mod.externalDims.depth) : '',
    baseLaborCost:
      mod.baseLaborCost !== undefined ? String(mod.baseLaborCost) : '',
    imageUrl: mod.imageUrl ?? '',
    hardwareLines: mod.hardwareLines.map(hardwareLineToDraft),
    structureId: mod.structureId ?? '',
    components: (mod.components ?? []).map((c) => ({
      componentId: c.componentId,
      quantity: c.quantity,
      placementOverride: c.placementOverride,
      overrides: c.overrides,
    })),
    agregados: [...(mod.agregados ?? [])],
    presets: (mod.presets ?? []).map((p) => ({
      id: p.id,
      name: p.name ?? '',
      width: p.width,
      height: p.height,
      depth: p.depth,
    })),
    // Verbatim pass-through (#905/#497): dropping it here silently erased
    // every module's authoring contract on edit-save.
    parameterDefinitions: [...(mod.parameterDefinitions ?? [])],
  };
}

function nextDuplicateNestedId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Prefill a create draft from an existing module: `<CODE>-COPY` (editable),
 * `<Name> (copia)`, regenerated hardwareLine/preset ids, and deep-cloned
 * component/agregado instances and parameter definitions.
 */
export function moduleToDuplicateDraft(
  mod: Module,
  existingCodes: readonly string[],
  nextNestedId: () => string = nextDuplicateNestedId,
): ModuleDraft {
  const base = moduleToDraft(mod);
  return {
    ...base,
    code: suggestDuplicateCode(mod.code, existingCodes),
    name: `${mod.name} (copia)`,
    components: base.components.map((c) => structuredClone(c)),
    agregados: base.agregados.map((a) => structuredClone(a)),
    hardwareLines: base.hardwareLines.map((l) => ({
      ...l,
      id: nextNestedId(),
    })),
    presets: base.presets.map((p) => ({
      ...p,
      id: nextNestedId(),
    })),
    parameterDefinitions: base.parameterDefinitions.map((p) => structuredClone(p)),
  };
}

function optionalNotes(notes: string): string | undefined {
  const trimmed = notes.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Map editor draft → domain Module (pure).
 */
export function draftToModule(id: string, draft: ModuleDraft): Module {
  const width = parseOptionalNumber(draft.externalWidth);
  const height = parseOptionalNumber(draft.externalHeight);
  const depth = parseOptionalNumber(draft.externalDepth);
  const hasDims =
    width !== undefined || height !== undefined || depth !== undefined;

  const baseMode =
    draft.baseMode && isModuleBaseMode(draft.baseMode)
      ? draft.baseMode
      : undefined;
  const baseClearanceMm = parseOptionalNumber(draft.baseClearanceMm);

  return {
    id,
    code: draft.code.trim(),
    name: draft.name.trim(),
    notes: optionalNotes(draft.notes),
    categoryId: draft.categoryId.trim() || undefined,
    furnitureType: draft.furnitureType,
    // #1496: el eje viaja si está declarado (cualquier tipo de mueble puede ser panel de terminación).
    ...(draft.panelThicknessDim
      ? { panelThicknessDim: draft.panelThicknessDim }
      : {}),
    baseMode,
    ...(baseClearanceMm === undefined ? {} : { baseClearanceMm }),
    baseLaborCost: parseOptionalNumber(draft.baseLaborCost),
    imageUrl: draft.imageUrl.trim() || undefined,
    externalDims: hasDims
      ? {
          width: width ?? 0,
          height: height ?? 0,
          depth: depth ?? 0,
        }
      : undefined,
    hardwareLines: (draft.hardwareLines ?? []).map((l) => ({
      id: l.id,
      quantity: l.quantity,
      descriptionOverride: optionalNotes(l.descriptionOverride),
      optionRole:
        l.mode === 'fixed'
          ? l.optionRole.trim() || 'FIXED'
          : l.optionRole.trim(),
      hardwareId:
        l.mode === 'fixed' && l.hardwareId.trim()
          ? l.hardwareId.trim()
          : undefined,
      componentId: l.componentId.trim() ? l.componentId.trim() : undefined,
    })),
    structureId: (draft.structureId ?? '').trim() || undefined,
    components: (draft.components ?? []).map((c) => ({
      componentId: c.componentId,
      quantity: c.quantity,
      placementOverride: c.placementOverride
        ? (c.placementOverride as ComponentPlacement)
        : undefined,
      overrides: c.overrides,
    })),
    agregados:
      (draft.agregados ?? []).length > 0
        ? draft.agregados.map((a) => ({
            ...a,
            optionRole: a.optionRole?.trim() || undefined,
          }))
        : undefined,
    presets:
      (draft.presets ?? []).length > 0
        ? (draft.presets ?? []).map((p) => ({
            id: p.id,
            name: p.name.trim() || undefined,
            width: p.width,
            height: p.height,
            depth: p.depth,
          }))
        : undefined,
    parameterDefinitions:
      (draft.parameterDefinitions ?? []).length > 0
        ? [...draft.parameterDefinitions]
        : undefined,
  };
}
