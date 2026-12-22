import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deflateSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type AssetVersion,
  type UniversalAsset,
} from '../src/contracts/asset.ts';
import {
  LibraryQueryService,
  LibraryWorkflowService,
} from '../src/library/index.ts';
import { LibraryCoordinator } from '../src/storage/consistency/LibraryCoordinator.ts';
import { LocalFsBlobStore } from '../src/storage/fs/LocalFsBlobStore.ts';
import { computeSha256Hex } from '../src/storage/sha256.ts';
import { SqliteLibraryRepository } from '../src/storage/sqlite/SqliteLibraryRepository.ts';

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, Buffer.from(data)]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, Buffer.from(data), crcBuf]);
}

function makePngBytes(shade: number, width = 16, height = 16): Uint8Array {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 4);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      const p = rowStart + 1 + x * 4;
      raw[p] = (shade + x) & 0xff;
      raw[p + 1] = (shade * 3 + y) & 0xff;
      raw[p + 2] = (shade * 7) & 0xff;
      raw[p + 3] = 255;
    }
  }
  const idat = deflateSync(raw);
  return new Uint8Array(
    Buffer.concat([signature, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]),
  );
}

interface RawVersionRow {
  asset_id: string;
  version_id: string;
  superseded_by_version_id: string | null;
  relationships_json: string;
}

function readRawVersionRow(sqlitePath: string, assetId: string, versionId: string): RawVersionRow | undefined {
  const db = new DatabaseSync(sqlitePath, { readOnly: true });
  try {
    return db
      .prepare(
        'SELECT asset_id, version_id, superseded_by_version_id, relationships_json FROM asset_versions WHERE asset_id = ? AND version_id = ?',
      )
      .get(assetId, versionId) as RawVersionRow | undefined;
  } finally {
    db.close();
  }
}

