package domain

// Project grip (#1532, ADR-0009 Amendment 1 A2.3/A5/A7): the project picks a
// grip style once, and every furniture inherits it; a furniture may carry an
// override. Applying a style (or an override) freezes ONE complete snapshot —
// the style's recipe per furniture type plus the full values of every profile
// it uses — at the moment it is applied (A7). Later workshop edits never
// change an existing project until the explicit «Actualizar a los valores
// actuales del taller», which is audited. Quotes and production releases
// consume the snapshot.
//
// The server resolves the inheritance: a furniture without an override uses
// the project's snapshot. The engine (#1529 A3) consumes the effective
// snapshot's recipe for the furniture's type; it never reads live catalog
// rows through this path.

import (
	"fmt"
	"time"
)

// GripSnapshot is the frozen copy of a style (or of a workshop selection in
// migrated rows): one recipe per furniture type, with every referenced
// profile frozen completely. StyleID is the style it was frozen from — empty
// on a custom snapshot (per-furniture values that are not a workshop style,
// e.g. the rows migrated from DesignOpeningSelection).
//
// #1784: StyleID/StyleName name the lower-zone style and UpperStyleID/Name
// the upper one; a copy frozen from one style carries only its zone.
type GripSnapshot struct {
	StyleID        string                        `json:"styleId"`
	StyleName      string                        `json:"styleName"`
	UpperStyleID   string                        `json:"upperStyleId,omitempty"`
	UpperStyleName string                        `json:"upperStyleName,omitempty"`
	Recipes        map[string]GripSnapshotRecipe `json:"recipes"`
	FrozenAt       time.Time                     `json:"frozenAt"`
}

// ComposeGripSnapshot applies one zone's frozen copy over the project's
// current one: only that zone's recipes and identity change (#1784 C2). A
// type nothing covers yet is filled with the plain handle, which behaves as
// no grip — never with another style's recipe.
func ComposeGripSnapshot(base, zoneCopy *GripSnapshot, zone string) *GripSnapshot {
	composed := &GripSnapshot{}
	if base != nil {
		*composed = *base
	}
	recipes := make(map[string]GripSnapshotRecipe, len(GripStyleFurnitureTypes))
	for ftype, recipe := range composed.Recipes {
		recipes[ftype] = recipe
	}
	for _, ftype := range GripZoneFurnitureTypes(zone) {
		recipes[ftype] = zoneCopy.Recipes[ftype]
	}
	// #1784: wall cabinets must not be labelled with the lower style's name.
	if zone != GripZoneUpper && composed.UpperStyleName == "" {
		if _, covered := recipes["superior"]; covered && base != nil {
			composed.UpperStyleName = base.StyleName
		} else {
			composed.UpperStyleName = "Sin elegir"
		}
	}
	for _, ftype := range GripStyleFurnitureTypes {
		if _, covered := recipes[ftype]; !covered {
			recipes[ftype] = GripSnapshotRecipe{Mode: GripModeHandle}
		}
	}
	composed.Recipes = recipes
	if zone == GripZoneUpper {
		composed.UpperStyleID, composed.UpperStyleName = zoneCopy.UpperStyleID, zoneCopy.UpperStyleName
	} else {
		composed.StyleID, composed.StyleName = zoneCopy.StyleID, zoneCopy.StyleName
	}
	composed.FrozenAt = zoneCopy.FrozenAt
	return composed
}

// GripSnapshotRecipe is the frozen grip of one furniture type.
type GripSnapshotRecipe struct {
	Mode             string             `json:"mode"` // handle | gola | bottom_overhang
	HandleHardwareID *string            `json:"handleHardwareId,omitempty"`
	TopProfile       *FrozenGripProfile `json:"top,omitempty"`
	BetweenProfile   *FrozenGripProfile `json:"between,omitempty"`
	// BottomProfile is the wall cabinet's gola, fitted to its floor.
	BottomProfile *FrozenGripProfile `json:"bottom,omitempty"`
	OverhangMm    *float64           `json:"overhangMm,omitempty"`
	// OverhangCustom marks a rebase the workshop set for ONE furniture
	// (#1585, A2.3 «custom values») instead of the style's: the provenance
	// the Inspector shows as «valor propio». Only valid on bottom_overhang.
	OverhangCustom bool `json:"overhangCustom,omitempty"`
	// LegacyBottomGola marks a migrated v1 bottom-gola selection (#1532):
	// the A3 edge contract has no bottom gola, so the resolve blocks with
	// the honest code instead of reinterpreting it as top or dropping it.
	LegacyBottomGola bool `json:"legacyBottomGola,omitempty"`
}

