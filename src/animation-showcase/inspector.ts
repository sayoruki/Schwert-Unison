import {
  type AnimationAssetRecord,
  type AnimationLoopMode,
  type AnimationPlaybackConfig,
  type AnimationPlaybackOrder,
  type AnimationRevision,
  type AnimationStudioFrame,
  type DirectionalAnimationSequence,
  type PlaybackSchedule,
  type PlaybackSample,
  buildPlaybackSchedule,
  computeSequenceTotalDurationMs,
  samplePlaybackAtElapsedMs,
  stepAnimationFrameIndex,
} from '../animation-studio/index.ts';
import {
  type EffectiveDirectionalAlignment,
  type ResolvedDirectionalAnchor,
  type DirectionalSpriteSet,
  resolveAnchorForDirection,
  resolveEffectiveAlignment,
  sortSchemeDirections,
} from '../directional-sprite/index.ts';

export interface ResolvedShowcaseRevision {
  animation: AnimationAssetRecord;
  revision: AnimationRevision;
  isCurrentRevision: boolean;
}

/**
 * Pure read-only lookup of an animation and immutable revision (never mutates records).
 */
export function resolveAnimationRevisionForShowcase(
  animations: readonly AnimationAssetRecord[],
  animationId: string | null | undefined,
  revisionId?: string | null,
): ResolvedShowcaseRevision | null {
  if (!animationId) return null;
  const animation = animations.find((a) => a.animationId === animationId);
  if (!animation || animation.revisions.length === 0) return null;

  const target =
    (revisionId ? animation.revisions.find((r) => r.revisionId === revisionId) : undefined) ??
    animation.revisions.find((r) => r.revisionId === animation.currentRevisionId) ??
    animation.revisions[animation.revisions.length - 1];

  if (!target) return null;
  return {
    animation,
    revision: target,
    isCurrentRevision: target.revisionId === animation.currentRevisionId,
  };
}

export interface ShowcaseDirectionSlotSummary {
  directionId: string;
  label: string;
  sortOrder: number;
  status: 'populated' | 'empty' | 'missing_sequence';
  sequence: DirectionalAnimationSequence | null;
  frameCount: number;
  effectiveFps: number;
  totalCycleDurationMs: number;
}

/**
 * Preserves the exact direction ordering and metadata from the revision's directionScheme.
 * Never assumes 8 directions and marks missing/empty sequences explicitly.
 */
export function resolveShowcaseDirectionSlots(
  revision: Pick<AnimationRevision, 'directionScheme' | 'playbackConfig' | 'sequences'>,
): ShowcaseDirectionSlotSummary[] {
  const ordered = sortSchemeDirections(revision.directionScheme.directions);
  return ordered.map((slot) => {
    const seq = revision.sequences[slot.directionId] ?? null;
    if (!seq) {
      return {
        directionId: slot.directionId,
        label: slot.label,
        sortOrder: slot.sortOrder,
        status: 'missing_sequence',
        sequence: null,
        frameCount: 0,
        effectiveFps: revision.playbackConfig.defaultFps,
        totalCycleDurationMs: 0,
      };
    }
    const frameCount = seq.frames.length;
    const effectiveFps = seq.fpsOverride ?? revision.playbackConfig.defaultFps;
    const totalCycleDurationMs = computeSequenceTotalDurationMs(seq, revision.playbackConfig);
    return {
      directionId: slot.directionId,
      label: slot.label,
      sortOrder: slot.sortOrder,
      status: frameCount === 0 ? 'empty' : 'populated',
      sequence: seq,
      frameCount,
      effectiveFps,
      totalCycleDurationMs,
    };
  });
}

export interface ShowcaseAlignmentMetadata {
  hasDirectionalSpriteMetadata: boolean;
  spriteSetId: string | null;
  spriteSetTitle: string | null;
  spriteRevision: number | null;
  referenceFrameDimensions: { width: number; height: number } | null;
  alignment: EffectiveDirectionalAlignment | null;
  anchors: ResolvedDirectionalAnchor[];
  missingReason: string | null;
}

/**
 * Reads pivot, ground-contact baseline, alignment delta, and named anchors strictly
 * from linked M4 Stage 1 DirectionalSpriteSet metadata.
 * NEVER infers missing pivot, baseline, or anchors from image dimensions.
 */
