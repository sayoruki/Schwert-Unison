import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { createStudioServerApp } from '../server.ts';
import { listAnimationsFromSettings } from '../src/animation-studio/serverAnimations.ts';
import { listDirectionalSpriteSetsFromSettings } from '../src/directional-sprite/serverDirectional.ts';
import {
  type EnvironmentObjectDefRecord,
  type ModularStructureDefRecord,
  type ModularStructurePart,
  type TerrainTileSetRecord,
} from '../src/environment-studio/index.ts';
import {
  getEnvironmentObjectFromSettings,
  getModularStructureFromSettings,
  getTerrainSetFromSettings,
  listEnvironmentObjectsFromSettings,
  listModularStructuresFromSettings,
  listTerrainSetsFromSettings,
  validateModularStructureRevision,
  validateTerrainTileSetRevision,
  verifyPinnedEnvironmentDefinition,
} from '../src/environment-studio/serverEnvironment.ts';
import {
  DEFAULT_LOGICAL_TILE_SIZE,
  SPATIAL_COORDINATE_CONVENTION_ID,
  type SpatialSortInput,
  computeOverlapFadeOpacity,
  computeSpatialSortKey,
  sortSpatialRenderables,
  validateCollisionShape,
  validateDepthAnchor,
  validateElevationMetadata,
  validateGroundAnchor,
  validateSpatialObjectMetadata,
} from '../src/spatial/index.ts';
import {
  SaveArchiveService,
  createLocalStorageAdapters,
  resolveStorageConfig,
} from '../src/storage/index.ts';
import { resolveContentAddressedPath } from '../src/storage/sha256.ts';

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

