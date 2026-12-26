// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react';
import {
  PurchasingScreen,
  type ActiveProjectMaterial,
  type PurchasingScreenProps,
} from './PurchasingScreen';
import type {
  BoardSheetEstimate,
  CanonicalDispatch,
  HardwarePurchaseRow,
  PickingMaterial,
  ProductionCutRow,
} from '@granete/domain';

const hardwareRow = (
  id: string,
  code: string,
  description: string,
  quantity: number,
): HardwarePurchaseRow => ({
  hardwareId: id,
  code,
  description,
  unit: 'piece',
  quantity,
  purchaseQuantity: quantity,
  costPerUnit: 0,
  lineCost: 0,
});

const cutRow = (
  materialCode: string,
  materialName: string,
  thicknessMm: number,
  quantity: number,
): ProductionCutRow => ({
  quantity,
  lengthMm: 1800,
  widthMm: 600,
  description: `${materialName} 1800×600`,
  materialName,
  materialCode,
  thicknessMm,
  grain: 0,
  L1: 1,
  L2: 0,
  W1: 1,
  W2: 0,
  edgeBandCode: 'mel-1',
  edgeBandName: 'Canto melamina 1mm',
  edgeBandThicknessMm: 1,
});

const sheetEstimate = (
  materialId: string,
  code: string,
  name: string,
  estimatedSheets: number,
): BoardSheetEstimate => ({
  materialId,
  code,
  name,
  areaM2: 1.5,
  sheetWidthMm: 2800,
  sheetLengthMm: 2070,
  sheetAreaM2: 5.796,
  wastePercent: 10,
  estimatedSheets,
});

const projects: ActiveProjectMaterial[] = [
  {
    projectId: 'p1',
    projectName: 'Cocina López',
    hardware: [
      hardwareRow('h1', 'BIS-35', 'Bisagra cazoleta 35mm', 12),
      hardwareRow('h2', 'TIR-128', 'Tirador aluminio 128mm', 6),
    ],
    cutRows: [
      cutRow('MDF-15', 'MDF 15mm', 15, 4),
      cutRow('MDF-18', 'MDF 18mm', 18, 2),
    ],
    sheetEstimates: [
      sheetEstimate('mdf15', 'MDF-15', 'MDF 15mm', 4),
      sheetEstimate('mdf18', 'MDF-18', 'MDF 18mm', 2),
    ],
  },
  {
    projectId: 'p2',
    projectName: 'Placard Martínez',
    hardware: [hardwareRow('h3', 'TIR-128', 'Tirador aluminio 128mm', 6)],
    cutRows: [cutRow('MDF-18', 'MDF 18mm', 18, 3)],
    sheetEstimates: [sheetEstimate('mdf18', 'MDF-18', 'MDF 18mm', 2)],
  },
];

