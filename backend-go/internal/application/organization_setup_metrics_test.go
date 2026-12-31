package application

import (
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/tiagofur/muebles-backend/internal/metrics"
)

func TestSetupTimerSplitsTheTotalInSteps(t *testing.T) {
	clock := time.Unix(1000, 0)
	timer := newSetupTimer(func() time.Time { return clock })
	timer.start("test_first")
	clock = clock.Add(2 * time.Second)
	timer.start("test_second")
	clock = clock.Add(3 * time.Second)
	timer.finish(nil)

	rr := httptest.NewRecorder()
	metrics.Handler().ServeHTTP(rr, httptest.NewRequest("GET", "/metrics", nil))
	for _, want := range []string{
		`granete_workshop_setup_step_duration_seconds_sum{step="test_first"} 2`,
		`granete_workshop_setup_step_duration_seconds_sum{step="test_second"} 3`,
	} {
		if !strings.Contains(rr.Body.String(), want+"\n") {
			t.Errorf("missing %s", want)
		}
	}
	if strings.Contains(rr.Body.String(), `step=""`) {
		t.Error("there is a step without a name")
	}
}
