import { z } from 'zod';
import {
  AssetIdSchema,
  IntegerDimensionsSchema,
  IntegerPixelRectSchema,
  IsoTimestampSchema,
  NonEmptyIdSchema,
  Sha256HexSchema,
  VersionIdSchema,
} from '../contracts/common.ts';
import {
  DEFAULT_LOGICAL_TILE_SIZE,
  DepthAnchorSchema,
  ElevationMetadataSchema,
  GroundAnchorSchema,
  OverlapFadeBehaviorSchema,
  RenderBandSchema,
  SpatialCollisionShapeSchema,
} from '../spatial/types.ts';

export const ENV_TERRAIN_SET_PREFIX = 'env_studio.terrain_set.';
export const ENV_OBJECT_DEF_PREFIX = 'env_studio.object_def.';
export const ENV_STRUCTURE_DEF_PREFIX = 'env_studio.structure_def.';

export function getTerrainSetSettingKey(terrainSetId: string): string {
  return `${ENV_TERRAIN_SET_PREFIX}${terrainSetId}`;
}

export function getEnvironmentObjectSettingKey(objectDefId: string): string {
  return `${ENV_OBJECT_DEF_PREFIX}${objectDefId}`;
}

export function getModularStructureSettingKey(structureDefId: string): string {
  return `${ENV_STRUCTURE_DEF_PREFIX}${structureDefId}`;
}

/**
 * Exact immutable reference to a Universal RPG Asset Library version and content-addressed blob.
 */
export const EnvironmentLibraryAssetRefSchema = z.object({
  assetId: AssetIdSchema,
  versionId: VersionIdSchema,
  rootOriginalVersionId: VersionIdSchema,
  sourceBlobSha256: Sha256HexSchema,
  naturalDimensions: IntegerDimensionsSchema,
  sourceRegion: IntegerPixelRectSchema.nullable().default(null),
  assetSlug: z.string().trim().min(1).max(128).optional(),
  versionSemver: z.string().trim().min(1).max(64).optional(),
});

export type EnvironmentLibraryAssetRef = z.infer<typeof EnvironmentLibraryAssetRefSchema>;

export const EnvironmentReferencedAssetSummarySchema = z.object({
  refRole: z.string().trim().min(1).max(80),
  assetId: AssetIdSchema,
  versionId: VersionIdSchema,
  rootOriginalVersionId: VersionIdSchema,
  sourceBlobSha256: Sha256HexSchema,
  assetSlug: z.string().trim().min(1).max(128).optional(),
  versionSemver: z.string().trim().min(1).max(64).optional(),
});

export type EnvironmentReferencedAssetSummary = z.infer<
  typeof EnvironmentReferencedAssetSummarySchema
>;

export const EnvironmentDefinitionProvenanceSchema = z.object({
  authorId: NonEmptyIdSchema.default('studio-local-user'),
  createdAt: IsoTimestampSchema,
  derivedFromDefinitionId: NonEmptyIdSchema.nullable().default(null),
  derivedFromRevisionId: NonEmptyIdSchema.nullable().default(null),
});

export type EnvironmentDefinitionProvenance = z.infer<
  typeof EnvironmentDefinitionProvenanceSchema
>;

export const EnvironmentRevisionOperationSchema = z.enum([
  'create',
  'update',
  'branch_from_revision',
]);

export type EnvironmentRevisionOperation = z.infer<typeof EnvironmentRevisionOperationSchema>;

/**
 * Dependency pinning contract designed for Stage B MapRevision records to pin exact
 * Stage A definition revisions and underlying Library asset versions.
 */
export const EnvironmentDefinitionPinSchema = z.object({
  definitionKind: z.enum(['terrain_set', 'environment_object', 'modular_structure']),
  definitionId: NonEmptyIdSchema,
  revisionId: NonEmptyIdSchema,
  revisionNumber: z.number().int().positive(),
  referencedAssets: z.array(EnvironmentReferencedAssetSummarySchema).default([]),
});

export type EnvironmentDefinitionPin = z.infer<typeof EnvironmentDefinitionPinSchema>;

