package storage_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #1834 on real PostgreSQL under the runtime role (no BYPASSRLS).

// M6: quantities are summed in NUMERIC, so 0.3 − 0.1 − 0.2 is exactly 0 and
// never "faltan 0.00"; a PO of 0.3 received as 0.1 + 0.2 is fully received.
func TestStockAndReception_DecimalQuantitiesAreExact(t *testing.T) {
	fixture := runtimeIsolationSetup(t)
	store, orgA := fixture.store, fixture.orgA
	const board = "c3000000-0000-0000-0000-000000001834"
	move := func(typ domain.StockMovementType, delta float64) (domain.StockMovement, error) {
		var saved domain.StockMovement
		err := isolationFamilyError(t, fixture, orgA, func(txCtx context.Context) error {
			var err error
			saved, err = store.RecordStockMovement(txCtx, domain.StockMovement{Kind: domain.StockKindTableros, MaterialID: board, Type: typ, Delta: delta})
			return err
		})
		return saved, err
	}
	if _, err := move(domain.StockMovementEntrada, 0.3); err != nil {
		t.Fatalf("entrada 0.3: %v", err)
	}
	if _, err := move(domain.StockMovementSalida, -0.1); err != nil {
		t.Fatalf("salida 0.1: %v", err)
	}
	last, err := move(domain.StockMovementSalida, -0.2)
	if err != nil {
		t.Fatalf("salida 0.2 must leave exactly zero, got %v", err)
	}
	if last.BalanceAfter != 0 {
		t.Fatalf("balance_after = %v, want 0", last.BalanceAfter)
	}
	assertStockQuantity(t, store, fixture.actorA, board, 0)
	if _, err := move(domain.StockMovementSalida, -0.01); !errors.Is(err, domain.ErrStockInsufficient) {
		t.Fatalf("a real shortage is still refused, got %v", err)
	}

	const (
		supplier = "c4100000-0000-0000-0000-000000001834"
		poID     = "c4200000-0000-0000-0000-000000001834"
		poBoard  = "c3000000-0000-0000-0000-000000001835"
	)
	if err := isolationFamilyError(t, fixture, orgA, func(txCtx context.Context) error {
		if err := store.CreateSupplier(txCtx, domain.Supplier{ID: supplier, Name: "Proveedor 1834", Active: true}); err != nil {
			return err
		}
		if err := store.CreatePurchaseOrder(txCtx, domain.PurchaseOrder{ID: poID, SupplierID: supplier, Items: []domain.PurchaseOrderItem{{Kind: domain.StockKindTableros, MaterialID: poBoard, Quantity: 0.3}}}); err != nil {
			return err
		}
		_, err := store.EmitPurchaseOrder(txCtx, poID)
		return err
	}); err != nil {
		t.Fatalf("seed PO: %v", err)
	}
	receive := func(qty float64) (domain.PurchaseOrder, error) {
		var po domain.PurchaseOrder
		err := isolationFamilyError(t, fixture, orgA, func(txCtx context.Context) error {
			var err error
			po, err = store.ReceivePurchaseOrder(txCtx, poID, []domain.PurchaseOrderItem{{Kind: domain.StockKindTableros, MaterialID: poBoard, Quantity: qty}}, fixture.actorA.UserID, "Almacén")
			return err
		})
		return po, err
	}
	if po, err := receive(0.1); err != nil || po.Status != domain.POEmitida {
		t.Fatalf("receive 0.1: status=%s err=%v", po.Status, err)
	}
	po, err := receive(0.2)
	if err != nil {
		t.Fatalf("receive the 0.2 left must not exceed the remaining: %v", err)
	}
	if po.Status != domain.PORecibida || len(po.Items) != 1 || po.Items[0].ReceivedQuantity != 0.3 {
		t.Fatalf("PO must be fully received at exactly 0.3: %+v", po)
	}
	assertStockQuantity(t, store, fixture.actorA, poBoard, 0.3)
}

func paymentErr(t *testing.T, fx *quoteLifecycleFixture, cmd storage.RecordProjectPaymentCommand) error {
	t.Helper()
	return fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		_, err := fx.store.RecordProjectPayment(ctx, cmd)
		return err
	})
}

