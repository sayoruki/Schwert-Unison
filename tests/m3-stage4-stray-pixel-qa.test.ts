import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createStudioServerApp } from '../server.ts';
import {
  DEFAULT_LAYER_QA_CONFIG,
  type LayerProjectRecord,
  type StudioLayerRecord,
  classifyIsolatedPixelsForLayer,
  evaluateLayerProjectQA,
} from '../src/layer-studio/index.ts';
import { decodePngBytesNode, encodePixelBufferToPngNode } from '../src/layer-studio/pngNode.ts';
import { createPixelBuffer, setPixelRaw } from '../src/pixel-editor/index.ts';
import { createLocalStorageAdapters, resolveStorageConfig } from '../src/storage/index.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeLayer(
  id: string,
  dims: { width: number; height: number },
  overrides: Omit<Partial<StudioLayerRecord>, 'provenance' | 'maskInfo'> & {
    provenance?: Partial<StudioLayerRecord['provenance']>;
    maskInfo?: Partial<StudioLayerRecord['maskInfo']>;
  } = {},
): StudioLayerRecord {
  const now = '2026-06-01T10:00:00.000Z';
  const base: StudioLayerRecord = {
    layerId: id,
    name: id,
    logicalCategory: 'props_and_objects',
    technicalLayerType: 'manual_paint',
    visible: true,
    opacity: 1,
    blendMode: 'normal',
    zOrder: 0,
    directionalZOverrides: {},
    position: { x: 0, y: 0 },
    alignment: { anchorX: 0, anchorY: 0, snapToGrid: true },
    canvasDimensions: dims,
    pixelDimensions: dims,
    alphaProfile: 'binary_pixel_art',
    parentLayerId: null,
    attachments: [],
    maskInfo: { enabled: false, mode: 'none', cutoutRects: [] },
    reconstructionStatus: 'not_needed',
    workingBlobSha256: null,
    provenance: {
      sourceAssetId: null,
      sourceVersionId: null,
      parentVersionId: null,
      rootOriginalVersionId: null,
      derivationOperation: 'upload',
      sourceRegion: null,
      reconstructedRegions: [],
      intentionalCutouts: [],
      intentionalDetails: [],
      sourceBlobSha256: null,
      persistedAssetId: null,
      persistedVersionId: null,
      persistedBlobRole: null,
    },
    notes: '',
    createdAt: now,
    updatedAt: now,
  };
  return {
    ...base,
    ...overrides,
    provenance: {
      ...base.provenance,
      ...(overrides.provenance ?? {}),
    },
    maskInfo: {
      ...base.maskInfo,
      ...(overrides.maskInfo ?? {}),
    },
  };
}

