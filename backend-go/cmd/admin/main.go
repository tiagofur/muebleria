// Command admin provisions and rotates the admin user account.
//
// The HTTP server no longer creates an admin at boot (the old seed with a
// hardcoded password was removed — see GitHub issue #2). Use this CLI instead:
//
//	go run ./cmd/admin create         --email <email> [--name <name>]
//	go run ./cmd/admin reset-password --email <email>
//
// The password is prompted interactively without echo. For non-interactive use
// (e.g. CI), set ADMIN_PASSWORD in the environment.
package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"syscall"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tiagofur/muebles-backend/internal/application"
	"github.com/tiagofur/muebles-backend/internal/auth"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
	"golang.org/x/term"
)

func main() {
	log.SetFlags(0)

	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}

	switch os.Args[1] {
	case "create":
		runCreate(os.Args[2:])
	case "reset-password":
		runResetPassword(os.Args[2:])
	case "set-license":
		runSetLicense(os.Args[2:])
	case "create-platform-admin":
		runCreatePlatformAdmin(os.Args[2:])
	case "grant-membership":
		runGrantMembership(os.Args[2:])
	case "create-org":
		runCreateOrg(os.Args[2:])
	case "migrate-opening-grips":
		runMigrateOpeningGrips(os.Args[2:])
	case "migrate-hardware-kit-links":
		runMigrateHardwareKitLinks(os.Args[2:])
	case "seed":
		runSeed(os.Args[2:])
	case "clean-media":
		runCleanMedia(os.Args[2:])
	case "clean-demo-data":
		runCleanDemoData(os.Args[2:])
	case "test-alert":
		runTestAlert(os.Args[2:])
	case "repair-permissions":
		runRepairPermissions(os.Args[2:])
	case "-h", "--help", "help":
		usage()
	default:
		fmt.Fprintf(os.Stderr, "unknown subcommand %q\n\n", os.Args[1])
		usage()
		os.Exit(2)
	}
}

func usage() {
	fmt.Fprint(os.Stderr, `Usage:
  admin create         --email <email> [--name <name>]
  admin reset-password --email <email>
  admin set-license    --org <slug> [--plan <trial|pro|none>]   (licencia por taller)
  admin create-platform-admin --email <email>
  admin grant-membership --email <email> [--org <slug>] --role <rol>
  admin create-org --name <nombre> --slug <slug> [--type factory|store|dealer]
                   --admin-email <email> --idempotency-key <key> [--license trial|pro|none]
  admin seed [--org <slug>]
  admin clean-media [--apply]
  admin clean-demo-data [--apply] [--org <slug>]   (borra el catálogo demo del seed)
  admin repair-permissions [--apply]   (permisos del rol de la aplicación; dry-run por defecto)
  admin test-alert   (envía una alerta de prueba a ALERT_EMAILS)
  admin migrate-opening-grips --org <uuid> [--mapping <archivo>] [--apply] [--report <archivo>]
                   (migra jaladera-gola-* al modelo de grip; dry-run por defecto)
  admin migrate-hardware-kit-links --org <uuid> [--apply] [--report <archivo>]
                   (vincula partes de kits previos a 00171 por sufijo del asistente; dry-run por defecto)

Environment:
  MIGRATION_DATABASE_URL  Required explicit Postgres URL for every admin command.
                          No DATABASE_URL or local database fallback.
                          With GRANETE_TEST_DATABASE=1, only isolated test targets are allowed.
  ADMIN_PASSWORD  If set, used instead of the interactive prompt.
  MEDIA_DIR       Catalog image directory (defaults to ~/.muebles-media).

clean-media scans material_boards.image_url, material_boards.preview_texture_url,
hardwares.image_url and modules.image_url, and reports any URL whose file is
missing from its organization's partition, MEDIA_DIR/<organizationId>/<file>. Pass --apply to set those columns to '' so the catalog shows
"Sin foto" instead of a broken <img>. Default is dry-run (no DB changes).

repair-permissions compares the database permissions of the application role
(granete_app) with the ones the migrations leave, and prints the difference. A
restored backup loses them; scripts/restore.sh runs it. It creates and drops a
temporary database. Pass --apply to run pending migrations and correct them.

clean-demo-data removes the demo/plantilla rows planted by 'admin seed'
(catalogo TAB-*/HER-*/MOD-*/COM-*/CAN-*/EST-*, option groups, clientes
"Cliente Plantilla"/"Cliente Demo", obra "Demo plantilla", template
"Cocina estándar 3 m"). Default is dry-run; pass --apply to delete. Rows
referenced by REAL data (obras, plantillas o módulos del usuario) are kept
and reported. --org limits to one organization (default: every org).
`)
}

