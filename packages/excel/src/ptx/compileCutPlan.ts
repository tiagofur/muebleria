/**
 * CutProgram → PtxDocument compiler (#650 PR 5).
 *
 * Compiles the REAL guillotine cut program carried by a CutPlan (the same
 * program that feeds the React preview and the cutting instructions since
 * #654/#655) into the documented PTX subset implemented by the #656 core.
 * executeCutProgram is the only geometric authority: nothing is re-optimized,
 * no cut tree is rebuilt from piece coordinates, and every emitted magnitude
 * comes from the executed trace.
 *
 * Dependency direction (02_plan_de_implementacion.md, Entrega B):
 *   @granete/domain CutPlan/CutProgram → this compiler → PtxDocument → ptx core.
 * The domain never imports this package. This module is NOT connected to the
 * productive adapter, the download button or the legacy ptxCutPlanExport
 * serializer, it reads no MachineProfile/CADmatic profile, and it claims no
 * CADmatic 4 compatibility (field validation stays NOT_TESTED/notClaimed).
 *
 * Documented candidate decisions (the contract of the emitted bytes — checked
 * by verifyCutPlanPtxReadback and by tests; none is a receiver-verified claim):
 *
 * - One JOBS row for the whole plan, built only from stable plan fields
 *   (projectId): no clock, no timestamps, and the receiver-unknown optionals
 *   (ORD_DATE, OPT_PARAM, SAW_PARAM, CUT_TIME, WASTE_PCNT) stay EMPTY.
 *   HEADER.TITLE comes verbatim from options.title (caller labels the
 *   candidate, e.g. LAB_FIXTURE NOT_MACHINE_VALIDATED). One BOARDS + one
 *   PATTERNS row per sheet (one board per cycle, no pattern compression —
 *   QTY_RUN/QTY_CYCLES/MAX_BOOK all 1), so two stock formats of the same
 *   material yield 1 MATERIALS row + 2 BOARDS rows. MATERIALS rows per
 *   distinct material code. PARTS_REQ rows per placed piece with QTY_REQ=1:
 *   no type aggregation, so piece identity survives for labels.
 *
 * - CUTS rows: one per program division, emitted in STRUCTURAL PREORDER of
 *   the division tree (kept subtree first, then the rest subtree) with
 *   CUT_INDEX = 1..N in that row order — CUT_INDEX is structure/nesting.
 *   SEQUENCE carries the EXECUTION order (division.order) independently, so
 *   row order and operational order are never conflated: when a program
 *   interleaves subtrees, SEQUENCE is non-monotonic across rows exactly like
 *   the dossier fragment 03 (STRIP_B has SEQUENCE=2 while its CUT_INDEX
 *   comes after strip A's children). Release rows (remnants and rest-side
 *   pieces) follow the division rows with SEQUENCE=0 and QTY_RPT=0: they
 *   attribute production without inventing a new saw pass (fragment 04).
 *   Exact-fit terminals never get a fictitious row: the piece is referenced
 *   by the producing division that actually made it available.
 *
 * - FUNCTION policy. The cut phase of a division is the staging generation of
 *   its parent region: the staging root (the raw board, or the r3 usable
 *   root after the trim projection) is generation 1; a division over a
 *   generation-g region is a phase-g pass; the kept child moves to generation
 *   g+1 while the rest child stays at g (material still on the bench is not
 *   re-staged). This reproduces the dossier exercise: strip separation =
 *   phase 1 (fn 1), in-strip cuts = phase 2 (fn 2, CUT_B/CUT_C), the
 *   separated block reprocessed at phase 3 (fn 3, CUT_D) — including an X
 *   pass at phase 3 (fn 3, never fn 1 "for being on X"). Phases ≤ 2 emit the
 *   axis role (axis y → 1 rip, axis x → 2 cross); phase 3 emits 3. Phase > 3
 *   fails closed: code 4 waits for an explicit phase-4 fixture (#656
 *   records.ts).
 *
 * - Trims/refilados. TWO revision policies, selected by
 *   options.supportsPositiveTrim (the profile declares it as a dimension):
 *   - r2 (false/absent, the historical bytes): any positive trim fails
 *     closed with ptx_compile.trim_unsupported — the 90..99 codes stay
 *     disabled and no unequivocal documented trim→head mapping exists.
 *   - r3 (#661, true — 04_contrato_r3_refilados.md): the perimeter trim
 *     prefix (chain of divisions with trim=true from the raw board to ONE
 *     usable root) is projected to MATERIALS.TRIM_FRIP/VRIP/FXCT/VXCT —
 *     each the TOTAL margin including kerf, mapped by executed
 *     axis + leadingBand on the fixed frame (y+leading→FRIP, y+far→VRIP,
 *     x+leading→FXCT, x+far→VXCT; TRIM_TYPE=1, no initial rotation,
 *     VECTORS off). TRIM_HEAD/TRIM_FRCT/TRIM_VRCT stay ABSENT (G3: no
 *     override is derived from the four margins; absent ≠ 0). The
 *     productive subtree is compiled relative to the usable root with
 *     staging reset (usable root = phase 1), so CUTS.DIMENSION stays
 *     relative (G1) and no trim pass is emitted as a CUTS row (G4). Every
 *     non-conforming shape fails closed with a specific trim_* code.
 *
 * - PATTERNS.TYPE: 0 (longitudinal rip staging) when the first productive
 *   division advances along y, 4 (cutting only, no staging claim)
 *   otherwise. Types 1/2/3 (turn/heads) are never claimed — the r3 fixed
 *   frame is expressed through TRIM_TYPE + MATERIALS.TRIM_*, never through
 *   an initial board rotation.
 *
 * - MATERIALS: THICK/BOOK/KERF_RIP/KERF_XCT are mandatory from the real plan
 *   (missing thickness fails closed; no hardcoded 4/18 mm); both kerf fields
 *   stay separate fields fed from Granete's single saw configuration, and
 *   every division kerf must equal config.sawKerfMm or compilation fails.
 *   Pattern Exchange documents BOOK/MAX_BOOK as max sheets per book /
 *   cutting-height capacity. Historical candidates keep BOOK=1/MAX_BOOK=1;
 *   a receiver policy may pin BOOK and require PATTERNS.MAX_BOOK coherence.
 *   RULE1..4 stay EMPTY by default: their per-class receiver semantics
 *   are a documented §9 ambiguity. TRIM_* are empty under r2 and carry the
 *   r3 projected margins (or stay absent per side without a trim pass).
 *
 * - Quantization: decimalPlaces is explicit and every magnitude must be
 *   exactly representable at that resolution, absorbing IEEE-754 arithmetic
 *   noise only (relative 1e-9, the domain's policy). A value that does not
 *   fit the configured resolution fails closed
 *   (ptx_compile.magnitude_not_representable) — never silently rounded.
 *
 * - Determinism: a pure function of (cutPlan, options) — no clock, no
 *   randomness, no new UUIDs, stable iteration orders; Map insertion order
 *   is only used where the emitted arrays are the authoritative form.
 *
 * - ASCII policy, two explicit groups. CRITICAL IDENTITY (material codes,
 *   any key that groups MATERIALS or resolves mappings, PARTS_REQ.CODE):
 *   must already be printable ASCII — non-ASCII or empty values FAIL CLOSED
 *   with ptx_compile.identity_not_ascii (field, original value, entity) so
 *   two industrial entities can never merge into one filtered
 *   representation ('MDFÁ' and 'MDF' both filtering to 'MDF' is a bug, not
 *   a sanitization). An empty partCode gets the explicit technical code
 *   PART-<n> (piece identity is the placement ref, never the display code).
 *   AUXILIARY TEXT (descriptions, COMMENT, display names): filtered to
 *   printable ASCII deterministically; a required field that comes out
 *   empty fails closed instead of being silently renamed.
 */

import { executeCutProgram, ValidationError } from '@granete/domain';
import type {
  CutPlan,
  CutPlanSheet,
  CutProgramTrace,
  CutProgramTraceDivision,
} from '@granete/domain';
import {
  PTX_GRAIN,
  PTX_PATTERN_TYPE,
  PTX_UNITS,
  type PtxDocument,
  type PtxGrain,
  type PtxOffcutRecord,
  type PtxPartReference,
  type PtxPartsInfRecord,
  type PtxPartsUdiRecord,
  type PtxPatternType,
  type PtxRecord,
  type PtxTrimType,
  type PtxVectorRecord,
} from './records';
import type { PtxPartLabelData } from './partLabels';
import type { ScopedRegionRef } from './scopedRegionRef';
import { PtxDocumentInvalidError, validatePtxDocument } from './validate';
import { PTX_SPEC_PREFLIGHT_REVISION, ptxSpecPreflightDocument } from './specPreflight';
import {
  PTX_RECEIVER_FIELD_SOURCE,
  PTX_RECEIVER_GEOMETRY_TRIM_FIELDS,
  PTX_RECEIVER_REQUIRED_MATERIAL_FIELDS,
  optionalReceiverExpectedNumber,
  requiredReceiverNumber,
  type PtxReceiverMaterialFieldName,
  type PtxReceiverPolicy,
} from './receiverPolicy';

// ---------------------------------------------------------------------------
// Public contract
// ---------------------------------------------------------------------------

