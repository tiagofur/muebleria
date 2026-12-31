// Package alerts emails the operator when the server needs attention (#461).
//
// It sends directly, not through the email outbox: the outbox lives in the
// database, whose failure is one of the alerts. It cannot report that the
// whole server is down; an external monitor of /api/health/ready does that.
package alerts

import (
	"context"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"time"

	"github.com/tiagofur/muebles-backend/internal/health"
	"github.com/tiagofur/muebles-backend/internal/mail"
	"github.com/tiagofur/muebles-backend/internal/metrics"
)

const (
	window       = 10 * time.Minute // in which a rule counts events
	cooldown     = time.Hour        // between two emails of the same rule
	reminder     = 24 * time.Hour   // while a component stays down
	failuresToGo = 2                // consecutive checks before a component counts as down
	maxUnsent    = 50
	retryAfter   = 5 * time.Minute // when no recipient could be reached
)

// Rule fires when Count grows by Threshold or more within the window.
type Rule struct {
	Name      string // also the title of its section in docs/deployment.md
	Title     string
	Action    string
	Threshold uint64
	Count     func() uint64
}

func auditEvents(types ...string) func() uint64 {
	return func() uint64 {
		return metrics.AuditEvents.Sum(func(labels []string) bool {
			for _, t := range types {
				if labels[0] == t {
					return true
				}
			}
			return false
		})
	}
}

// DefaultRules are the events that need a person.
func DefaultRules() []Rule {
	return []Rule{
		{
			Name: "correo-perdido", Title: "Un correo no se pudo entregar", Threshold: 1,
			Action: "Nadie va a recibirlo: hay que volver a enviarlo o avisar por otro medio.",
			Count: func() uint64 {
				return metrics.Emails.Sum(func(l []string) bool { return l[1] == metrics.EmailFailed })
			},
		},
		{
			Name: "auditoria-fallida", Title: "No se pudo escribir la auditoría", Threshold: 1,
			Action: "Un cambio delicado no se hizo o quedó sin registro. Revisá el espacio en disco y el log de la base.",
			Count:  func() uint64 { return metrics.AuditFailures.Sum(nil) },
		},
		{
			Name: "auditoria-sin-borrar", Title: "No se pudo borrar la auditoría vencida", Threshold: 1,
			Action: "Hay eventos guardados más tiempo que los dos años de la política. Granete lo intenta otra vez cada día y al reiniciar. Revisá el log de la base.",
			Count:  func() uint64 { return metrics.AuditPurgeFailures.Sum(nil) },
		},
		{
			Name: "accesos-denegados", Title: "La base rechazó varios accesos", Threshold: 5,
			Action: "Puede ser un error de una versión nueva o alguien probando límites. Buscá en el log de qué usuario vienen.",
			Count:  func() uint64 { return metrics.DBDenials.Sum(nil) },
		},
		{
			Name: "errores-del-servidor", Title: "El servidor está fallando", Threshold: 10,
			Action: "Hay personas que ven un error al trabajar. Revisá el log.",
			Count: func() uint64 {
				return metrics.HTTPRequests.Sum(func(l []string) bool {
					return strings.HasPrefix(l[1], "5") && !strings.Contains(l[0], "/api/health")
				})
			},
		},
		{
			Name: "sesion-reutilizada", Title: "Se usó dos veces la misma credencial de sesión", Threshold: 1,
			Action: "Granete ya cerró la sesión. Puede ser una página recargada en mal momento o una sesión robada: si se repite, confirmá con la persona.",
			Count:  auditEvents("refresh_reuse_detected"),
		},
		{
			Name: "ingresos-rechazados", Title: "Hay muchos intentos de ingreso rechazados", Threshold: 30,
			Action: "Puede ser alguien probando contraseñas. Revisá el historial de seguridad.",
			Count: func() uint64 {
				return auditEvents("login_failed", "mfa_verification_failed", "step_up_failed", "invitation_acceptance_failed")() +
					metrics.HTTPRequests.Sum(func(l []string) bool { return l[1] == "429" && strings.Contains(l[0], "/api/auth/") })
			},
		},
		{
			Name: "soporte-repetido", Title: "Se abrieron varias sesiones de soporte seguidas", Threshold: 3,
			Action: "Revisá en el historial de seguridad quién entró, a qué taller y con qué motivo. Si no lo reconocés, cerrá las sesiones de esa cuenta.",
			Count:  auditEvents("support_session_started"),
		},
		{
			// 5xx only: a repeated name or a missing field is answered on
			// the screen of whoever is creating it.
			Name: "taller-sin-crear", Title: "Falló crear, activar o cerrar un taller", Threshold: 1,
			Action: "Abrí Plataforma, revisá en qué estado quedó y reintentá.",
			Count: func() uint64 {
				return metrics.HTTPRequests.Sum(func(l []string) bool {
					return strings.HasPrefix(l[1], "5") && strings.HasPrefix(l[0], "POST /api/organizations")
				})
			},
		},
	}
}

var componentTitles = map[string]string{
	"database":   "La base de datos no responde",
	"migrations": "A la base le faltan migraciones",
	"access":     "La base tiene permisos incorrectos",
	"media":      "No se pueden guardar fotos ni archivos",
	"email":      "Los correos están atrasados",
	"backup":     "No hay un respaldo reciente",
}

type sample struct {
	at    time.Time
	value uint64
}

type ruleState struct {
	samples []sample // within the window, oldest first
	sent    sample   // when it last fired, and the count by then
}

type componentState struct {
	failures int
	sentAt   time.Time // zero while the component is considered healthy
}

