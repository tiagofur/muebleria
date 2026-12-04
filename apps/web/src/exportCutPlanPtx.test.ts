import { describe, it, expect, vi } from 'vitest';
import JSZip from 'jszip';
import {
  downloadCutPlanPtx,
  downloadCuttingArtifactBundles,
  ptxFileName,
  ptxZipFileName,
} from './exportCutPlanPtx';
import {
  DEFAULT_CUT_PLAN_CONFIG,
  manufacturingLabelProjectionFromDemand,
  optimizeCutPlan,
  releaseBaseFromDemand,
  releaseCutRowsFromDemand,
} from '@granete/domain';
import type {
  Catalog,
  CutPlan,
  MachineOutputSelection,
  MaterialBoard,
  ReleaseCuttingDemandView,
} from '@granete/domain';
import {
  generateSelectedCuttingOutput,
  PTX_CADMATIC_4_R3_PROFILE,
  PTX_CADMATIC_4_R6_PROFILE,
  PTX_POSTPROCESSOR_ADAPTER,
} from '@granete/excel';
import type { MachineArtifactBundle } from '@granete/excel';
import type { DownloadDeps } from './exportOptimizer';

function buildCutPlanFixture(): CutPlan {
  return {
    id: 'cutplan-test-01',
    projectId: 'PRJ-1042',
    projectName: 'Cocina Moderna',
    generatedAt: '2026-08-20T10:00:00.000Z',
    version: 1,
    isFrozen: false,
    config: {
      sawKerfMm: 4.4,
      trim: { topMm: 10, bottomMm: 10, leftMm: 10, rightMm: 10 },
      deductEdgeBand: true,
      allowRotationNoGrain: true,
      minRemnantLengthMm: 600,
      minRemnantWidthMm: 400,
      preferLongitudinalRips: true,
      heuristic: 'guillotine-hybrid',
    },
    sheets: [
      {
        sheetIndex: 0,
        strategy: 'saw-guillotine',
        materialCode: 'MEL_BLANCO_18',
        materialName: 'MDF Melamina Blanco 18mm',
        sheetLengthMm: 2750,
        sheetWidthMm: 1830,
        thicknessMm: 18,
        netPiecesAreaM2: 2.15,
        grossSheetAreaM2: 5.0325,
        usableRemnantAreaM2: 1.2,
        wasteAreaM2: 1.6825,
        wastePercent: 33.4,
        yieldPercent: 42.7,
        instructions: [],
        remnants: [],
        pieces: [
          {
            id: 'p-01',
            partCode: 'LAT_IZQ',
            partName: 'Lateral Izquierdo',
            moduleCode: 'BAJO_60',
            labelRef: 'BAR-LAT-01',
            materialName: 'MDF Melamina Blanco 18mm',
            materialCode: 'MEL_BLANCO_18',
            xMm: 10,
            yMm: 10,
            lengthMm: 716,
            widthMm: 578,
            originalLengthMm: 720,
            originalWidthMm: 580,
            grain: 1,
            rotated: false,
            L1: 1,
            L2: 1,
            W1: 1,
            W2: 0,
            sheetIndex: 0,
            stripIndex: 0,
            cutSequenceNumber: 1,
          },
        ],
      },
    ],
    stats: {
      totalSheets: 1,
      totalPieces: 1,
      totalGrossAreaM2: 5.0325,
      totalNetPiecesAreaM2: 2.15,
      totalUsefulRemnantsAreaM2: 1.2,
      totalWasteAreaM2: 1.6825,
      globalWastePercent: 33.4,
      globalYieldPercent: 42.7,
      byMaterial: [],
    },
    usefulRemnants: [],
  };
}

