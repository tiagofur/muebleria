# ADR-0007 — Bounded revocable sessions and client-specific credentials

- **Status:** Accepted (SEC-1, SEC-2A and SEC-2B integrated; SEC-3 and SEC-4A integrated; SEC-4B integrated; SEC-5 integrated; SEC-6 integrated; SEC-7 integrated; SEC-8 integrated (#1191); SEC-9 integrated)
- **Date:** 2026-08-31
- **Tracking:** #460 (tracker), #446 (program)
- **Extends:** ADR-0005 §7, ADR-0006 §11
- **Canonical detail:** `docs/architecture/organization-foundation-v2.md` §13

## Context

ADR-0005 defined JWT v2 with organization-scoped claims; #441/#445 fixed the
finite 18-hour workday session and rejected sliding refresh. The gaps that
#460 must close: no server-side session registry (revocation is only
membership/org-wide), one non-rotatable HMAC secret with no `iss`/`aud`/`kid`,
any-HMAC algorithm acceptance, session JWTs accepted in query strings, and no
MFA/step-up anywhere. F199 left the integration point ready: `SessionScope`
carries `absolute_expires_at` and its cache keys anticipate an authoritative
session id.

## Decision

### 1. Server-side session registry is the revocation and lifetime authority

Every login, refresh upgrade, select-org upgrade, invitation acceptance and
support start creates a row in `auth_sessions` (migration 000105) and mints a
version-5 token whose `sid` names it. The middleware resolves the row live on
every request: `revoked_at` or a passed `absolute_expires_at` invalidates the
token immediately even with an unexpired JWT, and the row's `client_type` must
match the token transport. The row keeps `absolute_expires_at = issued_at +
18h` (web/mobile; 30d SketchUp device policy; 2h support) — refresh never
extends it.

**Current-scope authority.** The registry row is also the authority of the
session's CURRENT scope, not just its lifetime: a ver5 token only validates
while its claims equal the row's scope exactly (org-less while the row is
org-less; `membership_id`+`organization_id` when scoped; the linked
`support_sessions` row and organization for support). select-org's in-place
update therefore invalidates every previously issued bearer of the previous
scope on the next request — one session, one current scope, no second
generation counter.

**Scope coherence is enforced by the database.** Composite foreign keys require
the membership to belong to the session's user and to the session's active
organization, and a scope-shape CHECK admits exactly three states: org-less
(both scope columns NULL), normal scoped (both set), support (organization +
support session set, membership NULL). The storage boundary translates FK/CHECK
violations into `ErrAuthSessionScopeIncoherent`.

**Classification:** platform-global under RLS, `self-or-platform` — the owning
user may read and update their rows, platform staff reach any row through
their explicit authority, and inserts must carry the owning user. Organization
administration of other members' sessions is deliberately NOT a tenant policy:
it arrives with the SEC-2 capability-checked command boundary. Registered in
the policy inventory; no DELETE grant — sessions end by revocation.

### 2. Exact JWT policy with key rotation

Tokens are HS256 only — the exact instance, not the HMAC family — and every
registered claim is REQUIRED and cross-checked for ver5: `iss` (`granete-api`,
override `JWT_ISSUER`), `aud` per client type
(`granete-web|mobile|sketchup|support`), `typ` (`access_web`, `access_mobile`,
`device_sketchup`, `support_access`), `sid`, `jti`, `sub` (== `user_id`), `exp`,
`nbf`, `iat`, `ver=5`, and a `kid` header resolving into a keyring
(`JWT_KEYRING`; single-secret deployments register `JWT_SECRET` under kid
`legacy`). The `kid` header itself is mandatory for every token, and a
malformed (non-string or empty) kid is
rejected outright, `iat` is validated against the clock (future `iat` fails)
in addition to being required, and `aud` must be exactly the single audience
of the token's client type. Absence of any claim fails closed — a correctly
signed token with stripped claims is not a credential, independent of what
the minting helpers emit. Rotation is zero-downtime: new tokens use the
active kid, validation accepts every registered kid, and removing a kid from
the ring revokes its tokens immediately.

### 3. Credential classes never interchange

`typ` and `aud` are validated against the token's own transport, and the
registry `client_type` is compared live. A web access token can never act as a
SketchUp device token, and neither can open a support session. Support
credentials additionally resolve their audited `support_sessions` row.

### 4. The ver4 transition is closed (SEC-9)

Version 4 bearers (no sid, no kid) were accepted while clients moved to ver5.
SEC-9 ended that window: `Validate` accepts version 5 only, a missing `kid` is
always rejected, and refresh/select-org no longer upgrade a session-less token.
Consequently every authenticated request resolves a live `auth_sessions` row; a
store that cannot resolve it fails closed. No production path has
minted ver4 since SEC-1 and such a token lived 30 days at most (SketchUp; 18h on
web and mobile), so a server updated within that window only asks its older
clients to sign in again.

