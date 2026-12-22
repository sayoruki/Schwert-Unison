import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  CAELIA_64_QA_BADGE_LABEL,
  CAELIA_64_QA_DISPLAY_NAME,
  CAELIA_64_QA_EXPECTED_SHA256,
  CAELIA_64_QA_FRAME_DIMENSIONS,
  CAELIA_64_QA_PROTECTED_SOURCE_SHA256,
  DISPOSABLE_CAELIA_64_GROUND_ANCHOR,
  DISPOSABLE_PREVIEW_DIRECTIONS,
  PlaygroundCollisionConfigSchema,
  buildDisposableBuffersMap,
  buildDisposablePreviewCapabilityReport,
  canSavePlaygroundSessionWithQaState,
  createDisposablePreviewFromBuffers,
  isCaelia64QaPreviewVerified,
  isInMemoryPreviewBlobKey,
  resolveDisposablePreviewVisualFrame,
  validateCaelia64QaEntries,
} from '../src/character-playground/index.ts';
import type { PlaygroundCatalogCharacterEntry } from '../src/character-playground/serverPlayground.ts';
import { CharacterSelectorPanel } from '../src/components/character-playground/CharacterSelectorPanel.tsx';
import { DisposablePreviewPanel } from '../src/components/character-playground/DisposablePreviewPanel.tsx';
import type { PixelBuffer } from '../src/pixel-editor/index.ts';

const SOURCE_PATH = path.resolve(
  process.cwd(),
  'public/assets/aistudio/caelia_vane_8_direction_turnaround_dc0e7b1a.png',
);
const QA_DIR = path.resolve(process.cwd(), 'qa/caelia-64-playground');
const LOCAL_DB_PATH = path.resolve(process.cwd(), '.local-studio/library.db');
const LOCAL_BLOBS_PATH = path.resolve(process.cwd(), '.local-studio/blobs');

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function decodeRgbaPng(buf: Buffer): { width: number; height: number; data: Uint8ClampedArray } {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!buf.subarray(0, 8).equals(sig)) throw new Error('Invalid PNG signature');
  let off = 8;
  let width = 0;
  let height = 0;
  const idat: Buffer[] = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString('ascii');
    const data = buf.subarray(off + 8, off + 8 + len);
    off += 12 + len;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    if (filter !== 0) throw new Error(`Expected filter 0, got ${filter}`);
    out.set(raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride), y * stride);
  }
  return { width, height, data: out };
}

