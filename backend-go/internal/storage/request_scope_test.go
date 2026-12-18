package storage_test

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"github.com/google/uuid"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #1833 A5 — the request savepoint under the runtime role and RLS: a refused
// request leaves no business write, its queued failure evidence survives, and
// a command that owns its own savepoint (idempotency) keeps its writes.

func scopeRowCount(t *testing.T, fx *rlsFixture, sql string, args ...any) int {
	t.Helper()
	var n int
	if err := fx.admin.QueryRow(context.Background(), sql, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func runRequestScope(t *testing.T, fx *rlsFixture, refused, keep bool, customerID, evidenceType string) {
	t.Helper()
	err := fiTx(t, fx.store, fiActorA(), func(txCtx context.Context) error {
		ctx, err := storage.BeginRequestScope(txCtx)
		if err != nil {
			return err
		}
		if err := fx.store.CreateCustomer(ctx, &domain.Customer{ID: customerID, Name: "Cliente " + customerID[:8], Active: true}); err != nil {
			return err
		}
		if evidenceType != "" {
			if err := storage.RecordFailureEvidence(ctx, func(ctx context.Context) error {
				return fx.store.InsertSecurityAuditEvent(ctx, storage.SecurityAuditEvent{
					EventType: evidenceType, ActorUserID: rlsUserA, OrganizationID: rlsOrgA,
				})
			}); err != nil {
				return err
			}
		}
		if keep {
			storage.KeepRequestWrites(ctx)
		}
		return storage.FinishRequestScope(ctx, refused)
	})
	if err != nil {
		t.Fatalf("request scope: %v", err)
	}
}

func TestRequestScope_RefusalRollsBackButKeepsFailureEvidence(t *testing.T) {
	fx := newRLSFixture(t)

	refusedCustomer := uuid.NewString()
	runRequestScope(t, fx, true, false, refusedCustomer, "test_failure_evidence_1833")
	if n := scopeRowCount(t, fx, `SELECT COUNT(*) FROM customers WHERE id = $1`, refusedCustomer); n != 0 {
		t.Fatalf("a refused request left its write behind (%d rows)", n)
	}
	if n := scopeRowCount(t, fx, `SELECT COUNT(*) FROM security_audit_events WHERE event_type = 'test_failure_evidence_1833' AND organization_id = $1`, rlsOrgA); n != 1 {
		t.Fatalf("the failure evidence must survive the refusal, got %d", n)
	}

	acceptedCustomer := uuid.NewString()
	runRequestScope(t, fx, false, false, acceptedCustomer, "")
	if n := scopeRowCount(t, fx, `SELECT COUNT(*) FROM customers WHERE id = $1`, acceptedCustomer); n != 1 {
		t.Fatalf("an accepted request must commit its write, got %d", n)
	}

	keptCustomer := uuid.NewString()
	runRequestScope(t, fx, true, true, keptCustomer, "")
	if n := scopeRowCount(t, fx, `SELECT COUNT(*) FROM customers WHERE id = $1`, keptCustomer); n != 1 {
		t.Fatalf("a command that owns its savepoint keeps its writes on a refusal, got %d", n)
	}
}

// A statement error that aborts the transaction (a duplicate surfaced as a
// 4xx) is recovered by the rollback to the request savepoint: the refusal and
// its evidence still commit instead of failing the whole transaction.
func TestRequestScope_RefusalRecoversAnAbortedTransaction(t *testing.T) {
	fx := newRLSFixture(t)
	customer := uuid.NewString()
	runRequestScope(t, fx, false, false, customer, "")

	err := fiTx(t, fx.store, fiActorA(), func(txCtx context.Context) error {
		ctx, err := storage.BeginRequestScope(txCtx)
		if err != nil {
			return err
		}
		if dupErr := fx.store.CreateCustomer(ctx, &domain.Customer{ID: customer, Name: "Duplicado", Active: true}); dupErr == nil {
			t.Error("expected the duplicate insert to fail")
		}
		if err := storage.RecordFailureEvidence(ctx, func(ctx context.Context) error {
			return fx.store.InsertSecurityAuditEvent(ctx, storage.SecurityAuditEvent{
				EventType: "test_aborted_evidence_1833", ActorUserID: rlsUserA, OrganizationID: rlsOrgA,
			})
		}); err != nil {
			return err
		}
		return storage.FinishRequestScope(ctx, true)
	})
	if err != nil {
		t.Fatalf("the refusal must recover the aborted transaction: %v", err)
	}
	if n := scopeRowCount(t, fx, `SELECT COUNT(*) FROM security_audit_events WHERE event_type = 'test_aborted_evidence_1833'`); n != 1 {
		t.Fatalf("evidence after an aborted statement must commit, got %d", n)
	}
}

// #1833 M4 + A6 on PostgreSQL: rebase writes bump the overlay version, and a
// conflict batch is told apart from an earlier batch of the SAME base pair.
func TestOverlayStore_RebaseWritesBumpVersionAndBatchesStayApart(t *testing.T) {
	fx := newRLSFixture(t)
	ctx := context.Background()
	adminStore := &storage.PostgresStore{Pool: fx.admin}
	orgA := uuid.MustParse(rlsOrgA)
	libID := uuid.MustParse(domain.GraneteStandardLibraryID)
	releaseID := uuid.MustParse(domain.GraneteStandardDraftReleaseID)

	overlay, err := adminStore.CreateOverlay(ctx, &domain.LibraryOverlay{
		OrganizationID: orgA, LibraryID: libID, BaseReleaseID: releaseID, Status: "active",
		Overrides: json.RawMessage(`{"parameters.toeKick": 120}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	preRebase := overlay.Version

	if err := adminStore.UpdateOverlayStatus(ctx, overlay.ID, "rebase_conflict"); err != nil {
		t.Fatal(err)
	}
	if err := adminStore.UpdateOverlayBaseRelease(ctx, overlay.ID, releaseID, json.RawMessage(`{"parameters.toeKick": 130}`), "active"); err != nil {
		t.Fatal(err)
	}
	locked, err := adminStore.LockOverlayForUpdate(ctx, overlay.ID)
	if err != nil {
		t.Fatal(err)
	}
	if locked.Version != preRebase+2 {
		t.Fatalf("status and base-release writes must each bump the version: %d → %d", preRebase, locked.Version)
	}
	if err := adminStore.UpdateOverlayOverrides(ctx, overlay.ID, preRebase, json.RawMessage(`{"parameters.toeKick": 90}`), nil); !errors.Is(err, storage.ErrVersionConflict) {
		t.Fatalf("an overrides write with the pre-rebase version must conflict, got %v", err)
	}

	conflict := func(path string) domain.LibraryOverlayConflict {
		return domain.LibraryOverlayConflict{
			ID: uuid.New(), OverlayID: overlay.ID, OrganizationID: orgA,
			OldBaseReleaseID: releaseID, NewBaseReleaseID: releaseID,
			ConflictType: domain.ConflictSameField, Path: path,
			OldBaseValue: 1, NewBaseValue: 2, CustomValue: 3, Status: "pending",
		}
	}
	resolveAll := func() []domain.LibraryOverlayConflict {
		pending, err := adminStore.ListOverlayConflicts(ctx, overlay.ID, "pending")
		if err != nil {
			t.Fatal(err)
		}
		for _, c := range pending {
			if err := adminStore.ResolveOverlayConflict(ctx, c.ID, domain.ResolutionKeepCustom, 3, nil); err != nil {
				t.Fatal(err)
			}
		}
		return pending
	}

	if err := adminStore.ReplaceOverlayPendingConflicts(ctx, overlay.ID, []domain.LibraryOverlayConflict{conflict("parameters.a"), conflict("parameters.b")}); err != nil {
		t.Fatal(err)
	}
	resolveAll()
	if err := adminStore.ReplaceOverlayPendingConflicts(ctx, overlay.ID, []domain.LibraryOverlayConflict{conflict("parameters.c")}); err != nil {
		t.Fatal(err)
	}
	second := resolveAll()

	batch, err := adminStore.ListResolvedConflictBatch(ctx, second[0])
	if err != nil {
		t.Fatal(err)
	}
	if len(batch) != 1 || batch[0].Path != "parameters.c" {
		t.Fatalf("the second batch must hold only its own resolution, got %+v", batch)
	}
	firstPending, err := adminStore.ListOverlayConflicts(ctx, overlay.ID, "resolved")
	if err != nil {
		t.Fatal(err)
	}
	var first domain.LibraryOverlayConflict
	for _, c := range firstPending {
		if c.Path == "parameters.a" {
			first = c
		}
	}
	batch, err = adminStore.ListResolvedConflictBatch(ctx, first)
	if err != nil {
		t.Fatal(err)
	}
	if len(batch) != 2 {
		t.Fatalf("the first batch must hold both of its resolutions, got %d", len(batch))
	}
}
