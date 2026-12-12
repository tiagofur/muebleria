import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CUT_PLAN_CONFIG,
  optimizeCutPlan,
  type AdapterBlockReason,
  type MachineOutputSelection,
  type ProductionCutRow,
} from '@granete/domain';
import {
  KNOWN_MACHINE_PROFILES,
  KNOWN_OUTPUT_PROFILES,
  evaluateSelectedCuttingOutputReadiness,
  generateSelectedCuttingOutput,
  resolveManufacturingOutputTarget,
} from './outputSelectionResolver';
import {
  CLIENT_A_HPP250_PROFILE,
  MPR_WOODWOP_PROFILE,
  PTX_CADMATIC_4_PROFILE,
  PTX_CADMATIC_4_R5_PROFILE,
  PTX_CADMATIC_4_R6_PROFILE,
  PTX_GENERIC_PROFILE,
} from './profiles';
import { PTX_ADAPTER_IMPLEMENTATION_DESCRIPTOR, PTX_POSTPROCESSOR_ADAPTER } from './ptxAdapter';
import { buildFixtureCuttingJob } from './machineOutputFixtures';
import { generateMachineArtifact } from './machineArtifacts';
import { buildR5GateFixture, r5GateSelection } from '../ptx/r5FieldCandidateFixture';

function cuttingSelection(profileId: string): MachineOutputSelection {
  const profile = KNOWN_OUTPUT_PROFILES.find(
    (p) => p.ref.outputCompatibilityProfileId === profileId,
  )!;
  return {
    operation: 'cutting',
    machineProfileId: CLIENT_A_HPP250_PROFILE.ref.machineProfileId,
    machineProfileRevisionId: CLIENT_A_HPP250_PROFILE.ref.machineProfileRevisionId,
    outputCompatibilityProfileId: profile.ref.outputCompatibilityProfileId,
    outputCompatibilityProfileRevisionId: profile.ref.revisionId,
    outputCompatibilityProfileDigest: profile.digest,
    postprocessorAdapterId: PTX_POSTPROCESSOR_ADAPTER.postprocessorAdapterId,
    postprocessorAdapterVersion: PTX_POSTPROCESSOR_ADAPTER.adapterVersion,
    postprocessorImplementationDigest: PTX_POSTPROCESSOR_ADAPTER.implementationDigest,
  };
}

function validCad4Plan() {
  const row: ProductionCutRow = {
    quantity: 1,
    lengthMm: 450,
    widthMm: 320,
    description: 'Panel lab',
    materialName: 'Lab Board 18',
    materialCode: 'LAB18',
    grain: 1,
    L1: 0,
    L2: 0,
    W1: 0,
    W2: 0,
    partCode: 'P1',
    partName: 'Panel lab',
    labelRef: 'MOD-LAB-P1',
    moduleCode: 'M01',
    thicknessMm: 18,
  };
  return optimizeCutPlan('readiness-real-plan', [row], [{
    id: 'lab18',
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
  }], {
    ...DEFAULT_CUT_PLAN_CONFIG,
    sawKerfMm: 4,
    trim: { topMm: 0, bottomMm: 0, leftMm: 0, rightMm: 0 },
  });
}

