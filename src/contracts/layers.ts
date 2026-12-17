import { z } from 'zod';
import {
  AssetIdSchema,
  DirectionKeySchema,
  FractionalOffsetSchema,
  IntegerPixelRectSchema,
  LayerIdSchema,
  NonEmptyIdSchema,
  Sha256HexSchema,
  VersionIdSchema,
} from './common.ts';
import {
  AlignmentOverrideSchema,
  AssemblyCoordinateSpaceSchema,
  LayerTransformSchema,
  LocalMetricsSchema,
} from './coordinates.ts';
import { LayerSourceProvenanceSchema } from './provenance.ts';

/**
 * Flexible Anatomy Coverage, Reusable LayerNode definitions,
 * Sockets/Attachments, and Separate AssemblyOverrideRecords.
 */

export const CoverageMaskRefSchema = z.object({
  blobSha256: Sha256HexSchema.optional(),
  region: IntegerPixelRectSchema.optional(),
  note: z.string().max(500).optional(),
});

export const AnatomyProfileKindSchema = z.enum([
  'humanoid',
  'quadruped',
  'avian',
  'amorphous',
  'mechanical',
  'prop',
  'vfx',
  'custom',
]);

export const DirectionAnatomyCoverageSchema = z.object({
  expectedRegions: z.array(NonEmptyIdSchema),
  absentRegions: z.array(NonEmptyIdSchema).default([]),
  optionalCoverageMasks: z.record(z.string(), CoverageMaskRefSchema).optional(),
});

export const IntentionalCutoutMaskSchema = z.object({
  cutoutId: NonEmptyIdSchema,
  directionKey: z.union([z.literal('ALL'), DirectionKeySchema]),
  maskRef: CoverageMaskRefSchema,
  reason: z.string().min(1).max(500),
});

export const AnatomyCoverageSchema = z.object({
  profileKind: AnatomyProfileKindSchema,
  customProfileName: z.string().trim().min(1).max(120).nullable().default(null),
  regionCatalog: z.array(
    z.object({
      regionId: NonEmptyIdSchema,
      label: z.string().trim().min(1).max(120),
    }),
  ),
  presentRegions: z.array(NonEmptyIdSchema),
  reconstructedRegions: z.array(NonEmptyIdSchema).default([]),
  intentionallyAbsentRegions: z.array(NonEmptyIdSchema).default([]),
  coverageByDirection: z.record(z.string(), DirectionAnatomyCoverageSchema).default({}),
  intentionalCutoutMasks: z.array(IntentionalCutoutMaskSchema).default([]),
});

export const SocketPositionSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  zHint: z.number().finite().optional(),
});

export const SocketDefinitionSchema = z.object({
  socketId: NonEmptyIdSchema,
  label: z.string().trim().min(1).max(120),
  positionsByDirection: z.record(z.string(), SocketPositionSchema),
});

export const ProportionProfileOffsetSchema = z.object({
  offsetX: z.number().finite(),
  offsetY: z.number().finite(),
  scaleFactor: z.number().finite().positive().default(1),
});

export const SocketBindingSchema = z.object({
  socketId: NonEmptyIdSchema,
  proportionProfileOverrides: z.record(z.string(), ProportionProfileOffsetSchema).default({}),
});

export const AttachmentsMetadataSchema = z.object({
  providedSockets: z.array(SocketDefinitionSchema).default([]),
  targetSocketId: NonEmptyIdSchema.nullable().default(null),
  proportionProfiles: z.record(z.string(), ProportionProfileOffsetSchema).default({}),
});

export const LayerBehaviorSchema = z.object({
  visibleByDefault: z.boolean(),
  removable: z.boolean(),
  swappable: z.boolean(),
  recolorIsolated: z.boolean().default(false),
});

export const LayerOcclusionSchema = z.object({
  occludesRegionsByDirection: z.record(z.string(), z.array(NonEmptyIdSchema)).default({}),
  requiresUnderlyingCoverage: z.boolean().default(false),
  maskPolicy: z.enum(['none', 'alpha_clip', 'silhouette_mask']).default('none'),
});

export const LayerDependenciesSchema = z.object({
  requiresLayerIds: z.array(LayerIdSchema).default([]),
  conflictsWithLayerIds: z.array(LayerIdSchema).default([]),
  socketBinding: SocketBindingSchema.nullable().default(null),
});

/**
 * Pure reusable LayerNode definition.
 * Intentionally excludes character-instance and equipment-instance overrides,
 * which live in AssemblyOverrideRecord inside CompositeAssembly assets.
 */
export const LayerNodeSchema = z.object({
  layerId: LayerIdSchema,
  name: z.string().trim().min(1).max(120),
  logicalCategory: NonEmptyIdSchema,
  subPartRole: z.string().trim().min(1).max(80).nullable().default(null),
  renderSlot: NonEmptyIdSchema,
  baseZOrder: z.number().finite(),
  directionalZOverrides: z.record(z.string(), z.number().finite()).default({}),
  localMetrics: LocalMetricsSchema,
  behavior: LayerBehaviorSchema,
  occlusion: LayerOcclusionSchema,
  dependencies: LayerDependenciesSchema,
  sourceProvenance: LayerSourceProvenanceSchema,
});

export const AssemblyOverrideRecordSchema = z.object({
  overrideId: NonEmptyIdSchema,
  targetInstanceSlotId: NonEmptyIdSchema,
  targetLayerId: LayerIdSchema,
  sourceAssetRef: z.object({
    assetId: AssetIdSchema,
    versionId: VersionIdSchema,
  }),
  zOrderDeltaOrOverride: z
    .object({
      mode: z.enum(['delta', 'override']),
      value: z.number().finite(),
    })
    .optional(),
  directionalZOverrides: z.record(z.string(), z.number().finite()).optional(),
  assemblyOffset: FractionalOffsetSchema.optional(),
  transform: LayerTransformSchema.optional(),
  directionalAlignmentOverrides: z.record(z.string(), AlignmentOverrideSchema).optional(),
  socketPositionOverride: z
    .object({
      socketId: NonEmptyIdSchema,
      dx: z.number().finite(),
      dy: z.number().finite(),
    })
    .optional(),
  visibleOverride: z.boolean().optional(),
});

export const CompositeAssemblyDataSchema = z.object({
  coordinateSpace: AssemblyCoordinateSpaceSchema,
  attachedAssets: z.array(
    z.object({
      instanceSlotId: NonEmptyIdSchema,
      assetId: AssetIdSchema,
      versionId: VersionIdSchema,
    }),
  ),
  assemblyOverrides: z.array(AssemblyOverrideRecordSchema).default([]),
});

export type AnatomyCoverage = z.infer<typeof AnatomyCoverageSchema>;
export type SocketDefinition = z.infer<typeof SocketDefinitionSchema>;
export type AttachmentsMetadata = z.infer<typeof AttachmentsMetadataSchema>;
export type LayerNode = z.infer<typeof LayerNodeSchema>;
export type AssemblyOverrideRecord = z.infer<typeof AssemblyOverrideRecordSchema>;
export type CompositeAssemblyData = z.infer<typeof CompositeAssemblyDataSchema>;
