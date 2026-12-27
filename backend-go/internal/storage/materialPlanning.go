package storage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

/**
 * Material planning storage (OC-050..OC-054).
 *
 * The planning lives as a JSONB column on the projects row (migration 000071)
 * and is only mutated through this transactional entry point. The project row
 * is locked (SELECT … FOR UPDATE) and the snapshot loads the warehouse
 * context the reserve caps and the release gates depend on: every project's
 * planning, the stock balances and the emitted purchase orders (incoming).
 */

var ErrMaterialPlanningProjectNotFound = errors.New("project not found")

// MutateProjectMaterialPlanning loads the planning plus its warehouse context
// with the project row locked, runs the mutator, and persists the new
// planning, an optional materials_release stamp and the audit events in one
// transaction. The snapshot's release authority resolves latest-canonical
// first, legacy blob last (pre-DT compatibility). It serves the planning view,
// so a stopped work (#741) stays readable; the derive, reserve and release
// commands go through the ForRelease variant, which refuses it.
func (s *PostgresStore) MutateProjectMaterialPlanning(
	ctx context.Context,
	projectID string,
	mutate func(snap *domain.MaterialPlanningSnapshot) (*domain.MaterialPlanningMutation, error),
) (*domain.MaterialPlanningMutation, error) {
	return s.mutateProjectMaterialPlanning(ctx, projectID, "", false, mutate)
}

// MutateProjectMaterialPlanningForRelease is the OPS-DT-1 (#577) derive
// variant: the snapshot's release authority is the EXACT canonical
// ProductionRelease id the command targeted — never an implicit latest and
// never the legacy blob. A missing or foreign release id is the same
// not-found conflict so no wrong authority can ever be stamped.
func (s *PostgresStore) MutateProjectMaterialPlanningForRelease(
	ctx context.Context,
	projectID, releaseID string,
	mutate func(snap *domain.MaterialPlanningSnapshot) (*domain.MaterialPlanningMutation, error),
) (*domain.MaterialPlanningMutation, error) {
	return s.mutateProjectMaterialPlanning(ctx, projectID, releaseID, true, mutate)
}

func (s *PostgresStore) mutateProjectMaterialPlanning(
	ctx context.Context,
	projectID, exactReleaseID string,
	commits bool,
	mutate func(snap *domain.MaterialPlanningSnapshot) (*domain.MaterialPlanningMutation, error),
) (*domain.MaterialPlanningMutation, error) {
	tx, err := s.beginTx(ctx)
	if err != nil {
		return nil, fmt.Errorf("error beginning material planning tx: %w", err)
	}
	defer tx.Rollback(ctx)

	snap, err := s.loadMaterialPlanningSnapshotTx(ctx, tx, projectID, exactReleaseID)
	if err != nil {
		return nil, err
	}
	// #741: no new material commitment for a suspended or cancelled work.
	if commits {
		if err := s.guardAuthorityWork(ctx, tx, snap.ProductionRelease); err != nil {
			return nil, err
		}
	}
	mutation, err := mutate(snap)
	if err != nil {
		return nil, err
	}
	if err := persistMaterialPlanningTx(ctx, tx, projectID, mutation); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, fmt.Errorf("error committing material planning tx: %w", err)
	}
	return mutation, nil
}

