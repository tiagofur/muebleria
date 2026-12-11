package api

// #1691 customer notices (phase 1, email). The organization edits two plain
// text templates; a real milestone prepares a pending notice server-side
// (projects trigger, 000200) and a seller sends it with one click. The
// recipient is always the stored customer email, never the request's: the
// endpoint cannot mail arbitrary addresses.

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/mail"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// Rendered emails are clamped to the customer_notices column limits; folded
// names never make a subject multi-line.
const (
	customerNoticeRenderedSubjectMax = 300
	customerNoticeRenderedBodyMax    = 4000
)

func (s *Server) requireCustomerNoticeSender(w http.ResponseWriter, r *http.Request) (string, bool) {
	claims := claimsFromRequest(r)
	if claims == nil {
		respondWithError(w, http.StatusUnauthorized, "invalid token")
		return "", false
	}
	if claims.Support != nil {
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeForbidden, "la sesión de soporte no puede avisar a clientes", nil)
		return "", false
	}
	for _, role := range actorRoles(claims) {
		// Same commercial authority as sending the quote (#1650).
		if domain.RoleCanAppendProjectEvent(role, "quote_sent") {
			return claims.UserID, true
		}
	}
	respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeForbidden, "no tenés permiso para avisar a los clientes", nil)
	return "", false
}

func (s *Server) requireCustomerNoticeSettingsRole(w http.ResponseWriter, r *http.Request, write bool) (string, bool) {
	claims := claimsFromRequest(r)
	if claims == nil {
		respondWithError(w, http.StatusUnauthorized, "invalid token")
		return "", false
	}
	if write && claims.Support != nil {
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeForbidden, "la sesión de soporte no puede cambiar los avisos al cliente", nil)
		return "", false
	}
	if !domain.AnyRole(actorRoles(claims), domain.RoleCanAccessSettings) {
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeForbidden, "no tenés permiso para los ajustes de avisos al cliente", nil)
		return "", false
	}
	return claims.UserID, true
}

func respondWithCustomerNoticeError(w http.ResponseWriter, err error, op string) {
	var tplErr *mail.CustomerNoticeTemplateError
	switch {
	case errors.As(err, &tplErr):
		respondWithAPIError(w, http.StatusUnprocessableEntity, openapi.ApiErrorCodeCustomerNoticeTemplateInvalid, tplErr.Message, map[string]any{"field": tplErr.Field})
	case errors.Is(err, storage.ErrCustomerNoticeTargetNotFound):
		respondWithAPIError(w, http.StatusNotFound, openapi.ApiErrorCodeNotFound, "aviso no encontrado", nil)
	case errors.Is(err, storage.ErrCustomerNoticeNotNotifyingOrganization):
		respondWithAPIError(w, http.StatusForbidden, openapi.ApiErrorCodeForbidden, "sólo la organización que le vende al cliente le envía los avisos", nil)
	case errors.Is(err, storage.ErrCustomerNoticeNotSendable):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeCustomerNoticeNotSendable, "este aviso ya se envió o se cerró", map[string]any{"reason": "not_sendable"})
	case errors.Is(err, storage.ErrCustomerNoticeNotConfirmable):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeCustomerNoticeNotSendable, "sólo se confirma un aviso preparado para WhatsApp", map[string]any{"reason": "not_confirmable"})
	case errors.Is(err, storage.ErrCustomerNoticeDisabled):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeCustomerNoticeDisabled, "los avisos al cliente están apagados para el taller o para esta obra", map[string]any{"reason": "disabled"})
	case errors.Is(err, storage.ErrCustomerNoticeMilestoneStale):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeCustomerNoticeMilestoneStale, "el hito de este aviso ya no se cumple: revisá el estado de la obra", map[string]any{"reason": "milestone_stale"})
	case errors.Is(err, storage.ErrCustomerNoticeSettingsVersionConflict):
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeVersionConflict, "otra persona cambió estos avisos. Recargá para ver la versión actual.", nil)
	default:
		respondWithInternalError(w, err, "customer notice "+op)
	}
}