// M7: money guards run under the project lock.
func TestProjectPayments_RejectOverBalanceClosedProjectAndForeignCurrency(t *testing.T) {
	fx := setupQuoteLifecycleFixture(t)
	ctx := context.Background()

	if err := paymentErr(t, fx, paymentCmd(fx.projectID, domain.ProjectPaymentKindPayment, 10, false)); !errors.Is(err, storage.ErrProjectPaymentNoAcceptedQuote) {
		t.Fatalf("a payment before any accepted quote: %v", err)
	}
	recordPayment(t, fx, paymentCmd(fx.projectID, domain.ProjectPaymentKindDeposit, 1, true))

	q1 := createInitialRevision(t, fx).Revision
	publishRevision(t, fx, q1.ID)
	acceptRevision(t, fx, q1.ID)
	s, err := summaryFor(t, fx, fiActorA(), fx.projectID)
	if err != nil || s.Balance == nil {
		t.Fatalf("summary: %+v %v", s, err)
	}
	balance := *s.Balance

	if err := paymentErr(t, fx, paymentCmd(fx.projectID, domain.ProjectPaymentKindPayment, round2(balance+0.01), false)); !errors.Is(err, storage.ErrProjectPaymentExceedsBalance) {
		t.Fatalf("a payment one cent above the balance: %v", err)
	}
	usd := paymentCmd(fx.projectID, domain.ProjectPaymentKindPayment, 1, false)
	usd.Payment.Currency = "USD"
	if err := paymentErr(t, fx, usd); !errors.Is(err, storage.ErrProjectPaymentCurrency) {
		t.Fatalf("a payment in another currency: %v", err)
	}
	recordPayment(t, fx, paymentCmd(fx.projectID, domain.ProjectPaymentKindPayment, balance, false))
	if err := paymentErr(t, fx, paymentCmd(fx.projectID, domain.ProjectPaymentKindPayment, 0.01, false)); !errors.Is(err, storage.ErrProjectPaymentExceedsBalance) {
		t.Fatalf("a payment on a settled project: %v", err)
	}
	s, _ = summaryFor(t, fx, fiActorA(), fx.projectID)
	if s.Balance == nil || *s.Balance != 0 {
		t.Fatalf("settled balance = %v", derefFloat(s.Balance))
	}

	if _, err := fx.admin.Exec(ctx, `UPDATE projects SET commercial_status = 'cancelled' WHERE id = $1`, fx.projectID); err != nil {
		t.Fatal(err)
	}
	if err := paymentErr(t, fx, paymentCmd(fx.projectID, domain.ProjectPaymentKindDeposit, 1, true)); !errors.Is(err, storage.ErrProjectPaymentProjectClosed) {
		t.Fatalf("a deposit on a cancelled project: %v", err)
	}
	var count int
	if err := fx.admin.QueryRow(ctx, `SELECT count(*) FROM project_payments WHERE project_id = $1`, fx.projectID).Scan(&count); err != nil || count != 2 {
		t.Fatalf("only the deposit and the settling payment exist: %d %v", count, err)
	}
}

func setCommercialStatus(t *testing.T, fx *quoteLifecycleFixture, status domain.CommercialStatus) (*domain.ProjectEvent, error) {
	t.Helper()
	return setCommercialStatusOn(t, fx.store, fx.projectID, status)
}

func setCommercialStatusOn(t *testing.T, store *storage.PostgresStore, projectID string, status domain.CommercialStatus) (*domain.ProjectEvent, error) {
	t.Helper()
	eventType, _ := domain.CommercialStatusEventType(status)
	actor := rlsUserA
	var out *domain.ProjectEvent
	err := fiTx(t, store, fiActorA(), func(ctx context.Context) error {
		var err error
		out, err = store.RecordProjectCommercialEvent(ctx, storage.ProjectCommercialEventCommand{
			Event: domain.ProjectEvent{
				ID: "evt_1834_" + uuid.NewString()[:8], ProjectID: projectID, Type: eventType,
				At: time.Now().UTC(), ByUserID: &actor, Source: domain.ProjectEventSourceWeb,
				Payload: []byte(`{"commercialStatus":"` + string(status) + `"}`),
			},
			CommercialStatus: &status, AuditEventType: "project_commercial_status_changed",
		})
		return err
	})
	return out, err
}

