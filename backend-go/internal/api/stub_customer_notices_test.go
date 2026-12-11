package api

import (
	"context"

	"github.com/tiagofur/muebles-backend/internal/storage"
)

// customerNoticeStub is the configurable #1691 state of stubStore.
type customerNoticeStub struct {
	settings    storage.CustomerNoticeSettings
	project     *storage.CustomerNoticeProjectContext
	projectErr  error
	notices     []storage.CustomerNotice
	requestErr  error
	saveErr     error
	requested   []storage.RequestCustomerNoticeEmailCommand
	prepared    []storage.PrepareCustomerNoticeWhatsAppCommand
	confirmErr  error
	saved       []storage.SaveCustomerNoticeSettingsCommand
	preferences []bool
}

func (s *stubStore) cn() *customerNoticeStub {
	if s.customerNotices == nil {
		s.customerNotices = &customerNoticeStub{}
	}
	return s.customerNotices
}

func (s *stubStore) GetCustomerNoticeSettings(context.Context) (*storage.CustomerNoticeSettings, error) {
	c := s.cn().settings
	return &c, nil
}

func (s *stubStore) SaveCustomerNoticeSettings(_ context.Context, cmd storage.SaveCustomerNoticeSettingsCommand) (*storage.CustomerNoticeSettings, error) {
	st := s.cn()
	if st.saveErr != nil {
		return nil, st.saveErr
	}
	st.saved = append(st.saved, cmd)
	out := cmd.Settings
	out.Version = cmd.ExpectedVersion + 1
	st.settings = out
	return &out, nil
}

func (s *stubStore) GetCustomerNoticeProjectContext(context.Context, string) (*storage.CustomerNoticeProjectContext, error) {
	st := s.cn()
	if st.projectErr != nil {
		return nil, st.projectErr
	}
	if st.project == nil {
		return nil, storage.ErrCustomerNoticeTargetNotFound
	}
	c := *st.project
	c.Settings = st.settings
	return &c, nil
}

func (s *stubStore) GetCustomerNotice(_ context.Context, _ string, noticeID string) (*storage.CustomerNotice, error) {
	for _, n := range s.cn().notices {
		if n.ID == noticeID {
			c := n
			return &c, nil
		}
	}
	return nil, storage.ErrCustomerNoticeTargetNotFound
}

func (s *stubStore) ListCustomerNotices(context.Context, string) ([]storage.CustomerNotice, error) {
	return append([]storage.CustomerNotice(nil), s.cn().notices...), nil
}

func (s *stubStore) RequestCustomerNoticeEmail(_ context.Context, cmd storage.RequestCustomerNoticeEmailCommand) (*storage.CustomerNotice, error) {
	st := s.cn()
	if st.requestErr != nil {
		return nil, st.requestErr
	}
	st.requested = append(st.requested, cmd)
	for i := range st.notices {
		if st.notices[i].ID == cmd.NoticeID {
			n := &st.notices[i]
			n.Status, n.Recipient, n.Subject, n.Body = "queued", cmd.Message.To, cmd.Message.Subject, cmd.Message.Text
			n.Attempts++
			c := *n
			return &c, nil
		}
	}
	return nil, storage.ErrCustomerNoticeTargetNotFound
}

func (s *stubStore) DismissCustomerNotice(_ context.Context, _ string, noticeID string) (*storage.CustomerNotice, error) {
	st := s.cn()
	for i := range st.notices {
		if st.notices[i].ID == noticeID {
			if st.notices[i].Status != "pending" && st.notices[i].Status != "prepared" && st.notices[i].Status != "failed" {
				return nil, storage.ErrCustomerNoticeNotSendable
			}
			st.notices[i].Status, st.notices[i].CloseReason = "dismissed", "dismissed"
			c := st.notices[i]
			return &c, nil
		}
	}
	return nil, storage.ErrCustomerNoticeTargetNotFound
}

func (s *stubStore) SetProjectCustomerNoticePreference(_ context.Context, _ string, enabled bool) error {
	st := s.cn()
	st.preferences = append(st.preferences, enabled)
	if st.project != nil {
		st.project.ProjectEnabled = enabled
	}
	return nil
}

func (s *stubStore) PrepareCustomerNoticeWhatsApp(_ context.Context, cmd storage.PrepareCustomerNoticeWhatsAppCommand) (*storage.CustomerNotice, error) {
	st := s.cn()
	if st.requestErr != nil {
		return nil, st.requestErr
	}
	st.prepared = append(st.prepared, cmd)
	for i := range st.notices {
		if st.notices[i].ID == cmd.NoticeID {
			n := &st.notices[i]
			n.Status, n.Channel, n.Recipient, n.Subject, n.Body = "prepared", "whatsapp", cmd.Recipient, "", cmd.Message
			c := *n
			return &c, nil
		}
	}
	return nil, storage.ErrCustomerNoticeTargetNotFound
}

func (s *stubStore) ConfirmCustomerNoticeWhatsApp(_ context.Context, _ string, noticeID string) (*storage.CustomerNotice, error) {
	st := s.cn()
	if st.confirmErr != nil {
		return nil, st.confirmErr
	}
	for i := range st.notices {
		if st.notices[i].ID == noticeID {
			n := &st.notices[i]
			if n.Status != "prepared" || n.Channel != "whatsapp" {
				return nil, storage.ErrCustomerNoticeNotConfirmable
			}
			n.Status, n.ConfirmedBy = "sent", "confirmer"
			n.Attempts++
			c := *n
			return &c, nil
		}
	}
	return nil, storage.ErrCustomerNoticeTargetNotFound
}