describe('exportCutPlanPtx', () => {
  it('ptxFileName sanitizes and formats names with .ptx extension', () => {
    expect(ptxFileName('Cocina Moderna 2026!')).toBe('Cocina-Moderna-2026.ptx');
    expect(ptxFileName('')).toBe('plan-de-corte.ptx');
  });

  it('ptxZipFileName formats zip file name', () => {
    expect(ptxZipFileName('Cocina Moderna')).toBe('seccionadora-materiales-Cocina-Moderna.zip');
  });

  it('downloadCutPlanPtx triggers download using injected deps (unified mode)', async () => {
    const plan = buildCutPlanFixture();
    const createdAnchors: any[] = [];
    const appendedNodes: any[] = [];
    const removedNodes: any[] = [];

    const fakeAnchor: any = {
      href: '',
      download: '',
      rel: '',
      click: vi.fn(),
    };

    const deps: DownloadDeps = {
      createObjectURL: vi.fn(() => 'blob:mock-url'),
      revokeObjectURL: vi.fn(),
      createElement: vi.fn(() => {
        createdAnchors.push(fakeAnchor);
        return fakeAnchor;
      }),
      appendChild: vi.fn((node) => appendedNodes.push(node)),
      removeChild: vi.fn((node) => removedNodes.push(node)),
    };

    await downloadCutPlanPtx(
      plan,
      { projectName: 'Cocina Prueba', customerName: 'Cliente A', mode: 'unified' },
      'seccionadora.ptx',
      deps,
    );

    expect(deps.createObjectURL).toHaveBeenCalled();
    expect(fakeAnchor.download).toBe('seccionadora.ptx');
    expect(fakeAnchor.click).toHaveBeenCalled();
    expect(deps.revokeObjectURL).toHaveBeenCalledWith('blob:mock-url');
  });

  it('downloadCutPlanPtx bundles multiple materials into a ZIP in by-material mode', async () => {
    const basePlan = buildCutPlanFixture();
    const multiMatPlan: CutPlan = {
      ...basePlan,
      sheets: [
        ...basePlan.sheets,
        {
          sheetIndex: 1,
          strategy: 'saw-guillotine',
          materialCode: 'FONDO_3',
          materialName: 'MDF Fondo Blanco 3mm',
          sheetLengthMm: 2440,
          sheetWidthMm: 1220,
          thicknessMm: 3,
          netPiecesAreaM2: 0.5,
          grossSheetAreaM2: 2.9768,
          usableRemnantAreaM2: 0,
          wasteAreaM2: 2.4768,
          wastePercent: 83.2,
          yieldPercent: 16.8,
          instructions: [],
          remnants: [],
          pieces: [
            {
              id: 'p-02',
              partCode: 'FONDO',
              partName: 'Fondo',
              moduleCode: 'BAJO_60',
              labelRef: 'BAR-FONDO-01',
              materialName: 'MDF Fondo Blanco 3mm',
              materialCode: 'FONDO_3',
              xMm: 10,
              yMm: 10,
              lengthMm: 680,
              widthMm: 560,
              originalLengthMm: 680,
              originalWidthMm: 560,
              grain: 0,
              rotated: false,
              L1: 0,
              L2: 0,
              W1: 0,
              W2: 0,
              sheetIndex: 1,
              stripIndex: 0,
              cutSequenceNumber: 1,
            },
          ],
        },
      ],
      stats: {
        ...basePlan.stats,
        totalSheets: 2,
        totalPieces: 2,
      },
    };

    const fakeAnchor: any = {
      href: '',
      download: '',
      rel: '',
      click: vi.fn(),
    };

    const deps: DownloadDeps = {
      createObjectURL: vi.fn(() => 'blob:mock-zip-url'),
      revokeObjectURL: vi.fn(),
      createElement: vi.fn(() => fakeAnchor),
      appendChild: vi.fn(),
      removeChild: vi.fn(),
    };

    await downloadCutPlanPtx(
      multiMatPlan,
      { projectName: 'Cocina Integral', mode: 'by-material' },
      undefined,
      deps,
    );

    expect(deps.createObjectURL).toHaveBeenCalled();
    expect(fakeAnchor.download).toBe('seccionadora-materiales-Cocina-Integral.zip');
    expect(fakeAnchor.click).toHaveBeenCalled();
  });
});

