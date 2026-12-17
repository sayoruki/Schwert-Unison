import crypto from 'node:crypto';
import { normalizeSlug } from '../artwork-studio/index.ts';
import type { IntegerPixelRect } from '../contracts/common.ts';
import {
  DEFAULT_LOGICAL_TILE_SIZE,
  type DepthAnchor,
  type ElevationMetadata,
  type GroundAnchor,
  type OverlapFadeBehavior,
  type RenderBand,
  type SpatialCollisionShape,
  validateElevationMetadata,
  validateSpatialObjectMetadata,
} from '../spatial/index.ts';
import { StorageError, type StorageResult, errResult, okResult } from '../storage/errors.ts';
import type { LocalFsBlobStore } from '../storage/fs/LocalFsBlobStore.ts';
import { parsePngDimensions } from '../storage/sha256.ts';
import type { SqliteLibraryRepository } from '../storage/sqlite/SqliteLibraryRepository.ts';
import {
  ENV_OBJECT_DEF_PREFIX,
  ENV_STRUCTURE_DEF_PREFIX,
  ENV_TERRAIN_SET_PREFIX,
  type EnvironmentDefinitionPin,
  type EnvironmentLibraryAssetRef,
  type EnvironmentObjectCategory,
  type EnvironmentObjectDefRecord,
  EnvironmentObjectDefRecordSchema,
  type EnvironmentObjectOrientation,
  type EnvironmentObjectRevision,
  type EnvironmentReferencedAssetSummary,
  type EnvironmentValidationIssue,
  type EnvironmentValidationReport,
  type ModularStructureCategory,
  type ModularStructureDefRecord,
  ModularStructureDefRecordSchema,
  type ModularStructurePart,
  type ModularStructureRevision,
  type StructureEntranceSocket,
  type TerrainTileDefinition,
  type TerrainTileSetRecord,
  TerrainTileSetRecordSchema,
  type TerrainTileSetRevision,
  getEnvironmentObjectSettingKey,
  getModularStructureSettingKey,
  getTerrainSetSettingKey,
} from './types.ts';

export interface EnvironmentServerDeps {
  repository: SqliteLibraryRepository;
  blobStore: LocalFsBlobStore;
}

function isRectWithinDimensions(
  rect: IntegerPixelRect,
  dims: { width: number; height: number },
): boolean {
  return (
    rect.x >= 0 &&
    rect.y >= 0 &&
    rect.width > 0 &&
    rect.height > 0 &&
    rect.x + rect.width <= dims.width &&
    rect.y + rect.height <= dims.height
  );
}

/**
 * Resolves an immutable Library asset version reference and verifies its SHA-256 blob on disk.
 * Never alters or duplicates source artwork.
 */
export async function resolveEnvironmentAssetRefFromLibrary(
  deps: EnvironmentServerDeps,
  input: {
    assetId: string;
    versionId?: string | null;
    sourceRegion?: IntegerPixelRect | null;
  },
): Promise<StorageResult<EnvironmentLibraryAssetRef>> {
  const assetRes = await deps.repository.getAssetById(input.assetId);
  if (!assetRes.ok) return assetRes;
  if (!assetRes.value) {
    return errResult(
      new StorageError('ASSET_NOT_FOUND', `Library asset "${input.assetId}" not found`),
    );
  }

  const versionsRes = await deps.repository.listVersions(input.assetId);
  if (!versionsRes.ok) return versionsRes;

  let targetVersion = undefined;
  if (input.versionId) {
    targetVersion = versionsRes.value.find((v) => v.versionId === input.versionId);
    if (!targetVersion) {
      return errResult(
        new StorageError(
          'VERSION_NOT_FOUND',
          `Exact immutable version "${input.versionId}" does not exist on asset "${input.assetId}"`,
        ),
      );
    }
  } else {
    targetVersion =
      (assetRes.value.currentPreferredVersionId
        ? versionsRes.value.find((v) => v.versionId === assetRes.value!.currentPreferredVersionId)
        : undefined) ?? versionsRes.value[versionsRes.value.length - 1];
  }

  if (!targetVersion) {
    return errResult(
      new StorageError('VERSION_NOT_FOUND', `No immutable versions found for "${input.assetId}"`),
    );
  }

  const sha = targetVersion.versionRelationships.sourceBlobSha256;
  const integrityRes = await deps.blobStore.verifyBlobIntegrity(sha);
  if (!integrityRes.ok) return integrityRes;
  if (!integrityRes.value.exists) {
    return errResult(
      new StorageError('BLOB_NOT_FOUND', `Source blob "${sha}" is missing from blob store`),
    );
  }
  if (!integrityRes.value.valid) {
    return errResult(
      new StorageError(
        'CHECKSUM_MISMATCH',
        `Source blob "${sha}" failed SHA-256 verification (actual ${integrityRes.value.actualSha256 ?? 'unknown'})`,
      ),
    );
  }

  const naturalDimensions = targetVersion.metrics.originalSourceDimensions;
  if (input.sourceRegion && !isRectWithinDimensions(input.sourceRegion, naturalDimensions)) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        `sourceRegion (${input.sourceRegion.x},${input.sourceRegion.y} ${input.sourceRegion.width}x${input.sourceRegion.height}) exceeds natural image dimensions (${naturalDimensions.width}x${naturalDimensions.height})`,
      ),
    );
  }

  return okResult({
    assetId: assetRes.value.assetId,
    versionId: targetVersion.versionId,
    rootOriginalVersionId: targetVersion.versionRelationships.rootOriginalVersionId,
    sourceBlobSha256: sha,
    naturalDimensions,
    sourceRegion: input.sourceRegion ?? null,
    assetSlug: assetRes.value.slug,
    versionSemver: targetVersion.semver,
  });
}

