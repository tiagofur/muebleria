/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { PlanSceneInput, SiteSurvey, SurveySpace } from '@granete/domain';
import { SiteSurveyPanel } from './SiteSurveyPanel';
import { sketchupUtilityWalls } from './surveyUtilityWalls';

// #1676 PS-13 — field lengths of the released SketchUp walls in Relevamiento:
// saved by re-capturing the space's measures (the other measures are kept);
// the comparison with the design happens on the server, never here.

afterEach(() => cleanup());

const scene = {
  isDraft: false,
  designRevisionId: 'rev-1',
  roomGeometry: {
    provenance: { source: 'sketchup', measureIntent: 'approved' },
    spaces: [
      {
        spaceId: 'sp-su',
        name: 'Cocina',
        walls: [
          { wallId: 'su-w1', start: [0, 0], end: [3000, 0], thicknessMm: 150, heightMm: 2600, faceSide: 'left' },
          { wallId: 'su-w2', start: [3000, 0], end: [3000, 2400], thicknessMm: 150, heightMm: 2600, faceSide: 'left' },
        ],
        openings: [],
        utilities: [],
      },
    ],
  },
  furniture: [],
} as unknown as PlanSceneInput;

function surveyWith(space: Partial<SurveySpace>): SiteSurvey {
  return {
    id: 'svy-1',
    projectId: 'p1',
    revision: 1,
    createdAt: '2026-11-01T10:00:00Z',
    spaces: [{ id: 'spc-1', name: 'Cocina', intent: 'field', elements: [], photoIds: [], ...space }],
  };
}

function renderPanel(survey: SiteSurvey, onCaptureMeasures = vi.fn()) {
  render(
    <SiteSurveyPanel
      projectId="p1"
      survey={survey}
      canCapture
      utilityWalls={sketchupUtilityWalls(scene)}
      handlers={{ onCaptureMeasures, onUpsertSpace: vi.fn() }}
    />,
  );
  return onCaptureMeasures;
}

const tid = 'survey-wall-lengths-spc-1';

describe('SurveyWallLengthsEditor (#1676 PS-13)', () => {
  it('measures a SketchUp wall by re-capturing the space measures, keeping the others', () => {
    const onCapture = renderPanel(
      surveyWith({ intent: 'approved', measures: { widthMm: 3000, heightMm: 2400, depthMm: 600, notes: 'ok' } }),
    );
    expect(screen.getByTestId(`${tid}-reapprove`).textContent).toContain('aprobarlo de nuevo');
    fireEvent.click(screen.getByTestId(`${tid}-add`));
    const wall = screen.getByTestId(`${tid}-wall`) as HTMLSelectElement;
    expect([...wall.options].map((o) => o.textContent)).toEqual([
      'Cocina · Muro 1 (diseño 3,000 mm)',
      'Cocina · Muro 2 (diseño 2,400 mm)',
    ]);
    fireEvent.change(wall, { target: { value: 'sketchup|sp-su|su-w2' } });
    fireEvent.change(screen.getByTestId(`${tid}-length`), { target: { value: '2385' } });
    fireEvent.click(screen.getByTestId(`${tid}-save`));
    expect(onCapture).toHaveBeenCalledWith('p1', 'spc-1', {
      widthMm: 3000,
      heightMm: 2400,
      depthMm: 600,
      notes: 'ok',
      wallLengths: [{ wallSource: 'sketchup', planSpaceId: 'sp-su', planWallId: 'su-w2', lengthMm: 2385 }],
    });
  });

  it('rejects an empty length and offers only walls not measured yet', () => {
    const onCapture = renderPanel(
      surveyWith({
        measures: {
          widthMm: 3000,
          heightMm: 2400,
          wallLengths: [{ wallSource: 'sketchup', planSpaceId: 'sp-su', planWallId: 'su-w1', lengthMm: 2985 }],
        },
      }),
    );
    expect(screen.getByTestId(`${tid}-row-su-w1`).textContent).toContain('Muro 1 (Cocina) · medido 2,985 mm');
    fireEvent.click(screen.getByTestId(`${tid}-add`));
    const wall = screen.getByTestId(`${tid}-wall`) as HTMLSelectElement;
    expect([...wall.options].map((o) => o.value)).toEqual(['sketchup|sp-su|su-w2']);
    fireEvent.click(screen.getByTestId(`${tid}-save`));
    expect(screen.getByRole('alert').textContent).toContain('mayor a cero');
    expect(onCapture).not.toHaveBeenCalled();
  });

  it('removing the last length drops the key; a frozen space is read-only', () => {
    const measures = {
      widthMm: 3000,
      heightMm: 2400,
      wallLengths: [{ wallSource: 'sketchup' as const, planSpaceId: 'sp-su', planWallId: 'su-w1', lengthMm: 2985 }],
    };
    const onCapture = renderPanel(surveyWith({ measures }));
    fireEvent.click(screen.getByRole('button', { name: 'Quitar la medida de Muro 1 (Cocina)' }));
    expect(onCapture).toHaveBeenCalledWith('p1', 'spc-1', { widthMm: 3000, heightMm: 2400 });
    cleanup();

    renderPanel(surveyWith({ intent: 'fabrication', approvedAt: '2026-11-02T10:00:00Z', measures }));
    expect(screen.queryByTestId(`${tid}-add`)).toBeNull();
    expect(screen.queryByRole('button', { name: /Quitar la medida/ })).toBeNull();
  });

  it('asks for the space measures first and stays hidden without SketchUp walls', () => {
    renderPanel(surveyWith({ intent: 'preliminary' }));
    expect(screen.getByTestId(`${tid}-needs-measures`)).toBeTruthy();
    expect(screen.queryByTestId(`${tid}-add`)).toBeNull();
    cleanup();

    render(<SiteSurveyPanel projectId="p1" survey={surveyWith({})} canCapture utilityWalls={[]} handlers={{}} />);
    expect(screen.queryByTestId(tid)).toBeNull();
  });
});
