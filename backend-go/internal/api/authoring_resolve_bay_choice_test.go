package api

import (
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1583: a bay's own insert travels as `<group>@<bay>`. Resolve and preview
// must accept it under the membership rule of its insert group — rejecting it
// made «Aplicar» silently keep the furniture insert in SketchUp.
func TestValidateMaterialChoicesAcceptsBayInsertException(t *testing.T) {
	kit := "kit-1"
	catalog := domain.Catalog{
		Hardware: []domain.Hardware{{ID: "hw-gal", Active: true}, {ID: "hw-other", Active: true}},
		OptionGroups: []domain.OptionGroup{
			{Code: "INSERT", Kind: "hardware", KitHardwareID: &kit, OptionIDs: []string{"hw-gal"}},
			{Code: "HINGE", Kind: "hardware", OptionIDs: []string{"hw-gal"}},
		},
	}

	for _, ok := range []map[string]string{
		{"INSERT@asm-u1": "hw-gal"},
		{"INSERT@asm-u1": domain.AccessoryChoiceNone},
		{"INSERT": "hw-gal", "INSERT@asm-u2": "hw-gal"},
	} {
		if issues := validateMaterialChoices(ok, catalog); len(issues) != 0 {
			t.Fatalf("%v rejected: %+v", ok, issues)
		}
	}

	// Not a member, not an insert group, unknown group and empty bay.
	for _, bad := range []map[string]string{
		{"INSERT@asm-u1": "hw-other"},
		{"HINGE@asm-u1": "hw-gal"},
		{"NOPE@asm-u1": "hw-gal"},
		{"INSERT@": "hw-gal"},
	} {
		issues := validateMaterialChoices(bad, catalog)
		if len(issues) != 1 || issues[0].Code != "MATERIAL_CHOICE_INVALID" {
			t.Fatalf("%v must be rejected, got %+v", bad, issues)
		}
	}
}
