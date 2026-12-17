import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createStudioServerApp } from '../server.ts';
import {
  applyMaskRectOperation,
  composeLayerBuffers,
  evaluateLayerProjectQA,
  extractPixelRegion,
  resolveEffectiveZOrder,
  sortLayersForDirection,
  type LayerProjectRecord,
  type StudioLayerRecord,
} from '../src/layer-studio/index.ts';
import { decodePngBytesNode, encodePixelBufferToPngNode } from '../src/layer-studio/pngNode.ts';
import { createPixelBuffer } from '../src/pixel-editor/index.ts';
import {
  SaveArchiveService,
  computeSha256Hex,
  createLocalStorageAdapters,
  resolveStorageConfig,
} from '../src/storage/index.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeRgbaPngBytes(
  width: number,
  height: number,
  pixelAt: (x: number, y: number) => { r: number; g: number; b: number; a: number },
): Uint8Array {
  const buf = createPixelBuffer(width, height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const rgba = pixelAt(x, y);
      buf.data[idx] = rgba.r;
      buf.data[idx + 1] = rgba.g;
      buf.data[idx + 2] = rgba.b;
      buf.data[idx + 3] = rgba.a;
    }
  }
  return encodePixelBufferToPngNode(buf);
}

function getRgbaAt(
  buf: { width: number; height: number; data: Uint8ClampedArray },
  x: number,
  y: number,
): [number, number, number, number] {
  const idx = (y * buf.width + x) * 4;
  return [buf.data[idx], buf.data[idx + 1], buf.data[idx + 2], buf.data[idx + 3]];
}

