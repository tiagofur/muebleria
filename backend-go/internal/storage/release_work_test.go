package storage_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #741 PR 2 — suspend, resume and cancel the work of an exact release over
// real PostgreSQL (tenant role, RLS) and real HTTP.

const (
	workSuspendedCopy = "está suspendido"
	workCancelledCopy = "fue cancelado"
)

// releaseWorkFixture is an obra whose P1 is prepared and already has one cut.
func releaseWorkFixture(t *testing.T, key string) *gateSetup {
	t.Helper()
	gs := gateSetupFixture(t)
	gs.completeEngineering(t, gs.p1.Release.ID, key)
	gs.seedMaterialsAuthorization(t, gs.p1.Release.ID, gs.p1.Release.ManufacturingFingerprint, false)
	if rr := gs.advance(`{"operation_type":"cut","operator_name":"Op"}`); rr.Code != 200 {
		t.Fatalf("P1 advance=%d %s", rr.Code, rr.Body.String())
	}
	return gs
}

func (gs *gateSetup) workPath(releaseID string) string {
	return "/api/projects/" + gs.fx.projectID + "/production-releases/" + releaseID + "/work"
}

func (gs *gateSetup) decideAs(token, releaseID, body string, version int, key string) *httptest.ResponseRecorder {
	return gs.call(http.MethodPost, gs.workPath(releaseID)+"/decisions", token, body, fmt.Sprintf(`"v%d"`, version), key)
}

func (gs *gateSetup) mustDecide(t *testing.T, releaseID, body string, version int, key string) openapi.ReleaseWork {
	t.Helper()
	rr := gs.decideAs(gs.h.tokenA, releaseID, body, version, key)
	if rr.Code != 200 {
		t.Fatalf("decision %s=%d %s", body, rr.Code, rr.Body.String())
	}
	return decodeReleaseWork(t, rr)
}

func decodeReleaseWork(t *testing.T, rr *httptest.ResponseRecorder) openapi.ReleaseWork {
	t.Helper()
	var work openapi.ReleaseWork
	if err := json.Unmarshal(rr.Body.Bytes(), &work); err != nil {
		t.Fatalf("decode work: %v (%s)", err, rr.Body.String())
	}
	return work
}

func expectConflict(t *testing.T, rr *httptest.ResponseRecorder, copy, where string) {
	t.Helper()
	if rr.Code != http.StatusConflict || !strings.Contains(rr.Body.String(), copy) {
		t.Fatalf("%s: expected 409 %q, got=%d %s", where, copy, rr.Code, rr.Body.String())
	}
}

// workTrace counts every record a blocked command could have left behind.
func (gs *gateSetup) workTrace(t *testing.T) string {
	t.Helper()
	var trace string
	if err := gs.fx.admin.QueryRow(gs.ctx, `
		SELECT md5(COALESCE(part_instances::text,'') || COALESCE(module_units::text,'') || COALESCE(material_planning::text,'')) || '/' ||
		 (SELECT count(*) FROM production_release_work_decisions WHERE project_id=$1) || '/' ||
		 (SELECT count(*) FROM production_release_engineering WHERE project_id=$1) || '/' ||
		 (SELECT count(*) FROM project_events WHERE project_id=$1) || '/' ||
		 (SELECT count(*) FROM project_item_floor_events WHERE project_id=$1) || '/' ||
		 (SELECT count(*) FROM production_activities WHERE project_id=$1) || '/' ||
		 (SELECT count(*) FROM stock_movements WHERE project_id=$1) || '/' ||
		 (SELECT count(*) FROM project_picking WHERE project_id=$1) || '/' ||
		 (SELECT count(*) FROM production_releases WHERE project_id=$1)
		FROM projects WHERE id=$1`, gs.fx.projectID).Scan(&trace); err != nil {
		t.Fatal(err)
	}
	return trace
}

