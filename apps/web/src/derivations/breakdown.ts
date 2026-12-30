/**
 * Pure breakdown derivations for the shell (F120 extract from App.tsx):
 * module cost preview (MOD-06), display-breakdown unification and the
 * selected-project quote computation (PRJ-06 / UX-03).
 */

import type {
  Module,
  OptionChoices,
  Project,
  QuoteBreakdown,
  Workspace,
} from '@granete/domain';
import {
  calcProjectBreakdown,
  calcProjectBreakdownWithProfileDemand,
  defaultMeasurePresetId,
  resolveBom,
  resolvedHardwareNotices,
  type ProfileDemandLine,
} from '@granete/domain';
import type { ServedBreakdown } from '@granete/storage';
import {
  canShowPricePreview,
  canShowProjectPricePreview,
  defaultOptionChoicesForModule,
  requiredGroupCodesForModule,
  selectableGroupCodesForModule,
  type CostPreview,
} from '@granete/ui';

/**
 * #1579: los avisos del motor para el mueble del preview, leídos del BOM
 * resuelto con las mismas opciones y el mismo preset que el costo. Best
 * effort a propósito: sin avisos no hay lista, y nunca hay error.
 */
function modulePreviewNotices(
  module: Module,
  choices: OptionChoices,
  catalog: Workspace['catalog'],
  measurePresetId: string | undefined,
): readonly string[] {
  try {
    const bom = resolveBom(module, choices, catalog, measurePresetId);
    return [...resolvedHardwareNotices(bom.hardwareLines), ...(bom.notices ?? [])];
  } catch {
    return [];
  }
}

/**
 * MOD-06: domain cost preview for a single saved module using default option
 * choices. Pure wiring in the shell — UI only receives the cost preview.
 */
export function computeModuleCostPreview(
  module: Module,
  catalog: Workspace['catalog'],
): {
  costPreview: CostPreview | null;
  previewBlocked: boolean;
  missingGroups: readonly string[];
  previewError: string | null;
} {
  const required = requiredGroupCodesForModule(module, catalog.optionGroups, catalog.components, catalog.structures);
  const choices = defaultOptionChoicesForModule(
    module,
    catalog.optionGroups,
    catalog.components,
    catalog.structures,
    catalog.agregados,
  ) as OptionChoices;
  const gate = canShowPricePreview(required, choices);
  if (!gate.ok) {
    return {
      costPreview: null,
      previewBlocked: true,
      missingGroups: gate.missingGroups,
      previewError: null,
    };
  }

  const measurePresetId = defaultMeasurePresetId(module);
  const now = new Date().toISOString();
  const project: Project = {
    id: 'module-preview-project',
    name: 'Preview módulo',
    customerId: 'Preview',
    currency: 'MXN',
    marginFactor: 1.35,
    laborFixedCost: 0,
    status: 'draft',
    items: [
      {
        id: 'module-preview-item',
        moduleId: module.id,
        quantity: 1,
        optionChoices: choices,
        // Modules with commercial presets demand a selection — preview with
        // the default one (first), like the add-item flow does.
        measurePresetId,
      },
    ],
    createdAt: now,
    updatedAt: now,
  };

  try {
    const costPreview = calcProjectBreakdown(project, catalog);
    return {
      costPreview: {
        ...costPreview,
        // #1579: avisos del motor junto al costo (una puerta más alta que la
        // última banda de la tabla de bisagras). Aislados del costo: un fallo
        // al calcularlos nunca bloquea un preview que antes funcionaba.
        notices: modulePreviewNotices(module, choices, catalog, measurePresetId),
      },
      previewBlocked: false,
      missingGroups: [],
      previewError: null,
    };
  } catch (e) {
    // Honest missing list: every used group (required or optional) without a
    // default choice — NOT a blanket dump of all required groups, which
    // pointed users at groups that were fine (F087 follow-up).
    const selectable = selectableGroupCodesForModule(
      module,
      catalog.optionGroups,
      catalog.components,
      catalog.structures,
      catalog.agregados,
      // #1502: los grupos de accesorios declarados por los kits entran en la
      // lista honesta de faltantes.
      catalog.optionGroups,
    );
    const missing = selectable.filter((code) => !choices[code]?.trim());
    return {
      costPreview: null,
      previewBlocked: true,
      missingGroups: missing,
      previewError: e instanceof Error ? e.message : null,
    };
  }
}

/**
 * PRJ-06 / UX-03: domain breakdown for the selected project when option gate
 * is open. Preserves the engine's error message so the user sees *why* the
 * quote is blocked (missing material, invalid dims, …).
 */
export function computeSelectedProjectBreakdown(
  project: Project | undefined,
  catalog: Workspace['catalog'],
  /** Per-item governed joinery demand (#989): index-aligned with
   * project.items, server-derived by the authoring resolve. Absent or short
   * entries price exactly as before — byte-identical regression. */
  profileDemandPerItem?: ReadonlyArray<readonly ProfileDemandLine[] | undefined>,
): {
  breakdown: QuoteBreakdown | null;
  previewBlocked: boolean;
  missingGroups: readonly string[];
  /** Human-readable reason when the breakdown threw (missing ref, bad dims, …). */
  breakdownError: string | null;
} {
  if (!project) {
    return { breakdown: null, previewBlocked: false, missingGroups: [], breakdownError: null };
  }
  if (project.items.length === 0) {
    return { breakdown: null, previewBlocked: false, missingGroups: [], breakdownError: null };
  }

  const gate = canShowProjectPricePreview(
    project,
    catalog.modules,
    catalog.optionGroups,
    catalog.components,
    catalog.structures,
    // #1555: el gate del quote local ve agregados y grupos accesorios — un
    // accesorio requerido del kit del cajón elegido bloquea el preview igual
    // que en el resolve conectado (fail-closed simétrico).
    catalog.agregados,
    catalog.optionGroups,
    // #1627: sólo las opciones activas de un selector de insertos cuentan.
    catalog.hardware,
  );
  if (!gate.ok) {
    return {
      breakdown: null,
      previewBlocked: true,
      missingGroups: gate.missingGroups,
      breakdownError: null,
    };
  }

  try {
    const breakdown = calcProjectBreakdownWithProfileDemand(project, catalog, profileDemandPerItem);
    return { breakdown, previewBlocked: false, missingGroups: [], breakdownError: null };
  } catch (e) {
    const reason =
      e instanceof Error
        ? e.message
        : 'No se pudo calcular el presupuesto.';
    return {
      breakdown: null,
      previewBlocked: true,
      missingGroups: [],
      breakdownError: reason,
    };
  }
}

/**
 * Sale price per project. A frozen snapshot wins; otherwise, with a server the
 * price is the served one or none (#1884): the local mirror does not know the
 * parameters and edits of a designed furniture, so it would show the price of
 * its default composition. Without a server (guest) the local one is all there is.
 */
export function computeProjectSalePrices(
  projects: readonly Project[],
  catalog: Workspace['catalog'],
  served: Readonly<Record<string, ServedBreakdown>>,
  hasServer: boolean,
): Record<string, number | null> {
  const prices: Record<string, number | null> = {};
  for (const project of projects) {
    if (project.priceSnapshot) {
      prices[project.id] = project.priceSnapshot.breakdown.salePrice;
    } else if (hasServer) {
      const price = served[project.id];
      prices[project.id] = price && !price.priceMissing ? price.salePrice : null;
    } else {
      prices[project.id] =
        computeSelectedProjectBreakdown(project, catalog).breakdown?.salePrice ?? null;
    }
  }
  return prices;
}
