/**
 * #1666 PS-3 — what each moment shows (ADR-0011 / plan-sheets §3.4). The
 * variants only change layers and the pinned revision, never the geometry.
 */
import type { PlanVariant } from './types';

export interface PlanLayerSet {
  readonly variant: PlanVariant;
  readonly walls: true;
  readonly openings: true;
  /** How a furniture is named: the commercial name or the code. */
  readonly furnitureLabel: 'name' | 'code';
  /** Totals only (sales) or every chain. */
  readonly dimensions: 'totals' | 'full';
  readonly utilities: boolean;
  /** Whether a draft (unpinned) scene may be shown, marked as such. */
  readonly draftAllowed: boolean;
}

const LAYERS: Readonly<Record<PlanVariant, PlanLayerSet>> = {
  sales: { variant: 'sales', walls: true, openings: true, furnitureLabel: 'name', dimensions: 'totals', utilities: false, draftAllowed: true },
  engineering: { variant: 'engineering', walls: true, openings: true, furnitureLabel: 'code', dimensions: 'full', utilities: true, draftAllowed: false },
  production: { variant: 'production', walls: true, openings: true, furnitureLabel: 'code', dimensions: 'full', utilities: false, draftAllowed: false },
  installation: { variant: 'installation', walls: true, openings: true, furnitureLabel: 'code', dimensions: 'full', utilities: true, draftAllowed: false },
};

export function layerSet(variant: PlanVariant): PlanLayerSet {
  return LAYERS[variant];
}
