package audit

import (
	"math"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// ActorKind says who acted, without naming platform staff to a workshop.
type ActorKind string

const (
	ActorPerson  ActorKind = "person"
	ActorSupport ActorKind = "support"
	ActorSystem  ActorKind = "system"
	// ActorExternal is a person of another workshop.
	ActorExternal ActorKind = "external"
)

// Row is one stored event with the names resolved inside the reader's scope.
type Row struct {
	EventType     string
	SchemaVersion int
	ActorKind     ActorKind
	ActorName     string
	TargetName    string
	ProjectName   string
	InviteeEmail  string
	Details       map[string]any
	// ForeignFactory says another organization manufactures the obra.
	ForeignFactory bool
}

// Reader says from where the trail is read.
type Reader int

const (
	// ReaderWorkshop is the workshop that owns the row.
	ReaderWorkshop Reader = iota
	// ReaderPlatform is a platform administrator outside every workshop.
	ReaderPlatform
)

// Detail is one readable detail.
type Detail struct {
	Key   string
	Label string
	Value string
	// Moment says Value is an RFC 3339 instant: the reader's time zone belongs
	// to the client.
	Moment bool
}

// View is an event as a person reads it.
type View struct {
	Category  Category
	Known     bool
	Attention bool
	// Restricted says the content was left out because it is another
	// organization's work.
	Restricted bool
	Sentence   string
	Details    []Detail
}

const (
	// SupportName stands for a platform administrator inside a workshop.
	SupportName = "Soporte de Granete"
	SystemName  = "El sistema"
	// ExternalName stands for a person who does not belong to the workshop.
	ExternalName = "Una persona de otro taller"

	unknownSentence    = "Se registró un evento que esta versión todavía no sabe describir."
	restrictedSentence = "Hubo actividad de {area}. El detalle lo ve el taller."
	foreignSentence    = "El taller que fabrica avanzó el trabajo de {project}. El detalle lo ve ese taller."
)

var categoryAreas = map[Category]string{
	CategoryCatalog: "catálogo y precios", CategorySales: "ventas", CategoryProduction: "diseño y producción",
}

// Render describes a stored event for one reader.
func Render(row Row, reader Reader) View {
	definition, known := Lookup(row.EventType)
	if !known || row.SchemaVersion > SchemaVersion {
		return View{Category: CategoryOther, Sentence: unknownSentence, Details: []Detail{}}
	}
	view := View{Category: definition.Category, Known: true, Attention: definition.Attention, Details: []Detail{}}
	if reader == ReaderPlatform && definition.Business() {
		view.Restricted = true
		view.Sentence = strings.Replace(restrictedSentence, "{area}", categoryAreas[definition.Category], 1)
		return view
	}
	if definition.Factory && row.ForeignFactory {
		view.Restricted = true
		view.Sentence = strings.Replace(foreignSentence, "{project}", projectWording(row.ProjectName), 1)
		return view
	}
	view.Sentence = sentence(definition.Sentence, row)
	for _, field := range definition.Fields {
		value, present := row.Details[field.Key]
		if !present || field.Kind == kindHidden {
			continue
		}
		if rendered := field.render(value); rendered != "" {
			view.Details = append(view.Details, Detail{
				Key: field.Key, Label: field.Label, Value: rendered, Moment: field.Kind == kindDateTime,
			})
		}
	}
	return view
}

func sentence(template string, row Row) string {
	actor := row.ActorName
	switch {
	case row.ActorKind == ActorSupport:
		actor = SupportName
	case row.ActorKind == ActorExternal:
		actor = ExternalName
	case row.ActorKind == ActorPerson && actor == "", !strings.HasPrefix(template, "{actor}") && row.ActorKind == ActorSystem:
		// For example a rejected sign-in with an address nobody has.
		actor = "una persona sin identificar"
	case row.ActorKind == ActorSystem:
		actor = SystemName
	}
	out := strings.NewReplacer(
		"{actor}", actor,
		"{target}", fallback(row.TargetName, "una persona"),
		"{email}", fallback(row.InviteeEmail, "una persona"),
		"{project}", projectWording(row.ProjectName),
	).Replace(template)
	// A neutral wording may open the sentence.
	first, size := utf8.DecodeRuneInString(out)
	return string(unicode.ToUpper(first)) + out[size:]
}

func projectWording(name string) string {
	if strings.TrimSpace(name) == "" {
		return "una obra"
	}
	return "la obra «" + name + "»"
}

func fallback(value, neutral string) string {
	if strings.TrimSpace(value) == "" {
		return neutral
	}
	return value
}

// render returns "" for a value that is absent or has another shape: a detail
// that cannot be read is left out instead of shown raw.
func (f Field) render(value any) string {
	switch f.Kind {
	case kindText:
		text, _ := value.(string)
		return text
	case kindNumber:
		return formatNumber(value)
	case kindBool:
		flag, ok := value.(bool)
		if !ok {
			return ""
		}
		if flag {
			return "Sí"
		}
		return "No"
	case kindDate:
		text, _ := value.(string)
		if len(text) > len(time.DateOnly) {
			text = text[:len(time.DateOnly)]
		}
		if day, err := time.Parse(time.DateOnly, text); err == nil {
			return day.Format("02/01/2006")
		}
		return ""
	case kindDateTime:
		text, _ := value.(string)
		if at, err := time.Parse(time.RFC3339, text); err == nil {
			return at.UTC().Format(time.RFC3339)
		}
		return ""
	case kindEnum:
		code, _ := value.(string)
		return optionName(f.Options, code)
	case kindEnumList:
		return optionNames(f.Options, value)
	case kindState:
		return renderState(value)
	}
	return ""
}

func optionName(options map[string]string, code string) string {
	if code == "" {
		return ""
	}
	if name, ok := options[code]; ok {
		return name
	}
	return "Otro"
}

func optionNames(options map[string]string, value any) string {
	list, ok := value.([]any)
	if !ok {
		return ""
	}
	if len(list) == 0 {
		return "Ninguno"
	}
	names := make([]string, 0, len(list))
	for _, item := range list {
		if code, ok := item.(string); ok {
			names = append(names, optionName(options, code))
		}
	}
	return strings.Join(names, ", ")
}

func renderState(value any) string {
	snapshot, ok := value.(map[string]any)
	if !ok {
		return ""
	}
	parts := []string{}
	if status, ok := snapshot["status"].(string); ok && status != "" {
		parts = append(parts, optionName(membershipStatusNames, status))
	}
	if roles := optionNames(roleNames, snapshot["roles"]); roles != "" {
		parts = append(parts, roles)
	}
	return strings.Join(parts, " · ")
}

func formatNumber(value any) string {
	number, ok := value.(float64)
	if !ok {
		return ""
	}
	if number == math.Trunc(number) && math.Abs(number) < 1e15 {
		return strconv.FormatInt(int64(number), 10)
	}
	return strconv.FormatFloat(number, 'f', 2, 64)
}
