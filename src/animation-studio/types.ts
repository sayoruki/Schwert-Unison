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
import { DirectionSchemeConfigSchema } from '../directional-sprite/schemes.ts';
import { DirectionalSubjectKindSchema } from '../directional-sprite/types.ts';

export const ANIMATION_SETTING_PREFIX = 'animation_studio.anim.';
export const ANIMATION_CUSTOM_CATEGORIES_SETTING_KEY = 'animation_studio.custom_categories';

export function getAnimationSettingKey(animationId: string): string {
  return `${ANIMATION_SETTING_PREFIX}${animationId}`;
}

export const AnimationStudioCategorySchema = z.enum([
  'idle',
  'walk',
  'run',
  'attack',
  'combo',
  'skill',
  'magic',
  'defensive',
  'reaction',
  'interaction',
  'emote',
  'custom',
]);

export type AnimationStudioCategory = z.infer<typeof AnimationStudioCategorySchema>;

export interface BuiltInAnimationCategoryInfo {
  id: AnimationStudioCategory;
  label: string;
  group: string;
}

export const BUILT_IN_ANIMATION_CATEGORIES: BuiltInAnimationCategoryInfo[] = [
  { id: 'idle', label: 'Idle', group: 'Core' },
  { id: 'walk', label: 'Walk', group: 'Movement' },
  { id: 'run', label: 'Run', group: 'Movement' },
  { id: 'attack', label: 'Attack', group: 'Combat' },
  { id: 'combo', label: 'Combo', group: 'Combat' },
  { id: 'skill', label: 'Skills', group: 'Combat' },
  { id: 'magic', label: 'Magic', group: 'Magic' },
  { id: 'defensive', label: 'Defensive', group: 'Combat' },
  { id: 'reaction', label: 'Reactions', group: 'Reactions' },
  { id: 'interaction', label: 'Interactions', group: 'World' },
  { id: 'emote', label: 'Emotes', group: 'Social' },
  { id: 'custom', label: 'Custom', group: 'Custom' },
];

export const CustomAnimationCategorySchema = z.object({
  categoryId: NonEmptyIdSchema.max(64),
  label: z.string().trim().min(1).max(80),
  description: z.string().max(300).default(''),
  createdAt: IsoTimestampSchema,
});

export type CustomAnimationCategory = z.infer<typeof CustomAnimationCategorySchema>;

export const LibraryAssetFrameRefSchema = z.object({
  refKind: z.literal('library_asset'),
  assetId: AssetIdSchema,
  versionId: VersionIdSchema,
  rootOriginalVersionId: VersionIdSchema,
  sourceBlobSha256: Sha256HexSchema,
  naturalDimensions: IntegerDimensionsSchema,
  sourceRegion: IntegerPixelRectSchema.nullable().default(null),
  assetSlug: z.string().trim().min(1).max(128).optional(),
  versionSemver: z.string().trim().min(1).max(64).optional(),
});

export const DirectionalSpriteFrameRefSchema = z.object({
  refKind: z.literal('directional_sprite'),
  spriteSetId: NonEmptyIdSchema,
  spriteRevision: z.number().int().positive(),
  directionId: NonEmptyIdSchema.max(32),
  assetId: AssetIdSchema,
  versionId: VersionIdSchema,
  rootOriginalVersionId: VersionIdSchema,
  sourceBlobSha256: Sha256HexSchema,
  naturalDimensions: IntegerDimensionsSchema,
  sourceRegion: IntegerPixelRectSchema.nullable().default(null),
  inheritedFlipX: z.boolean().default(false),
  inheritedFlipY: z.boolean().default(false),
  spriteTitle: z.string().trim().min(1).max(160).optional(),
  assetSlug: z.string().trim().min(1).max(128).optional(),
});

export const AnimationFrameSourceRefSchema = z.discriminatedUnion('refKind', [
  LibraryAssetFrameRefSchema,
  DirectionalSpriteFrameRefSchema,
]);

export type LibraryAssetFrameRef = z.infer<typeof LibraryAssetFrameRefSchema>;
export type DirectionalSpriteFrameRef = z.infer<typeof DirectionalSpriteFrameRefSchema>;
export type AnimationFrameSourceRef = z.infer<typeof AnimationFrameSourceRefSchema>;

export const AnimationLoopModeSchema = z.enum(['loop', 'once', 'ping_pong']);
export const AnimationPlaybackOrderSchema = z.enum(['forward', 'reverse']);

export type AnimationLoopMode = z.infer<typeof AnimationLoopModeSchema>;
export type AnimationPlaybackOrder = z.infer<typeof AnimationPlaybackOrderSchema>;

