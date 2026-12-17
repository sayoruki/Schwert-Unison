import { describe, expect, it } from 'vitest';
import {
  AnimationSetSchema,
  type AssetVersion,
  AssetVersionSchema,
  CompositeAssemblyDataSchema,
  LayerNodeSchema,
  RuntimeDeploymentPackageSchema,
  UniversalAssetSchema,
  VersionRelationshipsSchema,
  evaluateAssetRuntimeReady,
  evaluatePackageRuntimeReady,
  makeExportTargetKey,
  makeTargetKey,
  projectRuntimeDescriptor,
  resolveFrameDurationMs,
  transformLocalToAssemblySpace,
} from '../src/contracts/index.ts';

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const SHA_C = 'c'.repeat(64);
const NOW = '2026-12-11T00:00:00.000Z';

function makeBaseVersion(overrides?: Partial<AssetVersion>): AssetVersion {
  return { ...buildBaseVersion(), ...overrides };
}

function buildBaseVersion(): AssetVersion {
  return {
    assetId: 'asset-slime-001',
    versionId: 'ver-orig-001',
    semver: '1.0.0',
    alphaProfile: 'binary_pixel_art' as const,
    versionRelationships: {
      versionClass: 'ORIGINAL' as const,
      derivationOperation: 'upload' as const,
      rootOriginalVersionId: 'ver-orig-001',
      parentVersionId: null,
      restoredFromVersionId: null,
      supersededByVersionId: null,
      compositeSourceRefs: [],
      sourceFileOriginalName: 'slime_96x73.png',
      sourceBlobSha256: SHA_A,
      authorId: 'artist-1',
      createdAt: NOW,
      originalityAttestation: true,
    },
    metrics: {
      originalSourceDimensions: { width: 96, height: 73 },
      logicalPixelGridDimensions: { width: 96, height: 73 },
      gridScaleOrTransform: null,
      normalizationStatus: 'VERIFIED_LOGICAL_GRID' as const,
      worldScaleCalibration: {
        status: 'UNVERIFIED' as const,
        pixelsPerWorldUnit: null,
      },
      defaultPivot: { x: 48, y: 66 },
      collisionFootprint: { shape: 'circle' as const, offsetX: 0, offsetY: 0, radius: 14 },
    },
    structure: {
      layers: [
        {
          layerId: 'layer-body',
          name: 'Slime Core',
          logicalCategory: 'creature_body',
          subPartRole: null,
          renderSlot: 'body_mid',
          baseZOrder: 20,
          directionalZOverrides: { N: 25 },
          localMetrics: {
            originalSourceDimensions: { width: 96, height: 73 },
            logicalPixelGridDimensions: { width: 96, height: 73 },
            gridScaleOrTransform: null,
            normalizationStatus: 'VERIFIED_LOGICAL_GRID' as const,
            worldScaleCalibration: { status: 'UNVERIFIED' as const, pixelsPerWorldUnit: null },
            localOrigin: { x: 48, y: 66 },
            localGroundBaselineY: 66,
          },
          behavior: {
            visibleByDefault: true,
            removable: false,
            swappable: false,
            recolorIsolated: true,
          },
          occlusion: {
            occludesRegionsByDirection: {},
            requiresUnderlyingCoverage: false,
            maskPolicy: 'none' as const,
          },
          dependencies: {
            requiresLayerIds: [],
            conflictsWithLayerIds: [],
            socketBinding: null,
          },
          sourceProvenance: {
            rootOriginalVersionId: 'ver-orig-001',
            parentVersionId: null,
            derivationOperation: 'upload' as const,
            sourceBlobSha256: SHA_A,
            restoredFromVersionId: null,
          },
        },
      ],
      directionScheme: '4_dir' as const,
      directions: {},
      animationSet: {
        setId: 'anim-slime',
        defaultFps: 10,
        clips: {
          idle: {
            clipId: 'idle',
            category: 'idle' as const,
            customCategoryKey: null,
            targetSubjectKind: 'monster' as const,
            fps: null,
            loopConfig: { mode: 'loop' as const, loopStartFrame: 0, loopEndFrame: 1, maxLoops: null },
            playbackHints: { defaultSpeedScale: 1, rootMotionPolicy: 'in_place' as const },
            directionalSequences: {
              S: {
                directionKey: 'S',
                mirroredFrom: null,
                layerZOverrides: {},
                frames: [
                  {
                    frameIndex: 0,
                    source: {
                      sourceKind: 'INDIVIDUAL_FRAME' as const,
                      sourceBlobSha256: SHA_A,
                      naturalWidth: 96,
                      naturalHeight: 73,
                      sourceVersionId: 'ver-orig-001',
                    },
                    anchorOffset: { dx: 0, dy: 0 },
                    groundBaselineY: 66,
                    durationMs: null,
                    events: [],
                    attachmentSync: [],
                  },
                  {
                    frameIndex: 1,
                    source: {
                      sourceKind: 'SOURCE_REGION' as const,
                      sourceBlobSha256: SHA_B,
                      sourceNaturalWidth: 192,
                      sourceNaturalHeight: 73,
                      region: { x: 96, y: 0, width: 96, height: 73 },
                      sourceVersionId: 'ver-orig-001',
                    },
                    anchorOffset: { dx: 0.5, dy: -1.25 },
                    groundBaselineY: 66,
                    durationMs: 140,
                    events: [],
                    attachmentSync: [],
                  },
                ],
              },
            },
            provenance: { authorId: 'artist-1', createdAt: NOW },
          },
        },
      },
    },
    attachments: {
      providedSockets: [],
      targetSocketId: null,
      proportionProfiles: {},
    },
    anatomyCoverage: {
      profileKind: 'amorphous' as const,
      customProfileName: null,
      regionCatalog: [{ regionId: 'gel_body', label: 'Gelatinous Body' }],
      presentRegions: ['gel_body'],
      reconstructedRegions: [],
      intentionallyAbsentRegions: ['feet', 'arms'],
      coverageByDirection: {},
      intentionalCutoutMasks: [],
    },
    records: {
      technicalValidation: {
        status: 'PASSED' as const,
        assetTechnicalReport: { advisory: false, findings: [] },
        animationQAReport: { advisory: false, checkedDomains: ['timing', 'bounds'], findings: [], passed: true },
        validatorVersion: 'qa-2.0.0',
        validatedAt: NOW,
        evidence: {},
      },
      editorialApproval: {
        status: 'PENDING' as const,
        versionId: 'ver-orig-001',
        reviewerId: null,
        decidedAt: null,
        policyVersion: null,
        decisionHistory: [],
      },
      runtimeCompatibility: {},
      assetExportVerifications: {},
    },
  };
}

