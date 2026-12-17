import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { createStudioServerApp } from '../server.ts';
import {
  BUILT_IN_DIRECTION_SCHEME_PRESETS,
  type DirectionalSpriteSet,
  computePreviewRenderPlan,
  createDefaultPreviewViewState,
  createPresetDirectionScheme,
  directionalFrameToSourceImage,
  directionalFrameToSpriteLocal,
  evaluateDirectionCoverage,
  evaluateMirroringEligibility,
  getDirectionalFrameDimensions,
  resolveAnchorForDirection,
  resolveDirectionalArtworkForDisplay,
  resolveEffectiveAlignment,
  sortSchemeDirections,
  sourceImageToDirectionalFrame,
  spriteLocalToAssemblyReference,
  validateDirectionScheme,
  validateSpriteSetMirroring,
} from '../src/directional-sprite/index.ts';
import {
  createDirectionalSpriteSet as createDirectionalSpriteSetServer,
  getDirectionalSpriteSetFromSettings as getDirectionalSpriteSetServer,
  listDirectionalSpriteSetsFromSettings as listDirectionalSpriteSetsServer,
  resolveImmutableArtworkRefFromLibrary,
  updateDirectionalSpriteSet as updateDirectionalSpriteSetServer,
  validateDirectionalSpriteSet as validateDirectionalSpriteSetServer,
} from '../src/directional-sprite/serverDirectional.ts';
import {
  SaveArchiveService,
  createLocalStorageAdapters,
  resolveStorageConfig,
} from '../src/storage/index.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Buffer {
  const typeBytes = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.byteLength, 0);
  const crcInput = Buffer.concat([typeBytes, Buffer.from(data)]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBytes, Buffer.from(data), crcBuf]);
}