async function verifyAssetReferenceIntegrity(
  deps: EnvironmentServerDeps,
  ref: EnvironmentLibraryAssetRef,
  fieldPrefix: string,
): Promise<EnvironmentValidationIssue[]> {
  const issues: EnvironmentValidationIssue[] = [];

  const assetRes = await deps.repository.getAssetById(ref.assetId);
  if (!assetRes.ok || !assetRes.value) {
    issues.push({
      severity: 'error',
      code: 'MISSING_LIBRARY_ASSET',
      field: `${fieldPrefix}.assetId`,
      message: `Referenced Library asset "${ref.assetId}" does not exist.`,
    });
    return issues;
  }

  const verRes = await deps.repository.getVersion(ref.assetId, ref.versionId);
  if (!verRes.ok || !verRes.value) {
    issues.push({
      severity: 'error',
      code: 'MISSING_ASSET_VERSION',
      field: `${fieldPrefix}.versionId`,
      message: `Referenced immutable version "${ref.versionId}" does not exist on asset "${ref.assetId}".`,
    });
    return issues;
  }

  const expectedSha = verRes.value.versionRelationships.sourceBlobSha256;
  if (ref.sourceBlobSha256 !== expectedSha) {
    issues.push({
      severity: 'error',
      code: 'VERSION_BLOB_SHA_MISMATCH',
      field: `${fieldPrefix}.sourceBlobSha256`,
      message: `Pinned SHA-256 "${ref.sourceBlobSha256}" does not match immutable version SHA-256 "${expectedSha}".`,
    });
    return issues;
  }

  const integrityRes = await deps.blobStore.verifyBlobIntegrity(ref.sourceBlobSha256);
  if (!integrityRes.ok) {
    issues.push({
      severity: 'error',
      code: 'BLOB_VERIFICATION_FAILED',
      field: `${fieldPrefix}.sourceBlobSha256`,
      message: integrityRes.error.message,
    });
    return issues;
  }

  if (!integrityRes.value.exists) {
    issues.push({
      severity: 'error',
      code: 'MISSING_BLOB',
      field: `${fieldPrefix}.sourceBlobSha256`,
      message: `Immutable blob "${ref.sourceBlobSha256}" is missing from LocalFsBlobStore.`,
    });
    return issues;
  }

  if (!integrityRes.value.valid) {
    issues.push({
      severity: 'error',
      code: 'CORRUPTED_BLOB',
      field: `${fieldPrefix}.sourceBlobSha256`,
      message: `Immutable blob "${ref.sourceBlobSha256}" failed SHA-256 verification (actual ${integrityRes.value.actualSha256 ?? 'unknown'}).`,
    });
    return issues;
  }

  const blobRes = await deps.blobStore.getBlob(ref.sourceBlobSha256);
  if (!blobRes.ok) {
    issues.push({
      severity: 'error',
      code: 'BLOB_READ_FAILED',
      field: `${fieldPrefix}.sourceBlobSha256`,
      message: blobRes.error.message,
    });
    return issues;
  }

  const pngDims = parsePngDimensions(blobRes.value.bytes);
  if (!pngDims) {
    issues.push({
      severity: 'error',
      code: 'INVALID_PNG_BLOB',
      field: `${fieldPrefix}.sourceBlobSha256`,
      message: `Blob "${ref.sourceBlobSha256}" does not contain valid PNG header dimensions.`,
    });
    return issues;
  }

  if (
    pngDims.width !== ref.naturalDimensions.width ||
    pngDims.height !== ref.naturalDimensions.height
  ) {
    issues.push({
      severity: 'error',
      code: 'IMAGE_DIMENSIONS_MISMATCH',
      field: `${fieldPrefix}.naturalDimensions`,
      message: `Declared naturalDimensions (${ref.naturalDimensions.width}x${ref.naturalDimensions.height}) do not match PNG dimensions (${pngDims.width}x${pngDims.height}).`,
    });
  }

  if (ref.sourceRegion && !isRectWithinDimensions(ref.sourceRegion, pngDims)) {
    issues.push({
      severity: 'error',
      code: 'SOURCE_REGION_OUT_OF_BOUNDS',
      field: `${fieldPrefix}.sourceRegion`,
      message: `sourceRegion (${ref.sourceRegion.x},${ref.sourceRegion.y} ${ref.sourceRegion.width}x${ref.sourceRegion.height}) exceeds natural image bounds (${pngDims.width}x${pngDims.height}).`,
    });
  }

  return issues;
}

// =========================================================================
// 1. Terrain Tile Set Persistence & Validation
// =========================================================================

export function listTerrainSetsFromSettings(
  repository: SqliteLibraryRepository,
): TerrainTileSetRecord[] {
  const settings = repository.getAllSettings();
  const out: TerrainTileSetRecord[] = [];
  for (const [key, value] of Object.entries(settings)) {
    if (!key.startsWith(ENV_TERRAIN_SET_PREFIX)) continue;
    const parsed = TerrainTileSetRecordSchema.safeParse(value);
    if (parsed.success) {
      out.push(parsed.data);
    }
  }
  out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return out;
}

export function getTerrainSetFromSettings(
  repository: SqliteLibraryRepository,
  terrainSetId: string,
): StorageResult<TerrainTileSetRecord> {
  const settings = repository.getAllSettings();
  const raw = settings[getTerrainSetSettingKey(terrainSetId)];
  if (!raw) {
    return errResult(
      new StorageError('ASSET_NOT_FOUND', `Terrain tile set "${terrainSetId}" not found`),
    );
  }
  const parsed = TerrainTileSetRecordSchema.safeParse(raw);
  if (!parsed.success) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        `Terrain tile set "${terrainSetId}" failed schema validation`,
      ),
    );
  }
  return okResult(parsed.data);
}

