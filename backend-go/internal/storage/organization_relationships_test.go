package storage_test

import (
	"context"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/tiagofur/muebles-backend/internal/application"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// Vínculos entre talleres (#453) con PostgreSQL real y el rol de la aplicación.

const (
	rlsUserC            = "20000000-0000-0000-0000-00000000000c"
	relationshipMemberA = "40000000-0000-0000-0000-00000000000a"
	relationshipMemberB = "40000000-0000-0000-0000-00000000000b"
)

type relationshipFixture struct {
	*rlsFixture
	service *application.RelationshipService
	ctx     context.Context
}

// A is a factory and B a store that A did not create. C is a third workshop.
func newRelationshipFixture(t *testing.T) *relationshipFixture {
	t.Helper()
	fx := &relationshipFixture{rlsFixture: newRLSFixture(t), ctx: context.Background()}
	fx.service = application.NewRelationshipService(fx.store)
	fx.exec(t, `UPDATE organizations SET type='store' WHERE id=$1`, rlsOrgB)
	fx.exec(t, `INSERT INTO users (id, email, normalized_email, password_hash, name, account_status)
		VALUES ($1, 'rls-c@example.test', 'rls-c@example.test', 'x', 'RLS C', 'active')`, rlsUserC)
	fx.exec(t, `INSERT INTO memberships (organization_id, user_id, roles) VALUES ($1, $2, '{admin}')`, rlsOrgC, rlsUserC)
	fx.exec(t, `UPDATE organizations SET status='active' WHERE id=$1`, rlsOrgC)
	return fx
}

func (fx *relationshipFixture) exec(t *testing.T, sql string, args ...any) {
	t.Helper()
	if _, err := fx.admin.Exec(fx.ctx, sql, args...); err != nil {
		t.Fatalf("%s: %v", sql, err)
	}
}

func (fx *relationshipFixture) actor(organizationID string) application.RelationshipActor {
	switch organizationID {
	case rlsOrgA:
		return application.RelationshipActor{UserID: rlsUserA, OrganizationID: rlsOrgA, MembershipID: relationshipMemberA, IP: "203.0.113.7", RequestID: "relationship-a"}
	case rlsOrgB:
		return application.RelationshipActor{UserID: rlsUserB, OrganizationID: rlsOrgB, MembershipID: relationshipMemberB, IP: "203.0.113.8", RequestID: "relationship-b"}
	}
	return application.RelationshipActor{UserID: rlsUserC, OrganizationID: rlsOrgC, RequestID: "relationship-c"}
}

func (fx *relationshipFixture) command(organizationID string, relationship *domain.OrganizationRelationship) application.RelationshipCommand {
	return application.RelationshipCommand{RelationshipActor: fx.actor(organizationID), RelationshipID: relationship.ID,
		ExpectedVersion: relationship.Version, Reason: "motivo", TermsVersion: relationship.TermsVersion, OpenWorkCount: relationship.OpenWorkCount}
}

func (fx *relationshipFixture) propose(t *testing.T) *domain.OrganizationRelationship {
	t.Helper()
	out, err := fx.service.ProposeRelationship(fx.ctx, application.ProposeRelationshipCommand{
		RelationshipActor: fx.actor(rlsOrgA), Type: domain.RelationshipTypeSalesChannel, CounterpartySlug: "rls-b",
		Capabilities: withoutCatalogUpdates(),
	})
	if err != nil {
		t.Fatalf("propose: %v", err)
	}
	return out
}

func (fx *relationshipFixture) activate(t *testing.T) *domain.OrganizationRelationship {
	t.Helper()
	out, err := fx.service.AcceptRelationship(fx.ctx, fx.command(rlsOrgB, fx.propose(t)))
	if err != nil {
		t.Fatalf("accept: %v", err)
	}
	return out
}

func (fx *relationshipFixture) in(t *testing.T, organizationID string, run func(context.Context)) {
	t.Helper()
	actor := fx.actor(organizationID)
	if err := fx.store.WithinTenantTx(fx.ctx, storage.TenantActor{UserID: actor.UserID, OrganizationID: organizationID, MembershipID: actor.MembershipID},
		func(ctx context.Context) error { run(ctx); return nil }); err != nil {
		t.Fatal(err)
	}
}

func TestOrganizationRelationshipLifecycle(t *testing.T) {
	fx := newRelationshipFixture(t)
	// A sells through B: this is work that B sells and A manufactures.
	fx.exec(t, `INSERT INTO projects (id, name, customer_id, status, organization_id, sales_organization_id, manufacturing_organization_id)
		VALUES ('40000000-0000-0000-0000-000000000009', 'Obra compartida', '30000000-0000-0000-0000-00000000000b', 'quoted', $1, $1, $2)`, rlsOrgB, rlsOrgA)
	readWork := func() string {
		var out string
		if err := fx.admin.QueryRow(fx.ctx, `SELECT string_agg(row_to_json(p)::text, '|' ORDER BY id) FROM projects p`).Scan(&out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	work := readWork()

	invited := fx.propose(t)
	if invited.Status != domain.RelationshipStatusInvited || invited.UsableAt(time.Now()) || invited.Version != 1 || invited.OpenWorkCount != 1 {
		t.Fatalf("invited = %+v", invited)
	}
	if _, err := fx.service.AcceptRelationship(fx.ctx, fx.command(rlsOrgA, invited)); !errors.Is(err, application.ErrRelationshipStatusConflict) {
		t.Fatalf("the proposer accepted its own proposal: %v", err)
	}
	otherTerms := fx.command(rlsOrgB, invited)
	otherTerms.TermsVersion = 2
	if _, err := fx.service.AcceptRelationship(fx.ctx, otherTerms); !errors.Is(err, storage.ErrVersionConflict) {
		t.Fatalf("accepted terms nobody proposed: %v", err)
	}
	active, err := fx.service.AcceptRelationship(fx.ctx, fx.command(rlsOrgB, invited))
	if err != nil || active.Status != domain.RelationshipStatusActive || !active.UsableAt(time.Now().Add(time.Second)) || active.Version != 2 {
		t.Fatalf("active = %+v err=%v", active, err)
	}
	if _, err := fx.service.SuspendRelationship(fx.ctx, fx.command(rlsOrgA, invited)); !errors.Is(err, storage.ErrVersionConflict) {
		t.Fatalf("a stale version was accepted: %v", err)
	}
	withoutReason := fx.command(rlsOrgA, active)
	withoutReason.Reason = "  "
	if _, err := fx.service.SuspendRelationship(fx.ctx, withoutReason); !errors.Is(err, application.ErrInvalidRelationshipCommand) {
		t.Fatalf("suspended without a reason: %v", err)
	}
	suspended, err := fx.service.SuspendRelationship(fx.ctx, fx.command(rlsOrgA, active))
	if err != nil || suspended.StatusReason != "motivo" {
		t.Fatalf("suspended = %+v err=%v", suspended, err)
	}
	if _, err := fx.service.ReactivateRelationship(fx.ctx, fx.command(rlsOrgB, suspended)); !errors.Is(err, application.ErrRelationshipStatusConflict) {
		t.Fatalf("the suspended side reactivated: %v", err)
	}
	again, err := fx.service.ReactivateRelationship(fx.ctx, fx.command(rlsOrgA, suspended))
	if err != nil || again.StatusReason != "" || again.SuspendedByOrganizationID != "" {
		t.Fatalf("reactivated = %+v err=%v", again, err)
	}
	blind := fx.command(rlsOrgB, again)
	blind.OpenWorkCount = 0
	var openWork *application.RelationshipOpenWorkError
	if _, err := fx.service.TerminateRelationship(fx.ctx, blind); !errors.As(err, &openWork) || openWork.Count != 1 {
		t.Fatalf("terminated without knowing the open work: %v", err)
	}
	terminated, err := fx.service.TerminateRelationship(fx.ctx, fx.command(rlsOrgB, again))
	if err != nil || terminated.Status != domain.RelationshipStatusTerminated {
		t.Fatalf("terminated = %+v err=%v", terminated, err)
	}
	if after := readWork(); after != work {
		t.Fatalf("the lifecycle changed the shared work:\n%s\n%s", work, after)
	}
	// It is history: a new proposal is another relationship.
	if next := fx.propose(t); next.ID == terminated.ID {
		t.Fatal("the terminated relationship came back")
	}

	// Both workshops keep the evidence; the copy does not carry the address.
	for organizationID, wantIPs := range map[string]int{rlsOrgA: 3, rlsOrgB: 2} {
		var types string
		var ips int
		if err := fx.admin.QueryRow(fx.ctx, `
			SELECT string_agg(event_type, ',' ORDER BY (details->>'to_version')::int), count(ip)
			  FROM security_audit_events WHERE organization_id=$1 AND details->>'relationship_id'=$2`, organizationID, terminated.ID).Scan(&types, &ips); err != nil {
			t.Fatal(err)
		}
		if types != "relationship_proposed,relationship_accepted,relationship_suspended,relationship_reactivated,relationship_terminated" {
			t.Fatalf("audit of %s = %s", organizationID, types)
		}
		if ips != wantIPs {
			t.Fatalf("addresses kept by %s = %d want %d", organizationID, ips, wantIPs)
		}
	}
}

func TestOrganizationRelationshipIsVisibleOnlyToItsParties(t *testing.T) {
	fx := newRelationshipFixture(t)
	relationship := fx.activate(t)
	for organizationID, want := range map[string]int{rlsOrgA: 1, rlsOrgB: 1, rlsOrgC: 0} {
		fx.in(t, organizationID, func(ctx context.Context) {
			page, err := fx.store.ListOrganizationRelationships(ctx, storage.RelationshipQuery{Limit: 10})
			if err != nil || len(page.Items) != want {
				t.Errorf("%s lists %+v err=%v", organizationID, page, err)
			}
			_, err = fx.store.GetOrganizationRelationship(ctx, relationship.ID)
			if (want == 0) != errors.Is(err, storage.ErrRelationshipNotFound) {
				t.Errorf("%s reads: %v", organizationID, err)
			}
			// The relationship opens nothing of the other workshop.
			customers, err := fx.store.ListCustomers(ctx)
			if err != nil {
				t.Error(err)
			}
			for _, customer := range customers {
				if organizationID == rlsOrgA && customer.Name == "Customer B" || organizationID == rlsOrgB && customer.Name == "Customer A" {
					t.Errorf("%s sees %s", organizationID, customer.Name)
				}
			}
		})
	}
	if _, err := fx.service.SuspendRelationship(fx.ctx, fx.command(rlsOrgC, relationship)); !errors.Is(err, storage.ErrRelationshipNotFound) {
		t.Fatalf("a stranger suspended: %v", err)
	}
	// Without an active organization there is nothing, not even for a platform administrator.
	withRLSActor(t, fx.app, "", rlsUserA, func(tx pgx.Tx) {
		var count int
		if err := tx.QueryRow(fx.ctx, `SELECT count(*) FROM organization_relationships`).Scan(&count); err != nil || count != 0 {
			t.Fatalf("without an organization: %d %v", count, err)
		}
	})
	// A draft is its author's alone.
	fx.exec(t, `INSERT INTO organization_relationships (source_organization_id, target_organization_id, type, status, capabilities, origin)
		VALUES ($1, $2, 'installation_partner', 'draft', '{installation_order:assign}', 'proposal')`, rlsOrgA, rlsOrgB)
	for organizationID, want := range map[string]int{rlsOrgA: 1, rlsOrgB: 0} {
		withRLSActor(t, fx.app, organizationID, fx.actor(organizationID).UserID, func(tx pgx.Tx) {
			var count int
			if err := tx.QueryRow(fx.ctx, `SELECT count(*) FROM organization_relationships WHERE status='draft'`).Scan(&count); err != nil || count != want {
				t.Errorf("%s sees %d drafts: %v", organizationID, count, err)
			}
		})
	}
}

// A handwritten statement under the application's role obeys the same rules.
func TestOrganizationRelationshipDirectSQL(t *testing.T) {
	fx := newRelationshipFixture(t)
	invited := fx.propose(t)
	const insert = `INSERT INTO organization_relationships (source_organization_id, target_organization_id, type, status, capabilities, origin) VALUES `
	for _, test := range []struct{ name, organizationID, sql string }{
		{"accept its own proposal", rlsOrgA, `UPDATE organization_relationships SET status='active', version=2 WHERE id='` + invited.ID + `'`},
		{"skip the version", rlsOrgB, `UPDATE organization_relationships SET status='active' WHERE id='` + invited.ID + `'`},
		{"skip a state", rlsOrgB, `UPDATE organization_relationships SET status='suspended', status_reason='x', version=2 WHERE id='` + invited.ID + `'`},
		{"terminate without a reason", rlsOrgB, `UPDATE organization_relationships SET status='terminated', version=2 WHERE id='` + invited.ID + `'`},
		{"add a permission", rlsOrgB, `UPDATE organization_relationships SET capabilities='{quote:submit}', version=2 WHERE id='` + invited.ID + `'`},
		{"point to another workshop", rlsOrgB, `UPDATE organization_relationships SET source_organization_id='` + rlsOrgC + `', version=2 WHERE id='` + invited.ID + `'`},
		{"delete", rlsOrgA, `DELETE FROM organization_relationships WHERE id='` + invited.ID + `'`},
		{"be born active", rlsOrgA, insert + `('` + rlsOrgA + `','` + rlsOrgC + `','manufacturer','active','{quote:submit}','proposal')`},
		{"pretend it created the store", rlsOrgA, insert + `('` + rlsOrgA + `','` + rlsOrgB + `','sales_channel','active','{quote:submit}','provisioning')`},
		{"pretend it was migrated", rlsOrgA, insert + `('` + rlsOrgA + `','` + rlsOrgC + `','manufacturer','invited','{quote:submit}','parent_backfill')`},
		{"propose for another workshop", rlsOrgC, insert + `('` + rlsOrgA + `','` + rlsOrgC + `','manufacturer','invited','{quote:submit}','proposal')`},
		{"connect two others", rlsOrgC, insert + `('` + rlsOrgA + `','` + rlsOrgB + `','installation_partner','invited','{installation_order:assign}','proposal')`},
		{"a store as a factory", rlsOrgC, insert + `('` + rlsOrgC + `','` + rlsOrgB + `','manufacturer','invited','{quote:submit}','proposal')`},
		{"a generic permission", rlsOrgA, insert + `('` + rlsOrgA + `','` + rlsOrgC + `','manufacturer','invited','{admin_all_other_org}','proposal')`},
		{"with itself", rlsOrgA, insert + `('` + rlsOrgA + `','` + rlsOrgA + `','manufacturer','invited','{quote:submit}','proposal')`},
		{"write audit for a stranger", rlsOrgC, `SELECT record_relationship_audit_for_counterparty('` + invited.ID + `','relationship_accepted','','{"relationship_id":"` + invited.ID + `"}')`},
		{"write any audit", rlsOrgA, `SELECT record_relationship_audit_for_counterparty('` + invited.ID + `','organization_terminated','','{"relationship_id":"` + invited.ID + `"}')`},
	} {
		t.Run(test.name, func(t *testing.T) {
			withRLSActor(t, fx.app, test.organizationID, fx.actor(test.organizationID).UserID, func(tx pgx.Tx) {
				var pgErr *pgconn.PgError
				if _, err := tx.Exec(fx.ctx, test.sql); !errors.As(err, &pgErr) || (pgErr.Code != "42501" && pgErr.Code != "23514") {
					t.Fatalf("not rejected as expected: %v", err)
				}
			})
		})
	}
	withRLSActor(t, fx.app, rlsOrgC, rlsUserC, func(tx pgx.Tx) {
		tag, err := tx.Exec(fx.ctx, `UPDATE organization_relationships SET status='terminated', status_reason='x', version=2`)
		if err != nil || tag.RowsAffected() != 0 {
			t.Fatalf("a stranger reached %d rows: %v", tag.RowsAffected(), err)
		}
	})
	// The same permissions in the database and in the application.
	for _, relationshipType := range domain.RelationshipTypes() {
		allowed := map[domain.RelationshipCapability]bool{}
		for _, capability := range domain.CapabilitiesForRelationship(relationshipType) {
			allowed[capability] = true
		}
		for _, capability := range append(domain.CapabilitiesForRelationship(domain.RelationshipTypeSalesChannel),
			domain.CapabilitiesForRelationship(domain.RelationshipTypeInstallationPartner)...) {
			withRLSActor(t, fx.admin, rlsOrgC, rlsUserC, func(tx pgx.Tx) {
				_, err := tx.Exec(fx.ctx, insert+`($1, $2, $3, 'invited', $4, 'proposal')`, rlsOrgC, targetFor(relationshipType), string(relationshipType), []string{string(capability)})
				if (err == nil) != allowed[capability] {
					t.Errorf("%s with %s: %v", relationshipType, capability, err)
				}
			})
		}
	}
}

func targetFor(relationshipType domain.RelationshipType) string {
	if relationshipType == domain.RelationshipTypeSalesChannel {
		return rlsOrgB
	}
	return rlsOrgA
}

func TestOrganizationRelationshipProposalRules(t *testing.T) {
	fx := newRelationshipFixture(t)
	proposal := func(organizationID string, relationshipType domain.RelationshipType, slug string) error {
		_, err := fx.service.ProposeRelationship(fx.ctx, application.ProposeRelationshipCommand{
			RelationshipActor: fx.actor(organizationID), Type: relationshipType, CounterpartySlug: slug,
			Capabilities: domain.CapabilitiesForRelationship(relationshipType),
		})
		return err
	}
	// The answer does not tell a workshop that does not exist from one that
	// cannot be linked.
	for name, slug := range map[string]string{"missing": "no-existe", "itself": "rls-a", "a factory as a store": "rls-c"} {
		if err := proposal(rlsOrgA, domain.RelationshipTypeSalesChannel, slug); !errors.Is(err, application.ErrRelationshipCounterpartyNotFound) {
			t.Errorf("%s: %v", name, err)
		}
	}
	fx.exec(t, `UPDATE organizations SET status='suspended', status_reason='x' WHERE id=$1`, rlsOrgB)
	if err := proposal(rlsOrgA, domain.RelationshipTypeSalesChannel, "rls-b"); !errors.Is(err, application.ErrRelationshipCounterpartyNotFound) {
		t.Fatalf("suspended workshop: %v", err)
	}
	fx.exec(t, `UPDATE organizations SET status='active', status_reason=NULL WHERE id=$1`, rlsOrgB)

	// Only a limit the platform set on purpose closes the network.
	limit := func(enabled bool, partners int) {
		fx.exec(t, `UPDATE organization_entitlements SET source='platform_override', sales_network_enabled=$2, max_sales_partners=$3 WHERE organization_id=$1`, rlsOrgA, enabled, partners)
	}
	limit(false, 5)
	if err := proposal(rlsOrgA, domain.RelationshipTypeSalesChannel, "rls-b"); !errors.Is(err, application.ErrSalesNetworkNotAllowed) {
		t.Fatalf("network disabled: %v", err)
	}
	limit(true, 0)
	if err := proposal(rlsOrgA, domain.RelationshipTypeSalesChannel, "rls-b"); !errors.Is(err, application.ErrSalesNetworkNotAllowed) {
		t.Fatalf("no room: %v", err)
	}
	limit(true, 1)
	if err := proposal(rlsOrgA, domain.RelationshipTypeSalesChannel, "rls-b"); err != nil {
		t.Fatalf("within the limit: %v", err)
	}
	// The same link proposed from the other side is not a second one.
	if err := proposal(rlsOrgB, domain.RelationshipTypeManufacturer, "rls-a"); !errors.Is(err, storage.ErrRelationshipExists) {
		t.Fatalf("mirrored proposal: %v", err)
	}
	// Another type is.
	if err := proposal(rlsOrgA, domain.RelationshipTypeInstallationPartner, "rls-b"); err != nil {
		t.Fatalf("installer: %v", err)
	}
	// The factory's limit also applies when the store is the one that proposes.
	if err := proposal(rlsOrgC, domain.RelationshipTypeManufacturer, "rls-a"); err != nil {
		t.Fatalf("second store: %v", err)
	}
	fx.in(t, rlsOrgA, func(ctx context.Context) {
		page, err := fx.store.ListOrganizationRelationships(ctx, storage.RelationshipQuery{Type: domain.RelationshipTypeManufacturer, Limit: 10})
		if err != nil || len(page.Items) != 1 {
			t.Fatalf("incoming = %+v err=%v", page, err)
		}
		if _, err := fx.service.AcceptRelationship(fx.ctx, fx.command(rlsOrgA, &page.Items[0])); !errors.Is(err, application.ErrSalesNetworkNotAllowed) {
			t.Fatalf("accepted past the limit: %v", err)
		}
	})
	// Pages follow each other without repeating.
	fx.in(t, rlsOrgA, func(ctx context.Context) {
		seen, cursor := map[string]bool{}, ""
		for range 4 {
			page, err := fx.store.ListOrganizationRelationships(ctx, storage.RelationshipQuery{Limit: 1, Cursor: cursor})
			if err != nil {
				t.Fatal(err)
			}
			for _, item := range page.Items {
				seen[item.ID] = true
			}
			if cursor = page.NextCursor; cursor == "" {
				break
			}
		}
		if len(seen) != 3 || cursor != "" {
			t.Fatalf("pages gave %d, cursor %q", len(seen), cursor)
		}
	})
}

func TestOrganizationRelationshipConcurrentCommands(t *testing.T) {
	fx := newRelationshipFixture(t)
	race := func(commands ...func() error) (succeeded int, failures []error) {
		results := make(chan error, len(commands))
		start := make(chan struct{})
		for _, command := range commands {
			go func() { <-start; results <- command() }()
		}
		close(start)
		for range commands {
			if err := <-results; err != nil {
				failures = append(failures, err)
			} else {
				succeeded++
			}
		}
		return succeeded, failures
	}
	propose := func(organizationID string, relationshipType domain.RelationshipType, slug string) func() error {
		return func() error {
			_, err := fx.service.ProposeRelationship(fx.ctx, application.ProposeRelationshipCommand{
				RelationshipActor: fx.actor(organizationID), Type: relationshipType, CounterpartySlug: slug,
				Capabilities: []domain.RelationshipCapability{domain.RelationshipManufacturingCreate},
			})
			return err
		}
	}
	for round := range 5 {
		ok, failures := race(propose(rlsOrgA, domain.RelationshipTypeSalesChannel, "rls-b"), propose(rlsOrgB, domain.RelationshipTypeManufacturer, "rls-a"),
			propose(rlsOrgA, domain.RelationshipTypeSalesChannel, "rls-b"))
		if ok != 1 {
			t.Fatalf("round %d: %d proposals won: %v", round, ok, failures)
		}
		for _, err := range failures {
			if !errors.Is(err, storage.ErrRelationshipExists) {
				t.Fatalf("round %d: %v", round, err)
			}
		}
		var current *domain.OrganizationRelationship
		fx.in(t, rlsOrgA, func(ctx context.Context) {
			page, err := fx.store.ListOrganizationRelationships(ctx, storage.RelationshipQuery{Status: domain.RelationshipStatusInvited, Limit: 5})
			if err != nil || len(page.Items) != 1 {
				t.Fatalf("round %d: %+v %v", round, page, err)
			}
			current = &page.Items[0]
		})
		ok, failures = race(
			func() error {
				_, err := fx.service.AcceptRelationship(fx.ctx, fx.command(current.Target.ID, current))
				return err
			},
			func() error {
				_, err := fx.service.TerminateRelationship(fx.ctx, fx.command(current.Source.ID, current))
				return err
			})
		if ok != 1 || !errors.Is(failures[0], storage.ErrVersionConflict) {
			t.Fatalf("round %d: accept and withdraw: %d %v", round, ok, failures)
		}
		fx.exec(t, `UPDATE organization_relationships SET status='terminated', status_reason='x', version=version+1 WHERE status<>'terminated'`)
	}
	var changes, events int
	if err := fx.admin.QueryRow(fx.ctx, `SELECT (SELECT count(*) FROM organization_relationships),
		(SELECT count(*) FROM security_audit_events WHERE event_type LIKE 'relationship_%')`).Scan(&changes, &events); err != nil {
		t.Fatal(err)
	}
	if changes != 5 || events != 5*2*2 { // proposal and answer, in both workshops
		t.Fatalf("relationships=%d events=%d: a losing command left something behind", changes, events)
	}
}

// Losing the audit loses the change.
func TestOrganizationRelationshipAuditFailureRollsBack(t *testing.T) {
	fx := newRelationshipFixture(t)
	fx.exec(t, `CREATE FUNCTION fail_counterparty_audit() RETURNS TRIGGER LANGUAGE plpgsql AS $$
		BEGIN
			IF NEW.organization_id='`+rlsOrgB+`' THEN RAISE EXCEPTION 'injected audit failure'; END IF;
			RETURN NEW;
		END $$`)
	fx.exec(t, `CREATE TRIGGER fail_counterparty_audit BEFORE INSERT ON security_audit_events FOR EACH ROW EXECUTE FUNCTION fail_counterparty_audit()`)
	_, err := fx.service.ProposeRelationship(fx.ctx, application.ProposeRelationshipCommand{
		RelationshipActor: fx.actor(rlsOrgA), Type: domain.RelationshipTypeSalesChannel, CounterpartySlug: "rls-b", Capabilities: withoutCatalogUpdates(),
	})
	var rows int
	if scanErr := fx.admin.QueryRow(fx.ctx, `SELECT (SELECT count(*) FROM organization_relationships) + (SELECT count(*) FROM security_audit_events WHERE event_type LIKE 'relationship_%')`).Scan(&rows); scanErr != nil {
		t.Fatal(scanErr)
	}
	if err == nil || !strings.Contains(err.Error(), "injected audit failure") || rows != 0 {
		t.Fatalf("err=%v rows=%d", err, rows)
	}
}

func TestAuthorizeRelationshipAction(t *testing.T) {
	fx := newRelationshipFixture(t)
	relationship := fx.activate(t)
	// The seller belongs only to B. A platform administrator belongs to A only.
	seller := func() application.RelationshipAction {
		return application.RelationshipAction{RelationshipActor: fx.actor(rlsOrgB), RelationshipID: relationship.ID,
			Capability: domain.RelationshipManufacturingCreate, ResourceOrganizationIDs: []string{rlsOrgB, rlsOrgA}}
	}
	got, err := fx.service.AuthorizeRelationshipAction(fx.ctx, seller())
	if err != nil || got.Manufacturer() != rlsOrgA {
		t.Fatalf("the seller of the store: %+v %v", got, err)
	}
	for _, test := range []struct {
		name   string
		change func(*application.RelationshipAction)
		setup  string
		undo   string
		want   error
	}{
		{name: "unknown relationship", change: func(a *application.RelationshipAction) { a.RelationshipID = rlsOrgC }, want: storage.ErrRelationshipNotFound},
		{name: "a stranger", change: func(a *application.RelationshipAction) { a.RelationshipActor = fx.actor(rlsOrgC) }, want: storage.ErrRelationshipNotFound},
		{name: "the other side", change: func(a *application.RelationshipAction) { a.RelationshipActor = fx.actor(rlsOrgA) }, want: application.ErrRelationshipCapabilityDenied},
		{name: "not agreed", change: func(a *application.RelationshipAction) { a.Capability = domain.RelationshipCatalogReceiveUpdates }, want: application.ErrRelationshipCapabilityDenied},
		{name: "a resource of a third workshop", change: func(a *application.RelationshipAction) { a.ResourceOrganizationIDs = []string{rlsOrgB, rlsOrgC} }, want: application.ErrRelationshipCapabilityDenied},
		{name: "no active organization", change: func(a *application.RelationshipAction) { a.OrganizationID = "" }, want: application.ErrRelationshipActorDenied},
		{name: "a platform administrator who is not a member", change: func(a *application.RelationshipAction) { a.UserID, a.MembershipID = rlsUserA, "" }, want: application.ErrRelationshipActorDenied},
		{name: "a suspended seller", setup: `UPDATE memberships SET status='suspended', suspended_at=NOW(), suspension_reason='x' WHERE id='` + relationshipMemberB + `'`,
			undo: `UPDATE memberships SET status='active', suspended_at=NULL, suspension_reason=NULL WHERE id='` + relationshipMemberB + `'`, want: application.ErrRelationshipActorDenied},
		{name: "a suspended factory", setup: `UPDATE organizations SET status='suspended', status_reason='x' WHERE id='` + rlsOrgA + `'`,
			undo: `UPDATE organizations SET status='active', status_reason=NULL WHERE id='` + rlsOrgA + `'`, want: application.ErrRelationshipNotActive},
		{name: "an expired license", setup: `UPDATE organizations SET license_plan='pro', license_expires_at=NOW() - interval '1 day' WHERE id='` + rlsOrgA + `'`,
			undo: `UPDATE organizations SET license_plan='none', license_expires_at=NULL WHERE id='` + rlsOrgA + `'`, want: application.ErrRelationshipNotActive},
	} {
		t.Run(test.name, func(t *testing.T) {
			if test.setup != "" {
				// Suspending the only administrator is not what is being tested.
				fx.exec(t, `INSERT INTO memberships (organization_id, user_id, roles) VALUES ($1, $2, '{admin}') ON CONFLICT DO NOTHING`, rlsOrgB, rlsUserC)
				fx.exec(t, test.setup)
				defer fx.exec(t, test.undo)
			}
			action := seller()
			if test.change != nil {
				test.change(&action)
			}
			if got, err := fx.service.AuthorizeRelationshipAction(fx.ctx, action); !errors.Is(err, test.want) || got != nil {
				t.Fatalf("got %+v, %v; want %v", got, err, test.want)
			}
		})
	}
	suspended, err := fx.service.SuspendRelationship(fx.ctx, fx.command(rlsOrgA, relationship))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := fx.service.AuthorizeRelationshipAction(fx.ctx, seller()); !errors.Is(err, application.ErrRelationshipNotActive) {
		t.Fatalf("suspended relationship: %v", err)
	}
	if _, err := fx.service.TerminateRelationship(fx.ctx, fx.command(rlsOrgB, suspended)); err != nil {
		t.Fatal(err)
	}
	if _, err := fx.service.AuthorizeRelationshipAction(fx.ctx, seller()); !errors.Is(err, application.ErrRelationshipNotActive) {
		t.Fatalf("terminated relationship: %v", err)
	}
}

// Giving something up is immediate; anything wider waits for the other party and
// rules nothing meanwhile. What was created under earlier terms stays.
func TestRelationshipTerms(t *testing.T) {
	fx := newRelationshipFixture(t)
	relationship := fx.activate(t)
	full := relationship.Capabilities
	fewer := []domain.RelationshipCapability{domain.RelationshipQuoteSubmit, domain.RelationshipQuoteView}
	command := func(organizationID string, capabilities []domain.RelationshipCapability, validTo *time.Time) application.RelationshipCommand {
		cmd := fx.command(organizationID, relationship)
		cmd.Terms = domain.RelationshipTerms{Capabilities: capabilities, ValidTo: validTo}
		return cmd
	}
	must := func(got *domain.OrganizationRelationship, err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		if got.Version != relationship.Version+1 {
			t.Fatalf("version = %d after %d", got.Version, relationship.Version)
		}
		relationship = got
	}
	refused := func(want error) func(*domain.OrganizationRelationship, error) {
		return func(got *domain.OrganizationRelationship, err error) {
			t.Helper()
			if !errors.Is(err, want) || got != nil {
				t.Fatalf("got %+v, %v; want %v", got, err, want)
			}
		}
	}
	canManufacture := func() error {
		_, err := fx.service.AuthorizeRelationshipAction(fx.ctx, application.RelationshipAction{RelationshipActor: fx.actor(rlsOrgB),
			RelationshipID: relationship.ID, Capability: domain.RelationshipManufacturingCreate})
		return err
	}
	past, soon := time.Now().Add(-time.Minute), time.Now().Add(time.Hour).Truncate(time.Microsecond)

	refused(application.ErrInvalidRelationshipCommand)(fx.service.UpdateRelationshipTerms(fx.ctx, command(rlsOrgB, full, nil)))
	refused(application.ErrInvalidRelationshipCommand)(fx.service.UpdateRelationshipTerms(fx.ctx, command(rlsOrgB, nil, nil)))
	refused(application.ErrInvalidRelationshipCommand)(fx.service.UpdateRelationshipTerms(fx.ctx, command(rlsOrgB, full, &past)))
	refused(application.ErrInvalidRelationshipCommand)(fx.service.UpdateRelationshipTerms(fx.ctx, command(rlsOrgB, []domain.RelationshipCapability{domain.RelationshipInstallationAssign}, nil)))
	refused(storage.ErrRelationshipNotFound)(fx.service.UpdateRelationshipTerms(fx.ctx, command(rlsOrgC, fewer, nil)))
	refused(application.ErrRelationshipStatusConflict)(fx.service.AcceptRelationshipTerms(fx.ctx, fx.command(rlsOrgB, relationship)))
	refused(application.ErrRelationshipStatusConflict)(fx.service.DeclineRelationshipTerms(fx.ctx, fx.command(rlsOrgB, relationship)))

	must(fx.service.UpdateRelationshipTerms(fx.ctx, command(rlsOrgA, fewer, &soon)))
	if relationship.TermsVersion != 2 || !slices.Equal(relationship.Capabilities, fewer) || relationship.ValidTo == nil || !relationship.ValidTo.Equal(soon) || relationship.PendingTerms != nil {
		t.Fatalf("narrower terms = %+v", relationship)
	}
	if err := canManufacture(); !errors.Is(err, application.ErrRelationshipCapabilityDenied) {
		t.Fatalf("a removed permission still works: %v", err)
	}

	// B asks for everything back, without an end.
	must(fx.service.UpdateRelationshipTerms(fx.ctx, command(rlsOrgB, full, nil)))
	if pending := relationship.PendingTerms; relationship.TermsVersion != 2 || !slices.Equal(relationship.Capabilities, fewer) ||
		pending == nil || pending.ByOrganizationID != rlsOrgB || !slices.Equal(pending.Capabilities, full) || pending.ValidTo != nil {
		t.Fatalf("wider terms = %+v", relationship)
	}
	if err := canManufacture(); !errors.Is(err, application.ErrRelationshipCapabilityDenied) {
		t.Fatalf("a proposed permission works before the answer: %v", err)
	}
	accept := func(organizationID string, terms int) application.RelationshipCommand {
		cmd := fx.command(organizationID, relationship)
		cmd.TermsVersion = terms
		return cmd
	}
	refused(application.ErrRelationshipStatusConflict)(fx.service.AcceptRelationshipTerms(fx.ctx, accept(rlsOrgB, 3)))
	refused(storage.ErrVersionConflict)(fx.service.AcceptRelationshipTerms(fx.ctx, accept(rlsOrgA, 2)))
	refused(application.ErrRelationshipStatusConflict)(fx.service.UpdateRelationshipTerms(fx.ctx, command(rlsOrgA, fewer[:1], nil)))

	// The runtime role cannot do by hand what the commands refuse.
	set := func(assignments string) string {
		return `UPDATE organization_relationships SET version=version+1, ` + assignments + ` WHERE id='` + relationship.ID + `'`
	}
	const all = `capabilities='{catalog:consume,quote:submit,quote:view,manufacturing_order:create}'`
	for _, test := range []struct{ name, organizationID, sql string }{
		{"accept its own proposal", rlsOrgB, set(`capabilities=pending_capabilities, valid_to=pending_valid_to, terms_version=terms_version+1`)},
		{"accept something else", rlsOrgA, set(all + `, valid_to=NULL, terms_version=terms_version+1`)},
		{"replace the other proposal", rlsOrgA, set(`pending_capabilities='{quote:submit}'`)},
		{"skip the terms version", rlsOrgA, set(`capabilities=pending_capabilities, valid_to=pending_valid_to`)},
		{"terms and state together", rlsOrgA, set(`status='suspended', status_reason='x', pending_capabilities=NULL`)},
		{"extend the period", rlsOrgB, set(`valid_to=NULL, terms_version=terms_version+1`)},
		{"pretend the other proposed", rlsOrgB, set(`pending_by_organization_id='` + rlsOrgA + `'`)},
		{"an unknown permission", rlsOrgB, set(`pending_capabilities='{admin_all_other_org}'`)},
		{"nothing at all", rlsOrgB, set(`status=status`)},
	} {
		withRLSActor(t, fx.app, test.organizationID, fx.actor(test.organizationID).UserID, func(tx pgx.Tx) {
			var pgErr *pgconn.PgError
			if _, err := tx.Exec(fx.ctx, test.sql); !errors.As(err, &pgErr) || (pgErr.Code != "42501" && pgErr.Code != "23514") {
				t.Fatalf("%s: %v", test.name, err)
			}
		})
	}

	must(fx.service.DeclineRelationshipTerms(fx.ctx, fx.command(rlsOrgA, relationship)))
	if relationship.PendingTerms != nil || relationship.TermsVersion != 2 {
		t.Fatalf("declined = %+v", relationship)
	}
	// Its author replaces a proposal and withdraws it.
	must(fx.service.UpdateRelationshipTerms(fx.ctx, command(rlsOrgA, full, &soon)))
	refused(application.ErrInvalidRelationshipCommand)(fx.service.UpdateRelationshipTerms(fx.ctx, command(rlsOrgA, full, &soon)))
	must(fx.service.UpdateRelationshipTerms(fx.ctx, command(rlsOrgA, full, nil)))
	must(fx.service.DeclineRelationshipTerms(fx.ctx, fx.command(rlsOrgA, relationship)))

	// It survives a suspension and rules once accepted, exactly once.
	must(fx.service.UpdateRelationshipTerms(fx.ctx, command(rlsOrgB, full, nil)))
	must(fx.service.SuspendRelationship(fx.ctx, fx.command(rlsOrgA, relationship)))
	refused(application.ErrRelationshipStatusConflict)(fx.service.AcceptRelationshipTerms(fx.ctx, accept(rlsOrgA, 3)))
	must(fx.service.ReactivateRelationship(fx.ctx, fx.command(rlsOrgA, relationship)))
	answers := make(chan error, 3)
	accepting, declining := accept(rlsOrgA, 3), fx.command(rlsOrgA, relationship)
	for _, answer := range []func() error{
		func() error { _, err := fx.service.AcceptRelationshipTerms(fx.ctx, accepting); return err },
		func() error { _, err := fx.service.AcceptRelationshipTerms(fx.ctx, accepting); return err },
		func() error { _, err := fx.service.DeclineRelationshipTerms(fx.ctx, declining); return err },
	} {
		go func() { answers <- answer() }()
	}
	won := 0
	for range 3 {
		if err := <-answers; err == nil {
			won++
		} else if !errors.Is(err, storage.ErrVersionConflict) {
			t.Fatal(err)
		}
	}
	if won != 1 {
		t.Fatalf("%d answers won", won)
	}
	read := func() {
		fx.in(t, rlsOrgB, func(ctx context.Context) {
			got, err := fx.store.GetOrganizationRelationship(ctx, relationship.ID)
			if err != nil {
				t.Fatal(err)
			}
			relationship = got
		})
	}
	read()
	if relationship.TermsVersion == 2 { // the refusal arrived first
		must(fx.service.UpdateRelationshipTerms(fx.ctx, command(rlsOrgB, full, nil)))
		must(fx.service.AcceptRelationshipTerms(fx.ctx, accept(rlsOrgA, 3)))
	}
	if relationship.TermsVersion != 3 || !slices.Equal(relationship.Capabilities, full) || relationship.ValidTo != nil || relationship.PendingTerms != nil {
		t.Fatalf("accepted = %+v", relationship)
	}
	if err := canManufacture(); err != nil {
		t.Fatal(err)
	}

	// Both workshops read what changed.
	var previous, current string
	for _, organizationID := range []string{rlsOrgA, rlsOrgB} {
		if err := fx.admin.QueryRow(fx.ctx, `SELECT details->>'previous_capabilities', details->>'capabilities' FROM security_audit_events
			WHERE organization_id=$1 AND event_type='relationship_policy_updated' AND details->>'terms_version'='2'`, organizationID).Scan(&previous, &current); err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(previous, "manufacturing_order:create") || strings.Contains(current, "manufacturing_order:create") {
			t.Fatalf("audit %s -> %s", previous, current)
		}
	}

	// A period that ended is extended by both; terminating drops the proposal.
	must(fx.service.UpdateRelationshipTerms(fx.ctx, command(rlsOrgA, full, &soon)))
	fx.exec(t, `ALTER TABLE organization_relationships DISABLE TRIGGER guard_organization_relationship`)
	fx.exec(t, `UPDATE organization_relationships SET valid_from=NOW()-interval '2 days', valid_to=NOW()-interval '1 day'`)
	fx.exec(t, `ALTER TABLE organization_relationships ENABLE TRIGGER guard_organization_relationship`)
	read()
	if err := canManufacture(); !errors.Is(err, application.ErrRelationshipNotActive) {
		t.Fatalf("an ended period works: %v", err)
	}
	must(fx.service.UpdateRelationshipTerms(fx.ctx, command(rlsOrgB, full, nil)))
	must(fx.service.AcceptRelationshipTerms(fx.ctx, accept(rlsOrgA, relationship.TermsVersion+1)))
	if err := canManufacture(); err != nil {
		t.Fatal(err)
	}
	must(fx.service.UpdateRelationshipTerms(fx.ctx, command(rlsOrgB, domain.CapabilitiesForRelationship(relationship.Type), nil)))
	must(fx.service.TerminateRelationship(fx.ctx, fx.command(rlsOrgB, relationship)))
	if relationship.PendingTerms != nil || len(relationship.ActionsFor(rlsOrgA)) != 0 {
		t.Fatalf("terminated = %+v", relationship)
	}
}

// The network of a factory and what keeps it from closing come from the
// relationship, not from the parent link.
func TestFactoryNetworkComesFromTheRelationship(t *testing.T) {
	fx := newRelationshipFixture(t)
	connected := func() (names []string) {
		fx.in(t, rlsOrgA, func(ctx context.Context) {
			list, err := fx.store.ListConnectedOrganizations(ctx, rlsOrgA)
			if err != nil {
				t.Fatal(err)
			}
			for _, organization := range list {
				names = append(names, organization.ID)
			}
		})
		return names
	}
	blocking := func() int {
		preview, err := (&storage.PostgresStore{Pool: fx.admin}).GetOrganizationOffboardingPreview(fx.ctx, rlsOrgA)
		if err != nil {
			t.Fatal(err)
		}
		return preview.ActiveChildOrganizationCount
	}
	fx.exec(t, `UPDATE organizations SET parent_organization_id=$1 WHERE id=$2`, rlsOrgA, rlsOrgB)
	if len(connected()) != 0 || blocking() != 0 {
		t.Fatalf("the parent link alone connects: %v %d", connected(), blocking())
	}
	// An independent workshop does not open its data nor keep the factory open.
	independent := fx.activate(t)
	if len(connected()) != 0 || blocking() != 0 {
		t.Fatalf("independent: %v %d", connected(), blocking())
	}
	if _, err := fx.service.TerminateRelationship(fx.ctx, fx.command(rlsOrgA, independent)); err != nil {
		t.Fatal(err)
	}
	fx.exec(t, `INSERT INTO organization_relationships (source_organization_id, target_organization_id, type, status, capabilities, origin)
		VALUES ($1, $2, 'sales_channel', 'active', '{quote:submit}', 'provisioning')`, rlsOrgA, rlsOrgB)
	if got := connected(); !slices.Equal(got, []string{rlsOrgB}) || blocking() != 1 {
		t.Fatalf("created store: %v %d", got, blocking())
	}
	fx.exec(t, `UPDATE organization_relationships SET status='terminated', status_reason='x', version=version+1 WHERE status='active'`)
	if len(connected()) != 0 || blocking() != 0 {
		t.Fatalf("after the end: %v %d", connected(), blocking())
	}
}

func TestRelationshipTermsMigration(t *testing.T) {
	pool := multiOrgFreshMigrationDB(t)
	ctx := context.Background()
	identityApplyThrough(t, pool, 217)
	exec := func(sql string, args ...any) error {
		_, err := pool.Exec(ctx, sql, args...)
		return err
	}
	const factory, store = "a0000000-0000-0000-0000-000000000001", "a0000000-0000-0000-0000-000000000002"
	for _, sql := range []string{
		`INSERT INTO organizations (id, name, slug, type, status) VALUES ('` + factory + `', 'F', 'f', 'factory', 'provisioning'), ('` + store + `', 'S', 's', 'store', 'provisioning')`,
		`INSERT INTO organization_relationships (source_organization_id, target_organization_id, type, status, capabilities, origin) VALUES ('` + factory + `', '` + store + `', 'sales_channel', 'invited', '{quote:submit}', 'proposal')`,
	} {
		if err := exec(sql); err != nil {
			t.Fatal(err)
		}
	}
	read := func() (out string) {
		if err := pool.QueryRow(ctx, `SELECT concat_ws('|', status, capabilities, terms_version, version) FROM organization_relationships`).Scan(&out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	definitions := func() (out string) {
		if err := pool.QueryRow(ctx, `SELECT string_agg(pg_get_functiondef(oid), '' ORDER BY proname) FROM pg_proc WHERE proname IN ('guard_organization_relationship', 'command_lock_child_organizations')`).Scan(&out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	up, down := "000218_relationship_terms.up.sql", "000218_relationship_terms.down.sql"
	before, functions := read(), definitions()
	applyMigrationFile(t, pool, up)
	applyMigrationFile(t, pool, down)
	if read() != before || definitions() != functions {
		t.Fatalf("the way back changed something: %s, was %s\n%s", read(), before, definitions())
	}
	applyMigrationFile(t, pool, up)
	if read() != before {
		t.Fatalf("the relationship changed: %s, was %s", read(), before)
	}
	if err := exec(`ALTER TABLE organization_relationships DISABLE TRIGGER guard_organization_relationship`); err != nil {
		t.Fatal(err)
	}
	if err := exec(`UPDATE organization_relationships SET terms_version=2`); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile("../../db/migration/" + down)
	if err != nil {
		t.Fatal(err)
	}
	if err := exec(string(raw)); err == nil || !strings.Contains(err.Error(), "cannot roll back 000218") {
		t.Fatalf("rolled back over facts: %v", err)
	}
}

// The relationship decides which factory manufactures, also for direct SQL of
// the application's role.
func TestProjectManufacturerComesFromTheRelationship(t *testing.T) {
	fx := newRelationshipFixture(t)
	// The seller also administers the third workshop: that does not connect it.
	fx.exec(t, `INSERT INTO memberships (organization_id, user_id, roles) VALUES ($1, $2, '{admin}')`, rlsOrgC, rlsUserB)
	resolve := func(factoryID string) (got *domain.OrganizationRelationship, err error) {
		fx.in(t, rlsOrgB, func(ctx context.Context) {
			got, err = fx.service.ResolveManufacturer(ctx, fx.actor(rlsOrgB), factoryID)
		})
		return got, err
	}
	if _, err := resolve(""); !errors.Is(err, application.ErrFactoryNotAuthorized) {
		t.Fatalf("without relationships: %v", err)
	}
	relationship := fx.activate(t)
	for _, factoryID := range []string{"", rlsOrgA} {
		if got, err := resolve(factoryID); err != nil || got.ID != relationship.ID {
			t.Fatalf("factory %q: %+v %v", factoryID, got, err)
		}
	}
	if _, err := resolve(rlsOrgC); !errors.Is(err, application.ErrFactoryNotAuthorized) {
		t.Fatalf("a factory without a relationship: %v", err)
	}

	create := func(factoryID, relationshipID string) (string, error) {
		project := &domain.Project{Name: "Obra", CustomerID: "30000000-0000-0000-0000-00000000000b", Currency: "MXN", MarginFactor: 1.3, Status: domain.StatusDraft,
			OwnerUserID: rlsUserB, CreatedBy: rlsUserB, ManufacturingOrganizationID: factoryID, ManufacturingRelationshipID: relationshipID}
		actor := fx.actor(rlsOrgB)
		err := fx.store.WithinTenantTx(fx.ctx, storage.TenantActor{UserID: actor.UserID, OrganizationID: rlsOrgB, MembershipID: actor.MembershipID},
			func(ctx context.Context) error { return fx.store.CreateProject(ctx, project) })
		return project.ID, err
	}
	projectID, err := create(rlsOrgA, relationship.ID)
	if err != nil {
		t.Fatal(err)
	}
	read := func() string {
		var out string
		if err := fx.admin.QueryRow(fx.ctx, `SELECT row_to_json(p)::text FROM projects p WHERE id=$1 AND manufacturing_organization_id=$2 AND manufacturing_relationship_id=$3`,
			projectID, rlsOrgA, relationship.ID).Scan(&out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	created := read()
	for name, pair := range map[string][2]string{
		"no relationship":         {rlsOrgA, ""},
		"of another factory":      {rlsOrgC, relationship.ID},
		"unknown relationship":    {rlsOrgA, rlsOrgC},
		"without the third party": {rlsOrgC, ""},
	} {
		if _, err := create(pair[0], pair[1]); !errors.Is(err, storage.ErrProjectManufacturerDenied) {
			t.Fatalf("%s: %v", name, err)
		}
	}
	if _, err := create(rlsOrgB, relationship.ID); err == nil {
		t.Fatal("a relationship with itself was recorded")
	}
	// Its own work does not need one.
	if _, err := create("", ""); err != nil {
		t.Fatal(err)
	}
	// A suspension in progress and a new project never cross.
	for round := range 5 {
		start := make(chan struct{})
		type outcome struct {
			id  string
			err error
		}
		done := make(chan outcome, 1)
		go func() { <-start; id, err := create(rlsOrgA, relationship.ID); done <- outcome{id, err} }()
		close(start)
		suspended, err := fx.service.SuspendRelationship(fx.ctx, fx.command(rlsOrgA, relationship))
		if err != nil {
			t.Fatalf("round %d: %v", round, err)
		}
		if got := <-done; got.err != nil && !errors.Is(got.err, storage.ErrProjectManufacturerDenied) {
			t.Fatalf("round %d: %v", round, got.err)
		}
		if _, err := create(rlsOrgA, relationship.ID); !errors.Is(err, storage.ErrProjectManufacturerDenied) {
			t.Fatalf("round %d: created under a suspended relationship: %v", round, err)
		}
		if _, err := resolve(rlsOrgA); !errors.Is(err, application.ErrFactoryNotAuthorized) {
			t.Fatalf("round %d: %v", round, err)
		}
		if relationship, err = fx.service.ReactivateRelationship(fx.ctx, fx.command(rlsOrgA, suspended)); err != nil {
			t.Fatal(err)
		}
	}
	terminate := fx.command(rlsOrgB, relationship)
	fx.in(t, rlsOrgB, func(ctx context.Context) {
		current, err := fx.store.GetOrganizationRelationship(ctx, relationship.ID)
		if err != nil {
			t.Fatal(err)
		}
		terminate.OpenWorkCount = current.OpenWorkCount
	})
	if _, err := fx.service.TerminateRelationship(fx.ctx, terminate); err != nil {
		t.Fatal(err)
	}
	if _, err := create(rlsOrgA, relationship.ID); !errors.Is(err, storage.ErrProjectManufacturerDenied) {
		t.Fatalf("created under a terminated relationship: %v", err)
	}
	if after := read(); after != created {
		t.Fatalf("ending the relationship changed the project:\n%s\n%s", created, after)
	}
}

func TestProjectManufacturingRelationshipMigration(t *testing.T) {
	pool := multiOrgFreshMigrationDB(t)
	ctx := context.Background()
	identityApplyThrough(t, pool, 216)
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	const factory, store = "a0000000-0000-0000-0000-000000000001", "a0000000-0000-0000-0000-000000000002"
	exec(`INSERT INTO organizations (id, name, slug, type, status) VALUES ($1, 'F', 'f', 'factory', 'provisioning'), ($2, 'S', 's', 'store', 'provisioning')`, factory, store)
	exec(`INSERT INTO customers (id, name, organization_id) VALUES ($1, 'Cliente', $1)`, store)
	exec(`INSERT INTO projects (id, name, customer_id, status, organization_id, sales_organization_id, manufacturing_organization_id) VALUES ($1, 'Obra', $1, 'draft', $1, $1, $2)`, store, factory)
	up, down := "000217_project_manufacturing_relationship.up.sql", "000217_project_manufacturing_relationship.down.sql"
	applyMigrationFile(t, pool, up)
	var kept bool
	if err := pool.QueryRow(ctx, `SELECT manufacturing_organization_id=$1 AND manufacturing_relationship_id IS NULL FROM projects`, factory).Scan(&kept); err != nil || !kept {
		t.Fatalf("the shared project changed: %v %v", kept, err)
	}
	applyMigrationFile(t, pool, down)
	applyMigrationFile(t, pool, up)
	exec(`INSERT INTO organization_relationships (id, source_organization_id, target_organization_id, type, status, capabilities, origin) VALUES ($1, $1, $2, 'sales_channel', 'invited', '{manufacturing_order:create}', 'proposal')`, factory, store)
	exec(`UPDATE projects SET manufacturing_relationship_id=$1`, factory)
	raw, err := os.ReadFile("../../db/migration/" + down)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, string(raw)); err == nil || !strings.Contains(err.Error(), "cannot roll back 000217") {
		t.Fatalf("rolled back over facts: %v", err)
	}
}

func TestOrganizationRelationshipMigrationKeepsOnlyValidParentLinks(t *testing.T) {
	pool := multiOrgFreshMigrationDB(t)
	ctx := context.Background()
	identityApplyThrough(t, pool, 215)
	organization := func(n int) string { return fmt.Sprintf("a0000000-0000-0000-0000-%012d", n) }
	for _, row := range []struct {
		id, parent           int
		kind, status, reason string
	}{
		{1, 0, "factory", "active", ""},
		{2, 1, "store", "active", ""},
		{3, 1, "dealer", "active", ""},
		{4, 1, "store", "suspended", "x"},
		{5, 1, "factory", "active", ""},    // a factory under another one
		{6, 2, "store", "active", ""},      // a store under a store
		{7, 1, "store", "terminated", "x"}, // closed
		{8, 0, "store", "active", ""},      // nobody connected it
		{9, 0, "store", "active", ""},      // half of a cycle
		{10, 9, "store", "active", ""},
	} {
		if _, err := pool.Exec(ctx, `INSERT INTO organizations (id, name, slug, type, status, status_reason, parent_organization_id)
			VALUES ($1, $2, $2, $3, 'provisioning', NULL, $4)`, organization(row.id), fmt.Sprintf("org-%d", row.id), row.kind, nullableOrganization(row.parent, organization)); err != nil {
			t.Fatal(err)
		}
		if row.status != "provisioning" {
			// The history of the states is not under test.
			if err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
				if _, err := tx.Exec(ctx, `SET LOCAL session_replication_role = replica`); err != nil {
					return err
				}
				_, err := tx.Exec(ctx, `UPDATE organizations SET status=$2, status_reason=NULLIF($3, ''),
					suspended_at=CASE WHEN $2='suspended' THEN NOW() END,
					offboarding_started_at=CASE WHEN $2='terminated' THEN NOW() END,
					terminated_at=CASE WHEN $2='terminated' THEN NOW() END
					WHERE id=$1`, organization(row.id), row.status, row.reason)
				return err
			}); err != nil {
				t.Fatal(err)
			}
		}
	}
	if _, err := pool.Exec(ctx, `UPDATE organizations SET parent_organization_id=$1 WHERE id=$2`, organization(10), organization(9)); err != nil {
		t.Fatal(err)
	}
	parents := func() string {
		var out string
		if err := pool.QueryRow(ctx, `SELECT string_agg(name || '<' || COALESCE(parent_organization_id::text, '-'), ',' ORDER BY id) FROM organizations`).Scan(&out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	before := parents()

	verify := func() {
		t.Helper()
		var targets, problems string
		var events int
		if err := pool.QueryRow(ctx, `
			SELECT (SELECT string_agg(target.name || ':' || r.status || ':' || r.type, ',' ORDER BY target.id)
			          FROM organization_relationships r JOIN organizations target ON target.id=r.target_organization_id
			         WHERE r.source_organization_id=$1 AND r.origin='parent_backfill' AND r.capabilities=$2),
			       (SELECT string_agg(child.name || ':' || organization_parent_link_problem(child, parent), ',' ORDER BY child.id)
			          FROM organizations child JOIN organizations parent ON parent.id=child.parent_organization_id
			         WHERE organization_parent_link_problem(child, parent) IS NOT NULL),
			       (SELECT count(*) FROM security_audit_events WHERE event_type='relationship_activated')`,
			organization(1), connectedStoreCapabilities()).Scan(&targets, &problems, &events); err != nil {
			t.Fatal(err)
		}
		if targets != "org-2:active:sales_channel,org-3:active:sales_channel,org-4:active:sales_channel" {
			t.Fatalf("migrated = %s", targets)
		}
		if problems != "org-5:child_is_not_a_store,org-6:parent_is_not_a_factory,org-7:child_is_closed,org-9:parent_is_not_a_factory,org-10:parent_is_not_a_factory" {
			t.Fatalf("reported = %s", problems)
		}
		if events == 0 || events%6 != 0 {
			t.Fatalf("audit events = %d", events)
		}
		if after := parents(); after != before {
			t.Fatalf("parent links changed: %s", after)
		}
	}
	applyMigrationFile(t, pool, "000216_organization_relationships.up.sql")
	verify()
	applyMigrationFile(t, pool, "000216_organization_relationships.down.sql")
	applyMigrationFile(t, pool, "000216_organization_relationships.up.sql")
	verify()

	// Once a workshop has acted, going back would lose it.
	if _, err := pool.Exec(ctx, `UPDATE organization_relationships SET status='terminated', status_reason='x', version=2 WHERE target_organization_id=$1`, organization(2)); err != nil {
		t.Fatal(err)
	}
	down, err := os.ReadFile("../../db/migration/000216_organization_relationships.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, string(down)); err == nil || !strings.Contains(err.Error(), "cannot roll back 000216") {
		t.Fatalf("rolled back over facts: %v", err)
	}
}

func nullableOrganization(n int, organization func(int) string) *string {
	if n == 0 {
		return nil
	}
	id := organization(n)
	return &id
}

// withoutCatalogUpdates is what the stores connected before #454 were granted.
func withoutCatalogUpdates() []domain.RelationshipCapability {
	return slices.DeleteFunc(domain.ConnectedStoreCapabilities(), func(capability domain.RelationshipCapability) bool {
		return capability == domain.RelationshipCatalogReceiveUpdates
	})
}

func connectedStoreCapabilities() []string {
	out := []string{}
	for _, capability := range withoutCatalogUpdates() {
		out = append(out, string(capability))
	}
	return out
}