// =========================================================================
// 1. Terrain Tile Set Contracts
// =========================================================================

export const TerrainTileCategorySchema = z.enum([
  'grass',
  'dirt',
  'stone',
  'cobblestone',
  'water',
  'waterfall',
  'cliff',
  'custom',
]);

export type TerrainTileCategory = z.infer<typeof TerrainTileCategorySchema>;

export const TerrainSurfaceClassificationSchema = z.enum([
  'walkable',
  'blocked',
  'water',
  'bridge_deck',
  'slow_surface',
  'custom',
]);

export type TerrainSurfaceClassification = z.infer<typeof TerrainSurfaceClassificationSchema>;

export const TerrainTileDefinitionSchema = z.object({
  tileId: NonEmptyIdSchema.max(64),
  label: z.string().trim().min(1).max(120),
  category: TerrainTileCategorySchema.default('grass'),
  customCategoryLabel: z.string().trim().min(1).max(80).nullable().default(null),
  surfaceClassification: TerrainSurfaceClassificationSchema.default('walkable'),
  customSurfaceLabel: z.string().trim().min(1).max(80).nullable().default(null),
  walkable: z.boolean().default(true),
  movementCost: z.number().finite().positive().max(100).default(1),
  sourceRegion: IntegerPixelRectSchema,
  elevation: ElevationMetadataSchema.default({
    elevationTier: 0,
    elevationPx: 0,
    walkableSurfaceElevationPx: null,
    blocksUnderneath: false,
  }),
  renderBand: z.enum(['ground_base', 'ground_overlay']).default('ground_base'),
  notes: z.string().max(400).default(''),
});

export type TerrainTileDefinition = z.infer<typeof TerrainTileDefinitionSchema>;

export const TerrainTileSetRevisionSchema = z.object({
  terrainSetId: NonEmptyIdSchema,
  revisionId: NonEmptyIdSchema,
  revisionNumber: z.number().int().positive(),
  parentRevisionId: NonEmptyIdSchema.nullable().default(null),
  createdAt: IsoTimestampSchema,
  authorId: NonEmptyIdSchema.default('studio-local-user'),
  operation: EnvironmentRevisionOperationSchema.default('create'),
  summary: z.string().trim().min(1).max(500),
  tileWidth: z.number().int().positive().max(1024).default(DEFAULT_LOGICAL_TILE_SIZE.width),
  tileHeight: z.number().int().positive().max(1024).default(DEFAULT_LOGICAL_TILE_SIZE.height),
  sourceAsset: EnvironmentLibraryAssetRefSchema,
  tiles: z.array(TerrainTileDefinitionSchema).default([]),
  referencedAssets: z.array(EnvironmentReferencedAssetSummarySchema).default([]),
  notes: z.string().max(2000).default(''),
});

export type TerrainTileSetRevision = z.infer<typeof TerrainTileSetRevisionSchema>;

export const TerrainTileSetRecordSchema = z.object({
  terrainSetId: NonEmptyIdSchema,
  title: z.string().trim().min(1).max(160),
  slug: z.string().trim().min(1).max(128),
  description: z.string().max(2000).default(''),
  tags: z.array(z.string().trim().min(1).max(64)).default([]),
  currentRevision: z.number().int().positive(),
  currentRevisionId: NonEmptyIdSchema,
  revisions: z.array(TerrainTileSetRevisionSchema).min(1),
  provenance: EnvironmentDefinitionProvenanceSchema,
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
});

export type TerrainTileSetRecord = z.infer<typeof TerrainTileSetRecordSchema>;

// =========================================================================
// 2. Environment Object Definition Contracts
// =========================================================================

export const EnvironmentObjectCategorySchema = z.enum([
  'tree',
  'bush',
  'rock',
  'flower',
  'fence',
  'lamp',
  'signpost',
  'barrel',
  'custom_prop',
]);

export type EnvironmentObjectCategory = z.infer<typeof EnvironmentObjectCategorySchema>;

export const EnvironmentObjectOrientationSchema = z.enum([
  'none',
  'S',
  'SW',
  'W',
  'NW',
  'N',
  'NE',
  'E',
  'SE',
  'custom',
]);

