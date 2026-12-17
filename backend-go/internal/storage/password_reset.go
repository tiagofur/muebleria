package storage

// #1178 one-time password reset tokens. The table is command-only (000158):
// the runtime role has no direct access, so every statement here goes through
// SECURITY DEFINER functions. The confirm flow mirrors AcceptInvitation: one
// transaction that locks the exact-hash token, mutates the password, consumes
// the token, revokes every live session of the identity and commits the audit
// evidence — any failure rolls all of it back.

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/mail"
)

// PasswordResetTokenTTL bounds every reset link: short by design — a reset
// link is a credential, not an invitation (14 days there, one hour here).
const PasswordResetTokenTTL = 60 * time.Minute

var (
	// ErrPasswordResetTokenInvalid covers unknown, expired, used and revoked
	// tokens alike: the requester holds a high-entropy credential, so there
	// is no oracle value in distinguishing the failure modes.
	ErrPasswordResetTokenInvalid = errors.New("password reset token invalid")
	// ErrAdminPasswordResetOutOfScope (#1830): the admin path refuses a
	// target whose identity carries authority outside the actor's workshop
	// (platform admin, another workshop, a fellow admin) or an actor who is
	// not the live admin of the current organization. The database function
	// issue_password_reset_token (migration 000202) is the authority.
	ErrAdminPasswordResetOutOfScope = errors.New("admin password reset out of scope")
)

// adminPasswordResetOutOfScopeMessage is the RAISE message of 000202.
const adminPasswordResetOutOfScopeMessage = "admin_password_reset_out_of_scope"

func mapPasswordResetIssueError(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "42501" && pgErr.Message == adminPasswordResetOutOfScopeMessage {
		return ErrAdminPasswordResetOutOfScope
	}
	return fmt.Errorf("issue password reset token: %w", err)
}

// PasswordResetIssuance is the raw one-time token plus its expiry. The raw
// token crosses this boundary exactly once; only the hash is ever stored.
type PasswordResetIssuance struct {
	Token     string
	ExpiresAt time.Time
}

func randomResetToken() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", fmt.Errorf("generate reset token: %w", err)
	}
	return hex.EncodeToString(b), nil
}

func hashResetToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// IssuePasswordResetToken mints a reset token for the target identity and
// revokes previous open tokens (rotation). issuedVia must be "admin" (with
// the issuing actor) or "self" (anonymous); the definer function re-checks
// that shape so a request can never forge the other class. It joins the
// ambient transaction when the caller runs inside one.
func (s *PostgresStore) IssuePasswordResetToken(ctx context.Context, userID, issuedVia string, issuedBy *string, ttl time.Duration, ip, requestID string) (*PasswordResetIssuance, error) {
	raw, err := randomResetToken()
	if err != nil {
		return nil, err
	}
	expiresAt := time.Now().Add(ttl)

	tx, owned, err := s.beginOrUseTx(ctx)
	if err != nil {
		return nil, err
	}
	if owned {
		defer tx.Rollback(ctx)
	}
	txCtx := context.WithValue(ctx, transactionContextKey{}, tx)

	if _, err = tx.Exec(txCtx, `SELECT issue_password_reset_token($1,$2,$3,$4,$5,$6,$7)`,
		userID, hashResetToken(raw), issuedVia, issuedBy, expiresAt, ip, requestID); err != nil {
		return nil, mapPasswordResetIssueError(err)
	}
	actor := userID
	if issuedBy != nil {
		actor = *issuedBy
	}
	if err = s.InsertSecurityAuditEvent(txCtx, SecurityAuditEvent{
		EventType: "password_reset_issued", SchemaVersion: 1, RequestID: requestID,
		ActorUserID: actor, TargetUserID: userID, IP: ip,
		Details: map[string]interface{}{"issued_via": issuedVia, "expires_at": expiresAt.UTC().Format(time.RFC3339)},
	}); err != nil {
		return nil, fmt.Errorf("audit password reset issuance: %w", err)
	}
	if owned {
		if err = tx.Commit(ctx); err != nil {
			return nil, err
		}
	}
	return &PasswordResetIssuance{Token: raw, ExpiresAt: expiresAt}, nil
}

// PasswordResetEmailComposer renders the reset email for the stored address
// of the account and the freshly minted credential. Rendering stays in the
// API layer (link base, templates); storage only persists the result.
type PasswordResetEmailComposer func(recipient string, issuance PasswordResetIssuance) mail.Message

