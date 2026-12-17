import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { createStudioServerApp } from '../server.ts';
import { BlobReferenceSchema, BlobRoleSchema } from '../src/contracts/index.ts';
import { LibraryQueryService, LibraryWorkflowService } from '../src/library/index.ts';
import {
  applyEraserStroke,
  applyPencilStroke,
  clearSelectionPixels,
  createPixelBuffer,
  createPixelHistory,
  drawLineOnBuffer,
  drawRectangleOnBuffer,
  floodFillOnBuffer,
  getPixel,
  inspectPixelBufferAlpha,
  isBufferDirty,
  markHistorySaved,
  normalizeRect,
  pushHistorySnapshot,
  redoPixelHistory,
  setPixelRaw,
  undoPixelHistory,
  writePixelWithAlphaPolicy,
} from '../src/pixel-editor/index.ts';
import {
  RPG_SAVE_APP_ID,
  RPG_SAVE_MAGIC,
  SaveArchiveService,
  computeSha256Hex,
  createLocalStorageAdapters,
  parsePngDimensions,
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

function buildValidRgbaPng(
  width: number,
  height: number,
  fill: { r: number; g: number; b: number; a: number } = { r: 0, g: 0, b: 0, a: 0 },
): Uint8Array {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowBytes = 1 + width * 4;
  const raw = Buffer.alloc(rowBytes * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowBytes;
    raw[rowStart] = 0; // filter None
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 4;
      raw[px] = fill.r;
      raw[px + 1] = fill.g;
      raw[px + 2] = fill.b;
      raw[px + 3] = fill.a;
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
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      bundle.close();
    },
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('M3 Stage 1 — Shared Pixel Editor Core Engine', () => {
  it('supports arbitrary non-square dimensions with transparent background and exact pixel placement', () => {
    const buf = createPixelBuffer(17, 13);
    expect(buf.width).toBe(17);
    expect(buf.height).toBe(13);
    expect(getPixel(buf, 0, 0)).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(getPixel(buf, 16, 12)).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(getPixel(buf, 17, 0)).toBeNull();

    const painted = applyPencilStroke(
      buf,
      [{ x: 2, y: 3 }, { x: 5, y: 3 }],
      { r: 220, g: 40, b: 60, a: 255 },
      1,
      { sourceAlphaProfile: 'binary_pixel_art', preserveBinaryAlpha: true },
    );
    expect(getPixel(painted, 2, 3)).toEqual({ r: 220, g: 40, b: 60, a: 255 });
    expect(getPixel(painted, 3, 3)).toEqual({ r: 220, g: 40, b: 60, a: 255 });
    expect(getPixel(painted, 4, 3)).toEqual({ r: 220, g: 40, b: 60, a: 255 });
    expect(getPixel(painted, 5, 3)).toEqual({ r: 220, g: 40, b: 60, a: 255 });
    expect(getPixel(painted, 3, 2)).toEqual({ r: 0, g: 0, b: 0, a: 0 });
  });

  it('implements eraser, Bresenham line, outline/filled rectangle, flood fill, and selection clearing', () => {
    let buf = createPixelBuffer(10, 10);

    // Line from (1,1) to (4,4)
    buf = drawLineOnBuffer(buf, 1, 1, 4, 4, { r: 10, g: 20, b: 30, a: 255 }, 1);
    expect(getPixel(buf, 2, 2)).toEqual({ r: 10, g: 20, b: 30, a: 255 });
    expect(getPixel(buf, 4, 4)).toEqual({ r: 10, g: 20, b: 30, a: 255 });

    // Outline rectangle (5,1) -> (8,4)
    buf = drawRectangleOnBuffer(buf, 5, 1, 8, 4, { r: 255, g: 255, b: 0, a: 255 }, 1, false);
    expect(getPixel(buf, 5, 1)).toEqual({ r: 255, g: 255, b: 0, a: 255 });
    expect(getPixel(buf, 8, 4)).toEqual({ r: 255, g: 255, b: 0, a: 255 });
    expect(getPixel(buf, 6, 2)).toEqual({ r: 0, g: 0, b: 0, a: 0 }); // interior hollow

    // Flood fill inside the outline rectangle
    buf = floodFillOnBuffer(buf, 6, 2, { r: 0, g: 200, b: 100, a: 255 });
    expect(getPixel(buf, 6, 2)).toEqual({ r: 0, g: 200, b: 100, a: 255 });
    expect(getPixel(buf, 7, 3)).toEqual({ r: 0, g: 200, b: 100, a: 255 });
    // Outside rectangle remains transparent
    expect(getPixel(buf, 9, 9)).toEqual({ r: 0, g: 0, b: 0, a: 0 });

    // Eraser zeros pixel back to (0,0,0,0)
    buf = applyEraserStroke(buf, [{ x: 6, y: 2 }], 1);
    expect(getPixel(buf, 6, 2)).toEqual({ r: 0, g: 0, b: 0, a: 0 });

    // Selection clips rectangle and clearSelectionPixels clears only inside selection
    const sel = normalizeRect(5, 1, 6, 2, buf.width, buf.height);
    expect(sel).toEqual({ x: 5, y: 1, width: 2, height: 2 });
    const cleared = clearSelectionPixels(buf, sel);
    expect(getPixel(cleared, 5, 1)).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(getPixel(cleared, 8, 4)).toEqual({ r: 255, g: 255, b: 0, a: 255 });
  });

  it('preserves semi-transparent antialiased RGBA pixels without forcing binary alpha', () => {
    const rgbaBuf = createPixelBuffer(8, 8);
    writePixelWithAlphaPolicy(
      rgbaBuf,
      2,
      2,
      { r: 100, g: 150, b: 250, a: 128 },
      { sourceAlphaProfile: 'antialiased_rgba', preserveBinaryAlpha: false },
    );
    const px = getPixel(rgbaBuf, 2, 2)!;
    expect(px.a).toBe(128);
    expect(px.r).toBe(100);
    expect(px.g).toBe(150);
    expect(px.b).toBe(250);

    const summary = inspectPixelBufferAlpha(rgbaBuf, 'antialiased_rgba');
    expect(summary.semiTransparentPixels).toBe(1);
    expect(summary.hasTransparency).toBe(true);
    expect(summary.hasSemiTransparency).toBe(true);
    expect(summary.effectiveAlphaProfile).toBe('antialiased_rgba');

    // Binary pixel art snaps semi-transparent strokes when preserveBinaryAlpha is true
    const binBuf = createPixelBuffer(4, 4);
    writePixelWithAlphaPolicy(
      binBuf,
      1,
      1,
      { r: 255, g: 0, b: 0, a: 180 },
      { sourceAlphaProfile: 'binary_pixel_art', preserveBinaryAlpha: true },
    );
    expect(getPixel(binBuf, 1, 1)?.a).toBe(255);
    expect(inspectPixelBufferAlpha(binBuf, 'binary_pixel_art').effectiveAlphaProfile).toBe(
      'binary_pixel_art',
    );

    // If semi-transparent pixel is introduced explicitly, alpha inspection reports antialiased_rgba
    setPixelRaw(binBuf, 0, 0, { r: 255, g: 255, b: 255, a: 64 });
    expect(inspectPixelBufferAlpha(binBuf, 'binary_pixel_art').effectiveAlphaProfile).toBe(
      'antialiased_rgba',
    );
  });

  it('maintains undo/redo stacks and dirty state accurately', () => {
    const v0 = createPixelBuffer(6, 6);
    let history = createPixelHistory(v0, 20);
    expect(isBufferDirty(history, v0)).toBe(false);

    const v1 = applyPencilStroke(v0, [{ x: 1, y: 1 }], { r: 255, g: 0, b: 0, a: 255 }, 1);
    history = pushHistorySnapshot(history, v0, v1);
    expect(isBufferDirty(history, v1)).toBe(true);

    const v2 = applyPencilStroke(v1, [{ x: 2, y: 2 }], { r: 0, g: 255, b: 0, a: 255 }, 1);
    history = pushHistorySnapshot(history, v1, v2);

    const undone1 = undoPixelHistory(history, v2);
    expect(getPixel(undone1.buffer, 2, 2)).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(getPixel(undone1.buffer, 1, 1)).toEqual({ r: 255, g: 0, b: 0, a: 255 });

    const undone2 = undoPixelHistory(undone1.history, undone1.buffer);
    expect(isBufferDirty(undone2.history, undone2.buffer)).toBe(false);

    const redone1 = redoPixelHistory(undone2.history, undone2.buffer);
    expect(getPixel(redone1.buffer, 1, 1)).toEqual({ r: 255, g: 0, b: 0, a: 255 });
    history = markHistorySaved(redone1.history, redone1.buffer);
    expect(isBufferDirty(history, redone1.buffer)).toBe(false);
  });

  it('parses valid PNG IHDR dimensions and rejects spoofed headers', () => {
    const validPng = buildValidRgbaPng(19, 27, { r: 10, g: 20, b: 30, a: 255 });
    expect(parsePngDimensions(validPng)).toEqual({ width: 19, height: 27 });

    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    expect(parsePngDimensions(fakePng)).toBeNull();
  });
});

describe('M3 Stage 1 — Non-Destructive Library Save & Express Endpoints', () => {
  it('creates ORIGINAL PNG asset, preserves original immutability across derived pixel_edit saves, and enforces PENDING governance', async () => {
    const dir = makeTempDir('rpg-m3-s1-http-');
    const srv = await startTestServer(dir);
    try {
      const originalPng = buildValidRgbaPng(17, 13, { r: 40, g: 80, b: 120, a: 255 });
      const originalSha = computeSha256Hex(originalPng);

      // 1. Create ORIGINAL asset via POST /api/library/assets
      const createRes = await fetch(`${srv.baseUrl}/api/library/assets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: 'custom-lantern-prop',
          assetKind: 'prop',
          logicalCategory: 'dungeon_prop',
          alphaProfile: 'binary_pixel_art',
          pngBase64: Buffer.from(originalPng).toString('base64'),
          notes: 'Initial 17x13 lantern canvas',
        }),
      });
      expect(createRes.status).toBe(201);
      const createdJson = (await createRes.json()) as {
        ok: true;
        asset: { assetId: string; currentPreferredVersionId: string };
        version: {
          versionId: string;
          semver: string;
          versionRelationships: {
            versionClass: string;
            derivationOperation: string;
            sourceBlobSha256: string;
          };
          metrics: { originalSourceDimensions: { width: number; height: number } };
        };
      };
      expect(createdJson.version.versionRelationships.versionClass).toBe('ORIGINAL');
      expect(createdJson.version.versionRelationships.derivationOperation).toBe('upload');
      expect(createdJson.version.versionRelationships.sourceBlobSha256).toBe(originalSha);
      expect(createdJson.version.metrics.originalSourceDimensions).toEqual({ width: 17, height: 13 });

      const assetId = createdJson.asset.assetId;
      const originalVersionId = createdJson.version.versionId;

      // Grant technical validation + editorial approval on v1 to verify derived v2 NEVER inherits them
      const workflow = new LibraryWorkflowService({
        repository: srv.bundle.repository,
        blobStore: srv.bundle.blobStore,
      });
      const techPass = await workflow.recordTechnicalValidation(assetId, originalVersionId, {
        status: 'PASSED',
        assetTechnicalReport: { advisory: false, findings: [] },
        animationQAReport: null,
        validatorVersion: 'qa-1.0.0',
        validatedAt: '2026-12-11T02:55:00.000Z',
        evidence: {},
      });
      expect(techPass.ok).toBe(true);
      const edApprove = await workflow.decideEditorialApproval({
        assetId,
        versionId: originalVersionId,
        decision: 'APPROVE',
        reviewerId: 'lead-artist',
        policyVersion: 'policy-v1',
        decidedAt: '2026-12-11T02:56:00.000Z',
      });
      expect(edApprove.ok).toBe(true);

      // 2. Read original blob via GET /api/library/blobs/:sha256
      const blobRes = await fetch(`${srv.baseUrl}/api/library/blobs/${originalSha}`);
      expect(blobRes.status).toBe(200);
      expect(blobRes.headers.get('content-type')).toContain('image/png');
      expect(blobRes.headers.get('x-content-type-options')).toBe('nosniff');
      const fetchedBytes = new Uint8Array(await blobRes.arrayBuffer());
      expect(computeSha256Hex(fetchedBytes)).toBe(originalSha);

      // 3. Save a pixel edit (introducing antialiased RGBA alpha=128) via POST /api/library/assets/:assetId/versions/pixel-edit
      const editedPng = buildValidRgbaPng(17, 13, { r: 220, g: 140, b: 40, a: 128 });
      const editedSha = computeSha256Hex(editedPng);
      const editRes = await fetch(
        `${srv.baseUrl}/api/library/assets/${encodeURIComponent(assetId)}/versions/pixel-edit`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            parentVersionId: originalVersionId,
            alphaProfile: 'antialiased_rgba',
            pngBase64: Buffer.from(editedPng).toString('base64'),
            notes: 'Added semi-transparent glow pixels',
          }),
        },
      );
      expect(editRes.status).toBe(201);
      const editJson = (await editRes.json()) as {
        ok: true;
        asset: { currentPreferredVersionId: string };
        version: {
          versionId: string;
          semver: string;
          alphaProfile: string;
          versionRelationships: {
            versionClass: string;
            derivationOperation: string;
            parentVersionId: string;
            rootOriginalVersionId: string;
            sourceBlobSha256: string;
          };
          records: {
            technicalValidation: { status: string };
            editorialApproval: { status: string; versionId: string };
            runtimeCompatibility: Record<string, unknown>;
            assetExportVerifications: Record<string, unknown>;
          };
        };
      };

      expect(editJson.version.versionId).not.toBe(originalVersionId);
      expect(editJson.version.semver).toBe('0.1.1');
      expect(editJson.version.alphaProfile).toBe('antialiased_rgba');
      expect(editJson.version.versionRelationships.versionClass).toBe('WORKING_COPY');
      expect(editJson.version.versionRelationships.derivationOperation).toBe('pixel_edit');
      expect(editJson.version.versionRelationships.parentVersionId).toBe(originalVersionId);
      expect(editJson.version.versionRelationships.rootOriginalVersionId).toBe(originalVersionId);
      expect(editJson.version.versionRelationships.sourceBlobSha256).toBe(editedSha);
      expect(editJson.asset.currentPreferredVersionId).toBe(editJson.version.versionId);

      // Derived version MUST reset to PENDING governance
      expect(editJson.version.records.technicalValidation.status).toBe('PENDING');
      expect(editJson.version.records.editorialApproval.status).toBe('PENDING');
      expect(editJson.version.records.editorialApproval.versionId).toBe(editJson.version.versionId);
      expect(Object.keys(editJson.version.records.runtimeCompatibility)).toHaveLength(0);
      expect(Object.keys(editJson.version.records.assetExportVerifications)).toHaveLength(0);

      // 4. Verify original version & original blob remain immutable and untouched
      const v1Still = await srv.bundle.repository.getVersion(assetId, originalVersionId);
      expect(v1Still.ok).toBe(true);
      expect(v1Still.ok && v1Still.value?.versionRelationships.sourceBlobSha256).toBe(originalSha);
      expect(v1Still.ok && v1Still.value?.records.editorialApproval.status).toBe('APPROVED');

      const originalBlobAfter = await srv.bundle.blobStore.getBlob(originalSha);
      expect(originalBlobAfter.ok).toBe(true);
      expect(originalBlobAfter.ok && computeSha256Hex(originalBlobAfter.value.bytes)).toBe(originalSha);
      const originalMetaAfter = await srv.bundle.blobStore.getBlobMetadata(originalSha);
      expect(originalMetaAfter.ok && originalMetaAfter.value?.role).toBe('ORIGINAL');
      const editedMetaAfter = await srv.bundle.blobStore.getBlobMetadata(editedSha);
      expect(editedMetaAfter.ok && editedMetaAfter.value?.role).toBe('CANONICAL_ARTWORK');

      // 5. Verify chained v3 derivation keeps rootOriginalVersionId = v1 while parentVersionId = v2
      const thirdPng = buildValidRgbaPng(17, 13, { r: 255, g: 255, b: 255, a: 255 });
      const edit2Res = await fetch(
        `${srv.baseUrl}/api/library/assets/${encodeURIComponent(assetId)}/versions/pixel-edit`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            parentVersionId: editJson.version.versionId,
            pngBase64: Buffer.from(thirdPng).toString('base64'),
          }),
        },
      );
      expect(edit2Res.status).toBe(201);
      const edit2Json = (await edit2Res.json()) as {
        version: {
          semver: string;
          versionRelationships: { parentVersionId: string; rootOriginalVersionId: string };
        };
      };
      expect(edit2Json.version.semver).toBe('0.1.2');
      expect(edit2Json.version.versionRelationships.parentVersionId).toBe(editJson.version.versionId);
      expect(edit2Json.version.versionRelationships.rootOriginalVersionId).toBe(originalVersionId);

      // 6. Consistency & Reference Audits remain clean
      const consistency = await srv.bundle.coordinator.auditConsistency();
      expect(consistency.ok && consistency.value.healthy).toBe(true);

      const query = new LibraryQueryService({
        repository: srv.bundle.repository,
        blobStore: srv.bundle.blobStore,
      });
      const refAudit = await query.auditLibraryReferences();
      expect(refAudit.ok && refAudit.value.healthy).toBe(true);
    } finally {
      await srv.close();
    }
  });

  it('rejects invalid PNG payloads, invalid SHA digests, and missing parents cleanly without corrupting Library', async () => {
    const dir = makeTempDir('rpg-m3-s1-err-');
    const srv = await startTestServer(dir);
    try {
      const basePng = buildValidRgbaPng(12, 12, { r: 0, g: 128, b: 255, a: 255 });
      const createRes = await fetch(`${srv.baseUrl}/api/library/assets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: 'rollback-check-sprite',
          assetKind: 'ui_icon',
          logicalCategory: 'icon',
          pngBase64: Buffer.from(basePng).toString('base64'),
        }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as {
        asset: { assetId: string };
        version: { versionId: string };
      };

      // Reject invalid base64 / non-PNG payload
      const badPngRes = await fetch(
        `${srv.baseUrl}/api/library/assets/${encodeURIComponent(created.asset.assetId)}/versions/pixel-edit`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            parentVersionId: created.version.versionId,
            pngBase64: Buffer.from('not-a-valid-png').toString('base64'),
          }),
        },
      );
      expect(badPngRes.status).toBe(400);

      // Reject missing parentVersionId
      const missingParentRes = await fetch(
        `${srv.baseUrl}/api/library/assets/${encodeURIComponent(created.asset.assetId)}/versions/pixel-edit`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            parentVersionId: 'ver-does-not-exist',
            pngBase64: Buffer.from(basePng).toString('base64'),
          }),
        },
      );
      expect(missingParentRes.status).toBe(404);

      // Reject path-traversal / invalid sha256 blob read
      const badShaRes = await fetch(`${srv.baseUrl}/api/library/blobs/not-a-sha256`);
      expect(badShaRes.status).toBe(400);

      // Existing version history remains untouched (still 1 version, library healthy)
      const versions = await srv.bundle.repository.listVersions(created.asset.assetId);
      expect(versions.ok && versions.value).toHaveLength(1);
      const consistency = await srv.bundle.coordinator.auditConsistency();
      expect(consistency.ok && consistency.value.healthy).toBe(true);
    } finally {
      await srv.close();
    }
  });
});

