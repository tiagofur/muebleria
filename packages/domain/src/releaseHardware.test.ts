import { describe, expect, it } from 'vitest';
import { buildAssemblySheets } from './assemblySheets';
import { generateHardwareList } from './engine/labels';
import { plantillaCatalogWithModules as catalog, plantillaProject as project } from './__fixtures__/plantillaDemo';
import { releaseHardwareList, type ReleaseHardwareView } from './releaseHardware';
import type { Catalog, Hardware } from './types';

// #1990 — a released obra lists what its release froze, never the live recipe.

const profile: Hardware = {
  ...catalog.hardware[0]!, id: 'gola-8006', code: 'GOLA-8006', name: 'Perfil gola', unit: 'meter', packageSize: 4, costPerUnit: 10,
};
const withGola: Catalog = { ...catalog, hardware: [...catalog.hardware, profile] };
const item = project.items[0]!;

const release: ReleaseHardwareView = {
  releaseId: 'P1',
  releaseNumber: 1,
  units: [
    { furnitureInstanceId: 'u1', projectItemId: item.id, lines: [{ hardwareId: profile.id, quantity: 0.8 }] },
    { furnitureInstanceId: 'u2', projectItemId: item.id, lines: [{ hardwareId: profile.id, quantity: 0.8 }] },
    { furnitureInstanceId: 'u3', projectItemId: 'otra-linea', lines: [{ hardwareId: profile.id, quantity: 3 }] },
  ],
  purchase: [{ hardwareId: profile.id, quantity: 8 }],
};

describe('releaseHardware (#1990)', () => {
  it('lista la gola liberada y lo que se pidió a Almacén, sin los herrajes de la receta viva', () => {
    expect(generateHardwareList(project, withGola).map((r) => r.code)).not.toContain('GOLA-8006');
    const rows = releaseHardwareList(release, withGola);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ code: 'GOLA-8006', purchaseQuantity: 8, purchasePackages: 2, lineCost: 80 });
    expect(rows[0]!.quantity).toBeCloseTo(4.6);
  });

  it('conserva lo pedido aunque después cambie el paquete del catálogo', () => {
    const repacked = { ...withGola, hardware: [{ ...profile, packageSize: 6 }] };
    const [row] = releaseHardwareList(release, repacked);
    expect(row!.purchaseQuantity).toBe(8);
    expect(row!.purchasePackages).toBeUndefined();
  });

  it('un ambiente lleva sólo sus muebles', () => {
    const [row] = releaseHardwareList(release, withGola, new Set([item.id]));
    expect(row).toMatchObject({ quantity: 1.6, purchaseQuantity: 4 });
  });

  it('nombra el problema si el herraje ya no está en el catálogo', () => {
    expect(() => releaseHardwareList(release, catalog)).toThrow('ya no está en el catálogo');
    expect(() => buildAssemblySheets(project, catalog, null, release)).toThrow('ya no está en el catálogo');
  });

  it('la hoja de armado lleva los muebles liberados con sus herrajes', () => {
    const added = { ...project, items: [...project.items, { ...item, id: 'agregado-despues' }] };
    const sheets = buildAssemblySheets(added, withGola, null, release);
    expect(sheets.map((s) => s.itemId)).toEqual([item.id]);
    expect(sheets[0]).toMatchObject({ quantity: 2, hardware: [{ code: 'GOLA-8006', quantity: 1.6 }] });
  });
});
