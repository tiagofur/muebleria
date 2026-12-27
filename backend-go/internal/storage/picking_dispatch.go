package storage

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strconv"

	"github.com/jackc/pgx/v5"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #680: dispatching a project's picking list is ONE command and ONE
// transaction. The debits of every line, the picking state and the
// consumption of the project's reservations commit together or not at all.
//
// Lock order (shared with the material-planning commands): the project row,
// then every balance of the warehouse ordered by (kind, material_id). The
// project lock serializes two dispatches of the same list; the balance locks
// serialize dispatches and reservations of different projects.

// DispatchPicking debits the stock of every tracked line, consumes the
// project's reservations and marks the list as despachado. With a canonical
// release the lines are its frozen requirements, never the caller's (#1895).
//
// Material that already left the warehouse for this project and list (an
// active despacho the old client-side sequence recorded before failing to
// mark the list) is not debited again: only the difference is.
func (s *PostgresStore) DispatchPicking(ctx context.Context, cmd domain.PickingDispatchCommand) (*domain.PickingCommandResult, error) {
	tx, err := s.beginTx(ctx)
	if err != nil {
		return nil, fmt.Errorf("begin picking dispatch: %w", err)
	}
	defer tx.Rollback(ctx)
	txCtx := context.WithValue(ctx, transactionContextKey{}, tx)

	if err := lockPickingProjectTx(ctx, tx, cmd.ProjectID); err != nil {
		return nil, err
	}
	status, err := pickingStatusTx(ctx, tx, cmd.ProjectID, cmd.Material)
	if err != nil {
		return nil, err
	}
	if status == domain.PickingStatusDespachado {
		return nil, domain.ErrPickingAlreadyDispatched
	}
	// Locks the balances and resolves the release the quantities come from.
	snap, err := s.loadMaterialPlanningSnapshotTx(ctx, tx, cmd.ProjectID, cmd.ProductionReleaseID)
	if err != nil {
		return nil, err
	}
	// #741: material does not leave for a suspended or cancelled work;
	// RevertPicking stays open because it brings material back.
	if err := s.guardAuthorityWork(ctx, tx, snap.ProductionRelease); err != nil {
		return nil, err
	}
	if cmd.Lines, err = domain.ResolvePickingLines(snap, cmd); err != nil {
		return nil, err
	}

	lines, err := planPickingDebitsTx(ctx, tx, cmd)
	if err != nil {
		return nil, err
	}
	result := &domain.PickingCommandResult{
		Movements:            []domain.StockMovement{},
		UntrackedMaterialIDs: []string{},
	}
	var handedOver []domain.ReserveLine
	for _, line := range lines {
		if !line.tracked {
			result.UntrackedMaterialIDs = append(result.UntrackedMaterialIDs, line.materialID)
			continue
		}
		handedOver = append(handedOver, domain.ReserveLine{Kind: string(cmd.Material), MaterialID: line.materialID, Quantity: line.required})
		if line.debit == 0 {
			continue
		}
		saved, err := recordStockMovementTx(ctx, tx, domain.StockMovement{
			Kind: cmd.Material, MaterialID: line.materialID, Type: domain.StockMovementDespacho,
			Delta: -line.debit, ProjectID: &cmd.ProjectID, ByUserID: cmd.ByUserID, ByName: cmd.ByName,
		})
		if err != nil {
			return nil, err
		}
		result.Movements = append(result.Movements, saved)
	}

	if snap.Planning != nil && len(handedOver) > 0 {
		next := domain.ConsumePlannedMaterials(snap.Planning, handedOver, cmd.At)
		if err := domain.ValidateMaterialPlanningTransition(snap.Planning, next); err != nil {
			return nil, fmt.Errorf("consume reservations: %w", err)
		}
		if err := persistMaterialPlanningTx(ctx, tx, cmd.ProjectID, &domain.MaterialPlanningMutation{Planning: next}); err != nil {
			return nil, fmt.Errorf("consume reservations: %w", err)
		}
		result.Planning = next.WithDispatchedKinds(append(slices.Clone(snap.DispatchedKinds), string(cmd.Material)))
	}

	result.Picking = domain.ProjectPicking{
		ProjectID: cmd.ProjectID, Material: string(cmd.Material), Status: domain.PickingStatusDespachado,
		MarkedAt: &cmd.At, MarkedBy: cmd.ByUserID, MarkedByName: cmd.ByName,
	}
	if err := s.UpsertProjectPicking(txCtx, result.Picking); err != nil {
		return nil, fmt.Errorf("mark picking: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, fmt.Errorf("commit picking dispatch: %w", err)
	}
	return result, nil
}

// RevertPicking credits back every active despacho of the list, each linked
// to the exact movement it reverts, and returns the list to pendiente.
// Reservation records are history: a consumed reservation stays consumed.
func (s *PostgresStore) RevertPicking(ctx context.Context, cmd domain.PickingRevertCommand) (*domain.PickingCommandResult, error) {
	tx, err := s.beginTx(ctx)
	if err != nil {
		return nil, fmt.Errorf("begin picking revert: %w", err)
	}
	defer tx.Rollback(ctx)
	txCtx := context.WithValue(ctx, transactionContextKey{}, tx)

	if err := lockPickingProjectTx(ctx, tx, cmd.ProjectID); err != nil {
		return nil, err
	}
	status, err := pickingStatusTx(ctx, tx, cmd.ProjectID, cmd.Material)
	if err != nil {
		return nil, err
	}
	if status != domain.PickingStatusDespachado {
		return nil, domain.ErrPickingNotDispatched
	}
	if err := lockWarehouseBalancesTx(ctx, tx); err != nil {
		return nil, err
	}

	rows, err := tx.Query(ctx, `
		SELECT m.id::text, m.material_id, m.delta
		FROM stock_movements m
		WHERE m.organization_id = $1 AND m.project_id = $2 AND m.kind = $3 AND `+activeDespachoPredicate+`
		ORDER BY m.material_id, m.at, m.id
	`, OrgFromCtx(ctx), cmd.ProjectID, cmd.Material)
	if err != nil {
		return nil, fmt.Errorf("load active despachos: %w", err)
	}
	active, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (domain.StockMovement, error) {
		var m domain.StockMovement
		err := row.Scan(&m.ID, &m.MaterialID, &m.Delta)
		return m, err
	})
	if err != nil {
		return nil, fmt.Errorf("read active despachos: %w", err)
	}

	result := &domain.PickingCommandResult{
		Movements:            []domain.StockMovement{},
		UntrackedMaterialIDs: []string{},
		Picking:              domain.ProjectPicking{ProjectID: cmd.ProjectID, Material: string(cmd.Material), Status: domain.PickingStatusPendiente},
	}
	for i := range active {
		saved, err := recordStockMovementTx(ctx, tx, domain.StockMovement{
			Kind: cmd.Material, MaterialID: active[i].MaterialID, Type: domain.StockMovementDespacho,
			Delta: -active[i].Delta, ProjectID: &cmd.ProjectID, RevertsID: &active[i].ID,
			ByUserID: cmd.ByUserID, ByName: cmd.ByName,
		})
		if err != nil {
			return nil, err
		}
		result.Movements = append(result.Movements, saved)
	}
	if err := s.UpsertProjectPicking(txCtx, result.Picking); err != nil {
		return nil, fmt.Errorf("unmark picking: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, fmt.Errorf("commit picking revert: %w", err)
	}
	return result, nil
}

// activeDespachoPredicate selects, for ledger alias m, a despacho that no
// other movement has reverted yet.
const activeDespachoPredicate = `m.type = 'despacho' AND m.reverts_id IS NULL
	AND NOT EXISTS (SELECT 1 FROM stock_movements r WHERE r.reverts_id = m.id)`

// lockPickingProjectTx takes the project row. Only the organization that
// manufactures it dispatches its material (#327): for any other the project
// does not exist.
func lockPickingProjectTx(ctx context.Context, tx pgx.Tx, projectID string) error {
	var one int
	err := tx.QueryRow(ctx, `
		SELECT 1 FROM projects
		WHERE id = $1 AND COALESCE(manufacturing_organization_id, organization_id) = $2
		FOR UPDATE
	`, projectID, OrgFromCtx(ctx)).Scan(&one)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.ErrPickingProjectNotFound
	}
	if err != nil {
		return fmt.Errorf("lock picking project: %w", err)
	}
	return nil
}

