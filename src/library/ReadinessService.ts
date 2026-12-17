import {
  type AssetVersion,
  type ExportMode,
  type ReadinessEvaluation,
  type RuntimeDeploymentPackage,
  type UniversalAsset,
  evaluateAssetVersionRuntimeReady,
  evaluatePackageRuntimeReady,
  makeExportTargetKey,
  makeTargetKey,
  projectRuntimeDescriptor,
} from '../contracts/index.ts';
import { StorageError, type StorageResult, errResult, okResult } from '../storage/errors.ts';
import type { IBlobStore, ILibraryRepository } from '../storage/interfaces.ts';
import { computeSha256Hex } from '../storage/sha256.ts';
import { collectVersionReferencedBlobSha256s } from './LibraryWorkflowService.ts';

export interface AssetVersionReadinessReport {
  assetId: string;
  versionId: string;
  targetId: string;
  contractVersion: string;
  exportMode: ExportMode;
  technicalValidationStatus: AssetVersion['records']['technicalValidation']['status'];
  editorialApprovalStatus: AssetVersion['records']['editorialApproval']['status'];
  runtimeCompatibilityStatus: string;
  assetExportVerificationStatus: string;
  supersededByVersionId: string | null;
  runtimeReady: boolean;
  reasons: string[];
}

export interface PackageReadinessReport {
  packageId: string;
  targetId: string;
  contractVersion: string;
  exportMode: ExportMode;
  packageExportVerificationStatus: RuntimeDeploymentPackage['packageExportVerification']['status'];
  packageRuntimeReady: boolean;
  reasons: string[];
  assetEvaluations: AssetVersionReadinessReport[];
}

export class ReadinessService {
  private readonly repository: ILibraryRepository;
  private readonly blobStore: IBlobStore;

  constructor(deps: { repository: ILibraryRepository; blobStore: IBlobStore }) {
    this.repository = deps.repository;
    this.blobStore = deps.blobStore;
  }

  evaluateVersionObject(
    version: AssetVersion,
    targetId: string,
    contractVersion: string,
    exportMode: ExportMode,
    options?: { targetRequiresWorldScale?: boolean },
  ): AssetVersionReadinessReport {
    const evaluation: ReadinessEvaluation = evaluateAssetVersionRuntimeReady(
      version,
      targetId,
      contractVersion,
      exportMode,
      options,
    );
    const targetKey = makeTargetKey(targetId, contractVersion);
    const exportKey = makeExportTargetKey(targetId, contractVersion, exportMode);

    return {
      assetId: version.assetId,
      versionId: version.versionId,
      targetId,
      contractVersion,
      exportMode,
      technicalValidationStatus: version.records.technicalValidation.status,
      editorialApprovalStatus: version.records.editorialApproval.status,
      runtimeCompatibilityStatus:
        version.records.runtimeCompatibility[targetKey]?.status ?? 'UNVERIFIED',
      assetExportVerificationStatus:
        version.records.assetExportVerifications[exportKey]?.status ?? 'UNVERIFIED',
      supersededByVersionId: version.versionRelationships.supersededByVersionId,
      runtimeReady: evaluation.ready,
      reasons: evaluation.reasons,
    };
  }

  async evaluateAssetReadiness(params: {
    assetId: string;
    versionId: string;
    targetId: string;
    contractVersion: string;
    exportMode: ExportMode;
    targetRequiresWorldScale?: boolean;
  }): Promise<StorageResult<AssetVersionReadinessReport>> {
    const verRes = await this.repository.getVersion(params.assetId, params.versionId);
    if (!verRes.ok) return verRes;
    if (!verRes.value) {
      return errResult(
        new StorageError(
          'VERSION_NOT_FOUND',
          `Version "${params.versionId}" not found for asset "${params.assetId}"`,
        ),
      );
    }
    return okResult(
      this.evaluateVersionObject(
        verRes.value,
        params.targetId,
        params.contractVersion,
        params.exportMode,
        { targetRequiresWorldScale: params.targetRequiresWorldScale },
      ),
    );
  }

  async evaluatePackageReadiness(
    packageId: string,
    options?: { targetRequiresWorldScale?: boolean },
  ): Promise<StorageResult<PackageReadinessReport>> {
    const pkgRes = await this.repository.getDeploymentPackage(packageId);
    if (!pkgRes.ok) return pkgRes;
    if (!pkgRes.value) {
      return errResult(
        new StorageError('VERSION_NOT_FOUND', `Deployment package "${packageId}" not found`),
      );
    }
    return this.evaluatePackageObject(pkgRes.value, options);
  }

