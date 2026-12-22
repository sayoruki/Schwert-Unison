import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Brush,
  Check,
  Eraser,
  FlipHorizontal,
  Grid3x3,
  Hand,
  Maximize2,
  Minus,
  PaintBucket,
  Pipette,
  Plus,
  Redo2,
  RotateCcw,
  Save,
  Slash,
  Square,
  SquareDashed,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import type { AlphaProfile } from '../contracts/common.ts';
import {
  applyEraserStroke,
  applyPencilStroke,
  clearSelectionPixels,
  clonePixelBuffer,
  createPixelBuffer,
  createPixelHistory,
  drawLineOnBuffer,
  drawRectangleOnBuffer,
  encodePixelBufferToPngBytes,
  floodFillOnBuffer,
  getBrushOffsets,
  getPixel,
  hexToRgb,
  inspectPixelBufferAlpha,
  isBufferDirty,
  isInsideBuffer,
  markHistorySaved,
  normalizeRect,
  pushHistorySnapshot,
  redoPixelHistory,
  rgbaToHex,
  undoPixelHistory,
} from '../pixel-editor/index.ts';
import type {
  CanvasBackgroundMode,
  PixelBuffer,
  PixelEditorAssetContext,
  PixelEditorSavePayload,
  PixelHistoryState,
  PixelPoint,
  PixelRect,
  PixelToolId,
  RgbaColor,
} from '../pixel-editor/index.ts';

export interface PixelEditorProps {
  initialWidth: number;
  initialHeight: number;
  initialPixels?: Uint8ClampedArray;
  sourceAlphaProfile: AlphaProfile;
  assetContext: PixelEditorAssetContext;
  isSaving?: boolean;
  saveError?: string | null;
  onDirtyChange?: (dirty: boolean) => void;
  onSave: (payload: PixelEditorSavePayload) => Promise<boolean> | boolean | void;
  onCancel: () => void;
}

const ZOOM_LEVELS = [1, 2, 4, 6, 8, 12, 16, 24, 32] as const;

const SWATCH_COLORS: readonly string[] = [
  '#0f172a',
  '#ffffff',
  '#94a3b8',
  '#ef4444',
  '#f59e0b',
  '#22c55e',
  '#38bdf8',
  '#6366f1',
  '#ec4899',
  '#a16207',
];

export function computeDefaultZoom(width: number, height: number): number {
  const maxDim = Math.max(width, height);
  if (maxDim <= 16) return 16;
  if (maxDim <= 32) return 12;
  if (maxDim <= 64) return 8;
  if (maxDim <= 128) return 4;
  if (maxDim <= 256) return 2;
  return 1;
}

export function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(1, Math.min(32, Math.round(value)));
}

export function computeViewportSizeUpdate(
  prev: { width: number; height: number },
  rawWidth: number,
  rawHeight: number,
): { width: number; height: number } {
  const nextWidth = Math.floor(rawWidth);
  const nextHeight = Math.floor(rawHeight);
  if (!Number.isFinite(nextWidth) || !Number.isFinite(nextHeight) || nextWidth <= 0 || nextHeight <= 0) {
    return prev;
  }
  if (prev.width === nextWidth && prev.height === nextHeight) {
    return prev;
  }
  return { width: nextWidth, height: nextHeight };
}

export function computeCanvasViewportMetrics(
  bufferWidth: number,
  bufferHeight: number,
  zoom: number,
  viewportWidth: number,
  viewportHeight: number,
  panX: number,
  panY: number,
): { originX: number; originY: number; drawW: number; drawH: number } {
  const safeZoom = clampZoom(zoom);
  const drawW = bufferWidth * safeZoom;
  const drawH = bufferHeight * safeZoom;
  const originX = Math.floor((viewportWidth - drawW) / 2 + panX);
  const originY = Math.floor((viewportHeight - drawH) / 2 + panY);
  return { originX, originY, drawW, drawH };
}

export function mapClientPointToPixel(params: {
  clientX: number;
  clientY: number;
  rectLeft: number;
  rectTop: number;
  rectWidth: number;
  rectHeight: number;
  backingWidth: number;
  backingHeight: number;
  originX: number;
  originY: number;
  zoom: number;
}): PixelPoint | null {
  const {
    clientX,
    clientY,
    rectLeft,
    rectTop,
    rectWidth,
    rectHeight,
    backingWidth,
    backingHeight,
    originX,
    originY,
    zoom,
  } = params;
  if (rectWidth <= 0 || rectHeight <= 0 || backingWidth <= 0 || backingHeight <= 0 || zoom <= 0) {
    return null;
  }
  const scaleX = backingWidth / rectWidth;
  const scaleY = backingHeight / rectHeight;
  const canvasX = (clientX - rectLeft) * scaleX;
  const canvasY = (clientY - rectTop) * scaleY;
  return {
    x: Math.floor((canvasX - originX) / zoom),
    y: Math.floor((canvasY - originY) / zoom),
  };
}

function drawCanvasBackdrop(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  mode: CanvasBackgroundMode,
  zoom: number,
): void {
  if (mode === 'dark') {
    ctx.fillStyle = '#090d16';
    ctx.fillRect(x, y, width, height);
    return;
  }
  if (mode === 'mid_gray') {
    ctx.fillStyle = '#475569';
    ctx.fillRect(x, y, width, height);
    return;
  }
  if (mode === 'light') {
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(x, y, width, height);
    return;
  }

  // Checkerboard backdrop for transparent pixel inspection
  const cellSize = Math.max(6, Math.min(16, zoom >= 8 ? zoom : 8));
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, width, height);
  ctx.clip();
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(x, y, width, height);
  ctx.fillStyle = '#334155';
  const cols = Math.ceil(width / cellSize);
  const rows = Math.ceil(height / cellSize);
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      if ((row + col) % 2 === 1) {
        ctx.fillRect(x + col * cellSize, y + row * cellSize, cellSize, cellSize);
      }
    }
  }
  ctx.restore();
}

