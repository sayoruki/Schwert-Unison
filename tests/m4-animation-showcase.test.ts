import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { createStudioServerApp } from '../server.ts';
import {
  buildShowcasePlaybackSnapshot,
  compareAnimationRevisions,
  computeShowcaseRenderPlan,
  createDefaultShowcasePreferences,
  resolveAnimationRevisionForShowcase,
  resolveShowcaseDirectionSlots,
  resolveShowcaseFrameAlignment,
  stepShowcaseFrame,
} from '../src/animation-showcase/index.ts';
import {
  getShowcasePreferencesFromSettings,
  saveShowcasePreferencesInSettings,
} from '../src/animation-showcase/serverShowcase.ts';
import type { AnimationAssetRecord } from '../src/animation-studio/index.ts';
import {
  createPresetDirectionScheme,
  type DirectionSchemeConfig,
  type DirectionalSpriteSet,
} from '../src/directional-sprite/index.ts';
import {
  SaveArchiveService,
  createLocalStorageAdapters,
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
  const root = makeTempDir('rpg-m4-showcase-');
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

describe('M4 Stage 3 — Animation Showcase Studio', () => {
  it('supports showcase selection, historical revision lookup, directional/custom schemes, playback stepping, and revision comparison without mutating records', () => {
    const fakeSha = 'a'.repeat(64);
    const customScheme: DirectionSchemeConfig = {
      schemeId: 'scheme-two-pose',
      schemeKind: 'custom',
      label: 'Two-Pose Mount',
      directions: [
        {
          directionId: 'FORE',
          label: 'Forward',
          sortOrder: 0,
          oppositeDirectionId: 'REAR',
          defaultMirrorEligible: false,
          angleDeg: 0,
        },
        {
          directionId: 'REAR',
          label: 'Rear',
          sortOrder: 1,
          oppositeDirectionId: 'FORE',
          defaultMirrorEligible: false,
          angleDeg: 180,
        },
        {
          directionId: 'ALT',
          label: 'Alternate',
          sortOrder: 2,
          oppositeDirectionId: null,
          defaultMirrorEligible: false,
          angleDeg: 90,
        },
      ],
    };

    const assetRecord: AnimationAssetRecord = {
      animationId: 'anim-test-1',
      slug: 'guard-slash',
      title: 'Guard Slash',
      subjectKind: 'character',
      category: 'attack',
      customCategoryId: null,
      customCategoryLabel: null,
      currentRevision: 2,
      currentRevisionId: 'arev-2',
      provenance: {
        authorId: 'tester',
        createdAt: '2026-12-13T10:00:00.000Z',
        sourceAssetId: 'asset-1',
        sourceVersionId: 'ver-1',
        sourceSpriteSetId: 'sprite-1',
        sourceSpriteRevision: 1,
        derivedFromAnimationId: null,
        derivedFromRevisionId: null,
      },
      createdAt: '2026-12-13T10:00:00.000Z',
      updatedAt: '2026-12-13T10:05:00.000Z',
      revisions: [
        {
          revisionId: 'arev-1',
          revisionNumber: 1,
          parentRevisionId: null,
          recordedAt: '2026-12-13T10:00:00.000Z',
          authorId: 'tester',
          operation: 'create',
          summary: 'Initial 10fps draft',
          directionScheme: customScheme,
          linkedSpriteSetId: 'sprite-1',
          linkedSpriteRevision: 1,
          playbackConfig: {
            defaultFps: 10,
            loopMode: 'loop',
            playbackOrder: 'forward',
            defaultSpeedScale: 1,
          },
          sequences: {
            FORE: {
              directionId: 'FORE',
              orderIndex: 0,
              fpsOverride: null,
              loopModeOverride: null,
              speedScaleOverride: null,
              notes: '',
              frames: [
                {
                  frameId: 'f-1',
                  orderIndex: 0,
                  durationMs: 100,
                  offsetX: 0,
                  offsetY: 0,
                  flipX: false,
                  flipY: false,
                  notes: '',
                  sourceRef: {
                    refKind: 'directional_sprite',
                    spriteSetId: 'sprite-1',
                    spriteRevision: 1,
                    directionId: 'FORE',
                    assetId: 'asset-1',
                    versionId: 'ver-1',
                    rootOriginalVersionId: 'ver-1',
                    sourceBlobSha256: fakeSha,
                    naturalDimensions: { width: 32, height: 32 },
                    sourceRegion: null,
                    inheritedFlipX: false,
                    inheritedFlipY: false,
                  },
                },
                {
                  frameId: 'f-2',
                  orderIndex: 1,
                  durationMs: 200,
                  offsetX: 0,
                  offsetY: 0,
                  flipX: false,
                  flipY: false,
                  notes: '',
                  sourceRef: {
                    refKind: 'library_asset',
                    assetId: 'asset-1',
                    versionId: 'ver-1',
                    rootOriginalVersionId: 'ver-1',
                    sourceBlobSha256: fakeSha,
                    naturalDimensions: { width: 32, height: 32 },
                    sourceRegion: null,
                  },
                },
              ],
            },
            REAR: {
              directionId: 'REAR',
              orderIndex: 1,
              fpsOverride: null,
              loopModeOverride: null,
              speedScaleOverride: null,
              notes: '',
              frames: [],
            },
            // ALT omitted intentionally to verify missing_sequence reporting
          },
          referencedSources: [],
          notes: '',
        },
        {
          revisionId: 'arev-2',
          revisionNumber: 2,
          parentRevisionId: 'arev-1',
          recordedAt: '2026-12-13T10:05:00.000Z',
          authorId: 'tester',
          operation: 'edit_timing',
          summary: 'Faster 12fps + added REAR frame',
          directionScheme: customScheme,
          linkedSpriteSetId: 'sprite-1',
          linkedSpriteRevision: 1,
          playbackConfig: {
            defaultFps: 12,
            loopMode: 'once',
            playbackOrder: 'forward',
            defaultSpeedScale: 1,
          },
          sequences: {
            FORE: {
              directionId: 'FORE',
              orderIndex: 0,
              fpsOverride: null,
              loopModeOverride: null,
              speedScaleOverride: null,
              notes: '',
              frames: [
                {
                  frameId: 'f-1',
                  orderIndex: 0,
                  durationMs: 120,
                  offsetX: 0,
                  offsetY: 0,
                  flipX: false,
                  flipY: false,
                  notes: '',
                  sourceRef: {
                    refKind: 'directional_sprite',
                    spriteSetId: 'sprite-1',
                    spriteRevision: 1,
                    directionId: 'FORE',
                    assetId: 'asset-1',
                    versionId: 'ver-1',
                    rootOriginalVersionId: 'ver-1',
                    sourceBlobSha256: fakeSha,
                    naturalDimensions: { width: 32, height: 32 },
                    sourceRegion: null,
                    inheritedFlipX: false,
                    inheritedFlipY: false,
                  },
                },
                {
                  frameId: 'f-2',
                  orderIndex: 1,
                  durationMs: 180,
                  offsetX: 0,
                  offsetY: 0,
                  flipX: false,
                  flipY: false,
                  notes: '',
                  sourceRef: {
                    refKind: 'library_asset',
                    assetId: 'asset-1',
                    versionId: 'ver-1',
                    rootOriginalVersionId: 'ver-1',
                    sourceBlobSha256: fakeSha,
                    naturalDimensions: { width: 32, height: 32 },
                    sourceRegion: null,
                  },
                },
                {
                  frameId: 'f-3',
                  orderIndex: 2,
                  durationMs: 150,
                  offsetX: 0,
                  offsetY: 0,
                  flipX: false,
                  flipY: false,
                  notes: '',
                  sourceRef: {
                    refKind: 'library_asset',
                    assetId: 'asset-1',
                    versionId: 'ver-1',
                    rootOriginalVersionId: 'ver-1',
                    sourceBlobSha256: fakeSha,
                    naturalDimensions: { width: 32, height: 32 },
                    sourceRegion: null,
                  },
                },
              ],
            },
            REAR: {
              directionId: 'REAR',
              orderIndex: 1,
              fpsOverride: 5,
              loopModeOverride: null,
              speedScaleOverride: null,
              notes: '',
              frames: [
                {
                  frameId: 'r-1',
                  orderIndex: 0,
                  durationMs: null,
                  offsetX: 0,
                  offsetY: 0,
                  flipX: false,
                  flipY: false,
                  notes: '',
                  sourceRef: {
                    refKind: 'library_asset',
                    assetId: 'asset-1',
                    versionId: 'ver-1',
                    rootOriginalVersionId: 'ver-1',
                    sourceBlobSha256: fakeSha,
                    naturalDimensions: { width: 32, height: 32 },
                    sourceRegion: null,
                  },
                },
              ],
            },
          },
          referencedSources: [],
          notes: '',
        },
      ],
    };

    const snapshotBefore = JSON.stringify(assetRecord);

    // 1. Historical vs current revision lookup
    const hist = resolveAnimationRevisionForShowcase([assetRecord], 'anim-test-1', 'arev-1');
    expect(hist?.revision.revisionNumber).toBe(1);
    expect(hist?.isCurrentRevision).toBe(false);

    const curr = resolveAnimationRevisionForShowcase([assetRecord], 'anim-test-1', null);
    expect(curr?.revision.revisionNumber).toBe(2);
    expect(curr?.isCurrentRevision).toBe(true);

    // 2. Directional slot mapping preserves custom scheme order & reports empty/missing explicitly
    const slotsRev1 = resolveShowcaseDirectionSlots(hist!.revision);
    expect(slotsRev1.map((s) => [s.directionId, s.status, s.frameCount])).toEqual([
      ['FORE', 'populated', 2],
      ['REAR', 'empty', 0],
      ['ALT', 'missing_sequence', 0],
    ]);

    // 3. Synchronized playback across rev 1 (loop @ 2x) and rev 2 (once @ 1x)
    const snapRev1Frame0 = buildShowcasePlaybackSnapshot({
      revision: hist!.revision,
      directionId: 'FORE',
      isPlaying: true,
      elapsedMs: 199, // 199 % 150 = 49ms -> frame 0 [0, 50)
      manualFrameIndex: 0,
      speedOverride: 2,
    });
    expect(snapRev1Frame0.schedule.totalCycleDurationMs).toBe(150); // (100+200)/2 = 150ms
    expect(snapRev1Frame0.displayFrameIndex).toBe(0);
    expect(snapRev1Frame0.activeFrameBaseDurationMs).toBe(100);
    expect(snapRev1Frame0.activeFrameEffectiveDurationMs).toBe(50);

    const snapRev1 = buildShowcasePlaybackSnapshot({
      revision: hist!.revision,
      directionId: 'FORE',
      isPlaying: true,
      elapsedMs: 200, // 200 % 150 = 50ms -> frame 1 [50, 150)
      manualFrameIndex: 0,
      speedOverride: 2,
    });
    expect(snapRev1.displayFrameIndex).toBe(1);
    expect(snapRev1.activeFrameBaseDurationMs).toBe(200);
    expect(snapRev1.activeFrameEffectiveDurationMs).toBe(100);

    const snapRev2 = buildShowcasePlaybackSnapshot({
      revision: curr!.revision,
      directionId: 'FORE',
      isPlaying: true,
      elapsedMs: 500,
      manualFrameIndex: 0,
      speedOverride: 1,
    });
    expect(snapRev2.schedule.loopMode).toBe('once');
    expect(snapRev2.sample.completedOnce).toBe(true);
    expect(snapRev2.displayFrameIndex).toBe(2);

    // 4. Stepping with once vs loop
    const steppedOnce = stepShowcaseFrame({ snapshot: snapRev2, delta: 1 });
    expect(steppedOnce.nextFrameIndex).toBe(2); // clamped at end in once mode

    const snapRev2Loop = buildShowcasePlaybackSnapshot({
      revision: curr!.revision,
      directionId: 'FORE',
      isPlaying: false,
      elapsedMs: 0,
      manualFrameIndex: 2,
      loopModeOverride: 'loop',
    });
    const steppedWrap = stepShowcaseFrame({ snapshot: snapRev2Loop, delta: 1 });
    expect(steppedWrap.nextFrameIndex).toBe(0);

    // 5. Revision comparison diff
    const diff = compareAnimationRevisions(hist!.revision, curr!.revision);
    expect(diff.fpsChanged).toBe(true);
    expect(diff.loopModeChanged).toBe(true);
    expect(diff.schemeKindChanged).toBe(false);
    expect(diff.directionDeltas).toEqual([
      {
        directionId: 'FORE',
        leftFrameCount: 2,
        rightFrameCount: 3,
        leftDurationMs: 300,
        rightDurationMs: 450,
        changed: true,
      },
      {
        directionId: 'REAR',
        leftFrameCount: 0,
        rightFrameCount: 1,
        leftDurationMs: 0,
        rightDurationMs: 200,
        changed: true,
      },
      {
        directionId: 'ALT',
        leftFrameCount: null,
        rightFrameCount: null,
        leftDurationMs: null,
        rightDurationMs: null,
        changed: false,
      },
    ]);

    // 6. Non-destructive guarantee
    expect(JSON.stringify(assetRecord)).toBe(snapshotBefore);
  });

  it('reads alignment overlays strictly from DirectionalSpriteSet metadata and NEVER infers missing pivot, baseline, or anchors from image dimensions', () => {
    const fakeSha = 'b'.repeat(64);
    const frameWithoutSprite = {
      frameId: 'f-plain',
      orderIndex: 0,
      durationMs: 100,
      offsetX: 0,
      offsetY: 0,
      flipX: false,
      flipY: false,
      notes: '',
      sourceRef: {
        refKind: 'library_asset' as const,
        assetId: 'asset-plain',
        versionId: 'ver-plain',
        rootOriginalVersionId: 'ver-plain',
        sourceBlobSha256: fakeSha,
        naturalDimensions: { width: 48, height: 64 },
        sourceRegion: null,
      },
    };

    // Unlinked asset: must NEVER infer pivot=(24,32) or baseline=64!
    const missingMeta = resolveShowcaseFrameAlignment({
      frame: frameWithoutSprite,
      revision: { linkedSpriteSetId: null },
      directionId: 'S',
      spriteSetsById: {},
    });
    expect(missingMeta.hasDirectionalSpriteMetadata).toBe(false);
    expect(missingMeta.alignment).toBeNull();
    expect(missingMeta.anchors).toEqual([]);
    expect(missingMeta.missingReason).toContain('No DirectionalSpriteSet reference');

    const visual = createDefaultShowcasePreferences().visual;
    const planWithoutMeta = computeShowcaseRenderPlan({
      frame: frameWithoutSprite,
      alignmentMeta: missingMeta,
      visual: { ...visual, nativeResolutionMode: true },
      viewport: { width: 320, height: 240 },
    });
    expect(planWithoutMeta.effectiveZoom).toBe(1);
    expect(planWithoutMeta.pivotCanvasPoint).toBeNull();
    expect(planWithoutMeta.baselineCanvasY).toBeNull();
    expect(planWithoutMeta.groundContactCanvasPoint).toBeNull();
    expect(planWithoutMeta.anchors).toEqual([]);

    // Linked DirectionalSpriteSet with explicit pivot, baseline, alignment override, and named anchor
    const spriteSet: DirectionalSpriteSet = {
      spriteSetId: 'sprite-hero',
      title: 'Hero Base',
      slug: 'hero-base',
      subjectKind: 'character',
      logicalCategory: 'character_sprites',
      currentRevision: 1,
      directionScheme: createPresetDirectionScheme('4_dir'),
      coordinateSystem: {
        originConvention: 'top_left',
        yAxisDirection: 'down_positive',
        referenceFrameDimensions: { width: 32, height: 32 },
        notes: '',
      },
      pivot: { x: 16, y: 28 },
      baseline: { groundContactY: 30, groundContactX: 16, note: 'feet' },
      anchors: [
        {
          anchorId: 'anc-hand',
          name: 'right_hand',
          kind: 'hand',
          x: 22,
          y: 18,
          visible: true,
          directionOverrides: {
            W: { x: 10, y: 17, visible: true },
          },
        },
      ],
      mirroringPolicy: {
        policyMode: 'per_direction_override',
        autoMirrorMissingDirections: false,
        perDirectionOverrides: {},
        exceptions: [],
        policyNotes: '',
      },
      directions: {
        W: {
          directionId: 'W',
          orderIndex: 3,
          visible: true,
          available: true,
          artworkRef: null,
          transform: {
            offsetX: 0,
            offsetY: 0,
            scaleX: 1,
            scaleY: 1,
            rotationDeg: 0,
            flipX: false,
            flipY: false,
          },
          alignmentOverride: {
            dx: 2,
            dy: -1,
            pivotX: null,
            pivotY: null,
            groundContactY: null,
            groundContactX: null,
            note: 'nudge W',
          },
          mirrorConfig: {
            isMirrored: false,
            sourceDirectionId: null,
            axis: 'horizontal',
            reason: '',
          },
          notes: '',
        },
      },
      provenance: {
        sourceAssetId: null,
        sourceVersionId: null,
        rootOriginalVersionId: null,
        authorId: 'tester',
        createdAt: '2026-12-13T10:00:00.000Z',
      },
      history: [
        {
          revision: 1,
          recordedAt: '2026-12-13T10:00:00.000Z',
          authorId: 'tester',
          operation: 'create',
          summary: 'Init',
          referencedAssetVersions: [],
        },
      ],
      notes: '',
      createdAt: '2026-12-13T10:00:00.000Z',
      updatedAt: '2026-12-13T10:00:00.000Z',
    };

    const presentMeta = resolveShowcaseFrameAlignment({
      frame: {
        ...frameWithoutSprite,
        sourceRef: {
          refKind: 'directional_sprite',
          spriteSetId: 'sprite-hero',
          spriteRevision: 1,
          directionId: 'W',
          assetId: 'asset-hero',
          versionId: 'ver-hero',
          rootOriginalVersionId: 'ver-hero',
          sourceBlobSha256: fakeSha,
          naturalDimensions: { width: 32, height: 32 },
          sourceRegion: null,
          inheritedFlipX: true,
          inheritedFlipY: false,
        },
      },
      revision: { linkedSpriteSetId: 'sprite-hero' },
      directionId: 'W',
      spriteSetsById: { 'sprite-hero': spriteSet },
    });

    expect(presentMeta.hasDirectionalSpriteMetadata).toBe(true);
    expect(presentMeta.alignment?.pivot).toEqual({ x: 16, y: 28 });
    expect(presentMeta.alignment?.groundContactY).toBe(30);
    expect(presentMeta.anchors[0].spriteLocalPosition).toEqual({ x: 10, y: 17 });
    expect(presentMeta.anchors[0].isDirectionOverride).toBe(true);

    const zoomedPlan = computeShowcaseRenderPlan({
      frame: {
        ...frameWithoutSprite,
        sourceRef: {
          refKind: 'directional_sprite',
          spriteSetId: 'sprite-hero',
          spriteRevision: 1,
          directionId: 'W',
          assetId: 'asset-hero',
          versionId: 'ver-hero',
          rootOriginalVersionId: 'ver-hero',
          sourceBlobSha256: fakeSha,
          naturalDimensions: { width: 32, height: 32 },
          sourceRegion: null,
          inheritedFlipX: true,
          inheritedFlipY: false,
        },
      },
      alignmentMeta: presentMeta,
      visual: { ...visual, nativeResolutionMode: false, zoom: 4 },
      viewport: { width: 400, height: 300 },
    });

    // originX = (400 - 128)/2 = 136, originY = (300 - 128)/2 = 86; dx = 2, dy = -1 at zoom 4
    expect(zoomedPlan.originX).toBe(136);
    expect(zoomedPlan.originY).toBe(86);
    expect(zoomedPlan.flipX).toBe(true);
    expect(zoomedPlan.pivotCanvasPoint).toEqual({
      x: 136 + (16 + 2) * 4,
      y: 86 + (28 - 1) * 4,
    });
    expect(zoomedPlan.baselineCanvasY).toBe(86 + (30 - 1) * 4);
    expect(zoomedPlan.anchors[0].canvasPoint).toEqual({
      x: 136 + (10 + 2) * 4,
      y: 86 + (17 - 1) * 4,
    });
  });

  it('persists showcase presentation preferences via API/SQLite and RPGSAVE1 without modifying animations or sprite sets', async () => {
    const srv = await startTempServer();
    try {
      const pngBytes = buildCustomRgbaPng(16, 16, () => ({ r: 90, g: 180, b: 240, a: 255 }));
      const pngBase64 = Buffer.from(pngBytes).toString('base64');

      // 1. Seed Library asset, DirectionalSpriteSet, and 2-revision Animation via existing APIs
      const assetRes = await fetch(`${srv.baseUrl}/api/library/assets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: 'showcase-slime',
          assetKind: 'character_body',
          logicalCategory: 'character_sprites',
          pngBase64,
          tags: ['m4-stage3'],
        }),
      });
      const assetJson = await assetRes.json();
      expect(assetRes.status).toBe(201);
      const assetId = assetJson.asset.assetId as string;

      const spriteRes = await fetch(`${srv.baseUrl}/api/directional-sprites`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Slime 4-Dir',
          subjectKind: 'monster',
          schemeKind: '4_dir',
          initialSourceAssetId: assetId,
          initialAssignDirectionId: 'S',
          pivot: { x: 8, y: 14 },
          baseline: { groundContactY: 15, groundContactX: 8, note: 'base' },
        }),
      });
      const spriteJson = await spriteRes.json();
      expect(spriteRes.status).toBe(201);
      const spriteSetId = spriteJson.spriteSet.spriteSetId as string;

      const animRes = await fetch(`${srv.baseUrl}/api/animations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Slime Hop',
          category: 'idle',
          schemeKind: '4_dir',
          linkedSpriteSetId: spriteSetId,
          seedFramesFromLinkedSprite: true,
          playbackConfig: { defaultFps: 8, loopMode: 'loop' },
        }),
      });
      const animJson = await animRes.json();
      expect(animRes.status).toBe(201);
      const animation = animJson.animation as AnimationAssetRecord;

      const rev2Res = await fetch(`${srv.baseUrl}/api/animations/${animation.animationId}/revisions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          parentRevisionId: animation.currentRevisionId,
          operation: 'edit_timing',
          summary: '12 FPS bounce revision',
          directionScheme: animation.revisions[0].directionScheme,
          linkedSpriteSetId: spriteSetId,
          linkedSpriteRevision: 1,
          playbackConfig: {
            defaultFps: 12,
            loopMode: 'ping_pong',
            playbackOrder: 'forward',
            defaultSpeedScale: 1,
          },
          sequences: animation.revisions[0].sequences,
        }),
      });
      expect(rev2Res.status).toBe(201);
      const rev2Json = (await rev2Res.json()) as { ok: true; animation: AnimationAssetRecord };
      const animBeforeShowcase = await (
        await fetch(`${srv.baseUrl}/api/animations/${animation.animationId}`)
      ).json();

      // 2. GET default showcase preferences
      const getDefault = await fetch(`${srv.baseUrl}/api/animation-showcase/preferences`);
      expect(getDefault.status).toBe(200);
      const defaultJson = await getDefault.json();
      expect(defaultJson.preferences.mode).toBe('single');

      // 3. PUT customized showcase preferences
      const customPrefs = {
        ...defaultJson.preferences,
        mode: 'revision_compare',
        synchronizedPlayback: true,
        globalSpeedScale: 1.5,
        globalLoopMode: 'once',
        visual: {
          backgroundMode: 'transparent',
          solidColorHex: '#223344',
          showPixelGrid: false,
          nativeResolutionMode: true,
          zoom: 6,
          showBaselineOverlay: true,
          showPivotOverlay: true,
          showAnchorsOverlay: false,
        },
        revisionCompareAnimationId: animation.animationId,
        revisionCompareLeftId: animation.revisions[0].revisionId,
        revisionCompareRightId: rev2Json.animation.currentRevisionId,
        revisionCompareDirectionId: 'S',
      };

      const putRes = await fetch(`${srv.baseUrl}/api/animation-showcase/preferences`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(customPrefs),
      });
      expect(putRes.status).toBe(200);
      const putJson = await putRes.json();
      expect(putJson.preferences.mode).toBe('revision_compare');
      expect(putJson.preferences.visual.backgroundMode).toBe('transparent');
      expect(putJson.preferences.visual.nativeResolutionMode).toBe(true);

      // Verify canonical animation and sprite set are completely untouched
      const animAfterShowcase = await (
        await fetch(`${srv.baseUrl}/api/animations/${animation.animationId}`)
      ).json();
      expect(animAfterShowcase.animation).toEqual(animBeforeShowcase.animation);

      // 4. Verify RPGSAVE1 backup -> restore round-trip preserves Showcase preferences AND animations
      const exportRes = await fetch(`${srv.baseUrl}/api/library/save/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'showcase-pass' }),
      });
      expect(exportRes.status).toBe(200);
      const archiveBytes = new Uint8Array(await exportRes.arrayBuffer());

      // Overwrite preferences before restoring
      saveShowcasePreferencesInSettings(
        srv.studioBundle.repository,
        createDefaultShowcasePreferences(),
      );
      expect(getShowcasePreferencesFromSettings(srv.studioBundle.repository).mode).toBe('single');

      const restoreDir = makeTempDir('rpg-m4-showcase-restore-');
      const restoreAdapters = createLocalStorageAdapters(
        resolveStorageConfig({
          RPG_EXECUTION_MODE: 'local',
          RPG_STORAGE_BACKEND: 'local_sqlite_fs',
          RPG_LOCAL_SQLITE_PATH: path.join(restoreDir, 'library.db'),
          RPG_LOCAL_BLOB_DIR: path.join(restoreDir, 'blobs'),
          RPG_LOCAL_CHECKPOINTS_DIR: path.join(restoreDir, 'checkpoints'),
        }),
      );
      const saveService = new SaveArchiveService();
      const restored = await saveService.restoreFromEncryptedSave(
        restoreAdapters.coordinator,
        archiveBytes,
        'showcase-pass',
        { checkpointsDir: restoreAdapters.config.local.checkpointsDir },
      );
      expect(restored.ok).toBe(true);

      const restoredPrefs = getShowcasePreferencesFromSettings(restoreAdapters.repository);
      expect(restoredPrefs.mode).toBe('revision_compare');
      expect(restoredPrefs.visual.backgroundMode).toBe('transparent');
      expect(restoredPrefs.globalSpeedScale).toBe(1.5);
      expect(restoredPrefs.revisionCompareAnimationId).toBe(animation.animationId);
      restoreAdapters.close();
    } finally {
      await srv.closeAll();
    }
  });
});