describe('descarga del candidato CADmatic 4 (ptx-cadmatic-4@r6, #793/#1769)', () => {
  it('by-material: el PTX documentado del compilador llega dentro del ZIP, un archivo por material', async () => {
    const { fakeAnchor, deps, blobs } = captureDeps();

    const materials = [
      {
        id: 'mat-a',
        code: 'LAB18',
        name: 'Lab Board 18',
        costPerM2: 10,
        wastePercent: 10,
        lengthMm: 1200,
        widthMm: 700,
        thicknessMm: 18,
        grainDefault: true,
        boardPrice: 8,
        active: true,
      },
      {
        id: 'mat-b',
        code: 'ALT18',
        name: 'Lab Alt 18',
        costPerM2: 12,
        wastePercent: 10,
        lengthMm: 800,
        widthMm: 600,
        thicknessMm: 18,
        grainDefault: true,
        boardPrice: 6,
        active: true,
      },
    ];
    // #793: the productive r5 route needs a frozen release plan + its label
    // projection (two materials keep the by-material split meaningful).
    const { demand, catalog } = labRelease(['mat-a', 'mat-b']);
    const basePlan = optimizeCutPlan(
      'lab-793-cad5-zip',
      releaseCutRowsFromDemand(demand, catalog),
      materials as MaterialBoard[],
      {
        ...DEFAULT_CUT_PLAN_CONFIG,
        sawKerfMm: 4.4,
        trim: { topMm: 0, bottomMm: 10, leftMm: 10, rightMm: 0 },
        // #1769: the current CADmatic 4 output only accepts rip-first sheets.
        requireLongitudinalRipFirst: true,
      },
    );
    const plan: CutPlan = { ...basePlan, releaseBase: releaseBaseFromDemand(demand) };

    const bundles = await generateSelectedCuttingOutput(plan, cad5Selection(), 'by-material', {
      manufacturingLabels: manufacturingLabelProjectionFromDemand(demand),
    });
    expect(bundles.length).toBe(2);

    await downloadCuttingArtifactBundles(bundles, 'Cocina Candidata', deps, 'by-material');

    expect(blobs).toHaveLength(1);
    expect(fakeAnchor.download).toBe('seccionadora-materiales-Cocina-Candidata.zip');
    const zip = await JSZip.loadAsync(await blobs[0]!.arrayBuffer());
    const fileNames = Object.keys(zip.files).filter((name) => name.endsWith('.ptx'));
    expect(fileNames).toHaveLength(2);
    // El PTX documentado (registros CSV del compilador #657) llega al archivo
    // descargado — no el formato INI legacy.
    for (const name of fileNames) {
      const content = await zip.file(name)!.async('string');
      expect(content.startsWith('HEADER,')).toBe(true);
      expect(content).not.toContain('[HEADER]');
      expect(content).toContain('GRANETE-R6-FIELD-TEST');
      const manifest = JSON.parse(
        await zip.file(`${name}.manifest.json`)!.async('string'),
      ) as MachineArtifactBundle['manifest'];
      const bytes = await zip.file(name)!.async('uint8array');
      const actualHash = Array.from(
        new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes).buffer)),
      ).map((value) => value.toString(16).padStart(2, '0')).join('');
      expect(manifest.artifacts[0]?.fileName).toBe(name);
      expect(manifest.artifacts[0]?.sha256).toBe(actualHash);
      expect(manifest.outputCompatibilityProfileDigest).toBe(
        PTX_CADMATIC_4_R6_PROFILE.digest,
      );
      expect(manifest.delivery.mode).toBe('by-material');
      expect(manifest.delivery.material?.code).toBeTruthy();
    }
    // Manifest exacto por material dentro del propio bundle.
    for (const bundle of bundles) {
      expect(bundle.manifest.outputCompatibilityProfile.revisionId).toBe('r6');
      expect(bundle.manifest.validationStatus).toBe('NOT_TESTED');
      expect(bundle.manifest.compatibilityEvidence.claim).toBe('notClaimed');
    }
  });
});