// loadMaterialPlanningSnapshotTx locks the project row, then every warehouse
// balance, and reads the state any materials or picking command decides on.
func (s *PostgresStore) loadMaterialPlanningSnapshotTx(ctx context.Context, tx pgx.Tx, projectID, exactReleaseID string) (*domain.MaterialPlanningSnapshot, error) {
	var planningRaw, productionReleaseRaw, materialsReleaseRaw []byte
	err := tx.QueryRow(ctx, `
		SELECT material_planning, production_release, materials_release
		FROM projects WHERE id = $1 AND (organization_id = $2 OR sales_organization_id = $2 OR manufacturing_organization_id = $2) FOR UPDATE;
	`, projectID, OrgFromCtx(ctx)).Scan(&planningRaw, &productionReleaseRaw, &materialsReleaseRaw)
	if err != nil {
		return nil, ErrMaterialPlanningProjectNotFound
	}

	snap := &domain.MaterialPlanningSnapshot{}
	if len(planningRaw) > 0 && string(planningRaw) != "null" {
		var planning domain.MaterialPlanning
		if err := json.Unmarshal(planningRaw, &planning); err != nil {
			return nil, fmt.Errorf("error decoding material_planning: %w", err)
		}
		snap.Planning = &planning
	}
	var legacyBlob *domain.LegacyProductionRelease
	if len(productionReleaseRaw) > 0 && string(productionReleaseRaw) != "null" {
		var release domain.LegacyProductionRelease
		if err := json.Unmarshal(productionReleaseRaw, &release); err == nil {
			legacyBlob = &release
		}
	}
	// #395/#577: ONE release authority. With an exact release id the
	// authority is THAT canonical row (historical derivations stay pinned to
	// it even if newer releases exist); otherwise the canonical latest wins
	// over the legacy blob (which only survives through the legacy adapter)
	// for every production consumer.
	var authority *domain.ResolvedProductionRelease
	if exactReleaseID != "" {
		exact, err := s.getProjectProductionReleaseTx(ctx, tx, projectID, exactReleaseID)
		if err != nil {
			if errors.Is(err, domain.ErrReleaseNotFound) {
				return nil, fmt.Errorf("CONFLICT:la liberación indicada no existe en esta obra")
			}
			return nil, fmt.Errorf("error resolving exact release authority: %w", err)
		}
		authority = domain.ResolvedFromCanonicalRelease(exact)
		snap.CanonicalReleaseExists = true
	} else {
		authority, err = s.resolveProjectReleaseAuthorityTx(ctx, tx, projectID, legacyBlob)
		if err != nil {
			return nil, fmt.Errorf("error resolving release authority: %w", err)
		}
		snap.CanonicalReleaseExists = authority != nil && authority.Source == domain.ProductionReleaseAuthorityCanonical
	}
	if exactReleaseID != "" {
		frozen, err := s.GetProductionReleaseManufacturingSnapshot(context.WithValue(ctx, transactionContextKey{}, tx), projectID, exactReleaseID)
		if err != nil {
			return nil, err
		}
		snap.CanonicalRequirements = frozen.Requirements
	}
	snap.ProductionRelease = authority
	snap.MaterialsReleased = len(materialsReleaseRaw) > 0 && string(materialsReleaseRaw) != "null"

	// Lock warehouse balances before reading reservations: different projects
	// must not allocate the same availability from concurrent snapshots. Stock
	// movements use these same row locks. Ordering avoids multi-material deadlocks.
	locked, err := tx.Query(ctx, `SELECT kind, material_id, quantity, min_stock FROM material_stock WHERE organization_id = $1 ORDER BY kind, material_id FOR UPDATE`, OrgFromCtx(ctx))
	if err != nil {
		return nil, fmt.Errorf("error locking warehouse balances: %w", err)
	}
	for locked.Next() {
		var stock domain.MaterialStock
		if err := locked.Scan(&stock.Kind, &stock.MaterialID, &stock.Quantity, &stock.MinStock); err != nil {
			locked.Close()
			return nil, err
		}
		snap.Stock = append(snap.Stock, stock)
	}
	lockErr := locked.Err()
	locked.Close()
	if lockErr != nil {
		return nil, lockErr
	}

	dispatched, err := dispatchedKindsTx(ctx, tx)
	if err != nil {
		return nil, err
	}
	snap.DispatchedKinds = dispatched[projectID]
	snap.Planning = snap.Planning.WithDispatchedKinds(snap.DispatchedKinds)

	// Every project's planning — availability/reservations are warehouse-wide.
	// The warehouse is the manufacturer's, the only one that dispatches (#1895).
	planningRows, err := tx.Query(ctx, `
		SELECT material_planning FROM projects
		WHERE material_planning IS NOT NULL AND material_planning::text <> 'null' AND COALESCE(manufacturing_organization_id, organization_id) = $1;
	`, OrgFromCtx(ctx))
	if err != nil {
		return nil, fmt.Errorf("error loading plannings: %w", err)
	}
	defer planningRows.Close()
	for planningRows.Next() {
		var raw []byte
		if err := planningRows.Scan(&raw); err != nil {
			return nil, fmt.Errorf("error scanning planning: %w", err)
		}
		var planning domain.MaterialPlanning
		if err := json.Unmarshal(raw, &planning); err != nil {
			continue
		}
		snap.AllPlannings = append(snap.AllPlannings, planning.WithDispatchedKinds(dispatched[planning.ProjectID]))
	}
	if err := planningRows.Err(); err != nil {
		return nil, fmt.Errorf("error iterating plannings: %w", err)
	}

	poRows, err := tx.Query(ctx, `
		SELECT `+poColumns+` FROM purchase_orders WHERE organization_id = $1;
	`, OrgFromCtx(ctx))
	if err != nil {
		return nil, fmt.Errorf("error loading purchase orders for planning: %w", err)
	}
	defer poRows.Close()
	poHeaders := map[string]*domain.PurchaseOrder{}
	var poOrder []string
	for poRows.Next() {
		po, err := scanPurchaseOrderRow(poRows)
		if err != nil {
			return nil, fmt.Errorf("error scanning purchase order for planning: %w", err)
		}
		snap.PurchaseOrders = append(snap.PurchaseOrders, po)
		poHeaders[po.ID] = &snap.PurchaseOrders[len(snap.PurchaseOrders)-1]
		poOrder = append(poOrder, po.ID)
	}
	if err := poRows.Err(); err != nil {
		return nil, fmt.Errorf("error iterating purchase orders for planning: %w", err)
	}
	if len(poOrder) > 0 {
		itemRows, err := tx.Query(ctx, `
			SELECT po_id, kind, material_id, quantity, received_quantity, unit_cost, allocated_project_id::text
			FROM purchase_order_items WHERE po_id = ANY($1)
			ORDER BY po_id, kind, material_id;
		`, poOrder)
		if err != nil {
			return nil, fmt.Errorf("error loading PO items for planning: %w", err)
		}
		defer itemRows.Close()
		for itemRows.Next() {
			var poID string
			var it domain.PurchaseOrderItem
			if err := itemRows.Scan(&poID, &it.Kind, &it.MaterialID, &it.Quantity, &it.ReceivedQuantity, &it.UnitCost, &it.AllocatedProjectID); err != nil {
				return nil, fmt.Errorf("error scanning PO item for planning: %w", err)
			}
			if po := poHeaders[poID]; po != nil {
				po.Items = append(po.Items, it)
			}
		}
		if err := itemRows.Err(); err != nil {
			return nil, fmt.Errorf("error iterating PO items for planning: %w", err)
		}
	}

	err = tx.QueryRow(ctx, `
		SELECT EXISTS(SELECT 1 FROM project_events WHERE project_id = $1 AND type = 'materials_reserved');
	`, projectID).Scan(&snap.HasMaterialsReservedEvent)
	if err != nil {
		return nil, fmt.Errorf("error loading materials event flags: %w", err)
	}

	return snap, nil
}

