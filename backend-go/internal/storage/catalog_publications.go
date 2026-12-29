package storage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Contrato: publicaciones del catálogo de la fábrica (#454). Only the factory
// that owns them reads them here.

var (
	ErrCatalogPublicationNotFound      = errors.New("catalog publication not found")
	ErrCatalogPublicationDraftExists   = errors.New("the factory already has a catalog draft")
	ErrCatalogPublicationCursorInvalid = errors.New("invalid catalog publication cursor")
)

type CatalogPublicationQuery struct {
	Status domain.CatalogPublicationStatus
	Cursor string
	Limit  int
}

// CatalogPublicationPage is one page, newest first.
type CatalogPublicationPage struct {
	Items      []domain.CatalogPublication
	NextCursor string
}

const catalogPublicationSelect = `
	SELECT id, organization_id, status, COALESCE(version, 0), revision, notes, product_ids::text[],
		COALESCE(content_fingerprint, ''), COALESCE(source_fingerprint, ''), COALESCE(retire_reason, ''),
		created_at, updated_at, published_at, retired_at
	FROM catalog_publications`

func scanCatalogPublication(row pgx.Row) (*domain.CatalogPublication, error) {
	var out domain.CatalogPublication
	err := row.Scan(&out.ID, &out.OrganizationID, &out.Status, &out.Version, &out.Revision, &out.Notes, &out.ProductIDs,
		&out.ContentFingerprint, &out.SourceFingerprint, &out.RetireReason,
		&out.CreatedAt, &out.UpdatedAt, &out.PublishedAt, &out.RetiredAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrCatalogPublicationNotFound
	}
	if err != nil {
		return nil, err
	}
	return &out, nil
}

func (s *PostgresStore) GetCatalogPublication(ctx context.Context, id string) (*domain.CatalogPublication, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.CatalogPublication, error) {
		return scanCatalogPublication(s.db(ctx).QueryRow(ctx, catalogPublicationSelect+
			` WHERE id = $1 AND organization_id = $2`, id, OrgFromCtx(ctx)))
	})
}

// PreviousCatalogPublication is what a publication is compared with: the last
// one offered for a draft (beforeVersion 0), the number before for the others.
func (s *PostgresStore) PreviousCatalogPublication(ctx context.Context, beforeVersion int64) (*domain.CatalogPublication, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.CatalogPublication, error) {
		return scanCatalogPublication(s.db(ctx).QueryRow(ctx, catalogPublicationSelect+`
			WHERE organization_id = $1
			  AND CASE WHEN $2::bigint = 0 THEN status = 'published' ELSE version < $2 END
			ORDER BY version DESC LIMIT 1`, OrgFromCtx(ctx), beforeVersion))
	})
}

func (s *PostgresStore) ListCatalogPublications(ctx context.Context, q CatalogPublicationQuery) (*CatalogPublicationPage, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*CatalogPublicationPage, error) {
		where, args := []string{"organization_id = $1"}, []any{OrgFromCtx(ctx)}
		arg := func(value any) string {
			args = append(args, value)
			return fmt.Sprintf("$%d", len(args))
		}
		if q.Status != "" {
			where = append(where, "status = "+arg(string(q.Status)))
		}
		if q.Cursor != "" {
			at, id, err := decodeAuditCursor(q.Cursor)
			if err != nil {
				return nil, ErrCatalogPublicationCursorInvalid
			}
			where = append(where, "(created_at, id) < ("+arg(at)+", "+arg(id)+"::uuid)")
		}
		rows, err := s.db(ctx).Query(ctx, catalogPublicationSelect+` WHERE `+strings.Join(where, " AND ")+
			` ORDER BY created_at DESC, id DESC LIMIT `+arg(q.Limit+1), args...)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		page := &CatalogPublicationPage{Items: []domain.CatalogPublication{}}
		for rows.Next() {
			item, err := scanCatalogPublication(rows)
			if err != nil {
				return nil, err
			}
			page.Items = append(page.Items, *item)
		}
		if err := rows.Err(); err != nil {
			return nil, err
		}
		if len(page.Items) > q.Limit {
			page.Items = page.Items[:q.Limit]
			last := page.Items[q.Limit-1]
			page.NextCursor = encodeAuditCursor(last.CreatedAt, last.ID)
		}
		return page, nil
	})
}

// GetCatalogPublicationContent reads what a publication froze.
func (s *PostgresStore) GetCatalogPublicationContent(ctx context.Context, id string) (*domain.CatalogPublicationContent, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.CatalogPublicationContent, error) {
		out := domain.CatalogPublicationContent{Items: []domain.CatalogPublicationItem{}}
		var manifest []byte
		err := s.db(ctx).QueryRow(ctx, `SELECT manifest FROM catalog_publications
			WHERE id = $1 AND organization_id = $2 AND status <> 'draft'`, id, OrgFromCtx(ctx)).Scan(&manifest)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrCatalogPublicationNotFound
		}
		if err != nil {
			return nil, err
		}
		if err := json.Unmarshal(manifest, &out.Manifest); err != nil {
			return nil, fmt.Errorf("catalog publication manifest: %w", err)
		}
		rows, err := s.db(ctx).Query(ctx, `SELECT product, checksum, source_version, source_fingerprint, COALESCE(recipe_fingerprint, '')
			FROM catalog_publication_items WHERE publication_id = $1 AND organization_id = $2 ORDER BY position`, id, OrgFromCtx(ctx))
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		for rows.Next() {
			var item domain.CatalogPublicationItem
			var product []byte
			if err := rows.Scan(&product, &item.Checksum, &item.SourceVersion, &item.SourceFingerprint, &item.RecipeFingerprint); err != nil {
				return nil, err
			}
			if err := json.Unmarshal(product, &item.Product); err != nil {
				return nil, fmt.Errorf("catalog publication product: %w", err)
			}
			out.Items = append(out.Items, item)
		}
		return &out, rows.Err()
	})
}

