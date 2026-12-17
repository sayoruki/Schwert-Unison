import { z } from 'zod';
import {
  AssetIdSchema,
  AssetKindSchema,
  IsoTimestampSchema,
  NonEmptyIdSchema,
  Sha256HexSchema,
  VersionIdSchema,
} from '../contracts/common.ts';
import { SpatialCollisionShapeSchema } from '../spatial/index.ts';

export const PLAYGROUND_SESSION_PREFIX = 'playground.session.';
export const DEFAULT_PLAYGROUND_SESSION_ID = 'default-playground-session';

export function getPlaygroundSessionSettingKey(sessionId: string): string {
  return `${PLAYGROUND_SESSION_PREFIX}${sessionId}`;
}

export const PLAYGROUND_COMPATIBLE_ASSET_KINDS = [
  'character_body',
  'character_part',
  'monster',
  'npc',
  'composite_assembly',
] as const;

export const PlaygroundCompatibleAssetKindSchema = z.enum(PLAYGROUND_COMPATIBLE_ASSET_KINDS);
export type PlaygroundCompatibleAssetKind = z.infer<typeof PlaygroundCompatibleAssetKindSchema>;

export const CharacterCapabilityLevelSchema = z.enum([
  'level_1_static_sprite',
  'level_2_frame_animation',
  'level_3_directional',
  'level_4_complete_animated',
]);
export type CharacterCapabilityLevel = z.infer<typeof CharacterCapabilityLevelSchema>;

export interface CharacterCapabilityAnimationSummary {
  animationId: string;
  title: string;
  category: string;
  customCategoryLabel: string | null;
  currentRevisionId: string;
  currentRevisionNumber: number;
  schemeKind: string;
  availableDirections: string[];
  missingDirections: string[];
  totalFrameCount: number;
  defaultFps: number;
  loopMode: string;
  playbackOrder: string;
  frameDurationsMsByDirection: Record<string, number[]>;
  linkedSpriteSetId: string | null;
}

export interface CharacterCapabilityReport {
  compatible: boolean;
  incompatibilityReason: string | null;
  capabilityLevel: CharacterCapabilityLevel;
  capabilityLabel: string;
  isStaticOnly: boolean;
  supportsMovementTesting: boolean;
  supportsAnimationPlayback: boolean;
  supportsDirectionalSwitching: boolean;
  pinnedAssetId: string;
  pinnedVersionId: string;
  pinnedSemver: string;
  sourceDimensions: { width: number; height: number };
  availableDirections: string[];
  missingDirections: string[];
  availableAnimations: CharacterCapabilityAnimationSummary[];
  missingExpectedAnimations: string[];
  linkedSpriteSetIds: string[];
  warnings: string[];
}

export const PlaygroundCharacterPinSchema = z.object({
  assetId: AssetIdSchema,
  versionId: VersionIdSchema,
  semver: z.string().trim().min(1).max(64),
  assetKind: AssetKindSchema,
  slug: z.string().trim().min(1).max(128),
  displayName: z.string().trim().min(1).max(160),
  sourceBlobSha256: Sha256HexSchema,
  naturalDimensions: z.object({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  }),
  selectedDirectionalSpriteSetId: NonEmptyIdSchema.nullable().default(null),
  selectedDirectionalSpriteRevision: z.number().int().positive().nullable().default(null),
  selectedAnimationId: NonEmptyIdSchema.nullable().default(null),
  selectedAnimationRevisionId: NonEmptyIdSchema.nullable().default(null),
});
export type PlaygroundCharacterPin = z.infer<typeof PlaygroundCharacterPinSchema>;

export const PlaygroundMapSourceSchema = z.enum([
  'saved_map_revision',
  'canonical_homestead_baseline',
]);
export type PlaygroundMapSource = z.infer<typeof PlaygroundMapSourceSchema>;

export const PlaygroundMapPinSchema = z.object({
  source: PlaygroundMapSourceSchema.default('canonical_homestead_baseline'),
  mapId: NonEmptyIdSchema.default('map-small-riverside-homestead'),
  revisionId: NonEmptyIdSchema.default('maprev-homestead-1'),
  revisionNumber: z.number().int().positive().default(1),
  title: z.string().trim().min(1).max(160).default('Small Riverside Homestead'),
});
export type PlaygroundMapPin = z.infer<typeof PlaygroundMapPinSchema>;

export const PlaygroundMovementStateSchema = z.object({
  worldX: z.number().finite().default(304),
  worldY: z.number().finite().default(368),
  elevationTier: z.number().int().default(0),
  elevationPx: z.number().finite().default(0),
  speedPxPerSec: z.number().finite().min(20).max(400).default(120),
  testingEnabled: z.boolean().default(true),
  paused: z.boolean().default(false),
  facingDirectionId: NonEmptyIdSchema.max(32).default('S'),
  isMoving: z.boolean().default(false),
});
export type PlaygroundMovementState = z.infer<typeof PlaygroundMovementStateSchema>;

