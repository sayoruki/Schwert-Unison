import crypto from 'node:crypto';
import {
  type AnimationAssetRecord,
  type AnimationRevision,
} from '../animation-studio/index.ts';
import { getAnimationFromSettings } from '../animation-studio/serverAnimations.ts';
import type { AssetVersion, UniversalAsset } from '../contracts/asset.ts';
import type { DirectionalSpriteSet } from '../directional-sprite/index.ts';
import { getDirectionalSpriteSetFromSettings } from '../directional-sprite/serverDirectional.ts';
import { decodePngBytesNode } from '../layer-studio/pngNode.ts';
import { inspectPixelBufferAlpha } from '../pixel-editor/pixelEngine.ts';
import { StorageError, type StorageResult, errResult, okResult } from '../storage/errors.ts';
import type { LocalFsBlobStore } from '../storage/fs/LocalFsBlobStore.ts';
import type { SqliteLibraryRepository } from '../storage/sqlite/SqliteLibraryRepository.ts';
import {
  type AnimationQAInputSnapshot,
  type BlobIntegritySnapshot,
  type DecodedFrameRegionAlphaStats,
  type DecodedPngSnapshot,
  evaluateAnimationQA,
  makeAssetVersionLookupKey,
  makeRegionAlphaLookupKey,
} from './evaluator.ts';
import {
  ANIMATION_QA_CONFIG_SETTING_KEY,
  ANIMATION_QA_RECORD_PREFIX,
  type AnimationQAConfig,
  AnimationQAConfigSchema,
  type AnimationQARecord,
  AnimationQARecordSchema,
  createDefaultAnimationQAConfig,
  getAnimationQARecordSettingKey,
} from './types.ts';

export interface AnimationQAServerDeps {
  repository: SqliteLibraryRepository;
  blobStore: LocalFsBlobStore;
}

export function getAnimationQAConfigFromSettings(
  repository: SqliteLibraryRepository,
): AnimationQAConfig {
  const settings = repository.getAllSettings();
  const raw = settings[ANIMATION_QA_CONFIG_SETTING_KEY];
  if (!raw) return createDefaultAnimationQAConfig();
  const parsed = AnimationQAConfigSchema.safeParse(raw);
  return parsed.success ? parsed.data : createDefaultAnimationQAConfig();
}

export function saveAnimationQAConfigInSettings(
  repository: SqliteLibraryRepository,
  config: AnimationQAConfig,
): AnimationQAConfig {
  const parsed = AnimationQAConfigSchema.parse(config);
  repository.setSetting(ANIMATION_QA_CONFIG_SETTING_KEY, parsed);
  return parsed;
}

export function listAnimationQARecordsFromSettings(
  repository: SqliteLibraryRepository,
  filter?: { animationId?: string; revisionId?: string },
): AnimationQARecord[] {
  const settings = repository.getAllSettings();
  const out: AnimationQARecord[] = [];
  for (const [key, value] of Object.entries(settings)) {
    if (!key.startsWith(ANIMATION_QA_RECORD_PREFIX)) continue;
    const parsed = AnimationQARecordSchema.safeParse(value);
    if (!parsed.success) continue;
    if (filter?.animationId && parsed.data.animationId !== filter.animationId) continue;
    if (filter?.revisionId && parsed.data.revisionId !== filter.revisionId) continue;
    out.push(parsed.data);
  }
  out.sort((a, b) => b.validatedAt.localeCompare(a.validatedAt));
  return out;
}

