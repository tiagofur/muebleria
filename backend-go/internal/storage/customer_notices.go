package storage

// #1691 customer notices (phase 1, email). A real milestone (every module
// unit packaged; each distinct installation date) prepares one PENDING
// notice through the projects trigger of 000200; the seller sends it with one
// click: the request transition and the sealed outbox email are written in
// the same tenant transaction, and the worker's SMTP acceptance is the real
// send moment (record_customer_notice_outcome). The notifying organization is
// the project's seller: COALESCE(sales_organization_id, organization_id).

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/tiagofur/muebles-backend/internal/mail"
)

// EmailKindCustomerNotice is the outbox kind of customer notice emails; ref =
// notice id.
const EmailKindCustomerNotice = "customer_notice"

// CustomerNoticeEmailTTL bounds how long a notice email may wait in the
// outbox before the notice is closed as failed.
const CustomerNoticeEmailTTL = 72 * time.Hour

var (
	// ErrCustomerNoticeTargetNotFound is the uniform 404 for an unknown or
	// out-of-tenant project/notice.
	ErrCustomerNoticeTargetNotFound = errors.New("customer notice target not found")
	// ErrCustomerNoticeNotNotifyingOrganization means the caller's
	// organization sees the project but does not sell it to the customer.
	ErrCustomerNoticeNotNotifyingOrganization = errors.New("only the selling organization notifies the customer")
	// ErrCustomerNoticeNotSendable means the notice is not pending or failed.
	ErrCustomerNoticeNotSendable = errors.New("customer notice not sendable")
	// ErrCustomerNoticeDisabled means notices are off for the organization or
	// the project.
	ErrCustomerNoticeDisabled = errors.New("customer notices disabled")
	// ErrCustomerNoticeMilestoneStale means the milestone no longer holds
	// (a unit left packaging; the installation date changed).
	ErrCustomerNoticeMilestoneStale = errors.New("customer notice milestone no longer holds")
	// ErrCustomerNoticeNotConfirmable: only a prepared WhatsApp notice can be
	// confirmed as sent.
	ErrCustomerNoticeNotConfirmable = errors.New("customer notice not confirmable")
	// ErrCustomerNoticeSettingsVersionConflict means the settings changed
	// since the caller read them.
	ErrCustomerNoticeSettingsVersionConflict = errors.New("customer notice settings version conflict")
)

// CustomerNoticeSettings is an organization's configuration. A nil template
// field means the built-in default text. Version 0 = never saved.
type CustomerNoticeSettings struct {
	Enabled             bool
	OrderReadySubject   *string
	OrderReadyBody      *string
	InstallationSubject *string
	InstallationBody    *string
	Version             int
	UpdatedAt           *time.Time
}

// Template returns the effective template of a milestone.
func (c CustomerNoticeSettings) Template(milestone string) mail.CustomerNoticeTemplate {
	t := mail.DefaultCustomerNoticeTemplate(milestone)
	subject, body := c.OrderReadySubject, c.OrderReadyBody
	if milestone == mail.CustomerNoticeInstallationScheduled {
		subject, body = c.InstallationSubject, c.InstallationBody
	}
	if subject != nil {
		t.Subject = *subject
	}
	if body != nil {
		t.Body = *body
	}
	return t
}

// CustomerNotice is one milestone fact with its send state.
type CustomerNotice struct {
	ID               string
	ProjectID        string
	Milestone        string
	MilestoneKey     string
	InstallationDate *time.Time
	OccurredAt       time.Time
	Status           string
	Channel          string
	Recipient        string
	Subject          string
	Body             string
	RequestedBy      string
	RequestedAt      *time.Time
	Attempts         int
	SentAt           *time.Time
	FailureReason    string
	ClosedBy         string
	ClosedAt         *time.Time
	CloseReason      string
	// ConfirmedBy is who confirmed «Ya lo envié» for a WhatsApp notice.
	ConfirmedBy string
}

