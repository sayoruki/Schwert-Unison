import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { createStudioServerApp } from '../server.ts';
import { BlobRoleSchema } from '../src/contracts/asset.ts';
import {
  type LayerProjectRecord,
  type StudioLayerRecord,
  evaluateLayerProjectQA,
} from '../src/layer-studio/index.ts';
import { decodePngBytesNode } from '../src/layer-studio/pngNode.ts';
import {
  LibraryQueryService,
  LibraryWorkflowService,
  PackageExportService,
  ReadinessService,
} from '../src/library/index.ts';
import { createPixelBuffer } from '../src/pixel-editor/index.ts';
import {
  computeSha256Hex,
  createLocalStorageAdapters,
  parsePngDimensions,
  resolveStorageConfig,
  SaveArchiveService,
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

function makeBaseQaLayer(
  id: string,
  dims: { width: number; height: number },
  overrides: Omit<Partial<StudioLayerRecord>, 'provenance' | 'maskInfo'> & {
    provenance?: Partial<StudioLayerRecord['provenance']>;
    maskInfo?: Partial<StudioLayerRecord['maskInfo']>;
  } = {},
): StudioLayerRecord {
  const now = '2026-06-01T10:00:00.000Z';
  const base: StudioLayerRecord = {
    layerId: id,
    name: id,
    logicalCategory: 'props_and_objects',
    technicalLayerType: 'manual_paint',
    visible: true,
    opacity: 1,
    blendMode: 'normal',
    zOrder: 0,
    directionalZOverrides: {},
    position: { x: 0, y: 0 },
    alignment: { anchorX: 0, anchorY: 0, snapToGrid: true },
    canvasDimensions: dims,
    pixelDimensions: dims,
    alphaProfile: 'binary_pixel_art',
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
  };
  return {
    ...base,
    ...overrides,
    provenance: {
      ...base.provenance,
      ...(overrides.provenance ?? {}),
    },
    maskInfo: {
      ...base.maskInfo,
      ...(overrides.maskInfo ?? {}),
    },
  };
}

function makeBaseQaProject(
  dims: { width: number; height: number },
  layers: StudioLayerRecord[],
  overrides: Partial<LayerProjectRecord> = {},
): LayerProjectRecord {
  const now = '2026-06-01T10:00:00.000Z';
  return {
    projectId: 'lproj-qa-matrix',
    title: 'QA Calibration Project',
    sourceAssetId: null,
    sourceVersionId: null,
    canvasDimensions: dims,
    activeDirectionKey: 'NONE',
    declaredDirections: ['NONE'],
    layers,
    qaReport: null,
    editorialStatus: 'PENDING',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function fillRectBlock(
  width: number,
  height: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  rgba = { r: 60, g: 160, b: 220, a: 255 },
) {
  const buf = createPixelBuffer(width, height);
  for (let y = ry; y < ry + rh; y += 1) {
    for (let x = rx; x < rx + rw; x += 1) {
      const idx = (y * width + x) * 4;
      buf.data[idx] = rgba.r;
      buf.data[idx + 1] = rgba.g;
      buf.data[idx + 2] = rgba.b;
      buf.data[idx + 3] = rgba.a;
    }
  }
  return buf;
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

describe('M3 Stage 4 — Complete Integrated M3 Artwork Workflow', () => {
  it('executes create/import -> inspect/metadata -> Pixel Editor -> Layer Studio -> reconstruction/QA -> immutable saves without breaking provenance or preferred versions', async () => {
    const dir = makeTempDir('rpg-m3s4-workflow-');
    const srv = await startTestServer(dir);

    try {
      // 1. Custom category + import transparent non-square PNG (28x20)
      const catRes = await fetch(`${srv.baseUrl}/api/library/artwork/categories`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: 'Dungeon Mechanica',
          defaultAssetKind: 'prop',
          description: 'Interactive gears, chests, and dungeon props.',
        }),
      });
      expect(catRes.status).toBe(201);

      const originalPng = buildCustomRgbaPng(28, 20, (x, y) => {
        if (x >= 4 && x < 20 && y >= 4 && y < 16) {
          return { r: 165, g: 110, b: 60, a: 255 }; // chest body
        }
        if (x >= 10 && x < 16 && y >= 6 && y < 12) {
          return { r: 230, g: 200, b: 70, a: 255 }; // brass clasp region
        }
        return { r: 0, g: 0, b: 0, a: 0 };
      });
      const originalSha = computeSha256Hex(originalPng);

      const createRes = await fetch(`${srv.baseUrl}/api/library/assets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: 'brass-lockbox',
          assetKind: 'prop',
          logicalCategory: 'dungeon_mechanica',
          pngBase64: Buffer.from(originalPng).toString('base64'),
          alphaProfile: 'binary_pixel_art',
          sourceFileOriginalName: 'brass_lockbox_28x20.png',
          displayName: 'Brass Lockbox',
          description: 'Initial imported treasure lockbox.',
          sourceAttribution: 'Workshop Import',
          tags: ['chest', 'dungeon'],
          customMetadata: { lockType: 'brass' },
        }),
      });
      expect(createRes.status).toBe(201);
      const imported = (await createRes.json()) as {
        asset: { assetId: string };
        version: { versionId: string };
      };

      // Also create a blank 16x12 artwork to prove blank creation works alongside import
      const blankPng = buildCustomRgbaPng(16, 12, () => ({ r: 0, g: 0, b: 0, a: 0 }));
      const blankRes = await fetch(`${srv.baseUrl}/api/library/assets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: 'blank-rune-plate',
          assetKind: 'prop',
          logicalCategory: 'dungeon_mechanica',
          pngBase64: Buffer.from(blankPng).toString('base64'),
          displayName: 'Blank Rune Plate',
        }),
      });
      expect(blankRes.status).toBe(201);

      // 2. Inspect + edit descriptive metadata without altering version history
      const metaPatch = await fetch(
        `${srv.baseUrl}/api/library/assets/${imported.asset.assetId}/metadata`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            displayName: 'Gilded Brass Lockbox',
            description: 'Reinforced lockbox with removable clasp.',
            tags: ['chest', 'dungeon', 'interactive'],
          }),
        },
      );
      expect(metaPatch.status).toBe(200);

      // 3. Edit in Shared Pixel Editor -> saves derived CANONICAL_ARTWORK version
      const editedPng = buildCustomRgbaPng(28, 20, (x, y) => {
        if (x >= 10 && x < 16 && y >= 6 && y < 12) {
          return { r: 245, g: 215, b: 85, a: 255 }; // brighter clasp
        }
        if (x >= 4 && x < 20 && y >= 4 && y < 16) {
          return { r: 165, g: 110, b: 60, a: 255 };
        }
        return { r: 0, g: 0, b: 0, a: 0 };
      });
      const editedSha = computeSha256Hex(editedPng);

      const pixelEditRes = await fetch(
        `${srv.baseUrl}/api/library/assets/${imported.asset.assetId}/versions/pixel-edit`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            parentVersionId: imported.version.versionId,
            pngBase64: Buffer.from(editedPng).toString('base64'),
            alphaProfile: 'binary_pixel_art',
            notes: 'Brightened gilded clasp in Pixel Editor',
            setAsPreferred: true,
          }),
        },
      );
      expect(pixelEditRes.status).toBe(201);
      const pixelEdited = (await pixelEditRes.json()) as {
        version: {
          versionId: string;
          versionRelationships: {
            sourceBlobSha256: string;
            parentVersionId: string | null;
            rootOriginalVersionId: string | null;
          };
          records: {
            technicalValidation: { status: string };
            editorialApproval: { status: string };
          };
        };
      };
      expect(pixelEdited.version.versionRelationships.sourceBlobSha256).toBe(editedSha);
      expect(pixelEdited.version.versionRelationships.parentVersionId).toBe(
        imported.version.versionId,
      );
      expect(pixelEdited.version.records.editorialApproval.status).toBe('PENDING');

      // Reopen derived version & verify original blob bit-for-bit intact
      const origBlobRes = await fetch(`${srv.baseUrl}/api/library/blobs/${originalSha}`);
      expect(origBlobRes.status).toBe(200);
      expect(computeSha256Hex(new Uint8Array(await origBlobRes.arrayBuffer()))).toBe(originalSha);

      // Governance: approve original v0.1.0, then record a FAILED technical validation on a second draft ->
      // verify failed validation does NOT disturb prior approved version or auto-replace currentPreferredVersionId
      const wf = new LibraryWorkflowService({
        repository: srv.bundle.repository,
        blobStore: srv.bundle.blobStore,
      });
      expect(
        (
          await wf.recordTechnicalValidation(imported.asset.assetId, pixelEdited.version.versionId, {
            status: 'PASSED',
            assetTechnicalReport: {
              advisory: false,
              findings: [{ code: 'OK', domain: 'integrity', severity: 'PASS', message: 'Clean pixel edit' }],
            },
            animationQAReport: null,
            validatorVersion: 'pixel-qa-1.0.0',
            validatedAt: '2026-06-01T10:05:00.000Z',
            evidence: {},
          })
        ).ok,
      ).toBe(true);
      expect(
        (
          await wf.decideEditorialApproval({
            assetId: imported.asset.assetId,
            versionId: pixelEdited.version.versionId,
            decision: 'APPROVE',
            reviewerId: 'art-director',
            policyVersion: 'm3-policy-1.0',
            decidedAt: '2026-06-01T10:06:00.000Z',
          })
        ).ok,
      ).toBe(true);

      // 4. Separate edited artwork in Layer Studio
      const projRes = await fetch(`${srv.baseUrl}/api/layer-studio/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Lockbox Separation',
          sourceAssetId: imported.asset.assetId,
          sourceVersionId: pixelEdited.version.versionId,
          declaredDirections: ['S', 'N'],
        }),
      });
      expect(projRes.status).toBe(201);
      const { project: seedProject } = (await projRes.json()) as { project: LayerProjectRecord };
      expect(seedProject.layers).toHaveLength(1);
      expect(seedProject.layers[0].workingBlobSha256).toBe(editedSha);

      // 5. Extract non-square brass clasp region (10,6 6x6) + clear source + create underlay reconstruction layer
      const extractRes = await fetch(
        `${srv.baseUrl}/api/layer-studio/projects/${seedProject.projectId}/layers/extract`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sourceLayerId: seedProject.layers[0].layerId,
            rect: { x: 10, y: 6, width: 6, height: 6 },
            newLayerName: 'Brass Clasp',
            logicalCategory: 'props_and_objects',
            clearFromSourceLayer: true,
            createUnderlayReconstructionLayer: true,
            reconstructionLabel: 'Wood Under Clasp',
          }),
        },
      );
      expect(extractRes.status).toBe(201);
      const extracted = (await extractRes.json()) as {
        project: LayerProjectRecord;
        extractedLayer: StudioLayerRecord;
        reconstructionLayer: StudioLayerRecord;
      };
      expect(extracted.extractedLayer.pixelDimensions).toEqual({ width: 6, height: 6 });
      expect(extracted.extractedLayer.position).toEqual({ x: 10, y: 6 });
      expect(extracted.reconstructionLayer.reconstructionStatus).toBe('pending');
      expect(extracted.reconstructionLayer.provenance.reconstructedRegions).toHaveLength(1);

      // Add manual glow overlay sharing category with 'screen' blend + directional Z override
      const glowPng = buildCustomRgbaPng(10, 10, (x, y) =>
        x >= 2 && x < 8 && y >= 2 && y < 8
          ? { r: 255, g: 240, b: 140, a: 120 }
          : { r: 0, g: 0, b: 0, a: 0 },
      );
      const glowRes = await fetch(
        `${srv.baseUrl}/api/layer-studio/projects/${seedProject.projectId}/layers`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Clasp Shimmer',
            logicalCategory: 'props_and_objects',
            technicalLayerType: 'overlay',
            alphaProfile: 'antialiased_rgba',
            blendMode: 'screen',
            position: { x: 8, y: 4 },
            width: 10,
            height: 10,
            pngBase64: Buffer.from(glowPng).toString('base64'),
          }),
        },
      );
      expect(glowRes.status).toBe(201);
      const { layer: glowLayer } = (await glowRes.json()) as { layer: StudioLayerRecord };

      // 6. Reconstruct occluded underlay pixels -> auto-transitions status to 'reconstructed'
      const reconPng = buildCustomRgbaPng(6, 6, () => ({ r: 165, g: 110, b: 60, a: 255 }));
      const reconRes = await fetch(
        `${srv.baseUrl}/api/layer-studio/projects/${seedProject.projectId}/layers/${extracted.reconstructionLayer.layerId}/pixels`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pngBase64: Buffer.from(reconPng).toString('base64'),
            notes: 'Reconstructed wood grain beneath clasp',
          }),
        },
      );
      expect(reconRes.status).toBe(200);
      const { project: afterRecon, layer: reconUpdated } = (await reconRes.json()) as {
        project: LayerProjectRecord;
        layer: StudioLayerRecord;
      };
      expect(reconUpdated.reconstructionStatus).toBe('reconstructed');

      // 7. Arrange unique Z-orders (including directional Z override for N so clasp sits behind chest in rear view)
      const arrangedLayers = afterRecon.layers.map((l) => {
        if (l.layerId === extracted.extractedLayer.layerId) {
          return { ...l, zOrder: 30, directionalZOverrides: { N: 2 } };
        }
        if (l.layerId === glowLayer.layerId) {
          return { ...l, zOrder: 40, opacity: 0.75, directionalZOverrides: { N: 3 } };
        }
        if (l.layerId === reconUpdated.layerId) {
          return { ...l, zOrder: 15 };
        }
        return { ...l, zOrder: 10 };
      });
      const patchProjRes = await fetch(
        `${srv.baseUrl}/api/layer-studio/projects/${seedProject.projectId}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            activeDirectionKey: 'S',
            layers: arrangedLayers,
          }),
        },
      );
      expect(patchProjRes.status).toBe(200);

      // 8. Run Technical QA
      const qaRes = await fetch(
        `${srv.baseUrl}/api/layer-studio/projects/${seedProject.projectId}/qa`,
        { method: 'POST' },
      );
      expect(qaRes.status).toBe(200);
      const { project: qaProj, qaReport } = (await qaRes.json()) as {
        project: LayerProjectRecord;
        qaReport: { overallStatus: string; validatorVersion: string };
      };
      expect(qaReport.overallStatus).toBe('PASS');
      expect(qaReport.validatorVersion).toBe('layer-qa-1.2.0');
      expect(qaProj.editorialStatus).toBe('PENDING');

      // 9. Save reconstructed layer (DERIVED_LAYER) and flattened composite (CANONICAL_ARTWORK)
      const saveLayerRes = await fetch(
        `${srv.baseUrl}/api/layer-studio/projects/${seedProject.projectId}/layers/${reconUpdated.layerId}/save-to-library`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            slug: 'lockbox-reconstructed-wood',
            displayName: 'Lockbox Reconstructed Wood',
            assetKind: 'character_part',
            logicalCategory: 'props_and_objects',
          }),
        },
      );
      expect(saveLayerRes.status).toBe(201);
      const savedLayerBody = (await saveLayerRes.json()) as {
        asset: { assetId: string };
        version: {
          versionId: string;
          versionRelationships: {
            sourceBlobSha256: string;
            compositeSourceRefs: Array<{ assetId: string; versionId: string }>;
          };
          records: {
            technicalValidation: { status: string };
            editorialApproval: { status: string };
          };
        };
      };
      expect(savedLayerBody.version.records.technicalValidation.status).toBe('PASSED');
      expect(savedLayerBody.version.records.editorialApproval.status).toBe('PENDING');
      expect(savedLayerBody.version.versionRelationships.compositeSourceRefs).toEqual([
        { assetId: imported.asset.assetId, versionId: pixelEdited.version.versionId },
      ]);

      const layerRoleMeta = await srv.bundle.blobStore.getBlobMetadata(
        savedLayerBody.version.versionRelationships.sourceBlobSha256,
      );
      expect(layerRoleMeta.ok && layerRoleMeta.value?.role).toBe('DERIVED_LAYER');

      const saveCompRes = await fetch(
        `${srv.baseUrl}/api/layer-studio/projects/${seedProject.projectId}/save-composite`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            slug: 'lockbox-composite-south',
            displayName: 'Lockbox Composite (S)',
            directionKey: 'S',
          }),
        },
      );
      expect(saveCompRes.status).toBe(201);
      const savedComp = (await saveCompRes.json()) as {
        asset: { assetId: string };
        version: {
          versionRelationships: {
            sourceBlobSha256: string;
            compositeSourceRefs: Array<{ assetId: string; versionId: string }>;
          };
          records: { editorialApproval: { status: string } };
        };
      };
      expect(savedComp.version.records.editorialApproval.status).toBe('PENDING');
      expect(savedComp.version.versionRelationships.compositeSourceRefs.length).toBeGreaterThanOrEqual(
        2,
      );
      const compMeta = await srv.bundle.blobStore.getBlobMetadata(
        savedComp.version.versionRelationships.sourceBlobSha256,
      );
      expect(compMeta.ok && compMeta.value?.role).toBe('CANONICAL_ARTWORK');

      // Record a FAILED technical validation on a new draft of original asset -> preserves approved prior version as preferred
      const failedDraftPng = buildCustomRgbaPng(28, 20, () => ({ r: 255, g: 0, b: 255, a: 255 }));
      const failedDraft = await wf.savePixelEditVersion({
        assetId: imported.asset.assetId,
        parentVersionId: pixelEdited.version.versionId,
        pngBytes: failedDraftPng,
        setAsPreferred: false,
      });
      expect(failedDraft.ok).toBe(true);
      if (failedDraft.ok) {
        const failVal = await wf.recordTechnicalValidation(
          imported.asset.assetId,
          failedDraft.value.version.versionId,
          {
            status: 'FAILED',
            assetTechnicalReport: {
              advisory: false,
              findings: [{ code: 'FAIL_TEST', domain: 'qa', severity: 'FAIL', message: 'Draft failed check' }],
            },
            animationQAReport: null,
            validatorVersion: 'pixel-qa-1.0.0',
            validatedAt: '2026-06-01T10:15:00.000Z',
            evidence: {},
          },
        );
        expect(failVal.ok).toBe(true);
        // Editorial APPROVE must be blocked when technicalValidation is FAILED
        const blockedApprove = await wf.decideEditorialApproval({
          assetId: imported.asset.assetId,
          versionId: failedDraft.value.version.versionId,
          decision: 'APPROVE',
          reviewerId: 'art-director',
          policyVersion: 'm3-policy-1.0',
        });
        expect(blockedApprove.ok).toBe(false);
        const assetNow = await srv.bundle.repository.getAssetById(imported.asset.assetId);
        expect(assetNow.ok && assetNow.value?.currentPreferredVersionId).toBe(
          pixelEdited.version.versionId,
        );
      }

      // Consistency check healthy
      const querySvc = new LibraryQueryService({
        repository: srv.bundle.repository,
        blobStore: srv.bundle.blobStore,
      });
      const audit = await querySvc.auditLibraryReferences();
      expect(audit.ok && audit.value.healthy).toBe(true);
    } finally {
      await srv.close();
    }
  });
});

