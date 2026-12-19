package storage_test

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #1831 A8 — a photo row only ever points at its own server-issued file
// (media_file); url is display data and never drives deletion.

const (
	ownedPhotoFile    = "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1.jpg"
	warrantyPhotoFile = "b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2.png"
	victimFile        = "c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3.png" // e.g. a catalog image
	photoTicketID     = "70000000-0000-4000-8000-000000001831"
)

func TestPhotoMedia_ProjectTreeReturnsOnlyOwnedFiles(t *testing.T) {
	fx := setupRequoteFixture(t)
	withdrawAcceptedQuoteForDelete(t, fx.admin, fx.projectID)
	ctx := context.Background()
	// A legacy/forged row whose url points at another resource's file, and
	// an uploaded row with its own media_file.
	if _, err := fx.admin.Exec(ctx, `INSERT INTO project_photos (project_id, stage, url, thumbnail_url, organization_id)
		VALUES ($1, 'installed', '/api/media/`+victimFile+`', '/api/media/`+victimFile+`', $2)`, fx.projectID, rlsOrgA); err != nil {
		t.Fatal(err)
	}
	if _, err := fx.admin.Exec(ctx, `INSERT INTO project_photos (project_id, stage, url, organization_id, media_file)
		VALUES ($1, 'installed', '/api/media/`+ownedPhotoFile+`', $2, $3)`, fx.projectID, rlsOrgA, ownedPhotoFile); err != nil {
		t.Fatal(err)
	}
	// A warranty photo of the project's ticket cascades with the project:
	// its own file is now returned for cleanup too.
	if _, err := fx.admin.Exec(ctx, `INSERT INTO warranty_tickets (id, ticket_number, project_id, title, organization_id)
		VALUES ($1, 'GAR-1831', $2, 'Bisagra', $3)`, photoTicketID, fx.projectID, rlsOrgA); err != nil {
		t.Fatal(err)
	}
	if _, err := fx.admin.Exec(ctx, `INSERT INTO warranty_ticket_photos (ticket_id, url, thumbnail_url, organization_id, media_file)
		VALUES ($1, '/api/media/`+warrantyPhotoFile+`', '/api/media/`+warrantyPhotoFile+`', $2, $3)`, photoTicketID, rlsOrgA, warrantyPhotoFile); err != nil {
		t.Fatal(err)
	}

	var got []string
	if err := fiTx(t, fx.store, fiActorA(), func(txCtx context.Context) error {
		return fx.store.DeleteProjectWithMediaCleanup(txCtx, fx.projectID, func(_ context.Context, files []storage.ProjectMediaFile) {
			for _, f := range files {
				got = append(got, f.MediaURL)
			}
		})
	}); err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(got, ",")
	if strings.Contains(joined, victimFile) {
		t.Fatalf("project delete must never reference a file it does not own: %v", got)
	}
	if !strings.Contains(joined, "/api/media/"+ownedPhotoFile) || !strings.Contains(joined, "/api/media/"+warrantyPhotoFile) || len(got) != 2 {
		t.Fatalf("project delete must reference exactly the owned photo files, got %v", got)
	}
}

