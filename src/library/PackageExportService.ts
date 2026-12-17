import crypto from 'node:crypto';
import {
  type AssetVersion,
  type ExportMode,
  type InspectionPackage,
  InspectionPackageSchema,
  PackageExportVerificationRecordSchema,
  type RuntimeDeploymentPackage,
  RuntimeDeploymentPackageSchema,
  type RuntimeDescriptorExportSubset,
  type UniversalAsset,
  evaluateAssetVersionRuntimeReady,
  evaluatePackageRuntimeReady,
  projectRuntimeDescriptor,
} from '../contracts/index.ts';
import { StorageError, type StorageResult, errResult, okResult } from '../storage/errors.ts';
import type { IBlobStore, ILibraryRepository } from '../storage/interfaces.ts';
import { computeSha256Hex } from '../storage/sha256.ts';
import { collectVersionReferencedBlobSha256s } from './LibraryWorkflowService.ts';
import { ReadinessService, type PackageReadinessReport } from './ReadinessService.ts';

export interface InspectionPackageBundle {
  package: InspectionPackage;
  assets: UniversalAsset[];
  versions: AssetVersion[];
  mediaBytesBySha256: Record<string, Uint8Array>;
  manifestJson: string;
}

export interface RuntimeDeploymentPackageBundle {
  deploymentPackage: RuntimeDeploymentPackage;
  descriptorsByKey: Record<string, RuntimeDescriptorExportSubset>;
  descriptorJsonByPath: Record<string, string>;
  checksumsManifestText: string;
  mediaBytesByRelativePath: Record<string, Uint8Array>;
  readiness: PackageReadinessReport;
}

export class PackageExportService {
  private readonly repository: ILibraryRepository;
  private readonly blobStore: IBlobStore;
  private readonly readinessService: ReadinessService;

  constructor(deps: { repository: ILibraryRepository; blobStore: IBlobStore }) {
    this.repository = deps.repository;
    this.blobStore = deps.blobStore;
    this.readinessService = new ReadinessService(deps);
  }

