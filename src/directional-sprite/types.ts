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
import { DirectionSchemeConfigSchema } from './schemes.ts';

export const DIRECTIONAL_SPRITE_SETTING_PREFIX = 'directional_sprite.set.';

export function getDirectionalSpriteSettingKey(spriteSetId: string): string {
  return `${DIRECTIONAL_SPRITE_SETTING_PREFIX}${spriteSetId}`;
}

export const DirectionalSubjectKindSchema = z.enum([
  'character',
  'monster',
  'npc',
  'prop',
  'equipment',
  'vfx',
  'custom',
]);

export const DirectionalCoordinateSystemSchema = z.object({
  originConvention: z.enum(['top_left', 'pivot_relative']).default('top_left'),
  yAxisDirection: z.literal('down_positive').default('down_positive'),
  referenceFrameDimensions: IntegerDimensionsSchema.nullable().default(null),
  notes: z.string().max(500).default(''),
});

export const DirectionalPivotSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
});

export const DirectionalBaselineSchema = z.object({
  groundContactY: z.number().finite(),
  groundContactX: z.number().finite().nullable().default(null),
  note: z.string().max(300).default(''),
});

export const DirectionalAnchorKindSchema = z.enum([
  'hand',
  'weapon',
  'head',
  'torso',
  'mount',
  'vfx',
  'ground',
  'custom',
]);

export const DirectionalAnchorOverrideSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  visible: z.boolean().default(true),
  note: z.string().max(240).optional(),
});

export const DirectionalAnchorSchema = z.object({
  anchorId: NonEmptyIdSchema,
  name: z.string().trim().min(1).max(80),
  kind: DirectionalAnchorKindSchema.default('custom'),
  x: z.number().finite(),
  y: z.number().finite(),
  visible: z.boolean().default(true),
  directionOverrides: z.record(z.string(), DirectionalAnchorOverrideSchema).default({}),
});

export const DirectionalArtworkRefSchema = z.object({
  assetId: AssetIdSchema,
  versionId: VersionIdSchema,
  rootOriginalVersionId: VersionIdSchema,
  sourceBlobSha256: Sha256HexSchema,
  naturalDimensions: IntegerDimensionsSchema,
  sourceRegion: IntegerPixelRectSchema.nullable().default(null),
  assetSlug: z.string().trim().min(1).max(128).optional(),
  versionSemver: z.string().trim().min(1).max(64).optional(),
});

export const DirectionalFrameTransformSchema = z.object({
  offsetX: z.number().finite().default(0),
  offsetY: z.number().finite().default(0),
  scaleX: z.number().finite().positive().default(1),
  scaleY: z.number().finite().positive().default(1),
  rotationDeg: z.number().finite().default(0),
  flipX: z.boolean().default(false),
  flipY: z.boolean().default(false),
});

export const DirectionalAlignmentOverrideSchema = z.object({
  dx: z.number().finite().default(0),
  dy: z.number().finite().default(0),
  pivotX: z.number().finite().nullable().default(null),
  pivotY: z.number().finite().nullable().default(null),
  groundContactY: z.number().finite().nullable().default(null),
  groundContactX: z.number().finite().nullable().default(null),
  note: z.string().max(240).default(''),
});

export const DirectionMirrorAssignmentSchema = z.object({
  isMirrored: z.boolean().default(false),
  sourceDirectionId: NonEmptyIdSchema.max(32).nullable().default(null),
  axis: z.enum(['horizontal', 'vertical']).default('horizontal'),
  reason: z.string().max(300).default(''),
});

export const DirectionalSpriteEntrySchema = z.object({
  directionId: NonEmptyIdSchema.max(32),
  orderIndex: z.number().int().nonnegative(),
  visible: z.boolean().default(true),
  available: z.boolean().default(true),
  artworkRef: DirectionalArtworkRefSchema.nullable().default(null),
  transform: DirectionalFrameTransformSchema.default({
    offsetX: 0,
    offsetY: 0,
    scaleX: 1,
    scaleY: 1,
    rotationDeg: 0,
    flipX: false,
    flipY: false,
  }),
  alignmentOverride: DirectionalAlignmentOverrideSchema.nullable().default(null),
  mirrorConfig: DirectionMirrorAssignmentSchema.default({
    isMirrored: false,
    sourceDirectionId: null,
    axis: 'horizontal',
    reason: '',
  }),
  notes: z.string().max(500).default(''),
});

export const MirroringPolicyModeSchema = z.enum([
  'permitted',
  'prohibited',
  'per_direction_override',
]);

export const PerDirectionMirrorOverrideSchema = z.object({
  allowMirror: z.boolean(),
  axis: z.enum(['horizontal', 'vertical']).default('horizontal'),
  preferredSourceDirectionId: NonEmptyIdSchema.max(32).nullable().default(null),
  reason: z.string().trim().min(1).max(300),
});

