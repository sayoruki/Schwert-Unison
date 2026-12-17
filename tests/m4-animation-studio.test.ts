import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { createStudioServerApp } from '../server.ts';
import {
  type AnimationAssetRecord,
  type AnimationFrameSourceRef,
  type AnimationPlaybackConfig,
  BUILT_IN_ANIMATION_CATEGORIES,
  addFrameToSequence,
  buildPlaybackSchedule,
  computeSequenceTotalDurationMs,
  createEmptySequenceForDirection,
  duplicateFrameInSequence,
  evaluateDirectionalAnimationCoverage,
  removeFrameFromSequence,
  reorderFrameInSequence,
  resolveEffectiveAnimationFrameDurationMs,
  samplePlaybackAtElapsedMs,
  stepAnimationFrameIndex,
  updateFrameInSequence,
} from '../src/animation-studio/index.ts';
import {
  getAnimationFromSettings,
  listAnimationsFromSettings,
  listCustomAnimationCategoriesFromSettings,
  validateAnimationRevision,
} from '../src/animation-studio/serverAnimations.ts';
import { createPresetDirectionScheme } from '../src/directional-sprite/index.ts';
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
      makePngChunk('IEND', new Uint8Array(0)),
    ]),
  );
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('M4 Stage 2 — Frame Editor Operations, Timing & Categories', () => {
  const dummyRef = (slug: string): AnimationFrameSourceRef => ({
    refKind: 'library_asset',
    assetId: `asset-${slug}`,
    versionId: `ver-${slug}-1`,
    rootOriginalVersionId: `ver-${slug}-1`,
    sourceBlobSha256: 'a'.repeat(64),
    naturalDimensions: { width: 32, height: 32 },
    sourceRegion: null,
    assetSlug: slug,
    versionSemver: '1.0.0',
  });

  it('supports adding, duplicating, reordering, removing frames and resolving per-frame vs FPS timings', () => {
    expect(BUILT_IN_ANIMATION_CATEGORIES.map((c) => c.id)).toEqual(
      expect.arrayContaining([
        'idle',
        'walk',
        'run',
        'attack',
        'combo',
        'skill',
        'magic',
        'defensive',
        'reaction',
        'interaction',
        'emote',
        'custom',
      ]),
    );

    const playback: AnimationPlaybackConfig = {
      defaultFps: 10, // 100ms per frame default
      loopMode: 'loop',
      playbackOrder: 'forward',
      defaultSpeedScale: 1,
    };

    let seq = createEmptySequenceForDirection('S', 0);
    seq = addFrameToSequence(seq, { frameId: 'f1', sourceRef: dummyRef('step1') });
    seq = addFrameToSequence(seq, {
      frameId: 'f2',
      sourceRef: dummyRef('step2'),
      durationMs: 250,
    });
    seq = duplicateFrameInSequence(seq, 'f1', 'f1_copy');
    expect(seq.frames.map((f) => f.frameId)).toEqual(['f1', 'f1_copy', 'f2']);

    // Reorder f2 to index 0
    seq = reorderFrameInSequence(seq, 2, 0);
    expect(seq.frames.map((f) => f.frameId)).toEqual(['f2', 'f1', 'f1_copy']);
    expect(seq.frames.map((f) => f.orderIndex)).toEqual([0, 1, 2]);

    // Update f1 duration and verify per-frame vs FPS fallback
    seq = updateFrameInSequence(seq, 'f1', { durationMs: 150 });
    expect(resolveEffectiveAnimationFrameDurationMs(seq.frames[0], seq, playback)).toBe(250);
    expect(resolveEffectiveAnimationFrameDurationMs(seq.frames[1], seq, playback)).toBe(150);
    expect(resolveEffectiveAnimationFrameDurationMs(seq.frames[2], seq, playback)).toBe(100);
    expect(computeSequenceTotalDurationMs(seq, playback)).toBe(500);

    // Direction-specific FPS override applies to frames without explicit durationMs
    const seqFast = { ...seq, fpsOverride: 20 }; // 50ms fallback
    expect(resolveEffectiveAnimationFrameDurationMs(seqFast.frames[2], seqFast, playback)).toBe(50);

    // Remove f1_copy
    seq = removeFrameFromSequence(seq, 'f1_copy');
    expect(seq.frames.map((f) => f.frameId)).toEqual(['f2', 'f1']);
    expect(seq.frames.map((f) => f.orderIndex)).toEqual([0, 1]);
  });

  it('computes loop, once, ping_pong, forward, reverse, speed-adjusted schedules and manual frame steps', () => {
    const playback: AnimationPlaybackConfig = {
      defaultFps: 10,
      loopMode: 'ping_pong',
      playbackOrder: 'forward',
      defaultSpeedScale: 2, // 2x speed halves effective ms
    };

    let seq = createEmptySequenceForDirection('E', 0);
    seq = addFrameToSequence(seq, { frameId: 'a', sourceRef: dummyRef('a'), durationMs: 100 });
    seq = addFrameToSequence(seq, { frameId: 'b', sourceRef: dummyRef('b'), durationMs: 200 });
    seq = addFrameToSequence(seq, { frameId: 'c', sourceRef: dummyRef('c'), durationMs: 100 });

    const pingPong = buildPlaybackSchedule(seq, playback);
    // Ping pong of [0,1,2] -> [0, 1, 2, 1] at 2x speed -> 50 + 100 + 50 + 100 = 300ms
    expect(pingPong.steps.map((s) => s.frameIndex)).toEqual([0, 1, 2, 1]);
    expect(pingPong.totalCycleDurationMs).toBe(300);
    expect(samplePlaybackAtElapsedMs(pingPong, 175).frameIndex).toBe(2);
    expect(samplePlaybackAtElapsedMs(pingPong, 250).frameIndex).toBe(1);

    // Play once clamps after completion
    const onceSched = buildPlaybackSchedule(seq, {
      ...playback,
      loopMode: 'once',
      playbackOrder: 'reverse',
      defaultSpeedScale: 1,
    });
    expect(onceSched.steps.map((s) => s.frameIndex)).toEqual([2, 1, 0]);
    const endSample = samplePlaybackAtElapsedMs(onceSched, 9999);
    expect(endSample.completedOnce).toBe(true);
    expect(endSample.frameIndex).toBe(0);

    // Manual stepping
    expect(stepAnimationFrameIndex({ currentFrameIndex: 2, frameCount: 3, delta: 1, wrap: true })).toBe(0);
    expect(stepAnimationFrameIndex({ currentFrameIndex: 0, frameCount: 3, delta: -1, wrap: true })).toBe(2);
    expect(stepAnimationFrameIndex({ currentFrameIndex: 2, frameCount: 3, delta: 1, wrap: false })).toBe(2);
  });

  it('evaluates directional animation coverage across variable frame counts and custom direction schemes', () => {
    const customScheme = createPresetDirectionScheme('custom'); // FRONT, SIDE_R, BACK
    const seqFront = addFrameToSequence(createEmptySequenceForDirection('FRONT', 0), {
      frameId: 'fr-1',
      sourceRef: dummyRef('front1'),
    });
    const seqSide = addFrameToSequence(
      addFrameToSequence(createEmptySequenceForDirection('SIDE_R', 1), {
        frameId: 'sr-1',
        sourceRef: dummyRef('side1'),
      }),
      { frameId: 'sr-2', sourceRef: dummyRef('side2') },
    );
    const seqBack = createEmptySequenceForDirection('BACK', 2); // intentionally empty

    const report = evaluateDirectionalAnimationCoverage({
      directionScheme: customScheme,
      playbackConfig: {
        defaultFps: 8,
        loopMode: 'loop',
        playbackOrder: 'forward',
        defaultSpeedScale: 1,
      },
      sequences: {
        FRONT: seqFront,
        SIDE_R: seqSide,
        BACK: seqBack,
      },
    });

    expect(report.totalDirections).toBe(3);
    expect(report.populatedDirections).toBe(2);
    expect(report.emptyDirections).toEqual(['BACK']);
    expect(report.totalFramesAcrossDirections).toBe(3);
    expect(report.complete).toBe(false);
    expect(report.slots.find((s) => s.directionId === 'FRONT')?.frameCount).toBe(1);
    expect(report.slots.find((s) => s.directionId === 'SIDE_R')?.frameCount).toBe(2);
  });
});

