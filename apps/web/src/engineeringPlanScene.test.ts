import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { GraneteApiError, GraneteNetworkError, PlanSceneContractError, type PlanScene } from '@granete/storage';
import { engineeringPlanSceneQueryKey, planSheetErrorState, planSheetReadyState } from './engineeringPlanScene';

// #1668 PS-5 — the pinned release plan mapped onto the <PlanSheet> states.

const golden = JSON.parse(readFileSync(resolve(__dirname, '../../../contracts/fixtures/planScene.contract.json'), 'utf-8'))
  .valid[2].scene as PlanScene;

describe('plano de la liberación fijada (#1668)', () => {
  it('desactualizado sólo cuando el diseño tiene una revisión más nueva', () => {
    const pinned = { designRevisionId: golden.designRevisionId!, currentDesignRevisionId: golden.designRevisionId! };
    expect(planSheetReadyState(golden, pinned)).toMatchObject({ status: 'ready', stale: false });
    expect(planSheetReadyState(golden, { ...pinned, currentDesignRevisionId: 'otra' })).toMatchObject({ stale: true });
    expect(planSheetReadyState(golden, { ...pinned, currentDesignRevisionId: null })).toMatchObject({ stale: false });
  });

  it('cada fallo es un estado distinto', () => {
    const retry = vi.fn();
    expect(planSheetErrorState(new GraneteNetworkError(new TypeError('x')), retry)).toMatchObject({ status: 'error', offline: true });
    expect(planSheetErrorState(new PlanSceneContractError(['UNKNOWN_WALL']), retry)).toEqual({ status: 'inconsistent', issues: ['UNKNOWN_WALL'] });
    const conflict = new GraneteApiError(409, {
      code: 'CONFLICT', message: 'x', fieldErrors: {}, requestId: 'r', retryable: false,
      details: { planSceneIssues: ['DUPLICATE_ID'] },
    });
    expect(planSheetErrorState(conflict, retry)).toEqual({ status: 'inconsistent', issues: ['DUPLICATE_ID'] });
    const notFound = new GraneteApiError(404, { code: 'NOT_FOUND', message: 'x', fieldErrors: {}, requestId: 'r', retryable: false, details: {} });
    const state = planSheetErrorState(notFound, retry);
    expect(state).toMatchObject({ status: 'error' });
    expect((state as { offline?: boolean }).offline).toBeUndefined();
  });

  it('la clave de caché incluye la revisión exacta (otra revisión, otro plano)', () => {
    expect(engineeringPlanSceneQueryKey(['s'], 'p', 'r1')).not.toEqual(engineeringPlanSceneQueryKey(['s'], 'p', 'r2'));
  });
});
