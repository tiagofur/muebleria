package application_test

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"github.com/google/uuid"

	"github.com/tiagofur/muebles-backend/internal/application"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// rebaseRelease registers a published release whose manifest holds one
// resource per definition (#1833 helpers).
func rebaseRelease(store *mockOverlayStore, definitions ...string) uuid.UUID {
	id := uuid.New()
	store.releases[id] = &domain.LibraryRelease{ID: id, Status: domain.ReleaseStatusPublished}
	manifest := &domain.LibraryManifest{}
	for _, definition := range definitions {
		hash := "sha256:" + uuid.NewString()
		store.blobs[hash] = &domain.ResourceBlob{SHA256: hash, Content: json.RawMessage(definition)}
		manifest.Resources = append(manifest.Resources, domain.ManifestResourceRef{Kind: "module_defaults", ID: uuid.New(), DefinitionHash: hash})
	}
	store.manifests[id] = manifest
	return id
}

func flatOverrides(t *testing.T, raw json.RawMessage) map[string]any {
	t.Helper()
	var nested map[string]any
	if err := json.Unmarshal(raw, &nested); err != nil {
		t.Fatalf("overrides: %v", err)
	}
	flat := map[string]any{}
	domain.FlattenMap("", nested, flat)
	return flat
}

// A6: the consolidation of a second rebase applies only that rebase's
// resolutions. Before #1833 it re-applied every resolved conflict of the
// overlay, so a value resolved in the FIRST rebase came back over the one the
// factory set afterwards.
func TestOverlayService_SecondRebaseDoesNotReapplyEarlierResolutions(t *testing.T) {
	ctx := context.Background()
	store := newMockOverlayStore()
	svc := application.NewOverlayService(store)
	orgID, overlayID, user := uuid.New(), uuid.New(), uuid.New()

	r0 := rebaseRelease(store, `{"parameters": {"panelThickness": 15, "toeKick": 100}}`)
	r1 := rebaseRelease(store, `{"parameters": {"panelThickness": 16, "toeKick": 100}}`)
	r2 := rebaseRelease(store, `{"parameters": {"panelThickness": 16, "toeKick": 110}}`)
	store.overlays[overlayID] = &domain.LibraryOverlay{
		ID: overlayID, OrganizationID: orgID, BaseReleaseID: r0, Status: "active", Version: 1,
		Overrides: json.RawMessage(`{"parameters.panelThickness": 18}`),
	}

	// Rebase 1: panelThickness collides; the factory settles on 20.
	first, err := svc.ExecuteRebase(ctx, overlayID, orgID, r1)
	if err != nil || len(first.Conflicts) != 1 {
		t.Fatalf("first rebase: %v %+v", err, first)
	}
	if _, err := svc.ResolveConflict(ctx, application.ResolveConflictParams{
		OverlayID: overlayID, ConflictID: first.Conflicts[0].ID, OrgID: orgID,
		Action: domain.ResolutionCustomValue, CustomValue: 20.0, ResolvedBy: &user,
	}); err != nil {
		t.Fatalf("resolve first: %v", err)
	}

	// The factory later moves panelThickness to 25 and customizes toeKick.
	if err := svc.UpdateOverrides(ctx, overlayID, orgID, store.overlays[overlayID].Version,
		json.RawMessage(`{"parameters.panelThickness": 25, "parameters.toeKick": 120}`), nil); err != nil {
		t.Fatalf("update overrides: %v", err)
	}

	// Rebase 2: only toeKick collides.
	second, err := svc.ExecuteRebase(ctx, overlayID, orgID, r2)
	if err != nil || len(second.Conflicts) != 1 || second.Conflicts[0].Path != "parameters.toeKick" {
		t.Fatalf("second rebase: %v %+v", err, second)
	}
	if _, err := svc.ResolveConflict(ctx, application.ResolveConflictParams{
		OverlayID: overlayID, ConflictID: second.Conflicts[0].ID, OrgID: orgID,
		Action: domain.ResolutionKeepCustom, ResolvedBy: &user,
	}); err != nil {
		t.Fatalf("resolve second: %v", err)
	}

	overlay := store.overlays[overlayID]
	if overlay.Status != "active" || overlay.BaseReleaseID != r2 {
		t.Fatalf("overlay not consolidated on r2: %+v", overlay)
	}
	got := flatOverrides(t, overlay.Overrides)
	if got["parameters.panelThickness"] != 25.0 {
		t.Fatalf("panelThickness = %v: the first rebase's resolution (20) was re-applied over the current 25", got["parameters.panelThickness"])
	}
	if got["parameters.toeKick"] != 120.0 {
		t.Fatalf("toeKick = %v, want the kept custom 120", got["parameters.toeKick"])
	}
}

