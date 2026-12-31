/**
 * #1435 — ofrecer otros modelos de juego en un agregado y elegirlos mueble por
 * mueble, sin reglas nuevas en el motor.
 */
import { describe, expect, it } from 'vitest';

import {
  agregadoKitModelCandidates,
  offerAgregadoKitModels,
  offeredAgregadoKitModels,
} from './agregadoKitModels';
import { resolveBom } from './engine/bom';
import type { Agregado, Catalog, Hardware, Module } from './types';

const at = { ref: 'min' as const, offsetMm: 0 };

function hw(id: string, extra: Partial<Hardware> = {}): Hardware {
  return { id, code: id.toUpperCase(), name: id, unit: 'piece', costPerUnit: 0, active: true, ...extra };
}

function member(hardwareId: string) {
  return {
    memberId: `m-${hardwareId}`,
    role: 'guia',
    source: { kind: 'fixed' as const, fixed: { hardwareId } },
    placement: { x: at, y: at, z: at },
    bomRole: 'included_in_kit' as const,
    actorMembership: 'body' as const,
  };
}

const drawer: Agregado = {
  id: 'agr',
  code: 'CAJ',
  name: 'Cajón',
  active: true,
  externalDims: { width: 500, height: 150, depth: 500 },
  commercialKitHardwareId: 'kit-a',
  rigidMembers: [member('a-guia'), member('tornillo')],
};

function catalogWith(overrides: Partial<Catalog> = {}): Catalog {
  return {
    materials: [],
    edges: [],
    optionGroups: [
      { id: 'og-ins', code: 'INS', name: 'Insertos', kind: 'hardware', required: false, optionIds: ['kit-inserto'], kitHardwareId: 'kit-b' },
    ],
    hardware: [
      hw('kit-a', { unit: 'set', costPerUnit: 100 }),
      hw('a-guia', { kitHardwareId: 'kit-a' }),
      hw('kit-b', { unit: 'set', costPerUnit: 250 }),
      hw('b-guia', { kitHardwareId: 'kit-b' }),
      hw('b-guia-vieja', { kitHardwareId: 'kit-b', active: false }),
      hw('kit-inserto', { unit: 'set' }),
      hw('kit-inactivo', { unit: 'set', active: false }),
      hw('tornillo'),
    ],
    agregados: [drawer],
    structures: [
      { id: 'st', code: 'ST', name: 'Cuerpo', agregados: [{ id: 'i1', agregadoId: 'agr', quantity: 2, layoutDirection: 'vertical' }] },
    ],
    modules: [
      { id: 'mod', code: 'MOD', name: 'Cajonera', structureId: 'st', hardwareLines: [], externalDims: { width: 600, height: 720, depth: 560 } },
    ],
    ...overrides,
  } as unknown as Catalog;
}

function ids() {
  let n = 0;
  return () => `new-${++n}`;
}

function hardwareOf(catalog: Catalog, choices: Record<string, string>): string[] {
  return resolveBom(catalog.modules[0] as Module, choices, catalog).hardwareLines.flatMap((l) =>
    Array.from({ length: l.quantity }, () => l.hardwareId ?? ''),
  );
}

