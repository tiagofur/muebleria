package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/tiagofur/muebles-backend/internal/alerts"
	"github.com/tiagofur/muebles-backend/internal/config"
	"github.com/tiagofur/muebles-backend/internal/health"
	"github.com/tiagofur/muebles-backend/internal/mail"
	"github.com/tiagofur/muebles-backend/internal/metrics"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// startOperations starts what the operator watches the server with (#461):
// the private /metrics listener and the alert emails. It also starts the daily
// deletion of the audit events past their retention (#1919).
func startOperations(ctx context.Context, cfg config.Config, store *storage.PostgresStore, checker *health.Checker, sender mail.Sender) {
	go storage.RunAuditRetention(ctx, store.PurgeExpiredAudit)
	if cfg.MetricsAddr != "" {
		mux := http.NewServeMux()
		mux.Handle("GET /metrics", metrics.Handler(operationGauges(store, checker)...))
		server := &http.Server{
			Addr: cfg.MetricsAddr, Handler: mux,
			ReadHeaderTimeout: 5 * time.Second, WriteTimeout: 30 * time.Second, IdleTimeout: time.Minute,
		}
		go func() {
			slog.Info("Metrics listener ready", "address", cfg.MetricsAddr)
			// Metrics are an aid: losing them must not stop the server.
			if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
				slog.Error("metrics listener failed", "error", err)
			}
		}()
		context.AfterFunc(ctx, func() { _ = server.Close() })
	}
	if sender == nil || len(cfg.AlertEmails) == 0 {
		if cfg.Production {
			slog.Warn("SERVER ALERTS NOT CONFIGURED: failures only reach this log. Set ALERT_EMAILS (needs SMTP_HOST) to receive them by email.")
		}
		return
	}
	report := checker.Report
	if cfg.BackupAlertAfter > 0 {
		report = alerts.WithBackup(report, cfg.MediaDir, cfg.BackupAlertAfter, time.Now(), time.Now)
	}
	watcher := &alerts.Watcher{
		Rules: alerts.DefaultRules(), Report: report, Sender: sender,
		Recipients: cfg.AlertEmails, Server: cfg.PublicAppURL, Location: cfg.EmailLocation,
	}
	go watcher.Run(ctx)
	slog.Info("Server alerts configured", "recipients", len(cfg.AlertEmails))
}

func operationGauges(store *storage.PostgresStore, checker *health.Checker) []metrics.Metric {
	return []metrics.Metric{
		metrics.Gauge{Name: "granete_component_up", Help: "1 if the component passes its readiness check.", Label: "component", Read: func() map[string]float64 {
			up := map[string]float64{}
			for _, component := range checker.Report().Components {
				up[component.Name] = 0
				if component.Status == health.StatusOK {
					up[component.Name] = 1
				}
			}
			return up
		}},
		foundationGauge(store, "organizations", "Workshops in each lifecycle state."),
		foundationGauge(store, "memberships", "Memberships in each state, over every workshop."),
		foundationGauge(store, "invitations", "Invitations in each state, over every workshop."),
		invitationTimes(store),
		networkGauge(store, "relationships", "relationships", "Relationships between workshops in each state.", "status"),
		networkGauge(store, "catalog_subscriptions", "catalog_subscriptions", "Stores that use the catalog of a factory: up to date, behind a newer version, suspended or ended.", "status"),
		networkGauge(store, "store_quotes", "store_quotes", "Quote revisions of projects that one workshop sells and another makes, in each state.", "status"),
		networkGauge(store, "manufacturing_orders", "manufacturing_orders", "Orders of a store to its factory in each state.", "status"),
		networkGauge(store, "installation_orders", "installation_orders", "Installations that one workshop entrusted to another or to itself, in each state.", "status"),
		networkGauge(store, "oldest_order_wait", "oldest_order_wait_seconds", "Time since the oldest order that waits for an answer last changed, by who has to answer.", "waiting_for"),
		metrics.Gauge{Name: "granete_db_connections", Help: "Connections of the database pool, by state.", Label: "state", Read: func() map[string]float64 {
			stat := store.Pool.Stat()
			return map[string]float64{
				"in_use": float64(stat.AcquiredConns()),
				"idle":   float64(stat.IdleConns()),
				"max":    float64(stat.MaxConns()),
			}
		}},
		metrics.Gauge{Name: "granete_db_connection_waits", Help: "Times a request waited for a database connection since the server started.", Read: func() map[string]float64 {
			return map[string]float64{"": float64(store.Pool.Stat().EmptyAcquireCount())}
		}},
	}
}

func foundationGauge(store *storage.PostgresStore, subject, help string) metrics.Gauge {
	return storedGauge("granete_"+subject, help, "status", subject, store.FoundationCounts)
}

func networkGauge(store *storage.PostgresStore, subject, name, help, label string) metrics.Gauge {
	return storedGauge("granete_"+name, help, label, subject, store.NetworkCounts)
}

// Most people answer an invitation in hours or days.
var invitationLimits = []float64{3600, 6 * 3600, 24 * 3600, 3 * 24 * 3600, 7 * 24 * 3600, 14 * 24 * 3600, 30 * 24 * 3600}

func invitationTimes(store *storage.PostgresStore) metrics.StoredHistogram {
	const name = "granete_invitation_acceptance_seconds"
	return metrics.StoredHistogram{Name: name, Help: "Time from the first sending of an invitation to its acceptance, over every workshop.", Limits: invitationLimits,
		Read: func(limits []float64) (metrics.Distribution, error) {
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			d, err := store.InvitationAcceptanceTimes(ctx, limits)
			if err != nil {
				slog.Warn("metric not available", "metric", name, "error", err)
			}
			return d, err
		}}
}

func storedGauge(name, help, label, subject string, read func(context.Context, string) (map[string]float64, error)) metrics.Gauge {
	return metrics.Gauge{Name: name, Help: help, Label: label, Read: func() map[string]float64 {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		counts, err := read(ctx, subject)
		if err != nil {
			// No value at all: a zero would say that there are none.
			slog.Warn("metric not available", "metric", name, "error", err)
		}
		return counts
	}}
}
