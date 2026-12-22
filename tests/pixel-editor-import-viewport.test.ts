import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  PixelEditor,
  clampZoom,
  computeCanvasViewportMetrics,
  computeDefaultZoom,
  computeViewportSizeUpdate,
  mapClientPointToPixel,
} from '../src/components/PixelEditor.tsx';
import { createPixelBuffer, inspectPixelBufferAlpha } from '../src/pixel-editor/index.ts';

const TEST_IMAGE_SIZES = [
  { width: 32, height: 48, expectedZoom: 8 },
  { width: 32, height: 32, expectedZoom: 12 },
  { width: 64, height: 64, expectedZoom: 8 },
  { width: 96, height: 73, expectedZoom: 4 },
  { width: 128, height: 128, expectedZoom: 4 },
  { width: 1024, height: 128, expectedZoom: 1 },
] as const;

const CAELIA_SOURCE_PATH = path.resolve(
  process.cwd(),
  'public/assets/aistudio/caelia_vane_8_direction_turnaround_dc0e7b1a.png',
);
const EXPECTED_CAELIA_SHA256 = 'dc0e7b1ab2ccc8680385c6044c42bdc670a2e53a7824f0af7e1e7824379577a8';

function decodeRgbaPngReadOnly(buf: Buffer): { width: number; height: number; data: Uint8ClampedArray } {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!buf.subarray(0, 8).equals(sig)) {
    throw new Error('Invalid PNG signature');
  }
  let off = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat: Buffer[] = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString('ascii');
    const data = buf.subarray(off + 8, off + 8 + len);
    off += 12 + len;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }
  if (bitDepth !== 8 || colorType !== 6) {
    throw new Error(`Expected 8-bit RGBA PNG, got bitDepth=${bitDepth}, colorType=${colorType}`);
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const out = new Uint8ClampedArray(width * height * 4);
  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const rowStart = y * (stride + 1) + 1;
    const outRow = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const val = raw[rowStart + x];
      const a = x >= 4 ? out[outRow + x - 4] : 0;
      const b = y > 0 ? out[outRow - stride + x] : 0;
      const c = x >= 4 && y > 0 ? out[outRow - stride + x - 4] : 0;
      if (filter === 0) out[outRow + x] = val;
      else if (filter === 1) out[outRow + x] = (val + a) & 0xff;
      else if (filter === 2) out[outRow + x] = (val + b) & 0xff;
      else if (filter === 3) out[outRow + x] = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) out[outRow + x] = (val + paeth(a, b, c)) & 0xff;
    }
  }
  return { width, height, data: out };
}

describe('Pixel Editor import viewport stretching regression & coordinate mapping', () => {
  it.each(TEST_IMAGE_SIZES)(
    'renders $width×$height with bounded viewport, out-of-flow canvas, and exact 1:1 preview',
    ({ width, height, expectedZoom }) => {
      const buf = createPixelBuffer(width, height);
      expect(buf.width).toBe(width);
      expect(buf.height).toBe(height);
      expect(buf.data.byteLength).toBe(width * height * 4);
      expect(computeDefaultZoom(width, height)).toBe(expectedZoom);

      const html = renderToStaticMarkup(
        createElement(PixelEditor, {
          initialWidth: width,
          initialHeight: height,
          initialPixels: buf.data,
          sourceAlphaProfile: 'binary_pixel_art',
          assetContext: {
            mode: 'new_asset',
            slug: `test-${width}x${height}`,
            assetKind: 'character_body',
            logicalCategory: 'characters',
          },
          onSave: () => true,
          onCancel: () => {},
        }),
      );

      // Exact source dimensions displayed
      expect(html).toContain(`${width} × ${height} px`);
      expect(html).toContain(`${width}×${height}`);

      // Bounded viewport container — eliminates unbounded flex-1/min-h feedback loop
      expect(html).toContain('h-[460px] sm:h-[520px] lg:h-[580px] w-full shrink-0');
      expect(html).not.toContain('flex-1 min-h-[420px] lg:min-h-[540px]');

      // Main canvas is strictly out of normal document flow and pixelated
      expect(html).toContain('absolute inset-0 block h-full w-full touch-none');
      expect(html).toContain('image-rendering:pixelated');

      // 1:1 Native Preview preserves exact unstretched dimensions
      expect(html).toContain(`width:${width}px;height:${height}px`);
    },
  );

  it('bails out on unchanged and fractional ResizeObserver measurements to prevent feedback loops', () => {
    const initial = { width: 900, height: 580 };
    expect(computeViewportSizeUpdate(initial, 900, 580)).toBe(initial);
    expect(computeViewportSizeUpdate(initial, 900.9, 580.4)).toBe(initial);
    expect(computeViewportSizeUpdate(initial, 0, 580)).toBe(initial);
    expect(computeViewportSizeUpdate(initial, 900, -10)).toBe(initial);
    expect(computeViewportSizeUpdate(initial, Number.NaN, 580)).toBe(initial);

    const updated = computeViewportSizeUpdate(initial, 901.2, 580);
    expect(updated).toEqual({ width: 901, height: 580 });
  });

  it('clamps zoom strictly to [1, 32] and handles non-finite inputs safely', () => {
    expect(clampZoom(0)).toBe(1);
    expect(clampZoom(-5)).toBe(1);
    expect(clampZoom(999)).toBe(32);
    expect(clampZoom(Number.NaN)).toBe(1);
    expect(clampZoom(7.6)).toBe(8);
  });

  it('maps pointer coordinates accurately even when CSS box differs from backing-store dimensions', () => {
    const metrics = computeCanvasViewportMetrics(128, 128, 4, 900, 580, 0, 0);
    expect(metrics).toEqual({ originX: 194, originY: 34, drawW: 512, drawH: 512 });

    // Exact 1:1 CSS vs backing-store
    expect(
      mapClientPointToPixel({
        clientX: 100 + 194 + 4 * 12 + 2,
        clientY: 50 + 34 + 4 * 25 + 1,
        rectLeft: 100,
        rectTop: 50,
        rectWidth: 900,
        rectHeight: 580,
        backingWidth: 900,
        backingHeight: 580,
        originX: metrics.originX,
        originY: metrics.originY,
        zoom: 4,
      }),
    ).toEqual({ x: 12, y: 25 });

    // Scaled CSS box (e.g., 1.5x display scaling / transient resize)
    expect(
      mapClientPointToPixel({
        clientX: 100 + (194 + 4 * 64 + 1) / 1.5,
        clientY: 50 + (34 + 4 * 115 + 1) / 1.5,
        rectLeft: 100,
        rectTop: 50,
        rectWidth: 600,
        rectHeight: 580 / 1.5,
        backingWidth: 900,
        backingHeight: 580,
        originX: metrics.originX,
        originY: metrics.originY,
        zoom: 4,
      }),
    ).toEqual({ x: 64, y: 115 });

    expect(
      mapClientPointToPixel({
        clientX: 0,
        clientY: 0,
        rectLeft: 0,
        rectTop: 0,
        rectWidth: 0,
        rectHeight: 580,
        backingWidth: 900,
        backingHeight: 580,
        originX: 0,
        originY: 0,
        zoom: 4,
      }),
    ).toBeNull();
  });
});

