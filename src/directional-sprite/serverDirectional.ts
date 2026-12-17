import crypto from 'node:crypto';
import { normalizeSlug } from '../artwork-studio/index.ts';
import type { DirectionScheme } from '../contracts/common.ts';
import { StorageError, type StorageResult, errResult, okResult } from '../storage/errors.ts';
import type { LocalFsBlobStore } from '../storage/fs/LocalFsBlobStore.ts';
import type { SqliteLibraryRepository } from '../storage/sqlite/SqliteLibraryRepository.ts';
import { validateSpriteSetMirroring } from './mirroring.ts';
import {
  type DirectionCoverageReport,
  type DirectionSchemeConfig,
  type DirectionSchemeValidationResult,
  createPresetDirectionScheme,
  evaluateDirectionCoverage,
  sortSchemeDirections,
  validateDirectionScheme,
} from './schemes.ts';
import {
  DIRECTIONAL_SPRITE_SETTING_PREFIX,
  type DirectionalAnchor,
  type DirectionalArtworkRef,
  type DirectionalBaseline,
  type DirectionalCoordinateSystem,
  type DirectionalPivot,
  type DirectionalSpriteEntry,
  type DirectionalSpriteSet,
  DirectionalSpriteSetSchema,
  type DirectionalSubjectKind,
  type MirroringPolicy,
  getDirectionalSpriteSettingKey,
} from './types.ts';

export interface DirectionalServerDeps {
  repository: SqliteLibraryRepository;
  blobStore: LocalFsBlobStore;
}

export interface DirectionalSpriteValidationReport {
  valid: boolean;
  schemeValidation: DirectionSchemeValidationResult;
  coverage: DirectionCoverageReport;
  mirroring: ReturnType<typeof validateSpriteSetMirroring>;
  missingAssetRefs: Array<{ directionId: string; assetId: string; versionId: string; reason: string }>;
}

export function listDirectionalSpriteSetsFromSettings(
  repository: SqliteLibraryRepository,
): DirectionalSpriteSet[] {
  const settings = repository.getAllSettings();
  const out: DirectionalSpriteSet[] = [];
  for (const [key, value] of Object.entries(settings)) {
    if (!key.startsWith(DIRECTIONAL_SPRITE_SETTING_PREFIX)) continue;
    const parsed = DirectionalSpriteSetSchema.safeParse(value);
    if (parsed.success) {
      out.push(parsed.data);
    }
  }
  out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return out;
}

export function getDirectionalSpriteSetFromSettings(
  repository: SqliteLibraryRepository,
  spriteSetId: string,
): StorageResult<DirectionalSpriteSet> {
  const settings = repository.getAllSettings();
  const raw = settings[getDirectionalSpriteSettingKey(spriteSetId)];
  if (!raw) {
    return errResult(
      new StorageError('ASSET_NOT_FOUND', `Directional sprite set "${spriteSetId}" not found`),
    );
  }
  const parsed = DirectionalSpriteSetSchema.safeParse(raw);
  if (!parsed.success) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        `Directional sprite set "${spriteSetId}" failed schema validation`,
      ),
    );
  }
  return okResult(parsed.data);
}

/**
 * Verifies every referenced Library asset/version and immutable blob SHA-256
 * exists in SQLite + content-addressed blob storage. Never modifies or duplicates source blobs.
 */
async function verifyArtworkReferences(
  deps: DirectionalServerDeps,
  spriteSet: DirectionalSpriteSet,
): Promise<
  Array<{ directionId: string; assetId: string; versionId: string; reason: string }>
