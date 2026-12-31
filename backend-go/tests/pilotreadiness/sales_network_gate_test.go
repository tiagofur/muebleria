// Gate B of #462: the network of a factory, its store and an installer, from
// the first invitation to the finished installation, over the real router,
// PostgreSQL and the application role. docs/pilot-readiness.md maps each step.

package pilotreadiness

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"
)

// networkGate is what one step leaves for the next ones.
type networkGate struct {
	storeID, storeSlug                      string
	owner                                   string // administers the store and the factory
	admin, seller                           pilotUser
	relationship, subscription, publication string
	module                                  string // the copy of the store of a published piece
	project, quote, order, installation     string
	version                                 int64 // of the order
	partner, stranger, second               pilotOrg
	installerRelationship                   relationshipDTO
}

func TestSalesNetworkGate(t *testing.T) {
	products := seedPricedFurniture(t)
	g := &networkGate{}
	for _, step := range []struct {
		name string
		run  func(*testing.T, *networkGate)
	}{
		{"FactoryProvisionsAConnectedStore", networkStore},
		{"FactoryPublishesCatalogAndPrices", func(t *testing.T, g *networkGate) { networkCatalog(t, g, products) }},
		{"SellerQuotesWithThePinnedVersion", networkQuote},
		{"OnlyARelatedFactoryReceivesTheOrder", networkFactoryChoice},
		{"DoubleClickCreatesOneOrder", networkDoubleClick},
		{"FactoryAsksAndAccepts", networkConversation},
		{"NewVersionsDoNotTouchWhatWasSent", func(t *testing.T, g *networkGate) { networkNewVersions(t, g, products) }},
		{"StoreReadsNothingPrivateOfTheFactory", networkPrivacy},
		{"PartnerInstallsOnlyWhatItWasGiven", networkInstallation},
		{"StrangerFindsNothing", networkStranger},
		{"DatabaseAloneKeepsWorkshopsApart", networkDirectSQL},
		{"SuspendedRelationshipStopsNewWorkAndKeepsHistory", networkSuspendedRelationship},
		{"SuspendedOrganizationStopsAtOnce", networkSuspendedOrganization},
		{"TwoFactoriesRequireAChoice", networkTwoFactories},
		{"GenericSaveKeepsTheFactoryAndTheOrder", networkGenericSave},
		{"ListsDoNotSlowDownWithTheRows", networkVolume},
	} {
		if !t.Run(step.name, func(t *testing.T) { step.run(t, g) }) {
			t.Fatalf("%s failed: the next steps depend on it", step.name)
		}
	}
}

func networkPost(t *testing.T, token, path string, body any, version int64, key string, want int) []byte {
	t.Helper()
	headers := map[string]string{"Idempotency-Key": "network-gate-" + key}
	if version > 0 {
		headers["If-Match"] = fmt.Sprintf(`"v%d"`, version)
	}
	status, raw, _ := fx.doWithHeaders(t, http.MethodPost, path, token, body, headers)
	if status != want {
		t.Fatalf("POST %s = %d want %d: %s", path, status, want, raw)
	}
	return raw
}

func networkDecode(t *testing.T, raw []byte, dst any) {
	t.Helper()
	if err := json.Unmarshal(raw, dst); err != nil {
		t.Fatalf("%v: %s", err, raw)
	}
}

func networkCount(t *testing.T, sql string, args ...any) int64 {
	t.Helper()
	n, _ := toInt(fx.queryRow(t, sql, args...)["n"])
	return n
}

func networkStore(t *testing.T, g *networkGate) {
	var created struct {
		Organization struct {
			ID   string `json:"id"`
			Slug string `json:"slug"`
		} `json:"organization"`
	}
	fx.decode(t, http.MethodPost, "/api/organizations", fx.a.admin.token, map[string]any{
		"name": "Tienda Gate B", "slug": "tienda-gate-b", "type": "store", "license_plan": "none",
	}, http.StatusCreated, &created)
	g.storeID, g.storeSlug = created.Organization.ID, created.Organization.Slug
	g.owner = fx.scopedToken(t, fx.a.admin.email, g.storeSlug)
	join := func(email, role string) pilotUser {
		joined := fx.inviteAndAccept(t, g.owner, email, role)
		return pilotUser{id: joined.User.ID, email: email, token: fx.scopedToken(t, email, g.storeSlug)}
	}
	g.admin = join("gate-b-admin@pilot-readiness.test", "admin")
	g.seller = join("gate-b-seller@pilot-readiness.test", "vendedor")
	if n := networkCount(t, `SELECT count(*) AS n FROM memberships WHERE user_id = ANY($1::uuid[]) AND organization_id <> $2`,
		[]string{g.admin.id, g.seller.id}, g.storeID); n != 0 {
		t.Fatalf("the people of the store have %d memberships somewhere else", n)
	}
	related := listRelationships(t, g.admin.token, "?status=active")
	if len(related) != 1 || related[0].Source.ID != fx.a.id || related[0].Target.ID != g.storeID || !related[0].Usable {
		t.Fatalf("relationships = %+v", related)
	}
	g.relationship = related[0].ID
}