/** #1769 — current CADmatic 4 selection: r6 + adapter 1.5.0 exact pins. */
function cad5Selection(): MachineOutputSelection {
  return {
    operation: 'cutting',
    machineProfileId: 'client-a-machine-b-hpp250',
    machineProfileRevisionId: 'r1',
    outputCompatibilityProfileId: 'ptx-cadmatic-4',
    outputCompatibilityProfileRevisionId: 'r6',
    outputCompatibilityProfileDigest: PTX_CADMATIC_4_R6_PROFILE.digest,
    postprocessorAdapterId: PTX_POSTPROCESSOR_ADAPTER.postprocessorAdapterId,
    postprocessorAdapterVersion: PTX_POSTPROCESSOR_ADAPTER.adapterVersion,
    postprocessorImplementationDigest: PTX_POSTPROCESSOR_ADAPTER.implementationDigest,
  };
}

/** Minimal frozen release demand + catalog engineering inputs (#793 lab). */
function labRelease(materialIds: ['mat-a' | 'mat-b', 'mat-a' | 'mat-b']): {
  demand: ReleaseCuttingDemandView;
  catalog: Catalog;
} {
  const frozenCodeOf = (id: 'mat-a' | 'mat-b'): string => (id === 'mat-a' ? 'LAB18' : 'ALT18');
  const demand: ReleaseCuttingDemandView = {
    releaseId: '1b1b7930-0000-4000-8000-0000000000z1',
    releaseNumber: 2,
    designRevisionId: '1b1b7930-0000-4000-8000-0000000000z2',
    designRevisionNumber: 1,
    manufacturingFingerprint: `sha256-${'a1b2c3'.repeat(10)}a1b2`,
    schemaVersion: 2,
    units: [
      {
        furnitureInstanceId: '1b1b7930-0000-4000-8000-0000000000u1',
        furnitureDefinitionId: 'MOD-LAB',
        workshopOccurrenceOrdinal: 1,
        // #793 — snapshot-frozen industrial identity (as the server authors it).
        frozenModuleCode: 'MOD-LAB',
        frozenModuleName: 'Modulo Lab',
        frozenModuleWidthMm: 600,
        frozenModuleHeightMm: 720,
        frozenModuleDepthMm: 450,
        pieces: [
          {
            partId: 'part-a',
            partCode: 'A',
            description: 'Panel A',
            quantity: 1,
            lengthMm: 450,
            widthMm: 320,
            thicknessMm: 18,
            materialId: materialIds[0],
            frozenMaterialCode: frozenCodeOf(materialIds[0]),
            grain: 1,
            l1: 0,
            l2: 0,
            w1: 0,
            w2: 0,
          },
          {
            partId: 'part-c',
            partCode: 'C',
            description: 'Panel C',
            quantity: 1,
            lengthMm: 500,
            widthMm: 400,
            thicknessMm: 18,
            materialId: materialIds[1],
            frozenMaterialCode: frozenCodeOf(materialIds[1]),
            grain: 1,
            l1: 0,
            l2: 0,
            w1: 0,
            w2: 0,
          },
        ],
      },
    ],
  };
  const catalog: Catalog = {
    materials: [
      {
        id: 'mat-a',
        code: 'LAB18',
        name: 'Lab Board 18',
        costPerM2: 10,
        wastePercent: 10,
        lengthMm: 1200,
        widthMm: 700,
        thicknessMm: 18,
        grainDefault: true,
        boardPrice: 8,
        active: true,
      },
      {
        id: 'mat-b',
        code: 'ALT18',
        name: 'Lab Alt 18',
        costPerM2: 12,
        wastePercent: 10,
        lengthMm: 800,
        widthMm: 600,
        thicknessMm: 18,
        grainDefault: true,
        boardPrice: 6,
        active: true,
      },
    ],
    edges: [],
    hardware: [],
    optionGroups: [],
    modules: [],
  };
  return { demand, catalog };
}

function buildCad5ReadyRelease(): { plan: CutPlan; demand: ReleaseCuttingDemandView; catalog: Catalog } {
  const { demand, catalog } = labRelease(['mat-a', 'mat-a']);
  const basePlan = optimizeCutPlan(
    'cad5-direct-manifest',
    releaseCutRowsFromDemand(demand, catalog),
    catalog.materials.slice(0, 1),
    {
      ...DEFAULT_CUT_PLAN_CONFIG,
      sawKerfMm: 4.4,
      trim: { topMm: 0, bottomMm: 10, leftMm: 10, rightMm: 0 },
      requireLongitudinalRipFirst: true,
    },
  );
  return { plan: { ...basePlan, releaseBase: releaseBaseFromDemand(demand) }, demand, catalog };
}

