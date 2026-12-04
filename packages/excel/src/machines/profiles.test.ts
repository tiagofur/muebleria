import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  canonicalProfileData,
  CLIENT_A_BHX050_PROFILE,
  CLIENT_A_HPP250_PROFILE,
  CLIENT_B_KDT_FLEXDRILL_1200_PROFILE,
  KDT_FLEXDRILL_1200_PROFILE,
  KDT_FLEXDRILL_1200_PROFILE_R1,
  MPR_WOODWOP_PROFILE,
  MPR_WOODWOP_PROFILE_R1,
  PTX_CADMATIC_3_PROFILE,
  PTX_CADMATIC_4_CANDIDATE_PROFILE,
  PTX_CADMATIC_4_PROFILE,
  PTX_CADMATIC_4_R3_PROFILE,
  PTX_CADMATIC_4_R4_PROFILE,
  PTX_CADMATIC_4_R5_PROFILE,
  PTX_CADMATIC_4_R6_PROFILE,
  PTX_CADMATIC_5_PROFILE,
  PTX_GENERIC_PROFILE,
  SAW_HOMAG_PROFILE,
} from './profiles';
import { sha256Hex } from './digest';
import { PTX_POSTPROCESSOR_ADAPTER } from './ptxAdapter';
import { KDT_POSTPROCESSOR_ADAPTER } from './kdtAdapter';

const ALL_PROFILES = [
  PTX_GENERIC_PROFILE,
  PTX_CADMATIC_3_PROFILE,
  PTX_CADMATIC_4_PROFILE,
  PTX_CADMATIC_4_CANDIDATE_PROFILE,
  PTX_CADMATIC_4_R3_PROFILE,
  PTX_CADMATIC_4_R4_PROFILE,
  PTX_CADMATIC_4_R5_PROFILE,
  PTX_CADMATIC_4_R6_PROFILE,
  PTX_CADMATIC_5_PROFILE,
  SAW_HOMAG_PROFILE,
  MPR_WOODWOP_PROFILE,
  MPR_WOODWOP_PROFILE_R1,
  KDT_FLEXDRILL_1200_PROFILE,
  KDT_FLEXDRILL_1200_PROFILE_R1,
];

