package application

// #1589: a frozen resource pointing at one the release does not carry
// (excluded non-UUID or missing) rejects the gather naming each reference —
// publish and "probar borrador" fail closed.

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

const (
	refsModuleID   = "b0000007-0000-0000-0000-000000000009"
	refsAgregadoID = "a0000009-0000-0000-0000-000000000001"
)

func refsProfile() []domain.HardwareProfile {
	return []domain.HardwareProfile{{
		ID: "a0000010-0000-0000-0000-000000000001", Code: "PERF-X", Name: "X", Revision: "r1", Active: true,
		Items: []domain.HardwareProfileItem{{HardwareID: "a0000003-0000-0000-0000-000000000012", Quantity: 1}},
	}}
}

func refsCatalog(agregadoRef string, agregados ...domain.Agregado) domain.Catalog {
	return domain.Catalog{
		Hardware:  []domain.Hardware{{ID: "a0000003-0000-0000-0000-000000000012", Code: "HW-UUID", Name: "Bisagra", Active: true}},
		Agregados: agregados,
		Modules: []domain.Module{{
			ID: refsModuleID, Code: "MOD-ALA-2P", Name: "Alacena 2P", WidthMm: 800, HeightMm: 720, DepthMm: 320,
			Agregados: []domain.ModuleAgregadoInstance{{AgregadoID: agregadoRef, Quantity: 1}},
		}},
	}
}

func danglingFrom(t *testing.T, err error) []DanglingReleaseReference {
	t.Helper()
	if !errors.Is(err, ErrDanglingReleaseReference) {
		t.Fatalf("want ErrDanglingReleaseReference, got %v", err)
	}
	var typed *DanglingReleaseReferencesError
	if !errors.As(err, &typed) {
		t.Fatalf("want *DanglingReleaseReferencesError, got %T", err)
	}
	return typed.References
}

// The owner's case: MOD-ALA-2P references the legacy agr-<ts> recipe, which
// the release excludes — the gather rejects naming module and recipe.
func TestReleaseRejectsModuleReferencingSkippedAgregado_1589(t *testing.T) {
	legacy := domain.Agregado{ID: "agr-1788636544276-xfbr", Code: "AGR-PUE-ALA-DER", Name: "Puerta alacena der", Version: 3, Active: true}
	inputs, skipped, err := BuildStandardReleaseInputs(refsCatalog(legacy.ID, legacy), nil, refsProfile())
	if inputs != nil {
		t.Fatalf("a rejected gather must return no inputs, got %d", len(inputs))
	}
	if len(skipped) != 1 || skipped[0].ID != legacy.ID {
		t.Fatalf("the skip list must still ride along: %+v", skipped)
	}
	refs := danglingFrom(t, err)
	if len(refs) != 1 {
		t.Fatalf("want 1 dangling reference, got %+v", refs)
	}
	got := refs[0]
	if got.FromKind != ModuleResourceKind || got.FromID != refsModuleID || got.ToKind != AgregadoResourceKind || got.ToID != legacy.ID || !got.Skipped {
		t.Fatalf("dangling = %+v", got)
	}
	msg := err.Error()
	for _, want := range []string{"MOD-ALA-2P", "AGR-PUE-ALA-DER", legacy.ID, "no es UUID"} {
		if !strings.Contains(msg, want) {
			t.Fatalf("error must name %q: %s", want, msg)
		}
	}
}

func TestReleaseRejectsModuleReferencingMissingAgregado_1589(t *testing.T) {
	_, _, err := BuildStandardReleaseInputs(refsCatalog(refsAgregadoID), nil, refsProfile())
	refs := danglingFrom(t, err)
	if len(refs) != 1 || refs[0].Skipped || refs[0].ToID != refsAgregadoID {
		t.Fatalf("dangling = %+v", refs)
	}
	if !strings.Contains(err.Error(), "no existe en el catálogo") {
		t.Fatalf("error must say the recipe does not exist: %s", err)
	}
}

// A UUID recipe referenced by an included module enters the manifest and the
// gather passes — the check never rejects a complete release.
func TestReleaseAcceptsCompleteReferences_1589(t *testing.T) {
	agr := domain.Agregado{ID: refsAgregadoID, Code: "AGR-PUE-ALA", Name: "Puerta alacena", Version: 1, Active: true}
	inputs, _, err := BuildStandardReleaseInputs(refsCatalog(agr.ID, agr), nil, refsProfile())
	if err != nil {
		t.Fatalf("complete release must gather: %v", err)
	}
	found := false
	for _, in := range inputs {
		if in.Kind == AgregadoResourceKind && in.ID.String() == refsAgregadoID {
			found = true
		}
	}
	if !found {
		t.Fatal("the referenced recipe must enter the manifest")
	}
}

