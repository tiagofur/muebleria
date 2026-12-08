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