export type EnvironmentObjectOrientation = z.infer<typeof EnvironmentObjectOrientationSchema>;

export const EnvironmentObjectRevisionSchema = z.object({
  objectDefId: NonEmptyIdSchema,
  revisionId: NonEmptyIdSchema,
  revisionNumber: z.number().int().positive(),
  parentRevisionId: NonEmptyIdSchema.nullable().default(null),
  createdAt: IsoTimestampSchema,
  authorId: NonEmptyIdSchema.default('studio-local-user'),
  operation: EnvironmentRevisionOperationSchema.default('create'),
  summary: z.string().trim().min(1).max(500),
  sourceAsset: EnvironmentLibraryAssetRefSchema,
  groundAnchor: GroundAnchorSchema,
  depthAnchor: DepthAnchorSchema.default({
    offsetY: 0,
    depthBias: 0,
    tieBreaker: 0,
  }),
  visualHeight: z.number().finite().positive().max(4096),
  defaultScale: z.number().finite().positive().max(32).default(1),
  orientation: EnvironmentObjectOrientationSchema.default('none'),
  collisionShape: SpatialCollisionShapeSchema.default({ shape: 'none' }),
  renderBand: RenderBandSchema.default('y_sorted_actors'),
  elevation: ElevationMetadataSchema.default({
    elevationTier: 0,
    elevationPx: 0,
    walkableSurfaceElevationPx: null,
    blocksUnderneath: false,
  }),
  overlapBehavior: OverlapFadeBehaviorSchema.default({
    fadeOnActorOverlap: false,
    fadedOpacity: 0.35,
    overlapZoneRect: null,
  }),
  referencedAssets: z.array(EnvironmentReferencedAssetSummarySchema).default([]),
  notes: z.string().max(2000).default(''),
});

export type EnvironmentObjectRevision = z.infer<typeof EnvironmentObjectRevisionSchema>;

export const EnvironmentObjectDefRecordSchema = z.object({
  objectDefId: NonEmptyIdSchema,
  title: z.string().trim().min(1).max(160),
  slug: z.string().trim().min(1).max(128),
  category: EnvironmentObjectCategorySchema.default('custom_prop'),
  customCategoryLabel: z.string().trim().min(1).max(80).nullable().default(null),
  description: z.string().max(2000).default(''),
  tags: z.array(z.string().trim().min(1).max(64)).default([]),
  currentRevision: z.number().int().positive(),
  currentRevisionId: NonEmptyIdSchema,
  revisions: z.array(EnvironmentObjectRevisionSchema).min(1),
  provenance: EnvironmentDefinitionProvenanceSchema,
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
});

export type EnvironmentObjectDefRecord = z.infer<typeof EnvironmentObjectDefRecordSchema>;

// =========================================================================
// 3. Modular Structure Definition Contracts
// =========================================================================

export const ModularStructureCategorySchema = z.enum([
  'house',
  'shop',
  'inn',
  'bridge',
  'gate',
  'stairs',
  'custom',
]);

export type ModularStructureCategory = z.infer<typeof ModularStructureCategorySchema>;

export const ModularStructurePartRoleSchema = z.enum([
  'foundation',
  'wall',
  'door',
  'window',
  'roof',
  'deck',
  'railing',
  'stairs',
  'decoration',
  'custom',
]);

export type ModularStructurePartRole = z.infer<typeof ModularStructurePartRoleSchema>;

export const ModularStructurePartProvenanceSchema = z.object({
  authorId: NonEmptyIdSchema.default('studio-local-user'),
  recordedAt: IsoTimestampSchema,
  assetId: AssetIdSchema,
  versionId: VersionIdSchema,
  sourceBlobSha256: Sha256HexSchema,
  notes: z.string().max(300).default(''),
});

export type ModularStructurePartProvenance = z.infer<
  typeof ModularStructurePartProvenanceSchema
>;

