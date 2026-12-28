package config

import (
	"errors"
	"fmt"
	"net"
	"strings"
	"time"

	"github.com/tiagofur/muebles-backend/internal/mail"
)

// parseAlertEmails reads the comma-separated recipients of server alerts. An
// operator who asked for alerts must not find out later that none could be
// sent, so a bad address or a server without email refuses to boot.
func parseAlertEmails(raw string, canSend bool) ([]string, error) {
	var addresses []string
	for _, address := range strings.Split(raw, ",") {
		address = strings.TrimSpace(address)
		if address == "" {
			continue
		}
		if !mail.ValidAddress(address) {
			return nil, errors.New("ALERT_EMAILS must be plain addresses separated by commas")
		}
		addresses = append(addresses, address)
	}
	if len(addresses) > 0 && !canSend {
		return nil, errors.New("ALERT_EMAILS needs email delivery: set SMTP_HOST")
	}
	return addresses, nil
}

// parseMetricsAddr accepts host:port or :port, never the API's own port: Caddy
// publishes that one.
func parseMetricsAddr(raw, apiPort string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", nil
	}
	_, port, err := net.SplitHostPort(raw)
	if err != nil || port == "" {
		return "", fmt.Errorf("METRICS_ADDR must be host:port or :port, got %q", raw)
	}
	if port == apiPort {
		return "", errors.New("METRICS_ADDR must not use the API port: /metrics has no authentication")
	}
	return raw, nil
}

// parseBackupAlertAfter reads how old the last backup may be before alerting.
// The default leaves room for a nightly backup that starts late; 0 is for who
// backs up with something else.
func parseBackupAlertAfter(raw string) (time.Duration, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return 36 * time.Hour, nil
	}
	after, err := time.ParseDuration(raw)
	if err != nil || after < 0 || after > 0 && after < time.Hour {
		return 0, fmt.Errorf("BACKUP_ALERT_AFTER must be 0 or a duration of 1h or more, got %q", raw)
	}
	return after, nil
}
