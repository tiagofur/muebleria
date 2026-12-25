package storage_test

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

const innerShelf = "71000000-0000-0000-0000-0000000018e3"

func innerShelfAt(id string, height float64) domain.DesignInnerOccurrence {
	return domain.DesignInnerOccurrence{ComponentInstanceID: id, PositionMm: &[3]*float64{nil, nil, floatPtr(height)}}
}

// #1863, the whole commercial cycle over real PostgreSQL: moving a shelf is a
// manufacturing change nobody requotes; adding one is a difference with what
// was sold, the requote charges for it and leaves both sides in agreement.
func TestInnerEditsQuoteCycle_1863(t *testing.T) {
	fx := setupDesignQuoteFixture(t)
	multiOrgExec(t, fx.admin, `
		INSERT INTO structures (id, code, name, width_mm, height_mm, depth_mm, organization_id)
		VALUES ('`+csStructure+`', 'CS-STRUCT-IE', 'Estructura IE', 800, 720, 560, '`+rlsOrgA+`');
		UPDATE modules SET structure_id='`+csStructure+`' WHERE id='`+csModule+`';
		INSERT INTO components (id, code, name, placement, length_mm, width_mm, length_formula, width_formula, thickness_mm, option_roles, organization_id)
		VALUES ('`+innerShelf+`', 'CS-SHELF', 'Entrepaño CS', 'interno', 760, 500, 'PW - 40', 'PD - 60', 18, '{INTERIOR}', '`+rlsOrgA+`');
		INSERT INTO module_components (module_id, component_id, quantity, organization_id)
		VALUES ('`+csModule+`', '`+innerShelf+`', 1, '`+rlsOrgA+`');`)
	const template = "mod-" + innerShelf
	own := template + "-copy-0"

	base := ""
	// publish freezes a design revision whose first unit carries the edits.
	publish := func(occurrences ...domain.DesignInnerOccurrence) string {
		t.Helper()
		edits := &domain.DesignInnerEdits{}
		if len(occurrences) > 0 {
			edits.Components = map[string][]domain.DesignInnerOccurrence{template: occurrences}
		}
		err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
			items := []storage.UpdateDesignWorkingCopyItemCommand{}
			for i, instance := range fx.instances {
				item := storage.UpdateDesignWorkingCopyItemCommand{
					FurnitureInstanceID: instance, FurnitureDefinitionID: csModule,
					Parameters:      map[string]any{"widthMm": 800.0, "heightMm": 720.0, "depthMm": 560.0},
					MaterialChoices: map[string]string{"INTERIOR": csMaterial},
				}
				if i == 0 {
					item.InnerEdits = edits
				}
				items = append(items, item)
			}
			if _, err := UpdateWorkingCopyCurrent(ctx, fx.store, storage.UpdateDesignWorkingCopyCommand{
				DesignID: fx.designID, SourceType: domain.DesignRevisionSourceSketchup, ActorUserID: rlsUserA, Items: items,
			}); err != nil {
				return err
			}
			revision, err := fx.store.PublishDesignRevision(ctx, storage.PublishDesignRevisionCommand{
				DesignID: fx.designID, SourceType: domain.DesignRevisionSourceSketchup, ActorUserID: rlsUserA,
				BaseRevisionID: base,
			})
			if err != nil {
				return err
			}
			base = revision.ID
			return nil
		})
		if err != nil {
			t.Fatalf("publish: %v", err)
		}
		return base
	}
	projected := func() (sale float64) {
		t.Helper()
		err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
			projection, err := fx.store.GetDesignCommercialProjection(ctx, csProject, fx.designID)
			if err != nil {
				return err
			}
			if projection.Amounts == nil || projection.Amounts.SaleTotal == nil {
				return fmt.Errorf("projection is not priceable: %+v", projection)
			}
			fx.version, fx.fingerprint = projection.WorkingVersion, projection.WorkingFingerprint
			sale = *projection.Amounts.SaleTotal
			return nil
		})
		if err != nil {
			t.Fatalf("projection: %v", err)
		}
		return sale
	}
	differences := func(quoteID, designRevisionID string) (paths []string, requote bool) {
		t.Helper()
		err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
			result, err := fx.store.ReconcileProject(ctx, csProject, quoteID, designRevisionID)
			if err != nil {
				return err
			}
			for _, item := range result.Items {
				if item.FurnitureInstanceID != fx.instances[0] && item.Status != domain.ReconciliationStatusSynced {
					t.Errorf("the unedited unit must stay in agreement: %+v", item)
				}
				for _, difference := range item.Differences {
					paths = append(paths, difference.Path)
				}
			}
			classification, err := domain.ClassifyReconciliation(result)
			if err != nil {
				return err
			}
			requote = classification.Summary.RequiresRequote
			return nil
		})
		if err != nil {
			t.Fatalf("reconcile: %v", err)
		}
		return paths, requote
	}
	requote := func(quoteID, designRevisionID string) (*storage.RequoteProjectQuoteResult, error) {
		var result *storage.RequoteProjectQuoteResult
		err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
			var err error
			result, err = fx.store.RequoteProjectQuote(ctx, storage.RequoteProjectQuoteCommand{
				ProjectID: csProject, BaseQuoteRevisionID: quoteID, DesignRevisionID: designRevisionID, ActorUserID: rlsUserA,
			})
			return err
		})
		return result, err
	}

	publish()
	plainSale := projected()
	var q1 string
	if err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		result, err := createDesignQuote(ctx, fx)
		if err != nil {
			return err
		}
		q1 = result.Revision.ID
		return nil
	}); err != nil {
		t.Fatalf("Q1: %v", err)
	}
	publishRevision(t, fx.quoteLifecycleFixture, q1)

	moved := publish(innerShelfAt(own, 400))
	if sale := projected(); sale != plainSale {
		t.Fatalf("moving is free: %v → %v", plainSale, sale)
	}
	if paths, needsRequote := differences(q1, moved); needsRequote || len(paths) != 1 || paths[0] != "innerEdits.layout" {
		t.Fatalf("moved: paths=%v requote=%v", paths, needsRequote)
	}
	if _, err := requote(q1, moved); !errors.Is(err, domain.ErrRequoteNoCommercialChange) {
		t.Fatalf("a move has nothing to requote, got %v", err)
	}

	added := publish(innerShelfAt(own, 400), innerShelfAt("ci-added", 560))
	addedSale := projected()
	if addedSale <= plainSale {
		t.Fatalf("the added shelf is not charged: %v → %v", plainSale, addedSale)
	}
	if paths, needsRequote := differences(q1, added); !needsRequote || len(paths) != 2 || paths[1] != "innerEdits.parts."+template {
		t.Fatalf("added: paths=%v requote=%v", paths, needsRequote)
	}
	second, err := requote(q1, added)
	if err != nil {
		t.Fatalf("requote: %v", err)
	}
	snapshot := second.Revision.CommercialSnapshot
	if snapshot == nil || snapshot.Breakdown.SalePrice != addedSale {
		t.Fatalf("Q2 must charge the projected total %v: %+v", addedSale, snapshot)
	}
	for _, unit := range snapshot.Units {
		if edited := !unit.PricingContext.InnerEdits.IsEmpty(); edited != (unit.FurnitureInstanceID == fx.instances[0]) {
			t.Fatalf("only the edited unit freezes edits: %+v", unit)
		}
	}
	if paths, needsRequote := differences(second.Revision.ID, added); needsRequote || len(paths) != 0 {
		t.Fatalf("after the requote both sides agree: %v", paths)
	}

	// The live lines and a later price refresh keep pricing the edited unit.
	if err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		project, err := fx.store.GetProjectByID(ctx, csProject)
		if err != nil {
			return err
		}
		if err := fx.store.MarkDesignDimsAuthoritative(ctx, project); err != nil {
			return err
		}
		edited := 0
		for _, item := range project.Items {
			if !item.InnerEdits.IsEmpty() {
				edited++
			}
		}
		if edited != 1 {
			t.Errorf("live lines with edits = %d, want 1", edited)
		}
		return nil
	}); err != nil {
		t.Fatalf("live lines: %v", err)
	}
	publishRevision(t, fx.quoteLifecycleFixture, second.Revision.ID)
	if err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		preview, err := fx.store.PriceRefreshQuoteRevision(ctx, storage.PriceRefreshQuoteCommand{
			ProjectID: csProject, BaseQuoteRevisionID: second.Revision.ID, DryRun: true, ActorUserID: rlsUserA, RequestID: "inner-refresh",
		})
		if err != nil {
			return err
		}
		if preview.Changed || preview.NewSaleTotal != addedSale {
			t.Errorf("same catalog, same price: %+v", preview)
		}
		return nil
	}); err != nil {
		t.Fatalf("price refresh: %v", err)
	}

	// Undoing the sold shelf is a commercial difference as well.
	if paths, needsRequote := differences(second.Revision.ID, publish()); !needsRequote || len(paths) != 2 {
		t.Fatalf("undone: paths=%v requote=%v", paths, needsRequote)
	}
}
