import { sortSchemeDirections, validateDirectionScheme } from '../directional-sprite/schemes.ts';
import type { DirectionSchemeConfig } from '../directional-sprite/schemes.ts';
import type {
  AnimationFrameSourceRef,
  AnimationPlaybackConfig,
  AnimationRevision,
  AnimationStudioFrame,
  DirectionalAnimationSequence,
} from './types.ts';

function generateFrameId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `aframe-${globalThis.crypto.randomUUID().slice(0, 12)}`;
  }
  return `aframe-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function normalizeFrameOrder(
  frames: readonly AnimationStudioFrame[],
): AnimationStudioFrame[] {
  return frames.map((frame, index) => ({
    ...frame,
    orderIndex: index,
  }));
}

export function createEmptySequenceForDirection(
  directionId: string,
  orderIndex: number,
): DirectionalAnimationSequence {
  return {
    directionId,
    orderIndex,
    fpsOverride: null,
    loopModeOverride: null,
    speedScaleOverride: null,
    frames: [],
    notes: '',
  };
}

export function syncSequencesToDirectionScheme(
  scheme: DirectionSchemeConfig,
  existing: Record<string, DirectionalAnimationSequence>,
): Record<string, DirectionalAnimationSequence> {
  const ordered = sortSchemeDirections(scheme.directions);
  const next: Record<string, DirectionalAnimationSequence> = {};
  for (let i = 0; i < ordered.length; i += 1) {
    const slot = ordered[i];
    const prev = existing[slot.directionId];
    if (prev) {
      next[slot.directionId] = {
        ...prev,
        directionId: slot.directionId,
        orderIndex: i,
        frames: normalizeFrameOrder(prev.frames),
      };
    } else {
      next[slot.directionId] = createEmptySequenceForDirection(slot.directionId, i);
    }
  }
  return next;
}

export function addFrameToSequence(
  sequence: DirectionalAnimationSequence,
  input: {
    sourceRef: AnimationFrameSourceRef;
    durationMs?: number | null;
    insertAtIndex?: number;
    offsetX?: number;
    offsetY?: number;
    flipX?: boolean;
    flipY?: boolean;
    notes?: string;
    frameId?: string;
  },
): DirectionalAnimationSequence {
  const newFrame: AnimationStudioFrame = {
    frameId: input.frameId ?? generateFrameId(),
    orderIndex: sequence.frames.length,
    sourceRef: input.sourceRef,
    durationMs: input.durationMs ?? null,
    offsetX: input.offsetX ?? 0,
    offsetY: input.offsetY ?? 0,
    flipX: input.flipX ?? false,
    flipY: input.flipY ?? false,
    notes: input.notes ?? '',
  };
  const nextFrames = [...sequence.frames];
  if (
    input.insertAtIndex !== undefined &&
    input.insertAtIndex >= 0 &&
    input.insertAtIndex <= nextFrames.length
  ) {
    nextFrames.splice(input.insertAtIndex, 0, newFrame);
  } else {
    nextFrames.push(newFrame);
  }
  return {
    ...sequence,
    frames: normalizeFrameOrder(nextFrames),
  };
}

export function removeFrameFromSequence(
  sequence: DirectionalAnimationSequence,
  frameId: string,
): DirectionalAnimationSequence {
  const filtered = sequence.frames.filter((f) => f.frameId !== frameId);
  return {
    ...sequence,
    frames: normalizeFrameOrder(filtered),
  };
}

export function reorderFrameInSequence(
  sequence: DirectionalAnimationSequence,
  fromIndex: number,
  toIndex: number,
): DirectionalAnimationSequence {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= sequence.frames.length ||
    toIndex >= sequence.frames.length ||
    fromIndex === toIndex
  ) {
    return sequence;
  }
  const next = [...sequence.frames];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return {
    ...sequence,
    frames: normalizeFrameOrder(next),
  };
}

export function duplicateFrameInSequence(
  sequence: DirectionalAnimationSequence,
  frameId: string,
  newFrameId?: string,
): DirectionalAnimationSequence {
  const idx = sequence.frames.findIndex((f) => f.frameId === frameId);
  if (idx === -1) return sequence;
  const source = sequence.frames[idx];
  const copy: AnimationStudioFrame = {
    ...source,
    frameId: newFrameId ?? generateFrameId(),
    sourceRef: { ...source.sourceRef },
  };
  const next = [...sequence.frames];
  next.splice(idx + 1, 0, copy);
  return {
    ...sequence,
    frames: normalizeFrameOrder(next),
  };
}

export function updateFrameInSequence(
  sequence: DirectionalAnimationSequence,
  frameId: string,
  patch: Partial<
    Pick<
      AnimationStudioFrame,
      'durationMs' | 'offsetX' | 'offsetY' | 'flipX' | 'flipY' | 'notes' | 'sourceRef'
    >
  >,
): DirectionalAnimationSequence {
  return {
    ...sequence,
    frames: normalizeFrameOrder(
      sequence.frames.map((frame) =>
        frame.frameId === frameId ? { ...frame, ...patch } : frame,
      ),
    ),
  };
}

/**
 * Resolves effective display duration in ms for a single frame:
 * 1. Explicit frame.durationMs override
 * 2. 1000 / sequence.fpsOverride
 * 3. 1000 / playbackConfig.defaultFps
 */
export function resolveEffectiveAnimationFrameDurationMs(
  frame: Pick<AnimationStudioFrame, 'durationMs'>,
  sequence: Pick<DirectionalAnimationSequence, 'fpsOverride'>,
  playbackConfig: Pick<AnimationPlaybackConfig, 'defaultFps'>,
): number {
  if (frame.durationMs !== null && frame.durationMs > 0) {
    return frame.durationMs;
  }
  const fps = sequence.fpsOverride ?? playbackConfig.defaultFps;
  return Math.max(1, Math.round(1000 / Math.max(0.1, fps)));
}

export function computeSequenceTotalDurationMs(
  sequence: DirectionalAnimationSequence,
  playbackConfig: AnimationPlaybackConfig,
): number {
  return sequence.frames.reduce(
    (sum, frame) =>
      sum + resolveEffectiveAnimationFrameDurationMs(frame, sequence, playbackConfig),
    0,
  );
}

export interface DirectionAnimationCoverageSlot {
  directionId: string;
  label: string;
  sortOrder: number;
  frameCount: number;
  totalDurationMs: number;
  effectiveFps: number;
  status: 'populated' | 'empty' | 'missing_sequence';
}

export interface DirectionAnimationCoverageReport {
  schemeKind: DirectionSchemeConfig['schemeKind'];
  schemeValid: boolean;
  schemeErrors: string[];
  totalDirections: number;
  populatedDirections: number;
  emptyDirections: string[];
  missingSequenceDirections: string[];
  undeclaredSequenceDirections: string[];
  totalFramesAcrossDirections: number;
  complete: boolean;
  slots: DirectionAnimationCoverageSlot[];
}

export function evaluateDirectionalAnimationCoverage(
  revision: Pick<AnimationRevision, 'directionScheme' | 'playbackConfig' | 'sequences'>,
): DirectionAnimationCoverageReport {
  const schemeValidation = validateDirectionScheme(revision.directionScheme);
  const ordered = sortSchemeDirections(revision.directionScheme.directions);
  const declaredIds = new Set(ordered.map((d) => d.directionId));

  const emptyDirections: string[] = [];
  const missingSequenceDirections: string[] = [];
  const undeclaredSequenceDirections = Object.keys(revision.sequences).filter(
    (id) => !declaredIds.has(id),
  );

  let populatedDirections = 0;
  let totalFramesAcrossDirections = 0;
  const slots: DirectionAnimationCoverageSlot[] = [];

  for (const slot of ordered) {
    const seq = revision.sequences[slot.directionId];
    if (!seq) {
      missingSequenceDirections.push(slot.directionId);
      slots.push({
        directionId: slot.directionId,
        label: slot.label,
        sortOrder: slot.sortOrder,
        frameCount: 0,
        totalDurationMs: 0,
        effectiveFps: revision.playbackConfig.defaultFps,
        status: 'missing_sequence',
      });
      continue;
    }

    const frameCount = seq.frames.length;
    totalFramesAcrossDirections += frameCount;
    const totalDurationMs = computeSequenceTotalDurationMs(seq, revision.playbackConfig);
    const effectiveFps = seq.fpsOverride ?? revision.playbackConfig.defaultFps;

    if (frameCount === 0) {
      emptyDirections.push(slot.directionId);
      slots.push({
        directionId: slot.directionId,
        label: slot.label,
        sortOrder: slot.sortOrder,
        frameCount: 0,
        totalDurationMs: 0,
        effectiveFps,
        status: 'empty',
      });
    } else {
      populatedDirections += 1;
      slots.push({
        directionId: slot.directionId,
        label: slot.label,
        sortOrder: slot.sortOrder,
        frameCount,
        totalDurationMs,
        effectiveFps,
        status: 'populated',
      });
    }
  }

  return {
    schemeKind: revision.directionScheme.schemeKind,
    schemeValid: schemeValidation.valid,
    schemeErrors: schemeValidation.errors,
    totalDirections: ordered.length,
    populatedDirections,
    emptyDirections,
    missingSequenceDirections,
    undeclaredSequenceDirections,
    totalFramesAcrossDirections,
    complete:
      schemeValidation.valid &&
      ordered.length > 0 &&
      emptyDirections.length === 0 &&
      missingSequenceDirections.length === 0,
    slots,
  };
}
