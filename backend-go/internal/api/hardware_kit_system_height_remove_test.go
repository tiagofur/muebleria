package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #1633 «Quitar altura». Real throwaway PostgreSQL with the auth
// middleware's envelope: the happy path (recipe, kit, parts and selector
// gone, insert kept), the in-use / last-height / stale refusals leaving
// everything untouched, and the rollback of a mid-removal failure.

func (e *kitSysE2E) runRemove(t *testing.T, agregadoID, kitID string, version int64) *httptest.ResponseRecorder {
	t.Helper()
	actor := storage.TenantActor{OrganizationID: e.org, UserID: kitSysActor}
	req := withClaims(httptest.NewRequest(http.MethodDelete, "/api/catalog/hardware-kit-systems/"+agregadoID+"/heights/"+kitID, nil), kitSysActor, string(domain.RoleAdmin))
	req.SetPathValue("agregadoId", agregadoID)
	req.SetPathValue("kitHardwareId", kitID)
	req.Header.Set("If-Match", fmt.Sprintf(`"v%d"`, version))
	rec := httptest.NewRecorder()
	err := e.store.WithinTenantTx(req.Context(), actor, func(txCtx context.Context) error {
		e.server.HandleHardwareKitSystemHeightRemove(rec, req.WithContext(txCtx))
		if rec.Code >= http.StatusInternalServerError {
			return errTenantHandlerFailure
		}
		return nil
	})
	if err != nil && rec.Code < http.StatusInternalServerError {
		t.Fatalf("tenant tx failed but handler buffered %d: %v", rec.Code, err)
	}
	return rec
}

func (e *kitSysE2E) runRemovalCheck(t *testing.T, agregadoID, kitID string) *httptest.ResponseRecorder {
	t.Helper()
	actor := storage.TenantActor{OrganizationID: e.org, UserID: kitSysActor}
	req := withClaims(httptest.NewRequest(http.MethodGet, "/x", nil), kitSysActor, string(domain.RoleAdmin))
	req.SetPathValue("agregadoId", agregadoID)
	req.SetPathValue("kitHardwareId", kitID)
	rec := httptest.NewRecorder()
	_ = e.store.WithinTenantTx(req.Context(), actor, func(txCtx context.Context) error {
		e.server.HandleHardwareKitSystemHeightRemovalCheck(rec, req.WithContext(txCtx))
		return nil
	})
	return rec
}

// hardwareRows counts hardware rows by id and option groups by code.
func (e *kitSysE2E) rowCounts(t *testing.T, kitIDs []string, groupCodes []string) (int, int) {
	t.Helper()
	var hw, grp int
	if err := e.migrationPool.QueryRow(context.Background(),
		`SELECT COUNT(*) FROM hardwares WHERE organization_id = $1 AND id::text = ANY($2)
		   OR organization_id = $1 AND kit_hardware_id::text = ANY($2)`, e.org, kitIDs).Scan(&hw); err != nil {
		t.Fatalf("count hardware: %v", err)
	}
	if err := e.migrationPool.QueryRow(context.Background(),
		`SELECT COUNT(*) FROM option_groups WHERE organization_id = $1 AND code = ANY($2)`, e.org, groupCodes).Scan(&grp); err != nil {
		t.Fatalf("count groups: %v", err)
	}
	return hw, grp
}

// familyWithInserts: E 209 (create) + M 108 with an insert and its selector.
func familyWithInserts(t *testing.T, e *kitSysE2E, code string, seed int) (agr, kitE, kitM, insert string) {
	t.Helper()
	agr = heightSystem(t, e, code, seed)
	version, _, _ := e.agregadoState(t, agr)
	if rec := e.runHeight(t, agr, version, heightPayload(code+"-M", seed+1, 108, true, "")); rec.Code != http.StatusCreated {
		t.Fatalf("add height = %d %s", rec.Code, rec.Body.String())
	}
	return agr, kitSystemUUID(seed*10 + 1), kitSystemUUID((seed+1)*10 + 1), kitSystemUUID((seed+1)*10 + 3)
}

