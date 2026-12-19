package storage_test

import (
	"context"
	"strings"
	"sync"
	"testing"
	"time"
)

const migrationLockKey int64 = 0x6772616e657465

// #1835 M17: concurrent startups serialize on the advisory lock; both finish
// and neither fails on a version the other just applied.
func TestRunMigrations_ConcurrentRunsSerialize(t *testing.T) {
	first, _ := migrationConnectStore(t)
	second, _ := migrationConnectStore(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	var wg sync.WaitGroup
	errs := make([]error, 2)
	for i, store := range []interface {
		RunMigrations(context.Context) error
	}{first, second} {
		wg.Add(1)
		go func(i int, run func(context.Context) error) {
			defer wg.Done()
			errs[i] = run(ctx)
		}(i, store.RunMigrations)
	}
	wg.Wait()
	for i, err := range errs {
		if err != nil {
			t.Fatalf("run %d: %v", i, err)
		}
	}
}

// While another session holds the lock, a run waits and gives up at its
// deadline instead of applying anything in parallel.
func TestRunMigrations_WaitsForTheLockHolder(t *testing.T) {
	holder, holderPool := migrationConnectStore(t)
	if err := holder.RunMigrations(context.Background()); err != nil {
		t.Fatalf("prepare: %v", err)
	}
	conn, err := holderPool.Acquire(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Release()
	if _, err := conn.Exec(context.Background(), `SELECT pg_advisory_lock($1)`, migrationLockKey); err != nil {
		t.Fatal(err)
	}
	defer conn.Exec(context.Background(), `SELECT pg_advisory_unlock($1)`, migrationLockKey)

	waiter, _ := migrationConnectStore(t)
	ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
	defer cancel()
	err = waiter.RunMigrations(ctx)
	if err == nil || !strings.Contains(err.Error(), "waiting for the migration lock") {
		t.Fatalf("err = %v, want a lock wait timeout", err)
	}
}
