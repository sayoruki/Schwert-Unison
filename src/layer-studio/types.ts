import { z } from 'zod';
import {
  AlphaProfileSchema,
  AssetIdSchema,
  DirectionKeySchema,
  IntegerDimensionsSchema,
  IntegerPixelPointSchema,
  IntegerPixelRectSchema,
  IsoTimestampSchema,
  LayerIdSchema,
  NonEmptyIdSchema,
  Sha256HexSchema,
  VersionIdSchema,
} from '../contracts/common.ts';
import { QAFindingSchema } from '../contracts/governance.ts';
import { DerivationOperationSchema } from '../contracts/provenance.ts';

export const LAYER_PROJECT_SETTING_PREFIX = 'layer_studio.project.';

export const TechnicalLayerTypeSchema = z.enum([
  'base_artwork',
  'extracted_region',
  'reconstructed_surface',
  'manual_paint',
  'overlay',
  'mask_cutout',
  'background_plate',
  'prop_part',
  'custom',
]);

export const LayerBlendModeSchema = z.enum(['normal', 'multiply', 'screen', 'overlay']);

export const LayerReconstructionStatusSchema = z.enum([
  'not_needed',
  'pending',
  'in_progress',
  'reconstructed',
  'intentional_cutout',
]);

export const ReconstructedRegionSchema = z.object({
  regionId: NonEmptyIdSchema,
  label: z.string().trim().min(1).max(120),
  rect: IntegerPixelRectSchema,
  directionKey: DirectionKeySchema.default('NONE'),
  note: z.string().max(500).default(''),
});

export const IntentionalCutoutDeclarationSchema = z.object({
  cutoutId: NonEmptyIdSchema,
  directionKey: z.union([z.literal('ALL'), DirectionKeySchema]).default('ALL'),
  rect: IntegerPixelRectSchema.optional(),
  maskPngSha256: Sha256HexSchema.optional(),
  reason: z.string().trim().min(1).max(500),
});

export const IntentionalDetailKindSchema = z.enum([
  'sparkles',
  'dithering',
  'foliage',
  'particles',
  'glints',
  'stipple',
  'sparse_motif',
  'custom',
]);

export const IntentionalDetailDeclarationSchema = z.object({
  detailId: NonEmptyIdSchema,
  kind: IntentionalDetailKindSchema.default('custom'),
  directionKey: z.union([z.literal('ALL'), DirectionKeySchema]).default('ALL'),
  rect: IntegerPixelRectSchema.optional(),
  reason: z.string().trim().min(1).max(500),
});

export const StrayPixelHandlingModeSchema = z.enum([
  'standard',
  'strict',
  'allow_pattern_only',
  'ignore_stray',
]);

export const LayerQAConfigSchema = z.object({
  strayPixelMode: StrayPixelHandlingModeSchema.default('standard'),
  strayPixelWarnThreshold: z.number().int().min(1).default(1),
  manualReviewThreshold: z.number().int().min(2).nullable().default(4),
  maxAllowedIsolatedPixels: z.number().int().nonnegative().default(0),
  antialiasedEdgeAlphaThreshold: z.number().int().min(0).max(255).default(16),
  recognizeDitheringPattern: z.boolean().default(true),
  recognizeFoliageFringe: z.boolean().default(true),
  recognizeSparseArtwork: z.boolean().default(true),
  allowanceReason: z.string().max(500).default(''),
});

export const LayerAttachmentAnchorSchema = z.object({
  attachmentId: NonEmptyIdSchema,
  label: z.string().trim().min(1).max(120),
  x: z.number().finite(),
  y: z.number().finite(),
  socketId: NonEmptyIdSchema.optional(),
});

export const LayerMaskInfoSchema = z.object({
  enabled: z.boolean().default(false),
  mode: z.enum(['none', 'alpha_clip', 'cutout_rect']).default('none'),
  cutoutRects: z.array(IntegerPixelRectSchema).default([]),
  maskBlobSha256: Sha256HexSchema.optional(),
});

export const LayerProvenanceMetadataSchema = z.object({
  sourceAssetId: AssetIdSchema.nullable().default(null),
  sourceVersionId: VersionIdSchema.nullable().default(null),
  parentVersionId: VersionIdSchema.nullable().default(null),
  rootOriginalVersionId: VersionIdSchema.nullable().default(null),
  derivationOperation: DerivationOperationSchema.default('upload'),
  sourceRegion: IntegerPixelRectSchema.nullable().default(null),
  reconstructedRegions: z.array(ReconstructedRegionSchema).default([]),
  intentionalCutouts: z.array(IntentionalCutoutDeclarationSchema).default([]),
  intentionalDetails: z.array(IntentionalDetailDeclarationSchema).default([]),
  sourceBlobSha256: Sha256HexSchema.nullable().default(null),
  persistedAssetId: AssetIdSchema.nullable().default(null),
  persistedVersionId: VersionIdSchema.nullable().default(null),
  persistedBlobRole: z.enum(['ORIGINAL', 'CANONICAL_ARTWORK', 'DERIVED_LAYER']).nullable().default(null),
});