function createStorageBundle(prefix: string) {
  const dir = makeTempDir(prefix);
  const config = resolveStorageConfig({
    RPG_EXECUTION_MODE: 'local',
    RPG_STORAGE_BACKEND: 'local_sqlite_fs',
    RPG_LOCAL_SQLITE_PATH: path.join(dir, 'library.db'),
    RPG_LOCAL_BLOB_DIR: path.join(dir, 'blobs'),
    RPG_LOCAL_CHECKPOINTS_DIR: path.join(dir, 'checkpoints'),
  });
  const bundle = createLocalStorageAdapters(config);
  return { dir, config, bundle };
}

function decryptOuterSaveEntries(
  archiveBytes: Uint8Array,
  password: string,
): Map<string, Uint8Array> {
  const buf = Buffer.from(archiveBytes);
  const headerLen = buf.readUInt32BE(RPG_SAVE_MAGIC.byteLength);
  const headerEnd = RPG_SAVE_MAGIC.byteLength + 4 + headerLen;
  const header = JSON.parse(buf.subarray(RPG_SAVE_MAGIC.byteLength + 4, headerEnd).toString('utf8')) as {
    formatVersion: number;
    appId: string;
    minCompatibleSchemaVersion: number;
    createdAt: string;
    kdf: { saltHex: string; N: number; r: number; p: number; keyLen: number };
    cipher: { ivHex: string; authTagHex: string; compression: 'gzip' };
  };
  const key = crypto.scryptSync(password, Buffer.from(header.kdf.saltHex, 'hex'), header.kdf.keyLen, {
    N: header.kdf.N,
    r: header.kdf.r,
    p: header.kdf.p,
    maxmem: 64 * 1024 * 1024,
  });
  const aad = Buffer.from(
    JSON.stringify({
      formatVersion: header.formatVersion,
      appId: header.appId,
      minCompatibleSchemaVersion: header.minCompatibleSchemaVersion,
      createdAt: header.createdAt,
      kdf: header.kdf,
      ivHex: header.cipher.ivHex,
      compression: header.cipher.compression,
    }),
    'utf8',
  );
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(header.cipher.ivHex, 'hex'));
  decipher.setAAD(aad);
  decipher.setAuthTag(Buffer.from(header.cipher.authTagHex, 'hex'));
  const compressed = Buffer.concat([decipher.update(buf.subarray(headerEnd)), decipher.final()]);
  const bundle = zlib.gunzipSync(compressed);
  const indexLen = bundle.readUInt32BE(0);
  const index = JSON.parse(bundle.subarray(4, 4 + indexLen).toString('utf8')) as Array<{
    path: string;
    offset: number;
    byteLength: number;
  }>;
  const payload = bundle.subarray(4 + indexLen);
  const entries = new Map<string, Uint8Array>();
  for (const item of index) {
    entries.set(item.path, new Uint8Array(payload.subarray(item.offset, item.offset + item.byteLength)));
  }
  return entries;
}

