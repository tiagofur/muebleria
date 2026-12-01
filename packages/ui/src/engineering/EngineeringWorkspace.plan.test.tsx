/**
 * @vitest-environment jsdom
 *
 * #1668 PS-5 — the «Plano» tab of the Engineering workspace: the plan of the
 * pinned release's exact design revision with the engineering layers, never
 * labeled as a provisional live view.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { PlanSceneInput, Project } from '@granete/domain';
import type { ProductionOrderReadiness } from '../production/productionOrderModel';
import { EngineeringWorkspace } from './EngineeringWorkspace';

afterEach(cleanup);

const scene = JSON.parse(readFileSync(resolve(__dirname, '../../../../contracts/fixtures/planScene.contract.json'), 'utf-8'))
  .valid[2].scene as PlanSceneInput;

const baseProps = {
  project: { id: 'p1', name: 'Cocina', customerId: 'c1', status: 'draft', currency: 'MXN', createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-05T00:00:00.000Z', items: [] } as unknown as Project,
  modules: [],
  catalog: null,
  cutRows: [],
  labels: [],
  hardwareRows: [],
  readiness: {
    cutListOk: true, cutListError: null, cutRowCount: 0, moduleUnitCount: 0, moduleLineCount: 0, materialsResolved: true,
    hasKitchenLayout: false, hasPlacements: false, layoutCheckOk: true, optimizerGenerable: true, packGenerable: true,
    readyToCut: true, hasUnplacedItems: false,
  } satisfies ProductionOrderReadiness,
  onBack: () => undefined,
  releaseContext: { state: 'ready' as const, view: { releaseNumber: 3, designRevisionNumber: 5, quoteLabel: 'Q2', releasedAt: '2026-11-30T10:00:00Z' } },
};

describe('EngineeringWorkspace — pestaña Plano (#1668)', () => {
  it('dibuja el plano de la revisión fijada con las capas de ingeniería, sin aviso de vista provisional', () => {
    render(
      <EngineeringWorkspace
        {...baseProps}
        initialTab="plano"
        plan={{ state: { status: 'ready', scene }, releaseLabel: 'Liberación 3', revisionLabel: 'Revisión 5' }}
      />,
    );
    expect(screen.getByRole('tab', { name: /Plano/ }).getAttribute('aria-selected')).toBe('true');
    const sheet = screen.getByTestId('eng-plan-sheet');
    expect(sheet.getAttribute('data-variant')).toBe('engineering');
    expect(screen.getByTestId('plan-badge').textContent).toContain('Revisión 5');
    // Engineering layers: the utilities are drawn.
    expect(screen.getByTestId('plan-utility-util-b1')).toBeTruthy();
    expect(screen.queryByTestId('eng-live-view-notice')).toBeNull();
  });

  it('sin liberación fijada no dibuja un plano del proyecto vivo', () => {
    render(<EngineeringWorkspace {...baseProps} releaseContext={undefined} initialTab="plano" />);
    expect(screen.getByTestId('eng-plan-unpinned').textContent).toContain('revisión exacta de una liberación');
    expect(screen.queryByTestId('eng-plan-sheet')).toBeNull();
  });
});
