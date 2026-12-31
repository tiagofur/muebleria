package api

import (
	"net/http"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/domain"
)

// recipesWithheld says whether the caller's workshop reads its catalog without
// the recipes of its factory (#454). ok is false when it cannot know, and then
// the answer is already written: a recipe never leaves by mistake.
func (s *Server) recipesWithheld(w http.ResponseWriter, r *http.Request) (withheld, ok bool) {
	withheld, err := s.Store.CatalogRecipesWithheld(r.Context())
	if err != nil {
		respondWithInternalError(w, err, "read whether the recipes are withheld")
		return false, false
	}
	return withheld, true
}

// withheldCatalog is the catalog a store without recipes reads, nil for every
// other workshop. ok is false when the answer is already written.
func (s *Server) withheldCatalog(w http.ResponseWriter, r *http.Request) (catalog *domain.Catalog, ok bool) {
	withheld, ok := s.recipesWithheld(w, r)
	if !ok || !withheld {
		return nil, ok
	}
	full, err := s.Store.GetFullCatalog(r.Context())
	if err != nil {
		respondWithInternalError(w, err, "load the catalog without recipes")
		return nil, false
	}
	domain.WithholdCatalogRecipes(&full)
	return &full, true
}

// respondWithheldByID answers one row of a catalog without recipes.
func respondWithheldByID[T any](w http.ResponseWriter, list []T, id string, key func(T) (string, int64), missing string) {
	for _, row := range list {
		if rowID, version := key(row); rowID == id {
			w.Header().Set("ETag", FormatVersionETag(version))
			respondWithJSON(w, http.StatusOK, row)
			return
		}
	}
	respondWithError(w, http.StatusNotFound, missing)
}

// requireOwnRecipes stops what would write or read back a recipe.
func (s *Server) requireOwnRecipes(w http.ResponseWriter, r *http.Request) bool {
	withheld, ok := s.recipesWithheld(w, r)
	if ok && withheld {
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeForbidden,
			"Las recetas de estos muebles son de tu fábrica. Pedile a ella los cambios.", nil)
	}
	return ok && !withheld
}
