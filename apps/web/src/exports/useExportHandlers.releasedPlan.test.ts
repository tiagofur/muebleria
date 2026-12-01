import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanSceneInput } from '@granete/domain';
import { plantillaCatalogWithModules, plantillaProject } from '@granete/domain/fixtures';
import { useExportHandlers, type ExportHandlersDeps } from './useExportHandlers';

// #1673 consolidation — «Plano y elevaciones» prints the canonical release's
// plan, never the live project; no release → said in words, nothing delivered.

const state = vi.hoisted(() => ({
  deliver: vi.fn(async () => 'downloaded' as const),
  ui: { setExportBusy: vi.fn(), setExportErrors: vi.fn(), toast: vi.fn() },
}));

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useCallback: (callback: unknown) => callback,
}));
vi.mock('../stores/uiStore', () => ({
  useUiStore: (selector: (value: typeof state.ui) => unknown) => selector(state.ui),
  getUiStoreState: () => state.ui,
}));
vi.mock('../exportOptimizer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../exportOptimizer')>()),
  deliverExcelFile: state.deliver,
}));

const fixture = JSON.parse(readFileSync(resolve(__dirname, '../../../../contracts/fixtures/planScene.contract.json'), 'utf-8')) as {
  valid: { name: string; scene: PlanSceneInput }[];
};
const releasedScene: PlanSceneInput = { ...fixture.valid[0]!.scene, isDraft: false, designRevisionId: '5b000000-0000-4000-8000-000000000009' };

function handlers(releasedPlanFetcher?: ExportHandlersDeps['releasedPlanFetcher']) {
  const toast = vi.fn();
  const recordProductionExport = vi.fn();
  const deps = {
    projects: [plantillaProject],
    selectedProject: plantillaProject,
    catalog: plantillaCatalogWithModules,
    customers: [],
    toast,
    recordProductionExport,
    releasedPlanFetcher,
  } as unknown as ExportHandlersDeps;
  return { h: useExportHandlers(deps), toast, recordProductionExport };
}

describe('«Plano y elevaciones» desde la liberación (#1673)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('sin liberación canónica no entrega nada y lo dice', async () => {
    const fetcher = vi.fn(async () => null);
    const { h, toast } = handlers(fetcher);
    await h.handleExportElevations(plantillaProject.id);
    expect(fetcher).toHaveBeenCalledWith(plantillaProject.id);
    expect(state.deliver).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', message: expect.stringContaining('se imprimen desde una liberación') }));
  });

  it('con liberación entrega el PDF del plano fijado y sella la exportación', async () => {
    const { h, recordProductionExport } = handlers(async () => ({ scene: releasedScene, releaseNumber: 3, releasedAt: '2026-11-30T10:00:00Z' }));
    await h.handleExportElevations(plantillaProject.id);
    expect(state.deliver).toHaveBeenCalledTimes(1);
    const [bytes, fileName] = state.deliver.mock.calls[0] as unknown as [Uint8Array, string];
    expect(fileName).toMatch(/^plano-.*-liberación-3\.pdf$/);
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
    expect(recordProductionExport).toHaveBeenCalledWith(plantillaProject.id);
  });

  it('si no se puede leer el plano de la liberación, lo informa sin caer al proyecto vivo', async () => {
    const { h, toast } = handlers(async () => {
      throw new Error('network');
    });
    await h.handleExportElevations(plantillaProject.id);
    expect(state.deliver).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', message: 'No se pudo leer el plano de la liberación. Probá de nuevo.' }));
  });
});