// RequestPasswordReset is the pre-auth self-service path: the outcome is
// uniform for the requester (the handler answers the same regardless), and
// the raw token is returned only for server-side delivery. Disabled accounts
// are treated as unknown: no token, no email, no oracle.
//
// With a composer (#1646, email delivery configured) the token issuance, its
// audit event and the outbox message commit in ONE transaction: a message
// exists if and only if its credential does. It is addressed to the email
// stored on the account, never to the raw request input.
func (s *PostgresStore) RequestPasswordReset(ctx context.Context, email, ip, requestID string, compose PasswordResetEmailComposer) (*PasswordResetIssuance, error) {
	u, err := s.GetUserByEmail(ctx, email)
	if errors.Is(err, ErrUserNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("password reset user lookup: %w", err)
	}
	if u.AccountStatus != domain.AccountStatusActive {
		return nil, nil
	}
	tx, owned, err := s.beginOrUseTx(ctx)
	if err != nil {
		return nil, err
	}
	if owned {
		defer tx.Rollback(ctx)
	}
	txCtx := context.WithValue(ctx, transactionContextKey{}, tx)
	if owned {
		// The request is anonymous: under the runtime role the audit row is
		// only insertable inside a user-scoped tenant context (same structure
		// as ConfirmPasswordReset). Without it a known email failed with an
		// RLS violation (#1646).
		if err = setTenantContext(txCtx, tx, TenantActor{UserID: u.ID}); err != nil {
			return nil, err
		}
	}
	if compose != nil {
		// Per-account cooldown: a repeat inside the window answers the same
		// to the requester but mints nothing and sends nothing.
		// Serialize concurrent requests for the same account so two cannot
		// both pass the check (transaction-scoped advisory lock).
		if _, lockErr := tx.Exec(txCtx, `SELECT pg_advisory_xact_lock(hashtext('granete:pwreset:' || $1))`, u.ID); lockErr != nil {
			return nil, fmt.Errorf("password reset cooldown lock: %w", lockErr)
		}
		recent, recentErr := s.recentEmailExists(txCtx, EmailKindPasswordReset, u.ID, PasswordResetEmailCooldown)
		if recentErr != nil {
			return nil, fmt.Errorf("password reset cooldown: %w", recentErr)
		}
		if recent {
			return nil, nil
		}
	}
	issuance, err := s.IssuePasswordResetToken(txCtx, u.ID, "self", nil, PasswordResetTokenTTL, ip, requestID)
	if err != nil {
		return nil, err
	}
	if compose != nil {
		if _, err = s.EnqueueEmail(txCtx, OutboundEmail{
			Kind:      EmailKindPasswordReset,
			Ref:       u.ID,
			Message:   compose(u.Email, *issuance),
			ExpiresAt: issuance.ExpiresAt,
		}); err != nil {
			return nil, err
		}
	}
	if owned {
		if err = tx.Commit(ctx); err != nil {
			return nil, err
		}
	}
	return issuance, nil
}

// ConfirmPasswordResetCommand carries the raw token and the ALREADY validated
// and hashed new password: policy checking stays in the auth layer, this
// method only hashes the token for lookup, persists and cuts access.
type ConfirmPasswordResetCommand struct {
	Token        string
	PasswordHash string
	IP           string
	RequestID    string
}

// ConfirmPasswordReset runs the whole consumption in one transaction. The
// user-scoped tenant actor is established mid-transaction once the token
// resolves (same structure as AcceptInvitation) so the audit event commits
// with the mutation.
func (s *PostgresStore) ConfirmPasswordReset(ctx context.Context, cmd ConfirmPasswordResetCommand) (int, error) {
	tx, owned, err := s.beginOrUseTx(ctx)
	if err != nil {
		return 0, err
	}
	if owned {
		defer tx.Rollback(ctx)
	}
	txCtx := context.WithValue(ctx, transactionContextKey{}, tx)

	var (
		tokenID   string
		userID    string
		expiresAt time.Time
		usedAt    *time.Time
		revokedAt *time.Time
	)
	err = tx.QueryRow(txCtx, `SELECT id,user_id,expires_at,used_at,revoked_at FROM lock_password_reset_token_by_hash($1)`, hashResetToken(cmd.Token)).
		Scan(&tokenID, &userID, &expiresAt, &usedAt, &revokedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, ErrPasswordResetTokenInvalid
	}
	if err != nil {
		return 0, fmt.Errorf("lock password reset token: %w", err)
	}
	if usedAt != nil || revokedAt != nil || !expiresAt.After(time.Now()) {
		return 0, ErrPasswordResetTokenInvalid
	}

	if err = setTenantContext(txCtx, tx, TenantActor{UserID: userID}); err != nil {
		return 0, err
	}
	if _, err = tx.Exec(txCtx, `UPDATE users SET password_hash=$2, updated_at=NOW() WHERE id=$1`, userID, cmd.PasswordHash); err != nil {
		return 0, fmt.Errorf("update password: %w", err)
	}
	if _, err = tx.Exec(txCtx, `SELECT consume_password_reset_token($1,$2)`, tokenID, cmd.IP); err != nil {
		return 0, fmt.Errorf("consume password reset token: %w", err)
	}
	var revoked int
	if err = tx.QueryRow(txCtx, `SELECT app_revoke_user_auth_sessions($1,'password_reset')`, userID).Scan(&revoked); err != nil {
		return 0, fmt.Errorf("revoke user sessions: %w", err)
	}
	if err = s.InsertSecurityAuditEvent(txCtx, SecurityAuditEvent{
		EventType: "password_reset_completed", SchemaVersion: 1, RequestID: cmd.RequestID,
		ActorUserID: userID, TargetUserID: userID, IP: cmd.IP,
		Details: map[string]interface{}{"revoked_sessions": revoked},
	}); err != nil {
		return 0, fmt.Errorf("audit password reset completion: %w", err)
	}
	if owned {
		if err = tx.Commit(ctx); err != nil {
			return 0, err
		}
	}
	return revoked, nil
}
