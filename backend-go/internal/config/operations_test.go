package config

import (
	"slices"
	"testing"
	"time"
)

func TestParseAlertEmails(t *testing.T) {
	got, err := parseAlertEmails(" a@example.com, ,b@example.com ", true)
	if err != nil || !slices.Equal(got, []string{"a@example.com", "b@example.com"}) {
		t.Fatalf("got %v, %v", got, err)
	}
	if got, err := parseAlertEmails("", false); err != nil || got != nil {
		t.Fatalf("empty = %v, %v", got, err)
	}
	for raw, canSend := range map[string]bool{"a@example.com": false, "Ana <a@example.com>": true, "nope": true, "a@example.com\r\nBcc: x@example.com": true} {
		if _, err := parseAlertEmails(raw, canSend); err == nil {
			t.Errorf("%q with canSend=%t was accepted", raw, canSend)
		}
	}
}

func TestParseMetricsAddr(t *testing.T) {
	for _, raw := range []string{"", ":9091", "127.0.0.1:9091"} {
		if got, err := parseMetricsAddr(raw, "8080"); err != nil || got != raw {
			t.Errorf("%q = %q, %v", raw, got, err)
		}
	}
	for _, raw := range []string{"9091", ":8080", "0.0.0.0:8080", "host:"} {
		if _, err := parseMetricsAddr(raw, "8080"); err == nil {
			t.Errorf("%q was accepted", raw)
		}
	}
}

func TestParseBackupAlertAfter(t *testing.T) {
	for raw, want := range map[string]time.Duration{"": 36 * time.Hour, "0": 0, "26h": 26 * time.Hour} {
		if got, err := parseBackupAlertAfter(raw); err != nil || got != want {
			t.Errorf("%q = %v, %v", raw, got, err)
		}
	}
	for _, raw := range []string{"36", "-1h", "5m", "daily"} {
		if _, err := parseBackupAlertAfter(raw); err == nil {
			t.Errorf("%q was accepted", raw)
		}
	}
}

func TestParseTraceSamplePercent(t *testing.T) {
	for raw, want := range map[string]float64{"": 1, "0": 0, "0.5": 0.5, "100": 100} {
		if got, err := parseTraceSamplePercent(raw); err != nil || got != want {
			t.Errorf("%q = %v, %v", raw, got, err)
		}
	}
	for _, raw := range []string{"-1", "101", "NaN", "Inf", "1%"} {
		if _, err := parseTraceSamplePercent(raw); err == nil {
			t.Errorf("%q was accepted", raw)
		}
	}
}
