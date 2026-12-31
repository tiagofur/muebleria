/**
 * Web export pipeline for Production Pack ZIP (#134).
 * Bundles Optimizer XLSX, Hardware XLSX, Labels PDF, and Material Summary PDF.
 */

import JSZip from 'jszip';
import {
  collectExportIssues,
  cutPlanMatchesCutRows,
  generateCutRows, resolveProjectDrilling,
  generatePieceLabels,
  generateModuleLabels,
  pieceBatchToZpl,
  moduleBatchToZpl,
  workshopPieceId,
  DomainError,
  domainErrorToExportIssue,
  type Catalog,
  type ExportIssue,
  type Project,
} from '@granete/domain';
import {
  optimizerExport,
  hardwareListExport,
  pieceLabelsPdfExport,
  moduleLabelsPdfExport,
  materialSummaryPdfExport,
  productionDespiecePdfExport,
  productionCoverPdfExport,
  assemblySheetsPdfExport,
  cutPreviewPdfExport,
  ptxCutPlanExport,
  generateSelectedCuttingOutput,
  type MachineArtifactBundle,
} from '@granete/excel';
import type {
  HoleDefinition,
  MachineOutputSelection,
  PartRoutingPattern,
  ProjectDrillingData,
  ProjectDrillingResult,
  ProjectRoutingData,
  RoutingCutDefinition,
} from '@granete/domain';
import type { ProjectManufacturingSnapshot } from '@granete/storage';
import type { ManufacturingLabelProjection } from '@granete/domain';
import type { PackLabelKind, PackLabels } from './releaseLabels';
import { projectHardwareRows, type ProjectHardware } from './releaseHardware';
import {
  CuttingOutputUnavailableError,
  runWithCuttingOutputAuthority,
  type CuttingOutputSelectionState,
} from './exports/cuttingOutputAuthority';

export type ExportProductionPackResult =
  | {
      readonly ok: true;
      readonly fileName: string;
      readonly bytes: Uint8Array;
      /** Optional annexes that failed to generate — surfaced, never silent. */
      readonly omissions: readonly string[];
      /**
       * #1769: true when the pack carries a machine file whose output profile
       * is not field-validated (manifest validationStatus !== 'VALIDATED').
       */
      readonly includesMachineCandidate: boolean;
      /** #682 — kinds of labels the pack carries. */
      readonly includedLabels: readonly PackLabelKind[];
    }
  | { readonly ok: false; readonly issues: readonly ExportIssue[] };

/** #1673: the pack's plan PDF, already built from the canonical release — or the omission to list. */
export type ProductionPackPlanPdf = { readonly bytes: Uint8Array } | { readonly omission: string };

export interface ProductionPackCuttingOutputOptions {
  readonly cuttingOutputState: CuttingOutputSelectionState;
  readonly generateSelected?: typeof generateSelectedCuttingOutput;
  readonly generateLegacy?: typeof ptxCutPlanExport;
}

/**
 * #995 export bridge K1: the frozen routing program of the project's
 * canonical production release. When present, the pack's drilling annex is
 * composed from the EXACT holes the release gates validated (with the
 * release identity pinned), never from the legacy heuristic chain.
 */
export interface FrozenDrillingSource {
  readonly releaseId: string;
  readonly manufacturingFingerprint: string;
  readonly snapshot: ProjectManufacturingSnapshot;
}

/**
 * Pure composition: legacy resolution keeps the floor identity (piece codes,
 * dims, material) while the holes are REPLACED by the frozen routing holes
 * matched through the shared part identity. Fail-closed: a released part
 * whose identity cannot be joined, or a frozen/routed count mismatch, throws
 * — never a silent partial truth. #1302/§13.3: frozen route operations ride
 * the result as `routing` instead of being dropped — the machining adapters
 * own the representability verdict (explicit OPERATION_NOT_REPRESENTABLE,
 * never a silent approximation into holes).
 */
