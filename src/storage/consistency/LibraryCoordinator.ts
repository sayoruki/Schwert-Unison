import {
  type AssetVersion,
  AssetVersionSchema,
  type BlobRole,
  type UniversalAsset,
  UniversalAssetSchema,
} from '../../contracts/asset.ts';
import { StorageError, type StorageResult, errResult, okResult } from '../errors.ts';
import type { LocalFsBlobStore } from '../fs/LocalFsBlobStore.ts';
import type { BlobPutResult } from '../interfaces.ts';
import { hasPngSignature } from '../sha256.ts';
import type { SqliteLibraryRepository } from '../sqlite/SqliteLibraryRepository.ts';

export interface BlobUploadPayload {
  bytes: Uint8Array;
  mimeType: string;
  role: BlobRole;
  expectedSha256?: string;
}

export interface LibraryConsistencyReport {
  healthy: boolean;
  totalReferencedBlobs: number;
  totalStoredBlobs: number;
  missingBlobs: string[];
  corruptedBlobs: Array<{ sha256: string; actualSha256?: string }>;
  orphanedBlobs: Array<{ sha256: string; role: BlobRole; byteLength: number }>;
  unindexedDbBlobs: string[];
}

/**
 * Coordinates recoverable writes and consistency audits between
 * LocalFsBlobStore and SqliteLibraryRepository.
 * Write order:
 * 1. Validate incoming domain payload + binary headers.
 * 2. Stage, verify, and finalize immutable blobs first.
 * 3. Commit SQLite records in a transaction.
 * 4. If DB commit fails, leave valid immutable blobs intact and report them
 *    in consistency audits rather than deleting potentially valid source art.
 */
export class LibraryCoordinator {
  readonly repository: SqliteLibraryRepository;
  readonly blobStore: LocalFsBlobStore;

  constructor(repository: SqliteLibraryRepository, blobStore: LocalFsBlobStore) {
    this.repository = repository;
    this.blobStore = blobStore;
  }

  async commitAssetWithBlobs(params: {
    asset: UniversalAsset;
    initialVersion: AssetVersion;
    blobs: BlobUploadPayload[];
  }): Promise<StorageResult<{ storedBlobs: BlobPutResult[] }>> {
    try {
      const asset = UniversalAssetSchema.parse(params.asset);
      const version = AssetVersionSchema.parse(params.initialVersion);

      const storedBlobs = await this.stageAndFinalizeBlobs(params.blobs);
      if (!storedBlobs.ok) {
        return storedBlobs;
      }

      const txRes = await this.repository.runInTransaction(async (tx) => {
        await tx.createAsset(asset, version);
      });

      if (!txRes.ok) {
        // Never auto-delete valid finalized blobs; surface orphan-audit guidance
        return errResult(
          new StorageError(
            txRes.error.code,
            `SQLite commit failed after finalizing ${storedBlobs.value.length} blob(s); blobs preserved safely for audit/recovery. Cause: ${txRes.error.message}`,
            {
              cause: txRes.error,
              details: {
                finalizedBlobSha256s: storedBlobs.value.map((b) => b.sha256),
              },
            },
          ),
        );
      }

      for (const blob of storedBlobs.value) {
        this.repository.upsertBlobRef({
          sha256: blob.sha256,
          byteLength: blob.byteLength,
          mimeType: blob.metadata.mimeType,
          role: blob.metadata.role,
          createdAt: blob.metadata.createdAt,
        });
      }

      return okResult({ storedBlobs: storedBlobs.value });
    } catch (err) {
      return errResult(
        err instanceof StorageError
          ? err
          : new StorageError('VALIDATION_CONTRACT_ERROR', err instanceof Error ? err.message : String(err), {
              cause: err,
            }),
      );
    }
  }