// CustomerNoticeProjectContext is the authoritative data a notice is
// rendered from, for the notifying organization only.
type CustomerNoticeProjectContext struct {
	ProjectID        string
	ProjectName      string
	CustomerName     string
	CustomerEmail    string
	CustomerPhone    string
	OrganizationName string
	ProjectEnabled   bool
	Settings         CustomerNoticeSettings
}

func (s *PostgresStore) inCustomerNoticeTx(ctx context.Context, fn func(context.Context) error) error {
	if transactionFromContext(ctx) != nil {
		return fn(ctx)
	}
	actor, _ := TenantActorFromCtx(ctx)
	if actor.OrganizationID == "" {
		actor.OrganizationID = OrgFromCtx(ctx)
	}
	return s.WithinTenantTx(ctx, actor, fn)
}

// GetCustomerNoticeSettings returns the caller organization's settings (the
// defaults, version 0, when never saved).
func (s *PostgresStore) GetCustomerNoticeSettings(ctx context.Context) (*CustomerNoticeSettings, error) {
	var out *CustomerNoticeSettings
	err := s.inCustomerNoticeTx(ctx, func(ctx context.Context) error {
		var err error
		out, err = s.loadCustomerNoticeSettings(ctx, OrgFromCtx(ctx))
		return err
	})
	return out, err
}

func (s *PostgresStore) loadCustomerNoticeSettings(ctx context.Context, org string) (*CustomerNoticeSettings, error) {
	var c CustomerNoticeSettings
	var updatedAt time.Time
	err := s.db(ctx).QueryRow(ctx, `
		SELECT enabled, order_ready_subject, order_ready_body, installation_subject, installation_body, version, updated_at
		  FROM customer_notice_settings WHERE organization_id = $1`, org).Scan(
		&c.Enabled, &c.OrderReadySubject, &c.OrderReadyBody, &c.InstallationSubject, &c.InstallationBody, &c.Version, &updatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return &CustomerNoticeSettings{}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("load customer notice settings: %w", err)
	}
	c.UpdatedAt = &updatedAt
	return &c, nil
}

// SaveCustomerNoticeSettingsCommand replaces the settings when the stored
// version still equals ExpectedVersion (0 = never saved). Templates must be
// validated by the caller (mail.ValidateCustomerNoticeTemplate).
type SaveCustomerNoticeSettingsCommand struct {
	Settings        CustomerNoticeSettings
	ExpectedVersion int
	ActorUserID     string
	IP              string
	RequestID       string
}

// SaveCustomerNoticeSettings writes the settings and their audit row
// atomically.
func (s *PostgresStore) SaveCustomerNoticeSettings(ctx context.Context, cmd SaveCustomerNoticeSettingsCommand) (*CustomerNoticeSettings, error) {
	var out *CustomerNoticeSettings
	err := s.inCustomerNoticeTx(ctx, func(ctx context.Context) error {
		org := OrgFromCtx(ctx)
		c := cmd.Settings
		var tag interface{ RowsAffected() int64 }
		var err error
		if cmd.ExpectedVersion == 0 {
			tag, err = s.db(ctx).Exec(ctx, `
				INSERT INTO customer_notice_settings
					(organization_id, enabled, order_ready_subject, order_ready_body, installation_subject, installation_body, version, updated_by, updated_at)
				VALUES ($1, $2, $3, $4, $5, $6, 1, $7, NOW())
				ON CONFLICT (organization_id) DO NOTHING`,
				org, c.Enabled, c.OrderReadySubject, c.OrderReadyBody, c.InstallationSubject, c.InstallationBody, cmd.ActorUserID)
		} else {
			tag, err = s.db(ctx).Exec(ctx, `
				UPDATE customer_notice_settings
				   SET enabled = $2, order_ready_subject = $3, order_ready_body = $4,
				       installation_subject = $5, installation_body = $6,
				       version = version + 1, updated_by = $7, updated_at = NOW()
				 WHERE organization_id = $1 AND version = $8`,
				org, c.Enabled, c.OrderReadySubject, c.OrderReadyBody, c.InstallationSubject, c.InstallationBody, cmd.ActorUserID, cmd.ExpectedVersion)
		}
		if err != nil {
			return fmt.Errorf("save customer notice settings: %w", err)
		}
		if tag.RowsAffected() != 1 {
			return ErrCustomerNoticeSettingsVersionConflict
		}
		out, err = s.loadCustomerNoticeSettings(ctx, org)
		if err != nil {
			return err
		}
		return s.InsertSecurityAuditEvent(ctx, SecurityAuditEvent{
			EventType: "customer_notice_settings_changed", SchemaVersion: 1, RequestID: cmd.RequestID,
			ActorUserID: cmd.ActorUserID, OrganizationID: org, IP: cmd.IP,
			Details: map[string]interface{}{
				"enabled":                 out.Enabled,
				"version":                 out.Version,
				"order_ready_customized":  out.OrderReadySubject != nil || out.OrderReadyBody != nil,
				"installation_customized": out.InstallationSubject != nil || out.InstallationBody != nil,
			},
		})
	})
	return out, err
}

