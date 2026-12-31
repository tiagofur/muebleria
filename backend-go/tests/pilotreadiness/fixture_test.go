// Pilot / Multi-Org Readiness suite (F179 / #325 / ADR-0005).
//
// Purpose: prove, against a real PostgreSQL and through the real HTTP APIs
// (no mocks, no stubbed Store), that two independent workshops — the
// conceptual fixtures `pilot-a` and `pilot-b` — can coexist in one Granete
// installation with zero data leakage, and that basic real-world operations
// keep behaving correctly.
//
// Bootstrap mirrors the documented pilot onboarding (docs/pilot-onboarding.md):
// platform admin creates each organization with a cloned base catalog, enters
// via an audited support session, invites the owner, the owner accepts and
// then creates workshop data through the public APIs. Direct storage/SQL is
// used only where no public API exists (platform-admin bootstrap, base-catalog
// seed) or for justified assertions (ownership columns, time-travel for
// support-session expiry).
//
// Isolation contract under test (ADR-0005 §1): cross-org access is 404, never
// a 403 that confirms existence. A regression here must fail the Pilot Gate
// (scripts/pilot-gate.sh) before any deploy.

package pilotreadiness

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base32"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/tiagofur/muebles-backend/internal/api"
	"github.com/tiagofur/muebles-backend/internal/audit"
	"github.com/tiagofur/muebles-backend/internal/auth"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
	"github.com/tiagofur/muebles-backend/internal/testutil"
)

const (
	pilotTestDBName = "muebles_pilot_readiness"
	pilotJWTSecret  = "pilot-readiness-jwt-secret-min-32-chars"
	pilotPassword   = "PilotGate2026"

	// nonexistentUUID is used to compare the "foreign org" response with the
	// "truly missing" response — they must be indistinguishable.
	nonexistentUUID = "11111111-1111-1111-1111-111111111111"
)

// errSkipDB marks "no PostgreSQL reachable" so TestMain can skip outside gate
// mode and hard-fail inside gate mode (PILOT_READINESS_GATE=1).
var errSkipDB = errors.New("postgresql not reachable")

var fx *fixture

type pilotUser struct {
	id    string
	email string
	token string
}

type pilotOrg struct {
	id   string
	slug string
	name string

	admin pilotUser // owner onboarded through invitation (real pilot flow)

	customer struct{ id, name string }
	project  struct{ id, name string }
	material struct{ id, code, name string } // org-specific board created via API
	media    struct{ name, url string }      // uploaded through POST /api/media
	settings domain.WorkshopSettings
}

type fixture struct {
	base        string // httptest server base URL
	ts          *httptest.Server
	store       *storage.PostgresStore
	pool        *pgxpool.Pool
	dsn         url.URL // DSN of the pilot test database
	adminPool   *pgxpool.Pool
	runtimePool *pgxpool.Pool
	statements  statementCounter // of the runtime role
	mediaDir    string
	mfaSecrets  *auth.MFASecrets
	// mfaProviders caches one enrolled TOTP provider per user so gated
	// helpers only walk the enrollment flow once.
	mfaProviders map[string]*pilotTOTP

	platform pilotUser // org-less platform console token

	a pilotOrg
	b pilotOrg
}

func TestMain(m *testing.M) {
	audit.Strict = true
	f, err := buildFixture()
	if err != nil {
		if errors.Is(err, errSkipDB) {
			fmt.Printf("SKIP: pilot readiness suite requires PostgreSQL: %v\n", err)
			fmt.Println("      run via scripts/pilot-gate.sh or scripts/backend-test.sh with an isolated test DB;")
			fmt.Println("      the mandatory pre-deploy gate is scripts/pilot-gate.sh")
			os.Exit(0)
		}
		fmt.Fprintf(os.Stderr, "pilot readiness setup failed: %v\n", err)
		os.Exit(1)
	}
	fx = f
	code := m.Run()
	f.close()
	os.Exit(code)
}

// gateMode reports whether skips are forbidden (mandatory pre-deploy run).
func gateMode() bool { return os.Getenv("PILOT_READINESS_GATE") != "" }

// --- HTTP helpers -------------------------------------------------------------

func (f *fixture) do(t *testing.T, method, path, token string, body any) (int, []byte) {
	t.Helper()
	status, raw, _ := f.doWithHeaders(t, method, path, token, body, nil)
	return status, raw
}

// pilotWebOrigin is the exact origin allowed by the fixture server. The Web
// cookie refresh/logout flows (#460 SEC-4A) require it plus X-Granete-CSRF.
const pilotWebOrigin = "http://localhost:5173"

