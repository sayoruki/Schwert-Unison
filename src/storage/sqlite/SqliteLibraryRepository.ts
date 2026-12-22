import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import {
  type AssetSummary,
  type AssetVersion,
  AssetVersionSchema,
  type BlobReference,
  BlobReferenceSchema,
  type RuntimeDeploymentPackage,
  RuntimeDeploymentPackageSchema,
  type UniversalAsset,
  UniversalAssetSchema,
} from '../../contracts/asset.ts';
import {
  type AssetExportVerificationRecord,
  AssetExportVerificationRecordSchema,
  type EditorialApprovalRecord,
  EditorialApprovalRecordSchema,
  type PackageExportVerificationRecord,
  PackageExportVerificationRecordSchema,
  type RuntimeCompatibilityRecord,
  RuntimeCompatibilityRecordSchema,
  type TechnicalValidationRecord,
  TechnicalValidationRecordSchema,
} from '../../contracts/governance.ts';
import { StorageError, type StorageResult, errResult, okResult } from '../errors.ts';
import type {
  AssetMetadataUpdateInput,
  AssetQueryFilter,
  ILibraryRepository,
  ILibraryTransaction,
  StorageHealthStatus,
} from '../interfaces.ts';
import {
  CURRENT_SQLITE_SCHEMA_VERSION,
  applySqliteMigrations,
} from './migrations.ts';

export interface PersistedBlobRef extends BlobReference {
  createdAt: string;
}

export interface LibrarySummaryStats {
  assetCount: number;
  versionCount: number;
  blobRefCount: number;
  deploymentPackageCount: number;
  settingCount: number;
  schemaVersion: number;
}

export class SqliteLibraryRepository implements ILibraryRepository {
  readonly backendId = 'local_sqlite_fs';
  readonly sqlitePath: string;
  private db: DatabaseSync | null = null;
  private static readonly pathTxMutexes = new Map<string, Promise<void>>();
  private readonly durableAcrossDeployments: boolean;

  constructor(sqlitePath: string, options?: { durableAcrossDeployments?: boolean }) {
    this.sqlitePath = path.resolve(sqlitePath);
    this.durableAcrossDeployments = options?.durableAcrossDeployments ?? false;
  }

  private ensureOpen(): DatabaseSync {
    if (this.db) {
      return this.db;
    }
    fs.mkdirSync(path.dirname(this.sqlitePath), { recursive: true });
    const db = new DatabaseSync(this.sqlitePath);
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA busy_timeout = 5000;');
    applySqliteMigrations(db);
    this.db = db;
    return db;
  }

  close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  getSchemaVersion(): number {
    const db = this.ensureOpen();
    const row = db
      .prepare('SELECT COALESCE(MAX(version), 0) AS ver FROM schema_migrations')
      .get() as { ver: number };
    return row.ver;
  }

  runIntegrityCheck(): { ok: boolean; messages: string[] } {
    const db = this.ensureOpen();
    const rows = db.prepare('PRAGMA integrity_check;').all() as Array<{ integrity_check: string }>;
    const messages = rows.map((r) => r.integrity_check);
    return {
      ok: messages.length === 1 && messages[0] === 'ok',
      messages,
    };
  }

  async createBackupSnapshot(destinationPath: string): Promise<void> {
    const db = this.ensureOpen();
    const resolvedDest = path.resolve(destinationPath);
    fs.mkdirSync(path.dirname(resolvedDest), { recursive: true });
    if (fs.existsSync(resolvedDest)) {
      fs.rmSync(resolvedDest, { force: true });
    }
    await backup(db, resolvedDest);
  }

