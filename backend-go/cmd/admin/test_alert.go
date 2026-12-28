package main

import (
	"context"
	"errors"
	"flag"
	"log"
	"time"

	"github.com/tiagofur/muebles-backend/internal/alerts"
	"github.com/tiagofur/muebles-backend/internal/config"
	"github.com/tiagofur/muebles-backend/internal/mail"
)

// runTestAlert proves the whole path with the server's own configuration:
// run it inside the backend container.
func runTestAlert(args []string) {
	fs := flag.NewFlagSet("test-alert", flag.ExitOnError)
	_ = fs.Parse(args)
	cfg, err := config.LoadConfig()
	if err != nil {
		fatal(err)
	}
	if cfg.SMTP == nil || len(cfg.AlertEmails) == 0 {
		fatal(errors.New("alerts are not configured: set SMTP_HOST and ALERT_EMAILS"))
	}
	sender, err := mail.NewSMTPSender(*cfg.SMTP)
	if err != nil {
		fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	if !alerts.Send(ctx, sender, cfg.AlertEmails, cfg.PublicAppURL,
		[]string{"Prueba de alertas"}, []string{"Prueba de alertas\nSi te llegó este correo, las alertas funcionan."}) {
		fatal(errors.New("no recipient could be reached: the reason is above"))
	}
	log.Printf("Alerta de prueba enviada.")
}
