package application

import (
	"time"

	"github.com/tiagofur/muebles-backend/internal/metrics"
)

// setupTimer measures the steps of creating a workshop (#1918). They run one
// after another: starting one ends the previous.
type setupTimer struct {
	now          func() time.Time
	began, since time.Time
	step         string
}

func newSetupTimer(now func() time.Time) *setupTimer {
	at := now()
	return &setupTimer{now: now, began: at, since: at}
}

func (t *setupTimer) start(step string) {
	at := t.now()
	if t.step != "" {
		metrics.WorkshopSetupSteps.Observe(at.Sub(t.since), t.step)
	}
	t.step, t.since = step, at
}

// finish closes the last step. A failure counts in the step that was running
// and leaves no duration there: it says nothing about how long it takes.
func (t *setupTimer) finish(err error) {
	if err != nil {
		metrics.WorkshopSetupFailures.Inc(t.step)
		return
	}
	t.start("")
	metrics.WorkshopSetup.Observe(t.since.Sub(t.began))
}
