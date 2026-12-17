import { useEffect, useMemo, useRef } from 'react';
import {
  computeShowcaseRenderPlan,
  resolveShowcaseFrameAlignment,
  renderShowcaseFrameToCanvas2d,
  type ShowcaseAlignmentMetadata,
  type ShowcasePlaybackSnapshot,
  type ShowcaseRenderPlan,
  type ShowcaseVisualOptions,
} from '../../animation-showcase/index.ts';
import type { AnimationRevision } from '../../animation-studio/index.ts';
import type { DirectionalSpriteSet } from '../../directional-sprite/index.ts';
import type { PixelBuffer } from '../../pixel-editor/types.ts';

export interface ShowcaseStageCanvasProps {
  title: string;
  subtitle?: string;
  revision: AnimationRevision | null;
  directionId: string;
  directionStatus?: 'populated' | 'empty' | 'missing_sequence';
  snapshot: ShowcasePlaybackSnapshot | null;
  visual: ShowcaseVisualOptions;
  spriteSetsById: Record<string, DirectionalSpriteSet | undefined>;
  buffersBySha: Record<string, PixelBuffer | undefined>;
  viewportWidth?: number;
  viewportHeight?: number;
  compact?: boolean;
  onRenderPlanComputed?: (plan: ShowcaseRenderPlan, alignment: ShowcaseAlignmentMetadata) => void;
}

