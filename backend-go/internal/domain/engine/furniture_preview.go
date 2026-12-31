package engine

// #454 («3D sí, receta no») — the web 3D view of one furniture, resolved by
// the server. A store draws and quotes the factory's furniture without ever
// receiving its recipe, so this answer carries only what a renderer needs:
// placed boxes, their finish and the placed hardware. Formulas, joints,
// drillings, edge banding, purchase quantities and kits never travel here.
//
// It is the SAME resolve as the SketchUp layout (resolveFurnitureLayoutOpts):
// a projection of it, never a second engine.

import (
	"fmt"
	"strings"

	"github.com/tiagofur/muebles-backend/internal/domain"
)

// FurniturePreviewInput is one furniture as a quote line configures it.
type FurniturePreviewInput struct {
	MeasurePresetID string
	CustomDims      *domain.ItemCustomDims
	OptionChoices   map[string]string
	// BaseMode overrides the module's own base treatment; empty = module's.
	BaseMode string
	// BaseClearanceMm is the plinth height of the plan; nil = module's.
	BaseClearanceMm *int
}

// FurniturePreview is the drawable result. Board poses use the web frame:
// x/y/z is the workshop min corner and rotations are Euler XYZ degrees.
type FurniturePreview struct {
	FurnitureDefinitionID string                     `json:"furnitureDefinitionId"`
	WidthMm               int                        `json:"widthMm"`
	HeightMm              int                        `json:"heightMm"`
	DepthMm               int                        `json:"depthMm"`
	BaseMode              string                     `json:"baseMode"`
	BaseClearanceMm       int                        `json:"baseClearanceMm"`
	Boards                []FurniturePreviewBoard    `json:"boards"`
	Hardware              []FurniturePreviewHardware `json:"hardware"`
	Assemblies            []FurniturePreviewAssembly `json:"assemblies"`
	// Notices are ready-to-show warnings: a bay that could not be resolved, a
	// hinge that still sits on a shelf.
	AssemblyRejections []FurniturePreviewRejection `json:"assemblyRejections"`
	HingeNotices       []string                    `json:"hingeNotices"`
}

type FurniturePreviewBoard struct {
	ID          string  `json:"id"`
	Name        string  `json:"name"`
	Placement   string  `json:"placement"`
	OptionRole  string  `json:"optionRole"`
	MaterialID  string  `json:"materialId"`
	Grain       bool    `json:"grain"`
	LengthMm    float64 `json:"lengthMm"`
	WidthMm     float64 `json:"widthMm"`
	ThicknessMm float64 `json:"thicknessMm"`
	X           float64 `json:"x"`
	Y           float64 `json:"y"`
	Z           float64 `json:"z"`
	RotateX     float64 `json:"rotateX"`
	RotateY     float64 `json:"rotateY"`
	RotateZ     float64 `json:"rotateZ"`
}

// FurniturePreviewHardware is one visible piece on a board, in the board's
// local frame (local X = width, Y = thickness, Z = length).
type FurniturePreviewHardware struct {
	BoardID     string     `json:"boardId"`
	HardwareID  string     `json:"hardwareId"`
	PositionMm  [3]float64 `json:"positionMm"`
	Normal      [3]float64 `json:"normal"`
	StandoffMm  float64    `json:"standoffMm"`
	RotationDeg [3]float64 `json:"rotationDeg"`
	Scale       float64    `json:"scale"`
}

// FurniturePreviewAssembly is one placed set of rigid hardware (a drawer's
// runners). Members reference the hardware row; its model is a catalog media.
type FurniturePreviewAssembly struct {
	AssemblyInstanceID string                   `json:"assemblyInstanceId"`
	OriginMm           [3]float64               `json:"originMm"`
	Members            []FurniturePreviewMember `json:"members"`
	// HeightHardwareIDs name the drawer height this bay got: the catalog row
	// whose name the view shows («Cajón M»).
	HeightHardwareIDs []string `json:"heightHardwareIds"`
}

type FurniturePreviewMember struct {
	MemberID      string      `json:"memberId"`
	Role          string      `json:"role"`
	HardwareID    string      `json:"hardwareId"`
	Hand          string      `json:"hand"`
	TranslationMm [3]float64  `json:"translationMm"`
	Basis         LayoutBasis `json:"basis"`
}

// FurniturePreviewRejection says which bay stayed empty and why, without the
// variant list or the recipe diagnostic (those belong to the factory).
type FurniturePreviewRejection struct {
	AssemblyInstanceID string  `json:"assemblyInstanceId"`
	AgregadoCode       string  `json:"agregadoCode"`
	Reason             string  `json:"reason"`
	BayHeightMm        float64 `json:"bayHeightMm"`
}

