import { z } from 'zod';
import {
  IsoTimestampSchema,
  NonEmptyIdSchema,
} from '../contracts/common.ts';
import {
  DEFAULT_LOGICAL_TILE_SIZE,
  ElevationMetadataSchema,
  OverlapFadeBehaviorSchema,
  RenderBandSchema,
  SpatialCollisionShapeSchema,
} from '../spatial/types.ts';
import {
  EnvironmentDefinitionPinSchema,
  EnvironmentDefinitionProvenanceSchema,
  type EnvironmentObjectRevision,
  EnvironmentRevisionOperationSchema,
  type EnvironmentValidationIssue,
  type ModularStructurePartRole,
  ModularStructurePartRoleSchema,
  type ModularStructureRevision,
  type TerrainTileSetRevision,
} from './types.ts';

export const ENV_MAP_PREFIX = 'env_studio.map.';

export function getEnvironmentMapSettingKey(mapId: string): string {
  return `${ENV_MAP_PREFIX}${mapId}`;
}

export const MapGridConfigSchema = z.object({
  tileWidth: z.number().int().positive().max(512).default(DEFAULT_LOGICAL_TILE_SIZE.width),
  tileHeight: z.number().int().positive().max(512).default(DEFAULT_LOGICAL_TILE_SIZE.height),
  columns: z.number().int().positive().max(256).default(32),
  rows: z.number().int().positive().max(256).default(24),
});

export type MapGridConfig = z.infer<typeof MapGridConfigSchema>;

export const TerrainLayerKindSchema = z.enum([
  'base_ground',
  'path_overlay',
  'water',
  'terrain_transitions',
  'raised_ground',
  'ground_details',
]);

export type TerrainLayerKind = z.infer<typeof TerrainLayerKindSchema>;

export const TerrainTransitionRoleSchema = z.enum([
  'center',
  'north_edge',
  'south_edge',
  'east_edge',
  'west_edge',
  'inner_nw',
  'inner_ne',
  'inner_sw',
  'inner_se',
  'outer_nw',
  'outer_ne',
  'outer_sw',
  'outer_se',
  'grass_to_path',
  'grass_to_waterbank',
]);

export type TerrainTransitionRole = z.infer<typeof TerrainTransitionRoleSchema>;

export const MapCollisionModeSchema = z.enum([
  'walkable',
  'blocked',
  'water',
  'bridge_deck_walkable',
]);

export type MapCollisionModeValue = z.infer<typeof MapCollisionModeSchema>;

export const TerrainCellWalkableOverrideSchema = z.enum([
  'inherit',
  'walkable',
  'blocked',
  'water',
  'bridge_deck_walkable',
]);

export type TerrainCellWalkableOverride = z.infer<typeof TerrainCellWalkableOverrideSchema>;

export const TerrainCellSchema = z.object({
  col: z.number().int().nonnegative(),
  row: z.number().int().nonnegative(),
  terrainSetId: NonEmptyIdSchema.nullable().default(null),
  terrainSetRevisionId: NonEmptyIdSchema.nullable().default(null),
  tileId: NonEmptyIdSchema.max(64),
  missingAssetSlotId: NonEmptyIdSchema.nullable().default(null),
  transitionRole: TerrainTransitionRoleSchema.default('center'),
  walkableOverride: TerrainCellWalkableOverrideSchema.default('inherit'),
  elevationTierOffset: z.number().int().min(-16).max(32).default(0),
});

export type TerrainCell = z.infer<typeof TerrainCellSchema>;

export const TerrainLayerSchema = z.object({
  layerId: NonEmptyIdSchema.max(64),
  name: z.string().trim().min(1).max(120),
  kind: TerrainLayerKindSchema,
  visible: z.boolean().default(true),
  locked: z.boolean().default(false),
  renderBand: z.enum(['ground_base', 'ground_overlay']).default('ground_base'),
  zOrder: z.number().int().default(0),
  cells: z.record(z.string(), TerrainCellSchema).default({}),
});