func runCreate(args []string) {
	fs := flag.NewFlagSet("create", flag.ExitOnError)
	email := fs.String("email", "", "admin email (required)")
	name := fs.String("name", "Administrator", "admin display name")
	_ = fs.Parse(args)

	if err := validateEmail(*email); err != nil {
		fatal(err)
	}

	password, err := readPassword("Admin password")
	if err != nil {
		fatal(err)
	}
	if err := auth.ValidatePassword(password); err != nil {
		fatal(err)
	}

	store, closeStore, err := openStore()
	if err != nil {
		fatal(err)
	}
	defer closeStore()

	ctx := context.Background()

	// Idempotent: if the user already exists (any active state), just make sure
	// the admin membership and the initial org's license are in place
	// (licensing is per organization — ADR-0005 §3).
	if existing, err := store.GetUserByEmailAnyState(ctx, *email); err == nil && existing != nil {
		log.Printf("User %q already exists (active=%v); ensuring membership...", *email, existing.AccountStatus)
		if err := store.EnsureMembership(ctx, storage.InitialOrganizationID, existing.ID, []domain.UserRole{domain.RoleAdmin}); err != nil {
			fatal(fmt.Errorf("ensuring admin membership: %w", err))
		}
		ensureInitialOrgLicense(ctx, store)
		return
	} else if err != nil && !strings.Contains(err.Error(), "not found") {
		fatal(fmt.Errorf("checking existing user: %w", err))
	}

	hash, err := auth.HashPassword(password)
	if err != nil {
		fatal(fmt.Errorf("hashing password: %w", err))
	}

	u := &domain.User{
		Email:         *email,
		PasswordHash:  hash,
		Name:          *name,
		AccountStatus: domain.AccountStatusActive,
	}
	if err := store.CreateUser(ctx, u); err != nil {
		fatal(fmt.Errorf("creating admin user: %w", err))
	}

	// The login contract requires a membership (ADR-0004): grant admin of the
	// initial organization so the new admin can actually sign in.
	if err := store.EnsureMembership(ctx, storage.InitialOrganizationID, u.ID, []domain.UserRole{domain.RoleAdmin}); err != nil {
		fatal(fmt.Errorf("granting admin membership: %w", err))
	}
	ensureInitialOrgLicense(ctx, store)

	log.Printf("Admin user created: %s", *email)
}

// ensureInitialOrgLicense gives the initial organization a working trial
// license when it has none — licensing lives on the organization (ADR-0005
// §3); there is no per-user license to set anymore.
func ensureInitialOrgLicense(ctx context.Context, store *storage.PostgresStore) {
	org, err := store.GetOrganizationByID(ctx, storage.InitialOrganizationID)
	if err != nil || org == nil {
		return
	}
	if org.LicensePlan != "" && org.LicensePlan != domain.LicensePlanNone {
		return
	}
	org.LicensePlan = domain.LicensePlanTrial
	if err := store.UpdateOrganization(ctx, org); err != nil {
		log.Printf("warning: could not set trial license on the initial org: %v", err)
	}
}

// runCreatePlatformAdmin flips the platform staff flag on an existing user
// (ADR-0004 §5): console access + audited support sessions, never business
// data by default.
func runCreatePlatformAdmin(args []string) {
	fs := flag.NewFlagSet("create-platform-admin", flag.ExitOnError)
	email := fs.String("email", "", "user email (required)")
	_ = fs.Parse(args)

	if err := validateEmail(*email); err != nil {
		fatal(err)
	}

	store, closeStore, err := openStore()
	if err != nil {
		fatal(err)
	}
	defer closeStore()

	ctx := context.Background()
	u, err := store.GetUserByEmailAnyState(ctx, *email)
	if err != nil {
		fatal(fmt.Errorf("locating user: %w", err))
	}
	if err := store.SetPlatformAdmin(ctx, u.ID, true); err != nil {
		fatal(fmt.Errorf("setting platform_admin: %w", err))
	}
	if err := store.InsertSecurityAuditEvent(ctx, storage.SecurityAuditEvent{
		EventType:    "platform_admin_granted",
		TargetUserID: u.ID,
		Details:      map[string]interface{}{"source": "cmd/admin"},
	}); err != nil {
		fatal(fmt.Errorf("auditing platform_admin grant: %w", err))
	}
	log.Printf("User %s is now platform admin", *email)
}

