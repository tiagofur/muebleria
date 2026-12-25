import { describe, expect, it, vi } from 'vitest';
import type { Project, ProjectDrillingResult } from '@granete/domain';
import JSZip from 'jszip';
import { createSeedWorkspace } from '@granete/storage/seed';
import {
  generateCutRows,
  optimizeCutPlan,
  resolveProjectDrilling,
  type MachineOutputSelection,
} from '@granete/domain';
import { buildProductionPackExport, productionPackFileName, composeFrozenDrilling, describeManualOperations, describeRoutingLeftOut, type FrozenDrillingSource } from './exportProductionPack';

/** Lets one test replace the resolver's result; null keeps the real one. */
const drillingResult = vi.hoisted(() => ({ current: null as ProjectDrillingResult | null }));
vi.mock('@granete/domain', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@granete/domain')>();
  return {
    ...actual,
    resolveProjectDrilling: (input: Parameters<typeof actual.resolveProjectDrilling>[0]) =>
      drillingResult.current ?? actual.resolveProjectDrilling(input),
  };
});

const cadmatic4Selection: MachineOutputSelection = {
  operation: 'cutting',
  machineProfileId: 'client-a-machine-b-hpp250',
  machineProfileRevisionId: 'r1',
  outputCompatibilityProfileId: 'ptx-cadmatic-4',
  outputCompatibilityProfileRevisionId: 'r3',
  outputCompatibilityProfileDigest: '4998b6a53e131eda776934e18a24ee7f7e55ce526cbea3b8ba74d3340cbb9537',
  postprocessorAdapterId: 'granete-ptx',
  postprocessorAdapterVersion: '1.2.0',
  postprocessorImplementationDigest:
    '954fd63d08425a241309826d936597a4f20f857ae18b94741643480d679f7236',
};

function projectWithCutPlan() {
  const seed = createSeedWorkspace();
  const project = seed.projects.find((p) => p.name === 'Demo plantilla')!;
  const cutRows = generateCutRows(project, seed.catalog);
  return {
    seed,
    project: {
      ...project,
      cutPlan: optimizeCutPlan(
        project.id,
        cutRows,
        seed.catalog.materials,
        undefined,
        project.name,
      ),
    },
  };
}