func decodeStrictCustomerNoticeBody(w http.ResponseWriter, r *http.Request, out any) bool {
	raw, err := io.ReadAll(io.LimitReader(r.Body, 64<<10))
	if err == nil {
		dec := json.NewDecoder(bytes.NewReader(raw))
		dec.DisallowUnknownFields()
		err = dec.Decode(out)
	}
	if err != nil {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "cuerpo inválido", nil)
		return false
	}
	return true
}

func (s *Server) customerNoticeLocation() *time.Location {
	if s.EmailDelivery != nil && s.EmailDelivery.Location != nil {
		return s.EmailDelivery.Location
	}
	return time.UTC
}

func clampRunes(text string, max int) string {
	if utf8.RuneCountInString(text) <= max {
		return text
	}
	return string([]rune(text)[:max-1]) + "…"
}

// renderCustomerNotice renders a notice with the organization's current
// template and the project's current names.
func (s *Server) renderCustomerNotice(pc *storage.CustomerNoticeProjectContext, n storage.CustomerNotice) mail.CustomerNoticeTemplate {
	var fecha string
	if n.InstallationDate != nil {
		d := n.InstallationDate.UTC()
		fecha = mail.SpanishLongDate(d.Year(), d.Month(), d.Day())
	} else {
		d := n.OccurredAt.In(s.customerNoticeLocation())
		fecha = mail.SpanishLongDate(d.Year(), d.Month(), d.Day())
	}
	out := mail.RenderCustomerNotice(pc.Settings.Template(n.Milestone), mail.CustomerNoticeValues{
		Cliente: pc.CustomerName, Obra: pc.ProjectName, Fecha: fecha, Taller: pc.OrganizationName,
	})
	out.Subject = clampRunes(out.Subject, customerNoticeRenderedSubjectMax)
	out.Body = clampRunes(out.Body, customerNoticeRenderedBodyMax)
	return out
}

func rfc3339(t *time.Time) *string {
	if t == nil {
		return nil
	}
	v := t.UTC().Format(time.RFC3339)
	return &v
}

func nonEmpty(v string) *string {
	if v == "" {
		return nil
	}
	return &v
}

func (s *Server) toCustomerNoticeDTO(pc *storage.CustomerNoticeProjectContext, n storage.CustomerNotice) openapi.CustomerNotice {
	out := openapi.CustomerNotice{
		ID: n.ID, ProjectId: n.ProjectID, Milestone: n.Milestone,
		OccurredAt: n.OccurredAt.UTC().Format(time.RFC3339),
		Status:     n.Status, Channel: n.Channel, Attempts: int64(n.Attempts),
		Recipient: nonEmpty(n.Recipient), RequestedAt: rfc3339(n.RequestedAt), SentAt: rfc3339(n.SentAt),
		FailureReason: nonEmpty(n.FailureReason), ClosedAt: rfc3339(n.ClosedAt), CloseReason: nonEmpty(n.CloseReason),
	}
	if n.InstallationDate != nil {
		d := n.InstallationDate.UTC().Format("2006-01-02")
		out.InstallationDate = &d
	}
	switch {
	case (n.Status == "pending" || n.Status == "prepared" || n.Status == "failed") && pc != nil:
		// What an email send (or retry) would deliver right now.
		r := s.renderCustomerNotice(pc, n)
		out.Email = &openapi.CustomerNoticeRendered{Subject: r.Subject, Body: r.Body}
	case n.Channel == "email" && n.Subject != "":
		out.Email = &openapi.CustomerNoticeRendered{Subject: n.Subject, Body: n.Body}
	}
	if n.Channel == "whatsapp" && n.Body != "" {
		wa := &openapi.CustomerNoticeWhatsapp{Message: n.Body}
		if n.Status == "prepared" {
			if digits, ok := whatsAppDigits(n.Recipient); ok {
				link := whatsAppURL(digits, n.Body)
				wa.URL = &link
			}
		}
		out.Whatsapp = wa
	}
	return out
}

