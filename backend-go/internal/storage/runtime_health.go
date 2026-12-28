package storage

import (
	"context"
	"fmt"
	"time"

	"github.com/tiagofur/muebles-backend/db"
)

// Contrato: lo que la disponibilidad del servidor consulta en la base (#461).
// La inspección de RLS vive en rls_readiness.go.

// Ping checks that a pooled connection answers.
func (s *PostgresStore) Ping(ctx context.Context) error { return s.Pool.Ping(ctx) }

// VerifySchemaVersion fails when the database lacks a migration this build
// needs. A newer database is accepted: that is a rolling deploy or a rollback
// of the server.
func (s *PostgresStore) VerifySchemaVersion(ctx context.Context) error {
	migrations, err := db.EmbeddedMigrations()
	if err != nil {
		return fmt.Errorf("loading embedded migrations: %w", err)
	}
	var versions []int
	if err := s.db(ctx).QueryRow(ctx, `SELECT applied_schema_versions()`).Scan(&versions); err != nil {
		return fmt.Errorf("read applied migrations: %w", err)
	}
	applied := make(map[int]bool, len(versions))
	for _, version := range versions {
		applied[version] = true
	}
	missing := []int{}
	for _, m := range migrations {
		if !applied[m.Version] {
			missing = append(missing, m.Version)
		}
	}
	if len(missing) != 0 {
		return fmt.Errorf("database lacks migrations %v", missing)
	}
	return nil
}

// EmailOutboxLag is how long the oldest due message has waited for a worker.
func (s *PostgresStore) EmailOutboxLag(ctx context.Context) (time.Duration, error) {
	var seconds int
	if err := s.db(ctx).QueryRow(ctx, `SELECT email_outbox_lag()`).Scan(&seconds); err != nil {
		return 0, fmt.Errorf("read email outbox lag: %w", err)
	}
	return time.Duration(seconds) * time.Second, nil
}

// FoundationCounts is how many organizations, memberships or invitations are in
// each status, over every workshop, for the private metrics.
func (s *PostgresStore) FoundationCounts(ctx context.Context, subject string) (map[string]float64, error) {
	rows, err := s.db(ctx).Query(ctx, `SELECT status, total FROM foundation_counts() WHERE subject = $1`, subject)
	if err != nil {
		return nil, fmt.Errorf("read foundation counts: %w", err)
	}
	defer rows.Close()
	counts := map[string]float64{}
	for rows.Next() {
		var status string
		var total int64
		if err := rows.Scan(&status, &total); err != nil {
			return nil, fmt.Errorf("read foundation counts: %w", err)
		}
		counts[status] = float64(total)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read foundation counts: %w", err)
	}
	return counts, nil
}

// VerifyRuntimePrivileges fails when the application role can do what the
// migrations took away from it, as after restoring a backup without its
// permissions. It asks for the most sensitive objects; `admin
// repair-permissions` compares them all.
func (s *PostgresStore) VerifyRuntimePrivileges(ctx context.Context) error {
	var excess []string
	if err := s.db(ctx).QueryRow(ctx, `
		SELECT COALESCE(array_agg(excess ORDER BY excess), '{}') FROM (
			SELECT privilege || ' ON ' || object AS excess
			FROM (VALUES
				('password_reset_tokens', 'SELECT'),
				('email_outbox', 'SELECT'),
				('schema_migrations', 'SELECT'),
				('security_audit_events', 'UPDATE'),
				('security_audit_events', 'DELETE')
			) AS denied(object, privilege)
			WHERE has_table_privilege('public.' || object, privilege)
			UNION ALL
			SELECT 'EXECUTE ON ' || proname
			FROM pg_proc
			WHERE pronamespace = 'public'::regnamespace
			  AND proname = 'app_revoke_auth_session_internal'
			  AND has_function_privilege(oid, 'EXECUTE')
		) AS found`).Scan(&excess); err != nil {
		return fmt.Errorf("read runtime privileges: %w", err)
	}
	if len(excess) != 0 {
		return fmt.Errorf("the application role has privileges the migrations revoke: %v; run admin repair-permissions", excess)
	}
	return nil
}
