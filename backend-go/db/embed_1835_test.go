package db

import (
	"strings"
	"testing"
	"testing/fstest"
)

// #1835 M17: two files with one version must fail loudly, not let the
// runner apply one and skip the other forever on an existing database.
func TestMigrationsFrom_RejectsDuplicateVersions(t *testing.T) {
	fsys := fstest.MapFS{
		"migration/000001_init.up.sql":         {Data: []byte("SELECT 1;")},
		"migration/000002_add_orders.up.sql":   {Data: []byte("SELECT 2;")},
		"migration/000002_add_invoices.up.sql": {Data: []byte("SELECT 3;")},
	}
	_, err := migrationsFrom(fsys, "migration")
	if err == nil || !strings.Contains(err.Error(), "duplicate migration version 00002") {
		t.Fatalf("err = %v, want a duplicate version error", err)
	}
}

func TestEmbeddedMigrations_HaveUniqueVersions(t *testing.T) {
	migrations, err := EmbeddedMigrations()
	if err != nil {
		t.Fatal(err)
	}
	if len(migrations) == 0 {
		t.Fatal("no embedded migrations")
	}
}