export function resolveShowcaseFrameAlignment(params: {
  frame: AnimationStudioFrame | null;
  revision: Pick<AnimationRevision, 'linkedSpriteSetId'> | null;
  directionId: string;
  spriteSetsById: Record<string, DirectionalSpriteSet | undefined>;
}): ShowcaseAlignmentMetadata {
  const { frame, revision, directionId, spriteSetsById } = params;
  const spriteSetId =
    frame?.sourceRef.refKind === 'directional_sprite'
      ? frame.sourceRef.spriteSetId
      : (revision?.linkedSpriteSetId ?? null);

  if (!spriteSetId) {
    return {
      hasDirectionalSpriteMetadata: false,
      spriteSetId: null,
      spriteSetTitle: null,
      spriteRevision: null,
      referenceFrameDimensions: null,
      alignment: null,
      anchors: [],
      missingReason: 'No DirectionalSpriteSet reference on this frame or animation revision.',
    };
  }

  const spriteSet = spriteSetsById[spriteSetId];
  if (!spriteSet) {
    return {
      hasDirectionalSpriteMetadata: false,
      spriteSetId,
      spriteSetTitle: null,
      spriteRevision: null,
      referenceFrameDimensions: null,
      alignment: null,
      anchors: [],
      missingReason: `Referenced DirectionalSpriteSet "${spriteSetId}" is unavailable.`,
    };
  }

  const effectiveDirectionId =
    frame?.sourceRef.refKind === 'directional_sprite' ? frame.sourceRef.directionId : directionId;
  const alignment = resolveEffectiveAlignment(spriteSet, effectiveDirectionId);
  const anchors = spriteSet.anchors.map((anchor) =>
    resolveAnchorForDirection(spriteSet, anchor, effectiveDirectionId),
  );

  const missingParts: string[] = [];
  if (!alignment.pivot) missingParts.push('pivot');
  if (alignment.groundContactY === null) missingParts.push('baseline');
  if (anchors.length === 0) missingParts.push('anchors');

  return {
    hasDirectionalSpriteMetadata: true,
    spriteSetId: spriteSet.spriteSetId,
    spriteSetTitle: spriteSet.title,
    spriteRevision: spriteSet.currentRevision,
    referenceFrameDimensions: spriteSet.coordinateSystem.referenceFrameDimensions,
    alignment,
    anchors,
    missingReason:
      missingParts.length === 3
        ? 'DirectionalSpriteSet has no pivot, baseline, or anchor metadata configured.'
        : missingParts.length > 0
          ? `Unset metadata in sprite set: ${missingParts.join(', ')}`
          : null,
  };
}

export interface ShowcasePlaybackSnapshot {
  directionId: string;
  sequence: DirectionalAnimationSequence | null;
  effectivePlaybackConfig: AnimationPlaybackConfig;
  schedule: PlaybackSchedule;
  sample: PlaybackSample;
  displayFrameIndex: number;
  activeFrame: AnimationStudioFrame | null;
  activeFrameBaseDurationMs: number | null;
  activeFrameEffectiveDurationMs: number | null;
  progressRatio: number;
  effectiveFps: number;
}

/**
 * Computes deterministic playback snapshot using the shared M4 Stage 2 playback engine.
 * Applies optional showcase presentation overrides non-destructively in memory only.
 */
export function buildShowcasePlaybackSnapshot(params: {
  revision: Pick<AnimationRevision, 'playbackConfig' | 'sequences'>;
  directionId: string;
  isPlaying: boolean;
  elapsedMs: number;
  manualFrameIndex: number;
  speedOverride?: number | null;
  loopModeOverride?: AnimationLoopMode | null;
  playbackOrderOverride?: AnimationPlaybackOrder | null;
}): ShowcasePlaybackSnapshot {
  const {
    revision,
    directionId,
    isPlaying,
    elapsedMs,
    manualFrameIndex,
    speedOverride = null,
    loopModeOverride = null,
    playbackOrderOverride = null,
  } = params;

  const sequence = revision.sequences[directionId] ?? null;
  const effectivePlaybackConfig: AnimationPlaybackConfig = {
    defaultFps: revision.playbackConfig.defaultFps,
    loopMode: loopModeOverride ?? sequence?.loopModeOverride ?? revision.playbackConfig.loopMode,
    playbackOrder: playbackOrderOverride ?? revision.playbackConfig.playbackOrder,
    defaultSpeedScale:
      speedOverride ?? sequence?.speedScaleOverride ?? revision.playbackConfig.defaultSpeedScale,
  };

  if (!sequence || sequence.frames.length === 0) {
    const emptySeq: DirectionalAnimationSequence = sequence ?? {
      directionId,
      orderIndex: 0,
      fpsOverride: null,
      loopModeOverride: null,
      speedScaleOverride: null,
      frames: [],
      notes: '',
    };
    const schedule = buildPlaybackSchedule(emptySeq, effectivePlaybackConfig, speedOverride);
    const sample = samplePlaybackAtElapsedMs(schedule, 0);
    return {
      directionId,
      sequence,
      effectivePlaybackConfig,
      schedule,
      sample,
      displayFrameIndex: 0,
      activeFrame: null,
      activeFrameBaseDurationMs: null,
      activeFrameEffectiveDurationMs: null,
      progressRatio: 0,
      effectiveFps: sequence?.fpsOverride ?? revision.playbackConfig.defaultFps,
    };
  }

  // When a showcase-level loopModeOverride is passed, ensure it takes precedence over sequence.loopModeOverride
  const effectiveSeq: DirectionalAnimationSequence =
    loopModeOverride !== null
      ? { ...sequence, loopModeOverride }
      : sequence;

  const schedule = buildPlaybackSchedule(
    effectiveSeq,
    effectivePlaybackConfig,
    effectivePlaybackConfig.defaultSpeedScale,
  );
  const sample = samplePlaybackAtElapsedMs(schedule, elapsedMs);

  const clampedManual = Math.max(0, Math.min(sequence.frames.length - 1, manualFrameIndex));
  const displayFrameIndex = isPlaying ? sample.frameIndex : clampedManual;
  const activeFrame = sequence.frames[displayFrameIndex] ?? null;
  const matchedStep =
    (isPlaying
      ? schedule.steps[sample.stepIndex]
      : schedule.steps.find((s) => s.frameIndex === displayFrameIndex)) ?? null;

  const progressRatio =
    schedule.totalCycleDurationMs > 0
      ? isPlaying
        ? Math.max(0, Math.min(1, sample.clampedElapsedMs / schedule.totalCycleDurationMs))
        : matchedStep
          ? Math.max(0, Math.min(1, matchedStep.startMs / schedule.totalCycleDurationMs))
          : 0
      : 0;

  return {
    directionId,
    sequence,
    effectivePlaybackConfig,
    schedule,
    sample,
    displayFrameIndex,
    activeFrame,
    activeFrameBaseDurationMs: matchedStep?.baseDurationMs ?? null,
    activeFrameEffectiveDurationMs: matchedStep?.effectiveDurationMs ?? null,
    progressRatio,
    effectiveFps: sequence.fpsOverride ?? revision.playbackConfig.defaultFps,
  };
}

