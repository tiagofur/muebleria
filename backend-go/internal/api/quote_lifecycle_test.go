package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #571 / WEB-DT-4: commercial QuoteRevision lifecycle HTTP surface.

const (
	quoteLifecycleTestProjectID = "10000000-0000-0000-0000-000000000011"
	quoteLifecycleTestRevID     = "20000000-0000-0000-0000-000000000021"
	quoteLifecycleTestDesignID  = "30000000-0000-0000-0000-000000000031"
)

func newCreateQuoteRevisionRequest(claimsUserID string, roles []domain.UserRole, body string) *http.Request {
	req := httptest.NewRequest(http.MethodPost, "/api/projects/"+quoteLifecycleTestProjectID+"/quote-revisions", bytes.NewBufferString(body))
	req.SetPathValue("projectId", quoteLifecycleTestProjectID)
	if claimsUserID != "" {
		req = withTestClaims(req, claimsUserID, roles)
	}
	return req
}

func newCreateDesignQuoteRequest(claimsUserID string, roles []domain.UserRole, body string) *http.Request {
	req := httptest.NewRequest(http.MethodPost, "/api/projects/"+quoteLifecycleTestProjectID+"/designs/"+quoteLifecycleTestDesignID+"/quote-revisions", bytes.NewBufferString(body))
	req.SetPathValue("projectId", quoteLifecycleTestProjectID)
	req.SetPathValue("designId", quoteLifecycleTestDesignID)
	if claimsUserID != "" {
		req = withTestClaims(req, claimsUserID, roles)
	}
	return req
}

func TestHandleCreateInitialDesignQuoteRevision_ContractPermissionsAndConflict(t *testing.T) {
	body := `{"workingVersion":"2026-09-13T20:00:00Z","workingFingerprint":"sha256-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","notes":"Q1 diseño"}`
	store := &stubStore{}
	server := &Server{Store: store}
	w := httptest.NewRecorder()
	server.HandleCreateInitialDesignQuoteRevision(w, newCreateDesignQuoteRequest("user-1", []domain.UserRole{domain.RoleVendedor}, body))
	if w.Code != http.StatusCreated {
		t.Fatalf("create status=%d body=%s", w.Code, w.Body.String())
	}
	cmd := store.createInitialDesignQuoteRevisionCmd
	if cmd == nil || cmd.ProjectID != quoteLifecycleTestProjectID || cmd.DesignID != quoteLifecycleTestDesignID || cmd.WorkingVersion != "2026-09-13T20:00:00Z" || cmd.Notes != "Q1 diseño" {
		t.Fatalf("command=%+v", cmd)
	}
	var sellerRevision openapi.QuoteRevision
	if err := json.Unmarshal(w.Body.Bytes(), &sellerRevision); err != nil || sellerRevision.CommercialSnapshot == nil || sellerRevision.CommercialSnapshot.Breakdown.MaterialsCost != 0 || sellerRevision.CommercialSnapshot.Breakdown.SalePrice != 100 {
		t.Fatalf("seller redaction err=%v revision=%+v", err, sellerRevision)
	}
	w = httptest.NewRecorder()
	server.HandleCreateInitialDesignQuoteRevision(w, newCreateDesignQuoteRequest("user-1", []domain.UserRole{domain.RoleAdmin}, body))
	var adminRevision openapi.QuoteRevision
	if err := json.Unmarshal(w.Body.Bytes(), &adminRevision); err != nil || adminRevision.CommercialSnapshot == nil || adminRevision.CommercialSnapshot.Breakdown.MaterialsCost != 42 {
		t.Fatalf("admin cost visibility err=%v revision=%+v", err, adminRevision)
	}

	w = httptest.NewRecorder()
	server.HandleCreateInitialDesignQuoteRevision(w, newCreateDesignQuoteRequest("user-2", []domain.UserRole{domain.RoleProduccion}, body))
	if w.Code != http.StatusForbidden {
		t.Fatalf("production status=%d", w.Code)
	}
	if modelBindingValidationDTO(validBindingContext(), []domain.UserRole{domain.RoleProduccion}).Capabilities.CanCreateInitialQuote {
		t.Fatal("production Q1 capability must match the handler's RoleCanMutateProjects denial")
	}
	if !modelBindingValidationDTO(validBindingContext(), []domain.UserRole{domain.RoleVendedor}).Capabilities.CanCreateInitialQuote {
		t.Fatal("vendedor Q1 capability must match the handler's RoleCanMutateProjects authorization")
	}

	server = &Server{Store: &stubStore{createInitialDesignQuoteRevisionErr: domain.ErrDesignRevisionConflict}}
	w = httptest.NewRecorder()
	server.HandleCreateInitialDesignQuoteRevision(w, newCreateDesignQuoteRequest("user-1", []domain.UserRole{domain.RoleAdmin}, body))
	if w.Code != http.StatusConflict || !bytes.Contains(w.Body.Bytes(), []byte("VERSION_CONFLICT")) {
		t.Fatalf("stale response=%d %s", w.Code, w.Body.String())
	}

	for name, invalidBody := range map[string]string{
		"missing evidence": `{}`,
		"unknown field":    strings.TrimSuffix(body, "}") + `,"unexpected":true}`,
		"trailing JSON":    body + `{}`,
		"bad fingerprint":  `{"workingVersion":"v1","workingFingerprint":"sha256-not-canonical"}`,
	} {
		t.Run(name, func(t *testing.T) {
			invalidStore, invalidResponse := &stubStore{}, httptest.NewRecorder()
			(&Server{Store: invalidStore}).HandleCreateInitialDesignQuoteRevision(invalidResponse, newCreateDesignQuoteRequest("user-1", []domain.UserRole{domain.RoleAdmin}, invalidBody))
			if invalidResponse.Code != http.StatusBadRequest || !bytes.Contains(invalidResponse.Body.Bytes(), []byte("BAD_REQUEST")) || invalidStore.createInitialDesignQuoteRevisionCalls != 0 {
				t.Fatalf("response=%d %s store calls=%d", invalidResponse.Code, invalidResponse.Body.String(), invalidStore.createInitialDesignQuoteRevisionCalls)
			}
		})
	}
}

