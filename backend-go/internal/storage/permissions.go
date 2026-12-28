package storage

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"sort"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tiagofur/muebles-backend/db"
)

// Contrato: los permisos del rol de la aplicación son los que dejan las
// migraciones, y nada más (#461). Un respaldo no los guarda: al restaurarlo,
// los permisos por defecto dan a granete_app acceso a tablas que las
// migraciones le quitaron.

// PermissionReport is what differs from the permissions the migrations leave.
type PermissionReport struct {
	// Revoke and Grant are the statements that remove the difference.
	Revoke []string
	Grant  []string
	// UnknownObjects exist only in this database and MissingObjects only in
	// the migrations. Neither is touched.
	UnknownObjects []string
	MissingObjects []string
}

// Clean reports whether the permissions match the migrations.
func (r PermissionReport) Clean() bool { return len(r.Revoke) == 0 && len(r.Grant) == 0 }

// permissionObjects lists every object of the public schema whose permissions
// the migrations manage, with its ACL. kind and target form the ON clause.
const permissionObjects = `
	SELECT CASE c.relkind WHEN 'S' THEN 'SEQUENCE' ELSE 'TABLE' END AS kind,
	       format('%I.%I', n.nspname, c.relname) AS target, '' AS col,
	       COALESCE(c.relacl, acldefault(CASE c.relkind WHEN 'S' THEN 's' ELSE 'r' END::"char", c.relowner)) AS acl
	FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
	WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','f','S')
	UNION ALL
	SELECT 'TABLE', format('%I.%I', n.nspname, c.relname), quote_ident(a.attname), a.attacl
	FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
	WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','f') AND a.attacl IS NOT NULL AND NOT a.attisdropped
	UNION ALL
	SELECT 'ROUTINE', format('%I.%I(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)), '',
	       COALESCE(p.proacl, acldefault('f', p.proowner))
	FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
	WHERE n.nspname = 'public'
	UNION ALL
	SELECT 'SCHEMA', quote_ident(n.nspname), '', COALESCE(n.nspacl, acldefault('n', n.nspowner))
	FROM pg_namespace n WHERE n.nspname = 'public'
	UNION ALL
	SELECT 'DEFAULT', CASE d.defaclobjtype WHEN 'r' THEN 'TABLES' WHEN 'S' THEN 'SEQUENCES' ELSE 'ROUTINES' END,
	       quote_ident(pg_get_userbyid(d.defaclrole)), d.defaclacl
	FROM pg_default_acl d JOIN pg_namespace n ON n.oid = d.defaclnamespace
	WHERE n.nspname = 'public' AND d.defaclobjtype IN ('r','S','f')`

// permission is one privilege of granete_app or PUBLIC. col is the column, or
// the creating role for a default privilege.
type permission struct{ kind, target, col, grantee, privilege string }

func (p permission) statement(verb, preposition string) string {
	switch {
	case p.kind == "DEFAULT":
		return fmt.Sprintf("ALTER DEFAULT PRIVILEGES FOR ROLE %s IN SCHEMA public %s %s ON %s %s %s",
			p.col, verb, p.privilege, p.target, preposition, p.grantee)
	case p.col != "":
		return fmt.Sprintf("%s %s (%s) ON %s %s %s %s", verb, p.privilege, p.col, p.kind, p.target, preposition, p.grantee)
	}
	return fmt.Sprintf("%s %s ON %s %s %s %s", verb, p.privilege, p.kind, p.target, preposition, p.grantee)
}

type permissionSet struct {
	objects map[string]bool
	granted map[permission]bool
}

type queryer interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

func readPermissions(ctx context.Context, q queryer) (permissionSet, error) {
	set := permissionSet{objects: map[string]bool{}, granted: map[permission]bool{}}
	rows, err := q.Query(ctx, `
		SELECT o.kind, o.target, o.col,
		       COALESCE(CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(r.rolname) END, ''),
		       COALESCE(x.privilege_type, '')
		FROM (`+permissionObjects+`) o
		LEFT JOIN LATERAL aclexplode(o.acl) x ON true
		LEFT JOIN pg_roles r ON r.oid = x.grantee`)
	if err != nil {
		return set, fmt.Errorf("read permissions: %w", err)
	}
	var p permission
	_, err = pgx.ForEachRow(rows, []any{&p.kind, &p.target, &p.col, &p.grantee, &p.privilege}, func() error {
		if p.kind != "DEFAULT" {
			set.objects[p.kind+" "+p.target] = true
		}
		// Any other role is the operator's own decision.
		if p.grantee == "PUBLIC" || p.grantee == "granete_app" {
			set.granted[p] = true
		}
		return nil
	})
	if err != nil {
		return set, fmt.Errorf("read permissions: %w", err)
	}
	return set, nil
}

