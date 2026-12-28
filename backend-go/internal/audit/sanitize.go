package audit

import (
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strings"
)

// UndeclaredKey lists, by name only, the details dropped because the catalog
// does not declare them.
const UndeclaredKey = "undeclared_fields"

// maxTextLength bounds free text. The longest legitimate value is a reason
// typed by a person.
const maxTextLength = 1000

var forbiddenKeys = map[string]struct{}{
	"authorization": {}, "cookie": {}, "password": {}, "password_hash": {},
	"access_token": {}, "refresh_token": {}, "token": {}, "secret": {},
	"totp_secret": {}, "recovery_code": {}, "pairing_code": {},
	"invitation_token": {}, "device_secret": {}, "signed_url": {}, "code_verifier": {},
}

// credentialValue matches credentials that travel inside an otherwise allowed
// text: a signed token, a bearer header or a link that carries a credential in
// its query.
var credentialValue = regexp.MustCompile(
	`eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(\.[A-Za-z0-9_-]*)?` +
		`|(?i)\bbearer\s+[A-Za-z0-9._~+/=-]{16,}` +
		`|(?i)[?&#](token|secret|code|signature|x-amz-[a-z-]+)=[^\s&#]+`)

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
		if _, declared := definition.field(key); !declared && key != "request_id" {
			undeclared = append(undeclared, key)
			delete(normalized, key)
			continue
		}
		normalized[key] = cleanValue(value)
	}
	if len(undeclared) > 0 {
		sort.Strings(undeclared)
		normalized[UndeclaredKey] = undeclared
	}
	out, err := json.Marshal(normalized)
	return string(out), undeclared, err
}

func forbiddenKey(value any) string {
	switch typed := value.(type) {
	case map[string]any:
		for key, nested := range typed {
			if _, blocked := forbiddenKeys[strings.ToLower(key)]; blocked {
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

func cleanValue(value any) any {
	switch typed := value.(type) {
	case string:
		clean := credentialValue.ReplaceAllString(typed, redacted)
		if runes := []rune(clean); len(runes) > maxTextLength {
			clean = string(runes[:maxTextLength]) + "…"
		}
		return clean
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
