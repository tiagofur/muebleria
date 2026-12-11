import { describe, expect, it } from 'vitest';
import {
  applyDrawerFamilyEdit,
  drawerFamilyChangedMinimums,
  drawerFamilyEditDraft,
  drawerFamilyEditFromDraft,
  rebaseDrawerFamilyEditDraft,
  removeDrawerFamilyHeight,
  validateDrawerFamilyEdit,
  type DrawerFamilyEditDraft,
} from './drawerFamilyEdit';
import type { Agregado, Hardware } from './types';

// #1633 «Editar familia»: borrador desde el catálogo, mismas reglas que el
// servidor y la edición aplicada al ensamble (orden, etiquetas, mínimos).

const kit = (id: string, code: string, costPerUnit: number): Hardware =>
  ({ id, code, name: code, unit: 'set', costPerUnit, active: true }) as Hardware;
const hardware = [kit('kit-m', 'SYS-M', 300), kit('kit-e', 'SYS-E', 420)];
const family: Agregado = {
  id: 'agr', code: 'SYS-CAJON', name: 'Cajón Sistema', active: true,
  externalDims: { width: 570, height: 209, depth: 530 },
  drawerSystem: { brand: 'Blum', line: 'Legrabox' },
  variantSets: [{ id: 'vs', dimension: 'height', variants: [
    { nominalDimensionMm: 108, hardwareId: 'kit-m', commercialKitHardwareId: 'kit-m' },
    { nominalDimensionMm: 209, hardwareId: 'kit-e', commercialKitHardwareId: 'kit-e', label: 'E', backHeightMm: 185 },
  ] }],
} as Agregado;

function draftOf(): DrawerFamilyEditDraft {
  const r = drawerFamilyEditDraft(family, hardware);
  if (!('draft' in r)) throw new Error(r.blocked);
  return r.draft;
}

describe('#1633 drawerFamilyEditDraft', () => {
  it('arma el borrador: etiqueta efectiva (108 legado = M), trasera y precio del juego', () => {
    const d = draftOf();
    expect(d).toMatchObject({ name: 'Cajón Sistema', brand: 'Blum', line: 'Legrabox' });
    expect(d.heights.map((h) => [h.kitCode, h.label, h.khMinMm, h.backHeightMm, h.kitCostPerUnit])).toEqual([
      ['SYS-M', 'M', '108', '', '300'],
      ['SYS-E', 'E', '209', '185', '420'],
    ]);
  });

  it('bloquea una familia con una altura sin juego en el catálogo', () => {
    const r = drawerFamilyEditDraft(family, [hardware[0]!]);
    expect(r).toEqual({ blocked: expect.stringContaining('La altura E apunta a un juego que ya no está') });
  });

  it('bloquea un ensamble que no es familia', () => {
    const r = drawerFamilyEditDraft({ ...family, code: 'X', drawerSystem: undefined } as Agregado, hardware);
    expect('blocked' in r).toBe(true);
  });
});

describe('#1633 validateDrawerFamilyEdit', () => {
  it('un borrador sin cambios es válido', () => {
    expect(validateDrawerFamilyEdit(draftOf()).invalid).toBe(false);
  });

  it('marca cada campo con su problema: nombre, etiqueta y mínimo repetidos, trasera y precio', () => {
    const d = draftOf();
    const v = validateDrawerFamilyEdit({
      ...d,
      name: ' ',
      heights: [
        { ...d.heights[0]!, label: 'e', khMinMm: '209' },
        d.heights[1]!,
      ],
    });
    expect(v.invalid).toBe(true);
    expect(v.name).toBe('La familia necesita un nombre.');
    // La primera aparición es la válida; la que repite es la marcada.
    expect(v.heights[0]).toEqual({});
    expect(v.heights[1]).toMatchObject({
      label: 'Otra altura ya se llama «E».',
      khMinMm: expect.stringContaining('Otra altura ya tiene 209 mm'),
    });
    const lone = validateDrawerFamilyEdit({ ...d, heights: [{ ...d.heights[0]!, backHeightMm: '0', kitCostPerUnit: '-1', khMinMm: '' }] });
    expect(lone.heights[0]).toEqual({
      khMinMm: 'Tiene que ser mayor que 0 mm.',
      backHeightMm: 'Tiene que ser mayor que 0 mm, o dejalo vacío.',
      kitCostPerUnit: 'Escribí un precio (0 o más).',
    });
  });
});

