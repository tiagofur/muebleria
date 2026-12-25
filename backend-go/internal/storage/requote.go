package storage

import (
	"context"
	"fmt"
	"strings"

	"github.com/google/uuid"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
)

// #394 / DT-10: explicit re-quote workflow over the exact #393
// reconciliation (ADR-0003, digital-thread §§15–16, 25.5, 26).
//
// The new draft QuoteRevision is created ONLY through this explicit command.
// Everything is recomputed server-side from the exact revisions (#394 §31):
// the classification sent by any client is never trusted, values for the new
// snapshot derive exclusively from the exact DesignRevision + exact source
// QuoteRevision, and the accepted source revision is never rewritten
// (immutability enforced by CreateQuoteRevision + DB triggers).

// RequoteProjectQuoteCommand holds the explicit re-quote decision.
type RequoteProjectQuoteCommand struct {
	ProjectID           string
	BaseQuoteRevisionID string
	DesignRevisionID    string
	// IncludeFurnitureInstanceIDs optionally restricts which design-driven
	// commercial changes are incorporated (nil/empty = incorporate all).
	// Sold units are carried over regardless — it never deletes anything.
	IncludeFurnitureInstanceIDs []string
	ActorUserID                 string
	IP                          string
	RequestID                   string
}

// RequoteProjectQuoteResult returns the created draft revision plus the
// server-side classification that justified it.
type RequoteProjectQuoteResult struct {
	Revision       *domain.QuoteRevision
	Classification *domain.ImpactClassificationResult
}

