package storage_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
)

// #682: labels and QR of one exact release over real PostgreSQL and HTTP.

func (gs *gateSetup) labelsPath(releaseID string) string {
	return "/api/projects/" + gs.fx.projectID + "/production-releases/" + releaseID + "/labels"
}

func (gs *gateSetup) mustLabels(t *testing.T, releaseID string) openapi.ReleaseLabels {
	t.Helper()
	rr := gs.call(http.MethodGet, gs.labelsPath(releaseID), gs.h.tokenA, "", "", "")
	var labels openapi.ReleaseLabels
	if err := json.Unmarshal(rr.Body.Bytes(), &labels); err != nil || rr.Code != 200 {
		t.Fatalf("labels=%d %s (%v)", rr.Code, rr.Body.String(), err)
	}
	return labels
}

func (gs *gateSetup) printLabels(token, releaseID, kind string, ids []string, key string) *httptest.ResponseRecorder {
	body, _ := json.Marshal(map[string]any{"kind": kind, "format": "pdf", "label_ids": ids})
	return gs.call(http.MethodPost, gs.labelsPath(releaseID)+"/prints", token, string(body), "", key)
}

func (gs *gateSetup) mustPrint(t *testing.T, releaseID, kind string, ids []string, key string) openapi.ReleaseLabelPrint {
	t.Helper()
	rr := gs.printLabels(gs.h.tokenA, releaseID, kind, ids, key)
	var receipt openapi.ReleaseLabelPrint
	if err := json.Unmarshal(rr.Body.Bytes(), &receipt); err != nil || rr.Code != 200 {
		t.Fatalf("print=%d %s (%v)", rr.Code, rr.Body.String(), err)
	}
	return receipt
}

func (gs *gateSetup) scanLabel(token, labelID string) *httptest.ResponseRecorder {
	return gs.call(http.MethodGet, "/api/projects/"+gs.fx.projectID+"/label-scan/"+url.PathEscape(labelID), token, "", "", "")
}

func (gs *gateSetup) mustScan(t *testing.T, labelID string) openapi.ReleaseLabelScan {
	t.Helper()
	rr := gs.scanLabel(gs.h.tokenA, labelID)
	var scan openapi.ReleaseLabelScan
	if err := json.Unmarshal(rr.Body.Bytes(), &scan); err != nil || rr.Code != 200 {
		t.Fatalf("scan=%d %s (%v)", rr.Code, rr.Body.String(), err)
	}
	return scan
}

func labelPieceIDs(labels openapi.ReleaseLabels) []string {
	var ids []string
	for _, unit := range labels.Units {
		for _, piece := range unit.Pieces {
			ids = append(ids, piece.PartInstanceIds...)
		}
	}
	return ids
}

