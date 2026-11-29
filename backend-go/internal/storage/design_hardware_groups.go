package storage

import (
	"context"
	"sort"
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
)

// ConsumedHardwareOptionGroup is one hardware option group the Inspector
// card offers (#1252): members are the group's optionIds, the choice is the
// design's authoring default (empty = sin elegir — never silently defaulted,
// matching the release-BOM consumption of the same map).
type ConsumedHardwareOptionGroup struct {
	Code             string   `json:"code"`
	Name             string   `json:"name"`
	OptionIDs        []string `json:"option_ids"`
	ChosenHardwareID string   `json:"chosen_hardware_id,omitempty"`
	// ConsumedBy counts distinct definitions (design scope: working-copy
	// items; project scope: project items) whose por-grupo demand carries
	// this group.
	ConsumedBy int `json:"consumed_by"`
	// Kind (#1580) says which block of the card the group belongs to:
	//   - "hardware": por-grupo hardware demand (#1252, unchanged);
	//   - "agregado": an interchangeable sub-assembly role the definitions
	//     place (drawer system, doors — #1482); members are agregado ids;
	//   - "accessory": a kit-linked insert group (galería/BOXCOVER/BOXCAP,
	//     option_groups.kit_hardware_id, #1502/#1555) offered by the
	//     commercial kit of a consumed agregado; members are hardware ids.
	Kind string `json:"kind"`
	// AgregadoIDs (accessory only) lists the agregado options whose kit
	// offers this group, so a client offers the insert only under the
	// drawer system that really carries it — never derived client-side.
	AgregadoIDs []string `json:"agregado_ids,omitempty"`
}

// Kinds of a consumed option group (#1580).
const (
	ConsumedGroupKindHardware  = "hardware"
	ConsumedGroupKindAgregado  = "agregado"
	ConsumedGroupKindAccessory = "accessory"
)

// DesignConsumedHardwareOptionGroups is the read model behind
// GET /api/designs/{designId}/hardware-option-groups. Scope=design lists
// the groups the design's own definitions consume; scope=project is the
// EXPLICIT owner-approved fallback (2026-10-09): when the design consumes
// no group, the card offers what the project's furniture models consume —
// never the whole catalog.
type DesignConsumedHardwareOptionGroups struct {
	DesignID  string                        `json:"design_id"`
	ProjectID string                        `json:"project_id"`
	Scope     string                        `json:"scope"`
	Groups    []ConsumedHardwareOptionGroup `json:"groups"`
}

// GetDesignConsumedHardwareOptionGroups walks the design's working-copy
// definitions and collects the hardware option groups their por-grupo demand
// consumes (engine.CollectModuleConsumedHardwareRoles). A working item whose
// definition no longer exists in the catalog contributes nothing — the
// projection fails closed per definition, never per request.
func (s *PostgresStore) GetDesignConsumedHardwareOptionGroups(ctx context.Context, designID string) (*DesignConsumedHardwareOptionGroups, error) {
	wc, err := s.GetDesignWorkingCopy(ctx, designID)
	if err != nil {
		return nil, err
	}

	cat, err := s.GetFullCatalog(ctx)
	if err != nil {
		return nil, err
	}

	groups := consumedHardwareGroupsForDefinitions(cat, distinctWorkingDefinitionIDs(wc.Items), wc.AuthoringDefaults.MaterialChoices)
	scope := "design"
	if len(groups) == 0 {
		scope = "project"
		moduleIDs, err := s.projectItemModuleIDs(ctx, wc.ProjectID)
		if err != nil {
			return nil, err
		}
		groups = consumedHardwareGroupsForDefinitions(cat, moduleIDs, wc.AuthoringDefaults.MaterialChoices)
	}

	return &DesignConsumedHardwareOptionGroups{
		DesignID:  wc.DesignID,
		ProjectID: wc.ProjectID,
		Scope:     scope,
		Groups:    groups,
	}, nil
}

