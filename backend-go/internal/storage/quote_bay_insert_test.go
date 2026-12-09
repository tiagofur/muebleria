package storage_test

// #1583 (review P0): one drawer's own insert is stored as `<group>@<bay>`.
// The quote must freeze it next to the furniture's choice, with the group's
// label — «Sin inserto» included. A real bay key carries a UUID, so the key
// is longer than the 50 characters the line choices used to accept.

import (
	"context"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

func TestQuoteCommercialSnapshot_PerDrawerInsertFreezes_1583(t *testing.T) {
	fx := setupCommercialSnapshotFixture(t)
	const (
		kit     = "94000000-0000-0000-0000-0000000000f1"
		galeria = "94000000-0000-0000-0000-0000000000f2"
		upper   = "INSERTO_E@asm-0b0f4a52-6f3e-4f6c-9a57-2b8f6f0a1c11-u1"
		lower   = "INSERTO_E@asm-0b0f4a52-6f3e-4f6c-9a57-2b8f6f0a1c11-u2"
	)
	multiOrgExec(t, fx.admin, `
		INSERT INTO hardwares (id, code, name, unit, cost_per_unit, organization_id) VALUES
		 ('`+kit+`', 'CS-KIT-F', 'Kit F', 'set', 300, '`+rlsOrgA+`'),
		 ('`+galeria+`', 'CS-GAL-F', 'Galería', 'set', 50, '`+rlsOrgA+`');
		INSERT INTO option_groups (id, code, name, kind, required, organization_id, kit_hardware_id)
		VALUES ('93000000-0000-0000-0000-0000000000f3', 'INSERTO_E', 'Inserto E', 'hardware', FALSE, '`+rlsOrgA+`', '`+kit+`');
		INSERT INTO option_group_members (option_group_id, entity_id, organization_id)
		VALUES ('93000000-0000-0000-0000-0000000000f3', '`+galeria+`', '`+rlsOrgA+`');
		INSERT INTO project_item_choices (project_item_id, option_group_code, choice_entity_id, organization_id) VALUES
		 ('`+csLine+`', '`+upper+`', '`+galeria+`', '`+rlsOrgA+`'),
		 ('`+csLine+`', '`+lower+`', 'none', '`+rlsOrgA+`');`)

	if err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		_, err := fx.store.CreateInitialQuoteRevision(ctx, storage.CreateInitialQuoteRevisionCommand{
			ProjectID: csProject, ActorUserID: rlsUserA, RequestID: "quote-1583-bay-inserts",
		})
		return err
	}); err != nil {
		t.Fatalf("Q1 with per-drawer inserts must freeze: %v", err)
	}

	var details []domain.QuoteRevisionDetail
	if err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		var err error
		details, err = fx.store.ListQuoteRevisionsByProject(ctx, csProject)
		return err
	}); err != nil {
		t.Fatalf("list revisions: %v", err)
	}
	if len(details) != 1 || details[0].CommercialSnapshot == nil {
		t.Fatalf("expected one frozen Q1, got %d", len(details))
	}
	want := map[string]string{upper: "Galería", lower: domain.AccessoryNoneLabel}
	for _, unit := range details[0].CommercialSnapshot.Units {
		got := map[string]string{}
		for _, option := range unit.Options {
			if _, ok := want[option.GroupCode]; !ok {
				continue
			}
			if option.GroupLabel != "Inserto E" {
				t.Fatalf("%s frozen with group label %q", option.GroupCode, option.GroupLabel)
			}
			got[option.GroupCode] = option.ChoiceLabel
		}
		if len(got) != 2 || got[upper] != want[upper] || got[lower] != want[lower] {
			t.Fatalf("per-drawer inserts frozen as %v, want %v", got, want)
		}
	}
}