export type TerrainLayer = z.infer<typeof TerrainLayerSchema>;

export const BlueprintObjectFallbackSchema = z.object({
  category: z.string().trim().min(1).max(64),
  visualWidth: z.number().int().positive().max(2048),
  visualHeight: z.number().int().positive().max(2048),
  groundAnchorX: z.number().finite(),
  groundAnchorY: z.number().finite(),
  collisionShape: SpatialCollisionShapeSchema.default({ shape: 'none' }),
  renderBand: RenderBandSchema.default('y_sorted_actors'),
  overlapBehavior: OverlapFadeBehaviorSchema.default({
    fadeOnActorOverlap: false,
    fadedOpacity: 0.35,
    overlapZoneRect: null,
  }),
  colorHint: z.string().trim().max(32).default('#22c55e'),
});

export type BlueprintObjectFallback = z.infer<typeof BlueprintObjectFallbackSchema>;

export const PlacedObjectInstanceSchema = z.object({
  instanceId: NonEmptyIdSchema.max(64),
  label: z.string().trim().min(1).max(120),
  objectDefId: NonEmptyIdSchema.nullable().default(null),
  objectRevisionId: NonEmptyIdSchema.nullable().default(null),
  missingAssetSlotId: NonEmptyIdSchema.nullable().default(null),
  blueprintFallback: BlueprintObjectFallbackSchema.nullable().default(null),
  worldX: z.number().finite(),
  worldY: z.number().finite(),
  scale: z.number().finite().positive().max(16).default(1),
  orientation: z.string().trim().max(32).default('none'),
  depthOffset: z.number().finite().default(0),
  elevationTier: z.number().int().min(-32).max(64).default(0),
  visible: z.boolean().default(true),
  snapToGrid: z.boolean().default(false),
});

export type PlacedObjectInstance = z.infer<typeof PlacedObjectInstanceSchema>;

export const PlacedStructurePartOverrideSchema = z.object({
  partId: NonEmptyIdSchema.max(64),
  visible: z.boolean().nullable().default(null),
  localDepthOffsetOverride: z.number().finite().nullable().default(null),
  elevationTierOffsetOverride: z.number().int().min(-16).max(32).nullable().default(null),
  collisionOverride: SpatialCollisionShapeSchema.nullable().default(null),
});

export type PlacedStructurePartOverride = z.infer<typeof PlacedStructurePartOverrideSchema>;

export const BlueprintStructurePartSchema = z.object({
  partId: NonEmptyIdSchema.max(64),
  label: z.string().trim().min(1).max(120),
  role: ModularStructurePartRoleSchema,
  localX: z.number().finite(),
  localY: z.number().finite(),
  width: z.number().int().positive().max(4096),
  height: z.number().int().positive().max(4096),
  localDepthOffset: z.number().finite().default(0),
  renderBand: RenderBandSchema.default('y_sorted_actors'),
  elevationTierOffset: z.number().int().min(-16).max(32).default(0),
  collisionOverride: SpatialCollisionShapeSchema.nullable().default(null),
  walkableDeck: z.boolean().default(false),
  overlapBehavior: OverlapFadeBehaviorSchema.nullable().default(null),
  visibleByDefault: z.boolean().default(true),
  colorHint: z.string().trim().max(32).default('#6366f1'),
});

export type BlueprintStructurePart = z.infer<typeof BlueprintStructurePartSchema>;

export const BlueprintStructureFallbackSchema = z.object({
  category: z.string().trim().min(1).max(64),
  footprintWidth: z.number().positive().max(8192),
  footprintHeight: z.number().positive().max(8192),
  groundAnchorX: z.number().finite().default(0),
  groundAnchorY: z.number().finite().default(0),
  parts: z.array(BlueprintStructurePartSchema).default([]),
  entranceSockets: z
    .array(
      z.object({
        socketId: NonEmptyIdSchema,
        label: z.string().trim().min(1).max(120),
        localX: z.number().finite(),
        localY: z.number().finite(),
        width: z.number().positive(),
        height: z.number().positive(),
      }),
    )
    .default([]),
});

