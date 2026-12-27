import { afterEach, describe, expect, it, vi } from 'vitest';
import { PDFPage } from 'pdf-lib';
import QRCode from 'qrcode';
import {
  parsePieceLabelScan,
  releaseModuleLabels,
  releasePieceLabels,
  type ModuleLabel,
  type PieceLabel,
} from '@granete/domain';
import { RELEASE_LABELS_PROJECT_ID, releaseLabelsFixture } from '@granete/domain/fixtures';
import { moduleLabelsPdfExport } from './moduleLabelsExport';
import { pieceLabelsPdfExport } from './pieceLabelsExport';

/**
 * #682 — golden of what each PDF label says and where. The labels without a
 * release were captured with the exporters as they were before the lineage
 * existed: their layout must not move.
 */

const legacyPiece: PieceLabel = {
  moduleCode: 'GAB-01',
  moduleName: 'Gabinete base',
  workshopId: '1-P01',
  partCode: 'COS',
  description: 'Costado',
  quantity: 2,
  lengthMm: 720,
  widthMm: 560,
  materialCode: 'TAB-1',
  materialName: 'Melamina blanca',
  edgeBandCode: 'CAN-1',
  edgeBandName: 'ABS blanco',
  L1: true,
  L2: false,
  W1: false,
  W2: false,
  edgeBandingInstruction: 'Encintar L1 con ABS blanco 1 mm (CAN-1)',
};

const legacyModule: ModuleLabel = {
  itemId: 'i1',
  factoryCode: 'GAB-01',
  moduleCode: 'GAB-01',
  moduleName: 'Gabinete base',
  projectId: 'p1',
  projectName: 'Cocina Ana',
  customerName: 'Ana',
  packageIndex: 1,
  totalPackages: 2,
  unitIndex: 1,
  unitQuantity: 1,
  widthMm: 600,
  heightMm: 720,
  depthMm: 560,
  measuresLabel: '600×720×560 mm',
  spaceName: 'Cocina',
  wallName: 'Muro A',
  floorStatus: 'cut',
  boardPartCount: 3,
  hardwareCount: 4,
};

afterEach(() => vi.restoreAllMocks());

async function drawn(build: () => Promise<Uint8Array>) {
  const text = vi.spyOn(PDFPage.prototype, 'drawText');
  const image = vi.spyOn(PDFPage.prototype, 'drawImage');
  const qr = vi.spyOn(QRCode, 'toDataURL');
  await build();
  const at = (o: { x?: number; y?: number } = {}) => `${Math.round(o.x ?? 0)},${Math.round(o.y ?? 0)}`;
  const result = {
    texts: text.mock.calls.map(([value, o]) => `${at(o)} ${o?.size}pt ${value}`),
    images: image.mock.calls.map(([, o]) => `${at(o)} ${o?.width}x${o?.height}`),
    qr: qr.mock.calls.map((call) => String(call[0])),
  };
  vi.restoreAllMocks();
  return result;
}

const pieces = (labels: readonly PieceLabel[]) =>
  drawn(() => pieceLabelsPdfExport({ projectId: 'p1', projectName: 'Cocina Ana', customerName: 'Ana', labels }));
const modules = (labels: readonly ModuleLabel[]) =>
  drawn(() => moduleLabelsPdfExport({ projectId: 'p1', projectName: 'Cocina Ana', customerName: 'Ana', labels }));

describe('PDF de etiquetas sin liberación: diseño intacto (#682)', () => {
  it('pieza', async () => {
    const { texts, images } = await pieces([legacyPiece]);
    expect([...texts, ...images]).toMatchInlineSnapshot(`
      [
        "36,810 9pt Etiquetas — Cocina Ana",
        "256,810 8pt Ana",
        "44,779 10pt 1-P01 · COS · Costado",
        "44,766 8pt Módulo: GAB-01 — Gabinete base",
        "44,755 9pt Medida: 720 × 560 mm · Cant: 2",
        "44,743 8pt Material: Melamina blanca (TAB-1)",
        "44,732 9pt Encintado: Encintar L1 con ABS blanco 1 mm (CAN-1)",
        "499,686 52x52",
      ]
    `);
  });

  it('mueble', async () => {
    const { texts, images } = await modules([legacyModule]);
    expect([...texts, ...images]).toMatchInlineSnapshot(`
      [
        "36,810 9pt Etiquetas de Muebles / Bultos — Cocina Ana",
        "492,810 8pt Total bultos obra: 1",
        "46,777 12pt BULTO 1 DE 2",
        "478,778 9pt Obra: Cocina Ana",
        "46,748 13pt GAB-01 — Gabinete base",
        "46,732 10.5pt Medidas: 600×720×560 mm",
        "46,718 9.5pt Ambiente: Cocina · Muro: Muro A",
        "46,706 9pt Unidad 1 de 1 · Piezas: 3 · Herrajes: 4",
        "46,694 8.5pt Cliente: Ana",
        "465,627 6.5pt CONTROL DE DESPACHO",
        "461,636 88x88",
      ]
    `);
  });
});

describe('PDF de etiquetas de una liberación (#682)', () => {
  const content = releaseLabelsFixture();

  it('una por pieza física, con su linaje y su QR exacto', async () => {
    const labels = releasePieceLabels(content);
    const { texts, images, qr } = await pieces(labels);
    expect(texts.slice(2, 9)).toMatchInlineSnapshot(`
      [
        "44,779 10pt 1-P01 · COS · Costado",
        "44,766 8pt Módulo: GAB-01 — Gabinete base",
        "44,755 9pt Medida: 720 × 560 mm · Cant: 1",
        "44,743 8pt Material: Melamina blanca (TAB-1)",
        "44,732 9pt Encintado: Encintar L1 con ABS blanco 1 mm (CAN-1)",
        "44,720 8pt Lib. #1 · Diseño R3 · CNC",
        "44,649 10pt 1-P01-C2 · COS · Costado",
      ]
    `);
    expect(images).toHaveLength(6);
    expect(
      qr.map((raw) => {
        const scan = parsePieceLabelScan(raw);
        return scan?.kind === 'payload' ? scan.fields.partInstanceId : null;
      }),
    ).toEqual(labels.map((label) => label.partInstanceId));
  });

  it('una por mueble físico, con su linaje y su QR exacto', async () => {
    const labels = releaseModuleLabels(content, RELEASE_LABELS_PROJECT_ID);
    const { texts, images, qr } = await modules(labels);
    expect(texts.slice(2, 11)).toMatchInlineSnapshot(`
      [
        "46,777 12pt BULTO 1 DE 2",
        "478,778 9pt Obra: Cocina Ana",
        "46,748 13pt GAB-01 — Gabinete base",
        "46,732 10.5pt Medidas: 600×720×560 mm",
        "46,718 9.5pt Ambiente: Cocina · Muro: Muro A",
        "46,706 9pt Unidad 1 de 1 · Piezas: 3 · Herrajes: 4",
        "46,694 8.5pt Cliente: Ana",
        "46,682 8.5pt Lib. #1 · Diseño R3",
        "457,627 6.5pt CONTROL DE DESPACHO",
      ]
    `);
    expect(images).toHaveLength(2);
    expect(
      qr.map((raw) => {
        const scan = parsePieceLabelScan(raw);
        return scan?.kind === 'modulePayload' ? scan.fields.moduleUnitId : null;
      }),
    ).toEqual(labels.map((label) => label.moduleUnitId));
  });
});
