package api

// #1691 customer notice handlers: the recipient is the stored customer
// email, the email is the organization's template rendered with the stored
// names and the real date, refusals are typed, and templates are validated
// field by field.

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/auth"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/mail"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

const (
	cnProjectID = "16910000-0000-4000-8000-000000000001"
	cnReadyID   = "16910000-0000-4000-8000-000000000002"
	cnInstallID = "16910000-0000-4000-8000-000000000003"
	cnSentID    = "16910000-0000-4000-8000-000000000004"
)

func cnStore() *stubStore {
	install := time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC)
	sentAt := time.Date(2026, 12, 1, 15, 0, 0, 0, time.UTC)
	custom := "{cliente}, ya está listo {obra} (desde el {fecha})"
	return &stubStore{customerNotices: &customerNoticeStub{
		settings: storage.CustomerNoticeSettings{Enabled: true, Version: 3, OrderReadyBody: &custom},
		project: &storage.CustomerNoticeProjectContext{
			ProjectID: cnProjectID, ProjectName: "Cocina <Norte>", CustomerName: "Ana  López",
			CustomerEmail: " ana@cliente.test ", OrganizationName: "Taller Norte", ProjectEnabled: true,
		},
		notices: []storage.CustomerNotice{
			{ID: cnReadyID, ProjectID: cnProjectID, Milestone: "order_ready", MilestoneKey: "ready", Status: "pending", Channel: "email",
				OccurredAt: time.Date(2026, 12, 10, 18, 30, 0, 0, time.UTC)},
			{ID: cnInstallID, ProjectID: cnProjectID, Milestone: "installation_scheduled", MilestoneKey: "2026-12-18", InstallationDate: &install,
				Status: "failed", Channel: "email", OccurredAt: time.Date(2026, 12, 9, 10, 0, 0, 0, time.UTC), FailureReason: "550", Attempts: 1,
				Subject: "viejo", Body: "viejo", Recipient: "ana@cliente.test"},
			{ID: cnSentID, ProjectID: cnProjectID, Milestone: "installation_scheduled", MilestoneKey: "2026-11-30", Status: "sent", Channel: "email",
				OccurredAt: sentAt, SentAt: &sentAt, Subject: "Asunto enviado", Body: "Cuerpo enviado", Recipient: "ana@cliente.test", Attempts: 1},
		},
	}}
}

func cnServer(store *stubStore) *Server {
	return &Server{Store: store, EmailDelivery: &EmailDeliveryConfig{PublicAppURL: "https://app.test", Location: time.UTC}}
}

func cnRequest(method, path, body, noticeID string, roles ...domain.UserRole) *http.Request {
	r := httptest.NewRequest(method, path, bytes.NewBufferString(body))
	r.SetPathValue("projectId", cnProjectID)
	if noticeID != "" {
		r.SetPathValue("customerNoticeId", noticeID)
	}
	if len(roles) == 0 {
		roles = []domain.UserRole{domain.RoleVendedor}
	}
	return withTestClaims(r, "user-1", roles)
}

func cnAPIError(t *testing.T, w *httptest.ResponseRecorder) openapi.ApiError {
	t.Helper()
	var e openapi.ApiError
	if err := json.Unmarshal(w.Body.Bytes(), &e); err != nil {
		t.Fatalf("decode error %q: %v", w.Body.String(), err)
	}
	return e
}

