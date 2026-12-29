// Versions of the catalog a factory offers to its stores, over HTTP (#454).

package pilotreadiness

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
)

type catalogPublicationDTO struct {
	ID           string   `json:"id"`
	Status       string   `json:"status"`
	Version      *int64   `json:"version"`
	Revision     int64    `json:"revision"`
	ProductIDs   []string `json:"product_ids"`
	RetireReason *string  `json:"retire_reason"`
}

type catalogReviewDTO struct {
	BaseVersion       *int64 `json:"base_version"`
	ProductCount      int    `json:"product_count"`
	SourceFingerprint string `json:"source_fingerprint"`
	Breaking          bool   `json:"breaking"`
	Changes           []struct {
		Kind string `json:"kind"`
	} `json:"changes"`
	Issues []struct {
		Code string `json:"code"`
		Name string `json:"product_name"`
	} `json:"issues"`
}

func catalogPublicationCommand(t *testing.T, method, token, path string, body any, revision int64, key string, want int) (catalogPublicationDTO, *http.Response, []byte) {
	t.Helper()
	headers := map[string]string{"Idempotency-Key": key}
	if revision > 0 {
		headers["If-Match"] = fmt.Sprintf(`"v%d"`, revision)
	}
	status, raw, response := fx.doWithHeaders(t, method, "/api/catalog-publications"+path, token, body, headers)
	if status != want {
		t.Fatalf("%s %s = %d want %d: %s", method, path, status, want, raw)
	}
	var out catalogPublicationDTO
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out, response, raw
}

// jsonKeys lists every key of a document, at any depth.
func jsonKeys(value any, into map[string]bool) {
	switch typed := value.(type) {
	case map[string]any:
		for key, child := range typed {
			into[key] = true
			jsonKeys(child, into)
		}
	case []any:
		for _, child := range typed {
			jsonKeys(child, into)
		}
	}
}

