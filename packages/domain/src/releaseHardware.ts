/**
 * #1990 — hardware of one exact ProductionRelease, as the server froze it.
 *
 * The live recipe does not know the gola nor the hardware the technical
 * profiles add, so a released obra never recomputes its list: the workshop
 * reads what was bought. The current catalog only names each piece.
 */

import { hardwarePurchaseRows } from './engine/labels';
import { ResolutionError } from './errors';
import type { Catalog, HardwarePurchaseRow } from './types';

export interface ReleaseHardwareLine {
  readonly hardwareId: string;
  readonly quantity: number;
}

export interface ReleaseHardwareUnitView {
  readonly furnitureInstanceId: string;
  /** Quote line the furniture had when it was released. */
  readonly projectItemId: string | null;
  readonly lines: readonly ReleaseHardwareLine[];
}

export interface ReleaseHardwareView {
  readonly releaseId: string;
  readonly releaseNumber: number;
  readonly units: readonly ReleaseHardwareUnitView[];
  /** What the warehouse was asked for, in whole packages. */
  readonly purchase: readonly ReleaseHardwareLine[];
}

export function missingReleasedHardware(hardwareId: string): ResolutionError {
  return new ResolutionError(
    'La liberación usa un herraje que ya no está en el catálogo: no se puede nombrar en la lista.',
    { hardwareId, field: 'hardwareId' },
  );
}

function totalsOf(units: readonly ReleaseHardwareUnitView[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const unit of units) {
    for (const line of unit.lines) {
      totals.set(line.hardwareId, (totals.get(line.hardwareId) ?? 0) + line.quantity);
    }
  }
  return totals;
}

/**
 * Hardware list of the release. `itemIds` narrows it to a production scope,
 * whose packages are rounded on their own.
 */
export function releaseHardwareList(
  release: ReleaseHardwareView,
  catalog: Catalog,
  itemIds?: ReadonlySet<string> | null,
): HardwarePurchaseRow[] {
  const units = itemIds
    ? release.units.filter((unit) => unit.projectItemId !== null && itemIds.has(unit.projectItemId))
    : release.units;
  const purchase = new Map(release.purchase.map((line) => [line.hardwareId, line.quantity]));
  return hardwarePurchaseRows(
    [...totalsOf(units)].map(([hardwareId, quantity]) => {
      const hardware = catalog.hardware.find((h) => h.id === hardwareId);
      if (!hardware) throw missingReleasedHardware(hardwareId);
      return {
        hardware,
        quantity,
        ...(itemIds ? {} : { purchaseQuantity: purchase.get(hardwareId) }),
      };
    }),
  );
}

/** Released units of one quote line and the hardware they mount together. */
export function releaseItemHardware(
  release: ReleaseHardwareView,
  projectItemId: string,
): { readonly units: number; readonly lines: readonly ReleaseHardwareLine[] } {
  const units = release.units.filter((unit) => unit.projectItemId === projectItemId);
  return {
    units: units.length,
    lines: [...totalsOf(units)].map(([hardwareId, quantity]) => ({ hardwareId, quantity })),
  };
}
