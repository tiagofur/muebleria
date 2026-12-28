package storage_test

import (
	"context"
	"testing"
)

// #461: a function that runs with its owner's permissions must never resolve a
// name to an object that its caller created.
func TestDefinerFunctionsSearchTemporaryObjectsLast(t *testing.T) {
	fx := newRLSFixture(t)
	ctx := context.Background()

	var total int
	var unsafe []string
	if err := fx.admin.QueryRow(ctx, `
		SELECT count(*),
		       COALESCE(array_agg(p.oid::regprocedure::text) FILTER (WHERE NOT EXISTS (
		           SELECT 1 FROM unnest(p.proconfig) AS setting
		            WHERE setting ~ '^search_path=pg_catalog, .*pg_temp$')), '{}')
		  FROM pg_proc p
		 WHERE p.prosecdef AND p.pronamespace NOT IN ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)`).Scan(&total, &unsafe); err != nil {
		t.Fatal(err)
	}
	if total < 40 || len(unsafe) != 0 {
		t.Fatalf("of %d functions, these need SET search_path = pg_catalog, public, pg_temp: %v", total, unsafe)
	}

	// And it is what decides: the runtime role hides a table behind its own.
	conn, err := fx.store.Pool.Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Release()
	if _, err := conn.Exec(ctx, `CREATE TEMP TABLE schema_migrations AS SELECT -1 AS version`); err != nil {
		t.Fatal(err)
	}
	defer func() { _, _ = conn.Exec(ctx, `DROP TABLE pg_temp.schema_migrations`) }()
	var versions []int
	if err := conn.QueryRow(ctx, `SELECT applied_schema_versions()`).Scan(&versions); err != nil {
		t.Fatal(err)
	}
	if len(versions) < 200 {
		t.Fatalf("the function read the caller's table: %v", versions)
	}
}
