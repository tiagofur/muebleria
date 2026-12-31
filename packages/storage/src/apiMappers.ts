/**
 * Map between FE domain (camelCase) and Go API JSON (mixed snake_case).
 * Go handlers decode by json tags on domain structs — wrong shape → zeros → PG 500.
 */

import type { InstallationJob as InstallationJobBody } from './openapi/generated/types';
import type {
  HardwareVisualGlbBinding,
  HardwareVisualMountFrameBinding,
  AmbientCategory,
  AmbientMaterial,
  AmbientSurfaceType,
  BoardPart,
  Catalog,
  Component,
  ComponentPlacement,
  Customer,
  EdgeBand,
  EdgeAssignment,
  EngineeringLog,
  FloorStatusEvent,
  ReleaseEngineeringState,
  ReleaseWorkDecisionSummary,
  ReleaseWorkState,
  Hardware,
  HardwareCategoryNode,
  HardwarePiece,
  HardwarePieceOffset,
  HardwareLine,
  MaterialBoard,
  MaterialCategory,
  MaterialsRelease,
  Module,
  ModuleCategory,
  OptionGroup,
  Project,
  ProjectInternalMessage,
  ProjectInternalMessageType,
  ProjectItem,
  ProjectPhoto,
  ProjectPhotoStage,
  ProjectPickingState,
  MaterialStock,
  StockMaterialKind,
  StockMovement,
  StockMovementType,
  PurchaseOrder,
  PurchaseOrderItem,
  PurchaseOrderStatus,
  Supplier,
  ProjectStatus,
  CommercialStatus,
  ProjectEvent,
  ProjectEventSource,
  ProjectEventType,
  DesignRevision,
  Approval,
  ApprovalStatus,
  ApprovalType,
  ProductionRelease,
  ProductionReleaseCheck,
  ProductionReleaseCheckCode,
  ProductionReleaseAuthority,
  ChangeOrder,
  ChangeOrderStatus,
  ChangeOrderImpact,
  PartInstance,
  PartOperation,
  PartOperationType,
  PartOperationStatus,
  PartInstanceStatus,
  ModuleUnitExecution,
  ModuleUnitStatus,
  SupervisorAssemblyOverride,
  InstallationJob,
  InstallationVisit,
  InstallationVisitStatus,
  InstallationVisitResult,
  FieldIssue,
  FieldIssueStatus,
  PunchItem,
  PunchItemStatus,
  PunchSeverity,
  ClientCloseout,
  MaterialPlanning,
  MaterialRequirementsSnapshot,
  MaterialRequirementLine,
  MaterialReservation,
  MaterialsReleaseEvidence,
  MaterialsReleaseCheck,
  MaterialsReleaseCheckCode,
  ProjectMaterialLineCoverage,
  MaterialAvailability,
  QualityJob,
  QualityIssue,
  QualityIssueStatus,
  QualityIssueCategory,
  ReworkAction,
  CostBaseline,
  CostTruth,
  JobCosting,
  JobCostSummary,
  MaterialCostValuation,
  MaterialValuationBasis,
  TimeEntry,
  OtherActualCost,
  SiteSurvey,
  SurveySpace,
  SurveyElement,
  SurveyUtilityPlacement,
  SurveyWallLength,
  SurveyGateBlocker,
  SpaceMeasures,
  UnitQcRecord,
  UnitQcChecklistItem,
  QcGateCheck,
  ProjectTechnicalStatus,
  ProjectTemplate,
  QuoteBreakdown,
  QuotePriceSnapshot,
  WarrantyRefabricationPiece,
  WarrantyTicket,
  WarrantyTicketCategory,
  WarrantyTicketPhoto,
  WarrantyPhotoKind,
  WarrantyTicketPriority,
  WarrantyTicketStatus,
  ShowcasePhotoItem,
  WorkshopSettings,
  ManufacturingOperation,
  MachineOutputSelection,
  MachineOutputSelectionRecord,
  ConnectionFace,
  ConstructiveRole,
  JoinerySystemId,
  HingeDemandPolicy,
  OpeningProfile,
  OpeningProfileGripType,
  OpeningProfileCrossSection,
  OpeningProfilePlacement,
  OpeningProfileDatasheetStatus,
  GolaProfileMaterial,
  GolaProfilePosition,
  GolaProfilePositionUsage,
  OpeningBodyModifier,
  OpeningBOMMember,
} from '@granete/domain';
import {
  TIME_ENTRY_CATEGORIES,
  OTHER_COST_KINDS,
  MATERIAL_MANUFACTURER_UNSET,
} from '@granete/domain';


import {
  isHardwareFinishId,
  isValidActorMembership,
  normalizeHardwarePartFinishes,
  normalizeMachiningProfile,
  resolveWorkshopSettings,
  type HardwareDesignPart,
  type HardwareFinishId,
} from '@granete/domain';



function num(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function bool(v: unknown, fallback = false): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

// --- Materials ---

export function materialToApi(m: MaterialBoard): Record<string, unknown> {
  return {
    id: m.id,
    code: m.code,
    name: m.name,
    // Legacy local materials (pre-F142) never break API validation: empty maps
    // to the canonical unset value the server also backfills.
    manufacturer:
      m.manufacturer?.trim() || MATERIAL_MANUFACTURER_UNSET,
    category_id: m.categoryId ?? '',
    width_mm: m.widthMm,
    length_mm: m.lengthMm,
    thickness_mm: m.thicknessMm,
    grain_default: m.grainDefault,
    board_price: m.boardPrice,
    image_url: m.imageUrl ?? '',
    waste_percent: m.wastePercent,
    cost_per_m2: m.costPerM2,
    default_edge_band_id: m.defaultEdgeBandId ?? '',
    preview_color: m.previewColor ?? '',
    preview_texture_url: m.previewTextureUrl ?? '',
    preview_texture_tile_width_mm: m.previewTextureTileWidthMm ?? 0,
    preview_texture_tile_length_mm: m.previewTextureTileLengthMm ?? 0,
    preview_roughness: m.previewRoughness ?? null,
    preview_metalness: m.previewMetalness ?? null,
    preview_clearcoat: m.previewClearcoat ?? null,
    notes: m.notes ?? '',
    active: m.active,
  };
}

export function materialFromApi(raw: Record<string, unknown>): MaterialBoard {
  const defaultEdge =
    str(raw.default_edge_band_id ?? raw.defaultEdgeBandId) || undefined;
  const previewColor =
    str(raw.preview_color ?? raw.previewColor) || undefined;
  const previewTextureUrl =
    str(raw.preview_texture_url ?? raw.previewTextureUrl) || undefined;
  const tileW = num(
    raw.preview_texture_tile_width_mm ?? raw.previewTextureTileWidthMm,
    0,
  );
  const tileL = num(
    raw.preview_texture_tile_length_mm ?? raw.previewTextureTileLengthMm,
    0,
  );
  return {
    id: str(raw.id),
    code: str(raw.code),
    name: str(raw.name),
    manufacturer: str(raw.manufacturer) || undefined,
    categoryId: str(raw.category_id ?? raw.categoryId) || undefined,
    widthMm: num(raw.width_mm ?? raw.widthMm),
    lengthMm: num(raw.length_mm ?? raw.lengthMm),
    thicknessMm: num(raw.thickness_mm ?? raw.thicknessMm),
    grainDefault: bool(raw.grain_default ?? raw.grainDefault),
    boardPrice: num(raw.board_price ?? raw.boardPrice),
    imageUrl: str(raw.image_url ?? raw.imageUrl) || undefined,
    wastePercent: num(raw.waste_percent ?? raw.wastePercent),
    costPerM2: num(raw.cost_per_m2 ?? raw.costPerM2),
    defaultEdgeBandId: defaultEdge,
    previewColor,
    previewTextureUrl,
    previewTextureTileWidthMm: tileW > 0 ? tileW : undefined,
    previewTextureTileLengthMm: tileL > 0 ? tileL : undefined,
    previewRoughness: optionalNum(raw.preview_roughness ?? raw.previewRoughness),
    previewMetalness: optionalNum(raw.preview_metalness ?? raw.previewMetalness),
    previewClearcoat: optionalNum(raw.preview_clearcoat ?? raw.previewClearcoat),
    notes: str(raw.notes) || undefined,
    active: bool(raw.active, true),
  };
}

// --- Ambient materials (#4150) ---

/**
 * Read an optional finite number; returns undefined for null/absent/non-finite.
 * Preserves 0 (valid PBR value) — unlike `num(..., 0)` which can't tell 0 from
 * "missing". Used for nullable REAL preview_* fields.
 */
/** Nullable string: empty/missing → undefined (camelCase optional fields). */
function optionalStr(v: unknown): string | undefined {
  if (v === null || v === undefined) return undefined;
  const s = typeof v === 'string' ? v : String(v);
  return s === '' ? undefined : s;
}

function optionalNum(v: unknown): number | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  return typeof v === 'string' && Number.isFinite(Number(v))
    ? Number(v)
    : undefined;
}

export function ambientMaterialToApi(
  m: AmbientMaterial,
): Record<string, unknown> {
  return {
    id: m.id,
    code: m.code,
    name: m.name,
    active: m.active,
    surface_type: m.surfaceType,
    category_id: m.categoryId ?? null,
    preview_color: m.previewColor ?? null,
    preview_texture_url: m.previewTextureUrl ?? null,
    preview_texture_tile_width_mm: m.previewTextureTileWidthMm ?? null,
    preview_texture_tile_length_mm: m.previewTextureTileLengthMm ?? null,
    preview_roughness: m.previewRoughness ?? null,
    preview_metalness: m.previewMetalness ?? null,
    preview_clearcoat: m.previewClearcoat ?? null,
  };
}

export function ambientMaterialFromApi(
  raw: Record<string, unknown>,
): AmbientMaterial {
  // Defensively coalesce surfaceType (legacy/typo rows → floor), mirroring the
  // module mapper's furnitureType handling.
  const surfaceRaw = str(raw.surface_type ?? raw.surfaceType);
  const surfaceType: AmbientSurfaceType =
    surfaceRaw === 'wall'
      ? 'wall'
      : surfaceRaw === 'ceiling'
        ? 'ceiling'
        : 'floor';
  const tileW = num(
    raw.preview_texture_tile_width_mm ?? raw.previewTextureTileWidthMm,
    0,
  );
  const tileL = num(
    raw.preview_texture_tile_length_mm ?? raw.previewTextureTileLengthMm,
    0,
  );
  const catId = str(raw.category_id ?? raw.categoryId);
  return {
    id: str(raw.id),
    code: str(raw.code),
    name: str(raw.name),
    active: bool(raw.active, true),
    surfaceType,
    categoryId: catId || undefined,
    previewColor: str(raw.preview_color ?? raw.previewColor) || undefined,
    previewTextureUrl:
      str(raw.preview_texture_url ?? raw.previewTextureUrl) || undefined,
    previewTextureTileWidthMm: tileW > 0 ? tileW : undefined,
    previewTextureTileLengthMm: tileL > 0 ? tileL : undefined,
    previewRoughness: optionalNum(raw.preview_roughness ?? raw.previewRoughness),
    previewMetalness: optionalNum(raw.preview_metalness ?? raw.previewMetalness),
    previewClearcoat: optionalNum(raw.preview_clearcoat ?? raw.previewClearcoat),
  };
}

export function ambientCategoryToApi(
  c: AmbientCategory,
): Record<string, unknown> {
  return {
    id: c.id,
    name: c.name,
    parent_id: c.parentId ?? null,
    sort_order: c.sortOrder,
  };
}

export function ambientCategoryFromApi(
  raw: Record<string, unknown>,
): AmbientCategory {
  const parent = str(raw.parentId ?? raw.parent_id);
  return {
    id: str(raw.id),
    name: str(raw.name),
    parentId: parent || undefined,
    sortOrder: num(raw.sortOrder ?? raw.sort_order),
  };
}

// --- Material categories (F142: subgrupos de tableros, espejo ambient) ---

export function materialCategoryToApi(
  c: MaterialCategory,
): Record<string, unknown> {
  return {
    id: c.id,
    name: c.name,
    parent_id: c.parentId ?? null,
    sort_order: c.sortOrder,
  };
}

export function materialCategoryFromApi(
  raw: Record<string, unknown>,
): MaterialCategory {
  const parent = str(raw.parentId ?? raw.parent_id);
  return {
    id: str(raw.id),
    name: str(raw.name),
    parentId: parent || undefined,
    sortOrder: num(raw.sortOrder ?? raw.sort_order),
  };
}

// --- Hardware categories (#1507: subgrupos de herrajes, espejo material) ---

export function hardwareCategoryToApi(
  c: HardwareCategoryNode,
): Record<string, unknown> {
  return {
    id: c.id,
    name: c.name,
    parent_id: c.parentId ?? null,
    sort_order: c.sortOrder,
  };
}

export function hardwareCategoryFromApi(
  raw: Record<string, unknown>,
): HardwareCategoryNode {
  const parent = str(raw.parentId ?? raw.parent_id);
  return {
    id: str(raw.id),
    name: str(raw.name),
    parentId: parent || undefined,
    sortOrder: num(raw.sortOrder ?? raw.sort_order),
  };
}

// --- Edges ---

export function edgeToApi(e: EdgeBand): Record<string, unknown> {
  return {
    id: e.id,
    code: e.code,
    name: e.name,
    thickness_mm: e.thicknessMm,
    cost_per_ml: e.costPerMl,
    notes: e.notes ?? '',
    preview_color: e.previewColor ?? '',
    active: e.active,
  };
}

export function edgeFromApi(raw: Record<string, unknown>): EdgeBand {
  return {
    id: str(raw.id),
    code: str(raw.code),
    name: str(raw.name),
    thicknessMm: num(raw.thickness_mm ?? raw.thicknessMm),
    costPerMl: num(raw.cost_per_ml ?? raw.costPerMl),
    notes: str(raw.notes) || undefined,
    previewColor: str(raw.preview_color ?? raw.previewColor) || undefined,
    active: bool(raw.active, true),
  };
}

// --- Hardware ---

/**
 * Canonical bounding box (#1453 F1): only a complete, positive, finite triple
 * enters the catalog state; anything else is dropped (the server rejects
 * partial/non-positive writes with HARDWARE_DIMENSIONS_INVALID).
 */
function normalizeHardwareDimensions(
  raw: unknown,
): { dimensions?: Hardware['dimensions'] } {
  if (typeof raw !== 'object' || raw === null) return {};
  const rec = raw as Record<string, unknown>;
  const widthMm = optionalNum(rec.widthMm);
  const heightMm = optionalNum(rec.heightMm);
  const depthMm = optionalNum(rec.depthMm);
  if (
    widthMm === undefined ||
    heightMm === undefined ||
    depthMm === undefined ||
    widthMm <= 0 ||
    heightMm <= 0 ||
    depthMm <= 0
  ) {
    return {};
  }
  return { dimensions: { widthMm, heightMm, depthMm } };
}

export function hardwareToApi(h: Hardware): Record<string, unknown> {
  return {
    id: h.id,
    code: h.code,
    name: h.name,
    unit: h.unit,
    cost_per_unit: h.costPerUnit,
    package_size:
      h.packageSize === undefined ? null : h.packageSize,
    image_url: h.imageUrl ?? '',
    notes: h.notes ?? '',
    active: h.active,
    // Preview fields (F068/F069): geometry + PBR. Must round-trip or finishes
    // and shapes set in the UI vanish on reload.
    preview_shape: h.previewShape ?? null,
    preview_size_mm: h.previewSizeMm ?? null,
    preview_projection_mm: h.previewProjectionMm ?? null,
    preview_diameter_mm: h.previewDiameterMm ?? null,
    // Canonical bounding box (#1453 F1); null = derive from preview_*.
    dimensions: h.dimensions
      ? {
          widthMm: h.dimensions.widthMm,
          heightMm: h.dimensions.heightMm,
          depthMm: h.dimensions.depthMm,
        }
      : null,
    preview_color: h.previewColor ?? null,
    preview_roughness: h.previewRoughness ?? null,
    preview_metalness: h.previewMetalness ?? null,
    preview_clearcoat: h.previewClearcoat ?? null,
    // Per-part finishes (F080); null keeps the column empty for legacy rows.
    part_finishes: h.partFinishes ? { ...h.partFinishes } : null,
    // Selectable commercial finishes (#1209); null = no choice offered.
    available_finishes:
      h.availableFinishes && h.availableFinishes.length > 0
        ? [...h.availableFinishes]
        : null,
    // CNC machining footprint (F127); normalized so the payload always holds
    // a clean profile (null = cost-only hardware / legacy row).
    machining: normalizeMachiningProfile(h.machining) ?? null,
    // Versioned 3D asset binding (#667 M1): identifiers only; the server
    // resolves and returns representation/digest/validation state.
    visual_asset: h.visualAsset
      ? { assetId: h.visualAsset.assetId, assetRevisionId: h.visualAsset.assetRevisionId }
      : null,
    // Design parts (#1417); null = monolithic hardware (legacy).
    design_parts: h.designParts ? h.designParts.map((p) => ({ ...p })) : null,
    // Kit link (#1422 slice 1); null = herraje independiente.
    kit_hardware_id: h.kitHardwareId ?? null,
    // #1518 F1: piezas del herraje multi-diseño — sólo identifiers en el
    // write (los facts server-resueltos nunca re-entran al storage).
    pieces: hardwarePiecesToApi(h.pieces),
    // #1507: category tree link + free-form brand; null/'' = unset.
    category_id: h.categoryId ?? null,
    brand: h.brand ?? '',
    // #1579: the hinge's own height → quantity table; null = no table. Always
    // sent: the PUT keeps the stored table only when the key is omitted.
    hinge_demand: hingeDemandPolicyToApi(h.hingeDemand),
  };
}

/** Wire form of a hinge demand policy (#1579): bands plus the surge tri-state. */
function hingeDemandPolicyToApi(
  policy: HingeDemandPolicy | undefined,
): Record<string, unknown> | null {
  if (!policy) return null;
  return {
    bands: policy.bands.map((band) => ({
      upToHeightMm: band.upToHeightMm,
      hinges: band.hinges,
    })),
    ...(policy.widthSurgeOverMm === undefined
      ? {}
      : { widthSurgeOverMm: policy.widthSurgeOverMm }),
  };
}

export function hardwareFromApi(raw: Record<string, unknown>): Hardware {
  const unit = str(raw.unit, 'piece');
  const pkgRaw = raw.package_size ?? raw.packageSize;
  const packageSize =
    pkgRaw === null || pkgRaw === undefined || pkgRaw === ''
      ? undefined
      : Math.max(0, num(pkgRaw));
  const shapeRaw = str(raw.preview_shape ?? raw.previewShape);
  const validShapes = ['knob', 'bar-pull', 'cup-pull', 'hinge', 'slide', 'rail', 'leg'];
  const partFinishes = normalizeHardwarePartFinishes(
    raw.part_finishes ?? raw.partFinishes,
  );
  // #1209: only known preset ids enter the catalog — an unknown finish id in
  // the payload drops (the server already rejects the whole write).
  const availableRaw = raw.available_finishes ?? raw.availableFinishes;
  const availableFinishes = Array.isArray(availableRaw)
    ? availableRaw.filter(
        (id): id is HardwareFinishId =>
          typeof id === 'string' && isHardwareFinishId(id),
      )
    : undefined;
  const machining = normalizeMachiningProfile(raw.machining);
  return {
    id: str(raw.id),
    code: str(raw.code),
    name: str(raw.name),
    unit: (unit === 'set' || unit === 'meter' ? unit : 'piece') as Hardware['unit'],
    costPerUnit: num(raw.cost_per_unit ?? raw.costPerUnit),
    ...(packageSize !== undefined && packageSize > 0
      ? { packageSize }
      : {}),
    imageUrl: str(raw.image_url ?? raw.imageUrl) || undefined,
    notes: str(raw.notes) || undefined,
    active: bool(raw.active, true),
    // Preview fields (F068/F069)
    ...(validShapes.includes(shapeRaw) ? { previewShape: shapeRaw as Hardware['previewShape'] } : {}),
    previewSizeMm: optionalNum(raw.preview_size_mm ?? raw.previewSizeMm),
    previewProjectionMm: optionalNum(raw.preview_projection_mm ?? raw.previewProjectionMm),
    previewDiameterMm: optionalNum(raw.preview_diameter_mm ?? raw.previewDiameterMm),
    // Canonical bounding box (#1453 F1) — complete or dropped; partial or
    // non-positive shapes never enter the catalog (the server rejects writes).
    ...normalizeHardwareDimensions(raw.dimensions),
    previewColor: str(raw.preview_color ?? raw.previewColor) || undefined,
    previewRoughness: optionalNum(raw.preview_roughness ?? raw.previewRoughness),
    previewMetalness: optionalNum(raw.preview_metalness ?? raw.previewMetalness),
    previewClearcoat: optionalNum(raw.preview_clearcoat ?? raw.previewClearcoat),
    // Per-part finishes (F080) — validated, garbage never enters the catalog.
    ...(partFinishes ? { partFinishes } : {}),
    ...(availableFinishes && availableFinishes.length > 0
      ? { availableFinishes }
      : {}),
    // CNC machining footprint (F127) — sanitized on ingest.
    ...(machining ? { machining } : {}),
    // Versioned 3D asset binding (#667 M1) — identifiers plus the
    // server-resolved facts; malformed shapes never enter the catalog.
    ...normalizeVisualAsset(raw.visual_asset ?? raw.visualAsset),
    // Design parts (#1417) — format-validated; malformed shapes never enter.
    ...(normalizeHardwareDesignParts(raw.design_parts ?? raw.designParts)),
    // Kit link (#1422 slice 1) — passthrough validado server-side.
    ...(kitHardwareId(raw.kit_hardware_id ?? raw.kitHardwareId)),
    // #1518 F1: piezas del herraje multi-diseño — passthrough con facts
    // preservados (normalizeVisualAsset por pieza) y anchors validados.
    ...(normalizeHardwarePieces(raw.pieces)),
    // #1507: category tree link + free-form brand — unset = uncategorized.
    ...(str(raw.category_id ?? raw.categoryId)
      ? { categoryId: str(raw.category_id ?? raw.categoryId) }
      : {}),
    ...(str(raw.brand) ? { brand: str(raw.brand) } : {}),
    // #1579: tabla de bisagras por altura del propio herraje — una forma
    // inservible nunca entra al catálogo (el servidor rechaza la escritura).
    ...((): { hingeDemand: HingeDemandPolicy } | {} => {
      const hingeDemand = hingeDemandPolicyFromApi(raw.hinge_demand ?? raw.hingeDemand);
      return hingeDemand ? { hingeDemand } : {};
    })(),
  };
}

/**
 * Exact versioned 3D asset binding (#667 M1). Accepts identifiers and the
 * server-resolved facts; a malformed or identifier-less shape is dropped so
 * garbage never enters the catalog state.
 */
function normalizeVisualAsset(
  raw: unknown,
): Pick<Hardware, 'visualAsset'> | {} {
  if (!raw || typeof raw !== 'object') return {};
  const value = raw as Record<string, unknown>;
  const assetId = str(value.assetId ?? value.asset_id);
  const assetRevisionId = str(value.assetRevisionId ?? value.asset_revision_id);
  if (!assetId || !assetRevisionId) return {};
  const representationRaw = str(value.representation);
  const validRepresentations = ['skp', 'glb', 'thumbnail'];
  const stateRaw = str(value.validationState ?? value.validation_state);
  const validStates = ['pending', 'validated', 'failed'];
  const shaRaw = str(value.sha256);
  const glbRaw = value.glb;
  const glb =
    glbRaw && typeof glbRaw === 'object'
      ? normalizeVisualGlb(glbRaw as Record<string, unknown>)
      : undefined;
  const mountFrame = normalizeVisualMountFrame(value.mountFrame);
  return {
    visualAsset: {
      assetId,
      assetRevisionId,
      ...(validRepresentations.includes(representationRaw)
        ? { representation: representationRaw as 'skp' | 'glb' | 'thumbnail' }
        : {}),
      ...(shaRaw.startsWith('sha256-') ? { sha256: shaRaw } : {}),
      ...(validStates.includes(stateRaw)
        ? { validationState: stateRaw as 'pending' | 'validated' | 'failed' }
        : {}),
      ...(glb ? { glb } : {}),
      ...(mountFrame ? { mountFrame } : {}),
    },
  };
}


/**
 * Design parts (#1417): the list is accepted ONLY if every part is
 * well-formed (trimmed non-empty name, valid #1376 membership) — ANY
 * malformed item drops the ENTIRE list (fail-closed, no partial filtering
 * — garbage never enters the catalog state; #1420 rev wording).
 */
function normalizeHardwareDesignParts(
  raw: unknown,
): Pick<Hardware, 'designParts'> | {} {
  if (!Array.isArray(raw)) return {};
  const parts: HardwareDesignPart[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') return {};
    const value = item as Record<string, unknown>;
    // trim: un nombre de solo espacios debe descartarse igual que uno vacío
    // (alineado con el validador de dominio; #1420 rev).
    const componentName = str(value.componentName ?? value.component_name).trim();
    const actorMembership = str(value.actorMembership ?? value.actor_membership);
    if (!componentName || !isValidActorMembership(actorMembership)) return {};
    const label = str(value.label);
    const finishKey = str(value.finishKey ?? value.finish_key);
    parts.push({
      componentName,
      actorMembership,
      ...(label ? { label } : {}),
      ...(finishKey ? { finishKey } : {}),
    });
  }
  return parts.length > 0 ? { designParts: parts } : {};
}
/**
 * MountFrame of the bound revision (#668 server-resolved fact): origin mm +
 * orthonormal basis triples. Loose shape check only — the domain revalidates
 * strictly (validateHardwareBasis) before any geometry depends on it.
 */
function normalizeVisualMountFrame(raw: unknown): HardwareVisualMountFrameBinding | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  const originRaw = value.originMm ?? value.origin_mm;
  const basis = value.basis;
  const triple = (v: unknown): readonly [number, number, number] | undefined =>
    Array.isArray(v) && v.length === 3 && v.every((c) => typeof c === 'number' && Number.isFinite(c))
      ? ([v[0], v[1], v[2]] as readonly [number, number, number])
      : undefined;
  const origin = triple(originRaw);
  if (!origin) return undefined;
  if (!basis || typeof basis !== 'object') return undefined;
  const b = basis as Record<string, unknown>;
  const x = triple(b.x);
  const y = triple(b.y);
  const z = triple(b.z);
  if (!x || !y || !z) return undefined;
  return { originMm: origin, basis: { x, y, z } };
}

/**
 * Server-resolved GLB co-representation (#669). Malformed shapes are dropped
 * (fail-honest) — the consumer renders the procedural representation.
 */