export const StudioLayerRecordSchema = z.object({
  layerId: LayerIdSchema,
  name: z.string().trim().min(1).max(120),
  logicalCategory: NonEmptyIdSchema,
  technicalLayerType: TechnicalLayerTypeSchema.default('manual_paint'),
  visible: z.boolean().default(true),
  opacity: z.number().finite().min(0).max(1).default(1),
  blendMode: LayerBlendModeSchema.default('normal'),
  zOrder: z.number().int().finite().default(0),
  directionalZOverrides: z.record(z.string(), z.number().int().finite()).default({}),
  position: IntegerPixelPointSchema.default({ x: 0, y: 0 }),
  alignment: z
    .object({
      anchorX: z.number().finite().default(0),
      anchorY: z.number().finite().default(0),
      snapToGrid: z.boolean().default(true),
    })
    .default({ anchorX: 0, anchorY: 0, snapToGrid: true }),
  canvasDimensions: IntegerDimensionsSchema,
  pixelDimensions: IntegerDimensionsSchema,
  alphaProfile: AlphaProfileSchema.default('binary_pixel_art'),
  parentLayerId: LayerIdSchema.nullable().default(null),
  attachments: z.array(LayerAttachmentAnchorSchema).default([]),
  maskInfo: LayerMaskInfoSchema.default({
    enabled: false,
    mode: 'none',
    cutoutRects: [],
  }),
  reconstructionStatus: LayerReconstructionStatusSchema.default('not_needed'),
  workingBlobSha256: Sha256HexSchema.nullable().default(null),
  provenance: LayerProvenanceMetadataSchema,
  qaAllowance: LayerQAConfigSchema.partial().optional(),
  notes: z.string().max(2000).default(''),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
});

export const LayerQAStatusSchema = z.enum(['PASS', 'WARN', 'FAIL', 'MANUAL_REVIEW_REQUIRED']);

export const LayerQAReportSchema = z.object({
  overallStatus: LayerQAStatusSchema,
  checkedAt: IsoTimestampSchema,
  validatorVersion: NonEmptyIdSchema,
  activeDirectionKey: DirectionKeySchema,
  findings: z.array(QAFindingSchema),
  summary: z.object({
    layerCount: z.number().int().nonnegative(),
    passCount: z.number().int().nonnegative(),
    warnCount: z.number().int().nonnegative(),
    failCount: z.number().int().nonnegative(),
    manualReviewCount: z.number().int().nonnegative(),
  }),
  technicalOnlyNote: z.string(),
});

export const LayerProjectRecordSchema = z.object({
  projectId: NonEmptyIdSchema,
  title: z.string().trim().min(1).max(160),
  sourceAssetId: AssetIdSchema.nullable().default(null),
  sourceVersionId: VersionIdSchema.nullable().default(null),
  canvasDimensions: IntegerDimensionsSchema,
  activeDirectionKey: DirectionKeySchema.default('NONE'),
  declaredDirections: z.array(DirectionKeySchema).min(1).default(['NONE']),
  layers: z.array(StudioLayerRecordSchema),
  qaConfig: LayerQAConfigSchema.optional(),
  qaReport: LayerQAReportSchema.nullable().default(null),
  editorialStatus: z.enum(['PENDING', 'APPROVED', 'REJECTED']).default('PENDING'),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
});

export type TechnicalLayerType = z.infer<typeof TechnicalLayerTypeSchema>;
export type LayerBlendMode = z.infer<typeof LayerBlendModeSchema>;
export type LayerReconstructionStatus = z.infer<typeof LayerReconstructionStatusSchema>;
export type ReconstructedRegion = z.infer<typeof ReconstructedRegionSchema>;
export type IntentionalCutoutDeclaration = z.infer<typeof IntentionalCutoutDeclarationSchema>;
export type IntentionalDetailKind = z.infer<typeof IntentionalDetailKindSchema>;
export type IntentionalDetailDeclaration = z.infer<typeof IntentionalDetailDeclarationSchema>;
export type StrayPixelHandlingMode = z.infer<typeof StrayPixelHandlingModeSchema>;
export type LayerQAConfig = z.infer<typeof LayerQAConfigSchema>;
export type LayerAttachmentAnchor = z.infer<typeof LayerAttachmentAnchorSchema>;
export type LayerMaskInfo = z.infer<typeof LayerMaskInfoSchema>;
export type LayerProvenanceMetadata = z.infer<typeof LayerProvenanceMetadataSchema>;
export type StudioLayerRecord = z.infer<typeof StudioLayerRecordSchema>;
export type LayerQAStatus = z.infer<typeof LayerQAStatusSchema>;
export type LayerQAReport = z.infer<typeof LayerQAReportSchema>;
export type LayerProjectRecord = z.infer<typeof LayerProjectRecordSchema>;

export function getLayerProjectSettingKey(projectId: string): string {
  return `${LAYER_PROJECT_SETTING_PREFIX}${projectId}`;
}

export const TECHNICAL_LAYER_TYPE_OPTIONS: ReadonlyArray<{
  id: TechnicalLayerType;
  label: string;
}> = [
  { id: 'base_artwork', label: 'Base artwork' },
  { id: 'extracted_region', label: 'Extracted region' },
  { id: 'reconstructed_surface', label: 'Reconstructed surface' },
  { id: 'manual_paint', label: 'Manual paint layer' },
  { id: 'overlay', label: 'Overlay / detail' },
  { id: 'mask_cutout', label: 'Cutout / mask' },
  { id: 'background_plate', label: 'Background plate' },
  { id: 'prop_part', label: 'Object / prop component' },
  { id: 'custom', label: 'Custom layer' },
];