// runGrantMembership assigns (or ensures) a membership with one role in an
// existing organization (default: the initial one, slug "inicial").
func runGrantMembership(args []string) {
	fs := flag.NewFlagSet("grant-membership", flag.ExitOnError)
	email := fs.String("email", "", "user email (required)")
	orgSlug := fs.String("org", "inicial", "organization slug")
	role := fs.String("role", "", "canonical role (required)")
	_ = fs.Parse(args)

	if err := validateEmail(*email); err != nil {
		fatal(err)
	}
	if !domain.IsValidUserRole(domain.UserRole(*role)) {
		fatal(fmt.Errorf("invalid role %q (canonical: admin,user,vendedor,gerente_ventas,gerente_produccion,ingeniero,produccion,almacen)", *role))
	}

	store, closeStore, err := openStore()
	if err != nil {
		fatal(err)
	}
	defer closeStore()

	ctx := context.Background()
	u, err := store.GetUserByEmailAnyState(ctx, *email)
	if err != nil {
		fatal(fmt.Errorf("locating user: %w", err))
	}
	org, err := store.GetOrganizationBySlug(ctx, *orgSlug)
	if err != nil {
		fatal(fmt.Errorf("locating organization %q: %w", *orgSlug, err))
	}
	if err := store.EnsureMembership(ctx, org.ID, u.ID, []domain.UserRole{domain.UserRole(*role)}); err != nil {
		fatal(fmt.Errorf("granting membership: %w", err))
	}
	if err := store.InsertSecurityAuditEvent(ctx, storage.SecurityAuditEvent{
		EventType:      "membership_granted",
		TargetUserID:   u.ID,
		OrganizationID: org.ID,
		Details:        map[string]interface{}{"roles": []string{*role}, "source": "cmd/admin"},
	}); err != nil {
		fatal(fmt.Errorf("auditing membership grant: %w", err))
	}
	log.Printf("Membership granted: %s → %s [%s]", *email, org.Name, *role)
}

func runSetLicense(args []string) {
	fs := flag.NewFlagSet("set-license", flag.ExitOnError)
	orgSlug := fs.String("org", "inicial", "organization slug (defaults to the initial org)")
	plan := fs.String("plan", string(domain.LicensePlanTrial), "license plan (trial|pro|none)")
	_ = fs.Parse(args)

	if !domain.IsValidLicensePlan(domain.LicensePlan(*plan)) {
		fatal(fmt.Errorf("invalid plan %q (trial|pro|none)", *plan))
	}

	store, closeStore, err := openStore()
	if err != nil {
		fatal(err)
	}
	defer closeStore()

	ctx := context.Background()
	org, err := store.GetOrganizationBySlug(ctx, *orgSlug)
	if err != nil || org == nil {
		fatal(fmt.Errorf("organization %q not found", *orgSlug))
	}
	org.LicensePlan = domain.LicensePlan(*plan)
	if err := store.UpdateOrganization(ctx, org); err != nil {
		fatal(fmt.Errorf("updating license: %w", err))
	}

	log.Printf("License of %q set to %q", org.Name, *plan)
}

func runResetPassword(args []string) {
	fs := flag.NewFlagSet("reset-password", flag.ExitOnError)
	email := fs.String("email", "", "admin email (required)")
	_ = fs.Parse(args)

	if err := validateEmail(*email); err != nil {
		fatal(err)
	}

	password, err := readPassword("New password")
	if err != nil {
		fatal(err)
	}
	if err := auth.ValidatePassword(password); err != nil {
		fatal(err)
	}

	store, closeStore, err := openStore()
	if err != nil {
		fatal(err)
	}
	defer closeStore()

	ctx := context.Background()

	u, err := store.GetUserByEmailAnyState(ctx, *email)
	if err != nil {
		fatal(fmt.Errorf("locating user: %w", err))
	}

	hash, err := auth.HashPassword(password)
	if err != nil {
		fatal(fmt.Errorf("hashing password: %w", err))
	}

	if err := store.UpdateUserPassword(ctx, u.ID, hash); err != nil {
		fatal(fmt.Errorf("updating password: %w", err))
	}

	log.Printf("Password updated for %s", *email)
}

