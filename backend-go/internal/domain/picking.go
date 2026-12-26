package domain

import (
	"errors"
	"time"
)

// Picking list states of one project × material kind.
const (
	PickingStatusPendiente  = "pendiente"
	PickingStatusDespachado = "despachado"
)

var (
	ErrPickingProjectNotFound   = errors.New("obra no encontrada")
	ErrPickingAlreadyDispatched = errors.New("esta lista ya está despachada")
	ErrPickingNotDispatched     = errors.New("esta lista no está despachada")
)

// PickingDispatchLine is the full quantity of one material the list hands
// over. The server decides what is tracked and what is left to debit.
type PickingDispatchLine struct {
	MaterialID string
	Quantity   float64
}

// PickingDispatchCommand dispatches one project × material list (#680).
type PickingDispatchCommand struct {
	ProjectID string
	Material  StockMaterialKind
	// ProductionReleaseID is the exact canonical release being dispatched
	// (#1895). Required, without Lines, when the project has one.
	ProductionReleaseID string
	Lines               []PickingDispatchLine
	ByUserID            *string
	ByName              *string
	At                  time.Time
}

// PickingRevertCommand returns one dispatched list to pendiente (#680).
type PickingRevertCommand struct {
	ProjectID string
	Material  StockMaterialKind
	ByUserID  *string
	ByName    *string
}

// PickingCommandResult is the committed outcome of a dispatch or a revert.
type PickingCommandResult struct {
	Picking   ProjectPicking  `json:"picking"`
	Movements []StockMovement `json:"movements"`
	// UntrackedMaterialIDs names the lines without a stock row: the list is
	// dispatched, but there was no balance to debit.
	UntrackedMaterialIDs []string `json:"untracked_material_ids"`
	// Planning is present only when the dispatch consumed reservations.
	Planning *MaterialPlanning `json:"planning,omitempty"`
}