export function PixelEditor({
  initialWidth,
  initialHeight,
  initialPixels,
  sourceAlphaProfile,
  assetContext,
  isSaving = false,
  saveError = null,
  onDirtyChange,
  onSave,
  onCancel,
}: PixelEditorProps) {
  const initialBuffer = useMemo(
    () => createPixelBuffer(initialWidth, initialHeight, initialPixels),
    [initialWidth, initialHeight, initialPixels],
  );

  const [buffer, setBuffer] = useState<PixelBuffer>(initialBuffer);
  const [history, setHistory] = useState<PixelHistoryState>(() => createPixelHistory(initialBuffer, 64));

  const [activeTool, setActiveTool] = useState<PixelToolId>('pencil');
  const [panModeActive, setPanModeActive] = useState(false);
  const [spacePressed, setSpacePressed] = useState(false);

  const [brushSize, setBrushSize] = useState<number>(1);
  const [rectFilled, setRectFilled] = useState<boolean>(false);
  const [fillTolerance, setFillTolerance] = useState<number>(0);
  const [preserveBinaryAlpha, setPreserveBinaryAlpha] = useState<boolean>(
    sourceAlphaProfile === 'binary_pixel_art',
  );

  const [color, setColor] = useState<RgbaColor>({ r: 99, g: 102, b: 241, a: 255 });
  const [hexInput, setHexInput] = useState<string>('#6366f1');

  const [zoom, setZoom] = useState<number>(() => computeDefaultZoom(initialWidth, initialHeight));
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [showGrid, setShowGrid] = useState<boolean>(true);
  const [backdropMode, setBackdropMode] = useState<CanvasBackgroundMode>('checkerboard');

  const [selection, setSelection] = useState<PixelRect | null>(null);
  const [hoverPixel, setHoverPixel] = useState<PixelPoint | null>(null);
  const [editNotes, setEditNotes] = useState<string>('');
  const [localError, setLocalError] = useState<string | null>(null);

  // Active gesture state for live preview before committing to history
  const [dragPoints, setDragPoints] = useState<PixelPoint[]>([]);
  const [shapeStart, setShapeStart] = useState<PixelPoint | null>(null);
  const [shapeEnd, setShapeEnd] = useState<PixelPoint | null>(null);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const mainCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const nativePreviewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const offscreenCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const gestureModeRef = useRef<'none' | 'draw' | 'pan'>('none');
  const panOriginRef = useRef<{ clientX: number; clientY: number; startX: number; startY: number } | null>(
    null,
  );
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({
    width: 720,
    height: 520,
  });

  // Sync only if caller provides genuinely different initial pixel buffer dimensions/bytes
  useEffect(() => {
    const fresh = createPixelBuffer(initialWidth, initialHeight, initialPixels);
    setBuffer(fresh);
    setHistory(createPixelHistory(fresh, 64));
    setSelection(null);
    setDragPoints([]);
    setShapeStart(null);
    setShapeEnd(null);
    setZoom(computeDefaultZoom(initialWidth, initialHeight));
    setPan({ x: 0, y: 0 });
    setLocalError(null);
    setEditNotes('');
  }, [initialWidth, initialHeight, initialPixels]);

  useEffect(() => {
    setPreserveBinaryAlpha(sourceAlphaProfile === 'binary_pixel_art');
  }, [sourceAlphaProfile]);

  const alphaSummary = useMemo(
    () => inspectPixelBufferAlpha(buffer, sourceAlphaProfile),
    [buffer, sourceAlphaProfile],
  );
  const dirty = useMemo(() => isBufferDirty(history, buffer), [history, buffer]);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const strokeOptions = useMemo(
    () => ({
      sourceAlphaProfile,
      preserveBinaryAlpha,
      selection,
    }),
    [sourceAlphaProfile, preserveBinaryAlpha, selection],
  );

  // Compute live preview buffer during drag operations without mutating committed buffer
  const displayBuffer = useMemo(() => {
    if (dragPoints.length === 0 && !shapeStart) {
      return buffer;
    }
    if (activeTool === 'pencil' && dragPoints.length > 0) {
      return applyPencilStroke(buffer, dragPoints, color, brushSize, strokeOptions);
    }
    if (activeTool === 'eraser' && dragPoints.length > 0) {
      return applyEraserStroke(buffer, dragPoints, brushSize, { selection });
    }
    if (activeTool === 'line' && shapeStart && shapeEnd) {
      return drawLineOnBuffer(
        buffer,
        shapeStart.x,
        shapeStart.y,
        shapeEnd.x,
        shapeEnd.y,
        color,
        brushSize,
        strokeOptions,
      );
    }
    if (activeTool === 'rect' && shapeStart && shapeEnd) {
      return drawRectangleOnBuffer(
        buffer,
        shapeStart.x,
        shapeStart.y,
        shapeEnd.x,
        shapeEnd.y,
        color,
        brushSize,
        rectFilled,
        strokeOptions,
      );
    }
    return buffer;
  }, [
    buffer,
    activeTool,
    dragPoints,
    shapeStart,
    shapeEnd,
    color,
    brushSize,
    rectFilled,
    strokeOptions,
    selection,
  ]);

  const activeSelectionPreview = useMemo(() => {
    if (activeTool === 'select' && shapeStart && shapeEnd) {
      return normalizeRect(
        shapeStart.x,
        shapeStart.y,
        shapeEnd.x,
        shapeEnd.y,
        buffer.width,
        buffer.height,
      );
    }
    return selection;
  }, [activeTool, shapeStart, shapeEnd, buffer.width, buffer.height, selection]);

  const hoveredPixelColor = useMemo(() => {
    if (!hoverPixel) return null;
    return getPixel(displayBuffer, hoverPixel.x, hoverPixel.y);
  }, [displayBuffer, hoverPixel]);

  const commitNewBuffer = useCallback(
    (nextBuffer: PixelBuffer) => {
      setHistory((prev) => pushHistorySnapshot(prev, buffer, nextBuffer));
      setBuffer(nextBuffer);
    },
    [buffer],
  );

  const handleUndo = useCallback(() => {
    setHistory((prev) => {
      const res = undoPixelHistory(prev, buffer);
      setBuffer(res.buffer);
      return res.history;
    });
  }, [buffer]);

  const handleRedo = useCallback(() => {
    setHistory((prev) => {
      const res = redoPixelHistory(prev, buffer);
      setBuffer(res.buffer);
      return res.history;
    });
  }, [buffer]);

  const handleClearSelection = useCallback(() => {
    if (!selection) return;
    const cleared = clearSelectionPixels(buffer, selection);
    commitNewBuffer(cleared);
  }, [buffer, selection, commitNewBuffer]);

  const handleDeselect = useCallback(() => {
    setSelection(null);
  }, []);

  const handleResetView = useCallback(() => {
    setZoom(computeDefaultZoom(buffer.width, buffer.height));
    setPan({ x: 0, y: 0 });
  }, [buffer.width, buffer.height]);

  const handleFitView = useCallback(() => {
    const pad = 48;
    const availW = Math.max(64, viewportSize.width - pad);
    const availH = Math.max(64, viewportSize.height - pad);
    const fitZoom = clampZoom(Math.floor(Math.min(availW / buffer.width, availH / buffer.height)));
    setZoom(Math.max(1, fitZoom));
    setPan({ x: 0, y: 0 });
  }, [viewportSize.width, viewportSize.height, buffer.width, buffer.height]);

  // Measure viewport element cleanly on mount and resize
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      const measuredW = el.clientWidth > 0 ? el.clientWidth : rect.width;
      const measuredH = el.clientHeight > 0 ? el.clientHeight : rect.height;
      setViewportSize((prev) => computeViewportSizeUpdate(prev, measuredW, measuredH));
    };
    updateSize();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateSize) : null;
    observer?.observe(el);
    window.addEventListener('resize', updateSize);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', updateSize);
    };
  }, []);

  // Keyboard shortcuts (Undo, Redo, Space-to-pan, Esc to deselect, Delete to clear selection)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isInputFocused =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');

      if (event.code === 'Space' && !isInputFocused) {
        event.preventDefault();
        setSpacePressed(true);
        return;
      }

      if (isInputFocused) return;

      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
        return;
      }
      if (mod && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        handleRedo();
        return;
      }
      if (event.key === 'Escape') {
        setSelection(null);
        return;
      }
      if ((event.key === 'Delete' || event.key === 'Backspace') && selection) {
        event.preventDefault();
        handleClearSelection();
        return;
      }

      switch (event.key.toLowerCase()) {
        case 'b':
          setActiveTool('pencil');
          setPanModeActive(false);
          break;
        case 'e':
          setActiveTool('eraser');
          setPanModeActive(false);
          break;
        case 'i':
          setActiveTool('eyedropper');
          setPanModeActive(false);
          break;
        case 'g':
          setActiveTool('fill');
          setPanModeActive(false);
          break;
        case 'l':
          setActiveTool('line');
          setPanModeActive(false);
          break;
        case 'r':
          setActiveTool('rect');
          setPanModeActive(false);
          break;
        case 'm':
          setActiveTool('select');
          setPanModeActive(false);
          break;
        default:
          break;
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') {
        setSpacePressed(false);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [handleUndo, handleRedo, handleClearSelection, selection]);

  const computeCanvasOrigin = useCallback(
    () =>
      computeCanvasViewportMetrics(
        displayBuffer.width,
        displayBuffer.height,
        zoom,
        viewportSize.width,
        viewportSize.height,
        pan.x,
        pan.y,
      ),
    [displayBuffer.width, displayBuffer.height, zoom, viewportSize.width, viewportSize.height, pan.x, pan.y],
  );

  // Render main nearest-neighbor canvas + grid + selection + brush cursor overlay
  useEffect(() => {
    const canvas = mainCanvasRef.current;
    if (!canvas) return;
    if (canvas.width !== viewportSize.width || canvas.height !== viewportSize.height) {
      canvas.width = viewportSize.width;
      canvas.height = viewportSize.height;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Viewport workspace backdrop
    ctx.fillStyle = '#070a11';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const { originX, originY, drawW, drawH } = computeCanvasOrigin();

    // Backdrop strictly behind transparent image pixels
    drawCanvasBackdrop(ctx, originX, originY, drawW, drawH, backdropMode, zoom);

    // Blit pixel buffer via 1:1 offscreen canvas with nearest-neighbor scaling
    let offscreen = offscreenCanvasRef.current;
    if (!offscreen) {
      offscreen = document.createElement('canvas');
      offscreenCanvasRef.current = offscreen;
    }
    if (offscreen.width !== displayBuffer.width || offscreen.height !== displayBuffer.height) {
      offscreen.width = displayBuffer.width;
      offscreen.height = displayBuffer.height;
    }
    const offCtx = offscreen.getContext('2d');
    if (offCtx) {
      offCtx.imageSmoothingEnabled = false;
      const imgData = new ImageData(
        new Uint8ClampedArray(displayBuffer.data),
        displayBuffer.width,
        displayBuffer.height,
      );
      offCtx.putImageData(imgData, 0, 0);
      ctx.drawImage(offscreen, originX, originY, drawW, drawH);
    }

    // Crisp outer border around artwork frame
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1;
    ctx.strokeRect(originX - 0.5, originY - 0.5, drawW + 1, drawH + 1);

    // Optional pixel grid when zoom >= 4
    if (showGrid && zoom >= 4) {
      ctx.beginPath();
      ctx.strokeStyle = backdropMode === 'light' ? 'rgba(15, 23, 42, 0.16)' : 'rgba(148, 163, 184, 0.18)';
      ctx.lineWidth = 1;
      for (let gx = 1; gx < displayBuffer.width; gx += 1) {
        const px = originX + gx * zoom + 0.5;
        ctx.moveTo(px, originY);
        ctx.lineTo(px, originY + drawH);
      }
      for (let gy = 1; gy < displayBuffer.height; gy += 1) {
        const py = originY + gy * zoom + 0.5;
        ctx.moveTo(originX, py);
        ctx.lineTo(originX + drawW, py);
      }
      ctx.stroke();
    }

    // Active rectangular selection overlay
    if (activeSelectionPreview) {
      const sx = originX + activeSelectionPreview.x * zoom;
      const sy = originY + activeSelectionPreview.y * zoom;
      const sw = activeSelectionPreview.width * zoom;
      const sh = activeSelectionPreview.height * zoom;
      ctx.save();
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 2;
      ctx.strokeRect(sx + 0.5, sy + 0.5, sw - 1, sh - 1);
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = '#a5b4fc';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(sx + 0.5, sy + 0.5, sw - 1, sh - 1);
      ctx.restore();
    }

    // Hover pixel / brush footprint indicator
    if (hoverPixel && isInsideBuffer(displayBuffer, hoverPixel.x, hoverPixel.y) && !panModeActive && !spacePressed) {
      const showBrushFootprint =
        activeTool === 'pencil' ||
        activeTool === 'eraser' ||
        activeTool === 'line' ||
        activeTool === 'rect';
      const offsets = showBrushFootprint ? getBrushOffsets(brushSize) : [{ x: 0, y: 0 }];
      ctx.save();
      ctx.strokeStyle = activeTool === 'eraser' ? '#fb7185' : '#e2e8f0';
      ctx.lineWidth = 1;
      for (const off of offsets) {
        const px = hoverPixel.x + off.x;
        const py = hoverPixel.y + off.y;
        if (!isInsideBuffer(displayBuffer, px, py)) continue;
        ctx.strokeRect(originX + px * zoom + 0.5, originY + py * zoom + 0.5, Math.max(1, zoom - 1), Math.max(1, zoom - 1));
      }
      ctx.restore();
    }
  }, [
    viewportSize,
    displayBuffer,
    zoom,
    backdropMode,
    showGrid,
    activeSelectionPreview,
    hoverPixel,
    activeTool,
    brushSize,
    panModeActive,
    spacePressed,
    computeCanvasOrigin,
  ]);

  // Render 1:1 native resolution preview canvas
  useEffect(() => {
    const preview = nativePreviewCanvasRef.current;
    if (!preview) return;
    if (preview.width !== displayBuffer.width || preview.height !== displayBuffer.height) {
      preview.width = displayBuffer.width;
      preview.height = displayBuffer.height;
    }
    const pCtx = preview.getContext('2d');
    if (!pCtx) return;
    pCtx.imageSmoothingEnabled = false;
    pCtx.clearRect(0, 0, preview.width, preview.height);
    const imgData = new ImageData(
      new Uint8ClampedArray(displayBuffer.data),
      displayBuffer.width,
      displayBuffer.height,
    );
    pCtx.putImageData(imgData, 0, 0);
  }, [displayBuffer]);

  const clientPointToPixel = useCallback(
    (clientX: number, clientY: number): PixelPoint | null => {
      const canvas = mainCanvasRef.current;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      const { originX, originY } = computeCanvasOrigin();
      return mapClientPointToPixel({
        clientX,
        clientY,
        rectLeft: rect.left,
        rectTop: rect.top,
        rectWidth: rect.width,
        rectHeight: rect.height,
        backingWidth: canvas.width,
        backingHeight: canvas.height,
        originX,
        originY,
        zoom,
      });
    },
    [computeCanvasOrigin, zoom],
  );

  const clampPointToBuffer = useCallback(
    (pt: PixelPoint): PixelPoint => ({
      x: Math.max(0, Math.min(buffer.width - 1, pt.x)),
      y: Math.max(0, Math.min(buffer.height - 1, pt.y)),
    }),
    [buffer.width, buffer.height],
  );

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.button === 1 || panModeActive || spacePressed) {
      event.preventDefault();
      gestureModeRef.current = 'pan';
      panOriginRef.current = {
        clientX: event.clientX,
        clientY: event.clientY,
        startX: pan.x,
        startY: pan.y,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }

    if (event.button !== 0) return;

    const pt = clientPointToPixel(event.clientX, event.clientY);
    if (!pt) return;

    if (activeTool === 'eyedropper') {
      if (isInsideBuffer(buffer, pt.x, pt.y)) {
        const picked = getPixel(buffer, pt.x, pt.y);
        if (picked) {
          setColor(picked);
          setHexInput(rgbaToHex(picked));
        }
      }
      return;
    }

    if (activeTool === 'fill') {
      if (isInsideBuffer(buffer, pt.x, pt.y)) {
        const filled = floodFillOnBuffer(buffer, pt.x, pt.y, color, {
          ...strokeOptions,
          tolerance: fillTolerance,
        });
        commitNewBuffer(filled);
      }
      return;
    }

    gestureModeRef.current = 'draw';
    event.currentTarget.setPointerCapture(event.pointerId);

    if (activeTool === 'pencil' || activeTool === 'eraser') {
      setDragPoints([pt]);
      return;
    }

    if (activeTool === 'line' || activeTool === 'rect' || activeTool === 'select') {
      const clamped = activeTool === 'select' ? clampPointToBuffer(pt) : pt;
      setShapeStart(clamped);
      setShapeEnd(clamped);
    }
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (gestureModeRef.current === 'pan' && panOriginRef.current) {
      const dx = event.clientX - panOriginRef.current.clientX;
      const dy = event.clientY - panOriginRef.current.clientY;
      setPan({
        x: Math.round(panOriginRef.current.startX + dx),
        y: Math.round(panOriginRef.current.startY + dy),
      });
      return;
    }

    const pt = clientPointToPixel(event.clientX, event.clientY);
    if (pt && isInsideBuffer(buffer, pt.x, pt.y)) {
      setHoverPixel(pt);
    } else {
      setHoverPixel(null);
    }

    if (gestureModeRef.current !== 'draw' || !pt) return;

    if (activeTool === 'pencil' || activeTool === 'eraser') {
      setDragPoints((prev) => {
        const last = prev[prev.length - 1];
        if (last && last.x === pt.x && last.y === pt.y) {
          return prev;
        }
        return [...prev, pt];
      });
      return;
    }

    if (activeTool === 'line' || activeTool === 'rect' || activeTool === 'select') {
      const nextPt = activeTool === 'select' ? clampPointToBuffer(pt) : pt;
      setShapeEnd(nextPt);
    }
  };

  const finishGesture = () => {
    if (gestureModeRef.current === 'pan') {
      gestureModeRef.current = 'none';
      panOriginRef.current = null;
      return;
    }

    if (gestureModeRef.current !== 'draw') return;
    gestureModeRef.current = 'none';

    if (activeTool === 'pencil' && dragPoints.length > 0) {
      const next = applyPencilStroke(buffer, dragPoints, color, brushSize, strokeOptions);
      setDragPoints([]);
      commitNewBuffer(next);
      return;
    }

    if (activeTool === 'eraser' && dragPoints.length > 0) {
      const next = applyEraserStroke(buffer, dragPoints, brushSize, { selection });
      setDragPoints([]);
      commitNewBuffer(next);
      return;
    }

    if (activeTool === 'line' && shapeStart && shapeEnd) {
      const next = drawLineOnBuffer(
        buffer,
        shapeStart.x,
        shapeStart.y,
        shapeEnd.x,
        shapeEnd.y,
        color,
        brushSize,
        strokeOptions,
      );
      setShapeStart(null);
      setShapeEnd(null);
      commitNewBuffer(next);
      return;
    }

    if (activeTool === 'rect' && shapeStart && shapeEnd) {
      const next = drawRectangleOnBuffer(
        buffer,
        shapeStart.x,
        shapeStart.y,
        shapeEnd.x,
        shapeEnd.y,
        color,
        brushSize,
        rectFilled,
        strokeOptions,
      );
      setShapeStart(null);
      setShapeEnd(null);
      commitNewBuffer(next);
      return;
    }

    if (activeTool === 'select' && shapeStart && shapeEnd) {
      const rect = normalizeRect(
        shapeStart.x,
        shapeStart.y,
        shapeEnd.x,
        shapeEnd.y,
        buffer.width,
        buffer.height,
      );
      setSelection(rect);
      setShapeStart(null);
      setShapeEnd(null);
    }
  };

  const handleWheel = (event: React.WheelEvent<HTMLCanvasElement>) => {
    event.preventDefault();
    const delta = event.deltaY < 0 ? 1 : -1;
    setZoom((prev) => {
      const idx = ZOOM_LEVELS.findIndex((z) => z >= prev);
      const currentIdx = idx === -1 ? ZOOM_LEVELS.length - 1 : idx;
      const nextIdx = Math.max(0, Math.min(ZOOM_LEVELS.length - 1, currentIdx + delta));
      return ZOOM_LEVELS[nextIdx];
    });
  };

  const handleHexChange = (value: string) => {
    setHexInput(value);
    const parsed = hexToRgb(value);
    if (parsed) {
      setColor((prev) => ({ ...parsed, a: prev.a }));
    }
  };

  const handleSaveClick = async () => {
    setLocalError(null);
    try {
      const snapshot = clonePixelBuffer(buffer);
      const pngBytes = await encodePixelBufferToPngBytes(snapshot);
      const summary = inspectPixelBufferAlpha(snapshot, sourceAlphaProfile);
      const payload: PixelEditorSavePayload = {
        width: snapshot.width,
        height: snapshot.height,
        pngBytes,
        sourceAlphaProfile,
        effectiveAlphaProfile: summary.effectiveAlphaProfile,
        alphaChangedFromSource: summary.effectiveAlphaProfile !== sourceAlphaProfile,
        alphaSummary: summary,
        notes: editNotes.trim() || undefined,
      };
      const saved = await onSave(payload);
      if (saved !== false) {
        setHistory((prev) => markHistorySaved(prev, snapshot));
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Unable to encode PNG pixels for saving.');
    }
  };

  const toolButtons: Array<{
    id: PixelToolId;
    label: string;
    shortcut: string;
    icon: typeof Brush;
  }> = [
    { id: 'pencil', label: 'Pencil', shortcut: 'B', icon: Brush },
    { id: 'eraser', label: 'Eraser', shortcut: 'E', icon: Eraser },
    { id: 'eyedropper', label: 'Eyedropper', shortcut: 'I', icon: Pipette },
    { id: 'fill', label: 'Fill Bucket', shortcut: 'G', icon: PaintBucket },
    { id: 'line', label: 'Line', shortcut: 'L', icon: Slash },
    { id: 'rect', label: 'Rectangle', shortcut: 'R', icon: Square },
    { id: 'select', label: 'Select', shortcut: 'M', icon: SquareDashed },
  ];

  const effectiveCursorClass =
    panModeActive || spacePressed
      ? 'cursor-grab active:cursor-grabbing'
      : activeTool === 'eyedropper'
        ? 'cursor-crosshair'
        : 'cursor-crosshair';

  return (
    <section className="rounded-xl border border-slate-800 bg-[#111723] overflow-hidden">
      {/* Editor Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 bg-[#0d121c] px-5 py-3.5">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-base font-semibold text-white">
              {assetContext.mode === 'existing_version'
                ? `Pixel Editor · ${assetContext.slug ?? assetContext.assetId}`
                : `Pixel Editor · New ${assetContext.slug ?? 'Canvas'}`}
            </h2>
            <span className="text-xs font-mono tabular-nums text-slate-400">
              {buffer.width} × {buffer.height} px
            </span>
            <span
              className={`text-xs font-medium ${
                dirty ? 'text-amber-300' : 'text-emerald-400'
              }`}
            >
              {dirty ? 'Unsaved changes' : 'Saved'}
            </span>
          </div>
          <p className="text-xs text-slate-400 font-mono truncate">
            {assetContext.mode === 'existing_version'
              ? `Parent version: ${assetContext.versionId} (${assetContext.semver ?? 'v?'}) · Saves as derived pixel_edit version`
              : `Creates new ORIGINAL PNG asset (${assetContext.assetKind ?? 'prop'} / ${assetContext.logicalCategory ?? 'general'})`}
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onCancel}
            disabled={isSaving}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
          >
            <X className="h-3.5 w-3.5" />
            <span>Cancel</span>
          </button>
          <button
            type="button"
            onClick={() => void handleSaveClick()}
            disabled={isSaving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50 whitespace-nowrap"
          >
            <Save className="h-3.5 w-3.5" />
            <span>
              {isSaving
                ? 'Saving...'
                : assetContext.mode === 'existing_version'
                  ? 'Save Derived Version'
                  : 'Save New Asset'}
            </span>
          </button>
        </div>
      </div>

      {(saveError || localError) && (
        <div
          role="alert"
          className="border-b border-rose-500/40 bg-rose-950/30 px-5 py-2.5 text-xs text-rose-200"
        >
          {saveError ?? localError}
        </div>
      )}

      {/* Top Tool & Navigation Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-[#0f1521] px-5 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleUndo}
            disabled={history.undoStack.length === 0 || isSaving}
            title="Undo (Ctrl/Cmd+Z)"
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
          >
            <Undo2 className="h-3.5 w-3.5" />
            <span>Undo</span>
          </button>
          <button
            type="button"
            onClick={handleRedo}
            disabled={history.redoStack.length === 0 || isSaving}
            title="Redo (Ctrl/Cmd+Shift+Z)"
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
          >
            <Redo2 className="h-3.5 w-3.5" />
            <span>Redo</span>
          </button>

          <span className="h-4 w-px bg-slate-800 mx-1" aria-hidden="true" />

          <button
            type="button"
            onClick={handleClearSelection}
            disabled={!selection || isSaving}
            title="Clear selected pixels to transparent"
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Clear Selection</span>
          </button>
          <button
            type="button"
            onClick={handleDeselect}
            disabled={!selection}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
          >
            <FlipHorizontal className="h-3.5 w-3.5" />
            <span>Deselect</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setPanModeActive((v) => !v)}
            title="Pan canvas (or hold Space + drag)"
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs whitespace-nowrap ${
              panModeActive
                ? 'border-indigo-400 bg-indigo-500/20 text-indigo-200'
                : 'border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800'
            }`}
          >
            <Hand className="h-3.5 w-3.5" />
            <span>Pan</span>
          </button>

          <div className="inline-flex items-center rounded-md border border-slate-700 bg-slate-900">
            <button
              type="button"
              onClick={() => setZoom((z) => clampZoom(z > 8 ? z - 4 : z > 2 ? z - 2 : z - 1))}
              aria-label="Zoom out"
              className="px-2 py-1.5 text-slate-300 hover:text-white"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <select
              aria-label="Zoom level"
              value={zoom}
              onChange={(e) => setZoom(clampZoom(Number(e.target.value)))}
              className="bg-transparent px-1.5 py-1 text-xs font-mono tabular-nums text-white focus:outline-none"
            >
              {!ZOOM_LEVELS.includes(zoom as (typeof ZOOM_LEVELS)[number]) && (
                <option value={zoom} className="bg-slate-900">
                  {zoom}×
                </option>
              )}
              {ZOOM_LEVELS.map((level) => (
                <option key={level} value={level} className="bg-slate-900">
                  {level}×
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setZoom((z) => clampZoom(z >= 8 ? z + 4 : z >= 2 ? z + 2 : z + 1))}
              aria-label="Zoom in"
              className="px-2 py-1.5 text-slate-300 hover:text-white"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              setZoom(1);
              setPan({ x: 0, y: 0 });
            }}
            className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-mono text-slate-200 hover:bg-slate-800 whitespace-nowrap"
          >
            1:1
          </button>
          <button
            type="button"
            onClick={handleFitView}
            title="Fit canvas to viewport"
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-800 whitespace-nowrap"
          >
            <Maximize2 className="h-3.5 w-3.5" />
            <span>Fit</span>
          </button>
          <button
            type="button"
            onClick={handleResetView}
            title="Reset zoom and pan"
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-800 whitespace-nowrap"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset</span>
          </button>

          <button
            type="button"
            onClick={() => setShowGrid((g) => !g)}
            className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs whitespace-nowrap ${
              showGrid
                ? 'border-indigo-400 bg-indigo-500/20 text-indigo-200'
                : 'border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800'
            }`}
          >
            <Grid3x3 className="h-3.5 w-3.5" />
            <span>Grid</span>
          </button>

          <select
            aria-label="Canvas backdrop"
            value={backdropMode}
            onChange={(e) => setBackdropMode(e.target.value as CanvasBackgroundMode)}
            className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200 focus:border-indigo-400 focus:outline-none"
          >
            <option value="checkerboard">Checkerboard</option>
            <option value="dark">Dark Backdrop</option>
            <option value="mid_gray">Mid Gray</option>
            <option value="light">Light Backdrop</option>
          </select>
        </div>
      </div>

      {/* Main 3-Column Editor Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-[220px_minmax(0,1fr)_280px]">
        {/* Left Tools & Brush Options */}
        <aside className="border-b lg:border-b-0 lg:border-r border-slate-800 bg-[#0d121c] p-4 space-y-5">
          <div className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Tools</h3>
            <div className="grid grid-cols-2 lg:grid-cols-1 gap-1.5">
              {toolButtons.map((tool) => {
                const Icon = tool.icon;
                const isActive = activeTool === tool.id && !panModeActive;
                return (
                  <button
                    key={tool.id}
                    type="button"
                    onClick={() => {
                      setActiveTool(tool.id);
                      setPanModeActive(false);
                    }}
                    className={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
                      isActive
                        ? 'border-indigo-400 bg-indigo-500/20 text-white'
                        : 'border-slate-800 bg-slate-900/70 text-slate-300 hover:bg-slate-800/80 hover:text-white'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2">
                      <Icon className="h-3.5 w-3.5" />
                      <span>{tool.label}</span>
                    </span>
                    <kbd className="font-mono text-[11px] text-slate-400">{tool.shortcut}</kbd>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2 border-t border-slate-800 pt-4">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="brush-size-input" className="font-medium text-slate-300">
                Brush Size
              </label>
              <span className="font-mono tabular-nums text-white">{brushSize} px</span>
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {[1, 2, 4, 8].map((sz) => (
                <button
                  key={sz}
                  type="button"
                  onClick={() => setBrushSize(sz)}
                  className={`rounded border py-1 text-xs font-mono tabular-nums ${
                    brushSize === sz
                      ? 'border-indigo-400 bg-indigo-500/20 text-white'
                      : 'border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  {sz}
                </button>
              ))}
            </div>
            <input
              id="brush-size-input"
              type="range"
              min={1}
              max={16}
              value={brushSize}
              onChange={(e) => setBrushSize(Math.max(1, Math.min(32, Number(e.target.value))))}
              className="w-full accent-indigo-500"
            />
          </div>

          {activeTool === 'rect' && (
            <div className="space-y-2 border-t border-slate-800 pt-4">
              <span className="block text-xs font-medium text-slate-300">Rectangle Mode</span>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => setRectFilled(false)}
                  className={`rounded border py-1.5 text-xs ${
                    !rectFilled
                      ? 'border-indigo-400 bg-indigo-500/20 text-white'
                      : 'border-slate-700 bg-slate-900 text-slate-300'
                  }`}
                >
                  Outline
                </button>
                <button
                  type="button"
                  onClick={() => setRectFilled(true)}
                  className={`rounded border py-1.5 text-xs ${
                    rectFilled
                      ? 'border-indigo-400 bg-indigo-500/20 text-white'
                      : 'border-slate-700 bg-slate-900 text-slate-300'
                  }`}
                >
                  Filled
                </button>
              </div>
            </div>
          )}

          {activeTool === 'fill' && (
            <div className="space-y-2 border-t border-slate-800 pt-4">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="fill-tolerance" className="font-medium text-slate-300">
                  Fill Tolerance
                </label>
                <span className="font-mono tabular-nums text-white">{fillTolerance}</span>
              </div>
              <input
                id="fill-tolerance"
                type="range"
                min={0}
                max={64}
                value={fillTolerance}
                onChange={(e) => setFillTolerance(Number(e.target.value))}
                className="w-full accent-indigo-500"
              />
            </div>
          )}
        </aside>

        {/* Center Pixel Canvas Stage */}
        <div className="flex flex-col min-w-0">
          <div
            ref={viewportRef}
            className="relative h-[460px] sm:h-[520px] lg:h-[580px] w-full shrink-0 bg-[#070a11] select-none overflow-hidden"
          >
            <canvas
              ref={mainCanvasRef}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={finishGesture}
              onPointerCancel={finishGesture}
              onPointerLeave={() => setHoverPixel(null)}
              onWheel={handleWheel}
              style={{ imageRendering: 'pixelated' }}
              className={`absolute inset-0 block h-full w-full touch-none ${effectiveCursorClass}`}
            />
          </div>

          {/* Bottom Coordinate & Pixel Inspection Strip */}
          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-800 bg-[#0d121c] px-4 py-2 text-xs font-mono tabular-nums text-slate-300">
            <div className="flex flex-wrap items-center gap-4">
              <span>
                Canvas: <strong className="text-white">{buffer.width}×{buffer.height}</strong>
              </span>
              <span>
                Cursor:{' '}
                <strong className="text-white">
                  {hoverPixel ? `(${hoverPixel.x}, ${hoverPixel.y})` : '—'}
                </strong>
              </span>
              <span>
                Pixel RGBA:{' '}
                <strong className="text-white">
                  {hoveredPixelColor
                    ? `(${hoveredPixelColor.r}, ${hoveredPixelColor.g}, ${hoveredPixelColor.b}, ${hoveredPixelColor.a})`
                    : '—'}
                </strong>
              </span>
              {selection && (
                <span>
                  Selection:{' '}
                  <strong className="text-indigo-300">
                    {selection.x},{selection.y} {selection.width}×{selection.height}
                  </strong>
                </span>
              )}
            </div>
            <span className="text-slate-400">Wheel: Zoom · Space+Drag: Pan</span>
          </div>
        </div>

        {/* Right Color, Alpha Inspection & 1:1 Native Preview */}
        <aside className="border-t lg:border-t-0 lg:border-l border-slate-800 bg-[#0d121c] p-4 space-y-5">
          {/* Active RGBA Color Picker */}
          <div className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Color & Alpha
            </h3>

            <div className="flex items-center gap-2.5">
              <input
                type="color"
                aria-label="Pick RGB color"
                value={rgbaToHex(color)}
                onChange={(e) => handleHexChange(e.target.value)}
                className="h-9 w-11 cursor-pointer rounded border border-slate-700 bg-slate-950 p-0.5"
              />
              <input
                type="text"
                aria-label="Hex color value"
                value={hexInput}
                onChange={(e) => handleHexChange(e.target.value)}
                className="flex-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs font-mono text-white focus:border-indigo-400 focus:outline-none"
              />
              <div
                aria-label="Active RGBA preview"
                className="h-9 w-9 rounded border border-slate-700 shrink-0"
                style={{
                  backgroundColor: `rgba(${color.r}, ${color.g}, ${color.b}, ${color.a / 255})`,
                }}
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="alpha-channel-slider" className="text-slate-300">
                  Alpha Channel
                </label>
                <span className="font-mono tabular-nums text-white">
                  {color.a} ({Math.round((color.a / 255) * 100)}%)
                </span>
              </div>
              <input
                id="alpha-channel-slider"
                type="range"
                min={0}
                max={255}
                value={color.a}
                onChange={(e) => setColor((prev) => ({ ...prev, a: Number(e.target.value) }))}
                className="w-full accent-indigo-500"
              />
            </div>

            <div className="grid grid-cols-5 gap-1.5">
              {SWATCH_COLORS.map((swatch) => (
                <button
                  key={swatch}
                  type="button"
                  aria-label={`Select color ${swatch}`}
                  onClick={() => handleHexChange(swatch)}
                  className="h-6 rounded border border-slate-700 hover:border-white transition-colors"
                  style={{ backgroundColor: swatch }}
                />
              ))}
            </div>
          </div>

          {/* 1:1 Native Resolution Preview */}
          <div className="space-y-2 border-t border-slate-800 pt-4">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                1:1 Native Preview
              </h3>
              <span className="text-[11px] font-mono tabular-nums text-slate-400">
                {buffer.width}×{buffer.height}
              </span>
            </div>
            <div
              className={`flex items-center justify-center rounded-lg border border-slate-800 p-3 min-h-[112px] max-h-[180px] overflow-auto ${
                backdropMode === 'light'
                  ? 'bg-slate-200'
                  : backdropMode === 'mid_gray'
                    ? 'bg-slate-600'
                    : 'bg-[#090d16]'
              }`}
              style={
                backdropMode === 'checkerboard'
                  ? {
                      backgroundColor: '#1e293b',
                      backgroundImage:
                        'linear-gradient(45deg, #334155 25%, transparent 25%), linear-gradient(-45deg, #334155 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #334155 75%), linear-gradient(-45deg, transparent 75%, #334155 75%)',
                      backgroundSize: '16px 16px',
                      backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
                    }
                  : undefined
              }
            >
              <canvas
                ref={nativePreviewCanvasRef}
                style={{
                  imageRendering: 'pixelated',
                  width: `${buffer.width}px`,
                  height: `${buffer.height}px`,
                }}
                className="shrink-0"
              />
            </div>
          </div>

          {/* Alpha Profile & Transparency Inspection */}
          <div className="space-y-2.5 border-t border-slate-800 pt-4 text-xs">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Alpha Inspection
            </h3>

            <dl className="grid grid-cols-2 gap-y-1.5 gap-x-2 text-xs">
              <dt className="text-slate-400">Source Profile</dt>
              <dd className="font-mono text-right text-white">{sourceAlphaProfile}</dd>
              <dt className="text-slate-400">Effective Profile</dt>
              <dd className="font-mono text-right text-indigo-300">
                {alphaSummary.effectiveAlphaProfile}
              </dd>
              <dt className="text-slate-400">Opaque Pixels</dt>
              <dd className="font-mono tabular-nums text-right text-white">
                {alphaSummary.opaquePixels}
              </dd>
              <dt className="text-slate-400">Semi-Transparent</dt>
              <dd className="font-mono tabular-nums text-right text-white">
                {alphaSummary.semiTransparentPixels}
              </dd>
              <dt className="text-slate-400">Transparent</dt>
              <dd className="font-mono tabular-nums text-right text-white">
                {alphaSummary.transparentPixels}
              </dd>
            </dl>

            {sourceAlphaProfile === 'binary_pixel_art' && (
              <label className="flex items-start gap-2 pt-1 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={preserveBinaryAlpha}
                  onChange={(e) => setPreserveBinaryAlpha(e.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 rounded border-slate-600 bg-slate-950 text-indigo-500"
                />
                <span>Snap brush alpha to binary (0 or 255)</span>
              </label>
            )}

            {sourceAlphaProfile !== 'binary_pixel_art' && (
              <p className="flex items-center gap-1.5 text-[11px] text-emerald-300/90">
                <Check className="h-3.5 w-3.5 shrink-0" />
                <span>Full RGBA alpha (0–255) preserved without binary clamping.</span>
              </p>
            )}
          </div>

          {/* Save Notes */}
          <div className="space-y-1.5 border-t border-slate-800 pt-4">
            <label htmlFor="pixel-edit-notes" className="block text-xs font-medium text-slate-300">
              Version Notes (Optional)
            </label>
            <input
              id="pixel-edit-notes"
              type="text"
              value={editNotes}
              onChange={(e) => setEditNotes(e.target.value)}
              placeholder="Describe pixel edits..."
              maxLength={300}
              className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
            />
          </div>
        </aside>
      </div>
    </section>
  );
}
