import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Catalog } from '@granete/domain';
import { APIWorkspaceRepository } from './apiWorkspaceRepository';
import { CatalogEntityDeletedError, GraneteNetworkError } from './apiErrors';
import { createSeedWorkspace } from './seed';

// #1847 W2 — a transport failure is never read as "does not exist";
// W1 — a 404 on an edited catalog entity is never answered by recreating it.

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response;
}

type Route = (method: string, path: string) => Response | 'network';

function routeFetch(route: Route): ReturnType<typeof vi.fn> {
  const impl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const path = new URL(String(url), 'http://x').pathname;
    const out = route(method, path);
    if (out === 'network') throw new TypeError('Failed to fetch');
    return out;
  });
  vi.stubGlobal('fetch', impl);
  return impl;
}

function calls(impl: ReturnType<typeof vi.fn>, method: string): string[] {
  return impl.mock.calls
    .filter(([, init]) => ((init as RequestInit | undefined)?.method ?? 'GET') === method)
    .map(([url]) => new URL(String(url), 'http://x').pathname);
}

const seed = createSeedWorkspace();
const project = seed.projects[0]!;

describe('project save transport failure (#1847 W2)', () => {
  beforeEach(() => vi.unstubAllGlobals());

  it('a PUT that fails on the network does not POST and keeps the edit pending', async () => {
    const impl = routeFetch(() => 'network');
    const repo = new APIWorkspaceRepository();

    const err = await repo.saveProject(project).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(GraneteNetworkError);
    expect(calls(impl, 'POST')).toEqual([]);
    expect(repo.hasUnsentProjectSaves()).toBe(true);
  });

  it('a retry once the network is back sends the pending edit and clears it', async () => {
    let online = false;
    const impl = routeFetch((method) =>
      !online ? 'network' : method === 'PUT' ? jsonResponse(200, { id: project.id, aggregate_revision: 2 }) : jsonResponse(500, {}),
    );
    const repo = new APIWorkspaceRepository();
    await repo.saveProject(project).catch(() => undefined);

    online = true;
    await repo.retryUnsentProjectSaves();

    expect(calls(impl, 'PUT')).toHaveLength(2);
    expect(calls(impl, 'POST')).toEqual([]);
    expect(repo.hasUnsentProjectSaves()).toBe(false);
  });

  it('a real 404 still creates the project', async () => {
    const impl = routeFetch((method) =>
      method === 'PUT' ? jsonResponse(404, {}) : jsonResponse(201, { id: project.id, aggregate_revision: 1 }),
    );
    const repo = new APIWorkspaceRepository();
    await repo.saveProject(project);
    expect(calls(impl, 'POST')).toEqual(['/api/projects']);
    expect(repo.hasUnsentProjectSaves()).toBe(false);
  });
});

describe('catalog entity deleted elsewhere (#1847 W1)', () => {
  beforeEach(() => vi.unstubAllGlobals());

  it('editing a material the server answers 404 does not recreate it', async () => {
    const material = seed.catalog.materials[0]!;
    const catalog: Catalog = { materials: [material], edges: [], hardware: [], optionGroups: [], modules: [] };
    const impl = routeFetch((method, path) => {
      if (method === 'GET' && path.endsWith(`/catalog/materials/${material.id}`)) return jsonResponse(200, { version: 3 });
      if (method === 'PUT') return jsonResponse(404, { code: 'NOT_FOUND', message: 'no existe' });
      return jsonResponse(200, []);
    });
    const repo = new APIWorkspaceRepository();

    const err = await repo.saveCatalog(catalog).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(CatalogEntityDeletedError);
    expect(calls(impl, 'POST')).toEqual([]);
  });
});