// networkPrices puts a price list of the factory in force for the store.
func networkPrices(t *testing.T, g *networkGate, publication string, factor float64, policyVersion int, key string) {
	t.Helper()
	factory := fx.a.admin.token
	book, _, _ := priceBookCommand(t, http.MethodPost, factory, "", map[string]any{"publication_id": publication, "name": "PRIVADA-" + key, "currency": "MXN", "factor": factor}, 0, "network-gate-book-"+key, http.StatusCreated)
	var review priceReviewDTO
	fx.decode(t, http.MethodGet, "/api/factory-price-books/"+book.Summary.ID+"/review", factory, nil, http.StatusOK, &review)
	priceBookCommand(t, http.MethodPost, factory, "/"+book.Summary.ID+":activate", map[string]any{"basis_fingerprint": review.BasisFingerprint}, 1, "network-gate-activate-"+key, http.StatusOK)
	networkPost(t, factory, "/api/partner-prices", map[string]any{"relationship_id": g.relationship, "expected_version": policyVersion, "price_book_id": book.Summary.ID,
		"discount_percent": 0, "payment_terms": "30 días"}, 0, "terms-"+key, http.StatusCreated)
}

func networkCatalog(t *testing.T, g *networkGate, products []string) {
	published := publishPilotCatalogOf(t, "network-gate-v1", products)
	g.publication = published.ID
	networkPrices(t, g, published.ID, 1.4, 0, "v1")
	subscription, _ := catalogSubscriptionCommand(t, g.admin.token, "", map[string]any{"relationship_id": g.relationship, "publication_id": published.ID}, 0, "network-gate-subscribe", http.StatusCreated)
	g.subscription = subscription.ID
	networkPost(t, g.admin.token, "/api/store-retail-policies", map[string]any{"relationship_id": g.relationship, "expected_version": 0, "currency": "MXN", "markup_percent": 50,
		"rounding": 10, "seller_discount_percent": 5, "manager_discount_percent": 15}, 0, "retail", http.StatusCreated)
	var copies struct {
		Items []struct {
			ModuleID string `json:"module_id"`
			Linkable bool   `json:"linkable"`
			Code     string `json:"code"`
		} `json:"items"`
	}
	fx.decode(t, http.MethodGet, "/api/catalog-subscriptions/"+g.subscription+"/copies?limit=100", g.admin.token, nil, http.StatusOK, &copies)
	for _, item := range copies.Items {
		if item.Code == "P455-0" && item.Linkable {
			g.module = item.ModuleID
		}
	}
	if g.module == "" {
		t.Fatalf("copies = %+v", copies)
	}
	catalogSubscriptionCommand(t, g.admin.token, "/"+g.subscription+":decide-copies", map[string]any{"publication_id": published.ID,
		"decisions": []map[string]any{{"module_id": g.module, "decision": "linked", "expected_version": 0}}}, 0, "network-gate-link", http.StatusOK)
}