func explicitAdminDatabaseURL() (string, error) {
	dsn := os.Getenv("MIGRATION_DATABASE_URL")
	if strings.TrimSpace(dsn) == "" {
		return "", errors.New("MIGRATION_DATABASE_URL is required; no implicit admin database target is available")
	}

	// pgx accepts DSN forms with implicit host/database defaults. Admin commands
	// must instead name the target in a complete URL before opening any pool.
	u, err := url.Parse(dsn)
	if err != nil || (u.Scheme != "postgres" && u.Scheme != "postgresql") || u.Hostname() == "" || strings.TrimSpace(strings.TrimPrefix(u.Path, "/")) == "" {
		return "", errors.New("MIGRATION_DATABASE_URL must be an explicit postgres URL with host and database")
	}
	// libpq-style query options can override the URL's visible target. Keep
	// host, port and database authority in one place so the guard checks the
	// same destination that pgx will use.
	for key := range u.Query() {
		switch strings.ToLower(key) {
		case "host", "hostaddr", "port", "dbname", "database", "service", "servicefile":
			return "", errors.New("MIGRATION_DATABASE_URL must not override its host or database in query parameters")
		}
	}
	if _, err := pgxpool.ParseConfig(dsn); err != nil {
		return "", errors.New("MIGRATION_DATABASE_URL is not a valid postgres connection URL")
	}
	if os.Getenv("GRANETE_TEST_DATABASE") == "1" {
		if err := storage.ValidateTestAdminDatabaseURL(dsn); err != nil {
			return "", errors.New("MIGRATION_DATABASE_URL was rejected by the test database isolation guard")
		}
	}
	return dsn, nil
}

// The optional connector is a DB-free test seam for the actual openStore
// boundary. Production always uses NewPostgresStore after URL validation.
func openStore(connectors ...func(string) (*storage.PostgresStore, error)) (*storage.PostgresStore, func(), error) {
	dsn, err := explicitAdminDatabaseURL()
	if err != nil {
		return nil, nil, err
	}
	connect := storage.NewPostgresStore
	if len(connectors) > 0 {
		connect = connectors[0]
	}
	store, err := connect(dsn)
	if err != nil {
		// A driver error may contain the URL or credentials. Do not propagate it
		// into CLI stderr; the caller can inspect its own protected DB logs.
		return nil, nil, errors.New("admin database connection failed for MIGRATION_DATABASE_URL")
	}
	return store, func() { store.Close() }, nil
}

func readPassword(label string) (string, error) {
	if env, ok := os.LookupEnv("ADMIN_PASSWORD"); ok {
		if strings.TrimSpace(env) == "" {
			return "", errors.New("ADMIN_PASSWORD is set but empty")
		}
		return env, nil
	}

	fmt.Fprintf(os.Stderr, "%s: ", label)
	bytes, err := term.ReadPassword(int(syscall.Stdin))
	fmt.Fprintln(os.Stderr)
	if err != nil {
		return "", fmt.Errorf("reading password: %w", err)
	}
	if len(bytes) == 0 {
		return "", errors.New("password is empty")
	}
	return string(bytes), nil
}

func validateEmail(email string) error {
	if strings.TrimSpace(email) == "" {
		return errors.New("--email is required")
	}
	if !strings.Contains(email, "@") {
		return fmt.Errorf("invalid email %q", email)
	}
	return nil
}

func fatal(err error) {
	fmt.Fprintf(os.Stderr, "admin: %v\n", err)
	os.Exit(1)
}

// runSeed planta el catálogo demo en UNA organización (F181: antes hacía
// TRUNCATE global de todas las orgs y backfilleaba owners cruzando orgs —
// un footgun destructivo). Respetar a SeedCatalog: si la org ya tiene
// tableros no duplica nada. Para "resetear" el demo usá clean-demo-data.
func runSeed(args []string) {
	fs := flag.NewFlagSet("seed", flag.ExitOnError)
	orgSlug := fs.String("org", "inicial", "organization slug to seed (defaults to the initial org)")
	_ = fs.Parse(args)

	store, closeStore, err := openStore()
	if err != nil {
		fatal(err)
	}
	defer closeStore()

	ctx := context.Background()
	org, err := store.GetOrganizationBySlug(ctx, *orgSlug)
	if err != nil || org == nil {
		fatal(fmt.Errorf("organization %q not found", *orgSlug))
	}
	scoped := storage.WithOrgCtx(ctx, org.ID)

	log.Printf("Seeding demo data into %q...", org.Slug)
	if err := store.SeedCatalog(scoped); err != nil {
		fatal(fmt.Errorf("seeding catalog: %w", err))
	}

	// Backfill owner_user_id de los rows demo SIN tocar otras organizaciones
	// (admins = miembros activos con rol admin en la org sembrada). #1833 M12:
	// sólo la obra y los clientes que creó el seed (por su id sembrado). Una
	// obra o cliente real sin dueño no se le asigna al primer admin a ciegas.
	backfillProjectQuery := `
		UPDATE projects
		SET owner_user_id = (
			SELECT u.id FROM users u
			JOIN memberships m ON m.user_id = u.id AND m.status = 'active' AND m.organization_id = $1 AND 'admin' = ANY(m.roles)
			WHERE u.account_status = 'active'
			ORDER BY u.created_at ASC
			LIMIT 1
		)
		WHERE owner_user_id IS NULL AND organization_id = $1 AND id::text = ANY($2);
	`
	backfillCustomerQuery := `
		UPDATE customers
		SET owner_user_id = (
			SELECT u.id FROM users u
			JOIN memberships m ON m.user_id = u.id AND m.status = 'active' AND m.organization_id = $1 AND 'admin' = ANY(m.roles)
			WHERE u.account_status = 'active'
			ORDER BY u.created_at ASC
			LIMIT 1
		)
		WHERE owner_user_id IS NULL AND organization_id = $1 AND id::text = ANY($2);
	`

	if _, err := store.Pool.Exec(scoped, backfillProjectQuery, org.ID, storage.DemoSeedProjectIDs(org.ID)); err != nil {
		fatal(fmt.Errorf("backfilling project owner: %w", err))
	}
	if _, err := store.Pool.Exec(scoped, backfillCustomerQuery, org.ID, storage.DemoSeedCustomerIDs(org.ID)); err != nil {
		fatal(fmt.Errorf("backfilling customer owner: %w", err))
	}

	log.Printf("✓ %q seeded (idempotente: si ya había catálogo, no se duplicó).", org.Slug)
}

