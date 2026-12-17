import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import zlib from 'node:zlib';
import { z } from 'zod';
import { BlobRoleSchema } from '../../contracts/asset.ts';
import type { LibraryConsistencyReport, LibraryCoordinator } from '../consistency/LibraryCoordinator.ts';
import { StorageError, type StorageResult, errResult, okResult } from '../errors.ts';
import { computeSha256Hex } from '../sha256.ts';
import { CURRENT_SQLITE_SCHEMA_VERSION } from '../sqlite/migrations.ts';

export const RPG_SAVE_MAGIC = Buffer.from('RPGSAVE1', 'ascii');
export const RPG_SAVE_APP_ID = 'rpg-dev-generation-2';
export const SUPPORTED_SAVE_FORMAT_VERSION = 1;

export const SCRYPT_MAXMEM = 64 * 1024 * 1024;
export const MIN_SCRYPT_N = 16384;
export const MAX_SCRYPT_N = 1048576;
export const MIN_SCRYPT_R = 1;
export const MAX_SCRYPT_R = 32;
export const MIN_SCRYPT_P = 1;
export const MAX_SCRYPT_P = 16;
export const REQUIRED_SCRYPT_KEYLEN = 32;

export const DEFAULT_MAX_ARCHIVE_BYTES = 200 * 1024 * 1024;
export const DEFAULT_MAX_DECOMPRESSED_BYTES = 256 * 1024 * 1024;
export const DEFAULT_MAX_ENTRY_BYTES = 128 * 1024 * 1024;
export const DEFAULT_MAX_ENTRIES = 50_000;

export function isPowerOfTwo(value: number): boolean {
  return Number.isInteger(value) && value > 0 && (value & (value - 1)) === 0;
}

export function estimateScryptMemoryBytes(N: number, r: number, p: number): number {
  return 128 * N * r + 128 * r * p;
}

export interface SaveArchiveLimits {
  maxArchiveBytes?: number;
  maxDecompressedBytes?: number;
  maxEntryBytes?: number;
  maxEntries?: number;
}

export const SaveArchiveHeaderSchema = z
  .object({
    formatVersion: z.number().int().positive(),
    appId: z.string().min(1),
    minCompatibleSchemaVersion: z.number().int().positive(),
    createdAt: z.string().datetime(),
    kdf: z.object({
      algorithm: z.literal('scrypt'),
      saltHex: z.string().regex(/^[a-f0-9]{32}$/),
      N: z.number().int().min(MIN_SCRYPT_N).max(MAX_SCRYPT_N),
      r: z.number().int().min(MIN_SCRYPT_R).max(MAX_SCRYPT_R),
      p: z.number().int().min(MIN_SCRYPT_P).max(MAX_SCRYPT_P),
      keyLen: z.literal(REQUIRED_SCRYPT_KEYLEN),
    }),
    cipher: z.object({
      algorithm: z.literal('aes-256-gcm'),
      ivHex: z.string().regex(/^[a-f0-9]{24}$/),
      authTagHex: z.string().regex(/^[a-f0-9]{32}$/),
      compression: z.literal('gzip'),
    }),
  })
  .superRefine((header, ctx) => {
    const { N, r, p } = header.kdf;
    if (!isPowerOfTwo(N)) {
      ctx.addIssue({
        code: 'custom',
        path: ['kdf', 'N'],
        message: `scrypt parameter N (${N}) must be a power of two`,
      });
    }
    const estimatedMem = estimateScryptMemoryBytes(N, r, p);
    if (!Number.isFinite(estimatedMem) || estimatedMem > SCRYPT_MAXMEM) {
      ctx.addIssue({
        code: 'custom',
        path: ['kdf'],
        message: `scrypt estimated memory (${estimatedMem} bytes) exceeds maximum limit (${SCRYPT_MAXMEM} bytes)`,
      });
    }
  });

export type SaveArchiveHeader = z.infer<typeof SaveArchiveHeaderSchema>;

export const SaveArchiveManifestBlobSchema = z.object({
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  byteLength: z.number().int().positive(),
  mimeType: z.string().min(1),
  role: BlobRoleSchema,
  createdAt: z.string().min(1),
  archivePath: z.string().regex(/^blobs\/[a-f0-9]{2}\/[a-f0-9]{64}\.bin$/),
});

export const SaveArchiveManifestSchema = z.object({
  manifestVersion: z.literal(1),
  appId: z.literal(RPG_SAVE_APP_ID),
  createdAt: z.string().datetime(),
  schemaVersion: z.number().int().positive(),
  minCompatibleSchemaVersion: z.number().int().positive(),
  database: z.object({
    path: z.literal('database/library.sqlite'),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    byteLength: z.number().int().positive(),
  }),
  settings: z.object({
    path: z.literal('settings/library-settings.json'),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    byteLength: z.number().int().positive(),
    settingCount: z.number().int().nonnegative(),
  }),
  counts: z.object({
    assetCount: z.number().int().nonnegative(),
    versionCount: z.number().int().nonnegative(),
    blobCount: z.number().int().nonnegative(),
    deploymentPackageCount: z.number().int().nonnegative(),
    settingCount: z.number().int().nonnegative(),
  }),
  blobs: z.array(SaveArchiveManifestBlobSchema),
});

export type SaveArchiveManifest = z.infer<typeof SaveArchiveManifestSchema>;

const BundleIndexEntrySchema = z.object({
  path: z.string().min(1),
  offset: z.number().int().nonnegative(),
  byteLength: z.number().int().nonnegative(),
});

export interface SaveInspectSummary {
  formatVersion: number;
  appId: string;
  createdAt: string;
  schemaVersion: number;
  minCompatibleSchemaVersion: number;
  compatible: boolean;
  compatibilityNotes: string[];
  counts: SaveArchiveManifest['counts'];
  activeLibraryCounts: {
    assetCount: number;
    versionCount: number;
    blobRefCount: number;
    deploymentPackageCount: number;
    settingCount: number;
  } | null;
  replacesExistingData: boolean;
  restorationMode: 'full_replace';
}

export interface SaveExportResult {
  archiveBytes: Uint8Array;
  header: SaveArchiveHeader;
  manifest: SaveArchiveManifest;
  writtenPath?: string;
}

