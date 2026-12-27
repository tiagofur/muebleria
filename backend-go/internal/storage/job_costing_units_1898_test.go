package storage_test

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1898 on real PostgreSQL under the runtime role (no BYPASSRLS): consumption
// is valued in the unit the warehouse dispatches — sheets for boards.

const (
	unitsLargeBoard = "c3000000-0000-0000-0000-000000001898" // 1220 × 2440 at 850, waste 10 %
	unitsSmallBoard = "c3000000-0000-0000-0000-000000011898" // 600 × 1200 at 850, waste 10 %
	unitsFreeBoard  = "c3000000-0000-0000-0000-000000021898"
	unitsEdge       = "c4000000-0000-0000-0000-000000001898"
	unitsHardware   = "c5000000-0000-0000-0000-000000001898" // meters, sold in 4 m bars
)

func newCostingUnitsFixture(t *testing.T) pickingFixture {
	t.Helper()
	f := newPickingFixture(t)
	f.sql(`INSERT INTO material_boards (id, code, name, width_mm, length_mm, thickness_mm, board_price, waste_percent, organization_id) VALUES
		($1, 'T-1898-L', 'Tablero grande', 1220, 2440, 18, 850, 10, $4),
		($2, 'T-1898-S', 'Tablero chico', 600, 1200, 18, 850, 10, $4),
		($3, 'T-1898-0', 'Tablero sin precio', 1220, 2440, 18, 0, 10, $4)`, unitsLargeBoard, unitsSmallBoard, unitsFreeBoard, f.orgA)
	f.sql(`INSERT INTO edge_bands (id, code, name, thickness_mm, cost_per_ml, organization_id) VALUES ($1, 'E-1898', 'Cintilla', 1, 6.5, $2)`, unitsEdge, f.orgA)
	f.sql(`INSERT INTO hardwares (id, code, name, unit, cost_per_unit, package_size, organization_id) VALUES ($1, 'H-1898', 'Perfil', 'meter', 120, 4, $2)`, unitsHardware, f.orgA)
	return f
}

func (f pickingFixture) sql(query string, args ...any) {
	f.t.Helper()
	if _, err := f.admin.Exec(context.Background(), query, args...); err != nil {
		f.t.Fatal(err)
	}
}

// out takes material out of the warehouse for the obra.
func (f pickingFixture) out(project string, kind domain.StockMaterialKind, material string, qty float64) {
	f.t.Helper()
	f.record(domain.StockMovement{Kind: kind, MaterialID: material, Type: domain.StockMovementEntrada, Delta: qty})
	f.record(domain.StockMovement{Kind: kind, MaterialID: material, Type: domain.StockMovementDespacho, Delta: -qty, ProjectID: &project})
}

// purchase receives a complete order through the store; a nil cost is what the
// web form sends today.
func (f pickingFixture) purchase(org string, kind domain.StockMaterialKind, material string, qty float64, unitCost *float64) {
	f.t.Helper()
	id, supplier := uuid.NewString(), uuid.NewString()
	f.sql(`INSERT INTO suppliers (id, name, organization_id) VALUES ($1, 'Proveedor 1898', $2)`, supplier, org)
	actor := isolationFamilyActor(f.t, f.isolationRuntimeFixture, org).UserID
	line := domain.PurchaseOrderItem{Kind: kind, MaterialID: material, Quantity: qty, UnitCost: unitCost}
	step := func(run func(context.Context) error) {
		f.t.Helper()
		if err := isolationFamilyError(f.t, f.isolationRuntimeFixture, org, run); err != nil {
			f.t.Fatal(err)
		}
	}
	step(func(ctx context.Context) error {
		return f.store.CreatePurchaseOrder(ctx, domain.PurchaseOrder{ID: id, SupplierID: supplier, CreatedBy: &actor, Items: []domain.PurchaseOrderItem{line}, CreatedAt: time.Now().UTC()})
	})
	step(func(ctx context.Context) error { _, err := f.store.EmitPurchaseOrder(ctx, id); return err })
	step(func(ctx context.Context) error {
		_, err := f.store.ReceivePurchaseOrder(ctx, id, []domain.PurchaseOrderItem{line}, actor, "Almacén")
		return err
	})
}

func (f pickingFixture) valuation(project string) domain.MaterialCostValuation {
	f.t.Helper()
	return isolationFamilyValue(f.t, f.isolationRuntimeFixture, f.orgA, func(ctx context.Context) (domain.MaterialCostValuation, error) {
		var out domain.MaterialCostValuation
		_, err := f.store.MutateProjectCosting(ctx, project, func(snap *domain.JobCostingSnapshot) (*domain.JobCostingMutation, error) {
			out = domain.ValueMaterialConsumptions(snap.Consumption)
			return &domain.JobCostingMutation{}, nil
		})
		return out, err
	})
}

