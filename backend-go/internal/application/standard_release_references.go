package application

// #1589: referential fail-closed for the Standard release. A non-UUID
// authoring entity is excluded from the immutable release (#1185 reports it),
// but a module/structure/agregado/option group that IS frozen may still point
// at it — the plugin then resolves that reference against a stale local
// snapshot and workshop corrections never travel. The gather rejects such a
// release naming every dangling reference: publish and "probar borrador"
// fail closed with the exact list.

import (
	"errors"
	"fmt"
	"sort"
	"strings"

	"github.com/google/uuid"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// ErrDanglingReleaseReference marks a release whose frozen resources
// reference entities the release does not carry.
var ErrDanglingReleaseReference = errors.New("release references resources it does not carry")

// DanglingReleaseReference is one frozen resource pointing at a resource the
// release does not include.
type DanglingReleaseReference struct {
	FromKind  string
	FromID    string
	FromLabel string
	ToKind    string
	ToID      string
	// Skipped: the target exists in the authoring catalog but was excluded
	// (non-UUID id, #1185). False: the target does not exist at all.
	Skipped bool
	ToLabel string
}

func (d DanglingReleaseReference) message() string {
	reason := "no existe en el catálogo"
	if d.Skipped {
		reason = "quedó fuera del release por tener un id que no es UUID"
	}
	target := d.ToID
	if d.ToLabel != "" {
		target = fmt.Sprintf("%s (%s)", d.ToLabel, d.ToID)
	}
	return fmt.Sprintf("%s %s referencia %s %s, que %s", kindLabel(d.FromKind), d.FromLabel, kindLabel(d.ToKind), target, reason)
}

func kindLabel(kind string) string {
	switch kind {
	case ModuleResourceKind:
		return "el módulo"
	case StructureResourceKind:
		return "la estructura"
	case ComponentResourceKind:
		return "el componente"
	case AgregadoResourceKind:
		return "la receta"
	case OptionGroupResourceKind:
		return "el grupo de opciones"
	default:
		return kind
	}
}

// DanglingReleaseReferencesError carries the full list (sorted, stable).
type DanglingReleaseReferencesError struct {
	References []DanglingReleaseReference
}

func (e *DanglingReleaseReferencesError) Error() string {
	lines := make([]string, 0, len(e.References))
	for _, ref := range e.References {
		lines = append(lines, ref.message())
	}
	return fmt.Sprintf("el release no se puede publicar: %d referencia(s) a recursos que no viajan en él — %s",
		len(e.References), strings.Join(lines, "; "))
}

func (e *DanglingReleaseReferencesError) Unwrap() error { return ErrDanglingReleaseReference }

// checkReleaseReferences validates that every cross-resource reference of a
// frozen module, structure, agregado or kind=agregado option group lands on a
// resource the release carries. Hardware references stay out of scope: an
// inactive hardware is excluded by design and the engine drops it.
func checkReleaseReferences(catalog domain.Catalog, inputs []CompilationResourceInput, skipped []SkippedReleaseResource) error {
	carried := make(map[string]map[string]bool)
	for _, in := range inputs {
		if carried[in.Kind] == nil {
			carried[in.Kind] = make(map[string]bool)
		}
		carried[in.Kind][in.ID.String()] = true
	}
	skippedLabel := make(map[string]string, len(skipped))
	for _, s := range skipped {
		skippedLabel[s.Kind+"\x00"+s.ID] = s.Label
	}
	var dangling []DanglingReleaseReference
	seen := make(map[string]bool)
	ref := func(fromKind, fromID, fromLabel, toKind, toID string) {
		toID = strings.TrimSpace(toID)
		if toID == "" {
			return
		}
		if id, err := uuid.Parse(toID); err == nil && carried[toKind][id.String()] {
			return
		}
		key := fromKind + "\x00" + fromID + "\x00" + toKind + "\x00" + toID
		if seen[key] {
			return
		}
		seen[key] = true
		label, wasSkipped := skippedLabel[toKind+"\x00"+toID]
		dangling = append(dangling, DanglingReleaseReference{
			FromKind: fromKind, FromID: fromID, FromLabel: fromLabel,
			ToKind: toKind, ToID: toID, ToLabel: label, Skipped: wasSkipped,
		})
	}
	isCarried := func(kind, rawID string) bool {
		id, err := uuid.Parse(rawID)
		return err == nil && carried[kind][id.String()]
	}
	instances := func(fromKind, fromID, fromLabel string, components []domain.ComponentInstance, agregados []domain.ModuleAgregadoInstance) {
		for _, c := range components {
			ref(fromKind, fromID, fromLabel, ComponentResourceKind, c.ComponentID)
		}
		for _, a := range agregados {
			ref(fromKind, fromID, fromLabel, AgregadoResourceKind, a.AgregadoID)
		}
	}

	for i := range catalog.Modules {
		m := &catalog.Modules[i]
		if !isCarried(ModuleResourceKind, m.ID) {
			continue
		}
		ref(ModuleResourceKind, m.ID, m.Code, StructureResourceKind, m.StructureID)
		instances(ModuleResourceKind, m.ID, m.Code, m.Components, m.Agregados)
	}
	for i := range catalog.Structures {
		s := &catalog.Structures[i]
		if !isCarried(StructureResourceKind, s.ID) {
			continue
		}
		instances(StructureResourceKind, s.ID, s.Code, s.Components, s.Agregados)
	}
	for i := range catalog.Agregados {
		a := &catalog.Agregados[i]
		if !isCarried(AgregadoResourceKind, a.ID) {
			continue
		}
		instances(AgregadoResourceKind, a.ID, a.Code, a.Components, nil)
	}
	for i := range catalog.OptionGroups {
		g := &catalog.OptionGroups[i]
		if g.Kind != "agregado" || !isCarried(OptionGroupResourceKind, g.ID) {
			continue
		}
		for _, optionID := range g.OptionIDs {
			ref(OptionGroupResourceKind, g.ID, g.Code, AgregadoResourceKind, optionID)
		}
	}

	if len(dangling) == 0 {
		return nil
	}
	sort.SliceStable(dangling, func(i, j int) bool {
		a, b := dangling[i], dangling[j]
		if a.FromKind != b.FromKind {
			return a.FromKind < b.FromKind
		}
		if a.FromLabel != b.FromLabel {
			return a.FromLabel < b.FromLabel
		}
		if a.ToKind != b.ToKind {
			return a.ToKind < b.ToKind
		}
		return a.ToID < b.ToID
	})
	return &DanglingReleaseReferencesError{References: dangling}
}