describe('#1633 applyDrawerFamilyEdit', () => {
  it('reordena, reetiqueta, ajusta mínimos y trasera; la altura externa sigue al mayor', () => {
    const d = draftOf();
    const edited: DrawerFamilyEditDraft = {
      ...d,
      name: 'Legrabox',
      heights: [
        { ...d.heights[1]!, label: 'E alta', khMinMm: '212,5', backHeightMm: '' },
        { ...d.heights[0]!, backHeightMm: '90' },
      ],
    };
    expect(drawerFamilyChangedMinimums(edited)).toEqual(['E alta']);
    const edit = drawerFamilyEditFromDraft(edited)!;
    const next = applyDrawerFamilyEdit(family, edit)!;
    const variants = next.variantSets![0]!.variants;
    expect(variants.map((v) => [v.hardwareId, v.label, v.nominalDimensionMm, v.backHeightMm])).toEqual([
      ['kit-e', 'E alta', 212.5, undefined],
      ['kit-m', 'M', 108, 90],
    ]);
    expect(next.name).toBe('Legrabox');
    expect(next.externalDims?.height).toBe(213);
    expect(edit.heights.map((h) => h.kitCostPerUnit)).toEqual([420, 300]);
  });

  it('rechaza alturas que no son las de la familia', () => {
    const edit = drawerFamilyEditFromDraft(draftOf())!;
    expect(applyDrawerFamilyEdit(family, { ...edit, heights: edit.heights.slice(0, 1) })).toBeNull();
  });
});

describe('#1633 rebaseDrawerFamilyEditDraft', () => {
  it('conserva lo que el usuario cambió, toma lo fresco en lo que no tocó, suma y suelta alturas', () => {
    const base = draftOf();
    const typed = {
      ...base,
      name: 'Mi nombre',
      heights: [{ ...base.heights[1]!, label: 'E2' }, { ...base.heights[0]!, kitCostPerUnit: '999' }],
    };
    const freshFamily = {
      ...family,
      name: 'Nombre de otro',
      drawerSystem: { brand: 'Häfele' },
      variantSets: [{ id: 'vs', dimension: 'height', variants: [
        { nominalDimensionMm: 110, hardwareId: 'kit-m', commercialKitHardwareId: 'kit-m', label: 'M2' },
        { nominalDimensionMm: 146, hardwareId: 'kit-k', commercialKitHardwareId: 'kit-k', label: 'K' },
      ] }],
    } as Agregado;
    const r = drawerFamilyEditDraft(freshFamily, [...hardware, kit('kit-k', 'SYS-K', 350)]);
    if (!('draft' in r)) throw new Error(r.blocked);
    const rebased = rebaseDrawerFamilyEditDraft(typed, base, r.draft);
    expect(rebased.name).toBe('Mi nombre');
    expect(rebased.brand).toBe('Häfele');
    // M: el precio escrito se conserva; etiqueta y mínimo (no tocados) son los frescos.
    expect(rebased.heights.map((h) => [h.kitCode, h.label, h.khMinMm, h.kitCostPerUnit, h.originalKhMinMm])).toEqual([
      ['SYS-M', 'M2', '110', '999', 110],
      ['SYS-K', 'K', '146', '350', 146],
    ]);
  });
});

describe('#1633 removeDrawerFamilyHeight', () => {
  it('quita la altura por su juego y baja la altura externa al mayor mínimo restante', () => {
    const r = removeDrawerFamilyHeight(family, 'kit-e');
    if (!('agregado' in r)) throw new Error(r.error);
    expect(r.agregado.variantSets![0]!.variants.map((v) => v.commercialKitHardwareId)).toEqual(['kit-m']);
    expect(r.agregado.externalDims).toEqual({ width: 570, height: 108, depth: 530 });
    // La entrada no se muta.
    expect(family.variantSets![0]!.variants).toHaveLength(2);
  });

  it('una altura que no es de la familia es mismatch; la única altura no se quita', () => {
    expect(removeDrawerFamilyHeight(family, 'otro')).toEqual({ error: 'mismatch' });
    const one = removeDrawerFamilyHeight(family, 'kit-e');
    if (!('agregado' in one)) throw new Error(one.error);
    expect(removeDrawerFamilyHeight(one.agregado, 'kit-m')).toEqual({ error: 'last' });
  });
});
