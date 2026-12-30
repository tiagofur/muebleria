/**
 * App home dashboard — presentation only; stats precomputed by shell (F023).
 * Empty workspace: «Primeros pasos» checklist (issue #33).
 * Role-focused home variants (F043 / #88).
 */
import '../common/alert.css';

import type { AnalyticsPeriodDays, DeliveryRiskSummary, OpsException, WorkshopAnalytics } from '@granete/domain';
import type { ProjectCommercialSummary } from '@granete/storage';
import type { ReactNode } from 'react';
import {
  CheckCircle2,
  Circle,
  DollarSign,
  FileText,
  ImageOff,
  Layers,
  LayoutDashboard,
  Truck,
  Package,
  Plus,
  Sparkles,
  Store,
} from 'lucide-react';
import { EmptyState, PageHeader, PageLoading } from '../common';
import '../catalogs/catalogs.css';
import '../projects/projects.css';
import { formatIsoDate } from '../projects/projectHelpers';
import {
  resolveCommercialCardIdentity,
  type CommercialSummariesStatus,
} from '../projects/quoteRevisionPresentation';
import { CommercialStatusBadge } from '../projects/components/CommercialStatusBadge';
import { formatMoneyDisplay } from '../common/formatMoneyDisplay';
import {
  formatDashboardMoney,
  shouldShowGettingStarted,
  type OwnerPortfolioRow,
} from './dashboardHelpers';
import { WorkshopAnalyticsPanel } from './WorkshopAnalyticsPanel';
import { OpsExceptionsPanel } from './OpsExceptionsPanel';
import './dashboard.css';

export type DashboardRecentProject = {
  readonly id: string;
  readonly name: string;
  readonly customerLabel: string;
};

export type DashboardStats = {
  readonly activeProjects: number;
  readonly monthlyQuotedTotal: number;
  /** Projects of the month without a price: the total does not include them. */
  readonly monthlyUnpriced?: number;
  /** The server is still answering some prices. */
  readonly pricesLoading?: boolean;
  readonly modulesCount: number;
  readonly activeMaterials: number;
};

/**
 * Home copy + blocks by product role (F043).
 * - default: taller genérico / gerente
 * - sales: vendedor — cotizar + vitrina
 * - engineering: ingeniero — catálogo + plantillas sin foto
 */
export type DashboardHomeMode = 'default' | 'sales' | 'engineering';