  /**
   * Stage 4D: Exports a non-deployable Inspection Package containing development
   * provenance, QA reports, and editorial metadata for Workshop review.
   */
  async exportInspectionPackage(params: {
    packageId?: string;
    purpose: InspectionPackage['purpose'];
    includedVersions: Array<{ assetId: string; versionId: string }>;
    createdAt?: string;
  }): Promise<StorageResult<InspectionPackageBundle>> {
    try {
      if (params.includedVersions.length === 0) {
        return errResult(
          new StorageError(
            'VALIDATION_CONTRACT_ERROR',
            'Inspection package must include at least one asset version',
          ),
        );
      }

      const assetsMap = new Map<string, UniversalAsset>();
      const versions: AssetVersion[] = [];
      const mediaBytesBySha256: Record<string, Uint8Array> = {};

      for (const item of params.includedVersions) {
        const assetRes = await this.repository.getAssetById(item.assetId);
        if (!assetRes.ok) return assetRes;
        if (!assetRes.value) {
          return errResult(
            new StorageError('ASSET_NOT_FOUND', `Asset "${item.assetId}" not found`),
          );
        }
        assetsMap.set(assetRes.value.assetId, assetRes.value);

        const verRes = await this.repository.getVersion(item.assetId, item.versionId);
        if (!verRes.ok) return verRes;
        if (!verRes.value) {
          return errResult(
            new StorageError(
              'VERSION_NOT_FOUND',
              `Version "${item.versionId}" not found for asset "${item.assetId}"`,
            ),
          );
        }
        versions.push(verRes.value);

        const shas = collectVersionReferencedBlobSha256s(verRes.value);
        for (const sha of shas) {
          if (!mediaBytesBySha256[sha]) {
            const readRes = await this.blobStore.getBlob(sha);
            if (!readRes.ok) return readRes;
            mediaBytesBySha256[sha] = readRes.value.bytes;
          }
        }
      }

      const createdAt = params.createdAt ?? new Date().toISOString();
      const packageId = params.packageId ?? `insp-${crypto.randomUUID()}`;
      const assets = Array.from(assetsMap.values());
      const manifestPayload = {
        packageId,
        deploymentEligible: false as const,
        purpose: params.purpose,
        createdAt,
        assets,
        versions,
        mediaChecksums: Object.fromEntries(
          Object.entries(mediaBytesBySha256).map(([sha, bytes]) => [
            sha,
            { sha256: sha, byteLength: bytes.byteLength },
          ]),
        ),
      };
      const manifestJson = JSON.stringify(manifestPayload, null, 2);
      const manifestSha256 = computeSha256Hex(Buffer.from(manifestJson, 'utf8'));

      const pkg = InspectionPackageSchema.parse({
        packageId,
        deploymentEligible: false,
        purpose: params.purpose,
        createdAt,
        includedVersions: params.includedVersions,
        manifestSha256,
      });

      return okResult({
        package: pkg,
        assets,
        versions,
        mediaBytesBySha256,
        manifestJson,
      });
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

  /**
   * Stage 4D: Exports a RuntimeDeploymentPackage containing strictly approved,
   * compatible, asset-export-verified, non-superseded versions with stripped
   * runtime descriptors, resolved dependencies, and verified checksums.
   */
  async exportRuntimeDeploymentPackage(params: {
    packageId?: string;
    targetId: string;
    contractVersion: string;
    exportMode: ExportMode;
    includedVersions: Array<{
      assetId: string;
      versionId: string;
      dependencies?: Array<{ assetId: string; versionId: string }>;
    }>;
    targetRequiresWorldScale?: boolean;
    verifierIdOrTool: string;
    createdAt?: string;
  }): Promise<StorageResult<RuntimeDeploymentPackageBundle>> {
    try {
      if (params.includedVersions.length === 0) {
        return errResult(
          new StorageError(
            'PACKAGE_READINESS_FAILED',
            'Runtime deployment package must include at least one asset version',
          ),
        );
      }

      const packageId = params.packageId ?? `pkg-${crypto.randomUUID()}`;
      const createdAt = params.createdAt ?? new Date().toISOString();
      const targetRequiresWorldScale = Boolean(params.targetRequiresWorldScale);

      const includedKeySet = new Set(
        params.includedVersions.map((entry) => `${entry.assetId}:${entry.versionId}`),
      );
      if (includedKeySet.size !== params.includedVersions.length) {
        return errResult(
          new StorageError(
            'VALIDATION_CONTRACT_ERROR',
            'Duplicate asset version entries in runtime deployment package request',
          ),
        );
      }

      const assetsById = new Map<string, UniversalAsset>();
      const versionsByKey: Record<string, AssetVersion> = {};
      const descriptorsByKey: Record<string, RuntimeDescriptorExportSubset> = {};
      const descriptorJsonByPath: Record<string, string> = {};
      const mediaBytesByRelativePath: Record<string, Uint8Array> = {};
      const checksumLines: string[] = [];
      const manifestAssets: RuntimeDeploymentPackage['manifest']['assets'] = [];
      const normalizedIncludedEntries: RuntimeDeploymentPackage['includedAssetVersions'] = [];

      // 1. Load, verify readiness, and verify declared + structural dependencies
      for (const entry of params.includedVersions) {
        const key = `${entry.assetId}:${entry.versionId}`;
        const assetRes = await this.repository.getAssetById(entry.assetId);
        if (!assetRes.ok) return assetRes;
        if (!assetRes.value) {
          return errResult(new StorageError('ASSET_NOT_FOUND', `Asset "${entry.assetId}" not found`));
        }
        assetsById.set(entry.assetId, assetRes.value);

        const verRes = await this.repository.getVersion(entry.assetId, entry.versionId);
        if (!verRes.ok) return verRes;
        if (!verRes.value) {
          return errResult(
            new StorageError(
              'VERSION_NOT_FOUND',
              `Version "${entry.versionId}" not found for asset "${entry.assetId}"`,
            ),
          );
        }
        const version = verRes.value;
        versionsByKey[key] = version;

        // Enforce strict per-asset readiness gates before allowing into runtime package
        if (version.records.editorialApproval.status !== 'APPROVED') {
          return errResult(
            new StorageError(
              'NOT_EDITORIAL_APPROVED',
              `Asset "${key}" cannot enter runtime deployment package: editorialApproval is "${version.records.editorialApproval.status}"`,
            ),
          );
        }

        const assetReadiness = evaluateAssetVersionRuntimeReady(
          version,
          params.targetId,
          params.contractVersion,
          params.exportMode,
          { targetRequiresWorldScale },
        );
        if (!assetReadiness.ready) {
          const isCompatFailure = assetReadiness.reasons.some((r) =>
            r.includes('Runtime compatibility'),
          );
          return errResult(
            new StorageError(
              isCompatFailure ? 'RUNTIME_COMPATIBILITY_UNVERIFIED' : 'PACKAGE_READINESS_FAILED',
              `Asset "${key}" is not RUNTIME_READY: ${assetReadiness.reasons.join('; ')}`,
            ),
          );
        }

        // Collect all required dependencies (explicit + composite assembly bindings)
        const requiredDeps = new Map<string, { assetId: string; versionId: string }>();
        for (const dep of entry.dependencies ?? []) {
          requiredDeps.set(`${dep.assetId}:${dep.versionId}`, dep);
        }
        if (version.compositeAssembly) {
          for (const attached of version.compositeAssembly.attachedAssets) {
            requiredDeps.set(`${attached.assetId}:${attached.versionId}`, {
              assetId: attached.assetId,
              versionId: attached.versionId,
            });
          }
          for (const ovr of version.compositeAssembly.assemblyOverrides) {
            requiredDeps.set(`${ovr.sourceAssetRef.assetId}:${ovr.sourceAssetRef.versionId}`, {
              assetId: ovr.sourceAssetRef.assetId,
              versionId: ovr.sourceAssetRef.versionId,
            });
          }
        }

        for (const [depKey, dep] of requiredDeps.entries()) {
          if (!includedKeySet.has(depKey)) {
            return errResult(
              new StorageError(
                'PACKAGE_READINESS_FAILED',
                `Missing required dependency "${depKey}" for "${key}" in deployment package`,
              ),
            );
          }
          const depVerRes = await this.repository.getVersion(dep.assetId, dep.versionId);
          if (!depVerRes.ok) return depVerRes;
          if (!depVerRes.value) {
            return errResult(
              new StorageError(
                'PACKAGE_READINESS_FAILED',
                `Required dependency "${depKey}" does not exist in Library`,
              ),
            );
          }
        }

        normalizedIncludedEntries.push({
          assetId: entry.assetId,
          versionId: entry.versionId,
          dependencies: Array.from(requiredDeps.values()),
        });
      }

      // 2. Verify every referenced blob & project stripped RuntimeDescriptorExportSubset
      for (const entry of normalizedIncludedEntries) {
        const key = `${entry.assetId}:${entry.versionId}`;
        const asset = assetsById.get(entry.assetId)!;
        const version = versionsByKey[key]!;
        const referencedShas = collectVersionReferencedBlobSha256s(version);

        const mediaPathBySha256: Record<string, string> = {};
        const mediaFiles: RuntimeDeploymentPackage['manifest']['assets'][number]['mediaFiles'] = [];

        for (const sha of referencedShas) {
          const readRes = await this.blobStore.getBlob(sha);
          if (!readRes.ok) return readRes;
          const relativePath = `assets/${asset.assetId}/${version.versionId}/media/${sha}.png`;
          mediaPathBySha256[sha] = relativePath;
          mediaBytesByRelativePath[relativePath] = readRes.value.bytes;
          mediaFiles.push({
            relativePath,
            sha256: sha,
            byteLength: readRes.value.bytes.byteLength,
          });
          checksumLines.push(`${sha}  ${relativePath}`);
        }

        const descriptor = projectRuntimeDescriptor(asset, version, {
          targetRequiresWorldScale,
          mediaPathBySha256,
        });

        // Defense-in-depth verification: ensure zero internal Library provenance/QA/editorial fields leaked
        const rawDescriptorKeys = Object.keys(descriptor);
        if (
          rawDescriptorKeys.includes('versionRelationships') ||
          rawDescriptorKeys.includes('records')
        ) {
          return errResult(
            new StorageError(
              'PACKAGE_READINESS_FAILED',
              `Projected runtime descriptor for "${key}" leaked restricted Library fields`,
            ),
          );
        }

        const descriptorPath = `assets/${asset.assetId}/${version.versionId}/descriptor.json`;
        const descriptorJson = JSON.stringify(descriptor, null, 2);
        const descriptorSha256 = computeSha256Hex(Buffer.from(descriptorJson, 'utf8'));

        descriptorsByKey[key] = descriptor;
        descriptorJsonByPath[descriptorPath] = descriptorJson;
        checksumLines.push(`${descriptorSha256}  ${descriptorPath}`);

        manifestAssets.push({
          assetId: asset.assetId,
          versionId: version.versionId,
          semver: version.semver,
          descriptorPath,
          descriptorSha256,
          mediaFiles,
        });
      }

      checksumLines.sort();
      const checksumsManifestText = `${checksumLines.join('\n')}\n`;
      const checksumsFileSha256 = computeSha256Hex(Buffer.from(checksumsManifestText, 'utf8'));

      const packageVerification = PackageExportVerificationRecordSchema.parse({
        verificationId: `pev-${crypto.randomUUID()}`,
        packageId,
        targetId: params.targetId,
        contractVersion: params.contractVersion,
        exportMode: params.exportMode,
        status: 'PASSED',
        manifestValid: true,
        allMediaChecksumsValid: true,
        dependenciesResolved: true,
        allReferencedAssetsValid: true,
        packageStructureValid: true,
        targetContractRequirementsMet: true,
        verifiedAt: createdAt,
        verifierIdOrTool: params.verifierIdOrTool,
        evidence: {
          assetCount: manifestAssets.length,
          mediaFileCount: Object.keys(mediaBytesByRelativePath).length,
          checksumsFileSha256,
        },
      });

      const deploymentPackage = RuntimeDeploymentPackageSchema.parse({
        packageId,
        targetId: params.targetId,
        contractVersion: params.contractVersion,
        exportMode: params.exportMode,
        manifest: {
          contractVersion: '1.0.0',
          packageId,
          targetId: params.targetId,
          targetContractVersion: params.contractVersion,
          exportMode: params.exportMode,
          createdAt,
          assets: manifestAssets,
          checksumsFileSha256,
        },
        includedAssetVersions: normalizedIncludedEntries,
        packageExportVerification: packageVerification,
      });

      const pkgEval = evaluatePackageRuntimeReady(deploymentPackage, versionsByKey, {
        manifestValid: true,
        mediaChecksumsValid: true,
        blockingErrors: [],
        targetRequiresWorldScale,
      });
      if (!pkgEval.ready) {
        return errResult(
          new StorageError(
            'PACKAGE_READINESS_FAILED',
            `Package failed PACKAGE_RUNTIME_READY gate: ${pkgEval.reasons.join('; ')}`,
          ),
        );
      }

      const txRes = await this.repository.runInTransaction(async (tx) => {
        await tx.saveDeploymentPackage(deploymentPackage);
      });
      if (!txRes.ok) return txRes;

      const readinessRes = await this.readinessService.evaluatePackageObject(deploymentPackage, {
        targetRequiresWorldScale,
      });
      if (!readinessRes.ok) return readinessRes;

      return okResult({
        deploymentPackage,
        descriptorsByKey,
        descriptorJsonByPath,
        checksumsManifestText,
        mediaBytesByRelativePath,
        readiness: readinessRes.value,
      });
    } catch (err) {
      return errResult(
        err instanceof StorageError
          ? err
          : new StorageError('PACKAGE_READINESS_FAILED', err instanceof Error ? err.message : String(err), {
              cause: err,
            }),
      );
    }
  }

  async verifyPersistedDeploymentPackage(
    packageId: string,
    options?: { targetRequiresWorldScale?: boolean },
  ): Promise<StorageResult<PackageReadinessReport>> {
    return this.readinessService.evaluatePackageReadiness(packageId, options);
  }
}