// FrozenGripProfile is one gola profile frozen completely (A7): the values
// the engine and the quote consume, never a live-catalog join. The v2 fields
// carry the truth; legacy-sourced rows (migrated pins) fill them from the
// pin's own values, and absent legacy fields stay absent — the truthful
// freeze, never an invented default.
type FrozenGripProfile struct {
	ProfileID string   `json:"profileId"`
	Code      string   `json:"code"`
	Name      string   `json:"name"`
	Material  string   `json:"material,omitempty"`
	Positions []string `json:"positions"`
	// Datasheet envelope (may be absent on migrated pre-#1283 rows).
	ProfileHeightMm *float64 `json:"profileHeightMm,omitempty"`
	ProfileDepthMm  *float64 `json:"profileDepthMm,omitempty"`
	// The workshop's front discount per position (A3), measured from H.
	FrontDiscountTopMm     *int `json:"frontDiscountTopMm,omitempty"`
	FrontDiscountBetweenMm *int `json:"frontDiscountBetweenMm,omitempty"`
	// CompatiblePlacements mirrors Positions (the #1530 bridge).
	CompatiblePlacements []string `json:"compatiblePlacements"`
	// Declared body effects and BOM members, frozen verbatim. BOMVersion is
	// the profile revision the members were frozen from (the quote's
	// provenance, like the pin's ProfileVersion).
	BodyModifiers []OpeningBodyModifier       `json:"bodyModifiers,omitempty"`
	BOMMembers    map[string]OpeningBOMMember `json:"bomMembers,omitempty"`
	BOMVersion    int64                       `json:"bomVersion"`
}

// GripSnapshotValidationError is a rejected write or an unusable snapshot
// (the API answers 422; the resolve reports the code).
type GripSnapshotValidationError struct {
	Message string
	Code    string
}

func (e *GripSnapshotValidationError) Error() string { return e.Message }

func invalidGripSnapshot(code, format string, args ...any) error {
	return &GripSnapshotValidationError{Code: code, Message: fmt.Sprintf(format, args...)}
}

// IsGripSnapshotValidationError reports whether err is a grip snapshot
// validation error.
func IsGripSnapshotValidationError(err error) bool {
	var target *GripSnapshotValidationError
	return AsGripSnapshotValidation(err, &target)
}

// AsGripSnapshotValidation unwraps err into a GripSnapshotValidationError.
func AsGripSnapshotValidation(err error, target **GripSnapshotValidationError) bool {
	for err != nil {
		if typed, ok := err.(*GripSnapshotValidationError); ok {
			*target = typed
			return true
		}
		u, ok := err.(interface{ Unwrap() error })
		if !ok {
			return false
		}
		err = u.Unwrap()
	}
	return false
}

// ValidateGripSnapshotShape checks everything that needs no catalog lookup:
// the recipe vocabulary per type, and the fields each mode requires. The
// profile VALUES ride frozen — the snapshot never re-checks datasheet status
// (that gate retired with the design selection, #1530 §14.9.1).
func ValidateGripSnapshotShape(snapshot *GripSnapshot) error {
	if snapshot == nil {
		return nil
	}
	for ftype, recipe := range snapshot.Recipes {
		if !containsString(GripStyleFurnitureTypes, ftype) {
			return invalidGripSnapshot("GRIP_TYPE_UNKNOWN", "el tipo de mueble %q no existe: usa inferior, superior o alto", ftype)
		}
		label := gripFurnitureTypeLabels[ftype]
		switch recipe.Mode {
		case GripModeHandle:
			if recipe.OverhangCustom {
				return invalidGripSnapshot("GRIP_RECIPE_CONFLICT", "el valor propio de rebase de %s sólo existe en un agarre de rebase", label)
			}
		case GripModeGola:
			if recipe.OverhangCustom {
				return invalidGripSnapshot("GRIP_RECIPE_CONFLICT", "el valor propio de rebase de %s sólo existe en un agarre de rebase", label)
			}
			if recipe.BottomProfile != nil {
				if GripZoneFor(ftype) != GripZoneUpper || recipe.TopProfile != nil || recipe.BetweenProfile != nil {
					return invalidGripSnapshot("GRIP_RECIPE_CONFLICT", "el perfil de piso de %s sólo existe en alacenas y no se combina con otros", label)
				}
				if recipe.OverhangMm != nil || recipe.HandleHardwareID != nil {
					return invalidGripSnapshot("GRIP_RECIPE_CONFLICT", "la gola de %s no lleva jaladera ni rebase", label)
				}
				if err := validateFrozenProfileAt(recipe.BottomProfile, GolaPositionBottom, label); err != nil {
					return err
				}
				continue
			}
			if recipe.TopProfile == nil {
				return invalidGripSnapshot("GRIP_PROFILE_MISSING", "la gola de %s necesita el perfil de arriba congelado", label)
			}
			if recipe.OverhangMm != nil || recipe.HandleHardwareID != nil {
				return invalidGripSnapshot("GRIP_RECIPE_CONFLICT", "la gola de %s no lleva jaladera ni rebase", label)
			}
			if err := validateFrozenProfileAt(recipe.TopProfile, GolaPositionTop, label); err != nil {
				return err
			}
			if recipe.BetweenProfile != nil {
				if err := validateFrozenProfileAt(recipe.BetweenProfile, GolaPositionBetween, label); err != nil {
					return err
				}
			}
		case GripModeBottomOverhang:
			if recipe.OverhangMm == nil || *recipe.OverhangMm <= 0 {
				return invalidGripSnapshot("GRIP_OVERHANG_INVALID", "el rebase de %s necesita milímetros mayores a 0", label)
			}
			if recipe.TopProfile != nil || recipe.BetweenProfile != nil || recipe.BottomProfile != nil {
				return invalidGripSnapshot("GRIP_RECIPE_CONFLICT", "el rebase de %s no lleva perfiles", label)
			}
		default:
			return invalidGripSnapshot("GRIP_MODE_UNKNOWN", "el modo de agarre %q de %s no existe: usa handle, gola o bottom_overhang", recipe.Mode, label)
		}
	}
	return nil
}

