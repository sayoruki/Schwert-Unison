import {
  type AnimationAssetRecord,
  resolveEffectiveAnimationFrameDurationMs,
} from '../animation-studio/index.ts';
import type { AssetKind, AssetVersion, UniversalAsset } from '../contracts/index.ts';
import {
  type DirectionalSpriteSet,
  evaluateDirectionCoverage,
  sortSchemeDirections,
} from '../directional-sprite/index.ts';
import {
  type CharacterCapabilityAnimationSummary,
  type CharacterCapabilityLevel,
  type CharacterCapabilityReport,
  PLAYGROUND_COMPATIBLE_ASSET_KINDS,
} from './types.ts';

const INCOMPATIBILITY_REASON_BY_KIND: Record<string, string> = {
  terrain_tile:
    'Terrain tiles belong to Environment Studio ground layers and cannot be controlled as Playground characters.',
  ui_icon:
    'UI icons are interface graphics rather than world-space character sprites.',
  vfx: 'VFX assets are visual effect overlays rather than controllable character actors.',
  equipment:
    'Standalone equipment items require M5 character/equipment assembly (outside Stage C scope).',
  prop: 'Props are environment obstacles/decorations managed in Environment Studio.',
  effect: 'Effect assets are non-character visual overlays.',
  unknown: 'Asset kind is unclassified and cannot be verified as a character asset.',
};

export function evaluateAssetCompatibilityForPlayground(assetKind: AssetKind): {
  compatible: boolean;
  reason: string | null;
} {
  if ((PLAYGROUND_COMPATIBLE_ASSET_KINDS as readonly string[]).includes(assetKind)) {
    return { compatible: true, reason: null };
  }
  return {
    compatible: false,
    reason:
      INCOMPATIBILITY_REASON_BY_KIND[assetKind] ??
      `Asset kind "${assetKind}" is not a character, NPC, monster, or composite character assembly.`,
  };
}

function summarizeAnimationRecord(
  record: AnimationAssetRecord,
  revisionId?: string | null,
): CharacterCapabilityAnimationSummary | null {
  const rev =
    (revisionId ? record.revisions.find((r) => r.revisionId === revisionId) : undefined) ??
    record.revisions.find((r) => r.revisionId === record.currentRevisionId) ??
    record.revisions[record.revisions.length - 1];
  if (!rev) return null;

  const orderedSlots = sortSchemeDirections(rev.directionScheme.directions);
  const availableDirections: string[] = [];
  const missingDirections: string[] = [];
  const frameDurationsMsByDirection: Record<string, number[]> = {};
  let totalFrameCount = 0;

  for (const slot of orderedSlots) {
    const seq = rev.sequences[slot.directionId];
    if (!seq || seq.frames.length === 0) {
      missingDirections.push(slot.directionId);
      continue;
    }
    availableDirections.push(slot.directionId);
    totalFrameCount += seq.frames.length;
    frameDurationsMsByDirection[slot.directionId] = seq.frames.map((frame) =>
      resolveEffectiveAnimationFrameDurationMs(frame, seq, rev.playbackConfig),
    );
  }

  return {
    animationId: record.animationId,
    title: record.title,
    category: record.category,
    customCategoryLabel: record.customCategoryLabel,
    currentRevisionId: rev.revisionId,
    currentRevisionNumber: rev.revisionNumber,
    schemeKind: rev.directionScheme.schemeKind,
    availableDirections,
    missingDirections,
    totalFrameCount,
    defaultFps: rev.playbackConfig.defaultFps,
    loopMode: rev.playbackConfig.loopMode,
    playbackOrder: rev.playbackConfig.playbackOrder,
    frameDurationsMsByDirection,
    linkedSpriteSetId: rev.linkedSpriteSetId,
  };
}

function doesSpriteSetReferenceAssetVersion(
  spriteSet: DirectionalSpriteSet,
  assetId: string,
  versionId: string,
): boolean {
  if (
    spriteSet.provenance.sourceAssetId === assetId &&
    (!spriteSet.provenance.sourceVersionId || spriteSet.provenance.sourceVersionId === versionId)
  ) {
    return true;
  }
  return Object.values(spriteSet.directions).some(
    (entry) =>
      entry.artworkRef?.assetId === assetId && entry.artworkRef.versionId === versionId,
  );
}

function doesAnimationReferenceAssetVersion(
  anim: AnimationAssetRecord,
  assetId: string,
  versionId: string,
  matchingSpriteSetIds: Set<string>,
): boolean {
  const rev =
    anim.revisions.find((r) => r.revisionId === anim.currentRevisionId) ??
    anim.revisions[anim.revisions.length - 1];
  if (!rev) return false;

  if (
    anim.provenance.sourceAssetId === assetId &&
    (!anim.provenance.sourceVersionId || anim.provenance.sourceVersionId === versionId)
  ) {
    return true;
  }
  if (rev.linkedSpriteSetId && matchingSpriteSetIds.has(rev.linkedSpriteSetId)) {
    return true;
  }
  return Object.values(rev.sequences).some((seq) =>
    seq.frames.some(
      (f) =>
        (f.sourceRef.assetId === assetId && f.sourceRef.versionId === versionId) ||
        (f.sourceRef.refKind === 'directional_sprite' &&
          matchingSpriteSetIds.has(f.sourceRef.spriteSetId)),
    ),
  );
}

/**
 * Inspects an immutable Library AssetVersion + linked DirectionalSpriteSets and AnimationAssetRecords
 * without ever fabricating missing directions, walk cycles, or part rigging.
 */