func TestSendCustomerNoticeRendersTheTemplateToTheStoredCustomer(t *testing.T) {
	store := cnStore()
	w := httptest.NewRecorder()
	cnServer(store).HandleSendProjectCustomerNotice(w, cnRequest(http.MethodPost, "/x", "", cnReadyID))
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	cmd := store.customerNotices.requested[0]
	if cmd.Message.To != "ana@cliente.test" || cmd.NoticeID != cnReadyID || cmd.ProjectID != cnProjectID {
		t.Fatalf("command: %+v", cmd)
	}
	// Custom body, default subject; names folded; the real milestone date.
	if cmd.Message.Subject != "Tu pedido de Cocina <Norte> está listo" ||
		cmd.Message.Text != "Ana López, ya está listo Cocina <Norte> (desde el 10 de diciembre de 2026)" {
		t.Fatalf("rendered: %q / %q", cmd.Message.Subject, cmd.Message.Text)
	}
	if !strings.Contains(cmd.Message.HTML, "Cocina &lt;Norte&gt;") || strings.Contains(cmd.Message.HTML, "<Norte>") {
		t.Fatalf("HTML must be the escaped text: %q", cmd.Message.HTML)
	}
	var dto openapi.CustomerNotice
	_ = json.Unmarshal(w.Body.Bytes(), &dto)
	if dto.Status != "queued" || dto.Email == nil || dto.Email.Subject != cmd.Message.Subject || dto.Attempts != 1 {
		t.Fatalf("dto: %+v", dto)
	}

	// A retry of a failed installation notice re-renders with the scheduled
	// date and the current default template.
	w = httptest.NewRecorder()
	cnServer(store).HandleSendProjectCustomerNotice(w, cnRequest(http.MethodPost, "/x", "", cnInstallID))
	if w.Code != http.StatusOK {
		t.Fatalf("retry status=%d body=%s", w.Code, w.Body.String())
	}
	retry := store.customerNotices.requested[1].Message
	if retry.Subject != "Instalación de Cocina <Norte> agendada para el 18 de diciembre de 2026" || !strings.HasSuffix(retry.Text, "— Taller Norte") {
		t.Fatalf("retry rendered: %q / %q", retry.Subject, retry.Text)
	}
}

func TestSendCustomerNoticeRefusals(t *testing.T) {
	for _, tc := range []struct {
		name     string
		mutate   func(*stubStore, *Server, *http.Request)
		noticeID string
		roles    []domain.UserRole
		status   int
		code     openapi.ApiErrorCode
	}{
		{"no SMTP", func(_ *stubStore, s *Server, _ *http.Request) { s.EmailDelivery = nil }, cnReadyID, nil, http.StatusConflict, openapi.ApiErrorCodeCustomerNoticeEmailUnavailable},
		{"no customer email", func(st *stubStore, _ *Server, _ *http.Request) { st.customerNotices.project.CustomerEmail = "" }, cnReadyID, nil, http.StatusConflict, openapi.ApiErrorCodeCustomerNoticeNoRecipient},
		{"already sent", nil, cnSentID, nil, http.StatusConflict, openapi.ApiErrorCodeCustomerNoticeNotSendable},
		{"disabled", func(st *stubStore, _ *Server, _ *http.Request) {
			st.customerNotices.requestErr = storage.ErrCustomerNoticeDisabled
		}, cnReadyID, nil, http.StatusConflict, openapi.ApiErrorCodeCustomerNoticeDisabled},
		{"stale milestone", func(st *stubStore, _ *Server, _ *http.Request) {
			st.customerNotices.requestErr = storage.ErrCustomerNoticeMilestoneStale
		}, cnReadyID, nil, http.StatusConflict, openapi.ApiErrorCodeCustomerNoticeMilestoneStale},
		{"manufacturer org", func(st *stubStore, _ *Server, _ *http.Request) {
			st.customerNotices.projectErr = storage.ErrCustomerNoticeNotNotifyingOrganization
		}, cnReadyID, nil, http.StatusForbidden, openapi.ApiErrorCodeForbidden},
		{"unknown notice", nil, "16910000-0000-4000-8000-0000000000ff", nil, http.StatusNotFound, openapi.ApiErrorCodeNotFound},
		{"bad id", nil, "nope", nil, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest},
		{"production role", nil, cnReadyID, []domain.UserRole{domain.RoleProduccion}, http.StatusForbidden, openapi.ApiErrorCodeForbidden},
		{"support session", func(_ *stubStore, _ *Server, r *http.Request) {
			claimsFromRequest(r).Support = &auth.SupportClaims{OrgID: "org-1", SessionID: "support-session"}
		}, cnReadyID, nil, http.StatusForbidden, openapi.ApiErrorCodeForbidden},
	} {
		t.Run(tc.name, func(t *testing.T) {
			store := cnStore()
			server := cnServer(store)
			r := cnRequest(http.MethodPost, "/x", "", tc.noticeID, tc.roles...)
			if tc.mutate != nil {
				tc.mutate(store, server, r)
			}
			w := httptest.NewRecorder()
			server.HandleSendProjectCustomerNotice(w, r)
			if w.Code != tc.status {
				t.Fatalf("status=%d want %d body=%s", w.Code, tc.status, w.Body.String())
			}
			if e := cnAPIError(t, w); e.Code != tc.code {
				t.Fatalf("code=%s want %s", e.Code, tc.code)
			}
			if tc.status != http.StatusConflict || tc.code == openapi.ApiErrorCodeCustomerNoticeDisabled || tc.code == openapi.ApiErrorCodeCustomerNoticeMilestoneStale {
				return
			}
			if len(store.customerNotices.requested) != 0 {
				t.Fatalf("a refused send must not reach the store: %+v", store.customerNotices.requested)
			}
		})
	}
}

