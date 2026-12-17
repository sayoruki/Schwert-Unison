import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { createStudioServerApp } from '../server.ts';
import {
  ANIMATION_QA_RULE_CATALOG,
  ANIMATION_QA_VALIDATOR_VERSION,
  type AnimationQAInputSnapshot,
  createDefaultAnimationQAConfig,
  evaluateAnimationQA,
} from '../src/animation-qa/index.ts';
import type { AnimationAssetRecord, AnimationRevision } from '../src/animation-studio/index.ts';
import type { AssetVersion, UniversalAsset } from '../src/contracts/asset.ts';
import {
  type DirectionSchemeConfig,
  type DirectionalSpriteSet,
  createPresetDirectionScheme,
} from '../src/directional-sprite/index.ts';
import {
  SaveArchiveService,
  createLocalStorageAdapters,
  resolveContentAddressedPath,
  resolveStorageConfig,
} from '../src/storage/index.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Buffer {
  const typeBytes = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.byteLength, 0);
  const crcInput = Buffer.concat([typeBytes, Buffer.from(data)]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBytes, Buffer.from(data), crcBuf]);
}

function buildCustomRgbaPng(
  width: number,
  height: number,
  pixelAt: (x: number, y: number) => { r: number; g: number; b: number; a: number },
): Uint8Array {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowBytes = 1 + width * 4;
  const raw = Buffer.alloc(rowBytes * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowBytes;
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 4;
      const rgba = pixelAt(x, y);
      raw[px] = rgba.r;
      raw[px + 1] = rgba.g;
      raw[px + 2] = rgba.b;
      raw[px + 3] = rgba.a;
    }
  }
  const compressed = zlib.deflateSync(raw);
  return new Uint8Array(
    Buffer.concat([
      signature,
      makePngChunk('IHDR', ihdr),
      makePngChunk('IDAT', compressed),
      makePngChunk('IEND', Buffer.alloc(0)),
    ]),
  );
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function startTempServer() {
  const root = makeTempDir('rpg-m4-qa-');
  const studioBundle = createLocalStorageAdapters(
    resolveStorageConfig({
      RPG_EXECUTION_MODE: 'local',
      RPG_STORAGE_BACKEND: 'local_sqlite_fs',
      RPG_LOCAL_SQLITE_PATH: path.join(root, 'library.db'),
      RPG_LOCAL_BLOB_DIR: path.join(root, 'blobs'),
      RPG_LOCAL_CHECKPOINTS_DIR: path.join(root, 'checkpoints'),
    }),
  );
  const app = createStudioServerApp({ studioBundle });
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const closeAll = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    studioBundle.close();
  };
  return { root, studioBundle, app, baseUrl, closeAll };
}

