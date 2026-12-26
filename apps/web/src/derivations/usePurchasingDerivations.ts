/**
 * usePurchasingDerivations — production/purchasing derivations for the shell
 * (F120 extract from App.tsx): picking lists per plant-active project,
 * warehouse aggregates, FabricScreen metrics, picking lines.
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
  ProjectPickingState,
  ReleaseRequirementLine,
  StockMaterialKind,
  WarehouseProjectInput,
} from '@granete/domain';
import {
  canonicalDispatchOf,
  isInstallationClosed,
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

import type { PickingLine } from '../stores/purchasingStore';

export interface PurchasingDerivationsDeps {
  readonly catalog: Catalog | null;
  readonly projects: readonly Project[];
  readonly materials: readonly MaterialBoard[];
  readonly customers: readonly Customer[];
  readonly edges: readonly EdgeBand[];
  readonly modules: readonly Module[];
  readonly stockRows: MaterialStock[] | null;
  readonly stockCatalog: StockCatalogView;
  /** `null` = not read (yet): which lists left is unknown. */
  readonly pickingStates: readonly ProjectPickingState[] | null;
}

export function usePurchasingDerivations(deps: PurchasingDerivationsDeps) {
  const { catalog, projects, materials, customers, edges, modules, stockRows, stockCatalog, pickingStates } = deps;

  /**
   * Fase 3 — Compras/Almacén: picking lists per plant-active project.
   * Derives hardware rows + cut rows (and sheet estimates for Tableros)
   * from the domain; unresolved projects contribute empty lists.
   */
  const purchasingProjects = useMemo((): ActiveProjectMaterial[] => {
    // #1895: an obra with a canonical release stays until its material left,
    // with the quantities frozen by the release.
    const canonical = !pickingStates ? [] : projects.flatMap((project): ActiveProjectMaterial[] => {
      const dispatch = canonicalDispatchOf(project, pickingStates);
      if (!dispatch || (dispatch.stage === 'complete' && isInstallationClosed(project.installation))) return [];
      return [{ projectId: project.id, projectName: project.name, dispatch, hardware: [], cutRows: [] }];
    });
    if (!catalog) return canonical;

    // Process stage gating — Almacén only sees works whose engineering was
    // sent but whose materials are not released yet (stage "almacen").
    return [...canonical, ...filterProjectsByProcessStage(
      filterProductionVisible(projects),
      'almacen',
    ).filter((project) => releaseAuthorityOf(project)?.source !== 'canonical').map((project) => {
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
    })];
  }, [catalog, projects, materials, pickingStates]);

  const warehouseProjects = useMemo((): readonly WarehouseProjectInput[] => {
    const dispatchOf = new Map(purchasingProjects.map((p) => [p.projectId, p.dispatch]));
    const legacyQueue = new Set(filterProjectsByProcessStage(filterProductionVisible(projects), 'almacen')
      .filter((p) => releaseAuthorityOf(p)?.source !== 'canonical'));
    return projects.filter((project) => {
      const stage = dispatchOf.get(project.id)?.stage;
      return stage === 'preparing' || stage === 'pending' || legacyQueue.has(project);
    }).map((project) => {
      const dispatch = dispatchOf.get(project.id);
      if (dispatch) {
        const lines = dispatch.lists.flatMap((list) => list.lines);
        const quantity = (kind: StockMaterialKind): number => lines.filter((line) => line.kind === kind).reduce((sum, line) => sum + line.quantity, 0);
        return { ...project, requiredPicking: dispatch.lists.map((list) => list.material), customerLabel: resolveCustomerName(project.customerId, customers),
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
   * Lo que una lista de picking entrega (06 §3), completo: el servidor decide
   * qué materiales tienen saldo y descuenta sólo esos (#680). Herrajes por
   * hardwareId; tableros por la estimación de planchas; cintillas resolviendo
   * el código de canto → id de catálogo.
   */
  const pickingLinesFor = useCallback(
    (projectId: string, material: PickingMaterial): PickingLine[] => {
      const project = purchasingProjects.find((p) => p.projectId === projectId);
      if (!project) throw new Error('La obra ya no está en almacén; recargá la pantalla.');
      const lines: PickingLine[] = [];
      if (material === 'herrajes') {
        for (const h of project.hardware) {
          if (h.hardwareId) lines.push({ materialId: h.hardwareId, quantity: h.purchaseQuantity });
        }
      } else if (material === 'tableros') {
        const sheets = project.sheetEstimates ?? [];
        // #1852: dispatching without knowing how many boards leave would keep
        // the stock untouched in silence. The picking store shows this reason.
        // A board the warehouse does not track has no balance to protect.
        const unknown = sheets.filter(
          (s) =>
            !hasSheetCount(s) &&
            (!stockRows || stockRows.some((r) => r.kind === 'tableros' && r.materialId === s.materialId)),
        );
        if (unknown.length > 0) throw new Error(missingSheetFormatMessage(unknown));
        for (const s of sheets) {
          if (hasSheetCount(s)) lines.push({ materialId: s.materialId, quantity: s.estimatedSheets });
        }
      } else {
        for (const e of computeProductionTotals(project.cutRows).edges) {
          const materialId = stockCatalog.edgeIdByCode[e.edgeBandCode ?? e.key];
          if (materialId) lines.push({ materialId, quantity: e.ml });
        }
      }
      return lines.filter((line) => line.quantity > 0);
    },
    [purchasingProjects, stockRows, stockCatalog],
  );

  /**
   * OC-050: requirement lines of a project's released BOM (herrajes por
   * hardwareId con compra por paquete, tableros por planchas estimadas,
   * cintillas por ml de canto) — the input for materializing the planning
   * snapshot. A requirement exists whether or not the warehouse tracks the
   * material.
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
    pickingLinesFor,
    requirementLinesFor,
  };
}
