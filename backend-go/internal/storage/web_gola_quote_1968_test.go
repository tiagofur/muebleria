package storage_test

import (
	"context"
	"math"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #1968: the gola is chosen in the project before any design exists, so the
// quote of the web charges it, no handle is charged with it, and a gola that
// arrives after the quote is a commercial change.

const (
	golaHandle  = "95000000-0000-0000-0000-0000000019c1"
	golaStrip   = "53000000-0000-0000-0000-0000000019c1"
	golaItalian = "96000000-0000-0000-0000-0000000019c1"
	handleCost  = 30.0
)

// seedGolaFurniture gives the module a door, sides and one handle, with the
// same board price for both materials of the fixture.
func seedGolaFurniture(t *testing.T, fx *designQuoteFixture) {
	t.Helper()
	seedOpeningQuoteContext(t, fx)
	multiOrgExec(t, fx.admin, `
		UPDATE modules SET width_mm=800, height_mm=720, depth_mm=560 WHERE id='`+csModule+`';
		UPDATE material_boards SET board_price=200 WHERE id='`+csMaterial2+`';
		INSERT INTO hardwares (id, code, name, unit, cost_per_unit, organization_id)
		VALUES ('`+golaHandle+`', 'JAL-1968', 'Jaladera barra', 'piece', 30, '`+rlsOrgA+`');
		INSERT INTO option_groups (id, code, name, kind, required, organization_id)
		VALUES ('93000000-0000-0000-0000-0000000019c1', 'JALADERA', 'Jaladera', 'hardware', FALSE, '`+rlsOrgA+`')
		ON CONFLICT (organization_id, code) DO NOTHING;
		INSERT INTO option_groups (id, code, name, kind, required, organization_id)
		VALUES ('93000000-0000-0000-0000-0000000019c2', 'FRENTE', 'Frentes', 'board', FALSE, '`+rlsOrgA+`')
		ON CONFLICT (organization_id, code) DO NOTHING;
		INSERT INTO option_group_members (option_group_id, entity_id, organization_id)
		SELECT id, '`+csMaterial+`', '`+rlsOrgA+`' FROM option_groups WHERE organization_id='`+rlsOrgA+`' AND code='FRENTE';
		INSERT INTO option_group_members (option_group_id, entity_id, organization_id)
		SELECT id, '`+golaHandle+`', '`+rlsOrgA+`' FROM option_groups WHERE organization_id='`+rlsOrgA+`' AND code='JALADERA';
		INSERT INTO hardware_lines (id, module_id, quantity, option_role, organization_id)
		VALUES ('71000000-0000-0000-0000-0000000019c1', '`+csModule+`', 1, 'JALADERA', '`+rlsOrgA+`');
		INSERT INTO project_level_choices (project_id, option_group_code, choice_entity_id, organization_id)
		VALUES ('`+csProject+`', 'JALADERA', '`+golaHandle+`', '`+rlsOrgA+`'), ('`+csProject+`', 'FRENTE', '`+csMaterial+`', '`+rlsOrgA+`');`)
}

// seedItalianGola is a gola made of a board of the workshop: no hardware.
func seedItalianGola(t *testing.T, store *storage.PostgresStore, admin *pgxpool.Pool) {
	t.Helper()
	multiOrgExec(t, admin, `
		INSERT INTO components (id, code, name, placement, length_mm, width_mm, thickness_mm, option_roles, organization_id)
		VALUES ('`+golaStrip+`', 'TIRA-1968', 'Tira gola', 'lateral_izquierdo', 600, 70, 18, '{INTERIOR}', '`+rlsOrgA+`');`)
	height := 70.0
	if err := fiTx(t, store, fiActorA(), func(ctx context.Context) error {
		return store.CreateOpeningProfile(ctx, &domain.OpeningProfile{
			ID: golaItalian, Code: "GOLA-IT", Name: "Gola italiano", GripType: "gola", CrossSectionShape: "flat",
			Material: domain.GolaMaterialMelamine, Positions: []string{domain.GolaPositionTop},
			FrontDiscountTopMm: intPtr(30), ProfileHeightMm: floatPtr(70), ProfileDepthMm: floatPtr(18),
			GeometryOrigin: "Tira de taller", DatasheetStatus: "verified", Active: true,
			BOMMembers: map[string]domain.OpeningBOMMember{
				domain.GolaRoleStrip: {ComponentID: golaStrip, Rule: "interior_width", Unit: "piece", HeightMm: &height},
			},
		})
	}); err != nil {
		t.Fatalf("seed italian gola: %v", err)
	}
}

func webGolaFixture(t *testing.T) *designQuoteFixture {
	t.Helper()
	fx := &designQuoteFixture{quoteLifecycleFixture: setupCommercialSnapshotFixture(t)}
	seedGolaFurniture(t, fx)
	return fx
}

func webQuote(t *testing.T, fx *designQuoteFixture) *domain.QuoteRevision {
	t.Helper()
	var out *storage.CreateInitialQuoteRevisionResult
	if err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) (err error) {
		out, err = fx.store.CreateInitialQuoteRevision(ctx, storage.CreateInitialQuoteRevisionCommand{ProjectID: csProject, ActorUserID: rlsUserA})
		return err
	}); err != nil {
		t.Fatalf("web Q1: %v", err)
	}
	return out.Revision
}