describe('resolveManufacturingOutputTarget', () => {
  it('returns NO_OUTPUT_CONFIGURED when nothing is selected (never a silent default)', () => {
    const result = resolveManufacturingOutputTarget(undefined, 'cutting');
    expect(result.status).toBe('NO_OUTPUT_CONFIGURED');
    const wrongOperation = resolveManufacturingOutputTarget(
      cuttingSelection('ptx-generic'),
      'machining',
    );
    expect(wrongOperation.status).toBe('NO_OUTPUT_CONFIGURED');
  });

  it('resolves the exact selected generic tuple as ready with zero blockers', () => {
    const result = resolveManufacturingOutputTarget(cuttingSelection('ptx-generic'), 'cutting');
    expect(result.status).toBe('CONFIGURED');
    if (result.status !== 'CONFIGURED') return;
    expect(result.machineLabel).toBe('HOLZMA (HOMAG) HPP 250');
    expect(result.profileLabel).toBe('ptx-generic@r1');
    expect(result.adapterLabel).toBe(`granete-ptx · ${PTX_ADAPTER_IMPLEMENTATION_DESCRIPTOR.adapterVersion}`);
    expect(result.supportStatus).toBe('NOT_TESTED');
    expect(result.readiness.ready).toBe(true);
    expect(result.readiness.reasons).toEqual([]);
  });

  it('CADmatic 4: la revisión candidata r6 resuelve lista; los pins históricos r1..r5 quedan stale sin fallback', () => {
    const current = resolveManufacturingOutputTarget(cuttingSelection('ptx-cadmatic-4'), 'cutting');
    expect(current.status).toBe('CONFIGURED');
    if (current.status !== 'CONFIGURED') return;
    expect(current.profileLabel).toBe('ptx-cadmatic-4@r6');
    expect(current.supportStatus).toBe('NOT_TESTED');
    // Catalog-level readiness: dimensions are evidenced. The job-level label
    // authority gate is evaluated against the real job (tests below).
    expect(current.readiness.ready).toBe(true);
    expect(current.readiness.reasons).toEqual([]);

    for (const staleRevision of ['r1', 'r2', 'r3', 'r4', 'r5']) {
      const stale = {
        ...cuttingSelection('ptx-cadmatic-4'),
        outputCompatibilityProfileRevisionId: staleRevision,
      };
      const staleResult = resolveManufacturingOutputTarget(stale, 'cutting');
      expect(staleResult.status).toBe('CONFIGURED');
      if (staleResult.status !== 'CONFIGURED') return;
      expect(staleResult.profileLabel).toBe(`ptx-cadmatic-4@${staleRevision}`);
      expect(staleResult.readiness.ready).toBe(false);
      expect(staleResult.readiness.reasons.map((r) => r.code)).toContain('PROFILE_DIGEST_MISMATCH');
      // Still the selected profile — no generic substitution and no automatic
      // retarget to the current revision (#793 §18: r4/1.3.0 pins never
      // silently retarget to r5).
      expect(staleResult.selection.outputCompatibilityProfileId).toBe('ptx-cadmatic-4');
      expect(staleResult.selection.outputCompatibilityProfileRevisionId).toBe(staleRevision);
    }
  });

  it('#1817: CADmatic 4 expone el kerf uniforme de su política receptora (4.4); el genérico no fija kerf', () => {
    const cadmatic = resolveManufacturingOutputTarget(cuttingSelection('ptx-cadmatic-4'), 'cutting');
    expect(cadmatic.status).toBe('CONFIGURED');
    if (cadmatic.status !== 'CONFIGURED') return;
    expect(cadmatic.sawKerfMm).toBe(4.4);
    expect(cadmatic.cutTrimMm).toEqual({ topMm: 0, bottomMm: 10, leftMm: 10, rightMm: 0 });

    const generic = resolveManufacturingOutputTarget(cuttingSelection('ptx-generic'), 'cutting');
    expect(generic.status).toBe('CONFIGURED');
    if (generic.status !== 'CONFIGURED') return;
    expect(generic.sawKerfMm).toBeUndefined();
    expect(generic.cutTrimMm).toBeUndefined();
  });

  it('CADmatic 3/5 siguen bloqueados por evidencia ausente y NUNCA caen al genérico', () => {
    for (const profileId of ['ptx-cadmatic-3', 'ptx-cadmatic-5']) {
      const result = evaluateSelectedCuttingOutputReadiness(
        buildFixtureCuttingJob().cutPlan,
        cuttingSelection(profileId),
      );
      expect(result.status).toBe('CONFIGURED');
      if (result.status !== 'CONFIGURED') return;
      expect(result.readiness.ready).toBe(false);
      const codes = result.readiness.reasons.map((r) => r.code);
      expect(codes).toContain('FIELD_FORMAT_EVIDENCE_REQUIRED');
      expect(codes).not.toContain('SERIALIZER_NOT_IMPLEMENTED');
      expect(result.selection.outputCompatibilityProfileId).toBe(profileId);
    }
  });

  it('machining MPR r2 (serializer B2) reads ready en settings; la r1 histórica queda stale', () => {
    // #879 B2: el probe de settings filtra PROGRAM_GRANULARITY_UNSUPPORTED
    // para familias per-piece (kdt y mpr) — el serializer candidato lee
    // Configurada; la validación de instalación sigue #352/NOT_TESTED.
    const current: MachineOutputSelection = {
      operation: 'machining',
      machineProfileId: 'client-a-machine-a-bhx050',
      machineProfileRevisionId: 'r1',
      outputCompatibilityProfileId: 'mpr-woodwop',
      outputCompatibilityProfileRevisionId: 'r2',
      outputCompatibilityProfileDigest: MPR_WOODWOP_PROFILE.digest,
      postprocessorAdapterId: 'woodwop-mpr',
      postprocessorAdapterVersion: '0.2.0',
      postprocessorImplementationDigest: '78a7948d08580054b594d7387a4d49dacf89510f3f623bdc824fa30cf527d3a1',
    };
    const result = resolveManufacturingOutputTarget(current, 'machining');
    expect(result.status).toBe('CONFIGURED');
    if (result.status !== 'CONFIGURED') return;
    expect(result.readiness.ready).toBe(true);

    // r1 histórica: stale blocker, nunca retarget automático a r2.
    const historical = {
      ...current,
      outputCompatibilityProfileRevisionId: 'r1',
      outputCompatibilityProfileDigest: '28369cb293fcc77db20b11a4dfda795dc9f3346ea2d70e756286ba46de03fdf1',
      postprocessorAdapterVersion: '0.1.0',
      postprocessorImplementationDigest: '4ae7d19fb29c555c5de0346d06ae88cbc47bfa043b80222b9d427705c5c7e782',
    };
    const stale = resolveManufacturingOutputTarget(historical, 'machining');
    expect(stale.status).toBe('CONFIGURED');
    if (stale.status !== 'CONFIGURED') return;
    expect(stale.readiness.ready).toBe(false);
    expect(stale.readiness.reasons.map((r) => r.code)).toContain('PROFILE_DIGEST_MISMATCH');
  });

  it('stale references surface typed blockers instead of substituting another profile', () => {
    const stale = {
      ...cuttingSelection('ptx-generic'),
      outputCompatibilityProfileRevisionId: 'r0',
    };
    const result = resolveManufacturingOutputTarget(stale, 'cutting');
    expect(result.status).toBe('CONFIGURED');
    if (result.status !== 'CONFIGURED') return;
    expect(result.readiness.ready).toBe(false);
    expect(result.readiness.reasons.map((r) => r.code)).toContain('PROFILE_DIGEST_MISMATCH');
    // Still the selected profile — never another one.
    expect(result.profileLabel).toBe('ptx-generic@r0');
    expect(result.selection.outputCompatibilityProfileRevisionId).toBe('r0');
  });

  it('un registro histórico sin digest queda stale aunque id y revisión coincidan', () => {
    const historical = {
      ...cuttingSelection('ptx-cadmatic-4'),
      outputCompatibilityProfileDigest: null,
    };
    const result = resolveManufacturingOutputTarget(historical, 'cutting');
    expect(result.status).toBe('CONFIGURED');
    if (result.status !== 'CONFIGURED') return;
    expect(result.profileLabel).toBe('ptx-cadmatic-4@r6');
    expect(result.readiness.ready).toBe(false);
    expect(result.readiness.reasons[0]?.detail).toContain('sin digest histórico');
  });

  it('at most one target per operation — the resolver returns a single tuple, never a list', () => {
    for (const machine of KNOWN_MACHINE_PROFILES) {
      // client-a (HPP 250 / BHX 050) y client-b (KDT Flexdrill 1200, #1005):
      // el catálogo sólo registra máquinas con dossier en el repo.
      expect(['client-a', 'client-b']).toContain(machine.identity.opaqueClientKey);
    }
    const result = resolveManufacturingOutputTarget(cuttingSelection('ptx-generic'), 'cutting');
    expect(Array.isArray((result as { selection?: unknown }).selection)).toBe(false);
  });

  it('r5: readiness contra el CutPlan activo exige la autoridad de etiquetas; con ella ready=true genera sin otro fallo', async () => {
    const { plan, projection } = buildR5GateFixture();
    const selection = r5GateSelection(PTX_POSTPROCESSOR_ADAPTER, PTX_CADMATIC_4_R6_PROFILE);
    // Bare readiness (no label authority on the synthetic job) BLOCKS with
    // the specific r5 gate — never a silent generic fallback.
    const bare = evaluateSelectedCuttingOutputReadiness(plan, selection);
    expect(bare.status).toBe('CONFIGURED');
    if (bare.status !== 'CONFIGURED') return;
    expect(bare.readiness.ready).toBe(false);
    expect(bare.readiness.reasons.map((r) => r.code)).toContain('ptx_compile.label_authority_missing');
    // The productive route WITH the frozen projection generates exactly one
    // r5 artifact (job-level gate re-evaluated on the labeled job).
    const bundles = await generateSelectedCuttingOutput(plan, selection, 'unified', {
      manufacturingLabels: projection,
    });
    expect(bundles).toHaveLength(1);
  });

  it('r5: invalida inmediatamente un plan activo sin cutProgram (con etiquetas) y preserva ptx_compile.*', async () => {
    const { plan, projection } = buildR5GateFixture();
    const invalid = {
      ...plan,
      id: `${plan.id}-missing-program`,
      version: plan.version + 1,
      sheets: plan.sheets.map((sheet, index) =>
        index === 0 ? { ...sheet, cutProgram: undefined } : sheet,
      ),
    };
    const selection = r5GateSelection(PTX_POSTPROCESSOR_ADAPTER, PTX_CADMATIC_4_R6_PROFILE);
    // Bare readiness surfaces the label-authority gate first (fail-closed
    // ordering); with labels the compile preflight surfaces the exact cause.
    const bare = evaluateSelectedCuttingOutputReadiness(invalid, selection);
    expect(bare.status).toBe('CONFIGURED');
    if (bare.status !== 'CONFIGURED') return;
    expect(bare.readiness.ready).toBe(false);

    const thrown = await generateSelectedCuttingOutput(invalid, selection, 'unified', {
      manufacturingLabels: projection,
    }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as { context?: { reasons?: AdapterBlockReason[] } }).context?.reasons?.[0]?.code)
      .toBe('ptx_compile.missing_cut_program');
  });

  it('generating through the resolved ready target produces exactly one output byte-identical to the golden', async () => {
    const result = resolveManufacturingOutputTarget(cuttingSelection('ptx-generic'), 'cutting');
    expect(result.status === 'CONFIGURED' && result.readiness.ready).toBe(true);
    if (result.status !== 'CONFIGURED' || !result.readiness.ready) return;

    const bundle = await generateMachineArtifact({
      job: buildFixtureCuttingJob(),
      adapter: PTX_POSTPROCESSOR_ADAPTER,
      profile: PTX_GENERIC_PROFILE,
      kind: 'ptx',
      schemaVersion: '1.14',
      fileName: 'corte-seleccionado.ptx',
      machineProfile: {
        ref: CLIENT_A_HPP250_PROFILE.ref,
        supported: CLIENT_A_HPP250_PROFILE.supported,
      },
    });
    expect(bundle.manifest.artifacts).toHaveLength(1);
    expect(bundle.artifact.sha256).toBe(
      '544dcae574bc19e19f934f96b2ad1dc104a2d7b1f668262a83ae09df72510f09',
    );
  });
});

