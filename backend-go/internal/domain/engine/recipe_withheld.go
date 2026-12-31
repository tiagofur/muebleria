package engine

import (
	"maps"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #454 («3D sí, receta no») — what SketchUp receives for a store whose factory
// keeps the recipe. The plugin builds real pieces, so it still gets every
// placed board and every hardware it draws; joints, drillings, hardware that
// is only bought and the reasoning behind them stay in the server, which
// derives them again on each resolve.

// WithheldRecipeIssueMessage replaces the text of an issue that would explain
// how the furniture is made.
const WithheldRecipeIssueMessage = "Hay algo por revisar en cómo se arma este mueble. La receta es de tu fábrica: consultale a ella."

// The issues that the store solves by itself: a missing choice, a hinge on a shelf.
var issuesForStores = map[string]bool{
	accessoryChoiceIssueCode: true,
	hingeNoticeIssueCode:     true,
}

// WithholdLayoutRecipe leaves in the layout only what is needed to draw it.
func WithholdLayoutRecipe(layout *FurnitureLayout) {
	assemblies := make([]LayoutAssembly, len(layout.Assemblies))
	copy(assemblies, layout.Assemblies)
	for i := range assemblies {
		members := make([]domain.ResolvedRigidMember, len(assemblies[i].RigidMembers))
		copy(members, assemblies[i].RigidMembers)
		for j := range members {
			members[j].BOMRole, members[j].HostPlacement = "", ""
		}
		assemblies[i].RigidMembers = members
	}
	if layout.Assemblies != nil {
		layout.Assemblies = assemblies
	}
	rejections := make([]LayoutAssemblyRejection, len(layout.AssemblyRejections))
	for i, rejection := range layout.AssemblyRejections {
		rejections[i] = LayoutAssemblyRejection{
			AssemblyInstanceID: rejection.AssemblyInstanceID, AgregadoID: rejection.AgregadoID,
			AgregadoCode: rejection.AgregadoCode, Reason: rejection.Reason, BayHeightMm: rejection.BayHeightMm,
		}
	}
	if layout.AssemblyRejections != nil {
		layout.AssemblyRejections = rejections
	}
}

// WithholdAuthoringRecipe takes the recipe out of an accepted resolve.
// requested are the relationships the client sent: it reads back those, never
// the ones the server added, and the next resolve adds them again. The
// fingerprint stays: it is a digest that says whether something changed.
func WithholdAuthoringRecipe(result *AuthoringResolveResult, requested []AuthoringRelationship) {
	WithholdLayoutRecipe(&result.Layout)
	result.Machining = AuthoringMachining{
		Operations:                []ResolvedMachiningOperation{},
		DerivedHardwarePlacements: []DerivedHardwarePlacement{},
		ManufacturingFingerprint:  result.Machining.ManufacturingFingerprint,
	}

	kept := map[string]bool{}
	for _, relationship := range result.Normalized.Relationships {
		kept[relationship.RelationshipID] = true
	}
	relationships := []AuthoringRelationship{}
	for _, relationship := range requested {
		if kept[relationship.RelationshipID] {
			relationships = append(relationships, relationship)
		}
	}
	result.Normalized.Relationships = relationships

	known := map[string]bool{}
	for _, component := range result.Layout.Components {
		known[component.ComponentInstanceID] = true
	}
	for _, hardware := range result.Layout.Hardware {
		known[hardware.PlacementID] = true
	}
	placements := []AuthoringManualPlacement{}
	for _, placement := range result.Normalized.HardwarePlacements {
		if known[placement.HardwarePlacementID] {
			placements = append(placements, placement)
		}
	}
	result.Normalized.HardwarePlacements = placements

	issues := make([]domain.ContractIssue, 0, len(result.ValidationIssues))
	for _, issue := range result.ValidationIssues {
		if !issuesForStores[issue.Code] {
			issue.Message, issue.Remediation, issue.Details, issue.Path = WithheldRecipeIssueMessage, "", nil, "furniture"
			if !known[issue.EntityID] {
				issue.EntityID = ""
			}
		} else if issue.Details != nil {
			details := maps.Clone(issue.Details)
			delete(details, "detail")
			issue.Details = details
		}
		issues = append(issues, issue)
	}
	result.ValidationIssues = issues
}

// CloneRelationshipIntents copies what a client sent, so a later resolve does
// not write into it.
func CloneRelationshipIntents(relationships []AuthoringRelationship) []AuthoringRelationship {
	out := make([]AuthoringRelationship, len(relationships))
	for i, relationship := range relationships {
		relationship.Parameters = maps.Clone(relationship.Parameters)
		out[i] = relationship
	}
	return out
}
