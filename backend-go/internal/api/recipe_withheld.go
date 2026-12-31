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

// withholdDefinitionRecipes takes the construction out of the definitions that
// SketchUp reads. The plugin refuses a parameter without a consumer, so it
// stays, without its joint: stations, families and recipes. The revision and
// the hashes stay too: they name the catalog the server resolves with.
func withholdDefinitionRecipes(catalog *workshopFurnitureCatalog) {
	definitions := make(map[string]workshopFurnitureDefinition, len(catalog.Definitions))
	for id, definition := range catalog.Definitions {
		parameters := make([]workshopFurnitureParameter, len(definition.Parameters))
		for i, parameter := range definition.Parameters {
			if parameter.Binding != nil && parameter.Binding.Relationship != nil {
				binding := *parameter.Binding
				if binding.Kind == domain.FurnitureParameterBindingStructureRelationship {
					joint := binding.Relationship
					binding.Relationship = &domain.FurnitureParameterRelationshipBinding{
						Kind: joint.Kind, SourceRole: joint.SourceRole, SourceFace: joint.SourceFace, Targets: joint.Targets,
					}
				} else {
					binding.Relationship = nil
				}
				parameter.Binding = &binding
			}
			parameters[i] = parameter
		}
		definition.Parameters = parameters
		definitions[id] = definition
	}
	catalog.Definitions = definitions
}