  async appendVersionWithBlobs(params: {
    assetId: string;
    version: AssetVersion;
    blobs: BlobUploadPayload[];
    markPreviousPreferredSuperseded?: boolean;
    setAsPreferred?: boolean;
  }): Promise<StorageResult<{ storedBlobs: BlobPutResult[] }>> {
    try {
      const version = AssetVersionSchema.parse(params.version);
      const storedBlobs = await this.stageAndFinalizeBlobs(params.blobs);
      if (!storedBlobs.ok) {
        return storedBlobs;
      }

      const existingAssetRes = await this.repository.getAssetById(params.assetId);
      if (!existingAssetRes.ok) {
        return existingAssetRes;
      }
      if (!existingAssetRes.value) {
        return errResult(
          new StorageError('ASSET_NOT_FOUND', `Asset "${params.assetId}" not found`),
        );
      }
      const prevPreferredId = existingAssetRes.value.currentPreferredVersionId;

      const txRes = await this.repository.runInTransaction(async (tx) => {
        await tx.appendImmutableVersion(params.assetId, version);
        if (params.markPreviousPreferredSuperseded && prevPreferredId) {
          await tx.markSuperseded(params.assetId, prevPreferredId, version.versionId);
        }
        if (params.setAsPreferred) {
          await tx.setCurrentPreferredVersion(
            params.assetId,
            version.versionId,
            version.versionRelationships.createdAt,
          );
        }
      });

      if (!txRes.ok) {
        return errResult(
          new StorageError(
            txRes.error.code,
            `SQLite version commit failed after finalizing ${storedBlobs.value.length} blob(s); blobs preserved safely. Cause: ${txRes.error.message}`,
            {
              cause: txRes.error,
              details: { finalizedBlobSha256s: storedBlobs.value.map((b) => b.sha256) },
            },
          ),
        );
      }

      for (const blob of storedBlobs.value) {
        this.repository.upsertBlobRef({
          sha256: blob.sha256,
          byteLength: blob.byteLength,
          mimeType: blob.metadata.mimeType,
          role: blob.metadata.role,
          createdAt: blob.metadata.createdAt,
        });
      }

      return okResult({ storedBlobs: storedBlobs.value });
    } catch (err) {
      return errResult(
        err instanceof StorageError
          ? err
          : new StorageError('VALIDATION_CONTRACT_ERROR', err instanceof Error ? err.message : String(err), {
              cause: err,
            }),
      );
    }
  }

  async auditConsistency(): Promise<StorageResult<LibraryConsistencyReport>> {
    try {
      const referencedSet = this.repository.collectReferencedBlobSha256s();
      const dbBlobRefs = this.repository.listBlobRefs();
      const indexedSet = new Set(dbBlobRefs.map((b) => b.sha256));
      const allCheckTargets = new Set([...referencedSet, ...indexedSet]);

      const missingBlobs: string[] = [];
      const corruptedBlobs: Array<{ sha256: string; actualSha256?: string }> = [];
      const unindexedDbBlobs: string[] = [];

      for (const sha of referencedSet) {
        if (!indexedSet.has(sha)) {
          unindexedDbBlobs.push(sha);
        }
      }

      for (const sha of allCheckTargets) {
        const integrity = await this.blobStore.verifyBlobIntegrity(sha);
        if (!integrity.ok) {
          return integrity;
        }
        if (!integrity.value.exists) {
          missingBlobs.push(sha);
        } else if (!integrity.value.valid) {
          corruptedBlobs.push({ sha256: sha, actualSha256: integrity.value.actualSha256 });
        }
      }

      const storedBlobs = this.blobStore.listAllStoredBlobs();
      const orphanedBlobs = storedBlobs
        .filter((blob) => !referencedSet.has(blob.sha256))
        .map((blob) => ({
          sha256: blob.sha256,
          role: blob.role,
          byteLength: blob.byteLength,
        }));

      missingBlobs.sort();
      unindexedDbBlobs.sort();

      const healthy =
        missingBlobs.length === 0 &&
        corruptedBlobs.length === 0 &&
        unindexedDbBlobs.length === 0;

      return okResult({
        healthy,
        totalReferencedBlobs: referencedSet.size,
        totalStoredBlobs: storedBlobs.length,
        missingBlobs,
        corruptedBlobs,
        orphanedBlobs,
        unindexedDbBlobs,
      });
    } catch (err) {
      return errResult(
        err instanceof StorageError
          ? err
          : new StorageError('CONSISTENCY_VIOLATION', err instanceof Error ? err.message : String(err), {
              cause: err,
            }),
      );
    }
  }

  /**
   * Repairs missing blob_refs rows in SQLite when valid referenced blobs exist on disk,
   * without ever deleting source blobs.
   */
  async reconcileBlobRefsFromDisk(): Promise<StorageResult<{ repairedCount: number }>> {
    const audit = await this.auditConsistency();
    if (!audit.ok) {
      return audit;
    }

    let repairedCount = 0;
    for (const sha of audit.value.unindexedDbBlobs) {
      const readRes = await this.blobStore.verifyBlobIntegrity(sha);
      if (!readRes.ok || !readRes.value.exists || !readRes.value.valid) {
        continue;
      }
      const metaRes = await this.blobStore.getBlobMetadata(sha);
      if (metaRes.ok && metaRes.value) {
        this.repository.upsertBlobRef(metaRes.value);
        repairedCount += 1;
      }
    }
    return okResult({ repairedCount });
  }

  private async stageAndFinalizeBlobs(
    blobs: BlobUploadPayload[],
  ): Promise<StorageResult<BlobPutResult[]>> {
    const stored: BlobPutResult[] = [];
    for (const item of blobs) {
      if (item.mimeType === 'image/png' && !hasPngSignature(item.bytes)) {
        return errResult(
          new StorageError(
            'VALIDATION_CONTRACT_ERROR',
            'Declared image/png upload does not carry a valid PNG file signature',
          ),
        );
      }
      const res = await this.blobStore.putImmutableBlob(item);
      if (!res.ok) {
        return res;
      }
      stored.push(res.value);
    }
    return okResult(stored);
  }
}
