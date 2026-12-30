package storage_test

import (
	"context"
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #1963: the measure chosen from the catalog is what the customer pays for, so
// Q1 and the summary the SketchUp plugin places must carry that size, never the
// module's base size.
func TestQuotedSize_FollowsChosenMeasure(t *testing.T) {
	const (
		narrow      = "72000000-0000-0000-0000-0000000063a1"
		otherModule = "50000000-0000-0000-0000-0000000063b1"
		foreign     = "72000000-0000-0000-0000-0000000063b2"
	)
	for _, tc := range []struct {
		name, preset, customDims string
		want                     [3]float64
		// refused: the preset gate stops Q1, so only the summary carries a size.
		refused bool
	}{
		{"chosen measure", narrow, "NULL", [3]float64{300, 700, 500}, false},
		{"empty own size is no own size", narrow, "'{}'", [3]float64{300, 700, 500}, false},
		{"own size wins", narrow, `'{"widthMm":450,"heightMm":710,"depthMm":510}'`, [3]float64{450, 710, 510}, false},
		{"measure of another furniture", foreign, "NULL", [3]float64{600, 720, 560}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			base := setupDesignsTestFixture(t)
			fx := &quoteLifecycleFixture{rlsFixture: base, projectID: fiProjectAOnly}
			multiOrgExec(t, base.admin, `
				INSERT INTO modules (id, code, name, width_mm, height_mm, depth_mm, organization_id)
				VALUES ('`+otherModule+`', 'OTHER-1963', 'Otro mueble', 900, 900, 600, '`+rlsOrgA+`');
				INSERT INTO module_presets (id, module_id, name, width_mm, height_mm, depth_mm, organization_id) VALUES
				('`+narrow+`', '`+fiModuleA+`', '300', 300, 700, 500, '`+rlsOrgA+`'),
				('`+foreign+`', '`+otherModule+`', '900', 900, 900, 600, '`+rlsOrgA+`');
				INSERT INTO project_items (id, project_id, module_id, quantity, measure_preset_id, custom_dims, organization_id)
				VALUES ('`+qlLineA+`', '`+fiProjectAOnly+`', '`+fiModuleA+`', 1, '`+tc.preset+`', `+tc.customDims+`, '`+rlsOrgA+`');`)
			seedBodyChoice(t, base, qlLineA)

			if tc.refused {
				err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
					_, txErr := fx.store.CreateInitialQuoteRevision(ctx, storage.CreateInitialQuoteRevisionCommand{ProjectID: fx.projectID, ActorUserID: rlsUserA})
					return txErr
				})
				if err == nil || !strings.Contains(err.Error(), "preset") {
					t.Fatalf("a measure of another furniture must be refused, got %v", err)
				}
				if err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
					_, txErr := fx.store.MaterializeQuoteLine(ctx, storage.MaterializeQuoteLineCommand{ProjectID: fx.projectID, QuoteLineID: qlLineA, ActorUserID: rlsUserA})
					return txErr
				}); err != nil {
					t.Fatalf("materialize: %v", err)
				}
			} else {
				createInitialRevision(t, fx)
				params := listRevisions(t, fx)[0].Items[0].Parameters
				if got := [3]any{params["widthMm"], params["heightMm"], params["depthMm"]}; got != [3]any{tc.want[0], tc.want[1], tc.want[2]} {
					t.Fatalf("Q1 size = %v, want %v", got, tc.want)
				}
			}

			var summaries []storage.FurnitureInstanceSummary
			if err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
				var txErr error
				summaries, txErr = fx.store.ListFurnitureInstanceSummariesByProject(ctx, fx.projectID, false)
				return txErr
			}); err != nil {
				t.Fatalf("list summaries: %v", err)
			}
			if len(summaries) != 1 || summaries[0].DisplayDims == nil {
				t.Fatalf("expected one sized summary, got %+v", summaries)
			}
			dims := summaries[0].DisplayDims
			if got := [3]float64{float64(dims.WidthMm), float64(dims.HeightMm), float64(dims.DepthMm)}; got != tc.want {
				t.Fatalf("plugin size = %v, want %v", got, tc.want)
			}
		})
	}
}
