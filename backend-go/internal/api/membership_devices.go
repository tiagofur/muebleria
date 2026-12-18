package api

import (
	"errors"
	"net/http"
	"time"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// Organization-admin view of a member's SketchUp devices (#1830 M3). The
// capability is the session-revocation one: a device is the credential that
// keeps minting SketchUp sessions, so whoever may cut sessions may see and
// cut the devices behind them. The database confines revocation further
// (000203): never a platform admin's device nor the device of someone who
// still belongs to another organization.

func membershipDeviceView(entry storage.MembershipDeviceEntry, now time.Time) openapi.MembershipDeviceView {
	base := authDeviceView(entry.ID, entry.ClientType, entry.DisplayName, entry.CreatedAt,
		entry.LastSeenAt, entry.RevokedAt, entry.RevokeReason, now)
	return openapi.MembershipDeviceView{
		ID: base.ID, ClientType: base.ClientType, DisplayName: base.DisplayName,
		CreatedAt: base.CreatedAt, LastSeenAt: base.LastSeenAt, RevokedAt: base.RevokedAt,
		RevokeReason: base.RevokeReason, Status: base.Status, ExpiresAt: base.ExpiresAt,
		Revocable: entry.Revocable,
	}
}

func (s *Server) HandleListMembershipDevices(w http.ResponseWriter, r *http.Request) {
	noStore(w)
	claims, _, ok := s.requireOrgTeamCapability(w, r, domain.TeamCapabilityRevokeSessions)
	if !ok {
		return
	}
	if _, ok := s.orgSessionTarget(w, r, claims.UserID, claims.OrgID); !ok {
		return
	}
	entries, err := s.Store.ListMembershipAuthDevices(r.Context(), claims.UserID, claims.OrgID, r.PathValue("membershipId"))
	if err != nil {
		respondWithInternalError(w, err, "list membership devices")
		return
	}
	now := time.Now()
	out := openapi.MembershipDeviceDirectory{Devices: make([]openapi.MembershipDeviceView, 0, len(entries))}
	for _, entry := range entries {
		out.Devices = append(out.Devices, membershipDeviceView(entry, now))
	}
	respondWithJSON(w, http.StatusOK, out)
}

func (s *Server) HandleRevokeMembershipDevice(w http.ResponseWriter, r *http.Request) {
	noStore(w)
	claims, _, ok := s.requireOrgTeamCapability(w, r, domain.TeamCapabilityRevokeSessions)
	if !ok {
		return
	}
	target, ok := s.orgSessionTarget(w, r, claims.UserID, claims.OrgID)
	if !ok {
		return
	}
	var body openapi.RevokeSessionRequest
	if !decodeGeneratedJSONBody(w, r, &body) {
		return
	}
	reason, ok := validatedSessionReason(w, body.Reason)
	if !ok {
		return
	}
	result, err := s.Store.RevokeMembershipAuthDevice(r.Context(), storage.RevokeMembershipDeviceCommand{
		ActorUserID: claims.UserID, OrganizationID: claims.OrgID,
		TargetMembershipID: target.MembershipID, DeviceID: r.PathValue("deviceId"),
		Reason: reason, IP: clientIP(r), RequestID: RequestIDFromContext(r.Context()),
	})
	switch {
	case errors.Is(err, storage.ErrDeviceNotFound):
		respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "dispositivo no encontrado", nil)
		return
	case errors.Is(err, storage.ErrAdminDeviceRevocationOutOfScope):
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeForbidden,
			"Este dispositivo también da acceso a otra organización o es de un administrador de la plataforma: solo la persona puede desvincularlo desde su perfil.", nil)
		return
	case err != nil:
		respondWithInternalError(w, err, "revoke membership device")
		return
	}
	respondWithJSON(w, http.StatusOK, openapi.MembershipDeviceRevokeResponse{
		Device: membershipDeviceView(result.Device, time.Now()), Revoked: result.Revoked,
	})
}
