package alerts

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/tiagofur/muebles-backend/internal/health"
	"github.com/tiagofur/muebles-backend/internal/mail"
	"github.com/tiagofur/muebles-backend/internal/metrics"
)

type inbox struct {
	messages []mail.Message
	reject   map[string]bool
}

func (*inbox) Name() string { return "inbox" }
func (i *inbox) Send(_ context.Context, m mail.Message) error {
	if err := m.Validate(); err != nil {
		return err
	}
	if i.reject[m.To] {
		return errors.New("down")
	}
	i.messages = append(i.messages, m)
	return nil
}

type fixture struct {
	watcher *Watcher
	inbox   *inbox
	now     time.Time
	count   uint64
	status  health.Status
}

func newFixture(threshold uint64) *fixture {
	f := &fixture{inbox: &inbox{reject: map[string]bool{}}, now: time.Date(2026, 1, 2, 9, 0, 0, 0, time.UTC), status: health.StatusOK}
	f.watcher = &Watcher{
		Rules: []Rule{{Name: "regla", Title: "Pasó algo", Action: "Hacé esto.", Threshold: threshold, Count: func() uint64 { return f.count }}},
		Report: func() health.Report {
			return health.Report{Components: []health.Component{{Name: "database", Status: f.status}}}
		},
		Sender: f.inbox, Recipients: []string{"a@example.com"}, Server: "https://granete.example",
		Now: func() time.Time { return f.now },
	}
	return f
}

// after moves the clock, checks and returns the subjects sent.
func (f *fixture) after(d time.Duration) string {
	f.now = f.now.Add(d)
	before := len(f.inbox.messages)
	f.watcher.Check(context.Background())
	var subjects []string
	for _, m := range f.inbox.messages[before:] {
		subjects = append(subjects, m.Subject)
	}
	return strings.Join(subjects, "|")
}

func expect(t *testing.T, step, got, want string) {
	t.Helper()
	if got != want {
		t.Errorf("%s: %q, want %q", step, got, want)
	}
}

func TestRuleCountsWithinTheWindowAndKeepsQuietForAnHour(t *testing.T) {
	const fired = "Granete: Pasó algo"
	f := newFixture(5)
	expect(t, "start", f.after(0), "")
	f.count = 4
	expect(t, "below the threshold", f.after(time.Minute), "")
	f.count = 8 // 4 old ones have left the window
	expect(t, "spread out", f.after(15*time.Minute), "")
	f.count = 9
	expect(t, "five in ten minutes", f.after(time.Minute), fired)
	if text := f.inbox.messages[0].Text; !strings.Contains(text, "Hacé esto.") || !strings.Contains(text, "«regla»") || !strings.Contains(text, "https://granete.example") {
		t.Errorf("the email does not say what to do or where:\n%s", text)
	}
	f.count = 30
	expect(t, "same rule again", f.after(time.Minute), "")
	expect(t, "an hour later, nothing was lost", f.after(time.Hour), fired)
	if !strings.Contains(f.inbox.messages[1].Text, "Veces: 21") {
		t.Errorf("second email:\n%s", f.inbox.messages[1].Text)
	}
	expect(t, "nothing new", f.after(2*time.Hour), "")
}

func TestRuleSeesWhatHappenedBeforeTheFirstCheck(t *testing.T) {
	f := newFixture(1)
	f.count = 1
	expect(t, "first check", f.after(0), "Granete: Pasó algo")
}

func TestComponentNeedsTwoFailuresAndTellsWhenItRecovers(t *testing.T) {
	const down = "Granete: La base de datos no responde"
	f := newFixture(1)
	f.status = health.StatusUnavailable
	expect(t, "one failure", f.after(0), "")
	f.status = health.StatusOK
	expect(t, "a blip", f.after(time.Minute), "")
	f.status = health.StatusUnavailable
	expect(t, "first of two", f.after(time.Minute), "")
	expect(t, "second", f.after(time.Minute), down)
	expect(t, "still down", f.after(time.Hour), "")
	expect(t, "a day later", f.after(24*time.Hour), down)
	f.status = health.StatusOK
	expect(t, "recovered", f.after(time.Minute), "Granete: Resuelto: La base de datos no responde")
	expect(t, "quiet", f.after(time.Minute), "")
}

