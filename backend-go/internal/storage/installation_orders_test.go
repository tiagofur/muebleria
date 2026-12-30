package storage_test

import (
	"context"
	"errors"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/tiagofur/muebles-backend/internal/application"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// Qué taller instala una obra (#457), con PostgreSQL real y el rol de la
// aplicación. C vende, A fabrica y B instala desde afuera de la obra.

type installationOrderFixture struct {
	*manufacturingOrderFixture
	installations *application.InstallationOrderService
	partnership   *domain.OrganizationRelationship
}

func newInstallationOrderFixture(t *testing.T) *installationOrderFixture {
	t.Helper()
	fx := &installationOrderFixture{manufacturingOrderFixture: newManufacturingOrderFixture(t)}
	fx.installations = application.NewInstallationOrderService(fx.store)
	fx.partnership = fx.partner(t, rlsOrgC, rlsOrgB, "rls-b")
	return fx
}

func (fx *installationOrderFixture) partner(t *testing.T, from, to, slug string) *domain.OrganizationRelationship {
	t.Helper()
	invited, err := fx.service.ProposeRelationship(fx.ctx, application.ProposeRelationshipCommand{RelationshipActor: fx.actor(from),
		Type: domain.RelationshipTypeInstallationPartner, CounterpartySlug: slug,
		Capabilities: []domain.RelationshipCapability{"installation_order:assign", "installation_order:execute"}})
	fx.must(t, err)
	active, err := fx.service.AcceptRelationship(fx.ctx, fx.relationshipFixture.command(to, invited))
	fx.must(t, err)
	return active
}

func (fx *installationOrderFixture) as(organizationID string, roles []domain.UserRole) application.InstallationOrderActor {
	return application.InstallationOrderActor{RelationshipActor: fx.actor(organizationID), Roles: roles}
}

// ready leaves the furniture ordered and accepted by the factory.
func (fx *installationOrderFixture) ready(t *testing.T) *domain.ManufacturingOrder {
	t.Helper()
	order := fx.mustMove(t, fx.mustSend(t), domain.ManufacturingOrderStartReview, "")
	return fx.mustMove(t, order, domain.ManufacturingOrderAccept, "")
}

func (fx *installationOrderFixture) create(installer domain.InstallationInstaller, relationshipID string) (*domain.InstallationOrder, error) {
	return fx.installations.Create(fx.ctx, fx.as(rlsOrgC, runs), storage.InstallationOrderCreateCommand{ProjectID: fx.projectID,
		Installer: installer, RelationshipID: relationshipID, InstallationOrderPlanInput: storage.InstallationOrderPlanInput{ServiceScope: "  Cocina  "}})
}

func (fx *installationOrderFixture) mustCreate(t *testing.T, installer domain.InstallationInstaller, relationshipID string) *domain.InstallationOrder {
	t.Helper()
	out, err := fx.create(installer, relationshipID)
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	return out
}

func (fx *installationOrderFixture) step(organizationID string, order *domain.InstallationOrder, cmd storage.InstallationOrderMoveCommand) (*domain.InstallationOrder, error) {
	cmd.OrderID = order.ID
	if cmd.ExpectedVersion == 0 {
		cmd.ExpectedVersion = order.Version
	}
	return fx.installations.Move(fx.ctx, fx.as(organizationID, runs), cmd)
}

func (fx *installationOrderFixture) mustStep(t *testing.T, organizationID string, order *domain.InstallationOrder, cmd storage.InstallationOrderMoveCommand) *domain.InstallationOrder {
	t.Helper()
	out, err := fx.step(organizationID, order, cmd)
	if err != nil {
		t.Fatalf("%s: %v", cmd.Action, err)
	}
	return out
}

func (fx *installationOrderFixture) read(organizationID, id string) (*domain.InstallationOrder, error) {
	return fx.installations.Get(fx.ctx, fx.as(organizationID, runs), id)
}

func TestInstallationOrderByAPartner(t *testing.T) {
	fx := newInstallationOrderFixture(t)
	if _, err := fx.create(domain.InstallationByPartner, fx.partnership.ID); !errors.Is(err, domain.ErrInstallationOrderNotReady) {
		t.Fatalf("installed what no factory accepted: %v", err)
	}
	made := fx.ready(t)
	order := fx.mustCreate(t, domain.InstallationByPartner, fx.partnership.ID)
	if order.Status != domain.InstallationOrderAssigned || order.Installer == nil || order.Installer.ID != rlsOrgB || order.ManufacturingOrderID != made.ID ||
		order.ServiceScope != "Cocina" || len(order.Events) != 1 {
		t.Fatalf("created = %+v", order)
	}
	theirs, err := fx.read(rlsOrgB, order.ID)
	fx.must(t, err)
	if theirs.Manufacturer != nil || theirs.ManufacturingOrderID != "" || theirs.Seller.Name == "" || theirs.ProjectName == "" ||
		!slices.Equal(theirs.ActionsFor(rlsOrgB, runs), []domain.InstallationOrderAction{domain.InstallationOrderAccept, domain.InstallationOrderDecline}) {
		t.Fatalf("the installer reads %+v", theirs)
	}
	factory, err := fx.read(rlsOrgA, order.ID)
	fx.must(t, err)
	if factory.RelationshipID != "" || factory.Installer.ID != rlsOrgB || len(factory.ActionsFor(rlsOrgA, runs)) != 0 {
		t.Fatalf("the factory reads %+v", factory)
	}
	// The assignment opens nothing else of the project.
	fx.in(t, rlsOrgB, func(ctx context.Context) {
		if _, err := fx.store.GetManufacturingOrder(ctx, made.ID); !errors.Is(err, domain.ErrManufacturingOrderNotFound) {
			t.Errorf("the installer reads the order of the factory: %v", err)
		}
	})
	withRLSActor(t, fx.app, rlsOrgB, rlsUserB, func(tx pgx.Tx) {
		var n int
		fx.must(t, tx.QueryRow(fx.ctx, `SELECT (SELECT count(*) FROM projects WHERE id=$1) + (SELECT count(*) FROM quote_revisions WHERE project_id=$1)`, fx.projectID).Scan(&n))
		if n != 0 {
			t.Errorf("the installer reads %d rows of the project", n)
		}
	})

	from, to := time.Date(2027, 4, 1, 0, 0, 0, 0, time.UTC), time.Date(2027, 4, 3, 0, 0, 0, 0, time.UTC)
	order = fx.mustStep(t, rlsOrgB, order, storage.InstallationOrderMoveCommand{Action: domain.InstallationOrderAccept})
	order = fx.mustStep(t, rlsOrgC, order, storage.InstallationOrderMoveCommand{Action: domain.InstallationOrderPlan,
		InstallationOrderPlanInput: storage.InstallationOrderPlanInput{ServiceScope: "Cocina y baño", ScheduledFrom: &from, ScheduledTo: &to}})
	if order.Status != domain.InstallationOrderAccepted || order.Version != 3 || order.ScheduledTo == nil || !order.ScheduledTo.Equal(to) {
		t.Fatalf("planned = %+v", order)
	}
	// It gives the work back, and from here on it reads nothing.
	left := fx.mustStep(t, rlsOrgB, order, storage.InstallationOrderMoveCommand{Action: domain.InstallationOrderDecline, Note: "Sin gente"})
	if left.Status != domain.InstallationOrderPlanning || left.Version != 4 || left.Installer != nil || len(left.Events) != 0 {
		t.Fatalf("declined = %+v", left)
	}
	if _, err := fx.read(rlsOrgB, order.ID); !errors.Is(err, domain.ErrInstallationOrderNotFound) {
		t.Errorf("who gave the work back still reads it: %v", err)
	}
	order, err = fx.read(rlsOrgC, order.ID)
	fx.must(t, err)
	if last := order.Events[len(order.Events)-1]; order.Status != domain.InstallationOrderPlanning || last.Note != "Sin gente" {
		t.Fatalf("the store reads %+v", order)
	}
	// Who decides does not wait for itself.
	order = fx.mustStep(t, rlsOrgC, order, storage.InstallationOrderMoveCommand{Action: domain.InstallationOrderAssign, Installer: domain.InstallationBySeller})
	if order.Status != domain.InstallationOrderAccepted || order.Installer.ID != rlsOrgC || order.RelationshipID != "" {
		t.Fatalf("by the seller = %+v", order)
	}
	for event, workshops := range map[string]int{"created": 3, "accepted": 3, "planned": 3, "declined": 3, "assigned": 2} {
		if n := fx.count(t, `SELECT count(DISTINCT organization_id) FROM security_audit_events WHERE event_type='installation_order_' || $1`, event); n != workshops {
			t.Errorf("%s is in %d workshops, want %d", event, n, workshops)
		}
	}
	if fx.count(t, `SELECT count(*) FROM security_audit_events WHERE event_type LIKE 'installation_order_%' AND (details ? 'undeclared_fields' OR details->>'acting_organization' = '')`) != 0 {
		t.Error("undeclared or empty details")
	}
}

func TestInstallationOrderReassignment(t *testing.T) {
	fx := newInstallationOrderFixture(t)
	fx.ready(t)
	order := fx.mustCreate(t, domain.InstallationByPartner, fx.partnership.ID)
	order = fx.mustStep(t, rlsOrgB, order, storage.InstallationOrderMoveCommand{Action: domain.InstallationOrderAccept})
	toFactory := storage.InstallationOrderMoveCommand{Action: domain.InstallationOrderAssign, Installer: domain.InstallationByManufacturer, Note: "Va la fábrica"}
	mute := toFactory
	mute.Note = " "
	if _, err := fx.step(rlsOrgC, order, mute); !errors.Is(err, domain.ErrInvalidInstallationOrder) {
		t.Errorf("reassigned without a reason: %v", err)
	}
	for _, status := range []string{"scheduled", "in_progress"} {
		fx.exec(t, `UPDATE projects SET installation = jsonb_build_object('visits', jsonb_build_array(jsonb_build_object('id', 'v1', 'status', $2::text))) WHERE id=$1`, fx.projectID, status)
		for _, cmd := range []storage.InstallationOrderMoveCommand{toFactory, {Action: domain.InstallationOrderCancel, Note: "x"}} {
			if _, err := fx.step(rlsOrgC, order, cmd); !errors.Is(err, domain.ErrInstallationOrderOpenVisits) {
				t.Errorf("%s with a visit %s: %v", cmd.Action, status, err)
			}
		}
		if _, err := fx.step(rlsOrgB, order, storage.InstallationOrderMoveCommand{Action: domain.InstallationOrderDecline, Note: "x"}); !errors.Is(err, domain.ErrInstallationOrderOpenVisits) {
			t.Errorf("declined with a visit %s: %v", status, err)
		}
	}
	const done = `{"visits": [{"id": "v1", "status": "completed", "installer": "Ana"}]}`
	fx.exec(t, `UPDATE projects SET installation = $2::jsonb WHERE id=$1`, fx.projectID, done)
	moved := fx.mustStep(t, rlsOrgC, order, toFactory)
	if moved.Status != domain.InstallationOrderAssigned || moved.Installer.ID != rlsOrgA || moved.RelationshipID != fx.subscription.Relationship.ID || len(moved.Events) != 3 {
		t.Fatalf("reassigned = %+v", moved)
	}
	if fx.count(t, `SELECT count(*) FROM projects WHERE id=$1 AND installation = $2::jsonb`, fx.projectID, done) != 1 {
		t.Error("the reassignment touched the work done")
	}
	if _, err := fx.read(rlsOrgB, order.ID); !errors.Is(err, domain.ErrInstallationOrderNotFound) {
		t.Errorf("the previous installer still reads: %v", err)
	}
	// It learns that the work was taken away, and neither to whom nor why.
	if fx.count(t, `SELECT count(*) FROM security_audit_events WHERE organization_id=$1 AND event_type='installation_order_withdrawn' AND NOT details ?| '{installer_organization,installer_organization_id,reason}'`, rlsOrgB) != 1 ||
		fx.count(t, `SELECT count(*) FROM security_audit_events WHERE organization_id=$1 AND event_type='installation_order_assigned'`, rlsOrgB) != 0 {
		t.Error("the trail of the previous installer")
	}
	// The factory commits; then the partner comes back and reads only its own.
	moved = fx.mustStep(t, rlsOrgA, moved, storage.InstallationOrderMoveCommand{Action: domain.InstallationOrderAccept})
	moved = fx.mustStep(t, rlsOrgC, moved, storage.InstallationOrderMoveCommand{Action: domain.InstallationOrderAssign, Installer: domain.InstallationByPartner,
		RelationshipID: fx.partnership.ID, Note: "La fábrica no llega"})
	back, err := fx.read(rlsOrgB, moved.ID)
	fx.must(t, err)
	for _, event := range back.Events {
		if event.Note == "La fábrica no llega" || event.Version == 3 || event.Version == 4 {
			t.Errorf("the installer reads the step of another: %+v", event)
		}
	}
	// A closed installation is not given to anybody.
	fx.exec(t, `UPDATE projects SET installation = '{"visits": [], "closeout": {"closed_at": "2026-12-30T00:00:00Z"}}' WHERE id=$1`, fx.projectID)
	if _, err := fx.step(rlsOrgC, moved, toFactory); !errors.Is(err, domain.ErrInstallationOrderStatusConflict) {
		t.Errorf("reassigned a closed installation: %v", err)
	}
}

func TestInstallationOrderRefusals(t *testing.T) {
	fx := newInstallationOrderFixture(t)
	fx.ready(t)
	// A partner of the factory is not a partner of the store.
	other := fx.partner(t, rlsOrgA, rlsOrgB, "rls-b")
	for name, id := range map[string]string{"of the factory": other.ID, "commercial": fx.subscription.Relationship.ID, "unknown": rlsOrgB} {
		if _, err := fx.create(domain.InstallationByPartner, id); !errors.Is(err, domain.ErrInstallationOrderInstaller) {
			t.Errorf("a partnership %s: %v", name, err)
		}
	}
	for _, cmd := range []storage.InstallationOrderCreateCommand{{Installer: "x"}, {Installer: domain.InstallationByPartner}, {Installer: domain.InstallationBySeller, RelationshipID: fx.partnership.ID},
		{Installer: domain.InstallationBySeller, Note: strings.Repeat("a", 1001)},
		{Installer: domain.InstallationBySeller, InstallationOrderPlanInput: storage.InstallationOrderPlanInput{ScheduledTo: &fx.day}}} {
		cmd.ProjectID = fx.projectID
		if _, err := fx.installations.Create(fx.ctx, fx.as(rlsOrgC, runs), cmd); !errors.Is(err, domain.ErrInvalidInstallationOrder) {
			t.Errorf("%+v: %v", cmd, err)
		}
	}
	for organization, want := range map[string]error{rlsOrgA: domain.ErrInstallationOrderNotFound, rlsOrgB: domain.ErrInstallationOrderNotFound} {
		_, err := fx.installations.Create(fx.ctx, fx.as(organization, runs), storage.InstallationOrderCreateCommand{ProjectID: fx.projectID, Installer: domain.InstallationBySeller})
		if !errors.Is(err, want) {
			t.Errorf("%s assigned a project it does not sell: %v", organization, err)
		}
	}
	if _, err := fx.installations.Create(fx.ctx, fx.as(rlsOrgC, []domain.UserRole{domain.RoleProduccion}), storage.InstallationOrderCreateCommand{ProjectID: fx.projectID, Installer: domain.InstallationBySeller}); !errors.Is(err, domain.ErrInstallationOrderDenied) {
		t.Errorf("the floor assigned: %v", err)
	}

	order := fx.mustCreate(t, domain.InstallationByPartner, fx.partnership.ID)
	accept := storage.InstallationOrderMoveCommand{Action: domain.InstallationOrderAccept}
	for organization, want := range map[string]error{rlsOrgA: domain.ErrInstallationOrderDenied, rlsOrgC: domain.ErrInstallationOrderDenied} {
		if _, err := fx.step(organization, order, accept); !errors.Is(err, want) {
			t.Errorf("%s accepted for the installer: %v", organization, err)
		}
	}
	if _, err := fx.step(rlsOrgB, order, storage.InstallationOrderMoveCommand{Action: domain.InstallationOrderAssign, Installer: domain.InstallationBySeller, Note: "x"}); !errors.Is(err, domain.ErrInstallationOrderDenied) {
		t.Errorf("the installer reassigned: %v", err)
	}
	stale := accept
	stale.ExpectedVersion = 9
	if _, err := fx.step(rlsOrgB, order, stale); !errors.Is(err, storage.ErrVersionConflict) {
		t.Errorf("stale: %v", err)
	}
	// With the relationship stopped it cannot commit, and it can give the work back.
	_, err := fx.service.SuspendRelationship(fx.ctx, fx.relationshipFixture.command(rlsOrgC, fx.partnership))
	fx.must(t, err)
	if _, err := fx.step(rlsOrgB, order, accept); !errors.Is(err, domain.ErrInstallationOrderInstaller) {
		t.Errorf("accepted with the relationship stopped: %v", err)
	}
	if _, err := fx.read(rlsOrgB, order.ID); err != nil {
		t.Errorf("a live order disappeared with the relationship: %v", err)
	}
	fx.mustStep(t, rlsOrgB, order, storage.InstallationOrderMoveCommand{Action: domain.InstallationOrderDecline, Note: "x"})
	order, err = fx.read(rlsOrgC, order.ID)
	fx.must(t, err)
	cancelled := fx.mustStep(t, rlsOrgC, order, storage.InstallationOrderMoveCommand{Action: domain.InstallationOrderCancel, Note: "No se instala"})
	if len(cancelled.ActionsFor(rlsOrgC, runs)) != 0 {
		t.Errorf("cancelled = %+v", cancelled)
	}
	if _, err := fx.step(rlsOrgC, cancelled, storage.InstallationOrderMoveCommand{Action: domain.InstallationOrderPlan}); !errors.Is(err, domain.ErrInstallationOrderStatusConflict) {
		t.Errorf("planned what was cancelled: %v", err)
	}
	fx.mustCreate(t, domain.InstallationBySeller, "")
	for side, want := range map[string]int{"": 2, "assigner": 2, "installer": 1} {
		page, err := fx.installations.List(fx.ctx, fx.as(rlsOrgC, runs), storage.InstallationOrderQuery{Side: side, Limit: 10})
		if err != nil || len(page.Items) != want {
			t.Errorf("side %q: %+v %v", side, page, err)
		}
	}
	first, err := fx.installations.List(fx.ctx, fx.as(rlsOrgC, runs), storage.InstallationOrderQuery{Limit: 1})
	fx.must(t, err)
	second, err := fx.installations.List(fx.ctx, fx.as(rlsOrgC, runs), storage.InstallationOrderQuery{Limit: 1, Cursor: first.NextCursor})
	if err != nil || len(second.Items) != 1 || second.NextCursor != "" || second.Items[0].ID != cancelled.ID {
		t.Errorf("second page = %+v %v", second, err)
	}
}

func TestInstallationOrderIsOnePerProject(t *testing.T) {
	fx := newInstallationOrderFixture(t)
	fx.ready(t)
	race := func(run func() error, refused error) {
		t.Helper()
		var wait sync.WaitGroup
		results := make([]error, 6)
		for i := range results {
			wait.Add(1)
			go func() { defer wait.Done(); results[i] = run() }()
		}
		wait.Wait()
		won := 0
		for _, err := range results {
			if err == nil {
				won++
			} else if !errors.Is(err, refused) {
				t.Errorf("a loser got %v", err)
			}
		}
		if won != 1 {
			t.Errorf("%d won", won)
		}
	}
	race(func() error { _, err := fx.create(domain.InstallationByPartner, fx.partnership.ID); return err }, domain.ErrInstallationOrderExists)
	page, err := fx.installations.List(fx.ctx, fx.as(rlsOrgB, runs), storage.InstallationOrderQuery{Limit: 10})
	if err != nil || len(page.Items) != 1 {
		t.Fatalf("live = %+v %v", page, err)
	}
	race(func() error {
		_, err := fx.step(rlsOrgB, &page.Items[0], storage.InstallationOrderMoveCommand{Action: domain.InstallationOrderAccept})
		return err
	}, storage.ErrVersionConflict)
	// Deleting the project of the workshop takes the order with it.
	fx.exec(t, `DELETE FROM installation_orders WHERE project_id=$1`, fx.projectID)
	if fx.count(t, `SELECT count(*) FROM installation_order_events`) != 0 {
		t.Error("steps without an order")
	}
}

func TestInstallationOrderTablesAreClosed(t *testing.T) {
	fx := newInstallationOrderFixture(t)
	fx.ready(t)
	order := fx.mustCreate(t, domain.InstallationBySeller, "")
	for _, table := range []string{"installation_orders", "installation_order_events"} {
		for organization, user := range map[string]string{rlsOrgA: rlsUserA, rlsOrgB: rlsUserB, rlsOrgC: rlsUserC} {
			withRLSActor(t, fx.app, organization, user, func(tx pgx.Tx) {
				var rows int
				if err := tx.QueryRow(fx.ctx, `SELECT count(*) FROM `+table).Scan(&rows); err != nil || (rows > 0) != (organization != rlsOrgB) {
					t.Errorf("%s reads %d of %s: %v", organization, rows, table, err)
				}
			})
			for _, sql := range []string{`DELETE FROM ` + table, `INSERT INTO ` + table + ` SELECT * FROM ` + table, `UPDATE ` + table + ` SET version = version + 1`} {
				withRLSActor(t, fx.app, organization, user, func(tx pgx.Tx) {
					var refused *pgconn.PgError
					if _, err := tx.Exec(fx.ctx, sql); !errors.As(err, &refused) || refused.Code != "42501" {
						t.Errorf("%s: %s: %v", organization, sql, err)
					}
				})
			}
		}
	}
	// A partner that knows the ids gets nothing from the functions either.
	for _, sql := range []string{
		`SELECT move_installation_order('` + order.ID + `', 1, 'cancel', NULL, NULL, NULL, NULL, NULL, 'x')`,
		`SELECT create_installation_order('` + fx.projectID + `', 'seller', NULL, NULL, NULL, NULL, NULL)`,
		`SELECT record_installation_audit('` + order.ID + `', 'installation_order_created', 'x', '{"installation_order_id": "` + order.ID + `"}')`,
		`SELECT set_installation_installer(NULL, 'seller', NULL)`,
	} {
		withRLSActor(t, fx.app, rlsOrgB, rlsUserB, func(tx pgx.Tx) {
			var refused *pgconn.PgError
			if _, err := tx.Exec(fx.ctx, sql); !errors.As(err, &refused) || refused.Code != "42501" {
				t.Errorf("%s: %v", sql, err)
			}
		})
	}
	withRLSActor(t, fx.app, rlsOrgB, rlsUserB, func(tx pgx.Tx) {
		var n int
		if err := tx.QueryRow(fx.ctx, `SELECT count(*) FROM installation_order_names(ARRAY[$1::uuid])`, order.ID).Scan(&n); err != nil || n != 0 {
			t.Errorf("a stranger learns the names: %d %v", n, err)
		}
	})
	// Not even who maintains the base rewrites the history.
	if _, err := fx.admin.Exec(fx.ctx, `UPDATE installation_order_events SET note='x'`); err == nil {
		t.Error("the history was rewritten")
	}
	raw, err := os.ReadFile("../../db/migration/000237_installation_orders.down.sql")
	fx.must(t, err)
	if _, err := fx.admin.Exec(fx.ctx, string(raw)); err == nil || !strings.Contains(err.Error(), "there are installation orders") {
		t.Errorf("rolled back over facts: %v", err)
	}
}

func TestInstallationOrdersMigration(t *testing.T) {
	pool := multiOrgFreshMigrationDB(t)
	identityApplyThrough(t, pool, 236)
	run := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(context.Background(), sql, args...); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	const store, factory, customer = "60000000-0000-0000-0000-000000000001", "60000000-0000-0000-0000-000000000002", "60000000-0000-0000-0000-000000000003"
	run(`INSERT INTO organizations (id, name, slug, type) VALUES ($1, 'Tienda', 'inst-store', 'store'), ($2, 'Fábrica', 'inst-factory', 'factory')`, store, factory)
	run(`INSERT INTO customers (id, name, organization_id) VALUES ($1, 'Cliente', $2)`, customer, store)
	for id, job := range map[string]any{"60000000-0000-0000-0000-000000000011": `{"visits": []}`, "60000000-0000-0000-0000-000000000012": nil, "60000000-0000-0000-0000-000000000013": "null"} {
		run(`INSERT INTO projects (id, name, customer_id, status, organization_id, sales_organization_id, manufacturing_organization_id, installation)
			VALUES ($1, 'Obra', $2, 'quoted', $3, $3, $4, $5::jsonb)`, id, customer, store, factory, job)
	}
	up, down := "000237_installation_orders.up.sql", "000237_installation_orders.down.sql"
	backfilled := func() {
		t.Helper()
		var orders, right, events int
		if err := pool.QueryRow(context.Background(), `SELECT count(*), count(*) FILTER (WHERE project_id='60000000-0000-0000-0000-000000000011' AND status='accepted' AND origin='job_backfill'
			AND installer_organization_id=$1 AND assigning_organization_id=$2), (SELECT count(*) FROM installation_order_events WHERE action='backfill' AND actor_user_id IS NULL)
			FROM installation_orders`, factory, store).Scan(&orders, &right, &events); err != nil || orders != 1 || right != 1 || events != 1 {
			t.Fatalf("backfill: orders=%d right=%d events=%d err=%v", orders, right, events, err)
		}
	}
	applyMigrationFile(t, pool, up)
	backfilled()
	applyMigrationFile(t, pool, down)
	var left int
	if err := pool.QueryRow(context.Background(), `SELECT (SELECT count(*) FROM pg_class WHERE relname LIKE 'installation_order%')
		+ (SELECT count(*) FROM pg_proc WHERE proname ~ 'installation_(order|installer|relationship|audit)')
		+ (SELECT count(*) FROM rls_policy_inventory WHERE table_name LIKE 'installation_order%')`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("the way back left %d objects, err=%v", left, err)
	}
	applyMigrationFile(t, pool, up)
	backfilled()
}

func TestInstallationWorkByTheWorkshopInCharge(t *testing.T) {
	fx := newInstallationOrderFixture(t)
	fx.ready(t)
	fx.exec(t, `UPDATE customers SET phone='555-1', address='Calle 1', notes='secreto' WHERE id=(SELECT customer_id FROM projects WHERE id=$1)`, fx.projectID)
	fx.exec(t, `UPDATE projects SET installation=NULL, module_units='[{"id":"u1","status":"loaded","project_item_id":"x","notes":"interno"},{"id":"u2","status":"assembly","project_item_id":"y"}]' WHERE id=$1`, fx.projectID)
	job := func(status domain.InstallationVisitStatus) func(*domain.InstallationSnapshot) (*domain.InstallationMutation, error) {
		return func(*domain.InstallationSnapshot) (*domain.InstallationMutation, error) {
			return &domain.InstallationMutation{Job: &domain.InstallationJob{ID: "job", ProjectID: fx.projectID, Visits: []domain.InstallationVisit{{ID: "v1", Status: status}}},
				Events: []domain.ProjectEvent{{ID: "pev-" + string(status), Type: "installation_started", Note: "Visita"}}}, nil
		}
	}
	inProject := func(organizationID string, closes bool) error {
		var err error
		fx.in(t, organizationID, func(ctx context.Context) {
			_, err = fx.store.MutateProjectInstallation(ctx, fx.projectID, func(snap *domain.InstallationSnapshot) (*domain.InstallationMutation, error) {
				return &domain.InstallationMutation{Job: snap.Job, ClosesProject: closes}, nil
			})
		})
		return err
	}
	// Without an order the manufacturer is in charge, and only it.
	fx.must(t, inProject(rlsOrgA, false))
	if err := inProject(rlsOrgC, false); !errors.Is(err, domain.ErrInstallationByAnother) {
		t.Errorf("the store works what the factory installs: %v", err)
	}
	order := fx.mustCreate(t, domain.InstallationByPartner, fx.partnership.ID)
	partner := fx.as(rlsOrgB, runs)
	if _, err := fx.installations.ReadWork(fx.ctx, partner, order.ID); !errors.Is(err, domain.ErrInstallationByAnother) {
		t.Errorf("it reads the place before accepting: %v", err)
	}
	if err := inProject(rlsOrgA, false); !errors.Is(err, domain.ErrInstallationByAnother) {
		t.Errorf("the factory keeps working it: %v", err)
	}
	order = fx.mustStep(t, rlsOrgB, order, storage.InstallationOrderMoveCommand{Action: domain.InstallationOrderAccept})
	work, err := fx.installations.ReadWork(fx.ctx, partner, order.ID)
	fx.must(t, err)
	if work.CustomerPhone != "555-1" || work.SiteAddress != "Calle 1" || work.CustomerName == "" || len(work.Units) != 2 || work.Snapshot.Job != nil || work.Order.Manufacturer != nil {
		t.Fatalf("work = %+v", work)
	}
	for organization, want := range map[string]error{rlsOrgA: domain.ErrInstallationByAnother, rlsOrgC: domain.ErrInstallationByAnother} {
		if _, err := fx.installations.ChangeWork(fx.ctx, fx.as(organization, runs), order.ID, job("scheduled")); !errors.Is(err, want) {
			t.Errorf("%s: %v", organization, err)
		}
	}
	if _, err := fx.installations.ReadWork(fx.ctx, fx.as(rlsOrgB, sells), order.ID); !errors.Is(err, domain.ErrInstallationOrderDenied) {
		t.Errorf("a seller works it: %v", err)
	}
	work, err = fx.installations.ChangeWork(fx.ctx, partner, order.ID, job("scheduled"))
	fx.must(t, err)
	if work.Snapshot.Job == nil || len(work.Snapshot.Job.Visits) != 1 || !work.Snapshot.HasInstallationStartedEvent {
		t.Fatalf("saved = %+v", work.Snapshot)
	}
	// The store follows it, with the person that did it.
	if fx.count(t, `SELECT count(*) FROM project_events WHERE id='pev-scheduled' AND organization_id=$1 AND by_user_id=$2 AND note='Visita'`, rlsOrgC, rlsUserB) != 1 {
		t.Error("the event of the visit")
	}
	if _, err := fx.step(rlsOrgC, order, storage.InstallationOrderMoveCommand{Action: domain.InstallationOrderAssign, Installer: domain.InstallationBySeller, Note: "x"}); !errors.Is(err, domain.ErrInstallationOrderOpenVisits) {
		t.Errorf("reassigned with its visit open: %v", err)
	}

	for _, ids := range [][]string{{"u2"}, {"u1", "u2"}, {"nope"}} {
		if _, err := fx.installations.InstallUnits(fx.ctx, partner, order.ID, ids); !errors.Is(err, domain.ErrInstallationUnitsNotReady) {
			t.Errorf("installed %v: %v", ids, err)
		}
	}
	for range 2 {
		work, err = fx.installations.InstallUnits(fx.ctx, partner, order.ID, []string{"u1"})
		fx.must(t, err)
	}
	if fx.count(t, `SELECT count(*) FROM projects WHERE id=$1 AND module_units->0->>'status'='installed' AND module_units->0->>'notes'='interno' AND module_units->1->>'status'='assembly' AND module_units->0 ? 'installed_at'`, fx.projectID) != 1 ||
		fx.count(t, `SELECT count(*) FROM project_item_floor_events WHERE project_id=$1 AND to_status='installed'`, fx.projectID) != 1 {
		t.Errorf("installed = %+v", work.Units)
	}

	// The installer does not close the project; who gave the work does.
	if _, err := fx.installations.ChangeWork(fx.ctx, partner, order.ID, func(snap *domain.InstallationSnapshot) (*domain.InstallationMutation, error) {
		return &domain.InstallationMutation{Job: snap.Job, ClosesProject: true}, nil
	}); !errors.Is(err, domain.ErrInstallationWorkClosed) {
		t.Errorf("the installer closed the project: %v", err)
	}
	fx.must(t, inProject(rlsOrgC, true))
	if err := inProject(rlsOrgA, true); !errors.Is(err, domain.ErrInstallationByAnother) {
		t.Errorf("the factory closed it: %v", err)
	}
	fx.exec(t, `UPDATE projects SET installation = installation || '{"closeout": {"signed_off_by": "Ana", "closed_at": "2026-12-30T00:00:00Z"}}' WHERE id=$1`, fx.projectID)
	work, err = fx.installations.ReadWork(fx.ctx, partner, order.ID)
	fx.must(t, err)
	if work.CustomerName+work.CustomerPhone+work.SiteAddress != "" {
		t.Errorf("the contact outlived the work: %+v", work)
	}
	if _, err := fx.installations.ChangeWork(fx.ctx, partner, order.ID, job("cancelled")); !errors.Is(err, domain.ErrInstallationWorkClosed) {
		t.Errorf("changed a closed project: %v", err)
	}
}

func TestInstallationWorkMigration(t *testing.T) {
	pool := multiOrgFreshMigrationDB(t)
	identityApplyThrough(t, pool, 237)
	up, down := "000238_installation_work.up.sql", "000238_installation_work.down.sql"
	applyMigrationFile(t, pool, up)
	applyMigrationFile(t, pool, down)
	var left int
	if err := pool.QueryRow(context.Background(), `SELECT count(*) FROM pg_proc WHERE proname ~ 'installation_(work|units)'`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("the way back left %d functions, err=%v", left, err)
	}
	applyMigrationFile(t, pool, up)
}
