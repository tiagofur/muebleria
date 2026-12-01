import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import type { PlanSceneInput } from '@granete/domain';
import { renderPlanPrintSheets } from '@granete/ui';
import { buildPlanSheetPdf, buildReleasedPlanPdf, planPdfFileName, planPdfFooter } from './exportPlanSheet';

// #1673 PS-10 — fixture scene → the screen's SVG sheets → PDF, read back.

const fixture = JSON.parse(readFileSync(resolve(__dirname, '../../../contracts/fixtures/planScene.contract.json'), 'utf-8')) as {
  valid: { name: string; scene: PlanSceneInput }[];
};
const scene = (name: string): PlanSceneInput => fixture.valid.find((tc) => tc.name.startsWith(name))!.scene;
const pinned = (s: PlanSceneInput): PlanSceneInput => ({
  ...s,
  isDraft: false,
  designRevisionId: '5b000000-0000-4000-8000-000000000009',
  roomGeometry: { ...s.roomGeometry, provenance: { measureIntent: 'field', capturedAt: '2026-10-01T09:00:00Z' } },
});

function streams(bytes: Uint8Array): string[] {
  const raw = Buffer.from(bytes).toString('latin1');
  return [...raw.matchAll(/stream\r?\n([\s\S]*?)endstream/g)].flatMap((m) => {
    try {
      return [inflateSync(Buffer.from(m[1]!, 'latin1')).toString('latin1')];
    } catch {
      return [];
    }
  });
}
const text = (bytes: Uint8Array): string =>
  streams(bytes)
    .flatMap((c) => [...c.matchAll(/<([0-9A-Fa-f\s]+)>\s*Tj/g)].map((m) => Buffer.from(m[1]!.replace(/\s+/g, ''), 'hex').toString('latin1')))
    .join('|');
const horizontalLines = (bytes: Uint8Array): number[] =>
  streams(bytes).flatMap((c) =>
    [...c.matchAll(/(-?[\d.]+) (-?[\d.]+) m\s+(-?[\d.]+) (-?[\d.]+) l/g)]
      .filter((m) => Math.abs(Number(m[4]) - Number(m[2])) < 0.01)
      .map((m) => Math.abs(Number(m[3]) - Number(m[1]))),
  );

const FACTS = { projectName: 'Cocina Ramírez', customerName: 'Ana Ramírez', pinnedLabel: 'Liberación 2', releasedAt: '2026-11-28T15:30:00Z' };

describe('PDF del plano desde el mismo SVG (#1673)', () => {
  it('una hoja por planta, muro, esquina y vista de isla, ambiente por ambiente', async () => {
    const result = await buildPlanSheetPdf(pinned(scene('L con isla')), 'installation', FACTS);
    if (!result.ok) throw new Error(result.message);
    // Cocina: planta + 2 muros + 1 esquina + 4 vistas de isla; Lavado: planta + 1 muro.
    expect(result.pages).toBe(10);
    expect((await PDFDocument.load(result.bytes)).getPageCount()).toBe(10);
    const t = text(result.bytes);
    for (const fragment of ['Planta · Cocina', 'Elevación · Muro wall-a', 'Esquina wall-a -> wall-b', 'Isla · Vista A', 'Isla · Vista D', 'Planta · Lavado', 'Hoja', '1/10', '10/10']) {
      expect(t).toContain(fragment);
    }
    expect(result.fileName).toBe('plano-cocina-ramírez-liberación-2.pdf');
  });

  it('readback del pie: proyecto, cliente, liberación, fecha real de la liberación, escala y medidas', async () => {
    const result = await buildPlanSheetPdf(pinned(scene('lineal')), 'production', FACTS);
    if (!result.ok) throw new Error(result.message);
    const t = text(result.bytes);
    for (const fragment of ['Cocina Ramírez', 'Ana Ramírez', 'Fijado a', 'Liberación 2', 'Liberada', '28/11/2026', 'Tomadas en obra', 'Escala']) {
      expect(t).toContain(fragment);
    }
    // The scene's own capture date never stands in for the release date.
    expect(t).not.toContain('01/10/2026');
  });

  it('escala verificada midiendo una cota: el total del muro A (3600 mm) mide 3600/escala en el papel', async () => {
    const s = pinned(scene('lineal'));
    const plan = renderPlanPrintSheets(s, 'production')[0]!;
    expect(plan.kind).toBe('plan');
    const result = await buildPlanSheetPdf(s, 'production', FACTS);
    if (!result.ok) throw new Error(result.message);
    expect(text(result.bytes)).toContain(`1:${plan.scale}`);
    const expectedPt = (3600 / plan.scale) * (72 / 25.4);
    expect(horizontalLines(result.bytes).some((len) => Math.abs(len - expectedPt) < 0.05)).toBe(true);
  });

  it('sin fecha de liberación dice «Sin fecha»; nunca usa otra fecha en su lugar', () => {
    const footer = planPdfFooter(pinned(scene('lineal')), { ...FACTS, releasedAt: null });
    expect(footer.date).toBeNull();
    expect(planPdfFooter(scene('lineal'), FACTS)).toMatchObject({ pinLabel: 'Borrador', isDraft: true, date: null });
  });

  it('un borrador no se imprime en un momento que exige revisión fijada; en Venta sí, marcado', async () => {
    const blocked = await buildPlanSheetPdf(scene('lineal'), 'production', FACTS);
    expect(blocked).toMatchObject({ ok: false });
    const sales = await buildPlanSheetPdf(scene('lineal'), 'sales', FACTS);
    if (!sales.ok) throw new Error(sales.message);
    expect(text(sales.bytes)).toContain('BORRADOR - no válido para fabricación ni instalación');
    expect(text(sales.bytes)).toContain('Sin fecha');
  });

  it('nombre de archivo sin caracteres raros', () => {
    expect(planPdfFileName('  Obra / Pérez #2 ', 'Revisión 5')).toBe('plano-obra-pérez-2-revisión-5.pdf');
  });
});

describe('documentos de producción desde la liberación (#1673)', () => {
  it('«Plano y elevaciones» imprime la escena de la liberación con su número y su fecha', async () => {
    const result = await buildReleasedPlanPdf('Cocina Ramírez', 'Ana Ramírez', {
      scene: pinned(scene('L con isla')),
      releaseNumber: 4,
      releasedAt: '2026-11-30T10:00:00Z',
    });
    if (!result.ok) throw new Error(result.message);
    const t = text(result.bytes);
    expect(t).toContain('Liberación 4');
    expect(t).toContain('30/11/2026');
    expect(t).toContain('Elevación · Muro wall-a');
    expect(result.fileName).toBe('plano-cocina-ramírez-liberación-4.pdf');
  });

  it('nunca imprime un borrador como si fuera de la liberación', async () => {
    const result = await buildReleasedPlanPdf('Cocina', null, { scene: scene('lineal'), releaseNumber: 1, releasedAt: '2026-11-30T10:00:00Z' });
    expect(result).toMatchObject({ ok: false });
  });
});
