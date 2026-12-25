/**
 * #1855 — Los comandos del plano controlan el choque contra TODO el plano:
 * isla contra muro, muro contra isla y muros que se cruzan en esquina.
 */
import { describe, expect, it } from 'vitest';
import {
  copySelectionToClipboard,
  duplicateSelectionCommand,
  pasteClipboardCommand,
  pasteRelativeCommand,
  type LayoutCommandResult,
} from './kitchenLayoutCommands';
import {
  alignSelectionCommand,
  centerSelectionOnWallCommand,
  compactSelectionOnWallCommand,
  distributeSelectionCommand,
} from './kitchenArrangementCommands';
import { nudgeSelectionCommand } from './kitchenPrecisionCommands';
import {
  layoutKitchenPlacements,
  placedModuleCollides,
  type KitchenFootprint,
} from './kitchenLayout';
import type { KitchenWall, ProjectItemPlacement, ProjectKitchenLayout } from './types';

const WALL_A: KitchenWall = { id: 'A', name: 'Muro A', lengthMm: 4000, angleDeg: 0 };
const WALL_B: KitchenWall = { id: 'B', name: 'Muro B', lengthMm: 3000, angleDeg: 90 };
const IDS = ['a', 'b', 'c', 'i', 'j'];
const items = IDS.map((id) => ({ id, moduleId: id, quantity: 1, optionChoices: {} }));
const footprints: KitchenFootprint[] = IDS.flatMap((itemId) =>
  [0, 1].map((instanceIndex) => ({ itemId, instanceIndex, width: 600, depth: 580, height: 720 })),
);

function onWall(
  itemId: string,
  offsetMm: number,
  wallId = 'A',
  elevation: ProjectItemPlacement['elevation'] = 'floor',
): ProjectItemPlacement {
  return { itemId, instanceIndex: 0, wallId, offsetMm, elevation };
}

function island(
  itemId: string,
  freeXMm: number,
  freeYMm: number,
  elevation: ProjectItemPlacement['elevation'] = 'floor',
): ProjectItemPlacement {
  return {
    itemId, instanceIndex: 0, wallId: '', offsetMm: 0, elevation,
    mode: 'free', freeXMm, freeYMm, freeYawDeg: 0,
  };
}

function plan(
  placements: readonly ProjectItemPlacement[],
  walls: readonly KitchenWall[] = [WALL_A],
): ProjectKitchenLayout {
  return { walls, placements };
}

function collisions(layout: ProjectKitchenLayout): string[] {
  const modules = layoutKitchenPlacements(layout, footprints).placements;
  return modules.flatMap((m, i) =>
    modules
      .slice(i + 1)
      .filter((peer) => placedModuleCollides(m, [peer]))
      .map((peer) => `${m.instanceKey}~${peer.instanceKey}`),
  );
}

function expectClean(res: LayoutCommandResult): ProjectKitchenLayout {
  expect(res).toMatchObject({ ok: true });
  if (!res.ok) throw new Error(res.message);
  expect(collisions(res.layout)).toEqual([]);
  return res.layout;
}

function expectOverlap(res: LayoutCommandResult, mentions: RegExp): void {
  expect(res).toMatchObject({ ok: false, reason: 'overlap' });
  if (!res.ok) expect(res.message).toMatch(mentions);
}

const duplicate = (layout: ProjectKitchenLayout, keys: string[]) =>
  duplicateSelectionCommand({ layout, items, footprints, keys });
const copy = (layout: ProjectKitchenLayout, keys: string[]) =>
  copySelectionToClipboard({ layout, keys, footprints });
const paste = (layout: ProjectKitchenLayout, keys: string[]) =>
  pasteClipboardCommand({ layout, items, footprints, entries: copy(layout, keys) });

const COPY_COMMANDS = [
  ['duplicar', duplicate],
  ['pegar', paste],
] as const;

