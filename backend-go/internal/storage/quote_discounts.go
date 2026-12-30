package storage

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// Contrato: descuentos de la tienda sobre lo que cotizó (#455). Only the store
// reads them.

const quoteSourceDiscount = "discount"

var ErrQuoteDiscountCursorInvalid = errors.New("invalid discount cursor")

// DiscountableQuote is a quote that may get a discount, with the prices it was
// made with and how the store prices now.
type DiscountableQuote struct {
	Revision *domain.QuoteRevision
	Prices   *domain.QuotePrices
	Policy   domain.StoreRetailPolicy
}

type QuoteDiscountQuery struct {
	// Pending or decided; both when empty.
	State     string
	ProjectID string
	// RequestedBy limits the page to what one person asked.
	RequestedBy string
	Cursor      string
	Limit       int
}

type QuoteDiscountPage struct {
	Items      []domain.QuoteDiscountRequest
	NextCursor string
}

// GetDiscountableQuote takes the last quote of a project of the store. With
// lock, no other revision is written until the end of the transaction.
func (s *PostgresStore) GetDiscountableQuote(ctx context.Context, projectID, quoteRevisionID string, lock bool) (*DiscountableQuote, error) {
	if !isValidUUID(projectID) || !isValidUUID(quoteRevisionID) {
		return nil, domain.ErrInvalidRevisionID
	}
	query := `SELECT organization_id FROM projects WHERE id = $1`
	if lock {
		query += ` FOR UPDATE`
	}
	var owner string
	if err := s.db(ctx).QueryRow(ctx, query, projectID).Scan(&owner); errors.Is(err, pgx.ErrNoRows) {
		return nil, domain.ErrQuoteRevisionNotFound
	} else if err != nil {
		return nil, err
	}
	if owner != OrgFromCtx(ctx) {
		return nil, domain.ErrFurnitureInstanceProjectNotWritable
	}
	revision, _, err := s.readQuoteRevision(ctx, quoteRevisionID, projectID, false)
	if err != nil {
		return nil, err
	}
	var last int
	if err := s.db(ctx).QueryRow(ctx, `SELECT max(revision_number) FROM quote_revisions WHERE project_id = $1`, projectID).Scan(&last); err != nil {
		return nil, err
	}
	if revision.RevisionNumber != last {
		return nil, domain.ErrQuoteDiscountStale
	}
	expired, err := s.quoteExpired(ctx, revision)
	if err != nil {
		return nil, err
	}
	if expired {
		return nil, domain.ErrQuoteRevisionExpired
	}
	policy, err := s.GetStoreRetailPolicyOfProject(ctx, projectID)
	if err != nil {
		return nil, err
	}
	prices, err := s.quoteRevisionPrices(ctx, []string{revision.ID})
	if err != nil {
		return nil, err
	}
	if policy == nil || prices[revision.ID] == nil {
		return nil, domain.ErrQuoteDiscountNotAvailable
	}
	return &DiscountableQuote{Revision: revision, Prices: prices[revision.ID], Policy: *policy}, nil
}

// CreateDiscountedQuote writes the next draft: the same quote with a discount.
func (s *PostgresStore) CreateDiscountedQuote(ctx context.Context, base *domain.QuoteRevision, sold *domain.QuoteCommercialSnapshot) (*domain.QuoteRevision, error) {
	snapshot := *sold
	snapshot.CapturedAt = time.Now().UTC()
	notes := fmt.Sprintf("Borrador con %v %% de descuento sobre Q%d.", snapshot.Retail.DiscountPercent, base.RevisionNumber)
	if snapshot.Retail.DiscountPercent == 0 {
		notes = fmt.Sprintf("Borrador sin el descuento de Q%d.", base.RevisionNumber)
	}
	return s.CreateQuoteRevision(ctx, CreateQuoteRevisionCommand{ProjectID: base.ProjectID, OrganizationID: base.OrganizationID, BaseRevisionID: base.ID,
		SourceDesignRevisionID: base.SourceDesignRevisionID, Status: "draft", SourceType: quoteSourceDiscount, Notes: notes,
		CreatedBy: tenantActorUserID(ctx), CommercialSnapshot: &snapshot})
}

