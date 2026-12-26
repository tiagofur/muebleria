import { describe, expect, it } from 'vitest';
import type { Project } from '@granete/domain';
import type {
  ProjectCommercialSummary,
  QuoteCommercialSnapshot,
  QuoteRevisionItem,
} from '@granete/storage';
import {
  buildRevisionLines,
  filterProjectsByCommercialStatus,
  formatCommercialSummaryBadge,
  formatLifecycleStatus,
  formatRevisionUnitDimensions,
  quotedLinePrices,
} from './quoteRevisionPresentation';

describe('quoteRevisionPresentation', () => {
  describe('formatLifecycleStatus', () => {
    it('translates lifecycle status values into Spanish UI copy', () => {
      expect(formatLifecycleStatus('active')).toBe('Activa');
      expect(formatLifecycleStatus('removed')).toBe('Retirada');
      expect(formatLifecycleStatus('cancelled')).toBe('Cancelada');
      expect(formatLifecycleStatus(undefined)).toBe('—');
      expect(formatLifecycleStatus('')).toBe('—');
    });
  });

  describe('formatRevisionUnitDimensions', () => {
    it('formats numeric widthMm, heightMm, depthMm into mm string', () => {
      expect(
        formatRevisionUnitDimensions({ widthMm: 650, heightMm: 720, depthMm: 560 }),
      ).toBe('650×720×560 mm');
    });

    it('tolerates alternative width, height, depth keys or numeric strings', () => {
      expect(
        formatRevisionUnitDimensions({ width: '600', height: 720, depth: 350 }),
      ).toBe('600×720×350 mm');
    });

    it('returns null when any dimension is missing or non-positive', () => {
      expect(formatRevisionUnitDimensions({ widthMm: 650, heightMm: 720 })).toBeNull();
      expect(formatRevisionUnitDimensions(null)).toBeNull();
      expect(formatRevisionUnitDimensions({ widthMm: 0, heightMm: 720, depthMm: 560 })).toBeNull();
    });
  });

  describe('buildRevisionLines', () => {
    const sampleSnapshot: QuoteCommercialSnapshot = {
      schema: 'granete.quote-commercial-snapshot.v1',
      capturedAt: '2026-09-10T12:00:00Z',
      currency: 'MXN',
      customer: { id: 'cust-1', name: 'Cliente A' },
      project: { id: 'prj-1', name: 'Obra 1' },
      breakdown: {
        materialsCost: 100,
        edgeTotal: 20,
        hardwareTotal: 30,
        directCost: 150,
        laborModular: 50,
        laborFixedCost: 50,
        marginFactor: 1.35,
        salePrice: 270,
      },
      lines: [
        {
          quoteLineId: 'line-1',
          quantity: 2,
          furnitureInstanceIds: ['fi-1', 'fi-2'],
          amounts: { materialsCost: 60, edgeTotal: 10, hardwareTotal: 15, directCost: 85, laborModular: 25, salePrice: 140 },
        },
        {
          quoteLineId: 'line-2',
          quantity: 1,
          furnitureInstanceIds: ['fi-3'],
          amounts: { materialsCost: 40, edgeTotal: 10, hardwareTotal: 15, directCost: 65, laborModular: 25, salePrice: 0 },
        },
      ],
      units: [
        {
          furnitureInstanceId: 'fi-1',
          quoteLineId: 'line-1',
          moduleCode: 'MOD-GAB-01',
          moduleName: 'Gabinete Bajo',
          lifecycleStatus: 'active',
          options: [{ groupCode: 'FRENTE', groupLabel: 'Frente', choiceId: 'mat-a', choiceLabel: 'Blanco' }],
        },
        {
          furnitureInstanceId: 'fi-2',
          quoteLineId: 'line-1',
          moduleCode: 'MOD-GAB-01',
          moduleName: 'Gabinete Bajo',
          lifecycleStatus: 'active',
          options: [{ groupCode: 'FRENTE', groupLabel: 'Frente', choiceId: 'mat-b', choiceLabel: 'Roble' }],
        },
        {
          furnitureInstanceId: 'fi-3',
          quoteLineId: 'line-2',
          moduleCode: 'MOD-ALAC-01',
          moduleName: 'Alacena',
          lifecycleStatus: 'active',
          options: [],
        },
      ],
    };

    // #1330: frozen opening provenance joined strictly by quoteLineId.
    const snapshotWithOpening = (): QuoteCommercialSnapshot => ({
      ...sampleSnapshot,
      openingBom: [
        {
          quoteLineId: 'line-1',
          unitQuantity: 1,
          lines: [
            { lineId: 'ol-1', memberKey: 'profile', hardwareId: 'hw-8006', profileId: 'profile.gola-l.8006', profileCode: 'GOLA-L-8006', profileVersion: 8, boundary: 'top', rule: 'interior_width', quantity: 0.764, unit: 'meter', cutLengthMm: 764 },
            { lineId: 'ol-2', memberKey: 'supports', hardwareId: 'hw-su116', profileId: 'profile.gola-l.8006', profileCode: 'GOLA-L-8006', profileVersion: 8, boundary: 'top', rule: 'per_length', quantity: 3, unit: 'piece' },
            { lineId: 'ol-3', memberKey: 'endCaps', hardwareId: 'hw-cap', profileId: 'profile.gola-l.8006', profileCode: 'GOLA-L-8006', profileVersion: 8, boundary: 'top', rule: 'per_exposed_end', quantity: 2, unit: 'piece' },
          ],
        },
        // A legacy entry frozen before #1330: no profileCode at all.
        {
          quoteLineId: 'line-2',
          unitQuantity: 1,
          lines: [
            { lineId: 'ol-4', memberKey: 'profile', hardwareId: 'hw-8006', profileId: 'profile.gola-l.8006', profileVersion: 7, boundary: 'top', rule: 'interior_width', quantity: 0.5, unit: 'meter' },
          ],
        },
      ],
    });

    const sampleItems: QuoteRevisionItem[] = [
      {
        furnitureInstanceId: 'fi-1',
        parameters: { widthMm: 600, heightMm: 720, depthMm: 560 },
        materialChoices: { FRENTE: 'mat-a' },
        lifecycleStatus: 'active',
      },
      {
        furnitureInstanceId: 'fi-2',
        parameters: { widthMm: 650, heightMm: 720, depthMm: 560 },
        materialChoices: { FRENTE: 'mat-b' },
        lifecycleStatus: 'active',
      },
      {
        furnitureInstanceId: 'fi-3',
        parameters: { widthMm: 800, heightMm: 720, depthMm: 350 },
        materialChoices: {},
        lifecycleStatus: 'active',
      },
    ];

    it('carries the frozen hardware finish through to the unit view (#1209)', () => {
      const finished: QuoteCommercialSnapshot = {
        ...sampleSnapshot,
        units: [
          {
            ...sampleSnapshot.units[0]!,
            options: [
              {
                groupCode: 'BISAGRA',
                groupLabel: 'Bisagras',
                choiceId: 'hw-bis',
                choiceLabel: 'Bisagra Blum',
                finishId: 'black-matte',
                finishLabel: 'Negro mate',
              },
            ],
          },
        ],
      };
      const result = buildRevisionLines(finished, sampleItems);
      const option = result[0]!.units[0]!.options[0]!;
      expect(option.finishId).toBe('black-matte');
      expect(option.finishLabel).toBe('Negro mate');
    });

    it('joins lines, units and items strictly by quoteLineId and furnitureInstanceId', () => {
      const result = buildRevisionLines(sampleSnapshot, sampleItems);
      expect(result).toHaveLength(2);

      const line1 = result[0]!;
      const line2 = result[1]!;
      expect(line1.quoteLineId).toBe('line-1');
      expect(line1.quantity).toBe(2);
      expect(line1.isMultiUnit).toBe(true);
      expect(line1.salePrice).toBe(140);
      expect(line1.units).toHaveLength(2);

      const u1 = line1.units[0]!;
      expect(u1.furnitureInstanceId).toBe('fi-1');
      expect(u1.dimensionsFormatted).toBe('600×720×560 mm');
      expect(u1.options[0]?.choiceLabel).toBe('Blanco');

      const u2 = line1.units[1]!;
      expect(u2.furnitureInstanceId).toBe('fi-2');
      expect(u2.dimensionsFormatted).toBe('650×720×560 mm');
      expect(u2.options[0]?.choiceLabel).toBe('Roble');

      expect(line2.quoteLineId).toBe('line-2');
      expect(line2.quantity).toBe(1);
      expect(line2.isMultiUnit).toBe(false);
      // Legitimate zero price is preserved when amounts are visible
      expect(line2.salePrice).toBe(0);
      expect(line2.units[0]?.dimensionsFormatted).toBe('800×720×350 mm');
    });

    it('maps salePrice to null when amountsVisible is false without converting to 0', () => {
      const result = buildRevisionLines(sampleSnapshot, sampleItems, { amountsVisible: false });
      expect(result).toHaveLength(2);
      // Hidden amounts must not show as $0.00
      expect(result[0]!.salePrice).toBeNull();
      expect(result[1]!.salePrice).toBeNull();
    });

    it('handles missing item parameters by showing null dimensions', () => {
      const result = buildRevisionLines(sampleSnapshot, []);
      expect(result[0]?.units[0]?.dimensionsFormatted).toBeNull();
    });

    it('faithfully preserves a single removed or cancelled unit with zero active quantity', () => {
      const terminalSnapshot: QuoteCommercialSnapshot = {
        ...sampleSnapshot,
        lines: [
          {
            quoteLineId: 'line-terminal',
            quantity: 0,
            furnitureInstanceIds: ['fi-term-1'],
            amounts: { materialsCost: 0, edgeTotal: 0, hardwareTotal: 0, directCost: 0, laborModular: 0, salePrice: 0 },
          },
        ],
        units: [
          {
            furnitureInstanceId: 'fi-term-1',
            quoteLineId: 'line-terminal',
            moduleCode: 'MOD-TERM-01',
            moduleName: 'Mueble Cancelado',
            lifecycleStatus: 'removed',
            options: [],
          },
        ],
      };
      const terminalItems: QuoteRevisionItem[] = [
        {
          furnitureInstanceId: 'fi-term-1',
          parameters: { widthMm: 500, heightMm: 720, depthMm: 400 },
          materialChoices: {},
          lifecycleStatus: 'removed',
        },
      ];

      const result = buildRevisionLines(terminalSnapshot, terminalItems);
      expect(result).toHaveLength(1);
      const line = result[0]!;
      expect(line.quantity).toBe(0);
      expect(line.isMultiUnit).toBe(false);
      expect(line.units).toHaveLength(1);
      expect(line.units[0]!.lifecycleStatus).toBe('removed');
      expect(line.units[0]!.dimensionsFormatted).toBe('500×720×400 mm');
    });

    it('#1330 une la procedencia de apertura congelada por quoteLineId', () => {
      const result = buildRevisionLines(snapshotWithOpening());
      const withOpening = result.find((l) => l.quoteLineId === 'line-1')!;
      expect(withOpening.openingProvenance).toEqual({
        profileCode: 'GOLA-L-8006',
        profileVersion: 8,
        membersSummary: 'perfil + 3 soportes + tapas',
      });

      // Legacy snapshot entry: no frozen code — the version still shows.
      const legacy = result.find((l) => l.quoteLineId === 'line-2')!;
      expect(legacy.openingProvenance).toEqual({
        profileCode: null,
        profileVersion: 7,
        membersSummary: 'perfil',
      });
    });

    it('#1584 muestra la corrida de gola en el ancla y en los demás miembros', () => {
      const run = { profileId: 'profile.gola-l.8006', profileCode: 'GOLA-L-8006', profileVersion: 8, boundary: 'top' as const };
      const snapshot: QuoteCommercialSnapshot = {
        ...sampleSnapshot,
        openingBom: [
          {
            quoteLineId: 'line-2',
            unitQuantity: 1,
            lines: [
              { ...run, lineId: 'run|top|profile', memberKey: 'profile', hardwareId: 'hw-8006', rule: 'interior_width', quantity: 4.1, unit: 'meter', cutLengthMm: 1764 },
              { ...run, lineId: 'run|top|supports', memberKey: 'supports', hardwareId: 'hw-su116', rule: 'per_length', quantity: 6, unit: 'piece' },
              { ...run, lineId: 'run|top|endCaps', memberKey: 'endCaps', hardwareId: 'hw-cap', rule: 'per_exposed_end', quantity: 2, unit: 'piece' },
            ],
          },
        ],
        gripRuns: [
          {
            ...run,
            runId: 'gola-run:top:fi-1+fi-2+fi-3',
            memberFurnitureInstanceIds: ['fi-3', 'fi-1', 'fi-2'],
            anchorQuoteLineId: 'line-2',
            lengthMm: 1764,
            bars: 1,
            barLengthMm: 4100,
            supports: 6,
            endCaps: 2,
          },
        ],
      };
      const result = buildRevisionLines(snapshot);
      const anchor = result.find((l) => l.quoteLineId === 'line-2')!;
      // Only run lines: the run summarizes them, not the per-furniture provenance.
      expect(anchor.openingProvenance).toBeNull();
      expect(anchor.gripRun).toEqual({
        isAnchor: true,
        memberCount: 3,
        summary: '1764 mm · 1 barra de 4100 mm · 6 soportes · 2 tapas',
        barLengthMissing: false,
        cornerPieceMissing: false,
        headline: 'Gola en corrida de 3 muebles: 1764 mm · 1 barra de 4100 mm · 6 soportes · 2 tapas',
      });
      const member = result.find((l) => l.quoteLineId === 'line-1')!;
      expect(member.gripRun?.isAnchor).toBe(false);
      expect(member.gripRun?.memberCount).toBe(3);
      expect(member.gripRun?.headline).toBe('Gola en corrida de 3 muebles (cotizada en el primer mueble de la corrida)');
    });

    it('#1584 fase 2 muestra la esquina: un mueble en esquina va al metro y compra la pieza', () => {
      const run = { profileId: 'profile.gola-l.8006', profileCode: 'GOLA-L-8006', profileVersion: 8, boundary: 'top' as const };
      const snapshot: QuoteCommercialSnapshot = {
        ...sampleSnapshot,
        openingBom: [
          {
            quoteLineId: 'line-1',
            unitQuantity: 1,
            lines: [
              { ...run, lineId: 'run|top|profile', memberKey: 'profile', hardwareId: 'hw-8006', rule: 'interior_width', quantity: 0.764, unit: 'meter', cutLengthMm: 764 },
              { ...run, lineId: 'run|top|endCaps', memberKey: 'endCaps', hardwareId: 'hw-cap', rule: 'per_exposed_end', quantity: 1, unit: 'piece' },
              { ...run, lineId: 'run|top|cornerInternal', memberKey: 'cornerInternal', hardwareId: 'hw-ag', rule: 'per_corner', quantity: 1, unit: 'piece' },
            ],
          },
          {
            quoteLineId: 'line-2',
            unitQuantity: 1,
            lines: [
              { ...run, lineId: 'run|top|profile', memberKey: 'profile', hardwareId: 'hw-8006', rule: 'interior_width', quantity: 0.764, unit: 'meter', cutLengthMm: 764 },
              { ...run, lineId: 'run|top|endCaps', memberKey: 'endCaps', hardwareId: 'hw-cap', rule: 'per_exposed_end', quantity: 1, unit: 'piece' },
            ],
          },
        ],
        gripRuns: [
          { ...run, runId: 'gola-run:top:fi-1', memberFurnitureInstanceIds: ['fi-1'], anchorQuoteLineId: 'line-1', lengthMm: 764, bars: 0, supports: 3, endCaps: 1, cornerPieces: 1, lastEndCorner: 'internal' },
          { ...run, runId: 'gola-run:top:fi-3', memberFurnitureInstanceIds: ['fi-3'], anchorQuoteLineId: 'line-2', lengthMm: 764, bars: 0, supports: 3, endCaps: 1, firstEndCorner: 'external', issues: ['GRIP_CORNER_PIECE_MISSING'] },
        ],
      };
      const result = buildRevisionLines(snapshot);
      const first = result.find((l) => l.quoteLineId === 'line-1')!;
      expect(first.gripRun?.headline).toBe('Gola en esquina: 764 mm · perfil al metro · 3 soportes · 1 tapa · 1 esquina interna');
      expect(first.gripRun?.cornerPieceMissing).toBe(false);
      const second = result.find((l) => l.quoteLineId === 'line-2')!;
      expect(second.gripRun?.headline).toBe('Gola en esquina: 764 mm · perfil al metro · 3 soportes · 1 tapa');
      expect(second.gripRun?.cornerPieceMissing).toBe(true);
    });

    it('#1584 R10 la pieza de una esquina ciega se nombra por la punta que la compra', () => {
      const run = { profileId: 'profile.gola-l.8006', profileCode: 'GOLA-L-8006', profileVersion: 8, boundary: 'top' as const };
      const snapshot: QuoteCommercialSnapshot = {
        ...sampleSnapshot,
        openingBom: [
          {
            quoteLineId: 'line-1',
            unitQuantity: 1,
            lines: [
              { ...run, lineId: 'run|top|profile', memberKey: 'profile', hardwareId: 'hw-8006', rule: 'interior_width', quantity: 0.429, unit: 'meter', cutLengthMm: 429 },
              { ...run, lineId: 'run|top|cornerInternal', memberKey: 'cornerInternal', hardwareId: 'hw-ag', rule: 'per_corner', quantity: 1, unit: 'piece' },
            ],
          },
        ],
        gripRuns: [
          { ...run, runId: 'gola-run:top:fi-1', memberFurnitureInstanceIds: ['fi-1'], anchorQuoteLineId: 'line-1', lengthMm: 429, bars: 0, supports: 3, endCaps: 1, cornerPieces: 1, firstEndCorner: 'internal', cornerPieceEnd: 'first' },
        ],
      };
      const line = buildRevisionLines(snapshot).find((l) => l.quoteLineId === 'line-1')!;
      expect(line.gripRun?.headline).toBe('Gola en esquina: 429 mm · perfil al metro · 3 soportes · 1 tapa · 1 esquina interna');
    });

    it('#1330 una línea sin apertura del snapshot no inventa procedencia', () => {
      const result = buildRevisionLines(sampleSnapshot);
      expect(result.map((l) => l.openingProvenance)).toEqual([null, null]);
    });
  });

  describe('formatCommercialSummaryBadge', () => {
    it('formats none/undefined as Sin cotización with draft modifier', () => {
      expect(formatCommercialSummaryBadge(undefined)).toEqual({
        label: 'Sin cotización',
        modifier: 'status-badge--draft',
        ariaLabel: 'Estado comercial: sin cotización',
      });

      const summaryNone: ProjectCommercialSummary = {
        projectId: 'p-none',
        projectName: 'Obra Sin Cotización',
        quoteStatus: 'none',
        isLegacy: false,
        furnitureQuantity: 0,
        currency: 'MXN',
        commercialActivityAt: '2026-09-10T12:00:00Z',
      };
      expect(formatCommercialSummaryBadge(summaryNone)).toEqual({
        label: 'Sin cotización',
        modifier: 'status-badge--draft',
        ariaLabel: 'Estado comercial: sin cotización',
      });
    });

    it('formats accepted with revision prefix and accepted modifier', () => {
      const summaryAccepted: ProjectCommercialSummary = {
        projectId: 'p-acc',
        projectName: 'Obra Aceptada',
        quoteStatus: 'accepted',
        quoteRevisionId: 'rev-1',
        quoteRevisionNumber: 2,
        isLegacy: false,
        furnitureQuantity: 3,
        saleTotal: 5000,
        currency: 'MXN',
        commercialActivityAt: '2026-09-10T12:00:00Z',
      };
      expect(formatCommercialSummaryBadge(summaryAccepted)).toEqual({
        label: 'Q2 · Aceptada',
        modifier: 'status-badge--accepted',
        ariaLabel: 'Estado comercial: Q2 aceptada',
      });
    });

    it('formats published with revision prefix and quoted modifier', () => {
      const summaryPublished: ProjectCommercialSummary = {
        projectId: 'p-pub',
        projectName: 'Obra Publicada',
        quoteStatus: 'published',
        quoteRevisionId: 'rev-1',
        quoteRevisionNumber: 1,
        isLegacy: false,
        furnitureQuantity: 1,
        saleTotal: 2500,
        currency: 'MXN',
        commercialActivityAt: '2026-09-10T12:00:00Z',
      };
      expect(formatCommercialSummaryBadge(summaryPublished)).toEqual({
        label: 'Q1 · Publicada',
        modifier: 'status-badge--quoted',
        ariaLabel: 'Estado comercial: Q1 publicada',
      });
    });

    it('formats draft with draft modifier', () => {
      const summaryDraft: ProjectCommercialSummary = {
        projectId: 'p-draft',
        projectName: 'Obra Borrador',
        quoteStatus: 'draft',
        quoteRevisionId: 'rev-d',
        quoteRevisionNumber: 1,
        isLegacy: false,
        furnitureQuantity: 2,
        currency: 'MXN',
        commercialActivityAt: '2026-09-10T12:00:00Z',
      };
      expect(formatCommercialSummaryBadge(summaryDraft)).toEqual({
        label: 'Q1 · Borrador',
        modifier: 'status-badge--draft',
        ariaLabel: 'Estado comercial: Q1 borrador',
      });
    });

    it('formats superseded with inactive modifier', () => {
      const summarySuperseded: ProjectCommercialSummary = {
        projectId: 'p-sup',
        projectName: 'Obra Reemplazada',
        quoteStatus: 'superseded',
        quoteRevisionId: 'rev-old',
        quoteRevisionNumber: 1,
        isLegacy: false,
        furnitureQuantity: 1,
        currency: 'MXN',
        commercialActivityAt: '2026-09-10T12:00:00Z',
      };
      expect(formatCommercialSummaryBadge(summarySuperseded)).toEqual({
        label: 'Q1 · Reemplazada',
        modifier: 'status-badge--inactive',
        ariaLabel: 'Estado comercial: Q1 reemplazada',
      });
    });
  });

  describe('filterProjectsByCommercialStatus', () => {
    const makeProject = (id: string, name: string): Project =>
      ({
        id,
        name,
        customerId: '',
        status: 'draft',
        items: [],
        createdAt: '2026-09-10T10:00:00Z',
        updatedAt: '2026-09-10T10:00:00Z',
        currency: 'MXN',
        marginFactor: 1.35,
      }) as unknown as Project;

    const projects = [
      makeProject('p-1', 'Cocina Central'),
      makeProject('p-2', 'Placard Dormitorio'),
      makeProject('p-3', 'Mueble TV'),
      makeProject('p-4', 'Sin Cotizar'),
    ];

    const summaries = new Map<string, ProjectCommercialSummary>([
      [
        'p-1',
        {
          projectId: 'p-1',
          projectName: 'Cocina Central',
          quoteStatus: 'accepted',
          quoteRevisionNumber: 2,
          isLegacy: false,
          furnitureQuantity: 4,
          currency: 'MXN',
          commercialActivityAt: '2026-09-10T10:00:00Z',
        },
      ],
      [
        'p-2',
        {
          projectId: 'p-2',
          projectName: 'Placard Dormitorio',
          quoteStatus: 'published',
          quoteRevisionNumber: 1,
          isLegacy: false,
          furnitureQuantity: 1,
          currency: 'MXN',
          commercialActivityAt: '2026-09-10T10:00:00Z',
        },
      ],
      [
        'p-3',
        {
          projectId: 'p-3',
          projectName: 'Mueble TV',
          quoteStatus: 'draft',
          quoteRevisionNumber: 1,
          isLegacy: false,
          furnitureQuantity: 1,
          currency: 'MXN',
          commercialActivityAt: '2026-09-10T10:00:00Z',
        },
      ],
    ]);

    it('returns all projects when filter is all', () => {
      const result = filterProjectsByCommercialStatus(projects, '', 'all', [], summaries);
      expect(result).toHaveLength(4);
    });

    it('filters by commercial status: accepted, published, draft, none', () => {
      expect(
        filterProjectsByCommercialStatus(projects, '', 'accepted', [], summaries).map((p) => p.id),
      ).toEqual(['p-1']);

      expect(
        filterProjectsByCommercialStatus(projects, '', 'published', [], summaries).map((p) => p.id),
      ).toEqual(['p-2']);

      expect(
        filterProjectsByCommercialStatus(projects, '', 'draft', [], summaries).map((p) => p.id),
      ).toEqual(['p-3']);

      expect(
        filterProjectsByCommercialStatus(projects, '', 'none', [], summaries).map((p) => p.id),
      ).toEqual(['p-4']);
    });

    it('combines text query with commercial status filter', () => {
      const result = filterProjectsByCommercialStatus(projects, 'cocina', 'accepted', [], summaries);
      expect(result.map((p) => p.id)).toEqual(['p-1']);

      const noMatch = filterProjectsByCommercialStatus(projects, 'placard', 'accepted', [], summaries);
      expect(noMatch).toEqual([]);
    });
  });
});

describe('quotedLinePrices (#1884)', () => {
  const snapshot = {
    units: [],
    lines: [
      { quoteLineId: 'l1', quantity: 2, furnitureInstanceIds: [], amounts: { salePrice: 140 } },
    ],
  } as unknown as QuoteCommercialSnapshot;
  const ready = {
    kind: 'ready',
    snapshot,
    items: [],
  } as unknown as Parameters<typeof quotedLinePrices>[0];

  it('gives the quoted price of each line', () => {
    expect(quotedLinePrices(ready, true)).toEqual({ l1: 140 });
  });

  it('hides amounts the role or the organization may not see', () => {
    expect(quotedLinePrices(ready, false)).toEqual({ l1: null });
    expect(quotedLinePrices({ ...ready, amountsWithheld: true } as typeof ready, true)).toEqual({
      l1: null,
    });
  });

  it('has no prices while unknown, and is absent only without a server', () => {
    expect(quotedLinePrices({ kind: 'loading' }, true)).toEqual({});
    expect(quotedLinePrices(undefined, true)).toBeUndefined();
  });
});
