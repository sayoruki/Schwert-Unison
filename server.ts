import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  ANIMATION_QA_RULE_CATALOG,
  ANIMATION_QA_VALIDATOR_VERSION,
  AnimationQAConfigBaseSchema,
  AnimationQAConfigSchema,
} from './src/animation-qa/index.ts';
import {
  getAnimationQAConfigFromSettings,
  listAnimationQARecordsFromSettings,
  runAndPersistAnimationQA,
  saveAnimationQAConfigInSettings,
} from './src/animation-qa/serverAnimationQA.ts';
import { ShowcasePreferencesSchema } from './src/animation-showcase/index.ts';
import {
  getShowcasePreferencesFromSettings,
  saveShowcasePreferencesInSettings,
} from './src/animation-showcase/serverShowcase.ts';
import {
  DEFAULT_PLAYGROUND_SESSION_ID,
  PlaygroundSessionRecordSchema,
} from './src/character-playground/index.ts';
import {
  buildPlaygroundCatalog,
  getOrCreatePlaygroundSessionFromSettings,
  listPlaygroundSessionsFromSettings,
  resetPlaygroundSessionInSettings,
  savePlaygroundSessionInSettings,
  verifyPlaygroundSessionDependencies,
} from './src/character-playground/serverPlayground.ts';
import {
  AnimationPlaybackConfigSchema,
  AnimationRevisionSchema,
  AnimationStudioCategorySchema,
  BUILT_IN_ANIMATION_CATEGORIES,
  DirectionalAnimationSequenceSchema,
} from './src/animation-studio/index.ts';
import {
  createAnimationAsset,
  getAnimationFromSettings,
  listAnimationsFromSettings,
  listCustomAnimationCategoriesFromSettings,
  resolveAnimationFrameSource,
  saveCustomAnimationCategoryInSettings,
  saveImmutableAnimationRevision,
  validateAnimationRevision,
} from './src/animation-studio/serverAnimations.ts';
import {
  ArtworkDescriptiveMetadataSchema,
  CreateCustomCategoryInputSchema,
  OptionalSourceAssetRefSchema,
  UpdateArtworkMetadataPayloadSchema,
} from './src/artwork-studio/index.ts';
import {
  buildArtworkCatalog,
  readDescriptiveMetadataFromSettings,
  saveCustomCategoryInSettings,
  writeDescriptiveMetadataInSettings,
} from './src/artwork-studio/serverCatalog.ts';
import {
  AlphaProfileSchema,
  AssetKindSchema,
  DirectionKeySchema,
  DirectionSchemeSchema,
  IntegerPixelPointSchema,
  IntegerPixelRectSchema,
} from './src/contracts/common.ts';
import {
  DirectionSchemeConfigSchema,
  DirectionalAnchorSchema,
  DirectionalBaselineSchema,
  DirectionalCoordinateSystemSchema,
  DirectionalPivotSchema,
  DirectionalSpriteEntrySchema,
  DirectionalSubjectKindSchema,
  MirroringPolicySchema,
} from './src/directional-sprite/index.ts';
import {
  createDirectionalSpriteSet,
  getDirectionalSpriteSetFromSettings,
  listDirectionalSpriteSetsFromSettings,
  resolveImmutableArtworkRefFromLibrary,
  updateDirectionalSpriteSet,
  validateDirectionalSpriteSet,
} from './src/directional-sprite/serverDirectional.ts';
import {
  CollisionCellOverrideSchema,
  EnvironmentObjectCategorySchema,
  EnvironmentObjectOrientationSchema,
  MapCollisionRegionSchema,
  MapElevationRegionSchema,
  MapGridConfigSchema,
  MapRampTransitionSchema,
  MapSpawnPointSchema,
  MissingProductionAssetSlotSchema,
  ModularStructureCategorySchema,
  ModularStructurePartSchema,
  PlacedObjectInstanceSchema,
  PlacedStructureInstanceSchema,
  StructureEntranceSocketSchema,
  TerrainLayerSchema,
  TerrainTileDefinitionSchema,
  compareMapRevisions,
} from './src/environment-studio/index.ts';
import {
  createEnvironmentObjectDef,
  createModularStructureDef,
  createTerrainTileSet,
  getEnvironmentObjectFromSettings,
  getModularStructureFromSettings,
  getTerrainSetFromSettings,
  listEnvironmentObjectsFromSettings,
  listModularStructuresFromSettings,
  listTerrainSetsFromSettings,
  resolveEnvironmentAssetRefFromLibrary,
  saveImmutableEnvironmentObjectRevision,
  saveImmutableModularStructureRevision,
  saveImmutableTerrainSetRevision,
  validateEnvironmentObjectRevision,
  validateModularStructureRevision,
  validateTerrainTileSetRevision,
} from './src/environment-studio/serverEnvironment.ts';
import {
  bindMapAssetSlot,
  createEnvironmentMapProject,
  getEnvironmentMapFromSettings,
  listEnvironmentMapsFromSettings,
  saveImmutableMapRevision,
  verifyMapRevisionDependencies,
} from './src/environment-studio/serverMaps.ts';
import {
  DepthAnchorSchema,
  ElevationMetadataSchema,
  GroundAnchorSchema,
  OverlapFadeBehaviorSchema,
  RenderBandSchema,
  SpatialCollisionShapeSchema,
} from './src/spatial/index.ts';
import {
  LayerBlendModeSchema,
  LayerQAConfigSchema,
  LayerReconstructionStatusSchema,
  StudioLayerRecordSchema,
  TechnicalLayerTypeSchema,
  applyMaskRectOperation,
} from './src/layer-studio/index.ts';
import { decodePngBytesNode, encodePixelBufferToPngNode } from './src/layer-studio/pngNode.ts';
import {
  createLayerProject,
  createManualLayerInProject,
  deleteWorkingLayerFromProject,
  duplicateLayerInProject,
  extractRegionIntoLayer,
  getLayerProjectFromSettings,
  listLayerProjectsFromSettings,
  persistLayerProjectInSettings,
  runAndPersistLayerQA,
  saveCompositeArtworkToLibrary,
  saveLayerToLibrary,
  updateLayerPixelsInProject,
} from './src/layer-studio/serverLayers.ts';
import { LibraryQueryService, LibraryWorkflowService } from './src/library/index.ts';
import {
  type LocalStorageRuntimeBundle,
  SaveArchiveService,
  type StorageError,
  type StorageErrorCode,
  assertValidSha256Hex,
  createLocalStorageAdapters,
  hasPngSignature,
  inspectStorageConfigSafely,
  parseMultipartArchiveUpload,
  parsePngDimensions,
  resolveStorageConfig,
} from './src/storage/index.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ExportRequestSchema = z.object({
  password: z.string().min(1, 'Encryption password is required'),
});

const InspectRequestSchema = z.object({
  archiveBase64: z.string().min(1, 'Save archive data is required'),
  password: z.string().min(1, 'Decryption password is required'),
});

const RestoreRequestSchema = z.object({
  archiveBase64: z.string().min(1, 'Save archive data is required'),
  password: z.string().min(1, 'Decryption password is required'),
  confirmReplace: z.literal(true, {
    message: 'Explicit restoration confirmation is required',
  }),
});

const AssetSearchQuerySchema = z.object({
  assetId: z.string().min(1).optional(),
  assetKind: AssetKindSchema.optional(),
  logicalCategory: z.string().min(1).optional(),
  slugPrefix: z.string().min(1).optional(),
  slugContains: z.string().min(1).optional(),
  editorialStatus: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'REVOKED']).optional(),
  technicalValidationStatus: z.enum(['PENDING', 'PASSED', 'FAILED']).optional(),
  onlyWithPreferredVersion: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  limit: z.coerce.number().int().min(1).max(1000).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const CreateOriginalPngAssetSchema = z
  .object({
    slug: z.string().trim().min(1).max(128),
    assetKind: AssetKindSchema,
    logicalCategory: z.string().trim().min(1).max(128),
    pngBase64: z.string().min(1).optional(),
    alphaProfile: AlphaProfileSchema.optional(),
    authorId: z.string().trim().min(1).max(128).optional(),
    sourceFileOriginalName: z.string().trim().min(1).max(255).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
    notes: z.string().max(2000).optional(),
    displayName: z.string().trim().min(1).max(160).optional(),
    description: z.string().max(4000).optional(),
    sourceAttribution: z.string().max(1000).optional(),
    customMetadata: z.record(z.string().trim().min(1).max(64), z.string().max(1000)).optional(),
    sourceAssetRef: OptionalSourceAssetRefSchema.optional(),
  })
  .superRefine((val, ctx) => {
    if (!val.pngBase64 && !val.sourceAssetRef) {
      ctx.addIssue({
        code: 'custom',
        path: ['pngBase64'],
        message: 'Either pngBase64 or sourceAssetRef is required',
      });
    }
  });

const SavePixelEditSchema = z.object({
  parentVersionId: z.string().trim().min(1).max(128),
  pngBase64: z.string().min(1, 'Edited PNG data is required'),
  alphaProfile: AlphaProfileSchema.optional(),
  versionClass: z.enum(['WORKING_COPY', 'CANDIDATE', 'SNAPSHOT']).optional(),
  semver: z.string().trim().min(1).max(64).optional(),
  authorId: z.string().trim().min(1).max(128).optional(),
  sourceFileOriginalName: z.string().trim().min(1).max(255).optional(),
  notes: z.string().max(2000).optional(),
  setAsPreferred: z.boolean().optional(),
});

const CreateLayerProjectSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  sourceAssetId: z.string().trim().min(1).max(128).optional(),
  sourceVersionId: z.string().trim().min(1).max(128).optional(),
  width: z.coerce.number().int().min(1).max(2048).optional(),
  height: z.coerce.number().int().min(1).max(2048).optional(),
  declaredDirections: z.array(DirectionKeySchema).max(32).optional(),
});

const PatchLayerProjectSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  activeDirectionKey: DirectionKeySchema.optional(),
  declaredDirections: z.array(DirectionKeySchema).min(1).max(32).optional(),
  editorialStatus: z.enum(['PENDING', 'APPROVED', 'REJECTED']).optional(),
  qaConfig: LayerQAConfigSchema.partial().optional(),
  layers: z.array(StudioLayerRecordSchema).max(256).optional(),
});

const CreateManualLayerSchema = z.object({
  name: z.string().trim().min(1).max(120),
  logicalCategory: z.string().trim().min(1).max(128),
  technicalLayerType: TechnicalLayerTypeSchema.optional(),
  width: z.coerce.number().int().min(1).max(2048).optional(),
  height: z.coerce.number().int().min(1).max(2048).optional(),
  alphaProfile: AlphaProfileSchema.optional(),
  blendMode: LayerBlendModeSchema.optional(),
  position: IntegerPixelPointSchema.optional(),
  reconstructionStatus: LayerReconstructionStatusSchema.optional(),
  notes: z.string().max(2000).optional(),
  pngBase64: z.string().min(1).optional(),
});

const ExtractLayerRegionSchema = z.object({
  sourceLayerId: z.string().trim().min(1).max(128),
  rect: IntegerPixelRectSchema,
  newLayerName: z.string().trim().min(1).max(120),
  logicalCategory: z.string().trim().min(1).max(128),
  technicalLayerType: TechnicalLayerTypeSchema.optional(),
  clearFromSourceLayer: z.boolean().optional(),
  createUnderlayReconstructionLayer: z.boolean().optional(),
  reconstructionLabel: z.string().trim().min(1).max(120).optional(),
  notes: z.string().max(2000).optional(),
});