// runCleanMedia scans catalog image_url / preview_texture_url columns for URLs
// whose underlying file no longer exists on disk (typical after losing the
// media directory: git clean, re-clone, machine change). Without --apply it
// only reports; with --apply it sets the dangling column to ”.
//
// This is the recovery path for the historical "se pierden las imágenes"
// symptom: the file is gone but the DB row still references it, so the catalog
// shows a broken <img>. Cleaning the URL makes the UI show "Sin foto".
func runCleanMedia(args []string) {
	fs := flag.NewFlagSet("clean-media", flag.ExitOnError)
	apply := fs.Bool("apply", false, "set dangling image_url/preview_texture_url columns to '' (default: dry-run)")
	_ = fs.Parse(args)

	mediaDir := resolveMediaDir()

	store, closeStore, err := openStore()
	if err != nil {
		fatal(err)
	}
	defer closeStore()

	ctx := context.Background()

	// (table, column) pairs that hold catalog media URLs. Each is scanned and,
	// when --apply is set, updated independently so a failure on one column
	// does not block the others.
	targets := []struct {
		table, column string
	}{
		{"material_boards", "image_url"},
		{"material_boards", "preview_texture_url"},
		{"hardwares", "image_url"},
		{"modules", "image_url"},
	}

	totalDangling := 0
	totalCleared := 0
	for _, t := range targets {
		// organization_id selects the partition the file lives in (ADR-0004):
		// MEDIA_DIR/<orgId>/<name>. Checking MEDIA_DIR/<name> took every
		// healthy image for missing (#1835 A7).
		query := fmt.Sprintf("SELECT id, organization_id::text, %s FROM %s WHERE %s <> '' AND %s IS NOT NULL", t.column, t.table, t.column, t.column)
		rows, err := store.Pool.Query(ctx, query)
		if err != nil {
			fatal(fmt.Errorf("scanning %s.%s: %w", t.table, t.column, err))
		}
		var scanned []catalogMediaRef
		for rows.Next() {
			ref := catalogMediaRef{Table: t.table, Column: t.column}
			if err := rows.Scan(&ref.ID, &ref.OrganizationID, &ref.URL); err != nil {
				rows.Close()
				fatal(fmt.Errorf("scanning row in %s.%s: %w", t.table, t.column, err))
			}
			scanned = append(scanned, ref)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			fatal(fmt.Errorf("iterating %s.%s: %w", t.table, t.column, err))
		}

		found := danglingCatalogMedia(mediaDir, scanned)
		if len(found) == 0 {
			continue
		}
		totalDangling += len(found)
		for _, d := range found {
			log.Printf("  • %s.%s org=%s id=%s url=%s", d.Table, d.Column, d.OrganizationID, d.ID, d.URL)
		}

		if !*apply {
			continue
		}
		// Clear each dangling row individually, pinned to its organization.
		for _, d := range found {
			upd := fmt.Sprintf("UPDATE %s SET %s = '' WHERE id = $1 AND organization_id = $2::uuid AND %s = $3", t.table, t.column, t.column)
			if _, err := store.Pool.Exec(ctx, upd, d.ID, d.OrganizationID, d.URL); err != nil {
				log.Printf("  ! failed to clear %s.%s id=%s: %v", t.table, t.column, d.ID, err)
				continue
			}
			totalCleared++
		}
	}

	if totalDangling == 0 {
		log.Printf("No dangling media URLs in %s.", mediaDir)
		return
	}
	if *apply {
		log.Printf("✓ Cleared %d/%d dangling URLs in DB. (mediaDir=%s)", totalCleared, totalDangling, mediaDir)
	} else {
		log.Printf("Found %d dangling URL(s) in DB. Re-run with --apply to clear them. (mediaDir=%s)", totalDangling, mediaDir)
	}
}

