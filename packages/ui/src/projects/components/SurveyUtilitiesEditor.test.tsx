/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { PlanSceneInput, ProjectKitchenLayout, SiteSurvey } from '@granete/domain';
import { SiteSurveyPanel } from './SiteSurveyPanel';
import { proyectarUtilityWalls, sketchupUtilityWalls } from './surveyUtilityWalls';

// #1675 PS-12 — utilities positioned on plan walls in Relevamiento: wall
// options from Proyectar and from the released SketchUp walls, add / edit /
// remove through the survey upsert (full element list, notes kept).

afterEach(() => cleanup());

const layout = {
  walls: [],
  placements: [],
  spaces: [
    { id: 'space-cocina', name: 'Cocina', walls: [{ id: 'wall-a', lengthMm: 3000, angleDeg: 0 }, { id: 'wall-b', name: 'Muro ventana', lengthMm: 2400, angleDeg: 90 }], placements: [] },
  ],
} as unknown as ProjectKitchenLayout;

const sketchupScene = {
  isDraft: false,
  designRevisionId: 'rev-1',
  roomGeometry: {
    provenance: { source: 'sketchup', measureIntent: 'field' },
    spaces: [{ spaceId: 'sp-su', name: 'Ambiente', walls: [{ wallId: 'su-w1', start: [0, 0], end: [3600, 0], thicknessMm: 150, heightMm: 2600, faceSide: 'left' }], openings: [], utilities: [] }],
  },
  furniture: [],
} as unknown as PlanSceneInput;

const survey: SiteSurvey = {
  id: 'svy-1',
  projectId: 'p1',
  revision: 1,
  createdAt: '2026-11-01T10:00:00Z',
  spaces: [
    {
      id: 'spc-1',
      name: 'Cocina',
      intent: 'field',
      elements: [
        { id: 'elm-win', kind: 'opening', label: 'Ventana', widthMm: 1200 },
        {
          id: 'elm-agua',
          kind: 'utility',
          label: 'Agua fría tarja',
          placement: { utilityKind: 'water_cold', wallSource: 'proyectar', planSpaceId: 'space-cocina', planWallId: 'wall-a', offsetMm: 1200, mountHeightMm: 450 },
        },
      ],
      plumbNote: 'Pared fuera de plomo 8 mm',
      photoIds: [],
    },
  ],
};

describe('opciones de muro para servicios (#1675)', () => {
  it('muros de Proyectar (con nombre o numerados) y de SketchUp; un plano sin SketchUp no aporta muros', () => {
    expect(proyectarUtilityWalls(layout).map((w) => [w.key, w.label, w.lengthMm])).toEqual([
      ['proyectar|space-cocina|wall-a', 'Muro 1', 3000],
      ['proyectar|space-cocina|wall-b', 'Muro ventana', 2400],
    ]);
    expect(proyectarUtilityWalls({ walls: [{ id: 'w1', lengthMm: 2000, angleDeg: 0 }], placements: [] } as unknown as ProjectKitchenLayout)[0]!.key).toBe(
      'proyectar|space-main|w1',
    );
    expect(sketchupUtilityWalls(sketchupScene).map((w) => [w.key, w.lengthMm])).toEqual([['sketchup|sp-su|su-w1', 3600]]);
    const proyectarScene = { ...sketchupScene, roomGeometry: { ...sketchupScene.roomGeometry, provenance: { source: 'proyectar', measureIntent: 'preliminary' } } } as PlanSceneInput;
    expect(sketchupUtilityWalls(proyectarScene)).toEqual([]);
    expect(sketchupUtilityWalls(null)).toEqual([]);
  });
});

