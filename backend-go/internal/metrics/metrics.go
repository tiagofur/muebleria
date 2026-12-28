// Package metrics counts what the server does (#461) and writes it in the
// Prometheus text format. It is process-local: a restart begins from zero.
// No label may carry a user, an organization or a value sent by a client.
package metrics

import (
	"bytes"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// What the server counts.
var (
	HTTPRequests = NewCounter("granete_http_requests_total", "Requests answered, by route pattern and status code.", "route", "status")
	HTTPDuration = NewHistogram("granete_http_request_duration_seconds", "Time to answer a request, by route pattern.", "route")
	DBDenials    = NewCounter("granete_db_authorization_denied_total", "Statements PostgreSQL refused for lack of permission or by row security (SQLSTATE 42501).")
	DBSlow       = NewCounter("granete_db_slow_queries_total", "Statements slower than one second.")
	// AuditEvents counts what the API writes: not the events that database
	// functions write themselves. One whose transaction later rolls back
	// stays counted.
	AuditEvents   = NewCounter("granete_audit_events_total", "Security audit events written, by type.", "type")
	AuditFailures = NewCounter("granete_audit_failures_total", "Security audit events that could not be written.")
	Emails        = NewCounter("granete_emails_total", "Delivery attempts of the email outbox, by kind and outcome.", "kind", "outcome")
)

// Outcomes of Emails.
const (
	EmailSent     = "sent"
	EmailRetrying = "retrying"
	EmailFailed   = "failed" // given up: nobody will receive it
)

type metric interface{ write(w io.Writer) }

var (
	registryMu sync.Mutex
	registry   []metric
)

func register(m metric) {
	registryMu.Lock()
	defer registryMu.Unlock()
	registry = append(registry, m)
}

type labels struct {
	names []string
}

const labelSeparator = "\xff"

func (l labels) key(values []string) string {
	if len(values) != len(l.names) {
		panic(fmt.Sprintf("metrics: %d label values for %v", len(values), l.names))
	}
	return strings.Join(values, labelSeparator)
}

var labelEscaper = strings.NewReplacer(`\`, `\\`, `"`, `\"`, "\n", `\n`)

// render prints {name="value",…}, with an optional extra label.
func (l labels) render(key string, extra ...string) string {
	var parts []string
	if len(l.names) > 0 {
		for i, value := range strings.Split(key, labelSeparator) {
			parts = append(parts, l.names[i]+`="`+labelEscaper.Replace(value)+`"`)
		}
	}
	if len(extra) == 2 {
		parts = append(parts, extra[0]+`="`+extra[1]+`"`)
	}
	if len(parts) == 0 {
		return ""
	}
	return "{" + strings.Join(parts, ",") + "}"
}

// Counter only goes up.
type Counter struct {
	name, help string
	labels     labels
	mu         sync.Mutex
	values     map[string]uint64
}

// NewCounter declares a counter that Handler publishes.
func NewCounter(name, help string, labelNames ...string) *Counter {
	c := &Counter{name: name, help: help, labels: labels{labelNames}, values: map[string]uint64{}}
	register(c)
	return c
}

// Inc adds one. The values follow the order of the declared labels.
func (c *Counter) Inc(labelValues ...string) {
	key := c.labels.key(labelValues)
	c.mu.Lock()
	defer c.mu.Unlock()
	c.values[key]++
}

// Sum adds the series that match; nil matches them all.
func (c *Counter) Sum(match func(labelValues []string) bool) uint64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	var total uint64
	for key, value := range c.values {
		if match == nil || match(strings.Split(key, labelSeparator)) {
			total += value
		}
	}
	return total
}

func (c *Counter) write(w io.Writer) {
	c.mu.Lock()
	defer c.mu.Unlock()
	fmt.Fprintf(w, "# HELP %s %s\n# TYPE %s counter\n", c.name, c.help, c.name)
	if len(c.labels.names) == 0 && len(c.values) == 0 {
		fmt.Fprintf(w, "%s 0\n", c.name)
	}
	for _, key := range sortedKeys(c.values) {
		fmt.Fprintf(w, "%s%s %d\n", c.name, c.labels.render(key), c.values[key])
	}
}

var durationBuckets = []float64{0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30}

type distribution struct {
	buckets []uint64
	count   uint64
	sum     float64
}

// Histogram groups durations in buckets, from which percentiles are read.
type Histogram struct {
	name, help string
	labels     labels
	mu         sync.Mutex
	values     map[string]*distribution
}

// NewHistogram declares a histogram of seconds that Handler publishes.
func NewHistogram(name, help string, labelNames ...string) *Histogram {
	h := &Histogram{name: name, help: help, labels: labels{labelNames}, values: map[string]*distribution{}}
	register(h)
	return h
}

// Observe records one duration.
func (h *Histogram) Observe(elapsed time.Duration, labelValues ...string) {
	key, seconds := h.labels.key(labelValues), elapsed.Seconds()
	h.mu.Lock()
	defer h.mu.Unlock()
	d := h.values[key]
	if d == nil {
		d = &distribution{buckets: make([]uint64, len(durationBuckets))}
		h.values[key] = d
	}
	for i, limit := range durationBuckets {
		if seconds <= limit {
			d.buckets[i]++
		}
	}
	d.count++
	d.sum += seconds
}

func (h *Histogram) write(w io.Writer) {
	h.mu.Lock()
	defer h.mu.Unlock()
	fmt.Fprintf(w, "# HELP %s %s\n# TYPE %s histogram\n", h.name, h.help, h.name)
	for _, key := range sortedKeys(h.values) {
		d := h.values[key]
		for i, limit := range durationBuckets {
			fmt.Fprintf(w, "%s_bucket%s %d\n", h.name, h.labels.render(key, "le", formatFloat(limit)), d.buckets[i])
		}
		fmt.Fprintf(w, "%s_bucket%s %d\n", h.name, h.labels.render(key, "le", "+Inf"), d.count)
		fmt.Fprintf(w, "%s_sum%s %s\n", h.name, h.labels.render(key), formatFloat(d.sum))
		fmt.Fprintf(w, "%s_count%s %d\n", h.name, h.labels.render(key), d.count)
	}
}

// Gauge is a value read when somebody asks. Label may be empty; then Read
// returns one entry under "".
type Gauge struct {
	Name, Help, Label string
	Read              func() map[string]float64
}

func (g Gauge) write(w io.Writer) {
	fmt.Fprintf(w, "# HELP %s %s\n# TYPE %s gauge\n", g.Name, g.Help, g.Name)
	values := g.Read()
	l := labels{}
	if g.Label != "" {
		l.names = []string{g.Label}
	}
	for _, key := range sortedKeys(values) {
		fmt.Fprintf(w, "%s%s %s\n", g.Name, l.render(key), formatFloat(values[key]))
	}
}

// Handler publishes every counter and the given gauges. It has no
// authentication: serve it only on an address the internet cannot reach.
func Handler(gauges ...Gauge) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		// In memory first: the metrics are locked while they are written, and
		// a client that stops reading must not stop the requests that count.
		out := &bytes.Buffer{}
		registryMu.Lock()
		all := append([]metric{}, registry...)
		registryMu.Unlock()
		for _, m := range all {
			m.write(out)
		}
		for _, g := range gauges {
			g.write(out)
		}
		w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
		_, _ = w.Write(out.Bytes())
	})
}

func sortedKeys[V any](values map[string]V) []string {
	keys := make([]string, 0, len(values))
	for key := range values {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}

func formatFloat(v float64) string { return strconv.FormatFloat(v, 'g', -1, 64) }
