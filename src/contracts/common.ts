import { z } from 'zod';

/**
 * Primitive identifiers, cryptographic digests, pixel geometry,
 * and shared domain enums for RPG Development Generation 2.
 */

export const NonEmptyIdSchema = z.string().trim().min(1).max(128);

export const AssetIdSchema = NonEmptyIdSchema.describe('Path-independent canonical asset identity');
export const VersionIdSchema = NonEmptyIdSchema.describe('Immutable asset version identity');
export const LayerIdSchema = NonEmptyIdSchema.describe('Stable layer identity within an asset');
export const PackageIdSchema = NonEmptyIdSchema.describe('Deployment or inspection package identity');
export const RuntimeTargetIdSchema = NonEmptyIdSchema.describe('Target runtime identifier');

export const Sha256HexSchema = z
  .string()
  .regex(/^[a-f0-9]{64}$/, 'Must be a lowercase 64-character hexadecimal SHA-256 digest');

export const IsoTimestampSchema = z
  .string()
  .min(1)
  .refine((value) => !Number.isNaN(Date.parse(value)), {
    message: 'Must be a valid ISO-8601 timestamp string',
  });

export const SemverSchema = z
  .string()
  .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z-.]+)?$/, 'Must follow semantic versioning (MAJOR.MINOR.PATCH)');

export const IntegerDimensionsSchema = z.object({
  width: z.number().int().finite().positive(),
  height: z.number().int().finite().positive(),
});

export const IntegerPixelPointSchema = z.object({
  x: z.number().int().finite(),
  y: z.number().int().finite(),
});

export const IntegerPixelRectSchema = z.object({
  x: z.number().int().finite().nonnegative(),
  y: z.number().int().finite().nonnegative(),
  width: z.number().int().finite().positive(),
  height: z.number().int().finite().positive(),
});

export const FractionalPointSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
});

export const FractionalOffsetSchema = z.object({
  dx: z.number().finite(),
  dy: z.number().finite(),
});

export const DirectionSchemeSchema = z.enum(['none', '2_dir', '4_dir', '8_dir', 'custom']);

export const StandardDirectionKeySchema = z.enum([
  'NONE',
  'S',
  'SW',
  'W',
  'NW',
  'N',
  'NE',
  'E',
  'SE',
]);

export const DirectionKeySchema = z.union([
  StandardDirectionKeySchema,
  z.string().trim().min(1).max(32),
]);

export const AlphaProfileSchema = z.enum([
  'binary_pixel_art',
  'antialiased_rgba',
  'additive_vfx',
]);

export const ExportModeSchema = z.enum(['canonical_frames', 'packed_atlas', 'dual']);

export const AssetKindSchema = z.enum([
  'character_body',
  'character_part',
  'monster',
  'npc',
  'equipment',
  'prop',
  'terrain_tile',
  'vfx',
  'ui_icon',
  'composite_assembly',
]);

export type AssetId = z.infer<typeof AssetIdSchema>;
export type VersionId = z.infer<typeof VersionIdSchema>;
export type LayerId = z.infer<typeof LayerIdSchema>;
export type PackageId = z.infer<typeof PackageIdSchema>;
export type RuntimeTargetId = z.infer<typeof RuntimeTargetIdSchema>;
export type Sha256Hex = z.infer<typeof Sha256HexSchema>;
export type IntegerDimensions = z.infer<typeof IntegerDimensionsSchema>;
export type IntegerPixelPoint = z.infer<typeof IntegerPixelPointSchema>;
export type IntegerPixelRect = z.infer<typeof IntegerPixelRectSchema>;
export type FractionalPoint = z.infer<typeof FractionalPointSchema>;
export type FractionalOffset = z.infer<typeof FractionalOffsetSchema>;
export type DirectionScheme = z.infer<typeof DirectionSchemeSchema>;
export type DirectionKey = z.infer<typeof DirectionKeySchema>;
export type AlphaProfile = z.infer<typeof AlphaProfileSchema>;
export type ExportMode = z.infer<typeof ExportModeSchema>;
export type AssetKind = z.infer<typeof AssetKindSchema>;
