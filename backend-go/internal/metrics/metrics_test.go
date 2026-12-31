package metrics

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestHandlerWritesPrometheusText(t *testing.T) {
	counter := NewCounter("test_requests_total", "Requests.", "route", "status")
	empty := NewCounter("test_empty_total", "Nothing yet.")
	histogram := NewHistogram("test_seconds", "Time.", "route")
	var wg sync.WaitGroup
	for range 50 {
		wg.Go(func() { counter.Inc(`GET /a/{id}`, "200") })
	}
	wg.Wait()
	counter.Inc("line\n\"quoted\"\\", "500")
	histogram.Observe(200*time.Millisecond, "GET /a/{id}")
	histogram.Observe(time.Minute, "GET /a/{id}")
	gauge := Gauge{Name: "test_up", Help: "Up.", Label: "component", Read: func() map[string]float64 {
		return map[string]float64{"database": 1, "email": 0}
	}}
	bare := Gauge{Name: "test_bare", Help: "Bare.", Read: func() map[string]float64 { return map[string]float64{"": 2.5} }}

	rr := httptest.NewRecorder()
	stored := StoredHistogram{Name: "test_stored_seconds", Help: "Stored.", Limits: []float64{60, 3600},
		Read: func(limits []float64) (Distribution, error) {
			return Distribution{Within: []uint64{1, 3}, Count: 4, Seconds: 9000}, nil
		}}
	broken := StoredHistogram{Name: "test_broken_seconds", Help: "Broken.", Limits: []float64{60},
		Read: func([]float64) (Distribution, error) {
			return Distribution{Within: []uint64{0}}, errors.New("no database")
		}}
	Handler(gauge, bare, stored, broken).ServeHTTP(rr, httptest.NewRequest("GET", "/metrics", nil))
	body := rr.Body.String()
	for _, want := range []string{
		"# TYPE test_requests_total counter\n",
		`test_requests_total{route="GET /a/{id}",status="200"} 50` + "\n",
		`test_requests_total{route="line\n\"quoted\"\\",status="500"} 1` + "\n",
		"test_empty_total 0\n",
		`test_seconds_bucket{route="GET /a/{id}",le="0.1"} 0` + "\n",
		`test_seconds_bucket{route="GET /a/{id}",le="0.25"} 1` + "\n",
		`test_seconds_bucket{route="GET /a/{id}",le="+Inf"} 2` + "\n",
		`test_seconds_sum{route="GET /a/{id}"} 60.2` + "\n",
		`test_seconds_count{route="GET /a/{id}"} 2` + "\n",
		`test_up{component="email"} 0` + "\n",
		"test_bare 2.5\n",
		"# TYPE test_stored_seconds histogram\n" + `test_stored_seconds_bucket{le="60"} 1` + "\n" + `test_stored_seconds_bucket{le="3600"} 3` + "\n" +
			`test_stored_seconds_bucket{le="+Inf"} 4` + "\ntest_stored_seconds_sum 9000\ntest_stored_seconds_count 4\n",
	} {
		if !strings.Contains(body, want) {
			t.Errorf("missing %q in:\n%s", want, body)
		}
	}
	if strings.Contains(body, "test_broken_seconds_") {
		t.Error("a histogram that could not be read says zero")
	}
	if got := counter.Sum(func(l []string) bool { return l[1] == "500" }); got != 1 {
		t.Errorf("Sum of 500 = %d", got)
	}
	if counter.Sum(nil) != 51 || empty.Sum(nil) != 0 {
		t.Error("Sum(nil) must add every series")
	}
}

type stalledWriter struct {
	http.ResponseWriter
	reached, release chan struct{}
}

func (w stalledWriter) Write(body []byte) (int, error) {
	close(w.reached)
	<-w.release
	return len(body), nil
}

func TestStalledReaderDoesNotStopTheCounters(t *testing.T) {
	counter := NewCounter("test_stalled_total", "Counted meanwhile.")
	w := stalledWriter{httptest.NewRecorder(), make(chan struct{}), make(chan struct{})}
	done := make(chan struct{})
	go func() {
		defer close(done)
		Handler().ServeHTTP(w, httptest.NewRequest("GET", "/metrics", nil))
	}()
	<-w.reached
	counted := make(chan struct{})
	go func() { counter.Inc(); close(counted) }()
	select {
	case <-counted:
	case <-time.After(5 * time.Second):
		t.Error("a client that does not read /metrics stops the server")
	}
	close(w.release)
	<-done
}
