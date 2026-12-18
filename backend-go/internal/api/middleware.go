package api

import (
	"context"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/auth"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
	"golang.org/x/time/rate"
)

type contextKey string

const UserContextKey contextKey = "user"

// UserLookup is the subset of Store needed to re-validate JWT subjects (issue #16).
type UserLookup interface {
	GetUserByID(ctx context.Context, id string) (*domain.User, error)
}

// MembershipLookup adds the organization context resolution used to keep the
// live membership roles / organization state in every request (ADR-0004).
type MembershipLookup interface {
	UserLookup
	GetActiveMembership(ctx context.Context, userID, organizationID string) (*domain.MembershipWithOrg, error)
	// GetOpenSupportSession resolves a platform support session that is still
	// open and unexpired (ADR-0005 §5).
	GetOpenSupportSession(ctx context.Context, sessionID string) (*domain.SupportSession, error)
}

// authSessionLookup resolves ver5 session registry rows. Production stores
// always implement it; a store that cannot look sessions up fails CLOSED for
// ver5 tokens (they are registry-bound by design), so test stubs that omit it
// simply keep exercising the transitional ver4 path.
type authSessionLookup interface {
	GetAuthSessionForRequest(ctx context.Context, sessionID, expectedUserID string) (*domain.AuthSession, error)
}

type tenantTransactionRunner interface {
	WithinTenantTx(context.Context, storage.TenantActor, func(context.Context) error) error
}

type tenantActorSetter interface {
	SetTenantActor(context.Context, storage.TenantActor) (context.Context, error)
}

var errTenantHandlerFailure = errors.New("tenant handler failed")

// capturedBodyForLog caps a captured response body for server-side logging:
// error envelopes are small, but a misrouted large payload must not flood
// the log.
func capturedBodyForLog(body string) string {
	const max = 2048
	if len(body) <= max {
		return body
	}
	return body[:max] + "…(truncated)"
}

// CORSMiddleware only allows origins present in the allowlist. The matched
// origin is reflected per request; non-matching origins get no Allow-Origin
// header at all. The wildcard "*" is intentionally never used so that
// authenticated cross-origin requests cannot come from arbitrary sites (#3).
// Credentialed CORS (#460 SEC-4A): an explicitly allowed origin also receives
// Access-Control-Allow-Credentials so the Web refresh cookie can ride the
// dev-shape cross-origin fetch (localhost:5173 → localhost:8080). A foreign
// origin never gets the pair — reflect + credentials together would be the
// classic wildcard-credentials hole, and "*" + credentials is unreachable by
// construction.
func CORSMiddleware(allowedOrigins []string) func(http.Handler) http.Handler {
	allow := make(map[string]struct{}, len(allowedOrigins))
	for _, o := range allowedOrigins {
		allow[strings.TrimSpace(o)] = struct{}{}
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			origin := r.Header.Get("Origin")
			// Vary is set regardless so caches don't pin a response to one origin.
			w.Header().Add("Vary", "Origin")
			if origin != "" {
				if _, ok := allow[origin]; ok {
					w.Header().Set("Access-Control-Allow-Origin", origin)
					w.Header().Set("Access-Control-Allow-Credentials", "true")
				}
			}
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
			// X-Granete-CSRF is the required non-simple custom header of the
			// cookie-authenticated refresh/logout commands (SEC-4A CSRF
			// boundary); listing it makes the preflight pass only for clients
			// that send exactly that header.
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Request-ID, If-Match, Idempotency-Key, "+csrfHeaderName)
			w.Header().Set("Access-Control-Expose-Headers", "X-Request-ID, ETag, Idempotency-Replayed")
			w.Header().Set("Access-Control-Max-Age", "600")

			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}

			next.ServeHTTP(w, r)
		})
	}
}

