/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Project, ReleaseWorkState } from '@granete/domain';
import { fabricProjectCards } from './fabricProjectCards';
import { ProductionOrderHub } from './ProductionOrderHub';
import { buildProductionOrderReadiness } from './productionOrderModel';
import type { ReleaseWorkControls } from './ReleaseWorkControl';

afterEach(() => cleanup());

const suspendedWork: ReleaseWorkState = {
  releaseId: 'rel-1',
  releaseNumber: 1,
  status: 'suspended',
  version: 2,
  lastDecision: {
    action: 'suspend',
    version: 2,
    reason: 'Falta definir la bacha',
    decidedBy: 'u1',
    decidedByName: 'Ana',
    decidedAt: '2026-09-06T10:00:00Z',
  },
};
const activeWork: ReleaseWorkState = { releaseId: 'rel-1', releaseNumber: 1, status: 'active', version: 1 };

function obra(releaseWork?: ReleaseWorkState): Project {
  return {
    id: 'p1',
    name: 'Cocina Ana',
    customerId: 'c1',
    currency: 'MXN',
    marginFactor: 1.35,
    laborFixedCost: 0,
    status: 'accepted',
    items: [{ id: 'i1', moduleId: 'm1', quantity: 1, optionChoices: {} }],
    materialsRelease: { releasedBy: 'u1', releasedAt: '2026-08-18T08:00:00.000Z' },
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
    releaseWork,
  };
}

function controls(overrides: Partial<ReleaseWorkControls> = {}): ReleaseWorkControls {
  return {
    canSuspend: true,
    canCancel: true,
    loadDetail: vi.fn(async () => ({ version: 7, commitments: [] })),
    decide: vi.fn(async () => undefined),
    ...overrides,
  };
}

function renderHub(
  releaseWork?: ReleaseWorkState,
  releaseWorkControls?: ReleaseWorkControls,
  activeTab: 'resumen' | 'piso' = 'resumen',
  resolvedProductionRelease?: Project['resolvedProductionRelease'],
) {
  const project = { ...obra(releaseWork), resolvedProductionRelease };
  return render(
    <ProductionOrderHub
      project={project}
      customerLabel="Ana"
      salePrice={null}
      readiness={buildProductionOrderReadiness({ project, cutRows: [] })}
      activeTab={activeTab}
      onTabChange={vi.fn()}
      onBackToQueue={vi.fn()}
      onOpenDesign={vi.fn()}
      onExportOptimizer={vi.fn()}
      onExportHardware={vi.fn()}
      onSetFloorStatus={vi.fn()}
      canSetFloorStatus
      releaseWorkControls={releaseWorkControls}
    />,
  );
}

