package audit

import "slices"

// ResourceType names what an event is about, for reading everything that
// happened to one thing.
type ResourceType string

const (
	ResourceProject           ResourceType = "project"
	ResourcePerson            ResourceType = "person"
	ResourceInvitation        ResourceType = "invitation"
	ResourceDevice            ResourceType = "device"
	ResourceDesign            ResourceType = "design"
	ResourceQuoteRevision     ResourceType = "quote_revision"
	ResourceProductionRelease ResourceType = "production_release"
	ResourceHardwareAsset     ResourceType = "hardware_asset"
	ResourceGripStyle         ResourceType = "grip_style"
)

// RelationshipKey is the detail that names the relationship between two
// workshops. The events of the workshop network (#446) declare it as hidden.
const RelationshipKey = "relationship_id"

// Resource is one thing an event is about. Name is empty when the reader's
// scope has none for it.
type Resource struct {
	Type ResourceType
	ID   string
	Name string
}

// resourceKeys is closed: the detail that carries the id of each resource, in
// the order they are offered.
var resourceKeys = []struct {
	resource ResourceType
	key      string
}{
	{ResourceProject, "project_id"},
	{ResourcePerson, "target_user_id"},
	{ResourceInvitation, "invitation_id"},
	{ResourceDevice, "device_id"},
	{ResourceDesign, "design_id"},
	{ResourceQuoteRevision, "quote_revision_id"},
	{ResourceProductionRelease, "production_release_id"},
	{ResourceHardwareAsset, "asset_id"},
	{ResourceGripStyle, "grip_style_id"},
}

// ResourceKey returns the detail that carries the id of a resource type.
func ResourceKey(resource string) (string, bool) {
	for _, entry := range resourceKeys {
		if string(entry.resource) == resource {
			return entry.key, true
		}
	}
	return "", false
}

// ResourceTypes returns the resource types in the order they are offered.
func ResourceTypes() []ResourceType {
	out := make([]ResourceType, len(resourceKeys))
	for i, entry := range resourceKeys {
		out[i] = entry.resource
	}
	return out
}

// OpenTypes returns the event types whose content a reader may see. A platform
// administrator outside the workshop does not learn which obra or design the
// workshop's own work was about, not even by filtering for it.
func OpenTypes(reader Reader) []string {
	return slices.DeleteFunc(KnownTypes(), func(eventType string) bool {
		return reader == ReaderPlatform && byType[eventType].Business()
	})
}
