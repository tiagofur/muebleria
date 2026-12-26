/**
 * F023 — Dashboard home screen.
 * @vitest-environment jsdom
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ProjectCommercialSummary } from '@granete/storage';
import { Dashboard, type DashboardProps } from './Dashboard';

const baseProps: DashboardProps = {
  stats: {
    activeProjects: 3,
    monthlyQuotedTotal: 1250.5,
    modulesCount: 12,
    activeMaterials: 8,
  },
  projectsCount: 2,
  recentProjects: [
    { id: 'prj-1', name: 'Cocina Ana', customerLabel: 'Ana López' },
    { id: 'prj-2', name: 'Living Pedro', customerLabel: 'Pedro Ruiz' },
  ],
  onOpenProject: vi.fn(),
  onNewProject: vi.fn(),
  onNewModule: vi.fn(),
  onNewMaterial: vi.fn(),
};

describe('Dashboard loading (issue #30)', () => {
  it('shows PageLoading when loading is true', () => {
    render(
      <Dashboard
        {...baseProps}
        loading
        onOpenProject={vi.fn()}
        onNewProject={vi.fn()}
        onNewModule={vi.fn()}
      />,
    );
    expect(screen.getByTestId('dashboard-loading')).toBeTruthy();
    expect(screen.queryByText('Cocina Ana')).toBeNull();
  });
});

function renderDashboard(overrides: Partial<DashboardProps> = {}) {
  const onOpenProject = overrides.onOpenProject ?? vi.fn();
  const onNewProject = overrides.onNewProject ?? vi.fn();
  const onNewModule = overrides.onNewModule ?? vi.fn();
  const onNewMaterial = overrides.onNewMaterial ?? vi.fn();
  const result = render(
    <Dashboard
      {...baseProps}
      {...overrides}
      onOpenProject={onOpenProject}
      onNewProject={onNewProject}
      onNewModule={onNewModule}
      onNewMaterial={onNewMaterial}
    />,
  );
  return {
    ...result,
    onOpenProject,
    onNewProject,
    onNewModule,
    onNewMaterial,
  };
}

afterEach(() => {
  cleanup();
});

describe('Dashboard (F023)', () => {
  it('shows owner breakdown for gerente portfolio (F037)', () => {
    renderDashboard({
      ownerBreakdown: [
        {
          ownerUserId: 'v1',
          ownerName: 'Ana Vendedora',
          ownerRoleLabel: 'Vendedor',
          activeProjects: 2,
          monthlyQuotedTotal: 500,
          projectsTotal: 4,
        },
      ],
    });
    expect(screen.getByTestId('dashboard-owner-breakdown')).toBeTruthy();
    expect(screen.getByText('Por responsable')).toBeTruthy();
    expect(screen.getByText('Ana Vendedora')).toBeTruthy();
    expect(screen.getByText('Vendedor')).toBeTruthy();
  });

  it('hides owner breakdown when not provided (vendedor)', () => {
    renderDashboard({ ownerBreakdown: undefined });
    expect(screen.queryByTestId('dashboard-owner-breakdown')).toBeNull();
  });

  it('renders four stat cards with correct numbers', () => {
    renderDashboard();
    expect(screen.getByTestId('stat-active-projects').textContent).toContain('3');
    expect(screen.getByTestId('stat-monthly-quoted').textContent).toContain(
      '$1,250.50 MXN',
    );
    expect(
      screen.getByTestId('stat-monthly-quoted').className,
    ).toContain('stat-card--emphasis');
    expect(screen.getByTestId('stat-modules').textContent).toContain('12');
    expect(screen.getByTestId('stat-materials').textContent).toContain('8');
    expect(screen.getByText('Cotizaciones activas')).toBeTruthy();
    expect(screen.getByText('Total cotizado del mes')).toBeTruthy();
    expect(screen.getByText('Muebles en catálogo')).toBeTruthy();
    expect(screen.getByText('Materiales activos')).toBeTruthy();
  });

  it('renders recent quotes and opens project on click', async () => {
    const user = userEvent.setup();
    const { onOpenProject } = renderDashboard({
      commercialSummaries: new Map<string, ProjectCommercialSummary>([
        [
          'prj-1',
          {
            projectId: 'prj-1',
            projectName: 'Cocina Ana',
            customerId: 'cus-1',
            customerName: 'Ana López',
            currency: 'MXN',
            quoteStatus: 'published',
            quoteRevisionId: 'qr-1',
            quoteRevisionNumber: 1,
            activeDraftRevisionNumber: null,
            isLegacy: false,
            saleTotal: 202.5,
            furnitureQuantity: 2,
            commercialActivityAt: '2026-07-12T10:00:00.000Z',
          },
        ],
      ]),
      commercialSummariesStatus: 'ready' as const,
    });

    expect(screen.getByText('Cotizaciones recientes')).toBeTruthy();
    expect(screen.getByText('Cocina Ana')).toBeTruthy();
    expect(screen.getByText('Ana López')).toBeTruthy();
    expect(screen.getByText('$202.50 MXN')).toBeTruthy();

    await user.click(screen.getByTestId('dashboard-recent-prj-1'));
    expect(onOpenProject).toHaveBeenCalledWith('prj-1');
  });

  it('fires quick actions', async () => {
    const user = userEvent.setup();
    const { onNewProject, onNewModule } = renderDashboard();

    await user.click(screen.getByTestId('dashboard-new-project'));
    expect(onNewProject).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId('dashboard-new-module'));
    expect(onNewModule).toHaveBeenCalledTimes(1);
  });

  it('shows EmptyState without second primary when there are no recent projects', () => {
    renderDashboard({ recentProjects: [] });
    const empty = screen.getByTestId('empty-state');
    expect(empty).toBeTruthy();
    expect(
      screen.getByText(/No hay cotizaciones todavía/i),
    ).toBeTruthy();
    expect(screen.queryByTestId('dashboard-recent-prj-1')).toBeNull();
    // Header keeps the only primary; EmptyState has no CTA (no dual primary).
    expect(empty.querySelector('button')).toBeNull();
    expect(screen.getByTestId('dashboard-new-project').className).toContain(
      'btn--primary',
    );
  });

  it('hides getting-started when workspace has modules or projects', () => {
    renderDashboard();
    expect(screen.queryByTestId('dashboard-getting-started')).toBeNull();
  });

  it('shows getting-started on empty workspace and fires CTAs', async () => {
    const user = userEvent.setup();
    const { onNewMaterial, onNewModule, onNewProject } = renderDashboard({
      stats: {
        activeProjects: 0,
        monthlyQuotedTotal: 0,
        modulesCount: 0,
        activeMaterials: 0,
      },
      projectsCount: 0,
      recentProjects: [],
    });

    expect(screen.getByTestId('dashboard-getting-started')).toBeTruthy();
    expect(screen.getByText('Primeros pasos')).toBeTruthy();
    expect(screen.getByTestId('getting-started-material-action')).toBeTruthy();
    expect(screen.getByTestId('getting-started-module-action')).toBeTruthy();
    expect(screen.getByTestId('getting-started-project-action')).toBeTruthy();

    // Empty-home focus: no zero stats / empty recent; header CTAs are not primary.
    expect(screen.queryByTestId('stat-active-projects')).toBeNull();
    expect(screen.queryByTestId('stat-materials')).toBeNull();
    expect(screen.queryByText(/No hay cotizaciones todavía/i)).toBeNull();
    expect(screen.getByTestId('dashboard-new-project').className).toContain(
      'btn--ghost',
    );
    expect(screen.getByTestId('dashboard-new-project').className).not.toContain(
      'btn--primary',
    );
    expect(
      screen.getByTestId('getting-started-material-action').className,
    ).toContain('btn--primary');

    await user.click(screen.getByTestId('getting-started-material-action'));
    expect(onNewMaterial).toHaveBeenCalledTimes(1);
    await user.click(screen.getByTestId('getting-started-module-action'));
    expect(onNewModule).toHaveBeenCalledTimes(1);
    await user.click(screen.getByTestId('getting-started-project-action'));
    expect(onNewProject).toHaveBeenCalledTimes(1);
  });

  it('marks material step done when materials exist but no modules/projects', () => {
    renderDashboard({
      stats: {
        activeProjects: 0,
        monthlyQuotedTotal: 0,
        modulesCount: 0,
        activeMaterials: 3,
      },
      projectsCount: 0,
      recentProjects: [],
    });
    expect(screen.getByTestId('dashboard-getting-started')).toBeTruthy();
    expect(screen.getByTestId('getting-started-material-done').textContent).toMatch(
      /3 materiales activos/,
    );
    expect(screen.queryByTestId('getting-started-material-action')).toBeNull();
    expect(screen.getByTestId('getting-started-module-action')).toBeTruthy();
  });

  it('uses 2-column stat grid on mobile (CSS contract)', async () => {
    const { readFileSync } = await import('node:fs');
    const { dirname, join } = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const here = dirname(fileURLToPath(import.meta.url));
    const text = readFileSync(join(here, 'dashboard.css'), 'utf8');
    expect(text).toContain('grid-template-columns: repeat(2, 1fr)');
    expect(text).toMatch(/repeat\(4,\s*1fr\)/);
    expect(text).toContain('prefers-reduced-motion');
  });
});

describe('Dashboard home by role (F043 / #88)', () => {
  it('sales home: vitrina CTA, own monthly total, no catalog stats', async () => {
    const user = userEvent.setup();
    const onOpenShowcase = vi.fn();
    renderDashboard({
      homeMode: 'sales',
      onOpenShowcase,
      onNewModule: undefined,
      onNewMaterial: undefined,
      ownerBreakdown: undefined,
    });

    expect(screen.getByTestId('dashboard-stats-sales')).toBeTruthy();
    expect(screen.getByText('Tu total del mes')).toBeTruthy();
    expect(screen.queryByTestId('stat-modules')).toBeNull();
    expect(screen.queryByTestId('stat-materials')).toBeNull();
    expect(screen.getByTestId('stat-active-projects')).toBeTruthy();
    expect(screen.getByTestId('dashboard-open-showcase')).toBeTruthy();
    expect(screen.queryByTestId('dashboard-owner-breakdown')).toBeNull();
    expect(screen.queryByTestId('dashboard-engineering-shortcuts')).toBeNull();

    await user.click(screen.getByTestId('dashboard-open-showcase'));
    expect(onOpenShowcase).toHaveBeenCalledTimes(1);
  });

  it('engineering home: catalog shortcuts and modules without photo', async () => {
    const user = userEvent.setup();
    const onOpenMaterials = vi.fn();
    const onOpenModules = vi.fn();
    renderDashboard({
      homeMode: 'engineering',
      onOpenMaterials,
      onOpenModules,
      modulesWithoutPhotoCount: 3,
      ownerBreakdown: undefined,
    });

    expect(screen.getByTestId('dashboard-engineering-shortcuts')).toBeTruthy();
    expect(screen.getByTestId('dashboard-modules-without-photo').textContent).toMatch(
      /3 plantillas sin foto/,
    );
    expect(screen.getByTestId('stat-modules')).toBeTruthy();

    await user.click(screen.getByTestId('dashboard-open-materials'));
    expect(onOpenMaterials).toHaveBeenCalledTimes(1);
    await user.click(screen.getByTestId('dashboard-open-modules'));
    expect(onOpenModules).toHaveBeenCalledTimes(1);
    await user.click(
      screen.getByTestId('dashboard-modules-without-photo-action'),
    );
    expect(onOpenModules).toHaveBeenCalledTimes(2);
  });

  it('default/gerente keeps owner breakdown without sales-only chrome', () => {
    renderDashboard({
      homeMode: 'default',
      ownerBreakdown: [
        {
          ownerUserId: 'v1',
          ownerName: 'Ana Vendedora',
          ownerRoleLabel: 'Vendedor',
          activeProjects: 2,
          monthlyQuotedTotal: 500,
          projectsTotal: 4,
        },
      ],
    });
    expect(screen.getByTestId('dashboard-owner-breakdown')).toBeTruthy();
    expect(screen.queryByTestId('dashboard-open-showcase')).toBeNull();
    expect(screen.queryByTestId('dashboard-engineering-shortcuts')).toBeNull();
    expect(screen.getByTestId('stat-modules')).toBeTruthy();
  });
});


describe('Dashboard exception-first home (OC-090, #305)', () => {
  it('renders ops exceptions BEFORE the volume stats', () => {
    render(
      <Dashboard
        {...baseProps}
        opsExceptions={[
          {
            kind: 'installation_risk',
            severity: 'critical',
            projectId: 'prj-1',
            projectName: 'Cocina Ana',
            message: 'Instalación comprometida el 2026-08-19 está vencida (2 días)',
            actionHint: 'Abrir la instalación y reprogramar o cerrar',
            truth: 'actual',
          },
          {
            kind: 'survey_preliminary',
            severity: 'critical',
            projectId: 'prj-2',
            projectName: 'Living Pedro',
            message: 'Levantamiento con medidas preliminares',
            actionHint: 'Resolver en Levantamiento',
            truth: 'actual',
          },
          {
            kind: 'stalled_queue',
            severity: 'warning',
            projectId: 'prj-2',
            projectName: 'Living Pedro',
            message: 'Obra aceptada sin avance hace 21 días',
            actionHint: 'Revisar la obra',
            truth: 'actual',
          },
        ]}
      />,
    );
    const panel = screen.getByTestId('ops-exceptions-panel');
    const stats = screen.getByTestId('dashboard-stats');
    // Exceptions come first — problems before decoration (OC-090).
    expect(panel.compareDocumentPosition(stats) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByTestId('ops-exceptions-panel-item')).toHaveLength(3);
    expect(panel.textContent).toContain('3 alertas');
  });

  it('opens the obra when an exception row is clicked', async () => {
    const onOpenProject = vi.fn();
    const user = userEvent.setup();
    render(
      <Dashboard
        {...baseProps}
        onOpenProject={onOpenProject}
        opsExceptions={[
          {
            kind: 'material_shortage',
            severity: 'critical',
            projectId: 'prj-2',
            projectName: 'Living Pedro',
            message: '4 líneas de material con faltante',
            actionHint: 'Abrir Almacén',
            truth: 'actual',
          },
        ]}
      />,
    );
    await user.click(screen.getByTestId('ops-exceptions-panel-open'));
    expect(onOpenProject).toHaveBeenCalledWith('prj-2');
  });

  it('renders no exception panel when everything is quiet', () => {
    render(<Dashboard {...baseProps} opsExceptions={[]} />);
    expect(screen.queryByTestId('ops-exceptions-panel')).toBeNull();
    expect(screen.getByTestId('dashboard-stats')).toBeTruthy();
  });
});

describe('Inicio recent cards — commercial authority (#642)', () => {
  const liveRecent = [
    { id: 'prj-1', name: 'Cocina Ana', customerLabel: 'Ana López' },
    { id: 'prj-2', name: 'Living Pedro', customerLabel: 'Pedro Ruiz' },
  ];

  function summaryOf(
    overrides: Record<string, unknown> = {},
  ): ProjectCommercialSummary {
    return {
      projectId: 'prj-1',
      projectName: 'Cocina Ana Histórica',
      customerId: 'cus-1',
      customerName: 'Ana López Histórica',
      currency: 'MXN',
      quoteStatus: 'accepted',
      quoteRevisionId: 'qr-2',
      quoteRevisionNumber: 2,
      activeDraftRevisionNumber: null,
      isLegacy: false,
      saleTotal: 650,
      furnitureQuantity: 3,
      commercialActivityAt: '2026-09-20T12:00:00.000Z',
      ...overrides,
    } as ProjectCommercialSummary;
  }

  it('shows the accepted QuoteRevision authority, never Project.status or live estimates', () => {
    render(
      <Dashboard
        {...baseProps}
        recentProjects={liveRecent}
        commercialSummaries={new Map([['prj-1', summaryOf()]])}
        commercialSummariesStatus="ready"
      />,
    );
    const card = screen.getByTestId('dashboard-recent-prj-1');
    // Commercial authority: Q2 · Aceptada from the server-chosen revision.
    const badge = card.querySelector('[data-testid="commercial-status-badge"]');
    expect(badge?.textContent).toContain('Q2 · Aceptada');
    // The operative Project.status (draft) must not label a commercial card.
    expect(card.textContent).not.toContain('Borrador');
    // Exact frozen total with its currency — not the live-catalog estimate.
    expect(card.textContent).toContain('$650.00 MXN');
    // Real commercial activity date, never Project.updatedAt.
    expect(card.textContent).toContain('Act. 20 sep 2026');
    expect(card.textContent).not.toContain('12 jul');
  });

  it('keeps the frozen snapshot identity over the mutable project/customer rows', () => {
    render(
      <Dashboard
        {...baseProps}
        recentProjects={liveRecent}
        commercialSummaries={new Map([['prj-1', summaryOf()]])}
        commercialSummariesStatus="ready"
      />,
    );
    const card = screen.getByTestId('dashboard-recent-prj-1');
    // Exact frozen name/customer — not the mutable rows (substring-safe).
    expect(
      card.querySelector('.dashboard-recent-card__name')?.textContent,
    ).toBe('Cocina Ana Histórica');
    expect(
      card.querySelector('.dashboard-recent-card__client')?.textContent,
    ).toBe('Ana López Histórica');
  });

  it('projects without a quote stay an honest "Sin cotización", not published/accepted', () => {
    render(
      <Dashboard
        {...baseProps}
        recentProjects={liveRecent}
        commercialSummaries={new Map([['prj-1', summaryOf({ quoteStatus: 'none', saleTotal: null, quoteRevisionId: null, quoteRevisionNumber: null, commercialActivityAt: null })]])}
        commercialSummariesStatus="ready"
      />,
    );
    const card = screen.getByTestId('dashboard-recent-prj-1');
    expect(
      card.querySelector('[data-testid="commercial-status-badge"]')?.textContent,
    ).toContain('Sin cotización');
    // No commercial activity date is invented from Project.updatedAt.
    expect(card.textContent).not.toContain('Act.');
    // Withheld/absent amount stays an em dash — never $0.00 “free furniture”.
    expect(card.textContent).not.toContain('$0.00');
  });

  it('renders a withheld amount as absence, not zero', () => {
    render(
      <Dashboard
        {...baseProps}
        recentProjects={liveRecent}
        commercialSummaries={new Map([['prj-1', summaryOf({ saleTotal: null })]])}
        commercialSummariesStatus="ready"
      />,
    );
    const card = screen.getByTestId('dashboard-recent-prj-1');
    expect(
      card.querySelector('[data-testid="commercial-status-badge"]')?.textContent,
    ).toContain('Q2 · Aceptada');
    expect(card.textContent).toContain('—');
    expect(card.textContent).not.toContain('$0.00');
  });

  it('legacy revisions show the honest “No disponible” total', () => {
    render(
      <Dashboard
        {...baseProps}
        recentProjects={liveRecent}
        commercialSummaries={new Map([['prj-1', summaryOf({ isLegacy: true, quoteStatus: 'published', quoteRevisionNumber: 1, saleTotal: null })]])}
        commercialSummariesStatus="ready"
      />,
    );
    const card = screen.getByTestId('dashboard-recent-prj-1');
    expect(
      card.querySelector('[data-testid="commercial-status-badge"]')?.textContent,
    ).toContain('Q1 · Publicada');
    expect(card.textContent).toContain('No disponible');
  });

  it('loading dataset keeps navigation identity and no per-card verdict', () => {
    render(
      <Dashboard
        {...baseProps}
        recentProjects={liveRecent}
        commercialSummaries={undefined}
        commercialSummariesStatus="loading"
      />,
    );
    const card = screen.getByTestId('dashboard-recent-prj-1');
    expect(card.textContent).toContain('Cocina Ana');
    expect(card.textContent).not.toContain('Sin cotización');
    expect(card.textContent).not.toContain('$');
  });

  it('guest/local dataset (unavailable) shows the explicit limitation, never an endless loading', () => {
    render(
      <Dashboard
        {...baseProps}
        recentProjects={liveRecent}
        commercialSummaries={undefined}
        commercialSummariesStatus="unavailable"
      />,
    );
    const card = screen.getByTestId('dashboard-recent-prj-1');
    // No pending request is impersonated…
    expect(card.textContent).not.toContain('Cargando…');
    // …no authoritative answer is invented…
    expect(card.textContent).not.toContain('Sin cotización');
    // …no commercial price from legacy data…
    expect(card.textContent).not.toContain('$');
    // …while navigation identity and the card itself are kept.
    expect(card.textContent).toContain('Cocina Ana');
    expect(
      card.querySelector('[data-testid="commercial-status-badge-unavailable"]')
        ?.textContent,
    ).toContain('No disponible');
    // The limitation is explicit and offers no retry.
    const notice = screen.getByTestId('commercial-summaries-unavailable');
    expect(notice.textContent).toMatch(/sesi[oó]n/i);
    expect(notice.querySelector('button')).toBeNull();
  });

  it('ready+stale keeps the previous data visible with an explicit pending-refresh notice', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    render(
      <Dashboard
        {...baseProps}
        recentProjects={liveRecent}
        commercialSummaries={new Map([['prj-1', summaryOf()]])}
        commercialSummariesStatus="ready"
        commercialSummariesStale="No se pudo actualizar la información comercial. Se muestran datos anteriores; reintentá antes de decidir."
        onRetryCommercialSummaries={onRetry}
      />,
    );
    // The previous authoritative data stays on screen…
    const card = screen.getByTestId('dashboard-recent-prj-1');
    expect(
      card.querySelector('[data-testid="commercial-status-badge"]')?.textContent,
    ).toContain('Q2 · Aceptada');
    expect(card.textContent).toContain('$650.00 MXN');
    // …clearly flagged as stale, with a retry path.
    const stale = screen.getByTestId('commercial-summaries-stale');
    expect(stale.textContent).toContain('Se muestran datos anteriores');
    await user.click(within(stale).getByRole('button', { name: 'Reintentar' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('error dataset is an error state with retry — never "Sin cotización"', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    render(
      <Dashboard
        {...baseProps}
        recentProjects={liveRecent}
        commercialSummariesStatus="error"
        onRetryCommercialSummaries={onRetry}
      />,
    );
    const banner = screen.getByTestId('commercial-summaries-error');
    expect(banner.textContent).toContain(
      'No se pudo cargar la información comercial.',
    );
    const card = screen.getByTestId('dashboard-recent-prj-1');
    expect(
      card.querySelector('[data-testid="commercial-status-badge-error"]'),
    ).toBeTruthy();
    expect(card.textContent).not.toContain('Sin cotización');
    await user.click(within(banner).getByRole('button', { name: 'Reintentar' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe('Dashboard S2 (#1116)', () => {
  const draftSummary = (projectId: string): ProjectCommercialSummary => ({
    projectId,
    projectName: 'Cocina Ana',
    currency: 'MXN',
    quoteStatus: 'draft',
    isLegacy: false,
    furnitureQuantity: 1,
    commercialActivityAt: '2026-08-10T12:00:00Z',
  });

  it('offers the onboarding tour once via the opt-in card, never automatically', async () => {
    const user = userEvent.setup();
    const onOpenTour = vi.fn();
    const onDismiss = vi.fn();
    const { rerender } = render(
      <Dashboard
        {...baseProps}
        onboardingOffered
        onOpenTour={onOpenTour}
        onDismissOnboardingOffer={onDismiss}
      />,
    );
    const card = screen.getByTestId('dashboard-tour-card');
    expect(card.textContent).toContain('¿Primera vez en Granete?');

    await user.click(screen.getByTestId('dashboard-tour-card-open'));
    expect(onOpenTour).toHaveBeenCalledTimes(1);

    rerender(
      <Dashboard
        {...baseProps}
        onboardingOffered={false}
        onOpenTour={onOpenTour}
        onDismissOnboardingOffer={onDismiss}
      />,
    );
    expect(screen.queryByTestId('dashboard-tour-card')).toBeNull();

    cleanup();
    render(<Dashboard {...baseProps} />);
    expect(screen.queryByTestId('dashboard-tour-card')).toBeNull();
  });

  it('dismisses the tour card via «No, gracias»', async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    render(
      <Dashboard
        {...baseProps}
        onboardingOffered
        onOpenTour={vi.fn()}
        onDismissOnboardingOffer={onDismiss}
      />,
    );
    await user.click(screen.getByTestId('dashboard-tour-card-dismiss'));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('suggests resuming a draft quote only from real summaries and without exceptions', async () => {
    const user = userEvent.setup();
    const onOpenProject = vi.fn();
    const summaries = new Map<string, ProjectCommercialSummary>([
      ['prj-1', draftSummary('prj-1')],
    ]);
    const first = render(
      <Dashboard
        {...baseProps}
        commercialSummaries={summaries}
        commercialSummariesStatus="ready"
        opsExceptions={[]}
        onOpenProject={onOpenProject}
      />,
    );
    const strip = screen.getByTestId('dashboard-resume-draft');
    expect(strip.textContent).toContain('Cocina Ana');
    expect(strip.textContent).toContain('borrador');
    await user.click(screen.getByTestId('dashboard-resume-draft-action'));
    expect(onOpenProject).toHaveBeenCalledWith('prj-1');

    // Con excepciones activas, el foco es el panel de excepciones: sin franja.
    first.rerender(
      <Dashboard
        {...baseProps}
        commercialSummaries={summaries}
        commercialSummariesStatus="ready"
        opsExceptions={[
          {
            id: 'ex-1',
            severity: 'critical',
            title: 'Sin fotos',
            hint: 'Subí fotos',
            projectId: 'prj-1',
          } as never,
        ]}
        onOpenProject={onOpenProject}
      />,
    );
    expect(screen.queryByTestId('dashboard-resume-draft')).toBeNull();
  });

  it('does not invent a suggestion without ready summaries', () => {
    render(<Dashboard {...baseProps} />);
    expect(screen.queryByTestId('dashboard-resume-draft')).toBeNull();
  });

  it('makes the stat cards navigable to their lists', async () => {
    const user = userEvent.setup();
    const onOpenQuotes = vi.fn();
    const onOpenModules = vi.fn();
    const onOpenMaterials = vi.fn();
    renderDashboard({ onOpenQuotes, onOpenModules, onOpenMaterials });

    await user.click(screen.getByTestId('stat-active-projects'));
    expect(onOpenQuotes).toHaveBeenCalledTimes(1);
    await user.click(screen.getByTestId('stat-monthly-quoted'));
    expect(onOpenQuotes).toHaveBeenCalledTimes(2);
    await user.click(screen.getByTestId('stat-modules'));
    expect(onOpenModules).toHaveBeenCalledTimes(1);
    await user.click(screen.getByTestId('stat-materials'));
    expect(onOpenMaterials).toHaveBeenCalledTimes(1);
  });

  it('brands recent cards with a Demo chip in a guest workspace', () => {
    renderDashboard({ isDemoWorkspace: true });
    expect(screen.getAllByTestId('dashboard-demo-chip')[0]).toBeTruthy();
    cleanup();
    renderDashboard({});
    expect(screen.queryByTestId('dashboard-demo-chip')).toBeNull();
  });
});

describe('Dashboard — pedidos atrasados (#1648)', () => {
  it('muestra el conteo y abre Cotizaciones filtradas', async () => {
    const user = userEvent.setup();
    const onOpenDeliveryRisk = vi.fn();
    render(
      <Dashboard
        {...baseProps}
        deliveryRisk={{ overdue: 2, dueSoon: 1, tracked: 5 }}
        onOpenDeliveryRisk={onOpenDeliveryRisk}
      />,
    );
    const card = screen.getByTestId('stat-delivery-overdue');
    expect(screen.getByTestId('stat-delivery-overdue-value').textContent).toBe('2');
    expect(screen.getByTestId('stat-delivery-due-soon').textContent).toBe(
      '1 vence esta semana · 5 pedidos con fecha comprometida',
    );
    expect(card.className).toContain('stat-card--danger');
    await user.click(card);
    expect(onOpenDeliveryRisk).toHaveBeenCalledTimes(1);
  });

  it('sin atrasos no se tiñe de peligro; sin fechas comprometidas no aparece', () => {
    render(<Dashboard {...baseProps} deliveryRisk={{ overdue: 0, dueSoon: 0, tracked: 3 }} />);
    expect(screen.getByTestId('stat-delivery-overdue').className).not.toContain('stat-card--danger');
    expect(screen.getByTestId('stat-delivery-overdue-value').textContent).toBe('0');
    cleanup();
    render(<Dashboard {...baseProps} deliveryRisk={{ overdue: 0, dueSoon: 0, tracked: 0 }} />);
    expect(screen.queryByTestId('dashboard-delivery-risk')).toBeNull();
  });
});

describe('Dashboard monthly total without every price (#1884)', () => {
  const withStats = (stats: Partial<DashboardProps['stats']>) =>
    renderDashboard({ stats: { ...baseProps.stats, ...stats } });
  afterEach(cleanup);

  it('says how many projects the total is missing', () => {
    withStats({ monthlyUnpriced: 2 });
    expect(screen.getByTestId('stat-monthly-unpriced').textContent).toBe(
      'Faltan 2 obras sin precio disponible',
    );
  });

  it('says it is still calculating while the server answers', () => {
    withStats({ monthlyUnpriced: 2, pricesLoading: true });
    expect(screen.getByTestId('stat-monthly-unpriced').textContent).toBe('Calculando precios…');
  });

  it('stays quiet when every price is there', () => {
    withStats({ monthlyUnpriced: 0 });
    expect(screen.queryByTestId('stat-monthly-unpriced')).toBeNull();
  });
});