  async runInTransaction<T>(fn: (tx: ILibraryTransaction) => Promise<T>): Promise<StorageResult<T>> {
    let release!: () => void;
    const prev = SqliteLibraryRepository.pathTxMutexes.get(this.sqlitePath) ?? Promise.resolve();
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    SqliteLibraryRepository.pathTxMutexes.set(this.sqlitePath, current);
    await prev;

    try {
      const db = this.ensureOpen();
      db.exec('BEGIN IMMEDIATE');
      const tx = this.createTxHandle(db);
      try {
        const result = await fn(tx);
        db.exec('COMMIT');
        return okResult(result);
      } catch (err) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // Ignore rollback error if connection closed
        }
        return errResult(this.mapError(err));
      }
    } catch (err) {
      return errResult(this.mapError(err));
    } finally {
      if (SqliteLibraryRepository.pathTxMutexes.get(this.sqlitePath) === current) {
        SqliteLibraryRepository.pathTxMutexes.delete(this.sqlitePath);
      }
      release();
    }
  }

  private createTxHandle(db: DatabaseSync): ILibraryTransaction {
    return {
      createAsset: async (rawAsset, rawVersion) => {
        const asset = UniversalAssetSchema.parse(rawAsset);
        const version = AssetVersionSchema.parse(rawVersion);
        if (asset.assetId !== version.assetId) {
          throw new StorageError(
            'VALIDATION_CONTRACT_ERROR',
            'UniversalAsset.assetId must match initial AssetVersion.assetId',
          );
        }

        const existingAsset = db
          .prepare('SELECT asset_id FROM assets WHERE asset_id = ? OR slug = ?')
          .get(asset.assetId, asset.slug) as { asset_id: string } | undefined;
        if (existingAsset) {
          throw new StorageError(
            'IMMUTABLE_VERSION_CONFLICT',
            `Asset with assetId "${asset.assetId}" or slug "${asset.slug}" already exists`,
          );
        }

        db.prepare(
          `INSERT INTO assets (
            asset_id, slug, asset_kind, logical_category,
            current_preferred_version_id, tags_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          asset.assetId,
          asset.slug,
          asset.assetKind,
          asset.logicalCategory,
          asset.currentPreferredVersionId,
          JSON.stringify(asset.tags),
          asset.createdAt,
          asset.updatedAt,
        );

        this.insertImmutableVersionSync(db, asset.assetId, version);
      },

      updateAssetMetadata: async (assetId, rawUpdates: AssetMetadataUpdateInput) => {
        const existingRow = db
          .prepare('SELECT * FROM assets WHERE asset_id = ?')
          .get(assetId) as Record<string, unknown> | undefined;
        if (!existingRow) {
          throw new StorageError('ASSET_NOT_FOUND', `Asset "${assetId}" not found`);
        }

        const current = this.hydrateAsset(existingRow);
        const next = UniversalAssetSchema.parse({
          ...current,
          slug: rawUpdates.slug ?? current.slug,
          assetKind: rawUpdates.assetKind ?? current.assetKind,
          logicalCategory: rawUpdates.logicalCategory ?? current.logicalCategory,
          tags: rawUpdates.tags ?? current.tags,
          updatedAt: rawUpdates.updatedAt,
        });

        if (next.slug !== current.slug) {
          const dupSlug = db
            .prepare('SELECT asset_id FROM assets WHERE slug = ? AND asset_id <> ?')
            .get(next.slug, assetId);
          if (dupSlug) {
            throw new StorageError(
              'IMMUTABLE_VERSION_CONFLICT',
              `Asset slug "${next.slug}" is already in use by another asset`,
            );
          }
        }

        // Updates only descriptive asset-level metadata; never touches immutable asset_versions
        db.prepare(
          `UPDATE assets
           SET slug = ?, asset_kind = ?, logical_category = ?, tags_json = ?, updated_at = ?
           WHERE asset_id = ?`,
        ).run(
          next.slug,
          next.assetKind,
          next.logicalCategory,
          JSON.stringify(next.tags),
          next.updatedAt,
          assetId,
        );
      },

      appendImmutableVersion: async (assetId, rawVersion) => {
        const version = AssetVersionSchema.parse(rawVersion);
        if (version.assetId !== assetId) {
          throw new StorageError(
            'VALIDATION_CONTRACT_ERROR',
            `Version assetId "${version.assetId}" does not match target asset "${assetId}"`,
          );
        }
        const assetRow = db
          .prepare('SELECT asset_id FROM assets WHERE asset_id = ?')
          .get(assetId) as { asset_id: string } | undefined;
        if (!assetRow) {
          throw new StorageError('ASSET_NOT_FOUND', `Asset "${assetId}" not found`);
        }
        const dup = db
          .prepare('SELECT version_id FROM asset_versions WHERE asset_id = ? AND version_id = ?')
          .get(assetId, version.versionId) as { version_id: string } | undefined;
        if (dup) {
          throw new StorageError(
            'IMMUTABLE_VERSION_CONFLICT',
            `Immutable version "${version.versionId}" already exists for asset "${assetId}"`,
          );
        }
        this.insertImmutableVersionSync(db, assetId, version);
      },

      setCurrentPreferredVersion: async (assetId, versionId, updatedAt) => {
        const verRow = db
          .prepare('SELECT version_id FROM asset_versions WHERE asset_id = ? AND version_id = ?')
          .get(assetId, versionId);
        if (!verRow) {
          throw new StorageError(
            'VERSION_NOT_FOUND',
            `Version "${versionId}" not found for asset "${assetId}"`,
          );
        }
        db.prepare(
          'UPDATE assets SET current_preferred_version_id = ?, updated_at = ? WHERE asset_id = ?',
        ).run(versionId, updatedAt, assetId);
      },

      markSuperseded: async (assetId, olderVersionId, newerVersionId) => {
        if (olderVersionId === newerVersionId) {
          throw new StorageError(
            'VALIDATION_CONTRACT_ERROR',
            'A version cannot supersede itself',
            { details: { assetId, versionId: olderVersionId } },
          );
        }

        const older = db
          .prepare(
            'SELECT superseded_by_version_id, relationships_json FROM asset_versions WHERE asset_id = ? AND version_id = ?',
          )
          .get(assetId, olderVersionId) as
          | { superseded_by_version_id: string | null; relationships_json: string }
          | undefined;
        const newer = db
          .prepare(
            'SELECT superseded_by_version_id, relationships_json FROM asset_versions WHERE asset_id = ? AND version_id = ?',
          )
          .get(assetId, newerVersionId) as
          | { superseded_by_version_id: string | null; relationships_json: string }
          | undefined;

        if (!older || !newer) {
          throw new StorageError(
            'VERSION_NOT_FOUND',
            `Cannot mark superseded: missing version for asset "${assetId}"`,
            {
              details: {
                assetId,
                olderVersionId,
                newerVersionId,
                olderExists: Boolean(older),
                newerExists: Boolean(newer),
              },
            },
          );
        }

        const rel = JSON.parse(older.relationships_json) as Record<string, unknown>;
        const colTarget = older.superseded_by_version_id;
        const jsonTarget =
          rel.supersededByVersionId === null || rel.supersededByVersionId === undefined
            ? null
            : String(rel.supersededByVersionId);

        if (colTarget !== null || jsonTarget !== null) {
          const existingTarget = colTarget ?? jsonTarget;
          throw new StorageError(
            'VERSION_ALREADY_SUPERSEDED',
            `Version "${olderVersionId}" of asset "${assetId}" is already superseded by "${existingTarget}" and cannot be superseded by "${newerVersionId}"`,
            {
              details: {
                assetId,
                olderVersionId,
                existingSupersededByVersionId: existingTarget,
                requestedSupersededByVersionId: newerVersionId,
                ...(colTarget !== null && jsonTarget !== null && colTarget !== jsonTarget
                  ? { existingColumnTarget: colTarget, existingJsonTarget: jsonTarget }
                  : {}),
              },
            },
          );
        }

        const readSupersessionTarget = (versionId: string): string | null => {
          const row = db
            .prepare(
              'SELECT superseded_by_version_id, relationships_json FROM asset_versions WHERE asset_id = ? AND version_id = ?',
            )
            .get(assetId, versionId) as
            | { superseded_by_version_id: string | null; relationships_json: string }
            | undefined;
          if (!row) {
            return null;
          }
          if (row.superseded_by_version_id !== null) {
            return row.superseded_by_version_id;
          }
          const parsed = JSON.parse(row.relationships_json) as Record<string, unknown>;
          return parsed.supersededByVersionId === null || parsed.supersededByVersionId === undefined
            ? null
            : String(parsed.supersededByVersionId);
        };

        const visited = new Set<string>([olderVersionId]);
        const chain: string[] = [olderVersionId, newerVersionId];
        let cursor: string | null = newerVersionId;
        while (cursor !== null) {
          if (cursor === olderVersionId) {
            throw new StorageError(
              'VALIDATION_CONTRACT_ERROR',
              `Cyclic supersession rejected: superseding "${olderVersionId}" with "${newerVersionId}" creates a cycle (${chain.join(' -> ')})`,
              {
                details: { assetId, olderVersionId, newerVersionId, cycleChain: chain },
              },
            );
          }
          if (visited.has(cursor)) {
            break;
          }
          visited.add(cursor);
          const nextTarget = readSupersessionTarget(cursor);
          if (nextTarget !== null) {
            chain.push(nextTarget);
          }
          cursor = nextTarget;
        }

        rel.supersededByVersionId = newerVersionId;

        // Only updates superseded_by_version_id pointer when currently NULL; never alters historical approval or validation records
        const updateInfo = db
          .prepare(
            `UPDATE asset_versions
             SET superseded_by_version_id = ?, relationships_json = ?
             WHERE asset_id = ? AND version_id = ? AND superseded_by_version_id IS NULL`,
          )
          .run(newerVersionId, JSON.stringify(rel), assetId, olderVersionId);

        if (updateInfo.changes !== 1) {
          throw new StorageError(
            'VERSION_ALREADY_SUPERSEDED',
            `Version "${olderVersionId}" of asset "${assetId}" could not be superseded because its supersession state changed`,
            {
              details: {
                assetId,
                olderVersionId,
                requestedSupersededByVersionId: newerVersionId,
              },
            },
          );
        }
      },

      saveTechnicalValidation: async (assetId, versionId, rawRecord) => {
        this.assertVersionExistsSync(db, assetId, versionId);
        const rec = TechnicalValidationRecordSchema.parse(rawRecord);
        db.prepare(
          `INSERT INTO technical_validations (asset_id, version_id, status, validator_version, validated_at, record_json)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(asset_id, version_id) DO UPDATE SET
             status = excluded.status,
             validator_version = excluded.validator_version,
             validated_at = excluded.validated_at,
             record_json = excluded.record_json`,
        ).run(
          assetId,
          versionId,
          rec.status,
          rec.validatorVersion,
          rec.validatedAt,
          JSON.stringify(rec),
        );
      },

      saveEditorialApproval: async (assetId, versionId, rawRecord) => {
        this.assertVersionExistsSync(db, assetId, versionId);
        const rec = EditorialApprovalRecordSchema.parse(rawRecord);
        if (rec.versionId !== versionId) {
          throw new StorageError(
            'VALIDATION_CONTRACT_ERROR',
            `EditorialApprovalRecord.versionId (${rec.versionId}) must equal ${versionId}`,
          );
        }
        db.prepare(
          `INSERT INTO editorial_approvals (asset_id, version_id, status, reviewer_id, decided_at, policy_version, record_json)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(asset_id, version_id) DO UPDATE SET
             status = excluded.status,
             reviewer_id = excluded.reviewer_id,
             decided_at = excluded.decided_at,
             policy_version = excluded.policy_version,
             record_json = excluded.record_json`,
        ).run(
          assetId,
          versionId,
          rec.status,
          rec.reviewerId,
          rec.decidedAt,
          rec.policyVersion,
          JSON.stringify(rec),
        );
      },

      saveRuntimeCompatibility: async (assetId, versionId, targetKey, rawRecord) => {
        this.assertVersionExistsSync(db, assetId, versionId);
        const rec = RuntimeCompatibilityRecordSchema.parse(rawRecord);
        db.prepare(
          `INSERT INTO runtime_compatibilities (
             asset_id, version_id, target_key, target_id, contract_version, status, checked_at, record_json
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(asset_id, version_id, target_key) DO UPDATE SET
             status = excluded.status,
             checked_at = excluded.checked_at,
             record_json = excluded.record_json`,
        ).run(
          assetId,
          versionId,
          targetKey,
          rec.targetId,
          rec.contractVersion,
          rec.status,
          rec.checkedAt,
          JSON.stringify(rec),
        );
      },

      saveAssetExportVerification: async (assetId, versionId, targetKey, rawRecord) => {
        this.assertVersionExistsSync(db, assetId, versionId);
        const rec = AssetExportVerificationRecordSchema.parse(rawRecord);
        if (rec.assetId !== assetId || rec.versionId !== versionId) {
          throw new StorageError(
            'VALIDATION_CONTRACT_ERROR',
            `AssetExportVerificationRecord (${rec.assetId}:${rec.versionId}) does not match target (${assetId}:${versionId})`,
          );
        }
        db.prepare(
          `INSERT INTO asset_export_verifications (
             asset_id, version_id, export_target_key, verification_id, target_id, contract_version, export_mode, status, verified_at, record_json
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(asset_id, version_id, export_target_key) DO UPDATE SET
             verification_id = excluded.verification_id,
             status = excluded.status,
             verified_at = excluded.verified_at,
             record_json = excluded.record_json`,
        ).run(
          assetId,
          versionId,
          targetKey,
          rec.verificationId,
          rec.targetId,
          rec.contractVersion,
          rec.exportMode,
          rec.status,
          rec.verifiedAt,
          JSON.stringify(rec),
        );
      },

      saveDeploymentPackage: async (rawPkg) => {
        const pkg = RuntimeDeploymentPackageSchema.parse(rawPkg);
        const pv = PackageExportVerificationRecordSchema.parse(pkg.packageExportVerification);
        if (
          pv.packageId !== pkg.packageId ||
          pv.targetId !== pkg.targetId ||
          pv.contractVersion !== pkg.contractVersion ||
          pv.exportMode !== pkg.exportMode
        ) {
          throw new StorageError(
            'VALIDATION_CONTRACT_ERROR',
            `PackageExportVerificationRecord does not match deployment package "${pkg.packageId}" target/contract/mode`,
          );
        }

        db.prepare(
          `INSERT INTO deployment_packages (
             package_id, target_id, contract_version, export_mode, manifest_json, included_versions_json, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(package_id) DO UPDATE SET
             manifest_json = excluded.manifest_json,
             included_versions_json = excluded.included_versions_json`,
        ).run(
          pkg.packageId,
          pkg.targetId,
          pkg.contractVersion,
          pkg.exportMode,
          JSON.stringify(pkg.manifest),
          JSON.stringify(pkg.includedAssetVersions),
          pkg.manifest.createdAt,
        );

        db.prepare(
          `INSERT INTO package_export_verifications (package_id, verification_id, status, verified_at, record_json)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(package_id) DO UPDATE SET
             verification_id = excluded.verification_id,
             status = excluded.status,
             verified_at = excluded.verified_at,
             record_json = excluded.record_json`,
        ).run(pkg.packageId, pv.verificationId, pv.status, pv.verifiedAt, JSON.stringify(pv));
      },

      savePackageExportVerification: async (packageId, rawRecord) => {
        const pkgRow = db
          .prepare('SELECT package_id, target_id, contract_version, export_mode FROM deployment_packages WHERE package_id = ?')
          .get(packageId) as
          | {
              package_id: string;
              target_id: string;
              contract_version: string;
              export_mode: string;
            }
          | undefined;
        if (!pkgRow) {
          throw new StorageError('VERSION_NOT_FOUND', `Deployment package "${packageId}" not found`);
        }
        const pv = PackageExportVerificationRecordSchema.parse(rawRecord);
        if (
          pv.packageId !== packageId ||
          pv.targetId !== pkgRow.target_id ||
          pv.contractVersion !== pkgRow.contract_version ||
          pv.exportMode !== pkgRow.export_mode
        ) {
          throw new StorageError(
            'VALIDATION_CONTRACT_ERROR',
            `PackageExportVerificationRecord does not match stored deployment package "${packageId}"`,
          );
        }
        db.prepare(
          `INSERT INTO package_export_verifications (package_id, verification_id, status, verified_at, record_json)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(package_id) DO UPDATE SET
             verification_id = excluded.verification_id,
             status = excluded.status,
             verified_at = excluded.verified_at,
             record_json = excluded.record_json`,
        ).run(packageId, pv.verificationId, pv.status, pv.verifiedAt, JSON.stringify(pv));
      },
    };
  }

  private assertVersionExistsSync(db: DatabaseSync, assetId: string, versionId: string): void {
    const row = db
      .prepare('SELECT version_id FROM asset_versions WHERE asset_id = ? AND version_id = ?')
      .get(assetId, versionId);
    if (!row) {
      throw new StorageError(
        'VERSION_NOT_FOUND',
        `Version "${versionId}" not found for asset "${assetId}"`,
      );
    }
  }

  private insertImmutableVersionSync(db: DatabaseSync, assetId: string, version: AssetVersion): void {
    const rel = version.versionRelationships;
    db.prepare(
      `INSERT INTO asset_versions (
         asset_id, version_id, semver, alpha_profile, version_class,
         derivation_operation, root_original_version_id, parent_version_id,
         restored_from_version_id, superseded_by_version_id, source_blob_sha256,
         metrics_json, structure_json, attachments_json, anatomy_coverage_json,
         composite_assembly_json, relationships_json, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      assetId,
      version.versionId,
      version.semver,
      version.alphaProfile,
      rel.versionClass,
      rel.derivationOperation,
      rel.rootOriginalVersionId,
      rel.parentVersionId,
      rel.restoredFromVersionId,
      rel.supersededByVersionId,
      rel.sourceBlobSha256,
      JSON.stringify(version.metrics),
      JSON.stringify(version.structure),
      JSON.stringify(version.attachments),
      version.anatomyCoverage ? JSON.stringify(version.anatomyCoverage) : null,
      version.compositeAssembly ? JSON.stringify(version.compositeAssembly) : null,
      JSON.stringify(rel),
      rel.createdAt,
    );

    version.structure.layers.forEach((layer, idx) => {
      db.prepare(
        `INSERT INTO version_layers (
           asset_id, version_id, layer_id, ordinal, logical_category,
           sub_part_role, render_slot, base_z_order, layer_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        assetId,
        version.versionId,
        layer.layerId,
        idx,
        layer.logicalCategory,
        layer.subPartRole,
        layer.renderSlot,
        layer.baseZOrder,
        JSON.stringify(layer),
      );
    });

    if (version.compositeAssembly) {
      for (const override of version.compositeAssembly.assemblyOverrides) {
        db.prepare(
          `INSERT INTO assembly_overrides (
             asset_id, version_id, override_id, target_instance_slot_id,
             target_layer_id, source_asset_id, source_version_id, override_json
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          assetId,
          version.versionId,
          override.overrideId,
          override.targetInstanceSlotId,
          override.targetLayerId,
          override.sourceAssetRef.assetId,
          override.sourceAssetRef.versionId,
          JSON.stringify(override),
        );
      }
    }

    const tv = version.records.technicalValidation;
    db.prepare(
      `INSERT INTO technical_validations (asset_id, version_id, status, validator_version, validated_at, record_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(assetId, version.versionId, tv.status, tv.validatorVersion, tv.validatedAt, JSON.stringify(tv));

    const ea = version.records.editorialApproval;
    db.prepare(
      `INSERT INTO editorial_approvals (asset_id, version_id, status, reviewer_id, decided_at, policy_version, record_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      assetId,
      version.versionId,
      ea.status,
      ea.reviewerId,
      ea.decidedAt,
      ea.policyVersion,
      JSON.stringify(ea),
    );

    for (const [targetKey, compat] of Object.entries(version.records.runtimeCompatibility)) {
      db.prepare(
        `INSERT INTO runtime_compatibilities (
           asset_id, version_id, target_key, target_id, contract_version, status, checked_at, record_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        assetId,
        version.versionId,
        targetKey,
        compat.targetId,
        compat.contractVersion,
        compat.status,
        compat.checkedAt,
        JSON.stringify(compat),
      );
    }

    for (const [exportKey, aev] of Object.entries(version.records.assetExportVerifications)) {
      db.prepare(
        `INSERT INTO asset_export_verifications (
           asset_id, version_id, export_target_key, verification_id, target_id,
           contract_version, export_mode, status, verified_at, record_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        assetId,
        version.versionId,
        exportKey,
        aev.verificationId,
        aev.targetId,
        aev.contractVersion,
        aev.exportMode,
        aev.status,
        aev.verifiedAt,
        JSON.stringify(aev),
      );
    }
  }

  async getAssetById(assetId: string): Promise<StorageResult<UniversalAsset | null>> {
    try {
      const db = this.ensureOpen();
      const row = db
        .prepare('SELECT * FROM assets WHERE asset_id = ?')
        .get(assetId) as Record<string, unknown> | undefined;
      return okResult(row ? this.hydrateAsset(row) : null);
    } catch (err) {
      return errResult(this.mapError(err));
    }
  }

  async getAssetBySlug(slug: string): Promise<StorageResult<UniversalAsset | null>> {
    try {
      const db = this.ensureOpen();
      const row = db
        .prepare('SELECT * FROM assets WHERE slug = ?')
        .get(slug) as Record<string, unknown> | undefined;
      return okResult(row ? this.hydrateAsset(row) : null);
    } catch (err) {
      return errResult(this.mapError(err));
    }
  }

  async getVersion(assetId: string, versionId: string): Promise<StorageResult<AssetVersion | null>> {
    try {
      const db = this.ensureOpen();
      const row = db
        .prepare('SELECT * FROM asset_versions WHERE asset_id = ? AND version_id = ?')
        .get(assetId, versionId) as Record<string, unknown> | undefined;
      return okResult(row ? this.hydrateVersion(db, row) : null);
    } catch (err) {
      return errResult(this.mapError(err));
    }
  }

  async listVersions(assetId: string): Promise<StorageResult<AssetVersion[]>> {
    try {
      const db = this.ensureOpen();
      const rows = db
        .prepare('SELECT * FROM asset_versions WHERE asset_id = ? ORDER BY created_at ASC')
        .all(assetId) as Array<Record<string, unknown>>;
      return okResult(rows.map((row) => this.hydrateVersion(db, row)));
    } catch (err) {
      return errResult(this.mapError(err));
    }
  }

  async queryAssets(filter: AssetQueryFilter): Promise<StorageResult<AssetSummary[]>> {
    try {
      const db = this.ensureOpen();
      const clauses: string[] = [];
      const params: Array<string | number> = [];

      if (filter.assetId) {
        clauses.push('a.asset_id = ?');
        params.push(filter.assetId);
      }
      if (filter.assetKind) {
        clauses.push('a.asset_kind = ?');
        params.push(filter.assetKind);
      }
      if (filter.logicalCategory) {
        clauses.push('a.logical_category = ?');
        params.push(filter.logicalCategory);
      }
      if (filter.slugPrefix) {
        clauses.push('a.slug LIKE ?');
        params.push(`${filter.slugPrefix}%`);
      }
      if (filter.slugContains) {
        clauses.push('a.slug LIKE ?');
        params.push(`%${filter.slugContains}%`);
      }
      if (filter.onlyWithPreferredVersion) {
        clauses.push('a.current_preferred_version_id IS NOT NULL');
      }
      const editorialFilter = filter.editorialStatus ?? (filter.editorialApprovedOnly ? 'APPROVED' : undefined);
      if (editorialFilter) {
        clauses.push(
          `EXISTS (
             SELECT 1 FROM editorial_approvals ea
             WHERE ea.asset_id = a.asset_id AND ea.status = ?
           )`,
        );
        params.push(editorialFilter);
      }
      if (filter.technicalValidationStatus) {
        clauses.push(
          `EXISTS (
             SELECT 1 FROM technical_validations tv
             WHERE tv.asset_id = a.asset_id AND tv.status = ?
           )`,
        );
        params.push(filter.technicalValidationStatus);
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const limit = Math.min(Math.max(filter.limit ?? 100, 1), 1000);
      const offset = Math.max(filter.offset ?? 0, 0);

      const rows = db
        .prepare(
          `SELECT a.*, (
             SELECT av.version_id FROM asset_versions av
             WHERE av.asset_id = a.asset_id
             ORDER BY av.created_at DESC LIMIT 1
           ) AS latest_version_id
           FROM assets a
           ${whereSql}
           ORDER BY a.updated_at DESC
           LIMIT ? OFFSET ?`,
        )
        .all(...params, limit, offset) as Array<Record<string, unknown>>;

      let summaries: AssetSummary[] = rows.map((row) => ({
        assetId: String(row.asset_id),
        slug: String(row.slug),
        assetKind: String(row.asset_kind) as UniversalAsset['assetKind'],
        logicalCategory: String(row.logical_category),
        currentPreferredVersionId: row.current_preferred_version_id
          ? String(row.current_preferred_version_id)
          : null,
        latestVersionId: row.latest_version_id ? String(row.latest_version_id) : null,
        tags: JSON.parse(String(row.tags_json)) as string[],
        updatedAt: String(row.updated_at),
      }));

      if (filter.tags && filter.tags.length > 0) {
        const requiredTags = filter.tags;
        summaries = summaries.filter((item) => requiredTags.every((t) => item.tags.includes(t)));
      }

      return okResult(summaries);
    } catch (err) {
      return errResult(this.mapError(err));
    }
  }

  async getDeploymentPackage(
    packageId: string,
  ): Promise<StorageResult<RuntimeDeploymentPackage | null>> {
    try {
      const db = this.ensureOpen();
      const pkgRow = db
        .prepare('SELECT * FROM deployment_packages WHERE package_id = ?')
        .get(packageId) as Record<string, unknown> | undefined;
      if (!pkgRow) {
        return okResult(null);
      }
      const pvRow = db
        .prepare('SELECT record_json FROM package_export_verifications WHERE package_id = ?')
        .get(packageId) as { record_json: string } | undefined;
      if (!pvRow) {
        return errResult(
          new StorageError(
            'CONSISTENCY_VIOLATION',
            `Deployment package "${packageId}" is missing its PackageExportVerificationRecord`,
          ),
        );
      }

      const pkg = RuntimeDeploymentPackageSchema.parse({
        packageId: String(pkgRow.package_id),
        targetId: String(pkgRow.target_id),
        contractVersion: String(pkgRow.contract_version),
        exportMode: String(pkgRow.export_mode),
        manifest: JSON.parse(String(pkgRow.manifest_json)),
        includedAssetVersions: JSON.parse(String(pkgRow.included_versions_json)),
        packageExportVerification: JSON.parse(pvRow.record_json),
      });
      return okResult(pkg);
    } catch (err) {
      return errResult(this.mapError(err));
    }
  }

  async listDeploymentPackages(filter?: {
    targetId?: string;
    contractVersion?: string;
  }): Promise<StorageResult<RuntimeDeploymentPackage[]>> {
    try {
      const db = this.ensureOpen();
      const clauses: string[] = [];
      const params: string[] = [];
      if (filter?.targetId) {
        clauses.push('dp.target_id = ?');
        params.push(filter.targetId);
      }
      if (filter?.contractVersion) {
        clauses.push('dp.contract_version = ?');
        params.push(filter.contractVersion);
      }
      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const rows = db
        .prepare(
          `SELECT dp.*, pev.record_json AS pv_record_json
           FROM deployment_packages dp
           LEFT JOIN package_export_verifications pev ON pev.package_id = dp.package_id
           ${whereSql}
           ORDER BY dp.created_at DESC`,
        )
        .all(...params) as Array<Record<string, unknown>>;

      const packages: RuntimeDeploymentPackage[] = [];
      for (const pkgRow of rows) {
        if (!pkgRow.pv_record_json) {
          return errResult(
            new StorageError(
              'CONSISTENCY_VIOLATION',
              `Deployment package "${String(pkgRow.package_id)}" is missing its PackageExportVerificationRecord`,
            ),
          );
        }
        packages.push(
          RuntimeDeploymentPackageSchema.parse({
            packageId: String(pkgRow.package_id),
            targetId: String(pkgRow.target_id),
            contractVersion: String(pkgRow.contract_version),
            exportMode: String(pkgRow.export_mode),
            manifest: JSON.parse(String(pkgRow.manifest_json)),
            includedAssetVersions: JSON.parse(String(pkgRow.included_versions_json)),
            packageExportVerification: JSON.parse(String(pkgRow.pv_record_json)),
          }),
        );
      }
      return okResult(packages);
    } catch (err) {
      return errResult(this.mapError(err));
    }
  }

  async healthCheck(): Promise<StorageResult<StorageHealthStatus>> {
    try {
      const db = this.ensureOpen();
      const integrity = this.runIntegrityCheck();
      const schemaVersion = this.getSchemaVersion();
      return okResult({
        healthy: integrity.ok && schemaVersion === CURRENT_SQLITE_SCHEMA_VERSION && Boolean(db),
        backendId: this.backendId,
        durableAcrossDeployments: this.durableAcrossDeployments,
        details: `SQLite schema v${schemaVersion}, integrity=${integrity.messages.join(',')}`,
      });
    } catch (err) {
      return errResult(this.mapError(err));
    }
  }

  // --- Stage 3 Library Consistency, Blob Registry & Settings Operations ---

  upsertBlobRef(ref: PersistedBlobRef): void {
    const validated = BlobReferenceSchema.parse(ref);
    const db = this.ensureOpen();
    db.prepare(
      `INSERT INTO blob_refs (sha256, byte_length, mime_type, role, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(sha256) DO NOTHING`,
    ).run(validated.sha256, validated.byteLength, validated.mimeType, validated.role, ref.createdAt);
  }

  listBlobRefs(): PersistedBlobRef[] {
    const db = this.ensureOpen();
    const rows = db
      .prepare('SELECT sha256, byte_length, mime_type, role, created_at FROM blob_refs ORDER BY created_at ASC')
      .all() as Array<{
      sha256: string;
      byte_length: number;
      mime_type: string;
      role: BlobReference['role'];
      created_at: string;
    }>;
    return rows.map((r) => ({
      sha256: r.sha256,
      byteLength: r.byte_length,
      mimeType: r.mime_type,
      role: r.role,
      createdAt: r.created_at,
    }));
  }

  collectReferencedBlobSha256s(): Set<string> {
    const db = this.ensureOpen();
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
        // Ignore malformed non-project setting entries safely
      }
    }

    return refs;
  }

  setSetting(key: string, value: unknown): void {
    if (!key.trim()) {
      throw new StorageError('VALIDATION_CONTRACT_ERROR', 'Setting key must be non-empty');
    }
    const db = this.ensureOpen();
    db.prepare(
      `INSERT INTO library_settings (setting_key, setting_value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(setting_key) DO UPDATE SET
         setting_value_json = excluded.setting_value_json,
         updated_at = excluded.updated_at`,
    ).run(key, JSON.stringify(value), new Date().toISOString());
  }

  getAllSettings(): Record<string, unknown> {
    const db = this.ensureOpen();
    const rows = db
      .prepare('SELECT setting_key, setting_value_json FROM library_settings ORDER BY setting_key ASC')
      .all() as Array<{ setting_key: string; setting_value_json: string }>;
    const out: Record<string, unknown> = {};
    for (const row of rows) {
      out[row.setting_key] = JSON.parse(row.setting_value_json);
    }
    return out;
  }

  getSummaryStats(): LibrarySummaryStats {
    const db = this.ensureOpen();
    const counts = {
      assetCount: (db.prepare('SELECT COUNT(*) AS c FROM assets').get() as { c: number }).c,
      versionCount: (db.prepare('SELECT COUNT(*) AS c FROM asset_versions').get() as { c: number }).c,
      blobRefCount: (db.prepare('SELECT COUNT(*) AS c FROM blob_refs').get() as { c: number }).c,
      deploymentPackageCount: (
        db.prepare('SELECT COUNT(*) AS c FROM deployment_packages').get() as { c: number }
      ).c,
      settingCount: (db.prepare('SELECT COUNT(*) AS c FROM library_settings').get() as { c: number }).c,
      schemaVersion: this.getSchemaVersion(),
    };
    return counts;
  }

  private hydrateAsset(row: Record<string, unknown>): UniversalAsset {
    return UniversalAssetSchema.parse({
      assetId: String(row.asset_id),
      slug: String(row.slug),
      assetKind: String(row.asset_kind),
      logicalCategory: String(row.logical_category),
      currentPreferredVersionId: row.current_preferred_version_id
        ? String(row.current_preferred_version_id)
        : null,
      tags: JSON.parse(String(row.tags_json)),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    });
  }

  private hydrateVersion(db: DatabaseSync, row: Record<string, unknown>): AssetVersion {
    const assetId = String(row.asset_id);
    const versionId = String(row.version_id);

    const tvRow = db
      .prepare('SELECT record_json FROM technical_validations WHERE asset_id = ? AND version_id = ?')
      .get(assetId, versionId) as { record_json: string } | undefined;
    const eaRow = db
      .prepare('SELECT record_json FROM editorial_approvals WHERE asset_id = ? AND version_id = ?')
      .get(assetId, versionId) as { record_json: string } | undefined;

    const compatRows = db
      .prepare('SELECT target_key, record_json FROM runtime_compatibilities WHERE asset_id = ? AND version_id = ?')
      .all(assetId, versionId) as Array<{ target_key: string; record_json: string }>;
    const runtimeCompatibility: Record<string, RuntimeCompatibilityRecord> = {};
    for (const c of compatRows) {
      runtimeCompatibility[c.target_key] = JSON.parse(c.record_json) as RuntimeCompatibilityRecord;
    }

    const exportRows = db
      .prepare(
        'SELECT export_target_key, record_json FROM asset_export_verifications WHERE asset_id = ? AND version_id = ?',
      )
      .all(assetId, versionId) as Array<{ export_target_key: string; record_json: string }>;
    const assetExportVerifications: Record<string, AssetExportVerificationRecord> = {};
    for (const e of exportRows) {
      assetExportVerifications[e.export_target_key] = JSON.parse(
        e.record_json,
      ) as AssetExportVerificationRecord;
    }

    const technicalValidation: TechnicalValidationRecord = tvRow
      ? (JSON.parse(tvRow.record_json) as TechnicalValidationRecord)
      : {
          status: 'PENDING',
          assetTechnicalReport: null,
          animationQAReport: null,
          validatorVersion: 'unknown',
          validatedAt: null,
          evidence: {},
        };

    const editorialApproval: EditorialApprovalRecord = eaRow
      ? (JSON.parse(eaRow.record_json) as EditorialApprovalRecord)
      : {
          status: 'PENDING',
          versionId,
          reviewerId: null,
          decidedAt: null,
          policyVersion: null,
          decisionHistory: [],
        };

    return AssetVersionSchema.parse({
      assetId,
      versionId,
      semver: String(row.semver),
      alphaProfile: String(row.alpha_profile),
      versionRelationships: JSON.parse(String(row.relationships_json)),
      metrics: JSON.parse(String(row.metrics_json)),
      structure: JSON.parse(String(row.structure_json)),
      attachments: JSON.parse(String(row.attachments_json)),
      anatomyCoverage: row.anatomy_coverage_json
        ? JSON.parse(String(row.anatomy_coverage_json))
        : undefined,
      compositeAssembly: row.composite_assembly_json
        ? JSON.parse(String(row.composite_assembly_json))
        : undefined,
      records: {
        technicalValidation,
        editorialApproval,
        runtimeCompatibility,
        assetExportVerifications,
      },
    });
  }

  private mapError(err: unknown): StorageError {
    if (err instanceof StorageError) {
      return err;
    }
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('UNIQUE constraint failed') || msg.includes('PRIMARY KEY constraint failed')) {
      return new StorageError('IMMUTABLE_VERSION_CONFLICT', msg, { cause: err });
    }
    if (msg.includes('FOREIGN KEY constraint failed')) {
      return new StorageError('VALIDATION_CONTRACT_ERROR', msg, { cause: err });
    }
    return new StorageError('TRANSACTION_FAILED', msg, { cause: err });
  }
}