describe('M2 Stage 2 Domain Contracts & Zod Validation', () => {
  it('validates non-humanoid, non-Caelia asset with arbitrary dimensions and 1 layer', () => {
    const asset = UniversalAssetSchema.parse({
      assetId: 'asset-slime-001',
      slug: 'meadow_slime',
      assetKind: 'monster',
      logicalCategory: 'creature',
      currentPreferredVersionId: 'ver-orig-001',
      tags: ['monster', 'amorphous'],
      createdAt: NOW,
      updatedAt: NOW,
    });
    const version = AssetVersionSchema.parse(makeBaseVersion());

    expect(asset.assetId).toBe(version.assetId);
    expect(version.structure.layers).toHaveLength(1);
    expect(version.metrics.originalSourceDimensions).toEqual({ width: 96, height: 73 });
    expect(version.anatomyCoverage?.profileKind).toBe('amorphous');
  });

  it('rejects mismatched EditorialApprovalRecord.versionId and invalid ORIGINAL provenance', () => {
    const badEditorial = makeBaseVersion();
    badEditorial.records.editorialApproval.versionId = 'wrong-version-id';
    expect(() => AssetVersionSchema.parse(badEditorial)).toThrow();

    expect(() =>
      VersionRelationshipsSchema.parse({
        versionClass: 'ORIGINAL',
        derivationOperation: 'pixel_edit',
        rootOriginalVersionId: 'ver-1',
        parentVersionId: null,
        sourceFileOriginalName: 'x.png',
        sourceBlobSha256: SHA_A,
        authorId: 'a',
        createdAt: NOW,
        originalityAttestation: true,
      }),
    ).toThrow();
  });

  it('enforces provenance operations including upload, grid_normalization, and restore', () => {
    // upload cannot have parentVersionId
    expect(() =>
      VersionRelationshipsSchema.parse({
        versionClass: 'ORIGINAL',
        derivationOperation: 'upload',
        rootOriginalVersionId: 'v0',
        parentVersionId: 'v-prev',
        sourceFileOriginalName: 'orig.png',
        sourceBlobSha256: SHA_A,
        authorId: 'a',
        createdAt: NOW,
        originalityAttestation: true,
      }),
    ).toThrow();

    // restore must keep restoredFromVersionId and parentVersionId
    expect(() =>
      VersionRelationshipsSchema.parse({
        versionClass: 'SNAPSHOT',
        derivationOperation: 'restore',
        rootOriginalVersionId: 'v0',
        parentVersionId: 'v2',
        restoredFromVersionId: null,
        sourceFileOriginalName: 'orig.png',
        sourceBlobSha256: SHA_A,
        authorId: 'a',
        createdAt: NOW,
        originalityAttestation: true,
      }),
    ).toThrow();

    const validRestore = VersionRelationshipsSchema.parse({
      versionClass: 'SNAPSHOT',
      derivationOperation: 'restore',
      rootOriginalVersionId: 'v0',
      parentVersionId: 'v2',
      restoredFromVersionId: 'v1',
      sourceFileOriginalName: 'orig.png',
      sourceBlobSha256: SHA_A,
      authorId: 'a',
      createdAt: NOW,
      originalityAttestation: true,
    });
    expect(validRestore.restoredFromVersionId).toBe('v1');

    const validGridNorm = VersionRelationshipsSchema.parse({
      versionClass: 'CANDIDATE',
      derivationOperation: 'grid_normalization',
      rootOriginalVersionId: 'v0',
      parentVersionId: 'v0',
      sourceFileOriginalName: 'sheet_2048.png',
      sourceBlobSha256: SHA_B,
      authorId: 'a',
      createdAt: NOW,
      originalityAttestation: true,
    });
    expect(validGridNorm.derivationOperation).toBe('grid_normalization');
  });

  it('enforces animation timing precedence (frame.durationMs -> clip.fps -> defaultFps) and SOURCE_REGION bounds', () => {
    const version = AssetVersionSchema.parse(makeBaseVersion());
    const set = version.structure.animationSet!;
    const clip = set.clips.idle;
    const frames = clip.directionalSequences.S.frames;

    expect(resolveFrameDurationMs(frames[0], clip, set)).toBe(100); // 1000 / defaultFps(10)
    expect(resolveFrameDurationMs(frames[1], clip, set)).toBe(140); // frame override wins

    // Unresolved timing fails Zod validation
    expect(() =>
      AnimationSetSchema.parse({
        setId: 'bad-set',
        defaultFps: null,
        clips: {
          idle: {
            ...clip,
            fps: null,
            directionalSequences: {
              S: {
                directionKey: 'S',
                mirroredFrom: null,
                layerZOverrides: {},
                frames: [{ ...frames[0], durationMs: null }],
              },
            },
          },
        },
      }),
    ).toThrow(/ERR_UNRESOLVED_FRAME_TIMING/);

    // Out-of-bounds SOURCE_REGION fails
    expect(() =>
      AnimationSetSchema.parse({
        setId: 'bad-bounds',
        defaultFps: 10,
        clips: {
          idle: {
            ...clip,
            directionalSequences: {
              S: {
                directionKey: 'S',
                mirroredFrom: null,
                layerZOverrides: {},
                frames: [
                  {
                    ...frames[1],
                    frameIndex: 0,
                    source: {
                      sourceKind: 'SOURCE_REGION',
                      sourceBlobSha256: SHA_B,
                      sourceNaturalWidth: 100,
                      sourceNaturalHeight: 73,
                      region: { x: 50, y: 0, width: 60, height: 73 },
                      sourceVersionId: 'ver-orig-001',
                    },
                  },
                ],
              },
            },
          },
        },
      }),
    ).toThrow(/exceeds sourceNaturalWidth/);
  });

  it('validates assembly coordinate space (0,0) and separates AssemblyOverrideRecord from reusable LayerNode', () => {
    const assembly = CompositeAssemblyDataSchema.parse({
      coordinateSpace: {
        conventionId: 'ground_origin_y0',
        sharedOrigin: { x: 0, y: 0 },
        sharedGroundBaselineY: 0,
        yAxisDirection: 'down_positive',
      },
      attachedAssets: [
        { instanceSlotId: 'body_slot', assetId: 'asset-body', versionId: 'v1' },
      ],
      assemblyOverrides: [
        {
          overrideId: 'ovr-1',
          targetInstanceSlotId: 'body_slot',
          targetLayerId: 'layer-body',
          sourceAssetRef: { assetId: 'asset-body', versionId: 'v1' },
          assemblyOffset: { dx: 0.5, dy: -2 },
          directionalAlignmentOverrides: { E: { dx: 1.5, dy: 0 } },
        },
      ],
    });
    expect(assembly.coordinateSpace.sharedGroundBaselineY).toBe(0);

    // Local ground pixel (64, 114) with localOrigin (64, 114) maps to (0, 0) + offset
    const pt = transformLocalToAssemblySpace({
      localPixel: { x: 64, y: 114 },
      localOrigin: { x: 64, y: 114 },
      assemblyOffset: { dx: 0.5, dy: -2 },
      directionalAlignment: { dx: 1.5, dy: 0 },
    });
    expect(pt).toEqual({ x: 2, y: -2 });

    // LayerNodeSchema keeps logicalCategory distinct from renderSlot and omits instance overrides
    const layer = LayerNodeSchema.parse(makeBaseVersion().structure.layers[0]);
    expect(layer.logicalCategory).toBe('creature_body');
    expect(layer.renderSlot).toBe('body_mid');
  });

  it('separates technical validation, editorial approval, runtime compatibility, asset export verification, and package readiness', () => {
    const v = makeBaseVersion();
    const targetId = 'test-target';
    const contractVer = '1.0.0';

    // Technical validation PASSED alone is NOT runtime ready
    let evalRes = evaluateAssetRuntimeReady(v.records, targetId, contractVer, 'canonical_frames');
    expect(evalRes.ready).toBe(false);

    // Editorial APPROVED alone is NOT runtime ready
    v.records.editorialApproval = {
      status: 'APPROVED',
      versionId: v.versionId,
      reviewerId: 'reviewer-1',
      decidedAt: NOW,
      policyVersion: 'policy-1',
      decisionHistory: [{ decision: 'APPROVE', reviewerId: 'reviewer-1', decidedAt: NOW, policyVersion: 'policy-1' }],
    };
    evalRes = evaluateAssetRuntimeReady(v.records, targetId, contractVer, 'canonical_frames');
    expect(evalRes.ready).toBe(false);

    // Compatible + AssetExportVerification PASSED -> Asset is RUNTIME_READY (without PackageExportVerification)
    v.records.runtimeCompatibility[makeTargetKey(targetId, contractVer)] = {
      targetId,
      contractVersion: contractVer,
      status: 'COMPATIBLE',
      worldScaleCalibrationRequired: false,
      checkedAt: NOW,
      verifierIdOrTool: 'adapter-verify',
      evidence: {},
    };
    v.records.assetExportVerifications[makeExportTargetKey(targetId, contractVer, 'canonical_frames')] = {
      verificationId: 'aev-1',
      assetId: v.assetId,
      versionId: v.versionId,
      targetId,
      contractVersion: contractVer,
      exportMode: 'canonical_frames',
      status: 'PASSED',
      descriptorValid: true,
      frameReferencesValid: true,
      mediaIntegrityValid: true,
      requiredAttachmentsValid: true,
      assetExportConstraintsValid: true,
      verifiedAt: NOW,
      verifierIdOrTool: 'exporter-1',
      evidence: {},
    };

    evalRes = evaluateAssetRuntimeReady(v.records, targetId, contractVer, 'canonical_frames');
    expect(evalRes.ready).toBe(true);

    // Package readiness fails if PackageExportVerificationRecord is FAILED even when asset is RUNTIME_READY
    const pkg = RuntimeDeploymentPackageSchema.parse({
      packageId: 'pkg-1',
      targetId,
      contractVersion: contractVer,
      exportMode: 'canonical_frames',
      manifest: {
        contractVersion: '1.0.0',
        packageId: 'pkg-1',
        targetId,
        targetContractVersion: contractVer,
        exportMode: 'canonical_frames',
        createdAt: NOW,
        assets: [
          {
            assetId: v.assetId,
            versionId: v.versionId,
            semver: v.semver,
            descriptorPath: `assets/${v.assetId}/descriptor.json`,
            descriptorSha256: SHA_C,
            mediaFiles: [{ relativePath: `assets/${v.assetId}/media/a.png`, sha256: SHA_A, byteLength: 100 }],
          },
        ],
        checksumsFileSha256: SHA_C,
      },
      includedAssetVersions: [{ assetId: v.assetId, versionId: v.versionId, dependencies: [] }],
      packageExportVerification: {
        verificationId: 'pev-1',
        packageId: 'pkg-1',
        targetId,
        contractVersion: contractVer,
        exportMode: 'canonical_frames',
        status: 'FAILED',
        manifestValid: true,
        allMediaChecksumsValid: false,
        dependenciesResolved: true,
        allReferencedAssetsValid: true,
        packageStructureValid: true,
        targetContractRequirementsMet: true,
        verifiedAt: NOW,
        verifierIdOrTool: 'pkg-verifier',
        evidence: {},
      },
    });

    const pkgEval = evaluatePackageRuntimeReady(
      pkg,
      { [`${v.assetId}:${v.versionId}`]: AssetVersionSchema.parse(v) },
      { manifestValid: true, mediaChecksumsValid: false, blockingErrors: [] },
    );
    expect(pkgEval.ready).toBe(false);
  });

  it('projects controlled runtime descriptor stripping Library provenance/QA and enforcing conditional world scale', () => {
    const v = makeBaseVersion();
    const assetMeta = { assetId: v.assetId, assetKind: 'monster' as const, logicalCategory: 'creature' };

    // Unapproved fails projection
    expect(() =>
      projectRuntimeDescriptor(assetMeta, AssetVersionSchema.parse(v), {
        targetRequiresWorldScale: false,
        mediaPathBySha256: {},
      }),
    ).toThrow(/ERR_NOT_EDITORIAL_APPROVED/);

    v.records.editorialApproval = {
      status: 'APPROVED',
      versionId: v.versionId,
      reviewerId: 'rev-1',
      decidedAt: NOW,
      policyVersion: 'pol-1',
      decisionHistory: [],
    };
    const parsedV = AssetVersionSchema.parse(v);

    // Uncalibrated succeeds when target does not require world scale
    const projected = projectRuntimeDescriptor(assetMeta, parsedV, {
      targetRequiresWorldScale: false,
      mediaPathBySha256: { [SHA_A]: 'media/canonical/slime.png' },
    });
    expect(projected.worldScaleCalibration.pixelsPerWorldUnit).toBeNull();
    expect('records' in projected).toBe(false);
    expect('versionRelationships' in projected).toBe(false);

    // Uncalibrated fails ONLY when target requires world-scale calibration
    expect(() =>
      projectRuntimeDescriptor(assetMeta, parsedV, {
        targetRequiresWorldScale: true,
        mediaPathBySha256: {},
      }),
    ).toThrow(/ERR_WORLD_SCALE_CALIBRATION_REQUIRED/);
  });
});
