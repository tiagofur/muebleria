package alerts

import (
	"os"
	"path/filepath"
	"time"

	"github.com/tiagofur/muebles-backend/internal/health"
)

// backupMarker is touched by scripts/backup.sh after every database backup. It
// lives with the uploads because that volume is the only place both can reach.
const backupMarker = ".last-backup"

// WithBackup adds to report whether the last backup is recent. The backup runs
// outside the server, so what can be noticed is that it stopped coming. A
// server without any gets maxAge since it started to make the first one.
//
// It is only for the alerts: /api/health/ready is public.
func WithBackup(report func() health.Report, mediaDir string, maxAge time.Duration, startedAt time.Time, now func() time.Time) func() health.Report {
	return func() health.Report {
		current := report()
		for _, component := range current.Components {
			// The marker is on the same disk. One that does not answer has
			// its own alert, and waiting for it would stop the others.
			if component.Name == "media" && component.Status != health.StatusOK {
				return current
			}
		}
		last := startedAt
		if info, err := os.Stat(filepath.Join(mediaDir, backupMarker)); err == nil {
			last = info.ModTime()
		}
		component := health.Component{Name: "backup", Status: health.StatusOK}
		if now().Sub(last) > maxAge {
			component.Status = health.StatusDegraded
		}
		// A copy: the checker keeps its slice.
		current.Components = append(append([]health.Component{}, current.Components...), component)
		return current
	}
}