// A12: the commercial graph with its data guards.
func TestCommercialStatus_GraphWithGuards(t *testing.T) {
	fx := setupQuoteLifecycleFixture(t)
	ctx := context.Background()
	if _, err := fx.admin.Exec(ctx, `UPDATE projects SET commercial_status = NULL WHERE id = $1`, fx.projectID); err != nil {
		t.Fatal(err)
	}
	status := func() string {
		t.Helper()
		var s *string
		if err := fx.admin.QueryRow(ctx, `SELECT commercial_status FROM projects WHERE id = $1`, fx.projectID).Scan(&s); err != nil {
			t.Fatal(err)
		}
		if s == nil {
			return ""
		}
		return *s
	}
	events := func(eventType string) int {
		t.Helper()
		var n int
		if err := fx.admin.QueryRow(ctx, `SELECT count(*) FROM project_events WHERE project_id = $1 AND type = $2`, fx.projectID, eventType).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	if _, err := setCommercialStatus(t, fx, domain.CommercialStatusWon); !errors.Is(err, storage.ErrCommercialStatusTransition) {
		t.Fatalf("draft → won skips sent: %v", err)
	}
	sent, err := setCommercialStatus(t, fx, domain.CommercialStatusSent)
	if err != nil || status() != "sent" {
		t.Fatalf("draft → sent: %v (%s)", err, status())
	}
	again, err := setCommercialStatus(t, fx, domain.CommercialStatusSent)
	if err != nil || again == nil || again.ID != sent.ID || events("quote_sent") != 1 {
		t.Fatalf("repeating sent is a no-op returning the recorded event: %+v %v (events=%d)", again, err, events("quote_sent"))
	}
	if _, err := setCommercialStatus(t, fx, domain.CommercialStatusWon); !errors.Is(err, storage.ErrCommercialStatusNeedsAcceptedQuote) {
		t.Fatalf("won without an accepted quote: %v", err)
	}
	if _, err := setCommercialStatus(t, fx, domain.CommercialStatusLost); err != nil {
		t.Fatalf("sent → lost: %v", err)
	}
	if _, err := setCommercialStatus(t, fx, domain.CommercialStatusSent); err != nil || status() != "sent" {
		t.Fatalf("a lost project reopens to sent: %v (%s)", err, status())
	}

	q1 := createInitialRevision(t, fx).Revision
	publishRevision(t, fx, q1.ID)
	acceptRevision(t, fx, q1.ID)
	if status() != "won" {
		// Accepting may or may not move the status; drive it explicitly.
		if _, err := setCommercialStatus(t, fx, domain.CommercialStatusWon); err != nil {
			t.Fatalf("sent → won with an accepted quote: %v", err)
		}
	}
	if status() != "won" {
		t.Fatalf("status = %s, want won", status())
	}
	if _, err := setCommercialStatus(t, fx, domain.CommercialStatusLost); !errors.Is(err, storage.ErrCommercialStatusTransition) {
		t.Fatalf("won → lost is not in the graph: %v", err)
	}

}

// A12: a won project with an active production release cannot leave won.
func TestCommercialStatus_ReleasedProjectStaysWon(t *testing.T) {
	fx := setupRequoteFixture(t)
	ctx := context.Background()
	if _, err := fx.admin.Exec(ctx, `UPDATE projects SET commercial_status = 'won' WHERE id = $1`, fx.projectID); err != nil {
		t.Fatal(err)
	}
	seedDeleteReleaseFamily(t, fx.admin, fx.projectID, fx.quoteRevID, fx.designRevID)
	for _, to := range []domain.CommercialStatus{domain.CommercialStatusCancelled, domain.CommercialStatusSent} {
		if _, err := setCommercialStatusOn(t, fx.store, fx.projectID, to); !errors.Is(err, storage.ErrCommercialStatusReleased) {
			t.Fatalf("won → %s with an active release: %v", to, err)
		}
	}
	var status string
	if err := fx.admin.QueryRow(ctx, `SELECT commercial_status FROM projects WHERE id = $1`, fx.projectID).Scan(&status); err != nil || status != "won" {
		t.Fatalf("a refused change must not move the status: %q %v", status, err)
	}
}

// M8: the stored reconciliation reads the finish per option group from the
// design snapshot; a finish the quote never sold is a pending requote.
func TestReconcileProject_OptionFinishChangeIsPendingRequote(t *testing.T) {
	fx := setupRequoteFixture(t)
	ctx := context.Background()
	for _, stmt := range []string{
		`ALTER TABLE design_revision_items DISABLE TRIGGER protect_design_revision_items_immutable`,
		`UPDATE design_revision_items SET option_finishes = '{"handle":"matte_black"}'::jsonb
		  WHERE design_revision_id = '` + fx.designRevID + `' AND furniture_instance_id = '` + fx.fiSynced + `'`,
		`ALTER TABLE design_revision_items ENABLE TRIGGER protect_design_revision_items_immutable`,
	} {
		if _, err := fx.admin.Exec(ctx, stmt); err != nil {
			t.Fatalf("%s: %v", stmt, err)
		}
	}
	var recon *domain.ReconciliationResult
	if err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		var err error
		recon, err = fx.store.ReconcileProject(ctx, fx.projectID, fx.quoteRevID, fx.designRevID)
		return err
	}); err != nil {
		t.Fatalf("reconcile: %v", err)
	}
	for _, item := range recon.Items {
		if item.FurnitureInstanceID != fx.fiSynced {
			continue
		}
		if item.Status != domain.ReconciliationStatusModified {
			t.Fatalf("a finish change must modify the unit, got %s %+v", item.Status, item.Differences)
		}
		for _, diff := range item.Differences {
			if diff.Path == "optionFinishes.handle" && diff.DesignValue == "matte_black" && diff.QuoteValue == nil {
				classified, err := domain.ClassifyReconciliation(recon)
				if err != nil || !classified.Summary.RequiresRequote {
					t.Fatalf("a finish change requires a requote: %+v %v", classified, err)
				}
				return
			}
		}
		t.Fatalf("missing optionFinishes.handle difference: %+v", item.Differences)
	}
	t.Fatalf("synced unit %s missing from reconciliation", fx.fiSynced)
}
