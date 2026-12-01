import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { dimensionChains, type PlanSceneInput } from '@granete/domain';
import { parseGenerated, type PlanScene } from './openapi/generated/types';
import { PlanSceneContractError, parsePlanScene, planSceneIssues } from './planSceneContract';

// #1664 PS-1 (ADR-0011) — paridad TS↔Go del contrato PlanScene. Autoridad
// única: contracts/fixtures/planScene.contract.json. El gemelo Go vive en
// backend-go/internal/api/plan_scene_contract_test.go.

interface PlanSceneFixture {
  valid: { name: string; scene: unknown }[];
  invalid: { name: string; expect: string[]; scene: unknown }[];
}

const fixture = JSON.parse(
  readFileSync(resolve(__dirname, '../../../contracts/fixtures/planScene.contract.json'), 'utf-8'),
) as PlanSceneFixture;

describe('contrato PlanScene (#1664)', () => {
  it('trae las 4 escenas golden y casos inválidos', () => {
    expect(fixture.valid.map((tc) => tc.name)).toHaveLength(4);
    expect(fixture.invalid.length).toBeGreaterThan(0);
  });

  for (const tc of fixture.valid) {
    it(`escena válida: ${tc.name}`, () => {
      const scene = parsePlanScene(tc.scene);
      expect(scene.roomGeometry.spaces.length).toBeGreaterThan(0);
    });
  }

  for (const tc of fixture.invalid) {
    it(`escena inválida: ${tc.name}`, () => {
      const scene = parseGenerated<PlanScene>('PlanScene', tc.scene);
      expect(planSceneIssues(scene)).toEqual([...tc.expect].sort());
      expect(() => parsePlanScene(tc.scene)).toThrow(PlanSceneContractError);
    });
  }

  it('el PlanScene generado entra al dominio de plano sin conversión (#1666)', () => {
    const scene = parsePlanScene(fixture.valid[0]!.scene);
    // Compile-time pin: the generated DTO is assignable to the domain input.
    const input: PlanSceneInput = scene;
    const space = input.roomGeometry.spaces[0]!;
    expect(dimensionChains(input, space.spaceId, space.walls[0]!).length).toBeGreaterThan(0);
  });

  it('el esquema generado rechaza un campo desconocido', () => {
    const scene = JSON.parse(JSON.stringify(fixture.valid[0]!.scene)) as Record<string, unknown>;
    scene.manufacturingFingerprint = 'no';
    expect(() => parsePlanScene(scene)).toThrow(/no additional property/);
  });
});

describe('getPinnedPlanScene (#1668)', () => {
  const jsonResponse = (status: number, body: unknown): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  it('fija la revisión exacta por query y valida la escena', async () => {
    const { GraneteApiClient } = await import('./apiClient');
    const golden = fixture.valid[2]!.scene as { designRevisionId: string };
    const calls: string[] = [];
    const client = new GraneteApiClient('https://api.test', (async (url: string) => {
      calls.push(url);
      return jsonResponse(200, golden);
    }) as unknown as typeof fetch);
    const scene = await client.getPinnedPlanScene('t', 'p-1', golden.designRevisionId);
    expect(calls).toEqual([`https://api.test/projects/p-1/plan-scene?designRevisionId=${golden.designRevisionId}`]);
    expect(scene.isDraft).toBe(false);
  });

  it('sin revisión pide el borrador; una escena inconsistente no se acepta', async () => {
    const { GraneteApiClient } = await import('./apiClient');
    const broken = fixture.invalid[0]!.scene;
    const calls: string[] = [];
    const client = new GraneteApiClient('https://api.test', (async (url: string) => {
      calls.push(url);
      return jsonResponse(200, broken);
    }) as unknown as typeof fetch);
    await expect(client.getPinnedPlanScene('t', 'p-1', null)).rejects.toBeInstanceOf(PlanSceneContractError);
    expect(calls).toEqual(['https://api.test/projects/p-1/plan-scene']);
  });

  it('el 409 del servidor trae los códigos en details.planSceneIssues', async () => {
    const { GraneteApiClient } = await import('./apiClient');
    const { GraneteApiError } = await import('./apiErrors');
    const client = new GraneteApiClient('https://api.test', (async () =>
      jsonResponse(409, {
        code: 'CONFLICT',
        message: 'el plano guardado tiene datos inconsistentes (DUPLICATE_ID)',
        fieldErrors: {},
        requestId: 'r',
        retryable: false,
        details: { planSceneIssues: ['DUPLICATE_ID'] },
      })) as unknown as typeof fetch);
    const error = await client.getPinnedPlanScene('t', 'p-1', null).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GraneteApiError);
    expect((error as InstanceType<typeof GraneteApiError>).payload.details.planSceneIssues).toEqual(['DUPLICATE_ID']);
  });
});
