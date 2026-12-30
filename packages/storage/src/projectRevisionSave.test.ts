import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Project } from '@granete/domain';
import { APIWorkspaceRepository } from './apiWorkspaceRepository';
import { ProjectRevisionConflictError } from './apiErrors';

// #1832 (A4) — every project PUT names the revision this session holds,
// saves of one project never overlap, and a stale save surfaces as a typed
// conflict instead of an overwrite.

function project(name: string): Project {
  return {
    id: 'p1',
    name,
    customerId: 'c1',
    currency: 'MXN',
    marginFactor: 1.5,
    laborFixedCost: 0,
    status: 'draft',
    items: [],
    createdAt: '2026-12-18T00:00:00Z',
    updatedAt: '2026-12-18T00:00:00Z',
  } as unknown as Project;
}

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response;
}

function sentBodies(): Record<string, unknown>[] {
  return vi
    .mocked(fetch)
    .mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'PUT')
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>);
}

describe('project saves (#1832)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });

  it('sends the revision it read and adopts the one the server answers', async () => {
    const repo = new APIWorkspaceRepository();
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse(200, [{ id: 'p1', name: 'Cocina', aggregate_revision: 4, items: [] }]))
      .mockResolvedValueOnce(jsonResponse(200, { id: 'p1', aggregate_revision: 5 }))
      .mockResolvedValueOnce(jsonResponse(200, { id: 'p1', aggregate_revision: 6 }));

    await repo.getProjects();
    await repo.saveProject(project('Cocina v2'));
    await repo.saveProject(project('Cocina v3'));

    expect(sentBodies().map((b) => b.expected_aggregate_revision)).toEqual([4, 5]);
  });

  it('answers the price the server closed the project at (#455)', async () => {
    const repo = new APIWorkspaceRepository();
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse(200, { id: 'p1', aggregate_revision: 5, price_snapshot: { captured_at: '2026-12-30T00:00:00Z', breakdown: { sale_price: 907.6 } } }))
      .mockResolvedValueOnce(jsonResponse(200, { id: 'p1', aggregate_revision: 6, price_snapshot: null }));

    expect((await repo.saveProject(project('cerrada'))).priceSnapshot?.breakdown.salePrice).toBe(907.6);
    expect((await repo.saveProject(project('abierta'))).priceSnapshot).toBeUndefined();
  });

  it('keeps one PUT in flight and coalesces the edits made meanwhile', async () => {
    const repo = new APIWorkspaceRepository();
    let releaseFirst: (r: Response) => void = () => undefined;
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse(200, [{ id: 'p1', aggregate_revision: 1, items: [] }]))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { releaseFirst = resolve; }))
      .mockResolvedValueOnce(jsonResponse(200, { id: 'p1', aggregate_revision: 3 }));
    await repo.getProjects();

    const first = repo.saveProject(project('a'));
    await new Promise((r) => setTimeout(r, 0)); // first PUT is now on the wire
    expect(sentBodies()).toHaveLength(1);
    const second = repo.saveProject(project('ab'));
    const third = repo.saveProject(project('abc'));
    await new Promise((r) => setTimeout(r, 0));
    expect(sentBodies()).toHaveLength(1); // nothing overlaps the first PUT

    releaseFirst(jsonResponse(200, { id: 'p1', aggregate_revision: 2 }));
    await Promise.all([first, second, third]);

    const bodies = sentBodies();
    expect(bodies.map((b) => b.name)).toEqual(['a', 'abc']); // 'ab' folded into 'abc'
    expect(bodies.map((b) => b.expected_aggregate_revision)).toEqual([1, 2]);
  });

  it('turns a 412 into ProjectRevisionConflictError and drops the stale queue', async () => {
    const repo = new APIWorkspaceRepository();
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse(200, [{ id: 'p1', aggregate_revision: 2, items: [] }]))
      .mockResolvedValueOnce(jsonResponse(412, { code: 'VERSION_CONFLICT', message: 'stale' }));
    await repo.getProjects();

    await expect(repo.saveProject(project('stale'))).rejects.toBeInstanceOf(ProjectRevisionConflictError);
    expect(sentBodies()).toHaveLength(1);
  });

  it('creates a project the server does not have yet and learns its revision', async () => {
    const repo = new APIWorkspaceRepository();
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse(404, { message: 'project not found' }))
      .mockResolvedValueOnce(jsonResponse(201, { id: 'p1', aggregate_revision: 1 }))
      .mockResolvedValueOnce(jsonResponse(200, { id: 'p1', aggregate_revision: 2 }));

    await repo.saveProject(project('nueva'));
    await repo.saveProject(project('nueva v2'));

    const bodies = sentBodies();
    expect(bodies[0]?.expected_aggregate_revision).toBeUndefined();
    expect(bodies[1]?.expected_aggregate_revision).toBe(1);
  });
});
