import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { attachProductionStaticAndSpaFallback, createStudioServerApp } from '../server.ts';
import {
  buildPlaygroundRenderState,
  computePlaygroundCameraTransform,
  evaluateAssetCompatibilityForPlayground,
  evaluateCharacterFootprint,
  inspectCharacterCapabilities,
  resolveDirectionFromMovementVector,
  resolvePlaygroundCharacterFrame,
  stepCharacterMovement,
} from '../src/character-playground/index.ts';
import {
  buildPlaygroundCatalog,
  getOrCreatePlaygroundSessionFromSettings,
  resetPlaygroundSessionInSettings,
  savePlaygroundSessionInSettings,
  verifyPlaygroundSessionDependencies,
} from '../src/character-playground/serverPlayground.ts';
import {
  buildSmallRiversideHomesteadBlueprint,
} from '../src/environment-studio/index.ts';
import {
  getEnvironmentMapFromSettings,
} from '../src/environment-studio/serverMaps.ts';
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

function buildTestRgbaPng(
  width: number,
  height: number,
  rgba = { r: 90, g: 130, b: 220, a: 255 },
): Uint8Array {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const rowBytes = 1 + width * 4;
  const raw = Buffer.alloc(rowBytes * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowBytes;
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 4;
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

function buildStorageConfigForRoot(dataRoot: string) {
  return resolveStorageConfig({
    RPG_EXECUTION_MODE: 'local',
    RPG_STORAGE_BACKEND: 'local_sqlite_fs',
    RPG_LOCAL_SQLITE_PATH: path.join(dataRoot, 'library.db'),
    RPG_LOCAL_BLOB_DIR: path.join(dataRoot, 'blobs'),
    RPG_LOCAL_CHECKPOINTS_DIR: path.join(dataRoot, 'checkpoints'),
  });
}

async function startTempServer(rootDir: string) {
  const studioBundle = createLocalStorageAdapters(buildStorageConfigForRoot(rootDir));
  const app = createStudioServerApp({ studioBundle });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      studioBundle.close();
    },
  };
}

