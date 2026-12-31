package storage_test

import (
	"context"
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #1964: the gola made of the workshop's own board releases too when the sides
// carry only their position, and the strip reaches the cut list of each unit.
func TestProductionRelease_ItalianGolaWithSidesWithoutRole(t *testing.T) {
	fx := releaseFixtureWithDoorRole(t, "FRENTES")
	multiOrgExec(t, fx.admin, `UPDATE components SET construction = NULL WHERE code LIKE 'OPEN-LAT-%';
		INSERT INTO option_groups (id, code, name, kind, required, organization_id)
		VALUES ('93000000-0000-0000-0000-0000000019c4', 'FRENTES', 'Frentes', 'board', TRUE, '`+rlsOrgA+`');`)
	seedItalianGola(t, fx.store, fx.admin)
	applyGripStyle(t, fx.store, fx.projectID, golaStyleForAllTypes("Gola italiano", golaItalian))
	quoted := requoteWithGola(t, fx)

	var demand *storage.ReleaseCuttingDemandView
	if err := releaseTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		preflight, err := fx.store.EvaluateDesignRevisionPreflight(ctx, fx.designID, fx.revR3, quoted.ID)
		if err != nil {
			return err
		}
		if preflight.Status != domain.ManufacturingPreflightReady {
			t.Fatalf("italian gola must not block: %+v", preflight.Issues)
		}
		release, err := fx.store.CreateProductionRelease(ctx, storage.CreateProductionReleaseCommand{
			ProjectID: fx.projectID, DesignRevisionID: fx.revR3, QuoteRevisionID: quoted.ID, ActorUserID: rlsUserA,
		})
		if err != nil {
			return err
		}
		demand, err = fx.store.GetProjectProductionReleaseCuttingDemand(ctx, fx.projectID, release.Release.ID)
		return err
	}); err != nil {
		t.Fatalf("release: %v", err)
	}
	for _, unit := range demand.Units {
		strips := 0
		for _, piece := range unit.Pieces {
			if strings.HasPrefix(piece.PartID, "opening-strip-") {
				strips += piece.Quantity
			}
		}
		if strips != 1 {
			t.Fatalf("unit %s cuts %d strips, want 1: %+v", unit.FurnitureInstanceID, strips, unit.Pieces)
		}
	}
	if len(demand.Units) != 2 {
		t.Fatalf("units = %d, want 2", len(demand.Units))
	}
}
