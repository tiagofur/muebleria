import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import {
  formatPlanDate,
  parseSvg,
  pdfSafeText,
  planSheetFooterCells,
  planSheetPdfExport,
  sheetTransform,
  type PlanSheetPdfFooter,
} from './planSheetPdfExport';

// #1673 PS-10 — the plan PDF: SVG parsing, exact scale, title block readback.

function inflatedStreams(bytes: Uint8Array): string[] {
  const raw = Buffer.from(bytes).toString('latin1');
  const out: string[] = [];
  for (const m of raw.matchAll(/stream\r?\n([\s\S]*?)endstream/g)) {
    try {
      out.push(inflateSync(Buffer.from(m[1]!, 'latin1')).toString('latin1'));
    } catch {
      /* fonts and other non-Flate streams */
    }
  }
  return out;
}

function pdfText(bytes: Uint8Array): string {
  const decode = (buf: Buffer): string => [...buf].map((b) => String.fromCharCode(b)).join('');
  return inflatedStreams(bytes)
    .flatMap((content) => [...content.matchAll(/<([0-9A-Fa-f\s]+)>\s*Tj/g)].map((m) => decode(Buffer.from(m[1]!.replace(/\s+/g, ''), 'hex'))))
    .join('|');
}

/** Straight segments drawn with `x y m x y l` (drawLine), in pt. */
function pdfLines(bytes: Uint8Array): { len: number; dx: number; dy: number }[] {
  return inflatedStreams(bytes).flatMap((content) =>
    [...content.matchAll(/(-?[\d.]+) (-?[\d.]+) m\s+(-?[\d.]+) (-?[\d.]+) l/g)].map((m) => {
      const dx = Number(m[3]) - Number(m[1]);
      const dy = Number(m[4]) - Number(m[2]);
      return { len: Math.hypot(dx, dy), dx, dy };
    }),
  );
}

// A wall (3600 mm) with its total dimension line, as the screen renders it.
const SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-500 -1000 4600 1600" data-scale="20">',
  '<polygon class="plan-sheet__wall" points="0,0 3600,0 3600,150 0,150"></polygon>',
  '<g class="plan-sheet__chain plan-sheet__chain--total"><g class="plan-sheet__chain-segment">',
  '<line x1="0" y1="560" x2="3600" y2="560"></line>',
  '<text x="1800" y="600" font-size="44" text-anchor="middle" dominant-baseline="middle">3 600</text>',
  '</g></g>',
  '<g class="plan-sheet__footprint" data-elevation="floor"><title>BAJ-600 (de piso)</title>',
  '<polygon class="plan-sheet__footprint-box" points="0,0 600,0 600,-560 0,-560" fill="var(--success-500, #16a34a)" stroke="var(--success-700, #15803d)"></polygon>',
  '<text class="plan-sheet__footprint-label" x="300" y="-280" font-size="44" text-anchor="middle">BAJ&amp;600 &lt;izq&gt;</text>',
  '</g>',
  '</svg>',
].join('');

const FOOTER: PlanSheetPdfFooter = {
  projectName: 'Cocina Ramírez',
  customerName: 'Ana Ramírez',
  pinLabel: 'Liberación 2',
  isDraft: false,
  date: { label: 'Liberada', iso: '2026-11-28T15:30:00Z' },
  measureIntent: 'field',
};

