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

// Contrato: listas de precios de la fábrica para sus tiendas (#455). Only the
// factory that owns them reads them here.

var (
	ErrFactoryPriceBookNotFound      = errors.New("factory price book not found")
	ErrFactoryPriceBookDraftExists   = errors.New("the factory already has a price book draft")
	ErrFactoryPriceBookCursorInvalid = errors.New("invalid factory price book cursor")
)

type FactoryPriceBookQuery struct {
	Status domain.FactoryPriceBookStatus
	Cursor string
	Limit  int
}

// FactoryPriceBookPage is one page, newest first.
type FactoryPriceBookPage struct {
	Items      []domain.FactoryPriceBook
	NextCursor string
}

const factoryPriceBookSelect = `
	SELECT id, organization_id, publication_id, status, COALESCE(version, 0), revision, name, notes, currency, factor::float8, lines,
		effective_from, effective_to, COALESCE(basis_fingerprint, ''), COALESCE(retire_reason, ''),
		created_at, updated_at, activated_at, retired_at
	FROM factory_price_books`

func scanFactoryPriceBook(row pgx.Row) (*domain.FactoryPriceBook, error) {
	var out domain.FactoryPriceBook
	var lines []byte
	err := row.Scan(&out.ID, &out.OrganizationID, &out.PublicationID, &out.Status, &out.Version, &out.Revision, &out.Name, &out.Notes, &out.Currency,
		&out.Factor, &lines, &out.EffectiveFrom, &out.EffectiveTo, &out.BasisFingerprint, &out.RetireReason,
		&out.CreatedAt, &out.UpdatedAt, &out.ActivatedAt, &out.RetiredAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrFactoryPriceBookNotFound
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(lines, &out.Lines); err != nil {
		return nil, fmt.Errorf("factory price book lines: %w", err)
	}
	return &out, nil
}

func (s *PostgresStore) GetFactoryPriceBook(ctx context.Context, id string) (*domain.FactoryPriceBook, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.FactoryPriceBook, error) {
		return scanFactoryPriceBook(s.db(ctx).QueryRow(ctx, factoryPriceBookSelect+
			` WHERE id = $1 AND organization_id = $2`, id, OrgFromCtx(ctx)))
	})
}

func (s *PostgresStore) ListFactoryPriceBooks(ctx context.Context, q FactoryPriceBookQuery) (*FactoryPriceBookPage, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*FactoryPriceBookPage, error) {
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
				return nil, ErrFactoryPriceBookCursorInvalid
			}
			where = append(where, "(created_at, id) < ("+arg(at)+", "+arg(id)+"::uuid)")
		}
		rows, err := s.db(ctx).Query(ctx, factoryPriceBookSelect+` WHERE `+strings.Join(where, " AND ")+
			` ORDER BY created_at DESC, id DESC LIMIT `+arg(q.Limit+1), args...)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		page := &FactoryPriceBookPage{Items: []domain.FactoryPriceBook{}}
		for rows.Next() {
			item, err := scanFactoryPriceBook(rows)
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

// GetFactoryPriceBasis reads the costs a price book was calculated with.
func (s *PostgresStore) GetFactoryPriceBasis(ctx context.Context, id string) (*domain.Catalog, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.Catalog, error) {
		var raw []byte
		err := s.db(ctx).QueryRow(ctx, `SELECT basis FROM factory_price_book_bases
			WHERE price_book_id = $1 AND organization_id = $2`, id, OrgFromCtx(ctx)).Scan(&raw)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrFactoryPriceBookNotFound
		}
		if err != nil {
			return nil, err
		}
		var out domain.Catalog
		if err := json.Unmarshal(raw, &out); err != nil {
			return nil, fmt.Errorf("factory price basis: %w", err)
		}
		return &out, nil
	})
}

