package storage_test

import (
	"context"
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
}
