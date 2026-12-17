import crypto from 'node:crypto';
import { normalizeSlug } from '../artwork-studio/index.ts';
import type { DirectionScheme } from '../contracts/common.ts';
import { resolveDirectionalArtworkForDisplay } from '../directional-sprite/mirroring.ts';
import {
  type DirectionSchemeConfig,
  createPresetDirectionScheme,
  sortSchemeDirections,
  validateDirectionScheme,
} from '../directional-sprite/schemes.ts';
import { getDirectionalSpriteSetFromSettings } from '../directional-sprite/serverDirectional.ts';
import type { DirectionalSubjectKind } from '../directional-sprite/types.ts';
import { StorageError, type StorageResult, errResult, okResult } from '../storage/errors.ts';
import type { LocalFsBlobStore } from '../storage/fs/LocalFsBlobStore.ts';
import type { SqliteLibraryRepository } from '../storage/sqlite/SqliteLibraryRepository.ts';
import {
  type DirectionAnimationCoverageReport,
  evaluateDirectionalAnimationCoverage,
  syncSequencesToDirectionScheme,
} from './operations.ts';
import {
  ANIMATION_CUSTOM_CATEGORIES_SETTING_KEY,
  ANIMATION_SETTING_PREFIX,
  type AnimationAssetRecord,
  AnimationAssetRecordSchema,
  type AnimationFrameSourceRef,
  type AnimationPlaybackConfig,
  type AnimationReferencedSourceSummary,
  type AnimationRevision,
  type AnimationStudioCategory,
  BUILT_IN_ANIMATION_CATEGORIES,
  type CustomAnimationCategory,
  CustomAnimationCategorySchema,
  type DirectionalAnimationSequence,
  getAnimationSettingKey,
} from './types.ts';

export interface AnimationServerDeps {
  repository: SqliteLibraryRepository;
  blobStore: LocalFsBlobStore;
}

export interface AnimationValidationIssue {
  code:
    | 'INVALID_DIRECTION_SCHEME'
    | 'MISSING_ASSET_REF'
    | 'MISSING_VERSION_REF'
    | 'BLOB_SHA_MISMATCH'
    | 'MISSING_BLOB'
    | 'MISSING_SPRITE_SET'
    | 'MISSING_SPRITE_DIRECTION'
    | 'SOURCE_REGION_OUT_OF_BOUNDS'
    | 'EMPTY_DIRECTION_SEQUENCE'
    | 'MISSING_DIRECTION_SEQUENCE';
  directionId: string | null;
  frameId: string | null;
  message: string;
}

export interface AnimationValidationReport {
  valid: boolean;
  coverage: DirectionAnimationCoverageReport;
  referenceErrors: AnimationValidationIssue[];
  warnings: AnimationValidationIssue[];
}

export function listCustomAnimationCategoriesFromSettings(
  repository: SqliteLibraryRepository,
): CustomAnimationCategory[] {
  const settings = repository.getAllSettings();
  const raw = settings[ANIMATION_CUSTOM_CATEGORIES_SETTING_KEY];
  if (!Array.isArray(raw)) return [];
  const out: CustomAnimationCategory[] = [];
  for (const item of raw) {
    const parsed = CustomAnimationCategorySchema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

export function saveCustomAnimationCategoryInSettings(
  repository: SqliteLibraryRepository,
  input: { label: string; description?: string },
): StorageResult<{
  category: CustomAnimationCategory;
  categories: CustomAnimationCategory[];
}> {
  const label = input.label.trim();
  if (!label) {
    return errResult(
      new StorageError('VALIDATION_CONTRACT_ERROR', 'Custom category label cannot be empty'),
    );
  }
  const categoryId = normalizeSlug(label).slice(0, 64) || `cat_${crypto.randomUUID().slice(0, 8)}`;
  const existing = listCustomAnimationCategoriesFromSettings(repository);
  if (existing.some((c) => c.categoryId === categoryId || c.label.toLowerCase() === label.toLowerCase())) {
    return errResult(
      new StorageError('VALIDATION_CONTRACT_ERROR', `Animation category "${label}" already exists`),
    );
  }
  const builtInConflict = BUILT_IN_ANIMATION_CATEGORIES.some(
    (c) => c.id === categoryId || c.label.toLowerCase() === label.toLowerCase(),
  );
  if (builtInConflict) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        `"${label}" conflicts with a built-in animation category`,
      ),
    );
  }

  const category = CustomAnimationCategorySchema.parse({
    categoryId,
    label,
    description: (input.description ?? '').trim(),
    createdAt: new Date().toISOString(),
  });
  const next = [...existing, category];
  repository.setSetting(ANIMATION_CUSTOM_CATEGORIES_SETTING_KEY, next);
  return okResult({ category, categories: next });
}

