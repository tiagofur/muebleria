package storage_test

import (
	"context"
	"maps"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1897 on real PostgreSQL under the runtime role (no BYPASSRLS): material
// that went back to the warehouse is not consumption of the obra.

func (f pickingFixture) consumption(org, project string, want map[string]float64) {
	f.t.Helper()
	got := isolationFamilyValue(f.t, f.isolationRuntimeFixture, org, func(ctx context.Context) (map[string]float64, error) {
		out := map[string]float64{}
		_, err := f.store.MutateProjectCosting(ctx, project, func(snap *domain.JobCostingSnapshot) (*domain.JobCostingMutation, error) {
			for _, line := range snap.Consumption {
				out[line.MaterialID] = line.Quantity
			}
			return &domain.JobCostingMutation{}, nil
		})
		return out, err
	})
	if !maps.Equal(got, want) {
		f.t.Fatalf("consumption = %v, want %v", got, want)
	}
}

func TestJobConsumption_1897_RevertedMaterialIsNotConsumed(t *testing.T) {
	base := newPickingFixture(t)
	none := map[string]float64{}
	// scoped reports failures on the subtest that caused them.
	scoped := func(t *testing.T) pickingFixture { f := base; f.t = t; return f }
	move := func(f pickingFixture, kind domain.StockMaterialKind, material string, typ domain.StockMovementType, delta float64, project, reverts *string) domain.StockMovement {
		f.t.Helper()
		return f.record(domain.StockMovement{Kind: kind, MaterialID: material, Type: typ, Delta: delta, ProjectID: project, RevertsID: reverts})
	}
	dispatch := func(f pickingFixture, project string, lines ...domain.PickingDispatchLine) {
		f.t.Helper()
		if _, err := f.dispatch(project, lines...); err != nil {
			f.t.Fatal(err)
		}
	}
	revert := func(f pickingFixture, project string) {
		f.t.Helper()
		if _, err := f.revertAs(f.orgA, project); err != nil {
			f.t.Fatal(err)
		}
	}

	t.Run("dispatch and uncheck cycles never accumulate", func(t *testing.T) {
		f := scoped(t)
		f.stock("cycle", 20)
		p := f.project()
		for range 3 {
			dispatch(f, p, need("cycle", 7))
			f.consumption(f.orgA, p, map[string]float64{"cycle": 7})
			revert(f, p)
			f.consumption(f.orgA, p, none)
		}
		dispatch(f, p, need("cycle", 1))
		f.consumption(f.orgA, p, map[string]float64{"cycle": 1})
	})

	t.Run("manual movements keep their effect", func(t *testing.T) {
		f := scoped(t)
		const herrajes = domain.StockKindHerrajes
		f.stock("manual", 50)
		p := f.project()
		dispatch(f, p, need("manual", 5))
		move(f, herrajes, "manual", domain.StockMovementEntrada, 3, &p, nil)
		f.consumption(f.orgA, p, map[string]float64{"manual": 5})
		move(f, herrajes, "manual", domain.StockMovementSalida, -2, &p, nil)
		f.consumption(f.orgA, p, map[string]float64{"manual": 7})
		move(f, herrajes, "manual", domain.StockMovementAjuste, 4, &p, nil)
		f.consumption(f.orgA, p, map[string]float64{"manual": 7})
		move(f, herrajes, "manual", domain.StockMovementAjuste, -1, &p, nil)
		f.consumption(f.orgA, p, map[string]float64{"manual": 8})
		// Unchecking the list only takes back what the list dispatched.
		revert(f, p)
		f.consumption(f.orgA, p, map[string]float64{"manual": 3})
	})

	t.Run("a historical reversal without obra still cancels its despacho", func(t *testing.T) {
		f := scoped(t)
		f.stock("legacy", 10)
		p := f.project()
		original := move(f, domain.StockKindHerrajes, "legacy", domain.StockMovementDespacho, -6, &p, nil)
		f.consumption(f.orgA, p, map[string]float64{"legacy": 6})
		move(f, domain.StockKindHerrajes, "legacy", domain.StockMovementDespacho, 6, nil, &original.ID)
		f.consumption(f.orgA, p, none)
	})

	t.Run("a reversal reaches no other list, material, obra or workshop", func(t *testing.T) {
		f := scoped(t)
		f.stock("shared", 50)
		f.stock("other", 50)
		move(f, domain.StockKindTableros, "board", domain.StockMovementEntrada, 50, nil, nil)
		p, neighbor := f.project(), f.project()
		dispatch(f, p, need("shared", 4))
		dispatch(f, neighbor, need("shared", 9))
		move(f, domain.StockKindTableros, "board", domain.StockMovementDespacho, -2, &p, nil)
		move(f, domain.StockKindHerrajes, "other", domain.StockMovementSalida, -3, &p, nil)

		foreign := isoProjectB
		for _, m := range []domain.StockMovement{
			{Type: domain.StockMovementEntrada, Delta: 50},
			{Type: domain.StockMovementDespacho, Delta: -8, ProjectID: &foreign},
		} {
			m.Kind, m.MaterialID = domain.StockKindHerrajes, "shared"
			isolationFamilyValue(t, f.isolationRuntimeFixture, f.orgB, func(ctx context.Context) (domain.StockMovement, error) {
				return f.store.RecordStockMovement(ctx, m)
			})
		}

		revert(f, p)
		f.consumption(f.orgA, p, map[string]float64{"board": 2, "other": 3})
		f.consumption(f.orgA, neighbor, map[string]float64{"shared": 9})
		f.consumption(f.orgB, foreign, map[string]float64{"shared": 8})
	})
}