func TestHandleCreateInitialDesignQuoteRevision_IdempotentReplay(t *testing.T) {
	store := &quoteLifecycleIdempotentStore{stubStore: &stubStore{}, receipts: map[string]storage.IdempotencyResponse{}}
	server := &Server{Store: store}
	handler := server.RequireIdempotency("quote.create-design-revision", http.HandlerFunc(server.HandleCreateInitialDesignQuoteRevision))
	request := func() *http.Request {
		req := newCreateDesignQuoteRequest("user-1", []domain.UserRole{domain.RoleAdmin}, `{"workingVersion":"v1","workingFingerprint":"sha256-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}`)
		req.Header.Set("Idempotency-Key", "design-q1-replay")
		return req
	}
	first, replay := httptest.NewRecorder(), httptest.NewRecorder()
	handler.ServeHTTP(first, request())
	handler.ServeHTTP(replay, request())
	if first.Code != http.StatusCreated || replay.Code != http.StatusCreated || store.createInitialDesignQuoteRevisionCalls != 1 || replay.Header().Get("Idempotency-Replayed") != "true" {
		t.Fatalf("create/replay=%d/%d calls=%d headers=%v", first.Code, replay.Code, store.createInitialDesignQuoteRevisionCalls, replay.Header())
	}
}

func newQuoteLifecycleCommandRequest(methodTarget string, claimsUserID string, roles []domain.UserRole) *http.Request {
	req := httptest.NewRequest(http.MethodPost, methodTarget, nil)
	req.SetPathValue("projectId", quoteLifecycleTestProjectID)
	req.SetPathValue("quoteRevisionId", quoteLifecycleTestRevID)
	if claimsUserID != "" {
		req = withTestClaims(req, claimsUserID, roles)
	}
	return req
}

func TestHandleCreateInitialQuoteRevision_Unauthorized(t *testing.T) {
	server := &Server{Store: &stubStore{}}
	w := httptest.NewRecorder()
	server.HandleCreateInitialQuoteRevision(w, newCreateQuoteRevisionRequest("", nil, `{}`))
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", w.Code)
	}
}