const UpdateLayerPixelsSchema = z.object({
  pngBase64: z.string().min(1, 'Edited layer PNG data is required'),
  alphaProfile: AlphaProfileSchema.optional(),
  reconstructionStatus: LayerReconstructionStatusSchema.optional(),
  derivationOperation: z.enum(['pixel_edit', 'occluded_reconstruction', 'layer_separation']).optional(),
  notes: z.string().max(2000).optional(),
});

const MaskLayerOperationSchema = z.object({
  rect: IntegerPixelRectSchema,
  mode: z.enum(['keep_inside', 'clear_inside']),
  notes: z.string().max(2000).optional(),
});

const SaveLayerToLibrarySchema = z.object({
  slug: z.string().trim().min(1).max(128).optional(),
  displayName: z.string().trim().min(1).max(160).optional(),
  assetKind: AssetKindSchema.optional(),
  logicalCategory: z.string().trim().min(1).max(128).optional(),
  tags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
  description: z.string().max(4000).optional(),
  sourceAttribution: z.string().max(1000).optional(),
  notes: z.string().max(2000).optional(),
  saveMode: z.enum(['auto', 'new_asset', 'append_version']).optional(),
});

const SaveCompositeToLibrarySchema = z.object({
  slug: z.string().trim().min(1).max(128),
  displayName: z.string().trim().min(1).max(160).optional(),
  assetKind: AssetKindSchema.optional(),
  logicalCategory: z.string().trim().min(1).max(128).optional(),
  directionKey: DirectionKeySchema.optional(),
  tags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
  description: z.string().max(4000).optional(),
  notes: z.string().max(2000).optional(),
});

const CreateDirectionalSpriteSchema = z.object({
  title: z.string().trim().min(1).max(160),
  slug: z.string().trim().min(1).max(128).optional(),
  subjectKind: DirectionalSubjectKindSchema.optional(),
  logicalCategory: z.string().trim().min(1).max(128).optional(),
  schemeKind: DirectionSchemeSchema.optional(),
  directionScheme: DirectionSchemeConfigSchema.optional(),
  initialSourceAssetId: z.string().trim().min(1).max(128).optional(),
  initialSourceVersionId: z.string().trim().min(1).max(128).optional(),
  initialAssignDirectionId: z.string().trim().min(1).max(32).optional(),
  pivot: DirectionalPivotSchema.nullable().optional(),
  baseline: DirectionalBaselineSchema.nullable().optional(),
  coordinateSystem: DirectionalCoordinateSystemSchema.partial().optional(),
  mirroringPolicy: MirroringPolicySchema.partial().optional(),
  authorId: z.string().trim().min(1).max(128).optional(),
  notes: z.string().max(2000).optional(),
});

const PatchDirectionalSpriteSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  subjectKind: DirectionalSubjectKindSchema.optional(),
  logicalCategory: z.string().trim().min(1).max(128).optional(),
  directionScheme: DirectionSchemeConfigSchema.optional(),
  coordinateSystem: DirectionalCoordinateSystemSchema.optional(),
  pivot: DirectionalPivotSchema.nullable().optional(),
  baseline: DirectionalBaselineSchema.nullable().optional(),
  anchors: z.array(DirectionalAnchorSchema).optional(),
  mirroringPolicy: MirroringPolicySchema.optional(),
  directions: z.record(z.string(), DirectionalSpriteEntrySchema).optional(),
  notes: z.string().max(2000).optional(),
  operation: z.enum(['update', 'assign_artwork', 'configure_mirror', 'update_alignment']).optional(),
  revisionSummary: z.string().trim().min(1).max(500).optional(),
  authorId: z.string().trim().min(1).max(128).optional(),
});

const ResolveDirectionalArtworkRefSchema = z.object({
  assetId: z.string().trim().min(1).max(128),
  versionId: z.string().trim().min(1).max(128).optional(),
  sourceRegion: IntegerPixelRectSchema.nullable().optional(),
});

const CreateCustomAnimationCategorySchema = z.object({
  label: z.string().trim().min(1).max(80),
  description: z.string().max(300).optional(),
});

const ResolveAnimationFrameRefSchema = z.discriminatedUnion('refKind', [
  z.object({
    refKind: z.literal('library_asset'),
    assetId: z.string().trim().min(1).max(128),
    versionId: z.string().trim().min(1).max(128).optional(),
    sourceRegion: IntegerPixelRectSchema.nullable().optional(),
  }),
  z.object({
    refKind: z.literal('directional_sprite'),
    spriteSetId: z.string().trim().min(1).max(128),
    directionId: z.string().trim().min(1).max(32),
  }),
]);

const CreateAnimationSchema = z.object({
  title: z.string().trim().min(1).max(160),
  slug: z.string().trim().min(1).max(128).optional(),
  subjectKind: DirectionalSubjectKindSchema.optional(),
  category: AnimationStudioCategorySchema.optional(),
  customCategoryId: z.string().trim().min(1).max(64).nullable().optional(),
  customCategoryLabel: z.string().trim().min(1).max(80).nullable().optional(),
  schemeKind: DirectionSchemeSchema.optional(),
  directionScheme: DirectionSchemeConfigSchema.optional(),
  linkedSpriteSetId: z.string().trim().min(1).max(128).nullable().optional(),
  seedFramesFromLinkedSprite: z.boolean().optional(),
  playbackConfig: AnimationPlaybackConfigSchema.partial().optional(),
  sequences: z.record(z.string(), DirectionalAnimationSequenceSchema).optional(),
  notes: z.string().max(2000).optional(),
  authorId: z.string().trim().min(1).max(128).optional(),
});

const SaveAnimationRevisionSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  subjectKind: DirectionalSubjectKindSchema.optional(),
  category: AnimationStudioCategorySchema.optional(),
  customCategoryId: z.string().trim().min(1).max(64).nullable().optional(),
  customCategoryLabel: z.string().trim().min(1).max(80).nullable().optional(),
  parentRevisionId: z.string().trim().min(1).max(128).nullable().optional(),
  operation: AnimationRevisionSchema.shape.operation.optional(),
  summary: z.string().trim().min(1).max(500).optional(),
  directionScheme: DirectionSchemeConfigSchema,
  linkedSpriteSetId: z.string().trim().min(1).max(128).nullable().optional(),
  linkedSpriteRevision: z.number().int().positive().nullable().optional(),
  playbackConfig: AnimationPlaybackConfigSchema,
  sequences: z.record(z.string(), DirectionalAnimationSequenceSchema),
  notes: z.string().max(2000).optional(),
  authorId: z.string().trim().min(1).max(128).optional(),
});

export interface StudioServerOptions {
  env?: Record<string, string | undefined>;
  studioBundle?: LocalStorageRuntimeBundle;
  maxUploadArchiveBytes?: number;
}

function httpStatusForStorageError(code: StorageErrorCode, details?: Record<string, unknown>): number {
  if (details && typeof details.statusCode === 'number') {
    return details.statusCode;
  }
  switch (code) {
    case 'DECRYPTION_FAILED':
      return 401;
    case 'ASSET_NOT_FOUND':
    case 'VERSION_NOT_FOUND':
    case 'BLOB_NOT_FOUND':
      return 404;
    case 'VALIDATION_CONTRACT_ERROR':
    case 'PATH_SAFETY_VIOLATION':
    case 'ARCHIVE_CORRUPTED':
    case 'ARCHIVE_UNSUPPORTED_VERSION':
    case 'ARCHIVE_VALIDATION_FAILED':
      return 400;
    case 'IMMUTABLE_BLOB_CONFLICT':
    case 'IMMUTABLE_VERSION_CONFLICT':
    case 'VERSION_ALREADY_SUPERSEDED':
    case 'CONSISTENCY_VIOLATION':
      return 409;
    case 'CLOUD_BACKEND_WITHDRAWN':
    case 'EPHEMERAL_STORAGE_FORBIDDEN':
    case 'STORAGE_UNAVAILABLE':
      return 503;
    default:
      return 500;
  }
}

function sendStorageError(res: Response, err: StorageError): void {
  res.status(httpStatusForStorageError(err.code, err.details)).json({
    ok: false,
    error: {
      code: err.code,
      message: err.message,
    },
  });
}

function decodeArchiveBase64(archiveBase64: string): Uint8Array | null {
  const cleaned = archiveBase64.replace(/\s+/g, '');
  if (!cleaned) {
    return null;
  }
  const buf = Buffer.from(cleaned, 'base64');
  if (buf.byteLength === 0) {
    return null;
  }
  return new Uint8Array(buf);
}

function decodeStrictBase64Png(rawBase64: string): Uint8Array | null {
  const withoutPrefix = rawBase64.replace(/^data:image\/png;base64,/i, '').replace(/\s+/g, '');
  if (!withoutPrefix || withoutPrefix.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(withoutPrefix)) {
    return null;
  }
  const buf = Buffer.from(withoutPrefix, 'base64');
  if (buf.byteLength === 0) {
    return null;
  }
  const bytes = new Uint8Array(buf);
  if (!hasPngSignature(bytes) || !parsePngDimensions(bytes)) {
    return null;
  }
  return bytes;
}

