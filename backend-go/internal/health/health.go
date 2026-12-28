// Package health answers whether this server can do its work (#461). The public
// report carries component names and states only; the cause of a failure goes to
// the log.
package health

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"sync"
	"time"
)

// Status of a component or of the whole server.
type Status string

const (
	StatusOK Status = "ok"
	// StatusDegraded serves requests with a function impaired.
	StatusDegraded Status = "degraded"
	// StatusUnavailable must not receive traffic.
	StatusUnavailable Status = "unavailable"
)

// Check inspects one component. A critical one makes the server unavailable;
// any other degrades it.
type Check struct {
	Name     string
	Critical bool
	Run      func(context.Context) error
}

// Component is the public state of one check.
type Component struct {
	Name   string
	Status Status
}

// Report is the public state of the server.
type Report struct {
	Status     Status
	Components []Component
}

// Checker runs the checks in order. The endpoint is public, so a result is
// reused for TTL and concurrent requests share one run.
type Checker struct {
	Checks  []Check
	TTL     time.Duration // default 5s
	Timeout time.Duration // whole run, default 3s
	Logger  *slog.Logger
	Now     func() time.Time

	mu       sync.Mutex
	last     Report
	lastAt   time.Time
	previous map[string]bool // components that failed in the last run
	running  map[string]chan error
}

// Report returns the current state.
func (c *Checker) Report() Report {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now
	if c.Now != nil {
		now = c.Now
	}
	ttl, timeout := c.TTL, c.Timeout
	if ttl <= 0 {
		ttl = 5 * time.Second
	}
	if timeout <= 0 {
		timeout = 3 * time.Second
	}
	if !c.lastAt.IsZero() && now().Sub(c.lastAt) < ttl {
		return c.last
	}
	// Not the request's context: a client that hangs up must not leave a
	// failure for the next one.
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	report := Report{Status: StatusOK, Components: make([]Component, 0, len(c.Checks))}
	failed := map[string]bool{}
	for _, check := range c.Checks {
		component := Component{Name: check.Name, Status: StatusOK}
		if err := c.run(ctx, check); err != nil {
			failed[check.Name] = true
			component.Status = StatusDegraded
			if check.Critical {
				component.Status = StatusUnavailable
			}
			if report.Status != StatusUnavailable {
				report.Status = component.Status
			}
			c.logChange(check.Name, component.Status, err)
		} else if c.previous[check.Name] {
			c.logger().Info("health component recovered", "component", check.Name)
		}
		report.Components = append(report.Components, component)
	}
	c.previous, c.last, c.lastAt = failed, report, now()
	return report
}

// run stops waiting at the deadline even if the check ignores its context, as
// a write to a stalled disk does. A check still running from an earlier report
// is waited for, never started twice.
func (c *Checker) run(ctx context.Context, check Check) error {
	result, running := c.running[check.Name]
	if running {
		select {
		case <-result: // it finished after its report: too old to count
			running = false
		default:
		}
	}
	if !running {
		result = make(chan error, 1)
		if c.running == nil {
			c.running = map[string]chan error{}
		}
		c.running[check.Name] = result
		go func() {
			defer func() {
				if cause := recover(); cause != nil {
					result <- fmt.Errorf("check panicked: %v", cause)
				}
			}()
			result <- check.Run(ctx)
		}()
	}
	select {
	case err := <-result:
		delete(c.running, check.Name)
		return err
	case <-ctx.Done():
		return ctx.Err()
	}
}

// logChange logs a failure once, when it starts.
func (c *Checker) logChange(name string, status Status, err error) {
	if !c.previous[name] {
		c.logger().Error("health component failed", "component", name, "status", string(status), "error", err)
	}
}

func (c *Checker) logger() *slog.Logger {
	if c.Logger != nil {
		return c.Logger
	}
	return slog.Default()
}

// Store is what the database checks need.
type Store interface {
	Ping(ctx context.Context) error
	VerifySchemaVersion(ctx context.Context) error
	VerifyRLSReadiness(ctx context.Context) error
	VerifyRuntimePrivileges(ctx context.Context) error
	EmailOutboxLag(ctx context.Context) (time.Duration, error)
}

// StoreChecks are the ones without which no request can be served safely.
func StoreChecks(store Store) []Check {
	return []Check{
		{Name: "database", Critical: true, Run: store.Ping},
		{Name: "migrations", Critical: true, Run: store.VerifySchemaVersion},
		// The public name does not say which defence is down.
		{Name: "access", Critical: true, Run: func(ctx context.Context) error {
			if err := store.VerifyRLSReadiness(ctx); err != nil {
				return err
			}
			return store.VerifyRuntimePrivileges(ctx)
		}},
	}
}

// EmailLag fails when due messages wait longer than limit for a worker.
func EmailLag(store Store, limit time.Duration) Check {
	return Check{Name: "email", Run: func(ctx context.Context) error {
		lag, err := store.EmailOutboxLag(ctx)
		if err == nil && lag > limit {
			err = fmt.Errorf("oldest due email has waited %s", lag)
		}
		return err
	}}
}

// WritableDir fails when uploads cannot be stored.
func WritableDir(dir string) Check {
	return Check{Name: "media", Run: func(context.Context) error {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
		file, err := os.CreateTemp(dir, ".health-*")
		if err != nil {
			return err
		}
		_, err = file.WriteString("ok")
		if closeErr := file.Close(); err == nil {
			err = closeErr
		}
		if removeErr := os.Remove(file.Name()); err == nil {
			err = removeErr
		}
		return err
	}}
}