  async evaluatePackageObject(
    pkg: RuntimeDeploymentPackage,
    options?: { targetRequiresWorldScale?: boolean },
  ): Promise<StorageResult<PackageReadinessReport>> {
    const assetsById: Record<string, UniversalAsset> = {};
    const versionsByKey: Record<string, AssetVersion> = {};
    const assetEvaluations: AssetVersionReadinessReport[] = [];
    const blockingErrors: string[] = [];

    let manifestValid = true;
    let mediaChecksumsValid = true;

    const includedSet = new Set<string>();
    for (const entry of pkg.includedAssetVersions) {
      const key = `${entry.assetId}:${entry.versionId}`;
      if (includedSet.has(key)) {
        manifestValid = false;
        blockingErrors.push(`Duplicate included version entry "${key}" in package`);
        continue;
      }
      includedSet.add(key);

      if (!assetsById[entry.assetId]) {
        const assetRes = await this.repository.getAssetById(entry.assetId);
        if (!assetRes.ok) return assetRes;
        if (!assetRes.value) {
          blockingErrors.push(`Included asset "${entry.assetId}" not found in Library`);
        } else {
          assetsById[entry.assetId] = assetRes.value;
        }
      }

      const verRes = await this.repository.getVersion(entry.assetId, entry.versionId);
      if (!verRes.ok) return verRes;
      if (!verRes.value) {
        blockingErrors.push(`Included version "${key}" not found in Library`);
        continue;
      }
      versionsByKey[key] = verRes.value;
      assetEvaluations.push(
        this.evaluateVersionObject(
          verRes.value,
          pkg.targetId,
          pkg.contractVersion,
          pkg.exportMode,
          options,
        ),
      );

      for (const dep of entry.dependencies) {
        const depKey = `${dep.assetId}:${dep.versionId}`;
        if (!versionsByKey[depKey]) {
          const depVerRes = await this.repository.getVersion(dep.assetId, dep.versionId);
          if (!depVerRes.ok) return depVerRes;
          if (depVerRes.value) {
            versionsByKey[depKey] = depVerRes.value;
          }
        }
      }
    }

    // Verify exact set equality between includedAssetVersions and manifest.assets (no missing, duplicate, or unexpected entries)
    const manifestSet = new Set<string>();
    for (const manifestAsset of pkg.manifest.assets) {
      const key = `${manifestAsset.assetId}:${manifestAsset.versionId}`;
      if (manifestSet.has(key)) {
        manifestValid = false;
        blockingErrors.push(`Duplicate manifest entry "${key}" in package manifest`);
        continue;
      }
      manifestSet.add(key);
      if (!includedSet.has(key)) {
        manifestValid = false;
        blockingErrors.push(`Unexpected manifest entry "${key}" not declared in includedAssetVersions`);
      }
    }
    for (const key of includedSet) {
      if (!manifestSet.has(key)) {
        manifestValid = false;
        blockingErrors.push(`Included asset "${key}" missing from package manifest`);
      }
    }

    const recomputedChecksumLines: string[] = [];
    const targetKey = makeTargetKey(pkg.targetId, pkg.contractVersion);

    for (const manifestAsset of pkg.manifest.assets) {
      const key = `${manifestAsset.assetId}:${manifestAsset.versionId}`;
      const asset = assetsById[manifestAsset.assetId];
      const ver = versionsByKey[key];
      if (!asset || !ver) {
        manifestValid = false;
        blockingErrors.push(`Manifest entry "${key}" missing corresponding Asset/AssetVersion`);
        continue;
      }

      if (manifestAsset.semver !== ver.semver) {
        manifestValid = false;
        blockingErrors.push(
          `Manifest semver mismatch for "${key}": expected "${ver.semver}", manifest has "${manifestAsset.semver}"`,
        );
      }

      // Require exact media-file set equality, canonical paths, valid SHA-256, and exact byte lengths
      const expectedBlobs = new Set(collectVersionReferencedBlobSha256s(ver));
      const seenMediaShas = new Set<string>();
      const seenMediaPaths = new Set<string>();
      const mediaPathBySha256: Record<string, string> = {};

      for (const media of manifestAsset.mediaFiles) {
        if (seenMediaShas.has(media.sha256)) {
          manifestValid = false;
          mediaChecksumsValid = false;
          blockingErrors.push(`Duplicate media entry sha256 "${media.sha256}" in "${key}"`);
          continue;
        }
        seenMediaShas.add(media.sha256);

        if (seenMediaPaths.has(media.relativePath)) {
          manifestValid = false;
          mediaChecksumsValid = false;
          blockingErrors.push(`Duplicate media relativePath "${media.relativePath}" in "${key}"`);
          continue;
        }
        seenMediaPaths.add(media.relativePath);

        if (!expectedBlobs.has(media.sha256)) {
          manifestValid = false;
          mediaChecksumsValid = false;
          blockingErrors.push(
            `Unexpected media file "${media.relativePath}" (${media.sha256}) in manifest for "${key}"`,
          );
          continue;
        }

        const expectedRelativePath = `assets/${asset.assetId}/${ver.versionId}/media/${media.sha256}.png`;
        if (media.relativePath !== expectedRelativePath) {
          manifestValid = false;
          blockingErrors.push(
            `Invalid media relativePath "${media.relativePath}" for "${key}" (expected "${expectedRelativePath}")`,
          );
        }

        const blobRead = await this.blobStore.getBlob(media.sha256);
        if (!blobRead.ok) {
          mediaChecksumsValid = false;
          blockingErrors.push(
            `Package media "${media.relativePath}" (${media.sha256}) failed blob integrity verification: ${blobRead.error.message}`,
          );
          continue;
        }

        if (blobRead.value.bytes.byteLength !== media.byteLength) {
          mediaChecksumsValid = false;
          blockingErrors.push(
            `Package media "${media.relativePath}" byteLength mismatch: manifest declares ${media.byteLength}, actual blob is ${blobRead.value.bytes.byteLength}`,
          );
        }

        mediaPathBySha256[media.sha256] = media.relativePath;
        recomputedChecksumLines.push(`${media.sha256}  ${media.relativePath}`);
      }

      for (const reqSha of expectedBlobs) {
        if (!seenMediaShas.has(reqSha)) {
          manifestValid = false;
          mediaChecksumsValid = false;
          blockingErrors.push(`Asset "${key}" missing referenced media sha256 "${reqSha}" in manifest`);
        }
      }

      const expectedDescriptorPath = `assets/${asset.assetId}/${ver.versionId}/descriptor.json`;
      if (manifestAsset.descriptorPath !== expectedDescriptorPath) {
        manifestValid = false;
        blockingErrors.push(
          `Invalid descriptorPath "${manifestAsset.descriptorPath}" for "${key}" (expected "${expectedDescriptorPath}")`,
        );
      }

      // Recompute RuntimeDescriptorExportSubset and compare descriptorSha256
      const compat = ver.records.runtimeCompatibility[targetKey];
      const requiresWorldScale =
        Boolean(options?.targetRequiresWorldScale) || Boolean(compat?.worldScaleCalibrationRequired);
      try {
        const descriptor = projectRuntimeDescriptor(asset, ver, {
          targetRequiresWorldScale: requiresWorldScale,
          mediaPathBySha256,
        });
        const descriptorJson = JSON.stringify(descriptor, null, 2);
        const recomputedDescriptorSha256 = computeSha256Hex(Buffer.from(descriptorJson, 'utf8'));
        if (manifestAsset.descriptorSha256 !== recomputedDescriptorSha256) {
          manifestValid = false;
          blockingErrors.push(
            `Descriptor SHA-256 mismatch for "${key}": expected "${recomputedDescriptorSha256}", manifest has "${manifestAsset.descriptorSha256}"`,
          );
        }
        recomputedChecksumLines.push(`${recomputedDescriptorSha256}  ${manifestAsset.descriptorPath}`);
      } catch (err) {
        manifestValid = false;
        blockingErrors.push(
          `Failed to project runtime descriptor for "${key}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // Recompute overall checksumsFileSha256 and compare against persisted manifest
    if (pkg.manifest.assets.length > 0 && manifestValid && mediaChecksumsValid) {
      recomputedChecksumLines.sort();
      const checksumsManifestText = `${recomputedChecksumLines.join('\n')}\n`;
      const recomputedChecksumsFileSha256 = computeSha256Hex(
        Buffer.from(checksumsManifestText, 'utf8'),
      );
      if (pkg.manifest.checksumsFileSha256 !== recomputedChecksumsFileSha256) {
        manifestValid = false;
        blockingErrors.push(
          `Package checksumsFileSha256 mismatch: expected "${recomputedChecksumsFileSha256}", manifest has "${pkg.manifest.checksumsFileSha256}"`,
        );
      }
    }

    const evaluation = evaluatePackageRuntimeReady(pkg, versionsByKey, {
      manifestValid,
      mediaChecksumsValid,
      blockingErrors,
      targetRequiresWorldScale: options?.targetRequiresWorldScale,
    });

    return okResult({
      packageId: pkg.packageId,
      targetId: pkg.targetId,
      contractVersion: pkg.contractVersion,
      exportMode: pkg.exportMode,
      packageExportVerificationStatus: pkg.packageExportVerification.status,
      packageRuntimeReady: evaluation.ready,
      reasons: evaluation.reasons,
      assetEvaluations,
    });
  }
}