describe('M3 Stage 4 — Calibrated Reconstruction & Layer QA Matrix', () => {
  it('covers all 9 calibrated QA edge cases across PASS, WARN, MANUAL_REVIEW_REQUIRED, and FAIL', () => {
    // 1. Clean artwork -> PASS
    const cleanBuf = fillRectBlock(24, 24, 4, 4, 10, 10);
    const cleanLayer = makeBaseQaLayer('clean', { width: 24, height: 24 });
    const cleanReport = evaluateLayerProjectQA({
      project: makeBaseQaProject({ width: 24, height: 24 }, [cleanLayer]),
      buffersByLayerId: { clean: cleanBuf },
    });
    expect(cleanReport.overallStatus).toBe('PASS');

    // 2. Incomplete reconstruction -> MANUAL_REVIEW_REQUIRED
    const pendingLayer = makeBaseQaLayer('recon-pending', { width: 16, height: 16 }, {
      reconstructionStatus: 'in_progress',
    });
    const pendingReport = evaluateLayerProjectQA({
      project: makeBaseQaProject({ width: 16, height: 16 }, [pendingLayer]),
      buffersByLayerId: { 'recon-pending': fillRectBlock(16, 16, 2, 2, 8, 8) },
    });
    expect(pendingReport.overallStatus).toBe('MANUAL_REVIEW_REQUIRED');
    expect(pendingReport.findings.some((f) => f.code === 'RECONSTRUCTION_INCOMPLETE')).toBe(true);

    // 3 & 4. Intentional cutouts: direction-scoped ('N' vs 'S'), layer-wide (!rect), and empty reason FAIL
    const cutoutOnlyLayer = makeBaseQaLayer('cutout-scoped', { width: 20, height: 20 }, {
      reconstructionStatus: 'reconstructed',
      provenance: {
        reconstructedRegions: [
          {
            regionId: 'r-1',
            label: 'Shoulder socket cutout',
            rect: { x: 4, y: 4, width: 6, height: 6 },
            directionKey: 'NONE',
            note: '',
          },
        ],
        intentionalCutouts: [
          {
            cutoutId: 'c-north',
            directionKey: 'N',
            rect: { x: 4, y: 4, width: 6, height: 6 },
            reason: 'Occluded behind cape in North direction only',
          },
        ],
      },
    });
    const northCutoutReport = evaluateLayerProjectQA({
      project: makeBaseQaProject({ width: 20, height: 20 }, [cutoutOnlyLayer], {
        declaredDirections: ['NONE', 'N', 'S'],
        activeDirectionKey: 'N',
      }),
      buffersByLayerId: { 'cutout-scoped': createPixelBuffer(20, 20) },
    });
    expect(northCutoutReport.overallStatus).toBe('PASS');
    expect(northCutoutReport.findings.some((f) => f.code === 'INTENTIONAL_CUTOUT_VERIFIED')).toBe(
      true,
    );

    const southWithoutCutoutReport = evaluateLayerProjectQA({
      project: makeBaseQaProject({ width: 20, height: 20 }, [cutoutOnlyLayer], {
        declaredDirections: ['NONE', 'N', 'S'],
        activeDirectionKey: 'S',
      }),
      buffersByLayerId: { 'cutout-scoped': createPixelBuffer(20, 20) },
    });
    expect(southWithoutCutoutReport.overallStatus).toBe('WARN');
    expect(
      southWithoutCutoutReport.findings.some((f) => f.code === 'RECONSTRUCTED_REGION_UNFILLED'),
    ).toBe(true);

    const layerWideCutoutLayer = makeBaseQaLayer('cutout-wide', { width: 16, height: 16 }, {
      reconstructionStatus: 'intentional_cutout',
      provenance: {
        reconstructedRegions: [
          {
            regionId: 'r-wide',
            label: 'Fully omitted underside',
            rect: { x: 2, y: 2, width: 4, height: 4 },
            directionKey: 'NONE',
            note: '',
          },
        ],
        intentionalCutouts: [
          {
            cutoutId: 'c-wide',
            directionKey: 'ALL',
            reason: 'Layer hidden beneath heavy armor shell across all angles',
          },
        ],
      },
    });
    const wideReport = evaluateLayerProjectQA({
      project: makeBaseQaProject({ width: 16, height: 16 }, [layerWideCutoutLayer]),
      buffersByLayerId: { 'cutout-wide': createPixelBuffer(16, 16) },
    });
    expect(wideReport.overallStatus).toBe('PASS');

    const emptyReasonLayer = makeBaseQaLayer('cutout-empty', { width: 16, height: 16 }, {
      reconstructionStatus: 'intentional_cutout',
    });
    const emptyReasonReport = evaluateLayerProjectQA({
      project: makeBaseQaProject({ width: 16, height: 16 }, [emptyReasonLayer]),
      buffersByLayerId: { 'cutout-empty': createPixelBuffer(16, 16) },
    });
    expect(emptyReasonReport.overallStatus).toBe('FAIL');
    expect(
      emptyReasonReport.findings.some((f) => f.code === 'INTENTIONAL_CUTOUT_REASON_MISSING'),
    ).toBe(true);

    // 5. Direction-specific reconstructed regions + undeclared direction override emitted once
    const dirRegionLayer = makeBaseQaLayer('dir-reg', { width: 20, height: 20 }, {
      reconstructionStatus: 'reconstructed',
      directionalZOverrides: { E: 25 }, // undeclared in ['NONE', 'S', 'N']
      provenance: {
        reconstructedRegions: [
          {
            regionId: 'r-n',
            label: 'Rear quiver strap',
            rect: { x: 4, y: 4, width: 6, height: 6 },
            directionKey: 'N',
            note: '',
          },
        ],
      },
    });
    const dirSouthReport = evaluateLayerProjectQA({
      project: makeBaseQaProject({ width: 20, height: 20 }, [dirRegionLayer], {
        declaredDirections: ['NONE', 'S', 'N'],
        activeDirectionKey: 'S',
      }),
      buffersByLayerId: { 'dir-reg': createPixelBuffer(20, 20) },
    });
    expect(dirSouthReport.findings.some((f) => f.code === 'RECONSTRUCTED_REGION_UNFILLED')).toBe(
      false,
    );
    const undeclaredOverrides = dirSouthReport.findings.filter(
      (f) => f.code === 'UNDECLARED_DIRECTION_OVERRIDE',
    );
    expect(undeclaredOverrides).toHaveLength(1);

    // 6. Mixed layer bounds (valid offset 13x9 inside 32x24 -> PASS vs pixel extending past canvas -> WARN)
    const insideMixed = makeBaseQaLayer('mixed-ok', { width: 32, height: 24 }, {
      pixelDimensions: { width: 13, height: 9 },
      position: { x: 4, y: 5 },
    });
    expect(
      evaluateLayerProjectQA({
        project: makeBaseQaProject({ width: 32, height: 24 }, [insideMixed]),
        buffersByLayerId: { 'mixed-ok': fillRectBlock(13, 9, 1, 1, 8, 6) },
      }).overallStatus,
    ).toBe('PASS');

    const outsideMixed = makeBaseQaLayer('mixed-out', { width: 32, height: 24 }, {
      pixelDimensions: { width: 13, height: 9 },
      position: { x: 25, y: 18 },
    });
    const outReport = evaluateLayerProjectQA({
      project: makeBaseQaProject({ width: 32, height: 24 }, [outsideMixed]),
      buffersByLayerId: { 'mixed-out': fillRectBlock(13, 9, 0, 0, 12, 8) },
    });
    expect(outReport.overallStatus).toBe('WARN');
    expect(outReport.findings.some((f) => f.code === 'PIXELS_OUTSIDE_CANVAS_BOUNDS')).toBe(true);

    // 7. Out-of-bounds reconstructedRegions & cutout rect -> WARN
    const oobRegionLayer = makeBaseQaLayer('oob-rect', { width: 16, height: 16 }, {
      reconstructionStatus: 'reconstructed',
      provenance: {
        reconstructedRegions: [
          {
            regionId: 'r-oob',
            label: 'Oversized rect',
            rect: { x: 10, y: 10, width: 10, height: 10 },
            directionKey: 'NONE',
            note: '',
          },
        ],
      },
    });
    const oobReport = evaluateLayerProjectQA({
      project: makeBaseQaProject({ width: 16, height: 16 }, [oobRegionLayer]),
      buffersByLayerId: { 'oob-rect': fillRectBlock(16, 16, 0, 0, 16, 16) },
    });
    expect(oobReport.overallStatus).toBe('WARN');
    expect(oobReport.findings.some((f) => f.code === 'RECONSTRUCTED_REGION_OUT_OF_BOUNDS')).toBe(
      true,
    );

    // 8. Alpha profile vs stray/dither calibration
    const semiBuf = fillRectBlock(20, 20, 4, 4, 8, 8, { r: 90, g: 180, b: 255, a: 140 });
    expect(
      evaluateLayerProjectQA({
        project: makeBaseQaProject(
          { width: 20, height: 20 },
          [makeBaseQaLayer('aa', { width: 20, height: 20 }, { alphaProfile: 'antialiased_rgba' })],
        ),
        buffersByLayerId: { aa: semiBuf },
      }).overallStatus,
    ).toBe('PASS');

    const binarySemiReport = evaluateLayerProjectQA({
      project: makeBaseQaProject(
        { width: 20, height: 20 },
        [makeBaseQaLayer('bin-semi', { width: 20, height: 20 }, { alphaProfile: 'binary_pixel_art' })],
      ),
      buffersByLayerId: { 'bin-semi': semiBuf },
    });
    expect(binarySemiReport.findings.some((f) => f.code === 'ALPHA_PROFILE_SEMI_TRANSPARENCY')).toBe(
      true,
    );

    // Isolated 1px stray -> WARN
    const strayBuf = fillRectBlock(24, 24, 2, 2, 5, 5);
    const sIdx = (18 * 24 + 18) * 4;
    strayBuf.data[sIdx] = 255;
    strayBuf.data[sIdx + 3] = 255; // 1 isolated px
    const strayReport = evaluateLayerProjectQA({
      project: makeBaseQaProject({ width: 24, height: 24 }, [
        makeBaseQaLayer('stray', { width: 24, height: 24 }),
      ]),
      buffersByLayerId: { stray: strayBuf },
    });
    expect(strayReport.overallStatus).toBe('WARN');
    expect(strayReport.findings.some((f) => f.code === 'STRAY_ISOLATED_PIXELS')).toBe(true);

    // >3 undeclared isolated points without pattern/declaration -> MANUAL_REVIEW_REQUIRED (not auto-PASS)
    const undeclaredScatterBuf = fillRectBlock(24, 24, 2, 2, 5, 5);
    const sparkleCoords = [
      [10, 10],
      [14, 10],
      [10, 14],
      [14, 14],
      [18, 18],
    ];
    for (const [dx, dy] of sparkleCoords) {
      const idx = (dy * 24 + dx) * 4;
      undeclaredScatterBuf.data[idx] = 255;
      undeclaredScatterBuf.data[idx + 3] = 255;
    }
    const undeclaredScatterReport = evaluateLayerProjectQA({
      project: makeBaseQaProject({ width: 24, height: 24 }, [
        makeBaseQaLayer('undeclared-scatter', { width: 24, height: 24 }),
      ]),
      buffersByLayerId: { 'undeclared-scatter': undeclaredScatterBuf },
    });
    expect(undeclaredScatterReport.overallStatus).toBe('MANUAL_REVIEW_REQUIRED');

    // Explicit intentionalDetails declaration on those sparkles -> PASS
    const declaredSparkleReport = evaluateLayerProjectQA({
      project: makeBaseQaProject({ width: 24, height: 24 }, [
        makeBaseQaLayer('declared-sparkles', { width: 24, height: 24 }, {
          provenance: {
            intentionalDetails: [
              {
                detailId: 'det-sparkles',
                kind: 'sparkles',
                directionKey: 'ALL',
                rect: { x: 9, y: 9, width: 11, height: 11 },
                reason: 'Intentional arcane sparkles',
              },
            ],
          },
        }),
      ]),
      buffersByLayerId: { 'declared-sparkles': undeclaredScatterBuf },
    });
    expect(declaredSparkleReport.overallStatus).toBe('PASS');
    expect(
      declaredSparkleReport.findings.some((f) => f.code === 'INTENTIONAL_DETAIL_VERIFIED'),
    ).toBe(true);

    // 9. Corrupted blob / broken provenance -> FAIL
    const fakeSha = 'f'.repeat(64);
    const brokenLayer = makeBaseQaLayer('broken', { width: 16, height: 16 }, {
      workingBlobSha256: fakeSha,
      provenance: {
        sourceAssetId: 'missing-asset',
        sourceVersionId: 'missing-ver',
        derivationOperation: 'extract_region',
        sourceBlobSha256: fakeSha,
      },
    });
    const brokenReport = evaluateLayerProjectQA({
      project: makeBaseQaProject({ width: 16, height: 16 }, [brokenLayer]),
      buffersByLayerId: { broken: null },
      blobIntegrityBySha: { [fakeSha]: { exists: false, valid: false } },
      existingVersionLookup: { 'missing-asset:missing-ver': false },
    });
    expect(brokenReport.overallStatus).toBe('FAIL');
    expect(brokenReport.findings.some((f) => f.code === 'LAYER_BLOB_INTEGRITY_FAILED')).toBe(true);
    expect(brokenReport.findings.some((f) => f.code === 'MISSING_SOURCE_REGION_COORDS')).toBe(true);
    expect(brokenReport.findings.some((f) => f.code === 'MISSING_REFERENCED_SOURCE_VERSION')).toBe(
      true,
    );
  });
});