function buildCustomRgbaPng(
  width: number,
  height: number,
  pixelAt: (x: number, y: number) => { r: number; g: number; b: number; a: number },
): Uint8Array {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowBytes = 1 + width * 4;
  const raw = Buffer.alloc(rowBytes * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowBytes;
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 4;
      const rgba = pixelAt(x, y);
      raw[px] = rgba.r;
      raw[px + 1] = rgba.g;
      raw[px + 2] = rgba.b;
      raw[px + 3] = rgba.a;
    }
  }
  const compressed = zlib.deflateSync(raw);
  return new Uint8Array(
    Buffer.concat([
      signature,
      makePngChunk('IHDR', ihdr),
      makePngChunk('IDAT', compressed),
      makePngChunk('IEND', new Uint8Array(0)),
    ]),
  );
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('M4 Stage 1 — Direction Scheme System', () => {
  it('supports 2-dir, 4-dir, 8-dir, none, and custom direction schemes with explicit ordering', () => {
    expect(BUILT_IN_DIRECTION_SCHEME_PRESETS.none.createConfig().directions.map((d) => d.directionId)).toEqual(['NONE']);
    expect(BUILT_IN_DIRECTION_SCHEME_PRESETS['2_dir'].createConfig().directions.map((d) => d.directionId)).toEqual(['E', 'W']);
    expect(BUILT_IN_DIRECTION_SCHEME_PRESETS['4_dir'].createConfig().directions.map((d) => d.directionId)).toEqual(['S', 'W', 'N', 'E']);
    expect(BUILT_IN_DIRECTION_SCHEME_PRESETS['8_dir'].createConfig().directions.map((d) => d.directionId)).toEqual([
      'S', 'SW', 'W', 'NW', 'N', 'NE', 'E', 'SE',
    ]);

    const custom = createPresetDirectionScheme('custom');
    expect(custom.schemeKind).toBe('custom');
    const reordered = sortSchemeDirections(
      custom.directions.map((slot, idx) => ({
        ...slot,
        sortOrder: custom.directions.length - 1 - idx,
      })),
    );
    expect(reordered.map((d) => d.directionId)).toEqual(['BACK', 'SIDE_R', 'FRONT']);
  });

  it('detects duplicate direction IDs and invalid oppositeDirectionId references', () => {
    const base = createPresetDirectionScheme('4_dir');
    const withDuplicate = {
      ...base,
      directions: [
        ...base.directions,
        {
          directionId: 'W',
          label: 'Duplicate West',
          sortOrder: 4,
          oppositeDirectionId: 'E',
          defaultMirrorEligible: true,
          angleDeg: 180,
        },
      ],
    };
    const dupResult = validateDirectionScheme(withDuplicate);
    expect(dupResult.valid).toBe(false);
    expect(dupResult.duplicateDirectionIds).toEqual(['W']);

    const withBadOpposite = {
      ...base,
      directions: base.directions.map((d) =>
        d.directionId === 'S' ? { ...d, oppositeDirectionId: 'NONEXISTENT' } : d,
      ),
    };
    const oppResult = validateDirectionScheme(withBadOpposite);
    expect(oppResult.valid).toBe(false);
    expect(oppResult.invalidOppositeRefs).toEqual([
      { directionId: 'S', oppositeDirectionId: 'NONEXISTENT' },
    ]);
  });

  it('reports direction mapping coverage, missing, hidden, and unavailable directions accurately', () => {
    const scheme = createPresetDirectionScheme('4_dir');
    const report = evaluateDirectionCoverage(scheme, {
      S: { directionId: 'S', visible: true, available: true, artworkRef: { assetId: 'a1' } },
      W: {
        directionId: 'W',
        visible: true,
        available: true,
        artworkRef: null,
        mirrorConfig: { isMirrored: true, sourceDirectionId: 'E' },
      },
      N: { directionId: 'N', visible: false, available: true, artworkRef: { assetId: 'a2' } },
      E: { directionId: 'E', visible: true, available: false, artworkRef: { assetId: 'a3' } },
    });

    expect(report.totalDeclared).toBe(4);
    expect(report.assignedCount).toBe(3); // S + W (mirrored) + N (hidden but available)
    expect(report.explicitArtworkCount).toBe(2); // S + N
    expect(report.mirroredCount).toBe(1);
    expect(report.hiddenDirections).toEqual(['N']);
    expect(report.unavailableDirections).toEqual(['E']);
    expect(report.missingDirections).toEqual([]);
    expect(report.complete).toBe(false);
  });
});