export function listAnimationsFromSettings(
  repository: SqliteLibraryRepository,
): AnimationAssetRecord[] {
  const settings = repository.getAllSettings();
  const out: AnimationAssetRecord[] = [];
  for (const [key, value] of Object.entries(settings)) {
    if (!key.startsWith(ANIMATION_SETTING_PREFIX)) continue;
    const parsed = AnimationAssetRecordSchema.safeParse(value);
    if (parsed.success) {
      out.push(parsed.data);
    }
  }
  out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return out;
}

export function getAnimationFromSettings(
  repository: SqliteLibraryRepository,
  animationId: string,
): StorageResult<AnimationAssetRecord> {
  const settings = repository.getAllSettings();
  const raw = settings[getAnimationSettingKey(animationId)];
  if (!raw) {
    return errResult(
      new StorageError('ASSET_NOT_FOUND', `Animation "${animationId}" not found`),
    );
  }
  const parsed = AnimationAssetRecordSchema.safeParse(raw);
  if (!parsed.success) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        `Animation "${animationId}" failed schema validation`,
      ),
    );
  }
  return okResult(parsed.data);
}

export async function resolveAnimationFrameSource(
  deps: AnimationServerDeps,
  input:
    | {
        refKind: 'library_asset';
        assetId: string;
        versionId?: string;
        sourceRegion?: { x: number; y: number; width: number; height: number } | null;
      }
    | {
        refKind: 'directional_sprite';
        spriteSetId: string;
        directionId: string;
      },
): Promise<StorageResult<AnimationFrameSourceRef>> {
  if (input.refKind === 'library_asset') {
    const assetRes = await deps.repository.getAssetById(input.assetId);
    if (!assetRes.ok) return assetRes;
    if (!assetRes.value) {
      return errResult(
        new StorageError('ASSET_NOT_FOUND', `Library asset "${input.assetId}" not found`),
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
        new StorageError('BLOB_NOT_FOUND', `Source blob "${sha}" missing from blob store`),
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
            `sourceRegion (${input.sourceRegion.x},${input.sourceRegion.y} ${input.sourceRegion.width}x${input.sourceRegion.height}) exceeds natural dimensions (${dims.width}x${dims.height})`,
          ),
        );
      }
    }

    return okResult({
      refKind: 'library_asset',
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

  // DirectionalSpriteSet reference resolution (supports M4 Stage 1 mirrored directions cleanly)
  const spriteRes = getDirectionalSpriteSetFromSettings(deps.repository, input.spriteSetId);
  if (!spriteRes.ok) return spriteRes;
  const sprite = spriteRes.value;
  const display = resolveDirectionalArtworkForDisplay(sprite, input.directionId);
  if (!display.resolvedArtworkRef) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        `Directional sprite "${sprite.title}" has no artwork mapped for direction "${input.directionId}"`,
      ),
    );
  }

  const art = display.resolvedArtworkRef;
  const entry = sprite.directions[input.directionId];
  const existsRes = await deps.blobStore.exists(art.sourceBlobSha256);
  if (!existsRes.ok) return existsRes;
  if (!existsRes.value) {
    return errResult(
      new StorageError(
        'BLOB_NOT_FOUND',
        `Directional sprite blob "${art.sourceBlobSha256}" missing from blob store`,
      ),
    );
  }

  const inheritedFlipX =
    display.isMirrored && display.axis === 'horizontal'
      ? !(entry?.transform.flipX ?? false)
      : (entry?.transform.flipX ?? false);
  const inheritedFlipY =
    display.isMirrored && display.axis === 'vertical'
      ? !(entry?.transform.flipY ?? false)
      : (entry?.transform.flipY ?? false);

  return okResult({
    refKind: 'directional_sprite',
    spriteSetId: sprite.spriteSetId,
    spriteRevision: sprite.currentRevision,
    directionId: input.directionId,
    assetId: art.assetId,
    versionId: art.versionId,
    rootOriginalVersionId: art.rootOriginalVersionId,
    sourceBlobSha256: art.sourceBlobSha256,
    naturalDimensions: art.naturalDimensions,
    sourceRegion: art.sourceRegion,
    inheritedFlipX,
    inheritedFlipY,
    spriteTitle: sprite.title,
    assetSlug: art.assetSlug,
  });
}