// validateFrozenProfileAt checks one frozen profile against the position its
// recipe mounts it at: the discount that position needs must be present —
// the same use rule as UsageAt (#1530), evaluated over the frozen copy.
func validateFrozenProfileAt(profile *FrozenGripProfile, position, label string) error {
	if profile.ProfileID == "" || profile.Code == "" {
		return invalidGripSnapshot("GRIP_PROFILE_INVALID", "el perfil de gola de %s no tiene identidad congelada", label)
	}
	if position == GolaPositionBottom {
		if profile.ProfileHeightMm == nil || *profile.ProfileHeightMm <= 0 ||
			profile.ProfileDepthMm == nil || *profile.ProfileDepthMm <= 0 {
			return invalidGripSnapshot("GRIP_PROFILE_UNUSABLE",
				"el perfil %s de %s no tiene congelados su alto y su profundidad", profile.Code, label)
		}
		return nil
	}
	discount := profile.FrontDiscountTopMm
	if position == GolaPositionBetween {
		discount = profile.FrontDiscountBetweenMm
	}
	if discount == nil || *discount <= 0 {
		return invalidGripSnapshot("GRIP_PROFILE_UNUSABLE",
			"el perfil %s de %s no tiene congelado el descuento del frente que su posición necesita",
			profile.Code, label)
	}
	return nil
}

// FreezeGripSnapshot freezes ONE complete copy of a style at the moment it
// is applied (A7). lookup resolves a style profile id against the caller's
// catalog under RLS (nil = unknown). Every referenced gola profile must be
// usable at its position right now — freezing an unusable profile fails
// closed instead of applying a grip the engine cannot resolve.
func FreezeGripSnapshot(style GripStyle, lookup func(id string) (*OpeningProfile, error), at time.Time) (*GripSnapshot, error) {
	if err := ValidateGripStyleShape(style); err != nil {
		return nil, invalidGripSnapshot("GRIP_STYLE_INVALID", "el estilo no se puede aplicar: %s", err.Error())
	}
	snapshot := &GripSnapshot{
		Recipes:  make(map[string]GripSnapshotRecipe, len(GripStyleFurnitureTypes)),
		FrozenAt: at.UTC(),
	}
	if style.Zone == GripZoneUpper {
		snapshot.UpperStyleID, snapshot.UpperStyleName = style.ID, style.Name
	} else {
		snapshot.StyleID, snapshot.StyleName = style.ID, style.Name
	}
	for _, ftype := range GripZoneFurnitureTypes(style.Zone) {
		recipe := style.ByFurnitureType[ftype]
		frozen := GripSnapshotRecipe{Mode: recipe.Mode, HandleHardwareID: recipe.HandleHardwareID}
		if recipe.OverhangMm != nil {
			value := *recipe.OverhangMm
			frozen.OverhangMm = &value
		}
		if recipe.Mode == GripModeGola && style.Zone == GripZoneUpper {
			bottom, err := freezeGripProfile(lookup, recipe.BottomProfileID, GolaPositionBottom, ftype)
			if err != nil {
				return nil, err
			}
			frozen.BottomProfile = bottom
		} else if recipe.Mode == GripModeGola {
			top, err := freezeGripProfile(lookup, recipe.TopProfileID, GolaPositionTop, ftype)
			if err != nil {
				return nil, err
			}
			frozen.TopProfile = top
			if recipe.BetweenProfileID != "" {
				between, err := freezeGripProfile(lookup, recipe.BetweenProfileID, GolaPositionBetween, ftype)
				if err != nil {
					return nil, err
				}
				frozen.BetweenProfile = between
			}
		}
		snapshot.Recipes[ftype] = frozen
	}
	return snapshot, nil
}