export interface CompileCutPlanToPtxOptions {
  /** HEADER.VERSION — documented PTX file version (examples use 1). Never derived from the controller name. */
  readonly headerVersion: number;
  /** HEADER.ORIGIN — carried verbatim; affects VECTORS semantics (S03 territory). */
  readonly headerOrigin: number;
  /** HEADER.TRIM_TYPE — 0 waste first, 1 fixed trim first. */
  readonly trimType: PtxTrimType;
  /** HEADER.TITLE — caller-supplied candidate label (e.g. LAB_FIXTURE NOT_MACHINE_VALIDATED). Printable ASCII, non-empty. */
  readonly title: string;
  /** Fixed decimal resolution every magnitude must be exactly representable at; pass the same value when serializing. */
  readonly decimalPlaces: number;
  /** Emit one VECTORS row per division (absolute cut lines, top-left origin). Default false. */
  readonly includeVectors?: boolean;
  /**
   * r3 candidate policy (#661, 04_contrato_r3_refilados.md). When true the
   * compiler enables the evidenced subset: perimeter trims are projected to
   * MATERIALS.TRIM_* (fixed frame, TRIM_TYPE=1, no initial rotation), the
   * productive subtree is compiled from the usable root (generation 1), the
   * event scheduler assigns SEQUENCE, and eligible rest-side phase-2
   * remnants become physical FUNCTION 92 + Xn passes. When false/absent the
   * historical r2 behavior applies unchanged: any positive trim fails closed
   * with ptx_compile.trim_unsupported and releases stay QTY_RPT=0 rows.
   */
  readonly supportsPositiveTrim?: boolean;
  /**
   * r4 candidate policy (#781): emit the evidenced OFFCUTS.OFC_QTY column
   * (field samples R2201/R7301) with value 1 — every emitted OFFCUTS record
   * represents exactly one physical remnant in this subset. r2/r3 rows keep
   * ending at WIDTH and stay byte-exact.
   */
  readonly offcutsWithQuantity?: boolean;
  /**
   * r4 candidate policy (#781): declare every OFFCUTS record BEFORE the
   * PATTERNS/CUTS blocks, matching the field-observed dialect so no CUTS row
   * references an Xn declared later in the byte stream (single-pass reader
   * safety). r2/r3 keep OFFCUTS after the CUTS blocks.
   */
  readonly offcutsBeforePatterns?: boolean;
  /**
   * r4 candidate policy (#781): emit NO Xn marker rows outside FUNCTION 92.
   * Non-92 remnants are represented by their OFFCUTS record only (no
   * pseudo-physical QTY_RPT=0/SEQUENCE=0 pass) — the field samples show Xn
   * exclusively on FUNCTION 92 rows. Rest-side PIECE releases keep their
   * attribution row (they reference a PARTS_REQ index, not Xn).
   */
  readonly offcutCutMarkers?: 'function92-only';
  /**
   * r4 candidate policy (#781): PARTS_REQ.CODE is the workshop manufacturing
   * code — the placed piece's clean labelRef (`MOD-XXX[-Ln]-Pnn[-Cn]`,
   * resolveCleanPieceCode authority, one code per physical piece) instead of
   * the raw template partCode. pieceRef/id (joins, provenance) is NOT
   * affected. Requires partCodeMaxLength; codes exceeding it or colliding
   * across PARTS_REQ rows fail closed (part_code_too_long /
   * part_code_duplicate) — never truncated.
   */
  readonly partCodeAuthority?: 'workshop-labelref';
  /** Hard length limit for PARTS_REQ.CODE under partCodeAuthority (r4: 50). */
  readonly partCodeMaxLength?: number;
  /**
   * r5 spec preflight (#788): when 'pattern-exchange-v1', the compiled
   * document must ALSO pass the strict Pattern Exchange limit validator
   * (documented text/index/header limits with primary-source locators)
   * before compilation can return. Fail-closed on the FIRST violating
   * candidate bytes: nothing is truncated, renamed or silently repaired —
   * ptx_compile.spec_preflight_failed carries the ptx_spec.* issues. r2/r3/r4
   * do not set it (frozen history: their 31/43-char TITLEs are exactly what
   * this gate exists to block for future revisions). The serialized-bytes
   * side of the same boundary is serializePtxDocumentBytesSpecChecked.
   */
  readonly strictSpecPreflight?: typeof PTX_SPEC_PREFLIGHT_REVISION;
  /**
   * r5 label projection (#789): one frozen PtxPartLabelData per PHYSICAL
   * piece, keyed by manufacturingPartCode. When present, the compiler emits
   * one PARTS_INF row per PARTS_REQ row immediately after the PARTS_REQ
   * block (the PARTS_REQ→PARTS_INF adjacency is RECEIVER_EVIDENCED on
   * R2201/R7301; the rest of the family order stays this revision's dialect
   * — a full reorder belongs to the #790 receiver profile). The serializer
   * NEVER consults any other source: cells are a pure projection of the
   * label entry. Requires partCodeAuthority 'workshop-labelref' (the key IS
   * the PARTS_REQ.CODE authority); a label without a matching placed piece,
   * a placed piece without a label, or an ambiguous DRAWING/BARCODE1 token
   * fails closed (label_* codes) — nothing is dropped, merged or renamed.
   */
  readonly partLabels?: readonly PtxPartLabelData[];
  /**
   * r5 structural PARTS_UDI rows (#789): emit one PARTS_UDI row per placed
   * piece carrying the projection's INFO1 picture reference (when present)
   * and otherwise EMPTY INFO cells. This models the family's PRESENCE
   * (documented INFO1..60 shape) without inventing semantics: the compact
   * edge encoding observed in the field samples (e.g. `2WE2LE`) is UNKNOWN
   * and is never generated. The final receiver policy is #790.
   */
  readonly partsUdi?: 'structural';
  /**
   * r5 PARTS_REQ dimensions policy (#789): absent preserves historical
   * placement dimensions byte-for-byte. The r5 label route may explicitly
   * request part-local pre-rotation cut dimensions; rotated optimizer pieces
   * then swap placed length/width back to the part-local cut frame without
   * recalculating edge-band deduction.
   */
  readonly partsReqDimensionPolicy?: 'placement' | 'part-local-pre-rotation-cut';
  /**
   * r5 receiver profile (#790): gated receiver-specific PTX shaping. The
   * compiler consumes only the executable policy contract (sources, record
   * shape and constraints); receiver ids and receiver-specific values live in
   * receiverPolicy.ts.
   */
  readonly receiverPolicy?: PtxReceiverPolicy;
  /**
   * r6 (#1769): only longitudinal-rip-first sheets (PATTERNS.TYPE 0), the
   * shape of every crosscut-free pattern in the customer's samples. A sheet
   * whose first productive division is a crosscut fails closed — the plan
   * must be re-optimized with the output selected (the optimizer then keeps
   * only rip-first strategies). TYPE 4 is never emitted.
   */
  readonly patternTypePolicy?: 'longitudinal-rip-only';
  /**
   * r6 (#1769): record shapes of the sanitized customer samples —
   * JOBS.STATUS = 1 (the job carries its optimised patterns) and CUTS rows
   * without a part leave QTY_PARTS absent. The matching serializer row shape
   * (`rowShape: 'field-sample-v1'`) trims trailing empty cells and keeps the
   * four PARTS_UDI INFO cells the samples carry.
   */
  readonly fieldSampleShape?: 'hpp250-samples-v1';
}

/** Per-sheet slice of the inverse table linking durable identities to local PTX indexes. */
export interface PtxCompiledSheetMapping {
  readonly sheetIndex: number;
  readonly boardIndex: number;
  readonly patternIndex: number;
  readonly patternType: PtxPatternType;
  /** cutId → CUT_INDEX of the division row. */
  readonly cutIndexByCutId: ReadonlyMap<string, number>;
  /** CUT_INDEX → cutId (position i holds cutIndex i+1) — structural preorder order. */
  readonly cutIdByCutIndex: readonly string[];
  /** released leaf regionId → CUT_INDEX of its release row. */
  readonly releaseCutIndexByRegionId: ReadonlyMap<string, number>;
  /** remnant regionId → OFFCUTS index referenced as Xn. */
  readonly offcutIndexByRegionId: ReadonlyMap<string, number>;
}

/** Inverse table: durable plan identities ↔ local PTX indexes (02 plan, "tabla inversa"). */
export interface PtxCompilationMapping {
  readonly jobIndex: number;
  /** sanitized material code → MAT_INDEX */
  readonly materialIndexByCode: ReadonlyMap<string, number>;
  /** placed piece id → PARTS_REQ PART_INDEX */
  readonly partIndexByPieceRef: ReadonlyMap<string, number>;
  /** PART_INDEX → placed piece id (position i holds partIndex i+1). */
  readonly pieceRefByPartIndex: readonly string[];
  /**
   * #789 label projection inverse: PART_INDEX → the frozen label data that
   * produced its PARTS_INF row (position i holds partIndex i+1). Entries are
   * undefined when the compilation carried no partLabels option — the array
   * itself is undefined then (nothing to audit).
   */
  readonly partLabelByPartIndex?: readonly (PtxPartLabelData | undefined)[];
  /** OFFCUT_INDEX → sheet-scoped remnant identity (position i holds offcutIndex i+1). */
  readonly offcutRegionRefByOffcutIndex: readonly ScopedRegionRef[];
  /** PTN_INDEX → sheetIndex (position i holds patternIndex i+1). */
  readonly sheetIndexByPatternIndex: readonly number[];
  readonly sheets: readonly PtxCompiledSheetMapping[];
}

export interface CompiledPtxCandidate {
  readonly document: PtxDocument;
  readonly mapping: PtxCompilationMapping;
}

export type PtxCompilationErrorCode =
  | 'ptx_compile.options_invalid'
  | 'ptx_compile.no_sheets'
  | 'ptx_compile.missing_cut_program'
  | 'ptx_compile.nesting_not_representable'
  | 'ptx_compile.program_invalid'
  | 'ptx_compile.phase_unsupported'
  | 'ptx_compile.pattern_crosscut_first_unsupported'
  | 'ptx_compile.trim_unsupported'
  | 'ptx_compile.trim_frame_unsupported'
  | 'ptx_compile.trim_structure_invalid'
  | 'ptx_compile.trim_mapping_ambiguous'
  | 'ptx_compile.trim_geometry_mismatch'
  | 'ptx_compile.offcut_release_92_unsupported'
  | 'ptx_compile.offcut_release_duplicate'
  | 'ptx_compile.kerf_not_uniform'
  | 'ptx_compile.magnitude_not_representable'
  | 'ptx_compile.identity_not_ascii'
  | 'ptx_compile.part_code_missing'
  | 'ptx_compile.part_code_too_long'
  | 'ptx_compile.part_code_duplicate'
  | 'ptx_compile.label_invalid'
  | 'ptx_compile.label_code_duplicate'
  | 'ptx_compile.label_code_unknown'
  | 'ptx_compile.label_missing'
  | 'ptx_compile.label_drawing_duplicate'
  | 'ptx_compile.label_barcode_duplicate'
  | 'ptx_compile.spec_preflight_failed'
  | 'ptx_compile.material_thickness_missing'
  | 'ptx_compile.material_conflict'
  | 'ptx_compile.material_without_boards'
  | 'ptx_compile.piece_ref_duplicate'
  | 'ptx_compile.piece_grain_invalid'
  | 'ptx_compile.piece_unattributable'
  | 'ptx_compile.remnant_unattributable'
  | 'ptx_compile.leaf_without_placement'
  | 'ptx_compile.placement_without_leaf';

export class PtxCompilationError extends Error {
  constructor(
    readonly code: PtxCompilationErrorCode,
    message: string,
    readonly context: Record<string, unknown> = {},
  ) {
    super(`${message} [${code}]`);
    this.name = 'PtxCompilationError';
  }
}

// ---------------------------------------------------------------------------
// Shared helpers (pure; the readback verifier reuses the documented contract)
// ---------------------------------------------------------------------------

/** Filters to printable ASCII (32..126). AUXILIARY text only — never identity (see requireAsciiIdentity). */
export function ptxAscii(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code >= 32 && code <= 126) out += ch;
  }
  return out;
}

/**
 * CRITICAL IDENTITY gate: a value that groups MATERIALS, resolves mappings or
 * feeds a contractual CODE column must already be printable ASCII. Filtering
 * it would silently merge distinct industrial entities ('MDFÁ' and 'MDF' both
 * becoming 'MDF'), so non-ASCII or empty values fail closed with the field,
 * the original value and the affected entity.
 */
function requireAsciiIdentity(
  value: string,
  field: string,
  entity: Record<string, unknown>,
): string {
  if (value === '' || !isPrintableAscii(value)) {
    throw new PtxCompilationError(
      'ptx_compile.identity_not_ascii',
      `Identidad crítica '${field}' no es ASCII de impresión: rechazada en vez de mutilarse`,
      { ...entity, field, value },
    );
  }
  return value;
}

/**
 * Resolves a magnitude at the configured resolution: returns the exact
 * decimal when the value is representable, absorbing IEEE-754 arithmetic
 * noise only (relative 1e-9, the domain's policy). A value that genuinely
 * does not fit the resolution fails closed — the compiler never rounds a
 * measure into representability.
 */
export function ptxResolveMagnitude(
  value: number,
  decimalPlaces: number,
  field: string,
): number {
  if (!Number.isFinite(value)) {
    throw new PtxCompilationError(
      'ptx_compile.magnitude_not_representable',
      `${field} no es finito`,
      { field, value },
    );
  }
  const factor = 10 ** decimalPlaces;
  const snapped = Math.round(value * factor) / factor;
  if (Math.abs(snapped - value) > 1e-9 * Math.max(1, Math.abs(value))) {
    throw new PtxCompilationError(
      'ptx_compile.magnitude_not_representable',
      `${field}=${value} no es representable en ${decimalPlaces} decimal(es); cuantiza el plan o sube la resolución`,
      { field, value, decimalPlaces },
    );
  }
  return snapped;
}

/** Cut phase / FUNCTION plan of one executed trace division (documented staging model). */
export interface PtxDivisionPlan {
  readonly division: CutProgramTraceDivision;
  /** Staging phase: 1 for usable-root-level passes, +1 per kept-side nesting level. */
  readonly phase: number;
  /** Emitted CUTS.FUNCTION: phases ≤ 2 by axis role (y→1 rip, x→2 cross), phase 3 → 3. */
  readonly functionCode: number;
  /** Piece isolated on the kept side, referenced by the division's main row. */
  readonly keptPieceRef?: string;
  /** Piece isolated on the rest side (only when the kept side is also a piece). */
  readonly restPieceRef?: string;
}

// ---------------------------------------------------------------------------
// r3 trim projection (#661 — 04_contrato_r3_refilados.md §3/§5)
// ---------------------------------------------------------------------------

/** The four evidenced MATERIALS.TRIM_* slots plus the never-override recut trio. */
export interface PtxMaterialTrims {
  /** Fixed rip trim (near y side) — total margin including kerf. */
  readonly trimFrip?: number;
  /** Minimum/falling-waste rip trim (far y side). */
  readonly trimVrip?: number;
  /** Fixed crosscut trim (near x side). */
  readonly trimFxct?: number;
  /** Minimum/falling-waste crosscut trim (far x side). */
  readonly trimVXct?: number;
  /** G3: never derived from the four margins — absent means no override. */
  readonly trimHead?: number;
  readonly trimFrct?: number;
  readonly trimVrct?: number;
}

/**
 * r3 PTX projection of one executed program (contract §5 "Proyección
 * requerida"): the perimeter trim prefix becomes MATERIALS.TRIM_* and the
 * productive CUTS start at the single usable root. The CutProgram itself is
 * never modified — this is a read-only view over the executed trace.
 */