func toCustomerNoticeTemplateDTO(t mail.CustomerNoticeTemplate) openapi.CustomerNoticeTemplate {
	return openapi.CustomerNoticeTemplate{Subject: t.Subject, Body: t.Body}
}

func (s *Server) toCustomerNoticeSettingsDTO(c *storage.CustomerNoticeSettings) openapi.CustomerNoticeSettings {
	return openapi.CustomerNoticeSettings{
		Enabled:      c.Enabled,
		Version:      int64(c.Version),
		OrderReady:   toCustomerNoticeTemplateDTO(c.Template(mail.CustomerNoticeOrderReady)),
		Installation: toCustomerNoticeTemplateDTO(c.Template(mail.CustomerNoticeInstallationScheduled)),
		Defaults: openapi.CustomerNoticeDefaults{
			OrderReady:   toCustomerNoticeTemplateDTO(mail.DefaultCustomerNoticeTemplate(mail.CustomerNoticeOrderReady)),
			Installation: toCustomerNoticeTemplateDTO(mail.DefaultCustomerNoticeTemplate(mail.CustomerNoticeInstallationScheduled)),
		},
		Variables:              append([]string(nil), mail.CustomerNoticeVariables...),
		EmailDeliveryAvailable: s.EmailDelivery != nil,
		UpdatedAt:              rfc3339(c.UpdatedAt),
	}
}

// HandleGetCustomerNoticeSettings serves GET /api/customer-notices/settings.
func (s *Server) HandleGetCustomerNoticeSettings(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireCustomerNoticeSettingsRole(w, r, false); !ok {
		return
	}
	c, err := s.Store.GetCustomerNoticeSettings(r.Context())
	if err != nil {
		respondWithCustomerNoticeError(w, err, "settings")
		return
	}
	respondWithJSON(w, http.StatusOK, s.toCustomerNoticeSettingsDTO(c))
}

// storedTemplateField keeps a field equal to the built-in default as NULL,
// so the default text can evolve for organizations that never changed it.
func storedTemplateField(value, def string) *string {
	if value == def {
		return nil
	}
	return &value
}

func validateTemplatePair(prefix string, t openapi.CustomerNoticeTemplate) error {
	if err := mail.ValidateCustomerNoticeTemplate(mail.CustomerNoticeTemplate{Subject: t.Subject, Body: t.Body}); err != nil {
		var tplErr *mail.CustomerNoticeTemplateError
		if errors.As(err, &tplErr) {
			return &mail.CustomerNoticeTemplateError{Field: prefix + "." + tplErr.Field, Message: tplErr.Message}
		}
		return err
	}
	return nil
}

// HandleSaveCustomerNoticeSettings serves PUT /api/customer-notices/settings.
func (s *Server) HandleSaveCustomerNoticeSettings(w http.ResponseWriter, r *http.Request) {
	actorID, ok := s.requireCustomerNoticeSettingsRole(w, r, true)
	if !ok {
		return
	}
	var body openapi.SaveCustomerNoticeSettingsRequest
	if !decodeStrictCustomerNoticeBody(w, r, &body) {
		return
	}
	if body.ExpectedVersion < 0 {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "expectedVersion inválida", nil)
		return
	}
	if err := validateTemplatePair("orderReady", body.OrderReady); err != nil {
		respondWithCustomerNoticeError(w, err, "save")
		return
	}
	if err := validateTemplatePair("installation", body.Installation); err != nil {
		respondWithCustomerNoticeError(w, err, "save")
		return
	}
	ready := mail.DefaultCustomerNoticeTemplate(mail.CustomerNoticeOrderReady)
	install := mail.DefaultCustomerNoticeTemplate(mail.CustomerNoticeInstallationScheduled)
	saved, err := s.Store.SaveCustomerNoticeSettings(r.Context(), storage.SaveCustomerNoticeSettingsCommand{
		Settings: storage.CustomerNoticeSettings{
			Enabled:             body.Enabled,
			OrderReadySubject:   storedTemplateField(body.OrderReady.Subject, ready.Subject),
			OrderReadyBody:      storedTemplateField(body.OrderReady.Body, ready.Body),
			InstallationSubject: storedTemplateField(body.Installation.Subject, install.Subject),
			InstallationBody:    storedTemplateField(body.Installation.Body, install.Body),
		},
		ExpectedVersion: int(body.ExpectedVersion),
		ActorUserID:     actorID,
		IP:              clientIP(r),
		RequestID:       RequestIDFromContext(r.Context()),
	})
	if err != nil {
		respondWithCustomerNoticeError(w, err, "save")
		return
	}
	respondWithJSON(w, http.StatusOK, s.toCustomerNoticeSettingsDTO(saved))
}

