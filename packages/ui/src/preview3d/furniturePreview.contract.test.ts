import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Catalog, ItemCustomDims, ModuleBaseMode, OptionChoices, Project } from '@granete/domain';
import type { FurniturePreview } from '@granete/storage';
import type { FurniturePreviewLookup } from './furniturePreview';
import { furniturePreviewRequests, resolveProject3DPreview } from './project3dPreview';

// #454 — contrato de la vista 3D calculada en el servidor: Go
// (furniture_preview_contract_test.go) debe dibujar lo mismo que el navegador
// calcula hoy con la receta. Si divergen se alinea el motor, nunca `expected`.

type Scenario = {
  readonly name: string;
  readonly moduleId: string;
  readonly measurePresetId?: string;
  readonly customDims?: ItemCustomDims;
  readonly optionChoices: OptionChoices;
  readonly baseMode?: ModuleBaseMode;
  readonly baseClearanceMm?: number;
  expected: unknown;
};

const path = resolve(__dirname, '../../../../contracts/furniturePreview3d.contract.json');
const contract = JSON.parse(readFileSync(path, 'utf8')) as {
  readonly schemaId: string;
  readonly catalog: Catalog;
  readonly scenarios: Scenario[];
};

const round = (value: number) => Math.round(value * 1e4) / 1e4 + 0;

function projectOf(scenario: Scenario): Project {
  return {
    id: 'p', name: 'p', customerId: 'c', currency: 'MXN', marginFactor: 1, laborFixedCost: 0,
    status: 'draft', createdAt: '', updatedAt: '',
    items: [{
      id: 'item', moduleId: scenario.moduleId, quantity: 1, optionChoices: scenario.optionChoices,
      ...(scenario.measurePresetId ? { measurePresetId: scenario.measurePresetId } : {}),
      ...(scenario.customDims ? { customDims: scenario.customDims } : {}),
      ...(scenario.baseMode ? { baseMode: scenario.baseMode } : {}),
    }],
    ...(scenario.baseClearanceMm === undefined
      ? {}
      : { kitchenLayout: { walls: [], placements: [], baseClearanceMm: scenario.baseClearanceMm } }),
  } as unknown as Project;
}

const catalogInput = {
  ...contract.catalog,
  structures: contract.catalog.structures ?? [],
  components: contract.catalog.components ?? [],
};

/** The catalog of a workshop without the recipes: names, sizes and finishes. */
const withoutRecipes = {
  ...catalogInput,
  structures: [], components: [], agregados: [],
  modules: contract.catalog.modules.map(({ components: _c, agregados: _a, structureId: _s, ...module }) => ({
    ...module, recipeWithheld: true,
  })),
};

function draw(scenario: Scenario, catalog: typeof catalogInput = catalogInput, furniturePreviews?: FurniturePreviewLookup) {
  const preview = resolveProject3DPreview(projectOf(scenario), catalog, { furniturePreviews });
  const drawn = preview.modules[0]!;
  expect(drawn.error).toBeNull();
  return {
    dims: [drawn.width, drawn.height, drawn.depth],
    baseMode: drawn.baseMode,
    baseClearanceMm: drawn.baseClearanceMm,
    // The plinth board without a pose is a cut-list line; the scene draws the
    // plinth from baseMode, so the server does not send it.
    boards: drawn.parts.filter((p) => !p.id.includes('-zoclo-auto')).map((p) => ({
      id: p.id, name: p.description, materialId: p.materialId, optionRole: p.optionRole, grain: p.grain === 1,
      placement: p.componentPlacement ?? '',
      size: [p.widthMm, p.thicknessMm, p.lengthMm].map(round),
      at: [p.x ?? 0, p.y ?? 0, p.z ?? 0].map(round),
      rotate: [p.rotateX ?? 0, p.rotateY ?? 0, p.rotateZ ?? 0].map(round),
    })),
    hardware: drawn.resolvedHardwarePlacements.map((h) => ({
      board: h.componentInstanceId, hardwareId: h.hardwareId,
      at: h.localPosition.map(round), normal: [...h.localNormal], standoff: h.standoffMm,
      rotate: [h.rotationDeg.x, h.rotationDeg.y, h.rotationDeg.z], scale: h.scale,
    })).sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1),
    assemblies: (drawn.assemblies ?? []).map((a, i) => ({
      id: a.assemblyInstanceId, origin: a.placement.originMm.map(round),
      heights: drawn.resolvedAssemblies![i]!.resolvedAssembly!.selectedVariants.map((v) => v.hardwareId),
      members: a.rigidMembers.map((m) => ({
        id: m.memberId, role: m.role, hardwareId: m.hardwareId, at: m.localTransform.translationMm.map(round),
        basis: [m.localTransform.basis.x, m.localTransform.basis.y, m.localTransform.basis.z],
      })),
    })),
    rejections: (drawn.assemblyRejections ?? []).map((r) => [r.assemblyInstanceId, r.agregadoCode ?? '', r.reason, round(r.bayHeightMm ?? 0)]),
    hingeNotices: preview.hingeNotices.map((n) => n.slice(n.indexOf(': ') + 2)),
  };
}

