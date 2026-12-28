// Package audit owns the vocabulary of the durable security trail (#461):
// which events exist, which details each one may carry and how a person reads
// them. Storage uses it to decide what is written; the API uses it to turn a
// row into a sentence. An event or a detail absent from the catalog is never
// serialized nor rendered raw.
package audit

import "sort"

// Category groups events for filtering.
type Category string

const (
	CategoryAccess       Category = "access"
	CategoryTeam         Category = "team"
	CategoryOrganization Category = "organization"
	CategorySupport      Category = "support"
	CategoryDevices      Category = "devices"
	CategoryCatalog      Category = "catalog"
	CategorySales        Category = "sales"
	CategoryProduction   Category = "production"
	// CategoryOther only classifies rows whose type or schema version this
	// build does not know. It is never declared by an event.
	CategoryOther Category = "other"
)

// SchemaVersion is the newest detail schema this build can read.
const SchemaVersion = 1

// business categories describe the workshop's commercial and production work.
// A platform administrator without a support session sees that such an event
// happened, never its content.
func (c Category) business() bool {
	return c == CategoryCatalog || c == CategorySales || c == CategoryProduction
}

// Kind says how a detail is shown.
type Kind int

const (
	// kindHidden is stored for investigation and never rendered: opaque ids,
	// fingerprints, versions and structured evidence.
	kindHidden Kind = iota
	kindText
	kindNumber
	kindBool
	kindDate
	kindDateTime
	kindEnum
	// kindEnumList renders a list of codes with their Spanish names.
	kindEnumList
	// kindState is a {status, roles, version} snapshot of a before/after pair.
	kindState
)

// Field is one allowed detail of an event.
type Field struct {
	Key     string
	Label   string
	Kind    Kind
	Options map[string]string
	// Members are the only keys allowed when the value is an object or a list
	// of objects. A dot goes one level deeper and "*" stands for any key.
	Members []string
}

// Definition declares one event type.
type Definition struct {
	Type     string
	Category Category
	// Sentence reads as a full Spanish sentence. {actor}, {target},
	// {project} and {email} resolve to names, with a neutral wording when the
	// name is not available.
	Sentence string
	// Attention marks refusals and risk signals worth a second look.
	Attention bool
	// Routine marks what a client does on its own, many times a day. It is
	// listed only when its category is asked for, so it does not bury the rest.
	Routine bool
	Fields  []Field
}

func (d Definition) field(key string) (Field, bool) {
	for _, f := range d.Fields {
		if f.Key == key {
			return f, true
		}
	}
	return Field{}, false
}

// Business reports whether the content belongs to the workshop's own work.
func (d Definition) Business() bool { return d.Category.business() }

// Lookup returns the definition of a known event type.
func Lookup(eventType string) (Definition, bool) {
	d, ok := byType[eventType]
	return d, ok
}

// Definitions returns every event sorted by type.
func Definitions() []Definition {
	out := make([]Definition, 0, len(byType))
	for _, d := range byType {
		out = append(out, d)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Type < out[j].Type })
	return out
}

// TypesIn returns the event types of a category, sorted. CategoryOther has
// none: its rows are the ones outside KnownTypes.
func TypesIn(category Category) []string {
	out := []string{}
	for _, d := range Definitions() {
		if d.Category == category {
			out = append(out, d.Type)
		}
	}
	return out
}

// KnownTypes returns every declared event type, sorted.
func KnownTypes() []string {
	defs := Definitions()
	out := make([]string, len(defs))
	for i, d := range defs {
		out[i] = d.Type
	}
	return out
}

// RoutineTypes returns the event types left out of an unfiltered reading.
func RoutineTypes() []string {
	out := []string{}
	for _, d := range Definitions() {
		if d.Routine {
			out = append(out, d.Type)
		}
	}
	return out
}

// ValidCategory reports whether a filter value is a known category.
func ValidCategory(value string) bool {
	return Category(value) == CategoryOther || len(TypesIn(Category(value))) > 0
}

func hidden(keys ...string) []Field {
	out := make([]Field, len(keys))
	for i, key := range keys {
		out[i] = Field{Key: key, Kind: kindHidden}
	}
	return out
}

// hiddenObject declares a structured detail with its members.
func hiddenObject(key string, members ...string) Field {
	return Field{Key: key, Kind: kindHidden, Members: members}
}

func text(key, label string) Field     { return Field{Key: key, Label: label, Kind: kindText} }
func number(key, label string) Field   { return Field{Key: key, Label: label, Kind: kindNumber} }
func boolean(key, label string) Field  { return Field{Key: key, Label: label, Kind: kindBool} }
func date(key, label string) Field     { return Field{Key: key, Label: label, Kind: kindDate} }
func dateTime(key, label string) Field { return Field{Key: key, Label: label, Kind: kindDateTime} }
func state(key, label string) Field {
	return Field{Key: key, Label: label, Kind: kindState, Members: []string{"status", "roles", "version"}}
}
func enum(key, label string, options map[string]string) Field {
	return Field{Key: key, Label: label, Kind: kindEnum, Options: options}
}
func enumList(key, label string, options map[string]string) Field {
	return Field{Key: key, Label: label, Kind: kindEnumList, Options: options}
}

func fields(groups ...any) []Field {
	out := []Field{}
	for _, group := range groups {
		switch typed := group.(type) {
		case Field:
			out = append(out, typed)
		case []Field:
			out = append(out, typed...)
		}
	}
	return out
}

var byType = func() map[string]Definition {
	out := make(map[string]Definition, len(definitions))
	for _, d := range definitions {
		if _, repeated := out[d.Type]; repeated {
			panic("audit: event declared twice: " + d.Type)
		}
		out[d.Type] = d
	}
	return out
}()
