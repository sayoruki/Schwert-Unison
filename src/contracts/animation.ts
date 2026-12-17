import { z } from 'zod';
import {
  FractionalOffsetSchema,
  IntegerDimensionsSchema,
  IntegerPixelRectSchema,
  IsoTimestampSchema,
  LayerIdSchema,
  NonEmptyIdSchema,
  Sha256HexSchema,
  VersionIdSchema,
} from './common.ts';

/**
 * Animation data contracts covering:
 * - Variable frame dimensions and integer SOURCE_REGION / INDIVIDUAL_FRAME sources
 * - Timing precedence: frame.durationMs -> clip.fps -> animationSet.defaultFps
 * - Direction-specific sequences, mirroring, events, and optional attachment sync
 * - Non-character animated subjects (monsters, props, VFX, equipment, etc.)
 */

export const IndividualFrameSourceSchema = z.object({
  sourceKind: z.literal('INDIVIDUAL_FRAME'),
  sourceBlobSha256: Sha256HexSchema,
  naturalWidth: z.number().int().finite().positive(),
  naturalHeight: z.number().int().finite().positive(),
  sourceVersionId: VersionIdSchema,
});

export const SourceRegionFrameSourceSchema = z
  .object({
    sourceKind: z.literal('SOURCE_REGION'),
    sourceBlobSha256: Sha256HexSchema,
    sourceNaturalWidth: z.number().int().finite().positive(),
    sourceNaturalHeight: z.number().int().finite().positive(),
    region: IntegerPixelRectSchema,
    sourceVersionId: VersionIdSchema,
  })
  .superRefine((src, ctx) => {
    if (src.region.x + src.region.width > src.sourceNaturalWidth) {
      ctx.addIssue({
        code: 'custom',
        path: ['region', 'width'],
        message: 'Source region exceeds sourceNaturalWidth bounds',
      });
    }
    if (src.region.y + src.region.height > src.sourceNaturalHeight) {
      ctx.addIssue({
        code: 'custom',
        path: ['region', 'height'],
        message: 'Source region exceeds sourceNaturalHeight bounds',
      });
    }
  });

export const FrameSourceReferenceSchema = z.discriminatedUnion('sourceKind', [
  IndividualFrameSourceSchema,
  SourceRegionFrameSourceSchema,
]);

export const AnimationEventMarkerSchema = z
  .object({
    eventId: NonEmptyIdSchema,
    type: z.enum(['hit', 'footstep', 'vfx', 'sfx', 'cancel_window', 'custom']),
    customType: z.string().trim().min(1).max(80).nullable().default(null),
    offsetRatio: z.number().finite().min(0).max(1),
    payload: z.record(z.string(), z.unknown()).optional(),
  })
  .superRefine((evt, ctx) => {
    if (evt.type === 'custom' && !evt.customType) {
      ctx.addIssue({
        code: 'custom',
        path: ['customType'],
        message: 'Custom animation event markers require customType',
      });
    }
  });

export const FrameAttachmentSyncSchema = z.object({
  socketId: NonEmptyIdSchema,
  offsetX: z.number().finite(),
  offsetY: z.number().finite(),
  rotationDeg: z.number().finite().optional(),
  scaleX: z.number().finite().positive().optional(),
  scaleY: z.number().finite().positive().optional(),
  zOrderOverride: z.number().finite().optional(),
  visible: z.boolean().default(true),
  pairedEquipmentClipId: NonEmptyIdSchema.optional(),
  pairedFrameIndex: z.number().int().finite().nonnegative().optional(),
});

export const AnimationFrameSchema = z.object({
  frameIndex: z.number().int().finite().nonnegative(),
  source: FrameSourceReferenceSchema,
  anchorOffset: FractionalOffsetSchema,
  groundBaselineY: z.number().finite().nullable().default(null),
  durationMs: z.number().finite().positive().nullable().default(null),
  events: z.array(AnimationEventMarkerSchema).default([]),
  attachmentSync: z.array(FrameAttachmentSyncSchema).default([]),
});

export const DirectionalClipSequenceSchema = z.object({
  directionKey: NonEmptyIdSchema,
  mirroredFrom: z
    .object({
      sourceDirection: NonEmptyIdSchema,
      flipX: z.boolean(),
    })
    .nullable()
    .default(null),
  layerZOverrides: z.record(LayerIdSchema, z.number().finite()).default({}),
  frames: z.array(AnimationFrameSchema),
});

export const AnimationCategorySchema = z.enum([
  'idle',
  'walk',
  'run',
  'combat',
  'skill',
  'magic_cast',
  'defend',
  'hit',
  'stagger',
  'knockback',
  'death',
  'interaction',
  'emote',
  'custom',
]);