// A drawer whose own insert was removed in the design goes back to the
// furniture's choice: the requote must not keep charging the old exception.
func TestQuoteCommercialSnapshot_RequoteDropsRemovedDrawerInsert_1583(t *testing.T) {
	fx := setupCommercialSnapshotFixture(t)
	const (
		kit     = "94000000-0000-0000-0000-0000000000f1"
		galeria = "94000000-0000-0000-0000-0000000000f2"
		bayKey  = "INSERTO_E@asm-0b0f4a52-6f3e-4f6c-9a57-2b8f6f0a1c11-u1"
	)
	multiOrgExec(t, fx.admin, `
		INSERT INTO hardwares (id, code, name, unit, cost_per_unit, organization_id) VALUES
		 ('`+kit+`', 'CS-KIT-F', 'Kit F', 'set', 300, '`+rlsOrgA+`'),
		 ('`+galeria+`', 'CS-GAL-F', 'Galería', 'set', 50, '`+rlsOrgA+`');
		INSERT INTO option_groups (id, code, name, kind, required, organization_id, kit_hardware_id)
		VALUES ('93000000-0000-0000-0000-0000000000f3', 'INSERTO_E', 'Inserto E', 'hardware', FALSE, '`+rlsOrgA+`', '`+kit+`');
		INSERT INTO option_group_members (option_group_id, entity_id, organization_id)
		VALUES ('93000000-0000-0000-0000-0000000000f3', '`+galeria+`', '`+rlsOrgA+`');
		INSERT INTO project_item_choices (project_item_id, option_group_code, choice_entity_id, organization_id)
		VALUES ('`+csLine+`', '`+bayKey+`', '`+galeria+`', '`+rlsOrgA+`');`)

	q1 := createInitialRevision(t, fx).Revision
	publishRevision(t, fx, q1.ID)
	acceptRevision(t, fx, q1.ID)

	var units []string
	if err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		design, err := fx.store.CreateDesign(ctx, storage.CreateDesignCommand{
			ProjectID: csProject, Name: "Diseño por cajón", ActorUserID: rlsUserA,
		})
		if err != nil {
			return err
		}
		rows, err := fx.store.ListQuoteLineFurnitureInstances(ctx, csProject, csLine)
		if err != nil {
			return err
		}
		for _, row := range rows {
			units = append(units, row.FurnitureInstanceID)
		}
		if _, err := UpdateWorkingCopyCurrent(ctx, fx.store, storage.UpdateDesignWorkingCopyCommand{
			DesignID: design.ID, SourceType: domain.DesignRevisionSourceSketchup, ActorUserID: rlsUserA,
			Items: []storage.UpdateDesignWorkingCopyItemCommand{
				{FurnitureInstanceID: units[0], FurnitureDefinitionID: csModule, MaterialChoices: map[string]string{"INTERIOR": csMaterial}},
				{FurnitureInstanceID: units[1], FurnitureDefinitionID: csModule, MaterialChoices: map[string]string{"INTERIOR": csMaterial2}},
			},
		}); err != nil {
			return err
		}
		published, err := fx.store.PublishDesignRevision(ctx, storage.PublishDesignRevisionCommand{
			DesignID: design.ID, SourceType: domain.DesignRevisionSourceSketchup, ActorUserID: rlsUserA,
		})
		if err != nil {
			return err
		}
		_, err = fx.store.RequoteProjectQuote(ctx, storage.RequoteProjectQuoteCommand{
			ProjectID: csProject, BaseQuoteRevisionID: q1.ID, DesignRevisionID: published.ID, ActorUserID: rlsUserA,
		})
		return err
	}); err != nil {
		t.Fatalf("requote: %v", err)
	}

	details := listRevisions(t, fx)
	if len(details) != 2 || details[1].CommercialSnapshot == nil {
		t.Fatalf("expected Q1+Q2, got %d", len(details))
	}
	// Neither design unit states the exception (the fixture module mounts no
	// such bay, so publish keeps none; mounted bays are retained — engine
	// tests), so Q2 must not resurrect it from Q1.
	for _, unit := range details[1].CommercialSnapshot.Units {
		for _, option := range unit.Options {
			if option.GroupCode == bayKey {
				t.Fatalf("Q2 carried the removed drawer insert on unit %s", unit.FurnitureInstanceID)
			}
		}
	}
}
