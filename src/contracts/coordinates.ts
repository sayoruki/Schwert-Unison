import { z } from 'zod';
import {
  FractionalOffsetSchema,
  FractionalPointSchema,
  IntegerDimensionsSchema,
  IntegerPixelPointSchema,
  IsoTimestampSchema,
  NonEmptyIdSchema,
} from './common.ts';

/**
 * Shared Assembly Coordinate Space, Source vs. Logical Grid metrics,
 * and optional World-Scale Calibration contracts.
 */

export const AssemblyCoordinateSpaceSchema = z.object({
  conventionId: z.literal('ground_origin_y0'),
  sharedOrigin: z.object({
    x: z.literal(0),
    y: z.literal(0),
  }),
  sharedGroundBaselineY: z.literal(0),
  yAxisDirection: z.literal('down_positive'),
});

export const GridScaleOrTransformSchema = z.object({
  scaleX: z.number().finite().positive(),
  scaleY: z.number().finite().positive(),
  offsetX: z.number().finite().default(0),
  offsetY: z.number().finite().default(0),
  samplingMethod: z.enum(['exact_1_to_1', 'nearest_neighbor', 'custom']),
  verifiedBy: NonEmptyIdSchema.nullable(),
  note: z.string().max(500).optional(),
});

export const NormalizationStatusSchema = z.enum([
  'UNNORMALIZED',
  'VERIFIED_LOGICAL_GRID',
  'DERIVED_NORMALIZED',
]);

export const WorldScaleCalibrationSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('UNVERIFIED'),
    pixelsPerWorldUnit: z.null(),
  }),
  z.object({
    status: z.literal('CALIBRATED'),
    pixelsPerWorldUnit: z.number().finite().positive(),
    calibratedBy: NonEmptyIdSchema,
    calibratedAt: IsoTimestampSchema,
  }),
]);

export const SourceAndGridMetricsSchema = z
  .object({
    originalSourceDimensions: IntegerDimensionsSchema,
    logicalPixelGridDimensions: IntegerDimensionsSchema.nullable(),
    gridScaleOrTransform: GridScaleOrTransformSchema.nullable(),
    normalizationStatus: NormalizationStatusSchema,
    worldScaleCalibration: WorldScaleCalibrationSchema,
  })
  .superRefine((metrics, ctx) => {
    if (
      metrics.normalizationStatus === 'DERIVED_NORMALIZED' &&
      metrics.gridScaleOrTransform === null
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['gridScaleOrTransform'],
        message: 'DERIVED_NORMALIZED metrics must include gridScaleOrTransform',
      });
    }
    if (
      metrics.normalizationStatus === 'VERIFIED_LOGICAL_GRID' &&
      metrics.logicalPixelGridDimensions === null
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['logicalPixelGridDimensions'],
        message: 'VERIFIED_LOGICAL_GRID requires verified logicalPixelGridDimensions',
      });
    }
  });

export const LayerTransformSchema = z.object({
  scaleX: z.number().finite().positive().default(1),
  scaleY: z.number().finite().positive().default(1),
  rotationDeg: z.number().finite().default(0),
});

export const LocalMetricsSchema = SourceAndGridMetricsSchema.extend({
  localOrigin: IntegerPixelPointSchema,
  localGroundBaselineY: z.number().finite().nullable(),
});

export const AlignmentOverrideSchema = z.object({
  dx: z.number().finite(),
  dy: z.number().finite(),
  scaleX: z.number().finite().positive().optional(),
  scaleY: z.number().finite().positive().optional(),
  rotationDeg: z.number().finite().optional(),
});

/**
 * Projects a local integer pixel coordinate into shared AssemblyCoordinateSpace
 * where (0,0) is the ground-contact origin and Y increases downward.
 */
export function transformLocalToAssemblySpace(params: {
  localPixel: { x: number; y: number };
  localOrigin: { x: number; y: number };
  assemblyOffset: { dx: number; dy: number };
  transform?: { scaleX: number; scaleY: number; rotationDeg?: number };
  directionalAlignment?: { dx: number; dy: number; scaleX?: number; scaleY?: number };
}): { x: number; y: number } {
  const sx = (params.transform?.scaleX ?? 1) * (params.directionalAlignment?.scaleX ?? 1);
  const sy = (params.transform?.scaleY ?? 1) * (params.directionalAlignment?.scaleY ?? 1);
  const relX = (params.localPixel.x - params.localOrigin.x) * sx;
  const relY = (params.localPixel.y - params.localOrigin.y) * sy;

  const rad = ((params.transform?.rotationDeg ?? 0) * Math.PI) / 180;
  const rotX = rad === 0 ? relX : relX * Math.cos(rad) - relY * Math.sin(rad);
  const rotY = rad === 0 ? relY : relX * Math.sin(rad) + relY * Math.cos(rad);

  return {
    x: rotX + params.assemblyOffset.dx + (params.directionalAlignment?.dx ?? 0),
    y: rotY + params.assemblyOffset.dy + (params.directionalAlignment?.dy ?? 0),
  };
}

export const AssetMetricsSchema = SourceAndGridMetricsSchema.extend({
  defaultPivot: FractionalPointSchema,
  collisionFootprint: z
    .discriminatedUnion('shape', [
      z.object({
        shape: z.literal('circle'),
        offsetX: z.number().finite(),
        offsetY: z.number().finite(),
        radius: z.number().finite().positive(),
      }),
      z.object({
        shape: z.literal('box'),
        offsetX: z.number().finite(),
        offsetY: z.number().finite(),
        width: z.number().finite().positive(),
        height: z.number().finite().positive(),
      }),
    ])
    .nullable(),
});

export type AssemblyCoordinateSpace = z.infer<typeof AssemblyCoordinateSpaceSchema>;
export type GridScaleOrTransform = z.infer<typeof GridScaleOrTransformSchema>;
export type NormalizationStatus = z.infer<typeof NormalizationStatusSchema>;
export type WorldScaleCalibration = z.infer<typeof WorldScaleCalibrationSchema>;
export type SourceAndGridMetrics = z.infer<typeof SourceAndGridMetricsSchema>;
export type LocalMetrics = z.infer<typeof LocalMetricsSchema>;
export type AssetMetrics = z.infer<typeof AssetMetricsSchema>;
export type AlignmentOverride = z.infer<typeof AlignmentOverrideSchema>;
export type FractionalOffsetLike = z.infer<typeof FractionalOffsetSchema>;
