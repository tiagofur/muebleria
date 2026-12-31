package engine

import (
	"errors"
	"fmt"
	"math"
	"slices"
	"sort"
	"strconv"
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Resolved visual furniture layout for external authoring clients (today: the
// SketchUp extension). This is the server-side mirror of the canonical TS
// resolution semantics:
//
//   - packages/domain/src/engine/bom.ts        (spatial formula expansion)
//   - packages/domain/src/spatialPlacement.ts  (default pose per placement)
//   - packages/domain/src/spatialAnchor.ts     (min-corner AABB convention)
//   - packages/domain/src/agregados.ts         (subspace unit layout)
//   - packages/domain/src/hardwarePlacement.ts (board-local face anchors)
//
// All geometry math happens here, server-side: the SketchUp adapter only
// transforms pre-baked boxes (SketchUp owns authoring/interaction; Granete
// owns resolution truth).
//
// Frame convention (workshop == SketchUp): X = width (PW), Y = depth (PD),
// Z = height (PH). Board-local box is [width, thickness, length] on local
// X/Y/Z. (x,y,z) on a resolved board is the workshop MIN corner of the part
// AABB after rotation; rotations are Euler XYZ in the render frame (Three
// Y-up: render X = workshop X, render Y = workshop Z, render Z = workshop Y),
// exactly like the web 3D preview.
//
// #414 additionally publishes the authoritative local→furniture transform
// per board (localTransform: orthonormal right-handed basis + translation in
// the furniture frame). The legacy AABB (transform/dimensionsMm) is DERIVED
// from it. See boardLocalPose for the frame/handedness decision.

// LayoutDims is the W/H/D override for a layout resolution (mm).
type LayoutDims struct {
	WidthMm  int
	HeightMm int
	DepthMm  int
}

// LayoutTransform positions a layout element in workshop millimeters.
// This is the legacy AABB shape: TranslationMm is the AABB min corner. It
// stays for old plugin versions / previews; boards additionally carry the
// authoritative LocalTransform below (#414).
type LayoutTransform struct {
	TranslationMm [3]float64 `json:"translationMm"`
}

// LayoutTransformContractV1 is the capability marker published on every
// resolved layout (#414 / ADR-0004 §9). Clients that need authoritative
// local part transforms MUST match this exact value and fail safely on
// anything else — an unknown contract is never reinterpreted from
// AABB/slot/role data.
const LayoutTransformContractV1 = "granete.local-basis.v1"

// LayoutBasis is the orientation half of the authoritative local→furniture
// transform: an orthonormal, right-handed basis whose vectors are the
// furniture-frame directions of the board's local +X/+Y/+Z axes.
type LayoutBasis struct {
	X [3]float64 `json:"x"`
	Y [3]float64 `json:"y"`
	Z [3]float64 `json:"z"`
}

// LayoutLocalTransform is the authoritative local→furniture transform of a
// resolved board (#414):
//
//	furniture_point = translationMm + basis · local_point
//
// with the local box spanning [0,widthMm]×[0,thicknessMm]×[0,lengthMm] on
// local X/Y/Z. It is rigid (det=+1): Ruby applies it generically — never
// role/slot/AABB orientation inference. Since #1575 the SketchUp host
// instantiates this placement REFLECTED across the furniture's mid-width
// plane (web-parity view; the reflection folds into a proper basis on the
// host side — this wire contract stays rigid det=+1). Local axes follow the
// engine convention (X=width, Y=thickness, Z=length); the frame decision
// behind the basis is documented on boardLocalPose.
type LayoutLocalTransform struct {
	TranslationMm [3]float64  `json:"translationMm"`
	Basis         LayoutBasis `json:"basis"`
}

// LayoutAuthoringAxisZ is the vertical assembly axis: the axis a movable
// internal may be authored along (#467 first authoring slice — shelves).
const LayoutAuthoringAxisZ = "z"

// LayoutAuthoringCapability publishes the direct-authoring capability of a
// resolved component (#467). Only the engine decides it (same movable-internal
// rule the occurrence plan enforces); clients must consume this explicit
// capability and fail closed when it is absent — never infer authoring rights
// from slot, role or names.
type LayoutAuthoringCapability struct {
	// Movable marks a movable internal occurrence the client may move.
	Movable bool `json:"movable"`
	// Axis is the assembly axis the client may author along (x|y|z).
	Axis string `json:"axis"`
}

// LayoutComponent is one resolved board. The contract separates three
// concerns (#414):
//
//   - local part dimensions: LengthMm/WidthMm/ThicknessMm (local box extents
//     on Z/X/Y respectively — the same values the local frame uses);
//   - local→furniture placement: LocalTransform (authoritative);
//   - AABB convenience/compat: Transform (min corner) + DimensionsMm (size),
//     derived from the local geometry + transform, kept for old plugin
//     versions and previews.
//
// Material fields carry the workshop's chosen board when an option choice
// resolved it; otherwise the role-palette fallback color is used.
type LayoutComponent struct {
	ComponentInstanceID string `json:"componentInstanceId"`
	// ComponentDefinitionID is the stable reusable authoring-definition ID of
	// the #346 contract (#415): every copy of one component shares it while
	// keeping its own ComponentInstanceID. It is Granete-owned identity —
	// never the host-generated SketchUp definition GUID and never implicitly
	// the catalog component ID (catalogComponentId, when a schema publishes
	// it, stays a separate field).
	ComponentDefinitionID string               `json:"componentDefinitionId"`
	SlotID                string               `json:"slotId"`
	Role                  string               `json:"role,omitempty"`
	Name                  string               `json:"name"`
	Kind                  string               `json:"kind"`
	Transform             LayoutTransform      `json:"transform"`
	DimensionsMm          [3]float64           `json:"dimensionsMm"`
	LocalTransform        LayoutLocalTransform `json:"localTransform"`
	// LengthMm is decimal since #1529: an A3 front measures half millimetres
	// (202.5) and the host box must equal the cut list exactly.
	LengthMm    float64 `json:"lengthMm"`
	WidthMm     int     `json:"widthMm"`
	ThicknessMm int     `json:"thicknessMm"`
	// #1464: assemblyInstanceId del ensamble dueño de esta pieza cuando el
	// board nace de un agregado — el mismo id que `assemblies[]`. Sin él el
	// host no puede agrupar la caja del cajón con su frente y sus rieles
	// (DoorActors) y la apertura del cajón queda partida.
	AssemblyInstanceID          string                     `json:"assemblyInstanceId,omitempty"`
	AuthoringCapability         *LayoutAuthoringCapability `json:"authoringCapability,omitempty"`
	OptionRole                  string                     `json:"optionRole,omitempty"`
	MaterialID                  string                     `json:"materialId,omitempty"`
	MaterialCode                string                     `json:"materialCode,omitempty"`
	MaterialName                string                     `json:"materialName,omitempty"`
	MaterialColorHex            string                     `json:"materialColorHex,omitempty"`
	MaterialImageURL            string                     `json:"materialImageUrl,omitempty"`
	MaterialTextureURL          string                     `json:"materialTextureUrl,omitempty"`
	MaterialTextureTileWidthMm  float64                    `json:"materialTextureTileWidthMm,omitempty"`
	MaterialTextureTileLengthMm float64                    `json:"materialTextureTileLengthMm,omitempty"`
	MaterialRoughness           *float64                   `json:"materialRoughness,omitempty"`
	MaterialMetalness           *float64                   `json:"materialMetalness,omitempty"`
	MaterialClearcoat           *float64                   `json:"materialClearcoat,omitempty"`
	MaterialGrain               bool                       `json:"materialGrain,omitempty"`
	// Notches (#1287 / §13.3): the opening's declared side-notch subtraction
	// boxes in this component's LOCAL frame — the exact boxes the host
	// geometry, the machining slice and any renderer consume from ONE
	// resolved definition. Empty = the board carries no notch.
	Notches []LayoutNotch `json:"notches,omitempty"`
	// Bevels (#1327 slice 3): the opening's declared door-bevel wedges in
	// this component's LOCAL frame — the same ONE-definition channel as the
	// notches: host geometry, machining derivation and renderers consume the
	// resolved prism, never a second derivation. Empty = no bevel.
	Bevels []LayoutBevel `json:"bevels,omitempty"`
}

// LayoutNotch is one exact local subtraction box: StartMm is the local min
// corner, SizeMm the extents; the box removes material through the board's
// full thickness at its furniture-top (or bottom) front corner. Provenance
// names the profile and boundary the notch derives from.
type LayoutNotch struct {
	StartMm   [3]float64 `json:"startMm"`
	SizeMm    [3]float64 `json:"sizeMm"`
	ProfileID string     `json:"profileId"`
	Boundary  string     `json:"boundary"`
}

// LayoutBevel is one exact local bevel wedge (#1327 slice 3): StartMm is the
// local min corner of the wedge's BOUNDING prism, SizeMm its extents — the
// removed material is the triangle prism between the AngleDeg hypotenuse and
// the named Edge corner (top_front | bottom_front), never the full box.
// Provenance names the profile and boundary the bevel derives from.
type LayoutBevel struct {
	StartMm   [3]float64 `json:"startMm"`
	SizeMm    [3]float64 `json:"sizeMm"`
	AngleDeg  float64    `json:"angleDeg"`
	Edge      string     `json:"edge"`
	ProfileID string     `json:"profileId"`
	Boundary  string     `json:"boundary"`
}

// LayoutHardware is one visible hardware placement (handle, hinge, …) resolved
// to a world-space box anchored on its host board face.
//
// PlacementKind is the #350 provenance discriminator, never a guess:
// "manual" for placements authored on component-instance overrides (the only
// source today) and "derived" for placements generated by relationships/
// joints once that machinery is projected into layouts. Clients must fail
// closed on unknown values instead of treating them as derived.
type LayoutHardware struct {
	PlacementID             string  `json:"placementId"`
	HardwareID              string  `json:"hardwareId"`
	Name                    string  `json:"name"`
	Shape                   string  `json:"shape"`
	SizeMm                  float64 `json:"sizeMm,omitempty"`
	DiameterMm              float64 `json:"diameterMm,omitempty"`
	ProjectionMm            float64 `json:"projectionMm"`
	ColorHex                string  `json:"colorHex,omitempty"`
	HostComponentInstanceID string  `json:"hostComponentInstanceId,omitempty"`
	AnchorFace              string  `json:"anchorFace,omitempty"`
	PlacementKind           string  `json:"placementKind"`
	// OptionRole echoes the #1046 group code when this placement was authored
	// by option group (resolved to the chosen concrete HardwareID from the
	// effective option choices). Empty = concrete placement. Clients use it to
	// offer group-level model changes instead of pinning one occurrence.
	OptionRole string `json:"optionRole,omitempty"`
	// ActorMembership (#1376 / #1435) specifies whether this hardware moves
	// with a door/drawer actor ("actor:door", "actor:drawer") or remains fixed
	// to the cabinet carcass ("body").
	ActorMembership string `json:"actorMembership,omitempty"`
	// OffsetMm is the placement's face-plane offset [xMm, yMm] on the host
	// board — the SAME numbers the authoring resolve consumes as the manual
	// placement's drilling origin (#1322). Absent in rows authored before
	// the field existed; hosts must not echo fabricated [0,0] offsets.
	OffsetMm         []float64                  `json:"offsetMm,omitempty"`
	Transform        LayoutTransform            `json:"transform"`
	DimensionsMm     [3]float64                 `json:"dimensionsMm"`
	LocalTransform   LayoutLocalTransform       `json:"localTransform"`
	AssetID          string                     `json:"assetId,omitempty"`
	AssetRevisionID  string                     `json:"assetRevisionId,omitempty"`
	SHA256           string                     `json:"sha256,omitempty"`
	ExpectedBytes    int64                      `json:"expectedBytes,omitempty"`
	Representation   string                     `json:"representation,omitempty"`
	ValidationState  string                     `json:"validationState,omitempty"`
	PreparationState string                     `json:"preparationState,omitempty"`
	MountFrame       *domain.HardwareMountFrame `json:"mountFrame,omitempty"`
	// boardMount (#454) is the same mount in the host board's local frame —
	// what the web 3D view draws. Never on this wire: see FurniturePreview.
	boardMount hardwareBoardMount
}

// hardwareBoardMount is one placed hardware in its host board's local frame,
// exactly the shape TS resolveHardwarePlacement returns.
type hardwareBoardMount struct {
	// hardwareID is the row actually drawn: the piece of a kit, not the kit.
	hardwareID  string
	drawable    bool // false = no preview shape: cost-only for the web
	positionMm  [3]float64
	normal      [3]float64
	rotationDeg [3]float64
	scale       float64
}

const (
	// HardwarePlacementKindManual: placement authored on a component-instance
	// override (domain HardwarePlacement, #350 "manualHardwarePlacement").
	HardwarePlacementKindManual = "manual"
	// HardwarePlacementKindDerived: placement generated by a relationship/
	// joint rule (#356) — reserved for the rich authoring resolve (#467/#468).
	HardwarePlacementKindDerived = "derived"
)

// FurnitureLayout is the full resolved layout of one furniture definition at
// concrete dimensions. TransformContract pins the local part transform
// representation (#414); clients must verify it before consuming
// components[].localTransform and fail safely on unknown values.
type FurnitureLayout struct {
	FurnitureDefinitionID string            `json:"furnitureDefinitionId"`
	DefinitionName        string            `json:"definitionName"`
	TransformContract     string            `json:"transformContract"`
	DimensionsMm          [3]int            `json:"dimensionsMm"`
	Components            []LayoutComponent `json:"components"`
	Hardware              []LayoutHardware  `json:"hardware"`
	Assemblies            []LayoutAssembly  `json:"assemblies,omitempty"`
	// #1493 slice 2: bahías/instancias que NO emitieron ensamble con la razón
	// exacta — el layout nunca vuelve a omitir un cajón en silencio. Consumidores
	// nuevos (web) muestran el aviso; el plugin ignora campos desconocidos.
	AssemblyRejections []LayoutAssemblyRejection `json:"assemblyRejections,omitempty"`
	// #1714: hinges of a count-rule pattern that still sit on a shelf or an
	// interior drawer (end offsets always win; an intermediate with no free
	// gap keeps its nominal position). Clients must surface them.
	HingeNotices []LayoutHingeNotice `json:"hingeNotices,omitempty"`
}

// LayoutAssembly describes a resolved Agregado sub-assembly in furniture space (#670 / #1435).
type LayoutAssembly struct {
	AssemblyInstanceID   string                               `json:"assemblyInstanceId"`
	AgregadoID           string                               `json:"agregadoId"`
	Placement            map[string]any                       `json:"placement"`
	DimensionsMm         [3]float64                           `json:"dimensionsMm,omitempty"`
	RigidMembers         []domain.ResolvedRigidMember         `json:"rigidMembers,omitempty"`
	FabricatedComponents []domain.ResolvedFabricatedComponent `json:"fabricatedComponents,omitempty"`
	// #1493 slice 2: la variante comercial elegida en ESTA bahía (p. ej. la
	// altura Blum MERIVOBOX N/M/K/E) — la web la nombra («Cajón E cacerolero»)
	// en lugar de inferirla de los assets.
	SelectedVariants []domain.SelectedAssemblyVariant `json:"selectedVariants,omitempty"`
	// #1633: etiqueta de la altura elegida en esta bahía («M», «Alta 186»;
	// la letra Blum deducida en variantes previas sin etiqueta). Sólo en la
	// respuesta del layout — nunca entra a snapshots ni hashes publicados.
	HeightLabel string `json:"heightLabel,omitempty"`
	// AccessoryGroupCodes (#1583): the kit-linked insert groups the kit this
	// bay mounts offers — the groups a per-bay insert exception
	// (AccessoryBayChoiceKey) can name for THIS bay. Server authority: the
	// host offers exactly these, never a group of another height. Layout
	// response only, like HeightLabel.
	AccessoryGroupCodes []string `json:"accessoryGroupCodes,omitempty"`
}

// selectedHeightLabel resolves the effective label of the height variant the
// bay selected (#1633), or "" when the agregado has no height set.
func selectedHeightLabel(agr domain.Agregado, selected []domain.SelectedAssemblyVariant) string {
	for _, vs := range agr.VariantSets {
		if vs.Dimension != "height" {
			continue
		}
		for _, sel := range selected {
			if sel.VariantSetID != vs.ID {
				continue
			}
			for _, v := range vs.Variants {
				if v.HardwareID == sel.HardwareID && v.NominalDimensionMm == sel.NominalDimensionMm {
					return domain.EffectiveVariantLabel(v)
				}
			}
		}
	}
	return ""
}

// LayoutAssemblyRejection reports an agregado bay or instance that did NOT
// emit an assembly, with the exact reason (#1493 slice 2). Machine reasons,
// UI maps them to Spanish copy: "definition_invalid" (receta inválida),
// "variant_not_found" (ninguna altura/variante cabe en la bahía),
// "ambiguous_kit" (dos kits declarados entre las seleccionadas),
// "resolve_failed" (cualquier otro error del resolve),
// "agregado_not_found" (#1564: la elección apunta a un agregado inexistente).
type LayoutAssemblyRejection struct {
	AssemblyInstanceID string    `json:"assemblyInstanceId"`
	AgregadoID         string    `json:"agregadoId"`
	AgregadoCode       string    `json:"agregadoCode,omitempty"`
	Reason             string    `json:"reason"`
	VariantSetID       string    `json:"variantSetId,omitempty"`
	BayHeightMm        float64   `json:"bayHeightMm,omitempty"`
	FittingNominals    []float64 `json:"fittingNominals,omitempty"`
	Detail             string    `json:"detail,omitempty"`
}

// layoutBoard is the intermediate resolved board before AABB projection.
type layoutBoard struct {
	id         string
	defID      string // stable authoring-definition ID (#346/#415), shared by all copies of one component
	name       string
	placement  string
	optionRole string
	// openingStrip (#1536): the board is an opening STRIP (the italian gola
	// band at the top or between fronts) — a real cut-list board that is
	// NEVER a front of the A3 stack, however its material role reads.
	// Server-declared at emission; the front vocabulary excludes it.
	openingStrip bool
	// flatPart (#1983): the board is an old flat template part, which declares
	// no placement — "custom" here is only its pose.
	flatPart bool
	// constructiveRole (#1052 vocabulary, #1317): the DECLARED constructive
	// role the opening body modifiers address — the depth-reduction pass
	// selects its boards by it, never by name. Empty on legacy flat parts.
	constructiveRole string
	// assemblyInstanceID (#1464): the owning agregado assembly instance id —
	// the SAME id the assemblies[] path derives (shared helper), so the host
	// groups caja + frente + rieles of one drawer together.
	assemblyInstanceID string
	x, y, z            float64 // workshop min corner of the AABB
	rotX, rotY         float64
	rotZ               float64
	widthMm            float64 // local X
	thicknessMm        float64 // local Y
	lengthMm           float64 // local Z
	hardware           []domain.HardwarePlacement
	// notches carries the opening's DECLARED side notch subtraction boxes in
	// the board's local frame (#1287 / §13.3) — structured data on a valid
	// AABB, never a shrunk surrogate board.
	notches []LayoutNotch
	// bevels carries the opening's DECLARED door-bevel wedges in the board's
	// local frame (#1327 slice 3) — the same structured-subtraction channel.
	bevels []LayoutBevel
	// hingePattern (#1721): the board's hinges come from an expanded count
	// pattern. The opening front pass (A3) shortens front boards AFTER the
	// positions were frozen in mm and re-distributes them.
	hingePattern bool
	// drawerSystemMember (#1714): the board belongs to a drawer-family
	// agregado (DrawerSystem marker, #1633) — an obstacle a door's hinges
	// avoid when it sits behind that door.
	drawerSystemMember bool
	// hingeNotices (#1714): hinges of this door's pattern that still sit on
	// an obstacle after the avoidance pass (kept at their position).
	hingeNotices []LayoutHingeNotice
	// catalogComponentID is the catalog Component.ID behind the template
	// (#477: occurrence↔template mapping and the normalized snapshot echo).
	catalogComponentID string
	// authoredTranslation overrides the resolved pose with authoring intent
	// (#477); applied in furniture coordinates as the final expansion pass so
	// agregado unit offsets cannot double-apply.
	authoredTranslation *[3]float64
}

// resolveOptions carries the authoring resolve expansions (#477). The zero
// value keeps the historical GET layout semantics byte-for-byte.
type resolveOptions struct {
	// plan replaces per-template copy counts/ids/poses with the validated
	// authoring occurrence snapshot; nil = default definition expansion.
	plan *authoringPlan
	// manualPlacements replaces the definition's manual hardware placements
	// with the authored complete set; nil = definition defaults.
	manualPlacements *[]AuthoringManualPlacement
	// templateCollector records the default expansion's template shape
	// (dry-run support for snapshot validation).
	templateCollector *authoringTemplateIndex
	// fronts (#1264): the server-resolved opening front region constrains
	// the door/drawer-front boards after expansion. nil = no opening (the
	// historical semantics stay byte-identical).
	fronts []OpeningResolvedFront
	// openingMembers (#1274): the selection's pinned member set materialized
	// as derived hardware placements on the constrained furniture. nil = no
	// members (handle baseline, pre-pin rows).
	openingMembers *OpeningMembers
	// openingBodyModifiers (#1287 / §13.3): the resolved declared effects the
	// notch pass materializes on the side boards. nil = nothing declared.
	openingBodyModifiers []ResolvedOpeningBodyModifier
	// baseClearanceMm (#454) is the plinth height the quote line resolved
	// from its plan; nil = the module's own (the historical layout).
	baseClearanceMm *int
}

// clearanceFor is the base height B every pass of one resolve shares.
func (o resolveOptions) clearanceFor(module domain.Module, baseMode string) int {
	if o.baseClearanceMm != nil {
		return maxInt(0, *o.baseClearanceMm)
	}
	return baseClearanceForLayout(module, baseMode)
}

// ResolveFurnitureLayout resolves a module's full visual composition — every
// board component of its structure, module-level instances and agregados, plus
// visible hardware placements — at the given dimensions. dimsOverride wins
// over the module's own external dimensions (the SketchUp dialog edits
// widthMm/heightMm/depthMm freely). optionChoices carries generic catalog
// choices by option group code, the same shape React stores on project items.
// This layout uses board-role choices to resolve material metadata per board;
// hardware and edge choices remain in the author's normalized intent for BOM
// consumers. Invalid board choices fail; unchosen roles retain palette color.
func ResolveFurnitureLayout(module domain.Module, catalog domain.Catalog, dimsOverride *LayoutDims, optionChoices map[string]string) (FurnitureLayout, error) {
	layout, _, err := resolveFurnitureLayoutOpts(module, catalog, dimsOverride, optionChoices, resolveOptions{})
	return layout, err
}

// resolveFurnitureLayoutOpts is the shared resolution core: the historical
// GET layout path (zero options) and the #477 authoring resolve (occurrence
// plan + manual placement set). It also returns the resolved boards so the
// authoring resolve can derive machining over server-authoritative geometry.
func resolveFurnitureLayoutOpts(module domain.Module, catalog domain.Catalog, dimsOverride *LayoutDims, optionChoices map[string]string, opts resolveOptions) (FurnitureLayout, []layoutBoard, error) {
	if err := ValidateModule(module); err != nil {
		return FurnitureLayout{}, nil, err
	}

	// The template index feeds the #467 authoring-capability publication on
	// every path (GET layout included): the engine — never the client —
	// decides which occurrences are directly authorable.
	if opts.templateCollector == nil {
		opts.templateCollector = &authoringTemplateIndex{}
	}

	dims := LayoutDims{WidthMm: module.WidthMm, HeightMm: module.HeightMm, DepthMm: module.DepthMm}
	if dimsOverride != nil {
		dims = *dimsOverride
	}
	if dims.WidthMm <= 0 || dims.HeightMm <= 0 || dims.DepthMm <= 0 {
		return FurnitureLayout{}, nil, fmt.Errorf(
			"el mueble %q (%s) no tiene medidas válidas para resolver el layout",
			module.Name, module.Code,
		)
	}

	layout := FurnitureLayout{
		FurnitureDefinitionID: module.ID,
		DefinitionName:        module.Name,
		TransformContract:     LayoutTransformContractV1,
		DimensionsMm:          [3]int{dims.WidthMm, dims.HeightMm, dims.DepthMm},
		Components:            []LayoutComponent{},
		Hardware:              []LayoutHardware{},
	}

	boards, err := resolveLayoutBoards(module, catalog, dims, optionChoices, opts)
	if err != nil {
		return FurnitureLayout{}, nil, err
	}

	// #1327: opening component members (panels — the italian gola strip)
	// materialize as REAL boards in the gola band: full furniture width at
	// the top front, declared depth (furniture Y) and height (vertical), the
	// door's material role (FRENTE → color de puerta). A declared component
	// missing or inactive in the catalog fails closed — never a silently
	// absent board.
	if opts.openingMembers != nil {
		// #1706: the top strip exists only when the stack's distribution
		// mounts the top profile. The boards are post-A3 here, so the rows
		// (and the placement) are the resolved ones.
		frontRows, rowErr := openingFrontRows(boards)
		if rowErr != nil {
			return FurnitureLayout{}, nil, rowErr
		}
		if len(frontRows) == 0 || OpeningGripPlacementFor(len(frontRows)).TopGrip {
			for _, strip := range opts.openingMembers.ComponentMembers {
				comp, found := findComponent(catalog, strip.ComponentID)
				if !found || !comp.Active {
					return FurnitureLayout{}, nil, fmt.Errorf(
						"el componente %s del elemento %q de la apertura no existe o está inactivo",
						strip.ComponentID, strip.Key)
				}
				boards = append(boards, layoutBoard{
					id:                 "opening-strip-" + strip.Key,
					defID:              "opening-strip-" + strip.Key,
					name:               strip.Key,
					placement:          string(domain.PlacementSuperior),
					optionRole:         "FRENTE",
					openingStrip:       true,
					x:                  0,
					y:                  float64(dims.DepthMm) - strip.DepthMm,
					z:                  float64(dims.HeightMm) - strip.HeightMm,
					rotY:               90,
					widthMm:            strip.DepthMm,
					thicknessMm:        strip.HeightMm,
					lengthMm:           float64(dims.WidthMm),
					catalogComponentID: strip.ComponentID,
				})
			}
		}
	}

	sideThicknessMm := 0.0
	for i := range boards {
		if boardIsOpeningSide(&boards[i]) {
			sideThicknessMm = boards[i].thicknessMm
			break
		}
	}

	for i := range boards {
		board := &boards[i]
		// #414: the authoritative local→furniture transform is computed from
		// the SAME effective-thickness-driven board the AABB always used
		// (#402 resolves T before pose/geometry), and the published AABB is
		// derived from it — local geometry + transform is the single source.
		local, min, size, err := boardLocalPose(board)
		if err != nil {
			return FurnitureLayout{}, nil, err
		}

		component := LayoutComponent{
			ComponentInstanceID:   board.id,
			ComponentDefinitionID: board.defID,
			SlotID:                board.placement,
			Role:                  board.optionRole,
			Name:                  board.name,
			Kind:                  "board",
			Transform:             LayoutTransform{TranslationMm: min},
			DimensionsMm:          size,
			LocalTransform:        local,
			LengthMm:              roundLayoutLengthMm(board.lengthMm),
			WidthMm:               int(math.Round(board.widthMm)),
			ThicknessMm:           int(math.Round(board.thicknessMm)),
			OptionRole:            board.optionRole,
			AssemblyInstanceID:    board.assemblyInstanceID,
			MaterialColorHex:      colorForOptionRole(board.optionRole),
			Notches:               board.notches,
			Bevels:                board.bevels,
		}
		// #467: publish the direct-authoring capability the engine itself
		// derives from the template shape; every other occurrence stays
		// without one (clients fail closed on absence).
		if template := opts.templateCollector.entries[board.defID]; template.movableInternal() {
			component.AuthoringCapability = &LayoutAuthoringCapability{
				Movable: true,
				Axis:    LayoutAuthoringAxisZ,
			}
		}
		if material, err := resolveSelectedBoard(board.optionRole, optionChoices, catalog.Materials); err != nil {
			return FurnitureLayout{}, nil, err
		} else if material != nil {
			component.MaterialID = material.ID
			component.MaterialCode = material.Code
			component.MaterialName = material.Name
			component.MaterialImageURL = material.ImageURL
			component.MaterialTextureURL = material.PreviewTextureURL
			component.MaterialTextureTileWidthMm = material.PreviewTextureTileWidthMm
			component.MaterialTextureTileLengthMm = material.PreviewTextureTileLengthMm
			component.MaterialRoughness = material.PreviewRoughness
			component.MaterialMetalness = material.PreviewMetalness
			component.MaterialClearcoat = material.PreviewClearcoat
			component.MaterialGrain = material.GrainDefault
			if color := normalizeHexColor(material.PreviewColor); color != "" {
				component.MaterialColorHex = color
			}
		}
		layout.Components = append(layout.Components, component)

		// #477: an authored manual placement set replaces the definition's
		// placements; the default path keeps the historical emission.
		if opts.manualPlacements != nil {
			continue
		}
		for hi, hp := range board.hardware {
			resolvedList := resolveHardwareOrKitToWorld(board, hp, catalog, sideThicknessMm, float64(dims.WidthMm), fmt.Sprintf("%s-hw-%d", board.id, hi))
			layout.Hardware = append(layout.Hardware, resolvedList...)
		}
	}

	// #1274 / #1276: opening hardware members placed in furniture space:
	// profile across full cabinet width [0, dims.WidthMm], supports at sides with right inverted.
	if len(opts.fronts) > 0 && opts.openingMembers != nil {
		// #1300: the opening members mount on the CARCASS — the profile run,
		// supports and caps stay fixed to the cabinet while the door swings.
		// The host binding drives the presentation adapter's rigid grouping,
		// so hosting them on the door made the whole grip swing with it.
		// The truthful host is the carcass board of the boundary: the top
		// board for a top-boundary gola, the bottom board for a rebase.
		hostBoardID := ""
		wanted := string(domain.PlacementSuperior)
		if openingFrontsBottomBoundary(opts.fronts) {
			wanted = string(domain.PlacementBase)
		}
		for i := range boards {
			if boards[i].placement == wanted {
				hostBoardID = boards[i].id
				break
			}
		}
		if hostBoardID == "" {
			for i := range boards {
				if !boardIsOpeningFront(&boards[i]) {
					hostBoardID = boards[i].id
					break
				}
			}
		}
		if hostBoardID == "" && len(boards) > 0 {
			hostBoardID = boards[0].id
		}
		// #1296: the supports mount on the sides' INNER faces — the inset is
		// the same cabinet's real side thickness (material-resolved board),
		// never a fixed constant.
		appendOpeningMemberLayoutHardware(&layout, catalog, *opts.openingMembers, dims, openingFrontsBottomBoundary(opts.fronts), openingBodyBottomZ(boards), hostBoardID, sideThicknessMm)
		// #1536: the BETWEEN profile's own hardware run (the C between
		// fronts) — the top-run rule mirrored at every between edge of the
		// resolved stack, the envelope from the frozen datasheet. Fail-soft
		// like the top run: a catalog hardware absent or inactive places
		// nothing (the quote's BOM still demands it).
		if opts.openingMembers.BetweenProfileHardwareID != "" {
			appendOpeningBetweenProfileHardware(&layout, catalog, *opts.openingMembers, dims)
		}
	}

	if opts.manualPlacements != nil {
		for _, intent := range *opts.manualPlacements {
			var host *layoutBoard
			for i := range boards {
				if boards[i].id == intent.HostComponentInstanceID {
					host = &boards[i]
					break
				}
			}
			if host == nil {
				continue // structural validation already rejected orphaned hosts
			}
			hp := domain.HardwarePlacement{
				HardwareID:       intent.CatalogHardwareID,
				AnchorFace:       intent.AnchorFace,
				RelativePosition: domain.HardwareRelPosition{XMm: intent.OffsetMm[0], YMm: intent.OffsetMm[1]},
				RotationDeg:      intent.RotationDeg,
			}
			resolvedList := resolveHardwareOrKitToWorld(host, hp, catalog, sideThicknessMm, float64(dims.WidthMm), intent.HardwarePlacementID)
			layout.Hardware = append(layout.Hardware, resolvedList...)
		}
	}

	// #670 / #1435: Emit resolved assemblies and their rigid members for SketchUp layout consumption.
	layout.Assemblies, layout.AssemblyRejections = resolveLayoutAssemblies(module, catalog, dims, opts.clearanceFor(module, module.BaseMode), optionChoices)
	// #1714: hinges still on an obstacle after the avoidance pass.
	for i := range boards {
		layout.HingeNotices = append(layout.HingeNotices, boards[i].hingeNotices...)
	}

	return layout, boards, nil
}

// resolveLayoutAssemblies traverses module & structure agregados, resolves their recipe
// into rigid members with authoritative poses, and packages them into LayoutAssembly entries.
// #1493 slice 2: además devuelve un rechazo explícito por cada bahía/instancia
// que NO emitió ensamble — el layout nunca omite un cajón en silencio.
func resolveLayoutAssemblies(module domain.Module, catalog domain.Catalog, dims LayoutDims, baseClearance int, optionChoices map[string]string) ([]LayoutAssembly, []LayoutAssemblyRejection) {
	structure, _ := findStructure(catalog, module.StructureID)
	agregadoInstances := append(append([]domain.ModuleAgregadoInstance{}, structure.Agregados...), module.Agregados...)
	if len(agregadoInstances) == 0 {
		return nil, nil
	}

	var assemblies []LayoutAssembly
	var rejections []LayoutAssemblyRejection
	parentDims := formulaDims{
		W: dims.WidthMm, H: dims.HeightMm, D: dims.DepthMm,
		PW: dims.WidthMm, PH: dims.HeightMm, PD: dims.DepthMm,
		T: envelopeThicknessMm(module.StructureID, optionChoices, catalog), B: baseClearance,
	}
	// #1453 F1: member offset formulas see HW/HH/HD from the catalog — built
	// once for every agregado instance of this layout.
	hardwareDimsLookup := HardwareDimensionsFromCatalog(catalog.Hardware)

	for _, agrInst := range agregadoInstances {
		effectiveID := ResolveEffectiveAgregadoID(agrInst, optionChoices)
		if effectiveID == "" {
			continue
		}
		baseAgr, ok := findAgregado(catalog, effectiveID)
		if !ok {
			// #1564: una elección (o fallback) que no existe en el catálogo es
			// un rechazo visible, nunca una bahía que desaparece en silencio.
			rejections = append(rejections, LayoutAssemblyRejection{
				AssemblyInstanceID: agrInst.ID,
				AgregadoID:         effectiveID,
				Reason:             "agregado_not_found",
			})
			continue
		}
		// #1493 slice 2: la definición se valida UNA vez por instancia (sugerencia
		// del review del slice 1) — una receta inválida es un rechazo visible,
		// nunca unidades que fallan en silencio una a una.
		if err := domain.ValidateAgregadoAssemblyDefinition(baseAgr); err != nil {
			rejections = append(rejections, LayoutAssemblyRejection{
				AssemblyInstanceID: agrInst.ID,
				AgregadoID:         baseAgr.ID,
				AgregadoCode:       baseAgr.Code,
				Reason:             "definition_invalid",
				Detail:             err.Error(),
			})
			continue
		}
		// #1493: el sync de partes del kit ya no corre por instancia — el kit
		// comercial efectivo puede venir de la variante seleccionada (una
		// altura Blum MERIVOBOX N/M/K/E distinta por bahía), así que la
		// selección y el sync se hacen POR UNIDAD dentro del loop de abajo.

		spaceW, spaceH, spaceD := agregadoSubspaceBox(agrInst, baseAgr, parentDims)

		spaceX, spaceY, spaceZ := 0.0, 0.0, 0.0
		if agrInst.Position != nil {
			if agrInst.Position.XFormula != "" {
				if v, err := evaluatePartFormula(agrInst.Position.XFormula, parentDims); err == nil {
					spaceX = float64(v)
				}
			}
			if agrInst.Position.YFormula != "" {
				if v, err := evaluatePartFormula(agrInst.Position.YFormula, parentDims); err == nil {
					spaceY = float64(v)
				}
			}
			if agrInst.Position.ZFormula != "" {
				if v, err := evaluatePartFormula(agrInst.Position.ZFormula, parentDims); err == nil {
					spaceZ = float64(v)
				}
			}
		}

		qty := agrInst.Quantity
		if qty <= 0 {
			qty = 1
		}
		units := agregadoSubspaceUnits(qty, spaceW, spaceH, spaceD, spaceX, spaceY, spaceZ, agrInst.LayoutDirection, agrInst.GapMm)

		for _, unit := range units {
			params := AssemblyResolutionParams{
				WidthMm:            unit.w,
				HeightMm:           unit.h,
				DepthMm:            unit.d,
				HardwareDimensions: hardwareDimsLookup,
			}

			// #1493: la variante se selecciona POR UNIDAD (bahía de cajón) antes
			// del sync porque el kit comercial puede venir de la variante — una
			// altura Blum MERIVOBOX N/M/K/E distinta por bahía. Selección y
			// resolución son deterministas: el resolve interno repite la misma
			// selección y produce el mismo resultado.
			instID := agregadoAssemblyInstanceID(agrInst, qty, unit.index)
			selectedVariants, selErr := SelectAgregadoVariants(baseAgr, params)
			if selErr != nil {
				rej := LayoutAssemblyRejection{
					AssemblyInstanceID: instID,
					AgregadoID:         baseAgr.ID,
					AgregadoCode:       baseAgr.Code,
					Reason:             "resolve_failed",
					BayHeightMm:        unit.h,
					Detail:             selErr.Error(),
				}
				var variantErr *domain.ErrAssemblyVariantNotFound
				if errors.As(selErr, &variantErr) {
					rej.Reason = "variant_not_found"
					rej.VariantSetID = variantErr.VariantSetID
					rej.FittingNominals = variantErr.AvailableNominals
				}
				rejections = append(rejections, rej)
				continue
			}
			effectiveKit, kitErr := EffectiveKitHardwareID(baseAgr, selectedVariants)
			if kitErr != nil {
				rejections = append(rejections, LayoutAssemblyRejection{
					AssemblyInstanceID: instID,
					AgregadoID:         baseAgr.ID,
					AgregadoCode:       baseAgr.Code,
					Reason:             "ambiguous_kit",
					BayHeightMm:        unit.h,
					Detail:             kitErr.Error(),
				})
				continue
			}
			// #1502: accesorios elegibles del kit que esta bahía monta —
			// ensambles SEPARADOS del SKP del cajón (el grupo de apertura no
			// cambia) + rejections fail-closed de grupos requeridos sin
			// elección. Legacy sin grupos vinculados: nada.
			accAssemblies, accRejections := resolveAccessoryAssemblies(baseAgr, catalog, optionChoices, effectiveKit, instID, unit, params)
			assemblies = append(assemblies, accAssemblies...)
			rejections = append(rejections, accRejections...)
			agr := syncAgregadoRigidMembersFromCatalog(baseAgr, catalog, effectiveKit)
			if len(agr.RigidMembers) == 0 {
				continue
			}

			// Skip assembly emission only when the agregado's board components already
			// place the commercial kit hardware on the board face (avoids duplicate
			// hinges at 0,0,0). Unrelated placements — a drilling-only screw (#1487) —
			// must not suppress the recipe's rigid-member assembly.
			if effectiveKit != "" && agregadoBoardsPlaceKitHardware(agr, catalog, optionChoices, effectiveKit) {
				continue
			}

			resolvedAssembly, err := ResolveAgregadoAssembly(agr, params)
			if err != nil {
				rejections = append(rejections, LayoutAssemblyRejection{
					AssemblyInstanceID: instID,
					AgregadoID:         baseAgr.ID,
					AgregadoCode:       baseAgr.Code,
					Reason:             "resolve_failed",
					BayHeightMm:        unit.h,
					Detail:             err.Error(),
				})
				continue
			}
			if len(resolvedAssembly.RigidMembers) == 0 {
				continue
			}

			// Attach visual assets and mount frames from catalog hardware to rigid members
			AttachHardwareAssetsToMembers(resolvedAssembly.RigidMembers, catalog)

			assemblies = append(assemblies, LayoutAssembly{
				AssemblyInstanceID: instID,
				AgregadoID:         agr.ID,
				Placement: map[string]any{
					"translation": []float64{unit.x, unit.y, unit.z},
					"basis": map[string]any{
						"x": []float64{1, 0, 0},
						"y": []float64{0, 1, 0},
						"z": []float64{0, 0, 1},
					},
				},
				DimensionsMm:     [3]float64{unit.w, unit.h, unit.d},
				RigidMembers:     resolvedAssembly.RigidMembers,
				SelectedVariants: resolvedAssembly.SelectedVariants,
				HeightLabel:      selectedHeightLabel(agr, resolvedAssembly.SelectedVariants),
				// #1583: los grupos de inserto que esta bahía puede llevar.
				AccessoryGroupCodes: accessoryGroupCodesOf(catalog, effectiveKit),
			})
		}
	}
	return assemblies, rejections
}

// #1464: identidad de ensamble compartida por las DOS vías que materializan
// un agregado — `assemblies[]` (rieles, vía ResolveAgregadoAssembly) y
// `components[]` (tableros de la caja/frente, vía expandLayoutAgregado). El
// host agrupa la apertura del cajón por este id: si las vías difieren en un
// carácter, la caja queda fuera del grupo y el frente abre solo.
func agregadoAssemblyInstanceID(agrInst domain.ModuleAgregadoInstance, qty int, unitIndex int) string {
	if agrInst.ID != "" {
		if qty > 1 {
			return fmt.Sprintf("asm-%s-u%d", agrInst.ID, unitIndex)
		}
		return agrInst.ID
	}
	return fmt.Sprintf("asm-%s-%d", agrInst.AgregadoID, unitIndex)
}

// kitPartPlacementLabel returns the web piece's pos: placement label — the
// workshop's declared anchor/offsets for this kit piece (#1702), authored in
// DesignParts[0].Label by the hardware pieces editor. Empty when the piece
// declares none.
func kitPartPlacementLabel(hw domain.Hardware) string {
	if len(hw.DesignParts) == 0 {
		return ""
	}
	return strings.TrimSpace(hw.DesignParts[0].Label)
}

func parseKitPartPlacementLabelGo(label string) (domain.AssemblyAxisRef, float64, float64, float64, bool) {
	if !strings.HasPrefix(label, "pos:") {
		return "", 0, 0, 0, false
	}
	parts := strings.Split(strings.TrimPrefix(label, "pos:"), ":")
	if len(parts) != 4 {
		return "", 0, 0, 0, false
	}
	var xRef domain.AssemblyAxisRef
	switch parts[0] {
	case "min":
		xRef = domain.AxisRefMin
	case "max":
		xRef = domain.AxisRefMax
	case "center":
		xRef = domain.AxisRefCenter
	case "hinge":
		xRef = domain.AxisRefHinge
	default:
		return "", 0, 0, 0, false
	}
	xOff, errX := strconv.ParseFloat(parts[1], 64)
	yOff, errY := strconv.ParseFloat(parts[2], 64)
	zOff, errZ := strconv.ParseFloat(parts[3], 64)
	if errX != nil || errY != nil || errZ != nil {
		return "", 0, 0, 0, false
	}
	return xRef, xOff, yOff, zOff, true
}

func syncAgregadoRigidMembersFromCatalog(agr domain.Agregado, catalog domain.Catalog, effectiveKitHardwareID string) domain.Agregado {
	members := make([]domain.AgregadoRigidMember, 0, len(agr.RigidMembers))
	existingHwIDs := make(map[string]bool, len(agr.RigidMembers))
	// #1613: pieces that are MEMBERS of an accessory option group linked to
	// this kit (Galería/Boxcap/Boxcover) are CONSUMABLE CHOICES consumed by
	// resolveAccessoryAssemblies — never fixed kit parts. Materializing them
	// here drew the full inserto set (plus a phantom complete drawer) on
	// every bay alongside the user's chosen inserto.
	accessoryMemberHwIDs := accessoryKitMemberHardwareIDs(catalog, effectiveKitHardwareID)

	for _, rm := range agr.RigidMembers {
		if rm.Source.Fixed != nil && rm.Source.Fixed.HardwareID != "" {
			hw, hwOK := findHardware(catalog, rm.Source.Fixed.HardwareID)
			// #1613 ronda 4: un miembro persistido cuyo herraje pertenece a
			// OTRO kit comercial (no al efectivo de ESTA bahía) se descarta.
			// El sync aditivo de la web persiste la UNIÓN de los kits por
			// variante (E+M) en la receta y sin este filtro cada bahía dibujaba
			// el cajón completo del otro kit encima del suyo (rev 14-17). Un
			// herraje SIN kit (tornillos de perforación #1487, piezas sueltas)
			// nunca se descarta.
			if memberBelongsToOtherKit(hw, hwOK, effectiveKitHardwareID) {
				continue
			}
			existingHwIDs[rm.Source.Fixed.HardwareID] = true
			if hwOK {
				if len(hw.DesignParts) > 0 {
					dp := hw.DesignParts[0]
					if strings.TrimSpace(dp.ActorMembership) != "" {
						rm.ActorMembership = strings.TrimSpace(dp.ActorMembership)
					}
				}
				// #1613 (owner): multi-piece members take their placement from
				// THEIR piece on EVERY sync — the persisted placement goes stale
				// the moment the catalog row changes (the owner edited the piece
				// offsets and the drawing kept y=0 forever). Match by hand ↔
				// anchor; a hand-less legacy member keeps its placement.
				if len(hw.Pieces) > 0 {
					for _, piece := range hw.Pieces {
						if rm.Hand == "" || rm.Hand != piece.Anchor {
							continue
						}
						refreshMemberPlacementFromPiece(&rm, piece)
						break
					}
				} else if len(hw.DesignParts) > 0 {
					// #1518 F1: single-piece parts keep the pos: label override —
					// each side was being flattened onto the same X (superposed
					// SKPs) before the label ruled.
					dp := hw.DesignParts[0]
					// #1734: a pos:hinge label declares a DOOR-mounted piece; the
					// assembly axis has no hinge ref, so the label does not apply
					// to a recipe member (same as no declaration — TS
					// kitPartMemberConfig parity).
					if xRef, xOff, yOff, zOff, okPos := parseKitPartPlacementLabelGo(dp.Label); okPos && xRef != domain.AxisRefHinge {
						rm.Placement.X.Ref = xRef
						rm.Placement.X.OffsetMm = xOff
						rm.Placement.X.OffsetFormula = nil
						rm.Placement.Y.OffsetMm = yOff
						rm.Placement.Y.OffsetFormula = nil
						rm.Placement.Z.OffsetMm = zOff
						rm.Placement.Z.OffsetFormula = nil
					}
				}
			}
		}
		members = append(members, rm)
	}

	if kitID := strings.TrimSpace(effectiveKitHardwareID); kitID != "" {
		for _, hw := range catalog.Hardware {
			if !hw.Active || hw.KitHardwareID == nil || *hw.KitHardwareID != kitID {
				continue
			}
			// #1613: consumable accessory choices never materialize as fixed
			// parts — they resolve through resolveAccessoryAssemblies. This
			// check deliberately runs BEFORE the #1557 anchor repair: an
			// excluded part can never re-enter via anchor repair (consumables
			// have no authored anchors to repair).
			if accessoryMemberHwIDs[hw.ID] {
				continue
			}
			if existingHwIDs[hw.ID] {
				// #1557: a multi-piece part with only SOME anchors present
				// gets the missing ones added — the wholesale skip swallowed
				// a side (a partial recipe resolved 1 member in Go and 2 in
				// the web preview). Parity with the TS sync repair.
				if len(hw.Pieces) > 0 {
					presentAnchors := make(map[string]bool)
					for i := range members {
						if members[i].Source.Fixed != nil && members[i].Source.Fixed.HardwareID == hw.ID && members[i].Hand != "" {
							presentAnchors[members[i].Hand] = true
						}
					}
					added := false
					for _, piece := range hw.Pieces {
						if presentAnchors[piece.Anchor] {
							continue
						}
						members = append(members, kitPieceMember(hw, piece, agr.Code))
						added = true
					}
					if added {
						continue
					}
				}
				continue
			}
			// #1518 F1 (was #1512 hands): a multi-design kit part expands to
			// ONE MEMBER PER PIECE sharing the same catalog row; each member
			// binds its piece's asset and takes its placement from the piece
			// (anchor + per-side offsets). Legacy -I/-D parts keep the
			// single-member path untouched.
			if len(hw.Pieces) > 0 {
				for _, piece := range hw.Pieces {
					members = append(members, kitPieceMember(hw, piece, agr.Code))
				}
				continue
			}
			members = append(members, kitPartMember(hw, agr.Code, ""))
		}
	}

	agr.RigidMembers = members
	return agr
}

// memberBelongsToOtherKit reports whether a catalog hardware row belongs to a
// commercial kit OTHER than the effective kit of the bay being resolved.
// Kit-less hardware (drilling screws, standalone pieces) never belongs to
// "another" kit and is always kept; unknown hardware (hwOK=false) is kept so
// the caller preserves legacy behavior for rows missing from the catalog.
func memberBelongsToOtherKit(hw domain.Hardware, hwOK bool, effectiveKitHardwareID string) bool {
	kit := strings.TrimSpace(effectiveKitHardwareID)
	if kit == "" || !hwOK || hw.KitHardwareID == nil {
		return false
	}
	return strings.TrimSpace(*hw.KitHardwareID) != kit
}

// kitPieceMember (#1518 F1) builds the rigid member that draws ONE design
// piece of a multi-design kit part: the placement comes from the piece itself
// (anchor → axis ref; x/y/z offsets from its side) with actor membership and
// fallback offsets from the part's own declaration — the code/name regex
// never runs for pieces (the side is DATA).
func kitPieceMember(hw domain.Hardware, piece domain.HardwarePiece, agrCode string) domain.AgregadoRigidMember {
	actor := "body"
	upperCode := strings.ToUpper(hw.Code)
	lowerName := strings.ToLower(hw.Name)
	isMoving := strings.Contains(upperCode, "-MOV") || strings.Contains(upperCode, "-BRAZO") ||
		strings.Contains(lowerName, "móvil") || strings.Contains(lowerName, "movil") || strings.Contains(lowerName, "brazo")
	if isMoving {
		if strings.Contains(strings.ToUpper(agrCode), "PUERTA") || strings.Contains(strings.ToUpper(agrCode), "PUE") {
			actor = "actor:door"
		} else {
			actor = "actor:drawer"
		}
	}
	xRef, okRef := domain.AnchorAxisRef(piece.Anchor)
	if !okRef {
		xRef = domain.AxisRefMin
	}
	// #1613 (owner): SIN desfases hardcodeados — el offset viene
	// EXCLUSIVAMENTE del registro de la pieza (offsetMm; ausente = 0).
	// Convención: positivo = hacia adentro desde el ancla (el ancla right
	// niega: 35 = 35 mm desde cada costado hacia el centro).
	xOff, yOff, zOff := 0.0, 0.0, 0.0
	if piece.OffsetMm != nil {
		xOff = piece.OffsetMm.X
		yOff = piece.OffsetMm.Y
		zOff = piece.OffsetMm.Z
	}
	// Same expression as the TS pieceAnchorPlacement: a zero offset (absent
	// in the registro) is never negated — no IEEE −0 in the serialized
	// placement (JSON parity between runtimes).
	if xOff != 0 && xRef == domain.AxisRefMax {
		xOff = -xOff
	}
	if len(hw.DesignParts) > 0 {
		dp := hw.DesignParts[0]
		if strings.TrimSpace(dp.ActorMembership) != "" {
			actor = strings.TrimSpace(dp.ActorMembership)
		}
	}
	safeID := "part_" + strings.ToLower(strings.NewReplacer("-", "_", ".", "_", " ", "_").Replace(hw.Code))
	role := "part"
	if hw.PreviewShape != nil && *hw.PreviewShape != "" {
		role = *hw.PreviewShape
	}
	return domain.AgregadoRigidMember{
		MemberID: safeID + "_" + piece.Anchor,
		Role:     role,
		Source: domain.RigidMemberSource{
			Kind:  domain.RigidMemberSourceFixed,
			Fixed: &domain.FixedHardwareSource{HardwareID: hw.ID},
		},
		Placement: domain.AssemblyAnchorRule{
			X: domain.AssemblyAxisPlacement{Ref: xRef, OffsetMm: xOff},
			Y: domain.AssemblyAxisPlacement{Ref: domain.AxisRefMin, OffsetMm: yOff},
			Z: domain.AssemblyAxisPlacement{Ref: domain.AxisRefMin, OffsetMm: zOff},
		},
		BOMRole:         domain.BOMRoleIncludedInKit,
		ActorMembership: actor,
		Hand:            piece.Anchor,
	}
}

// refreshMemberPlacementFromPiece (#1613) rewrites a STORED member's
// placement from its piece declaration — identical to what kitPieceMember
// produces for a fresh materialization, so catalog edits (offsetMm)
// propagate to already-inserted recipes. Positive = hacia adentro desde el
// ancla (right niega); the wholesale Placement replacement also clears any
// stale OffsetFormula.
func refreshMemberPlacementFromPiece(rm *domain.AgregadoRigidMember, piece domain.HardwarePiece) {
	xRef, okRef := domain.AnchorAxisRef(piece.Anchor)
	if !okRef {
		xRef = domain.AxisRefMin
	}
	xOff, yOff, zOff := 0.0, 0.0, 0.0
	if piece.OffsetMm != nil {
		xOff = piece.OffsetMm.X
		yOff = piece.OffsetMm.Y
		zOff = piece.OffsetMm.Z
	}
	// Same expression as the TS pieceAnchorPlacement: a zero offset (absent
	// in the registro) is never negated — no IEEE −0 in the serialized
	// placement (JSON parity between runtimes).
	if xOff != 0 && xRef == domain.AxisRefMax {
		xOff = -xOff
	}
	// #1613 review: the rotation is MEMBER-AUTHORED data (Rotación avanzada
	// del editor de recetas); the piece cannot re-express it — preserved.
	rotation := rm.Placement.RotationDeg
	rm.Placement = domain.AssemblyAnchorRule{
		X:           domain.AssemblyAxisPlacement{Ref: xRef, OffsetMm: xOff},
		Y:           domain.AssemblyAxisPlacement{Ref: domain.AxisRefMin, OffsetMm: yOff},
		Z:           domain.AssemblyAxisPlacement{Ref: domain.AxisRefMin, OffsetMm: zOff},
		RotationDeg: rotation,
	}
}

// kitPartMember builds the rigid member that draws one kit design part
// (#1422): placement and actor membership come from the part's own
// DesignParts[0] declaration, falling back to the same side/moving inference
// the sync has always applied. Shared by the recipe kit sync and the #1502
// accessory materialization (identical output either way). hand (#1512 M3)
// replaces the code/name regex when declared: the side is DATA, never
// inferred from names.
func kitPartMember(hw domain.Hardware, agrCode string, hand string) domain.AgregadoRigidMember {
	actor := "body"
	upperCode := strings.ToUpper(hw.Code)
	lowerName := strings.ToLower(hw.Name)
	var isRight bool
	if hand == domain.MemberHandRight {
		isRight = true
	} else if hand == domain.MemberHandLeft {
		isRight = false
	} else {
		isRight = strings.HasSuffix(upperCode, "-D") || strings.Contains(lowerName, "derech")
	}
	isMoving := strings.Contains(upperCode, "-MOV") || strings.Contains(upperCode, "-BRAZO") ||
		strings.Contains(lowerName, "móvil") || strings.Contains(lowerName, "movil") || strings.Contains(lowerName, "brazo")
	if isMoving {
		if strings.Contains(strings.ToUpper(agrCode), "PUERTA") || strings.Contains(strings.ToUpper(agrCode), "PUE") {
			actor = "actor:door"
		} else {
			actor = "actor:drawer"
		}
	}
	xRef := domain.AxisRefMin
	// #1613 (owner): SIN desfases hardcodeados — el pos: label del registro
	// manda; sin label, 0. Convención: positivo = hacia adentro desde el
	// ancla (right niega).
	xOff := 0.0
	if isRight {
		xRef = domain.AxisRefMax
	}
	yOff, zOff := 0.0, 0.0
	if len(hw.DesignParts) > 0 {
		dp := hw.DesignParts[0]
		if strings.TrimSpace(dp.ActorMembership) != "" {
			actor = strings.TrimSpace(dp.ActorMembership)
		}
		// #1734: pos:hinge is a door-board declaration — not a member anchor.
		if parsedRef, px, py, pz, okPos := parseKitPartPlacementLabelGo(dp.Label); okPos && parsedRef != domain.AxisRefHinge {
			xRef = parsedRef
			xOff = px
			yOff = py
			zOff = pz
		}
	}
	if xRef == domain.AxisRefMax && xOff != 0 {
		xOff = -xOff
	}
	safeID := "part_" + strings.ToLower(strings.NewReplacer("-", "_", ".", "_", " ", "_").Replace(hw.Code))
	role := "part"
	if hw.PreviewShape != nil && *hw.PreviewShape != "" {
		role = *hw.PreviewShape
	}
	return domain.AgregadoRigidMember{
		MemberID: safeID,
		Role:     role,
		Source: domain.RigidMemberSource{
			Kind:  domain.RigidMemberSourceFixed,
			Fixed: &domain.FixedHardwareSource{HardwareID: hw.ID},
		},
		Placement: domain.AssemblyAnchorRule{
			X: domain.AssemblyAxisPlacement{Ref: xRef, OffsetMm: xOff},
			Y: domain.AssemblyAxisPlacement{Ref: domain.AxisRefMin, OffsetMm: yOff},
			Z: domain.AssemblyAxisPlacement{Ref: domain.AxisRefMin, OffsetMm: zOff},
		},
		BOMRole:         domain.BOMRoleIncludedInKit,
		ActorMembership: actor,
	}
}

// AttachHardwareAssetsToMembers pins the visual asset, mount frame and name
// from the catalog hardware onto each resolved rigid member (#668 R2) —
// shared by the main recipe resolve and the #1502 accessory assemblies.
func AttachHardwareAssetsToMembers(members []domain.ResolvedRigidMember, catalog domain.Catalog) {
	for rIdx := range members {
		rm := &members[rIdx]
		if hw, ok := findHardware(catalog, rm.HardwareID); ok {
			rm.Name = hw.Name
			// #1518 F1 (was #1512 hands): a member with an explicit anchor
			// binds THAT piece's asset when the hardware declares pieces; any
			// other case (symmetric hardware, anchor-less member, piece
			// without its own asset) falls back to the global visualAsset. No
			// silent box substitution.
			binding := hw.VisualAsset
			if rm.Hand != "" {
				if piece, ok := domain.HardwarePieceByAnchor(hw.Pieces, rm.Hand); ok && piece.Asset != nil {
					binding = piece.Asset
				}
			}
			if binding != nil {
				assetID := binding.AssetID
				revID := binding.AssetRevisionID
				rm.AssetID = &assetID
				rm.AssetRevisionID = &revID
				if binding.SHA256 != "" {
					sha := binding.SHA256
					rm.SHA256 = &sha
				}
				if binding.SizeBytes > 0 {
					sizeBytes := binding.SizeBytes
					rm.ExpectedBytes = &sizeBytes
				}
				if binding.Representation != "" {
					rep := string(binding.Representation)
					rm.Representation = &rep
				}
				if binding.PreparationState != "" {
					prep := string(binding.PreparationState)
					rm.PreparationState = &prep
				}
				if binding.MountFrame != nil {
					rm.MountFrame = binding.MountFrame
				}
			}
		}
	}
}

// boardPlacementLabel resolves the managed placement vocabulary a board or
// BOM part carries: the component's placement, possibly overridden by the
// instance, "custom" when neither declares one. ONE helper feeds the layout
// boards AND the BOM expansion so the opening fronts pass selects door
// pieces with the same criterion on both derivations (#1305).
func boardPlacementLabel(comp domain.Component, inst domain.ComponentInstance) string {
	placement := string(comp.Placement)
	if inst.PlacementOverride != nil && strings.TrimSpace(string(*inst.PlacementOverride)) != "" {
		placement = strings.TrimSpace(string(*inst.PlacementOverride))
	}
	if placement == "" {
		placement = "custom"
	}
	return placement
}

// resolveLayoutBoards walks structure + module + agregado component instances
// (mirrors TS resolveComposedModule) and returns the resolved boards.
// appendOpeningBetweenStripBoards (#1536 r2): one strip board per BETWEEN
// EDGE of the resolved A3 stack — the edges are the ROW boundaries
// (openingFrontRows: fronts whose vertical extents overlap share ONE row),
// never front-board pairs: two side-by-side doors are one row with ZERO
// between edges and fabricate no strip. Strip k is CENTERED on row k−1's
// bottom gap (#1729) — equal lap behind both fronts of the pair, the italian
// V-groove — full furniture width, the FRENTE material role: real boards in
// the cut list, never a placeholder.
// Fail-closed: a declared component missing or inactive rejects the
// resolve, like the top strip.
func appendOpeningBetweenStripBoards(boards *[]layoutBoard, catalog domain.Catalog, dims LayoutDims,
	strips []OpeningComponentMember) error {
	if len(strips) == 0 {
		return nil
	}
	rows, err := openingFrontRows(*boards)
	if err != nil {
		return err
	}
	// #1706: one strip per GRIPT edge of the resolved distribution — never
	// one per boundary.
	placement := OpeningGripPlacementFor(len(rows))
	if placement.BetweenEdgeCount() == 0 {
		return nil // no gripped edge: no between strips
	}
	for _, strip := range strips {
		comp, found := findComponent(catalog, strip.ComponentID)
		if !found || !comp.Active {
			return fmt.Errorf(
				"el componente %s del elemento %q de la apertura no existe o está inactivo",
				strip.ComponentID, strip.Key)
		}
		for k := 1; k < len(rows); k++ {
			if !placement.BetweenGripped[k-1] {
				continue
			}
			// Strip k is CENTERED on the gripped edge's gap (#1729): its
			// center = the center of the space between the two fronts of the
			// pair — equal lap behind both beveled edges (the italian
			// V-groove), never the whole strip hanging below the upper front.
			gapCenter := (rows[k-1].bottomMm + rows[k].topMm) / 2
			z := gapCenter - strip.HeightMm/2
			*boards = append(*boards, layoutBoard{
				id:                 "opening-strip-between-" + strip.Key + "-" + strconv.Itoa(k),
				defID:              "opening-strip-between-" + strip.Key + "-" + strconv.Itoa(k),
				name:               strip.Key,
				placement:          string(domain.PlacementSuperior),
				optionRole:         "FRENTE",
				openingStrip:       true,
				x:                  0,
				y:                  float64(dims.DepthMm) - strip.DepthMm,
				z:                  z,
				rotY:               90,
				widthMm:            strip.DepthMm,
				thicknessMm:        strip.HeightMm,
				lengthMm:           float64(dims.WidthMm),
				catalogComponentID: strip.ComponentID,
			})
		}
	}
	return nil
}

func resolveLayoutBoards(module domain.Module, catalog domain.Catalog, dims LayoutDims, optionChoices map[string]string, opts resolveOptions) ([]layoutBoard, error) {
	if strings.TrimSpace(module.StructureID) == "" {
		return legacyBoardStack(module, optionChoices, catalog.Materials, opts)
	}

	structure, ok := findStructure(catalog, module.StructureID)
	if !ok {
		return nil, fmt.Errorf("structure not found: %s", module.StructureID)
	}

	baseMode := module.BaseMode
	if strings.TrimSpace(baseMode) == "" {
		baseMode = "none"
	}
	b := opts.clearanceFor(module, baseMode)

	boards := []layoutBoard{}

	structureInstances := filterInstancesForBaseMode(structure.Components, catalog, baseMode)
	structureBoards, err := expandLayoutInstances(structureInstances, catalog, dims, "st-", b, optionChoices, opts, nil)
	if err != nil {
		return nil, err
	}
	boards = append(boards, structureBoards...)

	moduleInstances := filterInstancesForBaseMode(module.Components, catalog, baseMode)
	moduleBoards, err := expandLayoutInstances(moduleInstances, catalog, dims, "mod-", b, optionChoices, opts, nil)
	if err != nil {
		return nil, err
	}
	boards = append(boards, moduleBoards...)

	agregadoInstances := append(append([]domain.ModuleAgregadoInstance{}, structure.Agregados...), module.Agregados...)
	// Occurrence identity must be unique across the WHOLE layout. A module
	// may legitimately instantiate the same agregado several times (three
	// drawers, three drawer fronts) with quantity 1 each. Every repeated
	// placement is its own authoring definition entry because it may carry a
	// different pose/formula, so disambiguate it with the persisted agregado
	// instance ID — never its array position (#388 exact identity). Single
	// instances keep the historical prefix so existing part identities do
	// not churn.
	// #1472/#1473: counts and identity keys use the effectiveAgregadoID resolved by role.
	agregadoInstanceCount := map[string]int{}
	for _, inst := range agregadoInstances {
		effectiveID := ResolveEffectiveAgregadoID(inst, optionChoices)
		agregadoInstanceCount[effectiveID]++
	}
	seenInstanceIDs := map[string]bool{}
	for _, agrInst := range agregadoInstances {
		effectiveID := ResolveEffectiveAgregadoID(agrInst, optionChoices)
		if effectiveID == "" {
			return nil, fmt.Errorf("agregado role %q has no selection and instance has no fallback agregadoId", agrInst.OptionRole)
		}
		instanceTag := ""
		if agregadoInstanceCount[effectiveID] > 1 {
			instanceID := strings.TrimSpace(agrInst.ID)
			if instanceID == "" {
				return nil, fmt.Errorf("repeated agregado %s requires a stable instance id", effectiveID)
			}
			identityKey := effectiveID + "\x00" + instanceID
			if seenInstanceIDs[identityKey] {
				return nil, fmt.Errorf("repeated agregado %s has duplicate instance id %s", effectiveID, instanceID)
			}
			seenInstanceIDs[identityKey] = true
			instanceTag = fmt.Sprintf("instance-%s-", instanceID)
		}
		agrBoards, err := expandLayoutAgregado(agrInst, catalog, dims, b, baseMode, optionChoices, opts, instanceTag, envelopeThicknessMm(module.StructureID, optionChoices, catalog))
		if err != nil {
			return nil, err
		}
		boards = append(boards, agrBoards...)
	}

	// #1264: the resolved opening front region constrains door/drawer-front
	// boards BEFORE the authored-translation pass — under an opening, the
	// vertical placement of a front is the opening's, not client-authored.
	openingConstrained := map[int]bool{}
	if len(opts.fronts) > 0 {
		var passErr error
		openingConstrained, passErr = applyOpeningFrontsToBoards(boards, opts.fronts, float64(dims.HeightMm))
		if passErr != nil {
			return nil, passErr
		}
		// #1536: the italian strip BETWEEN fronts — one board per between
		// edge of the resolved stack, the top-strip rule mirrored (the
		// strip's top edge hangs from the upper front's bottom edge, full
		// furniture width, the FRENTE material role). Fail-closed on a
		// missing or inactive catalog component, like the top strip.
		if opts.openingMembers != nil && len(opts.openingMembers.BetweenComponentMembers) > 0 {
			if err := appendOpeningBetweenStripBoards(&boards, catalog, dims,
				opts.openingMembers.BetweenComponentMembers); err != nil {
				return nil, err
			}
		}
		// #1274: a furniture the opening constrained materializes the
		// selection's member hardware in furniture space (applied downstream).
	}
	// #1287 / §13.3: the opening's declared body effects cut their notch
	// boxes into the side boards — before the projection, so the published
	// components carry the exact local subtraction.
	if len(opts.openingBodyModifiers) > 0 {
		notches, err := resolveOpeningStripNotchDepths(opts.openingBodyModifiers, opts.openingMembers, optionChoices, catalog)
		if err != nil {
			return nil, err
		}
		if err := applyOpeningNotchesToBoards(boards, notches); err != nil {
			return nil, err
		}
		// #1327 slice 3: the opening's declared door bevels cut their wedge
		// prisms into the front boards — the same before-projection slot as
		// the notches, so the published components carry the exact local
		// wedge and the machining derivation consumes it unchanged.
		if err := applyOpeningBevelsToBoards(boards, opts.openingBodyModifiers); err != nil {
			return nil, err
		}
		// #1317 / §13.6: the depth reduction corrects the horizontal panels
		// the profile band touches (the techo's measure, the front manguete's
		// Y). Corrected boards join the fronts in the authored-translation
		// exemption: the front band's placement is the opening's.
		depthAffected, passErr := applyOpeningDepthReductionToBoards(boards, opts.openingBodyModifiers, dims)
		if passErr != nil {
			return nil, passErr
		}
		for i := range depthAffected {
			openingConstrained[i] = true
		}
	}

	// #477 final pass: authored translations are furniture-frame intent, so
	// they override the resolved pose after every source of offset (agregado
	// unit origins included) has been applied. A front constrained by the
	// opening is exempt: the opening superseded its vertical authoring.
	for i := range boards {
		if openingConstrained[i] {
			continue
		}
		if t := boards[i].authoredTranslation; t != nil {
			boards[i].x, boards[i].y, boards[i].z = t[0], t[1], t[2]
		}
	}
	// #1714: on FINAL poses, the count-rule hinges move out of the shelves
	// and interior drawers behind their door.
	applyHingeAvoidZonesToBoards(boards, catalog.ConstructionPolicy.HingeAvoidClearanceMm())
	return boards, nil
}

// legacyBoardStack handles pre-composition modules (flat BoardParts without
// spatial data). Pieces have no authored position, so they are stacked
// bottom-up by index — completeness over prettiness; real furniture today is
// composed via structures. The 18 mm stacking thickness is the explicit legacy
// fallback (contract §15) used ONLY when the part's role has no selected
// material; a selected board drives the real effective thickness (#402).
func legacyBoardStack(module domain.Module, optionChoices map[string]string, materials []domain.MaterialBoard, opts resolveOptions) ([]layoutBoard, error) {
	boards := []layoutBoard{}
	for i, part := range module.BoardParts {
		thicknessMm, err := effectiveThicknessMm(part.OptionRole, 18, optionChoices, materials)
		if err != nil {
			return nil, err
		}
		thickness := float64(thicknessMm)
		// Legacy flat parts have no reusable authoring definition: each part
		// IS its own single-instance definition, so defID == id is the
		// documented intent (composed components instead share defID across
		// copies with distinct -copy-N instance IDs).
		id := fmt.Sprintf("legacy-%s-%d", module.ID, i)
		boards = append(boards, layoutBoard{
			id:          id,
			defID:       id,
			name:        part.Description,
			placement:   "custom",
			flatPart:    true,
			optionRole:  part.OptionRole,
			x:           0,
			y:           0,
			z:           float64(i) * thickness,
			widthMm:     float64(part.WidthMm),
			thicknessMm: thickness,
			lengthMm:    float64(part.LengthMm),
		})
	}
	if opts.plan != nil {
		for i := range boards {
			if copies, ok := opts.plan.templates[boards[i].defID]; ok && len(copies) == 1 {
				boards[i].id = copies[0].instanceID
				boards[i].catalogComponentID = ""
				if copies[0].translation != nil {
					t := *copies[0].translation
					boards[i].authoredTranslation = &t
				}
			}
		}
		for i := range boards {
			if t := boards[i].authoredTranslation; t != nil {
				boards[i].x, boards[i].y, boards[i].z = t[0], t[1], t[2]
			}
		}
	}
	return boards, nil
}

// baseClearanceForLayout mirrors TS resolveBaseClearanceWithContext without a
// quote-line context: none → 0; module value; else the 100 mm default.
func baseClearanceForLayout(module domain.Module, baseMode string) int {
	if baseMode == baseModeNone {
		return 0
	}
	if module.BaseClearanceMm != nil && *module.BaseClearanceMm > 0 {
		return *module.BaseClearanceMm
	}
	return defaultBaseClearanceMm
}

// filterInstancesForBaseMode mirrors TS filterComponentInstancesForBaseMode:
// ZOCLO board parts only exist in plinth_board mode.
func filterInstancesForBaseMode(instances []domain.ComponentInstance, catalog domain.Catalog, baseMode string) []domain.ComponentInstance {
	filtered := make([]domain.ComponentInstance, 0, len(instances))
	for _, inst := range instances {
		comp, ok := findComponent(catalog, inst.ComponentID)
		if ok && len(comp.OptionRoles) > 0 && strings.TrimSpace(comp.OptionRoles[0]) == zocloBoardRole && baseMode != baseModePlinthBoard {
			continue
		}
		filtered = append(filtered, inst)
	}
	return filtered
}

// dimensionRuleContext carries the per-unit variant selection so agregado
// component instances can dimension declaratively by the bay's selected
// variant (#1493: una regla {source: selected_variant} por bahía). nil = no
// variant context — structure/module expansions and agregados without a
// fitting selection keep the formula path untouched.
type dimensionRuleContext struct {
	params   AssemblyResolutionParams
	selected map[string]domain.SelectedAssemblyVariant
}

// agregadoDimensionRuleContext selects the agregado's variants for THIS unit
// — the same deterministic selection the assemblies path runs per bay. A
// selection failure yields nil: the assemblies path already reports the bay's
// rejection, and the boards keep the legacy formula path instead of failing
// the whole layout.
func agregadoDimensionRuleContext(agr domain.Agregado, unit agregadoUnit) *dimensionRuleContext {
	if len(agr.VariantSets) == 0 {
		return nil
	}
	params := AssemblyResolutionParams{WidthMm: unit.w, HeightMm: unit.h, DepthMm: unit.d}
	selected, err := SelectAgregadoVariants(agr, params)
	if err != nil || len(selected) == 0 {
		return nil
	}
	m := make(map[string]domain.SelectedAssemblyVariant, len(selected))
	for _, sv := range selected {
		m[sv.VariantSetID] = sv
	}
	return &dimensionRuleContext{params: params, selected: m}
}

// expandLayoutInstances resolves component instances into positioned boards
// (mirrors TS expandComponentInstances in engine/bom.ts, spatial branch).
func expandLayoutInstances(
	instances []domain.ComponentInstance,
	catalog domain.Catalog,
	dims LayoutDims,
	idPrefix string,
	baseClearance int,
	optionChoices map[string]string,
	opts resolveOptions,
	ruleCtx *dimensionRuleContext,
) ([]layoutBoard, error) {
	boards := []layoutBoard{}
	// #434: copy ids must be unique per component across the whole expansion —
	// two entries pointing at the same component used to re-emit
	// `<id>-copy-0` twice (colliding identity on the wire). The counter is
	// global per component within this list; the per-entry loop index below
	// still drives spatial formulas/poses (existing #414 semantics).
	copyCounters := map[string]int{}
	for _, inst := range instances {
		comp, ok := findComponent(catalog, inst.ComponentID)
		if !ok {
			return nil, fmt.Errorf("component not found: %s", inst.ComponentID)
		}
		if inst.Quantity <= 0 {
			return nil, fmt.Errorf("component instance quantity must be > 0 for %s", inst.ComponentID)
		}

		// #403 / MT-2: single canonical binding role — multiple distinct
		// roles are ambiguous and fail loudly instead of silently honoring
		// only the first (material_role.go, mirrored from TS).
		optionRole, err := materialBindingRole(comp)
		if err != nil {
			return nil, err
		}

		// #402 / MT-1: resolve the selected board BEFORE geometry — the
		// effective thickness drives formulas, pose, board size, AABB and
		// hardware anchors. Same canonical rule as the BOM resolver
		// (effective_thickness.go); never the nominal thickness when a
		// material is selected.
		effectiveT, err := effectiveThicknessMm(optionRole, comp.ThicknessMm, optionChoices, catalog.Materials)
		if err != nil {
			return nil, fmt.Errorf("component %s: %w", comp.Code, err)
		}
		t := float64(effectiveT)

		// Geometry formulas evaluate against the parent furniture dims.
		// N = this instance's copy total (#1383).
		geomDims := formulaDims{
			W: dims.WidthMm, H: dims.HeightMm, D: dims.DepthMm,
			PW: dims.WidthMm, PH: dims.HeightMm, PD: dims.DepthMm,
			T: effectiveT, B: baseClearance, N: inst.Quantity,
		}
		lengthMm := float64(comp.LengthMm)
		widthMm := float64(comp.WidthMm)
		lengthFormula := comp.LengthFormula
		widthFormula := comp.WidthFormula
		if inst.Overrides != nil {
			if inst.Overrides.LengthFormula != "" {
				lengthFormula = inst.Overrides.LengthFormula
			}
			if inst.Overrides.WidthFormula != "" {
				widthFormula = inst.Overrides.WidthFormula
			}
		}
		if lengthFormula != "" {
			v, err := evaluatePartFormula(lengthFormula, geomDims)
			if err != nil {
				return nil, fmt.Errorf("component %s length formula: %w", comp.Code, err)
			}
			lengthMm = float64(v)
		}
		if widthFormula != "" {
			v, err := evaluatePartFormula(widthFormula, geomDims)
			if err != nil {
				return nil, fmt.Errorf("component %s width formula: %w", comp.Code, err)
			}
			widthMm = float64(v)
		}
		// #1493: regla declarativa por variante — la regla de la instancia
		// MANDA sobre la fórmula del componente (el respaldo per-bahía: el
		// nominal de la variante de ESTA bahía no es expresable como fórmula
		// del envelope). Sin contexto de variante (estructura/módulo o
		// selección que no cabe) las reglas no corren y el camino de fórmula
		// queda intacto.
		if ruleCtx != nil && inst.Overrides != nil {
			if inst.Overrides.LengthRule != nil {
				v, err := EvaluateDimensionRule(*inst.Overrides.LengthRule, ruleCtx.params, ruleCtx.selected)
				if err != nil {
					return nil, fmt.Errorf("component %s lengthRule: %w", comp.Code, err)
				}
				lengthMm = math.Round(v)
			}
			if inst.Overrides.WidthRule != nil {
				v, err := EvaluateDimensionRule(*inst.Overrides.WidthRule, ruleCtx.params, ruleCtx.selected)
				if err != nil {
					return nil, fmt.Errorf("component %s widthRule: %w", comp.Code, err)
				}
				widthMm = math.Round(v)
			}
		}

		xFormula := comp.XFormula
		yFormula := comp.YFormula
		zFormula := comp.ZFormula
		if inst.Overrides != nil {
			if inst.Overrides.XFormula != "" {
				xFormula = inst.Overrides.XFormula
			}
			if inst.Overrides.YFormula != "" {
				yFormula = inst.Overrides.YFormula
			}
			if inst.Overrides.ZFormula != "" {
				zFormula = inst.Overrides.ZFormula
			}
		}

		placement := boardPlacementLabel(comp, inst)

		defID := fmt.Sprintf("%s%s", idPrefix, comp.ID)
		if opts.templateCollector != nil {
			opts.templateCollector.note(defID, comp.ID, placement, inst.Quantity, strings.HasPrefix(idPrefix, "agr-"))
		}

		// #477: the authoring plan replaces this entry's copy set. Templates
		// are validated to be touched through a single definition entry, so
		// the first entry of a planned template emits every copy and later
		// entries of the same component are skipped defensively.
		var planned []plannedCopy
		copies := inst.Quantity
		if opts.plan != nil {
			if group, ok := opts.plan.templates[defID]; ok {
				if opts.plan.emitted[defID] {
					continue
				}
				opts.plan.emitted[defID] = true
				planned = group
				copies = len(group)
			}
		}

		for i := 0; i < copies; i++ {
			copyIndex := copyCounters[comp.ID]
			copyCounters[comp.ID] = copyIndex + 1
			// Spatial formulas: H = thickness (bom.ts), i = copy index.
			// H/T carry the effective thickness (#402), like the TS spatial branch.
			spatialDims := formulaDims{
				W: int(math.Round(widthMm)), H: effectiveT, D: int(math.Round(lengthMm)),
				PW: dims.WidthMm, PH: dims.HeightMm, PD: dims.DepthMm,
				T: effectiveT, B: baseClearance, I: i, N: copies,
			}
			pose := defaultPoseForPlacement(placement, float64(dims.WidthMm), float64(dims.HeightMm), float64(dims.DepthMm), t, i, copies, float64(widthMm), float64(lengthMm))

			x, y, z := pose.x, pose.y, pose.z
			if xFormula != "" {
				v, err := evaluatePartFormula(xFormula, spatialDims)
				if err != nil {
					return nil, fmt.Errorf("component %s x formula: %w", comp.Code, err)
				}
				x = float64(v)
			}
			if yFormula != "" {
				v, err := evaluatePartFormula(yFormula, spatialDims)
				if err != nil {
					return nil, fmt.Errorf("component %s y formula: %w", comp.Code, err)
				}
				y = float64(v)
			}
			if zFormula != "" {
				v, err := evaluatePartFormula(zFormula, spatialDims)
				if err != nil {
					return nil, fmt.Errorf("component %s z formula: %w", comp.Code, err)
				}
				z = float64(v)
			}

			rotX := pickRotation(comp.RotateX, inst, placement, pose.rotateX, 0)
			rotY := pickRotation(comp.RotateY, inst, placement, pose.rotateY, 1)
			rotZ := pickRotation(comp.RotateZ, inst, placement, pose.rotateZ, 2)

			board := layoutBoard{
				id:                 fmt.Sprintf("%s%s-copy-%d", idPrefix, comp.ID, copyIndex),
				defID:              defID,
				name:               comp.Name,
				placement:          placement,
				optionRole:         optionRole,
				constructiveRole:   constructionConstructiveRole(comp),
				x:                  x,
				y:                  y,
				z:                  z,
				rotX:               rotX,
				rotY:               rotY,
				rotZ:               rotZ,
				widthMm:            widthMm,
				thicknessMm:        t,
				lengthMm:           lengthMm,
				catalogComponentID: comp.ID,
			}
			if inst.Overrides != nil {
				// #1452: a placement aimed at one copy rides only that copy.
				copyPlacements, err := placementsForCopy(inst.Overrides.HardwarePlacements, i, copies, comp.Code)
				if err != nil {
					return nil, err
				}
				resolvedHw, err := resolvePlacementHardwareIDs(copyPlacements, optionChoices, catalog, board.id)
				if err != nil {
					return nil, err
				}
				board.hardware = resolvedHw
			}
			if planned != nil {
				board.id = planned[i].instanceID
				if planned[i].translation != nil {
					translation := *planned[i].translation
					board.authoredTranslation = &translation
				}
			}
			boards = append(boards, board)
		}
	}
	return boards, nil
}

// pickRotation mirrors the TS precedence: instance override (any value incl.
// 0) > component value when placement is custom or non-zero > placement pose.
func pickRotation(compValue int, inst domain.ComponentInstance, placement string, poseValue float64, axis int) float64 {
	if inst.Overrides != nil {
		var override *int
		switch axis {
		case 0:
			override = inst.Overrides.RotateX
		case 1:
			override = inst.Overrides.RotateY
		case 2:
			override = inst.Overrides.RotateZ
		}
		if override != nil {
			return float64(*override)
		}
	}
	if placement == "custom" || compValue != 0 {
		return float64(compValue)
	}
	return poseValue
}

// expandLayoutAgregado mirrors the TS agregado expansion: evaluate the
// sub-space box + origin, split it into units, expand inner components against
// each unit's dims and offset by the unit origin. Inner components resolve
// their own material binding role — an agregado never leaks a hardcoded
// thickness into its children (#402). instanceTag disambiguates sibling
// instances of the SAME agregado in one module (empty for the single-instance
// historical prefix).
func expandLayoutAgregado(agrInst domain.ModuleAgregadoInstance, catalog domain.Catalog, dims LayoutDims, baseClearance int, baseMode string, optionChoices map[string]string, opts resolveOptions, instanceTag string, envelopeT int) ([]layoutBoard, error) {
	effectiveID := ResolveEffectiveAgregadoID(agrInst, optionChoices)
	if effectiveID == "" {
		return nil, fmt.Errorf("agregado role %q has no selection and instance has no fallback agregadoId", agrInst.OptionRole)
	}
	agr, ok := findAgregado(catalog, effectiveID)
	if !ok {
		return nil, fmt.Errorf("agregado not found: %s", effectiveID)
	}

	// T here is the sub-space box's own context, not a board piece: the box has
	// no material binding of its own, so it reads the furniture body's effective
	// thickness (envelopeThicknessMm, #1852 — same as TS resolveComposedModule).
	// Piece-level T is resolved per inner component inside expandLayoutInstances.
	parentDims := formulaDims{
		W: dims.WidthMm, H: dims.HeightMm, D: dims.DepthMm,
		PW: dims.WidthMm, PH: dims.HeightMm, PD: dims.DepthMm,
		T: envelopeT, B: baseClearance,
	}

	spaceW, spaceH, spaceD := agregadoSubspaceBox(agrInst, agr, parentDims)

	spaceX, spaceY, spaceZ := 0.0, 0.0, 0.0
	if agrInst.Position != nil {
		if agrInst.Position.XFormula != "" {
			if v, err := evaluatePartFormula(agrInst.Position.XFormula, parentDims); err == nil {
				spaceX = float64(v)
			}
		}
		if agrInst.Position.YFormula != "" {
			if v, err := evaluatePartFormula(agrInst.Position.YFormula, parentDims); err == nil {
				spaceY = float64(v)
			}
		}
		if agrInst.Position.ZFormula != "" {
			if v, err := evaluatePartFormula(agrInst.Position.ZFormula, parentDims); err == nil {
				spaceZ = float64(v)
			}
		}
	}

	quantity := agrInst.Quantity
	if quantity <= 0 {
		quantity = 1
	}
	units := agregadoSubspaceUnits(quantity, spaceW, spaceH, spaceD, spaceX, spaceY, spaceZ, agrInst.LayoutDirection, agrInst.GapMm)
	// #1386: pose formulas that reference the copy variables (i, N) position
	// every unit BY FORMULA at full sub-space size — the layout_direction
	// sub-space split stays off so the two distribution mechanisms never
	// stack. Without i/N the historic split behavior is untouched.
	if formulaUsesCopyIndex(agrInst.Position) {
		units = make([]agregadoUnit, 0, quantity)
		for idx := 0; idx < quantity; idx++ {
			poseDims := parentDims
			poseDims.I = idx
			poseDims.N = quantity
			unit := agregadoUnit{index: idx, w: spaceW, h: spaceH, d: spaceD}
			if agrInst.Position != nil && agrInst.Position.XFormula != "" {
				if v, err := evaluatePartFormula(agrInst.Position.XFormula, poseDims); err == nil {
					unit.x = float64(v)
				}
			}
			if agrInst.Position != nil && agrInst.Position.YFormula != "" {
				if v, err := evaluatePartFormula(agrInst.Position.YFormula, poseDims); err == nil {
					unit.y = float64(v)
				}
			}
			if agrInst.Position != nil && agrInst.Position.ZFormula != "" {
				if v, err := evaluatePartFormula(agrInst.Position.ZFormula, poseDims); err == nil {
					unit.z = float64(v)
				}
			}
			units = append(units, unit)
		}
	}

	boards := []layoutBoard{}
	for _, unit := range units {
		unitDims := LayoutDims{
			WidthMm:  int(math.Round(unit.w)),
			HeightMm: int(math.Round(unit.h)),
			DepthMm:  int(math.Round(unit.d)),
		}
		// #1464: el MISMO id que la vía de assemblies deriva para esta unidad —
		// sellado en cada board para que DoorActors agrupe caja+frente+rieles.
		assemblyInstanceID := agregadoAssemblyInstanceID(agrInst, quantity, unit.index)
		// #442: agregado components follow the same effective-base-mode
		// filtering as the BOM so the visual cannot show a zoclo part the
		// quote excludes.
		// #1493: las reglas de dimensión por variante de esta bahía.
		ruleCtx := agregadoDimensionRuleContext(agr, unit)
		// #1579 PR2: el patrón countRule se expande a N posiciones con las
		// medidas reales de ESTA bahía antes del armado de tableros — el
		// dibujo (hosts) muestra exactamente lo que la cotización compra.
		unitComponents, hasHingePattern := expandHingeCountRuleComponentsForUnit(agr, agrInst, catalog, optionChoices, unit)
		unitBoards, err := expandLayoutInstances(
			filterInstancesForBaseMode(unitComponents, catalog, baseMode),
			catalog, unitDims, fmt.Sprintf("agr-%s-%su%d-", effectiveID, instanceTag, unit.index), baseClearance, optionChoices, opts, ruleCtx)
		if err != nil {
			return nil, err
		}
		// #1721: el pase de agarres reparte las bisagras del patrón sobre el
		// largo FINAL del frente (la gola lo acorta después de esta expansión).
		if hasHingePattern {
			for i := range unitBoards {
				unitBoards[i].hingePattern = slices.ContainsFunc(unitBoards[i].hardware, func(p domain.HardwarePlacement) bool { return p.CountRule != nil })
			}
		}
		for i := range unitBoards {
			unitBoards[i].x += unit.x
			unitBoards[i].y += unit.y
			unitBoards[i].z += unit.z
			unitBoards[i].assemblyInstanceID = assemblyInstanceID
			unitBoards[i].drawerSystemMember = agr.DrawerSystem != nil
		}
		boards = append(boards, unitBoards...)
	}
	return boards, nil
}

type agregadoUnit struct {
	index            int
	x, y, z, w, h, d float64
}

// formulaUsesCopyIndex reports whether any pose formula of the agregado
// instance references the per-unit copy variables (i, N). The formula
// vocabulary is single-letter variables plus operators and digits, so any
// occurrence of those runes is a copy reference (#1386).
func formulaUsesCopyIndex(position *domain.AgregadoPosition) bool {
	if position == nil {
		return false
	}
	return strings.ContainsAny(position.XFormula+position.YFormula+position.ZFormula, "iN")
}

// agregadoSubspaceUnits mirrors TS calculateAgregadoSubspaceUnits.
func agregadoSubspaceUnits(quantity int, w, h, d, x, y, z float64, direction string, gapMm float64) []agregadoUnit {
	n := quantity
	if n < 1 {
		n = 1
	}
	gap := math.Max(0, gapMm)
	units := make([]agregadoUnit, 0, n)

	if direction == "vertical" && n > 1 {
		availableH := math.Max(1, h-(float64(n-1)*gap))
		unitH := availableH / float64(n)
		for i := 0; i < n; i++ {
			units = append(units, agregadoUnit{i, x, y, z + float64(i)*(unitH+gap), w, unitH, d})
		}
		return units
	}
	if direction == "horizontal" && n > 1 {
		availableW := math.Max(1, w-(float64(n-1)*gap))
		unitW := availableW / float64(n)
		for i := 0; i < n; i++ {
			units = append(units, agregadoUnit{i, x + float64(i)*(unitW+gap), y, z, unitW, h, d})
		}
		return units
	}
	for i := 0; i < n; i++ {
		units = append(units, agregadoUnit{i, x, y, z, w, h, d})
	}
	return units
}

// spatialPose is the default pose for a component copy (TS SpatialPose).
type spatialPose struct {
	x, y, z                   float64
	rotateX, rotateY, rotateZ float64
}

// defaultPoseForPlacement mirrors TS spatialPlacement.ts defaultPoseForPlacement.
func defaultPoseForPlacement(placement string, pw, ph, pd, t float64, i, quantity int, boardWidth, boardLength float64) spatialPose {
	zero := spatialPose{}
	switch placement {
	case "base":
		return spatialPose{x: t, y: 0, z: 0, rotateY: 90}
	case "superior":
		return spatialPose{x: t, y: 0, z: math.Max(0, ph-t), rotateY: 90}
	case "lateral_izquierdo":
		x := 0.0
		if quantity > 1 {
			x = float64(i) * math.Max(0, pw-t)
		}
		return spatialPose{x: x, rotateX: 90, rotateY: 180, rotateZ: 90}
	case "lateral_derecho":
		span := math.Max(0, pw-t)
		x := span
		if quantity > 1 {
			x = span - float64(i)*span
		}
		return spatialPose{x: x, rotateX: 90, rotateY: 180, rotateZ: 90}
	case "trasera":
		return spatialPose{x: t, y: 0, z: t, rotateX: 90, rotateY: 180}
	case "frontal":
		return spatialPose{x: t, y: math.Max(0, pd-t), z: t, rotateX: 90, rotateY: 180}
	case "puerta":
		// #1806: the door is CENTERED in the cabinet face, so the reveal is the
		// same on every side whatever the catalog formula leaves (PW-3 → 1.5
		// each, PW-4 → 2 each). It used to sit at a fixed 2 mm: a PW-3 door
		// left 2 on one side and 1 on the other. Mirrors TS.
		x, z := 2.0, 2.0
		if boardWidth < pw {
			x = (pw - boardWidth) / 2
		}
		if boardLength < ph {
			z = (ph - boardLength) / 2
		}
		return spatialPose{x: x, y: pd, z: z, rotateX: 90, rotateY: 180}
	case "frente_cajon":
		return spatialPose{x: 2, y: pd, z: 2, rotateX: 90, rotateY: 180}
	case "interno":
		// Interior panels (shelves, dividers) share the base/superior
		// orientation: the board length spans the cabinet width between the
		// sides (rotateY 90). Owner decision 2026-09-30: an entrepaño is the
		// floor board rotated in height — same X/Y axes, not a depth-spanning
		// cross orientation.
		return spatialPose{x: t, y: t, z: 150 + float64(i)*200, rotateY: 90}
	default: // custom
		return zero
	}
}

// eulerXyzMatrix mirrors TS spatialAnchor.ts eulerXyzMatrix: row-major,
// right-handed, active, composed Rx*Ry*Rz (Three 'XYZ' order).
func eulerXyzMatrix(rx, ry, rz float64) [9]float64 {
	x := rx * math.Pi / 180
	y := ry * math.Pi / 180
	z := rz * math.Pi / 180
	cx, sx := math.Cos(x), math.Sin(x)
	cy, sy := math.Cos(y), math.Sin(y)
	cz, sz := math.Cos(z), math.Sin(z)

	rxM := [9]float64{1, 0, 0, 0, cx, -sx, 0, sx, cx}
	ryM := [9]float64{cy, 0, sy, 0, 1, 0, -sy, 0, cy}
	rzM := [9]float64{cz, -sz, 0, sz, cz, 0, 0, 0, 1}
	return mulMat3(rxM, mulMat3(ryM, rzM))
}

func mulMat3(a, b [9]float64) [9]float64 {
	var c [9]float64
	for r := 0; r < 3; r++ {
		for col := 0; col < 3; col++ {
			c[r*3+col] = a[r*3]*b[col] + a[r*3+1]*b[3+col] + a[r*3+2]*b[6+col]
		}
	}
	return c
}

func mulMatVec3(m [9]float64, v [3]float64) [3]float64 {
	return [3]float64{
		m[0]*v[0] + m[1]*v[1] + m[2]*v[2],
		m[3]*v[0] + m[4]*v[1] + m[5]*v[2],
		m[6]*v[0] + m[7]*v[1] + m[8]*v[2],
	}
}

// boardLocalPose derives the authoritative local→furniture transform of a
// resolved board (#414) plus the workshop AABB, which is DERIVED from that
// transform so both can never drift apart.
//
// Frame decision (the explicit one allowed by the contract): the engine
// authors rotation as Euler XYZ in the render frame (Y-up, three.js) while
// the furniture/workshop frame is X=width, Y=depth, Z=height (Z-up,
// SketchUp). The render→furniture map is the Y/Z swap S (det=−1, a mirror),
// so the faithful image of the engine-local frame is LEFT-handed in the
// furniture frame and cannot be expressed as a rotation — applying it
// verbatim would mirror part geometry in SketchUp. The published local frame
// therefore keeps the extents convention (local X=widthMm, Y=thicknessMm,
// Z=lengthMm) and the board face semantics (+Y toward the front face, +Z
// toward the top face, as in hardwarePlacement.ts anchors) but mirrors local
// +X, making the basis right-handed (det=+1). The mirrored local box
// [0,w]×[0,t]×[0,l] is compensated by shifting the translation one width
// along the engine-local +X image, so the published box occupies exactly the
// same physical region as the legacy AABB.
func boardLocalPose(board *layoutBoard) (lt LayoutLocalTransform, min [3]float64, size [3]float64, err error) {
	m := eulerXyzMatrix(board.rotX, board.rotY, board.rotZ)
	renderMin, _ := boardAABBRender(board)
	// Render position of the local origin (spatialAnchor.ts
	// groupPositionFromMinCorner): (x − ox, z − oy, y − oz).
	groupR := [3]float64{board.x - renderMin[0], board.z - renderMin[1], board.y - renderMin[2]}
	// render (X, Y-up, Z) → furniture (X, Y=depth, Z=height): swap Y/Z.
	origin := [3]float64{groupR[0], groupR[2], groupR[1]}

	// Furniture-frame images of the engine-local axes: columns of S·R.
	imgX := [3]float64{m[0], m[6], m[3]}
	imgY := [3]float64{m[1], m[7], m[4]}
	imgZ := [3]float64{m[2], m[8], m[5]}

	basis := LayoutBasis{
		X: snapUnitVec3(negVec3(imgX)),
		Y: snapUnitVec3(imgY),
		Z: snapUnitVec3(imgZ),
	}
	translation := [3]float64{
		snapMm(origin[0] + imgX[0]*board.widthMm),
		snapMm(origin[1] + imgX[1]*board.widthMm),
		snapMm(origin[2] + imgX[2]*board.widthMm),
	}
	lt = LayoutLocalTransform{TranslationMm: translation, Basis: basis}

	if err := validateLayoutBasis(basis); err != nil {
		return lt, min, size, fmt.Errorf("component %s: %w", board.id, err)
	}

	min, size = aabbFromLocalTransform(lt, [3]float64{board.widthMm, board.thicknessMm, board.lengthMm})
	// The pose (x,y,z) is the workshop min corner by construction (TS
	// spatialAnchor.ts); a derived AABB that disagrees means the transform
	// stopped describing the engine pose — fail loudly instead of publishing
	// contradictory geometry.
	pose := [3]float64{board.x, board.y, board.z}
	for k := 0; k < 3; k++ {
		if math.Abs(min[k]-pose[k]) > 1e-6 {
			return lt, min, size, fmt.Errorf(
				"component %s: derived AABB min %v disagrees with pose %v",
				board.id, min, pose,
			)
		}
	}
	return lt, min, size, nil
}

// aabbFromLocalTransform returns the furniture-frame AABB (min corner +
// size) of the local box [0,width]×[0,thickness]×[0,length] under a
// local→furniture transform.
func aabbFromLocalTransform(lt LayoutLocalTransform, dims [3]float64) (min [3]float64, size [3]float64) {
	cols := [3][3]float64{lt.Basis.X, lt.Basis.Y, lt.Basis.Z}
	for k := 0; k < 3; k++ {
		lo := lt.TranslationMm[k]
		hi := lt.TranslationMm[k]
		for j := 0; j < 3; j++ {
			span := cols[j][k] * dims[j]
			if span < 0 {
				lo += span
			} else {
				hi += span
			}
		}
		min[k] = snapMm(lo)
		size[k] = snapMm(hi - lo)
	}
	return min, size
}

// validateLayoutBasis enforces the published orientation contract: unit,
// orthogonal, right-handed (det=+1). A mirrored/degenerate basis must fail
// loudly — it would place parts flipped or collapsed.
func validateLayoutBasis(b LayoutBasis) error {
	vecs := map[string][3]float64{"basis.x": b.X, "basis.y": b.Y, "basis.z": b.Z}
	for name, v := range vecs {
		if !isFiniteVec3(v) {
			return fmt.Errorf("%s is not finite", name)
		}
		if n := math.Sqrt(dot3(v, v)); math.Abs(n-1) > 1e-6 {
			return fmt.Errorf("%s is not unit (|v|=%.9f)", name, n)
		}
	}
	if d := dot3(b.X, b.Y); math.Abs(d) > 1e-6 {
		return fmt.Errorf("basis.x·basis.y = %.9f, basis is not orthogonal", d)
	}
	if d := dot3(b.X, b.Z); math.Abs(d) > 1e-6 {
		return fmt.Errorf("basis.x·basis.z = %.9f, basis is not orthogonal", d)
	}
	if d := dot3(b.Y, b.Z); math.Abs(d) > 1e-6 {
		return fmt.Errorf("basis.y·basis.z = %.9f, basis is not orthogonal", d)
	}
	if det := dot3(b.X, cross3(b.Y, b.Z)); math.Abs(det-1) > 1e-6 {
		return fmt.Errorf("basis determinant = %.9f, want +1 (right-handed)", det)
	}
	return nil
}

func dot3(a, b [3]float64) float64 {
	return a[0]*b[0] + a[1]*b[1] + a[2]*b[2]
}

func negVec3(v [3]float64) [3]float64 {
	return [3]float64{-v[0], -v[1], -v[2]}
}

func isFiniteVec3(v [3]float64) bool {
	for k := 0; k < 3; k++ {
		if math.IsNaN(v[k]) || math.IsInf(v[k], 0) {
			return false
		}
	}
	return true
}

// snapUnitVec3 kills trig noise from k·90° rotations (cos 90° = 6.1e-17 → 0)
// without perturbing genuinely non-axis entries of authored rotations.
func snapUnitVec3(v [3]float64) [3]float64 {
	snap := func(x float64) float64 {
		if math.Abs(x) < 1e-9 {
			return 0
		}
		if math.Abs(x-1) < 1e-9 {
			return 1
		}
		if math.Abs(x+1) < 1e-9 {
			return -1
		}
		return x
	}
	return [3]float64{snap(v[0]), snap(v[1]), snap(v[2])}
}

// snapMm kills trig noise from 90° rotations (18.00000000000012 → 18) the
// same way spatialAnchor.ts snaps near-zero offsets.
func snapMm(v float64) float64 {
	return math.Round(v*1e6) / 1e6
}

// Default hardware visual constants (TS hardwarePlacement.ts parity).
const (
	defaultHardwareSizeMm       = 96
	defaultHardwareDiameterMm   = 32
	defaultHardwareProjectionMm = 25
)

// HardwareFormulaDims returns the effective hardware dimensions (mm) for the
// HW/HH/HD formula variables (#1453 F1) — TS `resolveHardwareDimensions`
// parity twin, shape-agnostic. Explicit Dimensions win per axis; otherwise
// HW keeps the historical `previewSizeMm ?? 96` while HH/HD fall back to the
// preview scalars and then 0 (= axis not modeled; projection 0 = flush is a
// real value). Drawing chains keep their own visual defaults (32/25).
func HardwareFormulaDims(hw *domain.Hardware) (widthMm, heightMm, depthMm float64) {
	widthMm = positivePtrOr(hw.PreviewSizeMm, defaultHardwareSizeMm)
	heightMm = 0
	if hw.PreviewDiameterMm != nil && *hw.PreviewDiameterMm > 0 {
		heightMm = *hw.PreviewDiameterMm
	}
	depthMm = 0
	if hw.PreviewProjectionMm != nil && *hw.PreviewProjectionMm >= 0 {
		depthMm = *hw.PreviewProjectionMm
	}
	if hw.Dimensions != nil {
		if hw.Dimensions.WidthMm > 0 {
			widthMm = hw.Dimensions.WidthMm
		}
		if hw.Dimensions.HeightMm > 0 {
			heightMm = hw.Dimensions.HeightMm
		}
		if hw.Dimensions.DepthMm > 0 {
			depthMm = hw.Dimensions.DepthMm
		}
	}
	return widthMm, heightMm, depthMm
}

// HardwareDimensionsFromCatalog builds the hardwareId → effective dimensions
// lookup that rigid-member offset formulas consume (#1453 F1).
func HardwareDimensionsFromCatalog(catalog []domain.Hardware) map[string]domain.HardwareDimensions {
	out := make(map[string]domain.HardwareDimensions, len(catalog))
	for i := range catalog {
		hw := &catalog[i]
		w, h, d := HardwareFormulaDims(hw)
		out[hw.ID] = domain.HardwareDimensions{WidthMm: w, HeightMm: h, DepthMm: d}
	}
	return out
}

// panelRefBaseMm returns the panel-side reference base for one face axis
// (#1453 F2) — TS panelRefBaseMm parity twin.
func panelRefBaseMm(ref string, faceDimMm float64) float64 {
	switch ref {
	case "max":
		return faceDimMm
	case "center":
		return faceDimMm / 2
	default:
		return 0
	}
}

// resolveHardwareFacePoint resolves a placement's face-plane MOUNT point
// (#1453 F2): panel-ref base + mm/formula offset − the hwAnchor shift
// (rotated by the placement's z-rotation, exactly like drilling offsets).
// Only the FINAL point clamps into the face, so historical placements (no
// refs, no anchor) resolve byte-identically. The world/preview resolution
// and OffsetMm (the drilling origin, #1322) both flow from these numbers —
// preview and CNC can never disagree.
func resolveHardwareFacePoint(hp domain.HardwarePlacement, hw *domain.Hardware, machining *domain.HardwareMachiningProfile, faceDimX, faceDimY float64, env formulaDims) (float64, float64) {
	x := hp.RelativePosition.XMm
	if hp.RelativePosition.XFormula != "" {
		if v, err := evaluatePartFormula(hp.RelativePosition.XFormula, env); err == nil {
			x = float64(v)
		}
	}
	y := hp.RelativePosition.YMm
	if hp.RelativePosition.YFormula != "" {
		if v, err := evaluatePartFormula(hp.RelativePosition.YFormula, env); err == nil {
			y = float64(v)
		}
	}
	panelX := panelRefBaseMm(hp.RelativePosition.XRef, faceDimX) + x
	panelY := panelRefBaseMm(hp.RelativePosition.YRef, faceDimY) + y

	anchor := strings.TrimSpace(hp.HwAnchor)
	anchorX, anchorY := 0.0, 0.0
	switch {
	case anchor == "center":
		if hw != nil {
			w, h, _ := HardwareFormulaDims(hw)
			anchorX = w / 2
			anchorY = h / 2
		}
	case strings.HasPrefix(anchor, "hole:"):
		opID := strings.TrimPrefix(anchor, "hole:")
		if machining != nil {
		opLoop:
			for _, part := range machining.Parts {
				for _, op := range part.Operations {
					if op.ID == opID {
						anchorX = op.XMm
						anchorY = op.YMm
						break opLoop
					}
				}
			}
		}
	}
	rotZ := 0.0
	if hp.RotationDeg != nil {
		rotZ = hp.RotationDeg.Z
	}
	theta := rotZ * math.Pi / 180
	cos, sin := math.Cos(theta), math.Sin(theta)
	shiftedX := panelX - (anchorX*cos - anchorY*sin)
	shiftedY := panelY - (anchorX*sin + anchorY*cos)
	// Deterministic parity: rotation trig noise (cos 90° ≈ 6e-17) must never
	// leak into the mount point — TS rounds identically.
	round6 := func(v float64) float64 { return math.Round(v*1e6) / 1e6 }
	return round6(clampMm(shiftedX, faceDimX)), round6(clampMm(shiftedY, faceDimY))
}

var validHardwarePreviewShapes = map[string]bool{
	"knob": true, "bar-pull": true, "cup-pull": true, "hinge": true,
	"slide": true, "rail": true, "leg": true,
}

var hardwareFinishPresetColors = map[string]string{
	"chrome":          "#d8dde6",
	"cromo":           "#d8dde6",
	"black-matte":     "#22252a",
	"negro-mate":      "#22252a",
	"bronze":          "#8c6239",
	"bronce":          "#8c6239",
	"brushed":         "#b5bac2",
	"acero-inox":      "#b5bac2",
	"gold":            "#d4af37",
	"laton-cepillado": "#c5a059",
	"blanco-mate":     "#f0f2f5",
}

// agregadoBoardsPlaceKitHardware reports whether any board placement draws the
// commercial kit itself — the kit or one of its children, concrete or resolved
// through the effective option choices. Only then does the assembly emission
// step aside: the boards are already the single drawing source for the kit
// parts. A placement of unrelated hardware (a drilling-only screw, #1487)
// never suppresses the recipe's rigid-member assembly; a role without an
// effective choice (and the id-less authoring error #1147) keeps the
// historical conservative skip.
// kitID llega del llamador: el kit efectivo de ESTA bahía (#1493 — puede ser
// el kit de la variante seleccionada, no el del agregado).
func agregadoBoardsPlaceKitHardware(agr domain.Agregado, catalog domain.Catalog, optionChoices map[string]string, kitID string) bool {
	kitID = strings.TrimSpace(kitID)
	kitHardware := make(map[string]bool)
	if kitID != "" {
		kitHardware[kitID] = true
		for _, hw := range catalog.Hardware {
			if hw.Active && hw.KitHardwareID != nil && *hw.KitHardwareID == kitID {
				kitHardware[hw.ID] = true
			}
		}
	}
	for _, ci := range agr.Components {
		if ci.Overrides == nil {
			continue
		}
		for _, p := range ci.Overrides.HardwarePlacements {
			if id := strings.TrimSpace(p.HardwareID); id != "" {
				if kitHardware[id] {
					return true
				}
				continue
			}
			role := strings.TrimSpace(p.OptionRole)
			if role == "" {
				return true
			}
			if effective := strings.TrimSpace(optionChoices[role]); effective == "" {
				return true
			} else if kitHardware[effective] {
				return true
			}
		}
	}
	return false
}

// resolveKitPartActorMembership resolves the actorMembership ("body", "actor:door", "actor:drawer")
// for a child hardware part belonging to a commercial kit (#1435).
func resolveKitPartActorMembership(child domain.Hardware, kitHw domain.Hardware, board *layoutBoard, catalog domain.Catalog) string {
	// 1. Check agregados linked to this kit first
	for _, agr := range catalog.Agregados {
		if agr.CommercialKitHardwareID != nil && *agr.CommercialKitHardwareID == kitHw.ID {
			for _, rm := range agr.RigidMembers {
				if rm.Source.Fixed != nil && rm.Source.Fixed.HardwareID == child.ID && strings.TrimSpace(rm.ActorMembership) != "" {
					return strings.TrimSpace(rm.ActorMembership)
				}
			}
		}
	}
	// 2. Check any agregado in the catalog referencing this child hardware in its recipe
	for _, agr := range catalog.Agregados {
		for _, rm := range agr.RigidMembers {
			if rm.Source.Fixed != nil && rm.Source.Fixed.HardwareID == child.ID && strings.TrimSpace(rm.ActorMembership) != "" {
				return strings.TrimSpace(rm.ActorMembership)
			}
		}
	}
	// 3. Check child.DesignParts
	for _, dp := range child.DesignParts {
		if strings.TrimSpace(dp.ActorMembership) != "" {
			return strings.TrimSpace(dp.ActorMembership)
		}
	}
	// 4. Infer from code/name conventions for wizard-generated kit parts
	upperCode := strings.ToUpper(child.Code)
	lowerName := strings.ToLower(child.Name)
	if strings.Contains(upperCode, "-COPA") || strings.Contains(upperCode, "-FIJ") ||
		strings.Contains(lowerName, "fija") || strings.Contains(lowerName, "mueble") {
		return "body"
	}
	if strings.Contains(upperCode, "-BRAZO") || strings.Contains(upperCode, "-MOV") ||
		strings.Contains(lowerName, "móvil") || strings.Contains(lowerName, "movil") ||
		strings.Contains(lowerName, "puerta") || strings.Contains(lowerName, "cajón") || strings.Contains(lowerName, "cajon") {
		if board != nil && board.placement == string(domain.PlacementFrenteCajon) {
			return "actor:drawer"
		}
		return "actor:door"
	}
	if board != nil && board.placement == string(domain.PlacementFrenteCajon) {
		return "actor:drawer"
	}
	if board != nil && (board.placement == string(domain.PlacementPuerta) || hasFrontRole(board.optionRole)) {
		return "actor:door"
	}
	return ""
}

// kitChildPlacement is the position the workshop DECLARED for one kit child
// (#1702). X offsets are positive INTO the cabinet; y/z are depth/height
// deltas in the furniture frame. No hidden defaults: 0 = no displacement.
type kitChildPlacement struct {
	ref     domain.AssemblyAxisRef
	x, y, z float64
	asset   *domain.HardwareVisualAssetBinding
	ok      bool
}

// kitChildDeclaration reads the declaration of a kit child. On a door the
// per-side piece (Hardware.Pieces) of the HINGE side rules — same authority
// order as assembly members, where the piece wins over the `pos:` label. A
// side without offsetMm declares no position, so the label still applies.
func kitChildDeclaration(hw domain.Hardware, hinged bool, hingeAtMax bool) kitChildPlacement {
	var decl kitChildPlacement
	decl.ref, decl.x, decl.y, decl.z, decl.ok = parseKitPartPlacementLabelGo(kitPartPlacementLabel(hw))
	if !hinged {
		return decl
	}
	anchor, ref := domain.MemberHandLeft, domain.AxisRefMin
	if hingeAtMax {
		anchor, ref = domain.MemberHandRight, domain.AxisRefMax
	}
	piece, found := domain.HardwarePieceByAnchor(hw.Pieces, anchor)
	if !found {
		if piece, found = domain.HardwarePieceByAnchor(hw.Pieces, domain.MemberHandCenter); !found {
			return decl
		}
		ref = domain.AxisRefCenter
	}
	if piece.OffsetMm != nil {
		decl = kitChildPlacement{ref: ref, x: piece.OffsetMm.X, y: piece.OffsetMm.Y, z: piece.OffsetMm.Z, ok: true}
	}
	decl.asset = piece.Asset
	return decl
}

// boundHardware returns the row with the model of the declared side, falling
// back to the global visualAsset (AttachHardwareAssetsToMembers parity).
func (d kitChildPlacement) boundHardware(hw domain.Hardware) domain.Hardware {
	if d.asset != nil {
		hw.VisualAsset = d.asset
	}
	return hw
}

// furnitureDeltaX is the declared X offset in the furniture frame: positive
// moves away from the reference panel, into the cabinet.
func (d kitChildPlacement) furnitureDeltaX(hingeAtMax bool) float64 {
	if !d.ok {
		return 0
	}
	if d.ref == domain.AxisRefMax || (d.ref == domain.AxisRefHinge && hingeAtMax) {
		return -d.x
	}
	return d.x
}

// kitChildMountXMm is the board-local X of the placement's mount point.
func kitChildMountXMm(board *layoutBoard, hp domain.HardwarePlacement, hw domain.Hardware) float64 {
	if hp.RelativePosition.XFormula == "" {
		return hp.RelativePosition.XMm
	}
	w := math.Max(board.widthMm, 0)
	t := math.Max(board.thicknessMm, 0)
	l := math.Max(board.lengthMm, 0)
	hwW, hwH, hwD := HardwareFormulaDims(&hw)
	v, err := evaluatePartFormula(hp.RelativePosition.XFormula, formulaDims{
		W: int(math.Round(w)), H: int(math.Round(l)), D: int(math.Round(l)),
		PW: int(math.Round(w)), PH: int(math.Round(l)), PD: int(math.Round(l)),
		T:  int(math.Round(t)),
		HW: int(math.Round(hwW)), HH: int(math.Round(hwH)), HD: int(math.Round(hwD)),
	})
	if err != nil {
		return hp.RelativePosition.XMm
	}
	return float64(v)
}

// kitChildHingeAtMax tells whether the door hinges on the furniture-max
// (right) side: the door frame is flipped, so a mount on the board-local min
// half sits there (#1592).
func kitChildHingeAtMax(board *layoutBoard, hp domain.HardwarePlacement, hw domain.Hardware) bool {
	return kitChildMountXMm(board, hp, hw) <= math.Max(board.widthMm, 0)/2
}

// applyKitPieceDeltas (#1702) shifts a kit child by its declared offsets, in
// furniture frame, after the resolve. A FIXED child already took its X from
// the declared panel, so only depth/height ride here. A child that moves with
// the door has no panel to sit on: its mount point on the door is the
// reference, and x/y/z shift the closed pose from there (0/0/0 — what the
// editor seeds — keeps it in place). OffsetMm keeps the authored placement.
func applyKitPieceDeltas(board *layoutBoard, resolved *LayoutHardware, decl kitChildPlacement, actor string, hinged bool, hingeAtMax bool) {
	if !decl.ok || (actor != "body" && !hinged) {
		return
	}
	delta := [3]float64{0, decl.y, decl.z}
	if actor != "body" {
		delta[0] = decl.furnitureDeltaX(hingeAtMax)
	}
	for axis, d := range delta {
		if d != 0 {
			resolved.Transform.TranslationMm[axis] += d
			resolved.LocalTransform.TranslationMm[axis] += d
		}
	}
	// The same shift in the board frame: workshop → render (swap Y/Z), then
	// the inverse of the board's rotation (TS kitPieceWorkshopDeltaToBoardLocal).
	m := eulerXyzMatrix(board.rotX, board.rotY, board.rotZ)
	r := [3]float64{delta[0], delta[2], delta[1]}
	for k := 0; k < 3; k++ {
		resolved.boardMount.positionMm[k] = snapMm(resolved.boardMount.positionMm[k] + m[k]*r[0] + m[k+3]*r[1] + m[k+6]*r[2])
	}
}

// resolveHardwareOrKitToWorld resolves a board HardwarePlacement into one or more
// LayoutHardware entries. When the referenced hardware is a commercial Kit that has
// active child hardware parts (child.KitHardwareID == hw.ID), each child part is
// materialized at the placement anchor with its own 3D visual asset, preview geometry,
// finish color, and actorMembership ("body" vs "actor:door"). The primary entry keeps
// placementID and hw.ID with placementKind="manual" so normalized authoring snapshots
// and coherence checks remain 1:1, while additional kit parts are emitted as "derived".
func resolveHardwareOrKitToWorld(board *layoutBoard, hp domain.HardwarePlacement, catalog domain.Catalog, sideThicknessMm float64, furnitureWidthMm float64, placementID string,
	placementKind ...string,
) []LayoutHardware {
	hw, ok := findHardware(catalog, hp.HardwareID)
	if !ok || !hw.Active {
		return nil
	}

	var children []domain.Hardware
	for _, candidate := range catalog.Hardware {
		if candidate.Active && candidate.KitHardwareID != nil && *candidate.KitHardwareID == hw.ID {
			children = append(children, candidate)
		}
	}

	if len(children) > 0 {
		type childWithActor struct {
			hw    domain.Hardware
			actor string
		}
		items := make([]childWithActor, 0, len(children))
		for _, c := range children {
			items = append(items, childWithActor{
				hw:    c,
				actor: resolveKitPartActorMembership(c, hw, board, catalog),
			})
		}
		// Sort moving actor parts first so the primary manual placement moves with
		// the host door/drawer, and fixed ("body") parts follow as derived placements.
		sort.SliceStable(items, func(i, j int) bool {
			iBody := items[i].actor == "body"
			jBody := items[j].actor == "body"
			if iBody != jBody {
				return !iBody
			}
			if items[i].hw.Code != items[j].hw.Code {
				return items[i].hw.Code < items[j].hw.Code
			}
			return items[i].hw.ID < items[j].hw.ID
		})

		var out []LayoutHardware
		for _, item := range items {
			childHp := hp
			childHp.HardwareID = item.hw.ID
			onDoor := board != nil && (board.placement == string(domain.PlacementPuerta) || hasFrontRole(board.optionRole))
			hingeAtMax := onDoor && kitChildHingeAtMax(board, childHp, item.hw)
			// A drawer front shares the FRENTE role but has no hinge side: only
			// the label applies there, as before.
			hinged := onDoor && board.placement != string(domain.PlacementFrenteCajon)
			decl := kitChildDeclaration(item.hw, hinged, hingeAtMax)
			if item.actor == "body" && onDoor {
				tSide := sideThicknessMm
				if tSide <= 0 {
					tSide = math.Max(board.thicknessMm, 0)
				}
				w := math.Max(board.widthMm, 0)
				xMm := kitChildMountXMm(board, childHp, item.hw)
				// #1592: the fixed plate mounts ON the hinge-side panel's
				// inner face — furniture x = W − tSide when the placement
				// sits on the door's furniture-max half, tSide on the min
				// half (the existing w/2 branch already detects the side in
				// the flipped local frame). The historic ±sideThickness
				// local shift moved the plate AWAY from the panel (inward
				// into the cabinet), leaving it floating off the face.
				// #1702: when the workshop DECLARED the side for this piece
				// (the web piece's pos: label anchor min/max), the declared
				// side rules the reference and the offset rides from it —
				// the formula-half heuristic only applies to pieces without
				// a declaration.
				hingePanelX := tSide
				if hingeAtMax {
					hingePanelX = furnitureWidthMm - tSide
				}
				targetFurnitureX := hingePanelX
				switch {
				case !decl.ok || decl.ref == domain.AxisRefHinge:
					// #1715: `hinge` derives the panel from the placement itself,
					// like a piece without declaration (a kit serves both hands).
				case decl.ref == domain.AxisRefMin:
					targetFurnitureX = tSide
				case decl.ref == domain.AxisRefMax:
					targetFurnitureX = furnitureWidthMm - tSide
				case decl.ref == domain.AxisRefCenter:
					targetFurnitureX = board.x + w - xMm
				}
				// The board-local X runs OPPOSITE the furniture X on this door
				// frame.
				xMm = board.x + w - (targetFurnitureX + decl.furnitureDeltaX(hingeAtMax))
				childHp.RelativePosition.XMm = xMm
				childHp.RelativePosition.XFormula = ""
			}
			if len(out) == 0 {
				resolved, ok := resolveHardwareRowToWorld(board, childHp, decl.boundHardware(item.hw), placementID, placementKind...)
				if !ok {
					continue
				}
				// Preserve the kit's catalog HardwareID on the primary manual placement
				// so AuthoringResolvedCoherence and round-trip mutation requests match
				// the normalized snapshot's catalogHardwareId.
				resolved.HardwareID = hw.ID
				resolved.ActorMembership = item.actor
				applyKitPieceDeltas(board, &resolved, decl, item.actor, hinged, hingeAtMax)
				out = append(out, resolved)
			} else {
				partPlacementID := fmt.Sprintf("%s-part-%d", placementID, len(out))
				resolved, ok := resolveHardwareRowToWorld(board, childHp, decl.boundHardware(item.hw), partPlacementID, HardwarePlacementKindDerived)
				if !ok {
					continue
				}
				resolved.ActorMembership = item.actor
				applyKitPieceDeltas(board, &resolved, decl, item.actor, hinged, hingeAtMax)
				out = append(out, resolved)
			}
		}
		if len(out) > 0 {
			return out
		}
	}

	resolved, ok := resolveHardwareToWorld(board, hp, catalog, placementID, placementKind...)
	if !ok {
		return nil
	}
	return []LayoutHardware{resolved}
}

// resolveHardwareToWorld resolves one hardware placement from board-local face
// coordinates to a world-space box. Returns ok=false for cost-only hardware
// (no valid preview shape) — mirrors TS resolveHardwarePlacement.
func resolveHardwareToWorld(board *layoutBoard, hp domain.HardwarePlacement, catalog domain.Catalog, placementID string,
	placementKind ...string,
) (LayoutHardware, bool) {
	hw, ok := findHardware(catalog, hp.HardwareID)
	if !ok || !hw.Active {
		return LayoutHardware{}, false
	}
	return resolveHardwareRowToWorld(board, hp, hw, placementID, placementKind...)
}

// resolveHardwareRowToWorld is resolveHardwareToWorld for an already resolved
// catalog row (a kit child may carry its hinge-side model, #1702).
func resolveHardwareRowToWorld(board *layoutBoard, hp domain.HardwarePlacement, hw domain.Hardware, placementID string,
	placementKind ...string,
) (LayoutHardware, bool) {
	shape := ""
	if hw.PreviewShape != nil && validHardwarePreviewShapes[*hw.PreviewShape] {
		shape = *hw.PreviewShape
	}
	hasVisualAsset := hw.VisualAsset != nil && hw.VisualAsset.AssetID != ""
	if shape == "" && !hasVisualAsset {
		return LayoutHardware{}, false
	}
	if shape == "" && hasVisualAsset {
		shape = "custom"
	}

	w := math.Max(board.widthMm, 0)
	t := math.Max(board.thicknessMm, 0)
	l := math.Max(board.lengthMm, 0)

	formulaW, formulaH, formulaD := HardwareFormulaDims(&hw)
	// Drawing chains (#1453 F1): explicit dimensions win, then the legacy
	// preview scalars with their visual defaults — rows without dimensions
	// stay byte-identical with the previous behavior.
	size := formulaW
	diameter := positivePtrOr(hw.PreviewDiameterMm, defaultHardwareDiameterMm)
	if hw.Dimensions != nil && hw.Dimensions.HeightMm > 0 {
		diameter = hw.Dimensions.HeightMm
	}
	projection := positivePtrOr(hw.PreviewProjectionMm, defaultHardwareProjectionMm)
	if hw.Dimensions != nil && hw.Dimensions.DepthMm > 0 {
		projection = hw.Dimensions.DepthMm
	}

	// Face-plane offsets (mm or formula; formulas see the board env, TS parity).
	boardEnv := formulaDims{
		W: int(math.Round(w)), H: int(math.Round(l)), D: int(math.Round(l)),
		PW: int(math.Round(w)), PH: int(math.Round(l)), PD: int(math.Round(l)),
		T:  int(math.Round(t)),
		HW: int(math.Round(formulaW)), HH: int(math.Round(formulaH)), HD: int(math.Round(formulaD)),
	}
	// Face-plane mount point (#1453 F2): panel refs + formula offsets − the
	// hwAnchor shift, clamped into the face. The per-face switch below maps
	// the point onto the board-local frame.
	var faceDimX, faceDimY float64
	switch hp.AnchorFace {
	case "left", "right":
		faceDimX, faceDimY = t, l
	case "top", "bottom":
		faceDimX, faceDimY = w, t
	default: // front|back
		faceDimX, faceDimY = w, l
	}
	machiningProfile := hp.DerivedMachining
	if machiningProfile == nil {
		machiningProfile = hw.Machining
	}
	xMm, yMm := resolveHardwareFacePoint(hp, &hw, machiningProfile, faceDimX, faceDimY, boardEnv)

	var local [3]float64
	var normal [3]float64
	switch hp.AnchorFace {
	case "front":
		local = [3]float64{xMm, t, yMm}
		normal = [3]float64{0, 1, 0}
	case "back":
		local = [3]float64{xMm, 0, yMm}
		normal = [3]float64{0, -1, 0}
	case "left":
		local = [3]float64{0, xMm, yMm}
		normal = [3]float64{-1, 0, 0}
	case "right":
		local = [3]float64{w, xMm, yMm}
		normal = [3]float64{1, 0, 0}
	case "top":
		local = [3]float64{xMm, yMm, l}
		normal = [3]float64{0, 0, 1}
	case "bottom":
		local = [3]float64{xMm, yMm, 0}
		normal = [3]float64{0, 0, -1}
	default:
		return LayoutHardware{}, false
	}

	// Board-local → world: rotate by the board Euler in the render frame, add
	// the group position, then map render → workshop (swap Y/Z).
	m := eulerXyzMatrix(board.rotX, board.rotY, board.rotZ)
	renderOffset := mulMatVec3(m, local)
	// Group render position (spatialAnchor.ts): (x − ox, z − oy, y − oz).
	aabbMinR, aabbSizeR := boardAABBRender(board)
	group := [3]float64{board.x - aabbMinR[0], board.z - aabbMinR[1], board.y - aabbMinR[2]}
	_ = aabbSizeR

	faceRender := [3]float64{
		group[0] + renderOffset[0],
		group[1] + renderOffset[1],
		group[2] + renderOffset[2],
	}

	// Box in-plane extents by shape (knob: square; pulls: bar along size).
	extentU := size
	extentV := diameter
	if shape == "knob" {
		extentU = diameter
		extentV = diameter
	}

	// Mounted interface frame with Web parity (F6, #668): the web renderer
	// (HardwareMesh.tsx) mounts each placement as R_euler(rotationDeg) ·
	// Q_normal where Q_normal is the shortest arc +Y→face normal, both in the
	// board-local frame; the canonical hardware space (mount_frame.rb) is
	// +X longitudinal, +Z outward normal. So the longitudinal axis is R·Q·+X
	// (the bar-pull grip) and the outward mount normal is R·Q·+Y.
	var rotXDeg, rotYDeg, rotZDeg float64
	if hp.RotationDeg != nil {
		rotXDeg, rotYDeg, rotZDeg = hp.RotationDeg.X, hp.RotationDeg.Y, hp.RotationDeg.Z
	}
	mountLocal := mulMat3(eulerXyzMatrix(rotXDeg, rotYDeg, rotZDeg), rotateYToNormalMatrix(normal))
	longRender := mulMatVec3(m, columnVec3(mountLocal, 0))
	outRender := mulMatVec3(m, columnVec3(mountLocal, 1))

	// Complete mounted rigid frame in render space. HardwareMesh applies the
	// authored Euler before the +Y→normal quaternion, so the preview/proxy box
	// must use the same rotated longitudinal, in-plane and outward axes. The
	// face point itself remains the mount point; only the standoff/projection
	// volume follows the rotated outward axis, matching the Web child group.
	u := longRender
	outAxisRender := outRender
	v := cross3(outAxisRender, u)

	centerRender := [3]float64{
		faceRender[0] + outAxisRender[0]*projection/2,
		faceRender[1] + outAxisRender[1]*projection/2,
		faceRender[2] + outAxisRender[2]*projection/2,
	}

	// AABB of the oriented box (8 corners in render space) → workshop.
	minR := [3]float64{math.Inf(1), math.Inf(1), math.Inf(1)}
	maxR := [3]float64{math.Inf(-1), math.Inf(-1), math.Inf(-1)}
	hu, hv, hn := extentU/2, extentV/2, projection/2
	for _, su := range [2]float64{-hu, hu} {
		for _, sv := range [2]float64{-hv, hv} {
			for _, sn := range [2]float64{-hn, hn} {
				p := [3]float64{
					centerRender[0] + u[0]*su + v[0]*sv + outAxisRender[0]*sn,
					centerRender[1] + u[1]*su + v[1]*sv + outAxisRender[1]*sn,
					centerRender[2] + u[2]*su + v[2]*sv + outAxisRender[2]*sn,
				}
				for k := 0; k < 3; k++ {
					if p[k] < minR[k] {
						minR[k] = p[k]
					}
					if p[k] > maxR[k] {
						maxR[k] = p[k]
					}
				}
			}
		}
	}

	boxMin := [3]float64{snapMm(minR[0]), snapMm(minR[2]), snapMm(minR[1])} // render → workshop (swap Y/Z)
	boxMax := [3]float64{snapMm(maxR[0]), snapMm(maxR[2]), snapMm(maxR[1])}
	dims := [3]float64{boxMax[0] - boxMin[0], boxMax[1] - boxMin[1], boxMax[2] - boxMin[2]}
	for k := 0; k < 3; k++ {
		if dims[k] < 1 {
			dims[k] = 1
		}
	}

	color := "#9aa0a6"
	if hw.PreviewColor != nil && *hw.PreviewColor != "" {
		color = normalizeHexColor(*hw.PreviewColor)
	} else if len(hw.PartFinishes) > 0 {
		for _, roleKey := range []string{"body", "base", "grip"} {
			if presetID, ok := hw.PartFinishes[roleKey]; ok {
				if hex, found := hardwareFinishPresetColors[strings.ToLower(strings.TrimSpace(presetID))]; found {
					color = hex
					break
				}
			}
		}
	} else if len(hw.DesignParts) > 0 {
		for _, dp := range hw.DesignParts {
			if hex, found := hardwareFinishPresetColors[strings.ToLower(strings.TrimSpace(dp.FinishKey))]; found {
				color = hex
				break
			}
		}
	}

	actorMembership := ""
	if len(hw.DesignParts) == 1 && strings.TrimSpace(hw.DesignParts[0].ActorMembership) != "" {
		actorMembership = strings.TrimSpace(hw.DesignParts[0].ActorMembership)
	}

	// Authoritative hardware mounting frame in furniture space:
	faceFurniture := [3]float64{snapMm(faceRender[0]), snapMm(faceRender[2]), snapMm(faceRender[1])}
	// Workshop axes of the mounted interface: X longitudinal (grip), Z the
	// outward mount normal (rotated with the placement), Y = Z×X keeps the
	// basis right-handed (det +1) in the furniture frame.
	longFurn := snapUnitVec3([3]float64{longRender[0], longRender[2], longRender[1]})
	outFurn := snapUnitVec3([3]float64{outRender[0], outRender[2], outRender[1]})
	inPlaneFurn := snapUnitVec3(cross3(outFurn, longFurn))
	hwBasis := LayoutBasis{
		X: longFurn,
		Y: inPlaneFurn,
		Z: outFurn,
	}
	hwLocalTransform := LayoutLocalTransform{
		TranslationMm: faceFurniture,
		Basis:         hwBasis,
	}

	var assetID, assetRevisionID, sha256, rep, valState, prepState string
	var expectedBytes int64
	var mountFrame *domain.HardwareMountFrame
	if hw.VisualAsset != nil {
		assetID = hw.VisualAsset.AssetID
		assetRevisionID = hw.VisualAsset.AssetRevisionID
		sha256 = hw.VisualAsset.SHA256
		rep = string(hw.VisualAsset.Representation)
		valState = string(hw.VisualAsset.ValidationState)
		expectedBytes = hw.VisualAsset.SizeBytes
		prepState = string(hw.VisualAsset.PreparationState)
		mountFrame = hw.VisualAsset.MountFrame
	}

	// Provenance (#350): manual for authored component-instance
	// placements; derived for engine-generated ones (#1274 opening
	// members). Variadic keeps the historical call sites manual.
	kind := HardwarePlacementKindManual
	if len(placementKind) > 0 && placementKind[0] != "" {
		kind = placementKind[0]
	}
	scale := 1.0
	if hp.Scale != nil && !math.IsNaN(*hp.Scale) && !math.IsInf(*hp.Scale, 0) {
		scale = *hp.Scale
	}
	return LayoutHardware{
		boardMount: hardwareBoardMount{
			hardwareID:  hw.ID,
			drawable:    shape != "custom",
			positionMm:  [3]float64{snapMm(local[0]), snapMm(local[1]), snapMm(local[2])},
			normal:      normal,
			rotationDeg: [3]float64{rotXDeg, rotYDeg, rotZDeg},
			scale:       scale,
		},
		PlacementID:             placementID,
		HardwareID:              hw.ID,
		Name:                    hw.Name,
		Shape:                   shape,
		SizeMm:                  size,
		DiameterMm:              diameter,
		ProjectionMm:            projection,
		ColorHex:                color,
		HostComponentInstanceID: board.id,
		OffsetMm:                []float64{xMm, yMm},
		AnchorFace:              hp.AnchorFace,
		PlacementKind:           kind,
		OptionRole:              strings.TrimSpace(hp.OptionRole),
		ActorMembership:         actorMembership,
		Transform:               LayoutTransform{TranslationMm: boxMin},
		DimensionsMm:            dims,
		LocalTransform:          hwLocalTransform,
		AssetID:                 assetID,
		AssetRevisionID:         assetRevisionID,
		SHA256:                  sha256,
		ExpectedBytes:           expectedBytes,
		Representation:          rep,
		ValidationState:         valState,
		PreparationState:        prepState,
		MountFrame:              mountFrame,
	}, true
}

// boardAABBRender returns the render-frame min corner and size of the rotated
// local box when the local origin sits at the render origin.
func boardAABBRender(board *layoutBoard) (min [3]float64, size [3]float64) {
	m := eulerXyzMatrix(board.rotX, board.rotY, board.rotZ)
	min = [3]float64{math.Inf(1), math.Inf(1), math.Inf(1)}
	max := [3]float64{math.Inf(-1), math.Inf(-1), math.Inf(-1)}
	for _, aw := range [2]float64{0, board.widthMm} {
		for _, at := range [2]float64{0, board.thicknessMm} {
			for _, al := range [2]float64{0, board.lengthMm} {
				p := mulMatVec3(m, [3]float64{aw, at, al})
				for k := 0; k < 3; k++ {
					if p[k] < min[k] {
						min[k] = p[k]
					}
					if p[k] > max[k] {
						max[k] = p[k]
					}
				}
			}
		}
	}
	return min, [3]float64{max[0] - min[0], max[1] - min[1], max[2] - min[2]}
}

// columnVec3 returns the i-th column of a 3x3 row-major matrix.
func columnVec3(m [9]float64, i int) [3]float64 {
	return [3]float64{m[i], m[3+i], m[6+i]}
}

// rotateYToNormalMatrix mirrors TS normalOrientationQuaternion
// (HardwareMesh.tsx): the shortest-arc rotation taking +Y onto the unit face
// normal n, as a 3x3 matrix. Identity for +Y; 180° about X for −Y; otherwise
// the rotation axis is +Y × n = (n.z, 0, −n.x).
func rotateYToNormalMatrix(n [3]float64) [9]float64 {
	dot := n[1]
	if dot >= 1-1e-9 {
		return [9]float64{1, 0, 0, 0, 1, 0, 0, 0, 1}
	}
	if dot <= -1+1e-9 {
		// 180° about X maps +Y onto −Y.
		return [9]float64{1, 0, 0, 0, -1, 0, 0, 0, -1}
	}
	ax, ay, az := n[2], 0.0, -n[0]
	axisLen := math.Sqrt(ax*ax + ay*ay + az*az)
	if axisLen < 1e-9 {
		return [9]float64{1, 0, 0, 0, 1, 0, 0, 0, 1}
	}
	sinHalf := math.Sqrt((1 - dot) / 2)
	cosHalf := math.Sqrt((1 + dot) / 2)
	x := (ax / axisLen) * sinHalf
	y := (ay / axisLen) * sinHalf
	z := (az / axisLen) * sinHalf
	w := cosHalf
	return [9]float64{
		1 - 2*(y*y+z*z), 2 * (x*y - w*z), 2 * (x*z + w*y),
		2 * (x*y + w*z), 1 - 2*(x*x+z*z), 2 * (y*z - w*x),
		2 * (x*z - w*y), 2 * (y*z + w*x), 1 - 2*(x*x+y*y),
	}
}

func cross3(a, b [3]float64) [3]float64 {
	return [3]float64{a[1]*b[2] - a[2]*b[1], a[2]*b[0] - a[0]*b[2], a[0]*b[1] - a[1]*b[0]}
}

func positiveOr(v float64, fallback float64) float64 {
	if v > 0 && !math.IsNaN(v) && !math.IsInf(v, 0) {
		return v
	}
	return fallback
}

func positivePtrOr(v *float64, fallback float64) float64 {
	if v == nil {
		return fallback
	}
	return positiveOr(*v, fallback)
}

func clampMm(v, max float64) float64 {
	if math.IsNaN(v) {
		return 0
	}
	if v < 0 {
		return 0
	}
	if v > max {
		return max
	}
	return v
}

// normalizeHexColor accepts #RGB/#RRGGBB and returns #RRGGBB (lowercase
// tolerated); anything else is returned as-is for the client to fall back.
func normalizeHexColor(s string) string {
	s = strings.TrimSpace(s)
	if len(s) == 4 && strings.HasPrefix(s, "#") {
		return fmt.Sprintf("#%c%c%c%c%c%c", s[1], s[1], s[2], s[2], s[3], s[3])
	}
	return s
}

// colorForOptionRole mirrors the web 3D preview palette
// (packages/ui/src/preview3d/boardPartVisual.ts ROLE_COLORS) so the SketchUp
// preview matches what the workshop sees in the React app.
func colorForOptionRole(role string) string {
	r := strings.ToUpper(strings.TrimSpace(role))
	switch {
	case strings.Contains(r, "FRENTE"), strings.Contains(r, "PUERTA"):
		return "#c4a574"
	case strings.Contains(r, "FONDO"), strings.Contains(r, "TRASERA"):
		return "#8b7355"
	case strings.Contains(r, "INTERIOR"):
		return "#d4c4a8"
	case strings.Contains(r, "EDGE"):
		return "#a09070"
	default:
		return "#c8b89a"
	}
}

// roundLayoutLengthMm publishes the board length at the A3 precision (half
// millimetre, #1529), absorbing float noise; whole-millimetre boards publish
// exactly as before.
func roundLayoutLengthMm(lengthMm float64) float64 {
	return math.Round(lengthMm*2) / 2
}