// networkSale quotes one piece for a new customer and the customer accepts it.
func networkSale(t *testing.T, g *networkGate, key string) (project, quote string) {
	t.Helper()
	var customer, created, quoted struct {
		ID string `json:"id"`
	}
	fx.decode(t, http.MethodPost, "/api/customers", g.seller.token, map[string]any{"name": "Cliente reservado " + key}, http.StatusCreated, &customer)
	fx.decode(t, http.MethodPost, "/api/projects", g.seller.token, map[string]any{"name": "Obra de la red " + key, "customer_id": customer.ID,
		"margin_factor": 1.35, "currency": "MXN"}, http.StatusCreated, &created)
	line := fmt.Sprint(fx.queryRow(t, `SELECT gen_random_uuid()::text AS id`)["id"])
	fx.exec(t, `INSERT INTO project_items (id, project_id, module_id, quantity, organization_id) SELECT $1, $2, id, 1, organization_id FROM modules WHERE id=$3`, line, created.ID, g.module)
	fx.exec(t, `INSERT INTO project_item_choices (project_item_id, option_group_code, choice_entity_id, organization_id)
		SELECT $1, 'CUERPO_455', b.id, b.organization_id FROM material_boards b JOIN modules m ON m.organization_id=b.organization_id WHERE m.id=$2 AND b.code='PRECIO-455'`, line, g.module)
	quotes := "/api/projects/" + created.ID + "/quote-revisions"
	networkDecode(t, networkPost(t, g.seller.token, quotes, map[string]any{}, 0, "quote-"+key, http.StatusCreated), &quoted)
	for _, step := range []string{"publish", "accept"} {
		networkPost(t, g.admin.token, quotes+"/"+quoted.ID+":"+step, map[string]any{}, 0, step+"-"+key, http.StatusOK)
	}
	return created.ID, quoted.ID
}

func networkQuote(t *testing.T, g *networkGate) {
	g.project, g.quote = networkSale(t, g, "uno")
	if stored := fx.queryRow(t, `SELECT manufacturing_organization_id::text AS factory, manufacturing_relationship_id::text AS relationship FROM projects WHERE id=$1`, g.project); stored["factory"] != fx.a.id || stored["relationship"] != g.relationship {
		t.Fatalf("project = %+v", stored)
	}
}

func networkOrder(g *networkGate, quote string) map[string]any {
	return map[string]any{"relationship_id": g.relationship, "quote_revision_id": quote, "requested_date": "2099-03-04", "note": "Para marzo"}
}

func networkFactoryChoice(t *testing.T, g *networkGate) {
	for i, id := range []string{fx.a.id, fx.b.id, "99999999-9999-4999-8999-999999999999"} {
		body := networkOrder(g, g.quote)
		body["relationship_id"] = id
		wantErrorCode(t, networkPost(t, g.seller.token, "/api/manufacturing-orders", body, 0, fmt.Sprintf("wrong-factory-%d", i), http.StatusForbidden), "FACTORY_NOT_AUTHORIZED")
	}
	if n := networkCount(t, `SELECT count(*) AS n FROM manufacturing_orders WHERE project_id=$1`, g.project); n != 0 {
		t.Fatalf("a refused order left %d rows", n)
	}
}

// networkDoubleClick sends the order from many windows at the same time: some
// repeat the request and others press the button again.
func networkDoubleClick(t *testing.T, g *networkGate) {
	body, err := json.Marshal(networkOrder(g, g.quote))
	if err != nil {
		t.Fatal(err)
	}
	const sends = 12
	statuses, answers := make([]int, sends), make([][]byte, sends)
	start := make(chan struct{})
	var wait sync.WaitGroup
	for i := range sends {
		key := "network-gate-click-same"
		if i%3 == 0 {
			key = fmt.Sprintf("network-gate-click-%d", i)
		}
		wait.Go(func() {
			request, err := http.NewRequest(http.MethodPost, fx.base+"/api/manufacturing-orders", bytes.NewReader(body))
			if err != nil {
				return
			}
			request.Header.Set("Content-Type", "application/json")
			request.Header.Set("Authorization", "Bearer "+g.seller.token)
			request.Header.Set("Idempotency-Key", key)
			<-start
			response, err := http.DefaultClient.Do(request)
			if err != nil {
				return
			}
			defer response.Body.Close()
			statuses[i] = response.StatusCode
			answers[i], _ = io.ReadAll(response.Body)
		})
	}
	close(start)
	wait.Wait()
	for i, status := range statuses {
		var answer struct {
			ID string `json:"id"`
		}
		switch status {
		case http.StatusCreated:
			networkDecode(t, answers[i], &answer)
			if g.order != "" && answer.ID != g.order {
				t.Errorf("two orders: %s and %s", g.order, answer.ID)
			}
			g.order = answer.ID
		case http.StatusConflict: // the order of another window, or its request still running
		default:
			t.Errorf("send %d = %d %s", i, status, answers[i])
		}
	}
	if g.order == "" {
		t.Fatal("nobody sent the order")
	}
	for what, sql := range map[string]string{
		"orders":      `SELECT count(*) AS n FROM manufacturing_orders WHERE project_id=$1`,
		"submissions": `SELECT count(*) AS n FROM manufacturing_order_submissions s JOIN manufacturing_orders o ON o.id=s.order_id WHERE o.project_id=$1`,
		"events":      `SELECT count(*) AS n FROM manufacturing_order_events e JOIN manufacturing_orders o ON o.id=e.order_id WHERE o.project_id=$1`,
		// One event for each workshop whose trail has it.
		"trail": `SELECT CASE WHEN count(*)=0 THEN 0 ELSE 1 + count(*) - count(DISTINCT organization_id) END AS n FROM security_audit_events
			WHERE event_type='relationship_order_submitted' AND details->>'project_id'=$1`,
	} {
		if n := networkCount(t, sql, g.project); n != 1 {
			t.Errorf("%s = %d want 1", what, n)
		}
	}
	g.version = 1
}