// M4: every rebase write bumps the version, so a client still holding the
// version from before the rebase cannot overwrite the merged overrides.
func TestOverlayService_PreRebaseVersionCannotOverwriteTheMerge(t *testing.T) {
	ctx := context.Background()
	store := newMockOverlayStore()
	svc := application.NewOverlayService(store)
	orgID, overlayID := uuid.New(), uuid.New()

	r0 := rebaseRelease(store, `{"parameters": {"toeKick": 100}}`)
	r1 := rebaseRelease(store, `{"parameters": {"toeKick": 100, "panelThickness": 16}}`)
	store.overlays[overlayID] = &domain.LibraryOverlay{
		ID: overlayID, OrganizationID: orgID, BaseReleaseID: r0, Status: "active", Version: 3,
		Overrides: json.RawMessage(`{"parameters.toeKick": 120}`),
	}
	if res, err := svc.ExecuteRebase(ctx, overlayID, orgID, r1); err != nil || res.HasConflicts {
		t.Fatalf("clean rebase: %v %+v", err, res)
	}
	if store.overlays[overlayID].Version == 3 {
		t.Fatal("the rebase must bump the overlay version")
	}
	err := svc.UpdateOverrides(ctx, overlayID, orgID, 3, json.RawMessage(`{"parameters.toeKick": 90}`), nil)
	if !errors.Is(err, storage.ErrVersionConflict) {
		t.Fatalf("pre-rebase version must conflict, got %v", err)
	}
}

// M5: an unreadable definition or overrides document fails the rebase loudly
// instead of merging against missing values or an empty {}.
func TestOverlayService_ExecuteRebase_FailsLoudOnUnreadableInputs(t *testing.T) {
	ctx := context.Background()

	t.Run("missing definition blob", func(t *testing.T) {
		store := newMockOverlayStore()
		svc := application.NewOverlayService(store)
		orgID, overlayID := uuid.New(), uuid.New()
		r0 := rebaseRelease(store, `{"parameters": {"toeKick": 100}}`)
		r1 := rebaseRelease(store, `{"parameters": {"toeKick": 110}}`)
		for hash := range store.blobs {
			if store.manifests[r1].Resources[0].DefinitionHash == hash {
				delete(store.blobs, hash)
			}
		}
		store.overlays[overlayID] = &domain.LibraryOverlay{ID: overlayID, OrganizationID: orgID, BaseReleaseID: r0, Status: "active", Version: 1,
			Overrides: json.RawMessage(`{"parameters.toeKick": 120}`)}
		if _, err := svc.ExecuteRebase(ctx, overlayID, orgID, r1); err == nil {
			t.Fatal("a missing definition blob must fail the rebase")
		}
		if store.overlays[overlayID].BaseReleaseID != r0 {
			t.Fatal("a failed rebase must not move the overlay")
		}
	})

	t.Run("definition is not a JSON object", func(t *testing.T) {
		store := newMockOverlayStore()
		svc := application.NewOverlayService(store)
		orgID, overlayID := uuid.New(), uuid.New()
		r0 := rebaseRelease(store, `{"parameters": {"toeKick": 100}}`)
		r1 := rebaseRelease(store, `[1, 2, 3]`)
		store.overlays[overlayID] = &domain.LibraryOverlay{ID: overlayID, OrganizationID: orgID, BaseReleaseID: r0, Status: "active", Version: 1,
			Overrides: json.RawMessage(`{"parameters.toeKick": 120}`)}
		if _, err := svc.ExecuteRebase(ctx, overlayID, orgID, r1); err == nil {
			t.Fatal("an unparsable definition must fail the rebase")
		}
	})

	t.Run("overrides are not a JSON object", func(t *testing.T) {
		store := newMockOverlayStore()
		svc := application.NewOverlayService(store)
		orgID, overlayID := uuid.New(), uuid.New()
		r0 := rebaseRelease(store, `{"parameters": {"toeKick": 100}}`)
		r1 := rebaseRelease(store, `{"parameters": {"toeKick": 110}}`)
		store.overlays[overlayID] = &domain.LibraryOverlay{ID: overlayID, OrganizationID: orgID, BaseReleaseID: r0, Status: "active", Version: 1,
			Overrides: json.RawMessage(`["not", "an", "object"]`)}
		if _, err := svc.ExecuteRebase(ctx, overlayID, orgID, r1); err == nil {
			t.Fatal("unreadable overrides must fail the rebase, never merge as {}")
		}
		if string(store.overlays[overlayID].Overrides) != `["not", "an", "object"]` {
			t.Fatal("a failed rebase must leave the stored overrides untouched")
		}
	})
}