// GetCustomerNoticeProjectContext loads the project, its customer contact
// and the notifying organization's settings. A project the caller sees but
// does not sell answers ErrCustomerNoticeNotNotifyingOrganization.
func (s *PostgresStore) GetCustomerNoticeProjectContext(ctx context.Context, projectID string) (*CustomerNoticeProjectContext, error) {
	var out *CustomerNoticeProjectContext
	err := s.inCustomerNoticeTx(ctx, func(ctx context.Context) error {
		org := OrgFromCtx(ctx)
		c := CustomerNoticeProjectContext{ProjectID: projectID}
		var notifyingOrg string
		err := s.db(ctx).QueryRow(ctx, `
			SELECT p.name, COALESCE(p.sales_organization_id, p.organization_id)::text,
			       COALESCE(cu.name, ''), COALESCE(cu.email, ''), COALESCE(cu.phone, ''), COALESCE(o.name, ''),
			       COALESCE((SELECT pref.enabled FROM project_customer_notice_preferences pref WHERE pref.project_id = p.id), TRUE)
			  FROM projects p
			  LEFT JOIN customers cu ON cu.id = p.customer_id
			  LEFT JOIN organizations o ON o.id = $2
			 WHERE p.id = $1
			   AND (p.organization_id = $2 OR p.sales_organization_id = $2 OR p.manufacturing_organization_id = $2)`,
			projectID, org).Scan(&c.ProjectName, &notifyingOrg, &c.CustomerName, &c.CustomerEmail, &c.CustomerPhone, &c.OrganizationName, &c.ProjectEnabled)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrCustomerNoticeTargetNotFound
		}
		if err != nil {
			return fmt.Errorf("load customer notice context: %w", err)
		}
		if notifyingOrg != org {
			return ErrCustomerNoticeNotNotifyingOrganization
		}
		settings, err := s.loadCustomerNoticeSettings(ctx, org)
		if err != nil {
			return err
		}
		c.Settings = *settings
		out = &c
		return nil
	})
	return out, err
}

const customerNoticeColumns = `id::text, project_id::text, milestone, milestone_key, installation_date, occurred_at,
	status, channel, COALESCE(recipient,''), COALESCE(subject,''), COALESCE(body,''),
	COALESCE(requested_by::text,''), requested_at, attempts, sent_at, COALESCE(failure_reason,''),
	COALESCE(closed_by::text,''), closed_at, COALESCE(close_reason,''), COALESCE(confirmed_by::text,'')`

func scanCustomerNotice(row pgx.Row) (*CustomerNotice, error) {
	var n CustomerNotice
	if err := row.Scan(&n.ID, &n.ProjectID, &n.Milestone, &n.MilestoneKey, &n.InstallationDate, &n.OccurredAt,
		&n.Status, &n.Channel, &n.Recipient, &n.Subject, &n.Body,
		&n.RequestedBy, &n.RequestedAt, &n.Attempts, &n.SentAt, &n.FailureReason,
		&n.ClosedBy, &n.ClosedAt, &n.CloseReason, &n.ConfirmedBy); err != nil {
		return nil, err
	}
	return &n, nil
}

