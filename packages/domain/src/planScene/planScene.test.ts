import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  chainSumMm,
  dimensionChains,
  elevationOf,
  footprintCorners,
  layerSet,
  planWallLength,
  projectToPlan,
  type PlanSceneInput,
} from './index';

// #1666 PS-3 — the plan domain over the 4 golden scenes of PS-1
// (contracts/fixtures/planScene.contract.json).

const fixture = JSON.parse(
  readFileSync(resolve(__dirname, '../../../../contracts/fixtures/planScene.contract.json'), 'utf-8'),
) as { valid: { name: string; scene: PlanSceneInput }[] };

describe('cadenas de cotas (#1666)', () => {
  for (const { name, scene } of fixture.valid) {
    it(`cada cadena suma el largo de su muro (± 0 mm): ${name}`, () => {
      let chains = 0;
      for (const space of scene.roomGeometry.spaces) {
        for (const wall of space.walls) {
          const length = Math.round(planWallLength(wall) * 10) / 10;
          for (const chain of dimensionChains(scene, space.spaceId, wall)) {
            expect(chain.totalMm).toBe(length);
            expect(chainSumMm(chain)).toBe(length);
            chains += 1;
          }
        }
      }
      expect(chains).toBeGreaterThan(0);
    });
  }

  it('la cadena de la base del lineal: módulos y hueco hasta el final del muro', () => {
    const { scene } = fixture.valid.find((tc) => tc.name === 'lineal')!;
    const space = scene.roomGeometry.spaces[0]!;
    const base = dimensionChains(scene, space.spaceId, space.walls[0]!).find((c) => c.kind === 'base')!;
    expect(base.segments.map((s) => [s.kind, s.lengthMm])).toEqual([
      ['module', 600],
      ['gap', 600],
      ['module', 900],
      ['module', 600],
      ['gap', 900],
    ]);
    const upper = dimensionChains(scene, space.spaceId, space.walls[0]!).find((c) => c.kind === 'upper')!;
    expect(upper.segments.map((s) => s.kind)).toEqual(['module', 'gap']);
  });

  it('un módulo que se solapa o se sale del muro nunca alarga la cadena', () => {
    const scene: PlanSceneInput = {
      isDraft: true,
      roomGeometry: {
        spaces: [{ spaceId: 's', name: 'C', walls: [{ wallId: 'w', start: [0, 0], end: [1000, 0], thicknessMm: 100, heightMm: 2400, faceSide: 'left' }], openings: [], utilities: [] }],
      },
      furniture: [
        { furnitureInstanceId: 'a', commercialCode: 'A', label: 'A', spaceId: 's', wallId: 'w', placement: 'wall', footprintMm: { widthMm: 600, depthMm: 560, heightMm: 720 }, transform: { translationMm: [0, 0, 100], yawDeg: 0 }, elevation: 'floor' },
        { furnitureInstanceId: 'b', commercialCode: 'B', label: 'B', spaceId: 's', wallId: 'w', placement: 'wall', footprintMm: { widthMm: 600, depthMm: 560, heightMm: 720 }, transform: { translationMm: [500, 0, 100], yawDeg: 0 }, elevation: 'floor' },
      ],
    };
    const base = dimensionChains(scene, 's', scene.roomGeometry.spaces[0]!.walls[0]!).find((c) => c.kind === 'base')!;
    expect(chainSumMm(base)).toBe(1000);
    expect(base.segments.map((s) => s.lengthMm)).toEqual([600, 400]);
  });
});

