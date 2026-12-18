package domain

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

// Autoridad única: contracts/fixtures/technicalWorkflowTransitions.contract.json,
// leída también por packages/domain/src/crm/technicalWorkflowParity.test.ts.
func TestAvailableTechnicalTransitionsParity(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "contracts", "fixtures", "technicalWorkflowTransitions.contract.json"))
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	var fixture struct {
		Transitions map[string][]string `json:"transitions"`
		AllRoles    []string            `json:"allRoles"`
		UpdateRoles []string            `json:"updateRoles"`
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatalf("decode fixture: %v", err)
	}
	if len(fixture.Transitions) != 8 {
		t.Fatalf("fixture must list the 8 technical statuses, got %d", len(fixture.Transitions))
	}
	for from, want := range fixture.Transitions {
		got := []string{}
		for _, s := range AvailableTechnicalTransitions(TechnicalStatus(from)) {
			got = append(got, string(s))
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("%s: got %v, want %v", from, got, want)
		}
	}
	allowed := map[string]bool{}
	for _, r := range fixture.UpdateRoles {
		allowed[r] = true
	}
	for _, r := range fixture.AllRoles {
		if got := RoleCanUpdateTechnicalWorkflow(UserRole(r)); got != allowed[r] {
			t.Errorf("RoleCanUpdateTechnicalWorkflow(%s) = %v, fixture says %v", r, got, allowed[r])
		}
	}
}

func TestTechnicalTransitionAllowed(t *testing.T) {
	cases := []struct {
		from, to TechnicalStatus
		want     bool
	}{
		{"", TechStatusInReview, true},
		{TechStatusInReview, TechStatusInReview, true},
		{TechStatusPendingAssignment, TechStatusCompleted, false},
		{TechStatusInWorkshop, TechStatusReadyToInstall, true},
		{TechStatusInWorkshop, "bogus", false},
	}
	for _, c := range cases {
		if got := TechnicalTransitionAllowed(c.from, c.to); got != c.want {
			t.Errorf("%q→%q: got %v, want %v", c.from, c.to, got, c.want)
		}
	}
}

func TestAfterSalesRoles(t *testing.T) {
	if RoleCanOpenWarranty(RoleAlmacen) || RoleCanWorkWarranty(RoleAlmacen) || RoleCanUpdateTechnicalWorkflow(RoleAlmacen) {
		t.Fatal("almacén must not open/work warranties nor move the technical workflow")
	}
	if !RoleCanOpenWarranty(RoleVendedor) || RoleCanDeleteWarranty(RoleVendedor) {
		t.Fatal("vendedor opens warranties but never hard-deletes them")
	}
	if RoleCanUpdateTechnicalWorkflow(RoleVendedor) {
		t.Fatal("vendedor must not approve for production")
	}
	if !RoleCanWorkWarranty(RoleProduccion) || RoleCanForceTechnicalRelease(RoleProduccion) {
		t.Fatal("producción works tickets but cannot force a release")
	}
}
