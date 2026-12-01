/** @vitest-environment jsdom */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { PlanSceneInput } from '@granete/domain';
import { PlanSheet } from './PlanSheet';
import { formatPlanMm } from './planSheetFormat';
import { approximateScale, fitViewport, zoomViewport } from './planSheetViewport';

// #1667 PS-4 — <PlanSheet> over the golden scenes of PS-1
// (contracts/fixtures/planScene.contract.json). UX brief: issue #1667.

const fixture = JSON.parse(
  readFileSync(resolve(__dirname, '../../../../contracts/fixtures/planScene.contract.json'), 'utf-8'),
) as { valid: { name: string; scene: PlanSceneInput }[] };
const scene = (name: string): PlanSceneInput => fixture.valid.find((tc) => tc.name === name)!.scene;
const lineal = scene('lineal');
const U = scene('U');
const LI = fixture.valid[3]!.scene;

afterEach(cleanup);

describe('<PlanSheet> estados (#1667)', () => {
  it('cargando, error con reintento, sin conexión e inconsistente son distintos', () => {
    const { rerender } = render(<PlanSheet state={{ status: 'loading' }} variant="production" />);
    expect(screen.getByTestId('plan-sheet-loading').textContent).toContain('Cargando plano…');

    const onRetry = vi.fn();
    rerender(<PlanSheet state={{ status: 'error', onRetry }} variant="production" />);
    expect(screen.getByRole('alert').textContent).toContain('No pudimos cargar el plano.');
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(onRetry).toHaveBeenCalledOnce();

    rerender(<PlanSheet state={{ status: 'error', offline: true }} variant="production" />);
    expect(screen.getByRole('alert').textContent).toContain('Sin conexión');

    rerender(<PlanSheet state={{ status: 'inconsistent', issues: ['DUPLICATE_ID', 'OPENING_OUT_OF_WALL'] }} variant="production" />);
    const blocked = screen.getByTestId('plan-sheet-inconsistent');
    expect(blocked.textContent).toContain('El plano guardado tiene datos inconsistentes.');
    expect(within(blocked).getAllByRole('listitem')).toHaveLength(2);
  });

  it('un borrador en un momento técnico se bloquea sin dibujar', () => {
    render(<PlanSheet state={{ status: 'ready', scene: lineal }} variant="production" />);
    expect(screen.getByTestId('plan-sheet-draft-blocked').textContent).toContain('Este plano es un borrador.');
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('vacío: sin muros ni muebles', () => {
    const empty: PlanSceneInput = { ...lineal, roomGeometry: { spaces: [{ spaceId: 's', name: 'Cocina', walls: [], openings: [], utilities: [] }] }, furniture: [] };
    render(<PlanSheet state={{ status: 'ready', scene: empty }} variant="sales" />);
    expect(screen.getByTestId('plan-sheet-empty').textContent).toContain('Dibujá los muros en Proyectar');
  });

  it('desactualizado y sin conexión se muestran sobre el plano', () => {
    render(<PlanSheet state={{ status: 'ready', scene: U, stale: true, offline: true }} variant="production" pinnedLabel="Revisión 5" />);
    expect(screen.getByTestId('plan-sheet-stale').textContent).toBe('Hay una revisión más nueva del diseño. Este plano es de la revisión 5.');
    expect(screen.getByTestId('plan-sheet-offline').textContent).toContain('Sin conexión');
    expect(screen.getByTestId('plan-sheet-svg')).toBeTruthy();
  });
});

describe('<PlanSheet> dibujo y capas (#1667)', () => {
  it('venta: borrador marcado, nombres de muebles, sólo cotas totales, sin servicios', () => {
    render(<PlanSheet state={{ status: 'ready', scene: lineal }} variant="sales" />);
    expect(screen.getByTestId('plan-badge').textContent).toContain('Borrador');
    expect(screen.getByTestId('plan-sheet-svg').getAttribute('aria-label')).toBe('Plano de Cocina: 1 muro, 4 muebles, borrador');
    expect(screen.getByTestId('plan-footprint-5c000000-0000-4000-8000-000000000002').textContent).toContain('Bajo tarja');
    expect(screen.getByTestId('plan-chain-wall-a-total')).toBeTruthy();
    expect(screen.queryByTestId('plan-chain-wall-a-base')).toBeNull();
    expect(screen.queryByTestId('plan-utility-util-a1')).toBeNull();
    expect(screen.getByTestId('plan-opening-open-a1').textContent).toContain('Ventana');
  });

  it('instalación con revisión fijada: códigos, cadenas por muro y puntos de servicio', () => {
    render(<PlanSheet state={{ status: 'ready', scene: U }} variant="installation" pinnedLabel="Liberación 2" />);
    expect(screen.getByTestId('plan-badge').textContent).toContain('Liberación 2');
    expect(screen.getByTestId('plan-footprint-5c000000-0000-4000-8000-000000000002').textContent).toContain('BAJ-800');
    expect(screen.getByTestId('plan-chain-wall-b-base')).toBeTruthy();
    expect(screen.getByTestId('plan-utility-util-b1').textContent).toContain('AC');
    expect(screen.getByTestId('plan-wall-wall-c')).toBeTruthy();
  });

  it('varios ambientes: pestañas semánticas que cambian el plano', () => {
    render(<PlanSheet state={{ status: 'ready', scene: LI }} variant="engineering" pinnedLabel="Revisión 3" />);
    const tabs = within(screen.getByRole('tablist', { name: 'Ambientes del plano' })).getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual([expect.stringContaining('Cocina'), expect.stringContaining('Lavado')]);
    fireEvent.click(tabs[1]!);
    expect(screen.getByTestId('plan-sheet-svg').getAttribute('aria-label')).toContain('Plano de Lavado');
    expect(screen.getByTestId('plan-wall-wall-l1')).toBeTruthy();
  });

  it('la tabla de cotas es la alternativa accesible y suma el largo de cada muro', () => {
    render(<PlanSheet state={{ status: 'ready', scene: U }} variant="engineering" pinnedLabel="Revisión 5" />);
    const table = screen.getByTestId('plan-sheet-table');
    expect(table.tagName).toBe('DETAILS');
    const wallRow = screen.getByTestId('plan-sheet-row-wall-wall-a');
    expect(wallRow.textContent).toContain(formatPlanMm(3200));
    expect(wallRow.textContent).toContain('Muebles de piso');
    expect(within(table).getAllByRole('columnheader').map((h) => h.getAttribute('scope'))).toContain('col');
  });
});

describe('<PlanSheet> selección y vista (#1667)', () => {
  const id = '5c000000-0000-4000-8000-000000000001';

  it('clic en el mueble o en su fila selecciona por furnitureInstanceId; Esc la quita', () => {
    const onSelect = vi.fn();
    const { rerender } = render(<PlanSheet state={{ status: 'ready', scene: U }} variant="production" pinnedLabel="Revisión 5" onSelect={onSelect} />);
    fireEvent.click(screen.getByTestId(`plan-footprint-${id}`));
    expect(onSelect).toHaveBeenLastCalledWith(id);
    fireEvent.click(within(screen.getByTestId(`plan-sheet-row-${id}`)).getByRole('button'));
    expect(onSelect).toHaveBeenLastCalledWith(id);

    rerender(<PlanSheet state={{ status: 'ready', scene: U }} variant="production" pinnedLabel="Revisión 5" onSelect={onSelect} selectedId={id} highlight={[id]} />);
    expect(screen.getByTestId(`plan-footprint-${id}`).getAttribute('data-selected')).toBe('true');
    expect(screen.getByTestId(`plan-footprint-${id}`).getAttribute('class')).toContain('plan-sheet__footprint--highlighted');
    expect(within(screen.getByTestId(`plan-sheet-row-${id}`)).getByRole('button').getAttribute('aria-pressed')).toBe('true');
    fireEvent.keyDown(screen.getByTestId('plan-sheet-canvas'), { key: 'Escape' });
    expect(onSelect).toHaveBeenLastCalledWith(null);
  });

  it('acercar, alejar y ajustar cambian el encuadre (botones y teclado)', () => {
    render(<PlanSheet state={{ status: 'ready', scene: U }} variant="production" pinnedLabel="Revisión 5" />);
    const width = (): number => Number(screen.getByTestId('plan-sheet-svg').getAttribute('data-viewbox-width'));
    const initial = width();
    fireEvent.click(screen.getByRole('button', { name: 'Acercar' }));
    expect(width()).toBeLessThan(initial);
    fireEvent.keyDown(screen.getByTestId('plan-sheet-canvas'), { key: '-' });
    fireEvent.keyDown(screen.getByTestId('plan-sheet-canvas'), { key: '-' });
    expect(width()).toBeGreaterThan(initial);
    fireEvent.click(screen.getByRole('button', { name: 'Ajustar el plano a la vista' }));
    expect(width()).toBe(initial);
    expect(screen.getByRole('button', { name: 'Alejar' })).toBeTruthy();
  });
});

describe('formato y vista (#1667)', () => {
  it('milímetros con espacio fino y — para un valor ausente', () => {
    expect(formatPlanMm(3200)).toBe('3 200 mm');
    expect(formatPlanMm(null)).toBe('—');
  });

  it('el encuadre de ajuste contiene el plano y el zoom respeta los límites', () => {
    const view = fitViewport({ minX: 0, minY: 0, maxX: 3200, maxY: 2600 }, 1.6);
    expect(view.widthMm).toBeGreaterThanOrEqual(3200);
    expect(zoomViewport(view, 1000).widthMm).toBe(400);
    expect(approximateScale(view, 800)).toBeGreaterThan(0);
    expect(approximateScale(view, 0)).toBeNull();
  });
});

describe('<PlanSheet> frentes y zoclo (#1671)', () => {
  const lineal = scene('lineal');
  const pinned: PlanSceneInput = { ...lineal, isDraft: false, designRevisionId: '5b000000-0000-4000-8000-000000000009' };
  const fi = (n: number): string => `5c000000-0000-4000-8000-00000000000${n}`;

  it('dibuja cada frente tal como lo manda el servidor (puertas izq/der, cajonera, abatible)', () => {
    const { container } = render(<PlanSheet state={{ status: 'ready', scene: pinned }} variant="engineering" pinnedLabel="Revisión 3" />);
    const kinds = (n: number): string[] =>
      [...container.querySelectorAll(`[data-testid="plan-fronts-${fi(n)}"] [data-front-kind]`)].map((el) => el.getAttribute('data-front-kind')!);
    expect(kinds(1)).toEqual(['door_left']);
    // Three stacked drawers share one plan symbol.
    expect(kinds(2)).toEqual(['drawer']);
    expect(kinds(3)).toEqual(['door_right']);
    expect(kinds(4)).toEqual(['flap']);
  });

  it('la bisagra izquierda (vista de frente) gira sobre el canto +X del mueble', () => {
    const { container } = render(<PlanSheet state={{ status: 'ready', scene: pinned }} variant="engineering" pinnedLabel="Revisión 3" />);
    const corners = (n: number): number[] => {
      const box = container.querySelector(`[data-testid="plan-footprint-${fi(n)}"] .plan-sheet__footprint-box`)!;
      return box.getAttribute('points')!.split(' ').map((p) => Number(p.split(',')[0]));
    };
    const leafX = (n: number): number =>
      Number(container.querySelector(`[data-testid="plan-fronts-${fi(n)}"] .plan-sheet__front-leaf`)!.getAttribute('x1'));
    // On wall A (yaw 0) +X is the box's right side in plan.
    expect(leafX(1)).toBeCloseTo(Math.min(...corners(1)) + 598, 3);
    expect(leafX(3)).toBeCloseTo(Math.min(...corners(3)) + 2, 3);
  });

  it('el zoclo se dibuja en Ingeniería y no en Venta (simbología simple)', () => {
    const { container, unmount } = render(<PlanSheet state={{ status: 'ready', scene: pinned }} variant="engineering" pinnedLabel="Revisión 3" />);
    expect(container.querySelectorAll('.plan-sheet__plinth')).toHaveLength(3); // the three floor units, never the wall cabinet
    unmount();
    const sales = render(<PlanSheet state={{ status: 'ready', scene: lineal }} variant="sales" />);
    expect(sales.container.querySelectorAll('.plan-sheet__plinth')).toHaveLength(0);
    expect(sales.container.querySelectorAll('[data-front-kind]').length).toBeGreaterThan(0);
  });

  it('la tabla nombra los frentes y el zoclo; sin frentes no inventa ninguno', () => {
    render(<PlanSheet state={{ status: 'ready', scene: pinned }} variant="engineering" pinnedLabel="Revisión 3" />);
    const row = screen.getByTestId(`plan-sheet-row-${fi(2)}`);
    expect(within(row).getByText('3 cajones')).toBeTruthy();
    expect(within(row).getByText(formatPlanMm(100))).toBeTruthy();
    cleanup();
    render(<PlanSheet state={{ status: 'ready', scene: scene('U') }} variant="engineering" pinnedLabel="Revisión 5" />);
    expect(screen.getAllByText('Sin frentes').length).toBeGreaterThan(0);
    expect(document.querySelectorAll('[data-front-kind]')).toHaveLength(0);
  });
});

describe('<PlanSheet> vistas de esquina e isla (#1672)', () => {
  const pin = (s: PlanSceneInput): PlanSceneInput => ({ ...s, isDraft: false, designRevisionId: '5b000000-0000-4000-8000-000000000009' });
  const fi = (n: number): string => `5c000000-0000-4000-8000-00000000000${n}`;

  it('L: una pestaña por esquina, con el muro del fondo de frente y el esquinero de costado', () => {
    render(<PlanSheet state={{ status: 'ready', scene: pin(scene('L')) }} variant="engineering" pinnedLabel="Revisión 3" />);
    const views = screen.getByTestId('plan-sheet-views');
    expect(within(views).getAllByRole('tab').map((t) => t.textContent)).toEqual(['Muro wall-a', 'Muro wall-b', 'Esquina wall-a → wall-b']);
    fireEvent.click(within(views).getByRole('tab', { name: /Esquina wall-a → wall-b/ }));
    const figure = screen.getByTestId('plan-side-corner:wall-a:wall-b');
    expect(within(figure).getByRole('img').getAttribute('aria-label')).toContain('2 muebles');
    expect(figure.querySelector(`[data-testid="plan-side-unit-corner:wall-a:wall-b-${fi(3)}"]`)!.getAttribute('data-facing')).toBe('front');
    expect(figure.querySelector(`[data-testid="plan-side-unit-corner:wall-a:wall-b-${fi(2)}"]`)!.getAttribute('data-facing')).toBe('side');
    // L has no free units: no island tab, no axis markers.
    expect(document.querySelectorAll('.plan-sheet__axis')).toHaveLength(0);
  });

  it('L con isla: ejes A/B/C/D en la planta y las cuatro vistas de la isla', () => {
    render(<PlanSheet state={{ status: 'ready', scene: LI }} variant="engineering" pinnedLabel="Revisión 3" />);
    for (const axis of ['A', 'B', 'C', 'D']) {
      expect(screen.getByTestId(`plan-axis-${fi(3)}-${axis}`)).toBeTruthy();
    }
    fireEvent.click(within(screen.getByTestId('plan-sheet-views')).getByRole('tab', { name: /Isla/ }));
    const titles = [...document.querySelectorAll('.plan-side__title')].map((el) => el.textContent);
    expect(titles).toEqual(['Vista A', 'Vista B', 'Vista C', 'Vista D']);
    expect(screen.getByTestId(`plan-side-island:${fi(3)}:C`).querySelector('[data-facing]')!.getAttribute('data-facing')).toBe('back');
  });

  it('la elevación dibuja los frentes del servidor: la bisagra izquierda converge a la izquierda del observador', () => {
    const base = pin(scene('L'));
    const withDoor: PlanSceneInput = {
      ...base,
      furniture: base.furniture.map((f) =>
        f.furnitureInstanceId === fi(3) ? { ...f, fronts: [{ frontId: 'd1', kind: 'door_left' as const, fromMm: 2, toMm: 398, bottomMm: 2, topMm: 718 }] } : f,
      ),
    };
    render(<PlanSheet state={{ status: 'ready', scene: withDoor }} variant="production" pinnedLabel="Liberación 2" />);
    fireEvent.click(within(screen.getByTestId('plan-sheet-views')).getByRole('tab', { name: /Esquina/ }));
    const leaf = screen.getByTestId('plan-side-corner:wall-a:wall-b').querySelector('[data-front-kind="door_left"]')!;
    const points = leaf.querySelector('.plan-side__front-swing')!.getAttribute('points')!.split(' ').map((p) => Number(p.split(',')[0]));
    // Leaf at x 402..798: the free corners on 798, the apex (hinge) on 402.
    expect(points).toEqual([798, 402, 798]);
  });
});

describe('<PlanSheet> exportar PDF (#1673)', () => {
  const pinnedU: PlanSceneInput = { ...scene('U'), isDraft: false, designRevisionId: '5b000000-0000-4000-8000-000000000009' };

  it('sin acción del host no hay botón; con acción, exporta la escena exacta y muestra «Generando PDF…»', async () => {
    const { unmount } = render(<PlanSheet state={{ status: 'ready', scene: pinnedU }} variant="production" pinnedLabel="Liberación 2" />);
    expect(screen.queryByTestId('plan-sheet-export-pdf')).toBeNull();
    unmount();
    let resolveExport: () => void = () => undefined;
    const onExportPdf = vi.fn(() => new Promise<void>((r) => (resolveExport = r)));
    render(<PlanSheet state={{ status: 'ready', scene: pinnedU }} variant="production" pinnedLabel="Liberación 2" onExportPdf={onExportPdf} />);
    const button = screen.getByTestId('plan-sheet-export-pdf');
    expect(button.textContent).toBe('Descargar PDF');
    fireEvent.click(button);
    expect(onExportPdf).toHaveBeenCalledWith(pinnedU);
    expect(button.textContent).toBe('Generando PDF…');
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button);
    expect(onExportPdf).toHaveBeenCalledTimes(1); // no double export while busy
    resolveExport();
    await vi.waitFor(() => expect(button.textContent).toBe('Descargar PDF'));
  });

  it('un plano vacío no ofrece PDF', () => {
    const empty: PlanSceneInput = { ...pinnedU, roomGeometry: { spaces: [] }, furniture: [] };
    render(<PlanSheet state={{ status: 'ready', scene: empty }} variant="production" onExportPdf={() => undefined} />);
    expect(screen.queryByTestId('plan-sheet-export-pdf')).toBeNull();
  });
});

describe('<PlanSheet> elevación de muro en «Vistas» (#1673)', () => {
  it('la primera pestaña es el primer muro, con sus vanos y sus frentes', () => {
    render(<PlanSheet state={{ status: 'ready', scene: scene('lineal') }} variant="sales" />);
    const figure = screen.getByTestId('plan-side-wall:wall-a');
    expect(figure.querySelector('[data-testid="plan-side-opening-open-a1"]')).toBeTruthy();
    expect(figure.querySelectorAll('[data-front-kind]').length).toBeGreaterThan(0);
  });
});
