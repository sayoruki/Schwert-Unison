import type { AlphaProfile } from '../contracts/common.ts';
import type {
  AlphaInspectionSummary,
  PixelBuffer,
  PixelEditStrokeOptions,
  PixelHistoryState,
  PixelPoint,
  PixelRect,
  RgbaColor,
} from './types.ts';

export function clampByte(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(255, Math.round(value)));
}

export function normalizeColor(color: RgbaColor): RgbaColor {
  return {
    r: clampByte(color.r),
    g: clampByte(color.g),
    b: clampByte(color.b),
    a: clampByte(color.a),
  };
}

export function rgbaToHex(color: RgbaColor): string {
  const c = normalizeColor(color);
  const toHex = (n: number) => n.toString(16).padStart(2, '0');
  return `#${toHex(c.r)}${toHex(c.g)}${toHex(c.b)}`;
}

export function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const match = /^#?([a-f0-9]{6})$/i.exec(hex.trim());
  if (!match) return null;
  const val = match[1];
  return {
    r: Number.parseInt(val.slice(0, 2), 16),
    g: Number.parseInt(val.slice(2, 4), 16),
    b: Number.parseInt(val.slice(4, 6), 16),
  };
}

export function createPixelBuffer(
  width: number,
  height: number,
  initialData?: Uint8ClampedArray,
): PixelBuffer {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error(`Invalid pixel buffer dimensions: ${width}x${height}`);
  }
  const expectedLength = width * height * 4;
  if (initialData) {
    if (initialData.length !== expectedLength) {
      throw new Error(
        `Initial pixel data length (${initialData.length}) does not match ${width}x${height}x4 (${expectedLength})`,
      );
    }
    return {
      width,
      height,
      data: new Uint8ClampedArray(initialData),
    };
  }
  return {
    width,
    height,
    data: new Uint8ClampedArray(expectedLength),
  };
}

export function clonePixelBuffer(buf: PixelBuffer): PixelBuffer {
  return {
    width: buf.width,
    height: buf.height,
    data: new Uint8ClampedArray(buf.data),
  };
}

export function buffersEqual(a: Uint8ClampedArray, b: Uint8ClampedArray): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function isInsideBuffer(buf: PixelBuffer, x: number, y: number): boolean {
  return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < buf.width && y < buf.height;
}

export function normalizeRect(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  boundsWidth: number,
  boundsHeight: number,
): PixelRect | null {
  const minX = Math.max(0, Math.min(Math.floor(x0), Math.floor(x1)));
  const minY = Math.max(0, Math.min(Math.floor(y0), Math.floor(y1)));
  const maxX = Math.min(boundsWidth - 1, Math.max(Math.floor(x0), Math.floor(x1)));
  const maxY = Math.min(boundsHeight - 1, Math.max(Math.floor(y0), Math.floor(y1)));
  if (maxX < minX || maxY < minY) {
    return null;
  }
  return {
    x: minX,
    y: minY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
  };
}

export function isPointInSelection(x: number, y: number, selection?: PixelRect | null): boolean {
  if (!selection) return true;
  return (
    x >= selection.x &&
    y >= selection.y &&
    x < selection.x + selection.width &&
    y < selection.y + selection.height
  );
}

export function getPixel(buf: PixelBuffer, x: number, y: number): RgbaColor | null {
  if (!isInsideBuffer(buf, x, y)) {
    return null;
  }
  const idx = (y * buf.width + x) * 4;
  return {
    r: buf.data[idx],
    g: buf.data[idx + 1],
    b: buf.data[idx + 2],
    a: buf.data[idx + 3],
  };
}

export function setPixelRaw(buf: PixelBuffer, x: number, y: number, color: RgbaColor): void {
  if (!isInsideBuffer(buf, x, y)) {
    return;
  }
  const c = normalizeColor(color);
  const idx = (y * buf.width + x) * 4;
  buf.data[idx] = c.r;
  buf.data[idx + 1] = c.g;
  buf.data[idx + 2] = c.b;
  buf.data[idx + 3] = c.a;
}

