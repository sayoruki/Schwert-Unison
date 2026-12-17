import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Compass,
  Eraser,
  Grid3x3,
  Hand,
  Layers,
  Minus,
  Plus,
  Scissors,
  SquareDashed,
} from 'lucide-react';
import { type ArtworkCategory } from '../../artwork-studio/index.ts';
import {
  type LayerProjectRecord,
  type StudioLayerRecord,
  composeLayerBuffers,
} from '../../layer-studio/index.ts';
import type { CanvasBackgroundMode, PixelBuffer, PixelRect } from '../../pixel-editor/index.ts';
import { normalizeRect } from '../../pixel-editor/index.ts';

export interface LayerCompositionCanvasProps {
  project: LayerProjectRecord;
  selectedLayer: StudioLayerRecord | null;
  buffersBySha: Record<string, PixelBuffer>;
  categories: ArtworkCategory[];
  busy: boolean;
  selectionRect: PixelRect | null;
  onSelectionChange: (rect: PixelRect | null) => void;
  onDirectionChange: (directionKey: string) => void;
  onAddDeclaredDirection: (directionKey: string) => void;
  onNudgeSelectedLayer: (dx: number, dy: number) => void;
  onExtractSelection: (input: {
    sourceLayerId: string;
    rect: PixelRect;
    newLayerName: string;
    logicalCategory: string;
    clearFromSourceLayer: boolean;
    createUnderlayReconstructionLayer: boolean;
  }) => Promise<boolean>;
  onMaskOperation: (
    layerId: string,
    rect: PixelRect,
    mode: 'keep_inside' | 'clear_inside',
  ) => Promise<void>;
  onOpenSaveCompositeModal: () => void;
}

const ZOOM_LEVELS = [1, 2, 4, 6, 8, 12, 16] as const;

function drawBackdrop(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  mode: CanvasBackgroundMode,
  zoom: number,
): void {
  if (mode === 'dark') {
    ctx.fillStyle = '#090d16';
    ctx.fillRect(0, 0, w, h);
    return;
  }
  if (mode === 'mid_gray') {
    ctx.fillStyle = '#475569';
    ctx.fillRect(0, 0, w, h);
    return;
  }
  if (mode === 'light') {
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(0, 0, w, h);
    return;
  }

  const cell = Math.max(6, Math.min(16, Math.round(zoom * 2)));
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#334155';
  for (let y = 0; y < h; y += cell) {
    for (let x = 0; x < w; x += cell) {
      if (((x / cell + y / cell) & 1) === 0) {
        ctx.fillRect(x, y, cell, cell);
      }
    }
  }
}