describe('M4 Stage 2 — Immutable Revisions, Directional Sprite Integration, API & .rpgsave Round-Trip', () => {
  it('links M4 Stage 1 directional sprites, preserves historical revisions when branching, validates bad refs, and survives .rpgsave restore', async () => {
    const dataRoot = makeTempDir('rpg-m4-stage2-data-');
    const storageConfig = resolveStorageConfig({
      RPG_EXECUTION_MODE: 'local',
      RPG_STORAGE_BACKEND: 'local_sqlite_fs',
      RPG_LOCAL_SQLITE_PATH: path.join(dataRoot, 'library.db'),
      RPG_LOCAL_BLOB_DIR: path.join(dataRoot, 'blobs'),
      RPG_LOCAL_CHECKPOINTS_DIR: path.join(dataRoot, 'checkpoints'),
    });
    const studioBundle = createLocalStorageAdapters(storageConfig);
    const app = createStudioServerApp({ studioBundle });
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const pngEast = buildCustomRgbaPng(16, 16, (x, y) => ({
        r: (x * 12) % 255,
        g: 160,
        b: (y * 12) % 255,
        a: 255,
      }));
      const pngStrike = buildCustomRgbaPng(32, 16, (x, y) => ({
        r: 220,
        g: (x * 6) % 255,
        b: (y * 10) % 255,
        a: 255,
      }));

      const uploadAsset = async (slug: string, png: Uint8Array) => {
        const res = await fetch(`${baseUrl}/api/library/assets`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            slug,
            assetKind: 'character_body',
            logicalCategory: 'character_sprites',
            pngBase64: Buffer.from(png).toString('base64'),
            tags: ['m4-stage2'],
          }),
        });
        expect(res.status).toBe(201);
        return (await res.json()) as {
          ok: true;
          asset: { assetId: string; slug: string };
          version: { versionId: string; versionRelationships: { sourceBlobSha256: string } };
        };
      };

      const eastAsset = await uploadAsset('fighter-east', pngEast);
      const strikeAsset = await uploadAsset('fighter-strike-sheet', pngStrike);

      // Create M4 Stage 1 DirectionalSpriteSet (2_dir E/W) with W explicitly mirrored from E
      const spriteCreate = await fetch(`${baseUrl}/api/directional-sprites`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Fighter 2-Dir Base',
          subjectKind: 'character',
          schemeKind: '2_dir',
          initialSourceAssetId: eastAsset.asset.assetId,
          initialAssignDirectionId: 'E',
        }),
      });
      expect(spriteCreate.status).toBe(201);
      const spriteCreated = (await spriteCreate.json()) as { ok: true; spriteSet: any };

      const spritePatch = await fetch(
        `${baseUrl}/api/directional-sprites/${encodeURIComponent(spriteCreated.spriteSet.spriteSetId)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mirroringPolicy: {
              ...spriteCreated.spriteSet.mirroringPolicy,
              policyMode: 'permitted',
            },
            directions: {
              ...spriteCreated.spriteSet.directions,
              W: {
                ...spriteCreated.spriteSet.directions.W,
                mirrorConfig: {
                  isMirrored: true,
                  sourceDirectionId: 'E',
                  axis: 'horizontal',
                  reason: 'Symmetric 2-dir fighter stance',
                },
              },
            },
          }),
        },
      );
      expect(spritePatch.status).toBe(200);
      const updatedSprite = ((await spritePatch.json()) as { ok: true; spriteSet: any }).spriteSet;

      // Save custom animation category
      const catRes = await fetch(`${baseUrl}/api/animations/categories`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: 'Finishing Slash', description: 'Boss finisher combo' }),
      });
      expect(catRes.status).toBe(201);
      const catBody = (await catRes.json()) as {
        ok: true;
        category: { categoryId: string; label: string };
      };

      // Resolve mirrored directional sprite frame (W -> inherits flipX: true and East immutable blob)
      const dirWRefRes = await fetch(`${baseUrl}/api/animations/resolve-frame-ref`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          refKind: 'directional_sprite',
          spriteSetId: updatedSprite.spriteSetId,
          directionId: 'W',
        }),
      });
      expect(dirWRefRes.status).toBe(200);
      const dirWRef = ((await dirWRefRes.json()) as { ok: true; sourceRef: AnimationFrameSourceRef }).sourceRef;
      expect(dirWRef.refKind).toBe('directional_sprite');
      if (dirWRef.refKind === 'directional_sprite') {
        expect(dirWRef.inheritedFlipX).toBe(true);
        expect(dirWRef.sourceBlobSha256).toBe(
          eastAsset.version.versionRelationships.sourceBlobSha256,
        );
      }

      // Reject out-of-bounds cropped frame ref
      const badCropRes = await fetch(`${baseUrl}/api/animations/resolve-frame-ref`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          refKind: 'library_asset',
          assetId: strikeAsset.asset.assetId,
          sourceRegion: { x: 24, y: 0, width: 16, height: 16 },
        }),
      });
      expect(badCropRes.status).toBe(400);

      // Resolve valid cropped frame ref
      const goodCropRes = await fetch(`${baseUrl}/api/animations/resolve-frame-ref`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          refKind: 'library_asset',
          assetId: strikeAsset.asset.assetId,
          sourceRegion: { x: 16, y: 0, width: 16, height: 16 },
        }),
      });
      expect(goodCropRes.status).toBe(200);
      const strikeFrameRef = ((await goodCropRes.json()) as { ok: true; sourceRef: AnimationFrameSourceRef }).sourceRef;

      // Create Animation seeded from linked 2-dir directional sprite (rev 1)
      const createAnimRes = await fetch(`${baseUrl}/api/animations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Fighter Slash Combo',
          subjectKind: 'character',
          category: 'custom',
          customCategoryId: catBody.category.categoryId,
          customCategoryLabel: catBody.category.label,
          linkedSpriteSetId: updatedSprite.spriteSetId,
          seedFramesFromLinkedSprite: true,
          playbackConfig: {
            defaultFps: 10,
            loopMode: 'loop',
            playbackOrder: 'forward',
            defaultSpeedScale: 1,
          },
        }),
      });
      expect(createAnimRes.status).toBe(201);
      const animRev1Body = (await createAnimRes.json()) as {
        ok: true;
        animation: AnimationAssetRecord;
      };
      const anim1 = animRev1Body.animation;
      expect(anim1.currentRevision).toBe(1);
      expect(anim1.revisions).toHaveLength(1);
      expect(anim1.revisions[0].sequences.E.frames).toHaveLength(1);
      expect(anim1.revisions[0].sequences.W.frames).toHaveLength(1);

      const rev1Snapshot = structuredClone(anim1.revisions[0]);

      // Save Revision 2 adding strikeFrameRef to East sequence with custom duration 180ms
      const rev2Seqs = {
        ...rev1Snapshot.sequences,
        E: addFrameToSequence(rev1Snapshot.sequences.E, {
          sourceRef: strikeFrameRef,
          durationMs: 180,
          notes: 'Strike windup frame',
        }),
      };
      const saveRev2Res = await fetch(
        `${baseUrl}/api/animations/${encodeURIComponent(anim1.animationId)}/revisions`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            parentRevisionId: rev1Snapshot.revisionId,
            operation: 'edit_frames',
            summary: 'Added East strike windup frame',
            directionScheme: rev1Snapshot.directionScheme,
            linkedSpriteSetId: rev1Snapshot.linkedSpriteSetId,
            linkedSpriteRevision: rev1Snapshot.linkedSpriteRevision,
            playbackConfig: rev1Snapshot.playbackConfig,
            sequences: rev2Seqs,
          }),
        },
      );
      expect(saveRev2Res.status).toBe(201);
      const animRev2 = ((await saveRev2Res.json()) as { ok: true; animation: AnimationAssetRecord }).animation;
      expect(animRev2.currentRevision).toBe(2);
      expect(animRev2.revisions[1].sequences.E.frames).toHaveLength(2);

      // Load historical Revision 1 and branch a new Revision 3 without overwriting rev 1 or rev 2!
      const rev3Seqs = {
        ...rev1Snapshot.sequences,
        E: {
          ...rev1Snapshot.sequences.E,
          fpsOverride: 16,
        },
      };
      const saveRev3Res = await fetch(
        `${baseUrl}/api/animations/${encodeURIComponent(anim1.animationId)}/revisions`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            parentRevisionId: rev1Snapshot.revisionId, // branching from rev 1!
            operation: 'branch_from_revision',
            summary: 'Branched faster timing from rev 1',
            directionScheme: rev1Snapshot.directionScheme,
            linkedSpriteSetId: rev1Snapshot.linkedSpriteSetId,
            linkedSpriteRevision: rev1Snapshot.linkedSpriteRevision,
            playbackConfig: { ...rev1Snapshot.playbackConfig, loopMode: 'ping_pong' },
            sequences: rev3Seqs,
          }),
        },
      );
      expect(saveRev3Res.status).toBe(201);
      const animRev3 = ((await saveRev3Res.json()) as { ok: true; animation: AnimationAssetRecord }).animation;
      expect(animRev3.currentRevision).toBe(3);
      expect(animRev3.revisions).toHaveLength(3);
      // Verify rev 1 and rev 2 historical records remained completely unchanged
      expect(animRev3.revisions[0]).toEqual(rev1Snapshot);
      expect(animRev3.revisions[1].sequences.E.frames).toHaveLength(2);
      expect(animRev3.revisions[2].parentRevisionId).toBe(rev1Snapshot.revisionId);
      expect(animRev3.revisions[2].operation).toBe('branch_from_revision');

      // Export encrypted .rpgsave archive and restore into clean workspace
      const exportRes = await fetch(`${baseUrl}/api/library/save/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'm4-stage2-strong-pass' }),
      });
      expect(exportRes.status).toBe(200);
      const archiveBytes = new Uint8Array(await exportRes.arrayBuffer());

      const restoreRoot = makeTempDir('rpg-m4-stage2-restore-');
      const restoreAdapters = createLocalStorageAdapters(
        resolveStorageConfig({
          RPG_EXECUTION_MODE: 'local',
          RPG_STORAGE_BACKEND: 'local_sqlite_fs',
          RPG_LOCAL_SQLITE_PATH: path.join(restoreRoot, 'library.db'),
          RPG_LOCAL_BLOB_DIR: path.join(restoreRoot, 'blobs'),
          RPG_LOCAL_CHECKPOINTS_DIR: path.join(restoreRoot, 'checkpoints'),
        }),
      );
      const saveService = new SaveArchiveService();
      const restored = await saveService.restoreFromEncryptedSave(
        restoreAdapters.coordinator,
        archiveBytes,
        'm4-stage2-strong-pass',
        { checkpointsDir: restoreAdapters.config.local.checkpointsDir },
      );
      expect(restored.ok).toBe(true);

      expect(listCustomAnimationCategoriesFromSettings(restoreAdapters.repository)).toHaveLength(1);
      expect(listAnimationsFromSettings(restoreAdapters.repository)).toHaveLength(1);
      const gotRestored = getAnimationFromSettings(restoreAdapters.repository, anim1.animationId);
      expect(gotRestored.ok).toBe(true);
      if (gotRestored.ok) {
        expect(gotRestored.value.revisions).toHaveLength(3);
        const validationRes = await validateAnimationRevision(
          { repository: restoreAdapters.repository, blobStore: restoreAdapters.blobStore },
          gotRestored.value.revisions[2],
        );
        expect(validationRes.valid).toBe(true);
        expect(validationRes.referenceErrors).toHaveLength(0);

        // Verify dangling reference detection catches removed/unknown asset references
        const brokenRev = structuredClone(gotRestored.value.revisions[1]);
        brokenRev.sequences.E.frames[0].sourceRef = {
          refKind: 'library_asset',
          assetId: 'missing-asset',
          versionId: 'missing-ver',
          rootOriginalVersionId: 'missing-ver',
          sourceBlobSha256: 'e'.repeat(64),
          naturalDimensions: { width: 16, height: 16 },
          sourceRegion: null,
        };
        const brokenVal = await validateAnimationRevision(
          { repository: restoreAdapters.repository, blobStore: restoreAdapters.blobStore },
          brokenRev,
        );
        expect(brokenVal.valid).toBe(false);
        expect(brokenVal.referenceErrors.some((e) => e.code === 'MISSING_ASSET_REF')).toBe(true);
      }

      restoreAdapters.close();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      studioBundle.close();
    }
  });
});
