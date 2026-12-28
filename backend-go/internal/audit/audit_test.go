package audit

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

func decode(t *testing.T, encoded string) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal([]byte(encoded), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestEncodeRejectsSecretFields(t *testing.T) {
	for _, details := range []map[string]any{
		{"token": "x"},
		{"Password": "x"},
		{"before": map[string]any{"refresh_token": "x"}},
		{"inventory": []any{map[string]any{"pairing_code": "x"}}},
		{"before": map[string]any{"session_token": "x"}},
		{"clientSecret": "x"},
		{"recovery-codes": []any{"x"}},
	} {
		if encoded, _, err := Encode("membership_offboarded", details); err == nil {
			t.Fatalf("Encode(%v) = %s, want an error", details, encoded)
		}
	}
}

func TestEncodeKeepsOnlyDeclaredDetails(t *testing.T) {
	encoded, undeclared, err := Encode("membership_suspended", map[string]any{
		"reason": "Vacaciones", "request_id": "request-461-a", "customer_phone": "555-0100", "salary": 10,
	})
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"customer_phone", "salary"}; !reflect.DeepEqual(undeclared, want) {
		t.Fatalf("undeclared = %v, want %v", undeclared, want)
	}
	stored := decode(t, encoded)
	if stored["reason"] != "Vacaciones" || stored["request_id"] != "request-461-a" {
		t.Fatalf("declared details were lost: %s", encoded)
	}
	if strings.Contains(encoded, "555-0100") {
		t.Fatalf("an undeclared value was stored: %s", encoded)
	}

	encoded, undeclared, err = Encode("membership_suspended", map[string]any{
		"before": map[string]any{"status": "active", "customer_phone": "555-0100"},
	})
	if err != nil || !reflect.DeepEqual(undeclared, []string{"before.customer_phone"}) || strings.Contains(encoded, "555-0100") || !strings.Contains(encoded, "active") {
		t.Fatalf("nested detail stored %s, undeclared %v, err %v", encoded, undeclared, err)
	}

	structured := `{"by_furniture_type":{"inferior":{"mode":"handle","extra":"555-0100"},"alto":{"mode":"gola","topProfileId":"p1"}}}`
	var details map[string]any
	if err := json.Unmarshal([]byte(structured), &details); err != nil {
		t.Fatal(err)
	}
	encoded, undeclared, err = Encode("grip_style_updated", details)
	if err != nil || !reflect.DeepEqual(undeclared, []string{"by_furniture_type.inferior.extra"}) ||
		strings.Contains(encoded, "555-0100") || !strings.Contains(encoded, `"alto":{"mode":"gola","topProfileId":"p1"}`) {
		t.Fatalf("structured detail stored %s, undeclared %v, err %v", encoded, undeclared, err)
	}

	encoded, undeclared, err = Encode("event_of_the_future", map[string]any{"anything": "value-1"})
	if err != nil || len(undeclared) != 1 || strings.Contains(encoded, "value-1") {
		t.Fatalf("unknown event stored %s, undeclared %v, err %v", encoded, undeclared, err)
	}
}

func TestEncodeRedactsCredentialsInsideText(t *testing.T) {
	for _, secret := range []string{
		"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl",
		"Bearer abcdefghijklmnop1234",
		"https://granete.test/accept-invitation?token=abc123def",
		"https://bucket.test/file?X-Amz-Signature=deadbeef",
		"https://granete.test/x?access_token=abc123def",
	} {
		encoded, _, err := Encode("membership_suspended", map[string]any{"reason": "mirá esto " + secret})
		if err != nil {
			t.Fatal(err)
		}
		for _, leak := range []string{"eyJzdWIi", "abcdefghijklmnop1234", "abc123def", "deadbeef"} {
			if strings.Contains(encoded, leak) {
				t.Fatalf("credential stored: %s", encoded)
			}
		}
		if !strings.Contains(encoded, "mirá esto") {
			t.Fatalf("the rest of the reason was lost: %s", encoded)
		}
	}
	long, _, err := Encode("membership_suspended", map[string]any{"reason": strings.Repeat("ñ", 5000)})
	if err != nil || len([]rune(long)) > maxTextLength+50 {
		t.Fatalf("free text is not bounded: %d runes, err %v", len([]rune(long)), err)
	}
}

