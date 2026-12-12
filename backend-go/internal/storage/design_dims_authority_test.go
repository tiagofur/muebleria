package storage_test

import (
	"context"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1811: the lines a design-first Q1 creates price by their exact placed
// dims in the live estimate; lines with a web/quote-born unit or incomplete
// dims keep the preset gate.
func TestMarkDesignDimsAuthoritative_1811(t *testing.T) {
	fx := setupDesignQuoteFixture(t)
	if err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
		_, err := createDesignQuote(ctx, fx)
		return err
	}); err != nil {
		t.Fatalf("create design Q1: %v", err)
	}
	lineOf := map[string]string{}
	rows, err := fx.admin.Query(context.Background(), `SELECT furniture_instance_id::text, quote_line_id::text FROM quote_line_furniture_instances WHERE project_id=$1 AND state='current'`, csProject)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var instance, line string
		if err := rows.Scan(&instance, &line); err != nil {
			t.Fatal(err)
		}
		lineOf[instance] = line
	}
	rows.Close()
	designLine, otherLine := lineOf[fx.instances[0]], lineOf[fx.instances[1]]
	if designLine == "" || otherLine == "" || designLine == otherLine {
		t.Fatalf("lines=%v", lineOf)
	}
	multiOrgExec(t, fx.admin, `
		UPDATE project_items SET custom_dims='{"widthMm":400,"heightMm":720,"depthMm":590}'::jsonb, measure_preset_id=NULL WHERE project_id='`+csProject+`';
		UPDATE furniture_instances SET origin='quote' WHERE id='`+fx.instances[1]+`';`)

	check := func(want map[string]bool) {
		t.Helper()
		if err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
			project, err := fx.store.GetProjectByID(ctx, csProject)
			if err != nil {
				return err
			}
			if err := fx.store.MarkDesignDimsAuthoritative(ctx, project); err != nil {
				return err
			}
			for _, item := range project.Items {
				if item.DimsAuthoritative != want[item.ID] {
					t.Errorf("line %s DimsAuthoritative=%v want %v", item.ID, item.DimsAuthoritative, want[item.ID])
				}
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	check(map[string]bool{designLine: true, otherLine: false})

	multiOrgExec(t, fx.admin, `UPDATE project_items SET custom_dims='{"widthMm":400,"heightMm":0,"depthMm":590}'::jsonb WHERE id='`+designLine+`';`)
	check(map[string]bool{designLine: false, otherLine: false})

	if err := fx.store.MarkDesignDimsAuthoritative(context.Background(), &domain.Project{}); err != nil {
		t.Fatalf("empty project: %v", err)
	}
}
