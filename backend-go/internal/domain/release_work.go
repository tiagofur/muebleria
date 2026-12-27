package domain

import (
	"errors"
	"time"
)

// #741: control over the WORK of one exact ProductionRelease.
//
// Three different decisions are never conflated here: stopping the work
// (this file), cancelling the deal (Project.CommercialStatus, #678) and
// revoking a technical authorization (no such state exists: the release, its
// quote and its design revision stay immutable and readable). A stopped work
// admits no new advance; what was already produced, reserved, bought or
// dispatched is left exactly as it is.

// ReleaseWorkStatus is the current state of a release's work.
type ReleaseWorkStatus string

const (
	ReleaseWorkActive    ReleaseWorkStatus = "active"
	ReleaseWorkSuspended ReleaseWorkStatus = "suspended"
	ReleaseWorkCancelled ReleaseWorkStatus = "cancelled"
)

// ReleaseWorkAction is one command over the work.
type ReleaseWorkAction string

const (
	ReleaseWorkSuspend ReleaseWorkAction = "suspend"
	ReleaseWorkResume  ReleaseWorkAction = "resume"
	ReleaseWorkCancel  ReleaseWorkAction = "cancel"
)

// ReleaseWorkInitialVersion is the version of a work nobody decided about.
const ReleaseWorkInitialVersion = 1

// ReleaseWorkReasonMaxLength bounds the reason of a decision.
const ReleaseWorkReasonMaxLength = 500

// ResultingStatus is the state the action leaves the work in.
func (a ReleaseWorkAction) ResultingStatus() ReleaseWorkStatus {
	switch a {
	case ReleaseWorkSuspend:
		return ReleaseWorkSuspended
	case ReleaseWorkCancel:
		return ReleaseWorkCancelled
	default:
		return ReleaseWorkActive
	}
}

var (
	// ErrReleaseWorkSuspended / ErrReleaseWorkCancelled block every new
	// advance of the stopped work. The copy is shown verbatim.
	ErrReleaseWorkSuspended = errors.New("El trabajo de esta liberación está suspendido: reanudalo desde Producción antes de continuar")
	ErrReleaseWorkCancelled = errors.New("El trabajo de esta liberación fue cancelado y no admite avances; lo ya registrado se conserva como historial")
	// ErrReleaseWorkNotSuspended: resume only answers a suspension.
	ErrReleaseWorkNotSuspended = errors.New("El trabajo de esta liberación no está suspendido")
	// ErrReleaseWorkAbsent: an older release that owns no work has nothing
	// to stop; the decision belongs to the release that does.
	ErrReleaseWorkAbsent = errors.New("Esta liberación no tiene trabajo que controlar: la obra se fabrica con otra liberación")
	// ErrReleaseWorkDealCancelled: a commercially cancelled obra does not
	// resume work by itself.
	ErrReleaseWorkDealCancelled = errors.New("La obra está cancelada comercialmente: el trabajo no se puede reanudar")
	// ErrReleaseWorkReservations: nothing frees an active reservation except
	// dispatching its list, and a cancelled work dispatches nothing, so the
	// material would stay blocked for every obra. Releasing it by itself is
	// #680.
	ErrReleaseWorkReservations = errors.New("Este trabajo tiene material reservado que quedaría bloqueado para siempre: antes de cancelar, en Almacén marcá despachadas sus listas y desmarcalas para devolverlo al stock. Si no, suspendelo")
	// ErrReleaseWorkCommitments: cancelling leaves open commitments behind
	// and the actor has not acknowledged them.
	ErrReleaseWorkCommitments = errors.New("Este trabajo tiene compromisos abiertos: revisalos y confirmá que quedan pendientes antes de cancelar")
)

// GuardReleaseWork answers whether the work in the given state admits new
// advances.
func GuardReleaseWork(status ReleaseWorkStatus) error {
	switch status {
	case ReleaseWorkActive:
		return nil
	case ReleaseWorkCancelled:
		return ErrReleaseWorkCancelled
	default:
		return ErrReleaseWorkSuspended
	}
}

// ValidateReleaseWorkTransition reports why the action does not apply to the
// current status. Cancellation is final.
func ValidateReleaseWorkTransition(current ReleaseWorkStatus, action ReleaseWorkAction) error {
	if current == ReleaseWorkCancelled {
		return ErrReleaseWorkCancelled
	}
	switch action {
	case ReleaseWorkSuspend:
		if current == ReleaseWorkSuspended {
			return ErrReleaseWorkSuspended
		}
	case ReleaseWorkResume:
		if current != ReleaseWorkSuspended {
			return ErrReleaseWorkNotSuspended
		}
	}
	return nil
}

// IsPhysicalWorkBlocker reports the gate refusals whose message is the
// actionable copy the operator must read (#740/#741).
func IsPhysicalWorkBlocker(err error) bool {
	for _, blocker := range []error{
		ErrPhysicalWorkEngineeringPending, ErrPhysicalWorkMaterialsPending,
		ErrPhysicalWorkReleaseMismatch, ErrPhysicalWorkMaterialsCommitted,
		ErrReleaseWorkSuspended, ErrReleaseWorkCancelled,
	} {
		if errors.Is(err, blocker) {
			return true
		}
	}
	return false
}

// ReleaseWorkCommitmentKind names something a cancelled work leaves behind.
type ReleaseWorkCommitmentKind string

const (
	CommitmentPhysicalProgress      ReleaseWorkCommitmentKind = "physical_progress"
	CommitmentMaterialsAuthorized   ReleaseWorkCommitmentKind = "materials_authorized"
	CommitmentReservations          ReleaseWorkCommitmentKind = "reservations"
	CommitmentDispatchedLists       ReleaseWorkCommitmentKind = "dispatched_lists"
	CommitmentPurchaseOrders        ReleaseWorkCommitmentKind = "purchase_orders"
	CommitmentOpenActivities        ReleaseWorkCommitmentKind = "open_activities"
	CommitmentExternalManufacturing ReleaseWorkCommitmentKind = "external_manufacturing"
)

// ReleaseWorkCommitment is one open commitment. Nothing compensates it
// automatically: stock and purchases move only through their own commands
// (#680). ReleaseLinked is false when the record belongs to the obra but does
// not prove which release it was for; that link is reported, never guessed.
type ReleaseWorkCommitment struct {
	Kind          ReleaseWorkCommitmentKind `json:"kind"`
	Count         int                       `json:"count"`
	ReleaseLinked bool                      `json:"release_linked"`
}

// ReleaseWorkDecision is one immutable entry of the history.
type ReleaseWorkDecision struct {
	Action        ReleaseWorkAction       `json:"action"`
	Version       int                     `json:"version"`
	Reason        string                  `json:"reason,omitempty"`
	DecidedBy     string                  `json:"decided_by"`
	DecidedByName string                  `json:"decided_by_name,omitempty"`
	DecidedAt     time.Time               `json:"decided_at"`
	Commitments   []ReleaseWorkCommitment `json:"commitments,omitempty"`
}

// ReleaseWorkState is the current state of one release's work. LastDecision
// is nil while nobody decided anything.
type ReleaseWorkState struct {
	ReleaseID     string               `json:"release_id"`
	ReleaseNumber int                  `json:"release_number"`
	Status        ReleaseWorkStatus    `json:"status"`
	Version       int                  `json:"version"`
	LastDecision  *ReleaseWorkDecision `json:"last_decision,omitempty"`
}