func pickingStatusTx(ctx context.Context, tx pgx.Tx, projectID string, material domain.StockMaterialKind) (string, error) {
	var status string
	err := tx.QueryRow(ctx, `
		SELECT status FROM project_picking
		WHERE project_id = $1 AND material = $2 AND organization_id = $3
	`, projectID, material, OrgFromCtx(ctx)).Scan(&status)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.PickingStatusPendiente, nil
	}
	if err != nil {
		return "", fmt.Errorf("read picking status: %w", err)
	}
	return status, nil
}

func lockWarehouseBalancesTx(ctx context.Context, tx pgx.Tx) error {
	if _, err := tx.Exec(ctx, `
		SELECT 1 FROM material_stock WHERE organization_id = $1
		ORDER BY kind, material_id FOR UPDATE
	`, OrgFromCtx(ctx)); err != nil {
		return fmt.Errorf("lock warehouse balances: %w", err)
	}
	return nil
}

type pickingDebit struct {
	materialID string
	tracked    bool
	required   float64
	debit      float64
}

// planPickingDebitsTx resolves every line against the locked balances. All
// the arithmetic is NUMERIC in PostgreSQL (#1834 M6).
func planPickingDebitsTx(ctx context.Context, tx pgx.Tx, cmd domain.PickingDispatchCommand) ([]pickingDebit, error) {
	ids := make([]string, len(cmd.Lines))
	quantities := make([]string, len(cmd.Lines))
	for i, line := range cmd.Lines {
		ids[i], quantities[i] = line.MaterialID, numericText(line.Quantity)
	}
	rows, err := tx.Query(ctx, `
		WITH need AS (
			SELECT l.material_id, SUM(l.quantity::numeric) AS qty
			FROM unnest($4::text[], $5::text[]) AS l(material_id, quantity)
			GROUP BY l.material_id
		), already AS (
			SELECT m.material_id, SUM(-m.delta) AS qty
			FROM stock_movements m
			WHERE m.organization_id = $1 AND m.project_id = $2 AND m.kind = $3 AND `+activeDespachoPredicate+`
			GROUP BY m.material_id
		)
		SELECT need.material_id, st.material_id IS NOT NULL, need.qty::text,
		       GREATEST(need.qty - COALESCE(already.qty, 0), 0)::text
		FROM need
		LEFT JOIN already ON already.material_id = need.material_id
		LEFT JOIN material_stock st
		  ON st.organization_id = $1 AND st.kind = $3 AND st.material_id = need.material_id
		ORDER BY need.material_id
	`, OrgFromCtx(ctx), cmd.ProjectID, cmd.Material, ids, quantities)
	if err != nil {
		return nil, fmt.Errorf("plan picking debits: %w", err)
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (pickingDebit, error) {
		var line pickingDebit
		var required, debit string
		if err := row.Scan(&line.materialID, &line.tracked, &required, &debit); err != nil {
			return line, err
		}
		var err error
		if line.required, err = strconv.ParseFloat(required, 64); err != nil {
			return line, err
		}
		line.debit, err = strconv.ParseFloat(debit, 64)
		return line, err
	})
}