export function inspectCharacterCapabilities(params: {
  asset: UniversalAsset;
  version: AssetVersion;
  directionalSpriteSets: readonly DirectionalSpriteSet[];
  animations: readonly AnimationAssetRecord[];
  selectedDirectionalSpriteSetId?: string | null;
  selectedAnimationRevisionIdByAnimId?: Record<string, string | undefined>;
}): CharacterCapabilityReport {
  const { asset, version, directionalSpriteSets, animations } = params;
  const compat = evaluateAssetCompatibilityForPlayground(asset.assetKind);
  const warnings: string[] = [];

  const linkedSpriteSets = directionalSpriteSets.filter((set) =>
    doesSpriteSetReferenceAssetVersion(set, asset.assetId, version.versionId),
  );
  const linkedSpriteSetIds = linkedSpriteSets.map((s) => s.spriteSetId);
  const linkedSpriteSetIdSet = new Set(linkedSpriteSetIds);

  const primarySpriteSet =
    (params.selectedDirectionalSpriteSetId
      ? linkedSpriteSets.find((s) => s.spriteSetId === params.selectedDirectionalSpriteSetId)
      : undefined) ??
    linkedSpriteSets[0] ??
    null;

  const linkedAnimations = animations.filter((anim) =>
    doesAnimationReferenceAssetVersion(anim, asset.assetId, version.versionId, linkedSpriteSetIdSet),
  );

  const availableAnimations: CharacterCapabilityAnimationSummary[] = [];
  for (const anim of linkedAnimations) {
    const summary = summarizeAnimationRecord(
      anim,
      params.selectedAnimationRevisionIdByAnimId?.[anim.animationId] ?? null,
    );
    if (summary) {
      availableAnimations.push(summary);
    }
  }

  const availableDirSet = new Set<string>();
  const missingDirSet = new Set<string>();

  if (primarySpriteSet) {
    const cov = evaluateDirectionCoverage(primarySpriteSet.directionScheme, primarySpriteSet.directions);
    for (const slot of cov.slots) {
      if (slot.status === 'assigned' || slot.status === 'mirrored') {
        availableDirSet.add(slot.directionId);
      } else {
        missingDirSet.add(slot.directionId);
      }
    }
    if (cov.missingDirections.length > 0) {
      warnings.push(
        `Directional sprite "${primarySpriteSet.title}" is missing directions: ${cov.missingDirections.join(', ')}. Missing directions are not synthesized.`,
      );
    }
  }

  for (const animSum of availableAnimations) {
    for (const dirId of animSum.availableDirections) {
      availableDirSet.add(dirId);
      missingDirSet.delete(dirId);
    }
    for (const missingDir of animSum.missingDirections) {
      if (!availableDirSet.has(missingDir)) {
        missingDirSet.add(missingDir);
      }
    }
  }

  const availableDirections = Array.from(availableDirSet);
  const missingDirections = Array.from(missingDirSet);

  const playableAnimations = availableAnimations.filter((a) => a.totalFrameCount > 0);
  const hasRealAnimations = playableAnimations.length > 0;
  const hasMultiDirectionCoverage =
    availableDirections.filter((d) => d !== 'NONE').length >= 2 ||
    (primarySpriteSet !== null && primarySpriteSet.directionScheme.schemeKind !== 'none');

  let capabilityLevel: CharacterCapabilityLevel = 'level_1_static_sprite';
  let capabilityLabel = 'Level 1 — Static Sprite';

  if (hasRealAnimations && hasMultiDirectionCoverage) {
    capabilityLevel = 'level_4_complete_animated';
    capabilityLabel = 'Level 4 — Complete Animated Character';
  } else if (hasMultiDirectionCoverage) {
    capabilityLevel = 'level_3_directional';
    capabilityLabel = 'Level 3 — Directional Character';
  } else if (hasRealAnimations) {
    capabilityLevel = 'level_2_frame_animation';
    capabilityLabel = 'Level 2 — Frame-by-Frame Animation';
  }

  const expectedCoreCategories = ['idle', 'walk', 'run', 'attack'];
  const presentCategories = new Set(
    playableAnimations.map((a) => a.category.toLowerCase()),
  );
  const missingExpectedAnimations = expectedCoreCategories.filter(
    (cat) => !presentCategories.has(cat),
  );

  if (!hasRealAnimations) {
    warnings.push(
      'No frame-by-frame Animation Studio records reference this character version. Static movement tests translate the complete image without inventing walk/idle frames.',
    );
  } else if (!presentCategories.has('walk') && !presentCategories.has('run')) {
    warnings.push(
      'Character has animations, but no dedicated "walk" or "run" Animation Studio record. Idle frames are not substituted as walk cycles.',
    );
  }

  if (asset.assetKind === 'character_part') {
    warnings.push(
      'Asset is a modular character_part; Playground displays this exact image without auto-assembling missing body parts.',
    );
  }

  return {
    compatible: compat.compatible,
    incompatibilityReason: compat.reason,
    capabilityLevel,
    capabilityLabel,
    isStaticOnly: !hasRealAnimations && !hasMultiDirectionCoverage,
    supportsMovementTesting: compat.compatible,
    supportsAnimationPlayback: compat.compatible && hasRealAnimations,
    supportsDirectionalSwitching: compat.compatible && availableDirections.length > 1,
    pinnedAssetId: asset.assetId,
    pinnedVersionId: version.versionId,
    pinnedSemver: version.semver,
    sourceDimensions: version.metrics.originalSourceDimensions,
    availableDirections,
    missingDirections,
    availableAnimations,
    missingExpectedAnimations,
    linkedSpriteSetIds,
    warnings,
  };
}