function normalizeVisualGlb(raw: Record<string, unknown>): HardwareVisualGlbBinding | undefined {
  const revisionId = str(raw.revisionId ?? raw.revision_id);
  const sha256 = str(raw.sha256);
  if (!revisionId || !sha256.startsWith('sha256-')) return undefined;
  const sourceUnitsRaw = str(raw.sourceUnits ?? raw.source_units);
  const upAxisRaw = str(raw.upAxis ?? raw.up_axis);
  const sourceRevisionId = str(raw.sourceRevisionId ?? raw.source_revision_id);
  const sizeBytesRaw = raw.sizeBytes ?? raw.size_bytes;
  return {
    revisionId,
    sha256,
    ...(sourceRevisionId ? { sourceRevisionId } : {}),
    ...(typeof sizeBytesRaw === 'number' && Number.isFinite(sizeBytesRaw) ? { sizeBytes: sizeBytesRaw } : {}),
    ...(sourceUnitsRaw === 'mm' || sourceUnitsRaw === 'cm' || sourceUnitsRaw === 'm' || sourceUnitsRaw === 'inch'
      ? { sourceUnits: sourceUnitsRaw }
      : {}),
    ...(upAxisRaw === 'y' || upAxisRaw === 'z' ? { upAxis: upAxisRaw } : {}),
  };
}

// --- Option groups ---

export function optionGroupToApi(g: OptionGroup): Record<string, unknown> {
  return {
    id: g.id,
    code: g.code,
    name: g.name,
    kind: g.kind,
    required: g.required,
    option_ids: [...g.optionIds],
    // #1502 kit accesorio elegible: null elimina el link (mismo convenio que
    // hardwares.kit_hardware_id); undefined omite la clave.
    ...(g.kitHardwareId !== undefined ? { kit_hardware_id: g.kitHardwareId || null } : {}),
    // #1627: default del selector de insertos (ausente = primera activa).
    ...(g.defaultChoice ? { default_choice: g.defaultChoice } : {}),
  };
}

export function optionGroupFromApi(raw: Record<string, unknown>): OptionGroup {
  const ids = raw.option_ids ?? raw.optionIds;
  const kitHardwareId = raw.kit_hardware_id ?? raw.kitHardwareId;
  const version = typeof raw.version === 'number' && raw.version > 0 ? raw.version : undefined;
  return {
    id: str(raw.id),
    code: str(raw.code),
    name: str(raw.name),
    kind: (str(raw.kind, 'board') as OptionGroup['kind']),
    required: bool(raw.required, true),
    optionIds: Array.isArray(ids) ? ids.map(String) : [],
    // #1502: grupo vinculado a un kit accesorio; null/vacío = grupo legacy.
    ...(typeof kitHardwareId === 'string' && kitHardwareId ? { kitHardwareId } : {}),
    // #1627: sólo «none» viaja; first_active es el default implícito.
    ...((raw.default_choice ?? raw.defaultChoice) === 'none' ? { defaultChoice: 'none' as const } : {}),
    ...(version !== undefined ? { version } : {}),
  };
}

// --- Opening profiles (#1130): datasheet-backed, fail-closed. Geometry
// values ride the optionalNum contract: absent = not provided yet (blocked
// authoring), never a default. ---

function openingProfilePlacementList(raw: unknown): OpeningProfilePlacement[] {
  if (!Array.isArray(raw)) return [];
  const valid: OpeningProfilePlacement[] = ['top', 'between', 'bottom'];
  return raw
    .map((v) => String(v))
    .filter((v): v is OpeningProfilePlacement => (valid as string[]).includes(v));
}