function makeDerivedVersion(params: {
  assetId: string;
  versionId: string;
  rootOriginalVersionId: string;
  parentVersionId: string;
  semver: string;
  sha256: string;
  createdAt: string;
  versionClass?: AssetVersion['versionRelationships']['versionClass'];
}): AssetVersion {
  return {
    assetId: params.assetId,
    versionId: params.versionId,
    semver: params.semver,
    alphaProfile: 'binary_pixel_art',
    versionRelationships: {
      versionClass: params.versionClass ?? 'WORKING_COPY',
      derivationOperation: 'recolor',
      rootOriginalVersionId: params.rootOriginalVersionId,
      parentVersionId: params.parentVersionId,
      restoredFromVersionId: null,
      supersededByVersionId: null,
      compositeSourceRefs: [],
      sourceFileOriginalName: `${params.versionId}.png`,
      sourceBlobSha256: params.sha256,
      authorId: 'u06-tester',
      createdAt: params.createdAt,
      originalityAttestation: true,
    },
    metrics: {
      originalSourceDimensions: { width: 16, height: 16 },
      logicalPixelGridDimensions: { width: 16, height: 16 },
      gridScaleOrTransform: {
        scaleX: 1,
        scaleY: 1,
        offsetX: 0,
        offsetY: 0,
        samplingMethod: 'exact_1_to_1',
        verifiedBy: 'u06-tester',
      },
      normalizationStatus: 'VERIFIED_LOGICAL_GRID',
      worldScaleCalibration: { status: 'UNVERIFIED', pixelsPerWorldUnit: null },
      defaultPivot: { x: 8, y: 15 },
      collisionFootprint: { shape: 'box', width: 12, height: 8, offsetX: 0, offsetY: 0 },
    },
    structure: {
      layers: [
        {
          layerId: 'layer-base',
          name: 'Base',
          logicalCategory: 'hero',
          subPartRole: null,
          renderSlot: 'base',
          baseZOrder: 0,
          directionalZOverrides: {},
          localMetrics: {
            originalSourceDimensions: { width: 16, height: 16 },
            logicalPixelGridDimensions: { width: 16, height: 16 },
            gridScaleOrTransform: {
              scaleX: 1,
              scaleY: 1,
              offsetX: 0,
              offsetY: 0,
              samplingMethod: 'exact_1_to_1',
              verifiedBy: 'u06-tester',
            },
            normalizationStatus: 'VERIFIED_LOGICAL_GRID',
            worldScaleCalibration: { status: 'UNVERIFIED', pixelsPerWorldUnit: null },
            localOrigin: { x: 0, y: 0 },
            localGroundBaselineY: 15,
          },
          behavior: {
            visibleByDefault: true,
            removable: false,
            swappable: false,
            recolorIsolated: false,
          },
          occlusion: {
            occludesRegionsByDirection: {},
            requiresUnderlyingCoverage: false,
            maskPolicy: 'none',
          },
          dependencies: {
            requiresLayerIds: [],
            conflictsWithLayerIds: [],
            socketBinding: null,
          },
          sourceProvenance: {
            rootOriginalVersionId: params.rootOriginalVersionId,
            parentVersionId: params.parentVersionId,
            derivationOperation: 'recolor',
            sourceBlobSha256: params.sha256,
            restoredFromVersionId: null,
          },
        },
      ],
      directions: {},
      directionScheme: 'none',
      animationSet: null,
    },
    attachments: { providedSockets: [], targetSocketId: null, proportionProfiles: {} },
    records: {
      technicalValidation: {
        status: 'PENDING',
        assetTechnicalReport: null,
        animationQAReport: null,
        validatorVersion: 'test-1.0',
        validatedAt: null,
        evidence: {},
      },
      editorialApproval: {
        status: 'PENDING',
        versionId: params.versionId,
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

interface TestCtx {
  dir: string;
  sqlitePath: string;
  blobsDir: string;
  repository: SqliteLibraryRepository;
  blobStore: LocalFsBlobStore;
  coordinator: LibraryCoordinator;
  workflow: LibraryWorkflowService;
  query: LibraryQueryService;
}

const openDirs: string[] = [];
const openRepos: SqliteLibraryRepository[] = [];

function createCtx(prefix = 'rpg-u06-'): TestCtx {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  openDirs.push(dir);
  const sqlitePath = path.join(dir, 'library.db');
  const blobsDir = path.join(dir, 'blobs');
  const repository = new SqliteLibraryRepository(sqlitePath);
  openRepos.push(repository);
  const blobStore = new LocalFsBlobStore(blobsDir);
  const coordinator = new LibraryCoordinator(repository, blobStore);
  const workflow = new LibraryWorkflowService({ repository, blobStore });
  const query = new LibraryQueryService({ repository, blobStore });
  return { dir, sqlitePath, blobsDir, repository, blobStore, coordinator, workflow, query };
}

async function seedOriginal(ctx: TestCtx, assetId = 'asset-u06', slug = 'u06_hero') {
  const png1 = makePngBytes(10);
  const created = await ctx.workflow.createOriginalPngAsset({
    assetId,
    slug,
    assetKind: 'character_body',
    logicalCategory: 'hero',
    pngBytes: png1,
    versionId: 'ver-1',
    semver: '1.0.0',
    createdAt: '2026-12-22T00:00:00.000Z',
    authorId: 'u06-tester',
    originalityAttestation: true,
  });
  expect(created.ok).toBe(true);
  if (!created.ok) throw created.error;
  return created.value;
}

async function seedDerivedVersions(
  ctx: TestCtx,
  assetId: string,
  versionSpecs: Array<{ versionId: string; shade: number; semver: string; createdAt: string; parentVersionId?: string }>,
) {
  const out: AssetVersion[] = [];
  for (const spec of versionSpecs) {
    const bytes = makePngBytes(spec.shade);
    const sha256 = computeSha256Hex(bytes);
    const version = makeDerivedVersion({
      assetId,
      versionId: spec.versionId,
      rootOriginalVersionId: 'ver-1',
      parentVersionId: spec.parentVersionId ?? 'ver-1',
      semver: spec.semver,
      sha256,
      createdAt: spec.createdAt,
    });
    const res = await ctx.workflow.appendAssetVersion({
      assetId,
      version,
      blobs: [{ bytes, mimeType: 'image/png', role: 'DERIVED_LAYER' }],
      setAsPreferred: false,
    });
    expect(res.ok).toBe(true);
    out.push(version);
  }
  return out;
}

afterEach(() => {
  while (openRepos.length > 0) {
    try {
      openRepos.pop()?.close();
    } catch {
      // ignore close errors on already-closed handles
    }
  }
  while (openDirs.length > 0) {
    const dir = openDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('U-06 Policy A — Reject Repeated Supersession', () => {
  it('1–5: allows first supersession, rejects repeated supersession via markSuperseded() and supersedeVersion(), and preserves column + relationships_json verbatim', async () => {
    const ctx = createCtx();
    await seedOriginal(ctx);
    await seedDerivedVersions(ctx, 'asset-u06', [
      { versionId: 'ver-2', shade: 20, semver: '1.0.1', createdAt: '2026-12-22T00:01:00.000Z' },
      { versionId: 'ver-3', shade: 30, semver: '1.0.2', createdAt: '2026-12-22T00:02:00.000Z' },
    ]);

    // 1. First-time supersession succeeds
    const first = await ctx.workflow.supersedeVersion('asset-u06', 'ver-1', 'ver-2');
    expect(first.ok).toBe(true);

    const rowAfterFirst = readRawVersionRow(ctx.sqlitePath, 'asset-u06', 'ver-1')!;
    expect(rowAfterFirst.superseded_by_version_id).toBe('ver-2');
    expect(JSON.parse(rowAfterFirst.relationships_json).supersededByVersionId).toBe('ver-2');

    // 2–4. Repeated supersession directly at the SQLite transaction boundary (different target)
    const txRepeatDiff = await ctx.repository.runInTransaction(async (tx) => {
      await tx.markSuperseded('asset-u06', 'ver-1', 'ver-3');
    });
    expect(txRepeatDiff.ok).toBe(false);
    if (!txRepeatDiff.ok) {
      expect(txRepeatDiff.error.code).toBe('VERSION_ALREADY_SUPERSEDED');
      expect(txRepeatDiff.error.details?.existingSupersededByVersionId).toBe('ver-2');
      expect(txRepeatDiff.error.details?.requestedSupersededByVersionId).toBe('ver-3');
    }

    // Also reject repeating the exact same target (Policy A is non-idempotent rejection)
    const txRepeatSame = await ctx.repository.runInTransaction(async (tx) => {
      await tx.markSuperseded('asset-u06', 'ver-1', 'ver-2');
    });
    expect(txRepeatSame.ok).toBe(false);
    if (!txRepeatSame.ok) {
      expect(txRepeatSame.error.code).toBe('VERSION_ALREADY_SUPERSEDED');
    }

    // 5. Repeated supersession through supersedeVersion()
    const wfRepeat = await ctx.workflow.supersedeVersion('asset-u06', 'ver-1', 'ver-3');
    expect(wfRepeat.ok).toBe(false);
    if (!wfRepeat.ok) {
      expect(wfRepeat.error.code).toBe('VERSION_ALREADY_SUPERSEDED');
    }

    // Persisted state unchanged byte-for-byte
    const rowAfterRejections = readRawVersionRow(ctx.sqlitePath, 'asset-u06', 'ver-1')!;
    expect(rowAfterRejections.superseded_by_version_id).toBe('ver-2');
    expect(rowAfterRejections.relationships_json).toBe(rowAfterFirst.relationships_json);
  });

  it('6: appendAssetVersion() rejects repeated supersession and rolls back without persisting the rejected version', async () => {
    const ctx = createCtx();
    await seedOriginal(ctx);
    const v2Bytes = makePngBytes(22);
    const v2 = makeDerivedVersion({
      assetId: 'asset-u06',
      versionId: 'ver-2',
      rootOriginalVersionId: 'ver-1',
      parentVersionId: 'ver-1',
      semver: '1.0.1',
      sha256: computeSha256Hex(v2Bytes),
      createdAt: '2026-12-22T00:01:00.000Z',
    });
    const first = await ctx.workflow.appendAssetVersion({
      assetId: 'asset-u06',
      version: v2,
      blobs: [{ bytes: v2Bytes, mimeType: 'image/png', role: 'DERIVED_LAYER' }],
      setAsPreferred: true,
      supersedePreviousVersionId: 'ver-1',
    });
    expect(first.ok).toBe(true);

    const beforeRow = readRawVersionRow(ctx.sqlitePath, 'asset-u06', 'ver-1')!;
    const v3Bytes = makePngBytes(33);
    const v3 = makeDerivedVersion({
      assetId: 'asset-u06',
      versionId: 'ver-3',
      rootOriginalVersionId: 'ver-1',
      parentVersionId: 'ver-2',
      semver: '1.0.2',
      sha256: computeSha256Hex(v3Bytes),
      createdAt: '2026-12-22T00:02:00.000Z',
    });
    const rejected = await ctx.workflow.appendAssetVersion({
      assetId: 'asset-u06',
      version: v3,
      blobs: [{ bytes: v3Bytes, mimeType: 'image/png', role: 'DERIVED_LAYER' }],
      setAsPreferred: true,
      supersedePreviousVersionId: 'ver-1',
    });
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) {
      expect(rejected.error.code).toBe('VERSION_ALREADY_SUPERSEDED');
    }

    // Verify persisted state: ver-3 NOT stored, ver-1 unchanged, preferred remains ver-2
    expect((await ctx.repository.getVersion('asset-u06', 'ver-3')).ok).toBe(true);
    const checkV3 = await ctx.repository.getVersion('asset-u06', 'ver-3');
    expect(checkV3.ok && checkV3.value).toBeNull();
    const afterRow = readRawVersionRow(ctx.sqlitePath, 'asset-u06', 'ver-1')!;
    expect(afterRow.superseded_by_version_id).toBe('ver-2');
    expect(afterRow.relationships_json).toBe(beforeRow.relationships_json);
    const assetAfter = await ctx.repository.getAssetById('asset-u06');
    expect(assetAfter.ok && assetAfter.value?.currentPreferredVersionId).toBe('ver-2');
  });

  it('7: LibraryCoordinator.appendVersionWithBlobs() rejects repeated supersession, rolls back version, and preserves finalized blobs on disk', async () => {
    const ctx = createCtx();
    await seedOriginal(ctx);

    // First supersede ver-1 -> ver-2 WITHOUT advancing preferred (so ver-1 remains preferred)
    const v2Bytes = makePngBytes(25);
    const v2 = makeDerivedVersion({
      assetId: 'asset-u06',
      versionId: 'ver-2',
      rootOriginalVersionId: 'ver-1',
      parentVersionId: 'ver-1',
      semver: '1.0.1',
      sha256: computeSha256Hex(v2Bytes),
      createdAt: '2026-12-22T00:01:00.000Z',
    });
    const first = await ctx.coordinator.appendVersionWithBlobs({
      assetId: 'asset-u06',
      version: v2,
      blobs: [{ bytes: v2Bytes, mimeType: 'image/png', role: 'DERIVED_LAYER' }],
      markPreviousPreferredSuperseded: true,
      setAsPreferred: false,
    });
    expect(first.ok).toBe(true);

    const beforeRow = readRawVersionRow(ctx.sqlitePath, 'asset-u06', 'ver-1')!;
    expect(beforeRow.superseded_by_version_id).toBe('ver-2');

    // Attempt second appendVersionWithBlobs superseding previous preferred (still ver-1)
    const v3Bytes = makePngBytes(35);
    const v3Sha = computeSha256Hex(v3Bytes);
    const v3 = makeDerivedVersion({
      assetId: 'asset-u06',
      versionId: 'ver-3',
      rootOriginalVersionId: 'ver-1',
      parentVersionId: 'ver-1',
      semver: '1.0.2',
      sha256: v3Sha,
      createdAt: '2026-12-22T00:02:00.000Z',
    });
    const second = await ctx.coordinator.appendVersionWithBlobs({
      assetId: 'asset-u06',
      version: v3,
      blobs: [{ bytes: v3Bytes, mimeType: 'image/png', role: 'DERIVED_LAYER' }],
      markPreviousPreferredSuperseded: true,
      setAsPreferred: true,
    });
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.error.code).toBe('VERSION_ALREADY_SUPERSEDED');
    }

    // ver-3 rolled back; ver-1 untouched; preferred still ver-1; finalized blob preserved on disk
    const checkV3 = await ctx.repository.getVersion('asset-u06', 'ver-3');
    expect(checkV3.ok && checkV3.value).toBeNull();
    const afterRow = readRawVersionRow(ctx.sqlitePath, 'asset-u06', 'ver-1')!;
    expect(afterRow.superseded_by_version_id).toBe('ver-2');
    expect(afterRow.relationships_json).toBe(beforeRow.relationships_json);
    const assetAfter = await ctx.repository.getAssetById('asset-u06');
    expect(assetAfter.ok && assetAfter.value?.currentPreferredVersionId).toBe('ver-1');

    const blobExists = await ctx.blobStore.exists(v3Sha);
    expect(blobExists.ok && blobExists.value).toBe(true);
  });

  it('8: savePixelEditVersion() forwarding path cannot bypass Policy A', async () => {
    const ctx = createCtx();
    await seedOriginal(ctx);

    const firstEdit = await ctx.workflow.savePixelEditVersion({
      assetId: 'asset-u06',
      parentVersionId: 'ver-1',
      versionId: 'ver-edit-1',
      pngBytes: makePngBytes(40),
      semver: '1.0.1',
      createdAt: '2026-12-22T00:01:00.000Z',
      setAsPreferred: true,
      supersedePreviousVersionId: 'ver-1',
    });
    expect(firstEdit.ok).toBe(true);

    const beforeRow = readRawVersionRow(ctx.sqlitePath, 'asset-u06', 'ver-1')!;
    expect(beforeRow.superseded_by_version_id).toBe('ver-edit-1');

    const secondEdit = await ctx.workflow.savePixelEditVersion({
      assetId: 'asset-u06',
      parentVersionId: 'ver-edit-1',
      versionId: 'ver-edit-2',
      pngBytes: makePngBytes(50),
      semver: '1.0.2',
      createdAt: '2026-12-22T00:02:00.000Z',
      setAsPreferred: true,
      supersedePreviousVersionId: 'ver-1',
    });
    expect(secondEdit.ok).toBe(false);
    if (!secondEdit.ok) {
      expect(secondEdit.error.code).toBe('VERSION_ALREADY_SUPERSEDED');
    }

    const checkEdit2 = await ctx.repository.getVersion('asset-u06', 'ver-edit-2');
    expect(checkEdit2.ok && checkEdit2.value).toBeNull();
    const afterRow = readRawVersionRow(ctx.sqlitePath, 'asset-u06', 'ver-1')!;
    expect(afterRow.superseded_by_version_id).toBe('ver-edit-1');
    expect(afterRow.relationships_json).toBe(beforeRow.relationships_json);
    const assetAfter = await ctx.repository.getAssetById('asset-u06');
    expect(assetAfter.ok && assetAfter.value?.currentPreferredVersionId).toBe('ver-edit-1');
  });

  it('9: rejects 2-node and 3-node supersession cycles and preserves all existing relationships verbatim', async () => {
    const ctx = createCtx();
    await seedOriginal(ctx);
    await seedDerivedVersions(ctx, 'asset-u06', [
      { versionId: 'ver-2', shade: 60, semver: '1.0.1', createdAt: '2026-12-22T00:01:00.000Z' },
      { versionId: 'ver-3', shade: 70, semver: '1.0.2', createdAt: '2026-12-22T00:02:00.000Z' },
    ]);

    expect((await ctx.workflow.supersedeVersion('asset-u06', 'ver-1', 'ver-2')).ok).toBe(true);

    // 2-node cycle: ver-2 -> ver-1 (ver-2 is unsuperseded, ver-1 -> ver-2)
    const twoNodeBeforeV1 = readRawVersionRow(ctx.sqlitePath, 'asset-u06', 'ver-1')!;
    const twoNodeBeforeV2 = readRawVersionRow(ctx.sqlitePath, 'asset-u06', 'ver-2')!;
    const twoNodeRes = await ctx.workflow.supersedeVersion('asset-u06', 'ver-2', 'ver-1');
    expect(twoNodeRes.ok).toBe(false);
    if (!twoNodeRes.ok) {
      expect(twoNodeRes.error.code).toBe('VALIDATION_CONTRACT_ERROR');
      expect(twoNodeRes.error.message).toMatch(/Cyclic supersession rejected/i);
    }
    expect(readRawVersionRow(ctx.sqlitePath, 'asset-u06', 'ver-1')).toEqual(twoNodeBeforeV1);
    expect(readRawVersionRow(ctx.sqlitePath, 'asset-u06', 'ver-2')).toEqual(twoNodeBeforeV2);

    // Extend chain: ver-1 -> ver-2 -> ver-3
    expect((await ctx.workflow.supersedeVersion('asset-u06', 'ver-2', 'ver-3')).ok).toBe(true);
    const snap1 = readRawVersionRow(ctx.sqlitePath, 'asset-u06', 'ver-1')!;
    const snap2 = readRawVersionRow(ctx.sqlitePath, 'asset-u06', 'ver-2')!;
    const snap3 = readRawVersionRow(ctx.sqlitePath, 'asset-u06', 'ver-3')!;

    // 3-node cycle via workflow: ver-3 -> ver-1
    const threeNodeWf = await ctx.workflow.supersedeVersion('asset-u06', 'ver-3', 'ver-1');
    expect(threeNodeWf.ok).toBe(false);
    if (!threeNodeWf.ok) {
      expect(threeNodeWf.error.code).toBe('VALIDATION_CONTRACT_ERROR');
      expect(threeNodeWf.error.message).toMatch(/Cyclic supersession rejected/i);
    }

    // 3-node cycle directly via markSuperseded transaction
    const threeNodeTx = await ctx.repository.runInTransaction(async (tx) => {
      await tx.markSuperseded('asset-u06', 'ver-3', 'ver-1');
    });
    expect(threeNodeTx.ok).toBe(false);
    if (!threeNodeTx.ok) {
      expect(threeNodeTx.error.code).toBe('VALIDATION_CONTRACT_ERROR');
      expect(threeNodeTx.error.message).toMatch(/Cyclic supersession rejected/i);
    }

    // All three persisted rows completely unchanged
    expect(readRawVersionRow(ctx.sqlitePath, 'asset-u06', 'ver-1')).toEqual(snap1);
    expect(readRawVersionRow(ctx.sqlitePath, 'asset-u06', 'ver-2')).toEqual(snap2);
    expect(readRawVersionRow(ctx.sqlitePath, 'asset-u06', 'ver-3')).toEqual(snap3);
  });

  it('10: rejects self-supersession across markSuperseded(), supersedeVersion(), and appendAssetVersion()', async () => {
    const ctx = createCtx();
    await seedOriginal(ctx);
    const before = readRawVersionRow(ctx.sqlitePath, 'asset-u06', 'ver-1')!;

    const txSelf = await ctx.repository.runInTransaction(async (tx) => {
      await tx.markSuperseded('asset-u06', 'ver-1', 'ver-1');
    });
    expect(txSelf.ok).toBe(false);
    if (!txSelf.ok) expect(txSelf.error.code).toBe('VALIDATION_CONTRACT_ERROR');

    const wfSelf = await ctx.workflow.supersedeVersion('asset-u06', 'ver-1', 'ver-1');
    expect(wfSelf.ok).toBe(false);
    if (!wfSelf.ok) expect(wfSelf.error.code).toBe('VALIDATION_CONTRACT_ERROR');

    const v2Bytes = makePngBytes(88);
    const v2 = makeDerivedVersion({
      assetId: 'asset-u06',
      versionId: 'ver-self',
      rootOriginalVersionId: 'ver-1',
      parentVersionId: 'ver-1',
      semver: '1.0.1',
      sha256: computeSha256Hex(v2Bytes),
      createdAt: '2026-12-22T00:01:00.000Z',
    });
    const appendSelf = await ctx.workflow.appendAssetVersion({
      assetId: 'asset-u06',
      version: v2,
      blobs: [{ bytes: v2Bytes, mimeType: 'image/png', role: 'DERIVED_LAYER' }],
      supersedePreviousVersionId: 'ver-self',
    });
    expect(appendSelf.ok).toBe(false);
    if (!appendSelf.ok) expect(appendSelf.error.code).toBe('VALIDATION_CONTRACT_ERROR');

    expect(readRawVersionRow(ctx.sqlitePath, 'asset-u06', 'ver-1')).toEqual(before);
    const checkSelf = await ctx.repository.getVersion('asset-u06', 'ver-self');
    expect(checkSelf.ok && checkSelf.value).toBeNull();
  });

  it('11: preserves missing-version and cross-asset rejection behavior with VERSION_NOT_FOUND', async () => {
    const ctx = createCtx();
    await seedOriginal(ctx, 'asset-a', 'hero_a');
    await seedOriginal(ctx, 'asset-b', 'hero_b');

    const beforeA = readRawVersionRow(ctx.sqlitePath, 'asset-a', 'ver-1')!;
    const beforeB = readRawVersionRow(ctx.sqlitePath, 'asset-b', 'ver-1')!;

    // Seed unique version only on asset-b
    await seedDerivedVersions(ctx, 'asset-b', [
      { versionId: 'ver-only-b', shade: 91, semver: '1.0.1', createdAt: '2026-12-22T00:01:00.000Z' },
    ]);

    const missingOlder = await ctx.repository.runInTransaction(async (tx) => {
      await tx.markSuperseded('asset-a', 'missing-older', 'ver-1');
    });
    expect(missingOlder.ok).toBe(false);
    if (!missingOlder.ok) expect(missingOlder.error.code).toBe('VERSION_NOT_FOUND');

    const missingNewer = await ctx.repository.runInTransaction(async (tx) => {
      await tx.markSuperseded('asset-a', 'ver-1', 'missing-newer');
    });
    expect(missingNewer.ok).toBe(false);
    if (!missingNewer.ok) expect(missingNewer.error.code).toBe('VERSION_NOT_FOUND');

    // Cross-asset newer version must fail as VERSION_NOT_FOUND for asset-a
    const crossAsset = await ctx.repository.runInTransaction(async (tx) => {
      await tx.markSuperseded('asset-a', 'ver-1', 'ver-only-b');
    });
    expect(crossAsset.ok).toBe(false);
    if (!crossAsset.ok) expect(crossAsset.error.code).toBe('VERSION_NOT_FOUND');

    const wfMissing = await ctx.workflow.supersedeVersion('asset-a', 'ver-1', 'ver-only-b');
    expect(wfMissing.ok).toBe(false);
    if (!wfMissing.ok) expect(wfMissing.error.code).toBe('VERSION_NOT_FOUND');

    expect(readRawVersionRow(ctx.sqlitePath, 'asset-a', 'ver-1')).toEqual(beforeA);
    expect(readRawVersionRow(ctx.sqlitePath, 'asset-b', 'ver-1')).toEqual(beforeB);
  });

  it('rejects repeated supersession even if relationships_json and column diverge', async () => {
    const ctx = createCtx();
    await seedOriginal(ctx);
    await seedDerivedVersions(ctx, 'asset-u06', [
      { versionId: 'ver-2', shade: 101, semver: '1.0.1', createdAt: '2026-12-22T00:01:00.000Z' },
      { versionId: 'ver-3', shade: 102, semver: '1.0.2', createdAt: '2026-12-22T00:02:00.000Z' },
    ]);

    // Simulate divergent row where superseded_by_version_id is NULL but relationships_json is already set
    const db = new DatabaseSync(ctx.sqlitePath);
    let injectedJson = '';
    try {
      const row = db
        .prepare('SELECT relationships_json FROM asset_versions WHERE asset_id = ? AND version_id = ?')
        .get('asset-u06', 'ver-1') as { relationships_json: string };
      const parsed = JSON.parse(row.relationships_json) as Record<string, unknown>;
      parsed.supersededByVersionId = 'ver-2';
      injectedJson = JSON.stringify(parsed);
      db.prepare(
        'UPDATE asset_versions SET superseded_by_version_id = NULL, relationships_json = ? WHERE asset_id = ? AND version_id = ?',
      ).run(injectedJson, 'asset-u06', 'ver-1');
    } finally {
      db.close();
    }

    const res = await ctx.repository.runInTransaction(async (tx) => {
      await tx.markSuperseded('asset-u06', 'ver-1', 'ver-3');
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('VERSION_ALREADY_SUPERSEDED');

    const after = readRawVersionRow(ctx.sqlitePath, 'asset-u06', 'ver-1')!;
    expect(after.superseded_by_version_id).toBeNull();
    expect(after.relationships_json).toBe(injectedJson);
  });

  it('12: concurrent attempts to supersede the same version cannot both succeed (single repo, dual repos, appendAssetVersion, and coordinator)', async () => {
    // 12a: Concurrent supersedeVersion() on single repository instance
    const ctx1 = createCtx('rpg-u06-conc-single-');
    await seedOriginal(ctx1);
    await seedDerivedVersions(ctx1, 'asset-u06', [
      { versionId: 'ver-2', shade: 111, semver: '1.0.1', createdAt: '2026-12-22T00:01:00.000Z' },
      { versionId: 'ver-3', shade: 112, semver: '1.0.2', createdAt: '2026-12-22T00:02:00.000Z' },
    ]);

    const [r1, r2] = await Promise.all([
      ctx1.workflow.supersedeVersion('asset-u06', 'ver-1', 'ver-2'),
      ctx1.workflow.supersedeVersion('asset-u06', 'ver-1', 'ver-3'),
    ]);
    expect([r1.ok, r2.ok].filter(Boolean)).toHaveLength(1);
    const failed1 = r1.ok ? r2 : r1;
    expect(failed1.ok).toBe(false);
    if (!failed1.ok) expect(failed1.error.code).toBe('VERSION_ALREADY_SUPERSEDED');
    const winner1 = r1.ok ? 'ver-2' : 'ver-3';
    const row1 = readRawVersionRow(ctx1.sqlitePath, 'asset-u06', 'ver-1')!;
    expect(row1.superseded_by_version_id).toBe(winner1);
    expect(JSON.parse(row1.relationships_json).supersededByVersionId).toBe(winner1);
    const asset1 = await ctx1.repository.getAssetById('asset-u06');
    expect(asset1.ok && asset1.value?.currentPreferredVersionId).toBe(winner1);

    // 12b: Concurrent markSuperseded() across TWO separate SqliteLibraryRepository connections to same DB
    const ctx2 = createCtx('rpg-u06-conc-dual-');
    await seedOriginal(ctx2);
    await seedDerivedVersions(ctx2, 'asset-u06', [
      { versionId: 'ver-2', shade: 121, semver: '1.0.1', createdAt: '2026-12-22T00:01:00.000Z' },
      { versionId: 'ver-3', shade: 122, semver: '1.0.2', createdAt: '2026-12-22T00:02:00.000Z' },
    ]);
    const repoB = new SqliteLibraryRepository(ctx2.sqlitePath);
    openRepos.push(repoB);

    const [d1, d2] = await Promise.all([
      ctx2.repository.runInTransaction(async (tx) => tx.markSuperseded('asset-u06', 'ver-1', 'ver-2')),
      repoB.runInTransaction(async (tx) => tx.markSuperseded('asset-u06', 'ver-1', 'ver-3')),
    ]);
    expect([d1.ok, d2.ok].filter(Boolean)).toHaveLength(1);
    const failedDual = d1.ok ? d2 : d1;
    expect(failedDual.ok).toBe(false);
    if (!failedDual.ok) expect(failedDual.error.code).toBe('VERSION_ALREADY_SUPERSEDED');
    const dualWinner = d1.ok ? 'ver-2' : 'ver-3';
    expect(readRawVersionRow(ctx2.sqlitePath, 'asset-u06', 'ver-1')!.superseded_by_version_id).toBe(
      dualWinner,
    );

    // 12c: Concurrent coordinator.appendVersionWithBlobs(markPreviousPreferredSuperseded: true, setAsPreferred: false)
    const ctx3 = createCtx('rpg-u06-conc-coord-fixed-');
    await seedOriginal(ctx3);
    const c2Bytes = makePngBytes(131);
    const c3Bytes = makePngBytes(132);
    const c2 = makeDerivedVersion({
      assetId: 'asset-u06',
      versionId: 'ver-2',
      rootOriginalVersionId: 'ver-1',
      parentVersionId: 'ver-1',
      semver: '1.0.1',
      sha256: computeSha256Hex(c2Bytes),
      createdAt: '2026-12-22T00:01:00.000Z',
    });
    const c3 = makeDerivedVersion({
      assetId: 'asset-u06',
      versionId: 'ver-3',
      rootOriginalVersionId: 'ver-1',
      parentVersionId: 'ver-1',
      semver: '1.0.2',
      sha256: computeSha256Hex(c3Bytes),
      createdAt: '2026-12-22T00:02:00.000Z',
    });
    const [a1, a2] = await Promise.all([
      ctx3.coordinator.appendVersionWithBlobs({
        assetId: 'asset-u06',
        version: c2,
        blobs: [{ bytes: c2Bytes, mimeType: 'image/png', role: 'DERIVED_LAYER' }],
        markPreviousPreferredSuperseded: true,
        setAsPreferred: false,
      }),
      ctx3.coordinator.appendVersionWithBlobs({
        assetId: 'asset-u06',
        version: c3,
        blobs: [{ bytes: c3Bytes, mimeType: 'image/png', role: 'DERIVED_LAYER' }],
        markPreviousPreferredSuperseded: true,
        setAsPreferred: false,
      }),
    ]);
    expect([a1.ok, a2.ok].filter(Boolean)).toHaveLength(1);
    const coordFail = a1.ok ? a2 : a1;
    expect(coordFail.ok).toBe(false);
    if (!coordFail.ok) expect(coordFail.error.code).toBe('VERSION_ALREADY_SUPERSEDED');
    const coordWinner = a1.ok ? 'ver-2' : 'ver-3';
    const coordLoser = a1.ok ? 'ver-3' : 'ver-2';
    expect(readRawVersionRow(ctx3.sqlitePath, 'asset-u06', 'ver-1')!.superseded_by_version_id).toBe(
      coordWinner,
    );
    const loserCheck = await ctx3.repository.getVersion('asset-u06', coordLoser);
    expect(loserCheck.ok && loserCheck.value).toBeNull();

    // 12d: Concurrent coordinator.appendVersionWithBlobs(markPreviousPreferredSuperseded: true, setAsPreferred: true)
    // Reading currentPreferredVersionId INSIDE the transaction guarantees v1 is superseded once and never overwritten
    const ctx4 = createCtx('rpg-u06-conc-coord-chain-');
    await seedOriginal(ctx4);
    const ch2Bytes = makePngBytes(141);
    const ch3Bytes = makePngBytes(142);
    const ch2 = makeDerivedVersion({
      assetId: 'asset-u06',
      versionId: 'ver-2',
      rootOriginalVersionId: 'ver-1',
      parentVersionId: 'ver-1',
      semver: '1.0.1',
      sha256: computeSha256Hex(ch2Bytes),
      createdAt: '2026-12-22T00:01:00.000Z',
    });
    const ch3 = makeDerivedVersion({
      assetId: 'asset-u06',
      versionId: 'ver-3',
      rootOriginalVersionId: 'ver-1',
      parentVersionId: 'ver-1',
      semver: '1.0.2',
      sha256: computeSha256Hex(ch3Bytes),
      createdAt: '2026-12-22T00:02:00.000Z',
    });
    const [chRes1, chRes2] = await Promise.all([
      ctx4.coordinator.appendVersionWithBlobs({
        assetId: 'asset-u06',
        version: ch2,
        blobs: [{ bytes: ch2Bytes, mimeType: 'image/png', role: 'DERIVED_LAYER' }],
        markPreviousPreferredSuperseded: true,
        setAsPreferred: true,
      }),
      ctx4.coordinator.appendVersionWithBlobs({
        assetId: 'asset-u06',
        version: ch3,
        blobs: [{ bytes: ch3Bytes, mimeType: 'image/png', role: 'DERIVED_LAYER' }],
        markPreviousPreferredSuperseded: true,
        setAsPreferred: true,
      }),
    ]);
    expect(chRes1.ok).toBe(true);
    expect(chRes2.ok).toBe(true);
    const v1Target = readRawVersionRow(ctx4.sqlitePath, 'asset-u06', 'ver-1')!.superseded_by_version_id;
    expect(['ver-2', 'ver-3']).toContain(v1Target);
    const secondNode = v1Target === 'ver-2' ? 'ver-3' : 'ver-2';
    expect(readRawVersionRow(ctx4.sqlitePath, 'asset-u06', v1Target!)!.superseded_by_version_id).toBe(
      secondNode,
    );
    expect(readRawVersionRow(ctx4.sqlitePath, 'asset-u06', secondNode)!.superseded_by_version_id).toBeNull();
    const finalAsset4 = await ctx4.repository.getAssetById('asset-u06');
    expect(finalAsset4.ok && finalAsset4.value?.currentPreferredVersionId).toBe(secondNode);

    // 12e: Concurrent appendAssetVersion() explicitly targeting supersedePreviousVersionId: 'ver-1'
    const ctx5 = createCtx('rpg-u06-conc-append-wf-');
    await seedOriginal(ctx5);
    const w2Bytes = makePngBytes(151);
    const w3Bytes = makePngBytes(152);
    const w2 = makeDerivedVersion({
      assetId: 'asset-u06',
      versionId: 'ver-2',
      rootOriginalVersionId: 'ver-1',
      parentVersionId: 'ver-1',
      semver: '1.0.1',
      sha256: computeSha256Hex(w2Bytes),
      createdAt: '2026-12-22T00:01:00.000Z',
    });
    const w3 = makeDerivedVersion({
      assetId: 'asset-u06',
      versionId: 'ver-3',
      rootOriginalVersionId: 'ver-1',
      parentVersionId: 'ver-1',
      semver: '1.0.2',
      sha256: computeSha256Hex(w3Bytes),
      createdAt: '2026-12-22T00:02:00.000Z',
    });
    const [wfA, wfB] = await Promise.all([
      ctx5.workflow.appendAssetVersion({
        assetId: 'asset-u06',
        version: w2,
        blobs: [{ bytes: w2Bytes, mimeType: 'image/png', role: 'DERIVED_LAYER' }],
        setAsPreferred: true,
        supersedePreviousVersionId: 'ver-1',
      }),
      ctx5.workflow.appendAssetVersion({
        assetId: 'asset-u06',
        version: w3,
        blobs: [{ bytes: w3Bytes, mimeType: 'image/png', role: 'DERIVED_LAYER' }],
        setAsPreferred: true,
        supersedePreviousVersionId: 'ver-1',
      }),
    ]);
    expect([wfA.ok, wfB.ok].filter(Boolean)).toHaveLength(1);
    const wfFail = wfA.ok ? wfB : wfA;
    expect(wfFail.ok).toBe(false);
    if (!wfFail.ok) expect(wfFail.error.code).toBe('VERSION_ALREADY_SUPERSEDED');
  });

  it('13: enforces D-03 non-supersession when appending without an explicit supersession request', async () => {
    const ctx = createCtx();
    await seedOriginal(ctx);
    const v1Initial = readRawVersionRow(ctx.sqlitePath, 'asset-u06', 'ver-1')!;
    expect(v1Initial.superseded_by_version_id).toBeNull();

    // appendAssetVersion without supersedePreviousVersionId
    const b2 = makePngBytes(161);
    const v2 = makeDerivedVersion({
      assetId: 'asset-u06',
      versionId: 'ver-2',
      rootOriginalVersionId: 'ver-1',
      parentVersionId: 'ver-1',
      semver: '1.0.1',
      sha256: computeSha256Hex(b2),
      createdAt: '2026-12-22T00:01:00.000Z',
    });
    expect(
      (
        await ctx.workflow.appendAssetVersion({
          assetId: 'asset-u06',
          version: v2,
          blobs: [{ bytes: b2, mimeType: 'image/png', role: 'DERIVED_LAYER' }],
          setAsPreferred: true,
        })
      ).ok,
    ).toBe(true);

    // coordinator.appendVersionWithBlobs without markPreviousPreferredSuperseded
    const b3 = makePngBytes(162);
    const v3 = makeDerivedVersion({
      assetId: 'asset-u06',
      versionId: 'ver-3',
      rootOriginalVersionId: 'ver-1',
      parentVersionId: 'ver-2',
      semver: '1.0.2',
      sha256: computeSha256Hex(b3),
      createdAt: '2026-12-22T00:02:00.000Z',
    });
    expect(
      (
        await ctx.coordinator.appendVersionWithBlobs({
          assetId: 'asset-u06',
          version: v3,
          blobs: [{ bytes: b3, mimeType: 'image/png', role: 'DERIVED_LAYER' }],
          setAsPreferred: true,
        })
      ).ok,
    ).toBe(true);

    // savePixelEditVersion without supersedePreviousVersionId
    expect(
      (
        await ctx.workflow.savePixelEditVersion({
          assetId: 'asset-u06',
          parentVersionId: 'ver-3',
          versionId: 'ver-4',
          pngBytes: makePngBytes(163),
          semver: '1.0.3',
          createdAt: '2026-12-22T00:03:00.000Z',
          setAsPreferred: true,
        })
      ).ok,
    ).toBe(true);

    expect(readRawVersionRow(ctx.sqlitePath, 'asset-u06', 'ver-1')).toEqual(v1Initial);
    expect(readRawVersionRow(ctx.sqlitePath, 'asset-u06', 'ver-2')!.superseded_by_version_id).toBeNull();
    expect(readRawVersionRow(ctx.sqlitePath, 'asset-u06', 'ver-3')!.superseded_by_version_id).toBeNull();
    expect(readRawVersionRow(ctx.sqlitePath, 'asset-u06', 'ver-4')!.superseded_by_version_id).toBeNull();
  });

  it('14: preserves valid append, preferred-version promotion, provenance lineage, and immutable-version safeguards', async () => {
    const ctx = createCtx();
    await seedOriginal(ctx);
    const b2 = makePngBytes(171);
    const v2 = makeDerivedVersion({
      assetId: 'asset-u06',
      versionId: 'ver-2',
      rootOriginalVersionId: 'ver-1',
      parentVersionId: 'ver-1',
      semver: '1.0.1',
      sha256: computeSha256Hex(b2),
      createdAt: '2026-12-22T00:01:00.000Z',
    });

    const app = await ctx.workflow.appendAssetVersion({
      assetId: 'asset-u06',
      version: v2,
      blobs: [{ bytes: b2, mimeType: 'image/png', role: 'DERIVED_LAYER' }],
      setAsPreferred: true,
      supersedePreviousVersionId: 'ver-1',
    });
    expect(app.ok).toBe(true);

    // Duplicate version ID rejected as IMMUTABLE_VERSION_CONFLICT
    const dup = await ctx.workflow.appendAssetVersion({ assetId: 'asset-u06', version: v2 });
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.error.code).toBe('IMMUTABLE_VERSION_CONFLICT');

    // Superseded version cannot be selected as preferred by default
    const selectOld = await ctx.workflow.selectPreferredVersion('asset-u06', 'ver-1');
    expect(selectOld.ok).toBe(false);

    // Provenance lineage remains intact
    const prov = await ctx.query.inspectAssetProvenance('asset-u06');
    expect(prov.ok).toBe(true);
    if (prov.ok) {
      const p1 = prov.value.versions.find((v) => v.versionId === 'ver-1')!;
      const p2 = prov.value.versions.find((v) => v.versionId === 'ver-2')!;
      expect(p1.supersededByVersionId).toBe('ver-2');
      expect(p2.lineageToRoot).toEqual(['ver-2', 'ver-1']);
      expect(p2.missingLinks).toEqual([]);
    }

    const asset = (await ctx.repository.getAssetById('asset-u06')) as { ok: true; value: UniversalAsset };
    expect(asset.ok).toBe(true);
    expect(asset.value.currentPreferredVersionId).toBe('ver-2');
  });
});
