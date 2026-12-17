import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { createStudioServerApp } from '../server.ts';
import { listDirectionalSpriteSetsFromSettings } from '../src/directional-sprite/serverDirectional.ts';
import {
  type EnvironmentMapProject,
  type EnvironmentObjectDefRecord,
  type MapDefinitionsLookup,
  type ModularStructureDefRecord,
  type TerrainTileSetRecord,
  buildMapRenderCommands,
  buildSmallRiversideHomesteadBlueprint,
  commitDraftToUndoHistory,
  createMapUndoHistory,
  deleteObjectInstance,
  duplicateObjectInstance,
  eraseTerrainCell,
  evaluateWorldPointCollisionAndElevation,
  moveObjectInstance,
  paintTerrainCell,
  paintTerrainRect,
  placeObjectInstance,
  redoMapHistory,
  selectDeterministicTransitionTile,
  undoMapHistory,
} from '../src/environment-studio/index.ts';
import {
  listEnvironmentObjectsFromSettings,
  listModularStructuresFromSettings,
  listTerrainSetsFromSettings,
} from '../src/environment-studio/serverEnvironment.ts';
import {
  getEnvironmentMapFromSettings,
  listEnvironmentMapsFromSettings,
  verifyMapRevisionDependencies,
} from '../src/environment-studio/serverMaps.ts';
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