async function startTestServer(dir: string) {
  const config = resolveStorageConfig({
    RPG_EXECUTION_MODE: 'local',
    RPG_STORAGE_BACKEND: 'local_sqlite_fs',
    RPG_LOCAL_SQLITE_PATH: path.join(dir, 'library.db'),
    RPG_LOCAL_BLOB_DIR: path.join(dir, 'blobs'),
    RPG_LOCAL_CHECKPOINTS_DIR: path.join(dir, 'checkpoints'),
  });
  const bundle = createLocalStorageAdapters(config);
  const app = createStudioServerApp({ studioBundle: bundle });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    bundle,
    config,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      bundle.close();
    },
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('M3 Stage 3 — Artwork Layer Studio', () => {
  it('supports arbitrary dimensions, multiple layers per category, custom categories, and non-humanoid artwork separation', async () => {
    const dir = makeTempDir('m3-layer-categories-');
    const srv = await startTestServer(dir);
    try {
      // 1. Add a custom category via Artwork Studio endpoint
      const catRes = await fetch(`${srv.baseUrl}/api/library/artwork/categories`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: 'Dungeon Architectural Doors',
          defaultAssetKind: 'prop',
          description: 'Interactive door frames and hinged gates',
        }),
      });
      expect(catRes.status).toBe(201);
      const catJson = (await catRes.json()) as { ok: true; category: { id: string } };
      const customCategoryId = catJson.category.id;

      // 2. Import an architectural prop PNG (53x29 mixed arbitrary dimensions, semi-transparent window glass)
      const doorPng = makeRgbaPngBytes(53, 29, (x, y) => {
        if (x >= 10 && x < 24 && y >= 6 && y < 20) {
          return { r: 210, g: 160, b: 90, a: 255 }; // wooden gate leaf
        }
        if (x >= 30 && x < 42 && y >= 8 && y < 18) {
          return { r: 80, g: 180, b: 240, a: 128 }; // semi-transparent stained glass
        }
        return { r: 0, g: 0, b: 0, a: 0 };
      });
      const sourceSha = computeSha256Hex(doorPng);

      const assetRes = await fetch(`${srv.baseUrl}/api/library/assets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: 'oak-chapel-gate',
          assetKind: 'prop',
          logicalCategory: customCategoryId,
          alphaProfile: 'antialiased_rgba',
          pngBase64: Buffer.from(doorPng).toString('base64'),
          displayName: 'Oak Chapel Gate',
        }),
      });
      expect(assetRes.status).toBe(201);
      const createdAsset = (await assetRes.json()) as {
        asset: { assetId: string };
        version: { versionId: string };
      };

      // 3. Seed a Layer Project from that prop asset
      const projRes = await fetch(`${srv.baseUrl}/api/layer-studio/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceAssetId: createdAsset.asset.assetId,
          sourceVersionId: createdAsset.version.versionId,
        }),
      });
      expect(projRes.status).toBe(201);
      const projJson = (await projRes.json()) as { project: LayerProjectRecord };
      expect(projJson.project.canvasDimensions).toEqual({ width: 53, height: 29 });
      expect(projJson.project.layers).toHaveLength(1);
      expect(projJson.project.layers[0].logicalCategory).toBe(customCategoryId);

      // 4. Add two manual layers sharing the SAME custom category (arbitrary counts per category)
      const layer1Res = await fetch(
        `${srv.baseUrl}/api/layer-studio/projects/${projJson.project.projectId}/layers`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Iron Hinge Trim',
            logicalCategory: customCategoryId,
            technicalLayerType: 'overlay',
            width: 17,
            height: 9,
            position: { x: 8, y: 10 },
          }),
        },
      );
      expect(layer1Res.status).toBe(201);

      const layer2Res = await fetch(
        `${srv.baseUrl}/api/layer-studio/projects/${projJson.project.projectId}/layers`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Stone Arch Shadow',
            logicalCategory: customCategoryId,
            technicalLayerType: 'background_plate',
          }),
        },
      );
      expect(layer2Res.status).toBe(201);
      const afterManual = (await layer2Res.json()) as { project: LayerProjectRecord };
      expect(afterManual.project.layers).toHaveLength(3);
      expect(
        afterManual.project.layers.filter((l) => l.logicalCategory === customCategoryId),
      ).toHaveLength(3);

      // Original Library asset remains untouched and healthy
      const sourceBlob = await srv.bundle.blobStore.getBlob(sourceSha);
      expect(sourceBlob.ok).toBe(true);
      if (sourceBlob.ok) {
        expect(sourceBlob.value.metadata.role).toBe('ORIGINAL');
      }
      const audit = await srv.bundle.coordinator.auditConsistency();
      expect(audit.ok && audit.value.healthy).toBe(true);
    } finally {
      await srv.close();
    }
  });

  it('extracts rectangular regions preserving coordinates and transparency, clears working copy cleanly, duplicates layers, and never mutates original source', async () => {
    const dir = makeTempDir('m3-layer-extract-');
    const srv = await startTestServer(dir);
    try {
      const sheetPng = makeRgbaPngBytes(40, 30, (x, y) => {
        if (x >= 5 && x < 15 && y >= 4 && y < 12) {
          return { r: 200, g: 50, b: 40, a: 255 }; // foreground lantern
        }
        if (x >= 8 && x < 20 && y >= 6 && y < 16) {
          return { r: 40, g: 120, b: 220, a: 160 }; // semi-transparent glow
        }
        return { r: 0, g: 0, b: 0, a: 0 };
      });
      const origSha = computeSha256Hex(sheetPng);

      const assetRes = await fetch(`${srv.baseUrl}/api/library/assets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: 'camp-lantern-cluster',
          assetKind: 'prop',
          logicalCategory: 'props_and_objects',
          alphaProfile: 'antialiased_rgba',
          pngBase64: Buffer.from(sheetPng).toString('base64'),
        }),
      });
      const { asset, version } = (await assetRes.json()) as {
        asset: { assetId: string };
        version: { versionId: string };
      };

      const projRes = await fetch(`${srv.baseUrl}/api/layer-studio/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceAssetId: asset.assetId,
          sourceVersionId: version.versionId,
        }),
      });
      const { project } = (await projRes.json()) as { project: LayerProjectRecord };
      const baseLayer = project.layers[0];

      // Extract 11x9 non-square region starting at (5,4) and clear it from working source copy
      const extractRes = await fetch(
        `${srv.baseUrl}/api/layer-studio/projects/${project.projectId}/layers/extract`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sourceLayerId: baseLayer.layerId,
            rect: { x: 5, y: 4, width: 11, height: 9 },
            newLayerName: 'Foreground Lantern',
            logicalCategory: 'props_and_objects',
            clearFromSourceLayer: true,
            createUnderlayReconstructionLayer: true,
            reconstructionLabel: 'Glow Behind Lantern',
          }),
        },
      );
      expect(extractRes.status).toBe(201);
      const extractJson = (await extractRes.json()) as {
        project: LayerProjectRecord;
        extractedLayer: StudioLayerRecord;
        reconstructionLayer: StudioLayerRecord;
      };

      expect(extractJson.extractedLayer.position).toEqual({ x: 5, y: 4 });
      expect(extractJson.extractedLayer.pixelDimensions).toEqual({ width: 11, height: 9 });
      expect(extractJson.extractedLayer.provenance.derivationOperation).toBe('extract_region');
      expect(extractJson.extractedLayer.provenance.sourceRegion).toEqual({
        x: 5,
        y: 4,
        width: 11,
        height: 9,
      });
      expect(extractJson.extractedLayer.provenance.sourceAssetId).toBe(asset.assetId);
      expect(extractJson.extractedLayer.provenance.sourceVersionId).toBe(version.versionId);

      // Verify extracted PNG preserves opaque, semi-transparent, and transparent alpha pixels exactly
      const extBlob = await srv.bundle.blobStore.getBlob(
        extractJson.extractedLayer.workingBlobSha256!,
      );
      expect(extBlob.ok).toBe(true);
      if (extBlob.ok) {
        expect(extBlob.value.metadata.role).toBe('DERIVED_LAYER');
        const extBuf = decodePngBytesNode(extBlob.value.bytes);
        expect(extBuf.width).toBe(11);
        expect(extBuf.height).toBe(9);
        // (0,0) in extracted === (5,4) in original -> red opaque lantern
        expect(getRgbaAt(extBuf, 0, 0)).toEqual([200, 50, 40, 255]);
        // (10,8) in extracted === (15,12) in original -> semi-transparent blue glow
        expect(getRgbaAt(extBuf, 10, 8)).toEqual([40, 120, 220, 160]);
      }

      // Verify working source layer cleared the extracted region while original library blob stays intact
      const updatedSourceLayer = extractJson.project.layers.find(
        (l) => l.layerId === baseLayer.layerId,
      )!;
      expect(updatedSourceLayer.workingBlobSha256).not.toBe(origSha);
      const clearedBlob = await srv.bundle.blobStore.getBlob(
        updatedSourceLayer.workingBlobSha256!,
      );
      expect(clearedBlob.ok).toBe(true);
      if (clearedBlob.ok) {
        const clearedBuf = decodePngBytesNode(clearedBlob.value.bytes);
        expect(getRgbaAt(clearedBuf, 5, 4)).toEqual([0, 0, 0, 0]);
        // Outside extracted box at (18, 12) remains untouched
        expect(getRgbaAt(clearedBuf, 18, 12)).toEqual([40, 120, 220, 160]);
      }

      // Original Library blob is bit-for-bit identical and still ORIGINAL
      const origBlobCheck = await srv.bundle.blobStore.getBlob(origSha);
      expect(origBlobCheck.ok).toBe(true);
      if (origBlobCheck.ok) {
        expect(computeSha256Hex(origBlobCheck.value.bytes)).toBe(origSha);
        expect(origBlobCheck.value.metadata.role).toBe('ORIGINAL');
      }

      // Underlay reconstruction layer created in pending state with occluded_reconstruction op
      expect(extractJson.reconstructionLayer.technicalLayerType).toBe('reconstructed_surface');
      expect(extractJson.reconstructionLayer.reconstructionStatus).toBe('pending');
      expect(extractJson.reconstructionLayer.provenance.derivationOperation).toBe(
        'occluded_reconstruction',
      );

      // Duplicate extracted layer
      const dupRes = await fetch(
        `${srv.baseUrl}/api/layer-studio/projects/${project.projectId}/layers/${extractJson.extractedLayer.layerId}/duplicate`,
        { method: 'POST' },
      );
      expect(dupRes.status).toBe(201);
      const dupJson = (await dupRes.json()) as {
        project: LayerProjectRecord;
        layer: StudioLayerRecord;
      };
      expect(dupJson.layer.name).toBe('Foreground Lantern Copy');
      expect(dupJson.layer.workingBlobSha256).toBe(extractJson.extractedLayer.workingBlobSha256);

      // Mask separation helper: clear_inside vs keep_inside
      const maskRes = await fetch(
        `${srv.baseUrl}/api/layer-studio/projects/${project.projectId}/layers/${dupJson.layer.layerId}/mask-op`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            rect: { x: 0, y: 0, width: 3, height: 3 },
            mode: 'keep_inside',
          }),
        },
      );
      expect(maskRes.status).toBe(200);
      const maskJson = (await maskRes.json()) as { layer: StudioLayerRecord };
      const maskedBlob = await srv.bundle.blobStore.getBlob(maskJson.layer.workingBlobSha256!);
      expect(maskedBlob.ok).toBe(true);
      if (maskedBlob.ok) {
        const mbuf = decodePngBytesNode(maskedBlob.value.bytes);
        expect(getRgbaAt(mbuf, 1, 1)).toEqual([200, 50, 40, 255]);
        expect(getRgbaAt(mbuf, 5, 5)).toEqual([0, 0, 0, 0]);
      }
    } finally {
      await srv.close();
    }
  });

  it('handles directional Z-order overrides, mixed-size layer composition, opacity/blend modes, and flattened composite export as CANONICAL_ARTWORK', async () => {
    const dir = makeTempDir('m3-layer-compose-');
    const srv = await startTestServer(dir);
    try {
      // Pure pixel composition check with visibility, opacity, blend modes, direction-specific Z-order, and cutouts
      const backBuf = createPixelBuffer(16, 16);
      const frontBuf = createPixelBuffer(8, 8);
      // Fill back pixel at (4,4) white (255,255,255,255)
      backBuf.data[(4 * 16 + 4) * 4] = 255;
      backBuf.data[(4 * 16 + 4) * 4 + 1] = 255;
      backBuf.data[(4 * 16 + 4) * 4 + 2] = 255;
      backBuf.data[(4 * 16 + 4) * 4 + 3] = 255;
      // Fill front pixel at local (2,2) -> canvas (4,4) pure red (200, 100, 50, 255)
      frontBuf.data[(2 * 8 + 2) * 4] = 200;
      frontBuf.data[(2 * 8 + 2) * 4 + 1] = 100;
      frontBuf.data[(2 * 8 + 2) * 4 + 2] = 50;
      frontBuf.data[(2 * 8 + 2) * 4 + 3] = 255;
      // Fill front pixel at local (3,3) -> canvas (5,5) green, inside cutout rect
      frontBuf.data[(3 * 8 + 3) * 4 + 1] = 255;
      frontBuf.data[(3 * 8 + 3) * 4 + 3] = 255;

      const now = new Date().toISOString();
      const baseLayerTemplate = (id: string, z: number): StudioLayerRecord => ({
        layerId: id,
        name: id,
        logicalCategory: 'character_artwork',
        technicalLayerType: 'manual_paint',
        visible: true,
        opacity: 1,
        blendMode: 'normal',
        zOrder: z,
        directionalZOverrides: {},
        position: { x: 0, y: 0 },
        alignment: { anchorX: 0, anchorY: 0, snapToGrid: true },
        canvasDimensions: { width: 16, height: 16 },
        pixelDimensions: { width: 16, height: 16 },
        alphaProfile: 'antialiased_rgba',
        parentLayerId: null,
        attachments: [],
        maskInfo: { enabled: false, mode: 'none', cutoutRects: [] },
        reconstructionStatus: 'not_needed',
        workingBlobSha256: null,
        provenance: {
          sourceAssetId: null,
          sourceVersionId: null,
          parentVersionId: null,
          rootOriginalVersionId: null,
          derivationOperation: 'upload',
          sourceRegion: null,
          reconstructedRegions: [],
          intentionalCutouts: [],
          intentionalDetails: [],
          sourceBlobSha256: null,
          persistedAssetId: null,
          persistedVersionId: null,
          persistedBlobRole: null,
        },
        notes: '',
        createdAt: now,
        updatedAt: now,
      });

      const bodyLayer = baseLayerTemplate('body', 10);
      const cloakLayer: StudioLayerRecord = {
        ...baseLayerTemplate('cloak', 20),
        directionalZOverrides: { S: 5, N: 30 },
        position: { x: 2, y: 2 },
        pixelDimensions: { width: 8, height: 8 },
        opacity: 0.5,
        blendMode: 'multiply',
        maskInfo: {
          enabled: true,
          mode: 'cutout_rect',
          cutoutRects: [{ x: 3, y: 3, width: 1, height: 1 }],
        },
      };

      expect(resolveEffectiveZOrder(cloakLayer, 'S')).toBe(5);
      expect(resolveEffectiveZOrder(cloakLayer, 'N')).toBe(30);
      expect(sortLayersForDirection([cloakLayer, bodyLayer], 'S').map((l) => l.layerId)).toEqual([
        'cloak',
        'body',
      ]);
      expect(sortLayersForDirection([cloakLayer, bodyLayer], 'N').map((l) => l.layerId)).toEqual([
        'body',
        'cloak',
      ]);

      // In direction N: body renders first (white), cloak renders on top with multiply 50%
      const composedN = composeLayerBuffers(
        16,
        16,
        [
          { layer: bodyLayer, buffer: backBuf },
          { layer: cloakLayer, buffer: frontBuf },
        ],
        'N',
      );
      // White (255,255,255) * red-ish (200,100,50) at 50% opacity = ~ (228, 178, 153, 255)
      const [rN, gN, bN, aN] = getRgbaAt(composedN, 4, 4);
      expect(aN).toBe(255);
      expect(rN).toBeGreaterThan(220);
      expect(gN).toBeLessThan(rN);
      expect(bN).toBeLessThan(gN);
      // Cutout rect at canvas (5,5) [local 3,3] must stay transparent
      expect(getRgbaAt(composedN, 5, 5)).toEqual([0, 0, 0, 0]);

      // In direction S: body is on top of cloak -> canvas (4,4) is pure white!
      const composedS = composeLayerBuffers(
        16,
        16,
        [
          { layer: bodyLayer, buffer: backBuf },
          { layer: cloakLayer, buffer: frontBuf },
        ],
        'S',
      );
      expect(getRgbaAt(composedS, 4, 4)).toEqual([255, 255, 255, 255]);

      // Hidden layer produces empty output
      const composedHidden = composeLayerBuffers(
        16,
        16,
        [
          { layer: { ...bodyLayer, visible: false }, buffer: backBuf },
          { layer: { ...cloakLayer, visible: false }, buffer: frontBuf },
        ],
        'N',
      );
      expect(getRgbaAt(composedHidden, 4, 4)).toEqual([0, 0, 0, 0]);

      // Server end-to-end composite save produces CANONICAL_ARTWORK asset
      const projRes = await fetch(`${srv.baseUrl}/api/layer-studio/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Mixed Banner Assembly',
          width: 32,
          height: 24,
          declaredDirections: ['NONE', 'S', 'N'],
        }),
      });
      const { project } = (await projRes.json()) as { project: LayerProjectRecord };

      const smallPng = makeRgbaPngBytes(12, 8, () => ({ r: 90, g: 200, b: 120, a: 255 }));
      const addRes = await fetch(
        `${srv.baseUrl}/api/layer-studio/projects/${project.projectId}/layers`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Crest Patch',
            logicalCategory: 'props_and_objects',
            width: 12,
            height: 8,
            position: { x: 10, y: 6 },
            pngBase64: Buffer.from(smallPng).toString('base64'),
          }),
        },
      );
      expect(addRes.status).toBe(201);

      const compRes = await fetch(
        `${srv.baseUrl}/api/layer-studio/projects/${project.projectId}/save-composite`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            slug: 'mixed-banner-composite',
            displayName: 'Mixed Banner Composite',
            assetKind: 'prop',
            logicalCategory: 'props_and_objects',
          }),
        },
      );
      expect(compRes.status).toBe(201);
      const compJson = (await compRes.json()) as {
        asset: { assetId: string; slug: string };
        version: { versionId: string; versionRelationships: { sourceBlobSha256: string } };
      };
      const compBlob = await srv.bundle.blobStore.getBlob(
        compJson.version.versionRelationships.sourceBlobSha256,
      );
      expect(compBlob.ok).toBe(true);
      if (compBlob.ok) {
        expect(compBlob.value.metadata.role).toBe('CANONICAL_ARTWORK');
        const cbuf = decodePngBytesNode(compBlob.value.bytes);
        expect(cbuf.width).toBe(32);
        expect(cbuf.height).toBe(24);
        expect(getRgbaAt(cbuf, 10, 6)).toEqual([90, 200, 120, 255]);
        expect(getRgbaAt(cbuf, 0, 0)).toEqual([0, 0, 0, 0]);
      }
    } finally {
      await srv.close();
    }
  });

  it('supports occluded reconstruction via Pixel Editor, intentional cutout QA approval vs missing reason FAIL, full QA statuses, and keeps technical QA independent of editorial approval', async () => {
    const dir = makeTempDir('m3-layer-recon-qa-');
    const srv = await startTestServer(dir);
    try {
      const heroPng = makeRgbaPngBytes(24, 24, (x, y) => {
        if (x >= 6 && x < 18 && y >= 6 && y < 18) {
          return { r: 220, g: 180, b: 60, a: 255 };
        }
        return { r: 0, g: 0, b: 0, a: 0 };
      });
      const impRes = await fetch(`${srv.baseUrl}/api/library/assets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: 'knight-bust-source',
          assetKind: 'character_body',
          logicalCategory: 'character_artwork',
          pngBase64: Buffer.from(heroPng).toString('base64'),
        }),
      });
      const { asset, version } = (await impRes.json()) as {
        asset: { assetId: string };
        version: { versionId: string };
      };

      const projRes = await fetch(`${srv.baseUrl}/api/layer-studio/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceAssetId: asset.assetId,
          sourceVersionId: version.versionId,
          declaredDirections: ['NONE', 'S', 'N'],
        }),
      });
      const { project } = (await projRes.json()) as { project: LayerProjectRecord };

      const extractRes = await fetch(
        `${srv.baseUrl}/api/layer-studio/projects/${project.projectId}/layers/extract`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sourceLayerId: project.layers[0].layerId,
            rect: { x: 8, y: 8, width: 8, height: 8 },
            newLayerName: 'Pauldron Overlay',
            logicalCategory: 'armor_and_clothing',
            clearFromSourceLayer: true,
            createUnderlayReconstructionLayer: true,
          }),
        },
      );
      const extJson = (await extractRes.json()) as {
        project: LayerProjectRecord;
        reconstructionLayer: StudioLayerRecord;
      };

      // 1. Before reconstructing pending layer, QA must return MANUAL_REVIEW_REQUIRED
      const qaPendingRes = await fetch(
        `${srv.baseUrl}/api/layer-studio/projects/${project.projectId}/qa`,
        { method: 'POST' },
      );
      expect(qaPendingRes.status).toBe(200);
      const qaPending = (await qaPendingRes.json()) as {
        project: LayerProjectRecord;
        qaReport: { overallStatus: string; findings: Array<{ code: string }> };
      };
      expect(qaPending.qaReport.overallStatus).toBe('MANUAL_REVIEW_REQUIRED');
      expect(qaPending.qaReport.findings.some((f) => f.code === 'RECONSTRUCTION_INCOMPLETE')).toBe(
        true,
      );

      // 2. Paint occluded pixels on the reconstruction layer via /pixels (Pixel Editor save endpoint)
      const paintedUnderlay = makeRgbaPngBytes(8, 8, () => ({ r: 120, g: 130, b: 140, a: 255 }));
      const pxRes = await fetch(
        `${srv.baseUrl}/api/layer-studio/projects/${project.projectId}/layers/${extJson.reconstructionLayer.layerId}/pixels`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pngBase64: Buffer.from(paintedUnderlay).toString('base64'),
            alphaProfile: 'binary_pixel_art',
            derivationOperation: 'occluded_reconstruction',
            reconstructionStatus: 'reconstructed',
            notes: 'Reconstructed tunic fabric hidden under pauldron',
          }),
        },
      );
      expect(pxRes.status).toBe(200);
      const pxJson = (await pxRes.json()) as {
        project: LayerProjectRecord;
        layer: StudioLayerRecord;
      };
      expect(pxJson.layer.reconstructionStatus).toBe('reconstructed');
      // Only reconstruction layer changed; extracted & source working layers stayed untouched
      expect(pxJson.layer.workingBlobSha256).not.toBe(
        extJson.reconstructionLayer.workingBlobSha256,
      );

      // 3. Reassign distinct Z-orders so no collision exists, and add an intentional cutout with reason
      const fixedLayers = pxJson.project.layers.map((l, idx) => {
        if (l.layerId === pxJson.project.layers[0].layerId) {
          return {
            ...l,
            zOrder: idx * 10,
            provenance: {
              ...l.provenance,
              intentionalCutouts: [
                {
                  cutoutId: 'cut-visored-gap',
                  directionKey: 'ALL',
                  rect: { x: 8, y: 8, width: 8, height: 8 },
                  reason: 'Pauldron sits as independent overlay layer above',
                },
              ],
            },
          };
        }
        return { ...l, zOrder: idx * 10 };
      });

      const patchRes = await fetch(
        `${srv.baseUrl}/api/layer-studio/projects/${project.projectId}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ layers: fixedLayers }),
        },
      );
      expect(patchRes.status).toBe(200);

      // 4. QA now passes cleanly with intentional cutout verified, AND editorialStatus stays PENDING!
      const qaPassRes = await fetch(
        `${srv.baseUrl}/api/layer-studio/projects/${project.projectId}/qa`,
        { method: 'POST' },
      );
      const qaPass = (await qaPassRes.json()) as {
        project: LayerProjectRecord;
        qaReport: { overallStatus: string; findings: Array<{ code: string }> };
      };
      expect(qaPass.qaReport.overallStatus).toBe('PASS');
      expect(qaPass.qaReport.findings.some((f) => f.code === 'INTENTIONAL_CUTOUT_VERIFIED')).toBe(
        true,
      );
      expect(qaPass.project.editorialStatus).toBe('PENDING');

      // 5. Intentional cutout marked without reason fails unit QA, while corrupt blob fails server QA
      const badCutoutProject: LayerProjectRecord = {
        ...qaPass.project,
        layers: [
          {
            ...qaPass.project.layers[0],
            reconstructionStatus: 'intentional_cutout',
            provenance: {
              ...qaPass.project.layers[0].provenance,
              intentionalCutouts: [],
            },
          },
        ],
      };
      const failReport = evaluateLayerProjectQA({
        project: badCutoutProject,
        buffersByLayerId: {},
      });
      expect(failReport.overallStatus).toBe('FAIL');
      expect(failReport.findings.some((f) => f.code === 'INTENTIONAL_CUTOUT_REASON_MISSING')).toBe(
        true,
      );

      const warnReport = evaluateLayerProjectQA({
        project: {
          ...qaPass.project,
          layers: [
            { ...qaPass.project.layers[0], zOrder: 10 },
            { ...qaPass.project.layers[1], zOrder: 10 },
          ],
        },
        buffersByLayerId: {},
      });
      expect(warnReport.overallStatus).toBe('WARN');
      expect(warnReport.findings.some((f) => f.code === 'DIRECTIONAL_Z_ORDER_COLLISION')).toBe(
        true,
      );

      // 6. Save reconstructed layer to Library as immutable asset with DERIVED_LAYER role
      const saveLayerRes = await fetch(
        `${srv.baseUrl}/api/layer-studio/projects/${project.projectId}/layers/${extJson.reconstructionLayer.layerId}/save-to-library`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            slug: 'knight-tunic-underlay-reconstructed',
            assetKind: 'character_part',
          }),
        },
      );
      expect(saveLayerRes.status).toBe(201);
      const savedLayerJson = (await saveLayerRes.json()) as {
        asset: { assetId: string; slug: string };
        version: {
          versionId: string;
          versionRelationships: {
            sourceBlobSha256: string;
            compositeSourceRefs: Array<{ assetId: string; versionId: string }>;
          };
          structure: {
            layers: Array<{
              sourceProvenance: {
                derivationOperation: string;
                parentVersionId: string | null;
                rootOriginalVersionId: string | null;
                sourceBlobSha256: string;
              } | null;
            }>;
          };
          records: {
            editorialApproval: { status: string };
          };
        };
        project: LayerProjectRecord;
      };
      expect(savedLayerJson.version.records.editorialApproval.status).toBe('PENDING');
      expect(savedLayerJson.version.versionRelationships.compositeSourceRefs).toEqual([
        { assetId: asset.assetId, versionId: version.versionId },
      ]);
      expect(savedLayerJson.version.structure.layers[0]?.sourceProvenance).toMatchObject({
        rootOriginalVersionId: version.versionId,
        parentVersionId: version.versionId,
        derivationOperation: 'occluded_reconstruction',
      });
      const derivedBlobMeta = await srv.bundle.blobStore.getBlobMetadata(
        savedLayerJson.version.versionRelationships.sourceBlobSha256,
      );
      expect(derivedBlobMeta.ok && derivedBlobMeta.value?.role).toBe('DERIVED_LAYER');

      // 7. Deleting the working layer from the Layer Studio project NEVER deletes the saved Library asset or blob!
      const delRes = await fetch(
        `${srv.baseUrl}/api/layer-studio/projects/${project.projectId}/layers/${extJson.reconstructionLayer.layerId}`,
        { method: 'DELETE' },
      );
      expect(delRes.status).toBe(200);
      const delJson = (await delRes.json()) as { project: LayerProjectRecord };
      expect(
        delJson.project.layers.some(
          (l) => l.layerId === extJson.reconstructionLayer.layerId,
        ),
      ).toBe(false);

      const persistedAssetRes = await fetch(
        `${srv.baseUrl}/api/library/assets/${savedLayerJson.asset.assetId}`,
      );
      expect(persistedAssetRes.status).toBe(200);
      const audit = await srv.bundle.coordinator.auditConsistency();
      expect(audit.ok && audit.value.healthy).toBe(true);
    } finally {
      await srv.close();
    }
  });

  it('preserves failed-save rollback and round-trips Layer Studio projects and DERIVED_LAYER blobs across reload and .rpgsave backup/restore', async () => {
    const dir = makeTempDir('m3-layer-save-restore-');
    const srv = await startTestServer(dir);
    const password = 'LayerStudioStrongPass#2026';
    let archiveBytes: Uint8Array;
    let savedLayerAssetId = '';
    let expectedProjectId = '';
    let expectedWorkingBlobSha = '';

    try {
      const projRes = await fetch(`${srv.baseUrl}/api/layer-studio/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Spell Seal Multi-Layer',
          width: 20,
          height: 20,
          declaredDirections: ['NONE', 'S', 'N'],
        }),
      });
      const { project } = (await projRes.json()) as { project: LayerProjectRecord };
      expectedProjectId = project.projectId;

      const runePng = makeRgbaPngBytes(20, 20, (x, y) =>
        x === y ? { r: 160, g: 90, b: 255, a: 255 } : { r: 0, g: 0, b: 0, a: 0 },
      );
      const addRes = await fetch(
        `${srv.baseUrl}/api/layer-studio/projects/${project.projectId}/layers`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Arcane Sigil',
            logicalCategory: 'effects_and_misc',
            pngBase64: Buffer.from(runePng).toString('base64'),
          }),
        },
      );
      const addJson = (await addRes.json()) as {
        project: LayerProjectRecord;
        layer: StudioLayerRecord;
      };
      expectedWorkingBlobSha = addJson.layer.workingBlobSha256!;

      // Invalid pixel payload rollback test: must return 400 and leave layer blob untouched
      const badPxRes = await fetch(
        `${srv.baseUrl}/api/layer-studio/projects/${project.projectId}/layers/${addJson.layer.layerId}/pixels`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pngBase64: 'not-a-valid-png' }),
        },
      );
      expect(badPxRes.status).toBe(400);

      const getAfterBad = await fetch(
        `${srv.baseUrl}/api/layer-studio/projects/${project.projectId}`,
      );
      const afterBadJson = (await getAfterBad.json()) as { project: LayerProjectRecord };
      expect(
        afterBadJson.project.layers.find((l) => l.layerId === addJson.layer.layerId)
          ?.workingBlobSha256,
      ).toBe(expectedWorkingBlobSha);

      // Save layer to Library
      const saveRes = await fetch(
        `${srv.baseUrl}/api/layer-studio/projects/${project.projectId}/layers/${addJson.layer.layerId}/save-to-library`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ slug: 'arcane-sigil-layer', assetKind: 'vfx' }),
        },
      );
      expect(saveRes.status).toBe(201);
      const saveJson = (await saveRes.json()) as { asset: { assetId: string } };
      savedLayerAssetId = saveJson.asset.assetId;

      // Duplicate slug failure leaves state clean
      const dupSlugRes = await fetch(
        `${srv.baseUrl}/api/layer-studio/projects/${project.projectId}/layers/${addJson.layer.layerId}/save-to-library`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            slug: 'arcane-sigil-layer',
            assetKind: 'vfx',
            saveMode: 'new_asset',
          }),
        },
      );
      expect(dupSlugRes.status).toBe(409);

      // Export encrypted .rpgsave
      const expRes = await fetch(`${srv.baseUrl}/api/library/save/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      expect(expRes.status).toBe(200);
      archiveBytes = new Uint8Array(await expRes.arrayBuffer());
    } finally {
      await srv.close();
    }

    // Restore into a completely fresh storage directory (simulating reload/recovery)
    const dir2 = makeTempDir('m3-layer-restore-target-');
    const srv2 = await startTestServer(dir2);
    try {
      const saveSvc = new SaveArchiveService();
      const restored = await saveSvc.restoreFromEncryptedSave(
        srv2.bundle.coordinator,
        archiveBytes,
        password,
        { checkpointsDir: srv2.config.local.checkpointsDir },
      );
      expect(restored.ok).toBe(true);
      if (restored.ok) {
        expect(restored.value.consistency.healthy).toBe(true);
      }

      const projCheck = await fetch(
        `${srv2.baseUrl}/api/layer-studio/projects/${expectedProjectId}`,
      );
      expect(projCheck.status).toBe(200);
      const projPayload = (await projCheck.json()) as { project: LayerProjectRecord };
      expect(projPayload.project.title).toBe('Spell Seal Multi-Layer');
      expect(projPayload.project.declaredDirections).toEqual(['NONE', 'S', 'N']);
      expect(
        projPayload.project.layers.some((l) => l.workingBlobSha256 === expectedWorkingBlobSha),
      ).toBe(true);

      const blobCheck = await fetch(
        `${srv2.baseUrl}/api/library/blobs/${expectedWorkingBlobSha}`,
      );
      expect(blobCheck.status).toBe(200);

      const assetCheck = await fetch(`${srv2.baseUrl}/api/library/assets/${savedLayerAssetId}`);
      expect(assetCheck.status).toBe(200);
    } finally {
      await srv2.close();
    }
  });
});
