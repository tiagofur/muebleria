package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/tiagofur/muebles-backend/internal/domain"
)

// ListProjectPhotos returns all photos attached to a project ordered by created_at DESC.
func (s *PostgresStore) ListProjectPhotos(ctx context.Context, projectID string) ([]domain.ProjectPhoto, error) {
	rows, err := s.db(ctx).Query(ctx, `
		SELECT id, project_id, stage, url, thumbnail_url, caption, is_showcase, created_by, created_at, updated_at
		FROM project_photos
		WHERE project_id = $1 AND organization_id = $2
		ORDER BY created_at DESC;
	`, projectID, OrgFromCtx(ctx))
	if err != nil {
		return nil, fmt.Errorf("list project photos: %w", err)
	}
	defer rows.Close()

	var photos []domain.ProjectPhoto
	for rows.Next() {
		var p domain.ProjectPhoto
		var thumbURL, caption, createdBy sql.NullString
		if err := rows.Scan(
			&p.ID,
			&p.ProjectID,
			&p.Stage,
			&p.URL,
			&thumbURL,
			&caption,
			&p.IsShowcase,
			&createdBy,
			&p.CreatedAt,
			&p.UpdatedAt,
		); err != nil {
			return nil, fmt.Errorf("scan project photo: %w", err)
		}
		if thumbURL.Valid {
			p.ThumbnailURL = thumbURL.String
		}
		if caption.Valid {
			p.Caption = caption.String
		}
		if createdBy.Valid {
			p.CreatedBy = createdBy.String
		}
		photos = append(photos, p)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate project photos: %w", err)
	}
	if photos == nil {
		photos = []domain.ProjectPhoto{}
	}
	return photos, nil
}

// GetProjectPhotoByID returns a single photo by its ID.
func (s *PostgresStore) GetProjectPhotoByID(ctx context.Context, photoID string) (*domain.ProjectPhoto, error) {
	var p domain.ProjectPhoto
	var thumbURL, caption, createdBy sql.NullString
	err := s.db(ctx).QueryRow(ctx, `
		SELECT id, project_id, stage, url, thumbnail_url, caption, is_showcase, created_by, created_at, updated_at
		FROM project_photos
		WHERE id = $1 AND organization_id = $2;
	`, photoID, OrgFromCtx(ctx)).Scan(
		&p.ID,
		&p.ProjectID,
		&p.Stage,
		&p.URL,
		&thumbURL,
		&caption,
		&p.IsShowcase,
		&createdBy,
		&p.CreatedAt,
		&p.UpdatedAt,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, sql.ErrNoRows
		}
		return nil, fmt.Errorf("get project photo by id: %w", err)
	}

	if thumbURL.Valid {
		p.ThumbnailURL = thumbURL.String
	}
	if caption.Valid {
		p.Caption = caption.String
	}
	if createdBy.Valid {
		p.CreatedBy = createdBy.String
	}
	return &p, nil
}

// CreateProjectPhoto inserts a new photo record into the database.
func (s *PostgresStore) CreateProjectPhoto(ctx context.Context, photo *domain.ProjectPhoto) error {
	var createdByParam *string
	if photo.CreatedBy != "" {
		createdByParam = &photo.CreatedBy
	}
	var thumbParam *string
	if photo.ThumbnailURL != "" {
		thumbParam = &photo.ThumbnailURL
	}
	var captionParam *string
	if photo.Caption != "" {
		captionParam = &photo.Caption
	}

	var mediaParam *string
	if photo.MediaFile != "" {
		mediaParam = &photo.MediaFile
	}

	err := s.db(ctx).QueryRow(ctx, `
		INSERT INTO project_photos (project_id, stage, url, thumbnail_url, caption, is_showcase, created_by, organization_id, media_file)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
		RETURNING id, created_at, updated_at;
	`, photo.ProjectID, string(photo.Stage), photo.URL, thumbParam, captionParam, photo.IsShowcase, createdByParam, OrgFromCtx(ctx), mediaParam).Scan(
		&photo.ID,
		&photo.CreatedAt,
		&photo.UpdatedAt,
	)
	if err != nil {
		return fmt.Errorf("create project photo: %w", err)
	}
	return nil
}