// catalogMediaRef is one catalog column that references a media file.
type catalogMediaRef struct {
	Table, Column, ID, OrganizationID, URL string
}

// danglingCatalogMedia returns the refs whose file is missing from their own
// organization's partition, MEDIA_DIR/<orgId>/<name> — the only place the
// server serves it from. External URLs, refs without an organization and
// files that cannot be stat'ed for another reason are left alone.
func danglingCatalogMedia(mediaDir string, refs []catalogMediaRef) []catalogMediaRef {
	var out []catalogMediaRef
	for _, ref := range refs {
		name := mediaFilenameFromURL(ref.URL)
		org := strings.TrimSpace(ref.OrganizationID)
		if name == "" || org == "" || strings.ContainsAny(org, "/\\") || strings.Contains(org, "..") {
			continue
		}
		_, err := os.Stat(filepath.Join(mediaDir, org, name))
		if err == nil {
			continue // file exists, healthy
		}
		if !os.IsNotExist(err) {
			log.Printf("  ! %s.%s id=%s: stat error: %v", ref.Table, ref.Column, ref.ID, err)
			continue
		}
		out = append(out, ref)
	}
	return out
}

// resolveMediaDir mirrors the server's MediaDir resolution (env override or
// default ~/.muebles-media). Kept here rather than imported from internal/api
// so the admin CLI does not pull the HTTP layer.
func resolveMediaDir() string {
	if v := strings.TrimSpace(os.Getenv("MEDIA_DIR")); v != "" {
		return v
	}
	home, err := os.UserHomeDir()
	if err != nil {
		fatal(fmt.Errorf("resolving home dir for media store: %w", err))
	}
	return filepath.Join(home, ".muebles-media")
}

// mediaFilenameFromURL extracts the on-disk filename from a stored media URL.
// Mirrors internal/api.mediaFilenameFromURL so the admin CLI stays decoupled
// from the HTTP package. Returns "" for anything that is not a catalog media
// URL or that looks like a path-escape attempt.
func mediaFilenameFromURL(raw string) string {
	if raw == "" {
		return ""
	}
	url := strings.TrimSpace(raw)
	const prefix = "/api/media/"
	idx := strings.Index(url, prefix)
	if idx < 0 {
		return ""
	}
	name := url[idx+len(prefix):]
	if i := strings.Index(name, "?"); i >= 0 {
		name = name[:i]
	}
	name = strings.TrimSpace(name)
	if name == "" || strings.Contains(name, "..") || strings.ContainsAny(name, "/\\") {
		return ""
	}
	return name
}

