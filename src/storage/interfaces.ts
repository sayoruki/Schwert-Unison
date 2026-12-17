import type { AssetKind } from '../contracts/common.ts';
import type {
  AssetSummary,
  AssetVersion,
  BlobRole,
  RuntimeDeploymentPackage,
  UniversalAsset,
} from '../contracts/asset.ts';
import type {
  AssetExportVerificationRecord,
  EditorialApprovalRecord,
  PackageExportVerificationRecord,
  RuntimeCompatibilityRecord,
  TechnicalValidationRecord,
} from '../contracts/governance.ts';
import type { StorageResult } from './errors.ts';

export interface StoredBlobMetadata {
  sha256: string;
  byteLength: number;
  mimeType: string;
  role: BlobRole;
  createdAt: string;
}

export interface BlobPutInput {
  bytes: Uint8Array;
  expectedSha256?: string;
  mimeType: string;
  role: BlobRole;
}

export interface BlobPutResult {
  sha256: string;
  byteLength: number;
  deduplicated: boolean;
  metadata: StoredBlobMetadata;
}

export interface BlobReadResult {
  bytes: Uint8Array;
  metadata: StoredBlobMetadata;
  verifiedSha256: string;
}

export interface BlobIntegrityResult {
  sha256: string;
  exists: boolean;
  valid: boolean;
  actualSha256?: string;
}

/**
 * Backend-independent binary storage contract for original artwork,
 * derived layers/frames, and disposable export artifacts.
 */
export interface IBlobStore {
  readonly backendId: string;

  putImmutableBlob(input: BlobPutInput): Promise<StorageResult<BlobPutResult>>;
  getBlob(sha256: string): Promise<StorageResult<BlobReadResult>>;
  verifyBlobIntegrity(sha256: string): Promise<StorageResult<BlobIntegrityResult>>;
  exists(sha256: string): Promise<StorageResult<boolean>>;
  getBlobMetadata(sha256: string): Promise<StorageResult<StoredBlobMetadata | null>>;
  deleteDerivedExportBlob(sha256: string): Promise<StorageResult<void>>;
  healthCheck(): Promise<StorageResult<StorageHealthStatus>>;
}

export interface AssetQueryFilter {
  assetId?: string;
  assetKind?: AssetKind;
  logicalCategory?: string;
  tags?: string[];
  slugPrefix?: string;
  slugContains?: string;
  editorialApprovedOnly?: boolean;
  editorialStatus?: EditorialApprovalRecord['status'];
  technicalValidationStatus?: TechnicalValidationRecord['status'];
  onlyWithPreferredVersion?: boolean;
  limit?: number;
  offset?: number;
}

export interface AssetMetadataUpdateInput {
  slug?: string;
  assetKind?: AssetKind;
  logicalCategory?: string;
  tags?: string[];
  updatedAt: string;
}

export interface StorageHealthStatus {
  healthy: boolean;
  backendId: string;
  durableAcrossDeployments: boolean;
  details?: string;
}

export interface ILibraryTransaction {
  createAsset(asset: UniversalAsset, initialVersion: AssetVersion): Promise<void>;
  updateAssetMetadata(assetId: string, updates: AssetMetadataUpdateInput): Promise<void>;
  appendImmutableVersion(assetId: string, version: AssetVersion): Promise<void>;
  setCurrentPreferredVersion(assetId: string, versionId: string, updatedAt: string): Promise<void>;
  markSuperseded(
    assetId: string,
    olderVersionId: string,
    newerVersionId: string,
  ): Promise<void>;
  saveTechnicalValidation(
    assetId: string,
    versionId: string,
    record: TechnicalValidationRecord,
  ): Promise<void>;
  saveEditorialApproval(
    assetId: string,
    versionId: string,
    record: EditorialApprovalRecord,
  ): Promise<void>;
  saveRuntimeCompatibility(
    assetId: string,
    versionId: string,
    targetKey: string,
    record: RuntimeCompatibilityRecord,
  ): Promise<void>;
  saveAssetExportVerification(
    assetId: string,
    versionId: string,
    targetKey: string,
    record: AssetExportVerificationRecord,
  ): Promise<void>;
  saveDeploymentPackage(pkg: RuntimeDeploymentPackage): Promise<void>;
  savePackageExportVerification(
    packageId: string,
    record: PackageExportVerificationRecord,
  ): Promise<void>;
}

/**
 * Backend-independent structured Library repository contract.
 * Guarantees asset/version separation, immutable version append semantics,
 * and decoupled governance/compatibility/export records.
 */
export interface ILibraryRepository {
  readonly backendId: string;

  runInTransaction<T>(fn: (tx: ILibraryTransaction) => Promise<T>): Promise<StorageResult<T>>;
  getAssetById(assetId: string): Promise<StorageResult<UniversalAsset | null>>;
  getAssetBySlug(slug: string): Promise<StorageResult<UniversalAsset | null>>;
  getVersion(assetId: string, versionId: string): Promise<StorageResult<AssetVersion | null>>;
  listVersions(assetId: string): Promise<StorageResult<AssetVersion[]>>;
  queryAssets(filter: AssetQueryFilter): Promise<StorageResult<AssetSummary[]>>;
  getDeploymentPackage(packageId: string): Promise<StorageResult<RuntimeDeploymentPackage | null>>;
  listDeploymentPackages(filter?: {
    targetId?: string;
    contractVersion?: string;
  }): Promise<StorageResult<RuntimeDeploymentPackage[]>>;
  healthCheck(): Promise<StorageResult<StorageHealthStatus>>;
}
