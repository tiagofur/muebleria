// A store uses the published catalog of its factory, over HTTP (#454).

package pilotreadiness

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
)

type catalogOfferDTO struct {
	PublicationID string `json:"publication_id"`
	Version       int64  `json:"version"`
	ProductCount  int    `json:"product_count"`
}

type catalogSubscriptionDTO struct {
	ID    string `json:"id"`
	Store struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	} `json:"store"`
	Status            string           `json:"status"`
	PublicationID     string           `json:"publication_id"`
	CatalogVersion    int64            `json:"catalog_version"`
	PublicationStatus string           `json:"publication_status"`
	Update            *catalogOfferDTO `json:"update"`
	CanUpdate         bool             `json:"can_update"`
	Version           int64            `json:"version"`
}

func catalogSubscriptionCommand(t *testing.T, token, path string, body any, version int64, key string, want int) (catalogSubscriptionDTO, []byte) {
	t.Helper()
	headers := map[string]string{"Idempotency-Key": key}
	if version > 0 {
		headers["If-Match"] = fmt.Sprintf(`"v%d"`, version)
	}
	status, raw, _ := fx.doWithHeaders(t, http.MethodPost, "/api/catalog-subscriptions"+path, token, body, headers)
	if status != want {
		t.Fatalf("POST %s = %d want %d: %s", path, status, want, raw)
	}
	var out catalogSubscriptionDTO
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out, raw
}

// publishPilotCatalog publishes the sellable products of the factory A that
// keep accepts, through the draft that is open or a new one.
func publishPilotCatalog(t *testing.T, key string, keep func(index int) bool) catalogPublicationDTO {
	t.Helper()
	return publishPilotCatalogWhere(t, key, func(index int, _ string) bool { return keep(index) })
}

func publishPilotCatalogOf(t *testing.T, key string, ids []string) catalogPublicationDTO {
	t.Helper()
	return publishPilotCatalogWhere(t, key, func(_ int, id string) bool { return slices.Contains(ids, id) })
}

func publishPilotCatalogWhere(t *testing.T, key string, keep func(index int, id string) bool) catalogPublicationDTO {
	t.Helper()
	token := fx.a.admin.token
	var modules []struct {
		ID string `json:"id"`
	}
	fx.decode(t, http.MethodGet, "/api/catalog/modules", token, nil, http.StatusOK, &modules)
	ids := []string{}
	for _, module := range modules {
		ids = append(ids, module.ID)
	}
	slices.Sort(ids)
	var drafts struct {
		Items []catalogPublicationDTO `json:"items"`
	}
	fx.decode(t, http.MethodGet, "/api/catalog-publications?status=draft", token, nil, http.StatusOK, &drafts)
	var draft catalogPublicationDTO
	if len(drafts.Items) == 0 {
		draft, _, _ = catalogPublicationCommand(t, http.MethodPost, token, "", map[string]any{"product_ids": ids}, 0, key+"-create", http.StatusCreated)
	} else {
		draft, _, _ = catalogPublicationCommand(t, http.MethodPut, token, "/"+drafts.Items[0].ID, map[string]any{"product_ids": ids}, drafts.Items[0].Revision, key+"-fill", http.StatusOK)
	}
	path := "/" + draft.ID
	var review struct {
		SourceFingerprint string `json:"source_fingerprint"`
		Issues            []struct {
			ProductID *string `json:"product_id"`
		} `json:"issues"`
	}
	fx.decode(t, http.MethodGet, "/api/catalog-publications"+path+"/review", token, nil, http.StatusOK, &review)
	ids = slices.DeleteFunc(ids, func(id string) bool {
		return slices.ContainsFunc(review.Issues, func(issue struct {
			ProductID *string `json:"product_id"`
		}) bool {
			return issue.ProductID != nil && *issue.ProductID == id
		})
	})
	chosen := []string{}
	for i, id := range ids {
		if keep(i, id) {
			chosen = append(chosen, id)
		}
	}
	draft, _, _ = catalogPublicationCommand(t, http.MethodPut, token, path, map[string]any{"product_ids": chosen}, draft.Revision, key+"-choose", http.StatusOK)
	fx.decode(t, http.MethodGet, "/api/catalog-publications"+path+"/review", token, nil, http.StatusOK, &review)
	published, _, _ := catalogPublicationCommand(t, http.MethodPost, token, path+":publish", map[string]any{"source_fingerprint": review.SourceFingerprint}, draft.Revision, key+"-publish", http.StatusOK)
	return published
}