export async function validateTerrainTileSetRevision(
  deps: EnvironmentServerDeps,
  revision: TerrainTileSetRevision,
): Promise<EnvironmentValidationReport> {
  const errors: EnvironmentValidationIssue[] = [];
  const warnings: EnvironmentValidationIssue[] = [];

  if (!Number.isInteger(revision.tileWidth) || revision.tileWidth <= 0) {
    errors.push({
      severity: 'error',
      code: 'INVALID_TILE_DIMENSIONS',
      field: 'tileWidth',
      message: 'tileWidth must be a positive integer.',
    });
  }
  if (!Number.isInteger(revision.tileHeight) || revision.tileHeight <= 0) {
    errors.push({
      severity: 'error',
      code: 'INVALID_TILE_DIMENSIONS',
      field: 'tileHeight',
      message: 'tileHeight must be a positive integer.',
    });
  }

  const assetIssues = await verifyAssetReferenceIntegrity(
    deps,
    revision.sourceAsset,
    'sourceAsset',
  );
  errors.push(...assetIssues);

  const seenTileIds = new Set<string>();
  const dims = revision.sourceAsset.naturalDimensions;

  for (let i = 0; i < revision.tiles.length; i += 1) {
    const tile = revision.tiles[i];
    if (seenTileIds.has(tile.tileId)) {
      errors.push({
        severity: 'error',
        code: 'DUPLICATE_TILE_ID',
        field: `tiles[${i}].tileId`,
        message: `Duplicate tileId "${tile.tileId}" within terrain set revision.`,
      });
    }
    seenTileIds.add(tile.tileId);

    if (!isRectWithinDimensions(tile.sourceRegion, dims)) {
      errors.push({
        severity: 'error',
        code: 'TILE_SOURCE_REGION_OUT_OF_BOUNDS',
        field: `tiles[${i}].sourceRegion`,
        message: `Tile "${tile.tileId}" region (${tile.sourceRegion.x},${tile.sourceRegion.y} ${tile.sourceRegion.width}x${tile.sourceRegion.height}) exceeds sheet bounds (${dims.width}x${dims.height}).`,
      });
    }

    const elevCheck = validateElevationMetadata(tile.elevation, `tiles[${i}].elevation`);
    for (const issue of elevCheck.errors) {
      errors.push({ ...issue });
    }
    for (const issue of elevCheck.warnings) {
      warnings.push({ ...issue });
    }

    if (tile.surfaceClassification === 'blocked' && tile.walkable) {
      warnings.push({
        severity: 'warning',
        code: 'WALKABILITY_CLASSIFICATION_MISMATCH',
        field: `tiles[${i}].walkable`,
        message: `Tile "${tile.tileId}" has surfaceClassification="blocked" while walkable=true.`,
      });
    }
    if (
      (tile.surfaceClassification === 'walkable' || tile.surfaceClassification === 'bridge_deck') &&
      !tile.walkable
    ) {
      warnings.push({
        severity: 'warning',
        code: 'WALKABILITY_CLASSIFICATION_MISMATCH',
        field: `tiles[${i}].walkable`,
        message: `Tile "${tile.tileId}" has surfaceClassification="${tile.surfaceClassification}" while walkable=false.`,
      });
    }
  }

  if (revision.tiles.length === 0) {
    warnings.push({
      severity: 'warning',
      code: 'NO_TILES_DEFINED',
      field: 'tiles',
      message: 'Terrain set revision currently defines zero tiles.',
    });
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

function buildTerrainReferencedAssets(
  sourceAsset: EnvironmentLibraryAssetRef,
): EnvironmentReferencedAssetSummary[] {
  return [
    {
      refRole: 'terrain_sheet',
      assetId: sourceAsset.assetId,
      versionId: sourceAsset.versionId,
      rootOriginalVersionId: sourceAsset.rootOriginalVersionId,
      sourceBlobSha256: sourceAsset.sourceBlobSha256,
      assetSlug: sourceAsset.assetSlug,
      versionSemver: sourceAsset.versionSemver,
    },
  ];
}

function resolveUniqueSlug<T extends { slug: string }>(
  existing: T[],
  requestedSlug: string,
  excludeIdCheck?: (item: T) => boolean,
): StorageResult<string> {
  const slug = normalizeSlug(requestedSlug);
  if (!slug) {
    return errResult(
      new StorageError('VALIDATION_CONTRACT_ERROR', 'A non-empty alphanumeric slug is required'),
    );
  }
  const conflict = existing.find((item) => {
    if (excludeIdCheck?.(item)) return false;
    return item.slug === slug;
  });
  if (conflict) {
    return errResult(
      new StorageError('IMMUTABLE_VERSION_CONFLICT', `Slug "${slug}" is already in use`),
    );
  }
  return okResult(slug);
}

export async function createTerrainTileSet(
  deps: EnvironmentServerDeps,
  input: {
    title: string;
    slug?: string;
    description?: string;
    tags?: string[];
    tileWidth?: number;
    tileHeight?: number;
    sourceAssetId: string;
    sourceVersionId?: string | null;
    tiles?: TerrainTileDefinition[];
    authorId?: string;
    summary?: string;
    notes?: string;
  },
): Promise<
  StorageResult<{ terrainSet: TerrainTileSetRecord; validation: EnvironmentValidationReport }>
> {
  const now = new Date().toISOString();
  const terrainSetId = `tset-${crypto.randomUUID()}`;
  const title = input.title.trim();
  const existing = listTerrainSetsFromSettings(deps.repository);
  const slugRes = resolveUniqueSlug(existing, input.slug?.trim() || title);
  if (!slugRes.ok) return slugRes;

  const assetRes = await resolveEnvironmentAssetRefFromLibrary(deps, {
    assetId: input.sourceAssetId,
    versionId: input.sourceVersionId,
  });
  if (!assetRes.ok) return assetRes;

  const revisionId = `tsetrev-${crypto.randomUUID()}`;
  const authorId = input.authorId?.trim() || 'studio-local-user';
  const revision: TerrainTileSetRevision = {
    terrainSetId,
    revisionId,
    revisionNumber: 1,
    parentRevisionId: null,
    createdAt: now,
    authorId,
    operation: 'create',
    summary: input.summary?.trim() || `Created terrain tile set "${title}" (rev 1).`,
    tileWidth: input.tileWidth ?? DEFAULT_LOGICAL_TILE_SIZE.width,
    tileHeight: input.tileHeight ?? DEFAULT_LOGICAL_TILE_SIZE.height,
    sourceAsset: assetRes.value,
    tiles: input.tiles ?? [],
    referencedAssets: buildTerrainReferencedAssets(assetRes.value),
    notes: input.notes ?? '',
  };

  const record = TerrainTileSetRecordSchema.parse({
    terrainSetId,
    title,
    slug: slugRes.value,
    description: input.description ?? '',
    tags: input.tags ?? [],
    currentRevision: 1,
    currentRevisionId: revisionId,
    revisions: [revision],
    provenance: {
      authorId,
      createdAt: now,
      derivedFromDefinitionId: null,
      derivedFromRevisionId: null,
    },
    createdAt: now,
    updatedAt: now,
  });

  const validation = await validateTerrainTileSetRevision(deps, record.revisions[0]);
  if (!validation.valid) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        validation.errors[0]?.message ?? 'Terrain tile set failed validation',
      ),
    );
  }

  deps.repository.setSetting(getTerrainSetSettingKey(record.terrainSetId), record);
  return okResult({ terrainSet: record, validation });
}

export async function saveImmutableTerrainSetRevision(
  deps: EnvironmentServerDeps,
  terrainSetId: string,
  input: {
    title?: string;
    slug?: string;
    description?: string;
    tags?: string[];
    parentRevisionId?: string | null;
    operation?: 'update' | 'branch_from_revision';
    summary: string;
    tileWidth?: number;
    tileHeight?: number;
    sourceAsset?: { assetId: string; versionId?: string | null } | null;
    tiles?: TerrainTileDefinition[];
    authorId?: string;
    notes?: string;
  },
): Promise<
  StorageResult<{
    terrainSet: TerrainTileSetRecord;
    revision: TerrainTileSetRevision;
    validation: EnvironmentValidationReport;
  }>
