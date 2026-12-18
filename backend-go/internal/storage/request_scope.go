package storage

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"
)

// Request scope (#1833 A5). An authenticated request runs inside ONE tenant
// transaction (AuthMiddleware → WithinTenantTx). Before #1833 that transaction
// rolled back only on a 5xx: a handler that wrote and then answered 409, 412,
// 400 or 404 committed the half-done write (a structure revision snapshot
// with a 412, the lines inserted before an invalid one, a half seed with a
// 409). The scope puts a savepoint between the middleware's tenant set-up and
// the handler. A refusal (4xx) rolls back to it, so a refused request leaves
// nothing behind; a success releases it.
//
// Two kinds of writes must survive a refusal on purpose:
//
//   - failure evidence: a failed MFA verification or step-up is audited so
//     guessing stays visible. RecordFailureEvidence queues that write; it runs
//     after the rollback, under the tenant actor it was queued with.
//   - idempotent commands: RequireIdempotency already wraps the command in
//     its own savepoint and stores a replayable receipt for its 4xx. That
//     receipt must commit, so the command marks the scope with
//     KeepRequestWrites.

type requestScopeKey struct{}

type requestScope struct {
	tx       pgx.Tx
	keep     bool
	evidence []failureEvidence
}

type failureEvidence struct {
	ctx   context.Context
	write func(context.Context) error
}

const requestSavepoint = "granete_request"

// BeginRequestScope opens the request savepoint in the transaction carried by
// ctx. Without a transaction (stores that do not run one, unit-test stubs)
// it is a no-op: there is nothing to roll back to.
func BeginRequestScope(ctx context.Context) (context.Context, error) {
	tx := transactionFromContext(ctx)
	if tx == nil {
		return ctx, nil
	}
	if _, err := tx.Exec(ctx, `SAVEPOINT `+requestSavepoint); err != nil {
		return ctx, fmt.Errorf("open request savepoint: %w", err)
	}
	return context.WithValue(ctx, requestScopeKey{}, &requestScope{tx: tx}), nil
}

func requestScopeFrom(ctx context.Context) *requestScope {
	if ctx == nil {
		return nil
	}
	scope, _ := ctx.Value(requestScopeKey{}).(*requestScope)
	return scope
}

// KeepRequestWrites marks the request's writes as owned by a command that
// already decided what survives (the idempotency receipt and its own
// savepoint). A refusal then no longer rolls the request scope back.
func KeepRequestWrites(ctx context.Context) {
	if scope := requestScopeFrom(ctx); scope != nil {
		scope.keep = true
	}
}

// RecordFailureEvidence writes evidence that must outlive the refusal it
// documents. Inside a request scope the write is queued and runs when the
// scope finishes, after any rollback; outside one it runs at once (its own
// transaction, or the caller's).
func RecordFailureEvidence(ctx context.Context, write func(context.Context) error) error {
	if scope := requestScopeFrom(ctx); scope != nil {
		scope.evidence = append(scope.evidence, failureEvidence{ctx: ctx, write: write})
		return nil
	}
	return write(ctx)
}

// FinishRequestScope closes the request savepoint. refused=true rolls the
// handler's writes back (unless KeepRequestWrites was called); the queued
// failure evidence is then written under the actor it was queued with,
// because the rollback also reverts tenant settings applied after the
// savepoint.
func FinishRequestScope(ctx context.Context, refused bool) error {
	scope := requestScopeFrom(ctx)
	if scope == nil {
		return nil
	}
	if refused && !scope.keep {
		if _, err := scope.tx.Exec(ctx, `ROLLBACK TO SAVEPOINT `+requestSavepoint); err != nil {
			return fmt.Errorf("roll back refused request: %w", err)
		}
	}
	for _, item := range scope.evidence {
		if actor, ok := TenantActorFromCtx(item.ctx); ok {
			if err := setTenantContext(item.ctx, scope.tx, actor); err != nil {
				return err
			}
		}
		if err := item.write(item.ctx); err != nil {
			return fmt.Errorf("write failure evidence: %w", err)
		}
	}
	scope.evidence = nil
	if _, err := scope.tx.Exec(ctx, `RELEASE SAVEPOINT `+requestSavepoint); err != nil {
		return fmt.Errorf("release request savepoint: %w", err)
	}
	return nil
}