function bundleFixture(fileName: string, marker: string): MachineArtifactBundle {
  return {
    artifact: {
      artifactId: `artifact-${fileName}`,
      kind: 'ptx',
      schemaVersion: '1.14',
      fileName,
      bytes: new TextEncoder().encode(`PTX-CONTENT ${marker}`),
      sha256: `sha256-${fileName}`,
    },
    manifest: {} as MachineArtifactBundle['manifest'],
    manifestJson: '{}\n',
  };
}

function captureDeps() {
  const downloads: string[] = [];
  const fakeAnchor: any = {
    href: '',
    download: '',
    rel: '',
    click: vi.fn(() => downloads.push(fakeAnchor.download)),
  };
  const blobs: Blob[] = [];
  const deps: DownloadDeps = {
    createObjectURL: vi.fn((blob: Blob) => {
      blobs.push(blob);
      return `blob:mock-${blobs.length}`;
    }),
    revokeObjectURL: vi.fn(),
    createElement: vi.fn(() => fakeAnchor),
    appendChild: vi.fn(),
    removeChild: vi.fn(),
  };
  return { fakeAnchor, deps, blobs, downloads };
}

describe('downloadCuttingArtifactBundles (#591 machine output)', () => {
  it('un único bundle se descarga directo con su nombre de artefacto', async () => {
    const { fakeAnchor, deps, blobs, downloads } = captureDeps();
    const bundle = bundleFixture('corte-PRJ-1042-MEL_BLANCO_18.ptx', 'blanco');

    await downloadCuttingArtifactBundles([bundle], 'Cocina Moderna', deps);

    expect(blobs).toHaveLength(2);
    expect(downloads).toEqual([
      'corte-PRJ-1042-MEL_BLANCO_18.ptx',
      'corte-PRJ-1042-MEL_BLANCO_18.ptx.manifest.json',
    ]);
    expect(fakeAnchor.click).toHaveBeenCalledTimes(2);
    // Es el .ptx directo, no un zip.
    const text = new TextDecoder().decode(await blobs[0]!.arrayBuffer());
    expect(text).toContain('PTX-CONTENT blanco');
    expect(text.startsWith('PK')).toBe(false);
    expect(await blobs[1]!.text()).toBe('{}\n');
  });

  it('descarga directa entrega manifest companion con hash de los bytes exactos', async () => {
    const { deps, blobs, downloads } = captureDeps();
    const release = buildCad5ReadyRelease();
    const bundles = await generateSelectedCuttingOutput(release.plan, cad5Selection(), 'unified', {
      manufacturingLabels: manufacturingLabelProjectionFromDemand(release.demand),
    });

    const result = await downloadCuttingArtifactBundles(
      bundles,
      'Cocina Moderna',
      deps,
      'unified',
    );

    expect(result.filesCount).toBe(2);
    expect(downloads[1]).toBe(`${downloads[0]}.manifest.json`);
    const bytes = new Uint8Array(await blobs[0]!.arrayBuffer());
    const manifest = JSON.parse(await blobs[1]!.text()) as MachineArtifactBundle['manifest'];
    const actualHash = Array.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes).buffer)),
    ).map((value) => value.toString(16).padStart(2, '0')).join('');
    expect(manifest.artifacts[0]?.fileName).toBe(downloads[0]);
    expect(manifest.artifacts[0]?.sha256).toBe(actualHash);
    expect(manifest.outputCompatibilityProfileDigest).toBe(
      PTX_CADMATIC_4_R6_PROFILE.digest,
    );
  });

  it('varios bundles por material se empaquetan TODOS en un zip (regresión: solo bajaba el primero)', async () => {
    const { fakeAnchor, deps, blobs } = captureDeps();
    const blanco = bundleFixture('corte-PRJ-1042-MEL_BLANCO_18.ptx', 'blanco');
    const moscato = bundleFixture('corte-PRJ-1042-MEL_MOSCATO_18.ptx', 'moscato');

    await downloadCuttingArtifactBundles([blanco, moscato], 'Cocina Moderna', deps);

    expect(blobs).toHaveLength(1);
    expect(fakeAnchor.download).toBe('seccionadora-materiales-Cocina-Moderna.zip');
    expect(fakeAnchor.click).toHaveBeenCalledTimes(1);

    // Round-trip real del zip: ambos materiales presentes con su contenido.
    const zip = await JSZip.loadAsync(await blobs[0]!.arrayBuffer());
    const fileNames = Object.keys(zip.files);
    expect(fileNames).toContain('corte-PRJ-1042-MEL_BLANCO_18.ptx');
    expect(fileNames).toContain('corte-PRJ-1042-MEL_MOSCATO_18.ptx');
    expect(fileNames).toHaveLength(4);
    expect(await zip.file('corte-PRJ-1042-MEL_BLANCO_18.ptx')!.async('string')).toContain('blanco');
    expect(await zip.file('corte-PRJ-1042-MEL_MOSCATO_18.ptx')!.async('string')).toContain('moscato');
    expect(await zip.file('corte-PRJ-1042-MEL_BLANCO_18.ptx.manifest.json')!.async('string')).toBe('{}\n');
    expect(await zip.file('corte-PRJ-1042-MEL_MOSCATO_18.ptx.manifest.json')!.async('string')).toBe('{}\n');
  });
});

