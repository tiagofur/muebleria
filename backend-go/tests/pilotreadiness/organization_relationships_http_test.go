// Relationships between workshops over HTTP (#453): a factory connects a store
// when it creates it, and two existing workshops connect by proposal and
// acceptance. People never join the other workshop's team.

package pilotreadiness

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
)

type relationshipDTO struct {
	ID     string `json:"id"`
	Type   string `json:"type"`
	Status string `json:"status"`
	Source struct {
		ID string `json:"id"`
	} `json:"source"`
	Target struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	} `json:"target"`
	Capabilities []string `json:"capabilities"`
	TermsVersion int      `json:"terms_version"`
	PendingTerms *struct {
		Capabilities     []string `json:"capabilities"`
		ByOrganizationID string   `json:"proposed_by_organization_id"`
	} `json:"pending_terms"`
	Usable        bool     `json:"usable"`
	OpenWorkCount int      `json:"open_work_count"`
	Actions       []string `json:"actions"`
	StatusReason  *string  `json:"status_reason"`
	Version       int64    `json:"version"`
}

func relationshipRequest(t *testing.T, token, path string, body any, version int64, key string, want int) (relationshipDTO, *http.Response, []byte) {
	t.Helper()
	headers := map[string]string{"Idempotency-Key": key}
	if version > 0 {
		headers["If-Match"] = fmt.Sprintf(`"v%d"`, version)
	}
	status, raw, response := fx.doWithHeaders(t, http.MethodPost, "/api/organization-relationships"+path, token, body, headers)
	if status != want {
		t.Fatalf("POST %s = %d want %d: %s", path, status, want, raw)
	}
	var out relationshipDTO
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out, response, raw
}

func wantErrorCode(t *testing.T, raw []byte, code string) {
	t.Helper()
	var body struct {
		Code string `json:"code"`
	}
	if err := json.Unmarshal(raw, &body); err != nil || body.Code != code {
		t.Fatalf("error = %s want %s", raw, code)
	}
}

func listRelationships(t *testing.T, token, query string) []relationshipDTO {
	t.Helper()
	var page struct {
		Items []relationshipDTO `json:"items"`
	}
	fx.decode(t, http.MethodGet, "/api/organization-relationships"+query, token, nil, http.StatusOK, &page)
	return page.Items
}

