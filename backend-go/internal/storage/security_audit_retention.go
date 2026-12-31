package storage

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	"github.com/tiagofur/muebles-backend/internal/metrics"
)

// PurgeExpiredAudit deletes the security events past the two years they are
// kept (#1919) and leaves a note of it in each trail. The database decides
// which ones are: nothing can be asked of it but that.
func (s *PostgresStore) PurgeExpiredAudit(ctx context.Context) (int64, error) {
	var deleted int64
	if err := s.db(ctx).QueryRow(ctx, `SELECT purge_expired_security_audit_events()`).Scan(&deleted); err != nil {
		return 0, fmt.Errorf("purge expired security audit events: %w", err)
	}
	return deleted, nil
}

// RunAuditRetention purges at once and then every day, until ctx ends.
func RunAuditRetention(ctx context.Context, purge func(context.Context) (int64, error)) {
	ticker := time.NewTicker(24 * time.Hour)
	defer ticker.Stop()
	for {
		purgeAudit(ctx, purge)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func purgeAudit(ctx context.Context, purge func(context.Context) (int64, error)) {
	attempt, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	deleted, err := purge(attempt)
	switch {
	case err != nil && ctx.Err() == nil:
		metrics.AuditPurgeFailures.Inc()
		slog.Error("security audit retention failed", "error", err)
	case deleted > 0:
		slog.Info("expired security audit events deleted", "count", deleted)
	}
}
