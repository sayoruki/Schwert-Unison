import {
  type AssetSummary,
  type AssetVersion,
  type ExportMode,
  type RuntimeCompatibilityRecord,
  type RuntimeDeploymentPackage,
  type UniversalAsset,
  type VersionGovernanceRecords,
  evaluateAssetVersionRuntimeReady,
  makeTargetKey,
} from '../contracts/index.ts';
import { StorageError, type StorageResult, errResult, okResult } from '../storage/errors.ts';
import type { AssetQueryFilter, IBlobStore, ILibraryRepository } from '../storage/interfaces.ts';
import { collectVersionReferencedBlobSha256s } from './LibraryWorkflowService.ts';
import { type AssetVersionReadinessReport, ReadinessService } from './ReadinessService.ts';

export interface LibrarySearchFilter extends AssetQueryFilter {
  runtimeCompatibleTarget?: { targetId: string; contractVersion: string };
  runtimeReadyFor?: {
    targetId: string;
    contractVersion: string;
    exportMode: ExportMode;
    targetRequiresWorldScale?: boolean;
  };
  includeSuperseded?: boolean;
}

export interface AssetDetailsBundle {
  asset: UniversalAsset;
  preferredVersion: AssetVersion | null;
  latestVersion: AssetVersion | null;
  versions: AssetVersion[];
}

export interface VersionProvenanceEntry {
  versionId: string;
  semver: string;
  versionClass: AssetVersion['versionRelationships']['versionClass'];
  derivationOperation: AssetVersion['versionRelationships']['derivationOperation'];
  rootOriginalVersionId: string;
  parentVersionId: string | null;
  restoredFromVersionId: string | null;
  supersededByVersionId: string | null;
  sourceBlobSha256: string;
  compositeSourceRefs: Array<{ assetId: string; versionId: string }>;
  assemblySourceRefs: Array<{ assetId: string; versionId: string }>;
  lineageToRoot: string[];
  missingLinks: string[];
}

export interface AssetProvenanceReport {
  assetId: string;
  slug: string;
  currentPreferredVersionId: string | null;
  versions: VersionProvenanceEntry[];
  downstreamDependents: Array<{
    referencingAssetId: string;
    referencingVersionId: string;
    referenceType: 'composite_source' | 'assembly_attachment' | 'assembly_override';
    targetVersionId: string;
  }>;
}

export interface PackageDependencyInspection {
  packageId: string;
  targetId: string;
  contractVersion: string;
  exportMode: ExportMode;
  includedCount: number;
  dependencies: Array<{
    fromAssetId: string;
    fromVersionId: string;
    dependsOnAssetId: string;
    dependsOnVersionId: string;
    includedInPackage: boolean;
    existsInLibrary: boolean;
    runtimeReady: boolean;
  }>;
  missingDependencies: string[];
  unreadyAssets: Array<{ assetId: string; versionId: string; reasons: string[] }>;
}

export interface LibraryReferenceAuditReport {
  healthy: boolean;
  checkedAssetCount: number;
  checkedVersionCount: number;
  checkedPackageCount: number;
  missingPreferredVersions: Array<{ assetId: string; missingVersionId: string }>;
  brokenProvenanceLinks: Array<{ assetId: string; versionId: string; issue: string }>;
  brokenCompositeReferences: Array<{ assetId: string; versionId: string; issue: string }>;
  missingBlobs: Array<{ assetId: string; versionId: string; sha256: string }>;
  corruptedBlobs: Array<{ assetId: string; versionId: string; sha256: string; actualSha256?: string }>;
  brokenPackageReferences: Array<{ packageId: string; issue: string }>;
}

export class LibraryQueryService {
  private readonly repository: ILibraryRepository;
  private readonly blobStore: IBlobStore;
  private readonly readinessService: ReadinessService;

  constructor(deps: { repository: ILibraryRepository; blobStore: IBlobStore }) {
    this.repository = deps.repository;
    this.blobStore = deps.blobStore;
    this.readinessService = new ReadinessService(deps);
  }

