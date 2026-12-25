package api

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
)

// Contrato (#1884): un mueble con parámetros no cotizables llega al usuario
// con el mueble y el parámetro por nombre, nunca como error interno.

type unpriceableStore struct {
	*stubStore
	err error
}

func (s *unpriceableStore) MarkDesignDimsAuthoritative(context.Context, *domain.Project) error {
	return s.err
}

func TestUnpriceableUnitParametersReachTheUser(t *testing.T) {
	refused := &engine.UnitParametersError{Furniture: "Alacena", Parameter: "Entrepaños", Reason: "está fuera del rango permitido"}
	const id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
	store := &unpriceableStore{stubStore: &stubStore{projectReturnedByID: &domain.Project{ID: id}}, err: fmt.Errorf("lectura: %w", refused)}
	srv := &Server{Store: store}
	named := func(name string, rr *httptest.ResponseRecorder, status int) {
		t.Helper()
		if rr.Code != status || !strings.Contains(rr.Body.String(), refused.Error()) {
			t.Errorf("%s: status=%d want %d body=%s", name, rr.Code, status, rr.Body.String())
		}
	}

	req := withClaims(httptest.NewRequest(http.MethodPost, "/api/projects/"+id+"/calculate", nil), "admin", string(domain.RoleAdmin))
	req.SetPathValue("id", id)
	rr := httptest.NewRecorder()
	srv.HandleProjectCalculate(rr, req)
	named("live price", rr, http.StatusBadRequest)

	rr = httptest.NewRecorder()
	if srv.freezeProjectPrice(rr, req, &domain.Project{ID: id}, domain.Catalog{}) {
		t.Error("the price must not be frozen")
	}
	named("freeze on close", rr, http.StatusUnprocessableEntity)

	frozen := fmt.Errorf("%w: %w", domain.ErrQuoteUnitUnfreezable, refused)
	for name, respond := range map[string]func(http.ResponseWriter, error){
		"first quote":   func(w http.ResponseWriter, err error) { respondWithQuoteLifecycleError(w, err, "create") },
		"requote":       respondWithQuoteRequoteError,
		"price refresh": respondWithPriceRefreshError,
	} {
		rr = httptest.NewRecorder()
		respond(rr, frozen)
		named(name, rr, http.StatusConflict)
	}
}
