package mail

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"io"
	"mime"
	"mime/multipart"
	"mime/quotedprintable"
	"net"
	netmail "net/mail"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeSMTP is a minimal in-process SMTP sink (no TLS, no auth) that records
// the envelope and the DATA payload of each message.
type fakeSMTP struct {
	ln       net.Listener
	mu       sync.Mutex
	from, to string
	data     string
	failRcpt bool
}

func startFakeSMTP(t *testing.T) *fakeSMTP {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeSMTP{ln: ln}
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go f.serve(conn)
		}
	}()
	t.Cleanup(func() { ln.Close() })
	return f
}

func (f *fakeSMTP) port() int { return f.ln.Addr().(*net.TCPAddr).Port }

func (f *fakeSMTP) serve(conn net.Conn) {
	defer conn.Close()
	r := bufio.NewReader(conn)
	w := func(s string) { conn.Write([]byte(s + "\r\n")) }
	w("220 fake ESMTP")
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			return
		}
		cmd := strings.ToUpper(strings.TrimSpace(line))
		switch {
		case strings.HasPrefix(cmd, "EHLO"), strings.HasPrefix(cmd, "HELO"):
			w("250 fake")
		case strings.HasPrefix(cmd, "MAIL FROM:"):
			f.mu.Lock()
			f.from = strings.TrimSpace(line[len("MAIL FROM:"):])
			f.mu.Unlock()
			w("250 ok")
		case strings.HasPrefix(cmd, "RCPT TO:"):
			if f.failRcpt {
				w("550 no such user")
				continue
			}
			f.mu.Lock()
			f.to = strings.TrimSpace(line[len("RCPT TO:"):])
			f.mu.Unlock()
			w("250 ok")
		case cmd == "DATA":
			w("354 go ahead")
			var sb strings.Builder
			for {
				l, err := r.ReadString('\n')
				if err != nil {
					return
				}
				if l == ".\r\n" {
					break
				}
				sb.WriteString(l)
			}
			f.mu.Lock()
			f.data = sb.String()
			f.mu.Unlock()
			w("250 queued")
		case cmd == "QUIT":
			w("221 bye")
			return
		default:
			w("250 ok")
		}
	}
}

