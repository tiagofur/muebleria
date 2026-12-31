package storage

import (
	"context"
	"sync"
	"time"
)

// maxTracedQueries bounds what one request may write to the log. The totals
// count every query, also the ones that did not fit.
const maxTracedQueries = 60

// RequestTrace is what one request asked PostgreSQL (#1918). Its request id is
// the trace id: the browser sends it and the outbox keeps it.
type RequestTrace struct {
	mu      sync.Mutex
	began   time.Time
	count   int
	total   time.Duration
	queries []TracedQuery
}

// TracedQuery has the text of the statement, which has placeholders, and never
// its arguments, rows or error.
type TracedQuery struct {
	StartMS    int64  `json:"start_ms"`
	DurationMS int64  `json:"duration_ms"`
	Statement  string `json:"statement"`
	Failed     bool   `json:"failed,omitempty"`
}

type requestTraceKey struct{}

// WithRequestTrace makes every query of the context leave its time in the
// returned trace.
func WithRequestTrace(ctx context.Context) (context.Context, *RequestTrace) {
	trace := &RequestTrace{began: time.Now()}
	return context.WithValue(ctx, requestTraceKey{}, trace), trace
}

func (t *RequestTrace) add(sql string, start time.Time, elapsed time.Duration, failed bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.count++
	t.total += elapsed
	if len(t.queries) < maxTracedQueries {
		t.queries = append(t.queries, TracedQuery{StartMS: start.Sub(t.began).Milliseconds(), DurationMS: elapsed.Milliseconds(),
			Statement: sql, Failed: failed})
	}
}

// Totals is how many queries ran and how long they took together.
func (t *RequestTrace) Totals() (int, time.Duration) {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.count, t.total
}

// Queries is the queries in the order they ended, ready to be logged.
func (t *RequestTrace) Queries() []TracedQuery {
	t.mu.Lock()
	defer t.mu.Unlock()
	out := make([]TracedQuery, len(t.queries))
	for i, q := range t.queries {
		q.Statement = statementForLog(q.Statement)
		out[i] = q
	}
	return out
}