export interface ComposedFrozenMachining {
  readonly drilling: ProjectDrillingData;
  readonly routing?: ProjectRoutingData;
  /**
   * #1822 — frozen operations no machine adapter represents today (the door's
   * 45° gola bevel): left OUT of the machine programs and returned here so
   * every download names them — never a silent drop. Marking them as a manual
   * process in the despiece/labels is a later step.
   */
  readonly manualOperations: readonly ManualFrozenOperation[];
}

/** #1822 — a frozen operation left out of the machine programs (manual process). */
export interface ManualFrozenOperation {
  readonly partId: string;
  readonly pieceCode: string;
  readonly workshopId: string;
  readonly operation: 'bevel';
  readonly operationId: string;
  readonly angleDeg?: number;
  readonly edge?: string;
}

/** #1822 — one short Spanish line naming the operations left to a manual process. */
export function describeManualOperations(operations: readonly ManualFrozenOperation[]): string | null {
  if (operations.length === 0) return null;
  const pieces = operations.map((op) => {
    const angle = op.angleDeg !== undefined ? ` a ${op.angleDeg}°` : '';
    return `${op.pieceCode} (${op.workshopId}): bisel${angle}`;
  });
  return `Quedan fuera del programa de máquina y se hacen a mano: ${pieces.join('; ')}.`;
}

/**
 * #1822 — routing cuts (the gola notch on a side panel) left out of a machine
 * program whose adapter cannot represent them (the KDT Flexdrill writer has no
 * routing TypeNo). One Spanish line naming each piece, or null when none.
 */
export function describeRoutingLeftOut(routing: ProjectRoutingData | undefined): string | null {
  const patterns = routing?.patterns ?? [];
  if (patterns.length === 0) return null;
  const pieces = patterns.map((pattern) => {
    const id = pattern.workshopId ? ` (${pattern.workshopId})` : '';
    const count = pattern.cuts.length;
    return `${pattern.pieceCode}${id}: ${count} rebaje${count === 1 ? '' : 's'} fresado${count === 1 ? '' : 's'}`;
  });
  return `La máquina no fresa: quedan fuera del programa y se hacen a mano: ${pieces.join('; ')}.`;
}

/** Frozen routing triple → tuple, fail-closed on wire shapes that are not 3 finite coordinates. */
function frozenRoutingTriple(values: ReadonlyArray<number>): [number, number, number] {
  const [a, b, c] = values;
  if (a === undefined || b === undefined || c === undefined || values.length !== 3) {
    throw new Error(`la caja de routing congelada no tiene 3 coordenadas: ${JSON.stringify(values)}`);
  }
  return [a, b, c];
}

