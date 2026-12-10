package storage_test

// #1691 customer notices on real PostgreSQL under the runtime role: a real
// milestone prepares exactly one pending notice for the SELLING organization
// even when the manufacturer writes it; sending is one transition with its
// sealed email and the SMTP acceptance is the real send moment; reschedules
// supersede; opt-outs dismiss; the runtime role cannot write notices
// directly; the migration goes down and up.

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/tiagofur/muebles-backend/internal/mail"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

const (
	cnSharedProject = "40000000-0000-0000-0000-000000000001" // owner/sales org A, manufacturing org B
	cnProjectA      = "40000000-0000-0000-0000-0000000016a1" // org A only
)

func cnUnits(statuses ...string) string {
	out := "["
	for i, s := range statuses {
		if i > 0 {
			out += ","
		}
		out += `{"id":"u` + string(rune('a'+i)) + `","status":"` + s + `"}`
	}
	return out + "]"
}

// cnAppExec runs one statement as the runtime role inside a tenant
// transaction of actor — the same GUCs the HTTP middleware sets.
func cnAppExec(t *testing.T, fx *rlsFixture, actor storage.TenantActor, sql string, args ...any) error {
	t.Helper()
	ctx := context.Background()
	tx, err := fx.app.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `SELECT set_config('app.organization_id', $1, true), set_config('app.user_id', $2, true),
		set_config('app.membership_id', $3, true), set_config('app.authorized_organization_ids', $1, true),
		set_config('row_security', 'on', true)`, actor.OrganizationID, actor.UserID, actor.MembershipID); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, sql, args...); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func customerNoticeFixture(t *testing.T) *rlsFixture {
	t.Helper()
	fx := newRLSFixture(t)
	cipher, err := mail.NewCipher("customer-notice-test-secret")
	if err != nil {
		t.Fatal(err)
	}
	fx.store.EmailCipher = cipher
	ctx := context.Background()
	for _, stmt := range []string{
		`UPDATE customers SET email = 'cliente@taller.test' WHERE id = '30000000-0000-0000-0000-00000000000a'`,
		`INSERT INTO projects (id, name, customer_id, status, organization_id, sales_organization_id, manufacturing_organization_id)
		 VALUES ('` + cnProjectA + `', 'Cocina Pérez', '30000000-0000-0000-0000-00000000000a', 'draft',
		         '` + rlsOrgA + `', '` + rlsOrgA + `', '` + rlsOrgA + `')`,
	} {
		if _, err := fx.admin.Exec(ctx, stmt); err != nil {
			t.Fatalf("seed: %v", err)
		}
	}
	return fx
}

func enableCustomerNotices(t *testing.T, fx *rlsFixture, enabled bool) {
	t.Helper()
	err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		current, err := fx.store.GetCustomerNoticeSettings(ctx)
		if err != nil {
			return err
		}
		next := *current
		next.Enabled = enabled
		_, err = fx.store.SaveCustomerNoticeSettings(ctx, storage.SaveCustomerNoticeSettingsCommand{
			Settings: next, ExpectedVersion: current.Version, ActorUserID: rlsUserA, RequestID: "req-1691",
		})
		return err
	})
	if err != nil {
		t.Fatalf("save settings: %v", err)
	}
}

func listNotices(t *testing.T, fx *rlsFixture, actor storage.TenantActor, projectID string) []storage.CustomerNotice {
	t.Helper()
	var out []storage.CustomerNotice
	if err := fiTx(t, fx.store, actor, func(ctx context.Context) error {
		var err error
		out, err = fx.store.ListCustomerNotices(ctx, projectID)
		return err
	}); err != nil {
		t.Fatalf("list notices: %v", err)
	}
	return out
}

func noticeByKey(notices []storage.CustomerNotice, milestone, key string) *storage.CustomerNotice {
	for i := range notices {
		if notices[i].Milestone == milestone && notices[i].MilestoneKey == key {
			return &notices[i]
		}
	}
	return nil
}

func adminExec(t *testing.T, fx *rlsFixture, sql string, args ...any) {
	t.Helper()
	if _, err := fx.admin.Exec(context.Background(), sql, args...); err != nil {
		t.Fatalf("admin exec: %v", err)
	}
}

