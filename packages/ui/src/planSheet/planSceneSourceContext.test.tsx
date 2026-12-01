/** @vitest-environment jsdom */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { PlanSceneInput } from '@granete/domain';
import { ConnectedPlanSheet, PlanSceneSourceProvider, type PlanSceneRequest } from './planSceneSourceContext';

// #1670 PS-7 — <ConnectedPlanSheet> asks the app's source; without one the
// plan is unavailable, never fetched or guessed by the UI.

const fixture = JSON.parse(readFileSync(resolve(__dirname, '../../../../contracts/fixtures/planScene.contract.json'), 'utf-8'));
const draft = fixture.valid[0].scene as PlanSceneInput;

afterEach(cleanup);

describe('ConnectedPlanSheet (#1670)', () => {
  it('sin fuente del plano, avisa que no está disponible', () => {
    render(<ConnectedPlanSheet projectId="p1" designRevisionId={null} variant="sales" />);
    expect(screen.getByTestId('plan-sheet-unavailable').textContent).toContain('no está disponible');
  });

  it('pide a la fuente el borrador o la revisión exacta, y dibuja su estado', () => {
    const asked: (PlanSceneRequest | null)[] = [];
    const usePlanScene = (request: PlanSceneRequest | null) => {
      asked.push(request);
      return { status: 'ready' as const, scene: draft };
    };
    render(
      <PlanSceneSourceProvider usePlanScene={usePlanScene}>
        <ConnectedPlanSheet projectId="p1" designRevisionId={null} variant="sales" />
      </PlanSceneSourceProvider>,
    );
    expect(asked.at(-1)).toEqual({ projectId: 'p1', designRevisionId: null });
    expect(screen.getByTestId('plan-badge').textContent).toContain('Borrador');
  });
});