// Structures, recipes and kind=agregado option groups are checked too; a
// skipped legacy recipe NOBODY references stays a plain skip (#1185).
func TestReleaseChecksStructureRecipeAndGroupReferences_1589(t *testing.T) {
	agr := domain.Agregado{
		ID: refsAgregadoID, Code: "AGR-CAJ", Name: "Cajón", Version: 1, Active: true,
		Components: []domain.ComponentInstance{{ComponentID: "c0000001-0000-0000-0000-000000000001", Quantity: 1}},
	}
	unreferenced := domain.Agregado{ID: "agr-legacy-unused", Code: "AGR-LEGADO", Name: "Legado", Version: 1}
	catalog := refsCatalog(agr.ID, agr, unreferenced)
	catalog.Structures = []domain.Structure{{
		ID: "d0000001-0000-0000-0000-000000000001", Code: "STR-BASE", Name: "Base", Active: true,
		Components: []domain.ComponentInstance{{ComponentID: "c0000002-0000-0000-0000-000000000002", Quantity: 1}},
	}}
	catalog.OptionGroups = []domain.OptionGroup{
		{ID: "e0000001-0000-0000-0000-000000000001", Code: "CAJON", Name: "Cajón", Kind: "agregado", OptionIDs: []string{agr.ID, "agr-legacy-unused"}},
		{ID: "e0000002-0000-0000-0000-000000000002", Code: "JALADERA", Name: "Jaladera", Kind: "hardware", OptionIDs: []string{"inactive-hw"}},
	}
	_, _, err := BuildStandardReleaseInputs(catalog, nil, refsProfile())
	refs := danglingFrom(t, err)
	got := map[string]bool{}
	for _, r := range refs {
		got[r.FromKind+">"+r.ToID] = true
	}
	for _, want := range []string{
		AgregadoResourceKind + ">c0000001-0000-0000-0000-000000000001",
		StructureResourceKind + ">c0000002-0000-0000-0000-000000000002",
		OptionGroupResourceKind + ">agr-legacy-unused",
	} {
		if !got[want] {
			t.Fatalf("missing dangling %s in %+v", want, refs)
		}
	}
	if got[OptionGroupResourceKind+">inactive-hw"] {
		t.Fatal("hardware groups are out of scope (inactive hardware is excluded by design)")
	}
	if len(refs) != 3 {
		t.Fatalf("want exactly 3 dangling references, got %+v", refs)
	}
}

// "Probar borrador" shows the rejection BEFORE publishing: compile fails with
// the dangling list and the skip report still rides along.
func TestValidateStandardDraftReportsDanglingReferences_1589(t *testing.T) {
	legacy := domain.Agregado{ID: "agr-1788636544276-xfbr", Code: "AGR-PUE-ALA-DER", Name: "Puerta", Version: 3, Active: true}
	catalog := refsCatalog(legacy.ID, legacy)
	store := &stubValidationStore{
		release:  validateTestRelease(),
		profiles: refsProfile(),
		hardware: catalog.Hardware,
		modules:  catalog.Modules,
		agregado: catalog.Agregados,
	}
	report, err := ValidateStandardDraft(context.Background(), store, uuid.MustParse(domain.GraneteStandardDraftReleaseID))
	if err != nil {
		t.Fatalf("validate: %v", err)
	}
	if report.OK || report.Compile.OK {
		t.Fatalf("a dangling reference must fail the dry run: %+v", report.Compile)
	}
	if !strings.Contains(report.Compile.Error, "MOD-ALA-2P") || !strings.Contains(report.Compile.Error, legacy.ID) {
		t.Fatalf("compile error must name module and recipe: %s", report.Compile.Error)
	}
	if len(report.Skipped) != 1 || report.Skipped[0].ID != legacy.ID {
		t.Fatalf("skip report must survive the rejection: %+v", report.Skipped)
	}
}

// Publish never persists a release with dangling references.
func TestPublishStandardReleaseRejectsDanglingReferences_1589(t *testing.T) {
	releaseID := uuid.MustParse(domain.GraneteStandardDraftReleaseID)
	legacy := domain.Agregado{ID: "agr-1788636544276-xfbr", Code: "AGR-PUE-ALA-DER", Name: "Puerta", Version: 3, Active: true}
	store := &stubPublishStore{
		release: &domain.LibraryRelease{
			ID: releaseID, LibraryID: uuid.MustParse(domain.GraneteStandardLibraryID),
			Version: "0.4.0", Status: domain.ReleaseStatusDraft, SchemaVersion: domain.LibraryManifestSchemaVersion,
		},
		profiles: refsProfile(),
		catalog:  refsCatalog(legacy.ID, legacy),
	}
	_, _, err := PublishStandardRelease(context.Background(), store, releaseID, uuid.MustParse("22222222-2222-2222-2222-222222222222"))
	if !errors.Is(err, ErrDanglingReleaseReference) {
		t.Fatalf("publish must fail closed, got %v", err)
	}
	if store.published != nil {
		t.Fatal("a rejected release must never be persisted")
	}
}