function collectReferencedSources(
  sequences: Record<string, DirectionalAnimationSequence>,
): AnimationReferencedSourceSummary[] {
  const refs: AnimationReferencedSourceSummary[] = [];
  for (const [directionId, seq] of Object.entries(sequences)) {
    for (const frame of seq.frames) {
      const s = frame.sourceRef;
      refs.push({
        refKind: s.refKind,
        directionId,
        frameId: frame.frameId,
        assetId: s.assetId,
        versionId: s.versionId,
        sourceBlobSha256: s.sourceBlobSha256,
        spriteSetId: s.refKind === 'directional_sprite' ? s.spriteSetId : null,
        spriteRevision: s.refKind === 'directional_sprite' ? s.spriteRevision : null,
      });
    }
  }
  return refs;
}

export async function validateAnimationRevision(
  deps: AnimationServerDeps,
  revision: Pick<AnimationRevision, 'directionScheme' | 'playbackConfig' | 'sequences'>,
): Promise<AnimationValidationReport> {
  const coverage = evaluateDirectionalAnimationCoverage(revision);
  const referenceErrors: AnimationValidationIssue[] = [];
  const warnings: AnimationValidationIssue[] = [];

  if (!coverage.schemeValid) {
    for (const errMsg of coverage.schemeErrors) {
      referenceErrors.push({
        code: 'INVALID_DIRECTION_SCHEME',
        directionId: null,
        frameId: null,
        message: errMsg,
      });
    }
  }

  for (const missingDir of coverage.missingSequenceDirections) {
    warnings.push({
      code: 'MISSING_DIRECTION_SEQUENCE',
      directionId: missingDir,
      frameId: null,
      message: `Direction "${missingDir}" has no animation sequence entry yet.`,
    });
  }

  for (const emptyDir of coverage.emptyDirections) {
    warnings.push({
      code: 'EMPTY_DIRECTION_SEQUENCE',
      directionId: emptyDir,
      frameId: null,
      message: `Direction "${emptyDir}" currently has 0 frames.`,
    });
  }

  for (const [directionId, seq] of Object.entries(revision.sequences)) {
    for (const frame of seq.frames) {
      const ref = frame.sourceRef;

      const assetRes = await deps.repository.getAssetById(ref.assetId);
      if (!assetRes.ok || !assetRes.value) {
        referenceErrors.push({
          code: 'MISSING_ASSET_REF',
          directionId,
          frameId: frame.frameId,
          message: `Frame ${frame.orderIndex + 1} (${directionId}) references missing Library asset "${ref.assetId}".`,
        });
        continue;
      }

      const verRes = await deps.repository.getVersion(ref.assetId, ref.versionId);
      if (!verRes.ok || !verRes.value) {
        referenceErrors.push({
          code: 'MISSING_VERSION_REF',
          directionId,
          frameId: frame.frameId,
          message: `Frame ${frame.orderIndex + 1} (${directionId}) references missing version "${ref.versionId}" on asset "${ref.assetId}".`,
        });
        continue;
      }

      const expectedSha = verRes.value.versionRelationships.sourceBlobSha256;
      if (ref.sourceBlobSha256 !== expectedSha) {
        referenceErrors.push({
          code: 'BLOB_SHA_MISMATCH',
          directionId,
          frameId: frame.frameId,
          message: `Frame ${frame.orderIndex + 1} (${directionId}) blob digest does not match immutable version "${ref.versionId}".`,
        });
        continue;
      }

      const existsRes = await deps.blobStore.exists(ref.sourceBlobSha256);
      if (!existsRes.ok || !existsRes.value) {
        referenceErrors.push({
          code: 'MISSING_BLOB',
          directionId,
          frameId: frame.frameId,
          message: `Frame ${frame.orderIndex + 1} (${directionId}) immutable blob "${ref.sourceBlobSha256}" is missing from storage.`,
        });
      }

      if (ref.sourceRegion) {
        const dims = verRes.value.metrics.originalSourceDimensions;
        if (
          ref.sourceRegion.x + ref.sourceRegion.width > dims.width ||
          ref.sourceRegion.y + ref.sourceRegion.height > dims.height
        ) {
          referenceErrors.push({
            code: 'SOURCE_REGION_OUT_OF_BOUNDS',
            directionId,
            frameId: frame.frameId,
            message: `Frame ${frame.orderIndex + 1} (${directionId}) sourceRegion exceeds source image dimensions (${dims.width}x${dims.height}).`,
          });
        }
      }

      if (ref.refKind === 'directional_sprite') {
        const spriteRes = getDirectionalSpriteSetFromSettings(deps.repository, ref.spriteSetId);
        if (!spriteRes.ok) {
          referenceErrors.push({
            code: 'MISSING_SPRITE_SET',
            directionId,
            frameId: frame.frameId,
            message: `Frame ${frame.orderIndex + 1} (${directionId}) references missing directional sprite set "${ref.spriteSetId}".`,
          });
        } else if (!spriteRes.value.directions[ref.directionId]) {
          referenceErrors.push({
            code: 'MISSING_SPRITE_DIRECTION',
            directionId,
            frameId: frame.frameId,
            message: `Directional sprite set "${spriteRes.value.title}" does not declare direction "${ref.directionId}".`,
          });
        }
      }
    }
  }

  return {
    valid: referenceErrors.length === 0,
    coverage,
    referenceErrors,
    warnings,
  };
}

