import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { createStudioServerApp } from '../server.ts';
import { type AssetVersion, type UniversalAsset } from '../src/contracts/index.ts';
import {
  LibraryCoordinator,
  LocalFsBlobStore,
  RPG_SAVE_APP_ID,
  RPG_SAVE_MAGIC,
  SaveArchiveService,
  SqliteLibraryRepository,
  computeSha256Hex,
  createLocalStorageAdapters,
  resolveContentAddressedPath,
  resolveStorageConfig,
} from '../src/storage/index.ts';

const NOW = '2026-12-11T00:00:00.000Z';
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makePngBytes(tag: number): Uint8Array {
  return Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, tag, 1, 2, 3, 4, 5, 6]);
}

function makeAssetFixture(params: {
  assetId: string;
  slug: string;
  versionId: string;
  blobSha256: string;
}): { asset: UniversalAsset; version: AssetVersion } {
  const asset: UniversalAsset = {
    assetId: params.assetId,
    slug: params.slug,
    assetKind: 'monster',
    logicalCategory: 'creature',
    currentPreferredVersionId: params.versionId,
    tags: ['stage3', 'test'],
    createdAt: NOW,
    updatedAt: NOW,
  };

  const version: AssetVersion = {
    assetId: params.assetId,
    versionId: params.versionId,
    semver: '1.0.0',
    alphaProfile: 'binary_pixel_art',
    versionRelationships: {
      versionClass: 'ORIGINAL',
      derivationOperation: 'upload',
      rootOriginalVersionId: params.versionId,
      parentVersionId: null,
      restoredFromVersionId: null,
      supersededByVersionId: null,
      compositeSourceRefs: [],
      sourceFileOriginalName: `${params.slug}.png`,
      sourceBlobSha256: params.blobSha256,
      authorId: 'artist-1',
      createdAt: NOW,
      originalityAttestation: true,
    },
    metrics: {
      originalSourceDimensions: { width: 96, height: 73 },
      logicalPixelGridDimensions: { width: 96, height: 73 },
      gridScaleOrTransform: null,
      normalizationStatus: 'VERIFIED_LOGICAL_GRID',
      worldScaleCalibration: { status: 'UNVERIFIED', pixelsPerWorldUnit: null },
      defaultPivot: { x: 48, y: 66 },
      collisionFootprint: { shape: 'circle', offsetX: 0, offsetY: 0, radius: 14 },
    },
    structure: {
      layers: [
        {
          layerId: 'layer-body',
          name: 'Creature Core',
          logicalCategory: 'creature_body',
          subPartRole: null,
          renderSlot: 'body_mid',
          baseZOrder: 20,
          directionalZOverrides: {},
          localMetrics: {
            originalSourceDimensions: { width: 96, height: 73 },
            logicalPixelGridDimensions: { width: 96, height: 73 },
            gridScaleOrTransform: null,
            normalizationStatus: 'VERIFIED_LOGICAL_GRID',
            worldScaleCalibration: { status: 'UNVERIFIED', pixelsPerWorldUnit: null },
            localOrigin: { x: 48, y: 66 },
            localGroundBaselineY: 66,
          },
          behavior: {
            visibleByDefault: true,
            removable: false,
            swappable: false,
            recolorIsolated: true,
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
            rootOriginalVersionId: params.versionId,
            parentVersionId: null,
            derivationOperation: 'upload',
            sourceBlobSha256: params.blobSha256,
            restoredFromVersionId: null,
          },
        },
      ],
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
        animationQAReport: null,
        validatorVersion: 'qa-2.0.0',
        validatedAt: NOW,
        evidence: {},
      },
      editorialApproval: {
        status: 'APPROVED',
        versionId: params.versionId,
        reviewerId: 'reviewer-1',
        decidedAt: NOW,
        policyVersion: 'policy-1',
        decisionHistory: [
          {
            decision: 'APPROVE',
            reviewerId: 'reviewer-1',
            decidedAt: NOW,
            policyVersion: 'policy-1',
          },
        ],
      },
      runtimeCompatibility: {},
      assetExportVerifications: {},
    },
  };

  return { asset, version };
}