// M5: two resources of one release disagreeing on a value the factory
// customized leave no single base to merge against: refuse instead of letting
// the last resource win. A disagreement on an uncustomized path is harmless.
func TestOverlayService_ExecuteRebase_AmbiguousBaseOnlyBlocksCustomizedPaths(t *testing.T) {
	ctx := context.Background()
	store := newMockOverlayStore()
	svc := application.NewOverlayService(store)
	orgID, overlayID := uuid.New(), uuid.New()

	r0 := rebaseRelease(store, `{"parameters": {"toeKick": 100}}`, `{"parameters": {"panelThickness": 15}}`)
	r1 := rebaseRelease(store, `{"parameters": {"toeKick": 100}}`, `{"parameters": {"toeKick": 110}}`)
	store.overlays[overlayID] = &domain.LibraryOverlay{ID: overlayID, OrganizationID: orgID, BaseReleaseID: r0, Status: "active", Version: 1,
		Overrides: json.RawMessage(`{"parameters.toeKick": 120}`)}
	if _, err := svc.ExecuteRebase(ctx, overlayID, orgID, r1); !errors.Is(err, application.ErrRebaseBaseAmbiguous) {
		t.Fatalf("customized path with an ambiguous base must refuse, got %v", err)
	}

	store.overlays[overlayID].Overrides = json.RawMessage(`{"parameters.panelThickness": 18}`)
	if _, err := svc.ExecuteRebase(ctx, overlayID, orgID, r1); err != nil {
		t.Fatalf("an ambiguity on an uncustomized path must not block the rebase: %v", err)
	}
}

// A conflict whose rebase the overlay already left (it is active again) is
// refused instead of rewriting the overlay from an old batch.
func TestOverlayService_ResolveConflict_RefusesStaleBatch(t *testing.T) {
	ctx := context.Background()
	store := newMockOverlayStore()
	svc := application.NewOverlayService(store)
	orgID, overlayID := uuid.New(), uuid.New()

	r0 := rebaseRelease(store, `{"parameters": {"toeKick": 100}}`)
	r1 := rebaseRelease(store, `{"parameters": {"toeKick": 110}}`)
	store.overlays[overlayID] = &domain.LibraryOverlay{ID: overlayID, OrganizationID: orgID, BaseReleaseID: r0, Status: "active", Version: 1,
		Overrides: json.RawMessage(`{"parameters.toeKick": 120}`)}
	res, err := svc.ExecuteRebase(ctx, overlayID, orgID, r1)
	if err != nil || len(res.Conflicts) != 1 {
		t.Fatalf("rebase: %v %+v", err, res)
	}
	store.overlays[overlayID].Status = "active"
	store.overlays[overlayID].BaseReleaseID = r1
	_, err = svc.ResolveConflict(ctx, application.ResolveConflictParams{
		OverlayID: overlayID, ConflictID: res.Conflicts[0].ID, OrgID: orgID, Action: domain.ResolutionKeepCustom,
	})
	if !errors.Is(err, application.ErrOverlayConflictStale) {
		t.Fatalf("stale conflict must be refused, got %v", err)
	}
}
