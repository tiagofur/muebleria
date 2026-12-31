package application

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/metrics"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

type organizationStoreFake struct {
	user              *domain.User
	organization      *domain.Organization
	entitlements      *domain.OrganizationEntitlements
	readiness         storage.OrganizationReadiness
	offboarding       storage.OrganizationOffboardingPreview
	cloneErr          error
	entitlementErr    error
	settingsErr       error
	membershipErr     error
	readinessErr      error
	transitionErr     error
	auditErrEvent     string
	audits            []storage.SecurityAuditEvent
	supportCuts       int
	supportSession    *domain.SupportSession
	organizationLocks int
	relationships     []domain.OrganizationRelationship
	relationshipErr   error
}

func (f *organizationStoreFake) WithinTenantTx(ctx context.Context, _ storage.TenantActor, execute func(context.Context) error) error {
	var organization *domain.Organization
	if f.organization != nil {
		value := *f.organization
		organization = &value
	}
	var entitlements *domain.OrganizationEntitlements
	if f.entitlements != nil {
		value := *f.entitlements
		entitlements = &value
	}
	readiness, audits, supportCuts := f.readiness, append([]storage.SecurityAuditEvent(nil), f.audits...), f.supportCuts
	var supportSession *domain.SupportSession
	if f.supportSession != nil {
		value := *f.supportSession
		supportSession = &value
	}
	if err := execute(ctx); err != nil {
		f.organization, f.entitlements, f.readiness, f.audits, f.supportCuts, f.supportSession = organization, entitlements, readiness, audits, supportCuts, supportSession
		return err
	}
	return nil
}
func (f *organizationStoreFake) LockOrganizationForCommand(context.Context, string) error {
	f.organizationLocks++
	return nil
}
func (f *organizationStoreFake) GetUserByID(context.Context, string) (*domain.User, error) {
	if f.user == nil {
		return nil, errors.New("not found")
	}
	return f.user, nil
}
func (f *organizationStoreFake) GetOrganizationByID(context.Context, string) (*domain.Organization, error) {
	if f.organization == nil {
		return nil, errors.New("not found")
	}
	copy := *f.organization
	return &copy, nil
}
func (f *organizationStoreFake) CreateOrganization(_ context.Context, value *domain.Organization) error {
	value.ID, value.Version, value.CredentialVersion = "00000000-0000-0000-0000-000000000111", 1, 1
	copy := *value
	f.organization = &copy
	f.entitlements = &domain.OrganizationEntitlements{OrganizationID: value.ID, Version: 1, Source: domain.OrganizationEntitlementSourceLegacyUnlimited, DefaultsRevision: "legacy"}
	return nil
}
func (f *organizationStoreFake) EnsureMembership(context.Context, string, string, []domain.UserRole) error {
	if f.membershipErr != nil {
		return f.membershipErr
	}
	f.readiness.ActiveAdminReady, f.readiness.TeamStateReady = true, true
	return nil
}
func (f *organizationStoreFake) CloneCatalog(context.Context, string, string) error {
	return f.cloneErr
}
func (f *organizationStoreFake) UpsertWorkshopSettingsForOrganization(_ context.Context, _ string, value domain.WorkshopSettings) (domain.WorkshopSettings, error) {
	if f.settingsErr != nil {
		return domain.WorkshopSettings{}, f.settingsErr
	}
	f.readiness.SettingsReady = true
	return value, nil
}
func (f *organizationStoreFake) GetOrganizationReadiness(context.Context, string) (*storage.OrganizationReadiness, error) {
	if f.readinessErr != nil {
		return nil, f.readinessErr
	}
	copy := f.readiness
	copy.CatalogReady, copy.MediaReady = true, true
	return &copy, nil
}
func (f *organizationStoreFake) GetOrganizationOffboardingPreview(context.Context, string) (*storage.OrganizationOffboardingPreview, error) {
	copy := f.offboarding
	return &copy, nil
}
func (f *organizationStoreFake) GetOrganizationEntitlements(context.Context, string) (*domain.OrganizationEntitlements, error) {
	if f.entitlements == nil {
		return nil, errors.New("not found")
	}
	copy := *f.entitlements
	return &copy, nil
}
func (f *organizationStoreFake) UpdateOrganizationEntitlementsVersion(_ context.Context, value domain.OrganizationEntitlements, expected int64) (*domain.OrganizationEntitlements, error) {
	if f.entitlementErr != nil {
		return nil, f.entitlementErr
	}
	if f.entitlements == nil || f.entitlements.Version != expected {
		return nil, storage.ErrVersionConflict
	}
	value.Version = expected + 1
	f.entitlements = &value
	f.readiness.EntitlementsReady = true
	copy := value
	return &copy, nil
}
func (f *organizationStoreFake) TransitionOrganizationStatus(_ context.Context, _ string, from, to domain.OrganizationStatus, _ string, _ string, expected int64) (*domain.Organization, error) {
	if f.transitionErr != nil {
		return nil, f.transitionErr
	}
	if f.organization.Status != from || f.organization.Version != expected {
		return nil, storage.ErrOrganizationStatusConflict
	}
	f.organization.Status, f.organization.Version = to, expected+1
	f.organization.CredentialVersion++
	copy := *f.organization
	return &copy, nil
}
func (f *organizationStoreFake) CreateOrganizationRelationship(_ context.Context, value domain.OrganizationRelationship) (*domain.OrganizationRelationship, error) {
	if f.relationshipErr != nil {
		return nil, f.relationshipErr
	}
	value.ID, value.Version = "relationship", 1
	f.relationships = append(f.relationships, value)
	return &value, nil
}
func (f *organizationStoreFake) InsertRelationshipAuditEvent(ctx context.Context, _ string, event storage.SecurityAuditEvent) error {
	return f.InsertSecurityAuditEvent(ctx, event)
}
func (f *organizationStoreFake) InsertSecurityAuditEvent(_ context.Context, event storage.SecurityAuditEvent) error {
	if f.auditErrEvent == event.EventType {
		return errors.New("injected audit failure")
	}
	f.audits = append(f.audits, event)
	return nil
}
func (f *organizationStoreFake) EndOpenSupportSessionsByOrg(context.Context, string, string) (int64, error) {
	f.supportCuts++
	if f.supportSession != nil && f.supportSession.EndedAt == nil {
		now := time.Now().UTC()
		f.supportSession.EndedAt = &now
	}
	return 2, nil
}
func (f *organizationStoreFake) StartSupportSession(_ context.Context, actorID, organizationID, reason string, ttl time.Duration, credentialVersion int64) (*domain.SupportSession, error) {
	now := time.Now().UTC()
	f.supportSession = &domain.SupportSession{
		ID: "00000000-0000-0000-0000-000000000444", PlatformAdminUserID: actorID,
		OrganizationID: organizationID, OrganizationCredentialVersion: credentialVersion,
		Reason: reason, StartedAt: now, ExpiresAt: now.Add(ttl),
	}
	copy := *f.supportSession
	return &copy, nil
}
func (f *organizationStoreFake) GetOpenSupportSession(context.Context, string) (*domain.SupportSession, error) {
	if f.supportSession == nil || f.supportSession.EndedAt != nil {
		return nil, storage.ErrSupportSessionNotFound
	}
	copy := *f.supportSession
	return &copy, nil
}
func (f *organizationStoreFake) EndSupportSession(_ context.Context, _, actorID, _ string) (bool, error) {
	if f.supportSession == nil || f.supportSession.EndedAt != nil || f.supportSession.PlatformAdminUserID != actorID {
		return false, nil
	}
	now := time.Now().UTC()
	f.supportSession.EndedAt = &now
	return true, nil
}