> {
  const existingRes = getTerrainSetFromSettings(deps.repository, terrainSetId);
  if (!existingRes.ok) return existingRes;
  const existing = existingRes.value;

  const allSets = listTerrainSetsFromSettings(deps.repository);
  const nextSlugRes = input.slug
    ? resolveUniqueSlug(allSets, input.slug, (item) => item.terrainSetId === terrainSetId)
    : okResult(existing.slug);
  if (!nextSlugRes.ok) return nextSlugRes;

  const baseRev =
    (input.parentRevisionId
      ? existing.revisions.find((r) => r.revisionId === input.parentRevisionId)
      : undefined) ??
    existing.revisions.find((r) => r.revisionId === existing.currentRevisionId) ??
    existing.revisions[existing.revisions.length - 1];

  if (!baseRev) {
    return errResult(
      new StorageError('VERSION_NOT_FOUND', 'Base terrain tile set revision not found'),
    );
  }

  const nextSourceAsset = input.sourceAsset
    ? await resolveEnvironmentAssetRefFromLibrary(deps, {
        assetId: input.sourceAsset.assetId,
        versionId: input.sourceAsset.versionId,
      })
    : okResult(baseRev.sourceAsset);
  if (!nextSourceAsset.ok) return nextSourceAsset;

  const now = new Date().toISOString();
  const nextRevNumber =
    Math.max(...existing.revisions.map((r) => r.revisionNumber), existing.currentRevision) + 1;
  const nextRevId = `tsetrev-${crypto.randomUUID()}`;
  const authorId = input.authorId?.trim() || existing.provenance.authorId || 'studio-local-user';

  const newRevision: TerrainTileSetRevision = {
    terrainSetId,
    revisionId: nextRevId,
    revisionNumber: nextRevNumber,
    parentRevisionId: baseRev.revisionId,
    createdAt: now,
    authorId,
    operation: input.operation ?? 'update',
    summary: input.summary.trim(),
    tileWidth: input.tileWidth ?? baseRev.tileWidth,
    tileHeight: input.tileHeight ?? baseRev.tileHeight,
    sourceAsset: nextSourceAsset.value,
    tiles: input.tiles ?? baseRev.tiles,
    referencedAssets: buildTerrainReferencedAssets(nextSourceAsset.value),
    notes: input.notes ?? baseRev.notes,
  };

  // Validate candidate before persisting; never overwrite existing.revisions entries
  const candidate = TerrainTileSetRecordSchema.parse({
    ...existing,
    title: input.title !== undefined ? input.title.trim() || existing.title : existing.title,
    slug: nextSlugRes.value,
    description: input.description ?? existing.description,
    tags: input.tags ?? existing.tags,
    currentRevision: nextRevNumber,
    currentRevisionId: nextRevId,
    revisions: [...existing.revisions, newRevision],
    updatedAt: now,
  });

  const savedRev = candidate.revisions[candidate.revisions.length - 1];
  const validation = await validateTerrainTileSetRevision(deps, savedRev);
  if (!validation.valid) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        validation.errors[0]?.message ?? 'Terrain tile set revision failed validation',
      ),
    );
  }

  deps.repository.setSetting(getTerrainSetSettingKey(candidate.terrainSetId), candidate);
  return okResult({ terrainSet: candidate, revision: savedRev, validation });
}

// =========================================================================
// 2. Environment Object Definition Persistence & Validation
// =========================================================================

export function listEnvironmentObjectsFromSettings(
  repository: SqliteLibraryRepository,
): EnvironmentObjectDefRecord[] {
  const settings = repository.getAllSettings();
  const out: EnvironmentObjectDefRecord[] = [];
  for (const [key, value] of Object.entries(settings)) {
    if (!key.startsWith(ENV_OBJECT_DEF_PREFIX)) continue;
    const parsed = EnvironmentObjectDefRecordSchema.safeParse(value);
    if (parsed.success) {
      out.push(parsed.data);
    }
  }
  out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return out;
}

export function getEnvironmentObjectFromSettings(
  repository: SqliteLibraryRepository,
  objectDefId: string,
): StorageResult<EnvironmentObjectDefRecord> {
  const settings = repository.getAllSettings();
  const raw = settings[getEnvironmentObjectSettingKey(objectDefId)];
  if (!raw) {
    return errResult(
      new StorageError('ASSET_NOT_FOUND', `Environment object definition "${objectDefId}" not found`),
    );
  }
  const parsed = EnvironmentObjectDefRecordSchema.safeParse(raw);
  if (!parsed.success) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        `Environment object definition "${objectDefId}" failed schema validation`,
      ),
    );
  }
  return okResult(parsed.data);
}

