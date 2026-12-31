package api

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"math"
	mathrand "math/rand/v2"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/tiagofur/muebles-backend/internal/metrics"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

const requestIDHeader = "X-Request-ID"

type requestIDWriter struct {
	http.ResponseWriter
	requestID string
	errorCode string // the "code" of a rejected request
	status    int
}

func (w *requestIDWriter) WriteHeader(status int) {
	if w.status == 0 && status >= http.StatusOK {
		w.status = status
	}
	w.ResponseWriter.WriteHeader(status)
}

func (w *requestIDWriter) Write(body []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	w.noteErrorCode(body)
	return w.ResponseWriter.Write(body)
}

// noteErrorCode reads the code from the answer itself: most handlers write to
// the buffer of their transaction, which reaches this writer in one piece.
func (w *requestIDWriter) noteErrorCode(body []byte) {
	if w.status < http.StatusBadRequest || w.errorCode != "" || len(body) > maxJSONBodyBytes {
		return
	}
	var answer struct {
		Code string `json:"code"`
	}
	if json.Unmarshal(body, &answer) == nil && validErrorCode.MatchString(answer.Code) {
		w.errorCode = answer.Code
	}
}

// Unwrap lets http.ResponseController reach the connection (deadlines, flush).
func (w *requestIDWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

var validRequestID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$`)

var validErrorCode = regexp.MustCompile(`^[A-Z][A-Z0-9_]{0,63}$`)

func newRequestID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "00000000000000000000000000000000"
	}
	return hex.EncodeToString(b[:])
}

func RequestIDFromContext(ctx context.Context) string {
	return storage.RequestIDFromContext(ctx)
}

func requestIDFromWriter(w http.ResponseWriter) string {
	if rw, ok := w.(*requestIDWriter); ok {
		return rw.requestID
	}
	return w.Header().Get(requestIDHeader)
}

func RequestIDMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := r.Header.Get(requestIDHeader)
		if !validRequestID.MatchString(id) {
			id = newRequestID()
		}
		w.Header().Set(requestIDHeader, id)
		identity := &requestIdentity{}
		ctx, trace := storage.WithRequestTrace(context.WithValue(storage.WithRequestID(r.Context(), id), requestIdentityKey{}, identity))
		writer := &requestIDWriter{ResponseWriter: w, requestID: id}
		request := r.WithContext(ctx)
		start, finished := time.Now(), false
		defer func() { observeRequest(writer, request, identity, trace, time.Since(start), finished) }()
		next.ServeHTTP(writer, request)
		finished = true
	})
}

// requestIdentity is who the request turned out to be. AuthMiddleware fills it
// for the request log.
type requestIdentity struct {
	userID, membershipID, organizationID, supportSessionID string
}

type requestIdentityKey struct{}

func identifyRequest(ctx context.Context, actor storage.TenantActor) {
	if identity, ok := ctx.Value(requestIdentityKey{}).(*requestIdentity); ok {
		*identity = requestIdentity{actor.UserID, actor.MembershipID, actor.OrganizationID, actor.SupportSessionID}
	}
}

// observeRequest counts the answer and logs it (#461). The route is the
// declared pattern, never the path, which has ids and one-time codes.
func observeRequest(w *requestIDWriter, r *http.Request, identity *requestIdentity, trace *storage.RequestTrace, elapsed time.Duration, finished bool) {
	route, status := r.Pattern, w.status
	if route == "" {
		route = "unmatched"
	}
	switch {
	case !finished: // the handler panicked
		status = http.StatusInternalServerError
	case (status == 0 || status >= http.StatusInternalServerError) && requestCanceledByClient(r):
		status = 499 // nobody read the answer, and leaving is what broke it
	case status == 0:
		status = http.StatusOK
	}
	metrics.HTTPRequests.Inc(route, strconv.Itoa(status))
	metrics.HTTPDuration.Observe(elapsed, route)
	if status < http.StatusBadRequest && strings.Contains(route, "/api/health") {
		return
	}
	attrs := []any{"request_id", w.requestID, "method", r.Method, "route", route, "status", status, "duration_ms", elapsed.Milliseconds()}
	queries, queryTime := trace.Totals()
	if queries > 0 {
		attrs = append(attrs, "db_queries", queries, "db_ms", queryTime.Milliseconds())
	}
	for _, field := range [][2]string{
		{"error_code", w.errorCode}, {"user_id", identity.userID}, {"membership_id", identity.membershipID},
		{"organization_id", identity.organizationID}, {"support_session_id", identity.supportSessionID},
	} {
		if field[1] != "" {
			attrs = append(attrs, field[0], field[1])
		}
	}
	slog.Info("http request", attrs...)
	if reason := traceReason(status, elapsed); reason != "" && queries > 0 {
		slog.Info("request trace", "request_id", w.requestID, "route", route, "status", status, "duration_ms", elapsed.Milliseconds(),
			"reason", reason, "db_queries", queries, "db_ms", queryTime.Milliseconds(), "queries", trace.Queries())
	}
}

// slowRequest is from when a request always leaves its trace.
const slowRequest = time.Second

// traceSampleRate is the share of the other requests that leave one too.
var traceSampleRate atomic.Uint64

// SetTraceSampleRate takes a number between 0 and 1.
func SetTraceSampleRate(rate float64) { traceSampleRate.Store(math.Float64bits(rate)) }

// traceReason says why the request leaves its trace in the log, or "" (#1918).
func traceReason(status int, elapsed time.Duration) string {
	switch {
	case status >= http.StatusInternalServerError:
		return "error"
	case elapsed >= slowRequest:
		return "slow"
	case mathrand.Float64() < math.Float64frombits(traceSampleRate.Load()):
		return "sample"
	}
	return ""
}
