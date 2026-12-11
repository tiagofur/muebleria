package storage_test

// #1691 fase 2: WhatsApp prellenado con confirmación, on real PostgreSQL under
// the runtime role. Preparing seals the message for the stored phone and only
// the seller's confirmation makes the notice sent; a prepared notice is still
// open (email instead, dismiss, reschedule, opt-out); the down migration
// refuses to drop WhatsApp history.

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/storage"
)

func prepareNoticeWhatsApp(t *testing.T, fx *rlsFixture, projectID, noticeID, message string) (*storage.CustomerNotice, error) {
	t.Helper()
	var out *storage.CustomerNotice
	err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		var err error
		out, err = fx.store.PrepareCustomerNoticeWhatsApp(ctx, storage.PrepareCustomerNoticeWhatsAppCommand{
			ProjectID: projectID, NoticeID: noticeID, Recipient: "+525512345678", Message: message,
		})
		return err
	})
	return out, err
}

func confirmNoticeWhatsApp(t *testing.T, fx *rlsFixture, projectID, noticeID string) (*storage.CustomerNotice, error) {
	t.Helper()
	var out *storage.CustomerNotice
	err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		var err error
		out, err = fx.store.ConfirmCustomerNoticeWhatsApp(ctx, projectID, noticeID)
		return err
	})
	return out, err
}

func scheduledNotice(t *testing.T, fx *rlsFixture, date string) *storage.CustomerNotice {
	t.Helper()
	adminExec(t, fx, `UPDATE projects SET installation_scheduled_date = $2::date WHERE id = $1`, cnProjectA, date)
	n := noticeByKey(listNotices(t, fx, fiActorA(), cnProjectA), "installation_scheduled", date)
	if n == nil {
		t.Fatalf("no notice for %s", date)
	}
	return n
}

func TestCustomerNoticeWhatsAppIsSentOnlyWhenTheSellerConfirms(t *testing.T) {
	fx := customerNoticeFixture(t)
	enableCustomerNotices(t, fx, true)
	n := scheduledNotice(t, fx, "2026-12-18")

	// Confirming before preparing: nothing was sent.
	if _, err := confirmNoticeWhatsApp(t, fx, cnProjectA, n.ID); !errors.Is(err, storage.ErrCustomerNoticeNotConfirmable) {
		t.Fatalf("confirm before prepare: %v", err)
	}

	prepared, err := prepareNoticeWhatsApp(t, fx, cnProjectA, n.ID, "Hola Ana: instalamos el 18 de diciembre.")
	if err != nil {
		t.Fatalf("prepare: %v", err)
	}
	if prepared.Status != "prepared" || prepared.Channel != "whatsapp" || prepared.Recipient != "+525512345678" ||
		prepared.Body != "Hola Ana: instalamos el 18 de diciembre." || prepared.Subject != "" || prepared.SentAt != nil ||
		prepared.RequestedBy != rlsUserA || prepared.RequestedAt == nil {
		t.Fatalf("prepared: %+v", prepared)
	}
	// Re-preparing re-seals the message (template or phone changed).
	again, err := prepareNoticeWhatsApp(t, fx, cnProjectA, n.ID, "Hola Ana: nuevo texto.")
	if err != nil || again.Body != "Hola Ana: nuevo texto." || again.Status != "prepared" {
		t.Fatalf("re-prepare: %+v err=%v", again, err)
	}

	sent, err := confirmNoticeWhatsApp(t, fx, cnProjectA, n.ID)
	if err != nil {
		t.Fatalf("confirm: %v", err)
	}
	if sent.Status != "sent" || sent.SentAt == nil || sent.ConfirmedBy != rlsUserA || sent.Attempts != 1 || sent.Body != "Hola Ana: nuevo texto." {
		t.Fatalf("sent: %+v", sent)
	}
	// Once sent it is closed for every action.
	if _, err := confirmNoticeWhatsApp(t, fx, cnProjectA, n.ID); !errors.Is(err, storage.ErrCustomerNoticeNotConfirmable) {
		t.Fatalf("second confirm: %v", err)
	}
	if _, err := prepareNoticeWhatsApp(t, fx, cnProjectA, n.ID, "x"); !errors.Is(err, storage.ErrCustomerNoticeNotSendable) {
		t.Fatalf("prepare after sent: %v", err)
	}
	if _, err := sendNotice(t, fx, cnProjectA, n.ID); !errors.Is(err, storage.ErrCustomerNoticeNotSendable) {
		t.Fatalf("email after sent: %v", err)
	}

	// The audit trail names the channel and the confirmation; no email left.
	var audits, outbox int
	ctx := context.Background()
	if err := fx.admin.QueryRow(ctx, `SELECT count(*) FROM security_audit_events
		WHERE event_type = 'customer_notice_sent' AND details->>'notice_id' = $1
		  AND details->>'channel' = 'whatsapp' AND (details->>'confirmed')::boolean`, n.ID).Scan(&audits); err != nil {
		t.Fatal(err)
	}
	if err := fx.admin.QueryRow(ctx, `SELECT count(*) FROM email_outbox WHERE ref = $1`, n.ID).Scan(&outbox); err != nil {
		t.Fatal(err)
	}
	if audits != 1 || outbox != 0 {
		t.Fatalf("audits=%d outbox=%d", audits, outbox)
	}
}