function reencryptSaveEntries(entries: Map<string, Uint8Array>, password: string): Uint8Array {
  const index: Array<{ path: string; offset: number; byteLength: number }> = [];
  let total = 0;
  const ordered = Array.from(entries.entries());
  for (const [entryPath, bytes] of ordered) {
    index.push({ path: entryPath, offset: total, byteLength: bytes.byteLength });
    total += bytes.byteLength;
  }
  const idxBuf = Buffer.from(JSON.stringify(index), 'utf8');
  const rawBundle = Buffer.allocUnsafe(4 + idxBuf.byteLength + total);
  rawBundle.writeUInt32BE(idxBuf.byteLength, 0);
  idxBuf.copy(rawBundle, 4);
  let cursor = 4 + idxBuf.byteLength;
  for (const [, bytes] of ordered) {
    Buffer.from(bytes).copy(rawBundle, cursor);
    cursor += bytes.byteLength;
  }
  const compressed = zlib.gzipSync(rawBundle);
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const kdf = { algorithm: 'scrypt' as const, saltHex: salt.toString('hex'), N: 16384, r: 8, p: 1, keyLen: 32 as const };
  const key = crypto.scryptSync(password, salt, 32, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: 64 * 1024 * 1024 });
  const createdAt = new Date().toISOString();
  const headerCore = {
    formatVersion: 1,
    appId: RPG_SAVE_APP_ID,
    minCompatibleSchemaVersion: 1,
    createdAt,
    kdf,
    ivHex: iv.toString('hex'),
    compression: 'gzip' as const,
  };
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(JSON.stringify(headerCore), 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const headerBytes = Buffer.from(
    JSON.stringify({
      formatVersion: 1,
      appId: RPG_SAVE_APP_ID,
      minCompatibleSchemaVersion: 1,
      createdAt,
      kdf,
      cipher: {
        algorithm: 'aes-256-gcm',
        ivHex: iv.toString('hex'),
        authTagHex: authTag.toString('hex'),
        compression: 'gzip',
      },
    }),
    'utf8',
  );
  const hdrLen = Buffer.alloc(4);
  hdrLen.writeUInt32BE(headerBytes.byteLength, 0);
  return new Uint8Array(Buffer.concat([RPG_SAVE_MAGIC, hdrLen, headerBytes, ciphertext]));
}