func TestHandleCreateInitialQuoteRevision_Permissions(t *testing.T) {
	// Commercial mutation (quote:edit semantics): vendedor yes, read-only
	// production role no.
	server := &Server{Store: &stubStore{}}

	req := newCreateQuoteRevisionRequest("user-1", []domain.UserRole{domain.RoleVendedor}, `{}`)
	w := httptest.NewRecorder()
	server.HandleCreateInitialQuoteRevision(w, req)
	if w.Code != http.StatusCreated {
		t.Fatalf("expected vendedor to create, got %d: %s", w.Code, w.Body.String())
	}

	req = newCreateQuoteRevisionRequest("user-2", []domain.UserRole{domain.RoleProduccion}, `{}`)
	w = httptest.NewRecorder()
	server.HandleCreateInitialQuoteRevision(w, req)
	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for producción, got %d", w.Code)
	}
}

func TestHandleCreateInitialQuoteRevision_InvalidProjectAndTypedErrors(t *testing.T) {
	server := &Server{Store: &stubStore{}}

	req := httptest.NewRequest(http.MethodPost, "/api/projects/not-uuid/quote-revisions", bytes.NewBufferString(`{}`))
	req.SetPathValue("projectId", "not-uuid")
	req = withTestClaims(req, "user-1", []domain.UserRole{domain.RoleAdmin})
	w := httptest.NewRecorder()
	server.HandleCreateInitialQuoteRevision(w, req)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid projectId, got %d", w.Code)
	}

	req = newCreateQuoteRevisionRequest("user-1", []domain.UserRole{domain.RoleAdmin}, `not-json`)
	w = httptest.NewRecorder()
	server.HandleCreateInitialQuoteRevision(w, req)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid body, got %d", w.Code)
	}

	// Typed business conflicts: already-has-revisions (409 CONFLICT), legacy
	// accepted project (409 CONFLICT), no quote lines (409 CONFLICT), missing
	// project (404).
	cases := []struct {
		name string
		err  error
		code int
	}{
		{"already has revisions", domain.ErrQuoteRevisionConflict, http.StatusConflict},
		{"legacy accepted", domain.ErrQuoteRevisionAccepted, http.StatusConflict},
		{"no quote lines", domain.ErrInvalidRevisionSnapshot, http.StatusConflict},
		{"missing project", domain.ErrDesignNotFound, http.StatusNotFound},
		{"not owner org", domain.ErrFurnitureInstanceProjectNotWritable, http.StatusForbidden},
	}
	for _, tc := range cases {
		store := &stubStore{createInitialQuoteRevisionErr: tc.err}
		server := &Server{Store: store}
		w := httptest.NewRecorder()
		server.HandleCreateInitialQuoteRevision(w, newCreateQuoteRevisionRequest("user-1", []domain.UserRole{domain.RoleAdmin}, `{"notes":"Q1"}`))
		if w.Code != tc.code {
			t.Fatalf("%s: expected %d, got %d: %s", tc.name, tc.code, w.Code, w.Body.String())
		}
	}
}

// #1962: the 409 tells which furniture and option to correct.
func TestHandleCreateInitialQuoteRevision_NamesUnavailableChoice(t *testing.T) {
	server := &Server{Store: &stubStore{createInitialQuoteRevisionErr: domain.QuoteChoiceUnavailable("Bajo 2 cajones", "Cajón")}}
	w := httptest.NewRecorder()
	server.HandleCreateInitialQuoteRevision(w, newCreateQuoteRevisionRequest("user-1", []domain.UserRole{domain.RoleAdmin}, `{}`))
	if body := w.Body.String(); w.Code != http.StatusConflict || !strings.Contains(body, "Bajo 2 cajones") || !strings.Contains(body, "«Cajón»") {
		t.Fatalf("expected a 409 naming furniture and option, got %d: %s", w.Code, body)
	}
}

