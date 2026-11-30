import { describe, expect, it } from 'vitest';
import {
  placementCopyCount,
  placementsForCopy,
  rowCopyOfPart,
} from './hardwarePlacement';
import { collectPlacementHardwareCounts } from './engine/bom';
import { agregadoManualPlacementsForPart, manualPlacementsForPart } from './projectDrilling';
import type { Agregado, HardwarePlacement, ModuleComponentInstance } from './types';

// #1452: herraje distinto por copia en una fila repetida. Mismo contrato
// que Go (`placementsForCopy` / `placementCopyCount`): sin copyIndex el
// herraje va en todas las copias; dirigido, sólo en la suya; fuera de
// rango, falla cerrado.

const handle = (copyIndex?: number, face: HardwarePlacement['anchorFace'] = 'front'): HardwarePlacement => ({
  hardwareId: 'hw-handle',
  anchorFace: face,
  relativePosition: { xMm: 40, yMm: 300 },
  ...(copyIndex !== undefined ? { copyIndex } : {}),
});

describe('#1452 placementsForCopy / placementCopyCount', () => {
  it('un herraje sin copia va en todas; uno dirigido, sólo en la suya', () => {
    const rows = [handle(), handle(0), handle(1, 'back')];
    expect(placementsForCopy(rows, 0, 2, 'LAT').map((p) => p.anchorFace)).toEqual(['front', 'front']);
    expect(placementsForCopy(rows, 1, 2, 'LAT').map((p) => p.anchorFace)).toEqual(['front', 'back']);
  });

  it('una copia que la fila no tiene falla cerrado, nombrándola', () => {
    expect(() => placementsForCopy([handle(2)], 0, 2, 'LAT')).toThrow(/copia 3 de LAT/);
    expect(() => placementCopyCount(handle(-1), 2, 'LAT')).toThrow();
  });

  it('la demanda: dirigido compra 1, sin dirigir compra una por copia', () => {
    expect(placementCopyCount(handle(), 3, 'LAT')).toBe(3);
    expect(placementCopyCount(handle(1), 3, 'LAT')).toBe(1);
    const counts = collectPlacementHardwareCounts(
      [{ componentId: 'c-lat', quantity: 2, overrides: { hardwarePlacements: [handle(0), handle(1, 'back'), handle()] } }],
      {},
      'MOD',
    );
    expect(counts.get('hw-handle')).toBe(4);
  });
});

describe('#1452 rowCopyOfPart', () => {
  const rows = [
    { componentId: 'c-lat', quantity: 2, tag: 'a' },
    { componentId: 'c-piso', quantity: 1, tag: 'b' },
    { componentId: 'c-lat', quantity: 1, tag: 'c' },
  ];
  it('el número global de copia se reparte entre las filas del mismo componente en orden', () => {
    expect(rowCopyOfPart(rows, 'c-lat', 'st-c-lat-copy-1')).toMatchObject({ row: { tag: 'a' }, copyIndex: 1 });
    expect(rowCopyOfPart(rows, 'c-lat', 'st-c-lat-copy-2')).toMatchObject({ row: { tag: 'c' }, copyIndex: 0 });
    expect(rowCopyOfPart(rows, 'c-lat', 'st-c-lat-copy-3')).toBeNull();
    expect(rowCopyOfPart(rows, 'c-lat', 'c-lat')).toBeNull();
  });
});

describe('#1452 perforaciones: cada copia recibe sólo sus herrajes', () => {
  it('módulo: el costado izquierdo (copia 1) recibe el suyo, el derecho el espejado', () => {
    const lat: ModuleComponentInstance = {
      componentId: 'c-lat',
      quantity: 2,
      overrides: { hardwarePlacements: [handle(0), handle(1, 'back')] },
    };
    const scopes = { structure: [lat], module: [] };
    const left = manualPlacementsForPart([lat], 'st-c-lat-copy-0', scopes);
    const right = manualPlacementsForPart([lat], 'st-c-lat-copy-1', scopes);
    expect(left.map((p) => p.anchorFace)).toEqual(['front']);
    expect(right.map((p) => p.anchorFace)).toEqual(['back']);
  });

  it('módulo: sin dirigir se conserva el comportamiento histórico (todas las copias)', () => {
    const lat: ModuleComponentInstance = { componentId: 'c-lat', quantity: 2, overrides: { hardwarePlacements: [handle()] } };
    const scopes = { structure: [lat], module: [] };
    expect(manualPlacementsForPart([lat], 'st-c-lat-copy-0', scopes)).toHaveLength(1);
    expect(manualPlacementsForPart([lat], 'st-c-lat-copy-1', scopes)).toHaveLength(1);
  });

  it('agregado: la copia de la fila del agregado decide', () => {
    const agregado = {
      id: 'agr-caja',
      code: 'CAJA',
      name: 'Caja',
      components: [{ componentId: 'c-lat', quantity: 2, overrides: { hardwarePlacements: [handle(1)] } }],
    } as unknown as Agregado;
    const module = { agregados: [{ agregadoId: 'agr-caja', quantity: 1 }] };
    const first = agregadoManualPlacementsForPart('agr-agr-caja-u0-c-lat-copy-0', undefined, module as never, [agregado]);
    const second = agregadoManualPlacementsForPart('agr-agr-caja-u0-c-lat-copy-1', undefined, module as never, [agregado]);
    expect(first.placements).toHaveLength(0);
    expect(second.placements).toHaveLength(1);
  });
});
