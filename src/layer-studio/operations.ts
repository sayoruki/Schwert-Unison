import type { PixelBuffer, PixelRect } from '../pixel-editor/types.ts';
import { createPixelBuffer, normalizeRect } from '../pixel-editor/pixelEngine.ts';
import type { LayerBlendMode, StudioLayerRecord } from './types.ts';

function clampByte(n: number): number {
  if (n <= 0) return 0;
  if (n >= 255) return 255;
  return Math.round(n);
}

/**
 * Resolves the effective Z-order for a layer under a given direction key.
 */
export function resolveEffectiveZOrder(layer: StudioLayerRecord, directionKey: string): number {
  if (
    directionKey &&
    directionKey !== 'NONE' &&
    Object.prototype.hasOwnProperty.call(layer.directionalZOverrides, directionKey)
  ) {
    return layer.directionalZOverrides[directionKey];
  }
  return layer.zOrder;
}

/**
 * Sorts layers back-to-front (lowest effective Z-order first) for composition,
 * deterministically breaking ties by base zOrder and createdAt.
 */
export function sortLayersForDirection(
  layers: readonly StudioLayerRecord[],
  directionKey = 'NONE',
): StudioLayerRecord[] {
  return [...layers].sort((a, b) => {
    const za = resolveEffectiveZOrder(a, directionKey);
    const zb = resolveEffectiveZOrder(b, directionKey);
    if (za !== zb) return za - zb;
    if (a.zOrder !== b.zOrder) return a.zOrder - b.zOrder;
    return a.createdAt.localeCompare(b.createdAt);
  });
}

/**
 * Extracts a rectangular pixel region from a source layer buffer, preserving exact transparency
 * and computing exact canvas placement coordinates.
 */
export function extractPixelRegion(
  sourceBuffer: PixelBuffer,
  rawRect: PixelRect,
  options?: {
    sourcePosition?: { x: number; y: number };
    clearSourceRegion?: boolean;
  },
): {
  extractedBuffer: PixelBuffer;
  updatedSourceBuffer: PixelBuffer;
  extractedRect: PixelRect;
  canvasPosition: { x: number; y: number };
  nonTransparentPixelCount: number;
} {
  const clamped = normalizeRect(
    rawRect.x,
    rawRect.y,
    rawRect.x + rawRect.width - 1,
    rawRect.y + rawRect.height - 1,
    sourceBuffer.width,
    sourceBuffer.height,
  );

  if (!clamped) {
    throw new Error('Extraction rectangle must overlap at least 1 pixel of the source layer');
  }

  const extracted = createPixelBuffer(clamped.width, clamped.height);
  const updatedSource = createPixelBuffer(
    sourceBuffer.width,
    sourceBuffer.height,
    sourceBuffer.data,
  );

  let nonTransparentPixelCount = 0;

  for (let dy = 0; dy < clamped.height; dy += 1) {
    const sy = clamped.y + dy;
    for (let dx = 0; dx < clamped.width; dx += 1) {
      const sx = clamped.x + dx;
      const srcIdx = (sy * sourceBuffer.width + sx) * 4;
      const dstIdx = (dy * clamped.width + dx) * 4;
      const a = sourceBuffer.data[srcIdx + 3];
      if (a > 0) {
        nonTransparentPixelCount += 1;
      }
      extracted.data[dstIdx] = sourceBuffer.data[srcIdx];
      extracted.data[dstIdx + 1] = sourceBuffer.data[srcIdx + 1];
      extracted.data[dstIdx + 2] = sourceBuffer.data[srcIdx + 2];
      extracted.data[dstIdx + 3] = a;

      if (options?.clearSourceRegion) {
        updatedSource.data[srcIdx] = 0;
        updatedSource.data[srcIdx + 1] = 0;
        updatedSource.data[srcIdx + 2] = 0;
        updatedSource.data[srcIdx + 3] = 0;
      }
    }
  }

  const basePos = options?.sourcePosition ?? { x: 0, y: 0 };

  return {
    extractedBuffer: extracted,
    updatedSourceBuffer: updatedSource,
    extractedRect: clamped,
    canvasPosition: {
      x: basePos.x + clamped.x,
      y: basePos.y + clamped.y,
    },
    nonTransparentPixelCount,
  };
}

/**
 * Isolates or clears a rectangular mask region on a buffer copy without altering original blobs.
 */
export function applyMaskRectOperation(
  buffer: PixelBuffer,
  rawRect: PixelRect,
  mode: 'keep_inside' | 'clear_inside',
): PixelBuffer {
  const clamped = normalizeRect(
    rawRect.x,
    rawRect.y,
    rawRect.x + rawRect.width - 1,
    rawRect.y + rawRect.height - 1,
    buffer.width,
    buffer.height,
  );
  const out = createPixelBuffer(buffer.width, buffer.height, buffer.data);
  if (!clamped) {
    if (mode === 'keep_inside') {
      out.data.fill(0);
    }
    return out;
  }

  const maxX = clamped.x + clamped.width;
  const maxY = clamped.y + clamped.height;

  for (let y = 0; y < out.height; y += 1) {
    for (let x = 0; x < out.width; x += 1) {
      const inside = x >= clamped.x && x < maxX && y >= clamped.y && y < maxY;
      const shouldClear = mode === 'keep_inside' ? !inside : inside;
      if (shouldClear) {
        const idx = (y * out.width + x) * 4;
        out.data[idx] = 0;
        out.data[idx + 1] = 0;
        out.data[idx + 2] = 0;
        out.data[idx + 3] = 0;
      }
    }
  }

  return out;
}