func (f *fixture) doWithHeaders(t *testing.T, method, path, token string, body any, extraHeaders map[string]string) (int, []byte, *http.Response) {
	t.Helper()
	var rd io.Reader
	var rawBody []byte
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal body for %s %s: %v", method, path, err)
		}
		rawBody = raw
		rd = bytes.NewReader(rawBody)
	}
	req, err := http.NewRequest(method, f.base+path, rd)
	if err != nil {
		t.Fatalf("build request %s %s: %v", method, path, err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for key, value := range extraHeaders {
		req.Header.Set(key, value)
	}
	// Only a default: a test that names its key is testing that key.
	if req.Header.Get("Idempotency-Key") == "" &&
		(method == http.MethodPost || (method == http.MethodPut && strings.HasPrefix(path, "/api/org/memberships/"))) {
		req.Header.Set("Idempotency-Key", pilotIdempotencyKey(path, token, rawBody))
	}
	if method == http.MethodPut && strings.HasPrefix(path, "/api/org/memberships/") {
		req.Header.Set("If-Match", `"v1"`)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read response of %s %s: %v", method, path, err)
	}
	return resp.StatusCode, raw, resp
}

func pilotIdempotencyKey(path, token string, body []byte) string {
	fingerprint := sha256.Sum256(append([]byte(path+"\x00"+token+"\x00"), body...))
	return fmt.Sprintf("pilot-%x", fingerprint[:])
}

// want runs the request and demands one of the accepted status codes.
func (f *fixture) want(t *testing.T, method, path, token string, body any, accepted ...int) []byte {
	t.Helper()
	status, raw := f.do(t, method, path, token, body)
	for _, code := range accepted {
		if status == code {
			return raw
		}
	}
	t.Fatalf("%s %s: got status %d (want one of %v) body=%s", method, path, status, accepted, truncate(raw))
	return nil
}

// wantIfMatch issues a guarded write carrying the expected version as
// If-Match (#443/#448) and demands one of the accepted statuses.
func (f *fixture) wantIfMatch(t *testing.T, method, path, token string, body any, version int64, accepted ...int) []byte {
	t.Helper()
	return f.wantWithHeaders(t, method, path, token, body, map[string]string{"If-Match": fmt.Sprintf(`"v%d"`, version)}, accepted...)
}

func (f *fixture) wantWithHeaders(t *testing.T, method, path, token string, body any, extraHeaders map[string]string, accepted ...int) []byte {
	t.Helper()
	status, raw, _ := f.doWithHeaders(t, method, path, token, body, extraHeaders)
	for _, code := range accepted {
		if status == code {
			return raw
		}
	}
	t.Fatalf("%s %s: got status %d (want one of %v) body=%s", method, path, status, accepted, truncate(raw))
	return nil
}

func (f *fixture) decode(t *testing.T, method, path, token string, body any, accepted int, dst any) {
	t.Helper()
	raw := f.want(t, method, path, token, body, accepted)
	if err := json.Unmarshal(raw, dst); err != nil {
		t.Fatalf("%s %s: decode response: %v body=%s", method, path, err, truncate(raw))
	}
}

func truncate(b []byte) string {
	const max = 400
	if len(b) > max {
		return string(b[:max]) + "…"
	}
	return string(b)
}

type loginResponse struct {
	Token                    string `json:"token"`
	SessionID                string `json:"session_id"`
	RefreshToken             string `json:"refresh_token"`
	RefreshExpiresAt         string `json:"refresh_expires_at"`
	AccessExpiresAt          string `json:"access_expires_at"`
	AbsoluteSessionExpiresAt string `json:"absolute_session_expires_at"`
	User                     struct {
		ID    string `json:"id"`
		Email string `json:"email"`
	} `json:"user"`
	Roles        []string `json:"roles"`
	Organization *struct {
		ID   string `json:"id"`
		Slug string `json:"slug"`
	} `json:"organization"`
	Memberships []struct {
		ID             string   `json:"id"`
		OrganizationID string   `json:"organization_id"`
		Roles          []string `json:"roles"`
	} `json:"memberships"`
	SelectionRequired bool `json:"selection_required"`
}

func (f *fixture) login(t *testing.T, email, org string) loginResponse {
	t.Helper()
	var resp loginResponse
	f.decode(t, http.MethodPost, "/api/auth/login", "", map[string]string{
		"email":     email,
		"password":  pilotPassword,
		"org":       org,
		"transport": "web",
	}, http.StatusOK, &resp)
	return resp
}

// mobileLogin authenticates through the mobile transport: the opaque refresh
// credential arrives in the JSON body (#460 SEC-4A transport contract).
func (f *fixture) mobileLogin(t *testing.T, email, org string) loginResponse {
	t.Helper()
	var out loginResponse
	f.decode(t, http.MethodPost, "/api/auth/login", "", map[string]string{
		"email":     email,
		"password":  pilotPassword,
		"org":       org,
		"transport": "mobile",
	}, http.StatusOK, &out)
	if out.RefreshToken == "" || out.RefreshExpiresAt == "" {
		t.Fatalf("mobile login must expose the refresh credential in JSON: %+v", out)
	}
	return out
}

// mobileRefresh rotates the session's mobile refresh token by sending the current one.
func (f *fixture) mobileRefresh(t *testing.T, sess *loginResponse) loginResponse {
	t.Helper()
	var out loginResponse
	f.decode(t, http.MethodPost, "/api/auth/refresh", "", map[string]string{
		"refresh_token": sess.RefreshToken,
		"transport":     "mobile",
	}, http.StatusOK, &out)
	if out.RefreshToken == "" {
		t.Fatal("mobile refresh must return a rotated refresh token")
	}
	sess.RefreshToken = out.RefreshToken
	return out
}

// webSession is a web login plus its HttpOnly refresh cookie value, extracted
// from Set-Cookie (#460 SEC-4A: the web secret never appears in JSON).
type webSession struct {
	login  loginResponse
	cookie string
}

func webRefreshCookieFromResponse(t *testing.T, resp *http.Response) string {
	t.Helper()
	for _, cookie := range resp.Cookies() {
		if cookie.Name == "granete_web_refresh" {
			return cookie.Value
		}
	}
	return ""
}

func (f *fixture) webLogin(t *testing.T, email, org string) webSession {
	t.Helper()
	status, raw, resp := f.doWithHeaders(t, http.MethodPost, "/api/auth/login", "", map[string]string{
		"email": email, "password": pilotPassword, "org": org, "transport": "web",
	}, nil)
	if status != http.StatusOK {
		t.Fatalf("web login: status=%d body=%s", status, raw)
	}
	var out loginResponse
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("web login decode: %v body=%s", err, raw)
	}
	return webSession{login: out, cookie: webRefreshCookieFromResponse(t, resp)}
}