export function composeFrozenDrilling(
  project: Project,
  frozen: FrozenDrillingSource,
  resolved: ProjectDrillingResult,
  /**
   * #1822 — the frozen label projection of the SAME release (the codes the
   * PTX and the labels print). When given, every machined piece is named by
   * its frozen manufacturing code, not by the live despiece code (the live
   * despiece misses server-only parts such as the gola strip, which shifts
   * its Pnn numbering).
   */
  labels?: ManufacturingLabelProjection,
): ComposedFrozenMachining {
  if (labels && labels.releaseBase.releaseId !== frozen.releaseId) {
    throw new Error(
      `las etiquetas son de la liberación ${labels.releaseBase.releaseId} y el programa congelado de ${frozen.releaseId}`,
    );
  }
  const labelCodeByPart = new Map<string, string>();
  for (const piece of labels?.pieces ?? []) {
    if (!labelCodeByPart.has(piece.partId)) labelCodeByPart.set(piece.partId, piece.manufacturingPartCode);
  }
  const pieceCodeFor = (partId: string, liveCode: string): string => {
    if (!labels) return liveCode;
    const code = labelCodeByPart.get(partId);
    if (!code) {
      throw new Error(`la partida liberada ${partId} no tiene código de etiqueta congelado`);
    }
    return code;
  };
  const holesByPart = new Map<string, HoleDefinition[]>();
  const manualByPart = new Map<string, { operationId: string; angleDeg?: number; edge?: string }[]>();
  const routingByPart = new Map<string, {
    cuts: RoutingCutDefinition[];
    openingProfileId?: string;
    boundary?: string;
  }>();
  for (const unit of frozen.snapshot.routing.units) {
    for (const part of unit.parts) {
      const holes: HoleDefinition[] = [];
      const cuts: RoutingCutDefinition[] = [];
      let openingProfileId: string | undefined;
      let boundary: string | undefined;
      for (const operation of part.operations) {
        if (operation.operation === 'drill') {
          for (const hole of operation.holes) {
            holes.push({
              // The frozen wire carries the SAME face/type vocabulary the
              // resolver emitted (#477); the generated openapi type widens both
              // to string, so the boundary cast restates the real domain union.
              face: hole.face as HoleDefinition['face'],
              xMm: hole.xMm,
              yMm: hole.yMm,
              diameterMm: hole.diameterMm,
              depthMm: hole.depthMm,
              type: hole.type as HoleDefinition['type'],
            });
          }
        } else if (operation.operation === 'route') {
          // A route operation IS the resolved subtraction box (#1302/§13.3);
          // all of a part's cuts share the opening provenance (one profile
          // notches a side panel — multi-profile sides are not resolved yet).
          for (const cut of operation.routingCuts ?? []) {
            cuts.push({
              startMm: frozenRoutingTriple(cut.startMm),
              sizeMm: frozenRoutingTriple(cut.sizeMm),
            });
          }
          openingProfileId = openingProfileId ?? operation.provenance.openingProfileId;
          boundary = boundary ?? operation.provenance.boundary;
        } else if (operation.operation === 'bevel') {
          // #1822 — no machine adapter represents an angled cut today (the
          // KDT Flexdrill is a drill): the door's grip bevel stays OUT of the
          // machine programs and is returned as a manual operation, named by
          // every download — never silently dropped (#1327 slice 3).
          const manual = manualByPart.get(part.partId) ?? [];
          manual.push({
            operationId: operation.operationId,
            ...(operation.bevel ? { angleDeg: operation.bevel.angleDeg, edge: operation.bevel.edge } : {}),
          });
          manualByPart.set(part.partId, manual);
        } else {
          // Any other unknown frozen operation keeps failing closed.
          throw new Error(
            `OPERATION_NOT_REPRESENTABLE: la operación ${operation.operation} (${operation.operationId}) del programa congelado no es representable en el pack de producción`,
          );
        }
      }
      holesByPart.set(part.partId, holes);
      if (cuts.length > 0) {
        routingByPart.set(part.partId, { cuts, openingProfileId, boundary });
      }
    }
  }
  // #1822 — a frozen part WITHOUT operations that the live despiece does not
  // identify (the gola strip: opening strips are resolved by the server engine
  // only) has nothing to machine, so it is not required here. A frozen part
  // WITH operations must always be identified — its holes/cuts are never lost.
  const linkedPartIds = new Set(resolved.links.map((link) => link.partId));
  let frozenPartsCount = 0;
  let unmachinedUnlinked = 0;
  for (const unit of frozen.snapshot.routing.units) {
    for (const part of unit.parts) {
      frozenPartsCount += 1;
      if (linkedPartIds.has(part.partId)) continue;
      if (part.operations.length > 0) {
        throw new Error(
          `la pieza congelada ${part.partId} tiene mecanizado y el despiece no la identifica`,
        );
      }
      unmachinedUnlinked += 1;
    }
  }
  if (resolved.links.length !== frozenPartsCount - unmachinedUnlinked) {
    throw new Error(
      `el programa congelado cubre ${frozenPartsCount} piezas y el despiece identifica ${resolved.links.length}`,
    );
  }
  let totalHoles = 0;
  const routingPatterns: PartRoutingPattern[] = [];
  const manualOperations: ManualFrozenOperation[] = [];
  // #1061 — the release-unique workshop ID per frozen part: the unit ordinal
  // is the unit's ARRAY POSITION in the frozen snapshot ("the frozen
  // liberation order IS the manufacturing occurrence order", #781) and the
  // sequence is the part's position within its partId-sorted unit — the SAME
  // ordering rule the despiece derives its Pnn codes from.
  const workshopIdByPart = new Map<string, string>();
  frozen.snapshot.routing.units.forEach((unit, unitIndex) => {
    const sortedPartIds = unit.parts.map((part) => part.partId).sort();
    sortedPartIds.forEach((partId, seqIndex) => {
      workshopIdByPart.set(partId, workshopPieceId(unitIndex + 1, seqIndex + 1));
    });
  });
  const patterns = resolved.links.map((link, index) => {
    const holes = holesByPart.get(link.partId);
    if (!holes) {
      throw new Error(`la partida liberada ${link.partId} no tiene routing congelado`);
    }
    const legacy = resolved.patterns[index];
    if (!legacy) {
      throw new Error(`el despiece no identifica la partida liberada ${link.partId}`);
    }
    const workshopId = workshopIdByPart.get(link.partId);
    if (!workshopId) {
      throw new Error(`la partida liberada ${link.partId} no tiene ID de taller (#1061)`);
    }
    totalHoles += holes.length;
    const pieceCode = pieceCodeFor(link.partId, legacy.pieceCode);
    for (const manual of manualByPart.get(link.partId) ?? []) {
      manualOperations.push({
        partId: link.partId,
        pieceCode,
        workshopId,
        operation: 'bevel',
        ...manual,
      });
    }
    const route = routingByPart.get(link.partId);
    if (route) {
      routingPatterns.push({
        pieceCode,
        cuts: route.cuts,
        openingProfileId: route.openingProfileId,
        boundary: route.boundary,
        workshopId,
      });
    }
    return {
      pieceCode,
      moduleCode: legacy.moduleCode,
      partName: legacy.partName,
      lengthMm: legacy.lengthMm,
      widthMm: legacy.widthMm,
      // #1005 K3 — floor identity thickness reaches the machining frame.
      thicknessMm: legacy.thicknessMm,
      materialName: legacy.materialName,
      holes,
      // #1061 — machine filenames and the label barcode carry the release-
      // unique workshop ID, never the long despiece label.
      workshopId,
    };
  });
  return {
    drilling: {
      schema: 'muebles.drilling-data.v1',
      projectId: project.id,
      projectName: project.name,
      generatedAt: new Date().toISOString(),
      totalPiecesCount: patterns.length,
      totalHolesCount: totalHoles,
      patterns,
      source: 'frozen-release',
      releaseId: frozen.releaseId,
      manufacturingFingerprint: frozen.manufacturingFingerprint,
    },
    routing: routingPatterns.length > 0
      ? { schema: 'muebles.routing-data.v1', patterns: routingPatterns }
      : undefined,
    manualOperations,
  };
}

