export {
  ModuleScene3D,
  canUseWebGL,
  type ModuleScene3DProps,
} from './ModuleScene3D';
export {
  FurnitureScene3D,
  type FurnitureScene3DProps,
  type FurnitureSceneModule,
  type FurnitureSceneWall,
  type SceneLightingMode,
  type PaintSurface,
  type PaintDrop,
} from './FurnitureScene3D';
export {
  HardwareMesh,
  degToRad,
  hardwarePlacementPosition,
  hardwarePlacementRotation,
  normalOrientationQuaternion,
  resolveHardwareGeometry,
  DEFAULT_KNOB_DIAMETER_MM,
  DEFAULT_BAR_LENGTH_MM,
  DEFAULT_BAR_DIAMETER_MM,
  DEFAULT_PROJECTION_MM,
  type HardwareGeometry,
} from './HardwareMesh';
export {
  DEFAULT_SCENE_LIGHTING_MODE,
  CATALOG_PHOTO_BACKGROUND,
  planSceneLighting,
  boardPhysicalResponse,
} from './sceneLighting';
export {
  PartInspector,
  type PartInspectorProps,
} from './PartInspector';
export {
  PartList,
  type PartListProps,
} from './PartList';
export {
  boardPartToVisual,
  boardPartsToVisuals,
  colorForMaterialId,
  colorForOptionRole,
  materialColorMap,
  materialTextureMap,
  resolveMaterialSurface,
  resolvePartColor,
  sceneFraming,
  cameraPositionForView,
  DEFAULT_MATERIAL_SURFACE_MODE,
  DEFAULT_TEXTURE_TILE_MM,
  type BoardColorMode,
  type BoardPartVisual,
  type MaterialColorLookup,
  type MaterialSurfaceMode,
  type MaterialTextureEntry,
  type MaterialTextureLookup,
} from './boardPartVisual';
export {
  grainUvRepeat,
  parseHexColor,
  GRAIN_TILE_MM,
} from './grainTexture';
export {
  PaintModeField,
  type PaintModeFieldProps,
} from './PaintModeField';
export {
  MaterialSurfaceModeField,
  type MaterialSurfaceModeFieldProps,
} from './MaterialSurfaceModeField';
export {
  layoutProjectRun,
  PROJECT_RUN_GAP_MM,
  DEFAULT_MODULE_FOOTPRINT_MM,
  type ModuleFootprint,
  type PlacedModuleFootprint,
  type ProjectLayoutResult,
} from './project3dLayout';
export {
  FurniturePreviewSourceProvider,
  useFurniturePreviews,
  type FurniturePreviewSource,
} from './furniturePreviewSource';
export type { FurniturePreviewLookup } from './furniturePreview';
export {
  furniturePreviewRequests,
  resolveProject3DPreview,
  resolveModuleHardwarePlacements,
  resolveModuleAssemblies,
  type Project3DPreviewResult,
  type ProjectModule3DInstance,
  type ResolveProject3DOptions,
} from './project3dPreview';
export {
  BoardMesh,
  type BoardMeshProps,
} from './BoardMesh';
export {
  AssemblyMesh,
  assemblyTransformToThreeMatrix4,
  assemblyPoseToThree,
  composeFullVisualTransform,
  type AssemblyMeshProps,
  type ThreePose,
} from './AssemblyMesh';
export {
  assemblyMemberSelectionEquals,
  describeAssemblyRenderStatus,
  findSelectedAssemblyMember,
  type AssemblyMemberSelection,
  type AssemblyRenderStatusLabel,
  type AssemblyRenderStatusTone,
  type ResolvedAssemblyMemberSelection,
} from './assemblyMemberSelection';
export {
  AssemblyMemberInspector,
  type AssemblyMemberInspectorProps,
} from './AssemblyMemberInspector';
export { type ModelFormat } from './ModelExporter';
export { downloadBlob, sanitizeFilename } from './exportModel';
export {
  CATALOG_PHOTO_PNG_MIME,
  canvasToPngBlob,
  captureScenePngFile,
  downloadPngFile,
  findSceneCanvas,
  pngBlobToFile,
} from './captureScenePng';
export {
  type GlbAssetSource,
  GlbAssetLoadError,
  GlbSceneCache,
  cloneGlbScene,
  createAssetSpaceSwapGroup,
  glbToAssetMmMatrix4,
  normalizeGlbSceneToAssetMm,
  type GlbRepresentationRef,
} from './glbSceneCache';
export {
  HardwareGlbMesh,
  type HardwareGlbLoadStatus,
  type HardwareGlbMeshProps,
} from './HardwareGlbMesh';
export {
  GlbAssetSourceProvider,
  type GlbAssetAuthority,
  useGlbAssetAuthority,
  useGlbAssetSource,
  createWindowSeamGlbAssetSource,
} from './glbAssetSourceContext';