function makeFixtureSnapshot(): AnimationQAInputSnapshot {
  const sha = 'b'.repeat(64);
  const scheme = createPresetDirectionScheme('4_dir');
  const asset: UniversalAsset = {
    assetId: 'asset-hero',
    slug: 'hero-base',
    assetKind: 'character_body',
    logicalCategory: 'character',
    currentPreferredVersionId: 'ver-hero-1',
    tags: [],
    createdAt: '2026-12-13T10:00:00.000Z',
    updatedAt: '2026-12-13T10:00:00.000Z',
  };
  const version: AssetVersion = {
    assetId: 'asset-hero',
    versionId: 'ver-hero-1',
    semver: '1.0.0',
    alphaProfile: 'binary_pixel_art',
    versionRelationships: {
      versionClass: 'ORIGINAL',
      derivationOperation: 'upload',
      rootOriginalVersionId: 'ver-hero-1',
      parentVersionId: null,
      restoredFromVersionId: null,
      supersededByVersionId: null,
      compositeSourceRefs: [],
      sourceFileOriginalName: 'hero_64x64.png',
      sourceBlobSha256: sha,
      authorId: 'tester',
      createdAt: '2026-12-13T10:00:00.000Z',
      originalityAttestation: true,
    },
    metrics: {
      originalSourceDimensions: { width: 64, height: 64 },
      logicalPixelGridDimensions: { width: 64, height: 64 },
      gridScaleOrTransform: null,
      normalizationStatus: 'VERIFIED_LOGICAL_GRID',
      worldScaleCalibration: {
        status: 'UNVERIFIED',
        pixelsPerWorldUnit: null,
      },
      defaultPivot: { x: 32, y: 56 },
      collisionFootprint: { shape: 'circle', offsetX: 0, offsetY: 0, radius: 12 },
    },
    structure: {
      layers: [],
      directionScheme: '4_dir',
      directions: {},
      animationSet: null,
    },
    attachments: {
      providedSockets: [],
      targetSocketId: null,
      proportionProfiles: {},
    },
    records: {
      technicalValidation: {
        status: 'PASSED',
        assetTechnicalReport: { advisory: false, findings: [] },
        animationQAReport: { advisory: false, checkedDomains: [], findings: [], passed: true },
        validatorVersion: 'qa-1.0.0',
        validatedAt: '2026-12-13T10:00:00.000Z',
        evidence: {},
      },
      editorialApproval: {
        status: 'PENDING',
        versionId: 'ver-hero-1',
        reviewerId: null,
        decidedAt: null,
        policyVersion: null,
        decisionHistory: [],
      },
      runtimeCompatibility: {},
      assetExportVerifications: {},
    },
  };

  const makeEntry = (directionId: string, orderIndex: number, flipX = false, mirror = false) => ({
    directionId,
    orderIndex,
    visible: true,
    available: true,
    artworkRef: mirror
      ? null
      : {
          assetId: 'asset-hero',
          versionId: 'ver-hero-1',
          rootOriginalVersionId: 'ver-hero-1',
          sourceBlobSha256: sha,
          naturalDimensions: { width: 64, height: 64 },
          sourceRegion: null,
        },
    transform: {
      offsetX: 0,
      offsetY: 0,
      scaleX: 1,
      scaleY: 1,
      rotationDeg: 0,
      flipX,
      flipY: false,
    },
    alignmentOverride: null,
    mirrorConfig: mirror
      ? {
          isMirrored: true,
          sourceDirectionId: 'W',
          axis: 'horizontal' as const,
          reason: 'Symmetrical swing',
        }
      : {
          isMirrored: false,
          sourceDirectionId: null,
          axis: 'horizontal' as const,
          reason: '',
        },
    notes: '',
  });

  const spriteSet: DirectionalSpriteSet = {
    spriteSetId: 'ds-hero',
    slug: 'hero-sprite-set',
    title: 'Hero Directional Set',
    subjectKind: 'character',
    logicalCategory: 'character_sprites',
    currentRevision: 1,
    directionScheme: scheme,
    coordinateSystem: {
      originConvention: 'top_left',
      yAxisDirection: 'down_positive',
      referenceFrameDimensions: { width: 64, height: 64 },
      notes: '',
    },
    pivot: { x: 32, y: 56 },
    baseline: { groundContactY: 60, groundContactX: 32, note: 'Feet' },
    anchors: [
      {
        anchorId: 'anc-hand',
        name: 'RightHand',
        kind: 'hand',
        x: 42,
        y: 36,
        visible: true,
        directionOverrides: {},
      },
    ],
    mirroringPolicy: {
      policyMode: 'per_direction_override',
      autoMirrorMissingDirections: false,
      perDirectionOverrides: {
        E: {
          allowMirror: true,
          axis: 'horizontal',
          preferredSourceDirectionId: 'W',
          reason: 'Symmetrical swing',
        },
      },
      exceptions: [],
      policyNotes: '',
    },
    directions: {
      S: makeEntry('S', 0),
      W: makeEntry('W', 1),
      E: makeEntry('E', 2, false, true),
      N: makeEntry('N', 3),
    },
    provenance: {
      authorId: 'tester',
      createdAt: '2026-12-13T10:00:00.000Z',
      sourceAssetId: 'asset-hero',
      sourceVersionId: 'ver-hero-1',
      rootOriginalVersionId: 'ver-hero-1',
    },
    history: [
      {
        revision: 1,
        recordedAt: '2026-12-13T10:00:00.000Z',
        authorId: 'tester',
        operation: 'create',
        summary: 'Created hero directional sprite set',
        referencedAssetVersions: [],
      },
    ],
    notes: '',
    createdAt: '2026-12-13T10:00:00.000Z',
    updatedAt: '2026-12-13T10:00:00.000Z',
  };

  const makeFrame = (
    frameId: string,
    orderIndex: number,
    directionId: string,
    inheritedFlipX = false,
  ) => ({
    frameId,
    orderIndex,
    sourceRef: {
      refKind: 'directional_sprite' as const,
      spriteSetId: 'ds-hero',
      spriteRevision: 1,
      directionId,
      assetId: 'asset-hero',
      versionId: 'ver-hero-1',
      rootOriginalVersionId: 'ver-hero-1',
      sourceBlobSha256: sha,
      naturalDimensions: { width: 64, height: 64 },
      sourceRegion: { x: 0, y: 0, width: 32, height: 32 },
      inheritedFlipX,
      inheritedFlipY: false,
    },
    durationMs: 125,
    offsetX: 0,
    offsetY: 0,
    flipX: false,
    flipY: false,
    notes: '',
  });

  const rev1: AnimationRevision = {
    revisionId: 'arev-1',
    revisionNumber: 1,
    parentRevisionId: null,
    recordedAt: '2026-12-13T10:01:00.000Z',
    authorId: 'tester',
    operation: 'create',
    summary: 'Clean 4-dir cycle',
    directionScheme: scheme,
    linkedSpriteSetId: 'ds-hero',
    linkedSpriteRevision: 1,
    playbackConfig: {
      defaultFps: 8,
      loopMode: 'loop',
      playbackOrder: 'forward',
      defaultSpeedScale: 1,
    },
    sequences: {
      S: {
        directionId: 'S',
        orderIndex: 0,
        fpsOverride: null,
        loopModeOverride: null,
        speedScaleOverride: null,
        frames: [makeFrame('f-s-0', 0, 'S'), makeFrame('f-s-1', 1, 'S')],
        notes: '',
      },
      W: {
        directionId: 'W',
        orderIndex: 1,
        fpsOverride: null,
        loopModeOverride: null,
        speedScaleOverride: null,
        frames: [makeFrame('f-w-0', 0, 'W'), makeFrame('f-w-1', 1, 'W')],
        notes: '',
      },
      E: {
        directionId: 'E',
        orderIndex: 2,
        fpsOverride: null,
        loopModeOverride: null,
        speedScaleOverride: null,
        frames: [
          makeFrame('f-e-0', 0, 'E', true),
          makeFrame('f-e-1', 1, 'E', true),
          makeFrame('f-e-2', 2, 'E', true),
        ],
        notes: '',
      },
      N: {
        directionId: 'N',
        orderIndex: 3,
        fpsOverride: null,
        loopModeOverride: null,
        speedScaleOverride: null,
        frames: [makeFrame('f-n-0', 0, 'N'), makeFrame('f-n-1', 1, 'N')],
        notes: '',
      },
    },
    referencedSources: Object.entries({
      S: ['f-s-0', 'f-s-1'],
      W: ['f-w-0', 'f-w-1'],
      E: ['f-e-0', 'f-e-1', 'f-e-2'],
      N: ['f-n-0', 'f-n-1'],
    }).flatMap(([dir, fids]) =>
      fids.map((fid) => ({
        refKind: 'directional_sprite' as const,
        directionId: dir,
        frameId: fid,
        assetId: 'asset-hero',
        versionId: 'ver-hero-1',
        sourceBlobSha256: sha,
        spriteSetId: 'ds-hero',
        spriteRevision: 1,
      })),
    ),
    notes: '',
  };

  const animation: AnimationAssetRecord = {
    animationId: 'anim-hero-walk',
    slug: 'hero-walk',
    title: 'Hero Walk',
    subjectKind: 'character',
    category: 'walk',
    customCategoryId: null,
    customCategoryLabel: null,
    currentRevision: 1,
    currentRevisionId: 'arev-1',
    revisions: [rev1],
    provenance: {
      authorId: 'tester',
      createdAt: '2026-12-13T10:01:00.000Z',
      sourceAssetId: 'asset-hero',
      sourceVersionId: 'ver-hero-1',
      sourceSpriteSetId: 'ds-hero',
      sourceSpriteRevision: 1,
      derivedFromAnimationId: null,
      derivedFromRevisionId: null,
    },
    createdAt: '2026-12-13T10:01:00.000Z',
    updatedAt: '2026-12-13T10:01:00.000Z',
  };

  return {
    animation,
    revision: rev1,
    scopeMode: 'all_directions',
    validatedDirectionId: null,
    config: createDefaultAnimationQAConfig(),
    assetsById: { 'asset-hero': asset },
    versionsByKey: { 'asset-hero::ver-hero-1': version },
    blobIntegrityBySha: {
      [sha]: { exists: true, valid: true, actualSha256: sha },
    },
    decodedPngBySha: {
      [sha]: {
        decodeOk: true,
        width: 64,
        height: 64,
        hasAlphaChannel: true,
        regionAlphaByKey: {
          FULL: { totalPixels: 4096, opaquePixels: 800, semiTransparentPixels: 20, transparentPixels: 3276 },
          '0,0,32,32': { totalPixels: 1024, opaquePixels: 200, semiTransparentPixels: 0, transparentPixels: 824 },
        },
      },
    },
    spriteSetsById: { 'ds-hero': spriteSet },
    validationId: 'aqa-det-1',
    validatedAt: '2026-12-13T12:00:00.000Z',
  };
}