function blendChannel(dst: number, src: number, mode: LayerBlendMode): number {
  const d = dst / 255;
  const s = src / 255;
  switch (mode) {
    case 'multiply':
      return clampByte(d * s * 255);
    case 'screen':
      return clampByte((1 - (1 - d) * (1 - s)) * 255);
    case 'overlay':
      return clampByte((d < 0.5 ? 2 * d * s : 1 - 2 * (1 - d) * (1 - s)) * 255);
    case 'normal':
    default:
      return src;
  }
}

/**
 * Composes layers back-to-front into an exact RGBA PixelBuffer of canvasDimensions,
 * honoring visibility, opacity, blendMode, direction-specific Z-order, cutoutRects, and pixel alignment.
 */
export function composeLayerBuffers(
  canvasWidth: number,
  canvasHeight: number,
  entries: ReadonlyArray<{ layer: StudioLayerRecord; buffer: PixelBuffer | null }>,
  directionKey = 'NONE',
): PixelBuffer {
  const out = createPixelBuffer(canvasWidth, canvasHeight);
  const byId = new Map<string, PixelBuffer | null>();
  for (const e of entries) {
    byId.set(e.layer.layerId, e.buffer);
  }

  const ordered = sortLayersForDirection(
    entries.map((e) => e.layer),
    directionKey,
  );

  for (const layer of ordered) {
    if (!layer.visible || layer.opacity <= 0) continue;
    const buf = byId.get(layer.layerId);
    if (!buf) continue;

    const layerOpacity = Math.max(0, Math.min(1, layer.opacity));
    const offsetX = Math.round(layer.position.x);
    const offsetY = Math.round(layer.position.y);
    const cutoutRects =
      layer.maskInfo.enabled && layer.maskInfo.mode === 'cutout_rect'
        ? layer.maskInfo.cutoutRects
        : [];

    for (let ly = 0; ly < buf.height; ly += 1) {
      const cy = offsetY + ly;
      if (cy < 0 || cy >= canvasHeight) continue;

      for (let lx = 0; lx < buf.width; lx += 1) {
        const cx = offsetX + lx;
        if (cx < 0 || cx >= canvasWidth) continue;

        if (
          cutoutRects.some(
            (rect) =>
              lx >= rect.x &&
              lx < rect.x + rect.width &&
              ly >= rect.y &&
              ly < rect.y + rect.height,
          )
        ) {
          continue;
        }

        const srcIdx = (ly * buf.width + lx) * 4;
        const rawA = buf.data[srcIdx + 3];
        if (rawA === 0) continue;

        const srcA = (rawA / 255) * layerOpacity;
        const dstIdx = (cy * canvasWidth + cx) * 4;
        const dstA = out.data[dstIdx + 3] / 255;

        const outA = srcA + dstA * (1 - srcA);
        if (outA <= 0) continue;

        const sr = dstA > 0 ? blendChannel(out.data[dstIdx], buf.data[srcIdx], layer.blendMode) : buf.data[srcIdx];
        const sg =
          dstA > 0
            ? blendChannel(out.data[dstIdx + 1], buf.data[srcIdx + 1], layer.blendMode)
            : buf.data[srcIdx + 1];
        const sb =
          dstA > 0
            ? blendChannel(out.data[dstIdx + 2], buf.data[srcIdx + 2], layer.blendMode)
            : buf.data[srcIdx + 2];

        const outR = (sr * srcA + out.data[dstIdx] * dstA * (1 - srcA)) / outA;
        const outG = (sg * srcA + out.data[dstIdx + 1] * dstA * (1 - srcA)) / outA;
        const outB = (sb * srcA + out.data[dstIdx + 2] * dstA * (1 - srcA)) / outA;

        out.data[dstIdx] = clampByte(outR);
        out.data[dstIdx + 1] = clampByte(outG);
        out.data[dstIdx + 2] = clampByte(outB);
        out.data[dstIdx + 3] = clampByte(outA * 255);
      }
    }
  }

  return out;
}

/**
 * Reassigns sequential base zOrder values matching orderedLayerIds (front-to-back or back-to-front).
 */
export function reorderLayersBySequence(
  layers: readonly StudioLayerRecord[],
  orderedIdsBackToFront: readonly string[],
  nowIso: string,
): StudioLayerRecord[] {
  const zById = new Map<string, number>();
  orderedIdsBackToFront.forEach((id, idx) => {
    zById.set(id, idx * 10);
  });
  let fallback = orderedIdsBackToFront.length * 10;
  return layers.map((layer) => {
    const nextZ = zById.get(layer.layerId);
    if (nextZ === undefined) {
      const assigned = fallback;
      fallback += 10;
      return { ...layer, zOrder: assigned, updatedAt: nowIso };
    }
    return { ...layer, zOrder: nextZ, updatedAt: nowIso };
  });
}

export function generateUniqueLayerId(base: string, existingLayers: readonly StudioLayerRecord[]): string {
  const existing = new Set(existingLayers.map((l) => l.layerId));
  const cleaned =
    base
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'layer';
  if (!existing.has(cleaned)) return cleaned;
  let suffix = 2;
  while (existing.has(`${cleaned}-${suffix}`)) {
    suffix += 1;
  }
  return `${cleaned}-${suffix}`;
}
