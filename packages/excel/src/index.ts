/**
 * Excel adapter — Optimizer, hardware list, commercial quote writers.
 */

export const PACKAGE_NAME = '@granete/excel' as const;

export {
  optimizerExport,
  OPTIMIZER_DATA_HEADERS,
} from './optimizerExport';

export {
  hardwareListExport,
  hardwareListExportCsv,
  HARDWARE_LIST_HEADERS,
} from './hardwareListExport';

export {
  commercialQuoteExport,
  type ExactCommercialQuoteExportLine,
  type ExactCommercialQuoteExportModel,
  type ExactCommercialQuoteExportUnit,
} from './commercialQuoteExport';

export {
  paymentReceiptPdfExport,
  paymentReceiptLines,
  formatReceiptMoney,
  type PaymentReceiptPdfInput,
} from './paymentReceiptPdf';

export {
  parsePriceListFile,
  parsePriceListCsv,
  parsePriceListXlsx,
  parseLocaleNumber,
  guessPriceListColumns,
  type ParsedPriceList,
} from './priceListImport';

export {
  commercialQuotePdfExport,
  type CommercialQuotePdfInput,
  type CommercialQuotePdfPhoto,
  type CommercialQuotePdfVariant,
} from './commercialQuotePdf';

export {
  pieceLabelsPdfExport,
  type PieceLabelsPdfInput,
} from './pieceLabelsExport';

export {
  moduleLabelsPdfExport,
  type ModuleLabelsPdfInput,
} from './moduleLabelsExport';

export {
  materialSummaryPdfExport,
  type MaterialSummaryPdfInput,
} from './materialSummaryPdfExport';

export {
  commercialScenarioPdfExport,
  type CommercialScenarioPdfInput,
} from './commercialScenarioPdfExport';


export {
  productionDespiecePdfExport,
  type ProductionDespiecePdfInput,
} from './productionDespiecePdfExport';

export {
  productionCoverPdfExport,
  type ProductionCoverPdfInput,
} from './productionCoverPdfExport';

export {
  cutListExportCsv,
  CUT_LIST_CSV_HEADERS,
  CUT_LIST_CSV_SEPARATOR,
} from './cutListCsvExport';

export {
  assemblySheetsPdfExport,
  type AssemblySheetsPdfInput,
} from './assemblySheetsPdfExport';

export {
  pieceToZpl,
  pieceBatchToZpl,
  moduleToZpl,
  moduleBatchToZpl,
  sanitizeZplText,
  dotsPerMm,
  ZPL_SIZE_PRESETS,
  type ZplSizePreset,
  type ZplDpi,
  type ZplExportOptions,
  type ZplSizeDimensions,
} from './zplLabelExport';

export {
  cutPreviewPdfExport,
  packCutRowsIntoSheets,
  type CutPreviewPdfInput,
} from './cutPreviewPdfExport';

export {
  cutPlanPdfExport,
  type CutPlanPdfExportInput,
} from './cutPlanPdfExport';

export {
  cutListConfigurableCsvExport,
  type CsvDelimiter,
  type CsvOptimizerPreset,
  type CutListCsvExportOptions,
} from './cutListConfigurableCsvExport';

export {
  dxfCutPlanExport,
  generateDxfBySheet,
  generateDxfByPiece,
  type DxfCutPlanExportInput,
  type DxfSheetCutFile,
  type DxfPieceCutFile,
  type GenerateDxfOptions,
} from './dxfCutPlanExport';

export {
  drillingDataExportJson,
  drillingDataExportCsv,
  DRILLING_CSV_HEADERS,
  DRILLING_CSV_SEPARATOR,
} from './partDrillingExport';

export {
  exportWarrantyRefabricationOptimizer,
  warrantyRefabricationFilename,
} from './warrantyRefabricationExport';

export {
  ptxCutPlanExport,
  generatePtxString,
  generatePtxByMaterial,
  type PtxCutPlanExportInput,
  type PtxMaterialCutFile,
} from './ptxCutPlanExport';

export {
  buildActualReadbackTemplate,
  type PtxActualReadback,
  type PtxExpectedReadback,
  type PtxFindingClassification,
  type PtxReadbackComparison,
  type PtxReadbackFinding,
} from './ptxReadback';

export { comparePtxReadback } from './ptxReadbackCompare';

export {
  buildExpectedPtxReadback,
  buildPtxValidationCutPlan,
  buildPtxValidationExportInput,
  serializeExpectedReadback,
  PTX_VALIDATION_FIXTURE_GENERATED_AT,
  PTX_VALIDATION_FIXTURE_ID,
  PTX_VALIDATION_FIXTURE_REVISION,
} from './ptxValidationFixture';

