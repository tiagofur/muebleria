package api

import (
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
)

// #1723 — a furniture without door or drawer fronts is declared by the report
// so no surface offers it a grip, with or without a project grip.
func TestProjectGripReportDeclaresFrontlessFurniture(t *testing.T) {
	for _, withGrip := range []bool{true, false} {
		catalog := gripDoorCatalog()
		catalog.Modules[0].Agregados = nil
		store := gripReportStore(t, catalog, nil)
		if !withGrip {
			store.projectGrip.Snapshot = nil
		}
		srv := &Server{Store: store}
		r := httptest.NewRequest(http.MethodGet, "/api/projects/proj-grip/grip", nil)
		report := srv.projectGripReport(r, "proj-grip", store.projectGrip)
		if len(report.Items) != 0 {
			t.Fatalf("withGrip=%v: a niche has no grip item: %+v", withGrip, report.Items)
		}
		if want := []string{"fi-door-1"}; !reflect.DeepEqual(report.NotApplicableFurnitureInstanceIDs, want) {
			t.Fatalf("withGrip=%v: not applicable = %v, want %v", withGrip, report.NotApplicableFurnitureInstanceIDs, want)
		}
	}
}

func TestProjectGripReportKeepsFrontedFurnitureApplicable(t *testing.T) {
	report := gripReport(t, gripReportStore(t, gripDoorCatalog(), nil))
	if len(report.NotApplicableFurnitureInstanceIDs) != 0 {
		t.Fatalf("a door furniture takes the grip: %v", report.NotApplicableFurnitureInstanceIDs)
	}
}

// #1784: without any grip, a fronted furniture is still declared with its
// type, so the Inspector can offer an exception of the right zone.
func TestProjectGripReportDeclaresTypeOfUngrippedFurniture(t *testing.T) {
	store := gripReportStore(t, gripDoorCatalog(), nil)
	store.projectGrip.Snapshot = nil
	srv := &Server{Store: store}
	r := httptest.NewRequest(http.MethodGet, "/api/projects/proj-grip/grip", nil)
	report := srv.projectGripReport(r, "proj-grip", store.projectGrip)
	want := []projectGripReportFurniture{{FurnitureInstanceID: "fi-door-1", FurnitureType: "inferior"}}
	if len(report.Items) != 0 || !reflect.DeepEqual(report.WithoutGrip, want) {
		t.Fatalf("items = %+v, without grip = %+v, want %+v", report.Items, report.WithoutGrip, want)
	}
}