describe('proyección por momento (#1666)', () => {
  const pinned = fixture.valid.find((tc) => tc.name === 'U')!.scene;
  const draft = fixture.valid.find((tc) => tc.name === 'lineal')!.scene;

  it('ventas muestra el borrador marcado y sólo cotas totales, con nombres', () => {
    const drawing = projectToPlan(draft, 'sales');
    if (drawing.status !== 'ready') throw new Error('draft must draw for sales');
    expect(drawing.isDraft).toBe(true);
    expect(drawing.spaces[0]!.walls.every((w) => w.chains.every((c) => c.kind === 'total'))).toBe(true);
    expect(drawing.spaces[0]!.footprints.map((f) => f.label)).toContain('Bajo tarja');
    expect(drawing.spaces[0]!.utilities).toHaveLength(0);
  });

  it('ingeniería, producción e instalación nunca dibujan un borrador', () => {
    for (const variant of ['engineering', 'production', 'installation'] as const) {
      expect(projectToPlan(draft, variant).status).toBe('draft_not_allowed');
    }
  });

  it('instalación con revisión fijada: códigos, todas las cadenas y servicios', () => {
    const drawing = projectToPlan(pinned, 'installation');
    if (drawing.status !== 'ready') throw new Error('pinned scene must draw');
    expect(drawing.designRevisionId).toBe(pinned.designRevisionId);
    expect(drawing.spaces[0]!.footprints.map((f) => f.label)).toContain('BAJ-800');
    expect(drawing.spaces[0]!.walls.some((w) => w.chains.some((c) => c.kind === 'base'))).toBe(true);
    expect(drawing.spaces[0]!.utilities.map((u) => u.kind)).toEqual(['water_hot', 'data']);
    // On wall B (3200,0)→(3200,2600) at offset 1200.
    expect(drawing.spaces[0]!.utilities[0]!.point).toEqual([3200, 1200]);
    const passWall = drawing.spaces[0]!.walls.find((w) => w.wallId === 'wall-c')!;
    // Wall C runs (3200,2600)→(0,2600): the pass at offset 1000, width 1200.
    expect(passWall.openings[0]).toMatchObject({ openingId: 'open-c1', from: [2200, 2600], to: [1000, 2600] });
    expect(drawing.bounds.maxX).toBeGreaterThanOrEqual(3200);
  });

  it('las capas por momento siguen la tabla del ADR-0011', () => {
    expect(layerSet('production').utilities).toBe(false);
    expect(layerSet('engineering').utilities).toBe(true);
    expect(layerSet('sales').dimensions).toBe('totals');
  });

  it('las esquinas de un mueble girado 90° entran al recinto (−X)', () => {
    expect(footprintCorners([3200, 560, 0], 90, 800, 560)).toEqual([
      [3200, 560],
      [3200, 1360],
      [2640, 1360],
      [2640, 560],
    ]);
  });
});

describe('elevación de un muro (#1666)', () => {
  it('ordena los muebles por su posición y trae los vanos', () => {
    const { scene } = fixture.valid.find((tc) => tc.name === 'lineal')!;
    const elevation = elevationOf(scene, 'space-cocina', 'wall-a')!;
    expect(elevation.lengthMm).toBe(3600);
    expect(elevation.units.map((u) => u.offsetMm)).toEqual([0, 0, 1200, 2100]);
    expect(elevation.units.find((u) => u.elevation === 'wall')!.bottomZMm).toBe(1450);
    expect(elevation.openings.map((o) => o.openingId)).toEqual(['open-a1']);
    expect(elevationOf(scene, 'space-cocina', 'wall-z')).toBeNull();
  });
});

describe('frentes y zoclo (#1671)', () => {
  it('la planta y la elevación llevan los frentes del servidor tal cual, sin recalcularlos', () => {
    const { scene } = fixture.valid.find((tc) => tc.name === 'lineal')!;
    const drawing = projectToPlan(scene, 'sales');
    if (drawing.status !== 'ready') throw new Error('expected ready');
    const kinds = drawing.spaces[0]!.footprints.map((f) => f.fronts.map((front) => front.kind));
    expect(kinds).toEqual([['door_left'], ['drawer', 'drawer', 'drawer'], ['door_right'], ['flap']]);
    const drawers = drawing.spaces[0]!.footprints[1]!;
    expect(drawers.fronts).toBe(scene.furniture[1]!.fronts);
    expect(drawers.plinthMm).toBe(scene.furniture[1]!.plinthMm ?? null);
    const elevation = elevationOf(scene, 'space-cocina', 'wall-a')!;
    expect(elevation.units.flatMap((u) => u.fronts.map((f) => f.kind)).sort()).toEqual(
      ['door_left', 'door_right', 'drawer', 'drawer', 'drawer', 'flap'].sort(),
    );
  });

  it('un mueble sin frentes resueltos no inventa ninguno', () => {
    const { scene } = fixture.valid.find((tc) => tc.name === 'U')!;
    const drawing = projectToPlan(scene, 'sales');
    if (drawing.status !== 'ready') throw new Error('expected ready');
    expect(drawing.spaces[0]!.footprints.every((f) => f.fronts.length === 0)).toBe(true);
  });
});

describe('sin React (#1666)', () => {
  it('ningún archivo de planScene importa React', () => {
    const dir = __dirname;
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
      const source = readFileSync(resolve(dir, file), 'utf-8');
      expect(source).not.toMatch(/from ['"]react/);
    }
  });
});