describe('robustez ZIP por material (hardening)', () => {
  function sheetWithMaterial(
    index: number,
    materialCode: string,
    materialName: string,
    pieces = 1,
  ): CutPlan['sheets'][number] {
    const base = buildCutPlanFixture().sheets[0]!;
    return {
      ...base,
      sheetIndex: index,
      materialCode,
      materialName,
      pieces: base.pieces.slice(0, pieces).map((p) => ({
        ...p,
        materialCode,
        materialName,
        sheetIndex: index,
      })),
    };
  }

  function planWithMaterials(
    ...materials: { code: string; name: string }[]
  ): CutPlan {
    return {
      ...buildCutPlanFixture(),
      sheets: materials.map((m, i) => sheetWithMaterial(i, m.code, m.name)),
      stats: {
        ...buildCutPlanFixture().stats,
        totalSheets: materials.length,
        totalPieces: materials.length,
      },
    };
  }

  it('un material en modo by-material también llega como ZIP válido con un PTX', async () => {
    const { fakeAnchor, deps, blobs } = captureDeps();
    const plan = planWithMaterials({ code: 'MEL_BLANCO_18', name: 'MDF Melamina Blanco 18mm' });

    await downloadCutPlanPtx(plan, { projectName: 'Cocina Una', mode: 'by-material' }, undefined, deps);

    expect(fakeAnchor.download).toBe('seccionadora-materiales-Cocina-Una.zip');
    const bytes = new Uint8Array(await blobs[0]!.arrayBuffer());
    // Firma PK: es un ZIP real, no un PTX suelto.
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    const zip = await JSZip.loadAsync(bytes);
    expect(Object.keys(zip.files)).toEqual(['corte-mdf-melamina-blanco-18mm.ptx']);
    const content = await zip.file('corte-mdf-melamina-blanco-18mm.ptx')!.async('string');
    expect(content).toContain('[HEADER]');
  });

  it('varios materiales → exactamente un PTX por material, orden determinista y sin extras', async () => {
    const { deps, blobs } = captureDeps();
    const plan = planWithMaterials(
      { code: 'ZZ_Z', name: 'ZZ Material Z' },
      { code: 'AA_A', name: 'AA Material A' },
      { code: 'MM_M', name: 'MM Material M' },
    );

    await downloadCutPlanPtx(plan, { projectName: 'Cocina Multi', mode: 'by-material' }, undefined, deps);

    const zip = await JSZip.loadAsync(new Uint8Array(await blobs[0]!.arrayBuffer()));
    // Orden alfabético determinista — independiente del orden de los sheets.
    expect(Object.keys(zip.files)).toEqual([
      'corte-aa-material-a.ptx',
      'corte-mm-material-m.ptx',
      'corte-zz-material-z.ptx',
    ]);
  });

  it('mismo input → mismo ZIP byte a byte (fechas fijas)', async () => {
    const plan = planWithMaterials(
      { code: 'MEL_BLANCO_18', name: 'MDF Melamina Blanco 18mm' },
      { code: 'FONDO_3', name: 'MDF Fondo Blanco 3mm' },
    );

    const run = async () => {
      const { deps, blobs } = captureDeps();
      await downloadCutPlanPtx(plan, { projectName: 'Cocina Det', mode: 'by-material' }, undefined, deps);
      return new Uint8Array(await blobs[0]!.arrayBuffer());
    };
    const first = await run();
    const second = await run();
    expect(second).toEqual(first);
  });

  it('bundles vacíos → error y cero descargas (nunca un ZIP vacío)', async () => {
    const { deps } = captureDeps();
    await expect(
      downloadCuttingArtifactBundles([], 'Cocina Vacía', deps),
    ).rejects.toThrow(/no hay archivos de corte/i);
    expect(deps.createObjectURL).not.toHaveBeenCalled();
  });

  it('nombres duplicados tras sanitización no se sobrescriben (sufijo -2)', async () => {
    const { fakeAnchor, deps, blobs } = captureDeps();
    const duplicado = bundleFixture('corte-mdf-blanco.ptx', 'uno');
    const duplicado2 = bundleFixture('corte-mdf-blanco.ptx', 'dos');

    await downloadCuttingArtifactBundles([duplicado, duplicado2], 'Cocina Dup', deps, 'by-material');

    expect(fakeAnchor.download).toBe('seccionadora-materiales-Cocina-Dup.zip');
    const zip = await JSZip.loadAsync(new Uint8Array(await blobs[0]!.arrayBuffer()));
    expect(Object.keys(zip.files).sort()).toEqual([
      'corte-mdf-blanco-2.ptx',
      'corte-mdf-blanco-2.ptx.manifest.json',
      'corte-mdf-blanco.ptx',
      'corte-mdf-blanco.ptx.manifest.json',
    ]);
    expect(await zip.file('corte-mdf-blanco.ptx')!.async('string')).toContain('PTX-CONTENT uno');
    expect(await zip.file('corte-mdf-blanco-2.ptx')!.async('string')).toContain('PTX-CONTENT dos');
  });

  it('error en una generación → no se descarga nada parcial', async () => {
    const { deps } = captureDeps();
    // El segundo material tiene un sheet sin piezas: generatePtxByMaterial
    // revienta al generar ese grupo y la descarga jamás ocurre.
    const plan: CutPlan = {
      ...buildCutPlanFixture(),
      sheets: [
        sheetWithMaterial(0, 'MEL_BLANCO_18', 'MDF Melamina Blanco 18mm'),
        sheetWithMaterial(1, 'FONDO_3', 'MDF Fondo Blanco 3mm', 0),
      ],
    };
    await expect(
      downloadCutPlanPtx(plan, { projectName: 'Cocina Falla', mode: 'by-material' }, undefined, deps),
    ).rejects.toThrow();
    expect(deps.createObjectURL).not.toHaveBeenCalled();
  });

  it('sin modo explícito sigue siendo un único PTX unificado (default explícito, no preferencia oculta)', async () => {
    const { fakeAnchor, deps, blobs } = captureDeps();
    const plan = planWithMaterials(
      { code: 'MEL_BLANCO_18', name: 'MDF Melamina Blanco 18mm' },
      { code: 'FONDO_3', name: 'MDF Fondo Blanco 3mm' },
    );
    await downloadCutPlanPtx(plan, { projectName: 'Cocina Default' }, undefined, deps);
    expect(fakeAnchor.download).toBe('Cocina-Default.ptx');
    const text = new TextDecoder().decode(await blobs[0]!.arrayBuffer());
    expect(text).toContain('[HEADER]');
  });
});