func TestOrganizationRelationshipHTTPProposalLifecycle(t *testing.T) {
	proposal := map[string]any{"type": "installation_partner", "counterparty_slug": fx.b.slug,
		"capabilities": []string{"installation_order:execute", "installation_order:assign"}}

	// The command needs a fresh confirmation of the person's identity.
	fx.inviteAndAccept(t, fx.a.admin.token, "relationship-seller@pilot-readiness.test", "vendedor")
	sellerToken := fx.scopedToken(t, "relationship-seller@pilot-readiness.test", fx.a.slug)
	if status, raw := fx.do(t, http.MethodPost, "/api/organization-relationships", sellerToken, proposal); status != http.StatusForbidden {
		t.Fatalf("a seller proposed: %d %s", status, raw)
	}
	fx.want(t, http.MethodGet, "/api/organization-relationships", sellerToken, nil, http.StatusForbidden)
	fx.want(t, http.MethodGet, "/api/sales-network", sellerToken, nil, http.StatusForbidden)
	fx.want(t, http.MethodGet, "/api/organization-relationships", fx.platform.token, nil, http.StatusForbidden)

	fx.pilotStepUp(t, fx.a.admin, fx.mfaFor(t, fx.a.admin), "organization_admin")
	// Another administrator of B: later tests rely on its owner not being
	// confirmed.
	joined := fx.inviteAndAccept(t, fx.b.admin.token, "relationship-admin@pilot-readiness.test", "admin")
	other := pilotUser{id: joined.User.ID, email: joined.User.Email, token: fx.scopedToken(t, "relationship-admin@pilot-readiness.test", fx.b.slug)}
	fx.pilotStepUp(t, other, fx.mfaFor(t, other), "organization_admin")

	missing := map[string]any{"type": "installation_partner", "counterparty_slug": "no-existe-este-taller", "capabilities": []string{"installation_order:assign"}}
	_, _, raw := relationshipRequest(t, fx.a.admin.token, "", missing, 0, "relationship-missing-0001", http.StatusNotFound)
	wantErrorCode(t, raw, "NOT_FOUND")
	foreign := map[string]any{"type": "installation_partner", "counterparty_slug": fx.b.slug, "capabilities": []string{"quote:submit"}}
	relationshipRequest(t, fx.a.admin.token, "", foreign, 0, "relationship-foreign-0001", http.StatusBadRequest)

	invited, response, _ := relationshipRequest(t, fx.a.admin.token, "", proposal, 0, "relationship-propose-0001", http.StatusCreated)
	if invited.Status != "invited" || invited.Usable || invited.Source.ID != fx.a.id || invited.Target.ID != fx.b.id ||
		!slices.Equal(invited.Capabilities, []string{"installation_order:assign", "installation_order:execute"}) ||
		!slices.Equal(invited.Actions, []string{"terminate"}) || response.Header.Get("ETag") != `"v1"` {
		t.Fatalf("invited = %+v etag=%s", invited, response.Header.Get("ETag"))
	}
	replayed, response, _ := relationshipRequest(t, fx.a.admin.token, "", proposal, 0, "relationship-propose-0001", http.StatusCreated)
	if replayed.ID != invited.ID || response.Header.Get("Idempotency-Replayed") != "true" {
		t.Fatalf("replay = %+v", replayed)
	}
	_, _, raw = relationshipRequest(t, fx.a.admin.token, "", proposal, 0, "relationship-propose-0002", http.StatusConflict)
	wantErrorCode(t, raw, "RELATIONSHIP_ALREADY_EXISTS")

	path := "/" + invited.ID
	terms := map[string]any{"terms_version": invited.TermsVersion}
	relationshipRequest(t, other.token, path+":accept", terms, 0, "relationship-accept-0001", http.StatusPreconditionRequired)
	_, _, raw = relationshipRequest(t, fx.a.admin.token, path+":accept", terms, 1, "relationship-accept-0002", http.StatusConflict)
	wantErrorCode(t, raw, "RELATIONSHIP_STATUS_CONFLICT")
	active, _, _ := relationshipRequest(t, other.token, path+":accept", terms, 1, "relationship-accept-0003", http.StatusOK)
	if active.Status != "active" || !active.Usable || active.Version != 2 {
		t.Fatalf("active = %+v", active)
	}
	_, _, raw = relationshipRequest(t, other.token, path+":suspend", map[string]any{"reason": "vacaciones"}, 1, "relationship-suspend-0001", http.StatusConflict)
	wantErrorCode(t, raw, "VERSION_CONFLICT")

	// Support reads and does not commit the workshop.
	support, sessionID := fx.startSupportSession(t, fx.b.id, "revisar un vínculo")
	fx.want(t, http.MethodGet, "/api/organization-relationships"+path, support, nil, http.StatusOK)
	if status, raw := fx.do(t, http.MethodPost, "/api/organization-relationships"+path+":terminate", support, map[string]any{"reason": "x", "open_work_count": 0}); status != http.StatusForbidden {
		t.Fatalf("support terminated a relationship: %d %s", status, raw)
	}
	fx.endSupportSession(t, sessionID)

	suspended, _, _ := relationshipRequest(t, other.token, path+":suspend", map[string]any{"reason": "vacaciones"}, 2, "relationship-suspend-0002", http.StatusOK)
	if suspended.Usable || suspended.StatusReason == nil || *suspended.StatusReason != "vacaciones" || !slices.Contains(suspended.Actions, "reactivate") {
		t.Fatalf("suspended = %+v", suspended)
	}
	relationshipRequest(t, other.token, path+":reactivate", nil, 3, "relationship-reactivate-0001", http.StatusOK)

	// Giving up a permission is immediate; asking for it back waits for the other.
	fewer := map[string]any{"capabilities": []string{"installation_order:assign"}, "valid_to": nil}
	full := map[string]any{"capabilities": proposal["capabilities"], "valid_to": nil}
	relationshipRequest(t, other.token, path+":update-terms", fewer, 0, "relationship-terms-0001", http.StatusPreconditionRequired)
	relationshipRequest(t, other.token, path+":update-terms", map[string]any{"capabilities": []string{"quote:submit"}, "valid_to": nil}, 4, "relationship-terms-0002", http.StatusBadRequest)
	relationshipRequest(t, other.token, path+":update-terms", map[string]any{"capabilities": []string{"installation_order:assign"}}, 4, "relationship-terms-0003", http.StatusBadRequest)
	changed, _, _ := relationshipRequest(t, other.token, path+":update-terms", fewer, 4, "relationship-terms-0004", http.StatusOK)
	if changed.TermsVersion != 2 || len(changed.Capabilities) != 1 || changed.PendingTerms != nil || changed.Version != 5 {
		t.Fatalf("fewer permissions = %+v", changed)
	}
	replayed, response, _ = relationshipRequest(t, other.token, path+":update-terms", fewer, 4, "relationship-terms-0004", http.StatusOK)
	if replayed.Version != 5 || response.Header.Get("Idempotency-Replayed") != "true" {
		t.Fatalf("replay = %+v", replayed)
	}
	waiting, _, _ := relationshipRequest(t, other.token, path+":update-terms", full, 5, "relationship-terms-0005", http.StatusOK)
	if waiting.TermsVersion != 2 || len(waiting.Capabilities) != 1 || waiting.PendingTerms == nil || waiting.PendingTerms.ByOrganizationID != fx.b.id ||
		len(waiting.PendingTerms.Capabilities) != 2 || slices.Contains(waiting.Actions, "accept_terms") {
		t.Fatalf("more permissions = %+v", waiting)
	}
	_, _, raw = relationshipRequest(t, other.token, path+":accept-terms", map[string]any{"terms_version": 3}, 6, "relationship-terms-0006", http.StatusConflict)
	wantErrorCode(t, raw, "RELATIONSHIP_STATUS_CONFLICT")
	relationshipRequest(t, fx.a.admin.token, path+":decline-terms", nil, 6, "relationship-terms-0007", http.StatusOK)
	relationshipRequest(t, fx.a.admin.token, path+":update-terms", full, 7, "relationship-terms-0008", http.StatusOK)
	accepted, _, _ := relationshipRequest(t, other.token, path+":accept-terms", map[string]any{"terms_version": 3}, 8, "relationship-terms-0009", http.StatusOK)
	if accepted.TermsVersion != 3 || len(accepted.Capabilities) != 2 || accepted.PendingTerms != nil || accepted.Version != 9 {
		t.Fatalf("accepted = %+v", accepted)
	}

	_, _, raw = relationshipRequest(t, fx.a.admin.token, path+":terminate", map[string]any{"reason": "fin", "open_work_count": 7}, 9, "relationship-terminate-0001", http.StatusConflict)
	wantErrorCode(t, raw, "RELATIONSHIP_OPEN_WORK")
	terminated, _, _ := relationshipRequest(t, fx.a.admin.token, path+":terminate", map[string]any{"reason": "fin", "open_work_count": 0}, 9, "relationship-terminate-0002", http.StatusOK)
	if terminated.Status != "terminated" || len(terminated.Actions) != 0 {
		t.Fatalf("terminated = %+v", terminated)
	}
	for _, token := range []string{fx.a.admin.token, other.token} {
		if items := listRelationships(t, token, "?status=terminated&type=installation_partner"); len(items) != 1 || items[0].ID != invited.ID {
			t.Fatalf("history = %+v", items)
		}
		// The trail of each workshop answers for this relationship (#1917).
		var trail struct {
			Items []struct {
				EventType string `json:"event_type"`
				ActorName string `json:"actor_name"`
				Sentence  string `json:"sentence"`
			} `json:"items"`
		}
		body := fx.want(t, http.MethodGet, "/api/org/audit?relationshipId="+invited.ID, token, nil, http.StatusOK)
		var generic map[string]json.RawMessage
		if err := json.Unmarshal(body, &generic); err != nil {
			t.Fatal(err)
		}
		if raw, ok := generic["events"]; ok {
			generic["items"] = raw
		}
		if err := json.Unmarshal(generic["items"], &trail.Items); err != nil {
			t.Fatalf("%v: %s", err, body)
		}
		if len(trail.Items) != 10 || trail.Items[0].EventType != "relationship_terminated" {
			t.Fatalf("trail = %s", body)
		}
		if token == other.token && (trail.Items[0].ActorName != "Una persona de otro taller" || strings.Contains(string(body), fx.a.admin.email)) {
			t.Fatalf("the trail names a person of the other workshop: %s", body)
		}
	}
	for _, query := range []string{"?status=nope", "?type=nope", "?limit=0", "?cursor=nope"} {
		fx.want(t, http.MethodGet, "/api/organization-relationships"+query, fx.a.admin.token, nil, http.StatusBadRequest)
	}
	fx.want(t, http.MethodGet, "/api/organization-relationships/nope", fx.a.admin.token, nil, http.StatusNotFound)
}

