package api

import (
	"bytes"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/tiagofur/muebles-backend/internal/metrics"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

func TestRequestIsCountedAndLoggedByItsRoute(t *testing.T) {
	var logs bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&logs, nil)))
	defer slog.SetDefault(previous)

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/test-things/{id}", func(w http.ResponseWriter, r *http.Request) {
		identifyRequest(r.Context(), storage.TenantActor{UserID: "user-1", OrganizationID: "org-1", MembershipID: "member-1"})
		if storage.RequestIDFromContext(r.Context()) != "request-0001" {
			t.Error("storage does not see the request id")
		}
		switch r.PathValue("id") {
		case "panic":
			panic(http.ErrAbortHandler)
		case "rejected":
			// As AuthMiddleware does: buffered, then written in one piece.
			buffer := &captureWriter{header: make(http.Header)}
			respondWithAPIError(buffer, http.StatusConflict, "VERSION_CONFLICT", "secret-message", nil)
			flushCapturedResponse(w, buffer)
		case "silent":
		default:
			w.WriteHeader(http.StatusTeapot)
		}
	})
	mux.HandleFunc("GET /api/health/ready", func(http.ResponseWriter, *http.Request) {})
	handler := RequestIDMiddleware(mux)
	get := func(path string) (line string) {
		logs.Reset()
		defer func() { _ = recover(); line = logs.String() }()
		request := httptest.NewRequest(http.MethodGet, path+"?token=secret-query", nil)
		request.Header.Set(requestIDHeader, "request-0001")
		request.Header.Set("Authorization", "Bearer secret-token")
		handler.ServeHTTP(httptest.NewRecorder(), request)
		return ""
	}
	count := func(route, status string) uint64 {
		return metrics.HTTPRequests.Sum(func(l []string) bool { return l[0] == route && l[1] == status })
	}

	const route = "GET /api/test-things/{id}"
	line := get("/api/test-things/secret-id")
	for _, want := range []string{`"request_id":"request-0001"`, `"route":"` + route + `"`, `"status":418`, `"user_id":"user-1"`, `"organization_id":"org-1"`, `"duration_ms":`} {
		if !strings.Contains(line, want) {
			t.Errorf("missing %s in %s", want, line)
		}
	}
	if strings.Contains(line, "secret") || strings.Contains(line, "support_session_id") {
		t.Errorf("the log has more than it should: %s", line)
	}
	if strings.Contains(line, "error_code") {
		t.Errorf("an answer without a code logs one: %s", line)
	}
	if line := get("/api/test-things/rejected"); !strings.Contains(line, `"error_code":"VERSION_CONFLICT"`) || strings.Contains(line, "secret") {
		t.Errorf("rejected request: %s", line)
	}
	get("/api/test-things/silent")
	get("/api/test-things/panic")
	for status, want := range map[string]uint64{"418": 1, "200": 1, "500": 1} {
		if got := count(route, status); got != want {
			t.Errorf("status %s counted %d times, want %d", status, got, want)
		}
	}

	before := count("unmatched", "404")
	if line := get("/anything/a-visitor/invents"); !strings.Contains(line, "unmatched") || strings.Contains(line, "invents") {
		t.Errorf("unknown path: %s", line)
	}
	if count("unmatched", "404") != before+1 {
		t.Error("unknown paths must share one series")
	}
	if line := get("/api/health/ready"); line != "" {
		t.Errorf("a healthy probe fills the log: %s", line)
	}
}

func TestTraceReason(t *testing.T) {
	defer SetTraceSampleRate(0)
	for _, c := range []struct {
		status  int
		elapsed time.Duration
		rate    float64
		want    string
	}{
		{200, time.Millisecond, 0, ""}, {404, time.Millisecond, 0, ""}, {200, time.Millisecond, 1, "sample"},
		{200, slowRequest, 0, "slow"}, {500, time.Millisecond, 0, "error"},
	} {
		SetTraceSampleRate(c.rate)
		if got := traceReason(c.status, c.elapsed); got != c.want {
			t.Errorf("%+v: got %q", c, got)
		}
	}
}
