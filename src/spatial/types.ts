import { z } from 'zod';
import { IntegerDimensionsSchema, NonEmptyIdSchema } from '../contracts/common.ts';

/**
 * Shared spatial domain contracts for RPG Development Generation 2.
 * Pure domain contracts independent of Environment Studio UI, React, or server internals.
 *
 * Coordinate Convention (world_ground_xy_y_down_z_up):
 * - World/map ground plane uses pixels with +X right and +Y down (south / toward camera).
 * - Elevation (+Z) rises upward off the ground plane in pixels; visual screen Y shifts by -elevationPx.
 * - All collision shapes and depth anchors are expressed relative to the object's GroundAnchor (0,0).
 */

export const SPATIAL_COORDINATE_CONVENTION_ID = 'world_ground_xy_y_down_z_up' as const;

export const DEFAULT_LOGICAL_TILE_SIZE = {
  width: 32,
  height: 32,
} as const;

export const SpatialCoordinateConventionSchema = z.object({
  conventionId: z.literal(SPATIAL_COORDINATE_CONVENTION_ID).default(SPATIAL_COORDINATE_CONVENTION_ID),
  xAxisDirection: z.literal('right_positive').default('right_positive'),
  yAxisDirection: z.literal('down_positive').default('down_positive'),
  zAxisDirection: z.literal('up_positive').default('up_positive'),
  defaultTileSize: IntegerDimensionsSchema.default(DEFAULT_LOGICAL_TILE_SIZE),
});

export type SpatialCoordinateConvention = z.infer<typeof SpatialCoordinateConventionSchema>;

/**
 * Ordered 2.5D render bands used to separate terrain, ground overlays,
 * ground-sorted actors/structures, overhead canopies/roofs, and foreground FX.
 */
export const RenderBandSchema = z.enum([
  'ground_base',
  'ground_overlay',
  'y_sorted_actors',
  'overhead_canopy',
  'foreground_fx',
]);

export type RenderBand = z.infer<typeof RenderBandSchema>;

export const RENDER_BAND_ORDER: Record<RenderBand, number> = {
  ground_base: 0,
  ground_overlay: 1,
  y_sorted_actors: 2,
  overhead_canopy: 3,
  foreground_fx: 4,
};

/**
 * Collision footprint relative to the entity/object GroundAnchor (0,0).
 * Discriminated union designed for extensibility (e.g. future polygon footprints).
 */
export const CollisionNoneSchema = z.object({
  shape: z.literal('none'),
});

export const CollisionRectSchema = z.object({
  shape: z.literal('rect'),
  offsetX: z.number().finite(),
  offsetY: z.number().finite(),
  width: z.number().finite().positive(),
  height: z.number().finite().positive(),
});

export const CollisionCircleSchema = z.object({
  shape: z.literal('circle'),
  offsetX: z.number().finite(),
  offsetY: z.number().finite(),
  radius: z.number().finite().positive(),
});

export const SpatialCollisionShapeSchema = z.discriminatedUnion('shape', [
  CollisionNoneSchema,
  CollisionRectSchema,
  CollisionCircleSchema,
]);

export type SpatialCollisionShape = z.infer<typeof SpatialCollisionShapeSchema>;

/**
 * Ground-contact point in local sprite/region pixels.
 * For a tree, this is the base of the trunk, NOT the center of the canopy.
 */
export const GroundAnchorSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  normalizedX: z.number().finite().min(0).max(1).nullable().default(null),
  normalizedY: z.number().finite().min(0).max(1).nullable().default(null),
  note: z.string().max(240).default(''),
});

export type GroundAnchor = z.infer<typeof GroundAnchorSchema>;

/**
 * Depth-sorting anchor relative to world ground Y.
 * Allows fine deterministic separation within the same elevation tier & render band.
 */
export const DepthAnchorSchema = z.object({
  offsetY: z.number().finite().default(0),
  depthBias: z.number().finite().default(0),
  tieBreaker: z.number().int().default(0),
});

export type DepthAnchor = z.infer<typeof DepthAnchorSchema>;

/**
 * Elevation metadata separating ground tier, vertical pixel lift, and walkable bridge/platform height.
 */
export const ElevationMetadataSchema = z.object({
  elevationTier: z.number().int().min(-32).max(64).default(0),
  elevationPx: z.number().finite().min(-4096).max(4096).default(0),
  walkableSurfaceElevationPx: z.number().finite().min(-4096).max(4096).nullable().default(null),
  blocksUnderneath: z.boolean().default(false),
});

export type ElevationMetadata = z.infer<typeof ElevationMetadataSchema>;

/**
 * Overlap/roof-fade behavior when an actor stands behind/under a canopy or roof.
 */
export const OverlapRectSchema = z.object({
  offsetX: z.number().finite(),
  offsetY: z.number().finite(),
  width: z.number().finite().positive(),
  height: z.number().finite().positive(),
});

export const OverlapFadeBehaviorSchema = z.object({
  fadeOnActorOverlap: z.boolean().default(false),
  fadedOpacity: z.number().finite().min(0.05).max(1).default(0.35),
  overlapZoneRect: OverlapRectSchema.nullable().default(null),
});

export type OverlapFadeBehavior = z.infer<typeof OverlapFadeBehaviorSchema>;

export const SpatialSortInputSchema = z.object({
  stableId: NonEmptyIdSchema,
  renderBand: RenderBandSchema.default('y_sorted_actors'),
  elevationTier: z.number().int().default(0),
  worldGroundX: z.number().finite(),
  worldGroundY: z.number().finite(),
  depthOffsetY: z.number().finite().default(0),
  depthBias: z.number().finite().default(0),
  tieBreaker: z.number().int().default(0),
});

export type SpatialSortInput = z.infer<typeof SpatialSortInputSchema>;

export interface SpatialSortKey {
  stableId: string;
  renderBandRank: number;
  elevationTier: number;
  effectiveDepthY: number;
  depthBias: number;
  tieBreaker: number;
  worldGroundX: number;
}
