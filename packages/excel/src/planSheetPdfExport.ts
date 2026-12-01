/**
 * #1673 PS-10 (ADR-0011) — the plan PDF: the SAME SVG markup the screen
 * renders (`renderPlanPrintSheets` in @granete/ui), drawn with pdf-lib at the
 * exact standard scale each sheet was laid out for, one A4 landscape page per
 * sheet with a title block (pie de plano).
 *
 * The title block states only real facts: the exact revision/release label,
 * the real release (or revision publication) date — never a createdAt
 * standing in for it; a missing date reads «Sin fecha» — the scale, the
 * measure status and «Hoja n/N». Customer: the name only (no other PII).
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage, type RGB } from 'pdf-lib';

export interface PlanSheetPdfSheet {
  readonly sheetId: string;
  readonly title: string;
  readonly spaceName: string;
  /** Standard scale the SVG was laid out for (1:scale). */
  readonly scale: number;
  /** Root `<svg>` markup; viewBox in real mm. */
  readonly svg: string;
}

export type PlanSheetMeasureIntent = 'preliminary' | 'field' | 'approved' | 'fabrication';

export interface PlanSheetPdfFooter {
  readonly projectName: string;
  readonly customerName?: string | null;
  /** «Liberación 2», «Revisión 5» or «Borrador». */
  readonly pinLabel: string;
  readonly isDraft: boolean;
  /** The real event date: release (Liberada) or revision publication (Publicada). Null → «Sin fecha». */
  readonly date: { readonly label: 'Liberada' | 'Publicada'; readonly iso: string } | null;
  readonly measureIntent?: PlanSheetMeasureIntent | null;
}

export interface PlanSheetPdfInput {
  readonly sheets: readonly PlanSheetPdfSheet[];
  readonly footer: PlanSheetPdfFooter;
}

/* ---------- page layout (A4 landscape, mm → pt) ---------- */

const PT_PER_MM = 72 / 25.4;
export const PLAN_PDF_PAGE = { widthPt: 841.89, heightPt: 595.28 } as const;
/** Drawing area on paper (mm) — PLAN_PRINT_AREA_MM in @granete/domain. */
const AREA_MM = { left: 12, bottom: 40, width: 273, height: 150 } as const;
const FOOTER_MM = { left: 12, bottom: 10, width: 273, height: 24 } as const;

/* ---------- minimal SVG parser (our own renderToStaticMarkup output) ---------- */

export interface SvgNode {
  readonly tag: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: SvgNode[];
  text: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === '#') return String.fromCodePoint(code[1]?.toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10));
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

/** Parses well-formed SVG markup (double-quoted attributes, no CDATA). */
export function parseSvg(markup: string): SvgNode {
  const root: SvgNode = { tag: '#root', attrs: {}, children: [], text: '' };
  const stack: SvgNode[] = [root];
  const tokens = markup.replace(/<!--[\s\S]*?-->/g, '').match(/<\/?[^>]+>|[^<]+/g) ?? [];
  for (const token of tokens) {
    const parent = stack[stack.length - 1]!;
    if (token.startsWith('</')) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    if (token.startsWith('<')) {
      const selfClosing = token.endsWith('/>');
      const inner = token.slice(1, selfClosing ? -2 : -1).trim();
      const tag = inner.split(/\s/, 1)[0]!.toLowerCase();
      const attrs: Record<string, string> = {};
      for (const m of inner.matchAll(/([\w:-]+)="([^"]*)"/g)) attrs[m[1]!] = decodeEntities(m[2]!);
      const node: SvgNode = { tag, attrs, children: [], text: '' };
      parent.children.push(node);
      if (!selfClosing) stack.push(node);
      continue;
    }
    parent.text += decodeEntities(token);
  }
  const svg = root.children.find((c) => c.tag === 'svg');
  if (!svg) throw new Error('El plano no trae un <svg>.');
  return svg;
}

/* ---------- print styles (the screen CSS, in print terms) ---------- */