func sendNotice(t *testing.T, fx *rlsFixture, projectID, noticeID string) (*storage.CustomerNotice, error) {
	t.Helper()
	var out *storage.CustomerNotice
	err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		var err error
		out, err = fx.store.RequestCustomerNoticeEmail(ctx, storage.RequestCustomerNoticeEmailCommand{
			ProjectID: projectID, NoticeID: noticeID,
			Message: mail.CustomerNoticeMessage("cliente@taller.test", mail.CustomerNoticeTemplate{Subject: "Tu pedido está listo", Body: "Hola:\n\nYa está.\n\n— Taller"}),
		})
		return err
	})
	return out, err
}

func TestCustomerNoticeMilestonesPrepareOnePendingNoticeForTheSeller(t *testing.T) {
	fx := customerNoticeFixture(t)

	// Off by default: the manufacturer packing every unit prepares nothing.
	if err := cnAppExec(t, fx, fiActorB(), `UPDATE projects SET module_units = $2::jsonb WHERE id = $1`,
		cnSharedProject, cnUnits("packaged", "packaged")); err != nil {
		t.Fatalf("manufacturer packs units: %v", err)
	}
	if got := listNotices(t, fx, fiActorA(), cnSharedProject); len(got) != 0 {
		t.Fatalf("notices while disabled: %+v", got)
	}

	enableCustomerNotices(t, fx, true)
	// Enabling later never produces a late notice for an old milestone.
	adminExec(t, fx, `UPDATE projects SET module_units = $2::jsonb WHERE id = $1`, cnSharedProject, cnUnits("loaded", "packaged"))
	if got := listNotices(t, fx, fiActorA(), cnSharedProject); len(got) != 0 {
		t.Fatalf("late notice for an old milestone: %+v", got)
	}

	// The real transition, written by the manufacturer under its own tenant.
	adminExec(t, fx, `UPDATE projects SET module_units = $2::jsonb WHERE id = $1`, cnSharedProject, cnUnits("assembly", "packaged"))
	if err := cnAppExec(t, fx, fiActorB(), `UPDATE projects SET module_units = $2::jsonb WHERE id = $1`,
		cnSharedProject, cnUnits("packaged", "packaged")); err != nil {
		t.Fatalf("manufacturer packs the last unit: %v", err)
	}
	notices := listNotices(t, fx, fiActorA(), cnSharedProject)
	if len(notices) != 1 || notices[0].Milestone != mail.CustomerNoticeOrderReady || notices[0].Status != "pending" {
		t.Fatalf("want one pending order_ready notice, got %+v", notices)
	}
	// The manufacturer neither sees it nor notifies the customer.
	if got := listNotices(t, fx, fiActorB(), cnSharedProject); len(got) != 0 {
		t.Fatalf("manufacturer sees the seller's notices: %+v", got)
	}
	err := fiTx(t, fx.store, fiActorB(), func(ctx context.Context) error {
		_, err := fx.store.GetCustomerNoticeProjectContext(ctx, cnSharedProject)
		return err
	})
	if !errors.Is(err, storage.ErrCustomerNoticeNotNotifyingOrganization) {
		t.Fatalf("manufacturer context: %v", err)
	}

	// The same milestone again (regression and back) never makes a second one.
	adminExec(t, fx, `UPDATE projects SET module_units = $2::jsonb WHERE id = $1`, cnSharedProject, cnUnits("assembly", "packaged"))
	adminExec(t, fx, `UPDATE projects SET module_units = $2::jsonb WHERE id = $1`, cnSharedProject, cnUnits("packaged", "installed"))
	if got := listNotices(t, fx, fiActorA(), cnSharedProject); len(got) != 1 {
		t.Fatalf("second order_ready notice: %+v", got)
	}

	// Installation: each distinct date once; a reschedule supersedes; the
	// date coming back reopens its never-sent notice; clearing supersedes.
	adminExec(t, fx, `UPDATE projects SET installation_scheduled_date = '2026-12-18' WHERE id = $1`, cnSharedProject)
	adminExec(t, fx, `UPDATE projects SET installation_scheduled_date = '2026-12-18', name = name WHERE id = $1`, cnSharedProject)
	adminExec(t, fx, `UPDATE projects SET installation_scheduled_date = '2026-12-22' WHERE id = $1`, cnSharedProject)
	notices = listNotices(t, fx, fiActorA(), cnSharedProject)
	d18, d22 := noticeByKey(notices, "installation_scheduled", "2026-12-18"), noticeByKey(notices, "installation_scheduled", "2026-12-22")
	if len(notices) != 3 || d18 == nil || d22 == nil || d18.Status != "superseded" || d18.CloseReason != "rescheduled" || d22.Status != "pending" {
		t.Fatalf("reschedule: %+v", notices)
	}
	adminExec(t, fx, `UPDATE projects SET installation_scheduled_date = '2026-12-18' WHERE id = $1`, cnSharedProject)
	notices = listNotices(t, fx, fiActorA(), cnSharedProject)
	d18, d22 = noticeByKey(notices, "installation_scheduled", "2026-12-18"), noticeByKey(notices, "installation_scheduled", "2026-12-22")
	if len(notices) != 3 || d18.Status != "pending" || d18.CloseReason != "" || d22.Status != "superseded" {
		t.Fatalf("date back: %+v", notices)
	}
	adminExec(t, fx, `UPDATE projects SET installation_scheduled_date = NULL WHERE id = $1`, cnSharedProject)
	notices = listNotices(t, fx, fiActorA(), cnSharedProject)
	if d18 = noticeByKey(notices, "installation_scheduled", "2026-12-18"); d18.Status != "superseded" || d18.CloseReason != "date_cleared" {
		t.Fatalf("cleared date: %+v", d18)
	}
}