// frozenLabels drops what legitimately moves: standing, releases and receipts.
func frozenLabels(t *testing.T, labels openapi.ReleaseLabels) string {
	t.Helper()
	labels.State, labels.WorkStatus, labels.CurrentReleaseNumber = "", "", 0
	labels.Releases, labels.Prints = nil, nil
	raw, err := json.Marshal(labels)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

// Each label maps to the exact release, revision, unit and part, and carries
// the same identity the workshop executes.
func TestReleaseLabels_MapToTheExactReleaseAndPhysicalPieces(t *testing.T) {
	gs := gateSetupFixture(t)
	p1 := gs.p1.Release.ID
	labels := gs.mustLabels(t, p1)

	if labels.Demand.ReleaseID != p1 || labels.Demand.DesignRevisionID != gs.fx.revR3 || labels.State != "current" ||
		labels.LabelSchemaVersion != 1 || len(labels.Units) != 2 || len(labels.Demand.Units) != 2 || labels.ProjectName == nil {
		t.Fatalf("labels of P1: %+v", labels)
	}
	units := map[string]bool{}
	for i, unit := range labels.Units {
		units[unit.FurnitureInstanceID] = true
		if unit.FurnitureInstanceID != labels.Demand.Units[i].FurnitureInstanceID || len(unit.Pieces) != len(labels.Demand.Units[i].Pieces) ||
			unit.ProjectItemID == nil || *unit.ProjectItemID == "" {
			t.Fatalf("unit %d does not match the demand: %+v", i, unit)
		}
		for j, piece := range unit.Pieces {
			demand := labels.Demand.Units[i].Pieces[j]
			if piece.PartID != demand.PartID || int64(len(piece.PartInstanceIds)) != demand.Quantity || piece.MaterialName == nil {
				t.Fatalf("piece %s does not match the demand: %+v / %+v", demand.PartID, piece, demand)
			}
		}
	}
	if !units[gs.fx.fiA] || !units[gs.fx.fiB] {
		t.Fatalf("units=%v", units)
	}

	printed := map[string]bool{}
	for _, id := range labelPieceIDs(labels) {
		if printed[id] {
			t.Fatalf("identity %s is on two labels", id)
		}
		printed[id] = true
	}
	var executed []string
	if err := gs.fx.admin.QueryRow(gs.ctx, `SELECT array_agg(elem->>'id') FROM projects, jsonb_array_elements(part_instances) AS pi(elem)
		WHERE projects.id=$1`, gs.fx.projectID).Scan(&executed); err != nil {
		t.Fatal(err)
	}
	if len(executed) != len(printed) {
		t.Fatalf("%d labels for %d pieces", len(printed), len(executed))
	}
	for _, id := range executed {
		if !printed[id] {
			t.Fatalf("piece %s has no label", id)
		}
	}
}

// Nothing that changes after P1 changes what P1 prints.
func TestReleaseLabels_LaterChangesDoNotChangeTheReprint(t *testing.T) {
	gs := gateSetupFixture(t)
	p1 := gs.p1.Release.ID
	before := gs.mustLabels(t, p1)
	ids := labelPieceIDs(before)
	first := gs.mustPrint(t, p1, "pieces", ids, "labels-frozen-key-0001")

	multiOrgExec(t, gs.fx.admin, `UPDATE material_boards SET name='Material renombrado', code='OTRO-'||left(id::text,8);
		UPDATE edge_bands SET name='Canto renombrado', thickness_mm=9;
		UPDATE customers SET name='Cliente renombrado';
		UPDATE projects SET name='Obra renombrada', kitchen_layout='{"spaces":[]}' WHERE id='`+gs.fx.projectID+`';`)
	p2, _ := continuityCreateP2(t, gs, "labels-frozen")

	after := gs.mustLabels(t, p1)
	if frozenLabels(t, before) != frozenLabels(t, after) {
		t.Fatalf("the labels of P1 changed:\n%s\n%s", frozenLabels(t, before), frozenLabels(t, after))
	}
	if after.State != "superseded" || after.CurrentReleaseNumber != 2 || len(after.Releases) != 2 {
		t.Fatalf("standing of P1 after P2: %+v", after)
	}
	again := gs.mustPrint(t, p1, "pieces", ids, "labels-frozen-key-0002")
	if again.ContentSha256 != first.ContentSha256 || again.PrintNumber != 2 || again.State != "superseded" ||
		again.ReprintedCount != int64(len(ids)) || first.ReprintedCount != 0 || first.State != "current" {
		t.Fatalf("receipts: %+v / %+v", first, again)
	}
	next := gs.mustLabels(t, p2)
	if next.ContentSha256 == first.ContentSha256 || next.State != "current" || *next.ProjectName != "Obra renombrada" {
		t.Fatalf("P2 must print its own facts: %+v", next)
	}
	for _, id := range labelPieceIDs(next) {
		if strings.HasPrefix(id, p1) {
			t.Fatalf("P2 reuses an identity of P1: %s", id)
		}
	}
}

// Releases frozen before the label section still print, from the pinned quote.
func TestReleaseLabels_OlderReleasesPrintWithoutInventingNames(t *testing.T) {
	gs := gateSetupFixture(t)
	p1 := gs.p1.Release.ID
	multiOrgExec(t, gs.fx.admin, `ALTER TABLE production_release_manufacturing_snapshots DISABLE TRIGGER protect_release_manufacturing_snapshots_immutable;
		UPDATE production_release_manufacturing_snapshots SET payload = payload - 'labels';
		ALTER TABLE production_release_manufacturing_snapshots ENABLE TRIGGER protect_release_manufacturing_snapshots_immutable;`)
	before := gs.mustLabels(t, p1)
	if before.Units[0].Pieces[0].MaterialName != nil || before.Units[0].ProjectItemID == nil {
		t.Fatalf("older release: %+v", before.Units[0])
	}
	multiOrgExec(t, gs.fx.admin, `UPDATE projects SET name='Obra renombrada' WHERE id='`+gs.fx.projectID+`';`)
	continuityCreateP2(t, gs, "labels-older")
	if after := gs.mustLabels(t, p1); frozenLabels(t, before) != frozenLabels(t, after) {
		t.Fatalf("the labels of the older release changed:\n%s\n%s", frozenLabels(t, before), frozenLabels(t, after))
	}

	// Without the frozen routing there is no physical identity to print.
	multiOrgExec(t, gs.fx.admin, `ALTER TABLE production_release_manufacturing_snapshots DISABLE TRIGGER protect_release_manufacturing_snapshots_immutable;
		UPDATE production_release_manufacturing_snapshots SET schema_version=1, payload=(payload - 'routing') || '{"schemaVersion":1}'::jsonb WHERE release_id='`+p1+`';`)
	expectConflict(t, gs.call(http.MethodGet, gs.labelsPath(p1), gs.h.tokenA, "", "", ""), "no conserva el despiece exacto", "without routing")
}

// A label is a reference: the scan says where it stands and writes nothing,
// and an old one cannot advance the work of the release that replaced it.
func TestReleaseLabels_ScanTellsTheStandingAndNeverAuthorizes(t *testing.T) {
	gs := releaseWorkFixture(t, "labels-scan")
	trace := gs.workTrace(t)
	piece, unit := gs.mustScan(t, gs.part.ID), gs.mustScan(t, gs.unit.ID)
	if piece.Kind != "pieces" || unit.Kind != "modules" || piece.State != "current" || piece.Notice != nil || unit.Notice != nil ||
		piece.ReleaseNumber != 1 || piece.ExecutionStatus == nil || piece.Description == "" {
		t.Fatalf("scan of P1: %+v / %+v", piece, unit)
	}

	gs.mustDecide(t, gs.p1.Release.ID, `{"action":"suspend","reason":"espera"}`, 1, "labels-scan-key-0001")
	if scan := gs.mustScan(t, gs.part.ID); scan.Notice == nil || !strings.Contains(*scan.Notice, workSuspendedCopy) {
		t.Fatalf("scan of a suspended work: %+v", scan)
	}
	gs.mustPrint(t, gs.p1.Release.ID, "modules", []string{gs.unit.ID}, "labels-scan-key-0002")
	gs.mustDecide(t, gs.p1.Release.ID, `{"action":"resume"}`, 2, "labels-scan-key-0003")

	p2, _ := continuityCreateP2(t, gs, "labels-scan")
	const replaced = "Etiqueta de la liberación #1, reemplazada por la liberación #2"
	if scan := gs.mustScan(t, gs.part.ID); scan.State != "superseded" || scan.Notice == nil || !strings.Contains(*scan.Notice, replaced) {
		t.Fatalf("scan of a replaced label: %+v", scan)
	}
	before := gs.workTrace(t)
	project := "/api/projects/" + gs.fx.projectID
	expectConflict(t, gs.call(http.MethodPost, project+"/parts/"+gs.part.ID+"/advance", gs.h.tokenA, `{"operation_type":"cnc","source":"scan"}`, "", ""), replaced, "scanned part")
	expectConflict(t, gs.call(http.MethodPost, project+"/units/"+gs.unit.ID+"/advance", gs.h.tokenA, `{"target_status":"assembly","source":"scan"}`, "", ""), replaced, "scanned unit")
	// P2 has labels before the workshop has its pieces.
	fresh := labelPieceIDs(gs.mustLabels(t, p2))[0]
	if scan := gs.mustScan(t, fresh); scan.ExecutionStatus != nil || scan.Notice == nil {
		t.Fatalf("scan without executions: %+v", scan)
	}
	expectConflict(t, gs.call(http.MethodPost, project+"/parts/"+fresh+"/advance", gs.h.tokenA, `{"operation_type":"cut","source":"scan"}`, "", ""), "todavía no tiene piezas generadas", "piece without executions")
	if after := gs.workTrace(t); after != before {
		t.Fatalf("scanning left a trace: %s → %s", before, after)
	}
	if trace == before {
		t.Fatal("the trace must notice the P2 release")
	}
	for _, id := range []string{"x", gs.part.ID + "9", "99999999-9999-4999-8999-999999999999:a:b:p1", gs.itemID + "-p1"} {
		if rr := gs.scanLabel(gs.h.tokenA, id); rr.Code != http.StatusNotFound {
			t.Fatalf("unknown label %q=%d %s", id, rr.Code, rr.Body.String())
		}
	}
}

func TestReleaseLabels_ReceiptsAreExactIdempotentAndImmutable(t *testing.T) {
	gs := releaseWorkFixture(t, "labels-print")
	p1 := gs.p1.Release.ID
	ids := labelPieceIDs(gs.mustLabels(t, p1))
	trace := gs.workTrace(t)

	first := gs.mustPrint(t, p1, "pieces", ids[:1], "labels-print-key-0001")
	replay := gs.mustPrint(t, p1, "pieces", ids[:1], "labels-print-key-0001")
	if first.PrintNumber != 1 || replay != first {
		t.Fatalf("a retry printed again: %+v / %+v", first, replay)
	}
	mixed := gs.mustPrint(t, p1, "pieces", append([]string{ids[0]}, ids...), "labels-print-key-0002")
	if mixed.LabelCount != int64(len(ids)) || mixed.ReprintedCount != 1 {
		t.Fatalf("mixed print: %+v", mixed)
	}
	for name, rr := range map[string]*httptest.ResponseRecorder{
		"unknown piece":  gs.printLabels(gs.h.tokenA, p1, "pieces", []string{p1 + ":x:y:p1"}, "labels-print-key-0003"),
		"unit as piece":  gs.printLabels(gs.h.tokenA, p1, "pieces", []string{gs.unit.ID}, "labels-print-key-0004"),
		"nothing":        gs.printLabels(gs.h.tokenA, p1, "pieces", []string{}, "labels-print-key-0005"),
		"unknown kind":   gs.printLabels(gs.h.tokenA, p1, "boxes", ids[:1], "labels-print-key-0006"),
		"without a key":  gs.printLabels(gs.h.tokenA, p1, "pieces", ids[:1], ""),
		"unknown format": gs.call(http.MethodPost, gs.labelsPath(p1)+"/prints", gs.h.tokenA, `{"kind":"pieces","format":"doc","label_ids":["`+ids[0]+`"]}`, "", "labels-print-key-0007"),
	} {
		if rr.Code < 400 || rr.Code >= 500 {
			t.Fatalf("%s=%d %s", name, rr.Code, rr.Body.String())
		}
	}

	// Two operators print at once: both receipts stay, numbered apart.
	var group sync.WaitGroup
	codes := make([]int, 4)
	for i := range codes {
		group.Add(1)
		go func() {
			defer group.Done()
			codes[i] = gs.printLabels(gs.h.tokenA, p1, "pieces", ids, fmt.Sprintf("labels-print-race-000%d", i)).Code
		}()
	}
	group.Wait()
	prints := gs.mustLabels(t, p1).Prints
	if len(prints) != 6 || prints[0].PrintNumber != 6 || prints[0].PrintedByName == "" {
		t.Fatalf("codes=%v receipts=%+v", codes, prints)
	}
	if after := gs.workTrace(t); after != trace {
		t.Fatalf("printing changed the work: %s → %s", trace, after)
	}
	for _, sql := range []string{
		`UPDATE production_release_label_prints SET printed_by_name='otro'`,
		`DELETE FROM production_release_label_prints`,
	} {
		if _, err := gs.fx.admin.Exec(gs.ctx, sql); err == nil {
			t.Fatalf("the database accepted: %s", sql)
		}
	}
}

func TestReleaseLabels_PermissionsAndIsolation(t *testing.T) {
	gs := releaseWorkFixture(t, "labels-perm")
	p1 := gs.p1.Release.ID
	ids := labelPieceIDs(gs.mustLabels(t, p1))
	gs.mustPrint(t, p1, "pieces", ids, "labels-perm-key-0001")
	for name, check := range map[string]struct {
		rr   *httptest.ResponseRecorder
		code int
	}{
		"seller read":  {gs.call(http.MethodGet, gs.labelsPath(p1), gs.h.tokenSeller, "", "", ""), http.StatusForbidden},
		"seller print": {gs.printLabels(gs.h.tokenSeller, p1, "pieces", ids, "labels-perm-key-0002"), http.StatusForbidden},
		"seller scan":  {gs.scanLabel(gs.h.tokenSeller, ids[0]), http.StatusForbidden},
		"other read":   {gs.call(http.MethodGet, gs.labelsPath(p1), gs.h.tokenB, "", "", ""), http.StatusNotFound},
		"other print":  {gs.printLabels(gs.h.tokenB, p1, "pieces", ids, "labels-perm-key-0003"), http.StatusNotFound},
		"other scan":   {gs.scanLabel(gs.h.tokenB, ids[0]), http.StatusNotFound},
		"no session":   {gs.scanLabel("", ids[0]), http.StatusUnauthorized},
	} {
		if check.rr.Code != check.code {
			t.Fatalf("%s=%d %s", name, check.rr.Code, check.rr.Body.String())
		}
	}
	if prints := gs.mustLabels(t, p1).Prints; len(prints) != 1 {
		t.Fatalf("refused prints left receipts: %+v", prints)
	}
}

// An obra manufactured by another organization: its workshop prints and scans
// the labels, and the organization that sold and released it sees none (#327).
func TestReleaseLabels_BelongToTheOrganizationThatManufactures(t *testing.T) {
	gs := releaseWorkFixture(t, "labels-shared")
	p1 := gs.p1.Release.ID
	own := gs.mustLabels(t, p1)
	ids := labelPieceIDs(own)
	// Receipts are private to who printed them, and so is their numbering.
	gs.mustPrint(t, p1, "pieces", ids, "labels-shared-key-0008")
	multiOrgExec(t, gs.fx.admin, `ALTER TABLE projects DISABLE TRIGGER protect_project_organization_ownership;
	 UPDATE projects SET manufacturing_organization_id='`+rlsOrgB+`' WHERE id='`+gs.fx.projectID+`';
	 ALTER TABLE projects ENABLE TRIGGER protect_project_organization_ownership;`)

	rr := gs.call(http.MethodGet, gs.labelsPath(p1), gs.h.tokenB, "", "", "")
	var workshop openapi.ReleaseLabels
	if err := json.Unmarshal(rr.Body.Bytes(), &workshop); err != nil || rr.Code != 200 {
		t.Fatalf("workshop labels=%d %s", rr.Code, rr.Body.String())
	}
	if frozenLabels(t, workshop) != frozenLabels(t, own) {
		t.Fatalf("the workshop reads other labels:\n%s\n%s", frozenLabels(t, workshop), frozenLabels(t, own))
	}
	for i := range 2 {
		printed := gs.printLabels(gs.h.tokenB, p1, "pieces", ids, fmt.Sprintf("labels-shared-key-000%d", i))
		if printed.Code != 200 || !strings.Contains(printed.Body.String(), fmt.Sprintf(`"print_number":%d`, i+1)) {
			t.Fatalf("workshop print=%d %s", printed.Code, printed.Body.String())
		}
	}
	if scan := gs.scanLabel(gs.h.tokenB, ids[0]); scan.Code != 200 || !strings.Contains(scan.Body.String(), `"state":"current"`) {
		t.Fatalf("workshop scan=%d %s", scan.Code, scan.Body.String())
	}
	for name, rr := range map[string]*httptest.ResponseRecorder{
		"read":  gs.call(http.MethodGet, gs.labelsPath(p1), gs.h.tokenA, "", "", ""),
		"print": gs.printLabels(gs.h.tokenA, p1, "pieces", ids, "labels-shared-key-0009"),
		"scan":  gs.scanLabel(gs.h.tokenA, ids[0]),
	} {
		if rr.Code != http.StatusNotFound {
			t.Fatalf("seller %s=%d %s", name, rr.Code, rr.Body.String())
		}
	}
	// The labels are all the workshop gets from the private snapshot.
	if demand := gs.call(http.MethodGet, strings.TrimSuffix(gs.labelsPath(p1), "labels")+"cutting-demand", gs.h.tokenB, "", "", ""); demand.Code == 200 {
		t.Fatalf("the snapshot opened to the workshop: %s", demand.Body.String())
	}
}

// A print as large as the contract allows is refused for its ids, not its size.
func TestReleaseLabels_LargePrintsFitInTheRequest(t *testing.T) {
	gs := gateSetupFixture(t)
	p1 := gs.p1.Release.ID
	ids := make([]string, 20000)
	for i := range ids {
		ids[i] = fmt.Sprintf("%s:%s:%s:p%d", p1, gs.fx.fiA, strings.Repeat("x", 50), i)
	}
	rr := gs.printLabels(gs.h.tokenA, p1, "pieces", ids, "labels-large-key-0001")
	if rr.Code != http.StatusBadRequest || !strings.Contains(rr.Body.String(), "no son de esta liberación") {
		t.Fatalf("large print=%d %s", rr.Code, rr.Body.String())
	}
}
