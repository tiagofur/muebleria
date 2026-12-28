package domain

// Grip styles (#1531, ADR-0009 Amendment 1 A2.2/A4): a workshop's named
// grip recipe per furniture type. Consumed by the grip style API/storage, by
// the opening-capabilities projection that replaced the overlay blobs, and
// later by the project grip (#1532).

import (
	"fmt"
	"math"
	"strings"
	"time"
)

const (
	GripModeHandle         = "handle"
	GripModeGola           = "gola"
	GripModeBottomOverhang = "bottom_overhang"

	// DefaultGripOverhangMm is the owner's default overhang (A4).
	DefaultGripOverhangMm = 20
)

// GripStyleFurnitureTypes are the furniture types a style covers. Every
// zone's style declares all of its types, so a furniture never resolves
// without a grip.
var GripStyleFurnitureTypes = []string{"inferior", "superior", "alto"}

// Grip zones (#1784, ADR-0009 amendment 3 C1): a style belongs to one zone
// and the project chooses one style per zone.
const (
	GripZoneLower = "lower"
	GripZoneUpper = "upper"
)

// GripZones are the zones in presentation order.
var GripZones = []string{GripZoneLower, GripZoneUpper}

// GripZoneFurnitureTypes are the furniture types each zone covers.
func GripZoneFurnitureTypes(zone string) []string {
	switch zone {
	case GripZoneLower:
		return []string{"inferior", "alto"}
	case GripZoneUpper:
		return []string{"superior"}
	}
	return nil
}

// GripZoneFor is the zone of a furniture type; wall cabinets are the only
// upper type.
func GripZoneFor(ftype string) string {
	if ftype == "superior" {
		return GripZoneUpper
	}
	return GripZoneLower
}

// GripStyleRecipe is the grip of one furniture type.
type GripStyleRecipe struct {
	Mode string `json:"mode"`
	// HandleHardwareID is the handle hardware for mode handle; nil = the
	// furniture keeps the handle its catalog options choose.
	HandleHardwareID *string `json:"handleHardwareId,omitempty"`
	TopProfileID     string  `json:"topProfileId,omitempty"`
	BetweenProfileID string  `json:"betweenProfileId,omitempty"`
	// BottomProfileID is the wall cabinet's gola, fitted to its floor. It is
	// the only profile an upper style mounts, and no lower style has it.
	BottomProfileID string `json:"bottomProfileId,omitempty"`
	// OverhangMm is decoded as a number so a decimal is rejected with 422
	// instead of a decode error; stored values are whole millimetres.
	OverhangMm *float64 `json:"overhangMm,omitempty"`
}

func (r GripStyleRecipe) mountsProfile() bool {
	return r.TopProfileID != "" || r.BetweenProfileID != "" || r.BottomProfileID != ""
}

// GripStyle is one workshop style.
type GripStyle struct {
	ID              string                     `json:"id"`
	OrganizationID  string                     `json:"organizationId"`
	Name            string                     `json:"name"`
	Zone            string                     `json:"zone"`
	Offered         bool                       `json:"offered"`
	IsDefault       bool                       `json:"isDefault"`
	ByFurnitureType map[string]GripStyleRecipe `json:"byFurnitureType"`
	// MigrationReport is the per-row report of migration 000181 (read-only).
	MigrationReport map[string]any `json:"migrationReport,omitempty"`
	Version         int64          `json:"version"`
	CreatedAt       time.Time      `json:"createdAt"`
	UpdatedAt       time.Time      `json:"updatedAt"`
}

// GripStyleValidationError is a rejected write (the API answers 422).
type GripStyleValidationError struct{ Message string }

func (e *GripStyleValidationError) Error() string { return e.Message }

func invalidGripStyle(format string, args ...any) error {
	return &GripStyleValidationError{Message: fmt.Sprintf(format, args...)}
}

var gripZoneLabels = map[string]string{
	GripZoneLower: "inferior",
	GripZoneUpper: "superior",
}

var gripFurnitureTypeLabels = map[string]string{
	"inferior": "muebles bajos",
	"superior": "alacenas",
	"alto":     "muebles altos",
}

// NormalizeGripStyle trims the name and fills the A4 default overhang.
func NormalizeGripStyle(style *GripStyle) {
	style.Name = strings.TrimSpace(style.Name)
	for ftype, recipe := range style.ByFurnitureType {
		if recipe.Mode == GripModeBottomOverhang && recipe.OverhangMm == nil {
			value := float64(DefaultGripOverhangMm)
			recipe.OverhangMm = &value
		}
		if recipe.HandleHardwareID != nil && strings.TrimSpace(*recipe.HandleHardwareID) == "" {
			recipe.HandleHardwareID = nil
		}
		style.ByFurnitureType[ftype] = recipe
	}
	style.MigrationReport = nil
}