func TestCustomerNoticeSendIsQueuedOnceAndSentAtSMTPAcceptance(t *testing.T) {
	fx := customerNoticeFixture(t)
	ctx := context.Background()
	enableCustomerNotices(t, fx, true)
	adminExec(t, fx, `UPDATE projects SET module_units = $2::jsonb, installation_scheduled_date = '2026-12-18' WHERE id = $1`,
		cnProjectA, cnUnits("packaged"))
	notices := listNotices(t, fx, fiActorA(), cnProjectA)
	ready := noticeByKey(notices, "order_ready", "ready")
	install := noticeByKey(notices, "installation_scheduled", "2026-12-18")
	if len(notices) != 2 || ready == nil || install == nil {
		t.Fatalf("milestones on insert-like update: %+v", notices)
	}

	queued, err := sendNotice(t, fx, cnProjectA, ready.ID)
	if err != nil || queued.Status != "queued" || queued.Recipient != "cliente@taller.test" || queued.Subject != "Tu pedido está listo" ||
		queued.RequestedBy != rlsUserA || queued.Attempts != 1 {
		t.Fatalf("send: %+v err=%v", queued, err)
	}
	if _, err := sendNotice(t, fx, cnProjectA, ready.ID); !errors.Is(err, storage.ErrCustomerNoticeNotSendable) {
		t.Fatalf("second send must refuse: %v", err)
	}
	var outbox int
	if err := fx.admin.QueryRow(ctx, `SELECT count(*) FROM email_outbox WHERE kind = 'customer_notice' AND ref = $1`, ready.ID).Scan(&outbox); err != nil || outbox != 1 {
		t.Fatalf("outbox rows: %d err=%v", outbox, err)
	}

	batch, err := fx.store.ClaimEmailBatch(ctx, 10, time.Minute)
	if err != nil || len(batch) != 1 {
		t.Fatalf("claim: %d err=%v", len(batch), err)
	}
	msg, openErr := batch[0].Message, batch[0].OpenErr
	if openErr != nil || msg.Subject != "Tu pedido está listo" || msg.To != "cliente@taller.test" {
		t.Fatalf("sealed message: %+v err=%v", msg, openErr)
	}
	if ok, err := fx.store.MarkEmailSent(ctx, batch[0].ID, batch[0].LeaseToken); err != nil || !ok {
		t.Fatalf("mark sent: %v", err)
	}
	sent := noticeByKey(listNotices(t, fx, fiActorA(), cnProjectA), "order_ready", "ready")
	if sent.Status != "sent" || sent.SentAt == nil {
		t.Fatalf("after SMTP acceptance: %+v", sent)
	}
	var audits int
	_ = fx.admin.QueryRow(ctx, `SELECT count(*) FROM security_audit_events WHERE event_type IN ('customer_notice_requested','customer_notice_sent')
		AND details->>'notice_id' = $1`, ready.ID).Scan(&audits)
	if audits != 2 {
		t.Fatalf("audit rows: %d", audits)
	}

	// A final failure is recorded; the retry reuses the same notice.
	if _, err := sendNotice(t, fx, cnProjectA, install.ID); err != nil {
		t.Fatal(err)
	}
	batch, err = fx.store.ClaimEmailBatch(ctx, 10, time.Minute)
	if err != nil || len(batch) != 1 {
		t.Fatalf("claim install: %d err=%v", len(batch), err)
	}
	if ok, err := fx.store.MarkEmailFailed(ctx, batch[0].ID, batch[0].LeaseToken, "550 mailbox unavailable", time.Now(), true); err != nil || !ok {
		t.Fatalf("mark failed: %v", err)
	}
	failed := noticeByKey(listNotices(t, fx, fiActorA(), cnProjectA), "installation_scheduled", "2026-12-18")
	if failed.Status != "failed" || failed.FailureReason != "550 mailbox unavailable" {
		t.Fatalf("failed: %+v", failed)
	}
	retried, err := sendNotice(t, fx, cnProjectA, install.ID)
	if err != nil || retried.Status != "queued" || retried.Attempts != 2 || retried.FailureReason != "" || retried.ID != install.ID {
		t.Fatalf("retry: %+v err=%v", retried, err)
	}
}

