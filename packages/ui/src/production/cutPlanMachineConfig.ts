/**
 * #1818 — cutting parameters bound to the selected machine output.
 *
 * The export-layer resolver owns the values (receiver policy + profile); this
 * module only compares a plan's configuration with them. It never relaxes or
 * replaces the PTX compiler gates, which stay as the safety net.
 */

import type { CutPlan } from '@granete/domain';

export interface MachineCutConfig {
  readonly sawKerfMm?: number;
  readonly cutTrimMm?: {
    readonly topMm: number;
    readonly bottomMm: number;
    readonly leftMm: number;
    readonly rightMm: number;
  };
  readonly requiresLongitudinalRipFirst?: boolean;
}

/**
 * Compiler blockers caused only by a configuration that does not match the
 * machine: regenerating with the machine's values resolves them.
 */
export const MACHINE_CONFIG_BLOCKER_CODES: ReadonlySet<string> = new Set([
  'ptx_compile.kerf_not_uniform',
  'ptx_compile.trim_geometry_mismatch',
  'ptx_compile.pattern_crosscut_first_unsupported',
]);

/**
 * True when a saw plan was generated with parameters the selected output does
 * not accept. Nesting plans never go to the panel saw, so nothing pins them.
 */
export function cutPlanOutdatedForMachine(
  plan: CutPlan | null,
  machine: MachineCutConfig | null,
): boolean {
  if (!plan || !machine) return false;
  const { config } = plan;
  if ((config.cutStrategy ?? 'saw-guillotine') !== 'saw-guillotine') return false;
  if (machine.sawKerfMm !== undefined && config.sawKerfMm !== machine.sawKerfMm) return true;
  const trim = machine.cutTrimMm;
  if (
    trim &&
    (config.trim.topMm !== trim.topMm ||
      config.trim.bottomMm !== trim.bottomMm ||
      config.trim.leftMm !== trim.leftMm ||
      config.trim.rightMm !== trim.rightMm)
  ) {
    return true;
  }
  return machine.requiresLongitudinalRipFirst === true && config.requireLongitudinalRipFirst !== true;
}