describe('buildProductionPackExport (Issue #134)', () => {
  it('builds a valid ZIP with 4 production files', async () => {
    const seed = createSeedWorkspace();
    const project = seed.projects.find((p) => p.name === 'Demo plantilla')!;

    const result = await buildProductionPackExport(
      project,
      seed.catalog,
      'Cliente Test',
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.fileName).toBe(productionPackFileName(project.name));
    expect(result.bytes.byteLength).toBeGreaterThan(1000);
    // Optional annexes list — #1673: without the release's plan PDF the pack
    // says so (never redrawn from the live project).
    expect(result.omissions).toEqual(['plano y elevaciones (sin liberación)']);

    const zip = await JSZip.loadAsync(result.bytes);
    const filenames = Object.keys(zip.files);

    expect(filenames).toContain('optimizer_Demo_plantilla.xlsx');
    expect(filenames).toContain('herrajes_Demo_plantilla.xlsx');
    expect(filenames).toContain('etiquetas_Demo_plantilla.pdf');
    expect(filenames).toContain('etiquetas_muebles_Demo_plantilla.pdf');
    expect(filenames).toContain('resumen_materiales_Demo_plantilla.pdf');
  });

  it('#1673 lleva el PDF del plano de la liberación cuando el llamador lo armó', async () => {
    const seed = createSeedWorkspace();
    const project = seed.projects.find((p) => p.name === 'Demo plantilla')!;
    const planBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]); // "%PDF-1.7"
    const result = await buildProductionPackExport(project, seed.catalog, 'Cliente Test', undefined, undefined, { bytes: planBytes });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.omissions).toEqual([]);
    const zip = await JSZip.loadAsync(result.bytes);
    expect(new Uint8Array(await zip.file('plano_Demo_plantilla.pdf')!.async('uint8array'))).toEqual(planBytes);
    expect(Object.keys(zip.files).some((name) => name.startsWith('elevaciones_'))).toBe(false);

    const failed = await buildProductionPackExport(project, seed.catalog, 'Cliente Test', undefined, undefined, {
      omission: 'plano y elevaciones (no se pudo leer el plano de la liberación)',
    });
    expect(failed.ok && failed.omissions).toEqual(['plano y elevaciones (no se pudo leer el plano de la liberación)']);
  });

  it('includes thermal labels ZPL for Zebra printers (default preset)', async () => {
    const seed = createSeedWorkspace();
    const project = seed.projects.find((p) => p.name === 'Demo plantilla')!;

    const result = await buildProductionPackExport(project, seed.catalog);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const zip = await JSZip.loadAsync(result.bytes);
    const filenames = Object.keys(zip.files);
    expect(filenames).toContain('etiquetas_zpl_Demo_plantilla.zpl');

    const zpl = await zip.file('etiquetas_zpl_Demo_plantilla.zpl')!.async(
      'string',
    );
    // One ^XA block per label + v2 QR payload with the real project id.
    expect(zpl.startsWith('^XA')).toBe(true);
    expect(zpl).toContain(`"projectId":"${project.id}"`);
    expect(zpl).toContain('"v":2');
  });

  it('fails with validation issues when project has missing choices', async () => {
    const seed = createSeedWorkspace();
    const invalidProject = {
      ...seed.projects[0]!,
      items: [],
    };
    const result = await buildProductionPackExport(invalidProject, seed.catalog);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.length).toBeGreaterThan(0);
    }
  });

  it('configured CADmatic 4 includes only selected output in the Production Pack', async () => {
    const { seed, project } = projectWithCutPlan();
    const selected = vi.fn(async () => [
      {
        artifact: {
          artifactId: 'cad4-r3',
          kind: 'ptx' as const,
          schemaVersion: 'granete.ptx.v1',
          fileName: 'corte-cadmatic4-r3.ptx',
          bytes: new TextEncoder().encode('SELECTED-CADMATIC4-R3'),
          sha256: 'selected',
        },
        manifest: {},
        manifestJson: '{"manifestSchemaVersion":"granete.machine-artifact-manifest.v2"}\n',
      },
    ] as never);
    const legacy = vi.fn(() => new Uint8Array([1, 2, 3]));

    const result = await buildProductionPackExport(project, seed.catalog, undefined, {
      cuttingOutputState: {
        status: 'configured',
        scopeKey: 'org-a',
        selection: cadmatic4Selection,
      },
      generateSelected: selected,
      generateLegacy: legacy,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const zip = await JSZip.loadAsync(result.bytes);
    expect(await zip.file('corte-cadmatic4-r3.ptx')?.async('string')).toBe(
      'SELECTED-CADMATIC4-R3',
    );
    expect(
      await zip.file('corte-cadmatic4-r3.ptx.manifest.json')?.async('string'),
    ).toContain('granete.machine-artifact-manifest.v2');
    expect(Object.keys(zip.files)).not.toContain('seccionadora_Demo_plantilla.ptx');
    expect(selected).toHaveBeenCalledWith(project.cutPlan, cadmatic4Selection, 'unified');
    expect(legacy).not.toHaveBeenCalled();
    // #1769: a manifest without VALIDATED status marks the pack as carrying a candidate.
    expect(result.includesMachineCandidate).toBe(true);
  });

  it('#1769: a field-validated selected output is not flagged as candidate', async () => {
    const { seed, project } = projectWithCutPlan();
    const selected = vi.fn(async () => [
      {
        artifact: {
          artifactId: 'cad4-validated',
          kind: 'ptx' as const,
          schemaVersion: 'granete.ptx.v1',
          fileName: 'corte-validado.ptx',
          bytes: new TextEncoder().encode('VALIDATED'),
          sha256: 'validated',
        },
        manifest: { validationStatus: 'VALIDATED' },
        manifestJson: '{}\n',
      },
    ] as never);
    const result = await buildProductionPackExport(project, seed.catalog, undefined, {
      cuttingOutputState: { status: 'configured', scopeKey: 'org-a', selection: cadmatic4Selection },
      generateSelected: selected,
      generateLegacy: vi.fn(),
    });
    expect(result.ok && result.includesMachineCandidate).toBe(false);
  });

  it('blocked selection blocks the Production Pack without invoking legacy', async () => {
    const { seed, project } = projectWithCutPlan();
    const selected = vi.fn();
    const legacy = vi.fn();

    const result = await buildProductionPackExport(project, seed.catalog, undefined, {
      cuttingOutputState: {
        status: 'blocked',
        scopeKey: 'org-a',
        selection: cadmatic4Selection,
        reason: 'La selección de salida de corte está desactualizada.',
      },
      generateSelected: selected,
      generateLegacy: legacy,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues[0]?.message).toMatch(/desactualizada/i);
    expect(selected).not.toHaveBeenCalled();
    expect(legacy).not.toHaveBeenCalled();
  });

  it('confirmed empty preserves the legacy PTX inside the Production Pack', async () => {
    const { seed, project } = projectWithCutPlan();
    const selected = vi.fn();
    const legacy = vi.fn(() => new TextEncoder().encode('LEGACY-CONFIRMED-EMPTY'));

    const result = await buildProductionPackExport(project, seed.catalog, undefined, {
      cuttingOutputState: { status: 'empty', scopeKey: 'org-a' },
      generateSelected: selected,
      generateLegacy: legacy,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const zip = await JSZip.loadAsync(result.bytes);
    expect(await zip.file('seccionadora_Demo_plantilla.ptx')?.async('string')).toBe(
      'LEGACY-CONFIRMED-EMPTY',
    );
    expect(legacy).toHaveBeenCalledTimes(1);
    expect(selected).not.toHaveBeenCalled();
    expect(result.includesMachineCandidate).toBe(false);
  });
});

describe('#1850 el pack no mezcla corte viejo ni perforación incompleta', () => {
  const emptyOutput = { cuttingOutputState: { status: 'empty', scopeKey: 'org-a' } } as const;

  it('E3: con el plan al día lleva el .ptx, sin omisión de corte', async () => {
    const { seed, project } = projectWithCutPlan();
    const result = await buildProductionPackExport(project, seed.catalog, undefined, emptyOutput);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const zip = await JSZip.loadAsync(result.bytes);
    expect(zip.file('seccionadora_Demo_plantilla.ptx')).not.toBeNull();
    expect(result.omissions.filter((o) => o.includes('corte'))).toEqual([]);
  });

  it('E3: un plan con medidas anteriores queda fuera y se nombra', async () => {
    const { seed, project } = projectWithCutPlan();
    const [firstItem, ...otherItems] = project.items;
    const changed = {
      ...project,
      items: [{ ...firstItem!, quantity: firstItem!.quantity + 1 }, ...otherItems],
    };
    const legacy = vi.fn(() => new TextEncoder().encode('VIEJO'));
    const result = await buildProductionPackExport(changed, seed.catalog, undefined, {
      ...emptyOutput,
      generateLegacy: legacy,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const zip = await JSZip.loadAsync(result.bytes);
    expect(Object.keys(zip.files).filter((name) => name.endsWith('.ptx'))).toEqual([]);
    expect(legacy).not.toHaveBeenCalled();
    expect(result.omissions.join('\n')).toContain('no coincide con el despiece actual');
  });

  it('E7: con perforaciones sin resolver no escribe el JSON y nombra el motivo', async () => {
    const seed = createSeedWorkspace();
    const project = seed.projects.find((p) => p.name === 'Demo plantilla')!;
    const complete = resolveProjectDrilling({ project, catalog: seed.catalog });
    drillingResult.current = {
      ...complete,
      resolutionIssues: [{ message: 'Herraje sin perfil de perforación' }],
    } as never;
    try {
      const result = await buildProductionPackExport(project, seed.catalog);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const zip = await JSZip.loadAsync(result.bytes);
      expect(zip.file('perforaciones_Demo_plantilla.json')).toBeNull();
      expect(result.omissions.join('\n')).toMatch(/perforaciones: .*Herraje sin perfil de perforación/);
    } finally {
      drillingResult.current = null;
    }
  });
});

describe('composeFrozenDrilling (#995 export bridge K1)', () => {
  const legacyResolved = () => ({
    patterns: [
      {
        pieceCode: 'MOD-L1', moduleCode: 'MOD', partName: 'Lateral',
        lengthMm: 720, widthMm: 560, materialName: 'MDF',
        holes: [{ face: 'top', xMm: 100, yMm: 100, diameterMm: 5, depthMm: 12, type: 'through' as never }],
      },
    ],
    resolutionIssues: [],
    links: [
      { partId: 'part-1', labelRef: 'MOD-L1', partCode: 'L1', moduleCode: 'MOD', part: { description: 'Lateral' } },
    ] as never,
    data: {} as never,
  }) as never as ProjectDrillingResult;
  const frozen = () => ({
    releaseId: 'rel-1',
    manufacturingFingerprint: 'fp-1',
    snapshot: {
      schemaVersion: 2,
      release: { id: 'rel-1', releaseNumber: 1, status: 'approved', manufacturingFingerprint: 'fp-1' },
      routing: {
        contract: 'granete.release-manufacturing-program.v1',
        industrialRulesRevision: 'rr-1',
        units: [
          {
            furnitureInstanceId: 'unit-1',
            furnitureDefinitionId: 'mod-1',
            machiningFingerprint: 'mf-1',
            parts: [
              {
                partId: 'part-1',
                cut: true,
                cncRequired: true,
                operations: [
                  {
                    operationId: 'op-1',
                    provenance: {
                      sourceKind: 'relationship',
                      relationshipId: 'rel-shelf',
                      technicalProfileId: 'prof-1',
                      technicalProfileRevision: 'rev-1',
                    },
                    operation: 'drill',
                    holes: [
                      { face: 'side', xMm: 40, yMm: 100, diameterMm: 15, depthMm: 13, type: 'housing' },
                      { face: 'side', xMm: 40, yMm: 200, diameterMm: 8, depthMm: 17, type: 'dowel' },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    },
  }) as never as FrozenDrillingSource;
  const project = { id: 'proj-1', name: 'Obra' } as never as Project;

  it('replaces heuristic holes with the frozen ones and pins the release identity', () => {
    const { drilling } = composeFrozenDrilling(project, frozen(), legacyResolved());
    expect(drilling.source).toBe('frozen-release');
    expect(drilling.releaseId).toBe('rel-1');
    expect(drilling.manufacturingFingerprint).toBe('fp-1');
    expect(drilling.totalPiecesCount).toBe(1);
    expect(drilling.totalHolesCount).toBe(2);
    expect(drilling.patterns[0]?.pieceCode).toBe('MOD-L1');
    expect(drilling.patterns[0]?.holes.map((hole) => hole.diameterMm)).toEqual([15, 8]);
  });

  it('carries frozen route operations as routing instead of dropping them (#1302/§13.3)', () => {
    const withRoute = frozen();
    (
      withRoute as unknown as {
        snapshot: { routing: { units: { parts: { operations: { operationId: string; provenance: Record<string, unknown>; operation: string; holes: unknown[]; routingCuts?: { startMm: number[]; sizeMm: number[] }[] }[] }[] }[] } };
      }
    ).snapshot.routing.units[0]!.parts[0]!.operations.push({
      operationId: 'part-1:notch-0',
      provenance: { sourceKind: 'openingProfile', openingProfileId: 'prof-8006', boundary: 'top' },
      operation: 'route',
      holes: [],
      routingCuts: [{ startMm: [0, 532.8, 663.5], sizeMm: [18, 27.2, 56.5] }],
    });
    const { drilling, routing } = composeFrozenDrilling(project, withRoute, legacyResolved());
    expect(drilling.totalHolesCount).toBe(2);
    expect(routing).toBeDefined();
    expect(routing?.schema).toBe('muebles.routing-data.v1');
    expect(routing?.patterns).toHaveLength(1);
    expect(routing?.patterns[0]?.pieceCode).toBe('MOD-L1');
    expect(routing?.patterns[0]?.openingProfileId).toBe('prof-8006');
    expect(routing?.patterns[0]?.boundary).toBe('top');
    expect(routing?.patterns[0]?.cuts).toEqual([
      { startMm: [0, 532.8, 663.5], sizeMm: [18, 27.2, 56.5] },
    ]);
  });

  it('omits the routing section when the frozen program carries drill operations only', () => {
    const { drilling, routing } = composeFrozenDrilling(project, frozen(), legacyResolved());
    expect(drilling.totalHolesCount).toBe(2);
    expect(routing).toBeUndefined();
  });

  it('leaves the frozen bevel out of the machine programs and names it as manual (#1327 slice 3 / #1822)', () => {
    const withBevel = frozen();
    (
      withBevel as unknown as {
        snapshot: { routing: { units: { parts: { operations: { operationId: string; provenance: Record<string, unknown>; operation: string; holes: unknown[]; bevel?: Record<string, unknown> }[] }[] }[] } };
      }
    ).snapshot.routing.units[0]!.parts[0]!.operations.push({
      operationId: 'part-1:bevel-0',
      provenance: { sourceKind: 'openingProfile', openingProfileId: 'prof-gola-italiano', boundary: 'top' },
      operation: 'bevel',
      holes: [],
      bevel: { startMm: [0, 562, 702], sizeMm: [600, 18, 18], angleDeg: 45, edge: 'top_front' },
    });
    // #1822 — no machine makes the bevel: it stays out of the programs and
    // is returned as a manual operation, never dropped silently.
    const { drilling, routing, manualOperations } = composeFrozenDrilling(project, withBevel, legacyResolved());
    expect(drilling.totalHolesCount).toBe(2);
    expect(routing).toBeUndefined();
    expect(manualOperations).toHaveLength(1);
    expect(manualOperations[0]).toMatchObject({
      pieceCode: 'MOD-L1',
      operation: 'bevel',
      operationId: 'part-1:bevel-0',
      angleDeg: 45,
      edge: 'top_front',
    });
    expect(manualOperations[0]?.workshopId).toBeTruthy();
    expect(describeManualOperations(manualOperations)).toMatch(/MOD-L1 .*bisel a 45°/);
  });

  it('una operación congelada de tipo desconocido sigue bloqueando (#1822)', () => {
    const withUnknown = frozen();
    (
      withUnknown as unknown as {
        snapshot: { routing: { units: { parts: { operations: { operationId: string; provenance: Record<string, unknown>; operation: string; holes: unknown[] }[] }[] }[] } };
      }
    ).snapshot.routing.units[0]!.parts[0]!.operations.push({
      operationId: 'part-1:laser-0',
      provenance: {},
      operation: 'laser',
      holes: [],
    });
    expect(() => composeFrozenDrilling(project, withUnknown, legacyResolved())).toThrow(
      /OPERATION_NOT_REPRESENTABLE.*laser-0/,
    );
  });

  it('sin operaciones manuales no hay aviso (#1822)', () => {
    const { manualOperations } = composeFrozenDrilling(project, frozen(), legacyResolved());
    expect(manualOperations).toEqual([]);
    expect(describeManualOperations(manualOperations)).toBeNull();
  });

  it('fails closed on a covered-parts count mismatch', () => {
    const broken = frozen() as unknown as {
      releaseId: string;
      manufacturingFingerprint: string;
      snapshot: { routing: { units: { parts: { partId: string }[] }[] } };
    };
    broken.snapshot.routing.units[0]!.parts = [];
    expect(() => composeFrozenDrilling(project, broken as never, legacyResolved())).toThrow(/cubierta|cubre/);
  });

  it('una pieza congelada sin mecanizado que el despiece no identifica (tira de gola) no bloquea (#1822)', () => {
    const withStrip = frozen() as unknown as {
      snapshot: { routing: { units: { parts: { partId: string; operations: unknown[] }[] }[] } };
    };
    withStrip.snapshot.routing.units[0]!.parts.push({ partId: 'opening-strip-strip', operations: [] });
    const { drilling } = composeFrozenDrilling(project, withStrip as never, legacyResolved());
    expect(drilling.totalPiecesCount).toBe(1);
    expect(drilling.totalHolesCount).toBe(2);
  });

  it('una pieza congelada CON mecanizado que el despiece no identifica sigue bloqueando (#1822)', () => {
    const withMachined = frozen() as unknown as {
      snapshot: { routing: { units: { parts: { partId: string; operations: unknown[] }[] }[] } };
    };
    withMachined.snapshot.routing.units[0]!.parts.push({
      partId: 'part-sin-despiece',
      operations: [{ operationId: 'x:drill-0', provenance: {}, operation: 'drill', holes: [] }],
    });
    expect(() => composeFrozenDrilling(project, withMachined as never, legacyResolved())).toThrow(
      /part-sin-despiece tiene mecanizado/,
    );
  });

  it('con las etiquetas congeladas, la pieza se nombra con su código congelado (#1822)', () => {
    const labels = {
      releaseBase: { releaseId: 'rel-1' },
      pieces: [{ partId: 'part-1', manufacturingPartCode: 'MOD-P04' }],
    } as never;
    const { drilling } = composeFrozenDrilling(project, frozen(), legacyResolved(), labels);
    expect(drilling.patterns[0]?.pieceCode).toBe('MOD-P04');
  });

  it('etiquetas de otra liberación o sin la pieza: falla explícito (#1822)', () => {
    const otherRelease = {
      releaseBase: { releaseId: 'rel-9' },
      pieces: [{ partId: 'part-1', manufacturingPartCode: 'MOD-P04' }],
    } as never;
    expect(() => composeFrozenDrilling(project, frozen(), legacyResolved(), otherRelease)).toThrow(/liberación rel-9/);
    const withoutPiece = { releaseBase: { releaseId: 'rel-1' }, pieces: [] } as never;
    expect(() => composeFrozenDrilling(project, frozen(), legacyResolved(), withoutPiece)).toThrow(
      /part-1 no tiene código de etiqueta congelado/,
    );
  });

  it('fails closed when the released part identity cannot be joined', () => {
    const broken = frozen() as unknown as {
      releaseId: string;
      manufacturingFingerprint: string;
      snapshot: { routing: { units: { parts: { partId: string }[] }[] } };
    };
    broken.snapshot.routing.units[0]!.parts[0]!.partId = 'part-missing';
    expect(() => composeFrozenDrilling(project, broken as never, legacyResolved())).toThrow(/no tiene routing congelado|tiene mecanizado y el despiece no la identifica/);
  });
});

describe('describeRoutingLeftOut (#1822)', () => {
  it('nombra cada pieza con sus rebajes fresados que la máquina no hace', () => {
    expect(
      describeRoutingLeftOut({
        schema: 'muebles.routing-data.v1',
        patterns: [
          { pieceCode: 'LAT-IZQ', workshopId: '1-P03', cuts: [{ startMm: [0, 0, 0], sizeMm: [18, 70, 16] }] },
          {
            pieceCode: 'LAT-DER',
            cuts: [
              { startMm: [0, 0, 0], sizeMm: [18, 70, 16] },
              { startMm: [0, 1, 0], sizeMm: [18, 70, 16] },
            ],
          },
        ],
      }),
    ).toBe(
      'La máquina no fresa: quedan fuera del programa y se hacen a mano: LAT-IZQ (1-P03): 1 rebaje fresado; LAT-DER: 2 rebajes fresados.',
    );
  });
  it('sin rebajes no hay aviso', () => {
    expect(describeRoutingLeftOut(undefined)).toBeNull();
    expect(describeRoutingLeftOut({ schema: 'muebles.routing-data.v1', patterns: [] })).toBeNull();
  });
});