// --- Documented PTX core (#650): typed records, deterministic serializer,
// independent parser/readback, validation and equivalence. Not yet connected
// to CutProgram, the CADmatic profiles or the legacy ptxCutPlanExport. ---
export {
  PTX_GRAIN,
  PTX_PATTERN_TYPE,
  PTX_PARTS_UDI_INFO_COLUMN_COUNT,
  PTX_RECORD_CONTENT_WIDTH,
  PTX_SUPPORTED_CUT_FUNCTION_CODES,
  PTX_TRIM_TYPE,
  PTX_UNITS,
  describePtxCutFunction,
  isDocumentedPtxCutFunctionCode,
  isSupportedPtxCutFunctionCode,
  type PtxBoardRecord,
  type PtxCutRecord,
  type PtxDocument,
  type PtxGrain,
  type PtxHeaderRecord,
  type PtxJobRecord,
  type PtxMaterialRecord,
  type PtxOffcutRecord,
  type PtxPartReference,
  type PtxPartsInfRecord,
  type PtxPartsReqRecord,
  type PtxPartsUdiRecord,
  type PtxPatternRecord,
  type PtxDocumentedPatternType,
  type PtxPatternType,
  type PtxRecord,
  type PtxRecordType,
  type PtxTrimType,
  type PtxUnits,
  type PtxVectorRecord,
} from './ptx/records';
export {
  PtxFormatError,
  serializePtxDocument,
  serializePtxDocumentBytes,
  type PtxFormatErrorCode,
  type PtxSerializationOptions,
} from './ptx/serialize';
export {
  PtxParseError,
  PTX_PARSER_FAMILY_SPECS,
  parsePtxDocumentBytes,
  parsePtxDocumentText,
  parsePtxText,
  type PtxParseErrorCode,
  type PtxParserFamilySpec,
  type PtxRecordsReadback,
} from './ptx/parse';
export {
  PtxDocumentInvalidError,
  assertValidPtxDocument,
  validatePtxDocument,
  type PtxValidationCode,
  type PtxValidationIssue,
} from './ptx/validate';
export { ptxDocumentDifference, ptxDocumentsEqual } from './ptx/equivalence';

// --- Strict Pattern Exchange spec preflight + external-dialect reader (#788,
// r5 groundwork): documented field/index/header limits with primary-source
// locators, an independent bytes-level validator, the fail-closed spec-checked
// serialization boundary, and a tolerant structural reader for external
// evidence files (R2201/R7301 shape). ---
export {
  PTX_SPEC_LIMITS,
  PTX_SPEC_PREFLIGHT_REVISION,
  PtxSpecPreflightError,
  classifyPtxDocumentedEnumSupport,
  ptxSpecPreflightBytes,
  ptxSpecPreflightDocument,
  serializePtxDocumentBytesSpecChecked,
  type PtxSpecCapabilityVerdict,
  type PtxSpecDimLimit,
  type PtxSpecIntEnumLimit,
  type PtxSpecIntFormLimit,
  type PtxSpecIntRangeLimit,
  type PtxSpecIntRangesLimit,
  type PtxSpecIssue,
  type PtxSpecIssueCode,
  type PtxSpecLimit,
  type PtxSpecLimitAuthority,
  type PtxSpecLimitClassification,
  type PtxSpecPreflightRevision,
  type PtxSpecQtyLimit,
  type PtxSpecTextLimit,
} from './ptx/specPreflight';
export {
  PTX_DOCUMENTED_UNMODELED_FAMILIES,
  hasPtxExternalShape,
  parsePtxExternalBytes,
  parsePtxExternalText,
  ptxExternalColumnPresence,
  type PtxDocumentedUnmodeledFamily,
  type PtxExternalCellPresence,
  type PtxExternalHeaderRow,
  type PtxExternalModeledRow,
  type PtxExternalReadback,
  type PtxExternalRow,
  type PtxExternalRowShape,
  type PtxExternalUnmodeledRow,
} from './ptx/externalDialect';