> {
  const errors: Array<{
    directionId: string;
    assetId: string;
    versionId: string;
    reason: string;
  }> = [];

  for (const [directionId, entry] of Object.entries(spriteSet.directions)) {
    const ref = entry.artworkRef;
    if (!ref) continue;

    const assetRes = await deps.repository.getAssetById(ref.assetId);
    if (!assetRes.ok || !assetRes.value) {
      errors.push({
        directionId,
        assetId: ref.assetId,
        versionId: ref.versionId,
        reason: `Referenced asset "${ref.assetId}" does not exist in Library`,
      });
      continue;
    }

    const verRes = await deps.repository.getVersion(ref.assetId, ref.versionId);
    if (!verRes.ok || !verRes.value) {
      errors.push({
        directionId,
        assetId: ref.assetId,
        versionId: ref.versionId,
        reason: `Referenced version "${ref.versionId}" does not exist on asset "${ref.assetId}"`,
      });
      continue;
    }

    const expectedSha = verRes.value.versionRelationships.sourceBlobSha256;
    if (ref.sourceBlobSha256 !== expectedSha) {
      errors.push({
        directionId,
        assetId: ref.assetId,
        versionId: ref.versionId,
        reason: `Blob SHA-256 mismatch for immutable version "${ref.versionId}"`,
      });
      continue;
    }

    const existsRes = await deps.blobStore.exists(ref.sourceBlobSha256);
    if (!existsRes.ok || !existsRes.value) {
      errors.push({
        directionId,
        assetId: ref.assetId,
        versionId: ref.versionId,
        reason: `Immutable blob "${ref.sourceBlobSha256}" is missing from blob store`,
      });
    }
  }

  return errors;
}

export async function validateDirectionalSpriteSet(
  deps: DirectionalServerDeps,
  spriteSet: DirectionalSpriteSet,
): Promise<DirectionalSpriteValidationReport> {
  const schemeValidation = validateDirectionScheme(spriteSet.directionScheme);
  const coverage = evaluateDirectionCoverage(spriteSet.directionScheme, spriteSet.directions);
  const mirroring = validateSpriteSetMirroring(spriteSet);
  const missingAssetRefs = await verifyArtworkReferences(deps, spriteSet);

  const valid =
    schemeValidation.valid &&
    coverage.duplicateEntryDirections.length === 0 &&
    mirroring.valid &&
    missingAssetRefs.length === 0;

  return {
    valid,
    schemeValidation,
    coverage,
    mirroring,
    missingAssetRefs,
  };
}

function syncDirectionEntriesToScheme(
  scheme: DirectionSchemeConfig,
  existing: Record<string, DirectionalSpriteEntry>,
): Record<string, DirectionalSpriteEntry> {
  const next: Record<string, DirectionalSpriteEntry> = {};
  const orderedSlots = sortSchemeDirections(scheme.directions);
  for (let i = 0; i < orderedSlots.length; i += 1) {
    const slot = orderedSlots[i];
    const prev = existing[slot.directionId];
    if (prev) {
      next[slot.directionId] = {
        ...prev,
        directionId: slot.directionId,
        orderIndex: i,
      };
    } else {
      next[slot.directionId] = {
        directionId: slot.directionId,
        orderIndex: i,
        visible: true,
        available: true,
        artworkRef: null,
        transform: {
          offsetX: 0,
          offsetY: 0,
          scaleX: 1,
          scaleY: 1,
          rotationDeg: 0,
          flipX: false,
          flipY: false,
        },
        alignmentOverride: null,
        mirrorConfig: {
          isMirrored: false,
          sourceDirectionId: null,
          axis: 'horizontal',
          reason: '',
        },
        notes: '',
      };
    }
  }
  return next;
}

function collectReferencedAssetVersions(
  directions: Record<string, DirectionalSpriteEntry>,
): Array<{
  directionId: string;
  assetId: string;
  versionId: string;
  sourceBlobSha256: string;
}> {
  const refs: Array<{
    directionId: string;
    assetId: string;
    versionId: string;
    sourceBlobSha256: string;
  }> = [];
  for (const [directionId, entry] of Object.entries(directions)) {
    if (!entry.artworkRef) continue;
    refs.push({
      directionId,
      assetId: entry.artworkRef.assetId,
      versionId: entry.artworkRef.versionId,
      sourceBlobSha256: entry.artworkRef.sourceBlobSha256,
    });
  }
  return refs;
}