func TestRenderSentenceAndTypedDetails(t *testing.T) {
	view := Render(Row{
		EventType: "membership_roles_changed", SchemaVersion: 1, ActorKind: ActorPerson, ActorName: "Ana", TargetName: "Luis",
		Details: map[string]any{
			"target_user_id": "9f0c", "before": map[string]any{"roles": []any{"vendedor"}, "version": 1.0},
			"after": map[string]any{"roles": []any{"gerente_ventas", "ingeniero"}, "version": 2.0},
		},
	}, ReaderWorkshop)
	if view.Sentence != "Ana cambió los roles de Luis." || !view.Known || view.Category != CategoryTeam {
		t.Fatalf("view = %+v", view)
	}
	want := []Detail{
		{Key: "before", Label: "Antes", Value: "Vendedor"},
		{Key: "after", Label: "Ahora", Value: "Gerente de ventas, Ingeniero"},
	}
	if !reflect.DeepEqual(view.Details, want) {
		t.Fatalf("details = %+v, want %+v", view.Details, want)
	}

	rejected := Render(Row{EventType: "login_failed", SchemaVersion: 1, ActorKind: ActorSystem}, ReaderPlatform)
	if rejected.Sentence != "Un intento de ingreso de una persona sin identificar fue rechazado." || !rejected.Attention {
		t.Fatalf("anonymous sign-in = %+v", rejected)
	}
}

func TestRenderUnknownEventNeverShowsItsContent(t *testing.T) {
	for _, row := range []Row{
		{EventType: "event_of_the_future", SchemaVersion: 1, Details: map[string]any{"reason": "raw-content"}},
		{EventType: "membership_suspended", SchemaVersion: SchemaVersion + 1, Details: map[string]any{"reason": "raw-content"}},
	} {
		view := Render(row, ReaderWorkshop)
		if view.Known || view.Category != CategoryOther || len(view.Details) != 0 || view.Sentence != unknownSentence {
			t.Fatalf("unknown event rendered as %+v", view)
		}
	}
}

func TestRenderHidesTheWorkshopsBusinessFromThePlatform(t *testing.T) {
	payment := Row{
		EventType: "project_deposit_recorded", SchemaVersion: 1, ActorKind: ActorPerson, ActorName: "Ana", ProjectName: "Casa Robles",
		Details: map[string]any{"amount": 15000.0, "currency": "MXN"},
	}
	view := Render(payment, ReaderPlatform)
	if !view.Restricted || len(view.Details) != 0 || strings.Contains(view.Sentence, "Casa Robles") || strings.Contains(view.Sentence, "Ana") {
		t.Fatalf("platform sees the workshop's business: %+v", view)
	}
	if own := Render(payment, ReaderWorkshop); own.Restricted || len(own.Details) != 2 {
		t.Fatalf("the workshop lost its own detail: %+v", own)
	}

}

// SQL functions and older rows did not go through Encode.
func TestRenderCleansStoredText(t *testing.T) {
	view := Render(Row{EventType: "session_revoked_by_organization_admin", SchemaVersion: 1, Details: map[string]any{
		"reason": "usó https://granete.test/reset-password?token=abc123def",
	}}, ReaderWorkshop)
	if len(view.Details) != 1 || strings.Contains(view.Details[0].Value, "abc123def") || !strings.Contains(view.Details[0].Value, "usó") {
		t.Fatalf("details = %+v", view.Details)
	}
}

func TestDefinitionsAreReadable(t *testing.T) {
	for _, d := range Definitions() {
		for _, f := range d.Fields {
			if secretName(f.Key) {
				t.Errorf("%s declares %q, which Encode rejects", d.Type, f.Key)
			}
		}
		if !strings.HasSuffix(d.Sentence, ".") || strings.Contains(d.Sentence, "_") {
			t.Errorf("%s: %q is not a sentence", d.Type, d.Sentence)
		}
		seen := map[string]bool{}
		for _, f := range d.Fields {
			if seen[f.Key] {
				t.Errorf("%s declares %s twice", d.Type, f.Key)
			}
			seen[f.Key] = true
			if (f.Kind == kindHidden) != (f.Label == "") {
				t.Errorf("%s.%s: a shown detail needs a label and a hidden one has none", d.Type, f.Key)
			}
		}
	}
	if !ValidCategory("team") || !ValidCategory("other") || ValidCategory("nope") || ValidCategory("") {
		t.Error("category validation is wrong")
	}
}
