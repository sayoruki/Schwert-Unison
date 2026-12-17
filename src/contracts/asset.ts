import { z } from 'zod';
import { AnimationSetSchema, DirectionFrameSetSchema } from './animation.ts';
import {
  AlphaProfileSchema,
  AssetIdSchema,
  AssetKindSchema,
  DirectionSchemeSchema,
  ExportModeSchema,
  IsoTimestampSchema,
  NonEmptyIdSchema,
  PackageIdSchema,
  RuntimeTargetIdSchema,
  SemverSchema,
  Sha256HexSchema,
  VersionIdSchema,
} from './common.ts';
import { AssetMetricsSchema, WorldScaleCalibrationSchema } from './coordinates.ts';
import {
  PackageExportVerificationRecordSchema,
  type ReadinessEvaluation,
  VersionGovernanceRecordsSchema,
  evaluateAssetRuntimeReady,
} from './governance.ts';
import {
  AnatomyCoverageSchema,
  AttachmentsMetadataSchema,
  CompositeAssemblyDataSchema,
  LayerNodeSchema,
} from './layers.ts';
import { VersionRelationshipsSchema } from './provenance.ts';

/**
 * UniversalAsset, immutable AssetVersion, controlled RuntimeDescriptorExportSubset,
 * and separate RuntimeDeploymentPackage vs InspectionPackage contracts.
 */

export const BlobRoleSchema = z.enum([
  'ORIGINAL',
  'CANONICAL_ARTWORK',
  'CANONICAL_FRAME',
  'CANONICAL_SOURCE_SHEET',
  'DERIVED_LAYER',
  'EXPORT_ATLAS',
]);

export const BlobReferenceSchema = z.object({
  sha256: Sha256HexSchema,
  byteLength: z.number().int().finite().positive(),
  mimeType: z.string().trim().min(1).max(120),
  role: BlobRoleSchema,
});

export const AssetStructureSchema = z.object({
  layers: z.array(LayerNodeSchema),
  directionScheme: DirectionSchemeSchema,
  directions: z.record(z.string(), DirectionFrameSetSchema).default({}),
  animationSet: AnimationSetSchema.nullable().default(null),
});

export const AssetVersionSchema = z
  .object({
    assetId: AssetIdSchema,
    versionId: VersionIdSchema,
    semver: SemverSchema,
    alphaProfile: AlphaProfileSchema.default('binary_pixel_art'),
    versionRelationships: VersionRelationshipsSchema,
    metrics: AssetMetricsSchema,
    structure: AssetStructureSchema,
    attachments: AttachmentsMetadataSchema,
    anatomyCoverage: AnatomyCoverageSchema.optional(),
    compositeAssembly: CompositeAssemblyDataSchema.optional(),
    records: VersionGovernanceRecordsSchema,
  })
  .superRefine((version, ctx) => {
    if (version.records.editorialApproval.versionId !== version.versionId) {
      ctx.addIssue({
        code: 'custom',
        path: ['records', 'editorialApproval', 'versionId'],
        message: 'EditorialApprovalRecord.versionId must match AssetVersion.versionId',
      });
    }
    if (
      version.versionRelationships.versionClass === 'ORIGINAL' &&
      version.versionRelationships.rootOriginalVersionId !== version.versionId
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['versionRelationships', 'rootOriginalVersionId'],
        message: 'ORIGINAL version rootOriginalVersionId must equal its own versionId',
      });
    }
  });

export const UniversalAssetSchema = z.object({
  assetId: AssetIdSchema,
  slug: z.string().trim().min(1).max(128),
  assetKind: AssetKindSchema,
  logicalCategory: NonEmptyIdSchema,
  currentPreferredVersionId: VersionIdSchema.nullable().default(null),
  tags: z.array(z.string().trim().min(1).max(64)).default([]),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
});