export async function resolveImmutableArtworkRefFromLibrary(
  deps: DirectionalServerDeps,
  input: {
    assetId: string;
    versionId?: string;
    sourceRegion?: { x: number; y: number; width: number; height: number } | null;
  },
): Promise<StorageResult<DirectionalArtworkRef>> {
  const assetRes = await deps.repository.getAssetById(input.assetId);
  if (!assetRes.ok) return assetRes;
  if (!assetRes.value) {
    return errResult(
      new StorageError('ASSET_NOT_FOUND', `Source asset "${input.assetId}" not found`),
    );
  }

  const versionsRes = await deps.repository.listVersions(input.assetId);
  if (!versionsRes.ok) return versionsRes;

  const targetVersion =
    (input.versionId
      ? versionsRes.value.find((v) => v.versionId === input.versionId)
      : undefined) ??
    (assetRes.value.currentPreferredVersionId
      ? versionsRes.value.find((v) => v.versionId === assetRes.value!.currentPreferredVersionId)
      : undefined) ??
    versionsRes.value[versionsRes.value.length - 1];

  if (!targetVersion) {
    return errResult(
      new StorageError(
        'VERSION_NOT_FOUND',
        `No immutable version found for asset "${input.assetId}"`,
      ),
    );
  }

  const sha = targetVersion.versionRelationships.sourceBlobSha256;
  const existsRes = await deps.blobStore.exists(sha);
  if (!existsRes.ok) return existsRes;
  if (!existsRes.value) {
    return errResult(
      new StorageError('BLOB_NOT_FOUND', `Source blob "${sha}" not found in blob store`),
    );
  }

  const dims = targetVersion.metrics.originalSourceDimensions;
  if (input.sourceRegion) {
    if (
      input.sourceRegion.x + input.sourceRegion.width > dims.width ||
      input.sourceRegion.y + input.sourceRegion.height > dims.height
    ) {
      return errResult(
        new StorageError(
          'VALIDATION_CONTRACT_ERROR',
          `sourceRegion (${input.sourceRegion.x},${input.sourceRegion.y} ${input.sourceRegion.width}x${input.sourceRegion.height}) exceeds natural image dimensions (${dims.width}x${dims.height})`,
        ),
      );
    }
  }

  return okResult({
    assetId: assetRes.value.assetId,
    versionId: targetVersion.versionId,
    rootOriginalVersionId: targetVersion.versionRelationships.rootOriginalVersionId,
    sourceBlobSha256: sha,
    naturalDimensions: dims,
    sourceRegion: input.sourceRegion ?? null,
    assetSlug: assetRes.value.slug,
    versionSemver: targetVersion.semver,
  });
}