// --- CutProgram → PTX compiler (#650 PR 5): compiles the real optimizer cut
// program into the documented PTX subset above, with an inverse index mapping
// and an independent semantic readback check. Not connected to the productive
// adapter, the download flow or the legacy ptxCutPlanExport. ---
export {
  PtxCompilationError,
  compileCutPlanToPtxDocument,
  ptxAscii,
  ptxDivisionVector,
  ptxPatternTypeForSheet,
  ptxResolveMagnitude,
  ptxStructuralPreorder,
  planCutProgramDivisions,
  planSheetReleases,
  type CompileCutPlanToPtxOptions,
  type CompiledPtxCandidate,
  type PtxCompiledSheetMapping,
  type PtxCompilationErrorCode,
  type PtxCompilationMapping,
  type PtxDivisionPlan,
  type PtxReleasePlan,
} from './ptx/compileCutPlan';
// --- #790 PTX receiver policy: public lab receiver constraints used by the
// compiler/preflight path and downstream machine profile wiring. ---
export {
  HPP250_CAD4_R5_CANDIDATE_POLICY_ID,
  HPP250_CAD4_R5_CANDIDATE_RECEIVER_POLICY,
  HPP250_CAD4_R5_LAB_RECEIVER_POLICY,
  PTX_RECEIVER_FIELD_SOURCE,
  requiredReceiverNumber,
  type PtxReceiverFieldSource,
  type PtxReceiverMaterialFieldName,
  type PtxReceiverMaterialFieldPolicies,
  type PtxReceiverNumberFieldPolicy,
  type PtxReceiverPolicy,
  type PtxReceiverRecordFamily,
  type PtxReceiverRecordShapePolicy,
} from './ptx/receiverPolicy';
// --- #789 frozen label projection per physical piece (PARTS_INF/UDI source):
// the ONLY L1/L2/W1/W2 → EDGE1..4 translation site, the D<hex12> CNC drawing
// reference and the barcode policy. Pure projection inputs — the compiler
// never consults the catalog/BOM to complete label data. #793 adds the
// productive mapping from the neutral frozen ManufacturingLabelProjection. ---
export {
  PTX_CNC_DRAWING_REF_NAMESPACE,
  PTX_EDGE_COLUMN_BY_WORKSHOP_SIDE,
  buildPtxPartLabelData,
  buildPtxPartLabels,
  ptxBarcodeToken,
  ptxCncDrawingRef,
  ptxPartLabelsFromManufacturingProjection,
  type PtxPartLabelData,
  type PtxPartLabelInput,
  type PtxPartLabelUnitContext,
} from './ptx/partLabels';
export {
  verifyCutPlanPtxReadback,
  type CutPlanPtxReadbackIssue,
} from './ptx/verifyCutPlanPtxReadback';
// --- #792 CADLink .RLT result evidence: versioned documented error catalog,
// fail-closed three-integer parser and the Granete diagnosis that preserves
// field/line verbatim (no invented field-name mapping). LAB/offline only —
// no CADLink execution, no support claim. ---
export {
  CADLINK_ERROR_CATALOG_V1,
  CadlinkRltParseError,
  cadlinkErrorCatalogEntry,
  classifyCadlinkRlt,
  diagnoseCadlinkRlt,
  parseCadlinkRlt,
  ptxLineCandidatesAt,
  type CadlinkErrorCatalog,
  type CadlinkErrorCatalogEntry,
  type CadlinkErrorCatalogScope,
  type CadlinkRltDiagnosis,
  type CadlinkRltLineCandidateContext,
  type CadlinkRltLineIndexingAssumption,
  type CadlinkRltOutcome,
  type CadlinkRltParseErrorCode,
  type CadlinkRltResult,
} from './ptx/cadlinkRlt';
// --- #792 reproducible CADLink field pack: identity pins are REQUIRED from
// the caller (#793 supplies the productive r5 ones; tests use LAB_TEST_ONLY),
// every gate (parse/validate/spec/readback/receiver policy/pictures) blocks
// before a single file exists, and the pack output is byte-deterministic. ---
export {
  analyzeCadlinkFieldResult,
  buildCadlinkFieldPack,
  cadlinkFieldPackIdentityPinsFromSelection,
  CadlinkFieldPackError,
  type CadlinkFieldExpectedIdentity,
  type CadlinkFieldPack,
  type CadlinkFieldPackBuildInput,
  type CadlinkFieldPackErrorCode,
  type CadlinkFieldPackFile,
  type CadlinkFieldPackIdentityPins,
  type CadlinkFieldPackPicture,
  type CadlinkFieldResultAnalysis,
} from './ptx/cadlinkFieldPack';