func TestDefaultOrganizationEntitlementsFailClosed(t *testing.T) {
	tests := []struct {
		name          string
		kind          domain.OrganizationType
		plan          domain.LicensePlan
		manufacturing bool
		seats         int64
		wantMembers   int64
	}{
		{"factory pro", domain.OrganizationTypeFactory, domain.LicensePlanPro, true, 1, PlanDefaultMaxActiveMembersPro},
		{"factory trial", domain.OrganizationTypeFactory, domain.LicensePlanTrial, true, 1, PlanDefaultMaxActiveMembersDemo},
		{"factory none", domain.OrganizationTypeFactory, domain.LicensePlanNone, false, 0, PlanDefaultMaxActiveMembersDemo},
		{"store pro", domain.OrganizationTypeStore, domain.LicensePlanPro, false, 0, PlanDefaultMaxActiveMembersPro},
		{"store none", domain.OrganizationTypeStore, domain.LicensePlanNone, false, 0, PlanDefaultMaxActiveMembersDemo},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			value := DefaultOrganizationEntitlements(test.kind, test.plan)
			if value.ManufacturingEnabled != test.manufacturing || value.SketchupSeats != test.seats || value.SalesNetworkEnabled || value.AdvancedAuditEnabled || value.MaxSalesPartners != 0 || value.MaxActiveMembers == nil || *value.MaxActiveMembers != test.wantMembers {
				t.Fatalf("defaults = %+v", value)
			}
			if value.DefaultsRevision != OrganizationEntitlementDefaultsRevision {
				t.Fatalf("defaults revision = %q", value.DefaultsRevision)
			}
		})
	}
}