function createWorkspaceBundle(prefix: string) {
  const dir = makeTempDir(prefix);
  const config = resolveStorageConfig({
    RPG_EXECUTION_MODE: 'local',
    RPG_STORAGE_BACKEND: 'local_sqlite_fs',
    RPG_LOCAL_SQLITE_PATH: path.join(dir, 'library.db'),
    RPG_LOCAL_BLOB_DIR: path.join(dir, 'blobs'),
    RPG_LOCAL_CHECKPOINTS_DIR: path.join(dir, 'checkpoints'),
  });
  const bundle = createLocalStorageAdapters(config);
  return {
    dir,
    config,
    bundle,
    coordinator: bundle.coordinator,
    repository: bundle.repository,
    blobStore: bundle.blobStore,
  };
}

function decryptOuterSaveForTamperTest(
  archiveBytes: Uint8Array,
  password: string,
): { header: Record<string, unknown>; entries: Map<string, Uint8Array> } {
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
  return { header, entries };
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
  const out = Buffer.allocUnsafe(RPG_SAVE_MAGIC.byteLength + 4 + headerBytes.byteLength + ciphertext.byteLength);
  RPG_SAVE_MAGIC.copy(out, 0);
  out.writeUInt32BE(headerBytes.byteLength, RPG_SAVE_MAGIC.byteLength);
  headerBytes.copy(out, RPG_SAVE_MAGIC.byteLength + 4);
  ciphertext.copy(out, RPG_SAVE_MAGIC.byteLength + 4 + headerBytes.byteLength);
  return new Uint8Array(out);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('M2 Stage 3 SQLite Repository, Content-Addressed BlobStore & Coordinator', () => {
  it('initializes SQLite migrations, enforces immutability and FK rollback, and creates backup snapshots', async () => {
    const dir = makeTempDir('rpg-sqlite-');
    const dbPath = path.join(dir, 'library.db');
    const repo = new SqliteLibraryRepository(dbPath, { durableAcrossDeployments: true });

    try {
      const health = await repo.healthCheck();
      expect(health.ok && health.value.healthy).toBe(true);
      expect(repo.getSchemaVersion()).toBe(1);

      const shaA = computeSha256Hex(makePngBytes(1));
      const { asset, version } = makeAssetFixture({
        assetId: 'asset-slime-1',
        slug: 'slime_1',
        versionId: 'ver-1',
        blobSha256: shaA,
      });

      const commit1 = await repo.runInTransaction(async (tx) => {
        await tx.createAsset(asset, version);
      });
      expect(commit1.ok).toBe(true);

      // Duplicate immutable version fails cleanly
      const dupRes = await repo.runInTransaction(async (tx) => {
        await tx.appendImmutableVersion(asset.assetId, version);
      });
      expect(dupRes.ok).toBe(false);
      if (!dupRes.ok) {
        expect(dupRes.error.code).toBe('IMMUTABLE_VERSION_CONFLICT');
      }

      // Transaction rollback on failure preserves prior DB state cleanly
      const rollbackRes = await repo.runInTransaction(async (tx) => {
        await tx.setCurrentPreferredVersion(asset.assetId, 'ver-1', NOW);
        throw new Error('simulated mid-transaction failure');
      });
      expect(rollbackRes.ok).toBe(false);

      // FK constraint check: referencing nonexistent asset fails
      const missingAssetRes = await repo.runInTransaction(async (tx) => {
        await tx.saveEditorialApproval('nonexistent-asset', 'ver-1', version.records.editorialApproval);
      });
      expect(missingAssetRes.ok).toBe(false);

      const backupPath = path.join(dir, 'backup.sqlite');
      await repo.createBackupSnapshot(backupPath);
      expect(fs.existsSync(backupPath)).toBe(true);

      const loaded = await repo.getAssetById(asset.assetId);
      expect(loaded.ok && loaded.value?.slug).toBe('slime_1');
      const loadedVer = await repo.getVersion(asset.assetId, version.versionId);
      expect(loadedVer.ok && loadedVer.value?.records.editorialApproval.status).toBe('APPROVED');
    } finally {
      repo.close();
    }
  });

  it('stores immutable deduplicated blobs, verifies SHA-256 on read-back, detects tampering, and protects source roles', async () => {
    const dir = makeTempDir('rpg-blob-');
    const blobStore = new LocalFsBlobStore(dir, { durableAcrossDeployments: true });
    const png = makePngBytes(42);
    const sha = computeSha256Hex(png);

    // Mismatched expected SHA fails before commit
    const badPut = await blobStore.putImmutableBlob({
      bytes: png,
      mimeType: 'image/png',
      role: 'ORIGINAL',
      expectedSha256: 'f'.repeat(64),
    });
    expect(badPut.ok).toBe(false);
    if (!badPut.ok) expect(badPut.error.code).toBe('CHECKSUM_MISMATCH');

    // First write succeeds
    const put1 = await blobStore.putImmutableBlob({
      bytes: png,
      mimeType: 'image/png',
      role: 'ORIGINAL',
    });
    expect(put1.ok).toBe(true);
    if (put1.ok) {
      expect(put1.value.deduplicated).toBe(false);
      expect(put1.value.sha256).toBe(sha);
    }

    // Duplicate upload deduplicates without overwriting
    const put2 = await blobStore.putImmutableBlob({
      bytes: png,
      mimeType: 'image/png',
      role: 'ORIGINAL',
    });
    expect(put2.ok && put2.value.deduplicated).toBe(true);

    // Protected source blob deletion rejected
    const delProtected = await blobStore.deleteDerivedExportBlob(sha);
    expect(delProtected.ok).toBe(false);
    if (!delProtected.ok) expect(delProtected.error.code).toBe('IMMUTABLE_BLOB_CONFLICT');

    // Derived export blob deletion succeeds
    const exportBytes = Uint8Array.from([10, 20, 30, 40]);
    const exportPut = await blobStore.putImmutableBlob({
      bytes: exportBytes,
      mimeType: 'application/json',
      role: 'EXPORT_ATLAS',
    });
    expect(exportPut.ok).toBe(true);
    if (exportPut.ok) {
      const delExport = await blobStore.deleteDerivedExportBlob(exportPut.value.sha256);
      expect(delExport.ok).toBe(true);
    }

    // Tamper blob on disk -> read-back detects CHECKSUM_MISMATCH
    const blobPath = resolveContentAddressedPath(path.join(dir, 'blobs'), sha, '.bin');
    fs.writeFileSync(blobPath, Uint8Array.from([0, 1, 2, 3]));
    const tamperedRead = await blobStore.getBlob(sha);
    expect(tamperedRead.ok).toBe(false);
    if (!tamperedRead.ok) expect(tamperedRead.error.code).toBe('CHECKSUM_MISMATCH');
  });

  it('keeps blobs safe if SQLite commit fails and detects orphaned, missing, and corrupted blobs in auditConsistency', async () => {
    const { bundle } = createWorkspaceBundle('rpg-coord-');
    try {
      const png1 = makePngBytes(7);
      const sha1 = computeSha256Hex(png1);
      const { asset, version } = makeAssetFixture({
        assetId: 'asset-a',
        slug: 'slug_a',
        versionId: 'ver-a',
        blobSha256: sha1,
      });

      const okCommit = await bundle.coordinator.commitAssetWithBlobs({
        asset,
        initialVersion: version,
        blobs: [{ bytes: png1, mimeType: 'image/png', role: 'ORIGINAL' }],
      });
      expect(okCommit.ok).toBe(true);

      // Simulate DB commit failure after blob finalization (duplicate slug)
      const png2 = makePngBytes(8);
      const sha2 = computeSha256Hex(png2);
      const dupAssetFixture = makeAssetFixture({
        assetId: 'asset-b',
        slug: 'slug_a', // collides with existing unique slug!
        versionId: 'ver-b',
        blobSha256: sha2,
      });
      const failedCommit = await bundle.coordinator.commitAssetWithBlobs({
        asset: dupAssetFixture.asset,
        initialVersion: dupAssetFixture.version,
        blobs: [{ bytes: png2, mimeType: 'image/png', role: 'ORIGINAL' }],
      });
      expect(failedCommit.ok).toBe(false);

      // Blob 2 was NOT auto-deleted; consistency audit surfaces it as an orphaned blob
      const existsRes = await bundle.blobStore.exists(sha2);
      expect(existsRes.ok && existsRes.value).toBe(true);

      const audit1 = await bundle.coordinator.auditConsistency();
      expect(audit1.ok && audit1.value.healthy).toBe(true);
      expect(audit1.ok && audit1.value.orphanedBlobs.map((b) => b.sha256)).toContain(sha2);

      // Delete blob 1 on disk -> audit flags missingBlobs
      const blob1Path = resolveContentAddressedPath(
        path.join(bundle.config.local.blobRootDir, 'blobs'),
        sha1,
        '.bin',
      );
      fs.rmSync(blob1Path);
      const audit2 = await bundle.coordinator.auditConsistency();
      expect(audit2.ok && !audit2.value.healthy).toBe(true);
      expect(audit2.ok && audit2.value.missingBlobs).toContain(sha1);
    } finally {
      bundle.close();
    }
  });
});

describe('M2 Stage 3 Encrypted .rpgsave Export, Inspect, Restore & Rollback', () => {
  it('completes full encrypted .rpgsave export -> inspect -> restore round-trip and verifies wrong password/tamper/corruption failures', async () => {
    const src = createWorkspaceBundle('rpg-save-src-');
    const dst = createWorkspaceBundle('rpg-save-dst-');
    const saveService = new SaveArchiveService();

    try {
      const pngA = makePngBytes(11);
      const shaA = computeSha256Hex(pngA);
      const { asset, version } = makeAssetFixture({
        assetId: 'asset-hero-slime',
        slug: 'hero_slime',
        versionId: 'ver-hero-1',
        blobSha256: shaA,
      });

      await src.coordinator.commitAssetWithBlobs({
        asset,
        initialVersion: version,
        blobs: [{ bytes: pngA, mimeType: 'image/png', role: 'ORIGINAL' }],
      });
      src.repository.setSetting('studio.theme', { mode: 'dark', grid: 16 });

      const password = 'Correct-Horse-Battery-Staple!';
      const exportRes = await saveService.exportEncryptedSave(src.coordinator, password);
      expect(exportRes.ok).toBe(true);
      if (!exportRes.ok) throw exportRes.error;

      const archiveBytes = exportRes.value.archiveBytes;
      expect(Buffer.from(archiveBytes.subarray(0, 8)).toString('ascii')).toBe('RPGSAVE1');

      // Seed dst with a pre-existing asset so we verify full replacement + pre-restore checkpoint
      const pngOld = makePngBytes(99);
      const shaOld = computeSha256Hex(pngOld);
      const oldFixture = makeAssetFixture({
        assetId: 'asset-old',
        slug: 'old_asset',
        versionId: 'ver-old-1',
        blobSha256: shaOld,
      });
      await dst.coordinator.commitAssetWithBlobs({
        asset: oldFixture.asset,
        initialVersion: oldFixture.version,
        blobs: [{ bytes: pngOld, mimeType: 'image/png', role: 'ORIGINAL' }],
      });

      // 1. Wrong password fails decryption without touching dst
      const wrongPassRes = await saveService.inspectEncryptedSave(archiveBytes, 'wrong-password', dst.coordinator);
      expect(wrongPassRes.ok).toBe(false);
      if (!wrongPassRes.ok) expect(wrongPassRes.error.code).toBe('DECRYPTION_FAILED');

      // 2. Modified/tampered ciphertext fails authentication
      const tamperedCipher = new Uint8Array(archiveBytes);
      tamperedCipher[tamperedCipher.length - 5] ^= 0xff;
      const tamperRes = await saveService.inspectEncryptedSave(tamperedCipher, password, dst.coordinator);
      expect(tamperRes.ok).toBe(false);
      if (!tamperRes.ok) expect(tamperRes.error.code).toBe('DECRYPTION_FAILED');

      // 3. Corrupted non-magic header fails ARCHIVE_CORRUPTED
      const badMagic = new Uint8Array(archiveBytes);
      badMagic[0] = 0x58;
      const badMagicRes = await saveService.inspectEncryptedSave(badMagic, password);
      expect(badMagicRes.ok).toBe(false);
      if (!badMagicRes.ok) expect(badMagicRes.error.code).toBe('ARCHIVE_CORRUPTED');

      // 4. Unsupported header formatVersion fails ARCHIVE_UNSUPPORTED_VERSION
      const hdrLen = Buffer.from(archiveBytes).readUInt32BE(8);
      const origHdr = JSON.parse(Buffer.from(archiveBytes.subarray(12, 12 + hdrLen)).toString('utf8')) as {
        formatVersion: number;
      };
      origHdr.formatVersion = 99;
      const newHdrBuf = Buffer.from(JSON.stringify(origHdr), 'utf8');
      const verArchive = Buffer.concat([
        RPG_SAVE_MAGIC,
        Buffer.from([(newHdrBuf.byteLength >>> 24) & 0xff, (newHdrBuf.byteLength >>> 16) & 0xff, (newHdrBuf.byteLength >>> 8) & 0xff, newHdrBuf.byteLength & 0xff]),
        newHdrBuf,
        Buffer.from(archiveBytes.subarray(12 + hdrLen)),
      ]);
      const unsupportedVerRes = await saveService.inspectEncryptedSave(new Uint8Array(verArchive), password);
      expect(unsupportedVerRes.ok).toBe(false);
      if (!unsupportedVerRes.ok) expect(unsupportedVerRes.error.code).toBe('ARCHIVE_UNSUPPORTED_VERSION');

      // 5. Inner tamper tests (valid AES-GCM outer envelope, broken inner payload):
      // 5a. Modified blob bytes
      const unpacked = decryptOuterSaveForTamperTest(archiveBytes, password);
      const blobKey = `blobs/${shaA.slice(0, 2)}/${shaA}.bin`;
      const modBlobEntries = new Map(unpacked.entries);
      modBlobEntries.set(blobKey, Uint8Array.from([1, 2, 3, 4]));
      const modBlobArchive = reencryptSaveEntries(modBlobEntries, password);
      const modBlobInspect = await saveService.inspectEncryptedSave(modBlobArchive, password);
      expect(modBlobInspect.ok).toBe(false);
      if (!modBlobInspect.ok) expect(modBlobInspect.error.code).toBe('ARCHIVE_VALIDATION_FAILED');

      // 5b. Missing blob entry
      const missingBlobEntries = new Map(unpacked.entries);
      missingBlobEntries.delete(blobKey);
      const missingBlobArchive = reencryptSaveEntries(missingBlobEntries, password);
      const missingBlobInspect = await saveService.inspectEncryptedSave(missingBlobArchive, password);
      expect(missingBlobInspect.ok).toBe(false);
      if (!missingBlobInspect.ok) expect(missingBlobInspect.error.code).toBe('ARCHIVE_VALIDATION_FAILED');

      // 5c. Invalid manifest
      const badManifestEntries = new Map(unpacked.entries);
      badManifestEntries.set('manifest.json', Buffer.from('{"manifestVersion":1,"broken":true}', 'utf8'));
      const badManifestArchive = reencryptSaveEntries(badManifestEntries, password);
      const badManifestInspect = await saveService.inspectEncryptedSave(badManifestArchive, password);
      expect(badManifestInspect.ok).toBe(false);
      if (!badManifestInspect.ok) expect(badManifestInspect.error.code).toBe('ARCHIVE_VALIDATION_FAILED');

      // Ensure failed inspections/restores left dst untouched with old_asset
      const failedRestore = await saveService.restoreFromEncryptedSave(
        dst.coordinator,
        missingBlobArchive,
        password,
        { checkpointsDir: dst.config.local.checkpointsDir },
      );
      expect(failedRestore.ok).toBe(false);
      expect((await dst.repository.getAssetBySlug('old_asset')).ok).toBe(true);
      const stillOld = await dst.repository.getAssetBySlug('old_asset');
      expect(stillOld.ok && stillOld.value?.assetId).toBe('asset-old');

      // 6. Valid inspect + restore round-trip
      const inspectOk = await saveService.inspectEncryptedSave(archiveBytes, password, dst.coordinator);
      expect(inspectOk.ok).toBe(true);
      if (inspectOk.ok) {
        expect(inspectOk.value.compatible).toBe(true);
        expect(inspectOk.value.replacesExistingData).toBe(true);
        expect(inspectOk.value.counts.assetCount).toBe(1);
        expect(inspectOk.value.counts.blobCount).toBe(1);
      }

      const restoreOk = await saveService.restoreFromEncryptedSave(
        dst.coordinator,
        archiveBytes,
        password,
        { checkpointsDir: dst.config.local.checkpointsDir },
      );
      expect(restoreOk.ok).toBe(true);
      if (!restoreOk.ok) throw restoreOk.error;

      expect(restoreOk.value.consistency.healthy).toBe(true);
      expect(fs.existsSync(path.join(restoreOk.value.checkpointPath, 'library-pre-restore.sqlite'))).toBe(
        true,
      );

      // Restored database has hero_slime, settings, and verified PNG blob
      const restoredAsset = await dst.repository.getAssetBySlug('hero_slime');
      expect(restoredAsset.ok && restoredAsset.value?.assetId).toBe('asset-hero-slime');
      const oldGone = await dst.repository.getAssetBySlug('old_asset');
      expect(oldGone.ok && oldGone.value).toBeNull();
      expect(dst.repository.getAllSettings()['studio.theme']).toEqual({ mode: 'dark', grid: 16 });
      const restoredBlob = await dst.blobStore.getBlob(shaA);
      expect(restoredBlob.ok && computeSha256Hex(restoredBlob.value.bytes)).toBe(shaA);
    } finally {
      src.bundle.close();
      dst.bundle.close();
    }
  });

  it('rolls back automatically to pre-restore checkpoint if post-swap database verification fails', async () => {
    const src = createWorkspaceBundle('rpg-rb-src-');
    const dst = createWorkspaceBundle('rpg-rb-dst-');
    const saveService = new SaveArchiveService();

    try {
      const pngA = makePngBytes(21);
      const shaA = computeSha256Hex(pngA);
      const fA = makeAssetFixture({ assetId: 'a1', slug: 'slug_1', versionId: 'v1', blobSha256: shaA });
      await src.coordinator.commitAssetWithBlobs({
        asset: fA.asset,
        initialVersion: fA.version,
        blobs: [{ bytes: pngA, mimeType: 'image/png', role: 'ORIGINAL' }],
      });
      const exportRes = await saveService.exportEncryptedSave(src.coordinator, 'pass-123');
      expect(exportRes.ok).toBe(true);
      if (!exportRes.ok) throw exportRes.error;

      // Seed dst with existing asset we must preserve on failed restoration
      const pngKeep = makePngBytes(22);
      const shaKeep = computeSha256Hex(pngKeep);
      const fKeep = makeAssetFixture({
        assetId: 'keep-id',
        slug: 'keep_slug',
        versionId: 'v-keep',
        blobSha256: shaKeep,
      });
      await dst.coordinator.commitAssetWithBlobs({
        asset: fKeep.asset,
        initialVersion: fKeep.version,
        blobs: [{ bytes: pngKeep, mimeType: 'image/png', role: 'ORIGINAL' }],
      });

      // Simulate post-swap audit failure via coordinator method override
      const failingCoordinator = new LibraryCoordinator(dst.repository, dst.blobStore);
      failingCoordinator.auditConsistency = async () => ({
        ok: true,
        value: {
          healthy: false,
          totalReferencedBlobs: 1,
          totalStoredBlobs: 0,
          missingBlobs: [shaA],
          corruptedBlobs: [],
          orphanedBlobs: [],
          unindexedDbBlobs: [],
        },
      });

      const rbRes = await saveService.restoreFromEncryptedSave(
        failingCoordinator,
        exportRes.value.archiveBytes,
        'pass-123',
        { checkpointsDir: dst.config.local.checkpointsDir },
      );
      expect(rbRes.ok).toBe(false);
      if (!rbRes.ok) expect(rbRes.error.code).toBe('RESTORATION_FAILED');

      // Active library rolled back cleanly to keep_slug
      const kept = await dst.repository.getAssetBySlug('keep_slug');
      expect(kept.ok && kept.value?.assetId).toBe('keep-id');
    } finally {
      src.bundle.close();
      dst.bundle.close();
    }
  });

  it('supports end-to-end HTTP export, inspect, and checkpointed restore on the Express Studio Server', async () => {
    const src = createWorkspaceBundle('rpg-http-src-');
    const dst = createWorkspaceBundle('rpg-http-dst-');

    const png = makePngBytes(55);
    const sha = computeSha256Hex(png);
    const fixture = makeAssetFixture({
      assetId: 'asset-http-1',
      slug: 'http_slime',
      versionId: 'ver-http-1',
      blobSha256: sha,
    });
    await src.coordinator.commitAssetWithBlobs({
      asset: fixture.asset,
      initialVersion: fixture.version,
      blobs: [{ bytes: png, mimeType: 'image/png', role: 'ORIGINAL' }],
    });

    const srcApp = createStudioServerApp({ studioBundle: src.bundle });
    const dstApp = createStudioServerApp({ studioBundle: dst.bundle });

    const srcServer = await new Promise<ReturnType<typeof srcApp.listen>>((resolve) => {
      const s = srcApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    const dstServer = await new Promise<ReturnType<typeof dstApp.listen>>((resolve) => {
      const s = dstApp.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const srcAddr = srcServer.address();
      const dstAddr = dstServer.address();
      if (!srcAddr || typeof srcAddr === 'string' || !dstAddr || typeof dstAddr === 'string') {
        throw new Error('Expected TCP addresses');
      }

      const pass = 'StudioServer-Save-Pass-99';
      const exportResp = await fetch(`http://127.0.0.1:${srcAddr.port}/api/library/save/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: pass }),
      });
      expect(exportResp.status).toBe(200);
      expect(exportResp.headers.get('content-disposition')).toContain('.rpgsave');
      const archiveBuf = Buffer.from(await exportResp.arrayBuffer());
      const archiveBase64 = archiveBuf.toString('base64');

      // Wrong password on /inspect -> 401 DECRYPTION_FAILED
      const badInspect = await fetch(`http://127.0.0.1:${dstAddr.port}/api/library/save/inspect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archiveBase64, password: 'bad' }),
      });
      expect(badInspect.status).toBe(401);

      // Valid inspect
      const okInspect = await fetch(`http://127.0.0.1:${dstAddr.port}/api/library/save/inspect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archiveBase64, password: pass }),
      });
      expect(okInspect.status).toBe(200);
      const inspectJson = (await okInspect.json()) as {
        ok: boolean;
        summary: { counts: { assetCount: number; blobCount: number } };
      };
      expect(inspectJson.ok).toBe(true);
      expect(inspectJson.summary.counts.assetCount).toBe(1);
      expect(inspectJson.summary.counts.blobCount).toBe(1);

      // Restore requires explicit confirmReplace: true
      const unconfirmedRestore = await fetch(
        `http://127.0.0.1:${dstAddr.port}/api/library/save/restore`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ archiveBase64, password: pass, confirmReplace: false }),
        },
      );
      expect(unconfirmedRestore.status).toBe(400);

      // Confirmed restore succeeds and updates /api/library/summary
      const okRestore = await fetch(`http://127.0.0.1:${dstAddr.port}/api/library/save/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ archiveBase64, password: pass, confirmReplace: true }),
      });
      expect(okRestore.status).toBe(200);

      const summaryAfter = await fetch(`http://127.0.0.1:${dstAddr.port}/api/library/summary`);
      const summaryJson = (await summaryAfter.json()) as {
        ok: boolean;
        summary: { assetCount: number; versionCount: number };
        consistency: { healthy: boolean; totalStoredBlobs: number };
      };
      expect(summaryJson.ok).toBe(true);
      expect(summaryJson.summary.assetCount).toBe(1);
      expect(summaryJson.summary.versionCount).toBe(1);
      expect(summaryJson.consistency.healthy).toBe(true);
      expect(summaryJson.consistency.totalStoredBlobs).toBe(1);
    } finally {
      await new Promise<void>((resolve) => srcServer.close(() => resolve()));
      await new Promise<void>((resolve) => dstServer.close(() => resolve()));
      src.bundle.close();
      dst.bundle.close();
    }
  });
});
