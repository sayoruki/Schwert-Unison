import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { createStudioServerApp } from '../server.ts';
import {
  DEFAULT_UNIVERSAL_ARTWORK_CATEGORIES,
  filterAndSortArtworkCatalog,
  formatCategoryDisplayLabel,
  mergeArtworkCategories,
  normalizeCategoryId,
  type ArtworkCatalogItem,
} from '../src/artwork-studio/index.ts';
import { LibraryQueryService } from '../src/library/index.ts';
import {
  applyPencilStroke,
  createPixelBuffer,
  inspectPixelBufferAlpha,
} from '../src/pixel-editor/index.ts';
import {
  computeSha256Hex,
  createLocalStorageAdapters,
  parsePngDimensions,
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

async function startTestServer(dir: string) {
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
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    bundle,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      bundle.close();
    },
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('M3 Stage 2 — Artwork Studio Domain Contracts & Filtering', () => {
  it('includes all 13 universal RPG categories and merges custom categories cleanly', () => {
    const expectedIds = [
      'character_artwork',
      'npc_artwork',
      'monster_artwork',
      'props_and_objects',
      'weapons',
      'shields',
      'armor_and_clothing',
      'hair',
      'buildings',
      'environment_artwork',
      'terrain_and_tiles',
      'ui_icons',
      'effects_and_misc',
    ];
    expect(DEFAULT_UNIVERSAL_ARTWORK_CATEGORIES.map((c) => c.id)).toEqual(expectedIds);
    expect(normalizeCategoryId('Ancient Relics & Runes!')).toBe('ancient_relics_runes');

    const merged = mergeArtworkCategories([
      {
        id: 'ancient_relics',
        label: 'Ancient Relics',
        defaultAssetKind: 'prop',
        description: 'Runic quest artifacts.',
        builtIn: false,
      },
      // Built-in duplicate id should not overwrite built-in category
      {
        id: 'weapons',
        label: 'Overwritten Weapons',
        defaultAssetKind: 'equipment',
        description: 'Should be ignored.',
        builtIn: false,
      },
    ]);

    expect(merged.length).toBe(14);
    expect(formatCategoryDisplayLabel('weapons', merged)).toBe('Weapons');
    expect(formatCategoryDisplayLabel('ancient_relics', merged)).toBe('Ancient Relics');
    expect(formatCategoryDisplayLabel('unregistered_custom_id', merged)).toBe('Unregistered Custom Id');
  });

  it('filters and sorts catalog items by search text, category, tag, origin, and sort mode', () => {
    const makeItem = (overrides: Partial<ArtworkCatalogItem>): ArtworkCatalogItem => ({
      asset: {
        assetId: 'asset-1',
        slug: 'iron-sword',
        assetKind: 'equipment',
        logicalCategory: 'weapons',
        currentPreferredVersionId: 'ver-1',
        tags: ['steel', 'melee'],
        createdAt: '2026-05-01T10:00:00.000Z',
        updatedAt: '2026-05-01T10:00:00.000Z',
      },
      metadata: {
        displayName: 'Iron Shortsword',
        description: 'Forged iron blade with leather hilt.',
        sourceAttribution: 'Studio Artist A',
        customMetadata: { tier: 'starter' },
        updatedAt: '2026-05-01T10:00:00.000Z',
      },
      preferredVersion: {
        versionId: 'ver-1',
        semver: '1.0.0',
        alphaProfile: 'binary_pixel_art',
        versionClass: 'ORIGINAL',
        derivationOperation: 'IMPORT',
        parentVersionId: null,
        rootOriginalVersionId: 'ver-1',
        sourceBlobSha256: 'a'.repeat(64),
        sourceFileOriginalName: 'iron-sword.png',
        authorId: 'workshop',
        createdAt: '2026-05-01T10:00:00.000Z',
        dimensions: { width: 32, height: 32 },
        blobRole: 'ORIGINAL',
        technicalValidationStatus: 'PASSED',
        editorialApprovalStatus: 'APPROVED',
      },
      rootOriginalVersion: null,
      versionCount: 1,
      hasDerivedVersions: false,
      isPreferredDerived: false,
      ...overrides,
    });

    const items: ArtworkCatalogItem[] = [
      makeItem({}),
      makeItem({
        asset: {
          assetId: 'asset-2',
          slug: 'oak-tower-shield',
          assetKind: 'equipment',
          logicalCategory: 'shields',
          currentPreferredVersionId: 'ver-2b',
          tags: ['wood', 'defense'],
          createdAt: '2026-05-02T10:00:00.000Z',
          updatedAt: '2026-05-03T12:00:00.000Z',
        },
        metadata: {
          displayName: 'Oak Tower Shield',
          description: 'Heavy wooden shield for vanguard knights.',
          sourceAttribution: 'Guild Pack',
          customMetadata: { material: 'oak' },
          updatedAt: '2026-05-03T12:00:00.000Z',
        },
        preferredVersion: {
          versionId: 'ver-2b',
          semver: '1.1.0',
          alphaProfile: 'binary_pixel_art',
          versionClass: 'WORKING_COPY',
          derivationOperation: 'PIXEL_EDIT',
          parentVersionId: 'ver-2a',
          rootOriginalVersionId: 'ver-2a',
          sourceBlobSha256: 'b'.repeat(64),
          sourceFileOriginalName: 'oak-shield.png',
          authorId: 'workshop',
          createdAt: '2026-05-03T12:00:00.000Z',
          dimensions: { width: 64, height: 96 },
          blobRole: 'CANONICAL_ARTWORK',
          technicalValidationStatus: 'PENDING',
          editorialApprovalStatus: 'PENDING',
        },
        versionCount: 3,
        hasDerivedVersions: true,
        isPreferredDerived: true,
      }),
      makeItem({
        asset: {
          assetId: 'asset-3',
          slug: 'healing-potion-icon',
          assetKind: 'ui_icon',
          logicalCategory: 'ui_icons',
          currentPreferredVersionId: 'ver-3',
          tags: ['alchemy', 'starter'],
          createdAt: '2026-05-02T09:00:00.000Z',
          updatedAt: '2026-05-02T09:00:00.000Z',
        },
        metadata: {
          displayName: 'Crimson Potion Icon',
          description: 'Glass vial with ruby elixir.',
          sourceAttribution: 'Internal UI',
          customMetadata: { slot: 'consumable' },
          updatedAt: '2026-05-02T09:00:00.000Z',
        },
        preferredVersion: {
          versionId: 'ver-3',
          semver: '1.0.0',
          alphaProfile: 'binary_pixel_art',
          versionClass: 'ORIGINAL',
          derivationOperation: 'IMPORT',
          parentVersionId: null,
          rootOriginalVersionId: 'ver-3',
          sourceBlobSha256: 'c'.repeat(64),
          sourceFileOriginalName: 'potion.png',
          authorId: 'workshop',
          createdAt: '2026-05-02T09:00:00.000Z',
          dimensions: { width: 16, height: 16 },
          blobRole: 'ORIGINAL',
          technicalValidationStatus: 'PASSED',
          editorialApprovalStatus: 'APPROVED',
        },
        versionCount: 1,
        hasDerivedVersions: false,
      }),
    ];

    expect(
      filterAndSortArtworkCatalog(items, {
        search: 'vanguard',
        category: 'all',
        tag: 'all',
        originFilter: 'all',
        sort: 'updated_desc',
      }).map((i) => i.asset.assetId),
    ).toEqual(['asset-2']);

    expect(
      filterAndSortArtworkCatalog(items, {
        search: 'oak',
        category: 'shields',
        tag: 'defense',
        originFilter: 'has_derived',
        sort: 'updated_desc',
      }).map((i) => i.asset.assetId),
    ).toEqual(['asset-2']);

    expect(
      filterAndSortArtworkCatalog(items, {
        search: '',
        category: 'all',
        tag: 'all',
        originFilter: 'original_only',
        sort: 'dimensions_desc',
      }).map((i) => i.asset.assetId),
    ).toEqual(['asset-1', 'asset-3']);

    expect(
      filterAndSortArtworkCatalog(items, {
        search: '',
        category: 'all',
        tag: 'all',
        originFilter: 'all',
        sort: 'name_asc',
      }).map((i) => i.metadata.displayName),
    ).toEqual(['Crimson Potion Icon', 'Iron Shortsword', 'Oak Tower Shield']);
  });
});

describe('M3 Stage 2 — Artwork Studio API, Provenance, Metadata & Backup Round-Trip', () => {
  it('imports transparent PNG with arbitrary non-square dimensions & alpha intact without normalization', async () => {
    const dir = makeTempDir('rpg-m3s2-import-');
    const srv = await startTestServer(dir);

    try {
      // Non-square 37x19 PNG containing transparent (0), semi-transparent (128), and opaque (255) pixels
      const pngBytes = buildCustomRgbaPng(37, 19, (x, y) => {
        if (x === 0 && y === 0) return { r: 240, g: 50, b: 80, a: 255 };
        if (x === 10 && y === 5) return { r: 60, g: 180, b: 255, a: 128 };
        return { r: 0, g: 0, b: 0, a: 0 };
      });
      const expectedSha = computeSha256Hex(pngBytes);

      const createRes = await fetch(`${srv.baseUrl}/api/library/assets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: 'arcane-lantern-prop',
          assetKind: 'prop',
          logicalCategory: 'props_and_objects',
          pngBase64: Buffer.from(pngBytes).toString('base64'),
          alphaProfile: 'antialiased_rgba',
          sourceFileOriginalName: 'arcane_lantern_37x19.png',
          tags: ['lighting', 'dungeon'],
          displayName: 'Arcane Lantern',
          description: 'Glowing brass dungeon lantern with translucent halo.',
          sourceAttribution: 'Original concept by Workshop',
          customMetadata: { palette: 'warm-brass', animated: 'false' },
        }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as {
        ok: true;
        asset: { assetId: string; slug: string; logicalCategory: string; tags: string[] };
        version: {
          versionId: string;
          semver: string;
          alphaProfile: string;
          metrics: { originalSourceDimensions: { width: number; height: number } };
          versionRelationships: { sourceBlobSha256: string; versionClass: string };
        };
        descriptiveMetadata: {
          displayName: string;
          description: string;
          sourceAttribution: string;
          customMetadata: Record<string, string>;
        };
      };
      expect(created.ok).toBe(true);
      expect(created.version.metrics.originalSourceDimensions).toEqual({ width: 37, height: 19 });
      expect(created.version.versionRelationships.sourceBlobSha256).toBe(expectedSha);
      expect(created.version.versionRelationships.versionClass).toBe('ORIGINAL');
      expect(created.version.alphaProfile).toBe('antialiased_rgba');
      expect(created.descriptiveMetadata.displayName).toBe('Arcane Lantern');
      expect(created.descriptiveMetadata.customMetadata).toEqual({
        palette: 'warm-brass',
        animated: 'false',
      });

      // Exact byte-for-byte preservation via blob endpoint
      const blobRes = await fetch(`${srv.baseUrl}/api/library/blobs/${expectedSha}`);
      expect(blobRes.status).toBe(200);
      const retrievedBytes = new Uint8Array(await blobRes.arrayBuffer());
      expect(computeSha256Hex(retrievedBytes)).toBe(expectedSha);
      expect(parsePngDimensions(retrievedBytes)).toEqual({ width: 37, height: 19 });

      // Catalog lists the imported asset with accurate dimensions and ORIGINAL role
      const catalogRes = await fetch(`${srv.baseUrl}/api/library/artwork/catalog`);
      expect(catalogRes.status).toBe(200);
      const catalog = (await catalogRes.json()) as {
        ok: true;
        items: ArtworkCatalogItem[];
        availableTags: string[];
      };
      expect(catalog.ok).toBe(true);
      expect(catalog.availableTags).toEqual(['dungeon', 'lighting']);
      const entry = catalog.items.find((i) => i.asset.assetId === created.asset.assetId)!;
      expect(entry).toBeTruthy();
      expect(entry.preferredVersion?.dimensions).toEqual({ width: 37, height: 19 });
      expect(entry.preferredVersion?.blobRole).toBe('ORIGINAL');
      expect(entry.metadata.displayName).toBe('Arcane Lantern');
    } finally {
      await srv.close();
    }
  });

  it('creates custom categories, persists them, and rejects duplicates/built-in collisions', async () => {
    const dir = makeTempDir('rpg-m3s2-cats-');
    const srv = await startTestServer(dir);

    try {
      const catRes = await fetch(`${srv.baseUrl}/api/library/artwork/categories`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: 'Portraits & Busts',
          defaultAssetKind: 'npc',
          description: 'Dialogue portrait busts for town NPCs.',
        }),
      });
      expect(catRes.status).toBe(201);
      const catBody = (await catRes.json()) as {
        ok: true;
        category: { id: string; label: string; builtIn: boolean };
        categories: Array<{ id: string }>;
      };
      expect(catBody.category.id).toBe('portraits_busts');
      expect(catBody.category.builtIn).toBe(false);
      expect(catBody.categories.some((c) => c.id === 'portraits_busts')).toBe(true);

      // Duplicate label -> 409 conflict
      const dupRes = await fetch(`${srv.baseUrl}/api/library/artwork/categories`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: 'Portraits & Busts',
          defaultAssetKind: 'npc',
          description: 'Duplicate attempt',
        }),
      });
      expect(dupRes.status).toBe(409);

      // Collision with built-in category -> 409 conflict
      const builtinDupRes = await fetch(`${srv.baseUrl}/api/library/artwork/categories`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: 'Weapons',
          defaultAssetKind: 'equipment',
          description: 'Built-in id collision',
        }),
      });
      expect(builtinDupRes.status).toBe(409);

      // Catalog includes custom category alongside all 13 defaults
      const catalogRes = await fetch(`${srv.baseUrl}/api/library/artwork/catalog`);
      const catalog = (await catalogRes.json()) as {
        ok: true;
        categories: Array<{ id: string }>;
      };
      expect(catalog.categories.length).toBe(14);
      expect(catalog.categories.some((c) => c.id === 'portraits_busts')).toBe(true);
    } finally {
      await srv.close();
    }
  });

  it('supports blank canvas creation, derived pixel-edit versions (CANONICAL_ARTWORK), and standalone branching from Library assets', async () => {
    const dir = makeTempDir('rpg-m3s2-derive-');
    const srv = await startTestServer(dir);

    try {
      // 1. Blank canvas created at non-square 24x40 dimensions (via pixel buffer inspect check)
      const blankBuf = createPixelBuffer(24, 40);
      const paintedBuf = applyPencilStroke(
        blankBuf,
        [{ x: 4, y: 8 }, { x: 8, y: 8 }],
        { r: 20, g: 200, b: 120, a: 255 },
        1,
        { sourceAlphaProfile: 'binary_pixel_art', preserveBinaryAlpha: true },
      );
      expect(inspectPixelBufferAlpha(paintedBuf, 'binary_pixel_art').opaquePixels).toBe(5);

      const originalPng = buildCustomRgbaPng(24, 40, (x, y) =>
        y === 8 && x >= 4 && x <= 8
          ? { r: 20, g: 200, b: 120, a: 255 }
          : { r: 0, g: 0, b: 0, a: 0 },
      );
      const originalSha = computeSha256Hex(originalPng);

      const createBlankRes = await fetch(`${srv.baseUrl}/api/library/assets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: 'forest-totem',
          assetKind: 'prop',
          logicalCategory: 'props_and_objects',
          pngBase64: Buffer.from(originalPng).toString('base64'),
          alphaProfile: 'binary_pixel_art',
          displayName: 'Forest Totem',
          description: 'Carved wooden totem.',
          tags: ['forest'],
        }),
      });
      expect(createBlankRes.status).toBe(201);
      const blankAsset = (await createBlankRes.json()) as {
        asset: { assetId: string };
        version: { versionId: string; semver: string };
      };

      // 2. Save derived pixel-edit version on existing asset -> uses CANONICAL_ARTWORK and preserves ORIGINAL
      const editedPng = buildCustomRgbaPng(24, 40, (x, y) =>
        y >= 8 && y <= 10 && x >= 4 && x <= 8
          ? { r: 90, g: 220, b: 160, a: 255 }
          : { r: 0, g: 0, b: 0, a: 0 },
      );
      const editedSha = computeSha256Hex(editedPng);

      const editRes = await fetch(
        `${srv.baseUrl}/api/library/assets/${blankAsset.asset.assetId}/versions/pixel-edit`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            parentVersionId: blankAsset.version.versionId,
            pngBase64: Buffer.from(editedPng).toString('base64'),
            alphaProfile: 'binary_pixel_art',
            notes: 'Added moss trim in Artwork Studio',
            setAsPreferred: true,
          }),
        },
      );
      expect(editRes.status).toBe(201);
      const editBody = (await editRes.json()) as {
        version: {
          versionId: string;
          semver: string;
          versionRelationships: {
            versionClass: string;
            derivationOperation: string;
            parentVersionId: string | null;
            rootOriginalVersionId: string | null;
            sourceBlobSha256: string;
          };
          records: {
            technicalValidation: { status: string };
            editorialApproval: { status: string };
          };
        };
      };
      expect(editBody.version.versionRelationships.versionClass).toBe('WORKING_COPY');
      expect(editBody.version.versionRelationships.derivationOperation).toBe('pixel_edit');
      expect(editBody.version.versionRelationships.parentVersionId).toBe(blankAsset.version.versionId);
      expect(editBody.version.versionRelationships.rootOriginalVersionId).toBe(
        blankAsset.version.versionId,
      );
      expect(editBody.version.versionRelationships.sourceBlobSha256).toBe(editedSha);
      expect(editBody.version.records.technicalValidation.status).toBe('PENDING');
      expect(editBody.version.records.editorialApproval.status).toBe('PENDING');

      // Check blob roles on asset details: original stays ORIGINAL, derived uses CANONICAL_ARTWORK
      const detailRes = await fetch(`${srv.baseUrl}/api/library/assets/${blankAsset.asset.assetId}`);
      const detail = (await detailRes.json()) as {
        versionBlobRoles: Record<string, string>;
        versions: Array<{ versionId: string }>;
      };
      expect(detail.versions.length).toBe(2);
      expect(detail.versionBlobRoles[originalSha]).toBe('ORIGINAL');
      expect(detail.versionBlobRoles[editedSha]).toBe('CANONICAL_ARTWORK');

      // 3. Create a standalone artwork derived from that Library asset (using sourceAssetRef without pngBase64)
      const branchRes = await fetch(`${srv.baseUrl}/api/library/assets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: 'frost-totem-variant',
          assetKind: 'prop',
          logicalCategory: 'props_and_objects',
          alphaProfile: 'binary_pixel_art',
          displayName: 'Frost Totem Variant',
          description: 'Winter variant seeded from Forest Totem.',
          sourceAttribution: 'Derived from Forest Totem',
          tags: ['winter', 'variant'],
          sourceAssetRef: {
            assetId: blankAsset.asset.assetId,
            versionId: editBody.version.versionId,
          },
        }),
      });
      expect(branchRes.status).toBe(201);
      const branchAsset = (await branchRes.json()) as {
        asset: { assetId: string };
        version: {
          versionId: string;
          versionRelationships: {
            sourceBlobSha256: string;
            compositeSourceRefs: Array<{ assetId: string; versionId: string }>;
          };
        };
      };
      expect(branchAsset.version.versionRelationships.sourceBlobSha256).toBe(editedSha);
      expect(branchAsset.version.versionRelationships.compositeSourceRefs).toEqual([
        {
          assetId: blankAsset.asset.assetId,
          versionId: editBody.version.versionId,
        },
      ]);

      // Provenance report on Forest Totem shows downstream dependent Frost Totem Variant
      const provRes = await fetch(
        `${srv.baseUrl}/api/library/assets/${blankAsset.asset.assetId}/provenance`,
      );
      expect(provRes.status).toBe(200);
      const provBody = (await provRes.json()) as {
        ok: true;
        provenance: {
          downstreamDependents: Array<{
            referencingAssetId: string;
            referencingVersionId: string;
            referenceType: string;
            targetVersionId: string;
          }>;
        };
      };
      expect(provBody.provenance.downstreamDependents).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            referencingAssetId: branchAsset.asset.assetId,
            referencingVersionId: branchAsset.version.versionId,
            referenceType: 'composite_source',
            targetVersionId: editBody.version.versionId,
          }),
        ]),
      );

      const querySvc = new LibraryQueryService({
        repository: srv.bundle.repository,
        blobStore: srv.bundle.blobStore,
      });
      const audit = await querySvc.auditLibraryReferences();
      expect(audit.ok && audit.value.healthy).toBe(true);
    } finally {
      await srv.close();
    }
  });

  it('edits descriptive metadata without mutating immutable versions and rolls back cleanly on invalid or duplicate updates', async () => {
    const dir = makeTempDir('rpg-m3s2-meta-');
    const srv = await startTestServer(dir);

    try {
      const pngA = buildCustomRgbaPng(16, 16, () => ({ r: 100, g: 140, b: 220, a: 255 }));
      const pngB = buildCustomRgbaPng(16, 16, () => ({ r: 220, g: 140, b: 100, a: 255 }));

      const resA = await fetch(`${srv.baseUrl}/api/library/assets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: 'knight-helm-a',
          assetKind: 'equipment',
          logicalCategory: 'armor_and_clothing',
          pngBase64: Buffer.from(pngA).toString('base64'),
          alphaProfile: 'binary_pixel_art',
          displayName: 'Knight Helm A',
          description: 'Initial helm description',
          sourceAttribution: 'Workshop',
          tags: ['armor'],
          customMetadata: { rarity: 'common' },
        }),
      });
      const createdA = (await resA.json()) as {
        asset: { assetId: string };
        version: { versionId: string; semver: string; versionRelationships: { sourceBlobSha256: string } };
      };

      await fetch(`${srv.baseUrl}/api/library/assets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: 'occupied-slug',
          assetKind: 'equipment',
          logicalCategory: 'armor_and_clothing',
          pngBase64: Buffer.from(pngB).toString('base64'),
          alphaProfile: 'binary_pixel_art',
          displayName: 'Occupied Item',
        }),
      });

      // Valid metadata update succeeds
      const patchRes = await fetch(
        `${srv.baseUrl}/api/library/assets/${createdA.asset.assetId}/metadata`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            slug: 'royal-knight-helm',
            assetKind: 'equipment',
            logicalCategory: 'armor_and_clothing',
            displayName: 'Royal Knight Helm',
            description: 'Gilded steel helm worn by palace guards.',
            sourceAttribution: 'Lead Sprite Artist',
            tags: ['armor', 'royal', 'steel'],
            customMetadata: { rarity: 'rare', defense: '14' },
          }),
        },
      );
      expect(patchRes.status).toBe(200);
      const patched = (await patchRes.json()) as {
        ok: true;
        asset: { slug: string; tags: string[] };
        descriptiveMetadata: {
          displayName: string;
          description: string;
          sourceAttribution: string;
          customMetadata: Record<string, string>;
        };
      };
      expect(patched.asset.slug).toBe('royal-knight-helm');
      expect(patched.asset.tags).toEqual(['armor', 'royal', 'steel']);
      expect(patched.descriptiveMetadata.displayName).toBe('Royal Knight Helm');
      expect(patched.descriptiveMetadata.customMetadata).toEqual({
        rarity: 'rare',
        defense: '14',
      });

      // Duplicate slug failure leaves metadata intact (no partial write)
      const conflictPatch = await fetch(
        `${srv.baseUrl}/api/library/assets/${createdA.asset.assetId}/metadata`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            slug: 'occupied-slug',
            displayName: 'Should Rollback Name',
          }),
        },
      );
      expect(conflictPatch.status).toBe(409);

      // Non-existent sourceAssetRef on asset creation returns 404 and stores no partial records
      const invalidBranch = await fetch(`${srv.baseUrl}/api/library/assets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: 'broken-branch',
          assetKind: 'prop',
          logicalCategory: 'props_and_objects',
          alphaProfile: 'binary_pixel_art',
          sourceAssetRef: {
            assetId: 'missing-asset-id',
            versionId: 'missing-version-id',
          },
        }),
      });
      expect(invalidBranch.status).toBe(404);

      // Verify immutable version unchanged and rolled-back name did not persist
      const verifyRes = await fetch(`${srv.baseUrl}/api/library/assets/${createdA.asset.assetId}`);
      const verifyBody = (await verifyRes.json()) as {
        asset: { slug: string };
        descriptiveMetadata: { displayName: string; customMetadata: Record<string, string> };
        versions: Array<{
          versionId: string;
          semver: string;
          versionRelationships: { sourceBlobSha256: string };
        }>;
      };
      expect(verifyBody.asset.slug).toBe('royal-knight-helm');
      expect(verifyBody.descriptiveMetadata.displayName).toBe('Royal Knight Helm');
      expect(verifyBody.descriptiveMetadata.customMetadata).toEqual({
        rarity: 'rare',
        defense: '14',
      });
      expect(verifyBody.versions).toHaveLength(1);
      expect(verifyBody.versions[0].versionId).toBe(createdA.version.versionId);
      expect(verifyBody.versions[0].versionRelationships.sourceBlobSha256).toBe(
        createdA.version.versionRelationships.sourceBlobSha256,
      );

      // Corrupt pixel-edit PNG does not create a version
      const badEdit = await fetch(
        `${srv.baseUrl}/api/library/assets/${createdA.asset.assetId}/versions/pixel-edit`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            parentVersionId: createdA.version.versionId,
            pngBase64: Buffer.from('not-a-png').toString('base64'),
          }),
        },
      );
      expect(badEdit.status).toBe(400);
      const afterBadEdit = await fetch(`${srv.baseUrl}/api/library/assets/${createdA.asset.assetId}`);
      const afterBadBody = (await afterBadEdit.json()) as { versions: unknown[] };
      expect(afterBadBody.versions).toHaveLength(1);
    } finally {
      await srv.close();
    }
  });

  it('preserves Artwork Studio custom categories, metadata, ORIGINAL + CANONICAL_ARTWORK blobs across encrypted .rpgsave export/restore', async () => {
    const srcDir = makeTempDir('rpg-m3s2-save-src-');
    const dstDir = makeTempDir('rpg-m3s2-save-dst-');
    const srcSrv = await startTestServer(srcDir);
    const dstSrv = await startTestServer(dstDir);

    try {
      // Create custom category + original PNG + pixel-edit derived version + rich metadata
      await fetch(`${srcSrv.baseUrl}/api/library/artwork/categories`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: 'Dungeon Trims',
          defaultAssetKind: 'terrain_tile',
          description: 'Stone trims and arches.',
        }),
      });

      const origPng = buildCustomRgbaPng(20, 12, () => ({ r: 120, g: 120, b: 140, a: 255 }));
      const editPng = buildCustomRgbaPng(20, 12, (x) =>
        x < 5
          ? { r: 240, g: 200, b: 40, a: 255 }
          : { r: 120, g: 120, b: 140, a: 255 },
      );

      const createRes = await fetch(`${srcSrv.baseUrl}/api/library/assets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: 'crypt-arch-trim',
          assetKind: 'terrain_tile',
          logicalCategory: 'dungeon_trims',
          pngBase64: Buffer.from(origPng).toString('base64'),
          alphaProfile: 'binary_pixel_art',
          displayName: 'Crypt Arch Trim',
          description: 'Mossy crypt archway border.',
          sourceAttribution: 'Studio Tile Artist',
          tags: ['crypt', 'tileset'],
          customMetadata: { tilesize: '20x12' },
        }),
      });
      const created = (await createRes.json()) as {
        asset: { assetId: string };
        version: { versionId: string };
      };

      const editRes = await fetch(
        `${srcSrv.baseUrl}/api/library/assets/${created.asset.assetId}/versions/pixel-edit`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            parentVersionId: created.version.versionId,
            pngBase64: Buffer.from(editPng).toString('base64'),
            notes: 'Gold keystone detail',
          }),
        },
      );
      expect(editRes.status).toBe(201);

      // Export encrypted .rpgsave
      const exportRes = await fetch(`${srcSrv.baseUrl}/api/library/save/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'artwork-studio-backup-pass' }),
      });
      expect(exportRes.status).toBe(200);
      const archiveBytes = new Uint8Array(await exportRes.arrayBuffer());

      // Restore onto fresh destination server
      const form = new FormData();
      form.append('password', 'artwork-studio-backup-pass');
      form.append('confirmReplace', 'true');
      form.append(
        'archive',
        new Blob([archiveBytes], { type: 'application/octet-stream' }),
        'artwork-backup.rpgsave',
      );
      const restoreRes = await fetch(`${dstSrv.baseUrl}/api/library/save/restore-upload`, {
        method: 'POST',
        body: form,
      });
      expect(restoreRes.status).toBe(200);

      // Verify Artwork Studio catalog & asset details on restored server
      const dstCatalogRes = await fetch(`${dstSrv.baseUrl}/api/library/artwork/catalog`);
      const dstCatalog = (await dstCatalogRes.json()) as {
        ok: true;
        categories: Array<{ id: string }>;
        items: ArtworkCatalogItem[];
      };
      expect(dstCatalog.categories.some((c) => c.id === 'dungeon_trims')).toBe(true);
      expect(dstCatalog.items).toHaveLength(1);
      expect(dstCatalog.items[0].metadata.displayName).toBe('Crypt Arch Trim');
      expect(dstCatalog.items[0].metadata.customMetadata).toEqual({ tilesize: '20x12' });
      expect(dstCatalog.items[0].versionCount).toBe(2);
      expect(dstCatalog.items[0].preferredVersion?.blobRole).toBe('CANONICAL_ARTWORK');

      const dstDetailRes = await fetch(
        `${dstSrv.baseUrl}/api/library/assets/${created.asset.assetId}`,
      );
      const dstDetail = (await dstDetailRes.json()) as {
        versions: unknown[];
        descriptiveMetadata: { sourceAttribution: string };
      };
      expect(dstDetail.versions).toHaveLength(2);
      expect(dstDetail.descriptiveMetadata.sourceAttribution).toBe('Studio Tile Artist');
    } finally {
      await srcSrv.close();
      await dstSrv.close();
    }
  });
});