describe.each(COPY_COMMANDS)('#1855 %s', (_name, run) => {
  it('una isla no cae sobre un mueble de muro: sigue a la próxima posición libre', () => {
    const next = expectClean(run(plan([onWall('a', 1000), island('i', 300, 100)]), ['i#0']));
    expect(next.placements.at(-1)).toMatchObject({ freeXMm: 1620, freeYMm: 100 });
  });

  it('saltea varios obstáculos seguidos sin salir del plano', () => {
    const next = expectClean(
      run(plan([onWall('a', 1000), onWall('b', 1700), island('i', 300, 100)]), ['i#0']),
    );
    expect(next.placements.at(-1)).toMatchObject({ freeXMm: 2320, freeYMm: 100 });
  });

  it('un mueble de muro no cae sobre una isla', () => {
    const next = expectClean(run(plan([onWall('a', 1000), island('i', 1620, 300)]), ['a#0']));
    expect(next.placements.at(-1)!.offsetMm).toBe(0);
  });

  it('un mueble de muro salta la isla cuando el único lugar está después', () => {
    const next = expectClean(run(plan([onWall('a', 0), island('i', 620, 300)]), ['a#0']));
    expect(next.placements.at(-1)!.offsetMm).toBe(1240);
  });

  it('aprovecha un lugar justo detrás de la isla antes de rechazar', () => {
    const wall = { ...WALL_A, lengthMm: 1820 };
    const next = expectClean(run(plan([onWall('a', 0), island('i', 620, 300)], [wall]), ['a#0']));
    expect(next.placements.at(-1)!.offsetMm).toBe(1220);
  });

  it('un mueble de muro no cae sobre el del muro vecino en la esquina', () => {
    const next = expectClean(
      run(plan([onWall('a', 2750), onWall('b', 0, 'B')], [WALL_A, WALL_B]), ['a#0']),
    );
    expect(next.placements.at(-1)!.offsetMm).toBe(0);
  });

  it('rechaza en español cuando la isla ocupa el único lugar', () => {
    const wall = { ...WALL_A, lengthMm: 1300 };
    const res = run(plan([onWall('a', 0), island('i', 650, 300)], [wall]), ['a#0']);
    expect(res).toMatchObject({ ok: false, reason: 'no-space' });
    if (!res.ok) expect(res.message).toMatch(/No queda lugar en Muro A/);
  });

  it('un choque ajeno y anterior no bloquea', () => {
    const layout = plan([onWall('a', 0), onWall('b', 2000), island('i', 2100, 100)]);
    const res = run(layout, ['a#0']);
    expect(res).toMatchObject({ ok: true });
    if (res.ok) expect(collisions(res.layout)).toEqual(collisions(layout));
  });

  it('un colgado puede quedar sobre una isla de piso', () => {
    const next = expectClean(
      run(plan([onWall('a', 1000, 'A', 'wall'), island('i', 1620, 100)]), ['a#0']),
    );
    expect(next.placements.at(-1)!.offsetMm).toBe(1620);
  });
});

describe('#1855 pegar al lado', () => {
  const run = (layout: ProjectKitchenLayout) =>
    pasteRelativeCommand({
      layout, items, footprints, entries: copy(layout, ['a#0']), refKey: 'a#0', side: 'right',
    });

  it('rechaza sobre una isla, sin buscar otro lugar', () => {
    expectOverlap(run(plan([onWall('a', 1000), island('i', 1620, 300)])), /una isla.*Usá Pegar/);
  });

  it('rechaza en la esquina contra el muro vecino', () => {
    expectOverlap(
      run(plan([onWall('a', 2750), onWall('b', 0, 'B')], [WALL_A, WALL_B])),
      /un mueble de Muro B/,
    );
  });
});

describe('#1855 organizar', () => {
  const on = (layout: ProjectKitchenLayout, keys: string[]) => ({ layout, footprints, keys });

  it('compactar no empuja un mueble sobre una isla', () => {
    const layout = plan([onWall('a', 0), onWall('b', 2000), island('i', 700, 300)]);
    expectOverlap(compactSelectionOnWallCommand(on(layout, ['a#0', 'b#0'])), /una isla/);
  });

  it('centrar no deja el mueble sobre una isla ni en la esquina ocupada', () => {
    const layout = plan([onWall('a', 0), island('i', 1800, 300)]);
    expectOverlap(centerSelectionOnWallCommand(on(layout, ['a#0'])), /una isla/);
    const short = { ...WALL_A, lengthMm: 1400 };
    const corner = plan([onWall('a', 0), onWall('b', 0, 'B')], [short, WALL_B]);
    expectOverlap(centerSelectionOnWallCommand(on(corner, ['a#0'])), /un mueble de Muro B/);
  });

  it('distribuir en muro no deja un mueble sobre una isla', () => {
    const layout = plan([
      onWall('a', 0), onWall('b', 700), onWall('c', 3000), island('i', 1700, 300),
    ]);
    expectOverlap(
      distributeSelectionCommand({ ...on(layout, ['a#0', 'b#0', 'c#0']), axis: 'wall' }),
      /una isla/,
    );
  });

  it('distribuir islas no deja una sobre un mueble de muro', () => {
    const layout = plan([
      onWall('a', 1500), island('i', 0, 100), island('j', 700, 100), island('c', 3000, 100),
    ]);
    expectOverlap(
      distributeSelectionCommand({ ...on(layout, ['i#0', 'j#0', 'c#0']), axis: 'x' }),
      /un mueble de Muro A/,
    );
  });

  it('alinear islas no deja una sobre un mueble de muro', () => {
    const layout = plan([onWall('a', 1000), island('i', 1000, 2000), island('j', 3000, 100)]);
    expectOverlap(
      alignSelectionCommand({ ...on(layout, ['i#0', 'j#0']), mode: 'front' }),
      /un mueble de Muro A/,
    );
  });
});