export interface SaveRestoreResult {
  restoredCounts: SaveArchiveManifest['counts'];
  checkpointPath: string;
  consistency: LibraryConsistencyReport;
  restoredAt: string;
}

function assertPasswordNonEmpty(password: string): void {
  if (typeof password !== 'string' || password.trim().length === 0) {
    throw new StorageError(
      'VALIDATION_CONTRACT_ERROR',
      'A non-empty encryption password is required for .rpgsave export and restore',
    );
  }
}

export function assertValidScryptParams(kdf: {
  N: number;
  r: number;
  p: number;
  keyLen: number;
}): void {
  if (
    !Number.isInteger(kdf.N) ||
    kdf.N < MIN_SCRYPT_N ||
    kdf.N > MAX_SCRYPT_N ||
    !isPowerOfTwo(kdf.N)
  ) {
    throw new StorageError(
      'ARCHIVE_VALIDATION_FAILED',
      `Invalid scrypt parameter N (${kdf.N})`,
    );
  }
  if (!Number.isInteger(kdf.r) || kdf.r < MIN_SCRYPT_R || kdf.r > MAX_SCRYPT_R) {
    throw new StorageError(
      'ARCHIVE_VALIDATION_FAILED',
      `Invalid scrypt parameter r (${kdf.r})`,
    );
  }
  if (!Number.isInteger(kdf.p) || kdf.p < MIN_SCRYPT_P || kdf.p > MAX_SCRYPT_P) {
    throw new StorageError(
      'ARCHIVE_VALIDATION_FAILED',
      `Invalid scrypt parameter p (${kdf.p})`,
    );
  }
  if (kdf.keyLen !== REQUIRED_SCRYPT_KEYLEN) {
    throw new StorageError(
      'ARCHIVE_VALIDATION_FAILED',
      `Invalid scrypt keyLen (${kdf.keyLen})`,
    );
  }
  const estimated = estimateScryptMemoryBytes(kdf.N, kdf.r, kdf.p);
  if (!Number.isFinite(estimated) || estimated > SCRYPT_MAXMEM) {
    throw new StorageError(
      'ARCHIVE_VALIDATION_FAILED',
      `scrypt estimated memory (${estimated} bytes) exceeds SCRYPT_MAXMEM (${SCRYPT_MAXMEM} bytes)`,
    );
  }
}

function deriveAesKey(
  password: string,
  salt: Uint8Array,
  kdf: { N: number; r: number; p: number; keyLen: number },
): Promise<Buffer> {
  assertValidScryptParams(kdf);
  return new Promise((resolve, reject) => {
    crypto.scrypt(
      password,
      salt,
      kdf.keyLen,
      { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: SCRYPT_MAXMEM },
      (err, derivedKey) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(derivedKey);
      },
    );
  });
}

function packBundleEntries(entries: Array<{ path: string; bytes: Uint8Array }>): Buffer {
  let dataLength = 0;
  const index: Array<{ path: string; offset: number; byteLength: number }> = [];
  for (const entry of entries) {
    index.push({
      path: entry.path,
      offset: dataLength,
      byteLength: entry.bytes.byteLength,
    });
    dataLength += entry.bytes.byteLength;
  }
  const indexBytes = Buffer.from(JSON.stringify(index), 'utf8');
  const out = Buffer.allocUnsafe(4 + indexBytes.byteLength + dataLength);
  out.writeUInt32BE(indexBytes.byteLength, 0);
  indexBytes.copy(out, 4);
  let cursor = 4 + indexBytes.byteLength;
  for (const entry of entries) {
    Buffer.from(entry.bytes).copy(out, cursor);
    cursor += entry.bytes.byteLength;
  }
  return out;
}

function isAllowlistedArchiveEntryPath(entryPath: string): boolean {
  if (
    !entryPath ||
    entryPath.includes('\0') ||
    entryPath.includes('\\') ||
    entryPath.startsWith('/') ||
    entryPath.includes('..')
  ) {
    return false;
  }
  if (
    entryPath === 'manifest.json' ||
    entryPath === 'database/library.sqlite' ||
    entryPath === 'settings/library-settings.json'
  ) {
    return true;
  }
  return /^blobs\/[a-f0-9]{2}\/[a-f0-9]{64}\.bin$/.test(entryPath);
}

function assertSafeJsonObjectKeys(obj: unknown, seen = new Set<unknown>()): void {
  if (typeof obj !== 'object' || obj === null || seen.has(obj)) {
    return;
  }
  seen.add(obj);
  if (Array.isArray(obj)) {
    for (const item of obj) {
      assertSafeJsonObjectKeys(item, seen);
    }
    return;
  }
  for (const key of Object.keys(obj)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      throw new StorageError(
        'ARCHIVE_VALIDATION_FAILED',
        `Forbidden prototype-key "${key}" rejected in archive JSON`,
      );
    }
    assertSafeJsonObjectKeys((obj as Record<string, unknown>)[key], seen);
  }
}

