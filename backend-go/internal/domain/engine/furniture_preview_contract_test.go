package engine

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"sort"
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #454 — the server's 3D view draws exactly what the browser draws today from
// the recipe. `expected` comes from the TS engine
// (packages/ui/src/preview3d/furniturePreview.contract.test.ts).

var serverUnitSuffix = regexp.MustCompile(`-u([0-9]+)$`)

var camelHump = regexp.MustCompile(`([a-z0-9])([A-Z])`)

// goWire gives every camelCase key of the TS catalog its snake_case twin and
// flattens the two shapes that differ (geometry, external dims/presets).
func goWire(value any) any {
	switch v := value.(type) {
	case []any:
		for i := range v {
			v[i] = goWire(v[i])
		}
		return v
	case map[string]any:
		out := map[string]any{}
		for key, child := range v {
			child = goWire(child)
			out[key] = child
			if key == "geometry" || key == "externalDims" {
				for k, nested := range child.(map[string]any) {
					out[k] = nested
				}
			}
			if snake := strings.ToLower(camelHump.ReplaceAllString(key, "${1}_${2}")); snake != key {
				out[snake] = child
			}
		}
		for axis, column := range map[string]string{"width": "width_mm", "height": "height_mm", "depth": "depth_mm"} {
			if n, ok := out[axis].(float64); ok {
				out[column] = n
			}
		}
		return out
	}
	return value
}

func remarshal(t *testing.T, from, to any) {
	t.Helper()
	raw, err := json.Marshal(from)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, to); err != nil {
		t.Fatal(err)
	}
}

func rounded(values ...float64) []float64 {
	out := make([]float64, len(values))
	for i, v := range values {
		out[i] = math.Round(v*1e4)/1e4 + 0
	}
	return out
}

// browserAssemblyID reads the server's id («asm-inst-u0») the way the browser
// spells it («inst:u0»): the id only tells one bay from another in a scene.
func browserAssemblyID(id string) string {
	return serverUnitSuffix.ReplaceAllString(strings.TrimPrefix(id, "asm-"), ":u$1")
}

func drawnByTheServer(p FurniturePreview) map[string]any {
	boards, hardware, assemblies, rejections := []any{}, []any{}, []any{}, []any{}
	for _, b := range p.Boards {
		boards = append(boards, map[string]any{
			"id": b.ID, "name": b.Name, "materialId": b.MaterialID, "optionRole": b.OptionRole, "grain": b.Grain, "placement": b.Placement,
			"size": rounded(b.WidthMm, b.ThicknessMm, b.LengthMm), "at": rounded(b.X, b.Y, b.Z), "rotate": rounded(b.RotateX, b.RotateY, b.RotateZ),
		})
	}
	for _, h := range p.Hardware {
		hardware = append(hardware, map[string]any{
			"board": h.BoardID, "hardwareId": h.HardwareID, "at": rounded(h.PositionMm[:]...), "normal": h.Normal,
			"standoff": h.StandoffMm, "rotate": h.RotationDeg, "scale": h.Scale,
		})
	}
	for _, a := range p.Assemblies {
		members := []any{}
		for _, m := range a.Members {
			members = append(members, map[string]any{
				"id": m.MemberID, "role": m.Role, "hardwareId": m.HardwareID, "at": rounded(m.TranslationMm[:]...),
				"basis": [][3]float64{m.Basis.X, m.Basis.Y, m.Basis.Z},
			})
		}
		assemblies = append(assemblies, map[string]any{
			"id": browserAssemblyID(a.AssemblyInstanceID), "origin": rounded(a.OriginMm[:]...), "heights": a.HeightHardwareIDs, "members": members,
		})
	}
	for _, r := range p.AssemblyRejections {
		rejections = append(rejections, []any{browserAssemblyID(r.AssemblyInstanceID), r.AgregadoCode, r.Reason, rounded(r.BayHeightMm)[0]})
	}
	return map[string]any{
		"dims": []int{p.WidthMm, p.HeightMm, p.DepthMm}, "baseMode": p.BaseMode, "baseClearanceMm": p.BaseClearanceMm,
		"boards": boards, "hardware": hardware, "assemblies": assemblies, "rejections": rejections, "hingeNotices": p.HingeNotices,
	}
}

// byContent sorts a list whose order carries no meaning (a kit draws its
// moving piece first on the server, by code in the browser).
func byContent(drawn map[string]any, key string) {
	list := drawn[key].([]any)
	text := func(v any) string { raw, _ := json.Marshal(v); return string(raw) }
	sort.Slice(list, func(i, j int) bool { return text(list[i]) < text(list[j]) })
}

func TestFurniturePreviewDrawsWhatTheBrowserDraws(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "contracts", "furniturePreview3d.contract.json"))
	if err != nil {
		t.Fatal(err)
	}
	var contract struct {
		Catalog   map[string]any `json:"catalog"`
		Scenarios []struct {
			Name            string                 `json:"name"`
			ModuleID        string                 `json:"moduleId"`
			MeasurePresetID string                 `json:"measurePresetId"`
			CustomDims      *domain.ItemCustomDims `json:"customDims"`
			OptionChoices   map[string]string      `json:"optionChoices"`
			BaseMode        string                 `json:"baseMode"`
			BaseClearanceMm *int                   `json:"baseClearanceMm"`
			Expected        map[string]any         `json:"expected"`
		} `json:"scenarios"`
	}
	if err := json.Unmarshal(raw, &contract); err != nil {
		t.Fatal(err)
	}
	var catalog domain.Catalog
	remarshal(t, goWire(contract.Catalog), &catalog)

	for _, s := range contract.Scenarios {
		t.Run(s.Name, func(t *testing.T) {
			var module domain.Module
			for _, m := range catalog.Modules {
				if m.ID == s.ModuleID {
					module = m
				}
			}
			preview, err := ResolveFurniturePreview(module, catalog, FurniturePreviewInput{
				MeasurePresetID: s.MeasurePresetID, CustomDims: s.CustomDims, OptionChoices: s.OptionChoices,
				BaseMode: s.BaseMode, BaseClearanceMm: s.BaseClearanceMm,
			})
			if err != nil {
				t.Fatal(err)
			}
			var got map[string]any
			remarshal(t, drawnByTheServer(preview), &got)
			byContent(got, "hardware")
			byContent(s.Expected, "hardware")
			for key, want := range s.Expected {
				if !reflect.DeepEqual(got[key], want) {
					g, _ := json.MarshalIndent(got[key], "", " ")
					w, _ := json.MarshalIndent(want, "", " ")
					t.Errorf("%s differs\nserver:  %s\nbrowser: %s", key, g, w)
				}
			}
		})
	}
}