describe('SVG del plano → PDF (#1673)', () => {
  it('parsea el markup de renderToStaticMarkup (atributos, entidades, anidado)', () => {
    const svg = parseSvg(SVG);
    expect(svg.attrs.viewBox).toBe('-500 -1000 4600 1600');
    const footprint = svg.children.find((c) => c.attrs.class === 'plan-sheet__footprint')!;
    expect(footprint.attrs['data-elevation']).toBe('floor');
    expect(footprint.children.find((c) => c.tag === 'text')!.text).toBe('BAJ&600 <izq>');
  });

  it('la escala es exacta: 3600 mm a 1:20 miden 180 mm en el papel', () => {
    const t = sheetTransform([-500, -1000, 4600, 1600], 20);
    expect(t.toScale).toBe(true);
    expect((t.x(3600) - t.x(0)) / (72 / 25.4)).toBeCloseTo(180, 6);
  });

  it('una hoja que no entra ni a la escala más gruesa se reduce y no declara escala', () => {
    expect(sheetTransform([0, 0, 1_000_000, 100], 20).toScale).toBe(false);
  });

  it('PDF de fixture: la cota total medida en el PDF vale 3600 / 20 mm', async () => {
    const bytes = await planSheetPdfExport({ sheets: [{ sheetId: 'plan:s', title: 'Planta · Cocina', spaceName: 'Cocina', scale: 20, svg: SVG }], footer: FOOTER });
    const expectedPt = (3600 / 20) * (72 / 25.4);
    const horizontal = pdfLines(bytes).filter((l) => Math.abs(l.dy) < 0.01);
    expect(horizontal.some((l) => Math.abs(l.len - expectedPt) < 0.05)).toBe(true);
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
  });

  it('readback del pie: proyecto, cliente, liberación exacta, fecha real, escala, medidas y hoja n/N', async () => {
    const sheet = { sheetId: 'plan:s', title: 'Planta · Cocina', spaceName: 'Cocina', scale: 20, svg: SVG };
    const text = pdfText(await planSheetPdfExport({ sheets: [sheet, { ...sheet, sheetId: 'wall:a', title: 'Elevación · Muro wall-a' }], footer: FOOTER }));
    for (const fragment of ['Proyecto', 'Cocina Ramírez', 'Ana Ramírez', 'Fijado a', 'Liberación 2', 'Liberada', '28/11/2026', 'Escala', '1:20', 'Tomadas en obra', 'Hoja', '1/2', '2/2', 'Planta · Cocina', 'Elevación · Muro wall-a', 'BAJ&600 <izq>']) {
      expect(text).toContain(fragment);
    }
    expect(text).not.toContain('BORRADOR');
  });

  it('sin fecha real dice «Sin fecha» (nunca un createdAt en su lugar) y el borrador se marca', async () => {
    const draft: PlanSheetPdfFooter = { ...FOOTER, pinLabel: 'Borrador', isDraft: true, date: null, measureIntent: null };
    const cells = planSheetFooterCells(draft, '1:50', 1, 3);
    expect(cells.find((c) => c.label === 'Fecha')!.value).toBe('Sin fecha');
    expect(cells.find((c) => c.label === 'Estado')!.value).toBe('Borrador');
    expect(cells.find((c) => c.label === 'Medidas')!.value).toBe('Sin dato');
    const text = pdfText(await planSheetPdfExport({ sheets: [{ sheetId: 'p', title: 'Planta', spaceName: 'Cocina', scale: 20, svg: SVG }], footer: draft }));
    expect(text).toContain('Sin fecha');
    expect(text).toContain('BORRADOR - no válido para fabricación ni instalación');
  });

  it('fechas y textos seguros para la fuente del PDF', () => {
    expect(formatPlanDate('2026-11-28T23:59:59Z')).toBe('28/11/2026');
    expect(formatPlanDate('no-es-fecha')).toBeNull();
    expect(pdfSafeText('Esquina wall-a → wall-b · 3 600 − 2')).toBe('Esquina wall-a -> wall-b · 3 600 - 2');
  });

  it('sin hojas no hay PDF; un SVG sin viewBox se rechaza', async () => {
    await expect(planSheetPdfExport({ sheets: [], footer: FOOTER })).rejects.toThrow('no tiene hojas');
    await expect(
      planSheetPdfExport({ sheets: [{ sheetId: 'x', title: 'X', spaceName: 'C', scale: 20, svg: '<svg></svg>' }], footer: FOOTER }),
    ).rejects.toThrow('viewBox');
  });
});
