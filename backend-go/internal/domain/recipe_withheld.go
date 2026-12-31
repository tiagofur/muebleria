package domain

import (
	"sort"
	"strings"
)

// ModuleAgregadoChoice is an interchangeable sub-assembly of a furniture whose
// recipe is withheld (#454): which option group picks it and which one it
// carries when nobody picks.
type ModuleAgregadoChoice struct {
	OptionRole string `json:"option_role"`
	AgregadoID string `json:"agregado_id"`
}

// WithholdCatalogRecipes takes the recipes out of a catalog that is about to
// be read by a store (#454): formulas, joints, drillings, hardware lists and
// piece lists. What stays is what a person needs to choose a furniture and its
// options. The groups each furniture asks for are derived here, from the
// recipe, because the reader can no longer derive them.
func WithholdCatalogRecipes(cat *Catalog) {
	roles := recipeRoles{
		components: make(map[string]*Component, len(cat.Components)),
		structures: make(map[string]*Structure, len(cat.Structures)),
		agregados:  make(map[string]*Agregado, len(cat.Agregados)),
		groups:     cat.OptionGroups,
	}
	for i := range cat.Components {
		roles.components[cat.Components[i].ID] = &cat.Components[i]
	}
	for i := range cat.Structures {
		roles.structures[cat.Structures[i].ID] = &cat.Structures[i]
	}
	for i := range cat.Agregados {
		roles.agregados[cat.Agregados[i].ID] = &cat.Agregados[i]
	}

	modules := make([]Module, len(cat.Modules))
	for i, m := range cat.Modules {
		modules[i] = roles.withholdModule(m)
	}
	agregados := make([]Agregado, len(cat.Agregados))
	for i, a := range cat.Agregados {
		agregados[i] = roles.withholdAgregado(a)
	}
	structures := make([]Structure, len(cat.Structures))
	for i, st := range cat.Structures {
		structures[i] = Structure{
			ID: st.ID, Code: st.Code, Name: st.Name, WidthMm: st.WidthMm, HeightMm: st.HeightMm, DepthMm: st.DepthMm,
			Presets: st.Presets, Active: st.Active, Revision: st.Revision,
			CreatedAt: st.CreatedAt, UpdatedAt: st.UpdatedAt, Version: st.Version,
		}
	}
	cat.Modules, cat.Agregados, cat.Structures = modules, agregados, structures
	cat.Components = []Component{}
	for i := range cat.Hardware {
		cat.Hardware[i].Machining = nil
	}
}

type recipeRoles struct {
	components map[string]*Component
	structures map[string]*Structure
	agregados  map[string]*Agregado
	groups     []OptionGroup
}

// withholdModule lists every field that stays, so a new recipe field of the
// module is withheld until someone decides otherwise.
func (r recipeRoles) withholdModule(m Module) Module {
	used := map[string]bool{}
	var choices []ModuleAgregadoChoice
	r.lines(m.HardwareLines, used)
	r.instances(m.Components, used)
	r.subassemblies(m.Agregados, used, &choices)
	doors := r.placesDoor(m.Components)
	if st := r.structures[m.StructureID]; st != nil {
		r.instances(st.Components, used)
		r.subassemblies(st.Agregados, used, &choices)
		doors = doors || r.placesDoor(st.Components)
	}
	if doors {
		used[HingeDemandRole] = true
	}
	out := Module{
		ID: m.ID, Code: m.Code, Name: m.Name, BaseLaborCost: m.BaseLaborCost,
		WidthMm: m.WidthMm, HeightMm: m.HeightMm, DepthMm: m.DepthMm, CategoryID: m.CategoryID,
		// The id alone: it tells a parametric furniture from a fixed one.
		StructureID:   m.StructureID,
		FurnitureType: m.FurnitureType, PanelThicknessDim: m.PanelThicknessDim,
		BaseMode: m.BaseMode, BaseClearanceMm: m.BaseClearanceMm, Presets: m.Presets,
		ImageURL: m.ImageURL, Notes: m.Notes, BoardParts: []BoardPart{}, HardwareLines: []HardwareLine{},
		Version: m.Version, CreatedAt: m.CreatedAt, UpdatedAt: m.UpdatedAt,
		RecipeWithheld: true, OptionRoles: sortedRoles(used), AgregadoChoices: choices,
	}
	for _, definition := range m.ParameterDefinitions {
		definition.Binding = nil
		out.ParameterDefinitions = append(out.ParameterDefinitions, definition)
	}
	return out
}

