import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Crosshair,
  Grid3x3,
  Hand,
  Maximize2,
  Minus,
  MousePointer,
  Plus,
  RotateCcw,
} from 'lucide-react';
import {
  type DirectionalPreviewRenderPlan,
  type DirectionalPreviewViewState,
  type DirectionalSpriteSet,
  PREVIEW_ZOOM_LEVELS,
  computePreviewRenderPlan,
  renderDirectionalPreviewToCanvas2d,
  sortSchemeDirections,
} from '../../directional-sprite/index.ts';
import type { CanvasBackgroundMode, PixelBuffer } from '../../pixel-editor/index.ts';

export interface DirectionalPreviewCanvasProps {
  spriteSet: DirectionalSpriteSet;
  activeDirectionId: string;
  buffersBySha: Record<string, PixelBuffer | undefined>;
  onSelectDirection: (directionId: string) => void;
}

const VIEWPORT_WIDTH = 560;
const VIEWPORT_HEIGHT = 360;

export function DirectionalPreviewCanvas({
  spriteSet,
  activeDirectionId,
  buffersBySha,
  onSelectDirection,
}: DirectionalPreviewCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const panDragRef = useRef<{
    clientX: number;
    clientY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const [interactionTool, setInteractionTool] = useState<'inspect' | 'pan'>('inspect');
  const [view, setView] = useState<DirectionalPreviewViewState>(() => ({
    directionId: activeDirectionId,
    zoom: 4,
    panX: 0,
    panY: 0,
    backgroundMode: 'checkerboard',
    showPixelGrid: true,
    showPivotOverlay: true,
    showBaselineOverlay: true,
    showAnchorsOverlay: true,
    showAlignmentGuide: true,
    nativeResolutionMode: false,
  }));

  useEffect(() => {
    setView((prev) => ({ ...prev, directionId: activeDirectionId }));
  }, [activeDirectionId]);

  const orderedSlots = useMemo(
    () => sortSchemeDirections(spriteSet.directionScheme.directions),
    [spriteSet.directionScheme.directions],
  );

  const renderPlan: DirectionalPreviewRenderPlan = useMemo(
    () =>
      computePreviewRenderPlan(spriteSet, view, {
        width: VIEWPORT_WIDTH,
        height: VIEWPORT_HEIGHT,
      }),
    [spriteSet, view],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (canvas.width !== VIEWPORT_WIDTH || canvas.height !== VIEWPORT_HEIGHT) {
      canvas.width = VIEWPORT_WIDTH;
      canvas.height = VIEWPORT_HEIGHT;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    renderDirectionalPreviewToCanvas2d({
      ctx,
      spriteSet,
      view,
      buffersBySha,
      viewport: { width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT },
    });
  }, [spriteSet, view, buffersBySha]);

  return (
    <section className="rounded-xl border border-slate-800 bg-[#111723] overflow-hidden">
      {/* Preview Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-[#0d121c] px-4 py-3 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setInteractionTool('inspect')}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 font-medium ${
              interactionTool === 'inspect'
                ? 'bg-indigo-600 text-white'
                : 'border border-slate-700 bg-slate-900 text-slate-300 hover:text-white'
            }`}
          >
            <MousePointer className="h-3.5 w-3.5" />
            <span>Inspect</span>
          </button>
          <button
            type="button"
            onClick={() => setInteractionTool('pan')}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 font-medium ${
              interactionTool === 'pan'
                ? 'bg-indigo-600 text-white'
                : 'border border-slate-700 bg-slate-900 text-slate-300 hover:text-white'
            }`}
          >
            <Hand className="h-3.5 w-3.5" />
            <span>Pan</span>
          </button>

          <div className="flex items-center rounded-lg border border-slate-700 bg-slate-900 p-0.5">
            <button
              type="button"
              aria-label="Preview zoom out"
              onClick={() =>
                setView((v) => {
                  const cur = v.nativeResolutionMode ? 1 : v.zoom;
                  const idx = PREVIEW_ZOOM_LEVELS.findIndex((lvl) => lvl >= cur);
                  const nextZoom = PREVIEW_ZOOM_LEVELS[Math.max(0, (idx === -1 ? 0 : idx) - 1)];
                  return { ...v, nativeResolutionMode: false, zoom: nextZoom };
                })
              }
              className="p-1 text-slate-300 hover:text-white"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <span className="px-2 font-mono tabular-nums text-white">
              {renderPlan.effectiveZoom}×
            </span>
            <button
              type="button"
              aria-label="Preview zoom in"
              onClick={() =>
                setView((v) => {
                  const cur = v.nativeResolutionMode ? 1 : v.zoom;
                  const idx = PREVIEW_ZOOM_LEVELS.findIndex((lvl) => lvl > cur);
                  const nextZoom =
                    idx === -1
                      ? PREVIEW_ZOOM_LEVELS[PREVIEW_ZOOM_LEVELS.length - 1]
                      : PREVIEW_ZOOM_LEVELS[idx];
                  return { ...v, nativeResolutionMode: false, zoom: nextZoom };
                })
              }
              className="p-1 text-slate-300 hover:text-white"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() =>
              setView((v) => ({ ...v, nativeResolutionMode: !v.nativeResolutionMode }))
            }
            className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 font-medium ${
              view.nativeResolutionMode
                ? 'border-indigo-500/60 bg-indigo-950/40 text-indigo-200'
                : 'border-slate-700 bg-slate-900 text-slate-300'
            }`}
          >
            <Maximize2 className="h-3.5 w-3.5" />
            <span>1:1 Native</span>
          </button>

          <button
            type="button"
            onClick={() => setView((v) => ({ ...v, showPixelGrid: !v.showPixelGrid }))}
            className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 font-medium ${
              view.showPixelGrid
                ? 'border-indigo-500/60 bg-indigo-950/40 text-indigo-200'
                : 'border-slate-700 bg-slate-900 text-slate-300'
            }`}
          >
            <Grid3x3 className="h-3.5 w-3.5" />
            <span>Grid</span>
          </button>

          <select
            aria-label="Preview transparency background"
            value={view.backgroundMode}
            onChange={(e) =>
              setView((v) => ({ ...v, backgroundMode: e.target.value as CanvasBackgroundMode }))
            }
            className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-100"
          >
            <option value="checkerboard">Checkerboard</option>
            <option value="dark">Dark</option>
            <option value="mid_gray">Mid Gray</option>
            <option value="light">Light</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setView((v) => ({ ...v, showPivotOverlay: !v.showPivotOverlay }))}
            className={`rounded-md border px-2 py-1 font-medium ${
              view.showPivotOverlay
                ? 'border-amber-500/60 bg-amber-950/30 text-amber-200'
                : 'border-slate-700 bg-slate-900 text-slate-400'
            }`}
          >
            Pivot
          </button>
          <button
            type="button"
            onClick={() => setView((v) => ({ ...v, showBaselineOverlay: !v.showBaselineOverlay }))}
            className={`rounded-md border px-2 py-1 font-medium ${
              view.showBaselineOverlay
                ? 'border-emerald-500/60 bg-emerald-950/30 text-emerald-200'
                : 'border-slate-700 bg-slate-900 text-slate-400'
            }`}
          >
            Baseline
          </button>
          <button
            type="button"
            onClick={() => setView((v) => ({ ...v, showAnchorsOverlay: !v.showAnchorsOverlay }))}
            className={`rounded-md border px-2 py-1 font-medium ${
              view.showAnchorsOverlay
                ? 'border-fuchsia-500/60 bg-fuchsia-950/30 text-fuchsia-200'
                : 'border-slate-700 bg-slate-900 text-slate-400'
            }`}
          >
            Anchors
          </button>
          {(view.panX !== 0 || view.panY !== 0) && (
            <button
              type="button"
              onClick={() => setView((v) => ({ ...v, panX: 0, panY: 0 }))}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-slate-300 hover:text-white"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Reset Pan</span>
            </button>
          )}
        </div>
      </div>

      {/* Direction Selector Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-[#0f1522] px-4 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Preview directions">
          {orderedSlots.map((slot) => {
            const entry = spriteSet.directions[slot.directionId];
            const hasRef = Boolean(entry?.artworkRef);
            const isMirrored = Boolean(entry?.mirrorConfig.isMirrored && entry.mirrorConfig.sourceDirectionId);
            const active = slot.directionId === activeDirectionId;
            return (
              <button
                key={slot.directionId}
                type="button"
                onClick={() => onSelectDirection(slot.directionId)}
                className={`rounded-md border px-2.5 py-1 font-mono transition-colors ${
                  active
                    ? 'border-indigo-400 bg-indigo-600 text-white'
                    : hasRef || isMirrored
                      ? 'border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800'
                      : 'border-slate-800 bg-slate-950 text-slate-500 hover:text-slate-300'
                }`}
              >
                {slot.directionId}
                {isMirrored ? '*' : ''}
              </button>
            );
          })}
        </div>

        <span className="font-mono text-[11px] text-slate-400">
          {renderPlan.isMirrored
            ? `Mirrored (${renderPlan.mirrorAxis}) from ${renderPlan.mirrorSourceDirectionId}`
            : renderPlan.sourceArtworkRef
              ? `${renderPlan.sourceArtworkRef.assetSlug ?? renderPlan.sourceArtworkRef.assetId} · v${renderPlan.sourceArtworkRef.versionSemver ?? '?'}`
              : 'No artwork assigned to this direction'}
        </span>
      </div>

      {/* Canvas 2D Surface */}
      <div className="flex items-center justify-center bg-[#090d16] p-4 overflow-auto">
        <canvas
          ref={canvasRef}
          aria-label="Directional Sprite Preview Canvas"
          onMouseDown={(e) => {
            if (interactionTool === 'pan' || e.button === 1) {
              panDragRef.current = {
                clientX: e.clientX,
                clientY: e.clientY,
                origX: view.panX,
                origY: view.panY,
              };
            }
          }}
          onMouseMove={(e) => {
            if (!panDragRef.current) return;
            const dx = e.clientX - panDragRef.current.clientX;
            const dy = e.clientY - panDragRef.current.clientY;
            setView((v) => ({
              ...v,
              panX: panDragRef.current!.origX + dx,
              panY: panDragRef.current!.origY + dy,
            }));
          }}
          onMouseUp={() => {
            panDragRef.current = null;
          }}
          onMouseLeave={() => {
            panDragRef.current = null;
          }}
          style={{
            cursor: interactionTool === 'pan' ? 'grab' : 'default',
            imageRendering: 'pixelated',
          }}
          className="rounded border border-slate-700 shadow-xl max-w-full"
        />
      </div>

      {/* Coordinate & Alignment Inspection Bar */}
      <div className="border-t border-slate-800 bg-[#0d121c] px-4 py-2.5 text-[11px] font-mono tabular-nums text-slate-300 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center gap-1">
            <Crosshair className="h-3 w-3 text-amber-400" />
            <span>
              Pivot:{' '}
              {renderPlan.alignment.pivot
                ? `${renderPlan.alignment.pivot.x}, ${renderPlan.alignment.pivot.y} (${renderPlan.alignment.pivotSource})`
                : 'Unset (not inferred)'}
            </span>
          </span>
          <span>
            Baseline Y:{' '}
            {renderPlan.alignment.groundContactY !== null
              ? `${renderPlan.alignment.groundContactY} (${renderPlan.alignment.baselineSource})`
              : 'Unset (not inferred)'}
          </span>
          <span>
            Dir Offset: {renderPlan.alignment.alignmentDelta.dx}, {renderPlan.alignment.alignmentDelta.dy}
          </span>
        </div>
        <div className="text-slate-400">
          Frame:{' '}
          {renderPlan.frameDimensions
            ? `${renderPlan.frameDimensions.width}×${renderPlan.frameDimensions.height} px`
            : 'Unassigned'}
          {' · '}Anchors: {renderPlan.anchors.length}
        </div>
      </div>
    </section>
  );
}
