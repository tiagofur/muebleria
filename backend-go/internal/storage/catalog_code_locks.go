package storage

import (
	"context"
	"fmt"
)

// LockCatalogCodes (#1553) takes transaction advisory locks on the given
// catalog codes, in the CALLER-provided order (sort before calling: advisory
// locks acquired in different orders by concurrent writers can deadlock).
// The lock lives until the surrounding tenant transaction ends, so two
// concurrent creations of the same code serialize: the loser's duplicate
// pre-check runs AFTER the winner committed and reads a clean 409 instead of
// racing into a mid-transaction unique violation. Benign on the happy path
// (one statement per code) and harmless across unrelated codes that hash
// together (worst case: extra serialization).
func (s *PostgresStore) LockCatalogCodes(ctx context.Context, sortedCodes []string) error {
	for _, code := range sortedCodes {
		if _, err := s.db(ctx).Exec(ctx, "SELECT pg_advisory_xact_lock(hashtext($1))", code); err != nil {
			return fmt.Errorf("lock catalog code: %w", err)
		}
	}
	return nil
}

// LockHardwareForUpdate (#1633 «Editar familia») row-locks the given hardware
// rows of the caller's organization (FOR UPDATE, in id order) and returns
// their current versions. A handler that locks BEFORE its first write can
// then update those rows with the returned versions without losing a race
// (a conflict found after an earlier write is still rolled back by the
// request scope since #1833, but the lock keeps it from happening). Missing ids are
// simply absent from the map (the caller answers 422 before writing).
func (s *PostgresStore) LockHardwareForUpdate(ctx context.Context, ids []string) (map[string]int64, error) {
	versions := make(map[string]int64, len(ids))
	if len(ids) == 0 {
		return versions, nil
	}
	rows, err := s.db(ctx).Query(ctx,
		`SELECT id::text, version FROM hardwares
		  WHERE organization_id = $1 AND id::text = ANY($2)
		  ORDER BY id FOR UPDATE`,
		OrgFromCtx(ctx), ids)
	if err != nil {
		return nil, fmt.Errorf("lock hardware rows: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var version int64
		if err := rows.Scan(&id, &version); err != nil {
			return nil, fmt.Errorf("lock hardware rows: %w", err)
		}
		versions[id] = version
	}
	return versions, rows.Err()
}