export async function validateEnvironmentObjectRevision(
  deps: EnvironmentServerDeps,
  revision: EnvironmentObjectRevision,
): Promise<EnvironmentValidationReport> {
  const errors: EnvironmentValidationIssue[] = [];
  const warnings: EnvironmentValidationIssue[] = [];

  const assetIssues = await verifyAssetReferenceIntegrity(
    deps,
    revision.sourceAsset,
    'sourceAsset',
  );
  errors.push(...assetIssues);

  const effectiveVisualDims = revision.sourceAsset.sourceRegion
    ? {
        width: revision.sourceAsset.sourceRegion.width,
        height: revision.sourceAsset.sourceRegion.height,
      }
    : revision.sourceAsset.naturalDimensions;

  const spatialCheck = validateSpatialObjectMetadata({
    groundAnchor: revision.groundAnchor,
    depthAnchor: revision.depthAnchor,
    collisionShape: revision.collisionShape,
    elevation: revision.elevation,
    renderBand: revision.renderBand,
    overlapBehavior: revision.overlapBehavior,
    visualDimensions: effectiveVisualDims,
    visualHeight: revision.visualHeight,
  });

  errors.push(...spatialCheck.errors);
  warnings.push(...spatialCheck.warnings);

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

function buildObjectReferencedAssets(
  sourceAsset: EnvironmentLibraryAssetRef,
): EnvironmentReferencedAssetSummary[] {
  return [
    {
      refRole: 'object_artwork',
      assetId: sourceAsset.assetId,
      versionId: sourceAsset.versionId,
      rootOriginalVersionId: sourceAsset.rootOriginalVersionId,
      sourceBlobSha256: sourceAsset.sourceBlobSha256,
      assetSlug: sourceAsset.assetSlug,
      versionSemver: sourceAsset.versionSemver,
    },
  ];
}

export async function createEnvironmentObjectDef(
  deps: EnvironmentServerDeps,
  input: {
    title: string;
    slug?: string;
    category?: EnvironmentObjectCategory;
    customCategoryLabel?: string | null;
    description?: string;
    tags?: string[];
    sourceAssetId: string;
    sourceVersionId?: string | null;
    sourceRegion?: IntegerPixelRect | null;
    groundAnchor?: GroundAnchor;
    depthAnchor?: DepthAnchor;
    visualHeight?: number;
    defaultScale?: number;
    orientation?: EnvironmentObjectOrientation;
    collisionShape?: SpatialCollisionShape;
    renderBand?: RenderBand;
    elevation?: ElevationMetadata;
    overlapBehavior?: OverlapFadeBehavior;
    authorId?: string;
    summary?: string;
    notes?: string;
  },
): Promise<
  StorageResult<{ objectDef: EnvironmentObjectDefRecord; validation: EnvironmentValidationReport }>
> {
  const now = new Date().toISOString();
  const objectDefId = `eobj-${crypto.randomUUID()}`;
  const title = input.title.trim();
  const existing = listEnvironmentObjectsFromSettings(deps.repository);
  const slugRes = resolveUniqueSlug(existing, input.slug?.trim() || title);
  if (!slugRes.ok) return slugRes;

  const assetRes = await resolveEnvironmentAssetRefFromLibrary(deps, {
    assetId: input.sourceAssetId,
    versionId: input.sourceVersionId,
    sourceRegion: input.sourceRegion ?? null,
  });
  if (!assetRes.ok) return assetRes;

  const visWidth = assetRes.value.sourceRegion?.width ?? assetRes.value.naturalDimensions.width;
  const visHeight = assetRes.value.sourceRegion?.height ?? assetRes.value.naturalDimensions.height;

  const revisionId = `eobjrev-${crypto.randomUUID()}`;
  const authorId = input.authorId?.trim() || 'studio-local-user';
  const revision: EnvironmentObjectRevision = {
    objectDefId,
    revisionId,
    revisionNumber: 1,
    parentRevisionId: null,
    createdAt: now,
    authorId,
    operation: 'create',
    summary: input.summary?.trim() || `Created environment object "${title}" (rev 1).`,
    sourceAsset: assetRes.value,
    groundAnchor: input.groundAnchor ?? {
      x: Math.round(visWidth / 2),
      y: visHeight,
      normalizedX: 0.5,
      normalizedY: 1,
      note: 'Default bottom-center ground anchor',
    },
    depthAnchor: input.depthAnchor ?? { offsetY: 0, depthBias: 0, tieBreaker: 0 },
    visualHeight: input.visualHeight ?? visHeight,
    defaultScale: input.defaultScale ?? 1,
    orientation: input.orientation ?? 'none',
    collisionShape: input.collisionShape ?? { shape: 'none' },
    renderBand: input.renderBand ?? 'y_sorted_actors',
    elevation: input.elevation ?? {
      elevationTier: 0,
      elevationPx: 0,
      walkableSurfaceElevationPx: null,
      blocksUnderneath: false,
    },
    overlapBehavior: input.overlapBehavior ?? {
      fadeOnActorOverlap: false,
      fadedOpacity: 0.35,
      overlapZoneRect: null,
    },
    referencedAssets: buildObjectReferencedAssets(assetRes.value),
    notes: input.notes ?? '',
  };

  const record = EnvironmentObjectDefRecordSchema.parse({
    objectDefId,
    title,
    slug: slugRes.value,
    category: input.category ?? 'custom_prop',
    customCategoryLabel: input.customCategoryLabel ?? null,
    description: input.description ?? '',
    tags: input.tags ?? [],
    currentRevision: 1,
    currentRevisionId: revisionId,
    revisions: [revision],
    provenance: {
      authorId,
      createdAt: now,
      derivedFromDefinitionId: null,
      derivedFromRevisionId: null,
    },
    createdAt: now,
    updatedAt: now,
  });

  const validation = await validateEnvironmentObjectRevision(deps, record.revisions[0]);
  if (!validation.valid) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        validation.errors[0]?.message ?? 'Environment object definition failed validation',
      ),
    );
  }

  deps.repository.setSetting(getEnvironmentObjectSettingKey(record.objectDefId), record);
  return okResult({ objectDef: record, validation });
}

export async function saveImmutableEnvironmentObjectRevision(
  deps: EnvironmentServerDeps,
  objectDefId: string,
  input: {
    title?: string;
    slug?: string;
    category?: EnvironmentObjectCategory;
    customCategoryLabel?: string | null;
    description?: string;
    tags?: string[];
    parentRevisionId?: string | null;
    operation?: 'update' | 'branch_from_revision';
    summary: string;
    sourceAsset?: {
      assetId: string;
      versionId?: string | null;
      sourceRegion?: IntegerPixelRect | null;
    } | null;
    groundAnchor?: GroundAnchor;
    depthAnchor?: DepthAnchor;
    visualHeight?: number;
    defaultScale?: number;
    orientation?: EnvironmentObjectOrientation;
    collisionShape?: SpatialCollisionShape;
    renderBand?: RenderBand;
    elevation?: ElevationMetadata;
    overlapBehavior?: OverlapFadeBehavior;
    authorId?: string;
    notes?: string;
  },
): Promise<
  StorageResult<{
    objectDef: EnvironmentObjectDefRecord;
    revision: EnvironmentObjectRevision;
    validation: EnvironmentValidationReport;
  }>
