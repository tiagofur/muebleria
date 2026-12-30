package storage_test

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// La fábrica libera la obra de una tienda con el pedido aceptado (#456), con
// PostgreSQL real y el rol de la aplicación.

type releaseOrderFixture struct {
	*manufacturingOrderFixture
	designID, revisionID string
}

// design is an approved design of the store with the units of the quote.
func newReleaseOrderFixture(t *testing.T) *releaseOrderFixture {
	t.Helper()
	fx := &releaseOrderFixture{manufacturingOrderFixture: newManufacturingOrderFixture(t)}
	fx.revisionID = fx.approveDesign(t, nil)
	return fx
}

func (fx *releaseOrderFixture) approveDesign(t *testing.T, change func(*storage.UpdateDesignWorkingCopyItemCommand)) string {
	t.Helper()
	items := []storage.UpdateDesignWorkingCopyItemCommand{}
	rows, err := fx.admin.Query(fx.ctx, `SELECT furniture_instance_id, furniture_definition_id, parameters, material_choices FROM quote_revision_items
		WHERE quote_revision_id=$1 ORDER BY furniture_instance_id`, fx.quoteID)
	fx.must(t, err)
	defer rows.Close()
	for rows.Next() {
		item := storage.UpdateDesignWorkingCopyItemCommand{Transform: domain.Transform3D{TranslationMm: [3]float64{float64(700 * len(items)), 0, 0}}}
		var parameters, choices []byte
		fx.must(t, rows.Scan(&item.FurnitureInstanceID, &item.FurnitureDefinitionID, &parameters, &choices))
		fx.must(t, json.Unmarshal(parameters, &item.Parameters))
		fx.must(t, json.Unmarshal(choices, &item.MaterialChoices))
		if change != nil {
			change(&item)
		}
		items = append(items, item)
	}
	var revisionID string
	fx.in(t, rlsOrgC, func(ctx context.Context) {
		if fx.designID == "" {
			design, err := fx.store.CreateDesign(ctx, storage.CreateDesignCommand{ProjectID: fx.projectID, Name: "Cocina", ActorUserID: rlsUserC})
			if err != nil {
				t.Fatalf("design: %v", err)
			}
			fx.designID = design.ID
		}
		if _, err := UpdateWorkingCopyCurrent(ctx, fx.store, storage.UpdateDesignWorkingCopyCommand{DesignID: fx.designID, SourceType: domain.DesignRevisionSourceSketchup,
			Items: items, ActorUserID: rlsUserC}); err != nil {
			t.Fatalf("working copy: %v", err)
		}
		revision, err := fx.store.PublishDesignRevision(ctx, storage.PublishDesignRevisionCommand{DesignID: fx.designID, BaseRevisionID: fx.revisionID, SourceType: domain.DesignRevisionSourceSketchup, ActorUserID: rlsUserC})
		if err != nil {
			t.Fatalf("publish design: %v", err)
		}
		if _, err := fx.store.ApproveDesignRevision(ctx, storage.ApproveDesignRevisionCommand{DesignID: fx.designID, DesignRevisionID: revision.ID, ActorUserID: rlsUserC}); err != nil {
			t.Fatalf("approve design: %v", err)
		}
		revisionID = revision.ID
	})
	return revisionID
}

func (fx *releaseOrderFixture) release(organizationID, revisionID, quoteID string) (*storage.ProductionReleaseReadback, error) {
	actor := fx.actor(organizationID)
	var out *storage.ProductionReleaseReadback
	err := fx.store.WithinTenantTx(storage.WithConsistentCatalogTx(fx.ctx), storage.TenantActor{UserID: actor.UserID, OrganizationID: organizationID, MembershipID: actor.MembershipID},
		func(ctx context.Context) error {
			var err error
			out, err = fx.store.CreateProductionRelease(ctx, storage.CreateProductionReleaseCommand{ProjectID: fx.projectID, DesignRevisionID: revisionID, QuoteRevisionID: quoteID, ActorUserID: actor.UserID})
			return err
		})
	return out, err
}

