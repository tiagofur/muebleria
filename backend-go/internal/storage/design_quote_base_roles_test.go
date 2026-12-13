package storage_test

import (
	"context"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #1815: the owner's case — a unit standing on legs, «Material de Zoclo» set
// in the project defaults, the design never authoring ZOCLO. The design-first
// Q1 must not freeze ZOCLO, so the published revision reconciles «synced»
// with Q1 instead of reporting a commercial change no requote can clear.
func TestDesignFirstQ1DoesNotFreezeUnusedProjectBaseRole_1815(t *testing.T) {
	fx := setupDesignQuoteFixture(t)
	multiOrgExec(t, fx.admin, `
		INSERT INTO option_groups (id, code, name, kind, required, organization_id)
		VALUES ('93000000-0000-0000-0000-0000000018c5', 'ZOCLO', 'Material de Zoclo', 'board', FALSE, '`+rlsOrgA+`');
		INSERT INTO option_group_members (option_group_id, entity_id, organization_id)
		VALUES ('93000000-0000-0000-0000-0000000018c5', '`+csMaterial+`', '`+rlsOrgA+`');
		INSERT INTO project_level_choices (project_id, option_group_code, choice_entity_id, organization_id)
		VALUES ('`+csProject+`', 'ZOCLO', '`+csMaterial+`', '`+rlsOrgA+`');
		UPDATE modules SET base_mode='legs' WHERE id='`+csModule+`';`)

	var quoteRevisionID, designRevisionID string
	err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		// SketchUp sends no historical definition version (the owner's unit
		// had none): the unit resolves against the live catalog.
		if _, err := UpdateWorkingCopyCurrent(ctx, fx.store, storage.UpdateDesignWorkingCopyCommand{
			DesignID: fx.designID, SourceType: domain.DesignRevisionSourceSketchup, ActorUserID: rlsUserA,
			Items: []storage.UpdateDesignWorkingCopyItemCommand{
				{FurnitureInstanceID: fx.instances[0], FurnitureDefinitionID: csModule, Parameters: map[string]any{}, MaterialChoices: map[string]string{"INTERIOR": csMaterial}},
				{FurnitureInstanceID: fx.instances[1], FurnitureDefinitionID: csModule, Parameters: map[string]any{}, MaterialChoices: map[string]string{"INTERIOR": csMaterial2}},
			},
		}); err != nil {
			return err
		}
		rev, err := fx.store.PublishDesignRevision(ctx, storage.PublishDesignRevisionCommand{
			DesignID: fx.designID, SourceType: domain.DesignRevisionSourceSketchup, ActorUserID: rlsUserA,
		})
		if err != nil {
			return err
		}
		designRevisionID = rev.ID
		projection, err := fx.store.GetDesignCommercialProjection(ctx, csProject, fx.designID)
		if err != nil {
			return err
		}
		fx.version, fx.fingerprint = projection.WorkingVersion, projection.WorkingFingerprint
		result, err := createDesignQuote(ctx, fx)
		if err != nil {
			return err
		}
		quoteRevisionID = result.Revision.ID
		return nil
	})
	if err != nil {
		t.Fatalf("publish + design Q1: %v", err)
	}

	var withZoclo int
	if err := fx.admin.QueryRow(context.Background(), `
		SELECT count(*) FROM quote_revision_items WHERE quote_revision_id=$1 AND material_choices ? 'ZOCLO'`, quoteRevisionID).Scan(&withZoclo); err != nil {
		t.Fatal(err)
	}
	if withZoclo != 0 {
		t.Fatalf("Q1 froze ZOCLO on %d legs unit(s)", withZoclo)
	}

	err = fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		recon, err := fx.store.ReconcileProject(ctx, csProject, quoteRevisionID, designRevisionID)
		if err != nil {
			return err
		}
		for _, item := range recon.Items {
			if item.Status != domain.ReconciliationStatusSynced {
				t.Errorf("unit %s status=%s diffs=%+v", item.FurnitureInstanceID, item.Status, item.Differences)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("reconcile: %v", err)
	}
}

