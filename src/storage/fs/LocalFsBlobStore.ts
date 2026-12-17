import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { type BlobRole, BlobRoleSchema } from '../../contracts/asset.ts';
import { StorageError, type StorageResult, errResult, okResult } from '../errors.ts';
import type {
  BlobIntegrityResult,
  BlobPutInput,
  BlobPutResult,
  BlobReadResult,
  IBlobStore,
  StorageHealthStatus,
  StoredBlobMetadata,
} from '../interfaces.ts';
import {
  assertValidSha256Hex,
  computeSha256Hex,
  resolveContentAddressedPath,
  verifySha256Integrity,
} from '../sha256.ts';

const PROTECTED_ROLES = new Set<BlobRole>([
  'ORIGINAL',
  'CANONICAL_ARTWORK',
  'CANONICAL_FRAME',
  'CANONICAL_SOURCE_SHEET',
  'DERIVED_LAYER',
]);

export class LocalFsBlobStore implements IBlobStore {
  readonly backendId = 'local_sqlite_fs';
  readonly rootDir: string;
  private readonly blobsDir: string;
  private readonly metaDir: string;
  private readonly stagingDir: string;
  private readonly durableAcrossDeployments: boolean;

  constructor(rootDir: string, options?: { durableAcrossDeployments?: boolean }) {
    this.rootDir = path.resolve(rootDir);
    this.blobsDir = path.join(this.rootDir, 'blobs');
    this.metaDir = path.join(this.rootDir, 'meta');
    this.stagingDir = path.join(this.rootDir, 'staging');
    this.durableAcrossDeployments = options?.durableAcrossDeployments ?? false;
  }

  private ensureDirectories(): void {
    fs.mkdirSync(this.blobsDir, { recursive: true });
    fs.mkdirSync(this.metaDir, { recursive: true });
    fs.mkdirSync(this.stagingDir, { recursive: true });
  }

