/**
 * Embarques — Project detail: loading checklist, QR scanner, release gate.
 *
 * Wraps ProductionOrderDispatchPanel with:
 * - Back navigation to the Embarques list
 * - Cross-project validation: scanning a bulto from another project shows
 *   a red alert and prevents marking as loaded
 */

import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { ArrowLeft, AlertTriangle, X } from 'lucide-react';
import type {
  Catalog,
  ItemFloorStatus,
  Module,
  ModuleLabel,
  Project,
} from '@granete/domain';
import {
  generateModuleLabels,
  projectFloorLines,
} from '@granete/domain';
import { ProductionOrderDispatchPanel } from './ProductionOrderDispatchPanel';
import type { ReleaseLabelsSource } from './ReleaseLabelsPanel';
import { usePhysicalUnitLabels } from './usePhysicalUnitLabels';

type CrossProjectAlert = {
  readonly scannedCode: string;
  readonly expectedProject: string;
  readonly actualProject: string;
};

export type EmbarquesProjectDetailProps = {
  readonly project: Project;
  readonly modules: readonly Module[];
  readonly catalog?: Catalog | null;
  readonly moduleLabels?: readonly ModuleLabel[] | null;
  /** Frozen names of a released obra; absent when the session cannot read them. */
  readonly releaseLabels?: ReleaseLabelsSource;
  readonly customerName?: string;
  readonly onSetFloorStatus?: (
    itemId: string,
    status: ItemFloorStatus,
  ) => void | Promise<void>;
  readonly canSetFloorStatus?: boolean;
  readonly onReleaseToDelivery?: () => void | Promise<void>;
  readonly canReleaseToDelivery?: boolean;
  readonly isReleasing?: boolean;
  readonly onBack?: () => void;
  readonly testId?: string;
};

export function EmbarquesProjectDetail({
  project,
  modules,
  catalog,
  moduleLabels,
  releaseLabels,
  customerName = '',
  onSetFloorStatus,
  canSetFloorStatus = true,
  onReleaseToDelivery,
  canReleaseToDelivery = true,
  isReleasing = false,
  onBack,
  testId,
}: EmbarquesProjectDetailProps): ReactNode {
  // Keyed by project: navigating between obras never shows a stale alert.
  const [lastAlert, setLastAlert] = useState<{
    projectId: string;
    alert: CrossProjectAlert;
  } | null>(null);
  const crossAlert = lastAlert?.projectId === project.id ? lastAlert.alert : null;

  const unitLabels = usePhysicalUnitLabels(project, releaseLabels);

  // Resolve module labels for cross-project validation and checklist
  const labels = useMemo(() => {
    if (unitLabels) return unitLabels;
    if (moduleLabels && moduleLabels.length > 0) return moduleLabels;
    if (!catalog) return [];
    try {
      return generateModuleLabels(project, catalog, {
        customerName,
        revision: project.production?.revision?.toString(),
      });
    } catch {
      return [];
    }
  }, [unitLabels, moduleLabels, project, catalog, customerName]);

  // Wrapped onSetFloorStatus with cross-project validation
  const handleSetFloorStatus = useCallback(
    (itemId: string, status: ItemFloorStatus) => {
      if (!onSetFloorStatus) return;

      // Check if this itemId belongs to the current project
      const belongsToProject = projectFloorLines(project).some((line) => line.id === itemId);
      if (!belongsToProject && status === 'loaded') {
        // Find the label to get a human-readable name
        const label = labels.find((l) => l.itemId === itemId);
        setLastAlert({
          projectId: project.id,
          alert: {
            scannedCode: label?.factoryCode ?? label?.moduleCode ?? itemId,
            expectedProject: project.name,
            actualProject: label?.moduleName ?? 'Otra obra',
          },
        });
        return; // Block the advance
      }

      void onSetFloorStatus(itemId, status);
    },
    [onSetFloorStatus, project, labels],
  );

  return (
    <section
      className="embarques-detail"
      aria-label={`Control de carga — ${project.name}`}
      data-testid={testId ?? 'embarques-detail'}
    >
      {/* Back navigation + project summary */}
      <header className="embarques-detail__header">
        {onBack ? (
          <button
            type="button"
            className="btn btn--ghost embarques-detail__back"
            onClick={onBack}
            data-testid="embarques-back"
          >
            <ArrowLeft size={18} /> Embarques
          </button>
        ) : null}
        <div className="embarques-detail__project-info">
          <h2 className="embarques-detail__title">{project.name}</h2>
          {customerName ? (
            <p className="embarques-detail__customer">{customerName}</p>
          ) : null}
        </div>
      </header>

      {/* Cross-project alert banner */}
      {crossAlert ? (
        <div
          className="embarques-detail__alert"
          role="alert"
          data-testid="embarques-cross-alert"
        >
          <AlertTriangle size={20} aria-hidden="true" className="embarques-detail__alert-icon" />
          <div className="embarques-detail__alert-content">
            <strong>Bulto no pertenece a esta obra</strong>
            <p>
              El código <code>{crossAlert.scannedCode}</code> pertenece a{' '}
              <strong>{crossAlert.actualProject}</strong>, no a{' '}
              <strong>{crossAlert.expectedProject}</strong>.
            </p>
          </div>
          <button
            type="button"
            className="btn btn--ghost btn--small"
            onClick={() => setLastAlert(null)}
            aria-label="Descartar alerta de bulto equivocado"
            data-testid="embarques-dismiss-alert"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {/* Dispatch panel (scanner, checklist, release gate) */}
      <ProductionOrderDispatchPanel
        project={project}
        modules={modules}
        moduleLabels={labels}
        customerName={customerName}
        onSetFloorStatus={handleSetFloorStatus}
        canSetFloorStatus={canSetFloorStatus}
        onReleaseToDelivery={onReleaseToDelivery}
        canReleaseToDelivery={canReleaseToDelivery && !crossAlert}
        isReleasing={isReleasing}
      />
    </section>
  );
}
