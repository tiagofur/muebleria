import { describe, expect, it } from 'vitest';
import {
  RELEASE_LABELS_PROJECT_ID as PROJECT,
  RELEASE_LABELS_RELEASE_ID as P1,
  releaseLabelsFixture,
} from './__fixtures__/releaseLabels';
import { releaseCutRowsFromDemand } from './engineeringCuttingDemand';
import {
  moduleLabelQrFields,
  moduleLabelQrPayload,
  moduleLabelQrPayloadUrl,
  parsePieceLabelScan,
  pieceLabelQrFields,
  pieceLabelQrPayload,
  pieceLabelQrPayloadUrl,
} from './pieceLabelQr';
import { labelAuthorityOf, manufacturesProject } from './releaseAuthority';
import {
  labelLineage,
  labelNameWithCode,
  releaseLabelItemId,
  releaseLabelRefusal,
  releaseModuleLabels,
  releasePieceLabels,
} from './releaseLabels';
import type { Catalog, ModuleLabel, PieceLabel, Project } from './types';
import { moduleToZpl, pieceToZpl, type ZplSizePreset } from './zplLabels';

const content = releaseLabelsFixture();

describe('releasePieceLabels (#682)', () => {
  it('una etiqueta por pieza física, cada una con su identidad y su código de taller', () => {
    const labels = releasePieceLabels(content);
    expect(labels.map((l) => [l.workshopId, l.partCode, l.description])).toEqual([
      ['1-P01', 'COS', 'Costado'],
      ['1-P01-C2', 'COS', 'Costado'],
      ['1-P02', 'FON', 'Fondo'],
      ['2-P01', 'COS', 'Costado'],
      ['2-P01-C2', 'COS', 'Costado'],
      ['2-P02', 'FON', 'Fondo'],
    ]);
    expect(new Set(labels.map((l) => l.partInstanceId)).size).toBe(6);
    expect(labels.every((l) => l.quantity === 1 && l.partInstanceId?.startsWith(P1))).toBe(true);
    expect(labels[0]).toMatchObject({
      materialName: 'Melamina blanca',
      materialCode: 'TAB-1',
      thicknessMm: 18,
      cncRequired: true,
      edgeBandingInstruction: 'Encintar L1 con ABS blanco 1 mm (CAN-1)',
      release: { releaseNumber: 1, designRevisionNumber: 3 },
    });
  });

  it('los códigos son los mismos del plan de corte', () => {
    const catalog = {
      materials: [
        { id: 'mat-1', code: 'X', name: 'X' },
        { id: 'mat-2', code: 'Y', name: 'Y' },
      ],
      edges: [{ id: 'edge-1', code: 'Z', name: 'Z', thicknessMm: 1 }],
      modules: [],
    } as unknown as Catalog;
    const rows = releaseCutRowsFromDemand(content.demand, catalog);
    const firstCopies = releasePieceLabels(content).filter((l) => !l.workshopId?.includes('-C'));
    expect(firstCopies.map((l) => [l.workshopId, l.partCode, l.materialCode])).toEqual(
      rows.map((r) => [r.workshopId, r.partCode, r.materialCode]),
    );
  });

  it('una liberación anterior imprime los códigos congelados sin inventar nombres', () => {
    const older = {
      ...content,
      demand: {
        ...content.demand,
        units: content.demand.units.map((u) => ({ ...u, frozenModuleCode: null, frozenModuleName: null })),
      },
      units: content.units.map((u) => ({
        ...u,
        pieces: u.pieces.map((p) => ({
          ...p,
          material_name: null,
          edge_band_name: null,
          edge_band_thickness_mm: null,
        })),
      })),
    };
    const [first, , , second] = releasePieceLabels(older);
    expect(first).toMatchObject({ moduleCode: 'M1', moduleName: 'M1', materialName: 'TAB-1' });
    expect(second?.moduleCode).toBe('M2');
    expect(first?.edgeBandingInstruction).toBe('Encintar L1 con CAN-1');
    expect(labelNameWithCode(first!.materialName, first!.materialCode)).toBe('TAB-1');
  });

  it('un contenido incompleto se rechaza, nunca se imprime a medias', () => {
    const broken = {
      ...content,
      units: content.units.map((u) => ({
        ...u,
        pieces: u.pieces.map((p) => ({ ...p, part_instance_ids: p.part_instance_ids.slice(1) })),
      })),
    };
    expect(() => releasePieceLabels(broken)).toThrow(/incompletas/);
    expect(() => releaseModuleLabels({ ...content, units: [] }, PROJECT)).toThrow(/incompletas/);
  });
});

