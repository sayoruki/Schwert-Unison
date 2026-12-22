import crypto from 'node:crypto';
import {
  type AlphaProfile,
  type AssetKind,
  type AssetVersion,
  AssetVersionSchema,
  type ExportMode,
  type UniversalAsset,
  UniversalAssetSchema,
  projectRuntimeDescriptor,
} from '../contracts/index.ts';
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
  makeExportTargetKey,
  makeTargetKey,
} from '../contracts/governance.ts';
import type { BlobUploadPayload } from '../storage/consistency/LibraryCoordinator.ts';
import { StorageError, type StorageResult, errResult, okResult } from '../storage/errors.ts';
import type { BlobPutResult, IBlobStore, ILibraryRepository } from '../storage/interfaces.ts';
import { computeSha256Hex, hasPngSignature, parsePngDimensions } from '../storage/sha256.ts';
import type { SqliteLibraryRepository } from '../storage/sqlite/SqliteLibraryRepository.ts';

function bumpPatchSemver(semver: string): string {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z-.]+)?$/.exec(semver);
  if (!match) {
    return '0.1.1';
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]) + 1;
  return `${major}.${minor}.${patch}`;
}

export function collectVersionReferencedBlobSha256s(version: AssetVersion): string[] {
  const shas = new Set<string>();
  shas.add(version.versionRelationships.sourceBlobSha256);

  for (const layer of version.structure.layers) {
    shas.add(layer.sourceProvenance.sourceBlobSha256);
  }
  for (const dir of Object.values(version.structure.directions)) {
    for (const frame of dir.frames) {
      shas.add(frame.sourceBlobSha256);
    }
  }
  if (version.structure.animationSet) {
    for (const clip of Object.values(version.structure.animationSet.clips)) {
      for (const seq of Object.values(clip.directionalSequences)) {
        for (const frame of seq.frames) {
          shas.add(frame.source.sourceBlobSha256);
        }
      }
    }
  }
  return Array.from(shas).sort();
}

export class LibraryWorkflowService {
  private readonly repository: ILibraryRepository;
  private readonly blobStore: IBlobStore;

  constructor(deps: { repository: ILibraryRepository; blobStore: IBlobStore }) {
    this.repository = deps.repository;
    this.blobStore = deps.blobStore;
  }

  async createAssetWithBlobs(params: {
    asset: UniversalAsset;
    initialVersion: AssetVersion;
    blobs: BlobUploadPayload[];
  }): Promise<StorageResult<{ asset: UniversalAsset; version: AssetVersion; storedBlobs: BlobPutResult[] }>> {
    try {
      const asset = UniversalAssetSchema.parse(params.asset);
      const version = AssetVersionSchema.parse(params.initialVersion);

      if (asset.assetId !== version.assetId) {
        return errResult(
          new StorageError(
            'VALIDATION_CONTRACT_ERROR',
            'UniversalAsset.assetId must match initial AssetVersion.assetId',
          ),
        );
      }

      if (version.versionRelationships.versionClass !== 'ORIGINAL') {
        return errResult(
          new StorageError(
            'VALIDATION_CONTRACT_ERROR',
            `Initial version "${version.versionId}" must have versionClass "ORIGINAL"`,
          ),
        );
      }

      const storedBlobs = await this.stageBlobs(params.blobs);
      if (!storedBlobs.ok) {
        return storedBlobs;
      }

      const missingBlob = await this.findMissingVersionBlob(version);
      if (missingBlob) {
        return errResult(
          new StorageError(
            'BLOB_NOT_FOUND',
            `Initial version references missing blob "${missingBlob}" in blob store`,
          ),
        );
      }

      const txRes = await this.repository.runInTransaction(async (tx) => {
        await tx.createAsset(asset, version);
      });
      if (!txRes.ok) {
        return txRes;
      }

      this.registerBlobRefsIfSqlite(storedBlobs.value);
      return okResult({ asset, version, storedBlobs: storedBlobs.value });
    } catch (err) {
      return errResult(this.toStorageError(err, 'VALIDATION_CONTRACT_ERROR'));
    }
  }

  async updateAssetMetadata(
    assetId: string,
    updates: {
      slug?: string;
      assetKind?: AssetKind;
      logicalCategory?: string;
      tags?: string[];
      updatedAt?: string;
    },
  ): Promise<StorageResult<UniversalAsset>> {
    const updatedAt = updates.updatedAt ?? new Date().toISOString();
    const txRes = await this.repository.runInTransaction(async (tx) => {
      await tx.updateAssetMetadata(assetId, {
        slug: updates.slug,
        assetKind: updates.assetKind,
        logicalCategory: updates.logicalCategory,
        tags: updates.tags,
        updatedAt,
      });
    });
    if (!txRes.ok) {
      return txRes;
    }

    const loaded = await this.repository.getAssetById(assetId);
    if (!loaded.ok) {
      return loaded;
    }
    if (!loaded.value) {
      return errResult(new StorageError('ASSET_NOT_FOUND', `Asset "${assetId}" not found after update`));
    }
    return okResult(loaded.value);
  }