`legacy` remains the key id of a single-secret deployment (`JWT_SECRET` without
`JWT_KEYRING`): its ver5 tokens carry `kid: legacy`, so rotating to a keyring
must register the old secret under that id or those tokens fail closed.

### 5. Session ids are public identity, never secrets

`session_id` is returned by login/select-org/refresh and exposed on
`/auth/me`'s `SessionScope` (required in both contracts since SEC-9). It replaces
F199's ephemeral cache generation so React server-state keys derive from the
authoritative session. A sid alone grants nothing: it must be paired with a
signed ver5 token whose claims the middleware revalidates.

### 6. Refresh credentials are opaque, hash-only and single-use

SEC-2A adds one refresh family per web/mobile `auth_session`. A credential is
32 cryptographically random bytes encoded as an opaque bearer; PostgreSQL
stores only an HMAC-SHA-256 verifier under the independent
`REFRESH_TOKEN_PEPPER`, never the raw value. The pepper is mandatory in
production, at least 32 bytes, and is not a JWT signing key. There is no
reversible lookup, bcrypt cost, query parameter transport or secret-bearing
audit field.

Rotation locks the presented credential row, then its family and session in a
single PostgreSQL transaction. The transaction revalidates account,
membership, organization and the credential epochs snapshotted by the family,
mints the capped access credential, inserts generation N+1, consumes N and
writes the durable security event before commit. Any callback, audit or commit
failure rolls the whole transition back, leaving N usable and N+1 absent.

The concurrency policy is deliberately strict: if two requests present N,
exactly one may create N+1. The second observes N consumed and is treated as
reuse; it atomically revokes the family and `auth_session`, so N+1 and every
still-unexpired access token from that session fail immediately. A refresh
expiry is exactly the session `absolute_expires_at`; access minting is also
explicitly capped there. No rotation creates a sliding lifetime.

`POST /api/auth/refresh` dispatches per transport (SEC-4A): the mobile JSON
body carries the opaque credential with `transport: "mobile"`; the Web rotates
bodyless through its HttpOnly cookie under the CSRF boundary. `POST
/api/auth/logout` is enumeration-safe and idempotent and revokes both family
and session from either the mobile body or the Web cookie. Web login and
invitation acceptance emit the first credential exclusively as the
`granete_web_refresh` cookie; React consumes the cookie flow in SEC-4B. The
legacy no-body access-bearer refresh branch remains a finite runtime-only
compatibility bridge for **support sessions only** (#1830 closed it for
SketchUp, see §13); web, mobile and SketchUp bearers are denied there, and it
is not the canonical OpenAPI operation.

Pepper rotation cannot re-key stored HMACs because the raw secrets do not
exist server-side. Rotate it as a credential-boundary event: revoke affected
sessions/families, deploy the new independent pepper, and require re-login.
Missing or weak configuration fails server startup.

### 7. Session directory and revocation boundaries preserve least privilege

SEC-2B exposes bounded, active-first directories and exact session revocation
for self, organization and platform through the generated OpenAPI contract.
Responses contain session identity, client type, timestamps, current/status flags,
a non-secret device hint and optional current organization/membership; they never
contain access or refresh credentials and are capped at 100 rows. Login, refresh,
logout and every session-directory response are `no-store`. Session-directory
routes require an Authorization header and reject the generic query-token fallback.

Self may enumerate and revoke only its own session rows. Organization admins use
the live `team:revoke_sessions` capability and an exact target membership inside
the active organization. Because `auth_sessions` and `auth_refresh_families` keep
FORCE RLS `self-or-platform`, organization access is implemented by narrow
`SECURITY DEFINER` list/command functions with fixed `search_path`, exact actor,
organization, membership, session and live role validation. Support sessions have
no membership and therefore are absent from organization member directories;
revoking an auth session does not close or reinterpret the separate
`support_sessions` business row. Platform authority remains explicit. Foreign and
missing session ids produce the same typed `SESSION_NOT_FOUND` response.

An exact revoke locks the session, monotonically revokes the session when open,
always CAS-revokes any still-open refresh family, and writes one critical audit
event in the same transaction if either row transitioned. This repairs the edge
where a session was already revoked but its family remained open; a later retry
changes neither timestamp nor audit. Concurrent commands produce one transition.
Failure updating the family or inserting audit rolls back both rows and leaves the
access and refresh credentials usable. Membership-wide revocation uses the same
atomic boundary so the membership credential epoch, every matching session and
every refresh family commit or roll back together. Idempotent command transactions
preserve the live membership actor used by database authorization.

