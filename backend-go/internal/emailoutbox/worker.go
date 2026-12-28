// Package emailoutbox delivers the durable email outbox (#1646).
//
// The worker leases due messages, sends them through a mail.Sender and
// records the outcome. Logs carry the outbox id, kind, attempt and a masked
// recipient — never the full address, the link, the token or the body.
package emailoutbox

import (
	"context"
	"log/slog"
	"time"

	"github.com/tiagofur/muebles-backend/internal/mail"
	"github.com/tiagofur/muebles-backend/internal/metrics"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// Queue is the storage side of the outbox.
type Queue interface {
	ClaimEmailBatch(ctx context.Context, limit int, lease time.Duration) ([]storage.ClaimedEmail, error)
	MarkEmailSent(ctx context.Context, id, leaseToken string) (bool, error)
	MarkEmailFailed(ctx context.Context, id, leaseToken, sanitizedError string, retryAt time.Time, final bool) (bool, error)
}

// DefaultBackoff spaces retries; the last step repeats. A reset link lives
// one hour, so its message gets several tries before it expires; an
// invitation (14 days) keeps retrying hourly until MaxAttempts.
var DefaultBackoff = []time.Duration{30 * time.Second, 2 * time.Minute, 10 * time.Minute, 30 * time.Minute, time.Hour}

// Worker polls the outbox. Zero values get safe defaults in Run/RunOnce.
type Worker struct {
	Queue       Queue
	Sender      mail.Sender
	Interval    time.Duration // poll period (default 10s)
	Lease       time.Duration // per-claim lease (default 5m; must outlast a whole batch)
	BatchSize   int           // default 5 (5 × 20s SMTP timeout ≪ 5m lease)
	MaxAttempts int           // default 10
	Backoff     []time.Duration
	Logger      *slog.Logger
	Now         func() time.Time
}

func (w *Worker) defaults() {
	if w.Interval <= 0 {
		w.Interval = 10 * time.Second
	}
	if w.Lease <= 0 {
		w.Lease = 5 * time.Minute
	}
	if w.BatchSize <= 0 {
		w.BatchSize = 5
	}
	if w.MaxAttempts <= 0 {
		w.MaxAttempts = 10
	}
	if len(w.Backoff) == 0 {
		w.Backoff = DefaultBackoff
	}
	if w.Logger == nil {
		w.Logger = slog.Default()
	}
	if w.Now == nil {
		w.Now = time.Now
	}
}

// Run polls until ctx is cancelled.
func (w *Worker) Run(ctx context.Context) {
	w.defaults()
	w.Logger.Info("email outbox worker started", "transport", w.Sender.Name(), "interval", w.Interval.String())
	ticker := time.NewTicker(w.Interval)
	defer ticker.Stop()
	for {
		if _, err := w.RunOnce(ctx); err != nil && ctx.Err() == nil {
			w.Logger.Warn("email outbox poll failed", "error", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// Result counts one poll's outcomes.
type Result struct {
	Sent, Retrying, Failed int
}

// RunOnce claims one batch and processes it.
func (w *Worker) RunOnce(ctx context.Context) (Result, error) {
	w.defaults()
	var res Result
	batch, err := w.Queue.ClaimEmailBatch(ctx, w.BatchSize, w.Lease)
	if err != nil {
		return res, err
	}
	for _, msg := range batch {
		if ctx.Err() != nil {
			// The lease returns the rest to the queue.
			return res, ctx.Err()
		}
		// Outcomes are recorded even if shutdown cancels ctx mid-batch: an
		// accepted message must not be re-sent after restart.
		markCtx := context.WithoutCancel(ctx)
		var sendErr error
		if msg.OpenErr != nil {
			sendErr = &mail.InvalidMessageError{Err: msg.OpenErr}
		} else {
			sendErr = w.Sender.Send(ctx, msg.Message)
		}
		if sendErr == nil {
			held, err := w.Queue.MarkEmailSent(markCtx, msg.ID, msg.LeaseToken)
			if err != nil {
				// Sent but not recorded: the lease will retry it. Logged so an
				// operator can explain a possible duplicate.
				w.Logger.Error("email sent but outbox not updated", "outbox_id", msg.ID, "kind", msg.Kind, "error", err)
				continue
			}
			if !held {
				w.Logger.Warn("email sent after its lease lapsed; another worker owns the row", "outbox_id", msg.ID, "kind", msg.Kind)
			}
			res.Sent++
			metrics.Emails.Inc(msg.Kind, metrics.EmailSent)
			w.Logger.Info("email sent", "outbox_id", msg.ID, "kind", msg.Kind, "to", mail.MaskAddress(msg.Message.To), "attempt", msg.Attempts)
			continue
		}
		summary, permanent := mail.Classify(sendErr)
		if msg.OpenErr != nil {
			summary = "payload ilegible (¿cambió la clave?)"
		}
		final := permanent || msg.Attempts >= w.MaxAttempts
		retryAt := w.Now().Add(w.backoff(msg.Attempts))
		held, err := w.Queue.MarkEmailFailed(markCtx, msg.ID, msg.LeaseToken, summary, retryAt, final)
		if err != nil {
			w.Logger.Error("email outbox failure not recorded", "outbox_id", msg.ID, "kind", msg.Kind, "error", err)
			continue
		}
		if !held {
			w.Logger.Warn("email failure not recorded: lease lapsed; another worker owns the row", "outbox_id", msg.ID, "kind", msg.Kind)
			continue
		}
		if final {
			res.Failed++
			metrics.Emails.Inc(msg.Kind, metrics.EmailFailed)
			w.Logger.Error("email delivery failed permanently", "outbox_id", msg.ID, "kind", msg.Kind, "to", mail.MaskAddress(msg.Message.To), "attempt", msg.Attempts, "reason", summary)
		} else {
			res.Retrying++
			metrics.Emails.Inc(msg.Kind, metrics.EmailRetrying)
			w.Logger.Warn("email delivery failed; will retry", "outbox_id", msg.ID, "kind", msg.Kind, "to", mail.MaskAddress(msg.Message.To), "attempt", msg.Attempts, "retry_at", retryAt.UTC().Format(time.RFC3339), "reason", summary)
		}
	}
	return res, nil
}

func (w *Worker) backoff(attempt int) time.Duration {
	i := attempt - 1
	if i < 0 {
		i = 0
	}
	if i >= len(w.Backoff) {
		i = len(w.Backoff) - 1
	}
	return w.Backoff[i]
}
