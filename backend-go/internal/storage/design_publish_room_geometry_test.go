package storage_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #1669 PS-6 — the walls SketchUp publishes ride beside the manifest, are
// staged with the session and frozen with the revision; the plan scene
// source reads them back for that exact revision. Negative: walls never
// become manifest content, revision items or furniture instances.

const publishRoomGeometry = `{"spaces":[{"spaceId":"space-cocina","name":"Cocina","walls":[` +
	`{"wallId":"w-a","start":[0,0],"end":[3000,0],"thicknessMm":150,"heightMm":2600,"faceSide":"left"},` +
	`{"wallId":"w-b","start":[3000,0],"end":[3000,2400],"thicknessMm":150,"heightMm":2600,"faceSide":"left"}],` +
	`"openings":[],"utilities":[],"obstacles":[]}],` +
	`"provenance":{"source":"sketchup","measureIntent":"field","capturedAt":"2026-12-01T12:00:00Z"}}`

func publishWithGeometry(t *testing.T, w *designPublishWorld, base *string, geometry json.RawMessage) *domain.DesignRevision {
	t.Helper()
	actor := fiActorA()
	var result *storage.PrepareResult
	if err := fiTx(t, w.fx.store, actor, func(ctx context.Context) error {
		var err error
		result, err = w.fx.store.PrepareDesignPublish(ctx, storage.PrepareDesignPublishCommand{
			DesignID: w.designID, Manifest: manifestFor(w, base, w.fi1, w.fi2), RoomGeometry: geometry, ActorUserID: rlsUserA,
		})
		return err
	}); err != nil {
		t.Fatalf("prepare: %v", err)
	}
	stageAllArtifacts(t, w, result.Session.ID)
	var rev *domain.DesignRevision
	if err := fiTx(t, w.fx.store, actor, func(ctx context.Context) error {
		var err error
		rev, err = w.fx.store.FinalizeDesignPublish(ctx, storage.FinalizeDesignPublishCommand{DesignID: w.designID, SessionID: result.Session.ID, ActorUserID: rlsUserA})
		return err
	}); err != nil {
		t.Fatalf("finalize: %v", err)
	}
	return rev
}

func TestDesignPublish_RoomGeometryFrozenWithRevisionNeverInManifest(t *testing.T) {
	w := newDesignPublishWorld(t)
	ctx := context.Background()
	var furnitureBefore int
	if err := w.fx.admin.QueryRow(ctx, `SELECT count(*) FROM furniture_instances WHERE project_id = $1`, fiSharedProject).Scan(&furnitureBefore); err != nil {
		t.Fatal(err)
	}

	withWalls := publishWithGeometry(t, w, nil, json.RawMessage(publishRoomGeometry))

	// Frozen with the revision, byte-for-byte the JSON object that was sent.
	var stored json.RawMessage
	if err := w.fx.admin.QueryRow(ctx, `SELECT room_geometry FROM design_revisions WHERE id = $1`, withWalls.ID).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	var sent, got map[string]any
	_ = json.Unmarshal([]byte(publishRoomGeometry), &sent)
	_ = json.Unmarshal(stored, &got)
	if sentJSON, gotJSON := mustJSON(t, sent), mustJSON(t, got); sentJSON != gotJSON {
		t.Fatalf("stored room geometry = %s, want %s", gotJSON, sentJSON)
	}

	// Negative: the manifest stays the managed furniture manifest; walls are
	// neither revision items nor furniture instances.
	var manifest string
	if err := w.fx.admin.QueryRow(ctx, `SELECT manifest::text FROM design_publish_sessions WHERE finalized_revision_id = $1`, withWalls.ID).Scan(&manifest); err != nil {
		t.Fatal(err)
	}
	for _, leak := range []string{"w-a", "w-b", "room_geometry", "roomGeometry", "space-cocina", "walls"} {
		if strings.Contains(manifest, leak) {
			t.Fatalf("manifest leaks the walls (%q): %s", leak, manifest)
		}
	}
	if len(withWalls.Items) != 2 {
		t.Fatalf("revision items = %d, want only the 2 furniture units", len(withWalls.Items))
	}
	var furnitureAfter int
	if err := w.fx.admin.QueryRow(ctx, `SELECT count(*) FROM furniture_instances WHERE project_id = $1`, fiSharedProject).Scan(&furnitureAfter); err != nil {
		t.Fatal(err)
	}
	if furnitureAfter != furnitureBefore {
		t.Fatalf("walls created furniture instances: %d → %d", furnitureBefore, furnitureAfter)
	}

	// The plan scene source of that exact revision carries the walls.
	var src *storage.PlanSceneSource
	readTx(t, w, func(ctx context.Context) error {
		var err error
		src, err = w.fx.store.GetPlanSceneSource(ctx, fiSharedProject, withWalls.ID)
		return err
	})
	if len(src.RevisionRoomGeometry) == 0 || !strings.Contains(string(src.RevisionRoomGeometry), `"w-b"`) {
		t.Fatalf("plan scene source lost the revision walls: %s", src.RevisionRoomGeometry)
	}

	// Immutable once published: the trigger rejects the change even for a
	// role that sees the row (the runtime role does not see it outside its
	// tenant context, so the admin connection proves the trigger itself).
	if _, err := w.fx.admin.Exec(ctx, `UPDATE design_revisions SET room_geometry = '{"spaces":[]}' WHERE id = $1`, withWalls.ID); err == nil {
		t.Fatal("room_geometry must be immutable once published")
	}

	// Publishing without walls keeps working and freezes none — the next
	// revision never inherits the previous one's walls.
	base := withWalls.ID
	without := publishWithGeometry(t, w, &base, nil)
	readTx(t, w, func(ctx context.Context) error {
		var err error
		src, err = w.fx.store.GetPlanSceneSource(ctx, fiSharedProject, without.ID)
		return err
	})
	if len(src.RevisionRoomGeometry) != 0 {
		t.Fatalf("a revision published without walls must have none: %s", src.RevisionRoomGeometry)
	}
}

func mustJSON(t *testing.T, value any) string {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}
