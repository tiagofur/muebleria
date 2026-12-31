package engine

import (
	"fmt"
	"sort"
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1502: kit accesorio elegible. Un grupo de opción con kit_hardware_id
// declara ACCESORIOS para un kit comercial (p. ej. LATERAL_E → galería /
// BOXCOVER / BOXCAP sobre el kit MERIVOBOX E): la bahía que monta el kit
// materializa el accesorio elegido — separado del SKP del cajón, con assets
// propios (los miembros accesorios reutilizan la maquinaria de partes de kit)
// — y aporta su línea de cotización. Sin grupos vinculados el motor queda
// byte-idéntico al legacy.
//
// Contrato por grupo, por bahía (espejo exacto en el resolve TS de previews):
//   - elección válida → ensamble accesorio propio `<bahía>-acc-<grupo>` +
//     línea de cotización `kit-acc-<inst>-u<n>-<grupo>` (cotiza lo dibujado).
//   - sin elección → la PRIMERA opción activa del grupo, en el orden en que
//     el taller las declaró (decisión del owner 2026-11-13, sustituye la
//     regla «sólo elección explícita» de #1555): el inserto por defecto se
//     dibuja y se cotiza igual que uno elegido. Vale para grupos opcionales
//     y requeridos.
//   - sin elección y SIN opciones activas → opcional: nada; REQUERIDO:
//     fail-closed visible: rejection `accessory_choice_required` +
//     ContractIssue ACCESSORY_CHOICE_REQUIRED en el authoring resolve
//     (status blocked); la cotización no inventa demanda.
//   - elección inválida (no es miembro activo del grupo) → rejection
//     `resolve_failed` con el detalle; nunca un accesorio dibujado de más.
//   - #1627: el grupo puede declarar default «ninguno» (DefaultChoice) — sin
//     elección no se monta inserto — y el mueble puede elegir «Sin inserto»
//     explícito (domain.AccessoryChoiceNone). Ambos dejan la bahía sin
//     inserto; en un grupo REQUERIDO, el fail-closed de arriba.

// accessoryChoiceRequiredReason is the machine rejection reason for a bay
// whose mounted kit declares a REQUIRED accessory group with no choice.
const accessoryChoiceRequiredReason = "accessory_choice_required"

// linkedAccessoryGroups returns the hardware option groups offering
// accessories for the given kit, deterministically ordered by code.
func linkedAccessoryGroups(catalog domain.Catalog, kitID string) []domain.OptionGroup {
	target := strings.TrimSpace(kitID)
	if target == "" || len(catalog.OptionGroups) == 0 {
		return nil
	}
	var groups []domain.OptionGroup
	for _, og := range catalog.OptionGroups {
		if og.Kind != "hardware" || og.KitHardwareID == nil || *og.KitHardwareID != target {
			continue
		}
		groups = append(groups, og)
	}
	if len(groups) == 0 {
		return nil
	}
	sort.SliceStable(groups, func(i, j int) bool { return groups[i].Code < groups[j].Code })
	return groups
}

// accessoryGroupCodesOf (#1583) lists the codes of the insert groups linked
// to the kit (deterministic order) — nil when the kit offers none.
func accessoryGroupCodesOf(catalog domain.Catalog, kitID string) []string {
	groups := linkedAccessoryGroups(catalog, kitID)
	if len(groups) == 0 {
		return nil
	}
	codes := make([]string, 0, len(groups))
	for _, og := range groups {
		codes = append(codes, og.Code)
	}
	return codes
}

// accessoryKitMemberHardwareIDs (#1613) indexes the hardware that is a
// MEMBER of any accessory option group linked to the kit. Those pieces are
// consumable choices (Galería/Boxcap/Boxcover resolved per bay through
// resolveAccessoryAssemblies) — the kit sync must never materialize them as
// fixed parts, or every bay draws the full inserto set alongside the user's
// chosen inserto.
func accessoryKitMemberHardwareIDs(catalog domain.Catalog, kitID string) map[string]bool {
	ids := make(map[string]bool)
	for _, og := range linkedAccessoryGroups(catalog, kitID) {
		for _, id := range og.OptionIDs {
			if trimmed := strings.TrimSpace(id); trimmed != "" {
				ids[trimmed] = true
			}
		}
	}
	return ids
}

// accessoryRigidMembers materializes the chosen accessory as bay rigid
// members: an accessory that is itself a kit contributes its design parts
// (same sync machinery as the main kit — placements from DesignParts[0].Label,
// actorMembership, assets from the catalog); a monolithic accessory draws
// itself as a single member with its own asset.
func accessoryRigidMembers(catalog domain.Catalog, accessoryKitID, hostCode string) []domain.AgregadoRigidMember {
	accessory := domain.Agregado{Code: hostCode}
	accessory = syncAgregadoRigidMembersFromCatalog(accessory, catalog, accessoryKitID)
	if len(accessory.RigidMembers) > 0 {
		return accessory.RigidMembers
	}
	if hw, ok := findHardware(catalog, accessoryKitID); ok {
		// #1518 F1 (was #1512 hands): a multi-design monolithic accessory
		// draws ONE member PER piece — same expansion rule as multi-design
		// kit parts (placement from the piece: anchor + offsets).
		if len(hw.Pieces) > 0 {
			members := make([]domain.AgregadoRigidMember, 0, len(hw.Pieces))
			for _, piece := range hw.Pieces {
				members = append(members, kitPieceMember(hw, piece, hostCode))
			}
			return members
		}
		return []domain.AgregadoRigidMember{kitPartMember(hw, hostCode, "")}
	}
	return nil
}

// accessoryMemberForChoice validates a group choice as an active member of
// the group. Only then may it draw or quote.
func accessoryMemberForChoice(catalog domain.Catalog, og domain.OptionGroup, choice string) (domain.Hardware, bool) {
	trimmed := strings.TrimSpace(choice)
	if trimmed == "" {
		return domain.Hardware{}, false
	}
	member := false
	for _, id := range og.OptionIDs {
		if strings.TrimSpace(id) == trimmed {
			member = true
			break
		}
	}
	if !member {
		return domain.Hardware{}, false
	}
	hw, ok := findHardware(catalog, trimmed)
	if !ok || !hw.Active {
		return domain.Hardware{}, false
	}
	return hw, true
}

// effectiveAccessoryChoice is the ONE rule every consumer (layout, quote)
// runs to decide which accessory a bay mounts for a linked group: the explicit
// choice when there is one — returned as-is, the caller validates membership
// and reports an invalid one — otherwise the group's first ACTIVE member in
// declared order. Empty only when the group has no active member at all.
//
// #1627: AccessoryChoiceNone means «no insert» — explicit (the furniture's
// «Sin inserto») or the group's DefaultChoice "none" when nothing was chosen.
// Callers treat it like an empty result.
//
// #1583: a bay may carry its OWN exception under AccessoryBayChoiceKey(code,
// bay) — precedence: the bay's exception → the furniture's choice for the
// group (which the server already composed with the Design default) → the
// group's default. bayKey "" (callers without a bay) reads the furniture
// choice only — byte-identical to the pre-#1583 rule.
func effectiveAccessoryChoice(catalog domain.Catalog, og domain.OptionGroup, optionChoices map[string]string, bayKey string) string {
	if bayKey != "" {
		if choice := strings.TrimSpace(optionChoices[AccessoryBayChoiceKey(og.Code, bayKey)]); choice != "" {
			return choice
		}
	}
	if choice := strings.TrimSpace(optionChoices[og.Code]); choice != "" {
		return choice
	}
	if og.DefaultChoice == domain.OptionGroupDefaultNone {
		return domain.AccessoryChoiceNone
	}
	for _, id := range og.OptionIDs {
		if hw, ok := accessoryMemberForChoice(catalog, og, id); ok {
			return hw.ID
		}
	}
	return ""
}

// AccessoryBayChoiceSeparator joins an insert group code and a bay key in
// the choice map (#1583): `GALERIA@asm-<instance>-u1`.
const AccessoryBayChoiceSeparator = domain.AccessoryBayChoiceSeparator

// AccessoryBayChoiceKey (#1583) is the choice-map key of ONE bay's insert
// exception for a kit-linked group. The bay key is the bay's assembly
// instance id exactly as the layout publishes it (agregadoAssemblyInstanceID —
// the id SketchUp's drawer carries as assemblyInstanceId): an exact id, never
// a name or a position.
func AccessoryBayChoiceKey(groupCode, bayKey string) string {
	return groupCode + AccessoryBayChoiceSeparator + bayKey
}

// resolveAccessoryAssemblies resolves the accessory assemblies one bay
// contributes for the kit it mounts. Legacy bays (kit without linked groups)
// produce nothing.
func resolveAccessoryAssemblies(
	baseAgr domain.Agregado,
	catalog domain.Catalog,
	optionChoices map[string]string,
	effectiveKit string,
	bayInstanceID string,
	unit agregadoUnit,
	params AssemblyResolutionParams,
) ([]LayoutAssembly, []LayoutAssemblyRejection) {
	groups := linkedAccessoryGroups(catalog, effectiveKit)
	if len(groups) == 0 {
		return nil, nil
	}
	var assemblies []LayoutAssembly
	var rejections []LayoutAssemblyRejection
	for _, og := range groups {
		accInstanceID := fmt.Sprintf("%s-acc-%s", bayInstanceID, strings.ToLower(og.Code))
		choice := effectiveAccessoryChoice(catalog, og, optionChoices, bayInstanceID)
		if choice == "" || choice == domain.AccessoryChoiceNone {
			if og.Required {
				detail := fmt.Sprintf("el grupo «%s» es obligatorio para el kit montado en esta bahía y no tiene ninguna opción activa", og.Code)
				if choice == domain.AccessoryChoiceNone {
					detail = fmt.Sprintf("el grupo «%s» es obligatorio para el kit montado en esta bahía: elegí un inserto", og.Code)
				}
				rejections = append(rejections, LayoutAssemblyRejection{
					AssemblyInstanceID: accInstanceID,
					AgregadoID:         baseAgr.ID,
					AgregadoCode:       baseAgr.Code,
					Reason:             accessoryChoiceRequiredReason,
					BayHeightMm:        unit.h,
					Detail:             detail,
				})
			}
			continue
		}
		if _, ok := accessoryMemberForChoice(catalog, og, choice); !ok {
			rejections = append(rejections, LayoutAssemblyRejection{
				AssemblyInstanceID: accInstanceID,
				AgregadoID:         baseAgr.ID,
				AgregadoCode:       baseAgr.Code,
				Reason:             "resolve_failed",
				BayHeightMm:        unit.h,
				Detail:             fmt.Sprintf("la elección «%s» del grupo «%s» no es un accesorio activo del grupo", choice, og.Code),
			})
			continue
		}
		members := accessoryRigidMembers(catalog, choice, baseAgr.Code)
		if len(members) == 0 {
			continue
		}
		// The synthetic accessory recipe only feeds ResolveAgregadoAssembly:
		// its own commercial kit keeps `included_in_kit` members legal and
		// its internal BOM is discarded (the quote adds the accessory line
		// through the variant-kit path, never from assembly BOMs).
		accessoryKitID := choice
		accAgr := domain.Agregado{
			ID:                      accInstanceID,
			Code:                    baseAgr.Code,
			Name:                    fmt.Sprintf("%s · %s", baseAgr.Name, og.Name),
			RigidMembers:            members,
			CommercialKitHardwareID: &accessoryKitID,
		}
		resolved, err := ResolveAgregadoAssembly(accAgr, params)
		if err != nil {
			rejections = append(rejections, LayoutAssemblyRejection{
				AssemblyInstanceID: accInstanceID,
				AgregadoID:         baseAgr.ID,
				AgregadoCode:       baseAgr.Code,
				Reason:             "resolve_failed",
				BayHeightMm:        unit.h,
				Detail:             err.Error(),
			})
			continue
		}
		if len(resolved.RigidMembers) == 0 {
			continue
		}
		AttachHardwareAssetsToMembers(resolved.RigidMembers, catalog)
		assemblies = append(assemblies, LayoutAssembly{
			AssemblyInstanceID: accInstanceID,
			AgregadoID:         baseAgr.ID,
			Placement: map[string]any{
				"translation": []float64{unit.x, unit.y, unit.z},
				"basis": map[string]any{
					"x": []float64{1, 0, 0},
					"y": []float64{0, 1, 0},
					"z": []float64{0, 0, 1},
				},
			},
			DimensionsMm: [3]float64{unit.w, unit.h, unit.d},
			RigidMembers: resolved.RigidMembers,
		})
	}
	return assemblies, rejections
}

// collectAccessoryKitHardwareLines quotes the accessories a bay chose for
// the kit it mounts (cotiza lo dibujado: same decision as the layout —
// effectiveAccessoryChoice, so the default first option quotes too; an
// invalid explicit choice and a group without active members contribute
// nothing).
func collectAccessoryKitHardwareLines(
	catalog domain.Catalog,
	optionChoices map[string]string,
	kitID string,
	instanceKey string,
	unitIndex int,
	// bayKey (#1583): the bay's assembly instance id — the key of its own
	// insert exception (AccessoryBayChoiceKey). Same id the layout uses.
	bayKey string,
) []domain.HardwareLine {
	groups := linkedAccessoryGroups(catalog, kitID)
	if len(groups) == 0 {
		return nil
	}
	lines := make([]domain.HardwareLine, 0, len(groups))
	for _, og := range groups {
		choice := effectiveAccessoryChoice(catalog, og, optionChoices, bayKey)
		if choice == "" || choice == domain.AccessoryChoiceNone {
			continue
		}
		if _, ok := accessoryMemberForChoice(catalog, og, choice); !ok {
			continue
		}
		lines = append(lines, domain.HardwareLine{
			ID:         fmt.Sprintf("kit-acc-%s-u%d-%s", instanceKey, unitIndex, strings.ToLower(og.Code)),
			Quantity:   1,
			OptionRole: "COMMERCIAL_KIT",
			HardwareID: choice,
		})
	}
	return lines
}

const accessoryChoiceIssueCode = "ACCESSORY_CHOICE_REQUIRED"

// accessoryChoiceContractIssues maps accessory-choice layout rejections onto
// the closed contract issue code (#1502). Error severity drives the blocked
// validation status while the layout itself is still returned: the user sees
// the bay and chooses the accessory.
func accessoryChoiceContractIssues(rejections []LayoutAssemblyRejection) []domain.ContractIssue {
	issues := []domain.ContractIssue{}
	for _, rej := range rejections {
		if rej.Reason != accessoryChoiceRequiredReason {
			continue
		}
		issues = append(issues, domain.ContractIssue{
			Code:        accessoryChoiceIssueCode,
			Message:     fmt.Sprintf("la bahía %s monta un kit con inserto obligatorio y no lleva ninguno", rej.AssemblyInstanceID),
			Severity:    domain.IssueSeverityError,
			EntityID:    rej.AssemblyInstanceID,
			Path:        "furniture.layout.assemblies",
			Remediation: "Elegí un inserto en el mueble, o añadí/activá al menos una opción en el grupo de insertos vinculado al kit (Catálogo › Herrajes › el juego).",
			Details:     map[string]any{"agregadoId": rej.AgregadoID, "agregadoCode": rej.AgregadoCode, "bayHeightMm": rej.BayHeightMm, "detail": rej.Detail},
		})
	}
	return issues
}

// consumeAgregadoAndAccessoryChoices (#1555): registers the choice keys the
// resolve CONSULTS when it materializes a bay's kit and its accessories —
// the agregado option role and every kit-linked accessory group with a valid
// member choice. The #826 intersection (design working copy, quote freeze)
// and the release gate share THIS derivation: dropping a consulted key would
// change the NEXT resolve's BOM (different kit / missing accessory line),
// breaking the BOM-neutrality guarantee exactly like the review reproduced.
// A key whose value is not a real active member is consumed by nobody — it
// stays droppable and the gate rejects it by name. Same decision functions
// the quote and the layout run (ResolveEffectiveAgregadoID,
// linkedAccessoryGroups, accessoryMemberForChoice): no second truth.
func consumeAgregadoAndAccessoryChoices(module domain.Module, catalog domain.Catalog, choices map[string]string, consumed map[string]string) {
	instances := append(append([]domain.ModuleAgregadoInstance{}, structureAgregadosOf(module, catalog)...), module.Agregados...)
	for _, inst := range instances {
		role := strings.TrimSpace(inst.OptionRole)
		effectiveID := ResolveEffectiveAgregadoID(inst, choices)
		if effectiveID == "" {
			continue
		}
		agr, ok := findAgregado(catalog, effectiveID)
		if !ok {
			continue
		}
		if role != "" && strings.TrimSpace(choices[role]) != "" {
			consumed[role] = effectiveID
		}
		for _, kitID := range AgregadoKitIDs(agr) {
			for _, og := range linkedAccessoryGroups(catalog, kitID) {
				choice := strings.TrimSpace(choices[og.Code])
				if choice == "" {
					continue
				}
				if hw, ok := accessoryMemberForChoice(catalog, og, choice); ok {
					consumed[og.Code] = hw.ID
					continue
				}
				// #1627: an explicit «Sin inserto» on an OPTIONAL group is a
				// real statement the resolve consults (it suppresses the
				// default insert). On a required group it is not legal and
				// stays unconsumed — the release gate rejects it by name.
				if choice == domain.AccessoryChoiceNone && !og.Required {
					consumed[og.Code] = domain.AccessoryChoiceNone
				}
			}
		}
	}
	// #1583: a bay's own exception is consulted by the same resolve — the
	// same membership rule decides whether it is a real statement.
	for key, og := range mountedAccessoryBayKeys(module, catalog, choices) {
		choice := strings.TrimSpace(choices[key])
		if choice == "" {
			continue
		}
		if hw, ok := accessoryMemberForChoice(catalog, og, choice); ok {
			consumed[key] = hw.ID
			continue
		}
		if choice == domain.AccessoryChoiceNone && !og.Required {
			consumed[key] = domain.AccessoryChoiceNone
		}
	}
}

// mountedAccessoryBayKeys (#1583) maps every bay exception key the module
// can consult — AccessoryBayChoiceKey(group, bay) for each bay of each
// instance and each kit-linked group of the instance's effective agregado —
// to its group. The bay key is agregadoAssemblyInstanceID, the id the layout
// gives the bay. Only these keys are real exceptions; any other `code@…`
// key names no bay of this module.
func mountedAccessoryBayKeys(module domain.Module, catalog domain.Catalog, choices map[string]string) map[string]domain.OptionGroup {
	keys := map[string]domain.OptionGroup{}
	instances := append(append([]domain.ModuleAgregadoInstance{}, structureAgregadosOf(module, catalog)...), module.Agregados...)
	for _, inst := range instances {
		effectiveID := ResolveEffectiveAgregadoID(inst, choices)
		if effectiveID == "" {
			continue
		}
		agr, ok := findAgregado(catalog, effectiveID)
		if !ok {
			continue
		}
		qty := inst.Quantity
		if qty <= 0 {
			qty = 1
		}
		for _, kitID := range AgregadoKitIDs(agr) {
			for _, og := range linkedAccessoryGroups(catalog, kitID) {
				for unit := 0; unit < qty; unit++ {
					keys[AccessoryBayChoiceKey(og.Code, agregadoAssemblyInstanceID(inst, qty, unit))] = og
				}
			}
		}
	}
	return keys
}

// mountedAccessoryGroupCodes (#1620) lists the codes of the kit-linked
// accessory groups the module can consult: every linked group of every kit
// (level + height variants) of each instance's EFFECTIVE agregado — the same
// walk consumeAgregadoAndAccessoryChoices runs. A choice under one of these
// codes is never BOM-neutral to drop: an invalid pick draws and quotes
// nothing, while the absent key falls back to the group's first active
// option (effectiveAccessoryChoice). Codes of groups the module cannot mount
// (orphans of a previous drawer) are not listed and stay droppable.
func mountedAccessoryGroupCodes(module domain.Module, catalog domain.Catalog, choices map[string]string) map[string]bool {
	codes := map[string]bool{}
	instances := append(append([]domain.ModuleAgregadoInstance{}, structureAgregadosOf(module, catalog)...), module.Agregados...)
	for _, inst := range instances {
		effectiveID := ResolveEffectiveAgregadoID(inst, choices)
		if effectiveID == "" {
			continue
		}
		agr, ok := findAgregado(catalog, effectiveID)
		if !ok {
			continue
		}
		for _, kitID := range AgregadoKitIDs(agr) {
			for _, og := range linkedAccessoryGroups(catalog, kitID) {
				codes[og.Code] = true
			}
		}
	}
	return codes
}

// AgregadoKitIDs lists the commercial kits the agregado can mount: the level
// kit plus every height-variant kit (#1493). Accessory groups are declared
// per kit; the web offering unions them across variants and so does the
// consumed derivation.
func AgregadoKitIDs(agr domain.Agregado) []string {
	kitIDs := make([]string, 0, 2)
	seen := map[string]bool{}
	if agr.CommercialKitHardwareID != nil && strings.TrimSpace(*agr.CommercialKitHardwareID) != "" {
		kitIDs = append(kitIDs, *agr.CommercialKitHardwareID)
		seen[*agr.CommercialKitHardwareID] = true
	}
	for _, vs := range agr.VariantSets {
		for _, v := range vs.Variants {
			kit := strings.TrimSpace(v.CommercialKitHardwareID)
			if kit != "" && !seen[kit] {
				kitIDs = append(kitIDs, kit)
				seen[kit] = true
			}
		}
	}
	return kitIDs
}