// HandlePreviewCustomerNoticeTemplate serves POST
// /api/customer-notices/settings:preview (read-only).
func (s *Server) HandlePreviewCustomerNoticeTemplate(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireCustomerNoticeSettingsRole(w, r, false); !ok {
		return
	}
	var body openapi.CustomerNoticePreviewRequest
	if !decodeStrictCustomerNoticeBody(w, r, &body) {
		return
	}
	if body.Milestone != mail.CustomerNoticeOrderReady && body.Milestone != mail.CustomerNoticeInstallationScheduled {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "hito inválido", nil)
		return
	}
	tpl := mail.CustomerNoticeTemplate{Subject: body.Subject, Body: body.Body}
	if err := mail.ValidateCustomerNoticeTemplate(tpl); err != nil {
		respondWithCustomerNoticeError(w, err, "preview")
		return
	}
	example := time.Now().In(s.customerNoticeLocation()).AddDate(0, 0, 7)
	out := mail.RenderCustomerNotice(tpl, mail.CustomerNoticeValues{
		Cliente: "Cliente de ejemplo", Obra: "Cocina de ejemplo",
		Fecha:  mail.SpanishLongDate(example.Year(), example.Month(), example.Day()),
		Taller: "Taller de ejemplo",
	})
	respondWithJSON(w, http.StatusOK, openapi.CustomerNoticeRendered{Subject: out.Subject, Body: out.Body})
}

func (s *Server) customerNoticeList(r *http.Request, projectID string) (*openapi.CustomerNoticeList, error) {
	pc, err := s.Store.GetCustomerNoticeProjectContext(r.Context(), projectID)
	if err != nil {
		return nil, err
	}
	items, err := s.Store.ListCustomerNotices(r.Context(), projectID)
	if err != nil {
		return nil, err
	}
	email := strings.TrimSpace(pc.CustomerEmail)
	phone := strings.TrimSpace(pc.CustomerPhone)
	_, whatsappOK := whatsAppDigits(phone)
	out := &openapi.CustomerNoticeList{
		Items:                     make([]openapi.CustomerNotice, len(items)),
		OrganizationEnabled:       pc.Settings.Enabled,
		ProjectEnabled:            pc.ProjectEnabled,
		EmailDeliveryAvailable:    s.EmailDelivery != nil,
		CustomerEmailAvailable:    mail.ValidAddress(email),
		CustomerEmail:             nonEmpty(email),
		CustomerWhatsappAvailable: whatsappOK,
		CustomerPhone:             nonEmpty(phone),
	}
	for i := range items {
		out.Items[i] = s.toCustomerNoticeDTO(pc, items[i])
	}
	return out, nil
}

func validProjectIDOrRespond(w http.ResponseWriter, projectID string) bool {
	if !isValidUUID(projectID) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "projectId inválido", nil)
		return false
	}
	return true
}