> {
  const existingRes = getEnvironmentObjectFromSettings(deps.repository, objectDefId);
  if (!existingRes.ok) return existingRes;
  const existing = existingRes.value;

  const allObjs = listEnvironmentObjectsFromSettings(deps.repository);
  const slugRes = input.slug
    ? resolveUniqueSlug(allObjs, input.slug, (item) => item.objectDefId === objectDefId)
    : okResult(existing.slug);
  if (!slugRes.ok) return slugRes;

  const baseRev =
    (input.parentRevisionId
      ? existing.revisions.find((r) => r.revisionId === input.parentRevisionId)
      : undefined) ??
    existing.revisions.find((r) => r.revisionId === existing.currentRevisionId) ??
    existing.revisions[existing.revisions.length - 1];

  if (!baseRev) {
    return errResult(
      new StorageError('VERSION_NOT_FOUND', 'Base environment object revision not found'),
    );
  }

  const nextSourceAsset = input.sourceAsset
    ? await resolveEnvironmentAssetRefFromLibrary(deps, {
        assetId: input.sourceAsset.assetId,
        versionId: input.sourceAsset.versionId,
        sourceRegion:
          input.sourceAsset.sourceRegion !== undefined
            ? input.sourceAsset.sourceRegion
            : baseRev.sourceAsset.sourceRegion,
      })
    : okResult(baseRev.sourceAsset);
  if (!nextSourceAsset.ok) return nextSourceAsset;

  const now = new Date().toISOString();
  const nextRevNumber =
    Math.max(...existing.revisions.map((r) => r.revisionNumber), existing.currentRevision) + 1;
  const nextRevId = `eobjrev-${crypto.randomUUID()}`;
  const authorId = input.authorId?.trim() || existing.provenance.authorId || 'studio-local-user';

  const newRevision: EnvironmentObjectRevision = {
    objectDefId,
    revisionId: nextRevId,
    revisionNumber: nextRevNumber,
    parentRevisionId: baseRev.revisionId,
    createdAt: now,
    authorId,
    operation: input.operation ?? 'update',
    summary: input.summary.trim(),
    sourceAsset: nextSourceAsset.value,
    groundAnchor: input.groundAnchor ?? baseRev.groundAnchor,
    depthAnchor: input.depthAnchor ?? baseRev.depthAnchor,
    visualHeight: input.visualHeight ?? baseRev.visualHeight,
    defaultScale: input.defaultScale ?? baseRev.defaultScale,
    orientation: input.orientation ?? baseRev.orientation,
    collisionShape: input.collisionShape ?? baseRev.collisionShape,
    renderBand: input.renderBand ?? baseRev.renderBand,
    elevation: input.elevation ?? baseRev.elevation,
    overlapBehavior: input.overlapBehavior ?? baseRev.overlapBehavior,
    referencedAssets: buildObjectReferencedAssets(nextSourceAsset.value),
    notes: input.notes ?? baseRev.notes,
  };

  const candidate = EnvironmentObjectDefRecordSchema.parse({
    ...existing,
    title: input.title !== undefined ? input.title.trim() || existing.title : existing.title,
    slug: slugRes.value,
    category: input.category ?? existing.category,
    customCategoryLabel:
      input.customCategoryLabel !== undefined
        ? input.customCategoryLabel
        : existing.customCategoryLabel,
    description: input.description ?? existing.description,
    tags: input.tags ?? existing.tags,
    currentRevision: nextRevNumber,
    currentRevisionId: nextRevId,
    revisions: [...existing.revisions, newRevision],
    updatedAt: now,
  });

  const savedRev = candidate.revisions[candidate.revisions.length - 1];
  const validation = await validateEnvironmentObjectRevision(deps, savedRev);
  if (!validation.valid) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        validation.errors[0]?.message ?? 'Environment object revision failed validation',
      ),
    );
  }

  deps.repository.setSetting(getEnvironmentObjectSettingKey(candidate.objectDefId), candidate);
  return okResult({ objectDef: candidate, revision: savedRev, validation });
}

// =========================================================================
// 3. Modular Structure Definition Persistence & Validation
// =========================================================================

export function listModularStructuresFromSettings(
  repository: SqliteLibraryRepository,
): ModularStructureDefRecord[] {
  const settings = repository.getAllSettings();
  const out: ModularStructureDefRecord[] = [];
  for (const [key, value] of Object.entries(settings)) {
    if (!key.startsWith(ENV_STRUCTURE_DEF_PREFIX)) continue;
    const parsed = ModularStructureDefRecordSchema.safeParse(value);
    if (parsed.success) {
      out.push(parsed.data);
    }
  }
  out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return out;
}

export function getModularStructureFromSettings(
  repository: SqliteLibraryRepository,
  structureDefId: string,
): StorageResult<ModularStructureDefRecord> {
  const settings = repository.getAllSettings();
  const raw = settings[getModularStructureSettingKey(structureDefId)];
  if (!raw) {
    return errResult(
      new StorageError(
        'ASSET_NOT_FOUND',
        `Modular structure definition "${structureDefId}" not found`,
      ),
    );
  }
  const parsed = ModularStructureDefRecordSchema.safeParse(raw);
  if (!parsed.success) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        `Modular structure definition "${structureDefId}" failed schema validation`,
      ),
    );
  }
  return okResult(parsed.data);
}

function buildStructureReferencedAssets(
  parts: readonly ModularStructurePart[],
): EnvironmentReferencedAssetSummary[] {
  const dedup = new Map<string, EnvironmentReferencedAssetSummary>();
  for (const part of parts) {
    const key = `${part.role}:${part.sourceAsset.assetId}:${part.sourceAsset.versionId}:${part.sourceAsset.sourceBlobSha256}`;
    if (!dedup.has(key)) {
      dedup.set(key, {
        refRole: `part:${part.role}`,
        assetId: part.sourceAsset.assetId,
        versionId: part.sourceAsset.versionId,
        rootOriginalVersionId: part.sourceAsset.rootOriginalVersionId,
        sourceBlobSha256: part.sourceAsset.sourceBlobSha256,
        assetSlug: part.sourceAsset.assetSlug,
        versionSemver: part.sourceAsset.versionSemver,
      });
    }
  }
  return Array.from(dedup.values());
}