export const MirroringExceptionSchema = z.object({
  exceptionId: NonEmptyIdSchema,
  directionId: NonEmptyIdSchema.max(32),
  rule: z.enum(['force_prohibit', 'force_permit']),
  reason: z.string().trim().min(1).max(300),
});

export const MirroringPolicySchema = z.object({
  policyMode: MirroringPolicyModeSchema.default('per_direction_override'),
  /**
   * Explicitly forbids implicit auto-mirroring when an opposite direction is missing.
   */
  autoMirrorMissingDirections: z.literal(false).default(false),
  perDirectionOverrides: z.record(z.string(), PerDirectionMirrorOverrideSchema).default({}),
  exceptions: z.array(MirroringExceptionSchema).default([]),
  policyNotes: z.string().max(500).default(''),
});

export const DirectionalSpriteProvenanceRefSchema = z.object({
  sourceAssetId: AssetIdSchema.nullable().default(null),
  sourceVersionId: VersionIdSchema.nullable().default(null),
  rootOriginalVersionId: VersionIdSchema.nullable().default(null),
  authorId: NonEmptyIdSchema.default('studio-local-user'),
  createdAt: IsoTimestampSchema,
});

export const DirectionalSpriteRevisionEntrySchema = z.object({
  revision: z.number().int().positive(),
  recordedAt: IsoTimestampSchema,
  authorId: NonEmptyIdSchema,
  operation: z.enum(['create', 'update', 'assign_artwork', 'configure_mirror', 'update_alignment']),
  summary: z.string().trim().min(1).max(500),
  referencedAssetVersions: z
    .array(
      z.object({
        directionId: NonEmptyIdSchema.max(32),
        assetId: AssetIdSchema,
        versionId: VersionIdSchema,
        sourceBlobSha256: Sha256HexSchema,
      }),
    )
    .default([]),
});

export const DirectionalSpriteSetSchema = z.object({
  spriteSetId: NonEmptyIdSchema,
  title: z.string().trim().min(1).max(160),
  slug: z.string().trim().min(1).max(128),
  subjectKind: DirectionalSubjectKindSchema.default('character'),
  logicalCategory: NonEmptyIdSchema.default('character_sprites'),
  currentRevision: z.number().int().positive().default(1),
  directionScheme: DirectionSchemeConfigSchema,
  coordinateSystem: DirectionalCoordinateSystemSchema.default({
    originConvention: 'top_left',
    yAxisDirection: 'down_positive',
    referenceFrameDimensions: null,
    notes: '',
  }),
  pivot: DirectionalPivotSchema.nullable().default(null),
  baseline: DirectionalBaselineSchema.nullable().default(null),
  anchors: z.array(DirectionalAnchorSchema).default([]),
  mirroringPolicy: MirroringPolicySchema.default({
    policyMode: 'per_direction_override',
    autoMirrorMissingDirections: false,
    perDirectionOverrides: {},
    exceptions: [],
    policyNotes: '',
  }),
  directions: z.record(z.string(), DirectionalSpriteEntrySchema).default({}),
  provenance: DirectionalSpriteProvenanceRefSchema,
  history: z.array(DirectionalSpriteRevisionEntrySchema).min(1),
  notes: z.string().max(2000).default(''),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
});

export type DirectionalSubjectKind = z.infer<typeof DirectionalSubjectKindSchema>;
export type DirectionalCoordinateSystem = z.infer<typeof DirectionalCoordinateSystemSchema>;
export type DirectionalPivot = z.infer<typeof DirectionalPivotSchema>;
export type DirectionalBaseline = z.infer<typeof DirectionalBaselineSchema>;
export type DirectionalAnchorKind = z.infer<typeof DirectionalAnchorKindSchema>;
export type DirectionalAnchorOverride = z.infer<typeof DirectionalAnchorOverrideSchema>;
export type DirectionalAnchor = z.infer<typeof DirectionalAnchorSchema>;
export type DirectionalArtworkRef = z.infer<typeof DirectionalArtworkRefSchema>;
export type DirectionalFrameTransform = z.infer<typeof DirectionalFrameTransformSchema>;
export type DirectionalAlignmentOverride = z.infer<typeof DirectionalAlignmentOverrideSchema>;
export type DirectionMirrorAssignment = z.infer<typeof DirectionMirrorAssignmentSchema>;
export type DirectionalSpriteEntry = z.infer<typeof DirectionalSpriteEntrySchema>;
export type MirroringPolicyMode = z.infer<typeof MirroringPolicyModeSchema>;
export type PerDirectionMirrorOverride = z.infer<typeof PerDirectionMirrorOverrideSchema>;
export type MirroringException = z.infer<typeof MirroringExceptionSchema>;
export type MirroringPolicy = z.infer<typeof MirroringPolicySchema>;
export type DirectionalSpriteProvenanceRef = z.infer<typeof DirectionalSpriteProvenanceRefSchema>;
export type DirectionalSpriteRevisionEntry = z.infer<typeof DirectionalSpriteRevisionEntrySchema>;
export type DirectionalSpriteSet = z.infer<typeof DirectionalSpriteSetSchema>;
