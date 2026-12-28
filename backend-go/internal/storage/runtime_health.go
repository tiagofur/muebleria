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