export async function validateModularStructureRevision(
  deps: EnvironmentServerDeps,
  revision: ModularStructureRevision,
): Promise<EnvironmentValidationReport> {
  const errors: EnvironmentValidationIssue[] = [];
  const warnings: EnvironmentValidationIssue[] = [];

  const rootElev = validateElevationMetadata(revision.elevation, 'elevation');
  errors.push(...rootElev.errors);
  warnings.push(...rootElev.warnings);

  const seenPartIds = new Set<string>();
  for (let i = 0; i < revision.parts.length; i += 1) {
    const part = revision.parts[i];
    if (seenPartIds.has(part.partId)) {
      errors.push({
        severity: 'error',
        code: 'DUPLICATE_PART_ID',
        field: `parts[${i}].partId`,
        message: `Duplicate partId "${part.partId}" within modular structure revision.`,
      });
    }
    seenPartIds.add(part.partId);

    const partAssetIssues = await verifyAssetReferenceIntegrity(
      deps,
      part.sourceAsset,
      `parts[${i}].sourceAsset`,
    );
    errors.push(...partAssetIssues);

    if (
      part.provenance.assetId !== part.sourceAsset.assetId ||
      part.provenance.versionId !== part.sourceAsset.versionId ||
      part.provenance.sourceBlobSha256 !== part.sourceAsset.sourceBlobSha256
    ) {
      errors.push({
        severity: 'error',
        code: 'PART_PROVENANCE_MISMATCH',
        field: `parts[${i}].provenance`,
        message: `Part "${part.partId}" provenance does not match its referenced Library asset/version.`,
      });
    }

    if (part.collisionOverride) {
      const partDims = part.sourceAsset.sourceRegion ?? part.sourceAsset.naturalDimensions;
      const colCheck = validateSpatialObjectMetadata({
        groundAnchor: { x: 0, y: 0, normalizedX: null, normalizedY: null, note: '' },
        collisionShape: part.collisionOverride,
        elevation: {
          elevationTier: revision.elevation.elevationTier + part.elevationTierOffset,
          elevationPx: revision.elevation.elevationPx,
          walkableSurfaceElevationPx: null,
          blocksUnderneath: false,
        },
        renderBand: part.renderBand,
        overlapBehavior: part.overlapBehavior ?? revision.defaultOverlapBehavior,
        visualDimensions: { width: partDims.width, height: partDims.height },
      });
      for (const issue of colCheck.errors) {
        errors.push({ ...issue, field: `parts[${i}].${issue.field}` });
      }
      for (const issue of colCheck.warnings) {
        warnings.push({ ...issue, field: `parts[${i}].${issue.field}` });
      }
    }
  }

  const seenSocketIds = new Set<string>();
  for (let i = 0; i < revision.entranceSockets.length; i += 1) {
    const socket = revision.entranceSockets[i];
    if (seenSocketIds.has(socket.socketId)) {
      errors.push({
        severity: 'error',
        code: 'DUPLICATE_SOCKET_ID',
        field: `entranceSockets[${i}].socketId`,
        message: `Duplicate entrance socketId "${socket.socketId}" within structure revision.`,
      });
    }
    seenSocketIds.add(socket.socketId);
  }

  if (revision.parts.length === 0) {
    warnings.push({
      severity: 'warning',
      code: 'NO_PARTS_DEFINED',
      field: 'parts',
      message: 'Modular structure revision currently has zero parts.',
    });
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

export async function createModularStructureDef(
  deps: EnvironmentServerDeps,
  input: {
    title: string;
    slug?: string;
    category?: ModularStructureCategory;
    customCategoryLabel?: string | null;
    description?: string;
    tags?: string[];
    footprintWidth?: number;
    footprintHeight?: number;
    groundAnchor?: GroundAnchor;
    elevation?: ElevationMetadata;
    defaultOverlapBehavior?: OverlapFadeBehavior;
    parts?: ModularStructurePart[];
    entranceSockets?: StructureEntranceSocket[];
    authorId?: string;
    summary?: string;
    notes?: string;
  },
): Promise<
  StorageResult<{ structureDef: ModularStructureDefRecord; validation: EnvironmentValidationReport }>
> {
  const now = new Date().toISOString();
  const structureDefId = `mstr-${crypto.randomUUID()}`;
  const title = input.title.trim();
  const existing = listModularStructuresFromSettings(deps.repository);
  const slugRes = resolveUniqueSlug(existing, input.slug?.trim() || title);
  if (!slugRes.ok) return slugRes;

  const revisionId = `mstrrev-${crypto.randomUUID()}`;
  const authorId = input.authorId?.trim() || 'studio-local-user';
  const parts = input.parts ?? [];

  const revision: ModularStructureRevision = {
    structureDefId,
    revisionId,
    revisionNumber: 1,
    parentRevisionId: null,
    createdAt: now,
    authorId,
    operation: 'create',
    summary: input.summary?.trim() || `Created modular structure "${title}" (rev 1).`,
    footprintWidth: input.footprintWidth ?? 64,
    footprintHeight: input.footprintHeight ?? 64,
    groundAnchor: input.groundAnchor ?? {
      x: 0,
      y: 0,
      normalizedX: null,
      normalizedY: null,
      note: 'Structure local ground origin',
    },
    elevation: input.elevation ?? {
      elevationTier: 0,
      elevationPx: 0,
      walkableSurfaceElevationPx: null,
      blocksUnderneath: false,
    },
    defaultOverlapBehavior: input.defaultOverlapBehavior ?? {
      fadeOnActorOverlap: true,
      fadedOpacity: 0.35,
      overlapZoneRect: null,
    },
    parts,
    entranceSockets: input.entranceSockets ?? [],
    referencedAssets: buildStructureReferencedAssets(parts),
    notes: input.notes ?? '',
  };

  const record = ModularStructureDefRecordSchema.parse({
    structureDefId,
    title,
    slug: slugRes.value,
    category: input.category ?? 'house',
    customCategoryLabel: input.customCategoryLabel ?? null,
    description: input.description ?? '',
    tags: input.tags ?? [],
    currentRevision: 1,
    currentRevisionId: revisionId,
    revisions: [revision],
    provenance: {
      authorId,
      createdAt: now,
      derivedFromDefinitionId: null,
      derivedFromRevisionId: null,
    },
    createdAt: now,
    updatedAt: now,
  });

  const validation = await validateModularStructureRevision(deps, record.revisions[0]);
  if (!validation.valid) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        validation.errors[0]?.message ?? 'Modular structure definition failed validation',
      ),
    );
  }

  deps.repository.setSetting(getModularStructureSettingKey(record.structureDefId), record);
  return okResult({ structureDef: record, validation });
}

export async function saveImmutableModularStructureRevision(
  deps: EnvironmentServerDeps,
  structureDefId: string,
  input: {
    title?: string;
    slug?: string;
    category?: ModularStructureCategory;
    customCategoryLabel?: string | null;
    description?: string;
    tags?: string[];
    parentRevisionId?: string | null;
    operation?: 'update' | 'branch_from_revision';
    summary: string;
    footprintWidth?: number;
    footprintHeight?: number;
    groundAnchor?: GroundAnchor;
    elevation?: ElevationMetadata;
    defaultOverlapBehavior?: OverlapFadeBehavior;
    parts?: ModularStructurePart[];
    entranceSockets?: StructureEntranceSocket[];
    authorId?: string;
    notes?: string;
  },
): Promise<
  StorageResult<{
    structureDef: ModularStructureDefRecord;
    revision: ModularStructureRevision;
    validation: EnvironmentValidationReport;
  }>