describe('Environment Stage A — Shared Spatial Contracts & Deterministic 2.5D Sorting', () => {
  it('validates collision shapes, ground/depth anchors, elevation metadata, and tall-object warnings', () => {
    expect(SPATIAL_COORDINATE_CONVENTION_ID).toBe('world_ground_xy_y_down_z_up');
    expect(DEFAULT_LOGICAL_TILE_SIZE).toEqual({ width: 32, height: 32 });

    expect(validateCollisionShape({ shape: 'none' }).valid).toBe(true);
    expect(
      validateCollisionShape({
        shape: 'rect',
        offsetX: -12,
        offsetY: -8,
        width: 24,
        height: 12,
      }).valid,
    ).toBe(true);
    expect(
      validateCollisionShape({
        shape: 'circle',
        offsetX: 0,
        offsetY: -4,
        radius: 10,
      }).valid,
    ).toBe(true);

    // Invalid non-positive dimensions / NaN
    expect(
      validateCollisionShape({ shape: 'rect', offsetX: 0, offsetY: 0, width: 0, height: 12 }).valid,
    ).toBe(false);
    expect(
      validateCollisionShape({ shape: 'circle', offsetX: 0, offsetY: 0, radius: -5 }).valid,
    ).toBe(false);
    expect(
      validateCollisionShape({
        shape: 'rect',
        offsetX: Number.NaN,
        offsetY: 0,
        width: 10,
        height: 10,
      }).valid,
    ).toBe(false);

    // Ground & depth & elevation validation
    expect(
      validateGroundAnchor({ x: 32, y: 90, normalizedX: 0.5, normalizedY: 0.94, note: 'trunk' })
        .valid,
    ).toBe(true);
    expect(validateGroundAnchor({ x: Number.POSITIVE_INFINITY, y: 10 }).valid).toBe(false);
    expect(validateDepthAnchor({ offsetY: -6, depthBias: 1, tieBreaker: 0 }).valid).toBe(true);
    expect(
      validateElevationMetadata({
        elevationTier: 1,
        elevationPx: 16,
        walkableSurfaceElevationPx: 16,
        blocksUnderneath: false,
      }).valid,
    ).toBe(true);

    // Tall tree with trunk-only footprint passes cleanly with no tall-collision warning
    const trunkOk = validateSpatialObjectMetadata({
      groundAnchor: { x: 32, y: 92, normalizedX: 0.5, normalizedY: 0.95, note: 'Tree base' },
      depthAnchor: { offsetY: 0, depthBias: 0, tieBreaker: 0 },
      collisionShape: { shape: 'circle', offsetX: 0, offsetY: -4, radius: 10 },
      elevation: {
        elevationTier: 0,
        elevationPx: 0,
        walkableSurfaceElevationPx: null,
        blocksUnderneath: false,
      },
      renderBand: 'y_sorted_actors',
      overlapBehavior: { fadeOnActorOverlap: true, fadedOpacity: 0.35, overlapZoneRect: null },
      visualDimensions: { width: 64, height: 96 },
      visualHeight: 96,
    });
    expect(trunkOk.valid).toBe(true);
    expect(trunkOk.warnings).toHaveLength(0);

    // Tall tree whose collision box covers full height emits COLLISION_COVERS_FULL_TALL_SPRITE warning
    const fullBoxWarn = validateSpatialObjectMetadata({
      groundAnchor: { x: 32, y: 92, normalizedX: 0.5, normalizedY: 0.95, note: '' },
      collisionShape: { shape: 'rect', offsetX: -32, offsetY: -96, width: 64, height: 96 },
      elevation: {
        elevationTier: 0,
        elevationPx: 0,
        walkableSurfaceElevationPx: null,
        blocksUnderneath: false,
      },
      renderBand: 'y_sorted_actors',
      visualDimensions: { width: 64, height: 96 },
      visualHeight: 96,
    });
    expect(fullBoxWarn.valid).toBe(true);
    expect(fullBoxWarn.warnings.some((w) => w.code === 'COLLISION_COVERS_FULL_TALL_SPRITE')).toBe(
      true,
    );
  });

  it('produces deterministic 2.5D ordering across river, bridge, actor, modular house, and equal-Y ties', () => {
    // 1. River + Bridge + Actor crossing bridge + South Railing
    const riverScene: SpatialSortInput[] = [
      {
        stableId: 'bridge_south_rail',
        renderBand: 'y_sorted_actors',
        elevationTier: 1,
        worldGroundX: 100,
        worldGroundY: 224,
        depthOffsetY: 0,
        depthBias: 1,
        tieBreaker: 0,
      },
      {
        stableId: 'actor_on_bridge',
        renderBand: 'y_sorted_actors',
        elevationTier: 1,
        worldGroundX: 100,
        worldGroundY: 205,
        depthOffsetY: 0,
        depthBias: 0,
        tieBreaker: 0,
      },
      {
        stableId: 'river_water_tile',
        renderBand: 'ground_base',
        elevationTier: 0,
        worldGroundX: 100,
        worldGroundY: 210,
        depthOffsetY: 0,
        depthBias: 0,
        tieBreaker: 0,
      },
      {
        stableId: 'bridge_deck',
        renderBand: 'ground_overlay',
        elevationTier: 1,
        worldGroundX: 100,
        worldGroundY: 208,
        depthOffsetY: 0,
        depthBias: 0,
        tieBreaker: 0,
      },
    ];
    expect(sortSpatialRenderables(riverScene, (i) => i).map((i) => i.stableId)).toEqual([
      'river_water_tile',
      'bridge_deck',
      'actor_on_bridge',
      'bridge_south_rail',
    ]);

    // 2. Modular house parts at identical worldGroundY (foundation < wall < door < roof) + actor behind roof
    const houseScene: SpatialSortInput[] = [
      {
        stableId: 'house_roof',
        renderBand: 'overhead_canopy',
        elevationTier: 0,
        worldGroundX: 300,
        worldGroundY: 300,
        depthOffsetY: 0,
        depthBias: 0,
        tieBreaker: 0,
      },
      {
        stableId: 'house_door',
        renderBand: 'y_sorted_actors',
        elevationTier: 0,
        worldGroundX: 300,
        worldGroundY: 300,
        depthOffsetY: 0,
        depthBias: 2,
        tieBreaker: 0,
      },
      {
        stableId: 'house_wall',
        renderBand: 'y_sorted_actors',
        elevationTier: 0,
        worldGroundX: 300,
        worldGroundY: 300,
        depthOffsetY: 0,
        depthBias: 1,
        tieBreaker: 0,
      },
      {
        stableId: 'house_foundation',
        renderBand: 'ground_overlay',
        elevationTier: 0,
        worldGroundX: 300,
        worldGroundY: 300,
        depthOffsetY: -16,
        depthBias: 0,
        tieBreaker: 0,
      },
      {
        stableId: 'actor_north_of_wall',
        renderBand: 'y_sorted_actors',
        elevationTier: 0,
        worldGroundX: 300,
        worldGroundY: 280,
        depthOffsetY: 0,
        depthBias: 0,
        tieBreaker: 0,
      },
    ];
    expect(sortSpatialRenderables(houseScene, (i) => i).map((i) => i.stableId)).toEqual([
      'house_foundation',
      'actor_north_of_wall',
      'house_wall',
      'house_door',
      'house_roof',
    ]);

    // 3. Equal-Y tie breaking uses depthBias -> tieBreaker -> worldGroundX -> stableId deterministically
    const tiedA = computeSpatialSortKey({
      stableId: 'prop_b',
      renderBand: 'y_sorted_actors',
      elevationTier: 0,
      worldGroundX: 50,
      worldGroundY: 120,
      depthOffsetY: 0,
      depthBias: 0,
      tieBreaker: 0,
    });
    const tiedB = computeSpatialSortKey({
      stableId: 'prop_a',
      renderBand: 'y_sorted_actors',
      elevationTier: 0,
      worldGroundX: 50,
      worldGroundY: 120,
      depthOffsetY: 0,
      depthBias: 0,
      tieBreaker: 0,
    });
    expect(tiedA.effectiveDepthY).toBe(tiedB.effectiveDepthY);
    expect(sortSpatialRenderables([tiedA, tiedB].map((k) => ({
      stableId: k.stableId,
      renderBand: 'y_sorted_actors' as const,
      elevationTier: 0,
      worldGroundX: 50,
      worldGroundY: 120,
      depthOffsetY: 0,
      depthBias: 0,
      tieBreaker: 0,
    })), (i) => i).map((x) => x.stableId)).toEqual(['prop_a', 'prop_b']);

    // 4. Roof / tree canopy overlap fade helper
    const fadeInside = computeOverlapFadeOpacity({
      behavior: {
        fadeOnActorOverlap: true,
        fadedOpacity: 0.35,
        overlapZoneRect: { offsetX: -32, offsetY: -64, width: 64, height: 64 },
      },
      entityGroundOrigin: { x: 100, y: 200 },
      actorGroundPoint: { x: 100, y: 170 },
    });
    expect(fadeInside).toEqual({ faded: true, opacity: 0.35 });

    const fadeOutside = computeOverlapFadeOpacity({
      behavior: {
        fadeOnActorOverlap: true,
        fadedOpacity: 0.35,
        overlapZoneRect: { offsetX: -32, offsetY: -64, width: 64, height: 64 },
      },
      entityGroundOrigin: { x: 100, y: 200 },
      actorGroundPoint: { x: 100, y: 220 },
    });
    expect(fadeOutside).toEqual({ faded: false, opacity: 1 });
  });
});