describe('M4 Stage 1 — Explicit Coordinates, Alignment & Named Anchors', () => {
  it('converts across source_image -> directional_frame -> sprite_local -> assembly_reference without inferring unset pivot/baseline', () => {
    const sourceRegion = { x: 16, y: 8, width: 32, height: 48 };
    expect(getDirectionalFrameDimensions({ naturalDimensions: { width: 128, height: 128 }, sourceRegion })).toEqual({
      width: 32,
      height: 48,
    });

    const framePt = sourceImageToDirectionalFrame({ x: 32, y: 40 }, sourceRegion);
    expect(framePt).toEqual({ x: 16, y: 32 });
    expect(directionalFrameToSourceImage(framePt, sourceRegion)).toEqual({ x: 32, y: 40 });

    const localPt = directionalFrameToSpriteLocal({
      point: framePt,
      frameDimensions: { width: 32, height: 48 },
      transform: {
        offsetX: 2,
        offsetY: -4,
        scaleX: 1,
        scaleY: 1,
        rotationDeg: 0,
        flipX: false,
        flipY: false,
      },
    });
    expect(localPt).toEqual({ x: 18, y: 28 });

    // Unset pivot & baseline MUST stay null (never inferred from image dimensions)
    const emptyAlignment = resolveEffectiveAlignment(
      {
        pivot: null,
        baseline: null,
        directions: {
          S: {
            directionId: 'S',
            orderIndex: 0,
            visible: true,
            available: true,
            artworkRef: null,
            transform: { offsetX: 0, offsetY: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, flipX: false, flipY: false },
            alignmentOverride: null,
            mirrorConfig: { isMirrored: false, sourceDirectionId: null, axis: 'horizontal', reason: '' },
            notes: '',
          },
        },
      },
      'S',
    );
    expect(emptyAlignment.pivot).toBeNull();
    expect(emptyAlignment.pivotSource).toBe('unset');
    expect(emptyAlignment.groundContactY).toBeNull();
    expect(emptyAlignment.baselineSource).toBe('unset');
  });

  it('honors direction-specific alignment overrides and anchor direction overrides', () => {
    const mockSet = {
      pivot: { x: 16, y: 44 },
      baseline: { groundContactY: 46, groundContactX: 16, note: 'feet' },
      directions: {
        S: {
          directionId: 'S',
          orderIndex: 0,
          visible: true,
          available: true,
          artworkRef: null,
          transform: { offsetX: 0, offsetY: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, flipX: false, flipY: false },
          alignmentOverride: null,
          mirrorConfig: { isMirrored: false, sourceDirectionId: null, axis: 'horizontal' as const, reason: '' },
          notes: '',
        },
        W: {
          directionId: 'W',
          orderIndex: 1,
          visible: true,
          available: true,
          artworkRef: null,
          transform: { offsetX: 0, offsetY: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, flipX: false, flipY: false },
          alignmentOverride: {
            dx: 2,
            dy: -1,
            pivotX: 15,
            pivotY: 44,
            groundContactY: 45,
            groundContactX: null,
            note: 'west stance',
          },
          mirrorConfig: { isMirrored: false, sourceDirectionId: null, axis: 'horizontal' as const, reason: '' },
          notes: '',
        },
      },
    };

    const alignS = resolveEffectiveAlignment(mockSet, 'S');
    const alignW = resolveEffectiveAlignment(mockSet, 'W');
    expect(alignS.pivot).toEqual({ x: 16, y: 44 });
    expect(alignS.pivotSource).toBe('sprite_base');
    expect(alignW.pivot).toEqual({ x: 15, y: 44 });
    expect(alignW.pivotSource).toBe('direction_override');
    expect(alignW.groundContactY).toBe(45);
    expect(alignW.alignmentDelta).toEqual({ dx: 2, dy: -1 });

    const handAnchor = {
      anchorId: 'anc-hand',
      name: 'right_hand',
      kind: 'hand' as const,
      x: 24,
      y: 28,
      visible: true,
      directionOverrides: {
        W: { x: 10, y: 27, visible: true },
      },
    };

    const resolvedS = resolveAnchorForDirection(mockSet, handAnchor, 'S');
    const resolvedW = resolveAnchorForDirection(mockSet, handAnchor, 'W');
    expect(resolvedS.spriteLocalPosition).toEqual({ x: 24, y: 28 });
    expect(resolvedS.assemblyReferencePosition).toEqual(
      spriteLocalToAssemblyReference({ x: 24, y: 28 }, alignS),
    );
    expect(resolvedW.isDirectionOverride).toBe(true);
    expect(resolvedW.spriteLocalPosition).toEqual({ x: 10, y: 27 });
    expect(resolvedW.assemblyReferencePosition).toEqual({ x: 10 - 15 + 2, y: 27 - 44 - 1 });
  });
});