describe('releaseModuleLabels (#682)', () => {
  it('una etiqueta por mueble físico; el alcance no cambia la numeración', () => {
    const all = releaseModuleLabels(content, PROJECT);
    expect(all.map((l) => [l.factoryCode, l.packageIndex, l.totalPackages, l.moduleUnitId])).toEqual([
      ['GAB-01', 1, 2, content.units[0]!.unit_id],
      ['GAB-01-L2', 2, 2, content.units[1]!.unit_id],
    ]);
    expect(all[0]).toMatchObject({
      boardPartCount: 3,
      hardwareCount: 4,
      measuresLabel: '600×720×560 mm',
      projectName: 'Cocina Ana',
      customerName: 'Ana',
    });
    const scope = { itemIds: new Set(['item-2']) };
    expect(releaseModuleLabels(content, PROJECT, scope)).toEqual([all[1]]);
    expect(releasePieceLabels(content, scope).map((l) => l.workshopId)).toEqual([
      '2-P01',
      '2-P01-C2',
      '2-P02',
    ]);
  });
});

describe('QR v3 (#682)', () => {
  const piece = releasePieceLabels(content)[1]!;
  const unit = releaseModuleLabels(content, PROJECT)[1]!;

  it('identifica la pieza y el mueble exactos, también como enlace', () => {
    const fields = pieceLabelQrFields(piece, PROJECT);
    for (const raw of [pieceLabelQrPayload(fields), pieceLabelQrPayloadUrl(fields, { host: 'x.mx' })]) {
      expect(parsePieceLabelScan(raw)).toMatchObject({
        kind: 'payload',
        version: 3,
        fields: {
          projectId: PROJECT,
          workshopId: '1-P01-C2',
          partInstanceId: piece.partInstanceId,
          itemId: 'item-1',
          releaseNumber: 1,
          quantity: 1,
        },
      });
    }
    const unitFields = moduleLabelQrFields(unit);
    for (const raw of [moduleLabelQrPayload(unitFields), moduleLabelQrPayloadUrl(unitFields)]) {
      expect(parsePieceLabelScan(raw)).toMatchObject({
        kind: 'modulePayload',
        version: 3,
        fields: { moduleUnitId: unit.moduleUnitId, itemId: 'item-2', releaseNumber: 1 },
      });
    }
  });

  it('cabe en la etiqueta más chica (QR versión 13 o menor)', () => {
    // 331 bytes is the capacity of a version 13, level M symbol.
    expect(pieceLabelQrPayload(pieceLabelQrFields(piece, PROJECT)).length).toBeLessThan(331);
    expect(moduleLabelQrPayload(moduleLabelQrFields(unit)).length).toBeLessThan(420);
  });

  it('las etiquetas ya impresas se siguen leyendo igual', () => {
    expect(parsePieceLabelScan('{"v":2,"projectId":"p","module":"GAB","part":"A","qty":3,"rev":"2"}')).toMatchObject({
      version: 2,
      fields: { quantity: 3, revision: '2', releaseNumber: undefined },
    });
    expect(parsePieceLabelScan('{"v":2,"k":"mod","itemId":"i","fc":"GAB"}')).toMatchObject({ version: 2 });
    expect(parsePieceLabelScan('{"v":1,"module":"GAB"}')).toMatchObject({ version: 1 });
  });
});

describe('ZPL con liberación (#682)', () => {
  const withoutQr = (zpl: string) => zpl.split('\n').filter((line) => !line.includes('^BQN'));
  const presets: readonly ZplSizePreset[] = ['100x50', '100x150', '50x25'];

  it('conserva el diseño y suma solo la línea de la liberación', () => {
    const piece = releasePieceLabels(content)[0]!;
    const { release: _r, partInstanceId: _p, cncRequired: _c, itemId: _i, ...plain } = piece;
    const unit = releaseModuleLabels(content, PROJECT)[0]!;
    const { release: _r2, moduleUnitId: _u, ...plainUnit } = unit;
    for (const preset of presets) {
      const pairs: readonly [string, string][] = [
        [pieceToZpl(piece, preset), pieceToZpl(plain as PieceLabel, preset)],
        [moduleToZpl(unit, preset), moduleToZpl(plainUnit as ModuleLabel, preset)],
      ];
      for (const [released, legacy] of pairs) {
        const added = withoutQr(released).filter((line) => !withoutQr(legacy).includes(line));
        expect(added).toHaveLength(1);
        expect(added[0]).toContain('Lib. #1 | Diseño R3');
        expect(withoutQr(released).filter((line) => line !== added[0])).toEqual(withoutQr(legacy));
      }
    }
    expect(labelLineage(piece)).toBe('Lib. #1 · Diseño R3 · CNC');
    expect(labelLineage(plain as PieceLabel)).toBe('');
  });
});