func TestPhotoMedia_DeletePhotoIsScopedToProjectAndReturnsOwnFile(t *testing.T) {
	fx := setupRequoteFixture(t)
	var photo domain.ProjectPhoto
	if err := fiTx(t, fx.store, fiActorA(), func(txCtx context.Context) error {
		photo = domain.ProjectPhoto{ProjectID: fx.projectID, Stage: domain.ProjectPhotoStageSurvey, URL: "/api/media/" + ownedPhotoFile, MediaFile: ownedPhotoFile}
		return fx.store.CreateProjectPhoto(txCtx, &photo)
	}); err != nil {
		t.Fatal(err)
	}
	// Wrong project in the path: nothing deleted.
	err := fiTx(t, fx.store, fiActorA(), func(txCtx context.Context) error {
		_, err := fx.store.DeleteProjectPhoto(txCtx, "11111111-1111-4111-8111-111111111111", photo.ID)
		return err
	})
	if !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("delete through another project: want ErrNoRows, got %v", err)
	}
	var mediaFile string
	if err := fiTx(t, fx.store, fiActorA(), func(txCtx context.Context) error {
		var err error
		mediaFile, err = fx.store.DeleteProjectPhoto(txCtx, fx.projectID, photo.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if mediaFile != ownedPhotoFile {
		t.Fatalf("delete must return the photo's own media_file, got %q", mediaFile)
	}

	// An external (JSON) photo has no file to clean up.
	var external domain.ProjectPhoto
	if err := fiTx(t, fx.store, fiActorA(), func(txCtx context.Context) error {
		external = domain.ProjectPhoto{ProjectID: fx.projectID, Stage: domain.ProjectPhotoStageSurvey, URL: "https://cdn.example.com/a.jpg"}
		if err := fx.store.CreateProjectPhoto(txCtx, &external); err != nil {
			return err
		}
		mediaFile, err = fx.store.DeleteProjectPhoto(txCtx, fx.projectID, external.ID)
		return err
	}); err != nil || mediaFile != "" {
		t.Fatalf("external photo: media=%q err=%v", mediaFile, err)
	}
}

func TestPhotoMedia_CheckRejectsNonServerFileNames(t *testing.T) {
	fx := setupRequoteFixture(t)
	ctx := context.Background()
	for _, bad := range []string{"../etc/passwd", "a1a1.jpg", "A1A1A1A1A1A1A1A1A1A1A1A1A1A1A1A1.jpg", ownedPhotoFile + "/x", "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1.gif"} {
		_, err := fx.admin.Exec(ctx, `INSERT INTO project_photos (project_id, stage, url, organization_id, media_file) VALUES ($1, 'survey', 'x', $2, $3)`, fx.projectID, rlsOrgA, bad)
		if err == nil || !strings.Contains(err.Error(), "project_photos_media_file_format") {
			t.Errorf("media_file %q must violate the format CHECK, got %v", bad, err)
		}
	}
}

func TestWarrantyTickets_ListOwnerFilter(t *testing.T) {
	fx := setupRequoteFixture(t)
	ctx := context.Background()
	if _, err := fx.admin.Exec(ctx, `UPDATE projects SET owner_user_id = $1 WHERE id = $2`, rlsUserA, fx.projectID); err != nil {
		t.Fatal(err)
	}
	if _, err := fx.admin.Exec(ctx, `INSERT INTO warranty_tickets (id, ticket_number, project_id, title, organization_id)
		VALUES ($1, 'GAR-1831-L', $2, 'Bisagra', $3)`, photoTicketID, fx.projectID, rlsOrgA); err != nil {
		t.Fatal(err)
	}
	for owner, want := range map[string]int{"": 1, rlsUserA: 1, "99999999-9999-4999-8999-999999999999": 0} {
		var n int
		if err := fiTx(t, fx.store, fiActorA(), func(txCtx context.Context) error {
			list, err := fx.store.ListWarrantyTickets(txCtx, "", "", "", owner)
			n = len(list)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		if n != want {
			t.Errorf("owner %q: got %d tickets, want %d", owner, n, want)
		}
	}
}

func TestPhotoMediaMigrationDownAndReplay(t *testing.T) {
	fx := setupRequoteFixture(t)
	ctx := context.Background()
	down, err := os.ReadFile("../../db/migration/000204_photo_media_ownership.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := fx.admin.Exec(ctx, string(down)); err != nil {
		t.Fatalf("down 000204: %v", err)
	}
	var cols int
	if err := fx.admin.QueryRow(ctx, `SELECT count(*) FROM information_schema.columns WHERE column_name = 'media_file' AND table_name IN ('project_photos','warranty_ticket_photos')`).Scan(&cols); err != nil || cols != 0 {
		t.Fatalf("down must drop media_file: cols=%d err=%v", cols, err)
	}
	up, err := os.ReadFile("../../db/migration/000204_photo_media_ownership.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ { // replay is idempotent
		if _, err := fx.admin.Exec(ctx, string(up)); err != nil {
			t.Fatalf("replay up 000204 (#%d): %v", i+1, err)
		}
	}
	if err := fx.admin.QueryRow(ctx, `SELECT count(*) FROM information_schema.columns WHERE column_name = 'media_file' AND table_name IN ('project_photos','warranty_ticket_photos')`).Scan(&cols); err != nil || cols != 2 {
		t.Fatalf("up must restore media_file: cols=%d err=%v", cols, err)
	}
	var executable bool
	if err := fx.admin.QueryRow(ctx, `SELECT has_function_privilege('granete_app', 'delete_project_tree(uuid)', 'EXECUTE')`).Scan(&executable); err != nil || !executable {
		t.Fatalf("delete_project_tree must stay executable by the runtime role: %v %v", executable, err)
	}
}