function unpackBundleEntries(
  bundleBuffer: Buffer,
  limits: Required<SaveArchiveLimits>,
): Map<string, Uint8Array> {
  if (bundleBuffer.byteLength < 4) {
    throw new StorageError('ARCHIVE_CORRUPTED', 'Save bundle is truncated before index header');
  }
  const indexLength = bundleBuffer.readUInt32BE(0);
  const dataStart = 4 + indexLength;
  if (indexLength === 0 || dataStart > bundleBuffer.byteLength) {
    throw new StorageError('ARCHIVE_CORRUPTED', 'Save bundle index length is invalid');
  }

  let parsedIndex: unknown;
  try {
    parsedIndex = JSON.parse(bundleBuffer.subarray(4, dataStart).toString('utf8'));
  } catch (err) {
    throw new StorageError('ARCHIVE_CORRUPTED', 'Save bundle index is not valid JSON', { cause: err });
  }

  const indexResult = z.array(BundleIndexEntrySchema).safeParse(parsedIndex);
  if (!indexResult.success) {
    throw new StorageError('ARCHIVE_CORRUPTED', 'Save bundle index failed structure validation');
  }
  if (indexResult.data.length > limits.maxEntries) {
    throw new StorageError(
      'ARCHIVE_VALIDATION_FAILED',
      `Save bundle entry count (${indexResult.data.length}) exceeds maximum (${limits.maxEntries})`,
    );
  }

  const map = new Map<string, Uint8Array>();
  const dataPayload = bundleBuffer.subarray(dataStart);
  for (const item of indexResult.data) {
    if (!isAllowlistedArchiveEntryPath(item.path)) {
      throw new StorageError(
        'ARCHIVE_VALIDATION_FAILED',
        `Archive contains disallowed or unsafe entry path "${item.path}"`,
      );
    }
    if (item.byteLength > limits.maxEntryBytes) {
      throw new StorageError(
        'ARCHIVE_VALIDATION_FAILED',
        `Archive entry "${item.path}" size (${item.byteLength}) exceeds maximum entry limit (${limits.maxEntryBytes})`,
      );
    }
    if (item.offset + item.byteLength > dataPayload.byteLength) {
      throw new StorageError(
        'ARCHIVE_CORRUPTED',
        `Save bundle entry "${item.path}" exceeds payload bounds`,
      );
    }
    if (map.has(item.path)) {
      throw new StorageError('ARCHIVE_CORRUPTED', `Duplicate entry "${item.path}" in save bundle`);
    }
    map.set(item.path, new Uint8Array(dataPayload.subarray(item.offset, item.offset + item.byteLength)));
  }
  return map;
}

