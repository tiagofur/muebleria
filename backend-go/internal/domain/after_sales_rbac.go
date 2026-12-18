package domain

// Contrato (#1831): roles y validación de fotos de obra, garantías, mensajes
// internos y flujo técnico. Consumido por internal/api (photos.go,
// warranties.go, internal_messages.go). La lectura siempre exige además
// RoleCanAccessProjects + cartera (CanAccessOwnedResourceRoles).

// RoleCanOpenWarranty — create a warranty ticket. Same roles as the
// warranty_opened project event (TS rbac.ts PROJECT_EVENT_ROLES).
func RoleCanOpenWarranty(role UserRole) bool {
	return RoleCanAppendProjectEvent(role, "warranty_opened")
}

// RoleCanWorkWarranty — edit a ticket and its photos: whoever may open one,
// plus the floor technician who resolves it (warranty_technician roles).
func RoleCanWorkWarranty(role UserRole) bool {
	return RoleCanOpenWarranty(role) || role == RoleProduccion
}

// RoleCanDeleteWarranty — hard delete of a ticket (audited): managers only.
func RoleCanDeleteWarranty(role UserRole) bool {
	switch role {
	case RoleAdmin, RoleGerenteVentas, RoleGerenteProduccion:
		return true
	default:
		return false
	}
}

// RoleCanUpdateTechnicalWorkflow — engineer assignment and technical status
// (review, approval for production, workshop, installation). Not vendedor:
// approving for production is a technical sign-off, never "seller ⇒ gate".
func RoleCanUpdateTechnicalWorkflow(role UserRole) bool {
	switch role {
	case RoleAdmin, RoleGerenteVentas, RoleGerenteProduccion, RoleIngeniero, RoleProduccion:
		return true
	default:
		return false
	}
}

// RoleCanForceTechnicalRelease — skip the "every package loaded" guard when
// moving to ready_to_install/installing/completed: floor supervisors only.
func RoleCanForceTechnicalRelease(role UserRole) bool {
	return RoleCanSuperviseFloor(role)
}

// AvailableTechnicalTransitions mirrors TS getAvailableTechnicalTransitions
// (packages/domain/src/crm/technicalWorkflow.ts). Parity fixture:
// contracts/fixtures/technicalWorkflowTransitions.contract.json.
func AvailableTechnicalTransitions(current TechnicalStatus) []TechnicalStatus {
	switch current {
	case "", TechStatusPendingAssignment:
		return []TechnicalStatus{TechStatusInReview, TechStatusApprovedForProduction}
	case TechStatusInReview:
		return []TechnicalStatus{TechStatusApprovedForProduction, TechStatusChangesRequested}
	case TechStatusChangesRequested:
		return []TechnicalStatus{TechStatusInReview, TechStatusApprovedForProduction}
	case TechStatusApprovedForProduction:
		return []TechnicalStatus{TechStatusInWorkshop, TechStatusChangesRequested}
	case TechStatusInWorkshop:
		return []TechnicalStatus{TechStatusReadyToInstall, TechStatusChangesRequested}
	case TechStatusReadyToInstall:
		return []TechnicalStatus{TechStatusInstalled, TechStatusInWorkshop}
	case TechStatusInstalled:
		return []TechnicalStatus{TechStatusCompleted, TechStatusReadyToInstall}
	case TechStatusCompleted:
		return []TechnicalStatus{TechStatusInstalled}
	default:
		return []TechnicalStatus{TechStatusPendingAssignment}
	}
}

// TechnicalTransitionAllowed: staying in the current status is a no-op and
// always allowed; any other target must be an available transition.
func TechnicalTransitionAllowed(current, target TechnicalStatus) bool {
	if current == "" {
		current = TechStatusPendingAssignment
	}
	if target == current {
		return true
	}
	for _, next := range AvailableTechnicalTransitions(current) {
		if next == target {
			return true
		}
	}
	return false
}

// ValidProjectPhotoStage reports whether s is a known photo stage.
func ValidProjectPhotoStage(s ProjectPhotoStage) bool {
	switch s {
	case ProjectPhotoStageSurvey, ProjectPhotoStageInWorkshop, ProjectPhotoStageInstalled, ProjectPhotoStageDeliveryReceipt:
		return true
	default:
		return false
	}
}

// ValidInternalMessageType reports whether t is a known message type.
func ValidInternalMessageType(t ProjectInternalMessageType) bool {
	switch t {
	case InternalMsgComment, InternalMsgTechnicalQuery, InternalMsgQueryResponse,
		InternalMsgDesignChange, InternalMsgProductionAlert, InternalMsgGateApproval:
		return true
	default:
		return false
	}
}

// ValidWarrantyStatus, ValidWarrantyCategory, ValidWarrantyPriority and
// ValidWarrantyPhotoKind guard the ticket enums before they reach the DB.
func ValidWarrantyStatus(s WarrantyStatus) bool {
	switch s {
	case WarrantyStatusOpen, WarrantyStatusVisitScheduled, WarrantyStatusInProgress,
		WarrantyStatusResolved, WarrantyStatusCancelled:
		return true
	default:
		return false
	}
}

func ValidWarrantyCategory(c WarrantyCategory) bool {
	switch c {
	case WarrantyCategoryHardwareAdjustment, WarrantyCategoryDamagedPart, WarrantyCategoryFinishingDefect,
		WarrantyCategoryInstallationIssue, WarrantyCategoryOther:
		return true
	default:
		return false
	}
}

func ValidWarrantyPriority(p WarrantyPriority) bool {
	switch p {
	case WarrantyPriorityLow, WarrantyPriorityNormal, WarrantyPriorityUrgent:
		return true
	default:
		return false
	}
}

func ValidWarrantyPhotoKind(k WarrantyPhotoKind) bool {
	return k == WarrantyPhotoIssueReport || k == WarrantyPhotoResolutionProof
}
