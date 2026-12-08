package engine

import "github.com/tiagofur/muebles-backend/internal/domain"

// OpeningGripApplies reports whether the project grip belongs on a furniture
// (#1723, owner 2026-12-08): a grip opens a door or a drawer, so a furniture
// without any front board (an open niche, a loose panel) takes none — no
// profile, strip, supports, notches, depth reduction or purchase. Every
// producer of the grip (authoring resolve, quote, production release) asks
// here before projecting the recipe.
//
// Fronts are read from the resolved boards of THIS furniture (component
// placement door / drawer front, or the FRENTE material role), after the
// parameter bindings that add or remove components. Codes and names are
// never consulted: the workshop names its library as it likes.
func OpeningGripApplies(module domain.Module, catalog domain.Catalog, dims LayoutDims, optionChoices map[string]string, parameters map[string]any) (bool, error) {
	if len(module.ParameterDefinitions) > 0 {
		definitions := append([]domain.FurnitureParameterDefinition(nil), module.ParameterDefinitions...)
		definitions = append(definitions, domain.ProjectFurnitureDimensionParameters()...)
		values, _, err := domain.EvaluateFurnitureParameters(definitions, parameters)
		if err != nil {
			return false, err
		}
		module = ApplyEvaluatedComponentBindings(module, values)
		module = ApplyEvaluatedAgregadoBindings(module, values)
	}
	boards, err := resolveLayoutBoards(module, catalog, dims, optionChoices, resolveOptions{})
	if err != nil {
		return false, err
	}
	for i := range boards {
		if boardIsOpeningFront(&boards[i]) {
			return true, nil
		}
	}
	return false, nil
}