describe('Environment Stage A — Terrain Sets, Objects, Modular Structures, Validation & RPGSAVE1', () => {
  it('manages immutable revisions, exact Library version pinning, corruption/bounds rejection, SQLite persistence, and RPGSAVE1 round-trip with M4 data preserved', async () => {
    const dataRoot = makeTempDir('rpg-env-stage-a-data-');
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

    const uploadAsset = async (
      slug: string,
      w: number,
      h: number,
      color: { r: number; g: number; b: number },
      assetKind: 'terrain_tile' | 'prop' | 'character_body' = 'terrain_tile',
      logicalCategory = 'terrain_and_tiles',
    ) => {
      const png = buildCustomRgbaPng(w, h, () => ({ ...color, a: 255 }));
      const res = await fetch(`${baseUrl}/api/library/assets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug,
          assetKind,
          logicalCategory,
          pngBase64: Buffer.from(png).toString('base64'),
          tags: ['env-stage-a-test'],
        }),
      });
      expect(res.status).toBe(201);
      return (await res.json()) as {
        ok: true;
        asset: { assetId: string; slug: string };
        version: {
          versionId: string;
          semver: string;
          versionRelationships: { sourceBlobSha256: string; rootOriginalVersionId: string };
        };
      };
    };

    try {
      // Seed original Library PNG assets
      const terrainSheet = await uploadAsset('meadow-tilesheet', 64, 64, { r: 72, g: 164, b: 84 });
      const oakTreeSheet = await uploadAsset('oak-tree-tall', 64, 96, { r: 44, g: 120, b: 60 });
      const houseFoundation = await uploadAsset('house-foundation', 96, 32, { r: 130, g: 125, b: 120 });
      const houseWall = await uploadAsset('house-wall', 96, 48, { r: 215, g: 198, b: 165 });
      const houseDoor = await uploadAsset('house-door', 32, 36, { r: 125, g: 78, b: 42 });
      const houseRoof = await uploadAsset('house-roof', 104, 52, { r: 175, g: 72, b: 60 });
      const bridgeDeck = await uploadAsset('bridge-deck', 64, 32, { r: 148, g: 102, b: 56 });
      const bridgeRail = await uploadAsset('bridge-rail', 64, 16, { r: 110, g: 74, b: 40 });
      const heroSprite = await uploadAsset('hero-south', 32, 48, { r: 220, g: 180, b: 90 });

      // Seed M4 Stage 1 DirectionalSpriteSet + M4 Stage 2 Animation alongside Stage A
      const dirRes = await fetch(`${baseUrl}/api/directional-sprites`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Hero 4-Dir',
          subjectKind: 'character',
          schemeKind: '4_dir',
          initialSourceAssetId: heroSprite.asset.assetId,
          initialAssignDirectionId: 'S',
        }),
      });
      expect(dirRes.status).toBe(201);
      const dirCreated = (await dirRes.json()) as { spriteSet: { spriteSetId: string } };

      const animRes = await fetch(`${baseUrl}/api/animations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Hero Idle',
          subjectKind: 'character',
          category: 'idle',
          linkedSpriteSetId: dirCreated.spriteSet.spriteSetId,
          seedFramesFromLinkedSprite: true,
        }),
      });
      expect(animRes.status).toBe(201);

      // 1. Exact version resolution checks (accept existing, reject nonexistent versionId)
      const validResolve = await fetch(`${baseUrl}/api/environment/resolve-asset-ref`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assetId: terrainSheet.asset.assetId,
          versionId: terrainSheet.version.versionId,
          sourceRegion: { x: 0, y: 0, width: 32, height: 32 },
        }),
      });
      expect(validResolve.status).toBe(200);

      const missingVerResolve = await fetch(`${baseUrl}/api/environment/resolve-asset-ref`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assetId: terrainSheet.asset.assetId,
          versionId: 'ver-does-not-exist',
        }),
      });
      expect(missingVerResolve.status).toBe(404);

      const outOfBoundsResolve = await fetch(`${baseUrl}/api/environment/resolve-asset-ref`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assetId: terrainSheet.asset.assetId,
          versionId: terrainSheet.version.versionId,
          sourceRegion: { x: 48, y: 0, width: 32, height: 32 },
        }),
      });
      expect(outOfBoundsResolve.status).toBe(400);

      // 2. TerrainTileSet CRUD, duplicate tileId & out-of-bounds rejection, immutable revisions + branching
      const badTerrainRes = await fetch(`${baseUrl}/api/environment/terrain-sets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Bad Out of Bounds Set',
          sourceAssetId: terrainSheet.asset.assetId,
          tiles: [
            {
              tileId: 'oob_tile',
              label: 'Out of Bounds',
              category: 'grass',
              surfaceClassification: 'walkable',
              walkable: true,
              movementCost: 1,
              sourceRegion: { x: 40, y: 40, width: 32, height: 32 },
            },
          ],
        }),
      });
      expect(badTerrainRes.status).toBe(400);

      const dupTileTerrainRes = await fetch(`${baseUrl}/api/environment/terrain-sets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Duplicate Tile ID Set',
          sourceAssetId: terrainSheet.asset.assetId,
          tiles: [
            {
              tileId: 'dup',
              label: 'First',
              category: 'grass',
              surfaceClassification: 'walkable',
              walkable: true,
              movementCost: 1,
              sourceRegion: { x: 0, y: 0, width: 32, height: 32 },
            },
            {
              tileId: 'dup',
              label: 'Second',
              category: 'dirt',
              surfaceClassification: 'walkable',
              walkable: true,
              movementCost: 1,
              sourceRegion: { x: 32, y: 0, width: 32, height: 32 },
            },
          ],
        }),
      });
      expect(dupTileTerrainRes.status).toBe(400);

      const createTerrainRes = await fetch(`${baseUrl}/api/environment/terrain-sets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Meadow Ground Tiles',
          slug: 'meadow-ground-tiles',
          tileWidth: 32,
          tileHeight: 32,
          sourceAssetId: terrainSheet.asset.assetId,
          sourceVersionId: terrainSheet.version.versionId,
          tiles: [
            {
              tileId: 'meadow_grass',
              label: 'Meadow Grass',
              category: 'grass',
              surfaceClassification: 'walkable',
              walkable: true,
              movementCost: 1,
              sourceRegion: { x: 0, y: 0, width: 32, height: 32 },
              elevation: {
                elevationTier: 0,
                elevationPx: 0,
                walkableSurfaceElevationPx: 0,
                blocksUnderneath: false,
              },
              renderBand: 'ground_base',
              notes: '',
            },
            {
              tileId: 'river_water',
              label: 'River Water',
              category: 'water',
              surfaceClassification: 'water',
              walkable: false,
              movementCost: 4,
              sourceRegion: { x: 32, y: 0, width: 32, height: 32 },
              elevation: {
                elevationTier: 0,
                elevationPx: 0,
                walkableSurfaceElevationPx: null,
                blocksUnderneath: false,
              },
              renderBand: 'ground_base',
              notes: '',
            },
          ],
        }),
      });
      expect(createTerrainRes.status).toBe(201);
      const terrainRev1Record = (
        (await createTerrainRes.json()) as { ok: true; terrainSet: TerrainTileSetRecord }
      ).terrainSet;
      const terrainRev1Snapshot = structuredClone(terrainRev1Record.revisions[0]);

      // Unique slug enforcement
      const dupSlugRes = await fetch(`${baseUrl}/api/environment/terrain-sets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Meadow Ground Tiles Duplicate',
          slug: 'meadow-ground-tiles',
          sourceAssetId: terrainSheet.asset.assetId,
        }),
      });
      expect(dupSlugRes.status).toBe(409);

      // Save Terrain Rev 2 adding cobble path tile
      const saveTerrainRev2Res = await fetch(
        `${baseUrl}/api/environment/terrain-sets/${encodeURIComponent(terrainRev1Record.terrainSetId)}/revisions`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            parentRevisionId: terrainRev1Snapshot.revisionId,
            operation: 'update',
            summary: 'Added cobblestone path tile',
            tiles: [
              ...terrainRev1Snapshot.tiles,
              {
                tileId: 'cobble_path',
                label: 'Cobble Path',
                category: 'cobblestone',
                surfaceClassification: 'walkable',
                walkable: true,
                movementCost: 0.9,
                sourceRegion: { x: 0, y: 32, width: 32, height: 32 },
                elevation: {
                  elevationTier: 0,
                  elevationPx: 0,
                  walkableSurfaceElevationPx: 0,
                  blocksUnderneath: false,
                },
                renderBand: 'ground_overlay',
                notes: '',
              },
            ],
          }),
        },
      );
      expect(saveTerrainRev2Res.status).toBe(201);
      const terrainRev2Record = (
        (await saveTerrainRev2Res.json()) as { ok: true; terrainSet: TerrainTileSetRecord }
      ).terrainSet;
      expect(terrainRev2Record.currentRevision).toBe(2);

      // Branch Rev 3 from historical Rev 1
      const branchTerrainRev3Res = await fetch(
        `${baseUrl}/api/environment/terrain-sets/${encodeURIComponent(terrainRev1Record.terrainSetId)}/revisions`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            parentRevisionId: terrainRev1Snapshot.revisionId,
            operation: 'branch_from_revision',
            summary: 'Branched cliff variant from rev 1',
            tileWidth: 16,
            tileHeight: 16,
            tiles: terrainRev1Snapshot.tiles,
          }),
        },
      );
      expect(branchTerrainRev3Res.status).toBe(201);
      const terrainRev3Record = (
        (await branchTerrainRev3Res.json()) as { ok: true; terrainSet: TerrainTileSetRecord }
      ).terrainSet;
      expect(terrainRev3Record.currentRevision).toBe(3);
      expect(terrainRev3Record.revisions).toHaveLength(3);
      // Historical Rev 1 & Rev 2 untouched!
      expect(terrainRev3Record.revisions[0]).toEqual(terrainRev1Snapshot);
      expect(terrainRev3Record.revisions[1].tiles).toHaveLength(3);
      expect(terrainRev3Record.revisions[2].parentRevisionId).toBe(terrainRev1Snapshot.revisionId);

      // 3. EnvironmentObjectDef CRUD & Immutable Revisions
      const createObjRes = await fetch(`${baseUrl}/api/environment/objects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Meadow Oak Tree',
          slug: 'meadow-oak-tree',
          category: 'tree',
          sourceAssetId: oakTreeSheet.asset.assetId,
          sourceVersionId: oakTreeSheet.version.versionId,
          groundAnchor: { x: 32, y: 92, normalizedX: 0.5, normalizedY: 0.96, note: 'Trunk base' },
          depthAnchor: { offsetY: 0, depthBias: 0, tieBreaker: 0 },
          visualHeight: 96,
          defaultScale: 1,
          orientation: 'none',
          collisionShape: { shape: 'circle', offsetX: 0, offsetY: -4, radius: 10 },
          renderBand: 'y_sorted_actors',
          elevation: {
            elevationTier: 0,
            elevationPx: 0,
            walkableSurfaceElevationPx: null,
            blocksUnderneath: false,
          },
          overlapBehavior: {
            fadeOnActorOverlap: true,
            fadedOpacity: 0.35,
            overlapZoneRect: { offsetX: -28, offsetY: -88, width: 56, height: 64 },
          },
        }),
      });
      expect(createObjRes.status).toBe(201);
      const objRev1 = ((await createObjRes.json()) as { ok: true; objectDef: EnvironmentObjectDefRecord })
        .objectDef;
      const objRev1Snapshot = structuredClone(objRev1.revisions[0]);

      const saveObjRev2Res = await fetch(
        `${baseUrl}/api/environment/objects/${encodeURIComponent(objRev1.objectDefId)}/revisions`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            parentRevisionId: objRev1Snapshot.revisionId,
            operation: 'update',
            summary: 'Tightened trunk collision radius to 8px',
            collisionShape: { shape: 'circle', offsetX: 0, offsetY: -3, radius: 8 },
          }),
        },
      );
      expect(saveObjRev2Res.status).toBe(201);
      const objRev2 = (
        (await saveObjRev2Res.json()) as { ok: true; objectDef: EnvironmentObjectDefRecord }
      ).objectDef;
      expect(objRev2.currentRevision).toBe(2);
      expect(objRev2.revisions[0]).toEqual(objRev1Snapshot);

      // 4. ModularStructureDef CRUD (House & Bridge), independent parts, validation & immutable revisions
      const buildPart = async (
        partId: string,
        label: string,
        role: ModularStructurePart['role'],
        asset: { asset: { assetId: string }; version: { versionId: string } },
        opts: Partial<ModularStructurePart>,
      ): Promise<ModularStructurePart> => {
        const res = await fetch(`${baseUrl}/api/environment/resolve-asset-ref`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ assetId: asset.asset.assetId, versionId: asset.version.versionId }),
        });
        expect(res.status).toBe(200);
        const ref = ((await res.json()) as { ok: true; assetRef: ModularStructurePart['sourceAsset'] })
          .assetRef;
        return {
          partId,
          label,
          role,
          customRoleLabel: null,
          sourceAsset: ref,
          localX: 0,
          localY: 0,
          localDepthOffset: 0,
          renderBand: 'y_sorted_actors',
          elevationTierOffset: 0,
          collisionOverride: null,
          overlapBehavior: null,
          visibleByDefault: true,
          provenance: {
            authorId: 'test-author',
            recordedAt: new Date().toISOString(),
            assetId: ref.assetId,
            versionId: ref.versionId,
            sourceBlobSha256: ref.sourceBlobSha256,
            notes: '',
          },
          notes: '',
          ...opts,
        };
      };

      const houseParts: ModularStructurePart[] = [
        await buildPart('foundation', 'Stone Foundation', 'foundation', houseFoundation, {
          localX: 0,
          localY: 40,
          localDepthOffset: -16,
          renderBand: 'ground_overlay',
        }),
        await buildPart('wall', 'Timber Wall', 'wall', houseWall, {
          localX: 0,
          localY: 16,
          localDepthOffset: 0,
          renderBand: 'y_sorted_actors',
          collisionOverride: { shape: 'rect', offsetX: 0, offsetY: 16, width: 96, height: 32 },
        }),
        await buildPart('door', 'Wooden Door', 'door', houseDoor, {
          localX: 32,
          localY: 28,
          localDepthOffset: 2,
          renderBand: 'y_sorted_actors',
        }),
        await buildPart('roof', 'Shingle Roof', 'roof', houseRoof, {
          localX: -4,
          localY: -24,
          localDepthOffset: 0,
          renderBand: 'overhead_canopy',
          overlapBehavior: { fadeOnActorOverlap: true, fadedOpacity: 0.35, overlapZoneRect: null },
        }),
      ];

      const createHouseRes = await fetch(`${baseUrl}/api/environment/structures`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Riverside Cottage',
          slug: 'riverside-cottage',
          category: 'house',
          footprintWidth: 96,
          footprintHeight: 80,
          parts: houseParts,
          entranceSockets: [
            {
              socketId: 'front_door',
              label: 'Front Doorway',
              localX: 32,
              localY: 64,
              facingDirection: 'S',
              width: 32,
              height: 24,
              notes: '',
            },
          ],
        }),
      });
      expect(createHouseRes.status).toBe(201);
      const houseRev1 = (
        (await createHouseRes.json()) as { ok: true; structureDef: ModularStructureDefRecord }
      ).structureDef;

      // Save House Rev 2 updating roof overlap opacity
      const saveHouseRev2Res = await fetch(
        `${baseUrl}/api/environment/structures/${encodeURIComponent(houseRev1.structureDefId)}/revisions`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            parentRevisionId: houseRev1.currentRevisionId,
            operation: 'update',
            summary: 'Adjusted roof fade opacity to 0.3',
            parts: houseRev1.revisions[0].parts.map((p) =>
              p.partId === 'roof'
                ? {
                    ...p,
                    overlapBehavior: {
                      fadeOnActorOverlap: true,
                      fadedOpacity: 0.3,
                      overlapZoneRect: null,
                    },
                  }
                : p,
            ),
          }),
        },
      );
      expect(saveHouseRev2Res.status).toBe(201);
      const houseRev2 = (
        (await saveHouseRev2Res.json()) as { ok: true; structureDef: ModularStructureDefRecord }
      ).structureDef;
      expect(houseRev2.currentRevision).toBe(2);
      expect(houseRev2.revisions[0].parts).toHaveLength(4);

      // Create Bridge modular structure (deck tier offset + railing)
      const bridgeParts: ModularStructurePart[] = [
        await buildPart('deck', 'Plank Deck', 'deck', bridgeDeck, {
          localX: 0,
          localY: 0,
          localDepthOffset: 0,
          renderBand: 'ground_overlay',
          elevationTierOffset: 1,
        }),
        await buildPart('south_rail', 'South Railing', 'railing', bridgeRail, {
          localX: 0,
          localY: 20,
          localDepthOffset: 12,
          renderBand: 'y_sorted_actors',
          elevationTierOffset: 1,
        }),
      ];
      const createBridgeRes = await fetch(`${baseUrl}/api/environment/structures`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'River Wooden Bridge',
          slug: 'river-wooden-bridge',
          category: 'bridge',
          footprintWidth: 64,
          footprintHeight: 32,
          elevation: {
            elevationTier: 1,
            elevationPx: 16,
            walkableSurfaceElevationPx: 16,
            blocksUnderneath: false,
          },
          parts: bridgeParts,
        }),
      });
      expect(createBridgeRes.status).toBe(201);

      // Reject duplicate partId & duplicate socketId
      const dupPartRes = await fetch(`${baseUrl}/api/environment/structures`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Broken Duplicate Part Structure',
          parts: [houseParts[0], houseParts[0]],
        }),
      });
      expect(dupPartRes.status).toBe(400);

      const dupSocketRes = await fetch(`${baseUrl}/api/environment/structures`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Broken Duplicate Socket Structure',
          entranceSockets: [
            { socketId: 'door', label: 'A', localX: 0, localY: 0 },
            { socketId: 'door', label: 'B', localX: 10, localY: 0 },
          ],
        }),
      });
      expect(dupSocketRes.status).toBe(400);

      // 5. Verify blob corruption detection catches tampered source blob on disk
      const badRevCheck = await validateTerrainTileSetRevision(
        { repository: studioBundle.repository, blobStore: studioBundle.blobStore },
        {
          ...terrainRev1Snapshot,
          sourceAsset: {
            ...terrainRev1Snapshot.sourceAsset,
            versionId: 'ver-corrupt-test',
          },
        },
      );
      expect(badRevCheck.valid).toBe(false);
      expect(badRevCheck.errors.some((e) => e.code === 'MISSING_ASSET_VERSION')).toBe(true);

      const badPartStructure = structuredClone(houseRev1.revisions[0]);
      badPartStructure.parts[0].provenance.sourceBlobSha256 = 'f'.repeat(64);
      const badPartCheck = await validateModularStructureRevision(
        { repository: studioBundle.repository, blobStore: studioBundle.blobStore },
        badPartStructure,
      );
      expect(badPartCheck.valid).toBe(false);
      expect(badPartCheck.errors.some((e) => e.code === 'PART_PROVENANCE_MISMATCH')).toBe(true);

      // 6. Export encrypted .rpgsave archive and restore into clean storage root
      const exportRes = await fetch(`${baseUrl}/api/library/save/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'env-stage-a-strong-pass' }),
      });
      expect(exportRes.status).toBe(200);
      const archiveBytes = new Uint8Array(await exportRes.arrayBuffer());

      const restoreRoot = makeTempDir('rpg-env-stage-a-restore-');
      const restoreConfig = resolveStorageConfig({
        RPG_EXECUTION_MODE: 'local',
        RPG_STORAGE_BACKEND: 'local_sqlite_fs',
        RPG_LOCAL_SQLITE_PATH: path.join(restoreRoot, 'library.db'),
        RPG_LOCAL_BLOB_DIR: path.join(restoreRoot, 'blobs'),
        RPG_LOCAL_CHECKPOINTS_DIR: path.join(restoreRoot, 'checkpoints'),
      });
      const restoreAdapters = createLocalStorageAdapters(restoreConfig);
      const saveService = new SaveArchiveService();
      const restored = await saveService.restoreFromEncryptedSave(
        restoreAdapters.coordinator,
        archiveBytes,
        'env-stage-a-strong-pass',
        { checkpointsDir: restoreAdapters.config.local.checkpointsDir },
      );
      expect(restored.ok).toBe(true);
      if (restored.ok) {
        expect(restored.value.consistency.healthy).toBe(true);
      }

      // Reopen SQLite adapters fresh from disk to prove cold persistence across restarts
      restoreAdapters.close();
      const reopenedAdapters = createLocalStorageAdapters(restoreConfig);

      // Verify Stage A records & all historical revisions survived
      expect(listTerrainSetsFromSettings(reopenedAdapters.repository)).toHaveLength(1);
      expect(listEnvironmentObjectsFromSettings(reopenedAdapters.repository)).toHaveLength(1);
      expect(listModularStructuresFromSettings(reopenedAdapters.repository)).toHaveLength(2);

      // Verify M4 data survived alongside Stage A
      expect(listDirectionalSpriteSetsFromSettings(reopenedAdapters.repository)).toHaveLength(1);
      expect(listAnimationsFromSettings(reopenedAdapters.repository)).toHaveLength(1);

      const restoredTerrain = getTerrainSetFromSettings(
        reopenedAdapters.repository,
        terrainRev1Record.terrainSetId,
      );
      expect(restoredTerrain.ok).toBe(true);
      if (restoredTerrain.ok) {
        expect(restoredTerrain.value.revisions).toHaveLength(3);
      }
      const restoredObj = getEnvironmentObjectFromSettings(
        reopenedAdapters.repository,
        objRev1.objectDefId,
      );
      expect(restoredObj.ok).toBe(true);
      if (restoredObj.ok) {
        expect(restoredObj.value.revisions).toHaveLength(2);
      }
      const restoredHouse = getModularStructureFromSettings(
        reopenedAdapters.repository,
        houseRev1.structureDefId,
      );
      expect(restoredHouse.ok).toBe(true);
      if (restoredHouse.ok) {
        expect(restoredHouse.value.revisions).toHaveLength(2);
      }

      // Verify Stage B dependency pinning helper against historical Rev 1 of each type
      const terrainPinCheck = await verifyPinnedEnvironmentDefinition(
        { repository: reopenedAdapters.repository, blobStore: reopenedAdapters.blobStore },
        {
          definitionKind: 'terrain_set',
          definitionId: terrainRev1Record.terrainSetId,
          revisionId: terrainRev1Snapshot.revisionId,
          revisionNumber: 1,
          referencedAssets: terrainRev1Snapshot.referencedAssets,
        },
      );
      expect(terrainPinCheck.valid).toBe(true);

      const objPinCheck = await verifyPinnedEnvironmentDefinition(
        { repository: reopenedAdapters.repository, blobStore: reopenedAdapters.blobStore },
        {
          definitionKind: 'environment_object',
          definitionId: objRev1.objectDefId,
          revisionId: objRev1Snapshot.revisionId,
          revisionNumber: 1,
          referencedAssets: objRev1Snapshot.referencedAssets,
        },
      );
      expect(objPinCheck.valid).toBe(true);

      const housePinCheck = await verifyPinnedEnvironmentDefinition(
        { repository: reopenedAdapters.repository, blobStore: reopenedAdapters.blobStore },
        {
          definitionKind: 'modular_structure',
          definitionId: houseRev1.structureDefId,
          revisionId: houseRev1.revisions[0].revisionId,
          revisionNumber: 1,
          referencedAssets: houseRev1.revisions[0].referencedAssets,
        },
      );
      expect(housePinCheck.valid).toBe(true);

      // Corrupt one restored blob on disk and verify validation catches CORRUPTED_BLOB
      const blobPath = resolveContentAddressedPath(
        path.join(restoreConfig.local.blobRootDir, 'blobs'),
        houseFoundation.version.versionRelationships.sourceBlobSha256,
        '.bin',
      );
      fs.writeFileSync(blobPath, Buffer.from('corrupted-png-bytes'));
      const corruptHouseCheck = await verifyPinnedEnvironmentDefinition(
        { repository: reopenedAdapters.repository, blobStore: reopenedAdapters.blobStore },
        {
          definitionKind: 'modular_structure',
          definitionId: houseRev1.structureDefId,
          revisionId: houseRev1.revisions[0].revisionId,
          revisionNumber: 1,
          referencedAssets: houseRev1.revisions[0].referencedAssets,
        },
      );
      expect(corruptHouseCheck.valid).toBe(false);
      expect(corruptHouseCheck.errors.some((e) => e.code === 'CORRUPTED_BLOB')).toBe(true);

      reopenedAdapters.close();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      studioBundle.close();
    }
  });
});
