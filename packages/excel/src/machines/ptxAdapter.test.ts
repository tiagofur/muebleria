import { describe, expect, it } from 'vitest';
import { AdapterSerializationBlocked } from '@granete/domain';
import { buildFixtureCuttingJob } from './machineOutputFixtures';
import {
  PTX_ADAPTER_1_3_0_HISTORICAL_IDENTITY,
  PTX_ADAPTER_INDUSTRIAL_CONTRACT,
  PTX_ADAPTER_1_4_0_HISTORICAL_IDENTITY,
  PTX_R6_FIELD_TEST_TITLE,
  PTX_ADAPTER_IMPLEMENTATION_DESCRIPTOR,
  PTX_POSTPROCESSOR_ADAPTER,
  PTX_R5_FIELD_TEST_TITLE,
  resolvePtxCompilerRoute,
} from './ptxAdapter';
import {
  PTX_CADMATIC_3_PROFILE,
  PTX_CADMATIC_4_PROFILE,
  PTX_CADMATIC_4_CANDIDATE_PROFILE,
  PTX_CADMATIC_4_R3_PROFILE,
  PTX_CADMATIC_4_R4_PROFILE,
  PTX_CADMATIC_4_R5_PROFILE,
  PTX_CADMATIC_4_R6_PROFILE,
  PTX_CADMATIC_5_PROFILE,
  PTX_GENERIC_PROFILE,
  SAW_HOMAG_PROFILE,
} from './profiles';
import { canonicalJson, sha256Hex } from './digest';
import { generatePtxString } from '../ptxCutPlanExport';
import { GOLDEN_TEXT } from '../ptx/cutPlanPtxGolden';
import { GOLDEN_R3_TEXT } from '../ptx/cutPlanPtxGoldenR3';
import { GOLDEN_R4_TEXT } from '../ptx/cutPlanPtxGoldenR4';

