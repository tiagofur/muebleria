import { describe, expect, it } from 'vitest';
import { projectFromApi, projectToApi } from './apiMappers';

const base = { id: 'p1', name: 'Cocina', customer_id: 'c1', status: 'accepted', items: [] };
const suspended = {
  release_id: 'rel-1',
  release_number: 1,
  status: 'suspended',
  version: 2,
  last_decision: {
    action: 'suspend',
    version: 2,
    reason: 'Falta definir la bacha',
    decided_by: 'u1',
    decided_by_name: 'Ana',
    decided_at: '2026-09-06T10:00:00Z',
  },
};

describe('release_work (#741)', () => {
  it('lee el estado y la última decisión, y no los manda al guardar', () => {
    const project = projectFromApi({ ...base, release_work: suspended });
    expect(project.releaseWork).toEqual({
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
    });
    const sent = JSON.stringify(projectToApi(project));
    expect(sent).not.toContain('release_work');
    expect(sent).not.toContain('releaseWork');
  });

  it.each([
    ['ausente', undefined],
    ['nulo', null],
    ['estado desconocido', { ...suspended, status: 'paused' }],
    ['sin liberación', { ...suspended, release_id: '' }],
    ['sin versión', { ...suspended, version: 0 }],
  ])('%s: no inventa un trabajo detenido', (_name, raw) => {
    expect(projectFromApi({ ...base, release_work: raw }).releaseWork).toBeUndefined();
  });
});
