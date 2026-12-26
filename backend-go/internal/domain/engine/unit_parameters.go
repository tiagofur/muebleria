package engine

import (
	"fmt"
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Contrato (#1884): los parámetros tipados de una unidad deciden su
// composición. La liberación y todos los precios pasan por aquí: se cobra la
// misma cantidad de piezas que se corta.

// UnitParametersError is a typed parameter the furniture cannot be priced
// with. The text names the furniture and the parameter, in Spanish.
type UnitParametersError struct {
	Furniture string
	Parameter string
	Reason    string
}

func (e *UnitParametersError) Error() string {
	if e.Parameter == "" {
		return fmt.Sprintf("el mueble %s no se puede cotizar: %s", e.Furniture, e.Reason)
	}
	return fmt.Sprintf("el mueble %s no se puede cotizar: el parámetro %s %s", e.Furniture, e.Parameter, e.Reason)
}

// evaluateUnitParameters evaluates one physical unit's parameters against the
// module's typed definitions plus the projected dimensions.
func evaluateUnitParameters(module domain.Module, parameters map[string]any) (map[string]any, []domain.FurnitureParameterIssue, error) {
	definitions := append([]domain.FurnitureParameterDefinition(nil), module.ParameterDefinitions...)
	definitions = append(definitions, domain.ProjectFurnitureDimensionParameters()...)
	return domain.EvaluateFurnitureParameters(definitions, parameters)
}

// composeUnitModule applies the evaluated quantities and conditions. unsafe
// names the first quantity parameter that is not a safe whole count.
func composeUnitModule(module domain.Module, values map[string]any) (prepared domain.Module, unsafe string) {
	for _, definition := range module.ParameterDefinitions {
		if definition.Binding == nil || (definition.Binding.Kind != domain.FurnitureParameterBindingComponentQuantity && definition.Binding.Kind != domain.FurnitureParameterBindingAgregadoQuantity) {
			continue
		}
		value, ok := values[definition.Name].(float64)
		if !ok || !releaseUnitSafeInteger(value) || value < 0 {
			return module, definition.Name
		}
	}
	return ApplyEvaluatedAgregadoBindings(ApplyEvaluatedComponentBindings(module, values), values), ""
}

// ComposePricedModule returns the module as this unit is manufactured, plus its
// evaluated parameters. It never falls back to the catalog composition: an
// undeclared, invalid or unresolvable parameter is an UnitParametersError.
//
// parameters is nil for a line quoted without a design. Such a line cannot
// state a value, so a required parameter without default leaves the catalog
// composition it has always priced.
func ComposePricedModule(module domain.Module, catalog domain.Catalog, parameters map[string]any) (domain.Module, map[string]any, error) {
	typed := domain.TypedFurnitureParameters(parameters)
	if len(module.ParameterDefinitions) == 0 && len(typed) == 0 {
		return module, nil, nil
	}
	values, err := PriceableUnitParameters(module, typed)
	if err != nil {
		return module, nil, err
	}
	for _, issue := range domain.ValidateModuleFurnitureParameterConsumers(module, catalog) {
		return module, nil, &UnitParametersError{Furniture: FurnitureLabel(module), Parameter: parameterLabel(module, issue.Parameter),
			Reason: "no apunta a una única pieza del mueble; corregilo en el catálogo"}
	}
	bound := module
	if len(typed) == 0 {
		// Only what has a value can be applied to a line without a design.
		bound.ParameterDefinitions = nil
		for _, definition := range module.ParameterDefinitions {
			if _, ok := values[definition.Name]; ok {
				bound.ParameterDefinitions = append(bound.ParameterDefinitions, definition)
			}
		}
	}
	prepared, unsafe := composeUnitModule(bound, values)
	if unsafe != "" {
		return module, nil, &UnitParametersError{Furniture: FurnitureLabel(module), Parameter: parameterLabel(module, unsafe),
			Reason: "necesita una cantidad entera"}
	}
	prepared.ParameterDefinitions = module.ParameterDefinitions
	return prepared, values, nil
}

// PriceableUnitParameters evaluates the typed parameters of one unit and
// refuses the first one that cannot be priced.
func PriceableUnitParameters(module domain.Module, parameters map[string]any) (map[string]any, error) {
	typed := domain.TypedFurnitureParameters(parameters)
	values, issues, err := evaluateUnitParameters(module, typed)
	if err != nil {
		return nil, &UnitParametersError{Furniture: FurnitureLabel(module), Reason: "sus parámetros están mal definidos en el catálogo"}
	}
	for _, issue := range issues {
		if issue.Code == domain.FurnitureParameterRequired && len(typed) == 0 {
			continue
		}
		return nil, &UnitParametersError{Furniture: FurnitureLabel(module), Parameter: parameterLabel(module, issue.Parameter), Reason: parameterIssueReason(issue.Code)}
	}
	return values, nil
}

func parameterIssueReason(code domain.FurnitureParameterIssueCode) string {
	switch code {
	case domain.FurnitureParameterUnknown:
		return "no existe en su definición"
	case domain.FurnitureParameterRequired:
		return "es obligatorio y no tiene valor"
	case domain.FurnitureParameterOutOfRange:
		return "está fuera del rango permitido"
	default:
		return "tiene un valor no válido"
	}
}

// FurnitureLabel names a furniture the way the workshop reads it.
func FurnitureLabel(module domain.Module) string {
	label := strings.TrimSpace(module.Name)
	if code := strings.TrimSpace(module.Code); code != "" {
		label = strings.TrimSpace(label + " (" + code + ")")
	}
	if label == "" {
		return module.ID
	}
	return label
}

func parameterLabel(module domain.Module, name string) string {
	for _, definition := range module.ParameterDefinitions {
		if label := strings.TrimSpace(definition.Label); definition.Name == name && label != "" {
			return "«" + label + "»"
		}
	}
	return "«" + name + "»"
}
