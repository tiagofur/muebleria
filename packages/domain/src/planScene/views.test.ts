import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { planSpaceViews, type PlanSceneFootprintInput, type PlanSceneInput } from './index';

// #1672 PS-9 — corner views and island axes over the PS-1 golden scenes.

const fixture = JSON.parse(
  readFileSync(resolve(__dirname, '../../../../contracts/fixtures/planScene.contract.json'), 'utf-8'),
) as { valid: { name: string; scene: PlanSceneInput }[] };
const scene = (name: string): PlanSceneInput => fixture.valid.find((tc) => tc.name.startsWith(name))!.scene;
const fi = (n: number): string => `5c000000-0000-4000-8000-00000000000${n}`;
const withFurniture = (base: PlanSceneInput, furniture: PlanSceneFootprintInput[]): PlanSceneInput => ({ ...base, furniture });

describe('vista de esquina (#1672)', () => {
  it('L: mirando por el muro A hacia la esquina, el muro B de frente y el esquinero de perfil', () => {
    const { corners } = planSpaceViews(scene('L'), 'space-cocina');
    expect(corners.map((c) => c.viewId)).toEqual(['corner:wall-a:wall-b']);
    const view = corners[0]!;
    const byId = new Map(view.units.map((u) => [u.furnitureInstanceId, u]));
    // BAJ-600 (2.4 m before the corner) is out of reach.
    expect(byId.has(fi(1))).toBe(false);
    expect(byId.get(fi(3))).toMatchObject({ facing: 'front', xFromMm: 0, xToMm: 800 });
    expect(byId.get(fi(2))).toMatchObject({ facing: 'side', xFromMm: 800, xToMm: 1360, fronts: [] });
    expect(view.wallLineXMm).toBe(1360);
    expect(view.widthMm).toBe(1360);
    expect(view.heightMm).toBe(820); // 100 plinth + 720 box
    expect(view.units.every((u) => u.bottomZMm === 100 && u.plinthMm === 100)).toBe(true);
  });

  it('los frentes del muro del fondo caen donde los manda el servidor (izquierda del observador = +X local)', () => {
    const base = scene('L');
    const furniture = base.furniture.map((f) =>
      f.furnitureInstanceId === fi(3)
        ? { ...f, fronts: [{ frontId: 'd1', kind: 'door_left' as const, fromMm: 2, toMm: 398, bottomMm: 2, topMm: 718 }] }
        : f,
    );
    const view = planSpaceViews(withFurniture(base, furniture), 'space-cocina').corners[0]!;
    const unit = view.units.find((u) => u.furnitureInstanceId === fi(3))!;
    // Local x grows away from the corner, i.e. to the viewer's left.
    expect(unit.fronts).toEqual([expect.objectContaining({ kind: 'door_left', xFromMm: 402, xToMm: 798 })]);
  });

  it('un muro sin esquina (lineal de un tramo) no tiene vista de esquina', () => {
    expect(planSpaceViews(scene('L con isla'), 'space-lavado').corners).toEqual([]);
    expect(planSpaceViews(scene('L'), 'no-existe')).toEqual({ corners: [], islands: [], islandViews: [] });
  });
});

describe('isla y ejes A/B/C/D (#1672)', () => {
  const li = scene('L con isla');

  it('la isla toma su id del mueble ancla y A es el lado al que mira su frente', () => {
    const { islands, islandViews } = planSpaceViews(li, 'space-cocina');
    expect(islands).toHaveLength(1);
    const island = islands[0]!;
    expect(island.islandId).toBe(fi(3));
    expect(island.axes.map((a) => a.axis)).toEqual(['A', 'B', 'C', 'D']);
    // ISLA-1800 at (800,1500), yaw 0: its front faces +Y, so A stands above it looking down.
    expect(island.axes[0]).toEqual({ axis: 'A', pointMm: [1700, 2400 + 450], lookMm: [0, -1] });
    expect(island.axes[1]!.lookMm).toEqual([-1, 0]); // B: clockwise, from +X
    expect(islandViews.map((v) => `${v.viewId}:${v.units[0]!.facing}:${v.widthMm}`)).toEqual([
      `island:${fi(3)}:A:front:1800`,
      `island:${fi(3)}:B:side:900`,
      `island:${fi(3)}:C:back:1800`,
      `island:${fi(3)}:D:side:900`,
    ]);
  });

  it('las vistas de isla llevan los frentes sólo en la cara que mira al observador', () => {
    const furniture = li.furniture.map((f) =>
      f.furnitureInstanceId === fi(3)
        ? { ...f, fronts: [{ frontId: 'c1', kind: 'drawer' as const, fromMm: 2, toMm: 898, bottomMm: 2, topMm: 358 }] }
        : f,
    );
    const views = planSpaceViews(withFurniture(li, furniture), 'space-cocina').islandViews;
    // Seen from A (front), local x grows to the viewer's left: 2..898 → 902..1798.
    expect(views[0]!.units[0]!.fronts).toEqual([expect.objectContaining({ xFromMm: 902, xToMm: 1798 })]);
    expect(views.slice(1).every((v) => v.units[0]!.fronts.length === 0)).toBe(true);
  });

  it('los ejes son estables: mismo resultado en cada render y sin importar el orden de los muebles', () => {
    const extra: PlanSceneFootprintInput = {
      ...li.furniture.find((f) => f.furnitureInstanceId === fi(3))!,
      furnitureInstanceId: '5c000000-0000-4000-8000-000000000000', // sorts first: the anchor
      commercialCode: 'ISLA-600',
      transform: { translationMm: [2600, 1500, 0], yawDeg: 180 }, // touches ISLA-1800's right end, back to back
      footprintMm: { widthMm: 600, depthMm: 900, heightMm: 720 },
    };
    const a = withFurniture(li, [...li.furniture, extra]);
    const b = withFurniture(li, [extra, ...[...li.furniture].reverse()]);
    const first = planSpaceViews(a, 'space-cocina');
    expect(planSpaceViews(a, 'space-cocina')).toEqual(first);
    expect(planSpaceViews(b, 'space-cocina')).toEqual(first);
    expect(first.islands).toHaveLength(1);
    expect(first.islands[0]!.islandId).toBe(extra.furnitureInstanceId);
    expect([...first.islands[0]!.furnitureInstanceIds].sort()).toEqual([extra.furnitureInstanceId, fi(3)].sort());
    // The anchor faces -Y (yaw 180): A now looks from below.
    expect(first.islands[0]!.axes[0]!.lookMm).toEqual([0, 1]);
  });

  it('dos muebles libres separados son dos islas', () => {
    const apart: PlanSceneFootprintInput = {
      ...li.furniture.find((f) => f.furnitureInstanceId === fi(3))!,
      furnitureInstanceId: '5c000000-0000-4000-8000-000000000009',
      transform: { translationMm: [800, 400, 0], yawDeg: 0 },
      footprintMm: { widthMm: 600, depthMm: 300, heightMm: 720 },
    };
    const { islands } = planSpaceViews(withFurniture(li, [...li.furniture, apart]), 'space-cocina');
    expect(islands.map((i) => i.islandId).sort()).toEqual([fi(3), apart.furnitureInstanceId].sort());
  });
});
