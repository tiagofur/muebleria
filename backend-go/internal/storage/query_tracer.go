package storage

import (
	"context"
	"errors"
	"log/slog"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/tiagofur/muebles-backend/internal/metrics"
)

const slowQuery = time.Second

type requestIDKey struct{}

// WithRequestID lets the statements of a request be found by its id.
func WithRequestID(ctx context.Context, id string) context.Context {
	return context.WithValue(ctx, requestIDKey{}, id)
}

// RequestIDFromContext returns the id set by WithRequestID, or "".
func RequestIDFromContext(ctx context.Context) string {
	id, _ := ctx.Value(requestIDKey{}).(string)
	return id
}

// IsAuthorizationDenied reports whether PostgreSQL refused a statement for
// lack of permission or by row security.
func IsAuthorizationDenied(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "42501"
}

// queryTracer sees every statement of the pool, so a denial counts even if
// the caller hides it behind a 404 (#461). It logs the statement's text, which
// has placeholders, and never its arguments, rows or the error detail.
type queryTracer struct{}

type tracedQuery struct {
	sql   string
	start time.Time
}

type tracedQueryKey struct{}

func (queryTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	return context.WithValue(ctx, tracedQueryKey{}, tracedQuery{sql: data.SQL, start: time.Now()})
}

func (queryTracer) TraceQueryEnd(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryEndData) {
	query, _ := ctx.Value(tracedQueryKey{}).(tracedQuery)
	if IsAuthorizationDenied(data.Err) {
		metrics.DBDenials.Inc()
		slog.Warn("postgres authorization denied", "sqlstate", "42501",
			"statement", statementForLog(query.sql), "request_id", RequestIDFromContext(ctx))
	}
	if query.start.IsZero() {
		return
	}
	elapsed := time.Since(query.start)
	if trace, ok := ctx.Value(requestTraceKey{}).(*RequestTrace); ok {
		trace.add(query.sql, query.start, elapsed, data.Err != nil)
	}
	if elapsed >= slowQuery {
		metrics.DBSlow.Inc()
		slog.Warn("slow query", "duration_ms", elapsed.Milliseconds(),
			"statement", statementForLog(query.sql), "request_id", RequestIDFromContext(ctx))
	}
}

// A batch counts as one query, with the text of its first statement.
func (t queryTracer) TraceBatchStart(ctx context.Context, conn *pgx.Conn, data pgx.TraceBatchStartData) context.Context {
	var sql string
	if data.Batch != nil && len(data.Batch.QueuedQueries) > 0 {
		sql = data.Batch.QueuedQueries[0].SQL
	}
	return t.TraceQueryStart(ctx, conn, pgx.TraceQueryStartData{SQL: sql})
}

func (queryTracer) TraceBatchQuery(context.Context, *pgx.Conn, pgx.TraceBatchQueryData) {}

func (t queryTracer) TraceBatchEnd(ctx context.Context, conn *pgx.Conn, data pgx.TraceBatchEndData) {
	t.TraceQueryEnd(ctx, conn, pgx.TraceQueryEndData{Err: data.Err})
}

func statementForLog(sql string) string {
	sql = strings.Join(strings.Fields(sql), " ")
	if runes := []rune(sql); len(runes) > 200 {
		return string(runes[:200]) + "…"
	}
	return sql
}
