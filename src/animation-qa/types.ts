import { z } from 'zod';
import { AnimationStudioCategorySchema } from '../animation-studio/types.ts';
import { IsoTimestampSchema, NonEmptyIdSchema } from '../contracts/common.ts';
import { QAFindingSeveritySchema } from '../contracts/governance.ts';
import type { DirectionScheme } from '../contracts/common.ts';

export const ANIMATION_QA_VALIDATOR_VERSION = 'anim-qa-1.0.0';
export const ANIMATION_QA_RECORD_PREFIX = 'animation_qa.record.';
export const ANIMATION_QA_CONFIG_SETTING_KEY = 'animation_qa.config';

export function getAnimationQARecordSettingKey(validationId: string): string {
  return `${ANIMATION_QA_RECORD_PREFIX}${validationId}`;
}

export type AnimationQAOverallResult = z.infer<typeof QAFindingSeveritySchema>;

export const AnimationQADomainSchema = z.enum([
  'frame_integrity',
  'timing_playback',
  'directional_consistency',
  'alignment',
  'revision_provenance',
]);

export type AnimationQADomain = z.infer<typeof AnimationQADomainSchema>;

export const CycleDurationBoundsSchema = z
  .object({
    minMs: z.number().finite().nonnegative(),
    maxMs: z.number().finite().positive(),
  })
  .superRefine((b, ctx) => {
    if (b.minMs > b.maxMs) {
      ctx.addIssue({
        code: 'custom',
        path: ['minMs'],
        message: 'minMs cannot exceed maxMs',
      });
    }
  });

export type CycleDurationBounds = z.infer<typeof CycleDurationBoundsSchema>;

export const DEFAULT_CATEGORY_CYCLE_BOUNDS: Record<
  z.infer<typeof AnimationStudioCategorySchema>,
  CycleDurationBounds
> = {
  idle: { minMs: 120, maxMs: 12_000 },
  walk: { minMs: 120, maxMs: 6_000 },
  run: { minMs: 100, maxMs: 5_000 },
  attack: { minMs: 80, maxMs: 6_000 },
  combo: { minMs: 120, maxMs: 8_000 },
  skill: { minMs: 100, maxMs: 10_000 },
  magic: { minMs: 120, maxMs: 12_000 },
  defensive: { minMs: 80, maxMs: 6_000 },
  reaction: { minMs: 60, maxMs: 5_000 },
  interaction: { minMs: 100, maxMs: 8_000 },
  emote: { minMs: 100, maxMs: 10_000 },
  custom: { minMs: 60, maxMs: 15_000 },
};

export const AnimationQAConfigBaseSchema = z.object({
  minFps: z.number().finite().positive().default(1),
  maxFps: z.number().finite().positive().max(240).default(60),
  minSpeedScale: z.number().finite().positive().default(0.1),
  maxSpeedScale: z.number().finite().positive().max(20).default(10),
  minFrameDurationMs: z.number().finite().positive().default(16),
  maxFrameDurationMs: z.number().finite().positive().max(60_000).default(5000),
  maxAcceptableOffsetPx: z.number().finite().nonnegative().default(128),
  maxBaselineDeviationPx: z.number().finite().nonnegative().default(8),
  maxPivotStepJumpPx: z.number().finite().nonnegative().default(16),
  requireAllDeclaredDirections: z.boolean().default(false),
  warnOnMissingAlignmentMetadata: z.boolean().default(true),
  verifyBlobBytesIntegrity: z.boolean().default(true),
  categoryCycleBounds: z
    .record(z.string(), CycleDurationBoundsSchema)
    .default({ ...DEFAULT_CATEGORY_CYCLE_BOUNDS }),
});

export const AnimationQAConfigSchema = AnimationQAConfigBaseSchema.superRefine((cfg, ctx) => {
  if (cfg.minFps > cfg.maxFps) {
    ctx.addIssue({
      code: 'custom',
      path: ['minFps'],
      message: 'minFps cannot exceed maxFps',
    });
  }
  if (cfg.minSpeedScale > cfg.maxSpeedScale) {
    ctx.addIssue({
      code: 'custom',
      path: ['minSpeedScale'],
      message: 'minSpeedScale cannot exceed maxSpeedScale',
    });
  }
  if (cfg.minFrameDurationMs > cfg.maxFrameDurationMs) {
    ctx.addIssue({
      code: 'custom',
      path: ['minFrameDurationMs'],
      message: 'minFrameDurationMs cannot exceed maxFrameDurationMs',
    });
  }
});

export type AnimationQAConfig = z.infer<typeof AnimationQAConfigSchema>;

export function createDefaultAnimationQAConfig(): AnimationQAConfig {
  return AnimationQAConfigSchema.parse({});
}

export interface AnimationQARuleDefinition {
  ruleId: string;
  domain: AnimationQADomain;
  title: string;
  description: string;
  defaultSeverity: AnimationQAOverallResult;
  blocking: boolean;
}

export const AnimationQARuleResultSchema = z.object({
  ruleId: NonEmptyIdSchema.max(32),
  domain: AnimationQADomainSchema,
  severity: QAFindingSeveritySchema,
  blocking: z.boolean().default(false),
  directionId: z.string().nullable().default(null),
  frameIndex: z.number().int().nonnegative().nullable().default(null),
  frameId: z.string().nullable().default(null),
  sourceRefSummary: z.string().nullable().default(null),
  message: z.string().min(1).max(1000),
  explanation: z.string().min(1).max(2000),
  suggestedRemediation: z.string().max(1000).default(''),
  manualReviewRequired: z.boolean().default(false),
  details: z.record(z.string(), z.unknown()).optional(),
});

export type AnimationQARuleResult = z.infer<typeof AnimationQARuleResultSchema>;

export const AnimationQACoverageSummarySchema = z.object({
  schemeKind: z.string() as z.ZodType<DirectionScheme>,
  totalDirections: z.number().int().nonnegative(),
  populatedDirections: z.number().int().nonnegative(),
  emptyDirections: z.array(z.string()),
  missingDirections: z.array(z.string()),
  variableFrameCountsDetected: z.boolean(),
  totalFramesChecked: z.number().int().nonnegative(),
});

export type AnimationQACoverageSummary = z.infer<typeof AnimationQACoverageSummarySchema>;

export const AnimationQARecordSchema = z.object({
  validationId: NonEmptyIdSchema,
  animationId: NonEmptyIdSchema,
  animationTitle: z.string().min(1).max(200),
  revisionId: NonEmptyIdSchema,
  revisionNumber: z.number().int().positive(),
  scopeMode: z.enum(['all_directions', 'single_direction']),
  validatedDirectionId: z.string().nullable().default(null),
  validatorVersion: NonEmptyIdSchema,
  validatedAt: IsoTimestampSchema,
  overallResult: QAFindingSeveritySchema,
  editorialApprovalModified: z.literal(false).default(false),
  runtimeCompatibilityModified: z.literal(false).default(false),
  configUsed: AnimationQAConfigSchema,
  coverageSummary: AnimationQACoverageSummarySchema,
  counts: z.object({
    pass: z.number().int().nonnegative(),
    warn: z.number().int().nonnegative(),
    manualReviewRequired: z.number().int().nonnegative(),
    fail: z.number().int().nonnegative(),
  }),
  ruleResults: z.array(AnimationQARuleResultSchema),
  summary: z.string().min(1).max(1000),
});

export type AnimationQARecord = z.infer<typeof AnimationQARecordSchema>;