export type DashboardProps = {
  readonly stats: DashboardStats;
  /**
   * Recent navigation entries (id + live fallback identity). The commercial
   * representation of each card — status badge, frozen identity, exact total,
   * activity date — comes from the batch commercial summaries (#642), the
   * same authority the Cotizaciones list consumes.
   */
  readonly recentProjects: readonly DashboardRecentProject[];
  /** Batch summaries keyed by projectId — one dataset per session/org scope. */
  readonly commercialSummaries?: ReadonlyMap<string, ProjectCommercialSummary> | undefined;
  /** Dataset state of the batch request — loading/error are never "Sin cotización". */
  readonly commercialSummariesStatus?: CommercialSummariesStatus;
  /** Ready+stale: previous data on screen pending a failed refresh (#642 §6). */
  readonly commercialSummariesStale?: string | undefined;
  readonly onRetryCommercialSummaries?: () => void;
  /** Total projects in workspace (any status) — for getting-started gate. */
  readonly projectsCount?: number;
  readonly onOpenProject: (projectId: string) => void;
  /** Omit when role cannot create quotes (F035). */
  readonly onNewProject?: () => void;
  /** Omit when role cannot create modules (F035). */
  readonly onNewModule?: () => void;
  /** Navigate to materials + open create (shell requestCreateKey). */
  readonly onNewMaterial?: () => void;
  /** When true, show loading instead of stats (workspace gate). */
  readonly loading?: boolean;
  /**
   * Gerente/admin portfolio breakdown by owner (F037).
   * Omit for vendedor / roles without multi-owner dashboard.
   */
  readonly ownerBreakdown?: readonly OwnerPortfolioRow[];
  /** Role-focused home layout (F043). */
  readonly homeMode?: DashboardHomeMode;
  /** Sales: open furniture showcase (vitrina). */
  readonly onOpenShowcase?: () => void;
  /** Engineering: open materials list (not create). */
  readonly onOpenMaterials?: () => void;
  /** Engineering: open modules editor list. */
  readonly onOpenModules?: () => void;
  /** Engineering: count of module templates without imageUrl. */
  readonly modulesWithoutPhotoCount?: number;
  /**
   * Workshop analytics (F090) — shell-computed via domain functions.
   * Omit for roles without the analytics dashboard.
   */
  readonly analytics?: WorkshopAnalytics | null;
  readonly analyticsPeriod?: AnalyticsPeriodDays;
  readonly onAnalyticsPeriodChange?: (period: AnalyticsPeriodDays) => void;
  readonly analyticsLoading?: boolean;
  /**
   * OC-090 exception-first list (owner/manager home): shell-derived from
   * deriveOpsExceptions. Rendered BEFORE the volume stats — problems first,
   * decoration later. Omitted for roles without the portfolio dashboard.
   */
  readonly opsExceptions?: readonly OpsException[];
  /**
   * #1648: late / due-this-week order counts (portfolio roles). Shown only
   * once the workshop tracks committed dates (`tracked > 0`).
   */
  readonly deliveryRisk?: DeliveryRiskSummary;
  /** Open Cotizaciones filtered to «Entregas en riesgo». */
  readonly onOpenDeliveryRisk?: () => void;
  /** Navigate to the quotes list — clickable stat cards (#1116). */
  readonly onOpenQuotes?: () => void;
  /** Tour opt-in (#1116 §4.9): open the onboarding tour on explicit request. */
  readonly onOpenTour?: () => void;
  /** True while the one-time onboarding offer card should still be shown. */
  readonly onboardingOffered?: boolean;
  /** Dismiss the onboarding offer for good (marks the one-time flag). */
  readonly onDismissOnboardingOffer?: () => void;
  /** Guest/local demo workspace: brand recent cards so demo data is explicit. */
  readonly isDemoWorkspace?: boolean;
  /** #455: discounts waiting for a decision (stores only). */
  readonly quoteDiscounts?: ReactNode;
  /** #456: orders between a store and its factory waiting for this workshop. */
  readonly factoryOrders?: ReactNode;
  /** #457: instalaciones entre talleres que esperan algo nuestro. */
  readonly installationOrders?: ReactNode;
};

type GettingStartedStep = {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly done: boolean;
  readonly doneLabel: string;
  readonly actionLabel: string;
  readonly onAction: (() => void) | undefined;
  readonly testId: string;
};