func (g *networkGate) move(t *testing.T, token, step string, body map[string]any) manufacturingOrderDTO {
	t.Helper()
	var out manufacturingOrderDTO
	networkDecode(t, networkPost(t, token, "/api/manufacturing-orders/"+g.order+"/"+step, body, g.version, fmt.Sprintf("%s-%d", step, g.version), http.StatusOK), &out)
	g.version = out.Version
	return out
}

func networkConversation(t *testing.T, g *networkGate) {
	factory := fx.a.admin.token
	path := "/api/manufacturing-orders/" + g.order
	if text := string(fx.want(t, http.MethodGet, path, factory, nil, http.StatusOK)); strings.Contains(text, "Cliente reservado") || strings.Contains(text, "customer") || strings.Contains(text, "retail") {
		t.Fatalf("the factory receives what the store keeps: %s", text)
	}
	g.move(t, factory, "start-review", map[string]any{})
	g.move(t, factory, "request-clarification", map[string]any{"note": "¿Con zócalo?"})
	g.move(t, g.seller.token, "respond", map[string]any{"quote_revision_id": g.quote, "note": "Sí"})
	g.move(t, factory, "start-review", map[string]any{})
	g.move(t, factory, "accept", map[string]any{"note": "Tres semanas"})
	if done := g.move(t, factory, "schedule", map[string]any{"committed_date": "2099-03-04"}); done.Status != "scheduled" || len(done.Submissions) != 2 {
		t.Fatalf("scheduled = %+v", done)
	}
}

// networkNewVersions: what was sent is the same, byte by byte, for both.
func networkNewVersions(t *testing.T, g *networkGate, products []string) {
	order, quotes := "/api/manufacturing-orders/"+g.order, "/api/projects/"+g.project+"/quote-revisions"
	read := func() []string {
		return []string{
			string(fx.want(t, http.MethodGet, order, g.admin.token, nil, http.StatusOK)),
			string(fx.want(t, http.MethodGet, order, fx.a.admin.token, nil, http.StatusOK)),
			string(fx.want(t, http.MethodGet, quotes, g.admin.token, nil, http.StatusOK)),
			string(fx.want(t, http.MethodGet, "/api/store-prices/"+g.relationship, g.admin.token, nil, http.StatusOK)),
		}
	}
	before := read()
	// The store sells the first piece, which stays the same in both versions: it
	// keeps a price while the store does not move to the new one.
	fx.exec(t, `UPDATE modules SET name='Mueble cambiado' WHERE id=$1`, products[1])
	second := publishPilotCatalogOf(t, "network-gate-v2", products)
	if second.ID == g.publication {
		t.Fatal("the factory did not publish a new version")
	}
	networkPrices(t, g, second.ID, 2, 1, "v2")
	after := read()
	for i, name := range []string{"order of the store", "order of the factory", "quote"} {
		if before[i] != after[i] {
			t.Errorf("%s changed:\n%s\n%s", name, before[i], after[i])
		}
	}
	if before[3] == after[3] {
		t.Error("the new prices are not in force: the comparison proves nothing")
	}
}