func TestOrganizationRelationshipHTTPProvisionedStoreIsConnected(t *testing.T) {
	var created struct {
		Organization struct {
			ID   string `json:"id"`
			Slug string `json:"slug"`
		} `json:"organization"`
	}
	fx.decode(t, http.MethodPost, "/api/organizations", fx.a.admin.token, map[string]any{
		"name": "Tienda Vinculada", "slug": "tienda-vinculada", "type": "store", "license_plan": "none",
	}, http.StatusCreated, &created)

	matching := func(items []relationshipDTO) []relationshipDTO {
		return slices.DeleteFunc(items, func(item relationshipDTO) bool { return item.Target.ID != created.Organization.ID })
	}
	items := matching(listRelationships(t, fx.a.admin.token, "?type=sales_channel"))
	if len(items) != 1 || items[0].Status != "active" || !items[0].Usable || items[0].Source.ID != fx.a.id ||
		!slices.Contains(items[0].Capabilities, "manufacturing_order:create") {
		t.Fatalf("the factory sees %+v", items)
	}
	storeToken := fx.scopedToken(t, fx.a.admin.email, created.Organization.Slug)
	if seen := listRelationships(t, storeToken, ""); len(seen) != 1 || seen[0].ID != items[0].ID {
		t.Fatalf("the store sees %+v", seen)
	}
	// The summary of the network is of the factory (#459).
	stores := func(token string) map[string]string {
		var network struct {
			Partners []struct {
				Store struct {
					ID string `json:"id"`
				} `json:"store"`
				Status string `json:"status"`
			} `json:"partners"`
		}
		fx.decode(t, http.MethodGet, "/api/sales-network", token, nil, http.StatusOK, &network)
		out := map[string]string{}
		for _, partner := range network.Partners {
			out[partner.Store.ID] = partner.Status
		}
		return out
	}
	if got := stores(fx.a.admin.token); got[created.Organization.ID] != "active" {
		t.Fatalf("the network of the factory: %v", got)
	}
	if got := stores(storeToken); len(got) != 0 {
		t.Fatalf("the store has a network: %v", got)
	}
	if got := stores(fx.b.admin.token); got[created.Organization.ID] != "" {
		t.Fatalf("a stranger reads the store: %v", got)
	}
	// Another factory does not learn that the store exists.
	if others := matching(listRelationships(t, fx.b.admin.token, "")); len(others) != 0 {
		t.Fatalf("a stranger sees %+v", others)
	}
	fx.want(t, http.MethodGet, "/api/organization-relationships/"+items[0].ID, fx.b.admin.token, nil, http.StatusNotFound)
}