func TestReleaseOfAnOrderBelongsToTheFactory(t *testing.T) {
	fx := newReleaseOrderFixture(t)
	refused := func(why string, want error) {
		t.Helper()
		if _, err := fx.release(rlsOrgA, fx.revisionID, ""); !errors.Is(err, want) {
			t.Fatalf("%s: %v", why, err)
		}
	}
	refused("without an order", domain.ErrReleaseOrderRequired)
	order := fx.mustSend(t)
	refused("just sent", domain.ErrReleaseOrderRequired)
	order = fx.mustMove(t, order, domain.ManufacturingOrderStartReview, "")
	refused("under review", domain.ErrReleaseOrderRequired)
	order = fx.mustMove(t, order, domain.ManufacturingOrderAccept, "")
	if _, err := fx.release(rlsOrgA, fx.revisionID, fx.projectID); !errors.Is(err, domain.ErrReleaseOrderQuote) {
		t.Fatalf("another quote: %v", err)
	}

	// The style of the project says nothing of furniture without fronts.
	fx.exec(t, `UPDATE projects SET grip_snapshot='{"styleId":"s","styleName":"Rebasada","frozenAt":"2026-12-30T00:00:00Z","recipes":{
		"inferior":{"mode":"bottom_overhang","overhangMm":20},"superior":{"mode":"bottom_overhang","overhangMm":20},"alto":{"mode":"bottom_overhang","overhangMm":20}}}' WHERE id=$1`, fx.projectID)

	// The preflight opens its own consistent transaction.
	actor := storage.TenantActor{UserID: fx.actor(rlsOrgA).UserID, OrganizationID: rlsOrgA, MembershipID: fx.actor(rlsOrgA).MembershipID}
	preflight, err := fx.store.EvaluateDesignRevisionPreflight(storage.WithTenantActorCtx(fx.ctx, actor), fx.designID, fx.revisionID, "")
	if err != nil || preflight.Status != domain.ManufacturingPreflightReady {
		t.Fatalf("preflight = %+v %v", preflight, err)
	}
	out, err := fx.release(rlsOrgA, fx.revisionID, "")
	if err != nil {
		t.Fatalf("release: %v", err)
	}
	if out.Release.OrganizationID != rlsOrgA || out.Release.QuoteRevisionID != fx.quoteID || out.Staleness.ManufacturingStale {
		t.Fatalf("release = %+v %+v", out.Release, out.Staleness)
	}
	read := func(organizationID string) (snapshot *storage.ReleaseManufacturingSnapshot, err error) {
		fx.in(t, organizationID, func(ctx context.Context) {
			snapshot, err = fx.store.GetProductionReleaseManufacturingSnapshot(ctx, fx.projectID, out.Release.ID)
		})
		return
	}
	mine, err := read(rlsOrgA)
	if err != nil {
		t.Fatalf("the factory reads its snapshot: %v", err)
	}
	if len(mine.Units) != 3 {
		t.Fatalf("units = %d", len(mine.Units))
	}
	raw, _ := json.Marshal(mine)
	owners := func(table string, organizationID string) []string {
		var ids []string
		rows, err := fx.admin.Query(fx.ctx, `SELECT id::text FROM `+table+` WHERE organization_id=$1`, organizationID)
		fx.must(t, err)
		defer rows.Close()
		for rows.Next() {
			var id string
			fx.must(t, rows.Scan(&id))
			ids = append(ids, id)
		}
		return ids
	}
	for _, table := range []string{"modules", "material_boards"} {
		for _, id := range owners(table, rlsOrgC) {
			if strings.Contains(string(raw), id) {
				t.Errorf("the release uses %s %s of the store", table, id)
			}
		}
	}
	if !strings.Contains(string(raw), publicationModule) || !strings.Contains(string(raw), publicationSecond) {
		t.Errorf("the release does not name the products of the factory")
	}
	// The store knows it was released, and not how it is made.
	if _, err := read(rlsOrgC); !errors.Is(err, storage.ErrReleaseSnapshotUnavailable) {
		t.Fatalf("the store reads the manufacturing facts: %v", err)
	}
	fx.in(t, rlsOrgC, func(ctx context.Context) {
		list, err := fx.store.ListProjectProductionReleases(ctx, fx.projectID)
		if err != nil || len(list) != 1 {
			t.Errorf("the store lists %d releases: %v", len(list), err)
		}
	})
	audit := releaseAuditEvents(t, fx.admin, "production_release_created")
	if len(audit) != 1 || audit[0]["manufacturing_order_id"] != order.ID {
		t.Fatalf("audit = %v", audit)
	}

	// The work and its engineering follow with the factory.
	fx.in(t, rlsOrgA, func(ctx context.Context) {
		if _, err := fx.store.GetReleaseWork(ctx, fx.projectID, out.Release.ID); err != nil {
			t.Errorf("work: %v", err)
		}
		if _, err := fx.store.StartReleaseEngineering(ctx, storage.StartReleaseEngineeringCommand{ProjectID: fx.projectID, ReleaseID: out.Release.ID, ActorUserID: fx.actor(rlsOrgA).UserID}); err != nil {
			t.Errorf("engineering: %v", err)
		}
	})

	// Cancelled, there is nothing to release again.
	if _, err := fx.moveAs(domain.ManufacturingOrderFactory, order, domain.ManufacturingOrderCancel, "No llegamos"); err != nil {
		t.Fatalf("cancel: %v", err)
	}
	refused("cancelled", domain.ErrReleaseOrderRequired)
	if _, err := fx.release(rlsOrgC, fx.revisionID, fx.quoteID); !errors.Is(err, domain.ErrReleaseByManufacturer) {
		t.Fatalf("the store releases what the factory makes: %v", err)
	}
}

