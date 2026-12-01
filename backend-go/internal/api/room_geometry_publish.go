package api

// #1669 PS-6 (ADR-0011) — the walls SketchUp publishes beside the manifest.
// The geometry is checked with the SAME integrity rules the plan scene uses
// (PlanSceneIssues) before it is staged; it must come from SketchUp and must
// not name a revision: the revision does not exist until finalize, and the
// plan scene stamps the exact revision it was frozen with when it serves it.

import (
	"sort"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
)

const (
	RoomGeometryIssueSource      = "ROOM_GEOMETRY_SOURCE"
	RoomGeometryIssueRevisionRef = "ROOM_GEOMETRY_REVISION_REF"
	roomGeometryPendingRevision  = "00000000-0000-4000-8000-000000000000"
)

// RoomGeometryPublishIssues returns the sorted issue codes of a geometry sent
// to publish (empty = it can be staged).
func RoomGeometryPublishIssues(geometry openapi.RoomGeometry) []string {
	issues := map[string]bool{}
	if geometry.Provenance.Source != openapi.RoomGeometrySourceSketchup {
		issues[RoomGeometryIssueSource] = true
	}
	if geometry.Provenance.RevisionRef != nil {
		issues[RoomGeometryIssueRevisionRef] = true
	}
	// Checked as the pinned revision it will become.
	pending := roomGeometryPendingRevision
	probe := geometry
	probe.Provenance.RevisionRef = &pending
	probe.Provenance.Source = openapi.RoomGeometrySourceSketchup
	for _, code := range PlanSceneIssues(openapi.PlanScene{
		RoomGeometry:     probe,
		IsDraft:          false,
		DesignRevisionId: &pending,
		Furniture:        []openapi.PlanFurnitureFootprint{},
		Warnings:         []openapi.PlanSceneWarning{},
	}) {
		issues[code] = true
	}
	out := make([]string, 0, len(issues))
	for code := range issues {
		out = append(out, code)
	}
	sort.Strings(out)
	return out
}