describe('M3 Stage 4 — BlobRole Protection, Rollback, Full .rpgsave Governance Round-Trip & Caelia Preservation', () => {
  it('enforces all 6 BlobRoleSchema roles, rejects deletion on 5 protected roles, allows EXPORT_ATLAS cleanup, and preserves tx rollback consistency', async () => {
    const dir = makeTempDir('rpg-m3s4-roles-');
    const config = resolveStorageConfig({
      RPG_EXECUTION_MODE: 'local',
      RPG_STORAGE_BACKEND: 'local_sqlite_fs',
      RPG_LOCAL_SQLITE_PATH: path.join(dir, 'library.db'),
      RPG_LOCAL_BLOB_DIR: path.join(dir, 'blobs'),
      RPG_LOCAL_CHECKPOINTS_DIR: path.join(dir, 'checkpoints'),
    });
    const bundle = createLocalStorageAdapters(config);

    try {
      const roles = BlobRoleSchema.options;
      expect(roles).toEqual([
        'ORIGINAL',
        'CANONICAL_ARTWORK',
        'CANONICAL_FRAME',
        'CANONICAL_SOURCE_SHEET',
        'DERIVED_LAYER',
        'EXPORT_ATLAS',
      ]);

      const storedByRole: Record<string, string> = {};
      for (let i = 0; i < roles.length; i += 1) {
        const role = roles[i];
        const png = buildCustomRgbaPng(4, 4, () => ({ r: i * 35 + 10, g: 120, b: 200, a: 255 }));
        const put = await bundle.blobStore.putImmutableBlob({
          bytes: png,
          mimeType: 'image/png',
          role,
        });
        expect(put.ok).toBe(true);
        if (put.ok) storedByRole[role] = put.value.sha256;
      }

      const protectedRoles = roles.filter((r) => r !== 'EXPORT_ATLAS');
      for (const role of protectedRoles) {
        const del = await bundle.blobStore.deleteDerivedExportBlob(storedByRole[role]);
        expect(del.ok).toBe(false);
        if (!del.ok) expect(del.error.code).toBe('IMMUTABLE_BLOB_CONFLICT');
        const stillExists = await bundle.blobStore.exists(storedByRole[role]);
        expect(stillExists.ok && stillExists.value).toBe(true);
      }

      const atlasDel = await bundle.blobStore.deleteDerivedExportBlob(storedByRole.EXPORT_ATLAS);
      expect(atlasDel.ok).toBe(true);
      const atlasExists = await bundle.blobStore.exists(storedByRole.EXPORT_ATLAS);
      expect(atlasExists.ok && atlasExists.value).toBe(false);

      // SQLite rollback test: invalid JSON / forced failure mid-tx leaves zero partial rows
      const txFail = await bundle.repository.runInTransaction(async () => {
        bundle.repository.setSetting('temp.rollback.key', { value: 123 });
        throw new Error('Forced tx abort');
      });
      expect(txFail.ok).toBe(false);
      expect(bundle.repository.getAllSettings()['temp.rollback.key']).toBeUndefined();
      const audit = await bundle.coordinator.auditConsistency();
      expect(audit.ok && audit.value.healthy).toBe(true);
    } finally {
      bundle.close();
    }
  });

  it('backs up and restores complete M3 project + all 5 governance records, and rejects tampered layer-project blobs & bad passwords', async () => {
    const srcDir = makeTempDir('rpg-m3s4-save-src-');
    const dstDir = makeTempDir('rpg-m3s4-save-dst-');
    const srcSrv = await startTestServer(srcDir);
    const dstSrv = await startTestServer(dstDir);

    try {
      // Seed custom category, original + pixel edit + Layer Studio project + DERIVED_LAYER + composite + all 5 governance records
      await fetch(`${srcSrv.baseUrl}/api/library/artwork/categories`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: 'Relic Artifacts',
          defaultAssetKind: 'prop',
          description: 'Enchanted dungeon relics.',
        }),
      });

      const origPng = buildCustomRgbaPng(16, 16, (x, y) =>
        x >= 3 && x < 13 && y >= 3 && y < 13
          ? { r: 70, g: 130, b: 220, a: 255 }
          : { r: 0, g: 0, b: 0, a: 0 },
      );
      const editPng = buildCustomRgbaPng(16, 16, (x, y) =>
        x >= 3 && x < 13 && y >= 3 && y < 13
          ? { r: 95, g: 165, b: 245, a: 255 }
          : { r: 0, g: 0, b: 0, a: 0 },
      );

      const createAsset = await (
        await fetch(`${srcSrv.baseUrl}/api/library/assets`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            slug: 'astral-compass',
            assetKind: 'prop',
            logicalCategory: 'relic_artifacts',
            pngBase64: Buffer.from(origPng).toString('base64'),
            displayName: 'Astral Compass',
            description: 'Navigation relic.',
            tags: ['relic'],
          }),
        })
      ).json();

      const editRes = await (
        await fetch(
          `${srcSrv.baseUrl}/api/library/assets/${createAsset.asset.assetId}/versions/pixel-edit`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              parentVersionId: createAsset.version.versionId,
              pngBase64: Buffer.from(editPng).toString('base64'),
              notes: 'Pixel polish pass',
            }),
          },
        )
      ).json();

      // Layer Studio project with cutout + reconstruction region + directional Z override + saved layer & composite
      const layerProj = await (
        await fetch(`${srcSrv.baseUrl}/api/layer-studio/projects`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: 'Compass Assembly',
            sourceAssetId: createAsset.asset.assetId,
            sourceVersionId: editRes.version.versionId,
            declaredDirections: ['S', 'N'],
          }),
        })
      ).json();

      const extracted = await (
        await fetch(
          `${srcSrv.baseUrl}/api/layer-studio/projects/${layerProj.project.projectId}/layers/extract`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sourceLayerId: layerProj.project.layers[0].layerId,
              rect: { x: 6, y: 6, width: 4, height: 4 },
              newLayerName: 'Compass Needle',
              logicalCategory: 'props_and_objects',
              clearFromSourceLayer: true,
              createUnderlayReconstructionLayer: true,
            }),
          },
        )
      ).json();

      const updatedLayers = extracted.project.layers.map((l: StudioLayerRecord) =>
        l.layerId === extracted.reconstructionLayer.layerId
          ? {
              ...l,
              reconstructionStatus: 'intentional_cutout' as const,
              directionalZOverrides: { N: 12 },
              provenance: {
                ...l.provenance,
                intentionalCutouts: [
                  {
                    cutoutId: 'cut-needle-well',
                    directionKey: 'ALL' as const,
                    rect: { x: 0, y: 0, width: 4, height: 4 },
                    reason: 'Hollow needle recess',
                  },
                ],
              },
            }
          : l,
      );
      await fetch(`${srcSrv.baseUrl}/api/layer-studio/projects/${layerProj.project.projectId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ activeDirectionKey: 'S', layers: updatedLayers }),
      });
      await fetch(`${srcSrv.baseUrl}/api/layer-studio/projects/${layerProj.project.projectId}/qa`, {
        method: 'POST',
      });
      await fetch(
        `${srcSrv.baseUrl}/api/layer-studio/projects/${layerProj.project.projectId}/layers/${extracted.extractedLayer.layerId}/save-to-library`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ slug: 'compass-needle-layer' }),
        },
      );
      const comp = await (
        await fetch(
          `${srcSrv.baseUrl}/api/layer-studio/projects/${layerProj.project.projectId}/save-composite`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ slug: 'compass-composite-approved' }),
          },
        )
      ).json();

      // Apply ALL 5 governance records onto the composite asset & build deployment package
      const wf = new LibraryWorkflowService({
        repository: srcSrv.bundle.repository,
        blobStore: srcSrv.bundle.blobStore,
      });
      expect(
        (
          await wf.recordTechnicalValidation(comp.asset.assetId, comp.version.versionId, {
            status: 'PASSED',
            assetTechnicalReport: { advisory: false, findings: [] },
            animationQAReport: null,
            validatorVersion: 'layer-qa-1.1.0',
            validatedAt: '2026-06-01T11:00:00.000Z',
            evidence: {},
          })
        ).ok,
      ).toBe(true);
      expect(
        (
          await wf.decideEditorialApproval({
            assetId: comp.asset.assetId,
            versionId: comp.version.versionId,
            decision: 'APPROVE',
            reviewerId: 'lead-editor',
            policyVersion: 'm3-v1',
            decidedAt: '2026-06-01T11:01:00.000Z',
          })
        ).ok,
      ).toBe(true);
      expect(
        (
          await wf.recordRuntimeCompatibility(comp.asset.assetId, comp.version.versionId, {
            targetId: 'rpg-web-runtime',
            contractVersion: '2.0.0',
            status: 'COMPATIBLE',
            worldScaleCalibrationRequired: false,
            checkedAt: '2026-06-01T11:02:00.000Z',
            verifierIdOrTool: 'compat-checker',
            evidence: {},
          })
        ).ok,
      ).toBe(true);
      expect(
        (
          await wf.verifyAndRecordAssetExport({
            assetId: comp.asset.assetId,
            versionId: comp.version.versionId,
            targetId: 'rpg-web-runtime',
            contractVersion: '2.0.0',
            exportMode: 'canonical_frames',
            verifierIdOrTool: 'export-verifier',
            verifiedAt: '2026-06-01T11:03:00.000Z',
          })
        ).ok,
      ).toBe(true);

      const pkgSvc = new PackageExportService({
        repository: srcSrv.bundle.repository,
        blobStore: srcSrv.bundle.blobStore,
      });
      const pkgRes = await pkgSvc.exportRuntimeDeploymentPackage({
        packageId: 'pkg-compass-m3s4',
        targetId: 'rpg-web-runtime',
        contractVersion: '2.0.0',
        exportMode: 'canonical_frames',
        includedVersions: [{ assetId: comp.asset.assetId, versionId: comp.version.versionId }],
        verifierIdOrTool: 'pkg-verifier',
        createdAt: '2026-06-01T11:04:00.000Z',
      });
      expect(pkgRes.ok).toBe(true);

      // Export encrypted .rpgsave
      const exportRes = await fetch(`${srcSrv.baseUrl}/api/library/save/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'm3-stage4-strong-password' }),
      });
      expect(exportRes.status).toBe(200);
      const archiveBytes = new Uint8Array(await exportRes.arrayBuffer());

      // Reject wrong password without modifying destination
      const badForm = new FormData();
      badForm.append('password', 'wrong-password');
      badForm.append('confirmReplace', 'true');
      badForm.append(
        'archive',
        new Blob([archiveBytes], { type: 'application/octet-stream' }),
        'backup.rpgsave',
      );
      const wrongPassRes = await fetch(`${dstSrv.baseUrl}/api/library/save/restore-upload`, {
        method: 'POST',
        body: badForm,
      });
      expect(wrongPassRes.status).toBe(401);
      const dstAfterWrongPass = await (await fetch(`${dstSrv.baseUrl}/api/library/summary`)).json();
      expect(dstAfterWrongPass.summary.assetCount).toBe(0);

      // Reject tampered bytes without modifying destination
      const tampered = Uint8Array.from(archiveBytes);
      tampered[tampered.length - 12] ^= 0xff;
      const tamperForm = new FormData();
      tamperForm.append('password', 'm3-stage4-strong-password');
      tamperForm.append('confirmReplace', 'true');
      tamperForm.append(
        'archive',
        new Blob([tampered], { type: 'application/octet-stream' }),
        'tampered.rpgsave',
      );
      const tamperRes = await fetch(`${dstSrv.baseUrl}/api/library/save/restore-upload`, {
        method: 'POST',
        body: tamperForm,
      });
      expect(tamperRes.status).toBe(401);

      // Restore valid archive onto clean destination
      const goodForm = new FormData();
      goodForm.append('password', 'm3-stage4-strong-password');
      goodForm.append('confirmReplace', 'true');
      goodForm.append(
        'archive',
        new Blob([archiveBytes], { type: 'application/octet-stream' }),
        'valid.rpgsave',
      );
      const restoreRes = await fetch(`${dstSrv.baseUrl}/api/library/save/restore-upload`, {
        method: 'POST',
        body: goodForm,
      });
      expect(restoreRes.status).toBe(200);

      // Verify restored custom categories, metadata, Layer Studio cutouts/Z-overrides, composite pixels, and package readiness
      const dstCatalog = await (
        await fetch(`${dstSrv.baseUrl}/api/library/artwork/catalog`)
      ).json();
      expect(
        dstCatalog.categories.some((c: { id: string }) => c.id === 'relic_artifacts'),
      ).toBe(true);
      expect(dstCatalog.items).toHaveLength(3);

      const dstLayerProj = await (
        await fetch(
          `${dstSrv.baseUrl}/api/layer-studio/projects/${layerProj.project.projectId}`,
        )
      ).json();
      expect(dstLayerProj.project.qaReport.overallStatus).toBe('PASS');
      const restoredCutoutLayer = dstLayerProj.project.layers.find(
        (l: StudioLayerRecord) => l.layerId === extracted.reconstructionLayer.layerId,
      );
      expect(restoredCutoutLayer.directionalZOverrides).toEqual({ N: 12 });
      expect(restoredCutoutLayer.provenance.intentionalCutouts[0].reason).toBe(
        'Hollow needle recess',
      );

      const readinessSvc = new ReadinessService({
        repository: dstSrv.bundle.repository,
        blobStore: dstSrv.bundle.blobStore,
      });
      const pkgReadiness = await readinessSvc.evaluatePackageReadiness('pkg-compass-m3s4');
      expect(pkgReadiness.ok && pkgReadiness.value.packageRuntimeReady).toBe(true);

      // Verify SaveArchiveService catches a corrupted layer_studio.project.* missing blob reference before export
      const ghostSha = 'a'.repeat(64);
      srcSrv.bundle.repository.setSetting('layer_studio.project.lproj-broken-ref', {
        ...layerProj.project,
        projectId: 'lproj-broken-ref',
        layers: [
          {
            ...layerProj.project.layers[0],
            workingBlobSha256: ghostSha,
          },
        ],
      });
      const saveSvc = new SaveArchiveService();
      const brokenExport = await saveSvc.exportEncryptedSave(
        srcSrv.bundle.coordinator,
        'some-password',
      );
      expect(brokenExport.ok).toBe(false);
    } finally {
      await srcSrv.close();
      await dstSrv.close();
    }
  });

  it('rejects malformed PNGs & invalid layer references cleanly and preserves all 9 existing Caelia PNGs untouched', async () => {
    const dir = makeTempDir('rpg-m3s4-errors-');
    const srv = await startTestServer(dir);

    try {
      const badUpload = await fetch(`${srv.baseUrl}/api/library/assets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: 'bad-png',
          assetKind: 'prop',
          logicalCategory: 'props_and_objects',
          pngBase64: Buffer.from('corrupt-bytes').toString('base64'),
        }),
      });
      expect(badUpload.status).toBe(400);

      const badProject = await fetch(`${srv.baseUrl}/api/layer-studio/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceAssetId: 'non-existent-asset' }),
      });
      expect(badProject.status).toBe(404);

      const summary = await (await fetch(`${srv.baseUrl}/api/library/summary`)).json();
      expect(summary.summary.assetCount).toBe(0);
    } finally {
      await srv.close();
    }

    // Verify all 9 Caelia PNGs in public/assets/aistudio remain valid & intact
    const caeliaDir = path.resolve(process.cwd(), 'public/assets/aistudio');
    const expectedCaeliaFiles = [
      'E_Caelia_Vane_b28c5dce.png',
      'NE_Caelia_Vane_6e844ef5.png',
      'NW_Caelia_Vane_3940afea.png',
      'N_Caelia_Vane_6ef253c1.png',
      'SE_Caelia_Vane_a200f266.png',
      'SW_Caelia_Vane_081d2f4f.png',
      'S_Caelia_Vane_9c499505.png',
      'W_Caelia_Vane_ee856a4a.png',
      'caelia_vane_8_direction_turnaround_dc0e7b1a.png',
    ];
    for (const file of expectedCaeliaFiles) {
      const fullPath = path.join(caeliaDir, file);
      expect(fs.existsSync(fullPath)).toBe(true);
      const bytes = new Uint8Array(fs.readFileSync(fullPath));
      const dims = parsePngDimensions(bytes);
      expect(dims).toBeTruthy();
      expect(dims!.width).toBeGreaterThan(0);
      expect(dims!.height).toBeGreaterThan(0);
      const decoded = decodePngBytesNode(bytes);
      expect(decoded.width).toBe(dims!.width);
    }
  });
});