export interface PtxTrimPlan {
  /** Kept region after the trim prefix (the raw board when no trims exist). */
  readonly usableRootRegionId: string;
  /** Trim margins in millimetres (totals including kerf); absent = no such pass. */
  readonly materialTrims: PtxMaterialTrims;
  /** cutIds of the divisions INSIDE the usable-root subtree (compiled as CUTS). */
  readonly productiveDivisionIds: readonly string[];
}

/**
 * Projects the executed trace into the r3 PTX view. Fail-closed per contract
 * §3.3/§7: the trims must form the structural perimeter prefix
 * (raw board → trim chain → ONE usable root), every discarded band must be
 * liberated waste, the fixed frame admits exactly one margin per side, and
 * all sheets of one material must agree (checked by the caller).
 *
 * The side authority is the executed geometry (axis + leadingBand), never
 * the cutId name: axis y + leadingBand → TRIM_FRIP (near/fixed-first),
 * axis y + far side → TRIM_VRIP, axis x + leadingBand → TRIM_FXCT,
 * axis x + far side → TRIM_VXCT. Each margin is parentExtent − keptExtent
 * from the executed trace — the TOTAL including the kerf (G4: never the
 * solid remainder alone, never the margin plus a second kerf).
 */
export function planSheetTrimProjection(trace: CutProgramTrace): PtxTrimPlan {
  const divisionByParent = new Map<string, CutProgramTraceDivision>();
  for (const division of trace.divisions) {
    divisionByParent.set(division.parentRegionId, division);
  }
  const terminalByRegion = new Map(trace.terminals.map((terminal) => [terminal.regionId, terminal]));

  // 1. Walk the trim chain from the raw board: consecutive trim divisions,
  //    each consuming the previous kept region, until a productive division
  //    (or a leaf) is reached — that kept region is the usable root.
  const chain: CutProgramTraceDivision[] = [];
  let current = trace.boardRegionId;
  for (;;) {
    const division = divisionByParent.get(current);
    if (!division || division.trim !== true) break;
    chain.push(division);
    current = division.keptRegionId;
  }
  const usableRootRegionId = current;

  // 2. Every trim division must sit in that chain. A trim deeper in the
  //    productive tree (or inside a discarded band) has no evidenced mapping.
  const chainCutIds = new Set(chain.map((division) => division.cutId));
  for (const division of trace.divisions) {
    if (division.trim === true && !chainCutIds.has(division.cutId)) {
      throw new PtxCompilationError(
        'ptx_compile.trim_structure_invalid',
        'División de trim fuera del prefijo perimetral: la proyección r3 sólo soporta la cadena de refilos desde el tablero crudo hasta una única raíz útil',
        { cutId: division.cutId, parentRegionId: division.parentRegionId },
      );
    }
  }

  // 3. Each discarded band must be liberated waste: the trim strip leaves the
  //    bench with its pass, which is what makes TRIM_* the honest projection.
  for (const division of chain) {
    if (division.restRegionId === undefined) continue;
    const terminal = terminalByRegion.get(division.restRegionId);
    if (!terminal || terminal.kind !== 'waste' || terminal.liberated !== true) {
      throw new PtxCompilationError(
        'ptx_compile.trim_structure_invalid',
        'La banda descartada por un refilo no es desperdicio liberado: no se proyecta a MATERIALS.TRIM_* material que permanece en la mesa',
        { cutId: division.cutId, restRegionId: division.restRegionId },
      );
    }
  }

  // 4. Defensive closure: everything outside the usable-root subtree must be
  //    exactly the chain bands (already validated above). The executed tree
  //    makes other shapes impossible; the check keeps the projection honest
  //    against future structural changes.
  const subtree = new Set<string>([usableRootRegionId]);
  const productiveDivisions = trace.divisions.filter((division) => division.trim !== true);
  for (const division of trace.divisions) {
    if (chainCutIds.has(division.cutId)) continue;
    if (subtree.has(division.parentRegionId)) {
      subtree.add(division.keptRegionId);
      if (division.restRegionId) subtree.add(division.restRegionId);
    }
  }
  for (const division of trace.divisions) {
    if (chainCutIds.has(division.cutId)) continue;
    if (!subtree.has(division.parentRegionId)) {
      throw new PtxCompilationError(
        'ptx_compile.trim_structure_invalid',
        'División productiva fuera de la raíz útil proyectada',
        { cutId: division.cutId, parentRegionId: division.parentRegionId },
      );
    }
  }

  // 5. Map each chain trim to its fixed-frame slot. Two trims competing for
  //    one side cannot be expressed as the single fixed margin PTX declares:
  //    that needs a frame transform (e.g. PATTERNS.TYPE=1) r3 does not
  //    implement → trim_frame_unsupported.
  const slotOrder: { readonly key: 'frip' | 'vrip' | 'fxct' | 'vxct'; readonly divisions: { readonly cutId: string; readonly marginMm: number }[] }[] = [
    { key: 'frip', divisions: [] },
    { key: 'vrip', divisions: [] },
    { key: 'fxct', divisions: [] },
    { key: 'vxct', divisions: [] },
  ];
  const slotOf = (division: CutProgramTraceDivision): 'frip' | 'vrip' | 'fxct' | 'vxct' =>
    division.axis === 'y'
      ? division.leadingBand
        ? 'frip'
        : 'vrip'
      : division.leadingBand
        ? 'fxct'
        : 'vxct';
  for (const division of chain) {
    const parentExtentMm =
      division.axis === 'x' ? division.parentRect.lengthMm : division.parentRect.widthMm;
    const marginMm = parentExtentMm - division.keptExtentMm;
    if (!Number.isFinite(marginMm) || marginMm <= 0) {
      throw new PtxCompilationError(
        'ptx_compile.trim_geometry_mismatch',
        'Margen de refilo no representable desde la geometría ejecutada (parentExtent − keptExtent)',
        { cutId: division.cutId, parentExtentMm, keptExtentMm: division.keptExtentMm },
      );
    }
    slotOrder.find((slot) => slot.key === slotOf(division))!.divisions.push({
      cutId: division.cutId,
      marginMm,
    });
  }
  for (const slot of slotOrder) {
    if (slot.divisions.length > 1) {
      throw new PtxCompilationError(
        'ptx_compile.trim_frame_unsupported',
        'Dos o más refilos del mismo lado del frame fijo: expresarlos exigiría una transformación de frame (PATTERNS.TYPE=1) no implementada en r3',
        {
          slot: slot.key,
          cutIds: slot.divisions.map((entry) => entry.cutId),
          marginsMm: slot.divisions.map((entry) => entry.marginMm),
        },
      );
    }
  }

  const marginBySlot = new Map(slotOrder.map((slot) => [slot.key, slot.divisions[0]?.marginMm]));
  const materialTrims: PtxMaterialTrims = {
    trimFrip: marginBySlot.get('frip'),
    trimVrip: marginBySlot.get('vrip'),
    trimFxct: marginBySlot.get('fxct'),
    // Field name is trimVXct (capital X per the PTX dictionary); never a
    // zero-fill: a side without a trim pass stays absent (undefined ≠ 0).
    trimVXct: marginBySlot.get('vxct'),
  };

  return {
    usableRootRegionId,
    materialTrims,
    productiveDivisionIds: productiveDivisions.map((division) => division.cutId),
  };
}

/**
 * Deterministic PTX event schedule for the r3 candidate (#661 contract §6.3).
 * r2 reused division.order as SEQUENCE; r3 adds physical FUNCTION 92 events,
 * so SEQUENCE must come from an explicit schedule: every productive division
 * keeps its relative execution order, and each 92 release is inserted
 * immediately after its producer phase-2 pass — which also places it before
 * every dependent recut (a recut of the producer's kept region always
 * executes after the producer). Sequences are contiguous 1..M.
 */
export interface PtxExecutionEvent {
  readonly eventId: string;
  readonly type: 'division' | 'offcut_release';
  /** Division cutId (type 'division') or released leaf regionId (type 'offcut_release'). */
  readonly sourceId: string;
  readonly sequence: number;
}

export interface PtxExecutionSchedule {
  readonly events: readonly PtxExecutionEvent[];
  /** cutId → SEQUENCE for productive divisions. */
  readonly sequenceByCutId: ReadonlyMap<string, number>;
  /** Released leaf regionId → SEQUENCE for FUNCTION 92 events. */
  readonly sequenceByRegionId: ReadonlyMap<string, number>;
}

export function schedulePtxExecutionEvents(
  executionPlans: readonly PtxDivisionPlan[],
  releases: readonly PtxReleasePlan[],
): PtxExecutionSchedule {
  const releaseByProducer = new Map<string, PtxReleasePlan[]>();
  for (const release of releases) {
    if (release.offcutRelease92 !== true) continue;
    const producerCutId = releaseByProducerKey(release);
    if (!producerCutId) {
      throw new PtxCompilationError(
        'ptx_compile.offcut_release_92_unsupported',
        'Release 92 sin división productora identificada: el scheduler no puede ordenar el evento físico',
        { regionId: release.regionId },
      );
    }
    const list = releaseByProducer.get(producerCutId) ?? [];
    list.push(release);
    releaseByProducer.set(producerCutId, list);
  }

  const events: PtxExecutionEvent[] = [];
  const sequenceByCutId = new Map<string, number>();
  const sequenceByRegionId = new Map<string, number>();
  let sequence = 0;
  for (const plan of executionPlans) {
    sequence += 1;
    sequenceByCutId.set(plan.division.cutId, sequence);
    events.push({
      eventId: `division:${plan.division.cutId}`,
      type: 'division',
      sourceId: plan.division.cutId,
      sequence,
    });
    for (const release of releaseByProducer.get(plan.division.cutId) ?? []) {
      sequence += 1;
      sequenceByRegionId.set(release.regionId, sequence);
      events.push({
        eventId: `offcut_release:${release.regionId}`,
        type: 'offcut_release',
        sourceId: release.regionId,
        sequence,
      });
    }
  }
  const scheduled92 = [...sequenceByRegionId.keys()];
  if (scheduled92.length !== releases.filter((release) => release.offcutRelease92 === true).length) {
    throw new PtxCompilationError(
      'ptx_compile.offcut_release_92_unsupported',
      'Una release 92 no pudo programarse después de su productor phase-2',
      { scheduled: scheduled92 },
    );
  }
  return { events, sequenceByCutId, sequenceByRegionId };
}

/** The producer cutId of a 92 release (set by planSheetReleases). */
function releaseByProducerKey(release: PtxReleasePlan): string | undefined {
  return release.producerCutId;
}

/**
 * Staging generations: the staging root (the raw board, or the usable root
 * after the r3 trim projection) is generation 1; dividing a generation-g
 * region is a phase-g pass; the kept child moves to g+1 while the rest child
 * stays at g. Matches the dossier exercise where the strip remainder keeps
 * receiving phase-2 crosscuts and only the separated block is reprocessed at
 * phase 3 — an X pass at phase 3 is FUNCTION 3, never FUNCTION 1.
 *
 * Divisions whose parent is not in the generation map (the r3 trim prefix:
 * their regions were projected to MATERIALS.TRIM_*) are skipped — projected
 * trims never consume PTX staging phases (#661 contract §5 rule 5).
 */
export function planCutProgramDivisions(
  trace: CutProgramTrace,
  usableRootRegionId: string = trace.boardRegionId,
): readonly PtxDivisionPlan[] {
  const generation = new Map<string, number>([[usableRootRegionId, 1]]);
  const pieceByRegion = new Map<string, string>();
  for (const terminal of trace.terminals) {
    if (terminal.kind === 'piece' && terminal.pieceRef) {
      pieceByRegion.set(terminal.regionId, terminal.pieceRef);
    }
  }

  const plans: PtxDivisionPlan[] = [];
  for (const division of trace.divisions) {
    const parentGeneration = generation.get(division.parentRegionId);
    if (parentGeneration === undefined) {
      // Outside the staged subtree: the r3 trim prefix (or a region consumed
      // by an earlier failed shape — the projection rejects those first).
      continue;
    }
    const phase = parentGeneration;
    if (phase > 3) {
      throw new PtxCompilationError(
        'ptx_compile.phase_unsupported',
        `La división requiere fase ${phase}; el subconjunto PTX soportado llega a la fase 3 (la fase 4 espera un fixture explícito)`,
        { cutId: division.cutId, phase },
      );
    }
    const functionCode = phase <= 2 ? (division.axis === 'y' ? 1 : 2) : 3;
    generation.set(division.keptRegionId, parentGeneration + 1);
    if (division.restRegionId) {
      generation.set(division.restRegionId, phase);
    }
    plans.push({
      division,
      phase,
      functionCode,
      keptPieceRef: pieceByRegion.get(division.keptRegionId),
      restPieceRef: division.restRegionId ? pieceByRegion.get(division.restRegionId) : undefined,
    });
  }
  return plans;
}