func TestHandleCreateInitialQuoteRevision_Success(t *testing.T) {
	store := &stubStore{}
	server := &Server{Store: store}
	req := newCreateQuoteRevisionRequest("user-1", []domain.UserRole{domain.RoleAdmin}, `{"notes":"Cotización inicial cocina"}`)
	w := httptest.NewRecorder()

	server.HandleCreateInitialQuoteRevision(w, req)
	if w.Code != http.StatusCreated {
		t.Fatalf("expected 201, got %d: %s", w.Code, w.Body.String())
	}
	if store.createInitialQuoteRevisionCalls != 1 {
		t.Fatalf("expected exactly one store call, got %d", store.createInitialQuoteRevisionCalls)
	}
	cmd := store.createInitialQuoteRevisionCmd
	if cmd == nil || cmd.ProjectID != quoteLifecycleTestProjectID || cmd.Notes != "Cotización inicial cocina" {
		t.Fatalf("command not forwarded verbatim: %+v", cmd)
	}

	var rev openapi.QuoteRevision
	if err := json.NewDecoder(w.Body).Decode(&rev); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if rev.Status != openapi.QuoteRevisionStatusDraft {
		t.Errorf("created revision status = %s, want draft", rev.Status)
	}
	if rev.RevisionNumber != 1 {
		t.Errorf("created revision number = %d, want 1", rev.RevisionNumber)
	}
}

func TestHandleQuoteRevisionPublish_PermissionsAndValidation(t *testing.T) {
	server := &Server{Store: &stubStore{}}

	// Commercial mutation: vendedor publishes; producción cannot.
	w := httptest.NewRecorder()
	server.HandleQuoteRevisionPublish(w, newQuoteLifecycleCommandRequest("/api/projects/"+quoteLifecycleTestProjectID+"/quote-revisions/"+quoteLifecycleTestRevID+":publish", "user-1", []domain.UserRole{domain.RoleVendedor}))
	if w.Code != http.StatusOK {
		t.Fatalf("expected vendedor to publish, got %d: %s", w.Code, w.Body.String())
	}

	w = httptest.NewRecorder()
	server.HandleQuoteRevisionPublish(w, newQuoteLifecycleCommandRequest("/api/projects/"+quoteLifecycleTestProjectID+"/quote-revisions/"+quoteLifecycleTestRevID+":publish", "user-2", []domain.UserRole{domain.RoleProduccion}))
	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for producción, got %d", w.Code)
	}

	// Invalid IDs.
	req := httptest.NewRequest(http.MethodPost, "/api/projects/"+quoteLifecycleTestProjectID+"/quote-revisions/not-uuid:publish", nil)
	req.SetPathValue("projectId", quoteLifecycleTestProjectID)
	req.SetPathValue("quoteRevisionId", "not-uuid")
	req = withTestClaims(req, "user-1", []domain.UserRole{domain.RoleAdmin})
	w = httptest.NewRecorder()
	server.HandleQuoteRevisionPublish(w, req)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid quoteRevisionId, got %d", w.Code)
	}
}

func TestHandleQuoteRevisionPublish_TypedErrors(t *testing.T) {
	cases := []struct {
		name string
		err  error
		code int
	}{
		{"cross-project/missing revision", domain.ErrQuoteRevisionNotFound, http.StatusNotFound},
		{"not owner org", domain.ErrFurnitureInstanceProjectNotWritable, http.StatusForbidden},
		{"already published", domain.ErrQuoteRevisionInvalidTransition, http.StatusConflict},
		{"accepted cannot republish", domain.ErrQuoteRevisionInvalidTransition, http.StatusConflict},
	}
	for _, tc := range cases {
		store := &stubStore{publishQuoteRevisionErr: tc.err}
		server := &Server{Store: store}
		w := httptest.NewRecorder()
		server.HandleQuoteRevisionPublish(w, newQuoteLifecycleCommandRequest("/api/projects/"+quoteLifecycleTestProjectID+"/quote-revisions/"+quoteLifecycleTestRevID+":publish", "user-1", []domain.UserRole{domain.RoleAdmin}))
		if w.Code != tc.code {
			t.Fatalf("%s: expected %d, got %d: %s", tc.name, tc.code, w.Code, w.Body.String())
		}
	}
}