func networkPrivacy(t *testing.T, g *networkGate) {
	for _, person := range []pilotUser{g.admin, g.seller} {
		for _, path := range []string{"/api/factory-price-books", "/api/partner-prices", "/api/partner-prices/" + g.relationship + "/costs",
			"/api/catalog-publications/" + g.publication + "/products", "/api/catalog-publications/" + g.publication + "/review"} {
			if status, raw := fx.do(t, http.MethodGet, path, person.token, nil); status != http.StatusForbidden && status != http.StatusNotFound {
				t.Errorf("%s reads %s: %d %s", person.email, path, status, truncate(raw))
			}
		}
		var document any
		networkDecode(t, fx.want(t, http.MethodGet, "/api/manufacturing-orders/"+g.order, person.token, nil, http.StatusOK), &document)
		keys := map[string]bool{}
		jsonKeys(document, keys)
		for key := range keys {
			for _, private := range []string{"cost", "bom", "part", "cnc", "machin", "margin", "supplier", "internal", "price_book", "factor", "discount"} {
				if strings.Contains(strings.ReplaceAll(key, "factory", ""), private) {
					t.Errorf("%s receives %q of the order", person.email, key)
				}
			}
		}
		if text := string(fx.want(t, http.MethodGet, "/api/store-prices", g.admin.token, nil, http.StatusOK)); strings.Contains(text, "PRIVADA") {
			t.Errorf("the store reads the name of the list: %s", text)
		}
	}
	// The trail of the store does not name the people of the factory.
	if trail := string(fx.want(t, http.MethodGet, "/api/org/audit", g.admin.token, nil, http.StatusOK)); strings.Contains(trail, "PRIVADA") {
		t.Errorf("the trail of the store has private data of the factory: %s", trail)
	}
}

func networkOrg(t *testing.T, name, slug string) pilotOrg {
	t.Helper()
	created, err := fx.createPilotOrg(name, slug, slug+"@pilot-readiness.test", "MXN", 1.35, 100, "saw-guillotine", true, strings.ToUpper(slug), "Tablero "+name,
		"Cliente "+name, "cliente-"+slug+"@pilot-readiness.test", "Obra "+name)
	if err != nil {
		t.Fatal(err)
	}
	return created
}

// networkConnect makes two workshops agree, each one with its own person.
func networkConnect(t *testing.T, source, target pilotUser, targetSlug, kind string, capabilities []string, key string) relationshipDTO {
	t.Helper()
	fx.pilotStepUp(t, source, fx.mfaFor(t, source), "organization_admin")
	fx.pilotStepUp(t, target, fx.mfaFor(t, target), "organization_admin")
	invited, _, _ := relationshipRequest(t, source.token, "", map[string]any{"type": kind, "counterparty_slug": targetSlug, "capabilities": capabilities}, 0, "network-gate-propose-"+key, http.StatusCreated)
	active, _, _ := relationshipRequest(t, target.token, "/"+invited.ID+":accept", map[string]any{"terms_version": invited.TermsVersion}, invited.Version, "network-gate-accept-"+key, http.StatusOK)
	if !active.Usable {
		t.Fatalf("relationship = %+v", active)
	}
	return active
}

func networkInstallation(t *testing.T, g *networkGate) {
	for _, step := range []string{"start-production", "mark-ready", "complete"} {
		g.move(t, fx.a.admin.token, step, map[string]any{})
	}
	g.partner = networkOrg(t, "Instalador Gate B", "gate-b-partner")
	installer := g.partner.admin.token
	g.installerRelationship = networkConnect(t, g.admin, g.partner.admin, g.partner.slug, "installation_partner", []string{"installation_order:assign", "installation_order:execute"}, "installer")

	const orders = "/api/installation-orders"
	var created installationOrderDTO
	networkDecode(t, networkPost(t, g.seller.token, orders, map[string]any{"project_id": g.project, "installer": "partner", "relationship_id": g.installerRelationship.ID,
		"service_scope": "Cocina", "scheduled_from": "2099-04-01", "scheduled_to": "2099-04-03"}, 0, "install", http.StatusCreated), &created)
	g.installation = created.ID
	path := orders + "/" + created.ID
	list := func() int {
		var page struct {
			Items []json.RawMessage `json:"items"`
		}
		fx.decode(t, http.MethodGet, orders, installer, nil, http.StatusOK, &page)
		return len(page.Items)
	}
	if list() != 1 {
		t.Fatal("the partner reads more or less than what it was given")
	}
	networkPost(t, installer, path+"/accept", map[string]any{}, 1, "install-accept", http.StatusOK)
	// The work of #303: a visit, a problem found there and a pending detail.
	visit := map[string]any{"id": "v1", "date": "2099-04-01", "crew": []string{"Ana"}, "status": "scheduled"}
	job := map[string]any{"id": "ijob-gate-b", "visits": []any{visit}, "field_issues": []any{}, "punch_items": []any{}}
	fx.want(t, http.MethodPut, path+"/work", installer, job, http.StatusOK)
	fx.want(t, http.MethodPut, path+"/work", g.admin.token, job, http.StatusConflict)
	for _, closed := range []string{"/api/projects/" + g.project, "/api/projects/" + g.project + "/installation", "/api/manufacturing-orders/" + g.order} {
		fx.want(t, http.MethodGet, closed, installer, nil, http.StatusNotFound)
	}
	visit["status"] = "cancelled"
	fx.want(t, http.MethodPut, path+"/work", installer, job, http.StatusOK)

	// Given to somebody else, the partner reads nothing at once.
	networkPost(t, g.seller.token, path+"/assign", map[string]any{"installer": "seller", "note": "Lo hacemos nosotros"}, 2, "install-reassign", http.StatusOK)
	for _, gone := range []string{path, path + "/work"} {
		fx.want(t, http.MethodGet, gone, installer, nil, http.StatusNotFound)
	}
	if list() != 0 {
		t.Fatal("the partner keeps the work of another")
	}
}