export function stepShowcaseFrame(params: {
  snapshot: ShowcasePlaybackSnapshot;
  delta: number;
}): { nextFrameIndex: number; nextElapsedMs: number } {
  const { snapshot, delta } = params;
  const frameCount = snapshot.sequence?.frames.length ?? 0;
  if (frameCount === 0) {
    return { nextFrameIndex: 0, nextElapsedMs: 0 };
  }
  const nextFrameIndex = stepAnimationFrameIndex({
    currentFrameIndex: snapshot.displayFrameIndex,
    frameCount,
    delta,
    wrap: snapshot.schedule.loopMode !== 'once',
  });
  const step = snapshot.schedule.steps.find((s) => s.frameIndex === nextFrameIndex);
  return {
    nextFrameIndex,
    nextElapsedMs: step?.startMs ?? 0,
  };
}

export interface RevisionComparisonDiff {
  leftRevisionNumber: number;
  rightRevisionNumber: number;
  fpsChanged: boolean;
  loopModeChanged: boolean;
  playbackOrderChanged: boolean;
  schemeKindChanged: boolean;
  directionDeltas: Array<{
    directionId: string;
    leftFrameCount: number | null;
    rightFrameCount: number | null;
    leftDurationMs: number | null;
    rightDurationMs: number | null;
    changed: boolean;
  }>;
}

export function compareAnimationRevisions(
  left: AnimationRevision,
  right: AnimationRevision,
): RevisionComparisonDiff {
  const dirIds = Array.from(
    new Set([
      ...sortSchemeDirections(left.directionScheme.directions).map((d) => d.directionId),
      ...sortSchemeDirections(right.directionScheme.directions).map((d) => d.directionId),
    ]),
  );

  const directionDeltas = dirIds.map((directionId) => {
    const lSeq = left.sequences[directionId] ?? null;
    const rSeq = right.sequences[directionId] ?? null;
    const leftFrameCount = lSeq ? lSeq.frames.length : null;
    const rightFrameCount = rSeq ? rSeq.frames.length : null;
    const leftDurationMs = lSeq ? computeSequenceTotalDurationMs(lSeq, left.playbackConfig) : null;
    const rightDurationMs = rSeq ? computeSequenceTotalDurationMs(rSeq, right.playbackConfig) : null;
    return {
      directionId,
      leftFrameCount,
      rightFrameCount,
      leftDurationMs,
      rightDurationMs,
      changed:
        leftFrameCount !== rightFrameCount ||
        leftDurationMs !== rightDurationMs ||
        lSeq?.fpsOverride !== rSeq?.fpsOverride,
    };
  });

  return {
    leftRevisionNumber: left.revisionNumber,
    rightRevisionNumber: right.revisionNumber,
    fpsChanged: left.playbackConfig.defaultFps !== right.playbackConfig.defaultFps,
    loopModeChanged: left.playbackConfig.loopMode !== right.playbackConfig.loopMode,
    playbackOrderChanged: left.playbackConfig.playbackOrder !== right.playbackConfig.playbackOrder,
    schemeKindChanged: left.directionScheme.schemeKind !== right.directionScheme.schemeKind,
    directionDeltas,
  };
}