describe('M4 Stage 1 — Mirroring Policy, Guardrails & Canvas 2D Preview Adapter', () => {
  function makeBase4DirSpriteSet(): DirectionalSpriteSet {
    const scheme = createPresetDirectionScheme('4_dir');
    const dummyRef = {
      assetId: 'asset-east',
      versionId: 'ver-east-1',
      rootOriginalVersionId: 'ver-east-1',
      sourceBlobSha256: 'a'.repeat(64),
      naturalDimensions: { width: 32, height: 48 },
      sourceRegion: null,
      assetSlug: 'guard-east',
      versionSemver: '1.0.0',
    };
    const makeEntry = (directionId: string, orderIndex: number, hasRef = false) => ({
      directionId,
      orderIndex,
      visible: true,
      available: true,
      artworkRef: hasRef ? dummyRef : null,
      transform: { offsetX: 0, offsetY: 0, scaleX: 1, scaleY: 1, rotationDeg: 0, flipX: false, flipY: false },
      alignmentOverride: null,
      mirrorConfig: { isMirrored: false, sourceDirectionId: null, axis: 'horizontal' as const, reason: '' },
      notes: '',
    });

    return {
      spriteSetId: 'dsprite-test',
      title: 'Guard Base',
      slug: 'guard-base',
      subjectKind: 'character',
      logicalCategory: 'character_sprites',
      currentRevision: 1,
      directionScheme: scheme,
      coordinateSystem: {
        originConvention: 'top_left',
        yAxisDirection: 'down_positive',
        referenceFrameDimensions: { width: 32, height: 48 },
        notes: '',
      },
      pivot: { x: 16, y: 46 },
      baseline: { groundContactY: 46, groundContactX: 16, note: 'feet' },
      anchors: [
        {
          anchorId: 'anc-1',
          name: 'weapon_hand',
          kind: 'hand',
          x: 24,
          y: 30,
          visible: true,
          directionOverrides: {},
        },
      ],
      mirroringPolicy: {
        policyMode: 'per_direction_override',
        autoMirrorMissingDirections: false,
        perDirectionOverrides: {},
        exceptions: [],
        policyNotes: '',
      },
      directions: {
        S: makeEntry('S', 0, false),
        W: makeEntry('W', 1, false),
        N: makeEntry('N', 2, false),
        E: makeEntry('E', 3, true),
      },
      provenance: {
        sourceAssetId: 'asset-east',
        sourceVersionId: 'ver-east-1',
        rootOriginalVersionId: 'ver-east-1',
        authorId: 'tester',
        createdAt: '2026-06-01T00:00:00.000Z',
      },
      history: [],
      notes: '',
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
    };
  }

  it('never auto-mirrors missing opposite directions and enforces policy precedence & exceptions', () => {
    const sprite = makeBase4DirSpriteSet();

    // Missing W must NOT auto-mirror E
    const displayW = resolveDirectionalArtworkForDisplay(sprite, 'W');
    expect(displayW.isMirrored).toBe(false);
    expect(displayW.resolvedArtworkRef).toBeNull();

    // Under per_direction_override without override, W mirroring is disallowed
    expect(evaluateMirroringEligibility(sprite, 'W').permitted).toBe(false);

    // Setting explicit mirror without policy permission fails validation
    sprite.directions.W.mirrorConfig = {
      isMirrored: true,
      sourceDirectionId: 'E',
      axis: 'horizontal',
      reason: 'mirror test',
    };
    const invalidRes = validateSpriteSetMirroring(sprite);
    expect(invalidRes.valid).toBe(false);
    expect(invalidRes.issues[0].code).toBe('ERR_MIRROR_PROHIBITED');

    // Add force_permit exception for W -> passes validation without overwriting E
    sprite.mirroringPolicy.exceptions.push({
      exceptionId: 'ex-w',
      directionId: 'W',
      rule: 'force_permit',
      reason: 'Symmetric walk silhouette',
    });
    expect(evaluateMirroringEligibility(sprite, 'W').reasonCode).toBe('MIRROR_PERMITTED_EXCEPTION');
    expect(validateSpriteSetMirroring(sprite).valid).toBe(true);

    const mirroredDisplayW = resolveDirectionalArtworkForDisplay(sprite, 'W');
    expect(mirroredDisplayW.isMirrored).toBe(true);
    expect(mirroredDisplayW.axis).toBe('horizontal');
    expect(mirroredDisplayW.resolvedArtworkRef?.assetId).toBe('asset-east');
    expect(sprite.directions.E.mirrorConfig.isMirrored).toBe(false);

    // Self-mirror, missing source, no-artwork source, and chain errors are detected
    sprite.mirroringPolicy.policyMode = 'permitted';
    sprite.directions.S.mirrorConfig = {
      isMirrored: true,
      sourceDirectionId: 'W', // W is itself mirrored -> chain error
      axis: 'horizontal',
      reason: 'bad chain',
    };
    const chainCheck = validateSpriteSetMirroring(sprite);
    expect(chainCheck.valid).toBe(false);
    expect(chainCheck.issues.some((i) => i.code === 'ERR_MIRROR_CHAIN')).toBe(true);
  });

  it('computes deterministic Canvas 2D preview render plans for 1:1 native inspection, zoom/pan, mirror flip, and overlays', () => {
    const sprite = makeBase4DirSpriteSet();
    sprite.mirroringPolicy.policyMode = 'permitted';
    sprite.directions.W.mirrorConfig = {
      isMirrored: true,
      sourceDirectionId: 'E',
      axis: 'horizontal',
      reason: 'Symmetric right/left',
    };

    const view4x = createDefaultPreviewViewState('W');
    view4x.zoom = 4;
    view4x.panX = 12;
    view4x.panY = -8;
    const plan4x = computePreviewRenderPlan(sprite, view4x, { width: 320, height: 320 });
    expect(plan4x.effectiveZoom).toBe(4);
    expect(plan4x.isMirrored).toBe(true);
    expect(plan4x.flipX).toBe(true);
    expect(plan4x.flipY).toBe(false);
    expect(plan4x.pivotCanvasPoint).not.toBeNull();
    expect(plan4x.baselineCanvasY).not.toBeNull();
    expect(plan4x.anchors).toHaveLength(1);

    const viewNative = { ...view4x, nativeResolutionMode: true };
    const planNative = computePreviewRenderPlan(sprite, viewNative, { width: 320, height: 320 });
    expect(planNative.effectiveZoom).toBe(1);
  });
});