export const AssetSummarySchema = z.object({
  assetId: AssetIdSchema,
  slug: z.string(),
  assetKind: AssetKindSchema,
  logicalCategory: NonEmptyIdSchema,
  currentPreferredVersionId: VersionIdSchema.nullable(),
  latestVersionId: VersionIdSchema.nullable(),
  tags: z.array(z.string()),
  updatedAt: IsoTimestampSchema,
});

/**
 * Controlled runtime descriptor projection.
 * Excludes Library provenance chains, editing history, reconstruction QA logs,
 * and editorial review notes.
 */
export const RuntimeDescriptorExportSubsetSchema = z.object({
  assetId: AssetIdSchema,
  versionId: VersionIdSchema,
  semver: SemverSchema,
  assetKind: AssetKindSchema,
  logicalCategory: NonEmptyIdSchema,
  directionScheme: DirectionSchemeSchema,
  worldScaleCalibration: WorldScaleCalibrationSchema,
  defaultPivot: AssetMetricsSchema.shape.defaultPivot,
  collisionFootprint: AssetMetricsSchema.shape.collisionFootprint,
  layers: z.array(
    z.object({
      layerId: NonEmptyIdSchema,
      renderSlot: NonEmptyIdSchema,
      baseZOrder: z.number().finite(),
      directionalZOverrides: z.record(z.string(), z.number().finite()),
      localOrigin: LayerNodeSchema.shape.localMetrics.shape.localOrigin,
      localGroundBaselineY: LayerNodeSchema.shape.localMetrics.shape.localGroundBaselineY,
      visibleByDefault: z.boolean(),
      removable: z.boolean(),
      swappable: z.boolean(),
      socketBinding: LayerNodeSchema.shape.dependencies.shape.socketBinding,
      mediaRef: z.object({
        blobSha256: Sha256HexSchema,
        bundleRelativePath: z.string().min(1),
      }),
    }),
  ),
  attachments: AttachmentsMetadataSchema,
  animationSet: AnimationSetSchema.nullable(),
  compositeAssembly: CompositeAssemblyDataSchema.optional(),
});

export const PackageAssetEntrySchema = z.object({
  assetId: AssetIdSchema,
  versionId: VersionIdSchema,
  semver: SemverSchema,
  descriptorPath: z.string().min(1),
  descriptorSha256: Sha256HexSchema,
  mediaFiles: z.array(
    z.object({
      relativePath: z.string().min(1),
      sha256: Sha256HexSchema,
      byteLength: z.number().int().positive(),
    }),
  ),
});

export const RuntimeAssetPackageManifestSchema = z.object({
  contractVersion: SemverSchema,
  packageId: PackageIdSchema,
  targetId: RuntimeTargetIdSchema,
  targetContractVersion: SemverSchema,
  exportMode: ExportModeSchema,
  createdAt: IsoTimestampSchema,
  assets: z.array(PackageAssetEntrySchema).min(1),
  checksumsFileSha256: Sha256HexSchema,
});

export const RuntimeDeploymentPackageSchema = z.object({
  packageId: PackageIdSchema,
  targetId: RuntimeTargetIdSchema,
  contractVersion: SemverSchema,
  exportMode: ExportModeSchema,
  manifest: RuntimeAssetPackageManifestSchema,
  includedAssetVersions: z.array(
    z.object({
      assetId: AssetIdSchema,
      versionId: VersionIdSchema,
      dependencies: z.array(
        z.object({
          assetId: AssetIdSchema,
          versionId: VersionIdSchema,
        }),
      ),
    }),
  ),
  packageExportVerification: PackageExportVerificationRecordSchema,
});

export const InspectionPackageSchema = z.object({
  packageId: PackageIdSchema,
  deploymentEligible: z.literal(false),
  purpose: z.enum(['workshop_preview', 'qa_review', 'archival_backup']),
  createdAt: IsoTimestampSchema,
  includedVersions: z.array(
    z.object({
      assetId: AssetIdSchema,
      versionId: VersionIdSchema,
    }),
  ),
  manifestSha256: Sha256HexSchema,
});