func TestCatalogSubscriptionHTTPLifecycle(t *testing.T) {
	var created struct {
		Organization struct {
			ID   string `json:"id"`
			Slug string `json:"slug"`
		} `json:"organization"`
	}
	fx.decode(t, http.MethodPost, "/api/organizations", fx.a.admin.token, map[string]any{
		"name": "Tienda Con Catálogo", "slug": "tienda-con-catalogo", "type": "store", "license_plan": "none",
	}, http.StatusCreated, &created)
	admin := fx.scopedToken(t, fx.a.admin.email, created.Organization.Slug)
	fx.inviteAndAccept(t, admin, "catalog-store-seller@pilot-readiness.test", "vendedor")
	seller := fx.scopedToken(t, "catalog-store-seller@pilot-readiness.test", created.Organization.Slug)
	fx.inviteAndAccept(t, fx.a.admin.token, "catalog-factory-seller@pilot-readiness.test", "vendedor")
	factorySeller := fx.scopedToken(t, "catalog-factory-seller@pilot-readiness.test", fx.a.slug)

	first := publishPilotCatalog(t, "subscription-first", func(int) bool { return true })
	var offers struct {
		Items []struct {
			RelationshipID string `json:"relationship_id"`
			Factory        struct {
				ID string `json:"id"`
			} `json:"factory"`
			Offer catalogOfferDTO `json:"offer"`
		} `json:"items"`
	}
	fx.decode(t, http.MethodGet, "/api/catalog-offers", seller, nil, http.StatusOK, &offers)
	if len(offers.Items) != 1 || offers.Items[0].Factory.ID != fx.a.id || offers.Items[0].Offer.PublicationID != first.ID || offers.Items[0].Offer.ProductCount == 0 {
		t.Fatalf("offers = %+v", offers.Items)
	}
	fx.want(t, http.MethodGet, "/api/catalog-offers", fx.a.admin.token, nil, http.StatusForbidden)
	fx.want(t, http.MethodGet, "/api/catalog-offers", fx.platform.token, nil, http.StatusForbidden)

	body := map[string]any{"relationship_id": offers.Items[0].RelationshipID, "publication_id": first.ID}
	catalogSubscriptionCommand(t, seller, "", body, 0, "subscription-create-0001", http.StatusForbidden)
	catalogSubscriptionCommand(t, fx.a.admin.token, "", body, 0, "subscription-create-0002", http.StatusForbidden)
	catalogSubscriptionCommand(t, admin, "", map[string]any{"relationship_id": "x", "publication_id": first.ID}, 0, "subscription-create-0003", http.StatusBadRequest)
	_, raw := catalogSubscriptionCommand(t, admin, "", map[string]any{"relationship_id": offers.Items[0].RelationshipID, "publication_id": fx.a.id}, 0, "subscription-create-0004", http.StatusConflict)
	wantErrorCode(t, raw, "CATALOG_VERSION_UNAVAILABLE")
	subscription, _ := catalogSubscriptionCommand(t, admin, "", body, 0, "subscription-create-0005", http.StatusCreated)
	if replayed, _ := catalogSubscriptionCommand(t, admin, "", body, 0, "subscription-create-0005", http.StatusCreated); replayed.ID != subscription.ID {
		t.Fatalf("replay = %+v", replayed)
	}
	_, raw = catalogSubscriptionCommand(t, admin, "", body, 0, "subscription-create-0006", http.StatusConflict)
	wantErrorCode(t, raw, "CATALOG_SUBSCRIPTION_EXISTS")
	path := "/" + subscription.ID

	// The first product leaves the catalog and the store decides when.
	second := publishPilotCatalog(t, "subscription-second", func(index int) bool { return index > 0 })
	var update struct {
		Update   *catalogOfferDTO `json:"update"`
		Breaking bool             `json:"breaking"`
		Changes  []struct {
			Kind string `json:"kind"`
		} `json:"changes"`
	}
	fx.decode(t, http.MethodGet, "/api/catalog-subscriptions"+path+"/update", seller, nil, http.StatusOK, &update)
	if update.Update == nil || update.Update.PublicationID != second.ID || !update.Breaking || len(update.Changes) != 1 || update.Changes[0].Kind != "product_removed" {
		t.Fatalf("update = %+v", update)
	}
	products := func(token, query string, want int) []byte {
		t.Helper()
		return fx.want(t, http.MethodGet, "/api/catalog-subscriptions"+path+"/products"+query, token, nil, want)
	}
	count := func(raw []byte) int {
		var page struct {
			Items []json.RawMessage `json:"items"`
		}
		if err := json.Unmarshal(raw, &page); err != nil {
			t.Fatal(err)
		}
		return len(page.Items)
	}
	inUse := products(seller, "?limit=100", http.StatusOK)
	if before, after := count(inUse), count(products(seller, "?limit=100&publication_id="+second.ID, http.StatusOK)); before != after+1 {
		t.Fatalf("the store uses %d products and is offered %d", before, after)
	}
	products(seller, "?publication_id=nope", http.StatusBadRequest)
	products(seller, "?publication_id="+fx.a.id, http.StatusNotFound)
	products(fx.a.admin.token, "", http.StatusForbidden)
	products(fx.b.admin.token, "", http.StatusForbidden)
	for _, private := range []string{"source_fingerprint", "cost", "price", "supplier", "formula", "board_parts", "notes"} {
		if strings.Contains(string(inUse), `"`+private) {
			t.Errorf("the store receives %q", private)
		}
	}

	// The store presents one product in its own way; the factory never reads it.
	var offered struct {
		Items []struct {
			Product struct {
				ID   string `json:"product_id"`
				Name string `json:"name"`
			} `json:"product"`
			Overlay *struct {
				DisplayName string   `json:"display_name"`
				RetailPrice *float64 `json:"retail_price"`
				Version     int64    `json:"version"`
			} `json:"overlay"`
		} `json:"items"`
	}
	if err := json.Unmarshal(products(seller, "?limit=100&publication_id="+second.ID, http.StatusOK), &offered); err != nil {
		t.Fatal(err)
	}
	kept := offered.Items[len(offered.Items)-1].Product
	set := func(token, productID string, body map[string]any, key string, want int) []byte {
		t.Helper()
		return fx.wantWithHeaders(t, http.MethodPut, "/api/catalog-subscriptions"+path+"/products/"+productID, token, body, map[string]string{"Idempotency-Key": key}, want)
	}
	mine := map[string]any{"expected_version": 0, "display_name": " Cocina Roma ", "sort_order": 1, "retail_price": 1999.999, "retail_currency": "MXN", "notes": "margen propio"}
	set(seller, kept.ID, mine, "overlay-set-0001", http.StatusForbidden)
	set(fx.a.admin.token, kept.ID, mine, "overlay-set-0002", http.StatusForbidden)
	for i, foreign := range []string{"board_parts", "width_mm", "machining", "code", "factory_organization_id"} {
		set(admin, kept.ID, map[string]any{"expected_version": 0, foreign: 1}, fmt.Sprintf("overlay-foreign-%04d", i), http.StatusBadRequest)
	}
	set(admin, kept.ID, map[string]any{"expected_version": 0, "retail_price": 10}, "overlay-set-0003", http.StatusBadRequest)
	set(admin, fx.a.id, mine, "overlay-set-0004", http.StatusNotFound)
	set(admin, kept.ID, mine, "overlay-set-0005", http.StatusOK)
	wantErrorCode(t, set(admin, kept.ID, mine, "overlay-set-0006", http.StatusConflict), "VERSION_CONFLICT")
	if err := json.Unmarshal(products(seller, "?limit=1", http.StatusOK), &offered); err != nil {
		t.Fatal(err)
	}
	if first := offered.Items[0]; first.Product.ID != kept.ID || first.Product.Name != kept.Name || first.Overlay == nil ||
		first.Overlay.DisplayName != "Cocina Roma" || first.Overlay.RetailPrice == nil || *first.Overlay.RetailPrice != 2000 {
		t.Fatalf("the store presents %+v", offered.Items)
	}
	for _, private := range []string{"/api/org/audit", "/api/catalog-subscriptions" + path} {
		if raw := string(fx.want(t, http.MethodGet, private, fx.a.admin.token, nil, http.StatusOK)); strings.Contains(raw, "Cocina Roma") || strings.Contains(raw, "store_catalog_product_changed") {
			t.Fatalf("the factory reads the data of the store: %s", raw)
		}
	}
	set(admin, kept.ID, map[string]any{"expected_version": 1, "hidden": true}, "overlay-set-0007", http.StatusOK)
	visible, all := count(products(seller, "?limit=100", http.StatusOK)), count(products(seller, "?limit=100&include_hidden=true", http.StatusOK))
	if visible != all-1 {
		t.Fatalf("%d visible of %d", visible, all)
	}
	products(seller, "?include_hidden=quizas", http.StatusBadRequest)

	// The store was created with a copy of the catalog: it says what each one is.
	type copyPage struct {
		Summary struct {
			PublicationID string `json:"publication_id"`
			Total         int    `json:"total"`
			Linked        int    `json:"linked"`
		} `json:"summary"`
		Items []struct {
			ModuleID string `json:"module_id"`
			Class    string `json:"classification"`
			Linkable bool   `json:"linkable"`
			Decision string `json:"decision"`
		} `json:"items"`
		Next *string `json:"next_cursor"`
	}
	copies := func(query string) (out copyPage) {
		t.Helper()
		fx.decode(t, http.MethodGet, "/api/catalog-subscriptions"+path+"/copies"+query, admin, nil, http.StatusOK, &out)
		return out
	}
	page1 := copies("?limit=1")
	if page1.Summary.Total < 2 || len(page1.Items) != 1 || page1.Next == nil || copies("?limit=1&cursor=" + *page1.Next).Items[0].ModuleID == page1.Items[0].ModuleID {
		t.Fatalf("copies = %+v", page1)
	}
	fx.want(t, http.MethodGet, "/api/catalog-subscriptions"+path+"/copies", seller, nil, http.StatusForbidden)
	fx.want(t, http.MethodGet, "/api/catalog-subscriptions"+path+"/copies", fx.a.admin.token, nil, http.StatusForbidden)
	fx.want(t, http.MethodGet, "/api/catalog-subscriptions"+path+"/copies?classification=otra", admin, nil, http.StatusBadRequest)
	equivalent := copies("?classification=equivalent")
	if len(equivalent.Items) == 0 || !equivalent.Items[0].Linkable {
		t.Fatalf("a new store has no faithful copy: %+v", copies("?limit=100"))
	}
	decide := func(token, moduleID, decision string, version int, key string, want int) []byte {
		t.Helper()
		_, raw := catalogSubscriptionCommand(t, token, path+":decide-copies", map[string]any{"publication_id": page1.Summary.PublicationID,
			"decisions": []map[string]any{{"module_id": moduleID, "decision": decision, "expected_version": version}}}, 0, key, want)
		return raw
	}
	decide(seller, equivalent.Items[0].ModuleID, "linked", 0, "copies-decide-0001", http.StatusForbidden)
	decide(admin, equivalent.Items[0].ModuleID, "quizas", 0, "copies-decide-0002", http.StatusBadRequest)
	decide(admin, equivalent.Items[0].ModuleID, "linked", 0, "copies-decide-0003", http.StatusOK)
	wantErrorCode(t, decide(admin, equivalent.Items[0].ModuleID, "own", 0, "copies-decide-0004", http.StatusConflict), "VERSION_CONFLICT")
	if linked := copies("?decision=linked"); linked.Summary.Linked != 1 || len(linked.Items) != 1 {
		t.Fatalf("linked = %+v", linked)
	}
	fx.exec(t, `UPDATE modules SET width_mm=width_mm+1 WHERE id=$1`, equivalent.Items[0].ModuleID)
	wantErrorCode(t, decide(admin, equivalent.Items[0].ModuleID, "linked", 1, "copies-decide-0005", http.StatusUnprocessableEntity), "CATALOG_COPY_NOT_EQUIVALENT")
	// Knowing the id does not open the publication of the factory.
	fx.want(t, http.MethodGet, "/api/catalog-publications/"+first.ID+"/products", admin, nil, http.StatusForbidden)

	apply := map[string]any{"publication_id": second.ID}
	catalogSubscriptionCommand(t, seller, path+":apply", apply, 1, "subscription-apply-0001", http.StatusForbidden)
	catalogSubscriptionCommand(t, admin, path+":apply", apply, 0, "subscription-apply-0002", http.StatusPreconditionRequired)
	updated, _ := catalogSubscriptionCommand(t, admin, path+":apply", apply, 1, "subscription-apply-0003", http.StatusOK)
	if updated.CatalogVersion != *second.Version || updated.Version != 2 || updated.Update != nil {
		t.Fatalf("updated = %+v", updated)
	}
	_, raw = catalogSubscriptionCommand(t, admin, path+":apply", apply, 1, "subscription-apply-0004", http.StatusConflict)
	wantErrorCode(t, raw, "VERSION_CONFLICT")
	_, raw = catalogSubscriptionCommand(t, admin, path+":apply", map[string]any{"publication_id": first.ID}, 2, "subscription-apply-0005", http.StatusConflict)
	wantErrorCode(t, raw, "CATALOG_VERSION_UNAVAILABLE")

	// The factory sees which version each store uses; nobody else does.
	var page struct {
		Items []catalogSubscriptionDTO `json:"items"`
	}
	fx.decode(t, http.MethodGet, "/api/catalog-subscriptions", fx.a.admin.token, nil, http.StatusOK, &page)
	if len(page.Items) != 1 || page.Items[0].Store.ID != created.Organization.ID || page.Items[0].Store.Name == "" || page.Items[0].CatalogVersion != *second.Version {
		t.Fatalf("subscribers = %+v", page.Items)
	}
	fx.want(t, http.MethodGet, "/api/catalog-subscriptions", factorySeller, nil, http.StatusForbidden)
	fx.want(t, http.MethodGet, "/api/catalog-subscriptions"+path, fx.b.admin.token, nil, http.StatusNotFound)
	fx.want(t, http.MethodGet, "/api/catalog-subscriptions/nope", admin, nil, http.StatusNotFound)
	fx.want(t, http.MethodGet, "/api/catalog-subscriptions?cursor=nope", admin, nil, http.StatusBadRequest)

	catalogSubscriptionCommand(t, fx.a.admin.token, path+":end", nil, 2, "subscription-end-0001", http.StatusForbidden)
	ended, _ := catalogSubscriptionCommand(t, admin, path+":end", nil, 2, "subscription-end-0002", http.StatusOK)
	if ended.Status != "ended" {
		t.Fatalf("ended = %+v", ended)
	}
	_, raw = catalogSubscriptionCommand(t, admin, path+":end", nil, 3, "subscription-end-0003", http.StatusConflict)
	wantErrorCode(t, raw, "CATALOG_SUBSCRIPTION_ENDED")
	products(seller, "?publication_id="+first.ID, http.StatusOK)
}