func (s *PostgresStore) CreateCatalogPublicationDraft(ctx context.Context, productIDs []string, notes string) (*domain.CatalogPublication, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.CatalogPublication, error) {
		var id string
		err := s.db(ctx).QueryRow(ctx, `
			INSERT INTO catalog_publications (organization_id, notes, product_ids) VALUES ($1, $2, $3::uuid[])
			ON CONFLICT (organization_id) WHERE status = 'draft' DO NOTHING
			RETURNING id`, OrgFromCtx(ctx), notes, productIDs).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) || isSerializationFailure(err) {
			return nil, ErrCatalogPublicationDraftExists
		}
		if err != nil {
			return nil, err
		}
		return s.GetCatalogPublication(ctx, id)
	})
}

func (s *PostgresStore) UpdateCatalogPublicationDraft(ctx context.Context, id string, productIDs []string, notes string, expectedRevision int64) (*domain.CatalogPublication, error) {
	return s.changeCatalogPublication(ctx, id, `
		UPDATE catalog_publications SET product_ids = $4::uuid[], notes = $5, revision = revision + 1
		 WHERE id = $1 AND organization_id = $2 AND revision = $3 AND status = 'draft'`, expectedRevision, productIDs, notes)
}

// PublishCatalogPublication freezes the content and numbers the publication.
// The database refuses it whole if any part does not fit.
func (s *PostgresStore) PublishCatalogPublication(ctx context.Context, id string, content domain.CatalogPublicationContent, expectedRevision int64) (*domain.CatalogPublication, error) {
	manifest, err := json.Marshal(content.Manifest)
	if err != nil {
		return nil, err
	}
	contentFingerprint, err := content.ContentFingerprint()
	if err != nil {
		return nil, err
	}
	sourceFingerprint, err := content.SourceFingerprint()
	if err != nil {
		return nil, err
	}
	products := make([][]byte, len(content.Items))
	for i, item := range content.Items {
		if products[i], err = json.Marshal(item.Product); err != nil {
			return nil, err
		}
	}
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.CatalogPublication, error) {
		// The draft is locked first, so a second publication of it stops here.
		var locked string
		err := s.db(ctx).QueryRow(ctx, `SELECT id FROM catalog_publications
			WHERE id = $1 AND organization_id = $2 AND revision = $3 AND status = 'draft' FOR UPDATE`,
			id, OrgFromCtx(ctx), expectedRevision).Scan(&locked)
		if errors.Is(err, pgx.ErrNoRows) || isSerializationFailure(err) {
			return nil, ErrVersionConflict
		}
		if err != nil {
			return nil, err
		}
		batch := &pgx.Batch{}
		for i, item := range content.Items {
			batch.Queue(`INSERT INTO catalog_publication_items
				(organization_id, publication_id, position, product_id, product, checksum, source_version, source_fingerprint, recipe_fingerprint)
				VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9)`,
				OrgFromCtx(ctx), id, i, item.Product.ProductID, products[i], item.Checksum, item.SourceVersion, item.SourceFingerprint, item.RecipeFingerprint)
		}
		if err := transactionFromContext(ctx).SendBatch(ctx, batch).Close(); err != nil {
			return nil, fmt.Errorf("freeze catalog products: %w", err)
		}
		return s.changeCatalogPublication(ctx, id, `
			UPDATE catalog_publications
			   SET status = 'published', manifest = $4::jsonb, content_fingerprint = $5, source_fingerprint = $6, revision = revision + 1
			 WHERE id = $1 AND organization_id = $2 AND revision = $3 AND status = 'draft'`,
			expectedRevision, manifest, contentFingerprint, sourceFingerprint)
	})
}

func (s *PostgresStore) RetireCatalogPublication(ctx context.Context, id, reason string, expectedRevision int64) (*domain.CatalogPublication, error) {
	return s.changeCatalogPublication(ctx, id, `
		UPDATE catalog_publications SET status = 'retired', retire_reason = $4, revision = revision + 1
		 WHERE id = $1 AND organization_id = $2 AND revision = $3 AND status = 'published'`, expectedRevision, reason)
}

func (s *PostgresStore) changeCatalogPublication(ctx context.Context, id, update string, expectedRevision int64, values ...any) (*domain.CatalogPublication, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.CatalogPublication, error) {
		tag, err := s.db(ctx).Exec(ctx, update, append([]any{id, OrgFromCtx(ctx), expectedRevision}, values...)...)
		var conflict *pgconn.PgError
		if isSerializationFailure(err) || (errors.As(err, &conflict) && conflict.ConstraintName == "catalog_publications_number") {
			return nil, ErrVersionConflict
		}
		if err != nil {
			return nil, err
		}
		if tag.RowsAffected() == 0 {
			return nil, ErrVersionConflict
		}
		return s.GetCatalogPublication(ctx, id)
	})
}

// isSerializationFailure: another command changed the row after this
// transaction took its view of the catalog.
func isSerializationFailure(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "40001"
}