// HandleListProjectCustomerNotices serves GET
// /api/projects/{projectId}/customer-notices.
func (s *Server) HandleListProjectCustomerNotices(w http.ResponseWriter, r *http.Request) {
	// The list exposes the customer's email: same authority as sending.
	if _, ok := s.requireCustomerNoticeSender(w, r); !ok {
		return
	}
	projectID := r.PathValue("projectId")
	if !validProjectIDOrRespond(w, projectID) {
		return
	}
	out, err := s.customerNoticeList(r, projectID)
	if err != nil {
		respondWithCustomerNoticeError(w, err, "list")
		return
	}
	respondWithJSON(w, http.StatusOK, out)
}

// HandleSetProjectCustomerNoticePreference serves PUT
// /api/projects/{projectId}/customer-notices/preference.
func (s *Server) HandleSetProjectCustomerNoticePreference(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireCustomerNoticeSender(w, r); !ok {
		return
	}
	projectID := r.PathValue("projectId")
	if !validProjectIDOrRespond(w, projectID) {
		return
	}
	var body openapi.SetProjectCustomerNoticePreferenceRequest
	if !decodeStrictCustomerNoticeBody(w, r, &body) {
		return
	}
	// The context call answers 403 to a non-selling organization before the
	// write (the write itself answers a uniform not found).
	if _, err := s.Store.GetCustomerNoticeProjectContext(r.Context(), projectID); err != nil {
		respondWithCustomerNoticeError(w, err, "preference")
		return
	}
	if err := s.Store.SetProjectCustomerNoticePreference(r.Context(), projectID, body.Enabled); err != nil {
		respondWithCustomerNoticeError(w, err, "preference")
		return
	}
	out, err := s.customerNoticeList(r, projectID)
	if err != nil {
		respondWithCustomerNoticeError(w, err, "list")
		return
	}
	respondWithJSON(w, http.StatusOK, out)
}

func customerNoticeIDs(w http.ResponseWriter, r *http.Request) (string, string, bool) {
	projectID, noticeID := r.PathValue("projectId"), r.PathValue("customerNoticeId")
	if !isValidUUID(projectID) || !isValidUUID(noticeID) {
		respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "projectId o customerNoticeId inválido", nil)
		return "", "", false
	}
	return projectID, noticeID, true
}

// HandleSendProjectCustomerNotice serves POST
// /api/projects/{projectId}/customer-notices/{id}:send.
func (s *Server) HandleSendProjectCustomerNotice(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireCustomerNoticeSender(w, r); !ok {
		return
	}
	projectID, noticeID, ok := customerNoticeIDs(w, r)
	if !ok {
		return
	}
	if s.EmailDelivery == nil {
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeCustomerNoticeEmailUnavailable, "este servidor todavía no envía correos", map[string]any{"reason": "email_unavailable"})
		return
	}
	pc, err := s.Store.GetCustomerNoticeProjectContext(r.Context(), projectID)
	if err != nil {
		respondWithCustomerNoticeError(w, err, "context")
		return
	}
	notice, err := s.Store.GetCustomerNotice(r.Context(), projectID, noticeID)
	if err != nil {
		respondWithCustomerNoticeError(w, err, "get")
		return
	}
	if notice.Status != "pending" && notice.Status != "prepared" && notice.Status != "failed" {
		respondWithCustomerNoticeError(w, storage.ErrCustomerNoticeNotSendable, "send")
		return
	}
	recipient := strings.TrimSpace(pc.CustomerEmail)
	if !mail.ValidAddress(recipient) {
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeCustomerNoticeNoRecipient, "el cliente no tiene email guardado. Agregalo en Clientes.", map[string]any{"reason": "no_email"})
		return
	}
	queued, err := s.Store.RequestCustomerNoticeEmail(r.Context(), storage.RequestCustomerNoticeEmailCommand{
		ProjectID: projectID, NoticeID: noticeID,
		Message: mail.CustomerNoticeMessage(recipient, s.renderCustomerNotice(pc, *notice)),
	})
	if err != nil {
		respondWithCustomerNoticeError(w, err, "send")
		return
	}
	respondWithJSON(w, http.StatusOK, s.toCustomerNoticeDTO(pc, *queued))
}

