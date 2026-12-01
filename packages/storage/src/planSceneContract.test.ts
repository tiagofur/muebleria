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
