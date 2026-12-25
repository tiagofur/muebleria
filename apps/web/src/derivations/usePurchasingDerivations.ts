/**
 * usePurchasingDerivations — production/purchasing derivations for the shell
 * (F120 extract from App.tsx): picking lists per plant-active project,
 * warehouse aggregates, FabricScreen metrics, stock debit lines.
 */

import { useCallback, useMemo } from 'react';

import type {
  BoardSheetEstimate,
  Catalog,
  Customer,
  EdgeBand,
  HardwarePurchaseRow,
  MaterialBoard,
  MaterialStock,
  Module,
  PickingMaterial,
  ProductionCutRow,
  Project,
  ReleaseRequirementLine,
  StockMaterialKind,
  WarehouseProjectInput,
} from '@granete/domain';
import {
  releaseAuthorityOf,
  computeProductionTotals,
  estimateBoardSheets,
  filterProjectsByProcessStage,
  generateCutRows,
  generateHardwareList,
  generateProjectMaterialSummary,
  hasSheetCount,
  missingSheetFormatMessage,
  requirementLinesFromContext,
} from '@granete/domain';
import {
  filterProductionVisible,
  resolveCustomerName,
  type ActiveProjectMaterial,
  type FabricProjectMetrics,
} from '@granete/ui';
import type { StockCatalogView } from './stockCatalog';

import type { StockDebitLine } from '../stores/purchasingStore';

export interface PurchasingDerivationsDeps {
  readonly catalog: Catalog | null;
  readonly projects: readonly Project[];
  readonly materials: readonly MaterialBoard[];
  readonly customers: readonly Customer[];
  readonly edges: readonly EdgeBand[];
  readonly modules: readonly Module[];
  readonly stockRows: MaterialStock[] | null;
  readonly stockCatalog: StockCatalogView;
}