export const AnimationStudioFrameSchema = z.object({
  frameId: NonEmptyIdSchema,
  orderIndex: z.number().int().nonnegative(),
  sourceRef: AnimationFrameSourceRefSchema,
  /**
   * Optional explicit frame duration in ms. When null, inherits sequence fpsOverride or revision defaultFps.
   */
  durationMs: z.number().finite().positive().max(60_000).nullable().default(null),
  offsetX: z.number().finite().default(0),
  offsetY: z.number().finite().default(0),
  flipX: z.boolean().default(false),
  flipY: z.boolean().default(false),
  notes: z.string().max(300).default(''),
});

export type AnimationStudioFrame = z.infer<typeof AnimationStudioFrameSchema>;

export const AnimationPlaybackConfigSchema = z.object({
  defaultFps: z.number().finite().positive().max(120).default(8),
  loopMode: AnimationLoopModeSchema.default('loop'),
  playbackOrder: AnimationPlaybackOrderSchema.default('forward'),
  defaultSpeedScale: z.number().finite().positive().min(0.1).max(10).default(1),
});

export type AnimationPlaybackConfig = z.infer<typeof AnimationPlaybackConfigSchema>;

export const DirectionalAnimationSequenceSchema = z.object({
  directionId: NonEmptyIdSchema.max(32),
  orderIndex: z.number().int().nonnegative(),
  fpsOverride: z.number().finite().positive().max(120).nullable().default(null),
  loopModeOverride: AnimationLoopModeSchema.nullable().default(null),
  speedScaleOverride: z.number().finite().positive().min(0.1).max(10).nullable().default(null),
  frames: z.array(AnimationStudioFrameSchema).default([]),
  notes: z.string().max(500).default(''),
});

export type DirectionalAnimationSequence = z.infer<typeof DirectionalAnimationSequenceSchema>;

export const AnimationReferencedSourceSummarySchema = z.object({
  refKind: z.enum(['library_asset', 'directional_sprite']),
  directionId: NonEmptyIdSchema.max(32),
  frameId: NonEmptyIdSchema,
  assetId: AssetIdSchema,
  versionId: VersionIdSchema,
  sourceBlobSha256: Sha256HexSchema,
  spriteSetId: NonEmptyIdSchema.nullable().default(null),
  spriteRevision: z.number().int().positive().nullable().default(null),
});

export type AnimationReferencedSourceSummary = z.infer<typeof AnimationReferencedSourceSummarySchema>;

export const AnimationRevisionSchema = z.object({
  revisionId: NonEmptyIdSchema,
  revisionNumber: z.number().int().positive(),
  parentRevisionId: NonEmptyIdSchema.nullable().default(null),
  recordedAt: IsoTimestampSchema,
  authorId: NonEmptyIdSchema.default('studio-local-user'),
  operation: z.enum([
    'create',
    'edit_frames',
    'edit_timing',
    'edit_directions',
    'edit_metadata',
    'branch_from_revision',
  ]),
  summary: z.string().trim().min(1).max(500),
  directionScheme: DirectionSchemeConfigSchema,
  linkedSpriteSetId: NonEmptyIdSchema.nullable().default(null),
  linkedSpriteRevision: z.number().int().positive().nullable().default(null),
  playbackConfig: AnimationPlaybackConfigSchema,
  sequences: z.record(z.string(), DirectionalAnimationSequenceSchema).default({}),
  referencedSources: z.array(AnimationReferencedSourceSummarySchema).default([]),
  notes: z.string().max(2000).default(''),
});

export type AnimationRevision = z.infer<typeof AnimationRevisionSchema>;

export const AnimationProvenanceSchema = z.object({
  authorId: NonEmptyIdSchema.default('studio-local-user'),
  createdAt: IsoTimestampSchema,
  sourceAssetId: AssetIdSchema.nullable().default(null),
  sourceVersionId: VersionIdSchema.nullable().default(null),
  sourceSpriteSetId: NonEmptyIdSchema.nullable().default(null),
  sourceSpriteRevision: z.number().int().positive().nullable().default(null),
  derivedFromAnimationId: NonEmptyIdSchema.nullable().default(null),
  derivedFromRevisionId: NonEmptyIdSchema.nullable().default(null),
});

export type AnimationProvenance = z.infer<typeof AnimationProvenanceSchema>;

export const AnimationAssetRecordSchema = z.object({
  animationId: NonEmptyIdSchema,
  slug: z.string().trim().min(1).max(128),
  title: z.string().trim().min(1).max(160),
  subjectKind: DirectionalSubjectKindSchema.default('character'),
  category: AnimationStudioCategorySchema.default('idle'),
  customCategoryId: NonEmptyIdSchema.max(64).nullable().default(null),
  customCategoryLabel: z.string().trim().min(1).max(80).nullable().default(null),
  currentRevision: z.number().int().positive(),
  currentRevisionId: NonEmptyIdSchema,
  revisions: z.array(AnimationRevisionSchema).min(1),
  provenance: AnimationProvenanceSchema,
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
});

export type AnimationAssetRecord = z.infer<typeof AnimationAssetRecordSchema>;