func TestListCustomerNoticesShowsWhatWouldBeSentAndWhatWasSent(t *testing.T) {
	store := cnStore()
	w := httptest.NewRecorder()
	cnServer(store).HandleListProjectCustomerNotices(w, cnRequest(http.MethodGet, "/x", "", ""))
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	var list openapi.CustomerNoticeList
	_ = json.Unmarshal(w.Body.Bytes(), &list)
	if !list.OrganizationEnabled || !list.ProjectEnabled || !list.EmailDeliveryAvailable || !list.CustomerEmailAvailable ||
		list.CustomerEmail == nil || *list.CustomerEmail != "ana@cliente.test" || len(list.Items) != 3 {
		t.Fatalf("list: %+v", list)
	}
	byID := map[string]openapi.CustomerNotice{}
	for _, n := range list.Items {
		byID[n.ID] = n
	}
	if pending := byID[cnReadyID]; pending.Email == nil || !strings.Contains(pending.Email.Body, "10 de diciembre de 2026") {
		t.Fatalf("pending preview: %+v", pending.Email)
	}
	if failed := byID[cnInstallID]; failed.Email == nil || failed.Email.Subject == "viejo" || failed.InstallationDate == nil || *failed.InstallationDate != "2026-12-18" {
		t.Fatalf("failed shows the retry, not the old attempt: %+v", failed)
	}
	if sent := byID[cnSentID]; sent.Email == nil || sent.Email.Subject != "Asunto enviado" || sent.SentAt == nil {
		t.Fatalf("sent shows what was sent: %+v", sent)
	}
}

func TestCustomerNoticeDismissAndPreference(t *testing.T) {
	store := cnStore()
	w := httptest.NewRecorder()
	cnServer(store).HandleDismissProjectCustomerNotice(w, cnRequest(http.MethodPost, "/x", "", cnReadyID))
	if w.Code != http.StatusOK {
		t.Fatalf("dismiss status=%d body=%s", w.Code, w.Body.String())
	}
	w = httptest.NewRecorder()
	cnServer(store).HandleDismissProjectCustomerNotice(w, cnRequest(http.MethodPost, "/x", "", cnReadyID))
	if w.Code != http.StatusConflict || cnAPIError(t, w).Code != openapi.ApiErrorCodeCustomerNoticeNotSendable {
		t.Fatalf("second dismiss status=%d body=%s", w.Code, w.Body.String())
	}

	w = httptest.NewRecorder()
	cnServer(store).HandleSetProjectCustomerNoticePreference(w, cnRequest(http.MethodPut, "/x", `{"enabled":false}`, ""))
	if w.Code != http.StatusOK {
		t.Fatalf("preference status=%d body=%s", w.Code, w.Body.String())
	}
	var list openapi.CustomerNoticeList
	_ = json.Unmarshal(w.Body.Bytes(), &list)
	if list.ProjectEnabled || len(store.customerNotices.preferences) != 1 || store.customerNotices.preferences[0] {
		t.Fatalf("preference: %+v %v", list, store.customerNotices.preferences)
	}
	w = httptest.NewRecorder()
	cnServer(store).HandleSetProjectCustomerNoticePreference(w, cnRequest(http.MethodPut, "/x", `{"enabled":false,"extra":1}`, ""))
	if w.Code != http.StatusBadRequest {
		t.Fatalf("unknown field status=%d", w.Code)
	}
}

