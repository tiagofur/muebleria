package storage_test

// #1830 (A1): the admin-issued password reset is a credential for the
// member's GLOBAL identity, so migration 000202 confines it to identities
// whose authority lives entirely inside the actor's workshop. Real
// PostgreSQL under the runtime role, through the tenant transaction.

import (
	"context"
	"errors"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/storage"
)

const (
	resetScopeMemberOnlyA   = "20000000-0000-0000-0000-0000000018a1"
	resetScopeMemberAAndB   = "20000000-0000-0000-0000-0000000018a2"
	resetScopePlatformAdmin = "20000000-0000-0000-0000-0000000018a3"
	resetScopeFellowAdmin   = "20000000-0000-0000-0000-0000000018a4"
	resetScopeLeftB         = "20000000-0000-0000-0000-0000000018a5"
	rlsMembershipA          = "40000000-0000-0000-0000-00000000000a"
)

func TestAdminPasswordResetIsConfinedToTheWorkshop(t *testing.T) {
	f := newRLSFixture(t)
	ctx := context.Background()
	seed := func(id, email string, platformAdmin bool) {
		t.Helper()
		if _, err := f.admin.Exec(ctx, `
			INSERT INTO users (id,email,normalized_email,password_hash,name,account_status,platform_admin)
			VALUES ($1,$2,$2,'x','Reset Scope','active',$3)`, id, email, platformAdmin); err != nil {
			t.Fatal(err)
		}
	}
	member := func(org, user string, roles string, status string) {
		t.Helper()
		if _, err := f.admin.Exec(ctx, `INSERT INTO memberships (organization_id,user_id,roles) VALUES ($1,$2,$3::text[])`, org, user, roles); err != nil {
			t.Fatal(err)
		}
		if status != "active" {
			if _, err := f.admin.Exec(ctx, `UPDATE memberships SET status=$3, left_at=CASE WHEN $3='left' THEN now() END WHERE organization_id=$1 AND user_id=$2`, org, user, status); err != nil {
				t.Fatal(err)
			}
		}
	}
	seed(resetScopeMemberOnlyA, "only-a@example.test", false)
	member(rlsOrgA, resetScopeMemberOnlyA, "{vendedor}", "active")
	seed(resetScopeMemberAAndB, "a-and-b@example.test", false)
	member(rlsOrgA, resetScopeMemberAAndB, "{vendedor}", "active")
	member(rlsOrgB, resetScopeMemberAAndB, "{admin}", "active")
	seed(resetScopePlatformAdmin, "platform@example.test", true)
	member(rlsOrgA, resetScopePlatformAdmin, "{vendedor}", "active")
	seed(resetScopeFellowAdmin, "fellow-admin@example.test", false)
	member(rlsOrgA, resetScopeFellowAdmin, "{admin}", "active")
	seed(resetScopeLeftB, "left-b@example.test", false)
	member(rlsOrgA, resetScopeLeftB, "{vendedor}", "active")
	member(rlsOrgB, resetScopeLeftB, "{vendedor}", "left")

	actorA := storage.TenantActor{OrganizationID: rlsOrgA, UserID: rlsUserA, MembershipID: rlsMembershipA}
	issue := func(actor storage.TenantActor, target string) error {
		t.Helper()
		return f.store.WithinTenantTx(ctx, actor, func(txCtx context.Context) error {
			issuedBy := actor.UserID
			_, err := f.store.IssuePasswordResetToken(txCtx, target, "admin", &issuedBy, storage.PasswordResetTokenTTL, "10.0.0.1", "req-1830")
			return err
		})
	}
	openTokens := func(user string) int {
		t.Helper()
		var n int
		if err := f.admin.QueryRow(ctx, `SELECT count(*) FROM password_reset_tokens WHERE user_id=$1 AND used_at IS NULL AND revoked_at IS NULL`, user).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	allowed := map[string]string{
		"member of this workshop only":                     resetScopeMemberOnlyA,
		"member who left another workshop":                 resetScopeLeftB,
		"actor resetting themselves (even platform admin)": rlsUserA,
	}
	for name, target := range allowed {
		if err := issue(actorA, target); err != nil {
			t.Fatalf("%s: issue = %v, want success", name, err)
		}
		if got := openTokens(target); got != 1 {
			t.Fatalf("%s: open tokens = %d, want 1", name, got)
		}
	}

	refused := map[string]string{
		"member who administers another workshop": resetScopeMemberAAndB,
		"platform admin":                resetScopePlatformAdmin,
		"fellow admin of this workshop": resetScopeFellowAdmin,
		"user outside this workshop":    rlsUserB,
	}
	for name, target := range refused {
		if err := issue(actorA, target); !errors.Is(err, storage.ErrAdminPasswordResetOutOfScope) {
			t.Fatalf("%s: issue = %v, want ErrAdminPasswordResetOutOfScope", name, err)
		}
		if got := openTokens(target); got != 0 {
			t.Fatalf("%s: a refused issuance left %d open tokens", name, got)
		}
	}

	// A non-admin member cannot use the admin path, even on a plain member.
	var vendedorMembership string
	if err := f.admin.QueryRow(ctx, `SELECT id FROM memberships WHERE organization_id=$1 AND user_id=$2`, rlsOrgA, resetScopeMemberOnlyA).Scan(&vendedorMembership); err != nil {
		t.Fatal(err)
	}
	vendedor := storage.TenantActor{OrganizationID: rlsOrgA, UserID: resetScopeMemberOnlyA, MembershipID: vendedorMembership}
	if err := issue(vendedor, resetScopeLeftB); !errors.Is(err, storage.ErrAdminPasswordResetOutOfScope) {
		t.Fatalf("non-admin actor: issue = %v, want ErrAdminPasswordResetOutOfScope", err)
	}

	// The self-service path is untouched: no actor, no workshop context.
	issuance, err := f.store.RequestPasswordReset(ctx, "platform@example.test", "10.0.0.1", "req-1830-self", nil)
	if err != nil || issuance == nil {
		t.Fatalf("self-service reset for a platform admin = (%v, %v), want an issuance", issuance, err)
	}
}
