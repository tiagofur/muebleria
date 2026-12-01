/**
 * #1673 PS-10 — web pipeline of the plan PDF: the scene the screen shows →
 * the same SVG sheets (`renderPlanPrintSheets`) → pdf-lib with the title
 * block (`planSheetPdfExport`) → download.
 *
 * Facts of the title block come from the exact pin: the release's own
 * `releasedAt` (never a createdAt in its place; absent → «Sin fecha») and
 * the customer's name only.
 */
import type { PlanSceneInput, PlanVariant } from '@granete/domain';
import { planSheetPdfExport, type PlanSheetMeasureIntent, type PlanSheetPdfFooter } from '@granete/excel';
import { renderPlanPrintSheets } from '@granete/ui';
import { deliverExcelFile } from './exportOptimizer';

export interface PlanPdfFacts {
  readonly projectName: string;
  readonly customerName?: string | null;
  /** «Liberación 2» / «Revisión 5»; ignored for a draft («Borrador»). */
  readonly pinnedLabel?: string;
  /** The exact pinned release's `releasedAt`; null/undefined → «Sin fecha». */
  readonly releasedAt?: string | null;
}

export type PlanPdfResult =
  | { readonly ok: true; readonly fileName: string; readonly bytes: Uint8Array; readonly pages: number }
  | { readonly ok: false; readonly message: string };

const MEASURE_INTENTS: readonly PlanSheetMeasureIntent[] = ['preliminary', 'field', 'approved', 'fabrication'];

export function planPdfFooter(scene: PlanSceneInput, facts: PlanPdfFacts): PlanSheetPdfFooter {
  const intent = scene.roomGeometry.provenance?.measureIntent;
  return {
    projectName: facts.projectName,
    customerName: facts.customerName ?? null,
    pinLabel: scene.isDraft ? 'Borrador' : facts.pinnedLabel ?? 'Revisión fijada',
    isDraft: scene.isDraft,
    // A draft has no release; a pinned sheet only ever prints its release date.
    date: !scene.isDraft && facts.releasedAt ? { label: 'Liberada', iso: facts.releasedAt } : null,
    measureIntent: MEASURE_INTENTS.find((m) => m === intent) ?? null,
  };
}

export function planPdfFileName(projectName: string, pinLabel: string): string {
  const slug = (value: string): string =>
    value
      .trim()
      .replace(/[^\p{L}\p{N}\-_ ]+/gu, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '');
  return `plano-${slug(projectName) || 'proyecto'}-${slug(pinLabel) || 'plano'}.pdf`.toLowerCase();
}

export async function buildPlanSheetPdf(scene: PlanSceneInput, variant: PlanVariant, facts: PlanPdfFacts): Promise<PlanPdfResult> {
  const sheets = renderPlanPrintSheets(scene, variant);
  if (sheets.length === 0) {
    return {
      ok: false,
      message: scene.isDraft
        ? 'Este plano es un borrador: Ingeniería, Producción e Instalación imprimen una liberación fijada.'
        : 'El plano no tiene muros ni muebles para imprimir.',
    };
  }
  const footer = planPdfFooter(scene, facts);
  try {
    const bytes = await planSheetPdfExport({ sheets, footer });
    return { ok: true, fileName: planPdfFileName(facts.projectName, footer.pinLabel), bytes, pages: sheets.length };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'No se pudo generar el PDF del plano.' };
  }
}

export async function downloadPlanSheetPdf(scene: PlanSceneInput, variant: PlanVariant, facts: PlanPdfFacts): Promise<PlanPdfResult & { delivery?: string }> {
  const result = await buildPlanSheetPdf(scene, variant, facts);
  if (!result.ok) return result;
  const delivery = await deliverExcelFile(result.bytes, result.fileName);
  return { ...result, delivery };
}

/**
 * #1673 consolidation — the production documents («Elevaciones» and the
 * pack) print the plan of the project's canonical release: its exact design
 * revision, never the live project. No release → no plan, said in words.
 */
export interface ReleasedPlan {
  readonly scene: PlanSceneInput;
  readonly releaseNumber?: number;
  readonly releasedAt?: string | null;
}

/** Fetches the plan scene of a project's canonical release (null = no canonical release). */
export type ReleasedPlanFetcher = (projectId: string) => Promise<ReleasedPlan | null>;

export const RELEASE_REQUIRED_MESSAGE =
  'El plano y las elevaciones se imprimen desde una liberación: liberá el diseño para descargarlos.';

export async function buildReleasedPlanPdf(projectName: string, customerName: string | null | undefined, released: ReleasedPlan): Promise<PlanPdfResult> {
  return buildPlanSheetPdf(released.scene, 'production', {
    projectName,
    customerName,
    pinnedLabel: released.releaseNumber !== undefined ? `Liberación ${released.releaseNumber}` : 'Liberación',
    releasedAt: released.releasedAt ?? null,
  });
}