// slugPattern matches the URL-safe slug enforced by the organizations table.
var slugPattern = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{1,62}[a-z0-9])?$`)
var cliIdempotencyKeyPattern = regexp.MustCompile(`^[A-Za-z0-9._:-]{16,128}$`)

type cliOrganizationStore interface {
	application.OrganizationStore
	cliReceiptStore
}

type cliReceiptStore interface {
	ExecuteIdempotent(context.Context, storage.IdempotencyRequest, func(context.Context) (storage.IdempotencyResponse, error)) (storage.IdempotencyResponse, bool, error)
	InsertSecurityAuditEvent(context.Context, storage.SecurityAuditEvent) error
}

func provisionOrganizationIdempotently(ctx context.Context, store cliOrganizationStore, command application.ProvisionOrganizationCommand, key string) (*application.ProvisionOrganizationResult, bool, error) {
	return provisionOrganizationWithReceipt(ctx, store, command, key, func(txCtx context.Context, command application.ProvisionOrganizationCommand) (*application.ProvisionOrganizationResult, error) {
		return application.NewOrganizationService(store).ProvisionOrganization(txCtx, command)
	})
}

func provisionOrganizationWithReceipt(ctx context.Context, store cliReceiptStore, command application.ProvisionOrganizationCommand, key string, provision func(context.Context, application.ProvisionOrganizationCommand) (*application.ProvisionOrganizationResult, error)) (*application.ProvisionOrganizationResult, bool, error) {
	if !cliIdempotencyKeyPattern.MatchString(key) {
		return nil, false, errors.New("invalid idempotency key")
	}
	scopeOrganizationID := ""
	if command.ParentOrganizationID != nil {
		scopeOrganizationID = *command.ParentOrganizationID
	}
	scopeDigest := sha256.Sum256([]byte(command.ActorUserID + "\x00" + scopeOrganizationID + "\x00admin.create-org\x00" + key))
	command.RequestID = "cli-org-" + hex.EncodeToString(scopeDigest[:12])
	canonicalCommand, err := json.Marshal(command)
	if err != nil {
		return nil, false, err
	}
	fingerprint := sha256.Sum256(canonicalCommand)
	target := sha256.Sum256([]byte(strings.ToLower(strings.TrimSpace(command.Slug))))
	request := storage.IdempotencyRequest{
		ScopeKey: hex.EncodeToString(scopeDigest[:]), Fingerprint: hex.EncodeToString(fingerprint[:]),
		ActorUserID: command.ActorUserID, OrganizationID: scopeOrganizationID,
	}
	request.AfterRollback = func(auditCtx context.Context, response storage.IdempotencyResponse) error {
		var failure struct {
			Code string `json:"code"`
		}
		_ = json.Unmarshal(response.Body, &failure)
		eventType := "organization_provisioning_failed"
		if failure.Code == "ORGANIZATION_NOT_READY" {
			eventType = "organization_readiness_failed"
		}
		return store.InsertSecurityAuditEvent(auditCtx, storage.SecurityAuditEvent{
			EventType: eventType, ActorUserID: command.ActorUserID, OrganizationID: scopeOrganizationID,
			Details: map[string]interface{}{"target_hash": hex.EncodeToString(target[:]), "error_code": failure.Code, "request_id": command.RequestID},
		})
	}
	response, replayed, err := store.ExecuteIdempotent(ctx, request, func(txCtx context.Context) (storage.IdempotencyResponse, error) {
		result, provisionErr := provision(txCtx, command)
		if provisionErr != nil {
			status, code := cliProvisioningError(provisionErr)
			body, marshalErr := json.Marshal(map[string]string{"code": code})
			if marshalErr != nil {
				return storage.IdempotencyResponse{}, marshalErr
			}
			return storage.IdempotencyResponse{Status: status, Header: http.Header{"Content-Type": {"application/json"}}, Body: body}, nil
		}
		body, marshalErr := json.Marshal(result)
		if marshalErr != nil {
			return storage.IdempotencyResponse{}, marshalErr
		}
		return storage.IdempotencyResponse{Status: http.StatusCreated, Header: http.Header{"Content-Type": {"application/json"}}, Body: body}, nil
	})
	if err != nil {
		return nil, false, err
	}
	if response.Status >= http.StatusBadRequest {
		var failure struct {
			Code string `json:"code"`
		}
		_ = json.Unmarshal(response.Body, &failure)
		return nil, replayed, fmt.Errorf("command failed with %s", failure.Code)
	}
	var result application.ProvisionOrganizationResult
	if err := json.Unmarshal(response.Body, &result); err != nil {
		return nil, replayed, err
	}
	return &result, replayed, nil
}

func cliProvisioningError(err error) (int, string) {
	var pgErr *pgconn.PgError
	switch {
	case errors.Is(err, application.ErrInvalidOrganizationCommand):
		return http.StatusBadRequest, "BAD_REQUEST"
	case errors.Is(err, application.ErrOrganizationNotReady):
		return http.StatusConflict, "ORGANIZATION_NOT_READY"
	case errors.As(err, &pgErr) && pgErr.Code == "23505" && strings.Contains(pgErr.ConstraintName, "slug"):
		return http.StatusConflict, "ORGANIZATION_SLUG_CONFLICT"
	default:
		return http.StatusInternalServerError, "INTERNAL_ERROR"
	}
}

// runCreateOrg provisions a new organization through the same authoritative
// application command and durable receipt boundary as the HTTP adapters.
func runCreateOrg(args []string) {
	fs := flag.NewFlagSet("create-org", flag.ExitOnError)
	name := fs.String("name", "", "organization display name (required)")
	slug := fs.String("slug", "", "URL-safe slug (required)")
	orgType := fs.String("type", string(domain.OrganizationTypeFactory), "factory|store|dealer")
	adminEmail := fs.String("admin-email", "", "existing active bootstrap administrator email (required)")
	idempotencyKey := fs.String("idempotency-key", "", "stable retry key, 16-128 URL-safe characters (required)")
	license := fs.String("license", string(domain.LicensePlanNone), "trial|pro|none")
	libraryType := fs.String("library-type", string(domain.LibraryTypeStandard), "standard|custom")
	_ = fs.Parse(args)

	if *name == "" || *slug == "" || *adminEmail == "" || !cliIdempotencyKeyPattern.MatchString(*idempotencyKey) {
		fatal(fmt.Errorf("--name, --slug, --admin-email and a valid --idempotency-key are required"))
	}
	if !slugPattern.MatchString(*slug) {
		fatal(fmt.Errorf("invalid slug %q: lowercase letters, digits and single dashes, 3-64 chars", *slug))
	}
	kind := domain.OrganizationType(*orgType)
	if !domain.IsValidOrganizationType(kind) {
		fatal(fmt.Errorf("invalid organization type %q", *orgType))
	}
	plan := domain.LicensePlan(*license)
	if !domain.IsValidLicensePlan(plan) {
		fatal(fmt.Errorf("invalid license %q (trial|pro|none)", *license))
	}
	lib := domain.LibraryType(*libraryType)
	if !domain.IsValidLibraryType(lib) {
		fatal(fmt.Errorf("invalid library-type %q (standard|custom)", *libraryType))
	}

	store, closeStore, err := openStore()
	if err != nil {
		fatal(err)
	}
	defer closeStore()
	ctx := context.Background()
	admin, err := store.GetUserByEmailAnyState(ctx, *adminEmail)
	if err != nil || admin == nil || admin.AccountStatus != domain.AccountStatusActive {
		fatal(fmt.Errorf("bootstrap administrator must be an existing active user"))
	}
	command := application.ProvisionOrganizationCommand{
		ActorUserID: admin.ID, BootstrapAdminUserID: admin.ID,
		Name: strings.TrimSpace(*name), Slug: strings.TrimSpace(*slug), Type: kind,
		LicensePlan: plan, LibraryType: lib, AllowEmptyCatalog: true,
	}
	result, replayed, err := provisionOrganizationIdempotently(ctx, store, command, *idempotencyKey)
	if err != nil {
		fatal(fmt.Errorf("provisioning organization: %w", err))
	}
	log.Printf("Organization provisioned: %s (slug=%s id=%s status=%s license=%s admin=%s replayed=%t)", result.Organization.Name, result.Organization.Slug, result.Organization.ID, result.Organization.Status, result.Organization.LicensePlan, *adminEmail, replayed)
}

// runCleanDemoData removes the demo seed rows (F181). Dry-run by default:
// CleanDemoData runs inside a transaction that is rolled back, so the report
// is exactly what --apply would delete. Rows referenced by surviving data are
// kept and reported as skipped.
func runCleanDemoData(args []string) {
	fs := flag.NewFlagSet("clean-demo-data", flag.ExitOnError)
	apply := fs.Bool("apply", false, "delete the demo rows (default: dry-run, report only)")
	orgSlug := fs.String("org", "", "organization slug (default: every organization)")
	_ = fs.Parse(args)

	store, closeStore, err := openStore()
	if err != nil {
		fatal(err)
	}
	defer closeStore()

	ctx := context.Background()
	var orgs []domain.Organization
	if *orgSlug != "" {
		org, err := store.GetOrganizationBySlug(ctx, *orgSlug)
		if err != nil || org == nil {
			fatal(fmt.Errorf("organization %q not found", *orgSlug))
		}
		orgs = []domain.Organization{*org}
	} else {
		orgs, err = store.ListOrganizations(ctx)
		if err != nil {
			fatal(fmt.Errorf("listing organizations: %w", err))
		}
	}

	totalDeleted := 0
	for _, org := range orgs {
		res, err := store.CleanDemoData(ctx, org.ID, *apply)
		if err != nil {
			fatal(fmt.Errorf("cleaning org %q: %w", org.Slug, err))
		}
		log.Printf("== %s (slug %s)", res.OrgName, org.Slug)
		if len(res.Deleted) == 0 && len(res.Skipped) == 0 {
			log.Printf("   nada que limpiar (sin rows demo)")
			continue
		}
		tables := make([]string, 0, len(res.Deleted))
		for t := range res.Deleted {
			tables = append(tables, t)
		}
		sort.Strings(tables)
		for _, t := range tables {
			totalDeleted += res.Deleted[t]
			log.Printf("   - %s: %d", t, res.Deleted[t])
		}
		for _, sk := range res.Skipped {
			log.Printf("   ! %s", sk)
		}
	}

	if !*apply {
		log.Printf("DRY-RUN: sin cambios. Total que --apply borraría: %d rows. Revisá la lista y repetí con --apply.", totalDeleted)
		return
	}
	log.Printf("Listo: %d rows demo eliminados (los referenciados por data real se conservaron).", totalDeleted)
}