// A person of the store, who never joins the factory's team, creates work for
// it: the relationship decides, and not the memberships or a known id.
func TestOrganizationRelationshipHTTPStoreCreatesWorkForItsFactory(t *testing.T) {
	var created struct {
		Organization struct {
			ID   string `json:"id"`
			Slug string `json:"slug"`
		} `json:"organization"`
	}
	fx.decode(t, http.MethodPost, "/api/organizations", fx.a.admin.token, map[string]any{
		"name": "Tienda Con Fábrica", "slug": "tienda-con-fabrica", "type": "store", "license_plan": "none",
	}, http.StatusCreated, &created)
	storeID := created.Organization.ID
	ownerToken := fx.scopedToken(t, fx.a.admin.email, created.Organization.Slug)
	fx.inviteAndAccept(t, ownerToken, "store-seller@pilot-readiness.test", "vendedor")
	seller := fx.scopedToken(t, "store-seller@pilot-readiness.test", created.Organization.Slug)

	var customer struct {
		ID string `json:"id"`
	}
	fx.decode(t, http.MethodPost, "/api/customers", seller, map[string]any{"name": "Cliente de tienda"}, http.StatusCreated, &customer)
	var factories []map[string]string
	fx.decode(t, http.MethodGet, "/api/manufacturers", seller, nil, http.StatusOK, &factories)
	if len(factories) != 1 || factories[0]["id"] != fx.a.id || len(factories[0]) != 2 {
		t.Fatalf("factories = %+v", factories)
	}
	fx.want(t, http.MethodGet, "/api/manufacturers", fx.platform.token, nil, http.StatusForbidden)

	project := func(name, factoryID string) map[string]any {
		return map[string]any{"name": name, "customer_id": customer.ID, "margin_factor": 1.35, "labor_fixed_cost": 100,
			"currency": "MXN", "manufacturing_organization_id": factoryID}
	}
	count := func() int64 {
		n, _ := toInt(fx.queryRow(t, `SELECT count(*) AS n FROM projects WHERE organization_id=$1`, storeID)["n"])
		return n
	}
	var work struct {
		ID      string `json:"id"`
		Factory string `json:"manufacturing_organization_id"`
	}
	fx.decode(t, http.MethodPost, "/api/projects", seller, project("Obra de tienda", ""), http.StatusCreated, &work)
	if work.Factory != fx.a.id {
		t.Fatalf("factory = %s", work.Factory)
	}
	relationship := listRelationships(t, ownerToken, "?status=active")[0]
	stored := fx.queryRow(t, `SELECT sales_organization_id::text AS sales, manufacturing_relationship_id::text AS relationship FROM projects WHERE id=$1`, work.ID)
	if stored["sales"] != storeID || stored["relationship"] != relationship.ID {
		t.Fatalf("stored = %+v", stored)
	}
	fx.want(t, http.MethodPost, "/api/projects", seller, project("Obra elegida", fx.a.id), http.StatusCreated)
	fx.want(t, http.MethodGet, "/api/projects/"+work.ID, fx.a.admin.token, nil, http.StatusOK)
	fx.want(t, http.MethodGet, "/api/projects/"+work.ID, fx.b.admin.token, nil, http.StatusNotFound)

	// B is a real factory without a relationship; the other id does not exist.
	var answers []string
	for _, factoryID := range []string{fx.b.id, "99999999-9999-4999-8999-999999999999"} {
		raw := fx.want(t, http.MethodPost, "/api/projects", seller, project("Obra ajena", factoryID), http.StatusForbidden)
		wantErrorCode(t, raw, "FACTORY_NOT_AUTHORIZED")
		var body struct {
			Message string `json:"message"`
		}
		if err := json.Unmarshal(raw, &body); err != nil {
			t.Fatal(err)
		}
		answers = append(answers, body.Message)
	}
	if answers[0] != answers[1] {
		t.Fatalf("the answer tells which factory exists: %v", answers)
	}

	// The owner belongs to both teams, and that no longer matters.
	fx.pilotStepUp(t, fx.a.admin, fx.mfaFor(t, fx.a.admin), "organization_admin")
	before := count()
	suspended, _, _ := relationshipRequest(t, fx.a.admin.token, "/"+relationship.ID+":suspend", map[string]any{"reason": "pausa"}, relationship.Version, "store-work-suspend-0001", http.StatusOK)
	for _, token := range []string{seller, ownerToken} {
		for _, factoryID := range []string{"", fx.a.id} {
			wantErrorCode(t, fx.want(t, http.MethodPost, "/api/projects", token, project("Obra tardía", factoryID), http.StatusForbidden), "FACTORY_NOT_AUTHORIZED")
		}
	}
	fx.decode(t, http.MethodGet, "/api/manufacturers", seller, nil, http.StatusOK, &factories)
	if len(factories) != 0 {
		t.Fatalf("a suspended factory is offered: %+v", factories)
	}
	relationshipRequest(t, fx.a.admin.token, "/"+relationship.ID+":terminate", map[string]any{"reason": "fin", "open_work_count": suspended.OpenWorkCount}, suspended.Version, "store-work-terminate-0001", http.StatusOK)
	fx.want(t, http.MethodPost, "/api/projects", seller, project("Obra tardía", ""), http.StatusForbidden)
	if after := count(); after != before {
		t.Fatalf("refused work was persisted: %d, was %d", after, before)
	}
	// What was created keeps its factory.
	kept := fx.queryRow(t, `SELECT manufacturing_organization_id::text AS factory, manufacturing_relationship_id::text AS relationship FROM projects WHERE id=$1`, work.ID)
	if kept["factory"] != fx.a.id || kept["relationship"] != relationship.ID {
		t.Fatalf("history = %+v", kept)
	}
	fx.want(t, http.MethodGet, "/api/projects/"+work.ID, fx.a.admin.token, nil, http.StatusOK)
	fx.want(t, http.MethodGet, "/api/projects/"+work.ID, seller, nil, http.StatusOK)
}