/**
 * Projects an editorially approved AssetVersion into a controlled RuntimeDescriptorExportSubset,
 * excluding Library-internal provenance, QA evidence, and editorial history.
 * Rejects missing world-scale calibration ONLY when targetRequiresWorldScale is true.
 */
export function projectRuntimeDescriptor(
  asset: Pick<z.infer<typeof UniversalAssetSchema>, 'assetId' | 'assetKind' | 'logicalCategory'>,
  version: z.infer<typeof AssetVersionSchema>,
  options: {
    targetRequiresWorldScale: boolean;
    mediaPathBySha256: Record<string, string>;
  },
): z.infer<typeof RuntimeDescriptorExportSubsetSchema> {
  if (version.records.editorialApproval.status !== 'APPROVED') {
    throw new Error(
      `ERR_NOT_EDITORIAL_APPROVED: version ${version.versionId} has editorial status "${version.records.editorialApproval.status}"`,
    );
  }
  if (
    options.targetRequiresWorldScale &&
    version.metrics.worldScaleCalibration.status !== 'CALIBRATED'
  ) {
    throw new Error(
      `ERR_WORLD_SCALE_CALIBRATION_REQUIRED: target requires calibrated pixelsPerWorldUnit for version ${version.versionId}`,
    );
  }

  return RuntimeDescriptorExportSubsetSchema.parse({
    assetId: asset.assetId,
    versionId: version.versionId,
    semver: version.semver,
    assetKind: asset.assetKind,
    logicalCategory: asset.logicalCategory,
    directionScheme: version.structure.directionScheme,
    worldScaleCalibration: version.metrics.worldScaleCalibration,
    defaultPivot: version.metrics.defaultPivot,
    collisionFootprint: version.metrics.collisionFootprint,
    layers: version.structure.layers.map((layer) => {
      const sha = layer.sourceProvenance.sourceBlobSha256;
      const relativePath = options.mediaPathBySha256[sha] ?? `media/canonical/${sha}.png`;
      return {
        layerId: layer.layerId,
        renderSlot: layer.renderSlot,
        baseZOrder: layer.baseZOrder,
        directionalZOverrides: layer.directionalZOverrides,
        localOrigin: layer.localMetrics.localOrigin,
        localGroundBaselineY: layer.localMetrics.localGroundBaselineY,
        visibleByDefault: layer.behavior.visibleByDefault,
        removable: layer.behavior.removable,
        swappable: layer.behavior.swappable,
        socketBinding: layer.dependencies.socketBinding,
        mediaRef: {
          blobSha256: sha,
          bundleRelativePath: relativePath,
        },
      };
    }),
    attachments: version.attachments,
    animationSet: version.structure.animationSet,
    compositeAssembly: version.compositeAssembly,
  });
}

/**
 * Full version-level RUNTIME_READY evaluation enforcing:
 * - Non-superseded version (superseded versions cannot retain active RUNTIME_READY)
 * - Technical validation PASSED
 * - Editorial approval APPROVED (never GRANTED automatically by technical validation)
 * - Runtime compatibility COMPATIBLE (+ world scale calibrated if required by target/compat)
 * - Asset export verification PASSED with all 5 sub-checks valid
 */
export function evaluateAssetVersionRuntimeReady(
  version: z.infer<typeof AssetVersionSchema>,
  targetId: string,
  contractVersion: string,
  exportMode: z.infer<typeof ExportModeSchema>,
  options?: { targetRequiresWorldScale?: boolean },
): ReadinessEvaluation {
  const baseEval = evaluateAssetRuntimeReady(version.records, targetId, contractVersion, exportMode);
  const reasons = [...baseEval.reasons];

  if (version.versionRelationships.supersededByVersionId !== null) {
    reasons.push(
      `Version "${version.versionId}" was superseded by "${version.versionRelationships.supersededByVersionId}"`,
    );
  }

  const targetKey = `${targetId}@${contractVersion}`;
  const compat = version.records.runtimeCompatibility[targetKey];
  const requiresWorldScale =
    Boolean(options?.targetRequiresWorldScale) || Boolean(compat?.worldScaleCalibrationRequired);
  if (requiresWorldScale && version.metrics.worldScaleCalibration.status !== 'CALIBRATED') {
    reasons.push(
      `Target "${targetKey}" requires calibrated worldScaleCalibration (current: "${version.metrics.worldScaleCalibration.status}")`,
    );
  }

  return {
    ready: reasons.length === 0,
    reasons,
  };
}

