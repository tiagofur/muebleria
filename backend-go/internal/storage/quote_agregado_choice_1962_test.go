package storage_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
	"github.com/tiagofur/muebles-backend/internal/storage"
)

// #1962: an option group can offer agregados (a drawer model). The choice is
// quotable like a board or a hardware, and one the workshop no longer has is
// refused naming the furniture and the option.
func TestCreateInitialQuoteRevision_AgregadoChoice(t *testing.T) {
	for _, tc := range []struct{ name, change string }{
		{"valid", ""},
		{"missing", `DELETE FROM agregados WHERE id = '` + releaseDrawer + `'`},
		{"foreign", `UPDATE agregados SET organization_id = '` + rlsOrgB + `' WHERE id = '` + releaseDrawer + `'`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fx := setupQuoteLifecycleFixture(t)
			seedReleaseDrawer(t, fx.admin)
			multiOrgExec(t, fx.admin, `
				INSERT INTO option_groups (id, code, name, kind, required, organization_id)
				VALUES ('93000000-0000-0000-0000-0000000000c1', 'DRAWER', 'Cajón', 'agregado', FALSE, '`+rlsOrgA+`');
				INSERT INTO project_item_choices (project_item_id, option_group_code, choice_entity_id, organization_id)
				VALUES ('`+qlLineA+`', 'DRAWER', '`+releaseDrawer+`', '`+rlsOrgA+`');`)
			if tc.change != "" {
				multiOrgExec(t, fx.admin, tc.change)
			}
			var result *storage.CreateInitialQuoteRevisionResult
			err := fiTx(t, fx.store, fiActorA(), func(ctx context.Context) error {
				var txErr error
				result, txErr = fx.store.CreateInitialQuoteRevision(ctx, storage.CreateInitialQuoteRevisionCommand{
					ProjectID: fx.projectID, ActorUserID: rlsUserA,
				})
				return txErr
			})
			if tc.change != "" {
				var unavailable *domain.QuoteChoiceUnavailableError
				if !errors.As(err, &unavailable) || !errors.Is(err, domain.ErrInvalidRevisionSnapshot) {
					t.Fatalf("a drawer the workshop does not have must be refused typed, got %v", err)
				}
				if text := err.Error(); !strings.Contains(text, "«Cajón»") || strings.Contains(text, releaseDrawer) {
					t.Fatalf("the refusal must name the option, not its id: %s", text)
				}
				if got := len(listRevisions(t, fx)); got != 0 {
					t.Fatalf("a refused quote must persist nothing, got %d revisions", got)
				}
				return
			}
			if err != nil {
				t.Fatalf("a drawer chosen by option must be quotable: %v", err)
			}
			if result.Revision.CommercialSnapshot == nil {
				t.Fatal("Q1 must freeze its commercial snapshot")
			}
			for _, unit := range result.Revision.CommercialSnapshot.Units {
				found := false
				for _, option := range unit.Options {
					found = found || (option.GroupCode == "DRAWER" && option.ChoiceLabel == "Cajón de prueba")
				}
				if !found {
					t.Fatalf("the unit must freeze the drawer's name: %+v", unit.Options)
				}
			}
		})
	}
}