  private writeAtomicFile(stagedPath: string, finalPath: string, data: Uint8Array): void {
    fs.mkdirSync(path.dirname(finalPath), { recursive: true });
    const fd = fs.openSync(stagedPath, 'w', 0o600);
    try {
      let offset = 0;
      while (offset < data.byteLength) {
        const written = fs.writeSync(fd, data, offset, data.byteLength - offset);
        offset += written;
      }
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(stagedPath, finalPath);
  }

  async putImmutableBlob(input: BlobPutInput): Promise<StorageResult<BlobPutResult>> {
    try {
      this.ensureDirectories();
      if (input.bytes.byteLength === 0) {
        return errResult(
          new StorageError('VALIDATION_CONTRACT_ERROR', 'Blob payload cannot be empty'),
        );
      }
      const roleParse = BlobRoleSchema.safeParse(input.role);
      if (!roleParse.success) {
        return errResult(
          new StorageError(
            'VALIDATION_CONTRACT_ERROR',
            `Unknown or invalid blob role "${String(input.role)}"`,
          ),
        );
      }

      const sha256 = computeSha256Hex(input.bytes);
      if (input.expectedSha256 !== undefined) {
        const expected = assertValidSha256Hex(input.expectedSha256);
        if (sha256 !== expected) {
          return errResult(
            new StorageError(
              'CHECKSUM_MISMATCH',
              `Uploaded blob SHA-256 ${sha256} does not match expected ${expected}`,
              { details: { actualSha256: sha256, expectedSha256: expected } },
            ),
          );
        }
      }

      const blobPath = resolveContentAddressedPath(this.blobsDir, sha256, '.bin');
      const metaPath = resolveContentAddressedPath(this.metaDir, sha256, '.json');

      // Duplicate detection without overwriting immutable blobs
      if (fs.existsSync(blobPath)) {
        const existingBytes = fs.readFileSync(blobPath);
        const integrity = verifySha256Integrity(existingBytes, sha256);
        if (!integrity.valid) {
          return errResult(
            new StorageError(
              'CHECKSUM_MISMATCH',
              `Existing immutable blob ${sha256} on disk failed SHA-256 verification`,
              { details: { sha256, actualSha256: integrity.actualSha256 } },
            ),
          );
        }
        const existingMeta = this.readMetadataFile(metaPath) ?? {
          sha256,
          byteLength: existingBytes.byteLength,
          mimeType: input.mimeType,
          role: input.role,
          createdAt: new Date().toISOString(),
        };
        if (!fs.existsSync(metaPath)) {
          const stagedMeta = path.join(this.stagingDir, `.meta-${crypto.randomUUID()}.tmp`);
          try {
            this.writeAtomicFile(
              stagedMeta,
              metaPath,
              Buffer.from(JSON.stringify(existingMeta, null, 2), 'utf8'),
            );
          } finally {
            fs.rmSync(stagedMeta, { force: true });
          }
        }
        return okResult({
          sha256,
          byteLength: existingBytes.byteLength,
          deduplicated: true,
          metadata: existingMeta,
        });
      }

      const stagedBlob = path.join(this.stagingDir, `.blob-${crypto.randomUUID()}.tmp`);
      const stagedMeta = path.join(this.stagingDir, `.meta-${crypto.randomUUID()}.tmp`);
      const metadata: StoredBlobMetadata = {
        sha256,
        byteLength: input.bytes.byteLength,
        mimeType: input.mimeType,
        role: input.role,
        createdAt: new Date().toISOString(),
      };

      try {
        // Write and flush staged blob, then verify staged digest before finalizing
        fs.mkdirSync(path.dirname(blobPath), { recursive: true });
        const fd = fs.openSync(stagedBlob, 'w', 0o600);
        try {
          let offset = 0;
          while (offset < input.bytes.byteLength) {
            offset += fs.writeSync(fd, input.bytes, offset, input.bytes.byteLength - offset);
          }
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }

        const stagedReadBack = fs.readFileSync(stagedBlob);
        const stagedHash = computeSha256Hex(stagedReadBack);
        if (stagedHash !== sha256) {
          throw new StorageError(
            'CHECKSUM_MISMATCH',
            `Staged blob digest ${stagedHash} failed pre-commit verification against ${sha256}`,
          );
        }

        fs.renameSync(stagedBlob, blobPath);
        this.writeAtomicFile(
          stagedMeta,
          metaPath,
          Buffer.from(JSON.stringify(metadata, null, 2), 'utf8'),
        );
      } finally {
        fs.rmSync(stagedBlob, { force: true });
        fs.rmSync(stagedMeta, { force: true });
      }

      return okResult({
        sha256,
        byteLength: metadata.byteLength,
        deduplicated: false,
        metadata,
      });
    } catch (err) {
      return errResult(
        err instanceof StorageError
          ? err
          : new StorageError('STORAGE_UNAVAILABLE', err instanceof Error ? err.message : String(err), {
              cause: err,
            }),
      );
    }
  }

  async getBlob(sha256: string): Promise<StorageResult<BlobReadResult>> {
    try {
      const validSha = assertValidSha256Hex(sha256);
      const blobPath = resolveContentAddressedPath(this.blobsDir, validSha, '.bin');
      const metaPath = resolveContentAddressedPath(this.metaDir, validSha, '.json');

      if (!fs.existsSync(blobPath)) {
        return errResult(
          new StorageError('BLOB_NOT_FOUND', `Blob "${validSha}" not found in local store`),
        );
      }

      const bytes = new Uint8Array(fs.readFileSync(blobPath));
      const check = verifySha256Integrity(bytes, validSha);
      if (!check.valid) {
        return errResult(
          new StorageError(
            'CHECKSUM_MISMATCH',
            `Blob "${validSha}" failed read-back SHA-256 verification (actual ${check.actualSha256})`,
            { details: { expectedSha256: validSha, actualSha256: check.actualSha256 } },
          ),
        );
      }

      const meta = this.readMetadataFile(metaPath) ?? {
        sha256: validSha,
        byteLength: bytes.byteLength,
        mimeType: 'application/octet-stream',
        role: 'ORIGINAL' as const,
        createdAt: new Date(0).toISOString(),
      };

      return okResult({
        bytes,
        metadata: meta,
        verifiedSha256: validSha,
      });
    } catch (err) {
      return errResult(
        err instanceof StorageError
          ? err
          : new StorageError('STORAGE_UNAVAILABLE', err instanceof Error ? err.message : String(err), {
              cause: err,
            }),
      );
    }
  }

  async verifyBlobIntegrity(sha256: string): Promise<StorageResult<BlobIntegrityResult>> {
    try {
      const validSha = assertValidSha256Hex(sha256);
      const blobPath = resolveContentAddressedPath(this.blobsDir, validSha, '.bin');
      if (!fs.existsSync(blobPath)) {
        return okResult({ sha256: validSha, exists: false, valid: false });
      }
      const bytes = new Uint8Array(fs.readFileSync(blobPath));
      const check = verifySha256Integrity(bytes, validSha);
      return okResult({
        sha256: validSha,
        exists: true,
        valid: check.valid,
        actualSha256: check.actualSha256,
      });
    } catch (err) {
      return errResult(
        err instanceof StorageError
          ? err
          : new StorageError('STORAGE_UNAVAILABLE', err instanceof Error ? err.message : String(err), {
              cause: err,
            }),
      );
    }
  }

  async exists(sha256: string): Promise<StorageResult<boolean>> {
    try {
      const validSha = assertValidSha256Hex(sha256);
      const blobPath = resolveContentAddressedPath(this.blobsDir, validSha, '.bin');
      return okResult(fs.existsSync(blobPath));
    } catch (err) {
      return errResult(
        err instanceof StorageError
          ? err
          : new StorageError('STORAGE_UNAVAILABLE', err instanceof Error ? err.message : String(err), {
              cause: err,
            }),
      );
    }
  }

  async getBlobMetadata(sha256: string): Promise<StorageResult<StoredBlobMetadata | null>> {
    try {
      const validSha = assertValidSha256Hex(sha256);
      const blobPath = resolveContentAddressedPath(this.blobsDir, validSha, '.bin');
      const metaPath = resolveContentAddressedPath(this.metaDir, validSha, '.json');
      if (!fs.existsSync(blobPath)) {
        return okResult(null);
      }
      const meta = this.readMetadataFile(metaPath);
      if (meta) {
        return okResult(meta);
      }
      const stat = fs.statSync(blobPath);
      return okResult({
        sha256: validSha,
        byteLength: stat.size,
        mimeType: 'application/octet-stream',
        role: 'ORIGINAL',
        createdAt: stat.birthtime.toISOString(),
      });
    } catch (err) {
      return errResult(
        err instanceof StorageError
          ? err
          : new StorageError('STORAGE_UNAVAILABLE', err instanceof Error ? err.message : String(err), {
              cause: err,
            }),
      );
    }
  }

  async deleteDerivedExportBlob(sha256: string): Promise<StorageResult<void>> {
    try {
      const validSha = assertValidSha256Hex(sha256);
      const blobPath = resolveContentAddressedPath(this.blobsDir, validSha, '.bin');
      const metaPath = resolveContentAddressedPath(this.metaDir, validSha, '.json');
      if (!fs.existsSync(blobPath)) {
        return errResult(new StorageError('BLOB_NOT_FOUND', `Blob "${validSha}" not found`));
      }

      const meta = this.readMetadataFile(metaPath);
      const effectiveRole: BlobRole = meta?.role ?? 'ORIGINAL';
      if (PROTECTED_ROLES.has(effectiveRole)) {
        return errResult(
          new StorageError(
            'IMMUTABLE_BLOB_CONFLICT',
            `Unauthorized deletion rejected: blob "${validSha}" has protected role "${effectiveRole}"`,
            { details: { sha256: validSha, role: effectiveRole } },
          ),
        );
      }

      fs.rmSync(blobPath, { force: true });
      fs.rmSync(metaPath, { force: true });
      return okResult(undefined);
    } catch (err) {
      return errResult(
        err instanceof StorageError
          ? err
          : new StorageError('STORAGE_UNAVAILABLE', err instanceof Error ? err.message : String(err), {
              cause: err,
            }),
      );
    }
  }

  listAllStoredBlobs(): StoredBlobMetadata[] {
    if (!fs.existsSync(this.blobsDir)) {
      return [];
    }
    const results: StoredBlobMetadata[] = [];
    const shards = fs.readdirSync(this.blobsDir, { withFileTypes: true });
    for (const shard of shards) {
      if (!shard.isDirectory() || !/^[a-f0-9]{2}$/.test(shard.name)) {
        continue;
      }
      const shardPath = path.join(this.blobsDir, shard.name);
      const entries = fs.readdirSync(shardPath, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith('.bin')) {
          continue;
        }
        const sha = entry.name.slice(0, -4);
        if (!/^[a-f0-9]{64}$/.test(sha)) {
          continue;
        }
        const metaPath = resolveContentAddressedPath(this.metaDir, sha, '.json');
        const meta = this.readMetadataFile(metaPath);
        if (meta) {
          results.push(meta);
        } else {
          const stat = fs.statSync(path.join(shardPath, entry.name));
          results.push({
            sha256: sha,
            byteLength: stat.size,
            mimeType: 'application/octet-stream',
            role: 'ORIGINAL',
            createdAt: stat.birthtime.toISOString(),
          });
        }
      }
    }
    results.sort((a, b) => a.sha256.localeCompare(b.sha256));
    return results;
  }

  async healthCheck(): Promise<StorageResult<StorageHealthStatus>> {
    try {
      this.ensureDirectories();
      const blobs = this.listAllStoredBlobs();
      return okResult({
        healthy: true,
        backendId: this.backendId,
        durableAcrossDeployments: this.durableAcrossDeployments,
        details: `LocalFsBlobStore at ${this.rootDir} (${blobs.length} blobs)`,
      });
    } catch (err) {
      return errResult(
        new StorageError('STORAGE_UNAVAILABLE', err instanceof Error ? err.message : String(err), {
          cause: err,
        }),
      );
    }
  }

  private readMetadataFile(metaPath: string): StoredBlobMetadata | null {
    if (!fs.existsSync(metaPath)) {
      return null;
    }
    try {
      return JSON.parse(fs.readFileSync(metaPath, 'utf8')) as StoredBlobMetadata;
    } catch {
      return null;
    }
  }
}
