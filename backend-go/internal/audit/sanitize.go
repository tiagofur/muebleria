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
		dropped := dropUndeclaredMembers(key, value, field.Members)
		undeclared = append(undeclared, dropped...)
		normalized[key] = cleanValue(value)
	}
	if len(undeclared) > 0 {
		sort.Strings(undeclared)
		normalized[UndeclaredKey] = undeclared
	}
	out, err := json.Marshal(normalized)
	return string(out), undeclared, err
}

// dropUndeclaredMembers removes from an object, or from the objects of a list,
// every key that the field does not declare.
func dropUndeclaredMembers(path string, value any, members []string) []string {
	dropped := []string{}
	switch typed := value.(type) {
	case map[string]any:
		for name, nested := range typed {
			_, isObject := nested.(map[string]any)
			if isObject || !slices.Contains(members, name) {
				dropped = append(dropped, path+"."+name)
				delete(typed, name)
				continue
			}
			dropped = append(dropped, dropUndeclaredMembers(path+"."+name, nested, nil)...)
		}
	case []any:
		for _, item := range typed {
			for _, name := range dropUndeclaredMembers(path, item, members) {
				if !slices.Contains(dropped, name) {
					dropped = append(dropped, name)
				}
			}
		}
	}
	return dropped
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