// copyQuoteRevisionUnits gives a discount the units, the catalog and the prices
// of its source. The database fills what the store cannot say.
func (s *PostgresStore) copyQuoteRevisionUnits(ctx context.Context, revision domain.QuoteRevision) error {
	for _, sql := range []string{
		`INSERT INTO quote_revision_items (organization_id, project_id, quote_revision_id, furniture_instance_id, furniture_definition_id,
			definition_version, parameters, material_choices, lifecycle_status)
		 SELECT organization_id, project_id, $1, furniture_instance_id, furniture_definition_id, definition_version, parameters, material_choices, lifecycle_status
		   FROM quote_revision_items WHERE quote_revision_id = $2`,
		`INSERT INTO quote_revision_catalogs (quote_revision_id, project_id, organization_id, factory_organization_id, relationship_id, subscription_id, publication_id)
		 SELECT $1, project_id, organization_id, factory_organization_id, relationship_id, subscription_id, publication_id
		   FROM quote_revision_catalogs WHERE quote_revision_id = $2`,
		`INSERT INTO quote_revision_catalog_items (quote_revision_id, furniture_instance_id, project_id, organization_id, publication_id, unpinned_reason, product_id, options)
		 SELECT $1, furniture_instance_id, project_id, organization_id, publication_id, unpinned_reason, product_id, options
		   FROM quote_revision_catalog_items WHERE quote_revision_id = $2`,
		`INSERT INTO quote_revision_prices (quote_revision_id, project_id, organization_id, purchase_policy_id, retail_policy_id)
		 SELECT $1, project_id, organization_id, purchase_policy_id, retail_policy_id FROM quote_revision_prices WHERE quote_revision_id = $2`,
		`INSERT INTO quote_revision_price_items (quote_revision_id, furniture_instance_id, project_id, organization_id)
		 SELECT $1, furniture_instance_id, project_id, organization_id FROM quote_revision_price_items WHERE quote_revision_id = $2`,
	} {
		if _, err := s.db(ctx).Exec(ctx, sql, revision.ID, revision.BaseQuoteRevisionID); err != nil {
			return fmt.Errorf("discount of a quote: %w", err)
		}
	}
	return nil
}

const quoteDiscountColumns = `
	SELECT r.id, r.project_id, p.name, r.quote_revision_id, q.revision_number, r.discount_percent::float8, r.reason, r.currency,
	       r.current_total::float8, r.discounted_total::float8, CASE WHEN r.state = 'pending' AND later.found THEN 'expired' ELSE r.state END,
	       COALESCE(r.requested_by::text, ''), COALESCE(asked.name, ''), r.created_at, COALESCE(decided.name, ''), r.decided_at,
	       COALESCE(r.decision_note, ''), COALESCE(r.result_quote_revision_id::text, '')
	  FROM quote_discount_requests r
	  JOIN projects p ON p.id = r.project_id
	  JOIN quote_revisions q ON q.id = r.quote_revision_id
	  LEFT JOIN users asked ON asked.id = r.requested_by
	  LEFT JOIN users decided ON decided.id = r.decided_by
	 CROSS JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM quote_revisions l WHERE l.project_id = r.project_id AND l.revision_number > q.revision_number) AS found) later
	 WHERE r.organization_id = app_current_organization_id()`

