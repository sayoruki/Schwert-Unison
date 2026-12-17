import { resolveEffectiveAnimationFrameDurationMs } from './operations.ts';
import type {
  AnimationLoopMode,
  AnimationPlaybackConfig,
  AnimationPlaybackOrder,
  AnimationStudioFrame,
  DirectionalAnimationSequence,
} from './types.ts';

export interface ScheduledPlaybackStep {
  stepIndex: number;
  frameIndex: number;
  frame: AnimationStudioFrame;
  baseDurationMs: number;
  effectiveDurationMs: number;
  startMs: number;
  endMs: number;
}

export interface PlaybackSchedule {
  steps: ScheduledPlaybackStep[];
  totalCycleDurationMs: number;
  loopMode: AnimationLoopMode;
  playbackOrder: AnimationPlaybackOrder;
  speedScale: number;
}

/**
 * Builds the ordered frame schedule for a directional sequence, honoring
 * playbackOrder (forward / reverse), loopMode (loop / once / ping_pong),
 * per-frame durations, FPS fallback, and speed scale.
 */
export function buildPlaybackSchedule(
  sequence: DirectionalAnimationSequence,
  playbackConfig: AnimationPlaybackConfig,
  speedOverride?: number | null,
): PlaybackSchedule {
  const loopMode = sequence.loopModeOverride ?? playbackConfig.loopMode;
  const playbackOrder = playbackConfig.playbackOrder;
  const speedScale = Math.max(
    0.1,
    Math.min(10, speedOverride ?? sequence.speedScaleOverride ?? playbackConfig.defaultSpeedScale),
  );

  if (sequence.frames.length === 0) {
    return {
      steps: [],
      totalCycleDurationMs: 0,
      loopMode,
      playbackOrder,
      speedScale,
    };
  }

  const forwardIndices = sequence.frames.map((_, i) => i);
  const baseIndices = playbackOrder === 'reverse' ? [...forwardIndices].reverse() : forwardIndices;

  let cycleIndices = [...baseIndices];
  if (loopMode === 'ping_pong' && baseIndices.length > 2) {
    const returnIndices = baseIndices.slice(1, -1).reverse();
    cycleIndices = [...baseIndices, ...returnIndices];
  } else if (loopMode === 'ping_pong' && baseIndices.length === 2) {
    cycleIndices = [baseIndices[0], baseIndices[1]];
  }

  const steps: ScheduledPlaybackStep[] = [];
  let cursorMs = 0;

  for (let i = 0; i < cycleIndices.length; i += 1) {
    const frameIndex = cycleIndices[i];
    const frame = sequence.frames[frameIndex];
    const baseDurationMs = resolveEffectiveAnimationFrameDurationMs(
      frame,
      sequence,
      playbackConfig,
    );
    const effectiveDurationMs = Math.max(1, Math.round(baseDurationMs / speedScale));
    steps.push({
      stepIndex: i,
      frameIndex,
      frame,
      baseDurationMs,
      effectiveDurationMs,
      startMs: cursorMs,
      endMs: cursorMs + effectiveDurationMs,
    });
    cursorMs += effectiveDurationMs;
  }

  return {
    steps,
    totalCycleDurationMs: cursorMs,
    loopMode,
    playbackOrder,
    speedScale,
  };
}

export interface PlaybackSample {
  stepIndex: number;
  frameIndex: number;
  frame: AnimationStudioFrame | null;
  clampedElapsedMs: number;
  completedOnce: boolean;
}

/**
 * Evaluates which frame is active at a given elapsed millisecond timestamp.
 */
export function samplePlaybackAtElapsedMs(
  schedule: PlaybackSchedule,
  elapsedMs: number,
): PlaybackSample {
  if (schedule.steps.length === 0 || schedule.totalCycleDurationMs <= 0) {
    return {
      stepIndex: 0,
      frameIndex: 0,
      frame: null,
      clampedElapsedMs: 0,
      completedOnce: false,
    };
  }

  const safeElapsed = Math.max(0, elapsedMs);
  if (schedule.loopMode === 'once' && safeElapsed >= schedule.totalCycleDurationMs) {
    const last = schedule.steps[schedule.steps.length - 1];
    return {
      stepIndex: last.stepIndex,
      frameIndex: last.frameIndex,
      frame: last.frame,
      clampedElapsedMs: schedule.totalCycleDurationMs,
      completedOnce: true,
    };
  }

  const cycleTime = safeElapsed % schedule.totalCycleDurationMs;
  for (const step of schedule.steps) {
    if (cycleTime >= step.startMs && cycleTime < step.endMs) {
      return {
        stepIndex: step.stepIndex,
        frameIndex: step.frameIndex,
        frame: step.frame,
        clampedElapsedMs: cycleTime,
        completedOnce: false,
      };
    }
  }

  const last = schedule.steps[schedule.steps.length - 1];
  return {
    stepIndex: last.stepIndex,
    frameIndex: last.frameIndex,
    frame: last.frame,
    clampedElapsedMs: cycleTime,
    completedOnce: false,
  };
}

/**
 * Deterministic single-frame stepping helper for manual editor inspection.
 */
export function stepAnimationFrameIndex(params: {
  currentFrameIndex: number;
  frameCount: number;
  delta: number;
  wrap: boolean;
}): number {
  const { currentFrameIndex, frameCount, delta, wrap } = params;
  if (frameCount <= 0) return 0;
  const raw = currentFrameIndex + delta;
  if (wrap) {
    return ((raw % frameCount) + frameCount) % frameCount;
  }
  return Math.max(0, Math.min(frameCount - 1, raw));
}