// AuthMiddleware validates the Bearer JWT under the exact HS256 policy
// (#460), re-loads the user from the DB to refresh active/platform flags,
// re-resolves the live membership when the token carries an organization scope
// (issue #16 pattern, ADR-0004), resolves the ver5 session registry row and
// puts claims in the request context. Failure responses are JSON and never
// leak parser/DB errors to the client.
func AuthMiddleware(tokens *auth.Authority, users MembershipLookup) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			authHeader := r.Header.Get("Authorization")
			if authHeader == "" {
				respondWithError(w, http.StatusUnauthorized, "missing authorization header")
				return
			}

			parts := strings.SplitN(authHeader, " ", 2)
			if len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") || strings.TrimSpace(parts[1]) == "" {
				respondWithError(w, http.StatusUnauthorized, "invalid authorization header")
				return
			}

			claims, err := tokens.Validate(strings.TrimSpace(parts[1]))
			if err != nil {
				// Generic message: never echo the parser error back to the client.
				respondWithError(w, http.StatusUnauthorized, "invalid token")
				return
			}

			// #955: Re-read user flags from DB before constructing the actor or
			// opening the tenant transaction. The transactional app.platform_admin
			// marker and account active status must reflect live DB truth rather
			// than potentially revoked or stale JWT claims.
			if users != nil {
				u, err := users.GetUserByID(r.Context(), claims.UserID)
				if err != nil || u == nil || u.AccountStatus != domain.AccountStatusActive {
					respondWithError(w, http.StatusUnauthorized, "invalid token")
					return
				}
				claims.Email = u.Email
				claims.PlatformAdmin = u.PlatformAdmin
			}

			actor := storage.TenantActor{
				OrganizationID: claims.OrgID,
				UserID:         claims.UserID,
				PlatformAdmin:  claims.PlatformAdmin,
			}
			if claims.Support != nil {
				actor.SupportSessionID = claims.Support.SessionID
			}
			if runner, ok := users.(tenantTransactionRunner); ok {
				buffer := &captureWriter{header: make(http.Header)}
				err := runner.WithinTenantTx(r.Context(), actor, func(txCtx context.Context) error {
					// #1833 A5: a savepoint between the tenant set-up and
					// the handler. A refusal (4xx) rolls the handler's
					// writes back to it; only queued failure evidence and an
					// idempotent command's own receipt survive.
					ctx, err := storage.BeginRequestScope(txCtx)
					if err != nil {
						return err
					}
					serveAuthenticatedRequest(buffer, r.WithContext(ctx), next, users, claims, actor)
					if buffer.status >= http.StatusInternalServerError && !buffer.commitFailureAudit {
						if requestCanceledByClient(r) {
							logClientCanceledTenantRequest(r, "handler")
							return errTenantHandlerFailure
						}
						// The captured response is discarded below and replaced
						// by the generic transaction failure, so log what the
						// handler actually rendered — its envelope carries the
						// real cause and the sentinel alone does not (#964
						// seed diagnosis: a 500 with no attributable origin).
						slog.Error("tenant handler rendered error response",
							"op", "tenant transaction",
							"status", buffer.status,
							"body", capturedBodyForLog(buffer.body.String()),
							"path", r.URL.Path,
							"request_id", RequestIDFromContext(r.Context()))
						return errTenantHandlerFailure
					}
					refused := buffer.status >= http.StatusBadRequest && !buffer.commitFailureAudit
					return storage.FinishRequestScope(ctx, refused)
				})
				if err != nil {
					// #1645: the client abandoned the request (its fetch was
					// aborted), so the transaction rolled back and nobody reads
					// a response. Logging it as an internal 500 buried real
					// failures under cancellation noise in the browser gate.
					if requestCanceledByClient(r) {
						logClientCanceledTenantRequest(r, "commit")
						return
					}
					// Deferred Team constraints fire on transaction commit, after the
					// handler has rendered into the capture writer. Preserve their typed
					// public contract instead of returning a generic transaction error.
					if eventType := teamInvariantAuditEvent(err); eventType != "" {
						if recorder, ok := users.(interface {
							RecordTeamInvariantBlocked(context.Context, string, string, string, string, string, string) error
						}); ok {
							if auditErr := recorder.RecordTeamInvariantBlocked(r.Context(), claims.OrgID, claims.UserID, eventType, r.URL.Path, clientIP(r), RequestIDFromContext(r.Context())); auditErr != nil {
								respondWithInternalError(w, auditErr, "team invariant audit")
								return
							}
						}
					}
					if respondWithTeamInvariantError(w, err) {
						return
					}
					// #1398: a statement the handler already answered with a 4xx
					// (e.g. a duplicate id surfaced as 409) aborted the tenant
					// transaction; the trailing COMMIT then fails with pgx's
					// "commit unexpectedly resulted in rollback". The transaction
					// rolls back either way and PostgreSQL rejects every statement
					// after the abort, so the handler's rendered 4xx is the honest
					// response — flush it instead of replacing it with a generic
					// 500. Commit failures under a 2xx/5xx keep the old behavior.
					if buffer.status >= http.StatusBadRequest && buffer.status < http.StatusInternalServerError && isCommitRolledBack(err) {
						slog.Error("tenant transaction was already aborted by the handler's statement; flushing its rendered response",
							"op", "tenant transaction",
							"status", buffer.status,
							"body", capturedBodyForLog(buffer.body.String()),
							"path", r.URL.Path,
							"request_id", RequestIDFromContext(r.Context()))
						flushCapturedResponse(w, buffer)
						return
					}
					respondWithInternalError(w, err, "tenant transaction")
					return
				}
				flushCapturedResponse(w, buffer)
				return
			}

			serveAuthenticatedRequest(w, r, next, users, claims, actor)
		})
	}
}