func cnSettingsBody(expected int, readySubject, readyBody string) string {
	b, _ := json.Marshal(map[string]any{
		"enabled": true, "expectedVersion": expected,
		"orderReady":   map[string]string{"subject": readySubject, "body": readyBody},
		"installation": mail.DefaultCustomerNoticeTemplate(mail.CustomerNoticeInstallationScheduled),
	})
	// mail.CustomerNoticeTemplate has no JSON tags: lower-case its keys.
	s := strings.Replace(string(b), `"Subject"`, `"subject"`, 1)
	return strings.Replace(s, `"Body"`, `"body"`, 1)
}

func TestSaveCustomerNoticeSettingsValidatesAndKeepsDefaultsAsDefaults(t *testing.T) {
	def := mail.DefaultCustomerNoticeTemplate(mail.CustomerNoticeOrderReady)
	for _, tc := range []struct {
		name, subject, body, field string
	}{
		{"unknown variable", def.Subject, "Hola {direccion}", "orderReady.body"},
		{"stray brace", def.Subject, "Hola {cliente} }", "orderReady.body"},
		{"empty subject", "  ", def.Body, "orderReady.subject"},
		{"multi-line subject", "Hola\n{obra}", def.Body, "orderReady.subject"},
		{"too long body", def.Subject, strings.Repeat("a", 2001), "orderReady.body"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			store := cnStore()
			w := httptest.NewRecorder()
			cnServer(store).HandleSaveCustomerNoticeSettings(w, cnRequest(http.MethodPut, "/x", cnSettingsBody(3, tc.subject, tc.body), "", domain.RoleAdmin))
			if w.Code != http.StatusUnprocessableEntity {
				t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
			}
			e := cnAPIError(t, w)
			if e.Code != openapi.ApiErrorCodeCustomerNoticeTemplateInvalid || e.Details["field"] != tc.field || e.Message == "" {
				t.Fatalf("error: %+v", e)
			}
			if len(store.customerNotices.saved) != 0 {
				t.Fatal("an invalid template must not be stored")
			}
		})
	}

	store := cnStore()
	w := httptest.NewRecorder()
	cnServer(store).HandleSaveCustomerNoticeSettings(w, cnRequest(http.MethodPut, "/x", cnSettingsBody(3, def.Subject, "Hola {cliente}: listo."), "", domain.RoleAdmin))
	if w.Code != http.StatusOK {
		t.Fatalf("save status=%d body=%s", w.Code, w.Body.String())
	}
	cmd := store.customerNotices.saved[0]
	if cmd.ExpectedVersion != 3 || cmd.ActorUserID != "user-1" || cmd.Settings.OrderReadySubject != nil ||
		cmd.Settings.OrderReadyBody == nil || *cmd.Settings.OrderReadyBody != "Hola {cliente}: listo." ||
		cmd.Settings.InstallationSubject != nil || cmd.Settings.InstallationBody != nil {
		t.Fatalf("stored: %+v", cmd.Settings)
	}
	var dto openapi.CustomerNoticeSettings
	_ = json.Unmarshal(w.Body.Bytes(), &dto)
	if dto.Version != 4 || dto.OrderReady.Body != "Hola {cliente}: listo." || dto.Defaults.OrderReady.Subject != def.Subject ||
		len(dto.Variables) != 4 || !dto.EmailDeliveryAvailable {
		t.Fatalf("dto: %+v", dto)
	}

	store.customerNotices.saveErr = storage.ErrCustomerNoticeSettingsVersionConflict
	w = httptest.NewRecorder()
	cnServer(store).HandleSaveCustomerNoticeSettings(w, cnRequest(http.MethodPut, "/x", cnSettingsBody(3, def.Subject, def.Body), "", domain.RoleAdmin))
	if w.Code != http.StatusConflict || cnAPIError(t, w).Code != openapi.ApiErrorCodeVersionConflict {
		t.Fatalf("conflict status=%d body=%s", w.Code, w.Body.String())
	}

	w = httptest.NewRecorder()
	cnServer(store).HandleSaveCustomerNoticeSettings(w, cnRequest(http.MethodPut, "/x", cnSettingsBody(3, def.Subject, def.Body), "", domain.RoleVendedor))
	if w.Code != http.StatusForbidden {
		t.Fatalf("seller may not edit the settings: %d", w.Code)
	}
}

