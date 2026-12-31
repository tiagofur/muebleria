/**
 * Domain entity types — pure structural contracts (no calculation logic).
 */

import type { HardwareFinishId } from './hardwareFinishes';
import type { HardwareDesignPart } from './hardwareDesignParts';
import type { HingeDemandPolicy } from './hingeDemand';
import type { FurnitureParameter } from './smartFurnitureDomain';
import type {
  AgregadoRigidMember,
  AgregadoVariantSet,
  AssemblyAnchorRule,
  AssemblyCompatibilityRule,
  AssemblyDimensionRule,
  HardwareRotationDeg,
  AgregadoDrawerSystem,
} from './agregadoAssembly';
import type { ConnectionFace, ConstructiveRole, JoinerySystemId } from './factoryConstructionPolicy';

// --- Literal unions ---

export type HardwareUnit = 'piece' | 'set' | 'meter';

export type OptionGroupKind = 'board' | 'hardware' | 'edge' | 'agregado';

export type Grain = 0 | 1;

export type EdgeSide = 'L1' | 'L2' | 'W1' | 'W2';

/** Workflow: draft → quoted → accepted → produced; reopen → draft (F036). */
export type ProjectStatus = 'draft' | 'quoted' | 'accepted' | 'produced';

export type OptionChoices = { readonly [optionGroupCode: string]: string };

// --- Catalog entities ---

export interface MaterialBoard {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  /**
   * Fabricante del tablero (F142 / #309). Texto libre; obligatorio en forms
   * y API writes. Opcional en el tipo para tolerar datos previos a F142 —
   * `materialManufacturer()` resuelve el display con "(sin definir)".
   */
  readonly manufacturer?: string;
  /** Optional leaf-or-any-level category (F142). Unset = uncategorized. */
  readonly categoryId?: string;
  readonly widthMm: number;
  readonly lengthMm: number;
  readonly thicknessMm: number;
  readonly grainDefault: boolean;
  readonly boardPrice: number;
  readonly wastePercent: number;
  readonly costPerM2: number;
  /**
   * Default edge band for this board when a part has edge flags on and the
   * project does not override with an EDGE option choice. Linked by id — never by name.
   */
  readonly defaultEdgeBandId?: string;
  /** Relative media URL (e.g. /api/media/xxx.webp) — never base64 (F040). */
  readonly imageUrl?: string;
  /**
   * Solid color for 3D / fast client preview (`#RRGGBB` or `#RGB`).
   * Use for solid-color boards (paint, lacquer) and color-only view mode.
   */
  readonly previewColor?: string;
  /**
   * Optional texture map for 3D (relative media URL). Color-only mode ignores this.
   */
  readonly previewTextureUrl?: string;
  /**
   * Physical size (mm) of one full texture image across the board **width**
   * (local X / U). Used to UV-scale photo textures so pattern density matches
   * the real melamine sample. Omit/0 → default tile (~280 mm).
   */
  readonly previewTextureTileWidthMm?: number;
  /**
   * Physical size (mm) of one full texture image along board **length** / veta
   * (local Z / V). Omit/0 → default tile (~280 mm).
   */
  readonly previewTextureTileLengthMm?: number;
  /**
   * Surface roughness (0..1). 0.05 = high gloss / lacquer, 0.9 = matte.
   */
  readonly previewRoughness?: number;
  /**
   * Metallic property (0..1). 0 = wood/melamine/paint, 1 = metal.
   */
  readonly previewMetalness?: number;
  /**
   * Clearcoat lacquer layer (0..1). 0 = standard finish, 0.85 = high gloss lacquer.
   */
  readonly previewClearcoat?: number;
  readonly notes?: string;
  readonly active: boolean;
}

/**
 * Surface an ambient material is intended for in the 3D room scene.
 * Presentation-only — never quoted, never in BOM/cost/export (spec #4148).
 */
export type AmbientSurfaceType = 'floor' | 'wall' | 'ceiling';

/**
 * Presentation-only material (floor tiles, wall porcelain, paint) used to
 * texture the 3D room scene. Clean separation from `MaterialBoard` (no
 * `ambientOnly` flag) is the primary leak guarantee: this type carries NO
 * pricing/BOM fields (widthMm/lengthMm/thicknessMm/boardPrice/wastePercent/
 * costPerM2/defaultEdgeBandId/grainDefault). Reuses only the `preview*` field
 * shape from MaterialBoard (spec #4148 / design #4151).
 */
export interface AmbientMaterial {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly active: boolean;
  readonly surfaceType?: AmbientSurfaceType;
  /** Hierarchical category node id; omit/undefined for uncategorized. */
  readonly categoryId?: string;
  readonly previewColor?: string;
  readonly previewTextureUrl?: string;
  readonly previewTextureTileWidthMm?: number;
  readonly previewTextureTileLengthMm?: number;
  readonly previewRoughness?: number;
  readonly previewMetalness?: number;
  readonly previewClearcoat?: number;
}

/**
 * Opening / Front contract v1 (#1130, épica #1128 / ADR-0009): the physical
 * grip profile as a catalog entity — datasheet-backed, fail-closed. Geometry
 * values are optional because their absence is a BLOCKED authoring state
 * (OQ-2), never a default.
 */
export type OpeningProfileGripType = 'gola' | 'handle' | 'bottom_reveal' | 'none';
export type OpeningProfileCrossSection = 'L' | 'C' | 'J' | 'flat';
export type OpeningProfilePlacement = 'top' | 'between' | 'bottom';
export type OpeningProfileDatasheetStatus = 'pending' | 'verified';
/** #1530 — gola profile v2 (ADR-0009 A2.1): melamine = Italian gola. */
export type GolaProfileMaterial = 'aluminum' | 'melamine';
/** `bottom` is the wall cabinet's gola: fitted to its floor, door whole. */
export type GolaProfilePosition = 'top' | 'between' | 'bottom';

/** #1530 — the server's per-position use rule (computed on read, never in
 * the client). `missing` lists the wire names of the absent fields. */
export type GolaProfilePositionUsage = {
  readonly usable: boolean;
  readonly missing: readonly string[];
  readonly message?: string;
};

export type OpeningBodyModifier = {
  /** Constructive role, never a name (#1052). */
  readonly role: string;
  readonly depthReductionMm?: number;
  readonly notchHeightMm?: number;
  readonly notchDepthMm?: number;
  readonly notchAt?: string;
  /** #1530 — 'strip_thickness': depth = resolved thickness of the fronts. */
  readonly notchDepthSource?: string;
  /** #1530 — added to both notch dimensions (Italian gola: 1). */
  readonly notchClearanceMm?: number;
};

export type OpeningBOMMember = {
  readonly hardwareId: string;
  readonly rule: string;
  readonly unit?: string;
  readonly spacingMm?: number;
  /** #1584 — commercial bar length of the `profile` role (SCILM 8006 L:
   * 4100). A gola run across furniture buys whole bars of it. */
  readonly barLengthMm?: number;
  /** Declared accessory envelope [along-run, depth, height] from the pinned
   * datasheet (#1283 / §13.2). Nil = the member declares no geometry and the
   * layout places nothing for it (fail-closed, never an engine default). */
  readonly dimensionsMm?: readonly [number, number, number];
  /** #1530 — the panel component of the `strip` role (Italian gola). */
  readonly componentId?: string;
  /** #1530 — strip height (strip role only; 70 by default). */
  readonly heightMm?: number;
};

export interface OpeningProfile {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly gripType: OpeningProfileGripType;
  readonly crossSectionShape?: OpeningProfileCrossSection;
  readonly compatiblePlacements: readonly OpeningProfilePlacement[];
  readonly datasheetStatus: OpeningProfileDatasheetStatus;
  /** Auditable supplier origin; required when datasheetStatus is verified. */
  readonly geometryOrigin?: string;
  readonly frontReductionMm?: number;
  readonly gripClearanceMm?: number;
  readonly profileHeightMm?: number;
  readonly profileDepthMm?: number;
  readonly bodyModifiers?: readonly OpeningBodyModifier[];
  readonly bomMembers?: Readonly<Record<string, OpeningBOMMember>>;
  readonly active: boolean;
  readonly version: number;
  /** #1530 — v2 fields. Absent material = row deactivated by 000180. */
  readonly material?: GolaProfileMaterial;
  readonly positions?: readonly GolaProfilePosition[];
  /** Workshop front discount per position (A3); absent = not declared. */
  readonly frontDiscountTopMm?: number;
  readonly frontDiscountBetweenMm?: number;
  /** Server-computed use rule per declared position (read-only). */
  readonly usage?: Readonly<Partial<Record<GolaProfilePosition, GolaProfilePositionUsage>>>;
}

export interface EdgeBand {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly thicknessMm: number;
  readonly costPerMl: number;
  readonly notes?: string;
  readonly active: boolean;
  /**
   * Solid color for swatches / labels (#RGB or #RRGGBB) — same hex path as
   * `MaterialBoard.previewColor` (F095: enables "metros por color" summaries
   * in edge banding).
   */
  readonly previewColor?: string;
}

/**
 * Canonical physical bounding box of a hardware item (#1453 F1), in mm.
 * The object is complete (all three axes, finite and > 0) or absent —
 * partial states do not exist. Absent = effective dimensions derive from
 * the preview* scalars per family (see `resolveHardwareDimensions`).
 */
export interface HardwareDimensions {
  readonly widthMm: number;
  readonly heightMm: number;
  readonly depthMm: number;
}