func serveAuthenticatedRequest(
	w http.ResponseWriter,
	r *http.Request,
	next http.Handler,
	users MembershipLookup,
	claims *auth.Claims,
	actor storage.TenantActor,
) {

	// Re-read active/platform flags from DB so deactivation and staff
	// changes take effect immediately instead of waiting for token
	// expiry (issue #16). users.role is deprecated: memberships are
	// the source of truth for roles (ADR-0004).
	if users != nil {
		u, err := users.GetUserByID(r.Context(), claims.UserID)
		if err != nil || u == nil || u.AccountStatus != domain.AccountStatusActive {
			respondWithError(w, http.StatusUnauthorized, "invalid token")
			return
		}
		claims.Email = u.Email
		claims.PlatformAdmin = u.PlatformAdmin
		// Carry the refreshed flag into the actor: SetTenantActor re-applies
		// it to app.platform_admin inside the running transaction, and the
		// actor captured from the token before this refresh would otherwise
		// leave a revoked platform admin writing with a stale marker.
		actor.PlatformAdmin = claims.PlatformAdmin

		// #460/SEC-1: ver5 tokens are bounded by the server-side session
		// registry. The row is resolved live on every request: revocation or
		// absolute expiry cuts access immediately even with an unexpired JWT,
		// the registry's client type must match the token's transport, and the
		// token's scope must still be the session's CURRENT scope — a bearer
		// for organization A stops validating the moment select-org switches
		// the session to B. A store that cannot resolve sessions fails CLOSED
		// for registry-bound tokens.
		if claims.Sid != "" {
			lookup, ok := users.(authSessionLookup)
			if !ok {
				respondWithError(w, http.StatusUnauthorized, "invalid token")
				return
			}
			session, err := lookup.GetAuthSessionForRequest(r.Context(), claims.Sid, claims.UserID)
			if err != nil || session == nil {
				respondWithError(w, http.StatusUnauthorized, "invalid token")
				return
			}
			if session.RevokedAt != nil || !session.AbsoluteExpiresAt.After(time.Now()) {
				respondWithAPIError(w, http.StatusUnauthorized, openapi.ApiErrorCodeSessionRevoked, "La sesión ya no está activa. Iniciá sesión de nuevo.", nil)
				return
			}
			if session.ClientType != expectedSessionClientType(claims) || !sessionScopeMatchesClaims(claims, session) {
				respondWithError(w, http.StatusUnauthorized, "invalid token")
				return
			}
		}

		// Live organization scope: the token names the organization,
		// but membership roles and the organization's active flag are
		// re-read from the DB — a revoked membership or a suspended
		// organization cuts access on the next request, not at expiry.
		if claims.Support != nil {
			// Support session: platform staff acting as admin of one
			// organization. The session row is re-validated per
			// request — logout/expiry cut access immediately. The
			// actor stays the platform admin (UserID/Email claims).
			if !claims.PlatformAdmin {
				respondWithError(w, http.StatusUnauthorized, "invalid token")
				return
			}
			ss, err := users.GetOpenSupportSession(r.Context(), claims.Support.SessionID)
			if err != nil || ss == nil ||
				ss.ID != claims.Support.SessionID ||
				ss.OrganizationID != claims.OrgID ||
				ss.PlatformAdminUserID != claims.UserID ||
				ss.EndedAt != nil || !ss.ExpiresAt.After(time.Now()) ||
				ss.OrganizationCredentialVersion != claims.Support.OrganizationCredentialVersion ||
				ss.LiveOrganizationStatus != domain.OrganizationStatusActive ||
				ss.LiveOrganizationCredentialVersion != ss.OrganizationCredentialVersion {
				respondWithError(w, http.StatusUnauthorized, "invalid token")
				return
			}
			claims.Roles = []string{string(domain.RoleAdmin)}
			claims.Role = string(domain.RoleAdmin)
		} else if claims.OrgID != "" {
			m, err := users.GetActiveMembership(r.Context(), claims.UserID, claims.OrgID)
			if err != nil || m == nil || m.Status != domain.MembershipStatusActive || m.Organization.Status != domain.OrganizationStatusActive || len(m.Roles) == 0 ||
				m.ID != claims.MembershipID || m.CredentialVersion != claims.MembershipCredentialVersion ||
				m.Organization.CredentialVersion != claims.OrganizationCredentialVersion ||
				(m.SessionsRevokedAt != nil && !claims.AuthStartedAt.Time.After(*m.SessionsRevokedAt)) {
				respondWithError(w, http.StatusUnauthorized, "invalid token")
				return
			}
			roles := make([]string, len(m.Roles))
			for i, r := range m.Roles {
				roles[i] = string(r)
			}
			claims.Roles = roles
			claims.Role = auth.PrimaryRole(roles)
			actor.MembershipID = m.ID
			if setter, ok := users.(tenantActorSetter); ok {
				ctx, err := setter.SetTenantActor(r.Context(), actor)
				if err != nil {
					respondWithInternalError(w, err, "tenant actor")
					return
				}
				r = r.WithContext(ctx)
			}
		} else {
			// Org-less tokens carry NO business scope and NO roles
			// (fail-closed, ADR-0005): platform staff use the console
			// routes only; everyone else must select an organization
			// before any data access (enforced below).
			claims.Roles = nil
			claims.Role = ""
		}
	}

	// #460 SEC-6 least privilege: the SketchUp extension bearer is DENIED BY
	// DEFAULT. Its authenticated surface is exactly the plugin's read-only
	// furniture/media contract plus the explicit stateless POST allowlist
	// below. Team administration, session/device management, organization
	// mutation, platform and support surfaces answer 403 for this credential
	// class even when the owner's roles or platform flag would otherwise
	// allow them — the extension credential is never an administration
	// credential. #477 coordinates this capability model with #460.
	if claims.Client == auth.ExtensionClient && !extensionClientMayAccess(r.Method, r.URL.Path) {
		respondWithError(w, http.StatusForbidden, "el token de la extensión solo accede al catálogo y autoría de Granete")
		return
	}

	// Business data requires an explicit organization scope (ADR-0005
	// fail-closed): org-less tokens (platform staff between support
	// sessions, users mid org-selection) may only reach platform routes,
	// canonical organization commands, and auth endpoints. Without this
	// gate the storage layer's database context would otherwise be empty,
	// and every RLS policy must remain fail-closed.
	if claims.OrgID == "" &&
		!strings.HasPrefix(r.URL.Path, "/api/platform/") &&
		r.URL.Path != "/api/organizations" &&
		!strings.HasPrefix(r.URL.Path, "/api/organizations/") &&
		!strings.HasPrefix(r.URL.Path, "/api/auth/") {
		respondWithError(w, http.StatusForbidden, "elegí un taller para continuar")
		return
	}

	ctx := context.WithValue(r.Context(), UserContextKey, claims)
	ctx = storage.WithTenantActorCtx(ctx, actor)
	next.ServeHTTP(w, r.WithContext(ctx))
}