  async searchAssets(filter: LibrarySearchFilter): Promise<StorageResult<AssetSummary[]>> {
    const baseRes = await this.repository.queryAssets({
      assetId: filter.assetId,
      assetKind: filter.assetKind,
      logicalCategory: filter.logicalCategory,
      tags: filter.tags,
      slugPrefix: filter.slugPrefix,
      slugContains: filter.slugContains,
      editorialApprovedOnly: filter.editorialApprovedOnly,
      editorialStatus: filter.editorialStatus,
      technicalValidationStatus: filter.technicalValidationStatus,
      onlyWithPreferredVersion: filter.onlyWithPreferredVersion,
      limit: filter.limit,
      offset: filter.offset,
    });
    if (!baseRes.ok) return baseRes;

    if (!filter.runtimeCompatibleTarget && !filter.runtimeReadyFor) {
      return baseRes;
    }

    const matched: AssetSummary[] = [];
    for (const summary of baseRes.value) {
      const versRes = await this.repository.listVersions(summary.assetId);
      if (!versRes.ok) return versRes;

      const candidateVersions = versRes.value.filter(
        (v) => filter.includeSuperseded || v.versionRelationships.supersededByVersionId === null,
      );

      let matchesCompat = true;
      if (filter.runtimeCompatibleTarget) {
        const key = makeTargetKey(
          filter.runtimeCompatibleTarget.targetId,
          filter.runtimeCompatibleTarget.contractVersion,
        );
        matchesCompat = candidateVersions.some(
          (v) => v.records.runtimeCompatibility[key]?.status === 'COMPATIBLE',
        );
      }

      let matchesReady = true;
      if (filter.runtimeReadyFor) {
        const readyTarget = filter.runtimeReadyFor;
        matchesReady = candidateVersions.some(
          (v) =>
            evaluateAssetVersionRuntimeReady(
              v,
              readyTarget.targetId,
              readyTarget.contractVersion,
              readyTarget.exportMode,
              { targetRequiresWorldScale: readyTarget.targetRequiresWorldScale },
            ).ready,
        );
      }

      if (matchesCompat && matchesReady) {
        matched.push(summary);
      }
    }

    return okResult(matched);
  }

  async getAssetDetails(assetIdOrSlug: {
    assetId?: string;
    slug?: string;
  }): Promise<StorageResult<AssetDetailsBundle | null>> {
    let assetRes: StorageResult<UniversalAsset | null>;
    if (assetIdOrSlug.assetId) {
      assetRes = await this.repository.getAssetById(assetIdOrSlug.assetId);
    } else if (assetIdOrSlug.slug) {
      assetRes = await this.repository.getAssetBySlug(assetIdOrSlug.slug);
    } else {
      return errResult(
        new StorageError('VALIDATION_CONTRACT_ERROR', 'Provide assetId or slug to look up asset'),
      );
    }

    if (!assetRes.ok) return assetRes;
    if (!assetRes.value) return okResult(null);

    const versionsRes = await this.repository.listVersions(assetRes.value.assetId);
    if (!versionsRes.ok) return versionsRes;
    const versions = versionsRes.value;
    const preferredVersion = assetRes.value.currentPreferredVersionId
      ? versions.find((v) => v.versionId === assetRes.value!.currentPreferredVersionId) ?? null
      : null;
    const latestVersion = versions.length > 0 ? versions[versions.length - 1] : null;

    return okResult({
      asset: assetRes.value,
      preferredVersion,
      latestVersion,
      versions,
    });
  }