func TestProvisionOrganizationActivatesOnlyAfterReadiness(t *testing.T) {
	store := &organizationStoreFake{user: &domain.User{ID: "00000000-0000-0000-0000-000000000222", AccountStatus: domain.AccountStatusActive}}
	service := NewOrganizationService(store)
	result, err := service.ProvisionOrganization(context.Background(), ProvisionOrganizationCommand{
		ActorUserID: store.user.ID, BootstrapAdminUserID: store.user.ID,
		Name: "Factory", Slug: "factory", Type: domain.OrganizationTypeFactory,
		LicensePlan: domain.LicensePlanPro, AllowEmptyCatalog: true, RequestID: "request-provision-1",
	})
	if err != nil {
		t.Fatal(err)
	}
	if result.Organization.Status != domain.OrganizationStatusActive || !result.Readiness.Ready {
		t.Fatalf("result = %+v", result)
	}
	if len(store.audits) != 2 || store.audits[0].EventType != "organization_provisioning_started" || store.audits[1].EventType != "organization_provisioning_completed" {
		t.Fatalf("audits = %+v", store.audits)
	}
	if store.audits[0].Details["request_id"] != "request-provision-1" || store.audits[1].Details["request_id"] != "request-provision-1" {
		t.Fatalf("provisioning audit lineage = %+v", store.audits)
	}
}

func TestProvisionOrganizationConnectsTheStoreToItsFactory(t *testing.T) {
	user := &domain.User{ID: "00000000-0000-0000-0000-000000000222", AccountStatus: domain.AccountStatusActive}
	factory := "00000000-0000-0000-0000-00000000000a"
	command := ProvisionOrganizationCommand{
		ActorUserID: user.ID, BootstrapAdminUserID: user.ID, ParentOrganizationID: &factory, CloneCatalogFrom: factory,
		Name: "Tienda", Slug: "tienda", Type: domain.OrganizationTypeStore, LicensePlan: domain.LicensePlanNone,
	}
	store := &organizationStoreFake{user: user}
	result, err := NewOrganizationService(store).ProvisionOrganization(context.Background(), command)
	if err != nil {
		t.Fatal(err)
	}
	if len(store.relationships) != 1 {
		t.Fatalf("relationships = %+v", store.relationships)
	}
	got := store.relationships[0]
	if got.Source.ID != factory || got.Target.ID != result.Organization.ID || got.Status != domain.RelationshipStatusActive ||
		got.Type != domain.RelationshipTypeSalesChannel || !got.Grants(got.Target.ID, domain.RelationshipManufacturingCreate) {
		t.Fatalf("relationship = %+v", got)
	}
	if last := store.audits[len(store.audits)-1]; last.EventType != "relationship_activated" {
		t.Fatalf("last audit = %+v", last)
	}

	failing := &organizationStoreFake{user: user, relationshipErr: errors.New("injected relationship failure")}
	if _, err := NewOrganizationService(failing).ProvisionOrganization(context.Background(), command); err == nil || failing.organization != nil {
		t.Fatalf("a store without its relationship survived: err=%v org=%+v", err, failing.organization)
	}
}

