/** #1851 — ningún comando de Proyectar deja muebles superpuestos. */
import { describe, expect, it } from 'vitest';
import {
  copySelectionToClipboard,
  duplicateSelectionCommand,
  pasteClipboardCommand,
  pasteRelativeCommand,
  type LayoutCommandResult,
} from './kitchenLayoutCommands';
import {
  centerSelectionOnWallCommand,
  compactSelectionOnWallCommand,
  distributeSelectionCommand,
} from './kitchenArrangementCommands';
import { placementAabb, type KitchenFootprint } from './kitchenLayout';
import type { ProjectItem, ProjectItemPlacement, ProjectKitchenLayout } from './types';

type Size = readonly [width: number, depth: number];

const WALL = { id: 'w1', lengthMm: 6000, angleDeg: 0, originXMm: 0, originYMm: 0, name: 'Muro A' };

const item = (id: string): ProjectItem => ({ id, moduleId: 'm1', quantity: 1, optionChoices: {} });

const onWall = (
  itemId: string,
  offsetMm: number,
  elevation: ProjectItemPlacement['elevation'] = 'floor',
): ProjectItemPlacement => ({ itemId, instanceIndex: 0, wallId: 'w1', offsetMm, elevation });

const island = (
  itemId: string,
  freeXMm: number,
  freeYMm: number,
  freeYawDeg = 0,
): ProjectItemPlacement => ({
  itemId,
  instanceIndex: 0,
  wallId: 'w1',
  offsetMm: 0,
  elevation: 'floor',
  mode: 'free',
  freeXMm,
  freeYMm,
  freeYawDeg,
});

const layoutOf = (...placements: ProjectItemPlacement[]): ProjectKitchenLayout => ({
  walls: [WALL],
  placements,
});

const footprintsOf = (sizes: Record<string, Size>): KitchenFootprint[] =>
  Object.entries(sizes).map(([itemId, [width, depth]]) => ({
    itemId,
    instanceIndex: 0,
    width,
    height: 720,
    depth,
  }));

/** Pares superpuestos con la medida real de cada mueble (copias incluidas). */
function overlaps(layout: ProjectKitchenLayout, sizes: Record<string, Size>): string[] {
  const found: string[] = [];
  const all = layout.placements;
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const a = all[i]!;
      const b = all[j]!;
      if (a.elevation !== b.elevation || (a.mode === 'free') !== (b.mode === 'free')) continue;
      const [aw, ad] = sizes[a.itemId]!;
      const [bw, bd] = sizes[b.itemId]!;
      const hit =
        a.mode === 'free'
          ? (() => {
              const p = placementAabb(a.freeXMm!, a.freeYMm!, aw, ad, a.freeYawDeg ?? 0);
              const q = placementAabb(b.freeXMm!, b.freeYMm!, bw, bd, b.freeYawDeg ?? 0);
              return (
                p.minX < q.maxX - 1 && p.maxX > q.minX + 1 &&
                p.minY < q.maxY - 1 && p.maxY > q.minY + 1
              );
            })()
          : a.offsetMm + 1 < b.offsetMm + bw && b.offsetMm + 1 < a.offsetMm + aw;
      if (hit) found.push(`${a.itemId}#${a.instanceIndex}/${b.itemId}#${b.instanceIndex}`);
    }
  }
  return found;
}

function expectClean(result: LayoutCommandResult, sizes: Record<string, Size>): ProjectKitchenLayout {
  if (!result.ok) throw new Error(result.message);
  expect(overlaps(result.layout, sizes)).toEqual([]);
  return result.layout;
}

describe('#1851 P1 — Pegar al lado', () => {
  const sizes = { base: [600, 580], colgado: [600, 320], otro: [600, 320] } as const;

  it('controla el choque con la elevación de la copia, no la de la referencia', () => {
    const layout = layoutOf(onWall('base', 0), onWall('colgado', 3000, 'wall'), onWall('otro', 700, 'wall'));
    const footprints = footprintsOf(sizes);
    const result = pasteRelativeCommand({
      layout,
      items: [item('base'), item('colgado'), item('otro')],
      footprints,
      entries: copySelectionToClipboard({ layout, footprints, keys: ['colgado#0'] }),
      refKey: 'base#0',
      side: 'right',
    });
    expect(result).toMatchObject({ ok: false, reason: 'overlap' });
  });

  it('no rechaza una alacena por las bases de abajo y conserva su elevación', () => {
    const layout = layoutOf(onWall('base', 0), onWall('otro', 620), onWall('colgado', 3000, 'wall'));
    const footprints = footprintsOf(sizes);
    const result = pasteRelativeCommand({
      layout,
      items: [item('base'), item('colgado'), item('otro')],
      footprints,
      entries: copySelectionToClipboard({ layout, footprints, keys: ['colgado#0'] }),
      refKey: 'base#0',
      side: 'right',
    });
    const copy = expectClean(result, sizes).placements.at(-1)!;
    expect(copy).toMatchObject({ itemId: 'colgado', offsetMm: 620, elevation: 'wall' });
  });
});