export const PlaygroundCollisionConfigSchema = z.object({
  collisionEnabled: z.boolean().default(true),
  /**
   * Explicit sprite-local ground anchor (in sprite pixels from top-left).
   * Must be explicitly authored/configured rather than silently treated as canonical.
   */
  groundAnchorX: z.number().finite().default(16),
  groundAnchorY: z.number().finite().default(44),
  spriteScale: z.number().finite().min(0.25).max(8).default(1),
  depthOffsetY: z.number().finite().default(0),
  footprint: SpatialCollisionShapeSchema.default({
    shape: 'rect',
    offsetX: -8,
    offsetY: -6,
    width: 16,
    height: 8,
  }),
});
export type PlaygroundCollisionConfig = z.infer<typeof PlaygroundCollisionConfigSchema>;

export const PlaygroundCameraModeSchema = z.enum(['follow', 'free']);
export type PlaygroundCameraMode = z.infer<typeof PlaygroundCameraModeSchema>;

export const PlaygroundCameraConfigSchema = z.object({
  mode: PlaygroundCameraModeSchema.default('follow'),
  zoom: z.number().finite().min(0.5).max(4).default(1.5),
  freeCenterX: z.number().finite().default(304),
  freeCenterY: z.number().finite().default(368),
  smoothFollow: z.boolean().default(true),
  clampToMapBounds: z.boolean().default(true),
});
export type PlaygroundCameraConfig = z.infer<typeof PlaygroundCameraConfigSchema>;

export const PlaygroundAnimationTestStateSchema = z.object({
  selectedCategory: z.string().trim().min(1).max(80).default('idle'),
  isPlaying: z.boolean().default(false),
  speedScale: z.number().finite().min(0.1).max(4).default(1),
  manualFrameIndex: z.number().int().nonnegative().default(0),
});
export type PlaygroundAnimationTestState = z.infer<typeof PlaygroundAnimationTestStateSchema>;

export const PlaygroundDebugConfigSchema = z.object({
  showDebugOverlay: z.boolean().default(true),
  showTileGrid: z.boolean().default(false),
  showCollisionBoxes: z.boolean().default(true),
  showElevationOverlay: z.boolean().default(false),
  showCharacterAnchorAndBounds: z.boolean().default(true),
});
export type PlaygroundDebugConfig = z.infer<typeof PlaygroundDebugConfigSchema>;

export const PlaygroundEventKindSchema = z.enum([
  'session_initialized',
  'character_selected',
  'map_revision_selected',
  'movement_blocked',
  'collision_mode_changed',
  'elevation_changed',
  'direction_changed',
  'animation_started',
  'animation_stopped',
  'missing_dependency_detected',
  'session_reset',
]);
export type PlaygroundEventKind = z.infer<typeof PlaygroundEventKindSchema>;

export const PlaygroundEventLogEntrySchema = z.object({
  eventId: NonEmptyIdSchema,
  timestamp: IsoTimestampSchema,
  kind: PlaygroundEventKindSchema,
  message: z.string().trim().min(1).max(500),
});
export type PlaygroundEventLogEntry = z.infer<typeof PlaygroundEventLogEntrySchema>;

export const PlaygroundSessionRecordSchema = z.object({
  sessionId: NonEmptyIdSchema.default(DEFAULT_PLAYGROUND_SESSION_ID),
  title: z.string().trim().min(1).max(160).default('Default Character Playground Session'),
  characterPin: PlaygroundCharacterPinSchema.nullable().default(null),
  mapPin: PlaygroundMapPinSchema.default({
    source: 'canonical_homestead_baseline',
    mapId: 'map-small-riverside-homestead',
    revisionId: 'maprev-homestead-1',
    revisionNumber: 1,
    title: 'Small Riverside Homestead',
  }),
  movement: PlaygroundMovementStateSchema.default({
    worldX: 304,
    worldY: 368,
    elevationTier: 0,
    elevationPx: 0,
    speedPxPerSec: 120,
    testingEnabled: true,
    paused: false,
    facingDirectionId: 'S',
    isMoving: false,
  }),
  collision: PlaygroundCollisionConfigSchema.default({
    collisionEnabled: true,
    groundAnchorX: 16,
    groundAnchorY: 44,
    spriteScale: 1,
    depthOffsetY: 0,
    footprint: {
      shape: 'rect',
      offsetX: -8,
      offsetY: -6,
      width: 16,
      height: 8,
    },
  }),
  camera: PlaygroundCameraConfigSchema.default({
    mode: 'follow',
    zoom: 1.5,
    freeCenterX: 304,
    freeCenterY: 368,
    smoothFollow: true,
    clampToMapBounds: true,
  }),
  animationState: PlaygroundAnimationTestStateSchema.default({
    selectedCategory: 'idle',
    isPlaying: false,
    speedScale: 1,
    manualFrameIndex: 0,
  }),
  debug: PlaygroundDebugConfigSchema.default({
    showDebugOverlay: true,
    showTileGrid: false,
    showCollisionBoxes: true,
    showElevationOverlay: false,
    showCharacterAnchorAndBounds: true,
  }),
  eventLog: z.array(PlaygroundEventLogEntrySchema).max(200).default([]),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
});
export type PlaygroundSessionRecord = z.infer<typeof PlaygroundSessionRecordSchema>;