func networkStranger(t *testing.T, g *networkGate) {
	g.stranger = networkOrg(t, "Taller Ajeno Gate B", "gate-b-stranger")
	token := g.stranger.admin.token
	for _, path := range []string{
		"/api/organization-relationships/" + g.relationship, "/api/organization-relationships/" + g.installerRelationship.ID,
		"/api/catalog-subscriptions/" + g.subscription, "/api/catalog-publications/" + g.publication,
		"/api/manufacturing-orders/" + g.order, "/api/installation-orders/" + g.installation, "/api/installation-orders/" + g.installation + "/work",
		"/api/projects/" + g.project, "/api/projects/" + g.project + "/installation",
	} {
		fx.want(t, http.MethodGet, path, token, nil, http.StatusNotFound)
	}
	for _, path := range []string{"/api/organization-relationships", "/api/manufacturing-orders", "/api/installation-orders", "/api/catalog-subscriptions", "/api/partner-prices",
		"/api/catalog-publications", "/api/projects", "/api/customers", "/api/org/audit"} {
		text := string(fx.want(t, http.MethodGet, path, token, nil, http.StatusOK))
		for _, id := range []string{g.storeID, g.relationship, g.order, g.installation, g.project, g.subscription, g.publication, "Cliente reservado"} {
			if strings.Contains(text, id) {
				t.Errorf("a stranger reads %s in %s", id, path)
			}
		}
	}
	for i, path := range []string{"/start-review", "/accept", "/cancel"} {
		networkPost(t, token, "/api/manufacturing-orders/"+g.order+path, map[string]any{"note": "x"}, g.version, fmt.Sprintf("stranger-%d", i), http.StatusNotFound)
	}
}

