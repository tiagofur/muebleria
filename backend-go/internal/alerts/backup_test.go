package alerts

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/tiagofur/muebles-backend/internal/health"
)

func TestBackupIsLateOnlyAfterItsTime(t *testing.T) {
	dir, started := t.TempDir(), time.Date(2026, 12, 28, 3, 0, 0, 0, time.UTC)
	now := started
	shared := make([]health.Component, 1, 4)
	shared[0] = health.Component{Name: "database", Status: health.StatusOK}
	report := WithBackup(func() health.Report { return health.Report{Status: health.StatusOK, Components: shared} },
		dir, 36*time.Hour, started, func() time.Time { return now })
	expectStatus := func(when string, want health.Status) {
		t.Helper()
		got := report()
		if len(got.Components) != 2 || got.Components[1] != (health.Component{Name: "backup", Status: want}) || got.Status != health.StatusOK {
			t.Errorf("%s: %+v, want backup %s", when, got, want)
		}
	}
	expectStatus("just started, no backup yet", health.StatusOK)
	now = started.Add(37 * time.Hour)
	expectStatus("never made", health.StatusDegraded)

	marker := filepath.Join(dir, backupMarker)
	if err := os.WriteFile(marker, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(marker, now, now); err != nil {
		t.Fatal(err)
	}
	expectStatus("made", health.StatusOK)
	now = now.Add(35 * time.Hour)
	expectStatus("yesterday's", health.StatusOK)
	now = now.Add(2 * time.Hour)
	expectStatus("stopped", health.StatusDegraded)
	shared[0] = health.Component{Name: "media", Status: health.StatusDegraded}
	if got := report(); len(got.Components) != 1 {
		t.Errorf("a disk that does not answer was read: %+v", got)
	}
	if shared[:2][1].Name != "" {
		t.Error("the health report was modified")
	}
}