export function Dashboard({
  stats,
  recentProjects,
  commercialSummaries,
  commercialSummariesStatus = 'loading',
  commercialSummariesStale,
  onRetryCommercialSummaries,
  projectsCount = recentProjects.length,
  onOpenProject,
  onNewProject,
  onNewModule,
  onNewMaterial,
  loading = false,
  ownerBreakdown,
  homeMode = 'default',
  onOpenShowcase,
  onOpenMaterials,
  onOpenModules,
  modulesWithoutPhotoCount = 0,
  analytics,
  analyticsPeriod,
  onAnalyticsPeriodChange,
  analyticsLoading = false,
  opsExceptions,
  deliveryRisk,
  onOpenDeliveryRisk,
  onOpenQuotes,
  onOpenTour,
  onboardingOffered = false,
  onDismissOnboardingOffer,
  isDemoWorkspace = false,
  quoteDiscounts,
  factoryOrders,
  installationOrders,
}: DashboardProps): ReactNode {
  if (loading) {
    return (
      <section className="dashboard" aria-label="Inicio">
        <PageLoading label="Cargando inicio…" data-testid="dashboard-loading" />
      </section>
    );
  }

  const isSales = homeMode === 'sales';
  const isEngineering = homeMode === 'engineering';

  /** Sales home skips taller onboarding checklist — focus quotes. */
  const showGettingStarted =
    !isSales &&
    shouldShowGettingStarted({
      modulesCount: stats.modulesCount,
      projectsCount,
    });

  const subtitle = showGettingStarted
    ? 'Empezá el flujo del taller: material → mueble → cotización'
    : isSales
      ? 'Tus cotizaciones, el total del mes y la vitrina para armar propuestas'
      : isEngineering
        ? 'Catálogo y plantillas: materiales, muebles y fotos para la vitrina'
        : 'Resumen del workspace y accesos rápidos';

  const steps: readonly GettingStartedStep[] = [
    {
      id: 'material',
      title: 'Crear un material',
      description:
        'Tableros del catálogo: base de precios y corte para tus muebles.',
      done: stats.activeMaterials > 0,
      doneLabel:
        stats.activeMaterials === 1
          ? '1 material activo'
          : `${stats.activeMaterials} materiales activos`,
      actionLabel: 'Nuevo material',
      onAction: onNewMaterial,
      testId: 'getting-started-material',
    },
    {
      id: 'module',
      title: 'Crear un mueble',
      description: 'Plantilla reutilizable con piezas de tablero y herrajes.',
      done: stats.modulesCount > 0,
      doneLabel:
        stats.modulesCount === 1
          ? '1 mueble en catálogo'
          : `${stats.modulesCount} muebles en catálogo`,
      actionLabel: 'Nuevo mueble',
      onAction: onNewModule,
      testId: 'getting-started-module',
    },
    {
      id: 'project',
      title: 'Crear una cotización',
      description: 'Cotización para un cliente con opciones y precio de venta.',
      done: projectsCount > 0,
      doneLabel:
        projectsCount === 1 ? '1 cotización' : `${projectsCount} cotizaciones`,
      actionLabel: 'Nueva cotización',
      onAction: onNewProject,
      testId: 'getting-started-project',
    },
  ];

  // #1116 «Seguí donde dejaste»: la primera cotización reciente con una
  // revisión en borrador según el batch comercial #642 — la misma autoridad
  // que la lista de Cotizaciones. Sólo con datos reales: sin resumen listo o
  // sin borradores no se sugiere nada.
  const summariesReady = commercialSummariesStatus === 'ready';
  const draftSuggestion =
    summariesReady && opsExceptions && opsExceptions.length === 0
      ? (recentProjects.find(
          (project) => commercialSummaries?.get(project.id)?.quoteStatus === 'draft',
        ) ?? null)
      : null;

  return (
    <section className="dashboard" aria-label="Inicio">
      <PageHeader
        title="Inicio"
        subtitle={subtitle}
        icon={<LayoutDashboard size={16} strokeWidth={1.5} />}
        /* Empty workspace: no header primary — sole primary lives on the active checklist step. */
        primaryAction={
          onNewProject ? (
            <button
              type="button"
              className={
                showGettingStarted ? 'btn btn--ghost' : 'btn btn--primary'
              }
              onClick={onNewProject}
              data-testid="dashboard-new-project"
            >
              <Plus size={16} strokeWidth={1.5} aria-hidden />
              Nueva cotización
            </button>
          ) : undefined
        }
        secondaryActions={
          <>
            {isSales && onOpenShowcase ? (
              <button
                type="button"
                className="btn"
                onClick={onOpenShowcase}
                data-testid="dashboard-open-showcase"
              >
                <Store size={16} strokeWidth={1.5} aria-hidden />
                Ver vitrina
              </button>
            ) : null}
            {onNewModule ? (
              <button
                type="button"
                className={showGettingStarted ? 'btn btn--ghost' : 'btn'}
                onClick={onNewModule}
                data-testid="dashboard-new-module"
              >
                <Plus size={16} strokeWidth={1.5} aria-hidden />
                Nuevo mueble
              </button>
            ) : null}
          </>
        }
      />

      {factoryOrders}
      {installationOrders}
      {quoteDiscounts}

      {/* #1116 §4.9: el tour es opt-in — card descartable, nunca modal auto-abierto. */}
      {onboardingOffered && onOpenTour ? (
        <section
          className="dashboard-tour-card"
          aria-labelledby="dashboard-tour-card-title"
          data-testid="dashboard-tour-card"
        >
          <Sparkles size={18} strokeWidth={1.5} aria-hidden />
          <div className="dashboard-tour-card__body">
            <h3 id="dashboard-tour-card-title" className="dashboard-tour-card__title">
              ¿Primera vez en Granete?
            </h3>
            <p className="dashboard-tour-card__lead">
              Recorré el taller en 3 pasos: diseño 3D, catálogo paramétrico y
              exportación a producción.
            </p>
          </div>
          <div className="dashboard-tour-card__actions">
            <button
              type="button"
              className="btn btn--secondary btn--small"
              onClick={onOpenTour}
              data-testid="dashboard-tour-card-open"
            >
              Ver el tour
            </button>
            {onDismissOnboardingOffer ? (
              <button
                type="button"
                className="btn btn--ghost btn--small"
                onClick={onDismissOnboardingOffer}
                data-testid="dashboard-tour-card-dismiss"
              >
                No, gracias
              </button>
            ) : null}
          </div>
        </section>
      ) : null}

      {showGettingStarted ? (
        <section
          className="dashboard__section dashboard-getting-started"
          aria-labelledby="dashboard-getting-started-title"
          data-testid="dashboard-getting-started"
        >
          <h3
            id="dashboard-getting-started-title"
            className="dashboard__section-title"
          >
            Primeros pasos
          </h3>
          <p className="dashboard-getting-started__lead">
            Completá el flujo básico para cotizar sin pelearte con fórmulas.
          </p>
          <ol className="dashboard-getting-started__list">
            {steps.map((step, index) => (
              <li
                key={step.id}
                className={
                  step.done
                    ? 'dashboard-getting-started__item dashboard-getting-started__item--done'
                    : 'dashboard-getting-started__item'
                }
                data-testid={step.testId}
              >
                <span className="dashboard-getting-started__marker" aria-hidden>
                  {step.done ? (
                    <CheckCircle2 size={22} strokeWidth={1.5} />
                  ) : (
                    <Circle size={22} strokeWidth={1.5} />
                  )}
                </span>
                <div className="dashboard-getting-started__body">
                  <p className="dashboard-getting-started__step-label">
                    Paso {index + 1}
                  </p>
                  <h4 className="dashboard-getting-started__item-title">
                    {step.title}
                  </h4>
                  <p className="dashboard-getting-started__item-desc">
                    {step.description}
                  </p>
                  {step.done ? (
                    <p
                      className="dashboard-getting-started__done-label"
                      data-testid={`${step.testId}-done`}
                    >
                      {step.doneLabel}
                    </p>
                  ) : step.onAction ? (
                    <button
                      type="button"
                      className={
                        steps.find((s) => !s.done)?.id === step.id
                          ? 'btn btn--primary btn--small'
                          : 'btn btn--small'
                      }
                      onClick={step.onAction}
                      data-testid={`${step.testId}-action`}
                    >
                      <Plus size={14} strokeWidth={1.5} aria-hidden />
                      {step.actionLabel}
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ol>
        </section>
      ) : (
        <>
          {/* #1116: cuando no hay excepciones, la respuesta a «¿qué hago hoy?»
              es seguir la cotización en borrador — sólo con datos reales. */}
          {draftSuggestion && onOpenProject ? (
            <div className="dashboard-resume" data-testid="dashboard-resume-draft">
              <p className="dashboard-resume__text">
                <strong>Seguí donde dejaste:</strong> «{draftSuggestion.name}»
                tiene una cotización en borrador.
              </p>
              <button
                type="button"
                className="btn btn--secondary btn--small"
                onClick={() => onOpenProject(draftSuggestion.id)}
                data-testid="dashboard-resume-draft-action"
              >
                Abrir cotización
              </button>
            </div>
          ) : null}
          {deliveryRisk && deliveryRisk.tracked > 0 ? (
            <div className="dashboard-delivery" data-testid="dashboard-delivery-risk">
              <button
                type="button"
                className={`stat-card stat-card--button${deliveryRisk.overdue > 0 ? ' stat-card--danger' : ''}`}
                onClick={onOpenDeliveryRisk}
                disabled={!onOpenDeliveryRisk}
                data-testid="stat-delivery-overdue"
              >
                <span className="stat-card__icon" aria-hidden>
                  <Truck size={18} strokeWidth={1.5} />
                </span>
                <span className="stat-card__body">
                  <span className="stat-card__label">Pedidos atrasados</span>
                  <span className="stat-card__value" data-testid="stat-delivery-overdue-value">
                    {deliveryRisk.overdue}
                  </span>
                  <span className="stat-card__subtext" data-testid="stat-delivery-due-soon">
                    {deliveryRisk.dueSoon === 1
                      ? '1 vence esta semana'
                      : `${deliveryRisk.dueSoon} vencen esta semana`}
                    {' · '}
                    {deliveryRisk.tracked === 1
                      ? '1 pedido con fecha comprometida'
                      : `${deliveryRisk.tracked} pedidos con fecha comprometida`}
                  </span>
                </span>
              </button>
            </div>
          ) : null}
          {opsExceptions && opsExceptions.length > 0 ? (
            <OpsExceptionsPanel exceptions={opsExceptions} onOpenProject={onOpenProject} />
          ) : null}
          <ul
            className={
              isSales
                ? 'dashboard__stats dashboard__stats--sales'
                : 'dashboard__stats'
            }
            aria-label="Indicadores"
            data-testid={isSales ? 'dashboard-stats-sales' : 'dashboard-stats'}
          >
            {/* #1116: los indicadores navegan — cada card lleva a su lista. */}
            <li>
              <button
                type="button"
                className={`stat-card stat-card--button stat-card--stack${isSales ? ' stat-card--sales' : ''}`}
                onClick={onOpenQuotes}
                disabled={!onOpenQuotes}
                data-testid="stat-active-projects"
              >
                <span className="stat-card__icon" aria-hidden>
                  <FileText size={18} strokeWidth={1.5} />
                </span>
                <p className="stat-card__label">Cotizaciones activas</p>
                <p className="stat-card__value">{stats.activeProjects}</p>
              </button>
            </li>
            <li>
              <button
                type="button"
                className={`stat-card stat-card--button stat-card--stack stat-card--emphasis${isSales ? ' stat-card--sales' : ''}`}
                onClick={onOpenQuotes}
                disabled={!onOpenQuotes}
                data-testid="stat-monthly-quoted"
              >
                <span className="stat-card__icon" aria-hidden>
                  <DollarSign size={18} strokeWidth={1.5} />
                </span>
                <p className="stat-card__label">
                  {isSales ? 'Tu total del mes' : 'Total cotizado del mes'}
                </p>
                <p className="stat-card__value">
                  {formatDashboardMoney(stats.monthlyQuotedTotal)}
                </p>
                {stats.monthlyUnpriced ? (
                  <p className="stat-card__note" data-testid="stat-monthly-unpriced">
                    {stats.pricesLoading
                      ? 'Calculando precios…'
                      : stats.monthlyUnpriced === 1
                        ? 'Falta 1 obra sin precio disponible'
                        : `Faltan ${stats.monthlyUnpriced} obras sin precio disponible`}
                  </p>
                ) : null}
              </button>
            </li>
            {!isSales ? (
              <li>
                <button
                  type="button"
                  className="stat-card stat-card--button stat-card--stack"
                  onClick={onOpenModules}
                  disabled={!onOpenModules}
                  data-testid="stat-modules"
                >
                  <span className="stat-card__icon" aria-hidden>
                    <Package size={18} strokeWidth={1.5} />
                  </span>
                  <p className="stat-card__label">Muebles en catálogo</p>
                  <p className="stat-card__value">{stats.modulesCount}</p>
                </button>
              </li>
            ) : null}
            {!isSales ? (
              <li>
                <button
                  type="button"
                  className="stat-card stat-card--button stat-card--stack"
                  onClick={onOpenMaterials}
                  disabled={!onOpenMaterials}
                  data-testid="stat-materials"
                >
                  <span className="stat-card__icon" aria-hidden>
                    <Layers size={18} strokeWidth={1.5} />
                  </span>
                  <p className="stat-card__label">Materiales activos</p>
                  <p className="stat-card__value">{stats.activeMaterials}</p>
                </button>
              </li>
            ) : null}
          </ul>

          {isEngineering ? (
            <section
              className="dashboard__section"
              aria-labelledby="dashboard-eng-shortcuts-title"
              data-testid="dashboard-engineering-shortcuts"
            >
              <h3
                id="dashboard-eng-shortcuts-title"
                className="dashboard__section-title"
              >
                Catálogo del taller
              </h3>
              <p className="dashboard__section-lead">
                Atajos a materiales y plantillas de muebles (editor técnico, no
                la vitrina de ventas).
              </p>
              <div className="dashboard-shortcuts">
                {onOpenMaterials ? (
                  <button
                    type="button"
                    className="dashboard-shortcut"
                    onClick={onOpenMaterials}
                    data-testid="dashboard-open-materials"
                  >
                    <Layers size={18} strokeWidth={1.5} aria-hidden />
                    <span>Materiales</span>
                  </button>
                ) : null}
                {onOpenModules ? (
                  <button
                    type="button"
                    className="dashboard-shortcut"
                    onClick={onOpenModules}
                    data-testid="dashboard-open-modules"
                  >
                    <Package size={18} strokeWidth={1.5} aria-hidden />
                    <span>Muebles</span>
                  </button>
                ) : null}
              </div>
              {modulesWithoutPhotoCount > 0 ? (
                <div
                  className="dashboard-photo-reminder"
                  data-testid="dashboard-modules-without-photo"
                >
                  <ImageOff size={16} strokeWidth={1.5} aria-hidden />
                  <span className="dashboard-photo-reminder__text">
                    {modulesWithoutPhotoCount === 1
                      ? '1 plantilla sin foto en la vitrina.'
                      : `${modulesWithoutPhotoCount} plantillas sin foto en la vitrina.`}{' '}
                    Subí imagen desde el editor de muebles para que ventas las vea.
                  </span>
                  {onOpenModules ? (
                    <button
                      type="button"
                      className="btn btn--small btn--ghost dashboard-photo-reminder__btn"
                      onClick={onOpenModules}
                      data-testid="dashboard-modules-without-photo-action"
                    >
                      Ir a muebles
                    </button>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}

          {ownerBreakdown && ownerBreakdown.length > 0 ? (
            <section
              className="dashboard__section"
              aria-labelledby="dashboard-owners-title"
              data-testid="dashboard-owner-breakdown"
            >
              <h3
                id="dashboard-owners-title"
                className="dashboard__section-title"
              >
                Por responsable
              </h3>
              <p className="dashboard__section-lead">
                Cotizaciones del taller agrupadas por quien las lleva (mes
                actual en el total cotizado).
              </p>
              <div className="dashboard-owners-wrap">
                <table className="dashboard-owners-table">
                  <thead>
                    <tr>
                      <th scope="col">Responsable</th>
                      <th scope="col">Puesto</th>
                      <th scope="col">Activas</th>
                      <th scope="col">Cotizado del mes</th>
                      <th scope="col">Total cotiz.</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ownerBreakdown.map((row) => (
                      <tr
                        key={row.ownerUserId}
                        data-testid={`dashboard-owner-${row.ownerUserId}`}
                      >
                        <td className="dashboard-owners-table__name">
                          {row.ownerName}
                        </td>
                        <td>{row.ownerRoleLabel}</td>
                        <td className="dashboard-owners-table__num">
                          {row.activeProjects}
                        </td>
                        <td className="dashboard-owners-table__num">
                          {formatDashboardMoney(row.monthlyQuotedTotal)}
                        </td>
                        <td className="dashboard-owners-table__num">
                          {row.projectsTotal}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}

          {analytics && onAnalyticsPeriodChange ? (
            <WorkshopAnalyticsPanel
              analytics={analytics}
              period={analyticsPeriod ?? 'all'}
              onPeriodChange={onAnalyticsPeriodChange}
              loading={analyticsLoading}
            />
          ) : null}

          <section
            className="dashboard__section"
            aria-labelledby="dashboard-recent-title"
          >
            <h3
              id="dashboard-recent-title"
              className="dashboard__section-title"
            >
              Cotizaciones recientes
            </h3>
            {commercialSummariesStatus === 'unavailable' ? (
              <div
                className="alert alert--warning"
                role="status"
                data-testid="commercial-summaries-unavailable"
              >
                <span>
                  La información comercial de las cotizaciones requiere una
                  sesión con acceso al servidor.
                </span>
              </div>
            ) : null}
            {commercialSummariesStatus === 'ready' && commercialSummariesStale ? (
              <div
                className="alert alert--warning"
                role="status"
                data-testid="commercial-summaries-stale"
              >
                <span>{commercialSummariesStale}</span>
                {onRetryCommercialSummaries ? (
                  <button
                    type="button"
                    className="btn btn--small btn--secondary"
                    onClick={onRetryCommercialSummaries}
                  >
                    Reintentar
                  </button>
                ) : null}
              </div>
            ) : null}
            {commercialSummariesStatus === 'error' ? (
              <div
                className="alert alert--danger"
                role="alert"
                data-testid="commercial-summaries-error"
              >
                <span>No se pudo cargar la información comercial.</span>
                {onRetryCommercialSummaries ? (
                  <button
                    type="button"
                    className="btn btn--small btn--secondary"
                    onClick={onRetryCommercialSummaries}
                  >
                    Reintentar
                  </button>
                ) : null}
              </div>
            ) : null}
            {recentProjects.length === 0 ? (
              <EmptyState
                variant="empty"
                icon={FileText}
                title="No hay cotizaciones todavía"
                description="Usá «Nueva cotización» arriba para crear la primera y verla acá."
              />
            ) : (
              <ul
                className="dashboard__recent"
                aria-label="Cotizaciones recientes"
              >
                {recentProjects.map((project) => {
                  // #642: the card's commercial truth is the batch summaries
                  // dataset the Cotizaciones list already consumes — never
                  // Project.status, priceSnapshot, live-catalog estimates or
                  // Project.updatedAt.
                  const summariesReady = commercialSummariesStatus === 'ready';
                  const summary = commercialSummaries?.get(project.id);
                  const identity = resolveCommercialCardIdentity(
                    project,
                    summary,
                    summariesReady,
                    () => project.customerLabel || null,
                  );
                  const activityDate = summariesReady
                    ? (summary?.commercialActivityAt ?? null)
                    : null;
                  return (
                    <li key={project.id}>
                      <button
                        type="button"
                        className="dashboard-recent-card"
                        data-testid={`dashboard-recent-${project.id}`}
                        onClick={() => onOpenProject(project.id)}
                      >
                        <div className="dashboard-recent-card__top">
                          <h4 className="dashboard-recent-card__name">
                            {identity.name}
                            {/* #1116: el dato demo se marca siempre, no sólo en el tour. */}
                            {isDemoWorkspace ? (
                              <span
                                className="dashboard-recent-card__demo"
                                data-testid="dashboard-demo-chip"
                              >
                                Demo
                              </span>
                            ) : null}
                          </h4>
                          <CommercialStatusBadge
                            summary={summary}
                            loading={commercialSummariesStatus === 'loading'}
                            error={commercialSummariesStatus === 'error'}
                            unavailable={commercialSummariesStatus === 'unavailable'}
                          />
                        </div>
                        <p className="dashboard-recent-card__client">
                          {identity.customer ?? '—'}
                        </p>
                        <div className="dashboard-recent-card__meta">
                          {activityDate != null ? (
                            <span className="dashboard-recent-card__date">
                              Act. {formatIsoDate(activityDate)}
                            </span>
                          ) : null}
                          {summariesReady && summary?.saleTotal != null ? (
                            <span className="dashboard-recent-card__price">
                              {formatMoneyDisplay(summary.saleTotal, {
                                currency: summary.currency,
                              })}
                            </span>
                          ) : summariesReady && summary?.isLegacy ? (
                            <span
                              className="dashboard-recent-card__price dashboard-recent-card__price--muted"
                              title="Precio histórico no disponible: esta revisión se creó antes del historial comercial congelado."
                            >
                              No disponible
                            </span>
                          ) : (
                            <span className="dashboard-recent-card__price dashboard-recent-card__price--muted">
                              —
                            </span>
                          )}
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}
    </section>
  );
}
