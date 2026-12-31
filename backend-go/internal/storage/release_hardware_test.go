package storage_test

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

func hardwareTotals(units []storage.ReleaseHardwareUnit) map[string]float64 {
	totals := map[string]float64{}
	for _, unit := range units {
		for _, line := range unit.Lines {
			totals[line.HardwareID] += line.Quantity
		}
	}
	return totals
}

// #1990: the workshop mounts what the release bought. With gola each furniture
// reads its profile and no handle; with handles it reads its handle.
func TestReleaseHardware_IsWhatTheReleaseBought(t *testing.T) {
	for name, tc := range map[string]struct {
		style *domain.GripStyle
		gola  bool
	}{
		"gola":     {golaStyleForAllTypes("Gola del taller", openingProfileID), true},
		"jaladera": {handleStyleForAllTypes("Jaladera del taller"), false},
	} {
		t.Run(name, func(t *testing.T) {
			fx := releaseFixtureWithOpeningChoices(t, "BODY", map[string]string{"BODY": releaseMaterial, "JALADERA": golaHandle}, `
				INSERT INTO hardwares (id, code, name, unit, cost_per_unit, organization_id)
				VALUES ('`+golaHandle+`', 'JAL-1990', 'Jaladera barra', 'piece', 30, '`+rlsOrgA+`');
				INSERT INTO option_groups (id, code, name, kind, required, organization_id)
				VALUES ('93000000-0000-0000-0000-000000001990', 'JALADERA', 'Jaladera', 'hardware', FALSE, '`+rlsOrgA+`');
				INSERT INTO option_group_members (option_group_id, entity_id, organization_id)
				VALUES ('93000000-0000-0000-0000-000000001990', '`+golaHandle+`', '`+rlsOrgA+`');
				INSERT INTO hardware_lines (id, module_id, quantity, option_role, organization_id)
				VALUES ('71000000-0000-0000-0000-000000001990', '`+fiModuleA+`', 1, 'JALADERA', '`+rlsOrgA+`');`)
			seedVerifiedGolaProfile(t, fx.store, openingProfileID)
			applyGripStyle(t, fx.store, fx.projectID, tc.style)
			quoteID := fx.quoteQ3
			if tc.gola {
				quoteID = requoteWithGola(t, fx).ID
			}

			read := func(releaseID string) (view *storage.ReleaseHardwareView) {
				t.Helper()
				if err := releaseTx(t, fx.store, fiActorA(), func(ctx context.Context) (err error) {
					view, err = fx.store.GetReleaseHardware(ctx, fx.projectID, releaseID)
					return err
				}); err != nil {
					t.Fatalf("release hardware: %v", err)
				}
				return view
			}
			var releaseID string
			if err := releaseTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
				release, err := fx.store.CreateProductionRelease(ctx, storage.CreateProductionReleaseCommand{
					ProjectID: fx.projectID, DesignRevisionID: fx.revR3, QuoteRevisionID: quoteID, ActorUserID: rlsUserA,
				})
				if err == nil {
					releaseID = release.Release.ID
				}
				return err
			}); err != nil {
				t.Fatalf("release: %v", err)
			}

			view := read(releaseID)
			totals := hardwareTotals(view.Units)
			if tc.gola != (totals[openingHWProfile] > 0 && totals[openingHWSupport] > 0) || tc.gola == (totals[golaHandle] == 2) {
				t.Fatalf("mounted hardware = %v", totals)
			}
			if len(view.Units) != 2 || view.Units[0].ProjectItemID == "" {
				t.Fatalf("units = %+v, want the two furniture with their quote line", view.Units)
			}
			// Nothing here is sold by package: bought and mounted are the same.
			purchase := map[string]float64{}
			for _, line := range view.Purchase {
				purchase[line.HardwareID] = line.Quantity
			}
			if len(purchase) != len(totals) {
				t.Fatalf("bought %v and mounted %v", purchase, totals)
			}
			for id, quantity := range totals {
				if diff := purchase[id] - quantity; diff > 1e-9 || diff < -1e-9 {
					t.Fatalf("%s: bought %v and mounted %v", id, purchase[id], quantity)
				}
			}

			before, _ := json.Marshal(view)
			multiOrgExec(t, fx.admin, `UPDATE hardware_lines SET quantity=9 WHERE id='71000000-0000-0000-0000-000000001990';
				UPDATE hardwares SET active=FALSE WHERE id='`+golaHandle+`';`)
			if after, _ := json.Marshal(read(releaseID)); string(after) != string(before) {
				t.Fatalf("a later change moved the released hardware:\n%s\n%s", before, after)
			}
		})
	}
}

func TestReleaseHardware_PermissionsAndIsolation(t *testing.T) {
	gs := gateSetupFixture(t)
	path := strings.TrimSuffix(gs.labelsPath(gs.p1.Release.ID), "labels") + "hardware"
	rr := gs.call(http.MethodGet, path, gs.h.tokenA, "", "", "")
	var got openapi.ReleaseHardware
	if err := json.Unmarshal(rr.Body.Bytes(), &got); err != nil || rr.Code != http.StatusOK ||
		got.ReleaseID != gs.p1.Release.ID || len(got.Units) != 2 || strings.Contains(rr.Body.String(), "cost") {
		t.Fatalf("hardware=%d %s (%v)", rr.Code, rr.Body.String(), err)
	}
	for token, code := range map[string]int{gs.h.tokenSeller: http.StatusForbidden, gs.h.tokenB: http.StatusNotFound, "": http.StatusUnauthorized} {
		if rr := gs.call(http.MethodGet, path, token, "", "", ""); rr.Code != code {
			t.Fatalf("read=%d, want %d: %s", rr.Code, code, rr.Body.String())
		}
	}
}