describe('releaseLabelRefusal (#682)', () => {
  const scan = (label: PieceLabel, projectId = PROJECT) =>
    parsePieceLabelScan(pieceLabelQrPayload(pieceLabelQrFields(label, projectId)));
  const obra = (releaseId: string, releaseNumber: number) => ({
    id: PROJECT,
    resolvedProductionRelease: { source: 'canonical' as const, releaseId, releaseNumber },
  });
  const piece = releasePieceLabels(content)[0]!;

  it('solo rechaza la etiqueta reemplazada o de otra obra', () => {
    expect(releaseLabelRefusal(scan(piece), obra(P1, 1))).toBeNull();
    expect(releaseLabelRefusal(scan(piece), obra('otra', 2))).toContain(
      'Etiqueta de la liberación #1, reemplazada por la liberación #2',
    );
    expect(releaseLabelRefusal(scan(piece, 'p-ajeno'), obra(P1, 1))).toBe('Esta etiqueta es de otra obra.');
    expect(releaseLabelRefusal(parsePieceLabelScan('GAB-01'), obra(P1, 1))).toBeNull();
    const work = (releaseId: string) =>
      ({ releaseId, status: 'suspended', version: 2 }) as unknown as Project['releaseWork'];
    expect(releaseLabelRefusal(scan(piece), { ...obra(P1, 1), releaseWork: work(P1) })).toContain(
      'Trabajo suspendido',
    );
    expect(releaseLabelRefusal(scan(piece), { ...obra(P1, 1), releaseWork: work('otra') })).toBeNull();
    expect(releaseLabelRefusal(parsePieceLabelScan('{"v":2,"projectId":"z","module":"GAB"}'), obra(P1, 1))).toBeNull();
  });
});

describe('releaseLabelItemId (#682)', () => {
  const lines = [
    { itemId: 'item-1', moduleCode: 'GAB-01' },
    { itemId: 'item-2', moduleCode: 'GAB-01' },
    { itemId: 'item-3', moduleCode: 'HM100' },
  ];
  const itemOf = (label: PieceLabel) =>
    releaseLabelItemId(parsePieceLabelScan(pieceLabelQrPayload(pieceLabelQrFields(label, PROJECT))), lines);
  const second = releasePieceLabels(content)[3]!;

  it('lleva a la línea exacta aunque otra tenga el mismo código', () => {
    expect(itemOf(second)).toBe('item-2');
    expect(itemOf({ ...second, itemId: 'item-9' })).toBeNull();
  });

  it('sin línea solo acepta un código único y nunca uno parecido', () => {
    const { itemId: _i, ...unlinked } = second;
    expect(itemOf(unlinked)).toBeNull();
    expect(itemOf({ ...unlinked, moduleCode: 'HM100' })).toBe('item-3');
    expect(itemOf({ ...unlinked, moduleCode: 'M1' })).toBeNull();
    expect(releaseLabelItemId(parsePieceLabelScan('GAB-01'), lines)).toBeUndefined();
  });
});

describe('labelAuthorityOf (#682)', () => {
  it('la obra que fabrica otro taller no pide liberarla a quien solo la vende', () => {
    const shared = { organizationId: 'a', manufacturingOrganizationId: 'b' };
    expect(labelAuthorityOf({ ...shared, hasDigitalThreadContext: true })).toEqual({ kind: 'external' });
    expect(manufacturesProject(shared, 'b')).toBe(true);
    expect(manufacturesProject(shared, 'a')).toBe(false);
    expect(manufacturesProject({ organizationId: 'a' }, 'a')).toBe(true);
    expect(manufacturesProject({}, undefined)).toBe(false);
  });

  it('distingue liberación exacta, obra sin liberar y obra anterior', () => {
    expect(
      labelAuthorityOf({ resolvedProductionRelease: { source: 'canonical', releaseId: P1 } }),
    ).toEqual({ kind: 'release', releaseId: P1 });
    expect(labelAuthorityOf({ hasDigitalThreadContext: true, status: 'accepted' })).toEqual({ kind: 'blocked' });
    expect(labelAuthorityOf({ hasDigitalThreadContext: false, status: 'accepted' })).toEqual({ kind: 'live' });
  });
});