func TestHardwareKitSystemHeightRemove_RemovesHeightKitAndSelector_1633(t *testing.T) {
	e := kitSystemE2EStore(t)
	agr, kitE, kitM, insert := familyWithInserts(t, e, "RSYS-A", 81)
	before := e.readFamily(t, agr)
	selector := "RSYS-A-M_INSERTOS"

	if rec := e.runRemovalCheck(t, agr, kitM); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"removable":true`) {
		t.Fatalf("check = %d %s", rec.Code, rec.Body.String())
	}
	rec := e.runRemove(t, agr, kitM, before.version)
	if rec.Code != http.StatusOK {
		t.Fatalf("remove = %d %s", rec.Code, rec.Body.String())
	}
	var out openapi.HardwareKitSystemHeightRemoved
	_ = json.Unmarshal(rec.Body.Bytes(), &out)

	after := e.readFamily(t, agr)
	if after.version != before.version+1 || out.AgregadoVersion != after.version {
		t.Fatalf("version: before %d, after %d, echoed %d", before.version, after.version, out.AgregadoVersion)
	}
	if len(after.variants) != 1 || variantKitID(after.variants[0]) != kitE || after.heightMm != 209 || out.HeightMm != 209 {
		t.Fatalf("variants = %+v, height %d", after.variants, after.heightMm)
	}
	if hw, grp := e.rowCounts(t, []string{kitM}, []string{selector}); hw != 0 || grp != 0 {
		t.Fatalf("kit/parts (%d) or selector (%d) survived", hw, grp)
	}
	if hw, _ := e.rowCounts(t, []string{insert}, nil); hw != 1 {
		t.Fatalf("the insert must be kept, rows = %d", hw)
	}
	if hw, _ := e.rowCounts(t, []string{kitE}, nil); hw < 1 {
		t.Fatal("the other height's kit must be untouched")
	}
}

func TestHardwareKitSystemHeightRemove_RefusalsWriteNothing_1633(t *testing.T) {
	e := kitSystemE2EStore(t)
	agr, kitE, kitM, _ := familyWithInserts(t, e, "RSYS-B", 83)
	other := heightSystem(t, e, "RSYS-B2", 86)
	// Another ensamble references the M kit: removing the height would break it.
	if _, err := e.migrationPool.Exec(context.Background(),
		`UPDATE agregados SET hardware_lines = jsonb_build_array(jsonb_build_object('hardwareId', $1::text)) WHERE id = $2`, kitM, other); err != nil {
		t.Fatalf("seed foreign reference: %v", err)
	}
	before := e.readFamily(t, agr)
	selector := "RSYS-B-M_INSERTOS"

	cases := []struct {
		name    string
		kit     string
		version int64
		code    int
		body    string
	}{
		{"in use", kitM, before.version, http.StatusConflict, "HARDWARE_KIT_SYSTEM_HEIGHT_IN_USE"},
		{"stale", kitE, before.version - 1, http.StatusPreconditionFailed, string(openapi.ApiErrorCodeVersionConflict)},
		{"not a height of the family", kitSystemUUID(999), before.version, http.StatusUnprocessableEntity, "HARDWARE_KIT_SYSTEM_HEIGHTS_MISMATCH"},
	}
	for _, tc := range cases {
		rec := e.runRemove(t, agr, tc.kit, tc.version)
		if rec.Code != tc.code || !strings.Contains(rec.Body.String(), tc.body) {
			t.Fatalf("%s: = %d %s, want %d %s", tc.name, rec.Code, rec.Body.String(), tc.code, tc.body)
		}
		after := e.readFamily(t, agr)
		if after.version != before.version || len(after.variants) != 2 {
			t.Fatalf("%s: something was written: %+v", tc.name, after)
		}
		if hw, grp := e.rowCounts(t, []string{kitM}, []string{selector}); hw < 1 || grp != 1 {
			t.Fatalf("%s: kit (%d) or selector (%d) lost", tc.name, hw, grp)
		}
	}
	if rec := e.runRemovalCheck(t, agr, kitM); !strings.Contains(rec.Body.String(), `"removable":false`) || !strings.Contains(rec.Body.String(), "agregado") {
		t.Fatalf("check must say why: %s", rec.Body.String())
	}
}

func TestHardwareKitSystemHeightRemove_LastHeightIsRefused_1633(t *testing.T) {
	e := kitSystemE2EStore(t)
	agr := heightSystem(t, e, "RSYS-C", 88)
	v := e.readFamily(t, agr)
	kit := variantKitID(v.variants[0])
	rec := e.runRemove(t, agr, kit, v.version)
	if rec.Code != http.StatusUnprocessableEntity || !strings.Contains(rec.Body.String(), "HARDWARE_KIT_SYSTEM_LAST_HEIGHT") {
		t.Fatalf("last height = %d %s", rec.Code, rec.Body.String())
	}
	if rec := e.runRemovalCheck(t, agr, kit); !strings.Contains(rec.Body.String(), `"removable":false`) {
		t.Fatalf("check on the last height: %s", rec.Body.String())
	}
	if e.readFamily(t, agr).version != v.version {
		t.Fatal("refusal wrote")
	}
}

// A failure AFTER the ensamble update (the kit delete) rolls everything back.
func TestHardwareKitSystemHeightRemove_MidFailureRollsBack_1633(t *testing.T) {
	e := kitSystemE2EStore(t)
	agr, _, kitM, _ := familyWithInserts(t, e, "RSYS-D", 91)
	before := e.readFamily(t, agr)
	if _, err := e.migrationPool.Exec(context.Background(), fmt.Sprintf(`
		CREATE FUNCTION probe_1633_remove() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN RAISE EXCEPTION 'probe 1633: kit delete rejected'; END $$;
		CREATE TRIGGER probe_1633_remove BEFORE DELETE ON hardwares
		  FOR EACH ROW WHEN (OLD.id = '%s'::uuid) EXECUTE FUNCTION probe_1633_remove();`, kitM)); err != nil {
		t.Fatalf("install probe trigger: %v", err)
	}
	rec := e.runRemove(t, agr, kitM, before.version)
	if rec.Code < http.StatusInternalServerError {
		t.Fatalf("remove = %d %s, want 5xx from the probe", rec.Code, rec.Body.String())
	}
	after := e.readFamily(t, agr)
	if after.version != before.version || len(after.variants) != 2 {
		t.Fatalf("mid failure left a half removal: %+v", after)
	}
	if _, grp := e.rowCounts(t, []string{kitM}, []string{"RSYS-D-M_INSERTOS"}); grp != 1 {
		t.Fatal("selector deletion was not rolled back")
	}
}

func TestRemoveHeightVariant_1633(t *testing.T) {
	agr := domain.Agregado{VariantSets: []domain.AgregadoVariantSet{{ID: "vs", Dimension: "height", Variants: []domain.ProductVariant{
		{NominalDimensionMm: 209, HardwareID: "k1"},
		{NominalDimensionMm: 108, HardwareID: "k2", CommercialKitHardwareID: "k2c"},
	}}}, HeightMm: 209}
	next, bad := removeHeightVariant(agr, "k1")
	if bad != nil || len(next.VariantSets[0].Variants) != 1 || next.HeightMm != 108 {
		t.Fatalf("remove tallest: %+v %+v", next, bad)
	}
	if len(agr.VariantSets[0].Variants) != 2 {
		t.Fatal("input mutated")
	}
	if _, bad := removeHeightVariant(agr, "k2c"); bad != nil {
		t.Fatalf("commercial kit id must match: %+v", bad)
	}
	if _, bad := removeHeightVariant(agr, "nope"); bad == nil || bad["code"] != "HARDWARE_KIT_SYSTEM_HEIGHTS_MISMATCH" {
		t.Fatalf("unknown kit: %+v", bad)
	}
	one, _ := removeHeightVariant(agr, "k1")
	if _, bad := removeHeightVariant(one, "k2c"); bad == nil || bad["code"] != "HARDWARE_KIT_SYSTEM_LAST_HEIGHT" {
		t.Fatalf("last height: %+v", bad)
	}
}