describe('PTX_POSTPROCESSOR_ADAPTER', () => {
  it('is ready for ptx-generic and produces bytes identical to the existing serializer', () => {
    const job = buildFixtureCuttingJob();
    const readiness = PTX_POSTPROCESSOR_ADAPTER.canSerialize(job, PTX_GENERIC_PROFILE);
    expect(readiness.ready).toBe(true);
    expect(readiness.reasons).toEqual([]);

    const bytes = PTX_POSTPROCESSOR_ADAPTER.serialize(job, PTX_GENERIC_PROFILE);
    const text = new TextDecoder().decode(bytes);
    const direct = generatePtxString({
      cutPlan: job.cutPlan,
      projectName: job.presentation?.projectName,
      customerName: job.presentation?.customerName,
      projectCode: job.presentation?.projectCode,
    });
    expect(text).toBe(direct);
    // The frozen #348 golden lock: adapter output must stay byte-identical
    // to the audited fixture PTX (fixture-board-001 r1).
    expect(text).toContain('JOB_NAME=fixture-board-001');
    expect(text).toContain('TOTAL_PIECES=7');
  });

  it('is deterministic: same job + profile produce identical bytes', () => {
    const job = buildFixtureCuttingJob();
    const a = PTX_POSTPROCESSOR_ADAPTER.serialize(job, PTX_GENERIC_PROFILE);
    const b = PTX_POSTPROCESSOR_ADAPTER.serialize(job, PTX_GENERIC_PROFILE);
    expect(a).toEqual(b);
  });

  it('keeps duplicate-dimension parts distinct (identity is never collapsed)', () => {
    const job = buildFixtureCuttingJob();
    const text = new TextDecoder().decode(
      PTX_POSTPROCESSOR_ADAPTER.serialize(job, PTX_GENERIC_PROFILE),
    );
    expect(text).toContain('"fixture-part-001"');
    expect(text).toContain('"fixture-part-002"');
    expect(text).toContain('"fixture-label-001"');
    expect(text).toContain('"fixture-label-002"');
  });

  it('fails closed for every CADmatic profile (FIELD_FORMAT_EVIDENCE_REQUIRED)', () => {
    const job = buildFixtureCuttingJob();
    for (const profile of [
      PTX_CADMATIC_3_PROFILE,
      PTX_CADMATIC_4_PROFILE,
      PTX_CADMATIC_5_PROFILE,
    ]) {
      const readiness = PTX_POSTPROCESSOR_ADAPTER.canSerialize(job, profile);
      expect(readiness.ready, profile.ref.outputCompatibilityProfileId).toBe(false);
      const codes = readiness.reasons.map((r) => r.code);
      expect(codes.every((c) => c === 'FIELD_FORMAT_EVIDENCE_REQUIRED')).toBe(true);
      expect(readiness.reasons.length).toBeGreaterThanOrEqual(
        PTX_POSTPROCESSOR_ADAPTER.requiredDimensions.length,
      );

      expect(() => PTX_POSTPROCESSOR_ADAPTER.serialize(job, profile)).toThrow(
        AdapterSerializationBlocked,
      );
    }
  });

  it('rejects profiles of another format family (no extension-only compatibility)', () => {
    const job = buildFixtureCuttingJob();
    const readiness = PTX_POSTPROCESSOR_ADAPTER.canSerialize(job, SAW_HOMAG_PROFILE);
    expect(readiness.ready).toBe(false);
    expect(readiness.reasons.map((r) => r.code)).toContain('FORMAT_FAMILY_MISMATCH');
  });

  it('implementation digest matches its canonical descriptor (behavior identity)', async () => {
    const digest = await sha256Hex(canonicalJson(PTX_ADAPTER_IMPLEMENTATION_DESCRIPTOR));
    expect(digest).toBe(PTX_POSTPROCESSOR_ADAPTER.implementationDigest);
  });

  it('binds the implementation digest to effective r2/r3/r4 options and stable industrial goldens', async () => {
    const contract = PTX_ADAPTER_INDUSTRIAL_CONTRACT;
    expect(contract.implementationDigest).toBe(PTX_POSTPROCESSOR_ADAPTER.implementationDigest);
    expect(await sha256Hex(canonicalJson(PTX_ADAPTER_IMPLEMENTATION_DESCRIPTOR))).toBe(
      contract.implementationDigest,
    );
    expect(contract.profiles.r2.digest).toBe(PTX_CADMATIC_4_CANDIDATE_PROFILE.digest);
    expect(contract.profiles.r3.digest).toBe(PTX_CADMATIC_4_R3_PROFILE.digest);
    expect(await sha256Hex(GOLDEN_TEXT)).toBe(contract.profiles.r2.goldenBytesSha256);
    expect(await sha256Hex(GOLDEN_R3_TEXT)).toBe(contract.profiles.r3.goldenBytesSha256);
    expect(contract.profiles.r4.digest).toBe(PTX_CADMATIC_4_R4_PROFILE.digest);
    expect(await sha256Hex(GOLDEN_R4_TEXT)).toBe(contract.profiles.r4.goldenBytesSha256);

    const legacyBytes = PTX_POSTPROCESSOR_ADAPTER.serialize(
      buildFixtureCuttingJob(),
      PTX_GENERIC_PROFILE,
    );
    expect(await sha256Hex(legacyBytes)).toBe(contract.legacyGoldenBytesSha256);

    const r2 = resolvePtxCompilerRoute(PTX_CADMATIC_4_CANDIDATE_PROFILE).config!;
    const r3 = resolvePtxCompilerRoute(PTX_CADMATIC_4_R3_PROFILE).config!;
    expect(r2.compileOptions).toMatchObject({
      trimType: 1,
      includeVectors: undefined,
      supportsPositiveTrim: undefined,
    });
    expect(r2.allowedFunctions).toEqual([0, 1, 2, 3]);
    expect(r3.compileOptions).toMatchObject({
      trimType: 1,
      includeVectors: undefined,
      supportsPositiveTrim: true,
    });
    expect(r3.allowedFunctions).toEqual([0, 1, 2, 3, 92]);
    const r4 = resolvePtxCompilerRoute(PTX_CADMATIC_4_R4_PROFILE).config!;
    expect(r4.compileOptions).toMatchObject({
      trimType: 1,
      includeVectors: undefined,
      supportsPositiveTrim: true,
      offcutsWithQuantity: true,
      offcutsBeforePatterns: true,
      offcutCutMarkers: 'function92-only',
      partCodeAuthority: 'workshop-labelref',
      partCodeMaxLength: 50,
    });
    expect(r4.allowedFunctions).toEqual([0, 1, 2, 3, 92]);
    const r5 = resolvePtxCompilerRoute(PTX_CADMATIC_4_R5_PROFILE).config!;
    expect(r5.compileOptions).toMatchObject({
      title: PTX_R5_FIELD_TEST_TITLE,
      trimType: 1,
      includeVectors: undefined,
      supportsPositiveTrim: true,
      offcutsWithQuantity: true,
      offcutsBeforePatterns: true,
      offcutCutMarkers: 'function92-only',
      partCodeAuthority: 'workshop-labelref',
      partCodeMaxLength: 50,
      strictSpecPreflight: 'pattern-exchange-v1',
      partsReqDimensionPolicy: 'part-local-pre-rotation-cut',
      partsUdi: 'structural',
    });
    expect(r5.compileOptions.receiverPolicy?.id).toBe('HPP250-CAD4-R5-CANDIDATE');
    expect(r5.allowedFunctions).toEqual([0, 1, 2, 3, 92]);
    expect(PTX_R5_FIELD_TEST_TITLE.length).toBeLessThanOrEqual(25);
    expect(contract.behaviorMarkers).toEqual({
      compilerRoutes: ['ptx-cadmatic-4@r2', 'ptx-cadmatic-4@r3', 'ptx-cadmatic-4@r4', 'ptx-cadmatic-4@r5', 'ptx-cadmatic-4@r6'],
      r3TrimProjection: 'fixed-frame-trim-type-1-vectors-off',
      r3ReleaseScheduling: 'phase-2-rest-remnant-function-92-before-dependent-recut',
      r4OffcutQuantity: 'ofc-qty-1-92-paired-offcuts-only',
      r4OffcutOrdering: 'offcuts-declared-before-patterns-no-forward-xn',
      r4OffcutMarkers: 'xn-references-only-on-function-92',
      r4OffcutCode: 'empty-field-internal-region-id-not-serialized',
      r4PartCodes: 'workshop-labelref-unique-per-piece-max-50-fail-closed',
      r5Title: 'granete-r5-field-test-21-chars-spec-limit-25',
      r5SpecPreflight: 'pattern-exchange-v1-document-and-serialized-bytes',
      r5PartsReqDimensions: 'part-local-pre-rotation-cut',
      r5PartsUdi: 'structural-info-cells-empty-without-authority',
      r5ReceiverPolicy: 'hpp250-cad4-r5-candidate',
      r5LabelAuthority: 'neutral-frozen-release-projection-1-1-coverage-fail-closed',
      r5CncAuthority: 'drawing-barcode1-only-with-explicit-machining-frozen-scope',
      r5LegacyFallback: 'none-block-instead',
      r6Title: 'granete-r6-field-test-21-chars-spec-limit-25',
      r6PatternTypes: 'type-0-longitudinal-rip-only-crosscut-first-blocks',
      r6RecordShapes: 'jobs-status-1-trailing-empty-cells-trimmed-udi-4-info-cells',
      readback: 'parser-plus-independent-cut-program-verifier',
      legacyRoute: 'ptx-generic@r1-only',
    });
    expect(contract.profiles.r5.digest).toBe(PTX_CADMATIC_4_R5_PROFILE.digest);
    expect(contract.profiles.r6.digest).toBe(PTX_CADMATIC_4_R6_PROFILE.digest);
    // #1769: r6 adds exactly its two customer-sample decisions on r5.
    const r6 = resolvePtxCompilerRoute(PTX_CADMATIC_4_R6_PROFILE).config!;
    expect(r6.compileOptions.patternTypePolicy).toBe('longitudinal-rip-only');
    expect(r6.compileOptions.fieldSampleShape).toBe('hpp250-samples-v1');
    expect(r6.rowShape).toBe('field-sample-v1');
    expect(r6.compileOptions.title).toBe(PTX_R6_FIELD_TEST_TITLE);
    // #793 §18: the 1.3.0 identity stays recorded as immutable evidence and
    // a persisted r4/1.3.0 selection surfaces stale blockers, never a
    // silent retarget.
    expect(PTX_ADAPTER_1_3_0_HISTORICAL_IDENTITY).toEqual({
      postprocessorAdapterId: 'granete-ptx',
      adapterVersion: '1.3.0',
      implementationDigest: 'e856f8e88ba4deb7077ba24f4182378a8d706591bd8831affa0b45370d56584c',
    });
    expect(PTX_ADAPTER_1_4_0_HISTORICAL_IDENTITY).toEqual({
      postprocessorAdapterId: 'granete-ptx',
      adapterVersion: '1.4.0',
      implementationDigest: '8c13f67bfc8f1354984b90bbea1a3719b91905b62d63af570eec3d83a52a7916',
    });
    expect(PTX_POSTPROCESSOR_ADAPTER.adapterVersion).toBe('1.5.0');
  });

  it('requires exactly the dimensions the serializer consumes', () => {
    const required = new Set(PTX_POSTPROCESSOR_ADAPTER.requiredDimensions);
    for (const dimension of Object.keys(PTX_GENERIC_PROFILE.dimensions)) {
      expect(required.has(dimension)).toBe(true);
    }
  });
});