func TestProvisionOrganizationWritesPlanDefaultSeatsAndExplicitOverride(t *testing.T) {
	user := &domain.User{ID: "00000000-0000-0000-0000-000000000222", AccountStatus: domain.AccountStatusActive}
	t.Run("plan default seats", func(t *testing.T) {
		store := &organizationStoreFake{user: user}
		_, err := NewOrganizationService(store).ProvisionOrganization(context.Background(), ProvisionOrganizationCommand{
			ActorUserID: user.ID, BootstrapAdminUserID: user.ID,
			Name: "Tienda", Slug: "tienda", Type: domain.OrganizationTypeStore,
			LicensePlan: domain.LicensePlanNone, AllowEmptyCatalog: true,
		})
		if err != nil {
			t.Fatal(err)
		}
		written := store.entitlements
		if written == nil || written.MaxActiveMembers == nil || *written.MaxActiveMembers != PlanDefaultMaxActiveMembersDemo {
			t.Fatalf("default seats = %+v", written)
		}
		if written.Source != domain.OrganizationEntitlementSourcePlanDefault || written.DefaultsRevision != OrganizationEntitlementDefaultsRevision {
			t.Fatalf("default entitlements source/revision = %+v", written)
		}
	})
	t.Run("explicit seats override", func(t *testing.T) {
		store := &organizationStoreFake{user: user}
		seats := int64(12)
		_, err := NewOrganizationService(store).ProvisionOrganization(context.Background(), ProvisionOrganizationCommand{
			ActorUserID: user.ID, BootstrapAdminUserID: user.ID,
			Name: "Tienda Dos", Slug: "tienda-dos", Type: domain.OrganizationTypeStore,
			LicensePlan: domain.LicensePlanNone, AllowEmptyCatalog: true,
			Entitlements: &domain.OrganizationEntitlements{MaxActiveMembers: &seats},
		})
		if err != nil {
			t.Fatal(err)
		}
		written := store.entitlements
		if written == nil || written.MaxActiveMembers == nil || *written.MaxActiveMembers != 12 {
			t.Fatalf("override seats = %+v", written)
		}
		if written.Source != domain.OrganizationEntitlementSourcePlatformOverride {
			t.Fatalf("override source = %+v", written)
		}
	})
}

func TestProvisionOrganizationRollsBackEveryMaterialStepFailure(t *testing.T) {
	injected := errors.New("injected provisioning step failure")
	tests := []struct {
		name      string
		step      string
		configure func(*organizationStoreFake, *ProvisionOrganizationCommand)
	}{
		{"entitlements", "settings", func(store *organizationStoreFake, _ *ProvisionOrganizationCommand) { store.entitlementErr = injected }},
		{"settings", "settings", func(store *organizationStoreFake, _ *ProvisionOrganizationCommand) { store.settingsErr = injected }},
		{"bootstrap membership", "membership", func(store *organizationStoreFake, _ *ProvisionOrganizationCommand) { store.membershipErr = injected }},
		{"catalog clone", "catalog", func(store *organizationStoreFake, cmd *ProvisionOrganizationCommand) {
			store.cloneErr = injected
			cmd.AllowEmptyCatalog = false
			cmd.CloneCatalogFrom = "00000000-0000-0000-0000-000000000333"
		}},
		{"provisioning start audit", "activation", func(store *organizationStoreFake, _ *ProvisionOrganizationCommand) {
			store.auditErrEvent = "organization_provisioning_started"
		}},
		{"readiness", "activation", func(store *organizationStoreFake, _ *ProvisionOrganizationCommand) { store.readinessErr = injected }},
		{"activation", "activation", func(store *organizationStoreFake, _ *ProvisionOrganizationCommand) { store.transitionErr = injected }},
		{"provisioning completion audit", "activation", func(store *organizationStoreFake, _ *ProvisionOrganizationCommand) {
			store.auditErrEvent = "organization_provisioning_completed"
		}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			store := &organizationStoreFake{user: &domain.User{ID: "00000000-0000-0000-0000-000000000222", AccountStatus: domain.AccountStatusActive}}
			cmd := ProvisionOrganizationCommand{
				ActorUserID: store.user.ID, BootstrapAdminUserID: store.user.ID,
				Name: "Factory", Slug: "rollback-factory", Type: domain.OrganizationTypeFactory,
				LicensePlan: domain.LicensePlanPro, AllowEmptyCatalog: true,
			}
			test.configure(store, &cmd)
			failures := func(step string) uint64 {
				return metrics.WorkshopSetupFailures.Sum(func(l []string) bool { return step == "" || l[0] == step })
			}
			all, here := failures(""), failures(test.step)
			if _, err := NewOrganizationService(store).ProvisionOrganization(context.Background(), cmd); err == nil {
				t.Fatal("injected step failure must reject provisioning")
			}
			if failures("") != all+1 || failures(test.step) != here+1 {
				t.Errorf("the failure did not count once in %q", test.step)
			}
			if store.organization != nil || store.entitlements != nil || len(store.audits) != 0 {
				t.Fatalf("transaction leaked organization=%+v entitlements=%+v audits=%+v", store.organization, store.entitlements, store.audits)
			}
		})
	}
}