func (r recipeRoles) withholdAgregado(a Agregado) Agregado {
	used := map[string]bool{}
	r.agregado(&a, used)
	return Agregado{
		ID: a.ID, Code: a.Code, Name: a.Name, Description: a.Description, Notes: a.Notes,
		WidthMm: a.WidthMm, HeightMm: a.HeightMm, DepthMm: a.DepthMm, Active: a.Active,
		CreatedAt: a.CreatedAt, UpdatedAt: a.UpdatedAt, Version: a.Version,
		RecipeWithheld: true, OptionRoles: sortedRoles(used),
	}
}

func addRole(used map[string]bool, role string) {
	if role = strings.TrimSpace(role); role != "" {
		used[role] = true
	}
}

func (r recipeRoles) lines(lines []HardwareLine, used map[string]bool) {
	for _, line := range lines {
		if line.HardwareID == "" {
			addRole(used, line.OptionRole)
		}
	}
}

func (r recipeRoles) instances(instances []ComponentInstance, used map[string]bool) {
	for _, inst := range instances {
		if c := r.components[inst.ComponentID]; c != nil {
			for _, role := range c.OptionRoles {
				addRole(used, role)
			}
		}
		if inst.Overrides == nil {
			continue
		}
		for _, placement := range inst.Overrides.HardwarePlacements {
			if placement.HardwareID == "" {
				addRole(used, placement.OptionRole)
			}
		}
	}
}

func (r recipeRoles) agregado(a *Agregado, used map[string]bool) {
	r.lines(a.HardwareLines, used)
	r.instances(a.Components, used)
	kits := map[string]bool{}
	if a.CommercialKitHardwareID != nil {
		addRole(kits, *a.CommercialKitHardwareID)
	}
	for _, set := range a.VariantSets {
		for _, variant := range set.Variants {
			addRole(kits, variant.CommercialKitHardwareID)
		}
	}
	for _, group := range r.groups {
		if group.Kind == "hardware" && group.KitHardwareID != nil && kits[strings.TrimSpace(*group.KitHardwareID)] {
			addRole(used, group.Code)
		}
	}
}

// subassemblies: one that the person can swap travels as a choice, because its
// groups follow the pick; the groups of a fixed one are of the furniture.
func (r recipeRoles) subassemblies(instances []ModuleAgregadoInstance, used map[string]bool, choices *[]ModuleAgregadoChoice) {
	for _, inst := range instances {
		role := strings.TrimSpace(inst.OptionRole)
		addRole(used, role)
		fixed := strings.TrimSpace(inst.OptionOverrides[role])
		if role != "" && fixed == "" {
			choice := ModuleAgregadoChoice{OptionRole: role, AgregadoID: inst.AgregadoID}
			seen := false
			for _, known := range *choices {
				seen = seen || known == choice
			}
			if !seen {
				*choices = append(*choices, choice)
			}
			continue
		}
		if fixed == "" {
			fixed = inst.AgregadoID
		}
		if a := r.agregados[fixed]; a != nil {
			r.agregado(a, used)
		}
	}
}

func (r recipeRoles) placesDoor(instances []ComponentInstance) bool {
	for _, inst := range instances {
		placement := ""
		if inst.PlacementOverride != nil {
			placement = strings.TrimSpace(string(*inst.PlacementOverride))
		}
		if c := r.components[inst.ComponentID]; placement == "" && c != nil {
			placement = string(c.Placement)
		}
		if placement == "puerta" {
			return true
		}
	}
	return false
}

func sortedRoles(used map[string]bool) []string {
	roles := make([]string, 0, len(used))
	for role := range used {
		roles = append(roles, role)
	}
	sort.Strings(roles)
	return roles
}
