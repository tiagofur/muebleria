package mail

// #1691 customer notices: the factory's editable plain-text templates. A
// template is a subject line and a body with a closed set of variables
// ({cliente}, {obra}, {fecha}, {taller}); no HTML, no other placeholders. The
// HTML part of the email is the escaped text, never the template itself.

import (
	"fmt"
	"html"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

// Customer notice milestones.
const (
	CustomerNoticeOrderReady            = "order_ready"
	CustomerNoticeInstallationScheduled = "installation_scheduled"
)

// Template limits (mirrored by the customer_notice_settings CHECKs).
const (
	CustomerNoticeSubjectMaxRunes = 150
	CustomerNoticeBodyMaxRunes    = 2000
)

// CustomerNoticeVariables is the closed set of template variables, in the
// order the editor offers them.
var CustomerNoticeVariables = []string{"cliente", "obra", "fecha", "taller"}

var customerNoticeToken = regexp.MustCompile(`\{([^{}]*)\}`)

// CustomerNoticeTemplate is one milestone's subject and body.
type CustomerNoticeTemplate struct {
	Subject string
	Body    string
}

// DefaultCustomerNoticeTemplate is the built-in Spanish text of a milestone.
func DefaultCustomerNoticeTemplate(milestone string) CustomerNoticeTemplate {
	if milestone == CustomerNoticeInstallationScheduled {
		return CustomerNoticeTemplate{
			Subject: "Instalación de {obra} agendada para el {fecha}",
			Body:    "Hola {cliente}:\n\nAgendamos la instalación de {obra} para el {fecha}. Si necesitás cambiar el día, avisanos.\n\n— {taller}",
		}
	}
	return CustomerNoticeTemplate{
		Subject: "Tu pedido de {obra} está listo",
		Body:    "Hola {cliente}:\n\nTu pedido de {obra} ya está terminado y embalado. Te vamos a contactar para coordinar la entrega.\n\n— {taller}",
	}
}

// CustomerNoticeTemplateError names the field ("subject" or "body") and the
// Spanish message that teaches the fix.
type CustomerNoticeTemplateError struct {
	Field   string
	Message string
}

func (e *CustomerNoticeTemplateError) Error() string { return e.Field + ": " + e.Message }

func isCustomerNoticeVariable(name string) bool {
	for _, v := range CustomerNoticeVariables {
		if v == name {
			return true
		}
	}
	return false
}

func knownVariablesList() string {
	names := make([]string, len(CustomerNoticeVariables))
	for i, v := range CustomerNoticeVariables {
		names[i] = "{" + v + "}"
	}
	return strings.Join(names[:len(names)-1], ", ") + " y " + names[len(names)-1]
}

func validateCustomerNoticeText(field, label, text string, maxRunes int, singleLine bool) error {
	if strings.TrimSpace(text) == "" {
		return &CustomerNoticeTemplateError{Field: field, Message: fmt.Sprintf("%s no puede quedar vacío.", label)}
	}
	if !utf8.ValidString(text) {
		return &CustomerNoticeTemplateError{Field: field, Message: fmt.Sprintf("%s tiene caracteres inválidos.", label)}
	}
	if n := utf8.RuneCountInString(text); n > maxRunes {
		return &CustomerNoticeTemplateError{Field: field, Message: fmt.Sprintf("%s admite hasta %d caracteres (tiene %d).", label, maxRunes, n)}
	}
	if singleLine && strings.ContainsAny(text, "\r\n") {
		return &CustomerNoticeTemplateError{Field: field, Message: fmt.Sprintf("%s va en una sola línea.", label)}
	}
	for _, m := range customerNoticeToken.FindAllStringSubmatch(text, -1) {
		if !isCustomerNoticeVariable(m[1]) {
			return &CustomerNoticeTemplateError{Field: field, Message: fmt.Sprintf("La variable {%s} no existe. Podés usar %s.", m[1], knownVariablesList())}
		}
	}
	if rest := customerNoticeToken.ReplaceAllString(text, ""); strings.ContainsAny(rest, "{}") {
		return &CustomerNoticeTemplateError{Field: field, Message: "Las llaves { } sólo se usan para las variables, por ejemplo {cliente}."}
	}
	return nil
}

// ValidateCustomerNoticeTemplate checks a template before it is stored or
// previewed.
func ValidateCustomerNoticeTemplate(t CustomerNoticeTemplate) error {
	if err := validateCustomerNoticeText("subject", "El asunto", t.Subject, CustomerNoticeSubjectMaxRunes, true); err != nil {
		return err
	}
	return validateCustomerNoticeText("body", "El mensaje", t.Body, CustomerNoticeBodyMaxRunes, false)
}

// CustomerNoticeValues are the resolved variables of one notice.
type CustomerNoticeValues struct {
	Cliente string
	Obra    string
	Fecha   string
	Taller  string
}

// RenderCustomerNotice substitutes the variables of a VALID template. Values
// are folded to one line: stored names never inject line breaks.
func RenderCustomerNotice(t CustomerNoticeTemplate, v CustomerNoticeValues) CustomerNoticeTemplate {
	fold := func(s string) string { return strings.Join(strings.Fields(s), " ") }
	values := map[string]string{
		"cliente": fold(v.Cliente),
		"obra":    fold(v.Obra),
		"fecha":   fold(v.Fecha),
		"taller":  fold(v.Taller),
	}
	replace := func(text string) string {
		return customerNoticeToken.ReplaceAllStringFunc(text, func(tok string) string {
			if val, ok := values[tok[1:len(tok)-1]]; ok {
				return val
			}
			return tok
		})
	}
	return CustomerNoticeTemplate{Subject: strings.TrimSpace(replace(t.Subject)), Body: strings.TrimSpace(replace(t.Body))}
}

var spanishMonths = [...]string{"enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"}

// SpanishLongDate formats a calendar date as «18 de diciembre de 2026».
func SpanishLongDate(year int, month time.Month, day int) string {
	return fmt.Sprintf("%d de %s de %d", day, spanishMonths[month-1], year)
}

// CustomerNoticeMessage builds the email of a rendered notice: the text part
// is the rendered body; the HTML part is the same text escaped.
func CustomerNoticeMessage(to string, rendered CustomerNoticeTemplate) Message {
	paragraphs := strings.Split(strings.ReplaceAll(rendered.Body, "\r\n", "\n"), "\n\n")
	var b strings.Builder
	for _, p := range paragraphs {
		p = strings.TrimSpace(p)
		if p == "" {
			continue
		}
		b.WriteString("<p>")
		b.WriteString(strings.ReplaceAll(html.EscapeString(p), "\n", "<br>"))
		b.WriteString("</p>\n")
	}
	return Message{To: to, Subject: rendered.Subject, Text: rendered.Body, HTML: b.String()}
}