func TestReleaseOfAnOrderStopsWhatTheFactoryDidNotAccept(t *testing.T) {
	fx := newReleaseOrderFixture(t)
	order := fx.mustMove(t, fx.mustSend(t), domain.ManufacturingOrderStartReview, "")
	fx.mustMove(t, order, domain.ManufacturingOrderAccept, "")
	var black string
	fx.must(t, fx.admin.QueryRow(fx.ctx, `SELECT id::text FROM material_boards WHERE organization_id=$1 AND code='NEGRO'`, rlsOrgC).Scan(&black))
	repainted := fx.approveDesign(t, func(item *storage.UpdateDesignWorkingCopyItemCommand) {
		item.MaterialChoices = map[string]string{"CUERPO": black}
	})
	var gate *domain.ReleaseCommercialGateError
	if _, err := fx.release(rlsOrgA, repainted, ""); !errors.As(err, &gate) {
		t.Fatalf("another material: %v", err)
	}
	// The database holds the same rule without the application.
	insert := `INSERT INTO production_releases (organization_id, project_id, release_number, design_revision_id, quote_revision_id, manufacturing_fingerprint, status, released_by)
		VALUES ($1, $2, 9, $3, NULLIF($4, '')::uuid, 'sha256-' || repeat('0', 64), 'active', $5)`
	withRLSActor(t, fx.app, rlsOrgC, rlsUserC, func(tx pgx.Tx) {
		if _, err := tx.Exec(fx.ctx, insert, rlsOrgC, fx.projectID, fx.revisionID, fx.quoteID, rlsUserC); err == nil || !strings.Contains(err.Error(), "42501") {
			t.Errorf("the store inserts a release: %v", err)
		}
	})
	for name, quote := range map[string]string{"no quote": "", "the quote of the order": fx.quoteID} {
		var err error
		withRLSActor(t, fx.app, rlsOrgA, fx.actor(rlsOrgA).UserID, func(tx pgx.Tx) {
			_, err = tx.Exec(fx.ctx, insert, rlsOrgA, fx.projectID, fx.revisionID, quote, fx.actor(rlsOrgA).UserID)
		})
		if quote != "" && err != nil || quote == "" && (err == nil || !strings.Contains(err.Error(), "42501")) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestManufacturerReleasesOrdersMigration(t *testing.T) {
	fx := newReleaseOrderFixture(t)
	for _, file := range []string{"000236_store_does_not_release.down", "000235_manufacturer_releases_orders.down", "000235_manufacturer_releases_orders.up", "000236_store_does_not_release.up"} {
		sql, err := os.ReadFile("../../db/migration/" + file + ".sql")
		fx.must(t, err)
		fx.exec(t, string(sql))
	}
	order := fx.mustMove(t, fx.mustSend(t), domain.ManufacturingOrderStartReview, "")
	fx.mustMove(t, order, domain.ManufacturingOrderAccept, "")
	if _, err := fx.release(rlsOrgA, fx.revisionID, ""); err != nil {
		t.Fatalf("after down and up: %v", err)
	}
}
