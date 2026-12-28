package health

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type fakeStore struct {
	ping, schema, rls, privileges error
	lag                           time.Duration
}

func (f *fakeStore) Ping(context.Context) error                    { return f.ping }
func (f *fakeStore) VerifySchemaVersion(context.Context) error     { return f.schema }
func (f *fakeStore) VerifyRLSReadiness(context.Context) error      { return f.rls }
func (f *fakeStore) VerifyRuntimePrivileges(context.Context) error { return f.privileges }
func (f *fakeStore) EmailOutboxLag(context.Context) (time.Duration, error) {
	return f.lag, f.ping
}

func states(report Report) string {
	parts := []string{string(report.Status) + ":"}
	for _, c := range report.Components {
		parts = append(parts, c.Name+"="+string(c.Status))
	}
	return strings.Join(parts, " ")
}

func TestReport(t *testing.T) {
	down := errors.New("down")
	for name, tc := range map[string]struct {
		store fakeStore
		want  string
	}{
		"healthy":    {fakeStore{}, "ok: database=ok migrations=ok access=ok email=ok"},
		"database":   {fakeStore{ping: down}, "unavailable: database=unavailable migrations=ok access=ok email=degraded"},
		"migrations": {fakeStore{schema: down}, "unavailable: database=ok migrations=unavailable access=ok email=ok"},
		"rls":        {fakeStore{rls: down}, "unavailable: database=ok migrations=ok access=unavailable email=ok"},
		"privileges": {fakeStore{privileges: down}, "unavailable: database=ok migrations=ok access=unavailable email=ok"},
		"email lag":  {fakeStore{lag: 6 * time.Minute}, "degraded: database=ok migrations=ok access=ok email=degraded"},
		"email wait": {fakeStore{lag: 4 * time.Minute}, "ok: database=ok migrations=ok access=ok email=ok"},
	} {
		checker := &Checker{Checks: append(StoreChecks(&tc.store), EmailLag(&tc.store, 5*time.Minute)), Logger: slog.New(slog.DiscardHandler)}
		if got := states(checker.Report()); got != tc.want {
			t.Errorf("%s: %s, want %s", name, got, tc.want)
		}
	}
}

func TestReportIsReusedAndLogsOnlyChanges(t *testing.T) {
	var logs bytes.Buffer
	now := time.Unix(0, 0)
	runs := 0
	var failure error = errors.New("password authentication failed")
	checker := &Checker{
		Checks: []Check{{Name: "database", Critical: true, Run: func(context.Context) error { runs++; return failure }}},
		Logger: slog.New(slog.NewTextHandler(&logs, nil)), Now: func() time.Time { return now },
	}
	checker.Report()
	checker.Report()
	if runs != 1 {
		t.Fatalf("ran %d times inside the TTL", runs)
	}
	now = now.Add(6 * time.Second)
	checker.Report()
	if failures := strings.Count(logs.String(), "health component failed"); runs != 2 || failures != 1 {
		t.Fatalf("%d runs, %d failure lines; want 2 and 1", runs, failures)
	}
	now, failure = now.Add(6*time.Second), nil
	if report := checker.Report(); report.Status != StatusOK || !strings.Contains(logs.String(), "health component recovered") {
		t.Fatalf("no recovery: %+v\n%s", report, logs.String())
	}
}

func TestReportDoesNotWaitForAStuckComponent(t *testing.T) {
	release := make(chan struct{})
	started := make(chan struct{}, 10)
	now := time.Unix(0, 0)
	checker := &Checker{
		// It ignores its context, like a write to a stalled disk.
		Checks:  []Check{{Name: "media", Run: func(context.Context) error { started <- struct{}{}; <-release; return nil }}},
		Timeout: 20 * time.Millisecond, Logger: slog.New(slog.DiscardHandler), Now: func() time.Time { return now },
	}
	for range 3 {
		if report := checker.Report(); report.Status != StatusDegraded {
			t.Fatalf("report = %+v", report)
		}
		now = now.Add(6 * time.Second)
	}
	if len(started) != 1 {
		t.Fatalf("started %d probes while one was stuck", len(started))
	}
	close(release)
	checker.Timeout = time.Second
	if report := checker.Report(); report.Status != StatusOK {
		t.Fatalf("no recovery: %+v", report)
	}
}

func TestReportSurvivesAPanic(t *testing.T) {
	checker := &Checker{
		Checks: []Check{{Name: "database", Critical: true, Run: func(context.Context) error { panic("boom") }}},
		Logger: slog.New(slog.DiscardHandler),
	}
	if report := checker.Report(); report.Status != StatusUnavailable {
		t.Fatalf("report = %+v", report)
	}
}

func TestWritableDir(t *testing.T) {
	dir := t.TempDir()
	if err := WritableDir(filepath.Join(dir, "new")).Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	if left, _ := filepath.Glob(filepath.Join(dir, "new", ".health-*")); len(left) != 0 {
		t.Fatalf("probe files left behind: %v", left)
	}
	if err := WritableDir("/dev/null/media").Run(context.Background()); err == nil {
		t.Fatal("an impossible directory is writable")
	}
}