function openingProfileInt(raw: unknown): number | undefined {
  if (raw === null || raw === undefined) return undefined;
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

export function openingProfileFromApi(raw: Record<string, unknown>): OpeningProfile {
  const gripTypeRaw = str(raw.grip_type ?? raw.gripType, 'none');
  const gripType: OpeningProfileGripType = (['gola', 'handle', 'bottom_reveal', 'none'] as const).includes(
    gripTypeRaw as OpeningProfileGripType,
  )
    ? (gripTypeRaw as OpeningProfileGripType)
    : 'none';
  const statusRaw = str(raw.datasheet_status ?? raw.datasheetStatus, 'pending');
  const modifiersRaw = Array.isArray(raw.body_modifiers ?? raw.bodyModifiers)
    ? (raw.body_modifiers ?? raw.bodyModifiers)
    : [];
  const bomRaw = (raw.bom_members ?? raw.bomMembers ?? {}) as Record<string, Record<string, unknown>>;
  const bomMembers: Record<string, OpeningBOMMember> = {};
  for (const [key, member] of Object.entries(bomRaw)) {
    if (!member || typeof member !== 'object') continue;
    const dimsRaw = member.dimensions_mm ?? member.dimensionsMm;
    const dims =
      Array.isArray(dimsRaw) && dimsRaw.length === 3 ? (dimsRaw as [number, number, number]) : undefined;
    bomMembers[key] = {
      hardwareId: str(member.hardware_id ?? member.hardwareId),
      rule: str(member.rule),
      unit: str(member.unit ?? member.Unit) || undefined,
      spacingMm: openingProfileInt(member.spacing_mm ?? member.spacingMm),
      barLengthMm: openingProfileInt(member.bar_length_mm ?? member.barLengthMm),
      dimensionsMm: dims,
      componentId: str(member.component_id ?? member.componentId) || undefined,
      heightMm: openingProfileInt(member.height_mm ?? member.heightMm),
    };
  }
  const materialRaw = str(raw.material);
  const material: GolaProfileMaterial | undefined =
    materialRaw === 'aluminum' || materialRaw === 'melamine' ? materialRaw : undefined;
  const positions: GolaProfilePosition[] = openingProfilePlacementList(raw.positions);
  const usage: Partial<Record<GolaProfilePosition, GolaProfilePositionUsage>> = {};
  const usageRaw = (raw.usage ?? {}) as Record<string, Record<string, unknown>>;
  for (const position of positions) {
    const entry = usageRaw[position];
    if (!entry || typeof entry !== 'object') continue;
    usage[position] = {
      usable: bool(entry.usable, false),
      missing: Array.isArray(entry.missing) ? entry.missing.map(String) : [],
      message: str(entry.message) || undefined,
    };
  }
  return {
    id: str(raw.id),
    code: str(raw.code),
    name: str(raw.name),
    gripType,
    crossSectionShape: (raw.cross_section_shape ?? raw.crossSectionShape) as
      | OpeningProfileCrossSection
      | undefined,
    compatiblePlacements: openingProfilePlacementList(
      raw.compatible_placements ?? raw.compatiblePlacements,
    ),
    datasheetStatus: statusRaw === 'verified' ? 'verified' : 'pending',
    geometryOrigin: str(raw.geometry_origin ?? raw.geometryOrigin) || undefined,
    frontReductionMm: openingProfileInt(raw.front_reduction_mm ?? raw.frontReductionMm),
    gripClearanceMm: openingProfileInt(raw.grip_clearance_mm ?? raw.gripClearanceMm),
    profileHeightMm: openingProfileInt(raw.profile_height_mm ?? raw.profileHeightMm),
    profileDepthMm: openingProfileInt(raw.profile_depth_mm ?? raw.profileDepthMm),
    bodyModifiers: (modifiersRaw as Record<string, unknown>[]).map((m) => ({
      role: str(m.role),
      depthReductionMm: openingProfileInt(m.depth_reduction_mm ?? m.depthReductionMm),
      notchHeightMm: openingProfileInt(m.notch_height_mm ?? m.notchHeightMm),
      notchDepthMm: openingProfileInt(m.notch_depth_mm ?? m.notchDepthMm),
      notchAt: str(m.notch_at ?? m.notchAt) || undefined,
      notchDepthSource: str(m.notch_depth_source ?? m.notchDepthSource) || undefined,
      notchClearanceMm: openingProfileInt(m.notch_clearance_mm ?? m.notchClearanceMm),
    })),
    bomMembers,
    active: bool(raw.active, true),
    version: typeof raw.version === 'number' ? raw.version : 1,
    material,
    positions,
    frontDiscountTopMm: openingProfileInt(raw.front_discount_top_mm ?? raw.frontDiscountTopMm),
    frontDiscountBetweenMm: openingProfileInt(raw.front_discount_between_mm ?? raw.frontDiscountBetweenMm),
    usage,
  };
}

export function openingProfileToApi(profile: OpeningProfile): Record<string, unknown> {
  // Members go out in the Go entity's snake_case shape (#1283): the API
  // unmarshals domain.OpeningBOMMember directly, so camelCase keys silently
  // dropped every member field on a web write.
  const bomMembers: Record<string, unknown> = {};
  if (profile.bomMembers) {
    for (const [key, member] of Object.entries(profile.bomMembers)) {
      bomMembers[key] = {
        hardware_id: member.hardwareId,
        ...(member.componentId ? { component_id: member.componentId } : {}),
        rule: member.rule,
        unit: member.unit ?? null,
        spacing_mm: member.spacingMm ?? null,
        ...(member.barLengthMm !== undefined ? { bar_length_mm: member.barLengthMm } : {}),
        dimensions_mm: member.dimensionsMm ? [...member.dimensionsMm] : null,
        ...(member.heightMm !== undefined ? { height_mm: member.heightMm } : {}),
      };
    }
  }
  return {
    id: profile.id,
    code: profile.code,
    name: profile.name,
    grip_type: profile.gripType,
    cross_section_shape: profile.crossSectionShape ?? null,
    compatible_placements: [...profile.compatiblePlacements],
    datasheet_status: profile.datasheetStatus,
    geometry_origin: profile.geometryOrigin ?? null,
    front_reduction_mm: profile.frontReductionMm ?? null,
    grip_clearance_mm: profile.gripClearanceMm ?? null,
    profile_height_mm: profile.profileHeightMm ?? null,
    profile_depth_mm: profile.profileDepthMm ?? null,
    body_modifiers: (profile.bodyModifiers ?? []).map((m) => ({
      role: m.role,
      depth_reduction_mm: m.depthReductionMm ?? null,
      notch_height_mm: m.notchHeightMm ?? null,
      notch_depth_mm: m.notchDepthMm ?? null,
      notch_at: m.notchAt ?? null,
      ...(m.notchDepthSource ? { notch_depth_source: m.notchDepthSource } : {}),
      ...(m.notchClearanceMm !== undefined ? { notch_clearance_mm: m.notchClearanceMm } : {}),
    })),
    bom_members: bomMembers,
    active: profile.active,
    // #1530: a profile that carries its material writes the v2 shape (the
    // server mirrors the legacy fields); without it the write stays legacy.
    ...(profile.material
      ? {
          material: profile.material,
          positions: [...(profile.positions ?? [])],
          front_discount_top_mm: profile.frontDiscountTopMm ?? null,
          front_discount_between_mm: profile.frontDiscountBetweenMm ?? null,
        }
      : {}),
  };
}

// --- Categories (already mostly camelCase on Go) ---

export function categoryToApi(c: ModuleCategory): Record<string, unknown> {
  return {
    id: c.id,
    name: c.name,
    parentId: c.parentId ?? '',
    sortOrder: c.sortOrder,
  };
}

export function categoryFromApi(raw: Record<string, unknown>): ModuleCategory {
  const parent = str(raw.parentId ?? raw.parent_id);
  return {
    id: str(raw.id),
    name: str(raw.name),
    parentId: parent || undefined,
    sortOrder: num(raw.sortOrder ?? raw.sort_order),
  };
}

// --- Modules ---

function boardPartToApi(p: BoardPart): Record<string, unknown> {
  return {
    id: p.id,
    code: p.code ?? p.id.slice(0, 8),
    description: p.description,
    quantity: p.quantity,
    length_mm: p.lengthMm,
    width_mm: p.widthMm,
    edges: p.edges.map((e: EdgeAssignment) => ({
      side: e.side,
      enabled: e.enabled,
    })),
    option_role: p.optionRole,
  };
}

function boardPartFromApi(raw: Record<string, unknown>): BoardPart {
  const edgesRaw = Array.isArray(raw.edges) ? raw.edges : [];
  return {
    id: str(raw.id),
    code: str(raw.code) || undefined,
    description: str(raw.description),
    quantity: num(raw.quantity, 1),
    lengthMm: num(raw.length_mm ?? raw.lengthMm),
    widthMm: num(raw.width_mm ?? raw.widthMm),
    edges: edgesRaw.map((e: Record<string, unknown>) => ({
      side: str(e.side, 'L1') as EdgeAssignment['side'],
      enabled: bool(e.enabled),
    })),
    optionRole: str(raw.option_role ?? raw.optionRole),
  };
}

function hardwareLineToApi(l: HardwareLine): Record<string, unknown> {
  return {
    id: l.id,
    quantity: l.quantity,
    description_override: l.descriptionOverride ?? '',
    option_role: l.optionRole,
    hardware_id: l.hardwareId ?? '',
    // #1394: optional per-copy component link (empty = fixed bulk line).
    component_id: l.componentId ?? '',
  };
}

function hardwareLineFromApi(raw: Record<string, unknown>): HardwareLine {
  const hw = str(raw.hardware_id ?? raw.hardwareId);
  const desc = str(raw.description_override ?? raw.descriptionOverride);
  const comp = str(raw.component_id ?? raw.componentId);
  return {
    id: str(raw.id),
    quantity: num(raw.quantity, 1),
    descriptionOverride: desc || undefined,
    optionRole: str(raw.option_role ?? raw.optionRole),
    hardwareId: hw || undefined,
    componentId: comp || undefined,
  };
}

const BASE_MODES = new Set(['none', 'plinth_board', 'plinth_strip', 'legs']);

export function moduleToApi(m: Module): Record<string, unknown> {
  return {
    id: m.id,
    code: m.code,
    name: m.name,
    base_labor_cost: m.baseLaborCost ?? 0,
    width_mm: m.externalDims?.width ?? (m as any).widthMm ?? (m as any).width_mm ?? 0,
    height_mm: m.externalDims?.height ?? (m as any).heightMm ?? (m as any).height_mm ?? 0,
    depth_mm: m.externalDims?.depth ?? (m as any).depthMm ?? (m as any).depth_mm ?? 0,
    categoryId: m.categoryId ?? '',
    structure_id: m.structureId ?? '',
    furniture_type: m.furnitureType ?? '',
    panel_thickness_dim: m.panelThicknessDim ?? '',
    base_mode: m.baseMode ?? '',
    base_clearance_mm:
      m.baseClearanceMm === undefined ? null : m.baseClearanceMm,
    components: (m.components ?? []).map(componentInstanceToApi),
    agregados: (m.agregados ?? []).map(agregadoInstanceToApi),
    presets: (m.presets ?? []).map(presetToApi),
    image_url: m.imageUrl ?? '',
    notes: m.notes ?? '',
    hardware_lines: m.hardwareLines.map(hardwareLineToApi),
    // Verbatim pass-through (#905): the parameter-definition wire shape IS
    // the domain shape (the Go struct tags are camelCase) — dropping it here
    // silently erased every module's authoring contract on saveCatalog.
    parameter_definitions: m.parameterDefinitions ?? [],
    // Echoed for round-trip fidelity only (#497): the server ignores the body
    // version — If-Match carries the expected version on writes.
    version: m.version ?? 0,
  };
}

const FURNITURE_TYPES = new Set(['inferior', 'superior', 'alto', 'panel']);
// #1496: eje de espesor del panel — vacío o desconocido = no declarado.
const PANEL_THICKNESS_DIMS = new Set(['width', 'height', 'depth']);

export function moduleFromApi(raw: Record<string, unknown>): Module {
  const lines = raw.hardware_lines ?? raw.hardwareLines;
  const w = num(raw.width_mm ?? raw.widthMm);
  const h = num(raw.height_mm ?? raw.heightMm);
  const d = num(raw.depth_mm ?? raw.depthMm);
  const hasDims = w > 0 || h > 0 || d > 0;
  const categoryId = str(raw.categoryId ?? raw.category_id);
  const structureId = str(raw.structure_id ?? raw.structureId);
  const furnitureTypeRaw = str(raw.furniture_type ?? raw.furnitureType);
  const furnitureType = FURNITURE_TYPES.has(furnitureTypeRaw)
    ? (furnitureTypeRaw as Module['furnitureType'])
    : undefined;
  const panelThicknessDimRaw = str(raw.panel_thickness_dim ?? raw.panelThicknessDim);
  const panelThicknessDim = PANEL_THICKNESS_DIMS.has(panelThicknessDimRaw)
    ? (panelThicknessDimRaw as Module['panelThicknessDim'])
    : undefined;
  const baseModeRaw = str(raw.base_mode ?? raw.baseMode);
  const baseMode = BASE_MODES.has(baseModeRaw)
    ? (baseModeRaw as Module['baseMode'])
    : undefined;
  const bcRaw = raw.base_clearance_mm ?? raw.baseClearanceMm;
  const baseClearanceMm =
    bcRaw === null || bcRaw === undefined || bcRaw === ''
      ? undefined
      : Math.max(0, Math.round(num(bcRaw)));
  const labor = num(raw.base_labor_cost ?? raw.baseLaborCost);
  const imageUrl = str(raw.image_url ?? raw.imageUrl) || undefined;
  const componentsRaw = raw.components;
  const agregadosRaw = raw.agregados;
  const agregados = Array.isArray(agregadosRaw)
    ? (agregadosRaw as Record<string, unknown>[]).map(agregadoInstanceFromApi)
    : undefined;
  const presetsRaw = raw.presets;
  const presets = Array.isArray(presetsRaw)
    ? (presetsRaw as Record<string, unknown>[]).map(presetFromApi)
    : undefined;
  return {
    id: str(raw.id),
    code: str(raw.code),
    name: str(raw.name),
    categoryId: categoryId || undefined,
    structureId: structureId || undefined,
    furnitureType,
    ...(panelThicknessDim === undefined ? {} : { panelThicknessDim }),
    baseMode,
    ...(baseClearanceMm === undefined ? {} : { baseClearanceMm }),
    components: Array.isArray(componentsRaw)
      ? (componentsRaw as Record<string, unknown>[]).map(componentInstanceFromApi)
      : undefined,
    agregados: agregados && agregados.length > 0 ? agregados : undefined,
    presets: presets && presets.length > 0 ? presets : undefined,
    baseLaborCost: labor > 0 ? labor : undefined,
    imageUrl,
    notes: str(raw.notes) || undefined,
    externalDims: hasDims ? { width: w, height: h, depth: d } : undefined,
    hardwareLines: Array.isArray(lines)
      ? lines.map((l) => hardwareLineFromApi(l as Record<string, unknown>))
      : [],
    // Verbatim round-trip (#905): the authoritative authoring contract the
    // server persists must survive workspace load/save untouched.
    parameterDefinitions: Array.isArray(raw.parameter_definitions)
      ? (raw.parameter_definitions as Module['parameterDefinitions'])
      : undefined,
    version:
      typeof raw.version === 'number' && Number.isInteger(raw.version) && raw.version > 0
        ? raw.version
        : undefined,
    ...(raw.recipe_withheld === true
      ? {
          recipeWithheld: true,
          optionRoles: stringsFromApi(raw.option_roles),
          agregadoChoices: Array.isArray(raw.agregado_choices)
            ? (raw.agregado_choices as Record<string, unknown>[]).map((choice) => ({
                optionRole: str(choice.option_role),
                agregadoId: str(choice.agregado_id),
              }))
            : [],
        }
      : {}),
  };
}

function stringsFromApi(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string') : [];
}

// --- Structures (F049 / #99) ---

function optionalRotate(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function componentInstanceToApi(
  c: import('@granete/domain').ModuleComponentInstance,
): Record<string, unknown> {
  const overrides: Record<string, unknown> = {};
  if (c.overrides?.edges) {
    overrides.edges = c.overrides.edges;
  }
  if (c.overrides?.notes) {
    overrides.notes = c.overrides.notes;
  }
  if (c.overrides?.lengthFormula) {
    overrides.lengthFormula = c.overrides.lengthFormula;
  }
  if (c.overrides?.widthFormula) {
    overrides.widthFormula = c.overrides.widthFormula;
  }
  if (c.overrides?.xFormula) overrides.xFormula = c.overrides.xFormula;
  if (c.overrides?.yFormula) overrides.yFormula = c.overrides.yFormula;
  if (c.overrides?.zFormula) overrides.zFormula = c.overrides.zFormula;
  if (c.overrides?.rotateX !== undefined) overrides.rotateX = c.overrides.rotateX;
  if (c.overrides?.rotateY !== undefined) overrides.rotateY = c.overrides.rotateY;
  if (c.overrides?.rotateZ !== undefined) overrides.rotateZ = c.overrides.rotateZ;
  if (c.overrides?.hardwarePlacements && c.overrides.hardwarePlacements.length > 0) {
    overrides.hardwarePlacements = c.overrides.hardwarePlacements;
  }
  // #1369/#670: reglas de receta del agregado — sin round-trip el candidato
  // simulado/aplicado pierde las dimensiones de sus tableros (0 × 0).
  if (c.overrides?.widthRule) overrides.widthRule = c.overrides.widthRule;
  if (c.overrides?.lengthRule) overrides.lengthRule = c.overrides.lengthRule;
  if (c.overrides?.placementRule) overrides.placementRule = c.overrides.placementRule;
  // Legacy snake_case duplicates (length_formula, rotate_x, …) dropped
  // (#497 T3 contract): the server reads ONLY the camelCase overrides bag
  // (domain.ComponentInstance json tags) — the duplicated keys were dead
  // weight the closed write schema now rejects.
  const result: Record<string, unknown> = {
    componentId: c.componentId,
    quantity: c.quantity,
    placementOverride: c.placementOverride,
  };
  if (Object.keys(overrides).length > 0) result.overrides = overrides;
  return result;
}

function hardwarePlacementFromApi(
  raw: Record<string, unknown>,
): import('@granete/domain').HardwarePlacement {
  const relRaw = (raw.relativePosition ?? raw.relative_position) as
    | Record<string, unknown>
    | undefined;
  const rotRaw = (raw.rotationDeg ?? raw.rotation_deg) as
    | Record<string, unknown>
    | undefined;

  const xFormula = str(relRaw?.xFormula ?? relRaw?.x_formula) || undefined;
  const yFormula = str(relRaw?.yFormula ?? relRaw?.y_formula) || undefined;
  const xMm = num(relRaw?.xMm ?? relRaw?.x_mm, 50);
  const yMm = num(relRaw?.yMm ?? relRaw?.y_mm, 50);

  // #1168: optionRole/partRole/derivedMachining/doorAffinity are part of the
  // placement's authored semantics (group elections, multi-part hardware,
  // machining replacements, door grouping). Dropping them on load degraded
  // every group election to "herraje específico" empty on refresh.
  const optionRole = str(raw.optionRole ?? raw.option_role) || undefined;
  const partRole = str(raw.partRole ?? raw.part_role) || undefined;
  const derivedMachining =
    raw.derivedMachining && typeof raw.derivedMachining === 'object'
      ? (raw.derivedMachining as import('@granete/domain').HardwareMachiningProfile)
      : undefined;
  const doorAffinity =
    raw.doorAffinity && typeof raw.doorAffinity === 'object'
      ? (raw.doorAffinity as import('@granete/domain').DoorAffinity)
      : undefined;
  // #1579 PR2: patrón de bisagras por altura — sólo un kind usable entra
  // (kind hingeDemand + offsets numéricos no negativos); basura nunca.
  const countRuleRaw = raw.countRule as Record<string, unknown> | undefined;
  const countRule =
    countRuleRaw &&
    countRuleRaw.kind === 'hingeDemand' &&
    typeof countRuleRaw.endOffsetBottomMm === 'number' &&
    typeof countRuleRaw.endOffsetTopMm === 'number' &&
    countRuleRaw.endOffsetBottomMm >= 0 &&
    countRuleRaw.endOffsetTopMm >= 0
      ? {
          kind: 'hingeDemand' as const,
          endOffsetBottomMm: countRuleRaw.endOffsetBottomMm,
          endOffsetTopMm: countRuleRaw.endOffsetTopMm,
        }
      : undefined;

  return {
    hardwareId: str(raw.hardwareId ?? raw.hardware_id),
    ...(optionRole ? { optionRole } : {}),
    ...(partRole ? { partRole } : {}),
    anchorFace: (str(raw.anchorFace ?? raw.anchor_face, 'front') as any) || 'front',
    relativePosition: {
      xMm,
      yMm,
      ...(xFormula ? { xFormula } : {}),
      ...(yFormula ? { yFormula } : {}),
    },
    ...(rotRaw
      ? {
          rotationDeg: {
            x: num(rotRaw.x, 0),
            y: num(rotRaw.y, 0),
            z: num(rotRaw.z, 0),
          },
        }
      : {}),
    ...(typeof raw.scale === 'number' && Number.isFinite(raw.scale)
      ? { scale: raw.scale }
      : {}),
    ...(derivedMachining ? { derivedMachining } : {}),
    ...(doorAffinity ? { doorAffinity } : {}),
    ...(countRule ? { countRule } : {}),
    // #1452: la copia de la fila a la que apunta el herraje — sólo un
    // entero no negativo entra; ausente = todas las copias.
    ...(typeof raw.copyIndex === 'number' && Number.isInteger(raw.copyIndex) && raw.copyIndex >= 0
      ? { copyIndex: raw.copyIndex }
      : {}),
  };
}

function componentInstanceFromApi(
  raw: Record<string, unknown>,
): import('@granete/domain').ModuleComponentInstance {
  const placement = str(raw.placementOverride ?? raw.placement_override);
  const overridesRaw =
    raw.overrides && typeof raw.overrides === 'object'
      ? (raw.overrides as Record<string, unknown>)
      : undefined;
  const edgesRaw = overridesRaw?.edges;
  const hardwarePlacementsRaw = Array.isArray(overridesRaw?.hardwarePlacements)
    ? (overridesRaw?.hardwarePlacements as readonly Record<string, unknown>[])
    : undefined;
  const lengthFormula =
    str(
      raw.length_formula ??
        raw.lengthFormula ??
        overridesRaw?.lengthFormula ??
        overridesRaw?.length_formula,
    ) || undefined;
  const widthFormula =
    str(
      raw.width_formula ??
        raw.widthFormula ??
        overridesRaw?.widthFormula ??
        overridesRaw?.width_formula,
    ) || undefined;
  const xFormula =
    str(
      raw.x_formula ??
        raw.xFormula ??
        overridesRaw?.xFormula ??
        overridesRaw?.x_formula,
    ) || undefined;
  const yFormula =
    str(
      raw.y_formula ??
        raw.yFormula ??
        overridesRaw?.yFormula ??
        overridesRaw?.y_formula,
    ) || undefined;
  const zFormula =
    str(
      raw.z_formula ??
        raw.zFormula ??
        overridesRaw?.zFormula ??
        overridesRaw?.z_formula,
    ) || undefined;
  const rotateX = optionalRotate(
    raw.rotate_x ?? raw.rotateX ?? overridesRaw?.rotateX ?? overridesRaw?.rotate_x,
  );
  const rotateY = optionalRotate(
    raw.rotate_y ?? raw.rotateY ?? overridesRaw?.rotateY ?? overridesRaw?.rotate_y,
  );
  const rotateZ = optionalRotate(
    raw.rotate_z ?? raw.rotateZ ?? overridesRaw?.rotateZ ?? overridesRaw?.rotate_z,
  );
  const notes =
    str(overridesRaw?.notes) || undefined;
  // #1369/#670: reglas de receta del agregado (deben sobrevivir el round-trip)
  const widthRule = overridesRaw?.widthRule as
    | import('@granete/domain').AssemblyDimensionRule
    | undefined;
  const lengthRule = overridesRaw?.lengthRule as
    | import('@granete/domain').AssemblyDimensionRule
    | undefined;
  const placementRule = overridesRaw?.placementRule as
    | import('@granete/domain').AssemblyAnchorRule
    | undefined;
  const hasOverrides =
    Array.isArray(edgesRaw) ||
    hardwarePlacementsRaw !== undefined ||
    Boolean(lengthFormula) ||
    Boolean(widthFormula) ||
    Boolean(xFormula) ||
    Boolean(yFormula) ||
    Boolean(zFormula) ||
    rotateX !== undefined ||
    rotateY !== undefined ||
    rotateZ !== undefined ||
    Boolean(notes) ||
    widthRule !== undefined ||
    lengthRule !== undefined ||
    placementRule !== undefined;
  return {
    componentId: str(raw.componentId ?? raw.component_id),
    quantity: num(raw.quantity, 1),
    placementOverride: placement
      ? (placement as import('@granete/domain').ComponentPlacement)
      : undefined,
    overrides: hasOverrides
      ? {
          edges: Array.isArray(edgesRaw)
            ? (edgesRaw as Record<string, unknown>[]).map((e) => ({
                side: str(e.side, 'L1') as EdgeAssignment['side'],
                enabled: bool(e.enabled),
              }))
            : undefined,
          notes,
          lengthFormula,
          widthFormula,
          xFormula,
          yFormula,
          zFormula,
          rotateX,
          rotateY,
          rotateZ,
          widthRule,
          lengthRule,
          placementRule,
          hardwarePlacements: Array.isArray(hardwarePlacementsRaw)
            ? hardwarePlacementsRaw.map(hardwarePlacementFromApi)
            : undefined,
        }
      : undefined,
  };
}

function presetToApi(p: import('@granete/domain').DimensionPreset): Record<string, unknown> {
  return {
    id: p.id,
    name: p.name ?? '',
    width_mm: p.width,
    height_mm: p.height,
    depth_mm: p.depth,
  };
}

function presetFromApi(raw: Record<string, unknown>): import('@granete/domain').DimensionPreset {
  const name = str(raw.name);
  return {
    id: str(raw.id),
    name: name || undefined,
    width: num(raw.width_mm ?? raw.widthMm),
    height: num(raw.height_mm ?? raw.heightMm),
    depth: num(raw.depth_mm ?? raw.depthMm),
  };
}

/**
 * Map an immutable `StructureRevision` snapshot (#108) to API JSON.
 * Mirrors the subset of `Structure` fields that affect BOM resolution
 * (no `notes`/`active` — irrelevant for re-resolution, see Slice 1).
 */
export function agregadoInstanceToApi(
  inst: import('@granete/domain').ModuleAgregadoInstance,
): Record<string, unknown> {
  const role = inst.optionRole?.trim();
  return {
    id: inst.id,
    agregado_id: inst.agregadoId,
    ...(role ? { option_role: role } : {}),
    name: inst.name,
    quantity: inst.quantity,
    layout_direction: inst.layoutDirection,
    gap_mm: inst.gapMm,
    mirrored: inst.mirrored,
    position: inst.position
      ? {
          x_formula: inst.position.xFormula,
          y_formula: inst.position.yFormula,
          z_formula: inst.position.zFormula,
        }
      : undefined,
    dimensions: inst.dimensions
      ? {
          width_formula: inst.dimensions.widthFormula,
          height_formula: inst.dimensions.heightFormula,
          depth_formula: inst.dimensions.depthFormula,
        }
      : undefined,
    option_overrides: inst.optionOverrides,
  };
}

export function agregadoInstanceFromApi(
  raw: Record<string, unknown>,
): import('@granete/domain').ModuleAgregadoInstance {
  const posRaw = raw.position as Record<string, unknown> | undefined;
  const dimsRaw = raw.dimensions as Record<string, unknown> | undefined;
  const overridesRaw = raw.option_overrides ?? raw.optionOverrides;
  const optionRole = str(raw.option_role ?? raw.optionRole).trim() || undefined;

  return {
    id: str(raw.id),
    agregadoId: str(raw.agregado_id ?? raw.agregadoId),
    optionRole,
    name: str(raw.name) || undefined,
    quantity: num(raw.quantity) || 1,
    layoutDirection: (str(raw.layout_direction ?? raw.layoutDirection) as any) || 'none',
    gapMm: num(raw.gap_mm ?? raw.gapMm) || 0,
    mirrored: Boolean(raw.mirrored),
    position: posRaw
      ? {
          xFormula: str(posRaw.x_formula ?? posRaw.xFormula) || undefined,
          yFormula: str(posRaw.y_formula ?? posRaw.yFormula) || undefined,
          zFormula: str(posRaw.z_formula ?? posRaw.zFormula) || undefined,
        }
      : undefined,
    dimensions: dimsRaw
      ? {
          widthFormula: str(dimsRaw.width_formula ?? dimsRaw.widthFormula) || undefined,
          heightFormula: str(dimsRaw.height_formula ?? dimsRaw.heightFormula) || undefined,
          depthFormula: str(dimsRaw.depth_formula ?? dimsRaw.depthFormula) || undefined,
        }
      : undefined,
    optionOverrides:
      overridesRaw && typeof overridesRaw === 'object'
        ? (overridesRaw as Record<string, string>)
        : undefined,
  };
}

function structureRevisionToApi(
  r: import('@granete/domain').StructureRevision,
): Record<string, unknown> {
  return {
    revision: r.revision,
    code: r.code,
    name: r.name,
    width_mm: r.externalDims?.width ?? 0,
    height_mm: r.externalDims?.height ?? 0,
    depth_mm: r.externalDims?.depth ?? 0,
    components: (r.components ?? []).map(componentInstanceToApi),
    presets: (r.presets ?? []).map(presetToApi),
    agregados: (r.agregados ?? []).map(agregadoInstanceToApi),
  };
}

function structureRevisionFromApi(
  raw: Record<string, unknown>,
): import('@granete/domain').StructureRevision {
  const w = num(raw.width_mm ?? raw.widthMm);
  const h = num(raw.height_mm ?? raw.heightMm);
  const d = num(raw.depth_mm ?? raw.depthMm);
  const hasDims = w > 0 || h > 0 || d > 0;
  const componentsRaw = raw.components;
  const presetsRaw = raw.presets;
  const agregadosRaw = raw.agregados;
  return {
    revision: num(raw.revision, 1),
    code: str(raw.code),
    name: str(raw.name),
    externalDims: hasDims ? { width: w, height: h, depth: d } : undefined,
    components: Array.isArray(componentsRaw)
      ? (componentsRaw as Record<string, unknown>[]).map(componentInstanceFromApi)
      : undefined,
    presets: Array.isArray(presetsRaw)
      ? (presetsRaw as Record<string, unknown>[]).map(presetFromApi)
      : undefined,
    agregados: Array.isArray(agregadosRaw)
      ? (agregadosRaw as Record<string, unknown>[]).map(agregadoInstanceFromApi)
      : undefined,
  };
}

export function structureToApi(st: import('@granete/domain').Structure): Record<string, unknown> {
  // #108 — `revision` defaults to 1 when absent (domain normalizes the same way
  // via `structureRevision`). Always emit it so the Go side never sees a zero
  // revision from legacy FE payloads.
  const revision = st.revision ?? 1;
  return {
    id: st.id,
    code: st.code,
    name: st.name,
    width_mm: st.externalDims?.width ?? 0,
    height_mm: st.externalDims?.height ?? 0,
    depth_mm: st.externalDims?.depth ?? 0,
    notes: st.notes ?? '',
    active: st.active !== false,
    revision,
    history: (st.history ?? []).map(structureRevisionToApi),
    components: (st.components ?? []).map(componentInstanceToApi),
    presets: (st.presets ?? []).map(presetToApi),
    agregados: (st.agregados ?? []).map(agregadoInstanceToApi),
    // F129 joint drilling override; null = taller defaults.
    joint_drilling_rules: st.jointDrillingRules
      ? (JSON.parse(JSON.stringify(st.jointDrillingRules)) as Record<string, unknown>)
      : null,
  };
}

export function structureFromApi(raw: Record<string, unknown>): import('@granete/domain').Structure {
  const w = num(raw.width_mm ?? raw.widthMm);
  const h = num(raw.height_mm ?? raw.heightMm);
  const d = num(raw.depth_mm ?? raw.depthMm);
  const hasDims = w > 0 || h > 0 || d > 0;
  const activeRaw = raw.active;
  const componentsRaw = raw.components;
  const presetsRaw = raw.presets;
  const agregadosRaw = raw.agregados;
  const revisionRaw = raw.revision;
  const historyRaw = raw.history;
  const jointRulesRaw = raw.joint_drilling_rules ?? raw.jointDrillingRules;
  const jointDrillingRules =
    jointRulesRaw && typeof jointRulesRaw === 'object' && !Array.isArray(jointRulesRaw)
      ? (jointRulesRaw as import('@granete/domain').Structure['jointDrillingRules'])
      : undefined;
  const history = Array.isArray(historyRaw)
    ? (historyRaw as Record<string, unknown>[]).map(structureRevisionFromApi)
    : undefined;
  return {
    id: str(raw.id),
    code: str(raw.code),
    name: str(raw.name),
    notes: str(raw.notes) || undefined,
    externalDims: hasDims ? { width: w, height: h, depth: d } : undefined,
    active: activeRaw === false ? false : true,
    // #108 — default to 1 when the API payload omits `revision` (legacy rows).
    revision: typeof revisionRaw === 'number' && Number.isFinite(revisionRaw)
      ? revisionRaw
      : 1,
    // Keep `history` undefined when absent so empty arrays don't pollute JSON.
    history: history && history.length > 0 ? history : undefined,
    components: Array.isArray(componentsRaw)
      ? (componentsRaw as Record<string, unknown>[]).map(componentInstanceFromApi)
      : undefined,
    presets: Array.isArray(presetsRaw)
      ? (presetsRaw as Record<string, unknown>[]).map(presetFromApi)
      : undefined,
    agregados: Array.isArray(agregadosRaw)
      ? (agregadosRaw as Record<string, unknown>[]).map(agregadoInstanceFromApi)
      : undefined,
    jointDrillingRules,
  };
}

// --- Components (F050 / #101) ---

export function componentToApi(c: Component): Record<string, unknown> {
  const lengthFormula =
    c.geometry.kind === 'rectangular_board' ? c.geometry.lengthFormula : undefined;
  const widthFormula =
    c.geometry.kind === 'rectangular_board' ? c.geometry.widthFormula : undefined;
  // #1052 slice 1: mirror the backend normalization — a block with no fields
  // set is never sent, so the API never sees a phantom override.
  const construction =
    c.construction &&
    (c.construction.constructiveRole ||
      c.construction.joinerySystemId ||
      (c.construction.connectionFaces && c.construction.connectionFaces.length > 0))
      ? {
          constructive_role: c.construction.constructiveRole ?? '',
          connection_faces: c.construction.connectionFaces
            ? [...c.construction.connectionFaces]
            : [],
          joinery_system_id: c.construction.joinerySystemId ?? '',
        }
      : undefined;
  return {
    id: c.id,
    code: c.code,
    name: c.name,
    placement: c.placement,
    geometry_kind: c.geometry.kind,
    length_mm: c.geometry.lengthMm,
    width_mm: c.geometry.widthMm,
    thickness_mm: c.geometry.thicknessMm,
    length_formula: lengthFormula ?? '',
    width_formula: widthFormula ?? '',
    x_formula: c.xFormula ?? '',
    y_formula: c.yFormula ?? '',
    z_formula: c.zFormula ?? '',
    // null = unset (placement heuristics); 0 is a valid explicit rotation
    rotate_x: c.rotateX !== undefined ? c.rotateX : null,
    rotate_y: c.rotateY !== undefined ? c.rotateY : null,
    rotate_z: c.rotateZ !== undefined ? c.rotateZ : null,
    default_edges: c.defaultEdges.map((e) => ({ side: e.side, enabled: e.enabled })),
    option_roles: [...c.optionRoles],
    construction,
    notes: c.notes ?? '',
    active: c.active,
  };
}

export function componentFromApi(raw: Record<string, unknown>): Component {
  const placement = str(raw.placement, 'base') as ComponentPlacement;
  const edgesRaw = raw.default_edges ?? raw.defaultEdges;
  const rolesRaw = raw.option_roles ?? raw.optionRoles;
  const lengthFormula = str(raw.length_formula ?? raw.lengthFormula) || undefined;
  const widthFormula = str(raw.width_formula ?? raw.widthFormula) || undefined;
  const xFormula = str(raw.x_formula ?? raw.xFormula) || undefined;
  const yFormula = str(raw.y_formula ?? raw.yFormula) || undefined;
  const zFormula = str(raw.z_formula ?? raw.zFormula) || undefined;
  const rotateX = optionalRotate(raw.rotate_x ?? raw.rotateX);
  const rotateY = optionalRotate(raw.rotate_y ?? raw.rotateY);
  const rotateZ = optionalRotate(raw.rotate_z ?? raw.rotateZ);
  // #1052 slice 1: the backend normalizes empty blocks to NULL — an absent
  // or empty construction block reads as undefined (inherit everything).
  let construction: Component['construction'];
  const constructionRaw = raw.construction;
  if (constructionRaw && typeof constructionRaw === 'object' && !Array.isArray(constructionRaw)) {
    const block = constructionRaw as Record<string, unknown>;
    const facesRaw = block.connection_faces ?? block.connectionFaces;
    const faces = Array.isArray(facesRaw)
      ? facesRaw.filter((f): f is ConnectionFace => typeof f === 'string' && f !== '')
      : [];
    const role = str(block.constructive_role ?? block.constructiveRole);
    const system = str(block.joinery_system_id ?? block.joinerySystemId);
    if (role || system || faces.length > 0) {
      construction = {
        constructiveRole: (role || undefined) as ConstructiveRole | undefined,
        connectionFaces: faces.length > 0 ? faces : undefined,
        joinerySystemId: (system || undefined) as JoinerySystemId | undefined,
      };
    }
  }
  return {
    id: str(raw.id),
    code: str(raw.code),
    name: str(raw.name),
    placement,
    geometry: {
      kind: (str(raw.geometry_kind ?? raw.geometryKind, 'rectangular_board') as Component['geometry']['kind']),
      lengthMm: num(raw.length_mm ?? raw.lengthMm),
      widthMm: num(raw.width_mm ?? raw.widthMm),
      thicknessMm: num(raw.thickness_mm ?? raw.thicknessMm),
      lengthFormula,
      widthFormula,
    },
    defaultEdges: Array.isArray(edgesRaw)
      ? (edgesRaw as Record<string, unknown>[]).map((e) => ({
          side: str(e.side, 'L1') as EdgeAssignment['side'],
          enabled: bool(e.enabled),
        }))
      : [],
    optionRoles: Array.isArray(rolesRaw)
      ? (rolesRaw as string[])
      : [],
    construction,
    notes: str(raw.notes) || undefined,
    active: bool(raw.active, true),
    xFormula,
    yFormula,
    zFormula,
    rotateX,
    rotateY,
    rotateZ,
  };
}

// --- Customers ---

export function customerToApi(c: Customer): Record<string, unknown> {
  return {
    id: c.id,
    name: c.name,
    email: c.email ?? '',
    phone: c.phone ?? '',
    address: c.address ?? '',
    notes: c.notes ?? '',
    active: c.active,
    owner_user_id: c.ownerUserId ?? '',
  };
}

export function customerFromApi(raw: Record<string, unknown>): Customer {
  const owner = str(raw.owner_user_id ?? raw.ownerUserId);
  return {
    id: str(raw.id),
    name: str(raw.name),
    email: str(raw.email) || undefined,
    phone: str(raw.phone) || undefined,
    address: str(raw.address) || undefined,
    notes: str(raw.notes) || undefined,
    active: bool(raw.active, true),
    ownerUserId: owner || undefined,
  };
}

// --- Projects ---

function wallOpeningToApi(o: {
  id: string;
  kind: string;
  offsetMm: number;
  widthMm: number;
  heightMm?: number;
  sillMm?: number;
}): Record<string, unknown> {
  return {
    id: o.id,
    kind: o.kind,
    offset_mm: o.offsetMm,
    width_mm: o.widthMm,
    height_mm: o.heightMm === undefined ? null : o.heightMm,
    sill_mm: o.sillMm === undefined ? null : o.sillMm,
  };
}

function wallOpeningFromApi(o: unknown): {
  id: string;
  kind: 'window' | 'door' | 'pass';
  offsetMm: number;
  widthMm: number;
  heightMm?: number;
  sillMm?: number;
} | undefined {
  const or = o as Record<string, unknown>;
  const kind = str(or.kind);
  if (kind !== 'window' && kind !== 'door' && kind !== 'pass') return undefined;
  const height = or.height_mm ?? or.heightMm;
  const sill = or.sill_mm ?? or.sillMm;
  return {
    id: str(or.id),
    kind,
    offsetMm: num(or.offset_mm ?? or.offsetMm, 0),
    widthMm: num(or.width_mm ?? or.widthMm, 0),
    ...(height === null || height === undefined || height === ''
      ? {}
      : { heightMm: num(height) }),
    ...(sill === null || sill === undefined || sill === ''
      ? {}
      : { sillMm: num(sill) }),
  };
}

function kitchenWallToApi(w: {
  id: string;
  name?: string;
  lengthMm: number;
  angleDeg: number;
  originXMm?: number;
  originYMm?: number;
  wallMaterialId?: string;
  openings?: readonly {
    id: string;
    kind: string;
    offsetMm: number;
    widthMm: number;
    heightMm?: number;
    sillMm?: number;
  }[];
}): Record<string, unknown> {
  return {
    id: w.id,
    name: w.name ?? '',
    length_mm: w.lengthMm,
    angle_deg: w.angleDeg,
    origin_x_mm: w.originXMm ?? null,
    origin_y_mm: w.originYMm ?? null,
    wall_material_id: w.wallMaterialId ?? null,
    openings: (w.openings ?? []).map(wallOpeningToApi),
  };
}

function kitchenPlacementToApi(p: {
  itemId: string;
  instanceIndex: number;
  wallId: string;
  offsetMm: number;
  elevation: string;
  baseClearanceMm?: number;
  mode?: string;
  freeXMm?: number;
  freeYMm?: number;
  freeYawDeg?: number;
}): Record<string, unknown> {
  return {
    item_id: p.itemId,
    instance_index: p.instanceIndex,
    wall_id: p.wallId,
    offset_mm: p.offsetMm,
    elevation: p.elevation,
    base_clearance_mm:
      p.baseClearanceMm === undefined ? null : p.baseClearanceMm,
    mode: p.mode ?? 'wall',
    free_x_mm: p.freeXMm === undefined ? null : p.freeXMm,
    free_y_mm: p.freeYMm === undefined ? null : p.freeYMm,
    free_yaw_deg: p.freeYawDeg === undefined ? null : p.freeYawDeg,
  };
}

function kitchenUnderlayToApi(
  u: NonNullable<Project['kitchenLayout']>['underlay'],
): Record<string, unknown> | null {
  if (!u) return null;
  return {
    image_url: u.imageUrl,
    width_mm: u.widthMm,
    height_mm: u.heightMm,
    origin_x_mm: u.originXMm ?? null,
    origin_y_mm: u.originYMm ?? null,
    opacity: u.opacity ?? null,
    file_name: u.fileName ?? null,
  };
}

function kitchenUnderlayFromApi(
  raw: unknown,
): NonNullable<Project['kitchenLayout']>['underlay'] | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const row = raw as Record<string, unknown>;
  const imageUrl = str(row.image_url ?? row.imageUrl);
  if (!imageUrl) return undefined;
  const widthMm = Math.max(1, Math.round(num(row.width_mm ?? row.widthMm, 5000)));
  const heightMm = Math.max(
    1,
    Math.round(num(row.height_mm ?? row.heightMm, 4000)),
  );
  const ox = row.origin_x_mm ?? row.originXMm;
  const oy = row.origin_y_mm ?? row.originYMm;
  const op = row.opacity;
  const fileName = str(row.file_name ?? row.fileName) || undefined;
  return {
    imageUrl,
    widthMm,
    heightMm,
    ...(ox === null || ox === undefined || ox === ''
      ? {}
      : { originXMm: num(ox) }),
    ...(oy === null || oy === undefined || oy === ''
      ? {}
      : { originYMm: num(oy) }),
    ...(op === null || op === undefined || op === ''
      ? {}
      : { opacity: Math.min(1, Math.max(0, num(op))) }),
    ...(fileName ? { fileName } : {}),
  };
}

function kitchenLayoutToApi(
  layout: Project['kitchenLayout'],
): Record<string, unknown> | null {
  if (!layout) return null;
  return {
    walls: layout.walls.map(kitchenWallToApi),
    placements: layout.placements.map(kitchenPlacementToApi),
    base_clearance_mm:
      layout.baseClearanceMm === undefined ? null : layout.baseClearanceMm,
    wall_cabinet_z_mm:
      layout.wallCabinetZMm === undefined ? null : layout.wallCabinetZMm,
    show_countertop:
      layout.showCountertop === undefined ? null : layout.showCountertop,
    countertop_material_id:
      layout.countertopMaterialId === undefined ? null : layout.countertopMaterialId,
    floor_material_id:
      layout.floorMaterialId === undefined ? null : layout.floorMaterialId,
    wall_material_id:
      layout.wallMaterialId === undefined ? null : layout.wallMaterialId,
    ceiling_material_id:
      layout.ceilingMaterialId === undefined ? null : layout.ceilingMaterialId,
    show_ceiling:
      layout.showCeiling === undefined ? null : layout.showCeiling,
    underlay: kitchenUnderlayToApi(layout.underlay),
    active_space_id: layout.activeSpaceId ?? null,
    spaces: layout.spaces?.length
      ? layout.spaces.map((s) => ({
          id: s.id,
          name: s.name,
          walls: s.walls.map(kitchenWallToApi),
          placements: s.placements.map(kitchenPlacementToApi),
          base_clearance_mm:
            s.baseClearanceMm === undefined ? null : s.baseClearanceMm,
          wall_cabinet_z_mm:
            s.wallCabinetZMm === undefined ? null : s.wallCabinetZMm,
          show_countertop:
            s.showCountertop === undefined ? null : s.showCountertop,
          countertop_material_id: s.countertopMaterialId ?? null,
          floor_material_id: s.floorMaterialId ?? null,
          wall_material_id: s.wallMaterialId ?? null,
          ceiling_material_id: s.ceilingMaterialId ?? null,
          show_ceiling: s.showCeiling === undefined ? null : s.showCeiling,
          underlay: kitchenUnderlayToApi(s.underlay),
        }))
      : null,
  };
}

function kitchenWallFromApi(w: unknown): {
  id: string;
  name?: string;
  lengthMm: number;
  angleDeg: number;
  originXMm?: number;
  originYMm?: number;
  wallMaterialId?: string;
  openings?: readonly {
    id: string;
    kind: 'window' | 'door' | 'pass';
    offsetMm: number;
    widthMm: number;
    heightMm?: number;
    sillMm?: number;
  }[];
} {
  const wr = w as Record<string, unknown>;
  const ox = wr.origin_x_mm ?? wr.originXMm;
  const oy = wr.origin_y_mm ?? wr.originYMm;
  const wMatId = str(wr.wall_material_id ?? wr.wallMaterialId);
  const openings = (Array.isArray(wr.openings) ? wr.openings : [])
    .map(wallOpeningFromApi)
    .filter((o): o is NonNullable<typeof o> => o !== undefined);
  return {
    id: str(wr.id),
    name: str(wr.name) || undefined,
    lengthMm: num(wr.length_mm ?? wr.lengthMm, 1),
    angleDeg: num(wr.angle_deg ?? wr.angleDeg),
    originXMm:
      ox === null || ox === undefined || ox === '' ? undefined : num(ox),
    originYMm:
      oy === null || oy === undefined || oy === '' ? undefined : num(oy),
    ...(wMatId ? { wallMaterialId: wMatId } : {}),
    ...(openings.length > 0 ? { openings } : {}),
  };
}

function kitchenPlacementFromApi(p: unknown): {
  itemId: string;
  instanceIndex: number;
  wallId: string;
  offsetMm: number;
  elevation: 'floor' | 'wall';
  baseClearanceMm?: number;
  mode?: 'free';
  freeXMm?: number;
  freeYMm?: number;
  freeYawDeg?: number;
} {
  const pr = p as Record<string, unknown>;
  const elev = str(pr.elevation, 'floor');
  const bcRaw = pr.base_clearance_mm ?? pr.baseClearanceMm;
  const baseClearanceMm =
    bcRaw === null || bcRaw === undefined || bcRaw === ''
      ? undefined
      : Math.max(0, Math.round(num(bcRaw)));
  const modeRaw = str(pr.mode, 'wall');
  const mode = modeRaw === 'free' ? ('free' as const) : ('wall' as const);
  const fx = pr.free_x_mm ?? pr.freeXMm;
  const fy = pr.free_y_mm ?? pr.freeYMm;
  const fyaw = pr.free_yaw_deg ?? pr.freeYawDeg;
  return {
    itemId: str(pr.item_id ?? pr.itemId),
    instanceIndex: Math.max(
      0,
      Math.floor(num(pr.instance_index ?? pr.instanceIndex)),
    ),
    wallId: str(pr.wall_id ?? pr.wallId),
    offsetMm: num(pr.offset_mm ?? pr.offsetMm),
    elevation: (elev === 'wall' ? 'wall' : 'floor') as 'floor' | 'wall',
    ...(baseClearanceMm === undefined ? {} : { baseClearanceMm }),
    ...(mode === 'free' ? { mode: 'free' as const } : {}),
    ...(fx === null || fx === undefined || fx === ''
      ? {}
      : { freeXMm: num(fx) }),
    ...(fy === null || fy === undefined || fy === ''
      ? {}
      : { freeYMm: num(fy) }),
    ...(fyaw === null || fyaw === undefined || fyaw === ''
      ? {}
      : { freeYawDeg: num(fyaw) }),
  };
}

function optionalPlanMm(
  raw: unknown,
): number | undefined {
  if (raw === null || raw === undefined || raw === '') return undefined;
  return Math.max(0, Math.round(num(raw)));
}

function kitchenLayoutFromApi(
  raw: unknown,
): Project['kitchenLayout'] | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const row = raw as Record<string, unknown>;
  const wallsRaw = Array.isArray(row.walls) ? row.walls : [];
  const placementsRaw = Array.isArray(row.placements) ? row.placements : [];
  const walls = wallsRaw.map(kitchenWallFromApi);
  const placements = placementsRaw.map(kitchenPlacementFromApi);

  const spacesRaw = Array.isArray(row.spaces) ? row.spaces : [];
  const spaces = spacesRaw.map((s) => {
    const sr = s as Record<string, unknown>;
    const sWalls = Array.isArray(sr.walls) ? sr.walls.map(kitchenWallFromApi) : [];
    const sPlacements = Array.isArray(sr.placements)
      ? sr.placements.map(kitchenPlacementFromApi)
      : [];
    const sBc = optionalPlanMm(sr.base_clearance_mm ?? sr.baseClearanceMm);
    const sWz = optionalPlanMm(sr.wall_cabinet_z_mm ?? sr.wallCabinetZMm);
    const sCt = sr.show_countertop ?? sr.showCountertop;
    const sCtM = str(sr.countertop_material_id ?? sr.countertopMaterialId);
    const sFloorM = str(sr.floor_material_id ?? sr.floorMaterialId);
    const sWallM = str(sr.wall_material_id ?? sr.wallMaterialId);
    const sCeilM = str(sr.ceiling_material_id ?? sr.ceilingMaterialId);
    const sCeil = sr.show_ceiling ?? sr.showCeiling;
    const sUnderlay = kitchenUnderlayFromApi(sr.underlay);
    return {
      id: str(sr.id),
      name: str(sr.name) || 'Espacio',
      walls: sWalls,
      placements: sPlacements,
      ...(sBc === undefined ? {} : { baseClearanceMm: sBc }),
      ...(sWz === undefined ? {} : { wallCabinetZMm: sWz }),
      ...(sCt === null || sCt === undefined || sCt === ''
        ? {}
        : { showCountertop: Boolean(sCt) }),
      ...(sCtM ? { countertopMaterialId: sCtM } : {}),
      ...(sFloorM ? { floorMaterialId: sFloorM } : {}),
      ...(sWallM ? { wallMaterialId: sWallM } : {}),
      ...(sCeilM ? { ceilingMaterialId: sCeilM } : {}),
      ...(sCeil === null || sCeil === undefined || sCeil === ''
        ? {}
        : { showCeiling: Boolean(sCeil) }),
      ...(sUnderlay ? { underlay: sUnderlay } : {}),
    };
  });

  const hasSpaces = spaces.length > 0;
  const hasTop = walls.length > 0 || placements.length > 0;
  if (!hasSpaces && !hasTop) return undefined;

  const layoutBc = optionalPlanMm(row.base_clearance_mm ?? row.baseClearanceMm);
  const wallCabinetZMm = optionalPlanMm(
    row.wall_cabinet_z_mm ?? row.wallCabinetZMm,
  );
  const ctRaw = row.show_countertop ?? row.showCountertop;
  const showCountertop =
    ctRaw === null || ctRaw === undefined || ctRaw === ''
      ? undefined
      : Boolean(ctRaw);
  const ctMatRaw = row.countertop_material_id ?? row.countertopMaterialId;
  const countertopMaterialId =
    ctMatRaw === null || ctMatRaw === undefined || ctMatRaw === ''
      ? undefined
      : str(ctMatRaw);
  const activeSpaceIdRaw = row.active_space_id ?? row.activeSpaceId;
  const activeSpaceId =
    activeSpaceIdRaw === null ||
    activeSpaceIdRaw === undefined ||
    activeSpaceIdRaw === ''
      ? undefined
      : str(activeSpaceIdRaw);

  const underlay = kitchenUnderlayFromApi(row.underlay);

  return {
    walls,
    placements,
    ...(layoutBc === undefined ? {} : { baseClearanceMm: layoutBc }),
    ...(wallCabinetZMm === undefined ? {} : { wallCabinetZMm }),
    ...(showCountertop === undefined ? {} : { showCountertop }),
    ...(countertopMaterialId ? { countertopMaterialId } : {}),
    ...(underlay ? { underlay } : {}),
    ...(hasSpaces ? { spaces } : {}),
    ...(activeSpaceId ? { activeSpaceId } : {}),
  };
}

