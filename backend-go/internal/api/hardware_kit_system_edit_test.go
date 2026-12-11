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

// #1633 «Editar familia». Real throwaway PostgreSQL with the auth
// middleware's envelope (rollback on ≥500, commit otherwise): the happy path,
// the stale (412) and refused (422) paths and the rollback of a mid-edit
// failure are proven by readback.

func (e *kitSysE2E) runEdit(t *testing.T, agregadoID string, version int64, body string) *httptest.ResponseRecorder {
	t.Helper()
	actor := storage.TenantActor{OrganizationID: e.org, UserID: kitSysActor}
	req := withClaims(httptest.NewRequest(http.MethodPut, "/api/catalog/hardware-kit-systems/"+agregadoID, strings.NewReader(body)), kitSysActor, string(domain.RoleAdmin))
	req.SetPathValue("agregadoId", agregadoID)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("If-Match", fmt.Sprintf(`"v%d"`, version))
	rec := httptest.NewRecorder()
	err := e.store.WithinTenantTx(req.Context(), actor, func(txCtx context.Context) error {
		e.server.HandleHardwareKitSystemUpdate(rec, req.WithContext(txCtx))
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

// familyRead is the readback of an edited family: ensamble + its kits.
type familyRead struct {
	version  int64
	name     string
	brand    string
	heightMm int
	variants []domain.ProductVariant
	kitCost  map[string]float64
}

func (e *kitSysE2E) readFamily(t *testing.T, id string) familyRead {
	t.Helper()
	actor := storage.TenantActor{OrganizationID: e.org, UserID: kitSysActor}
	out := familyRead{kitCost: map[string]float64{}}
	err := e.store.WithinTenantTx(context.Background(), actor, func(ctx context.Context) error {
		a, err := e.store.GetAgregadoByIDWithRecipe(ctx, id)
		if err != nil {
			return err
		}
		out.version, out.name, out.heightMm = a.Version, a.Name, a.HeightMm
		if a.DrawerSystem != nil {
			out.brand = a.DrawerSystem.Brand
		}
		for _, vs := range a.VariantSets {
			if vs.Dimension != "height" {
				continue
			}
			out.variants = vs.Variants
			for _, v := range vs.Variants {
				h, err := e.store.GetHardwareByID(ctx, variantKitID(v))
				if err != nil {
					return err
				}
				out.kitCost[h.ID] = h.CostPerUnit
			}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("family readback: %v", err)
	}
	return out
}

// twoHeightFamily: E 209 (create) + M 108 (add height). Returns the ensamble
// id, the E kit id and the M kit id.
func twoHeightFamily(t *testing.T, e *kitSysE2E, code string, seed int) (string, string, string) {
	t.Helper()
	agrID := heightSystem(t, e, code, seed)
	version, _, _ := e.agregadoState(t, agrID)
	if rec := e.runHeight(t, agrID, version, heightPayload(code+"-M", seed+1, 108, false, "")); rec.Code != http.StatusCreated {
		t.Fatalf("add height = %d %s", rec.Code, rec.Body.String())
	}
	return agrID, kitSystemUUID(seed*10 + 1), kitSystemUUID((seed+1)*10 + 1)
}

func editPayload(name string, heights ...string) string {
	return fmt.Sprintf(`{"name":%q,"drawer_system":{"brand":"Blum","line":"Legrabox"},"heights":[%s]}`, name, strings.Join(heights, ","))
}

func editHeight(kitID, label string, nominal, back, cost float64) string {
	backJSON := ""
	if back > 0 {
		backJSON = fmt.Sprintf(`,"backHeightMm":%g`, back)
	}
	return fmt.Sprintf(`{"kit_hardware_id":%q,"label":%q,"nominalDimensionMm":%g%s,"cost_per_unit":%g}`, kitID, label, nominal, backJSON, cost)
}

func TestHardwareKitSystemUpdate_EditsFamilyAtomically_1633(t *testing.T) {
	e := kitSystemE2EStore(t)
	agrID, kitE, kitM := twoHeightFamily(t, e, "ESYS-A", 51)
	before := e.readFamily(t, agrID)

	// Reorder (M first), relabel, retune the minimum and the back height,
	// change one price.
	body := editPayload("Legrabox editada",
		editHeight(kitM, "M", 106, 90, 310),
		editHeight(kitE, "E alta", 212, 185, 420))
	rec := e.runEdit(t, agrID, before.version, body)
	if rec.Code != http.StatusOK {
		t.Fatalf("edit = %d %s", rec.Code, rec.Body.String())
	}
	var out openapi.HardwareKitSystemUpdated
	_ = json.Unmarshal(rec.Body.Bytes(), &out)

	after := e.readFamily(t, agrID)
	if after.version != before.version+1 || out.AgregadoVersion != after.version {
		t.Fatalf("version: before %d, after %d, echoed %d", before.version, after.version, out.AgregadoVersion)
	}
	if after.name != "Legrabox editada" || after.brand != "Blum" {
		t.Fatalf("identity = %q / %q", after.name, after.brand)
	}
	if len(after.variants) != 2 || variantKitID(after.variants[0]) != kitM || variantKitID(after.variants[1]) != kitE {
		t.Fatalf("order = %+v", after.variants)
	}
	m, eh := after.variants[0], after.variants[1]
	if m.Label != "M" || m.NominalDimensionMm != 106 || m.BackHeightMm != 90 {
		t.Fatalf("M = %+v", m)
	}
	if eh.Label != "E alta" || eh.NominalDimensionMm != 212 || eh.BackHeightMm != 185 {
		t.Fatalf("E = %+v", eh)
	}
	if after.heightMm != 212 || out.HeightMm != 212 {
		t.Fatalf("external height = %d (echo %d), want 212", after.heightMm, out.HeightMm)
	}
	if after.kitCost[kitM] != 310 || after.kitCost[kitE] != 420 {
		t.Fatalf("kit prices = %+v", after.kitCost)
	}
	if len(out.Kits) != 2 {
		t.Fatalf("echoed kits = %+v", out.Kits)
	}
}

func TestHardwareKitSystemUpdate_StaleAndMismatchWriteNothing_1633(t *testing.T) {
	e := kitSystemE2EStore(t)
	agrID, kitE, kitM := twoHeightFamily(t, e, "ESYS-B", 61)
	before := e.readFamily(t, agrID)
	ok := editPayload("Otra", editHeight(kitE, "E", 209, 0, 999), editHeight(kitM, "M", 108, 0, 999))

	cases := []struct {
		name    string
		version int64
		body    string
		status  int
	}{
		{"stale If-Match", before.version - 1, ok, http.StatusPreconditionFailed},
		{"height removed", before.version, editPayload("Otra", editHeight(kitE, "E", 209, 0, 999)), http.StatusUnprocessableEntity},
		{"foreign kit", before.version, editPayload("Otra", editHeight(kitE, "E", 209, 0, 999), editHeight(kitSystemUUID(999), "X", 150, 0, 1)), http.StatusUnprocessableEntity},
		{"duplicate minimum", before.version, editPayload("Otra", editHeight(kitE, "E", 108, 0, 999), editHeight(kitM, "M", 108, 0, 999)), http.StatusUnprocessableEntity},
		{"duplicate label", before.version, editPayload("Otra", editHeight(kitE, "m", 209, 0, 999), editHeight(kitM, "M", 108, 0, 999)), http.StatusUnprocessableEntity},
		{"empty name", before.version, editPayload("  ", editHeight(kitE, "E", 209, 0, 999), editHeight(kitM, "M", 108, 0, 999)), http.StatusUnprocessableEntity},
		{"negative price", before.version, editPayload("Otra", editHeight(kitE, "E", 209, 0, -1), editHeight(kitM, "M", 108, 0, 999)), http.StatusUnprocessableEntity},
	}
	for _, tc := range cases {
		rec := e.runEdit(t, agrID, tc.version, tc.body)
		if rec.Code != tc.status {
			t.Fatalf("%s: status = %d %s, want %d", tc.name, rec.Code, rec.Body.String(), tc.status)
		}
		after := e.readFamily(t, agrID)
		if after.version != before.version || after.name != before.name || after.kitCost[kitE] != before.kitCost[kitE] || after.kitCost[kitM] != before.kitCost[kitM] {
			t.Fatalf("%s: something was written: before %+v, after %+v", tc.name, before, after)
		}
	}
	if rec := e.runEdit(t, agrID, before.version-1, ok); !strings.Contains(rec.Body.String(), string(openapi.ApiErrorCodeVersionConflict)) {
		t.Fatalf("412 must carry VERSION_CONFLICT: %s", rec.Body.String())
	}
}

// A kit price update that fails AFTER the ensamble update rolls the ensamble
// back too: a trigger (installed with the owner role) rejects updates of the
// M kit, so the handler answers 5xx after its If-Match write already ran.
func TestHardwareKitSystemUpdate_MidFailureRollsBackEnsamble_1633(t *testing.T) {
	e := kitSystemE2EStore(t)
	agrID, kitE, kitM := twoHeightFamily(t, e, "ESYS-C", 71)
	before := e.readFamily(t, agrID)
	ctx := context.Background()
	if _, err := e.migrationPool.Exec(ctx, fmt.Sprintf(`
		CREATE FUNCTION probe_1633_reject() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN RAISE EXCEPTION 'probe 1633: kit update rejected'; END $$;
		CREATE TRIGGER probe_1633 BEFORE UPDATE ON hardwares
		  FOR EACH ROW WHEN (OLD.id = '%s'::uuid) EXECUTE FUNCTION probe_1633_reject();`, kitM)); err != nil {
		t.Fatalf("install probe trigger: %v", err)
	}
	body := editPayload("Rota", editHeight(kitE, "E", 209, 0, 1), editHeight(kitM, "M", 108, 0, 2))
	rec := e.runEdit(t, agrID, before.version, body)
	if rec.Code < http.StatusInternalServerError {
		t.Fatalf("edit = %d %s, want 5xx from the probe", rec.Code, rec.Body.String())
	}
	after := e.readFamily(t, agrID)
	if after.version != before.version || after.name != before.name || after.kitCost[kitE] != before.kitCost[kitE] {
		t.Fatalf("mid failure left a half edit: before %+v, after %+v", before, after)
	}
}

func TestDrawerFamilyEditValidation_1633(t *testing.T) {
	agr := domain.Agregado{
		Code: "X-CAJON",
		VariantSets: []domain.AgregadoVariantSet{{ID: "vs", Dimension: "height", Variants: []domain.ProductVariant{
			{NominalDimensionMm: 209, HardwareID: "k1"},
			{NominalDimensionMm: 108, HardwareID: "k2", CommercialKitHardwareID: "k2c"},
		}}},
	}
	if !isDrawerFamily(agr) {
		t.Fatal("legacy «-CAJON» with heights must be a family")
	}
	if isDrawerFamily(domain.Agregado{Code: "X-CAJON"}) {
		t.Fatal("«-CAJON» without heights is not a family")
	}
	edits := []drawerFamilyEdit{{kitID: "k2c", label: "M", nominal: 108, cost: 1}, {kitID: "k1", label: "E", nominal: 209, cost: 1}}
	next, mismatch := applyDrawerFamilyEdits(agr, "Nombre", nil, edits)
	if mismatch != nil {
		t.Fatalf("commercial kit id must match: %+v", mismatch)
	}
	if next.DrawerSystem == nil {
		t.Fatal("the marker becomes explicit after an edit")
	}
	if got := next.VariantSets[0].Variants[0]; got.HardwareID != "k2" || got.CommercialKitHardwareID != "k2c" || got.Label != "M" {
		t.Fatalf("reordered variant lost its identity: %+v", got)
	}
	if next.HeightMm != 209 {
		t.Fatalf("height = %d", next.HeightMm)
	}
	if _, mismatch := applyDrawerFamilyEdits(agr, "Nombre", nil, edits[:1]); mismatch == nil {
		t.Fatal("a missing height must be a mismatch")
	}
}