> {
  const existingRes = getModularStructureFromSettings(deps.repository, structureDefId);
  if (!existingRes.ok) return existingRes;
  const existing = existingRes.value;

  const allStructures = listModularStructuresFromSettings(deps.repository);
  const slugRes = input.slug
    ? resolveUniqueSlug(allStructures, input.slug, (item) => item.structureDefId === structureDefId)
    : okResult(existing.slug);
  if (!slugRes.ok) return slugRes;

  const baseRev =
    (input.parentRevisionId
      ? existing.revisions.find((r) => r.revisionId === input.parentRevisionId)
      : undefined) ??
    existing.revisions.find((r) => r.revisionId === existing.currentRevisionId) ??
    existing.revisions[existing.revisions.length - 1];

  if (!baseRev) {
    return errResult(
      new StorageError('VERSION_NOT_FOUND', 'Base modular structure revision not found'),
    );
  }

  const now = new Date().toISOString();
  const nextRevNumber =
    Math.max(...existing.revisions.map((r) => r.revisionNumber), existing.currentRevision) + 1;
  const nextRevId = `mstrrev-${crypto.randomUUID()}`;
  const authorId = input.authorId?.trim() || existing.provenance.authorId || 'studio-local-user';
  const nextParts = input.parts ?? baseRev.parts;

  const newRevision: ModularStructureRevision = {
    structureDefId,
    revisionId: nextRevId,
    revisionNumber: nextRevNumber,
    parentRevisionId: baseRev.revisionId,
    createdAt: now,
    authorId,
    operation: input.operation ?? 'update',
    summary: input.summary.trim(),
    footprintWidth: input.footprintWidth ?? baseRev.footprintWidth,
    footprintHeight: input.footprintHeight ?? baseRev.footprintHeight,
    groundAnchor: input.groundAnchor ?? baseRev.groundAnchor,
    elevation: input.elevation ?? baseRev.elevation,
    defaultOverlapBehavior: input.defaultOverlapBehavior ?? baseRev.defaultOverlapBehavior,
    parts: nextParts,
    entranceSockets: input.entranceSockets ?? baseRev.entranceSockets,
    referencedAssets: buildStructureReferencedAssets(nextParts),
    notes: input.notes ?? baseRev.notes,
  };

  const candidate = ModularStructureDefRecordSchema.parse({
    ...existing,
    title: input.title !== undefined ? input.title.trim() || existing.title : existing.title,
    slug: slugRes.value,
    category: input.category ?? existing.category,
    customCategoryLabel:
      input.customCategoryLabel !== undefined
        ? input.customCategoryLabel
        : existing.customCategoryLabel,
    description: input.description ?? existing.description,
    tags: input.tags ?? existing.tags,
    currentRevision: nextRevNumber,
    currentRevisionId: nextRevId,
    revisions: [...existing.revisions, newRevision],
    updatedAt: now,
  });

  const savedRev = candidate.revisions[candidate.revisions.length - 1];
  const validation = await validateModularStructureRevision(deps, savedRev);
  if (!validation.valid) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        validation.errors[0]?.message ?? 'Modular structure revision failed validation',
      ),
    );
  }

  deps.repository.setSetting(getModularStructureSettingKey(candidate.structureDefId), candidate);
  return okResult({ structureDef: candidate, revision: savedRev, validation });
}

// =========================================================================
// 4. Pinned Revision Resolution Helper (for Stage B / Backup Verification)
// =========================================================================

export async function verifyPinnedEnvironmentDefinition(
  deps: EnvironmentServerDeps,
  pin: EnvironmentDefinitionPin,
): Promise<EnvironmentValidationReport> {
  if (pin.definitionKind === 'terrain_set') {
    const got = getTerrainSetFromSettings(deps.repository, pin.definitionId);
    if (!got.ok) {
      return {
        valid: false,
        errors: [
          {
            severity: 'error',
            code: 'MISSING_TERRAIN_SET',
            field: 'definitionId',
            message: got.error.message,
          },
        ],
        warnings: [],
      };
    }
    const rev = got.value.revisions.find((r) => r.revisionId === pin.revisionId);
    if (!rev) {
      return {
        valid: false,
        errors: [
          {
            severity: 'error',
            code: 'MISSING_TERRAIN_SET_REVISION',
            field: 'revisionId',
            message: `Pinned revision "${pin.revisionId}" not found on terrain set "${pin.definitionId}".`,
          },
        ],
        warnings: [],
      };
    }
    return validateTerrainTileSetRevision(deps, rev);
  }

  if (pin.definitionKind === 'environment_object') {
    const got = getEnvironmentObjectFromSettings(deps.repository, pin.definitionId);
    if (!got.ok) {
      return {
        valid: false,
        errors: [
          {
            severity: 'error',
            code: 'MISSING_ENVIRONMENT_OBJECT',
            field: 'definitionId',
            message: got.error.message,
          },
        ],
        warnings: [],
      };
    }
    const rev = got.value.revisions.find((r) => r.revisionId === pin.revisionId);
    if (!rev) {
      return {
        valid: false,
        errors: [
          {
            severity: 'error',
            code: 'MISSING_ENVIRONMENT_OBJECT_REVISION',
            field: 'revisionId',
            message: `Pinned revision "${pin.revisionId}" not found on environment object "${pin.definitionId}".`,
          },
        ],
        warnings: [],
      };
    }
    return validateEnvironmentObjectRevision(deps, rev);
  }

  const got = getModularStructureFromSettings(deps.repository, pin.definitionId);
  if (!got.ok) {
    return {
      valid: false,
      errors: [
        {
          severity: 'error',
          code: 'MISSING_MODULAR_STRUCTURE',
          field: 'definitionId',
          message: got.error.message,
        },
      ],
      warnings: [],
    };
  }
  const rev = got.value.revisions.find((r) => r.revisionId === pin.revisionId);
  if (!rev) {
    return {
      valid: false,
      errors: [
        {
          severity: 'error',
          code: 'MISSING_MODULAR_STRUCTURE_REVISION',
          field: 'revisionId',
          message: `Pinned revision "${pin.revisionId}" not found on modular structure "${pin.definitionId}".`,
        },
      ],
      warnings: [],
    };
  }
  return validateModularStructureRevision(deps, rev);
}
