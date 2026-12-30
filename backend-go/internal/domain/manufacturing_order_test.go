package domain

import (
	"slices"
	"strings"
	"testing"
)

func TestManufacturingOrderActionsByStateSideAndRole(t *testing.T) {
	admin, seller, engineer, floor := []UserRole{RoleAdmin}, []UserRole{RoleVendedor}, []UserRole{RoleIngeniero}, []UserRole{RoleGerenteProduccion}
	for status, want := range map[ManufacturingOrderStatus][2]string{
		ManufacturingOrderSubmitted:     {"cancel", "start_review"},
		ManufacturingOrderFactoryReview: {"cancel", "request_clarification accept reject"},
		ManufacturingOrderClarification: {"respond cancel", ""},
		ManufacturingOrderResubmitted:   {"cancel", "start_review"},
		ManufacturingOrderAccepted:      {"", ""}, ManufacturingOrderRejected: {"", ""}, ManufacturingOrderCancelled: {"", ""},
	} {
		order := ManufacturingOrder{Status: status}
		show := func(side ManufacturingOrderSide, roles []UserRole) string {
			out := []string{}
			for _, action := range order.ActionsFor(side, roles) {
				out = append(out, string(action))
			}
			return strings.Join(out, " ")
		}
		if show(ManufacturingOrderStore, admin) != want[0] || show(ManufacturingOrderStore, seller) != want[0] ||
			show(ManufacturingOrderFactory, admin) != want[1] || show(ManufacturingOrderFactory, floor) != want[1] {
			t.Errorf("%s: %q %q", status, show(ManufacturingOrderStore, admin), show(ManufacturingOrderFactory, admin))
		}
		if show(ManufacturingOrderFactory, seller)+show(ManufacturingOrderFactory, engineer)+show(ManufacturingOrderStore, floor)+show("", admin) != "" {
			t.Errorf("%s: somebody else decides", status)
		}
	}
	replaced := ManufacturingOrder{Status: ManufacturingOrderFactoryReview, QuoteReplaced: true}
	if slices.Contains(replaced.ActionsFor(ManufacturingOrderFactory, admin), ManufacturingOrderAccept) {
		t.Error("the factory accepts a replaced quote")
	}
}

func TestManufacturingOrderPricesByReader(t *testing.T) {
	price, total := 10.0, 20.0
	for _, visible := range []bool{false, true} {
		submission := ManufacturingOrderSubmission{VisibleToSellers: visible, Total: &total, Items: []ManufacturingOrderItem{{Price: &price}}}
		order := ManufacturingOrder{Current: submission, Submissions: []ManufacturingOrderSubmission{submission}}
		for _, c := range []struct {
			side ManufacturingOrderSide
			role UserRole
			want bool
		}{
			{ManufacturingOrderStore, RoleAdmin, true}, {ManufacturingOrderStore, RoleGerenteVentas, true}, {ManufacturingOrderStore, RoleVendedor, visible},
			{ManufacturingOrderFactory, RoleAdmin, true}, {ManufacturingOrderFactory, RoleGerenteVentas, true},
			{ManufacturingOrderFactory, RoleGerenteProduccion, false}, {ManufacturingOrderFactory, RoleIngeniero, false},
		} {
			got := order.ForReader(c.side, []UserRole{c.role})
			for _, s := range append(got.Submissions, got.Current) {
				if (s.Total != nil) != c.want || (s.Items[0].Price != nil) != c.want {
					t.Errorf("%s %s visible=%v: %+v", c.side, c.role, visible, s)
				}
			}
		}
		if order.Current.Items[0].Price == nil || order.Submissions[0].Items[0].Price == nil {
			t.Fatal("reading changed the order")
		}
	}
}