func livePrice(t *testing.T, fx *designQuoteFixture) domain.QuoteBreakdown {
	t.Helper()
	var out domain.QuoteBreakdown
	if err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		project, err := fx.store.GetProjectByID(ctx, csProject)
		if err != nil {
			return err
		}
		catalog, err := fx.store.GetFullCatalog(ctx)
		if err != nil {
			return err
		}
		priced, demand, err := fx.store.PrepareLivePricing(ctx, project, catalog)
		if err != nil {
			return err
		}
		out, err = engine.CalcProjectBreakdownWithProfileDemand(priced, catalog, demand)
		return err
	}); err != nil {
		t.Fatalf("live price: %v", err)
	}
	return out
}

func TestWebQuoteChargesTheGolaTheDesignCharges_1968(t *testing.T) {
	for _, tc := range []struct {
		name, profile string
		// hardware the two furniture of the line buy with the gola.
		hardware float64
	}{
		{"perfil", openingProfileID, 2 * (0.764*100 + 3*10 + 2*5)},
		{"italiano", golaItalian, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			web := webGolaFixture(t)
			before := livePrice(t, web)
			if math.Abs(before.HardwareTotal-2*handleCost) > 1e-6 {
				t.Fatalf("without gola each furniture buys its handle: %v", before.HardwareTotal)
			}
			seed := func(fx *designQuoteFixture) {
				seedVerifiedGolaProfile(t, fx.store, openingProfileID)
				seedItalianGola(t, fx.store, fx.admin)
				applyGripStyle(t, fx.store, csProject, golaStyleForAllTypes("Gola 1968", tc.profile))
			}
			seed(web)
			live := livePrice(t, web)
			quoted := webQuote(t, web).CommercialSnapshot.Breakdown
			if math.Abs(quoted.HardwareTotal-tc.hardware) > 1e-6 {
				t.Fatalf("web hardware = %v, want the gola of two furniture and no handle: %v", quoted.HardwareTotal, tc.hardware)
			}
			if math.Abs(live.SalePrice-quoted.SalePrice) > 1e-6 {
				t.Fatalf("the price on screen is %v and the quote says %v", live.SalePrice, quoted.SalePrice)
			}

			design := setupDesignQuoteFixture(t)
			seedGolaFurniture(t, design)
			seed(design)
			placeDesignItems(t, design, 5000) // apart: no run
			var estimated float64
			var fromDesign *storage.CreateInitialQuoteRevisionResult
			if err := fiTx(t, design.store, fiActorA(), func(ctx context.Context) error {
				projection, err := design.store.GetDesignCommercialProjection(ctx, csProject, design.designID)
				if err != nil {
					return err
				}
				estimated = *projection.Amounts.SaleTotal
				fromDesign, err = createDesignQuote(ctx, design)
				return err
			}); err != nil {
				t.Fatalf("design Q1: %v", err)
			}
			got := fromDesign.Revision.CommercialSnapshot.Breakdown
			if math.Abs(got.SalePrice-quoted.SalePrice) > 1e-6 || math.Abs(got.MaterialsCost-quoted.MaterialsCost) > 1e-6 {
				t.Fatalf("the same furniture costs %+v from the design and %+v from the web", got, quoted)
			}
			if math.Abs(estimated-got.SalePrice) > 1e-6 {
				t.Fatalf("SketchUp estimates %v and its quote says %v", estimated, got.SalePrice)
			}
			if tc.profile == golaItalian && quoted.MaterialsCost == before.MaterialsCost {
				t.Fatal("the italian strip was not charged")
			}
		})
	}
}