/**
 * Evaluates PACKAGE_RUNTIME_READY independently of any single asset's readiness.
 */
export function evaluatePackageRuntimeReady(
  pkg: z.infer<typeof RuntimeDeploymentPackageSchema>,
  versionsByKey: Record<string, z.infer<typeof AssetVersionSchema>>,
  verifiedManifestAndChecksums: {
    manifestValid: boolean;
    mediaChecksumsValid: boolean;
    blockingErrors: string[];
    targetRequiresWorldScale?: boolean;
  },
): ReadinessEvaluation {
  const reasons: string[] = [...verifiedManifestAndChecksums.blockingErrors];

  if (pkg.includedAssetVersions.length === 0) {
    reasons.push('Package must include at least one asset version');
  }

  const includedSet = new Set(
    pkg.includedAssetVersions.map((entry) => `${entry.assetId}:${entry.versionId}`),
  );

  for (const entry of pkg.includedAssetVersions) {
    const key = `${entry.assetId}:${entry.versionId}`;
    const version = versionsByKey[key];
    if (!version) {
      reasons.push(`Missing AssetVersion record for ${key}`);
      continue;
    }

    const assetEval = evaluateAssetVersionRuntimeReady(
      version,
      pkg.targetId,
      pkg.contractVersion,
      pkg.exportMode,
      { targetRequiresWorldScale: verifiedManifestAndChecksums.targetRequiresWorldScale },
    );
    if (!assetEval.ready) {
      reasons.push(`Asset ${key} is not RUNTIME_READY: ${assetEval.reasons.join('; ')}`);
    }

    for (const dep of entry.dependencies) {
      const depKey = `${dep.assetId}:${dep.versionId}`;
      if (!includedSet.has(depKey) && !versionsByKey[depKey]) {
        reasons.push(`Unresolved dependency ${depKey} required by ${key}`);
      }
    }
  }

  if (!verifiedManifestAndChecksums.manifestValid) {
    reasons.push('Package manifest failed verification');
  }
  if (!verifiedManifestAndChecksums.mediaChecksumsValid) {
    reasons.push('Package media checksums failed verification');
  }

  const pv = pkg.packageExportVerification;
  if (
    pv.packageId !== pkg.packageId ||
    pv.targetId !== pkg.targetId ||
    pv.contractVersion !== pkg.contractVersion ||
    pv.exportMode !== pkg.exportMode ||
    pv.status !== 'PASSED' ||
    !pv.manifestValid ||
    !pv.allMediaChecksumsValid ||
    !pv.dependenciesResolved ||
    !pv.allReferencedAssetsValid ||
    !pv.packageStructureValid ||
    !pv.targetContractRequirementsMet
  ) {
    reasons.push(`PackageExportVerificationRecord status is "${pv.status}", expected "PASSED"`);
  }

  return {
    ready: reasons.length === 0,
    reasons,
  };
}

export type BlobRole = z.infer<typeof BlobRoleSchema>;
export type BlobReference = z.infer<typeof BlobReferenceSchema>;
export type AssetVersion = z.infer<typeof AssetVersionSchema>;
export type UniversalAsset = z.infer<typeof UniversalAssetSchema>;
export type AssetSummary = z.infer<typeof AssetSummarySchema>;
export type RuntimeDescriptorExportSubset = z.infer<typeof RuntimeDescriptorExportSubsetSchema>;
export type RuntimeDeploymentPackage = z.infer<typeof RuntimeDeploymentPackageSchema>;
export type InspectionPackage = z.infer<typeof InspectionPackageSchema>;