  async inspectAssetProvenance(assetId: string): Promise<StorageResult<AssetProvenanceReport>> {
    const detailsRes = await this.getAssetDetails({ assetId });
    if (!detailsRes.ok) return detailsRes;
    if (!detailsRes.value) {
      return errResult(new StorageError('ASSET_NOT_FOUND', `Asset "${assetId}" not found`));
    }

    const { asset, versions } = detailsRes.value;
    const byId = new Map(versions.map((v) => [v.versionId, v]));

    const entries: VersionProvenanceEntry[] = [];
    for (const v of versions) {
      const rel = v.versionRelationships;
      const missingLinks: string[] = [];

      if (!byId.has(rel.rootOriginalVersionId)) {
        missingLinks.push(`Missing rootOriginalVersionId "${rel.rootOriginalVersionId}"`);
      }
      if (rel.parentVersionId !== null && !byId.has(rel.parentVersionId)) {
        missingLinks.push(`Missing parentVersionId "${rel.parentVersionId}"`);
      }
      if (rel.restoredFromVersionId !== null && !byId.has(rel.restoredFromVersionId)) {
        missingLinks.push(`Missing restoredFromVersionId "${rel.restoredFromVersionId}"`);
      }
      if (rel.supersededByVersionId !== null && !byId.has(rel.supersededByVersionId)) {
        missingLinks.push(`Missing supersededByVersionId "${rel.supersededByVersionId}"`);
      }

      for (const ref of rel.compositeSourceRefs) {
        const refRes = await this.repository.getVersion(ref.assetId, ref.versionId);
        if (!refRes.ok || !refRes.value) {
          missingLinks.push(`Missing composite source "${ref.assetId}:${ref.versionId}"`);
        }
      }

      const assemblySourceRefs: Array<{ assetId: string; versionId: string }> = [];
      if (v.compositeAssembly) {
        for (const attached of v.compositeAssembly.attachedAssets) {
          assemblySourceRefs.push({ assetId: attached.assetId, versionId: attached.versionId });
          const refRes = await this.repository.getVersion(attached.assetId, attached.versionId);
          if (!refRes.ok || !refRes.value) {
            missingLinks.push(`Missing attached asset "${attached.assetId}:${attached.versionId}"`);
          }
        }
        for (const ovr of v.compositeAssembly.assemblyOverrides) {
          assemblySourceRefs.push(ovr.sourceAssetRef);
          const refRes = await this.repository.getVersion(
            ovr.sourceAssetRef.assetId,
            ovr.sourceAssetRef.versionId,
          );
          if (!refRes.ok || !refRes.value) {
            missingLinks.push(
              `Missing override source "${ovr.sourceAssetRef.assetId}:${ovr.sourceAssetRef.versionId}"`,
            );
          }
        }
      }

      // Build ancestor chain back to root safely (guarded against cycles)
      const lineageToRoot: string[] = [v.versionId];
      const seen = new Set<string>([v.versionId]);
      let cursor = rel.parentVersionId;
      while (cursor && !seen.has(cursor)) {
        lineageToRoot.push(cursor);
        seen.add(cursor);
        const parent = byId.get(cursor);
        cursor = parent ? parent.versionRelationships.parentVersionId : null;
      }

      entries.push({
        versionId: v.versionId,
        semver: v.semver,
        versionClass: rel.versionClass,
        derivationOperation: rel.derivationOperation,
        rootOriginalVersionId: rel.rootOriginalVersionId,
        parentVersionId: rel.parentVersionId,
        restoredFromVersionId: rel.restoredFromVersionId,
        supersededByVersionId: rel.supersededByVersionId,
        sourceBlobSha256: rel.sourceBlobSha256,
        compositeSourceRefs: rel.compositeSourceRefs,
        assemblySourceRefs,
        lineageToRoot,
        missingLinks,
      });
    }

    // Scan all assets in Library for downstream dependents referencing this assetId
    const allAssetsRes = await this.repository.queryAssets({ limit: 1000 });
    if (!allAssetsRes.ok) return allAssetsRes;

    const downstreamDependents: AssetProvenanceReport['downstreamDependents'] = [];
    for (const other of allAssetsRes.value) {
      const otherVersRes = await this.repository.listVersions(other.assetId);
      if (!otherVersRes.ok) return otherVersRes;
      for (const ov of otherVersRes.value) {
        for (const ref of ov.versionRelationships.compositeSourceRefs) {
          if (ref.assetId === assetId) {
            downstreamDependents.push({
              referencingAssetId: other.assetId,
              referencingVersionId: ov.versionId,
              referenceType: 'composite_source',
              targetVersionId: ref.versionId,
            });
          }
        }
        if (ov.compositeAssembly) {
          for (const attached of ov.compositeAssembly.attachedAssets) {
            if (attached.assetId === assetId) {
              downstreamDependents.push({
                referencingAssetId: other.assetId,
                referencingVersionId: ov.versionId,
                referenceType: 'assembly_attachment',
                targetVersionId: attached.versionId,
              });
            }
          }
          for (const ovr of ov.compositeAssembly.assemblyOverrides) {
            if (ovr.sourceAssetRef.assetId === assetId) {
              downstreamDependents.push({
                referencingAssetId: other.assetId,
                referencingVersionId: ov.versionId,
                referenceType: 'assembly_override',
                targetVersionId: ovr.sourceAssetRef.versionId,
              });
            }
          }
        }
      }
    }

    return okResult({
      assetId: asset.assetId,
      slug: asset.slug,
      currentPreferredVersionId: asset.currentPreferredVersionId,
      versions: entries,
      downstreamDependents,
    });
  }