/**
 * Alpha-aware pixel write:
 * - When color.a === 0, writes exact transparent zero (0,0,0,0).
 * - When color.a === 255, writes exact opaque color without blending artifacts.
 * - When 0 < color.a < 255:
 *   - If preserveBinaryAlpha is true and sourceAlphaProfile === 'binary_pixel_art', snaps alpha (0 or 255).
 *   - Otherwise blends cleanly using straight-alpha Porter-Duff source-over without quantizing!
 */
export function writePixelWithAlphaPolicy(
  buf: PixelBuffer,
  x: number,
  y: number,
  rawColor: RgbaColor,
  options?: PixelEditStrokeOptions,
): void {
  if (!isInsideBuffer(buf, x, y) || !isPointInSelection(x, y, options?.selection)) {
    return;
  }
  const c = normalizeColor(rawColor);
  let effectiveAlpha = c.a;
  if (
    options?.preserveBinaryAlpha &&
    options.sourceAlphaProfile === 'binary_pixel_art' &&
    effectiveAlpha > 0 &&
    effectiveAlpha < 255
  ) {
    effectiveAlpha = effectiveAlpha >= 128 ? 255 : 0;
  }

  const idx = (y * buf.width + x) * 4;
  if (effectiveAlpha === 0) {
    buf.data[idx] = 0;
    buf.data[idx + 1] = 0;
    buf.data[idx + 2] = 0;
    buf.data[idx + 3] = 0;
    return;
  }
  if (effectiveAlpha === 255) {
    buf.data[idx] = c.r;
    buf.data[idx + 1] = c.g;
    buf.data[idx + 2] = c.b;
    buf.data[idx + 3] = 255;
    return;
  }

  // Straight-alpha Porter-Duff source-over compositing
  const srcA = effectiveAlpha / 255;
  const dstA = buf.data[idx + 3] / 255;
  const outA = srcA + dstA * (1 - srcA);
  if (outA <= 0) {
    buf.data[idx] = 0;
    buf.data[idx + 1] = 0;
    buf.data[idx + 2] = 0;
    buf.data[idx + 3] = 0;
    return;
  }
  const outR = (c.r * srcA + buf.data[idx] * dstA * (1 - srcA)) / outA;
  const outG = (c.g * srcA + buf.data[idx + 1] * dstA * (1 - srcA)) / outA;
  const outB = (c.b * srcA + buf.data[idx + 2] * dstA * (1 - srcA)) / outA;

  buf.data[idx] = clampByte(outR);
  buf.data[idx + 1] = clampByte(outG);
  buf.data[idx + 2] = clampByte(outB);
  buf.data[idx + 3] = clampByte(outA * 255);
}

/**
 * Returns deterministic integer offsets for an NxN square pixel brush centered on (0,0).
 */
export function getBrushOffsets(brushSize: number): PixelPoint[] {
  const size = Math.max(1, Math.min(32, Math.floor(brushSize)));
  const minOffset = -Math.floor((size - 1) / 2);
  const maxOffset = minOffset + size - 1;
  const offsets: PixelPoint[] = [];
  for (let dy = minOffset; dy <= maxOffset; dy += 1) {
    for (let dx = minOffset; dx <= maxOffset; dx += 1) {
      offsets.push({ x: dx, y: dy });
    }
  }
  return offsets;
}

/**
 * Exact integer Bresenham line coordinates between two pixels.
 */
export function getBresenhamLinePoints(x0: number, y0: number, x1: number, y1: number): PixelPoint[] {
  let cx = Math.floor(x0);
  let cy = Math.floor(y0);
  const tx = Math.floor(x1);
  const ty = Math.floor(y1);

  const points: PixelPoint[] = [];
  const dx = Math.abs(tx - cx);
  const dy = Math.abs(ty - cy);
  const sx = cx < tx ? 1 : -1;
  const sy = cy < ty ? 1 : -1;
  let err = dx - dy;

  while (true) {
    points.push({ x: cx, y: cy });
    if (cx === tx && cy === ty) break;
    const e2 = 2 * err;
    if (e2 > -dy) {
      err -= dy;
      cx += sx;
    }
    if (e2 < dx) {
      err += dx;
      cy += sy;
    }
  }
  return points;
}