// expectedSessionClientType derives the registry client type a token's
// transport must map to. A mismatch (web token resolved against a sketchup
// session row, etc.) is a credential-class confusion and fails closed.
func expectedSessionClientType(claims *auth.Claims) domain.SessionClientType {
	if claims.Support != nil {
		return domain.SessionClientSupport
	}
	switch claims.Transport {
	case "mobile":
		return domain.SessionClientMobile
	case "sketchup":
		return domain.SessionClientSketchup
	default:
		return domain.SessionClientWeb
	}
}

// sessionScopeMatchesClaims makes the registry the authority of the CURRENT
// scope (ADR-0007): the token must carry exactly the scope the session row
// holds right now. One session has one current scope, so select-org's in-place
// update invalidates every previously issued bearer of the previous scope
// immediately — no second generation counter is needed. Support tokens match
// their linked support session and organization and never carry a normal
// membership; an org-less token is valid only while the session is still in
// its selection phase.
func sessionScopeMatchesClaims(claims *auth.Claims, session *domain.AuthSession) bool {
	if claims.Support != nil {
		return session.MembershipID == nil &&
			session.ActiveOrganizationID != nil && *session.ActiveOrganizationID == claims.Support.OrgID &&
			session.SupportSessionID != nil && *session.SupportSessionID == claims.Support.SessionID
	}
	if claims.OrgID == "" {
		return session.MembershipID == nil && session.ActiveOrganizationID == nil
	}
	return session.MembershipID != nil && *session.MembershipID == claims.MembershipID &&
		session.ActiveOrganizationID != nil && *session.ActiveOrganizationID == claims.OrgID
}

// AdminMiddleware wraps AuthMiddleware and requires the live DB role to be admin.
func AdminMiddleware(tokens *auth.Authority, users MembershipLookup) func(http.Handler) http.Handler {
	authMW := AuthMiddleware(tokens, users)
	return func(next http.Handler) http.Handler {
		return authMW(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			claims, ok := r.Context().Value(UserContextKey).(*auth.Claims)
			if !ok || claims == nil || !domain.AnyRole(actorRoles(claims), func(rl domain.UserRole) bool {
				return rl == domain.RoleAdmin
			}) {
				respondWithError(w, http.StatusForbidden, "admin access required")
				return
			}
			next.ServeHTTP(w, r)
		}))
	}
}

