package config

import (
	"strings"
	"testing"
	"time"
)

func setMinimalConfigEnv(t *testing.T) {
	t.Helper()
	t.Setenv("JWT_SECRET", strings.Repeat("a", 40))
	t.Setenv("REFRESH_TOKEN_PEPPER", strings.Repeat("r", 40))
	t.Setenv("MEDIA_SIGNING_KEY", strings.Repeat("m", 40))
	t.Setenv("MFA_ENCRYPTION_KEY", testMFAEncryptionKey)
}

// #1835 M17: the startup migration budget is configurable and bounded.
func TestLoadConfig_MigrationTimeout(t *testing.T) {
	setMinimalConfigEnv(t)
	t.Setenv("GRANETE_MIGRATION_TIMEOUT", "")
	cfg, err := LoadConfig()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.MigrationTimeout != 5*time.Minute {
		t.Fatalf("default = %s, want 5m", cfg.MigrationTimeout)
	}

	t.Setenv("GRANETE_MIGRATION_TIMEOUT", "20m")
	if cfg, err = LoadConfig(); err != nil || cfg.MigrationTimeout != 20*time.Minute {
		t.Fatalf("20m → %s, %v", cfg.MigrationTimeout, err)
	}

	for _, bad := range []string{"5s", "2h", "soon"} {
		t.Setenv("GRANETE_MIGRATION_TIMEOUT", bad)
		if _, err := LoadConfig(); err == nil || !strings.Contains(err.Error(), "GRANETE_MIGRATION_TIMEOUT") {
			t.Errorf("%q: err = %v, want a range error", bad, err)
		}
	}
}