  async inspectVersionGovernance(
    assetId: string,
    versionId: string,
    target?: { targetId: string; contractVersion: string; exportMode: ExportMode; targetRequiresWorldScale?: boolean },
  ): Promise<
    StorageResult<{
      records: VersionGovernanceRecords;
      readiness: AssetVersionReadinessReport | null;
    }>
  > {
    const verRes = await this.repository.getVersion(assetId, versionId);
    if (!verRes.ok) return verRes;
    if (!verRes.value) {
      return errResult(
        new StorageError('VERSION_NOT_FOUND', `Version "${versionId}" not found for asset "${assetId}"`),
      );
    }

    const readiness = target
      ? this.readinessService.evaluateVersionObject(
          verRes.value,
          target.targetId,
          target.contractVersion,
          target.exportMode,
          { targetRequiresWorldScale: target.targetRequiresWorldScale },
        )
      : null;

    return okResult({
      records: verRes.value.records,
      readiness,
    });
  }

  async inspectRuntimeCompatibility(
    assetId: string,
    versionId: string,
  ): Promise<StorageResult<RuntimeCompatibilityRecord[]>> {
    const verRes = await this.repository.getVersion(assetId, versionId);
    if (!verRes.ok) return verRes;
    if (!verRes.value) {
      return errResult(
        new StorageError('VERSION_NOT_FOUND', `Version "${versionId}" not found for asset "${assetId}"`),
      );
    }
    return okResult(Object.values(verRes.value.records.runtimeCompatibility));
  }