describe('offerAgregadoKitModels (#1435)', () => {
  const offer = (catalog: Catalog, chargeKit = true, kitIds = ['kit-b']) =>
    offerAgregadoKitModels(catalog, { agregadoId: 'agr', kitIds, chargeKit }, ids());

  it('sólo ofrece juegos activos que no sean insertos ni el juego actual', () => {
    expect(agregadoKitModelCandidates(catalogWith(), drawer).map((h) => h.id)).toEqual(['kit-b']);
  });

  it('cada mueble elige su juego y paga uno por cajón; sin elección sigue el original', () => {
    const next = offer(catalogWith());
    const group = next.optionGroups.find((g) => g.kind === 'agregado')!;
    const model = next.agregados!.find((a) => a.id !== 'agr')!;

    expect(group).toMatchObject({ code: 'MODELO-CAJ', required: false, optionIds: ['agr', model.id] });
    expect(next.structures![0]!.agregados![0]!.optionRole).toBe('MODELO-CAJ');
    expect(next.structures![0]!.revision).toBe(2);
    expect(hardwareOf(next, {})).toEqual(['kit-a', 'kit-a']);
    expect(hardwareOf(next, { 'MODELO-CAJ': model.id })).toEqual(['kit-b', 'kit-b']);
  });

  it('el modelo monta las partes de su juego y conserva los herrajes sueltos', () => {
    const model = offer(catalogWith()).agregados![1]!;
    expect(model).toMatchObject({ code: 'CAJ-KIT-B', commercialKitHardwareId: 'kit-b' });
    expect(model.rigidMembers!.map((m) => m.source.fixed!.hardwareId)).toEqual(['tornillo', 'b-guia']);
  });

  it('sin la casilla no cambia el precio de nadie', () => {
    const next = offer(catalogWith(), false);
    const model = next.agregados![1]!;
    expect(next.agregados![0]).toBe(drawer);
    expect(hardwareOf(next, {})).toEqual([]);
    expect(hardwareOf(next, { 'MODELO-CAJ': model.id })).toEqual([]);
  });

  it('una receta que ya cobra su juego no lo cobra dos veces', () => {
    const charged: Agregado = {
      ...drawer,
      hardwareLines: [{ id: 'l1', quantity: 1, optionRole: 'FIXED', hardwareId: 'kit-a' }],
    };
    const next = offer(catalogWith({ agregados: [charged] }));
    expect(hardwareOf(next, {})).toEqual(['kit-a', 'kit-a']);
    expect(hardwareOf(next, { 'MODELO-CAJ': next.agregados![1]!.id })).toEqual(['kit-b', 'kit-b']);
  });

  it('un cajón cobra su juego sin la casilla, y cada modelo el suyo (#1969)', () => {
    const base = catalogWith();
    const next = offer(
      { ...base, hardware: base.hardware.map((h) => (h.id === 'kit-a' ? { ...h, previewShape: 'slide' as const } : h)) },
      false,
    );
    expect(next.agregados![0]).toBe(drawer);
    expect(hardwareOf(next, {})).toEqual(['kit-a', 'kit-a']);
    expect(hardwareOf(next, { 'MODELO-CAJ': next.agregados![1]!.id })).toEqual(['kit-b', 'kit-b']);
  });

  it('una colocación que ya elige por grupo suma los modelos a ESE grupo', () => {
    const base = catalogWith();
    const next = offer({
      ...base,
      optionGroups: [
        { id: 'og', code: 'CAJON', name: 'Cajón', kind: 'agregado', required: true, optionIds: ['agr'] },
      ],
      structures: [
        { ...base.structures![0]!, agregados: [{ agregadoId: 'agr', quantity: 1, optionRole: 'CAJON' }] },
      ],
    });
    expect(next.optionGroups).toHaveLength(1);
    expect(next.optionGroups[0]!.optionIds).toEqual(['agr', next.agregados![1]!.id]);
    expect(next.structures![0]!.revision).toBeUndefined();
  });

  it('una colocación sin grupo nunca hereda la elección de un grupo compartido', () => {
    const base = catalogWith();
    const next = offer({
      ...base,
      optionGroups: [
        { id: 'og', code: 'CAJON', name: 'Cajón', kind: 'agregado', required: true, optionIds: ['agr'] },
      ],
    });
    expect(next.structures![0]!.agregados![0]!.optionRole).toBe('MODELO-CAJ');
  });

  it('un mueble agregado después se suma a los modelos ya ofrecidos sin crear otros', () => {
    const first = offer(catalogWith());
    const later: Catalog = {
      ...first,
      modules: [
        ...first.modules,
        { ...first.modules[0]!, id: 'mod2', structureId: undefined, agregados: [{ agregadoId: 'agr', quantity: 1 }] },
      ],
    };
    expect(offeredAgregadoKitModels(later, later.agregados![0]!).pendingPlacements).toBe(true);
    const next = offer(later, true, []);
    expect(next.modules[1]!.agregados![0]!.optionRole).toBe('MODELO-CAJ');
    expect(next.agregados).toHaveLength(2);
    expect(next.optionGroups).toHaveLength(2);
    expect(() => offer(next, true, [])).toThrow('Elegí al menos un juego.');
  });

  it('rechaza agregados con variantes, sin juego, y juegos que ya no se ofrecen', () => {
    expect(() =>
      offer(catalogWith({ agregados: [{ ...drawer, variantSets: [{ id: 'v', variants: [] }] } as unknown as Agregado] })),
    ).toThrow('por medida');
    expect(() =>
      offer(catalogWith({ agregados: [{ ...drawer, commercialKitHardwareId: undefined }] })),
    ).toThrow('no tiene un juego');
    expect(() => offer(catalogWith(), true, ['kit-inactivo'])).toThrow('ya no está disponible');
  });
});