func TestSuspendOrganizationCutsSupportAndBumpsEpoch(t *testing.T) {
	store := &organizationStoreFake{organization: &domain.Organization{ID: "00000000-0000-0000-0000-000000000111", Status: domain.OrganizationStatusActive, Version: 4, CredentialVersion: 7}}
	result, err := NewOrganizationService(store).SuspendOrganization(context.Background(), LifecycleCommand{
		OrganizationID: store.organization.ID, ActorUserID: "00000000-0000-0000-0000-000000000222", Reason: "security incident", ExpectedVersion: 4, RequestID: "request-suspend-1",
	})
	if err != nil {
		t.Fatal(err)
	}
	if result.Status != domain.OrganizationStatusSuspended || result.CredentialVersion != 8 || store.supportCuts != 1 || len(store.audits) != 1 {
		t.Fatalf("result=%+v support=%d audits=%+v", result, store.supportCuts, store.audits)
	}
	if store.audits[0].Details["request_id"] != "request-suspend-1" {
		t.Fatalf("lifecycle audit lineage = %+v", store.audits[0])
	}
}

func TestStartSupportSessionLocksActiveOrganizationAndBindsEpoch(t *testing.T) {
	store := &organizationStoreFake{organization: &domain.Organization{
		ID: "00000000-0000-0000-0000-000000000111", Status: domain.OrganizationStatusActive,
		Version: 4, CredentialVersion: 7,
	}}
	result, err := NewOrganizationService(store).StartSupportSession(context.Background(), StartSupportSessionCommand{
		OrganizationID: store.organization.ID, ActorUserID: "00000000-0000-0000-0000-000000000222",
		Reason: "catalog support", TTL: time.Hour, RequestID: "request-support-1",
	})
	if err != nil {
		t.Fatal(err)
	}
	if store.organizationLocks != 1 || result.Session.OrganizationCredentialVersion != 7 || len(store.audits) != 1 {
		t.Fatalf("locks=%d session=%+v audits=%+v", store.organizationLocks, result.Session, store.audits)
	}
	if store.audits[0].EventType != "support_session_started" || store.audits[0].Details["organization_credential_version"] != int64(7) {
		t.Fatalf("audit=%+v", store.audits[0])
	}
}

func TestStartSupportSessionRejectsNonActiveOrganizationAfterLock(t *testing.T) {
	store := &organizationStoreFake{organization: &domain.Organization{
		ID: "00000000-0000-0000-0000-000000000111", Status: domain.OrganizationStatusSuspended,
		Version: 5, CredentialVersion: 8,
	}}
	_, err := NewOrganizationService(store).StartSupportSession(context.Background(), StartSupportSessionCommand{
		OrganizationID: store.organization.ID, ActorUserID: "00000000-0000-0000-0000-000000000222",
		Reason: "catalog support", TTL: time.Hour,
	})
	if !errors.Is(err, ErrOrganizationStatusConflict) || store.organizationLocks != 1 || store.supportSession != nil {
		t.Fatalf("err=%v locks=%d session=%+v", err, store.organizationLocks, store.supportSession)
	}
}

