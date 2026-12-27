import { describe, expect, it, vi } from 'vitest';
import { GraneteNetworkError } from '@granete/storage';
import { createReleaseWorkControls } from './releaseWorkControls';

const raw = {
  release_id: 'rel-1',
  release_number: 1,
  status: 'active' as const,
  version: 4,
  commitments: [{ kind: 'reservations' as const, count: 2, release_linked: false }],
  history: [],
};

function setup(overrides: { read?: unknown; decide?: () => Promise<never> } = {}) {
  const client = {
    getProjectProductionReleaseWork: vi.fn(async () => (overrides.read ?? raw) as typeof raw),
    decideProjectProductionReleaseWork: vi.fn(overrides.decide ?? (async () => raw)),
  };
  const refresh = vi.fn(async () => undefined);
  return {
    client,
    refresh,
    controls: createReleaseWorkControls({
      client, token: 't', projectId: 'p1', releaseId: 'rel-1', canSuspend: true, canCancel: false, refresh,
    }),
  };
}

describe('createReleaseWorkControls (#741)', () => {
  it('lee la liberación exacta y rechaza otra', async () => {
    expect(await setup().controls.loadDetail()).toEqual({
      version: 4,
      commitments: [{ kind: 'reservations', count: 2, releaseLinked: false }],
    });
    await expect(setup({ read: { ...raw, release_id: 'rel-2' } }).controls.loadDetail()).rejects.toThrow(
      'no corresponde',
    );
  });

  it('manda la versión y sólo lo que el usuario decidió; después recarga', async () => {
    const { client, controls, refresh } = setup();
    await controls.decide({ action: 'resume', reason: '', version: 4, acknowledgeCommitments: false });
    expect(client.decideProjectProductionReleaseWork).toHaveBeenLastCalledWith('t', 'p1', 'rel-1', 4, {
      action: 'resume',
    });
    await controls.decide({ action: 'cancel', reason: 'x', version: 4, acknowledgeCommitments: true });
    expect(client.decideProjectProductionReleaseWork).toHaveBeenLastCalledWith('t', 'p1', 'rel-1', 4, {
      action: 'cancel', reason: 'x', acknowledge_commitments: true,
    });
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('un rechazo recarga, conserva el mensaje y no reintenta', async () => {
    const { client, controls, refresh } = setup({
      decide: async () => {
        throw new GraneteNetworkError(new TypeError('Failed to fetch'));
      },
    });
    await expect(
      controls.decide({ action: 'suspend', reason: 'x', version: 4, acknowledgeCommitments: false }),
    ).rejects.toThrow('No hay conexión');
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(client.decideProjectProductionReleaseWork).toHaveBeenCalledTimes(1);
  });
});