  async inspectPackageDependencies(
    packageId: string,
    options?: { targetRequiresWorldScale?: boolean },
  ): Promise<StorageResult<PackageDependencyInspection>> {
    const pkgRes = await this.repository.getDeploymentPackage(packageId);
    if (!pkgRes.ok) return pkgRes;
    if (!pkgRes.value) {
      return errResult(
        new StorageError('VERSION_NOT_FOUND', `Deployment package "${packageId}" not found`),
      );
    }

    const pkg = pkgRes.value;
    const includedSet = new Set(
      pkg.includedAssetVersions.map((entry) => `${entry.assetId}:${entry.versionId}`),
    );
    const dependencies: PackageDependencyInspection['dependencies'] = [];
    const missingDependencies: string[] = [];
    const unreadyAssets: PackageDependencyInspection['unreadyAssets'] = [];

    for (const entry of pkg.includedAssetVersions) {
      const verRes = await this.repository.getVersion(entry.assetId, entry.versionId);
      if (!verRes.ok) return verRes;

      if (!verRes.value) {
        unreadyAssets.push({
          assetId: entry.assetId,
          versionId: entry.versionId,
          reasons: ['Included version missing from repository'],
        });
      } else {
        const evalRes = evaluateAssetVersionRuntimeReady(
          verRes.value,
          pkg.targetId,
          pkg.contractVersion,
          pkg.exportMode,
          { targetRequiresWorldScale: options?.targetRequiresWorldScale },
        );
        if (!evalRes.ready) {
          unreadyAssets.push({
            assetId: entry.assetId,
            versionId: entry.versionId,
            reasons: evalRes.reasons,
          });
        }
      }

      for (const dep of entry.dependencies) {
        const depKey = `${dep.assetId}:${dep.versionId}`;
        const includedInPackage = includedSet.has(depKey);
        const depVerRes = await this.repository.getVersion(dep.assetId, dep.versionId);
        if (!depVerRes.ok) return depVerRes;

        const existsInLibrary = Boolean(depVerRes.value);
        const runtimeReady = depVerRes.value
          ? evaluateAssetVersionRuntimeReady(
              depVerRes.value,
              pkg.targetId,
              pkg.contractVersion,
              pkg.exportMode,
              { targetRequiresWorldScale: options?.targetRequiresWorldScale },
            ).ready
          : false;

        if (!includedInPackage || !existsInLibrary) {
          missingDependencies.push(`${entry.assetId}:${entry.versionId} -> ${depKey}`);
        }

        dependencies.push({
          fromAssetId: entry.assetId,
          fromVersionId: entry.versionId,
          dependsOnAssetId: dep.assetId,
          dependsOnVersionId: dep.versionId,
          includedInPackage,
          existsInLibrary,
          runtimeReady,
        });
      }
    }

    return okResult({
      packageId: pkg.packageId,
      targetId: pkg.targetId,
      contractVersion: pkg.contractVersion,
      exportMode: pkg.exportMode,
      includedCount: pkg.includedAssetVersions.length,
      dependencies,
      missingDependencies,
      unreadyAssets,
    });
  }