// webRefresh rotates the session's refresh cookie (Origin + CSRF header are
// the SEC-4A boundary) and updates sess.cookie to the rotated credential.
func (f *fixture) webRefresh(t *testing.T, sess *webSession) loginResponse {
	t.Helper()
	status, raw, resp := f.doWithHeaders(t, http.MethodPost, "/api/auth/refresh", "", nil, webCookieHeaders(sess.cookie))
	if status != http.StatusOK {
		t.Fatalf("web cookie refresh: status=%d body=%s", status, raw)
	}
	var out loginResponse
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("web cookie refresh decode: %v body=%s", err, raw)
	}
	sess.cookie = webRefreshCookieFromResponse(t, resp)
	if sess.cookie == "" {
		t.Fatal("web cookie refresh must set a rotated granete_web_refresh cookie")
	}
	return out
}

func webCookieHeaders(cookie string) map[string]string {
	return map[string]string{
		"Cookie":         "granete_web_refresh=" + cookie,
		"Origin":         pilotWebOrigin,
		"X-Granete-CSRF": "1",
	}
}

// scopedToken returns an org-scoped token for email via the real login flow
// (org hint pre-selects the membership, ADR-0004 §6).
func (f *fixture) scopedToken(t *testing.T, email, slug string) string {
	t.Helper()
	resp := f.login(t, email, slug)
	if resp.Token == "" || resp.Organization == nil || resp.Organization.Slug != slug {
		t.Fatalf("login %s @ %s: expected org-scoped token, got %+v", email, slug, resp)
	}
	return resp.Token
}

// --- DB helpers (justified assertions only) ------------------------------------

func (f *fixture) queryRow(t *testing.T, sql string, args ...any) map[string]any {
	t.Helper()
	rows, err := f.pool.Query(context.Background(), sql, args...)
	if err != nil {
		t.Fatalf("query %q: %v", firstLine(sql), err)
	}
	defer rows.Close()
	if !rows.Next() {
		t.Fatalf("query %q: no rows", firstLine(sql))
	}
	vals, err := rows.Values()
	if err != nil {
		t.Fatalf("query %q: scan: %v", firstLine(sql), err)
	}
	out := map[string]any{}
	for i, fd := range rows.FieldDescriptions() {
		out[fd.Name] = vals[i]
	}
	return out
}

func (f *fixture) exec(t *testing.T, sql string, args ...any) {
	t.Helper()
	if _, err := f.pool.Exec(context.Background(), sql, args...); err != nil {
		t.Fatalf("exec %q: %v", firstLine(sql), err)
	}
}

func firstLine(s string) string {
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		return s[:i]
	}
	return s
}

// customerOrgID asserts the ownership column straight from the database —
// the API never exposes organization_id for customers, so this is the honest
// way to prove where the row landed.
func (f *fixture) customerOrgID(t *testing.T, id string) string {
	t.Helper()
	row := f.queryRow(t, `SELECT organization_id::text FROM customers WHERE id = $1`, id)
	org, _ := row["organization_id"].(string)
	return org
}

// --- Bootstrap ------------------------------------------------------------------