export const AnimationLoopConfigSchema = z
  .object({
    mode: z.enum(['none', 'loop', 'ping_pong', 'loop_range']),
    loopStartFrame: z.number().int().finite().nonnegative().default(0),
    loopEndFrame: z.number().int().finite().nonnegative().nullable().default(null),
    maxLoops: z.number().int().finite().positive().nullable().default(null),
  })
  .superRefine((loop, ctx) => {
    if (loop.loopEndFrame !== null && loop.loopStartFrame > loop.loopEndFrame) {
      ctx.addIssue({
        code: 'custom',
        path: ['loopStartFrame'],
        message: 'loopStartFrame cannot exceed loopEndFrame',
      });
    }
  });

export const AnimationClipSchema = z
  .object({
    clipId: NonEmptyIdSchema,
    category: AnimationCategorySchema,
    customCategoryKey: z.string().trim().min(1).max(80).nullable().default(null),
    targetSubjectKind: z.enum(['any', 'character', 'monster', 'prop', 'vfx', 'equipment']),
    fps: z.number().finite().positive().nullable().default(null),
    loopConfig: AnimationLoopConfigSchema,
    playbackHints: z
      .object({
        defaultSpeedScale: z.number().finite().positive().default(1),
        rootMotionPolicy: z.enum(['in_place', 'anchor_delta']).default('in_place'),
      })
      .default({ defaultSpeedScale: 1, rootMotionPolicy: 'in_place' }),
    directionalSequences: z.record(z.string(), DirectionalClipSequenceSchema),
    provenance: z.object({
      authorId: NonEmptyIdSchema,
      createdAt: IsoTimestampSchema,
      derivedFromClipVersionId: VersionIdSchema.optional(),
    }),
  })
  .superRefine((clip, ctx) => {
    if (clip.category === 'custom' && !clip.customCategoryKey) {
      ctx.addIssue({
        code: 'custom',
        path: ['customCategoryKey'],
        message: 'Custom animation category requires customCategoryKey',
      });
    }
  });

export const AnimationSetSchema = z
  .object({
    setId: NonEmptyIdSchema,
    defaultFps: z.number().finite().positive().nullable().default(null),
    clips: z.record(z.string(), AnimationClipSchema),
  })
  .superRefine((set, ctx) => {
    for (const [clipKey, clip] of Object.entries(set.clips)) {
      for (const [dirKey, seq] of Object.entries(clip.directionalSequences)) {
        if (seq.frames.length === 0 && seq.mirroredFrom === null) {
          ctx.addIssue({
            code: 'custom',
            path: ['clips', clipKey, 'directionalSequences', dirKey, 'frames'],
            message: 'Sequence must contain at least one frame or reference mirroredFrom',
          });
        }
        seq.frames.forEach((frame, idx) => {
          if (frame.frameIndex !== idx) {
            ctx.addIssue({
              code: 'custom',
              path: ['clips', clipKey, 'directionalSequences', dirKey, 'frames', idx, 'frameIndex'],
              message: `Frame index must be contiguous (expected ${idx}, got ${frame.frameIndex})`,
            });
          }
          if (
            frame.durationMs === null &&
            clip.fps === null &&
            set.defaultFps === null
          ) {
            ctx.addIssue({
              code: 'custom',
              path: ['clips', clipKey, 'directionalSequences', dirKey, 'frames', idx, 'durationMs'],
              message:
                'ERR_UNRESOLVED_FRAME_TIMING: frame.durationMs, clip.fps, and animationSet.defaultFps cannot all be null',
            });
          }
        });
      }
    }
  });

/**
 * Resolves effective frame duration in ms following strict precedence:
 * 1. frame.durationMs
 * 2. 1000 / clip.fps
 * 3. 1000 / animationSet.defaultFps
 */
export function resolveFrameDurationMs(
  frame: Pick<z.infer<typeof AnimationFrameSchema>, 'durationMs'>,
  clip: Pick<z.infer<typeof AnimationClipSchema>, 'fps'>,
  animationSet: Pick<z.infer<typeof AnimationSetSchema>, 'defaultFps'>,
): number {
  if (frame.durationMs !== null) {
    return frame.durationMs;
  }
  if (clip.fps !== null) {
    return 1000 / clip.fps;
  }
  if (animationSet.defaultFps !== null) {
    return 1000 / animationSet.defaultFps;
  }
  throw new Error('ERR_UNRESOLVED_FRAME_TIMING: unable to resolve frame duration');
}

export const DirectionFrameSetSchema = z.object({
  directionKey: NonEmptyIdSchema,
  dimensions: IntegerDimensionsSchema.optional(),
  frames: z.array(FrameSourceReferenceSchema),
});

export type FrameSourceReference = z.infer<typeof FrameSourceReferenceSchema>;
export type AnimationFrame = z.infer<typeof AnimationFrameSchema>;
export type AnimationClip = z.infer<typeof AnimationClipSchema>;
export type AnimationSet = z.infer<typeof AnimationSetSchema>;
export type DirectionFrameSet = z.infer<typeof DirectionFrameSetSchema>;