export function LayerCompositionCanvas({
  project,
  selectedLayer,
  buffersBySha,
  categories,
  busy,
  selectionRect,
  onSelectionChange,
  onDirectionChange,
  onAddDeclaredDirection,
  onNudgeSelectedLayer,
  onExtractSelection,
  onMaskOperation,
  onOpenSaveCompositeModal,
}: LayerCompositionCanvasProps) {
  const [zoom, setZoom] = useState<number>(() => {
    const m = Math.max(project.canvasDimensions.width, project.canvasDimensions.height);
    if (m <= 32) return 8;
    if (m <= 64) return 6;
    if (m <= 128) return 4;
    return 2;
  });
  const [backdrop, setBackdrop] = useState<CanvasBackgroundMode>('checkerboard');
  const [showGrid, setShowGrid] = useState(true);
  const [tool, setTool] = useState<'select' | 'pan'>('select');
  const [cursorCoord, setCursorCoord] = useState<{ x: number; y: number } | null>(null);
  const [panOffset, setPanOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [showAllLayersOrSolo, setShowAllLayersOrSolo] = useState<'composite' | 'solo'>('composite');
  const [newDirInput, setNewDirInput] = useState('');

  // Extraction form state
  const [extractName, setExtractName] = useState('');
  const [extractCategory, setExtractCategory] = useState('props_and_objects');
  const [clearFromSource, setClearFromSource] = useState(true);
  const [createReconstructionUnderlay, setCreateReconstructionUnderlay] = useState(true);

  const mainCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const nativeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragOriginRef = useRef<{ x: number; y: number } | null>(null);
  const panStartRef = useRef<{ clientX: number; clientY: number; origX: number; origY: number } | null>(
    null,
  );

  const cw = project.canvasDimensions.width;
  const ch = project.canvasDimensions.height;

  const composedBuffer = useMemo(() => {
    const entries = project.layers.map((layer) => {
      const visibleForView =
        showAllLayersOrSolo === 'solo'
          ? selectedLayer
            ? layer.layerId === selectedLayer.layerId
            : layer.visible
          : layer.visible;
      return {
        layer: { ...layer, visible: visibleForView },
        buffer: layer.workingBlobSha256 ? buffersBySha[layer.workingBlobSha256] ?? null : null,
      };
    });
    return composeLayerBuffers(cw, ch, entries, project.activeDirectionKey);
  }, [project.layers, project.activeDirectionKey, cw, ch, buffersBySha, showAllLayersOrSolo, selectedLayer]);

  useEffect(() => {
    const canvas = mainCanvasRef.current;
    if (!canvas) return;
    const displayW = cw * zoom;
    const displayH = ch * zoom;
    if (canvas.width !== displayW || canvas.height !== displayH) {
      canvas.width = displayW;
      canvas.height = displayH;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    drawBackdrop(ctx, displayW, displayH, backdrop, zoom);

    const offscreen = document.createElement('canvas');
    offscreen.width = cw;
    offscreen.height = ch;
    const offCtx = offscreen.getContext('2d');
    if (offCtx) {
      const imgData = offCtx.createImageData(cw, ch);
      imgData.data.set(composedBuffer.data);
      offCtx.putImageData(imgData, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(offscreen, 0, 0, displayW, displayH);
    }

    if (showGrid && zoom >= 4) {
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 0; x <= cw; x += 1) {
        const px = x * zoom + 0.5;
        ctx.moveTo(px, 0);
        ctx.lineTo(px, displayH);
      }
      for (let y = 0; y <= ch; y += 1) {
        const py = y * zoom + 0.5;
        ctx.moveTo(0, py);
        ctx.lineTo(displayW, py);
      }
      ctx.stroke();
    }

    // Selected layer bounds guide
    if (selectedLayer) {
      ctx.save();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.7)';
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.5;
      ctx.strokeRect(
        selectedLayer.position.x * zoom + 0.5,
        selectedLayer.position.y * zoom + 0.5,
        selectedLayer.pixelDimensions.width * zoom,
        selectedLayer.pixelDimensions.height * zoom,
      );
      ctx.restore();
    }

    // Active rectangular selection guide
    if (selectionRect) {
      ctx.save();
      ctx.fillStyle = 'rgba(99, 102, 241, 0.16)';
      ctx.fillRect(
        selectionRect.x * zoom,
        selectionRect.y * zoom,
        selectionRect.width * zoom,
        selectionRect.height * zoom,
      );
      ctx.strokeStyle = '#a5b4fc';
      ctx.lineWidth = 2;
      ctx.strokeRect(
        selectionRect.x * zoom + 1,
        selectionRect.y * zoom + 1,
        Math.max(1, selectionRect.width * zoom - 2),
        Math.max(1, selectionRect.height * zoom - 2),
      );
      ctx.restore();
    }
  }, [composedBuffer, cw, ch, zoom, backdrop, showGrid, selectedLayer, selectionRect]);

  useEffect(() => {
    const canvas = nativeCanvasRef.current;
    if (!canvas) return;
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, cw, ch);
    const imgData = ctx.createImageData(cw, ch);
    imgData.data.set(composedBuffer.data);
    ctx.putImageData(imgData, 0, 0);
  }, [composedBuffer, cw, ch]);

  const toCanvasPixel = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const canvas = mainCanvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = Math.max(0, Math.min(cw - 1, Math.floor(((clientX - rect.left) / rect.width) * cw)));
    const y = Math.max(0, Math.min(ch - 1, Math.floor(((clientY - rect.top) / rect.height) * ch)));
    return { x, y };
  };

  // Convert canvas-space selectionRect into selectedLayer-local rectangle for extraction/masking
  const localSelectionRect: PixelRect | null = useMemo(() => {
    if (!selectionRect || !selectedLayer) return null;
    const lx0 = selectionRect.x - selectedLayer.position.x;
    const ly0 = selectionRect.y - selectedLayer.position.y;
    const lx1 = lx0 + selectionRect.width - 1;
    const ly1 = ly0 + selectionRect.height - 1;
    return normalizeRect(
      lx0,
      ly0,
      lx1,
      ly1,
      selectedLayer.pixelDimensions.width,
      selectedLayer.pixelDimensions.height,
    );
  }, [selectionRect, selectedLayer]);

  const handleExtractClick = async () => {
    if (!selectedLayer || !localSelectionRect) return;
    const trimmed = extractName.trim();
    if (!trimmed) return;
    const ok = await onExtractSelection({
      sourceLayerId: selectedLayer.layerId,
      rect: localSelectionRect,
      newLayerName: trimmed,
      logicalCategory: extractCategory,
      clearFromSourceLayer: clearFromSource,
      createUnderlayReconstructionLayer: createReconstructionUnderlay,
    });
    if (ok) {
      setExtractName('');
    }
  };

  return (
    <section className="rounded-xl border border-slate-800 bg-[#111723] overflow-hidden">
      {/* Top Viewport Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-[#0d121c] px-4 py-3 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setTool('select')}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 font-medium ${
              tool === 'select'
                ? 'bg-indigo-600 text-white'
                : 'border border-slate-700 bg-slate-900 text-slate-300 hover:text-white'
            }`}
          >
            <SquareDashed className="h-3.5 w-3.5" />
            <span>Select Region</span>
          </button>
          <button
            type="button"
            onClick={() => setTool('pan')}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 font-medium ${
              tool === 'pan'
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
              aria-label="Zoom out"
              onClick={() =>
                setZoom((z) => {
                  const idx = ZOOM_LEVELS.findIndex((lvl) => lvl >= z);
                  return ZOOM_LEVELS[Math.max(0, (idx === -1 ? 0 : idx) - 1)];
                })
              }
              className="p-1 text-slate-300 hover:text-white"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <span className="px-2 font-mono tabular-nums text-white">{zoom}×</span>
            <button
              type="button"
              aria-label="Zoom in"
              onClick={() =>
                setZoom((z) => {
                  const idx = ZOOM_LEVELS.findIndex((lvl) => lvl > z);
                  return idx === -1 ? ZOOM_LEVELS[ZOOM_LEVELS.length - 1] : ZOOM_LEVELS[idx];
                })
              }
              className="p-1 text-slate-300 hover:text-white"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setShowGrid((g) => !g)}
            className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 font-medium ${
              showGrid
                ? 'border-indigo-500/60 bg-indigo-950/40 text-indigo-200'
                : 'border-slate-700 bg-slate-900 text-slate-300'
            }`}
          >
            <Grid3x3 className="h-3.5 w-3.5" />
            <span>Grid</span>
          </button>

          <select
            aria-label="Canvas transparency backdrop"
            value={backdrop}
            onChange={(e) => setBackdrop(e.target.value as CanvasBackgroundMode)}
            className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-100"
          >
            <option value="checkerboard">Checkerboard</option>
            <option value="dark">Dark</option>
            <option value="mid_gray">Mid Gray</option>
            <option value="light">Light</option>
          </select>

          <button
            type="button"
            onClick={() =>
              setShowAllLayersOrSolo((m) => (m === 'composite' ? 'solo' : 'composite'))
            }
            className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 font-medium ${
              showAllLayersOrSolo === 'solo'
                ? 'border-amber-500/60 bg-amber-950/40 text-amber-200'
                : 'border-slate-700 bg-slate-900 text-slate-300'
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            <span>{showAllLayersOrSolo === 'solo' ? 'Solo Active Layer' : 'Full Composite'}</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={busy || project.layers.length === 0}
            onClick={onOpenSaveCompositeModal}
            className="rounded-lg bg-indigo-600 px-3 py-1.5 font-medium text-white hover:bg-indigo-500 disabled:opacity-50 whitespace-nowrap"
          >
            Save Composite Artwork
          </button>
        </div>
      </div>

      {/* Direction Selector & Nudge Row */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-[#0f1522] px-4 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 text-slate-400">
            <Compass className="h-3.5 w-3.5 text-indigo-400" />
            <span>Direction view:</span>
          </span>
          <select
            aria-label="Active viewing direction"
            value={project.activeDirectionKey}
            onChange={(e) => onDirectionChange(e.target.value)}
            className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
          >
            {project.declaredDirections.map((dir) => (
              <option key={dir} value={dir}>
                {dir}
              </option>
            ))}
          </select>
          <div className="flex items-center gap-1">
            <input
              type="text"
              value={newDirInput}
              onChange={(e) => setNewDirInput(e.target.value)}
              placeholder="Add dir (S, N, E...)"
              className="w-28 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-white placeholder:text-slate-500"
            />
            <button
              type="button"
              onClick={() => {
                const cleaned = newDirInput.trim().toUpperCase();
                if (!cleaned) return;
                onAddDeclaredDirection(cleaned);
                setNewDirInput('');
              }}
              className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200 hover:bg-slate-800"
            >
              Add Dir
            </button>
          </div>
        </div>

        {selectedLayer && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-slate-400">
              Nudge "{selectedLayer.name}" (@{selectedLayer.position.x},{selectedLayer.position.y}):
            </span>
            <button
              type="button"
              onClick={() => onNudgeSelectedLayer(-1, 0)}
              className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-slate-200 hover:bg-slate-800"
            >
              X-1
            </button>
            <button
              type="button"
              onClick={() => onNudgeSelectedLayer(1, 0)}
              className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-slate-200 hover:bg-slate-800"
            >
              X+1
            </button>
            <button
              type="button"
              onClick={() => onNudgeSelectedLayer(0, -1)}
              className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-slate-200 hover:bg-slate-800"
            >
              Y-1
            </button>
            <button
              type="button"
              onClick={() => onNudgeSelectedLayer(0, 1)}
              className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-slate-200 hover:bg-slate-800"
            >
              Y+1
            </button>
          </div>
        )}
      </div>

      {/* Main Interactive Composition Surface + 1:1 Native Corner Inset */}
      <div className="relative flex min-h-[380px] max-h-[540px] items-center justify-center overflow-auto bg-[#090d16] p-6">
        <div
          style={{
            transform: `translate(${panOffset.x}px, ${panOffset.y}px)`,
          }}
          className="relative inline-block shadow-2xl"
        >
          <canvas
            ref={mainCanvasRef}
            onMouseDown={(e) => {
              if (tool === 'pan') {
                panStartRef.current = {
                  clientX: e.clientX,
                  clientY: e.clientY,
                  origX: panOffset.x,
                  origY: panOffset.y,
                };
                return;
              }
              const pt = toCanvasPixel(e.clientX, e.clientY);
              if (!pt) return;
              dragOriginRef.current = pt;
              onSelectionChange({ x: pt.x, y: pt.y, width: 1, height: 1 });
            }}
            onMouseMove={(e) => {
              if (panStartRef.current) {
                setPanOffset({
                  x: panStartRef.current.origX + (e.clientX - panStartRef.current.clientX),
                  y: panStartRef.current.origY + (e.clientY - panStartRef.current.clientY),
                });
                return;
              }
              const pt = toCanvasPixel(e.clientX, e.clientY);
              setCursorCoord(pt);
              if (dragOriginRef.current && pt) {
                const norm = normalizeRect(
                  dragOriginRef.current.x,
                  dragOriginRef.current.y,
                  pt.x,
                  pt.y,
                  cw,
                  ch,
                );
                onSelectionChange(norm);
              }
            }}
            onMouseUp={() => {
              dragOriginRef.current = null;
              panStartRef.current = null;
            }}
            onMouseLeave={() => {
              dragOriginRef.current = null;
              panStartRef.current = null;
              setCursorCoord(null);
            }}
            style={{
              cursor: tool === 'pan' ? 'grab' : 'crosshair',
              imageRendering: 'pixelated',
            }}
            className="block border border-slate-700"
          />
        </div>

        {/* 1:1 Native Resolution Preview */}
        <div className="absolute right-3 bottom-3 rounded-lg border border-slate-700 bg-[#0d121c]/95 p-2 text-[11px] text-slate-300 space-y-1">
          <div className="flex items-center justify-between gap-3">
            <span>1:1 Native</span>
            <span className="font-mono tabular-nums text-slate-400">
              {cw}×{ch}
            </span>
          </div>
          <div className="flex items-center justify-center rounded border border-slate-800 bg-slate-900 p-1.5 max-w-[128px] max-h-[128px] overflow-auto">
            <canvas
              ref={nativeCanvasRef}
              style={{ imageRendering: 'pixelated', width: `${cw}px`, height: `${ch}px` }}
            />
          </div>
        </div>
      </div>

      {/* Coordinates & Selection Extraction / Manual Separation Bar */}
      <div className="border-t border-slate-800 bg-[#0d121c] p-4 space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 text-slate-300">
          <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums">
            <span>
              Canvas: {cw}×{ch} px
            </span>
            <span>Cursor: {cursorCoord ? `${cursorCoord.x}, ${cursorCoord.y}` : '--'}</span>
            <span>
              Selection:{' '}
              {selectionRect
                ? `${selectionRect.x},${selectionRect.y} (${selectionRect.width}×${selectionRect.height})`
                : 'None (drag on canvas)'}
            </span>
            {selectedLayer && localSelectionRect && (
              <span className="text-indigo-300">
                Layer-local: {localSelectionRect.x},{localSelectionRect.y} (
                {localSelectionRect.width}×{localSelectionRect.height})
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {panOffset.x !== 0 || panOffset.y !== 0 ? (
              <button
                type="button"
                onClick={() => setPanOffset({ x: 0, y: 0 })}
                className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 hover:text-white"
              >
                Reset Pan
              </button>
            ) : null}
            {selectionRect && (
              <button
                type="button"
                onClick={() => onSelectionChange(null)}
                className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 hover:text-white"
              >
                Clear Selection
              </button>
            )}
          </div>
        </div>

        {/* Region Extraction & Separation Controls */}
        <div className="rounded-lg border border-slate-800 bg-[#111723] p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-white">
              Extract Selected Region / Manual Layer Separation
            </span>
            <span className="text-[11px] text-slate-400">
              Source artwork in the Library stays immutable; working separation records provenance.
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              type="text"
              value={extractName}
              onChange={(e) => setExtractName(e.target.value)}
              placeholder="New layer name (e.g. Shield, Cloak, Door)"
              className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
            />
            <select
              aria-label="Extracted layer logical category"
              value={extractCategory}
              onChange={(e) => setExtractCategory(e.target.value)}
              className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-100"
            >
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.label}
                </option>
              ))}
            </select>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy || !selectedLayer || !localSelectionRect || !extractName.trim()}
                onClick={() => void handleExtractClick()}
                className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1.5 font-medium text-white hover:bg-indigo-500 disabled:opacity-45 whitespace-nowrap"
              >
                <Scissors className="h-3.5 w-3.5" />
                <span>Extract to New Layer</span>
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-0.5">
            <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-300">
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={clearFromSource}
                  onChange={(e) => setClearFromSource(e.target.checked)}
                />
                <span>Clear extracted pixels from working source layer</span>
              </label>
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={createReconstructionUnderlay}
                  onChange={(e) => setCreateReconstructionUnderlay(e.target.checked)}
                />
                <span>Create occluded underlay reconstruction layer</span>
              </label>
            </div>

            {selectedLayer && localSelectionRect && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void onMaskOperation(selectedLayer.layerId, localSelectionRect, 'keep_inside')
                  }
                  className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-800 whitespace-nowrap"
                >
                  Isolate Inside Selection
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void onMaskOperation(selectedLayer.layerId, localSelectionRect, 'clear_inside')
                  }
                  className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-800 whitespace-nowrap"
                >
                  <Eraser className="h-3 w-3" />
                  <span>Erase Selection on Working Layer</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