// RoleMiddleware wraps AuthMiddleware and requires the live DB role to be one of the allowed roles.
func RoleMiddleware(tokens *auth.Authority, users MembershipLookup, allowedRoles ...domain.UserRole) func(http.Handler) http.Handler {
	authMW := AuthMiddleware(tokens, users)
	roleSet := make(map[string]struct{}, len(allowedRoles))
	for _, r := range allowedRoles {
		roleSet[string(r)] = struct{}{}
	}
	return func(next http.Handler) http.Handler {
		return authMW(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			claims, ok := r.Context().Value(UserContextKey).(*auth.Claims)
			if !ok || claims == nil {
				respondWithError(w, http.StatusUnauthorized, "unauthorized")
				return
			}
			allowed := false
			for _, rl := range actorRoles(claims) {
				if _, ok := roleSet[string(rl)]; ok {
					allowed = true
					break
				}
			}
			if !allowed {
				respondWithError(w, http.StatusForbidden, "insufficient permissions")
				return
			}
			next.ServeHTTP(w, r)
		}))
	}
}

// ipRateLimiter manages token buckets with active TTL eviction to prevent memory leaks.
type ipRateLimiter struct {
	mu       sync.Mutex
	rps      rate.Limit
	burst    int
	limiters map[string]*ipBucket
}

type ipBucket struct {
	limiter  *rate.Limiter
	lastSeen time.Time
}

func newIPRateLimiter(rps float64, burst int) *ipRateLimiter {
	return &ipRateLimiter{
		rps:      rate.Limit(rps),
		burst:    burst,
		limiters: make(map[string]*ipBucket),
	}
}

func (rl *ipRateLimiter) get(ip string) *rate.Limiter {
	rl.mu.Lock()
	defer rl.mu.Unlock()

	now := time.Now()

	// Opportunistic purge if map size grows large (e.g. > 1024 IPs)
	if len(rl.limiters) > 1024 {
		for k, b := range rl.limiters {
			if now.Sub(b.lastSeen) > 10*time.Minute {
				delete(rl.limiters, k)
			}
		}
	}

	b, exists := rl.limiters[ip]
	if !exists {
		b = &ipBucket{
			limiter: rate.NewLimiter(rl.rps, rl.burst),
		}
		rl.limiters[ip] = b
	}
	b.lastSeen = now
	return b.limiter
}

// RateLimitMiddleware applies a per-client-IP token bucket. Requests exceeding
// the rate get 429 Too Many Requests with a Retry-After hint (#6).
//
// Intended for sensitive endpoints (login, register) to blunt brute-force and
// credential-stuffing attacks.
func RateLimitMiddleware(rps float64, burst int) func(http.Handler) http.Handler {
	rl := newIPRateLimiter(rps, burst)

	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			lim := rl.get(clientIP(r))
			if !lim.Allow() {
				retryAfter := int(lim.Reserve().Delay().Seconds())
				if retryAfter < 1 {
					retryAfter = 1
				}
				w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
				respondWithError(w, http.StatusTooManyRequests, "too many requests, slow down")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// clientIP resolves the requesting client's IP for rate limiting and audit
// (SEC-8, #1191). The direct peer is the client BY DEFAULT: X-Forwarded-For
// and X-Real-IP are honored only when the direct peer is a configured trusted
// proxy (TrustedProxyMiddleware), so a spoofed header from an untrusted
// client can no longer rotate rate-limit buckets or poison audit IPs.
// Behind a trusted proxy, the rightmost untrusted XFF hop wins; if every hop
// is trusted, the leftmost is the origin client. A malformed hop degrades to
// the peer — fail closed, never to an unverifiable value.
func clientIP(r *http.Request) string {
	remote := remoteHost(r)
	trusted := trustedProxiesFromContext(r)
	if !ipInTrusted(remote, trusted) {
		// The peer is not a trusted proxy: the peer IS the client, whatever
		// the forwarded headers claim.
		return remote
	}
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		hops := strings.Split(xff, ",")
		for i := len(hops) - 1; i >= 0; i-- {
			candidate := strings.TrimSpace(hops[i])
			ip := net.ParseIP(candidate)
			if ip == nil {
				// A malformed entry breaks the verifiable chain: degrade to
				// the (trusted) peer instead of trusting later entries.
				return remote
			}
			if ipInTrusted(ip.String(), trusted) {
				continue
			}
			return ip.String()
		}
		// Every hop is a trusted proxy: the leftmost entry is the origin.
		if origin := net.ParseIP(strings.TrimSpace(hops[0])); origin != nil {
			return origin.String()
		}
		return remote
	}
	if xri := strings.TrimSpace(r.Header.Get("X-Real-IP")); xri != "" {
		if ip := net.ParseIP(xri); ip != nil {
			return ip.String()
		}
	}
	return remote
}

// remoteHost extracts the host part of the request's direct peer address.
func remoteHost(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return strings.TrimSpace(r.RemoteAddr)
	}
	return strings.TrimSpace(host)
}

type trustedProxiesContextKey struct{}