func TestSMTPSenderDeliversMultipartSpanishMessage(t *testing.T) {
	srv := startFakeSMTP(t)
	sender, err := NewSMTPSender(SMTPConfig{Host: "127.0.0.1", Port: srv.port(), From: "Granete <no-reply@granete.test>", TLS: TLSNone, Timeout: 5 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	msg := PasswordResetMessage("ana@taller.test", "https://app.granete.test/reset-password?token=abc123", time.Date(2026, 11, 21, 18, 0, 0, 0, time.UTC), time.UTC)
	msg.ID, msg.RequestID = "outbox-1", "request-0001"
	if err := sender.Send(context.Background(), msg); err != nil {
		t.Fatalf("send: %v", err)
	}
	srv.mu.Lock()
	defer srv.mu.Unlock()
	if srv.from != "<no-reply@granete.test>" || srv.to != "<ana@taller.test>" {
		t.Fatalf("envelope from=%q to=%q", srv.from, srv.to)
	}
	dec := new(mime.WordDecoder)
	var subject string
	for _, line := range strings.Split(srv.data, "\r\n") {
		if strings.HasPrefix(line, "Subject: ") {
			subject, _ = dec.DecodeHeader(strings.TrimPrefix(line, "Subject: "))
		}
	}
	if subject != "Restablecer tu contraseña de Granete" {
		t.Fatalf("subject = %q", subject)
	}
	if !strings.Contains(srv.data, "\r\nMessage-ID: <outbox-1@granete.test>\r\n") || strings.Contains(srv.data, "request-0001") {
		t.Fatalf("headers:\n%s", srv.data)
	}
	body, _ := io.ReadAll(quotedprintable.NewReader(strings.NewReader(srv.data)))
	if !strings.Contains(string(body), "https://app.granete.test/reset-password?token=abc123") || !strings.Contains(string(body), "multipart/alternative") {
		t.Fatalf("body missing link or multipart:\n%s", body)
	}
}

func TestSMTPSenderSurfacesProviderRejection(t *testing.T) {
	srv := startFakeSMTP(t)
	srv.failRcpt = true
	sender, _ := NewSMTPSender(SMTPConfig{Host: "127.0.0.1", Port: srv.port(), From: "no-reply@granete.test", TLS: TLSNone, Timeout: 5 * time.Second})
	err := sender.Send(context.Background(), PasswordResetMessage("ana@taller.test", "https://x.test/r", time.Now(), nil))
	if err == nil || !strings.Contains(err.Error(), "rcpt") {
		t.Fatalf("want rcpt rejection, got %v", err)
	}
}

func TestSMTPSenderRequiresStartTLSWhenConfigured(t *testing.T) {
	srv := startFakeSMTP(t) // offers no STARTTLS
	sender, _ := NewSMTPSender(SMTPConfig{Host: "127.0.0.1", Port: srv.port(), From: "no-reply@granete.test", TLS: TLSStartTLS, Timeout: 5 * time.Second})
	err := sender.Send(context.Background(), PasswordResetMessage("ana@taller.test", "https://x.test/r", time.Now(), nil))
	if err == nil || !strings.Contains(err.Error(), "STARTTLS") {
		t.Fatalf("starttls mode must refuse a server without STARTTLS, got %v", err)
	}
}

func TestMessageValidationAndMasking(t *testing.T) {
	bad := []Message{
		{To: "a@b.test\r\nBcc: x@y.test", Subject: "s", Text: "t"},
		{To: "a@b.test", Subject: "s\r\nBcc: x@y.test", Text: "t"},
		{To: "not-an-address", Subject: "s", Text: "t"},
		{To: "a@b.test", Subject: "", Text: "t"},
	}
	for _, m := range bad {
		if m.Validate() == nil {
			t.Fatalf("must reject %+v", m)
		}
	}
	if got := MaskAddress("ana@taller.test"); got != "a***@taller.test" {
		t.Fatalf("mask = %q", got)
	}
	if _, err := NewSMTPSender(SMTPConfig{Host: "h", Port: 25, From: "x@y.test", TLS: "ssl3"}); err == nil {
		t.Fatalf("unknown TLS mode must be refused")
	}
	inv := InvitationMessage("b@t.test", "Taller <Pérez>", "https://x.test/accept?token=z", time.Now(), nil)
	if !strings.Contains(inv.HTML, "Taller &lt;Pérez&gt;") || !strings.Contains(inv.Subject, "Taller <Pérez>") {
		t.Fatalf("invitation escaping: %+v", inv)
	}
	_ = strconv.Itoa
}

func TestCipherSealsAndRejectsOtherKeys(t *testing.T) {
	c, err := NewCipher("secret-a")
	if err != nil {
		t.Fatal(err)
	}
	msg := Message{To: "ana@taller.test", Subject: "Hola", Text: "https://x.test/reset-password?token=abc123", HTML: "<p>x</p>"}
	sealed, err := c.Seal(msg)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(sealed, "gcm1:") || strings.Contains(sealed, "abc123") || strings.Contains(sealed, "ana@") {
		t.Fatalf("sealed payload leaks plaintext: %s", sealed)
	}
	opened, err := c.Open(sealed)
	if err != nil || !reflect.DeepEqual(opened, msg) {
		t.Fatalf("round trip failed: %+v err=%v", opened, err)
	}
	other, _ := NewCipher("secret-b")
	if _, err := other.Open(sealed); err == nil {
		t.Fatal("a payload sealed under another key must not open")
	}
	if _, err := NewCipher("  "); err == nil {
		t.Fatal("empty secret must be refused")
	}
}

func TestValidAddressAndOrgNameFolding(t *testing.T) {
	for addr, want := range map[string]bool{"ana@taller.test": true, "a@b@c": false, "Ana <ana@taller.test>": false, "a@b.test, c@d.test": false, "": false} {
		if got := ValidAddress(addr); got != want {
			t.Fatalf("ValidAddress(%q)=%t want %t", addr, got, want)
		}
	}
	msg := InvitationMessage("ana@taller.test", "Taller\r\nBcc: x@y.test", "https://x.test/accept-invitation?token=t", time.Now().Add(time.Hour), nil)
	if err := msg.Validate(); err != nil || strings.ContainsAny(msg.Subject, "\r\n") {
		t.Fatalf("org name with line breaks must fold into one header line: %q err=%v", msg.Subject, err)
	}
}

func TestLogSenderRefusesInvalidMessages(t *testing.T) {
	if err := (LogSender{}).Send(context.Background(), Message{To: "bad", Subject: "s", Text: "t"}); err == nil {
		t.Fatal("log sender must validate like the real transport")
	}
}

func TestSMTPSenderDeliversExactPDFAttachment(t *testing.T) {
	srv := startFakeSMTP(t)
	sender, err := NewSMTPSender(SMTPConfig{Host: "127.0.0.1", Port: srv.port(), From: "Granete <no-reply@granete.test>", TLS: TLSNone, Timeout: 5 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	pdf := []byte("%PDF-1.7\n" + strings.Repeat("contenido binario \x00\xff ", 400))
	msg := QuoteMessage("cliente@taller.test", "Ana López", "Taller Norte", "Cocina\r\nBcc: x@y.test", 2, "Cualquier duda, avisame.\n<b>gracias</b>",
		Attachment{FileName: "Cotizacion-Cocina-Q2-listado.pdf", ContentType: "application/pdf", Data: pdf})
	if err := msg.Validate(); err != nil {
		t.Fatalf("validate: %v", err)
	}
	if err := sender.Send(context.Background(), msg); err != nil {
		t.Fatalf("send: %v", err)
	}
	srv.mu.Lock()
	data := srv.data
	srv.mu.Unlock()
	parsed, err := netmail.ReadMessage(strings.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	mediaType, params, err := mime.ParseMediaType(parsed.Header.Get("Content-Type"))
	if err != nil || mediaType != "multipart/mixed" {
		t.Fatalf("top-level type %q err=%v", mediaType, err)
	}
	reader := multipart.NewReader(parsed.Body, params["boundary"])
	var gotPDF []byte
	var sawAlternative bool
	for {
		part, err := reader.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		ct := part.Header.Get("Content-Type")
		if strings.HasPrefix(ct, "multipart/alternative") {
			sawAlternative = true
			continue
		}
		if strings.HasPrefix(ct, "application/pdf") {
			raw, _ := io.ReadAll(part)
			gotPDF, err = base64.StdEncoding.DecodeString(strings.ReplaceAll(string(raw), "\r\n", ""))
			if err != nil {
				t.Fatal(err)
			}
		}
	}
	if !sawAlternative || !bytes.Equal(gotPDF, pdf) {
		t.Fatalf("attachment must arrive byte-identical (alt=%t, len=%d want %d)", sawAlternative, len(gotPDF), len(pdf))
	}
	if strings.Contains(msg.Subject, "\n") || !strings.Contains(msg.HTML, "&lt;b&gt;gracias&lt;/b&gt;") {
		t.Fatalf("subject must be one line and the note escaped: %q", msg.Subject)
	}
}

func TestValidateRejectsBadAttachments(t *testing.T) {
	base := Message{To: "a@b.test", Subject: "s", Text: "t"}
	for name, a := range map[string]Attachment{
		"type":  {FileName: "x.exe", ContentType: "application/x-msdownload", Data: []byte("x")},
		"name":  {FileName: "../x.pdf", ContentType: "application/pdf", Data: []byte("x")},
		"empty": {FileName: "x.pdf", ContentType: "application/pdf"},
		"big":   {FileName: "x.pdf", ContentType: "application/pdf", Data: make([]byte, MaxAttachmentBytes+1)},
	} {
		m := base
		m.Attachments = []Attachment{a}
		if m.Validate() == nil {
			t.Fatalf("%s attachment must be refused", name)
		}
	}
}

// A sender without a domain has to stop the boot, not the first email.
func TestSMTPSenderRefusesAnInvalidFrom(t *testing.T) {
	for from, valid := range map[string]bool{
		"Granete <no-reply>": false, "no-reply": false, "Granete <>": false, "Granete <@granete.test>": false, "Granete <a@b.test": false,
		"no-reply@granete.test": true, " no-reply@granete.test ": true, "Muebles José, S.A. <no-reply@granete.test>": true, "Granete < no-reply@granete.test > ": true,
	} {
		_, err := NewSMTPSender(SMTPConfig{Host: "h", Port: 25, From: from, TLS: TLSNone})
		if (err == nil) != valid {
			t.Errorf("From %q: %v", from, err)
		}
	}
}
