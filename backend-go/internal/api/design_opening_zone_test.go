package api

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #1784: the plugin resolves without an instance id, against the design's
// first furniture. A wall exception there must not block a base cabinet.
func TestResolveWithoutInstanceIgnoresAnExceptionOfTheOtherZone(t *testing.T) {
	handle := domain.GripSnapshotRecipe{Mode: domain.GripModeHandle}
	server := &Server{Store: &stubStore{
		designGripFacadeState: &storage.DesignOpeningFacadeState{
			ProjectID: "proj-1", InstanceID: "wall", FurnitureType: "superior",
			Snapshot: &domain.GripSnapshot{Recipes: map[string]domain.GripSnapshotRecipe{"superior": handle}},
		},
		projectGrip: &storage.ProjectGrip{Snapshot: &domain.GripSnapshot{
			Recipes: map[string]domain.GripSnapshotRecipe{"inferior": handle, "superior": handle, "alto": handle},
		}},
	}}
	var req authoringResolveRequest
	req.Furniture.DesignID = "11111111-1111-4111-8111-111111111111"
	_, _, _, failure := server.designOpeningFrontsForResolve(
		httptest.NewRequest(http.MethodPost, "/", nil), req,
		&domain.Module{FurnitureType: "inferior"}, nil, domain.Catalog{})
	if failure != nil {
		t.Fatalf("base cabinet blocked by the wall exception: %+v", failure)
	}
}

// The furniture being inserted has no instance yet. It takes the project's
// grip: in an empty design, and also when the first furniture there carries an
// exception of its own.
func TestResolveWithoutInstanceTakesTheProjectGrip(t *testing.T) {
	discount := 40
	gola := domain.GripSnapshotRecipe{Mode: domain.GripModeGola, TopProfile: &domain.FrozenGripProfile{
		ProfileID: "profile.gola-l", Code: "GOLA-L", FrontDiscountTopMm: &discount,
	}}
	project := &storage.ProjectGrip{Snapshot: &domain.GripSnapshot{
		Recipes: map[string]domain.GripSnapshotRecipe{"inferior": gola},
	}}
	exception := &domain.GripSnapshot{Recipes: map[string]domain.GripSnapshotRecipe{
		"inferior": {Mode: domain.GripModeHandle},
	}}
	for name, state := range map[string]*storage.DesignOpeningFacadeState{
		"empty design":           {ProjectID: "proj-1"},
		"exception on the first": {ProjectID: "proj-1", InstanceID: "base", FurnitureType: "inferior", Snapshot: exception},
	} {
		t.Run(name, func(t *testing.T) {
			server := &Server{Store: &stubStore{designGripFacadeState: state, projectGrip: project}}
			var req authoringResolveRequest
			req.Furniture.DesignID = "11111111-1111-4111-8111-111111111111"
			fronts, _, _, failure := server.designOpeningFrontsForResolve(
				httptest.NewRequest(http.MethodPost, "/", nil), req,
				&domain.Module{FurnitureType: "inferior", WidthMm: 600, HeightMm: 720, DepthMm: 560, BoardParts: []domain.BoardPart{
					{ID: "door", Description: "Puerta", Quantity: 1, LengthMm: 717, WidthMm: 597, OptionRole: "FRENTE"},
				}}, nil, domain.Catalog{})
			if failure != nil {
				t.Fatalf("resolve blocked: %+v", failure)
			}
			if len(fronts) != 1 || fronts[0].EdgeGrips == nil || fronts[0].EdgeGrips.TopDiscountMm == nil || *fronts[0].EdgeGrips.TopDiscountMm != 40 {
				t.Fatalf("the new furniture must take the project's gola, got %+v", fronts)
			}
		})
	}
}