export interface Hardware {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly unit: HardwareUnit;
  readonly costPerUnit: number;
  /**
   * Commercial package size in the same unit as `unit`.
   * Example: unit `meter` + packageSize `4` → barras de 4 m.
   * Used by the hardware purchase list to ceil consumption to packages.
   */
  readonly packageSize?: number;
  /** Relative media URL (F040). */
  readonly imageUrl?: string;
  readonly notes?: string;
  readonly active: boolean;
  /**
   * Parametric preview shape rendered in the 3D scene. When omitted (or
   * invalid) the hardware is cost-only and renders nothing (VH-09).
   */
  readonly previewShape?: 'knob' | 'bar-pull' | 'cup-pull' | 'hinge' | 'slide' | 'rail' | 'leg';
  /** Knob diameter, bar-pull length, hinge cup diameter, slide/rail length, or leg height, in mm. */
  readonly previewSizeMm?: number;
  /**
   * Canonical physical bounding box W×H×D in mm (#1453 F1). Authoritative
   * when present; formulas see it as HW/HH/HD and drawing uses its axes.
   * Omitted = derive per-family effective dimensions from preview* scalars.
   */
  readonly dimensions?: HardwareDimensions;
  /** Standoff of the handle from the anchor face, in mm (0 = flush). */
  readonly previewProjectionMm?: number;
  /** Grip tube diameter (bar-pull / cup-pull), in mm. */
  readonly previewDiameterMm?: number;
  /**
   * Solid color for the preview mesh — same hex path as
   * `MaterialBoard.previewColor` (`#RGB` or `#RRGGBB`).
   */
  readonly previewColor?: string;
  /**
   * Surface roughness (0..1) — same semantics as `MaterialBoard.previewRoughness`.
   * The renderer feeds this into `boardPhysicalResponse` (PR2).
   */
  readonly previewRoughness?: number;
  /**
   * Metallic property (0..1) — same semantics as `MaterialBoard.previewMetalness`.
   */
  readonly previewMetalness?: number;
  /**
   * Clearcoat lacquer layer (0..1) — same semantics as
   * `MaterialBoard.previewClearcoat`.
   */
  readonly previewClearcoat?: number;
  /**
   * Per-part finish overrides (F080): role → finish preset id. Parts without
   * an entry (or an unknown id) fall back to the hardware's global preview*
   * finish — legacy catalogs render exactly as before.
   */
  readonly partFinishes?: Readonly<
    Partial<Record<HardwarePartRole, HardwareFinishId>>
  >;
  /**
   * Selectable commercial finish presets (#1209): the choices a quote can
   * freeze per option group. Omitted/empty = no finish choice offered — the
   * fail-closed default for every legacy row.
   */
  readonly availableFinishes?: readonly HardwareFinishId[];
  /**
   * CNC machining footprint (F127): the drilling operations this hardware
   * requires, per structural part, in the part-local frame of its placement
   * anchor. Omitted = cost-only hardware (no drilling derived from it).
   * Resolution to concrete per-piece holes is the drilling engine (F128).
   */
  readonly machining?: HardwareMachiningProfile;
  /**
   * Exact versioned 3D asset revision bound to this hardware (#667 M1).
   * The client only ever sets `assetId`/`assetRevisionId`; the server
   * resolves and returns representation, digest and validation state.
   * Omitted = no exact model associated (generic procedural preview).
   */
  readonly visualAsset?: HardwareVisualAssetBinding;
  /**
   * Internal parts of the pinned SKP design declared by SketchUp component
   * name (#1417): per-part presentation membership (fijo/móvil — #1376
   * vocabulary) and optional finish key. Omitted = monolithic hardware
   * (legacy behavior, exactly as before).
   */
  readonly designParts?: readonly HardwareDesignPart[];
  /**
   * #1422: when set, this hardware is a DESIGN PART of the referenced kit
   * (the commercial set sold as one). Server-validated: the kit must exist
   * in the same organization, never be self, and never be a part itself.
   */
  readonly kitHardwareId?: string;
  /**
   * #1518 F1 (was #1512 hands): piezas de diseño del herraje multi-diseño
   * (1 fila de catálogo, SKP por ancla izq/der/centro). Nil = simétrico
   * (comportamiento legacy).
   */
  readonly pieces?: readonly HardwarePiece[];
  /**
   * #1579: the door height → quantity table this hinge declares for itself.
   * Unset = no table: doors under this hinge inherit the factory policy, then
   * the library ladder. Outranks the factory policy; yields to the
   * per-component exception (`hingePolicyForDoor`).
   */
  readonly hingeDemand?: HingeDemandPolicy;
  /**
   * #1507: category tree link (subgrupos de herrajes como los muebles F142).
   * Unset = uncategorized. FK enforced server-side.
   */
  readonly categoryId?: string;
  /**
   * #1507: free-form manufacturer/series label (e.g. "Blum"). Unset = sin
   * marca. No purchase or machining meaning.
   */
  readonly brand?: string;
  /**
   * Maximum physical opening angle in degrees for kinematic hardware
   * (e.g. hinges: 110, 95, 155, 170; lift flaps: 107). Omitted for
   * non-rotational hardware (slides, pulls, legs).
   */
  readonly maxOpeningAngleDeg?: number;
}

/**
 * Visual binding of one hardware to one EXACT versioned 3D asset revision
 * (#667 M1). `representation`/`sha256`/`validationState` are server-resolved
 * facts, never client-declared: a binding request only carries identifiers.
 * `validationState: 'pending'` means bytes received and verified — host
 * compatibility evidence arrives with the SketchUp validator (#668).
 */
export interface HardwareVisualAssetBinding {
  readonly assetId: string;
  readonly assetRevisionId: string;
  readonly representation?: 'skp' | 'glb' | 'thumbnail';
  readonly sha256?: string;
  readonly validationState?: 'pending' | 'validated' | 'failed';
  /**
   * Server-resolved GLB co-representation (#669): when the binding pins an SKP
   * revision this carries the derived GLB revision for web consumers (absent
   * when none exists — partial capability, rendered procedurally); when the
   * binding pins a GLB revision directly it mirrors that revision itself.
   */
  readonly glb?: HardwareVisualGlbBinding;
  /**
   * MountFrame of the bound revision in asset space (#668 server-resolved
   * fact; mm, +Z up). Drives inverse(T_mountFrame) on every consumer.
   */
  readonly mountFrame?: HardwareVisualMountFrameBinding;
}

/** Mount anchor + canonical axes of a bound revision, in asset-space mm. */
export interface HardwareVisualMountFrameBinding {
  readonly originMm: readonly [number, number, number];
  readonly basis: {
    readonly x: readonly [number, number, number];
    readonly y: readonly [number, number, number];
    readonly z: readonly [number, number, number];
  };
}

/** Exact GLB revision reference with the declared coordinate space of the file. */
export interface HardwareVisualGlbBinding {
  readonly revisionId: string;
  readonly sha256: string;
  readonly sourceRevisionId?: string;
  readonly sizeBytes?: number;
  readonly sourceUnits?: 'mm' | 'cm' | 'm' | 'inch';
  readonly upAxis?: 'y' | 'z';
}

/**
 * CNC machining operation a hardware part requires on its host board (F127).
 * Kinds: blind hole (fixed depth), through hole, counterbore (escareado),
 * screw pilot (piloto para tornillo/perno).
 */
export type MachiningOperationKind =
  | 'blind_hole'
  | 'through_hole'
  | 'counterbore'
  | 'screw_pilot';

/** Face the tool enters from, relative to the part's anchor face. */
export type MachiningEntryFace = 'anchor' | 'opposite';

export interface MachiningOperation {
  readonly id: string;
  readonly kind: MachiningOperationKind;
  /** Hole (or counterbore outer) diameter, mm. */
  readonly diameterMm: number;
  /** Depth from the entry face, mm. Required for blind kinds. */
  readonly depthMm?: number;
  /** Shank diameter, mm — counterbore kind only. */
  readonly innerDiameterMm?: number;
  /** Offset from the part anchor in the part-local plane, mm. */
  readonly xMm: number;
  readonly yMm: number;
  readonly face: MachiningEntryFace;
  readonly label?: string;
}

/**
 * Structural part of a hardware set that carries its own drilling (F127):
 * e.g. a minifix set has a `cam` part (Ø15 hole) and a `bolt` part (pilot).
 */
export interface HardwareMachiningPart {
  readonly id: string;
  readonly role: string;
  readonly operations: readonly MachiningOperation[];
}

export interface HardwareMachiningProfile {
  readonly parts: readonly HardwareMachiningPart[];
}

/**
 * Structural parts of a hardware piece that can carry independent finishes
 * (F080). Which roles apply depends on the preview shape — see
 * `hardwarePartRolesForShape` in hardwareFinishes.ts.
 */
export type HardwarePartRole = 'body' | 'base' | 'grip';

/**
 * Product account roles (F035 / OC-004).
 * `user` = approved account without job title until admin assigns a puesto.
 */
export type UserRole =
  | 'admin'
  | 'user'
  | 'vendedor'
  | 'gerente_ventas'
  | 'gerente_produccion'
  | 'ingeniero'
  | 'produccion'
  | 'almacen';

export interface User {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly role: UserRole;
  readonly active: boolean;
}

export interface Customer {
  readonly id: string;
  readonly name: string;
  readonly email?: string;
  readonly phone?: string;
  readonly address?: string;
  readonly notes?: string;
  readonly active: boolean;
  /**
   * Portfolio owner user id (F034 / OWN-*).
   * Vendedor only sees customers they own; admin can assign/reassign.
   */
  readonly ownerUserId?: string;
}

export interface OptionGroup {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly kind: OptionGroupKind;
  readonly required: boolean;
  readonly optionIds: readonly string[];
  /**
   * #1502 kit accesorio elegible: cuando está seteado, el grupo ofrece
   * OPCIONES DE ACCESORIO para el kit referenciado — el miembro elegido (un
   * herraje accesorio, a menudo kit con partes propias) se materializa y
   * cotiza por bahía sobre el kit. Simétrico de `Hardware.kitHardwareId`.
   * Ausente = grupo legacy (comportamiento byte-idéntico).
   */
  readonly kitHardwareId?: string;
  /**
   * #1627: qué monta un cajón cuando el mueble no elige inserto de este grupo
   * (sólo grupos con kitHardwareId): 'first_active' (la primera opción
   * activa en el orden guardado; también el significado de ausente) o
   * 'none' (sin inserto).
   */
  readonly defaultChoice?: 'first_active' | 'none';
  /** Server-owned optimistic-concurrency token (strong ETag "v<N>", #443/#1091/#1606). */
  readonly version?: number;
}

// --- Hierarchical categories (generic, max 3 levels) ---

export interface CategoryNode {
  readonly id: string;
  readonly name: string;
  /** Parent category id; omit/undefined for root-level categories. */
  readonly parentId?: string;
  readonly sortOrder: number;
}

// --- Module categories ---

/**
 * User-defined category for classifying module templates.
 * Roots have no parentId; depth is 1..3 (root = 1).
 */
export type ModuleCategory = CategoryNode;

// --- Ambient / Finish material categories ---

/**
 * User-defined category for classifying ambient/finish materials (textures, finishes).
 * Roots have no parentId; depth is 1..3 (root = 1).
 */
export type AmbientCategory = CategoryNode;

// --- Board material categories (F142: fabricante + subgrupos como los muebles) ---

/** Reuses the shared hierarchical CategoryNode tree (same as modules/ambient). */
export type MaterialCategory = CategoryNode;

/**
 * #1518 F1: offset por pieza, interpretado DESDE el ancla de la pieza
 * (left → desde el borde mínimo, right → desde el máximo, center → desde el
 * centro). Milímetros.
 */