describe('control del trabajo en la orden (#741)', () => {
  it('sin decisión no hay aviso; el menú ofrece suspender y cancelar', async () => {
    const user = userEvent.setup();
    renderHub(activeWork, controls());
    expect(screen.queryByTestId('prod-release-work')).toBeNull();
    await user.click(screen.getByTestId('prod-release-work-menu'));
    expect(screen.getByTestId('prod-release-work-suspend')).toBeTruthy();
    expect(screen.getByTestId('prod-release-work-cancel')).toBeTruthy();
  });

  it('suspender exige motivo y manda la versión leída al abrir', async () => {
    const user = userEvent.setup();
    const c = controls();
    renderHub(activeWork, c);
    await user.click(screen.getByTestId('prod-release-work-menu'));
    await user.click(screen.getByTestId('prod-release-work-suspend'));
    await waitFor(() => expect(c.loadDetail).toHaveBeenCalledTimes(1));
    const confirm = screen.getByTestId('release-work-confirm') as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    await user.type(screen.getByTestId('release-work-reason'), '  Falta la bacha ');
    await user.click(confirm);
    expect(c.decide).toHaveBeenCalledWith({
      action: 'suspend',
      reason: 'Falta la bacha',
      version: 7,
      acknowledgeCommitments: false,
    });
    await waitFor(() => expect(screen.queryByTestId('release-work-modal')).toBeNull());
  });

  it('cancelar muestra los compromisos y no confirma sin reconocerlos', async () => {
    const user = userEvent.setup();
    const c = controls({
      loadDetail: vi.fn(async () => ({
        version: 3,
        commitments: [
          { kind: 'physical_progress' as const, count: 4, releaseLinked: true },
          { kind: 'purchase_orders' as const, count: 1, releaseLinked: false },
        ],
      })),
    });
    renderHub(activeWork, c);
    await user.click(screen.getByTestId('prod-release-work-menu'));
    await user.click(screen.getByTestId('prod-release-work-cancel'));
    const list = await screen.findByTestId('release-work-commitments');
    expect(list.textContent).toContain('4 piezas o muebles con avance de piso');
    expect(list.textContent).toContain('1 orden de compra abierta (de la obra; no consta de qué liberación)');
    expect(screen.getByTestId('release-work-progress-warning').textContent).toContain('suspendé en lugar de cancelar');
    await user.type(screen.getByTestId('release-work-reason'), 'El cliente cambió todo');
    const confirm = screen.getByTestId('release-work-confirm') as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    await user.click(screen.getByTestId('release-work-acknowledge'));
    await user.click(confirm);
    expect(c.decide).toHaveBeenCalledWith({
      action: 'cancel',
      reason: 'El cliente cambió todo',
      version: 3,
      acknowledgeCommitments: true,
    });
  });

  it('un rechazo se explica, relee el estado y pide confirmar de nuevo', async () => {
    const user = userEvent.setup();
    const c = controls({
      loadDetail: vi
        .fn()
        .mockResolvedValueOnce({ version: 1, commitments: [] })
        .mockResolvedValue({
          version: 2,
          commitments: [{ kind: 'dispatched_lists', count: 2, releaseLinked: true }],
        }),
      decide: vi.fn(async () => {
        throw new Error('Este trabajo tiene compromisos abiertos');
      }),
    });
    renderHub(activeWork, c);
    await user.click(screen.getByTestId('prod-release-work-menu'));
    await user.click(screen.getByTestId('prod-release-work-cancel'));
    await user.type(screen.getByTestId('release-work-reason'), 'Motivo');
    await user.click(screen.getByTestId('release-work-confirm'));
    expect((await screen.findByTestId('release-work-error')).textContent).toContain('compromisos abiertos');
    expect((await screen.findByTestId('release-work-commitments')).textContent).toContain('2 listas ya despachadas de Almacén');
    expect((screen.getByTestId('release-work-reason') as HTMLTextAreaElement).value).toBe('Motivo');
    expect((screen.getByTestId('release-work-confirm') as HTMLButtonElement).disabled).toBe(true);
    expect(c.decide).toHaveBeenCalledTimes(1);
  });

  it('con material reservado no se puede cancelar y dice cómo devolverlo', async () => {
    const user = userEvent.setup();
    const c = controls({
      loadDetail: vi.fn(async () => ({
        version: 1,
        commitments: [{ kind: 'reservations' as const, count: 2, releaseLinked: true }],
      })),
    });
    renderHub(activeWork, c);
    await user.click(screen.getByTestId('prod-release-work-menu'));
    await user.click(screen.getByTestId('prod-release-work-cancel'));
    expect((await screen.findByTestId('release-work-reservations')).textContent).toContain('devolverlo al stock');
    await user.type(screen.getByTestId('release-work-reason'), 'Motivo');
    expect(screen.queryByTestId('release-work-acknowledge')).toBeNull();
    expect((screen.getByTestId('release-work-confirm') as HTMLButtonElement).disabled).toBe(true);
  });

  it('con una liberación más nueva no ofrece reanudar y lo explica', () => {
    renderHub(suspendedWork, controls(), 'resumen', {
      source: 'canonical',
      releaseId: 'rel-2',
      releaseNumber: 2,
    } as Project['resolvedProductionRelease']);
    expect(screen.queryByTestId('prod-release-work-resume')).toBeNull();
    expect(screen.getByTestId('prod-release-work').textContent).toContain('hay una liberación más nueva');
  });

  it('suspendido: motivo, autor y una sola acción principal; el piso no avanza', async () => {
    const user = userEvent.setup();
    const c = controls();
    renderHub(suspendedWork, c, 'piso');
    const banner = screen.getByTestId('prod-release-work');
    expect(banner.textContent).toContain('Trabajo suspendido · Liberación #1');
    expect(banner.textContent).toContain('Falta definir la bacha');
    expect(banner.textContent).toContain('Ana');
    expect(banner.querySelectorAll('.btn--primary')).toHaveLength(1);
    expect(screen.queryByTestId('prod-piso-advance-i1')).toBeNull();
    await user.click(screen.getByTestId('prod-release-work-resume'));
    const confirm = screen.getByTestId('release-work-confirm') as HTMLButtonElement;
    await waitFor(() => expect(confirm.disabled).toBe(false));
    await user.click(confirm);
    expect(c.decide).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'resume', reason: '', version: 7 }),
    );
  });

  it('activo: el piso sigue ofreciendo avanzar', () => {
    renderHub(activeWork, controls(), 'piso');
    expect(screen.getByTestId('prod-piso-advance-i1')).toBeTruthy();
  });

  it('cancelado: queda como historial, sin reanudar ni más decisiones', () => {
    renderHub({ ...suspendedWork, status: 'cancelled' }, controls());
    expect(screen.getByTestId('prod-release-work').textContent).toContain('la venta no se canceló');
    expect(screen.queryByTestId('prod-release-work-resume')).toBeNull();
    expect(screen.queryByTestId('prod-release-work-menu')).toBeNull();
  });

  it('sin permiso se ve el estado, sin comandos', () => {
    renderHub(suspendedWork);
    expect(screen.getByTestId('prod-release-work')).toBeTruthy();
    expect(screen.queryByTestId('prod-release-work-resume')).toBeNull();
    expect(screen.queryByTestId('prod-release-work-menu')).toBeNull();
  });

  it('quien no puede cancelar sólo ve suspender', async () => {
    const user = userEvent.setup();
    renderHub(activeWork, controls({ canCancel: false }));
    await user.click(screen.getByTestId('prod-release-work-menu'));
    expect(screen.queryByTestId('prod-release-work-cancel')).toBeNull();
  });
});

describe('tarjeta del taller con el trabajo detenido (#741)', () => {
  const card = (work?: ReleaseWorkState) =>
    fabricProjectCards({
      projects: [obra(work)],
      station: 'cutting',
      metricsByProject: {},
      pickingStates: [],
      activeClaims: [],
    })[0]!;

  it('explica el bloqueo con el motivo y deja cerrar las actividades abiertas', () => {
    expect(card(activeWork).executionBlocker).toBeUndefined();
    expect(card(suspendedWork).executionBlocker).toContain('Motivo: Falta definir la bacha');
    expect(card(activeWork).canCloseClaims).toBe(false);
    expect(card(suspendedWork).canCloseClaims).toBe(true);
    expect(card({ ...suspendedWork, status: 'cancelled' }).canCloseClaims).toBe(true);
  });
});