describe('#1851 P2 — copiar islas giradas', () => {
  const sizes = { isla: [400, 600], larga: [2000, 900] } as const;

  it.each([0, 90, 180, 270])('duplicar con yaw %i no pisa a la fuente', (yaw) => {
    const layout = layoutOf(island('isla', 2000, 2000, yaw));
    const result = duplicateSelectionCommand({
      layout,
      items: [item('isla')],
      footprints: footprintsOf(sizes),
      keys: ['isla#0'],
    });
    const next = expectClean(result, sizes);
    const [w, d] = sizes.isla;
    expect(next.placements[1]!.freeXMm).toBe(2000 + (yaw % 180 === 0 ? w : d) + 20);
  });

  it('duplicar la misma isla girada muchas veces nunca superpone', () => {
    let layout = layoutOf(island('larga', 5000, 5000, 90));
    for (let i = 0; i < 2; i++) {
      layout = expectClean(
        duplicateSelectionCommand({
          layout,
          items: [{ ...item('larga'), quantity: i + 1 }],
          footprints: layout.placements.map((p) => ({
            itemId: 'larga', instanceIndex: p.instanceIndex, width: 2000, height: 900, depth: 900,
          })),
          keys: ['larga#0'],
        }),
        sizes,
      );
    }
    expect(layout.placements).toHaveLength(3);
  });

  it('pegar no pisa a la fuente si se movió después de copiarla', () => {
    const original = layoutOf(island('isla', 0, 0));
    const footprints = footprintsOf(sizes);
    const entries = copySelectionToClipboard({ layout: original, footprints, keys: ['isla#0'] });
    const result = pasteClipboardCommand({
      layout: layoutOf(island('isla', 420, 0)),
      items: [item('isla')],
      footprints,
      entries,
    });
    expectClean(result, sizes);
  });

  it('pegar conserva la profundidad copiada aunque la fuente ya no esté colocada', () => {
    const original = layoutOf(island('larga', 0, 0, 90), island('isla', -950, 0));
    const footprints = footprintsOf(sizes);
    const entries = copySelectionToClipboard({ layout: original, footprints, keys: ['larga#0'] });
    expect(entries[0]).toMatchObject({ widthMm: 2000, depthMm: 900 });
    const result = pasteClipboardCommand({
      layout: layoutOf(island('isla', 200, 0)),
      items: [item('larga'), item('isla')],
      footprints: footprintsOf({ isla: sizes.isla }),
      entries,
    });
    expectClean(result, sizes);
  });
});

describe('#1851 — varias copias en un mismo comando usan su medida real', () => {
  const sizes = { ancho: [1200, 580], otro: [1200, 580] } as const;
  const items = [item('ancho'), item('otro')];
  const footprints = footprintsOf(sizes);
  const keys = ['ancho#0', 'otro#0'];

  it('duplicar dos muebles anchos con lugar escaso en el muro', () => {
    const layout = {
      walls: [{ ...WALL, lengthMm: 5000 }],
      placements: [onWall('ancho', 100), onWall('otro', 3780)],
    };
    expectClean(duplicateSelectionCommand({ layout, items, footprints, keys }), sizes);
  });

  it('pegar dos muebles anchos con lugar escaso en el muro', () => {
    const layout = {
      walls: [{ ...WALL, lengthMm: 5000 }],
      placements: [onWall('ancho', 0), onWall('otro', 3780)],
    };
    const entries = copySelectionToClipboard({ layout, footprints, keys });
    expectClean(
      pasteClipboardCommand({ layout, items, footprints, entries, cursorByWall: { w1: 4980 } }),
      sizes,
    );
  });

  it('duplicar dos islas anchas', () => {
    const layout = layoutOf(island('ancho', 0, 0), island('otro', 0, 1000));
    expectClean(duplicateSelectionCommand({ layout, items, footprints, keys }), sizes);
  });
});

describe('#1851 P3 — comandos de muro con otra elevación intercalada', () => {
  const sizes = {
    a: [600, 580], b: [600, 580], c: [600, 580], fijo: [600, 580], alacena: [300, 320],
  } as const;
  const footprints = footprintsOf(sizes);

  it('Alinear detecta el choque', () => {
    const layout = layoutOf(
      onWall('a', 0), onWall('b', 2000), onWall('fijo', 900), onWall('alacena', 700, 'wall'),
    );
    expect(
      compactSelectionOnWallCommand({ layout, footprints, keys: ['a#0', 'b#0'] }),
    ).toMatchObject({ ok: false, reason: 'overlap' });
  });

  it('Distribuir detecta el choque', () => {
    const layout = layoutOf(
      onWall('a', 0), onWall('b', 620), onWall('c', 4000),
      onWall('fijo', 2300), onWall('alacena', 2100, 'wall'),
    );
    expect(
      distributeSelectionCommand({ layout, footprints, keys: ['a#0', 'b#0', 'c#0'], axis: 'wall' }),
    ).toMatchObject({ ok: false, reason: 'overlap' });
  });

  it('Centrar detecta el choque', () => {
    const layout = layoutOf(
      onWall('a', 0), onWall('fijo', 3000), onWall('alacena', 2800, 'wall'),
    );
    expect(
      centerSelectionOnWallCommand({ layout, footprints, keys: ['a#0'] }),
    ).toMatchObject({ ok: false, reason: 'overlap' });
  });

  it('un mueble ancho que cubre a varios no se escapa por no ser vecino directo', () => {
    const wide = { ...sizes, fijo: [3000, 580] as const };
    const layout = layoutOf(
      onWall('fijo', 1000), onWall('alacena', 2000, 'wall'), onWall('a', 5000),
    );
    expect(
      centerSelectionOnWallCommand({ layout, footprints: footprintsOf(wide), keys: ['a#0'] }),
    ).toMatchObject({ ok: false, reason: 'overlap' });
  });

  it('un choque ajeno, anterior al comando, no lo bloquea', () => {
    const layout = layoutOf(onWall('fijo', 4800), onWall('c', 5000), onWall('a', 0), onWall('b', 1000));
    const result = compactSelectionOnWallCommand({ layout, footprints, keys: ['a#0', 'b#0'] });
    expect(result.ok).toBe(true);
  });
});
