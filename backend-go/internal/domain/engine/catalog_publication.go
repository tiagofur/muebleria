package engine

import (
	"encoding/json"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #454: the projection of the factory's catalog that its stores may receive.
// It lives next to the resolver because the choices a sale has to make are the
// ones the resolver consumes.

// catalogComposition is everything one piece of furniture is built from.
type catalogComposition struct {
	structure  *domain.Structure
	instances  []domain.ComponentInstance
	components []domain.Component
	agregados  []domain.Agregado
	// agregadoRoles are the choices of which subassembly to mount.
	agregadoRoles []string
	hardwareLines []domain.HardwareLine
	complete      bool
}

func composeCatalogProduct(module domain.Module, catalog domain.Catalog) catalogComposition {
	out := catalogComposition{complete: true, instances: slices.Clone(module.Components), hardwareLines: slices.Clone(module.HardwareLines)}
	agregadoInstances := slices.Clone(module.Agregados)
	if strings.TrimSpace(module.StructureID) != "" {
		if structure, ok := findStructure(catalog, module.StructureID); ok {
			out.structure = &structure
			out.instances = append(out.instances, structure.Components...)
			agregadoInstances = append(agregadoInstances, structure.Agregados...)
		} else {
			out.complete = false
		}
	}
	seen := map[string]bool{}
	mount := func(id string) {
		if seen[id] {
			return
		}
		seen[id] = true
		agregado, ok := findAgregado(catalog, id)
		if !ok {
			out.complete = false
			return
		}
		out.agregados = append(out.agregados, agregado)
		out.instances = append(out.instances, agregado.Components...)
		out.hardwareLines = append(out.hardwareLines, agregado.HardwareLines...)
	}
	for _, instance := range agregadoInstances {
		role := strings.TrimSpace(instance.OptionRole)
		if role != "" && !slices.Contains(out.agregadoRoles, role) {
			out.agregadoRoles = append(out.agregadoRoles, role)
		}
		group, chosen := publicationGroup(catalog, "agregado", role)
		if strings.TrimSpace(instance.AgregadoID) != "" || !chosen {
			mount(instance.AgregadoID)
		}
		for _, id := range group.OptionIDs {
			mount(id)
		}
	}
	seenComponents := map[string]bool{}
	for _, instance := range out.instances {
		if seenComponents[instance.ComponentID] {
			continue
		}
		seenComponents[instance.ComponentID] = true
		if component, ok := findComponent(catalog, instance.ComponentID); ok {
			out.components = append(out.components, component)
		} else {
			out.complete = false
		}
	}
	return out
}

func publicationGroup(catalog domain.Catalog, kind, role string) (domain.OptionGroup, bool) {
	if role == "" {
		return domain.OptionGroup{}, false
	}
	for _, group := range catalog.OptionGroups {
		// The resolver matches the role of a board exactly.
		if group.Kind == kind && (group.Code == role || (kind != "board" && strings.EqualFold(strings.TrimSpace(group.Code), role))) {
			return group, true
		}
	}
	return domain.OptionGroup{}, false
}

// BuildCatalogPublication projects the chosen furniture. The result only
// depends on the catalog and on which products were chosen, not on their order.
func BuildCatalogPublication(catalog domain.Catalog, productIDs []string) (domain.CatalogPublicationContent, []domain.CatalogPublicationIssue, error) {
	content := domain.CatalogPublicationContent{Items: []domain.CatalogPublicationItem{}}
	issues := []domain.CatalogPublicationIssue{}
	modules := []domain.Module{}
	for _, id := range productIDs {
		if module, ok := findModule(catalog, id); ok {
			modules = append(modules, module)
		} else {
			issues = append(issues, domain.CatalogPublicationIssue{Code: domain.CatalogIssueProductMissing, ProductID: id})
		}
	}
	sort.SliceStable(issues, func(i, j int) bool { return issues[i].ProductID < issues[j].ProductID })
	sort.SliceStable(modules, func(i, j int) bool {
		if modules[i].Code != modules[j].Code {
			return modules[i].Code < modules[j].Code
		}
		return modules[i].ID < modules[j].ID
	})
	options, codes := publicationOptions(catalog), catalogCodes(catalog)
	usedOptions, usedCategories := map[string]bool{}, map[string]bool{}
	for _, module := range modules {
		composition := composeCatalogProduct(module, catalog)
		product := publicationProduct(module)
		product.Choices = publicationChoices(module, composition, catalog, options)
		issue := func(code domain.CatalogPublicationIssueCode, role string) {
			issues = append(issues, domain.CatalogPublicationIssue{Code: code, ProductID: module.ID, ProductCode: module.Code, ProductName: module.Name, Role: role})
		}
		if module.WidthMm <= 0 || module.HeightMm <= 0 || module.DepthMm <= 0 {
			issue(domain.CatalogIssueMeasuresMissing, "")
		}
		if !composition.complete || (len(composition.instances) == 0 && len(module.BoardParts) == 0) {
			issue(domain.CatalogIssueDefinitionIncomplete, "")
		}
		for _, choice := range product.Choices {
			if choice.Required && len(choice.OptionIDs) == 0 {
				issue(domain.CatalogIssueChoiceWithoutOptions, choice.Role)
			}
			for _, id := range choice.OptionIDs {
				usedOptions[id] = true
			}
		}
		usedCategories[product.CategoryID] = true
		checksum, err := domain.CatalogPublicationHash(product)
		if err != nil {
			return content, nil, err
		}
		source, err := publicationSourceFingerprint(module, composition)
		if err != nil {
			return content, nil, err
		}
		recipe, err := publicationRecipeFingerprint(module, composition, codes)
		if err != nil {
			return content, nil, err
		}
		content.Items = append(content.Items, domain.CatalogPublicationItem{Product: product, Checksum: checksum, SourceVersion: module.Version,
			SourceFingerprint: source, RecipeFingerprint: recipe})
	}
	content.Manifest = domain.CatalogPublicationManifest{SchemaVersion: domain.CatalogPublicationSchemaVersion, Options: []domain.CatalogPublicationOption{}}
	for id := range usedOptions {
		content.Manifest.Options = append(content.Manifest.Options, options[id])
	}
	sort.Slice(content.Manifest.Options, func(i, j int) bool {
		a, b := content.Manifest.Options[i], content.Manifest.Options[j]
		if a.Kind != b.Kind {
			return a.Kind < b.Kind
		}
		if a.Code != b.Code {
			return a.Code < b.Code
		}
		return a.ID < b.ID
	})
	categories := []domain.CatalogPublicationCategory{}
	for _, category := range catalog.Categories {
		categories = append(categories, domain.CatalogPublicationCategory{ID: category.ID, Name: category.Name, ParentID: category.ParentID, SortOrder: category.SortOrder})
	}
	sort.Slice(categories, func(i, j int) bool {
		if categories[i].SortOrder != categories[j].SortOrder {
			return categories[i].SortOrder < categories[j].SortOrder
		}
		return categories[i].ID < categories[j].ID
	})
	content.Manifest.Categories = domain.CatalogPublicationCategoryPath(categories, usedCategories)
	return content, issues, nil
}

func publicationProduct(module domain.Module) domain.CatalogPublicationProduct {
	product := domain.CatalogPublicationProduct{
		ProductID: module.ID, Code: module.Code, Name: module.Name, CategoryID: module.CategoryID,
		FurnitureType: module.FurnitureType, PanelThicknessDim: module.PanelThicknessDim, ImageURL: module.ImageURL,
		WidthMm: module.WidthMm, HeightMm: module.HeightMm, DepthMm: module.DepthMm,
		BaseMode: module.BaseMode, BaseClearanceMm: module.BaseClearanceMm,
		Presets: []domain.CatalogPublicationMeasures{}, Parameters: []domain.CatalogPublicationParameter{},
	}
	if product.FurnitureType == "" {
		product.FurnitureType = "inferior"
	}
	if product.BaseMode == "" {
		product.BaseMode = "none"
	}
	for _, preset := range module.Presets {
		product.Presets = append(product.Presets, domain.CatalogPublicationMeasures{Name: preset.Name, WidthMm: preset.WidthMm, HeightMm: preset.HeightMm, DepthMm: preset.DepthMm})
	}
	definitions := slices.Clone(module.ParameterDefinitions)
	sort.SliceStable(definitions, func(i, j int) bool {
		if definitions[i].SortOrder != definitions[j].SortOrder {
			return definitions[i].SortOrder < definitions[j].SortOrder
		}
		return definitions[i].Name < definitions[j].Name
	})
	for _, definition := range definitions {
		// Metadata annotates the recipe for the workshop itself.
		if definition.Category == domain.FurnitureParameterCategoryMetadata {
			continue
		}
		product.Parameters = append(product.Parameters, domain.CatalogPublicationParameter{
			Name: definition.Name, Label: definition.Label, Type: definition.Type, Category: definition.Category, Unit: definition.Unit,
			Required: definition.Required, DefaultValue: definition.DefaultValue, Min: definition.Min, Max: definition.Max, Step: definition.Step,
			Integer: definition.Integer, MaxLength: definition.MaxLength, Options: definition.Options,
		})
	}
	return product
}

// publicationOptions projects everything active that a choice may offer.
func publicationOptions(catalog domain.Catalog) map[string]domain.CatalogPublicationOption {
	out := map[string]domain.CatalogPublicationOption{}
	for _, board := range catalog.Materials {
		if board.Active {
			out[board.ID] = domain.CatalogPublicationOption{ID: board.ID, Kind: "board", Code: board.Code, Name: board.Name, ThicknessMm: float64(board.ThicknessMm),
				Grain: board.GrainDefault, ImageURL: board.ImageURL, PreviewColor: board.PreviewColor, PreviewTextureURL: board.PreviewTextureURL}
		}
	}
	for _, edge := range catalog.Edges {
		if edge.Active {
			option := domain.CatalogPublicationOption{ID: edge.ID, Kind: "edge", Code: edge.Code, Name: edge.Name, ThicknessMm: edge.ThicknessMm}
			if edge.PreviewColor != nil {
				option.PreviewColor = *edge.PreviewColor
			}
			out[edge.ID] = option
		}
	}
	for _, hardware := range catalog.Hardware {
		if hardware.Active {
			option := domain.CatalogPublicationOption{ID: hardware.ID, Kind: "hardware", Code: hardware.Code, Name: hardware.Name, ImageURL: hardware.ImageURL}
			if hardware.PreviewColor != nil {
				option.PreviewColor = *hardware.PreviewColor
			}
			out[hardware.ID] = option
		}
	}
	for _, agregado := range catalog.Agregados {
		if agregado.Active {
			out[agregado.ID] = domain.CatalogPublicationOption{ID: agregado.ID, Kind: "agregado", Code: agregado.Code, Name: agregado.Name}
		}
	}
	return out
}

// baseTreatmentConsumes reports whether the resolver keeps a line of this role
// with the base of the furniture.
func baseTreatmentConsumes(baseMode, role string) bool {
	switch strings.TrimSpace(role) {
	case zocloStripRole:
		return baseMode == baseModePlinthStrip
	case patasRole:
		return baseMode == baseModeLegs || baseMode == baseModePlinthBoard || baseMode == baseModePlinthStrip
	}
	return true
}

func publicationChoices(module domain.Module, composition catalogComposition, catalog domain.Catalog, options map[string]domain.CatalogPublicationOption) []domain.CatalogPublicationChoice {
	choices := []domain.CatalogPublicationChoice{}
	seen := map[string]bool{}
	add := func(kind, role string, build func() (domain.CatalogPublicationChoice, bool)) {
		role = strings.TrimSpace(role)
		key := kind + ":" + role
		if kind != "board" {
			key = strings.ToUpper(key)
		}
		if role == "" || seen[key] {
			return
		}
		seen[key] = true
		if choice, ok := build(); ok {
			choices = append(choices, choice)
		}
	}
	fromGroup := func(role string, group domain.OptionGroup, required bool) domain.CatalogPublicationChoice {
		choice := domain.CatalogPublicationChoice{Role: strings.TrimSpace(role), Name: group.Name, Kind: group.Kind, Required: required, OptionIDs: []string{}}
		for _, id := range group.OptionIDs {
			if _, active := options[id]; active && !slices.Contains(choice.OptionIDs, id) {
				choice.OptionIDs = append(choice.OptionIDs, id)
			}
		}
		return choice
	}

	board := func(role string) {
		add("board", role, func() (domain.CatalogPublicationChoice, bool) {
			for _, code := range append([]string{strings.TrimSpace(role)}, legacyFrontAliasTargets(role)...) {
				if group, ok := publicationGroup(catalog, "board", code); ok && len(group.OptionIDs) > 0 {
					return fromGroup(role, group, true), true
				}
			}
			// The workshop curated nothing for this role: every active board, as
			// in its own screens.
			choice := domain.CatalogPublicationChoice{Role: strings.TrimSpace(role), Name: strings.TrimSpace(role), Kind: "board", Required: true, OptionIDs: []string{}}
			for _, material := range catalog.Materials {
				if material.Active {
					choice.OptionIDs = append(choice.OptionIDs, material.ID)
				}
			}
			slices.Sort(choice.OptionIDs)
			return choice, true
		})
	}
	for _, component := range composition.components {
		for _, role := range component.OptionRoles {
			board(role)
		}
	}
	for _, part := range module.BoardParts {
		board(part.OptionRole)
	}
	// Without a choice the band of the chosen board applies.
	add("edge", "EDGE", func() (domain.CatalogPublicationChoice, bool) {
		group, ok := publicationGroup(catalog, "edge", "EDGE")
		return fromGroup("EDGE", group, false), ok
	})

	hardware := func(role, hardwareID string) {
		if strings.TrimSpace(hardwareID) != "" || !baseTreatmentConsumes(module.BaseMode, role) {
			return
		}
		add("hardware", role, func() (domain.CatalogPublicationChoice, bool) {
			if group, ok := publicationGroup(catalog, "hardware", strings.TrimSpace(role)); ok {
				return fromGroup(role, group, group.Required), true
			}
			return domain.CatalogPublicationChoice{Role: strings.TrimSpace(role), Name: strings.TrimSpace(role), Kind: "hardware", Required: true, OptionIDs: []string{}}, true
		})
	}
	for _, instance := range composition.instances {
		if instance.Overrides == nil {
			continue
		}
		for _, placement := range instance.Overrides.HardwarePlacements {
			hardware(placement.OptionRole, placement.HardwareID)
		}
	}
	for _, line := range composition.hardwareLines {
		hardware(line.OptionRole, line.HardwareID)
	}
	// The resolver only adds these lines when somebody chose their hardware.
	base := map[string]string{baseModePlinthStrip: zocloStripRole, baseModeLegs: patasRole}[module.BaseMode]
	if _, offered := publicationGroup(catalog, "hardware", base); offered {
		hardware(base, "")
	}

	for _, role := range composition.agregadoRoles {
		add("agregado", role, func() (domain.CatalogPublicationChoice, bool) {
			group, ok := publicationGroup(catalog, "agregado", role)
			return fromGroup(role, group, group.Required), ok
		})
	}
	for _, agregado := range composition.agregados {
		for _, kitID := range AgregadoKitIDs(agregado) {
			for _, group := range linkedAccessoryGroups(catalog, kitID) {
				add("hardware", group.Code, func() (domain.CatalogPublicationChoice, bool) {
					return fromGroup(group.Code, group, group.Required), true
				})
			}
		}
	}
	return choices
}

// catalogRecipe is how the factory builds the furniture. Costs, notes and
// dates are not part of it.
func catalogRecipe(module domain.Module, composition catalogComposition) (domain.Module, *domain.Structure, []domain.Component, []domain.Agregado) {
	module.BaseLaborCost, module.Notes, module.Version = 0, "", 0
	module.CreatedAt, module.UpdatedAt = time.Time{}, time.Time{}
	var structure *domain.Structure
	if composition.structure != nil {
		clean := *composition.structure
		clean.Notes, clean.History, clean.Revision, clean.Version = "", nil, 0, 0
		clean.CreatedAt, clean.UpdatedAt = time.Time{}, time.Time{}
		structure = &clean
	}
	components := slices.Clone(composition.components)
	sort.Slice(components, func(i, j int) bool { return components[i].ID < components[j].ID })
	for i := range components {
		components[i].Notes, components[i].Version = "", 0
		components[i].CreatedAt, components[i].UpdatedAt = time.Time{}, time.Time{}
	}
	agregados := slices.Clone(composition.agregados)
	sort.Slice(agregados, func(i, j int) bool { return agregados[i].ID < agregados[j].ID })
	for i := range agregados {
		agregados[i].Notes, agregados[i].Version, agregados[i].CurrentRevisionID = "", 0, nil
		agregados[i].CreatedAt, agregados[i].UpdatedAt = time.Time{}, time.Time{}
	}
	return module, structure, components, agregados
}

// publicationSourceFingerprint moves when the factory builds the furniture in
// another way.
func publicationSourceFingerprint(module domain.Module, composition catalogComposition) (string, error) {
	module, structure, components, agregados := catalogRecipe(module, composition)
	parts := []any{module}
	if structure != nil {
		parts = append(parts, *structure)
	}
	return domain.CatalogPublicationHash(append(parts, components, agregados))
}

// publicationRecipeFingerprint is the same for a piece of furniture and for a
// faithful copy of it in another workshop: it names what it is built from by
// code and not by id, and leaves out what is only commercial.
func publicationRecipeFingerprint(module domain.Module, composition catalogComposition, codes map[string]string) (string, error) {
	module, structure, components, agregados := catalogRecipe(module, composition)
	module.Code, module.Name, module.CategoryID, module.ImageURL = "", "", "", ""
	if structure != nil {
		structure.Name = ""
	}
	for i := range components {
		components[i].Name = ""
	}
	for i := range agregados {
		agregados[i].Name, agregados[i].Description = "", ""
	}
	raw, err := json.Marshal(map[string]any{"module": module, "structure": structure, "components": components, "agregados": agregados})
	if err != nil {
		return "", err
	}
	var document any
	if err := json.Unmarshal(raw, &document); err != nil {
		return "", err
	}
	// The module itself has another id and another code in each workshop.
	delete(document.(map[string]any)["module"].(map[string]any), "id")
	portable, err := portableRecipe(document, codes)
	if err != nil {
		return "", err
	}
	return domain.CatalogPublicationHash(portable)
}

// portableRecipe replaces the ids of the catalog by codes, drops the ids of
// the rows and sorts the lists: a copy may load them in another order. An id
// that the catalog does not know stays, so it only equals itself.
func portableRecipe(value any, codes map[string]string) (any, error) {
	switch typed := value.(type) {
	case string:
		if code, ok := codes[typed]; ok {
			return code, nil
		}
	case map[string]any:
		for key, child := range typed {
			if id, ok := child.(string); ok && key == "id" {
				if _, known := codes[id]; !known && uuid.Validate(id) == nil {
					delete(typed, key)
					continue
				}
			}
			portable, err := portableRecipe(child, codes)
			if err != nil {
				return nil, err
			}
			typed[key] = portable
		}
	case []any:
		sorted, objects := make([]string, len(typed)), len(typed) > 0
		for i, child := range typed {
			portable, err := portableRecipe(child, codes)
			if err != nil {
				return nil, err
			}
			typed[i] = portable
			_, isObject := child.(map[string]any)
			objects = objects && isObject
			raw, err := json.Marshal(portable)
			if err != nil {
				return nil, err
			}
			sorted[i] = string(raw)
		}
		if objects {
			slices.Sort(sorted)
			return sorted, nil
		}
	}
	return value, nil
}

// catalogCodes names everything a recipe refers to.
func catalogCodes(catalog domain.Catalog) map[string]string {
	codes := map[string]string{}
	for _, item := range catalog.Structures {
		codes[item.ID] = "structure:" + item.Code
	}
	for _, item := range catalog.Components {
		codes[item.ID] = "component:" + item.Code
	}
	for _, item := range catalog.Agregados {
		codes[item.ID] = "agregado:" + item.Code
	}
	for _, item := range catalog.Hardware {
		codes[item.ID] = "hardware:" + item.Code
	}
	for _, item := range catalog.Materials {
		codes[item.ID] = "board:" + item.Code
	}
	for _, item := range catalog.Edges {
		codes[item.ID] = "edge:" + item.Code
	}
	delete(codes, "")
	return codes
}