const INK = rgb(0.1, 0.1, 0.12);
const GREY = rgb(0.42, 0.44, 0.48);
const PAPER = rgb(1, 1, 1);
const INFO = rgb(0.012, 0.412, 0.631);
const BRAND = rgb(0.263, 0.22, 0.792);
const PLINTH = rgb(0.93, 0.93, 0.94);

function parseColor(value: string | undefined): RGB | null {
  if (!value || value === 'none') return null;
  const hex = value.match(/#([0-9a-f]{6}|[0-9a-f]{3})\b/i)?.[1];
  if (!hex) return null;
  const full = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex;
  return rgb(parseInt(full.slice(0, 2), 16) / 255, parseInt(full.slice(2, 4), 16) / 255, parseInt(full.slice(4, 6), 16) / 255);
}

interface PrintStyle {
  readonly fill: RGB | null;
  readonly stroke: RGB | null;
  readonly widthPt: number;
  readonly dash?: number[];
  readonly opacity: number;
  readonly text: RGB;
  readonly bold: boolean;
  readonly skip?: boolean;
}

interface Ctx {
  readonly classes: ReadonlySet<string>;
  readonly ancestorClasses: ReadonlySet<string>;
  readonly ancestorAttr: (name: string) => string | undefined;
}

function printStyle(node: SvgNode, ctx: Ctx): PrintStyle {
  const has = (c: string): boolean => ctx.classes.has(c);
  const under = (c: string): boolean => ctx.ancestorClasses.has(c);
  const base: PrintStyle = { fill: null, stroke: INK, widthPt: 0.5, opacity: 1, text: INK, bold: false };
  const attrFill = parseColor(node.attrs.fill);
  const attrStroke = parseColor(node.attrs.stroke);
  const attrDash = node.attrs['stroke-dasharray'] ? [3, 2] : undefined;
  const hanging = ctx.ancestorAttr('data-elevation') === 'wall';

  if (has('plan-sheet__wall')) return { ...base, fill: INK, stroke: INK };
  if (has('plan-sheet__opening-hole')) {
    const dashed = under('plan-sheet__opening--door') || under('plan-sheet__opening--pass');
    return { ...base, fill: PAPER, stroke: dashed ? GREY : null, dash: dashed ? [3, 2] : undefined };
  }
  if (has('plan-sheet__opening-line')) return { ...base, widthPt: 0.6 };
  if (has('plan-sheet__opening-label')) return { ...base, text: GREY };
  if (has('plan-sheet__footprint-box')) return { ...base, fill: attrFill, stroke: attrStroke, widthPt: 0.8, dash: attrDash, opacity: hanging ? 0.3 : 0.85 };
  if (has('plan-sheet__footprint-label')) return { ...base, text: hanging ? INFO : PAPER, bold: true };
  if (has('plan-sheet__front-leaf') || has('plan-sheet__front-pull')) return { ...base, widthPt: 0.7, opacity: hanging ? 0.55 : 1, dash: under('plan-sheet__front--door-undeclared') ? [1.5, 1.5] : undefined };
  if (has('plan-sheet__front-arc')) return { ...base, stroke: GREY, dash: [2, 1.5], opacity: hanging ? 0.55 : 1 };
  if (has('plan-sheet__plinth')) return { ...base, stroke: GREY, dash: [3, 1.5] };
  if (under('plan-sheet__chain')) return node.tag === 'text' ? { ...base, text: under('plan-sheet__chain--total') ? INK : GREY, bold: under('plan-sheet__chain--total') } : { ...base, stroke: GREY };
  if (under('plan-sheet__utility')) return node.tag === 'text' ? { ...base, text: INFO, bold: true } : { ...base, fill: PAPER, stroke: INFO, widthPt: 0.7 };
  if (under('plan-sheet__axis')) return node.tag === 'text' ? { ...base, text: BRAND, bold: true } : { ...base, fill: node.tag === 'circle' ? PAPER : null, stroke: BRAND, widthPt: 0.8 };

  const sideUnit = under('plan-side__unit--side') || under('plan-side__unit--back');
  if (has('plan-side__box')) return { ...base, fill: attrFill, stroke: attrStroke, widthPt: 0.8, opacity: sideUnit ? 0.35 : 0.85, dash: sideUnit ? [3, 2] : undefined };
  if (has('plan-side__label')) return { ...base, text: sideUnit ? INK : PAPER, bold: true };
  if (has('plan-side__front')) return { ...base };
  if (has('plan-side__front-swing')) return { ...base, widthPt: 0.6, dash: [3, 1.5] };
  if (has('plan-side__front-pull')) return { ...base, widthPt: 1 };
  if (has('plan-side__plinth')) return { ...base, fill: PLINTH, stroke: GREY };
  if (under('plan-side__opening')) return node.tag === 'text' ? { ...base, text: GREY } : { ...base, fill: PAPER, stroke: GREY, dash: [2, 1.5] };
  if (has('plan-side__floor') || has('plan-side__wall')) return { ...base, widthPt: 1 };
  if (under('plan-side__dimension')) return node.tag === 'text' ? { ...base } : { ...base, stroke: GREY };
  return base;
}

/* ---------- text ---------- */

/** Helvetica (WinAnsi) cannot encode every glyph the screen uses. */
export function pdfSafeText(text: string): string {
  return text
    .replace(/→/g, '->')
    .replace(/[−–—]/g, '-')
    .replace(/[   ]/g, ' ')
    .replace(/[^\x20-\x7E -ÿ·×]/g, '?');
}

/* ---------- drawing ---------- */

export interface SheetTransform {
  /** Paper pt per real mm. */
  readonly ptPerMm: number;
  readonly x: (mm: number) => number;
  readonly y: (mm: number) => number;
  /** False when even the coarsest scale did not fit (drawn reduced, no scale claim). */
  readonly toScale: boolean;
}

/** Where a sheet's viewBox lands on the page at its scale (centered in the drawing area). */
export function sheetTransform(viewBox: readonly [number, number, number, number], scale: number): SheetTransform {
  const [vx, vy, vw, vh] = viewBox;
  let ptPerMm = PT_PER_MM / scale;
  const areaW = AREA_MM.width * PT_PER_MM;
  const areaH = AREA_MM.height * PT_PER_MM;
  let toScale = true;
  const fit = Math.min(areaW / (vw * ptPerMm), areaH / (vh * ptPerMm));
  if (fit < 0.999) {
    ptPerMm *= fit;
    toScale = false;
  }
  const left = AREA_MM.left * PT_PER_MM + (areaW - vw * ptPerMm) / 2;
  const top = (AREA_MM.bottom + AREA_MM.height) * PT_PER_MM - (areaH - vh * ptPerMm) / 2;
  return { ptPerMm, x: (mm) => left + (mm - vx) * ptPerMm, y: (mm) => top - (mm - vy) * ptPerMm, toScale };
}

function drawNode(page: PDFPage, node: SvgNode, t: SheetTransform, fonts: { regular: PDFFont; bold: PDFFont }, ancestors: SvgNode[]): void {
  if (node.tag === 'title') return;
  const classes = new Set((node.attrs.class ?? '').split(/\s+/).filter(Boolean));
  const ancestorClasses = new Set(ancestors.flatMap((a) => (a.attrs.class ?? '').split(/\s+/).filter(Boolean)));
  const ancestorAttr = (name: string): string | undefined => [...ancestors, node].reverse().find((a) => a.attrs[name] !== undefined)?.attrs[name];
  const style = printStyle(node, { classes, ancestorClasses, ancestorAttr });
  const num = (name: string): number => Number(node.attrs[name] ?? 0);
  const border = style.stroke ? { borderColor: style.stroke, borderWidth: style.widthPt, borderDashArray: style.dash, borderOpacity: style.opacity } : {};
  const fill = style.fill ? { color: style.fill, opacity: style.opacity } : {};

  switch (node.tag) {
    case 'line':
      if (style.stroke) {
        page.drawLine({
          start: { x: t.x(num('x1')), y: t.y(num('y1')) },
          end: { x: t.x(num('x2')), y: t.y(num('y2')) },
          thickness: style.widthPt,
          color: style.stroke,
          dashArray: style.dash,
          opacity: style.opacity,
        });
      }
      return;
    case 'rect': {
      const x = num('x');
      const y = num('y');
      const w = num('width');
      const h = num('height');
      if (w <= 0 || h <= 0) return;
      page.drawRectangle({ x: t.x(x), y: t.y(y + h), width: w * t.ptPerMm, height: h * t.ptPerMm, ...fill, ...border });
      return;
    }
    case 'circle':
      page.drawCircle({ x: t.x(num('cx')), y: t.y(num('cy')), size: num('r') * t.ptPerMm, ...fill, ...border });
      return;
    case 'polygon':
    case 'polyline': {
      const points = (node.attrs.points ?? '')
        .trim()
        .split(/\s+/)
        .map((pair) => pair.split(',').map(Number) as [number, number])
        .filter((p) => p.length === 2 && p.every(Number.isFinite));
      if (points.length < 2) return;
      // drawSvgPath draws y-down from (x, y): feed page-top-down pt.
      const path =
        points.map(([px, py], i) => `${i === 0 ? 'M' : 'L'} ${t.x(px).toFixed(2)} ${(PLAN_PDF_PAGE.heightPt - t.y(py)).toFixed(2)}`).join(' ') +
        (node.tag === 'polygon' ? ' Z' : '');
      page.drawSvgPath(path, { x: 0, y: PLAN_PDF_PAGE.heightPt, ...(node.tag === 'polygon' ? fill : {}), ...border });
      return;
    }
    case 'text': {
      const content = pdfSafeText(node.text.trim());
      if (!content) return;
      const sizePt = Number(node.attrs['font-size'] ?? 10) * t.ptPerMm;
      if (sizePt < 2) return; // unreadable at this scale
      const font = style.bold ? fonts.bold : fonts.regular;
      const width = font.widthOfTextAtSize(content, sizePt);
      const anchor = node.attrs['text-anchor'];
      const baseline = node.attrs['dominant-baseline'];
      let x = t.x(num('x'));
      if (anchor === 'middle') x -= width / 2;
      else if (anchor === 'end') x -= width;
      let y = t.y(num('y'));
      if (baseline === 'middle' || baseline === 'central') y -= sizePt * 0.35;
      page.drawText(content, { x, y, size: sizePt, font, color: style.text, opacity: style.opacity });
      return;
    }
    default:
      for (const child of node.children) drawNode(page, child, t, fonts, node.tag === 'svg' ? ancestors : [...ancestors, node]);
  }
}

/* ---------- title block ---------- */

const MEASURE_COPY: Record<PlanSheetMeasureIntent, string> = {
  preliminary: 'Preliminares (sin verificar)',
  field: 'Tomadas en obra',
  approved: 'Aprobadas',
  fabrication: 'De fabricación',
};

/** dd/mm/aaaa of an ISO instant (UTC calendar day, the server's clock). */
export function formatPlanDate(iso: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(date.getUTCDate())}/${pad(date.getUTCMonth() + 1)}/${date.getUTCFullYear()}`;
}

/** The title block cells of a sheet (also what the readback test asserts). */
export function planSheetFooterCells(footer: PlanSheetPdfFooter, scaleLabel: string, index: number, total: number): { label: string; value: string }[] {
  const date = footer.date ? formatPlanDate(footer.date.iso) : null;
  return [
    { label: 'Proyecto', value: footer.projectName },
    { label: 'Cliente', value: footer.customerName?.trim() || '—' },
    { label: footer.isDraft ? 'Estado' : 'Fijado a', value: footer.pinLabel },
    { label: footer.date ? footer.date.label : 'Fecha', value: date ?? 'Sin fecha' },
    { label: 'Escala', value: scaleLabel },
    { label: 'Medidas', value: footer.measureIntent ? MEASURE_COPY[footer.measureIntent] : 'Sin dato' },
    { label: 'Hoja', value: `${index}/${total}` },
  ];
}

const FOOTER_WEIGHTS = [3, 2.2, 1.6, 1.4, 1.1, 1.9, 0.8];

function drawFooter(page: PDFPage, cells: { label: string; value: string }[], fonts: { regular: PDFFont; bold: PDFFont }): void {
  const x0 = FOOTER_MM.left * PT_PER_MM;
  const y0 = FOOTER_MM.bottom * PT_PER_MM;
  const w = FOOTER_MM.width * PT_PER_MM;
  const h = FOOTER_MM.height * PT_PER_MM;
  page.drawRectangle({ x: x0, y: y0, width: w, height: h, borderColor: INK, borderWidth: 0.8 });
  const totalWeight = FOOTER_WEIGHTS.reduce((s, v) => s + v, 0);
  let x = x0;
  cells.forEach((cell, i) => {
    const cw = (w * (FOOTER_WEIGHTS[i] ?? 1)) / totalWeight;
    if (i > 0) page.drawLine({ start: { x, y: y0 }, end: { x, y: y0 + h }, thickness: 0.5, color: GREY });
    page.drawText(pdfSafeText(cell.label), { x: x + 5, y: y0 + h - 14, size: 7, font: fonts.regular, color: GREY });
    let value = pdfSafeText(cell.value);
    const maxWidth = cw - 10;
    while (value.length > 1 && fonts.bold.widthOfTextAtSize(value, 10) > maxWidth) value = `${value.slice(0, -4)}...`;
    page.drawText(pdfSafeText(value), { x: x + 5, y: y0 + 16, size: 10, font: fonts.bold, color: INK });
    x += cw;
  });
}

/** Builds the plan PDF: one A4 landscape page per sheet, in order. */
export async function planSheetPdfExport(input: PlanSheetPdfInput): Promise<Uint8Array> {
  if (input.sheets.length === 0) throw new Error('El plano no tiene hojas para imprimir.');
  const doc = await PDFDocument.create();
  doc.setTitle(pdfSafeText(`Plano — ${input.footer.projectName}`));
  doc.setCreator('Granete');
  const fonts = { regular: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold) };
  const total = input.sheets.length;
  input.sheets.forEach((sheet, index) => {
    const page = doc.addPage([PLAN_PDF_PAGE.widthPt, PLAN_PDF_PAGE.heightPt]);
    const svg = parseSvg(sheet.svg);
    const vb = (svg.attrs.viewBox ?? '').split(/[\s,]+/).map(Number);
    if (vb.length !== 4 || vb.some((v) => !Number.isFinite(v)) || vb[2]! <= 0 || vb[3]! <= 0) {
      throw new Error(`La hoja «${sheet.title}» no tiene un viewBox válido.`);
    }
    const t = sheetTransform(vb as [number, number, number, number], sheet.scale);
    // Header: sheet title, ambient and the draft warning.
    const headerY = (AREA_MM.bottom + AREA_MM.height + 6) * PT_PER_MM;
    page.drawText(pdfSafeText(sheet.title), { x: AREA_MM.left * PT_PER_MM, y: headerY, size: 13, font: fonts.bold, color: INK });
    page.drawText(pdfSafeText(`Ambiente: ${sheet.spaceName}`), { x: AREA_MM.left * PT_PER_MM, y: headerY - 13, size: 8, font: fonts.regular, color: GREY });
    if (input.footer.isDraft) {
      const warning = 'BORRADOR - no válido para fabricación ni instalación';
      const size = 9;
      page.drawText(pdfSafeText(warning), {
        x: (AREA_MM.left + AREA_MM.width) * PT_PER_MM - fonts.bold.widthOfTextAtSize(pdfSafeText(warning), size),
        y: headerY,
        size,
        font: fonts.bold,
        color: rgb(0.7, 0.33, 0.04),
      });
    }
    drawNode(page, svg, t, fonts, []);
    drawFooter(page, planSheetFooterCells(input.footer, t.toScale ? `1:${sheet.scale}` : 'Reducida (sin escala)', index + 1, total), fonts);
  });
  return doc.save();
}