  async auditLibraryReferences(): Promise<StorageResult<LibraryReferenceAuditReport>> {
    const allAssetsRes = await this.repository.queryAssets({ limit: 1000 });
    if (!allAssetsRes.ok) return allAssetsRes;

    const missingPreferredVersions: LibraryReferenceAuditReport['missingPreferredVersions'] = [];
    const brokenProvenanceLinks: LibraryReferenceAuditReport['brokenProvenanceLinks'] = [];
    const brokenCompositeReferences: LibraryReferenceAuditReport['brokenCompositeReferences'] = [];
    const missingBlobs: LibraryReferenceAuditReport['missingBlobs'] = [];
    const corruptedBlobs: LibraryReferenceAuditReport['corruptedBlobs'] = [];
    const brokenPackageReferences: LibraryReferenceAuditReport['brokenPackageReferences'] = [];

    let checkedVersionCount = 0;

    for (const summary of allAssetsRes.value) {
      const versRes = await this.repository.listVersions(summary.assetId);
      if (!versRes.ok) return versRes;

      const versionMap = new Map(versRes.value.map((v) => [v.versionId, v]));
      if (
        summary.currentPreferredVersionId &&
        !versionMap.has(summary.currentPreferredVersionId)
      ) {
        missingPreferredVersions.push({
          assetId: summary.assetId,
          missingVersionId: summary.currentPreferredVersionId,
        });
      }

      for (const v of versRes.value) {
        checkedVersionCount += 1;
        const rel = v.versionRelationships;

        if (!versionMap.has(rel.rootOriginalVersionId)) {
          brokenProvenanceLinks.push({
            assetId: v.assetId,
            versionId: v.versionId,
            issue: `Missing rootOriginalVersionId "${rel.rootOriginalVersionId}"`,
          });
        }
        if (rel.parentVersionId !== null && !versionMap.has(rel.parentVersionId)) {
          brokenProvenanceLinks.push({
            assetId: v.assetId,
            versionId: v.versionId,
            issue: `Missing parentVersionId "${rel.parentVersionId}"`,
          });
        }
        if (rel.restoredFromVersionId !== null && !versionMap.has(rel.restoredFromVersionId)) {
          brokenProvenanceLinks.push({
            assetId: v.assetId,
            versionId: v.versionId,
            issue: `Missing restoredFromVersionId "${rel.restoredFromVersionId}"`,
          });
        }
        if (rel.supersededByVersionId !== null && !versionMap.has(rel.supersededByVersionId)) {
          brokenProvenanceLinks.push({
            assetId: v.assetId,
            versionId: v.versionId,
            issue: `Missing supersededByVersionId "${rel.supersededByVersionId}"`,
          });
        }

        for (const ref of rel.compositeSourceRefs) {
          const refVer = await this.repository.getVersion(ref.assetId, ref.versionId);
          if (!refVer.ok || !refVer.value) {
            brokenCompositeReferences.push({
              assetId: v.assetId,
              versionId: v.versionId,
              issue: `Missing compositeSourceRef "${ref.assetId}:${ref.versionId}"`,
            });
          }
        }
        if (v.compositeAssembly) {
          for (const att of v.compositeAssembly.attachedAssets) {
            const refVer = await this.repository.getVersion(att.assetId, att.versionId);
            if (!refVer.ok || !refVer.value) {
              brokenCompositeReferences.push({
                assetId: v.assetId,
                versionId: v.versionId,
                issue: `Missing composite attached asset "${att.assetId}:${att.versionId}"`,
              });
            }
          }
          for (const ovr of v.compositeAssembly.assemblyOverrides) {
            const refVer = await this.repository.getVersion(
              ovr.sourceAssetRef.assetId,
              ovr.sourceAssetRef.versionId,
            );
            if (!refVer.ok || !refVer.value) {
              brokenCompositeReferences.push({
                assetId: v.assetId,
                versionId: v.versionId,
                issue: `Missing assembly override source "${ovr.sourceAssetRef.assetId}:${ovr.sourceAssetRef.versionId}"`,
              });
            }
          }
        }

        for (const sha of collectVersionReferencedBlobSha256s(v)) {
          const integrity = await this.blobStore.verifyBlobIntegrity(sha);
          if (!integrity.ok) {
            missingBlobs.push({ assetId: v.assetId, versionId: v.versionId, sha256: sha });
          } else if (!integrity.value.exists) {
            missingBlobs.push({ assetId: v.assetId, versionId: v.versionId, sha256: sha });
          } else if (!integrity.value.valid) {
            corruptedBlobs.push({
              assetId: v.assetId,
              versionId: v.versionId,
              sha256: sha,
              actualSha256: integrity.value.actualSha256,
            });
          }
        }
      }
    }

    const pkgsRes = await this.repository.listDeploymentPackages();
    if (!pkgsRes.ok) return pkgsRes;

    for (const pkg of pkgsRes.value) {
      const readinessRes = await this.readinessService.evaluatePackageObject(pkg);
      if (!readinessRes.ok) {
        brokenPackageReferences.push({
          packageId: pkg.packageId,
          issue: readinessRes.error.message,
        });
      } else if (!readinessRes.value.packageRuntimeReady) {
        brokenPackageReferences.push({
          packageId: pkg.packageId,
          issue: readinessRes.value.reasons.join('; '),
        });
      }
    }

    const healthy =
      missingPreferredVersions.length === 0 &&
      brokenProvenanceLinks.length === 0 &&
      brokenCompositeReferences.length === 0 &&
      missingBlobs.length === 0 &&
      corruptedBlobs.length === 0 &&
      brokenPackageReferences.length === 0;

    return okResult({
      healthy,
      checkedAssetCount: allAssetsRes.value.length,
      checkedVersionCount,
      checkedPackageCount: pkgsRes.value.length,
      missingPreferredVersions,
      brokenProvenanceLinks,
      brokenCompositeReferences,
      missingBlobs,
      corruptedBlobs,
      brokenPackageReferences,
    });
  }
}
