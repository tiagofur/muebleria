/**
 * Instalaciones — Project detail: the installation subprocess of ONE obra.
 *
 * Back navigation to the Instalaciones list, the units still to install on
 * site (En camino) and the full installation job panel — visits, field
 * issues, punch items and the gated client closeout (OC-070..OC-074). The
 * home screen stays a project list; the process work lives here.
 */

import { ConnectedPlanSheet } from '../planSheet';
import { useState, type ReactNode } from 'react';
import { ArrowLeft, Hammer, Mail, MapPin, Phone } from 'lucide-react';

import {
  ITEM_FLOOR_STATUS_LABELS_ES,
  projectFloorLines,
  type ItemFloorStatus,
  type Project,
} from '@granete/domain';
import { InstallationJobPanel, type InstallationJobPanelHandlers } from './InstallationJobPanel';
import type { ReleaseLabelsSource } from './ReleaseLabelsPanel';
import { usePhysicalUnitLabels } from './usePhysicalUnitLabels';
import { installationJobCardView } from './installationJobView';

export type InstalacionesProjectDetailProps = {
  readonly project: Project;
  readonly customerName?: string;
  readonly customerAddress?: string;
  readonly customerPhone?: string;
  readonly customerEmail?: string;
  /** Advance one loaded item to installed (Marcar Instalado). */
  readonly canAdvance?: boolean;
  readonly onAdvance?: (projectId: string, itemId: string, target: ItemFloorStatus) => void;
  /** Frozen names of a released obra; absent when the session cannot read them. */
  readonly releaseLabels?: ReleaseLabelsSource;
  /** Installation roles may work the job (visits, issues, punch). */
  readonly canManageJob?: boolean;
  /** Closeout roles may sign off and close the project. */
  readonly canCloseout?: boolean;
  readonly jobHandlers?: InstallationJobPanelHandlers;
  readonly onBack?: () => void;
  readonly testId?: string;
};