  async appendAssetVersion(params: {
    assetId: string;
    version: AssetVersion;
    blobs?: BlobUploadPayload[];
    setAsPreferred?: boolean;
    supersedePreviousVersionId?: string | null;
  }): Promise<StorageResult<{ version: AssetVersion; storedBlobs: BlobPutResult[] }>> {
    try {
      const version = AssetVersionSchema.parse(params.version);
      if (version.assetId !== params.assetId) {
        return errResult(
          new StorageError(
            'VALIDATION_CONTRACT_ERROR',
            `Version assetId "${version.assetId}" does not match target "${params.assetId}"`,
          ),
        );
      }

      const existingAssetRes = await this.repository.getAssetById(params.assetId);
      if (!existingAssetRes.ok) return existingAssetRes;
      if (!existingAssetRes.value) {
        return errResult(new StorageError('ASSET_NOT_FOUND', `Asset "${params.assetId}" not found`));
      }

      const historyRes = await this.repository.listVersions(params.assetId);
      if (!historyRes.ok) return historyRes;
      const history = historyRes.value;
      const versionIds = new Set(history.map((v) => v.versionId));

      if (versionIds.has(version.versionId)) {
        return errResult(
          new StorageError(
            'IMMUTABLE_VERSION_CONFLICT',
            `Immutable version "${version.versionId}" already exists for asset "${params.assetId}"`,
          ),
        );
      }

      if (version.versionRelationships.versionClass === 'ORIGINAL') {
        return errResult(
          new StorageError(
            'VALIDATION_CONTRACT_ERROR',
            'Subsequent versions appended to an existing asset cannot use versionClass "ORIGINAL"',
          ),
        );
      }

      const originalVersions = history.filter(
        (v) => v.versionRelationships.versionClass === 'ORIGINAL',
      );
      if (
        originalVersions.length > 0 &&
        originalVersions[0].versionId !== version.versionRelationships.rootOriginalVersionId
      ) {
        return errResult(
          new StorageError(
            'VALIDATION_CONTRACT_ERROR',
            `rootOriginalVersionId "${version.versionRelationships.rootOriginalVersionId}" must match existing root "${originalVersions[0].versionId}"`,
          ),
        );
      }

      const rel = version.versionRelationships;
      if (rel.parentVersionId !== null && !versionIds.has(rel.parentVersionId)) {
        return errResult(
          new StorageError(
            'VALIDATION_CONTRACT_ERROR',
            `parentVersionId "${rel.parentVersionId}" does not exist on asset "${params.assetId}"`,
          ),
        );
      }
      if (rel.restoredFromVersionId !== null && !versionIds.has(rel.restoredFromVersionId)) {
        return errResult(
          new StorageError(
            'VALIDATION_CONTRACT_ERROR',
            `restoredFromVersionId "${rel.restoredFromVersionId}" does not exist on asset "${params.assetId}"`,
          ),
        );
      }
      for (const sourceRef of rel.compositeSourceRefs) {
        const refRes = await this.repository.getVersion(sourceRef.assetId, sourceRef.versionId);
        if (!refRes.ok) return refRes;
        if (!refRes.value) {
          return errResult(
            new StorageError(
              'VALIDATION_CONTRACT_ERROR',
              `Composite source reference "${sourceRef.assetId}:${sourceRef.versionId}" does not exist`,
            ),
          );
        }
      }
      if (version.compositeAssembly) {
        for (const attached of version.compositeAssembly.attachedAssets) {
          const refRes = await this.repository.getVersion(attached.assetId, attached.versionId);
          if (!refRes.ok) return refRes;
          if (!refRes.value) {
            return errResult(
              new StorageError(
                'VALIDATION_CONTRACT_ERROR',
                `Composite attached asset "${attached.assetId}:${attached.versionId}" does not exist`,
              ),
            );
          }
        }
      }

      if (params.supersedePreviousVersionId) {
        if (params.supersedePreviousVersionId === version.versionId) {
          return errResult(
            new StorageError('VALIDATION_CONTRACT_ERROR', 'A version cannot supersede itself'),
          );
        }
        const targetVersion = history.find(
          (v) => v.versionId === params.supersedePreviousVersionId,
        );
        if (!targetVersion) {
          return errResult(
            new StorageError(
              'VERSION_NOT_FOUND',
              `Cannot supersede missing version "${params.supersedePreviousVersionId}"`,
            ),
          );
        }
        if (targetVersion.versionRelationships.supersededByVersionId !== null) {
          return errResult(
            new StorageError(
              'VERSION_ALREADY_SUPERSEDED',
              `Version "${params.supersedePreviousVersionId}" of asset "${params.assetId}" is already superseded by "${targetVersion.versionRelationships.supersededByVersionId}" and cannot be superseded by "${version.versionId}"`,
              {
                details: {
                  assetId: params.assetId,
                  olderVersionId: params.supersedePreviousVersionId,
                  existingSupersededByVersionId:
                    targetVersion.versionRelationships.supersededByVersionId,
                  requestedSupersededByVersionId: version.versionId,
                },
              },
            ),
          );
        }
      }

      const storedBlobs = await this.stageBlobs(params.blobs ?? []);
      if (!storedBlobs.ok) return storedBlobs;

      const missingBlob = await this.findMissingVersionBlob(version);
      if (missingBlob) {
        return errResult(
          new StorageError(
            'BLOB_NOT_FOUND',
            `Appended version references missing blob "${missingBlob}" in blob store`,
          ),
        );
      }

      const txRes = await this.repository.runInTransaction(async (tx) => {
        await tx.appendImmutableVersion(params.assetId, version);
        if (params.supersedePreviousVersionId) {
          await tx.markSuperseded(
            params.assetId,
            params.supersedePreviousVersionId,
            version.versionId,
          );
        }
        if (params.setAsPreferred) {
          await tx.setCurrentPreferredVersion(
            params.assetId,
            version.versionId,
            version.versionRelationships.createdAt,
          );
        }
      });
      if (!txRes.ok) return txRes;

      this.registerBlobRefsIfSqlite(storedBlobs.value);
      return okResult({ version, storedBlobs: storedBlobs.value });
    } catch (err) {
      return errResult(this.toStorageError(err, 'VALIDATION_CONTRACT_ERROR'));
    }
  }

  async createOriginalPngAsset(params: {
    slug: string;
    assetKind: AssetKind;
    logicalCategory: string;
    pngBytes: Uint8Array;
    alphaProfile?: AlphaProfile;
    authorId?: string;
    sourceFileOriginalName?: string;
    tags?: string[];
    assetId?: string;
    versionId?: string;
    semver?: string;
    createdAt?: string;
    notes?: string;
    originalityAttestation?: boolean;
    compositeSourceRefs?: Array<{ assetId: string; versionId: string }>;
  }): Promise<StorageResult<{ asset: UniversalAsset; version: AssetVersion; storedBlobs: BlobPutResult[] }>> {
    const dims = parsePngDimensions(params.pngBytes);
    if (!hasPngSignature(params.pngBytes) || !dims) {
      return errResult(
        new StorageError(
          'VALIDATION_CONTRACT_ERROR',
          'PNG payload must carry a valid PNG file signature and IHDR dimensions',
        ),
      );
    }

    const sourceRefs = params.compositeSourceRefs ?? [];
    for (const ref of sourceRefs) {
      const refRes = await this.repository.getVersion(ref.assetId, ref.versionId);
      if (!refRes.ok) return refRes;
      if (!refRes.value) {
        return errResult(
          new StorageError(
            'VERSION_NOT_FOUND',
            `Referenced source asset version "${ref.assetId}:${ref.versionId}" does not exist`,
          ),
        );
      }
    }

    const createdAt = params.createdAt ?? new Date().toISOString();
    const assetId = params.assetId ?? `asset-${crypto.randomUUID()}`;
    const versionId = params.versionId ?? `ver-${crypto.randomUUID()}`;
    const authorId = params.authorId?.trim() || 'studio-artist';
    const sha256 = computeSha256Hex(params.pngBytes);
    const alphaProfile: AlphaProfile = params.alphaProfile ?? 'binary_pixel_art';
    const originalFileName =
      params.sourceFileOriginalName?.trim() || `${params.slug.trim() || 'artwork'}.png`;

    const asset: UniversalAsset = {
      assetId,
      slug: params.slug,
      assetKind: params.assetKind,
      logicalCategory: params.logicalCategory,
      currentPreferredVersionId: versionId,
      tags: params.tags ?? [],
      createdAt,
      updatedAt: createdAt,
    };

    const initialVersion: AssetVersion = {
      assetId,
      versionId,
      semver: params.semver ?? '0.1.0',
      alphaProfile,
      versionRelationships: {
        versionClass: 'ORIGINAL',
        derivationOperation: 'upload',
        rootOriginalVersionId: versionId,
        parentVersionId: null,
        restoredFromVersionId: null,
        supersededByVersionId: null,
        compositeSourceRefs: sourceRefs,
        sourceFileOriginalName: originalFileName,
        sourceBlobSha256: sha256,
        authorId,
        createdAt,
        originalityAttestation: params.originalityAttestation ?? true,
        notes: params.notes,
      },
      metrics: {
        originalSourceDimensions: dims,
        logicalPixelGridDimensions: dims,
        gridScaleOrTransform: {
          scaleX: 1,
          scaleY: 1,
          offsetX: 0,
          offsetY: 0,
          samplingMethod: 'exact_1_to_1',
          verifiedBy: authorId,
        },
        normalizationStatus: 'VERIFIED_LOGICAL_GRID',
        worldScaleCalibration: {
          status: 'UNVERIFIED',
          pixelsPerWorldUnit: null,
        },
        defaultPivot: {
          x: Math.floor(dims.width / 2),
          y: dims.height - 1,
        },
        collisionFootprint: null,
      },
      structure: {
        layers: [
          {
            layerId: 'layer-base',
            name: 'Base Canvas',
            logicalCategory: params.logicalCategory,
            subPartRole: null,
            renderSlot: 'base',
            baseZOrder: 0,
            directionalZOverrides: {},
            localMetrics: {
              originalSourceDimensions: dims,
              logicalPixelGridDimensions: dims,
              gridScaleOrTransform: {
                scaleX: 1,
                scaleY: 1,
                offsetX: 0,
                offsetY: 0,
                samplingMethod: 'exact_1_to_1',
                verifiedBy: authorId,
              },
              normalizationStatus: 'VERIFIED_LOGICAL_GRID',
              worldScaleCalibration: {
                status: 'UNVERIFIED',
                pixelsPerWorldUnit: null,
              },
              localOrigin: { x: 0, y: 0 },
              localGroundBaselineY: dims.height - 1,
            },
            behavior: {
              visibleByDefault: true,
              removable: false,
              swappable: false,
              recolorIsolated: false,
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
              rootOriginalVersionId: versionId,
              parentVersionId: null,
              derivationOperation: 'upload',
              sourceBlobSha256: sha256,
              restoredFromVersionId: null,
            },
          },
        ],
        directionScheme: 'none',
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
          status: 'PENDING',
          assetTechnicalReport: null,
          animationQAReport: null,
          validatorVersion: 'pixel-editor-1.0.0',
          validatedAt: null,
          evidence: {},
        },
        editorialApproval: {
          status: 'PENDING',
          versionId,
          reviewerId: null,
          decidedAt: null,
          policyVersion: null,
          decisionHistory: [],
        },
        runtimeCompatibility: {},
        assetExportVerifications: {},
      },
    };