func TestCustomerNoticeRefusalsOptOutAndRuntimeRoleBoundary(t *testing.T) {
	fx := customerNoticeFixture(t)
	ctx := context.Background()
	enableCustomerNotices(t, fx, true)
	adminExec(t, fx, `UPDATE projects SET module_units = $2::jsonb WHERE id = $1`, cnProjectA, cnUnits("packaged", "packaged"))
	ready := noticeByKey(listNotices(t, fx, fiActorA(), cnProjectA), "order_ready", "ready")
	if ready == nil {
		t.Fatal("no order_ready notice")
	}

	// A unit left packaging: the milestone no longer holds.
	adminExec(t, fx, `UPDATE projects SET module_units = $2::jsonb WHERE id = $1`, cnProjectA, cnUnits("assembly", "packaged"))
	if _, err := sendNotice(t, fx, cnProjectA, ready.ID); !errors.Is(err, storage.ErrCustomerNoticeMilestoneStale) {
		t.Fatalf("stale milestone: %v", err)
	}
	adminExec(t, fx, `UPDATE projects SET module_units = $2::jsonb WHERE id = $1`, cnProjectA, cnUnits("packaged", "packaged"))

	// Notices off for the organization: sending refuses, the notice stays.
	enableCustomerNotices(t, fx, false)
	if _, err := sendNotice(t, fx, cnProjectA, ready.ID); !errors.Is(err, storage.ErrCustomerNoticeDisabled) {
		t.Fatalf("disabled org: %v", err)
	}
	enableCustomerNotices(t, fx, true)

	// Another organization cannot send, dismiss or opt out the project.
	err := fiTx(t, fx.store, fiActorB(), func(ctx context.Context) error {
		_, err := fx.store.RequestCustomerNoticeEmail(ctx, storage.RequestCustomerNoticeEmailCommand{
			ProjectID: cnProjectA, NoticeID: ready.ID,
			Message: mail.CustomerNoticeMessage("x@y.test", mail.CustomerNoticeTemplate{Subject: "s", Body: "b"}),
		})
		return err
	})
	if !errors.Is(err, storage.ErrCustomerNoticeTargetNotFound) {
		t.Fatalf("foreign send: %v", err)
	}
	err = fiTx(t, fx.store, fiActorB(), func(ctx context.Context) error {
		return fx.store.SetProjectCustomerNoticePreference(ctx, cnProjectA, false)
	})
	if !errors.Is(err, storage.ErrCustomerNoticeTargetNotFound) {
		t.Fatalf("foreign opt-out: %v", err)
	}

	// The runtime role never writes notices directly.
	for _, stmt := range []string{
		`UPDATE customer_notices SET status = 'sent', sent_at = NOW() WHERE id = '` + ready.ID + `'`,
		`INSERT INTO customer_notices (organization_id, project_id, milestone, milestone_key, status)
		 VALUES ('` + rlsOrgA + `', '` + cnProjectA + `', 'order_ready', 'ready', 'pending')`,
		`INSERT INTO project_customer_notice_preferences (project_id, organization_id, enabled, updated_by)
		 VALUES ('` + cnProjectA + `', '` + rlsOrgA + `', FALSE, '` + rlsUserA + `')`,
	} {
		if err := cnAppExec(t, fx, fiActorA(), stmt); err == nil {
			t.Fatalf("runtime role wrote directly: %s", stmt)
		}
	}

	// Opting the project out dismisses its pending notices with that reason;
	// new milestones prepare nothing; opting in again revives nothing.
	err = fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		return fx.store.SetProjectCustomerNoticePreference(ctx, cnProjectA, false)
	})
	if err != nil {
		t.Fatal(err)
	}
	adminExec(t, fx, `UPDATE projects SET installation_scheduled_date = '2027-01-08' WHERE id = $1`, cnProjectA)
	notices := listNotices(t, fx, fiActorA(), cnProjectA)
	if len(notices) != 1 || notices[0].Status != "dismissed" || notices[0].CloseReason != "project_opted_out" {
		t.Fatalf("opt-out: %+v", notices)
	}
	err = fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		pc, err := fx.store.GetCustomerNoticeProjectContext(ctx, cnProjectA)
		if err == nil && pc.ProjectEnabled {
			t.Fatalf("context should report the opt-out: %+v", pc)
		}
		if err != nil {
			return err
		}
		return fx.store.SetProjectCustomerNoticePreference(ctx, cnProjectA, true)
	})
	if err != nil {
		t.Fatal(err)
	}
	if got := listNotices(t, fx, fiActorA(), cnProjectA); len(got) != 1 || got[0].Status != "dismissed" {
		t.Fatalf("opt-in revived: %+v", got)
	}

	// The seller dismisses a pending notice once.
	adminExec(t, fx, `UPDATE projects SET installation_scheduled_date = '2027-01-15' WHERE id = $1`, cnProjectA)
	install := noticeByKey(listNotices(t, fx, fiActorA(), cnProjectA), "installation_scheduled", "2027-01-15")
	if install == nil || install.Status != "pending" {
		t.Fatalf("installation after opt-in: %+v", install)
	}
	dismiss := func() (*storage.CustomerNotice, error) {
		var out *storage.CustomerNotice
		err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
			var err error
			out, err = fx.store.DismissCustomerNotice(ctx, cnProjectA, install.ID)
			return err
		})
		return out, err
	}
	if d, err := dismiss(); err != nil || d.Status != "dismissed" || d.ClosedBy != rlsUserA || d.CloseReason != "dismissed" {
		t.Fatalf("dismiss: %+v err=%v", d, err)
	}
	if _, err := dismiss(); !errors.Is(err, storage.ErrCustomerNoticeNotSendable) {
		t.Fatalf("second dismiss: %v", err)
	}
	var audits int
	_ = fx.admin.QueryRow(ctx, `SELECT count(*) FROM security_audit_events WHERE event_type IN
		('customer_notice_preference_changed', 'customer_notice_dismissed', 'customer_notice_settings_changed') AND organization_id = $1`, rlsOrgA).Scan(&audits)
	if audits < 6 {
		t.Fatalf("audit rows: %d", audits)
	}
}