func (s *PostgresStore) getCustomerNotice(ctx context.Context, projectID, noticeID string) (*CustomerNotice, error) {
	n, err := scanCustomerNotice(s.db(ctx).QueryRow(ctx, `SELECT `+customerNoticeColumns+`
		FROM customer_notices WHERE id = $1 AND project_id = $2 AND organization_id = $3`, noticeID, projectID, OrgFromCtx(ctx)))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrCustomerNoticeTargetNotFound
	}
	return n, err
}

// GetCustomerNotice returns one notice of the caller organization.
func (s *PostgresStore) GetCustomerNotice(ctx context.Context, projectID, noticeID string) (*CustomerNotice, error) {
	var out *CustomerNotice
	err := s.inCustomerNoticeTx(ctx, func(ctx context.Context) error {
		var err error
		out, err = s.getCustomerNotice(ctx, projectID, noticeID)
		return err
	})
	return out, err
}

// ListCustomerNotices returns the caller organization's notices of a
// project, newest first.
func (s *PostgresStore) ListCustomerNotices(ctx context.Context, projectID string) ([]CustomerNotice, error) {
	out := []CustomerNotice{}
	err := s.inCustomerNoticeTx(ctx, func(ctx context.Context) error {
		rows, err := s.db(ctx).Query(ctx, `SELECT `+customerNoticeColumns+`
			FROM customer_notices WHERE project_id = $1 AND organization_id = $2
			ORDER BY occurred_at DESC, id DESC LIMIT 200`, projectID, OrgFromCtx(ctx))
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			n, err := scanCustomerNotice(rows)
			if err != nil {
				return err
			}
			out = append(out, *n)
		}
		return rows.Err()
	})
	return out, err
}

// RequestCustomerNoticeEmailCommand sends (or retries) one notice: Message is
// the rendered email to the stored customer address.
type RequestCustomerNoticeEmailCommand struct {
	ProjectID string
	NoticeID  string
	Message   mail.Message
}

// RequestCustomerNoticeEmail moves the notice to queued and enqueues the
// sealed email in the same transaction.
func (s *PostgresStore) RequestCustomerNoticeEmail(ctx context.Context, cmd RequestCustomerNoticeEmailCommand) (*CustomerNotice, error) {
	var out *CustomerNotice
	err := s.inCustomerNoticeTx(ctx, func(ctx context.Context) error {
		var result string
		if err := s.db(ctx).QueryRow(ctx, `SELECT request_customer_notice_email($1, $2, $3, $4, $5)`,
			cmd.ProjectID, cmd.NoticeID, cmd.Message.To, cmd.Message.Subject, cmd.Message.Text).Scan(&result); err != nil {
			return fmt.Errorf("request customer notice email: %w", err)
		}
		switch result {
		case "queued":
		case "not_found":
			return ErrCustomerNoticeTargetNotFound
		case "not_sendable":
			return ErrCustomerNoticeNotSendable
		case "disabled":
			return ErrCustomerNoticeDisabled
		case "milestone_stale":
			return ErrCustomerNoticeMilestoneStale
		default:
			return fmt.Errorf("request customer notice email: unexpected result %q", result)
		}
		if _, err := s.EnqueueEmail(ctx, OutboundEmail{
			Kind:           EmailKindCustomerNotice,
			OrganizationID: OrgFromCtx(ctx),
			Ref:            cmd.NoticeID,
			Message:        cmd.Message,
			ExpiresAt:      time.Now().Add(CustomerNoticeEmailTTL),
		}); err != nil {
			return err
		}
		var err error
		out, err = s.getCustomerNotice(ctx, cmd.ProjectID, cmd.NoticeID)
		return err
	})
	return out, err
}

// PrepareCustomerNoticeWhatsAppCommand seals the rendered WhatsApp message
// for the customer's international phone (+digits).
type PrepareCustomerNoticeWhatsAppCommand struct {
	ProjectID string
	NoticeID  string
	Recipient string
	Message   string
}