func TestSupportSessionAuditFailuresRollbackStartAndEnd(t *testing.T) {
	t.Run("start", func(t *testing.T) {
		store := &organizationStoreFake{organization: &domain.Organization{
			ID: "00000000-0000-0000-0000-000000000111", Status: domain.OrganizationStatusActive,
			CredentialVersion: 3,
		}, auditErrEvent: "support_session_started"}
		_, err := NewOrganizationService(store).StartSupportSession(context.Background(), StartSupportSessionCommand{
			OrganizationID: store.organization.ID, ActorUserID: "00000000-0000-0000-0000-000000000222",
			Reason: "catalog support", TTL: time.Hour,
		})
		if err == nil || store.supportSession != nil {
			t.Fatalf("err=%v session=%+v", err, store.supportSession)
		}
	})

	t.Run("end", func(t *testing.T) {
		store := &organizationStoreFake{supportSession: &domain.SupportSession{
			ID:                  "00000000-0000-0000-0000-000000000444",
			PlatformAdminUserID: "00000000-0000-0000-0000-000000000222",
			OrganizationID:      "00000000-0000-0000-0000-000000000111",
		}, auditErrEvent: "support_session_ended"}
		ended, err := NewOrganizationService(store).EndSupportSession(context.Background(), EndSupportSessionCommand{
			SessionID: store.supportSession.ID, ActorUserID: store.supportSession.PlatformAdminUserID,
		})
		if err == nil || ended || store.supportSession.EndedAt != nil {
			t.Fatalf("ended=%v err=%v session=%+v", ended, err, store.supportSession)
		}
	})
}

func TestEndSupportSessionDoesNotRevealOrEndAnotherAdminsSession(t *testing.T) {
	store := &organizationStoreFake{supportSession: &domain.SupportSession{
		ID:                  "00000000-0000-0000-0000-000000000444",
		PlatformAdminUserID: "00000000-0000-0000-0000-000000000222",
		OrganizationID:      "00000000-0000-0000-0000-000000000111",
	}}
	ended, err := NewOrganizationService(store).EndSupportSession(context.Background(), EndSupportSessionCommand{
		SessionID: store.supportSession.ID, ActorUserID: "00000000-0000-0000-0000-000000000333",
	})
	if err != nil || ended || store.supportSession.EndedAt != nil || len(store.audits) != 0 {
		t.Fatalf("ended=%v err=%v session=%+v audits=%+v", ended, err, store.supportSession, store.audits)
	}
}

func TestReactivateOrganizationRequiresReadiness(t *testing.T) {
	store := &organizationStoreFake{
		organization: &domain.Organization{ID: "00000000-0000-0000-0000-000000000111", Status: domain.OrganizationStatusSuspended, Version: 2, CredentialVersion: 2},
		entitlements: &domain.OrganizationEntitlements{OrganizationID: "00000000-0000-0000-0000-000000000111", MaxSalesPartners: 0, SketchupSeats: 0, DefaultsRevision: "v1"},
		readiness:    storage.OrganizationReadiness{EntitlementsReady: true, SettingsReady: false, ActiveAdminReady: true, TeamStateReady: true},
	}
	_, _, err := NewOrganizationService(store).ReactivateOrganization(context.Background(), LifecycleCommand{OrganizationID: store.organization.ID, ActorUserID: "00000000-0000-0000-0000-000000000222", Reason: "resolved", ExpectedVersion: 2})
	if !errors.Is(err, ErrOrganizationNotReady) {
		t.Fatalf("err = %v", err)
	}
	if store.organization.Status != domain.OrganizationStatusSuspended {
		t.Fatalf("status = %s", store.organization.Status)
	}
}

