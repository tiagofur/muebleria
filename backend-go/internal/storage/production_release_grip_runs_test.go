package storage_test

import (
	"context"
	"math"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #1584 — the gola runs reach production. Two 600 mm cabinets side by side
// with the same frozen top profile release ONE run: the profile passes over
// their shared sides (1200 − 2×18 = 1164 mm), with ceil(1164/400)+1 = 4
// supports and 2 caps — instead of 2 × (0.564 m, 3 supports, 2 caps). A
// quote-less release detects the runs from the revision items; a quoted
// release replays what the quote froze (none for the fixture's quote, so it
// keeps releasing per furniture: TestProductionRelease_GolaSelectionReleasesWiredOpening).

func publishAdjacentGolaRevision(t *testing.T, fx *releaseFixture, breaks *[]string) string {
	t.Helper()
	params := map[string]any{"widthMm": 600.0, "heightMm": 720.0, "depthMm": 560.0}
	var revID string
	err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		if _, err := UpdateWorkingCopyCurrent(ctx, fx.store, storage.UpdateDesignWorkingCopyCommand{
			DesignID: fx.designID, SourceType: domain.DesignRevisionSourceSketchup, ActorUserID: rlsUserA,
			Items: []storage.UpdateDesignWorkingCopyItemCommand{
				{FurnitureInstanceID: fx.fiA, FurnitureDefinitionID: fiModuleA, Parameters: params, MaterialChoices: map[string]string{"BODY": releaseMaterial},
					Transform: domain.Transform3D{TranslationMm: [3]float64{0, 0, 0}}, RoomID: "cocina", GripRunBreaks: breaks},
				{FurnitureInstanceID: fx.fiB, FurnitureDefinitionID: fiModuleA, Parameters: params, MaterialChoices: map[string]string{"BODY": releaseMaterial},
					Transform: domain.Transform3D{TranslationMm: [3]float64{600, 0, 0}}, RoomID: "cocina"},
			},
		}); err != nil {
			return err
		}
		rev, err := fx.store.PublishDesignRevision(ctx, storage.PublishDesignRevisionCommand{
			DesignID: fx.designID, BaseRevisionID: fx.revR3, SourceType: domain.DesignRevisionSourceSketchup, ActorUserID: rlsUserA,
		})
		if err != nil {
			return err
		}
		revID = rev.ID
		_, err = fx.store.ApproveDesignRevision(ctx, storage.ApproveDesignRevisionCommand{
			DesignID: fx.designID, DesignRevisionID: rev.ID, ActorUserID: rlsUserA,
		})
		return err
	})
	if err != nil {
		t.Fatalf("publish adjacent revision: %v", err)
	}
	return revID
}

func releaseHerrajes(t *testing.T, fx *releaseFixture, revisionID string) map[string]float64 {
	t.Helper()
	var release *storage.ProductionReleaseReadback
	err := releaseTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		var err error
		release, err = fx.store.CreateProductionRelease(ctx, storage.CreateProductionReleaseCommand{
			ProjectID: fx.projectID, DesignRevisionID: revisionID, ActorUserID: rlsUserA,
		})
		return err
	})
	if err != nil {
		t.Fatalf("release: %v", err)
	}
	var payload struct {
		Requirements []domain.MaterialRequirementLine `json:"requirements"`
	}
	if err := fx.admin.QueryRow(context.Background(),
		`SELECT payload FROM production_release_manufacturing_snapshots WHERE release_id = $1`, release.Release.ID,
	).Scan(&payload); err != nil {
		t.Fatal(err)
	}
	quantities := map[string]float64{}
	for _, line := range payload.Requirements {
		if line.Kind == "herrajes" {
			quantities[line.MaterialID] += line.Quantity
		}
	}
	return quantities
}

func TestProductionRelease_GolaRunAcrossAdjacentFurniture(t *testing.T) {
	fx := releaseFixtureWithOpeningHardware(t)
	seedVerifiedGolaProfile(t, fx.store, openingProfileID)
	applyGripStyle(t, fx.store, fx.projectID, golaStyleForAllTypes("Gola L del taller", openingProfileID))
	revisionID := publishAdjacentGolaRevision(t, fx, nil)

	quantities := releaseHerrajes(t, fx, revisionID)
	if math.Abs(quantities[openingHWProfile]-1.164) > 1e-9 || quantities[openingHWSupport] != 4 || quantities[openingHWCap] != 2 {
		t.Fatalf("one run must buy 1.164 m, 4 supports and 2 caps, got %+v", quantities)
	}
}

func TestProductionRelease_GolaRunBreakReleasesPerFurniture(t *testing.T) {
	fx := releaseFixtureWithOpeningHardware(t)
	seedVerifiedGolaProfile(t, fx.store, openingProfileID)
	applyGripStyle(t, fx.store, fx.projectID, golaStyleForAllTypes("Gola L del taller", openingProfileID))
	breaks := []string{"right"}
	revisionID := publishAdjacentGolaRevision(t, fx, &breaks)

	quantities := releaseHerrajes(t, fx, revisionID)
	if math.Abs(quantities[openingHWProfile]-1.128) > 1e-9 || quantities[openingHWSupport] != 6 || quantities[openingHWCap] != 4 {
		t.Fatalf("a cut run releases per furniture (2×0.564 m, 6 supports, 4 caps), got %+v", quantities)
	}
}
