package storage

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

func TestRequestTraceIsBoundedAndCountsEveryQuery(t *testing.T) {
	ctx, trace := WithRequestTrace(context.Background())
	for range maxTracedQueries + 5 {
		trace.add("SELECT 1", time.Now(), time.Millisecond, false)
	}
	if n, total := trace.Totals(); n != maxTracedQueries+5 || total != (maxTracedQueries+5)*time.Millisecond || len(trace.Queries()) != maxTracedQueries {
		t.Errorf("%d queries, %s, %d kept", n, total, len(trace.Queries()))
	}

	ctx, trace = WithRequestTrace(ctx)
	batch := &pgx.Batch{}
	batch.Queue("INSERT  INTO a VALUES ($1)", "Ana Secreta")
	batch.Queue("INSERT INTO b VALUES ($1)", "Ana Secreta")
	var tracer pgx.BatchTracer = queryTracer{}
	tracer.TraceBatchEnd(tracer.TraceBatchStart(ctx, nil, pgx.TraceBatchStartData{Batch: batch}), nil,
		pgx.TraceBatchEndData{Err: errors.New("Ana Secreta")})
	got := trace.Queries()
	if len(got) != 1 || got[0].Statement != "INSERT INTO a VALUES ($1)" || !got[0].Failed {
		t.Errorf("batch: %+v", got)
	}
}