func TestDatabaseDownIsOneAlert(t *testing.T) {
	f := newFixture(1)
	email := health.StatusDegraded
	f.watcher.Report = func() health.Report {
		return health.Report{Components: []health.Component{
			{Name: "database", Status: f.status}, {Name: "access", Status: f.status}, {Name: "media", Status: f.status}, {Name: "email", Status: email},
		}}
	}
	f.status = health.StatusUnavailable
	f.after(0)
	expect(t, "database down", f.after(time.Minute), "Granete: La base de datos no responde")
	f.status = health.StatusOK
	expect(t, "database back", f.after(time.Minute), "Granete: Resuelto: La base de datos no responde")
	expect(t, "what still fails is reported", f.after(time.Minute), "Granete: Los correos están atrasados")
}

func TestUnsentAlertsWaitAndGoTogether(t *testing.T) {
	f := newFixture(1)
	f.inbox.reject["a@example.com"] = true
	f.status = health.StatusUnavailable
	f.count = 1
	expect(t, "mail down", f.after(0), "")
	expect(t, "mail still down", f.after(time.Minute), "")
	f.inbox.reject = map[string]bool{}
	expect(t, "waits before retrying", f.after(time.Minute), "")
	expect(t, "both in one email", f.after(5*time.Minute), "Granete: 2 avisos del servidor")

	f.watcher.Recipients = []string{"bad@example.com", "b@example.com"}
	f.inbox.reject["bad@example.com"] = true
	f.status = health.StatusOK
	expect(t, "one bad address does not stop the rest", f.after(time.Minute), "Granete: Resuelto: La base de datos no responde")
	expect(t, "nor repeats it", f.after(10*time.Minute), "")
}

// Each default rule fires with what the server really counts.
func TestDefaultRulesReadTheServerCounters(t *testing.T) {
	events := map[string]func(){
		"correo-perdido":       func() { metrics.Emails.Inc("invitation", metrics.EmailFailed) },
		"auditoria-fallida":    func() { metrics.AuditFailures.Inc() },
		"auditoria-sin-borrar": func() { metrics.AuditPurgeFailures.Inc() },
		"accesos-denegados":    func() { metrics.DBDenials.Inc() },
		"errores-del-servidor": func() { metrics.HTTPRequests.Inc("GET /api/projects", "500") },
		"sesion-reutilizada":   func() { metrics.AuditEvents.Inc("refresh_reuse_detected") },
		"ingresos-rechazados":  func() { metrics.HTTPRequests.Inc("POST /api/auth/login", "429") },
		"soporte-repetido":     func() { metrics.AuditEvents.Inc("support_session_started") },
		"taller-sin-crear":     func() { metrics.HTTPRequests.Inc("POST /api/organizations", "500") },
	}
	quiet := []func(){
		func() { metrics.Emails.Inc("invitation", metrics.EmailRetrying) },
		func() { metrics.HTTPRequests.Inc("GET /api/health/ready", "503") },
		func() { metrics.HTTPRequests.Inc("GET /api/projects", "404") },
		func() { metrics.AuditEvents.Inc("login_success") },
		func() { metrics.HTTPRequests.Inc("POST /api/organizations", "409") },
		func() { metrics.AuditEvents.Inc("support_session_ended") },
	}
	for _, rule := range DefaultRules() {
		event := events[rule.Name]
		if event == nil {
			t.Errorf("%s has no test event", rule.Name)
			continue
		}
		before := rule.Count()
		for _, other := range quiet {
			other()
		}
		if rule.Count() != before {
			t.Errorf("%s counts something ordinary", rule.Name)
		}
		event()
		if rule.Count() != before+1 {
			t.Errorf("%s does not count its event", rule.Name)
		}
	}
}