describe('PurchasingScreen (Fase 3)', () => {
  afterEach(cleanup);

  it('Herrajes tab renders the picking list per project', () => {
    render(<PurchasingScreen projects={projects} role="almacen" />);
    expect(screen.getByText('Cocina López')).not.toBeNull();
    expect(screen.getByText('Placard Martínez')).not.toBeNull();
    expect(screen.getByText('Bisagra cazoleta 35mm')).not.toBeNull();
    // Tirador appears in both projects.
    expect(screen.getAllByText('Tirador aluminio 128mm').length).toBe(2);
  });

  it('un tablero sin formato se muestra como bloqueo, no como 0 planchas (#1852)', () => {
    const noFormat = {
      ...sheetEstimate('mdf15', 'MDF-15', 'MDF 15mm', 0),
      sheetWidthMm: 0,
      sheetLengthMm: 0,
      sheetAreaM2: 0,
      estimatedSheets: null,
    };
    render(
      <PurchasingScreen projects={[{ ...projects[0]!, sheetEstimates: [noFormat] }]} role="almacen" />,
    );
    fireEvent.click(screen.getByTestId('purch-tab-tableros'));
    expect(screen.getByText(/MDF-15 · MDF 15mm: falta el formato/)).not.toBeNull();
    expect(screen.queryByText(/~0 plancha/)).toBeNull();
  });

  it('Tableros tab renders boards per project with planchas estimate', () => {
    render(<PurchasingScreen projects={projects} role="almacen" />);
    fireEvent.click(screen.getByTestId('purch-tab-tableros'));
    expect(screen.getByTestId('purch-panel-tableros')).not.toBeNull();
    expect(screen.getByText('MDF 15mm · 15 mm')).not.toBeNull();
    // MDF 18mm appears in both projects.
    expect(screen.getAllByText('MDF 18mm · 18 mm').length).toBe(2);
    expect(screen.getByText(/~4 planchas/)).not.toBeNull();
    // ~2 planchas appears in both projects.
    expect(screen.getAllByText(/~2 planchas/).length).toBe(2);
    // Pieces shown alongside m² (p1 MDF-15 has 4 pieces).
    expect(screen.getByText(/4 piezas/)).not.toBeNull();
  });

  it('Cintillas tab renders edge banding in metros lineales', () => {
    render(<PurchasingScreen projects={projects} role="almacen" />);
    fireEvent.click(screen.getByTestId('purch-tab-cintillas'));
    expect(screen.getByTestId('purch-panel-cintillas')).not.toBeNull();
    // Canto appears in both projects.
    expect(screen.getAllByText('Canto melamina 1mm · 1 mm').length).toBe(2);
    // Grouped by band: p1 = (1800+600)mm × (4+2) = 14.4 ml; p2 = 7.2 ml.
    expect(screen.getAllByText(/14,4 ml/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/7,2 ml/).length).toBeGreaterThanOrEqual(1);
  });

  it('"Material completo" releases the work to production (stage gate) after picking lines (#1165)', () => {
    const onRelease = vi.fn();
    render(
      <PurchasingScreen
        projects={projects}
        role="almacen"
        onReleaseMaterials={onRelease}
      />,
    );
    // #1165 P1: marcar las líneas de picking antes de liberar.
    const checkboxes = screen.getAllByRole('checkbox', {
      name: 'Marcar como surtida',
    });
    for (const cb of checkboxes) {
      if (!(cb as HTMLInputElement).checked) fireEvent.click(cb);
    }
    const btn = screen.getByTestId('purch-release-p1');
    fireEvent.click(btn);
    expect(onRelease).toHaveBeenCalledWith('p1');
  });

  it('hides the release button for read-only roles', () => {
    render(
      <PurchasingScreen
        projects={projects}
        role="gerente_produccion"
        onReleaseMaterials={() => undefined}
      />,
    );
    expect(screen.queryByTestId('purch-release-p1')).toBeNull();
  });

  it('"Marcar despachado" toggles local state to despachado and back', () => {
    render(<PurchasingScreen projects={projects} role="almacen" />);
    fireEvent.click(screen.getByTestId('purch-mark-p1-herrajes'));
    expect(
      screen.getByTestId('purch-status-p1-herrajes').textContent,
    ).toContain('Despachado');
    // Unmark toggles back to pendiente.
    fireEvent.click(screen.getByTestId('purch-unmark-p1-herrajes'));
    expect(
      screen.getByTestId('purch-status-p1-herrajes').textContent,
    ).toContain('Pendiente');
  });

  it('gerente_produccion sees everything read-only (no dispatch buttons)', () => {
    render(<PurchasingScreen projects={projects} role="gerente_produccion" />);
    expect(screen.queryAllByText('Marcar despachado')).toHaveLength(0);
    expect(screen.queryAllByText('Desmarcar')).toHaveLength(0);
    // Status is still visible.
    expect(screen.getAllByTestId(/purch-status-/).length).toBeGreaterThan(0);
  });

  it('admin can mark despachado', () => {
    render(<PurchasingScreen projects={projects} role="admin" />);
    fireEvent.click(screen.getByTestId('purch-tab-cintillas'));
    fireEvent.click(screen.getByTestId('purch-mark-p2-cintillas'));
    expect(
      screen.getByTestId('purch-status-p2-cintillas').textContent,
    ).toContain('Despachado');
  });

  it('almacen with assigned sector herrajes only sees that material tab', () => {
    render(
      <PurchasingScreen
        projects={projects}
        role="almacen"
        assignedSectors={['herrajes']}
      />,
    );
    expect(screen.getByTestId('purch-tab-herrajes')).not.toBeNull();
    expect(screen.queryByTestId('purch-tab-tableros')).toBeNull();
    expect(screen.queryByTestId('purch-tab-cintillas')).toBeNull();
    // Compras placeholder remains a workspace tab.
    expect(screen.getByTestId('purch-tab-compras')).not.toBeNull();
  });

  it('Compras tab shows the stock panel (empty state without stock)', () => {
    render(
      <PurchasingScreen
        projects={projects}
        role="almacen"
        onRecordStockMovement={vi.fn()}
        onUpsertStockMin={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('purch-tab-compras'));
    expect(screen.getByText('Sin stock cargado')).not.toBeNull();
    // almacen can start receiving.
    expect(screen.getByTestId('purch-stock-receive-first')).not.toBeNull();
  });

  it('renders stock chips on picking rows from the stock prop', () => {
    render(
      <PurchasingScreen
        projects={projects}
        role="almacen"
        stock={[
          { kind: 'herrajes', materialId: 'h1', quantity: 38, minStock: 50 },
          { kind: 'tableros', materialId: 'mdf15', quantity: 4, minStock: 10 },
          { kind: 'cintillas', materialId: 'e1', quantity: 320.5, minStock: 500 },
        ]}
        edgeIdByCode={{ 'mel-1': 'e1' }}
      />,
    );
    // Herrajes: h1 tracked → chip with stock 38 piezas.
    expect(screen.getByTestId('purch-stock-chip-herrajes-h1').textContent).toContain('38');
    // h3 (p2) untracked → chip "sin registro".
    expect(screen.getAllByText('sin registro').length).toBeGreaterThan(0);
    // Tableros: planchas block chip by materialId.
    fireEvent.click(screen.getByTestId('purch-tab-tableros'));
    expect(screen.getByTestId('purch-stock-chip-tableros-mdf15').textContent).toContain('4 planchas');
    // Cintillas: edge row chip (resolved via edgeIdByCode). The band appears
    // in both projects, so the chip renders once per project.
    fireEvent.click(screen.getByTestId('purch-tab-cintillas'));
    const cintillaChips = screen.getAllByTestId('purch-stock-chip-cintillas-e1');
    expect(cintillaChips.length).toBe(2);
    expect(cintillaChips[0]!.textContent).toContain('320');
  });

  it('Compras tab renders the stock table with alert states', () => {
    render(
      <PurchasingScreen
        projects={projects}
        role="gerente_produccion"
        stock={[
          { kind: 'herrajes', materialId: 'h1', quantity: 0, minStock: 10 },
          { kind: 'tableros', materialId: 'mdf15', quantity: 4, minStock: 10 },
        ]}
        stockLabels={{
          'herrajes:h1': 'Bisagra cazoleta 35mm',
          'tableros:mdf15': 'MDF 15mm',
        }}
      />,
    );
    fireEvent.click(screen.getByTestId('purch-tab-compras'));
    // Alert banner: 1 agotado + 1 bajo mínimo.
    expect(screen.getByTestId('purch-stock-alert').textContent).toContain('1 material bajo mínimo');
    expect(screen.getByTestId('purch-stock-alert').textContent).toContain('1 agotado');
    expect(screen.getByTestId('purch-stock-table')).not.toBeNull();
    // gerente_produccion is read-only: no receive button.
    expect(screen.queryByTestId('purch-stock-receive')).toBeNull();
    expect(screen.queryByTestId('purch-stock-action-entrada-h1')).toBeNull();
  });

  it('hydrates persisted despachos from initialPicking', () => {
    render(
      <PurchasingScreen
        projects={projects}
        role="almacen"
        initialPicking={[
          {
            projectId: 'p1',
            material: 'herrajes',
            status: 'despachado',
            markedAt: '2026-08-17T10:00:00Z',
            markedBy: 'admin@taller.com',
          },
        ]}
      />,
    );
    expect(
      screen.getByTestId('purch-status-p1-herrajes').textContent,
    ).toContain('Despachado');
    // Absent states stay pendiente.
    expect(
      screen.getByTestId('purch-status-p2-herrajes').textContent,
    ).toContain('Pendiente');
    // Despachado renders the unmark action, not the mark button.
    expect(screen.queryByTestId('purch-mark-p1-herrajes')).toBeNull();
    expect(screen.getByTestId('purch-unmark-p1-herrajes')).not.toBeNull();
  });

  it('reports toggles through onTogglePick (persistence callback)', () => {
    const onTogglePick = vi.fn();
    render(
      <PurchasingScreen
        projects={projects}
        role="almacen"
        onTogglePick={onTogglePick}
      />,
    );
    fireEvent.click(screen.getByTestId('purch-mark-p1-herrajes'));
    expect(onTogglePick).toHaveBeenCalledWith({
      projectId: 'p1',
      material: 'herrajes',
      status: 'despachado',
    });
    // Unmark reports pendiente.
    fireEvent.click(screen.getByTestId('purch-unmark-p1-herrajes'));
    expect(onTogglePick).toHaveBeenLastCalledWith({
      projectId: 'p1',
      material: 'herrajes',
      status: 'pendiente',
    });
  });

  it('workspace tabs follow the shared tablist contract (roles, aria-controls, arrows)', () => {
    render(<PurchasingScreen projects={projects} role="almacen" />);
    const tablist = screen.getByRole('tablist', {
      name: 'Tabs de compras y almacén',
    });
    const herrajes = within(tablist).getByTestId('purch-tab-herrajes');
    expect(herrajes.getAttribute('aria-controls')).toBe('purch-panel-herrajes');
    const panel = document.getElementById('purch-panel-herrajes')!;
    expect(panel.getAttribute('role')).toBe('tabpanel');
    expect(panel.getAttribute('aria-labelledby')).toBe('purch-tab-herrajes');

    // Roving tabindex: ArrowRight moves focus to Tableros.
    const tableros = within(tablist).getByTestId('purch-tab-tableros');
    herrajes.focus();
    fireEvent.keyDown(herrajes, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(tableros);
  });

  it('compras sub-tabs use the shared tablist with panel linkage', () => {
    render(
      <PurchasingScreen
        projects={projects}
        role="almacen"
        stock={[{ kind: 'herrajes', materialId: 'h1', quantity: 5, minStock: 1 }]}
        stockLabels={{ 'herrajes:h1': 'Bisagra' }}
      />,
    );
    fireEvent.click(screen.getByTestId('purch-tab-compras'));
    const tablist = screen.getByRole('tablist', { name: 'Compras' });
    const stockTab = within(tablist).getByTestId('purch-compras-tab-stock');
    expect(stockTab.getAttribute('aria-controls')).toBe('purch-compras-panel-stock');
    const panel = document.getElementById('purch-compras-panel-stock')!;
    expect(panel.getAttribute('role')).toBe('tabpanel');
    expect(panel.getAttribute('aria-labelledby')).toBe('purch-compras-tab-stock');
  });

  it('rehydrates when initialPicking arrives after mount', () => {
    const { rerender } = render(
      <PurchasingScreen projects={projects} role="almacen" />,
    );
    expect(
      screen.getByTestId('purch-status-p1-herrajes').textContent,
    ).toContain('Pendiente');

    rerender(
      <PurchasingScreen
        projects={projects}
        role="almacen"
        initialPicking={[
          {
            projectId: 'p1',
            material: 'herrajes',
            status: 'despachado',
          },
        ]}
      />,
    );
    expect(
      screen.getByTestId('purch-status-p1-herrajes').textContent,
    ).toContain('Despachado');
  });

  it('clicking dashboard button calls onOpenDashboard', () => {
    const onOpenDashboard = vi.fn();
    render(
      <PurchasingScreen
        projects={projects}
        role="almacen"
        onOpenDashboard={onOpenDashboard}
      />,
    );
    const dashBtn = screen.getByTestId('purch-goto-dashboard');
    fireEvent.click(dashBtn);
    expect(onOpenDashboard).toHaveBeenCalledTimes(1);
  });
});

describe('obras con liberación canónica (#1895)', () => {
  afterEach(cleanup);

  const line = (kind: PickingMaterial, materialId: string, quantity: number) => ({ kind, materialId, quantity });
  const obra = (over: Partial<CanonicalDispatch> = {}): ActiveProjectMaterial => ({
    projectId: 'c1',
    projectName: 'Cocina García',
    // Never shown: the picking list of a canonical obra is the frozen one.
    hardware: [hardwareRow('mutable', 'MUTABLE', 'Mutable hardware', 999)],
    cutRows: [],
    dispatch: {
      stage: 'pending', releaseId: 'P1', releaseNumber: 3, designRevisionNumber: 2, unrecorded: false,
      lists: [
        { material: 'herrajes', status: 'despachado', lines: [line('herrajes', 'h', 4)] },
        { material: 'tableros', status: 'pendiente', lines: [line('tableros', 'mdf', 7), line('tableros', 'roble', 2)] },
      ],
      ...over,
    },
  });
  const stock = [
    { kind: 'tableros' as const, materialId: 'mdf', quantity: 12, minStock: 0 },
    { kind: 'tableros' as const, materialId: 'roble', quantity: 1, minStock: 0 },
  ];
  const show = (project: ActiveProjectMaterial, props: Partial<PurchasingScreenProps> = {}) => render(
    <PurchasingScreen role="almacen" projects={[project]} stock={stock} stockLabels={{ 'tableros:mdf': 'MDF blanco' }} {...props} />,
  );
  const tab = (name: RegExp) => fireEvent.click(screen.getByRole('tab', { name }));

  it('muestra lo congelado, el faltante y sólo las listas que lleva', () => {
    show(obra());
    expect(screen.queryByText('Mutable hardware')).toBeNull();
    tab(/Tableros/);
    const card = screen.getByTestId('purch-project-c1');
    expect(card.textContent).toContain('Liberación #3 · Diseño R2');
    expect(card.textContent).toContain('Liberada · falta despachar');
    expect(card.textContent).toContain('MDF blanco');
    expect(card.textContent).toContain('7 planchas');
    expect(screen.getByTestId('purch-stock-chip-tableros-roble').textContent).toBe('stock 1 · falta 1');
    expect(screen.queryByText('Sin tableros por despachar')).toBeNull();
    tab(/Cintillas/);
    expect(screen.queryByTestId('purch-project-c1')).toBeNull();
    expect(screen.getByText('Sin cintillas por despachar')).toBeTruthy();
  });

  it('despacha la liberación exacta y sólo espera la confirmación', async () => {
    let answer: (reason?: string) => void = () => {};
    const onPickCanonical = vi.fn(() => new Promise<string | undefined>((resolve) => { answer = resolve; }));
    show(obra(), { onPickCanonical });
    tab(/Tableros/);
    const button = screen.getByTestId('purch-mark-c1-tableros');
    expect(button.className).toContain('btn--primary');
    fireEvent.click(button);
    fireEvent.click(button);
    expect(onPickCanonical).toHaveBeenCalledExactlyOnceWith({
      projectId: 'c1', material: 'tableros', status: 'despachado', productionReleaseId: 'P1',
    });
    expect(button.textContent).toContain('Registrando…');
    expect(screen.getByTestId('purch-status-c1-tableros').textContent).toContain('falta despachar');
    await act(async () => answer('stock insuficiente: faltan 1'));
    expect(screen.getByRole('alert').textContent).toContain('stock insuficiente: faltan 1');
    expect(button).toHaveProperty('disabled', false);
  });

  it('desmarcar no nombra la liberación', async () => {
    const onPickCanonical = vi.fn(async () => undefined);
    show(obra(), { onPickCanonical, planningUnits: { 'herrajes:h': 'piece' } });
    expect(screen.getByTestId('purch-project-c1').textContent).toContain('4 piezas');
    await act(async () => { fireEvent.click(screen.getByTestId('purch-unmark-c1-herrajes')); });
    expect(onPickCanonical).toHaveBeenCalledExactlyOnceWith({ projectId: 'c1', material: 'herrajes', status: 'pendiente' });
  });

  it('una obra completa sale de la cola y queda a mano para corregir', () => {
    const done = [{ material: 'tableros' as const, status: 'despachado' as const, lines: [line('tableros', 'mdf', 7)] }];
    show(obra({ stage: 'complete', lists: done }), { onPickCanonical: vi.fn() });
    expect(screen.getByText('0 proyectos activos')).toBeTruthy();
    tab(/Tableros/);
    expect(screen.getByText('Sin tableros por despachar')).toBeTruthy();
    const section = screen.getByTestId('purch-complete-tableros');
    expect(section.textContent).toContain('Despacho completo (1)');
    expect(section).toHaveProperty('open', false);
    expect(within(section).getByTestId('purch-unmark-c1-tableros')).toBeTruthy();
  });

  it('explica las obras sin despacho registrado y las listas de otra planificación', () => {
    show(obra({ unrecorded: true }));
    tab(/Tableros/);
    expect(screen.getByTestId('purch-status-c1-tableros').textContent).toContain('Liberada sin despacho registrado');
    expect(screen.getByText(/compensalo con un ajuste/)).toBeTruthy();
    cleanup();
    show(obra({ stage: 'superseded', lists: [{ material: 'herrajes', status: 'despachado', lines: [] }] }), { onPickCanonical: vi.fn() });
    expect(screen.getByText(/planificación anterior a la Liberación #3/)).toBeTruthy();
    expect(screen.getByTestId('purch-unmark-c1-herrajes')).toBeTruthy();
  });

  it('gerencia de producción sólo consulta y una lectura fallida se dice', () => {
    show(obra(), { role: 'gerente_produccion', onPickCanonical: vi.fn(), pickingUnavailable: true });
    expect(screen.getByTestId('purch-status-c1-herrajes')).toBeTruthy();
    expect(screen.queryByTestId('purch-unmark-c1-herrajes')).toBeNull();
    expect(screen.getByTestId('purch-picking-unavailable')).toBeTruthy();
  });
});


describe('Almacén S10 (#1165)', () => {
  afterEach(cleanup);

  it('P0: «sin registro» distingue material no trackeado de agotado', () => {
    render(<PurchasingScreen projects={projects} role="almacen" />);
    // Sin stock prop: los chips muestran «sin registro» (no «sin stock»).
    expect(screen.getAllByText('sin registro').length).toBeGreaterThan(0);
    expect(screen.queryByText('sin stock')).toBeNull();
  });

  it('P1: las cards de picking muestran progreso N/M', () => {
    render(<PurchasingScreen projects={projects} role="almacen" />);
    const progress = screen.getAllByTestId(/purch-pick-progress-/);
    expect(progress.length).toBeGreaterThan(0);
    expect(progress[0]!.textContent).toMatch(/\d+\/\d+ surtidas/);
  });

  it('P1: «Material completo» es la primaria de la card (jerarquía invertida)', () => {
    render(
      <PurchasingScreen
        projects={projects}
        role="almacen"
        onReleaseMaterials={vi.fn()}
      />,
    );
    const release = screen.getAllByTestId(/purch-release-/)[0]!;
    expect(release.className).toContain('btn--primary');
  });

  it('P1: las líneas de picking tienen checkbox accesible', () => {
    render(<PurchasingScreen projects={projects} role="almacen" />);
    const lines = screen.getAllByTestId(/purch-pick-line-/);
    expect(lines.length).toBeGreaterThan(0);
    const input = lines[0]!.querySelector('input[type="checkbox"]');
    expect(input).not.toBeNull();
  });

  it('P0 #1173: el deep link enfoca el picking y el resaltado expira solo', () => {
    vi.useFakeTimers();
    try {
      sessionStorage.setItem('warehouse_picking_focus', 'p2');
      render(<PurchasingScreen projects={projects} role="almacen" />);
      // El handoff se consume (una sola vez) y el card de p2 queda resaltado.
      expect(sessionStorage.getItem('warehouse_picking_focus')).toBeNull();
      const p2Card = screen.getByTestId('purch-project-p2');
      expect(p2Card.className).toContain('purch-card--focus');
      // B1 review: el resaltado NO queda pegado — expira a los 2.4s aunque el
      // efecto del handoff se re-ejecute al consumirse.
      act(() => {
        vi.advanceTimersByTime(2500);
      });
      expect(screen.getByTestId('purch-project-p2').className).not.toContain(
        'purch-card--focus',
      );
      // El resto de los cards nunca llevan el resaltado.
      expect(screen.getByTestId('purch-project-p1').className).not.toContain(
        'purch-card--focus',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('P0 #1173: handoff de obra desconocida es un no-op honesto', () => {
    sessionStorage.setItem('warehouse_picking_focus', 'p-desconocida');
    render(<PurchasingScreen projects={projects} role="almacen" />);
    // La key se limpia igualmente y ningún card queda resaltado.
    expect(sessionStorage.getItem('warehouse_picking_focus')).toBeNull();
    expect(document.querySelectorAll('.purch-card--focus').length).toBe(0);
  });
});