func TestCatalogPublicationHTTPLifecycle(t *testing.T) {
	var modules []struct {
		ID string `json:"id"`
	}
	fx.decode(t, http.MethodGet, "/api/catalog/modules", fx.a.admin.token, nil, http.StatusOK, &modules)
	ids := []string{}
	for _, module := range modules {
		ids = append(ids, module.ID)
	}
	body := map[string]any{"product_ids": ids, "notes": "Primera versión"}

	fx.inviteAndAccept(t, fx.a.admin.token, "catalog-seller@pilot-readiness.test", "vendedor")
	seller := fx.scopedToken(t, "catalog-seller@pilot-readiness.test", fx.a.slug)
	fx.inviteAndAccept(t, fx.a.admin.token, "catalog-engineer@pilot-readiness.test", "ingeniero")
	engineer := fx.scopedToken(t, "catalog-engineer@pilot-readiness.test", fx.a.slug)
	fx.want(t, http.MethodGet, "/api/catalog-publications", seller, nil, http.StatusForbidden)
	fx.want(t, http.MethodGet, "/api/catalog-publications", fx.platform.token, nil, http.StatusForbidden)
	catalogPublicationCommand(t, http.MethodPost, seller, "", body, 0, "catalog-create-0001", http.StatusForbidden)
	catalogPublicationCommand(t, http.MethodPost, engineer, "", map[string]any{"product_ids": []string{"x"}}, 0, "catalog-create-0002", http.StatusBadRequest)
	catalogPublicationCommand(t, http.MethodPost, engineer, "", map[string]any{"notes": "x"}, 0, "catalog-create-0003", http.StatusBadRequest)

	draft, response, _ := catalogPublicationCommand(t, http.MethodPost, engineer, "", body, 0, "catalog-create-0004", http.StatusCreated)
	if draft.Status != "draft" || draft.Version != nil || len(draft.ProductIDs) != len(ids) || response.Header.Get("ETag") != `"v1"` {
		t.Fatalf("draft = %+v etag=%s", draft, response.Header.Get("ETag"))
	}
	replayed, response, _ := catalogPublicationCommand(t, http.MethodPost, engineer, "", body, 0, "catalog-create-0004", http.StatusCreated)
	if replayed.ID != draft.ID || response.Header.Get("Idempotency-Replayed") != "true" {
		t.Fatalf("replay = %+v", replayed)
	}
	_, _, raw := catalogPublicationCommand(t, http.MethodPost, engineer, "", body, 0, "catalog-create-0005", http.StatusConflict)
	wantErrorCode(t, raw, "CATALOG_DRAFT_EXISTS")

	path := "/" + draft.ID
	review := func(publication string) (out catalogReviewDTO) {
		fx.decode(t, http.MethodGet, "/api/catalog-publications/"+publication+"/review", engineer, nil, http.StatusOK, &out)
		return out
	}
	// Only what the review finds sellable stays in the draft.
	names := map[string]bool{}
	for _, issue := range review(draft.ID).Issues {
		names[issue.Name] = true
	}
	var products struct {
		Items []struct {
			ID   string `json:"product_id"`
			Name string `json:"name"`
		} `json:"items"`
		Next *string `json:"next_cursor"`
	}
	sellable, cursor := []string{}, ""
	for {
		fx.decode(t, http.MethodGet, "/api/catalog-publications"+path+"/products?limit=3&cursor="+cursor, engineer, nil, http.StatusOK, &products)
		for _, product := range products.Items {
			if !names[product.Name] {
				sellable = append(sellable, product.ID)
			}
		}
		if products.Next == nil {
			break
		}
		cursor = *products.Next
	}
	if len(sellable) == 0 {
		t.Fatalf("nothing to sell in the catalog of the fixture: %v", names)
	}
	chosen := map[string]any{"product_ids": sellable}
	catalogPublicationCommand(t, http.MethodPut, engineer, path, chosen, 0, "catalog-update-0001", http.StatusPreconditionRequired)
	draft, _, _ = catalogPublicationCommand(t, http.MethodPut, engineer, path, chosen, 1, "catalog-update-0002", http.StatusOK)
	_, _, raw = catalogPublicationCommand(t, http.MethodPut, engineer, path, chosen, 1, "catalog-update-0003", http.StatusConflict)
	wantErrorCode(t, raw, "VERSION_CONFLICT")

	reviewed := review(draft.ID)
	if reviewed.BaseVersion != nil || len(reviewed.Issues) != 0 || reviewed.ProductCount != len(sellable) {
		t.Fatalf("review = %+v", reviewed)
	}
	confirm := map[string]any{"source_fingerprint": reviewed.SourceFingerprint}
	// The engineer prepares and the administrator commits the workshop.
	catalogPublicationCommand(t, http.MethodPost, engineer, path+":publish", confirm, draft.Revision, "catalog-publish-0001", http.StatusForbidden)
	_, _, raw = catalogPublicationCommand(t, http.MethodPost, fx.a.admin.token, path+":publish", map[string]any{"source_fingerprint": "sha256-otro"}, draft.Revision, "catalog-publish-0002", http.StatusConflict)
	wantErrorCode(t, raw, "CATALOG_DRAFT_STALE")
	published, _, _ := catalogPublicationCommand(t, http.MethodPost, fx.a.admin.token, path+":publish", confirm, draft.Revision, "catalog-publish-0003", http.StatusOK)
	if published.Status != "published" || published.Version == nil || *published.Version != 1 {
		t.Fatalf("published = %+v", published)
	}

	// Nothing private travels, whatever the catalog of the workshop holds.
	raw = fx.want(t, http.MethodGet, "/api/catalog-publications"+path+"/products?limit=100", engineer, nil, http.StatusOK)
	var document any
	if err := json.Unmarshal(raw, &document); err != nil {
		t.Fatal(err)
	}
	keys := map[string]bool{}
	jsonKeys(document, keys)
	allowed := strings.Fields(`items options categories next_cursor id kind code name thickness_mm grain image_url preview_color preview_texture_url
		parent_id sort_order product_id source_version checksum category_id furniture_type panel_thickness_dim width_mm height_mm depth_mm base_mode base_clearance_mm
		presets parameters choices label type category unit required default_value min max step integer max_length role option_ids`)
	for key := range keys {
		if !slices.Contains(allowed, key) {
			t.Errorf("a publication carries %q", key)
		}
	}
	if !keys["option_ids"] || !keys["width_mm"] {
		t.Fatalf("the publication cannot be sold: %s", raw)
	}

	_, _, raw = catalogPublicationCommand(t, http.MethodPost, engineer, "", chosen, 0, "catalog-create-0006", http.StatusCreated)
	var same catalogPublicationDTO
	if err := json.Unmarshal(raw, &same); err != nil {
		t.Fatal(err)
	}
	again := review(same.ID)
	if len(again.Changes) != 0 || len(again.Issues) != 1 || again.Issues[0].Code != "unchanged" || again.BaseVersion == nil || *again.BaseVersion != 1 {
		t.Fatalf("an identical draft = %+v", again)
	}
	_, _, raw = catalogPublicationCommand(t, http.MethodPost, fx.a.admin.token, "/"+same.ID+":publish",
		map[string]any{"source_fingerprint": again.SourceFingerprint}, same.Revision, "catalog-publish-0004", http.StatusUnprocessableEntity)
	wantErrorCode(t, raw, "CATALOG_DRAFT_NOT_READY")

	// Another workshop does not learn that the publication exists.
	fx.want(t, http.MethodGet, "/api/catalog-publications"+path, fx.b.admin.token, nil, http.StatusNotFound)
	fx.want(t, http.MethodGet, "/api/catalog-publications"+path+"/products", fx.b.admin.token, nil, http.StatusNotFound)
	catalogPublicationCommand(t, http.MethodPost, fx.b.admin.token, path+":retire", map[string]any{"reason": "x"}, published.Revision, "catalog-retire-0001", http.StatusNotFound)
	store := fx.b
	fx.exec(t, `UPDATE organizations SET type='store' WHERE id=$1`, store.id)
	status, raw := fx.do(t, http.MethodGet, "/api/catalog-publications", store.admin.token, nil)
	fx.exec(t, `UPDATE organizations SET type='factory' WHERE id=$1`, store.id)
	if status != http.StatusForbidden {
		t.Fatalf("a store lists its publications: %d %s", status, raw)
	}

	// Support reads and does not commit the workshop.
	support, sessionID := fx.startSupportSession(t, fx.a.id, "revisar una publicación")
	fx.want(t, http.MethodGet, "/api/catalog-publications"+path, support, nil, http.StatusOK)
	if status, raw := fx.do(t, http.MethodPost, "/api/catalog-publications"+path+":retire", support, map[string]any{"reason": "x"}); status != http.StatusForbidden {
		t.Fatalf("support retired a publication: %d %s", status, raw)
	}
	fx.endSupportSession(t, sessionID)

	catalogPublicationCommand(t, http.MethodPost, fx.a.admin.token, path+":retire", map[string]any{"reason": " "}, published.Revision, "catalog-retire-0002", http.StatusBadRequest)
	retired, _, _ := catalogPublicationCommand(t, http.MethodPost, fx.a.admin.token, path+":retire", map[string]any{"reason": "fin de temporada"}, published.Revision, "catalog-retire-0003", http.StatusOK)
	if retired.Status != "retired" || retired.RetireReason == nil || *retired.RetireReason != "fin de temporada" {
		t.Fatalf("retired = %+v", retired)
	}
	fx.want(t, http.MethodGet, "/api/catalog-publications"+path+"/products", engineer, nil, http.StatusOK)
	var page struct {
		Items []catalogPublicationDTO `json:"items"`
	}
	fx.decode(t, http.MethodGet, "/api/catalog-publications?status=retired", engineer, nil, http.StatusOK, &page)
	if len(page.Items) != 1 || page.Items[0].ID != draft.ID {
		t.Fatalf("retired publications = %+v", page.Items)
	}
	fx.want(t, http.MethodGet, "/api/catalog-publications?status=otro", engineer, nil, http.StatusBadRequest)
	fx.want(t, http.MethodGet, "/api/catalog-publications"+path+"/products?cursor=otro", engineer, nil, http.StatusBadRequest)
}