// workWriters is every command that would advance or commit the work.
func (gs *gateSetup) workWriters(releaseID string) map[string]func() *httptest.ResponseRecorder {
	project := "/api/projects/" + gs.fx.projectID
	release := project + "/production-releases/" + releaseID
	post := func(target, body, ifMatch, key string) func() *httptest.ResponseRecorder {
		return func() *httptest.ResponseRecorder {
			return gs.call(http.MethodPost, target, gs.h.tokenA, body, ifMatch, key)
		}
	}
	material := fmt.Sprintf(`"production_release_id":%q`, releaseID)
	return map[string]func() *httptest.ResponseRecorder{
		"part advance":         post(project+"/parts/"+gs.part.ID+"/advance", `{"operation_type":"cnc"}`, "", ""),
		"part rework":          post(project+"/parts/"+gs.part.ID+"/rework", `{"action":"rework","reason":"golpe"}`, "", ""),
		"unit advance":         post(project+"/units/"+gs.unit.ID+"/advance", `{"target_status":"assembly"}`, "", ""),
		"assembly override":    post(project+"/units/"+gs.unit.ID+"/assembly-override", `{"reason":"apuro"}`, "", ""),
		"unit qc":              post(project+"/quality/qc/"+gs.unit.ID, `{"checklist":[{"code":"dimensions","passed":true}]}`, "", ""),
		"qc override":          post(project+"/quality/qc/"+gs.unit.ID+"/override", `{"reason":"supervisor"}`, "", ""),
		"quality rework":       post(project+"/quality/rework", `{"part_instance_id":"`+gs.part.ID+`","action":"rework","reason":"golpe"}`, "", ""),
		"floor scan":           post(project+"/floor-scan", `{"item_id":"`+gs.itemID+`","advance":true}`, "", ""),
		"activity claim":       post("/api/production/activity/claim", fmt.Sprintf(`{"project_id":%q,"item_id":%q,"sector":"cnc"}`, gs.fx.projectID, gs.itemID), "", ""),
		"engineering start":    post(release+"/engineering:start", "", "", "stopped-eng-start-"+releaseID[:8]),
		"engineering complete": post(release+"/engineering:complete", "", `"v1"`, "stopped-eng-done-"+releaseID[:8]),
		"materials derive":     post(project+"/materials/derive", `{`+material+`,"lines":[]}`, "", ""),
		"materials reserve":    post(project+"/materials/reserve", `{`+material+`,"lines":[]}`, "", ""),
		"materials release":    post(project+"/materials/release", `{`+material+`,"override_reason":"apuro"}`, "", ""),
		"picking dispatch":     post("/api/picking/dispatch", fmt.Sprintf(`{"project_id":%q,"material":"tableros","lines":[],%s}`, gs.fx.projectID, material), "", "stopped-dispatch-"+releaseID[:8]),
		"floor status": func() *httptest.ResponseRecorder {
			return gs.call(http.MethodPatch, project+"/items/"+gs.itemID+"/floor-status", gs.h.tokenA, `{"status":"cut"}`, "", "")
		},
		"forced regeneration": func() *httptest.ResponseRecorder {
			return gs.call(http.MethodPut, project+"/part-executions", gs.h.tokenA, `{"force":true}`, "", "")
		},
	}
}

func (gs *gateSetup) expectAllWritersBlocked(t *testing.T, releaseID, copy string) {
	t.Helper()
	before := gs.workTrace(t)
	for name, write := range gs.workWriters(releaseID) {
		expectConflict(t, write(), copy, name)
		if after := gs.workTrace(t); after != before {
			t.Fatalf("%s left a trace: before=%s after=%s", name, before, after)
		}
	}
}

// expectMaterialsReadable: the planning view is a read, even when stopped.
func (gs *gateSetup) expectMaterialsReadable(t *testing.T) {
	t.Helper()
	before := gs.workTrace(t)
	rr := gs.call(http.MethodGet, "/api/projects/"+gs.fx.projectID+"/materials", gs.h.tokenA, "", "", "")
	if rr.Code != 200 {
		t.Fatalf("materials view of a stopped work=%d %s", rr.Code, rr.Body.String())
	}
	if after := gs.workTrace(t); after != before {
		t.Fatalf("reading materials left a trace: %s → %s", before, after)
	}
}

func (gs *gateSetup) claimCutting(t *testing.T) string {
	t.Helper()
	claim := gs.call(http.MethodPost, "/api/production/activity/claim", gs.h.tokenA,
		fmt.Sprintf(`{"project_id":%q,"item_id":%q,"sector":"cutting"}`, gs.fx.projectID, gs.itemID), "", "")
	var claimed struct {
		Activity domain.ProductionActivity `json:"activity"`
	}
	if err := json.Unmarshal(claim.Body.Bytes(), &claimed); err != nil || claim.Code != 200 {
		t.Fatalf("claim=%d %s", claim.Code, claim.Body.String())
	}
	return claimed.Activity.ID
}

// closeWithoutAdvance: the clock that was running closes and the piece stays.
func (gs *gateSetup) closeWithoutAdvance(t *testing.T, activityID, state string) {
	t.Helper()
	finish := gs.call(http.MethodPost, "/api/production/activity/finish/"+activityID, gs.h.tokenA, `{"pieces_count":1}`, "", "")
	if finish.Code != 200 || !strings.Contains(finish.Body.String(), "trabajo "+state+": cerrada sin avance de piso") {
		t.Fatalf("close activity of %s work=%d %s", state, finish.Code, finish.Body.String())
	}
	if c := gs.counts(t); c.itemFloor != "pending" {
		t.Fatalf("closing the activity advanced the item to %s", c.itemFloor)
	}
}

// A suspension does not keep the operator's clock running.
func TestReleaseWork_SuspendedActivityClosesWithoutAdvance(t *testing.T) {
	gs := releaseWorkFixture(t, "work-clock")
	activityID := gs.claimCutting(t)
	gs.mustDecide(t, gs.p1.Release.ID, `{"action":"suspend","reason":"espera"}`, 1, "work-clock-key-0001")
	gs.closeWithoutAdvance(t, activityID, "suspendido")
}