// ResolveFurniturePreview resolves one furniture for the web 3D view.
func ResolveFurniturePreview(module domain.Module, catalog domain.Catalog, input FurniturePreviewInput) (FurniturePreview, error) {
	w, h, d, ok := PlanFootprintDims(&module, &catalog, strings.TrimSpace(input.MeasurePresetID), input.CustomDims)
	if !ok {
		return FurniturePreview{}, fmt.Errorf("el mueble %q (%s) no tiene medidas válidas para la vista 3D", module.Name, module.Code)
	}
	fd := applyPanelThicknessDims(module, formulaDims{W: w, H: h, D: d}, input.OptionChoices, catalog)

	context := &BaseResolutionContext{BaseMode: input.BaseMode, BaseClearanceMm: input.BaseClearanceMm}
	baseMode := ResolveBaseModeWithContext(module, context)
	clearance := ResolveBaseClearanceWithContext(module, context)
	module.BaseMode = baseMode

	layout, boards, err := resolveFurnitureLayoutOpts(module, catalog,
		&LayoutDims{WidthMm: fd.W, HeightMm: fd.H, DepthMm: fd.D},
		input.OptionChoices, resolveOptions{baseClearanceMm: &clearance})
	if err != nil {
		return FurniturePreview{}, err
	}

	out := FurniturePreview{
		FurnitureDefinitionID: module.ID,
		WidthMm:               fd.W, HeightMm: fd.H, DepthMm: fd.D,
		BaseMode: baseMode, BaseClearanceMm: clearance,
		Boards:             make([]FurniturePreviewBoard, 0, len(boards)),
		Hardware:           make([]FurniturePreviewHardware, 0, len(layout.Hardware)),
		Assemblies:         make([]FurniturePreviewAssembly, 0, len(layout.Assemblies)),
		AssemblyRejections: make([]FurniturePreviewRejection, 0, len(layout.AssemblyRejections)),
		HingeNotices:       []string{},
	}
	for i := range boards {
		board, component := &boards[i], layout.Components[i]
		out.Boards = append(out.Boards, FurniturePreviewBoard{
			ID: board.id, Name: board.name, Placement: board.placement, OptionRole: board.optionRole,
			MaterialID: component.MaterialID, Grain: component.MaterialGrain,
			LengthMm: roundLayoutLengthMm(board.lengthMm), WidthMm: board.widthMm, ThicknessMm: board.thicknessMm,
			X: board.x, Y: board.y, Z: board.z,
			RotateX: board.rotX, RotateY: board.rotY, RotateZ: board.rotZ,
		})
	}
	for _, hw := range layout.Hardware {
		if !hw.boardMount.drawable {
			continue
		}
		out.Hardware = append(out.Hardware, FurniturePreviewHardware{
			BoardID: hw.HostComponentInstanceID, HardwareID: hw.boardMount.hardwareID,
			PositionMm: hw.boardMount.positionMm, Normal: hw.boardMount.normal, StandoffMm: hw.ProjectionMm,
			RotationDeg: hw.boardMount.rotationDeg, Scale: hw.boardMount.scale,
		})
	}
	for _, assembly := range layout.Assemblies {
		out.Assemblies = append(out.Assemblies, previewAssembly(assembly))
	}
	for _, rejection := range layout.AssemblyRejections {
		out.AssemblyRejections = append(out.AssemblyRejections, FurniturePreviewRejection{
			AssemblyInstanceID: rejection.AssemblyInstanceID, AgregadoCode: rejection.AgregadoCode,
			Reason: rejection.Reason, BayHeightMm: rejection.BayHeightMm,
		})
	}
	seen := map[string]bool{}
	for _, notice := range layout.HingeNotices {
		text := notice.Message
		if !seen[text] {
			seen[text] = true
			out.HingeNotices = append(out.HingeNotices, text)
		}
	}
	return out, nil
}

func previewAssembly(assembly LayoutAssembly) FurniturePreviewAssembly {
	origin, _ := assemblyTranslation(assembly)
	out := FurniturePreviewAssembly{
		AssemblyInstanceID: assembly.AssemblyInstanceID,
		OriginMm:           origin,
		Members:            make([]FurniturePreviewMember, 0, len(assembly.RigidMembers)),
		HeightHardwareIDs:  []string{},
	}
	for _, member := range assembly.RigidMembers {
		basis := member.LocalTransform.Basis
		out.Members = append(out.Members, FurniturePreviewMember{
			MemberID: member.MemberID, Role: member.Role, HardwareID: member.HardwareID, Hand: member.Hand,
			TranslationMm: member.LocalTransform.TranslationMm,
			Basis:         LayoutBasis{X: basis.X, Y: basis.Y, Z: basis.Z},
		})
	}
	for _, variant := range assembly.SelectedVariants {
		out.HeightHardwareIDs = append(out.HeightHardwareIDs, variant.HardwareID)
	}
	return out
}
