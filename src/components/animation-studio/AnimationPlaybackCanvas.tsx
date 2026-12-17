import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Grid3x3,
  Pause,
  Play,
  Repeat,
  RotateCcw,
} from 'lucide-react';
import {
  type AnimationLoopMode,
  type AnimationPlaybackConfig,
  type AnimationPlaybackOrder,
  type DirectionalAnimationSequence,
  buildPlaybackSchedule,
  samplePlaybackAtElapsedMs,
  stepAnimationFrameIndex,
} from '../../animation-studio/index.ts';
import {
  type DirectionSchemeConfig,
  drawCanvasBackdrop,
  sortSchemeDirections,
} from '../../directional-sprite/index.ts';
import type { CanvasBackgroundMode, PixelBuffer } from '../../pixel-editor/index.ts';

export interface AnimationPlaybackCanvasProps {
  directionScheme: DirectionSchemeConfig;
  playbackConfig: AnimationPlaybackConfig;
  sequences: Record<string, DirectionalAnimationSequence>;
  activeDirectionId: string;
  selectedFrameIndex: number;
  buffersBySha: Record<string, PixelBuffer | undefined>;
  onSelectDirection: (directionId: string) => void;
  onSelectFrameIndex: (index: number) => void;
  onChangePlaybackConfig: (next: AnimationPlaybackConfig) => void;
}

const VIEWPORT_WIDTH = 520;
const VIEWPORT_HEIGHT = 320;
const SPEED_OPTIONS = [0.25, 0.5, 1, 1.5, 2, 4] as const;

