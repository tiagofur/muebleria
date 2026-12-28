package audit

import (
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"sort"
	"strings"
)

// UndeclaredKey lists, by name only, the details dropped because the catalog
// does not declare them.
const UndeclaredKey = "undeclared_fields"

// maxTextLength bounds free text. The longest legitimate value is a reason
// typed by a person.
const maxTextLength = 1000

// secretEndings are the endings of a field name that carries a credential, once
// the name is in lower case and without separators: session_token, clientSecret
// and recovery-codes all match.
var secretEndings = []string{
	"token", "secret", "password", "passwordhash", "passphrase", "cookie", "authorization",
	"credential", "recoverycode", "pairingcode", "codeverifier", "signedurl", "apikey", "privatekey",
}

func secretName(key string) bool {
	name := strings.TrimSuffix(strings.NewReplacer("_", "", "-", "").Replace(strings.ToLower(key)), "s")
	for _, ending := range secretEndings {
		if strings.HasSuffix(name, ending) {
			return true
		}
	}
	return false
}

// credentialValue matches credentials that travel inside an otherwise allowed
// text: a signed token, a bearer header or a link that carries a credential in
// its query.
var credentialValue = regexp.MustCompile(
	`eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(\.[A-Za-z0-9_-]*)?` +
		`|(?i)\bbearer\s+[A-Za-z0-9._~+/=-]{16,}` +
		`|(?i)[?&#]([\w.-]*(token|secret|password|code|signature|credential|key)|x-amz-[a-z-]+)=[^\s&#]+`)

// Strict makes an undeclared detail an error. Test suites that run the real
// writers turn it on, so a forgotten declaration fails there instead of losing
// evidence in production.
var Strict bool

const redacted = "[credencial omitida]"

// Encode turns the details of an event into the JSON that is stored.
//
// A field named like a secret rejects the event, so the mutation that carries
// it rolls back: that is a programming error that must never reach the trail.
// Any other detail the catalog does not declare is left out and named in
// UndeclaredKey. The evidence that something happened survives and unreviewed
// data is not written.
func Encode(eventType string, details map[string]any) (encoded string, undeclared []string, err error) {
	if len(details) == 0 {
		return "{}", nil, nil
	}
	raw, err := json.Marshal(details)
	if err != nil {
		return "", nil, err
	}
	var normalized map[string]any
	if err := json.Unmarshal(raw, &normalized); err != nil {
		return "", nil, err
	}
	if key := forbiddenKey(normalized); key != "" {
		return "", nil, fmt.Errorf("security audit details contain forbidden secret field %q", key)
	}
	definition, _ := Lookup(eventType)
	for key, value := range normalized {
		field, declared := definition.field(key)
		if !declared && key != "request_id" {
			undeclared = append(undeclared, key)
			delete(normalized, key)
			continue
		}
		kept, dropped := keepDeclaredMembers(key, value, field.Members)
		undeclared = append(undeclared, dropped...)
		normalized[key] = cleanValue(kept)
	}
	if len(undeclared) > 0 {
		sort.Strings(undeclared)
		undeclared = slices.Compact(undeclared)
		if Strict {
			return "", undeclared, fmt.Errorf("security audit event %s has undeclared details %v", eventType, undeclared)
		}
		normalized[UndeclaredKey] = undeclared
	}
	out, err := json.Marshal(normalized)
	return string(out), undeclared, err
}

// keepDeclaredMembers leaves in an object, or in the objects of a list, only the
// members the field declares, and names the ones it dropped.
func keepDeclaredMembers(path string, value any, members []string) (kept any, dropped []string) {
	switch typed := value.(type) {
	case map[string]any:
		for name, nested := range typed {
			inner, declared := membersUnder(members, name)
			memberPath := path + "." + name
			if !declared || (len(inner) == 0 && holdsObjects(nested)) {
				dropped = append(dropped, memberPath)
				delete(typed, name)
				continue
			}
			result, nestedDropped := keepDeclaredMembers(memberPath, nested, inner)
			typed[name] = result
			dropped = append(dropped, nestedDropped...)
		}
	case []any:
		for i, item := range typed {
			result, nestedDropped := keepDeclaredMembers(path, item, members)
			typed[i] = result
			dropped = append(dropped, nestedDropped...)
		}
	}
	return value, dropped
}

// membersUnder returns the declarations that continue inside name. "*" stands
// for any name: the keys of that object are data, such as a material role.
func membersUnder(members []string, name string) (inner []string, declared bool) {
	for _, member := range members {
		head, rest, nested := strings.Cut(member, ".")
		if head != name && head != "*" {
			continue
		}
		declared = true
		if nested {
			inner = append(inner, rest)
		}
	}
	return inner, declared
}

func holdsObjects(value any) bool {
	switch typed := value.(type) {
	case map[string]any:
		return true
	case []any:
		return slices.ContainsFunc(typed, holdsObjects)
	}
	return false
}

func forbiddenKey(value any) string {
	switch typed := value.(type) {
	case map[string]any:
		for key, nested := range typed {
			if secretName(key) {
				return key
			}
			if found := forbiddenKey(nested); found != "" {
				return found
			}
		}
	case []any:
		for _, nested := range typed {
			if found := forbiddenKey(nested); found != "" {
				return found
			}
		}
	}
	return ""
}

// Clean redacts the credentials inside the text of already stored details.
func Clean(details map[string]any) map[string]any {
	cleanValue(details)
	return details
}

func cleanText(value string) string {
	clean := credentialValue.ReplaceAllString(value, redacted)
	if runes := []rune(clean); len(runes) > maxTextLength {
		clean = string(runes[:maxTextLength]) + "…"
	}
	return clean
}

func cleanValue(value any) any {
	switch typed := value.(type) {
	case string:
		return cleanText(typed)
	case map[string]any:
		for key, nested := range typed {
			typed[key] = cleanValue(nested)
		}
	case []any:
		for i, nested := range typed {
			typed[i] = cleanValue(nested)
		}
	}
	return value
}