const MEASURE_DEFAULT_TYPES = new Set(['inferior', 'superior', 'alto']);

/**
 * Serialize Project.measureDefaults to the API shape (#109). Drops types whose
 * dims are all empty; returns null when the whole map is empty.
 */
function measureDefaultsToApi(
  defaults: Project['measureDefaults'],
): Record<string, { depth?: number; height?: number }> | null {
  if (!defaults) return null;
  const out: Record<string, { depth?: number; height?: number }> = {};
  for (const [type, dims] of Object.entries(defaults)) {
    if (!MEASURE_DEFAULT_TYPES.has(type)) continue;
    if (!dims) continue;
    const entry: { depth?: number; height?: number } = {};
    if (typeof dims.depth === 'number' && Number.isFinite(dims.depth)) {
      entry.depth = dims.depth;
    }
    if (typeof dims.height === 'number' && Number.isFinite(dims.height)) {
      entry.height = dims.height;
    }
    if (entry.depth !== undefined || entry.height !== undefined) {
      out[type] = entry;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Parse Project.measureDefaults from the API shape (#109). Accepts snake or
 * camel key; returns undefined for empty/invalid input.
 */
function measureDefaultsFromApi(
  raw: unknown,
): Project['measureDefaults'] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const src = raw as Record<string, unknown>;
  const out: {
    [type in 'inferior' | 'superior' | 'alto']?: {
      depth?: number;
      height?: number;
    };
  } = {};
  for (const type of MEASURE_DEFAULT_TYPES) {
    const entry = src[type] as
      | { depth?: unknown; height?: unknown }
      | undefined;
    if (!entry || typeof entry !== 'object') continue;
    const dims: { depth?: number; height?: number } = {};
    const depth = num(entry.depth);
    if (depth > 0) dims.depth = depth;
    const height = num(entry.height);
    if (height > 0) dims.height = height;
    if (dims.depth !== undefined || dims.height !== undefined) {
      (out as Record<string, { depth?: number; height?: number }>)[type] = dims;
    }
  }
  return Object.keys(out).length > 0
    ? (out as Project['measureDefaults'])
    : undefined;
}

function priceSnapshotToApi(
  snapshot: QuotePriceSnapshot | undefined,
): Record<string, unknown> | null {
  if (!snapshot) return null;
  return {
    captured_at: snapshot.capturedAt,
    breakdown: {
      materials_cost: snapshot.breakdown.materialsCost,
      edge_total: snapshot.breakdown.edgeTotal,
      hardware_total: snapshot.breakdown.hardwareTotal,
      direct_cost: snapshot.breakdown.directCost,
      labor_modular: snapshot.breakdown.laborModular,
      labor_fixed_cost: snapshot.breakdown.laborFixedCost,
      margin_factor: snapshot.breakdown.marginFactor,
      sale_price: snapshot.breakdown.salePrice,
    },
    material_cost_per_m2: snapshot.materialCostPerM2
      ? { ...snapshot.materialCostPerM2 }
      : undefined,
    edge_cost_per_ml: snapshot.edgeCostPerMl
      ? { ...snapshot.edgeCostPerMl }
      : undefined,
    hardware_cost_per_unit: snapshot.hardwareCostPerUnit
      ? { ...snapshot.hardwareCostPerUnit }
      : undefined,
  };
}

export function priceSnapshotFromApi(
  raw: unknown,
): QuotePriceSnapshot | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const s = raw as Record<string, unknown>;
  const rawBreakdown = (s.breakdown ?? {}) as Record<string, unknown>;
  return {
    capturedAt: str(s.captured_at ?? s.capturedAt, new Date().toISOString()),
    breakdown: {
      materialsCost: num(rawBreakdown.materials_cost ?? rawBreakdown.materialsCost),
      edgeTotal: num(rawBreakdown.edge_total ?? rawBreakdown.edgeTotal),
      hardwareTotal: num(rawBreakdown.hardware_total ?? rawBreakdown.hardwareTotal),
      directCost: num(rawBreakdown.direct_cost ?? rawBreakdown.directCost),
      laborModular: num(rawBreakdown.labor_modular ?? rawBreakdown.laborModular),
      laborFixedCost: num(rawBreakdown.labor_fixed_cost ?? rawBreakdown.laborFixedCost),
      marginFactor: num(rawBreakdown.margin_factor ?? rawBreakdown.marginFactor, 1.35),
      salePrice: num(rawBreakdown.sale_price ?? rawBreakdown.salePrice),
    },
    materialCostPerM2: s.material_cost_per_m2 as Record<string, number> | undefined,
    edgeCostPerMl: s.edge_cost_per_ml as Record<string, number> | undefined,
    hardwareCostPerUnit: s.hardware_cost_per_unit as Record<string, number> | undefined,
  };
}

/**
 * #1704 — project_items.custom_dims → ItemCustomDims. Only a complete triple
 * of positive finite measures is an item measure; null/absent means the item
 * uses its preset/module envelope. A malformed value fails loudly instead of
 * silently pricing the envelope.
 */
function customDimsFromApi(raw: unknown): { customDims?: ProjectItem['customDims'] } {
  if (raw === null || raw === undefined) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('custom_dims inválido en el ítem del proyecto');
  }
  const dims = raw as Record<string, unknown>;
  // The server stores whole millimetres (Go int); a fraction is malformed.
  const read = (key: string): number => {
    const value = dims[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
      throw new Error(`custom_dims inválido en el ítem del proyecto: ${key}`);
    }
    return value;
  };
  return { customDims: { widthMm: read('widthMm'), heightMm: read('heightMm'), depthMm: read('depthMm') } };
}

export function projectToApi(p: Project): Record<string, unknown> {
  return {
    ...(p.sourceTemplateId ? { source_template_id: p.sourceTemplateId } : {}),
    id: p.id,
    name: p.name,
    customer_id: p.customerId,
    organization_id: p.organizationId ?? '',
    sales_organization_id: p.salesOrganizationId ?? '',
    manufacturing_organization_id: p.manufacturingOrganizationId ?? '',
    created_by: p.createdBy ?? '',
    owner_user_id: p.ownerUserId ?? '',
    assigned_engineer_id: p.assignedEngineerId ?? '',
    technical_status: p.technicalStatus ?? 'pending_assignment',
    survey_completed_at: p.surveyCompletedAt ?? null,
    installation_scheduled_date: p.installationScheduledDate ?? null,
    currency: p.currency,
    margin_factor: p.marginFactor,
    labor_fixed_cost: p.laborFixedCost,
    authoring_surface: p.authoringSurface ?? 'sketchup',
    status: p.status,
    // OC-011 — commercial status outcome
    commercial_status: p.commercialStatus ?? null,
    notes: p.notes ?? null,
    project_level_choices: { ...(p.projectLevelChoices ?? {}) },
    measure_defaults: measureDefaultsToApi(p.measureDefaults),
    kitchen_layout: kitchenLayoutToApi(p.kitchenLayout),
    price_snapshot: priceSnapshotToApi(p.priceSnapshot),
    plan_edit_session: p.planEditSession
      ? {
          user_id: p.planEditSession.userId,
          user_name: p.planEditSession.userName,
          expires_at: p.planEditSession.expiresAt,
        }
      : null,
    nesting_import: p.nestingImport
      ? {
          imported_at: p.nestingImport.importedAt,
          source_name: p.nestingImport.sourceName ?? '',
          rows: p.nestingImport.rows.map((r) => ({
            material_code: r.materialCode,
            sheets_used: r.sheetsUsed,
            area_m2: r.areaM2 ?? null,
          })),
        }
      : null,
    cut_plan: p.cutPlan ? JSON.parse(JSON.stringify(p.cutPlan)) : null,
    installation_checklist: p.installationChecklist
      ? p.installationChecklist.map((c) => ({
          id: c.id,
          label: c.label,
          done: c.done,
        }))
      : null,
    items: p.items.map((item) => ({
      id: item.id,
      module_id: item.moduleId,
      quantity: item.quantity,
      option_choices: { ...item.optionChoices },
      option_finishes:
        item.optionFinishes && Object.keys(item.optionFinishes).length > 0
          ? { ...item.optionFinishes }
          : null,
      measure_preset_id: item.measurePresetId ?? '',
      // F087 — base treatment override; '' = module default.
      base_mode: item.baseMode ?? '',
      // #108 — null when unpinned (live revision). 0 is not a valid revision,
      // but we still emit it verbatim if someone sets it; the resolver rejects
      // unknown pins loudly rather than silently degrading.
      structure_revision_pin: item.structureRevisionPin ?? null,
      // PROD-3.1 — shop-floor status (omit when pending/undefined)
      floor_status: item.floorStatus ?? null,
      // #1704 — the item's own measures (project_items.custom_dims). The
      // server prices and freezes quotes from them; null clears them so the
      // item goes back to its preset/module envelope.
      custom_dims: item.customDims
        ? {
            widthMm: item.customDims.widthMm,
            heightMm: item.customDims.heightMm,
            depthMm: item.customDims.depthMm,
          }
        : null,
    })),
    // PROD-3.2 — factory OP revision tracking
    production: p.production
      ? {
          revision: p.production.revision,
          revision_at: p.production.revisionAt,
          fingerprint: p.production.fingerprint ?? '',
          last_export_revision: p.production.lastExportRevision ?? null,
          last_export_at: p.production.lastExportAt ?? '',
          last_export_fingerprint: p.production.lastExportFingerprint ?? '',
        }
      : null,
    // F092 — shop-floor transition log (server upserts by id)
    floor_events: (p.floorEvents ?? []).map((e) => ({
      id: e.id,
      item_id: e.itemId,
      from_status: e.from,
      to_status: e.to,
      at: e.at,
      by_user_id: e.byUserId ?? null,
      by_name: e.byName ?? null,
      source: e.source,
      note: e.note ?? null,
    })),
    // Engineering lifecycle log (roadmap-screens 2a.4 — was never persisted,
    // the status died on reload).
    engineering_log: p.engineeringLog
      ? {
          started_by: p.engineeringLog.startedBy,
          started_at: p.engineeringLog.startedAt,
          generated_by: p.engineeringLog.generatedBy ?? null,
          generated_at: p.engineeringLog.generatedAt ?? null,
          sent_to_production_by: p.engineeringLog.sentToProductionBy ?? null,
          sent_to_production_at: p.engineeringLog.sentToProductionAt ?? null,
          revision: p.engineeringLog.revision,
        }
      : null,
    // Process stage gating — Almacén's explicit "materials complete" stamp.
    materials_release: p.materialsRelease
      ? {
          released_by: p.materialsRelease.releasedBy,
          released_at: p.materialsRelease.releasedAt,
        }
      : null,
    // OC-020 — design revisions
    design_revisions: p.designRevisions ? p.designRevisions.map(designRevisionToApi) : null,
    // OC-021 — multi-role approvals
    approvals: p.approvals ? p.approvals.map(approvalToApi) : null,
    // OC-022 — explicit production release record
    production_release: p.productionRelease ? productionReleaseToApi(p.productionRelease) : null,
    // OC-024 — change orders
    change_orders: p.changeOrders ? p.changeOrders.map(changeOrderToApi) : null,
    // OC-030 — physical part instances
    part_instances: p.partInstances ? p.partInstances.map(partInstanceToApi) : null,
    // OC-033 — physical module units
    module_units: p.moduleUnits ? p.moduleUnits.map(moduleUnitToApi) : null,
    // OC-070 — installation job (server ignores it on the aggregate PUT;
    // included so a GET roundtrip is lossless).
    installation: p.installation ? installationJobToApi(p.installation) : null,
    // OC-050..054 — material planning (server ignores it on the aggregate PUT;
    // the materials endpoints are the only writers).
    material_planning: p.materialPlanning ? materialPlanningToApi(p.materialPlanning) : null,
    // OC-060..062 — quality job (same: quality endpoints are the only writers).
    quality: p.quality ? qualityJobToApi(p.quality) : null,
    // OC-080..084 — job costing (same: costing endpoints are the only writers).
    costing: p.costing ? jobCostingToApi(p.costing) : null,
    // OC-040/041 — structured site survey (survey endpoints are the only writers).
    site_survey: p.siteSurvey ? siteSurveyToApi(p.siteSurvey) : null,
    // OC-010 — lifecycle append-only event stream
    events: (p.events ?? []).map((e) => projectEventToApi(e)),
  };
}

export function projectFromApi(raw: Record<string, unknown>): Project {
  const itemsRaw = Array.isArray(raw.items) ? raw.items : [];
  const status = str(raw.status, 'draft') as ProjectStatus;
  const levelRaw =
    raw.project_level_choices ?? raw.projectLevelChoices;
  const projectLevelChoices =
    levelRaw && typeof levelRaw === 'object' && !Array.isArray(levelRaw)
      ? (levelRaw as Project['projectLevelChoices'])
      : undefined;
  const ownerUserId =
    str(raw.owner_user_id ?? raw.ownerUserId) || undefined;
  const assignedEngineerId =
    str(raw.assigned_engineer_id ?? raw.assignedEngineerId) || undefined;
  const technicalStatusRaw =
    str(raw.technical_status ?? raw.technicalStatus) || 'pending_assignment';
  const surveyCompletedAt =
    str(raw.survey_completed_at ?? raw.surveyCompletedAt) || undefined;
  const installationScheduledDate =
    str(raw.installation_scheduled_date ?? raw.installationScheduledDate) || undefined;
  const committedDeliveryDate =
    str(raw.committed_delivery_date ?? raw.committedDeliveryDate) || undefined;
  return {
    id: str(raw.id),
    name: str(raw.name),
    customerId: str(raw.customer_id ?? raw.customerId),
    organizationId: str(raw.organization_id ?? raw.organizationId) || undefined,
    salesOrganizationId: str(raw.sales_organization_id ?? raw.salesOrganizationId) || undefined,
    manufacturingOrganizationId: str(raw.manufacturing_organization_id ?? raw.manufacturingOrganizationId) || undefined,
    createdBy: str(raw.created_by ?? raw.createdBy) || undefined,
    ownerUserId,
    assignedEngineerId,
    technicalStatus: technicalStatusRaw as ProjectTechnicalStatus,
    surveyCompletedAt,
    installationScheduledDate,
    committedDeliveryDate,
    currency: str(raw.currency, 'MXN'),
    marginFactor: num(raw.margin_factor ?? raw.marginFactor, 1.35),
    laborFixedCost: num(raw.labor_fixed_cost ?? raw.laborFixedCost),
    authoringSurface: (str(raw.authoring_surface ?? raw.authoringSurface) || 'sketchup') as Project['authoringSurface'],
    ...(str(raw.dev_mode_marked_at ?? raw.devModeMarkedAt) ? { devModeMarkedAt: str(raw.dev_mode_marked_at ?? raw.devModeMarkedAt) } : {}),
    status: (['draft', 'quoted', 'accepted', 'produced'].includes(status)
      ? status
      : 'draft') as ProjectStatus,

    notes: str(raw.notes) || undefined,
    projectLevelChoices:
      projectLevelChoices && Object.keys(projectLevelChoices).length > 0
        ? projectLevelChoices
        : undefined,
    measureDefaults: measureDefaultsFromApi(
      raw.measure_defaults ?? raw.measureDefaults,
    ),
    kitchenLayout: kitchenLayoutFromApi(
      raw.kitchen_layout ?? raw.kitchenLayout,
    ),
    planEditSession: (() => {
      const rawSes = raw.plan_edit_session ?? raw.planEditSession;
      if (!rawSes || typeof rawSes !== 'object' || Array.isArray(rawSes)) {
        return undefined;
      }
      const s = rawSes as Record<string, unknown>;
      const userId = str(s.user_id ?? s.userId);
      const userName = str(s.user_name ?? s.userName);
      const expiresAt = str(s.expires_at ?? s.expiresAt);
      if (!userId || !expiresAt) return undefined;
      return {
        userId,
        userName: userName || 'Usuario',
        expiresAt,
      };
    })(),
    nestingImport: (() => {
      const rawNest = raw.nesting_import ?? raw.nestingImport;
      if (!rawNest || typeof rawNest !== 'object' || Array.isArray(rawNest)) return undefined;
      const n = rawNest as Record<string, unknown>;
      const rowsRaw = Array.isArray(n.rows) ? n.rows : [];
      const rows = rowsRaw.map((row) => {
        const r = row as Record<string, unknown>;
        const area = r.area_m2 ?? r.areaM2;
        return {
          materialCode: str(r.material_code ?? r.materialCode),
          sheetsUsed: Math.max(0, Math.floor(num(r.sheets_used ?? r.sheetsUsed))),
          areaM2:
            area === null || area === undefined || area === ''
              ? undefined
              : num(area),
        };
      });
      if (rows.length === 0) return undefined;
      return {
        importedAt: str(n.imported_at ?? n.importedAt, new Date().toISOString()),
        sourceName: str(n.source_name ?? n.sourceName) || undefined,
        rows,
      };
    })(),
    cutPlan: (() => {
      const rawCut = raw.cut_plan ?? raw.cutPlan;
      if (!rawCut || typeof rawCut !== 'object' || Array.isArray(rawCut)) return undefined;
      return rawCut as any;
    })(),
    production: (() => {
      const rawProd = raw.production;
      if (!rawProd || typeof rawProd !== 'object' || Array.isArray(rawProd)) {
        return undefined;
      }
      const p = rawProd as Record<string, unknown>;
      const revision = Math.max(0, Math.floor(num(p.revision, 0)));
      if (revision < 1) return undefined;
      const lastExpRev = p.last_export_revision ?? p.lastExportRevision;
      return {
        revision,
        revisionAt: str(p.revision_at ?? p.revisionAt, new Date().toISOString()),
        fingerprint: str(p.fingerprint) || undefined,
        lastExportRevision:
          lastExpRev === null || lastExpRev === undefined || lastExpRev === ''
            ? undefined
            : Math.max(0, Math.floor(num(lastExpRev))),
        lastExportAt: str(p.last_export_at ?? p.lastExportAt) || undefined,
        lastExportFingerprint:
          str(p.last_export_fingerprint ?? p.lastExportFingerprint) || undefined,
      };
    })(),
    installationChecklist: (() => {
      const rawList =
        raw.installation_checklist ?? raw.installationChecklist;
      if (!Array.isArray(rawList)) return undefined;
      const items = rawList.map((row) => {
        const r = row as Record<string, unknown>;
        return {
          id: str(r.id),
          label: str(r.label),
          done: bool(r.done),
        };
      });
      return items.length > 0 ? items : undefined;
    })(),
    createdAt: str(raw.created_at ?? raw.createdAt, new Date().toISOString()),
    updatedAt: str(raw.updated_at ?? raw.updatedAt, new Date().toISOString()),
    priceSnapshot: priceSnapshotFromApi(raw.price_snapshot ?? raw.priceSnapshot),
    items: itemsRaw.map((it): ProjectItem => {
      const row = it as Record<string, unknown>;
      const choices = row.option_choices ?? row.optionChoices;
      const finishes = row.option_finishes ?? row.optionFinishes;
      const measurePresetId =
        str(row.measure_preset_id ?? row.measurePresetId) || undefined;
      const pinRaw = row.structure_revision_pin ?? row.structureRevisionPin;
      const structureRevisionPin =
        typeof pinRaw === 'number' && Number.isFinite(pinRaw) ? pinRaw : undefined;
      const floorRaw = str(row.floor_status ?? row.floorStatus);
      const floorStatus =
        floorRaw === 'pending' ||
        floorRaw === 'cut' ||
        floorRaw === 'edged' ||
        floorRaw === 'assembled' ||
        floorRaw === 'packaged' ||
        floorRaw === 'loaded' ||
        floorRaw === 'installed'
          ? (floorRaw as ProjectItem['floorStatus'])
          : undefined;
      const baseModeRaw = str(row.base_mode ?? row.baseMode);
      const baseMode = (
        ['none', 'plinth_board', 'plinth_strip', 'legs'] as const
      ).includes(baseModeRaw as never)
        ? (baseModeRaw as ProjectItem['baseMode'])
        : undefined;
      return {
        id: str(row.id),
        moduleId: str(row.module_id ?? row.moduleId),
        quantity: num(row.quantity, 1),
        optionChoices:
          choices && typeof choices === 'object' && !Array.isArray(choices)
            ? (choices as ProjectItem['optionChoices'])
            : {},
        ...(finishes && typeof finishes === 'object' && !Array.isArray(finishes)
          ? { optionFinishes: finishes as ProjectItem['optionFinishes'] }
          : {}),
        measurePresetId,
        ...(baseMode ? { baseMode } : {}),
        // #108 — undefined when null/absent (live revision). Only finite numbers
        // survive; that's what `resolveStructureRevision` expects.
        structureRevisionPin,
        floorStatus: floorStatus === 'pending' ? undefined : floorStatus,
        ...customDimsFromApi(row.custom_dims ?? row.customDims),
      };
    }),
    // F092 — shop-floor transition log (server serves it embedded; optional)
    floorEvents: floorEventsFromApi(raw.floor_events ?? raw.floorEvents),
    // Engineering lifecycle log (roadmap-screens 2a.4)
    engineeringLog: engineeringLogFromApi(raw.engineering_log ?? raw.engineeringLog),
    // Process stage gating — Almacén's materials release stamp.
    materialsRelease: materialsReleaseFromApi(
      raw.materials_release ?? raw.materialsRelease,
    ),
    // OC-020 — design revisions
    designRevisions: designRevisionsFromApi(raw.design_revisions ?? raw.designRevisions),
    // OC-021 — multi-role approvals
    approvals: approvalsFromApi(raw.approvals),
    // OC-022 — explicit production release record
    productionRelease: productionReleaseFromApi(raw.production_release ?? raw.productionRelease),
    // #577 / OPS-DT-1 — server-owned resolved release authority projection
    // (canonical first, legacy blob as pre-DT compatibility). Computed on
    // read by the API; never sent back on writes.
    resolvedProductionRelease: releaseAuthorityFromApi(
      raw.resolved_production_release ?? raw.resolvedProductionRelease,
    ),
    // #740 — durable per-release Engineering state of the resolved release
    // authority. Computed on read by the API; never sent back on writes.
    releaseEngineering: releaseEngineeringFromApi(
      raw.release_engineering ?? raw.releaseEngineering,
    ),
    // #741 — control state of the release that owns the work. Computed on
    // read by the API; never sent back on writes.
    releaseWork: releaseWorkFromApi(raw.release_work ?? raw.releaseWork),
    // #697 review — server-owned Digital Thread context projection. Computed
    // on read; never sent back on writes (the write mapper below omits it).
    hasDigitalThreadContext: (() => {
      const value = raw.has_digital_thread_context ?? raw.hasDigitalThreadContext;
      return typeof value === 'boolean' ? value : undefined;
    })(),
    // OC-024 — change orders
    changeOrders: changeOrdersFromApi(raw.change_orders ?? raw.changeOrders),
    // OC-030 — physical part instances
    partInstances: partInstancesFromApi(raw.part_instances ?? raw.partInstances),
    // OC-033 — physical module units
    moduleUnits: moduleUnitsFromApi(raw.module_units ?? raw.moduleUnits),
    // OC-070 — installation job (visits, field issues, punch, closeout)
    installation: installationJobFromApi(raw.installation),
    // OC-050..054 — material planning (requirements, reservations, release)
    materialPlanning: materialPlanningFromApi(raw.material_planning ?? raw.materialPlanning),
    // OC-060..062 — quality job (issues, rework actions, unit QC)
    quality: qualityJobFromApi(raw.quality),
    // OC-080..084 — job costing (baseline, time entries, other actuals)
    costing: jobCostingFromApi(raw.costing),
    // OC-040/041 — structured site survey (spaces, field measures, verification)
    siteSurvey: siteSurveyFromApi(raw.site_survey ?? raw.siteSurvey),
    // OC-011 — commercial status outcome
    commercialStatus: commercialStatusFromApi(
      raw.commercial_status ?? raw.commercialStatus,
    ),
    // OC-010 — lifecycle append-only event stream
    events: projectEventsFromApi(raw.events),
  };
}

export function designRevisionToApi(r: DesignRevision): Record<string, unknown> {
  return {
    id: r.id,
    project_id: r.projectId,
    revision: r.revision,
    name: r.name ?? null,
    description: r.description ?? null,
    bom_fingerprint: r.bomFingerprint,
    layout_snapshot: r.layoutSnapshot ?? null,
    created_by: r.createdBy,
    created_at: r.createdAt,
  };
}

export function designRevisionFromApi(raw: Record<string, unknown>): DesignRevision {
  return {
    id: str(raw.id),
    projectId: str(raw.project_id ?? raw.projectId),
    revision: Math.max(1, Math.floor(num(raw.revision, 1))),
    name: str(raw.name) || undefined,
    description: str(raw.description) || undefined,
    bomFingerprint: str(raw.bom_fingerprint ?? raw.bomFingerprint),
    layoutSnapshot: (raw.layout_snapshot ?? raw.layoutSnapshot) as DesignRevision['layoutSnapshot'],
    createdBy: str(raw.created_by ?? raw.createdBy),
    createdAt: str(raw.created_at ?? raw.createdAt, new Date().toISOString()),
  };
}

export function designRevisionsFromApi(raw: unknown): readonly DesignRevision[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  return raw
    .filter((r) => r && typeof r === 'object')
    .map((r) => designRevisionFromApi(r as Record<string, unknown>));
}

export function approvalToApi(a: Approval): Record<string, unknown> {
  return {
    id: a.id,
    project_id: a.projectId,
    design_revision_id: a.designRevisionId ?? null,
    type: a.type,
    status: a.status,
    notes: a.notes ?? null,
    decided_by: a.decidedBy ?? null,
    decided_at: a.decidedAt ?? null,
    created_at: a.createdAt,
  };
}

export function approvalFromApi(raw: Record<string, unknown>): Approval {
  return {
    id: str(raw.id),
    projectId: str(raw.project_id ?? raw.projectId),
    designRevisionId: str(raw.design_revision_id ?? raw.designRevisionId) || undefined,
    type: str(raw.type, 'customer') as ApprovalType,
    status: str(raw.status, 'pending') as ApprovalStatus,
    notes: str(raw.notes) || undefined,
    decidedBy: str(raw.decided_by ?? raw.decidedBy) || undefined,
    decidedAt: str(raw.decided_at ?? raw.decidedAt) || undefined,
    createdAt: str(raw.created_at ?? raw.createdAt, new Date().toISOString()),
  };
}

export function approvalsFromApi(raw: unknown): readonly Approval[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  return raw
    .filter((a) => a && typeof a === 'object')
    .map((a) => approvalFromApi(a as Record<string, unknown>));
}

export function productionReleaseToApi(pr: ProductionRelease): Record<string, unknown> {
  return {
    id: pr.id,
    project_id: pr.projectId,
    project_version: pr.projectVersion,
    design_revision_id: pr.designRevisionId,
    bom_fingerprint: pr.bomFingerprint,
    released_by: pr.releasedBy,
    released_at: pr.releasedAt,
    checks: pr.checks.map((c) => ({
      code: c.code,
      label: c.label,
      passed: c.passed,
      required: c.required,
      details: c.details ?? null,
    })),
    note: pr.note ?? null,
  };
}

export function productionReleaseFromApi(raw: unknown): ProductionRelease | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const id = str(r.id);
  if (!id) return undefined;
  const checksRaw = Array.isArray(r.checks) ? r.checks : [];
  const checks: ProductionReleaseCheck[] = checksRaw.map((check) => {
    const c = (check && typeof check === 'object' ? check : {}) as Record<string, unknown>;
    return {
      code: str(c.code) as ProductionReleaseCheckCode,
      label: str(c.label),
      passed: Boolean(c.passed),
      required: Boolean(c.required),
      details: str(c.details) || undefined,
    };
  });
  return {
    id,
    projectId: str(r.project_id ?? r.projectId),
    projectVersion: Math.max(1, Math.floor(num(r.project_version ?? r.projectVersion, 1))),
    designRevisionId: str(r.design_revision_id ?? r.designRevisionId),
    bomFingerprint: str(r.bom_fingerprint ?? r.bomFingerprint),
    releasedBy: str(r.released_by ?? r.releasedBy),
    releasedAt: str(r.released_at ?? r.releasedAt, new Date().toISOString()),
    checks,
    note: str(r.note) || undefined,
  };
}

