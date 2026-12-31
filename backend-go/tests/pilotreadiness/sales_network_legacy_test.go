// The ways of working that the network replaced stay gone (#462): each one is
// looked for where it lived, in the router, the database or the source.

package pilotreadiness

import (
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
)

func TestNetworkLegacyPathsStayGone(t *testing.T) {
	t.Run("RemovedRoutes", func(t *testing.T) {
		for _, route := range []struct{ method, path string }{
			{http.MethodGet, "/api/admin/users"},
			{http.MethodPost, "/api/admin/users"},
			{http.MethodPost, "/api/admin/users/" + fx.a.admin.id + "/approve"},
			{http.MethodPut, "/api/admin/users/" + fx.a.admin.id + "/role"},
			{http.MethodPut, "/api/admin/users/" + fx.a.admin.id + "/active"},
			{http.MethodDelete, "/api/admin/users/" + fx.a.admin.id},
			{http.MethodGet, "/api/org/team"},
			{http.MethodPut, "/api/org/members/" + fx.a.admin.id + "/roles"},
			{http.MethodPut, "/api/org/members/" + fx.a.admin.id + "/active"},
			{http.MethodPost, "/api/auth/register"},
		} {
			for who, token := range map[string]string{"administrator": fx.a.admin.token, "platform": fx.platform.token} {
				if status, raw := fx.do(t, route.method, route.path, token, map[string]any{}); status != http.StatusNotFound && status != http.StatusMethodNotAllowed {
					t.Errorf("%s %s answers the %s again: %d %s", route.method, route.path, who, status, truncate(raw))
				}
			}
		}
	})

	// Which workshops work together is said by the relationship. The link to the
	// parent only records who created the store.
	t.Run("ParentLinkIsNotAnAuthority", func(t *testing.T) {
		known := []string{
			"command_create_organization", "command_transition_organization_status", // record it and lock the new store
			"guard_organization_relationship", // only the store just created starts related
			"store_catalog_costs_review",      // which costs were copied from the factory (#455)
			"store_catalog_recipes_review",    // the same for its recipes (#454)
		}
		for _, name := range networkNames(t, `
			SELECT DISTINCT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
			 WHERE n.nspname='public' AND p.prokind='f' AND pg_get_functiondef(p.oid) ILIKE '%parent_organization_id%' ORDER BY 1`) {
			if !slices.Contains(known, name) {
				t.Errorf("the function %s decides with the parent link", name)
			}
		}
		if policies := networkNames(t, `SELECT tablename || '.' || policyname FROM pg_policies
			 WHERE schemaname='public' AND COALESCE(qual, '') || COALESCE(with_check, '') ILIKE '%parent_organization_id%' ORDER BY 1`); len(policies) != 0 {
			t.Errorf("policies decide with the parent link: %v", policies)
		}
	})

	// VerifyRLSReadiness checks every table of the inventory but the ones that
	// it calls global: one with the data of a workshop cannot hide there.
	t.Run("EveryWorkshopTableHasItsPolicy", func(t *testing.T) {
		if err := fx.store.VerifyRLSReadiness(t.Context()); err != nil {
			t.Fatal(err)
		}
		known := []string{
			"auth_sessions", // of a person, with its own policy
			"email_outbox",  // the role of the application has no access to the table
			"organizations", // who each workshop is; the role of the application cannot write it
		}
		if tables := networkNames(t, `
			SELECT DISTINCT c.relname FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid
			  LEFT JOIN rls_policy_inventory i ON i.table_name=c.relname
			 WHERE k.contype='f' AND k.confrelid='public.organizations'::regclass
			   AND (i.table_name IS NULL OR i.classification='platform-global' OR NOT c.relrowsecurity OR NOT c.relforcerowsecurity) ORDER BY 1`); !slices.Equal(tables, known) {
			t.Errorf("tables of a workshop without a policy of its own: %v want %v", tables, known)
		}
		if open := networkNames(t, `SELECT DISTINCT table_name::text || ' ' || privilege_type FROM information_schema.role_table_grants
			 WHERE grantee='granete_app' AND (table_name='email_outbox' OR (table_name='organizations' AND privilege_type<>'SELECT')) ORDER BY 1`); len(open) != 0 {
			t.Errorf("the role of the application can do more: %v", open)
		}
	})

	t.Run("Source", func(t *testing.T) {
		for _, rule := range []struct {
			what, pattern string
			roots         []string
			allowed       int
		}{
			{"approving a user into the initial organization", `ApproveUser\b`, []string{"internal", "cmd"}, 0},
			{"the old routes of the team", `/admin/users|/org/team['"` + "`" + `]|/org/members/`, []string{"internal/api", "../apps", "../packages"}, 0},
			{"the session in the address of a file", `/media/[^'"` + "`" + `\s]*\?token=`, []string{"internal", "../apps", "../packages"}, 0},
			// Only a refused login may go on when its record fails.
			{"a command that goes on without its record", `\bs\.audit\(`, []string{"internal/api"}, 2},
		} {
			found := networkSource(t, rule.roots, regexp.MustCompile(rule.pattern))
			if len(found) != rule.allowed {
				t.Errorf("%s: found %d want %d: %v", rule.what, len(found), rule.allowed, found)
			}
		}
	})
}

func networkNames(t *testing.T, sql string) (names []string) {
	t.Helper()
	rows, err := fx.pool.Query(t.Context(), sql)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			t.Fatal(err)
		}
		names = append(names, name)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return names
}

// networkSource finds a pattern in what is shipped: no tests, generated code or
// dependencies.
func networkSource(t *testing.T, roots []string, pattern *regexp.Regexp) (found []string) {
	t.Helper()
	files := 0
	for _, root := range roots {
		base := filepath.Join("..", "..", root)
		err := filepath.WalkDir(base, func(path string, entry fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if entry.IsDir() {
				if slices.Contains([]string{"node_modules", "dist", "generated", "tests", "test", "testdata"}, entry.Name()) {
					return filepath.SkipDir
				}
				return nil
			}
			name := entry.Name()
			if !slices.Contains([]string{".go", ".ts", ".tsx", ".rb"}, filepath.Ext(name)) || strings.Contains(name, "_test.") || strings.Contains(name, ".test.") || strings.Contains(name, ".spec.") {
				return nil
			}
			raw, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			files++
			for i, line := range strings.Split(string(raw), "\n") {
				if pattern.MatchString(line) && !strings.HasPrefix(strings.TrimSpace(line), "//") {
					found = append(found, filepath.ToSlash(path)+":"+strconv.Itoa(i+1))
				}
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	if files == 0 {
		t.Fatalf("nothing to read in %v", roots)
	}
	return found
}