describe('machine output profiles', () => {
  it('recorded digests match the canonical profile data (revision integrity)', async () => {
    for (const profile of ALL_PROFILES) {
      const digest = await sha256Hex(canonicalProfileData(profile));
      expect(digest, `${profile.ref.outputCompatibilityProfileId}@${profile.ref.revisionId}`).toBe(
        profile.digest,
      );
    }
  });

  it('ptx-generic carries exactly the audited repo serializer dimensions', () => {
    expect(PTX_GENERIC_PROFILE.dimensions).toEqual({
      fileExtension: 'ptx',
      encoding: 'ascii',
      lineEnding: 'crlf',
      decimalPlaces: 1,
      headerVersion: '1.14',
      unit: 'mm',
    });
    expect(PTX_GENERIC_PROFILE.pendingEvidence).toEqual([]);
  });

  it('CADmatic profiles declare zero evidenced dimensions and pending evidence', () => {
    for (const profile of [PTX_CADMATIC_3_PROFILE, PTX_CADMATIC_4_PROFILE, PTX_CADMATIC_5_PROFILE]) {
      expect(profile.dimensions).toEqual({});
      expect(profile.pendingEvidence).toContain('encoding');
      expect(profile.pendingEvidence).toContain('recordOrdering');
      expect(profile.targetSoftware?.provenance).toBe('FIELD_VERIFICATION_REQUIRED');
      expect(profile.supportStatus).toBe('NOT_TESTED');
    }
  });

  it('CADmatic 4 r2 (candidato) declara todas las opciones efectivas y sigue NOT_TESTED', () => {
    expect(PTX_CADMATIC_4_CANDIDATE_PROFILE.ref).toEqual({
      outputCompatibilityProfileId: 'ptx-cadmatic-4',
      revisionId: 'r2',
    });
    expect(PTX_CADMATIC_4_CANDIDATE_PROFILE.dimensions).toEqual({
      fileExtension: 'ptx',
      encoding: 'ascii',
      lineEnding: 'crlf',
      decimalPlaces: 2,
      headerVersion: '1',
      unit: 'mm',
      headerOrigin: 0,
      trimType: 1,
      includeVectors: false,
      supportsPositiveTrim: false,
      supportedFunctions: '0,1,2,3',
    });
    // Lo que sigue sin evidencia es del RECEPTOR, no de la sintaxis que este
    // repo implementa: el estado de campo NO se promueve por metadata.
    expect(PTX_CADMATIC_4_CANDIDATE_PROFILE.pendingEvidence).toEqual([
      'fieldAvailability',
      'recordOrdering',
      'characterRestrictions',
      'filenameConstraints',
    ]);
    expect(PTX_CADMATIC_4_CANDIDATE_PROFILE.supportStatus).toBe('NOT_TESTED');
    expect(PTX_CADMATIC_4_CANDIDATE_PROFILE.targetSoftware).toEqual({
      name: 'CADmatic',
      version: '4',
      provenance: 'FIELD_VERIFICATION_REQUIRED',
    });
  });

  it('SAW declares zero evidenced dimensions; MPR r1 es histórica y r2 lleva las del serializer (#879 B2)', () => {
    expect(SAW_HOMAG_PROFILE.dimensions).toEqual({});
    expect(SAW_HOMAG_PROFILE.pendingEvidence.length).toBeGreaterThan(0);
    expect(MPR_WOODWOP_PROFILE_R1.dimensions).toEqual({});
    expect(MPR_WOODWOP_PROFILE_R1.ref.revisionId).toBe('r1');
    expect(MPR_WOODWOP_PROFILE.dimensions.fileExtension).toBe('mpr');
    expect(MPR_WOODWOP_PROFILE.dimensions.encoding).toBe('ascii');
    expect(MPR_WOODWOP_PROFILE.dimensions.operationMacros).toBe(
      'vertical-drilling,horizontal-drilling',
    );
    expect(MPR_WOODWOP_PROFILE.pendingEvidence).toContain('filenameConstraints');
    expect(MPR_WOODWOP_PROFILE.pendingEvidence).toContain('controlSoftwareVersion');
    expect(MPR_WOODWOP_PROFILE.supportStatus).toBe('NOT_TESTED');
    expect(MPR_WOODWOP_PROFILE.evidenceUri).toBe('docs/machines/bhx050/woodwop-mpr/README.md');
  });

  it('KDT r1 (histórica) declara cero dimensiones; r2 lleva las dimensiones del writer (#1005 K2)', () => {
    expect(KDT_FLEXDRILL_1200_PROFILE_R1.dimensions).toEqual({});
    expect(KDT_FLEXDRILL_1200_PROFILE_R1.ref.revisionId).toBe('r1');
    expect(KDT_FLEXDRILL_1200_PROFILE.dimensions).toEqual({
      fileExtension: 'xml',
      encoding: 'utf-8',
      lineEnding: 'crlf',
      decimalPlaces: 2,
      unit: 'mm',
      coordinateConvention: 'granete-front-up-r1',
      operationTypeNos: '1,2',
      alignmentFacePolicy: 'granete-quadrant-2-r1',
    });
    // Lo pendiente es del RECEPTOR y del corpus (§15), no de la sintaxis que
    // este repo implementa: el estado de campo NO se promueve por metadata.
    expect(KDT_FLEXDRILL_1200_PROFILE.pendingEvidence).toEqual([
      'filenameConstraints',
      'typeNo4Semantics',
      'typeNo5CircleSemantics',
      'vertexArcSemantics',
      'holeIntervalPatternSemantics',
      'planeIdValues',
    ]);
    expect(KDT_FLEXDRILL_1200_PROFILE.supportStatus).toBe('NOT_TESTED');
    expect(KDT_FLEXDRILL_1200_PROFILE.targetSoftware?.provenance).toBe(
      'FIELD_VERIFICATION_REQUIRED',
    );
    expect(KDT_FLEXDRILL_1200_PROFILE.evidenceUri).toBe('docs/machines/kdt-xml-format.md');
  });

  it('every profile starts NOT_TESTED — no validation claim from data', () => {
    for (const profile of ALL_PROFILES) {
      expect(profile.supportStatus).toBe('NOT_TESTED');
    }
  });

  it('client machine profiles declare zero capabilities (unknown blocks, never passes)', () => {
    expect(CLIENT_A_HPP250_PROFILE.supported).toEqual([]);
    expect(CLIENT_A_BHX050_PROFILE.supported).toEqual([]);
    expect(CLIENT_A_HPP250_PROFILE.identity.model).toBe('HPP 250');
    expect(CLIENT_A_BHX050_PROFILE.identity.model).toBe('BHX 050');
    expect(CLIENT_A_HPP250_PROFILE.identity.provenance).toBe('OWNER_CONFIRMED');
    expect(CLIENT_B_KDT_FLEXDRILL_1200_PROFILE.supported).toEqual([]);
    expect(CLIENT_B_KDT_FLEXDRILL_1200_PROFILE.identity.model).toBe('Flexdrill 1200');
    expect(CLIENT_B_KDT_FLEXDRILL_1200_PROFILE.identity.provenance).toBe('OWNER_CONFIRMED');
  });

  it('CADmatic 4 r6 (current) has direct TS parity with the shared catalog consumed by Go', () => {
    const catalog = JSON.parse(
      readFileSync(
        new URL('../../../../contracts/machineOutputCatalog.contract.json', import.meta.url),
        'utf8',
      ),
    ) as {
      outputProfiles: Array<Record<string, unknown>>;
      adapters: Array<Record<string, unknown>>;
      machines: Array<Record<string, unknown>>;
    };
    const profile = catalog.outputProfiles.find(
      (entry) => entry.outputCompatibilityProfileId === 'ptx-cadmatic-4',
    );
    expect(profile).toEqual({
      outputCompatibilityProfileId: PTX_CADMATIC_4_R6_PROFILE.ref.outputCompatibilityProfileId,
      revisionId: PTX_CADMATIC_4_R6_PROFILE.ref.revisionId,
      formatFamily: PTX_CADMATIC_4_R6_PROFILE.formatFamily,
      supportStatus: PTX_CADMATIC_4_R6_PROFILE.supportStatus,
      digest: PTX_CADMATIC_4_R6_PROFILE.digest,
    });
    expect(catalog.adapters.find((entry) => entry.postprocessorAdapterId === 'granete-ptx'))
      .toEqual({
        postprocessorAdapterId: PTX_POSTPROCESSOR_ADAPTER.postprocessorAdapterId,
        adapterVersion: PTX_POSTPROCESSOR_ADAPTER.adapterVersion,
        implementationDigest: PTX_POSTPROCESSOR_ADAPTER.implementationDigest,
        producedFormatFamily: PTX_POSTPROCESSOR_ADAPTER.producedFormatFamily,
        serializerImplemented: true,
      });
    expect(catalog.machines.find((entry) => entry.machineProfileId === CLIENT_A_HPP250_PROFILE.ref.machineProfileId))
      .toEqual({
        machineProfileId: CLIENT_A_HPP250_PROFILE.ref.machineProfileId,
        machineProfileRevisionId: CLIENT_A_HPP250_PROFILE.ref.machineProfileRevisionId,
        manufacturerFamily: CLIENT_A_HPP250_PROFILE.identity.manufacturerFamily,
        model: CLIENT_A_HPP250_PROFILE.identity.model,
        role: CLIENT_A_HPP250_PROFILE.identity.role,
        operations: ['cutting'],
        supportStatus: 'NOT_TESTED',
        provenance: CLIENT_A_HPP250_PROFILE.identity.provenance,
      });
  });

  it('KDT r2 (current) has direct TS parity with the shared catalog consumed by Go (#1005)', () => {
    const catalog = JSON.parse(
      readFileSync(
        new URL('../../../../contracts/machineOutputCatalog.contract.json', import.meta.url),
        'utf8',
      ),
    ) as {
      outputProfiles: Array<Record<string, unknown>>;
      adapters: Array<Record<string, unknown>>;
      machines: Array<Record<string, unknown>>;
      formatFamilyOperations: Record<string, string[]>;
    };
    expect(catalog.formatFamilyOperations.kdt).toEqual(['machining']);
    expect(
      catalog.outputProfiles.find(
        (entry) => entry.outputCompatibilityProfileId === 'kdt-flexdrill-1200',
      ),
    ).toEqual({
      outputCompatibilityProfileId: KDT_FLEXDRILL_1200_PROFILE.ref.outputCompatibilityProfileId,
      revisionId: KDT_FLEXDRILL_1200_PROFILE.ref.revisionId,
      formatFamily: KDT_FLEXDRILL_1200_PROFILE.formatFamily,
      supportStatus: KDT_FLEXDRILL_1200_PROFILE.supportStatus,
      digest: KDT_FLEXDRILL_1200_PROFILE.digest,
    });
    expect(
      catalog.adapters.find((entry) => entry.postprocessorAdapterId === 'granete-kdt'),
    ).toEqual({
      postprocessorAdapterId: KDT_POSTPROCESSOR_ADAPTER.postprocessorAdapterId,
      adapterVersion: KDT_POSTPROCESSOR_ADAPTER.adapterVersion,
      implementationDigest: KDT_POSTPROCESSOR_ADAPTER.implementationDigest,
      producedFormatFamily: KDT_POSTPROCESSOR_ADAPTER.producedFormatFamily,
      serializerImplemented: true,
    });
    expect(
      catalog.machines.find(
        (entry) =>
          entry.machineProfileId === CLIENT_B_KDT_FLEXDRILL_1200_PROFILE.ref.machineProfileId,
      ),
    ).toEqual({
      machineProfileId: CLIENT_B_KDT_FLEXDRILL_1200_PROFILE.ref.machineProfileId,
      machineProfileRevisionId: CLIENT_B_KDT_FLEXDRILL_1200_PROFILE.ref.machineProfileRevisionId,
      manufacturerFamily: CLIENT_B_KDT_FLEXDRILL_1200_PROFILE.identity.manufacturerFamily,
      model: CLIENT_B_KDT_FLEXDRILL_1200_PROFILE.identity.model,
      role: CLIENT_B_KDT_FLEXDRILL_1200_PROFILE.identity.role,
      operations: ['machining'],
      supportStatus: 'NOT_TESTED',
      provenance: CLIENT_B_KDT_FLEXDRILL_1200_PROFILE.identity.provenance,
    });
  });
});