function inspectRegionAlpha(
  buf: ReturnType<typeof decodePngBytesNode>,
  rect: { x: number; y: number; width: number; height: number } | null | undefined,
): DecodedFrameRegionAlphaStats {
  if (!rect) {
    const summary = inspectPixelBufferAlpha(buf, 'binary_pixel_art');
    return {
      totalPixels: summary.totalPixels,
      opaquePixels: summary.opaquePixels,
      semiTransparentPixels: summary.semiTransparentPixels,
      transparentPixels: summary.transparentPixels,
    };
  }
  let opaquePixels = 0;
  let semiTransparentPixels = 0;
  let transparentPixels = 0;
  for (let y = rect.y; y < rect.y + rect.height; y += 1) {
    for (let x = rect.x; x < rect.x + rect.width; x += 1) {
      const a = buf.data[(y * buf.width + x) * 4 + 3];
      if (a === 0) transparentPixels += 1;
      else if (a === 255) opaquePixels += 1;
      else semiTransparentPixels += 1;
    }
  }
  return {
    totalPixels: rect.width * rect.height,
    opaquePixels,
    semiTransparentPixels,
    transparentPixels,
  };
}

/**
 * Builds a strictly read-only snapshot from SQLite + LocalFsBlobStore for deterministic evaluation.
 */
export async function buildAnimationQAInputSnapshot(params: {
  deps: AnimationQAServerDeps;
  animation: AnimationAssetRecord;
  revision: AnimationRevision;
  scopeMode: 'all_directions' | 'single_direction';
  validatedDirectionId: string | null;
  config?: Partial<AnimationQAConfig>;
  validationId?: string;
  validatedAt?: string;
}): Promise<AnimationQAInputSnapshot> {
  const { deps, animation, revision, scopeMode, validatedDirectionId } = params;
  const effectiveConfig = {
    ...getAnimationQAConfigFromSettings(deps.repository),
    ...(params.config ?? {}),
  };

  const assetsById: Record<string, UniversalAsset | null | undefined> = {};
  const versionsByKey: Record<string, AssetVersion | null | undefined> = {};
  const blobIntegrityBySha: Record<string, BlobIntegritySnapshot | undefined> = {};
  const decodedPngBySha: Record<string, DecodedPngSnapshot | undefined> = {};
  const spriteSetsById: Record<string, DirectionalSpriteSet | null | undefined> = {};
  const decodedBuffersBySha = new Map<string, ReturnType<typeof decodePngBytesNode>>();

  if (revision.linkedSpriteSetId) {
    const gotSprite = getDirectionalSpriteSetFromSettings(
      deps.repository,
      revision.linkedSpriteSetId,
    );
    spriteSetsById[revision.linkedSpriteSetId] = gotSprite.ok ? gotSprite.value : null;
  }

  for (const seq of Object.values(revision.sequences)) {
    for (const frame of seq.frames) {
      const ref = frame.sourceRef;

      if (ref.refKind === 'directional_sprite' && !(ref.spriteSetId in spriteSetsById)) {
        const gotSprite = getDirectionalSpriteSetFromSettings(deps.repository, ref.spriteSetId);
        spriteSetsById[ref.spriteSetId] = gotSprite.ok ? gotSprite.value : null;
      }

      if (!(ref.assetId in assetsById)) {
        const assetRes = await deps.repository.getAssetById(ref.assetId);
        assetsById[ref.assetId] = assetRes.ok ? assetRes.value : null;
      }

      const verKey = makeAssetVersionLookupKey(ref.assetId, ref.versionId);
      if (!(verKey in versionsByKey)) {
        const verRes = await deps.repository.getVersion(ref.assetId, ref.versionId);
        versionsByKey[verKey] = verRes.ok ? verRes.value : null;
      }

      const sha = ref.sourceBlobSha256;
      if (!(sha in blobIntegrityBySha)) {
        const integrityRes = await deps.blobStore.verifyBlobIntegrity(sha);
        if (integrityRes.ok) {
          blobIntegrityBySha[sha] = {
            exists: integrityRes.value.exists,
            valid: integrityRes.value.valid,
            actualSha256: integrityRes.value.actualSha256,
          };
        } else {
          blobIntegrityBySha[sha] = { exists: false, valid: false };
        }
      }

      if (effectiveConfig.verifyBlobBytesIntegrity && blobIntegrityBySha[sha]?.valid) {
        if (!(sha in decodedPngBySha)) {
          const readRes = await deps.blobStore.getBlob(sha);
          if (!readRes.ok) {
            decodedPngBySha[sha] = {
              decodeOk: false,
              decodeError: readRes.error.message,
            };
          } else {
            try {
              const buf = decodePngBytesNode(readRes.value.bytes);
              decodedBuffersBySha.set(sha, buf);
              decodedPngBySha[sha] = {
                decodeOk: true,
                width: buf.width,
                height: buf.height,
                hasAlphaChannel: true,
                regionAlphaByKey: {
                  FULL: inspectRegionAlpha(buf, null),
                },
              };
            } catch (err) {
              decodedPngBySha[sha] = {
                decodeOk: false,
                decodeError: err instanceof Error ? err.message : 'Unable to decode PNG bytes',
              };
            }
          }
        }

        const decodedBuf = decodedBuffersBySha.get(sha);
        const pngSnap = decodedPngBySha[sha];
        if (decodedBuf && pngSnap?.decodeOk && ref.sourceRegion) {
          const r = ref.sourceRegion;
          if (
            r.x >= 0 &&
            r.y >= 0 &&
            r.width > 0 &&
            r.height > 0 &&
            r.x + r.width <= decodedBuf.width &&
            r.y + r.height <= decodedBuf.height
          ) {
            const regionKey = makeRegionAlphaLookupKey(r);
            pngSnap.regionAlphaByKey = pngSnap.regionAlphaByKey ?? {};
            if (!pngSnap.regionAlphaByKey[regionKey]) {
              pngSnap.regionAlphaByKey[regionKey] = inspectRegionAlpha(decodedBuf, r);
            }
          }
        }
      }
    }
  }

  return {
    animation,
    revision,
    scopeMode,
    validatedDirectionId,
    config: effectiveConfig,
    assetsById,
    versionsByKey,
    blobIntegrityBySha,
    decodedPngBySha,
    spriteSetsById,
    validationId: params.validationId ?? `aqa-${crypto.randomUUID()}`,
    validatedAt: params.validatedAt ?? new Date().toISOString(),
  };
}