describe('<SiteSurveyPanel> servicios en muros (#1675)', () => {
  const walls = [...proyectarUtilityWalls(layout), ...sketchupUtilityWalls(sketchupScene)];

  function renderPanel(onUpsertSpace = vi.fn(), canCapture = true) {
    render(<SiteSurveyPanel projectId="p1" survey={survey} handlers={{ onUpsertSpace }} canCapture={canCapture} utilityWalls={walls} />);
    return { onUpsertSpace, box: screen.getByTestId('survey-utilities-spc-1') };
  }

  it('lista el servicio ubicado con su muro y no lo repite en la lista general', () => {
    const { box } = renderPanel();
    expect(within(box).getByTestId('survey-utilities-spc-1-row-elm-agua').textContent).toContain('Agua fría tarja · Muro 1 (Cocina) · a 1,200 mm · altura 450 mm');
    const generic = document.querySelector('.site-survey__elements')!.textContent;
    expect(generic).toContain('Ventana');
    expect(generic).not.toContain('Agua fría tarja');
  });

  it('agrega un servicio en un muro de SketchUp guardando la lista completa y las notas', () => {
    const { box, onUpsertSpace } = renderPanel();
    fireEvent.click(within(box).getByTestId('survey-utilities-spc-1-add'));
    fireEvent.change(within(box).getByTestId('survey-utilities-spc-1-kind'), { target: { value: 'drain' } });
    fireEvent.change(within(box).getByTestId('survey-utilities-spc-1-label'), { target: { value: 'Desagüe lavavajillas' } });
    fireEvent.change(within(box).getByTestId('survey-utilities-spc-1-wall'), { target: { value: 'sketchup|sp-su|su-w1' } });
    fireEvent.change(within(box).getByTestId('survey-utilities-spc-1-offset'), { target: { value: '2000' } });
    fireEvent.change(within(box).getByTestId('survey-utilities-spc-1-height'), { target: { value: '350' } });
    fireEvent.click(within(box).getByTestId('survey-utilities-spc-1-save'));
    expect(onUpsertSpace).toHaveBeenCalledTimes(1);
    const [projectId, input] = onUpsertSpace.mock.calls[0]!;
    expect(projectId).toBe('p1');
    expect(input).toMatchObject({ id: 'spc-1', name: 'Cocina', plumbNote: 'Pared fuera de plomo 8 mm' });
    expect(input.elements.map((el: { id?: string; label: string }) => el.id ?? el.label)).toEqual(['elm-win', 'elm-agua', 'Desagüe lavavajillas']);
    expect(input.elements[2]).toEqual({
      kind: 'utility',
      label: 'Desagüe lavavajillas',
      placement: { utilityKind: 'drain', wallSource: 'sketchup', planSpaceId: 'sp-su', planWallId: 'su-w1', offsetMm: 2000, mountHeightMm: 350 },
    });
  });

  it('valida antes de guardar: etiqueta, distancia dentro del muro y altura', () => {
    const { box, onUpsertSpace } = renderPanel();
    fireEvent.click(within(box).getByTestId('survey-utilities-spc-1-add'));
    fireEvent.click(within(box).getByTestId('survey-utilities-spc-1-save'));
    expect(within(box).getByTestId('survey-utilities-spc-1-error').textContent).toContain('etiqueta');
    fireEvent.change(within(box).getByTestId('survey-utilities-spc-1-label'), { target: { value: 'Luz' } });
    fireEvent.change(within(box).getByTestId('survey-utilities-spc-1-offset'), { target: { value: '3500' } });
    fireEvent.change(within(box).getByTestId('survey-utilities-spc-1-height'), { target: { value: '1100' } });
    fireEvent.click(within(box).getByTestId('survey-utilities-spc-1-save'));
    expect(within(box).getByTestId('survey-utilities-spc-1-error').textContent).toContain('supera el largo del muro (3,000 mm)');
    expect(onUpsertSpace).not.toHaveBeenCalled();
  });

  it('edita y quita un servicio', () => {
    const { box, onUpsertSpace } = renderPanel();
    fireEvent.click(within(box).getByRole('button', { name: 'Editar Agua fría tarja' }));
    fireEvent.change(within(box).getByTestId('survey-utilities-spc-1-height'), { target: { value: '500' } });
    fireEvent.click(within(box).getByTestId('survey-utilities-spc-1-save'));
    expect(onUpsertSpace.mock.calls[0]![1].elements[1]).toMatchObject({ id: 'elm-agua', placement: { mountHeightMm: 500, planWallId: 'wall-a' } });
    fireEvent.click(within(box).getByRole('button', { name: 'Quitar Agua fría tarja' }));
    expect(onUpsertSpace.mock.calls[1]![1].elements.map((el: { id: string }) => el.id)).toEqual(['elm-win']);
  });

  it('sin permiso de captura no hay acciones; sin muros explica cómo conseguirlos', () => {
    renderPanel(vi.fn(), false);
    expect(screen.queryByTestId('survey-utilities-spc-1-add')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Quitar Agua fría tarja' })).toBeNull();
    cleanup();
    render(<SiteSurveyPanel projectId="p1" survey={survey} handlers={{ onUpsertSpace: vi.fn() }} canCapture utilityWalls={[]} />);
    expect(screen.getByTestId('survey-utilities-spc-1-no-walls').textContent).toContain('dibujalos en Proyectar o publicalos desde SketchUp');
    expect((screen.getByTestId('survey-utilities-spc-1-add') as HTMLButtonElement).disabled).toBe(true);
  });
});