// ValidateGripStyleShape checks everything that needs no catalog lookup.
// Profile usability and hardware existence are checked by the store.
func ValidateGripStyleShape(style GripStyle) error {
	if style.Name == "" {
		return invalidGripStyle("el nombre del estilo es obligatorio")
	}
	if len([]rune(style.Name)) > 120 {
		return invalidGripStyle("el nombre del estilo debe tener como máximo 120 caracteres")
	}
	types := GripZoneFurnitureTypes(style.Zone)
	if types == nil {
		return invalidGripStyle("el estilo necesita su zona: inferior (lower) o superior (upper)")
	}
	if style.IsDefault && !style.Offered {
		return invalidGripStyle("el estilo predeterminado tiene que estar ofrecido")
	}
	for ftype := range style.ByFurnitureType {
		if !containsString(GripStyleFurnitureTypes, ftype) {
			return invalidGripStyle("el tipo de mueble %q no existe: usa inferior, superior o alto", ftype)
		}
		if GripZoneFor(ftype) != style.Zone {
			return invalidGripStyle("el estilo %s no lleva agarre de %s", gripZoneLabels[style.Zone], gripFurnitureTypeLabels[ftype])
		}
	}
	for _, ftype := range types {
		recipe, ok := style.ByFurnitureType[ftype]
		label := gripFurnitureTypeLabels[ftype]
		if !ok {
			return invalidGripStyle("falta el agarre de %s", label)
		}
		switch recipe.Mode {
		case GripModeHandle:
			if recipe.mountsProfile() || recipe.OverhangMm != nil {
				return invalidGripStyle("el agarre con jaladera de %s no lleva perfiles ni rebase", label)
			}
		case GripModeGola:
			if style.Zone == GripZoneUpper {
				if recipe.TopProfileID != "" || recipe.BetweenProfileID != "" {
					return invalidGripStyle("las alacenas no llevan la gola de los muebles bajos: usa un perfil de piso de alacena")
				}
				if strings.TrimSpace(recipe.BottomProfileID) == "" {
					return invalidGripStyle("la gola de %s necesita el perfil del piso", label)
				}
			} else if recipe.BottomProfileID != "" {
				return invalidGripStyle("el perfil de piso de alacena no se usa en %s", label)
			} else if strings.TrimSpace(recipe.TopProfileID) == "" {
				return invalidGripStyle("la gola de %s necesita el perfil de arriba", label)
			}
			if recipe.HandleHardwareID != nil || recipe.OverhangMm != nil {
				return invalidGripStyle("la gola de %s no lleva jaladera ni rebase", label)
			}
		case GripModeBottomOverhang:
			if recipe.OverhangMm == nil {
				return invalidGripStyle("el rebase de %s necesita los milímetros", label)
			}
			value := *recipe.OverhangMm
			if value <= 0 || value != math.Trunc(value) || math.IsInf(value, 0) {
				return invalidGripStyle("el rebase de %s debe ser un número entero de milímetros mayor a 0", label)
			}
			if recipe.HandleHardwareID != nil || recipe.mountsProfile() {
				return invalidGripStyle("el rebase de %s no lleva jaladera ni perfiles", label)
			}
		default:
			return invalidGripStyle("el modo de agarre %q de %s no existe: usa handle, gola o bottom_overhang", recipe.Mode, label)
		}
	}
	return nil
}

// ValidateGripStyleProfiles checks that every referenced gola profile is
// active and usable at its position (the #1530 use rule). lookup returns
// nil when the profile does not exist in the organization.
func ValidateGripStyleProfiles(style GripStyle, lookup func(id string) *OpeningProfile) error {
	for _, ftype := range GripZoneFurnitureTypes(style.Zone) {
		recipe := style.ByFurnitureType[ftype]
		if recipe.Mode != GripModeGola {
			continue
		}
		label := gripFurnitureTypeLabels[ftype]
		checks := []struct{ id, position, name string }{{recipe.TopProfileID, GolaPositionTop, "de arriba"}}
		if style.Zone == GripZoneUpper {
			checks[0] = struct{ id, position, name string }{recipe.BottomProfileID, GolaPositionBottom, "del piso"}
		}
		if recipe.BetweenProfileID != "" {
			checks = append(checks, struct{ id, position, name string }{recipe.BetweenProfileID, GolaPositionBetween, "entre frentes"})
		}
		for _, check := range checks {
			profile := lookup(check.id)
			if profile == nil {
				return invalidGripStyle("el perfil %s de %s no existe en el catálogo", check.name, label)
			}
			if err := profile.UsageError(check.position); err != nil {
				return invalidGripStyle("el perfil %s de %s (%s) no se puede usar: %s", check.name, label, profile.Code, err.Error())
			}
		}
	}
	return nil
}

// OverhangMmFor returns the style's whole-millimetre overhang for a
// furniture type, or nil when that type does not use an overhang.
func (style GripStyle) OverhangMmFor(ftype string) *int {
	recipe, ok := style.ByFurnitureType[ftype]
	if !ok || recipe.Mode != GripModeBottomOverhang || recipe.OverhangMm == nil {
		return nil
	}
	value := int(*recipe.OverhangMm)
	return &value
}