/** #577 / OPS-DT-1 — server-owned resolved release authority projection. */
export function releaseAuthorityFromApi(raw: unknown): ProductionReleaseAuthority | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const releaseId = str(r.release_id ?? r.releaseId);
  const source = str(r.source);
  if (!releaseId || (source !== 'canonical' && source !== 'legacy')) return undefined;
  const releaseNumber = Math.floor(num(r.release_number ?? r.releaseNumber, 0));
  const designRevisionNumber = Math.floor(num(r.design_revision_number ?? r.designRevisionNumber, 0));
  return {
    source,
    releaseId,
    releaseNumber: releaseNumber > 0 ? releaseNumber : undefined,
    designRevisionId: str(r.design_revision_id ?? r.designRevisionId) || undefined,
    designRevisionNumber: designRevisionNumber > 0 ? designRevisionNumber : undefined,
    quoteRevisionId: str(r.quote_revision_id ?? r.quoteRevisionId) || undefined,
    manufacturingFingerprint: str(r.manufacturing_fingerprint ?? r.manufacturingFingerprint) || undefined,
    frozenRouting: r.frozen_routing === true || r.frozenRouting === true || undefined,
    status: str(r.status) || undefined,
    releasedBy: str(r.released_by ?? r.releasedBy) || undefined,
    releasedAt: str(r.released_at ?? r.releasedAt) || undefined,
  };
}

export function changeOrderToApi(co: ChangeOrder): Record<string, unknown> {
  return {
    id: co.id,
    project_id: co.projectId,
    number: co.number,
    status: co.status,
    reason: co.reason,
    description: co.description ?? null,
    impact: co.impact
      ? {
          cost_delta: co.impact.costDelta ?? null,
          price_delta: co.impact.priceDelta ?? null,
          lead_time_days_delta: co.impact.leadTimeDaysDelta ?? null,
          scope_description: co.impact.scopeDescription ?? null,
        }
      : null,
    previous_bom_fingerprint: co.previousBomFingerprint,
    new_bom_fingerprint: co.newBomFingerprint ?? null,
    previous_design_revision_id: co.previousDesignRevisionId ?? null,
    new_design_revision_id: co.newDesignRevisionId ?? null,
    requested_by: co.requestedBy,
    requested_at: co.requestedAt,
    decided_by: co.decidedBy ?? null,
    decided_at: co.decidedAt ?? null,
    decision_notes: co.decisionNotes ?? null,
    created_at: co.createdAt,
  };
}

export function changeOrderFromApi(raw: Record<string, unknown>): ChangeOrder {
  const impactRaw = raw.impact as Record<string, unknown> | undefined;
  const costDelta = impactRaw?.cost_delta ?? impactRaw?.costDelta;
  const priceDelta = impactRaw?.price_delta ?? impactRaw?.priceDelta;
  const leadTimeDelta = impactRaw?.lead_time_days_delta ?? impactRaw?.leadTimeDaysDelta;
  const scopeDesc = str(impactRaw?.scope_description ?? impactRaw?.scopeDescription);

  const impact: ChangeOrderImpact | undefined =
    impactRaw && typeof impactRaw === 'object'
      ? {
          costDelta: costDelta === null || costDelta === undefined || costDelta === '' ? undefined : num(costDelta),
          priceDelta: priceDelta === null || priceDelta === undefined || priceDelta === '' ? undefined : num(priceDelta),
          leadTimeDaysDelta:
            leadTimeDelta === null || leadTimeDelta === undefined || leadTimeDelta === ''
              ? undefined
              : Math.floor(num(leadTimeDelta)),
          scopeDescription: scopeDesc || undefined,
        }
      : undefined;

  return {
    id: str(raw.id),
    projectId: str(raw.project_id ?? raw.projectId),
    number: Math.max(1, Math.floor(num(raw.number, 1))),
    status: str(raw.status, 'draft') as ChangeOrderStatus,
    reason: str(raw.reason),
    description: str(raw.description) || undefined,
    impact,
    previousBomFingerprint: str(raw.previous_bom_fingerprint ?? raw.previousBomFingerprint),
    newBomFingerprint: str(raw.new_bom_fingerprint ?? raw.newBomFingerprint) || undefined,
    previousDesignRevisionId:
      str(raw.previous_design_revision_id ?? raw.previousDesignRevisionId) || undefined,
    newDesignRevisionId: str(raw.new_design_revision_id ?? raw.newDesignRevisionId) || undefined,
    requestedBy: str(raw.requested_by ?? raw.requestedBy),
    requestedAt: str(raw.requested_at ?? raw.requestedAt, new Date().toISOString()),
    decidedBy: str(raw.decided_by ?? raw.decidedBy) || undefined,
    decidedAt: str(raw.decided_at ?? raw.decidedAt) || undefined,
    decisionNotes: str(raw.decision_notes ?? raw.decisionNotes) || undefined,
    createdAt: str(raw.created_at ?? raw.createdAt, new Date().toISOString()),
  };
}

export function changeOrdersFromApi(raw: unknown): readonly ChangeOrder[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  return raw
    .filter((r) => r && typeof r === 'object')
    .map((r) => changeOrderFromApi(r as Record<string, unknown>));
}

// ─── PartInstance & PartOperation (OC-030..OC-031) ──────────────────────────

export function partOperationToApi(op: PartOperation): Record<string, unknown> {
  return {
    id: op.id,
    type: op.type,
    sequence: op.sequence,
    status: op.status,
    started_at: op.startedAt ?? null,
    completed_at: op.completedAt ?? null,
    operator_id: op.operatorId ?? null,
    operator_name: op.operatorName ?? null,
    machine_id: op.machineId ?? null,
    notes: op.notes ?? null,
  };
}

export function partOperationFromApi(raw: Record<string, unknown>): PartOperation {
  return {
    id: str(raw.id),
    type: str(raw.type, 'cut') as PartOperationType,
    sequence: Math.max(1, Math.floor(num(raw.sequence, 1))),
    status: str(raw.status, 'queued') as PartOperationStatus,
    startedAt: str(raw.started_at ?? raw.startedAt) || undefined,
    completedAt: str(raw.completed_at ?? raw.completedAt) || undefined,
    operatorId: str(raw.operator_id ?? raw.operatorId) || undefined,
    operatorName: str(raw.operator_name ?? raw.operatorName) || undefined,
    machineId: str(raw.machine_id ?? raw.machineId) || undefined,
    notes: str(raw.notes) || undefined,
  };
}

export function partInstanceToApi(p: PartInstance): Record<string, unknown> {
  return {
    id: p.id,
    project_id: p.projectId,
    production_revision: p.productionRevision,
    project_item_id: p.projectItemId,
    unit_index: p.unitIndex,
    part_code: p.partCode,
    part_definition_id: p.partDefinitionId ?? null,
    description: p.description,
    material_id: p.materialId,
    length_mm: p.lengthMm,
    width_mm: p.widthMm,
    thickness_mm: p.thicknessMm,
    grain: p.grain,
    edges: p.edges.map((e) => ({ side: e.side, enabled: e.enabled })),
    required_operations: p.requiredOperations.map(partOperationToApi),
    current_operation_index: p.currentOperationIndex,
    status: p.status,
  };
}

export function partInstanceFromApi(raw: Record<string, unknown>): PartInstance {
  const edgesRaw = Array.isArray(raw.edges) ? raw.edges : [];
  const opsRaw = Array.isArray(raw.required_operations ?? raw.requiredOperations)
    ? (raw.required_operations ?? raw.requiredOperations)
    : [];

  return {
    id: str(raw.id),
    projectId: str(raw.project_id ?? raw.projectId),
    productionRevision: str(raw.production_revision ?? raw.productionRevision),
    projectItemId: str(raw.project_item_id ?? raw.projectItemId),
    unitIndex: Math.max(1, Math.floor(num(raw.unit_index ?? raw.unitIndex, 1))),
    partCode: str(raw.part_code ?? raw.partCode),
    partDefinitionId: str(raw.part_definition_id ?? raw.partDefinitionId) || undefined,
    description: str(raw.description),
    materialId: str(raw.material_id ?? raw.materialId),
    lengthMm: num(raw.length_mm ?? raw.lengthMm),
    widthMm: num(raw.width_mm ?? raw.widthMm),
    thicknessMm: num(raw.thickness_mm ?? raw.thicknessMm, 18),
    grain: (num(raw.grain) === 1 ? 1 : 0) as 0 | 1,
    edges: edgesRaw.map((e: any) => ({ side: str(e.side, 'L1') as any, enabled: bool(e.enabled) })),
    requiredOperations: (opsRaw as Record<string, unknown>[]).map(partOperationFromApi),
    currentOperationIndex: Math.max(0, Math.floor(num(raw.current_operation_index ?? raw.currentOperationIndex))),
    status: str(raw.status, 'pending') as PartInstanceStatus,
  };
}

export function partInstancesFromApi(raw: unknown): readonly PartInstance[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  return raw
    .filter((r) => r && typeof r === 'object')
    .map((r) => partInstanceFromApi(r as Record<string, unknown>));
}

// ─── ModuleUnitExecution (OC-033) ───────────────────────────────────────────

export function moduleUnitToApi(u: ModuleUnitExecution): Record<string, unknown> {
  return {
    id: u.id,
    project_id: u.projectId,
    project_item_id: u.projectItemId,
    unit_index: u.unitIndex,
    production_revision: u.productionRevision,
    status: u.status,
    package_count: u.packageCount ?? null,
    supervisor_override: u.supervisorOverride
      ? {
          overridden_by: u.supervisorOverride.overriddenBy,
          overridden_at: u.supervisorOverride.overriddenAt,
          reason: u.supervisorOverride.reason,
          missing_parts_count: u.supervisorOverride.missingPartsCount,
        }
      : null,
    assembled_at: u.assembledAt ?? null,
    qc_passed_at: u.qcPassedAt ?? null,
    packaged_at: u.packagedAt ?? null,
    loaded_at: u.loadedAt ?? null,
    installed_at: u.installedAt ?? null,
    notes: u.notes ?? null,
  };
}

export function moduleUnitFromApi(raw: Record<string, unknown>): ModuleUnitExecution {
  const pkgCount = raw.package_count ?? raw.packageCount;
  const overrideRaw =
    (raw.supervisor_override ?? raw.supervisorOverride) as Record<string, unknown> | null | undefined;
  return {
    id: str(raw.id),
    projectId: str(raw.project_id ?? raw.projectId),
    projectItemId: str(raw.project_item_id ?? raw.projectItemId),
    unitIndex: Math.max(1, Math.floor(num(raw.unit_index ?? raw.unitIndex, 1))),
    productionRevision: str(raw.production_revision ?? raw.productionRevision),
    status: str(raw.status, 'awaiting_parts') as ModuleUnitStatus,
    packageCount: pkgCount === null || pkgCount === undefined || pkgCount === '' ? undefined : num(pkgCount),
    supervisorOverride:
      overrideRaw && typeof overrideRaw === 'object'
        ? {
            overriddenBy: str(overrideRaw.overridden_by ?? overrideRaw.overriddenBy),
            overriddenAt: str(overrideRaw.overridden_at ?? overrideRaw.overriddenAt),
            reason: str(overrideRaw.reason),
            missingPartsCount: Math.max(0, Math.floor(num(overrideRaw.missing_parts_count ?? overrideRaw.missingPartsCount, 0))),
          }
        : undefined,
    assembledAt: str(raw.assembled_at ?? raw.assembledAt) || undefined,
    qcPassedAt: str(raw.qc_passed_at ?? raw.qcPassedAt) || undefined,
    packagedAt: str(raw.packaged_at ?? raw.packagedAt) || undefined,
    loadedAt: str(raw.loaded_at ?? raw.loadedAt) || undefined,
    installedAt: str(raw.installed_at ?? raw.installedAt) || undefined,
    notes: str(raw.notes) || undefined,
  };
}

export function moduleUnitsFromApi(raw: unknown): readonly ModuleUnitExecution[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  return raw
    .filter((r) => r && typeof r === 'object')
    .map((r) => moduleUnitFromApi(r as Record<string, unknown>));
}

// ─── InstallationJob (OC-070..OC-074) ───────────────────────────────────────

export function installationVisitToApi(v: InstallationVisit): Record<string, unknown> {
  return {
    id: v.id,
    date: v.date,
    crew: v.crew,
    arrival_at: v.arrivalAt ?? null,
    start_at: v.startAt ?? null,
    end_at: v.endAt ?? null,
    notes: v.notes ?? null,
    photo_ids: v.photoIds ?? null,
    unit_ids: v.unitIds ?? null,
    status: v.status,
    result: v.result ?? null,
    result_notes: v.resultNotes ?? null,
    created_at: v.createdAt,
  };
}

export function installationVisitFromApi(raw: Record<string, unknown>): InstallationVisit {
  const crewRaw = Array.isArray(raw.crew) ? raw.crew : [];
  const photoIds = raw.photo_ids ?? raw.photoIds;
  const unitIds = raw.unit_ids ?? raw.unitIds;
  return {
    id: str(raw.id),
    date: str(raw.date),
    crew: crewRaw.map((c) => str(c)).filter(Boolean),
    arrivalAt: str(raw.arrival_at ?? raw.arrivalAt) || undefined,
    startAt: str(raw.start_at ?? raw.startAt) || undefined,
    endAt: str(raw.end_at ?? raw.endAt) || undefined,
    notes: str(raw.notes) || undefined,
    photoIds: Array.isArray(photoIds) ? photoIds.map((p) => str(p)) : undefined,
    unitIds: Array.isArray(unitIds) ? unitIds.map((u) => str(u)) : undefined,
    status: str(raw.status, 'scheduled') as InstallationVisitStatus,
    result: (str(raw.result) || undefined) as InstallationVisitResult | undefined,
    resultNotes: str(raw.result_notes ?? raw.resultNotes) || undefined,
    createdAt: str(raw.created_at ?? raw.createdAt),
  };
}

export function fieldIssueToApi(i: FieldIssue): Record<string, unknown> {
  return {
    id: i.id,
    description: i.description,
    status: i.status,
    project_item_id: i.projectItemId ?? null,
    part_instance_id: i.partInstanceId ?? null,
    photo_ids: i.photoIds ?? null,
    notes: i.notes ?? null,
    reported_by: i.reportedBy ?? null,
    reported_at: i.reportedAt,
    resolved_at: i.resolvedAt ?? null,
    resolved_by: i.resolvedBy ?? null,
    resolution_notes: i.resolutionNotes ?? null,
    verified_at: i.verifiedAt ?? null,
    verified_by: i.verifiedBy ?? null,
  };
}

export function fieldIssueFromApi(raw: Record<string, unknown>): FieldIssue {
  const photoIds = raw.photo_ids ?? raw.photoIds;
  return {
    id: str(raw.id),
    description: str(raw.description),
    status: str(raw.status, 'open') as FieldIssueStatus,
    projectItemId: str(raw.project_item_id ?? raw.projectItemId) || undefined,
    partInstanceId: str(raw.part_instance_id ?? raw.partInstanceId) || undefined,
    photoIds: Array.isArray(photoIds) ? photoIds.map((p) => str(p)) : undefined,
    notes: str(raw.notes) || undefined,
    reportedBy: str(raw.reported_by ?? raw.reportedBy) || undefined,
    reportedAt: str(raw.reported_at ?? raw.reportedAt),
    resolvedAt: str(raw.resolved_at ?? raw.resolvedAt) || undefined,
    resolvedBy: str(raw.resolved_by ?? raw.resolvedBy) || undefined,
    resolutionNotes: str(raw.resolution_notes ?? raw.resolutionNotes) || undefined,
    verifiedAt: str(raw.verified_at ?? raw.verifiedAt) || undefined,
    verifiedBy: str(raw.verified_by ?? raw.verifiedBy) || undefined,
  };
}

export function punchItemToApi(p: PunchItem): Record<string, unknown> {
  return {
    id: p.id,
    description: p.description,
    owner: p.owner,
    due_date: p.dueDate ?? null,
    severity: p.severity,
    is_blocker: p.isBlocker,
    status: p.status,
    photo_ids: p.photoIds ?? null,
    opened_by: p.openedBy ?? null,
    opened_at: p.openedAt,
    closed_at: p.closedAt ?? null,
    closed_by: p.closedBy ?? null,
    resolution_notes: p.resolutionNotes ?? null,
    resolution_photo_ids: p.resolutionPhotoIds ?? null,
  };
}

export function punchItemFromApi(raw: Record<string, unknown>): PunchItem {
  const photoIds = raw.photo_ids ?? raw.photoIds;
  const resolutionPhotoIds = raw.resolution_photo_ids ?? raw.resolutionPhotoIds;
  return {
    id: str(raw.id),
    description: str(raw.description),
    owner: str(raw.owner),
    dueDate: str(raw.due_date ?? raw.dueDate) || undefined,
    severity: str(raw.severity, 'minor') as PunchSeverity,
    isBlocker: Boolean(raw.is_blocker ?? raw.isBlocker),
    status: str(raw.status, 'open') as PunchItemStatus,
    photoIds: Array.isArray(photoIds) ? photoIds.map((p) => str(p)) : undefined,
    openedBy: str(raw.opened_by ?? raw.openedBy) || undefined,
    openedAt: str(raw.opened_at ?? raw.openedAt),
    closedAt: str(raw.closed_at ?? raw.closedAt) || undefined,
    closedBy: str(raw.closed_by ?? raw.closedBy) || undefined,
    resolutionNotes: str(raw.resolution_notes ?? raw.resolutionNotes) || undefined,
    resolutionPhotoIds: Array.isArray(resolutionPhotoIds)
      ? resolutionPhotoIds.map((p) => str(p))
      : undefined,
  };
}

export function clientCloseoutToApi(c: ClientCloseout): Record<string, unknown> {
  return {
    signed_off_by: c.signedOffBy,
    signed_off_at: c.signedOffAt,
    signed_off_by_user_id: c.signedOffByUserId ?? null,
    signed_off_notes: c.signedOffNotes ?? null,
    signed_off_photo_ids: c.signedOffPhotoIds ?? null,
    closed_at: c.closedAt ?? null,
    closed_by_user_id: c.closedByUserId ?? null,
  };
}

export function clientCloseoutFromApi(raw: Record<string, unknown> | null | undefined): ClientCloseout | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const photoIds = raw.signed_off_photo_ids ?? raw.signedOffPhotoIds;
  return {
    signedOffBy: str(raw.signed_off_by ?? raw.signedOffBy),
    signedOffAt: str(raw.signed_off_at ?? raw.signedOffAt),
    signedOffByUserId: str(raw.signed_off_by_user_id ?? raw.signedOffByUserId) || undefined,
    signedOffNotes: str(raw.signed_off_notes ?? raw.signedOffNotes) || undefined,
    signedOffPhotoIds: Array.isArray(photoIds) ? photoIds.map((p) => str(p)) : undefined,
    closedAt: str(raw.closed_at ?? raw.closedAt) || undefined,
    closedByUserId: str(raw.closed_by_user_id ?? raw.closedByUserId) || undefined,
  };
}

export function installationJobToApi(j: InstallationJob): Record<string, unknown> {
  return {
    id: j.id,
    project_id: j.projectId,
    visits: j.visits.map(installationVisitToApi),
    field_issues: j.fieldIssues.map(fieldIssueToApi),
    punch_items: j.punchItems.map(punchItemToApi),
    closeout: j.closeout ? clientCloseoutToApi(j.closeout) : null,
    created_at: j.createdAt,
  };
}

/** El trabajo como lo pide el contrato (#457): lo que falta no viaja, en vez de viajar vacío. */
export function installationJobRequest(job: InstallationJob): InstallationJobBody {
  return JSON.parse(JSON.stringify(installationJobToApi(job), (_key, value: unknown) => value ?? undefined)) as InstallationJobBody;
}

export function installationJobFromApi(raw: unknown): InstallationJob | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const rec = raw as Record<string, unknown>;
  const visits: readonly unknown[] = Array.isArray(rec.visits) ? rec.visits : [];
  const issues: readonly unknown[] = Array.isArray(rec.field_issues ?? rec.fieldIssues)
    ? ((rec.field_issues ?? rec.fieldIssues) as readonly unknown[])
    : [];
  const punches: readonly unknown[] = Array.isArray(rec.punch_items ?? rec.punchItems)
    ? ((rec.punch_items ?? rec.punchItems) as readonly unknown[])
    : [];
  return {
    id: str(rec.id),
    projectId: str(rec.project_id ?? rec.projectId),
    visits: visits.map((v) => installationVisitFromApi(v as Record<string, unknown>)),
    fieldIssues: issues.map((i) => fieldIssueFromApi(i as Record<string, unknown>)),
    punchItems: punches.map((p) => punchItemFromApi(p as Record<string, unknown>)),
    closeout: clientCloseoutFromApi(rec.closeout as Record<string, unknown> | null | undefined),
    createdAt: str(rec.created_at ?? rec.createdAt),
  };
}

// ─── Material planning (OC-050..OC-054) ──────────────────────────────────────

function requirementLineFromApi(raw: Record<string, unknown>): MaterialRequirementLine {
  const kind = str(raw.kind);
  return {
    kind: (kind === 'tableros' || kind === 'cintillas' ? kind : 'herrajes') as MaterialRequirementLine['kind'],
    materialId: str(raw.material_id ?? raw.materialId),
    quantity: num(raw.quantity),
  };
}

function materialReservationFromApi(raw: Record<string, unknown>): MaterialReservation {
  const status = str(raw.status);
  return {
    id: str(raw.id),
    kind: (str(raw.kind) === 'tableros' || str(raw.kind) === 'cintillas' ? str(raw.kind) : 'herrajes') as MaterialReservation['kind'],
    materialId: str(raw.material_id ?? raw.materialId),
    quantity: num(raw.quantity),
    status: (['active', 'released', 'consumed'].includes(status) ? status : 'active') as MaterialReservation['status'],
    reservedBy: str(raw.reserved_by ?? raw.reservedBy) || undefined,
    reservedAt: str(raw.reserved_at ?? raw.reservedAt),
    releasedAt: str(raw.released_at ?? raw.releasedAt) || undefined,
    consumedAt: str(raw.consumed_at ?? raw.consumedAt) || undefined,
  };
}

