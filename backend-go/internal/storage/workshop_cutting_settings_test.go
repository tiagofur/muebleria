package storage_test

import (
	"context"
	"os"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1818 — the machine's disc and trims persist per factory on real PostgreSQL
// under the runtime role; a client that omits them never resets them.
func TestWorkshopCuttingSettings_PersistAndSurviveOlderClients(t *testing.T) {
	fx := setupQuoteLifecycleFixture(t)

	wantTrim := domain.WorkshopTrimMargins{TopMm: 0, BottomMm: 12, LeftMm: 8, RightMm: 5}
	check := func(label string, ws domain.WorkshopSettings, kerf float64, trim domain.WorkshopTrimMargins) {
		t.Helper()
		if ws.DefaultSawKerfMm == nil || ws.DefaultTrimMargins == nil {
			t.Fatalf("%s: cutting settings missing: %+v", label, ws)
		}
		if *ws.DefaultSawKerfMm != kerf || *ws.DefaultTrimMargins != trim {
			t.Fatalf("%s: got %v %+v, want %v %+v", label, *ws.DefaultSawKerfMm, *ws.DefaultTrimMargins, kerf, trim)
		}
	}

	if err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		ws, err := fx.store.GetWorkshopSettings(ctx)
		if err != nil {
			return err
		}
		check("defaults", ws, 4.4, domain.WorkshopTrimMargins{TopMm: 10, BottomMm: 10, LeftMm: 10, RightMm: 10})

		kerf := 3.2
		ws.DefaultSawKerfMm, ws.DefaultTrimMargins = &kerf, &wantTrim
		saved, err := fx.store.UpsertWorkshopSettings(ctx, ws)
		if err != nil {
			return err
		}
		check("saved", saved, kerf, wantTrim)

		// An older client omits both: the stored values stay.
		older := ws
		older.DefaultSawKerfMm, older.DefaultTrimMargins = nil, nil
		older.DefaultMarginFactor = 1.5
		saved, err = fx.store.UpsertWorkshopSettings(ctx, older)
		if err != nil {
			return err
		}
		check("older client", saved, kerf, wantTrim)

		reread, err := fx.store.GetWorkshopSettings(ctx)
		if err != nil {
			return err
		}
		check("reread", reread, kerf, wantTrim)
		if reread.DefaultMarginFactor != 1.5 {
			t.Fatalf("margin = %v, want 1.5", reread.DefaultMarginFactor)
		}

		impossible := 50.0
		ws.DefaultSawKerfMm = &impossible
		if _, err := fx.store.UpsertWorkshopSettings(ctx, ws); err == nil {
			t.Fatal("a 50 mm disc must be rejected")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	// Another factory keeps its own disc.
	if err := fiTx(t, fx.store, fiActorB(), func(ctx context.Context) error {
		ws, err := fx.store.GetWorkshopSettings(ctx)
		if err != nil {
			return err
		}
		check("org B", ws, 4.4, domain.WorkshopTrimMargins{TopMm: 10, BottomMm: 10, LeftMm: 10, RightMm: 10})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// An upgraded database gives every existing factory the values the screen was
// already showing, enforces the bounds and can be rolled back and replayed.
func TestWorkshopCuttingSettingsMigrationUpgradeAndDown(t *testing.T) {
	ctx := context.Background()
	pool := multiOrgFreshMigrationDB(t)
	identityApplyThrough(t, pool, 207)
	apply := func(direction string) {
		t.Helper()
		sql, err := os.ReadFile("../../db/migration/000208_workshop_cutting_settings." + direction + ".sql")
		if err != nil {
			t.Fatal(err)
		}
		multiOrgExec(t, pool, string(sql))
	}
	apply("up")
	var rows, defaults int
	if err := pool.QueryRow(ctx, `
		SELECT count(*), count(*) FILTER (WHERE default_saw_kerf_mm = 4.4 AND default_trim_top_mm = 10
			AND default_trim_bottom_mm = 10 AND default_trim_left_mm = 10 AND default_trim_right_mm = 10)
		FROM workshop_settings`).Scan(&rows, &defaults); err != nil || rows == 0 || rows != defaults {
		t.Fatalf("existing rows = %d, with defaults = %d: %v", rows, defaults, err)
	}
	for _, bad := range []string{"default_saw_kerf_mm = 21", "default_saw_kerf_mm = -1", "default_trim_right_mm = 101"} {
		if _, err := pool.Exec(ctx, "UPDATE workshop_settings SET "+bad); err == nil {
			t.Errorf("accepted %s", bad)
		}
	}
	apply("down")
	var columns int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM information_schema.columns
		WHERE table_name = 'workshop_settings' AND (column_name = 'default_saw_kerf_mm' OR column_name LIKE 'default_trim_%')`).Scan(&columns); err != nil || columns != 0 {
		t.Fatalf("down left %d columns: %v", columns, err)
	}
	apply("up")
}