// networkDirectSQL forgets every filter of the application: the role it runs
// with still reads nothing of others, and the parties read their own.
func networkDirectSQL(t *testing.T, g *networkGate) {
	ctx := context.Background()
	reads := func(organization, person, table, id string) (n int) {
		t.Helper()
		tx, err := fx.runtimePool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(ctx) //nolint:errcheck // read only
		if _, err := tx.Exec(ctx, `SELECT set_config('app.organization_id', $1, true), set_config('app.user_id', $2, true),
			set_config('app.membership_id', '', true), set_config('app.support_session_id', '', true), set_config('app.authorized_organization_ids', $1, true)`, organization, person); err != nil {
			t.Fatal(err)
		}
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM `+table+` t WHERE to_jsonb(t)::text LIKE '%' || $1 || '%'`, id).Scan(&n); err != nil {
			t.Fatalf("%s: %v", table, err)
		}
		return n
	}
	for table, id := range map[string]string{
		"organization_relationships": g.relationship, "store_catalog_subscriptions": g.subscription, "catalog_publications": g.publication,
		"partner_price_policies": g.relationship, "store_retail_policies": g.storeID, "quote_revisions": g.quote,
		"manufacturing_orders": g.order, "manufacturing_order_submissions": g.order, "manufacturing_order_items": g.order, "manufacturing_order_events": g.order,
		"installation_orders": g.installation, "projects": g.project,
	} {
		for _, other := range []pilotOrg{g.stranger, g.partner} {
			if n := reads(other.id, other.admin.id, table, id); n != 0 {
				t.Errorf("%s reads %d rows of %s", other.name, n, table)
			}
		}
		if reads(g.storeID, g.admin.id, table, id)+reads(fx.a.id, fx.a.admin.id, table, id) == 0 {
			t.Errorf("nobody reads %s: the check proves nothing", table)
		}
	}
	if n := reads(fx.a.id, fx.a.admin.id, "store_retail_policies", g.storeID); n != 0 {
		t.Errorf("the factory reads what the store charges: %d rows", n)
	}
}

func networkRelationship(t *testing.T, token, id string) relationshipDTO {
	t.Helper()
	var out relationshipDTO
	fx.decode(t, http.MethodGet, "/api/organization-relationships/"+id, token, nil, http.StatusOK, &out)
	return out
}

func networkSuspendedRelationship(t *testing.T, g *networkGate) {
	_, unsent := networkSale(t, g, "dos")
	_, sent := networkSale(t, g, "tres")
	var waiting manufacturingOrderDTO
	networkDecode(t, networkPost(t, g.seller.token, "/api/manufacturing-orders", networkOrder(g, sent), 0, "before-suspension", http.StatusCreated), &waiting)
	path := "/api/manufacturing-orders/" + waiting.ID
	networkPost(t, fx.a.admin.token, path+"/start-review", map[string]any{}, 1, "suspended-review", http.StatusOK)

	fx.pilotStepUp(t, fx.a.admin, fx.mfaFor(t, fx.a.admin), "organization_admin")
	current := networkRelationship(t, fx.a.admin.token, g.relationship)
	history := string(fx.want(t, http.MethodGet, "/api/manufacturing-orders/"+g.order, g.seller.token, nil, http.StatusOK))
	suspended, _, _ := relationshipRequest(t, fx.a.admin.token, "/"+g.relationship+":suspend", map[string]any{"reason": "pausa"}, current.Version, "network-gate-suspend", http.StatusOK)

	wantErrorCode(t, networkPost(t, g.seller.token, "/api/manufacturing-orders", networkOrder(g, unsent), 0, "while-suspended", http.StatusConflict), "RELATIONSHIP_NOT_ACTIVE")
	if n := networkCount(t, `SELECT count(*) AS n FROM manufacturing_order_submissions WHERE quote_revision_id=$1`, unsent); n != 0 {
		t.Fatal("a suspended relationship let an order in")
	}
	fx.want(t, http.MethodPost, "/api/projects", g.seller.token, map[string]any{"name": "Obra tardía", "margin_factor": 1.35, "currency": "MXN"}, http.StatusForbidden)
	wantErrorCode(t, networkPost(t, fx.a.admin.token, path+"/accept", map[string]any{}, 2, "accept-suspended", http.StatusConflict), "RELATIONSHIP_NOT_ACTIVE")
	if kept := string(fx.want(t, http.MethodGet, "/api/manufacturing-orders/"+g.order, g.seller.token, nil, http.StatusOK)); kept != history {
		t.Errorf("the history changed:\n%s\n%s", history, kept)
	}
	relationshipRequest(t, fx.a.admin.token, "/"+g.relationship+":reactivate", nil, suspended.Version, "network-gate-reactivate", http.StatusOK)
	networkPost(t, g.seller.token, "/api/manufacturing-orders", networkOrder(g, unsent), 0, "after-suspension", http.StatusCreated)
	networkPost(t, fx.a.admin.token, path+"/accept", map[string]any{}, 2, "accept-reactivated", http.StatusOK)
}

func networkSuspendedOrganization(t *testing.T, g *networkGate) {
	fx.pilotStepUp(t, fx.platform, fx.mfaFor(t, fx.platform), "platform_admin")
	version := func() int64 {
		return networkCount(t, `SELECT version AS n FROM organizations WHERE id=$1`, g.storeID)
	}
	orders := networkCount(t, `SELECT count(*) AS n FROM manufacturing_orders WHERE sales_organization_id=$1`, g.storeID)
	networkPost(t, fx.platform.token, "/api/organizations/"+g.storeID+":suspend", map[string]any{"reason": "prueba"}, version(), "store-suspend", http.StatusOK)
	// The tokens that were valid a moment ago stop working.
	for _, path := range []string{"/api/manufacturing-orders", "/api/catalog-offers", "/api/projects/" + g.project} {
		if status, raw := fx.do(t, http.MethodGet, path, g.seller.token, nil); status != http.StatusUnauthorized && status != http.StatusForbidden {
			t.Errorf("a suspended store reads %s: %d %s", path, status, truncate(raw))
		}
	}
	// The factory keeps the order it is making.
	fx.want(t, http.MethodGet, "/api/manufacturing-orders/"+g.order, fx.a.admin.token, nil, http.StatusOK)
	networkPost(t, fx.platform.token, "/api/organizations/"+g.storeID+":reactivate", map[string]any{"reason": "prueba"}, version(), "store-reactivate", http.StatusOK)
	g.admin.token = fx.scopedToken(t, g.admin.email, g.storeSlug)
	g.seller.token = fx.scopedToken(t, g.seller.email, g.storeSlug)
	if kept := networkCount(t, `SELECT count(*) AS n FROM manufacturing_orders WHERE sales_organization_id=$1`, g.storeID); kept != orders || orders == 0 {
		t.Fatalf("%d orders, were %d", kept, orders)
	}
	fx.want(t, http.MethodGet, "/api/manufacturing-orders/"+g.order, g.seller.token, nil, http.StatusOK)
}

func networkTwoFactories(t *testing.T, g *networkGate) {
	g.second = networkOrg(t, "Segunda Fábrica Gate B", "gate-b-factory")
	// The plan of a pilot workshop has no stores: the platform allows them.
	version := networkCount(t, `SELECT version AS n FROM organization_entitlements WHERE organization_id=$1`, g.second.id)
	fx.wantWithHeaders(t, http.MethodPut, "/api/organizations/"+g.second.id+"/entitlements", fx.platform.token, map[string]any{
		"max_active_members": 100, "max_sales_partners": 2, "manufacturing_enabled": true, "sales_network_enabled": true, "sketchup_seats": 1, "advanced_audit_enabled": false,
	}, map[string]string{"Idempotency-Key": "network-gate-entitlements", "If-Match": fmt.Sprintf(`"v%d"`, version)}, http.StatusOK)
	first := networkRelationship(t, g.admin.token, g.relationship)
	networkConnect(t, g.second.admin, g.admin, g.storeSlug, "sales_channel", first.Capabilities, "second-factory")
	var factories []map[string]string
	fx.decode(t, http.MethodGet, "/api/manufacturers", g.seller.token, nil, http.StatusOK, &factories)
	if len(factories) != 2 {
		t.Fatalf("factories = %+v", factories)
	}
	var customer struct {
		ID string `json:"id"`
	}
	fx.decode(t, http.MethodPost, "/api/customers", g.seller.token, map[string]any{"name": "Cliente de dos fábricas"}, http.StatusCreated, &customer)
	project := map[string]any{"name": "Obra con elección", "customer_id": customer.ID, "margin_factor": 1.35, "currency": "MXN"}
	wantErrorCode(t, fx.want(t, http.MethodPost, "/api/projects", g.seller.token, project, http.StatusUnprocessableEntity), "FACTORY_CHOICE_REQUIRED")
	var created struct {
		Factory string `json:"manufacturing_organization_id"`
	}
	project["manufacturing_organization_id"] = g.second.id
	fx.decode(t, http.MethodPost, "/api/projects", g.seller.token, project, http.StatusCreated, &created)
	if created.Factory != g.second.id {
		t.Fatalf("factory = %s", created.Factory)
	}
	// Each factory sees its own part of the store and not the other one.
	for _, factory := range []pilotOrg{fx.a, g.second} {
		seen := listRelationships(t, factory.admin.token, "?type=sales_channel")
		if !slices.ContainsFunc(seen, func(r relationshipDTO) bool { return r.Target.ID == g.storeID }) || slices.ContainsFunc(seen, func(r relationshipDTO) bool { return r.Source.ID != factory.id }) {
			t.Errorf("%s sees %+v", factory.name, seen)
		}
	}
	fx.want(t, http.MethodGet, "/api/manufacturing-orders/"+g.order, g.second.admin.token, nil, http.StatusNotFound)
}