// Only a dispatch consumes a reservation and a cancelled work dispatches
// nothing, so cancelling frees it. It must work from the worst case too: P1
// suspended with material reserved and P2 already published.
func TestReleaseWork_CancelFreesReservationsEvenWhenSuperseded(t *testing.T) {
	t.Run("with executions", func(t *testing.T) { cancelFreesReservations(t, false) })
	// Material reserved before any piece was generated is work too.
	t.Run("without executions", func(t *testing.T) { cancelFreesReservations(t, true) })
}

func cancelFreesReservations(t *testing.T, withoutExecutions bool) {
	gs := releaseWorkFixture(t, "work-reserve")
	p1 := gs.p1.Release.ID
	if withoutExecutions {
		if _, err := gs.fx.admin.Exec(gs.ctx, `UPDATE projects SET part_instances=NULL, module_units=NULL WHERE id=$1`, gs.fx.projectID); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := gs.fx.admin.Exec(gs.ctx, `UPDATE projects SET material_planning = jsonb_set(material_planning, '{reservations}',
		'[{"id":"r1","kind":"board","material_id":"m1","quantity":2,"status":"active","reserved_at":"2026-09-01T00:00:00Z"},
		  {"id":"r2","kind":"board","material_id":"m1","quantity":1,"status":"consumed","reserved_at":"2026-09-01T00:00:00Z"}]') WHERE id=$1`,
		gs.fx.projectID); err != nil {
		t.Fatal(err)
	}
	stock := func() (out string) {
		if err := gs.fx.admin.QueryRow(gs.ctx, `SELECT COALESCE(sum(quantity),0)::text || '/' || (SELECT count(*) FROM stock_movements) FROM material_stock`).Scan(&out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	stockBefore := stock()
	gs.mustDecide(t, p1, `{"action":"suspend","reason":"rediseño"}`, 1, "work-reserve-key-0001")
	continuityCreateP2(t, gs, "work-reserve")
	// The obra shows the work that holds the material, not the new release's.
	read := gs.call(http.MethodGet, "/api/projects/"+gs.fx.projectID, gs.h.tokenA, "", "", "")
	var shown struct {
		Work struct {
			ReleaseID string `json:"release_id"`
			Status    string `json:"status"`
		} `json:"release_work"`
	}
	if err := json.Unmarshal(read.Body.Bytes(), &shown); err != nil || shown.Work.ReleaseID != p1 || shown.Work.Status != "suspended" {
		t.Fatalf("shown work=%+v (%v)", shown.Work, err)
	}

	expectConflict(t, gs.decideAs(gs.h.tokenA, p1, `{"action":"cancel","reason":"no sigue"}`, 2, "work-reserve-key-0002"), "compromisos abiertos", "unacknowledged cancel")
	reservations := func() (out string) {
		if err := gs.fx.admin.QueryRow(gs.ctx, `SELECT string_agg(r->>'id' || ':' || (r->>'status'), ',' ORDER BY r->>'id')
			FROM projects, jsonb_array_elements(material_planning->'reservations') r WHERE id=$1`, gs.fx.projectID).Scan(&out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	if got := reservations(); got != "r1:active,r2:consumed" {
		t.Fatalf("a refused cancel touched the reservations: %s", got)
	}
	work := gs.mustDecide(t, p1, `{"action":"cancel","reason":"no sigue","acknowledge_commitments":true}`, 2, "work-reserve-key-0003")
	if got := reservations(); got != "r1:released,r2:consumed" {
		t.Fatalf("reservations after cancel=%s", got)
	}
	var recorded bool
	for _, c := range work.History[len(work.History)-1].Commitments {
		recorded = recorded || (string(c.Kind) == "reservations" && c.Count == 1)
	}
	if !recorded {
		t.Fatalf("the decision must record the reservation it freed: %+v", work.History)
	}
	if after := stock(); after != stockBefore {
		t.Fatalf("freeing a reservation moved stock: %s → %s", stockBefore, after)
	}
}

func TestReleaseWork_SuspendBlocksEveryAdvanceAndResumeContinues(t *testing.T) {
	gs := releaseWorkFixture(t, "work-suspend")
	p1 := gs.p1.Release.ID

	rr := gs.call(http.MethodGet, gs.workPath(p1), gs.h.tokenA, "", "", "")
	if work := decodeReleaseWork(t, rr); rr.Code != 200 || work.Status != "active" || work.Version != 1 || len(work.History) != 0 {
		t.Fatalf("undecided work=%d %+v", rr.Code, work)
	}

	suspend := `{"action":"suspend","reason":"Cliente pidió esperar"}`
	work := gs.mustDecide(t, p1, suspend, 1, "work-suspend-key-0001")
	if work.Status != "suspended" || work.Version != 2 || len(work.History) != 1 ||
		work.History[0].Reason != "Cliente pidió esperar" || work.History[0].DecidedBy != rlsUserA || work.History[0].DecidedByName == "" {
		t.Fatalf("suspended work=%+v", work)
	}

	// Retries: the same key replays, and a lost response retried with another
	// key converges on the recorded decision. Neither adds history.
	for _, key := range []string{"work-suspend-key-0001", "work-suspend-key-0002"} {
		if again := gs.mustDecide(t, p1, suspend, 1, key); again.Version != 2 || len(again.History) != 1 {
			t.Fatalf("retry with %s duplicated the decision: %+v", key, again)
		}
	}
	// A different stale decision does not pass for a retry.
	expectConflict(t, gs.decideAs(gs.h.tokenA, p1, `{"action":"cancel","reason":"otra cosa"}`, 1, "work-stale-key-0001"), "cambió", "stale version")

	gs.expectAllWritersBlocked(t, p1, workSuspendedCopy)
	gs.expectMaterialsReadable(t)

	// Reading and the exact downloads of the release stay available.
	for _, path := range []string{"", "/cutting-demand", "/manufacturing-snapshot", "/engineering", "/work"} {
		rr := gs.call(http.MethodGet, "/api/projects/"+gs.fx.projectID+"/production-releases/"+p1+path, gs.h.tokenA, "", "", "")
		if rr.Code != 200 {
			t.Fatalf("read %q of suspended work=%d %s", path, rr.Code, rr.Body.String())
		}
	}
	// Observation is not an advance.
	if rr := gs.call(http.MethodPost, "/api/projects/"+gs.fx.projectID+"/quality/issue", gs.h.tokenA,
		`{"description":"Rayón en costado","category":"dimensional"}`, "", ""); rr.Code != 200 {
		t.Fatalf("quality observation=%d %s", rr.Code, rr.Body.String())
	}

	work = gs.mustDecide(t, p1, `{"action":"resume"}`, 2, "work-resume-key-0001")
	if work.Status != "active" || work.Version != 3 || len(work.History) != 2 {
		t.Fatalf("resumed work=%+v", work)
	}
	if rr := gs.advance(`{"operation_type":"cnc","operator_name":"Op"}`); strings.Contains(rr.Body.String(), workSuspendedCopy) {
		t.Fatalf("resumed work still answers suspended: %s", rr.Body.String())
	}
	if rr := gs.call(http.MethodPatch, "/api/projects/"+gs.fx.projectID+"/items/"+gs.itemID+"/floor-status",
		gs.h.tokenA, `{"status":"cut"}`, "", ""); rr.Code != 200 {
		t.Fatalf("resumed floor status=%d %s", rr.Code, rr.Body.String())
	}

	for _, eventType := range []string{"release_work_suspended", "release_work_resumed"} {
		var audits, events int
		if err := gs.fx.admin.QueryRow(gs.ctx, `
			SELECT (SELECT count(*) FROM security_audit_events WHERE event_type=$2 AND details->>'project_id'=$1::text),
			       (SELECT count(*) FROM project_events WHERE type=$2 AND project_id=$1::uuid)`,
			gs.fx.projectID, eventType).Scan(&audits, &events); err != nil {
			t.Fatal(err)
		}
		if audits != 1 || events != 1 {
			t.Fatalf("%s: audits=%d events=%d, want 1 and 1", eventType, audits, events)
		}
	}
}

// Resuming revalidates the present, not the moment of the suspension.
func TestReleaseWork_ResumeRequiresCurrentConditions(t *testing.T) {
	gs := releaseWorkFixture(t, "work-resume")
	p1 := gs.p1.Release.ID
	gs.mustDecide(t, p1, `{"action":"suspend","reason":"revisión"}`, 1, "work-cond-key-0001")

	resume := func(key, copy string) {
		t.Helper()
		before := gs.workTrace(t)
		expectConflict(t, gs.decideAs(gs.h.tokenA, p1, `{"action":"resume"}`, 2, key), copy, "resume")
		if after := gs.workTrace(t); after != before {
			t.Fatalf("refused resume left a trace: %s → %s", before, after)
		}
	}

	var planning string
	if err := gs.fx.admin.QueryRow(gs.ctx, `SELECT material_planning::text FROM projects WHERE id=$1`, gs.fx.projectID).Scan(&planning); err != nil {
		t.Fatal(err)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := gs.fx.admin.Exec(gs.ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`UPDATE projects SET material_planning = material_planning - 'release' WHERE id=$1`, gs.fx.projectID)
	resume("work-cond-key-0002", "Material pendiente")
	exec(`UPDATE projects SET material_planning = $2::jsonb, commercial_status='cancelled' WHERE id=$1`, gs.fx.projectID, planning)
	resume("work-cond-key-0003", "cancelada comercialmente")
	exec(`UPDATE projects SET commercial_status='won' WHERE id=$1`, gs.fx.projectID)

	p2, _ := continuityCreateP2(t, gs, "work-cond")
	resume("work-cond-key-0004", "liberación anterior")

	// P2 owns no decision of P1: its own work is active, and P1's suspension
	// still protects P1 from being regenerated away.
	if work := decodeReleaseWork(t, gs.call(http.MethodGet, gs.workPath(p2), gs.h.tokenA, "", "", "")); work.Status != "active" || work.Version != 1 {
		t.Fatalf("P2 inherited P1's decision: %+v", work)
	}
	expectConflict(t, gs.call(http.MethodPut, "/api/projects/"+gs.fx.projectID+"/part-executions", gs.h.tokenA, `{"force":true}`, "", ""),
		workSuspendedCopy, "regenerate over suspended P1")
	// The older release that owns the work can still be closed.
	if work := gs.mustDecide(t, p1, `{"action":"cancel","reason":"se rehace con la nueva","acknowledge_commitments":true}`, 2, "work-cond-key-0005"); work.Status != "cancelled" {
		t.Fatalf("cancel owner work=%+v", work)
	}
	// Cancelling is not a licence to overwrite what was produced.
	continuity := gs.call(http.MethodPut, "/api/projects/"+gs.fx.projectID+"/part-executions", gs.h.tokenA, `{"force":true}`, "", "")
	continuityBlocked(t, continuity.Code, continuity.Body.String(), "regenerate over cancelled P1 with progress")
}

func TestReleaseWork_CancelReportsCommitmentsAndKeepsEverything(t *testing.T) {
	gs := releaseWorkFixture(t, "work-cancel")
	p1 := gs.p1.Release.ID
	activityID := gs.claimCutting(t)

	cancel := `{"action":"cancel","reason":"La obra no sigue"}`
	before := gs.workTrace(t)
	refused := gs.decideAs(gs.h.tokenA, p1, cancel, 1, "work-cancel-key-0001")
	expectConflict(t, refused, "compromisos abiertos", "unacknowledged cancel")
	for _, kind := range []string{"physical_progress", "materials_authorized", "open_activities"} {
		if !strings.Contains(refused.Body.String(), kind) {
			t.Fatalf("commitment %s is not reported: %s", kind, refused.Body.String())
		}
	}
	if after := gs.workTrace(t); after != before {
		t.Fatalf("refused cancel left a trace: %s → %s", before, after)
	}

	var planning, parts string
	readKept := func() (p, e string) {
		if err := gs.fx.admin.QueryRow(gs.ctx, `SELECT material_planning::text, part_instances::text FROM projects WHERE id=$1`,
			gs.fx.projectID).Scan(&p, &e); err != nil {
			t.Fatal(err)
		}
		return p, e
	}
	planning, parts = readKept()
	work := gs.mustDecide(t, p1, `{"action":"cancel","reason":"La obra no sigue","acknowledge_commitments":true}`, 1, "work-cancel-key-0002")
	if work.Status != "cancelled" || len(work.Commitments) != 3 || len(work.History) != 1 || len(work.History[0].Commitments) != 3 {
		t.Fatalf("cancelled work=%+v", work)
	}
	if p, e := readKept(); p != planning || e != parts {
		t.Fatal("cancelling must keep materials and executions exactly as they were")
	}
	var releaseStatus, commercial string
	if err := gs.fx.admin.QueryRow(gs.ctx, `SELECT pr.status, COALESCE(p.commercial_status,'') FROM production_releases pr JOIN projects p ON p.id=pr.project_id WHERE pr.id=$1`,
		p1).Scan(&releaseStatus, &commercial); err != nil {
		t.Fatal(err)
	}
	if releaseStatus != "active" || commercial == "cancelled" {
		t.Fatalf("cancelling work revoked something else: release=%s commercial=%s", releaseStatus, commercial)
	}

	gs.expectAllWritersBlocked(t, p1, workCancelledCopy)
	for _, body := range []string{`{"action":"resume"}`, `{"action":"suspend","reason":"x"}`, `{"action":"cancel","reason":"x","acknowledge_commitments":true}`} {
		expectConflict(t, gs.decideAs(gs.h.tokenA, p1, body, 2, "work-final-"+body[11:17]+"-0001"), workCancelledCopy, "decision after cancel "+body)
	}

	gs.expectMaterialsReadable(t)
	gs.closeWithoutAdvance(t, activityID, "cancelado")
}

// A stale Project PUT (the client's whole aggregate) cannot erase the
// decision nor forge the projection or its events.
func TestReleaseWork_ProjectPutCannotEraseDecision(t *testing.T) {
	gs := releaseWorkFixture(t, "work-put")
	path := "/api/projects/" + gs.fx.projectID
	read := func() map[string]any {
		t.Helper()
		rr := gs.call(http.MethodGet, path, gs.h.tokenA, "", "", "")
		var project map[string]any
		if err := json.Unmarshal(rr.Body.Bytes(), &project); err != nil || rr.Code != 200 {
			t.Fatalf("project=%d %s", rr.Code, rr.Body.String())
		}
		return project
	}
	stale := read()
	if work, _ := stale["release_work"].(map[string]any); work["status"] != "active" || work["release_id"] != gs.p1.Release.ID {
		t.Fatalf("projection before=%v", stale["release_work"])
	}
	gs.mustDecide(t, gs.p1.Release.ID, `{"action":"suspend","reason":"espera"}`, 1, "work-put-key-0001")

	fresh := read()
	for name, payload := range map[string]map[string]any{"stale": stale, "forged": fresh} {
		payload["name"] = "Editada " + name
		// The fixture seeds global choices the API itself would not accept.
		delete(payload, "project_level_choices")
		payload["release_work"] = map[string]any{"release_id": gs.p1.Release.ID, "status": "active", "version": 9}
		raw, err := json.Marshal(payload)
		if err != nil {
			t.Fatal(err)
		}
		rr := gs.call(http.MethodPut, path, gs.h.tokenA, string(raw), "", "")
		t.Logf("%s PUT=%d", name, rr.Code)
		if name == "forged" && rr.Code != 200 {
			t.Fatalf("PUT must still save the project: %d %s", rr.Code, rr.Body.String())
		}
		work, _ := read()["release_work"].(map[string]any)
		if work["status"] != "suspended" || work["version"] != float64(2) {
			t.Fatalf("%s PUT erased the decision: %v", name, work)
		}
	}
	forged := gs.call(http.MethodPost, path+"/events", gs.h.tokenA, `{"type":"release_work_resumed","note":"x"}`, "", "")
	if forged.Code < 400 {
		t.Fatalf("a client may not append the server-owned event: %d %s", forged.Code, forged.Body.String())
	}
	rr := gs.call(http.MethodGet, "/api/projects", gs.h.tokenA, "", "", "")
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), `"status":"suspended"`) {
		t.Fatalf("the project list must carry the suspension: %d", rr.Code)
	}
}

func TestReleaseWork_PermissionsAndIsolation(t *testing.T) {
	gs := releaseWorkFixture(t, "work-perm")
	p1 := gs.p1.Release.ID
	suspend := `{"action":"suspend","reason":"espera"}`

	if rr := gs.decideAs(gs.h.tokenSeller, p1, suspend, 1, "work-perm-key-0001"); rr.Code != http.StatusForbidden {
		t.Fatalf("vendedor=%d %s", rr.Code, rr.Body.String())
	}
	if rr := gs.decideAs(gs.h.tokenB, p1, suspend, 1, "work-perm-key-0002"); rr.Code != http.StatusNotFound {
		t.Fatalf("other organization=%d %s", rr.Code, rr.Body.String())
	}
	if rr := gs.call(http.MethodGet, gs.workPath(p1), gs.h.tokenB, "", "", ""); rr.Code != http.StatusNotFound {
		t.Fatalf("other organization read=%d %s", rr.Code, rr.Body.String())
	}
	for name, rr := range map[string]*httptest.ResponseRecorder{
		"no reason":       gs.decideAs(gs.h.tokenA, p1, `{"action":"suspend","reason":"  "}`, 1, "work-perm-key-0003"),
		"unknown action":  gs.decideAs(gs.h.tokenA, p1, `{"action":"revoke","reason":"x"}`, 1, "work-perm-key-0004"),
		"foreign release": gs.decideAs(gs.h.tokenA, "99999999-9999-4999-8999-999999999999", suspend, 1, "work-perm-key-0005"),
	} {
		if rr.Code != http.StatusBadRequest && rr.Code != http.StatusNotFound {
			t.Fatalf("%s=%d %s", name, rr.Code, rr.Body.String())
		}
	}
	if rr := gs.call(http.MethodPost, gs.workPath(p1)+"/decisions", gs.h.tokenA, suspend, "", "work-perm-key-0006"); rr.Code != http.StatusPreconditionRequired {
		t.Fatalf("missing If-Match=%d %s", rr.Code, rr.Body.String())
	}
	var rows int
	if err := gs.fx.admin.QueryRow(gs.ctx, `SELECT count(*) FROM production_release_work_decisions`).Scan(&rows); err != nil || rows != 0 {
		t.Fatalf("refused commands recorded %d decisions (%v)", rows, err)
	}

	gs.mustDecide(t, p1, suspend, 1, "work-perm-key-0007")
	// The history is immutable, even for the table owner.
	for _, sql := range []string{
		`UPDATE production_release_work_decisions SET reason='otro'`,
		`DELETE FROM production_release_work_decisions`,
		`INSERT INTO production_release_work_decisions (release_id, version, project_id, organization_id, action, reason, decided_by)
		 SELECT release_id, 4, project_id, organization_id, 'resume', '', decided_by FROM production_release_work_decisions`,
		`INSERT INTO production_release_work_decisions (release_id, version, project_id, organization_id, action, reason, decided_by)
		 SELECT release_id, 3, project_id, organization_id, 'suspend', 'x', decided_by FROM production_release_work_decisions`,
	} {
		if _, err := gs.fx.admin.Exec(gs.ctx, sql); err == nil {
			t.Fatalf("the database accepted: %s", sql)
		}
	}
	// The other tenant sees no row through RLS.
	if err := fiTx(t, gs.fx.store, fiActorB(), func(ctx context.Context) error {
		view, err := gs.fx.store.GetReleaseWork(ctx, gs.fx.projectID, p1)
		if err == nil {
			return fmt.Errorf("tenant B read %+v", view)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// Two different decisions over the same version: exactly one wins.
func TestReleaseWork_ConcurrentDecisionsSingleWinner(t *testing.T) {
	gs := releaseWorkFixture(t, "work-race")
	p1 := gs.p1.Release.ID
	codes := make([]int, 6)
	var wg sync.WaitGroup
	for i := range codes {
		wg.Add(1)
		go func() {
			defer wg.Done()
			codes[i] = gs.decideAs(gs.h.tokenA, p1, fmt.Sprintf(`{"action":"suspend","reason":"motivo %d"}`, i), 1, fmt.Sprintf("work-race-key-%04d", i)).Code
		}()
	}
	wg.Wait()
	won := 0
	for _, code := range codes {
		if code == 200 {
			won++
		} else if code != http.StatusConflict {
			t.Fatalf("codes=%v", codes)
		}
	}
	var rows, events int
	if err := gs.fx.admin.QueryRow(gs.ctx, `SELECT (SELECT count(*) FROM production_release_work_decisions), (SELECT count(*) FROM project_events WHERE type='release_work_suspended')`).Scan(&rows, &events); err != nil {
		t.Fatal(err)
	}
	if won != 1 || rows != 1 || events != 1 {
		t.Fatalf("won=%d rows=%d events=%d codes=%v", won, rows, events, codes)
	}
}

// An advance queued behind the suspension reads it after the lock and stops.
func TestReleaseWork_AdvanceWaitingOnSuspensionFailsClosed(t *testing.T) {
	gs := releaseWorkFixture(t, "work-toctou")
	before := gs.counts(t)
	locked, commit, done := make(chan struct{}), make(chan struct{}), make(chan error, 1)
	go func() {
		done <- fiTx(t, gs.fx.store, fiActorA(), func(ctx context.Context) error {
			_, err := gs.fx.store.DecideReleaseWork(ctx, storage.DecideReleaseWorkCommand{
				ProjectID: gs.fx.projectID, ReleaseID: gs.p1.Release.ID, Action: domain.ReleaseWorkSuspend,
				Reason: "espera", ExpectedVersion: 1, ActorUserID: rlsUserA,
			})
			close(locked)
			<-commit
			return err
		})
	}()
	<-locked
	advanced := make(chan *httptest.ResponseRecorder, 1)
	go func() { advanced <- gs.advance(`{"operation_type":"cnc"}`) }()
	waitForLockWaiter(t, gs)
	close(commit)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	expectConflict(t, <-advanced, workSuspendedCopy, "queued advance")
	gs.gateAssertZeroMutations(t, before, "queued advance")
}

// waitForLockWaiter returns once another session is queued behind a lock.
func waitForLockWaiter(t *testing.T, gs *gateSetup) {
	t.Helper()
	if _, err := gs.fx.admin.Exec(gs.ctx, `
		DO $$ BEGIN
			FOR i IN 1..500 LOOP
				IF EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock') THEN RETURN; END IF;
				PERFORM pg_sleep(0.01);
				PERFORM pg_stat_clear_snapshot();
			END LOOP;
			RAISE EXCEPTION 'nobody is waiting for the lock';
		END $$`); err != nil {
		t.Fatal(err)
	}
}

// Fault injection: if the audit or the lifecycle event cannot be written, the
// decision does not exist.
func TestReleaseWork_FaultRollsBackTheDecision(t *testing.T) {
	for _, table := range []string{"security_audit_events", "project_events"} {
		t.Run(table, func(t *testing.T) {
			gs := releaseWorkFixture(t, "work-fault")
			before := gs.workTrace(t)
			multiOrgExec(t, gs.fx.admin, `CREATE FUNCTION work_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected'; END $$;
				CREATE TRIGGER work_fault BEFORE INSERT ON `+table+` FOR EACH ROW EXECUTE FUNCTION work_fault();`)
			if rr := gs.decideAs(gs.h.tokenA, gs.p1.Release.ID, `{"action":"suspend","reason":"espera"}`, 1, "work-fault-key-0001"); rr.Code < 500 {
				t.Fatalf("fault=%d %s", rr.Code, rr.Body.String())
			}
			if after := gs.workTrace(t); after != before {
				t.Fatalf("partial decision: %s → %s", before, after)
			}
			multiOrgExec(t, gs.fx.admin, `DROP TRIGGER work_fault ON `+table+`; DROP FUNCTION work_fault();`)
			if work := gs.mustDecide(t, gs.p1.Release.ID, `{"action":"suspend","reason":"espera"}`, 1, "work-fault-key-0002"); work.Version != 2 {
				t.Fatalf("retry=%+v", work)
			}
		})
	}
}

// The external workshop that builds the obra reads the stop and is held by it.
func TestReleaseWork_ExternalWorkshopSeesTheStop(t *testing.T) {
	gs := releaseWorkFixture(t, "work-shared")
	gs.mustDecide(t, gs.p1.Release.ID, `{"action":"suspend","reason":"espera"}`, 1, "work-shared-key-0001")
	multiOrgExec(t, gs.fx.admin, `ALTER TABLE projects DISABLE TRIGGER protect_project_organization_ownership;
	 UPDATE projects SET manufacturing_organization_id='`+rlsOrgB+`' WHERE id='`+gs.fx.projectID+`';
	 ALTER TABLE projects ENABLE TRIGGER protect_project_organization_ownership;`)
	rr := gs.call(http.MethodGet, "/api/projects/"+gs.fx.projectID, gs.h.tokenB, "", "", "")
	if rr.Code != 200 || !strings.Contains(rr.Body.String(), `"release_work":{`) || !strings.Contains(rr.Body.String(), `"status":"suspended"`) {
		t.Fatalf("workshop read=%d %s", rr.Code, rr.Body.String())
	}
	claim := gs.call(http.MethodPost, "/api/production/activity/claim", gs.h.tokenB,
		fmt.Sprintf(`{"project_id":%q,"item_id":%q,"sector":"cutting"}`, gs.fx.projectID, gs.itemID), "", "")
	expectConflict(t, claim, workSuspendedCopy, "workshop claim")
	// Deciding stays with the organization that released the work.
	if rr := gs.decideAs(gs.h.tokenB, gs.p1.Release.ID, `{"action":"resume"}`, 2, "work-shared-key-0002"); rr.Code == 200 {
		t.Fatalf("the workshop resumed another organization's work: %s", rr.Body.String())
	}
	// The seller sees the state without the reason.
	seller := gs.call(http.MethodGet, "/api/projects/"+gs.fx.projectID, gs.h.tokenA, "", "", "")
	if !strings.Contains(seller.Body.String(), `"status":"suspended"`) || strings.Contains(seller.Body.String(), "last_decision") {
		t.Fatalf("seller read=%d %s", seller.Code, seller.Body.String())
	}
}

// Work started under a legacy release has no decision: claims, the finish and
// the generation answer exactly what the continuity policy says, never a 500.
func TestReleaseWork_LegacyOwnerIsNotAStoppedWork(t *testing.T) {
	setup := func(t *testing.T, key, sql string) *gateSetup {
		gs := releaseWorkFixture(t, key)
		if _, err := gs.fx.admin.Exec(gs.ctx, sql, gs.fx.projectID); err != nil {
			t.Fatal(err)
		}
		rr := gs.call(http.MethodGet, "/api/projects/"+gs.fx.projectID, gs.h.tokenA, "", "", "")
		if rr.Code != 200 || !strings.Contains(rr.Body.String(), `"release_work":{"release_id":"`+gs.p1.Release.ID) {
			t.Fatalf("the authority must answer for a legacy owner: %d", rr.Code)
		}
		return gs
	}
	generate := func(gs *gateSetup) *httptest.ResponseRecorder {
		return gs.call(http.MethodPut, "/api/projects/"+gs.fx.projectID+"/part-executions", gs.h.tokenA, `{"force":true}`, "", "")
	}
	t.Run("pieces", func(t *testing.T) {
		gs := setup(t, "work-legacy-parts", `UPDATE projects SET
			part_instances = (SELECT jsonb_agg(jsonb_set(e,'{production_revision}','"legacy-rel-9"')) FROM jsonb_array_elements(part_instances) e),
			module_units = (SELECT jsonb_agg(jsonb_set(e,'{production_revision}','"legacy-rel-9"')) FROM jsonb_array_elements(module_units) e)
			WHERE id=$1`)
		finish := gs.call(http.MethodPost, "/api/production/activity/finish/"+gs.claimCutting(t), gs.h.tokenA, `{"pieces_count":1}`, "", "")
		continuityBlocked(t, finish.Code, finish.Body.String(), "finish over legacy pieces")
		rr := generate(gs)
		continuityBlocked(t, rr.Code, rr.Body.String(), "generate over legacy progress")
	})
	t.Run("reservations", func(t *testing.T) {
		gs := setup(t, "work-legacy-reserve", `UPDATE projects SET part_instances=NULL, module_units=NULL,
			material_planning = jsonb_set(jsonb_set(material_planning,'{requirements,release_id}','"legacy-rel-9"'),'{reservations}',
			'[{"id":"r1","kind":"board","material_id":"m1","quantity":2,"status":"active","reserved_at":"2026-09-01T00:00:00Z"}]') WHERE id=$1`)
		gs.claimCutting(t)
		if rr := generate(gs); rr.Code != 200 {
			t.Fatalf("generate over legacy reservations=%d %s", rr.Code, rr.Body.String())
		}
	})
}