func TestBeginOffboardingRejectsBlockers(t *testing.T) {
	store := &organizationStoreFake{
		organization: &domain.Organization{ID: "00000000-0000-0000-0000-000000000111", Status: domain.OrganizationStatusActive, Version: 3, CredentialVersion: 2},
		offboarding:  storage.OrganizationOffboardingPreview{OpenProjectCount: 1},
	}
	service := NewOrganizationService(store)
	preview, err := service.PreviewOffboarding(context.Background(), store.organization.ID)
	if err != nil {
		t.Fatal(err)
	}
	_, err = service.BeginOffboarding(context.Background(), LifecycleCommand{OrganizationID: store.organization.ID, ActorUserID: "00000000-0000-0000-0000-000000000222", Reason: "closure", ExpectedVersion: 3, ImpactVersion: preview.ImpactVersion})
	if !errors.Is(err, ErrOrganizationOffboardingBlocked) {
		t.Fatalf("err = %v", err)
	}
}

func TestTerminateOrganizationAllowsFailedProvisioningCleanup(t *testing.T) {
	store := &organizationStoreFake{
		organization: &domain.Organization{ID: "00000000-0000-0000-0000-000000000111", Status: domain.OrganizationStatusProvisioningFailed, Version: 3, CredentialVersion: 2},
	}
	service := NewOrganizationService(store)
	preview, err := service.PreviewOffboarding(context.Background(), store.organization.ID)
	if err != nil {
		t.Fatal(err)
	}
	result, err := service.TerminateOrganization(context.Background(), LifecycleCommand{
		OrganizationID:  store.organization.ID,
		ActorUserID:     "00000000-0000-0000-0000-000000000222",
		Reason:          "abandon failed provisioning",
		ExpectedVersion: 3,
		ImpactVersion:   preview.ImpactVersion,
	})
	if err != nil {
		t.Fatal(err)
	}
	if result.Status != domain.OrganizationStatusTerminated || result.CredentialVersion != 3 {
		t.Fatalf("terminated failed provisioning=%+v", result)
	}
}

func TestOrganizationOffboardingPreviewIncludesPhysicalWorkInDeterministicFingerprint(t *testing.T) {
	store := &organizationStoreFake{
		organization: &domain.Organization{ID: "00000000-0000-0000-0000-000000000111", Status: domain.OrganizationStatusActive, Version: 3},
		offboarding: storage.OrganizationOffboardingPreview{
			OpenProjectCount: 1, ActiveProductionClaimCount: 1,
			ActivePartOperationCount: 1, ActiveModuleUnitCount: 1,
			ActiveInstallationVisitCount: 1, OpenInstallationFieldIssueCount: 1,
			OpenInstallationPunchItemCount: 1, OpenPurchaseOrderCount: 1,
			OpenWarrantyTicketCount: 1, ActiveChildOrganizationCount: 1,
		},
	}
	service := NewOrganizationService(store)
	first, err := service.PreviewOffboarding(context.Background(), store.organization.ID)
	if err != nil {
		t.Fatal(err)
	}
	second, err := service.PreviewOffboarding(context.Background(), store.organization.ID)
	if err != nil {
		t.Fatal(err)
	}
	if first.ImpactVersion == "" || first.ImpactVersion != second.ImpactVersion {
		t.Fatalf("fingerprint is not deterministic: first=%q second=%q", first.ImpactVersion, second.ImpactVersion)
	}
	if len(first.Blockers) != 10 {
		t.Fatalf("blockers=%+v", first.Blockers)
	}
	wantPhysicalCodes := map[string]bool{
		"active_part_operations": false, "active_module_units": false,
		"active_installation_visits": false, "open_installation_field_issues": false,
		"open_installation_punch_items": false,
	}
	for _, blocker := range first.Blockers {
		if _, ok := wantPhysicalCodes[blocker.Code]; ok {
			wantPhysicalCodes[blocker.Code] = true
		}
	}
	for code, found := range wantPhysicalCodes {
		if !found {
			t.Fatalf("missing physical blocker %q in %+v", code, first.Blockers)
		}
	}
	store.offboarding.OpenInstallationPunchItemCount++
	changed, err := service.PreviewOffboarding(context.Background(), store.organization.ID)
	if err != nil {
		t.Fatal(err)
	}
	if changed.ImpactVersion == first.ImpactVersion {
		t.Fatal("physical blocker change must change impact fingerprint")
	}
}
