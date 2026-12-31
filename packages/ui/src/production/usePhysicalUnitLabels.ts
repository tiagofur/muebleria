import { useEffect, useMemo, useState } from 'react';
import {
  labelAuthorityOf,
  releaseModuleLabels,
  type ModuleLabel,
  type Project,
} from '@granete/domain';
import type { ReleaseLabelsSource } from './ReleaseLabelsPanel';

/**
 * #1966 — one label per physical unit, keyed by the unit (`itemId` = unit id),
 * or null when the obra has no physical units. Names and measures come from the
 * frozen release; without access to it the furniture is numbered, never guessed.
 */
export function usePhysicalUnitLabels(
  project: Project,
  source: ReleaseLabelsSource | undefined,
): readonly ModuleLabel[] | null {
  const authority = labelAuthorityOf(project);
  const releaseId = authority.kind === 'release' ? authority.releaseId : undefined;
  const hasUnits = Boolean(project.moduleUnits?.length);
  const [frozen, setFrozen] = useState<{
    readonly releaseId: string;
    readonly labels: readonly ModuleLabel[];
  } | null>(null);

  const canRead = Boolean(source);
  useEffect(() => {
    if (!source || !releaseId || !hasUnits) return;
    const abort = new AbortController();
    source
      .load(releaseId, abort.signal)
      .then((content) => {
        if (abort.signal.aborted) return;
        setFrozen({ releaseId, labels: releaseModuleLabels(content, project.id) });
      })
      .catch(() => {
        // The numbered names below stay: loading never waits for a label.
      });
    return () => abort.abort();
    // The shell rebuilds the source on every render; the obra and its release
    // are what decide a new read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canRead, releaseId, hasUnits, project.id]);

  return useMemo(() => {
    const units = project.moduleUnits;
    if (!units?.length) return null;
    const byUnit = new Map(
      (frozen?.releaseId === releaseId ? frozen?.labels : undefined)?.map((label) => [
        label.moduleUnitId,
        label,
      ]),
    );
    return units.map((unit, index): ModuleLabel => {
      const label = byUnit.get(unit.id);
      return {
        ...(label ?? {
          factoryCode: `Mueble ${index + 1}`,
          moduleCode: '',
          moduleName: '',
          projectId: project.id,
          projectName: project.name,
          unitIndex: 1,
          unitQuantity: 1,
          widthMm: null,
          heightMm: null,
          depthMm: null,
          measuresLabel: 'Sin medidas',
          boardPartCount: 0,
          hardwareCount: 0,
        }),
        itemId: unit.id,
        moduleUnitId: unit.id,
        packageIndex: index + 1,
        totalPackages: units.length,
      };
    });
  }, [project.moduleUnits, project.id, project.name, frozen, releaseId]);
}
