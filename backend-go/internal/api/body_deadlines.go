package api

import (
	"errors"
	"log/slog"
	"net"
	"net/http"
	"os"
	"time"
)

// The server's ReadTimeout/WriteTimeout (cmd/server) protect ordinary JSON
// requests from slow clients. A file upload or download is bounded by its
// byte limit instead: the handler widens the connection deadline to what
// that many bytes need at a slow but honest link, so a 50 MB .skp over a
// 1 MB/s uplink completes while slowloris stays bounded by the byte cap (#1835).
const (
	bodyDeadlineBase     = 30 * time.Second
	bodyDeadlineMinRate  = 128 << 10 // bytes per second
	bodyDeadlineCeiling  = 45 * time.Minute
	bodyDeadlineFloorMin = 60 * time.Second
)

// bodyDeadlineFor is the time allowed to move maxBytes at the minimum rate.
func bodyDeadlineFor(maxBytes int64) time.Duration {
	if maxBytes < 0 {
		maxBytes = 0
	}
	d := bodyDeadlineBase + time.Duration(maxBytes/bodyDeadlineMinRate)*time.Second
	if d < bodyDeadlineFloorMin {
		d = bodyDeadlineFloorMin
	}
	if d > bodyDeadlineCeiling {
		d = bodyDeadlineCeiling
	}
	return d
}

// extendUploadDeadline widens the read (and write, for the response that
// follows) deadline before a handler reads an upload of at most maxBytes.
func extendUploadDeadline(w http.ResponseWriter, maxBytes int64) {
	deadline := time.Now().Add(bodyDeadlineFor(maxBytes))
	rc := http.NewResponseController(w)
	if err := rc.SetReadDeadline(deadline); err != nil {
		slog.Warn("upload read deadline not extended", "error", err)
	}
	if err := rc.SetWriteDeadline(deadline); err != nil {
		slog.Warn("upload write deadline not extended", "error", err)
	}
}

// extendDownloadDeadline widens the write deadline before serving size bytes.
func extendDownloadDeadline(w http.ResponseWriter, size int64) {
	if err := http.NewResponseController(w).SetWriteDeadline(time.Now().Add(bodyDeadlineFor(size))); err != nil {
		slog.Warn("download write deadline not extended", "error", err)
	}
}

// respondMultipartParseError answers a failed ParseMultipartForm with what
// actually went wrong: only an exceeded byte limit is 413. A client that
// stalls past its deadline gets 408, and a malformed body 400 — neither is
// "archivo demasiado grande".
func respondMultipartParseError(w http.ResponseWriter, err error, tooLargeMessage string) {
	var maxErr *http.MaxBytesError
	if errors.As(err, &maxErr) {
		respondWithError(w, http.StatusRequestEntityTooLarge, tooLargeMessage)
		return
	}
	if isTimeoutError(err) {
		respondWithError(w, http.StatusRequestTimeout, "la subida tardó demasiado y se cortó; reintentá con una conexión más estable")
		return
	}
	respondWithError(w, http.StatusBadRequest, "no se pudo leer el archivo enviado")
}

func isTimeoutError(err error) bool {
	if errors.Is(err, os.ErrDeadlineExceeded) {
		return true
	}
	var netErr net.Error
	return errors.As(err, &netErr) && netErr.Timeout()
}