// RequoteProjectQuote creates the next draft QuoteRevision from an explicit
// user decision, incorporating the commercial state of the exact
// DesignRevision into the exact source QuoteRevision.
//
// Business atomicity (#394 §30): validation, reconciliation, classification,
// draft building, revision creation and audit all run inside ONE transaction
// — a failure leaves no partial revision. Optimistic concurrency is inherited
// from CreateQuoteRevision (#393): the base revision must be the exact
// latest, otherwise ErrQuoteRevisionConflict (409 stale base).
func (s *PostgresStore) RequoteProjectQuote(ctx context.Context, cmd RequoteProjectQuoteCommand) (*RequoteProjectQuoteResult, error) {
	if !isValidUUID(cmd.ProjectID) || !isValidUUID(cmd.BaseQuoteRevisionID) || !isValidUUID(cmd.DesignRevisionID) {
		return nil, domain.ErrInvalidRevisionID
	}
	for _, id := range cmd.IncludeFurnitureInstanceIDs {
		if !isValidUUID(id) {
			return nil, domain.ErrInvalidRevisionID
		}
	}

	if transactionFromContext(ctx) == nil {
		var result *RequoteProjectQuoteResult
		actor, _ := TenantActorFromCtx(ctx)
		if actor.OrganizationID == "" {
			actor.OrganizationID = OrgFromCtx(ctx)
		}
		actor.UserID = nonEmptyOrDefault(actor.UserID, cmd.ActorUserID)
		err := s.WithinTenantTx(ctx, actor, func(txCtx context.Context) error {
			var txErr error
			result, txErr = s.RequoteProjectQuote(txCtx, cmd)
			return txErr
		})
		return result, err
	}

	// 1. Load the exact revision snapshots under the tenant transaction.
	inputs, err := s.loadReconciliationInputs(ctx, cmd.ProjectID, cmd.BaseQuoteRevisionID, cmd.DesignRevisionID)
	if err != nil {
		return nil, err
	}
	if inputs.OrganizationID != OrgFromCtx(ctx) {
		// The project is visible (shared read) but owned by another
		// organization: commercial revisions stay with the owner.
		return nil, domain.ErrFurnitureInstanceProjectNotWritable
	}

	// 2. Reconcile + classify + build the draft server-side. Client input is
	// limited to the inclusion decision; every value comes from the exact
	// snapshots (#394 §32).
	recon, err := domain.Reconcile(inputs.Quote, inputs.Design)
	if err != nil {
		return nil, err
	}
	plan := domain.RequotePlan{}
	if len(cmd.IncludeFurnitureInstanceIDs) > 0 {
		plan.Include = make(map[string]bool, len(cmd.IncludeFurnitureInstanceIDs))
		for _, id := range cmd.IncludeFurnitureInstanceIDs {
			plan.Include[id] = true
		}
	}
	// #1263/#1532: the design's opening resolves from the PROJECT GRIP (each
	// unit's effective frozen snapshot) BEFORE the draft — an opening-only
	// change is commercial state the draft's no-change gate must let through
	// (its items carry verbatim; only the section and the amounts move).
	// Preview units come from the design revision items with the source
	// snapshot's stable line identities.
	sourceLineByInstance := map[string]string{}
	if inputs.Quote.CommercialSnapshot != nil {
		for _, unit := range inputs.Quote.CommercialSnapshot.Units {
			sourceLineByInstance[unit.FurnitureInstanceID] = unit.QuoteLineID
		}
	}
	previewUnits := make([]designOpeningUnit, 0, len(inputs.Design.Items))
	for _, designItem := range inputs.Design.Items {
		quoteLineID := sourceLineByInstance[designItem.FurnitureInstanceID]
		if quoteLineID == "" {
			// #1318: a design-only unit mints its stable line id BEFORE the
			// opening preview — the frozen opening section requires a stable
			// line per unit regardless of which unit sorts first by
			// furniture_instance_id. The items loop below mints the
			// IDENTICAL deterministic id, so identity never diverges.
			quoteLineID = uuid.NewSHA1(uuid.NameSpaceOID, []byte("granete.quote-line:"+designItem.FurnitureInstanceID)).String()
		}
		previewUnits = append(previewUnits, designOpeningUnit{
			FurnitureInstanceID:   designItem.FurnitureInstanceID,
			FurnitureDefinitionID: designItem.FurnitureDefinitionID,
			QuoteLineID:           quoteLineID,
			Parameters:            designItem.Parameters,
			MaterialChoices:       designItem.MaterialChoices,
			Transform:             designItem.Transform,
			RoomID:                designItem.RoomID,
			GripRunBreaks:         designItem.GripRunBreaks,
		})
	}
	opening, err := s.deriveDesignOpeningCommercial(ctx, inputs.Quote.ProjectID, previewUnits, nil)
	if err != nil {
		return nil, err
	}
	plan.OpeningCommercialChange = !sameOpeningCommercialLines(inputs.Quote.CommercialSnapshot, opening)
	draft, err := domain.BuildRequoteDraft(inputs.Quote, inputs.Design, recon, plan)
	if err != nil {
		return nil, err
	}
	items := make([]CreateQuoteRevisionItemCommand, len(draft.Items))
	if inputs.Quote.CommercialSnapshot == nil {
		return nil, domain.ErrQuoteCommercialSnapshotMissing
	}
	sourceUnitByInstance := make(map[string]domain.QuoteCommercialUnit, len(inputs.Quote.CommercialSnapshot.Units))
	for _, unit := range inputs.Quote.CommercialSnapshot.Units {
		sourceUnitByInstance[unit.FurnitureInstanceID] = unit
	}
	incorporated := make(map[string]bool, len(draft.IncorporatedInstanceIDs))
	for _, id := range draft.IncorporatedInstanceIDs {
		incorporated[id] = true
	}
	designChoicesByInstance := make(map[string]map[string]string, len(inputs.Design.Items))
	for _, designItem := range inputs.Design.Items {
		designChoicesByInstance[designItem.FurnitureInstanceID] = designItem.MaterialChoices
	}
	catalogForBaseRoles, err := s.GetFullCatalog(ctx)
	if err != nil {
		return nil, err
	}
	for i, item := range draft.Items {
		sourceUnit, existedInQuote := sourceUnitByInstance[item.FurnitureInstanceID]
		quoteLineID := sourceUnit.QuoteLineID
		if quoteLineID == "" {
			// A design-only unit has no prior commercial line. Derive a stable,
			// non-FurnitureInstance UUID once from its immutable identity; later
			// revisions carry this exact QuoteLineID from the source snapshot.
			quoteLineID = uuid.NewSHA1(uuid.NameSpaceOID, []byte("granete.quote-line:"+item.FurnitureInstanceID)).String()
		}
		materialChoices := make(map[string]string, len(item.MaterialChoices)+len(sourceUnit.Options))
		optionFinishes := make(map[string]string)
		if existedInQuote {
			if sourceUnit.PricingContext == nil || (sourceUnit.PricingContext.StructureRevisionPin == nil && !sourceUnit.PricingContext.StructureIndependent) {
				return nil, fmt.Errorf("%w: la revisión base no congeló el contexto de precio por unidad; creá una revisión comercial nueva con el contrato actual", domain.ErrQuoteCommercialSnapshotMissing)
			}
			for _, option := range sourceUnit.Options {
				// #1583: for a unit taken from the design, a drawer without
				// its own insert means «same as the furniture» — a removed
				// exception is never carried over from the base revision.
				if incorporated[item.FurnitureInstanceID] && strings.Contains(option.GroupCode, domain.AccessoryBayChoiceSeparator) {
					continue
				}
				materialChoices[option.GroupCode] = option.ChoiceID
				if option.FinishID != "" {
					optionFinishes[option.GroupCode] = option.FinishID
				}
			}
		}
		for groupCode, choiceID := range item.MaterialChoices {
			materialChoices[groupCode] = choiceID
		}
		for groupCode, finishID := range item.OptionFinishes {
			optionFinishes[groupCode] = finishID
		}
		if existedInQuote && sourceUnit.PricingContext != nil {
			// #1815: a base role carried from the base revision (a Q1 that
			// froze the project's «Material de Zoclo» on a unit on legs) that
			// the frozen base mode never consumes and the design never chose
			// is not carried: the strict resolve rejects it and it would keep
			// the requote differing from the design revision.
			materialChoices = engine.DropUnusedBaseTreatmentChoices(domain.DesignRevisionItem{
				FurnitureInstanceID: item.FurnitureInstanceID, FurnitureDefinitionID: item.FurnitureDefinitionID,
				DefinitionVersion: item.DefinitionVersion, Parameters: item.Parameters, MaterialChoices: materialChoices,
			}, catalogForBaseRoles, sourceUnit.PricingContext.BaseMode, designChoicesByInstance[item.FurnitureInstanceID])
		}
		items[i] = CreateQuoteRevisionItemCommand{
			FurnitureInstanceID:   item.FurnitureInstanceID,
			QuoteLineID:           quoteLineID,
			FurnitureDefinitionID: item.FurnitureDefinitionID,
			DefinitionVersion:     item.DefinitionVersion,
			Parameters:            item.Parameters,
			MaterialChoices:       materialChoices,
			OptionFinishes:        optionFinishes,
			LifecycleStatus:       item.LifecycleStatus,
			PricingContext:        domain.CloneQuoteCommercialPricingContext(sourceUnit.PricingContext),
			InnerEdits:            item.InnerEdits,
		}
	}

	// 3b. Freeze the immutable commercial snapshot (#642) for the exact draft
	// configuration, computed once server-side in this same transaction.
	// #1263: the opening derived above IS the requote's opening truth; a
	// design-only unit's stable line id (minted above) backfills the preview
	// entry so the frozen section cites the line it prices.
	if opening != nil {
		lineByInstance := make(map[string]string, len(items))
		for _, item := range items {
			lineByInstance[item.FurnitureInstanceID] = item.QuoteLineID
		}
		for i := range opening.Snapshot {
			if opening.Snapshot[i].QuoteLineID == "" {
				// Preview units only lack the id when the unit is design-only.
				for instanceID := range opening.DemandByInstance {
					if line := lineByInstance[instanceID]; line != "" {
						opening.Snapshot[i].QuoteLineID = line
					}
				}
			}
		}
	}
	commercialSnapshot, err := s.buildRequoteCommercialSnapshot(ctx, cmd.ProjectID, items, opening)
	if err != nil {
		return nil, err
	}

	// 3. Create the immutable draft revision through the single #393 writer:
	// atomic items, race-safe numbering and fail-closed base revision
	// concurrency all come from CreateQuoteRevision.
	rev, err := s.CreateQuoteRevision(ctx, CreateQuoteRevisionCommand{
		ProjectID:              cmd.ProjectID,
		OrganizationID:         inputs.OrganizationID,
		BaseRevisionID:         cmd.BaseQuoteRevisionID,
		Status:                 "draft",
		SourceType:             "requote",
		Notes:                  "Borrador generado desde la revisión de diseño tras detectar cambios comerciales en la reconciliación.",
		CreatedBy:              nonEmptyOrDefault(cmd.ActorUserID, tenantActorUserID(ctx)),
		SourceDesignRevisionID: cmd.DesignRevisionID,
		Items:                  items,
		CommercialSnapshot:     commercialSnapshot,
	})
	if err != nil {
		return nil, err
	}

	// 4. Durable audit in the SAME transaction (#394 §36).
	actorUserID := nonEmptyOrDefault(cmd.ActorUserID, tenantActorUserID(ctx))
	auditErr := s.InsertSecurityAuditEvent(ctx, SecurityAuditEvent{
		EventType:      "quote_revision_created_from_design",
		ActorUserID:    actorUserID,
		OrganizationID: inputs.OrganizationID,
		IP:             cmd.IP,
		RequestID:      cmd.RequestID,
		Details: map[string]interface{}{
			"project_id":                cmd.ProjectID,
			"quote_revision_id":         rev.ID,
			"revision_number":           rev.RevisionNumber,
			"source_quote_revision_id":  cmd.BaseQuoteRevisionID,
			"design_revision_id":        cmd.DesignRevisionID,
			"status":                    rev.Status,
			"commercial_changes":        draft.Classification.Summary.CommercialChanges,
			"manufacturing_changes":     draft.Classification.Summary.ManufacturingChanges,
			"spatial_changes":           draft.Classification.Summary.SpatialChanges,
			"incorporated_instance_ids": draft.IncorporatedInstanceIDs,
			"item_count":                len(draft.Items),
		},
	})
	if auditErr != nil {
		return nil, fmt.Errorf("audit quote_revision_created_from_design: %w", auditErr)
	}

	return &RequoteProjectQuoteResult{
		Revision:       rev,
		Classification: draft.Classification,
	}, nil
}