export const ModularStructurePartSchema = z.object({
  partId: NonEmptyIdSchema.max(64),
  label: z.string().trim().min(1).max(120),
  role: ModularStructurePartRoleSchema.default('wall'),
  customRoleLabel: z.string().trim().min(1).max(80).nullable().default(null),
  sourceAsset: EnvironmentLibraryAssetRefSchema,
  localX: z.number().finite().default(0),
  localY: z.number().finite().default(0),
  localDepthOffset: z.number().finite().default(0),
  renderBand: RenderBandSchema.default('y_sorted_actors'),
  elevationTierOffset: z.number().int().min(-16).max(32).default(0),
  collisionOverride: SpatialCollisionShapeSchema.nullable().default(null),
  overlapBehavior: OverlapFadeBehaviorSchema.nullable().default(null),
  visibleByDefault: z.boolean().default(true),
  provenance: ModularStructurePartProvenanceSchema,
  notes: z.string().max(400).default(''),
});

export type ModularStructurePart = z.infer<typeof ModularStructurePartSchema>;

export const StructureEntranceSocketSchema = z.object({
  socketId: NonEmptyIdSchema.max(64),
  label: z.string().trim().min(1).max(120),
  localX: z.number().finite(),
  localY: z.number().finite(),
  facingDirection: z.enum(['S', 'N', 'E', 'W', 'custom']).default('S'),
  width: z.number().finite().positive().max(1024).default(32),
  height: z.number().finite().positive().max(1024).default(32),
  notes: z.string().max(300).default(''),
});

export type StructureEntranceSocket = z.infer<typeof StructureEntranceSocketSchema>;

export const ModularStructureRevisionSchema = z.object({
  structureDefId: NonEmptyIdSchema,
  revisionId: NonEmptyIdSchema,
  revisionNumber: z.number().int().positive(),
  parentRevisionId: NonEmptyIdSchema.nullable().default(null),
  createdAt: IsoTimestampSchema,
  authorId: NonEmptyIdSchema.default('studio-local-user'),
  operation: EnvironmentRevisionOperationSchema.default('create'),
  summary: z.string().trim().min(1).max(500),
  footprintWidth: z.number().finite().positive().max(8192).default(64),
  footprintHeight: z.number().finite().positive().max(8192).default(64),
  groundAnchor: GroundAnchorSchema.default({
    x: 0,
    y: 0,
    normalizedX: null,
    normalizedY: null,
    note: '',
  }),
  elevation: ElevationMetadataSchema.default({
    elevationTier: 0,
    elevationPx: 0,
    walkableSurfaceElevationPx: null,
    blocksUnderneath: false,
  }),
  defaultOverlapBehavior: OverlapFadeBehaviorSchema.default({
    fadeOnActorOverlap: true,
    fadedOpacity: 0.35,
    overlapZoneRect: null,
  }),
  parts: z.array(ModularStructurePartSchema).default([]),
  entranceSockets: z.array(StructureEntranceSocketSchema).default([]),
  referencedAssets: z.array(EnvironmentReferencedAssetSummarySchema).default([]),
  notes: z.string().max(2000).default(''),
});

export type ModularStructureRevision = z.infer<typeof ModularStructureRevisionSchema>;

export const ModularStructureDefRecordSchema = z.object({
  structureDefId: NonEmptyIdSchema,
  title: z.string().trim().min(1).max(160),
  slug: z.string().trim().min(1).max(128),
  category: ModularStructureCategorySchema.default('house'),
  customCategoryLabel: z.string().trim().min(1).max(80).nullable().default(null),
  description: z.string().max(2000).default(''),
  tags: z.array(z.string().trim().min(1).max(64)).default([]),
  currentRevision: z.number().int().positive(),
  currentRevisionId: NonEmptyIdSchema,
  revisions: z.array(ModularStructureRevisionSchema).min(1),
  provenance: EnvironmentDefinitionProvenanceSchema,
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
});

export type ModularStructureDefRecord = z.infer<typeof ModularStructureDefRecordSchema>;

export interface EnvironmentValidationIssue {
  severity: 'error' | 'warning';
  code: string;
  field: string;
  message: string;
}

export interface EnvironmentValidationReport {
  valid: boolean;
  errors: EnvironmentValidationIssue[];
  warnings: EnvironmentValidationIssue[];
}
