// Which workshop installs a project, over HTTP (#457).

package pilotreadiness

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
)

type installationOrderDTO struct {
	ID       string            `json:"id"`
	Status   string            `json:"status"`
	Version  int64             `json:"version"`
	Assigns  bool              `json:"assigns"`
	Installs bool              `json:"installs"`
	Actions  []string          `json:"actions"`
	Events   []json.RawMessage `json:"events"`
}

// provesInstallationOrders runs on the project whose furniture A finished: the
// store gives its installation to B, which is not a party of the project.
func provesInstallationOrders(t *testing.T, projectID, store, seller string) {
	t.Helper()
	post := func(token, path string, body map[string]any, version int64, key string, want int) ([]byte, installationOrderDTO) {
		t.Helper()
		headers := map[string]string{"Idempotency-Key": "installation-order-" + key}
		if version > 0 {
			headers["If-Match"] = fmt.Sprintf(`"v%d"`, version)
		}
		status, raw, _ := fx.doWithHeaders(t, http.MethodPost, path, token, body, headers)
		if status != want {
			t.Fatalf("POST %s = %d want %d: %s", path, status, want, raw)
		}
		var out installationOrderDTO
		if err := json.Unmarshal(raw, &out); err != nil {
			t.Fatal(err)
		}
		return raw, out
	}
	const partnership, orders = "45700000-0000-0000-0000-000000000001", "/api/installation-orders"
	installer := fx.b.admin.token
	fx.exec(t, `INSERT INTO organization_relationships (id, source_organization_id, target_organization_id, type, status, capabilities, origin)
		SELECT $1, sales_organization_id, $2, 'installation_partner', 'active', '{installation_order:assign,installation_order:execute}', 'provisioning' FROM projects WHERE id=$3`,
		partnership, fx.b.id, projectID)
	order := map[string]any{"project_id": projectID, "installer": "partner", "relationship_id": partnership, "service_scope": "Cocina", "scheduled_from": "2099-04-01", "scheduled_to": "2099-04-03"}
	with := func(field string, value any) map[string]any {
		out := map[string]any{}
		for k, v := range order {
			out[k] = v
		}
		out[field] = value
		return out
	}
	// The request never says which organization installs.
	for i, wrong := range []map[string]any{with("installer_organization_id", fx.b.id), with("installer", "x"), with("installer", "seller"), with("scheduled_to", "2099-03-01"),
		with("scheduled_from", "abril"), with("project_id", "x"), with("relationship_id", "x"), {}} {
		post(seller, orders, wrong, 0, fmt.Sprintf("wrong-%d", i), http.StatusBadRequest)
	}
	raw, _ := post(seller, orders, with("relationship_id", fx.b.id), 0, "organization-id", http.StatusForbidden)
	wantErrorCode(t, raw, "INSTALLER_NOT_AUTHORIZED")
	for name, token := range map[string]string{"factory": fx.a.admin.token, "installer": installer} {
		post(token, orders, order, 0, name, http.StatusNotFound)
	}
	post(fx.platform.token, orders, order, 0, "platform", http.StatusForbidden)
	list := func(token, query string) int {
		t.Helper()
		var page struct {
			Items []installationOrderDTO `json:"items"`
		}
		fx.decode(t, http.MethodGet, orders+query, token, nil, http.StatusOK, &page)
		return len(page.Items)
	}
	// A partner without an assignment sees nothing.
	if list(installer, "") != 0 {
		t.Fatal("the relationship alone shows work")
	}

	first, created := post(seller, orders, order, 0, "create", http.StatusCreated)
	if again, _ := post(seller, orders, order, 0, "create", http.StatusCreated); string(again) != string(first) {
		t.Fatalf("replay = %s", again)
	}
	if created.Status != "assigned" || !created.Assigns || created.Installs || !slices.Equal(created.Actions, []string{"assign", "plan", "cancel"}) {
		t.Fatalf("created = %s", first)
	}
	raw, _ = post(store, orders, order, 0, "create-again", http.StatusConflict)
	wantErrorCode(t, raw, "INSTALLATION_ORDER_EXISTS")

	path := orders + "/" + created.ID
	theirs := string(fx.want(t, http.MethodGet, path, installer, nil, http.StatusOK))
	for _, private := range []string{"manufactur", "price", "cost", "total", "customer", "quote", fx.a.id} {
		if strings.Contains(theirs, private) {
			t.Errorf("the installer receives %q: %s", private, theirs)
		}
	}
	for _, closed := range []string{"", "/production-releases", "/quote-revisions", "/installation"} {
		if status, raw := fx.do(t, http.MethodGet, "/api/projects/"+projectID+closed, installer, nil); status == http.StatusOK && strings.Contains(string(raw), projectID) {
			t.Errorf("the assignment opened %s: %s", closed, raw)
		}
	}
	fx.want(t, http.MethodGet, path, fx.platform.token, nil, http.StatusForbidden)
	fx.want(t, http.MethodGet, orders+"/nope", store, nil, http.StatusNotFound)
	if list(installer, "?side=installer&state=open") != 1 || list(installer, "?side=assigner") != 0 || list(fx.a.admin.token, "?project_id="+projectID) != 1 || list(seller, "?state=closed") != 0 {
		t.Fatal("lists")
	}
	for _, query := range []string{"?side=x", "?state=x", "?project_id=x", "?cursor=x"} {
		fx.want(t, http.MethodGet, orders+query, store, nil, http.StatusBadRequest)
	}

	post(installer, path+"/accept", map[string]any{}, 0, "no-version", http.StatusPreconditionRequired)
	post(store, path+"/accept", map[string]any{}, 1, "store-accepts", http.StatusForbidden)
	post(fx.a.admin.token, path+"/cancel", map[string]any{"note": "x"}, 1, "factory-cancels", http.StatusForbidden)
	_, accepted := post(installer, path+"/accept", map[string]any{}, 1, "accept", http.StatusOK)
	if accepted.Status != "accepted" || !accepted.Installs || !slices.Equal(accepted.Actions, []string{"decline"}) {
		t.Fatalf("accepted = %+v", accepted)
	}
	provesInstallationWork(t, projectID, path+"/work", store, installer)
	raw, _ = post(seller, path+"/plan", map[string]any{"service_scope": "Cocina y baño"}, 1, "stale", http.StatusConflict)
	wantErrorCode(t, raw, "VERSION_CONFLICT")
	post(seller, path+"/plan", map[string]any{"service_scope": "Cocina y baño"}, 2, "plan", http.StatusOK)
	post(installer, path+"/decline", map[string]any{}, 3, "mute", http.StatusBadRequest)
	if raw, declined := post(installer, path+"/decline", map[string]any{"note": "Sin gente"}, 3, "decline", http.StatusOK); declined.Status != "planning" || declined.Version != 4 || declined.Installs {
		t.Fatalf("declined = %s", raw)
	}
	fx.want(t, http.MethodGet, path, installer, nil, http.StatusNotFound)
	_, own := post(seller, path+"/assign", map[string]any{"installer": "seller"}, 4, "own", http.StatusOK)
	if own.Status != "accepted" || !own.Installs || len(own.Events) != 5 {
		t.Fatalf("own = %+v", own)
	}
	post(seller, path+"/cancel", map[string]any{"note": "Lo hace la fábrica"}, 5, "cancel", http.StatusOK)

	// A workshop that sells and makes assigns its own work, and deletes it.
	var customer, project struct {
		ID string `json:"id"`
	}
	fx.decode(t, http.MethodPost, "/api/customers", installer, map[string]any{"name": "Cliente propio"}, http.StatusCreated, &customer)
	fx.decode(t, http.MethodPost, "/api/projects", installer, map[string]any{"name": "Obra propia", "customer_id": customer.ID, "margin_factor": 1.35, "currency": "MXN"}, http.StatusCreated, &project)
	post(installer, orders, map[string]any{"project_id": project.ID, "installer": "seller"}, 0, "own-project", http.StatusCreated)
	if status, raw := fx.do(t, http.MethodDelete, "/api/projects/"+project.ID, installer, nil); status >= 300 {
		t.Fatalf("delete = %d %s", status, raw)
	}
	if list(installer, "?project_id="+project.ID) != 0 {
		t.Fatal("the order outlived its project")
	}
}