export async function createAnimationAsset(
  deps: AnimationServerDeps,
  input: {
    title: string;
    slug?: string;
    subjectKind?: DirectionalSubjectKind;
    category?: AnimationStudioCategory;
    customCategoryId?: string | null;
    customCategoryLabel?: string | null;
    schemeKind?: DirectionScheme;
    directionScheme?: DirectionSchemeConfig;
    linkedSpriteSetId?: string | null;
    seedFramesFromLinkedSprite?: boolean;
    playbackConfig?: Partial<AnimationPlaybackConfig>;
    sequences?: Record<string, DirectionalAnimationSequence>;
    notes?: string;
    authorId?: string;
  },
): Promise<StorageResult<{ animation: AnimationAssetRecord; validation: AnimationValidationReport }>> {
  const now = new Date().toISOString();
  const animationId = `anim-${crypto.randomUUID()}`;
  const title = input.title.trim();
  const slug = normalizeSlug(input.slug?.trim() || title) || `anim-${animationId.slice(-6)}`;

  let scheme: DirectionSchemeConfig =
    input.directionScheme ?? createPresetDirectionScheme(input.schemeKind ?? '4_dir');
  let subjectKind: DirectionalSubjectKind = input.subjectKind ?? 'character';
  let linkedSpriteRevision: number | null = null;
  let sourceAssetId: string | null = null;
  let sourceVersionId: string | null = null;
  const initialSequencesRaw: Record<string, DirectionalAnimationSequence> = {
    ...(input.sequences ?? {}),
  };

  if (input.linkedSpriteSetId) {
    const spriteRes = getDirectionalSpriteSetFromSettings(deps.repository, input.linkedSpriteSetId);
    if (!spriteRes.ok) return spriteRes;
    const sprite = spriteRes.value;
    if (!input.directionScheme) {
      scheme = sprite.directionScheme;
    }
    if (!input.subjectKind) {
      subjectKind = sprite.subjectKind;
    }
    linkedSpriteRevision = sprite.currentRevision;
    sourceAssetId = sprite.provenance.sourceAssetId;
    sourceVersionId = sprite.provenance.sourceVersionId;

    if (input.seedFramesFromLinkedSprite && Object.keys(initialSequencesRaw).length === 0) {
      const ordered = sortSchemeDirections(scheme.directions);
      for (let i = 0; i < ordered.length; i += 1) {
        const slot = ordered[i];
        const resolved = await resolveAnimationFrameSource(deps, {
          refKind: 'directional_sprite',
          spriteSetId: sprite.spriteSetId,
          directionId: slot.directionId,
        });
        initialSequencesRaw[slot.directionId] = {
          directionId: slot.directionId,
          orderIndex: i,
          fpsOverride: null,
          loopModeOverride: null,
          speedScaleOverride: null,
          frames: resolved.ok
            ? [
                {
                  frameId: `aframe-${crypto.randomUUID().slice(0, 12)}`,
                  orderIndex: 0,
                  sourceRef: resolved.value,
                  durationMs: null,
                  offsetX: 0,
                  offsetY: 0,
                  flipX: false,
                  flipY: false,
                  notes: 'Seeded from directional sprite set',
                },
              ]
            : [],
          notes: '',
        };
      }
    }
  }

  const schemeCheck = validateDirectionScheme(scheme);
  if (!schemeCheck.valid) {
    return errResult(
      new StorageError('VALIDATION_CONTRACT_ERROR', schemeCheck.errors.join(' ')),
    );
  }

  const orderedSlots = sortSchemeDirections(scheme.directions);
  const syncedScheme: DirectionSchemeConfig = {
    ...scheme,
    directions: orderedSlots,
  };
  const sequences = syncSequencesToDirectionScheme(syncedScheme, initialSequencesRaw);

  const playbackConfig: AnimationPlaybackConfig = {
    defaultFps: input.playbackConfig?.defaultFps ?? 8,
    loopMode: input.playbackConfig?.loopMode ?? 'loop',
    playbackOrder: input.playbackConfig?.playbackOrder ?? 'forward',
    defaultSpeedScale: input.playbackConfig?.defaultSpeedScale ?? 1,
  };

  const revisionId = `arev-${crypto.randomUUID()}`;
  const authorId = input.authorId ?? 'studio-local-user';
  const revision: AnimationRevision = {
    revisionId,
    revisionNumber: 1,
    parentRevisionId: null,
    recordedAt: now,
    authorId,
    operation: 'create',
    summary: `Created animation "${title}" (${syncedScheme.schemeKind}, ${orderedSlots.length} directions).`,
    directionScheme: syncedScheme,
    linkedSpriteSetId: input.linkedSpriteSetId ?? null,
    linkedSpriteRevision,
    playbackConfig,
    sequences,
    referencedSources: collectReferencedSources(sequences),
    notes: input.notes ?? '',
  };

  const validation = await validateAnimationRevision(deps, revision);
  if (!validation.valid) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        validation.referenceErrors[0]?.message ?? 'Animation failed reference validation',
      ),
    );
  }

  const record = AnimationAssetRecordSchema.parse({
    animationId,
    slug,
    title,
    subjectKind,
    category: input.category ?? 'idle',
    customCategoryId: input.customCategoryId ?? null,
    customCategoryLabel: input.customCategoryLabel ?? null,
    currentRevision: 1,
    currentRevisionId: revisionId,
    revisions: [revision],
    provenance: {
      authorId,
      createdAt: now,
      sourceAssetId,
      sourceVersionId,
      sourceSpriteSetId: input.linkedSpriteSetId ?? null,
      sourceSpriteRevision: linkedSpriteRevision,
      derivedFromAnimationId: null,
      derivedFromRevisionId: null,
    },
    createdAt: now,
    updatedAt: now,
  });

  deps.repository.setSetting(getAnimationSettingKey(record.animationId), record);
  return okResult({ animation: record, validation });
}