export async function createDirectionalSpriteSet(
  deps: DirectionalServerDeps,
  input: {
    title: string;
    slug?: string;
    subjectKind?: DirectionalSubjectKind;
    logicalCategory?: string;
    schemeKind?: DirectionScheme;
    directionScheme?: DirectionSchemeConfig;
    initialSourceAssetId?: string;
    initialSourceVersionId?: string;
    initialAssignDirectionId?: string;
    pivot?: DirectionalPivot | null;
    baseline?: DirectionalBaseline | null;
    coordinateSystem?: Partial<DirectionalCoordinateSystem>;
    mirroringPolicy?: Partial<MirroringPolicy>;
    authorId?: string;
    notes?: string;
  },
): Promise<StorageResult<{ spriteSet: DirectionalSpriteSet; validation: DirectionalSpriteValidationReport }>> {
  const now = new Date().toISOString();
  const spriteSetId = `dsprite-${crypto.randomUUID()}`;
  const title = input.title.trim();
  const slug = normalizeSlug(input.slug?.trim() || title) || `sprite-${spriteSetId.slice(-6)}`;
  const scheme =
    input.directionScheme ?? createPresetDirectionScheme(input.schemeKind ?? '4_dir');

  const schemeCheck = validateDirectionScheme(scheme);
  if (!schemeCheck.valid) {
    return errResult(
      new StorageError('VALIDATION_CONTRACT_ERROR', schemeCheck.errors.join(' ')),
    );
  }

  const orderedSlots = sortSchemeDirections(scheme.directions);
  const directions = syncDirectionEntriesToScheme(scheme, {});

  let rootSourceRef: {
    assetId: string;
    versionId: string;
    rootOriginalVersionId: string;
  } | null = null;

  if (input.initialSourceAssetId) {
    const refRes = await resolveImmutableArtworkRefFromLibrary(deps, {
      assetId: input.initialSourceAssetId,
      versionId: input.initialSourceVersionId,
    });
    if (!refRes.ok) return refRes;

    rootSourceRef = {
      assetId: refRes.value.assetId,
      versionId: refRes.value.versionId,
      rootOriginalVersionId: refRes.value.rootOriginalVersionId,
    };

    const assignDir =
      input.initialAssignDirectionId && directions[input.initialAssignDirectionId]
        ? input.initialAssignDirectionId
        : orderedSlots[0]?.directionId;

    if (assignDir && directions[assignDir]) {
      directions[assignDir] = {
        ...directions[assignDir],
        artworkRef: refRes.value,
      };
    }
  }

  const spriteSet: DirectionalSpriteSet = DirectionalSpriteSetSchema.parse({
    spriteSetId,
    title,
    slug,
    subjectKind: input.subjectKind ?? 'character',
    logicalCategory: input.logicalCategory ?? 'character_sprites',
    currentRevision: 1,
    directionScheme: {
      ...scheme,
      directions: orderedSlots,
    },
    coordinateSystem: {
      originConvention: input.coordinateSystem?.originConvention ?? 'top_left',
      yAxisDirection: 'down_positive',
      referenceFrameDimensions: input.coordinateSystem?.referenceFrameDimensions ?? null,
      notes: input.coordinateSystem?.notes ?? '',
    },
    pivot: input.pivot ?? null,
    baseline: input.baseline ?? null,
    anchors: [],
    mirroringPolicy: {
      policyMode: input.mirroringPolicy?.policyMode ?? 'per_direction_override',
      autoMirrorMissingDirections: false,
      perDirectionOverrides: input.mirroringPolicy?.perDirectionOverrides ?? {},
      exceptions: input.mirroringPolicy?.exceptions ?? [],
      policyNotes: input.mirroringPolicy?.policyNotes ?? '',
    },
    directions,
    provenance: {
      sourceAssetId: rootSourceRef?.assetId ?? null,
      sourceVersionId: rootSourceRef?.versionId ?? null,
      rootOriginalVersionId: rootSourceRef?.rootOriginalVersionId ?? null,
      authorId: input.authorId ?? 'studio-local-user',
      createdAt: now,
    },
    history: [
      {
        revision: 1,
        recordedAt: now,
        authorId: input.authorId ?? 'studio-local-user',
        operation: 'create',
        summary: `Created directional sprite set "${title}" (${scheme.schemeKind}, ${orderedSlots.length} directions).`,
        referencedAssetVersions: collectReferencedAssetVersions(directions),
      },
    ],
    notes: input.notes ?? '',
    createdAt: now,
    updatedAt: now,
  });

  const validation = await validateDirectionalSpriteSet(deps, spriteSet);
  if (!validation.valid) {
    const message =
      validation.schemeValidation.errors[0] ??
      validation.mirroring.issues[0]?.message ??
      validation.missingAssetRefs[0]?.reason ??
      'Directional sprite set failed validation';
    return errResult(new StorageError('VALIDATION_CONTRACT_ERROR', message));
  }

  deps.repository.setSetting(getDirectionalSpriteSettingKey(spriteSet.spriteSetId), spriteSet);
  return okResult({ spriteSet, validation });
}

