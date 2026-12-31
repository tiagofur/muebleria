package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/tiagofur/muebles-backend/internal/api"
	"github.com/tiagofur/muebles-backend/internal/config"
	"github.com/tiagofur/muebles-backend/internal/emailoutbox"
	"github.com/tiagofur/muebles-backend/internal/health"
	"github.com/tiagofur/muebles-backend/internal/mail"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

func main() {
	// Configure structured logger (Google / 12-factor cloud standard)
	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{
		Level: slog.LevelInfo,
	}))
	slog.SetDefault(logger)

	slog.Info("Starting Granete Backend Server...")

	cfg, err := config.LoadConfig()
	if err != nil {
		slog.Error("Invalid configuration, refusing to start", "error", err)
		os.Exit(1)
	}
	listenAddress, err := serverListenAddress(cfg.Port, os.Getenv("ORGANIZATION_TEST_ISOLATED"), os.Getenv("ORGANIZATION_GATE_BIND_HOST"))
	if err != nil {
		slog.Error("Invalid disposable browser gate listener", "error", err)
		os.Exit(1)
	}
	if os.Getenv("ORGANIZATION_TEST_ISOLATED") == "1" {
		// This opt-in probe must never become a way to boot a test-marked
		// backend against an ordinary database before migrations run.
		if err := validateBrowserGateServerTargets(cfg.DatabaseURL, cfg.MigrationDatabaseURL); err != nil {
			slog.Error("Disposable browser database targets are required", "error", err)
			os.Exit(1)
		}
	}

	// Migrations use a dedicated owner-capable role. The pool is closed before
	// runtime starts so request code never receives schema-owner credentials.
	migrationStore, err := storage.NewPostgresStore(cfg.MigrationDatabaseURL)
	if err != nil {
		slog.Error("Critical error: failed to initialize migration store", "error", err)
		os.Exit(1)
	}
	migCtx, migCancel := context.WithTimeout(context.Background(), cfg.MigrationTimeout)
	if err := migrationStore.RunMigrations(migCtx); err != nil {
		migCancel()
		migrationStore.Close()
		slog.Error("Critical error: failed to run database migrations", "error", err)
		os.Exit(1)
	}
	migCancel()
	migrationStore.Close()

	store, err := storage.NewPostgresStore(cfg.DatabaseURL)
	if err != nil {
		slog.Error("Critical error: failed to initialize runtime database store", "error", err)
		os.Exit(1)
	}
	defer store.Close()
	readinessCtx, readinessCancel := context.WithTimeout(context.Background(), 10*time.Second)
	if err := store.VerifyRLSReadiness(readinessCtx); err != nil {
		readinessCancel()
		slog.Error("Critical error: unsafe runtime database role or RLS inventory", "error", err)
		os.Exit(1)
	}
	readinessCancel()

	// NOTE: the admin account is no longer provisioned at boot (seed removed).
	// Create or rotate it with the dedicated CLI:
	//   go run ./cmd/admin create --email <email>
	//   go run ./cmd/admin reset-password --email <email>

	// Crear Server API (media dir for catalog images F040). Log the resolved
	// path so operators know where uploads land (it lives outside the repo by
	// default, so it survives clean/clone cycles but is not obvious from cwd).
	slog.Info("Media storage configured", "media_dir", cfg.MediaDir)
	serverAPI := api.NewServerWithMedia(store, cfg.JWTSecret, cfg.AllowedOrigins, cfg.RateLimitRPS, cfg.RateLimitBurst, cfg.MediaDir)
	// #460: tokens mint/validate under the exact HS256 policy (issuer, keyring
	// with kid rotation, per-client audience). Set after construction so the
	// config-built authority (JWT_KEYRING/JWT_ISSUER) wins over the implicit
	// single-key fallback.
	serverAPI.Tokens = cfg.JWTAuthority
	serverAPI.RefreshCredentials = cfg.RefreshCredentials
	// #460 SEC-3: resource-scoped media read grants are signed with the
	// dedicated MEDIA_SIGNING_KEY — never with a session JWT key or the
	// refresh pepper. Config validation already refused to boot without it.
	serverAPI.MediaTokens = cfg.MediaAuthority
	// #667 M1: configurable per-representation upload caps for hardware 3D
	// assets (HARDWARE_ASSET_MAX_*_BYTES; defaults apply when unset).
	serverAPI.SetHardwareAssetLimits(cfg.HardwareAssetLimits)
	// SEC-8 (#1191): reverse proxies allowed to speak for clients via
	// X-Forwarded-For/X-Real-IP. Empty trusts nothing (client IP = direct
	// peer); LoadConfig already refused the boot on an invalid entry.
	serverAPI.TrustedProxies = cfg.TrustedProxies
	// #460 SEC-7: TOTP secrets are AES-256-GCM encrypted and recovery codes
	// hash to keyed verifiers under the dedicated MFA_ENCRYPTION_KEYS keyring
	// — disjoint from every other credential secret. Config already refused
	// to boot without it.
	serverAPI.MFASecrets = cfg.MFASecrets
	// #460 SEC-4A: the Web refresh cookie's Secure attribute. Config already
	// refused to boot for GRANETE_ENV=production with an insecure resolution,
	// so the flag reaching here can only be a local dev/gate opt-out.
	serverAPI.WebRefreshCookieInsecureLocalDev = cfg.WebRefreshCookieInsecureLocalDev
	// #1242: the email-less reset-link delivery only logs the raw one-time
	// credential behind this explicit dev opt-in; config already refused the
	// production combination, so the flag reaching here can only be dev.
	serverAPI.DevLogPasswordResetLink = cfg.DevLogPasswordResetLink
	// #1833 M12: the demo seed endpoint is refused in production.
	serverAPI.Production = cfg.Production
	// #1646: outbound email. With SMTP configured, reset links and
	// invitations are enqueued in the durable outbox (same transaction as
	// their credential) and this worker delivers them with retries. Without
	// it nothing is emailed, and production says so loudly at boot.
	workerCtx, stopWorkers := context.WithCancel(context.Background())
	workerDone := make(chan struct{})
	defer stopWorkers()
	var sender mail.Sender
	switch {
	case cfg.SMTP != nil:
		smtpSender, senderErr := mail.NewSMTPSender(*cfg.SMTP)
		if senderErr != nil {
			slog.Error("Invalid SMTP configuration, refusing to start", "error", senderErr)
			os.Exit(1)
		}
		sender = smtpSender
		slog.Info("Email delivery configured", "transport", "smtp", "host", cfg.SMTP.Host, "port", cfg.SMTP.Port, "tls", string(cfg.SMTP.TLS), "public_app_url", cfg.PublicAppURL)
	case cfg.DevEmailLog:
		sender = mail.LogSender{}
		slog.Warn("Email delivery uses the DEVELOPMENT log transport: messages and their one-time links are printed here, nothing is sent", "public_app_url", cfg.PublicAppURL)
	case cfg.Production:
		slog.Warn("EMAIL DELIVERY NOT CONFIGURED: password-reset links and invitation emails will NOT be sent. Set SMTP_HOST, SMTP_FROM, APP_PUBLIC_URL (and SMTP_USERNAME/SMTP_PASSWORD) to enable it; until then admins share links by hand.")
	default:
		slog.Info("Email delivery not configured (SMTP_HOST unset): reset links are withheld and invitations are shared by link")
	}
	if sender != nil {
		// Outbox payloads are sealed with a key derived from the server
		// secret (dedicated label): the database never holds a usable link.
		emailCipher, cipherErr := mail.NewCipher(cfg.JWTSecret)
		if cipherErr != nil {
			slog.Error("Email outbox cipher unavailable, refusing to start", "error", cipherErr)
			os.Exit(1)
		}
		store.EmailCipher = emailCipher
		serverAPI.EmailDelivery = &api.EmailDeliveryConfig{PublicAppURL: cfg.PublicAppURL, Location: cfg.EmailLocation}
		worker := &emailoutbox.Worker{Queue: store, Sender: sender, Interval: cfg.EmailOutboxPollInterval}
		go func() {
			defer close(workerDone)
			worker.Run(workerCtx)
		}()
	} else {
		close(workerDone)
	}
	// #461: readiness. Email is checked only when this server delivers it.
	// The disk goes last: if it stalls it uses up the time of the ones after it.
	checks := health.StoreChecks(store)
	if sender != nil {
		checks = append(checks, health.EmailLag(store, 5*time.Minute+cfg.EmailOutboxPollInterval))
	}
	checks = append(checks, health.WritableDir(cfg.MediaDir))
	serverAPI.Health = &health.Checker{Checks: checks}
	api.SetTraceSampleRate(cfg.TraceSamplePercent / 100)
	startOperations(workerCtx, cfg, store, serverAPI.Health, sender)
	handler := api.RegisterRoutes(serverAPI)
	if os.Getenv("ORGANIZATION_TEST_ISOLATED") == "1" {
		handler = browserGateDatabaseIdentityHandler(handler,
			func(ctx context.Context) (database, role, marker string, err error) {
				err = store.Pool.QueryRow(ctx,
					`SELECT current_database(), current_user,
					        current_setting('granete.browser_gate_identity', true)`,
				).Scan(&database, &role, &marker)
				return
			})
	}

	// Timeouts mitigate slowloris and hung clients (issue #20).
	// TLS/HSTS: this process serves plain HTTP; terminate TLS at a reverse
	// proxy (Caddy/nginx) in production and set DATABASE_URL with sslmode=require.
	// WriteTimeout cubre TODA la ejecución del handler: los endpoints que leen
	// el catálogo completo (resolución de autoría, hidratación del workspace)
	// superan 10s legítimos con el catálogo crecido o la máquina cargada —
	// el deadline los mataba a mitad de respuesta y el cliente veía «Failed
	// to fetch» / panel en error (#1415). 60s mantiene la protección mientras
	// deja completar los heavies; slowloris sigue cubierto por
	// ReadTimeout+ReadHeaderTimeout+IdleTimeout. Las subidas y descargas de
	// archivos amplían su plazo según su tope de bytes (api/body_deadlines.go,
	// #1835); ese tope sigue acotando a un cliente lento.
	srv := &http.Server{
		Addr:              listenAddress,
		Handler:           handler,
		ReadTimeout:       10 * time.Second,
		ReadHeaderTimeout: 5 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    1 << 20, // 1 MiB
	}

	// Ejecución asíncrona del servidor
	go func() {
		slog.Info("Listening and serving HTTP", "port", cfg.Port)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			slog.Error("HTTP server ListenAndServe error", "error", err)
			os.Exit(1)
		}
	}()

	// Graceful Shutdown
	quit := make(chan os.Signal, 1)
	signal.Notify(quit, syscall.SIGINT, syscall.SIGTERM)
	<-quit
	slog.Info("Shutting down HTTP server gracefully...")
	stopWorkers()
	select {
	case <-workerDone:
	case <-time.After(30 * time.Second):
		slog.Warn("email outbox worker did not stop in time; leased messages retry after their lease")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	if err := srv.Shutdown(ctx); err != nil {
		slog.Error("Server forced to shutdown", "error", err)
		os.Exit(1)
	}

	slog.Info("HTTP server stopped. Goodbye!")
}

// The long-lived interactive gate must not expose disposable credentials on
// other interfaces. Ordinary server binding remains unchanged.
func serverListenAddress(port, isolated, host string) (string, error) {
	if isolated != "1" {
		return ":" + port, nil
	}
	if host != "127.0.0.1" {
		return "", errors.New("disposable browser gate requires ORGANIZATION_GATE_BIND_HOST=127.0.0.1")
	}
	return host + ":" + port, nil
}
