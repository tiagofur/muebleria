package api

// Contrato: historial de seguridad legible (#461) — el administrador del
// taller lee el suyo; la plataforma lee cualquiera sin ver el contenido del
// trabajo del taller. La exportación usa los mismos filtros y queda auditada.

import (
	"encoding/csv"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	openapi "github.com/tiagofur/muebles-backend/internal/api/openapi/generated"
	"github.com/tiagofur/muebles-backend/internal/audit"
	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

const (
	auditPageDefault = 50
	auditPageMax     = 100
	auditExportMax   = 10000
)

var auditCategoryNames = map[audit.Category]string{
	audit.CategoryAccess: "Ingresos y cuentas", audit.CategoryTeam: "Equipo", audit.CategoryOrganization: "Taller",
	audit.CategorySupport: "Soporte", audit.CategoryDevices: "Dispositivos y SketchUp", audit.CategoryCatalog: "Catálogo y precios",
	audit.CategorySales: "Ventas", audit.CategoryProduction: "Diseño y producción", audit.CategoryOther: "Otros",
}

func (s *Server) HandleOrganizationAudit(w http.ResponseWriter, r *http.Request) {
	if q, ok := s.organizationAuditQuery(w, r); ok {
		s.respondAuditPage(w, r, q)
	}
}

func (s *Server) HandleOrganizationAuditExport(w http.ResponseWriter, r *http.Request) {
	if q, ok := s.organizationAuditQuery(w, r); ok {
		s.respondAuditExport(w, r, q)
	}
}

func (s *Server) HandlePlatformAudit(w http.ResponseWriter, r *http.Request) {
	if q, ok := platformAuditQuery(w, r); ok {
		s.respondAuditPage(w, r, q)
	}
}

func (s *Server) HandlePlatformAuditExport(w http.ResponseWriter, r *http.Request) {
	if q, ok := platformAuditQuery(w, r); ok {
		s.respondAuditExport(w, r, q)
	}
}

// organizationAuditQuery admits the workshop's administrators. The trail names
// amounts and people of every area, so a manager who only sees part of the
// team does not read it.
func (s *Server) organizationAuditQuery(w http.ResponseWriter, r *http.Request) (storage.AuditTimelineQuery, bool) {
	claims, org, ok := s.requireOrgTeamCapability(w, r, domain.TeamCapabilityView)
	if !ok {
		return storage.AuditTimelineQuery{}, false
	}
	if !domain.HasTeamCapability(actorRoles(claims), org.Type, domain.TeamCapabilityManageAll) {
		respondWithError(w, http.StatusForbidden, "solo el administrador del taller puede ver el historial de seguridad")
		return storage.AuditTimelineQuery{}, false
	}
	return parseAuditQuery(w, r, claims.OrgID, audit.ReaderWorkshop)
}

func platformAuditQuery(w http.ResponseWriter, r *http.Request) (storage.AuditTimelineQuery, bool) {
	organizationID := r.URL.Query().Get("organizationId")
	if !optionalUUID(organizationID) {
		respondInvalidAuditFilter(w, "organizationId")
		return storage.AuditTimelineQuery{}, false
	}
	return parseAuditQuery(w, r, organizationID, audit.ReaderPlatform)
}

func parseAuditQuery(w http.ResponseWriter, r *http.Request, organizationID string, reader audit.Reader) (storage.AuditTimelineQuery, bool) {
	values := r.URL.Query()
	q := storage.AuditTimelineQuery{
		OrganizationID: organizationID, Reader: reader, Limit: auditPageDefault,
		Category: values.Get("category"), ActorUserID: values.Get("actorUserId"), Cursor: values.Get("cursor"),
		ResourceType: values.Get("resourceType"), ResourceID: values.Get("resourceId"),
		RelationshipID: values.Get("relationshipId"), SupportSessionID: values.Get("supportSessionId"),
	}
	_, resourceOK := audit.ResourceKey(q.ResourceType)
	var fromOK, toOK bool
	q.From, fromOK = optionalInstant(values, "from")
	q.To, toOK = optionalInstant(values, "to")
	invalid := ""
	switch {
	case q.Category != "" && !audit.ValidCategory(q.Category):
		invalid = "category"
	case !optionalUUID(q.ActorUserID):
		invalid = "actorUserId"
	case (q.ResourceType != "" || q.ResourceID != "") && !resourceOK:
		invalid = "resourceType"
	case !optionalUUID(q.ResourceID) || (resourceOK && q.ResourceID == ""):
		invalid = "resourceId"
	case !optionalUUID(q.RelationshipID):
		invalid = "relationshipId"
	case !optionalUUID(q.SupportSessionID):
		invalid = "supportSessionId"
	case !fromOK:
		invalid = "from"
	case !toOK:
		invalid = "to"
	}
	if raw := values.Get("limit"); raw != "" {
		limit, err := strconv.Atoi(raw)
		if err != nil || limit < 1 || limit > auditPageMax {
			invalid = "limit"
		}
		q.Limit = limit
	}
	if invalid != "" {
		respondInvalidAuditFilter(w, invalid)
		return q, false
	}
	return q, true
}

func respondInvalidAuditFilter(w http.ResponseWriter, name string) {
	respondWithAPIError(w, http.StatusBadRequest, openapi.ApiErrorCodeBadRequest, "filtro inválido: "+name, nil)
}

// optionalUUID accepts only the canonical form: PostgreSQL rejects others that
// the parser allows, such as urn:uuid:….
func optionalUUID(value string) bool {
	return value == "" || (len(value) == 36 && uuid.Validate(value) == nil)
}

func optionalInstant(values url.Values, name string) (*time.Time, bool) {
	raw := values.Get(name)
	if raw == "" {
		return nil, true
	}
	at, err := time.Parse(time.RFC3339, raw)
	return &at, err == nil
}

func (s *Server) readAuditPage(w http.ResponseWriter, r *http.Request, q storage.AuditTimelineQuery) (*storage.AuditTimelinePage, bool) {
	page, err := s.Store.ListAuditTimeline(r.Context(), q)
	if errors.Is(err, storage.ErrAuditCursorInvalid) {
		respondInvalidAuditFilter(w, "cursor")
		return nil, false
	}
	if err != nil {
		respondWithInternalError(w, err, "audit timeline")
		return nil, false
	}
	return page, true
}

func (s *Server) respondAuditPage(w http.ResponseWriter, r *http.Request, q storage.AuditTimelineQuery) {
	page, ok := s.readAuditPage(w, r, q)
	if !ok {
		return
	}
	respondWithJSON(w, http.StatusOK, openapi.AuditTimeline{
		Items: auditEntriesToOpenAPI(page.Entries), NextCursor: optionalString(page.NextCursor),
	})
}

func auditEntriesToOpenAPI(entries []storage.AuditTimelineEntry) []openapi.AuditTimelineEvent {
	out := make([]openapi.AuditTimelineEvent, len(entries))
	for i, entry := range entries {
		out[i] = auditEntryToOpenAPI(entry)
	}
	return out
}

func auditEntryToOpenAPI(entry storage.AuditTimelineEntry) openapi.AuditTimelineEvent {
	details := make([]openapi.AuditDetail, len(entry.Details))
	for i, detail := range entry.Details {
		format := "text"
		if detail.Moment {
			format = "datetime"
		}
		details[i] = openapi.AuditDetail{Key: detail.Key, Label: detail.Label, Value: detail.Value, Format: format}
	}
	resources := make([]openapi.AuditResource, len(entry.Resources))
	for i, resource := range entry.Resources {
		resources[i] = openapi.AuditResource{Type: openapi.AuditResourceType(resource.Type), ID: resource.ID, Name: optionalString(resource.Name)}
	}
	return openapi.AuditTimelineEvent{
		ID: entry.ID, EventType: entry.EventType, Category: openapi.AuditCategory(entry.Category),
		Known: entry.Known, Attention: entry.Attention, Restricted: entry.Restricted,
		OccurredAt: entry.OccurredAt.UTC().Format(time.RFC3339Nano),
		ActorKind:  openapi.AuditActorKind(entry.ActorKind), ActorName: entry.ActorName, ActorUserID: optionalString(entry.ActorUserID),
		Sentence: entry.Sentence, Details: details, IP: optionalString(entry.IP), RequestID: optionalString(entry.RequestID),
		Resources: resources, RelationshipID: optionalString(entry.RelationshipID), SupportSessionID: optionalString(entry.SupportSessionID),
	}
}

func (s *Server) respondAuditExport(w http.ResponseWriter, r *http.Request, q storage.AuditTimelineQuery) {
	format := r.URL.Query().Get("format")
	if format == "" {
		format = "csv"
	}
	if format != "csv" && format != "json" {
		respondInvalidAuditFilter(w, "format")
		return
	}
	q.Cursor, q.Limit = "", auditExportMax
	page, ok := s.readAuditPage(w, r, q)
	if !ok {
		return
	}
	if page.NextCursor != "" {
		respondWithAPIError(w, http.StatusUnprocessableEntity, openapi.ApiErrorCodeBadRequest,
			fmt.Sprintf("Hay más de %d eventos. Elegí un período más corto para exportar.", auditExportMax), nil)
		return
	}
	out := openapi.AuditExport{
		FileName: "historial-de-seguridad-" + time.Now().UTC().Format(time.DateOnly) + "." + format,
		RowCount: int64(len(page.Entries)),
	}
	if format == "json" {
		// The same reading as the screen: never the stored details.
		out.Events = auditEntriesToOpenAPI(page.Entries)
	} else {
		content, err := auditCSV(page.Entries)
		if err != nil {
			respondWithInternalError(w, err, "audit export")
			return
		}
		out.Csv = &content
	}
	details := map[string]interface{}{"row_count": len(page.Entries), "format": format}
	if q.Category != "" {
		details["category"] = q.Category
	}
	if q.ActorUserID != "" {
		details["actor_user_id"] = q.ActorUserID
	}
	if q.ResourceType != "" {
		details["filter_resource_type"] = q.ResourceType
		details["filter_resource_id"] = q.ResourceID
	}
	if q.RelationshipID != "" {
		details["filter_relationship_id"] = q.RelationshipID
	}
	if q.SupportSessionID != "" {
		details["filter_support_session_id"] = q.SupportSessionID
	}
	if q.From != nil {
		details["from"] = q.From.UTC().Format(time.RFC3339)
	}
	if q.To != nil {
		details["to"] = q.To.UTC().Format(time.RFC3339)
	}
	if err := s.auditRequired(r.Context(), "security_audit_exported", claimsFromRequest(r).UserID, q.OrganizationID, clientIP(r), details); err != nil {
		respondWithInternalError(w, err, "audit the audit export")
		return
	}
	respondWithJSON(w, http.StatusOK, out)
}

func auditCSV(entries []storage.AuditTimelineEntry) (string, error) {
	var out strings.Builder
	// Spreadsheets need the mark to read the accents as UTF-8.
	out.WriteString("\ufeff")
	writer := csv.NewWriter(&out)
	rows := [][]string{{"Fecha (UTC)", "Área", "Qué pasó", "Quién", "Detalles", "IP", "Código de seguimiento"}}
	for _, entry := range entries {
		details := make([]string, len(entry.Details))
		for i, detail := range entry.Details {
			details[i] = detail.Label + ": " + detail.Value
		}
		rows = append(rows, []string{
			entry.OccurredAt.UTC().Format("2006-01-02 15:04:05"), auditCategoryNames[entry.Category], entry.Sentence, entry.ActorName,
			strings.Join(details, "; "), entry.IP, entry.RequestID,
		})
	}
	for _, row := range rows {
		for i := range row {
			row[i] = spreadsheetText(row[i])
		}
		if err := writer.Write(row); err != nil {
			return "", err
		}
	}
	writer.Flush()
	return out.String(), writer.Error()
}

// spreadsheetText keeps a name or a reason typed by a person from running as a
// formula when the file is opened.
func spreadsheetText(value string) string {
	if value != "" && strings.ContainsRune("=+-@\t\r", rune(value[0])) {
		return "'" + value
	}
	return value
}
