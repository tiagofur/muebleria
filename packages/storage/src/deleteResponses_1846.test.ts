import { describe, it, expect, vi, beforeEach } from 'vitest';
import { APIWorkspaceRepository } from './apiWorkspaceRepository';
import { GraneteApiError } from './apiErrors';

// #1846 W3 — a refused DELETE reaches the caller with the server's reason;
// it is never reported as a deletion that happened.

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response;
}

const refusal = {
  code: 'CONFLICT',
  message: 'La obra tiene una cotización aceptada; cancelala en su lugar.',
  fieldErrors: {},
  requestId: 'req-1',
  retryable: false,
  details: { reason: 'accepted_quote' },
};

describe('repository deletes (#1846)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });

  it('throws the server refusal of a project delete', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(409, refusal));
    const err = await new APIWorkspaceRepository().deleteProject('p1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GraneteApiError);
    expect((err as GraneteApiError).status).toBe(409);
    expect((err as GraneteApiError).message).toContain('cancelala en su lugar');
  });

  it('treats 204 and 404 as deleted', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse(204, null))
      .mockResolvedValueOnce(jsonResponse(404, { code: 'NOT_FOUND', message: 'no' }));
    const repo = new APIWorkspaceRepository();
    await expect(repo.deleteProject('p1')).resolves.toBeUndefined();
    await expect(repo.deleteProject('p2')).resolves.toBeUndefined();
  });

  it('throws when a template delete is refused', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(403, { ...refusal, code: 'FORBIDDEN', message: 'sin permiso' }));
    await expect(new APIWorkspaceRepository().deleteProjectTemplate('t1')).rejects.toThrow('sin permiso');
  });
});