func comparePermissions(want, got permissionSet) PermissionReport {
	var report PermissionReport
	shared := func(p permission) bool {
		object := p.kind + " " + p.target
		return p.kind == "DEFAULT" || want.objects[object] && got.objects[object]
	}
	for p := range got.granted {
		if shared(p) && !want.granted[p] {
			report.Revoke = append(report.Revoke, p.statement("REVOKE", "FROM"))
		}
	}
	for p := range want.granted {
		if shared(p) && !got.granted[p] {
			report.Grant = append(report.Grant, p.statement("GRANT", "TO"))
		}
	}
	for object := range got.objects {
		if !want.objects[object] {
			report.UnknownObjects = append(report.UnknownObjects, object)
		}
	}
	for object := range want.objects {
		if !got.objects[object] {
			report.MissingObjects = append(report.MissingObjects, object)
		}
	}
	for _, list := range [][]string{report.Revoke, report.Grant, report.UnknownObjects, report.MissingObjects} {
		sort.Strings(list)
	}
	return report
}

// RepairPermissions compares the permissions of granete_app and PUBLIC with
// the ones the migrations leave in a new temporary database, which it creates
// and drops. With apply it also runs the pending migrations and corrects the
// difference in one transaction. The report describes the state it found.
//
// It needs the migration role: one that can create databases. Even without
// apply, running the migrations in the temporary database resets the
// attributes of granete_app (000094), which belong to the whole server.
func (s *PostgresStore) RepairPermissions(ctx context.Context, apply bool) (PermissionReport, error) {
	if apply {
		if err := s.RunMigrations(ctx); err != nil {
			return PermissionReport{}, err
		}
	}
	if err := s.requireSameMigrations(ctx); err != nil {
		return PermissionReport{}, err
	}
	want, err := s.migratedPermissions(ctx)
	if err != nil {
		return PermissionReport{}, err
	}

	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return PermissionReport{}, fmt.Errorf("begin permission repair: %w", err)
	}
	defer tx.Rollback(ctx)
	got, err := readPermissions(ctx, tx)
	if err != nil {
		return PermissionReport{}, err
	}
	found := comparePermissions(want, got)
	if !apply || found.Clean() {
		return found, nil
	}
	// Revoking a privilege on a table also revokes it on its columns, so a
	// second pass can have column privileges to grant again.
	pending := found
	for pass := 0; pass < 3 && !pending.Clean(); pass++ {
		for _, statement := range append(append([]string{}, pending.Revoke...), pending.Grant...) {
			if _, err := tx.Exec(ctx, statement); err != nil {
				return PermissionReport{}, fmt.Errorf("%s: %w", statement, err)
			}
		}
		if got, err = readPermissions(ctx, tx); err != nil {
			return PermissionReport{}, err
		}
		pending = comparePermissions(want, got)
	}
	if !pending.Clean() {
		return PermissionReport{}, fmt.Errorf("permissions still differ after the repair: %v %v", pending.Revoke, pending.Grant)
	}
	if err := tx.Commit(ctx); err != nil {
		return PermissionReport{}, fmt.Errorf("commit permission repair: %w", err)
	}
	return found, nil
}

// requireSameMigrations rejects a database this build cannot judge.
func (s *PostgresStore) requireSameMigrations(ctx context.Context) error {
	migrations, err := db.EmbeddedMigrations()
	if err != nil {
		return fmt.Errorf("loading embedded migrations: %w", err)
	}
	applied, err := s.appliedVersions(ctx)
	if err != nil {
		return err
	}
	for _, m := range migrations {
		if !applied[m.Version] {
			return fmt.Errorf("the database lacks migration %05d_%s", m.Version, m.Name)
		}
		delete(applied, m.Version)
	}
	for version := range applied {
		return fmt.Errorf("the database has migration %05d, newer than this build", version)
	}
	return nil
}

// migratedPermissions reads the permissions from a database that only the
// migrations have touched.
func (s *PostgresStore) migratedPermissions(ctx context.Context) (_ permissionSet, err error) {
	suffix := make([]byte, 6)
	if _, err := rand.Read(suffix); err != nil {
		return permissionSet{}, err
	}
	config := s.Pool.Config()
	prefix := config.ConnConfig.Database
	if len(prefix) > 36 { // PostgreSQL truncates names at 63 bytes
		prefix = prefix[:36]
	}
	name := prefix + "_permissions_" + hex.EncodeToString(suffix)
	quoted := pgx.Identifier{name}.Sanitize()
	if _, err := s.db(ctx).Exec(ctx, `CREATE DATABASE `+quoted+` TEMPLATE template0`); err != nil {
		return permissionSet{}, fmt.Errorf("create the reference database: %w", err)
	}
	defer func() {
		// Not ctx: a cancelled repair must not leave the database behind.
		dropCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if _, dropErr := s.db(dropCtx).Exec(dropCtx, `DROP DATABASE `+quoted+` WITH (FORCE)`); dropErr != nil && err == nil {
			err = fmt.Errorf("drop the reference database %s: %w", name, dropErr)
		}
	}()

	config.ConnConfig.Database = name
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return permissionSet{}, fmt.Errorf("connect to the reference database: %w", err)
	}
	defer pool.Close()
	if err := (&PostgresStore{Pool: pool}).runMigrations(ctx, func(string, ...any) {}); err != nil {
		return permissionSet{}, fmt.Errorf("reference database: %w", err)
	}
	return readPermissions(ctx, pool)
}