export interface HardwarePieceOffset {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/**
 * #1518 F1: una PIEZA de diseño de un herraje multi-diseño — su propio
 * ancla (left|right|center), asset exacto opcional y offsets por lado
 * opcionales. Mismo contrato que `Hardware.visualAsset`: en el write sólo
 * viajan identifiers; los facts son server-resueltos en lectura. Nil asset
 * = la pieza cae al `visualAsset` global (fallback legacy).
 */
export interface HardwarePiece {
  readonly anchor: 'left' | 'right' | 'center';
  readonly asset?: HardwareVisualAssetBinding;
  readonly offsetMm?: HardwarePieceOffset;
}

// --- Hardware categories (#1507: subgrupos de herrajes) ---

/**
 * Reuses the shared hierarchical CategoryNode tree (same as modules/ambient/
 * material). Named `...Node` because `HardwareCategory` is already the #350
 * closed vocabulary (smartFurnitureDomain) — this is the TREE type.
 */
export type HardwareCategoryNode = CategoryNode;

// --- Module template ---

export interface EdgeAssignment {
  readonly side: EdgeSide;
  readonly enabled: boolean;
}

export interface BoardPart {
  readonly id: string;
  readonly code?: string;
  readonly description: string;
  readonly quantity: number;
  readonly lengthMm: number;
  readonly widthMm: number;
  /**
   * Grain (veta) is NOT set per piece — it is inherited from the resolved
   * material's grainDefault at quotation time (see resolveBom). This mirrors
   * how edgeBandId is also resolved from material.defaultEdgeBandId.
   */
  readonly edges: readonly EdgeAssignment[];
  readonly optionRole: string;
  readonly lengthFormula?: string;
  readonly widthFormula?: string;
  /**
   * Structural placement of the source component (F129): lets the joint
   * drilling rules classify pieces (lateral / base / door / back) on composed
   * modules. Absent on legacy template boardParts.
   */
  readonly componentPlacement?: ComponentPlacement;
  /**
   * #1852: catalog component an expanded part comes from, so per-component
   * rules (the #1078 hinge exception) reach it. Mirrors Go
   * BoardPart.CatalogComponentID.
   */
  readonly catalogComponentId?: string;
  readonly x?: number;
  readonly y?: number;
  readonly z?: number;
  readonly rotateX?: number;
  readonly rotateY?: number;
  readonly rotateZ?: number;
}

export interface HardwareLine {
  readonly id: string;
  readonly quantity: number;
  readonly descriptionOverride?: string;
  readonly optionRole: string;
  readonly hardwareId?: string;
  /**
   * #1579: a visible warning the resolve attaches to a derived line — today,
   * a door taller than the hinge table's last band. Never blocks and never
   * changes the quantity; surfaces render it next to the line. Mirrors
   * ResolvedHardwareLine.notice (carried through the resolve).
   */
  readonly notice?: string;
  /**
   * #1394 — optional link to the catalog component this line belongs to.
   * Set ⇒ the line is PER-COPY: the resolved BOM multiplies the quantity by
   * that component's effective copies after bindings (the same N of
   * #1383/#1384); zero copies drop the line. Empty keeps the line fixed
   * (module bulk hardware) — existing catalogs change no behavior. Mirrors
   * Go HardwareLine.ComponentID.
   */
  readonly componentId?: string;
}

export interface ExternalDims {
  readonly width: number;
  readonly height: number;
  readonly depth: number;
}

/**
 * Declarative joint drilling rules (F129) — parametric 32mm-system patterns
 * that the generator (`jointDrillingRules.ts`) turns into derived hardware
 * placements for the F128 resolver. Rules reference hardware by CATALOG CODE
 * (stable business identity, workshop-editable), not by id.
 */
export type JointKind =
  | 'side-to-floor'
  | 'side-to-top'
  | 'back-panel'
  | 'door-hinge';

/** Minifix (+ companion dowels) joint between a side panel and piso/techo. */
export interface PanelJointRule {
  /** Default 'HER-MIN-15'. */
  readonly minifixCode?: string;
  /** Default 'HER-TAQ-8X30'. */
  readonly dowelCode?: string;
  /** First/last minifix distance from the joint ends (mm). Default 50. */
  readonly endMarginMm?: number;
  /** Max gap between minifixes before inserting intermediates (mm). Default 512. */
  readonly maxSpacingMm?: number;
  /** Companion dowels at ±grid from each minifix. Default true. */
  readonly withDowels?: boolean;
}

/** Screws fixing the back panel (fondo) around its perimeter. */
export interface BackPanelRule {
  /** Default 'HER-TOR-4X50'. */
  readonly screwCode?: string;
  /** Distance from the panel edge to the screw line (mm). Default 16. */
  readonly insetMm?: number;
  /** Max gap between screws before inserting intermediates (mm). Default 400. */
  readonly maxSpacingMm?: number;
}

/** Hinge cups on the door + base plates on the side panel (sistema 32). */
export interface DoorHingeRule {
  /** Default 'HER-BIS-CL'. */
  readonly hingeCode?: string;
  /** Default 'HER-PLACA-BIS'. */
  readonly plateCode?: string;
  /** Cup center distance from the hinge edge (mm). Default 22.5. */
  readonly cupInsetMm?: number;
  /** Plate row distance from the FRONT edge (mm) — the system line. Default 37. */
  readonly systemLineMm?: number;
  /** First/last hinge distance from the door ends (mm). Default 100. */
  readonly endMarginMm?: number;
}

export interface JointDrillingRules {
  /** System 32 grid (mm). Default 32. */
  readonly gridMm?: number;
  readonly sideToFloor?: PanelJointRule;
  readonly sideToTop?: PanelJointRule;
  readonly backPanel?: BackPanelRule;
  readonly doorHinge?: DoorHingeRule;
}

/**
 * Fundamental furniture type (#109 / H14). Workshops distinguish base/wall/tall
 * units with different proportions (e.g. depth ~560 for inferiors, ~320 for
 * superiors, height ~2100 for altos). Project measure defaults are keyed by
 * this type. Unset on a Module defaults to `'inferior'` for legacy fixtures.
 * `panel` (#1496): pure termination panel — one dim is the material thickness.
 */
export type FurnitureType = 'inferior' | 'superior' | 'alto' | 'panel';

/**
 * Which of the three module dims is the panel's own thickness (#1496).
 * Only meaningful when furnitureType === 'panel'. Empty/undefined = not a panel
 * axis. The dim is DERIVED at resolve time from the FRENTE material thickness;
 * the authored number is only a display fallback.
 */
export type PanelThicknessDim = 'width' | 'height' | 'depth';

/**
 * How the floor cabinet meets the floor (zoclo / patas).
 * - none: no base BOM (wall units, or carcass only)
 * - plinth_board: melamine plinth component(s), role ZOCLO (material fallback FRENTE)
 * - plinth_strip: purchased profile by linear meter, role ZOCLO_PERFIL
 * - legs: hardware feet/levelers, role PATAS
 */
export type ModuleBaseMode =
  | 'none'
  | 'plinth_board'
  | 'plinth_strip'
  | 'legs';

export interface Module {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  /** Optional leaf-or-any-level category (MOD-09). Unset = uncategorized. */
  readonly categoryId?: string;
  /** Structure reference for composed modules (F049 / H07). Required to resolve pieces. */
  readonly structureId?: string;
  /** Component instances placed directly on this module (doors, shelves, …).
   * Combined with the referenced structure's components to produce board parts. */
  readonly components?: readonly ModuleComponentInstance[];
  /** Sub-assembly instances placed directly on this module (e.g. doors with hinges, drawers). */
  readonly agregados?: readonly ModuleAgregadoInstance[];
  readonly externalDims?: ExternalDims;
  /** Fundamental furniture type for project measure defaults (#109). */
  readonly furnitureType?: FurnitureType;
  /**
   * For `panel` furnitureType (#1496): which external dim (width/height/depth)
   * is the panel's thickness, derived from the FRENTE material at resolve time.
   * Undefined/empty = not declared (behaves as a normal module).
   */
  readonly panelThicknessDim?: PanelThicknessDim;
  /**
   * Floor base treatment (zoclo board / strip / legs). Omit → none.
   */
  readonly baseMode?: ModuleBaseMode;
  /**
   * Default zoclo/patas height B (mm) for formulas and 3D clearance.
   * Omit → domain default (100) when baseMode needs a height.
   */
  readonly baseClearanceMm?: number;
  /**
   * Commercial measure options offered to sales (H09 / #104).
   * Source of truth for sellable sizes — not Structure.presets.
   */
  readonly presets?: readonly DimensionPreset[];
  /**
   * #454: the server keeps this furniture's recipe to itself (a store drawing
   * its factory's furniture). `components`, `agregados` and the hardware lines
   * are then absent, not empty: draw it with the server's preview.
   */
  readonly recipeWithheld?: boolean;
  /** Only with `recipeWithheld`: the option groups the recipe asks for, without the ones of the base. */
  readonly optionRoles?: readonly string[];
  /** Only with `recipeWithheld`: the sub-assemblies a person can swap. */
  readonly agregadoChoices?: readonly ModuleAgregadoChoice[];
  readonly baseLaborCost?: number;
  /** Relative media URL for sales showcase (F040). */
  readonly imageUrl?: string;
  readonly hardwareLines: readonly HardwareLine[];
  readonly notes?: string;
  /** Authoritative typed authoring contract (#784/#874). The storage layer
   *  round-trips it verbatim (#905); the server owns validation and identity. */
  readonly parameterDefinitions?: readonly FurnitureParameter[];
  /** Server-owned optimistic-concurrency token (strong ETag "v<N>", #497).
   *  Present on modules loaded from the API; never authorable — If-Match is
   *  the only expected-version authority on writes. */
  readonly version?: number;
}

export interface DimensionPreset {
  readonly id: string;
  readonly name?: string;
  readonly width: number;
  readonly height: number;
  readonly depth: number;
}

/**
 * Reusable engineering **body** (cuerpo) — F049 / #99 / H04.
 * Parametric via component formulas (W/H/D). Commercial size lists live on Module.
 * `presets` is optional engineering preview only (H05 intermediate).
 *
 * #108 — Versioned structure: editing a published structure bumps `revision`
 * and pushes an immutable snapshot of the previous revision into `history`.
 * `revision` is optional on the type so legacy fixtures / old persisted
 * workspaces keep compiling; versioning helpers normalize missing → 1.
 */
export interface Structure {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  /** Documented outer size of the body. */
  readonly externalDims?: ExternalDims;
  /** Optional engineering preview sizes — not the commercial allowlist (see Module.presets). */
  readonly presets?: readonly DimensionPreset[];
  /** Component instances when this structure is used in a composed module. */
  readonly components?: readonly ModuleComponentInstance[];
  /** Sub-assembly instances placed on this structure. */
  readonly agregados?: readonly ModuleAgregadoInstance[];
  readonly notes?: string;
  /** Soft-delete / hide from pickers. Default true when omitted. */
  readonly active?: boolean;
  /**
   * Monotonic revision number (#108). Defaults to 1 when absent (legacy data).
   * Incremented by `bumpStructureRevision` on each edit.
   */
  readonly revision?: number;
  /**
   * Immutable snapshots of previous revisions (#108), newest first.
   * `history[0]` is always the most recently superseded revision.
   */
  readonly history?: readonly StructureRevision[];
  /**
   * Joint drilling rules override (F129): when omitted the workshop defaults
   * (`DEFAULT_JOINT_DRILLING_RULES`) apply. Drilling-only — does NOT bump the
   * BOM revision (rules never change materials or piece dimensions).
   */
  readonly jointDrillingRules?: JointDrillingRules;
}

/**
 * Immutable snapshot of a superseded Structure revision (#108).
 * Captures only the fields that affect BOM resolution so the pinned revision
 * can be re-resolved exactly as it was at quotation time.
 */
export interface StructureRevision {
  readonly revision: number;
  readonly code: string;
  readonly name: string;
  readonly externalDims?: ExternalDims;
  readonly presets?: readonly DimensionPreset[];
  readonly components?: readonly ModuleComponentInstance[];
  readonly agregados?: readonly ModuleAgregadoInstance[];
}

// --- Reusable components (F049 / H07) ---

export type ComponentPlacement =
  | 'base' | 'superior' | 'lateral_izquierdo' | 'lateral_derecho'
  | 'frontal' | 'trasera' | 'interno' | 'puerta'
  | 'frente_cajon' | 'custom';

export type ComponentGeometry =
  | {
      readonly kind: 'rectangular_board';
      /** Default length; overridden by lengthFormula at resolution time when present. */
      readonly lengthMm: number;
      /** Default width; overridden by widthFormula at resolution time when present. */
      readonly widthMm: number;
      readonly thicknessMm: number;
      /** Optional parametric formula (W/H/D variables) — overrides lengthMm when set. */
      readonly lengthFormula?: string;
      /** Optional parametric formula (W/H/D variables) — overrides widthMm when set. */
      readonly widthFormula?: string;
    };

export interface Perforation {
  readonly id: string;
  readonly relativePosition: { readonly xPercent: number; readonly yPercent: number };
  readonly diameterMm: number;
  readonly depthMm: number;
  readonly type: 'through' | 'blind' | 'dowel' | 'shelf_pin' | 'hinge_cup';
}

/**
 * Board face a piece of hardware is anchored to, expressed in the board-LOCAL
 * frame (local X = width, Y = thickness, Z = length). This is a visualization
 * anchor — distinct from {@link Perforation} which models CNC machining and has
 * a different lifecycle/consumers (VH-02).
 */
export type AnchorFace = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom';

/**
 * Visualization anchor for a piece of hardware on a board face. The position is
 * expressed in millimeters from the face's origin corner along the two in-plane
 * axes — fixed and independent of the resolved board size (a handle at 38 mm
 * from the edge stays at 38 mm regardless of the door width). This is the data
 * the CNC perforation pipeline consumes. Optional per-instance rotation/scale.
 * Rides the component-instance overrides JSONB — no dedicated migration (VH-02).
 * Distinct from {@link Perforation} (CNC/machining).
 */
export type DoorAccessoryRole = 'hinge' | 'handle';

/**
 * Associates a hardware placement to a specific door within a multi-door
 * furniture and identifies its role on that door. Populated by the
 * authoring-resolve engine when the hardware is a door accessory; purely
 * decorative/grouping metadata for the SketchUp inspector UI — never used as
 * manufacturing identity (the hardwarePlacementId + catalogHardwareId are
 * authoritative).
 */
export interface DoorAffinity {
  /** 0-based index that matches the door slot copy (0 = first door, 1 = second). */
  readonly doorSlotIndex: number;
  /** Short display label for the inspector (e.g. "Puerta 1 · Izquierda"). */
  readonly doorLabel: string;
  /** Raw swing side so badges stay consistent with the mueble-level enum copy. */
  readonly swingSide: 'left' | 'right';
  /** Accessory role on the door (hinge = bisagra on the axis; handle = jaladera opposite). */
  readonly accessoryRole: DoorAccessoryRole;
  /** Ordinal of this accessory within the same (door, role) group (1st hinge, 2nd hinge…). */
  readonly accessoryIndex: number;
}

export interface HardwarePlacement {
  /**
   * Concrete catalog hardware. Optional when `optionRole` is set (#1046): the
   * concrete item resolves from the design's option choices at resolve time,
   * mirroring `HardwareLine.hardwareId`. Exactly one of `hardwareId` /
   * `optionRole` must be usable — neither is an authoring error, and a role
   * without a choice fails closed on required groups.
   */
  readonly hardwareId?: string;
  /**
   * Option-group code (kind `hardware`) when the concrete item is chosen
   * later (Blum vs Hafele vs económica — #1046). Drilling, machining and
   * demand always consume the RESOLVED concrete hardware, never the role.
   */
  readonly optionRole?: string;
  readonly anchorFace: AnchorFace;
  readonly relativePosition: {
    readonly xMm: number;
    readonly yMm: number;
    readonly xFormula?: string;
    readonly yFormula?: string;
    /**
     * Panel-side reference for X (#1453 F2): the base the mm/formula offset
     * resolves against on the anchor face. Absent/'min' = the face's origin
     * corner (the historical absolute behavior); 'max' = the far edge;
     * 'center' = the face's midpoint — `(xRef center, 0)` centers without
     * knowing the hardware's size.
     */
    readonly xRef?: 'min' | 'max' | 'center';
    /** Panel-side reference for Y (#1453 F2) — same semantics as `xRef`. */
    readonly yRef?: 'min' | 'max' | 'center';
  };
  /**
   * Which point of the HARDWARE lands on the resolved panel point (#1453
   * F2). 'mount' (default/absent) = the hardware origin — grip center for
   * parametric shapes, the asset's mountFrame origin — exactly the
   * historical behavior. 'center' = bbox center (corner-authored assets).
   * 'hole:<opId>' = that machining operation's position (drilling-aligned).
   */
  readonly hwAnchor?: 'mount' | 'center' | `hole:${string}`;
  readonly rotationDeg?: HardwareRotationDeg;
  readonly scale?: number;
  /** Optional role within a multi-part hardware profile (F128): e.g. 'cam' vs 'bolt' for minifix. */
  readonly partRole?: string;
  /**
   * Application-specific machining that REPLACES the catalog profile for this
   * placement (F129). Joint generators use it when the physical application
   * differs from the generic catalog footprint — e.g. back-panel screws are a
   * THROUGH pilot on the fondo, while the catalog tornillo is a 35mm blind
   * pilot for thick members. Keep undefined to use the catalog profile.
   */
  readonly derivedMachining?: HardwareMachiningProfile;
  /**
   * Optional door affinity for hinges/handles on door boards. Pure UI grouping
   * metadata. Leave undefined for non-door hardware (connectors, slides, etc.).
   */
  readonly doorAffinity?: DoorAffinity;
  /**
   * #1579 PR2: the placement is a PATTERN, not a piece — the engine expands it
   * to as many positions as the door's effective hinge count demands, using
   * the door board's REAL bay dimensions. `relativePosition.xMm/xFormula`
   * keeps the hinge edge; the end offsets (bottom/top, in mm from each door
   * end) replace the placement's y. Doors only: a countRule on any other
   * placement is an authoring error at resolve time. Fixed placements without
   * it remain authored intent and keep winning.
   */
  readonly countRule?: HingeCountRule;
  /**
   * #1452: aims the placement at ONE copy of a repeated recipe row
   * (quantity > 1) — the 0-based index of the copy within its row, the same
   * `i` the row's spatial formulas see. Absent = every copy of the row (the
   * historical behavior). Explicit only: nothing mirrors a placement onto
   * another copy — a mirrored sibling is its own record («Duplicar
   * espejada»). An index outside the row's copies is an authoring error.
   * Mirrors Go `HardwarePlacement.CopyIndex`.
   */
  readonly copyIndex?: number;
}

/**
 * #1579 PR2: how one hinge placement pattern derives its count. One kind
 * today: the door-height demand (exception → the chosen hinge's table →
 * factory policy → library ladder, the same ladder the quote buys with).
 */
export interface HingeCountRule {
  readonly kind: 'hingeDemand';
  /** Distance from the door's bottom end to the first hinge, in mm. */
  readonly endOffsetBottomMm: number;
  /** Distance from the door's top end to the last hinge, in mm. */
  readonly endOffsetTopMm: number;
}

/**
 * #1052 slice 1: persisted construction block of a component entity —
 * constructive role, active joinery faces and the joinery system override
 * as chosen in the editor's Construcción tab. Absent = inherit everything.
 * The station pattern (stationsCount/margins) deliberately stays in the
 * factory policy overlay (#875); the engine does not consume this block
 * yet (slice 2).
 */
export interface ComponentConstruction {
  readonly constructiveRole?: ConstructiveRole;
  readonly connectionFaces?: readonly ConnectionFace[];
  readonly joinerySystemId?: JoinerySystemId;
}

export interface Component {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly placement: ComponentPlacement;
  readonly geometry: ComponentGeometry;
  readonly defaultEdges: readonly EdgeAssignment[];
  readonly perforations?: readonly Perforation[];
  readonly optionRoles: readonly string[];
  readonly construction?: ComponentConstruction;
  readonly notes?: string;
  readonly active: boolean;
  readonly xFormula?: string;
  readonly yFormula?: string;
  readonly zFormula?: string;
  readonly rotateX?: number;
  readonly rotateY?: number;
  readonly rotateZ?: number;
  /** Whether this component represents an opening front (door, flap) in presentation. */
  readonly canOpen?: boolean;
  /** Maximum opening angle in degrees (e.g. 90, 110). Default 110 for doors. */
  readonly maxOpeningAngleDeg?: number;
}

export interface ModuleComponentInstance {
  readonly componentId: string;
  readonly quantity: number;
  readonly placementOverride?: ComponentPlacement;
  readonly overrides?: {
    readonly edges?: readonly EdgeAssignment[];
    readonly notes?: string;
    /** Per-instance length formula (W/H/D) — overrides the component's formula/length. */
    readonly lengthFormula?: string;
    /** Per-instance width formula (W/H/D) — overrides the component's formula/width. */
    readonly widthFormula?: string;
    readonly xFormula?: string;
    readonly yFormula?: string;
    readonly zFormula?: string;
    readonly rotateX?: number;
    readonly rotateY?: number;
    readonly rotateZ?: number;
    /**
     * Visualization anchors for parametric handles on this board instance
     * (VH-02). Rides this overrides JSONB — no dedicated migration. The
     * renderer resolves each via `resolveHardwarePlacement` (PR2).
     */
    readonly hardwarePlacements?: readonly HardwarePlacement[];
    /** Declarative dimension calculation for length (R1, R8, R9) */
    readonly lengthRule?: AssemblyDimensionRule;
    /** Declarative dimension calculation for width (R1, R8, R9) */
    readonly widthRule?: AssemblyDimensionRule;
    /** Declarative rigid placement in assembly space (R8) */
    readonly placementRule?: AssemblyAnchorRule;
  };
}

// --- Presentation motion types (Slice B / #529) ---

/** Which face of the agregado's local bounding box the pivot is on. */
export type AgregadoPivotSide = 'left' | 'right' | 'top' | 'bottom';

/** Unit direction vector in the agregado's local coordinate frame. */
export interface AgregadoLocalAxis {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** Rotation about a fixed pivot edge or a custom point — e.g. a hinged door swing. */
export interface AgregadoRotateMotion {
  readonly kind: 'rotate';
  readonly pivot: AgregadoPivotSide | { readonly localMm: [number, number, number] };
  readonly axis: AgregadoLocalAxis;
  readonly openAngleDeg: number;
}

/** Linear translation along a local axis — e.g. a sliding door or drawer. */
export interface AgregadoTranslateMotion {
  readonly kind: 'translate';
  readonly axis: AgregadoLocalAxis;
  readonly distanceMm: number;
}

/** A single keyframe in a multi-step motion sequence. */
export interface AgregadoMotionKeyframe {
  readonly progress: number; // 0..1
  readonly translationMm: [number, number, number];
  readonly rotationDeg?: { readonly x?: number; readonly y?: number; readonly z?: number };
}

/** Fully authored keyframe sequence for complex motions (fold-down, flip-up, etc.). */
export interface AgregadoKeyframedMotion {
  readonly kind: 'keyframes';
  readonly keyframes: readonly AgregadoMotionKeyframe[];
}

/**
 * How this sub-assembly moves in the 3D presentation (open/close animation).
 * Presentation-only — never reaches BOM, CNC, or cost calculation.
 */
export type AgregadoPresentationMotion =
  | AgregadoRotateMotion
  | AgregadoTranslateMotion
  | AgregadoKeyframedMotion;

// --- Agregado entity ---

/**
 * A reusable sub-assembly composed of ComponentInstances + HardwareLines.
 * Examples: a drawer, a door with hinges and handle, a divider panel group.
 * Added to a module via ModuleAgregadoInstance (quantity + optional mirror flag).
 */
/** #454: which group picks a sub-assembly and which one it carries by default. */
export interface ModuleAgregadoChoice {
  readonly optionRole: string;
  readonly agregadoId: string;
}

export interface Agregado {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly description?: string;
  readonly notes?: string;
  readonly active?: boolean;
  /** #454: as in `Module`; `optionRoles` are the groups this sub-assembly asks for. */
  readonly recipeWithheld?: boolean;
  readonly optionRoles?: readonly string[];
  /**
   * Reference (bounding-box) dimensions for the sub-assembly.
   * W/H/D formulas in child components resolve against these.
   */
  readonly externalDims?: ExternalDims;
  /** Board components that make up this sub-assembly. Sole authority for fabricated parts (R8). */
  readonly components?: readonly ModuleComponentInstance[];
  /** Fixed hardware included per unit (bisagras, correderas, jaladeras, etc.). */
  readonly hardwareLines?: readonly HardwareLine[];
  /** Optional commercial kit hardware ID (e.g. Blum MERIVOBOX kit box) */
  readonly commercialKitHardwareId?: string;
  /** Rigid 3D hardware members (runners, sides, brackets) */
  readonly rigidMembers?: readonly AgregadoRigidMember[];
  /** Sets of discrete commercial sizing options for this assembly */
  readonly variantSets?: readonly AgregadoVariantSet[];
  /** Rules for selecting and validating variants based on available space */
  readonly compatibilityRules?: readonly AssemblyCompatibilityRule[];
  /**
   * #1633: marcador explícito de familia de cajón (marca/línea). Su presencia
   * — no el sufijo «-CAJON» del código — identifica el sistema de cajón.
   */
  readonly drawerSystem?: AgregadoDrawerSystem;
  /**
   * How this sub-assembly moves in the 3D presentation (door swing, drawer slide,
   * fold-down panel, etc.). Presentation-only — never reaches BOM or cost (#529).
   */
  readonly presentationMotion?: AgregadoPresentationMotion;
}

/**
 * Reference to an Agregado placed inside a Module or Structure, with
 * spatial positioning, local bounding box, stacking, and overrides.
 */
export interface ModuleAgregadoInstance {
  readonly id?: string;
  readonly agregadoId: string;
  /**
   * Option-group code (kind `agregado`) when the concrete sub-assembly is chosen
   * by role (#1472). When omitted, agregadoId is the sole concrete sub-assembly.
   */
  readonly optionRole?: string;
  readonly name?: string;
  /** Spatial position (X, Y, Z formulas or mm) inside the parent furniture piece. */
  readonly position?: {
    readonly xFormula?: string;
    readonly yFormula?: string;
    readonly zFormula?: string;
  };
  /** Local bounding box dimensions (W, H, D formulas or mm) for the sub-assembly space. */
  readonly dimensions?: {
    readonly widthFormula?: string;
    readonly heightFormula?: string;
    readonly depthFormula?: string;
  };
  readonly quantity: number;
  /** Direction for distributing N units (e.g. vertical stack of drawers). */
  readonly layoutDirection?: 'vertical' | 'horizontal' | 'none';
  /** Clearance/gap between stacked units in mm (default 0). */
  readonly gapMm?: number;
  /** When true, the sub-assembly is mirrored (e.g. door opening to the opposite side). */
  readonly mirrored?: boolean;
  /** Hardware option overrides per instance (e.g. { JALADERA: 'jaladera-gola-256' }). */
  readonly optionOverrides?: Record<string, string>;
}

// --- Project / quotation ---

/**
 * Shop-floor pipeline status per line item (PROD-3.1 / #226).
 * Factory-only; does not affect BOM, price, or design.
 */
export type ItemFloorStatus =
  | 'pending'
  | 'cut'
  | 'edged'
  | 'assembled'
  | 'packaged'
  | 'loaded'
  | 'installed';

/** How a floor transition was performed (F092; 'activity' = F094 claim finish). */
export type FloorEventSource = 'scan' | 'manual' | 'dispatch' | 'api' | 'activity';

/**
 * Immutable entry of the shop-floor log (F092): one per floor status
 * transition, answering who/when/how. Never mutated — history only.
 */
export interface FloorStatusEvent {
  readonly id: string;
  readonly projectId: string;
  readonly itemId: string;
  readonly from: ItemFloorStatus;
  readonly to: ItemFloorStatus;
  /** ISO timestamp of the transition. */
  readonly at: string;
  readonly byUserId?: string;
  readonly byName?: string;
  readonly source: FloorEventSource;
  /** Reason when the transition skipped stages (jump), e.g. dispatch loading. */
  readonly note?: string;
}

/** Free per-item dimensions override (F144 / #310), mm. */
export interface ItemCustomDims {
  readonly widthMm: number;
  readonly heightMm: number;
  readonly depthMm: number;
}

/**
 * Structural slice of Project the BOM engine aggregates consume (#577). A
 * canonical release derivation builds this context from the immutable
 * DesignRevision snapshot instead of the mutable project quote state — the
 * full Project structurally satisfies it.
 */
export type BomProjectContext = Pick<Project, 'id' | 'items' | 'projectLevelChoices' | 'kitchenLayout'>;

export interface ProjectItem {
  readonly id: string;
  readonly moduleId: string;
  readonly quantity: number;
  readonly optionChoices: OptionChoices;
  /** Chosen commercial finish per option group (#1209): group_code -> finish preset id. */
  readonly optionFinishes?: OptionChoices;
  /**
   * #781 — frozen manufacturing occurrence ordinal (1-based). The shared
   * workshop-code authority: when present on every item, occurrence order
   * (and therefore which repeated module is `-L2-`, `-L3-`…) follows it —
   * identical to the release lane's frozen liberation order. Optional:
   * hand-built contexts without a frozen order fall back to the documented
   * canonical id order.
   */
  readonly workshopOccurrenceOrdinal?: number;
  /**
   * #781 — physical furniture instance id from the frozen release projection.
   * Carried as a SEPARATE field so ProjectItem.id always retains the
   * original quote-line/project-item identity. Never replaces item.id.
   */
  readonly furnitureInstanceId?: string;
  /**
   * Selected commercial measure preset from Module.presets (H09 / #104).
   * Required when the module defines presets; ignored when none.
   */
  readonly measurePresetId?: string;
  /**
   * Free per-item dimensions (F144 / #310): mm override of W/H/D for this
   * quote line. Wins over the commercial preset; flows to BOM/cut/price/3D
   * via resolveItemDims / resolveBom dimsOverride. Only valid for composed
   * (parametric) modules — validated by validateItemCustomDims.
   */
  readonly customDims?: ItemCustomDims;
  /**
   * Base treatment override for this line (F087): how the unit meets the floor
   * (zoclo board / purchased profile / legs / none). Wins over the catalog
   * module's `baseMode`; written at add-to-project time from the furniture
   * type default and editable per item in Proyectar.
   */
  readonly baseMode?: ModuleBaseMode;
  /**
   * Pinned structure revision (#108). Pegged onto the item when the project is
   * closed (quoted/accepted/produced) so later structure edits don't mutate the
   * frozen BOM. Re-resolving uses `resolveStructureRevision(structure, pin)`.
   */
  readonly structureRevisionPin?: number;
  /**
   * Floor progress (PROD-3.1). Omitted = pending.
   */
  readonly floorStatus?: ItemFloorStatus;
}

/**
 * Factory OP tracking (PROD-3.2 / #227).
 * Revision + fingerprints for stale-export warnings; independent of quote `version`.
 */
export interface ProjectProductionState {
  /** Monotonic OP revision (starts at 1 when plant-ready). */
  readonly revision: number;
  readonly revisionAt: string;
  /** Design fingerprint at last revision freeze. */
  readonly fingerprint?: string;
  readonly lastExportRevision?: number;
  readonly lastExportAt?: string;
  /** Design fingerprint when last factory export was generated. */
  readonly lastExportFingerprint?: string;
}

/** Floor base vs wall-hung elevation for kitchen plan (#133). */
export type PlacementElevation = 'floor' | 'wall';

/**
 * Kind of wall opening (F145/#311). Presentation-only — never reaches BOM.
 */
export type WallOpeningKind = 'window' | 'door' | 'pass';

export const WALL_OPENING_KINDS: readonly WallOpeningKind[] = [
  'window',
  'door',
  'pass',
];

export const WALL_OPENING_KIND_LABELS_ES: Readonly<
  Record<WallOpeningKind, string>
> = {
  window: 'Ventana',
  door: 'Puerta',
  pass: 'Pasaje',
};

/** Kind defaults (mm) when the caller omits height/sill. */
export const WALL_OPENING_DEFAULTS_MM: Readonly<
  Record<WallOpeningKind, { readonly heightMm: number; readonly sillMm: number }>
> = {
  window: { heightMm: 1200, sillMm: 900 },
  door: { heightMm: 2100, sillMm: 0 },
  pass: { heightMm: 900, sillMm: 1050 },
};

/**
 * A hole in a wall: window, door or pass-through (F145/#311).
 * `offsetMm` runs along the wall from its start; `sillMm` is the bottom
 * height from the floor (0 for doors). Presentation-only — never in BOM.
 */
export interface WallOpening {
  readonly id: string;
  readonly kind: WallOpeningKind;
  /** Distance along the wall from its start (mm). */
  readonly offsetMm: number;
  readonly widthMm: number;
  /** Vertical size (mm). Omit = kind default (window 1200 / door 2100 / pass 900). */
  readonly heightMm?: number;
  /** Bottom height from floor (mm). Omit = kind default (window 900 / door 0 / pass 1050). */
  readonly sillMm?: number;
}

/**
 * Straight wall segment in plan (mm).
 * angleDeg: 0 = along +X, 90 = along +Y (L kitchen).
 */
export interface KitchenWall {
  readonly id: string;
  readonly lengthMm: number;
  readonly name?: string;
  /** Direction of the wall in plan degrees (0 = +X). */
  readonly angleDeg: number;
  /** Optional start; if omitted, chained from previous wall end. */
  readonly originXMm?: number;
  readonly originYMm?: number;
  /** Optional per-wall ambient material override. Omit = inherit space wallMaterialId. */
  readonly wallMaterialId?: string;
  /** Wall openings (windows/doors/passes). Presentation-only — never in BOM. */
  readonly openings?: readonly WallOpening[];
}

/** How a quote unit is anchored in the kitchen plan. Default `wall`. */
export type PlacementMode = 'wall' | 'free';

/**
 * Placement of one copy of a quote line on a wall or free (island).
 * Does not affect BOM — presentation/obra only (#133 / free-place icebox).
 */
export interface ProjectItemPlacement {
  readonly itemId: string;
  /** 0-based index when ProjectItem.quantity > 1. */
  readonly instanceIndex: number;
  /**
   * Wall id when mode is `wall` (or omitted). Empty / ignored when mode is `free`.
   */
  readonly wallId: string;
  /** Distance along the wall from the wall start (mm). Ignored when free. */
  readonly offsetMm: number;
  readonly elevation: PlacementElevation;
  /**
   * Clearance under this unit for plinth/legs (zoclo/patas), mm.
   * Only used when elevation is `floor`. Omit to inherit layout default.
   */
  readonly baseClearanceMm?: number;
  /**
   * `free` = island / free place on the floor plane (not snapped to a wall).
   * Omit or `wall` = classic wall-run placement.
   */
  readonly mode?: PlacementMode;
  /** Plan X (mm) when mode is free. */
  readonly freeXMm?: number;
  /** Plan Y / depth (mm) when mode is free. */
  readonly freeYMm?: number;
  /** Plan yaw (degrees) when mode is free. 0 = face +Y depth into room convention. */
  readonly freeYawDeg?: number;
}

/**
 * Background plan image (PDF page exported as PNG/JPG, photo of blueprint, etc.).
 * Presentation only — not BOM. Used to trace walls in Proyectar.
 */
export interface KitchenPlanUnderlay {
  /** Media path or data URL of the plan image. */
  readonly imageUrl: string;
  /** Horizontal span of the image in workshop mm. */
  readonly widthMm: number;
  /** Vertical span of the image in workshop mm. */
  readonly heightMm: number;
  /** Min-corner of the image in plan coords (default 0). */
  readonly originXMm?: number;
  readonly originYMm?: number;
  /** 0–1; default ~0.45 in UI. */
  readonly opacity?: number;
  /** Original file name for UI. */
  readonly fileName?: string;
}

/**
 * One named environment (cocina, baño, living…) inside a kitchen plan.
 * Walls + placements are local to the space. Presentation only — not BOM.
 */
export interface KitchenSpace {
  readonly id: string;
  readonly name: string;
  readonly walls: readonly KitchenWall[];
  readonly placements: readonly ProjectItemPlacement[];
  readonly baseClearanceMm?: number;
  readonly wallCabinetZMm?: number;
  readonly showCountertop?: boolean;
  /**
   * Ambient floor material for the 3D room scene (presentation-only, #4148).
   * Resolves against `Catalog.ambientMaterials` (surfaceType 'floor'). Omit = none.
   */
  readonly floorMaterialId?: string;
  /**
   * Ambient wall material for the 3D room scene (presentation-only, #4148).
   * Resolves against `Catalog.ambientMaterials` (surfaceType 'wall'). Omit = none.
   */
  readonly wallMaterialId?: string;
  /**
   * Ambient ceiling material for the 3D room scene (presentation-only).
   * Resolves against `Catalog.ambientMaterials` (surfaceType 'ceiling'). Omit = default white paint.
   */
  readonly ceilingMaterialId?: string;
  /**
   * Ambient countertop material for the 3D room scene (presentation-only).
   * Resolves against `Catalog.ambientMaterials`. Omit = default color.
   */
  readonly countertopMaterialId?: string;
  /** Show the room ceiling in the 3D scene (Q1, #4151). Default undefined = OFF. */
  readonly showCeiling?: boolean;
  /** Optional floor-plan underlay for this space. */
  readonly underlay?: KitchenPlanUnderlay;
}

/**
 * Soft lock: who is editing the kitchen plan (Proyectar).
 * Expires if not renewed — prevents silent multi-user overwrite without OT.
 */
export interface ProjectPlanEditSession {
  readonly userId: string;
  readonly userName: string;
  /** ISO-8601 expiry; after this the session is free. */
  readonly expiresAt: string;
}

/** Optional kitchen plan attached to a project. */
export interface ProjectKitchenLayout {
  /**
   * Active space content (mirrored from `spaces[active]` when multi-ambiente).
   * Existing consumers (3D, prune, studio) read these fields.
   */
  readonly walls: readonly KitchenWall[];
  readonly placements: readonly ProjectItemPlacement[];
  /**
   * Default clearance under floor cabinets for plinth/legs (zoclo/patas), mm.
   * Typical workshop values: 80–150. Omit → domain default (100).
   */
  readonly baseClearanceMm?: number;
  /**
   * Bottom height of wall-hung units (alacenas), mm from floor.
   * Typical 1400–1500. Omit → domain default (1400).
   */
  readonly wallCabinetZMm?: number;
   /**
    * When true, 3D shows a simple visual countertop on floor cabinets.
    * Presentation only — not BOM. Omit → true (obra look).
    */
   readonly showCountertop?: boolean;
  /**
   * Ambient countertop material for the 3D room scene (presentation-only).
   * Mirror of active space's ref. Omit = default color.
   */
   readonly countertopMaterialId?: string;
  /**
   * Ambient floor material for the 3D room scene (presentation-only, #4148).
   * Mirror of the active space's ref — resolved against
   * `Catalog.ambientMaterials` (surfaceType 'floor') by the caller. Omit = none.
   */
   readonly floorMaterialId?: string;
  /**
   * Ambient wall material for the 3D room scene (presentation-only, #4148).
   * Mirror of the active space's ref. Omit = none.
   */
   readonly wallMaterialId?: string;
  /**
   * Ambient ceiling material for the 3D room scene (presentation-only).
   * Mirror of the active space's ref. Omit = default white paint.
   */
   readonly ceilingMaterialId?: string;
  /** Show the room ceiling in the 3D scene (Q1, #4151). Mirror of active space. */
   readonly showCeiling?: boolean;
   /**
    * Named spaces (multi-ambiente). When omitted, the top-level walls/placements
    * are treated as a single default space ("Cocina").
    */
   readonly spaces?: readonly KitchenSpace[];
  /** Id of the active space; mirrored into top-level walls/placements. */
  readonly activeSpaceId?: string;
  /** Underlay of the active space (mirrored). */
  readonly underlay?: KitchenPlanUnderlay;
}

/** Simple installation checklist item (#139). */
export interface InstallationChecklistItem {
  readonly id: string;
  readonly label: string;
  readonly done: boolean;
}

/** Default checklist template for new projects / first open. */
export const DEFAULT_INSTALLATION_CHECKLIST: readonly Omit<
  InstallationChecklistItem,
  'id'
>[] = [
  { label: 'Verificar medidas en obra', done: false },
  { label: 'Nivelar y fijar módulos', done: false },
  { label: 'Instalar herrajes y ajustes', done: false },
  { label: 'Sellar juntas y limpiar', done: false },
  { label: 'Entrega y conformidad cliente', done: false },
] as const;

/**
 * Volume discount tier (#202). Each tier defines a minimum quantity threshold
 * and the discount percentage applied when the project's total item quantity
 * reaches or exceeds that threshold. Tiers are evaluated highest-first: the
 * most generous applicable tier wins.
 */
export interface DiscountTier {
  /** Unique id (crypto.randomUUID or similar). */
  readonly id: string;
  /** Human-readable label shown in the UI (e.g. "10+ unidades"). */
  readonly label: string;
  /** Minimum total item quantity to activate this tier (>= 1). */
  readonly minQuantity: number;
  /** Discount percentage (0–100) applied to the sale price. */
  readonly discountPercent: number;
}

/** #1375: Authoring surface per project ('sketchup' | 'proyectar'). */
export type ProjectAuthoringSurface = 'sketchup' | 'proyectar';

export interface Project {
  readonly id: string;
  readonly name: string;
  readonly customerId: string;
  readonly authoringSurface?: ProjectAuthoringSurface;
  /**
   * #1599: first moment the project was created or synced from SketchUp in
   * library developer mode (server-stamped, permanent, read-only). Absent =
   * not marked; never inferred from createdAt.
   */
  readonly devModeMarkedAt?: string;
  readonly organizationId?: string;
  readonly salesOrganizationId?: string;
  readonly manufacturingOrganizationId?: string;
  readonly createdBy?: string;
  /**
   * Portfolio owner user id (F034 / OWN-*). May differ from createdBy after reassignment.
   */
  readonly ownerUserId?: string;
  /**
   * Technical / Production engineer in charge (CRM Phase 2).
   */
  readonly assignedEngineerId?: string;
  /**
   * Engineering & production lifecycle stage (CRM Phase 2).
   */
  readonly technicalStatus?: ProjectTechnicalStatus;
  /**
   * Date/time when site measurements/survey were completed.
   */
  readonly surveyCompletedAt?: string;
  /**
   * Planned installation date in Obra (YYYY-MM-DD).
   */
  readonly installationScheduledDate?: string;
  /**
   * Delivery date agreed with the customer (#1648, YYYY-MM-DD). Server-authored
   * through the delivery-commitment command; never written by the aggregate PUT.
   */
  readonly committedDeliveryDate?: string;
  readonly currency: string;