func buildFixture() (*fixture, error) {
	runtimeBase := os.Getenv("DATABASE_URL")
	if runtimeBase == "" {
		return skipOrErr("DATABASE_URL not set: %w", errSkipDB)
	}
	runtimeURL, err := url.Parse(runtimeBase)
	if err != nil {
		return nil, fmt.Errorf("parse DATABASE_URL: %w", err)
	}
	if err := storage.ValidateTestDatabaseURL(runtimeURL.String()); err != nil {
		return nil, fmt.Errorf("runtime DSN rejected by test db guard: %w", err)
	}
	migrationBase := os.Getenv("MIGRATION_DATABASE_URL")
	if migrationBase == "" {
		return skipOrErr("MIGRATION_DATABASE_URL not set: %w", errSkipDB)
	}
	migrationURL, err := url.Parse(migrationBase)
	if err != nil {
		return nil, fmt.Errorf("parse MIGRATION_DATABASE_URL: %w", err)
	}
	if err := storage.ValidateTestAdminDatabaseURL(migrationURL.String()); err != nil {
		return nil, fmt.Errorf("migration DSN rejected by test db guard: %w", err)
	}

	ctx := context.Background()

	// Admin connection (to drop/create the throwaway database) is always derived
	// from the dedicated migration authority, never from the runtime DSN.
	adminURL := *migrationURL
	adminURL.Path = "/postgres"
	admin, err := pgxpool.New(ctx, adminURL.String())
	if err != nil {
		return skipOrErr("connect admin dsn: %w", err)
	}
	if _, err := admin.Exec(ctx, `DROP DATABASE IF EXISTS `+pilotTestDBName+` WITH (FORCE)`); err != nil {
		admin.Close()
		return skipOrErr("drop test db: %w", err)
	}
	if _, err := admin.Exec(ctx, `CREATE DATABASE `+pilotTestDBName); err != nil {
		admin.Close()
		return skipOrErr("create test db: %w", err)
	}

	migrationTestURL := *migrationURL
	migrationTestURL.Path = "/" + pilotTestDBName
	if err := storage.ValidateTestAdminDatabaseURL(migrationTestURL.String()); err != nil {
		admin.Close()
		return nil, fmt.Errorf("migration test DSN rejected by test db guard: %w", err)
	}
	pool, err := pgxpool.New(ctx, migrationTestURL.String())
	if err != nil {
		admin.Close()
		return skipOrErr("connect test db: %w", err)
	}

	f := &fixture{pool: pool, adminPool: admin, dsn: migrationTestURL, store: &storage.PostgresStore{Pool: pool}}

	if err := f.store.RunMigrations(ctx); err != nil {
		f.close()
		return nil, fmt.Errorf("run migrations: %w", err)
	}

	// Base catalog for the initial organization (what platform orgs clone
	// from — mirrors cmd/admin seed / POST /api/seed without auth plumbing).
	if err := f.store.SeedCatalog(storage.WithOrgCtx(ctx, storage.InitialOrganizationID)); err != nil {
		f.close()
		return nil, fmt.Errorf("seed base catalog: %w", err)
	}

	// Platform admin bootstrap: same as `cmd/admin create-platform-admin`,
	// which has no public API by design.
	hash, err := auth.HashPassword(pilotPassword)
	if err != nil {
		f.close()
		return nil, fmt.Errorf("hash platform admin password: %w", err)
	}
	platformUser := mustStorageUser(f, "platform@pilot-readiness.test", "Platform Fixture", hash)
	if err := f.store.SetPlatformAdmin(ctx, platformUser.ID, true); err != nil {
		f.close()
		return nil, fmt.Errorf("set platform admin: %w", err)
	}

	// The HTTP server uses the same unprivileged application authority exposed
	// through DATABASE_URL. Admin credentials remain confined to setup above.
	runtimeURL.Path = "/" + pilotTestDBName
	if err := storage.ValidateTestDatabaseURL(runtimeURL.String()); err != nil {
		f.close()
		return nil, fmt.Errorf("pilot runtime DSN rejected by test db guard: %w", err)
	}
	runtimeConfig, err := pgxpool.ParseConfig(runtimeURL.String())
	if err != nil {
		f.close()
		return nil, fmt.Errorf("parse pilot runtime DSN: %w", err)
	}
	runtimeConfig.ConnConfig.Tracer = &f.statements
	runtimePool, err := pgxpool.NewWithConfig(ctx, runtimeConfig)
	if err != nil {
		f.close()
		return nil, fmt.Errorf("connect pilot runtime role: %w", err)
	}
	f.runtimePool = runtimePool
	f.store = &storage.PostgresStore{Pool: runtimePool}
	if err := f.store.VerifyRLSReadiness(ctx); err != nil {
		f.close()
		return nil, fmt.Errorf("pilot runtime RLS readiness: %w", err)
	}

	// HTTP server: the real router over the real runtime store.
	mediaDir, err := os.MkdirTemp("", "pilot-media-")
	if err != nil {
		f.close()
		return nil, fmt.Errorf("media temp dir: %w", err)
	}
	f.mediaDir = mediaDir
	server := api.NewServerWithMedia(f.store, pilotJWTSecret, []string{pilotWebOrigin}, 1000, 1000, mediaDir)
	refreshCredentials, err := auth.NewRefreshCredentials(strings.Repeat("refresh-pilot-pepper-", 2))
	if err != nil {
		return nil, err
	}
	server.RefreshCredentials = refreshCredentials
	// #460 SEC-3: dedicated media grant signing key (independent of the JWT
	// secret and the refresh pepper, exactly like production).
	mediaAuthority, err := auth.NewMediaAuthority(strings.Repeat("media-pilot-signing-", 2))
	if err != nil {
		return nil, err
	}
	server.MediaTokens = mediaAuthority
	// #460 SEC-7: dedicated MFA keyring (independent of every other secret,
	// exactly like production).
	mfaKeyring, err := auth.NewMFAKeyring("pilot", map[string][]byte{"pilot": []byte(strings.Repeat("mfa-pilot-key-", 3))})
	if err != nil {
		return nil, err
	}
	mfaSecrets, err := auth.NewMFASecrets(mfaKeyring)
	if err != nil {
		return nil, err
	}
	server.MFASecrets = mfaSecrets
	f.mfaSecrets = mfaSecrets
	f.ts = httptest.NewServer(api.RegisterRoutes(server))
	f.base = f.ts.URL

	// Platform console token (org-less by design).
	var login loginResponse
	if err := f.request(&login, http.MethodPost, "/api/auth/login", "", map[string]string{
		"email": platformUser.Email, "password": pilotPassword, "transport": "web",
	}, http.StatusOK); err != nil {
		f.close()
		return nil, fmt.Errorf("platform admin login: %w", err)
	}
	f.platform = pilotUser{id: login.User.ID, email: platformUser.Email, token: login.Token}
	// #1830 A2: platform provisioning requires a fresh platform_admin
	// step-up. The provider is cached so later tests reuse the one factor.
	platformMFA, err := f.enablePilotMFAErr(f.platform)
	if err != nil {
		f.close()
		return nil, fmt.Errorf("platform admin MFA: %w", err)
	}
	f.mfaProviders = map[string]*pilotTOTP{f.platform.id: platformMFA}
	if err := f.pilotStepUpErr(f.platform, platformMFA, "platform_admin"); err != nil {
		f.close()
		return nil, fmt.Errorf("platform admin step-up: %w", err)
	}

	// The two conceptual pilot organizations.
	if f.a, err = f.createPilotOrg("Piloto Alfa", "pilot-a", "owner-a@pilot-readiness.test",
		"MXN", 1.35, 100, "saw-guillotine", true, "PLOT-A-BOARD-18", "Tablero Fixture Alfa",
		"Cliente Fixture Alfa", "cliente-a@pilot-readiness.test", "Obra Fixture Alfa"); err != nil {
		f.close()
		return nil, err
	}
	if f.b, err = f.createPilotOrg("Piloto Beta", "pilot-b", "owner-b@pilot-readiness.test",
		"BRL", 1.5, 250, "cnc-nesting", false, "PLOT-B-BOARD-18", "Tablero Fixture Beta",
		"Cliente Fixture Beta", "cliente-b@pilot-readiness.test", "Obra Fixture Beta"); err != nil {
		f.close()
		return nil, err
	}
	return f, nil
}