export async function updateDirectionalSpriteSet(
  deps: DirectionalServerDeps,
  spriteSetId: string,
  patch: {
    title?: string;
    subjectKind?: DirectionalSubjectKind;
    logicalCategory?: string;
    directionScheme?: DirectionSchemeConfig;
    coordinateSystem?: DirectionalCoordinateSystem;
    pivot?: DirectionalPivot | null;
    baseline?: DirectionalBaseline | null;
    anchors?: DirectionalAnchor[];
    mirroringPolicy?: MirroringPolicy;
    directions?: Record<string, DirectionalSpriteEntry>;
    notes?: string;
    operation?: 'update' | 'assign_artwork' | 'configure_mirror' | 'update_alignment';
    revisionSummary?: string;
    authorId?: string;
  },
): Promise<StorageResult<{ spriteSet: DirectionalSpriteSet; validation: DirectionalSpriteValidationReport }>> {
  const existingRes = getDirectionalSpriteSetFromSettings(deps.repository, spriteSetId);
  if (!existingRes.ok) return existingRes;
  const existing = existingRes.value;

  const now = new Date().toISOString();
  const nextScheme = patch.directionScheme ?? existing.directionScheme;
  const schemeCheck = validateDirectionScheme(nextScheme);
  if (!schemeCheck.valid) {
    return errResult(
      new StorageError('VALIDATION_CONTRACT_ERROR', schemeCheck.errors.join(' ')),
    );
  }

  const orderedSlots = sortSchemeDirections(nextScheme.directions);
  const rawNextDirections = patch.directions ?? existing.directions;
  const nextDirections = syncDirectionEntriesToScheme(
    { ...nextScheme, directions: orderedSlots },
    rawNextDirections,
  );

  // Validate explicit sourceRegion bounds if any entry sets one
  for (const [dirId, entry] of Object.entries(nextDirections)) {
    if (entry.artworkRef?.sourceRegion) {
      const reg = entry.artworkRef.sourceRegion;
      const dims = entry.artworkRef.naturalDimensions;
      if (reg.x + reg.width > dims.width || reg.y + reg.height > dims.height) {
        return errResult(
          new StorageError(
            'VALIDATION_CONTRACT_ERROR',
            `Direction "${dirId}" sourceRegion exceeds natural image dimensions (${dims.width}x${dims.height})`,
          ),
        );
      }
    }
  }

  const nextRevision = existing.currentRevision + 1;
  const authorId = patch.authorId ?? existing.provenance.authorId ?? 'studio-local-user';
  const summary =
    patch.revisionSummary?.trim() ||
    `Saved revision ${nextRevision} (${patch.operation ?? 'update'}).`;

  const candidate: DirectionalSpriteSet = DirectionalSpriteSetSchema.parse({
    ...existing,
    title: patch.title !== undefined ? patch.title.trim() || existing.title : existing.title,
    subjectKind: patch.subjectKind ?? existing.subjectKind,
    logicalCategory: patch.logicalCategory ?? existing.logicalCategory,
    currentRevision: nextRevision,
    directionScheme: {
      ...nextScheme,
      directions: orderedSlots,
    },
    coordinateSystem: patch.coordinateSystem ?? existing.coordinateSystem,
    pivot: patch.pivot !== undefined ? patch.pivot : existing.pivot,
    baseline: patch.baseline !== undefined ? patch.baseline : existing.baseline,
    anchors: patch.anchors ?? existing.anchors,
    mirroringPolicy: patch.mirroringPolicy
      ? {
          ...patch.mirroringPolicy,
          autoMirrorMissingDirections: false,
        }
      : existing.mirroringPolicy,
    directions: nextDirections,
    notes: patch.notes ?? existing.notes,
    history: [
      ...existing.history,
      {
        revision: nextRevision,
        recordedAt: now,
        authorId,
        operation: patch.operation ?? 'update',
        summary,
        referencedAssetVersions: collectReferencedAssetVersions(nextDirections),
      },
    ],
    updatedAt: now,
  });

  const validation = await validateDirectionalSpriteSet(deps, candidate);
  if (!validation.valid) {
    const message =
      validation.schemeValidation.errors[0] ??
      validation.mirroring.issues[0]?.message ??
      validation.missingAssetRefs[0]?.reason ??
      'Directional sprite set failed validation';
    return errResult(new StorageError('VALIDATION_CONTRACT_ERROR', message));
  }

  deps.repository.setSetting(getDirectionalSpriteSettingKey(candidate.spriteSetId), candidate);
  return okResult({ spriteSet: candidate, validation });
}
