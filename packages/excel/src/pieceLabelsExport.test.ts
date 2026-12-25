import { describe, expect, it, vi } from 'vitest';
import QRCode from 'qrcode';
import { PDFDocument } from 'pdf-lib';
import { parsePieceLabelScan, ValidationError, type PieceLabel } from '@granete/domain';
import { pieceLabelsPdfExport } from './pieceLabelsExport';

const sampleLabel: PieceLabel = {
  moduleCode: 'MOD-GAB-01',
  moduleName: 'Gabinete 1 puerta',
  partCode: 'P01',
  description: 'Costado Derecho',
  quantity: 2,
  lengthMm: 720,
  widthMm: 560,
  materialCode: 'TAB-ARA-BLA',
  materialName: 'Arauco Blanco',
  edgeBandCode: 'CAN-05',
  edgeBandName: 'Canto Blanco',
  L1: true,
  L2: true,
  W1: false,
  W2: false,
  edgeBandingInstruction: 'Encintar L1 y L2 con Canto Blanco 0.5 mm (CAN-05)',
};

describe('pieceLabelsPdfExport (F046 / #96)', () => {
  it('writes a valid PDF with at least one page', async () => {
    const bytes = await pieceLabelsPdfExport({
      projectId: 'proj-demo',
      projectName: 'Cocina demo',
      customerName: 'Cliente Test',
      labels: [sampleLabel],
    });
    expect(bytes.byteLength).toBeGreaterThan(100);
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
  });

  it('splits many labels across pages', async () => {
    const labels = Array.from({ length: 8 }, (_, i) => ({
      ...sampleLabel,
      description: `Pieza ${i + 1}`,
      partCode: `P${String(i + 1).padStart(2, '0')}`,
    }));
    const bytes = await pieceLabelsPdfExport({
      projectId: 'proj-demo',
      projectName: 'Proyecto grande',
      labels,
    });
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(2);
  });

  it('rejects empty labels', async () => {
    await expect(
      pieceLabelsPdfExport({ projectId: 'p', projectName: 'X', labels: [] }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  async function qrPayloads(label: PieceLabel, perUnit: boolean): Promise<string[]> {
    const spy = vi.spyOn(QRCode, 'toDataURL');
    try {
      await pieceLabelsPdfExport({ projectId: 'p', projectName: 'X', labels: [label], perUnit });
      return spy.mock.calls.map((call) => String(call[0]));
    } finally {
      spy.mockRestore();
    }
  }

  it('#1850 E8: dos copias llevan QR distintos con el ID de taller del plan de corte', async () => {
    const payloads = await qrPayloads({ ...sampleLabel, workshopId: '1-P01' }, true);
    expect(payloads).toHaveLength(2);
    expect(new Set(payloads).size).toBe(2);
    expect(
      payloads.map((payload) => {
        const scan = parsePieceLabelScan(payload);
        return scan?.kind === 'payload' ? scan.fields.workshopId : null;
      }),
    ).toEqual(['1-P01', '1-P01-C2']);
  });

  it('#1850 E8: sin ID de taller las copias se distinguen por su número', async () => {
    const payloads = await qrPayloads(sampleLabel, true);
    expect(payloads.map((payload) => JSON.parse(payload).uIdx)).toEqual([1, 2]);
  });

  it('#1850 E8: una etiqueta por fila conserva el ID y la cantidad', async () => {
    const [payload] = await qrPayloads({ ...sampleLabel, workshopId: '1-P01' }, false);
    expect(JSON.parse(payload!)).toMatchObject({ piece: '1-P01', qty: 2 });
  });
});