/** Safe default file name: pack-produccion-{projectName}.zip */
export function productionPackFileName(projectName: string): string {
  const trimmed = projectName.trim();
  const safe =
    trimmed
      .replace(/[^\p{L}\p{N}\-_ ]+/gu, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '') || 'proyecto';
  return `pack-produccion-${safe}.zip`;
}

function sanitizeBaseName(name: string): string {
  return name.trim().replace(/[^\p{L}\p{N}\-_]+/gu, '_') || 'proyecto';
}

function toUint8Array(data: ArrayBuffer | Uint8Array): Uint8Array {
  if (data instanceof Uint8Array) return data;
  return new Uint8Array(data);
}

/**
 * Build Production Pack ZIP workbook/pdf bytes when the project is valid.
 */
export async function buildProductionPackExport(
  project: Project,
  catalog: Catalog,
  customerName?: string,
  cuttingOptions?: ProductionPackCuttingOutputOptions,
  /** #995: the canonical release's frozen routing program. Present ⇒ the
   * drilling annex composes from frozen evidence; absent ⇒ legacy behavior
   * byte-identical. */
  frozen?: FrozenDrillingSource,
  /** #1673: the release-pinned plan PDF (plano + elevaciones), or why it is missing. */
  plan?: ProductionPackPlanPdf,
  /** #682: frozen labels of the canonical release, or why they are missing.
   * Absent ⇒ obra from before the releases: labels from its live data. */
  packLabels?: PackLabels,
  /** #1990: the hardware the obra mounts, or why it cannot be read. */
  hardware: ProjectHardware = { kind: 'live' },
): Promise<ExportProductionPackResult> {
  const issues = collectExportIssues(project, catalog);
  if (issues.length > 0) {
    return { ok: false, issues };
  }

  try {
    const baseName = sanitizeBaseName(project.name);

    // 1. Optimizer Cut List XLSX
    const cutRows = generateCutRows(project, catalog);
    const optimizerBuffer = await optimizerExport(cutRows);

    // 2. Hardware List XLSX
    const hwRows = hardware.kind === 'unavailable' ? [] : projectHardwareRows(project, catalog, hardware);
    const hardwareBuffer = hwRows.length > 0 ? await hardwareListExport(hwRows) : null;

    // 3. Piece Labels PDF
    const omissions: string[] = [];
    if (hardware.kind === 'unavailable') omissions.push(`lista de herrajes (${hardware.reason})`);
    if (packLabels?.kind === 'omitted') omissions.push(packLabels.reason);
    const unregistered = packLabels?.kind === 'release' ? (packLabels.unregistered ?? []) : [];
    if (unregistered.includes('pieces')) {
      omissions.push('etiquetas de piezas (no se pudo registrar su impresión)');
    }
    if (unregistered.includes('modules')) {
      omissions.push('etiquetas de muebles (no se pudo registrar su impresión)');
    }
    const labels =
      packLabels === undefined
        ? generatePieceLabels(project, catalog)
        : packLabels.kind === 'release' && !unregistered.includes('pieces')
          ? packLabels.pieces
          : [];
    const labelProjectName =
      (packLabels?.kind === 'release' ? packLabels.projectName : undefined) ?? project.name;
    const labelCustomerName =
      packLabels?.kind === 'release' ? packLabels.customerName : customerName;
    const labelsBuffer =
      packLabels !== undefined && labels.length === 0
        ? null
        : await pieceLabelsPdfExport({
            projectId: project.id,
            projectName: labelProjectName,
            customerName: labelCustomerName,
            labels,
          });

    // 4. Material Summary & Board Sheet Estimate PDF
    const summaryBuffer = await materialSummaryPdfExport({
      project,
      catalog,
      customerName,
    });

    // 5. Cover PDF (PROD-1.2)
    const moduleUnitCount = project.items.reduce(
      (s, it) => s + (it.quantity > 0 ? it.quantity : 0),
      0,
    );
    const coverBuffer = await productionCoverPdfExport({
      projectName: project.name,
      customerName,
      status: project.status,
      moduleUnitCount,
      cutRowCount: cutRows.length,
      readyToCut: cutRows.length > 0,
      notes: project.production?.revision
        ? `OP rev. ${project.production.revision}${project.notes ? ` — ${project.notes}` : ''}`
        : project.notes,
    });

    // 6. Despiece PDF
    const despieceBuffer = await productionDespiecePdfExport({
      projectName: project.name,
      customerName,
      rows: cutRows,
    });

    // 7. Plan + elevations PDF (#1673): the canonical release's plan, built
    // by the caller from the release-pinned scene. Absent or failed → listed
    // as omitted, never redrawn from the live project.
    let includesMachineCandidate = false;
    let elevationsBuffer: Uint8Array | null = null;
    if (plan && 'bytes' in plan) {
      elevationsBuffer = plan.bytes;
    } else {
      omissions.push(plan?.omission ?? 'plano y elevaciones (sin liberación)');
    }

    const zip = new JSZip();
    zip.file(`caratula_${baseName}.pdf`, toUint8Array(coverBuffer));
    zip.file(`optimizer_${baseName}.xlsx`, toUint8Array(optimizerBuffer));
    if (hardwareBuffer) zip.file(`herrajes_${baseName}.xlsx`, toUint8Array(hardwareBuffer));
    if (labelsBuffer) zip.file(`etiquetas_${baseName}.pdf`, toUint8Array(labelsBuffer));
    zip.file(`resumen_materiales_${baseName}.pdf`, toUint8Array(summaryBuffer));
    zip.file(`despiece_${baseName}.pdf`, toUint8Array(despieceBuffer));
    // F130: perforaciones por pieza desde la fuente real (motor F128 + reglas
    // F129); mismo schema muebles.drilling-data.v1 que el reporte individual.
    try {
      const resolved = resolveProjectDrilling({ project, catalog });
      // #1850 E7: holes the resolver could not place make the annex
      // incomplete — never write a partial file as if it were whole.
      const blocking = resolved.resolutionIssues;
      if (!frozen && blocking.length > 0) {
        throw new Error(
          `${blocking.length} perforación(es) sin resolver: ${blocking
            .map((issue) => issue.message)
            .slice(0, 3)
            .join('; ')}`,
        );
      }
      // #995: frozen evidence replaces the heuristic holes when the project's
      // canonical release governs; the legacy chain keeps everything else.
      const composed = frozen
        ? composeFrozenDrilling(project, frozen, resolved)
        : { drilling: resolved.data, manualOperations: [] };
      zip.file(
        `perforaciones_${baseName}.json`,
        JSON.stringify(composed.drilling, null, 2),
      );
      // #1822 — operations no machine makes are named, never silently dropped.
      const manualNote = describeManualOperations(composed.manualOperations);
      if (manualNote) omissions.push(manualNote);
    } catch (error) {
      // Unresolvable project keeps the rest of the pack intact — surfaced in
      // the omissions note, never silently: a frozen-composition failure is
      // missing evidence, and the operator must see it.
      // #1850 E7: named in the legacy chain too.
      omissions.push(
        `${frozen ? 'perforaciones congeladas' : 'perforaciones'}: ${error instanceof Error ? error.message : 'error desconocido'}`,
      );
    }
    if (elevationsBuffer) {
      zip.file(`plano_${baseName}.pdf`, toUint8Array(elevationsBuffer));
    }

    // 8. Visual Cut Layout PDF for manual cutting (PROD-4.2 / F072)
    try {
      const cutPreviewBuffer = await cutPreviewPdfExport({
        projectId: project.id,
        projectName: project.name,
        customerName,
        cutRows,
      });
      zip.file(`preview_corte_visual_${baseName}.pdf`, toUint8Array(cutPreviewBuffer));
    } catch {
      omissions.push('preview de corte');
    }

    // 9. Assembly sheets (PROD-4.1) best-effort
    try {
      if (hardware.kind === 'unavailable') throw new Error(hardware.reason);
      const assemblyBuffer = await assemblySheetsPdfExport({
        project,
        catalog,
        customerName,
        ...(hardware.kind === 'release' ? { releaseHardware: hardware.release } : {}),
      });
      zip.file(`armado_${baseName}.pdf`, toUint8Array(assemblyBuffer));
    } catch {
      omissions.push('hojas de armado');
    }

    // 10. Thermal labels ZPL (default preset) for Zebra printers (F071).
    // The Etiquetas tab lets the shop customize preset/DPI for direct
    // downloads; the pack always carries the standard 100x50 @ 203 dpi.
    try {
      if (packLabels === undefined || labels.length > 0) {
        const zplContent = pieceBatchToZpl(labels, '100x50', {
          dpi: 203,
          includeBorder: true,
          projectId: project.id,
          revision: project.production?.revision?.toString(),
        });
        zip.file(`etiquetas_zpl_${baseName}.zpl`, zplContent);
      }
    } catch {
      omissions.push('etiquetas ZPL');
    }

    // #682: kinds of labels that travel in this pack, to register their print.
    const includedLabels: PackLabelKind[] = labels.length > 0 ? ['pieces'] : [];

    // 11. Module / Package Labels PDF & ZPL (F092)
    try {
      const modLabels =
        packLabels === undefined
          ? generateModuleLabels(project, catalog, {
              customerName,
              revision: project.production?.revision?.toString(),
            })
          : packLabels.kind === 'release' && !unregistered.includes('modules')
            ? packLabels.modules
            : [];
      if (modLabels.length > 0) {
        const modLabelsBuffer = await moduleLabelsPdfExport({
          projectId: project.id,
          projectName: labelProjectName,
          customerName: labelCustomerName,
          labels: modLabels,
          revision: project.production?.revision?.toString(),
        });
        zip.file(`etiquetas_muebles_${baseName}.pdf`, toUint8Array(modLabelsBuffer));
        includedLabels.push('modules');

        try {
          const modZpl = moduleBatchToZpl(modLabels, '100x150', {
            dpi: 203,
            includeBorder: true,
            projectId: project.id,
            revision: project.production?.revision?.toString(),
          });
          zip.file(`etiquetas_muebles_zpl_${baseName}.zpl`, modZpl);
        } catch {
          // best effort
        }
      }
    } catch {
      omissions.push('etiquetas de muebles');
    }

    // 12. Cutting output. #691: this uses the same explicit request authority
    // as direct download. Unknown/error/blocked states fail the whole pack;
    // only a confirmed-empty response may preserve the legacy PTX.
    // #1850 E3: a saved plan only travels when it still describes the live
    // demand — never a saw file with the old measures next to the new
    // despiece. A stale plan is a named omission.
    const cutPlanIsCurrent =
      project.cutPlan != null && cutPlanMatchesCutRows(project.cutPlan, cutRows);
    if (project.cutPlan && project.cutPlan.sheets.length > 0 && !cutPlanIsCurrent) {
      omissions.push(
        'archivo de corte: el plan de corte guardado no coincide con el despiece actual — regeneralo antes de cortar',
      );
    }
    if (project.cutPlan && project.cutPlan.sheets.length > 0 && cutPlanIsCurrent) {
      const selectedGenerator =
        cuttingOptions?.generateSelected ?? generateSelectedCuttingOutput;
      const legacyGenerator = cuttingOptions?.generateLegacy ?? ptxCutPlanExport;
      const cuttingFiles = await runWithCuttingOutputAuthority(
        cuttingOptions?.cuttingOutputState ?? {
          status: 'loading',
          scopeKey: null,
        },
        {
          selected: async (selection: MachineOutputSelection) => {
            const bundles: readonly MachineArtifactBundle[] =
              await selectedGenerator(project.cutPlan!, selection, 'unified');
            if (bundles.length === 0) {
              throw new Error('La salida de corte configurada no generó archivos.');
            }
            if (bundles.some((bundle) => bundle.manifest.validationStatus !== 'VALIDATED')) {
              includesMachineCandidate = true;
            }
            return bundles.flatMap((bundle) => [
              {
                fileName: bundle.artifact.fileName,
                bytes: bundle.artifact.bytes,
              },
              {
                fileName: `${bundle.artifact.fileName}.manifest.json`,
                bytes: new TextEncoder().encode(bundle.manifestJson),
              },
            ]);
          },
          legacy: () => {
            try {
              return [
                {
                  fileName: `seccionadora_${baseName}.ptx`,
                  bytes: legacyGenerator({
                    cutPlan: project.cutPlan!,
                    projectName: project.name,
                    customerName,
                    projectCode: project.id,
                  }),
                },
              ];
            } catch (error) {
              omissions.push(
                `corte PTX seccionadora: ${error instanceof Error ? error.message : 'error desconocido'}`,
              );
              return [];
            }
          },
        },
      );
      for (const file of cuttingFiles) {
        zip.file(file.fileName, file.bytes);
      }
    }

    const zipContent = await zip.generateAsync({ type: 'uint8array' });

    return {
      ok: true,
      fileName: productionPackFileName(project.name),
      bytes: zipContent,
      omissions,
      includesMachineCandidate,
      includedLabels,
    };
  } catch (error) {
    if (error instanceof DomainError) {
      return { ok: false, issues: [domainErrorToExportIssue(error)] };
    }
    if (error instanceof CuttingOutputUnavailableError) {
      return {
        ok: false,
        issues: [{ message: error.message, field: 'machineOutputSelection' }],
      };
    }
    return {
      ok: false,
      issues: [
        {
          message:
            error instanceof Error
              ? error.message
              : 'Error inesperado al generar el pack de producción',
          field: 'export',
        },
      ],
    };
  }
}