export type BlueprintStructureFallback = z.infer<typeof BlueprintStructureFallbackSchema>;

export const PlacedStructureInstanceSchema = z.object({
  instanceId: NonEmptyIdSchema.max(64),
  label: z.string().trim().min(1).max(120),
  structureDefId: NonEmptyIdSchema.nullable().default(null),
  structureRevisionId: NonEmptyIdSchema.nullable().default(null),
  missingAssetSlotId: NonEmptyIdSchema.nullable().default(null),
  blueprintFallback: BlueprintStructureFallbackSchema.nullable().default(null),
  worldX: z.number().finite(),
  worldY: z.number().finite(),
  scale: z.number().finite().positive().max(16).default(1),
  depthOffset: z.number().finite().default(0),
  elevationTier: z.number().int().min(-32).max(64).default(0),
  visible: z.boolean().default(true),
  snapToGrid: z.boolean().default(true),
  partOverrides: z.array(PlacedStructurePartOverrideSchema).default([]),
});

export type PlacedStructureInstance = z.infer<typeof PlacedStructureInstanceSchema>;

export const CollisionCellOverrideSchema = z.object({
  col: z.number().int().nonnegative(),
  row: z.number().int().nonnegative(),
  mode: MapCollisionModeSchema,
  elevationTier: z.number().int().min(-32).max(64).default(0),
  notes: z.string().max(240).default(''),
});

export type CollisionCellOverride = z.infer<typeof CollisionCellOverrideSchema>;

export const MapCollisionRegionSchema = z.object({
  regionId: NonEmptyIdSchema.max(64),
  label: z.string().trim().min(1).max(120),
  mode: MapCollisionModeSchema,
  shape: SpatialCollisionShapeSchema,
  originX: z.number().finite(),
  originY: z.number().finite(),
  elevationTier: z.number().int().min(-32).max(64).default(0),
  notes: z.string().max(240).default(''),
});

export type MapCollisionRegion = z.infer<typeof MapCollisionRegionSchema>;

export const MapElevationRegionSchema = z.object({
  regionId: NonEmptyIdSchema.max(64),
  label: z.string().trim().min(1).max(120),
  rect: z.object({
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().positive(),
    height: z.number().finite().positive(),
  }),
  elevationTier: z.number().int().min(-32).max(64),
  elevationPx: z.number().finite().min(-4096).max(4096),
  walkableSurfaceElevationPx: z.number().finite().min(-4096).max(4096).nullable().default(null),
  notes: z.string().max(240).default(''),
});

export type MapElevationRegion = z.infer<typeof MapElevationRegionSchema>;

export const MapRampTransitionSchema = z.object({
  rampId: NonEmptyIdSchema.max(64),
  label: z.string().trim().min(1).max(120),
  rect: z.object({
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().positive(),
    height: z.number().finite().positive(),
  }),
  fromTier: z.number().int().min(-32).max(64),
  toTier: z.number().int().min(-32).max(64),
  axis: z.enum(['north_south', 'east_west']),
  notes: z.string().max(240).default(''),
});

export type MapRampTransition = z.infer<typeof MapRampTransitionSchema>;

export const MapSpawnPointSchema = z.object({
  spawnId: NonEmptyIdSchema.max(64),
  label: z.string().trim().min(1).max(120),
  worldX: z.number().finite(),
  worldY: z.number().finite(),
  elevationTier: z.number().int().min(-32).max(64).default(0),
  facingDirection: z.enum(['S', 'SW', 'W', 'NW', 'N', 'NE', 'E', 'SE']).default('S'),
});

export type MapSpawnPoint = z.infer<typeof MapSpawnPointSchema>;