// consumedHardwareGroupsForDefinitions projects every option group the
// definitions consume, in three kinds (#1580):
//   - hardware: consumed roles joined against kind=hardware groups that are
//     NOT kit-linked (#1252). A consumed role with no matching group is
//     skipped: the card only offers groups a member can be chosen for.
//   - agregado: the option roles of the module's and structure's agregado
//     instances joined against kind=agregado groups, members = ACTIVE
//     agregados (the same membership the plugin's selector and the
//     server composition use).
//   - accessory: the kit-linked hardware groups of the commercial kit (and
//     height-variant kits, #1493) of every active member of a consumed
//     agregado group, members = ACTIVE hardware.
//
// Output is sorted by kind block (hardware, agregado, accessory) then code.
func consumedHardwareGroupsForDefinitions(cat domain.Catalog, definitionIDs []string, choices map[string]string) []ConsumedHardwareOptionGroup {
	roleDefs := map[string]map[string]bool{}
	agregadoRoleDefs := map[string]map[string]bool{}
	for _, id := range definitionIDs {
		var module *domain.Module
		for i := range cat.Modules {
			if cat.Modules[i].ID == id {
				module = &cat.Modules[i]
				break
			}
		}
		if module == nil {
			continue
		}
		for _, role := range engine.CollectModuleConsumedHardwareRoles(*module, cat) {
			markConsumed(roleDefs, role, id)
		}
		for _, role := range moduleAgregadoOptionRoles(*module, cat) {
			markConsumed(agregadoRoleDefs, role, id)
		}
	}

	out := []ConsumedHardwareOptionGroup{}
	for _, group := range cat.OptionGroups {
		if group.Kind != "hardware" || isKitLinkedGroup(group) {
			continue
		}
		defs, ok := roleDefs[group.Code]
		if !ok {
			continue
		}
		members := make([]string, len(group.OptionIDs))
		copy(members, group.OptionIDs)
		out = append(out, ConsumedHardwareOptionGroup{
			Code:             group.Code,
			Name:             group.Name,
			OptionIDs:        members,
			ChosenHardwareID: choices[group.Code],
			ConsumedBy:       len(defs),
			Kind:             ConsumedGroupKindHardware,
		})
	}

	activeAgregados := map[string]domain.Agregado{}
	for _, agr := range cat.Agregados {
		if agr.Active {
			activeAgregados[agr.ID] = agr
		}
	}
	activeHardware := map[string]bool{}
	for _, hw := range cat.Hardware {
		if hw.Active {
			activeHardware[hw.ID] = true
		}
	}

	// accessory code → (agregado ids offering it, definitions consuming it)
	accessoryAgregados := map[string][]string{}
	accessoryDefs := map[string]map[string]bool{}
	agregadoGroups := []ConsumedHardwareOptionGroup{}
	for _, group := range cat.OptionGroups {
		if group.Kind != "agregado" {
			continue
		}
		defs, ok := agregadoRoleDefs[strings.ToUpper(strings.TrimSpace(group.Code))]
		if !ok {
			continue
		}
		members := []string{}
		for _, optionID := range group.OptionIDs {
			agr, active := activeAgregados[optionID]
			if !active {
				continue
			}
			members = append(members, optionID)
			for _, acc := range kitLinkedGroupsForAgregado(agr, cat) {
				if !containsID(accessoryAgregados[acc.Code], optionID) {
					accessoryAgregados[acc.Code] = append(accessoryAgregados[acc.Code], optionID)
				}
				for def := range defs {
					markConsumed(accessoryDefs, acc.Code, def)
				}
			}
		}
		agregadoGroups = append(agregadoGroups, ConsumedHardwareOptionGroup{
			Code:             group.Code,
			Name:             group.Name,
			OptionIDs:        members,
			ChosenHardwareID: choices[group.Code],
			ConsumedBy:       len(defs),
			Kind:             ConsumedGroupKindAgregado,
		})
	}

	accessoryGroups := []ConsumedHardwareOptionGroup{}
	seenAccessory := map[string]bool{}
	for _, group := range cat.OptionGroups {
		if group.Kind != "hardware" || !isKitLinkedGroup(group) || seenAccessory[group.Code] {
			continue
		}
		agregadoIDs, ok := accessoryAgregados[group.Code]
		if !ok {
			continue
		}
		seenAccessory[group.Code] = true
		members := []string{}
		// Same code across variant kits merges members (the projection the
		// plugin's configurator already uses, buildAccessoryGroupsForAgregado).
		for _, other := range cat.OptionGroups {
			if other.Code != group.Code || other.Kind != "hardware" || !isKitLinkedGroup(other) {
				continue
			}
			for _, optionID := range other.OptionIDs {
				if activeHardware[optionID] && !containsID(members, optionID) {
					members = append(members, optionID)
				}
			}
		}
		ids := append([]string(nil), agregadoIDs...)
		sort.Strings(ids)
		accessoryGroups = append(accessoryGroups, ConsumedHardwareOptionGroup{
			Code:             group.Code,
			Name:             group.Name,
			OptionIDs:        members,
			ChosenHardwareID: choices[group.Code],
			ConsumedBy:       len(accessoryDefs[group.Code]),
			Kind:             ConsumedGroupKindAccessory,
			AgregadoIDs:      ids,
		})
	}

	byCode := func(list []ConsumedHardwareOptionGroup) {
		sort.Slice(list, func(i, j int) bool { return list[i].Code < list[j].Code })
	}
	byCode(out)
	byCode(agregadoGroups)
	byCode(accessoryGroups)
	out = append(out, agregadoGroups...)
	return append(out, accessoryGroups...)
}

