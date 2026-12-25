package storage_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/domain/engine"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

const parameterShelf = "71000000-0000-0000-0000-000000001884"

// #1884, the whole commercial cycle over real PostgreSQL: the furniture grows
// from one shelf to three and every price — projection, requote, price
// refresh, live estimate and a direct Q1 — charges the three that are cut.
func TestUnitParametersQuoteCycle_1884(t *testing.T) {
	const shelves = `[{"name":"shelfCount","label":"Entrepaños","type":"number","defaultValue":1,"required":true,"integer":true,"unit":"count","category":"configuration","min":0,"max":8,"binding":{"version":1,"kind":"componentQuantity","componentId":"` + parameterShelf + `"}}]`
	type cycle struct {
		*designQuoteFixture
		publish   func(t *testing.T, count float64) string
		projected func(t *testing.T) *domain.CommercialProjection
		live      func(t *testing.T) (float64, error)
	}
	setup := func(t *testing.T) *cycle {
		fx := setupDesignQuoteFixture(t)
		multiOrgExec(t, fx.admin, `
			INSERT INTO structures (id, code, name, width_mm, height_mm, depth_mm, organization_id)
			VALUES ('`+csStructure+`', 'CS-STRUCT-UP', 'Estructura UP', 800, 720, 560, '`+rlsOrgA+`');
			UPDATE modules SET structure_id='`+csStructure+`' WHERE id='`+csModule+`';
			INSERT INTO components (id, code, name, placement, length_mm, width_mm, length_formula, width_formula, thickness_mm, option_roles, organization_id)
			VALUES ('`+parameterShelf+`', 'CS-SHELF-UP', 'Entrepaño UP', 'interno', 760, 500, 'PW - 40', 'PD - 60', 18, '{INTERIOR}', '`+rlsOrgA+`');
			INSERT INTO module_components (module_id, component_id, quantity, organization_id)
			VALUES ('`+csModule+`', '`+parameterShelf+`', 1, '`+rlsOrgA+`');
			UPDATE modules SET parameter_definitions='`+shelves+`'::jsonb WHERE id='`+csModule+`';`)
		c, base := &cycle{designQuoteFixture: fx}, ""
		c.publish = func(t *testing.T, count float64) string {
			t.Helper()
			if err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
				items := []storage.UpdateDesignWorkingCopyItemCommand{}
				for i, instance := range fx.instances {
					item := storage.UpdateDesignWorkingCopyItemCommand{
						FurnitureInstanceID: instance, FurnitureDefinitionID: csModule,
						Parameters:      map[string]any{"widthMm": 800.0, "heightMm": 720.0, "depthMm": 560.0, "shelfCount": 1.0},
						MaterialChoices: map[string]string{"INTERIOR": csMaterial},
					}
					if i == 0 {
						item.Parameters["shelfCount"] = count
					}
					items = append(items, item)
				}
				if _, err := UpdateWorkingCopyCurrent(ctx, fx.store, storage.UpdateDesignWorkingCopyCommand{
					DesignID: fx.designID, SourceType: domain.DesignRevisionSourceSketchup, ActorUserID: rlsUserA, Items: items,
				}); err != nil {
					return err
				}
				revision, err := fx.store.PublishDesignRevision(ctx, storage.PublishDesignRevisionCommand{
					DesignID: fx.designID, SourceType: domain.DesignRevisionSourceSketchup, ActorUserID: rlsUserA, BaseRevisionID: base,
				})
				if err != nil {
					return err
				}
				base = revision.ID
				return nil
			}); err != nil {
				t.Fatalf("publish: %v", err)
			}
			return base
		}
		c.projected = func(t *testing.T) (projection *domain.CommercialProjection) {
			t.Helper()
			if err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
				var err error
				projection, err = fx.store.GetDesignCommercialProjection(ctx, csProject, fx.designID)
				return err
			}); err != nil {
				t.Fatalf("projection: %v", err)
			}
			fx.version, fx.fingerprint = projection.WorkingVersion, projection.WorkingFingerprint
			return projection
		}
		// live prices the project exactly as the calculate endpoint does.
		c.live = func(t *testing.T) (sale float64, err error) {
			t.Helper()
			err = fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
				project, err := fx.store.GetProjectByID(ctx, csProject)
				if err != nil {
					return err
				}
				if err := fx.store.MarkDesignDimsAuthoritative(ctx, project); err != nil {
					return err
				}
				catalog, err := fx.store.GetFullCatalog(ctx)
				if err != nil {
					return err
				}
				breakdown, err := engine.CalcProjectBreakdown(*project, catalog)
				sale = breakdown.SalePrice
				return err
			})
			return sale, err
		}
		return c
	}
	saleOf := func(t *testing.T, projection *domain.CommercialProjection) float64 {
		t.Helper()
		if projection.Amounts == nil || projection.Amounts.SaleTotal == nil {
			t.Fatalf("not priceable: %v", projection.Issues)
		}
		return *projection.Amounts.SaleTotal
	}
	firstQuote := func(t *testing.T, c *cycle) (revision *domain.QuoteRevision, err error) {
		t.Helper()
		err = fiTx(t, c.store, fiActorA(), func(ctx context.Context) error {
			result, err := createDesignQuote(ctx, c.designQuoteFixture)
			if err == nil {
				revision = result.Revision
			}
			return err
		})
		return revision, err
	}
	requote := func(t *testing.T, c *cycle, quoteID, designRevisionID string) (revision *domain.QuoteRevision, err error) {
		t.Helper()
		err = fiTx(t, c.store, fiActorA(), func(ctx context.Context) error {
			result, err := c.store.RequoteProjectQuote(ctx, storage.RequoteProjectQuoteCommand{
				ProjectID: csProject, BaseQuoteRevisionID: quoteID, DesignRevisionID: designRevisionID, ActorUserID: rlsUserA,
			})
			if err == nil {
				revision = result.Revision
			}
			return err
		})
		return revision, err
	}
	refresh := func(t *testing.T, c *cycle, quoteID string) (preview *storage.PriceRefreshQuoteResult, err error) {
		t.Helper()
		err = fiTx(t, c.store, fiActorA(), func(ctx context.Context) error {
			var err error
			preview, err = c.store.PriceRefreshQuoteRevision(ctx, storage.PriceRefreshQuoteCommand{
				ProjectID: csProject, BaseQuoteRevisionID: quoteID, DryRun: true, ActorUserID: rlsUserA, RequestID: "parameters-refresh",
			})
			return err
		})
		return preview, err
	}

	c := setup(t)
	c.publish(t, 1)
	oneShelf := saleOf(t, c.projected(t))
	q1, err := firstQuote(t, c)
	if err != nil {
		t.Fatalf("Q1: %v", err)
	}
	if q1.CommercialSnapshot.Breakdown.SalePrice != oneShelf {
		t.Fatalf("Q1=%v projection=%v", q1.CommercialSnapshot.Breakdown.SalePrice, oneShelf)
	}
	publishRevision(t, c.quoteLifecycleFixture, q1.ID)

	three := c.publish(t, 3)
	threeShelves := saleOf(t, c.projected(t))
	if threeShelves <= oneShelf {
		t.Fatalf("three shelves cost no more than one: %v → %v", oneShelf, threeShelves)
	}
	if sale, err := c.live(t); err != nil || sale != oneShelf {
		t.Fatalf("until the requote the live price is what was sold: %v (%v) want %v", sale, err, oneShelf)
	}
	q2, err := requote(t, c, q1.ID, three)
	if err != nil {
		t.Fatalf("requote: %v", err)
	}
	if got := q2.CommercialSnapshot.Breakdown.SalePrice; got != threeShelves {
		t.Fatalf("Q2=%v want the three shelves, %v", got, threeShelves)
	}
	if sale, err := c.live(t); err != nil || sale != threeShelves {
		t.Fatalf("live=%v (%v) want %v", sale, err, threeShelves)
	}
	publishRevision(t, c.quoteLifecycleFixture, q2.ID)
	if preview, err := refresh(t, c, q2.ID); err != nil || preview.Changed || preview.NewSaleTotal != preview.PreviousSaleTotal {
		t.Fatalf("same catalog, same price: %+v (%v)", preview, err)
	}
	for _, detail := range listRevisions(t, c.quoteLifecycleFixture) {
		if detail.ID == q1.ID && detail.CommercialSnapshot.Breakdown.SalePrice != oneShelf {
			t.Fatalf("the published Q1 changed: %v", detail.CommercialSnapshot.Breakdown.SalePrice)
		}
	}

	t.Run("a parameter the definition lost is refused by name on every path", func(t *testing.T) {
		four := c.publish(t, 4)
		before := len(listRevisions(t, c.quoteLifecycleFixture))
		multiOrgExec(t, c.admin, `UPDATE modules SET parameter_definitions='[]'::jsonb WHERE id='`+csModule+`';`)
		refused := func(path string, err error) {
			t.Helper()
			var unpriceable *engine.UnitParametersError
			if !errors.As(err, &unpriceable) || !strings.Contains(err.Error(), "«shelfCount» no existe") {
				t.Errorf("%s: want the parameter named, got %v", path, err)
			}
		}
		projection := c.projected(t)
		if projection.Amounts != nil || !strings.Contains(strings.Join(projection.Issues, "\n"), "working_item_parameters_not_priceable:el mueble ") {
			t.Errorf("projection: %+v", projection)
		}
		_, err := requote(t, c, q2.ID, four)
		refused("requote", err)
		_, err = refresh(t, c, q2.ID)
		refused("price refresh", err)
		_, err = c.live(t)
		refused("live", err)
		if after := len(listRevisions(t, c.quoteLifecycleFixture)); after != before {
			t.Errorf("a refused quote left a revision: %d → %d", before, after)
		}
	})

	t.Run("Q1 straight from three shelves", func(t *testing.T) {
		c := setup(t)
		c.publish(t, 3)
		if sale := saleOf(t, c.projected(t)); sale != threeShelves {
			t.Fatalf("projection=%v want %v", sale, threeShelves)
		}
		multiOrgExec(t, c.admin, `UPDATE modules SET parameter_definitions='[]'::jsonb WHERE id='`+csModule+`';`)
		var unpriceable *engine.UnitParametersError
		if _, err := firstQuote(t, c); !errors.As(err, &unpriceable) {
			t.Fatalf("Q1 must refuse the unknown parameter: %v", err)
		}
		if revisions := listRevisions(t, c.quoteLifecycleFixture); len(revisions) != 0 {
			t.Fatalf("a refused Q1 left %d revisions", len(revisions))
		}
		multiOrgExec(t, c.admin, `UPDATE modules SET parameter_definitions='`+shelves+`'::jsonb WHERE id='`+csModule+`';`)
		quote, err := firstQuote(t, c)
		if err != nil || quote.CommercialSnapshot.Breakdown.SalePrice != threeShelves {
			t.Fatalf("Q1=%+v (%v) want %v", quote, err, threeShelves)
		}
		if sale, err := c.live(t); err != nil || sale != threeShelves {
			t.Fatalf("live=%v (%v) want %v", sale, err, threeShelves)
		}

		// One line for both units: equal once defaults are read, then not.
		multiOrgExec(t, c.admin, `
			UPDATE quote_line_furniture_instances SET quote_line_id=(SELECT quote_line_id FROM quote_line_furniture_instances WHERE furniture_instance_id='`+c.instances[0]+`' AND state='current')
			WHERE furniture_instance_id='`+c.instances[1]+`' AND state='current';`)
		if _, err := c.live(t); !errors.As(err, &unpriceable) || !strings.Contains(err.Error(), "parámetros distintos") {
			t.Fatalf("a line cannot hide two compositions: %v", err)
		}
	})
}
