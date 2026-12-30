package storage_test

import (
	"context"
	"errors"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/api"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #1665 PS-2 (ADR-0011) — the plan scene inputs on real PostgreSQL (ephemeral
// DB, organization A's RLS). The release fixture has one quote line of two
// physical units and an approved design revision R3.

const planSceneLine = "60000000-0000-0000-0000-000000000093"

func seedPlanLayout(t *testing.T, fx *releaseFixture) {
	t.Helper()
	if _, err := fx.admin.Exec(context.Background(), `UPDATE projects SET kitchen_layout = $1::jsonb WHERE id = $2`, `{
	  "spaces": [{"id": "space-cocina", "name": "Cocina",
	    "walls": [{"id": "wall-a", "lengthMm": 3000, "angleDeg": 0}, {"id": "wall-b", "lengthMm": 2400, "angleDeg": 90}],
	    "placements": [
	      {"itemId": "`+planSceneLine+`", "instanceIndex": 0, "wallId": "wall-a", "offsetMm": 0, "elevation": "floor"},
	      {"itemId": "`+planSceneLine+`", "instanceIndex": 1, "wallId": "wall-a", "offsetMm": 600, "elevation": "floor"}
	    ]}],
	  "activeSpaceId": "space-cocina"
	}`, fx.projectID); err != nil {
		t.Fatalf("seed kitchen layout: %v", err)
	}
}

func planUnitOrder(t *testing.T, fx *releaseFixture) []string {
	t.Helper()
	rows, err := fx.admin.Query(context.Background(), `
		SELECT furniture_instance_id::text FROM quote_line_furniture_instances
		WHERE quote_line_id = $1 AND state = 'current' ORDER BY created_at, furniture_instance_id`, planSceneLine)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
	}
	return ids
}

func TestPlanSceneDraftFromProyectarAndPhysicalUnits(t *testing.T) {
	fx := setupReleaseFixture(t)
	seedPlanLayout(t, fx)
	var source *storage.PlanSceneSource
	if err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		var err error
		source, err = fx.store.GetPlanSceneSource(ctx, fx.projectID, "")
		return err
	}); err != nil {
		t.Fatalf("draft source: %v", err)
	}
	scene, err := api.ProjectPlanScene(source)
	if err != nil {
		t.Fatal(err)
	}
	if issues := api.PlanSceneIssues(scene); len(issues) != 0 {
		t.Fatalf("draft scene must be valid, got %v", issues)
	}
	if !scene.IsDraft || scene.DesignRevisionId != nil || len(scene.Furniture) != 2 || len(scene.Warnings) != 0 {
		t.Fatalf("draft drifted: draft=%v furniture=%+v warnings=%+v", scene.IsDraft, scene.Furniture, scene.Warnings)
	}
	order := planUnitOrder(t, fx)
	byID := map[string]float64{}
	for _, footprint := range scene.Furniture {
		byID[footprint.FurnitureInstanceId] = footprint.Transform.TranslationMm[0]
		// The server-resolved box (the line's custom dims), never a host box.
		if footprint.FootprintMm.WidthMm != 600 || footprint.FootprintMm.DepthMm != 560 || footprint.FootprintMm.HeightMm != 720 {
			t.Fatalf("footprint box drifted: %+v", footprint.FootprintMm)
		}
	}
	if len(order) != 2 || byID[order[0]] != 0 || byID[order[1]] != 600 {
		t.Fatalf("placement index must follow the line's unit order %v: %v", order, byID)
	}
}

func TestPlanScenePinsTheExactRevision(t *testing.T) {
	fx := setupReleaseFixture(t)
	seedPlanLayout(t, fx)
	var source *storage.PlanSceneSource
	if err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		var err error
		source, err = fx.store.GetPlanSceneSource(ctx, fx.projectID, fx.revR3)
		return err
	}); err != nil {
		t.Fatalf("pinned source: %v", err)
	}
	scene, err := api.ProjectPlanScene(source)
	if err != nil {
		t.Fatal(err)
	}
	if issues := api.PlanSceneIssues(scene); len(issues) != 0 {
		t.Fatalf("pinned scene must be valid, got %v", issues)
	}
	if scene.IsDraft || scene.DesignRevisionId == nil || *scene.DesignRevisionId != fx.revR3 {
		t.Fatalf("scene must pin R3 exactly: draft=%v rev=%v", scene.IsDraft, scene.DesignRevisionId)
	}
	if len(scene.Furniture)+len(scene.Warnings) != 2 {
		t.Fatalf("every revision unit is drawn or reported: furniture=%+v warnings=%+v", scene.Furniture, scene.Warnings)
	}
}

func TestPlanSceneNeverFallsBackOrCrossesTenants(t *testing.T) {
	fx := setupReleaseFixture(t)
	seedPlanLayout(t, fx)
	unknown := "6b000000-0000-4000-8000-0000000000ff"
	err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		_, err := fx.store.GetPlanSceneSource(ctx, fx.projectID, unknown)
		return err
	})
	if !errors.Is(err, domain.ErrDesignRevisionNotFound) {
		t.Fatalf("an unknown revision must be an explicit error (never latest), got %v", err)
	}
	// The manufacturing organization B legitimately reads the shared
	// project's plan (production needs it)…
	manufacturedBy(t, fx.admin, rlsOrgB)
	err = fiTx(t, fx.store, fiActorB(), func(ctx context.Context) error {
		_, err := fx.store.GetPlanSceneSource(ctx, fx.projectID, fx.revR3)
		return err
	})
	if err != nil {
		t.Fatalf("the manufacturing organization must read the pinned plan, got %v", err)
	}
	// …but a project of organization A alone is invisible to B (RLS: the
	// same answer as a missing project).
	err = fiTx(t, fx.store, fiActorB(), func(ctx context.Context) error {
		_, err := fx.store.GetPlanSceneSource(ctx, fiProjectAOnly, "")
		return err
	})
	if !errors.Is(err, storage.ErrPlanSceneProjectNotFound) {
		t.Fatalf("organization B must not see an A-only project's plan, got %v", err)
	}
}
