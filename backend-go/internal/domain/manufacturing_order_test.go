package domain

import (
	"slices"
	"strings"
	"testing"
	"time"
)

func TestManufacturingOrderActionsByStateSideAndRole(t *testing.T) {
	admin, seller, engineer, floor := []UserRole{RoleAdmin}, []UserRole{RoleVendedor}, []UserRole{RoleIngeniero}, []UserRole{RoleGerenteProduccion}
	for status, want := range map[ManufacturingOrderStatus][2]string{
		ManufacturingOrderSubmitted:     {"cancel", "start_review"},
		ManufacturingOrderFactoryReview: {"cancel", "request_clarification accept reject"},
		ManufacturingOrderClarification: {"respond cancel", ""},
		ManufacturingOrderResubmitted:   {"cancel", "start_review"},
		ManufacturingOrderAccepted:      {"", "cancel schedule"}, ManufacturingOrderRejected: {"", ""}, ManufacturingOrderCancelled: {"", ""},
		ManufacturingOrderScheduled:    {"", "cancel reschedule start_production"},
		ManufacturingOrderInProduction: {"", "reschedule mark_ready"},
		ManufacturingOrderReadyToShip:  {"", "complete"}, ManufacturingOrderCompleted: {"", ""},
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

func TestManufacturingOrderProgressNotShared(t *testing.T) {
	accepted, day := time.Date(2027, 1, 2, 0, 0, 0, 0, time.UTC), time.Date(2027, 3, 4, 0, 0, 0, 0, time.UTC)
	order := ManufacturingOrder{Status: ManufacturingOrderInProduction, Version: 5, CommittedDate: &day, LastNote: "interno", UpdatedAt: day,
		AcceptedVersion: 3, AcceptedAt: &accepted, AcceptedNote: "Dale",
		Events: []ManufacturingOrderEvent{{Version: 1}, {Version: 2}, {Version: 3}, {Version: 4, CommittedDate: &day}, {Version: 5}}}
	admin := []UserRole{RoleAdmin}
	hidden := order.ForReader(ManufacturingOrderStore, admin)
	if hidden.Status != ManufacturingOrderAccepted || hidden.Version != 3 || hidden.CommittedDate != nil || hidden.LastNote != "Dale" || !hidden.UpdatedAt.Equal(accepted) || len(hidden.Events) != 3 {
		t.Errorf("the store reads %+v", hidden)
	}
	factory := order.ForReader(ManufacturingOrderFactory, admin)
	order.ProgressShared = true
	for _, whole := range []ManufacturingOrder{factory, order.ForReader(ManufacturingOrderStore, admin)} {
		if whole.Status != ManufacturingOrderInProduction || whole.Version != 5 || whole.CommittedDate == nil || len(whole.Events) != 5 {
			t.Errorf("reads %+v", whole)
		}
	}
}

func TestManufacturingOrderCancelledAfterUnsharedProgress(t *testing.T) {
	day := time.Date(2027, 3, 4, 0, 0, 0, 0, time.UTC)
	order := ManufacturingOrder{Status: ManufacturingOrderCancelled, Version: 5, LastNote: "El cliente desistió", AcceptedVersion: 3,
		Events: []ManufacturingOrderEvent{{Version: 1, To: ManufacturingOrderSubmitted}, {Version: 2, To: ManufacturingOrderFactoryReview}, {Version: 3, To: ManufacturingOrderAccepted},
			{Version: 4, To: ManufacturingOrderScheduled, CommittedDate: &day}, {Version: 5, From: ManufacturingOrderScheduled, To: ManufacturingOrderCancelled}}}
	seen := order.ForReader(ManufacturingOrderStore, []UserRole{RoleAdmin})
	if seen.Status != ManufacturingOrderCancelled || seen.Version != 4 || seen.LastNote != "El cliente desistió" || len(seen.Events) != 4 ||
		seen.Events[3].From != ManufacturingOrderAccepted || seen.Events[3].Version != 4 {
		t.Errorf("the store reads %+v", seen)
	}
	if order.Events[4].Version != 5 || len(order.ForReader(ManufacturingOrderFactory, []UserRole{RoleAdmin}).Events) != 5 {
		t.Error("the factory lost its history")
	}
}