func (s *PostgresStore) CreateFactoryPriceBookDraft(ctx context.Context, terms domain.FactoryPriceTerms) (*domain.FactoryPriceBook, error) {
	lines, err := json.Marshal(terms.Lines)
	if err != nil {
		return nil, err
	}
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.FactoryPriceBook, error) {
		var id string
		err := s.db(ctx).QueryRow(ctx, `
			INSERT INTO factory_price_books (organization_id, publication_id, name, notes, currency, factor, lines, effective_from, effective_to)
			VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)
			ON CONFLICT (organization_id) WHERE status = 'draft' DO NOTHING
			RETURNING id`, OrgFromCtx(ctx), terms.PublicationID, terms.Name, terms.Notes, terms.Currency, terms.Factor, lines,
			terms.EffectiveFrom, terms.EffectiveTo).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) || isSerializationFailure(err) {
			return nil, ErrFactoryPriceBookDraftExists
		}
		if err != nil {
			return nil, err
		}
		return s.GetFactoryPriceBook(ctx, id)
	})
}

func (s *PostgresStore) UpdateFactoryPriceBookDraft(ctx context.Context, id string, terms domain.FactoryPriceTerms, expectedRevision int64) (*domain.FactoryPriceBook, error) {
	lines, err := json.Marshal(terms.Lines)
	if err != nil {
		return nil, err
	}
	return s.changeFactoryPriceBook(ctx, id, `
		UPDATE factory_price_books
		   SET publication_id = $4, name = $5, notes = $6, currency = $7, factor = $8, lines = $9::jsonb,
		       effective_from = $10, effective_to = $11, revision = revision + 1
		 WHERE id = $1 AND organization_id = $2 AND revision = $3 AND status = 'draft'`, expectedRevision,
		terms.PublicationID, terms.Name, terms.Notes, terms.Currency, terms.Factor, lines, terms.EffectiveFrom, terms.EffectiveTo)
}

// ActivateFactoryPriceBook numbers the price book and freezes the costs it was
// calculated with. The database refuses it whole if any part does not fit.
func (s *PostgresStore) ActivateFactoryPriceBook(ctx context.Context, id string, basis domain.Catalog, fingerprint string, expectedRevision int64) (*domain.FactoryPriceBook, error) {
	raw, err := json.Marshal(basis)
	if err != nil {
		return nil, err
	}
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.FactoryPriceBook, error) {
		// The draft is locked first, so a second activation of it stops here.
		var locked string
		err := s.db(ctx).QueryRow(ctx, `SELECT id FROM factory_price_books
			WHERE id = $1 AND organization_id = $2 AND revision = $3 AND status = 'draft' FOR UPDATE`,
			id, OrgFromCtx(ctx), expectedRevision).Scan(&locked)
		if errors.Is(err, pgx.ErrNoRows) || isSerializationFailure(err) {
			return nil, ErrVersionConflict
		}
		if err != nil {
			return nil, err
		}
		if _, err := s.db(ctx).Exec(ctx, `INSERT INTO factory_price_book_bases (organization_id, price_book_id, basis)
			VALUES ($1, $2, $3::jsonb)`, OrgFromCtx(ctx), id, raw); err != nil {
			return nil, fmt.Errorf("freeze factory costs: %w", err)
		}
		return s.changeFactoryPriceBook(ctx, id, `
			UPDATE factory_price_books SET status = 'active', basis_fingerprint = $4, revision = revision + 1
			 WHERE id = $1 AND organization_id = $2 AND revision = $3 AND status = 'draft'`, expectedRevision, fingerprint)
	})
}

func (s *PostgresStore) RetireFactoryPriceBook(ctx context.Context, id, reason string, expectedRevision int64) (*domain.FactoryPriceBook, error) {
	return s.changeFactoryPriceBook(ctx, id, `
		UPDATE factory_price_books SET status = 'retired', retire_reason = $4, revision = revision + 1
		 WHERE id = $1 AND organization_id = $2 AND revision = $3 AND status = 'active'`, expectedRevision, reason)
}

func (s *PostgresStore) changeFactoryPriceBook(ctx context.Context, id, update string, expectedRevision int64, values ...any) (*domain.FactoryPriceBook, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.FactoryPriceBook, error) {
		tag, err := s.db(ctx).Exec(ctx, update, append([]any{id, OrgFromCtx(ctx), expectedRevision}, values...)...)
		var conflict *pgconn.PgError
		if isSerializationFailure(err) || (errors.As(err, &conflict) && conflict.ConstraintName == "factory_price_books_number") {
			return nil, ErrVersionConflict
		}
		if err != nil {
			return nil, err
		}
		if tag.RowsAffected() == 0 {
			return nil, ErrVersionConflict
		}
		return s.GetFactoryPriceBook(ctx, id)
	})
}