export function stampBrushAt(
  buf: PixelBuffer,
  cx: number,
  cy: number,
  color: RgbaColor,
  brushSize: number,
  mode: 'paint' | 'erase',
  options?: PixelEditStrokeOptions,
): void {
  const offsets = getBrushOffsets(brushSize);
  const baseX = Math.floor(cx);
  const baseY = Math.floor(cy);

  for (const off of offsets) {
    const px = baseX + off.x;
    const py = baseY + off.y;
    if (!isInsideBuffer(buf, px, py) || !isPointInSelection(px, py, options?.selection)) {
      continue;
    }
    if (mode === 'erase') {
      setPixelRaw(buf, px, py, { r: 0, g: 0, b: 0, a: 0 });
    } else {
      writePixelWithAlphaPolicy(buf, px, py, color, options);
    }
  }
}

export function applyPencilStroke(
  source: PixelBuffer,
  points: PixelPoint[],
  color: RgbaColor,
  brushSize: number,
  options?: PixelEditStrokeOptions,
): PixelBuffer {
  const out = clonePixelBuffer(source);
  if (points.length === 0) return out;
  for (let i = 0; i < points.length; i += 1) {
    const prev = i === 0 ? points[0] : points[i - 1];
    const curr = points[i];
    const linePts = getBresenhamLinePoints(prev.x, prev.y, curr.x, curr.y);
    for (const pt of linePts) {
      stampBrushAt(out, pt.x, pt.y, color, brushSize, 'paint', options);
    }
  }
  return out;
}

export function applyEraserStroke(
  source: PixelBuffer,
  points: PixelPoint[],
  brushSize: number,
  options?: Pick<PixelEditStrokeOptions, 'selection'>,
): PixelBuffer {
  const out = clonePixelBuffer(source);
  if (points.length === 0) return out;
  const transparent: RgbaColor = { r: 0, g: 0, b: 0, a: 0 };
  for (let i = 0; i < points.length; i += 1) {
    const prev = i === 0 ? points[0] : points[i - 1];
    const curr = points[i];
    const linePts = getBresenhamLinePoints(prev.x, prev.y, curr.x, curr.y);
    for (const pt of linePts) {
      stampBrushAt(out, pt.x, pt.y, transparent, brushSize, 'erase', {
        sourceAlphaProfile: 'antialiased_rgba',
        selection: options?.selection,
      });
    }
  }
  return out;
}

export function drawLineOnBuffer(
  source: PixelBuffer,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: RgbaColor,
  brushSize: number,
  options?: PixelEditStrokeOptions,
): PixelBuffer {
  const out = clonePixelBuffer(source);
  const linePts = getBresenhamLinePoints(x0, y0, x1, y1);
  for (const pt of linePts) {
    stampBrushAt(out, pt.x, pt.y, color, brushSize, 'paint', options);
  }
  return out;
}

export function drawRectangleOnBuffer(
  source: PixelBuffer,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: RgbaColor,
  brushSize: number,
  filled: boolean,
  options?: PixelEditStrokeOptions,
): PixelBuffer {
  const out = clonePixelBuffer(source);
  const minX = Math.min(Math.floor(x0), Math.floor(x1));
  const maxX = Math.max(Math.floor(x0), Math.floor(x1));
  const minY = Math.min(Math.floor(y0), Math.floor(y1));
  const maxY = Math.max(Math.floor(y0), Math.floor(y1));

  if (filled) {
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        if (!isInsideBuffer(out, x, y) || !isPointInSelection(x, y, options?.selection)) {
          continue;
        }
        writePixelWithAlphaPolicy(out, x, y, color, options);
      }
    }
    return out;
  }

  for (let x = minX; x <= maxX; x += 1) {
    stampBrushAt(out, x, minY, color, brushSize, 'paint', options);
    stampBrushAt(out, x, maxY, color, brushSize, 'paint', options);
  }
  for (let y = minY + 1; y < maxY; y += 1) {
    stampBrushAt(out, minX, y, color, brushSize, 'paint', options);
    stampBrushAt(out, maxX, y, color, brushSize, 'paint', options);
  }
  return out;
}

