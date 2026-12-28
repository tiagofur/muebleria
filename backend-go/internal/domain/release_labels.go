package domain

import (
	"fmt"
	"strings"
)

// Labels and QR bound to the exact ProductionRelease (#682). The printed
// identity is the physical piece/unit id derived from the release: scanning it
// tells which release the label belongs to, never authorizes production.

// ReleaseLabelSchemaVersion versions what a printed label says and encodes.
const ReleaseLabelSchemaVersion = 1

// ReleaseLabelMaxPerPrint bounds one recorded print.
const ReleaseLabelMaxPerPrint = 20000

// ReleaseLabelKind is what the label identifies.
type ReleaseLabelKind string

const (
	ReleaseLabelPieces  ReleaseLabelKind = "pieces"
	ReleaseLabelModules ReleaseLabelKind = "modules"
)

// ReleaseLabelFormat is how the labels left the system.
type ReleaseLabelFormat string

const (
	ReleaseLabelPDF     ReleaseLabelFormat = "pdf"
	ReleaseLabelZPL     ReleaseLabelFormat = "zpl"
	ReleaseLabelThermal ReleaseLabelFormat = "thermal"
	ReleaseLabelPack    ReleaseLabelFormat = "pack"
)

// ValidReleaseLabelPrint reports whether the kind and format are known.
func ValidReleaseLabelPrint(kind ReleaseLabelKind, format ReleaseLabelFormat) bool {
	switch kind {
	case ReleaseLabelPieces, ReleaseLabelModules:
	default:
		return false
	}
	switch format {
	case ReleaseLabelPDF, ReleaseLabelZPL, ReleaseLabelThermal, ReleaseLabelPack:
		return true
	}
	return false
}

// ReleaseLabelState tells whether the label's release still governs the obra.
type ReleaseLabelState string

const (
	ReleaseLabelCurrent    ReleaseLabelState = "current"
	ReleaseLabelSuperseded ReleaseLabelState = "superseded"
)

// ReleaseIDFromLabel returns the release a canonical piece/unit id was derived
// from; ids of other origins answer "".
func ReleaseIDFromLabel(labelID string) string {
	releaseID, rest, found := strings.Cut(labelID, ":")
	if !found || rest == "" {
		return ""
	}
	return releaseID
}

// ReleaseLabelNotice is the actionable warning for a label that must not be
// used to advance work; "" when nothing stands in the way.
func ReleaseLabelNotice(state ReleaseLabelState, work ReleaseWorkStatus, releaseNumber, currentNumber int, generated bool) string {
	switch {
	case state == ReleaseLabelSuperseded:
		return fmt.Sprintf("Etiqueta de la liberación #%d, reemplazada por la liberación #%d. No avances con ella: buscá la etiqueta vigente o consultá a producción", releaseNumber, currentNumber)
	case work != ReleaseWorkActive:
		return GuardReleaseWork(work).Error()
	case !generated:
		return fmt.Sprintf("La liberación #%d todavía no tiene piezas generadas en el taller", releaseNumber)
	}
	return ""
}
