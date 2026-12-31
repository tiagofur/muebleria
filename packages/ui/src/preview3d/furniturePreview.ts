/**
 * #454 («3D sí, receta no») — the 3D view of a furniture whose recipe this
 * workshop does not have: the server resolves it and this module only turns
 * the answer into the shapes the scene already draws. No geometry is computed
 * here; parity with the browser's own resolve is pinned by
 * contracts/furniturePreview3d.contract.json.
 */
import {
  attachHardwareDesignParts,
  attachVisualPins,
  createCatalogVisualAssetLookup,
  projectModuleAssembliesFor3D,
  type AssemblyRejectionReason,
  type Hardware,
  type ModuleAssemblyRejection,
  type ProjectedAssembly,
  type ResolvedBoardPart,
  type ResolvedHardwarePlacement,
  type ResolvedModuleAssembly,
  type VisualAssetLookup,
} from '@granete/domain';
import type { FurniturePreview, FurniturePreviewItem, FurniturePreviewItemRequest } from '@granete/storage';

/** What the server answered for one request; undefined = not answered yet. */
export type FurniturePreviewLookup = (
  request: FurniturePreviewItemRequest,
) => FurniturePreviewItem | undefined;

export const FURNITURE_PREVIEW_LOADING = 'Cargando la vista 3D…';

/** Same furniture, same configuration → same key, whatever the key order. */
export function furniturePreviewKey(request: FurniturePreviewItemRequest): string {
  const d = request.customDims;
  return JSON.stringify([
    request.furnitureDefinitionId,
    request.measurePresetId ?? '',
    d ? [d.widthMm, d.heightMm, d.depthMm] : null,
    Object.entries(request.optionChoices).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    request.baseMode ?? '',
    request.baseClearanceMm ?? null,
  ]);
}

export type DrawableFurniture = {
  readonly parts: readonly ResolvedBoardPart[];
  readonly resolvedHardwarePlacements: readonly ResolvedHardwarePlacement[];
  readonly resolvedAssemblies: readonly ResolvedModuleAssembly[];
  readonly assemblies: readonly ProjectedAssembly[];
  readonly assemblyRejections: readonly ModuleAssemblyRejection[];
};

type Vec3 = readonly [number, number, number];
const vec3 = (v: readonly number[]): Vec3 => [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0];

function toDrawable(
  preview: FurniturePreview,
  hardware: readonly Hardware[],
  visualAssetLookup: VisualAssetLookup,
  availableAssets?: ReadonlySet<string>,
): DrawableFurniture {
  const resolvedAssemblies = preview.assemblies.map((assembly): ResolvedModuleAssembly => ({
    assemblyInstanceId: assembly.assemblyInstanceId,
    agregadoId: assembly.assemblyInstanceId,
    placement: { originMm: vec3(assembly.originMm) },
    isHistorical: false,
    resolvedAssembly: attachVisualPins(
      attachHardwareDesignParts(
        {
          agregadoId: assembly.assemblyInstanceId,
          resolvedDimensionsMm: [0, 0, 0],
          selectedVariants: assembly.heightHardwareIds.map((hardwareId) => ({
            variantSetId: '', hardwareId, nominalDimensionMm: 0,
          })),
          rigidMembers: assembly.members.map((member) => ({
            memberId: member.memberId,
            role: member.role,
            hardwareId: member.hardwareId,
            // Nothing is bought from a drawing.
            bomRole: 'non_purchasing' as const,
            localTransform: {
              translationMm: vec3(member.translationMm),
              basis: { x: vec3(member.basis.x), y: vec3(member.basis.y), z: vec3(member.basis.z) },
            },
            ...(member.hand === 'left' || member.hand === 'right' || member.hand === 'center'
              ? { hand: member.hand }
              : {}),
          })),
          fabricatedComponents: [],
          bomItems: [],
        },
        hardware,
      ),
      visualAssetLookup,
    ),
  }));
  return {
    parts: preview.boards.map((board): ResolvedBoardPart => ({
      id: board.id,
      description: board.name,
      quantity: 1,
      lengthMm: board.lengthMm,
      widthMm: board.widthMm,
      thicknessMm: board.thicknessMm,
      grain: board.grain ? 1 : 0,
      edges: [],
      optionRole: board.optionRole,
      materialId: board.materialId,
      x: board.x, y: board.y, z: board.z,
      rotateX: board.rotateX, rotateY: board.rotateY, rotateZ: board.rotateZ,
      componentPlacement: board.placement as ResolvedBoardPart['componentPlacement'],
    })),
    resolvedHardwarePlacements: preview.hardware.map((placed) => ({
      componentInstanceId: placed.boardId,
      hardwareId: placed.hardwareId,
      localPosition: vec3(placed.positionMm),
      localNormal: vec3(placed.normal),
      standoffMm: placed.standoffMm,
      scale: placed.scale,
      rotationDeg: {
        x: placed.rotationDeg[0] ?? 0, y: placed.rotationDeg[1] ?? 0, z: placed.rotationDeg[2] ?? 0,
      },
    })),
    resolvedAssemblies,
    assemblies: projectModuleAssembliesFor3D(resolvedAssemblies, { availableAssets }),
    assemblyRejections: preview.assemblyRejections.map((rejection) => ({
      assemblyInstanceId: rejection.assemblyInstanceId,
      agregadoId: rejection.agregadoCode,
      agregadoCode: rejection.agregadoCode,
      reason: rejection.reason as AssemblyRejectionReason,
      ...(rejection.bayHeightMm > 0 ? { bayHeightMm: rejection.bayHeightMm } : {}),
    })),
  };
}

// The scene compares arrays by identity: one answer drawn with one hardware
// catalog keeps its shapes across renders (moving a cabinet re-draws nothing).
const drawn = new WeakMap<FurniturePreview, { readonly hardware: readonly Hardware[]; readonly result: DrawableFurniture }>();

export function drawableFurniture(
  preview: FurniturePreview,
  hardware: readonly Hardware[],
  options: { readonly visualAssetLookup?: VisualAssetLookup; readonly availableAssets?: ReadonlySet<string> } = {},
): DrawableFurniture {
  const hit = drawn.get(preview);
  if (hit && hit.hardware === hardware) return hit.result;
  const result = toDrawable(
    preview, hardware,
    options.visualAssetLookup ?? createCatalogVisualAssetLookup(hardware),
    options.availableAssets,
  );
  drawn.set(preview, { hardware, result });
  return result;
}