type Drawn = ReturnType<typeof draw>;

/** `expected` in the shape the server sends it (Go pins the other half). */
function serverAnswer(expected: Drawn): FurniturePreview {
  return {
    furnitureDefinitionId: '',
    widthMm: expected.dims[0]!, heightMm: expected.dims[1]!, depthMm: expected.dims[2]!,
    baseMode: expected.baseMode, baseClearanceMm: expected.baseClearanceMm,
    boards: expected.boards.map((b) => ({
      id: b.id, name: b.name, placement: b.placement, optionRole: b.optionRole, materialId: b.materialId, grain: b.grain,
      widthMm: b.size[0]!, thicknessMm: b.size[1]!, lengthMm: b.size[2]!,
      x: b.at[0]!, y: b.at[1]!, z: b.at[2]!, rotateX: b.rotate[0]!, rotateY: b.rotate[1]!, rotateZ: b.rotate[2]!,
    })),
    hardware: expected.hardware.map((h) => ({
      boardId: h.board, hardwareId: h.hardwareId, positionMm: h.at, normal: h.normal, standoffMm: h.standoff,
      rotationDeg: h.rotate, scale: h.scale,
    })),
    assemblies: expected.assemblies.map((a) => ({
      assemblyInstanceId: a.id, originMm: a.origin, heightHardwareIds: a.heights,
      members: a.members.map((m) => ({
        memberId: m.id, role: m.role, hardwareId: m.hardwareId, hand: '', translationMm: m.at,
        basis: { x: m.basis[0]!, y: m.basis[1]!, z: m.basis[2]! },
      })),
    })),
    assemblyRejections: expected.rejections.map((r) => ({
      assemblyInstanceId: String(r[0]), agregadoCode: String(r[1]), reason: String(r[2]), bayHeightMm: Number(r[3]),
    })),
    hingeNotices: expected.hingeNotices,
  };
}

describe('granete.furniturePreview3d.v1 (#454)', () => {
  it('un taller con sus recetas no le pide nada al servidor', () => {
    for (const scenario of contract.scenarios) {
      expect(furniturePreviewRequests(projectOf(scenario), catalogInput)).toEqual([]);
    }
  });

  for (const scenario of contract.scenarios) {
    it(scenario.name, () => {
      const drawn = JSON.parse(JSON.stringify(draw(scenario)));
      if (process.env.UPDATE_FURNITURE_PREVIEW_CONTRACT === '1') {
        scenario.expected = drawn;
        writeFileSync(path, `${JSON.stringify(contract, null, 1)}\n`);
      }
      expect(drawn).toEqual(scenario.expected);
    });

    it(`${scenario.name}: igual sin la receta, con la respuesta del servidor`, () => {
      const asked: string[] = [];
      const answer = { preview: serverAnswer(scenario.expected as Drawn) };
      const drawn = draw(scenario, withoutRecipes as unknown as typeof catalogInput, (request) => {
        asked.push(JSON.stringify(request));
        return answer;
      });
      expect(JSON.parse(JSON.stringify(drawn))).toEqual(scenario.expected);
      // What the view asks for is what the loader fetched, choice by choice.
      const loaded = furniturePreviewRequests(projectOf(scenario), withoutRecipes as unknown as typeof catalogInput);
      expect(asked).toEqual(loaded.map((request) => JSON.stringify(request)));
      expect(loaded[0]).toMatchObject({
        furnitureDefinitionId: scenario.moduleId, optionChoices: scenario.optionChoices,
      });
    });
  }
});
