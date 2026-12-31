package engine

import (
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// #1983 — the one rule that says which piece is a DOOR: the piece placed as
// `puerta` (instance override first). The material role only says which finish
// it follows: a drawer front shares FRENTE, and real catalogues call their
// doors FRENTES. TS twin: collectHingeBandDemand (hingeBandDemand.ts).

// placedAsDoor applies the rule. Only flat template parts carry no placement
// (the composed expansion always declares one, "custom" at least); the FRENTE
// role is all they say, so for them it still decides.
func placedAsDoor(placement, optionRole string) bool {
	placement = strings.TrimSpace(placement)
	if placement == "" {
		return hasFrontRole(optionRole)
	}
	return placement == string(domain.PlacementPuerta)
}

// hasFrontRole reports the front FINISH role — doors, drawer fronts and
// opening strips alike. Never use it to tell a door.
func hasFrontRole(optionRole string) bool {
	return strings.EqualFold(strings.TrimSpace(optionRole), frontRole)
}

// isDoorBoard is the layout side of the rule. A flat part is laid out as
// "custom" for its pose, but it never declared a placement.
func isDoorBoard(board *layoutBoard) bool {
	if board.flatPart {
		return placedAsDoor("", board.optionRole)
	}
	return placedAsDoor(board.placement, board.optionRole)
}