// A wall cabinet keeps its handle under a gola of base cabinets.
func TestWebQuoteKeepsTheHandleOfWallCabinets_1968(t *testing.T) {
	fx := webGolaFixture(t)
	multiOrgExec(t, fx.admin, `UPDATE modules SET furniture_type='superior' WHERE id='`+csModule+`';`)
	seedVerifiedGolaProfile(t, fx.store, openingProfileID)
	applyGripStyle(t, fx.store, csProject, golaStyleForAllTypes("Gola en bajos", openingProfileID))
	applyGripStyle(t, fx.store, csProject, &domain.GripStyle{
		Name: "Jaladera alacenas", Zone: domain.GripZoneUpper, Offered: true,
		ByFurnitureType: map[string]domain.GripStyleRecipe{"superior": {Mode: domain.GripModeHandle}},
	})
	snapshot := webQuote(t, fx).CommercialSnapshot
	if len(snapshot.OpeningBOM) != 0 || math.Abs(snapshot.Breakdown.HardwareTotal-2*handleCost) > 1e-6 {
		t.Fatalf("a wall cabinet buys its handle and no gola: hardware=%v opening=%+v", snapshot.Breakdown.HardwareTotal, snapshot.OpeningBOM)
	}
}

// The overhang of a wall cabinet door buys no profile.
func TestWebQuoteOverhangAddsNoProfile_1968(t *testing.T) {
	fx := webGolaFixture(t)
	multiOrgExec(t, fx.admin, `UPDATE modules SET furniture_type='superior' WHERE id='`+csModule+`';`)
	before := livePrice(t, fx)
	applyGripStyle(t, fx.store, csProject, &domain.GripStyle{
		Name: "Rebase", Zone: domain.GripZoneUpper, Offered: true,
		ByFurnitureType: map[string]domain.GripStyleRecipe{"superior": {Mode: domain.GripModeBottomOverhang, OverhangMm: floatPtr(20)}},
	})
	snapshot := webQuote(t, fx).CommercialSnapshot
	if len(snapshot.OpeningBOM) != 0 || math.Abs(snapshot.Breakdown.HardwareTotal-before.HardwareTotal) > 1e-6 {
		t.Fatalf("an overhang buys nothing: %+v", snapshot.Breakdown)
	}
}

// designOfWebQuote places the two furniture of the web line side by side.
func designOfWebQuote(t *testing.T, fx *designQuoteFixture, quote *domain.QuoteRevision) string {
	t.Helper()
	fx.instances = nil
	for _, unit := range quote.CommercialSnapshot.Units {
		fx.instances = append(fx.instances, unit.FurnitureInstanceID)
	}
	var revisionID string
	if err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		design, err := fx.store.CreateDesign(ctx, storage.CreateDesignCommand{ProjectID: csProject, Name: "Cocina", ActorUserID: rlsUserA})
		if err != nil {
			return err
		}
		fx.designID = design.ID
		item := func(id string, x float64) storage.UpdateDesignWorkingCopyItemCommand {
			return storage.UpdateDesignWorkingCopyItemCommand{FurnitureInstanceID: id, FurnitureDefinitionID: csModule,
				Parameters:      map[string]any{"widthMm": 800.0, "heightMm": 720.0, "depthMm": 560.0},
				MaterialChoices: map[string]string{"INTERIOR": csMaterial, "JALADERA": golaHandle, "FRENTE": csMaterial},
				Transform:       domain.Transform3D{TranslationMm: [3]float64{x, 0, 0}}, RoomID: "cocina"}
		}
		if _, err := UpdateWorkingCopyCurrent(ctx, fx.store, storage.UpdateDesignWorkingCopyCommand{
			DesignID: design.ID, SourceType: domain.DesignRevisionSourceSketchup, ActorUserID: rlsUserA,
			Items: []storage.UpdateDesignWorkingCopyItemCommand{item(fx.instances[0], 0), item(fx.instances[1], 800)},
		}); err != nil {
			return err
		}
		revision, err := fx.store.PublishDesignRevision(ctx, storage.PublishDesignRevisionCommand{DesignID: design.ID, SourceType: domain.DesignRevisionSourceSketchup, ActorUserID: rlsUserA})
		if err == nil {
			revisionID = revision.ID
		}
		return err
	}); err != nil {
		t.Fatalf("design of the web quote: %v", err)
	}
	return revisionID
}