export function InstalacionesProjectDetail({
  project,
  customerName = '',
  customerAddress,
  customerPhone,
  customerEmail,
  canAdvance = false,
  onAdvance,
  releaseLabels,
  canManageJob = false,
  canCloseout = false,
  jobHandlers,
  onBack,
  testId,
}: InstalacionesProjectDetailProps): ReactNode {
  const view = installationJobCardView(project);
  // #1169 P2: deshacer el último avance — paridad con Deshacer carga de
  // Embarques. Keyed por obra: cambiar de proyecto nunca ofrece un undo ajeno.
  const [lastInstalledFor, setLastInstalledFor] = useState<{
    projectId: string;
    itemId: string;
  } | null>(null);
  const lastInstalled =
    lastInstalledFor?.projectId === project.id ? lastInstalledFor : null;
  const unitLabels = usePhysicalUnitLabels(project, releaseLabels);
  const toInstall = projectFloorLines(project).flatMap((line) => {
    if (line.status !== 'loaded') return [];
    const unit = unitLabels?.find((label) => label.itemId === line.id);
    const name = unit
      ? [unit.factoryCode, unit.moduleName].filter(Boolean).join(' · ')
      : (project.items.find((item) => item.id === line.id)?.moduleId ?? line.id);
    return [{ ...line, name }];
  });

  return (
    <section
      className="instalaciones-detail"
      aria-label={`Instalación — ${project.name}`}
      data-testid={testId ?? 'instalaciones-detail'}
    >
      <header className="instalaciones-detail__header">
        {onBack ? (
          <button
            type="button"
            className="btn btn--ghost instalaciones-detail__back"
            onClick={onBack}
            data-testid="instalaciones-back"
          >
            <ArrowLeft size={18} strokeWidth={1.5} aria-hidden /> Instalaciones
          </button>
        ) : null}
        <div className="instalaciones-detail__bar">
        <div className="instalaciones-detail__project-info">
          <h2 className="instalaciones-detail__title">{project.name}</h2>
          {customerName ? (
            <p className="instalaciones-detail__customer">{customerName}</p>
          ) : null}
          {customerAddress || customerPhone || customerEmail ? (
            <address
              className="ship-board__customer-details"
              aria-label={`Datos de contacto${customerName ? ` de ${customerName}` : ''}`}
            >
              {customerAddress ? (
                <span className="ship-board__customer-detail">
                  <MapPin size={16} strokeWidth={1.5} aria-hidden />
                  <span>{customerAddress}</span>
                </span>
              ) : null}
              {customerPhone ? (
                <a
                  className="ship-board__customer-detail ship-board__customer-detail-link"
                  href={`tel:${customerPhone}`}
                >
                  <Phone size={16} strokeWidth={1.5} aria-hidden />
                  <span>{customerPhone}</span>
                </a>
              ) : null}
              {customerEmail ? (
                <a
                  className="ship-board__customer-detail ship-board__customer-detail-link"
                  href={`mailto:${customerEmail}`}
                >
                  <Mail size={16} strokeWidth={1.5} aria-hidden />
                  <span>{customerEmail}</span>
                </a>
              ) : null}
            </address>
          ) : null}
        </div>
        <div className="instalaciones-detail__summary">
          <span
            className={
              view.jobStatus === 'completed'
                ? 'status-badge status-badge--done'
                : view.jobStatus === 'in_progress'
                  ? 'status-badge status-badge--progress'
                  : 'status-badge status-badge--open'
            }
          >
            Instalación: {view.jobStatusLabel}
          </span>
          <span className="instalaciones-detail__units">
            {view.units.installed}/{view.units.total} unidades instaladas
          </span>
        </div>
        </div>
      </header>

      {/* #1670 PS-7 — the installation plan of the EXACT release the obra
          was produced from: codes, every dimension chain and the water /
          drain / power points. No release = no plan (never the live one). */}
      <div className="ship-board__section" data-testid="instalaciones-plan">
        <h3 className="ship-board__section-title">Plano de instalación</h3>
        {project.resolvedProductionRelease?.source === 'canonical' && project.resolvedProductionRelease.designRevisionId ? (
          <ConnectedPlanSheet
            projectId={project.id}
            designRevisionId={project.resolvedProductionRelease.designRevisionId}
            variant="installation"
            pinnedLabel={
              project.resolvedProductionRelease.releaseNumber !== undefined
                ? `Liberación ${project.resolvedProductionRelease.releaseNumber}`
                : 'Liberación fijada'
            }
            data-testid="instalaciones-plan-sheet"
          />
        ) : (
          <p className="ship-board__row-meta" data-testid="instalaciones-plan-unpinned">
            El plano de instalación se fija a la liberación de la obra. Esta obra todavía no tiene una liberación.
          </p>
        )}
      </div>

      {toInstall.length > 0 ? (
        <div className="ship-board__section">
          <h3 className="ship-board__section-title">
            <Hammer size={14} strokeWidth={1.5} aria-hidden />
            En camino
            <span className="ship-board__section-count">{toInstall.length}</span>
          </h3>
          <ul className="ship-board__list">
            {toInstall.map((item) => (
              <li
                key={item.id}
                className="ship-board__row"
                data-testid={`instalaciones-install-${item.id}`}
              >
                <div className="ship-board__row-main">
                  <span className="ship-board__row-module">{item.name}</span>
                  <span className="ship-board__row-meta">
                    {item.quantity} {item.quantity === 1 ? 'mueble' : 'muebles'} · está en{' '}
                    {ITEM_FLOOR_STATUS_LABELS_ES[item.status]}
                  </span>
                </div>
                {canAdvance && onAdvance ? (
                  <button
                    type="button"
                    className="btn btn--primary"
                    onClick={() => {
                      onAdvance(project.id, item.id, 'installed');
                      // A physical unit never goes back: no undo to offer (#1966).
                      if (!unitLabels) {
                        setLastInstalledFor({ projectId: project.id, itemId: item.id });
                      }
                    }}
                    data-testid={`instalaciones-advance-${item.id}`}
                  >
                    <Hammer size={16} strokeWidth={1.5} aria-hidden />
                    Marcar {ITEM_FLOOR_STATUS_LABELS_ES.installed}
                  </button>
                ) : (
                  <span className="ship-board__row-waiting">
                    {ITEM_FLOOR_STATUS_LABELS_ES.installed}
                  </span>
                )}
              </li>
            ))}
          </ul>
          {lastInstalled && onAdvance ? (
            <button
              type="button"
              className="btn btn--secondary btn--small"
              onClick={() => {
                onAdvance(project.id, lastInstalled.itemId, 'loaded');
                setLastInstalledFor(null);
              }}
              data-testid="instalaciones-undo"
            >
              <ArrowLeft size={14} strokeWidth={1.5} aria-hidden />
              Deshacer última instalación
            </button>
          ) : null}
        </div>
      ) : null}

      {jobHandlers ? (
        <InstallationJobPanel
          project={project}
          canManage={canManageJob}
          canCloseout={canCloseout}
          handlers={jobHandlers}
        />
      ) : null}
    </section>
  );
}