export function usePurchasingDerivations(deps: PurchasingDerivationsDeps) {
  const { catalog, projects, materials, customers, edges, modules, stockRows, stockCatalog } = deps;

  /**
   * Fase 3 — Compras/Almacén: picking lists per plant-active project.
   * Derives hardware rows + cut rows (and sheet estimates for Tableros)
   * from the domain; unresolved projects contribute empty lists.
   */
  const purchasingProjects = useMemo((): ActiveProjectMaterial[] => {

    // Process stage gating — Almacén only sees works whose engineering was
    // sent but whose materials are not released yet (stage "almacen").
    return filterProjectsByProcessStage(
      filterProductionVisible(projects),
      'almacen',
    ).filter((project) => catalog || releaseAuthorityOf(project)?.source === 'canonical').map((project) => {
      if (releaseAuthorityOf(project)?.source === 'canonical') {
        return { projectId: project.id, projectName: project.name, canonical: true, hardware: [], cutRows: [] };
      }
      if (!catalog) return { projectId: project.id, projectName: project.name, hardware: [], cutRows: [] };
      let hardware: readonly HardwarePurchaseRow[] = [];
      let cutRows: readonly ProductionCutRow[] = [];
      let sheetEstimates: readonly BoardSheetEstimate[] = [];
      try {
        hardware = generateHardwareList(project, catalog);
      } catch {
        // Unresolved BOM → project shows without a hardware list.
      }
      try {
        cutRows = generateCutRows(project, catalog);
      } catch {
        // Unresolved despiece → project shows without boards/edges.
      }
      try {
        const summary = generateProjectMaterialSummary(project, catalog);
        // A material without a format stays in the list as an explicit block (#1852).
        sheetEstimates = estimateBoardSheets(summary.materials, materials);
      } catch {
        // No sheet estimate → Tableros falls back to pieces/m².
      }
      return {
        projectId: project.id,
        projectName: project.name,
        hardware,
        cutRows,
        sheetEstimates,
      };
    });
  }, [catalog, projects, materials]);

  const warehouseProjects = useMemo((): readonly WarehouseProjectInput[] => {
    return filterProjectsByProcessStage(
      filterProductionVisible(projects),
      'almacen',
    ).map((project) => {
      if (releaseAuthorityOf(project)?.source === 'canonical') {
        const lines = project.materialPlanning?.requirements?.lines ?? [];
        const quantity = (kind: StockMaterialKind): number => lines.filter((line) => line.kind === kind).reduce((sum, line) => sum + line.quantity, 0);
        return { ...project, customerLabel: resolveCustomerName(project.customerId, customers),
          boardAreaM2: 0, frozenBoardSheets: quantity('tableros'),
          edgeLengthMl: quantity('cintillas'), hardwareCount: quantity('herrajes') };
      }
      const purchProj = purchasingProjects.find((p) => p.projectId === project.id);
      let boardAreaM2 = 0;
      let edgeLengthMl = 0;
      let hardwareCount = 0;
      if (purchProj) {
        const totals = computeProductionTotals(purchProj.cutRows);
        boardAreaM2 = totals.totalAreaM2;
        edgeLengthMl = totals.totalEdgeMl;
        hardwareCount = purchProj.hardware.reduce((sum, row) => sum + row.quantity, 0);
      }
      return {
        ...project,
        customerLabel: resolveCustomerName(project.customerId, customers),
        boardAreaM2: Math.round(boardAreaM2 * 100) / 100,
        edgeLengthMl: Math.round(edgeLengthMl * 10) / 10,
        hardwareCount,
      };
    });
  }, [projects, purchasingProjects, customers]);

  // F096 — presentation DTO for the FabricScreen board. The shell owns the
  // domain calls; the React screen only renders this already-resolved data.
  const fabricMetricsByProject = useMemo<Readonly<Record<string, FabricProjectMetrics>>>(() => {
    const edgeBandColors = Object.fromEntries(
      edges.map((edge) => [edge.code, edge.previewColor]),
    );
    return Object.fromEntries(purchasingProjects.map((project) => [project.projectId, {
      ...computeProductionTotals(project.cutRows),
      sheetEstimates: project.sheetEstimates ?? [],
      edgeBandColors,
    }]));
  }, [purchasingProjects, edges]);

  const moduleLabelForFabric = useCallback((moduleId: string) => {
    const module = modules.find((candidate) => candidate.id === moduleId);
    return module ? `${module.code} · ${module.name}` : moduleId;
  }, [modules]);

  /**
   * Líneas de stock que un despacho de picking descuenta (06 §3): solo
   * materiales con fila de stock (backward compatible). Herrajes por
   * hardwareId; tableros por materialId de la estimación de planchas;
   * cintillas resolviendo el código de canto → id de catálogo.
   */
  const stockDebitLinesFor = useCallback(
    (
      projectId: string,
      material: PickingMaterial,
    ): Array<{ kind: StockMaterialKind; materialId: string; quantity: number }> => {
      if (!stockRows) return [];
      const project = purchasingProjects.find((p) => p.projectId === projectId);
      if (!project) return [];
      const tracked = (kind: StockMaterialKind, id: string | undefined): id is string =>
        Boolean(id) && stockRows.some((r) => r.kind === kind && r.materialId === id);

      if (material === 'herrajes') {
        return project.hardware
          .filter((h) => tracked('herrajes', h.hardwareId))
          .map((h) => ({
            kind: 'herrajes' as const,
            materialId: h.hardwareId!,
            quantity: h.purchaseQuantity,
          }));
      }
      if (material === 'tableros') {
        const sheets = (project.sheetEstimates ?? []).filter((s) => tracked('tableros', s.materialId));
        // #1852: dispatching without knowing how many boards leave would keep
        // the stock untouched in silence. The picking store shows this reason.
        const unknown = sheets.filter((s) => !hasSheetCount(s));
        if (unknown.length > 0) throw new Error(missingSheetFormatMessage(unknown));
        return sheets
          .filter(hasSheetCount)
          .map((s) => ({
            kind: 'tableros' as const,
            materialId: s.materialId,
            quantity: s.estimatedSheets,
          }));
      }
      const totals = computeProductionTotals(project.cutRows);
      const lines: Array<{ kind: StockMaterialKind; materialId: string; quantity: number }> =
        [];
      for (const e of totals.edges) {
        const id = stockCatalog.edgeIdByCode[e.edgeBandCode ?? e.key];
        if (tracked('cintillas', id)) {
          lines.push({ kind: 'cintillas', materialId: id, quantity: e.ml });
        }
      }
      return lines;
    },
    [purchasingProjects, stockRows, stockCatalog],
  );


  /**
   * OC-050: requirement lines of a project's released BOM (herrajes por
   * hardwareId con compra por paquete, tableros por planchas estimadas,
   * cintillas por ml de canto) — the input for materializing the planning
   * snapshot. Unlike stockDebitLinesFor, untracked materials are included:
   * a requirement exists whether or not the warehouse tracks the material.
   */
  const requirementLinesFor = useCallback(
    (
      projectId: string,
    ): ReleaseRequirementLine[] => {
      if (!purchasingProjects.some((p) => p.projectId === projectId)) return [];
      const source = projects.find((p) => p.id === projectId);
      if (!source || !catalog) return [];
      // #1852: the ONE line builder. An unresolved piece, a material without a
      // board format or an unknown edge throws by name instead of leaving the
      // requirement short.
      return requirementLinesFromContext(source, catalog, materials, stockCatalog.edgeIdByCode);
    },
    [purchasingProjects, projects, catalog, materials, stockCatalog],
  );

  return {
    purchasingProjects,
    warehouseProjects,
    fabricMetricsByProject,
    moduleLabelForFabric,
    stockDebitLinesFor,
    requirementLinesFor,
  };
}