// provesInstallationWork: B works the visits of a project it cannot read.
func provesInstallationWork(t *testing.T, projectID, path, store, installer string) {
	t.Helper()
	read := func() (string, map[string]any) {
		t.Helper()
		raw := fx.want(t, http.MethodGet, path, installer, nil, http.StatusOK)
		var out map[string]any
		if err := json.Unmarshal(raw, &out); err != nil {
			t.Fatal(err)
		}
		return string(raw), out
	}
	text, work := read()
	for _, private := range []string{"manufactur", "price", "cost", "total", "email", "release", fx.a.id} {
		if strings.Contains(text, private) {
			t.Errorf("the installer receives %q: %s", private, text)
		}
	}
	if work["customer_name"] != "Cliente con descuento" || work["job_status"] != "planned" || work["closeout_ready"] != false {
		t.Fatalf("work = %s", text)
	}
	visit := map[string]any{"id": "v1", "date": "2099-04-01", "crew": []string{"Ana"}, "status": "scheduled"}
	job := map[string]any{"id": "ijob-457", "visits": []any{visit}, "field_issues": []any{}, "punch_items": []any{}}
	put := func(token string, want int) string {
		t.Helper()
		return string(fx.want(t, http.MethodPut, path, token, job, want))
	}
	put(fx.a.admin.token, http.StatusConflict)
	put(store, http.StatusConflict)
	put(fx.platform.token, http.StatusForbidden)
	if saved := put(installer, http.StatusOK); !strings.Contains(saved, `"project_id":"`+projectID+`"`) {
		t.Fatalf("saved = %s", saved)
	}
	// Who gave the work follows it from the project, and does not write it.
	inProject := "/api/projects/" + projectID + "/installation"
	if seen := string(fx.want(t, http.MethodGet, inProject, store, nil, http.StatusOK)); !strings.Contains(seen, "ijob-457") {
		t.Fatalf("the store follows %s", seen)
	}
	fx.want(t, http.MethodPut, inProject, store, job, http.StatusConflict)
	fx.want(t, http.MethodPut, inProject, fx.a.admin.token, job, http.StatusConflict)
	fx.want(t, http.MethodGet, inProject, installer, nil, http.StatusNotFound)
	job["visits"] = []any{}
	put(installer, http.StatusBadRequest)
	visit["status"] = "cancelled"
	job["visits"] = []any{visit}
	put(installer, http.StatusOK)

	fx.want(t, http.MethodPost, path+"/closeout", installer, map[string]any{"action": "close"}, http.StatusBadRequest)
	if gates := string(fx.want(t, http.MethodPost, path+"/closeout", installer, map[string]any{"action": "sign_off", "signed_off_by": "Cliente"}, http.StatusConflict)); !strings.Contains(gates, "closeout_checks") {
		t.Fatalf("gates = %s", gates)
	}
	_, work = read()
	units := work["units"].([]any)
	if len(units) == 0 {
		t.Fatal("no furniture to install")
	}
	ids := []string{}
	for _, unit := range units {
		ids = append(ids, unit.(map[string]any)["id"].(string))
	}
	install := map[string]any{"unit_ids": ids}
	wantErrorCode(t, fx.want(t, http.MethodPost, path+"/install-units", installer, install, http.StatusConflict), "INSTALLATION_UNITS_NOT_READY")
	fx.exec(t, `UPDATE project_items SET floor_status='loaded' WHERE project_id=$1`, projectID)
	fx.want(t, http.MethodPost, path+"/install-units", installer, install, http.StatusOK)
	fx.want(t, http.MethodPost, path+"/closeout", installer, map[string]any{"action": "complete_installation"}, http.StatusOK)
	signed := string(fx.want(t, http.MethodPost, path+"/closeout", installer, map[string]any{"action": "sign_off", "signed_off_by": "Cliente"}, http.StatusOK))
	if !strings.Contains(signed, `"job_status":"completed"`) || !strings.Contains(signed, `"signed_off_by":"Cliente"`) || strings.Contains(signed, "closed_at") {
		t.Fatalf("signed = %s", signed)
	}
}