export function createStudioServerApp(options?: StudioServerOptions) {
  const app = express();
  app.use(express.json({ limit: '100mb' }));

  const envSource = options?.env ?? process.env;
  let cachedBundle: LocalStorageRuntimeBundle | null = options?.studioBundle ?? null;
  const ownsBundle = !options?.studioBundle;
  const saveService = new SaveArchiveService();

  const getBundle = (): LocalStorageRuntimeBundle => {
    if (cachedBundle) {
      return cachedBundle;
    }
    const config = resolveStorageConfig(envSource);
    cachedBundle = createLocalStorageAdapters(config);
    return cachedBundle;
  };

  app.locals.closeStudioStorage = () => {
    if (ownsBundle && cachedBundle) {
      cachedBundle.close();
      cachedBundle = null;
    }
  };

  app.get('/api/health', (_req, res) => {
    const storageDiagnostic = inspectStorageConfigSafely(envSource);
    res.json({
      ok: true,
      service: 'rpg-gen2-studio-server',
      milestone: 'M2-Stage-4',
      storageConfig: {
        valid: storageDiagnostic.valid,
        executionMode: storageDiagnostic.executionMode,
        storageBackend: storageDiagnostic.storageBackend,
        isCloudRunEnvironment: storageDiagnostic.isCloudRunEnvironment,
        durableAcrossDeployments: storageDiagnostic.durableAcrossDeployments,
        ephemeralWarning: storageDiagnostic.ephemeralWarning,
        errorCode: storageDiagnostic.errorCode ?? null,
        errorMessage: storageDiagnostic.errorMessage ?? null,
      },
    });
  });

  app.get('/api/library/summary', async (_req, res) => {
    try {
      const bundle = getBundle();
      const health = await bundle.repository.healthCheck();
      if (!health.ok) {
        sendStorageError(res, health.error);
        return;
      }
      const consistency = await bundle.coordinator.auditConsistency();
      if (!consistency.ok) {
        sendStorageError(res, consistency.error);
        return;
      }
      const summary = bundle.repository.getSummaryStats();

      res.json({
        ok: true,
        storageConfig: {
          executionMode: bundle.config.executionMode,
          storageBackend: bundle.config.storageBackend,
          isCloudRunEnvironment: bundle.config.isCloudRunEnvironment,
          durableAcrossDeployments: bundle.config.durableAcrossDeployments,
          ephemeralWarning: bundle.config.ephemeralWarning,
        },
        summary,
        consistency: consistency.value,
        health: health.value,
      });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to read library summary',
        },
      });
    }
  });

  // --- Stage 4E Library Query & Inspection Routes ---

  app.get('/api/library/assets', async (req, res) => {
    const parsed = AssetSearchQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid asset search query',
        },
      });
      return;
    }

    try {
      const bundle = getBundle();
      const querySvc = new LibraryQueryService({
        repository: bundle.repository,
        blobStore: bundle.blobStore,
      });
      const result = await querySvc.searchAssets(parsed.data);
      if (!result.ok) {
        sendStorageError(res, result.error);
        return;
      }
      res.json({ ok: true, assets: result.value });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to query library assets',
        },
      });
    }
  });

  app.get('/api/library/assets/:assetId', async (req, res) => {
    try {
      const bundle = getBundle();
      const querySvc = new LibraryQueryService({
        repository: bundle.repository,
        blobStore: bundle.blobStore,
      });
      const details = await querySvc.getAssetDetails({ assetId: req.params.assetId });
      if (!details.ok) {
        sendStorageError(res, details.error);
        return;
      }
      if (!details.value) {
        res.status(404).json({
          ok: false,
          error: {
            code: 'ASSET_NOT_FOUND',
            message: `Asset "${req.params.assetId}" not found`,
          },
        });
        return;
      }

      const settings = bundle.repository.getAllSettings();
      const descriptiveMetadata = readDescriptiveMetadataFromSettings(
        settings,
        details.value.asset.assetId,
        details.value.asset.slug,
        details.value.asset.updatedAt,
      );
      const blobRefsBySha = new Map(bundle.repository.listBlobRefs().map((r) => [r.sha256, r.role]));
      const versionBlobRoles: Record<string, string | null> = {};
      for (const ver of details.value.versions) {
        const sha = ver.versionRelationships.sourceBlobSha256;
        if (!(sha in versionBlobRoles)) {
          const fromDb = blobRefsBySha.get(sha);
          if (fromDb) {
            versionBlobRoles[sha] = fromDb;
          } else {
            const metaRes = await bundle.blobStore.getBlobMetadata(sha);
            versionBlobRoles[sha] = metaRes.ok ? (metaRes.value?.role ?? null) : null;
          }
        }
      }

      res.json({
        ok: true,
        ...details.value,
        descriptiveMetadata,
        versionBlobRoles,
      });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to fetch asset details',
        },
      });
    }
  });

  app.get('/api/library/assets/:assetId/provenance', async (req, res) => {
    try {
      const bundle = getBundle();
      const querySvc = new LibraryQueryService({
        repository: bundle.repository,
        blobStore: bundle.blobStore,
      });
      const prov = await querySvc.inspectAssetProvenance(req.params.assetId);
      if (!prov.ok) {
        sendStorageError(res, prov.error);
        return;
      }
      res.json({ ok: true, provenance: prov.value });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to inspect provenance',
        },
      });
    }
  });

  app.get('/api/library/audit/references', async (_req, res) => {
    try {
      const bundle = getBundle();
      const querySvc = new LibraryQueryService({
        repository: bundle.repository,
        blobStore: bundle.blobStore,
      });
      const audit = await querySvc.auditLibraryReferences();
      if (!audit.ok) {
        sendStorageError(res, audit.error);
        return;
      }
      res.json({ ok: true, audit: audit.value });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Reference audit failed',
        },
      });
    }
  });

  app.get('/api/library/packages/:packageId', async (req, res) => {
    try {
      const bundle = getBundle();
      const pkgRes = await bundle.repository.getDeploymentPackage(req.params.packageId);
      if (!pkgRes.ok) {
        sendStorageError(res, pkgRes.error);
        return;
      }
      if (!pkgRes.value) {
        res.status(404).json({
          ok: false,
          error: {
            code: 'VERSION_NOT_FOUND',
            message: `Deployment package "${req.params.packageId}" not found`,
          },
        });
        return;
      }
      const querySvc = new LibraryQueryService({
        repository: bundle.repository,
        blobStore: bundle.blobStore,
      });
      const depsRes = await querySvc.inspectPackageDependencies(req.params.packageId);
      if (!depsRes.ok) {
        sendStorageError(res, depsRes.error);
        return;
      }
      res.json({
        ok: true,
        package: pkgRes.value,
        dependencyInspection: depsRes.value,
      });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to fetch deployment package',
        },
      });
    }
  });

  // --- M3 Stage 1 Pixel Editor Blob Read & Non-Destructive Save Routes ---

  app.get('/api/library/blobs/:sha256', async (req, res) => {
    try {
      const sha256 = assertValidSha256Hex(req.params.sha256);
      const bundle = getBundle();
      const blobRes = await bundle.blobStore.getBlob(sha256);
      if (!blobRes.ok) {
        sendStorageError(res, blobRes.error);
        return;
      }
      const mimeType =
        blobRes.value.metadata.mimeType === 'image/png' ||
        blobRes.value.metadata.mimeType === 'application/json'
          ? blobRes.value.metadata.mimeType
          : 'application/octet-stream';
      res.setHeader('Content-Type', mimeType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.send(Buffer.from(blobRes.value.bytes));
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to read library blob',
        },
      });
    }
  });

  app.post('/api/library/assets', async (req, res) => {
    const parsed = CreateOriginalPngAssetSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid asset creation payload',
        },
      });
      return;
    }

    let pngBytes: Uint8Array | null = null;
    if (parsed.data.pngBase64) {
      pngBytes = decodeStrictBase64Png(parsed.data.pngBase64);
      if (!pngBytes) {
        res.status(400).json({
          ok: false,
          error: {
            code: 'VALIDATION_CONTRACT_ERROR',
            message: 'Payload must contain a valid base64-encoded PNG image with IHDR dimensions',
          },
        });
        return;
      }
    }

    const descriptiveParse = ArtworkDescriptiveMetadataSchema.safeParse({
      displayName: parsed.data.displayName,
      description: parsed.data.description ?? '',
      sourceAttribution: parsed.data.sourceAttribution ?? '',
      customMetadata: parsed.data.customMetadata ?? {},
    });
    if (!descriptiveParse.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: descriptiveParse.error.issues[0]?.message ?? 'Invalid descriptive artwork metadata',
        },
      });
      return;
    }

    try {
      const bundle = getBundle();
      if (!pngBytes && parsed.data.sourceAssetRef) {
        const srcVerRes = await bundle.repository.getVersion(
          parsed.data.sourceAssetRef.assetId,
          parsed.data.sourceAssetRef.versionId,
        );
        if (!srcVerRes.ok) {
          sendStorageError(res, srcVerRes.error);
          return;
        }
        if (!srcVerRes.value) {
          res.status(404).json({
            ok: false,
            error: {
              code: 'VERSION_NOT_FOUND',
              message: `Source version "${parsed.data.sourceAssetRef.assetId}:${parsed.data.sourceAssetRef.versionId}" not found`,
            },
          });
          return;
        }
        const srcBlobRes = await bundle.blobStore.getBlob(
          srcVerRes.value.versionRelationships.sourceBlobSha256,
        );
        if (!srcBlobRes.ok) {
          sendStorageError(res, srcBlobRes.error);
          return;
        }
        pngBytes = srcBlobRes.value.bytes;
      }

      if (!pngBytes || !hasPngSignature(pngBytes) || !parsePngDimensions(pngBytes)) {
        res.status(400).json({
          ok: false,
          error: {
            code: 'VALIDATION_CONTRACT_ERROR',
            message: 'Payload must resolve to a valid PNG image with IHDR dimensions',
          },
        });
        return;
      }

      const workflow = new LibraryWorkflowService({
        repository: bundle.repository,
        blobStore: bundle.blobStore,
      });
      const created = await workflow.createOriginalPngAsset({
        slug: parsed.data.slug,
        assetKind: parsed.data.assetKind,
        logicalCategory: parsed.data.logicalCategory,
        pngBytes,
        alphaProfile: parsed.data.alphaProfile,
        authorId: parsed.data.authorId,
        sourceFileOriginalName: parsed.data.sourceFileOriginalName,
        tags: parsed.data.tags,
        notes: parsed.data.notes,
        compositeSourceRefs: parsed.data.sourceAssetRef
          ? [{ assetId: parsed.data.sourceAssetRef.assetId, versionId: parsed.data.sourceAssetRef.versionId }]
          : undefined,
      });
      if (!created.ok) {
        sendStorageError(res, created.error);
        return;
      }

      let descriptiveMetadata = {
        displayName: parsed.data.displayName ?? created.value.asset.slug,
        description: descriptiveParse.data.description,
        sourceAttribution: descriptiveParse.data.sourceAttribution,
        customMetadata: descriptiveParse.data.customMetadata,
        updatedAt: created.value.asset.updatedAt,
      };
      if (
        parsed.data.displayName !== undefined ||
        parsed.data.description !== undefined ||
        parsed.data.sourceAttribution !== undefined ||
        parsed.data.customMetadata !== undefined
      ) {
        const savedMeta = writeDescriptiveMetadataInSettings(
          bundle.repository,
          created.value.asset.assetId,
          {
            ...descriptiveParse.data,
            updatedAt: created.value.asset.updatedAt,
          },
        );
        descriptiveMetadata = {
          displayName: savedMeta.displayName ?? created.value.asset.slug,
          description: savedMeta.description,
          sourceAttribution: savedMeta.sourceAttribution,
          customMetadata: savedMeta.customMetadata,
          updatedAt: savedMeta.updatedAt,
        };
      }

      res.status(201).json({
        ok: true,
        asset: created.value.asset,
        version: created.value.version,
        storedBlobs: created.value.storedBlobs,
        descriptiveMetadata,
      });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to create PNG asset',
        },
      });
    }
  });

  // --- M3 Stage 2 Artwork Studio Routes ---

  app.get('/api/library/artwork/catalog', async (_req, res) => {
    try {
      const bundle = getBundle();
      const catalog = await buildArtworkCatalog({
        repository: bundle.repository,
        blobStore: bundle.blobStore,
      });
      if (!catalog.ok) {
        sendStorageError(res, catalog.error);
        return;
      }
      res.json({ ok: true, ...catalog.value });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to load Artwork Studio catalog',
        },
      });
    }
  });

  app.post('/api/library/artwork/categories', (req, res) => {
    const parsed = CreateCustomCategoryInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid custom artwork category payload',
        },
      });
      return;
    }

    try {
      const bundle = getBundle();
      const saved = saveCustomCategoryInSettings(bundle.repository, parsed.data);
      if (!saved.ok) {
        sendStorageError(res, saved.error);
        return;
      }
      res.status(201).json({
        ok: true,
        category: saved.value.category,
        categories: saved.value.categories,
      });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to save custom artwork category',
        },
      });
    }
  });

  app.patch('/api/library/assets/:assetId/metadata', async (req, res) => {
    const parsed = UpdateArtworkMetadataPayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid artwork metadata update payload',
        },
      });
      return;
    }

    try {
      const bundle = getBundle();
      const existingRes = await bundle.repository.getAssetById(req.params.assetId);
      if (!existingRes.ok) {
        sendStorageError(res, existingRes.error);
        return;
      }
      if (!existingRes.value) {
        res.status(404).json({
          ok: false,
          error: {
            code: 'ASSET_NOT_FOUND',
            message: `Asset "${req.params.assetId}" not found`,
          },
        });
        return;
      }

      const settings = bundle.repository.getAllSettings();
      const currentDescriptive = readDescriptiveMetadataFromSettings(
        settings,
        existingRes.value.assetId,
        existingRes.value.slug,
        existingRes.value.updatedAt,
      );
      const updatedAt = new Date().toISOString();
      const nextDescriptiveCandidate = ArtworkDescriptiveMetadataSchema.safeParse({
        displayName: parsed.data.displayName ?? currentDescriptive.displayName,
        description: parsed.data.description ?? currentDescriptive.description,
        sourceAttribution: parsed.data.sourceAttribution ?? currentDescriptive.sourceAttribution,
        customMetadata: parsed.data.customMetadata ?? currentDescriptive.customMetadata,
        updatedAt,
      });
      if (!nextDescriptiveCandidate.success) {
        res.status(400).json({
          ok: false,
          error: {
            code: 'VALIDATION_CONTRACT_ERROR',
            message:
              nextDescriptiveCandidate.error.issues[0]?.message ??
              'Invalid descriptive metadata fields',
          },
        });
        return;
      }

      const workflow = new LibraryWorkflowService({
        repository: bundle.repository,
        blobStore: bundle.blobStore,
      });
      const updatedAsset = await workflow.updateAssetMetadata(req.params.assetId, {
        slug: parsed.data.slug,
        assetKind: parsed.data.assetKind,
        logicalCategory: parsed.data.logicalCategory,
        tags: parsed.data.tags,
        updatedAt,
      });
      if (!updatedAsset.ok) {
        sendStorageError(res, updatedAsset.error);
        return;
      }

      const savedMeta = writeDescriptiveMetadataInSettings(
        bundle.repository,
        req.params.assetId,
        nextDescriptiveCandidate.data,
      );

      res.json({
        ok: true,
        asset: updatedAsset.value,
        descriptiveMetadata: {
          displayName: savedMeta.displayName ?? updatedAsset.value.slug,
          description: savedMeta.description,
          sourceAttribution: savedMeta.sourceAttribution,
          customMetadata: savedMeta.customMetadata,
          updatedAt: savedMeta.updatedAt,
        },
      });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to update artwork metadata',
        },
      });
    }
  });

  app.post('/api/library/assets/:assetId/versions/pixel-edit', async (req, res) => {
    const parsed = SavePixelEditSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid pixel-edit save payload',
        },
      });
      return;
    }

    const pngBytes = decodeStrictBase64Png(parsed.data.pngBase64);
    if (!pngBytes) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: 'Payload must contain a valid base64-encoded PNG image with IHDR dimensions',
        },
      });
      return;
    }

    try {
      const bundle = getBundle();
      const workflow = new LibraryWorkflowService({
        repository: bundle.repository,
        blobStore: bundle.blobStore,
      });
      const saved = await workflow.savePixelEditVersion({
        assetId: req.params.assetId,
        parentVersionId: parsed.data.parentVersionId,
        pngBytes,
        alphaProfile: parsed.data.alphaProfile,
        versionClass: parsed.data.versionClass,
        semver: parsed.data.semver,
        authorId: parsed.data.authorId,
        sourceFileOriginalName: parsed.data.sourceFileOriginalName,
        notes: parsed.data.notes,
        setAsPreferred: parsed.data.setAsPreferred,
      });
      if (!saved.ok) {
        sendStorageError(res, saved.error);
        return;
      }
      res.status(201).json({
        ok: true,
        asset: saved.value.asset,
        version: saved.value.version,
        storedBlobs: saved.value.storedBlobs,
      });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to save derived pixel-edit version',
        },
      });
    }
  });

  // --- M3 Stage 3 Artwork Layer Studio Routes ---

  app.get('/api/layer-studio/projects', (_req, res) => {
    try {
      const bundle = getBundle();
      const projects = listLayerProjectsFromSettings(bundle.repository);
      res.json({ ok: true, projects });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to list Layer Studio projects',
        },
      });
    }
  });

  app.post('/api/layer-studio/projects', async (req, res) => {
    const parsed = CreateLayerProjectSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid Layer Studio project creation payload',
        },
      });
      return;
    }

    try {
      const bundle = getBundle();
      const created = await createLayerProject(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        parsed.data,
      );
      if (!created.ok) {
        sendStorageError(res, created.error);
        return;
      }
      res.status(201).json({ ok: true, project: created.value });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to create Layer Studio project',
        },
      });
    }
  });

  app.get('/api/layer-studio/projects/:projectId', (req, res) => {
    try {
      const bundle = getBundle();
      const projRes = getLayerProjectFromSettings(bundle.repository, req.params.projectId);
      if (!projRes.ok) {
        sendStorageError(res, projRes.error);
        return;
      }
      res.json({ ok: true, project: projRes.value });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to fetch Layer Studio project',
        },
      });
    }
  });

  app.patch('/api/layer-studio/projects/:projectId', (req, res) => {
    const parsed = PatchLayerProjectSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid Layer Studio project update payload',
        },
      });
      return;
    }

    try {
      const bundle = getBundle();
      const existingRes = getLayerProjectFromSettings(bundle.repository, req.params.projectId);
      if (!existingRes.ok) {
        sendStorageError(res, existingRes.error);
        return;
      }

      const existing = existingRes.value;
      const now = new Date().toISOString();
      const nextDirections = parsed.data.declaredDirections
        ? Array.from(new Set(['NONE', ...parsed.data.declaredDirections]))
        : existing.declaredDirections;

      const nextActiveDirection =
        parsed.data.activeDirectionKey && !nextDirections.includes(parsed.data.activeDirectionKey)
          ? existing.activeDirectionKey
          : parsed.data.activeDirectionKey ?? existing.activeDirectionKey;

      const updated = persistLayerProjectInSettings(bundle.repository, {
        ...existing,
        title: parsed.data.title ?? existing.title,
        declaredDirections: nextDirections,
        activeDirectionKey: nextActiveDirection,
        editorialStatus: parsed.data.editorialStatus ?? existing.editorialStatus,
        qaConfig: parsed.data.qaConfig
          ? LayerQAConfigSchema.parse({ ...(existing.qaConfig ?? {}), ...parsed.data.qaConfig })
          : existing.qaConfig,
        layers: parsed.data.layers ?? existing.layers,
        updatedAt: now,
      });

      if (!updated.ok) {
        sendStorageError(res, updated.error);
        return;
      }
      res.json({ ok: true, project: updated.value });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to update Layer Studio project',
        },
      });
    }
  });

  app.post('/api/layer-studio/projects/:projectId/layers', async (req, res) => {
    const parsed = CreateManualLayerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid manual layer creation payload',
        },
      });
      return;
    }

    let pngBytes: Uint8Array | undefined;
    if (parsed.data.pngBase64) {
      const decoded = decodeStrictBase64Png(parsed.data.pngBase64);
      if (!decoded) {
        res.status(400).json({
          ok: false,
          error: {
            code: 'VALIDATION_CONTRACT_ERROR',
            message: 'Layer payload must contain a valid base64-encoded PNG image with IHDR dimensions',
          },
        });
        return;
      }
      pngBytes = decoded;
    }

    try {
      const bundle = getBundle();
      const created = await createManualLayerInProject(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        req.params.projectId,
        {
          name: parsed.data.name,
          logicalCategory: parsed.data.logicalCategory,
          technicalLayerType: parsed.data.technicalLayerType,
          width: parsed.data.width,
          height: parsed.data.height,
          alphaProfile: parsed.data.alphaProfile,
          blendMode: parsed.data.blendMode,
          position: parsed.data.position,
          reconstructionStatus: parsed.data.reconstructionStatus,
          notes: parsed.data.notes,
          pngBytes,
        },
      );
      if (!created.ok) {
        sendStorageError(res, created.error);
        return;
      }
      res.status(201).json({ ok: true, ...created.value });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to create working layer',
        },
      });
    }
  });

  app.post('/api/layer-studio/projects/:projectId/layers/extract', async (req, res) => {
    const parsed = ExtractLayerRegionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid layer extraction payload',
        },
      });
      return;
    }

    try {
      const bundle = getBundle();
      const extracted = await extractRegionIntoLayer(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        req.params.projectId,
        parsed.data,
      );
      if (!extracted.ok) {
        sendStorageError(res, extracted.error);
        return;
      }
      res.status(201).json({ ok: true, ...extracted.value });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to extract region into layer',
        },
      });
    }
  });

  app.post('/api/layer-studio/projects/:projectId/layers/:layerId/duplicate', async (req, res) => {
    try {
      const bundle = getBundle();
      const duplicated = await duplicateLayerInProject(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        req.params.projectId,
        req.params.layerId,
      );
      if (!duplicated.ok) {
        sendStorageError(res, duplicated.error);
        return;
      }
      res.status(201).json({ ok: true, ...duplicated.value });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to duplicate layer',
        },
      });
    }
  });

  app.post('/api/layer-studio/projects/:projectId/layers/:layerId/pixels', async (req, res) => {
    const parsed = UpdateLayerPixelsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid layer pixel update payload',
        },
      });
      return;
    }

    const pngBytes = decodeStrictBase64Png(parsed.data.pngBase64);
    if (!pngBytes) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: 'Payload must contain a valid base64-encoded PNG image with IHDR dimensions',
        },
      });
      return;
    }

    try {
      const bundle = getBundle();
      const updated = await updateLayerPixelsInProject(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        req.params.projectId,
        req.params.layerId,
        {
          pngBytes,
          alphaProfile: parsed.data.alphaProfile,
          reconstructionStatus: parsed.data.reconstructionStatus,
          derivationOperation: parsed.data.derivationOperation,
          notes: parsed.data.notes,
        },
      );
      if (!updated.ok) {
        sendStorageError(res, updated.error);
        return;
      }
      res.json({ ok: true, ...updated.value });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to update layer pixels',
        },
      });
    }
  });

  app.post('/api/layer-studio/projects/:projectId/layers/:layerId/mask-op', async (req, res) => {
    const parsed = MaskLayerOperationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid layer mask operation payload',
        },
      });
      return;
    }

    try {
      const bundle = getBundle();
      const projRes = getLayerProjectFromSettings(bundle.repository, req.params.projectId);
      if (!projRes.ok) {
        sendStorageError(res, projRes.error);
        return;
      }
      const target = projRes.value.layers.find((l) => l.layerId === req.params.layerId);
      if (!target) {
        res.status(404).json({
          ok: false,
          error: {
            code: 'ASSET_NOT_FOUND',
            message: `Layer "${req.params.layerId}" not found`,
          },
        });
        return;
      }
      if (!target.workingBlobSha256) {
        res.status(404).json({
          ok: false,
          error: {
            code: 'BLOB_NOT_FOUND',
            message: `Layer "${target.name}" has no working PNG blob`,
          },
        });
        return;
      }

      const blobRes = await bundle.blobStore.getBlob(target.workingBlobSha256);
      if (!blobRes.ok) {
        sendStorageError(res, blobRes.error);
        return;
      }
      const decoded = decodePngBytesNode(blobRes.value.bytes);
      const masked = applyMaskRectOperation(decoded, parsed.data.rect, parsed.data.mode);
      const nextPng = encodePixelBufferToPngNode(masked);

      const updated = await updateLayerPixelsInProject(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        req.params.projectId,
        req.params.layerId,
        {
          pngBytes: nextPng,
          derivationOperation: 'layer_separation',
          notes: parsed.data.notes ?? target.notes,
        },
      );
      if (!updated.ok) {
        sendStorageError(res, updated.error);
        return;
      }
      res.json({ ok: true, ...updated.value });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to apply layer mask operation',
        },
      });
    }
  });

  app.delete('/api/layer-studio/projects/:projectId/layers/:layerId', (req, res) => {
    try {
      const bundle = getBundle();
      const updated = deleteWorkingLayerFromProject(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        req.params.projectId,
        req.params.layerId,
      );
      if (!updated.ok) {
        sendStorageError(res, updated.error);
        return;
      }
      res.json({ ok: true, project: updated.value });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to remove working layer',
        },
      });
    }
  });

  app.post('/api/layer-studio/projects/:projectId/qa', async (req, res) => {
    const qaBodyParsed = z
      .object({
        qaConfig: LayerQAConfigSchema.partial().optional(),
      })
      .safeParse(req.body ?? {});
    if (!qaBodyParsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: qaBodyParsed.error.issues[0]?.message ?? 'Invalid Layer QA config payload',
        },
      });
      return;
    }

    try {
      const bundle = getBundle();
      const qaRes = await runAndPersistLayerQA(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        req.params.projectId,
        qaBodyParsed.data.qaConfig ? { qaConfig: qaBodyParsed.data.qaConfig } : undefined,
      );
      if (!qaRes.ok) {
        sendStorageError(res, qaRes.error);
        return;
      }
      res.json({ ok: true, ...qaRes.value });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to run Layer Studio QA',
        },
      });
    }
  });

  app.post(
    '/api/layer-studio/projects/:projectId/layers/:layerId/save-to-library',
    async (req, res) => {
      const parsed = SaveLayerToLibrarySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          ok: false,
          error: {
            code: 'VALIDATION_CONTRACT_ERROR',
            message: parsed.error.issues[0]?.message ?? 'Invalid save-layer payload',
          },
        });
        return;
      }

      try {
        const bundle = getBundle();
        const saved = await saveLayerToLibrary(
          { repository: bundle.repository, blobStore: bundle.blobStore },
          req.params.projectId,
          req.params.layerId,
          parsed.data,
        );
        if (!saved.ok) {
          sendStorageError(res, saved.error);
          return;
        }
        res.status(201).json({ ok: true, ...saved.value });
      } catch (err) {
        if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
          sendStorageError(res, err as StorageError);
          return;
        }
        res.status(500).json({
          ok: false,
          error: {
            code: 'STORAGE_UNAVAILABLE',
            message: err instanceof Error ? err.message : 'Unable to save layer to Library',
          },
        });
      }
    },
  );

  app.post('/api/layer-studio/projects/:projectId/save-composite', async (req, res) => {
    const parsed = SaveCompositeToLibrarySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid save-composite payload',
        },
      });
      return;
    }

    try {
      const bundle = getBundle();
      const saved = await saveCompositeArtworkToLibrary(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        req.params.projectId,
        parsed.data,
      );
      if (!saved.ok) {
        sendStorageError(res, saved.error);
        return;
      }
      res.status(201).json({ ok: true, ...saved.value });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to save composite artwork',
        },
      });
    }
  });

  // --- Save & Restore Routes (Streaming Binary + JSON Compatibility) ---

  app.post('/api/library/save/export', async (req, res) => {
    const parsed = ExportRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid export request',
        },
      });
      return;
    }

    try {
      const bundle = getBundle();
      const exportRes = await saveService.exportEncryptedSave(bundle.coordinator, parsed.data.password);
      if (!exportRes.ok) {
        sendStorageError(res, exportRes.error);
        return;
      }

      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="rpg-gen2-library-${timestamp}.rpgsave"`,
      );
      res.setHeader('X-Rpg-Save-Asset-Count', String(exportRes.value.manifest.counts.assetCount));
      res.setHeader('X-Rpg-Save-Version-Count', String(exportRes.value.manifest.counts.versionCount));
      res.setHeader('X-Rpg-Save-Blob-Count', String(exportRes.value.manifest.counts.blobCount));
      res.send(Buffer.from(exportRes.value.archiveBytes));
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Export failed',
        },
      });
    }
  });

  app.post('/api/library/save/inspect-upload', async (req, res) => {
    let upload: Awaited<ReturnType<typeof parseMultipartArchiveUpload>> | null = null;
    try {
      upload = await parseMultipartArchiveUpload(req, {
        maxFileBytes: options?.maxUploadArchiveBytes,
      });
      const password = upload.fields.password ?? '';
      if (!upload.archiveFilePath) {
        res.status(400).json({
          ok: false,
          error: {
            code: 'VALIDATION_CONTRACT_ERROR',
            message: 'Missing multipart "archive" file upload',
          },
        });
        return;
      }
      if (password.trim().length === 0) {
        res.status(400).json({
          ok: false,
          error: {
            code: 'VALIDATION_CONTRACT_ERROR',
            message: 'Decryption password is required',
          },
        });
        return;
      }

      const bundle = getBundle();
      const inspectRes = await saveService.inspectEncryptedSaveFromFile(
        upload.archiveFilePath,
        password,
        bundle.coordinator,
        { maxArchiveBytes: options?.maxUploadArchiveBytes },
      );
      if (!inspectRes.ok) {
        sendStorageError(res, inspectRes.error);
        return;
      }
      res.json({ ok: true, summary: inspectRes.value, transport: 'multipart_stream' });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Streaming inspect failed',
        },
      });
    } finally {
      upload?.cleanup();
    }
  });

  app.post('/api/library/save/restore-upload', async (req, res) => {
    let upload: Awaited<ReturnType<typeof parseMultipartArchiveUpload>> | null = null;
    try {
      upload = await parseMultipartArchiveUpload(req, {
        maxFileBytes: options?.maxUploadArchiveBytes,
      });
      const password = upload.fields.password ?? '';
      const confirmReplace = upload.fields.confirmReplace === 'true';
      if (!upload.archiveFilePath) {
        res.status(400).json({
          ok: false,
          error: {
            code: 'VALIDATION_CONTRACT_ERROR',
            message: 'Missing multipart "archive" file upload',
          },
        });
        return;
      }
      if (password.trim().length === 0) {
        res.status(400).json({
          ok: false,
          error: {
            code: 'VALIDATION_CONTRACT_ERROR',
            message: 'Decryption password is required',
          },
        });
        return;
      }
      if (!confirmReplace) {
        res.status(400).json({
          ok: false,
          error: {
            code: 'VALIDATION_CONTRACT_ERROR',
            message: 'Explicit restoration confirmation is required',
          },
        });
        return;
      }

      const bundle = getBundle();
      const restoreRes = await saveService.restoreFromEncryptedSaveFile(
        bundle.coordinator,
        upload.archiveFilePath,
        password,
        {
          checkpointsDir: bundle.config.local.checkpointsDir,
          limits: { maxArchiveBytes: options?.maxUploadArchiveBytes },
        },
      );
      if (!restoreRes.ok) {
        sendStorageError(res, restoreRes.error);
        return;
      }

      res.json({
        ok: true,
        transport: 'multipart_stream',
        restore: {
          restoredCounts: restoreRes.value.restoredCounts,
          checkpointId: path.basename(restoreRes.value.checkpointPath),
          consistency: restoreRes.value.consistency,
          restoredAt: restoreRes.value.restoredAt,
        },
      });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'RESTORATION_FAILED',
          message: err instanceof Error ? err.message : 'Streaming restore failed',
        },
      });
    } finally {
      upload?.cleanup();
    }
  });

  app.post('/api/library/save/inspect', async (req, res) => {
    const parsed = InspectRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid inspect request',
        },
      });
      return;
    }

    const archiveBytes = decodeArchiveBase64(parsed.data.archiveBase64);
    if (!archiveBytes) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'ARCHIVE_CORRUPTED',
          message: 'Uploaded .rpgsave payload is empty or invalid',
        },
      });
      return;
    }

    try {
      const bundle = getBundle();
      const inspectRes = await saveService.inspectEncryptedSave(
        archiveBytes,
        parsed.data.password,
        bundle.coordinator,
      );
      if (!inspectRes.ok) {
        sendStorageError(res, inspectRes.error);
        return;
      }
      res.json({
        ok: true,
        summary: inspectRes.value,
      });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Inspect failed',
        },
      });
    }
  });

  app.post('/api/library/save/restore', async (req, res) => {
    const parsed = RestoreRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid restore request',
        },
      });
      return;
    }

    const archiveBytes = decodeArchiveBase64(parsed.data.archiveBase64);
    if (!archiveBytes) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'ARCHIVE_CORRUPTED',
          message: 'Uploaded .rpgsave payload is empty or invalid',
        },
      });
      return;
    }

    try {
      const bundle = getBundle();
      const restoreRes = await saveService.restoreFromEncryptedSave(
        bundle.coordinator,
        archiveBytes,
        parsed.data.password,
        { checkpointsDir: bundle.config.local.checkpointsDir },
      );
      if (!restoreRes.ok) {
        sendStorageError(res, restoreRes.error);
        return;
      }

      res.json({
        ok: true,
        restore: {
          restoredCounts: restoreRes.value.restoredCounts,
          checkpointId: path.basename(restoreRes.value.checkpointPath),
          consistency: restoreRes.value.consistency,
          restoredAt: restoreRes.value.restoredAt,
        },
      });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'RESTORATION_FAILED',
          message: err instanceof Error ? err.message : 'Restore failed',
        },
      });
    }
  });

  // =========================================================================
  // M4 Stage 1: Directional Sprite Foundation Routes
  // =========================================================================

  app.get('/api/directional-sprites', (_req, res) => {
    try {
      const bundle = getBundle();
      const spriteSets = listDirectionalSpriteSetsFromSettings(bundle.repository);
      res.json({ ok: true, spriteSets });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to list directional sprite sets',
        },
      });
    }
  });

  app.get('/api/directional-sprites/:spriteSetId', async (req, res) => {
    try {
      const bundle = getBundle();
      const got = getDirectionalSpriteSetFromSettings(bundle.repository, req.params.spriteSetId);
      if (!got.ok) {
        sendStorageError(res, got.error);
        return;
      }
      const validation = await validateDirectionalSpriteSet(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        got.value,
      );
      res.json({ ok: true, spriteSet: got.value, validation });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to load directional sprite set',
        },
      });
    }
  });

  app.post('/api/directional-sprites', async (req, res) => {
    const parsed = CreateDirectionalSpriteSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid directional sprite set payload',
        },
      });
      return;
    }

    try {
      const bundle = getBundle();
      const created = await createDirectionalSpriteSet(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        parsed.data,
      );
      if (!created.ok) {
        sendStorageError(res, created.error);
        return;
      }
      res.status(201).json({ ok: true, ...created.value });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to create directional sprite set',
        },
      });
    }
  });

  app.post('/api/directional-sprites/resolve-artwork-ref', async (req, res) => {
    const parsed = ResolveDirectionalArtworkRefSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid artwork reference lookup payload',
        },
      });
      return;
    }

    try {
      const bundle = getBundle();
      const resolved = await resolveImmutableArtworkRefFromLibrary(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        parsed.data,
      );
      if (!resolved.ok) {
        sendStorageError(res, resolved.error);
        return;
      }
      res.json({ ok: true, artworkRef: resolved.value });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to resolve Library artwork ref',
        },
      });
    }
  });

  app.patch('/api/directional-sprites/:spriteSetId', async (req, res) => {
    const parsed = PatchDirectionalSpriteSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid directional sprite update payload',
        },
      });
      return;
    }

    try {
      const bundle = getBundle();
      const updated = await updateDirectionalSpriteSet(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        req.params.spriteSetId,
        parsed.data,
      );
      if (!updated.ok) {
        sendStorageError(res, updated.error);
        return;
      }
      res.json({ ok: true, ...updated.value });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to update directional sprite set',
        },
      });
    }
  });

  app.post('/api/directional-sprites/:spriteSetId/validate', async (req, res) => {
    try {
      const bundle = getBundle();
      const got = getDirectionalSpriteSetFromSettings(bundle.repository, req.params.spriteSetId);
      if (!got.ok) {
        sendStorageError(res, got.error);
        return;
      }
      const validation = await validateDirectionalSpriteSet(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        got.value,
      );
      res.json({ ok: true, spriteSet: got.value, validation });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to validate directional sprite set',
        },
      });
    }
  });

  // =========================================================================
  // M4 Stage 2: Animation Studio Foundation Routes
  // =========================================================================

  app.get('/api/animations', (_req, res) => {
    try {
      const bundle = getBundle();
      const animations = listAnimationsFromSettings(bundle.repository);
      res.json({ ok: true, animations });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to list animations',
        },
      });
    }
  });

  app.get('/api/animations/categories', (_req, res) => {
    try {
      const bundle = getBundle();
      const customCategories = listCustomAnimationCategoriesFromSettings(bundle.repository);
      res.json({
        ok: true,
        builtInCategories: BUILT_IN_ANIMATION_CATEGORIES,
        customCategories,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to load animation categories',
        },
      });
    }
  });

  app.post('/api/animations/categories', (req, res) => {
    const parsed = CreateCustomAnimationCategorySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid custom animation category payload',
        },
      });
      return;
    }
    try {
      const bundle = getBundle();
      const saved = saveCustomAnimationCategoryInSettings(bundle.repository, parsed.data);
      if (!saved.ok) {
        sendStorageError(res, saved.error);
        return;
      }
      res.status(201).json({
        ok: true,
        category: saved.value.category,
        customCategories: saved.value.categories,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to save custom animation category',
        },
      });
    }
  });

  app.post('/api/animations/resolve-frame-ref', async (req, res) => {
    const parsed = ResolveAnimationFrameRefSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid frame reference lookup payload',
        },
      });
      return;
    }
    try {
      const bundle = getBundle();
      const resolved = await resolveAnimationFrameSource(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        parsed.data,
      );
      if (!resolved.ok) {
        sendStorageError(res, resolved.error);
        return;
      }
      res.json({ ok: true, sourceRef: resolved.value });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to resolve animation frame ref',
        },
      });
    }
  });

  app.get('/api/animations/:animationId', async (req, res) => {
    try {
      const bundle = getBundle();
      const got = getAnimationFromSettings(bundle.repository, req.params.animationId);
      if (!got.ok) {
        sendStorageError(res, got.error);
        return;
      }
      const activeRev =
        got.value.revisions.find((r) => r.revisionId === got.value.currentRevisionId) ??
        got.value.revisions[got.value.revisions.length - 1];
      const validation = await validateAnimationRevision(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        activeRev,
      );
      res.json({ ok: true, animation: got.value, validation });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to load animation',
        },
      });
    }
  });

  app.post('/api/animations', async (req, res) => {
    const parsed = CreateAnimationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid animation creation payload',
        },
      });
      return;
    }
    try {
      const bundle = getBundle();
      const created = await createAnimationAsset(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        parsed.data,
      );
      if (!created.ok) {
        sendStorageError(res, created.error);
        return;
      }
      res.status(201).json({ ok: true, ...created.value });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to create animation',
        },
      });
    }
  });

  app.post('/api/animations/:animationId/revisions', async (req, res) => {
    const parsed = SaveAnimationRevisionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid animation revision payload',
        },
      });
      return;
    }
    try {
      const bundle = getBundle();
      const saved = await saveImmutableAnimationRevision(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        req.params.animationId,
        parsed.data,
      );
      if (!saved.ok) {
        sendStorageError(res, saved.error);
        return;
      }
      res.status(201).json({ ok: true, ...saved.value });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to save immutable animation revision',
        },
      });
    }
  });

  app.post('/api/animations/:animationId/validate', async (req, res) => {
    try {
      const bundle = getBundle();
      const got = getAnimationFromSettings(bundle.repository, req.params.animationId);
      if (!got.ok) {
        sendStorageError(res, got.error);
        return;
      }
      const requestedRevisionId =
        typeof req.body?.revisionId === 'string' ? req.body.revisionId : got.value.currentRevisionId;
      const rev =
        got.value.revisions.find((r) => r.revisionId === requestedRevisionId) ??
        got.value.revisions[got.value.revisions.length - 1];
      const validation = await validateAnimationRevision(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        rev,
      );
      res.json({ ok: true, animation: got.value, revision: rev, validation });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to validate animation',
        },
      });
    }
  });

  // =========================================================================
  // M4 Stage 3: Animation Showcase Studio Preferences Routes (Read-Only on Assets)
  // =========================================================================

  app.get('/api/animation-showcase/preferences', (_req, res) => {
    try {
      const bundle = getBundle();
      const preferences = getShowcasePreferencesFromSettings(bundle.repository);
      res.json({ ok: true, preferences });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to load showcase preferences',
        },
      });
    }
  });

  app.put('/api/animation-showcase/preferences', (req, res) => {
    const parsed = ShowcasePreferencesSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid showcase preferences payload',
        },
      });
      return;
    }
    try {
      const bundle = getBundle();
      const preferences = saveShowcasePreferencesInSettings(bundle.repository, parsed.data);
      res.json({ ok: true, preferences });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to save showcase preferences',
        },
      });
    }
  });

  // =========================================================================
  // M4 Stage 4: Animation QA Routes (Strictly Read-Only on Source Assets)
  // =========================================================================

  const RunAnimationQARequestSchema = z.object({
    animationId: z.string().trim().min(1, 'animationId is required'),
    revisionId: z.string().trim().min(1).nullable().optional(),
    directionId: z.string().trim().min(1).nullable().optional(),
    config: AnimationQAConfigBaseSchema.partial().optional(),
  });

  app.get('/api/animation-qa/rules', (_req, res) => {
    try {
      const bundle = getBundle();
      const config = getAnimationQAConfigFromSettings(bundle.repository);
      res.json({
        ok: true,
        validatorVersion: ANIMATION_QA_VALIDATOR_VERSION,
        rules: ANIMATION_QA_RULE_CATALOG,
        config,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to load Animation QA rules',
        },
      });
    }
  });

  app.put('/api/animation-qa/config', (req, res) => {
    const parsed = AnimationQAConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid Animation QA config payload',
        },
      });
      return;
    }
    try {
      const bundle = getBundle();
      const config = saveAnimationQAConfigInSettings(bundle.repository, parsed.data);
      res.json({ ok: true, config });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to save Animation QA config',
        },
      });
    }
  });

  app.get('/api/animation-qa/records', (req, res) => {
    try {
      const bundle = getBundle();
      const animationId =
        typeof req.query.animationId === 'string' && req.query.animationId.trim()
          ? req.query.animationId.trim()
          : undefined;
      const revisionId =
        typeof req.query.revisionId === 'string' && req.query.revisionId.trim()
          ? req.query.revisionId.trim()
          : undefined;
      const records = listAnimationQARecordsFromSettings(bundle.repository, {
        animationId,
        revisionId,
      });
      res.json({ ok: true, records });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to list Animation QA records',
        },
      });
    }
  });

  app.post('/api/animation-qa/run', async (req, res) => {
    const parsed = RunAnimationQARequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid Animation QA run payload',
        },
      });
      return;
    }
    try {
      const bundle = getBundle();
      const result = await runAndPersistAnimationQA(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        {
          animationId: parsed.data.animationId,
          revisionId: parsed.data.revisionId ?? null,
          directionId: parsed.data.directionId ?? null,
          config: parsed.data.config,
        },
      );
      if (!result.ok) {
        sendStorageError(res, result.error);
        return;
      }
      res.status(201).json({
        ok: true,
        record: result.value.record,
        history: result.value.history,
      });
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
        sendStorageError(res, err as StorageError);
        return;
      }
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to run Animation QA',
        },
      });
    }
  });

  // =========================================================================
  // Environment Stage A: Spatial Foundation & Environment Asset Routes
  // =========================================================================

  const ResolveEnvironmentAssetRefSchema = z.object({
    assetId: z.string().trim().min(1),
    versionId: z.string().trim().min(1).nullable().optional(),
    sourceRegion: IntegerPixelRectSchema.nullable().optional(),
  });

  const CreateTerrainSetRequestSchema = z.object({
    title: z.string().trim().min(1, 'Terrain set title is required').max(160),
    slug: z.string().trim().min(1).max(128).optional(),
    description: z.string().max(2000).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).optional(),
    tileWidth: z.number().int().positive().max(1024).optional(),
    tileHeight: z.number().int().positive().max(1024).optional(),
    sourceAssetId: z.string().trim().min(1, 'sourceAssetId is required'),
    sourceVersionId: z.string().trim().min(1).nullable().optional(),
    tiles: z.array(TerrainTileDefinitionSchema).optional(),
    authorId: z.string().trim().min(1).max(128).optional(),
    summary: z.string().trim().min(1).max(500).optional(),
    notes: z.string().max(2000).optional(),
  });

  const SaveTerrainSetRevisionRequestSchema = z.object({
    title: z.string().trim().min(1).max(160).optional(),
    slug: z.string().trim().min(1).max(128).optional(),
    description: z.string().max(2000).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).optional(),
    parentRevisionId: z.string().trim().min(1).nullable().optional(),
    operation: z.enum(['update', 'branch_from_revision']).optional(),
    summary: z.string().trim().min(1, 'Revision summary is required').max(500),
    tileWidth: z.number().int().positive().max(1024).optional(),
    tileHeight: z.number().int().positive().max(1024).optional(),
    sourceAsset: z
      .object({
        assetId: z.string().trim().min(1),
        versionId: z.string().trim().min(1).nullable().optional(),
      })
      .nullable()
      .optional(),
    tiles: z.array(TerrainTileDefinitionSchema).optional(),
    authorId: z.string().trim().min(1).max(128).optional(),
    notes: z.string().max(2000).optional(),
  });

  const CreateEnvironmentObjectRequestSchema = z.object({
    title: z.string().trim().min(1, 'Object title is required').max(160),
    slug: z.string().trim().min(1).max(128).optional(),
    category: EnvironmentObjectCategorySchema.optional(),
    customCategoryLabel: z.string().trim().min(1).max(80).nullable().optional(),
    description: z.string().max(2000).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).optional(),
    sourceAssetId: z.string().trim().min(1, 'sourceAssetId is required'),
    sourceVersionId: z.string().trim().min(1).nullable().optional(),
    sourceRegion: IntegerPixelRectSchema.nullable().optional(),
    groundAnchor: GroundAnchorSchema.optional(),
    depthAnchor: DepthAnchorSchema.optional(),
    visualHeight: z.number().finite().positive().max(4096).optional(),
    defaultScale: z.number().finite().positive().max(32).optional(),
    orientation: EnvironmentObjectOrientationSchema.optional(),
    collisionShape: SpatialCollisionShapeSchema.optional(),
    renderBand: RenderBandSchema.optional(),
    elevation: ElevationMetadataSchema.optional(),
    overlapBehavior: OverlapFadeBehaviorSchema.optional(),
    authorId: z.string().trim().min(1).max(128).optional(),
    summary: z.string().trim().min(1).max(500).optional(),
    notes: z.string().max(2000).optional(),
  });

  const SaveEnvironmentObjectRevisionRequestSchema = z.object({
    title: z.string().trim().min(1).max(160).optional(),
    slug: z.string().trim().min(1).max(128).optional(),
    category: EnvironmentObjectCategorySchema.optional(),
    customCategoryLabel: z.string().trim().min(1).max(80).nullable().optional(),
    description: z.string().max(2000).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).optional(),
    parentRevisionId: z.string().trim().min(1).nullable().optional(),
    operation: z.enum(['update', 'branch_from_revision']).optional(),
    summary: z.string().trim().min(1, 'Revision summary is required').max(500),
    sourceAsset: z
      .object({
        assetId: z.string().trim().min(1),
        versionId: z.string().trim().min(1).nullable().optional(),
        sourceRegion: IntegerPixelRectSchema.nullable().optional(),
      })
      .nullable()
      .optional(),
    groundAnchor: GroundAnchorSchema.optional(),
    depthAnchor: DepthAnchorSchema.optional(),
    visualHeight: z.number().finite().positive().max(4096).optional(),
    defaultScale: z.number().finite().positive().max(32).optional(),
    orientation: EnvironmentObjectOrientationSchema.optional(),
    collisionShape: SpatialCollisionShapeSchema.optional(),
    renderBand: RenderBandSchema.optional(),
    elevation: ElevationMetadataSchema.optional(),
    overlapBehavior: OverlapFadeBehaviorSchema.optional(),
    authorId: z.string().trim().min(1).max(128).optional(),
    notes: z.string().max(2000).optional(),
  });

  const CreateModularStructureRequestSchema = z.object({
    title: z.string().trim().min(1, 'Structure title is required').max(160),
    slug: z.string().trim().min(1).max(128).optional(),
    category: ModularStructureCategorySchema.optional(),
    customCategoryLabel: z.string().trim().min(1).max(80).nullable().optional(),
    description: z.string().max(2000).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).optional(),
    footprintWidth: z.number().finite().positive().max(8192).optional(),
    footprintHeight: z.number().finite().positive().max(8192).optional(),
    groundAnchor: GroundAnchorSchema.optional(),
    elevation: ElevationMetadataSchema.optional(),
    defaultOverlapBehavior: OverlapFadeBehaviorSchema.optional(),
    parts: z.array(ModularStructurePartSchema).optional(),
    entranceSockets: z.array(StructureEntranceSocketSchema).optional(),
    authorId: z.string().trim().min(1).max(128).optional(),
    summary: z.string().trim().min(1).max(500).optional(),
    notes: z.string().max(2000).optional(),
  });

  const SaveModularStructureRevisionRequestSchema = z.object({
    title: z.string().trim().min(1).max(160).optional(),
    slug: z.string().trim().min(1).max(128).optional(),
    category: ModularStructureCategorySchema.optional(),
    customCategoryLabel: z.string().trim().min(1).max(80).nullable().optional(),
    description: z.string().max(2000).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).optional(),
    parentRevisionId: z.string().trim().min(1).nullable().optional(),
    operation: z.enum(['update', 'branch_from_revision']).optional(),
    summary: z.string().trim().min(1, 'Revision summary is required').max(500),
    footprintWidth: z.number().finite().positive().max(8192).optional(),
    footprintHeight: z.number().finite().positive().max(8192).optional(),
    groundAnchor: GroundAnchorSchema.optional(),
    elevation: ElevationMetadataSchema.optional(),
    defaultOverlapBehavior: OverlapFadeBehaviorSchema.optional(),
    parts: z.array(ModularStructurePartSchema).optional(),
    entranceSockets: z.array(StructureEntranceSocketSchema).optional(),
    authorId: z.string().trim().min(1).max(128).optional(),
    notes: z.string().max(2000).optional(),
  });

  app.post('/api/environment/resolve-asset-ref', async (req, res) => {
    const parsed = ResolveEnvironmentAssetRefSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid asset reference lookup payload',
        },
      });
      return;
    }
    try {
      const bundle = getBundle();
      const resolved = await resolveEnvironmentAssetRefFromLibrary(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        parsed.data,
      );
      if (!resolved.ok) {
        sendStorageError(res, resolved.error);
        return;
      }
      res.json({ ok: true, assetRef: resolved.value });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to resolve Library asset reference',
        },
      });
    }
  });

  // --- Terrain Sets ---

  app.get('/api/environment/terrain-sets', (_req, res) => {
    try {
      const bundle = getBundle();
      const terrainSets = listTerrainSetsFromSettings(bundle.repository);
      res.json({ ok: true, terrainSets });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to list terrain tile sets',
        },
      });
    }
  });

  app.get('/api/environment/terrain-sets/:terrainSetId', async (req, res) => {
    try {
      const bundle = getBundle();
      const got = getTerrainSetFromSettings(bundle.repository, req.params.terrainSetId);
      if (!got.ok) {
        sendStorageError(res, got.error);
        return;
      }
      const activeRev =
        got.value.revisions.find((r) => r.revisionId === got.value.currentRevisionId) ??
        got.value.revisions[got.value.revisions.length - 1];
      const validation = await validateTerrainTileSetRevision(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        activeRev,
      );
      res.json({ ok: true, terrainSet: got.value, validation });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to load terrain tile set',
        },
      });
    }
  });

  app.post('/api/environment/terrain-sets', async (req, res) => {
    const parsed = CreateTerrainSetRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid terrain tile set payload',
        },
      });
      return;
    }
    try {
      const bundle = getBundle();
      const created = await createTerrainTileSet(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        parsed.data,
      );
      if (!created.ok) {
        sendStorageError(res, created.error);
        return;
      }
      res.status(201).json({ ok: true, ...created.value });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to create terrain tile set',
        },
      });
    }
  });

  app.post('/api/environment/terrain-sets/:terrainSetId/revisions', async (req, res) => {
    const parsed = SaveTerrainSetRevisionRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid terrain tile set revision payload',
        },
      });
      return;
    }
    try {
      const bundle = getBundle();
      const saved = await saveImmutableTerrainSetRevision(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        req.params.terrainSetId,
        parsed.data,
      );
      if (!saved.ok) {
        sendStorageError(res, saved.error);
        return;
      }
      res.status(201).json({ ok: true, ...saved.value });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to save terrain tile set revision',
        },
      });
    }
  });

  app.post('/api/environment/terrain-sets/:terrainSetId/validate', async (req, res) => {
    try {
      const bundle = getBundle();
      const got = getTerrainSetFromSettings(bundle.repository, req.params.terrainSetId);
      if (!got.ok) {
        sendStorageError(res, got.error);
        return;
      }
      const revId =
        typeof req.body?.revisionId === 'string'
          ? req.body.revisionId
          : got.value.currentRevisionId;
      const rev =
        got.value.revisions.find((r) => r.revisionId === revId) ??
        got.value.revisions[got.value.revisions.length - 1];
      const validation = await validateTerrainTileSetRevision(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        rev,
      );
      res.json({ ok: true, terrainSet: got.value, revision: rev, validation });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to validate terrain tile set',
        },
      });
    }
  });

  // --- Environment Objects ---

  app.get('/api/environment/objects', (_req, res) => {
    try {
      const bundle = getBundle();
      const objects = listEnvironmentObjectsFromSettings(bundle.repository);
      res.json({ ok: true, objects });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to list environment objects',
        },
      });
    }
  });

  app.get('/api/environment/objects/:objectDefId', async (req, res) => {
    try {
      const bundle = getBundle();
      const got = getEnvironmentObjectFromSettings(bundle.repository, req.params.objectDefId);
      if (!got.ok) {
        sendStorageError(res, got.error);
        return;
      }
      const activeRev =
        got.value.revisions.find((r) => r.revisionId === got.value.currentRevisionId) ??
        got.value.revisions[got.value.revisions.length - 1];
      const validation = await validateEnvironmentObjectRevision(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        activeRev,
      );
      res.json({ ok: true, objectDef: got.value, validation });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to load environment object',
        },
      });
    }
  });

  app.post('/api/environment/objects', async (req, res) => {
    const parsed = CreateEnvironmentObjectRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid environment object payload',
        },
      });
      return;
    }
    try {
      const bundle = getBundle();
      const created = await createEnvironmentObjectDef(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        parsed.data,
      );
      if (!created.ok) {
        sendStorageError(res, created.error);
        return;
      }
      res.status(201).json({ ok: true, ...created.value });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to create environment object',
        },
      });
    }
  });

  app.post('/api/environment/objects/:objectDefId/revisions', async (req, res) => {
    const parsed = SaveEnvironmentObjectRevisionRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message:
            parsed.error.issues[0]?.message ?? 'Invalid environment object revision payload',
        },
      });
      return;
    }
    try {
      const bundle = getBundle();
      const saved = await saveImmutableEnvironmentObjectRevision(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        req.params.objectDefId,
        parsed.data,
      );
      if (!saved.ok) {
        sendStorageError(res, saved.error);
        return;
      }
      res.status(201).json({ ok: true, ...saved.value });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message:
            err instanceof Error ? err.message : 'Unable to save environment object revision',
        },
      });
    }
  });

  app.post('/api/environment/objects/:objectDefId/validate', async (req, res) => {
    try {
      const bundle = getBundle();
      const got = getEnvironmentObjectFromSettings(bundle.repository, req.params.objectDefId);
      if (!got.ok) {
        sendStorageError(res, got.error);
        return;
      }
      const revId =
        typeof req.body?.revisionId === 'string'
          ? req.body.revisionId
          : got.value.currentRevisionId;
      const rev =
        got.value.revisions.find((r) => r.revisionId === revId) ??
        got.value.revisions[got.value.revisions.length - 1];
      const validation = await validateEnvironmentObjectRevision(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        rev,
      );
      res.json({ ok: true, objectDef: got.value, revision: rev, validation });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to validate environment object',
        },
      });
    }
  });

  // --- Modular Structures ---

  app.get('/api/environment/structures', (_req, res) => {
    try {
      const bundle = getBundle();
      const structures = listModularStructuresFromSettings(bundle.repository);
      res.json({ ok: true, structures });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to list modular structures',
        },
      });
    }
  });

  app.get('/api/environment/structures/:structureDefId', async (req, res) => {
    try {
      const bundle = getBundle();
      const got = getModularStructureFromSettings(bundle.repository, req.params.structureDefId);
      if (!got.ok) {
        sendStorageError(res, got.error);
        return;
      }
      const activeRev =
        got.value.revisions.find((r) => r.revisionId === got.value.currentRevisionId) ??
        got.value.revisions[got.value.revisions.length - 1];
      const validation = await validateModularStructureRevision(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        activeRev,
      );
      res.json({ ok: true, structureDef: got.value, validation });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to load modular structure',
        },
      });
    }
  });

  app.post('/api/environment/structures', async (req, res) => {
    const parsed = CreateModularStructureRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid modular structure payload',
        },
      });
      return;
    }
    try {
      const bundle = getBundle();
      const created = await createModularStructureDef(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        parsed.data,
      );
      if (!created.ok) {
        sendStorageError(res, created.error);
        return;
      }
      res.status(201).json({ ok: true, ...created.value });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to create modular structure',
        },
      });
    }
  });

  app.post('/api/environment/structures/:structureDefId/revisions', async (req, res) => {
    const parsed = SaveModularStructureRevisionRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message:
            parsed.error.issues[0]?.message ?? 'Invalid modular structure revision payload',
        },
      });
      return;
    }
    try {
      const bundle = getBundle();
      const saved = await saveImmutableModularStructureRevision(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        req.params.structureDefId,
        parsed.data,
      );
      if (!saved.ok) {
        sendStorageError(res, saved.error);
        return;
      }
      res.status(201).json({ ok: true, ...saved.value });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message:
            err instanceof Error ? err.message : 'Unable to save modular structure revision',
        },
      });
    }
  });

  app.post('/api/environment/structures/:structureDefId/validate', async (req, res) => {
    try {
      const bundle = getBundle();
      const got = getModularStructureFromSettings(bundle.repository, req.params.structureDefId);
      if (!got.ok) {
        sendStorageError(res, got.error);
        return;
      }
      const revId =
        typeof req.body?.revisionId === 'string'
          ? req.body.revisionId
          : got.value.currentRevisionId;
      const rev =
        got.value.revisions.find((r) => r.revisionId === revId) ??
        got.value.revisions[got.value.revisions.length - 1];
      const validation = await validateModularStructureRevision(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        rev,
      );
      res.json({ ok: true, structureDef: got.value, revision: rev, validation });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to validate modular structure',
        },
      });
    }
  });

  // =========================================================================
  // Environment Stage B: 2.5D Maps & Map Revisions API
  // =========================================================================

  const CreateEnvironmentMapRequestSchema = z.object({
    title: z.string().trim().min(1, 'Map title is required').max(160),
    slug: z.string().trim().min(1).max(128).optional(),
    description: z.string().max(2000).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).optional(),
    template: z.enum(['empty', 'small_riverside_homestead']).optional(),
    gridConfig: MapGridConfigSchema.optional(),
    terrainLayers: z.array(TerrainLayerSchema).optional(),
    placedObjects: z.array(PlacedObjectInstanceSchema).optional(),
    placedStructures: z.array(PlacedStructureInstanceSchema).optional(),
    collisionData: z
      .object({
        cellOverrides: z.array(CollisionCellOverrideSchema).default([]),
        regions: z.array(MapCollisionRegionSchema).default([]),
      })
      .optional(),
    elevationData: z
      .object({
        regions: z.array(MapElevationRegionSchema).default([]),
        ramps: z.array(MapRampTransitionSchema).default([]),
      })
      .optional(),
    spawnPoints: z.array(MapSpawnPointSchema).optional(),
    missingAssetSlots: z.array(MissingProductionAssetSlotSchema).optional(),
    authorId: z.string().trim().min(1).max(128).optional(),
    summary: z.string().trim().min(1).max(500).optional(),
    notes: z.string().max(2000).optional(),
  });

  const SaveMapRevisionRequestSchema = z.object({
    title: z.string().trim().min(1).max(160).optional(),
    slug: z.string().trim().min(1).max(128).optional(),
    description: z.string().max(2000).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).optional(),
    parentRevisionId: z.string().trim().min(1).nullable().optional(),
    operation: z.enum(['update', 'branch_from_revision']).optional(),
    summary: z.string().trim().min(1, 'Revision summary is required').max(500),
    gridConfig: MapGridConfigSchema.optional(),
    terrainLayers: z.array(TerrainLayerSchema).optional(),
    placedObjects: z.array(PlacedObjectInstanceSchema).optional(),
    placedStructures: z.array(PlacedStructureInstanceSchema).optional(),
    collisionData: z
      .object({
        cellOverrides: z.array(CollisionCellOverrideSchema).default([]),
        regions: z.array(MapCollisionRegionSchema).default([]),
      })
      .optional(),
    elevationData: z
      .object({
        regions: z.array(MapElevationRegionSchema).default([]),
        ramps: z.array(MapRampTransitionSchema).default([]),
      })
      .optional(),
    spawnPoints: z.array(MapSpawnPointSchema).optional(),
    missingAssetSlots: z.array(MissingProductionAssetSlotSchema).optional(),
    authorId: z.string().trim().min(1).max(128).optional(),
    notes: z.string().max(2000).optional(),
  });

  const BindMapSlotRequestSchema = z.object({
    slotId: z.string().trim().min(1).max(80),
    definitionKind: z.enum(['terrain_set', 'environment_object', 'modular_structure']),
    definitionId: z.string().trim().min(1).max(128),
    revisionId: z.string().trim().min(1).max(128).nullable().optional(),
    tileIdMap: z.record(z.string(), z.string()).optional(),
    authorId: z.string().trim().min(1).max(128).optional(),
    summary: z.string().trim().min(1).max(500).optional(),
  });

  app.get('/api/environment/maps', (_req, res) => {
    try {
      const bundle = getBundle();
      const maps = listEnvironmentMapsFromSettings(bundle.repository);
      res.json({ ok: true, maps });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to list environment maps',
        },
      });
    }
  });

  app.get('/api/environment/maps/:mapId', (req, res) => {
    try {
      const bundle = getBundle();
      const got = getEnvironmentMapFromSettings(bundle.repository, req.params.mapId);
      if (!got.ok) {
        sendStorageError(res, got.error);
        return;
      }
      res.json({ ok: true, mapProject: got.value });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to load environment map',
        },
      });
    }
  });

  app.post('/api/environment/maps', async (req, res) => {
    const parsed = CreateEnvironmentMapRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid map project payload',
        },
      });
      return;
    }
    try {
      const bundle = getBundle();
      const created = await createEnvironmentMapProject(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        parsed.data,
      );
      if (!created.ok) {
        sendStorageError(res, created.error);
        return;
      }
      res.status(201).json({ ok: true, ...created.value });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to create environment map',
        },
      });
    }
  });

  app.post('/api/environment/maps/:mapId/revisions', async (req, res) => {
    const parsed = SaveMapRevisionRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid map revision payload',
        },
      });
      return;
    }
    try {
      const bundle = getBundle();
      const saved = await saveImmutableMapRevision(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        req.params.mapId,
        parsed.data,
      );
      if (!saved.ok) {
        sendStorageError(res, saved.error);
        return;
      }
      res.status(201).json({ ok: true, ...saved.value });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to save map revision',
        },
      });
    }
  });

  app.post('/api/environment/maps/:mapId/validate', async (req, res) => {
    try {
      const bundle = getBundle();
      const got = getEnvironmentMapFromSettings(bundle.repository, req.params.mapId);
      if (!got.ok) {
        sendStorageError(res, got.error);
        return;
      }
      const revId =
        typeof req.body?.revisionId === 'string'
          ? req.body.revisionId
          : got.value.currentRevisionId;
      const rev =
        got.value.revisions.find((r) => r.revisionId === revId) ??
        got.value.revisions[got.value.revisions.length - 1];
      const integrity = await verifyMapRevisionDependencies(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        rev,
      );
      res.json({ ok: true, mapProject: got.value, revision: rev, integrity });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to validate map dependencies',
        },
      });
    }
  });

  app.post('/api/environment/maps/:mapId/bind-slot', async (req, res) => {
    const parsed = BindMapSlotRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid slot binding payload',
        },
      });
      return;
    }
    try {
      const bundle = getBundle();
      const bound = await bindMapAssetSlot(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        req.params.mapId,
        parsed.data,
      );
      if (!bound.ok) {
        sendStorageError(res, bound.error);
        return;
      }
      res.status(201).json({ ok: true, ...bound.value });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to bind map asset slot',
        },
      });
    }
  });

  app.get('/api/environment/maps/:mapId/compare', (req, res) => {
    try {
      const bundle = getBundle();
      const got = getEnvironmentMapFromSettings(bundle.repository, req.params.mapId);
      if (!got.ok) {
        sendStorageError(res, got.error);
        return;
      }
      const fromId = typeof req.query.from === 'string' ? req.query.from : '';
      const toId = typeof req.query.to === 'string' ? req.query.to : got.value.currentRevisionId;
      const fromRev = got.value.revisions.find((r) => r.revisionId === fromId) ?? got.value.revisions[0];
      const toRev =
        got.value.revisions.find((r) => r.revisionId === toId) ??
        got.value.revisions[got.value.revisions.length - 1];
      if (!fromRev || !toRev) {
        res.status(404).json({
          ok: false,
          error: { code: 'VERSION_NOT_FOUND', message: 'Revision not found for comparison' },
        });
        return;
      }
      const comparison = compareMapRevisions(fromRev, toRev);
      res.json({ ok: true, comparison });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to compare map revisions',
        },
      });
    }
  });

  // --- Character Playground Stage C Routes (Separate from Environment Studio) ---

  app.get('/api/playground/catalog', async (_req, res) => {
    try {
      const bundle = getBundle();
      const result = await buildPlaygroundCatalog({
        repository: bundle.repository,
        blobStore: bundle.blobStore,
      });
      if (!result.ok) {
        sendStorageError(res, result.error);
        return;
      }
      res.json({ ok: true, ...result.value });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to load Character Playground catalog',
        },
      });
    }
  });

  app.get('/api/playground/sessions', async (req, res) => {
    try {
      const bundle = getBundle();
      const sessionId =
        typeof req.query.sessionId === 'string' && req.query.sessionId.trim()
          ? req.query.sessionId.trim()
          : DEFAULT_PLAYGROUND_SESSION_ID;
      const activeSession = getOrCreatePlaygroundSessionFromSettings(bundle.repository, sessionId);
      const sessions = listPlaygroundSessionsFromSettings(bundle.repository);
      const dependencyReport = await verifyPlaygroundSessionDependencies(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        activeSession,
      );
      res.json({
        ok: true,
        session: activeSession,
        sessions,
        dependencyReport,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to load Character Playground session',
        },
      });
    }
  });

  app.put('/api/playground/sessions/:sessionId', async (req, res) => {
    const parsed = PlaygroundSessionRecordSchema.safeParse({
      ...(req.body && typeof req.body === 'object' ? req.body : {}),
      sessionId: req.params.sessionId,
      updatedAt: new Date().toISOString(),
    });
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_CONTRACT_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid Character Playground session payload',
        },
      });
      return;
    }

    try {
      const bundle = getBundle();
      const saved = await savePlaygroundSessionInSettings(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        req.params.sessionId,
        parsed.data,
      );
      if (!saved.ok) {
        sendStorageError(res, saved.error);
        return;
      }
      res.json({
        ok: true,
        session: saved.value.session,
        dependencyReport: saved.value.dependencyReport,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to save Character Playground session',
        },
      });
    }
  });

  app.post('/api/playground/sessions/:sessionId/reset', async (req, res) => {
    try {
      const bundle = getBundle();
      const session = resetPlaygroundSessionInSettings(bundle.repository, req.params.sessionId);
      const dependencyReport = await verifyPlaygroundSessionDependencies(
        { repository: bundle.repository, blobStore: bundle.blobStore },
        session,
      );
      res.json({
        ok: true,
        session,
        dependencyReport,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: {
          code: 'STORAGE_UNAVAILABLE',
          message: err instanceof Error ? err.message : 'Unable to reset Character Playground session',
        },
      });
    }
  });

  app.use('/api', (req, res) => {
    res.status(404).json({
      ok: false,
      error: {
        code: 'API_ROUTE_NOT_FOUND',
        message: `Unknown API endpoint: ${req.method} ${req.path}`,
      },
    });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    res.status(400).json({
      ok: false,
      error: {
        code: 'VALIDATION_CONTRACT_ERROR',
        message: err instanceof Error ? err.message : 'Malformed request payload',
      },
    });
  });

  return app;
}

export function attachProductionStaticAndSpaFallback(
  app: express.Express,
  distDir = path.resolve(__dirname, 'dist'),
): void {
  app.use(express.static(distDir));
  app.get('*', (req, res) => {
    if (req.path === '/api' || req.path.startsWith('/api/')) {
      res.status(404).json({
        ok: false,
        error: {
          code: 'API_ROUTE_NOT_FOUND',
          message: `Unknown API endpoint: ${req.method} ${req.path}`,
        },
      });
      return;
    }
    const indexFile = path.join(distDir, 'index.html');
    if (fs.existsSync(indexFile)) {
      res.sendFile(indexFile);
      return;
    }
    res.status(404).send('Production build not found');
  });
}

async function startServer() {
  const port = Number(process.env.PORT) || 3000;
  const isProd = process.env.NODE_ENV === 'production';
  const app = createStudioServerApp();

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    attachProductionStaticAndSpaFallback(app, path.resolve(__dirname, 'dist'));
  }

  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`[rpg-gen2-studio] listening on http://0.0.0.0:${port} (${isProd ? 'prod' : 'dev'})`);
  });

  const shutdown = () => {
    const closeStorage = app.locals.closeStudioStorage as (() => void) | undefined;
    closeStorage?.();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

const isEntryModule = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isEntryModule) {
  startServer().catch((err) => {
    console.error('[rpg-gen2-studio] failed to start server:', err);
    process.exit(1);
  });
}
