import { describe, expect, it } from 'vitest';
import type { Module, Project } from './types';
import { buildProductionElevations, groupProductionElevationsBySpace } from './productionElevations';
import { resolveWallFrames } from './kitchenLayout';

// #1666 PS-3 — frozen output of buildProductionElevations and
// resolveWallFrames, captured BEFORE they moved onto planScene: the
// migration must not change a single field.

const modules: Module[] = [
  { id: 'm1', code: 'GAB-01', name: 'Gabinete', active: true, externalDims: { width: 600, height: 720, depth: 560 }, boardParts: [], hardwareLines: [] } as unknown as Module,
  { id: 'm2', code: 'ALT-01', name: 'Alacena', active: true, externalDims: { width: 800, height: 720, depth: 350 }, boardParts: [], hardwareLines: [] } as unknown as Module,
  { id: 'm3', code: 'ISL-01', name: 'Isla', active: true, externalDims: { width: 1800, height: 900, depth: 900 }, boardParts: [], hardwareLines: [] } as unknown as Module,
];

const cocinaWalls = [
  { id: 'w1', lengthMm: 3200, angleDeg: 0, name: 'Muro A' },
  { id: 'w2', lengthMm: 2400, angleDeg: 90 },
];
const cocinaPlacements = [
  { itemId: 'i1', instanceIndex: 1, wallId: 'w1', offsetMm: 600, elevation: 'floor' as const },
  { itemId: 'i1', instanceIndex: 0, wallId: 'w1', offsetMm: 0, elevation: 'floor' as const, baseClearanceMm: 80 },
  { itemId: 'i2', instanceIndex: 0, wallId: 'w1', offsetMm: 0, elevation: 'wall' as const },
  { itemId: 'i4', instanceIndex: 0, wallId: 'w2', offsetMm: 300, elevation: 'floor' as const },
  { itemId: 'i3', instanceIndex: 0, wallId: '', offsetMm: 0, elevation: 'floor' as const, mode: 'free' as const, freeXMm: 900, freeYMm: 1500, freeYawDeg: 0 },
];

const project: Project = {
  id: 'p1',
  name: 'Cocina',
  customerId: 'c1',
  currency: 'MXN',
  marginFactor: 1.35,
  laborFixedCost: 0,
  status: 'accepted',
  items: [
    { id: 'i1', moduleId: 'm1', quantity: 3, optionChoices: {} },
    { id: 'i2', moduleId: 'm2', quantity: 2, optionChoices: {} },
    { id: 'i3', moduleId: 'm3', quantity: 1, optionChoices: {} },
    { id: 'i4', moduleId: 'm1', quantity: 1, optionChoices: {}, customDims: { widthMm: 450, heightMm: 720, depthMm: 560 } },
  ],
  kitchenLayout: {
    // Real store shape: the top level mirrors the active space.
    walls: cocinaWalls,
    placements: cocinaPlacements,
    baseClearanceMm: 120,
    wallCabinetZMm: 1450,
    activeSpaceId: 'space-cocina',
    spaces: [
      { id: 'space-cocina', name: 'Cocina', walls: cocinaWalls, placements: cocinaPlacements },
      {
        id: 'space-lavado',
        name: 'Lavado',
        walls: [{ id: 'w1', lengthMm: 1800, angleDeg: 180, originXMm: 4000, originYMm: 3000, name: 'Muro L' }],
        placements: [{ itemId: 'i2', instanceIndex: 1, wallId: 'w1', offsetMm: 100, elevation: 'wall' }],
      },
    ],
  },
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
} as unknown as Project;

describe('salida congelada de elevaciones (#1666)', () => {
  it('buildProductionElevations no cambia', () => {
    const result = buildProductionElevations(project, modules);
    expect(result).toMatchSnapshot();
    expect(groupProductionElevationsBySpace(result)).toMatchSnapshot();
  });

  it('resolveWallFrames no cambia', () => {
    expect(
      resolveWallFrames([
        { id: 'a', lengthMm: 3000.4, angleDeg: 0 },
        { id: 'b', lengthMm: 2400, angleDeg: 90, name: 'Muro B' },
        { id: 'c', lengthMm: 1200, angleDeg: 135 },
        { id: 'd', lengthMm: 0, angleDeg: Number.NaN, originXMm: 50, originYMm: -20 },
      ]),
    ).toMatchSnapshot();
  });
});