func TestPreviewCustomerNoticeTemplate(t *testing.T) {
	store := cnStore()
	w := httptest.NewRecorder()
	cnServer(store).HandlePreviewCustomerNoticeTemplate(w, cnRequest(http.MethodPost, "/x",
		`{"milestone":"installation_scheduled","subject":"Instalación de {obra}","body":"Hola {cliente}, el {fecha}. — {taller}"}`, "", domain.RoleAdmin))
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	var out openapi.CustomerNoticeRendered
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	if out.Subject != "Instalación de Cocina de ejemplo" || !strings.HasPrefix(out.Body, "Hola Cliente de ejemplo, el ") || !strings.HasSuffix(out.Body, "— Taller de ejemplo") {
		t.Fatalf("preview: %+v", out)
	}
	w = httptest.NewRecorder()
	cnServer(store).HandlePreviewCustomerNoticeTemplate(w, cnRequest(http.MethodPost, "/x",
		`{"milestone":"order_ready","subject":"{precio}","body":"ok"}`, "", domain.RoleAdmin))
	if w.Code != http.StatusUnprocessableEntity || cnAPIError(t, w).Details["field"] != "subject" {
		t.Fatalf("invalid preview status=%d body=%s", w.Code, w.Body.String())
	}
}

// #1691 fase 2: WhatsApp prellenado con confirmación.

func TestPrepareCustomerNoticeWhatsAppSealsTheBodyForTheStoredPhone(t *testing.T) {
	store := cnStore()
	store.customerNotices.project.CustomerPhone = "+52 (55) 1234-5678"
	w := httptest.NewRecorder()
	cnServer(store).HandlePrepareProjectCustomerNoticeWhatsApp(w, cnRequest(http.MethodPost, "/x", "", cnReadyID))
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	cmd := store.customerNotices.prepared[0]
	want := "Ana López, ya está listo Cocina <Norte> (desde el 10 de diciembre de 2026)"
	if cmd.Recipient != "+525512345678" || cmd.Message != want || cmd.NoticeID != cnReadyID {
		t.Fatalf("command: %+v", cmd)
	}
	var out openapi.PreparedCustomerNoticeWhatsApp
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(out.WhatsappUrl, "https://wa.me/525512345678?text=") || strings.Contains(out.WhatsappUrl, "+") || out.Message != want {
		t.Fatalf("link: %q / %q", out.WhatsappUrl, out.Message)
	}
	n := out.Notice
	if n.Status != "prepared" || n.Channel != "whatsapp" || n.Whatsapp == nil || n.Whatsapp.Message != want ||
		n.Whatsapp.URL == nil || *n.Whatsapp.URL != out.WhatsappUrl || n.SentAt != nil {
		t.Fatalf("notice: %+v", n)
	}
	// A prepared notice can still go by email instead (it is still open).
	if n.Email == nil || n.Email.Subject != "Tu pedido de Cocina <Norte> está listo" {
		t.Fatalf("prepared notice keeps the email it would send: %+v", n.Email)
	}
}