/**
 * Structural preorder of the division tree: kept subtree first, then the
 * rest subtree, from the staging root (the usable root when the r3 trim
 * projection applies). CUT_INDEX follows this order; SEQUENCE carries the
 * scheduled execution order instead — the two coincide on simple fixtures
 * but are derived independently (dossier fragment 03).
 */
export function ptxStructuralPreorder(
  trace: CutProgramTrace,
  usableRootRegionId: string = trace.boardRegionId,
): readonly CutProgramTraceDivision[] {
  const divisionByParentRegion = new Map<string, CutProgramTraceDivision>();
  for (const division of trace.divisions) {
    divisionByParentRegion.set(division.parentRegionId, division);
  }
  const out: CutProgramTraceDivision[] = [];
  const visit = (regionId: string): void => {
    const division = divisionByParentRegion.get(regionId);
    if (!division) return;
    out.push(division);
    visit(division.keptRegionId);
    if (division.restRegionId) visit(division.restRegionId);
  };
  visit(usableRootRegionId);
  const expectedCount = trace.divisions.filter((division) => division.trim !== true).length;
  if (out.length !== expectedCount) {
    throw new PtxCompilationError(
      'ptx_compile.program_invalid',
      'El árbol de divisiones productivas no es alcanzable desde la raíz de staging',
      { divisions: expectedCount, reachable: out.length },
    );
  }
  return out;
}

/**
 * PATTERNS.TYPE policy: longitudinal rip staging (0) when the first
 * productive division advances along y; cutting only (4) otherwise. Turn and
 * heading types (1/2/3) are never claimed — with trims included, the r3
 * fixed frame is expressed through TRIM_TYPE + MATERIALS.TRIM_*, not through
 * an initial board rotation.
 */
export function ptxPatternTypeForSheet(trace: CutProgramTrace): PtxPatternType {
  const first = trace.divisions.find((division) => division.trim !== true);
  return first && first.axis === 'y'
    ? PTX_PATTERN_TYPE.longitudinalRip
    : PTX_PATTERN_TYPE.cuttingOnly;
}

/**
 * VECTORS geometry of a division: the cut line at the kerf-band edge away
 * from the kept region, spanning the parent region on the other axis,
 * converted to the top-left origin convention (yTop = boardWidth − yBottom).
 * HEADER.ORIGIN is carried verbatim as the caller's declared convention.
 */
export function ptxDivisionVector(
  division: CutProgramTraceDivision,
  boardWidthMm: number,
  decimalPlaces: number,
): Pick<PtxVectorRecord, 'xStart' | 'yStart' | 'xEnd' | 'yEnd'> {
  const resolve = (value: number, field: string) =>
    ptxResolveMagnitude(value, decimalPlaces, `VECTORS.${field}`);
  const parent = division.parentRect;
  const band = division.kerfBandRect;
  if (division.axis === 'x') {
    const x = division.leadingBand ? band.xMm : band.xMm + band.lengthMm;
    return {
      xStart: resolve(x, 'X'),
      yStart: resolve(boardWidthMm - parent.yMm, 'Y_START'),
      xEnd: resolve(x, 'X'),
      yEnd: resolve(boardWidthMm - (parent.yMm + parent.widthMm), 'Y_END'),
    };
  }
  const y = division.leadingBand ? band.yMm : band.yMm + band.widthMm;
  return {
    xStart: resolve(parent.xMm, 'X_START'),
    yStart: resolve(boardWidthMm - y, 'Y'),
    xEnd: resolve(parent.xMm + parent.lengthMm, 'X_END'),
    yEnd: resolve(boardWidthMm - y, 'Y'),
  };
}

// ---------------------------------------------------------------------------
// Internal compilation state
// ---------------------------------------------------------------------------

interface MaterialRow {
  readonly code: string;
  readonly thicknessMm: number;
  index: number;
  hasBoards: boolean;
}

/** A leaf released by a dedicated row: remnants (Xn) and rest-side pieces. */
export interface PtxReleasePlan {
  readonly regionId: string;
  readonly kind: 'offcut' | 'part';
  readonly pieceRef?: string;
  /** Extent of the released leaf along its producing division's axis. */
  readonly dimensionMm: number;
  readonly functionCode: number;
  /** cutId of the producing division (attribution + scheduler anchor). */
  readonly producerCutId?: string;
  /**
   * r3 only (#661 contract §6.2): true when this release is the demonstrated
   * physical FUNCTION 92 pass — a rest-side remnant of a phase-2/FUNCTION-2
   * producer whose kept side carries productive content. Emitted with
   * QTY_RPT=1, QTY_PARTS absent and a scheduled positive SEQUENCE.
   */
  readonly offcutRelease92?: boolean;
}

/**
 * Leaves that need a dedicated release row: every remnant/offcut terminal
 * (production attribution via Xn, dossier fragment 04) and a piece isolated
 * on the rest side of a division whose kept side is also a piece (the main
 * row already references the kept one). Exact-fit terminals never get a
 * fictitious row — the producing division's row carries the reference.
 *
 * Under the r3 policy (`offcutRelease92: true`) a remnant additionally
 * becomes a physical FUNCTION 92 pass when ALL of the demonstrated subset
 * holds (contract §6.2): rest side of its producer, producer at phase 2 with
 * FUNCTION 2 (cross), extent over the producer axis known, and productive
 * content (a consuming division or a piece) on the kept side. Every other
 * remnant keeps the r2 QTY_RPT=0/SEQUENCE=0 representation — never silently
 * converted.
 */
export function planSheetReleases(
  trace: CutProgramTrace,
  plans: readonly PtxDivisionPlan[],
  options?: { readonly offcutRelease92?: boolean },
): readonly PtxReleasePlan[] {
  const planByLeafRegion = new Map<string, PtxDivisionPlan>();
  for (const plan of plans) {
    planByLeafRegion.set(plan.division.keptRegionId, plan);
    if (plan.division.restRegionId) {
      planByLeafRegion.set(plan.division.restRegionId, plan);
    }
  }
  const productiveCutIds = new Set(plans.map((plan) => plan.division.cutId));

  const releases: PtxReleasePlan[] = [];
  for (const terminal of trace.terminals) {
    const producing = planByLeafRegion.get(terminal.regionId);
    if (!producing) {
      // Only child regions can be attributed leaves; the board itself can
      // never be "produced" by a pass, so a board-level terminal cannot be
      // referenced by any CUTS row. Trim bands are liberated waste and are
      // projected to MATERIALS.TRIM_* — they never reach this loop as
      // remnants/pieces (the projection rejects anything else).
      if (terminal.kind === 'remnant') {
        throw new PtxCompilationError(
          'ptx_compile.remnant_unattributable',
          'Retazo terminal sin división productora: ninguna fila CUTS puede referenciarlo',
          { regionId: terminal.regionId },
        );
      }
      if (terminal.kind === 'piece') {
        throw new PtxCompilationError(
          'ptx_compile.piece_unattributable',
          'Pieza terminal sin división productora: no se crea una fila CUTS ficticia para asignarle PART_INDEX',
          { regionId: terminal.regionId, pieceRef: terminal.pieceRef },
        );
      }
      continue;
    }
    const division = producing.division;
    const isKept = division.keptRegionId === terminal.regionId;
    const restExtentMm =
      division.axis === 'x' ? division.restRect?.lengthMm : division.restRect?.widthMm;

    if (terminal.kind === 'remnant') {
      releases.push({
        regionId: terminal.regionId,
        kind: 'offcut',
        dimensionMm: isKept ? division.keptExtentMm : restExtentMm!,
        functionCode: producing.functionCode,
        producerCutId: producing.division.cutId,
        offcutRelease92:
          options?.offcutRelease92 === true &&
          isOffcutRelease92Eligible(trace, producing, { isKept, restExtentMm: restExtentMm! })
            ? true
            : undefined,
      });
      continue;
    }
    if (
      terminal.kind === 'piece' &&
      !isKept &&
      producing.keptPieceRef !== undefined &&
      producing.restPieceRef === terminal.pieceRef
    ) {
      releases.push({
        regionId: terminal.regionId,
        kind: 'part',
        pieceRef: terminal.pieceRef,
        dimensionMm: restExtentMm!,
        functionCode: producing.functionCode,
        producerCutId: producing.division.cutId,
      });
    }
  }
  return releases;
}

/**
 * FUNCTION 92 eligibility (contract §6.2 — every condition must hold):
 * 1. rest-side terminal of the producer (kept side is something else);
 * 2. producer at PTX phase 2 with normal FUNCTION 2 (cross);
 * 3. extent over the producer axis known (solid rest exists);
 * 4. productive content on the other side: the producer's kept region is
 *    consumed by another division or is a piece — a kept remnant/waste means
 *    the "offcut" is not a by-product of productive cutting;
 * 5. producer itself is a compiled (productive) division — projected trim
 *    passes never release offcuts;
 * 6. Xn uniqueness is enforced by the caller (offcut_release_duplicate).
 */
function isOffcutRelease92Eligible(
  trace: CutProgramTrace,
  producing: PtxDivisionPlan,
  measures: { readonly isKept: boolean; readonly restExtentMm: number },
): boolean {
  if (measures.isKept) return false;
  if (producing.phase !== 2 || producing.functionCode !== 2) return false;
  if (!Number.isFinite(measures.restExtentMm) || measures.restExtentMm <= 0) return false;
  const keptRegionId = producing.division.keptRegionId;
  const keptHasDivision = trace.divisions.some(
    (division) => division.trim !== true && division.parentRegionId === keptRegionId,
  );
  const keptIsPiece = trace.terminals.some(
    (terminal) => terminal.regionId === keptRegionId && terminal.kind === 'piece',
  );
  return keptHasDivision || keptIsPiece;
}

interface CompiledSheet {
  readonly sheet: CutPlanSheet;
  readonly trace: CutProgramTrace;
  /** Division plans in STRUCTURAL PREORDER (emission order for CUT_INDEX). */
  readonly plans: readonly PtxDivisionPlan[];
  readonly releases: readonly PtxReleasePlan[];
  /** r3 projection of the perimeter trims (usable root + MATERIALS.TRIM_*). */
  readonly trimPlan: PtxTrimPlan;
  /** r3 event schedule (sequence per division / per 92 release); undefined under r2 policy. */
  readonly schedule?: PtxExecutionSchedule;
}

function assertSheetCompilable(sheet: CutPlanSheet): void {
  if (sheet.strategy === 'cnc-nesting') {
    throw new PtxCompilationError(
      'ptx_compile.nesting_not_representable',
      'Hoja CNC nesting no representable en PTX guillotina: dibujar rectángulos no demuestra guillotinabilidad',
      { sheetIndex: sheet.sheetIndex },
    );
  }
  if (!sheet.cutProgram) {
    throw new PtxCompilationError(
      'ptx_compile.missing_cut_program',
      'Hoja sin programa de cortes: no se compila un árbol inventado desde coordenadas de piezas',
      { sheetIndex: sheet.sheetIndex },
    );
  }
}

