import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  DISPOSABLE_CAELIA_64_GROUND_ANCHOR,
  DISPOSABLE_PREVIEW_DIRECTIONS,
  PlaygroundCollisionConfigSchema,
  buildDisposableBuffersMap,
  buildDisposablePreviewCapabilityReport,
  buildPlaygroundRenderState,
  computePlaygroundCameraTransform,
  createDisposablePreviewFromBuffers,
  evaluateCharacterFootprint,
  isInMemoryPreviewBlobKey,
  parseDirectionLabelFromFilename,
  resolveDirectionFromMovementVector,
  resolveDisposablePreviewVisualFrame,
  stepCharacterMovement,
} from '../src/character-playground/index.ts';
import { DisposablePreviewPanel } from '../src/components/character-playground/DisposablePreviewPanel.tsx';
import { buildSmallRiversideHomesteadBlueprint } from '../src/environment-studio/index.ts';
import type { PixelBuffer } from '../src/pixel-editor/index.ts';

const SOURCE_PATH = path.resolve(
  process.cwd(),
  'public/assets/aistudio/caelia_vane_8_direction_turnaround_dc0e7b1a.png',
);
const EXPECTED_SOURCE_SHA256 =
  'dc0e7b1ab2ccc8680385c6044c42bdc670a2e53a7824f0af7e1e7824379577a8';

const QA_DIR = path.resolve(process.cwd(), 'qa/caelia-64-playground');

const EXPECTED_128_SHAS: Record<string, string> = {
  S: 'd4abc5a38838964fc4cd2619fb59aa25b39a1ba877962bf2cff565a85a632c37',
  SE: 'a9a259e95fa71717a778c2631f5b40ca61a4ae5a96685a393247b76fdf8e9230',
  E: '5656248a2fef73c3591ab1efd98fe649aa0848972348bbbc00805c2a255452a6',
  NE: '7cab6f06e218c68ff9554700716d4391d092aad2fdc787fb91a3f657d8e8b6c2',
  N: '41909b3d023e5d42629f654f46c692d36f786dbd7cdc976ab6f41fff7e2bf458',
  NW: '027c89a6f42947f3dea0fc285f8287b5266a0f1813aa6a3e0d58975096c614ff',
  W: '58dd27208fccfaf324928384d192135066002780469bff27589e842994fca14c',
  SW: '8458034fa3b360268377573c195958893f3a615eb01a378066201cc334cf6f62',
};

const EXPECTED_64_SHAS: Record<string, string> = {
  S: '7b228e9bba8dc16de0c286a1cbc7c6f739260868ac16b5a5be472130d57ee50f',
  SE: '4fb977b037166f4045500bfb16521634e06d73fe00792f2202a6a702ba8ed050',
  E: '108950bb13c555ed7737d1cc4f4203ccde233e840e24f1cbde0d28e54d76bdc3',
  NE: '54384f05b759b316bc0b7a6f905ed81847abd065397dc412ad260b6334740dca',
  N: '602974be0f15ea11998bfc5beed399b3e0d704ad92d500c6faff1a94ba728dd1',
  NW: '49383e714e3f7cfbdf41cd8d75a73fafe9e4df685fecb3d23957b5203ad64556',
  W: '725e22c64b3e5de6f2a9d45a807a39893d6cb7660412e4b5d02e7aaa1d87664c',
  SW: '54143665b38e86cfba01cbe78e6b8dba9255548156a7427155f7810ad9c89aee',
};

function decodeRgbaPng(buf: Buffer): {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  data: Uint8ClampedArray;
} {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!buf.subarray(0, 8).equals(sig)) throw new Error('Invalid PNG signature');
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
      else throw new Error(`Unsupported PNG filter ${filter}`);
    }
  }
  return { width, height, bitDepth, colorType, data: out };
}

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function loadQaPreview() {
  const entries = DISPOSABLE_PREVIEW_DIRECTIONS.map((dir) => {
    const fileName = `${dir}_64.png`;
    const filePath = path.join(QA_DIR, fileName);
    const bytes = fs.readFileSync(filePath);
    const decoded = decodeRgbaPng(bytes);
    const buffer: PixelBuffer = {
      width: decoded.width,
      height: decoded.height,
      data: decoded.data,
    };
    return {
      directionId: dir,
      fileName,
      sha256: sha256(bytes),
      byteLength: bytes.byteLength,
      buffer,
    };
  });
  return createDisposablePreviewFromBuffers({
    previewId: 'caelia-qa-test',
    label: 'Caelia 64×64 QA Preview (8/8)',
    groundAnchor: { ...DISPOSABLE_CAELIA_64_GROUND_ANCHOR },
    entries,
  });
}