/**
 * Executes deterministic Animation QA on an immutable animation revision and stores
 * an immutable QA record in SQLite library_settings without modifying any source records.
 */
export async function runAndPersistAnimationQA(
  deps: AnimationQAServerDeps,
  input: {
    animationId: string;
    revisionId?: string | null;
    directionId?: string | null;
    config?: Partial<AnimationQAConfig>;
  },
): Promise<StorageResult<{ record: AnimationQARecord; history: AnimationQARecord[] }>> {
  const animRes = getAnimationFromSettings(deps.repository, input.animationId);
  if (!animRes.ok) return animRes;
  const animation = animRes.value;

  const targetRev =
    (input.revisionId
      ? animation.revisions.find((r) => r.revisionId === input.revisionId)
      : undefined) ??
    animation.revisions.find((r) => r.revisionId === animation.currentRevisionId) ??
    animation.revisions[animation.revisions.length - 1];

  if (!targetRev) {
    return errResult(
      new StorageError(
        'VERSION_NOT_FOUND',
        `Revision "${input.revisionId ?? ''}" not found on animation "${animation.animationId}"`,
      ),
    );
  }

  const scopeMode: 'all_directions' | 'single_direction' = input.directionId
    ? 'single_direction'
    : 'all_directions';

  const snapshot = await buildAnimationQAInputSnapshot({
    deps,
    animation,
    revision: targetRev,
    scopeMode,
    validatedDirectionId: input.directionId ?? null,
    config: input.config,
  });

  const record = AnimationQARecordSchema.parse(evaluateAnimationQA(snapshot));

  // Append-only persistence under unique validationId (never mutates historical QA or animation records)
  deps.repository.setSetting(getAnimationQARecordSettingKey(record.validationId), record);

  const history = listAnimationQARecordsFromSettings(deps.repository, {
    animationId: animation.animationId,
  });

  return okResult({ record, history });
}
