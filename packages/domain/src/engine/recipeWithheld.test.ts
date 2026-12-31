import { describe, expect, it } from 'vitest';
import type { Catalog, Module } from '../types';
import { resolveBom } from './bom';

describe('resolveBom sin la receta (#454)', () => {
  it('avisa en vez de armar un mueble vacío', () => {
    const module = { id: 'm', code: 'M1', name: 'Bajo', hardwareLines: [], recipeWithheld: true } as unknown as Module;
    const catalog = { materials: [], edges: [], hardware: [], optionGroups: [], modules: [module] } as unknown as Catalog;
    expect(() => resolveBom(module, {}, catalog)).toThrow('La receta de "Bajo" (M1) es de tu fábrica');
  });
});