describe('M4 Stage 4 — Animation QA Engine & Persistence', () => {
  it('passes valid multi-direction animations with variable frame counts and never sets editorial or runtime approval', () => {
    const snap = makeFixtureSnapshot();
    const record = evaluateAnimationQA(snap);

    expect(record.validatorVersion).toBe(ANIMATION_QA_VALIDATOR_VERSION);
    expect(ANIMATION_QA_RULE_CATALOG.length).toBeGreaterThanOrEqual(20);
    expect(record.overallResult).toBe('PASS');
    expect(record.editorialApprovalModified).toBe(false);
    expect(record.runtimeCompatibilityModified).toBe(false);
    expect(record.coverageSummary.variableFrameCountsDetected).toBe(true);
    expect(record.coverageSummary.populatedDirections).toBe(4);
    expect(record.coverageSummary.totalFramesChecked).toBe(9);
    expect(record.counts.fail).toBe(0);
    expect(record.counts.pass).toBe(5);
  });

  it('produces identical deterministic results across repeated runs on the exact same input snapshot', () => {
    const snapA = makeFixtureSnapshot();
    const snapB = makeFixtureSnapshot();
    const outA = evaluateAnimationQA(snapA);
    const outB = evaluateAnimationQA(snapB);

    expect(outA).toEqual(outB);
  });

  it('detects frame integrity failures: missing refs (AQ-FRM-001), corrupt blobs (AQ-FRM-002), out-of-bounds sourceRegion (AQ-FRM-003), bad ordering (AQ-FRM-004), and corrupt/empty PNG (AQ-FRM-005)', () => {
    const snap = makeFixtureSnapshot();
    const sha = 'b'.repeat(64);

    // 1. Missing version ref
    delete snap.versionsByKey['asset-hero::ver-hero-1'];
    const missingVerRes = evaluateAnimationQA(snap);
    expect(missingVerRes.overallResult).toBe('FAIL');
    expect(missingVerRes.ruleResults.some((r) => r.ruleId === 'AQ-FRM-001' && r.severity === 'FAIL')).toBe(true);

    // 2. Corrupt blob SHA-256 + out-of-bounds crop + non-contiguous orderIndex + 0-alpha warning
    const snap2 = makeFixtureSnapshot();
    snap2.blobIntegrityBySha[sha] = { exists: true, valid: false, actualSha256: 'c'.repeat(64) };
    snap2.revision.sequences.S.frames[0].orderIndex = 5;
    snap2.revision.sequences.S.frames[1].sourceRef.sourceRegion = { x: 50, y: 50, width: 30, height: 30 };
    snap2.decodedPngBySha[sha]!.regionAlphaByKey!['0,0,32,32'] = {
      totalPixels: 1024,
      opaquePixels: 0,
      semiTransparentPixels: 0,
      transparentPixels: 1024,
    };

    const res2 = evaluateAnimationQA(snap2);
    expect(res2.overallResult).toBe('FAIL');
    expect(res2.ruleResults.some((r) => r.ruleId === 'AQ-FRM-002' && r.severity === 'FAIL')).toBe(true);
    expect(res2.ruleResults.some((r) => r.ruleId === 'AQ-FRM-003' && r.severity === 'FAIL')).toBe(true);
    expect(res2.ruleResults.some((r) => r.ruleId === 'AQ-FRM-004' && r.severity === 'FAIL')).toBe(true);
    expect(res2.ruleResults.some((r) => r.ruleId === 'AQ-FRM-005' && r.severity === 'WARN')).toBe(true);

    // 3. Undecodable PNG stream
    const snap3 = makeFixtureSnapshot();
    snap3.decodedPngBySha[sha] = { decodeOk: false, decodeError: 'Bad IHDR CRC' };
    const res3 = evaluateAnimationQA(snap3);
    expect(res3.overallResult).toBe('FAIL');
    expect(res3.ruleResults.some((r) => r.ruleId === 'AQ-FRM-005' && r.severity === 'FAIL')).toBe(true);
  });

  it('validates timing, FPS, loop mode, ping-pong frame count, and flags configurable category bounds as MANUAL_REVIEW_REQUIRED (never automatic FAIL)', () => {
    const snap = makeFixtureSnapshot();
    // Invalid frame duration <= 0 -> FAIL (AQ-TIM-001)
    snap.revision.sequences.S.frames[0].durationMs = 0;
    // Invalid FPS -> FAIL (AQ-TIM-002)
    snap.revision.playbackConfig.defaultFps = 500;
    // Ping-pong on 2 frames -> WARN (AQ-TIM-004)
    snap.revision.playbackConfig.loopMode = 'ping_pong';
    // Out-of-bounds cycle duration -> MANUAL_REVIEW_REQUIRED (AQ-TIM-005)
    snap.config = {
      ...createDefaultAnimationQAConfig(),
      categoryCycleBounds: {
        ...createDefaultAnimationQAConfig().categoryCycleBounds,
        walk: { minMs: 1000, maxMs: 2000 },
      },
    };

    const out = evaluateAnimationQA(snap);
    expect(out.ruleResults.some((r) => r.ruleId === 'AQ-TIM-001' && r.severity === 'FAIL')).toBe(true);
    expect(out.ruleResults.some((r) => r.ruleId === 'AQ-TIM-002' && r.severity === 'FAIL')).toBe(true);
    expect(out.ruleResults.some((r) => r.ruleId === 'AQ-TIM-004' && r.severity === 'WARN')).toBe(true);
    expect(
      out.ruleResults.some(
        (r) => r.ruleId === 'AQ-TIM-005' && r.severity === 'MANUAL_REVIEW_REQUIRED',
      ),
    ).toBe(true);

    // Verify category cycle bounds alone never escalate to FAIL
    const cleanTimingBoundsOnly = makeFixtureSnapshot();
    cleanTimingBoundsOnly.config = {
      ...createDefaultAnimationQAConfig(),
      categoryCycleBounds: {
        ...createDefaultAnimationQAConfig().categoryCycleBounds,
        walk: { minMs: 2000, maxMs: 5000 },
      },
    };
    const manualOnly = evaluateAnimationQA(cleanTimingBoundsOnly);
    expect(manualOnly.overallResult).toBe('MANUAL_REVIEW_REQUIRED');
    expect(manualOnly.counts.fail).toBe(0);
  });

  it('handles directional coverage separately from correctness, supports custom schemes, and checks mirroring & flip inheritance', () => {
    const snap = makeFixtureSnapshot();
    const customScheme: DirectionSchemeConfig = {
      schemeId: 'scheme-custom-3',
      schemeKind: 'custom',
      label: '3-Pose Custom',
      directions: [
        { directionId: 'FRONT', label: 'Front', sortOrder: 0, oppositeDirectionId: 'BACK', defaultMirrorEligible: false, angleDeg: 0 },
        { directionId: 'BACK', label: 'Back', sortOrder: 1, oppositeDirectionId: 'FRONT', defaultMirrorEligible: false, angleDeg: 180 },
        { directionId: 'SIDE', label: 'Side', sortOrder: 2, oppositeDirectionId: null, defaultMirrorEligible: true, angleDeg: 90 },
      ],
    };
    snap.revision.directionScheme = customScheme;
    snap.revision.sequences = {
      FRONT: {
        ...snap.revision.sequences.S,
        directionId: 'FRONT',
        frames: [
          {
            ...snap.revision.sequences.S.frames[0],
            sourceRef: {
              ...snap.revision.sequences.S.frames[0].sourceRef,
              refKind: 'library_asset',
              assetId: 'asset-hero',
              versionId: 'ver-hero-1',
              rootOriginalVersionId: 'ver-hero-1',
              sourceBlobSha256: 'b'.repeat(64),
              naturalDimensions: { width: 64, height: 64 },
              sourceRegion: null,
            },
          },
        ],
      },
      // BACK missing, SIDE empty
      SIDE: {
        directionId: 'SIDE',
        orderIndex: 2,
        fpsOverride: null,
        loopModeOverride: null,
        speedScaleOverride: null,
        frames: [],
        notes: '',
      },
    };
    snap.revision.linkedSpriteSetId = null;
    snap.revision.referencedSources = [
      {
        refKind: 'library_asset',
        directionId: 'FRONT',
        frameId: 'f-s-0',
        assetId: 'asset-hero',
        versionId: 'ver-hero-1',
        sourceBlobSha256: 'b'.repeat(64),
        spriteSetId: null,
        spriteRevision: null,
      },
    ];

    const coverageWarn = evaluateAnimationQA(snap);
    expect(coverageWarn.overallResult).toBe('WARN');
    expect(coverageWarn.coverageSummary.missingDirections).toEqual(['BACK']);
    expect(coverageWarn.coverageSummary.emptyDirections).toEqual(['SIDE']);
    expect(coverageWarn.coverageSummary.populatedDirections).toBe(1);
    expect(coverageWarn.ruleResults.some((r) => r.ruleId === 'AQ-DIR-002' && r.severity === 'WARN')).toBe(true);

    // Mirroring flip mismatch on sprite-linked animation -> AQ-DIR-003 FAIL
    const mirrorMismatch = makeFixtureSnapshot();
    mirrorMismatch.revision.sequences.E.frames[0].sourceRef = {
      ...mirrorMismatch.revision.sequences.E.frames[0].sourceRef,
      refKind: 'directional_sprite',
      spriteSetId: 'ds-hero',
      spriteRevision: 1,
      directionId: 'E',
      inheritedFlipX: false, // Expected true because E mirrors W horizontally!
      inheritedFlipY: false,
    };
    const mirrorFail = evaluateAnimationQA(mirrorMismatch);
    expect(mirrorFail.overallResult).toBe('FAIL');
    expect(mirrorFail.ruleResults.some((r) => r.ruleId === 'AQ-DIR-003' && r.severity === 'FAIL')).toBe(true);
  });

  it('never infers missing pivot/baseline/anchors from image dimensions and detects baseline/pivot drift & extreme offsets', () => {
    const snap = makeFixtureSnapshot();
    snap.spriteSetsById['ds-hero']!.pivot = null;
    snap.spriteSetsById['ds-hero']!.baseline = null;
    snap.spriteSetsById['ds-hero']!.anchors = [];

    const missingAlign = evaluateAnimationQA(snap);
    expect(missingAlign.overallResult).toBe('WARN');
    expect(missingAlign.ruleResults.some((r) => r.ruleId === 'AQ-ALN-002' && r.severity === 'WARN')).toBe(true);

    // Baseline drift + extreme frame offset -> MANUAL_REVIEW_REQUIRED (AQ-ALN-003, AQ-ALN-004)
    const driftSnap = makeFixtureSnapshot();
    driftSnap.spriteSetsById['ds-hero']!.directions.N.alignmentOverride = {
      dx: 30,
      dy: 22,
      pivotX: null,
      pivotY: null,
      groundContactY: 85,
      groundContactX: null,
      note: 'Elevated jump',
    };
    driftSnap.revision.sequences.S.frames[0].offsetX = 240;

    const driftRes = evaluateAnimationQA(driftSnap);
    expect(driftRes.overallResult).toBe('MANUAL_REVIEW_REQUIRED');
    expect(driftRes.ruleResults.some((r) => r.ruleId === 'AQ-ALN-003' && r.severity === 'MANUAL_REVIEW_REQUIRED')).toBe(true);
    expect(driftRes.ruleResults.some((r) => r.ruleId === 'AQ-ALN-004' && r.severity === 'MANUAL_REVIEW_REQUIRED')).toBe(true);
  });

  it('runs HTTP QA endpoints, preserves historical revisions & QA logs, never modifies source approvals, and round-trips via encrypted .rpgsave archives', async () => {
    const srv = await startTempServer();
    try {
      const pngBytes = buildCustomRgbaPng(16, 16, (x, y) => ({
        r: x * 12,
        g: y * 12,
        b: 200,
        a: x >= 4 && x < 12 ? 255 : 0,
      }));

      // 1. Import artwork into Universal RPG Asset Library
      const importRes = await fetch(`${srv.baseUrl}/api/library/assets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: 'knight-idle-sheet',
          assetKind: 'character_body',
          logicalCategory: 'character_sprites',
          pngBase64: Buffer.from(pngBytes).toString('base64'),
          tags: ['m4-qa-test'],
        }),
      });
      expect(importRes.status).toBe(201);
      const importJson = await importRes.json();
      const assetId = importJson.asset.assetId as string;
      const versionId = importJson.version.versionId as string;
      const blobSha = importJson.version.versionRelationships.sourceBlobSha256 as string;

      // 2. Create a 4-dir sprite set and populate S, W, E(mirrored from W), N + anchors
      const scheme = createPresetDirectionScheme('4_dir');
      const spriteRes = await fetch(`${srv.baseUrl}/api/directional-sprites`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Knight Sprite Set',
          subjectKind: 'character',
          schemeKind: '4_dir',
          initialSourceAssetId: assetId,
          initialAssignDirectionId: 'S',
          pivot: { x: 8, y: 14 },
          baseline: { groundContactY: 15, groundContactX: 8, note: 'Ground' },
        }),
      });
      expect(spriteRes.status).toBe(201);
      const spriteJson = await spriteRes.json();
      const spriteSetId = spriteJson.spriteSet.spriteSetId as string;

      const spritePatchRes = await fetch(
        `${srv.baseUrl}/api/directional-sprites/${spriteSetId}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            operation: 'update',
            summary: 'Populate W/E/N directions and anchors',
            coordinateSystem: {
              originConvention: 'top_left',
              yAxisDirection: 'down_positive',
              referenceFrameDimensions: { width: 16, height: 16 },
              notes: '',
            },
            anchors: [
              {
                anchorId: 'anc-hand',
                name: 'Hand',
                kind: 'hand',
                x: 11,
                y: 9,
                visible: true,
                directionOverrides: {},
              },
            ],
            mirroringPolicy: {
              policyMode: 'per_direction_override',
              autoMirrorMissingDirections: false,
              perDirectionOverrides: {
                E: {
                  allowMirror: true,
                  axis: 'horizontal',
                  preferredSourceDirectionId: 'W',
                  reason: 'Symmetrical side walk',
                },
              },
              exceptions: [],
              policyNotes: '',
            },
            directions: {
              ...spriteJson.spriteSet.directions,
              W: {
                ...spriteJson.spriteSet.directions.W,
                available: true,
                artworkRef: {
                  assetId,
                  versionId,
                  rootOriginalVersionId: versionId,
                  sourceBlobSha256: blobSha,
                  naturalDimensions: { width: 16, height: 16 },
                  sourceRegion: null,
                },
              },
              E: {
                ...spriteJson.spriteSet.directions.E,
                available: true,
                artworkRef: null,
                mirrorConfig: {
                  isMirrored: true,
                  sourceDirectionId: 'W',
                  axis: 'horizontal',
                  reason: 'Symmetry',
                },
              },
              N: {
                ...spriteJson.spriteSet.directions.N,
                available: true,
                artworkRef: {
                  assetId,
                  versionId,
                  rootOriginalVersionId: versionId,
                  sourceBlobSha256: blobSha,
                  naturalDimensions: { width: 16, height: 16 },
                  sourceRegion: null,
                },
              },
            },
          }),
        },
      );
      expect(spritePatchRes.status).toBe(200);
      const spritePatchJson = await spritePatchRes.json();
      const spriteRev = spritePatchJson.spriteSet.currentRevision as number;

      // 3. Create animation rev 1 (S populated, variable/partial coverage) and rev 2 (S + W + E + N populated)
      const makeFramePayload = (
        id: string,
        orderIndex: number,
        dir: string,
        inheritedFlipX = false,
      ) => ({
        frameId: id,
        orderIndex,
        sourceRef: {
          refKind: 'directional_sprite',
          spriteSetId,
          spriteRevision: spriteRev,
          directionId: dir,
          assetId,
          versionId,
          rootOriginalVersionId: versionId,
          sourceBlobSha256: blobSha,
          naturalDimensions: { width: 16, height: 16 },
          sourceRegion: null,
          inheritedFlipX,
          inheritedFlipY: false,
        },
        durationMs: 120,
        offsetX: 0,
        offsetY: 0,
        flipX: false,
        flipY: false,
      });

      const animCreateRes = await fetch(`${srv.baseUrl}/api/animations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Knight Idle',
          subjectKind: 'character',
          category: 'idle',
          directionScheme: scheme,
          linkedSpriteSetId: spriteSetId,
          linkedSpriteRevision: spriteRev,
          playbackConfig: {
            defaultFps: 8,
            loopMode: 'loop',
            playbackOrder: 'forward',
            defaultSpeedScale: 1,
          },
          sequences: {
            S: {
              directionId: 'S',
              orderIndex: 0,
              frames: [makeFramePayload('f-s-0', 0, 'S'), makeFramePayload('f-s-1', 1, 'S')],
            },
          },
          summary: 'Initial idle draft',
        }),
      });
      expect(animCreateRes.status).toBe(201);
      const animCreateJson = await animCreateRes.json();
      const animationId = animCreateJson.animation.animationId as string;
      const rev1Id = animCreateJson.animation.currentRevisionId as string;

      // Save Rev 2 with S, W, E, N populated
      const rev2Res = await fetch(`${srv.baseUrl}/api/animations/${animationId}/revisions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operation: 'edit_frames',
          summary: 'Populated all 4 directions cleanly',
          directionScheme: scheme,
          linkedSpriteSetId: spriteSetId,
          linkedSpriteRevision: spriteRev,
          playbackConfig: {
            defaultFps: 8,
            loopMode: 'loop',
            playbackOrder: 'forward',
            defaultSpeedScale: 1,
          },
          sequences: {
            S: { directionId: 'S', orderIndex: 0, frames: [makeFramePayload('r2-s0', 0, 'S'), makeFramePayload('r2-s1', 1, 'S')] },
            W: { directionId: 'W', orderIndex: 1, frames: [makeFramePayload('r2-w0', 0, 'W'), makeFramePayload('r2-w1', 1, 'W')] },
            E: { directionId: 'E', orderIndex: 2, frames: [makeFramePayload('r2-e0', 0, 'E', true), makeFramePayload('r2-e1', 1, 'E', true), makeFramePayload('r2-e2', 2, 'E', true)] },
            N: { directionId: 'N', orderIndex: 3, frames: [makeFramePayload('r2-n0', 0, 'N'), makeFramePayload('r2-n1', 1, 'N')] },
          },
        }),
      });
      expect(rev2Res.status).toBe(201);
      const rev2Json = await rev2Res.json();
      const rev2Id = rev2Json.animation.currentRevisionId as string;

      // 4. Inspect rule catalog & update configurable QA thresholds
      const rulesRes = await fetch(`${srv.baseUrl}/api/animation-qa/rules`);
      expect(rulesRes.status).toBe(200);
      const rulesJson = await rulesRes.json();
      expect(rulesJson.ok).toBe(true);
      expect(rulesJson.rules.length).toBeGreaterThanOrEqual(20);

      const customConfig = {
        ...createDefaultAnimationQAConfig(),
        warnOnMissingAlignmentMetadata: false,
      };
      const cfgSaveRes = await fetch(`${srv.baseUrl}/api/animation-qa/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(customConfig),
      });
      expect(cfgSaveRes.status).toBe(200);

      // 5. Run QA on historical Rev 1 (partial coverage -> WARN) and current Rev 2 (all 4 dirs -> PASS)
      const qaRev1Res = await fetch(`${srv.baseUrl}/api/animation-qa/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ animationId, revisionId: rev1Id }),
      });
      expect(qaRev1Res.status).toBe(201);
      const qaRev1Json = await qaRev1Res.json();
      expect(qaRev1Json.record.revisionNumber).toBe(1);
      expect(qaRev1Json.record.overallResult).toBe('WARN');

      const qaRev2Res = await fetch(`${srv.baseUrl}/api/animation-qa/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ animationId, revisionId: rev2Id }),
      });
      expect(qaRev2Res.status).toBe(201);
      const qaRev2Json = await qaRev2Res.json();
      expect(qaRev2Json.record.revisionNumber).toBe(2);
      expect(qaRev2Json.record.overallResult).toBe('PASS');
      expect(qaRev2Json.record.editorialApprovalModified).toBe(false);
      expect(qaRev2Json.record.runtimeCompatibilityModified).toBe(false);

      // Single direction scope check
      const qaSingleDirRes = await fetch(`${srv.baseUrl}/api/animation-qa/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ animationId, revisionId: rev2Id, directionId: 'E' }),
      });
      expect(qaSingleDirRes.status).toBe(201);
      const qaSingleDirJson = await qaSingleDirRes.json();
      expect(qaSingleDirJson.record.scopeMode).toBe('single_direction');
      expect(qaSingleDirJson.record.validatedDirectionId).toBe('E');
      expect(qaSingleDirJson.record.coverageSummary.totalFramesChecked).toBe(3);

      // Verify all 3 historical QA records remain persisted
      const historyRes = await fetch(`${srv.baseUrl}/api/animation-qa/records?animationId=${animationId}`);
      const historyJson = await historyRes.json();
      expect(historyJson.records.length).toBe(3);

      // Verify Library asset editorialApproval & runtimeCompatibility were NEVER auto-modified
      const verCheck = await srv.studioBundle.repository.getVersion(assetId, versionId);
      expect(verCheck.ok).toBe(true);
      if (verCheck.ok && verCheck.value) {
        expect(verCheck.value.records.editorialApproval.status).toBe('PENDING');
        expect(Object.keys(verCheck.value.records.runtimeCompatibility)).toEqual([]);
      }

      // 6. Export encrypted .rpgsave archive via HTTP and restore into clean root -> verify QA records & config round-trip!
      const exportRes = await fetch(`${srv.baseUrl}/api/library/save/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'm4-qa-secret-password' }),
      });
      expect(exportRes.status).toBe(200);
      const archiveBytes = new Uint8Array(await exportRes.arrayBuffer());

      const restoreRoot = makeTempDir('rpg-m4-qa-restore-');
      const restoredBundle = createLocalStorageAdapters(
        resolveStorageConfig({
          RPG_EXECUTION_MODE: 'local',
          RPG_STORAGE_BACKEND: 'local_sqlite_fs',
          RPG_LOCAL_SQLITE_PATH: path.join(restoreRoot, 'library.db'),
          RPG_LOCAL_BLOB_DIR: path.join(restoreRoot, 'blobs'),
          RPG_LOCAL_CHECKPOINTS_DIR: path.join(restoreRoot, 'checkpoints'),
        }),
      );
      try {
        const restoreApp = createStudioServerApp({ studioBundle: restoredBundle });
        const restoreSrv = await new Promise<import('node:http').Server>((resolve) => {
          const s = restoreApp.listen(0, '127.0.0.1', () => resolve(s));
        });
        const rAddr = restoreSrv.address() as AddressInfo;
        const restoreUrl = `http://127.0.0.1:${rAddr.port}`;
        try {
          const saveService = new SaveArchiveService();
          const restoreRes = await saveService.restoreFromEncryptedSave(
            restoredBundle.coordinator,
            archiveBytes,
            'm4-qa-secret-password',
            { checkpointsDir: restoredBundle.config.local.checkpointsDir },
          );
          expect(restoreRes.ok).toBe(true);

          const restoredRecRes = await fetch(`${restoreUrl}/api/animation-qa/records`);
          const restoredRecJson = await restoredRecRes.json();
          expect(restoredRecJson.records.length).toBe(3);

          const restoredRulesRes = await fetch(`${restoreUrl}/api/animation-qa/rules`);
          const restoredRulesJson = await restoredRulesRes.json();
          expect(restoredRulesJson.config.warnOnMissingAlignmentMetadata).toBe(false);

          // Now tamper the actual PNG blob byte on disk inside restored storage -> AQ-FRM-002 FAIL!
          const blobPath = resolveContentAddressedPath(
            path.join(restoredBundle.blobStore.rootDir, 'blobs'),
            blobSha,
            '.bin',
          );
          const origBytes = fs.readFileSync(blobPath);
          origBytes[origBytes.length - 1] = origBytes[origBytes.length - 1] ^ 0xff;
          fs.writeFileSync(blobPath, origBytes);

          const tamperQaRes = await fetch(`${restoreUrl}/api/animation-qa/run`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ animationId, revisionId: rev2Id }),
          });
          expect(tamperQaRes.status).toBe(201);
          const tamperQaJson = await tamperQaRes.json();
          expect(tamperQaJson.record.overallResult).toBe('FAIL');
          expect(
            tamperQaJson.record.ruleResults.some(
              (r: { ruleId: string; severity: string }) =>
                r.ruleId === 'AQ-FRM-002' && r.severity === 'FAIL',
            ),
          ).toBe(true);
        } finally {
          await new Promise<void>((resolve) => restoreSrv.close(() => resolve()));
        }
      } finally {
        restoredBundle.close();
      }
    } finally {
      await srv.closeAll();
    }
  });
});
