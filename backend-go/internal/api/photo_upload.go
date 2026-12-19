package api

// Contrato (#1831): escritura del archivo de una foto subida por multipart
// (obra o garantía). Devuelve el nombre emitido por el servidor, que el
// handler guarda en media_file. Consumido por photos.go y warranties.go.

import (
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/tiagofur/muebles-backend/internal/storage"
)

// saveMultipartPhoto parses a multipart photo upload (field "file"), checks
// the image type and writes it under the caller's organization directory
// (ADR-0004 partitioned layout). It responds on failure and returns ok=false.
func (s *Server) saveMultipartPhoto(w http.ResponseWriter, r *http.Request) (filename string, ok bool) {
	if strings.TrimSpace(s.MediaDir) == "" {
		respondWithError(w, http.StatusServiceUnavailable, "almacenamiento de medios no configurado")
		return "", false
	}
	orgDir := filepath.Join(s.MediaDir, storage.OrgFromCtx(r.Context()))
	if err := os.MkdirAll(orgDir, 0o750); err != nil {
		respondWithInternalError(w, err, "media mkdir")
		return "", false
	}

	extendUploadDeadline(w, maxMediaBytes+512)
	r.Body = http.MaxBytesReader(w, r.Body, maxMediaBytes+512)
	if err := r.ParseMultipartForm(maxMediaBytes); err != nil {
		respondMultipartParseError(w, err, "archivo demasiado grande (máx 3 MB)")
		return "", false
	}
	file, header, err := r.FormFile("file")
	if err != nil {
		respondWithError(w, http.StatusBadRequest, "falta el archivo (campo file)")
		return "", false
	}
	defer file.Close()

	buf := make([]byte, 512)
	n, _ := io.ReadFull(file, buf)
	ext, known := allowedMediaTypes[http.DetectContentType(buf[:n])]
	if !known {
		name := strings.ToLower(header.Filename)
		switch {
		case strings.HasSuffix(name, ".jpg"), strings.HasSuffix(name, ".jpeg"):
			ext, known = ".jpg", true
		case strings.HasSuffix(name, ".png"):
			ext, known = ".png", true
		case strings.HasSuffix(name, ".webp"):
			ext, known = ".webp", true
		}
	}
	if !known {
		respondWithError(w, http.StatusBadRequest, "formato no permitido (jpg, png o webp)")
		return "", false
	}

	id, err := randomHex(16)
	if err != nil {
		respondWithInternalError(w, err, "media id")
		return "", false
	}
	filename = id + ext
	destPath := filepath.Join(orgDir, filename)
	if !strings.HasPrefix(filepath.Clean(destPath), filepath.Clean(s.MediaDir)+string(os.PathSeparator)) {
		respondWithError(w, http.StatusBadRequest, "ruta inválida")
		return "", false
	}
	out, err := os.OpenFile(destPath, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0o640)
	if err != nil {
		respondWithInternalError(w, err, "media write")
		return "", false
	}
	defer out.Close()
	if _, err := out.Write(buf[:n]); err != nil {
		respondWithInternalError(w, err, "media write")
		return "", false
	}
	if _, err := io.Copy(out, file); err != nil {
		respondWithInternalError(w, err, "media write")
		return "", false
	}
	return filename, true
}