// --- Machine output adapters and profiles (#351 foundation) ---
export {
  canonicalProfileData,
  CLIENT_A_BHX050_PROFILE,
  CLIENT_A_HPP250_PROFILE,
  MPR_WOODWOP_PROFILE,
  PTX_CADMATIC_3_PROFILE,
  PTX_CADMATIC_4_CANDIDATE_PROFILE,
  PTX_CADMATIC_4_R3_PROFILE,
  PTX_CADMATIC_4_R4_PROFILE,
  PTX_CADMATIC_4_R5_PROFILE,
  PTX_CADMATIC_4_R6_PROFILE,
  PTX_CADMATIC_4_PROFILE,
  PTX_CADMATIC_5_PROFILE,
  PTX_COMPILER_REQUIRED_DIMENSIONS,
  PTX_COMPILER_R4_REQUIRED_DIMENSIONS,
  PTX_COMPILER_R5_REQUIRED_DIMENSIONS,
  PTX_COMPILER_R6_REQUIRED_DIMENSIONS,
  PTX_GENERIC_PROFILE,
  SAW_HOMAG_PROFILE,
  type ClientMachineProfileData,
} from './machines/profiles';

export {
  PTX_POSTPROCESSOR_ADAPTER,
  PTX_ADAPTER_1_3_0_HISTORICAL_IDENTITY,
  PTX_ADAPTER_1_4_0_HISTORICAL_IDENTITY,
  PTX_ADAPTER_IMPLEMENTATION_DESCRIPTOR,
  PTX_ADAPTER_INDUSTRIAL_CONTRACT,
  PTX_CANDIDATE_TITLE,
  PTX_R5_FIELD_TEST_TITLE,
  PTX_R6_FIELD_TEST_TITLE,
  isCadmatic4R5,
  isCadmatic4R6,
  isCadmatic4ProductiveRoute,
  profileUsesDocumentedPtxCompiler,
  resolvePtxCompilerRoute,
  type PtxCompilerRouteConfig,
  type PtxResolvedCuttingJob,
} from './machines/ptxAdapter';
export { SAW_POSTPROCESSOR_ADAPTER, SAW_ADAPTER_IMPLEMENTATION_DESCRIPTOR } from './machines/sawAdapter';
export {
  WOODWOP_MPR_POSTPROCESSOR_ADAPTER,
  MPR_ADAPTER_IMPLEMENTATION_DESCRIPTOR,
  serializeMprPerPiece,
  describeMachiningOperations,
  describeUnrepresentableOperations,
  type MprOperationKind,
  type MprPieceArtifact,
} from './machines/woodWopMprAdapter';
export {
  KDT_POSTPROCESSOR_ADAPTER,
  KDT_ADAPTER_IMPLEMENTATION_DESCRIPTOR,
  serializePerPiece,
  describeKdtOperations,
  describeUnrepresentableKdtOperations,
  type KdtOperationKind,
  type KdtPieceArtifact,
} from './machines/kdtAdapter';

// #995 K3-parity / #1070: the browser gate reads the downloaded KDT programs
// back independently (same readback standard as the PTX flow's #650 parser).
export {
  parseKdtPanelBytes,
  type KdtParsedDocument,
  type KdtParsedPanel,
} from './machines/kdt/parse';

export {
  generateMachineArtifact,
  manifestComparisonKey,
  type MachineArtifactBundle,
  type MachineArtifactRequest,
} from './machines/machineArtifacts';

export {
  buildClientValidationPack,
  type ClientValidationPack,
  type GeneratedPackEntry,
  type NotGeneratedPackEntry,
} from './machines/clientPack';

export {
  buildFixtureCuttingJob,
  buildFixtureCuttingJobPartialProvenance,
  buildFixtureMachiningJob,
  FIXTURE_CUTTING_JOB_ID,
  FIXTURE_MACHINING_JOB_ID,
} from './machines/machineOutputFixtures';

export {
  KNOWN_MACHINE_PROFILES,
  KNOWN_OUTPUT_PROFILES,
  evaluateSelectedCuttingOutputReadiness,
  resolveManufacturingOutputTarget,
} from './machines/outputSelectionResolver';

export {
  generateSelectedCuttingOutput,
  generateSelectedMachiningOutput,
  kdtArtifactFileName,
  mprArtifactFileName,
  machineOutputBlockerMessageEs,
} from './machines/outputSelectionResolver';
export {
  formatPlanDate,
  parseSvg,
  pdfSafeText,
  planSheetFooterCells,
  planSheetPdfExport,
  sheetTransform,
  PLAN_PDF_PAGE,
  type PlanSheetMeasureIntent,
  type PlanSheetPdfFooter,
  type PlanSheetPdfInput,
  type PlanSheetPdfSheet,
  type SheetTransform,
  type SvgNode,
} from './planSheetPdfExport';