function writeAtomicBinaryFile(targetPath: string, bytes: Uint8Array): void {
  const resolved = path.resolve(targetPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const staged = path.join(path.dirname(resolved), `.${path.basename(resolved)}.${crypto.randomUUID()}.tmp`);
  try {
    const fd = fs.openSync(staged, 'w', 0o600);
    try {
      let offset = 0;
      while (offset < bytes.byteLength) {
        offset += fs.writeSync(fd, bytes, offset, bytes.byteLength - offset);
      }
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(staged, resolved);
  } finally {
    fs.rmSync(staged, { force: true });
  }
}

function removeSqliteSidecars(sqlitePath: string): void {
  fs.rmSync(`${sqlitePath}-wal`, { force: true });
  fs.rmSync(`${sqlitePath}-shm`, { force: true });
}

interface VerifiedSavePayload {
  header: SaveArchiveHeader;
  manifest: SaveArchiveManifest;
  dbBytes: Uint8Array;
  settingsRecord: Record<string, unknown>;
  blobMap: Map<string, Uint8Array>;
}

function collectReferencedBlobsFromSqlite(db: DatabaseSync): Set<string> {
  const refs = new Set<string>();
  const versionRows = db
    .prepare('SELECT source_blob_sha256, structure_json FROM asset_versions')
    .all() as Array<{ source_blob_sha256: string; structure_json: string }>;

  for (const row of versionRows) {
    refs.add(row.source_blob_sha256);
    const structure = JSON.parse(row.structure_json) as {
      layers?: Array<{ sourceProvenance?: { sourceBlobSha256?: string } }>;
      directions?: Record<string, { frames?: Array<{ sourceBlobSha256?: string }> }>;
      animationSet?: {
        clips?: Record<
          string,
          {
            directionalSequences?: Record<
              string,
              { frames?: Array<{ source?: { sourceBlobSha256?: string } }> }
            >;
          }
        >;
      } | null;
    };
    for (const layer of structure.layers ?? []) {
      if (layer.sourceProvenance?.sourceBlobSha256) {
        refs.add(layer.sourceProvenance.sourceBlobSha256);
      }
    }
    for (const dir of Object.values(structure.directions ?? {})) {
      for (const frame of dir.frames ?? []) {
        if (frame.sourceBlobSha256) {
          refs.add(frame.sourceBlobSha256);
        }
      }
    }
    for (const clip of Object.values(structure.animationSet?.clips ?? {})) {
      for (const seq of Object.values(clip.directionalSequences ?? {})) {
        for (const frame of seq.frames ?? []) {
          if (frame.source?.sourceBlobSha256) {
            refs.add(frame.source.sourceBlobSha256);
          }
        }
      }
    }
  }

  const pkgRows = db.prepare('SELECT manifest_json FROM deployment_packages').all() as Array<{
    manifest_json: string;
  }>;
  for (const row of pkgRows) {
    const manifest = JSON.parse(row.manifest_json) as {
      assets?: Array<{ mediaFiles?: Array<{ sha256?: string }> }>;
    };
    for (const asset of manifest.assets ?? []) {
      for (const media of asset.mediaFiles ?? []) {
        if (media.sha256) {
          refs.add(media.sha256);
        }
      }
    }
  }

  const layerSettingRows = db
    .prepare(
      "SELECT setting_value_json FROM library_settings WHERE setting_key LIKE 'layer_studio.project.%'",
    )
    .all() as Array<{ setting_value_json: string }>;
  for (const row of layerSettingRows) {
    try {
      const project = JSON.parse(row.setting_value_json) as {
        layers?: Array<{
          workingBlobSha256?: string | null;
          maskInfo?: { maskBlobSha256?: string };
          provenance?: {
            sourceBlobSha256?: string | null;
            intentionalCutouts?: Array<{ maskPngSha256?: string }>;
          };
        }>;
      };
      for (const layer of project.layers ?? []) {
        if (layer.workingBlobSha256) refs.add(layer.workingBlobSha256);
        if (layer.maskInfo?.maskBlobSha256) refs.add(layer.maskInfo.maskBlobSha256);
        if (layer.provenance?.sourceBlobSha256) refs.add(layer.provenance.sourceBlobSha256);
        for (const cutout of layer.provenance?.intentionalCutouts ?? []) {
          if (cutout.maskPngSha256) refs.add(cutout.maskPngSha256);
        }
      }
    } catch {
      // Ignore unrelated malformed settings rows
    }
  }

  const blobRefRows = db.prepare('SELECT sha256 FROM blob_refs').all() as Array<{ sha256: string }>;
  for (const row of blobRefRows) {
    refs.add(row.sha256);
  }
  return refs;
}

export class SaveArchiveService {
  async exportEncryptedSave(
    coordinator: LibraryCoordinator,
    password: string,
    options?: { outputPath?: string },
  ): Promise<StorageResult<SaveExportResult>> {
    let tempDir: string | null = null;
    try {
      assertPasswordNonEmpty(password);

      const auditRes = await coordinator.auditConsistency();
      if (!auditRes.ok) {
        return auditRes;
      }
      if (auditRes.value.missingBlobs.length > 0 || auditRes.value.corruptedBlobs.length > 0) {
        return errResult(
          new StorageError(
            'CONSISTENCY_VIOLATION',
            'Cannot export encrypted save while referenced blobs are missing or corrupted',
            {
              details: {
                missingBlobs: auditRes.value.missingBlobs,
                corruptedBlobs: auditRes.value.corruptedBlobs,
              },
            },
          ),
        );
      }

      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpg-save-export-'));
      const snapshotPath = path.join(tempDir, 'library.sqlite');
      await coordinator.repository.createBackupSnapshot(snapshotPath);

      const dbBytes = new Uint8Array(fs.readFileSync(snapshotPath));
      const dbSha256 = computeSha256Hex(dbBytes);

      const settings = coordinator.repository.getAllSettings();
      const settingsBytes = Buffer.from(JSON.stringify({ settings }, null, 2), 'utf8');
      const settingsSha256 = computeSha256Hex(settingsBytes);

      const summary = coordinator.repository.getSummaryStats();
      const referencedShas = coordinator.repository.collectReferencedBlobSha256s();
      for (const ref of coordinator.repository.listBlobRefs()) {
        referencedShas.add(ref.sha256);
      }

      const sortedShas = Array.from(referencedShas).sort();
      const blobEntries: Array<{ path: string; bytes: Uint8Array }> = [];
      const manifestBlobs: SaveArchiveManifest['blobs'] = [];

      for (const sha of sortedShas) {
        const readRes = await coordinator.blobStore.getBlob(sha);
        if (!readRes.ok) {
          return readRes;
        }
        const archivePath = `blobs/${sha.slice(0, 2)}/${sha}.bin`;
        blobEntries.push({ path: archivePath, bytes: readRes.value.bytes });
        manifestBlobs.push({
          sha256: sha,
          byteLength: readRes.value.bytes.byteLength,
          mimeType: readRes.value.metadata.mimeType,
          role: readRes.value.metadata.role,
          createdAt: readRes.value.metadata.createdAt,
          archivePath,
        });
      }

      const createdAt = new Date().toISOString();
      const manifest: SaveArchiveManifest = SaveArchiveManifestSchema.parse({
        manifestVersion: 1,
        appId: RPG_SAVE_APP_ID,
        createdAt,
        schemaVersion: summary.schemaVersion,
        minCompatibleSchemaVersion: 1,
        database: {
          path: 'database/library.sqlite',
          sha256: dbSha256,
          byteLength: dbBytes.byteLength,
        },
        settings: {
          path: 'settings/library-settings.json',
          sha256: settingsSha256,
          byteLength: settingsBytes.byteLength,
          settingCount: summary.settingCount,
        },
        counts: {
          assetCount: summary.assetCount,
          versionCount: summary.versionCount,
          blobCount: manifestBlobs.length,
          deploymentPackageCount: summary.deploymentPackageCount,
          settingCount: summary.settingCount,
        },
        blobs: manifestBlobs,
      });

      const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2), 'utf8');
      const packed = packBundleEntries([
        { path: 'manifest.json', bytes: manifestBytes },
        { path: 'database/library.sqlite', bytes: dbBytes },
        { path: 'settings/library-settings.json', bytes: settingsBytes },
        ...blobEntries,
      ]);
      const compressed = zlib.gzipSync(packed, { level: 6 });

      const salt = crypto.randomBytes(16);
      const iv = crypto.randomBytes(12);
      const kdf = {
        algorithm: 'scrypt' as const,
        saltHex: salt.toString('hex'),
        N: 16384,
        r: 8,
        p: 1,
        keyLen: 32 as const,
      };
      const key = await deriveAesKey(password, salt, kdf);

      // Build canonical header with placeholder authTag first to keep structure deterministic,
      // then compute ciphertext + authTag over the final header bytes? We must put real authTag
      // in header, so AAD covers header-without-authTag OR header without circular dependency.
      // Passing static AAD = canonical JSON of { formatVersion, appId, minCompatibleSchemaVersion, createdAt, kdf, ivHex }
      // ensures header metadata tampering still invalidates GCM authentication.
      const headerCore = {
        formatVersion: SUPPORTED_SAVE_FORMAT_VERSION,
        appId: RPG_SAVE_APP_ID,
        minCompatibleSchemaVersion: 1,
        createdAt,
        kdf,
        ivHex: iv.toString('hex'),
        compression: 'gzip' as const,
      };
      const aadBytes = Buffer.from(JSON.stringify(headerCore), 'utf8');

      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(aadBytes);
      const ciphertext = Buffer.concat([cipher.update(compressed), cipher.final()]);
      const authTag = cipher.getAuthTag();

      const header: SaveArchiveHeader = SaveArchiveHeaderSchema.parse({
        formatVersion: headerCore.formatVersion,
        appId: headerCore.appId,
        minCompatibleSchemaVersion: headerCore.minCompatibleSchemaVersion,
        createdAt: headerCore.createdAt,
        kdf: headerCore.kdf,
        cipher: {
          algorithm: 'aes-256-gcm',
          ivHex: headerCore.ivHex,
          authTagHex: authTag.toString('hex'),
          compression: headerCore.compression,
        },
      });

      const headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
      const finalArchive = Buffer.allocUnsafe(RPG_SAVE_MAGIC.byteLength + 4 + headerBytes.byteLength + ciphertext.byteLength);
      RPG_SAVE_MAGIC.copy(finalArchive, 0);
      finalArchive.writeUInt32BE(headerBytes.byteLength, RPG_SAVE_MAGIC.byteLength);
      headerBytes.copy(finalArchive, RPG_SAVE_MAGIC.byteLength + 4);
      ciphertext.copy(finalArchive, RPG_SAVE_MAGIC.byteLength + 4 + headerBytes.byteLength);

      if (options?.outputPath) {
        writeAtomicBinaryFile(options.outputPath, finalArchive);
      }

      return okResult({
        archiveBytes: new Uint8Array(finalArchive),
        header,
        manifest,
        writtenPath: options?.outputPath ? path.resolve(options.outputPath) : undefined,
      });
    } catch (err) {
      return errResult(
        err instanceof StorageError
          ? err
          : new StorageError('ARCHIVE_VALIDATION_FAILED', err instanceof Error ? err.message : String(err), {
              cause: err,
            }),
      );
    } finally {
      if (tempDir) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    }
  }

  async inspectEncryptedSave(
    archiveBytes: Uint8Array,
    password: string,
    existingCoordinator?: LibraryCoordinator,
    limits?: SaveArchiveLimits,
  ): Promise<StorageResult<SaveInspectSummary>> {
    let stagingDir: string | null = null;
    try {
      stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpg-save-inspect-'));
      const verified = await this.verifyAndUnpackInStaging(archiveBytes, password, stagingDir, limits);

      let activeCounts: SaveInspectSummary['activeLibraryCounts'] = null;
      let replacesExistingData = false;
      if (existingCoordinator) {
        const stats = existingCoordinator.repository.getSummaryStats();
        activeCounts = {
          assetCount: stats.assetCount,
          versionCount: stats.versionCount,
          blobRefCount: stats.blobRefCount,
          deploymentPackageCount: stats.deploymentPackageCount,
          settingCount: stats.settingCount,
        };
        replacesExistingData =
          stats.assetCount > 0 ||
          stats.versionCount > 0 ||
          stats.deploymentPackageCount > 0 ||
          stats.settingCount > 0;
      }

      return okResult({
        formatVersion: verified.header.formatVersion,
        appId: verified.header.appId,
        createdAt: verified.manifest.createdAt,
        schemaVersion: verified.manifest.schemaVersion,
        minCompatibleSchemaVersion: verified.manifest.minCompatibleSchemaVersion,
        compatible: verified.manifest.minCompatibleSchemaVersion <= CURRENT_SQLITE_SCHEMA_VERSION,
        compatibilityNotes: [
          `Archive schema v${verified.manifest.schemaVersion} (current runtime schema v${CURRENT_SQLITE_SCHEMA_VERSION}).`,
          replacesExistingData
            ? 'Restoration performs a full Library replacement with automatic checkpoint rollback protection.'
            : 'Active Library is currently empty; restoration will populate the verified archive.',
        ],
        counts: verified.manifest.counts,
        activeLibraryCounts: activeCounts,
        replacesExistingData,
        restorationMode: 'full_replace',
      });
    } catch (err) {
      return errResult(
        err instanceof StorageError
          ? err
          : new StorageError('ARCHIVE_VALIDATION_FAILED', err instanceof Error ? err.message : String(err), {
              cause: err,
            }),
      );
    } finally {
      if (stagingDir) {
        fs.rmSync(stagingDir, { recursive: true, force: true });
      }
    }
  }

  async inspectEncryptedSaveFromFile(
    archiveFilePath: string,
    password: string,
    existingCoordinator?: LibraryCoordinator,
    limits?: SaveArchiveLimits,
  ): Promise<StorageResult<SaveInspectSummary>> {
    const resolved = path.resolve(archiveFilePath);
    const stat = fs.statSync(resolved);
    const maxArchiveBytes = limits?.maxArchiveBytes ?? DEFAULT_MAX_ARCHIVE_BYTES;
    if (stat.size > maxArchiveBytes) {
      return errResult(
        new StorageError(
          'ARCHIVE_VALIDATION_FAILED',
          `Archive file size (${stat.size}) exceeds maximum allowed size (${maxArchiveBytes})`,
        ),
      );
    }
    const bytes = new Uint8Array(fs.readFileSync(resolved));
    return this.inspectEncryptedSave(bytes, password, existingCoordinator, limits);
  }

  async restoreFromEncryptedSaveFile(
    coordinator: LibraryCoordinator,
    archiveFilePath: string,
    password: string,
    options: { checkpointsDir: string; limits?: SaveArchiveLimits },
  ): Promise<StorageResult<SaveRestoreResult>> {
    const resolved = path.resolve(archiveFilePath);
    const stat = fs.statSync(resolved);
    const maxArchiveBytes = options.limits?.maxArchiveBytes ?? DEFAULT_MAX_ARCHIVE_BYTES;
    if (stat.size > maxArchiveBytes) {
      return errResult(
        new StorageError(
          'ARCHIVE_VALIDATION_FAILED',
          `Archive file size (${stat.size}) exceeds maximum allowed size (${maxArchiveBytes})`,
        ),
      );
    }
    const bytes = new Uint8Array(fs.readFileSync(resolved));
    return this.restoreFromEncryptedSave(coordinator, bytes, password, options);
  }

  async restoreFromEncryptedSave(
    coordinator: LibraryCoordinator,
    archiveBytes: Uint8Array,
    password: string,
    options: { checkpointsDir: string; limits?: SaveArchiveLimits },
  ): Promise<StorageResult<SaveRestoreResult>> {
    let stagingDir: string | null = null;
    let checkpointDir: string | null = null;
    let checkpointDbPath: string | null = null;

    try {
      stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpg-save-restore-'));
      const verified = await this.verifyAndUnpackInStaging(
        archiveBytes,
        password,
        stagingDir,
        options.limits,
      );

      // Step 1: Create recoverable pre-restore checkpoint of active SQLite DB
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      checkpointDir = path.join(path.resolve(options.checkpointsDir), `checkpoint-${stamp}-${crypto.randomUUID()}`);
      fs.mkdirSync(checkpointDir, { recursive: true });
      checkpointDbPath = path.join(checkpointDir, 'library-pre-restore.sqlite');
      await coordinator.repository.createBackupSnapshot(checkpointDbPath);

      const checkpointMeta = {
        createdAt: new Date().toISOString(),
        previousSummary: coordinator.repository.getSummaryStats(),
        incomingArchiveCreatedAt: verified.manifest.createdAt,
      };
      fs.writeFileSync(
        path.join(checkpointDir, 'checkpoint-meta.json'),
        JSON.stringify(checkpointMeta, null, 2),
        'utf8',
      );

      // Step 2: Restore all verified blobs non-destructively into content-addressed store
      for (const blobSpec of verified.manifest.blobs) {
        const bytes = verified.blobMap.get(blobSpec.sha256);
        if (!bytes) {
          throw new StorageError(
            'ARCHIVE_VALIDATION_FAILED',
            `Verified blob "${blobSpec.sha256}" missing in staged map`,
          );
        }
        const putRes = await coordinator.blobStore.putImmutableBlob({
          bytes,
          mimeType: blobSpec.mimeType,
          role: blobSpec.role,
          expectedSha256: blobSpec.sha256,
        });
        if (!putRes.ok) {
          return putRes;
        }
      }

      // Step 3: Atomically replace active SQLite DB from verified staging copy, with automatic rollback
      const stagedSqlitePath = path.join(stagingDir, 'library.sqlite');
      const targetSqlitePath = coordinator.repository.sqlitePath;
      const stagedSwapPath = path.join(
        path.dirname(targetSqlitePath),
        `.restore-${crypto.randomUUID()}.sqlite`,
      );

      coordinator.repository.close();
      try {
        writeAtomicBinaryFile(stagedSwapPath, fs.readFileSync(stagedSqlitePath));
        removeSqliteSidecars(targetSqlitePath);
        fs.renameSync(stagedSwapPath, targetSqlitePath);

        const health = await coordinator.repository.healthCheck();
        if (!health.ok || !health.value.healthy) {
          throw new StorageError(
            'RESTORATION_FAILED',
            health.ok ? `Restored database health check failed: ${health.value.details}` : health.error.message,
          );
        }

        const reconcile = await coordinator.reconcileBlobRefsFromDisk();
        if (!reconcile.ok) {
          throw reconcile.error;
        }

        const audit = await coordinator.auditConsistency();
        if (!audit.ok || !audit.value.healthy) {
          throw new StorageError(
            'RESTORATION_FAILED',
            audit.ok
              ? `Restored library failed consistency audit (missing=${audit.value.missingBlobs.length}, corrupted=${audit.value.corruptedBlobs.length})`
              : audit.error.message,
          );
        }

        return okResult({
          restoredCounts: verified.manifest.counts,
          checkpointPath: checkpointDir,
          consistency: audit.value,
          restoredAt: new Date().toISOString(),
        });
      } catch (swapErr) {
        // Automatic rollback to pre-restore checkpoint
        fs.rmSync(stagedSwapPath, { force: true });
        coordinator.repository.close();
        if (checkpointDbPath && fs.existsSync(checkpointDbPath)) {
          removeSqliteSidecars(targetSqlitePath);
          writeAtomicBinaryFile(targetSqlitePath, fs.readFileSync(checkpointDbPath));
          await coordinator.repository.healthCheck();
        }
        return errResult(
          new StorageError(
            'RESTORATION_FAILED',
            `Restoration failed and rolled back cleanly to pre-restore checkpoint: ${
              swapErr instanceof Error ? swapErr.message : String(swapErr)
            }`,
            {
              cause: swapErr,
              details: { checkpointPath: checkpointDir },
            },
          ),
        );
      }
    } catch (err) {
      return errResult(
        err instanceof StorageError
          ? err
          : new StorageError('RESTORATION_FAILED', err instanceof Error ? err.message : String(err), {
              cause: err,
            }),
      );
    } finally {
      if (stagingDir) {
        fs.rmSync(stagingDir, { recursive: true, force: true });
      }
    }
  }

  private async verifyAndUnpackInStaging(
    archiveBytes: Uint8Array,
    password: string,
    stagingDir: string,
    limitsInput?: SaveArchiveLimits,
  ): Promise<VerifiedSavePayload> {
    assertPasswordNonEmpty(password);

    const limits: Required<SaveArchiveLimits> = {
      maxArchiveBytes: limitsInput?.maxArchiveBytes ?? DEFAULT_MAX_ARCHIVE_BYTES,
      maxDecompressedBytes: limitsInput?.maxDecompressedBytes ?? DEFAULT_MAX_DECOMPRESSED_BYTES,
      maxEntryBytes: limitsInput?.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES,
      maxEntries: limitsInput?.maxEntries ?? DEFAULT_MAX_ENTRIES,
    };

    const rawBuffer = Buffer.from(archiveBytes);
    if (rawBuffer.byteLength > limits.maxArchiveBytes) {
      throw new StorageError(
        'ARCHIVE_VALIDATION_FAILED',
        `Archive size (${rawBuffer.byteLength} bytes) exceeds maximum limit (${limits.maxArchiveBytes} bytes)`,
      );
    }
    const minPrefix = RPG_SAVE_MAGIC.byteLength + 4;
    if (rawBuffer.byteLength < minPrefix) {
      throw new StorageError('ARCHIVE_CORRUPTED', 'File is too small to be a valid .rpgsave archive');
    }

    const magic = rawBuffer.subarray(0, RPG_SAVE_MAGIC.byteLength);
    if (!magic.equals(RPG_SAVE_MAGIC)) {
      throw new StorageError('ARCHIVE_CORRUPTED', 'Invalid .rpgsave magic signature');
    }

    const headerLen = rawBuffer.readUInt32BE(RPG_SAVE_MAGIC.byteLength);
    const headerStart = minPrefix;
    const headerEnd = headerStart + headerLen;
    if (headerLen === 0 || headerLen > 1024 * 1024 || headerEnd >= rawBuffer.byteLength) {
      throw new StorageError('ARCHIVE_CORRUPTED', 'Corrupted or truncated .rpgsave header length');
    }

    let rawHeader: unknown;
    try {
      rawHeader = JSON.parse(rawBuffer.subarray(headerStart, headerEnd).toString('utf8'));
    } catch (err) {
      throw new StorageError('ARCHIVE_CORRUPTED', 'Malformed .rpgsave JSON header', { cause: err });
    }

    if (
      typeof rawHeader === 'object' &&
      rawHeader !== null &&
      'formatVersion' in rawHeader &&
      typeof (rawHeader as { formatVersion: unknown }).formatVersion === 'number' &&
      (rawHeader as { formatVersion: number }).formatVersion !== SUPPORTED_SAVE_FORMAT_VERSION
    ) {
      throw new StorageError(
        'ARCHIVE_UNSUPPORTED_VERSION',
        `Unsupported .rpgsave format version ${(rawHeader as { formatVersion: number }).formatVersion}`,
      );
    }

    const headerParse = SaveArchiveHeaderSchema.safeParse(rawHeader);
    if (!headerParse.success) {
      throw new StorageError(
        'ARCHIVE_CORRUPTED',
        `Invalid .rpgsave header metadata: ${headerParse.error.message}`,
      );
    }
    const header = headerParse.data;
    if (header.appId !== RPG_SAVE_APP_ID) {
      throw new StorageError(
        'ARCHIVE_UNSUPPORTED_VERSION',
        `Archive appId "${header.appId}" does not match "${RPG_SAVE_APP_ID}"`,
      );
    }
    if (header.minCompatibleSchemaVersion > CURRENT_SQLITE_SCHEMA_VERSION) {
      throw new StorageError(
        'ARCHIVE_UNSUPPORTED_VERSION',
        `Archive requires schema v${header.minCompatibleSchemaVersion}, but runtime supports up to v${CURRENT_SQLITE_SCHEMA_VERSION}`,
      );
    }

    const ciphertext = rawBuffer.subarray(headerEnd);
    if (ciphertext.byteLength === 0) {
      throw new StorageError('ARCHIVE_CORRUPTED', 'Encrypted .rpgsave payload is empty');
    }

    const salt = Buffer.from(header.kdf.saltHex, 'hex');
    const iv = Buffer.from(header.cipher.ivHex, 'hex');
    const authTag = Buffer.from(header.cipher.authTagHex, 'hex');
    const key = await deriveAesKey(password, salt, header.kdf);

    const headerCore = {
      formatVersion: header.formatVersion,
      appId: header.appId,
      minCompatibleSchemaVersion: header.minCompatibleSchemaVersion,
      createdAt: header.createdAt,
      kdf: header.kdf,
      ivHex: header.cipher.ivHex,
      compression: header.cipher.compression,
    };
    const aadBytes = Buffer.from(JSON.stringify(headerCore), 'utf8');

    let compressedPlaintext: Buffer;
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAAD(aadBytes);
      decipher.setAuthTag(authTag);
      compressedPlaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch (err) {
      throw new StorageError(
        'DECRYPTION_FAILED',
        'Decryption failed: wrong password or corrupted/tampered .rpgsave archive',
        { cause: err },
      );
    }

    let bundleBuffer: Buffer;
    try {
      bundleBuffer = zlib.gunzipSync(compressedPlaintext, {
        maxOutputLength: limits.maxDecompressedBytes,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('maxOutputLength') || (err as { code?: string })?.code === 'ERR_BUFFER_TOO_LARGE') {
        throw new StorageError(
          'ARCHIVE_VALIDATION_FAILED',
          `Decompressed payload exceeds safety limit of ${limits.maxDecompressedBytes} bytes (decompression bomb protection)`,
          { cause: err },
        );
      }
      throw new StorageError('ARCHIVE_CORRUPTED', 'Failed to decompress decrypted save payload', {
        cause: err,
      });
    }

    const entries = unpackBundleEntries(bundleBuffer, limits);
    const manifestRawBytes = entries.get('manifest.json');
    if (!manifestRawBytes) {
      throw new StorageError('ARCHIVE_VALIDATION_FAILED', 'Archive is missing manifest.json');
    }

    let manifestJson: unknown;
    try {
      manifestJson = JSON.parse(Buffer.from(manifestRawBytes).toString('utf8'));
    } catch (err) {
      throw new StorageError('ARCHIVE_VALIDATION_FAILED', 'manifest.json is not valid JSON', {
        cause: err,
      });
    }

    if (
      typeof manifestJson === 'object' &&
      manifestJson !== null &&
      'minCompatibleSchemaVersion' in manifestJson &&
      typeof (manifestJson as { minCompatibleSchemaVersion: unknown }).minCompatibleSchemaVersion === 'number' &&
      (manifestJson as { minCompatibleSchemaVersion: number }).minCompatibleSchemaVersion >
        CURRENT_SQLITE_SCHEMA_VERSION
    ) {
      throw new StorageError(
        'ARCHIVE_UNSUPPORTED_VERSION',
        `Archive manifest requires schema v${
          (manifestJson as { minCompatibleSchemaVersion: number }).minCompatibleSchemaVersion
        }`,
      );
    }

    const manifestParse = SaveArchiveManifestSchema.safeParse(manifestJson);
    if (!manifestParse.success) {
      throw new StorageError(
        'ARCHIVE_VALIDATION_FAILED',
        `Invalid archive manifest: ${manifestParse.error.message}`,
      );
    }
    const manifest = manifestParse.data;
    if (manifest.schemaVersion > CURRENT_SQLITE_SCHEMA_VERSION) {
      throw new StorageError(
        'ARCHIVE_UNSUPPORTED_VERSION',
        `Archive schema v${manifest.schemaVersion} is newer than supported schema v${CURRENT_SQLITE_SCHEMA_VERSION}`,
      );
    }

    // Verify SQLite snapshot entry
    const dbBytes = entries.get(manifest.database.path);
    if (!dbBytes) {
      throw new StorageError('ARCHIVE_VALIDATION_FAILED', 'Archive is missing SQLite database snapshot');
    }
    if (dbBytes.byteLength !== manifest.database.byteLength) {
      throw new StorageError('ARCHIVE_VALIDATION_FAILED', 'Archived SQLite snapshot byte length mismatch');
    }
    if (computeSha256Hex(dbBytes) !== manifest.database.sha256) {
      throw new StorageError('ARCHIVE_VALIDATION_FAILED', 'Archived SQLite snapshot SHA-256 mismatch');
    }

    // Verify settings entry
    const settingsBytes = entries.get(manifest.settings.path);
    if (!settingsBytes) {
      throw new StorageError('ARCHIVE_VALIDATION_FAILED', 'Archive is missing library settings entry');
    }
    if (settingsBytes.byteLength !== manifest.settings.byteLength) {
      throw new StorageError('ARCHIVE_VALIDATION_FAILED', 'Archived settings byte length mismatch');
    }
    if (computeSha256Hex(settingsBytes) !== manifest.settings.sha256) {
      throw new StorageError('ARCHIVE_VALIDATION_FAILED', 'Archived settings SHA-256 mismatch');
    }

    let settingsParsed: { settings?: Record<string, unknown> };
    try {
      settingsParsed = JSON.parse(Buffer.from(settingsBytes).toString('utf8')) as {
        settings?: Record<string, unknown>;
      };
    } catch (err) {
      throw new StorageError('ARCHIVE_VALIDATION_FAILED', 'Archived settings JSON is invalid', {
        cause: err,
      });
    }
    if (!settingsParsed || typeof settingsParsed.settings !== 'object' || settingsParsed.settings === null) {
      throw new StorageError('ARCHIVE_VALIDATION_FAILED', 'Archived settings payload is malformed');
    }
    assertSafeJsonObjectKeys(settingsParsed.settings);

    // Verify every blob in manifest
    const blobMap = new Map<string, Uint8Array>();
    for (const blobSpec of manifest.blobs) {
      const expectedPath = `blobs/${blobSpec.sha256.slice(0, 2)}/${blobSpec.sha256}.bin`;
      if (blobSpec.archivePath !== expectedPath) {
        throw new StorageError(
          'ARCHIVE_VALIDATION_FAILED',
          `Archive blob path "${blobSpec.archivePath}" does not match content address "${expectedPath}"`,
        );
      }
      const blobBytes = entries.get(blobSpec.archivePath);
      if (!blobBytes) {
        throw new StorageError(
          'ARCHIVE_VALIDATION_FAILED',
          `Archived blob "${blobSpec.sha256}" is missing from archive payload`,
        );
      }
      if (blobBytes.byteLength !== blobSpec.byteLength) {
        throw new StorageError(
          'ARCHIVE_VALIDATION_FAILED',
          `Archived blob "${blobSpec.sha256}" length mismatch`,
        );
      }
      const actualSha = computeSha256Hex(blobBytes);
      if (actualSha !== blobSpec.sha256) {
        throw new StorageError(
          'ARCHIVE_VALIDATION_FAILED',
          `Archived blob "${blobSpec.sha256}" failed SHA-256 verification (actual ${actualSha})`,
        );
      }
      blobMap.set(blobSpec.sha256, blobBytes);
    }

    if (manifest.counts.blobCount !== blobMap.size) {
      throw new StorageError(
        'ARCHIVE_VALIDATION_FAILED',
        `Manifest blob count (${manifest.counts.blobCount}) does not match verified blob count (${blobMap.size})`,
      );
    }

    // Reject unexpected extra entries not referenced by manifest
    if (entries.size !== 3 + manifest.blobs.length) {
      throw new StorageError(
        'ARCHIVE_VALIDATION_FAILED',
        `Archive contains ${entries.size} entries but manifest accounts for ${3 + manifest.blobs.length}`,
      );
    }

    // Write staged SQLite snapshot and verify PRAGMA integrity_check + referenced blobs
    const stagedDbPath = path.join(stagingDir, 'library.sqlite');
    writeAtomicBinaryFile(stagedDbPath, dbBytes);

    let stagedDb: DatabaseSync | null = null;
    try {
      stagedDb = new DatabaseSync(stagedDbPath, { readOnly: true });
      const integrityRows = stagedDb.prepare('PRAGMA integrity_check;').all() as Array<{
        integrity_check: string;
      }>;
      if (integrityRows.length !== 1 || integrityRows[0]?.integrity_check !== 'ok') {
        throw new StorageError(
          'ARCHIVE_VALIDATION_FAILED',
          'Archived SQLite database failed PRAGMA integrity_check',
        );
      }

      const verRow = stagedDb
        .prepare('SELECT COALESCE(MAX(version), 0) AS ver FROM schema_migrations')
        .get() as { ver: number };
      if (verRow.ver < 1 || verRow.ver > CURRENT_SQLITE_SCHEMA_VERSION) {
        throw new StorageError(
          'ARCHIVE_UNSUPPORTED_VERSION',
          `Archived SQLite schema version ${verRow.ver} is incompatible`,
        );
      }

      const assetCount = (stagedDb.prepare('SELECT COUNT(*) AS c FROM assets').get() as { c: number }).c;
      const versionCount = (
        stagedDb.prepare('SELECT COUNT(*) AS c FROM asset_versions').get() as { c: number }
      ).c;
      if (
        assetCount !== manifest.counts.assetCount ||
        versionCount !== manifest.counts.versionCount
      ) {
        throw new StorageError(
          'ARCHIVE_VALIDATION_FAILED',
          'Archived SQLite counts do not match manifest counts',
        );
      }

      const dbBlobRoleRows = stagedDb
        .prepare('SELECT sha256, role FROM blob_refs')
        .all() as Array<{ sha256: string; role: string }>;
      for (const row of dbBlobRoleRows) {
        if (!BlobRoleSchema.safeParse(row.role).success) {
          throw new StorageError(
            'ARCHIVE_VALIDATION_FAILED',
            `Archived SQLite blob_refs entry "${row.sha256}" has unknown role "${row.role}"`,
          );
        }
      }

      const dbReferencedShas = collectReferencedBlobsFromSqlite(stagedDb);
      for (const reqSha of dbReferencedShas) {
        if (!blobMap.has(reqSha)) {
          throw new StorageError(
            'ARCHIVE_VALIDATION_FAILED',
            `Archived database references blob "${reqSha}" which is missing from the archive`,
          );
        }
      }
    } catch (err) {
      if (err instanceof StorageError) {
        throw err;
      }
      throw new StorageError(
        'ARCHIVE_VALIDATION_FAILED',
        `Failed to inspect archived SQLite database: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    } finally {
      stagedDb?.close();
    }

    return {
      header,
      manifest,
      dbBytes,
      settingsRecord: settingsParsed.settings,
      blobMap,
    };
  }
}
