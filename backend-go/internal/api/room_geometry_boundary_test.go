package api

import (
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
)

// #1669 PS-6 negative boundary (ADR-0011, like DT-8): RoomGeometry is
// presentation/site data. Only the publish channel, the revision insert and
// the plan scene may touch it — never the BOM, pricing, machining, release or
// manufacturing-fingerprint code. A new reader outside this list fails here
// and must be justified against the ADR.
func TestRoomGeometryNeverReachesManufacturingCode(t *testing.T) {
	allowed := map[string]bool{
		"internal/api/design_publish.go":              true, // publish channel (validated, staged)
		"internal/api/openapi/generated/types.gen.go": true,
		"internal/api/plan_scene_contract.go":         true, // plan integrity rules
		"internal/api/plan_scene_projection.go":       true, // plan scene (presentation)
		"internal/api/plan_scene_utilities.go":        true, // survey utilities on the plan (#1675)
		"internal/api/plan_scene_measures.go":         true, // field measure vs design warning (#1676)
		"internal/api/plan_scene_wall_attach.go":      true, // released units on their frozen wall (#1665)
		"internal/api/room_geometry_publish.go":       true,
		"internal/storage/design_publish.go":          true, // session staging → revision
		"internal/storage/design_revisions.go":        true, // the immutable insert
		"internal/storage/plan_scene.go":              true, // plan scene source
	}
	var offenders []string
	root := filepath.Join("..", "..")
	err := filepath.WalkDir(filepath.Join(root, "internal"), func(path string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return err
		}
		rel, _ := filepath.Rel(root, path)
		rel = filepath.ToSlash(rel)
		src, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if (strings.Contains(string(src), "room_geometry") || strings.Contains(string(src), "RoomGeometry")) && !allowed[rel] {
			offenders = append(offenders, rel)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	sort.Strings(offenders)
	if len(offenders) > 0 {
		t.Fatalf("RoomGeometry used outside the presentation boundary (ADR-0011): %v", offenders)
	}
}