func TestCustomerNoticePreparedWhatsAppStaysOpen(t *testing.T) {
	fx := customerNoticeFixture(t)
	enableCustomerNotices(t, fx, true)

	// Email instead of the prepared WhatsApp.
	first := scheduledNotice(t, fx, "2026-12-18")
	if _, err := prepareNoticeWhatsApp(t, fx, cnProjectA, first.ID, "Hola"); err != nil {
		t.Fatal(err)
	}
	queued, err := sendNotice(t, fx, cnProjectA, first.ID)
	if err != nil || queued.Status != "queued" || queued.Channel != "email" || queued.Recipient != "cliente@taller.test" || queued.Subject == "" {
		t.Fatalf("email instead: %+v err=%v", queued, err)
	}

	// A reschedule supersedes a prepared message about the old date, and
	// confirming it afterwards is refused.
	second := scheduledNotice(t, fx, "2026-12-22")
	if _, err := prepareNoticeWhatsApp(t, fx, cnProjectA, second.ID, "Instalamos el 22"); err != nil {
		t.Fatal(err)
	}
	scheduledNotice(t, fx, "2026-12-29")
	old := noticeByKey(listNotices(t, fx, fiActorA(), cnProjectA), "installation_scheduled", "2026-12-22")
	if old.Status != "superseded" || old.CloseReason != "rescheduled" {
		t.Fatalf("prepared not superseded: %+v", old)
	}
	if _, err := confirmNoticeWhatsApp(t, fx, cnProjectA, second.ID); !errors.Is(err, storage.ErrCustomerNoticeNotConfirmable) {
		t.Fatalf("confirm superseded: %v", err)
	}
	// Coming back to that date reopens the notice clean (no stale channel).
	reopened := scheduledNotice(t, fx, "2026-12-22")
	if reopened.Status != "pending" || reopened.Channel != "email" || reopened.Body != "" || reopened.Recipient != "" {
		t.Fatalf("reopened: %+v", reopened)
	}

	// Dismissing a prepared notice.
	if _, err := prepareNoticeWhatsApp(t, fx, cnProjectA, reopened.ID, "Hola"); err != nil {
		t.Fatal(err)
	}
	var dismissed *storage.CustomerNotice
	if err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		var err error
		dismissed, err = fx.store.DismissCustomerNotice(ctx, cnProjectA, reopened.ID)
		return err
	}); err != nil || dismissed.Status != "dismissed" {
		t.Fatalf("dismiss prepared: %+v err=%v", dismissed, err)
	}

	// Opting the project out dismisses a prepared notice too.
	// (Moving back to the 22nd superseded the 29th: reschedule to reopen it.)
	latest := scheduledNotice(t, fx, "2026-12-29")
	if _, err := prepareNoticeWhatsApp(t, fx, cnProjectA, latest.ID, "Hola"); err != nil {
		t.Fatal(err)
	}
	if err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		return fx.store.SetProjectCustomerNoticePreference(ctx, cnProjectA, false)
	}); err != nil {
		t.Fatal(err)
	}
	latest = noticeByKey(listNotices(t, fx, fiActorA(), cnProjectA), "installation_scheduled", "2026-12-29")
	if latest.Status != "dismissed" || latest.CloseReason != "project_opted_out" {
		t.Fatalf("opt-out: %+v", latest)
	}
}

func TestCustomerNoticeWhatsAppRefusalsAndRuntimeBoundary(t *testing.T) {
	fx := customerNoticeFixture(t)
	enableCustomerNotices(t, fx, true)
	n := scheduledNotice(t, fx, "2026-12-18")

	// The manufacturer of a shared project never prepares the seller's notice.
	adminExec(t, fx, `UPDATE projects SET installation_scheduled_date = '2026-12-20' WHERE id = $1`, cnSharedProject)
	shared := noticeByKey(listNotices(t, fx, fiActorA(), cnSharedProject), "installation_scheduled", "2026-12-20")
	if shared == nil {
		t.Fatal("shared project notice missing")
	}
	err := fiTx(t, fx.store, fiActorB(), func(ctx context.Context) error {
		_, err := fx.store.PrepareCustomerNoticeWhatsApp(ctx, storage.PrepareCustomerNoticeWhatsAppCommand{
			ProjectID: cnSharedProject, NoticeID: shared.ID, Recipient: "+525512345678", Message: "x",
		})
		return err
	})
	if !errors.Is(err, storage.ErrCustomerNoticeTargetNotFound) {
		t.Fatalf("manufacturer prepare: %v", err)
	}

	// Organization switched off.
	enableCustomerNotices(t, fx, false)
	if _, err := prepareNoticeWhatsApp(t, fx, cnProjectA, n.ID, "x"); !errors.Is(err, storage.ErrCustomerNoticeDisabled) {
		t.Fatalf("disabled: %v", err)
	}
	enableCustomerNotices(t, fx, true)

	// The runtime role cannot mark a notice sent by hand.
	if err := cnAppExec(t, fx, fiActorA(), `UPDATE customer_notices SET status = 'sent', sent_at = NOW() WHERE id = $1`, n.ID); err == nil {
		t.Fatal("runtime role wrote customer_notices directly")
	}
	// The schema refuses a WhatsApp notice in an email-only state.
	if _, err := fx.admin.Exec(context.Background(),
		`UPDATE customer_notices SET status = 'queued', channel = 'whatsapp', recipient = '+52', body = 'x', subject = 's',
		        requested_at = NOW(), requested_by = $2 WHERE id = $1`, n.ID, rlsUserA); err == nil ||
		!strings.Contains(err.Error(), "customer_notices_channel_status") {
		t.Fatalf("queued whatsapp accepted: %v", err)
	}
}