func TestHandleQuoteRevisionAccept_Permissions(t *testing.T) {
	// Acceptance is a commercial sign-off (admin/gerente_ventas): vendedor
	// publishes but never accepts, mirroring RoleCanApproveDesignRevisions.
	server := &Server{Store: &stubStore{}}

	w := httptest.NewRecorder()
	server.HandleQuoteRevisionAccept(w, newQuoteLifecycleCommandRequest("/api/projects/"+quoteLifecycleTestProjectID+"/quote-revisions/"+quoteLifecycleTestRevID+":accept", "user-1", []domain.UserRole{domain.RoleVendedor}))
	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for vendedor, got %d", w.Code)
	}

	w = httptest.NewRecorder()
	server.HandleQuoteRevisionAccept(w, newQuoteLifecycleCommandRequest("/api/projects/"+quoteLifecycleTestProjectID+"/quote-revisions/"+quoteLifecycleTestRevID+":accept", "user-2", []domain.UserRole{domain.RoleGerenteVentas}))
	if w.Code != http.StatusOK {
		t.Fatalf("expected gerente_ventas to accept, got %d: %s", w.Code, w.Body.String())
	}

	w = httptest.NewRecorder()
	server.HandleQuoteRevisionAccept(w, newQuoteLifecycleCommandRequest("/api/projects/"+quoteLifecycleTestProjectID+"/quote-revisions/"+quoteLifecycleTestRevID+":accept", "user-3", []domain.UserRole{domain.RoleAdmin}))
	if w.Code != http.StatusOK {
		t.Fatalf("expected admin to accept, got %d: %s", w.Code, w.Body.String())
	}
}

func TestHandleQuoteRevisionAccept_TypedErrors(t *testing.T) {
	cases := []struct {
		name string
		err  error
		code int
	}{
		{"draft requires publish first", domain.ErrQuoteRevisionInvalidTransition, http.StatusConflict},
		{"already accepted", domain.ErrQuoteRevisionInvalidTransition, http.StatusConflict},
		{"superseded is terminal", domain.ErrQuoteRevisionInvalidTransition, http.StatusConflict},
		{"cross-project/missing revision", domain.ErrQuoteRevisionNotFound, http.StatusNotFound},
	}
	for _, tc := range cases {
		store := &stubStore{acceptQuoteRevisionErr: tc.err}
		server := &Server{Store: store}
		w := httptest.NewRecorder()
		server.HandleQuoteRevisionAccept(w, newQuoteLifecycleCommandRequest("/api/projects/"+quoteLifecycleTestProjectID+"/quote-revisions/"+quoteLifecycleTestRevID+":accept", "user-1", []domain.UserRole{domain.RoleAdmin}))
		if w.Code != tc.code {
			t.Fatalf("%s: expected %d, got %d: %s", tc.name, tc.code, w.Code, w.Body.String())
		}
	}
}

func TestHandleQuoteRevisionAccept_SuccessForwardsExactIDs(t *testing.T) {
	store := &stubStore{}
	server := &Server{Store: store}
	w := httptest.NewRecorder()

	server.HandleQuoteRevisionAccept(w, newQuoteLifecycleCommandRequest("/api/projects/"+quoteLifecycleTestProjectID+"/quote-revisions/"+quoteLifecycleTestRevID+":accept", "user-1", []domain.UserRole{domain.RoleAdmin}))
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	cmd := store.acceptQuoteRevisionCmd
	if cmd == nil || cmd.ProjectID != quoteLifecycleTestProjectID || cmd.QuoteRevisionID != quoteLifecycleTestRevID {
		t.Fatalf("exact IDs not forwarded: %+v", cmd)
	}

	var rev openapi.QuoteRevision
	if err := json.NewDecoder(w.Body).Decode(&rev); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if rev.Status != openapi.QuoteRevisionStatusAccepted {
		t.Errorf("accepted revision status = %s, want accepted", rev.Status)
	}
}

// quoteLifecycleIdempotentStore wraps the stubStore with the durable
// idempotency contract (same pattern as requoteIdempotentStore).
type quoteLifecycleIdempotentStore struct {
	*stubStore
	receipts     map[string]storage.IdempotencyResponse
	fingerprints map[string]string
}