export async function saveImmutableAnimationRevision(
  deps: AnimationServerDeps,
  animationId: string,
  input: {
    title?: string;
    subjectKind?: DirectionalSubjectKind;
    category?: AnimationStudioCategory;
    customCategoryId?: string | null;
    customCategoryLabel?: string | null;
    parentRevisionId?: string | null;
    operation?: AnimationRevision['operation'];
    summary?: string;
    directionScheme: DirectionSchemeConfig;
    linkedSpriteSetId?: string | null;
    linkedSpriteRevision?: number | null;
    playbackConfig: AnimationPlaybackConfig;
    sequences: Record<string, DirectionalAnimationSequence>;
    notes?: string;
    authorId?: string;
  },
): Promise<StorageResult<{ animation: AnimationAssetRecord; validation: AnimationValidationReport }>> {
  const existingRes = getAnimationFromSettings(deps.repository, animationId);
  if (!existingRes.ok) return existingRes;
  const existing = existingRes.value;

  const parentRevisionId = input.parentRevisionId ?? existing.currentRevisionId;
  const parentExists = existing.revisions.some((r) => r.revisionId === parentRevisionId);
  if (!parentExists) {
    return errResult(
      new StorageError(
        'VERSION_NOT_FOUND',
        `Parent animation revision "${parentRevisionId}" does not exist on "${animationId}"`,
      ),
    );
  }

  const schemeCheck = validateDirectionScheme(input.directionScheme);
  if (!schemeCheck.valid) {
    return errResult(
      new StorageError('VALIDATION_CONTRACT_ERROR', schemeCheck.errors.join(' ')),
    );
  }

  const orderedSlots = sortSchemeDirections(input.directionScheme.directions);
  const syncedScheme: DirectionSchemeConfig = {
    ...input.directionScheme,
    directions: orderedSlots,
  };
  const syncedSequences = syncSequencesToDirectionScheme(syncedScheme, input.sequences);

  const now = new Date().toISOString();
  const nextRevisionNumber = existing.currentRevision + 1;
  const nextRevisionId = `arev-${crypto.randomUUID()}`;
  const authorId = input.authorId ?? existing.provenance.authorId ?? 'studio-local-user';
  const isBranchingOlder = parentRevisionId !== existing.currentRevisionId;
  const operation = input.operation ?? (isBranchingOlder ? 'branch_from_revision' : 'edit_frames');

  const newRevision: AnimationRevision = {
    revisionId: nextRevisionId,
    revisionNumber: nextRevisionNumber,
    parentRevisionId,
    recordedAt: now,
    authorId,
    operation,
    summary:
      input.summary?.trim() ||
      `Saved immutable revision ${nextRevisionNumber} (${operation}).`,
    directionScheme: syncedScheme,
    linkedSpriteSetId: input.linkedSpriteSetId ?? null,
    linkedSpriteRevision: input.linkedSpriteRevision ?? null,
    playbackConfig: input.playbackConfig,
    sequences: syncedSequences,
    referencedSources: collectReferencedSources(syncedSequences),
    notes: input.notes ?? '',
  };

  const validation = await validateAnimationRevision(deps, newRevision);
  if (!validation.valid) {
    return errResult(
      new StorageError(
        'VALIDATION_CONTRACT_ERROR',
        validation.referenceErrors[0]?.message ?? 'Animation revision failed reference validation',
      ),
    );
  }

  // Historical revisions in existing.revisions remain completely untouched and immutable.
  const updatedRecord = AnimationAssetRecordSchema.parse({
    ...existing,
    title: input.title !== undefined ? input.title.trim() || existing.title : existing.title,
    subjectKind: input.subjectKind ?? existing.subjectKind,
    category: input.category ?? existing.category,
    customCategoryId:
      input.customCategoryId !== undefined ? input.customCategoryId : existing.customCategoryId,
    customCategoryLabel:
      input.customCategoryLabel !== undefined
        ? input.customCategoryLabel
        : existing.customCategoryLabel,
    currentRevision: nextRevisionNumber,
    currentRevisionId: nextRevisionId,
    revisions: [...existing.revisions, newRevision],
    updatedAt: now,
  });

  deps.repository.setSetting(getAnimationSettingKey(updatedRecord.animationId), updatedRecord);
  return okResult({ animation: updatedRecord, validation });
}