function makeProject(
  dims: { width: number; height: number },
  layers: StudioLayerRecord[],
  overrides: Partial<LayerProjectRecord> = {},
): LayerProjectRecord {
  const now = '2026-06-01T10:00:00.000Z';
  return {
    projectId: 'lproj-stray-qa',
    title: 'Stray Pixel QA Suite',
    sourceAssetId: null,
    sourceVersionId: null,
    canvasDimensions: dims,
    activeDirectionKey: 'NONE',
    declaredDirections: ['NONE'],
    layers,
    qaReport: null,
    editorialStatus: 'PENDING',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function paintBlock(
  buf: ReturnType<typeof createPixelBuffer>,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  rgba = { r: 80, g: 160, b: 220, a: 255 },
) {
  for (let y = ry; y < ry + rh; y += 1) {
    for (let x = rx; x < rx + rw; x += 1) {
      setPixelRaw(buf, x, y, rgba);
    }
  }
}

describe('M3 Stage 4 — Targeted Stray-Pixel QA Regression Suite', () => {
  it('1. Sparse artwork (< 12 active pixels) is not penalized when legitimately sparse, while still detecting strays next to a small cohesive shape', () => {
    // 1a. Connected 7-pixel minimalist rune -> PASS
    const runeBuf = createPixelBuffer(16, 16);
    for (const [x, y] of [
      [7, 4],
      [7, 5],
      [7, 6],
      [7, 7],
      [6, 5],
      [8, 5],
      [7, 8],
    ]) {
      setPixelRaw(runeBuf, x, y, { r: 240, g: 200, b: 70, a: 255 });
    }
    const runeReport = evaluateLayerProjectQA({
      project: makeProject({ width: 16, height: 16 }, [makeLayer('rune', { width: 16, height: 16 })]),
      buffersByLayerId: { rune: runeBuf },
    });
    expect(runeReport.overallStatus).toBe('PASS');

    // 1b. Sparse 5-pixel constellation motif (< 12 px, no cohesive body) -> PASS
    const constellationBuf = createPixelBuffer(16, 16);
    for (const [x, y] of [
      [2, 3],
      [6, 2],
      [11, 5],
      [4, 10],
      [12, 12],
    ]) {
      setPixelRaw(constellationBuf, x, y, { r: 255, g: 245, b: 170, a: 255 });
    }
    const sparseReport = evaluateLayerProjectQA({
      project: makeProject({ width: 16, height: 16 }, [
        makeLayer('constellation', { width: 16, height: 16 }),
      ]),
      buffersByLayerId: { constellation: constellationBuf },
    });
    expect(sparseReport.overallStatus).toBe('PASS');

    // 1c. Small 3x3 (9 px) cohesive sprite + 1 detached accidental stray (10 < 12 total) -> WARN
    const microSpriteWithStray = createPixelBuffer(16, 16);
    paintBlock(microSpriteWithStray, 2, 2, 3, 3);
    setPixelRaw(microSpriteWithStray, 14, 13, { r: 255, g: 40, b: 40, a: 255 });
    const microReport = evaluateLayerProjectQA({
      project: makeProject({ width: 16, height: 16 }, [
        makeLayer('micro', { width: 16, height: 16 }),
      ]),
      buffersByLayerId: { micro: microSpriteWithStray },
    });
    expect(microReport.overallStatus).toBe('WARN');
    expect(microReport.findings.some((f) => f.code === 'STRAY_ISOLATED_PIXELS')).toBe(true);
  });

  it('2. One to three undeclared isolated pixels generate WARN findings', () => {
    for (const strayCoords of [
      [[18, 18]],
      [
        [18, 18],
        [20, 4],
      ],
      [
        [18, 18],
        [20, 4],
        [3, 20],
      ],
    ]) {
      const buf = createPixelBuffer(24, 24);
      paintBlock(buf, 6, 6, 8, 8);
      for (const [x, y] of strayCoords) {
        setPixelRaw(buf, x, y, { r: 255, g: 80, b: 80, a: 255 });
      }
      const report = evaluateLayerProjectQA({
        project: makeProject({ width: 24, height: 24 }, [
          makeLayer('shield', { width: 24, height: 24 }),
        ]),
        buffersByLayerId: { shield: buf },
      });
      expect(report.overallStatus).toBe('WARN');
      const finding = report.findings.find((f) => f.code === 'STRAY_ISOLATED_PIXELS');
      expect(finding?.severity).toBe('WARN');
      expect(finding?.details?.undeclaredCount).toBe(strayCoords.length);
    }
  });

  it('3. More than three isolated pixels without intentional declarations are NOT automatically accepted as intentional', () => {
    const buf = createPixelBuffer(32, 32);
    paintBlock(buf, 8, 8, 10, 10);
    // 6 scattered isolated pixels with no pattern or declaration
    for (const [x, y] of [
      [1, 1],
      [27, 2],
      [3, 28],
      [29, 25],
      [22, 4],
      [2, 16],
    ]) {
      setPixelRaw(buf, x, y, { r: 255, g: 220, b: 90, a: 255 });
    }
    const report = evaluateLayerProjectQA({
      project: makeProject({ width: 32, height: 32 }, [
        makeLayer('undeclared-many', { width: 32, height: 32 }),
      ]),
      buffersByLayerId: { 'undeclared-many': buf },
    });
    expect(report.overallStatus).toBe('MANUAL_REVIEW_REQUIRED');
    const finding = report.findings.find((f) => f.code === 'STRAY_ISOLATED_PIXELS');
    expect(finding?.severity).toBe('MANUAL_REVIEW_REQUIRED');
    expect(finding?.details?.undeclaredCount).toBe(6);

    // When manualReviewThreshold is disabled in qaConfig, still warns rather than silently passing
    const warnOnlyReport = evaluateLayerProjectQA({
      project: makeProject(
        { width: 32, height: 32 },
        [makeLayer('undeclared-many', { width: 32, height: 32 })],
        {
          qaConfig: { ...DEFAULT_LAYER_QA_CONFIG, manualReviewThreshold: null },
        },
      ),
      buffersByLayerId: { 'undeclared-many': buf },
    });
    expect(warnOnlyReport.overallStatus).toBe('WARN');
  });

  it('4. Explicitly declared intentional sparkles/details and configurable QA allowances suppress approved pixels while catching undeclared pixels outside scope', async () => {
    const buf = createPixelBuffer(32, 32);
    paintBlock(buf, 6, 12, 8, 12); // wand shaft
    // 6 sparkle pixels inside (16..28, 2..14)
    for (const [x, y] of [
      [18, 4],
      [22, 3],
      [26, 6],
      [19, 9],
      [24, 11],
      [27, 13],
    ]) {
      setPixelRaw(buf, x, y, { r: 190, g: 245, b: 255, a: 255 });
    }

    // Declared sparkles inside rect -> PASS + INTENTIONAL_DETAIL_VERIFIED
    const declaredLayer = makeLayer('wand-sparkles', { width: 32, height: 32 }, {
      provenance: {
        intentionalDetails: [
          {
            detailId: 'det-magic-sparkles',
            kind: 'sparkles',
            directionKey: 'ALL',
            rect: { x: 16, y: 2, width: 14, height: 13 },
            reason: 'Floating frost sparkles around wand head',
          },
        ],
      },
    });
    const declaredReport = evaluateLayerProjectQA({
      project: makeProject({ width: 32, height: 32 }, [declaredLayer]),
      buffersByLayerId: { 'wand-sparkles': buf },
    });
    expect(declaredReport.overallStatus).toBe('PASS');
    expect(declaredReport.findings.some((f) => f.code === 'INTENTIONAL_DETAIL_VERIFIED')).toBe(
      true,
    );

    // Add 1 genuine stray pixel OUTSIDE the declared sparkle rect -> caught as WARN
    setPixelRaw(buf, 2, 29, { r: 255, g: 0, b: 120, a: 255 });
    const outsideReport = evaluateLayerProjectQA({
      project: makeProject({ width: 32, height: 32 }, [declaredLayer]),
      buffersByLayerId: { 'wand-sparkles': buf },
    });
    expect(outsideReport.overallStatus).toBe('WARN');
    expect(
      outsideReport.findings.find((f) => f.code === 'STRAY_ISOLATED_PIXELS')?.details
        ?.undeclaredCount,
    ).toBe(1);

    // Configurable allowance persisted via live Express PATCH + POST /qa
    const dir = makeTempDir('rpg-m3s4-qa-cfg-');
    const config = resolveStorageConfig({
      RPG_EXECUTION_MODE: 'local',
      RPG_STORAGE_BACKEND: 'local_sqlite_fs',
      RPG_LOCAL_SQLITE_PATH: path.join(dir, 'library.db'),
      RPG_LOCAL_BLOB_DIR: path.join(dir, 'blobs'),
      RPG_LOCAL_CHECKPOINTS_DIR: path.join(dir, 'checkpoints'),
    });
    const bundle = createLocalStorageAdapters(config);
    const app = createStudioServerApp({ studioBundle: bundle });
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      const projRes = await (
        await fetch(`${baseUrl}/api/layer-studio/projects`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: 'Allowance Persistence Test', width: 32, height: 32 }),
        })
      ).json();
      const pngBytes = encodePixelBufferToPngNode(buf);
      await fetch(
        `${baseUrl}/api/layer-studio/projects/${projRes.project.projectId}/layers/${projRes.project.layers[0].layerId}/pixels`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pngBase64: Buffer.from(pngBytes).toString('base64') }),
        },
      );

      // Without allowance, 7 undeclared sparkles/strays require manual review
      const qaBefore = await (
        await fetch(`${baseUrl}/api/layer-studio/projects/${projRes.project.projectId}/qa`, {
          method: 'POST',
        })
      ).json();
      expect(qaBefore.qaReport.overallStatus).toBe('MANUAL_REVIEW_REQUIRED');

      // Persist explicit allowance via PATCH, then re-run QA
      const patchRes = await fetch(
        `${baseUrl}/api/layer-studio/projects/${projRes.project.projectId}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            qaConfig: {
              strayPixelMode: 'standard',
              maxAllowedIsolatedPixels: 8,
              allowanceReason: 'VFX sparkle burst sprite allowance',
            },
          }),
        },
      );
      expect(patchRes.status).toBe(200);

      const qaAfter = await (
        await fetch(`${baseUrl}/api/layer-studio/projects/${projRes.project.projectId}/qa`, {
          method: 'POST',
        })
      ).json();
      expect(qaAfter.qaReport.overallStatus).toBe('PASS');
      expect(
        qaAfter.qaReport.findings.some(
          (f: { code: string }) => f.code === 'CONFIGURED_QA_ALLOWANCE_APPLIED',
        ),
      ).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      bundle.close();
    }
  });

  it('5. Intentional dithering patterns (checkerboard & 2px Bayer lattice fade) pass without false defects unless strict mode is enabled', () => {
    const buf = createPixelBuffer(24, 24);
    // Solid cloak core
    paintBlock(buf, 4, 2, 16, 6);
    // Row y=8..9: 50% checkerboard transition (diagonal 8-neighbors)
    for (let y = 8; y <= 9; y += 1) {
      for (let x = 4; x < 20; x += 1) {
        if ((x + y) % 2 === 0) {
          setPixelRaw(buf, x, y, { r: 65, g: 50, b: 120, a: 255 });
        }
      }
    }
    // Rows y=11, 13: 25% sparse Bayer 2px-lattice dithering
    for (const y of [11, 13]) {
      for (let x = 4; x < 20; x += 2) {
        setPixelRaw(buf, x, y, { r: 65, g: 50, b: 120, a: 255 });
      }
    }

    const layer = makeLayer('cloak-dither', { width: 24, height: 24 });
    const analysis = classifyIsolatedPixelsForLayer(buf, layer, 'NONE', DEFAULT_LAYER_QA_CONFIG);
    expect(analysis.countsByCategory.dithering_pattern).toBeGreaterThan(0);
    expect(analysis.undeclaredSuspicious).toHaveLength(0);

    const report = evaluateLayerProjectQA({
      project: makeProject({ width: 24, height: 24 }, [layer]),
      buffersByLayerId: { 'cloak-dither': buf },
    });
    expect(report.overallStatus).toBe('PASS');

    // Strict mode flags even pattern pixels when not explicitly declared
    const strictReport = evaluateLayerProjectQA({
      project: makeProject({ width: 24, height: 24 }, [layer], {
        qaConfig: { ...DEFAULT_LAYER_QA_CONFIG, strayPixelMode: 'strict' },
      }),
      buffersByLayerId: { 'cloak-dither': buf },
    });
    expect(strictReport.overallStatus).toBe('MANUAL_REVIEW_REQUIRED');
  });

  it('6. Legitimate foliage patterns (leaf clusters + perimeter leaf tips & dappled pockets) pass cleanly', () => {
    const buf = createPixelBuffer(28, 28);
    // Multi-pixel leaf canopy clusters with a 3px dappled pocket between left (8..11) and right (15..19)
    paintBlock(buf, 8, 8, 4, 5, { r: 45, g: 135, b: 55, a: 255 });
    paintBlock(buf, 15, 7, 5, 6, { r: 55, g: 155, b: 65, a: 255 });
    paintBlock(buf, 10, 15, 7, 4, { r: 40, g: 120, b: 50, a: 255 });
    // Dappled canopy pocket pixel & outer 1px leaf tips around the canopy perimeter
    for (const [x, y] of [
      [13, 10], // dappled interior pocket between left x=11 and right x=15
      [9, 6],
      [11, 6],
      [16, 5],
      [21, 9],
      [6, 11],
      [18, 16],
    ]) {
      setPixelRaw(buf, x, y, { r: 95, g: 195, b: 85, a: 255 });
    }

    const layer = makeLayer('oak-canopy', { width: 28, height: 28 });
    const analysis = classifyIsolatedPixelsForLayer(buf, layer, 'NONE', DEFAULT_LAYER_QA_CONFIG);
    expect(analysis.countsByCategory.foliage_fringe).toBeGreaterThanOrEqual(6);
    expect(analysis.undeclaredSuspicious).toHaveLength(0);

    const report = evaluateLayerProjectQA({
      project: makeProject({ width: 28, height: 28 }, [layer]),
      buffersByLayerId: { 'oak-canopy': buf },
    });
    expect(report.overallStatus).toBe('PASS');
  });

  it('7. Genuine stray pixels (including 1–2 stray clicks near a smooth edge) are caught reliably', () => {
    const buf = createPixelBuffer(24, 24);
    paintBlock(buf, 6, 6, 10, 10);
    // 1 stray pixel 2px away from the smooth right edge + 1 far corner stray
    setPixelRaw(buf, 17, 10, { r: 200, g: 50, b: 50, a: 255 });
    setPixelRaw(buf, 1, 2, { r: 200, g: 50, b: 50, a: 255 });

    const report = evaluateLayerProjectQA({
      project: makeProject({ width: 24, height: 24 }, [
        makeLayer('genuine-strays', { width: 24, height: 24 }),
      ]),
      buffersByLayerId: { 'genuine-strays': buf },
    });
    expect(report.overallStatus).toBe('WARN');
    expect(
      report.findings.find((f) => f.code === 'STRAY_ISOLATED_PIXELS')?.details?.undeclaredCount,
    ).toBe(2);
  });

  it('8. Existing Caelia-style pixel-art behavior passes cleanly on untouched Caelia PNGs and detects added stray specks', () => {
    const caeliaDir = path.resolve(process.cwd(), 'public/assets/aistudio');

    // Read-only evaluation of Caelia 8-direction binary turnaround sheet (1024x128)
    const turnaroundBytes = new Uint8Array(
      fs.readFileSync(path.join(caeliaDir, 'caelia_vane_8_direction_turnaround_dc0e7b1a.png')),
    );
    const turnaroundBuf = decodePngBytesNode(turnaroundBytes);
    const turnaroundLayer = makeLayer(
      'caelia-turnaround',
      { width: turnaroundBuf.width, height: turnaroundBuf.height },
      { alphaProfile: 'binary_pixel_art' },
    );
    const turnaroundReport = evaluateLayerProjectQA({
      project: makeProject(
        { width: turnaroundBuf.width, height: turnaroundBuf.height },
        [turnaroundLayer],
      ),
      buffersByLayerId: { 'caelia-turnaround': turnaroundBuf },
    });
    expect(turnaroundReport.overallStatus).toBe('PASS');

    // Read-only evaluation of Caelia South portrait (2048x2048 antialiased RGBA with sub-threshold alpha feathering)
    const southBytes = new Uint8Array(
      fs.readFileSync(path.join(caeliaDir, 'S_Caelia_Vane_9c499505.png')),
    );
    const southBuf = decodePngBytesNode(southBytes);
    const southLayer = makeLayer(
      'caelia-south',
      { width: southBuf.width, height: southBuf.height },
      { alphaProfile: 'antialiased_rgba' },
    );
    const southReport = evaluateLayerProjectQA({
      project: makeProject(
        { width: southBuf.width, height: southBuf.height },
        [southLayer],
      ),
      buffersByLayerId: { 'caelia-south': southBuf },
    });
    expect(southReport.overallStatus).toBe('PASS');

    // Adding 1 genuine opaque stray pixel in an empty corner of an in-memory clone is still detected
    const clonedTurnaround = createPixelBuffer(
      turnaroundBuf.width,
      turnaroundBuf.height,
      turnaroundBuf.data,
    );
    setPixelRaw(clonedTurnaround, 2, 2, { r: 255, g: 0, b: 0, a: 255 });
    const strayCaeliaReport = evaluateLayerProjectQA({
      project: makeProject(
        { width: clonedTurnaround.width, height: clonedTurnaround.height },
        [turnaroundLayer],
      ),
      buffersByLayerId: { 'caelia-turnaround': clonedTurnaround },
    });
    expect(strayCaeliaReport.overallStatus).toBe('WARN');
    expect(strayCaeliaReport.findings.some((f) => f.code === 'STRAY_ISOLATED_PIXELS')).toBe(true);
  });

  it('9. Binary-alpha artwork flags semi-transparent pixels and does not excuse faint alpha stray specks', () => {
    const cleanBin = createPixelBuffer(20, 20);
    paintBlock(cleanBin, 4, 4, 8, 8, { r: 140, g: 90, b: 60, a: 255 });
    expect(
      evaluateLayerProjectQA({
        project: makeProject({ width: 20, height: 20 }, [
          makeLayer('bin-clean', { width: 20, height: 20 }, { alphaProfile: 'binary_pixel_art' }),
        ]),
        buffersByLayerId: { 'bin-clean': cleanBin },
      }).overallStatus,
    ).toBe('PASS');

    // Even a faint alpha=8 isolated speck on binary_pixel_art must trigger both alpha & stray warnings
    const taintedBin = createPixelBuffer(20, 20, cleanBin.data);
    setPixelRaw(taintedBin, 17, 17, { r: 255, g: 255, b: 255, a: 8 });
    const binReport = evaluateLayerProjectQA({
      project: makeProject({ width: 20, height: 20 }, [
        makeLayer('bin-tainted', { width: 20, height: 20 }, { alphaProfile: 'binary_pixel_art' }),
      ]),
      buffersByLayerId: { 'bin-tainted': taintedBin },
    });
    expect(binReport.overallStatus).toBe('WARN');
    expect(binReport.findings.some((f) => f.code === 'ALPHA_PROFILE_SEMI_TRANSPARENCY')).toBe(
      true,
    );
    expect(binReport.findings.some((f) => f.code === 'STRAY_ISOLATED_PIXELS')).toBe(true);
  });

  it('10. Antialiased RGBA artwork permits smooth alpha & faint AA feathering while flagging visible isolated stray pixels', () => {
    const aaBuf = createPixelBuffer(24, 24);
    paintBlock(aaBuf, 6, 6, 10, 10, { r: 90, g: 180, b: 250, a: 255 });
    // Smooth AA halo ring (a=128) + faint sub-threshold AA feather specks (a=4)
    paintBlock(aaBuf, 5, 6, 1, 10, { r: 90, g: 180, b: 250, a: 128 });
    setPixelRaw(aaBuf, 3, 10, { r: 90, g: 180, b: 250, a: 4 });
    setPixelRaw(aaBuf, 19, 10, { r: 90, g: 180, b: 250, a: 6 });

    const aaLayer = makeLayer('aa-clean', { width: 24, height: 24 }, {
      alphaProfile: 'antialiased_rgba',
    });
    const cleanAaReport = evaluateLayerProjectQA({
      project: makeProject({ width: 24, height: 24 }, [aaLayer]),
      buffersByLayerId: { 'aa-clean': aaBuf },
    });
    expect(cleanAaReport.overallStatus).toBe('PASS');

    // Add a clearly visible isolated pixel (a=190 > antialiasedEdgeAlphaThreshold) -> WARN
    setPixelRaw(aaBuf, 2, 2, { r: 255, g: 110, b: 80, a: 190 });
    const visibleStrayAaReport = evaluateLayerProjectQA({
      project: makeProject({ width: 24, height: 24 }, [aaLayer]),
      buffersByLayerId: { 'aa-clean': aaBuf },
    });
    expect(visibleStrayAaReport.overallStatus).toBe('WARN');
    expect(
      visibleStrayAaReport.findings.find((f) => f.code === 'STRAY_ISOLATED_PIXELS')?.details
        ?.undeclaredCount,
    ).toBe(1);
  });
});