func TestPrepareCustomerNoticeWhatsAppRefusals(t *testing.T) {
	for _, tc := range []struct {
		name     string
		phone    string
		noticeID string
		err      error
		status   int
		code     openapi.ApiErrorCode
		reason   string
	}{
		{"phone without country code", "55 1234 5678", cnReadyID, nil, http.StatusConflict, openapi.ApiErrorCodeCustomerNoticeNoRecipient, "no_phone"},
		{"no phone", "", cnReadyID, nil, http.StatusConflict, openapi.ApiErrorCodeCustomerNoticeNoRecipient, "no_phone"},
		{"already sent", "+525512345678", cnSentID, nil, http.StatusConflict, openapi.ApiErrorCodeCustomerNoticeNotSendable, "not_sendable"},
		{"stale milestone", "+525512345678", cnReadyID, storage.ErrCustomerNoticeMilestoneStale, http.StatusConflict, openapi.ApiErrorCodeCustomerNoticeMilestoneStale, "milestone_stale"},
		{"disabled", "+525512345678", cnReadyID, storage.ErrCustomerNoticeDisabled, http.StatusConflict, openapi.ApiErrorCodeCustomerNoticeDisabled, "disabled"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			store := cnStore()
			store.customerNotices.project.CustomerPhone = tc.phone
			store.customerNotices.requestErr = tc.err
			w := httptest.NewRecorder()
			// WhatsApp never needs SMTP.
			s := cnServer(store)
			s.EmailDelivery = nil
			s.HandlePrepareProjectCustomerNoticeWhatsApp(w, cnRequest(http.MethodPost, "/x", "", tc.noticeID))
			if w.Code != tc.status {
				t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
			}
			e := cnAPIError(t, w)
			if e.Code != tc.code || e.Details["reason"] != tc.reason {
				t.Fatalf("error: %+v", e)
			}
		})
	}
}

func TestConfirmCustomerNoticeWhatsAppOnlyAfterPrepare(t *testing.T) {
	store := cnStore()
	store.customerNotices.project.CustomerPhone = "+525512345678"
	s := cnServer(store)

	// Confirming before preparing is refused: nothing was sent.
	w := httptest.NewRecorder()
	s.HandleConfirmProjectCustomerNoticeWhatsApp(w, cnRequest(http.MethodPost, "/x", "", cnReadyID))
	if w.Code != http.StatusConflict || cnAPIError(t, w).Details["reason"] != "not_confirmable" {
		t.Fatalf("confirm before prepare: %d %s", w.Code, w.Body.String())
	}

	w = httptest.NewRecorder()
	s.HandlePrepareProjectCustomerNoticeWhatsApp(w, cnRequest(http.MethodPost, "/x", "", cnReadyID))
	if w.Code != http.StatusOK {
		t.Fatalf("prepare: %d %s", w.Code, w.Body.String())
	}
	w = httptest.NewRecorder()
	s.HandleConfirmProjectCustomerNoticeWhatsApp(w, cnRequest(http.MethodPost, "/x", "", cnReadyID))
	if w.Code != http.StatusOK {
		t.Fatalf("confirm: %d %s", w.Code, w.Body.String())
	}
	var n openapi.CustomerNotice
	_ = json.Unmarshal(w.Body.Bytes(), &n)
	// Sent: the message stays in the history, without a link to reopen.
	if n.Status != "sent" || n.Channel != "whatsapp" || n.Whatsapp == nil || n.Whatsapp.URL != nil || n.Email != nil {
		t.Fatalf("sent notice: %+v", n)
	}

	// The list tells the UI whether the stored phone is usable.
	w = httptest.NewRecorder()
	s.HandleListProjectCustomerNotices(w, cnRequest(http.MethodGet, "/x", "", ""))
	var list openapi.CustomerNoticeList
	_ = json.Unmarshal(w.Body.Bytes(), &list)
	if !list.CustomerWhatsappAvailable || list.CustomerPhone == nil || *list.CustomerPhone != "+525512345678" {
		t.Fatalf("list: %+v", list)
	}
	store.customerNotices.project.CustomerPhone = "5512345678"
	w = httptest.NewRecorder()
	s.HandleListProjectCustomerNotices(w, cnRequest(http.MethodGet, "/x", "", ""))
	_ = json.Unmarshal(w.Body.Bytes(), &list)
	if list.CustomerWhatsappAvailable {
		t.Fatalf("a phone without country code is not usable for WhatsApp")
	}
}