export function materialPlanningFromApi(raw: unknown): MaterialPlanning | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const rec = raw as Record<string, unknown>;
  const requirementsRaw = rec.requirements as Record<string, unknown> | null | undefined;
  const lines: readonly unknown[] = Array.isArray(requirementsRaw?.lines) ? requirementsRaw.lines : [];
  const reservations: readonly unknown[] = Array.isArray(rec.reservations) ? rec.reservations : [];
  const releaseRaw = rec.release as Record<string, unknown> | null | undefined;
  const overrideRaw = releaseRaw?.override as Record<string, unknown> | null | undefined;
  const requirements: MaterialRequirementsSnapshot | undefined = requirementsRaw
    ? {
        releaseId: str(requirementsRaw.release_id ?? requirementsRaw.releaseId) || undefined,
        bomFingerprint: str(requirementsRaw.bom_fingerprint ?? requirementsRaw.bomFingerprint) || undefined,
        sourceProductionReleaseNumber:
          Math.floor(num(requirementsRaw.source_release_number ?? requirementsRaw.sourceProductionReleaseNumber, 0)) || undefined,
        sourceDesignRevisionId:
          str(requirementsRaw.source_design_revision_id ?? requirementsRaw.sourceDesignRevisionId) || undefined,
        sourceDesignRevisionNumber:
          Math.floor(num(requirementsRaw.source_design_revision_number ?? requirementsRaw.sourceDesignRevisionNumber, 0)) || undefined,
        sourceQuoteRevisionId:
          str(requirementsRaw.source_quote_revision_id ?? requirementsRaw.sourceQuoteRevisionId) || undefined,
        derivedAt: str(requirementsRaw.derived_at ?? requirementsRaw.derivedAt),
        derivedBy: str(requirementsRaw.derived_by ?? requirementsRaw.derivedBy) || undefined,
        lines: lines.map((l) => requirementLineFromApi(l as Record<string, unknown>)),
      }
    : undefined;
  const overrideFailing = Array.isArray(overrideRaw?.failing_checks ?? overrideRaw?.failingChecks)
    ? (((overrideRaw?.failing_checks ?? overrideRaw?.failingChecks) as readonly string[]).filter(
        (c): c is MaterialsReleaseCheckCode =>
          c === 'requirements_derived' || c === 'lines_reserved' || c === 'reservations_backed',
      ) as readonly MaterialsReleaseCheckCode[])
    : [];
  const release: MaterialsReleaseEvidence | undefined = releaseRaw
    ? {
        releasedBy: str(releaseRaw.released_by ?? releaseRaw.releasedBy) || undefined,
        releasedAt: str(releaseRaw.released_at ?? releaseRaw.releasedAt),
        override: overrideRaw
          ? {
              reason: str(overrideRaw.reason),
              byUserId: str(overrideRaw.by_user_id ?? overrideRaw.byUserId) || undefined,
              at: str(overrideRaw.at),
              failingChecks: overrideFailing,
            }
          : undefined,
      }
    : undefined;
  return {
    id: str(rec.id),
    projectId: str(rec.project_id ?? rec.projectId),
    requirements,
    reservations: reservations.map((r) => materialReservationFromApi(r as Record<string, unknown>)),
    release,
    createdAt: str(rec.created_at ?? rec.createdAt),
  };
}

export function materialPlanningToApi(p: MaterialPlanning): Record<string, unknown> {
  return {
    id: p.id,
    project_id: p.projectId,
    requirements: p.requirements
      ? {
          release_id: p.requirements.releaseId,
          bom_fingerprint: p.requirements.bomFingerprint,
          source_release_number: p.requirements.sourceProductionReleaseNumber,
          source_design_revision_id: p.requirements.sourceDesignRevisionId,
          source_design_revision_number: p.requirements.sourceDesignRevisionNumber,
          source_quote_revision_id: p.requirements.sourceQuoteRevisionId,
          derived_at: p.requirements.derivedAt,
          derived_by: p.requirements.derivedBy,
          lines: p.requirements.lines.map((l) => ({ kind: l.kind, material_id: l.materialId, quantity: l.quantity })),
        }
      : null,
    reservations: p.reservations.map((r) => ({
      id: r.id,
      kind: r.kind,
      material_id: r.materialId,
      quantity: r.quantity,
      status: r.status,
      reserved_by: r.reservedBy,
      reserved_at: r.reservedAt,
      released_at: r.releasedAt,
      consumed_at: r.consumedAt,
    })),
    release: p.release
      ? {
          released_by: p.release.releasedBy,
          released_at: p.release.releasedAt,
          override: p.release.override
            ? {
                reason: p.release.override.reason,
                by_user_id: p.release.override.byUserId,
                at: p.release.override.at,
                failing_checks: p.release.override.failingChecks,
              }
            : null,
        }
      : null,
    created_at: p.createdAt,
  };
}

export function releaseChecksFromApi(raw: unknown): readonly MaterialsReleaseCheck[] {
  if (!Array.isArray(raw)) return [];
  return (raw as readonly Record<string, unknown>[]).map((c) => ({
    code: str(c.code) as MaterialsReleaseCheckCode,
    label: str(c.label),
    passed: Boolean(c.passed),
    required: Boolean(c.required),
    details: str(c.details),
  }));
}

export function materialCoverageFromApi(raw: unknown): readonly ProjectMaterialLineCoverage[] {
  if (!Array.isArray(raw)) return [];
  return (raw as readonly Record<string, unknown>[]).map((l) => {
    const kind = str(l.kind);
    return {
      kind: (kind === 'tableros' || kind === 'cintillas' ? kind : 'herrajes') as ProjectMaterialLineCoverage['kind'],
      materialId: str(l.material_id ?? l.materialId),
      required: num(l.required),
      reserved: num(l.reserved),
      dispatched: num(l.dispatched),
      pendingReserve: num(l.pending_reserve ?? l.pendingReserve),
      available: num(l.available),
      incomingAllocated: num(l.incoming_allocated ?? l.incomingAllocated),
      shortage: num(l.shortage),
      covered: Boolean(l.covered),
    };
  });
}

export function materialAvailabilityFromApi(raw: unknown): readonly MaterialAvailability[] {
  if (!Array.isArray(raw)) return [];
  return (raw as readonly Record<string, unknown>[]).map((l) => {
    const kind = str(l.kind);
    return {
      kind: (kind === 'tableros' || kind === 'cintillas' ? kind : 'herrajes') as MaterialAvailability['kind'],
      materialId: str(l.material_id ?? l.materialId),
      onHand: num(l.on_hand ?? l.onHand),
      reserved: num(l.reserved),
      available: num(l.available),
      incoming: num(l.incoming),
      required: num(l.required),
      shortage: num(l.shortage),
    };
  });
}

// ─── Quality job (OC-060..OC-062) ─────────────────────────────────────────────

function qualityIssueFromApi(raw: Record<string, unknown>): QualityIssue {
  return {
    id: str(raw.id),
    description: str(raw.description),
    category: str(raw.category) as QualityIssueCategory,
    status: str(raw.status) as QualityIssueStatus,
    projectItemId: str(raw.project_item_id ?? raw.projectItemId) || undefined,
    partInstanceId: str(raw.part_instance_id ?? raw.partInstanceId) || undefined,
    moduleUnitId: str(raw.module_unit_id ?? raw.moduleUnitId) || undefined,
    station: (str(raw.station) || undefined) as QualityIssue['station'],
    photoIds: Array.isArray(raw.photo_ids ?? raw.photoIds) ? ((raw.photo_ids ?? raw.photoIds) as readonly string[]) : undefined,
    notes: str(raw.notes) || undefined,
    reportedBy: str(raw.reported_by ?? raw.reportedBy) || undefined,
    reportedAt: str(raw.reported_at ?? raw.reportedAt),
    resolvedAt: str(raw.resolved_at ?? raw.resolvedAt) || undefined,
    resolvedBy: str(raw.resolved_by ?? raw.resolvedBy) || undefined,
    resolutionNotes: str(raw.resolution_notes ?? raw.resolutionNotes) || undefined,
    verifiedAt: str(raw.verified_at ?? raw.verifiedAt) || undefined,
    verifiedBy: str(raw.verified_by ?? raw.verifiedBy) || undefined,
  };
}

function reworkActionFromApi(raw: Record<string, unknown>): ReworkAction {
  return {
    id: str(raw.id),
    issueId: str(raw.issue_id ?? raw.issueId),
    action: str(raw.action) as ReworkAction['action'],
    reason: str(raw.reason) || undefined,
    materialCost: num(raw.material_cost ?? raw.materialCost),
    laborMinutes: num(raw.labor_minutes ?? raw.laborMinutes),
    partInstanceId: str(raw.part_instance_id ?? raw.partInstanceId) || undefined,
    byUserId: str(raw.by_user_id ?? raw.byUserId) || undefined,
    at: str(raw.at),
  };
}

function unitQcRecordFromApi(raw: Record<string, unknown>): UnitQcRecord {
  const overrideRaw = raw.override as Record<string, unknown> | null | undefined;
  const checklist: readonly unknown[] = Array.isArray(raw.checklist) ? raw.checklist : [];
  return {
    unitId: str(raw.unit_id ?? raw.unitId),
    checklist: checklist.map((c) => {
      const item = c as Record<string, unknown>;
      return { code: str(item.code) as UnitQcChecklistItem['code'], passed: Boolean(item.passed) };
    }),
    passedAt: str(raw.passed_at ?? raw.passedAt) || undefined,
    passedBy: str(raw.passed_by ?? raw.passedBy) || undefined,
    notes: str(raw.notes) || undefined,
    photoIds: Array.isArray(raw.photo_ids ?? raw.photoIds) ? ((raw.photo_ids ?? raw.photoIds) as readonly string[]) : undefined,
    override: overrideRaw
      ? {
          reason: str(overrideRaw.reason),
          byUserId: str(overrideRaw.by_user_id ?? overrideRaw.byUserId) || undefined,
          at: str(overrideRaw.at),
        }
      : undefined,
  };
}

export function qualityJobFromApi(raw: unknown): QualityJob | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const rec = raw as Record<string, unknown>;
  const issues: readonly unknown[] = Array.isArray(rec.issues) ? rec.issues : [];
  const actions: readonly unknown[] = Array.isArray(rec.rework_actions ?? rec.reworkActions)
    ? ((rec.rework_actions ?? rec.reworkActions) as readonly unknown[])
    : [];
  const unitQc: readonly unknown[] = Array.isArray(rec.unit_qc ?? rec.unitQc)
    ? ((rec.unit_qc ?? rec.unitQc) as readonly unknown[])
    : [];
  return {
    id: str(rec.id),
    projectId: str(rec.project_id ?? rec.projectId),
    issues: issues.map((i) => qualityIssueFromApi(i as Record<string, unknown>)),
    reworkActions: actions.map((a) => reworkActionFromApi(a as Record<string, unknown>)),
    unitQc: unitQc.map((u) => unitQcRecordFromApi(u as Record<string, unknown>)),
    createdAt: str(rec.created_at ?? rec.createdAt),
  };
}

export function qualityJobToApi(j: QualityJob): Record<string, unknown> {
  return {
    id: j.id,
    project_id: j.projectId,
    issues: j.issues.map((i) => ({
      id: i.id,
      description: i.description,
      category: i.category,
      status: i.status,
      project_item_id: i.projectItemId,
      part_instance_id: i.partInstanceId,
      module_unit_id: i.moduleUnitId,
      station: i.station,
      photo_ids: i.photoIds,
      notes: i.notes,
      reported_by: i.reportedBy,
      reported_at: i.reportedAt,
      resolved_at: i.resolvedAt,
      resolved_by: i.resolvedBy,
      resolution_notes: i.resolutionNotes,
      verified_at: i.verifiedAt,
      verified_by: i.verifiedBy,
    })),
    rework_actions: j.reworkActions.map((a) => ({
      id: a.id,
      issue_id: a.issueId,
      action: a.action,
      reason: a.reason,
      material_cost: a.materialCost,
      labor_minutes: a.laborMinutes,
      part_instance_id: a.partInstanceId,
      by_user_id: a.byUserId,
      at: a.at,
    })),
    unit_qc: j.unitQc.map((u) => ({
      unit_id: u.unitId,
      checklist: u.checklist.map((c) => ({ code: c.code, passed: c.passed })),
      passed_at: u.passedAt,
      passed_by: u.passedBy,
      notes: u.notes,
      photo_ids: u.photoIds,
      override: u.override
        ? { reason: u.override.reason, by_user_id: u.override.byUserId, at: u.override.at }
        : null,
    })),
    created_at: j.createdAt,
  };
}

export function qcGateChecksFromApi(raw: unknown): readonly QcGateCheck[] {
  if (!Array.isArray(raw)) return [];
  return (raw as readonly Record<string, unknown>[]).map((c) => ({
    code: str(c.code) as QcGateCheck['code'],
    label: str(c.label),
    passed: Boolean(c.passed),
    required: Boolean(c.required),
    details: str(c.details),
  }));
}

// ─── Closeout view (derived, read-only over the wire) ──────────────────────

export interface InstallationCloseoutCheckApi {
  readonly code: string;
  readonly label: string;
  readonly passed: boolean;
  readonly required: boolean;
  readonly details: string;
}

export function closeoutChecksFromApi(raw: unknown): readonly InstallationCloseoutCheckApi[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((r) => r && typeof r === 'object')
    .map((r) => {
      const rec = r as Record<string, unknown>;
      return {
        code: str(rec.code),
        label: str(rec.label),
        passed: Boolean(rec.passed),
        required: Boolean(rec.required),
        details: str(rec.details),
      };
    });
}

export function projectEventToApi(e: ProjectEvent): Record<string, unknown> {
  return {
    id: e.id,
    project_id: e.projectId,
    type: e.type,
    at: e.at,
    by_user_id: e.byUserId ?? null,
    source: e.source ?? 'web',
    note: e.note ?? null,
    payload: e.payload ?? null,
  };
}

export function projectEventFromApi(raw: Record<string, unknown>): ProjectEvent {
  return {
    id: str(raw.id),
    projectId: str(raw.project_id ?? raw.projectId),
    type: str(raw.type) as ProjectEventType,
    at: str(raw.at),
    byUserId: str(raw.by_user_id ?? raw.byUserId) || undefined,
    source: (str(raw.source) || 'web') as ProjectEventSource,
    note: str(raw.note) || undefined,
    payload:
      raw.payload && typeof raw.payload === 'object' && !Array.isArray(raw.payload)
        ? (raw.payload as Record<string, unknown>)
        : undefined,
  };
}

function projectEventsFromApi(raw: unknown): ProjectEvent[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const events: ProjectEvent[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    events.push(projectEventFromApi(entry as Record<string, unknown>));
  }
  return events.length > 0 ? events : undefined;
}

function commercialStatusFromApi(raw: unknown): CommercialStatus | undefined {
  const s = str(raw);
  if (['draft', 'sent', 'won', 'lost', 'expired', 'cancelled'].includes(s)) {
    return s as CommercialStatus;
  }
  return undefined;
}

function materialsReleaseFromApi(raw: unknown): MaterialsRelease | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const releasedBy = str(r.released_by ?? r.releasedBy);
  const releasedAt = str(r.released_at ?? r.releasedAt);
  if (!releasedBy || !releasedAt) return undefined;
  return { releasedBy, releasedAt };
}

function engineeringLogFromApi(raw: unknown): EngineeringLog | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const startedBy = str(r.started_by ?? r.startedBy);
  const revision = num(r.revision, 0);
  if (!startedBy || revision < 1) return undefined;
  return {
    startedBy,
    startedAt: str(r.started_at ?? r.startedAt),
    generatedBy: str(r.generated_by ?? r.generatedBy) || undefined,
    generatedAt: str(r.generated_at ?? r.generatedAt) || undefined,
    sentToProductionBy:
      str(r.sent_to_production_by ?? r.sentToProductionBy) || undefined,
    sentToProductionAt:
      str(r.sent_to_production_at ?? r.sentToProductionAt) || undefined,
    revision,
  };
}

// #740 — durable per-release Engineering state of the resolved authority.
// Fail-closed: an invalid/partial payload maps to undefined (pending), never
// to a fabricated in_progress/completed fact.
function releaseEngineeringFromApi(raw: unknown): ReleaseEngineeringState | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const releaseId = str(r.release_id ?? r.releaseId);
  const status = str(r.status);
  const startedBy = str(r.started_by ?? r.startedBy);
  const startedAt = str(r.started_at ?? r.startedAt);
  const version = num(r.version, 0);
  if (!releaseId) return undefined;
  if (status !== 'in_progress' && status !== 'completed') return undefined;
  if (!startedBy || !startedAt || version < 1) return undefined;
  return {
    releaseId,
    status,
    startedBy,
    startedAt,
    completedBy: str(r.completed_by ?? r.completedBy) || undefined,
    completedAt: str(r.completed_at ?? r.completedAt) || undefined,
    version,
  };
}

// #741 — control state of the work. A payload that names no known state maps
// to undefined: the UI never invents a stop, and the server still enforces it.
function releaseWorkFromApi(raw: unknown): ReleaseWorkState | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const releaseId = str(r.release_id ?? r.releaseId);
  const releaseNumber = num(r.release_number ?? r.releaseNumber, 0);
  const status = str(r.status);
  const version = num(r.version, 0);
  if (!releaseId || version < 1) return undefined;
  if (status !== 'active' && status !== 'suspended' && status !== 'cancelled') return undefined;
  return {
    releaseId,
    releaseNumber,
    status,
    version,
    lastDecision: releaseWorkDecisionFromApi(r.last_decision ?? r.lastDecision),
  };
}

function releaseWorkDecisionFromApi(raw: unknown): ReleaseWorkDecisionSummary | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const action = str(r.action);
  if (action !== 'suspend' && action !== 'resume' && action !== 'cancel') return undefined;
  return {
    action,
    version: num(r.version, 0),
    reason: str(r.reason),
    decidedBy: str(r.decided_by ?? r.decidedBy),
    decidedByName: str(r.decided_by_name ?? r.decidedByName),
    decidedAt: str(r.decided_at ?? r.decidedAt),
  };
}

function floorEventsFromApi(raw: unknown): FloorStatusEvent[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const events: FloorStatusEvent[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const r = entry as Record<string, unknown>;
    const id = str(r.id);
    const itemId = str(r.item_id ?? r.itemId);
    const fromStatus = str(r.from_status ?? r.fromStatus) as FloorStatusEvent['from'];
    const toStatus = str(r.to_status ?? r.toStatus) as FloorStatusEvent['to'];
    if (!id || !itemId) continue;
    events.push({
      id,
      projectId: str(r.project_id ?? r.projectId),
      itemId,
      from: fromStatus,
      to: toStatus,
      at: str(r.at),
      byUserId: str(r.by_user_id ?? r.byUserId) || undefined,
      byName: str(r.by_name ?? r.byName) || undefined,
      source: (str(r.source) || 'api') as FloorStatusEvent['source'],
      note: str(r.note) || undefined,
    });
  }
  return events.length > 0 ? events : undefined;
}

// --- Project templates (#110 / H15) ---

export function projectTemplateToApi(
  t: ProjectTemplate,
): Record<string, unknown> {
  return {
    id: t.id,
    name: t.name,
    currency: t.currency,
    margin_factor: t.marginFactor,
    labor_fixed_cost: t.laborFixedCost,
    project_level_choices: { ...(t.projectLevelChoices ?? {}) },
    measure_defaults: measureDefaultsToApi(t.measureDefaults),
    kitchen_layout: kitchenLayoutToApi(t.kitchenLayout),
    installation_checklist: t.installationChecklist
      ? t.installationChecklist.map((c) => ({
          id: c.id,
          label: c.label,
          done: c.done,
        }))
      : null,
    notes: t.notes ?? '',
    // Templates never pin a structure revision; the field is omitted per item.
    items: t.items.map((item) => ({
      id: item.id,
      module_id: item.moduleId,
      quantity: item.quantity,
      option_choices: { ...item.optionChoices },
      measure_preset_id: item.measurePresetId ?? '',
      base_mode: item.baseMode ?? '',
      // #1704 review: a template keeps its items' own measures.
      custom_dims: item.customDims
        ? {
            widthMm: item.customDims.widthMm,
            heightMm: item.customDims.heightMm,
            depthMm: item.customDims.depthMm,
          }
        : null,
    })),
  };
}

export function projectTemplateFromApi(
  raw: Record<string, unknown>,
): ProjectTemplate {
  const itemsRaw = Array.isArray(raw.items) ? raw.items : [];
  const levelRaw = raw.project_level_choices ?? raw.projectLevelChoices;
  const projectLevelChoices =
    levelRaw && typeof levelRaw === 'object' && !Array.isArray(levelRaw)
      ? (levelRaw as ProjectTemplate['projectLevelChoices'])
      : undefined;
  return {
    id: str(raw.id),
    name: str(raw.name),
    currency: str(raw.currency, 'MXN'),
    marginFactor: num(raw.margin_factor ?? raw.marginFactor, 1.35),
    laborFixedCost: num(raw.labor_fixed_cost ?? raw.laborFixedCost),
    projectLevelChoices:
      projectLevelChoices && Object.keys(projectLevelChoices).length > 0
        ? projectLevelChoices
        : undefined,
    measureDefaults: measureDefaultsFromApi(
      raw.measure_defaults ?? raw.measureDefaults,
    ),
    kitchenLayout: kitchenLayoutFromApi(
      raw.kitchen_layout ?? raw.kitchenLayout,
    ),
    installationChecklist: (() => {
      const rawList = raw.installation_checklist ?? raw.installationChecklist;
      if (!Array.isArray(rawList)) return undefined;
      const items = rawList as Record<string, unknown>[];
      const mapped = items.map((r) => ({
        id: str(r.id),
        label: str(r.label),
        done: Boolean(r.done),
      }));
      return mapped.length > 0 ? mapped : undefined;
    })(),
    notes: str(raw.notes) || undefined,
    items: itemsRaw.map((item) => {
      const r = item as Record<string, unknown>;
      const choices = r.option_choices ?? r.optionChoices;
      const baseModeTplRaw = str(r.base_mode ?? r.baseMode);
      const baseModeTpl = (
        ['none', 'plinth_board', 'plinth_strip', 'legs'] as const
      ).includes(baseModeTplRaw as never)
        ? (baseModeTplRaw as ProjectItem['baseMode'])
        : undefined;
      return {
        id: str(r.id),
        moduleId: str(r.module_id ?? r.moduleId),
        quantity: Math.max(1, Math.floor(num(r.quantity, 1))),
        optionChoices:
          choices && typeof choices === 'object' && !Array.isArray(choices)
            ? (choices as ProjectItem['optionChoices'])
            : {},
        measurePresetId:
          str(r.measure_preset_id ?? r.measurePresetId) || undefined,
        ...(baseModeTpl ? { baseMode: baseModeTpl } : {}),
        ...customDimsFromApi(r.custom_dims ?? r.customDims),
      };
    }),
    createdAt: str(raw.created_at ?? raw.createdAt, ''),
    updatedAt: str(raw.updated_at ?? raw.updatedAt, ''),
  };
}

// --- Workshop settings (GET/PUT /api/settings) ---

export function workshopSettingsFromApi(raw: unknown): WorkshopSettings {
  const row =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawTrim =
    row.default_trim_margins && typeof row.default_trim_margins === 'object'
      ? (row.default_trim_margins as Record<string, unknown>)
      : row.defaultTrimMargins && typeof row.defaultTrimMargins === 'object'
        ? (row.defaultTrimMargins as Record<string, unknown>)
        : undefined;

  return resolveWorkshopSettings({
    defaultMarginFactor: num(
      row.default_margin_factor ?? row.defaultMarginFactor,
      1.35,
    ),
    defaultLaborFixedCost: num(
      row.default_labor_fixed_cost ?? row.defaultLaborFixedCost,
    ),
    defaultCurrency: str(
      row.default_currency ?? row.defaultCurrency,
      'MXN',
    ),
    vendedorCanViewCosts: bool(
      row.vendedor_can_view_costs ?? row.vendedorCanViewCosts,
    ),
    catalogCostsWithheld: row.catalog_costs_withheld === true,
    catalogRecipesWithheld: row.catalog_recipes_withheld === true,
    workshopName: str(
      row.workshop_name ?? row.workshopName,
    ),
    defaultSawKerfMm: num(
      row.default_saw_kerf_mm ?? row.defaultSawKerfMm,
      4.4,
    ),
    defaultTrimMargins: rawTrim
      ? {
          topMm: num(rawTrim.top_mm ?? rawTrim.topMm, 10),
          bottomMm: num(rawTrim.bottom_mm ?? rawTrim.bottomMm, 10),
          leftMm: num(rawTrim.left_mm ?? rawTrim.leftMm, 10),
          rightMm: num(rawTrim.right_mm ?? rawTrim.rightMm, 10),
        }
      : undefined,
    defaultDeductEdgeBand: bool(
      row.default_deduct_edge_band ?? row.defaultDeductEdgeBand,
      true,
    ),
    defaultCutStrategy: (row.default_cut_strategy ??
      row.defaultCutStrategy) as WorkshopSettings['defaultCutStrategy'],
    navMode: (row.nav_mode ?? row.navMode) as WorkshopSettings['navMode'],
    quoteValidityDays: num(row.quote_validity_days ?? row.quoteValidityDays, Number.NaN),
    timeZone: str(row.time_zone ?? row.timeZone),
  });
}

export function workshopSettingsToApi(
  settings: WorkshopSettings,
): Record<string, unknown> {
  const s = resolveWorkshopSettings(settings);
  return {
    default_margin_factor: s.defaultMarginFactor,
    default_labor_fixed_cost: s.defaultLaborFixedCost,
    default_currency: s.defaultCurrency,
    vendedor_can_view_costs: s.vendedorCanViewCosts,
    workshop_name: s.workshopName,
    default_saw_kerf_mm: s.defaultSawKerfMm,
    default_trim_margins: s.defaultTrimMargins
      ? {
          top_mm: s.defaultTrimMargins.topMm,
          bottom_mm: s.defaultTrimMargins.bottomMm,
          left_mm: s.defaultTrimMargins.leftMm,
          right_mm: s.defaultTrimMargins.rightMm,
        }
      : undefined,
    default_deduct_edge_band: s.defaultDeductEdgeBand,
    default_cut_strategy: s.defaultCutStrategy,
    nav_mode: s.navMode,
    quote_validity_days: s.quoteValidityDays,
    time_zone: s.timeZone,
  };
}

// --- Quote breakdown (calculate endpoint) ---

/** The live price of a project as the server calculates it. */
export interface ServedBreakdown extends QuoteBreakdown {
  /**
   * What each line charges with all its units (#455). Present only when the
   * store sells the project at its retail prices, as `salePrice` then does.
   */
  readonly retailLines?: Readonly<Record<string, number>>;
  /**
   * Why a store without the costs of its factory has no price for the project
   * (#455). Then `salePrice` is not one.
   */
  readonly priceMissing?: string;
}

/**
 * Map the Go backend's /projects/{id}/calculate response to the domain
 * QuoteBreakdown. The backend emits snake_case (`materials_cost`...); the FE
 * domain expects camelCase (`materialsCost`...). Both shapes are accepted so a
 * future backend switch to camelCase won't break this.
 */
export function breakdownFromApi(raw: Record<string, unknown>): ServedBreakdown {
  const retailLines = raw.retail_lines;
  return {
    ...(retailLines && typeof retailLines === 'object' ? { retailLines: retailLines as Record<string, number> } : {}),
    ...(typeof raw.price_missing === 'string' && raw.price_missing ? { priceMissing: raw.price_missing } : {}),
    materialsCost: num(raw.materials_cost ?? raw.materialsCost),
    edgeTotal: num(raw.edge_total ?? raw.edgeTotal),
    hardwareTotal: num(raw.hardware_total ?? raw.hardwareTotal),
    directCost: num(raw.direct_cost ?? raw.directCost),
    laborModular: num(raw.labor_modular ?? raw.laborModular),
    laborFixedCost: num(raw.labor_fixed_cost ?? raw.laborFixedCost),
    marginFactor: num(raw.margin_factor ?? raw.marginFactor, 1),
    salePrice: num(raw.sale_price ?? raw.salePrice),
  };
}

const PRESENTATION_MOTION_KINDS = new Set(['rotate', 'translate', 'keyframes']);

/**
 * #529: presentation opening kinematics authored on the Agregado. Presentation
 * payload is stored/echoed opaquely by the backend, so the mapper validates the
 * minimal honest shape (object + known kind) and drops anything else — a
 * malformed blob never poisons the catalog in memory.
 */
