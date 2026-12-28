package storage_test

// registeredWebToken gives an HTTP test a real web bearer: every session token
// is bound to an auth_sessions row, so it registers one through the production
// storage command and mints with the production authority.

import (
	"context"
	"time"

	"github.com/tiagofur/muebles-backend/internal/auth"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

func registeredWebToken(store *storage.PostgresStore, userID, email string, tc auth.TokenContext, secret string) (string, error) {
	var session *domain.AuthSession
	if err := store.WithinTenantTx(context.Background(), storage.TenantActor{UserID: userID}, func(txCtx context.Context) error {
		created, err := store.CreateAuthSession(txCtx, storage.CreateAuthSessionCommand{
			UserID:            userID,
			MembershipID:      tc.MembershipID,
			OrganizationID:    tc.OrgID,
			ClientType:        domain.SessionClientWeb,
			AbsoluteExpiresAt: time.Now().Add(auth.WebSessionAbsoluteTTL).UTC(),
		})
		session = created
		return err
	}); err != nil {
		return "", err
	}
	tc.SessionID = session.ID
	keyring, err := auth.SingleKeyKeyring(secret)
	if err != nil {
		return "", err
	}
	authority, err := auth.NewAuthority(keyring, "")
	if err != nil {
		return "", err
	}
	return authority.IssueTransportTokenUntil(userID, email, tc, "web", session.AbsoluteExpiresAt)
}
