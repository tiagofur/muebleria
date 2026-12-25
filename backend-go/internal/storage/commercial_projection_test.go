package storage

import (
	"testing"
	"time"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

func TestSelectCommercialProjectionReferences_PrefersAcceptedAndKeepsNewerPublished(t *testing.T) {
	acceptedAt := time.Now().Add(-time.Hour)
	publishedAt := time.Now()
	revisions := []domain.QuoteRevisionDetail{
		{QuoteRevision: domain.QuoteRevision{ID: "q2", RevisionNumber: 2, Status: "accepted", AcceptedAt: &acceptedAt, PublishedAt: &acceptedAt, CommercialSnapshot: projectionSnapshot(100)}},
		{QuoteRevision: domain.QuoteRevision{ID: "q3", RevisionNumber: 3, Status: "published", PublishedAt: &publishedAt, CommercialSnapshot: projectionSnapshot(120)}},
	}
	selected, accepted, latestPublished := selectCommercialProjectionReferences(revisions)
	if selected == nil || selected.QuoteRevisionID != "q2" || accepted.QuoteRevisionID != "q2" {
		t.Fatalf("accepted reference not authoritative: %#v %#v", selected, accepted)
	}
	if latestPublished == nil || latestPublished.QuoteRevisionID != "q3" {
		t.Fatalf("newer published reference lost: %#v", latestPublished)
	}
}

func TestCompareCommercialProjection_ZeroReferenceHasAbsoluteDeltaWithoutFakePercentage(t *testing.T) {
	zero, current := 0.0, 25.0
	currency := "MXN"
	p := &domain.CommercialProjection{Currency: currency, Amounts: &domain.CommercialProjectionAmounts{SaleTotal: &current}, Reference: &domain.CommercialProjectionReference{Currency: &currency, SaleTotal: &zero}}
	comparison := compareCommercialProjection(p)
	if comparison == nil || comparison.AbsoluteDelta != 25 || comparison.PercentageDelta != nil {
		t.Fatalf("comparison=%#v", comparison)
	}
}

func TestCompareCommercialProjection_CurrencyMismatchHasNoComparison(t *testing.T) {
	reference, current := 100.0, 125.0
	currency := "USD"
	p := &domain.CommercialProjection{
		Currency:  "MXN",
		Amounts:   &domain.CommercialProjectionAmounts{SaleTotal: &current},
		Reference: &domain.CommercialProjectionReference{Currency: &currency, SaleTotal: &reference},
	}
	if comparison := compareCommercialProjection(p); comparison != nil {
		t.Fatalf("currency mismatch comparison=%#v", comparison)
	}
}

func TestCommercialProjectionReference_LegacySnapshotKeepsUnknownCurrency(t *testing.T) {
	ref := commercialProjectionReference(domain.QuoteRevisionDetail{QuoteRevision: domain.QuoteRevision{
		ID: "3f7b6c5d-0000-4000-8000-000000000010", RevisionNumber: 1, Status: "published",
	}})
	if ref.Currency != nil || ref.SaleTotal != nil {
		t.Fatalf("legacy reference invented commercial values: %#v", ref)
	}
}

func TestMapDesignPricingPlacements_DropsUnitsAbsentFromWorkingCopy(t *testing.T) {
	placements := []any{
		map[string]any{"itemId": "line-1", "instanceIndex": float64(0), "wallId": "wall-1"},
		map[string]any{"itemId": "line-1", "instanceIndex": float64(1), "wallId": "wall-1"},
	}
	mapped := mapDesignPricingPlacements(
		placements,
		map[string][]string{"line-1": {"unit-current", "unit-absent"}},
		map[string]struct{}{"unit-current": {}},
	)
	if len(mapped) != 1 {
		t.Fatalf("mapped placements=%d want only the working-copy unit", len(mapped))
	}
	placement, ok := mapped[0].(map[string]any)
	if !ok || placement["itemId"] != "unit-current" {
		t.Fatalf("mapped placement=%#v", mapped[0])
	}
}

func TestCommercialProjectionParametersPriceable_FailsClosedOutsideCompleteDimensions(t *testing.T) {
	if !commercialProjectionParametersPriceable(map[string]any{}, nil, nil) {
		t.Fatal("empty parameters should use the catalog definition")
	}
	if !commercialProjectionParametersPriceable(map[string]any{
		"widthMm": float64(600), "heightMm": float64(720), "depthMm": float64(560),
	}, nil, nil) {
		t.Fatal("complete dimensions should be priceable")
	}
	for _, parameters := range []map[string]any{
		{"widthMm": float64(600)},
		{"shelfCount": float64(3)},
		{"widthMm": float64(600), "heightMm": float64(720), "depthMm": float64(560), "hasBack": false},
	} {
		if commercialProjectionParametersPriceable(parameters, nil, nil) {
			t.Fatalf("parameters %#v must fail closed", parameters)
		}
	}
}

// #1809: the plugin writes every typed default into the working item. A
// value equal to the module's declared default IS the catalog composition the
// engine prices; any other value or an undeclared key still fails closed.
func TestCommercialProjectionParametersPriceable_TypedDefaults_1809(t *testing.T) {
	definitions := []domain.FurnitureParameterDefinition{
		{Name: "tornillosPiso", Type: "number", DefaultValue: float64(4)},
		{Name: "tornillosRespaldo", Type: "number", DefaultValue: 2},
		{Name: "hasBack", Type: "boolean", DefaultValue: true},
		{Name: "sinDefault", Type: "number"},
	}
	dims := func(extra map[string]any) map[string]any {
		out := map[string]any{"widthMm": float64(400), "heightMm": float64(720), "depthMm": float64(590)}
		for k, v := range extra {
			out[k] = v
		}
		return out
	}
	if !commercialProjectionParametersPriceable(dims(map[string]any{"tornillosPiso": float64(4), "tornillosRespaldo": float64(2), "hasBack": true}), definitions, nil) {
		t.Fatal("typed values equal to their defaults must be priceable (the owner's MOD-BAJ-1P-IZQ)")
	}
	for name, parameters := range map[string]map[string]any{
		"value differs from default": dims(map[string]any{"tornillosPiso": float64(6)}),
		"boolean differs":            dims(map[string]any{"hasBack": false}),
		"undeclared key":             dims(map[string]any{"shelfCount": float64(3)}),
		"declared without default":   dims(map[string]any{"sinDefault": float64(1)}),
		"incomplete dimensions":      {"widthMm": float64(400), "tornillosPiso": float64(4)},
	} {
		if commercialProjectionParametersPriceable(parameters, definitions, nil) {
			t.Fatalf("%s: %#v must fail closed", name, parameters)
		}
	}
	if commercialProjectionParametersPriceable(dims(map[string]any{"tornillosPiso": float64(4)}), nil, nil) {
		t.Fatal("a module without definitions cannot vouch for a typed value")
	}
}

func TestCommercialProjectionCostsVisibleToOrganization_OwningAuthorityOnly(t *testing.T) {
	project := &domain.Project{
		OrganizationID: "store-owner", SalesOrganizationID: "store-owner", ManufacturingOrganizationID: "manufacturer",
	}
	if commercialProjectionCostsVisibleToOrganization(project, &domain.Organization{ID: "store-owner", Type: domain.OrganizationTypeStore}) {
		t.Fatal("store ownership must not grant factory-internal cost authority")
	}
	if !commercialProjectionCostsVisibleToOrganization(project, &domain.Organization{ID: "manufacturer", Type: domain.OrganizationTypeFactory}) {
		t.Fatal("assigned factory lost manufacturing cost authority")
	}
	project.OrganizationID = "factory-owner"
	if !commercialProjectionCostsVisibleToOrganization(project, &domain.Organization{ID: "factory-owner", Type: domain.OrganizationTypeFactory}) {
		t.Fatal("factory owner lost cost authority")
	}
	if commercialProjectionCostsVisibleToOrganization(project, &domain.Organization{ID: "unrelated", Type: domain.OrganizationTypeFactory}) {
		t.Fatal("unrelated factory received cost authority")
	}
}

func projectionSnapshot(total float64) *domain.QuoteCommercialSnapshot {
	return &domain.QuoteCommercialSnapshot{Currency: "MXN", Breakdown: domain.QuoteBreakdown{SalePrice: total}}
}

// #1863: a shelf count above its default is priceable only when the edits
// carry exactly those shelves — pieces are charged, a bare number is not.
func TestCommercialProjectionParametersPriceable_InnerEditsCarryTheCount(t *testing.T) {
	definitions := []domain.FurnitureParameterDefinition{{Name: "shelfCount", DefaultValue: 1.0,
		Binding: &domain.FurnitureParameterBinding{Kind: domain.FurnitureParameterBindingComponentQuantity, ComponentID: "shelf"}}}
	edits := &domain.DesignInnerEdits{Components: map[string][]domain.DesignInnerOccurrence{"mod-shelf": {{ComponentInstanceID: "a"}, {ComponentInstanceID: "b"}}}}
	for _, tc := range []struct {
		count float64
		edits *domain.DesignInnerEdits
		want  bool
	}{{1, nil, true}, {2, nil, false}, {2, edits, true}, {3, edits, false}} {
		if got := commercialProjectionParametersPriceable(map[string]any{"shelfCount": tc.count}, definitions, tc.edits); got != tc.want {
			t.Errorf("count=%v edits=%v: priceable=%v", tc.count, tc.edits != nil, got)
		}
	}
}