function presentationMotionFromApi(raw: unknown):
  | import('@granete/domain').AgregadoPresentationMotion
  | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const kind = (raw as Record<string, unknown>).kind;
  if (typeof kind !== 'string' || !PRESENTATION_MOTION_KINDS.has(kind)) return undefined;
  return raw as import('@granete/domain').AgregadoPresentationMotion;
}

export function agregadoToApi(a: import('@granete/domain').Agregado): Record<string, unknown> {
  const dims = a.externalDims;
  return {
    id: a.id,
    code: a.code,
    name: a.name,
    description: a.description ?? '',
    notes: a.notes ?? '',
    width_mm: dims?.width ?? 0,
    height_mm: dims?.height ?? 0,
    depth_mm: dims?.depth ?? 0,
    components: (a.components ?? []).map(componentInstanceToApi),
    hardware_lines: (a.hardwareLines ?? []).map(hardwareLineToApi),
    // #1369: la receta viaja y vuelve — sin round-trip fiel, Guardar la
    // descartaría en silencio (la lección de #1052 aplicada acá).
    ...(a.rigidMembers ? { rigid_members: a.rigidMembers } : {}),
    ...(a.variantSets ? { variant_sets: a.variantSets } : {}),
    ...(a.compatibilityRules ? { compatibility_rules: a.compatibilityRules } : {}),
    ...(a.commercialKitHardwareId ? { commercial_kit_hardware_id: a.commercialKitHardwareId } : {}),
    ...(a.presentationMotion ? { presentation_motion: a.presentationMotion } : {}),
    // #1633: el marcador de familia de cajón viaja con la receta.
    ...(a.drawerSystem ? { drawer_system: a.drawerSystem } : {}),
    active: a.active !== false,
  };
}

/** #1633: marcador de familia de cajón; un objeto vacío sigue marcando. */
function drawerSystemFromApi(raw: unknown): import('@granete/domain').AgregadoDrawerSystem | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const brand = typeof r.brand === 'string' && r.brand.trim() ? r.brand.trim() : undefined;
  const line = typeof r.line === 'string' && r.line.trim() ? r.line.trim() : undefined;
  return { ...(brand ? { brand } : {}), ...(line ? { line } : {}) };
}

export function agregadoFromApi(raw: Record<string, unknown>): import('@granete/domain').Agregado {
  const componentsRaw = raw.components;
  const hardwareLinesRaw = raw.hardware_lines ?? raw.hardwareLines;
  const w = num(raw.width_mm ?? raw.widthMm);
  const h = num(raw.height_mm ?? raw.heightMm);
  const d = num(raw.depth_mm ?? raw.depthMm);
  const hasDims = w > 0 || h > 0 || d > 0;
  return {
    id: str(raw.id),
    code: str(raw.code),
    name: str(raw.name),
    description: str(raw.description) || undefined,
    notes: str(raw.notes) || undefined,
    externalDims: hasDims ? { width: w, height: h, depth: d } : undefined,
    components: Array.isArray(componentsRaw)
      ? (componentsRaw as Record<string, unknown>[]).map(componentInstanceFromApi)
      : [],
    hardwareLines: Array.isArray(hardwareLinesRaw)
      ? (hardwareLinesRaw as Record<string, unknown>[]).map(hardwareLineFromApi)
      : [],
    presentationMotion: presentationMotionFromApi(
      raw.presentation_motion ?? raw.presentationMotion,
    ),
    // #1369: la receta (miembros, sets, reglas, kit) vive en la revisión
    // actual y el backend la hidrata — mapearla para el editor y el modal.
    rigidMembers: Array.isArray(raw.rigid_members ?? raw.rigidMembers)
      ? ((raw.rigid_members ?? raw.rigidMembers) as import('@granete/domain').Agregado['rigidMembers'])
      : undefined,
    variantSets: Array.isArray(raw.variant_sets ?? raw.variantSets)
      ? ((raw.variant_sets ?? raw.variantSets) as import('@granete/domain').Agregado['variantSets'])
      : undefined,
    compatibilityRules: Array.isArray(raw.compatibility_rules ?? raw.compatibilityRules)
      ? ((raw.compatibility_rules ?? raw.compatibilityRules) as import('@granete/domain').Agregado['compatibilityRules'])
      : undefined,
    commercialKitHardwareId:
      (raw.commercial_kit_hardware_id ?? raw.commercialKitHardwareId) as string | undefined,
    drawerSystem: drawerSystemFromApi(raw.drawer_system ?? raw.drawerSystem),
    active: raw.active !== false,
    ...(raw.recipe_withheld === true
      ? { recipeWithheld: true, optionRoles: stringsFromApi(raw.option_roles) }
      : {}),
  };
}

export function catalogFromApi(parts: {
  materials: unknown;
  edges: unknown;
  hardware: unknown;
  optionGroups: unknown;
  modules: unknown;
  structures?: unknown;
  categories: unknown;
  customers: unknown;
  components?: unknown;
  agregados?: unknown;
  ambientMaterials?: unknown;
  ambient_materials?: unknown;
  ambientCategories?: unknown;
  ambient_categories?: unknown;
  materialCategories?: unknown;
  material_categories?: unknown;
  hardwareCategories?: unknown;
  hardware_categories?: unknown;
  constructionPolicy?: unknown;
  construction_policy?: unknown;
  openingProfiles?: unknown;
  opening_profiles?: unknown;
}): Catalog {
  const asRows = (v: unknown): Record<string, unknown>[] =>
    Array.isArray(v) ? (v as Record<string, unknown>[]) : [];

  return {
    materials: asRows(parts.materials).map(materialFromApi),
    edges: asRows(parts.edges).map(edgeFromApi),
    hardware: asRows(parts.hardware).map(hardwareFromApi),
    optionGroups: asRows(parts.optionGroups).map(optionGroupFromApi),
    modules: asRows(parts.modules).map(moduleFromApi),
    structures: asRows(parts.structures).map(structureFromApi),
    categories: asRows(parts.categories).map(categoryFromApi),
    customers: asRows(parts.customers).map(customerFromApi),
    components: asRows(parts.components).map(componentFromApi),
    agregados: asRows(parts.agregados).map(agregadoFromApi),
    ambientMaterials: asRows(parts.ambient_materials ?? parts.ambientMaterials).map(
      ambientMaterialFromApi,
    ),
    ambientCategories: asRows(parts.ambient_categories ?? parts.ambientCategories).map(
      ambientCategoryFromApi,
    ),
    materialCategories: asRows(
      parts.material_categories ?? parts.materialCategories,
    ).map(materialCategoryFromApi),
    hardwareCategories: asRows(
      parts.hardware_categories ?? parts.hardwareCategories,
    ).map(hardwareCategoryFromApi),
    // #1218: the factory hinge demand policy, catalog-carried (nil when the
    // organization runs the library ladder).
    constructionPolicy: constructionPolicyFromApi(
      parts.construction_policy ?? parts.constructionPolicy,
    ),
    openingProfiles: asRows(parts.opening_profiles).map(openingProfileFromApi),
  };
}

/**
 * #1218 — the catalog-carried factory policy (Go parsed overlay). The inner
 * policy is camelCase on the wire (domain tags); only the wrapper is
 * snake_case. `widthSurgeOverMm` is tri-state: number = threshold, null =
 * disabled, absent = inherit the library surge.
 */
function constructionPolicyFromApi(raw: unknown): Catalog['constructionPolicy'] {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const doorHingeDemand = hingeDemandPolicyFromApi(r.doorHingeDemand);
  const overridesRaw = r.componentOverrides as
    | Record<string, { hingeDemand?: unknown }>
    | undefined;
  const componentOverrides = overridesRaw
    ? Object.fromEntries(
        Object.entries(overridesRaw)
          .map(
            (
              [id, entry]: [string, { hingeDemand?: unknown } | undefined],
            ): [string, { hingeDemand: HingeDemandPolicy }] => [
              id,
              {
                hingeDemand: hingeDemandPolicyFromApi(entry?.hingeDemand),
              } as { hingeDemand: HingeDemandPolicy },
            ],
          )
          .filter(([, entry]) => entry.hingeDemand !== undefined),
      )
    : undefined;
  // #1714: the Go parser already validated the factory clearance (0..300);
  // a value outside that range never reached the catalog.
  const clearance = r.doorHingeAvoidClearanceMm;
  const doorHingeAvoidClearanceMm =
    typeof clearance === 'number' && Number.isFinite(clearance) && clearance >= 0 ? clearance : undefined;
  if (doorHingeDemand === undefined && !componentOverrides && doorHingeAvoidClearanceMm === undefined) return undefined;
  return {
    doorHingeDemand,
    componentOverrides,
    ...(doorHingeAvoidClearanceMm !== undefined ? { doorHingeAvoidClearanceMm } : {}),
  };
}

function hingeDemandPolicyFromApi(raw: unknown): HingeDemandPolicy | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.bands) || r.bands.length === 0) return undefined;
  // Una fila inservible tira la TABLA entera (S-A2 del juicio #1579): una
  // truncada cambiaría el conteo de puertas clampando antes — mismo criterio
  // del gemelo Go scanHingeDemandPolicy, que descarta ante cualquier decode
  // fallido. Nunca una tabla recortada que parezca válida.
  const bands = r.bands.map((b) => b as Record<string, unknown>);
  if (
    !bands.every(
      (b) => typeof b.upToHeightMm === 'number' && typeof b.hinges === 'number',
    )
  ) {
    return undefined;
  }
  const surge = r.widthSurgeOverMm;
  return {
    optionRole: typeof r.optionRole === 'string' && r.optionRole.trim() ? r.optionRole : undefined,
    bands: bands.map((b) => ({ upToHeightMm: b.upToHeightMm as number, hinges: b.hinges as number })),
    widthSurgeOverMm:
      typeof surge === 'number'
        ? surge
        : surge === null
          ? null
          : undefined,
  };
}

/** Parents before children so POST of new trees satisfies FK/placement. */
export function sortCategoriesForSave<T extends { id: string; parentId?: string }>(
  categories: readonly T[],
): T[] {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const depth = (id: string, seen = new Set<string>()): number => {
    if (seen.has(id)) return 0;
    seen.add(id);
    const c = byId.get(id);
    if (!c?.parentId) return 0;
    return 1 + depth(c.parentId, seen);
  };
  return [...categories].sort((a, b) => depth(a.id) - depth(b.id));
}

// --- Project Photos (CRM Gallery) ---

export function projectPhotoFromApi(raw: unknown): ProjectPhoto {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const stageRaw = str(r.stage, 'installed');
  const validStages: ProjectPhotoStage[] = [
    'survey',
    'in_workshop',
    'installed',
    'delivery_receipt',
  ];
  const stage = validStages.includes(stageRaw as ProjectPhotoStage)
    ? (stageRaw as ProjectPhotoStage)
    : 'installed';

  return {
    id: str(r.id),
    projectId: str(r.project_id ?? r.projectId),
    stage,
    url: str(r.url),
    thumbnailUrl:
      r.thumbnail_url || r.thumbnailUrl
        ? str(r.thumbnail_url ?? r.thumbnailUrl)
        : undefined,
    caption: r.caption ? str(r.caption) : undefined,
    isShowcase: bool(r.is_showcase ?? r.isShowcase, false),
    createdBy:
      r.created_by || r.createdBy
        ? str(r.created_by ?? r.createdBy)
        : undefined,
    createdAt: str(r.created_at ?? r.createdAt, new Date().toISOString()),
    updatedAt:
      r.updated_at || r.updatedAt ? str(r.updated_at ?? r.updatedAt) : undefined,
  };
}

export function projectPhotoToApi(p: ProjectPhoto): Record<string, unknown> {
  return {
    id: p.id,
    project_id: p.projectId,
    stage: p.stage,
    url: p.url,
    thumbnail_url: p.thumbnailUrl,
    caption: p.caption,
    is_showcase: p.isShowcase,
    created_by: p.createdBy,
  };
}

export function projectInternalMessageToApi(
  m: ProjectInternalMessage,
): Record<string, unknown> {
  return {
    id: m.id,
    project_id: m.projectId,
    sender_id: m.senderId ?? null,
    sender_name: m.senderName,
    message_type: m.messageType,
    content: m.content,
    is_resolved: m.isResolved,
    attachments: m.attachments ? [...m.attachments] : [],
    created_at: m.createdAt,
  };
}

export function projectInternalMessageFromApi(
  raw: Record<string, unknown>,
): ProjectInternalMessage {
  const attachRaw = raw.attachments;
  const validTypes: ProjectInternalMessageType[] = [
    'comment',
    'technical_query',
    'query_response',
    'design_change',
    'production_alert',
    'gate_approval',
  ];
  const typeRaw = str(raw.message_type ?? raw.messageType);
  const messageType = validTypes.includes(typeRaw as ProjectInternalMessageType)
    ? (typeRaw as ProjectInternalMessageType)
    : 'comment';

  return {
    id: str(raw.id),
    projectId: str(raw.project_id ?? raw.projectId),
    senderId: str(raw.sender_id ?? raw.senderId) || undefined,
    senderName: str(raw.sender_name ?? raw.senderName) || 'Usuario',
    messageType,
    content: str(raw.content),
    isResolved: bool(raw.is_resolved ?? raw.isResolved, true),
    attachments: Array.isArray(attachRaw) ? attachRaw.map(String) : undefined,
    createdAt: str(raw.created_at ?? raw.createdAt, new Date().toISOString()),
  };
}

// ---------------------------------------------------------------------------
// Warranty Desk Mappers (CRM Phase 3)
// ---------------------------------------------------------------------------

function refabricationPieceToApi(
  p: WarrantyRefabricationPiece,
): Record<string, unknown> {
  return {
    piece_description: p.pieceDescription,
    material_name: p.materialName,
    length_mm: p.lengthMm,
    width_mm: p.widthMm,
    quantity: p.quantity,
    grain: p.grain,
    L1: p.L1,
    L2: p.L2,
    W1: p.W1,
    W2: p.W2,
    part_name: p.partName ?? '',
    part_code: p.partCode ?? '',
    module_code: p.moduleCode ?? '',
    notes: p.notes ?? '',
  };
}

function refabricationPieceFromApi(
  raw: Record<string, unknown>,
): WarrantyRefabricationPiece {
  return {
    pieceDescription: str(raw.piece_description ?? raw.pieceDescription),
    materialName: str(raw.material_name ?? raw.materialName),
    lengthMm: num(raw.length_mm ?? raw.lengthMm),
    widthMm: num(raw.width_mm ?? raw.widthMm),
    quantity: num(raw.quantity, 1),
    grain: (num(raw.grain, 1) === 0 ? 0 : 1) as 0 | 1,
    L1: (num(raw.L1, 0) === 1 ? 1 : 0) as 0 | 1,
    L2: (num(raw.L2, 0) === 1 ? 1 : 0) as 0 | 1,
    W1: (num(raw.W1, 0) === 1 ? 1 : 0) as 0 | 1,
    W2: (num(raw.W2, 0) === 1 ? 1 : 0) as 0 | 1,
    partName: str(raw.part_name ?? raw.partName) || undefined,
    partCode: str(raw.part_code ?? raw.partCode) || undefined,
    moduleCode: str(raw.module_code ?? raw.moduleCode) || undefined,
    notes: str(raw.notes) || undefined,
  };
}

export function warrantyTicketPhotoToApi(
  p: WarrantyTicketPhoto,
): Record<string, unknown> {
  return {
    id: p.id,
    ticket_id: p.ticketId,
    kind: p.kind,
    url: p.url,
    thumbnail_url: p.thumbnailUrl,
    caption: p.caption ?? '',
    created_at: p.createdAt,
  };
}

export function warrantyTicketPhotoFromApi(
  raw: Record<string, unknown>,
): WarrantyTicketPhoto {
  const validKinds: WarrantyPhotoKind[] = ['issue_report', 'resolution_proof'];
  const kindRaw = str(raw.kind);
  const kind = validKinds.includes(kindRaw as WarrantyPhotoKind)
    ? (kindRaw as WarrantyPhotoKind)
    : 'issue_report';

  return {
    id: str(raw.id),
    ticketId: str(raw.ticket_id ?? raw.ticketId),
    kind,
    url: str(raw.url),
    thumbnailUrl: str(raw.thumbnail_url ?? raw.thumbnailUrl, str(raw.url)),
    caption: str(raw.caption) || undefined,
    createdAt: str(raw.created_at ?? raw.createdAt, new Date().toISOString()),
  };
}

export function warrantyTicketToApi(
  t: WarrantyTicket,
): Record<string, unknown> {
  return {
    id: t.id,
    ticket_number: t.ticketNumber,
    project_id: t.projectId,
    customer_id: t.customerId ?? null,
    title: t.title,
    description: t.description,
    category: t.category,
    priority: t.priority,
    status: t.status,
    assigned_technician_id: t.assignedTechnicianId ?? null,
    scheduled_date: t.scheduledDate ?? null,
    resolved_at: t.resolvedAt ?? null,
    resolution_notes: t.resolutionNotes ?? '',
    refabrication_pieces: (t.refabricationPieces ?? []).map(
      refabricationPieceToApi,
    ),
    photos: (t.photos ?? []).map(warrantyTicketPhotoToApi),
    created_at: t.createdAt,
    updated_at: t.updatedAt,
  };
}

export function warrantyTicketFromApi(
  raw: Record<string, unknown>,
): WarrantyTicket {
  const validCategories: WarrantyTicketCategory[] = [
    'hardware_adjustment',
    'damaged_part',
    'finishing_defect',
    'installation_issue',
    'other',
  ];
  const validPriorities: WarrantyTicketPriority[] = ['low', 'normal', 'urgent'];
  const validStatuses: WarrantyTicketStatus[] = [
    'open',
    'visit_scheduled',
    'in_progress',
    'resolved',
    'cancelled',
  ];

  const catRaw = str(raw.category);
  const prioRaw = str(raw.priority);
  const statusRaw = str(raw.status);

  const category = validCategories.includes(catRaw as WarrantyTicketCategory)
    ? (catRaw as WarrantyTicketCategory)
    : 'other';
  const priority = validPriorities.includes(prioRaw as WarrantyTicketPriority)
    ? (prioRaw as WarrantyTicketPriority)
    : 'normal';
  const status = validStatuses.includes(statusRaw as WarrantyTicketStatus)
    ? (statusRaw as WarrantyTicketStatus)
    : 'open';

  const piecesRaw = raw.refabrication_pieces ?? raw.refabricationPieces;
  const pieces = Array.isArray(piecesRaw)
    ? piecesRaw.map((p) => refabricationPieceFromApi(p as Record<string, unknown>))
    : [];

  const photosRaw = raw.photos;
  const photos = Array.isArray(photosRaw)
    ? photosRaw.map((p) => warrantyTicketPhotoFromApi(p as Record<string, unknown>))
    : [];

  return {
    id: str(raw.id),
    ticketNumber: str(raw.ticket_number ?? raw.ticketNumber),
    projectId: str(raw.project_id ?? raw.projectId),
    customerId: str(raw.customer_id ?? raw.customerId) || undefined,
    title: str(raw.title),
    description: str(raw.description),
    category,
    priority,
    status,
    assignedTechnicianId:
      str(raw.assigned_technician_id ?? raw.assignedTechnicianId) || undefined,
    scheduledDate:
      str(raw.scheduled_date ?? raw.scheduledDate) || undefined,
    resolvedAt: str(raw.resolved_at ?? raw.resolvedAt) || undefined,
    resolutionNotes:
      str(raw.resolution_notes ?? raw.resolutionNotes) || undefined,
    refabricationPieces: pieces,
    photos,
    createdAt: str(raw.created_at ?? raw.createdAt, new Date().toISOString()),
    updatedAt: str(raw.updated_at ?? raw.updatedAt, new Date().toISOString()),
  };
}

// --- Compras / Almacén picking (Fase 3) ---

/**
 * Snake_case project picking row from the Go API → domain shape. The server
 * stamps marked_at/marked_by on despacho; the display name (marked_by_name,
 * joined from users) is the best available human label for `markedBy`.
 */
export function pickingStateFromApi(
  raw: Record<string, unknown>,
): ProjectPickingState {
  const material = str(raw.material);
  const status = str(raw.status, 'pendiente');
  return {
    projectId: str(raw.project_id ?? raw.projectId),
    material:
      material === 'tableros' || material === 'cintillas'
        ? material
        : 'herrajes',
    status: status === 'despachado' ? 'despachado' : 'pendiente',
    markedAt: str(raw.marked_at ?? raw.markedAt) || undefined,
    markedBy:
      str(raw.marked_by_name ?? raw.markedBy) ||
      str(raw.marked_by) ||
      undefined,
  };
}

// --- Compras / Almacén stock (Fase 3b) ---

/** Snake_case stock row from the Go API → domain shape. */
export function stockFromApi(raw: Record<string, unknown>): MaterialStock {
  const kind = str(raw.kind);
  return {
    kind: (kind === 'tableros' || kind === 'cintillas' ? kind : 'herrajes') as StockMaterialKind,
    materialId: str(raw.material_id ?? raw.materialId),
    quantity: num(raw.quantity),
    minStock: num(raw.min_stock ?? raw.minStock),
    updatedAt: str(raw.updated_at ?? raw.updatedAt) || undefined,
  };
}

/** Snake_case ledger row from the Go API → domain shape. */
export function stockMovementFromApi(
  raw: Record<string, unknown>,
): StockMovement {
  const kind = str(raw.kind);
  const type = str(raw.type);
  return {
    id: str(raw.id),
    kind: (kind === 'tableros' || kind === 'cintillas' ? kind : 'herrajes') as StockMaterialKind,
    materialId: str(raw.material_id ?? raw.materialId),
    type: (type === 'entrada' || type === 'salida' || type === 'ajuste'
      ? type
      : 'despacho') as StockMovementType,
    delta: num(raw.delta),
    balanceAfter: num(raw.balance_after ?? raw.balanceAfter),
    projectId: str(raw.project_id ?? raw.projectId) || undefined,
    note: str(raw.note) || undefined,
    revertsId: str(raw.reverts_id ?? raw.revertsId) || undefined,
    byUserId: str(raw.by_user_id ?? raw.byUserId),
    byName: str(raw.by_name ?? raw.byName) || undefined,
    at: str(raw.at, new Date().toISOString()),
  };
}

export function showcasePhotoItemFromApi(
  raw: Record<string, unknown>,
): ShowcasePhotoItem {
  const stage = (raw.stage as ProjectPhotoStage) || 'installed';
  return {
    id: str(raw.id),
    projectId: str(raw.project_id ?? raw.projectId),
    projectName: str(raw.project_name ?? raw.projectName),
    customerName: str(raw.customer_name ?? raw.customerName) || undefined,
    stage,
    url: str(raw.url),
    thumbnailUrl: str(raw.thumbnail_url ?? raw.thumbnailUrl) || undefined,
    caption: str(raw.caption) || undefined,
    isShowcase: bool(raw.is_showcase ?? raw.isShowcase),
    createdAt: str(raw.created_at ?? raw.createdAt, new Date().toISOString()),
  };
}





/** Snake_case supplier from the Go API → domain shape. */
export function supplierFromApi(raw: Record<string, unknown>): Supplier {
  return {
    id: str(raw.id),
    name: str(raw.name),
    contactName: str(raw.contact_name ?? raw.contactName) || undefined,
    email: str(raw.email) || undefined,
    phone: str(raw.phone) || undefined,
    notes: str(raw.notes) || undefined,
    active: bool(raw.active),
    createdAt: str(raw.created_at ?? raw.createdAt) || undefined,
    updatedAt: str(raw.updated_at ?? raw.updatedAt) || undefined,
  };
}

/** Camel-case domain supplier → snake_case API body. */
export function supplierToApi(sp: {
  id: string;
  name: string;
  contactName?: string;
  email?: string;
  phone?: string;
  notes?: string;
  active?: boolean;
}): Record<string, unknown> {
  return {
    id: sp.id,
    name: sp.name,
    contact_name: sp.contactName ?? '',
    email: sp.email ?? '',
    phone: sp.phone ?? '',
    notes: sp.notes ?? '',
    active: sp.active ?? true,
  };
}

/** Snake_case PO item from the Go API → domain shape. */
function poItemFromApi(raw: Record<string, unknown>): PurchaseOrderItem {
  const kind = str(raw.kind);
  const unitCost = raw.unit_cost ?? raw.unitCost;
  const allocatedProjectId = str(raw.allocated_project_id ?? raw.allocatedProjectId);
  return {
    kind: (kind === 'tableros' || kind === 'cintillas' ? kind : 'herrajes') as StockMaterialKind,
    materialId: str(raw.material_id ?? raw.materialId),
    quantity: num(raw.quantity),
    receivedQuantity: num(raw.received_quantity ?? raw.receivedQuantity),
    unitCost: typeof unitCost === 'number' && Number.isFinite(unitCost) ? unitCost : undefined,
    allocatedProjectId: allocatedProjectId || undefined,
  };
}

/** Snake_case purchase order from the Go API → domain shape. */
export function purchaseOrderFromApi(raw: Record<string, unknown>): PurchaseOrder {
  const status = str(raw.status);
  const items = Array.isArray(raw.items)
    ? raw.items
        .map((it) => poItemFromApi(it as Record<string, unknown>))
        .filter((it) => it.materialId !== '')
    : [];
  return {
    id: str(raw.id),
    number: str(raw.number),
    supplierId: str(raw.supplier_id ?? raw.supplierId),
    status: (status === 'borrador' || status === 'emitida' || status === 'recibida' || status === 'cancelada'
      ? status
      : 'borrador') as PurchaseOrderStatus,
    items,
    notes: str(raw.notes) || undefined,
    requiredBy: str(raw.required_by ?? raw.requiredBy) || undefined,
    expectedAt: str(raw.expected_at ?? raw.expectedAt) || undefined,
    createdAt: str(raw.created_at ?? raw.createdAt, new Date().toISOString()),
    updatedAt: str(raw.updated_at ?? raw.updatedAt, new Date().toISOString()),
    receivedAt: str(raw.received_at ?? raw.receivedAt) || undefined,
    createdBy: str(raw.created_by ?? raw.createdBy) || undefined,
  };
}

/** Domain PO line → snake_case API body (OC-052/053 fields included). */
export function poItemToApi(it: {
  kind: StockMaterialKind;
  materialId: string;
  quantity: number;
  unitCost?: number;
  allocatedProjectId?: string;
}): Record<string, unknown> {
  return {
    kind: it.kind,
    material_id: it.materialId,
    quantity: it.quantity,
    ...(it.unitCost !== undefined ? { unit_cost: it.unitCost } : {}),
    ...(it.allocatedProjectId ? { allocated_project_id: it.allocatedProjectId } : {}),
  };
}

/* ── Job costing (OC-080..OC-084) ─────────────────────────────────────────── */

