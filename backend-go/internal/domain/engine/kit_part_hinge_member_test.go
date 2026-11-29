package engine

import (
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1734: pos:hinge (#1715) declares a DOOR-mounted kit piece. As a recipe
// member of an assembly it does not apply — the assembly axis has no hinge
// ref (calculateAxisPlacementCoord rejected it as `invalid reference
// 'hinge'`). The member takes the undeclared placement (same as no label);
// TS parity: kitPartMemberConfig (hardwareKit.ts).

func hingeLabeledKitPart(kitID string) domain.Hardware {
	return domain.Hardware{
		ID: "hw-copa", Code: "HER-BIS-QA1031-COPA", Name: "Bisagra QA — Copa (fija al mueble)",
		KitHardwareID: &kitID, Active: true,
		DesignParts: []domain.HardwareDesignPart{
			{ComponentName: "HER-BIS-QA1031-COPA", ActorMembership: "body", Label: "pos:hinge:0:-37:0"},
		},
	}
}

func TestKitPartMemberIgnoresHingeLabel_1734(t *testing.T) {
	m := kitPartMember(hingeLabeledKitPart("kit-1"), "AGR-CAJ", "")
	if m.Placement.X.Ref != domain.AxisRefMin || m.Placement.X.OffsetMm != 0 {
		t.Fatalf("X = %v/%g, want min/0 (undeclared placement)", m.Placement.X.Ref, m.Placement.X.OffsetMm)
	}
	if m.Placement.Y.OffsetMm != 0 || m.Placement.Z.OffsetMm != 0 {
		t.Fatalf("Y/Z = %g/%g, want 0/0 (the door label does not apply)", m.Placement.Y.OffsetMm, m.Placement.Z.OffsetMm)
	}
	if m.ActorMembership != "body" {
		t.Fatalf("actor = %q, want body (Al abrir still rules)", m.ActorMembership)
	}
	if _, err := calculateAxisPlacementCoord("x", m.Placement.X, 500, domain.HardwareDimensions{}); err != nil {
		t.Fatalf("the member must resolve: %v", err)
	}
}

func TestSyncExistingMemberIgnoresHingeLabel_1734(t *testing.T) {
	kitID := "kit-1"
	catalog := domain.Catalog{Hardware: []domain.Hardware{hingeLabeledKitPart(kitID)}}
	agr := domain.Agregado{ID: "agr-x", Code: "AGR-X", RigidMembers: []domain.AgregadoRigidMember{{
		MemberID: "hinge_cup",
		Role:     "hinge_cup",
		Source: domain.RigidMemberSource{
			Kind:  domain.RigidMemberSourceFixed,
			Fixed: &domain.FixedHardwareSource{HardwareID: "hw-copa"},
		},
		Placement: domain.AssemblyAnchorRule{
			X: domain.AssemblyAxisPlacement{Ref: domain.AxisRefMax, OffsetMm: -4},
			Y: domain.AssemblyAxisPlacement{Ref: domain.AxisRefMin, OffsetMm: 2},
			Z: domain.AssemblyAxisPlacement{Ref: domain.AxisRefMin},
		},
		BOMRole: domain.BOMRoleIncludedInKit,
	}}}
	got := syncAgregadoRigidMembersFromCatalog(agr, catalog, kitID)
	if len(got.RigidMembers) != 1 {
		t.Fatalf("members = %d, want 1", len(got.RigidMembers))
	}
	p := got.RigidMembers[0].Placement
	if p.X.Ref != domain.AxisRefMax || p.X.OffsetMm != -4 || p.Y.OffsetMm != 2 {
		t.Fatalf("placement = %+v, want the recipe's own (max/-4, y 2): the hinge label must not overwrite it", p)
	}
}