function compileSheet(
  sheet: CutPlanSheet,
  kerfMm: number,
  options: CompileCutPlanToPtxOptions,
): CompiledSheet {
  assertSheetCompilable(sheet);
  let trace: CutProgramTrace;
  try {
    trace = executeCutProgram(sheet.cutProgram!);
  } catch (error) {
    if (error instanceof ValidationError) {
      throw new PtxCompilationError(
        'ptx_compile.program_invalid',
        `El programa de la hoja no ejecuta: ${error.message}`,
        { sheetIndex: sheet.sheetIndex, cause: error.context },
      );
    }
    throw error;
  }

  const r3TrimPolicy = options.supportsPositiveTrim === true;
  let trimPlan: PtxTrimPlan;
  if (r3TrimPolicy) {
    // r3: project the perimeter trim prefix to MATERIALS.TRIM_* and compile
    // the productive subtree from the usable root. Fail-closed shapes throw
    // specific trim_* codes from the planner.
    trimPlan = planSheetTrimProjection(trace);
  } else {
    const trimDivisions = trace.divisions.filter((division) => division.trim);
    if (trimDivisions.length > 0) {
      // Trim/refilado policy (r2, unchanged): the 90..99 codes are unsupported
      // and no unequivocal documented trim→head mapping exists — fail closed
      // instead of guessing, dropping, zero-filling or duplicating them.
      throw new PtxCompilationError(
        'ptx_compile.trim_unsupported',
        'El plan incluye refilados positivos y el candidato PTX todavía no tiene mapping documentado para pasadas de trim (90..99 deshabilitados); configura trim = 0',
        {
          sheetIndex: sheet.sheetIndex,
          trimCutIds: trimDivisions.map((division) => division.cutId),
        },
      );
    }
    trimPlan = planSheetTrimProjection(trace);
  }

  for (const division of trace.divisions) {
    if (Math.abs(division.kerfMm - kerfMm) > 1e-9 * Math.max(1, kerfMm)) {
      throw new PtxCompilationError(
        'ptx_compile.kerf_not_uniform',
        'Kerf de división distinto del kerf del plan: MATERIALS declara un único kerf',
        {
          sheetIndex: sheet.sheetIndex,
          cutId: division.cutId,
          divisionKerfMm: division.kerfMm,
          planKerfMm: kerfMm,
        },
      );
    }
  }

  const placedRefs = new Set(sheet.pieces.map((piece) => piece.id));
  const leafRefs = new Set<string>();
  for (const terminal of trace.terminals) {
    if (terminal.kind !== 'piece') continue;
    leafRefs.add(terminal.pieceRef!);
    if (!placedRefs.has(terminal.pieceRef!)) {
      throw new PtxCompilationError(
        'ptx_compile.leaf_without_placement',
        'Hoja de pieza del programa sin colocación correspondiente en la hoja',
        { sheetIndex: sheet.sheetIndex, pieceRef: terminal.pieceRef, regionId: terminal.regionId },
      );
    }
  }
  for (const piece of sheet.pieces) {
    if (!leafRefs.has(piece.id)) {
      throw new PtxCompilationError(
        'ptx_compile.placement_without_leaf',
        'Pieza colocada sin hoja de pieza en el programa ejecutado',
        { sheetIndex: sheet.sheetIndex, pieceRef: piece.id },
      );
    }
  }

  // Staging resets at the usable root under r3: projected trims never consume
  // PTX phases, so the first productive pass is phase 1 again.
  const executionPlans = planCutProgramDivisions(trace, trimPlan.usableRootRegionId);
  const planByCutId = new Map(executionPlans.map((plan) => [plan.division.cutId, plan]));
  const plans = ptxStructuralPreorder(trace, trimPlan.usableRootRegionId).map(
    (division) => planByCutId.get(division.cutId)!,
  );
  const releases = planSheetReleases(trace, executionPlans, {
    offcutRelease92: r3TrimPolicy,
  });

  let schedule: PtxExecutionSchedule | undefined;
  if (r3TrimPolicy) {
    schedule = schedulePtxExecutionEvents(executionPlans, releases);
  }

  return { sheet, trace, plans, releases, trimPlan, schedule };
}

function materialCodeOf(sheet: CutPlanSheet): string {
  return requireAsciiIdentity(sheet.materialCode, 'material code', {
    sheetIndex: sheet.sheetIndex,
    materialCode: sheet.materialCode,
  });
}

/** Piece material identity: the piece's own code, or the sheet's when absent. */
function pieceMaterialCodeOf(piece: { readonly materialCode?: string }, sheet: CutPlanSheet): string {
  return piece.materialCode !== undefined
    ? requireAsciiIdentity(piece.materialCode, 'piece material code', {
        sheetIndex: sheet.sheetIndex,
        materialCode: piece.materialCode,
      })
    : materialCodeOf(sheet);
}

function registerMaterial(
  materials: Map<string, MaterialRow>,
  code: string,
  thicknessMm: number | undefined,
  context: Record<string, unknown>,
): void {
  if (thicknessMm === undefined || !Number.isFinite(thicknessMm) || thicknessMm <= 0) {
    throw new PtxCompilationError(
      'ptx_compile.material_thickness_missing',
      'Espesor industrial obligatorio ausente: no hay espesor por defecto en el candidato PTX',
      { ...context, code },
    );
  }
  const existing = materials.get(code);
  if (existing) {
    if (Math.abs(existing.thicknessMm - thicknessMm) > 1e-9 * Math.max(1, thicknessMm)) {
      throw new PtxCompilationError(
        'ptx_compile.material_conflict',
        'Mismo código de material con espesores distintos: identidades de stock separadas requeridas',
        { ...context, code, existingThicknessMm: existing.thicknessMm, thicknessMm },
      );
    }
    return;
  }
  materials.set(code, { code, thicknessMm, index: 0, hasBoards: false });
}

function grainOf(grain: number, context: Record<string, unknown>): PtxGrain {
  if (grain === 0) return PTX_GRAIN.free;
  if (grain === 1) return PTX_GRAIN.length;
  throw new PtxCompilationError(
    'ptx_compile.piece_grain_invalid',
    'Valor de veta no representable en el diccionario PTX',
    { ...context, grain },
  );
}

function isPrintableAscii(value: string): boolean {
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code < 32 || code > 126) return false;
  }
  return true;
}

function receiverPolicyOptionError(message: string, context: Record<string, unknown>): never {
  throw new PtxCompilationError('ptx_compile.options_invalid', message, context);
}

function validateReceiverPolicyOption(policy: PtxReceiverPolicy | undefined): void {
  if (policy === undefined) return;
  const familyOrder = policy.recordShape?.familyOrder;
  if (policy.id === '' || typeof policy.id !== 'string') {
    receiverPolicyOptionError('receiverPolicy incompleto: id no vacío requerido', {
      receiverPolicyId: policy.id,
    });
  }
  if (!Array.isArray(familyOrder) || familyOrder.length === 0) {
    receiverPolicyOptionError('receiverPolicy incompleto: familyOrder requerido', {
      receiverPolicyId: policy.id,
      familyOrder,
    });
  }
  const validFamilies = new Set<PtxRecord['type']>([
    'JOBS',
    'PARTS_REQ',
    'PARTS_INF',
    'PARTS_UDI',
    'BOARDS',
    'MATERIALS',
    'OFFCUTS',
    'PATTERNS',
    'CUTS',
    'VECTORS',
  ]);
  const seenFamilies = new Set<string>();
  for (const family of familyOrder) {
    if (!validFamilies.has(family as PtxRecord['type']) || seenFamilies.has(family)) {
      receiverPolicyOptionError('receiverPolicy incompleto: familyOrder contiene una familia inválida o duplicada', {
        receiverPolicyId: policy.id,
        familyOrder,
        family,
      });
    }
    seenFamilies.add(family);
  }
  for (const required of ['JOBS', 'BOARDS', 'MATERIALS', 'PATTERNS', 'CUTS'] as const) {
    if (!seenFamilies.has(required)) {
      receiverPolicyOptionError('receiverPolicy incompleto: familyOrder omite una familia emitida requerida', {
        receiverPolicyId: policy.id,
        familyOrder,
        required,
      });
    }
  }
  if (policy.recordShape?.emitCutComments !== true && policy.recordShape?.emitCutComments !== false) {
    receiverPolicyOptionError('receiverPolicy incompleto: emitCutComments debe ser booleano', {
      receiverPolicyId: policy.id,
      emitCutComments: policy.recordShape?.emitCutComments,
    });
  }
  if (policy.recordShape?.requireBookMaxBookCoherence !== true && policy.recordShape?.requireBookMaxBookCoherence !== false) {
    receiverPolicyOptionError('receiverPolicy incompleto: requireBookMaxBookCoherence debe ser booleano', {
      receiverPolicyId: policy.id,
      requireBookMaxBookCoherence: policy.recordShape?.requireBookMaxBookCoherence,
    });
  }
  for (const fieldName of PTX_RECEIVER_REQUIRED_MATERIAL_FIELDS) {
    const field = policy.materialFields?.[fieldName];
    if (field === undefined) {
      receiverPolicyOptionError('receiverPolicy incompleto: falta política de MATERIALS', {
        receiverPolicyId: policy.id,
        fieldName,
      });
    }
    const source = field.source;
    if (!Object.values(PTX_RECEIVER_FIELD_SOURCE).includes(source)) {
      receiverPolicyOptionError('receiverPolicy incompleto: source inválido de MATERIALS', {
        receiverPolicyId: policy.id,
        fieldName,
        source,
      });
    }
    if (source === PTX_RECEIVER_FIELD_SOURCE.OMIT_NO_OVERRIDE) {
      if (field.value !== undefined) {
        receiverPolicyOptionError('receiverPolicy inválido: OMIT_NO_OVERRIDE no puede traer valor', {
          receiverPolicyId: policy.id,
          fieldName,
          value: field.value,
        });
      }
      continue;
    }
    if (source === PTX_RECEIVER_FIELD_SOURCE.FROM_MATERIAL) {
      receiverPolicyOptionError('receiverPolicy inválido: FROM_MATERIAL está reservado y no está soportado hasta que exista resolución real de material', {
        receiverPolicyId: policy.id,
        fieldName,
        value: field.value,
      });
    }
    if (source === PTX_RECEIVER_FIELD_SOURCE.FROM_CUTPLAN_GEOMETRY) {
      if (!(PTX_RECEIVER_GEOMETRY_TRIM_FIELDS as readonly string[]).includes(fieldName)) {
        receiverPolicyOptionError('receiverPolicy inválido: FROM_CUTPLAN_GEOMETRY sólo está soportado para TRIM_* ejecutados', {
          receiverPolicyId: policy.id,
          fieldName,
        });
      }
      if (field.value !== undefined && !Number.isFinite(field.value)) {
        receiverPolicyOptionError('receiverPolicy inválido: expected receiver value no es numérico finito', {
          receiverPolicyId: policy.id,
          fieldName,
          value: field.value,
        });
      }
      continue;
    }
    if (field.value === undefined || !Number.isFinite(field.value)) {
      receiverPolicyOptionError('receiverPolicy incompleto: falta un valor numérico requerido de MATERIALS', {
        receiverPolicyId: policy.id,
        fieldName,
        source,
      });
    }
  }
}

function receiverNumber(policy: PtxReceiverPolicy, fieldName: PtxReceiverMaterialFieldName): number {
  try {
    return requiredReceiverNumber(policy, fieldName);
  } catch (error) {
    receiverPolicyOptionError((error as Error).message, {
      receiverPolicyId: policy.id,
      fieldName,
    });
  }
}

function reorderRecordsForReceiver(records: readonly PtxRecord[], familyOrder: readonly PtxRecord['type'][]): readonly PtxRecord[] {
  const prefixFamilies = familyOrder.filter(
    (family) => family !== 'PATTERNS' && family !== 'CUTS',
  );
  const prefixRecords = prefixFamilies.flatMap((family) =>
    records.filter((record) => record.type === family),
  );
  const patternCutRecords = records.filter(
    (record) => record.type === 'PATTERNS' || record.type === 'CUTS',
  );
  const knownFamilies = new Set(familyOrder);
  const unknownRecords = records.filter((record) => !knownFamilies.has(record.type));

  return [...prefixRecords, ...patternCutRecords, ...unknownRecords];
}

// ---------------------------------------------------------------------------
// Compiler
// ---------------------------------------------------------------------------

/**
 * Compiles a real CutPlan into a validated PtxDocument plus the inverse
 * mapping. The returned document has passed validatePtxDocument (fail-closed
 * boundary, same contract as the serializer): a document is never returned
 * with relational/index issues.
 */
