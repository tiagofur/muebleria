package pilotreadiness

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

// #1831 A8 over the real router, real PostgreSQL and the real media
// directory: a JSON photo can never adopt another resource's file, and
// deleting a photo removes only the file the server stored for it — after
// the request transaction commits.

func (f *fixture) uploadProjectPhoto(t *testing.T, token, projectID string) (photoID, url string) {
	t.Helper()
	id, u, err := f.uploadProjectPhotoErr(token, projectID)
	if err != nil {
		t.Fatal(err)
	}
	return id, u
}

// uploadProjectPhotoErr is the multipart photo upload, usable from setup.
func (f *fixture) uploadProjectPhotoErr(token, projectID string) (photoID, url string, err error) {
	png := append([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}, make([]byte, 56)...)
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	_ = mw.WriteField("stage", "installed")
	part, err := mw.CreateFormFile("file", "obra.png")
	if err != nil {
		return "", "", err
	}
	if _, err := part.Write(png); err != nil {
		return "", "", err
	}
	if err := mw.Close(); err != nil {
		return "", "", err
	}
	req, err := http.NewRequest(http.MethodPost, f.base+"/api/projects/"+projectID+"/photos", &buf)
	if err != nil {
		return "", "", err
	}
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", "", err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusCreated {
		return "", "", fmt.Errorf("multipart photo upload: %d %s", resp.StatusCode, truncate(raw))
	}
	var out struct {
		ID  string `json:"id"`
		URL string `json:"url"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return "", "", err
	}
	return out.ID, out.URL, nil
}

func TestPilotReadiness_PhotoDeletionTouchesOnlyItsOwnFile(t *testing.T) {
	admin := fx.a.admin.token
	project := fx.a.project.id

	// A file that belongs to another resource (a catalog image).
	victim, victimURL, err := fx.uploadMediaTok(admin)
	if err != nil {
		t.Fatal(err)
	}
	victimPath := filepath.Join(fx.mediaDir, fx.a.id, victim)
	if _, err := os.Stat(victimPath); err != nil {
		t.Fatalf("catalog file must exist on disk: %v", err)
	}

	// JSON mode cannot attach it (nor any non-https URL).
	for _, url := range []string{victimURL, "/api/media/" + victim, "http://cdn.example.com/x.jpg"} {
		status, raw := fx.do(t, http.MethodPost, "/api/projects/"+project+"/photos", admin, map[string]any{"url": url, "stage": "installed"})
		if status != http.StatusBadRequest {
			t.Fatalf("JSON photo with url %q: want 400, got %d %s", url, status, truncate(raw))
		}
	}
	// An external https image is still accepted and owns no file.
	var external struct {
		ID string `json:"id"`
	}
	fx.decode(t, http.MethodPost, "/api/projects/"+project+"/photos", admin, map[string]any{"url": "https://cdn.example.com/obra.jpg"}, http.StatusCreated, &external)
	fx.want(t, http.MethodDelete, fmt.Sprintf("/api/projects/%s/photos/%s", project, external.ID), admin, nil, http.StatusOK)

	// An uploaded photo owns exactly its own file.
	photoID, photoURL := fx.uploadProjectPhoto(t, admin, project)
	ownPath := filepath.Join(fx.mediaDir, fx.a.id, filepath.Base(photoURL))
	if _, err := os.Stat(ownPath); err != nil {
		t.Fatalf("uploaded photo file must exist: %v", err)
	}
	// Another project's path cannot reach it.
	if status, _ := fx.do(t, http.MethodDelete, "/api/projects/00000000-0000-4000-8000-000000000000/photos/"+photoID, admin, nil); status != http.StatusNotFound {
		t.Fatalf("delete through a foreign project path: want 404, got %d", status)
	}
	fx.want(t, http.MethodDelete, fmt.Sprintf("/api/projects/%s/photos/%s", project, photoID), admin, nil, http.StatusOK)

	if _, err := os.Stat(ownPath); !os.IsNotExist(err) {
		t.Fatalf("the photo's own file must be removed after commit: %v", err)
	}
	if _, err := os.Stat(victimPath); err != nil {
		t.Fatalf("another resource's file must survive every photo operation: %v", err)
	}
}