export function AnimationPlaybackCanvas({
  directionScheme,
  playbackConfig,
  sequences,
  activeDirectionId,
  selectedFrameIndex,
  buffersBySha,
  onSelectDirection,
  onSelectFrameIndex,
  onChangePlaybackConfig,
}: AnimationPlaybackCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastTickRef = useRef<number | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [zoom, setZoom] = useState(4);
  const [backgroundMode, setBackgroundMode] = useState<CanvasBackgroundMode>('checkerboard');
  const [showPixelGrid, setShowPixelGrid] = useState(true);

  const orderedSlots = useMemo(
    () => sortSchemeDirections(directionScheme.directions),
    [directionScheme.directions],
  );

  const activeSequence: DirectionalAnimationSequence = useMemo(
    () =>
      sequences[activeDirectionId] ?? {
        directionId: activeDirectionId,
        orderIndex: 0,
        fpsOverride: null,
        loopModeOverride: null,
        speedScaleOverride: null,
        frames: [],
        notes: '',
      },
    [sequences, activeDirectionId],
  );

  const schedule = useMemo(
    () => buildPlaybackSchedule(activeSequence, playbackConfig),
    [activeSequence, playbackConfig],
  );

  const sample = useMemo(
    () => samplePlaybackAtElapsedMs(schedule, elapsedMs),
    [schedule, elapsedMs],
  );

  // When paused, display manually selected frame; when playing, display sampled timeline frame
  const displayFrameIndex = useMemo(() => {
    if (activeSequence.frames.length === 0) return 0;
    if (isPlaying) return sample.frameIndex;
    return Math.max(0, Math.min(activeSequence.frames.length - 1, selectedFrameIndex));
  }, [activeSequence.frames.length, isPlaying, sample.frameIndex, selectedFrameIndex]);

  const activeFrame = activeSequence.frames[displayFrameIndex] ?? null;

  // Reset elapsed timer when direction switches or sequence becomes empty
  useEffect(() => {
    setElapsedMs(0);
    lastTickRef.current = null;
    if (activeSequence.frames.length === 0) {
      setIsPlaying(false);
    }
  }, [activeDirectionId, activeSequence.frames.length]);

  // Animation loop while playing
  useEffect(() => {
    if (!isPlaying || schedule.totalCycleDurationMs <= 0) {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      lastTickRef.current = null;
      return;
    }

    const tick = (now: number) => {
      if (lastTickRef.current === null) {
        lastTickRef.current = now;
      }
      const delta = Math.max(0, Math.min(100, now - lastTickRef.current));
      lastTickRef.current = now;

      setElapsedMs((prev) => {
        const next = prev + delta;
        if (schedule.loopMode === 'once' && next >= schedule.totalCycleDurationMs) {
          setIsPlaying(false);
          return schedule.totalCycleDurationMs;
        }
        return next;
      });
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      lastTickRef.current = null;
    };
  }, [isPlaying, schedule.loopMode, schedule.totalCycleDurationMs]);

  // Render nearest-neighbor Canvas 2D frame preview
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (canvas.width !== VIEWPORT_WIDTH || canvas.height !== VIEWPORT_HEIGHT) {
      canvas.width = VIEWPORT_WIDTH;
      canvas.height = VIEWPORT_HEIGHT;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    drawCanvasBackdrop(ctx, VIEWPORT_WIDTH, VIEWPORT_HEIGHT, backgroundMode, zoom);

    if (activeFrame) {
      const ref = activeFrame.sourceRef;
      const buf = buffersBySha[ref.sourceBlobSha256];
      const sw = ref.sourceRegion?.width ?? ref.naturalDimensions.width;
      const sh = ref.sourceRegion?.height ?? ref.naturalDimensions.height;
      const sx = ref.sourceRegion?.x ?? 0;
      const sy = ref.sourceRegion?.y ?? 0;

      const originX = Math.round((VIEWPORT_WIDTH - sw * zoom) / 2);
      const originY = Math.round((VIEWPORT_HEIGHT - sh * zoom) / 2);

      if (showPixelGrid && zoom >= 4) {
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.18)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let x = 0; x <= sw; x += 1) {
          const px = originX + x * zoom + 0.5;
          ctx.moveTo(px, originY);
          ctx.lineTo(px, originY + sh * zoom);
        }
        for (let y = 0; y <= sh; y += 1) {
          const py = originY + y * zoom + 0.5;
          ctx.moveTo(originX, py);
          ctx.lineTo(originX + sw * zoom, py);
        }
        ctx.stroke();
      }

      if (buf) {
        const off = document.createElement('canvas');
        off.width = buf.width;
        off.height = buf.height;
        const offCtx = off.getContext('2d');
        if (offCtx) {
          const img = offCtx.createImageData(buf.width, buf.height);
          img.data.set(buf.data);
          offCtx.putImageData(img, 0, 0);

          const inheritedFlipX = ref.refKind === 'directional_sprite' ? ref.inheritedFlipX : false;
          const inheritedFlipY = ref.refKind === 'directional_sprite' ? ref.inheritedFlipY : false;
          const flipX = inheritedFlipX !== activeFrame.flipX;
          const flipY = inheritedFlipY !== activeFrame.flipY;

          const cx = originX + (activeFrame.offsetX + sw / 2) * zoom;
          const cy = originY + (activeFrame.offsetY + sh / 2) * zoom;

          ctx.save();
          ctx.imageSmoothingEnabled = false;
          ctx.translate(cx, cy);
          ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1);
          ctx.drawImage(
            off,
            sx,
            sy,
            sw,
            sh,
            (-sw / 2) * zoom,
            (-sh / 2) * zoom,
            sw * zoom,
            sh * zoom,
          );
          ctx.restore();
        }
      }

      ctx.strokeStyle = 'rgba(129, 140, 248, 0.45)';
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(originX + 0.5, originY + 0.5, sw * zoom, sh * zoom);
    }

    ctx.restore();
  }, [activeFrame, buffersBySha, backgroundMode, showPixelGrid, zoom]);

  const handleTogglePlay = () => {
    if (activeSequence.frames.length === 0) return;
    if (!isPlaying && schedule.loopMode === 'once' && elapsedMs >= schedule.totalCycleDurationMs) {
      setElapsedMs(0);
    }
    setIsPlaying((prev) => !prev);
  };

  const handleRestart = () => {
    setElapsedMs(0);
    lastTickRef.current = null;
    onSelectFrameIndex(0);
  };

  const handleStep = (delta: number) => {
    setIsPlaying(false);
    const nextIdx = stepAnimationFrameIndex({
      currentFrameIndex: displayFrameIndex,
      frameCount: activeSequence.frames.length,
      delta,
      wrap: (activeSequence.loopModeOverride ?? playbackConfig.loopMode) !== 'once',
    });
    onSelectFrameIndex(nextIdx);
    const matchingStep = schedule.steps.find((s) => s.frameIndex === nextIdx);
    if (matchingStep) {
      setElapsedMs(matchingStep.startMs);
    }
  };

  const currentStep =
    schedule.steps.find((s) => s.frameIndex === displayFrameIndex) ?? null;

  return (
    <section className="rounded-xl border border-slate-800 bg-[#111723] overflow-hidden">
      {/* Editing Playback Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-[#0d121c] px-4 py-3 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={activeSequence.frames.length === 0}
            onClick={handleTogglePlay}
            className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1.5 font-medium text-white hover:bg-indigo-500 disabled:opacity-45"
          >
            {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            <span>{isPlaying ? 'Pause' : 'Play'}</span>
          </button>
          <button
            type="button"
            disabled={activeSequence.frames.length === 0}
            onClick={handleRestart}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-200 hover:bg-slate-800 disabled:opacity-45"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Restart</span>
          </button>

          <div className="flex items-center rounded-md border border-slate-700 bg-slate-900">
            <button
              type="button"
              aria-label="Step previous frame"
              disabled={activeSequence.frames.length === 0}
              onClick={() => handleStep(-1)}
              className="p-1.5 text-slate-300 hover:text-white disabled:opacity-40"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <span className="px-2 font-mono text-[11px] text-slate-200 tabular-nums">
              Frame {activeSequence.frames.length === 0 ? 0 : displayFrameIndex + 1}/
              {activeSequence.frames.length}
            </span>
            <button
              type="button"
              aria-label="Step next frame"
              disabled={activeSequence.frames.length === 0}
              onClick={() => handleStep(1)}
              className="p-1.5 text-slate-300 hover:text-white disabled:opacity-40"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() =>
              onChangePlaybackConfig({
                ...playbackConfig,
                loopMode: playbackConfig.loopMode === 'loop' ? 'once' : 'loop',
              })
            }
            className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 font-medium ${
              playbackConfig.loopMode === 'loop' || playbackConfig.loopMode === 'ping_pong'
                ? 'border-indigo-500/60 bg-indigo-950/40 text-indigo-200'
                : 'border-slate-700 bg-slate-900 text-slate-300'
            }`}
          >
            <Repeat className="h-3.5 w-3.5" />
            <span>Loop: {playbackConfig.loopMode}</span>
          </button>

          <select
            aria-label="Playback loop mode"
            value={playbackConfig.loopMode}
            onChange={(e) =>
              onChangePlaybackConfig({
                ...playbackConfig,
                loopMode: e.target.value as AnimationLoopMode,
              })
            }
            className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-100"
          >
            <option value="loop">Loop</option>
            <option value="once">Play Once</option>
            <option value="ping_pong">Ping-Pong</option>
          </select>

          <select
            aria-label="Playback order"
            value={playbackConfig.playbackOrder}
            onChange={(e) =>
              onChangePlaybackConfig({
                ...playbackConfig,
                playbackOrder: e.target.value as AnimationPlaybackOrder,
              })
            }
            className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-100"
          >
            <option value="forward">Forward</option>
            <option value="reverse">Reverse</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 text-slate-400">
            <span>Speed</span>
            <select
              aria-label="Playback speed multiplier"
              value={playbackConfig.defaultSpeedScale}
              onChange={(e) =>
                onChangePlaybackConfig({
                  ...playbackConfig,
                  defaultSpeedScale: Number.parseFloat(e.target.value) || 1,
                })
              }
              className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-slate-100"
            >
              {SPEED_OPTIONS.map((spd) => (
                <option key={spd} value={spd}>
                  {spd}×
                </option>
              ))}
            </select>
          </label>

          <select
            aria-label="Playback preview zoom"
            value={zoom}
            onChange={(e) => setZoom(Number.parseInt(e.target.value, 10) || 4)}
            className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-slate-100"
          >
            {[1, 2, 4, 6, 8, 12].map((z) => (
              <option key={z} value={z}>
                {z}×
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setShowPixelGrid((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 ${
              showPixelGrid
                ? 'border-indigo-500/60 bg-indigo-950/40 text-indigo-200'
                : 'border-slate-700 bg-slate-900 text-slate-300'
            }`}
          >
            <Grid3x3 className="h-3.5 w-3.5" />
            <span>Grid</span>
          </button>

          <select
            aria-label="Playback preview background"
            value={backgroundMode}
            onChange={(e) => setBackgroundMode(e.target.value as CanvasBackgroundMode)}
            className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
          >
            <option value="checkerboard">Checkerboard</option>
            <option value="dark">Dark</option>
            <option value="mid_gray">Mid Gray</option>
            <option value="light">Light</option>
          </select>
        </div>
      </div>

      {/* Direction selector strip */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-800 bg-[#0b1019] px-4 py-2.5 text-xs">
        <span className="text-[11px] uppercase tracking-wider text-slate-500 mr-1">
          Preview Direction
        </span>
        {orderedSlots.map((slot) => {
          const seq = sequences[slot.directionId];
          const count = seq?.frames.length ?? 0;
          const active = slot.directionId === activeDirectionId;
          return (
            <button
              key={slot.directionId}
              type="button"
              onClick={() => onSelectDirection(slot.directionId)}
              className={`rounded-md border px-2.5 py-1 font-mono transition-colors ${
                active
                  ? 'border-indigo-500 bg-indigo-600/25 text-white'
                  : 'border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700'
              }`}
            >
              {slot.directionId}{' '}
              <span className={count === 0 ? 'text-amber-400' : 'text-slate-400'}>
                ({count})
              </span>
            </button>
          );
        })}
      </div>

      {/* Canvas Viewport */}
      <div className="flex items-center justify-center bg-[#090d16] p-4">
        <canvas
          ref={canvasRef}
          width={VIEWPORT_WIDTH}
          height={VIEWPORT_HEIGHT}
          className="max-w-full rounded-lg border border-slate-800"
          style={{ imageRendering: 'pixelated' }}
        />
      </div>

      {/* Timing & Frame Telemetry Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 bg-[#0d121c] px-4 py-2 text-[11px] font-mono text-slate-400">
        <div>
          Dir: <span className="text-slate-200">{activeDirectionId}</span> · Base FPS:{' '}
          <span className="text-slate-200">
            {activeSequence.fpsOverride ?? playbackConfig.defaultFps}
          </span>{' '}
          · Speed: <span className="text-slate-200">{schedule.speedScale}×</span>
        </div>
        <div>
          Frame Duration:{' '}
          <span className="text-slate-200">
            {currentStep ? `${currentStep.baseDurationMs}ms (eff ${currentStep.effectiveDurationMs}ms)` : '—'}
          </span>{' '}
          · Cycle:{' '}
          <span className="text-slate-200">
            {Math.round(sample.clampedElapsedMs)}ms / {schedule.totalCycleDurationMs}ms
          </span>
        </div>
      </div>
    </section>
  );
}
