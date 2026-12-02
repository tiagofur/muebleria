package api

import (
	"encoding/json"
	"fmt"
	"math"
	"reflect"
	"sort"
	"testing"
	"time"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #1665 PS-2 (ADR-0011) — the endpoint reproduces the PS-1 golden scenes.
// Each golden is turned into the inputs the endpoint actually reads — the
// Proyectar plan (drafts) or the walls SketchUp froze with the revision
// (pinned), the physical units with their server-resolved boxes, fronts and
// revision transforms, the survey's placed utilities and approved wall
// lengths — and ProjectPlanScene must return the golden exactly.

func TestPlanSceneEndpointReproducesTheGoldenScenes(t *testing.T) {
	for _, golden := range loadPlanSceneFixture(t).Valid {
		t.Run(golden.Name, func(t *testing.T) {
			want := decodePlanScene(t, golden.Scene)
			got, err := ProjectPlanScene(planSourceFromGolden(t, want))
			if err != nil {
				t.Fatal(err)
			}
			if diffs := planJSONDiff(t, want, got); len(diffs) > 0 {
				t.Fatalf("the endpoint does not reproduce the golden:\n%s", joinLines(diffs))
			}
		})
	}
}

func planSourceFromGolden(t *testing.T, scene openapi.PlanScene) *storage.PlanSceneSource {
	t.Helper()
	captured, err := time.Parse(time.RFC3339, scene.RoomGeometry.Provenance.CapturedAt)
	if err != nil {
		t.Fatal(err)
	}
	src := &storage.PlanSceneSource{ProjectID: scene.ProjectId, Units: []storage.PlanSceneUnit{}}
	fronts := func(f openapi.PlanFurnitureFootprint) []engine.PlanFront {
		if f.Fronts == nil {
			return nil
		}
		out := make([]engine.PlanFront, 0, len(f.Fronts))
		for _, front := range f.Fronts {
			out = append(out, engine.PlanFront{FrontID: front.FrontId, Kind: string(front.Kind),
				FromMm: front.FromMm, ToMm: front.ToMm, BottomMm: front.BottomMm, TopMm: front.TopMm})
		}
		return out
	}
	furnitureType := func(f openapi.PlanFurnitureFootprint) string {
		switch f.Elevation {
		case openapi.PlanFootprintElevationWall:
			return "superior"
		case openapi.PlanFootprintElevationTall:
			return "columna"
		}
		return "inferior"
	}
	unit := func(f openapi.PlanFurnitureFootprint, line string, index int) storage.PlanSceneUnit {
		return storage.PlanSceneUnit{
			FurnitureInstanceID: f.FurnitureInstanceId, QuoteLineID: line, InstanceIndex: index,
			CommercialCode: f.CommercialCode, Label: f.Label, FurnitureType: furnitureType(f),
			WidthMm: int(f.FootprintMm.WidthMm), DepthMm: int(f.FootprintMm.DepthMm), HeightMm: int(f.FootprintMm.HeightMm),
			Fronts: fronts(f),
		}
	}

	if scene.IsDraft {
		src.LayoutUpdatedAt = captured
		layout := planLayout{Spaces: []planLayoutSpace{}}
		for _, space := range scene.RoomGeometry.Spaces {
			ls := planLayoutSpace{ID: space.SpaceId, Name: space.Name, Walls: []planLayoutWall{}, Placements: []planLayoutPlacement{}}
			cursor := [2]float64{0, 0}
			frames := map[string]planWallFrame{}
			for _, wall := range space.Walls {
				dx, dy := wall.End[0]-wall.Start[0], wall.End[1]-wall.Start[1]
				lw := planLayoutWall{ID: wall.WallId, LengthMm: math.Hypot(dx, dy), AngleDeg: math.Atan2(dy, dx) * 180 / math.Pi, Openings: []planLayoutOpening{}}
				if wall.Start[0] != cursor[0] || wall.Start[1] != cursor[1] {
					x, y := wall.Start[0], wall.Start[1]
					lw.OriginXMm, lw.OriginYMm = &x, &y
				}
				for _, o := range space.Openings {
					if o.WallId == wall.WallId {
						h, s := o.HeightMm, o.SillMm
						lw.Openings = append(lw.Openings, planLayoutOpening{ID: o.OpeningId, Kind: string(o.Kind), OffsetMm: o.OffsetMm, WidthMm: o.WidthMm, HeightMm: &h, SillMm: &s})
					}
				}
				ls.Walls = append(ls.Walls, lw)
				frames[wall.WallId] = planWallFrame{id: wall.WallId, angleDeg: lw.AngleDeg, start: [2]float64{wall.Start[0], wall.Start[1]}}
				cursor = [2]float64{wall.End[0], wall.End[1]}
			}
			for _, u := range space.Utilities {
				if u.WallId == nil || u.OffsetMm == nil {
					t.Fatalf("draft utility %s must name its wall", u.UtilityId)
				}
				src.SurveyUtilities = append(src.SurveyUtilities, domain.SurveyElement{
					ID: u.UtilityId, Kind: domain.SurveyElementUtility, Label: u.Label,
					Placement: &domain.SurveyUtilityPlacement{UtilityKind: string(u.Kind), WallSource: "proyectar",
						PlanSpaceID: space.SpaceId, PlanWallID: *u.WallId, OffsetMm: *u.OffsetMm, MountHeightMm: u.HeightMm},
				})
			}
			for i, f := range scene.Furniture {
				if f.SpaceId != space.SpaceId {
					continue
				}
				line := fmt.Sprintf("line-%02d", i)
				src.Units = append(src.Units, unit(f, line, 0))
				p := planLayoutPlacement{ItemID: line, InstanceIndex: 0, Elevation: string(f.Elevation)}
				if f.PlinthMm != nil {
					clearance := *f.PlinthMm
					p.BaseClearanceMm = &clearance
				}
				if f.Placement == openapi.PlanFootprintPlacementFree || f.WallId == nil {
					x, y, yaw := f.Transform.TranslationMm[0], f.Transform.TranslationMm[1], f.Transform.YawDeg
					p.Mode, p.FreeXMm, p.FreeYMm, p.FreeYawDeg = "free", &x, &y, &yaw
				} else {
					wall := frames[*f.WallId]
					p.WallID = wall.id
					x, y := f.Transform.TranslationMm[0]-wall.start[0], f.Transform.TranslationMm[1]-wall.start[1]
					switch planCardinalYaw(wall.angleDeg) {
					case 90:
						p.OffsetMm = y
					case 180:
						p.OffsetMm = -x
					case 270:
						p.OffsetMm = -y
					default:
						p.OffsetMm = x
					}
					if f.Elevation == openapi.PlanFootprintElevationWall {
						z := f.Transform.TranslationMm[2]
						layout.WallCabinetZMm = &z
					}
				}
				ls.Placements = append(ls.Placements, p)
			}
			layout.Spaces = append(layout.Spaces, ls)
		}
		raw, err := json.Marshal(layout)
		if err != nil {
			t.Fatal(err)
		}
		src.KitchenLayout = raw
		return src
	}

	// Pinned: the walls SketchUp froze with the revision, as published.
	src.DesignRevisionID = *scene.DesignRevisionId
	src.RevisionPublishedAt = captured
	frozen := scene.RoomGeometry
	frozen.Provenance.RevisionRef = nil
	raw, err := json.Marshal(frozen)
	if err != nil {
		t.Fatal(err)
	}
	src.RevisionRoomGeometry = raw
	for i, f := range scene.Furniture {
		u := unit(f, fmt.Sprintf("line-%02d", i), 0)
		tr := f.Transform.TranslationMm
		u.Transform = &domain.Transform3D{TranslationMm: [3]float64{tr[0], tr[1], tr[2]}, RotationDeg: [3]float64{0, 0, f.Transform.YawDeg}}
		u.RoomID = f.SpaceId
		src.Units = append(src.Units, u)
	}
	for _, w := range scene.Warnings {
		if w.Code != openapi.PlanSceneWarningCodeMeasureMismatch || w.WallId == nil || w.MeasuredMm == nil {
			continue
		}
		spaceID := ""
		for _, space := range scene.RoomGeometry.Spaces {
			for _, wall := range space.Walls {
				if wall.WallId == *w.WallId {
					spaceID = space.SpaceId
				}
			}
		}
		src.SurveyWallLengths = append(src.SurveyWallLengths, storage.PlanSurveyWallLength{
			Intent:           domain.MeasureIntent(scene.RoomGeometry.Provenance.MeasureIntent),
			SurveyWallLength: domain.SurveyWallLength{WallSource: "sketchup", PlanSpaceID: spaceID, PlanWallID: *w.WallId, LengthMm: *w.MeasuredMm},
		})
	}
	return src
}

// planJSONDiff compares both scenes as generic JSON and lists every path
// that differs (missing, extra or changed).
func planJSONDiff(t *testing.T, want, got openapi.PlanScene) []string {
	t.Helper()
	generic := func(v any) any {
		raw, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		var out any
		if err := json.Unmarshal(raw, &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	diffs := []string{}
	var walk func(path string, a, b any)
	walk = func(path string, a, b any) {
		switch av := a.(type) {
		case map[string]any:
			bv, ok := b.(map[string]any)
			if !ok {
				diffs = append(diffs, fmt.Sprintf("%s: golden %v, endpoint %v", path, a, b))
				return
			}
			keys := map[string]bool{}
			for k := range av {
				keys[k] = true
			}
			for k := range bv {
				keys[k] = true
			}
			sorted := make([]string, 0, len(keys))
			for k := range keys {
				sorted = append(sorted, k)
			}
			sort.Strings(sorted)
			for _, k := range sorted {
				walk(path+"."+k, av[k], bv[k])
			}
		case []any:
			bv, ok := b.([]any)
			if !ok || len(av) != len(bv) {
				diffs = append(diffs, fmt.Sprintf("%s: golden %v, endpoint %v", path, a, b))
				return
			}
			for i := range av {
				walk(fmt.Sprintf("%s[%d]", path, i), av[i], bv[i])
			}
		default:
			if !reflect.DeepEqual(a, b) {
				diffs = append(diffs, fmt.Sprintf("%s: golden %v, endpoint %v", path, a, b))
			}
		}
	}
	walk("scene", generic(want), generic(got))
	return diffs
}

func joinLines(lines []string) string {
	out := ""
	for _, l := range lines {
		out += "  " + l + "\n"
	}
	return out
}