function buildTestRgbaPng(
  width: number,
  height: number,
  rgba = { r: 64, g: 160, b: 80, a: 255 },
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

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Environment Stage B — Map Operations, Undo/Redo, & 2.5D Rendering', () => {
  it('supports layer-isolated terrain painting, rect fill, erasing, transition lookup, and deterministic undo/redo', () => {
    const base = buildSmallRiversideHomesteadBlueprint();
    let history = createMapUndoHistory(base);

    const cellBase = {
      terrainSetId: null,
      terrainSetRevisionId: null,
      tileId: 'path_center',
      missingAssetSlotId: 'slot_terrain_homestead',
      transitionRole: 'grass_to_path' as const,
      walkableOverride: 'walkable' as const,
      elevationTierOffset: 0,
    };

    const painted = paintTerrainCell(history.present, {
      layerId: 'layer_path_overlay',
      col: 3,
      row: 3,
      cell: cellBase,
    });
    history = commitDraftToUndoHistory(history, painted);
    expect(
      history.present.terrainLayers.find((l) => l.layerId === 'layer_path_overlay')?.cells['3,3']
        ?.tileId,
    ).toBe('path_center');
    // Base ground layer remains isolated
    expect(
      history.present.terrainLayers.find((l) => l.layerId === 'layer_base_ground')?.cells['3,3']
        ?.tileId,
    ).toBe('grass_center');

    const rectFilled = paintTerrainRect(history.present, {
      layerId: 'layer_path_overlay',
      startCol: 4,
      startRow: 4,
      endCol: 5,
      endRow: 5,
      cell: cellBase,
    });
    history = commitDraftToUndoHistory(history, rectFilled);
    expect(
      history.present.terrainLayers.find((l) => l.layerId === 'layer_path_overlay')?.cells['5,5'],
    ).toBeDefined();

    // Undo restores prior state without rect fill
    history = undoMapHistory(history);
    expect(
      history.present.terrainLayers.find((l) => l.layerId === 'layer_path_overlay')?.cells['5,5'],
    ).toBeUndefined();
    expect(
      history.present.terrainLayers.find((l) => l.layerId === 'layer_path_overlay')?.cells['3,3'],
    ).toBeDefined();

    // Redo restores rect fill
    history = redoMapHistory(history);
    expect(
      history.present.terrainLayers.find((l) => l.layerId === 'layer_path_overlay')?.cells['5,5'],
    ).toBeDefined();

    // Erase removes cell cleanly
    const erased = eraseTerrainCell(history.present, 'layer_path_overlay', 5, 5);
    expect(
      erased.terrainLayers.find((l) => l.layerId === 'layer_path_overlay')?.cells['5,5'],
    ).toBeUndefined();

    // Deterministic transition tile lookup picks exact role match
    const tsetRev = {
      terrainSetId: 't1',
      revisionId: 'r1',
      revisionNumber: 1,
      parentRevisionId: null,
      createdAt: new Date().toISOString(),
      authorId: 'u',
      operation: 'create' as const,
      summary: 's',
      tileWidth: 32,
      tileHeight: 32,
      sourceAsset: {
        assetId: 'a',
        versionId: 'v',
        rootOriginalVersionId: 'v',
        sourceBlobSha256: 'a'.repeat(64),
        naturalDimensions: { width: 64, height: 32 },
        sourceRegion: null,
      },
      tiles: [
        {
          tileId: 'grass_center',
          label: 'Grass Center',
          category: 'grass' as const,
          customCategoryLabel: null,
          surfaceClassification: 'walkable' as const,
          customSurfaceLabel: null,
          walkable: true,
          movementCost: 1,
          sourceRegion: { x: 0, y: 0, width: 32, height: 32 },
          elevation: {
            elevationTier: 0,
            elevationPx: 0,
            walkableSurfaceElevationPx: null,
            blocksUnderneath: false,
          },
          renderBand: 'ground_base' as const,
          notes: '',
        },
        {
          tileId: 'path_grass_to_path',
          label: 'Grass To Path Edge',
          category: 'cobblestone' as const,
          customCategoryLabel: null,
          surfaceClassification: 'walkable' as const,
          customSurfaceLabel: null,
          walkable: true,
          movementCost: 1,
          sourceRegion: { x: 32, y: 0, width: 32, height: 32 },
          elevation: {
            elevationTier: 0,
            elevationPx: 0,
            walkableSurfaceElevationPx: null,
            blocksUnderneath: false,
          },
          renderBand: 'ground_overlay' as const,
          notes: 'role:grass_to_path',
        },
      ],
      referencedAssets: [],
      notes: '',
    };
    expect(selectDeterministicTransitionTile(tsetRev, 'grass_to_path')?.tileId).toBe(
      'path_grass_to_path',
    );
  });

  it('orders all 2.5D occlusion cases cleanly (ground, tree trunk/canopy, house parts+roof fade, bridge deck/railings, culling)', () => {
    const rev = buildSmallRiversideHomesteadBlueprint();
    const emptyLookup: MapDefinitionsLookup = {
      terrainSetsByRevisionId: {},
      objectsByRevisionId: {},
      structuresByRevisionId: {},
    };

    // Case A: Actor standing behind West Oak (worldY=260) vs in front of West Oak
    const behindTreeCmds = buildMapRenderCommands({
      revision: rev,
      lookup: emptyLookup,
      testActors: [{ actorId: 'a1', label: 'Hero', worldX: 140, worldY: 220, elevationTier: 0 }],
    });
    const idxActorBehind = behindTreeCmds.findIndex((c) => c.stableId === 'actor:a1');
    const idxTreeBehind = behindTreeCmds.findIndex((c) => c.stableId === 'obj:obj_oak_west');
    expect(idxActorBehind).toBeGreaterThan(-1);
    expect(idxTreeBehind).toBeGreaterThan(idxActorBehind);
    // Canopy fade triggers when actor overlaps tree overlap zone
    expect(behindTreeCmds[idxTreeBehind].faded).toBe(true);
    expect(behindTreeCmds[idxTreeBehind].opacity).toBeLessThan(1);

    const frontTreeCmds = buildMapRenderCommands({
      revision: rev,
      lookup: emptyLookup,
      testActors: [{ actorId: 'a1', label: 'Hero', worldX: 140, worldY: 280, elevationTier: 0 }],
    });
    const idxActorFront = frontTreeCmds.findIndex((c) => c.stableId === 'actor:a1');
    const idxTreeFront = frontTreeCmds.findIndex((c) => c.stableId === 'obj:obj_oak_west');
    expect(idxActorFront).toBeGreaterThan(idxTreeFront);

    // Case B: House modular part ordering (foundation < wall < door/window < roof) & roof fade
    const nearHouseCmds = buildMapRenderCommands({
      revision: rev,
      lookup: emptyLookup,
      testActors: [{ actorId: 'a1', label: 'Hero', worldX: 288, worldY: 220, elevationTier: 0 }],
    });
    const idxFound = nearHouseCmds.findIndex(
      (c) => c.stableId === 'struct:str_homestead_cottage:part_cottage_foundation',
    );
    const idxWall = nearHouseCmds.findIndex(
      (c) => c.stableId === 'struct:str_homestead_cottage:part_cottage_wall',
    );
    const idxDoor = nearHouseCmds.findIndex(
      (c) => c.stableId === 'struct:str_homestead_cottage:part_cottage_door',
    );
    const idxRoof = nearHouseCmds.findIndex(
      (c) => c.stableId === 'struct:str_homestead_cottage:part_cottage_roof',
    );
    expect(idxFound).toBeLessThan(idxWall);
    expect(idxWall).toBeLessThan(idxDoor);
    expect(idxDoor).toBeLessThan(idxRoof);
    expect(nearHouseCmds[idxRoof].faded).toBe(true);

    // Case C: Wooden Bridge occlusion (river water < bridge deck < far railing < actor on bridge < near railing)
    const onBridgeCmds = buildMapRenderCommands({
      revision: rev,
      lookup: emptyLookup,
      testActors: [{ actorId: 'a1', label: 'Hero', worldX: 608, worldY: 400, elevationTier: 1 }],
    });
    const idxWater = onBridgeCmds.findIndex((c) => c.stableId === 'tcell:1:layer_water:19:12');
    const idxDeck = onBridgeCmds.findIndex(
      (c) => c.stableId === 'struct:str_wooden_bridge:part_bridge_deck',
    );
    const idxFarRail = onBridgeCmds.findIndex(
      (c) => c.stableId === 'struct:str_wooden_bridge:part_bridge_far_railing',
    );
    const idxBridgeActor = onBridgeCmds.findIndex((c) => c.stableId === 'actor:a1');
    const idxNearRail = onBridgeCmds.findIndex(
      (c) => c.stableId === 'struct:str_wooden_bridge:part_bridge_near_railing',
    );

    expect(idxWater).toBeLessThan(idxDeck);
    expect(idxDeck).toBeLessThan(idxFarRail);
    expect(idxFarRail).toBeLessThan(idxBridgeActor);
    expect(idxBridgeActor).toBeLessThan(idxNearRail);

    // Case D: Visible-region viewport culling excludes distant cells/objects
    const culledCmds = buildMapRenderCommands({
      revision: rev,
      lookup: emptyLookup,
      viewport: { x: 0, y: 0, width: 128, height: 128 },
    });
    expect(
      culledCmds.some((c) => c.stableId === 'struct:str_wooden_bridge:part_bridge_deck'),
    ).toBe(false);
    expect(culledCmds.some((c) => c.stableId === 'tcell:0:layer_base_ground:0:0')).toBe(true);
    expect(culledCmds.some((c) => c.stableId === 'tcell:0:layer_base_ground:30:22')).toBe(false);
  });

  it('evaluates collision and elevation rules accurately (water blocked, bridge deck walkable override, tree trunk vs flower, elevation ramps)', () => {
    const rev = buildSmallRiversideHomesteadBlueprint();
    const emptyLookup: MapDefinitionsLookup = {
      terrainSetsByRevisionId: {},
      objectsByRevisionId: {},
      structuresByRevisionId: {},
    };

    // River water at (col 19, row 5) => world (620, 176) is blocked water
    const waterEval = evaluateWorldPointCollisionAndElevation(rev, 620, 176, emptyLookup);
    expect(waterEval.walkable).toBe(false);
    expect(waterEval.mode).toBe('water');

    // Bridge deck over river water at (col 19, row 12) => world (620, 400) is walkable at elevationTier 1
    const bridgeEval = evaluateWorldPointCollisionAndElevation(rev, 620, 400, emptyLookup);
    expect(bridgeEval.walkable).toBe(true);
    expect(bridgeEval.mode).toBe('bridge_deck_walkable');
    expect(bridgeEval.elevationTier).toBe(1);

    // Bridge near railing at world (620, 430) is blocked
    const railEval = evaluateWorldPointCollisionAndElevation(rev, 620, 430, emptyLookup);
    expect(railEval.walkable).toBe(false);
    expect(railEval.mode).toBe('blocked');

    // Cottage solid wall at world (260, 260) is blocked
    const houseEval = evaluateWorldPointCollisionAndElevation(rev, 260, 260, emptyLookup);
    expect(houseEval.walkable).toBe(false);

    // West Oak trunk at (140, 254) is blocked; canopy ground 28px north at (140, 224) is walkable!
    const trunkEval = evaluateWorldPointCollisionAndElevation(rev, 140, 254, emptyLookup);
    expect(trunkEval.walkable).toBe(false);
    const canopyGroundEval = evaluateWorldPointCollisionAndElevation(rev, 140, 224, emptyLookup);
    expect(canopyGroundEval.walkable).toBe(true);

    // Flower cluster at (240, 356) has collision none -> walkable!
    const flowerEval = evaluateWorldPointCollisionAndElevation(rev, 240, 356, emptyLookup);
    expect(flowerEval.walkable).toBe(true);

    // East riverbank terrace elevation region & ramp interpolation
    const terraceEval = evaluateWorldPointCollisionAndElevation(rev, 800, 160, emptyLookup);
    expect(terraceEval.elevationTier).toBe(1);
    const rampTopEval = evaluateWorldPointCollisionAndElevation(rev, 800, 290, emptyLookup);
    expect(rampTopEval.elevationTier).toBe(1);
    const rampBottomEval = evaluateWorldPointCollisionAndElevation(rev, 800, 348, emptyLookup);
    expect(rampBottomEval.elevationTier).toBe(0);
  });

  it('supports object placement, move, duplication, and instance deletion without mutating Stage A or Library', () => {
    const rev = buildSmallRiversideHomesteadBlueprint();
    const initialCount = rev.placedObjects.length;

    const added = placeObjectInstance(rev, {
      instanceId: 'obj_custom_1',
      label: 'Extra Stone',
      objectDefId: null,
      objectRevisionId: null,
      missingAssetSlotId: 'slot_rock_boulder',
      blueprintFallback: null,
      worldX: 112,
      worldY: 112,
      scale: 1,
      orientation: 'none',
      depthOffset: 0,
      elevationTier: 0,
      visible: true,
      snapToGrid: false,
    });
    expect(added.placedObjects).toHaveLength(initialCount + 1);

    const moved = moveObjectInstance(added, 'obj_custom_1', 150, 180);
    expect(moved.placedObjects.find((o) => o.instanceId === 'obj_custom_1')?.worldX).toBe(150);

    const duped = duplicateObjectInstance(moved, 'obj_custom_1', 'obj_custom_2');
    expect(duped.placedObjects).toHaveLength(initialCount + 2);

    const deleted = deleteObjectInstance(duped, 'obj_custom_1');
    expect(deleted.placedObjects).toHaveLength(initialCount + 1);
    expect(deleted.placedObjects.some((o) => o.instanceId === 'obj_custom_2')).toBe(true);
  });
});