// #1815: a Q1 frozen BEFORE the fix (ZOCLO on a unit on legs, never chosen in
// the design) must requote: the Q2 does not carry ZOCLO — the strict resolve
// rejected it as «corrupt or malformed payload» — and reconciles «synced».
func TestRequoteDropsCarriedUnusedBaseRole_1815(t *testing.T) {
	fx := setupDesignQuoteFixture(t)
	multiOrgExec(t, fx.admin, `UPDATE modules SET base_mode='legs' WHERE id='`+csModule+`';`)
	var q1ID, designRevisionID string
	err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		if _, err := UpdateWorkingCopyCurrent(ctx, fx.store, storage.UpdateDesignWorkingCopyCommand{
			DesignID: fx.designID, SourceType: domain.DesignRevisionSourceSketchup, ActorUserID: rlsUserA,
			Items: []storage.UpdateDesignWorkingCopyItemCommand{
				{FurnitureInstanceID: fx.instances[0], FurnitureDefinitionID: csModule, Parameters: map[string]any{}, MaterialChoices: map[string]string{"INTERIOR": csMaterial}},
				{FurnitureInstanceID: fx.instances[1], FurnitureDefinitionID: csModule, Parameters: map[string]any{}, MaterialChoices: map[string]string{"INTERIOR": csMaterial2}},
			},
		}); err != nil {
			return err
		}
		rev, err := fx.store.PublishDesignRevision(ctx, storage.PublishDesignRevisionCommand{
			DesignID: fx.designID, SourceType: domain.DesignRevisionSourceSketchup, ActorUserID: rlsUserA,
		})
		if err != nil {
			return err
		}
		designRevisionID = rev.ID
		projection, err := fx.store.GetDesignCommercialProjection(ctx, csProject, fx.designID)
		if err != nil {
			return err
		}
		fx.version, fx.fingerprint = projection.WorkingVersion, projection.WorkingFingerprint
		result, err := createDesignQuote(ctx, fx)
		if err != nil {
			return err
		}
		q1ID = result.Revision.ID
		return nil
	})
	if err != nil {
		t.Fatalf("publish + design Q1: %v", err)
	}
	// Simulate the pre-fix Q1: ZOCLO frozen in the items and the unit options.
	// (Immutability triggers bypassed only to fabricate that legacy state.)
	multiOrgExec(t, fx.admin, `
		SET session_replication_role = replica;
		UPDATE quote_revision_items SET material_choices = material_choices || jsonb_build_object('ZOCLO','`+csMaterial+`')
		WHERE quote_revision_id='`+q1ID+`';
		UPDATE quote_revisions SET commercial_snapshot = jsonb_set(commercial_snapshot, '{units}', (
			SELECT jsonb_agg(u || jsonb_build_object('options', coalesce(u->'options','[]'::jsonb) ||
				jsonb_build_array(jsonb_build_object('groupCode','ZOCLO','choiceId','`+csMaterial+`','groupLabel','Material de Zoclo','choiceLabel','Zoclo'))))
			FROM jsonb_array_elements(commercial_snapshot->'units') u))
		WHERE id='`+q1ID+`';
		SET session_replication_role = DEFAULT;`)

	err = fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		q2, err := fx.store.RequoteProjectQuote(ctx, storage.RequoteProjectQuoteCommand{
			ProjectID: csProject, BaseQuoteRevisionID: q1ID, DesignRevisionID: designRevisionID, ActorUserID: rlsUserA,
		})
		if err != nil {
			return err
		}
		recon, err := fx.store.ReconcileProject(ctx, csProject, q2.Revision.ID, designRevisionID)
		if err != nil {
			return err
		}
		for _, item := range recon.Items {
			if item.Status != domain.ReconciliationStatusSynced {
				t.Errorf("Q2 unit %s status=%s diffs=%+v", item.FurnitureInstanceID, item.Status, item.Differences)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("requote: %v", err)
	}
}