func markConsumed(index map[string]map[string]bool, code, definitionID string) {
	if index[code] == nil {
		index[code] = map[string]bool{}
	}
	index[code][definitionID] = true
}

func isKitLinkedGroup(group domain.OptionGroup) bool {
	return group.KitHardwareID != nil && strings.TrimSpace(*group.KitHardwareID) != ""
}

func containsID(list []string, id string) bool {
	for _, item := range list {
		if item == id {
			return true
		}
	}
	return false
}

// moduleAgregadoOptionRoles lists the option roles (upper-cased, trimmed) of
// the module's own agregado instances and of its structure's — the same
// instances the workshop projection turns into agregadoRoles (#1482).
func moduleAgregadoOptionRoles(module domain.Module, cat domain.Catalog) []string {
	roles := []string{}
	seen := map[string]bool{}
	record := func(instances []domain.ModuleAgregadoInstance) {
		for _, inst := range instances {
			code := strings.ToUpper(strings.TrimSpace(inst.OptionRole))
			if code == "" || seen[code] {
				continue
			}
			seen[code] = true
			roles = append(roles, code)
		}
	}
	record(module.Agregados)
	if module.StructureID != "" {
		for _, st := range cat.Structures {
			if st.ID == module.StructureID {
				record(st.Agregados)
				break
			}
		}
	}
	return roles
}

// kitLinkedGroupsForAgregado returns the kit-linked hardware groups offered
// by the agregado's commercial kit and by its height-variant kits (#1493).
func kitLinkedGroupsForAgregado(agr domain.Agregado, cat domain.Catalog) []domain.OptionGroup {
	kits := map[string]bool{}
	if agr.CommercialKitHardwareID != nil && strings.TrimSpace(*agr.CommercialKitHardwareID) != "" {
		kits[strings.TrimSpace(*agr.CommercialKitHardwareID)] = true
	}
	for _, vs := range agr.VariantSets {
		for _, v := range vs.Variants {
			if kit := strings.TrimSpace(v.CommercialKitHardwareID); kit != "" {
				kits[kit] = true
			}
		}
	}
	if len(kits) == 0 {
		return nil
	}
	out := []domain.OptionGroup{}
	for _, group := range cat.OptionGroups {
		if group.Kind == "hardware" && isKitLinkedGroup(group) && kits[strings.TrimSpace(*group.KitHardwareID)] {
			out = append(out, group)
		}
	}
	return out
}

func distinctWorkingDefinitionIDs(items []domain.DesignWorkingItem) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, item := range items {
		if item.FurnitureDefinitionID == "" || seen[item.FurnitureDefinitionID] {
			continue
		}
		seen[item.FurnitureDefinitionID] = true
		out = append(out, item.FurnitureDefinitionID)
	}
	sort.Strings(out)
	return out
}

// projectItemModuleIDs lists the distinct catalog modules the project's
// line items reference — the owner-approved project fallback scope. Rows
// are fully drained before the next query (one connection under the request
// tenant transaction).
func (s *PostgresStore) projectItemModuleIDs(ctx context.Context, projectID string) ([]string, error) {
	rows, err := s.db(ctx).Query(ctx, `
		SELECT DISTINCT module_id
		FROM project_items
		WHERE project_id = $1
		ORDER BY module_id ASC
	`, projectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []string{}
	for rows.Next() {
		var moduleID string
		if err := rows.Scan(&moduleID); err != nil {
			return nil, err
		}
		out = append(out, moduleID)
	}
	return out, rows.Err()
}