describe('Environment Stage B — Server Persistence, Exact Dependency Pinning, API & RPGSAVE1', () => {
  it('verifies exact revision pinning, detects missing/corrupted dependencies without silent fallback, and preserves RPGSAVE1 round-trip', async () => {
    const dataRoot = makeTempDir('rpg-stage-b-data-');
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
      assetKind: 'terrain_tile' | 'prop' | 'character_body' = 'terrain_tile',
      logicalCategory = 'terrain_and_tiles',
    ) => {
      const png = buildTestRgbaPng(w, h);
      const res = await fetch(`${baseUrl}/api/library/assets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug,
          assetKind,
          logicalCategory,
          pngBase64: Buffer.from(png).toString('base64'),
          tags: ['env-stage-b-test'],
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
      const terrainPng = await uploadAsset('homestead-sheet', 64, 32, 'terrain_tile', 'terrain_and_tiles');
      const oakPng = await uploadAsset('oak-tree-png', 64, 96, 'prop', 'environment_artwork');
      const bridgeDeckPng = await uploadAsset('bridge-deck-png', 160, 64, 'prop', 'buildings');
      const heroSprite = await uploadAsset('hero-south', 32, 48, 'character_body', 'characters');

      // Seed M4 Stage 1 DirectionalSpriteSet alongside Stage A & B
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

      // 1. Register Stage A Terrain Set (Rev 1 -> Rev 2)
      const tsetCreateRes = await fetch(`${baseUrl}/api/environment/terrain-sets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Homestead Sheet',
          sourceAssetId: terrainPng.asset.assetId,
          sourceVersionId: terrainPng.version.versionId,
          tileWidth: 32,
          tileHeight: 32,
          tiles: [
            {
              tileId: 'grass_center',
              label: 'Grass Center',
              category: 'grass',
              surfaceClassification: 'walkable',
              walkable: true,
              sourceRegion: { x: 0, y: 0, width: 32, height: 32 },
            },
            {
              tileId: 'water_center',
              label: 'River Water',
              category: 'water',
              surfaceClassification: 'water',
              walkable: false,
              sourceRegion: { x: 32, y: 0, width: 32, height: 32 },
            },
          ],
        }),
      });
      expect(tsetCreateRes.status).toBe(201);
      const terrainSet: TerrainTileSetRecord = (await tsetCreateRes.json()).terrainSet;
      const terrainRev1Id = terrainSet.currentRevisionId;

      // Save Rev 2 so currentRevision !== Rev 1
      const tsetRev2Res = await fetch(
        `${baseUrl}/api/environment/terrain-sets/${terrainSet.terrainSetId}/revisions`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            summary: 'Rev 2 adds updated tile label',
            tiles: terrainSet.revisions[0].tiles.map((t) => ({
              ...t,
              label: `${t.label} v2`,
            })),
          }),
        },
      );
      expect(tsetRev2Res.status).toBe(201);

      // 2. Register Stage A Oak Object (explicit trunk ground anchor at (32, 92))
      const objCreateRes = await fetch(`${baseUrl}/api/environment/objects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Homestead Oak',
          category: 'tree',
          sourceAssetId: oakPng.asset.assetId,
          sourceVersionId: oakPng.version.versionId,
          groundAnchor: { x: 32, y: 92, normalizedX: 0.5, normalizedY: 0.96, note: 'Trunk base' },
          visualHeight: 96,
          collisionShape: { shape: 'circle', offsetX: 0, offsetY: -6, radius: 10 },
        }),
      });
      expect(objCreateRes.status).toBe(201);
      const oakObj: EnvironmentObjectDefRecord = (await objCreateRes.json()).objectDef;

      // 3. Register Stage A Modular Structure (Bridge)
      const strCreateRes = await fetch(`${baseUrl}/api/environment/structures`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Riverside Bridge',
          category: 'bridge',
          footprintWidth: 160,
          footprintHeight: 64,
          elevation: {
            elevationTier: 1,
            elevationPx: 16,
            walkableSurfaceElevationPx: 16,
            blocksUnderneath: false,
          },
          parts: [
            {
              partId: 'deck',
              label: 'Bridge Deck',
              role: 'deck',
              sourceAsset: {
                assetId: bridgeDeckPng.asset.assetId,
                versionId: bridgeDeckPng.version.versionId,
                rootOriginalVersionId: bridgeDeckPng.version.versionRelationships.rootOriginalVersionId,
                sourceBlobSha256: bridgeDeckPng.version.versionRelationships.sourceBlobSha256,
                naturalDimensions: { width: 160, height: 64 },
                sourceRegion: null,
              },
              localX: 0,
              localY: 0,
              renderBand: 'ground_overlay',
              provenance: {
                authorId: 'studio-local-user',
                recordedAt: new Date().toISOString(),
                assetId: bridgeDeckPng.asset.assetId,
                versionId: bridgeDeckPng.version.versionId,
                sourceBlobSha256: bridgeDeckPng.version.versionRelationships.sourceBlobSha256,
                notes: '',
              },
            },
          ],
        }),
      });
      expect(strCreateRes.status).toBe(201);
      const bridgeDef: ModularStructureDefRecord = (await strCreateRes.json()).structureDef;

      // 4. Reject invalid grid dimensions
      const invalidMapRes = await fetch(`${baseUrl}/api/environment/maps`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Invalid Grid Map',
          gridConfig: { columns: 0, rows: 10, tileWidth: 32, tileHeight: 32 },
        }),
      });
      expect(invalidMapRes.status).toBe(400);

      // 5. Create Small Riverside Homestead map + verify blueprint landmarks
      const homesteadRes = await fetch(`${baseUrl}/api/environment/maps`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Small Riverside Homestead',
          template: 'small_riverside_homestead',
        }),
      });
      expect(homesteadRes.status).toBe(201);
      const homesteadMap: EnvironmentMapProject = (await homesteadRes.json()).mapProject;
      const homesteadRev1 = homesteadMap.revisions[0];
      expect(homesteadRev1.placedStructures.some((s) => s.instanceId === 'str_homestead_cottage')).toBe(true);
      expect(homesteadRev1.placedStructures.some((s) => s.instanceId === 'str_wooden_bridge')).toBe(true);
      expect(
        homesteadRev1.placedObjects.filter((o) => o.blueprintFallback?.category === 'tree').length,
      ).toBeGreaterThanOrEqual(5);
      expect(homesteadRev1.missingAssetSlots.length).toBeGreaterThan(0);

      // 6. Bind Stage A Oak definition to slot_tree_broadleaf -> creates immutable Rev 2 without mutating Rev 1
      const bindOakRes = await fetch(
        `${baseUrl}/api/environment/maps/${homesteadMap.mapId}/bind-slot`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            slotId: 'slot_tree_broadleaf',
            definitionKind: 'environment_object',
            definitionId: oakObj.objectDefId,
          }),
        },
      );
      expect(bindOakRes.status).toBe(201);
      const boundOakJson = await bindOakRes.json();
      expect(boundOakJson.revision.revisionNumber).toBe(2);
      expect(boundOakJson.revision.dependencyPins).toHaveLength(1);
      expect(boundOakJson.revision.dependencyPins[0].revisionId).toBe(oakObj.currentRevisionId);

      // 7. Create a map pinning Terrain Set Rev 1 explicitly (NOT Rev 2!)
      const customMapRes = await fetch(`${baseUrl}/api/environment/maps`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Pinned Valley',
          gridConfig: { columns: 10, rows: 10, tileWidth: 32, tileHeight: 32 },
          terrainLayers: [
            {
              layerId: 'layer_base_ground',
              name: 'Base Ground',
              kind: 'base_ground',
              visible: true,
              locked: false,
              renderBand: 'ground_base',
              zOrder: 0,
              cells: {
                '0,0': {
                  col: 0,
                  row: 0,
                  terrainSetId: terrainSet.terrainSetId,
                  terrainSetRevisionId: terrainRev1Id,
                  tileId: 'grass_center',
                  missingAssetSlotId: null,
                  transitionRole: 'center',
                  walkableOverride: 'inherit',
                  elevationTierOffset: 0,
                },
              },
            },
          ],
          placedStructures: [
            {
              instanceId: 'str_pinned_bridge',
              label: 'Pinned Bridge',
              structureDefId: bridgeDef.structureDefId,
              structureRevisionId: bridgeDef.currentRevisionId,
              missingAssetSlotId: null,
              blueprintFallback: null,
              worldX: 64,
              worldY: 64,
              scale: 1,
              depthOffset: 0,
              elevationTier: 1,
              visible: true,
              snapToGrid: true,
              partOverrides: [],
            },
          ],
        }),
      });
      expect(customMapRes.status).toBe(201);
      const customMap: EnvironmentMapProject = (await customMapRes.json()).mapProject;
      expect(customMap.revisions[0].dependencyPins.some((p) => p.revisionId === terrainRev1Id)).toBe(true);

      // Save Rev 2 & Branch Rev 3 from Rev 1 (verifying immutable revision history + compare API)
      const saveRev2Res = await fetch(`${baseUrl}/api/environment/maps/${customMap.mapId}/revisions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          summary: 'Added water cell in Rev 2',
          terrainLayers: [
            {
              ...customMap.revisions[0].terrainLayers[0],
              cells: {
                ...customMap.revisions[0].terrainLayers[0].cells,
                '1,1': {
                  col: 1,
                  row: 1,
                  terrainSetId: terrainSet.terrainSetId,
                  terrainSetRevisionId: terrainRev1Id,
                  tileId: 'water_center',
                  missingAssetSlotId: null,
                  transitionRole: 'center',
                  walkableOverride: 'water',
                  elevationTierOffset: 0,
                },
              },
            },
          ],
        }),
      });
      expect(saveRev2Res.status).toBe(201);

      const branchRes = await fetch(`${baseUrl}/api/environment/maps/${customMap.mapId}/revisions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          parentRevisionId: customMap.revisions[0].revisionId,
          operation: 'branch_from_revision',
          summary: 'Branched from Rev 1 cleanly',
          terrainLayers: customMap.revisions[0].terrainLayers,
        }),
      });
      expect(branchRes.status).toBe(201);
      const branchedJson = await branchRes.json();
      expect(branchedJson.revision.revisionNumber).toBe(3);
      expect(branchedJson.revision.parentRevisionId).toBe(customMap.revisions[0].revisionId);

      const cmpRes = await fetch(
        `${baseUrl}/api/environment/maps/${customMap.mapId}/compare?from=${customMap.revisions[0].revisionId}&to=${branchedJson.mapProject.revisions[1].revisionId}`,
      );
      expect(cmpRes.status).toBe(200);
      const cmpJson = await cmpRes.json();
      expect(cmpJson.comparison.changedTerrainCells).toBe(1);

      // 8. Export RPGSAVE1 archive BEFORE fault-injection, restore into clean root, verify exact preservation
      const exportRes = await fetch(`${baseUrl}/api/library/save/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'env-stage-b-strong-pass' }),
      });
      expect(exportRes.status).toBe(200);
      const archiveBytes = new Uint8Array(await exportRes.arrayBuffer());

      const restoreRoot = makeTempDir('rpg-stage-b-restore-');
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
        'env-stage-b-strong-pass',
        { checkpointsDir: restoreAdapters.config.local.checkpointsDir },
      );
      expect(restored.ok).toBe(true);
      if (restored.ok) {
        expect(restored.value.consistency.healthy).toBe(true);
      }

      restoreAdapters.close();
      const reopenedAdapters = createLocalStorageAdapters(restoreConfig);
      expect(listTerrainSetsFromSettings(reopenedAdapters.repository)).toHaveLength(1);
      expect(listEnvironmentObjectsFromSettings(reopenedAdapters.repository)).toHaveLength(1);
      expect(listModularStructuresFromSettings(reopenedAdapters.repository)).toHaveLength(1);
      expect(listDirectionalSpriteSetsFromSettings(reopenedAdapters.repository)).toHaveLength(1);

      const restoredMaps = listEnvironmentMapsFromSettings(reopenedAdapters.repository);
      expect(restoredMaps).toHaveLength(2);
      const restoredHomestead = getEnvironmentMapFromSettings(
        reopenedAdapters.repository,
        homesteadMap.mapId,
      );
      expect(restoredHomestead.ok).toBe(true);
      if (restoredHomestead.ok) {
        expect(restoredHomestead.value.revisions).toHaveLength(2);
        const integrityAfterRestore = await verifyMapRevisionDependencies(
          { repository: reopenedAdapters.repository, blobStore: reopenedAdapters.blobStore },
          restoredHomestead.value.revisions[1],
        );
        expect(integrityAfterRestore.valid).toBe(true);
      }
      reopenedAdapters.close();

      // 9. Dependency integrity failure detection:
      // 9a. Missing tile inside pinned terrain set
      const brokenTileRev = {
        ...customMap.revisions[0],
        terrainLayers: [
          {
            ...customMap.revisions[0].terrainLayers[0],
            cells: {
              '0,0': {
                ...customMap.revisions[0].terrainLayers[0].cells['0,0'],
                tileId: 'nonexistent_tile',
              },
            },
          },
        ],
      };
      const missingTileReport = await verifyMapRevisionDependencies(
        { repository: studioBundle.repository, blobStore: studioBundle.blobStore },
        brokenTileRev,
      );
      expect(missingTileReport.valid).toBe(false);
      expect(
        missingTileReport.dependencyErrors.some((e) => e.code === 'MISSING_TILE_IN_PINNED_SET'),
      ).toBe(true);

      // 9b. Missing Stage A revision (must NOT silently fall back to Rev 2!)
      const missingRevReport = await verifyMapRevisionDependencies(
        { repository: studioBundle.repository, blobStore: studioBundle.blobStore },
        {
          ...customMap.revisions[0],
          dependencyPins: [
            {
              ...customMap.revisions[0].dependencyPins[0],
              revisionId: 'tsetrev-missing-000',
            },
          ],
        },
      );
      expect(missingRevReport.valid).toBe(false);
      expect(
        missingRevReport.dependencyErrors.some((e) => e.code === 'MISSING_TERRAIN_SET_REVISION'),
      ).toBe(true);

      // 9c. Corrupted SHA-256 blob on disk
      const blobPath = resolveContentAddressedPath(
        path.join(storageConfig.local.blobRootDir, 'blobs'),
        terrainPng.version.versionRelationships.sourceBlobSha256,
        '.bin',
      );
      fs.writeFileSync(blobPath, Buffer.from('corrupted-png-bytes'));
      const validateBrokenRes = await fetch(
        `${baseUrl}/api/environment/maps/${customMap.mapId}/validate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ revisionId: customMap.revisions[0].revisionId }),
        },
      );
      expect(validateBrokenRes.status).toBe(200);
      const validateBrokenJson = await validateBrokenRes.json();
      expect(validateBrokenJson.integrity.valid).toBe(false);
      expect(
        validateBrokenJson.integrity.dependencyErrors.some(
          (e: { code: string }) => e.code === 'CORRUPTED_BLOB',
        ),
      ).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      studioBundle.close();
    }
  });
});