async function createPngAssetViaApi(
  baseUrl: string,
  input: {
    slug: string;
    displayName: string;
    assetKind: string;
    logicalCategory: string;
    width: number;
    height: number;
    r?: number;
  },
) {
  const pngBytes = buildTestRgbaPng(input.width, input.height, {
    r: input.r ?? 80,
    g: 150,
    b: 210,
    a: 255,
  });
  const res = await fetch(`${baseUrl}/api/library/assets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      slug: input.slug,
      displayName: input.displayName,
      assetKind: input.assetKind,
      logicalCategory: input.logicalCategory,
      pngBase64: Buffer.from(pngBytes).toString('base64'),
    }),
  });
  const json = await res.json();
  expect(res.status).toBe(201);
  return json as {
    asset: { assetId: string; slug: string; assetKind: string };
    version: {
      versionId: string;
      semver: string;
      versionRelationships: { sourceBlobSha256: string };
      metrics: { originalSourceDimensions: { width: number; height: number } };
    };
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Character Playground Stage C', () => {
  it('evaluates asset compatibility accurately and rejects non-character kinds with clear reasons', () => {
    for (const kind of [
      'character_body',
      'character_part',
      'monster',
      'npc',
      'composite_assembly',
    ] as const) {
      expect(evaluateAssetCompatibilityForPlayground(kind).compatible).toBe(true);
    }

    for (const kind of ['terrain_tile', 'ui_icon', 'vfx', 'equipment', 'prop'] as const) {
      const res = evaluateAssetCompatibilityForPlayground(kind);
      expect(res.compatible).toBe(false);
      expect(res.reason).toBeTruthy();
    }
  });

  it('classifies Levels 1–4 honestly without fabricating missing animations or directions', async () => {
    const tempDir = makeTempDir('rpg-pg-cap-');
    const srv = await startTempServer(tempDir);
    try {
      const staticHero = await createPngAssetViaApi(srv.baseUrl, {
        slug: 'static-squire',
        displayName: 'Static Squire',
        assetKind: 'character_body',
        logicalCategory: 'character_sprites',
        width: 32,
        height: 48,
      });

      const dirHero = await createPngAssetViaApi(srv.baseUrl, {
        slug: 'ranger-dir',
        displayName: 'Ranger Directional',
        assetKind: 'character_body',
        logicalCategory: 'character_sprites',
        width: 32,
        height: 48,
      });

      // Create 4-dir sprite set with ONLY S and E populated (W and N intentionally missing!)
      const dirSetRes = await fetch(`${srv.baseUrl}/api/directional-sprites`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Ranger 4-Dir Partial',
          schemeKind: '4_dir',
          initialSourceAssetId: dirHero.asset.assetId,
          initialSourceVersionId: dirHero.version.versionId,
          initialAssignDirectionId: 'S',
        }),
      });
      const dirSetJson = await dirSetRes.json();
      expect(dirSetRes.status).toBe(201);
      const spriteSet = dirSetJson.spriteSet;

      // Also assign E (leave W and N missing!)
      const eRefRes = await fetch(`${srv.baseUrl}/api/directional-sprites/resolve-artwork-ref`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assetId: dirHero.asset.assetId,
          versionId: dirHero.version.versionId,
        }),
      });
      const eRefJson = await eRefRes.json();
      const updDirRes = await fetch(
        `${srv.baseUrl}/api/directional-sprites/${encodeURIComponent(spriteSet.spriteSetId)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            operation: 'assign_artwork',
            directions: {
              ...spriteSet.directions,
              E: {
                ...spriteSet.directions.E,
                artworkRef: eRefJson.artworkRef,
              },
            },
          }),
        },
      );
      expect(updDirRes.status).toBe(200);

      // Create an IDLE-only animation on dirHero (NO walk cycle!)
      const idleAnimRes = await fetch(`${srv.baseUrl}/api/animations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Ranger Idle',
          category: 'idle',
          linkedSpriteSetId: spriteSet.spriteSetId,
          seedFramesFromLinkedSprite: true,
          playbackConfig: {
            defaultFps: 5,
            loopMode: 'loop',
            playbackOrder: 'forward',
            defaultSpeedScale: 1,
          },
        }),
      });
      expect(idleAnimRes.status).toBe(201);

      // Create a 1-dir frame-animated slime (Level 2)
      const slime = await createPngAssetViaApi(srv.baseUrl, {
        slug: 'blue-slime',
        displayName: 'Blue Slime',
        assetKind: 'monster',
        logicalCategory: 'monsters',
        width: 24,
        height: 24,
      });
      const slimeFrameRefRes = await fetch(`${srv.baseUrl}/api/animations/resolve-frame-ref`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          refKind: 'library_asset',
          assetId: slime.asset.assetId,
          versionId: slime.version.versionId,
        }),
      });
      const slimeFrameRefJson = await slimeFrameRefRes.json();
      const slimeAnimRes = await fetch(`${srv.baseUrl}/api/animations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Slime Bounce',
          category: 'walk',
          schemeKind: 'none',
          sequences: {
            NONE: {
              directionId: 'NONE',
              orderIndex: 0,
              fpsOverride: null,
              loopModeOverride: null,
              speedScaleOverride: null,
              frames: [
                {
                  frameId: 'f1',
                  orderIndex: 0,
                  sourceRef: slimeFrameRefJson.sourceRef,
                  durationMs: 120,
                  offsetX: 0,
                  offsetY: 0,
                  flipX: false,
                  flipY: false,
                  notes: '',
                },
                {
                  frameId: 'f2',
                  orderIndex: 1,
                  sourceRef: slimeFrameRefJson.sourceRef,
                  durationMs: 180,
                  offsetX: 0,
                  offsetY: -2,
                  flipX: false,
                  flipY: false,
                  notes: '',
                },
              ],
              notes: '',
            },
          },
        }),
      });
      expect(slimeAnimRes.status).toBe(201);

      // Check Playground Catalog
      const catRes = await fetch(`${srv.baseUrl}/api/playground/catalog`);
      const catJson = await catRes.json();
      expect(catRes.status).toBe(200);

      const staticEntry = catJson.characters.find(
        (c: { asset: { assetId: string } }) => c.asset.assetId === staticHero.asset.assetId,
      );
      expect(staticEntry.defaultVersionCapability.capabilityLevel).toBe('level_1_static_sprite');
      expect(staticEntry.defaultVersionCapability.isStaticOnly).toBe(true);
      expect(staticEntry.defaultVersionCapability.supportsAnimationPlayback).toBe(false);

      const slimeEntry = catJson.characters.find(
        (c: { asset: { assetId: string } }) => c.asset.assetId === slime.asset.assetId,
      );
      expect(slimeEntry.defaultVersionCapability.capabilityLevel).toBe('level_2_frame_animation');
      expect(slimeEntry.defaultVersionCapability.availableAnimations).toHaveLength(1);
      expect(
        slimeEntry.defaultVersionCapability.availableAnimations[0].frameDurationsMsByDirection
          .NONE,
      ).toEqual([120, 180]);

      const rangerEntry = catJson.characters.find(
        (c: { asset: { assetId: string } }) => c.asset.assetId === dirHero.asset.assetId,
      );
      expect(rangerEntry.defaultVersionCapability.capabilityLevel).toBe(
        'level_4_complete_animated',
      );
      expect(rangerEntry.defaultVersionCapability.availableDirections).toEqual(['S', 'E']);
      expect(rangerEntry.defaultVersionCapability.missingDirections).toEqual(['W', 'N']);
      expect(rangerEntry.defaultVersionCapability.missingExpectedAnimations).toContain('walk');

      // Non-fabrication check 1: Moving West when West is missing does NOT fabricate West
      const nextDir = resolveDirectionFromMovementVector({
        dx: -1,
        dy: 0,
        availableDirections: ['S', 'E'],
        currentDirectionId: 'S',
      });
      expect(nextDir).toBe('S');

      // Non-fabrication check 2: Walking with only an IDLE animation does NOT play idle frames as walk frames!
      const frameDuringWalk = resolvePlaygroundCharacterFrame({
        staticSource: {
          sourceBlobSha256: dirHero.version.versionRelationships.sourceBlobSha256,
          naturalDimensions: dirHero.version.metrics.originalSourceDimensions,
        },
        directionalSpriteSet: rangerEntry.linkedSpriteSets[0],
        animations: rangerEntry.linkedAnimations,
        selectedAnimationId: rangerEntry.linkedAnimations[0].animationId,
        selectedAnimationRevisionId: null,
        selectedCategory: 'idle',
        facingDirectionId: 'S',
        isMoving: true,
        isPlaying: false,
        elapsedMs: 100,
        manualFrameIndex: 0,
        speedScale: 1,
      });
      expect(frameDuringWalk.mode).toBe('directional_sprite');
      expect(frameDuringWalk.notice).toContain('No walk/run animation record');

      // Frame during stationary idle DOES use real M4 playback engine
      const frameDuringIdle = resolvePlaygroundCharacterFrame({
        staticSource: {
          sourceBlobSha256: dirHero.version.versionRelationships.sourceBlobSha256,
          naturalDimensions: dirHero.version.metrics.originalSourceDimensions,
        },
        directionalSpriteSet: rangerEntry.linkedSpriteSets[0],
        animations: rangerEntry.linkedAnimations,
        selectedAnimationId: rangerEntry.linkedAnimations[0].animationId,
        selectedAnimationRevisionId: null,
        selectedCategory: 'idle',
        facingDirectionId: 'S',
        isMoving: false,
        isPlaying: true,
        elapsedMs: 50,
        manualFrameIndex: 0,
        speedScale: 1,
      });
      expect(frameDuringIdle.mode).toBe('animation_frame');
      expect(frameDuringIdle.animationCategory).toBe('idle');
    } finally {
      await srv.close();
    }
  });

  it('enforces Small Riverside Homestead collision, bridge deck walkability, railings, trees, cottage, elevation ramps, and diagnostic bypass', () => {
    const homestead = buildSmallRiversideHomesteadBlueprint();
    const emptyLookup = {
      terrainSetsByRevisionId: {},
      objectsByRevisionId: {},
      structuresByRevisionId: {},
    };
    const collision = {
      collisionEnabled: true,
      groundAnchorX: 16,
      groundAnchorY: 44,
      spriteScale: 1,
      depthOffsetY: 0,
      footprint: { shape: 'rect' as const, offsetX: -6, offsetY: -4, width: 12, height: 6 },
    };

    // 1. Walkable cottage front path spawn (304, 368)
    const spawnEval = evaluateCharacterFootprint({
      revision: homestead,
      lookup: emptyLookup,
      worldX: 304,
      worldY: 368,
      collision,
    });
    expect(spawnEval.walkable).toBe(true);

    // 2. Blocked river water (col 18, row 5 => x=592, y=176)
    const riverEval = evaluateCharacterFootprint({
      revision: homestead,
      lookup: emptyLookup,
      worldX: 592,
      worldY: 176,
      collision,
    });
    expect(riverEval.walkable).toBe(false);
    expect(riverEval.blockedMode).toBe('water');

    // 3. Walkable wooden bridge deck over river (col 18, row 12 => x=592, y=400)
    const bridgeEval = evaluateCharacterFootprint({
      revision: homestead,
      lookup: emptyLookup,
      worldX: 592,
      worldY: 400,
      collision,
    });
    expect(bridgeEval.walkable).toBe(true);
    expect(bridgeEval.primaryEval.mode).toBe('bridge_deck_walkable');
    expect(bridgeEval.elevationTier).toBe(1);

    // 4. Blocked bridge railings (far railing y=362, near railing y=430)
    const farRailingEval = evaluateCharacterFootprint({
      revision: homestead,
      lookup: emptyLookup,
      worldX: 592,
      worldY: 362,
      collision,
    });
    expect(farRailingEval.walkable).toBe(false);
    expect(farRailingEval.blockedBySource).toContain('part_bridge_far_railing');

    const nearRailingEval = evaluateCharacterFootprint({
      revision: homestead,
      lookup: emptyLookup,
      worldX: 592,
      worldY: 430,
      collision,
    });
    expect(nearRailingEval.walkable).toBe(false);
    expect(nearRailingEval.blockedBySource).toContain('part_bridge_near_railing');

    // 5. Blocked cottage wall (worldX=208..400, worldY=160; wall localY=64..160 => y=260)
    const cottageWallEval = evaluateCharacterFootprint({
      revision: homestead,
      lookup: emptyLookup,
      worldX: 250,
      worldY: 260,
      collision,
    });
    expect(cottageWallEval.walkable).toBe(false);
    expect(cottageWallEval.blockedBySource).toContain('str_homestead_cottage');

    // 6. Tree trunk blocked at (140, 254), canopy surroundings clear at (140, 210)
    const trunkEval = evaluateCharacterFootprint({
      revision: homestead,
      lookup: emptyLookup,
      worldX: 140,
      worldY: 254,
      collision,
    });
    expect(trunkEval.walkable).toBe(false);
    expect(trunkEval.blockedBySource).toBe('object:obj_oak_west');

    const canopySurroundingEval = evaluateCharacterFootprint({
      revision: homestead,
      lookup: emptyLookup,
      worldX: 140,
      worldY: 210,
      collision,
    });
    expect(canopySurroundingEval.walkable).toBe(true);

    // 7. Rock boulder blocked vs flower cluster walkable
    const rockEval = evaluateCharacterFootprint({
      revision: homestead,
      lookup: emptyLookup,
      worldX: 176,
      worldY: 454,
      collision,
    });
    expect(rockEval.walkable).toBe(false);
    expect(rockEval.blockedBySource).toBe('object:obj_rock_meadow');

    const flowerEval = evaluateCharacterFootprint({
      revision: homestead,
      lookup: emptyLookup,
      worldX: 240,
      worldY: 356,
      collision,
    });
    expect(flowerEval.walkable).toBe(true);

    // 8. East riverbank terrace elevation & ramp
    const terraceStep = stepCharacterMovement({
      revision: homestead,
      lookup: emptyLookup,
      movement: {
        worldX: 25 * 32,
        worldY: 9 * 32 + 12,
        elevationTier: 0,
        elevationPx: 0,
        speedPxPerSec: 120,
        testingEnabled: true,
        paused: false,
        facingDirectionId: 'N',
        isMoving: false,
      },
      collision,
      inputVector: { dx: 0, dy: -1 },
      deltaSeconds: 0.1,
      availableDirections: ['N', 'S'],
    });
    expect(terraceStep.movement.elevationTier).toBe(1);
    expect(terraceStep.elevationChanged).toBe(true);

    // 9. Movement stops cleanly at river with collision enabled, passes through when collision disabled
    const blockedStep = stepCharacterMovement({
      revision: homestead,
      lookup: emptyLookup,
      movement: {
        worldX: 558,
        worldY: 176,
        elevationTier: 0,
        elevationPx: 0,
        speedPxPerSec: 200,
        testingEnabled: true,
        paused: false,
        facingDirectionId: 'E',
        isMoving: false,
      },
      collision,
      inputVector: { dx: 1, dy: 0 },
      deltaSeconds: 0.1,
      availableDirections: ['E', 'W'],
    });
    expect(blockedStep.blocked).toBe(true);
    expect(blockedStep.movement.worldX).toBeLessThan(568);

    const bypassStep = stepCharacterMovement({
      revision: homestead,
      lookup: emptyLookup,
      movement: {
        worldX: 558,
        worldY: 176,
        elevationTier: 0,
        elevationPx: 0,
        speedPxPerSec: 200,
        testingEnabled: true,
        paused: false,
        facingDirectionId: 'E',
        isMoving: false,
      },
      collision: { ...collision, collisionEnabled: false },
      inputVector: { dx: 1, dy: 0 },
      deltaSeconds: 0.1,
      availableDirections: ['E', 'W'],
    });
    expect(bypassStep.blocked).toBe(false);
    expect(bypassStep.movement.worldX).toBe(578);
  });

  it('handles 2.5D Y-sorting, canopy/roof fade occlusion, and camera follow/free/bounds clamping', () => {
    const homestead = buildSmallRiversideHomesteadBlueprint();
    const emptyLookup = {
      terrainSetsByRevisionId: {},
      objectsByRevisionId: {},
      structuresByRevisionId: {},
    };
    const collision = {
      collisionEnabled: true,
      groundAnchorX: 16,
      groundAnchorY: 44,
      spriteScale: 1,
      depthOffsetY: 0,
      footprint: { shape: 'rect' as const, offsetX: -6, offsetY: -4, width: 12, height: 6 },
    };

    // Behind west oak trunk (oak groundY=260, actor at y=220) -> canopy fades & actor sorts before oak
    const behindOak = buildPlaygroundRenderState({
      revision: homestead,
      lookup: emptyLookup,
      viewport: null,
      movement: {
        worldX: 140,
        worldY: 220,
        elevationTier: 0,
        elevationPx: 0,
        speedPxPerSec: 120,
        testingEnabled: true,
        paused: false,
        facingDirectionId: 'S',
        isMoving: false,
      },
      collision,
      visualDimensions: { width: 32, height: 48 },
      actorLabel: 'Hero',
    });
    const oakCmdBehind = behindOak.commands.find(
      (c) => c.stableId === 'obj:obj_oak_west',
    )!;
    const actorCmdBehind = behindOak.commands.find((c) => c.kind === 'test_actor')!;
    expect(
      behindOak.commands.indexOf(actorCmdBehind),
    ).toBeLessThan(behindOak.commands.indexOf(oakCmdBehind));
    expect(oakCmdBehind.faded).toBe(true);
    expect(oakCmdBehind.opacity).toBeLessThan(1);

    // In front of west oak trunk (actor groundY=290 > 260) -> actor sorts after oak
    const inFrontOak = buildPlaygroundRenderState({
      revision: homestead,
      lookup: emptyLookup,
      viewport: null,
      movement: {
        worldX: 140,
        worldY: 290,
        elevationTier: 0,
        elevationPx: 0,
        speedPxPerSec: 120,
        testingEnabled: true,
        paused: false,
        facingDirectionId: 'S',
        isMoving: false,
      },
      collision,
      visualDimensions: { width: 32, height: 48 },
      actorLabel: 'Hero',
    });
    const oakIdxFront = inFrontOak.commands.findIndex(
      (c) => c.stableId === 'obj:obj_oak_west',
    );
    const actorIdxFront = inFrontOak.commands.findIndex((c) => c.kind === 'test_actor');
    expect(actorIdxFront).toBeGreaterThan(oakIdxFront);

    // On bridge deck (worldY=400, elevationTier=1) -> after far railing, before near railing!
    const onBridge = buildPlaygroundRenderState({
      revision: homestead,
      lookup: emptyLookup,
      viewport: null,
      movement: {
        worldX: 592,
        worldY: 400,
        elevationTier: 1,
        elevationPx: 16,
        speedPxPerSec: 120,
        testingEnabled: true,
        paused: false,
        facingDirectionId: 'E',
        isMoving: false,
      },
      collision,
      visualDimensions: { width: 32, height: 48 },
      actorLabel: 'Hero',
    });
    const farRailIdx = onBridge.commands.findIndex(
      (c) => c.stableId === 'struct:str_wooden_bridge:part_bridge_far_railing',
    );
    const bridgeActorIdx = onBridge.commands.findIndex((c) => c.kind === 'test_actor');
    const nearRailIdx = onBridge.commands.findIndex(
      (c) => c.stableId === 'struct:str_wooden_bridge:part_bridge_near_railing',
    );
    expect(bridgeActorIdx).toBeGreaterThan(farRailIdx);
    expect(bridgeActorIdx).toBeLessThan(nearRailIdx);

    // Camera follow & map-bounded clamping
    const camClamp = computePlaygroundCameraTransform({
      camera: {
        mode: 'follow',
        zoom: 2,
        freeCenterX: 0,
        freeCenterY: 0,
        smoothFollow: false,
        clampToMapBounds: true,
      },
      characterWorldX: 10,
      characterWorldY: 10,
      characterElevationPx: 0,
      mapWidthPx: 1024,
      mapHeightPx: 768,
      viewportWidth: 800,
      viewportHeight: 540,
    });
    expect(camClamp.centerX).toBeGreaterThanOrEqual(200);
    expect(camClamp.centerY).toBeGreaterThanOrEqual(135);
  });

  it('enforces exact immutable version pinning, isolates Playground sessions from Environment Studio maps, and survives SQLite reopen + RPGSAVE1 round-trip', async () => {
    const tempDir = makeTempDir('rpg-pg-save-');
    const srv = await startTempServer(tempDir);
    let heroAssetId = '';
    let heroV1Id = '';
    let heroV1Sha = '';
    let heroDims = { width: 32, height: 48 };
    let v1ExportBytes = new Uint8Array(0);
    let savedSessionId = 'pg-smoke-session';

    try {
      const hero = await createPngAssetViaApi(srv.baseUrl, {
        slug: 'chronos-knight',
        displayName: 'Chronos Knight',
        assetKind: 'character_body',
        logicalCategory: 'character_sprites',
        width: 32,
        height: 48,
      });
      heroAssetId = hero.asset.assetId;
      heroV1Id = hero.version.versionId;
      heroV1Sha = hero.version.versionRelationships.sourceBlobSha256;
      heroDims = hero.version.metrics.originalSourceDimensions;

      // Also create a v2 derived version on the same asset via pixel-edit to verify v1 remains strictly pinned!
      const editRes = await fetch(
        `${srv.baseUrl}/api/library/assets/${encodeURIComponent(heroAssetId)}/versions/pixel-edit`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            parentVersionId: heroV1Id,
            pngBase64: Buffer.from(
              buildTestRgbaPng(32, 48, { r: 220, g: 50, b: 50, a: 255 }),
            ).toString('base64'),
            notes: 'Knight red cloak variant v2',
          }),
        },
      );
      expect(editRes.status).toBe(201);

      const initSessRes = await fetch(
        `${srv.baseUrl}/api/playground/sessions?sessionId=${encodeURIComponent(savedSessionId)}`,
      );
      const initSessJson = await initSessRes.json();
      expect(initSessRes.status).toBe(200);

      // Verify missing version pinning fails explicitly (never substitutes v2!)
      const badSaveRes = await fetch(
        `${srv.baseUrl}/api/playground/sessions/${encodeURIComponent(savedSessionId)}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...initSessJson.session,
            characterPin: {
              assetId: heroAssetId,
              versionId: 'nonexistent-ver-id',
              semver: '1.0.0',
              assetKind: 'character_body',
              slug: 'chronos-knight',
              displayName: 'Chronos Knight',
              sourceBlobSha256: heroV1Sha,
              naturalDimensions: heroDims,
              selectedDirectionalSpriteSetId: null,
              selectedDirectionalSpriteRevision: null,
              selectedAnimationId: null,
              selectedAnimationRevisionId: null,
            },
          }),
        },
      );
      const badSaveJson = await badSaveRes.json();
      expect(badSaveRes.status).toBe(400);
      expect(badSaveJson.error?.code).toBe('VALIDATION_CONTRACT_ERROR');

      // Create an Environment Studio Homestead map separately to confirm Playground never mutates it
      const envMapRes = await fetch(`${srv.baseUrl}/api/environment/maps`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Env Homestead Master',
          template: 'small_riverside_homestead',
        }),
      });
      const envMapJson = await envMapRes.json();
      expect(envMapRes.status).toBe(201);
      const envMapId = envMapJson.mapProject.mapId;
      const envMapRevId = envMapJson.mapProject.currentRevisionId;

      // Save Playground session pinning exact hero v1 & exact Env Homestead rev 1

      const putRes = await fetch(
        `${srv.baseUrl}/api/playground/sessions/${encodeURIComponent(savedSessionId)}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...initSessJson.session,
            characterPin: {
              assetId: heroAssetId,
              versionId: heroV1Id,
              semver: '1.0.0',
              assetKind: 'character_body',
              slug: 'chronos-knight',
              displayName: 'Chronos Knight',
              sourceBlobSha256: heroV1Sha,
              naturalDimensions: heroDims,
              selectedDirectionalSpriteSetId: null,
              selectedDirectionalSpriteRevision: null,
              selectedAnimationId: null,
              selectedAnimationRevisionId: null,
            },
            mapPin: {
              source: 'saved_map_revision',
              mapId: envMapId,
              revisionId: envMapRevId,
              revisionNumber: 1,
              title: 'Env Homestead Master',
            },
            movement: {
              ...initSessJson.session.movement,
              worldX: 416,
              worldY: 384,
              speedPxPerSec: 180,
            },
          }),
        },
      );
      const putJson = await putRes.json();
      expect(putRes.status).toBe(200);
      expect(putJson.session.characterPin.versionId).toBe(heroV1Id);
      expect(putJson.dependencyReport.valid).toBe(true);

      // Export RPGSAVE1 via HTTP route
      const exportRes = await fetch(`${srv.baseUrl}/api/library/save/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'stage-c-password-123' }),
      });
      expect(exportRes.status).toBe(200);
      v1ExportBytes = new Uint8Array(await exportRes.arrayBuffer());
    } finally {
      await srv.close();
    }

    // Reopen SQLite directly to verify Playground session persisted + Environment map was untouched (still 1 revision!)
    const adapters = createLocalStorageAdapters(buildStorageConfigForRoot(tempDir));
    try {
      const reopenedSession = getOrCreatePlaygroundSessionFromSettings(
        adapters.repository,
        savedSessionId,
      );
      expect(reopenedSession.characterPin?.versionId).toBe(heroV1Id);
      expect(reopenedSession.movement.worldX).toBe(416);
      expect(reopenedSession.movement.speedPxPerSec).toBe(180);

      const depCheck = await verifyPlaygroundSessionDependencies(
        { repository: adapters.repository, blobStore: adapters.blobStore },
        reopenedSession,
      );
      expect(depCheck.valid).toBe(true);

      const mapRes = getEnvironmentMapFromSettings(
        adapters.repository,
        reopenedSession.mapPin.mapId,
      );
      expect(mapRes.ok).toBe(true);
      if (mapRes.ok) {
        expect(mapRes.value.revisions).toHaveLength(1);
      }

      // Reset action restores default Playground state
      const resetSess = resetPlaygroundSessionInSettings(adapters.repository, savedSessionId);
      expect(resetSess.characterPin).toBeNull();
      expect(resetSess.movement.worldX).toBe(304);
    } finally {
      adapters.close();
    }

    // Restore RPGSAVE1 onto a brand-new clean storage root!
    const cleanRoot = makeTempDir('rpg-pg-clean-restore-');
    const restoreSrv = await startTempServer(cleanRoot);
    try {
      const form = new FormData();
      form.append('archive', new Blob([v1ExportBytes]), 'stage-c.rpgsave');
      form.append('password', 'stage-c-password-123');
      form.append('confirmReplace', 'true');
      const restoreRes = await fetch(`${restoreSrv.baseUrl}/api/library/save/restore-upload`, {
        method: 'POST',
        body: form,
      });
      expect(restoreRes.status).toBe(200);

      const sessAfterRestoreRes = await fetch(
        `${restoreSrv.baseUrl}/api/playground/sessions?sessionId=${encodeURIComponent(
          savedSessionId,
        )}`,
      );
      const sessAfterRestoreJson = await sessAfterRestoreRes.json();
      expect(sessAfterRestoreRes.status).toBe(200);
      expect(sessAfterRestoreJson.session.characterPin.versionId).toBe(heroV1Id);
      expect(sessAfterRestoreJson.dependencyReport.valid).toBe(true);
    } finally {
      await restoreSrv.close();
    }
  });

  it('serves production SPA routes (/ , /environment-studio, /character-playground), static assets, and JSON 404 on unknown /api/* routes', async () => {
    const tempDir = makeTempDir('rpg-pg-prod-routes-');
    const mockDist = makeTempDir('rpg-pg-mock-dist-');
    fs.mkdirSync(path.join(mockDist, 'assets'), { recursive: true });
    fs.writeFileSync(
      path.join(mockDist, 'index.html'),
      '<!doctype html><html><body><div id="root">SPA_OK</div></body></html>',
      'utf8',
    );
    fs.writeFileSync(
      path.join(mockDist, 'assets', 'app.js'),
      'console.log("STATIC_ASSET_OK");',
      'utf8',
    );

    const studioBundle = createLocalStorageAdapters(buildStorageConfigForRoot(tempDir));
    const app = createStudioServerApp({ studioBundle });
    attachProductionStaticAndSpaFallback(app, mockDist);

    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      for (const route of ['/', '/environment-studio', '/character-playground']) {
        const res = await fetch(`${baseUrl}${route}`);
        const html = await res.text();
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toContain('text/html');
        expect(html).toContain('SPA_OK');
      }

      const staticRes = await fetch(`${baseUrl}/assets/app.js`);
      const staticJs = await staticRes.text();
      expect(staticRes.status).toBe(200);
      expect(staticJs).toContain('STATIC_ASSET_OK');

      const healthRes = await fetch(`${baseUrl}/api/health`);
      expect(healthRes.status).toBe(200);

      const unknownApiRes = await fetch(`${baseUrl}/api/nonexistent-route`);
      const unknownApiJson = await unknownApiRes.json();
      expect(unknownApiRes.status).toBe(404);
      expect(unknownApiJson.ok).toBe(false);
      expect(unknownApiJson.error?.code).toBe('API_ROUTE_NOT_FOUND');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      studioBundle.close();
    }
  });
});
