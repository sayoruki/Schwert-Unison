import { z } from 'zod';
import {
  AnimationLoopModeSchema,
  AnimationPlaybackOrderSchema,
} from '../animation-studio/types.ts';
import { NonEmptyIdSchema } from '../contracts/common.ts';

export const ANIMATION_SHOWCASE_SETTINGS_KEY = 'animation_showcase.preferences';

export const ShowcasePresentationModeSchema = z.enum([
  'single',
  'side_by_side',
  'directional_grid',
  'revision_compare',
]);

export type ShowcasePresentationMode = z.infer<typeof ShowcasePresentationModeSchema>;

export const ShowcaseBackgroundModeSchema = z.enum([
  'transparent',
  'checkerboard',
  'solid_dark',
  'solid_mid_gray',
  'solid_light',
  'solid_custom',
]);

export type ShowcaseBackgroundMode = z.infer<typeof ShowcaseBackgroundModeSchema>;

export const ShowcaseVisualOptionsSchema = z.object({
  backgroundMode: ShowcaseBackgroundModeSchema.default('checkerboard'),
  solidColorHex: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default('#111827'),
  showPixelGrid: z.boolean().default(true),
  nativeResolutionMode: z.boolean().default(false),
  zoom: z.number().int().min(1).max(16).default(4),
  showBaselineOverlay: z.boolean().default(true),
  showPivotOverlay: z.boolean().default(true),
  showAnchorsOverlay: z.boolean().default(true),
});

export type ShowcaseVisualOptions = z.infer<typeof ShowcaseVisualOptionsSchema>;

export const ShowcaseComparisonSlotSchema = z.object({
  slotId: NonEmptyIdSchema.max(64),
  label: z.string().trim().min(1).max(80).default('Slot'),
  animationId: NonEmptyIdSchema.nullable().default(null),
  revisionId: NonEmptyIdSchema.nullable().default(null),
  directionId: NonEmptyIdSchema.max(32).nullable().default(null),
  speedOverride: z.number().finite().min(0.1).max(10).nullable().default(null),
  loopModeOverride: AnimationLoopModeSchema.nullable().default(null),
  playbackOrderOverride: AnimationPlaybackOrderSchema.nullable().default(null),
});

export type ShowcaseComparisonSlot = z.infer<typeof ShowcaseComparisonSlotSchema>;

export const ShowcasePreferencesSchema = z.object({
  mode: ShowcasePresentationModeSchema.default('single'),
  synchronizedPlayback: z.boolean().default(true),
  globalSpeedScale: z.number().finite().min(0.1).max(10).default(1),
  globalLoopMode: AnimationLoopModeSchema.nullable().default(null),
  visual: ShowcaseVisualOptionsSchema.default({
    backgroundMode: 'checkerboard',
    solidColorHex: '#111827',
    showPixelGrid: true,
    nativeResolutionMode: false,
    zoom: 4,
    showBaselineOverlay: true,
    showPivotOverlay: true,
    showAnchorsOverlay: true,
  }),
  slots: z
    .array(ShowcaseComparisonSlotSchema)
    .min(1)
    .max(6)
    .default([
      {
        slotId: 'slot-a',
        label: 'Primary A',
        animationId: null,
        revisionId: null,
        directionId: null,
        speedOverride: null,
        loopModeOverride: null,
        playbackOrderOverride: null,
      },
      {
        slotId: 'slot-b',
        label: 'Compare B',
        animationId: null,
        revisionId: null,
        directionId: null,
        speedOverride: null,
        loopModeOverride: null,
        playbackOrderOverride: null,
      },
    ]),
  revisionCompareAnimationId: NonEmptyIdSchema.nullable().default(null),
  revisionCompareLeftId: NonEmptyIdSchema.nullable().default(null),
  revisionCompareRightId: NonEmptyIdSchema.nullable().default(null),
  revisionCompareDirectionId: NonEmptyIdSchema.max(32).nullable().default(null),
  updatedAt: z.string().optional(),
});

export type ShowcasePreferences = z.infer<typeof ShowcasePreferencesSchema>;

export function createDefaultShowcasePreferences(): ShowcasePreferences {
  return ShowcasePreferencesSchema.parse({});
}