// skipOrErr wraps connection failures: outside gate mode they mean "skip",
// inside gate mode (PILOT_READINESS_GATE=1) a skip would be a false green.
func skipOrErr(format string, err error) (*fixture, error) {
	wrapped := fmt.Errorf(format, err)
	if gateMode() {
		return nil, fmt.Errorf("gate mode (PILOT_READINESS_GATE=1): %w", wrapped)
	}
	return nil, errors.Join(errSkipDB, wrapped)
}

func (f *fixture) request(dst any, method, path, token string, body any, accepted int) error {
	var rd io.Reader
	var rawBody []byte
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return err
		}
		rawBody = raw
		rd = bytes.NewReader(rawBody)
	}
	req, err := http.NewRequest(method, f.base+path, rd)
	if err != nil {
		return err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if method == http.MethodPost || (method == http.MethodPut && strings.HasPrefix(path, "/api/org/memberships/")) {
		req.Header.Set("Idempotency-Key", pilotIdempotencyKey(path, token, rawBody))
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != accepted {
		return fmt.Errorf("%s %s: status %d (want %d): %s", method, path, resp.StatusCode, accepted, truncate(raw))
	}
	if dst != nil {
		return json.Unmarshal(raw, dst)
	}
	return nil
}

func mustStorageUser(f *fixture, email, name, hash string) *domain.User {
	u := &domain.User{Email: email, Name: name, PasswordHash: hash, AccountStatus: domain.AccountStatusActive}
	if err := f.store.CreateUser(context.Background(), u); err != nil {
		f.close()
		panic(fmt.Sprintf("create storage user %s: %v", email, err))
	}
	return u
}

// pilotTOTP mints one code per verification need, tracking the accepted
// counter high-water mark exactly like the server does. TOTP replay rules
// (±1 window) allow three fresh counters per verifier window. It waits only
// after those counters are exhausted, or briefly at a rollover boundary so it
// can recompute a still-valid code.
type pilotTOTP struct {
	raw  []byte
	last int64 // highest counter handed out
}

func newPilotTOTP(raw []byte) *pilotTOTP { return &pilotTOTP{raw: raw, last: -1} }

const pilotTOTPRolloverGuard = time.Second

func (p *pilotTOTP) nextCounter(current int64) (int64, bool) {
	return testutil.LeastFreshTOTPCounter(current, p.last)
}

func (p *pilotTOTP) nextWith(t testing.TB, now func() time.Time, wait func(time.Duration)) string {
	t.Helper()
	code, err := p.nextCode(now, wait)
	if err != nil {
		t.Fatal(err)
	}
	return code
}

// nextCode is nextWith without a testing.TB, for fixture construction
// (buildFixture runs before any test owns a *testing.T).
func (p *pilotTOTP) nextCode(now func() time.Time, wait func(time.Duration)) (string, error) {
	for attempt := 0; attempt < 2; attempt++ {
		at := now()
		current := auth.TOTPCounter(at)
		candidate, ok := p.nextCounter(current)
		untilBoundary := time.Unix((current+1)*int64(auth.TOTPPeriod.Seconds()), 0).Sub(at)
		if ok && candidate == current-1 && untilBoundary <= pilotTOTPRolloverGuard {
			wait(untilBoundary + pilotTOTPRolloverGuard)
			continue
		}
		if ok {
			p.last = candidate
			return auth.TOTPCode(p.raw, candidate), nil
		}
		// Every verifier-accepted counter has been used. Waiting for the next
		// real boundary is the only honest way to make another code available.
		wait(untilBoundary + pilotTOTPRolloverGuard)
	}
	return "", errors.New("pilotTOTP: verifier window remained exhausted after waiting for the next interval")
}

func TestPilotTOTPNextCounterUsesFreshVerifierWindow(t *testing.T) {
	p := newPilotTOTP([]byte("pilot-totp-test-secret"))
	const current = int64(100)

	for _, want := range []int64{99, 100, 101} {
		got, ok := p.nextCounter(current)
		if !ok || got != want {
			t.Fatalf("nextCounter(%d) = (%d, %t), want (%d, true)", current, got, ok, want)
		}
		p.last = got
	}
	if got, ok := p.nextCounter(current); ok {
		t.Fatalf("nextCounter(%d) = (%d, true), want exhausted verifier window", current, got)
	}
}

func TestPilotTOTPNextWaitsOnlyForAnExhaustedWindow(t *testing.T) {
	p := newPilotTOTP([]byte("pilot-totp-test-secret"))
	p.last = 101
	period := auth.TOTPPeriod
	beforeBoundary := time.Unix(100*int64(period.Seconds()), 0).Add(period - time.Millisecond)
	afterBoundary := beforeBoundary.Add(2 * time.Millisecond)
	nowCalls := 0
	waits := []time.Duration{}

	code := p.nextWith(t, func() time.Time {
		nowCalls++
		if nowCalls == 1 {
			return beforeBoundary
		}
		return afterBoundary
	}, func(wait time.Duration) { waits = append(waits, wait) })

	if want := auth.TOTPCode(p.raw, 102); code != want || p.last != 102 {
		t.Fatalf("nextWith selected counter=%d code=%q, want counter=102 code=%q", p.last, code, want)
	}
	if len(waits) != 1 || waits[0] <= 0 {
		t.Fatalf("waits=%v, want one positive wait after real exhaustion", waits)
	}
}

func TestPilotTOTPNextRecomputesAtRolloverBoundary(t *testing.T) {
	p := newPilotTOTP([]byte("pilot-totp-test-secret"))
	period := auth.TOTPPeriod
	beforeBoundary := time.Unix(100*int64(period.Seconds()), 0).Add(period - time.Millisecond)
	afterBoundary := beforeBoundary.Add(2 * time.Millisecond)
	nowCalls := 0
	waits := []time.Duration{}

	p.nextWith(t, func() time.Time {
		nowCalls++
		if nowCalls == 1 {
			return beforeBoundary
		}
		return afterBoundary
	}, func(wait time.Duration) { waits = append(waits, wait) })

	if p.last != 100 {
		t.Fatalf("rollover selected counter=%d, want the recomputed current-1 counter 100", p.last)
	}
	if len(waits) != 1 || waits[0] >= period {
		t.Fatalf("rollover waits=%v, want one short boundary guard", waits)
	}
}

// enablePilotMFA walks the real enrollment HTTP flow for a user: begin →
// decode the base32 secret from the one-time provisioning URI → verify with
// the current TOTP. Returns a code provider for further step-ups.
func (f *fixture) enablePilotMFA(t *testing.T, user pilotUser) *pilotTOTP {
	t.Helper()
	provider, err := f.enablePilotMFAErr(user)
	if err != nil {
		t.Fatal(err)
	}
	return provider
}

func (f *fixture) enablePilotMFAErr(user pilotUser) (*pilotTOTP, error) {
	var begun struct {
		FactorID        string `json:"factor_id"`
		ProvisioningUri string `json:"provisioning_uri"`
	}
	if err := f.request(&begun, http.MethodPost, "/api/auth/mfa/totp:begin", user.token, map[string]string{"label": "pilot test"}, http.StatusCreated); err != nil {
		return nil, fmt.Errorf("mfa begin: %w", err)
	}
	parsed, err := url.Parse(begun.ProvisioningUri)
	if err != nil {
		return nil, fmt.Errorf("provisioning uri: %w", err)
	}
	encodedSecret := parsed.Query().Get("secret")
	if encodedSecret == "" {
		return nil, fmt.Errorf("provisioning uri without secret: %s", begun.ProvisioningUri)
	}
	rawSecret, err := base32NoPad.DecodeString(encodedSecret)
	if err != nil {
		return nil, fmt.Errorf("provisioning secret: %w", err)
	}
	provider := newPilotTOTP(rawSecret)
	code, err := provider.nextCode(time.Now, time.Sleep)
	if err != nil {
		return nil, err
	}
	var verified struct {
		Status        string   `json:"status"`
		RecoveryCodes []string `json:"recovery_codes"`
	}
	if err := f.request(&verified, http.MethodPost, "/api/auth/mfa/totp/"+begun.FactorID+":verify", user.token,
		map[string]string{"code": code}, http.StatusOK); err != nil {
		return nil, fmt.Errorf("mfa verify: %w", err)
	}
	if verified.Status != "enabled" || len(verified.RecoveryCodes) == 0 {
		return nil, fmt.Errorf("mfa verify response: %+v", verified)
	}
	return provider, nil
}

// pilotStepUp verifies a fresh TOTP for exactly one scope over HTTP.
func (f *fixture) pilotStepUp(t *testing.T, user pilotUser, provider *pilotTOTP, scope string) {
	t.Helper()
	if err := f.pilotStepUpErr(user, provider, scope); err != nil {
		t.Fatal(err)
	}
}

func (f *fixture) pilotStepUpErr(user pilotUser, provider *pilotTOTP, scope string) error {
	code, err := provider.nextCode(time.Now, time.Sleep)
	if err != nil {
		return err
	}
	var response struct {
		Scope     string `json:"scope"`
		ExpiresAt string `json:"expires_at"`
	}
	if err := f.request(&response, http.MethodPost, "/api/auth/mfa/step-up", user.token,
		map[string]string{"scope": scope, "method": "totp", "code": code}, http.StatusOK); err != nil {
		return fmt.Errorf("step-up %s: %w", scope, err)
	}
	if response.Scope != scope {
		return fmt.Errorf("step-up scope %q, want %q", response.Scope, scope)
	}
	return nil
}

var base32NoPad = base32.StdEncoding.WithPadding(base32.NoPadding)

// createPilotOrg runs the full documented onboarding for one organization and
// seeds its workshop data through the public APIs.
func (f *fixture) createPilotOrg(name, slug, ownerEmail, currency string, margin float64, labor float64,
	cut string, vendedorCosts bool, matCode, matName, custName, custEmail, projName string) (pilotOrg, error) {
	var o pilotOrg
	o.name, o.slug = name, slug

	// 1. Provisioning requires a real active bootstrap administrator. Pilot
	// identity setup is direct because global user creation has no public
	// platform endpoint; organization access itself is created by provisioning.
	hash, err := auth.HashPassword(pilotPassword)
	if err != nil {
		return o, fmt.Errorf("hash owner password %s: %w", slug, err)
	}
	owner := mustStorageUser(f, ownerEmail, "Owner "+name, hash)
	var created struct {
		Organization struct {
			ID     string `json:"id"`
			Status string `json:"status"`
		} `json:"organization"`
		Readiness struct {
			Ready bool `json:"ready"`
		} `json:"readiness"`
	}
	err = f.request(&created, http.MethodPost, "/api/organizations", f.platform.token, map[string]any{
		"name": name, "slug": slug, "type": "factory", "license_plan": "trial",
		"bootstrap_admin_user_id": owner.ID,
		"clone_catalog_from":      storage.InitialOrganizationID,
		"entitlements": map[string]any{
			"max_active_members": 100, "max_sales_partners": 0,
			"manufacturing_enabled": true, "sales_network_enabled": false,
			"sketchup_seats": 1, "advanced_audit_enabled": false,
		},
	}, http.StatusCreated)
	if err != nil {
		return o, fmt.Errorf("create org %s: %w", slug, err)
	}
	if created.Organization.Status != "active" || !created.Readiness.Ready {
		return o, fmt.Errorf("create org %s returned incomplete provisioning: %+v", slug, created)
	}
	o.id = created.Organization.ID

	// 2. The bootstrap administrator logs directly into the committed active
	// organization; no invitation is needed for access already established by
	// the authoritative provisioning command.
	var login loginResponse
	err = f.request(&login, http.MethodPost, "/api/auth/login", "", map[string]string{
		"email": ownerEmail, "password": pilotPassword, "transport": "web", "org": slug,
	}, http.StatusOK)
	if err != nil {
		return o, fmt.Errorf("bootstrap administrator login %s: %w", slug, err)
	}
	if login.Organization == nil || login.Organization.Slug != slug {
		return o, fmt.Errorf("bootstrap administrator login %s did not enter the provisioned organization", slug)
	}
	o.admin = pilotUser{id: login.User.ID, email: ownerEmail, token: login.Token}
	tok := o.admin.token

	// 4. Workshop data, all through the public APIs.
	if err := f.request(&o.settings, http.MethodPut, "/api/settings", tok, map[string]any{
		"default_currency": currency, "default_margin_factor": margin,
		"default_labor_fixed_cost": labor, "default_cut_strategy": cut,
		"vendedor_can_view_costs": vendedorCosts,
	}, http.StatusOK); err != nil {
		return o, fmt.Errorf("settings %s: %w", slug, err)
	}

	var cust struct {
		ID string `json:"id"`
	}
	err = f.request(&cust, http.MethodPost, "/api/customers", tok, map[string]string{
		"name": custName, "email": custEmail, "phone": "00-0000-0000",
	}, http.StatusCreated)
	if err != nil {
		return o, fmt.Errorf("customer %s: %w", slug, err)
	}
	o.customer.id, o.customer.name = cust.ID, custName

	var mat struct {
		ID string `json:"id"`
	}
	err = f.request(&mat, http.MethodPost, "/api/catalog/materials", tok, map[string]any{
		"code": matCode, "name": matName, "manufacturer": "Maderas Fixture",
		"width_mm": 2750, "length_mm": 1850, "thickness_mm": 18,
		"board_price": 1200.50, "waste_percent": 8, "cost_per_m2": 25.5,
		"grain_default": true, "preview_color": "#a9714b",
	}, http.StatusCreated)
	if err != nil {
		return o, fmt.Errorf("material %s: %w", slug, err)
	}
	o.material.id, o.material.code, o.material.name = mat.ID, matCode, matName

	var proj struct {
		ID string `json:"id"`
	}
	err = f.request(&proj, http.MethodPost, "/api/projects", tok, map[string]any{
		"name": projName, "customer_id": cust.ID,
		"margin_factor": margin, "labor_fixed_cost": labor, "currency": currency,
	}, http.StatusCreated)
	if err != nil {
		return o, fmt.Errorf("project %s: %w", slug, err)
	}
	o.project.id, o.project.name = proj.ID, projName

	mediaName, mediaURL, err := f.uploadMediaTok(tok)
	if err != nil {
		return o, fmt.Errorf("media %s: %w", slug, err)
	}
	o.media.name, o.media.url = mediaName, mediaURL

	// #1831: a project photo's own file is attached only by the multipart
	// upload, which records it in project_photos.media_file (a JSON photo is
	// an external https image and owns no file).
	if _, _, err := f.uploadProjectPhotoErr(tok, proj.ID); err != nil {
		return o, fmt.Errorf("photo %s: %w", slug, err)
	}

	var evt struct {
		ID string `json:"id"`
	}
	err = f.request(&evt, http.MethodPost, "/api/projects/"+proj.ID+"/events", tok, map[string]any{
		// #1647: commercial events (quote_*, deposit_received) come only from
		// their commands; the fixture seeds a non-commercial lifecycle event.
		"type": "survey_started", "source": "api", "note": "fixture lifecycle event",
	}, http.StatusCreated)
	if err != nil {
		return o, fmt.Errorf("event %s: %w", slug, err)
	}

	// Production-related entity: a quality issue on the project (OC-060,
	// manufacturing-scoped subresource).
	var quality struct {
		Issues []struct {
			ID string `json:"id"`
		} `json:"issues"`
	}
	err = f.request(&quality, http.MethodPost, "/api/projects/"+proj.ID+"/quality/issue", tok, map[string]any{
		"description": "Alineación de frente fuera de tolerancia (fixture)",
		"category":    "dimensional",
	}, http.StatusOK)
	if err != nil {
		return o, fmt.Errorf("quality issue %s: %w", slug, err)
	}

	return o, nil
}

// uploadMediaTok posts a minimal PNG through the real multipart endpoint.
func (f *fixture) uploadMediaTok(token string) (name, mediaURL string, err error) {
	png := append([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}, make([]byte, 56)...)

	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	file, err := mw.CreateFormFile("file", "fixture.png")
	if err != nil {
		return "", "", err
	}
	if _, err := file.Write(png); err != nil {
		return "", "", err
	}
	if err := mw.Close(); err != nil {
		return "", "", err
	}

	req, err := http.NewRequest(http.MethodPost, f.base+"/api/media", &buf)
	if err != nil {
		return "", "", err
	}
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", "", err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusCreated {
		return "", "", fmt.Errorf("POST /api/media: status %d: %s", resp.StatusCode, truncate(raw))
	}
	var out struct {
		URL      string `json:"url"`
		Filename string `json:"filename"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return "", "", err
	}
	return out.Filename, out.URL, nil
}

func (f *fixture) close() {
	if f.ts != nil {
		f.ts.Close()
	}
	if f.pool != nil {
		f.pool.Close()
	}
	if f.runtimePool != nil {
		f.runtimePool.Close()
	}
	if f.mediaDir != "" {
		_ = os.RemoveAll(f.mediaDir)
	}
	if f.adminPool != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_, _ = f.adminPool.Exec(ctx, `DROP DATABASE IF EXISTS `+pilotTestDBName+` WITH (FORCE)`)
		_, _ = f.adminPool.Exec(ctx, `DROP ROLE IF EXISTS granete_pilot_app`)
		f.adminPool.Close()
	}
}

// inviteAndAccept invites email into the org (admin token may be a regular
// org admin or a support-session token) and accepts the invitation, returning
// the login response (new users get a scoped token; users with several
// memberships get selection_required).
func (f *fixture) inviteAndAccept(t *testing.T, adminToken, email string, roles ...string) loginResponse {
	t.Helper()
	var inv struct {
		InvitationToken string `json:"invitation_token"`
	}
	f.decode(t, http.MethodPost, "/api/org/invitations", adminToken, map[string]any{
		"email": email, "roles": roles,
	}, http.StatusCreated, &inv)

	var accept loginResponse
	f.decode(t, http.MethodPost, "/api/auth/invitations:accept", "", map[string]string{
		"token": inv.InvitationToken, "password": pilotPassword, "name": "Member " + email,
	}, http.StatusOK, &accept)
	if accept.User.ID == "" {
		t.Fatalf("accept invitation for %s: no user id in response", email)
	}
	return accept
}

// startSupportSession opens an audited support session into orgID. Support
// entry is step-up gated (#460 SEC-7): the helper enrolls MFA for the
// platform admin on first use and retries through a fresh support_access
// verification when challenged.
func (f *fixture) startSupportSession(t *testing.T, orgID, reason string) (token, sessionID string) {
	t.Helper()
	var ss struct {
		Token     string `json:"token"`
		SessionID string `json:"session_id"`
	}
	status, body := f.gatedRequest(t, f.platform, "support_access", func() (int, []byte) {
		return f.rawRequest(http.MethodPost, "/api/platform/organizations/"+orgID+"/support-session",
			f.platform.token, map[string]string{"reason": reason})
	})
	if status != http.StatusCreated {
		t.Fatalf("start support session status=%d body=%s", status, body)
	}
	if err := json.Unmarshal(body, &ss); err != nil || ss.Token == "" || ss.SessionID == "" {
		t.Fatalf("start support session body=%s err=%v", body, err)
	}
	return ss.Token, ss.SessionID
}

// rawRequest performs one JSON request and returns the raw status and body.
func (f *fixture) rawRequest(method, path, token string, body any) (int, []byte) {
	var rd io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return 0, nil
		}
		rd = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, f.base+path, rd)
	if err != nil {
		return 0, nil
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if method == http.MethodPost {
		req.Header.Set("Idempotency-Key", fmt.Sprintf("pilot-gated-%d", time.Now().UnixNano()))
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return 0, nil
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, raw
}

// gatedRequest runs do(); when the answer is a step-up challenge for the
// scope it enables MFA (once per user), verifies a fresh code for exactly
// that scope and retries the SAME request once. Anything else passes through.
func (f *fixture) gatedRequest(t *testing.T, user pilotUser, scope string, do func() (int, []byte)) (int, []byte) {
	t.Helper()
	status, body := do()
	if status != http.StatusForbidden {
		return status, body
	}
	var apiErr struct {
		Code string `json:"code"`
	}
	if json.Unmarshal(body, &apiErr) != nil {
		return status, body
	}
	switch apiErr.Code {
	case "STEP_UP_REQUIRED", "STEP_UP_EXPIRED", "MFA_REQUIRED":
	default:
		return status, body
	}
	f.pilotStepUp(t, user, f.mfaFor(t, user), scope)
	return do()
}

// cachedMFAProvider returns an enrolled provider only from the fixture cache.
// A missing entry for a user who already has an enabled factor is a fixture
// integrity error: starting another enrollment would require security_admin
// step-up and would conceal that the shared provider cache was lost.
func (f *fixture) cachedMFAProvider(user pilotUser) (*pilotTOTP, error) {
	if provider := f.mfaProviders[user.id]; provider != nil {
		return provider, nil
	}
	count, err := f.store.CountEnabledMFAFactors(context.Background(), user.id)
	if err != nil {
		return nil, fmt.Errorf("count enabled MFA factors for %s: %w", user.email, err)
	}
	if count > 0 {
		return nil, fmt.Errorf("pilot fixture missing cached TOTP provider for %s with %d enabled MFA factor(s); refusing second enrollment", user.email, count)
	}
	return nil, nil
}

// mfaFor returns the user's cached TOTP provider, enrolling exactly one first
// factor per user when none exists yet.
func (f *fixture) mfaFor(t *testing.T, user pilotUser) *pilotTOTP {
	t.Helper()
	if f.mfaProviders == nil {
		f.mfaProviders = map[string]*pilotTOTP{}
	}
	provider, err := f.cachedMFAProvider(user)
	if err != nil {
		t.Fatal(err)
	}
	if provider != nil {
		return provider
	}
	provider = f.enablePilotMFA(t, user)
	f.mfaProviders[user.id] = provider
	return provider
}

func (f *fixture) endSupportSession(t *testing.T, sessionID string) {
	t.Helper()
	f.want(t, http.MethodDelete, "/api/platform/support-sessions/"+sessionID, f.platform.token, nil, http.StatusOK)
}
