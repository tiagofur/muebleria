package domain_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// The screen says which workshop gets each permission. Both runtimes answer
// the same or this contract fails.
func TestRelationshipCapabilitiesContract(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "contracts", "relationshipCapabilities.contract.json"))
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Types map[domain.RelationshipType][]struct {
			Capability domain.RelationshipCapability `json:"capability"`
			Holder     string                        `json:"holder"`
		} `json:"types"`
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	if len(fixture.Types) != len(domain.RelationshipTypes()) {
		t.Fatalf("types = %d", len(fixture.Types))
	}
	for _, relationshipType := range domain.RelationshipTypes() {
		entries, ok := fixture.Types[relationshipType]
		if !ok {
			t.Fatalf("%s is missing", relationshipType)
		}
		names := []domain.RelationshipCapability{}
		relationship := domain.OrganizationRelationship{Type: relationshipType, Capabilities: domain.CapabilitiesForRelationship(relationshipType),
			Source: domain.RelationshipOrganization{ID: "source"}, Target: domain.RelationshipOrganization{ID: "target"}}
		for _, entry := range entries {
			names = append(names, entry.Capability)
			for _, party := range []string{"source", "target"} {
				if got := relationship.Grants(party, entry.Capability); got != (party == entry.Holder) {
					t.Errorf("%s: %s grants %s = %v", relationshipType, party, entry.Capability, got)
				}
			}
		}
		if !slices.Equal(names, relationship.Capabilities) {
			t.Errorf("%s = %v want %v", relationshipType, names, relationship.Capabilities)
		}
	}
}