describe('generateSelectedCuttingOutput — bundling mode (#591)', () => {
  // The frozen validation fixture carries 2 materials, which is exactly the
  // scenario the per-material mode must split.
  function fixturePlan() {
    return buildFixtureCuttingJob().cutPlan;
  }

  function materialCodes(plan: ReturnType<typeof fixturePlan>): string[] {
    return [...new Set(plan.sheets.map((s) => s.materialCode || s.materialName || 'DEFAULT'))];
  }

  it('unified (default) produces exactly one artifact named corte-<projectId>', async () => {
    const plan = fixturePlan();
    const bundles = await generateSelectedCuttingOutput(plan, cuttingSelection('ptx-generic'));
    expect(bundles).toHaveLength(1);
    expect(bundles[0]!.artifact.fileName).toBe(`corte-${plan.projectId}.ptx`);
    expect(bundles[0]!.manifest.artifacts).toHaveLength(1);
  });

  it('by-material produces one artifact per material with isolated content', async () => {
    const plan = fixturePlan();
    const materials = materialCodes(plan);
    expect(materials.length).toBeGreaterThanOrEqual(2);

    const bundles = await generateSelectedCuttingOutput(
      plan,
      cuttingSelection('ptx-generic'),
      'by-material',
    );

    expect(bundles).toHaveLength(materials.length);
    const fileNames = bundles.map((b) => b.artifact.fileName);
    expect(new Set(fileNames).size).toBe(fileNames.length);

    // Every material code appears in exactly one file — no cross-material
    // leakage and no silently dropped material.
    const seen = new Map<string, number>();
    for (const bundle of bundles) {
      const content = new TextDecoder().decode(bundle.artifact.bytes);
      for (const code of materials) {
        if (content.includes(code)) {
          seen.set(code, (seen.get(code) ?? 0) + 1);
        }
      }
      expect(bundle.manifest.artifacts).toHaveLength(1);
    }
    for (const code of materials) {
      expect(seen.get(code)).toBe(1);
    }

    // Distinct jobIds keep the per-material manifests independently addressable.
    const jobIds = bundles.map((b) => b.manifest.jobId);
    expect(new Set(jobIds).size).toBe(jobIds.length);
  });

  it('by-material with a single material yields one file carrying the material in its name', async () => {
    const plan = fixturePlan();
    const only = materialCodes(plan)[0]!;
    const singleMaterialPlan = {
      ...plan,
      sheets: plan.sheets.filter((s) => (s.materialCode || s.materialName || 'DEFAULT') === only),
    };

    const bundles = await generateSelectedCuttingOutput(
      singleMaterialPlan,
      cuttingSelection('ptx-generic'),
      'by-material',
    );

    expect(bundles).toHaveLength(1);
    // El nombre legible del material gana sobre el código técnico.
    expect(bundles[0]!.artifact.fileName).toBe('corte-tablero-sintetico-a-18mm.ptx');
  });

  it('by-material with an empty plan throws exactly like unified (no invented output)', async () => {
    const plan = fixturePlan();
    const empty = { ...plan, sheets: [] };
    await expect(
      generateSelectedCuttingOutput(empty, cuttingSelection('ptx-generic'), 'by-material'),
    ).rejects.toThrow(/no tiene tableros/i);
    await expect(
      generateSelectedCuttingOutput(empty, cuttingSelection('ptx-generic')),
    ).rejects.toThrow(/no tiene tableros/i);
  });

  it('a blocked target still throws before any mode is applied (no silent fallback)', async () => {
    const plan = fixturePlan();
    await expect(
      generateSelectedCuttingOutput(plan, cuttingSelection('ptx-cadmatic-3'), 'by-material'),
    ).rejects.toThrow();
  });

  it('unified prefiere el nombre legible de la obra sobre el ID técnico', async () => {
    const plan = { ...fixturePlan(), projectName: 'Cocina de la Ana' };
    const bundles = await generateSelectedCuttingOutput(
      plan,
      cuttingSelection('ptx-generic'),
    );
    expect(bundles).toHaveLength(1);
    expect(bundles[0]!.artifact.fileName).toBe('corte-cocina-de-la-ana.ptx');
  });

  it('by-material resuelve colisiones de nombre con sufijo determinista', async () => {
    const plan = fixturePlan();
    // Los dos materiales del fixture pasan a llamarse igual (sanitizan igual).
    const colliding = {
      ...plan,
      sheets: plan.sheets.map((s) => ({ ...s, materialName: 'MDF Blanco' })),
    };
    const bundles = await generateSelectedCuttingOutput(
      colliding,
      cuttingSelection('ptx-generic'),
      'by-material',
    );
    expect(bundles).toHaveLength(2);
    const names = bundles.map((b) => b.artifact.fileName).sort();
    expect(names).toEqual(['corte-mdf-blanco-2.ptx', 'corte-mdf-blanco.ptx']);
  });
});