    return this.createAssetWithBlobs({
      asset,
      initialVersion,
      blobs: [
        {
          bytes: params.pngBytes,
          mimeType: 'image/png',
          role: 'ORIGINAL',
        },
      ],
    });
  }

  async savePixelEditVersion(params: {
    assetId: string;
    parentVersionId: string;
    pngBytes: Uint8Array;
    alphaProfile?: AlphaProfile;
    authorId?: string;
    semver?: string;
    versionClass?: 'WORKING_COPY' | 'CANDIDATE' | 'SNAPSHOT';
    sourceFileOriginalName?: string;
    notes?: string;
    setAsPreferred?: boolean;
    supersedePreviousVersionId?: string | null;
    versionId?: string;
    createdAt?: string;
  }): Promise<StorageResult<{ asset: UniversalAsset; version: AssetVersion; storedBlobs: BlobPutResult[] }>> {
    const dims = parsePngDimensions(params.pngBytes);
    if (!hasPngSignature(params.pngBytes) || !dims) {
      return errResult(
        new StorageError(
          'VALIDATION_CONTRACT_ERROR',
          'Edited PNG payload must carry a valid PNG file signature and IHDR dimensions',
        ),
      );
    }

    const assetRes = await this.repository.getAssetById(params.assetId);
    if (!assetRes.ok) return assetRes;
    if (!assetRes.value) {
      return errResult(new StorageError('ASSET_NOT_FOUND', `Asset "${params.assetId}" not found`));
    }

    const parentRes = await this.repository.getVersion(params.assetId, params.parentVersionId);
    if (!parentRes.ok) return parentRes;
    if (!parentRes.value) {
      return errResult(
        new StorageError(
          'VERSION_NOT_FOUND',
          `Parent version "${params.parentVersionId}" not found for asset "${params.assetId}"`,
        ),
      );
    }

    const parent = parentRes.value;
    const createdAt = params.createdAt ?? new Date().toISOString();
    const newVersionId = params.versionId ?? `ver-${crypto.randomUUID()}`;
    const authorId = params.authorId?.trim() || 'studio-artist';
    const sha256 = computeSha256Hex(params.pngBytes);
    const nextSemver = params.semver ?? bumpPatchSemver(parent.semver);
    const nextAlphaProfile = params.alphaProfile ?? parent.alphaProfile;
    const sameDimensions =
      parent.metrics.originalSourceDimensions.width === dims.width &&
      parent.metrics.originalSourceDimensions.height === dims.height;

    const updatedLayers =
      parent.structure.layers.length > 0
        ? parent.structure.layers.map((layer, index) =>
            index === 0
              ? {
                  ...layer,
                  localMetrics: {
                    ...layer.localMetrics,
                    originalSourceDimensions: dims,
                    logicalPixelGridDimensions: dims,
                    gridScaleOrTransform: {
                      scaleX: 1,
                      scaleY: 1,
                      offsetX: 0,
                      offsetY: 0,
                      samplingMethod: 'exact_1_to_1' as const,
                      verifiedBy: authorId,
                    },
                    normalizationStatus: 'VERIFIED_LOGICAL_GRID' as const,
                  },
                  sourceProvenance: {
                    rootOriginalVersionId: parent.versionRelationships.rootOriginalVersionId,
                    parentVersionId: parent.versionId,
                    derivationOperation: 'pixel_edit' as const,
                    sourceBlobSha256: sha256,
                    restoredFromVersionId: null,
                  },
                }
              : layer,
          )
        : [
            {
              layerId: 'layer-base',
              name: 'Base Canvas',
              logicalCategory: assetRes.value.logicalCategory,
              subPartRole: null,
              renderSlot: 'base',
              baseZOrder: 0,
              directionalZOverrides: {},
              localMetrics: {
                originalSourceDimensions: dims,
                logicalPixelGridDimensions: dims,
                gridScaleOrTransform: {
                  scaleX: 1,
                  scaleY: 1,
                  offsetX: 0,
                  offsetY: 0,
                  samplingMethod: 'exact_1_to_1' as const,
                  verifiedBy: authorId,
                },
                normalizationStatus: 'VERIFIED_LOGICAL_GRID' as const,
                worldScaleCalibration: parent.metrics.worldScaleCalibration,
                localOrigin: { x: 0, y: 0 },
                localGroundBaselineY: dims.height - 1,
              },
              behavior: {
                visibleByDefault: true,
                removable: false,
                swappable: false,
                recolorIsolated: false,
              },
              occlusion: {
                occludesRegionsByDirection: {},
                requiresUnderlyingCoverage: false,
                maskPolicy: 'none' as const,
              },
              dependencies: {
                requiresLayerIds: [],
                conflictsWithLayerIds: [],
                socketBinding: null,
              },
              sourceProvenance: {
                rootOriginalVersionId: parent.versionRelationships.rootOriginalVersionId,
                parentVersionId: parent.versionId,
                derivationOperation: 'pixel_edit' as const,
                sourceBlobSha256: sha256,
                restoredFromVersionId: null,
              },
            },
          ];

    const derivedVersion: AssetVersion = {
      assetId: params.assetId,
      versionId: newVersionId,
      semver: nextSemver,
      alphaProfile: nextAlphaProfile,
      versionRelationships: {
        versionClass: params.versionClass ?? 'WORKING_COPY',
        derivationOperation: 'pixel_edit',
        rootOriginalVersionId: parent.versionRelationships.rootOriginalVersionId,
        parentVersionId: parent.versionId,
        restoredFromVersionId: null,
        supersededByVersionId: null,
        compositeSourceRefs: [],
        sourceFileOriginalName:
          params.sourceFileOriginalName?.trim() || parent.versionRelationships.sourceFileOriginalName,
        sourceBlobSha256: sha256,
        authorId,
        createdAt,
        originalityAttestation: parent.versionRelationships.originalityAttestation,
        notes: params.notes,
      },
      metrics: {
        originalSourceDimensions: dims,
        logicalPixelGridDimensions: dims,
        gridScaleOrTransform: {
          scaleX: 1,
          scaleY: 1,
          offsetX: 0,
          offsetY: 0,
          samplingMethod: 'exact_1_to_1',
          verifiedBy: authorId,
        },
        normalizationStatus: 'VERIFIED_LOGICAL_GRID',
        worldScaleCalibration: parent.metrics.worldScaleCalibration,
        defaultPivot: sameDimensions
          ? parent.metrics.defaultPivot
          : { x: Math.floor(dims.width / 2), y: dims.height - 1 },
        collisionFootprint: parent.metrics.collisionFootprint,
      },
      structure: {
        ...parent.structure,
        layers: updatedLayers,
      },
      attachments: parent.attachments,
      anatomyCoverage: parent.anatomyCoverage,
      compositeAssembly: parent.compositeAssembly,
      records: {
        technicalValidation: {
          status: 'PENDING',
          assetTechnicalReport: null,
          animationQAReport: null,
          validatorVersion: 'pixel-editor-1.0.0',
          validatedAt: null,
          evidence: {
            derivationOperation: 'pixel_edit',
            parentVersionId: parent.versionId,
          },
        },
        editorialApproval: {
          status: 'PENDING',
          versionId: newVersionId,
          reviewerId: null,
          decidedAt: null,
          policyVersion: null,
          decisionHistory: [],
        },
        runtimeCompatibility: {},
        assetExportVerifications: {},
      },
    };

    const appendRes = await this.appendAssetVersion({
      assetId: params.assetId,
      version: derivedVersion,
      blobs: [
        {
          bytes: params.pngBytes,
          mimeType: 'image/png',
          role: 'CANONICAL_ARTWORK',
        },
      ],
      setAsPreferred: params.setAsPreferred ?? true,
      supersedePreviousVersionId: params.supersedePreviousVersionId ?? null,
    });
    if (!appendRes.ok) return appendRes;

    const refreshedAsset = await this.repository.getAssetById(params.assetId);
    if (!refreshedAsset.ok) return refreshedAsset;
    if (!refreshedAsset.value) {
      return errResult(
        new StorageError('ASSET_NOT_FOUND', `Asset "${params.assetId}" missing after version save`),
      );
    }

    return okResult({
      asset: refreshedAsset.value,
      version: appendRes.value.version,
      storedBlobs: appendRes.value.storedBlobs,
    });
  }

  async saveLayerAsLibraryAsset(params: {
    slug: string;
    assetKind: AssetKind;
    logicalCategory: string;
    pngBytes: Uint8Array;
    alphaProfile?: AlphaProfile;
    authorId?: string;
    sourceFileOriginalName?: string;
    tags?: string[];
    notes?: string;
    layerId: string;
    layerName: string;
    renderSlot?: string;
    baseZOrder?: number;
    directionalZOverrides?: Record<string, number>;
    localOrigin?: { x: number; y: number };
    derivationOperation:
      | 'upload'
      | 'layer_separation'
      | 'extract_region'
      | 'occluded_reconstruction'
      | 'pixel_edit';
    sourceRef?: {
      assetId: string;
      versionId: string;
      rootOriginalVersionId: string;
      sourceRegion?: { x: number; y: number; width: number; height: number } | null;
    } | null;
    reconstructionEvidence?: Record<string, unknown>;
    createdAt?: string;
  }): Promise<StorageResult<{ asset: UniversalAsset; version: AssetVersion; storedBlobs: BlobPutResult[] }>> {
    const dims = parsePngDimensions(params.pngBytes);
    if (!hasPngSignature(params.pngBytes) || !dims) {
      return errResult(
        new StorageError(
          'VALIDATION_CONTRACT_ERROR',
          'Layer PNG payload must carry a valid PNG file signature and IHDR dimensions',
        ),
      );
    }

    const compositeSourceRefs: Array<{ assetId: string; versionId: string }> = [];
    if (params.sourceRef) {
      const refRes = await this.repository.getVersion(
        params.sourceRef.assetId,
        params.sourceRef.versionId,
      );
      if (!refRes.ok) return refRes;
      if (!refRes.value) {
        return errResult(
          new StorageError(
            'VERSION_NOT_FOUND',
            `Referenced source asset version "${params.sourceRef.assetId}:${params.sourceRef.versionId}" does not exist`,
          ),
        );
      }
      compositeSourceRefs.push({
        assetId: params.sourceRef.assetId,
        versionId: params.sourceRef.versionId,
      });
    }

    const createdAt = params.createdAt ?? new Date().toISOString();
    const assetId = `asset-${crypto.randomUUID()}`;
    const versionId = `ver-${crypto.randomUUID()}`;
    const authorId = params.authorId?.trim() || 'layer-studio-artist';
    const sha256 = computeSha256Hex(params.pngBytes);
    const alphaProfile: AlphaProfile = params.alphaProfile ?? 'binary_pixel_art';
    const originalFileName =
      params.sourceFileOriginalName?.trim() || `${params.slug.trim() || 'layer'}.png`;

    const layerProvenance =
      params.sourceRef && params.derivationOperation !== 'upload'
        ? {
            rootOriginalVersionId: params.sourceRef.rootOriginalVersionId,
            parentVersionId: params.sourceRef.versionId,
            derivationOperation: params.derivationOperation,
            sourceBlobSha256: sha256,
            restoredFromVersionId: null,
          }
        : {
            rootOriginalVersionId: versionId,
            parentVersionId: null,
            derivationOperation: 'upload' as const,
            sourceBlobSha256: sha256,
            restoredFromVersionId: null,
          };

    const asset: UniversalAsset = {
      assetId,
      slug: params.slug,
      assetKind: params.assetKind,
      logicalCategory: params.logicalCategory,
      currentPreferredVersionId: versionId,
      tags: params.tags ?? [],
      createdAt,
      updatedAt: createdAt,
    };

    const initialVersion: AssetVersion = {
      assetId,
      versionId,
      semver: '0.1.0',
      alphaProfile,
      versionRelationships: {
        versionClass: 'ORIGINAL',
        derivationOperation: 'upload',
        rootOriginalVersionId: versionId,
        parentVersionId: null,
        restoredFromVersionId: null,
        supersededByVersionId: null,
        compositeSourceRefs,
        sourceFileOriginalName: originalFileName,
        sourceBlobSha256: sha256,
        authorId,
        createdAt,
        originalityAttestation: true,
        notes: params.notes,
      },
      metrics: {
        originalSourceDimensions: dims,
        logicalPixelGridDimensions: dims,
        gridScaleOrTransform: {
          scaleX: 1,
          scaleY: 1,
          offsetX: params.localOrigin?.x ?? 0,
          offsetY: params.localOrigin?.y ?? 0,
          samplingMethod: 'exact_1_to_1',
          verifiedBy: authorId,
        },
        normalizationStatus: 'VERIFIED_LOGICAL_GRID',
        worldScaleCalibration: {
          status: 'UNVERIFIED',
          pixelsPerWorldUnit: null,
        },
        defaultPivot: {
          x: Math.floor(dims.width / 2),
          y: dims.height - 1,
        },
        collisionFootprint: null,
      },
      structure: {
        layers: [
          {
            layerId: params.layerId,
            name: params.layerName,
            logicalCategory: params.logicalCategory,
            subPartRole: null,
            renderSlot: params.renderSlot ?? params.logicalCategory,
            baseZOrder: params.baseZOrder ?? 0,
            directionalZOverrides: params.directionalZOverrides ?? {},
            localMetrics: {
              originalSourceDimensions: dims,
              logicalPixelGridDimensions: dims,
              gridScaleOrTransform: {
                scaleX: 1,
                scaleY: 1,
                offsetX: 0,
                offsetY: 0,
                samplingMethod: 'exact_1_to_1',
                verifiedBy: authorId,
              },
              normalizationStatus: 'VERIFIED_LOGICAL_GRID',
              worldScaleCalibration: {
                status: 'UNVERIFIED',
                pixelsPerWorldUnit: null,
              },
              localOrigin: params.localOrigin ?? { x: 0, y: 0 },
              localGroundBaselineY: dims.height - 1,
            },
            behavior: {
              visibleByDefault: true,
              removable: true,
              swappable: true,
              recolorIsolated: false,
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
            sourceProvenance: layerProvenance,
          },
        ],
        directionScheme:
          Object.keys(params.directionalZOverrides ?? {}).length > 0 ? 'custom' : 'none',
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
          status: 'PENDING',
          assetTechnicalReport: null,
          animationQAReport: null,
          validatorVersion: 'layer-studio-1.0.0',
          validatedAt: null,
          evidence: {
            derivationOperation: params.derivationOperation,
            sourceAssetId: params.sourceRef?.assetId ?? null,
            sourceVersionId: params.sourceRef?.versionId ?? null,
            sourceRegion: params.sourceRef?.sourceRegion ?? null,
            ...(params.reconstructionEvidence ?? {}),
          },
        },
        editorialApproval: {
          status: 'PENDING',
          versionId,
          reviewerId: null,
          decidedAt: null,
          policyVersion: null,
          decisionHistory: [],
        },
        runtimeCompatibility: {},
        assetExportVerifications: {},
      },
    };

    return this.createAssetWithBlobs({
      asset,
      initialVersion,
      blobs: [
        {
          bytes: params.pngBytes,
          mimeType: 'image/png',
          role: 'DERIVED_LAYER',
        },
      ],
    });
  }

  async saveDerivedLayerVersion(params: {
    assetId: string;
    parentVersionId: string;
    pngBytes: Uint8Array;
    alphaProfile?: AlphaProfile;
    authorId?: string;
    layerId: string;
    layerName: string;
    logicalCategory: string;
    renderSlot?: string;
    baseZOrder?: number;
    directionalZOverrides?: Record<string, number>;
    localOrigin?: { x: number; y: number };
    derivationOperation:
      | 'layer_separation'
      | 'extract_region'
      | 'occluded_reconstruction'
      | 'pixel_edit';
    sourceRef?: {
      assetId: string;
      versionId: string;
      sourceRegion?: { x: number; y: number; width: number; height: number } | null;
    } | null;
    reconstructionEvidence?: Record<string, unknown>;
    notes?: string;
    setAsPreferred?: boolean;
    createdAt?: string;
  }): Promise<StorageResult<{ asset: UniversalAsset; version: AssetVersion; storedBlobs: BlobPutResult[] }>> {
    const dims = parsePngDimensions(params.pngBytes);
    if (!hasPngSignature(params.pngBytes) || !dims) {
      return errResult(
        new StorageError(
          'VALIDATION_CONTRACT_ERROR',
          'Derived layer PNG payload must carry a valid PNG signature and IHDR dimensions',
        ),
      );
    }

    const parentRes = await this.repository.getVersion(params.assetId, params.parentVersionId);
    if (!parentRes.ok) return parentRes;
    if (!parentRes.value) {
      return errResult(
        new StorageError(
          'VERSION_NOT_FOUND',
          `Parent version "${params.parentVersionId}" not found for asset "${params.assetId}"`,
        ),
      );
    }

    const parent = parentRes.value;
    const compositeSourceRefs: Array<{ assetId: string; versionId: string }> = [];
    if (params.sourceRef) {
      const refRes = await this.repository.getVersion(
        params.sourceRef.assetId,
        params.sourceRef.versionId,
      );
      if (!refRes.ok) return refRes;
      if (!refRes.value) {
        return errResult(
          new StorageError(
            'VERSION_NOT_FOUND',
            `Referenced source asset version "${params.sourceRef.assetId}:${params.sourceRef.versionId}" does not exist`,
          ),
        );
      }
      compositeSourceRefs.push({
        assetId: params.sourceRef.assetId,
        versionId: params.sourceRef.versionId,
      });
    }

    const createdAt = params.createdAt ?? new Date().toISOString();
    const newVersionId = `ver-${crypto.randomUUID()}`;
    const authorId = params.authorId?.trim() || 'layer-studio-artist';
    const sha256 = computeSha256Hex(params.pngBytes);
    const nextSemver = bumpPatchSemver(parent.semver);
    const alphaProfile = params.alphaProfile ?? parent.alphaProfile;

    const derivedVersion: AssetVersion = {
      assetId: params.assetId,
      versionId: newVersionId,
      semver: nextSemver,
      alphaProfile,
      versionRelationships: {
        versionClass: 'WORKING_COPY',
        derivationOperation: params.derivationOperation,
        rootOriginalVersionId: parent.versionRelationships.rootOriginalVersionId,
        parentVersionId: parent.versionId,
        restoredFromVersionId: null,
        supersededByVersionId: null,
        compositeSourceRefs,
        sourceFileOriginalName: parent.versionRelationships.sourceFileOriginalName,
        sourceBlobSha256: sha256,
        authorId,
        createdAt,
        originalityAttestation: parent.versionRelationships.originalityAttestation,
        notes: params.notes,
      },
      metrics: {
        originalSourceDimensions: dims,
        logicalPixelGridDimensions: dims,
        gridScaleOrTransform: {
          scaleX: 1,
          scaleY: 1,
          offsetX: params.localOrigin?.x ?? 0,
          offsetY: params.localOrigin?.y ?? 0,
          samplingMethod: 'exact_1_to_1',
          verifiedBy: authorId,
        },
        normalizationStatus: 'VERIFIED_LOGICAL_GRID',
        worldScaleCalibration: parent.metrics.worldScaleCalibration,
        defaultPivot: {
          x: Math.floor(dims.width / 2),
          y: dims.height - 1,
        },
        collisionFootprint: parent.metrics.collisionFootprint,
      },
      structure: {
        ...parent.structure,
        directionScheme:
          Object.keys(params.directionalZOverrides ?? {}).length > 0
            ? 'custom'
            : parent.structure.directionScheme,
        layers: [
          {
            layerId: params.layerId,
            name: params.layerName,
            logicalCategory: params.logicalCategory,
            subPartRole: null,
            renderSlot: params.renderSlot ?? params.logicalCategory,
            baseZOrder: params.baseZOrder ?? 0,
            directionalZOverrides: params.directionalZOverrides ?? {},
            localMetrics: {
              originalSourceDimensions: dims,
              logicalPixelGridDimensions: dims,
              gridScaleOrTransform: {
                scaleX: 1,
                scaleY: 1,
                offsetX: 0,
                offsetY: 0,
                samplingMethod: 'exact_1_to_1',
                verifiedBy: authorId,
              },
              normalizationStatus: 'VERIFIED_LOGICAL_GRID',
              worldScaleCalibration: parent.metrics.worldScaleCalibration,
              localOrigin: params.localOrigin ?? { x: 0, y: 0 },
              localGroundBaselineY: dims.height - 1,
            },
            behavior: {
              visibleByDefault: true,
              removable: true,
              swappable: true,
              recolorIsolated: false,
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
              rootOriginalVersionId: parent.versionRelationships.rootOriginalVersionId,
              parentVersionId: parent.versionId,
              derivationOperation: params.derivationOperation,
              sourceBlobSha256: sha256,
              restoredFromVersionId: null,
            },
          },
        ],
      },
      attachments: parent.attachments,
      anatomyCoverage: parent.anatomyCoverage,
      compositeAssembly: parent.compositeAssembly,
      records: {
        technicalValidation: {
          status: 'PENDING',
          assetTechnicalReport: null,
          animationQAReport: null,
          validatorVersion: 'layer-studio-1.0.0',
          validatedAt: null,
          evidence: {
            derivationOperation: params.derivationOperation,
            parentVersionId: parent.versionId,
            sourceAssetId: params.sourceRef?.assetId ?? null,
            sourceVersionId: params.sourceRef?.versionId ?? null,
            sourceRegion: params.sourceRef?.sourceRegion ?? null,
            ...(params.reconstructionEvidence ?? {}),
          },
        },
        editorialApproval: {
          status: 'PENDING',
          versionId: newVersionId,
          reviewerId: null,
          decidedAt: null,
          policyVersion: null,
          decisionHistory: [],
        },
        runtimeCompatibility: {},
        assetExportVerifications: {},
      },
    };

    const appendRes = await this.appendAssetVersion({
      assetId: params.assetId,
      version: derivedVersion,
      blobs: [
        {
          bytes: params.pngBytes,
          mimeType: 'image/png',
          role: 'DERIVED_LAYER',
        },
      ],
      setAsPreferred: params.setAsPreferred ?? true,
    });
    if (!appendRes.ok) return appendRes;

    const refreshedAsset = await this.repository.getAssetById(params.assetId);
    if (!refreshedAsset.ok) return refreshedAsset;
    if (!refreshedAsset.value) {
      return errResult(
        new StorageError('ASSET_NOT_FOUND', `Asset "${params.assetId}" missing after version save`),
      );
    }

    return okResult({
      asset: refreshedAsset.value,
      version: appendRes.value.version,
      storedBlobs: appendRes.value.storedBlobs,
    });
  }

  async selectPreferredVersion(
    assetId: string,
    versionId: string,
    options?: { updatedAt?: string; allowSuperseded?: boolean },
  ): Promise<StorageResult<UniversalAsset>> {
    const versionRes = await this.repository.getVersion(assetId, versionId);
    if (!versionRes.ok) return versionRes;
    if (!versionRes.value) {
      return errResult(
        new StorageError('VERSION_NOT_FOUND', `Version "${versionId}" not found for asset "${assetId}"`),
      );
    }

    if (!options?.allowSuperseded && versionRes.value.versionRelationships.supersededByVersionId !== null) {
      return errResult(
        new StorageError(
          'VALIDATION_CONTRACT_ERROR',
          `Cannot set superseded version "${versionId}" (superseded by "${versionRes.value.versionRelationships.supersededByVersionId}") as current preferred version`,
        ),
      );
    }

    const updatedAt = options?.updatedAt ?? new Date().toISOString();
    const txRes = await this.repository.runInTransaction(async (tx) => {
      await tx.setCurrentPreferredVersion(assetId, versionId, updatedAt);
    });
    if (!txRes.ok) return txRes;

    const assetRes = await this.repository.getAssetById(assetId);
    if (!assetRes.ok) return assetRes;
    if (!assetRes.value) {
      return errResult(new StorageError('ASSET_NOT_FOUND', `Asset "${assetId}" not found`));
    }
    return okResult(assetRes.value);
  }

  async supersedeVersion(
    assetId: string,
    olderVersionId: string,
    newerVersionId: string,
    options?: { promoteNewerToPreferred?: boolean; updatedAt?: string },
  ): Promise<StorageResult<AssetVersion>> {
    if (olderVersionId === newerVersionId) {
      return errResult(
        new StorageError('VALIDATION_CONTRACT_ERROR', 'A version cannot supersede itself'),
      );
    }

    const assetRes = await this.repository.getAssetById(assetId);
    if (!assetRes.ok) return assetRes;
    if (!assetRes.value) {
      return errResult(new StorageError('ASSET_NOT_FOUND', `Asset "${assetId}" not found`));
    }

    const olderRes = await this.repository.getVersion(assetId, olderVersionId);
    if (!olderRes.ok) return olderRes;
    if (!olderRes.value) {
      return errResult(
        new StorageError('VERSION_NOT_FOUND', `Version "${olderVersionId}" not found for asset "${assetId}"`),
      );
    }

    const newerRes = await this.repository.getVersion(assetId, newerVersionId);
    if (!newerRes.ok) return newerRes;
    if (!newerRes.value) {
      return errResult(
        new StorageError('VERSION_NOT_FOUND', `Version "${newerVersionId}" not found for asset "${assetId}"`),
      );
    }

    if (olderRes.value.versionRelationships.supersededByVersionId !== null) {
      return errResult(
        new StorageError(
          'VERSION_ALREADY_SUPERSEDED',
          `Version "${olderVersionId}" of asset "${assetId}" is already superseded by "${olderRes.value.versionRelationships.supersededByVersionId}" and cannot be superseded by "${newerVersionId}"`,
          {
            details: {
              assetId,
              olderVersionId,
              existingSupersededByVersionId:
                olderRes.value.versionRelationships.supersededByVersionId,
              requestedSupersededByVersionId: newerVersionId,
            },
          },
        ),
      );
    }

    const updatedAt = options?.updatedAt ?? new Date().toISOString();

    const txRes = await this.repository.runInTransaction(async (tx) => {
      await tx.markSuperseded(assetId, olderVersionId, newerVersionId);
      if (options?.promoteNewerToPreferred !== false) {
        const currentAssetRes = await this.repository.getAssetById(assetId);
        if (!currentAssetRes.ok) {
          throw currentAssetRes.error;
        }
        if (currentAssetRes.value?.currentPreferredVersionId === olderVersionId) {
          await tx.setCurrentPreferredVersion(assetId, newerVersionId, updatedAt);
        }
      }
    });
    if (!txRes.ok) return txRes;

    const updatedOlder = await this.repository.getVersion(assetId, olderVersionId);
    if (!updatedOlder.ok) return updatedOlder;
    if (!updatedOlder.value) {
      return errResult(new StorageError('VERSION_NOT_FOUND', `Version "${olderVersionId}" missing`));
    }
    return okResult(updatedOlder.value);
  }

  // --- Stage 4B: Five Independent Governance Workflows ---

  async recordTechnicalValidation(
    assetId: string,
    versionId: string,
    rawRecord: TechnicalValidationRecord,
  ): Promise<StorageResult<TechnicalValidationRecord>> {
    try {
      const record = TechnicalValidationRecordSchema.parse(rawRecord);
      const versionRes = await this.repository.getVersion(assetId, versionId);
      if (!versionRes.ok) return versionRes;
      if (!versionRes.value) {
        return errResult(
          new StorageError('VERSION_NOT_FOUND', `Version "${versionId}" not found for asset "${assetId}"`),
        );
      }

      if (record.status === 'PASSED') {
        const hasAssetFail =
          record.assetTechnicalReport?.findings.some((f) => f.severity === 'FAIL') ?? false;
        const hasAnimFail =
          (record.animationQAReport && !record.animationQAReport.passed) ||
          (record.animationQAReport?.findings.some((f) => f.severity === 'FAIL') ?? false);
        if (hasAssetFail || hasAnimFail) {
          return errResult(
            new StorageError(
              'VALIDATION_CONTRACT_ERROR',
              'Cannot record TechnicalValidationRecord status "PASSED" while findings contain FAIL or animationQAReport.passed is false',
            ),
          );
        }
      }

      // Never touches EditorialApprovalRecord; technical validation pass never grants approval
      const txRes = await this.repository.runInTransaction(async (tx) => {
        await tx.saveTechnicalValidation(assetId, versionId, record);
      });
      if (!txRes.ok) return txRes;
      return okResult(record);
    } catch (err) {
      return errResult(this.toStorageError(err, 'VALIDATION_CONTRACT_ERROR'));
    }
  }

  async decideEditorialApproval(params: {
    assetId: string;
    versionId: string;
    decision: 'APPROVE' | 'REJECT' | 'REVOKE';
    reviewerId: string;
    policyVersion: string;
    decidedAt?: string;
    notes?: string;
  }): Promise<StorageResult<EditorialApprovalRecord>> {
    try {
      const versionRes = await this.repository.getVersion(params.assetId, params.versionId);
      if (!versionRes.ok) return versionRes;
      if (!versionRes.value) {
        return errResult(
          new StorageError(
            'VERSION_NOT_FOUND',
            `Version "${params.versionId}" not found for asset "${params.assetId}"`,
          ),
        );
      }

      const current = versionRes.value.records.editorialApproval;
      if (current.versionId !== params.versionId) {
        return errResult(
          new StorageError(
            'VALIDATION_CONTRACT_ERROR',
            `EditorialApprovalRecord.versionId "${current.versionId}" does not match "${params.versionId}"`,
          ),
        );
      }

      if (params.decision === 'REVOKE' && current.status !== 'APPROVED') {
        return errResult(
          new StorageError(
            'VALIDATION_CONTRACT_ERROR',
            `Cannot revoke editorial approval when current status is "${current.status}"`,
          ),
        );
      }

      if (
        params.decision === 'APPROVE' &&
        versionRes.value.records.technicalValidation.status === 'FAILED'
      ) {
        return errResult(
          new StorageError(
            'VALIDATION_CONTRACT_ERROR',
            `Cannot grant editorial approval while technicalValidation status is "FAILED"`,
          ),
        );
      }

      const decidedAt = params.decidedAt ?? new Date().toISOString();
      const nextStatus: EditorialApprovalRecord['status'] =
        params.decision === 'APPROVE'
          ? 'APPROVED'
          : params.decision === 'REJECT'
            ? 'REJECTED'
            : 'REVOKED';

      const nextRecord = EditorialApprovalRecordSchema.parse({
        status: nextStatus,
        versionId: params.versionId,
        reviewerId: params.reviewerId,
        decidedAt,
        policyVersion: params.policyVersion,
        notes: params.notes,
        decisionHistory: [
          ...current.decisionHistory,
          {
            decision: params.decision,
            reviewerId: params.reviewerId,
            decidedAt,
            policyVersion: params.policyVersion,
            notes: params.notes,
          },
        ],
      });

      const txRes = await this.repository.runInTransaction(async (tx) => {
        await tx.saveEditorialApproval(params.assetId, params.versionId, nextRecord);
      });
      if (!txRes.ok) return txRes;
      return okResult(nextRecord);
    } catch (err) {
      return errResult(this.toStorageError(err, 'VALIDATION_CONTRACT_ERROR'));
    }
  }

  async recordRuntimeCompatibility(
    assetId: string,
    versionId: string,
    rawRecord: RuntimeCompatibilityRecord,
  ): Promise<StorageResult<RuntimeCompatibilityRecord>> {
    try {
      const record = RuntimeCompatibilityRecordSchema.parse(rawRecord);
      const versionRes = await this.repository.getVersion(assetId, versionId);
      if (!versionRes.ok) return versionRes;
      if (!versionRes.value) {
        return errResult(
          new StorageError('VERSION_NOT_FOUND', `Version "${versionId}" not found for asset "${assetId}"`),
        );
      }

      if (
        record.status === 'COMPATIBLE' &&
        record.worldScaleCalibrationRequired &&
        versionRes.value.metrics.worldScaleCalibration.status !== 'CALIBRATED'
      ) {
        return errResult(
          new StorageError(
            'VALIDATION_CONTRACT_ERROR',
            `Cannot mark runtime compatibility "COMPATIBLE" when worldScaleCalibrationRequired is true and worldScaleCalibration is "${versionRes.value.metrics.worldScaleCalibration.status}"`,
          ),
        );
      }

      const targetKey = makeTargetKey(record.targetId, record.contractVersion);
      const txRes = await this.repository.runInTransaction(async (tx) => {
        await tx.saveRuntimeCompatibility(assetId, versionId, targetKey, record);
      });
      if (!txRes.ok) return txRes;
      return okResult(record);
    } catch (err) {
      return errResult(this.toStorageError(err, 'VALIDATION_CONTRACT_ERROR'));
    }
  }

  async verifyAndRecordAssetExport(params: {
    assetId: string;
    versionId: string;
    targetId: string;
    contractVersion: string;
    exportMode: ExportMode;
    targetRequiresWorldScale?: boolean;
    verifierIdOrTool: string;
    verifiedAt?: string;
    verificationId?: string;
  }): Promise<StorageResult<AssetExportVerificationRecord>> {
    try {
      const assetRes = await this.repository.getAssetById(params.assetId);
      if (!assetRes.ok) return assetRes;
      if (!assetRes.value) {
        return errResult(new StorageError('ASSET_NOT_FOUND', `Asset "${params.assetId}" not found`));
      }

      const versionRes = await this.repository.getVersion(params.assetId, params.versionId);
      if (!versionRes.ok) return versionRes;
      if (!versionRes.value) {
        return errResult(
          new StorageError(
            'VERSION_NOT_FOUND',
            `Version "${params.versionId}" not found for asset "${params.assetId}"`,
          ),
        );
      }

      const asset = assetRes.value;
      const version = versionRes.value;
      const targetKey = makeTargetKey(params.targetId, params.contractVersion);
      const compat = version.records.runtimeCompatibility[targetKey];
      const requiresWorldScale =
        Boolean(params.targetRequiresWorldScale) || Boolean(compat?.worldScaleCalibrationRequired);

      // 1. Check descriptor projection
      let descriptorValid = true;
      const descriptorErrors: string[] = [];
      try {
        projectRuntimeDescriptor(asset, version, {
          targetRequiresWorldScale: requiresWorldScale,
          mediaPathBySha256: {},
        });
      } catch (err) {
        descriptorValid = false;
        descriptorErrors.push(err instanceof Error ? err.message : String(err));
      }

      // 2. Check frame references
      const frameErrors: string[] = [];
      for (const [dirKey, dirSet] of Object.entries(version.structure.directions)) {
        for (const frame of dirSet.frames) {
          if (!frame.sourceBlobSha256) {
            frameErrors.push(`Direction "${dirKey}" frame missing sourceBlobSha256`);
          }
        }
      }
      if (version.structure.animationSet) {
        for (const [clipId, clip] of Object.entries(version.structure.animationSet.clips)) {
          for (const [dirKey, seq] of Object.entries(clip.directionalSequences)) {
            for (const frame of seq.frames) {
              if (frame.source.sourceVersionId !== version.versionId) {
                // Allow referencing a valid ancestor version if not current, verify existence
                const srcVer = await this.repository.getVersion(asset.assetId, frame.source.sourceVersionId);
                if (!srcVer.ok || !srcVer.value) {
                  frameErrors.push(
                    `Clip "${clipId}" dir "${dirKey}" frame ${frame.frameIndex} references missing sourceVersionId "${frame.source.sourceVersionId}"`,
                  );
                }
              }
            }
          }
        }
      }
      const frameReferencesValid = frameErrors.length === 0;

      // 3. Check media integrity for every referenced blob
      const referencedShas = collectVersionReferencedBlobSha256s(version);
      const mediaErrors: string[] = [];
      for (const sha of referencedShas) {
        const integrity = await this.blobStore.verifyBlobIntegrity(sha);
        if (!integrity.ok) {
          mediaErrors.push(`${sha}: ${integrity.error.message}`);
        } else if (!integrity.value.exists) {
          mediaErrors.push(`${sha}: missing in blob store`);
        } else if (!integrity.value.valid) {
          mediaErrors.push(`${sha}: checksum mismatch (actual ${integrity.value.actualSha256})`);
        }
      }
      const mediaIntegrityValid = mediaErrors.length === 0;

      // 4. Check required attachments / sockets
      const providedSockets = new Set(version.attachments.providedSockets.map((s) => s.socketId));
      const attachmentErrors: string[] = [];
      if (version.compositeAssembly) {
        for (const attached of version.compositeAssembly.attachedAssets) {
          const refVer = await this.repository.getVersion(attached.assetId, attached.versionId);
          if (!refVer.ok || !refVer.value) {
            attachmentErrors.push(`Missing attached asset "${attached.assetId}:${attached.versionId}"`);
          } else if (refVer.value.attachments.targetSocketId && !providedSockets.has(refVer.value.attachments.targetSocketId)) {
            attachmentErrors.push(
              `Attached asset "${attached.assetId}" requires missing socket "${refVer.value.attachments.targetSocketId}"`,
            );
          }
        }
      }
      const requiredAttachmentsValid = attachmentErrors.length === 0;

      // 5. Check asset-specific export constraints (approved, non-superseded, tech passed, runtime compatible)
      const constraintErrors: string[] = [];
      if (version.versionRelationships.supersededByVersionId !== null) {
        constraintErrors.push(
          `Version superseded by "${version.versionRelationships.supersededByVersionId}"`,
        );
      }
      if (version.records.technicalValidation.status !== 'PASSED') {
        constraintErrors.push(
          `Technical validation is "${version.records.technicalValidation.status}"`,
        );
      }
      if (version.records.editorialApproval.status !== 'APPROVED') {
        constraintErrors.push(`Editorial approval is "${version.records.editorialApproval.status}"`);
      }
      if (!compat || compat.status !== 'COMPATIBLE') {
        constraintErrors.push(
          `Runtime compatibility for "${targetKey}" is "${compat?.status ?? 'UNVERIFIED'}"`,
        );
      }
      const assetExportConstraintsValid = constraintErrors.length === 0;

      const allPassed =
        descriptorValid &&
        frameReferencesValid &&
        mediaIntegrityValid &&
        requiredAttachmentsValid &&
        assetExportConstraintsValid;

      const record = AssetExportVerificationRecordSchema.parse({
        verificationId: params.verificationId ?? `aev-${crypto.randomUUID()}`,
        assetId: asset.assetId,
        versionId: version.versionId,
        targetId: params.targetId,
        contractVersion: params.contractVersion,
        exportMode: params.exportMode,
        status: allPassed ? 'PASSED' : 'FAILED',
        descriptorValid,
        frameReferencesValid,
        mediaIntegrityValid,
        requiredAttachmentsValid,
        assetExportConstraintsValid,
        verifiedAt: params.verifiedAt ?? new Date().toISOString(),
        verifierIdOrTool: params.verifierIdOrTool,
        evidence: {
          checkedBlobCount: referencedShas.length,
          descriptorErrors,
          frameErrors,
          mediaErrors,
          attachmentErrors,
          constraintErrors,
        },
      });

      const exportKey = makeExportTargetKey(
        params.targetId,
        params.contractVersion,
        params.exportMode,
      );
      const txRes = await this.repository.runInTransaction(async (tx) => {
        await tx.saveAssetExportVerification(asset.assetId, version.versionId, exportKey, record);
      });
      if (!txRes.ok) return txRes;
      return okResult(record);
    } catch (err) {
      return errResult(this.toStorageError(err, 'VALIDATION_CONTRACT_ERROR'));
    }
  }

  async saveAssetExportVerificationRecord(
    assetId: string,
    versionId: string,
    rawRecord: AssetExportVerificationRecord,
  ): Promise<StorageResult<AssetExportVerificationRecord>> {
    try {
      const record = AssetExportVerificationRecordSchema.parse(rawRecord);
      if (record.assetId !== assetId || record.versionId !== versionId) {
        return errResult(
          new StorageError(
            'VALIDATION_CONTRACT_ERROR',
            `AssetExportVerificationRecord (${record.assetId}:${record.versionId}) does not match target (${assetId}:${versionId})`,
          ),
        );
      }
      if (
        record.status === 'PASSED' &&
        (!record.descriptorValid ||
          !record.frameReferencesValid ||
          !record.mediaIntegrityValid ||
          !record.requiredAttachmentsValid ||
          !record.assetExportConstraintsValid)
      ) {
        return errResult(
          new StorageError(
            'VALIDATION_CONTRACT_ERROR',
            'AssetExportVerificationRecord cannot be marked PASSED when any verification check is false',
          ),
        );
      }

      const exportKey = makeExportTargetKey(
        record.targetId,
        record.contractVersion,
        record.exportMode,
      );
      const txRes = await this.repository.runInTransaction(async (tx) => {
        await tx.saveAssetExportVerification(assetId, versionId, exportKey, record);
      });
      if (!txRes.ok) return txRes;
      return okResult(record);
    } catch (err) {
      return errResult(this.toStorageError(err, 'VALIDATION_CONTRACT_ERROR'));
    }
  }

  async savePackageExportVerificationRecord(
    packageId: string,
    rawRecord: PackageExportVerificationRecord,
  ): Promise<StorageResult<PackageExportVerificationRecord>> {
    try {
      const record = PackageExportVerificationRecordSchema.parse(rawRecord);
      if (record.packageId !== packageId) {
        return errResult(
          new StorageError(
            'VALIDATION_CONTRACT_ERROR',
            `PackageExportVerificationRecord.packageId "${record.packageId}" does not match "${packageId}"`,
          ),
        );
      }
      if (
        record.status === 'PASSED' &&
        (!record.manifestValid ||
          !record.allMediaChecksumsValid ||
          !record.dependenciesResolved ||
          !record.allReferencedAssetsValid ||
          !record.packageStructureValid ||
          !record.targetContractRequirementsMet)
      ) {
        return errResult(
          new StorageError(
            'VALIDATION_CONTRACT_ERROR',
            'PackageExportVerificationRecord cannot be marked PASSED when any verification flag is false',
          ),
        );
      }

      const txRes = await this.repository.runInTransaction(async (tx) => {
        await tx.savePackageExportVerification(packageId, record);
      });
      if (!txRes.ok) return txRes;
      return okResult(record);
    } catch (err) {
      return errResult(this.toStorageError(err, 'VALIDATION_CONTRACT_ERROR'));
    }
  }

  private async stageBlobs(blobs: BlobUploadPayload[]): Promise<StorageResult<BlobPutResult[]>> {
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
      if (!res.ok) return res;
      stored.push(res.value);
    }
    return okResult(stored);
  }

  private async findMissingVersionBlob(version: AssetVersion): Promise<string | null> {
    const shas = collectVersionReferencedBlobSha256s(version);
    for (const sha of shas) {
      const existsRes = await this.blobStore.exists(sha);
      if (!existsRes.ok || !existsRes.value) {
        return sha;
      }
    }
    return null;
  }

  private registerBlobRefsIfSqlite(blobs: BlobPutResult[]): void {
    const maybeSqlite = this.repository as Partial<SqliteLibraryRepository>;
    if (typeof maybeSqlite.upsertBlobRef === 'function') {
      for (const blob of blobs) {
        maybeSqlite.upsertBlobRef({
          sha256: blob.sha256,
          byteLength: blob.byteLength,
          mimeType: blob.metadata.mimeType,
          role: blob.metadata.role,
          createdAt: blob.metadata.createdAt,
        });
      }
    }
  }

  private toStorageError(err: unknown, fallbackCode: StorageError['code']): StorageError {
    if (err instanceof StorageError) {
      return err;
    }
    return new StorageError(fallbackCode, err instanceof Error ? err.message : String(err), {
      cause: err,
    });
  }
}