// HandleDismissProjectCustomerNotice serves POST
// /api/projects/{projectId}/customer-notices/{id}:dismiss.
func (s *Server) HandleDismissProjectCustomerNotice(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireCustomerNoticeSender(w, r); !ok {
		return
	}
	projectID, noticeID, ok := customerNoticeIDs(w, r)
	if !ok {
		return
	}
	pc, err := s.Store.GetCustomerNoticeProjectContext(r.Context(), projectID)
	if err != nil {
		respondWithCustomerNoticeError(w, err, "context")
		return
	}
	dismissed, err := s.Store.DismissCustomerNotice(r.Context(), projectID, noticeID)
	if err != nil {
		respondWithCustomerNoticeError(w, err, "dismiss")
		return
	}
	respondWithJSON(w, http.StatusOK, s.toCustomerNoticeDTO(pc, *dismissed))
}

// HandlePrepareProjectCustomerNoticeWhatsApp serves POST
// /api/projects/{projectId}/customer-notices/{id}:prepare-whatsapp.
func (s *Server) HandlePrepareProjectCustomerNoticeWhatsApp(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireCustomerNoticeSender(w, r); !ok {
		return
	}
	projectID, noticeID, ok := customerNoticeIDs(w, r)
	if !ok {
		return
	}
	pc, err := s.Store.GetCustomerNoticeProjectContext(r.Context(), projectID)
	if err != nil {
		respondWithCustomerNoticeError(w, err, "context")
		return
	}
	notice, err := s.Store.GetCustomerNotice(r.Context(), projectID, noticeID)
	if err != nil {
		respondWithCustomerNoticeError(w, err, "get")
		return
	}
	if notice.Status != "pending" && notice.Status != "prepared" && notice.Status != "failed" {
		respondWithCustomerNoticeError(w, storage.ErrCustomerNoticeNotSendable, "prepare whatsapp")
		return
	}
	digits, ok := whatsAppDigits(pc.CustomerPhone)
	if !ok {
		respondWithAPIError(w, http.StatusConflict, openapi.ApiErrorCodeCustomerNoticeNoRecipient, "el teléfono del cliente debe incluir el código de país (por ejemplo +52 55 1234 5678). Corregilo en Clientes.", map[string]any{"reason": "no_phone"})
		return
	}
	// A WhatsApp message is the template's body: the subject is an email
	// header the customer never sees in a chat.
	message := s.renderCustomerNotice(pc, *notice).Body
	prepared, err := s.Store.PrepareCustomerNoticeWhatsApp(r.Context(), storage.PrepareCustomerNoticeWhatsAppCommand{
		ProjectID: projectID, NoticeID: noticeID, Recipient: "+" + digits, Message: message,
	})
	if err != nil {
		respondWithCustomerNoticeError(w, err, "prepare whatsapp")
		return
	}
	respondWithJSON(w, http.StatusOK, openapi.PreparedCustomerNoticeWhatsApp{
		Notice:      s.toCustomerNoticeDTO(pc, *prepared),
		WhatsappUrl: whatsAppURL(digits, message),
		Message:     message,
	})
}

// HandleConfirmProjectCustomerNoticeWhatsApp serves POST
// /api/projects/{projectId}/customer-notices/{id}:confirm-whatsapp.
func (s *Server) HandleConfirmProjectCustomerNoticeWhatsApp(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireCustomerNoticeSender(w, r); !ok {
		return
	}
	projectID, noticeID, ok := customerNoticeIDs(w, r)
	if !ok {
		return
	}
	pc, err := s.Store.GetCustomerNoticeProjectContext(r.Context(), projectID)
	if err != nil {
		respondWithCustomerNoticeError(w, err, "context")
		return
	}
	sent, err := s.Store.ConfirmCustomerNoticeWhatsApp(r.Context(), projectID, noticeID)
	if err != nil {
		respondWithCustomerNoticeError(w, err, "confirm whatsapp")
		return
	}
	respondWithJSON(w, http.StatusOK, s.toCustomerNoticeDTO(pc, *sent))
}