// UpdateProjectPhoto updates caption, showcase flag, stage and updated_at of a
// photo of exactly projectID (#1831: a photo id never reaches another project).
func (s *PostgresStore) UpdateProjectPhoto(ctx context.Context, projectID, photoID string, caption string, isShowcase bool, stage domain.ProjectPhotoStage) (*domain.ProjectPhoto, error) {
	var p domain.ProjectPhoto
	var thumbURL, captionNull, createdBy sql.NullString
	now := time.Now()

	err := s.db(ctx).QueryRow(ctx, `
		UPDATE project_photos
		SET caption = $1, is_showcase = $2, stage = $3, updated_at = $4
		WHERE id = $5 AND organization_id = $6 AND project_id = $7
		RETURNING id, project_id, stage, url, thumbnail_url, caption, is_showcase, created_by, created_at, updated_at;
	`, caption, isShowcase, string(stage), now, photoID, OrgFromCtx(ctx), projectID).Scan(
		&p.ID,
		&p.ProjectID,
		&p.Stage,
		&p.URL,
		&thumbURL,
		&captionNull,
		&p.IsShowcase,
		&createdBy,
		&p.CreatedAt,
		&p.UpdatedAt,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, sql.ErrNoRows
		}
		return nil, fmt.Errorf("update project photo: %w", err)
	}
	if thumbURL.Valid {
		p.ThumbnailURL = thumbURL.String
	}
	if captionNull.Valid {
		p.Caption = captionNull.String
	}
	if createdBy.Valid {
		p.CreatedBy = createdBy.String
	}
	return &p, nil
}

// DeleteProjectPhoto removes a photo of exactly projectID and returns its
// server-issued media file ("" for external or pre-#1831 rows). The caller
// removes that file after commit; it never derives a path from url.
func (s *PostgresStore) DeleteProjectPhoto(ctx context.Context, projectID, photoID string) (string, error) {
	var mediaFile *string
	err := s.db(ctx).QueryRow(ctx, `
		DELETE FROM project_photos
		WHERE id = $1 AND organization_id = $2 AND project_id = $3
		RETURNING media_file;
	`, photoID, OrgFromCtx(ctx), projectID).Scan(&mediaFile)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", sql.ErrNoRows
		}
		return "", fmt.Errorf("delete project photo: %w", err)
	}
	if mediaFile == nil {
		return "", nil
	}
	return *mediaFile, nil
}

// ListShowcasePhotos returns photos marked as showcase or installed across projects.
func (s *PostgresStore) ListShowcasePhotos(ctx context.Context, onlyShowcase bool) ([]domain.ShowcasePhotoItem, error) {
	query := `
		SELECT 
			pp.id, pp.project_id, COALESCE(p.name, ''), COALESCE(c.name, ''),
			pp.stage, pp.url, pp.thumbnail_url, pp.caption, pp.is_showcase, pp.created_at,
			COALESCE(p.owner_user_id::text, '')
		FROM project_photos pp
		LEFT JOIN projects p ON p.id = pp.project_id
		LEFT JOIN customers c ON c.id = p.customer_id
	`
	if onlyShowcase {
		query += ` WHERE pp.is_showcase = true AND pp.organization_id = $1 `
	} else {
		query += ` WHERE (pp.is_showcase = true OR pp.stage = 'installed') AND pp.organization_id = $1 `
	}
	query += ` ORDER BY pp.is_showcase DESC, pp.created_at DESC;`

	rows, err := s.db(ctx).Query(ctx, query, OrgFromCtx(ctx))
	if err != nil {
		return nil, fmt.Errorf("list showcase photos: %w", err)
	}
	defer rows.Close()

	var items []domain.ShowcasePhotoItem
	for rows.Next() {
		var it domain.ShowcasePhotoItem
		var thumbURL, caption, custName sql.NullString
		if err := rows.Scan(
			&it.ID,
			&it.ProjectID,
			&it.ProjectName,
			&custName,
			&it.Stage,
			&it.URL,
			&thumbURL,
			&caption,
			&it.IsShowcase,
			&it.CreatedAt,
			&it.OwnerUserID,
		); err != nil {
			return nil, fmt.Errorf("scan showcase photo: %w", err)
		}
		if custName.Valid {
			it.CustomerName = custName.String
		}
		if thumbURL.Valid {
			it.ThumbnailURL = thumbURL.String
		}
		if caption.Valid {
			it.Caption = caption.String
		}
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate showcase photos: %w", err)
	}
	if items == nil {
		items = []domain.ShowcasePhotoItem{}
	}
	return items, nil
}
