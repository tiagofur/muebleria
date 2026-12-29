package storage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Contrato: suscripciones de las tiendas al catálogo de su fábrica (#454). The
// content comes from functions of the database that decide what a store reads.

var (
	ErrCatalogSubscriptionNotFound = errors.New("catalog subscription not found")
	ErrCatalogSubscriptionExists   = errors.New("the store already uses this catalog")
	// ErrCatalogVersionUnavailable is the only answer for a version that is not
	// offered, was retired or belongs to somebody else.
	ErrCatalogVersionUnavailable = errors.New("this catalog version is not offered")
)

// CatalogSubscriptionPage is one page, newest first.
type CatalogSubscriptionPage struct {
	Items      []domain.StoreCatalogSubscription
	NextCursor string
}

func (s *PostgresStore) ListCatalogSubscriptions(ctx context.Context, cursor string, limit int) (*CatalogSubscriptionPage, error) {
	where, args := "TRUE", []any{}
	if cursor != "" {
		at, id, err := decodeAuditCursor(cursor)
		if err != nil {
			return nil, ErrCatalogPublicationCursorInvalid
		}
		where, args = "(s.created_at, s.id) < ($1, $2::uuid)", []any{at, id}
	}
	return runInTenantTx(s, ctx, func(ctx context.Context) (*CatalogSubscriptionPage, error) {
		items, err := s.catalogSubscriptions(ctx, fmt.Sprintf("%s ORDER BY s.created_at DESC, s.id DESC LIMIT %d", where, limit+1), args...)
		if err != nil {
			return nil, err
		}
		page := &CatalogSubscriptionPage{Items: items}
		if len(items) > limit {
			page.Items = items[:limit]
			page.NextCursor = encodeAuditCursor(items[limit-1].CreatedAt, items[limit-1].ID)
		}
		return page, nil
	})
}

func (s *PostgresStore) GetCatalogSubscription(ctx context.Context, id string) (*domain.StoreCatalogSubscription, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.StoreCatalogSubscription, error) {
		items, err := s.catalogSubscriptions(ctx, "s.id = $1", id)
		if err != nil {
			return nil, err
		}
		if len(items) == 0 {
			return nil, ErrCatalogSubscriptionNotFound
		}
		return &items[0], nil
	})
}