export const MissingProductionAssetSlotSchema = z.object({
  slotId: NonEmptyIdSchema.max(80),
  role: z.enum(['terrain_set', 'environment_object', 'modular_structure']),
  title: z.string().trim().min(1).max(160),
  category: z.string().trim().min(1).max(64),
  expectedDimensions: z.object({
    width: z.number().int().positive().max(4096),
    height: z.number().int().positive().max(4096),
  }),
  requiredTileIds: z.array(z.string().trim().min(1).max(64)).default([]),
  requiredPartRoles: z.array(ModularStructurePartRoleSchema).default([]),
  notes: z.string().max(600).default(''),
  boundDefinitionId: NonEmptyIdSchema.nullable().default(null),
  boundRevisionId: NonEmptyIdSchema.nullable().default(null),
});

export type MissingProductionAssetSlot = z.infer<typeof MissingProductionAssetSlotSchema>;

export const MapCollisionDataSchema = z.object({
  cellOverrides: z.array(CollisionCellOverrideSchema).default([]),
  regions: z.array(MapCollisionRegionSchema).default([]),
});

export const MapElevationDataSchema = z.object({
  regions: z.array(MapElevationRegionSchema).default([]),
  ramps: z.array(MapRampTransitionSchema).default([]),
});

export const MapRevisionSchema = z.object({
  mapId: NonEmptyIdSchema,
  revisionId: NonEmptyIdSchema,
  revisionNumber: z.number().int().positive(),
  parentRevisionId: NonEmptyIdSchema.nullable().default(null),
  createdAt: IsoTimestampSchema,
  authorId: NonEmptyIdSchema.default('studio-local-user'),
  operation: EnvironmentRevisionOperationSchema.default('create'),
  summary: z.string().trim().min(1).max(500),
  gridConfig: MapGridConfigSchema,
  terrainLayers: z.array(TerrainLayerSchema).default([]),
  placedObjects: z.array(PlacedObjectInstanceSchema).default([]),
  placedStructures: z.array(PlacedStructureInstanceSchema).default([]),
  collisionData: MapCollisionDataSchema.default({ cellOverrides: [], regions: [] }),
  elevationData: MapElevationDataSchema.default({ regions: [], ramps: [] }),
  spawnPoints: z.array(MapSpawnPointSchema).default([]),
  dependencyPins: z.array(EnvironmentDefinitionPinSchema).default([]),
  missingAssetSlots: z.array(MissingProductionAssetSlotSchema).default([]),
  notes: z.string().max(2000).default(''),
});

export type MapRevision = z.infer<typeof MapRevisionSchema>;

export const EnvironmentMapProjectSchema = z.object({
  mapId: NonEmptyIdSchema,
  title: z.string().trim().min(1).max(160),
  slug: z.string().trim().min(1).max(128),
  description: z.string().max(2000).default(''),
  tags: z.array(z.string().trim().min(1).max(64)).default([]),
  currentRevision: z.number().int().positive(),
  currentRevisionId: NonEmptyIdSchema,
  revisions: z.array(MapRevisionSchema).min(1),
  provenance: EnvironmentDefinitionProvenanceSchema,
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
});

export type EnvironmentMapProject = z.infer<typeof EnvironmentMapProjectSchema>;

export interface MapDefinitionsLookup {
  terrainSetsByRevisionId: Record<string, TerrainTileSetRevision | undefined>;
  objectsByRevisionId: Record<string, EnvironmentObjectRevision | undefined>;
  structuresByRevisionId: Record<string, ModularStructureRevision | undefined>;
}

export interface MapDependencyIntegrityReport {
  valid: boolean;
  healthy: boolean;
  dependencyErrors: EnvironmentValidationIssue[];
  consistencyWarnings: EnvironmentValidationIssue[];
  missingProductionAssets: MissingProductionAssetSlot[];
}

export type MapStructurePartRoleValue = ModularStructurePartRole;
export type MapElevationMetaValue = z.infer<typeof ElevationMetadataSchema>;