func (s *quoteLifecycleIdempotentStore) ExecuteIdempotent(ctx context.Context, req storage.IdempotencyRequest, execute func(context.Context) (storage.IdempotencyResponse, error)) (storage.IdempotencyResponse, bool, error) {
	if receipt, ok := s.receipts[req.ScopeKey]; ok {
		if s.fingerprints != nil && s.fingerprints[req.ScopeKey] != req.Fingerprint {
			return storage.IdempotencyResponse{}, false, storage.ErrIdempotencyConflict
		}
		return receipt, true, nil
	}
	response, err := execute(ctx)
	if err != nil {
		return storage.IdempotencyResponse{}, false, storage.ErrIdempotencyRollback
	}
	if response.Status >= 500 {
		return response, false, nil
	}
	s.receipts[req.ScopeKey] = response
	if s.fingerprints == nil {
		s.fingerprints = map[string]string{}
	}
	s.fingerprints[req.ScopeKey] = req.Fingerprint
	return response, false, nil
}

func idempotentLifecycleRequest(target string) *http.Request {
	req := httptest.NewRequest(http.MethodPost, target, nil)
	req.SetPathValue("projectId", quoteLifecycleTestProjectID)
	req.SetPathValue("quoteRevisionId", quoteLifecycleTestRevID)
	req = withTestClaims(req, "user-1", []domain.UserRole{domain.RoleAdmin})
	req.Header.Set("Idempotency-Key", "lifecycle-retry-same-key-001")
	return req
}

// A retry with the SAME key replays the SAME transition — the command never
// executes twice, so a lost response cannot duplicate acceptance effects.
func TestHandleQuoteLifecycle_IdempotentRetryReplaysSameTransition(t *testing.T) {
	store := &quoteLifecycleIdempotentStore{stubStore: &stubStore{}, receipts: map[string]storage.IdempotencyResponse{}}
	server := &Server{Store: store}
	handler := server.RequireIdempotency("quote.accept-revision", http.HandlerFunc(server.HandleQuoteRevisionAccept))
	target := "/api/projects/" + quoteLifecycleTestProjectID + "/quote-revisions/" + quoteLifecycleTestRevID + ":accept"

	w := httptest.NewRecorder()
	handler.ServeHTTP(w, idempotentLifecycleRequest(target))
	if w.Code != http.StatusOK {
		t.Fatalf("first accept: expected 200, got %d: %s", w.Code, w.Body.String())
	}
	if store.acceptQuoteRevisionCalls != 1 {
		t.Fatalf("expected exactly one execution, got %d", store.acceptQuoteRevisionCalls)
	}

	w = httptest.NewRecorder()
	handler.ServeHTTP(w, idempotentLifecycleRequest(target))
	if w.Code != http.StatusOK {
		t.Fatalf("retried accept: expected replayed 200, got %d: %s", w.Code, w.Body.String())
	}
	if store.acceptQuoteRevisionCalls != 1 {
		t.Fatalf("retry must replay, not re-execute: %d calls", store.acceptQuoteRevisionCalls)
	}
}