describe('M3 Stage 1 — CANONICAL_ARTWORK Role Addition & Compatibility', () => {
  it('accepts CANONICAL_ARTWORK alongside all M2 blob roles and rejects unknown roles in schema and BlobStore', async () => {
    const validRoles = [
      'ORIGINAL',
      'CANONICAL_FRAME',
      'CANONICAL_SOURCE_SHEET',
      'CANONICAL_ARTWORK',
      'DERIVED_LAYER',
      'EXPORT_ATLAS',
    ] as const;
    for (const role of validRoles) {
      expect(BlobRoleSchema.safeParse(role).success).toBe(true);
    }

    expect(BlobRoleSchema.safeParse('UNKNOWN_ROLE').success).toBe(false);
    expect(BlobRoleSchema.safeParse('canonical_artwork').success).toBe(false);

    const png = buildValidRgbaPng(8, 8, { r: 10, g: 20, b: 30, a: 255 });
    const sha = computeSha256Hex(png);
    expect(
      BlobReferenceSchema.safeParse({
        sha256: sha,
        byteLength: png.byteLength,
        mimeType: 'image/png',
        role: 'CANONICAL_ARTWORK',
        createdAt: '2026-12-11T03:00:00.000Z',
      }).success,
    ).toBe(true);
    expect(
      BlobReferenceSchema.safeParse({
        sha256: sha,
        byteLength: png.byteLength,
        mimeType: 'image/png',
        role: 'BOGUS_ROLE',
        createdAt: '2026-12-11T03:00:00.000Z',
      }).success,
    ).toBe(false);

    const { bundle } = createStorageBundle('rpg-m3-role-store-');
    try {
      const badPut = await bundle.blobStore.putImmutableBlob({
        bytes: png,
        mimeType: 'image/png',
        role: 'BOGUS_ROLE' as unknown as 'CANONICAL_ARTWORK',
      });
      expect(badPut.ok).toBe(false);
      if (!badPut.ok) {
        expect(badPut.error.code).toBe('VALIDATION_CONTRACT_ERROR');
      }
    } finally {
      bundle.close();
    }
  });

  it('protects CANONICAL_ARTWORK blobs against deletion with IMMUTABLE_BLOB_CONFLICT while keeping EXPORT_ATLAS deletable', async () => {
    const { bundle } = createStorageBundle('rpg-m3-role-protect-');
    try {
      const artPng = buildValidRgbaPng(10, 10, { r: 90, g: 140, b: 220, a: 255 });
      const putArt = await bundle.blobStore.putImmutableBlob({
        bytes: artPng,
        mimeType: 'image/png',
        role: 'CANONICAL_ARTWORK',
      });
      expect(putArt.ok).toBe(true);
      if (!putArt.ok) throw putArt.error;

      const delProtected = await bundle.blobStore.deleteDerivedExportBlob(putArt.value.sha256);
      expect(delProtected.ok).toBe(false);
      if (!delProtected.ok) {
        expect(delProtected.error.code).toBe('IMMUTABLE_BLOB_CONFLICT');
      }

      const meta = await bundle.blobStore.getBlobMetadata(putArt.value.sha256);
      expect(meta.ok).toBe(true);
      if (meta.ok) {
        expect(meta.value?.role).toBe('CANONICAL_ARTWORK');
      }

      const atlasPng = buildValidRgbaPng(12, 12, { r: 20, g: 30, b: 40, a: 255 });
      const putAtlas = await bundle.blobStore.putImmutableBlob({
        bytes: atlasPng,
        mimeType: 'image/png',
        role: 'EXPORT_ATLAS',
      });
      expect(putAtlas.ok).toBe(true);
      if (!putAtlas.ok) throw putAtlas.error;

      const delAtlas = await bundle.blobStore.deleteDerivedExportBlob(putAtlas.value.sha256);
      expect(delAtlas.ok).toBe(true);
    } finally {
      bundle.close();
    }
  });

  it('persists derived pixel edits with CANONICAL_ARTWORK role while preserving ORIGINAL immutability and legacy CANONICAL_FRAME compatibility', async () => {
    const { bundle } = createStorageBundle('rpg-m3-role-persist-');
    try {
      const workflow = new LibraryWorkflowService({
        repository: bundle.repository,
        blobStore: bundle.blobStore,
      });

      const originalPng = buildValidRgbaPng(16, 16, { r: 30, g: 60, b: 90, a: 255 });
      const originalSha = computeSha256Hex(originalPng);
      const created = await workflow.createOriginalPngAsset({
        slug: 'shield-emblem',
        assetKind: 'equipment',
        logicalCategory: 'shield',
        pngBytes: originalPng,
        alphaProfile: 'binary_pixel_art',
        createdAt: '2026-12-11T03:01:00.000Z',
      });
      expect(created.ok).toBe(true);
      if (!created.ok) throw created.error;

      const editedPng = buildValidRgbaPng(16, 16, { r: 240, g: 180, b: 60, a: 180 });
      const editedSha = computeSha256Hex(editedPng);
      const derived = await workflow.savePixelEditVersion({
        assetId: created.value.asset.assetId,
        parentVersionId: created.value.version.versionId,
        pngBytes: editedPng,
        alphaProfile: 'antialiased_rgba',
        createdAt: '2026-12-11T03:02:00.000Z',
      });
      expect(derived.ok).toBe(true);
      if (!derived.ok) throw derived.error;

      // Derived blob uses CANONICAL_ARTWORK in both FS metadata and SQLite blob_refs
      expect(derived.value.storedBlobs).toHaveLength(1);
      expect(derived.value.storedBlobs[0]?.metadata.role).toBe('CANONICAL_ARTWORK');

      const origMeta = await bundle.blobStore.getBlobMetadata(originalSha);
      expect(origMeta.ok && origMeta.value?.role).toBe('ORIGINAL');
      const derivedMeta = await bundle.blobStore.getBlobMetadata(editedSha);
      expect(derivedMeta.ok && derivedMeta.value?.role).toBe('CANONICAL_ARTWORK');

      const refs = bundle.repository.listBlobRefs();
      const bySha = new Map(refs.map((r) => [r.sha256, r.role]));
      expect(bySha.get(originalSha)).toBe('ORIGINAL');
      expect(bySha.get(editedSha)).toBe('CANONICAL_ARTWORK');

      // Neither ORIGINAL nor CANONICAL_ARTWORK blob can be deleted
      const delOrig = await bundle.blobStore.deleteDerivedExportBlob(originalSha);
      expect(!delOrig.ok && delOrig.error.code).toBe('IMMUTABLE_BLOB_CONFLICT');
      const delDerived = await bundle.blobStore.deleteDerivedExportBlob(editedSha);
      expect(!delDerived.ok && delDerived.error.code).toBe('IMMUTABLE_BLOB_CONFLICT');

      // Legacy CANONICAL_FRAME asset/blob remains compatible alongside CANONICAL_ARTWORK
      const frameOriginalPng = buildValidRgbaPng(16, 16, { r: 100, g: 50, b: 150, a: 255 });
      const frameOriginalSha = computeSha256Hex(frameOriginalPng);
      const frameCreated = await workflow.createOriginalPngAsset({
        slug: 'legacy-walk-frame',
        assetKind: 'character_body',
        logicalCategory: 'hero',
        pngBytes: frameOriginalPng,
        createdAt: '2026-12-11T03:03:00.000Z',
      });
      expect(frameCreated.ok).toBe(true);
      if (!frameCreated.ok) throw frameCreated.error;

      const frameDerivedPng = buildValidRgbaPng(16, 16, { r: 110, g: 60, b: 160, a: 255 });
      const frameDerivedSha = computeSha256Hex(frameDerivedPng);
      const frameVersion = {
        ...frameCreated.value.version,
        versionId: 'ver-legacy-frame-v2',
        semver: '0.1.1',
        versionRelationships: {
          ...frameCreated.value.version.versionRelationships,
          versionClass: 'CANDIDATE' as const,
          derivationOperation: 'grid_normalization' as const,
          parentVersionId: frameCreated.value.version.versionId,
          rootOriginalVersionId: frameCreated.value.version.versionId,
          sourceBlobSha256: frameDerivedSha,
          createdAt: '2026-12-11T03:04:00.000Z',
        },
        records: {
          ...frameCreated.value.version.records,
          editorialApproval: {
            ...frameCreated.value.version.records.editorialApproval,
            status: 'PENDING' as const,
            versionId: 'ver-legacy-frame-v2',
          },
          runtimeCompatibility: {},
          assetExportVerifications: {},
        },
      };
      const frameAppend = await bundle.coordinator.appendVersionWithBlobs({
        assetId: frameCreated.value.asset.assetId,
        version: frameVersion,
        blobs: [{ bytes: frameDerivedPng, mimeType: 'image/png', role: 'CANONICAL_FRAME' }],
        setAsPreferred: true,
      });
      expect(frameAppend.ok).toBe(true);

      const frameMeta = await bundle.blobStore.getBlobMetadata(frameDerivedSha);
      expect(frameMeta.ok && frameMeta.value?.role).toBe('CANONICAL_FRAME');
      const origFrameMeta = await bundle.blobStore.getBlobMetadata(frameOriginalSha);
      expect(origFrameMeta.ok && origFrameMeta.value?.role).toBe('ORIGINAL');

      const audit = await bundle.coordinator.auditConsistency();
      expect(audit.ok && audit.value.healthy).toBe(true);
    } finally {
      bundle.close();
    }
  });

  it('round-trips CANONICAL_ARTWORK and CANONICAL_FRAME through RPGSAVE1 export/inspect/restore and fails safely on unknown roles', async () => {
    const src = createStorageBundle('rpg-m3-save-src-');
    const dst = createStorageBundle('rpg-m3-save-dst-');
    const legacyOnlySrc = createStorageBundle('rpg-m3-save-legacy-src-');
    const legacyOnlyDst = createStorageBundle('rpg-m3-save-legacy-dst-');
    const saveService = new SaveArchiveService();

    try {
      const srcWorkflow = new LibraryWorkflowService({
        repository: src.bundle.repository,
        blobStore: src.bundle.blobStore,
      });

      // Asset 1: ORIGINAL + derived CANONICAL_ARTWORK via pixel edit
      const artOrigPng = buildValidRgbaPng(12, 14, { r: 20, g: 90, b: 180, a: 255 });
      const artOrigSha = computeSha256Hex(artOrigPng);
      const artCreated = await srcWorkflow.createOriginalPngAsset({
        slug: 'potion-icon',
        assetKind: 'ui_icon',
        logicalCategory: 'consumable',
        pngBytes: artOrigPng,
      });
      expect(artCreated.ok).toBe(true);
      if (!artCreated.ok) throw artCreated.error;

      const artEditPng = buildValidRgbaPng(12, 14, { r: 240, g: 50, b: 90, a: 200 });
      const artEditSha = computeSha256Hex(artEditPng);
      const artEdited = await srcWorkflow.savePixelEditVersion({
        assetId: artCreated.value.asset.assetId,
        parentVersionId: artCreated.value.version.versionId,
        pngBytes: artEditPng,
        alphaProfile: 'antialiased_rgba',
      });
      expect(artEdited.ok).toBe(true);

      // Asset 2: ORIGINAL + CANONICAL_FRAME in same archive
      const frameOrigPng = buildValidRgbaPng(24, 24, { r: 10, g: 120, b: 40, a: 255 });
      const frameCreated = await srcWorkflow.createOriginalPngAsset({
        slug: 'knight-idle',
        assetKind: 'character_body',
        logicalCategory: 'knight',
        pngBytes: frameOrigPng,
      });
      expect(frameCreated.ok).toBe(true);
      if (!frameCreated.ok) throw frameCreated.error;

      const frameCanonPng = buildValidRgbaPng(24, 24, { r: 20, g: 130, b: 50, a: 255 });
      const frameCanonSha = computeSha256Hex(frameCanonPng);
      const appendFrame = await src.bundle.coordinator.appendVersionWithBlobs({
        assetId: frameCreated.value.asset.assetId,
        version: {
          ...frameCreated.value.version,
          versionId: 'ver-knight-canon',
          semver: '1.0.0',
          versionRelationships: {
            ...frameCreated.value.version.versionRelationships,
            versionClass: 'CANDIDATE',
            derivationOperation: 'grid_normalization',
            parentVersionId: frameCreated.value.version.versionId,
            rootOriginalVersionId: frameCreated.value.version.versionId,
            sourceBlobSha256: frameCanonSha,
          },
          records: {
            ...frameCreated.value.version.records,
            editorialApproval: {
              ...frameCreated.value.version.records.editorialApproval,
              status: 'PENDING',
              versionId: 'ver-knight-canon',
            },
            runtimeCompatibility: {},
            assetExportVerifications: {},
          },
        },
        blobs: [{ bytes: frameCanonPng, mimeType: 'image/png', role: 'CANONICAL_FRAME' }],
        setAsPreferred: true,
      });
      expect(appendFrame.ok).toBe(true);

      // Export -> Inspect -> Restore into dst
      const password = 'Canonical-Artwork-RoundTrip-Password!';
      const exported = await saveService.exportEncryptedSave(src.bundle.coordinator, password);
      expect(exported.ok).toBe(true);
      if (!exported.ok) throw exported.error;

      expect(Buffer.from(exported.value.archiveBytes.subarray(0, 8)).toString('ascii')).toBe('RPGSAVE1');
      expect(exported.value.manifest.blobs.find((b) => b.sha256 === artEditSha)?.role).toBe('CANONICAL_ARTWORK');
      expect(exported.value.manifest.blobs.find((b) => b.sha256 === frameCanonSha)?.role).toBe('CANONICAL_FRAME');

      const inspected = await saveService.inspectEncryptedSave(
        exported.value.archiveBytes,
        password,
        dst.bundle.coordinator,
      );
      expect(inspected.ok).toBe(true);
      if (inspected.ok) {
        expect(inspected.value.compatible).toBe(true);
        expect(inspected.value.counts.assetCount).toBe(2);
        expect(inspected.value.counts.blobCount).toBe(4);
      }

      const restored = await saveService.restoreFromEncryptedSave(
        dst.bundle.coordinator,
        exported.value.archiveBytes,
        password,
        { checkpointsDir: dst.config.local.checkpointsDir },
      );
      expect(restored.ok).toBe(true);

      // Verify exact preserved roles in dst FS metadata and SQLite blob_refs
      const dstArtOrigMeta = await dst.bundle.blobStore.getBlobMetadata(artOrigSha);
      expect(dstArtOrigMeta.ok && dstArtOrigMeta.value?.role).toBe('ORIGINAL');
      const dstArtEditMeta = await dst.bundle.blobStore.getBlobMetadata(artEditSha);
      expect(dstArtEditMeta.ok && dstArtEditMeta.value?.role).toBe('CANONICAL_ARTWORK');
      const dstFrameMeta = await dst.bundle.blobStore.getBlobMetadata(frameCanonSha);
      expect(dstFrameMeta.ok && dstFrameMeta.value?.role).toBe('CANONICAL_FRAME');

      const dstRefs = dst.bundle.repository.listBlobRefs();
      const dstRoles = new Map(dstRefs.map((r) => [r.sha256, r.role]));
      expect(dstRoles.get(artOrigSha)).toBe('ORIGINAL');
      expect(dstRoles.get(artEditSha)).toBe('CANONICAL_ARTWORK');
      expect(dstRoles.get(frameCanonSha)).toBe('CANONICAL_FRAME');

      // Consistency and reference audits remain healthy after restoration
      const dstConsistency = await dst.bundle.coordinator.auditConsistency();
      expect(dstConsistency.ok && dstConsistency.value.healthy).toBe(true);
      const dstQuery = new LibraryQueryService({
        repository: dst.bundle.repository,
        blobStore: dst.bundle.blobStore,
      });
      const dstRefAudit = await dstQuery.auditLibraryReferences();
      expect(dstRefAudit.ok && dstRefAudit.value.healthy).toBe(true);

      // Tampering check A: unknown blob role in manifest.json fails safely without altering dst
      const unpacked = decryptOuterSaveEntries(exported.value.archiveBytes, password);
      const manifestRaw = JSON.parse(Buffer.from(unpacked.get('manifest.json')!).toString('utf8')) as {
        blobs: Array<{ role: string }>;
      };
      manifestRaw.blobs[0]!.role = 'UNKNOWN_ROLE';
      const badManifestEntries = new Map(unpacked);
      badManifestEntries.set('manifest.json', Buffer.from(JSON.stringify(manifestRaw), 'utf8'));
      const badManifestArchive = reencryptSaveEntries(badManifestEntries, password);

      const badManifestInspect = await saveService.inspectEncryptedSave(
        badManifestArchive,
        password,
        dst.bundle.coordinator,
      );
      expect(badManifestInspect.ok).toBe(false);
      if (!badManifestInspect.ok) {
        expect(badManifestInspect.error.code).toBe('ARCHIVE_VALIDATION_FAILED');
      }

      // Tampering check B: unknown blob role inside archived database/library.sqlite blob_refs fails safely
      const tamperedDbPath = path.join(makeTempDir('rpg-m3-tamper-db-'), 'tampered.sqlite');
      fs.writeFileSync(tamperedDbPath, unpacked.get('database/library.sqlite')!);
      const tamperDb = new DatabaseSync(tamperedDbPath);
      tamperDb.prepare('UPDATE blob_refs SET role = ? WHERE sha256 = ?').run('UNKNOWN_ROLE', artEditSha);
      tamperDb.close();
      const tamperedDbBytes = new Uint8Array(fs.readFileSync(tamperedDbPath));
      const badSqliteManifest = JSON.parse(Buffer.from(unpacked.get('manifest.json')!).toString('utf8')) as {
        database: { path: string; sha256: string; byteLength: number };
      };
      badSqliteManifest.database.sha256 = computeSha256Hex(tamperedDbBytes);
      badSqliteManifest.database.byteLength = tamperedDbBytes.byteLength;
      const badSqliteEntries = new Map(unpacked);
      badSqliteEntries.set('database/library.sqlite', tamperedDbBytes);
      badSqliteEntries.set('manifest.json', Buffer.from(JSON.stringify(badSqliteManifest), 'utf8'));
      const badSqliteArchive = reencryptSaveEntries(badSqliteEntries, password);

      const badSqliteRestore = await saveService.restoreFromEncryptedSave(
        dst.bundle.coordinator,
        badSqliteArchive,
        password,
        { checkpointsDir: dst.config.local.checkpointsDir },
      );
      expect(badSqliteRestore.ok).toBe(false);
      if (!badSqliteRestore.ok) {
        expect(badSqliteRestore.error.code).toBe('ARCHIVE_VALIDATION_FAILED');
      }
      // Active dst Library remains intact after rejected restore
      const dstArtStill = await dst.bundle.repository.getAssetBySlug('potion-icon');
      expect(dstArtStill.ok && dstArtStill.value !== null).toBe(true);

      // Existing RPGSAVE1 archive with only pre-CANONICAL_ARTWORK roles restores cleanly
      const legacyWorkflow = new LibraryWorkflowService({
        repository: legacyOnlySrc.bundle.repository,
        blobStore: legacyOnlySrc.bundle.blobStore,
      });
      const legacyPng = buildValidRgbaPng(10, 10, { r: 77, g: 88, b: 99, a: 255 });
      const legacyCreated = await legacyWorkflow.createOriginalPngAsset({
        slug: 'legacy-m2-only',
        assetKind: 'prop',
        logicalCategory: 'crate',
        pngBytes: legacyPng,
      });
      expect(legacyCreated.ok).toBe(true);
      const legacyExport = await saveService.exportEncryptedSave(legacyOnlySrc.bundle.coordinator, password);
      expect(legacyExport.ok).toBe(true);
      if (!legacyExport.ok) throw legacyExport.error;

      const legacyRestore = await saveService.restoreFromEncryptedSave(
        legacyOnlyDst.bundle.coordinator,
        legacyExport.value.archiveBytes,
        password,
        { checkpointsDir: legacyOnlyDst.config.local.checkpointsDir },
      );
      expect(legacyRestore.ok).toBe(true);
      const legacyAudit = await legacyOnlyDst.bundle.coordinator.auditConsistency();
      expect(legacyAudit.ok && legacyAudit.value.healthy).toBe(true);
    } finally {
      src.bundle.close();
      dst.bundle.close();
      legacyOnlySrc.bundle.close();
      legacyOnlyDst.bundle.close();
    }
  });
});

