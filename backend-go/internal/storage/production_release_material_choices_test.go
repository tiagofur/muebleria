package storage_test

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

const releaseDrawer = "70000000-0000-0000-0000-000000000004"

// seedReleaseDrawer adds an agregado and makes the fixture furniture mount the
// one its DRAWER option chooses, with another one by default, as the real drawer
// cabinets do (#1962).
func seedReleaseDrawer(t *testing.T, admin *pgxpool.Pool) {
	t.Helper()
	multiOrgExec(t, admin, `INSERT INTO agregados (id, code, name, organization_id)
		VALUES ('`+releaseDrawer+`', 'RELEASE-DRAWER', 'Cajón de prueba', '`+rlsOrgA+`'),
		       ('70000000-0000-0000-0000-000000000005', 'RELEASE-DRAWER-STD', 'Cajón base', '`+rlsOrgA+`');
		UPDATE modules SET agregados = '[{"id":"drawer","agregado_id":"70000000-0000-0000-0000-000000000005","option_role":"DRAWER","quantity":1}]'
		WHERE id = '`+fiModuleA+`';`)
}

func TestProductionRelease_SelectedMaterialAuthority(t *testing.T) {
	for _, catalog := range []struct{ table, id string }{
		{"material_boards", releaseMaterial},
		{"hardwares", "70000000-0000-0000-0000-000000000002"},
		{"edge_bands", "70000000-0000-0000-0000-000000000003"},
		{"agregados", releaseDrawer},
	} {
		for _, scenario := range []string{"valid", "empty", "missing", "foreign", "unavailable"} {
			t.Run(catalog.table+"/"+scenario, func(t *testing.T) {
				choices := map[string]string{
					"legacy-body":  releaseMaterial,
					"custom-hinge": "70000000-0000-0000-0000-000000000002",
					"EDGE":         "70000000-0000-0000-0000-000000000003",
					"DRAWER":       releaseDrawer,
				}
				if scenario == "empty" {
					choices = nil
				}
				fx := setupReleaseFixtureWithOptions(t, releaseFixtureOptions{choices: choices, seedCatalog: seedReleaseDrawer})
				switch scenario {
				case "missing":
					multiOrgExec(t, fx.admin, fmt.Sprintf("DELETE FROM %s WHERE id = '%s'", catalog.table, catalog.id))
				case "foreign":
					multiOrgExec(t, fx.admin, fmt.Sprintf("UPDATE %s SET organization_id = '%s' WHERE id = '%s'", catalog.table, rlsOrgB, catalog.id))
				case "unavailable":
					multiOrgExec(t, fx.admin, fmt.Sprintf("REVOKE SELECT ON %s FROM granete_app", catalog.table))
				}
				var preflight *domain.ManufacturingPreflightResult
				err := releaseTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
					var err error
					preflight, err = fx.store.EvaluateDesignRevisionPreflight(ctx, fx.designID, fx.revR3, "")
					return err
				})
				valid := scenario == "valid"
				if scenario == "unavailable" {
					if err == nil || preflight != nil {
						t.Fatalf("unavailable authority must fail: result=%+v err=%v", preflight, err)
					}
				} else {
					if err != nil {
						t.Fatal(err)
					}
					if valid && preflight.Status != domain.ManufacturingPreflightReady {
						t.Fatalf("valid choices blocked: %+v", preflight)
					}
					if !valid && (preflight.Status != domain.ManufacturingPreflightBlocked || len(preflight.Issues) == 0) {
						t.Fatalf("invalid choices must block: %+v", preflight)
					}
					if scenario == "missing" || scenario == "foreign" {
						if preflight.Issues[0].Code != domain.PreflightIssueInvalidMaterialUse {
							t.Fatalf("missing/foreign choice must block on material use: %+v", preflight)
						}
					}
					if scenario == "empty" {
						// #727 parity: no material choices means the release
						// snapshot cannot resolve (a BODY part has no material),
						// and the preflight verdict must say so — READY was the
						// old gap the release command discovered too late.
						if preflight.Issues[0].Code != domain.PreflightIssueSnapshotResolution {
							t.Fatalf("empty choices must block on snapshot resolution: %+v", preflight)
						}
					}
				}
				err = releaseTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
					_, err := fx.store.CreateProductionRelease(ctx, storage.CreateProductionReleaseCommand{
						ProjectID: fx.projectID, DesignRevisionID: fx.revR3, QuoteRevisionID: fx.quoteQ3, ActorUserID: rlsUserA,
					})
					return err
				})
				if scenario == "empty" {
					if !errors.Is(err, storage.ErrReleaseSnapshotResolution) {
						t.Fatalf("missing consumed material must reject capture: %v", err)
					}
				} else if valid && err != nil {
					t.Fatalf("valid release rejected: %v", err)
				}
				if !valid {
					if err == nil {
						t.Fatal("invalid release accepted")
					}
					var blocked *domain.ReleasePreflightBlockedError
					// "empty" rejects through the release snapshot resolution
					// (#727: no consumed material means no resolvable part);
					// missing/foreign reject through the material-use blocker.
					if (scenario == "missing" || scenario == "foreign") &&
						(!errors.As(err, &blocked) || blocked.Result.Issues[0].Code != domain.PreflightIssueInvalidMaterialUse) {
						t.Fatalf("expected material blocker, got %v", err)
					}
					var count int
					if err := fx.admin.QueryRow(context.Background(), `SELECT count(*) FROM production_releases`).Scan(&count); err != nil || count != 0 {
						t.Fatalf("rejected release persisted rows=%d err=%v", count, err)
					}
					if events := releaseAuditEvents(t, fx.admin, "production_release_created"); len(events) != 0 {
						t.Fatalf("rejected release persisted audit: %+v", events)
					}
				}
			})
		}
	}
}
