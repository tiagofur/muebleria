/**
 * Production visibility helpers (F038) — pure filters, no domain costs.
 */

import { projectAllowsProductionAccess, type Project } from '@granete/domain';

/** Full plant-visible set (accepted + produced). */
export function filterProductionVisible(
  projects: readonly Project[],
): Project[] {
  // #697 review: ONE shared rule — canonical ProductionRelease (modern
  // manufacturing authority) or true pre-Digital-Thread compatibility.
  // A modern DT project with a residual accepted/produced stamp and no
  // canonical release is NOT visible (no second truth).
  return projects.filter(projectAllowsProductionAccess);
}