// PrepareCustomerNoticeWhatsApp moves the notice to prepared: it only counts
// as sent once the seller confirms it.
func (s *PostgresStore) PrepareCustomerNoticeWhatsApp(ctx context.Context, cmd PrepareCustomerNoticeWhatsAppCommand) (*CustomerNotice, error) {
	var out *CustomerNotice
	err := s.inCustomerNoticeTx(ctx, func(ctx context.Context) error {
		var result string
		if err := s.db(ctx).QueryRow(ctx, `SELECT prepare_customer_notice_whatsapp($1, $2, $3, $4)`,
			cmd.ProjectID, cmd.NoticeID, cmd.Recipient, cmd.Message).Scan(&result); err != nil {
			return fmt.Errorf("prepare customer notice whatsapp: %w", err)
		}
		switch result {
		case "prepared":
		case "not_found":
			return ErrCustomerNoticeTargetNotFound
		case "not_sendable":
			return ErrCustomerNoticeNotSendable
		case "disabled":
			return ErrCustomerNoticeDisabled
		case "milestone_stale":
			return ErrCustomerNoticeMilestoneStale
		default:
			return fmt.Errorf("prepare customer notice whatsapp: unexpected result %q", result)
		}
		var err error
		out, err = s.getCustomerNotice(ctx, cmd.ProjectID, cmd.NoticeID)
		return err
	})
	return out, err
}

// ConfirmCustomerNoticeWhatsApp records «Ya lo envié»: the confirmation is
// the real send moment.
func (s *PostgresStore) ConfirmCustomerNoticeWhatsApp(ctx context.Context, projectID, noticeID string) (*CustomerNotice, error) {
	var out *CustomerNotice
	err := s.inCustomerNoticeTx(ctx, func(ctx context.Context) error {
		var result string
		if err := s.db(ctx).QueryRow(ctx, `SELECT confirm_customer_notice_whatsapp($1, $2)`, projectID, noticeID).Scan(&result); err != nil {
			return fmt.Errorf("confirm customer notice whatsapp: %w", err)
		}
		switch result {
		case "sent":
		case "not_found":
			return ErrCustomerNoticeTargetNotFound
		case "not_confirmable":
			return ErrCustomerNoticeNotConfirmable
		case "milestone_stale":
			return ErrCustomerNoticeMilestoneStale
		default:
			return fmt.Errorf("confirm customer notice whatsapp: unexpected result %q", result)
		}
		var err error
		out, err = s.getCustomerNotice(ctx, projectID, noticeID)
		return err
	})
	return out, err
}

// DismissCustomerNotice closes a pending, prepared or failed notice without sending.
func (s *PostgresStore) DismissCustomerNotice(ctx context.Context, projectID, noticeID string) (*CustomerNotice, error) {
	var out *CustomerNotice
	err := s.inCustomerNoticeTx(ctx, func(ctx context.Context) error {
		var ok bool
		if err := s.db(ctx).QueryRow(ctx, `SELECT dismiss_customer_notice($1, $2)`, projectID, noticeID).Scan(&ok); err != nil {
			return fmt.Errorf("dismiss customer notice: %w", err)
		}
		n, err := s.getCustomerNotice(ctx, projectID, noticeID)
		if err != nil {
			return err
		}
		if !ok {
			return ErrCustomerNoticeNotSendable
		}
		out = n
		return nil
	})
	return out, err
}

// SetProjectCustomerNoticePreference turns the project's notices on or off
// (off dismisses its pending and failed notices).
func (s *PostgresStore) SetProjectCustomerNoticePreference(ctx context.Context, projectID string, enabled bool) error {
	return s.inCustomerNoticeTx(ctx, func(ctx context.Context) error {
		var ok bool
		if err := s.db(ctx).QueryRow(ctx, `SELECT set_project_customer_notice_preference($1, $2)`, projectID, enabled).Scan(&ok); err != nil {
			return fmt.Errorf("set customer notice preference: %w", err)
		}
		if !ok {
			return ErrCustomerNoticeTargetNotFound
		}
		return nil
	})
}