// Watcher checks the server periodically. Report may be nil.
type Watcher struct {
	Rules      []Rule
	Report     func() health.Report
	Sender     mail.Sender
	Recipients []string
	Server     string         // which installation, for the email
	Location   *time.Location // default UTC
	Interval   time.Duration  // default 1 minute
	Now        func() time.Time

	rules      map[string]*ruleState
	components map[string]*componentState
	unsent     []string
	subjects   []string
	retryAt    time.Time
}

// Run checks until ctx is cancelled.
func (w *Watcher) Run(ctx context.Context) {
	interval := w.Interval
	if interval <= 0 {
		interval = time.Minute
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	w.Check(ctx)
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			w.Check(ctx)
		}
	}
}

// Check looks once and sends one email with everything new. What cannot be
// sent waits for the next check.
func (w *Watcher) Check(ctx context.Context) {
	now := time.Now()
	if w.Now != nil {
		now = w.Now()
	}
	if w.rules == nil {
		w.rules, w.components = map[string]*ruleState{}, map[string]*componentState{}
	}
	for _, rule := range w.Rules {
		w.checkRule(rule, now)
	}
	if w.Report != nil {
		components := w.Report().Components
		databaseDown := slices.ContainsFunc(components, func(c health.Component) bool {
			return c.Name == "database" && c.Status != health.StatusOK
		})
		for _, component := range components {
			// Without the database the rest fails too, or runs out of time to
			// answer: one cause, one alert.
			if databaseDown && component.Name != "database" {
				continue
			}
			w.checkComponent(component, now)
		}
	}
	w.send(ctx, now)
}

func (w *Watcher) checkRule(rule Rule, now time.Time) {
	current := rule.Count()
	state := w.rules[rule.Name]
	if state == nil {
		// Counters start at zero with the process: what happened before the
		// first check is new.
		state = &ruleState{samples: []sample{{at: now}}}
		w.rules[rule.Name] = state
	}
	for len(state.samples) > 1 && now.Sub(state.samples[1].at) >= window {
		state.samples = state.samples[1:]
	}
	since := state.samples[0]
	state.samples = append(state.samples, sample{now, current})
	if !state.sent.at.IsZero() {
		if now.Sub(state.sent.at) < cooldown {
			return
		}
		// Nothing that happened while it kept quiet is lost.
		since = state.sent
		state.sent = sample{}
	}
	count := current - since.value
	if count < rule.Threshold {
		return
	}
	state.sent = sample{now, current}
	state.samples = []sample{{now, current}}
	slog.Error("alert", "alert", rule.Name, "count", count)
	w.queue(now, rule.Name, rule.Title, fmt.Sprintf("Veces: %d desde las %s.\n%s", count, w.clock(since.at), rule.Action))
}

func (w *Watcher) checkComponent(component health.Component, now time.Time) {
	state := w.components[component.Name]
	if state == nil {
		state = &componentState{}
		w.components[component.Name] = state
	}
	title := componentTitles[component.Name]
	if title == "" {
		title = "Falla " + component.Name
	}
	name := "salud-" + component.Name
	if component.Status == health.StatusOK {
		if !state.sentAt.IsZero() {
			slog.Info("alert resolved", "alert", name)
			w.queue(now, name, "Resuelto: "+title, "Ya volvió a funcionar.")
		}
		*state = componentState{}
		return
	}
	state.failures++
	if state.failures < failuresToGo || !state.sentAt.IsZero() && now.Sub(state.sentAt) < reminder {
		return
	}
	state.sentAt = now
	slog.Error("alert", "alert", name, "status", string(component.Status))
	body := "Sigue así después de varias comprobaciones. La causa está en el log, en «health component failed»."
	if component.Name == "backup" {
		body = "Corré scripts/backup.sh en el servidor y mirá por qué no terminó: /var/log/granete-backup.log."
	}
	w.queue(now, name, title, body)
}

func (w *Watcher) clock(at time.Time) string {
	location := w.Location
	if location == nil {
		location = time.UTC
	}
	return at.In(location).Format("15:04 MST")
}

func (w *Watcher) queue(now time.Time, name, title, body string) {
	if len(w.unsent) >= maxUnsent {
		return // every alert is in the log too
	}
	w.subjects = append(w.subjects, title)
	w.unsent = append(w.unsent, fmt.Sprintf("%s\n%s\nHora: %s. Guía: «%s».", title, body, w.clock(now), name))
}

func (w *Watcher) send(ctx context.Context, now time.Time) {
	if len(w.unsent) == 0 || now.Before(w.retryAt) {
		return
	}
	if Send(ctx, w.Sender, w.Recipients, w.Server, w.subjects, w.unsent) {
		w.subjects, w.unsent = nil, nil
		return
	}
	w.retryAt = now.Add(retryAfter)
}

// Send emails the alerts to every recipient and reports whether any got it.
func Send(ctx context.Context, sender mail.Sender, recipients []string, server string, subjects, alerts []string) bool {
	subject := "Granete: " + subjects[0]
	if len(subjects) > 1 {
		subject = fmt.Sprintf("Granete: %d avisos del servidor", len(subjects))
	}
	text := strings.Join(alerts, "\n\n") +
		"\n\nServidor: " + server +
		"\nQué hacer en cada caso: docs/deployment.md, «Alertas por correo».\n\n— Granete"
	delivered := false
	for _, to := range recipients {
		if err := sender.Send(ctx, mail.Message{To: to, Subject: subject, Text: text}); err != nil {
			reason, _ := mail.Classify(err)
			slog.Error("alert email not sent", "to", mail.MaskAddress(to), "reason", reason)
			continue
		}
		delivered = true
	}
	return delivered
}