func TestHandleCreateQuoteRevision_IdempotentReplayPreservesExactCommercialPayload(t *testing.T) {
	snapshot := commercialSnapshotTestDetail().CommercialSnapshot
	store := &quoteLifecycleIdempotentStore{
		stubStore: &stubStore{createInitialQuoteRevisionResult: &storage.CreateInitialQuoteRevisionResult{
			Revision: &domain.QuoteRevision{
				ID: quoteLifecycleTestRevID, ProjectID: quoteLifecycleTestProjectID,
				RevisionNumber: 1, Status: "draft", SourceType: "manual", CommercialSnapshot: snapshot,
			},
		}},
		receipts: map[string]storage.IdempotencyResponse{},
	}
	server := &Server{Store: store}
	handler := server.RequireIdempotency("quote.create-revision", http.HandlerFunc(server.HandleCreateInitialQuoteRevision))
	request := func() *http.Request {
		req := newCreateQuoteRevisionRequest("user-1", []domain.UserRole{domain.RoleAdmin}, `{}`)
		req.Header.Set("Idempotency-Key", "create-commercial-snapshot-001")
		return req
	}

	first := httptest.NewRecorder()
	handler.ServeHTTP(first, request())
	second := httptest.NewRecorder()
	handler.ServeHTTP(second, request())
	if first.Code != http.StatusCreated || second.Code != http.StatusCreated {
		t.Fatalf("create/replay status = %d/%d", first.Code, second.Code)
	}
	if store.createInitialQuoteRevisionCalls != 1 {
		t.Fatalf("replay executed writer %d times", store.createInitialQuoteRevisionCalls)
	}
	if second.Header().Get("Idempotency-Replayed") != "true" {
		t.Fatalf("missing replay receipt header: %v", second.Header())
	}
	if !bytes.Equal(first.Body.Bytes(), second.Body.Bytes()) {
		t.Fatalf("replay changed exact response bytes:\n%s\n%s", first.Body.Bytes(), second.Body.Bytes())
	}
	var response openapi.QuoteRevision
	if err := json.Unmarshal(second.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if response.CommercialSnapshot == nil || len(response.CommercialSnapshot.Lines) != 1 || response.CommercialSnapshot.Lines[0].Quantity != 1 || response.CommercialSnapshot.Units[0].QuoteLineId == "" {
		t.Fatalf("replayed response lost line authority: %+v", response.CommercialSnapshot)
	}
}

// #1648: an expired quote answers a typed 409 QUOTE_EXPIRED (warn, never a
// silent block); the optional body forwards the explicit acknowledgement; an
// empty body keeps the pre-#1648 contract; unknown fields are rejected.
func TestHandleQuoteRevisionAccept_ExpiredAcknowledgement(t *testing.T) {
	target := "/api/projects/" + quoteLifecycleTestProjectID + "/quote-revisions/" + quoteLifecycleTestRevID + ":accept"
	withBody := func(body string) *http.Request {
		req := httptest.NewRequest(http.MethodPost, target, strings.NewReader(body))
		req.SetPathValue("projectId", quoteLifecycleTestProjectID)
		req.SetPathValue("quoteRevisionId", quoteLifecycleTestRevID)
		return withTestClaims(req, "user-1", []domain.UserRole{domain.RoleAdmin})
	}

	store := &stubStore{acceptQuoteRevisionErr: domain.ErrQuoteRevisionExpired}
	server := &Server{Store: store}
	w := httptest.NewRecorder()
	server.HandleQuoteRevisionAccept(w, newQuoteLifecycleCommandRequest(target, "user-1", []domain.UserRole{domain.RoleAdmin}))
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), `"QUOTE_EXPIRED"`) {
		t.Fatalf("expired accept: %d %s", w.Code, w.Body.String())
	}
	if store.acceptQuoteRevisionCmd == nil || store.acceptQuoteRevisionCmd.AcknowledgeExpired {
		t.Fatalf("empty body must not acknowledge: %+v", store.acceptQuoteRevisionCmd)
	}

	store = &stubStore{}
	server = &Server{Store: store}
	w = httptest.NewRecorder()
	server.HandleQuoteRevisionAccept(w, withBody(`{"acknowledgeExpired":true}`))
	if w.Code != http.StatusOK {
		t.Fatalf("acknowledged accept: %d %s", w.Code, w.Body.String())
	}
	if store.acceptQuoteRevisionCmd == nil || !store.acceptQuoteRevisionCmd.AcknowledgeExpired {
		t.Fatalf("acknowledgement not forwarded: %+v", store.acceptQuoteRevisionCmd)
	}

	store = &stubStore{}
	server = &Server{Store: store}
	w = httptest.NewRecorder()
	server.HandleQuoteRevisionAccept(w, withBody(`{"acknowledgeExpired":true,"actorUserId":"spoof"}`))
	if w.Code != http.StatusBadRequest || store.acceptQuoteRevisionCalls != 0 {
		t.Fatalf("unknown field must reject before the store: %d calls=%d", w.Code, store.acceptQuoteRevisionCalls)
	}
}