export function floodFillOnBuffer(
  source: PixelBuffer,
  startX: number,
  startY: number,
  rawFillColor: RgbaColor,
  options?: PixelEditStrokeOptions & { tolerance?: number },
): PixelBuffer {
  const sx = Math.floor(startX);
  const sy = Math.floor(startY);
  if (!isInsideBuffer(source, sx, sy) || !isPointInSelection(sx, sy, options?.selection)) {
    return clonePixelBuffer(source);
  }

  const fillColor = normalizeColor(rawFillColor);
  if (
    options?.preserveBinaryAlpha &&
    options.sourceAlphaProfile === 'binary_pixel_art' &&
    fillColor.a > 0 &&
    fillColor.a < 255
  ) {
    fillColor.a = fillColor.a >= 128 ? 255 : 0;
  }

  const target = getPixel(source, sx, sy)!;
  const effectiveFill: RgbaColor =
    fillColor.a === 0 ? { r: 0, g: 0, b: 0, a: 0 } : fillColor;

  const tolerance = Math.max(0, Math.min(255, Math.floor(options?.tolerance ?? 0)));
  if (
    tolerance === 0 &&
    target.r === effectiveFill.r &&
    target.g === effectiveFill.g &&
    target.b === effectiveFill.b &&
    target.a === effectiveFill.a
  ) {
    return clonePixelBuffer(source);
  }

  const out = clonePixelBuffer(source);
  const visited = new Uint8Array(out.width * out.height);
  const queue = new Int32Array(out.width * out.height);
  let head = 0;
  let tail = 0;

  const startIdx = sy * out.width + sx;
  visited[startIdx] = 1;
  queue[tail++] = startIdx;

  const matchesTarget = (x: number, y: number): boolean => {
    const idx = (y * out.width + x) * 4;
    if (tolerance === 0) {
      return (
        source.data[idx] === target.r &&
        source.data[idx + 1] === target.g &&
        source.data[idx + 2] === target.b &&
        source.data[idx + 3] === target.a
      );
    }
    return (
      Math.abs(source.data[idx] - target.r) <= tolerance &&
      Math.abs(source.data[idx + 1] - target.g) <= tolerance &&
      Math.abs(source.data[idx + 2] - target.b) <= tolerance &&
      Math.abs(source.data[idx + 3] - target.a) <= tolerance
    );
  };

  while (head < tail) {
    const flat = queue[head++];
    const x = flat % out.width;
    const y = Math.floor(flat / out.width);

    if (effectiveFill.a === 0) {
      setPixelRaw(out, x, y, effectiveFill);
    } else if (effectiveFill.a === 255) {
      setPixelRaw(out, x, y, effectiveFill);
    } else {
      writePixelWithAlphaPolicy(out, x, y, effectiveFill, {
        sourceAlphaProfile: options?.sourceAlphaProfile ?? 'antialiased_rgba',
        preserveBinaryAlpha: options?.preserveBinaryAlpha,
        selection: options?.selection,
      });
    }

    const neighbors = [
      [x - 1, y],
      [x + 1, y],
      [x, y - 1],
      [x, y + 1],
    ];
    for (const [nx, ny] of neighbors) {
      if (!isInsideBuffer(out, nx, ny) || !isPointInSelection(nx, ny, options?.selection)) {
        continue;
      }
      const nFlat = ny * out.width + nx;
      if (visited[nFlat]) continue;
      if (!matchesTarget(nx, ny)) continue;
      visited[nFlat] = 1;
      queue[tail++] = nFlat;
    }
  }

  return out;
}

export function clearSelectionPixels(source: PixelBuffer, selection: PixelRect | null): PixelBuffer {
  const out = clonePixelBuffer(source);
  if (!selection) {
    return out;
  }
  const endX = Math.min(out.width, selection.x + selection.width);
  const endY = Math.min(out.height, selection.y + selection.height);
  for (let y = Math.max(0, selection.y); y < endY; y += 1) {
    for (let x = Math.max(0, selection.x); x < endX; x += 1) {
      setPixelRaw(out, x, y, { r: 0, g: 0, b: 0, a: 0 });
    }
  }
  return out;
}