// catalogSubscriptions reads the rows RLS shows, then their relationships.
func (s *PostgresStore) catalogSubscriptions(ctx context.Context, where string, args ...any) ([]domain.StoreCatalogSubscription, error) {
	rows, err := s.db(ctx).Query(ctx, `
		SELECT s.id, s.relationship_id, s.status = 'ended', s.current_publication_id, used.version, used.status,
		       offer.publication_id::text, offer.version, offer.published_at, offer.product_count,
		       s.created_at, s.last_applied_at, s.ended_at, s.version
		  FROM store_catalog_subscriptions s
		 CROSS JOIN LATERAL subscribed_catalog_version(s.id) used
		  LEFT JOIN LATERAL offered_catalog_publication(s.relationship_id) offer ON offer.version > used.version
		 WHERE `+where, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items, ended, relationshipIDs := []domain.StoreCatalogSubscription{}, []bool{}, []string{}
	for rows.Next() {
		var item domain.StoreCatalogSubscription
		var isEnded bool
		var offerID *string
		var offerVersion *int64
		var offerAt *time.Time
		var offerProducts *int
		if err := rows.Scan(&item.ID, &item.Relationship.ID, &isEnded, &item.PublicationID, &item.CatalogVersion, &item.PublicationStatus,
			&offerID, &offerVersion, &offerAt, &offerProducts, &item.CreatedAt, &item.LastAppliedAt, &item.EndedAt, &item.Version); err != nil {
			return nil, err
		}
		if offerID != nil {
			item.Update = &domain.CatalogOffer{PublicationID: *offerID, Version: *offerVersion, PublishedAt: *offerAt, ProductCount: *offerProducts}
		}
		items, ended, relationshipIDs = append(items, item), append(ended, isEnded), append(relationshipIDs, item.Relationship.ID)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	relationships, err := s.relationshipsByID(ctx, relationshipIDs)
	if err != nil {
		return nil, err
	}
	now := time.Now()
	for i := range items {
		items[i].Relationship = relationships[items[i].Relationship.ID]
		items[i].ResolveStatus(ended[i], now)
	}
	return items, nil
}

// relationshipsByID reads the relationships the active organization may see. It
// fails when one is missing: whoever asks holds a row of that relationship.
func (s *PostgresStore) relationshipsByID(ctx context.Context, ids []string) (map[string]domain.OrganizationRelationship, error) {
	rows, err := s.db(ctx).Query(ctx, relationshipSelect+` WHERE r.id = ANY($1::uuid[])`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]domain.OrganizationRelationship{}
	for rows.Next() {
		relationship, err := scanRelationship(rows)
		if err != nil {
			return nil, err
		}
		out[relationship.ID] = *relationship
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for _, id := range ids {
		if _, ok := out[id]; !ok {
			return nil, fmt.Errorf("relationship %s is not visible", id)
		}
	}
	return out, nil
}

// GetCatalogOffer returns what a relationship offers now, or nil.
func (s *PostgresStore) GetCatalogOffer(ctx context.Context, relationshipID string) (*domain.CatalogOffer, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.CatalogOffer, error) {
		var out domain.CatalogOffer
		err := s.db(ctx).QueryRow(ctx, `SELECT publication_id, version, published_at, product_count FROM offered_catalog_publication($1)`, relationshipID).
			Scan(&out.PublicationID, &out.Version, &out.PublishedAt, &out.ProductCount)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		return &out, nil
	})
}

// GetStoreCatalogContent reads a version this store may read.
func (s *PostgresStore) GetStoreCatalogContent(ctx context.Context, publicationID string) (*domain.CatalogPublicationContent, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.CatalogPublicationContent, error) {
		out := domain.CatalogPublicationContent{Items: []domain.CatalogPublicationItem{}}
		var manifest []byte
		err := s.db(ctx).QueryRow(ctx, `SELECT manifest FROM store_catalog_publication($1)`, publicationID).Scan(&manifest)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrCatalogVersionUnavailable
		}
		if err != nil {
			return nil, err
		}
		if err := json.Unmarshal(manifest, &out.Manifest); err != nil {
			return nil, fmt.Errorf("catalog publication manifest: %w", err)
		}
		rows, err := s.db(ctx).Query(ctx, `SELECT product, checksum, source_version FROM store_catalog_publication_items($1) ORDER BY item_position`, publicationID)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		for rows.Next() {
			var item domain.CatalogPublicationItem
			var product []byte
			if err := rows.Scan(&product, &item.Checksum, &item.SourceVersion); err != nil {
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

func (s *PostgresStore) CreateCatalogSubscription(ctx context.Context, relationship domain.OrganizationRelationship, publicationID string) (*domain.StoreCatalogSubscription, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.StoreCatalogSubscription, error) {
		factory := relationship.Manufacturer()
		var id string
		err := s.db(ctx).QueryRow(ctx, `
			INSERT INTO store_catalog_subscriptions (relationship_id, store_organization_id, factory_organization_id, current_publication_id)
			VALUES ($1, $2, $3, $4)
			ON CONFLICT (relationship_id) WHERE status = 'active' DO NOTHING
			RETURNING id`, relationship.ID, relationship.Counterparty(factory).ID, factory, publicationID).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrCatalogSubscriptionExists
		}
		if err != nil {
			return nil, catalogSubscriptionError(err)
		}
		return s.GetCatalogSubscription(ctx, id)
	})
}

// ApplyCatalogVersion moves the store to a newer version, whole or not at all.
func (s *PostgresStore) ApplyCatalogVersion(ctx context.Context, id, publicationID string, expectedVersion int64) (*domain.StoreCatalogSubscription, error) {
	return s.changeCatalogSubscription(ctx, id, `UPDATE store_catalog_subscriptions SET current_publication_id = $3, version = version + 1
		WHERE id = $1 AND version = $2 AND status = 'active'`, expectedVersion, publicationID)
}

func (s *PostgresStore) EndCatalogSubscription(ctx context.Context, id string, expectedVersion int64) (*domain.StoreCatalogSubscription, error) {
	return s.changeCatalogSubscription(ctx, id, `UPDATE store_catalog_subscriptions SET status = 'ended', version = version + 1
		WHERE id = $1 AND version = $2 AND status = 'active'`, expectedVersion)
}

func (s *PostgresStore) changeCatalogSubscription(ctx context.Context, id, update string, expectedVersion int64, values ...any) (*domain.StoreCatalogSubscription, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.StoreCatalogSubscription, error) {
		tag, err := s.db(ctx).Exec(ctx, update, append([]any{id, expectedVersion}, values...)...)
		if err != nil {
			return nil, catalogSubscriptionError(err)
		}
		if tag.RowsAffected() == 0 {
			return nil, ErrVersionConflict
		}
		return s.GetCatalogSubscription(ctx, id)
	})
}

// catalogSubscriptionError: the version stopped being offered, or the
// relationship stopped allowing it, between the check and the write.
func catalogSubscriptionError(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && (pgErr.ConstraintName == "store_catalog_version_offered" ||
		(pgErr.Code == "42501" && strings.Contains(pgErr.Message, "does not allow this catalog"))) {
		return ErrCatalogVersionUnavailable
	}
	return err
}