// TrustedProxyMiddleware installs the SEC-8 trusted-proxy policy for the
// request: the CIDRs of reverse proxies allowed to speak for clients via
// forwarded headers. With no policy configured the middleware installs
// nothing and clientIP trusts only the direct peer — an unset deployment is
// fail-closed by construction, never header-trusting by accident.
func TrustedProxyMiddleware(cidrs []*net.IPNet) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if len(cidrs) == 0 {
				next.ServeHTTP(w, r)
				return
			}
			ctx := context.WithValue(r.Context(), trustedProxiesContextKey{}, cidrs)
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

func trustedProxiesFromContext(r *http.Request) []*net.IPNet {
	cidrs, _ := r.Context().Value(trustedProxiesContextKey{}).([]*net.IPNet)
	return cidrs
}

// ipInTrusted reports whether the (dotted, port-less) address falls inside
// any configured trusted-proxy CIDR. An unparseable address is never trusted.
func ipInTrusted(address string, trusted []*net.IPNet) bool {
	ip := net.ParseIP(address)
	if ip == nil {
		return false
	}
	for _, cidr := range trusted {
		if cidr != nil && cidr.Contains(ip) {
			return true
		}
	}
	return false
}

// extensionTokenMayPost is the explicit POST capability allowlist for
// long-lived SketchUp extension tokens. Adding an entry is a deliberate
// capability grant that must cite its owning issue; everything else stays
// read-only for those tokens.
// extensionClientGetPrefixes is the ONLY read surface the SketchUp bearer
// may reach: the furniture catalog (definitions + resolved layouts) and
// catalog media reads, plus the exact Project/Design discovery reads the model
// binding needs. Everything else — team, sessions, devices, organizations,
// platform — is out of the extension's contract.
var extensionClientGetPrefixes = []string{
	"/api/furniture/",
	"/api/media",
}

// #388 / DT-4 model binding: the plugin must pick the exact Project/Design
// to bind from authoritative lists (no raw UUID paste, no filename/path
// inference). These canonical read endpoints are the narrow discovery
// surface for that picker — the same DTOs the web workspace consumes, never
// a parallel read model.
var extensionClientExactGetPaths = map[string]struct{}{
	"/api/projects":            {},
	"/api/customers/summaries": {},
	// #821: own current-session identity only; the full web /auth/me stays denied.
	"/api/auth/sketchup/profile": {},
}

var extensionClientGetPatterns = []*regexp.Regexp{
	// #1102 LIB-AUTH Slice D: the published-release consumer contract — the
	// plugin pins a release (LibraryStore) and syncs its content. READ-ONLY
	// published-release surface only: current discovery, exact release,
	// manifest and content-addressed blobs. Drafts stay unreachable for
	// extension tokens (RLS hides them; these patterns match published reads).
	regexp.MustCompile(`^/api/manufacturing-libraries/standard/releases/current$`),
	regexp.MustCompile(`^/api/manufacturing-libraries/standard/releases/[^/]+$`),
	regexp.MustCompile(`^/api/manufacturing-libraries/standard/releases/[^/]+/manifest$`),
	regexp.MustCompile(`^/api/manufacturing-libraries/standard/releases/[^/]+/resources/[^/]+/blobs/[^/]+$`),
	// Project designs list only (exact project prefix is intentionally NOT
	// granted: manufacturing/project reads stay out of the extension scope).
	regexp.MustCompile(`^/api/projects/[^/]+/designs$`),
	// #389 / DT-5 Project Furniture panel: the plugin lists the connected
	// project's furniture instances (with the server-computed presentation
	// block) and reads the design working copy to derive pending/placed per
	// furnitureInstanceId. Read-only; identity creation stays #390 and is NOT
	// granted here.
	regexp.MustCompile(`^/api/projects/[^/]+/furniture-instances$`),
	// #677: read-only commercial projection for the exact connected
	// Project/Design. The server remains the pricing authority; the extension
	// receives no broader project, quote, or commercial mutation access.
	regexp.MustCompile(`^/api/projects/[^/]+/designs/[^/]+/commercial-projection$`),
	regexp.MustCompile(`^/api/designs/[^/]+/working-copy$`),
	// #784 R1/R3: read-only material provenance and inheritance read model for the SketchUp Inspector.
	regexp.MustCompile(`^/api/designs/[^/]+/working-copy/material-provenance$`),
	// #1252: read-only consumed hardware option groups for the Inspector card.
	regexp.MustCompile(`^/api/designs/[^/]+/hardware-option-groups$`),
	// #1137 / #1261: the design opening lane — read-only state+resolution for
	// the exact connected design, plus the org's opening capabilities and
	// profile catalog that feed the card's filtered options.
	regexp.MustCompile(`^/api/designs/[^/]+/opening$`),
	regexp.MustCompile(`^/api/catalog/opening-capabilities$`),
	regexp.MustCompile(`^/api/catalog/opening-profiles$`),
	// #668: read hardware asset details and revision list for visual mount-frame preparation.
	regexp.MustCompile(`^/api/hardware-assets/[^/]+$`),
	// #1535 AGARRE-4a: the project grip state (snapshot + per-furniture
	// report) and the offered grip styles feed the Inspector's «Agarre del
	// proyecto» section — read-only; writes ride the PUT allowlist below.
	regexp.MustCompile(`^/api/projects/[^/]+/grip$`),
	regexp.MustCompile(`^/api/catalog/grip-styles$`),
}

