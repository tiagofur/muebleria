package api

import (
	"context"

	"github.com/tiagofur/muebles-backend/internal/storage"
)

// CustomerNoticeStore — #1691 customer notices: the organization's templates
// and the project's milestone notices.
type CustomerNoticeStore interface {
	GetCustomerNoticeSettings(ctx context.Context) (*storage.CustomerNoticeSettings, error)
	SaveCustomerNoticeSettings(ctx context.Context, cmd storage.SaveCustomerNoticeSettingsCommand) (*storage.CustomerNoticeSettings, error)
	GetCustomerNoticeProjectContext(ctx context.Context, projectID string) (*storage.CustomerNoticeProjectContext, error)
	GetCustomerNotice(ctx context.Context, projectID, noticeID string) (*storage.CustomerNotice, error)
	ListCustomerNotices(ctx context.Context, projectID string) ([]storage.CustomerNotice, error)
	RequestCustomerNoticeEmail(ctx context.Context, cmd storage.RequestCustomerNoticeEmailCommand) (*storage.CustomerNotice, error)
	PrepareCustomerNoticeWhatsApp(ctx context.Context, cmd storage.PrepareCustomerNoticeWhatsAppCommand) (*storage.CustomerNotice, error)
	ConfirmCustomerNoticeWhatsApp(ctx context.Context, projectID, noticeID string) (*storage.CustomerNotice, error)
	DismissCustomerNotice(ctx context.Context, projectID, noticeID string) (*storage.CustomerNotice, error)
	SetProjectCustomerNoticePreference(ctx context.Context, projectID string, enabled bool) error
}