func reconcileGola(t *testing.T, fx *designQuoteFixture, quoteID, designRevisionID string) *domain.ReconciliationResult {
	t.Helper()
	var out *domain.ReconciliationResult
	if err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) (err error) {
		out, err = fx.store.ReconcileProject(ctx, csProject, quoteID, designRevisionID)
		return err
	}); err != nil {
		t.Fatalf("reconcile: %v", err)
	}
	return out
}

func openingChanges(result *domain.ReconciliationResult) int {
	changes := 0
	for _, item := range result.Items {
		for _, difference := range item.Differences {
			if difference.Path == domain.DiffPathOpening {
				changes++
			}
		}
	}
	return changes
}

func TestGolaAddedAfterTheQuoteIsACommercialChange_1968(t *testing.T) {
	for name, profile := range map[string]string{"perfil": openingProfileID, "italiano": golaItalian} {
		t.Run(name, func(t *testing.T) {
			fx := webGolaFixture(t)
			seedVerifiedGolaProfile(t, fx.store, openingProfileID)
			seedItalianGola(t, fx.store, fx.admin)
			quote := webQuote(t, fx)
			design := designOfWebQuote(t, fx, quote)
			if result := reconcileGola(t, fx, quote.ID, design); openingChanges(result) != 0 {
				t.Fatalf("nothing changed yet: %+v", result.Items)
			}
			applyGripStyle(t, fx.store, csProject, golaStyleForAllTypes("Gola tardía", profile))
			result := reconcileGola(t, fx, quote.ID, design)
			classified, err := domain.ClassifyReconciliation(result)
			if err != nil {
				t.Fatal(err)
			}
			if openingChanges(result) != 2 || !classified.Summary.RequiresRequote {
				t.Fatalf("both furniture have a gola nobody was charged for: %+v", result.Items)
			}
		})
	}
}

// Furniture side by side share one profile in the design; the quote made
// before it charged one each, and that alone asks for no new quote.
func TestWebQuoteWithGolaMatchesItsDesign_1968(t *testing.T) {
	for name, profile := range map[string]string{"perfil": openingProfileID, "italiano": golaItalian} {
		t.Run(name, func(t *testing.T) {
			fx := webGolaFixture(t)
			seedVerifiedGolaProfile(t, fx.store, openingProfileID)
			seedItalianGola(t, fx.store, fx.admin)
			applyGripStyle(t, fx.store, csProject, golaStyleForAllTypes("Gola inicial", profile))
			quote := webQuote(t, fx)
			result := reconcileGola(t, fx, quote.ID, designOfWebQuote(t, fx, quote))
			if openingChanges(result) != 0 {
				t.Fatalf("the quote already charges this gola: %+v", result.Items)
			}
			applyGripStyle(t, fx.store, csProject, handleStyleForAllTypes("Vuelve la jaladera"))
			if result := reconcileGola(t, fx, quote.ID, latestDesignRevisionID(t, fx)); openingChanges(result) != 2 {
				t.Fatalf("a gola removed after the quote is a change too: %+v", result.Items)
			}
		})
	}
}