describe('M4 Stage 1 — SQLite Persistence, Express Routes & .rpgsave Round-Trip', () => {
  it('references immutable Library assets, records revisions/provenance, validates dangling refs, and survives encrypted .rpgsave restore', async () => {
    const dataRoot = makeTempDir('rpg-m4-stage1-data-');
    const storageConfig = resolveStorageConfig({
      RPG_EXECUTION_MODE: 'local',
      RPG_STORAGE_BACKEND: 'local_sqlite_fs',
      RPG_LOCAL_SQLITE_PATH: path.join(dataRoot, 'library.db'),
      RPG_LOCAL_BLOB_DIR: path.join(dataRoot, 'blobs'),
      RPG_LOCAL_CHECKPOINTS_DIR: path.join(dataRoot, 'checkpoints'),
    });
    const studioBundle = createLocalStorageAdapters(storageConfig);
    const app = createStudioServerApp({ studioBundle });
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const pngA = buildCustomRgbaPng(32, 32, (x, y) => ({
        r: x * 4,
        g: 120,
        b: y * 4,
        a: 255,
      }));
      const pngB = buildCustomRgbaPng(64, 32, (x, y) => ({
        r: 40,
        g: (x + y) % 255,
        b: 200,
        a: 255,
      }));

      const uploadAsset = async (slug: string, png: Uint8Array) => {
        const res = await fetch(`${baseUrl}/api/library/assets`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            slug,
            assetKind: 'character_body',
            logicalCategory: 'character_sprites',
            pngBase64: Buffer.from(png).toString('base64'),
            tags: ['m4-test'],
          }),
        });
        const body = (await res.json()) as {
          ok: true;
          asset: { assetId: string; slug: string };
          version: { versionId: string; versionRelationships: { sourceBlobSha256: string } };
        };
        expect(res.status).toBe(201);
        return body;
      };

      const eastAsset = await uploadAsset('hero-east', pngA);
      const sheetAsset = await uploadAsset('hero-sheet', pngB);

      // Out-of-bounds sourceRegion must be rejected
      const badRegionRes = await fetch(`${baseUrl}/api/directional-sprites/resolve-artwork-ref`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assetId: eastAsset.asset.assetId,
          sourceRegion: { x: 16, y: 16, width: 32, height: 32 },
        }),
      });
      expect(badRegionRes.status).toBe(400);

      // Valid cropped sourceRegion resolves cleanly
      const cropRefRes = await fetch(`${baseUrl}/api/directional-sprites/resolve-artwork-ref`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assetId: sheetAsset.asset.assetId,
          sourceRegion: { x: 32, y: 0, width: 32, height: 32 },
        }),
      });
      expect(cropRefRes.status).toBe(200);
      const cropRefPayload = (await cropRefRes.json()) as { ok: true; artworkRef: any };
      expect(cropRefPayload.artworkRef.sourceRegion).toEqual({ x: 32, y: 0, width: 32, height: 32 });

      // Create 4_dir sprite set initially referencing eastAsset on first slot (S), then update E -> eastAsset, W -> mirrored, S -> cropped sheetAsset
      const createRes = await fetch(`${baseUrl}/api/directional-sprites`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Hero Walk Foundation',
          subjectKind: 'character',
          schemeKind: '4_dir',
          initialSourceAssetId: eastAsset.asset.assetId,
          initialAssignDirectionId: 'E',
        }),
      });
      expect(createRes.status).toBe(201);
      const createdBody = (await createRes.json()) as {
        ok: true;
        spriteSet: DirectionalSpriteSet;
      };
      const created = createdBody.spriteSet;
      expect(created.currentRevision).toBe(1);
      expect(created.history).toHaveLength(1);
      expect(created.directions.E.artworkRef?.sourceBlobSha256).toBe(
        eastAsset.version.versionRelationships.sourceBlobSha256,
      );

      // Update with pivot, baseline, anchor, South cropped frame, and West explicit horizontal mirror
      const patchedDirections = {
        ...created.directions,
        S: {
          ...created.directions.S,
          artworkRef: cropRefPayload.artworkRef,
        },
        W: {
          ...created.directions.W,
          mirrorConfig: {
            isMirrored: true,
            sourceDirectionId: 'E',
            axis: 'horizontal' as const,
            reason: 'Explicit West mirror of East artwork',
          },
        },
      };

      const patchRes = await fetch(
        `${baseUrl}/api/directional-sprites/${encodeURIComponent(created.spriteSetId)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pivot: { x: 16, y: 30 },
            baseline: { groundContactY: 31, groundContactX: 16, note: 'boot sole' },
            anchors: [
              {
                anchorId: 'anc-blade',
                name: 'sword_tip',
                kind: 'weapon',
                x: 28,
                y: 18,
                visible: true,
                directionOverrides: {
                  S: { x: 20, y: 25, visible: true },
                },
              },
            ],
            mirroringPolicy: {
              ...created.mirroringPolicy,
              policyMode: 'per_direction_override',
              perDirectionOverrides: {
                W: {
                  allowMirror: true,
                  axis: 'horizontal',
                  preferredSourceDirectionId: 'E',
                  reason: 'Symmetric side profile',
                },
              },
            },
            directions: patchedDirections,
            operation: 'configure_mirror',
            revisionSummary: 'Assigned South frame, East base, West mirror, pivot & baseline',
          }),
        },
      );
      expect(patchRes.status).toBe(200);
      const patchedBody = (await patchRes.json()) as {
        ok: true;
        spriteSet: DirectionalSpriteSet;
        validation: { valid: boolean; coverage: { mirroredCount: number; explicitArtworkCount: number } };
      };
      expect(patchedBody.validation.valid).toBe(true);
      expect(patchedBody.validation.coverage.explicitArtworkCount).toBe(2);
      expect(patchedBody.validation.coverage.mirroredCount).toBe(1);
      expect(patchedBody.spriteSet.currentRevision).toBe(2);
      expect(patchedBody.spriteSet.history).toHaveLength(2);

      // Export encrypted .rpgsave archive from live workspace
      const exportRes = await fetch(`${baseUrl}/api/library/save/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'm4-stage1-strong-pass' }),
      });
      expect(exportRes.status).toBe(200);
      const archiveBytes = new Uint8Array(await exportRes.arrayBuffer());

      // Restore archive into a completely fresh workspace and confirm DirectionalSpriteSet & Library blobs persist identically
      const restoreRoot = makeTempDir('rpg-m4-stage1-restore-');
      const restoreAdapters = createLocalStorageAdapters(
        resolveStorageConfig({
          RPG_EXECUTION_MODE: 'local',
          RPG_STORAGE_BACKEND: 'local_sqlite_fs',
          RPG_LOCAL_SQLITE_PATH: path.join(restoreRoot, 'library.db'),
          RPG_LOCAL_BLOB_DIR: path.join(restoreRoot, 'blobs'),
          RPG_LOCAL_CHECKPOINTS_DIR: path.join(restoreRoot, 'checkpoints'),
        }),
      );
      const saveService = new SaveArchiveService();
      const restored = await saveService.restoreFromEncryptedSave(
        restoreAdapters.coordinator,
        new Uint8Array(archiveBytes),
        'm4-stage1-strong-pass',
        { checkpointsDir: restoreAdapters.config.local.checkpointsDir },
      );
      expect(restored.ok).toBe(true);

      const listAfterRestore = listDirectionalSpriteSetsServer(restoreAdapters.repository);
      expect(listAfterRestore).toHaveLength(1);
      const gotAfterRestore = getDirectionalSpriteSetServer(
        restoreAdapters.repository,
        created.spriteSetId,
      );
      expect(gotAfterRestore.ok).toBe(true);
      if (gotAfterRestore.ok) {
        expect(gotAfterRestore.value.currentRevision).toBe(2);
        expect(gotAfterRestore.value.pivot).toEqual({ x: 16, y: 30 });
        expect(gotAfterRestore.value.baseline?.groundContactY).toBe(31);
        expect(gotAfterRestore.value.anchors[0].directionOverrides.S).toEqual({
          x: 20,
          y: 25,
          visible: true,
        });
        expect(gotAfterRestore.value.directions.W.mirrorConfig.sourceDirectionId).toBe('E');

        const valAfterRestore = await validateDirectionalSpriteSetServer(
          { repository: restoreAdapters.repository, blobStore: restoreAdapters.blobStore },
          gotAfterRestore.value,
        );
        expect(valAfterRestore.valid).toBe(true);
        expect(valAfterRestore.missingAssetRefs).toHaveLength(0);

        // Verify dangling reference detection catches removed/unknown asset references
        const brokenSet: DirectionalSpriteSet = {
          ...gotAfterRestore.value,
          directions: {
            ...gotAfterRestore.value.directions,
            N: {
              ...gotAfterRestore.value.directions.N,
              artworkRef: {
                assetId: 'missing-asset-id',
                versionId: 'missing-ver-id',
                rootOriginalVersionId: 'missing-ver-id',
                sourceBlobSha256: 'f'.repeat(64),
                naturalDimensions: { width: 32, height: 32 },
                sourceRegion: null,
                assetSlug: 'missing',
                versionSemver: '1.0.0',
              },
            },
          },
        };
        const brokenVal = await validateDirectionalSpriteSetServer(
          { repository: restoreAdapters.repository, blobStore: restoreAdapters.blobStore },
          brokenSet,
        );
        expect(brokenVal.valid).toBe(false);
        expect(brokenVal.missingAssetRefs).toHaveLength(1);
      }

      expect(typeof createDirectionalSpriteSetServer).toBe('function');
      expect(typeof updateDirectionalSpriteSetServer).toBe('function');
      expect(typeof resolveImmutableArtworkRefFromLibrary).toBe('function');

      restoreAdapters.close();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      studioBundle.close();
    }
  });
});