export function ShowcaseStageCanvas({
  title,
  subtitle,
  revision,
  directionId,
  directionStatus,
  snapshot,
  visual,
  spriteSetsById,
  buffersBySha,
  viewportWidth = 420,
  viewportHeight = 260,
  compact = false,
  onRenderPlanComputed,
}: ShowcaseStageCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const activeFrame = snapshot?.activeFrame ?? null;

  const alignmentMeta = useMemo(
    () =>
      resolveShowcaseFrameAlignment({
        frame: activeFrame,
        revision,
        directionId,
        spriteSetsById,
      }),
    [activeFrame, revision, directionId, spriteSetsById],
  );

  const renderPlan = useMemo(
    () =>
      computeShowcaseRenderPlan({
        frame: activeFrame,
        alignmentMeta,
        visual,
        viewport: { width: viewportWidth, height: viewportHeight },
      }),
    [activeFrame, alignmentMeta, visual, viewportWidth, viewportHeight],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (canvas.width !== viewportWidth || canvas.height !== viewportHeight) {
      canvas.width = viewportWidth;
      canvas.height = viewportHeight;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const plan = renderShowcaseFrameToCanvas2d({
      ctx,
      frame: activeFrame,
      alignmentMeta,
      visual,
      buffersBySha,
      viewport: { width: viewportWidth, height: viewportHeight },
    });
    onRenderPlanComputed?.(plan, alignmentMeta);
  }, [
    activeFrame,
    alignmentMeta,
    visual,
    buffersBySha,
    viewportWidth,
    viewportHeight,
    onRenderPlanComputed,
  ]);

  const frameCount = snapshot?.sequence?.frames.length ?? 0;
  const displayIndex = frameCount > 0 ? (snapshot?.displayFrameIndex ?? 0) + 1 : 0;
  const effectiveZoom = visual.nativeResolutionMode ? 1 : visual.zoom;
  const missingDirection =
    directionStatus === 'missing_sequence' || directionStatus === 'empty' || frameCount === 0;

  return (
    <div className="rounded-xl border border-slate-800 bg-[#111723] overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-[#0d121c] px-3.5 py-2.5">
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold text-white">{title}</div>
          {subtitle && (
            <div className="truncate text-xs text-slate-400 font-mono tabular-nums">{subtitle}</div>
          )}
        </div>
        <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums text-slate-400 whitespace-nowrap shrink-0">
          <span>Dir {directionId}</span>
          <span aria-hidden="true">·</span>
          <span>
            {visual.nativeResolutionMode ? '1:1 Native' : `${effectiveZoom}×`}
          </span>
        </div>
      </div>

      <div
        className={`relative flex items-center justify-center p-3 ${
          visual.backgroundMode === 'transparent' ? 'bg-transparent' : 'bg-[#090d16]'
        }`}
      >
        <canvas
          ref={canvasRef}
          width={viewportWidth}
          height={viewportHeight}
          className={`max-w-full rounded-lg border border-slate-800 ${
            visual.backgroundMode === 'transparent' ? 'bg-transparent' : ''
          }`}
          style={{ imageRendering: 'pixelated' }}
        />

        {missingDirection && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4">
            <div className="rounded-lg border border-amber-500/40 bg-[#0d121c]/90 px-3 py-2 text-center text-xs text-amber-200">
              {directionStatus === 'missing_sequence'
                ? `Direction "${directionId}" has no sequence in this revision.`
                : `Direction "${directionId}" has 0 frames.`}
            </div>
          </div>
        )}
      </div>

      {/* Playback Progress Bar */}
      <div className="h-1 w-full bg-slate-900">
        <div
          className="h-full bg-indigo-500 transition-[width] duration-75"
          style={{ width: `${Math.round((snapshot?.progressRatio ?? 0) * 100)}%` }}
        />
      </div>

      {/* Frame, Timing & Alignment Readout */}
      <div className="space-y-1.5 border-t border-slate-800 bg-[#0d121c] px-3.5 py-2.5 text-[11px] font-mono tabular-nums text-slate-400">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            Frame{' '}
            <span className="text-slate-100">
              {displayIndex}/{frameCount}
            </span>{' '}
            · FPS <span className="text-slate-100">{snapshot?.effectiveFps ?? '—'}</span> · Loop{' '}
            <span className="text-slate-100">
              {snapshot?.effectivePlaybackConfig.loopMode ?? '—'}
            </span>
          </div>
          <div>
            Dur{' '}
            <span className="text-slate-100">
              {snapshot?.activeFrameBaseDurationMs !== null &&
              snapshot?.activeFrameBaseDurationMs !== undefined
                ? `${snapshot.activeFrameBaseDurationMs}ms`
                : '—'}
              {snapshot?.activeFrameEffectiveDurationMs !== null &&
              snapshot?.activeFrameEffectiveDurationMs !== undefined &&
              snapshot.activeFrameEffectiveDurationMs !== snapshot.activeFrameBaseDurationMs
                ? ` (${snapshot.activeFrameEffectiveDurationMs}ms @${snapshot.schedule.speedScale}×)`
                : ''}
            </span>{' '}
            · Cycle{' '}
            <span className="text-slate-100">
              {snapshot
                ? `${Math.round(snapshot.sample.clampedElapsedMs)}ms/${snapshot.schedule.totalCycleDurationMs}ms`
                : '0ms/0ms'}
            </span>
          </div>
        </div>

        {!compact && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-1.5 text-[11px] text-slate-400">
            <div className="flex flex-wrap items-center gap-3">
              <span>
                Pivot:{' '}
                <span className={alignmentMeta.alignment?.pivot ? 'text-amber-300' : 'text-slate-500'}>
                  {alignmentMeta.alignment?.pivot
                    ? `(${alignmentMeta.alignment.pivot.x}, ${alignmentMeta.alignment.pivot.y})`
                    : 'Unset'}
                </span>
              </span>
              <span>
                Baseline:{' '}
                <span
                  className={
                    alignmentMeta.alignment?.groundContactY !== null &&
                    alignmentMeta.alignment?.groundContactY !== undefined
                      ? 'text-emerald-300'
                      : 'text-slate-500'
                  }
                >
                  {alignmentMeta.alignment?.groundContactY !== null &&
                  alignmentMeta.alignment?.groundContactY !== undefined
                    ? `y=${alignmentMeta.alignment.groundContactY}`
                    : 'Unset'}
                </span>
              </span>
              <span>
                Anchors:{' '}
                <span className={alignmentMeta.anchors.length > 0 ? 'text-fuchsia-300' : 'text-slate-500'}>
                  {alignmentMeta.anchors.length > 0
                    ? `${alignmentMeta.anchors.filter((a) => a.visible).length} visible`
                    : 'None'}
                </span>
              </span>
            </div>
            {renderPlan?.frameWidth !== null && renderPlan?.frameWidth !== undefined && (
              <span>
                Canvas {renderPlan.frameWidth}×{renderPlan.frameHeight}px
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