### 8. Media reads use resource-scoped short-lived grants; the query-string session JWT is gone

SEC-3 removes the generic `?token=<session JWT>` authentication from the
middleware entirely: a session credential only travels as an Authorization
header, and every route — auth, business and media — answers 401 to a
session JWT in the URL (the explicit precedence is header-wins; the query
string never participates in session authentication).

Direct-URL media consumers (web `<img>`, SketchUp HtmlDialog webviews) that
motivated the historical fallback now use a dedicated `media_read` credential
class. `POST /api/media:authorize` authenticates a session (organization scope
required) and mints one signed grant per canonical catalog media filename that
physically exists under the caller's organization partition — typed resource
ids only, never an arbitrary URL/path to sign, and files of other tenants are
omitted so responses stay enumeration-safe. A grant carries
`ver=1|typ=media_read|iss=granete-media|aud=granete-media`, the exact
canonical resource key `media/<filename>` (in both `resource` and `sub`), the
owning `org_id`, `op=read`, mandatory `exp/nbf/iat/jti` and optional
`sid`/`uid` mint provenance. `GET /api/media/{name}` accepts exactly one of
two credential classes: a session Authorization header (full live policy) or
`?grant=<media_read>`; precedence is explicit (header present → grant ignored),
a grant naming any other file is a plain 404, and consumption is stateless —
the exact-resource and organization binding are signed material, not runtime
lookups.