func persistMaterialPlanningTx(ctx context.Context, tx pgx.Tx, projectID string, mutation *domain.MaterialPlanningMutation) error {
	// The list states live in project_picking only: never store a copy.
	stored := mutation.Planning.WithDispatchedKinds(nil)
	if _, err := tx.Exec(ctx, `
		UPDATE projects
		SET material_planning = $2,
		    materials_release = COALESCE($3, materials_release),
		    updated_at = CURRENT_TIMESTAMP
		WHERE id = $1 AND (organization_id = $4 OR sales_organization_id = $4 OR manufacturing_organization_id = $4);
	`, projectID, jsonbStructArg(stored), jsonbStructArg(mutation.MaterialsRelease), OrgFromCtx(ctx)); err != nil {
		return fmt.Errorf("error persisting material planning: %w", err)
	}
	return upsertProjectEventsTx(ctx, tx, projectID, mutation.Events)
}

// dispatchedKindsTx reads which picking lists already left this warehouse,
// by project.
func dispatchedKindsTx(ctx context.Context, tx pgx.Tx) (map[string][]string, error) {
	rows, err := tx.Query(ctx, `
		SELECT project_id::text, material FROM project_picking
		WHERE organization_id = $1 AND status = $2
		ORDER BY project_id, material
	`, OrgFromCtx(ctx), domain.PickingStatusDespachado)
	if err != nil {
		return nil, fmt.Errorf("load dispatched lists: %w", err)
	}
	defer rows.Close()
	out := map[string][]string{}
	for rows.Next() {
		var projectID, kind string
		if err := rows.Scan(&projectID, &kind); err != nil {
			return nil, fmt.Errorf("read dispatched lists: %w", err)
		}
		out[projectID] = append(out[projectID], kind)
	}
	return out, rows.Err()
}
