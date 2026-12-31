package storage

import (
	"context"
	"fmt"
	"time"

	"github.com/tiagofur/muebles-backend/db"
	"github.com/tiagofur/muebles-backend/internal/metrics"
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
	return s.statusTotals(ctx, "foundation", `SELECT status, total FROM foundation_counts() WHERE subject = $1`, subject)
}

func (s *PostgresStore) statusTotals(ctx context.Context, what, query, subject string) (map[string]float64, error) {
	rows, err := s.db(ctx).Query(ctx, query, subject)
	if err != nil {
		return nil, fmt.Errorf("read %s counts: %w", what, err)
	}
	defer rows.Close()
	counts := map[string]float64{}
	for rows.Next() {
		var status string
		var total int64
		if err := rows.Scan(&status, &total); err != nil {
			return nil, fmt.Errorf("read %s counts: %w", what, err)
		}
		counts[status] = float64(total)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read %s counts: %w", what, err)
	}
	return counts, nil
}

// NetworkCounts is how many relationships, catalog subscriptions, store quotes
// and orders between workshops are in each status, over every workshop, for
// the private metrics (#1918). The subject "oldest_order_wait" gives seconds.
func (s *PostgresStore) NetworkCounts(ctx context.Context, subject string) (map[string]float64, error) {
	return s.statusTotals(ctx, "network", `SELECT status, total FROM network_counts($1)`, subject)
}

// InvitationAcceptanceTimes is how long the accepted invitations took since
// they were first sent, over every workshop.
func (s *PostgresStore) InvitationAcceptanceTimes(ctx context.Context, limits []float64) (metrics.Distribution, error) {
	var within []int64
	var total int64
	var out metrics.Distribution
	if err := s.db(ctx).QueryRow(ctx, `SELECT within, total, seconds FROM invitation_acceptance_times($1)`, limits).Scan(&within, &total, &out.Seconds); err != nil {
		return metrics.Distribution{}, fmt.Errorf("read invitation acceptance times: %w", err)
	}
	out.Count = uint64(total)
	for _, n := range within {
		out.Within = append(out.Within, uint64(n))
	}
	return out, nil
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
