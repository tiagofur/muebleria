package api

import (
	"bytes"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

// #1835 A13: an upload sized for the slowest honest link fits its deadline.
func TestBodyDeadlineFor_CoversLargeUploadsAtSlowLinks(t *testing.T) {
	cases := []struct {
		name     string
		bytes    int64
		bytesSec int64
	}{
		{"50 MB at 1 MB/s", 50 << 20, 1 << 20},
		{"256 MB .skp at 1 MB/s", 256 << 20, 1 << 20},
		{"3 MB photo at 128 KiB/s", 3 << 20, 128 << 10},
	}
	for _, c := range cases {
		need := time.Duration(c.bytes/c.bytesSec) * time.Second
		if got := bodyDeadlineFor(c.bytes); got <= need {
			t.Errorf("%s: deadline %s does not cover the %s transfer", c.name, got, need)
		}
	}
	if got := bodyDeadlineFor(0); got != bodyDeadlineFloorMin {
		t.Errorf("empty body deadline = %s, want floor %s", got, bodyDeadlineFloorMin)
	}
	if got := bodyDeadlineFor(1 << 40); got != bodyDeadlineCeiling {
		t.Errorf("huge body deadline = %s, want ceiling %s", got, bodyDeadlineCeiling)
	}
}

// slowMultipart streams a multipart body of size bytes in chunks, pausing
// between them, so the whole upload outlasts the server's ReadTimeout.
func slowMultipart(t *testing.T, size int, chunks int, pause time.Duration) (io.Reader, string) {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	part, err := mw.CreateFormFile("file", "model.skp")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write(bytes.Repeat([]byte("x"), size)); err != nil {
		t.Fatal(err)
	}
	if err := mw.Close(); err != nil {
		t.Fatal(err)
	}
	body := buf.Bytes()
	pr, pw := io.Pipe()
	go func() {
		step := len(body)/chunks + 1
		for i := 0; i < len(body); i += step {
			end := i + step
			if end > len(body) {
				end = len(body)
			}
			if _, err := pw.Write(body[i:end]); err != nil {
				return
			}
			time.Sleep(pause)
		}
		pw.Close()
	}()
	return pr, mw.FormDataContentType()
}

func uploadHandler(extend bool) http.Handler {
	const maxBytes = 8 << 20
	return RequestIDMiddleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if extend {
			extendUploadDeadline(w, maxBytes)
		}
		r.Body = http.MaxBytesReader(w, r.Body, maxBytes)
		if err := r.ParseMultipartForm(1 << 20); err != nil {
			respondMultipartParseError(w, err, "archivo demasiado grande")
			return
		}
		w.WriteHeader(http.StatusCreated)
	}))
}

func postSlow(t *testing.T, handler http.Handler, size int) int {
	t.Helper()
	srv := httptest.NewUnstartedServer(handler)
	srv.Config.ReadTimeout = 300 * time.Millisecond
	srv.Start()
	defer srv.Close()

	body, contentType := slowMultipart(t, size, 8, 150*time.Millisecond)
	req, err := http.NewRequest(http.MethodPost, srv.URL, body)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", contentType)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return 0
	}
	defer resp.Body.Close()
	return resp.StatusCode
}

// The upload takes ~1.2 s against a 300 ms ReadTimeout. Extended through the
// request-ID wrapper (ResponseController must unwrap it), it completes.
func TestExtendUploadDeadline_SlowUploadCompletes(t *testing.T) {
	if got := postSlow(t, uploadHandler(true), 2<<20); got != http.StatusCreated {
		t.Fatalf("slow upload status = %d, want 201", got)
	}
}

// Without the extension the same upload is cut by ReadTimeout, and the
// answer is never the misleading 413 "archivo demasiado grande".
func TestSlowUploadWithoutExtension_IsNot413(t *testing.T) {
	got := postSlow(t, uploadHandler(false), 2<<20)
	if got == http.StatusCreated || got == http.StatusRequestEntityTooLarge {
		t.Fatalf("unextended slow upload status = %d, want a timeout (408) or a cut connection", got)
	}
}

func TestRespondMultipartParseError_MapsCause(t *testing.T) {
	cases := []struct {
		err  error
		want int
	}{
		{&http.MaxBytesError{Limit: 10}, http.StatusRequestEntityTooLarge},
		{fmt.Errorf("multipart: %w", timeoutErr{}), http.StatusRequestTimeout},
		{io.ErrUnexpectedEOF, http.StatusBadRequest},
	}
	for _, c := range cases {
		rec := httptest.NewRecorder()
		respondMultipartParseError(rec, c.err, "demasiado grande")
		if rec.Code != c.want {
			t.Errorf("%v → %d, want %d", c.err, rec.Code, c.want)
		}
	}
}

type timeoutErr struct{}

func (timeoutErr) Error() string   { return "i/o timeout" }
func (timeoutErr) Timeout() bool   { return true }
func (timeoutErr) Temporary() bool { return true }
