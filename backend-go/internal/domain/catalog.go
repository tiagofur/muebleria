package domain

import (
	"encoding/json"
	"fmt"
	"math"
	"time"
)

// Contrato: catálogo comercial — unidades de herraje, clientes, tableros,
// cantos, herrajes con mecanizado, option groups, BoardPart/HardwareLine y
// el agregado Catalog.
type HardwareUnit string

const (
	UnitPiece HardwareUnit = "piece"
	UnitSet   HardwareUnit = "set"
	UnitMeter HardwareUnit = "meter"
)

type Customer struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Email   string `json:"email,omitempty"`
	Phone   string `json:"phone,omitempty"`
	Address string `json:"address,omitempty"`
	Notes   string `json:"notes,omitempty"`
	Active  bool   `json:"active"`
	// OwnerUserID is the portfolio owner (F034 / OWN-*). Vendedor-scoped lists use this.
	OwnerUserID string    `json:"owner_user_id,omitempty"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
	// Version is server-owned optimistic-concurrency state (#443/#448):
	// writes carry the expected version as If-Match and the server bumps it.
	Version int64 `json:"version"`
}

type MaterialBoard struct {
	ID           string `json:"id"`
	Code         string `json:"code"`
	Name         string `json:"name"`
	Manufacturer string `json:"manufacturer"`
	// CategoryID links the board into the MaterialCategory tree (F142 subgrupos).
	CategoryID   string  `json:"category_id,omitempty"`
	WidthMm      int     `json:"width_mm"`
	LengthMm     int     `json:"length_mm"`
	ThicknessMm  int     `json:"thickness_mm"`
	GrainDefault bool    `json:"grain_default"`
	BoardPrice   float64 `json:"board_price"`
	WastePercent float64 `json:"waste_percent"`
	CostPerM2    float64 `json:"cost_per_m2"`
	// DefaultEdgeBandID links the default edge band by id (never by name).
	DefaultEdgeBandID string `json:"default_edge_band_id,omitempty"`
	// ImageURL is a relative media path (e.g. /api/media/xxx.webp), never base64.
	ImageURL string `json:"image_url,omitempty"`
	// PreviewColor is #RRGGBB for 3D / color-only client preview.
	PreviewColor string `json:"preview_color,omitempty"`
	// PreviewTextureURL optional relative media path for textured 3D (color mode ignores it).
	PreviewTextureURL string `json:"preview_texture_url,omitempty"`
	// PreviewTextureTileWidthMm is the real-world mm of one texture image across
	// board width (U). 0 = use client default tile.
	PreviewTextureTileWidthMm float64 `json:"preview_texture_tile_width_mm,omitempty"`
	// PreviewTextureTileLengthMm is the real-world mm of one texture image along
	// grain / board length (V). 0 = use client default tile.
	PreviewTextureTileLengthMm float64   `json:"preview_texture_tile_length_mm,omitempty"`
	PreviewRoughness           *float64  `json:"preview_roughness,omitempty"`
	PreviewMetalness           *float64  `json:"preview_metalness,omitempty"`
	PreviewClearcoat           *float64  `json:"preview_clearcoat,omitempty"`
	Notes                      string    `json:"notes,omitempty"`
	Active                     bool      `json:"active"`
	CreatedAt                  time.Time `json:"created_at"`
	UpdatedAt                  time.Time `json:"updated_at"`
	// Version is server-owned optimistic-concurrency state (#443/#448):
	// writes carry the expected version as If-Match and the server bumps it.
	Version int64 `json:"version"`
}

// UnmarshalJSON implements custom JSON unmarshaling for MaterialBoard to support
// both camelCase (contracts, TS client wire) and snake_case (internal Go/DB).
func (m *MaterialBoard) UnmarshalJSON(data []byte) error {
	type Alias MaterialBoard
	aux := struct {
		*Alias
		ThicknessMmCamel *int `json:"thicknessMm"`
		WidthMmCamel     *int `json:"widthMm"`
		LengthMmCamel    *int `json:"lengthMm"`
	}{
		Alias: (*Alias)(m),
	}
	if err := json.Unmarshal(data, &aux); err != nil {
		return err
	}
	if aux.ThicknessMmCamel != nil {
		m.ThicknessMm = *aux.ThicknessMmCamel
	}
	if aux.WidthMmCamel != nil {
		m.WidthMm = *aux.WidthMmCamel
	}
	if aux.LengthMmCamel != nil {
		m.LengthMm = *aux.LengthMmCamel
	}
	return nil
}

type EdgeBand struct {
	ID   string `json:"id"`
	Code string `json:"code"`
	Name string `json:"name"`
	// ThicknessMm float64 (F116 C3): real edge bands are 0.4/0.5/0.8 mm —
	// decoding into int rejected the TS default 0.5 with an opaque 400.
	ThicknessMm float64 `json:"thickness_mm"`
	CostPerMl   float64 `json:"cost_per_ml"`
	Notes       string  `json:"notes,omitempty"`
	Active      bool    `json:"active"`
	// PreviewColor is #RRGGBB for swatches ("metros por color" summaries —
	// F095/D10), same hex path as MaterialBoard.PreviewColor.
	PreviewColor *string   `json:"preview_color,omitempty"`
	CreatedAt    time.Time `json:"created_at"`
	UpdatedAt    time.Time `json:"updated_at"`
	// Version is server-owned optimistic-concurrency state (#443/#448):
	// writes carry the expected version as If-Match and the server bumps it.
	Version int64 `json:"version"`
}

type Hardware struct {
	ID          string       `json:"id"`
	Code        string       `json:"code"`
	Name        string       `json:"name"`
	Unit        HardwareUnit `json:"unit"`
	CostPerUnit float64      `json:"cost_per_unit"`
	// PackageSize is commercial pack size in the same unit (e.g. 4 for 4 m bars).
	// Nil = no purchase rounding.
	PackageSize *float64 `json:"package_size,omitempty"`
	// ImageURL relative media path (F040).
	ImageURL string `json:"image_url,omitempty"`
	Notes    string `json:"notes,omitempty"`
	// Preview geometry for the 3D renderer (Fase 2: visible handles). All
	// optional; nil = cost-only hardware (no mesh rendered). Pointer types so
	// metalness/clearcoat 0.0 round-trips (never nullIfZeroFloat).
	PreviewShape        *string  `json:"preview_shape,omitempty"`
	PreviewSizeMm       *float64 `json:"preview_size_mm,omitempty"`
	PreviewProjectionMm *float64 `json:"preview_projection_mm,omitempty"`
	PreviewDiameterMm   *float64 `json:"preview_diameter_mm,omitempty"`
	// Dimensions is the canonical physical bounding box W×H×D in mm (#1453
	// F1). Complete object or nil — partial states don't exist. Authoritative
	// when present: formulas see HW/HH/HD and drawing uses its axes. Nil =
	// effective dims derive from the preview* scalars (HardwareFormulaDims).
	Dimensions       *HardwareDimensions `json:"dimensions,omitempty"`
	PreviewColor     *string             `json:"preview_color,omitempty"`
	PreviewRoughness *float64            `json:"preview_roughness,omitempty"`
	PreviewMetalness *float64            `json:"preview_metalness,omitempty"`
	PreviewClearcoat *float64            `json:"preview_clearcoat,omitempty"`
	// PartFinishes maps a structural part role (body/base/grip) to a finish
	// preset id (F080). Nil/empty = every part uses the global preview finish.
	PartFinishes map[string]string `json:"part_finishes,omitempty"`
	// AvailableFinishes lists the selectable commercial finish presets for
	// this hardware (#1209): the choices a quote can freeze per option group.
	// Nil/empty = no finish choice offered (fail-closed). Every id must come
	// from the closed preset vocabulary (HardwareFinishIDs) so the catalog
	// never sells a finish the renderer cannot draw.
	AvailableFinishes []string `json:"available_finishes,omitempty"`
	// Category is the HardwareCategory from #350 ("hinge", "slide", "handle", "connector", "shelf_pin", "leg", etc.).
	Category string `json:"category,omitempty"`
	// CategoryID links the hardware into the HardwareCategory tree (#1507,
	// subgrupos de herrajes como los muebles F142). FK enforced in DB; unset =
	// uncategorized. Engine matching keeps using the free-form Category string.
	CategoryID string `json:"category_id,omitempty"`
	// Brand is the free-form manufacturer/series label (#1507, e.g. "Blum").
	// Unset = sin marca. No purchase or machining meaning.
	Brand string `json:"brand,omitempty"`
	// CompatibleRoles optionally lists component roles or placements this hardware can mount on.
	CompatibleRoles []string `json:"compatible_roles,omitempty"`
	// Machining is the CNC drilling footprint (F127): operations per structural
	// part, in the part-local frame of the placement anchor. Nil = cost-only.
	Machining *HardwareMachiningProfile `json:"machining,omitempty"`
	// VisualAsset is the exact versioned 3D asset revision bound to this
	// hardware (#667 M1). Client payloads carry identifiers only;
	// representation, digest and validation state are resolved server-side.
	// Nil = no exact model associated (generic procedural preview).
	VisualAsset *HardwareVisualAssetBinding `json:"visual_asset,omitempty"`
	// Pieces (#1518 F1): the design pieces of a multi-design hardware — one
	// catalog row with its SKP per side (and/or center) instead of duplicated
	// -I/-D rows. Each piece carries its own anchor (left|right|center) and
	// optional per-side offsets. Same contract as VisualAsset: writes carry
	// identifiers only, facts are server-resolved on read. Nil = symmetric/
	// legacy. A piece without an asset falls back to VisualAsset at resolve.
	Pieces []HardwarePiece `json:"pieces,omitempty"`
	// DesignParts declares internal parts of the pinned SKP by component
	// name (#1417): per-part presentation membership and optional finish
	// key. Nil = monolithic hardware (legacy behavior, exactly as before).
	DesignParts []HardwareDesignPart `json:"design_parts,omitempty"`
	// KitHardwareID (#1422 slice 1): when set, this hardware is a design
	// part of the referenced kit (same organization). Server-validated:
	// kit exists, never self, kit never itself a part.
	KitHardwareID *string `json:"kit_hardware_id,omitempty"`
	// HingeDemand (#1579) is the door height → quantity table this hinge
	// declares for itself. Nil = no table: doors under this hinge inherit the
	// factory policy, then the library ladder (byte-identical for every row
	// that predates the column). It outranks the factory policy and yields to
	// the per-component exception (FactoryConstructionPolicy.HingeDemandForDoor).
	// Validated on writes by ValidateHingeDemandTable.
	HingeDemand *HingeDemandPolicy `json:"hinge_demand,omitempty"`
	Active      bool               `json:"active"`
	CreatedAt   time.Time          `json:"created_at"`
	UpdatedAt   time.Time          `json:"updated_at"`
	// Version is server-owned optimistic-concurrency state (#443/#448):
	// writes carry the expected version as If-Match and the server bumps it.
	Version int64 `json:"version"`
}

// HardwareDimensions is the canonical physical bounding box of a hardware
// item (#1453 F1), in mm. JSON casing matches the TS domain shape so the
// JSONB column round-trips through the API without key rewriting.
type HardwareDimensions struct {
	WidthMm  float64 `json:"widthMm"`
	HeightMm float64 `json:"heightMm"`
	DepthMm  float64 `json:"depthMm"`
}

// ValidateHardwareDimensions enforces the complete-or-nothing bounding box
// (#1453 F1): every axis finite and positive, or nil (derive from preview*).
func ValidateHardwareDimensions(d *HardwareDimensions) error {
	if d == nil {
		return nil
	}
	for _, axis := range []struct {
		name  string
		value float64
	}{
		{"ancho (widthMm)", d.WidthMm},
		{"alto (heightMm)", d.HeightMm},
		{"profundidad (depthMm)", d.DepthMm},
	} {
		if math.IsNaN(axis.value) || math.IsInf(axis.value, 0) || axis.value <= 0 {
			return fmt.Errorf("las dimensiones del herraje deben ser completas y positivas: %s = %g mm", axis.name, axis.value)
		}
	}
	return nil
}

// MachiningOperation is one drill entry a hardware part requires (F127).
// JSON casing matches the TS domain shape so the JSONB column round-trips
// through the API without key rewriting.
type MachiningOperation struct {
	ID              string   `json:"id"`
	Kind            string   `json:"kind"`
	DiameterMm      float64  `json:"diameterMm"`
	DepthMm         *float64 `json:"depthMm,omitempty"`
	InnerDiameterMm *float64 `json:"innerDiameterMm,omitempty"`
	XMm             float64  `json:"xMm"`
	YMm             float64  `json:"yMm"`
	Face            string   `json:"face"`
	Label           string   `json:"label,omitempty"`
}

// HardwareMachiningPart groups the operations of one structural part of a
// hardware set (e.g. minifix = cam part + bolt part).
type HardwareMachiningPart struct {
	ID         string               `json:"id"`
	Role       string               `json:"role"`
	Operations []MachiningOperation `json:"operations"`
}

type HardwareMachiningProfile struct {
	Parts []HardwareMachiningPart `json:"parts"`
}

type OptionGroup struct {
	ID        string   `json:"id"`
	Code      string   `json:"code"`
	Name      string   `json:"name"`
	Kind      string   `json:"kind"`
	Required  bool     `json:"required"`
	OptionIDs []string `json:"option_ids"`
	// KitHardwareID (#1502): when set, this group offers ACCESSORY options
	// for the referenced kit — the chosen member (an accessory hardware,
	// often itself a kit with parts) is materialized and quoted per bay on
	// top of the kit. Server-validated: kind hardware, kit exists and is
	// active. Nil = legacy group (byte-identical behavior).
	KitHardwareID *string `json:"kit_hardware_id,omitempty"`
	// DefaultChoice (#1627): what a bay mounts when the furniture makes no
	// choice for this kit-linked insert group — "first_active" (the first
	// active option in saved order; also the meaning of an absent value) or
	// "none" (no insert). Only meaningful for groups with KitHardwareID.
	DefaultChoice string `json:"default_choice,omitempty"`
	// Version is server-owned optimistic-concurrency state (#443/#448):
	// writes carry the expected version as If-Match and the server bumps it.
	Version int64 `json:"version"`
}

type EdgeAssignment struct {
	Side    string `json:"side"` // L1, L2, W1, W2
	Enabled bool   `json:"enabled"`
}

type BoardPart struct {
	ID          string  `json:"id"`
	Code        string  `json:"code,omitempty"`
	Description string  `json:"description"`
	Quantity    int     `json:"quantity"`
	LengthMm    float64 `json:"length_mm"`
	WidthMm     int     `json:"width_mm"`
	// Grain (veta) is inherited from the resolved material's GrainDefault —
	// never set per piece. Mirrors how edge band is resolved from material.
	Edges      []EdgeAssignment `json:"edges"`
	OptionRole string           `json:"option_role"`
	// CatalogComponentID (#1078): the catalog component a composed part was
	// expanded from (empty on legacy flat template parts) — the per-component
	// hinge demand exception keys on it. Additive, never persisted by the
	// flat module editor.
	CatalogComponentID string `json:"catalog_component_id,omitempty"`
	LengthFormula      string `json:"length_formula,omitempty"`
	WidthFormula       string `json:"width_formula,omitempty"`
	// Placement (#1305): the managed placement vocabulary the composed
	// expansion copied from the component (puerta, frente_cajon, …), with the
	// same instance override the layout applies — the opening fronts pass
	// selects door parts with the SAME criterion on both derivations, never
	// a name match. Empty on legacy flat template parts.
	Placement string `json:"placement,omitempty"`
}

type HardwareLine struct {
	ID string `json:"id"`
	// Quantity is float64 (#442): the zoclo strip profile is consumed in
	// fractional meters (e.g. 0.6 ml for a 600 mm front) — pieces stay
	// integral. Mirrors TS HardwareLine.quantity: number.
	Quantity            float64 `json:"quantity"`
	DescriptionOverride string  `json:"description_override,omitempty"`
	OptionRole          string  `json:"option_role"`
	HardwareID          string  `json:"hardware_id,omitempty"`
	// ComponentID (#1394): optional link to the catalog component this line
	// belongs to. Set ⇒ the line is PER-COPY: the resolved BOM multiplies the
	// quantity by that component's effective copies after bindings (the same
	// N of #1383/#1384); zero copies drop the line. Empty keeps the line
	// fixed (module bulk hardware) — existing catalogs change no behavior.
	ComponentID string `json:"component_id,omitempty"`
}

// UnmarshalJSON implements custom JSON unmarshaling for HardwareLine to support
// both camelCase (hardwareId, optionRole) and snake_case (hardware_id, option_role).
func (h *HardwareLine) UnmarshalJSON(data []byte) error {
	type Alias HardwareLine
	aux := struct {
		*Alias
		HardwareIDCamel          string `json:"hardwareId"`
		OptionRoleCamel          string `json:"optionRole"`
		ComponentIDCamel         string `json:"componentId"`
		DescriptionOverrideCamel string `json:"descriptionOverride"`
	}{
		Alias: (*Alias)(h),
	}
	if err := json.Unmarshal(data, &aux); err != nil {
		return err
	}
	if aux.HardwareIDCamel != "" {
		h.HardwareID = aux.HardwareIDCamel
	}
	if aux.OptionRoleCamel != "" {
		h.OptionRole = aux.OptionRoleCamel
	}
	if aux.ComponentIDCamel != "" {
		h.ComponentID = aux.ComponentIDCamel
	}
	if aux.DescriptionOverrideCamel != "" {
		h.DescriptionOverride = aux.DescriptionOverrideCamel
	}
	return nil
}

// ModuleCategory is a node in a user-defined tree (max depth 3).
type Catalog struct {
	Materials    []MaterialBoard  `json:"materials"`
	Edges        []EdgeBand       `json:"edges"`
	Hardware     []Hardware       `json:"hardware"`
	OptionGroups []OptionGroup    `json:"option_groups"`
	Modules      []Module         `json:"modules"`
	Structures   []Structure      `json:"structures,omitempty"`
	Categories   []ModuleCategory `json:"categories,omitempty"`
	Components   []Component      `json:"components,omitempty"`
	Agregados    []Agregado       `json:"agregados,omitempty"`
	// ConstructionPolicy (#1078): the org factory overlay parsed and baked
	// into every resolve path — live catalog reads attach it; the release
	// freeze bakes it so a released snapshot resolves immutably.
	ConstructionPolicy *FactoryConstructionPolicy `json:"construction_policy,omitempty"`
}

// WorkshopSettings is taller-wide defaults (F031 + F044 COST-02).

// --- Hardware commercial finish presets (#1209) ---

// HardwareFinishIDs is the CLOSED finish preset vocabulary: the same ids the
// web renderer draws (packages/domain/src/hardwareFinishes.ts, F069). The
// shared contract fixture keeps both runtimes honest about the set.
var hardwareFinishIDs = map[string]struct{}{
	"chrome":      {},
	"black-matte": {},
	"bronze":      {},
	"brushed":     {},
	"gold":        {},
}

// HardwareFinishIDValid reports whether id belongs to the preset vocabulary.
func HardwareFinishIDValid(id string) bool {
	_, ok := hardwareFinishIDs[id]
	return ok
}

// ValidateHardwareFinishIDs fails closed on ids outside the preset
// vocabulary or duplicates (#1209): a hardware's available finishes are a
// commercial offer the quote can freeze — never an invented id.
func ValidateHardwareFinishIDs(ids []string) error {
	seen := make(map[string]struct{}, len(ids))
	for _, id := range ids {
		if !HardwareFinishIDValid(id) {
			return fmt.Errorf("acabado %q no es un preset válido (chrome, black-matte, bronze, brushed, gold)", id)
		}
		if _, dup := seen[id]; dup {
			return fmt.Errorf("acabado %q repetido en la lista", id)
		}
		seen[id] = struct{}{}
	}
	return nil
}

// HardwareFinishLabelsES is the customer-facing Spanish label of each finish
// preset (#1209 PR2): commercial snapshot freeze captures the label so the
// quote line reads «Bisagra · Negro mate».
var hardwareFinishLabelsES = map[string]string{
	"chrome":      "Cromo",
	"black-matte": "Negro mate",
	"bronze":      "Bronce",
	"brushed":     "Cepillado",
	"gold":        "Dorado",
}

// HardwareFinishLabelES returns the customer-facing label of a preset id, or
// "" for ids outside the vocabulary (the freeze rejects before reaching here).
func HardwareFinishLabelES(id string) string {
	return hardwareFinishLabelsES[id]
}

// #1627: insert group defaults and the explicit «Sin inserto» choice.
const (
	// OptionGroupDefaultFirstActive mounts the group's first active option
	// when the furniture does not choose (the default since #1620).
	OptionGroupDefaultFirstActive = "first_active"
	// OptionGroupDefaultNone mounts no insert when the furniture does not
	// choose.
	OptionGroupDefaultNone = "none"
	// AccessoryChoiceNone is the explicit per-furniture «Sin inserto» value
	// of a kit-linked insert group in the option choices map. Catalog ids
	// are UUIDs, so it can never collide with a real option. Shared with the
	// TS engine (ACCESSORY_CHOICE_NONE) through the accessoryKitParity fixture.
	AccessoryChoiceNone = "none"
	// AccessoryBayChoiceSeparator (#1583) joins an insert group code and a
	// bay key in the choice map: `GALERIA@asm-<instance>-u1` is that bay's
	// own insert exception.
	AccessoryBayChoiceSeparator = "@"
)

// ValidOptionGroupDefaultChoice reports whether v is an accepted
// DefaultChoice ("" keeps the first-active default).
func ValidOptionGroupDefaultChoice(v string) bool {
	return v == "" || v == OptionGroupDefaultFirstActive || v == OptionGroupDefaultNone
}

// AccessoryNoneLabel (#1627) is the customer-facing label frozen for an
// explicit «Sin inserto» choice.
const AccessoryNoneLabel = "Sin inserto"

// IsExplicitNoAccessory (#1627) reports whether choice is the legal explicit
// «Sin inserto» for this group: a kit-linked insert group that is NOT
// required. Every consumer outside the engine (choice validation, quote
// labels, project defaults) accepts the sentinel only through this rule.
func IsExplicitNoAccessory(og OptionGroup, choice string) bool {
	return choice == AccessoryChoiceNone && og.Kind == "hardware" && og.KitHardwareID != nil && !og.Required
}
