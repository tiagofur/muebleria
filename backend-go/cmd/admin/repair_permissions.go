package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"syscall"
	"time"
)

func runRepairPermissions(args []string) {
	fs := flag.NewFlagSet("repair-permissions", flag.ExitOnError)
	apply := fs.Bool("apply", false, "correct the permissions (default: dry-run, report only)")
	_ = fs.Parse(args)

	store, closeStore, err := openStore()
	if err != nil {
		fatal(err)
	}
	defer closeStore()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	// Ctrl-C must also drop the temporary database.
	ctx, stop := signal.NotifyContext(ctx, os.Interrupt, syscall.SIGTERM)
	defer stop()
	log.Printf("Comparando los permisos con los que dejan las migraciones…")
	report, err := store.RepairPermissions(ctx, *apply)
	if err != nil {
		closeStore()
		fatal(fmt.Errorf("repairing permissions: %w", err))
	}
	for _, object := range report.UnknownObjects {
		log.Printf("AVISO: %s no viene de las migraciones; sus permisos no se tocan", object)
	}
	for _, object := range report.MissingObjects {
		log.Printf("AVISO: falta %s, que las migraciones crean", object)
	}
	if report.Clean() {
		log.Printf("Los permisos están bien.")
		return
	}
	total := len(report.Revoke) + len(report.Grant)
	if *apply {
		log.Printf("Listo: %d permisos corregidos.", total)
		return
	}
	for _, statement := range append(report.Revoke, report.Grant...) {
		log.Printf("  %s", statement)
	}
	log.Printf("Dry-run: %d permisos por corregir. Repetí con --apply para corregirlos.", total)
}