// valued expects exactly one valued line and nothing left without a price.
func (f pickingFixture) valued(project string, unitCost, amount float64, basis domain.MaterialValuationBasis, truth domain.CostTruth) {
	f.t.Helper()
	got := f.valuation(project)
	if len(got.Lines) != 1 || len(got.MissingValuationMaterialIDs) != 0 {
		f.t.Fatalf("valuation = %+v, want one valued line", got)
	}
	line := got.Lines[0]
	if line.UnitCost != unitCost || line.Amount != amount || line.Basis != basis || line.Truth != truth || got.Total != amount {
		f.t.Fatalf("valuation = %+v, want %v per unit, %v, %s/%s", got, unitCost, amount, basis, truth)
	}
}

func TestJobCosting_1898_MaterialIsValuedInItsWarehouseUnit(t *testing.T) {
	base := newCostingUnitsFixture(t)
	const tableros, cintillas, herrajes = domain.StockKindTableros, domain.StockKindCintillas, domain.StockKindHerrajes
	const catalog, proxy = domain.ValuationBasisCatalog, domain.CostTruthProxy
	price := func(v float64) *float64 { return &v }
	run := func(name string, test func(t *testing.T, f pickingFixture)) {
		t.Run(name, func(t *testing.T) { f := base; f.t = t; test(t, f) })
	}

	run("a dispatched sheet costs the price of the sheet", func(t *testing.T, f pickingFixture) {
		large, small := f.project(), f.project()
		f.out(large, tableros, unitsLargeBoard, 7)
		f.out(small, tableros, unitsSmallBoard, 2)
		f.valued(large, 850, 5950, catalog, proxy)
		f.valued(small, 850, 1700, catalog, proxy)
	})

	run("waste stays in the quotation price and out of the sheet", func(t *testing.T, f pickingFixture) {
		p := f.project()
		f.out(p, tableros, unitsLargeBoard, 7)
		for _, c := range []struct {
			waste int
			perM2 string
		}{{0, "285.54"}, {25, "356.93"}, {10, "314.10"}} {
			f.sql(`UPDATE material_boards SET waste_percent = $2 WHERE id = $1`, unitsLargeBoard, c.waste)
			f.valued(p, 850, 5950, catalog, proxy)
			var got string
			if err := f.admin.QueryRow(context.Background(), `SELECT cost_per_m2::text FROM material_boards WHERE id = $1`, unitsLargeBoard).Scan(&got); err != nil || got != c.perM2 {
				t.Fatalf("waste %d: cost_per_m2 = %s (err=%v), want %s", c.waste, got, err, c.perM2)
			}
		}
	})

	run("edge bands and packaged hardware keep their unit", func(t *testing.T, f pickingFixture) {
		edges, bars := f.project(), f.project()
		f.out(edges, cintillas, unitsEdge, 34)
		f.out(bars, herrajes, unitsHardware, 8)
		f.valued(edges, 6.5, 221, catalog, proxy)
		f.valued(bars, 120, 960, catalog, proxy)
	})

	run("no price and the price of another workshop stay without value", func(t *testing.T, f pickingFixture) {
		f.purchase(f.orgB, tableros, isoBoardB, 5, price(777))
		for _, material := range []string{unitsFreeBoard, isoBoardB} {
			p := f.project()
			f.out(p, tableros, material, 3)
			got := f.valuation(p)
			if len(got.Lines) != 0 || !slices.Equal(got.MissingValuationMaterialIDs, []string{material}) {
				t.Fatalf("%s: valuation = %+v, want it reported without price", material, got)
			}
		}
	})

	// Purchases outlive their case, so these run after the catalog ones.
	run("a purchase price only values its own kind of material", func(t *testing.T, f pickingFixture) {
		p := f.project()
		f.out(p, tableros, unitsSmallBoard, 2)
		f.purchase(f.orgA, herrajes, unitsSmallBoard, 5, price(3))
		f.valued(p, 850, 1700, catalog, proxy)
	})

	run("a received order wins only when it carries a cost", func(t *testing.T, f pickingFixture) {
		p := f.project()
		f.out(p, tableros, unitsLargeBoard, 7)
		f.purchase(f.orgA, tableros, unitsLargeBoard, 7, nil)
		f.valued(p, 850, 5950, catalog, proxy)
		f.purchase(f.orgA, tableros, unitsLargeBoard, 7, price(850))
		f.valued(p, 850, 5950, domain.ValuationBasisPOUnitCost, domain.CostTruthActual)
		f.purchase(f.orgA, tableros, unitsLargeBoard, 7, price(820))
		f.valued(p, 820, 5740, domain.ValuationBasisPOUnitCost, domain.CostTruthActual)
	})
}