func TestCustomerNoticeSettingsVersionConflict(t *testing.T) {
	fx := customerNoticeFixture(t)
	subject := "Listo: {obra}"
	save := func(expected int) (*storage.CustomerNoticeSettings, error) {
		var out *storage.CustomerNoticeSettings
		err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
			var err error
			out, err = fx.store.SaveCustomerNoticeSettings(ctx, storage.SaveCustomerNoticeSettingsCommand{
				Settings:        storage.CustomerNoticeSettings{Enabled: true, OrderReadySubject: &subject},
				ExpectedVersion: expected, ActorUserID: rlsUserA,
			})
			return err
		})
		return out, err
	}
	first, err := save(0)
	if err != nil || first.Version != 1 || !first.Enabled || first.Template(mail.CustomerNoticeOrderReady).Subject != subject ||
		first.Template(mail.CustomerNoticeOrderReady).Body != mail.DefaultCustomerNoticeTemplate(mail.CustomerNoticeOrderReady).Body {
		t.Fatalf("first save: %+v err=%v", first, err)
	}
	if _, err := save(0); !errors.Is(err, storage.ErrCustomerNoticeSettingsVersionConflict) {
		t.Fatalf("second create: %v", err)
	}
	if second, err := save(1); err != nil || second.Version != 2 {
		t.Fatalf("update: %+v err=%v", second, err)
	}
	if _, err := save(1); !errors.Is(err, storage.ErrCustomerNoticeSettingsVersionConflict) {
		t.Fatalf("stale update: %v", err)
	}
	// Another organization reads its own (never saved) defaults.
	err = fiTx(t, fx.store, fiActorB(), func(ctx context.Context) error {
		other, err := fx.store.GetCustomerNoticeSettings(ctx)
		if err == nil && (other.Version != 0 || other.Enabled) {
			t.Fatalf("org B settings leaked: %+v", other)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestCustomerNoticesMigrationDownAndUp(t *testing.T) {
	ctx := context.Background()
	migrationPool, runtimePool := multiOrgFreshMigrationAndRuntimeDB(t)
	identityApplyThrough(t, migrationPool, 200)
	cipher, _ := mail.NewCipher("down-up-secret")
	store := &storage.PostgresStore{Pool: runtimePool, EmailCipher: cipher}
	if _, err := store.EnqueueEmail(ctx, storage.OutboundEmail{Kind: storage.EmailKindCustomerNotice, Ref: "16910000-0000-4000-8000-0000000000aa",
		Message: mail.Message{To: "a@b.test", Subject: "s", Text: "t"}, ExpiresAt: time.Now().Add(time.Hour)}); err != nil {
		t.Fatalf("customer_notice kind enqueue: %v", err)
	}
	applyMigrationFile(t, migrationPool, "000200_customer_notices.down.sql")
	var tables, fns, rows, triggers int
	_ = migrationPool.QueryRow(ctx, `SELECT count(*) FROM pg_tables WHERE tablename IN ('customer_notices','customer_notice_settings','project_customer_notice_preferences')`).Scan(&tables)
	_ = migrationPool.QueryRow(ctx, `SELECT count(*) FROM pg_proc WHERE proname LIKE '%customer_notice%'`).Scan(&fns)
	_ = migrationPool.QueryRow(ctx, `SELECT count(*) FROM email_outbox WHERE kind = 'customer_notice'`).Scan(&rows)
	_ = migrationPool.QueryRow(ctx, `SELECT count(*) FROM pg_trigger WHERE tgname = 'trg_projects_customer_notice_milestones'`).Scan(&triggers)
	if tables != 0 || fns != 0 || rows != 0 || triggers != 0 {
		t.Fatalf("down left tables=%d functions=%d rows=%d triggers=%d", tables, fns, rows, triggers)
	}
	// The restored 000193 outbox still works end to end for quotes.
	if _, err := store.EnqueueEmail(ctx, storage.OutboundEmail{Kind: storage.EmailKindQuote, Ref: "16500000-0000-4000-8000-0000000000cc",
		Message: mail.Message{To: "a@b.test", Subject: "s", Text: "t"}, ExpiresAt: time.Now().Add(time.Hour)}); err != nil {
		t.Fatal(err)
	}
	batch, err := store.ClaimEmailBatch(ctx, 5, time.Minute)
	if err != nil || len(batch) != 1 {
		t.Fatalf("claim after down: %d err=%v", len(batch), err)
	}
	if held, err := store.MarkEmailSent(ctx, batch[0].ID, batch[0].LeaseToken); err != nil || !held {
		t.Fatalf("mark after down: %v", err)
	}
	applyMigrationFile(t, migrationPool, "000200_customer_notices.up.sql")
	if _, err := store.EnqueueEmail(ctx, storage.OutboundEmail{Kind: storage.EmailKindCustomerNotice, Ref: "16910000-0000-4000-8000-0000000000bb",
		Message: mail.Message{To: "a@b.test", Subject: "s", Text: "t"}, ExpiresAt: time.Now().Add(time.Hour)}); err != nil {
		t.Fatalf("re-applied up: %v", err)
	}
}