// extensionClientMayAccess is the deny-by-default boundary for the SketchUp
// extension credential: reads limited to the plugin surface above, writes
// limited to the explicit POST/PUT allowlists, every other verb denied.
func extensionClientMayAccess(method, path string) bool {
	switch method {
	case http.MethodGet, http.MethodHead:
		for _, prefix := range extensionClientGetPrefixes {
			if strings.HasPrefix(path, prefix) {
				return true
			}
		}
		if _, ok := extensionClientExactGetPaths[path]; ok {
			return true
		}
		for _, pattern := range extensionClientGetPatterns {
			if pattern.MatchString(path) {
				return true
			}
		}
		return false
	case http.MethodPost:
		if _, ok := extensionTokenMayPostPaths[path]; ok {
			return true
		}
		for _, pattern := range extensionTokenMayPostPatterns {
			if pattern.MatchString(path) {
				return true
			}
		}
		return false
	case http.MethodPut:
		for _, pattern := range extensionTokenMayPutPatterns {
			if pattern.MatchString(path) {
				return true
			}
		}
		return false
	default:
		return false
	}
}

var extensionTokenMayPostPaths = map[string]struct{}{
	// #1830: /api/auth/refresh is NOT here. The extension renews its bearer
	// only through /api/auth/devices/token with its device secret.
	// #477 rich authoring resolve: semantic authoring intent is a structured
	// body, so it cannot ride the query string (the negative proof forbids
	// ?shelf.../?hinge... keys). The resolve is stateless and creates no
	// business records; it still passes the same auth/license gates as every
	// furniture endpoint. Full session/capability hardening is #460's scope.
	"/api/furniture/authoring/resolve": {},
	// #460 SEC-3: the SketchUp dialog mints short-lived read-only media
	// grants for files the extension token can already GET. The response
	// contains only signed read URLs — no session credential, no mutation.
	"/api/media:authorize": {},
	// #718: one exact atomic Customer?/Project/Design bootstrap command. It
	// cannot be widened to legacy Customer or Project creation endpoints.
	"/api/projects:bootstrap-design": {},
}

// Parameterized POST surface for the extension credential. Each entry is an
// exact capability grant with an owning issue; no neighboring legacy or
// lifecycle route is implied.
var extensionTokenMayPostPatterns = []*regexp.Regexp{
	// #388 / DT-4: authoritative validation of a SketchUp model binding
	// candidate. Stateless read over the org/project/design working truth —
	// it creates no business records and mutates nothing; binding itself
	// stays client-side model metadata until #392/#499 publish flows.
	regexp.MustCompile(`^/api/projects/[^/]+/designs/[^/]+/binding:validate$`),
	// #499 / DT-SU-1: exchange a one-time pairing code for the exact
	// authorized Project/Design context. Consumes the grant's own row only
	// (one-time, TTL'd, hash-only); the web-session surface can never
	// exchange, and the code never rides any URL.
	regexp.MustCompile(`^/api/design-pairing-grants:exchange$`),
	// #499 Slice 3: exchanged→confirmed transition proving the canonical
	// model binding was persisted with the exact pinned identity. Device-only
	// and scoped to the exchanging session; carries exact IDs, never model data.
	regexp.MustCompile(`^/api/design-pairing-grants/[^/]+:confirm$`),
	// #390 / DT-6: catalog design-first creation of a project furniture
	// identity. Allocates authoritative identity (origin='design') for the bound
	// project before SketchUp places the physical component.
	regexp.MustCompile(`^/api/projects/[^/]+/furniture-instances$`),
	// #391 / DT-7: duplicate an existing project furniture instance from SketchUp.
	// Allocates authoritative identity (origin='duplicate', origin_furniture_instance_id=source)
	// for the bound project when a managed unit is copied in the host.
	regexp.MustCompile(`^/api/projects/[^/]+/furniture-instances/[^/]+:duplicate$`),
	// #1177: the panel's explicit "Quitar del proyecto" — the terminal :remove
	// lifecycle command. Same command class as the #391 duplicate grant: the
	// backend owns every lifecycle guard (If-Match, owner scope, live roles,
	// audit); the grant only lets the extension bearer REACH them. No other
	// lifecycle route is implied — quote commands stay denied.
	regexp.MustCompile(`^/api/furniture-instances/[^/]+:remove$`),
	// #718 consumes #717's Q1-only command with the exact Project/Design
	// working-version tokens. Quote lifecycle commands remain denied.
	regexp.MustCompile(`^/api/projects/[^/]+/designs/[^/]+/quote-revisions$`),
	// #392 / DT-8 staged revision publication. prepare/finalize are durable
	// idempotent commands (RequireIdempotency at the route); the artifact
	// upload mints staging metadata only — a revision becomes `published`
	// exclusively at finalize after full server-side re-validation.
	regexp.MustCompile(`^/api/designs/[^/]+/publish:prepare$`),
	regexp.MustCompile(`^/api/designs/[^/]+/publish/[^/]+/artifacts/(model|manifest|preview)$`),
	regexp.MustCompile(`^/api/designs/[^/]+/publish/[^/]+:finalize$`),
	// #392: mint short-lived read grants for artifacts the extension token
	// can already GET — read-only, no mutation.
	regexp.MustCompile(`^/api/designs/[^/]+/revisions/[^/]+/artifacts/(model|manifest|preview):authorize$`),
	// #668: mint short-lived read grants for hardware asset revisions the extension
	// token can already resolve — read-only grant, no mutation.
	regexp.MustCompile(`^/api/hardware-assets/[^/]+/revisions/[^/]+:authorize$`),
	// #668: derive a new immutable hardware asset revision with updated MountFrame,
	// reusing existing server-side bytes and metadata. Narrow capability; requires
	// RoleCanMutateCatalog and tenant scope.
	regexp.MustCompile(`^/api/hardware-assets/[^/]+/revisions:derive$`),
	// #784 / R4: definition-aware material composition for new furniture insertions.
	regexp.MustCompile(`^/api/designs/[^/]+/effective-materials$`),
}