export function inspectPixelBufferAlpha(
  buf: PixelBuffer,
  sourceAlphaProfile: AlphaProfile,
): AlphaInspectionSummary {
  const totalPixels = buf.width * buf.height;
  let transparentPixels = 0;
  let opaquePixels = 0;
  let semiTransparentPixels = 0;
  let minAlpha = 255;
  let maxAlpha = 0;

  for (let i = 3; i < buf.data.length; i += 4) {
    const a = buf.data[i];
    if (a < minAlpha) minAlpha = a;
    if (a > maxAlpha) maxAlpha = a;
    if (a === 0) {
      transparentPixels += 1;
    } else if (a === 255) {
      opaquePixels += 1;
    } else {
      semiTransparentPixels += 1;
    }
  }

  const hasSemiTransparency = semiTransparentPixels > 0;
  let effectiveAlphaProfile: AlphaProfile = sourceAlphaProfile;
  if (hasSemiTransparency && sourceAlphaProfile === 'binary_pixel_art') {
    effectiveAlphaProfile = 'antialiased_rgba';
  }

  return {
    totalPixels,
    transparentPixels,
    opaquePixels,
    semiTransparentPixels,
    minAlpha: totalPixels === 0 ? 0 : minAlpha,
    maxAlpha: totalPixels === 0 ? 0 : maxAlpha,
    hasTransparency: transparentPixels > 0 || semiTransparentPixels > 0,
    hasSemiTransparency,
    effectiveAlphaProfile,
  };
}

export function createPixelHistory(initialBuffer: PixelBuffer, maxSteps = 50): PixelHistoryState {
  return {
    undoStack: [],
    redoStack: [],
    savedSnapshot: new Uint8ClampedArray(initialBuffer.data),
    maxSteps: Math.max(1, maxSteps),
  };
}

export function pushHistorySnapshot(
  history: PixelHistoryState,
  previousBuffer: PixelBuffer,
  nextBuffer: PixelBuffer,
): PixelHistoryState {
  if (buffersEqual(previousBuffer.data, nextBuffer.data)) {
    return history;
  }
  const nextUndo = [...history.undoStack, new Uint8ClampedArray(previousBuffer.data)];
  if (nextUndo.length > history.maxSteps) {
    nextUndo.shift();
  }
  return {
    ...history,
    undoStack: nextUndo,
    redoStack: [],
  };
}

export function undoPixelHistory(
  history: PixelHistoryState,
  currentBuffer: PixelBuffer,
): { history: PixelHistoryState; buffer: PixelBuffer } {
  if (history.undoStack.length === 0) {
    return { history, buffer: currentBuffer };
  }
  const previousData = history.undoStack[history.undoStack.length - 1];
  const nextUndo = history.undoStack.slice(0, -1);
  const nextRedo = [...history.redoStack, new Uint8ClampedArray(currentBuffer.data)];
  return {
    history: {
      ...history,
      undoStack: nextUndo,
      redoStack: nextRedo,
    },
    buffer: createPixelBuffer(currentBuffer.width, currentBuffer.height, previousData),
  };
}

export function redoPixelHistory(
  history: PixelHistoryState,
  currentBuffer: PixelBuffer,
): { history: PixelHistoryState; buffer: PixelBuffer } {
  if (history.redoStack.length === 0) {
    return { history, buffer: currentBuffer };
  }
  const nextData = history.redoStack[history.redoStack.length - 1];
  const nextRedo = history.redoStack.slice(0, -1);
  const nextUndo = [...history.undoStack, new Uint8ClampedArray(currentBuffer.data)];
  return {
    history: {
      ...history,
      undoStack: nextUndo,
      redoStack: nextRedo,
    },
    buffer: createPixelBuffer(currentBuffer.width, currentBuffer.height, nextData),
  };
}

export function isBufferDirty(history: PixelHistoryState, currentBuffer: PixelBuffer): boolean {
  return !buffersEqual(history.savedSnapshot, currentBuffer.data);
}

export function markHistorySaved(
  history: PixelHistoryState,
  savedBuffer: PixelBuffer,
): PixelHistoryState {
  return {
    ...history,
    savedSnapshot: new Uint8ClampedArray(savedBuffer.data),
  };
}