describe('#1855 mover', () => {
  const nudge = (
    layout: ProjectKitchenLayout,
    keys: string[],
    delta: { deltaWallMm?: number; deltaXMm?: number; deltaYMm?: number },
  ) => nudgeSelectionCommand({ layout, footprints, keys, ...delta });

  it('muro contra isla, isla contra muro y esquina', () => {
    const layout = plan([onWall('a', 1000), island('i', 1620, 300)]);
    expectOverlap(nudge(layout, ['a#0'], { deltaWallMm: 300 }), /una isla/);
    expectOverlap(nudge(layout, ['i#0'], { deltaXMm: -300 }), /un mueble de Muro A/);
    const corner = plan([onWall('a', 2750), onWall('b', 0, 'B')], [WALL_A, WALL_B]);
    expectOverlap(nudge(corner, ['a#0'], { deltaWallMm: 300 }), /un mueble de Muro B/);
  });

  it('selección mixta: el muro y la isla movidos tampoco chocan entre sí', () => {
    const layout = plan([onWall('a', 1000), island('i', 1700, 300)]);
    expectOverlap(nudge(layout, ['a#0', 'i#0'], { deltaWallMm: 300 }), /una isla/);
  });

  it('mueble a tope con la isla sigue siendo válido', () => {
    const layout = plan([onWall('a', 1000), island('i', 1620, 300)]);
    expectClean(nudge(layout, ['a#0'], { deltaWallMm: 20 }));
  });

  it('un choque previo del mueble movido se puede reducir pero no aumentar', () => {
    for (const layout of [
      plan([onWall('a', 1000), island('i', 1300, 300)]),
      plan([onWall('a', 1000), onWall('b', 1300)]),
    ]) {
      expect(nudge(layout, ['a#0'], { deltaWallMm: -10 })).toMatchObject({ ok: true });
      expect(nudge(layout, ['a#0'], { deltaWallMm: 10 })).toMatchObject({
        ok: false, reason: 'overlap',
      });
    }
  });

  it('un choque ajeno y anterior no bloquea', () => {
    const layout = plan([onWall('a', 0), onWall('b', 2000), island('i', 2100, 100)]);
    expect(nudge(layout, ['a#0'], { deltaWallMm: 100 })).toMatchObject({ ok: true });
  });
});

describe('#1855 plano con coordenadas negativas', () => {
  // Mismo plano corrido: el resolvedor normaliza al cuadrante positivo y eso
  // no puede cambiar ni el choque ni la posición de la copia.
  const shift = -5000;
  const wall = { ...WALL_A, originXMm: shift, originYMm: shift };
  const layout = plan([onWall('a', 1000), island('i', 300 + shift, 100 + shift)], [wall]);

  it.each(COPY_COMMANDS)('%s ubica la copia en el mismo lugar relativo', (_name, run) => {
    const next = expectClean(run(layout, ['i#0']));
    expect(next.placements.at(-1)).toMatchObject({
      freeXMm: 1620 + shift, freeYMm: 100 + shift,
    });
  });

  it('una isla que se mueve fuera del borde no oculta ni inventa choques', () => {
    const base = plan([onWall('a', 0), island('i', 0, 600)]);
    const move = (deltaXMm: number, deltaYMm: number) =>
      nudgeSelectionCommand({ layout: base, footprints, keys: ['i#0'], deltaXMm, deltaYMm });
    expectOverlap(move(-300, -300), /un mueble de Muro A/);
    expectClean(move(-700, -300));
  });
});

describe.each([90, 180, 270])('#1855 muro a %i°', (angleDeg) => {
  it.each(COPY_COMMANDS)('%s salta una isla que tapa el lugar siguiente', (_name, run) => {
    const wall = { ...WALL_A, angleDeg };
    // Isla con el yaw del muro: ocupa los offsets 620–1220, 300 mm adentro.
    const at = {
      90: [-300, 620], 180: [-620, -300], 270: [300, -620],
    }[angleDeg]!;
    const obstacle = { ...island('i', at[0]!, at[1]!), freeYawDeg: angleDeg };
    const next = expectClean(run(plan([onWall('a', 0), obstacle], [wall]), ['a#0']));
    expect(next.placements.at(-1)!.offsetMm).toBe(1240);
  });
});