func (s *PostgresStore) quoteDiscounts(ctx context.Context, where string, args ...any) ([]domain.QuoteDiscountRequest, error) {
	rows, err := s.db(ctx).Query(ctx, quoteDiscountColumns+where, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []domain.QuoteDiscountRequest{}
	for rows.Next() {
		var item domain.QuoteDiscountRequest
		if err := rows.Scan(&item.ID, &item.ProjectID, &item.ProjectName, &item.QuoteRevisionID, &item.RevisionNumber, &item.Percent, &item.Reason, &item.Currency,
			&item.CurrentTotal, &item.Total, &item.State, &item.RequestedByID, &item.RequestedBy, &item.CreatedAt, &item.DecidedBy, &item.DecidedAt,
			&item.DecisionNote, &item.ResultQuoteRevisionID); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *PostgresStore) ListQuoteDiscounts(ctx context.Context, q QuoteDiscountQuery) (*QuoteDiscountPage, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*QuoteDiscountPage, error) {
		where, args := "", []any{q.Limit + 1}
		add := func(sql string, values ...any) {
			for _, value := range values {
				args = append(args, value)
				sql = strings.Replace(sql, "?", fmt.Sprintf("$%d", len(args)), 1)
			}
			where += " AND " + sql
		}
		switch q.State {
		case "pending":
			add("r.state = 'pending' AND NOT later.found")
		case "decided":
			add("(r.state <> 'pending' OR later.found)")
		}
		if q.ProjectID != "" {
			add("r.project_id = ?", q.ProjectID)
		}
		if q.RequestedBy != "" {
			add("r.requested_by = ?", q.RequestedBy)
		}
		if q.Cursor != "" {
			at, id, err := decodeAuditCursor(q.Cursor)
			if err != nil {
				return nil, ErrQuoteDiscountCursorInvalid
			}
			add("(r.created_at, r.id) < (?, ?::uuid)", at, id)
		}
		items, err := s.quoteDiscounts(ctx, where+" ORDER BY r.created_at DESC, r.id DESC LIMIT $1", args...)
		if err != nil {
			return nil, err
		}
		page := &QuoteDiscountPage{Items: items}
		if len(items) > q.Limit {
			page.Items = items[:q.Limit]
			page.NextCursor = encodeAuditCursor(items[q.Limit-1].CreatedAt, items[q.Limit-1].ID)
		}
		return page, nil
	})
}

func (s *PostgresStore) GetQuoteDiscount(ctx context.Context, id string) (*domain.QuoteDiscountRequest, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.QuoteDiscountRequest, error) {
		items, err := s.quoteDiscounts(ctx, " AND r.id = $1", id)
		if err != nil {
			return nil, err
		}
		if len(items) == 0 {
			return nil, domain.ErrQuoteDiscountNotFound
		}
		return &items[0], nil
	})
}

func (s *PostgresStore) CreateQuoteDiscountRequest(ctx context.Context, base *domain.QuoteRevision, terms domain.QuoteDiscountTerms, reason string) (*domain.QuoteDiscountRequest, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.QuoteDiscountRequest, error) {
		var id string
		err := s.db(ctx).QueryRow(ctx, `
			INSERT INTO quote_discount_requests (organization_id, project_id, quote_revision_id, discount_percent, reason, currency, current_total, discounted_total)
			VALUES (app_current_organization_id(), $1, $2, $3::float8::numeric(5, 2), $4, $5, $6::float8::numeric(14, 2), $7::float8::numeric(14, 2)) RETURNING id`,
			base.ProjectID, base.ID, terms.Percent, reason, terms.Currency, terms.CurrentTotal, terms.Total).Scan(&id)
		var refused *pgconn.PgError
		if errors.As(err, &refused) && refused.ConstraintName == "quote_discount_requests_one_pending" {
			return nil, domain.ErrQuoteDiscountPending
		}
		if err != nil {
			return nil, err
		}
		return s.GetQuoteDiscount(ctx, id)
	})
}

// DecideQuoteDiscount closes a request that is waiting. resultID is the quote
// an approval created.
func (s *PostgresStore) DecideQuoteDiscount(ctx context.Context, id string, state domain.QuoteDiscountState, note, resultID string) (*domain.QuoteDiscountRequest, error) {
	return runInTenantTx(s, ctx, func(ctx context.Context) (*domain.QuoteDiscountRequest, error) {
		done, err := s.db(ctx).Exec(ctx, `
			UPDATE quote_discount_requests SET state = $2, decision_note = NULLIF($3, ''), result_quote_revision_id = NULLIF($4, '')::uuid
			 WHERE id = $1 AND state = 'pending' AND organization_id = app_current_organization_id()`, id, string(state), note, resultID)
		var refused *pgconn.PgError
		if errors.As(err, &refused) && refused.ConstraintName == "quote_discount_requests_own" {
			return nil, domain.ErrQuoteDiscountOwn
		}
		if err != nil {
			return nil, err
		}
		if done.RowsAffected() == 0 {
			return nil, domain.ErrQuoteDiscountDecided
		}
		return s.GetQuoteDiscount(ctx, id)
	})
}