// freezeGripProfile freezes one profile for one position, enforcing the use
// rule over the LIVE row at the moment of freezing (available ≠ valid).
func freezeGripProfile(lookup func(id string) (*OpeningProfile, error), profileID, position, ftype string) (*FrozenGripProfile, error) {
	profile, err := lookup(profileID)
	if err != nil {
		return nil, err
	}
	if profile == nil {
		return nil, invalidGripSnapshot("GRIP_PROFILE_UNKNOWN",
			"el perfil de gola de %s no existe en el catálogo", gripFurnitureTypeLabels[ftype])
	}
	if usage := profile.UsageAt(position); !usage.Usable {
		return nil, invalidGripSnapshot("GRIP_PROFILE_UNUSABLE",
			"el perfil %s de %s no se puede usar: %s", profile.Code, gripFurnitureTypeLabels[ftype], usage.Message)
	}
	frozen := &FrozenGripProfile{
		ProfileID:              profile.ID,
		Code:                   profile.Code,
		Name:                   profile.Name,
		Material:               profile.Material,
		Positions:              append([]string{}, profile.Positions...),
		ProfileHeightMm:        profile.ProfileHeightMm,
		ProfileDepthMm:         profile.ProfileDepthMm,
		FrontDiscountTopMm:     profile.FrontDiscountTopMm,
		FrontDiscountBetweenMm: profile.FrontDiscountBetweenMm,
		CompatiblePlacements:   append([]string{}, profile.CompatiblePlacements...),
		BodyModifiers:          append([]OpeningBodyModifier{}, profile.BodyModifiers...),
		BOMVersion:             profile.Version,
	}
	if len(profile.BOMMembers) > 0 {
		frozen.BOMMembers = make(map[string]OpeningBOMMember, len(profile.BOMMembers))
		for key, member := range profile.BOMMembers {
			frozen.BOMMembers[key] = member
		}
	}
	return frozen, nil
}

// EffectiveGripSnapshot resolves the inheritance: the furniture's override
// when it has one, the project's snapshot otherwise. nil = no grip at all
// (no project snapshot and no override).
func EffectiveGripSnapshot(override, project *GripSnapshot) *GripSnapshot {
	if override != nil {
		return override
	}
	return project
}

// GripRecipeFor returns the frozen recipe of one furniture type. A type the
// snapshot does not cover is an explicit blocked state for that furniture —
// never a silent fallback to another type's recipe.
func (s *GripSnapshot) GripRecipeFor(ftype string) (*GripSnapshotRecipe, error) {
	if s == nil {
		return nil, nil
	}
	recipe, ok := s.Recipes[ftype]
	if !ok {
		return nil, invalidGripSnapshot("GRIP_TYPE_UNCOVERED",
			"la copia congelada del agarre no cubre el tipo de mueble %q", ftype)
	}
	return &recipe, nil
}

// WithCustomOverhang returns a copy of base whose recipe for ftype carries the
// furniture's own rebase (#1585, A2.3 «custom values»). The rebase must be a
// whole number of millimetres > 0 (A4), and only a furniture whose effective
// mode is bottom_overhang can carry it — a handle or gola furniture has no
// rebase to override, and silently switching its mode would hide a decision.
// base is never mutated: the copy is the furniture's own frozen override.
func WithCustomOverhang(base *GripSnapshot, ftype string, overhangMm float64) (*GripSnapshot, error) {
	label := gripFurnitureTypeLabels[ftype]
	if label == "" {
		label = ftype
	}
	if base == nil {
		return nil, invalidGripSnapshot("GRIP_STYLE_NONE",
			"este mueble no tiene un agarre de rebase del que partir: elige un estilo primero")
	}
	if overhangMm <= 0 || overhangMm != float64(int64(overhangMm)) {
		return nil, invalidGripSnapshot("GRIP_OVERHANG_INVALID",
			"el rebase de %s necesita milímetros enteros mayores a 0", label)
	}
	recipe, ok := base.Recipes[ftype]
	if !ok {
		return nil, invalidGripSnapshot("GRIP_TYPE_UNCOVERED",
			"la copia congelada del agarre no cubre el tipo de mueble %q", ftype)
	}
	if recipe.Mode != GripModeBottomOverhang {
		return nil, invalidGripSnapshot("GRIP_OVERHANG_MODE_MISMATCH",
			"este mueble no usa agarre de rebase: el valor propio sólo aplica cuando su agarre es «puerta rebasada»")
	}
	copied := *base
	copied.Recipes = make(map[string]GripSnapshotRecipe, len(base.Recipes))
	for key, value := range base.Recipes {
		copied.Recipes[key] = value
	}
	value := overhangMm
	recipe.OverhangMm = &value
	recipe.OverhangCustom = true
	copied.Recipes[ftype] = recipe
	return &copied, nil
}