describe('Caelia 64×64 Playground QA — Stages 1, 2 & 3', () => {
  it('Stage 1: preserves protected original and matches all 16 expected SHA-256 hashes and frozen M5 Fixture 5', () => {
    const srcBuf = fs.readFileSync(SOURCE_PATH);
    expect(sha256(srcBuf)).toBe(EXPECTED_SOURCE_SHA256);

    const src = decodeRgbaPng(srcBuf);
    expect(src.width).toBe(1024);
    expect(src.height).toBe(128);
    expect(src.bitDepth).toBe(8);
    expect(src.colorType).toBe(6);

    // Frozen M5 Rev 5.1 §7.2 & §8 Fixture 5 sampling check
    const sample = (dx: number) => Math.min(127, Math.max(0, Math.floor((dx + 0.5) / 0.5)));
    expect(sample(0)).toBe(1);
    expect(sample(1)).toBe(3);
    expect(sample(63)).toBe(127);

    for (let i = 0; i < DISPOSABLE_PREVIEW_DIRECTIONS.length; i += 1) {
      const dir = DISPOSABLE_PREVIEW_DIRECTIONS[i];
      const b128 = fs.readFileSync(path.join(QA_DIR, `${dir}_128.png`));
      const b64 = fs.readFileSync(path.join(QA_DIR, `${dir}_64.png`));
      expect(sha256(b128)).toBe(EXPECTED_128_SHAS[dir]);
      expect(sha256(b64)).toBe(EXPECTED_64_SHAS[dir]);

      const d128 = decodeRgbaPng(b128);
      const d64 = decodeRgbaPng(b64);
      expect(d128.width).toBe(128);
      expect(d128.height).toBe(128);
      expect(d128.bitDepth).toBe(8);
      expect(d128.colorType).toBe(6);
      expect(d64.width).toBe(64);
      expect(d64.height).toBe(64);
      expect(d64.bitDepth).toBe(8);
      expect(d64.colorType).toBe(6);

      // Binary alpha preserved & exact pixel match to inverse NN formula
      let semi = 0;
      for (let dy = 0; dy < 64; dy += 1) {
        for (let dx = 0; dx < 64; dx += 1) {
          const sx = sample(dx);
          const sy = sample(dy);
          const si = (sy * 128 + sx) * 4;
          const di = (dy * 64 + dx) * 4;
          expect(d64.data[di]).toBe(d128.data[si]);
          expect(d64.data[di + 1]).toBe(d128.data[si + 1]);
          expect(d64.data[di + 2]).toBe(d128.data[si + 2]);
          expect(d64.data[di + 3]).toBe(d128.data[si + 3]);
          if (d64.data[di + 3] > 0 && d64.data[di + 3] < 255) semi += 1;
        }
      }
      expect(semi).toBe(0);
    }
  });

  it('Stage 2: keeps global 32×48 default anchor untouched, isolates in-memory preview, and refuses to claim walk animation', () => {
    const globalDefault = PlaygroundCollisionConfigSchema.parse({});
    expect(globalDefault.groundAnchorX).toBe(16);
    expect(globalDefault.groundAnchorY).toBe(44);

    expect(parseDirectionLabelFromFilename('S_64.png')).toBe('S');
    expect(parseDirectionLabelFromFilename('NW_64.png')).toBe('NW');
    expect(parseDirectionLabelFromFilename('unknown.png')).toBeNull();

    const preview = loadQaPreview();
    expect(preview.groundAnchor).toEqual(DISPOSABLE_CAELIA_64_GROUND_ANCHOR);

    const buffers = buildDisposableBuffersMap(preview);
    expect(Object.keys(buffers)).toHaveLength(8);
    for (const key of Object.keys(buffers)) {
      expect(isInMemoryPreviewBlobKey(key)).toBe(true);
    }

    const cap = buildDisposablePreviewCapabilityReport(preview);
    expect(cap.capabilityLevel).toBe('level_3_directional');
    expect(cap.supportsDirectionalSwitching).toBe(true);
    expect(cap.supportsMovementTesting).toBe(true);
    expect(cap.supportsAnimationPlayback).toBe(false);
    expect(cap.availableAnimations).toEqual([]);
    expect(cap.availableDirections).toEqual([...DISPOSABLE_PREVIEW_DIRECTIONS]);
    expect(cap.missingDirections).toEqual([]);

    const emptyHtml = renderToStaticMarkup(
      createElement(DisposablePreviewPanel, {
        activePreview: null,
        onLoadPreview: () => {},
        onDiscardPreview: () => {},
      }),
    );
    expect(emptyHtml).toContain('In-Memory QA Preview');
    expect(emptyHtml).toContain('Load 8-Dir PNGs');
    expect(emptyHtml).not.toContain('>Discard<');

    const activeHtml = renderToStaticMarkup(
      createElement(DisposablePreviewPanel, {
        activePreview: preview,
        onLoadPreview: () => {},
        onDiscardPreview: () => {},
      }),
    );
    expect(activeHtml).toContain('Discard');
    expect(activeHtml).toContain('64×64');
    expect(activeHtml).toContain('Anchor (32, 57.5)');
  });

  it('Stage 3: displays all 8 independent 64×64 directions without mirroring/rotation or cross-direction leaks', () => {
    const preview = loadQaPreview();
    const seenKeys = new Set<string>();
    const seenShas = new Set<string>();

    for (const dir of DISPOSABLE_PREVIEW_DIRECTIONS) {
      const frame = resolveDisposablePreviewVisualFrame({
        preview,
        facingDirectionId: dir,
        isMoving: false,
      });
      expect(frame).not.toBeNull();
      expect(frame!.mode).toBe('directional_sprite');
      expect(frame!.activeDirectionId).toBe(dir);
      expect(frame!.naturalDimensions).toEqual({ width: 64, height: 64 });
      expect(frame!.flipX).toBe(false);
      expect(frame!.flipY).toBe(false);
      expect(frame!.offsetX).toBe(0);
      expect(frame!.offsetY).toBe(0);
      expect(frame!.animationTitle).toBeNull();
      expect(frame!.frameCount).toBeNull();
      expect(isInMemoryPreviewBlobKey(frame!.sourceBlobSha256)).toBe(true);
      expect(seenKeys.has(frame!.sourceBlobSha256)).toBe(false);
      seenKeys.add(frame!.sourceBlobSha256);

      const slotSha = preview.slots[dir]!.sha256;
      expect(seenShas.has(slotSha)).toBe(false);
      seenShas.add(slotSha);
    }

    // Unknown direction never fabricates or substitutes another direction
    expect(
      resolveDisposablePreviewVisualFrame({
        preview,
        facingDirectionId: 'INVALID',
        isMoving: false,
      }),
    ).toBeNull();
  });

  it('Stage 3: verifies 8-dir movement vectors, no walk-frame synthesis, collision, camera zooms, depth sort & elevation on unchanged Homestead baseline', () => {
    const preview = loadQaPreview();
    const baseline = buildSmallRiversideHomesteadBlueprint();
    const emptyLookup = {
      terrainSetsByRevisionId: {},
      objectsByRevisionId: {},
      structuresByRevisionId: {},
    };
    const spawn = baseline.spawnPoints[0] ?? {
      worldX: 304,
      worldY: 368,
      elevationTier: 0,
      facingDirection: 'S',
    };
    const collision = PlaygroundCollisionConfigSchema.parse({
      groundAnchorX: DISPOSABLE_CAELIA_64_GROUND_ANCHOR.groundAnchorX,
      groundAnchorY: DISPOSABLE_CAELIA_64_GROUND_ANCHOR.groundAnchorY,
    });

    // All 8 WASD/arrow vectors map accurately to all 8 directions
    const vectors: Array<[number, number, string]> = [
      [0, 1, 'S'],
      [1, 1, 'SE'],
      [1, 0, 'E'],
      [1, -1, 'NE'],
      [0, -1, 'N'],
      [-1, -1, 'NW'],
      [-1, 0, 'W'],
      [-1, 1, 'SW'],
    ];
    for (const [dx, dy, expectedDir] of vectors) {
      const resolved = resolveDirectionFromMovementVector({
        dx,
        dy,
        availableDirections: DISPOSABLE_PREVIEW_DIRECTIONS,
        currentDirectionId: 'S',
      });
      expect(resolved).toBe(expectedDir);

      const moveFrame = resolveDisposablePreviewVisualFrame({
        preview,
        facingDirectionId: expectedDir,
        isMoving: true,
      });
      expect(moveFrame!.animationTitle).toBeNull();
      expect(moveFrame!.frameCount).toBeNull();
      expect(moveFrame!.notice).toContain('without synthesizing walk frames');
    }

    // Spawn ground-contact & step movement check
    const spawnEval = evaluateCharacterFootprint({
      revision: baseline,
      lookup: emptyLookup,
      worldX: spawn.worldX,
      worldY: spawn.worldY,
      collision,
    });
    expect(spawnEval.walkable).toBe(true);

    const stepRes = stepCharacterMovement({
      revision: baseline,
      lookup: emptyLookup,
      movement: {
        worldX: spawn.worldX,
        worldY: spawn.worldY,
        elevationTier: spawn.elevationTier,
        elevationPx: spawn.elevationTier * 16,
        speedPxPerSec: 120,
        testingEnabled: true,
        paused: false,
        facingDirectionId: 'S',
        isMoving: false,
      },
      collision,
      inputVector: { dx: 1, dy: 0 },
      deltaSeconds: 0.1,
      availableDirections: DISPOSABLE_PREVIEW_DIRECTIONS,
    });
    expect(stepRes.movement.facingDirectionId).toBe('E');
    expect(stepRes.movement.worldX).toBeGreaterThan(spawn.worldX);
    expect(stepRes.movement.isMoving).toBe(true);

    // Camera zoom stability across 0.5x, 1x, 1.5x, 2x, 3x, 4x
    const mapW = baseline.gridConfig.columns * baseline.gridConfig.tileWidth;
    const mapH = baseline.gridConfig.rows * baseline.gridConfig.tileHeight;
    for (const zoom of [0.5, 1, 1.5, 2, 3, 4]) {
      const cam = computePlaygroundCameraTransform({
        camera: {
          mode: 'follow',
          zoom,
          freeCenterX: spawn.worldX,
          freeCenterY: spawn.worldY,
          smoothFollow: false,
          clampToMapBounds: true,
        },
        characterWorldX: spawn.worldX,
        characterWorldY: spawn.worldY,
        characterElevationPx: 0,
        mapWidthPx: mapW,
        mapHeightPx: mapH,
        viewportWidth: 960,
        viewportHeight: 540,
      });
      expect(cam.zoom).toBe(zoom);
      expect(Math.round(64 * zoom)).toBe(64 * zoom);
      expect(Number.isInteger(cam.panX)).toBe(true);
      expect(Number.isInteger(cam.panY)).toBe(true);
    }

    // Depth sorting & elevation rendering integrity
    const renderTier0 = buildPlaygroundRenderState({
      revision: baseline,
      lookup: emptyLookup,
      viewport: null,
      movement: { ...stepRes.movement, elevationTier: 0, elevationPx: 0 },
      collision,
      visualDimensions: { width: 64, height: 64 },
      actorLabel: preview.label,
    });
    const renderTier1 = buildPlaygroundRenderState({
      revision: baseline,
      lookup: emptyLookup,
      viewport: null,
      movement: { ...stepRes.movement, elevationTier: 1, elevationPx: 16 },
      collision,
      visualDimensions: { width: 64, height: 64 },
      actorLabel: preview.label,
    });
    expect(renderTier0.depthDebug.characterCommandIndex).toBeGreaterThanOrEqual(0);
    expect(renderTier0.depthDebug.sortKey.elevationTier).toBe(0);
    expect(renderTier1.depthDebug.sortKey.elevationTier).toBe(1);
    expect(renderTier1.depthDebug.worldGroundY).toBe(stepRes.movement.worldY);

    // Collision boundary clamping against negative/off-map movement
    const clampedRes = stepCharacterMovement({
      revision: baseline,
      lookup: emptyLookup,
      movement: {
        ...stepRes.movement,
        worldX: 0,
        worldY: 0,
      },
      collision,
      inputVector: { dx: -1, dy: -1 },
      deltaSeconds: 0.1,
      availableDirections: DISPOSABLE_PREVIEW_DIRECTIONS,
    });
    expect(clampedRes.movement.worldX).toBeGreaterThanOrEqual(0);
    expect(clampedRes.movement.worldY).toBeGreaterThanOrEqual(0);
  });
});
