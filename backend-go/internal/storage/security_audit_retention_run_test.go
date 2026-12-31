package storage

import (
	"context"
	"errors"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/metrics"
)

// A failed deletion is told (#1919); a server that is stopping is not a failure.
func TestAuditRetentionRunsAtOnceAndCountsFailures(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	failures, calls := metrics.AuditPurgeFailures.Sum(nil), 0
	RunAuditRetention(ctx, func(context.Context) (int64, error) {
		calls++
		cancel()
		return 0, context.Canceled
	})
	if calls != 1 || metrics.AuditPurgeFailures.Sum(nil) != failures {
		t.Fatalf("calls %d, failures +%d", calls, metrics.AuditPurgeFailures.Sum(nil)-failures)
	}
	purgeAudit(context.Background(), func(context.Context) (int64, error) { return 0, errors.New("no database") })
	if got := metrics.AuditPurgeFailures.Sum(nil) - failures; got != 1 {
		t.Fatalf("failures +%d, want 1", got)
	}
}