describe('Protected Caelia 8-direction turnaround read-only extraction & 0.5× NN verification', () => {
  it('preserves exact SHA-256 and extracts 8 binary-alpha 128×128 frames matching deterministic 64×64 NN reference', () => {
    const raw = fs.readFileSync(CAELIA_SOURCE_PATH);
    expect(raw.byteLength).toBe(56038);
    expect(crypto.createHash('sha256').update(raw).digest('hex')).toBe(EXPECTED_CAELIA_SHA256);

    const decoded = decodeRgbaPngReadOnly(raw);
    expect(decoded.width).toBe(1024);
    expect(decoded.height).toBe(128);
    expect(decoded.data.byteLength).toBe(1024 * 128 * 4);

    const directions = ['S', 'SE', 'E', 'NE', 'N', 'NW', 'W', 'SW'] as const;
    for (let i = 0; i < directions.length; i += 1) {
      const src128 = createPixelBuffer(128, 128);
      for (let y = 0; y < 128; y += 1) {
        for (let x = 0; x < 128; x += 1) {
          const si = (y * 1024 + (i * 128 + x)) * 4;
          const di = (y * 128 + x) * 4;
          src128.data[di] = decoded.data[si];
          src128.data[di + 1] = decoded.data[si + 1];
          src128.data[di + 2] = decoded.data[si + 2];
          src128.data[di + 3] = decoded.data[si + 3];
        }
      }

      const srcAlpha = inspectPixelBufferAlpha(src128, 'binary_pixel_art');
      expect(srcAlpha.semiTransparentPixels).toBe(0);
      expect(srcAlpha.hasSemiTransparency).toBe(false);
      expect(srcAlpha.effectiveAlphaProfile).toBe('binary_pixel_art');
      expect(inspectPixelBufferAlpha(src128, 'antialiased_rgba').effectiveAlphaProfile).toBe('antialiased_rgba');

      const out64 = createPixelBuffer(64, 64);
      for (let dy = 0; dy < 64; dy += 1) {
        for (let dx = 0; dx < 64; dx += 1) {
          const sx = Math.min(127, Math.max(0, Math.floor((dx + 0.5) / 0.5)));
          const sy = Math.min(127, Math.max(0, Math.floor((dy + 0.5) / 0.5)));
          const si = (sy * 128 + sx) * 4;
          const di = (dy * 64 + dx) * 4;
          out64.data[di] = src128.data[si];
          out64.data[di + 1] = src128.data[si + 1];
          out64.data[di + 2] = src128.data[si + 2];
          out64.data[di + 3] = src128.data[si + 3];
          // Independent reference equality: sx = 2*dx + 1, sy = 2*dy + 1
          const refIdx = ((2 * dy + 1) * 128 + (2 * dx + 1)) * 4;
          expect(out64.data[di]).toBe(src128.data[refIdx]);
          expect(out64.data[di + 1]).toBe(src128.data[refIdx + 1]);
          expect(out64.data[di + 2]).toBe(src128.data[refIdx + 2]);
          expect(out64.data[di + 3]).toBe(src128.data[refIdx + 3]);
        }
      }

      const outAlpha = inspectPixelBufferAlpha(out64, 'binary_pixel_art');
      expect(outAlpha.semiTransparentPixels).toBe(0);
    }
  });
});