func TestCustomerNoticeWhatsAppMigrationDownRefusesHistory(t *testing.T) {
	ctx := context.Background()
	migrationPool, _ := multiOrgFreshMigrationAndRuntimeDB(t)
	identityApplyThrough(t, migrationPool, 201)
	const org = "16910000-0000-4000-8000-0000000000f1"
	const project = "16910000-0000-4000-8000-0000000000f2"
	const customer = "16910000-0000-4000-8000-0000000000f3"
	for _, stmt := range []string{
		`INSERT INTO organizations (id, name, slug) VALUES ('` + org + `', 'Taller WA', 'taller-wa-1691')`,
		`INSERT INTO customers (id, organization_id, name) VALUES ('` + customer + `', '` + org + `', 'Cliente WA')`,
		`INSERT INTO projects (id, name, status, organization_id, customer_id) VALUES ('` + project + `', 'Obra WA', 'draft', '` + org + `', '` + customer + `')`,
		`INSERT INTO customer_notices (organization_id, project_id, milestone, milestone_key, installation_date, status, channel, closed_at, close_reason)
		 VALUES ('` + org + `', '` + project + `', 'installation_scheduled', '2026-12-18', '2026-12-18', 'dismissed', 'whatsapp', NOW(), 'dismissed')`,
	} {
		if _, err := migrationPool.Exec(ctx, stmt); err != nil {
			t.Fatalf("seed: %v", err)
		}
	}
	tx, err := migrationPool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	down, err := os.ReadFile("../../db/migration/000201_customer_notice_whatsapp.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	_, downErr := tx.Exec(ctx, string(down))
	_ = tx.Rollback(ctx)
	if downErr == nil || !strings.Contains(downErr.Error(), "WhatsApp notice history is not representable") {
		t.Fatalf("down with WhatsApp history: %v", downErr)
	}

	// Without WhatsApp history it goes down to the email-only schema and up again.
	if _, err := migrationPool.Exec(ctx, `DELETE FROM customer_notices WHERE channel = 'whatsapp'`); err != nil {
		t.Fatal(err)
	}
	applyMigrationFile(t, migrationPool, "000201_customer_notice_whatsapp.down.sql")
	var fns, cols int
	_ = migrationPool.QueryRow(ctx, `SELECT count(*) FROM pg_proc WHERE proname IN ('prepare_customer_notice_whatsapp','confirm_customer_notice_whatsapp')`).Scan(&fns)
	_ = migrationPool.QueryRow(ctx, `SELECT count(*) FROM information_schema.columns WHERE table_name = 'customer_notices' AND column_name = 'confirmed_by'`).Scan(&cols)
	if fns != 0 || cols != 0 {
		t.Fatalf("down left functions=%d confirmed_by=%d", fns, cols)
	}
	if _, err := migrationPool.Exec(ctx, `INSERT INTO customer_notices (organization_id, project_id, milestone, milestone_key, installation_date, status, channel, closed_at, close_reason)
		VALUES ($1, $2, 'installation_scheduled', '2026-12-19', '2026-12-19', 'dismissed', 'whatsapp', NOW(), 'dismissed')`, org, project); err == nil {
		t.Fatal("email-only schema accepted a whatsapp notice")
	}
	applyMigrationFile(t, migrationPool, "000201_customer_notice_whatsapp.up.sql")
	if _, err := migrationPool.Exec(ctx, `INSERT INTO customer_notices (organization_id, project_id, milestone, milestone_key, installation_date, status, channel, closed_at, close_reason)
		VALUES ($1, $2, 'installation_scheduled', '2026-12-19', '2026-12-19', 'dismissed', 'whatsapp', NOW(), 'dismissed')`, org, project); err != nil {
		t.Fatalf("re-applied up: %v", err)
	}
}
