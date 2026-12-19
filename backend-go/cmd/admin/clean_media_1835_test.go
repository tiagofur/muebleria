package main

import (
	"os"
	"path/filepath"
	"testing"
)

// #1835 A7: a dry run never reports as dangling a file that is present in
// its own organization's partition, MEDIA_DIR/<orgId>/<name>.
func TestDanglingCatalogMedia_ChecksTheOrganizationPartition(t *testing.T) {
	const orgA = "10000000-0000-4000-8000-00000000000a"
	const orgB = "10000000-0000-4000-8000-00000000000b"
	mediaDir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(mediaDir, orgA), 0o750); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"present.jpg", "only-in-a.png"} {
		if err := os.WriteFile(filepath.Join(mediaDir, orgA, name), []byte("x"), 0o640); err != nil {
			t.Fatal(err)
		}
	}
	// A legacy flat file is not where the server looks for org B.
	if err := os.WriteFile(filepath.Join(mediaDir, "flat.jpg"), []byte("x"), 0o640); err != nil {
		t.Fatal(err)
	}

	refs := []catalogMediaRef{
		{Table: "material_boards", Column: "image_url", ID: "present", OrganizationID: orgA, URL: "/api/media/present.jpg"},
		{Table: "hardwares", Column: "image_url", ID: "missing", OrganizationID: orgA, URL: "/api/media/missing.jpg"},
		{Table: "modules", Column: "image_url", ID: "other-org", OrganizationID: orgB, URL: "/api/media/only-in-a.png"},
		{Table: "modules", Column: "image_url", ID: "flat", OrganizationID: orgB, URL: "/api/media/flat.jpg"},
		{Table: "modules", Column: "image_url", ID: "external", OrganizationID: orgA, URL: "https://cdn.example.test/x.jpg"},
		{Table: "modules", Column: "image_url", ID: "bad-org", OrganizationID: "../etc", URL: "/api/media/present.jpg"},
	}
	got := danglingCatalogMedia(mediaDir, refs)
	ids := map[string]bool{}
	for _, ref := range got {
		ids[ref.ID] = true
	}
	if ids["present"] {
		t.Fatal("a file present in its organization partition was reported as dangling")
	}
	for _, want := range []string{"missing", "other-org", "flat"} {
		if !ids[want] {
			t.Errorf("%s: want dangling, got healthy", want)
		}
	}
	if ids["external"] || ids["bad-org"] {
		t.Errorf("external URLs and invalid organizations must be left alone: %v", ids)
	}
	if len(got) != 3 {
		t.Errorf("dangling = %d, want 3", len(got))
	}
}
