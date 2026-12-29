package domain

import "testing"

// Who sees and decides the prices between a factory and its stores (#455).
func TestPriceRoles(t *testing.T) {
	for role, want := range map[UserRole][3]bool{
		RoleAdmin: {true, true, true}, RoleGerenteVentas: {true, false, true}, RoleVendedor: {false, false, true},
		RoleIngeniero: {}, RoleGerenteProduccion: {}, RoleProduccion: {}, RoleAlmacen: {}, RoleUser: {}, "": {},
	} {
		if got := [3]bool{RoleCanPrepareFactoryPrices(role), RoleCanCommitFactoryPrices(role), RoleCanSeeStorePrices(role)}; got != want {
			t.Errorf("%q = %v want %v", role, got, want)
		}
	}
}