function loadVerifiedEntries() {
  return DISPOSABLE_PREVIEW_DIRECTIONS.map((dir) => {
    const fileName = `${dir}_64.png`;
    const bytes = fs.readFileSync(path.join(QA_DIR, fileName));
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
}

function loadVerifiedPreview() {
  return createDisposablePreviewFromBuffers({
    previewId: 'caelia-selector-qa',
    label: CAELIA_64_QA_DISPLAY_NAME,
    groundAnchor: { ...DISPOSABLE_CAELIA_64_GROUND_ANCHOR },
    entries: loadVerifiedEntries(),
  });
}

const SAMPLE_PROD_PIN = {
  assetId: 'asset-prod-1',
  versionId: 'ver-prod-1',
  semver: '1.0.0',
  assetKind: 'character_body' as const,
  slug: 'hero-prod',
  displayName: 'Hero Production',
  sourceBlobSha256: 'a'.repeat(64),
  naturalDimensions: { width: 32, height: 48 },
  selectedDirectionalSpriteSetId: null,
  selectedDirectionalSpriteRevision: null,
  selectedAnimationId: null,
  selectedAnimationRevisionId: null,
};

const SAMPLE_PROD_ENTRY = {
  asset: {
    assetId: 'asset-prod-1',
    slug: 'hero-prod',
    assetKind: 'character_body',
    logicalCategory: 'characters',
    currentPreferredVersionId: 'ver-prod-1',
    tags: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  displayName: 'Hero Production',
  compatible: true,
  incompatibilityReason: null,
  versions: [
    {
      versionId: 'ver-prod-1',
      semver: '1.0.0',
      versionRelationships: { versionClass: 'ORIGINAL' },
      metrics: { originalSourceDimensions: { width: 32, height: 48 } },
    },
  ],
  linkedSpriteSets: [],
  linkedAnimations: [],
  defaultVersionCapability: {
    capabilityLabel: 'Level 1 — Static Sprite',
    sourceDimensions: { width: 32, height: 48 },
  },
} as unknown as PlaygroundCatalogCharacterEntry;

describe('Character Selector — Caelia 64×64 Session-Only QA Extension', () => {
  it('1. keeps the QA-only entry strictly hidden when QA mode is inactive', () => {
    const htmlDefault = renderToStaticMarkup(
      createElement(CharacterSelectorPanel, {
        characters: [],
        selectedPin: null,
        onSelectCharacterVersion: () => {},
      }),
    );
    expect(htmlDefault).not.toContain(CAELIA_64_QA_DISPLAY_NAME);
    expect(htmlDefault).not.toContain(CAELIA_64_QA_BADGE_LABEL);
    expect(htmlDefault).not.toContain('data-qa-selector-entry="caelia-64"');

    const htmlQaOff = renderToStaticMarkup(
      createElement(CharacterSelectorPanel, {
        characters: [SAMPLE_PROD_ENTRY],
        selectedPin: SAMPLE_PROD_PIN,
        onSelectCharacterVersion: () => {},
        qaModeActive: false,
        onToggleQaMode: () => {},
        qaCandidatePreview: loadVerifiedPreview(),
        isQaCandidateSelected: false,
        onSelectQaCandidate: () => {},
      }),
    );
    expect(htmlQaOff).toContain('QA Mode');
    expect(htmlQaOff).toContain('Hero Production');
    expect(htmlQaOff).not.toContain(CAELIA_64_QA_DISPLAY_NAME);
    expect(htmlQaOff).not.toContain(CAELIA_64_QA_BADGE_LABEL);
  });

  it('2. renders the labeled QA-only entry and selection state when QA mode is active', () => {
    const preview = loadVerifiedPreview();

    const unselectedHtml = renderToStaticMarkup(
      createElement(CharacterSelectorPanel, {
        characters: [SAMPLE_PROD_ENTRY],
        selectedPin: SAMPLE_PROD_PIN,
        onSelectCharacterVersion: () => {},
        qaModeActive: true,
        onToggleQaMode: () => {},
        qaCandidatePreview: preview,
        isQaCandidateSelected: false,
        onSelectQaCandidate: () => {},
        onReturnToLibrarySelection: () => {},
      }),
    );
    expect(unselectedHtml).toContain('data-qa-selector-entry="caelia-64"');
    expect(unselectedHtml).toContain(CAELIA_64_QA_DISPLAY_NAME);
    expect(unselectedHtml).toContain(CAELIA_64_QA_BADGE_LABEL);
    expect(unselectedHtml).toContain('64×64 px');
    expect(unselectedHtml).toContain('8/8 verified SHA-256');
    expect(unselectedHtml).toContain('Select QA');
    expect(unselectedHtml).not.toContain('Return to Library Selection');
    expect(unselectedHtml).toContain('Pinned: Hero Production');

    const selectedHtml = renderToStaticMarkup(
      createElement(CharacterSelectorPanel, {
        characters: [SAMPLE_PROD_ENTRY],
        selectedPin: SAMPLE_PROD_PIN,
        onSelectCharacterVersion: () => {},
        qaModeActive: true,
        onToggleQaMode: () => {},
        qaCandidatePreview: preview,
        isQaCandidateSelected: true,
        onSelectQaCandidate: () => {},
        onReturnToLibrarySelection: () => {},
      }),
    );
    expect(selectedHtml).toContain('>Selected<');
    expect(selectedHtml).toContain('Return to Library Selection');
    expect(selectedHtml).toContain('Pinned: Hero Production');
  });

  it('3. verifies protected source and all 8 QA PNG SHA-256 hashes and rejects mismatches without substitution', () => {
    expect(sha256(fs.readFileSync(SOURCE_PATH))).toBe(CAELIA_64_QA_PROTECTED_SOURCE_SHA256);

    const entries = loadVerifiedEntries();
    const okRes = validateCaelia64QaEntries(entries);
    expect(okRes.ok).toBe(true);
    expect(okRes.mismatches).toEqual([]);
    expect(okRes.missingDirections).toEqual([]);
    expect(okRes.validEntries).toHaveLength(8);

    const preview = loadVerifiedPreview();
    expect(isCaelia64QaPreviewVerified(preview)).toBe(true);

    // Tampered hash rejected
    const badHash = entries.map((e, i) =>
      i === 0 ? { ...e, sha256: '0'.repeat(64) } : e,
    );
    const badHashRes = validateCaelia64QaEntries(badHash);
    expect(badHashRes.ok).toBe(false);
    expect(badHashRes.mismatches[0]).toContain('SHA-256 mismatch');
    expect(badHashRes.missingDirections).toContain('S');

    // Wrong dimensions rejected
    const badDims = entries.map((e, i) =>
      i === 1 ? { ...e, buffer: { width: 128, height: 128, data: e.buffer.data } } : e,
    );
    const badDimsRes = validateCaelia64QaEntries(badDims);
    expect(badDimsRes.ok).toBe(false);
    expect(badDimsRes.mismatches[0]).toContain('expected 64×64 px, got 128×128 px');

    // Missing direction is never synthesized
    const missingOne = entries.slice(0, 7);
    const missingRes = validateCaelia64QaEntries(missingOne);
    expect(missingRes.ok).toBe(false);
    expect(missingRes.missingDirections).toEqual(['SW']);

    const seenShas = new Set<string>();
    for (const dir of DISPOSABLE_PREVIEW_DIRECTIONS) {
      expect(preview.slots[dir]!.sha256).toBe(CAELIA_64_QA_EXPECTED_SHA256[dir]);
      expect(seenShas.has(preview.slots[dir]!.sha256)).toBe(false);
      seenShas.add(preview.slots[dir]!.sha256);
    }
  });

  it('4 & 5. resolves all 8 directions at exact 64×64 with zero mirroring and zero synthesized animation', () => {
    const preview = loadVerifiedPreview();
    const cap = buildDisposablePreviewCapabilityReport(preview);

    expect(cap.sourceDimensions).toEqual(CAELIA_64_QA_FRAME_DIMENSIONS);
    expect(cap.availableDirections).toEqual([...DISPOSABLE_PREVIEW_DIRECTIONS]);
    expect(cap.missingDirections).toEqual([]);
    expect(cap.supportsDirectionalSwitching).toBe(true);
    expect(cap.supportsAnimationPlayback).toBe(false);
    expect(cap.availableAnimations).toEqual([]);

    for (const dir of DISPOSABLE_PREVIEW_DIRECTIONS) {
      const frame = resolveDisposablePreviewVisualFrame({
        preview,
        facingDirectionId: dir,
        isMoving: true,
      });
      expect(frame).not.toBeNull();
      expect(frame!.activeDirectionId).toBe(dir);
      expect(frame!.naturalDimensions).toEqual({ width: 64, height: 64 });
      expect(frame!.flipX).toBe(false);
      expect(frame!.flipY).toBe(false);
      expect(frame!.offsetX).toBe(0);
      expect(frame!.offsetY).toBe(0);
      expect(frame!.animationTitle).toBeNull();
      expect(frame!.frameCount).toBeNull();
      expect(frame!.notice).toContain('without synthesizing walk frames');
    }

    expect(
      resolveDisposablePreviewVisualFrame({
        preview,
        facingDirectionId: 'MISSING_DIR',
        isMoving: false,
      }),
    ).toBeNull();
  });

  it('6 & 7. leaves normal Character Selector unchanged and preserves production pin when returning from QA', () => {
    const normalHtml = renderToStaticMarkup(
      createElement(CharacterSelectorPanel, {
        characters: [SAMPLE_PROD_ENTRY],
        selectedPin: SAMPLE_PROD_PIN,
        onSelectCharacterVersion: () => {},
      }),
    );
    expect(normalHtml).toContain('1 compatible');
    expect(normalHtml).toContain('Hero Production');
    expect(normalHtml).toContain('Pinned: Hero Production');
    expect(normalHtml).not.toContain('QA Mode');
    expect(normalHtml).not.toContain(CAELIA_64_QA_DISPLAY_NAME);
  });

  it('8. handles empty/discarded QA mode cleanly and keeps global default anchor (16, 44) unchanged', () => {
    const defaults = PlaygroundCollisionConfigSchema.parse({});
    expect(defaults.groundAnchorX).toBe(16);
    expect(defaults.groundAnchorY).toBe(44);

    const qaEmptyHtml = renderToStaticMarkup(
      createElement(CharacterSelectorPanel, {
        characters: [],
        selectedPin: null,
        onSelectCharacterVersion: () => {},
        qaModeActive: true,
        onToggleQaMode: () => {},
        qaCandidatePreview: null,
        isQaCandidateSelected: false,
      }),
    );
    expect(qaEmptyHtml).toContain(CAELIA_64_QA_DISPLAY_NAME);
    expect(qaEmptyHtml).toContain('0/8 loaded');
    expect(qaEmptyHtml).not.toContain('Select QA');
    expect(qaEmptyHtml).not.toContain('Return to Library Selection');

    const verifiedPanelHtml = renderToStaticMarkup(
      createElement(DisposablePreviewPanel, {
        activePreview: loadVerifiedPreview(),
        onLoadPreview: () => {},
        onDiscardPreview: () => {},
      }),
    );
    expect(verifiedPanelHtml).toContain(CAELIA_64_QA_BADGE_LABEL);
    expect(verifiedPanelHtml).toContain('8/8 SHA-256 verified');
    expect(verifiedPanelHtml).toContain('Discard');
  });

  it('9. blocks Save Session whenever QA preview or QA selection is active', () => {
    const preview = loadVerifiedPreview();

    expect(
      canSavePlaygroundSessionWithQaState({
        qaModeActive: true,
        isQaCandidateSelected: true,
        disposablePreview: preview,
      }),
    ).toMatchObject({ allowed: false });

    expect(
      canSavePlaygroundSessionWithQaState({
        qaModeActive: true,
        isQaCandidateSelected: false,
        disposablePreview: preview,
      }),
    ).toMatchObject({ allowed: false });

    expect(
      canSavePlaygroundSessionWithQaState({
        qaModeActive: false,
        isQaCandidateSelected: false,
        disposablePreview: null,
      }),
    ).toEqual({ allowed: true, reason: null });

    expect(
      canSavePlaygroundSessionWithQaState({
        qaModeActive: true,
        isQaCandidateSelected: false,
        disposablePreview: null,
      }),
    ).toEqual({ allowed: true, reason: null });
  });

  it('10. uses only in-memory buffer keys with zero Library or blob-store writes', () => {
    const beforeDbStat = fs.statSync(LOCAL_DB_PATH);
    const beforeBlobsExists = fs.existsSync(LOCAL_BLOBS_PATH);

    const preview = loadVerifiedPreview();
    const buffers = buildDisposableBuffersMap(preview);
    expect(Object.keys(buffers)).toHaveLength(8);
    for (const key of Object.keys(buffers)) {
      expect(isInMemoryPreviewBlobKey(key)).toBe(true);
    }

    const afterDbStat = fs.statSync(LOCAL_DB_PATH);
    expect(afterDbStat.size).toBe(beforeDbStat.size);
    expect(afterDbStat.mtimeMs).toBe(beforeDbStat.mtimeMs);
    expect(fs.existsSync(LOCAL_BLOBS_PATH)).toBe(beforeBlobsExists);
  });
});