  readonly marginFactor: number;
  readonly laborFixedCost: number;
  /**
   * Transient (#1831): the template a new project was created from. Sent only
   * on create so the server can copy the template's cost fields for an actor
   * that cannot see costs (their template GET is redacted). Never persisted.
   */
  readonly sourceTemplateId?: string;
  readonly status: ProjectStatus;
  /**
   * Commercial outcome status separating commercial pipeline from physical manufacturing (OC-011).
   */
  readonly commercialStatus?: import('./projectLifecycle').CommercialStatus;
  readonly items: readonly ProjectItem[];
  /**
   * Optional volume discount tiers (#202). Sorted descending by minQuantity.
   * The first tier whose minQuantity <= totalItemQuantity applies.
   */
  readonly discountTiers?: readonly DiscountTier[];
  /**
   * Default option choices for all line items (F029 / #35).
   * Effective per item: item.optionChoices[role] || projectLevelChoices[role].
   * Empty/missing line values inherit the project default.
   */
  readonly projectLevelChoices?: OptionChoices;
  /**
   * Project-level measure defaults keyed by furniture type (#109 / H14).
   * When set, the add-item flow pre-selects the module preset whose depth/height
   * is closest to these values for the module's furnitureType. Per-line
   * measurePresetId always wins. Dimensions in mm.
   */
  readonly measureDefaults?: {
    readonly [type in FurnitureType]?: {
      readonly depth?: number;
      readonly height?: number;
    };
  };
  /**
   * Optional kitchen plan (walls + placements). Omitted = linear 3D run only.
   */
  readonly kitchenLayout?: ProjectKitchenLayout;
  /**
   * Soft lock for Proyectar multi-user collaboration.
   * When present and not expired, another editor should open read-only.
   */
  readonly planEditSession?: ProjectPlanEditSession;
  /**
   * Optional installation checklist for obra (#139).
   */
  readonly installationChecklist?: readonly InstallationChecklistItem[];
  /**
   * Optional nesting import (real sheets used) from external optimizer (#142).
   */
  readonly nestingImport?: {
    readonly importedAt: string;
    readonly sourceName?: string;
    readonly rows: readonly {
      readonly materialCode: string;
      readonly sheetsUsed: number;
      readonly areaM2?: number;
    }[];
  };
  /**
   * 2D Guillotine Cut Plan for board cutting & warehouse exact sheet requisition (F115).
   */
  readonly cutPlan?: import('./optimizer/types').CutPlan;
  /**
   * Factory OP revision / export tracking (PROD-3.2 / #227).
   */
  readonly production?: ProjectProductionState;
  /**
   * Shop-floor transition log (F092), oldest first. Appended on every
   * floor status change (web, floor-scan, dispatch) so the workshop can
   * answer who/when/how. Local JSON repos persist it inside the project;
   * the Go API serves it from `project_item_floor_events`.
   */
  readonly floorEvents?: readonly FloorStatusEvent[];
  /**
   * Engineering audit log. Records who started engineering, when docs
   * were generated, and when the project was sent to production.
   */
  readonly engineeringLog?: import('./engineering').EngineeringLog;
  /**
   * Almacén's explicit "materials complete" release stamp — the gate that
   * makes the project visible to the production floor (processStage).
   */
  readonly materialsRelease?: import('./processStage').MaterialsRelease;
  readonly cancelledAt?: string;                          // ISO timestamp — explicit cancel
  readonly notes?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Present when closed (quoted/accepted/produced); ignored while draft. */
  readonly priceSnapshot?: QuotePriceSnapshot;
  /**
   * Monotonic version number (#200). Defaults to 1 when absent (legacy data).
   * Incremented on each snapshot (status change or manual save).
   */
  readonly version?: number;
  /**
   * Immutable snapshots of previous versions (#200), newest first.
   * `history[0]` is always the most recently superseded version.
   */
  readonly history?: readonly ProjectVersion[];
  /**
   * Append-only lifecycle event log (OC-010 / docs/project-lifecycle.md).
   */
  readonly events?: readonly import('./projectLifecycle').ProjectEvent[];
  /**
   * Formal design revisions (OC-020).
   */
  readonly designRevisions?: readonly import('./projectLifecycle').DesignRevision[];
  /**
   * Multi-role approvals (OC-021: customer, technical, supervisor).
   */
  readonly approvals?: readonly import('./projectLifecycle').Approval[];
  /**
   * Auditable production release gate (OC-022).
   */
  readonly productionRelease?: import('./projectLifecycle').ProductionRelease;
  /**
   * Server-owned projection of the ONE release authority (#577 / OPS-DT-1):
   * the canonical ProductionRelease when one exists (source "canonical"),
   * else the legacy OC-022 blob (source "legacy"). Computed on read by the
   * API; operational gates must prefer this over `productionRelease`.
   */
  readonly resolvedProductionRelease?: import('./releaseAuthority').ProductionReleaseAuthority;
  /**
   * #740 — server-owned projection of the durable per-release Engineering
   * state of the RESOLVED release authority (absent = pending). Computed on
   * read by the API; engineering completion never implies material
   * authorization or physical work.
   */
  readonly releaseEngineering?: import('./engineering').ReleaseEngineeringState;
  /**
   * #741 — server-owned projection of the control state of the release that
   * owns this obra's work (absent = no canonical release or its owner is
   * ambiguous). Computed on read by the API; never sent back on writes.
   */
  readonly releaseWork?: import('./releaseWork').ReleaseWorkState;
  /**
   * #697 review — server-owned projection that positively identifies this
   * project as participating in the Digital Thread (it has project-owned
   * FurnitureInstances, quote revisions, DT designs or a canonical production release). The ONE signal that
   * separates modern DT projects from true pre-Digital-Thread ones: legacy
   * accepted/produced status compatibility never applies when true.
   * `undefined` = the projection is absent (local mode / stale payloads).
   */
  readonly hasDigitalThreadContext?: boolean;
  /**
   * Formal change orders for post-approval/post-release scope modifications (OC-024).
   */
  readonly changeOrders?: readonly import('./projectLifecycle').ChangeOrder[];
  /**
   * Physical piece instances tracked across cutting, CNC and edge banding (OC-030).
   */
  readonly partInstances?: readonly import('./partExecution').PartInstance[];
  /**
   * Module unit execution states tracked across assembly, QC and dispatch (OC-033).
   */
  readonly moduleUnits?: readonly import('./partExecution').ModuleUnitExecution[];
  /**
   * Installation job: visits, field issues, punch items and client closeout (OC-070).
   */
  readonly installation?: import('./installation').InstallationJob;
  /**
   * Material planning: requirements from the released BOM, reservations and
   * the evidence-backed materials release (OC-050..OC-054).
   */
  readonly materialPlanning?: import('./materialPlanning').MaterialPlanning;
  /**
   * Quality job: issues, rework actions and per-unit QC records (OC-060..OC-062).
   */
  readonly quality?: import('./quality').QualityJob;
  /**
   * Job costing: frozen baseline, time entries and other actual costs
   * (OC-080..OC-084). Material actuals derive from stock consumption.
   */
  readonly costing?: import('./jobCosting').JobCosting;
  /**
   * Structured site survey: spaces with field measurements, openings/
   * obstacles, utilities and explicit capture/verify authorship
   * (OC-040/OC-041). Replaces the bare surveyCompletedAt stamp as the
   * release-gate truth when present.
   */
  readonly siteSurvey?: import('./siteSurvey').SiteSurvey;
}

/** Lifecycle stage for a project photo. */
export type ProjectPhotoStage = 'survey' | 'in_workshop' | 'installed' | 'delivery_receipt';

/** Photo attached to a project gallery across its lifecycle. */
export interface ProjectPhoto {
  readonly id: string;
  readonly projectId: string;
  readonly stage: ProjectPhotoStage;
  readonly url: string;
  readonly thumbnailUrl?: string;
  readonly caption?: string;
  readonly isShowcase: boolean;
  readonly createdBy?: string;
  readonly createdAt: string;
  readonly updatedAt?: string;
}

/** Technical status of a project in engineering and production. */
export type ProjectTechnicalStatus =
  | 'pending_assignment'
  | 'in_review'
  | 'changes_requested'
  | 'approved_for_production'
  | 'in_workshop'
  | 'ready_to_install'
  | 'installed'
  | 'completed';

/** Classification for internal messages and collaboration queries. */
export type ProjectInternalMessageType =
  | 'comment'
  | 'technical_query'
  | 'query_response'
  | 'design_change'
  | 'production_alert'
  | 'gate_approval';

/** Internal communication message between sales, engineering and workshop. */
export interface ProjectInternalMessage {
  readonly id: string;
  readonly projectId: string;
  readonly senderId?: string;
  readonly senderName: string;
  readonly messageType: ProjectInternalMessageType;
  readonly content: string;
  readonly isResolved: boolean;
  readonly attachments?: readonly string[];
  readonly createdAt: string;
}



/**
 * Immutable snapshot of a superseded Project version (#200).
 * Captures the full project state at a point in time so it can be restored.
 */
export interface ProjectVersion {
  readonly version: number;
  readonly name: string;
  readonly status: ProjectStatus;
  readonly items: readonly ProjectItem[];
  readonly projectLevelChoices?: OptionChoices;
  readonly measureDefaults?: {
    readonly [type in FurnitureType]?: {
      readonly depth?: number;
      readonly height?: number;
    };
  };
  readonly kitchenLayout?: ProjectKitchenLayout;
  readonly notes?: string;
  readonly priceSnapshot?: QuotePriceSnapshot;
  readonly snapshotAt: string;
  readonly label?: string;
}

/**
 * Reusable project template (#110 / H15). Slimmed Project: no customer, status,
 * priceSnapshot, owner, or runtime-only fields (nestingImport, createdBy).
 * "Crear desde plantilla" clones a new editable draft Project from one of these
 * via `createProjectFromTemplate`. Items here do NOT carry `structureRevisionPin`
 * — a fresh quote resolves against the live structure revision.
 */
export interface ProjectTemplate {
  readonly id: string;
  readonly name: string;
  /** Default currency/margin/labor applied to projects created from this template. */
  readonly currency: string;
  readonly marginFactor: number;
  readonly laborFixedCost: number;
  readonly items: readonly ProjectItem[];
  readonly projectLevelChoices?: OptionChoices;
  readonly measureDefaults?: {
    readonly [type in FurnitureType]?: {
      readonly depth?: number;
      readonly height?: number;
    };
  };
  readonly kitchenLayout?: ProjectKitchenLayout;
  readonly installationChecklist?: readonly InstallationChecklistItem[];
  readonly notes?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

// --- Workspace containers (persistable shape) ---

export interface Catalog {
  readonly materials: readonly MaterialBoard[];
  readonly edges: readonly EdgeBand[];
  readonly hardware: readonly Hardware[];
  readonly optionGroups: readonly OptionGroup[];
  readonly modules: readonly Module[];
  /**
   * Engineering bodies (F049). Omitted/undefined treated as [] for older workspaces.
   * Does not affect module resolution until modules compose structures (H07).
   */
  readonly structures?: readonly Structure[];
  /** Hierarchical module categories (MOD-09). Empty/omitted = no taxonomy. */
  readonly categories?: readonly ModuleCategory[];
  /**
   * #1078: the org factory overlay's engine shape, catalog-carried (the Go
   * catalog bakes the FULL parsed policy; TS consumes only the hinge demand
   * family). The release freeze bakes its own copy, so released snapshots
   * resolve immutably. Omitted = library ladder (DEFAULT_HINGE_DEMAND_POLICY).
   */
  readonly constructionPolicy?: {
    readonly doorHingeDemand?: HingeDemandPolicy;
    readonly componentOverrides?: Readonly<
      Record<string, { readonly hingeDemand?: HingeDemandPolicy }>
    >;
    /** #1714: factory hinge clearance (mm); absent = default 40. */
    readonly doorHingeAvoidClearanceMm?: number;
  };
  /**
   * #1130: the grip profile catalog (gola L/C, REACH…) — datasheet-backed,
   * fail-closed. Omitted/undefined for older workspaces.
   */
  readonly openingProfiles?: readonly OpeningProfile[];
  /**
   * Ambient materials catalog (presentation-only, #4148). Omitted/undefined
   * treated as [] for older workspaces. Codes are unique within this collection
   * (NOT shared namespace with `materials` board codes).
   */
  readonly ambientMaterials?: readonly AmbientMaterial[];
  /** Hierarchical ambient/finish categories (up to 3 levels). */
  readonly ambientCategories?: readonly AmbientCategory[];
  /**
   * Hierarchical board material categories (F142: subgrupos como los muebles).
   * Omitted/undefined treated as [] for older workspaces.
   */
  readonly materialCategories?: readonly MaterialCategory[];
  /**
   * Hierarchical hardware categories (#1507: subgrupos de herrajes).
   * Omitted/undefined treated as [] for older workspaces.
   */
  readonly hardwareCategories?: readonly HardwareCategoryNode[];
  readonly customers?: readonly Customer[];
  /** Reusable components catalog (F049 / H07). */
  readonly components?: readonly Component[];
  /** Reusable sub-assemblies (agregados): drawers, doors with hardware, etc. */
  readonly agregados?: readonly Agregado[];
  readonly users?: readonly User[];
}

/**
 * Global workshop defaults for new quotations (F031 / #37).
 * Does not mutate existing projects when changed.
 */
export interface WorkshopTrimMargins {
  readonly topMm: number;
  readonly bottomMm: number;
  readonly leftMm: number;
  readonly rightMm: number;
}

/**
 * Cutting strategy for the 2D optimizer (F124): guillotine saw or CNC nesting.
 * Lives here (not in optimizer/) so `WorkshopSettings.defaultCutStrategy` can
 * reference it without an import cycle; optimizer/types re-exports it.
 */
export type CutStrategy = 'saw-guillotine' | 'cnc-nesting';

export interface WorkshopSettings {
  readonly defaultMarginFactor: number;
  readonly defaultLaborFixedCost: number;
  readonly defaultCurrency: string;
  /**
   * When true, product role `vendedor` (and `user`) may see workshop costs
   * (COST-02 / F044). Default false — COST-01 parity (F039).
   */
  readonly vendedorCanViewCosts: boolean;
  /**
   * The factory gave this store its catalog without what it costs (#455): the
   * zeros of that catalog are not costs. Read only, the server decides it.
   */
  readonly catalogCostsWithheld?: boolean;
  /**
   * This store sees the furniture of its factory without the recipe (#454).
   * Read only, the server decides it.
   */
  readonly catalogRecipesWithheld?: boolean;
  /** Workshop / business name shown in PDF exports branding. */
  readonly workshopName?: string;
  /** Default saw blade kerf thickness (mm) for 2D guillotine optimization (e.g. 4.4 mm). */
  readonly defaultSawKerfMm?: number;
  /** Default perimetral trim margins (mm) around raw boards. */
  readonly defaultTrimMargins?: WorkshopTrimMargins;
  /**
   * Default edgeband deduction policy:
   * - true: deduct edgeband thickness from raw piece cut dimensions (manual edgebander).
   * - false: cut to finished dimension (edgebander with pre-milling / tupí).
   */
  readonly defaultDeductEdgeBand?: boolean;
  /**
   * Default cut strategy for projects without a generated plan yet (F133):
   * guillotine saw or CNC nesting. Per-project choice (Ingeniería →
   * Optimización, F126) always wins over this default.
   */
  readonly defaultCutStrategy?: CutStrategy;
  /**
   * Navigation surface by workshop size (OC-092, #305):
   * - 'simplified': small workshop — reduced sidebar (Inicio, Cotizaciones,
   *   Órdenes, Almacén, Instalaciones); advanced capabilities live inside
   *   the job.
   * - 'departmental': medium business — full departmental navigation
   *   (default; keeps the current surface).
   * RBAC keeps filtering on top of either mode — presentation only, never
   * duplicated domain.
   */
  readonly navMode?: 'simplified' | 'departmental';
  /**
   * #1648: default validity of a sent quote, in days (1..365, default 15).
   * Frozen into each revision's `validUntil` when it is published.
   */
  readonly quoteValidityDays?: number;
  /**
   * #1648: the factory's IANA time zone (default America/Mexico_City). Its
   * calendar day freezes and expires quote validity on the server.
   */
  readonly timeZone?: string;
}

export interface Workspace {
  readonly schemaVersion: number;
  readonly catalog: Catalog;
  readonly projects: readonly Project[];
  /**
   * Reusable project templates (#110 / H15). Optional; older workspaces omit
   * this and it's treated as []. Templates are a separate collection, NOT
   * flagged Projects, so list/dashboard/counts stay clean.
   */
  readonly projectTemplates?: readonly ProjectTemplate[];
  /** Optional; older workspaces omit this and use product defaults. */
  readonly settings?: WorkshopSettings;
}

// --- Resolution / quote DTOs (calculated shapes; no logic here) ---

export interface ResolvedBoardPart {
  readonly id: string;
  readonly code?: string;
  readonly description: string;
  readonly quantity: number;
  readonly lengthMm: number;
  readonly widthMm: number;
  /**
   * Grain (veta) inherited from the resolved material's grainDefault
   * (material.grainDefault ? 1 : 0) — materialized here for cost/export paths.
   */
  readonly grain: Grain;
  readonly edges: readonly EdgeAssignment[];
  readonly optionRole: string;
  readonly materialId: string;
  readonly edgeBandId?: string;
  readonly x?: number;
  readonly y?: number;
  readonly z?: number;
  readonly rotateX?: number;
  readonly rotateY?: number;
  readonly rotateZ?: number;
  /** Source component placement (F129) — see BoardPart.componentPlacement. */
  readonly componentPlacement?: ComponentPlacement;
  readonly thicknessMm: number;
}

export interface ResolvedHardwareLine {
  readonly id: string;
  readonly quantity: number;
  readonly descriptionOverride?: string;
  readonly optionRole: string;
  readonly hardwareId: string;
  /**
   * #1579: a visible warning the engine attaches to a derived line — today,
   * a door taller than the hinge table's last band. Never blocks and never
   * changes the quantity; surfaces render it next to the line.
   */
  readonly notice?: string;
}

export interface ResolvedBom {
  readonly boardParts: readonly ResolvedBoardPart[];
  readonly hardwareLines: readonly ResolvedHardwareLine[];
  /**
   * #1852: visible warnings of the resolve that no hardware line can carry —
   * today, a bay where no variant of the recipe fits. Absent when there are
   * none. Mirrors Go ResolvedBom.Notices.
   */
  readonly notices?: readonly string[];
}

export interface QuoteBreakdown {
  readonly materialsCost: number;
  readonly edgeTotal: number;
  readonly hardwareTotal: number;
  readonly directCost: number;
  readonly laborModular: number;
  readonly laborFixedCost: number;
  readonly marginFactor: number;
  /** Percentage discount applied by tiered pricing (0 = no discount). */
  readonly discountPercent?: number;
  /** Absolute discount amount subtracted from salePrice. */
  readonly discountAmount?: number;
  readonly salePrice: number;
}

/**
 * Frozen quote prices captured when a project is closed (quoted/accepted).
 * PRD §7.4 cost policy — closed projects ignore catalog price changes.
 */
export interface QuotePriceSnapshot {
  readonly capturedAt: string; // ISO
  readonly breakdown: QuoteBreakdown;
  /** Optional unit prices used for audit */
  readonly materialCostPerM2?: Readonly<Record<string, number>>; // materialId -> costPerM2
  readonly edgeCostPerMl?: Readonly<Record<string, number>>;
  readonly hardwareCostPerUnit?: Readonly<Record<string, number>>;
}

/** Flat cut-list row for Optimizer export (columns A–J). */
export interface ProductionCutRow {
  readonly quantity: number;
  readonly lengthMm: number;
  readonly widthMm: number;
  /**
   * Optimizer column D — includes part/module codes for workshop ID (F048).
   * Format: `{partCode} · {partName} · {moduleCode}` when codes exist.
   */
  readonly description: string;
  readonly materialName: string;
  readonly grain: Grain;
  readonly L1: 0 | 1;
  readonly L2: 0 | 1;
  readonly W1: 0 | 1;
  readonly W2: 0 | 1;
  /** Original part name without codes (F048). */
  readonly partName?: string;
  readonly partCode?: string;
  readonly moduleCode?: string;
  /** Stable label key for matching piece labels (F046/F048). */
  readonly labelRef?: string;
  /** Material identity for workshop lists (cut row stays name-compatible). */
  readonly materialCode?: string;
  /** Frozen release provenance; absent on ordinary live cut rows. */
  readonly releaseMaterialIdentity?: {
    readonly materialId: string;
    /** Only a code present in the release, never a current-catalog fallback. */
    readonly frozenCode?: string;
  };
  /** Board thickness in mm from the resolved part. */
  readonly thicknessMm?: number;
  /**
   * #1061 — release-unique workshop ID (`${unitOrdinal}-P${seq}`, ≤10
   * chars): the despiece authority behind machine filenames and the label
   * barcode. Set by the frozen-release flows; absent on legacy live rows.
   */
  readonly workshopId?: string;
  /**
   * Assigned edge band for this row's banded sides — what to load in the
   * edge bander. Undefined when no single band applies / part has none.
   */
  readonly edgeBandCode?: string;
  readonly edgeBandName?: string;
  readonly edgeBandThicknessMm?: number;
}

/** Aggregated hardware line for purchase-list export (EXP-08). */
export interface HardwarePurchaseRow {
  readonly hardwareId: string;
  readonly code: string;
  readonly description: string;
  readonly unit: HardwareUnit;
  /** Net consumption in catalog unit (e.g. meters from BOM). */
  readonly quantity: number;
  /**
   * Quantity to buy in catalog unit after package rounding.
   * Equals `quantity` when the hardware has no packageSize.
   */
  readonly purchaseQuantity: number;
  /** Packages to buy (ceil); only set when packageSize is defined. */
  readonly purchasePackages?: number;
  /** Echo of Hardware.packageSize when applied. */
  readonly packageSize?: number;
  readonly costPerUnit: number;
  /** Cost of purchaseQuantity (not raw quantity). */
  readonly lineCost: number;
}

/**
 * Piece label for workshop print/export (F046 / #96).
 * Board parts only — never hardware.
 */
export interface PieceLabel {
  readonly moduleCode: string;
  readonly moduleName: string;
  readonly partCode?: string;
  readonly description: string;
  /** part.quantity × project item quantity */
  readonly quantity: number;
  readonly lengthMm: number;
  readonly widthMm: number;
  readonly thicknessMm?: number;
  readonly grain?: 0 | 1;
  readonly materialCode: string;
  readonly materialName: string;
  readonly edgeBandCode?: string;
  readonly edgeBandName?: string;
  readonly edgeBandThicknessMm?: number;
  readonly L1: boolean;
  readonly L2: boolean;
  readonly W1: boolean;
  readonly W2: boolean;
  /** Spanish workshop instruction (sides + edge band when known). */
  readonly edgeBandingInstruction: string;
  /**
   * #1061 — release-unique workshop ID (`${unitOrdinal}-P${seq}`, ≤10
   * chars): the despiece authority behind the label barcode — the SAME id
   * the CNC filenames carry, so the scanned barcode resolves to the piece
   * and its machine files.
   */
  readonly workshopId?: string;
  /** #682 — physical identity of this exact piece; only on release labels. */
  readonly partInstanceId?: string;
  /** #682 — quote line of the piece's unit; only on release labels. */
  readonly itemId?: string;
  /** #682 — the piece goes through the machining center (frozen routing). */
  readonly cncRequired?: boolean;
  /** #682 — exact release the label belongs to; absent on older flows. */
  readonly release?: LabelReleaseRef;
}

/** #682 — the exact release printed on a label. */
export interface LabelReleaseRef {
  readonly releaseNumber: number;
  readonly designRevisionNumber: number;
}

/**
 * Module / furniture / package label for workshop print, assembly, and dispatch tracking.
 */
export interface ModuleLabel {
  readonly itemId: string;
  /** #682 — physical identity of this exact unit; only on release labels. */
  readonly moduleUnitId?: string;
  /** Unique factory code within the project, e.g. "GAB-01" or "GAB-01-L2" */
  readonly factoryCode: string;
  readonly moduleCode: string;
  readonly moduleName: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly customerName?: string;
  /** Index of this unit among all physical module packages in the project (1-based) */
  readonly packageIndex: number;
  /** Total number of module packages in the project scope */
  readonly totalPackages: number;
  /** Physical unit copy number for this item line (1..item.quantity) */
  readonly unitIndex: number;
  /** Total quantity of this item line */
  readonly unitQuantity: number;
  readonly widthMm: number | null;
  readonly heightMm: number | null;
  readonly depthMm: number | null;
  readonly measuresLabel: string;
  /** Associated space / room / wall if placed in layout */
  readonly spaceName?: string;
  readonly wallName?: string;
  /** Floor status at the time of resolution; a release label does not carry it. */
  readonly floorStatus?: string;
  /** Count of board parts and hardware items inside this module */
  readonly boardPartCount: number;
  readonly hardwareCount: number;
  /** Order revision when generated */
  readonly revision?: string;
  /** #682 — exact release the label belongs to; absent on older flows. */
  readonly release?: LabelReleaseRef;
}

/** Aggregated board material usage for a project (F047 / #97). */
export interface MaterialUsageRow {
  readonly materialId: string;
  readonly code: string;
  readonly name: string;
  readonly areaM2: number;
  readonly edgeMl: number;
  readonly boardCost: number;
}

/** Aggregated edge-band ML for a project (F047 / #97). */
export interface EdgeUsageRow {
  readonly edgeBandId: string;
  readonly code: string;
  readonly name: string;
  readonly edgeMl: number;
  readonly edgeCost: number;
}

/**
 * Consolidated purchase/planning summary for a project (F047 / #97).
 * Costs are included for roles that may view them; UI redacts when needed.
 */
export interface ProjectMaterialSummary {
  readonly materials: readonly MaterialUsageRow[];
  readonly edges: readonly EdgeUsageRow[];
  readonly hardware: readonly HardwarePurchaseRow[];
  readonly totalAreaM2: number;
  readonly totalEdgeMl: number;
  readonly totalBoardCost: number;
  readonly totalEdgeCost: number;
  readonly totalHardwareCost: number;
}

// ---------------------------------------------------------------------------
// Warranty Desk & Post-Sale Tickets (CRM Phase 3)
// ---------------------------------------------------------------------------

export type WarrantyTicketCategory =
  | 'hardware_adjustment'
  | 'damaged_part'
  | 'finishing_defect'
  | 'installation_issue'
  | 'other';

export type WarrantyTicketPriority = 'low' | 'normal' | 'urgent';

export type WarrantyTicketStatus =
  | 'open'
  | 'visit_scheduled'
  | 'in_progress'
  | 'resolved'
  | 'cancelled';

export type WarrantyPhotoKind = 'issue_report' | 'resolution_proof';

export interface WarrantyRefabricationPiece {
  readonly pieceDescription: string;
  readonly materialName: string;
  readonly lengthMm: number;
  readonly widthMm: number;
  readonly quantity: number;
  readonly grain: Grain;
  readonly L1: 0 | 1;
  readonly L2: 0 | 1;
  readonly W1: 0 | 1;
  readonly W2: 0 | 1;
  readonly partName?: string;
  readonly partCode?: string;
  readonly moduleCode?: string;
  readonly notes?: string;
}

export interface WarrantyTicketPhoto {
  readonly id: string;
  readonly ticketId: string;
  readonly kind: WarrantyPhotoKind;
  readonly url: string;
  readonly thumbnailUrl: string;
  readonly caption?: string;
  readonly createdAt: string;
}

export interface WarrantyTicket {
  readonly id: string;
  readonly ticketNumber: string;
  readonly projectId: string;
  readonly customerId?: string;
  readonly title: string;
  readonly description: string;
  readonly category: WarrantyTicketCategory;
  readonly priority: WarrantyTicketPriority;
  readonly status: WarrantyTicketStatus;
  readonly assignedTechnicianId?: string;
  readonly scheduledDate?: string;
  readonly resolvedAt?: string;
  readonly resolutionNotes?: string;
  readonly refabricationPieces: readonly WarrantyRefabricationPiece[];
  readonly photos: readonly WarrantyTicketPhoto[];
  readonly createdAt: string;
  readonly updatedAt: string;
}
