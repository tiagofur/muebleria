package storage_test

// platformStepUpToken (#1830 A2) gives an HTTP test a real ver5 bearer for a
// platform admin whose session holds fresh step-up grants: an auth session,
// an enabled TOTP factor and one verified step-up per scope, all through the
// production storage commands.

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/tiagofur/muebles-backend/internal/auth"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

func platformStepUpToken(t *testing.T, fx *rlsFixture, userID, email, factorID, secret string, scopes ...string) string {
	t.Helper()
	ctx := context.Background()
	var session *domain.AuthSession
	if err := fx.store.WithinTenantTx(ctx, storage.TenantActor{UserID: userID}, func(txCtx context.Context) error {
		created, err := fx.store.CreateAuthSession(txCtx, storage.CreateAuthSessionCommand{
			UserID:            userID,
			ClientType:        domain.SessionClientWeb,
			AbsoluteExpiresAt: time.Now().Add(time.Hour).UTC(),
		})
		session = created
		return err
	}); err != nil {
		t.Fatal(err)
	}
	keyring, err := auth.NewMFAKeyring("test", map[string][]byte{"test": []byte(strings.Repeat("mfa-step-up-", 3))})
	if err != nil {
		t.Fatal(err)
	}
	mfaSecrets, err := auth.NewMFASecrets(keyring)
	if err != nil {
		t.Fatal(err)
	}
	rawTOTP, _, err := auth.GenerateTOTPSecret()
	if err != nil {
		t.Fatal(err)
	}
	sealedTOTP, sealedKid, err := mfaSecrets.EncryptTOTPSecret(rawTOTP)
	if err != nil {
		t.Fatal(err)
	}
	pending, err := fx.store.CreateMFAEnrollment(ctx, storage.CreateMFAEnrollmentCommand{
		UserID:           userID,
		FactorID:         factorID,
		EncryptedSecret:  sealedTOTP,
		EncryptionKid:    sealedKid,
		PendingExpiresAt: time.Now().Add(storage.MFAEnrollmentTTL).UTC(),
	})
	if err != nil {
		t.Fatal(err)
	}
	counter := nextFreshTOTPCounter(t, auth.TOTPCounter(time.Now())-2)
	if _, err := fx.store.EnableMFAFactor(ctx, storage.EnableMFAFactorCommand{
		UserID: userID, FactorID: pending.ID, Code: auth.TOTPCode(rawTOTP, counter), Secrets: mfaSecrets,
	}); err != nil {
		t.Fatal(err)
	}
	for _, scope := range scopes {
		counter = nextFreshTOTPCounter(t, counter)
		if _, err := fx.store.VerifyMFAStepUp(ctx, storage.MFAStepUpCommand{
			UserID: userID, SessionID: session.ID, Scope: scope, Method: domain.StepUpMethodTOTP,
			Code: auth.TOTPCode(rawTOTP, counter), Secrets: mfaSecrets,
		}); err != nil {
			t.Fatal(err)
		}
	}
	jwtKeyring, err := auth.SingleKeyKeyring(secret)
	if err != nil {
		t.Fatal(err)
	}
	authority, err := auth.NewAuthority(jwtKeyring, "")
	if err != nil {
		t.Fatal(err)
	}
	token, err := authority.IssueTransportTokenUntil(userID, email, auth.TokenContext{
		PlatformAdmin: true,
		SessionID:     session.ID,
	}, "web", session.AbsoluteExpiresAt)
	if err != nil {
		t.Fatal(err)
	}
	return token
}