// Parameterized PUT surface for the extension credential (#389 / DT-5). This
// is the extension's ONLY write capability, and it is deliberately narrow:
// placing an EXISTING Project FurnitureInstance appends/merges its working
// item into the design working copy. It never allocates business identity —
// POST /api/projects/{id}/furniture-instances (catalog insertion, #390) stays
// denied for the extension credential.
var extensionTokenMayPutPatterns = []*regexp.Regexp{
	regexp.MustCompile(`^/api/designs/[^/]+/working-copy$`),
	// #1137: the opening card's Aplicar — surgical write of the design's
	// opening selection (capabilities + catalog validated server-side, 422
	// with the stable reason on refusal).
	regexp.MustCompile(`^/api/designs/[^/]+/opening$`),
	// #1535 AGARRE-4a: the Inspector's grip intents — project style pick and
	// per-furniture override snapshots (server-authoritative freeze + If-Match
	// on the project grip version; 412/422 typed refusals).
	regexp.MustCompile(`^/api/projects/[^/]+/grip$`),
	regexp.MustCompile(`^/api/projects/[^/]+/grip/furniture$`),
}

func extensionTokenMayPost(path string) bool {
	_, ok := extensionTokenMayPostPaths[path]
	return ok
}

// flushCapturedResponse replays the buffered handler response onto the real
// writer: the tenant-transaction middleware renders into a capture buffer so
// a commit failure can still decide what the client finally sees.
func flushCapturedResponse(w http.ResponseWriter, buffer *captureWriter) {
	for key, values := range buffer.header {
		w.Header()[key] = append([]string(nil), values...)
	}
	status := buffer.status
	if status == 0 {
		status = http.StatusOK
	}
	w.WriteHeader(status)
	_, _ = w.Write(buffer.body.Bytes())
}

// isCommitRolledBack reports whether err is pgx's "commit unexpectedly
// resulted in rollback": COMMIT ran on a transaction a failed statement had
// already aborted. pgx does not export a sentinel for it, so the message is
// the contract (same approach as the storage "not found" matching).
func isCommitRolledBack(err error) bool {
	return err != nil && strings.Contains(err.Error(), "commit unexpectedly resulted in rollback")
}

// requestCanceledByClient reports whether the request context was canceled
// because the client went away (aborted fetch, closed tab). A server-side
// deadline (context.DeadlineExceeded) is NOT a client cancellation and keeps
// the internal-error path.
func requestCanceledByClient(r *http.Request) bool {
	return errors.Is(r.Context().Err(), context.Canceled)
}

// logClientCanceledTenantRequest records a client-canceled tenant request at
// INFO: the transaction rolled back and no response is delivered (#1645).
func logClientCanceledTenantRequest(r *http.Request, stage string) {
	slog.Info("tenant request canceled by client; transaction rolled back",
		"op", "tenant transaction",
		"stage", stage,
		"method", r.Method,
		"path", r.URL.Path,
		"request_id", RequestIDFromContext(r.Context()))
}