Grants live 3 minutes and never exceed the minting session's absolute expiry
(cap = `auth_started_at` + the transport's session TTL), so a revoked session
can stop minting immediately while outstanding URLs decay within minutes at
most — the deliberate trade-off of a stateless signed read grant; the
observable signal without any stored secret is the authorize request itself.
Media responses stay `Cache-Control: private` (+`Vary: Authorization`) and
the authorize endpoint is `no-store`; a signed URL never turns a private file
into a public one, and the browser's freshness boundary never outlives the
credential: a grant-authorized read caps `max-age` at the signed grant's
remaining lifetime (≤ the 3-minute TTL) while session-header reads keep the
day-long private cache whose validity the live session re-establishes per
request. Grants are signed with the mandatory `MEDIA_SIGNING_KEY`
(≥ 32 bytes; boot fails closed), which shares no primitive with
`JWT_SECRET`/`JWT_KEYRING`/`REFRESH_TOKEN_PEPPER` — credential-class confusion
is rejected at the signature level on top of disjoint `iss`/`aud`/`typ`/`ver`.
React resolves media through a token-scoped in-memory cache (batched, deduped,
refreshed before expiry, dropped on logout/organization switch; never
persisted). The SketchUp webviews never receive the extension session
credential: Ruby exchanges it for per-file signed URLs and re-mints expired
grants on demand via the `refresh_media_url` callback. SketchUp's logger
redacts `grant=` query credentials like every other credential.

Remaining roadmap: SEC-5 Mobile credential migration, SEC-6 SketchUp device
credentials, SEC-7 MFA/step-up, SEC-8 trusted proxy/rate limits/account hardening,
SEC-9 final gate + ver4 EOL (all delivered; see the status line).

### 9. Web refresh credential travels only in a HttpOnly cookie (SEC-4A)

The Web transport's rotating refresh credential is the SAME SEC-2A opaque
single-use secret Mobile receives as JSON — only the transport differs. It is
delivered exclusively as `Set-Cookie: granete_web_refresh=<opaque>` on login,
invitation acceptance and every rotation, with `HttpOnly; SameSite=Strict;
Path=/api/auth`, host-only (no `Domain`), and `Secure` in production. It never
appears in a Web response body, URL, log or client store; the Web JSON carries
only the access token plus server-clock `access_expires_at` /
`absolute_session_expires_at` metadata so SEC-4B can schedule refresh without
decoding JWTs. Mobile keeps the body contract untouched until SEC-5; support
keeps the (now transport-restricted) bodyless bearer bridge, and SketchUp
renews only from its device secret (§13); invitation acceptance is Web
onboarding today and therefore cookie-based.

The cookie expiry is the auth session's `absolute_expires_at` — never
`now + TTL` — so every `Set-Cookie` in a family preserves the original login
deadline; the composite FK chain (sessions ← families ← credentials) makes that
bound a structural database invariant. select-org rotates nothing: the cookie
stays in its family and the in-place scope update redirects the next rotation
to the current organization. Logout takes the credential from the cookie,
applies the CSRF boundary, revokes family + session through SEC-2A, clears the
cookie with matching attributes only AFTER that revocation commits, and stays
enumeration-safe/idempotent. A credential-less logout is a mutation-free 200:
it neither revokes anything nor emits a deletion Set-Cookie, so a cross-site
form — which SameSite=Strict keeps from carrying the cookie — cannot force the
browser to drop it. Internal (5xx) failures of refresh or logout never touch
the cookie: the transaction rolled back, the presented credential is still
the live one, and a retry must be able to succeed; the cookie is only cleared
for terminal public refresh states or after a committed logout.

**CSRF boundary.** Cookie-authenticated refresh/logout require BOTH an
exactly-allowed `Origin` (the CORS allowlist — never a wildcard) and the
non-simple custom header `X-Granete-CSRF: 1`. A cross-site form can set
neither; CORS alone is not trusted as the defense. `Access-Control-Allow-Credentials:
true` is emitted only next to an exactly reflected allowed origin. Presenting
a JSON body together with the Web cookie is rejected as credential mixing
(fail closed), and the refresh dispatcher precedence is total: body → mobile,
bodyless+cookie → Web, bodyless+bearer → support only (#1830).

**Fail-closed configuration.** `GRANETE_ENV` is an explicit deployment signal
(`docker-compose.prod.yml` pins it to `production`, not overridable via `.env`).
`WEB_REFRESH_COOKIE_SECURE` is `auto` (default: Secure unless every CORS origin
is loopback HTTP — the local gate shape), `true`, or `false`; any resolution
that would ship an insecure Web refresh cookie under
`GRANETE_ENV=production` makes the server refuse to boot.

**Deferred to SEC-4B by design:** the React cutover (in-memory access token,
cookie bootstrap/refresh, cross-tab refresh serialization via
`navigator.locks`/`BroadcastChannel`, removal of the `granete_token`
localStorage bearer — old Web sessions re-login once), and the short Web
access-token TTL, which activates only when React can refresh automatically.
Server reuse detection stays STRICT: two tabs refreshing the same cookie
concurrently look like replay and revoke the family, so cross-tab
serialization is a hard SEC-4B prerequisite, never a server-side relaxation.

### 10. Web access credential lives only in tab memory (SEC-4B)

The Web cutover completes the SEC-4 transport split: a SHORT access bearer in
process/tab memory plus the SEC-4A HttpOnly rotating cookie as the only
persistent session. `granete_token` (and the legacy `muebles_token`/`granete_user`/
`muebles_user`) stop being an authority at boot: the migration destroys them
(`DELETE, NEVER SEND`) — never migrates — and a Web session without a valid
refresh cookie requires an explicit re-login by design.

**Short rolling web access.** `WebAccessTokenTTL = 15m`, computed from the MINT
instant (`min(now+15m, auth_sessions.absolute_expires_at)`), never from the
session origin — origin-derived arithmetic would mint already-expired tokens
after minute 15. The absolute bound is structural: every web mint path (login,
org-less login, select-org, invitation accept, cookie refresh) goes through
`IssueTransportTokenUntil`, and an unbounded web mint is a rejected
programming error. For Mobile (SEC-5), `MobileAccessTokenTTL` is also 15m,
but the session's absolute bound stays at T0+18h (`MobileSessionAbsoluteTTL`).
Refresh can never slide the absolute deadline — at the deadline the client purges
and shows login.

**Client architecture.** One canonical in-memory authority
(`webAuthRuntime`: web | support | anonymous, monotonic generation for
late-response guards) feeds a single authenticated fetch boundary
(`webAuthClient`): Authorization only for the exact API origin+base (external
URLs never receive the bearer), 401 → coordinated refresh → retry exactly
ONCE only when session id AND organization scope are unchanged — an org
switch or session replacement mid-request aborts the operation as a session
transition instead of replaying it under another tenant. Scheduling uses the
server-clock `access_expires_at` (refresh ≈2 min before expiry) plus
visibility/focus/online wake-ups; no fixed intervals, no refresh storms.

**Cross-tab serialization.** Every cookie rotation, logout and select-org runs
under one exclusive cross-tab mutation lock whose ONLY production mechanism is
`navigator.locks` (Web Locks API, lock `granete:web-session-mutation`). The
browser ties the lock's lifetime to the document: a suspended/frozen tab
KEEPS the lock (nobody else enters) and a dead tab releases it — exactly the
ownership semantics a cookie rotation needs. No TTL-based lease fallback
exists (neither localStorage read/write/verify — which two tabs can both win —
nor an IndexedDB record lease): a TTL cannot distinguish a dead holder from a
suspended one, and a takeover under expiry would re-create two coexisting
mutations, i.e. a false `REFRESH_REUSED` that revokes the whole family. If
Web Locks is unavailable, the mutation FAILS CLOSED and is not executed at
all — blocking one rotation on an incompatible browser is strictly better
than risking the session-wide revocation. Broadcasts carry only `{ type }`
signals (`session-replaced`, `session-ended`, `scope-changed`); tabs resolve
their own state from the cookie via bootstrap, never from a broadcast token. A
normal refresh reloads nothing. Support stays a distinct tab-local memory
credential: entry/exit never touches the Web cookie, a support 401 is never
retried under another credential class, and exit recovers the platform
session through cookie bootstrap.

**Replacement/scope-change ordering.** When a refresh reveals that the cookie
now represents a different session (new sid) or a different scope (same sid,
other user/org — identity is compared across sid + userId + organizationId,
never sid alone), the new credential is NOT installed by the refresh itself.
A transition owner runs first and must, in order: invalidate the old
credential and purge all of the old tenant's business state, and only then
install the new credential, fetch the authoritative `/auth/me` snapshot, and
let the new session become visible/usable. The original request that
triggered the refresh is never retried under the new credential, and the
ordering never depends on the (best-effort) BroadcastChannel signal.

**Failure honesty.** Refresh 5xx/network errors keep the local session (the
cookie survived server-side) with bounded retries; only terminal states
(`REFRESH_INVALID/EXPIRED/REVOKED/REUSED`) end it, each surfaced with its own
UX (expired / revoked / security). CSRF 403 fails closed with an explicit
configuration error. A failed server logout never claims success: the tab
purges immediately (data protection) but exposes a retry affordance and
suppresses cookie bootstrap until the server confirms, so the user's logout
intent cannot be silently undone.

### 11. Mobile refresh credential in SecureStore and short access in memory (SEC-5)

Mobile adopts the same in-memory `MobileAccessTokenTTL = 15m` short-lived access
as Web, but it has no cookie transport. The opaque refresh JSON body returned by
login is written to the platform's encrypted keystore (`SecureStore` in Expo).
Access credentials exist *only* in JavaScript memory.

**Best-effort Logout on SecureStore failure:** If login creates a session server-side 
but writing the refresh token to `SecureStore` fails, the client MUST perform a best-effort 
`/auth/logout` using the in-memory access token to revoke the orphaned server-side session, 
then throw to the UI so the user attempts login again. A local failure without revocation 
would leave an active, untracked session in the database.

**Cross-Org Boundaries on Refresh:** When `refreshSession()` fetches a new access token, 
it asserts that the `sessionId` and `organizationId` match the original fetch scope. If 
a request under organization A encounters a 401, but the refresh returns organization B 
(e.g., because another tab/flow changed the family scope), the pending request is 
aborted instead of being replayed under organization B.

**Select-Org Stability:** The `select-org` endpoint swaps scopes in-place but *does not* 
rotate the refresh family. Mobile does not ask for, nor expect, a new `refresh_token` 
on `select-org`, maintaining alignment with Web's behavior where the `granete_web_refresh` 
cookie remains stable across scope switches.

### 12. MFA and step-up authority for sensitive actions (SEC-7)

A normal authenticated session must NOT be enough for security-sensitive
commands: "login una vez → autoridad administrativa sensible durante 18h" is
the failure mode SEC-7 removes. The flow is
`authenticated → sensitive command → STEP_UP_REQUIRED (403) → MFA challenge →
short-lived elevated authority → same command retries and succeeds`.

**MFA baseline: TOTP (RFC 6238).** Fixed interoperable profile — SHA1, 6
digits, 30-second period, ±1 interval acceptance — so any standard
authenticator provisions from the `otpauth://` URI. WebAuthn/passkeys remain
a future evolution. The provisioning URI exists exactly once, in the begin
response; it is never logged, persisted or re-shown (the Web renders the QR
in memory from component state). A factor generated but not verified is
`pending` and authorizes nothing: pending → enabled requires a live TOTP, and
pending enrollments expire (15 min) terminally.

**Secret protection.** `auth_mfa_factors` (migration 000109) stores the TOTP
secret AES-256-GCM sealed under a DEDICATED keyring
(`MFA_ENCRYPTION_KEYS`/`MFA_ENCRYPTION_KEY`, mandatory ≥32-byte keys — boot
fails closed, exactly like the refresh pepper), kid-pinned per factor.
Purpose-bound subkeys derive via HKDF-SHA256: the AEAD key for TOTP secrets
and the HMAC-SHA256 key for recovery verifiers can never cross-use. Rotation
mirrors the JWT keyring: the active kid encrypts new material; removing a kid
fails its stored factors closed.

**Recovery codes.** Enabling a factor (or regenerating, under step-up) mints
10 single-use codes; the DB stores only keyed verifiers (kid-pinned).
Plaintext exists exactly once in the response. Consumption is an atomic
conditional UPDATE — two concurrent uses of the same code produce exactly one
winner. Removing the LAST enabled factor revokes every outstanding recovery
code: MFA off means no fallback credential either.

**TOTP replay protection.** Each accepted time-step counter becomes the
factor's high-water mark through an atomic conditional UPDATE
(`last_used_counter < candidate`); the same counter can never verify twice,
concurrently or later, while `candidate+1` stays acceptable within the ±1
window. A same-session second verification therefore uses the future slot of
the window — at most two verifications per 30-second interval, which is the
deliberate ceiling (each step-up lives 10 minutes).

**Step-up authority is server-side, sid-bound and scoped.** One verification
elevates exactly ONE least-privilege scope — `device_enrollment`,
`support_access`, `security_admin`, `organization_admin` or `platform_admin`
(never every sensitive action at once) — for 10 minutes, recorded in
`auth_step_up_grants` keyed by the registry session id and user. The grant
never outlives the session's own absolute bound, a session replacement (new
sid starts clean; S2 never inherits S1) or revocation (the freshness check
joins the live `auth_sessions` row), and is NEVER a JWT claim a client could
forge or cache. `auth_sessions.step_up_at` (reserved since 000105) records
the last successful verification as a human-readable freshness hint; the
grants table is the scope-aware authority. Within one sid the grant is
user/session-bound: it survives an Org A→B switch for its TTL because it
proves the HUMAN's identity, while the final authorization still requires the
live membership/role/capability in the target organization — scopes are
action-bound, not org-bound. Claims without a sid can never be elevated.

**The boundary is one reusable middleware.** `RequireStepUp(scope)` runs
after auth/platform middleware and BEFORE the idempotency wrapper, so a
challenge never consumes the command's `Idempotency-Key` — the verified retry
reuses it (HTTP proof: retry with the same key succeeds and a later replay
returns the stored 200, not the 403). The typed 403 contract distinguishes
`MFA_REQUIRED` (no factor yet — enroll first; no bypass exists because
enrollment only completes after a live TOTP), `STEP_UP_REQUIRED` (with
`details.scope`) and `STEP_UP_EXPIRED`. 403 — never 401 — so no client can
mistake it for access-token expiry (Web/mobile refresh paths never trigger).

**Protected surface (minimum set).** SketchUp device enrollment approval
(`device_enrollment`), platform support entry (`support_access`), MFA factor
removal and recovery regeneration (`security_admin`), membership role
changes/admin transfer/offboarding/mass session revocation
(`organization_admin`), and the platform mutations (org lifecycle,
entitlements, global account status) (`platform_admin`). Self-revocation of
one's own session, single-session revocations, device revocation of one's
own device, membership suspend/reactivate and invitations stay on their
capability boundaries (documented policy: low-impact or reversible
operations). No password-change endpoint exists yet; when one is added it
MUST ship with `security_admin` step-up (tracked in the sensitive-ops
matrix). Mandatory-MFA-for-admins is deliberately NOT hard-enforced yet —
deploying it would lock existing admin accounts out of sensitive operations
at upgrade time; the enrollment path plus the typed `MFA_REQUIRED` signal are
the rollout mechanics, and flipping the policy is a deployment decision for
SEC-8/9.

**MFA proves identity; it adds no authority.** Final authorization remains
`authenticated identity ∩ live membership/role/capability ∩ client type ∩
required recent step-up`. An org admin with MFA never becomes a platform
admin.

**Brute-force floor.** Per-user token buckets (5 failures, 1/minute refill,
successes free) bound TOTP/recovery/enrollment/step-up verification per
identity, in process memory (see §15 for the deployment this assumes).
Failed attempts audit (`mfa_verification_failed`, `step_up_failed`) inside
the same transaction where possible; the audit events carry ids and reasons
only — never TOTP codes, provisioning URIs or recovery plaintext.

**Web UX.** `STEP_UP_REQUIRED` opens a modal bound to the exact action
("Confirma tu identidad"), verifies, and retries exactly that action under
the same key — no generic global auto-retry. The typed code lives in
component state only; nothing MFA-related ever touches
localStorage/sessionStorage/IndexedDB (browser-gate proof). Multi-tab: the
step-up is server-side keyed by sid, so tabs sharing the session share the
elevated authority; BroadcastChannel never carries TOTP/recovery/secret
material. Mobile: a 403 step-up surfaces as a DomainError with its code and
never triggers the refresh path (regression proof).

**Audit events.** `mfa_enrollment_started`, `mfa_factor_enabled`,
`mfa_factor_removed`, `mfa_recovery_codes_generated`, `mfa_recovery_code_used`,
`mfa_verification_failed`, `step_up_succeeded`, `step_up_failed` — all
secret-free by construction and covered by a redaction proof.

### 13. The SketchUp credential comes only from the device flow (#1830)

SEC-6 made the device flow the extension's real authority: an anonymous
enrollment approved by a stepped-up (`device_enrollment`) web session, a
one-time exchange for a device secret, and short (15-minute) read-only
bearers minted from that secret by `POST /api/auth/devices/token`. The two
paths that predated it stayed open after SEC-6 and are now closed:

- **No password login for SketchUp.** `LoginTransport` is `web | mobile`;
  `POST /api/auth/login` with `transport: "sketchup"` answers 400 and issues
  no session or token. A stolen password therefore never yields an extension
  credential without a device approved behind MFA step-up.
- **No bearer refresh for SketchUp.** The bodyless bearer bridge of
  `POST /api/auth/refresh` serves support sessions only, and the extension's
  read-only allowlist no longer includes `/api/auth/refresh`. A SketchUp
  bearer is renewed only by minting a new one from the device secret, which a
  device revocation cuts.

The extension already used only the device flow, so no client changes. Test
harnesses that need an extension bearer obtain it through the same device
flow (pilot readiness and the browser gate), never through a password.

### 14. Device lifecycle (#1830 M3)

Because the device secret is the only thing that mints SketchUp bearers,
every control that cuts SketchUp access cuts the device (migration 000203):

- **Session revocation revokes the device.** A trigger on `auth_sessions`
  revokes the open device whose `current_session_id` is a SketchUp session
  that transitions to revoked, whatever the path (own session directory,
  organization admin, mass membership revocation, platform staff, password
  reset). Without it the extension would mint a fresh session from its secret
  on the next call. Web and mobile revocations never touch devices.
- **Idle expiry.** A secret not presented for `auth.DeviceIdleTTL` (90 days)
  no longer mints; every successful mint restarts the window. The bound is
  derived from `last_seen_at`/`created_at`, so no sweeper runs and the row
  stays listed with `status: expired` and `expires_at`. The person enrolls
  the device again.
- **Organization-admin directory.** `GET /api/org/memberships/{id}/devices`
  and `POST .../devices/{deviceId}/revoke` (capability `team:revoke_sessions`,
  revocation behind an `organization_admin` step-up, a reason, idempotency and
  a `device_revoked_by_organization_admin` audit row) go through two narrow
  SECURITY DEFINER functions; `auth_devices` RLS stays self-or-platform. A
  device is an identity credential that crosses organizations, so revocation
  is confined like the admin password reset (#1830 A1): never a platform
  admin's device, never one of a person who still belongs to another
  organization. The directory says so per device with `revocable`.
- **Leaving the last organization.** A trigger on `memberships` revokes the
  person's open devices when a membership becomes `left` and no other
  non-left membership remains (platform staff excluded). Suspension is
  reversible and keeps the device: the live membership re-read already cuts
  the scoped bearer.

Every device revocation records `revoked_by`, `revoke_reason` and an audit
event, and cuts the device's live registry session in the same transaction.

### 15. Attempt limits assume one backend process (SEC-9)

The per-IP limits of the auth endpoints and the per-user MFA budget live in the
memory of the API process. That is the deployment target today:
`docker-compose.prod.yml` runs a single `backend`. Two consequences are accepted:

- a restart empties the counters, so an attacker regains one burst per restart
  (restarts are operator actions, not something a client can cause);
- running two or more `backend` processes would multiply every limit by the
  number of processes, so it is NOT supported until the counters move to shared
  storage.

Session revocation, absolute expiry, refresh reuse detection, TOTP replay and
recovery-code consumption do not depend on this: they live in PostgreSQL.

### 16. The Web announces the end of the workday (SEC-9)

The 18h deadline does not slide, so the Web says it before it cuts: a banner
with the exact time from 30 minutes before, repeated in the last 5. The time is
the server's `absolute_session_expires_at`; the banner extends nothing. Once an
access bearer is already capped by that deadline the client stops rotating the
cookie (a rotation would return the same expiry) and simply ends the session at
the deadline.

## Alternatives considered

- **Keep exp-derived sessions without a registry.** Rejected: no per-session
  revocation, no reuse detection (SEC-2 needs the registry), no device
  directory, and the 18h bound could not be enforced server-side independently
  of token expiry.
- **Asymmetric signatures (RS256/EdDSA).** Not needed today: only the Go API
  validates tokens (the SketchUp extension decodes payloads unverified as an
  expiry hint), so HMAC with kid rotation gives equal rotation properties with
  fewer moving parts. Revisit if a second verifier appears.
- **Hard version cutover (reject ver4 immediately).** Rejected: it would force
  a coordinated re-login of every client at deploy time during the #460
  program; the finite acceptance window keeps each slice independently
  deployable and revertible.

## Consequences

- Every authenticated request resolves one extra indexed registry row; the
  middleware already performs per-request DB revalidation, so this adds no new
  pattern (measured budgets: #462 Gate A).
- `auth_sessions` is append-mostly platform-global data; retention/cleanup is
  an operational decision owned by #461 observability, not this ADR.
- select-org is atomic with the F199 contract: every fallible step (target
  validation, user fetch, token mint) runs BEFORE the scope mutation, so a
  failed switch leaves the previous scope and its bearer untouched; after the
  scope update only the best-effort audit and the 200 response remain, and any
  hard failure surfaces as 5xx and rolls the transaction back together with
  the switch.
- SEC-2A builds refresh families, rotation/reuse detection and real logout on
  this registry. SEC-2B implements the self/org/platform session directory and
  the capability-checked organization boundary the RLS model intentionally leaves
  out; SEC-4 replaces the web
  bearer-in-localStorage with short-lived in-memory access plus a rotating
  refresh credential; SEC-6 registers SketchUp devices; SEC-7 stores step-up
  freshness (`step_up_at`) server-side.

## Verification

`internal/auth/auth_test.go` (exact-algorithm policy; every registered claim
required — exp/iat/nbf/sub==user_id/iss/aud/jti/sid/typ — with iat
clock-validated, exactly-one audience, and a ver5-mandatory kid header
including kidless/malformed-kid negatives; keyring rotation; retired ver4 rejected), `internal/api/session_registry_test.go`
(revocation cuts an unexpired JWT, absolute expiry cut, fail-closed lookup,
client-type confusion, current-scope invalidation of previous bearers across
select-org A→B, failed-switch scope preservation with failure injection,
stable sid across select-org), SEC-4A proofs in
`internal/api/web_refresh_cookie_test.go` (cookie attributes, CSRF boundary,
dispatcher precedence), `internal/config/config_test.go` (production
fail-closed Secure resolution) and `tests/pilotreadiness/web_refresh_cookie_http_test.go`
(real-PostgreSQL HTTP: transport matrix with raw-secret absence in Web JSON,
rotation preserving the absolute bound against a shrunk live registry row,
CSRF denials incl. form-shaped requests, credential mixing, strict replay
revocation, cookie logout + session isolation, log redaction on the happy and
injected-failure paths, exact-origin credentialed CORS), `internal/storage/auth_sessions_test.go` (migration
fresh+upgrade, lifecycle under the app role, membership/user/organization
coherence negative proofs, and direct-SQL RLS under `granete_app`: self access,
same-org ordinary member denied, other-org denied, platform authority path,
owner-scoped inserts only).

SEC-2A adds `internal/auth/refresh_test.go` (opaque generation, keyed verifier,
malformed inputs and access-exp cap), `internal/storage/auth_refresh_test.go`
(fresh+upgrade migration, verifier-scoped RLS, atomic rotation/replay,
concurrency, absolute expiry, membership isolation, logout and failure
injection for mint/audit/revoke/commit), and the real-PostgreSQL HTTP proof in
`tests/pilotreadiness/auth_refresh_test.go`.


SEC-2B adds `internal/storage/session_directory_test.go` (fresh and upgrade
migration, unchanged direct-RLS role graph, bounded self/org/platform listing,
cross-tenant and seller denial, concurrent/idempotent exact revocation,
family-only repair and family/audit rollback), `internal/api/session_directory_test.go`
(typed HTTP behavior, current-session cut and query-token rejection), and the
real PostgreSQL/runtime-role HTTP proof in
`tests/pilotreadiness/session_directory_http_test.go` (independent memberships,
self current/other session, organization and platform boundaries, access+refresh
cut, enumeration safety and both failure injections).

SEC-3 adds `internal/auth/media_test.go` (canonical resource-key grammar, exact
grant claims, disjoint-issuer/audience/typ negatives, expiry), `internal/api/media_authorize_test.go`
(happy path over the full router, exact-resource and same-name cross-partition
binding, tenant omission, expiry with clock-controlled tokens, session/refresh
credential confusion in both directions, query-session-JWT negative proofs on
auth/business/media routes, header-wins precedence, extension POST capability,
fail-closed missing key, cache semantics and log redaction), the web resolver
suite `apps/web/src/stores/mediaAuthorization.test.ts` plus the workspace-store
media tests (batching, dedupe, TTL refresh, token-switch invalidation,
late-response drop, logout cleanup, JWT never in URLs), and the extension suites
`test/unit/media_authorizer_test.rb`, the dialog-controller grant/refresh proofs
and the `grant=` redaction proof in `test/unit/logging_test.rb`.