export function compileCutPlanToPtxDocument(
  cutPlan: CutPlan,
  options: CompileCutPlanToPtxOptions,
): CompiledPtxCandidate {
  if (
    !Number.isInteger(options.decimalPlaces) ||
    options.decimalPlaces < 0 ||
    options.decimalPlaces > 6
  ) {
    throw new PtxCompilationError(
      'ptx_compile.options_invalid',
      'decimalPlaces debe ser un entero entre 0 y 6',
      { decimalPlaces: options.decimalPlaces },
    );
  }
  if (options.title === '' || !isPrintableAscii(options.title)) {
    throw new PtxCompilationError(
      'ptx_compile.options_invalid',
      'title debe ser ASCII de impresión no vacío (etiqueta del candidato)',
      { title: options.title },
    );
  }
  if (
    options.partCodeAuthority !== undefined &&
    options.partCodeAuthority !== 'workshop-labelref'
  ) {
    throw new PtxCompilationError(
      'ptx_compile.options_invalid',
      "partCodeAuthority sólo implementa 'workshop-labelref' (#781 r4)",
      { partCodeAuthority: options.partCodeAuthority },
    );
  }
  if (
    (options.partCodeAuthority !== undefined && !Number.isInteger(options.partCodeMaxLength)) ||
    (options.partCodeMaxLength !== undefined && options.partCodeMaxLength! < 1)
  ) {
    throw new PtxCompilationError(
      'ptx_compile.options_invalid',
      'partCodeAuthority exige un partCodeMaxLength entero >= 1',
      { partCodeMaxLength: options.partCodeMaxLength },
    );
  }
  if (options.offcutCutMarkers !== undefined && options.offcutCutMarkers !== 'function92-only') {
    throw new PtxCompilationError(
      'ptx_compile.options_invalid',
      "offcutCutMarkers sólo implementa 'function92-only' (#781 r4)",
      { offcutCutMarkers: options.offcutCutMarkers },
    );
  }
  if (
    options.strictSpecPreflight !== undefined &&
    options.strictSpecPreflight !== PTX_SPEC_PREFLIGHT_REVISION
  ) {
    throw new PtxCompilationError(
      'ptx_compile.options_invalid',
      `strictSpecPreflight sólo implementa '${PTX_SPEC_PREFLIGHT_REVISION}' (#788: el conjunto documentado de límites Pattern Exchange)`,
      { strictSpecPreflight: options.strictSpecPreflight },
    );
  }
  if (options.partsUdi !== undefined && options.partsUdi !== 'structural') {
    throw new PtxCompilationError(
      'ptx_compile.options_invalid',
      "partsUdi sólo implementa 'structural' (#789: la familia modelada sin semántica inventada)",
      { partsUdi: options.partsUdi },
    );
  }
  if (
    options.partsReqDimensionPolicy !== undefined &&
    options.partsReqDimensionPolicy !== 'placement' &&
    options.partsReqDimensionPolicy !== 'part-local-pre-rotation-cut'
  ) {
    throw new PtxCompilationError(
      'ptx_compile.options_invalid',
      "partsReqDimensionPolicy sólo implementa 'placement' o 'part-local-pre-rotation-cut' (#789 r5)",
      { partsReqDimensionPolicy: options.partsReqDimensionPolicy },
    );
  }
  if (
    options.partLabels !== undefined &&
    options.partsReqDimensionPolicy !== 'part-local-pre-rotation-cut'
  ) {
    throw new PtxCompilationError(
      'ptx_compile.options_invalid',
      'r5 PARTS_INF projection requires PARTS_REQ part-local cut frame so optimizer rotation cannot mutate dimensional identity; set partsReqDimensionPolicy to part-local-pre-rotation-cut when partLabels is provided',
      { partsReqDimensionPolicy: options.partsReqDimensionPolicy },
    );
  }
  if (options.partsUdi === 'structural' && options.partLabels === undefined) {
    throw new PtxCompilationError(
      'ptx_compile.options_invalid',
      "partsUdi 'structural' requiere partLabels: las filas PARTS_UDI se derivan de la proyección de etiqueta congelada",
      { partsUdi: options.partsUdi },
    );
  }
  validateReceiverPolicyOption(options.receiverPolicy);
  if (options.partLabels !== undefined && options.partCodeAuthority !== 'workshop-labelref') {
    throw new PtxCompilationError(
      'ptx_compile.options_invalid',
      "partLabels requiere partCodeAuthority 'workshop-labelref': la clave de la proyección ES el PARTS_REQ.CODE del candidato",
      { partCodeAuthority: options.partCodeAuthority },
    );
  }
  if (cutPlan.sheets.length === 0) {
    throw new PtxCompilationError(
      'ptx_compile.no_sheets',
      'El plan no tiene tableros que compilar',
      { planId: cutPlan.id },
    );
  }

  const decimalPlaces = options.decimalPlaces;
  const q = (value: number, field: string) => ptxResolveMagnitude(value, decimalPlaces, field);
  const kerfMm = cutPlan.config.sawKerfMm;
  if (options.receiverPolicy !== undefined) {
    const receiverKerfRip = receiverNumber(options.receiverPolicy, 'KERF_RIP');
    const receiverKerfCrosscut = receiverNumber(options.receiverPolicy, 'KERF_XCT');
    const kerfTolerance = 1e-9 * Math.max(1, kerfMm, receiverKerfRip, receiverKerfCrosscut);
    if (
      Math.abs(kerfMm - receiverKerfRip) > kerfTolerance ||
      Math.abs(kerfMm - receiverKerfCrosscut) > kerfTolerance ||
      Math.abs(receiverKerfRip - receiverKerfCrosscut) > kerfTolerance
    ) {
      throw new PtxCompilationError(
        'ptx_compile.kerf_not_uniform',
        'receiverPolicy exige kerf uniforme: cutPlan.config.sawKerfMm debe coincidir con KERF_RIP y KERF_XCT del perfil receptor',
        {
          sawKerfMm: kerfMm,
          receiverKerfRip,
          receiverKerfCrosscut,
          receiverPolicyId: options.receiverPolicy.id,
        },
      );
    }
  }

  const compiledSheets = cutPlan.sheets.map((sheet) => compileSheet(sheet, kerfMm, options));

  // --- Material table: sheets first, then any piece-only material ---------
  const materials = new Map<string, MaterialRow>();
  for (const { sheet } of compiledSheets) {
    const code = materialCodeOf(sheet);
    registerMaterial(materials, code, sheet.thicknessMm, { sheetIndex: sheet.sheetIndex });
    materials.get(code)!.hasBoards = true;
  }
  for (const { sheet } of compiledSheets) {
    for (const piece of sheet.pieces) {
      const code = pieceMaterialCodeOf(piece, sheet);
      if (materials.has(code)) continue;
      registerMaterial(materials, code, piece.thicknessMm ?? sheet.thicknessMm, {
        sheetIndex: sheet.sheetIndex,
        pieceRef: piece.id,
      });
    }
  }
  let nextMaterialIndex = 1;
  for (const material of materials.values()) {
    if (!material.hasBoards) {
      throw new PtxCompilationError(
        'ptx_compile.material_without_boards',
        'Material referenciado por piezas sin ningún tablero propio en el plan',
        { code: material.code },
      );
    }
    material.index = nextMaterialIndex++;
  }

  // --- MATERIALS.TRIM_* (#661): one row per material must agree across all
  // --- of its sheets; disagreeing executed margins cannot share a row.
  const trimByMaterial = new Map<string, PtxMaterialTrims>();
  for (const material of materials.values()) {
    const sheetPlans = compiledSheets
      .filter(({ sheet }) => materialCodeOf(sheet) === material.code)
      .map(({ trimPlan }) => trimPlan.materialTrims);
    if (sheetPlans.length === 0) continue;
    const slots = [
      'trimFrip',
      'trimVrip',
      'trimFxct',
      'trimVXct',
    ] as const;
    for (const slot of slots) {
      const values = sheetPlans.map((trims) => trims[slot]);
      const defined = values.filter((value) => value !== undefined);
      const allDefined = values.every((value) => value !== undefined);
      if (defined.length === 0) continue;
      if (
        !allDefined ||
        defined.some((value) => Math.abs(value! - defined[0]!) > 1e-9 * Math.max(1, defined[0]!))
      ) {
        throw new PtxCompilationError(
          'ptx_compile.trim_mapping_ambiguous',
          'Hojas del mismo material con refilados ejecutados distintos: la fila MATERIALS no puede representar un único TRIM_*',
          {
            code: material.code,
            slot,
            executedMarginsMm: values,
          },
        );
      }
    }
    trimByMaterial.set(material.code, sheetPlans[0]!);
  }

  if (options.receiverPolicy !== undefined) {
    const receiverTrimSlots = [
      ['TRIM_FRIP', 'trimFrip'],
      ['TRIM_VRIP', 'trimVrip'],
      ['TRIM_FXCT', 'trimFxct'],
      ['TRIM_VXCT', 'trimVXct'],
    ] as const satisfies readonly (readonly [PtxReceiverMaterialFieldName, keyof PtxMaterialTrims])[];

    for (const material of materials.values()) {
      const trims = trimByMaterial.get(material.code);
      for (const [receiverSlot, trimKey] of receiverTrimSlots) {
        const executedValue = trims?.[trimKey];
        const expectedValue = optionalReceiverExpectedNumber(options.receiverPolicy, receiverSlot);
        if (expectedValue !== undefined) {
          if (executedValue === undefined && expectedValue !== 0) {
            throw new PtxCompilationError(
              'ptx_compile.trim_geometry_mismatch',
              'receiverPolicy exige TRIM_* ejecutado desde geometría; no se fabrica cero ni override cuando la geometría está ausente',
              {
                materialCode: material.code,
                slot: receiverSlot,
                executedValue,
                expectedValue,
                receiverPolicyId: options.receiverPolicy.id,
              },
            );
          }
          if (executedValue !== undefined) {
            const tolerance = 1e-9 * Math.max(1, Math.abs(executedValue), Math.abs(expectedValue));
            if (Math.abs(executedValue - expectedValue) > tolerance) {
              throw new PtxCompilationError(
                'ptx_compile.trim_geometry_mismatch',
                'receiverPolicy exige coherencia fail-closed entre los TRIM_* ejecutados por geometría y los valores esperados del receptor',
                {
                  materialCode: material.code,
                  slot: receiverSlot,
                  executedValue,
                  expectedValue,
                  receiverPolicyId: options.receiverPolicy.id,
                },
              );
            }
          }
        }
      }
    }
  }

  // --- Parts table: one row per placed piece, no aggregation --------------
  const partIndexByPieceRef = new Map<string, number>();
  const pieceRefByPartIndex: string[] = [];
  const partsReq: PtxRecord[] = [];
  const seenPartCodes = new Map<string, number>();
  let partIndex = 1;
  for (const { sheet } of compiledSheets) {
    for (const piece of sheet.pieces) {
      if (partIndexByPieceRef.has(piece.id)) {
        throw new PtxCompilationError(
          'ptx_compile.piece_ref_duplicate',
          'Referencia de pieza duplicada en el plan',
          { pieceRef: piece.id },
        );
      }
      partIndexByPieceRef.set(piece.id, partIndex);
      pieceRefByPartIndex.push(piece.id);
      const materialCode = pieceMaterialCodeOf(piece, sheet);
      // PARTS_REQ.CODE is contractual identity: non-ASCII fails closed (no
      // silent filtering that could merge two part codes); empty gets the
      // explicit technical code PART-<n> (the placement ref is the identity).
      let partCode: string;
      if (options.partCodeAuthority === 'workshop-labelref') {
        // r4 (#781 review): the declared authority is the workshop code — a
        // piece WITHOUT one BLOCKS (part_code_missing). Falling back to the
        // raw template partCode would re-leak the authority this revision
        // exists to replace; the plan must be re-generated from a flow that
        // assigns workshop codes.
        if (piece.labelRef.trim() === '') {
          throw new PtxCompilationError(
            'ptx_compile.part_code_missing',
            'La pieza no tiene código de fabricación (labelRef taller): regenerá el plan desde un flujo que asigne códigos — no se usa el partCode de plantilla bajo r4',
            { pieceRef: piece.id, partCode: piece.partCode },
          );
        }
        partCode = requireAsciiIdentity(piece.labelRef, 'partCode (workshop labelRef)', {
          pieceRef: piece.id,
          partCode: piece.labelRef,
        });
      } else {
        partCode =
          piece.partCode === ''
            ? `PART-${partIndex}`
            : requireAsciiIdentity(piece.partCode, 'partCode', { pieceRef: piece.id, partCode: piece.partCode });
      }
      if (
        options.partCodeAuthority === 'workshop-labelref' &&
        partCode.length > options.partCodeMaxLength!
      ) {
        throw new PtxCompilationError(
          'ptx_compile.part_code_too_long',
          `El código de fabricación excede el límite del candidato (${partCode.length} > ${options.partCodeMaxLength}): se rechaza en vez de truncarse`,
          { pieceRef: piece.id, partCode, maxLength: options.partCodeMaxLength },
        );
      }
      if (options.partCodeAuthority === 'workshop-labelref') {
        const previous = seenPartCodes.get(partCode);
        if (previous !== undefined) {
          // One code per physical piece (#781): identical pieces must be
          // disambiguated upstream (-Cn copy suffix), never merged here.
          throw new PtxCompilationError(
            'ptx_compile.part_code_duplicate',
            'Dos piezas físicas distintas comparten el código de fabricación',
            { partCode, pieceRef: piece.id, previousPartIndex: previous },
          );
        }
        seenPartCodes.set(partCode, partIndex);
      }
      const partLocalCutDimensions =
        options.partsReqDimensionPolicy === 'part-local-pre-rotation-cut' && piece.rotated
          ? { lengthMm: piece.widthMm, widthMm: piece.lengthMm }
          : { lengthMm: piece.lengthMm, widthMm: piece.widthMm };
      partsReq.push({
        type: 'PARTS_REQ',
        jobIndex: 1,
        partIndex,
        code: partCode,
        materialIndex: materials.get(materialCode)!.index,
        length: q(partLocalCutDimensions.lengthMm, `PARTS_REQ ${partIndex} LENGTH`),
        width: q(partLocalCutDimensions.widthMm, `PARTS_REQ ${partIndex} WIDTH`),
        requiredQuantity: 1,
        overQuantity: 0,
        underQuantity: 0,
        grain: grainOf(piece.grain, { pieceRef: piece.id }),
        producedQuantity: 1,
      });
      partIndex += 1;
    }
  }

  // --- Records -------------------------------------------------------------
  const records: PtxRecord[] = [
    {
      type: 'JOBS',
      jobIndex: 1,
      name: ptxAscii(cutPlan.projectId) || 'GRANETE-JOB',
      description: 'GRANETE NON-PRODUCTION PTX CANDIDATE',
      // r6 (#1769): STATUS 1 = optimised, as both customer samples carry —
      // the file does contain the optimised patterns.
      ...(options.fieldSampleShape === 'hpp250-samples-v1' ? { status: 1 } : {}),
      // ORD_DATE/OPT_PARAM/SAW_PARAM/CUT_TIME/WASTE_PCNT deliberately empty:
      // no clock and no receiver-unknown values are invented (fragment 02
      // prefix style is NOT copied).
    },
  ];

  for (const material of materials.values()) {
    const sampleSheet = compiledSheets.find(
      ({ sheet }) => materialCodeOf(sheet) === material.code,
    )!.sheet;
    const trims = trimByMaterial.get(material.code);
    records.push({
      type: 'MATERIALS',
      jobIndex: 1,
      materialIndex: material.index,
      code: material.code,
      description: ptxAscii(sampleSheet.materialName) || undefined,
      thickness: q(material.thicknessMm, `MATERIALS '${material.code}' THICK`),
      // BOOK/MAX_BOOK: Pattern Exchange documents max sheets per book /
      // cutting-height capacity. Historical r2/r3/r4 keep BOOK=1; a receiver
      // policy may pin BOOK and may require PATTERNS.MAX_BOOK to match it.
      bookQuantity:
        options.receiverPolicy !== undefined
          ? receiverNumber(options.receiverPolicy, 'BOOK')
          : 1,
      kerfRip:
        options.receiverPolicy !== undefined
          ? q(receiverNumber(options.receiverPolicy, 'KERF_RIP'), `MATERIALS '${material.code}' KERF_RIP`)
          : q(kerfMm, `MATERIALS '${material.code}' KERF_RIP`),
      kerfCrosscut:
        options.receiverPolicy !== undefined
          ? q(receiverNumber(options.receiverPolicy, 'KERF_XCT'), `MATERIALS '${material.code}' KERF_XCT`)
          : q(kerfMm, `MATERIALS '${material.code}' KERF_XCT`),
      // r3 (#661): the four evidenced trims, each the TOTAL margin including
      // kerf (G4), mapped by executed axis + leadingBand (G2). A side without
      // a trim pass stays ABSENT (undefined → empty cell, never 0). G3:
      // TRIM_HEAD/TRIM_FRCT/TRIM_VRCT are never derived — no override.
      trimFRip:
        trims?.trimFrip !== undefined ? q(trims.trimFrip, `MATERIALS '${material.code}' TRIM_FRIP`) : undefined,
      trimVRip:
        trims?.trimVrip !== undefined ? q(trims.trimVrip, `MATERIALS '${material.code}' TRIM_VRIP`) : undefined,
      trimFXct:
        trims?.trimFxct !== undefined ? q(trims.trimFxct, `MATERIALS '${material.code}' TRIM_FXCT`) : undefined,
      trimVXct:
        trims?.trimVXct !== undefined ? q(trims.trimVXct, `MATERIALS '${material.code}' TRIM_VXCT`) : undefined,
      trimHead: undefined,
      trimFRct: undefined,
      trimVRct: undefined,
      // RULE1..4 deliberately empty in the historical default; an opted-in
      // receiver policy may pin machine/profile overrides.
      rule1: options.receiverPolicy !== undefined ? receiverNumber(options.receiverPolicy, 'RULE1') : undefined,
      rule2: options.receiverPolicy !== undefined ? receiverNumber(options.receiverPolicy, 'RULE2') : undefined,
      rule3: options.receiverPolicy !== undefined ? receiverNumber(options.receiverPolicy, 'RULE3') : undefined,
      rule4: options.receiverPolicy !== undefined ? receiverNumber(options.receiverPolicy, 'RULE4') : undefined,
    });
  }

  records.push(...partsReq);

  // --- #789 label projection → PARTS_INF (+ structural PARTS_UDI) ----------
  // Identity gates first (fail closed BEFORE any row is emitted):
  //   physical piece ↔ manufacturingPartCode ↔ PARTS_REQ.CODE ↔ PART_INDEX
  //   ↔ PARTS_INF ↔ DRAWING/BARCODE ↔ future CNC artifact.
  // The rows below are a PURE projection of PtxPartLabelData: nothing here
  // consults the BOM, the catalog, names or geometry to "complete" data.
  // Position: immediately after the PARTS_REQ block — the PARTS_REQ →
  // PARTS_INF → PARTS_UDI adjacency is RECEIVER_EVIDENCED on R2201/R7301;
  // reordering the other families belongs to the #790 receiver profile.
  let partLabelByPartIndex: readonly (PtxPartLabelData | undefined)[] | undefined;
  if (options.partLabels !== undefined) {
    const labelByCode = new Map<string, PtxPartLabelData>();
    const drawingRefs = new Map<string, string>();
    const barcode1Tokens = new Map<string, string>();
    for (const label of options.partLabels) {
      const code = requireAsciiIdentity(label.manufacturingPartCode, 'label manufacturingPartCode', {
        manufacturingPartCode: label.manufacturingPartCode,
      });
      if (labelByCode.has(code)) {
        throw new PtxCompilationError(
          'ptx_compile.label_code_duplicate',
          'Dos entradas de la proyección de etiqueta comparten el código de fabricación',
          { manufacturingPartCode: code },
        );
      }
      if (!seenPartCodes.has(code)) {
        throw new PtxCompilationError(
          'ptx_compile.label_code_unknown',
          'La proyección de etiqueta referencia un código de fabricación sin pieza colocada en el plan (PARTS_REQ)',
          { manufacturingPartCode: code, knownCodes: [...seenPartCodes.keys()] },
        );
      }
      if (label.cncDrawingRef !== undefined) {
        const previous = drawingRefs.get(label.cncDrawingRef);
        if (previous !== undefined) {
          throw new PtxCompilationError(
            'ptx_compile.label_drawing_duplicate',
            'Dos piezas físicas distintas comparten la referencia CNC de DRAWING: el puente hacia el futuro MPR/MPRX sería ambiguo',
            { cncDrawingRef: label.cncDrawingRef, manufacturingPartCode: code, previousPartCode: previous },
          );
        }
        drawingRefs.set(label.cncDrawingRef, code);
      }
      if (label.barcode1 !== undefined) {
        const previous = barcode1Tokens.get(label.barcode1);
        if (previous !== undefined) {
          throw new PtxCompilationError(
            'ptx_compile.label_barcode_duplicate',
            'Dos piezas físicas distintas comparten el token de BARCODE1: el scan CNC sería ambiguo',
            { barcode1: label.barcode1, manufacturingPartCode: code, previousPartCode: previous },
          );
        }
        barcode1Tokens.set(label.barcode1, code);
      }
      if (label.barcode2 !== undefined && label.barcode2 !== code) {
        // Product policy: BARCODE2 IS the manufacturing part code; a
        // different value is a wiring mistake, not an alternative token.
        throw new PtxCompilationError(
          'ptx_compile.label_invalid',
          'BARCODE2 debe ser el manufacturingPartCode de la pieza (token de tracking con autoridad real) o quedar vacío',
          { manufacturingPartCode: code, barcode2: label.barcode2 },
        );
      }
      if (!Number.isInteger(label.labelQuantity) || label.labelQuantity < 1) {
        throw new PtxCompilationError(
          'ptx_compile.label_invalid',
          'LABEL_QTY debe ser un entero >= 1 (política: una etiqueta por pieza física)',
          { manufacturingPartCode: code, labelQuantity: label.labelQuantity },
        );
      }
      labelByCode.set(code, label);
    }
    for (const [code, partIndexOfCode] of seenPartCodes) {
      if (!labelByCode.has(code)) {
        throw new PtxCompilationError(
          'ptx_compile.label_missing',
          'Una pieza colocada no tiene proyección de etiqueta: PARTS_INF exige una fila por pieza física',
          { manufacturingPartCode: code, partIndex: partIndexOfCode },
        );
      }
    }

    // Deterministic text rendering for the TXT-typed §20 columns: resolve the
    // frozen magnitude at the compilation resolution (fail closed on a value
    // that does not fit) and render it exactly like the serializer renders a
    // real cell — one shared numeric-form rule across PARTS_REQ and PARTS_INF.
    const txt = (value: number, field: string, code: string): string => {
      const resolved = ptxResolveMagnitude(value, decimalPlaces, `PARTS_INF ${field} (${code})`);
      const fixed = resolved.toFixed(decimalPlaces);
      return fixed.includes('.') ? fixed.replace(/0+$/, '').replace(/\.$/, '') : fixed;
    };
    const cell = (value: string | undefined, field: string, code: string): string | undefined => {
      if (value === undefined) return undefined;
      const ascii = ptxAscii(value);
      if (ascii === '') {
        throw new PtxCompilationError(
          'ptx_compile.label_invalid',
          `El texto de etiqueta ${field} no tiene representación ASCII de impresión`,
          { field, value, manufacturingPartCode: code },
        );
      }
      return ascii;
    };

    const partsInf: PtxPartsInfRecord[] = [];
    const partsUdi: PtxPartsUdiRecord[] = [];
    const labelByPartIndex: (PtxPartLabelData | undefined)[] = pieceRefByPartIndex.map(
      () => undefined,
    );
    for (const [code, partIndexOfCode] of [...seenPartCodes.entries()].sort(
      (a, b) => a[1] - b[1],
    )) {
      const label = labelByCode.get(code)!;
      labelByPartIndex[partIndexOfCode - 1] = label;
      partsInf.push({
        type: 'PARTS_INF',
        jobIndex: 1,
        partIndex: partIndexOfCode,
        description: cell(label.description, 'DESC', code),
        labelQuantity: String(label.labelQuantity),
        finishedLength: txt(label.finishedLengthMm, 'FIN_LENGTH', code),
        finishedWidth: txt(label.finishedWidthMm, 'FIN_WIDTH', code),
        order: cell(label.orderRef, 'ORDER', code),
        edge1: cell(label.edge1, 'EDGE1', code),
        edge2: cell(label.edge2, 'EDGE2', code),
        edge3: cell(label.edge3, 'EDGE3', code),
        edge4: cell(label.edge4, 'EDGE4', code),
        // EDG_PG1..4 stay ABSENT: Granete has no edge operation/program code
        // authority (#789 decision — a value like "EDGE" or "1" would be
        // invented semantics).
        // FACE_LAM/BACK_LAM stay ABSENT (no separate lamination authority).
        coreMaterial: cell(label.coreMaterial, 'CORE_MAT', code),
        drawing: cell(label.cncDrawingRef, 'DRAWING', code),
        product: cell(label.productCode, 'PRODUCT', code),
        productInfo: cell(label.productInfo, 'PROD_INFO', code),
        productWidth:
          label.productWidthMm !== undefined ? txt(label.productWidthMm, 'PROD_WIDTH', code) : undefined,
        productHeight:
          label.productHeightMm !== undefined ? txt(label.productHeightMm, 'PROD_HGT', code) : undefined,
        productDepth:
          label.productDepthMm !== undefined ? txt(label.productDepthMm, 'PROD_DEPTH', code) : undefined,
        productNumber: label.productNumber !== undefined ? String(label.productNumber) : undefined,
        room: cell(label.room, 'ROOM', code),
        barcode1: cell(label.barcode1, 'BARCODE1', code),
        barcode2: cell(label.barcode2, 'BARCODE2', code),
      });
      if (options.partsUdi === 'structural') {
        // INFO1 = the projection's picture reference when present; the rest
        // stays EMPTY. The field samples' compact edge encoding (INFO2) is
        // UNKNOWN and is NEVER generated (#789; #790 owns the receiver
        // policy).
        partsUdi.push({
          type: 'PARTS_UDI',
          jobIndex: 1,
          partIndex: partIndexOfCode,
          info: [cell(label.udiPictureRef, 'INFO1', code)],
        });
      }
    }
    records.push(...partsInf, ...partsUdi);
    partLabelByPartIndex = labelByPartIndex;
  }

  const offcutRecords: PtxOffcutRecord[] = [];
  const vectorRecords: PtxVectorRecord[] = [];
  // r4 (#781): per-sheet BOARDS/PATTERNS/CUTS blocks are assembled separately
  // so OFFCUTS can be declared BEFORE them (field-observed dialect — no
  // forward Xn references). r2/r3 keep appending blocks directly.
  const sheetRecords: PtxRecord[] =
    options.offcutsBeforePatterns === true ? [] : records;
  const sheetMappings: PtxCompiledSheetMapping[] = [];
  const offcutRegionRefByOffcutIndex: ScopedRegionRef[] = [];
  const sheetIndexByPatternIndex: number[] = [];
  let offcutIndex = 1;

  compiledSheets.forEach(({ sheet, trace, plans, releases, schedule }, sheetPosition) => {
    const patternIndex = sheetPosition + 1;
    const materialIndex = materials.get(materialCodeOf(sheet))!.index;
    const patternType = ptxPatternTypeForSheet(trace);
    if (
      options.patternTypePolicy === 'longitudinal-rip-only' &&
      patternType !== PTX_PATTERN_TYPE.longitudinalRip
    ) {
      throw new PtxCompilationError(
        'ptx_compile.pattern_crosscut_first_unsupported',
        `La hoja ${sheet.sheetIndex + 1} empieza con un corte transversal; esta salida sólo admite corte longitudinal primero. Volvé a optimizar el plan con esta salida seleccionada.`,
        { sheetIndex: sheet.sheetIndex, patternType },
      );
    }
    sheetIndexByPatternIndex.push(sheet.sheetIndex);

    sheetRecords.push({
      type: 'BOARDS',
      jobIndex: 1,
      boardIndex: patternIndex,
      code: `S${sheet.sheetIndex + 1}`,
      materialIndex,
      length: q(sheet.sheetLengthMm, `BOARDS ${patternIndex} LENGTH`),
      width: q(sheet.sheetWidthMm, `BOARDS ${patternIndex} WIDTH`),
      stockQuantity: 1,
      usedQuantity: 1,
    });
    sheetRecords.push({
      type: 'PATTERNS',
      jobIndex: 1,
      patternIndex,
      boardIndex: patternIndex,
      patternType,
      runQuantity: 1,
      cyclesQuantity: 1,
      maxBook:
        options.receiverPolicy !== undefined && options.receiverPolicy.recordShape.requireBookMaxBookCoherence
          ? receiverNumber(options.receiverPolicy, 'BOOK')
          : 1,
    });

    const cutIndexByCutId = new Map<string, number>();
    const cutIdByCutIndex: string[] = [];
    plans.forEach((plan, i) => {
      const division = plan.division;
      const cutIndex = i + 1;
      cutIndexByCutId.set(division.cutId, cutIndex);
      cutIdByCutIndex.push(division.cutId);
      const partReference: PtxPartReference =
        plan.keptPieceRef !== undefined
          ? { kind: 'part', partIndex: partIndexByPieceRef.get(plan.keptPieceRef)! }
          : { kind: 'none' };
      sheetRecords.push({
        type: 'CUTS',
        jobIndex: 1,
        patternIndex,
        cutIndex,
        // r2: the program's execution order. r3: the explicit event schedule
        // (division events keep their relative order; FUNCTION 92 releases
        // interleave right after their producer — contract §6.3).
        sequence: schedule?.sequenceByCutId.get(division.cutId) ?? division.order,
        functionCode: plan.functionCode,
        dimension: q(division.keptExtentMm, `CUTS ${patternIndex}/${cutIndex} (${division.cutId}) DIMENSION`),
        repeatQuantity: 1,
        partReference,
        // r6 (#1769): a cut without a part leaves QTY_PARTS absent, as the
        // customer samples do; earlier revisions keep their explicit 0.
        producedQuantity:
          plan.keptPieceRef !== undefined
            ? 1
            : options.fieldSampleShape === 'hpp250-samples-v1'
              ? undefined
              : 0,
        comment:
          options.receiverPolicy !== undefined && options.receiverPolicy.recordShape.emitCutComments === false
            ? undefined
            : ptxAscii(division.cutId) || undefined,
      });
      if (options.includeVectors === true) {
        vectorRecords.push({
          type: 'VECTORS',
          jobIndex: 1,
          patternIndex,
          cutIndex,
          ...ptxDivisionVector(division, trace.boardRect.widthMm, decimalPlaces),
        });
      }
    });

    const terminalByRegion = new Map(trace.terminals.map((t) => [t.regionId, t]));
    const releaseCutIndexByRegionId = new Map<string, number>();
    const offcutIndexByRegionId = new Map<string, number>();
    const offcutIndexBy92Release = new Map<string, string>();
    // CUT_INDEX of release rows continues after the division rows; r4 skips
    // non-92 offcut marker rows (#781: Xn lives ONLY on FUNCTION 92) so the
    // index only advances for rows that are actually emitted.
    let releaseRowCutIndex = plans.length;
    releases.forEach((release) => {
      const isPhysical92 = release.offcutRelease92 === true;
      const skipOffcutMarker =
        options.offcutCutMarkers === 'function92-only' && release.kind === 'offcut' && !isPhysical92;
      if (skipOffcutMarker) {
        // r4 (#781 review §3): ONLY the demonstrated OFFCUTS↔FUNCTION-92
        // pairing is emitted. A non-92 remnant has no evidenced machine
        // representation (no pseudo-pass row, and no OFFCUTS-only row — the
        // field samples show OFFCUTS exclusively paired with a 92), so it
        // stays undeclared in the industrial file: the CUTS tree remains
        // complete and Granete's internal inventory keeps the remnant.
        return;
      }
      releaseRowCutIndex += 1;
      const cutIndex = releaseRowCutIndex;
      releaseCutIndexByRegionId.set(release.regionId, cutIndex);
      const reference: PtxPartReference =
        release.kind === 'offcut'
          ? { kind: 'offcut', offcutIndex }
          : { kind: 'part', partIndex: partIndexByPieceRef.get(release.pieceRef!)! };
      // r3 FUNCTION 92 (contract §6.2): a PHYSICAL release pass — QTY_RPT=1,
      // QTY_PARTS absent, positive scheduled SEQUENCE. Every other release
      // keeps the r2 relational representation: QTY_RPT=0/SEQUENCE=0.
      if (isPhysical92) {
        const previous = offcutIndexBy92Release.get(`X${offcutIndex}`);
        if (previous !== undefined || release.producerCutId === undefined) {
          throw new PtxCompilationError(
            'ptx_compile.offcut_release_duplicate',
            'El mismo Xn tendría dos eventos físicos de release: ninguna referencia de retazo puede liberarse dos veces',
            { regionId: release.regionId, offcutIndex, previousRegionId: previous },
          );
        }
        offcutIndexBy92Release.set(`X${offcutIndex}`, release.regionId);
      }
      sheetRecords.push({
        type: 'CUTS',
        jobIndex: 1,
        patternIndex,
        cutIndex,
        sequence: isPhysical92
          ? schedule!.sequenceByRegionId.get(release.regionId)!
          : 0,
        functionCode: isPhysical92 ? 92 : release.functionCode,
        dimension: q(release.dimensionMm, `CUTS ${patternIndex}/${cutIndex} (release ${release.regionId}) DIMENSION`),
        repeatQuantity: isPhysical92 ? 1 : 0,
        partReference: reference,
        producedQuantity: isPhysical92 ? undefined : 1,
        comment:
          options.receiverPolicy !== undefined && options.receiverPolicy.recordShape.emitCutComments === false
            ? undefined
            : ptxAscii(release.regionId) || undefined,
      });
      if (release.kind === 'offcut') {
        const terminal = terminalByRegion.get(release.regionId)!;
        offcutIndexByRegionId.set(release.regionId, offcutIndex);
        offcutRegionRefByOffcutIndex.push({
          sheetIndex: sheet.sheetIndex,
          regionId: release.regionId,
        });
        offcutRecords.push({
          type: 'OFFCUTS',
          jobIndex: 1,
          offcutIndex,
          // #781 r4 micro-fix: the functional field samples carry an EMPTY
          // OFFCUTS.CODE cell — the industrial r4 file never leaks Granete's
          // internal remnant identity (`place-…:rest`). That identity stays in
          // the mapping (offcutRegionRefByOffcutIndex), the CutProgram trace
          // and the verifier. r2/r3 keep their historical codes byte-exact.
          ...(options.offcutsWithQuantity === true
            ? { code: undefined }
            : { code: ptxAscii(release.regionId) || `OFFCUT-${offcutIndex}` }),
          materialIndex,
          length: q(terminal.rect.lengthMm, `OFFCUTS ${offcutIndex} LENGTH`),
          width: q(terminal.rect.widthMm, `OFFCUTS ${offcutIndex} WIDTH`),
          // OFC_QTY=1: this record represents exactly ONE physical remnant
          // of this pattern (#781 subset; R2201/R7301 evidence).
          ...(options.offcutsWithQuantity === true ? { producedQuantity: 1 } : {}),
        });
        offcutIndex += 1;
      }
    });

    sheetMappings.push({
      sheetIndex: sheet.sheetIndex,
      boardIndex: patternIndex,
      patternIndex,
      patternType,
      cutIndexByCutId,
      cutIdByCutIndex,
      releaseCutIndexByRegionId,
      offcutIndexByRegionId,
    });
  });

  if (options.offcutsBeforePatterns === true) {
    // r4 field-observed dialect (#781 §E): OFFCUTS declared before any
    // PATTERNS/CUTS block, so every Xn reference resolves backwards in the
    // byte stream. Descriptive provenance stays in the manifest, not here.
    records.push(...offcutRecords, ...sheetRecords, ...vectorRecords);
  } else {
    records.push(...offcutRecords, ...vectorRecords);
  }

  const document: PtxDocument = {
    header: {
      type: 'HEADER',
      version: options.headerVersion,
      title: options.title,
      units: PTX_UNITS.metric,
      origin: options.headerOrigin,
      trimType: options.trimType,
    },
    records:
      options.receiverPolicy !== undefined
        ? reorderRecordsForReceiver(records, options.receiverPolicy.recordShape.familyOrder as readonly PtxRecord['type'][])
        : records,
  };

  const issues = validatePtxDocument(document);
  if (issues.length > 0) {
    throw new PtxDocumentInvalidError(issues);
  }

  // #788 strict spec preflight (r5 groundwork): candidate revisions that
  // declare 'pattern-exchange-v1' cannot even produce a DOCUMENT that
  // violates a documented Pattern Exchange limit. Fail closed with every
  // ptx_spec.* issue — the value is never truncated or rewritten. r2/r3/r4
  // never reach this branch (option absent → frozen bytes unchanged).
  if (options.strictSpecPreflight === PTX_SPEC_PREFLIGHT_REVISION) {
    const specIssues = ptxSpecPreflightDocument(document);
    if (specIssues.length > 0) {
      throw new PtxCompilationError(
        'ptx_compile.spec_preflight_failed',
        `El candidato viola límites documentados de Pattern Exchange (${specIssues.length}); no se trunca ni reescribe nada: ${specIssues
          .map((issue) => issue.message)
          .join('; ')}`,
        { specIssues },
      );
    }
  }

  return {
    document,
    mapping: {
      jobIndex: 1,
      materialIndexByCode: new Map(
        [...materials.values()].map((material) => [material.code, material.index]),
      ),
      partIndexByPieceRef,
      pieceRefByPartIndex,
      ...(partLabelByPartIndex !== undefined ? { partLabelByPartIndex } : {}),
      offcutRegionRefByOffcutIndex,
      sheetIndexByPatternIndex,
      sheets: sheetMappings,
    },
  };
}