function costBaselineFromApi(raw: unknown): CostBaseline | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const rec = raw as Record<string, unknown>;
  const source = (rec.source ?? {}) as Record<string, unknown>;
  return {
    id: str(rec.id),
    projectId: str(rec.project_id ?? rec.projectId),
    capturedAt: str(rec.captured_at ?? rec.capturedAt),
    capturedByUserId: optionalStr(rec.captured_by_user_id ?? rec.capturedByUserId),
    source: {
      quoteSnapshotCapturedAt: str(source.quote_snapshot_captured_at ?? source.quoteSnapshotCapturedAt),
      projectVersion: num(source.project_version ?? source.projectVersion),
      releaseId: str(source.release_id ?? source.releaseId),
      bomFingerprint: str(source.bom_fingerprint ?? source.bomFingerprint),
    },
    revenue: num(rec.revenue),
    materialsCost: num(rec.materials_cost ?? rec.materialsCost),
    edgeTotal: num(rec.edge_total ?? rec.edgeTotal),
    hardwareTotal: num(rec.hardware_total ?? rec.hardwareTotal),
    laborModular: num(rec.labor_modular ?? rec.laborModular),
    laborFixedCost: num(rec.labor_fixed_cost ?? rec.laborFixedCost),
    estimatedDirectCost: num(rec.estimated_direct_cost ?? rec.estimatedDirectCost),
    expectedGrossMargin: num(rec.expected_gross_margin ?? rec.expectedGrossMargin),
    expectedMarginPercent: num(rec.expected_margin_percent ?? rec.expectedMarginPercent),
  };
}

function costBaselineToApi(b: CostBaseline): Record<string, unknown> {
  return {
    id: b.id,
    project_id: b.projectId,
    captured_at: b.capturedAt,
    captured_by_user_id: b.capturedByUserId,
    source: {
      quote_snapshot_captured_at: b.source.quoteSnapshotCapturedAt,
      project_version: b.source.projectVersion,
      release_id: b.source.releaseId,
      bom_fingerprint: b.source.bomFingerprint,
    },
    revenue: b.revenue,
    materials_cost: b.materialsCost,
    edge_total: b.edgeTotal,
    hardware_total: b.hardwareTotal,
    labor_modular: b.laborModular,
    labor_fixed_cost: b.laborFixedCost,
    estimated_direct_cost: b.estimatedDirectCost,
    expected_gross_margin: b.expectedGrossMargin,
    expected_margin_percent: b.expectedMarginPercent,
  };
}

function timeEntryFromApi(raw: unknown): TimeEntry {
  const rec = (raw ?? {}) as Record<string, unknown>;
  return {
    id: str(rec.id),
    category: str(rec.category) as TimeEntry['category'],
    minutes: num(rec.minutes),
    at: str(rec.at),
    byUserId: optionalStr(rec.by_user_id ?? rec.byUserId),
    byName: optionalStr(rec.by_name ?? rec.byName),
    note: optionalStr(rec.note),
    ratePerHour: num(rec.rate_per_hour ?? rec.ratePerHour),
    removedAt: optionalStr(rec.removed_at ?? rec.removedAt),
    removedByUserId: optionalStr(rec.removed_by_user_id ?? rec.removedByUserId),
    removedByName: optionalStr(rec.removed_by_name ?? rec.removedByName),
  };
}

function timeEntryToApi(e: TimeEntry): Record<string, unknown> {
  return {
    id: e.id,
    category: e.category,
    minutes: e.minutes,
    at: e.at,
    by_user_id: e.byUserId,
    by_name: e.byName,
    note: e.note,
    rate_per_hour: e.ratePerHour,
    removed_at: e.removedAt,
    removed_by_user_id: e.removedByUserId,
    removed_by_name: e.removedByName,
  };
}

function otherActualCostFromApi(raw: unknown): OtherActualCost {
  const rec = (raw ?? {}) as Record<string, unknown>;
  return {
    id: str(rec.id),
    kind: str(rec.kind) as OtherActualCost['kind'],
    amount: num(rec.amount),
    at: str(rec.at),
    byUserId: optionalStr(rec.by_user_id ?? rec.byUserId),
    byName: optionalStr(rec.by_name ?? rec.byName),
    vendor: optionalStr(rec.vendor),
    note: optionalStr(rec.note),
    removedAt: optionalStr(rec.removed_at ?? rec.removedAt),
    removedByUserId: optionalStr(rec.removed_by_user_id ?? rec.removedByUserId),
    removedByName: optionalStr(rec.removed_by_name ?? rec.removedByName),
  };
}

function otherActualCostToApi(c: OtherActualCost): Record<string, unknown> {
  return {
    id: c.id,
    kind: c.kind,
    amount: c.amount,
    at: c.at,
    by_user_id: c.byUserId,
    by_name: c.byName,
    vendor: c.vendor,
    note: c.note,
    removed_at: c.removedAt,
    removed_by_user_id: c.removedByUserId,
    removed_by_name: c.removedByName,
  };
}

export function jobCostingFromApi(raw: unknown): JobCosting | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const rec = raw as Record<string, unknown>;
  const entries: readonly unknown[] = Array.isArray(rec.time_entries ?? rec.timeEntries)
    ? ((rec.time_entries ?? rec.timeEntries) as readonly unknown[])
    : [];
  const costs: readonly unknown[] = Array.isArray(rec.other_costs ?? rec.otherCosts)
    ? ((rec.other_costs ?? rec.otherCosts) as readonly unknown[])
    : [];
  return {
    id: str(rec.id),
    projectId: str(rec.project_id ?? rec.projectId),
    baseline: costBaselineFromApi(rec.baseline),
    laborRatePerHour: num(rec.labor_rate_per_hour ?? rec.laborRatePerHour),
    timeEntries: entries.map(timeEntryFromApi),
    otherCosts: costs.map(otherActualCostFromApi),
    createdAt: str(rec.created_at ?? rec.createdAt),
  };
}

export function jobCostingToApi(j: JobCosting): Record<string, unknown> {
  return {
    id: j.id,
    project_id: j.projectId,
    baseline: j.baseline ? costBaselineToApi(j.baseline) : undefined,
    labor_rate_per_hour: j.laborRatePerHour,
    time_entries: j.timeEntries.map(timeEntryToApi),
    other_costs: j.otherCosts.map(otherActualCostToApi),
    created_at: j.createdAt,
  };
}

/* ── Structured site survey (OC-040/OC-041) ────────────────────────────────── */

function spaceMeasuresFromApi(raw: unknown): SpaceMeasures | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const rec = raw as Record<string, unknown>;
  return {
    widthMm: num(rec.width_mm ?? rec.widthMm),
    heightMm: num(rec.height_mm ?? rec.heightMm),
    depthMm: optionalNum(rec.depth_mm ?? rec.depthMm),
    notes: optionalStr(rec.notes),
    ...surveyWallLengthsFromApi(rec.wall_lengths ?? rec.wallLengths),
  };
}

/** #1676 PS-13: the wire (snake_case) field lengths of SketchUp walls. */
function surveyWallLengthsFromApi(raw: unknown): { wallLengths?: SurveyWallLength[] } {
  if (!Array.isArray(raw) || raw.length === 0) return {};
  return {
    wallLengths: raw.map((item) => {
      const rec = (item ?? {}) as Record<string, unknown>;
      return {
        wallSource: str(rec.wall_source ?? rec.wallSource) as SurveyWallLength['wallSource'],
        planSpaceId: str(rec.plan_space_id ?? rec.planSpaceId),
        planWallId: str(rec.plan_wall_id ?? rec.planWallId),
        lengthMm: num(rec.length_mm ?? rec.lengthMm),
      };
    }),
  };
}

export function spaceMeasuresToApi(m: SpaceMeasures): Record<string, unknown> {
  return {
    width_mm: m.widthMm,
    height_mm: m.heightMm,
    depth_mm: m.depthMm,
    notes: m.notes,
    ...(m.wallLengths && m.wallLengths.length > 0
      ? {
          wall_lengths: m.wallLengths.map((wl) => ({
            wall_source: wl.wallSource,
            plan_space_id: wl.planSpaceId,
            plan_wall_id: wl.planWallId,
            length_mm: wl.lengthMm,
          })),
        }
      : {}),
  };
}

function surveyElementFromApi(raw: unknown): SurveyElement {
  const rec = (raw ?? {}) as Record<string, unknown>;
  return {
    id: str(rec.id),
    kind: str(rec.kind) as SurveyElement['kind'],
    label: str(rec.label),
    widthMm: optionalNum(rec.width_mm ?? rec.widthMm),
    heightMm: optionalNum(rec.height_mm ?? rec.heightMm),
    distanceMm: optionalNum(rec.distance_mm ?? rec.distanceMm),
    notes: optionalStr(rec.notes),
    ...(rec.placement && typeof rec.placement === 'object' ? { placement: surveyUtilityPlacementFromApi(rec.placement) } : {}),
  };
}

/** #1675 PS-12: the wire placement (snake_case) of a utility on a plan wall. */
function surveyUtilityPlacementFromApi(raw: unknown): SurveyUtilityPlacement {
  const rec = (raw ?? {}) as Record<string, unknown>;
  return {
    utilityKind: str(rec.utility_kind ?? rec.utilityKind) as SurveyUtilityPlacement['utilityKind'],
    wallSource: str(rec.wall_source ?? rec.wallSource) as SurveyUtilityPlacement['wallSource'],
    planSpaceId: str(rec.plan_space_id ?? rec.planSpaceId),
    planWallId: str(rec.plan_wall_id ?? rec.planWallId),
    offsetMm: optionalNum(rec.offset_mm ?? rec.offsetMm) ?? 0,
    mountHeightMm: optionalNum(rec.mount_height_mm ?? rec.mountHeightMm) ?? 0,
  };
}

export function surveyUtilityPlacementToApi(placement: SurveyUtilityPlacement): Record<string, unknown> {
  return {
    utility_kind: placement.utilityKind,
    wall_source: placement.wallSource,
    plan_space_id: placement.planSpaceId,
    plan_wall_id: placement.planWallId,
    offset_mm: placement.offsetMm,
    mount_height_mm: placement.mountHeightMm,
  };
}

function surveyElementToApi(el: SurveyElement): Record<string, unknown> {
  return {
    id: el.id,
    kind: el.kind,
    label: el.label,
    width_mm: el.widthMm,
    height_mm: el.heightMm,
    distance_mm: el.distanceMm,
    notes: el.notes,
    ...(el.placement ? { placement: surveyUtilityPlacementToApi(el.placement) } : {}),
  };
}

function surveySpaceFromApi(raw: unknown): SurveySpace {
  const rec = (raw ?? {}) as Record<string, unknown>;
  const elements: readonly unknown[] = Array.isArray(rec.elements) ? rec.elements : [];
  const photoIds: readonly unknown[] = Array.isArray(rec.photo_ids ?? rec.photoIds)
    ? ((rec.photo_ids ?? rec.photoIds) as readonly unknown[])
    : [];
  return {
    id: str(rec.id),
    name: str(rec.name),
    intent: str(rec.intent) as SurveySpace['intent'],
    measures: spaceMeasuresFromApi(rec.measures),
    preliminaryMeasures: spaceMeasuresFromApi(rec.preliminary_measures ?? rec.preliminaryMeasures),
    elements: elements.map(surveyElementFromApi),
    plumbNote: optionalStr(rec.plumb_note ?? rec.plumbNote),
    levelNote: optionalStr(rec.level_note ?? rec.levelNote),
    squareNote: optionalStr(rec.square_note ?? rec.squareNote),
    photoIds: photoIds.map((p) => str(p)),
    capturedAt: optionalStr(rec.captured_at ?? rec.capturedAt),
    capturedByUserId: optionalStr(rec.captured_by_user_id ?? rec.capturedByUserId),
    approvedAt: optionalStr(rec.approved_at ?? rec.approvedAt),
    approvedByUserId: optionalStr(rec.approved_by_user_id ?? rec.approvedByUserId),
  };
}

function surveySpaceToApi(s: SurveySpace): Record<string, unknown> {
  return {
    id: s.id,
    name: s.name,
    intent: s.intent,
    measures: s.measures ? spaceMeasuresToApi(s.measures) : undefined,
    preliminary_measures: s.preliminaryMeasures ? spaceMeasuresToApi(s.preliminaryMeasures) : undefined,
    elements: s.elements.map(surveyElementToApi),
    plumb_note: s.plumbNote,
    level_note: s.levelNote,
    square_note: s.squareNote,
    photo_ids: s.photoIds,
    captured_at: s.capturedAt,
    captured_by_user_id: s.capturedByUserId,
    approved_at: s.approvedAt,
    approved_by_user_id: s.approvedByUserId,
  };
}

export function siteSurveyFromApi(raw: unknown): SiteSurvey | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const rec = raw as Record<string, unknown>;
  const spaces: readonly unknown[] = Array.isArray(rec.spaces) ? rec.spaces : [];
  return {
    id: str(rec.id),
    projectId: str(rec.project_id ?? rec.projectId),
    revision: num(rec.revision),
    spaces: spaces.map(surveySpaceFromApi),
    createdAt: str(rec.created_at ?? rec.createdAt),
    capturedByUserId: optionalStr(rec.captured_by_user_id ?? rec.capturedByUserId),
    verifiedAt: optionalStr(rec.verified_at ?? rec.verifiedAt),
    verifiedByUserId: optionalStr(rec.verified_by_user_id ?? rec.verifiedByUserId),
  };
}

export function siteSurveyToApi(s: SiteSurvey): Record<string, unknown> {
  return {
    id: s.id,
    project_id: s.projectId,
    revision: s.revision,
    spaces: s.spaces.map(surveySpaceToApi),
    created_at: s.createdAt,
    captured_by_user_id: s.capturedByUserId,
    verified_at: s.verifiedAt,
    verified_by_user_id: s.verifiedByUserId,
  };
}

export function surveyGateBlockersFromApi(raw: unknown): readonly SurveyGateBlocker[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    const rec = (item ?? {}) as Record<string, unknown>;
    return {
      kind: str(rec.kind) as SurveyGateBlocker['kind'],
      spaceId: optionalStr(rec.space_id ?? rec.spaceId),
      spaceName: optionalStr(rec.space_name ?? rec.spaceName),
      message: str(rec.message),
    };
  });
}

export function jobCostSummaryFromApi(raw: unknown): JobCostSummary {
  const rec = (raw ?? {}) as Record<string, unknown>;
  const minutesRaw = (rec.minutes_by_category ?? rec.minutesByCategory ?? {}) as Record<string, unknown>;
  const otherRaw = (rec.other_cost_by_kind ?? rec.otherCostByKind ?? {}) as Record<string, unknown>;
  const minutesByCategory = {} as Record<TimeEntry['category'], number>;
  for (const category of TIME_ENTRY_CATEGORIES) {
    minutesByCategory[category] = num(minutesRaw[category]);
  }
  const otherCostByKind = {} as Record<OtherActualCost['kind'], number>;
  for (const kind of OTHER_COST_KINDS) {
    otherCostByKind[kind] = num(otherRaw[kind]);
  }
  return {
    revenue: optionalNum(rec.revenue) ?? null,
    estimatedDirectCost: optionalNum(rec.estimated_direct_cost ?? rec.estimatedDirectCost) ?? null,
    actualMaterialCost: num(rec.actual_material_cost ?? rec.actualMaterialCost),
    actualMaterialTruth: (str(rec.actual_material_truth ?? rec.actualMaterialTruth) || 'missing') as CostTruth,
    actualLaborMinutes: num(rec.actual_labor_minutes ?? rec.actualLaborMinutes),
    actualLaborCost: optionalNum(rec.actual_labor_cost ?? rec.actualLaborCost) ?? null,
    actualOtherCost: num(rec.actual_other_cost ?? rec.actualOtherCost),
    actualDirectCost: optionalNum(rec.actual_direct_cost ?? rec.actualDirectCost) ?? null,
    variance: optionalNum(rec.variance) ?? null,
    expectedGrossMargin: optionalNum(rec.expected_gross_margin ?? rec.expectedGrossMargin) ?? null,
    expectedMarginPercent: optionalNum(rec.expected_margin_percent ?? rec.expectedMarginPercent) ?? null,
    actualGrossMargin: optionalNum(rec.actual_gross_margin ?? rec.actualGrossMargin) ?? null,
    actualMarginPercent: optionalNum(rec.actual_margin_percent ?? rec.actualMarginPercent) ?? null,
    minutesByCategory,
    otherCostByKind,
  };
}

export function materialCostValuationFromApi(raw: unknown): MaterialCostValuation {
  const rec = (raw ?? {}) as Record<string, unknown>;
  const lines: readonly unknown[] = Array.isArray(rec.lines) ? rec.lines : [];
  const missing: readonly unknown[] = Array.isArray(rec.missing_valuation_material_ids ?? rec.missingValuationMaterialIds)
    ? ((rec.missing_valuation_material_ids ?? rec.missingValuationMaterialIds) as readonly unknown[])
    : [];
  return {
    lines: lines.map((l) => {
      const line = (l ?? {}) as Record<string, unknown>;
      return {
        materialId: str(line.material_id ?? line.materialId),
        quantity: num(line.quantity),
        unitCost: num(line.unit_cost ?? line.unitCost),
        amount: num(line.amount),
        basis: str(line.basis) as MaterialValuationBasis,
        truth: str(line.truth) as CostTruth,
      };
    }),
    total: num(rec.total),
    truth: (str(rec.truth) || 'missing') as CostTruth,
    missingValuationMaterialIds: missing.map((m) => str(m)),
  };
}

// --- Machine output selections (#591 / WEB-MFG-2) ---

function moAsRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
}

function moReqString(v: unknown, field: string): string {
  if (typeof v !== 'string' || !v) {
    throw new Error(`machine output selection: campo requerido ${field}`);
  }
  return v;
}

export function machineOutputSelectionRecordFromApi(raw: unknown): MachineOutputSelectionRecord {
  // `raw` is the FLAT record (API DTO) — not a {selection} wrapper.
  const r = moAsRecord(raw);
  return {
    selection: {
      operation: moReqString(r.operation, 'operation') as ManufacturingOperation,
      machineProfileId: moReqString(r.machineProfileId, 'machineProfileId'),
      machineProfileRevisionId: moReqString(r.machineProfileRevisionId, 'machineProfileRevisionId'),
      outputCompatibilityProfileId: moReqString(r.outputProfileId, 'outputProfileId'),
      outputCompatibilityProfileRevisionId: moReqString(r.outputProfileRevisionId, 'outputProfileRevisionId'),
      outputCompatibilityProfileDigest:
        r.outputProfileDigest === null || r.outputProfileDigest === undefined
          ? null
          : moReqString(r.outputProfileDigest, 'outputProfileDigest'),
      postprocessorAdapterId: moReqString(r.adapterId, 'adapterId'),
      postprocessorAdapterVersion: moReqString(r.adapterVersion, 'adapterVersion'),
      postprocessorImplementationDigest: moReqString(r.adapterImplementationDigest, 'adapterImplementationDigest'),
    },
    version: num(r.version, 0),
    updatedAt: str(r.updatedAt),
    updatedBy: str(r.updatedBy),
  };
}

export function machineOutputSelectionsReadModelFromApi(raw: unknown): {
  selections: readonly {
    selection: MachineOutputSelectionRecord;
    machineLabel: string;
    profileLabel: string;
    adapterLabel: string;
    supportStatus: string;
    blockers: readonly { code: string; detail: string }[];
  }[];
  catalog: {
    formatFamilyOperations: Record<string, readonly string[]>;
    machines: readonly {
      machineProfileId: string;
      machineProfileRevisionId: string;
      manufacturerFamily: string;
      model: string;
      role: string;
      operations: readonly string[];
      supportStatus: string;
      provenance: string;
    }[];
    outputProfiles: readonly {
      outputCompatibilityProfileId: string;
      revisionId: string;
      formatFamily: string;
      supportStatus: string;
      digest: string;
    }[];
    adapters: readonly {
      postprocessorAdapterId: string;
      adapterVersion: string;
      implementationDigest: string;
      producedFormatFamily: string;
      serializerImplemented: boolean;
    }[];
  };
} {
  const r = moAsRecord(raw);
  const selections = Array.isArray(r.selections) ? r.selections : [];
  const catalog = moAsRecord(r.catalog);
  const machines = Array.isArray(catalog.machines) ? catalog.machines : [];
  const outputProfiles = Array.isArray(catalog.outputProfiles) ? catalog.outputProfiles : [];
  const adapters = Array.isArray(catalog.adapters) ? catalog.adapters : [];
  const families = moAsRecord(catalog.formatFamilyOperations);
  const formatFamilyOperations: Record<string, readonly string[]> = {};
  for (const [family, operations] of Object.entries(families)) {
    formatFamilyOperations[family] = Array.isArray(operations) ? operations.map(String) : [];
  }
  return {
    selections: selections.map((entry: unknown) => {
      const e = moAsRecord(entry);
      const blockers = Array.isArray(e.blockers) ? e.blockers : [];
      return {
        selection: machineOutputSelectionRecordFromApi(e.selection),
        machineLabel: typeof e.machineLabel === 'string' ? e.machineLabel : '',
        profileLabel: typeof e.profileLabel === 'string' ? e.profileLabel : '',
        adapterLabel: typeof e.adapterLabel === 'string' ? e.adapterLabel : '',
        supportStatus: typeof e.supportStatus === 'string' ? e.supportStatus : 'NOT_TESTED',
        blockers: blockers.map((b: unknown) => {
          const blocker = moAsRecord(b);
          return {
            code: typeof blocker.code === 'string' ? blocker.code : '',
            detail: typeof blocker.detail === 'string' ? blocker.detail : '',
          };
        }),
      };
    }),
    catalog: {
      formatFamilyOperations,
      machines: machines.map(mapMachineEntry),
      outputProfiles: outputProfiles.map(mapProfileEntry),
      adapters: adapters.map((a: unknown) => {
        const entry = moAsRecord(a);
        return {
          postprocessorAdapterId: typeof entry.postprocessorAdapterId === 'string' ? entry.postprocessorAdapterId : '',
          adapterVersion: typeof entry.adapterVersion === 'string' ? entry.adapterVersion : '',
          implementationDigest: typeof entry.implementationDigest === 'string' ? entry.implementationDigest : '',
          producedFormatFamily: typeof entry.producedFormatFamily === 'string' ? entry.producedFormatFamily : '',
          serializerImplemented: entry.serializerImplemented === true,
        };
      }),
    },
  };
}

function mapMachineEntry(m: unknown): {
  machineProfileId: string;
  machineProfileRevisionId: string;
  manufacturerFamily: string;
  model: string;
  role: string;
  operations: readonly string[];
  supportStatus: string;
  provenance: string;
} {
  const entry = moAsRecord(m);
  return {
    machineProfileId: typeof entry.machineProfileId === 'string' ? entry.machineProfileId : '',
    machineProfileRevisionId: typeof entry.machineProfileRevisionId === 'string' ? entry.machineProfileRevisionId : '',
    manufacturerFamily: typeof entry.manufacturerFamily === 'string' ? entry.manufacturerFamily : '',
    model: typeof entry.model === 'string' ? entry.model : '',
    role: typeof entry.role === 'string' ? entry.role : '',
    operations: Array.isArray(entry.operations) ? entry.operations.map(String) : [],
    supportStatus: typeof entry.supportStatus === 'string' ? entry.supportStatus : 'NOT_TESTED',
    provenance: typeof entry.provenance === 'string' ? entry.provenance : '',
  };
}

function mapProfileEntry(p: unknown): {
  outputCompatibilityProfileId: string;
  revisionId: string;
  formatFamily: string;
  supportStatus: string;
  digest: string;
} {
  const entry = moAsRecord(p);
  return {
    outputCompatibilityProfileId: typeof entry.outputCompatibilityProfileId === 'string' ? entry.outputCompatibilityProfileId : '',
    revisionId: typeof entry.revisionId === 'string' ? entry.revisionId : '',
    formatFamily: typeof entry.formatFamily === 'string' ? entry.formatFamily : '',
    supportStatus: typeof entry.supportStatus === 'string' ? entry.supportStatus : 'NOT_TESTED',
    digest: typeof entry.digest === 'string' ? entry.digest : '',
  };
}

export function machineOutputSelectionToApi(
  selection: MachineOutputSelection,
): Record<string, unknown> {
  return {
    operation: selection.operation,
    machineProfileId: selection.machineProfileId,
    machineProfileRevisionId: selection.machineProfileRevisionId,
    outputProfileId: selection.outputCompatibilityProfileId,
    outputProfileRevisionId: selection.outputCompatibilityProfileRevisionId,
    outputProfileDigest: selection.outputCompatibilityProfileDigest,
    adapterId: selection.postprocessorAdapterId,
    adapterVersion: selection.postprocessorAdapterVersion,
    adapterImplementationDigest: selection.postprocessorImplementationDigest,
  };
}

export type MachineOutputSelectionsReadModelView = ReturnType<typeof machineOutputSelectionsReadModelFromApi>;

function kitHardwareId(raw: unknown): Pick<Hardware, 'kitHardwareId'> | {} {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  return { kitHardwareId: raw };
}

/**
 * #1518 F1 (was #1512 hands): piezas del herraje multi-diseño — write: sólo
 * identifiers + anchor + offsets (los facts nunca re-entran al storage);
 * read: facts PRESERVADOS por pieza (normalizeVisualAsset), anchors del
 * vocabulario cerrado, sin duplicados. Una forma sin piezas válidas no entra.
 */
function hardwarePiecesToApi(
  pieces: Hardware['pieces'],
): Record<string, unknown>[] | null {
  if (!pieces || pieces.length === 0) return null;
  const out: Record<string, unknown>[] = [];
  for (const piece of pieces) {
    const entry: Record<string, unknown> = { anchor: piece.anchor };
    const asset = piece.asset;
    if (asset && asset.assetId && asset.assetRevisionId) {
      entry.asset = { assetId: asset.assetId, assetRevisionId: asset.assetRevisionId };
    }
    if (piece.offsetMm) {
      entry.offsetMm = { x: piece.offsetMm.x, y: piece.offsetMm.y, z: piece.offsetMm.z };
    }
    out.push(entry);
  }
  return out.length > 0 ? out : null;
}

function normalizeHardwarePieces(
  raw: unknown,
): Pick<Hardware, 'pieces'> | {} {
  if (!Array.isArray(raw)) return {};
  const pieces: HardwarePiece[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    const anchor = r.anchor;
    if (anchor !== 'left' && anchor !== 'right' && anchor !== 'center') continue;
    if (seen.has(anchor)) continue;
    seen.add(anchor);
    const assetRaw = r.asset;
    let asset: HardwarePiece['asset'];
    if (assetRaw && typeof assetRaw === 'object' && !Array.isArray(assetRaw)) {
      const a = assetRaw as Record<string, unknown>;
      const assetId = str(a.assetId);
      const assetRevisionId = str(a.assetRevisionId);
      if (assetId && assetRevisionId) {
        asset = (normalizeVisualAsset(assetRaw) as Pick<Hardware, 'visualAsset'>).visualAsset;
      }
    }
    const offRaw = r.offsetMm;
    let offsetMm: HardwarePieceOffset | undefined;
    if (offRaw && typeof offRaw === 'object' && !Array.isArray(offRaw)) {
      const o = offRaw as Record<string, unknown>;
      const x = num(o.x);
      const y = num(o.y);
      const z = num(o.z);
      if ([x, y, z].every((v) => Number.isFinite(v))) {
        offsetMm = { x, y, z };
      }
    }
    pieces.push({ anchor, ...(asset ? { asset } : {}), ...(offsetMm ? { offsetMm } : {}) });
  }
  if (pieces.length === 0) return {};
  return { pieces };
}
