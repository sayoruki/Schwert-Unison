import type {
  DirectionalArtworkRef,
  DirectionalSpriteEntry,
  DirectionalSpriteSet,
  MirroringException,
} from './types.ts';

export type MirrorEligibilityReasonCode =
  | 'MIRROR_PERMITTED_GLOBAL'
  | 'MIRROR_PERMITTED_OVERRIDE'
  | 'MIRROR_PERMITTED_EXCEPTION'
  | 'MIRROR_PROHIBITED_GLOBAL'
  | 'MIRROR_PROHIBITED_OVERRIDE'
  | 'MIRROR_PROHIBITED_EXCEPTION'
  | 'MIRROR_NOT_CONFIGURED';

export interface MirrorEligibilityDecision {
  directionId: string;
  permitted: boolean;
  reasonCode: MirrorEligibilityReasonCode;
  explanation: string;
  preferredAxis: 'horizontal' | 'vertical';
  preferredSourceDirectionId: string | null;
}

export interface MirrorValidationIssue {
  code:
    | 'ERR_MIRROR_PROHIBITED'
    | 'ERR_MIRROR_SELF_REFERENCE'
    | 'ERR_MIRROR_SOURCE_MISSING'
    | 'ERR_MIRROR_SOURCE_HAS_NO_ARTWORK'
    | 'ERR_MIRROR_CHAIN'
    | 'ERR_MIRROR_OVERWRITES_SOURCE';
  directionId: string;
  message: string;
}

export interface EffectiveMirrorResolution {
  targetDirectionId: string;
  isMirrored: boolean;
  axis: 'horizontal' | 'vertical' | null;
  resolvedArtworkRef: DirectionalArtworkRef | null;
  sourceDirectionId: string | null;
  sourceEntry: DirectionalSpriteEntry | null;
}

/**
 * Evaluates whether mirroring is permitted for a target direction under the
 * sprite set's explicit MirroringPolicy.
 *
 * Precedence:
 * 1. Direction-specific exceptions (`force_prohibit` / `force_permit`)
 * 2. Per-direction override (`perDirectionOverrides[directionId]`)
 * 3. Policy mode (`prohibited` | `permitted` | `per_direction_override`)
 *
 * Never automatically enables or applies mirroring just because an opposite
 * direction is missing.
 */
export function evaluateMirroringEligibility(
  spriteSet: Pick<DirectionalSpriteSet, 'directionScheme' | 'mirroringPolicy'>,
  directionId: string,
): MirrorEligibilityDecision {
  const { mirroringPolicy, directionScheme } = spriteSet;
  const schemeSlot = directionScheme.directions.find((d) => d.directionId === directionId);
  const override = mirroringPolicy.perDirectionOverrides[directionId];
  const exception: MirroringException | undefined = mirroringPolicy.exceptions.find(
    (ex) => ex.directionId === directionId,
  );

  const preferredAxis = override?.axis ?? 'horizontal';
  const preferredSourceDirectionId =
    override?.preferredSourceDirectionId ?? schemeSlot?.oppositeDirectionId ?? null;

  if (exception) {
    if (exception.rule === 'force_prohibit') {
      return {
        directionId,
        permitted: false,
        reasonCode: 'MIRROR_PROHIBITED_EXCEPTION',
        explanation: exception.reason,
        preferredAxis,
        preferredSourceDirectionId,
      };
    }
    return {
      directionId,
      permitted: true,
      reasonCode: 'MIRROR_PERMITTED_EXCEPTION',
      explanation: exception.reason,
      preferredAxis,
      preferredSourceDirectionId,
    };
  }

  if (override) {
    return {
      directionId,
      permitted: override.allowMirror,
      reasonCode: override.allowMirror ? 'MIRROR_PERMITTED_OVERRIDE' : 'MIRROR_PROHIBITED_OVERRIDE',
      explanation: override.reason,
      preferredAxis: override.axis,
      preferredSourceDirectionId,
    };
  }

  if (mirroringPolicy.policyMode === 'prohibited') {
    return {
      directionId,
      permitted: false,
      reasonCode: 'MIRROR_PROHIBITED_GLOBAL',
      explanation: 'Mirroring policy is set to prohibited globally.',
      preferredAxis,
      preferredSourceDirectionId,
    };
  }

  if (mirroringPolicy.policyMode === 'permitted') {
    return {
      directionId,
      permitted: true,
      reasonCode: 'MIRROR_PERMITTED_GLOBAL',
      explanation: 'Mirroring policy permits explicit per-direction mirroring.',
      preferredAxis,
      preferredSourceDirectionId,
    };
  }

  return {
    directionId,
    permitted: false,
    reasonCode: 'MIRROR_NOT_CONFIGURED',
    explanation:
      'Per-direction override mode requires an explicit override or exception before mirroring is permitted.',
    preferredAxis,
    preferredSourceDirectionId,
  };
}

/**
 * Validates all mirror configurations in a DirectionalSpriteSet.
 * Ensures:
 * - Prohibited directions cannot mirror.
 * - Mirrored entries reference an existing non-mirrored source direction with immutable artwork.
 * - Source directions are never overwritten or chained.
 */
export function validateSpriteSetMirroring(
  spriteSet: Pick<DirectionalSpriteSet, 'directionScheme' | 'mirroringPolicy' | 'directions'>,
): { valid: boolean; issues: MirrorValidationIssue[] } {
  const issues: MirrorValidationIssue[] = [];

  for (const [directionId, entry] of Object.entries(spriteSet.directions)) {
    if (!entry.mirrorConfig.isMirrored) continue;

    const eligibility = evaluateMirroringEligibility(spriteSet, directionId);
    if (!eligibility.permitted) {
      issues.push({
        code: 'ERR_MIRROR_PROHIBITED',
        directionId,
        message: `Direction "${directionId}" cannot be mirrored: ${eligibility.explanation}`,
      });
    }

    const srcId = entry.mirrorConfig.sourceDirectionId;
    if (!srcId) {
      issues.push({
        code: 'ERR_MIRROR_SOURCE_MISSING',
        directionId,
        message: `Mirrored direction "${directionId}" must declare a sourceDirectionId.`,
      });
      continue;
    }

    if (srcId === directionId) {
      issues.push({
        code: 'ERR_MIRROR_SELF_REFERENCE',
        directionId,
        message: `Direction "${directionId}" cannot mirror itself.`,
      });
      continue;
    }

    const sourceEntry = spriteSet.directions[srcId];
    if (!sourceEntry) {
      issues.push({
        code: 'ERR_MIRROR_SOURCE_MISSING',
        directionId,
        message: `Mirrored direction "${directionId}" references missing source direction "${srcId}".`,
      });
      continue;
    }

    if (sourceEntry.mirrorConfig.isMirrored) {
      issues.push({
        code: 'ERR_MIRROR_CHAIN',
        directionId,
        message: `Mirrored direction "${directionId}" cannot mirror "${srcId}" because "${srcId}" is itself mirrored.`,
      });
      continue;
    }

    if (!sourceEntry.artworkRef) {
      issues.push({
        code: 'ERR_MIRROR_SOURCE_HAS_NO_ARTWORK',
        directionId,
        message: `Mirrored direction "${directionId}" requires source direction "${srcId}" to reference an immutable Library artwork.`,
      });
      continue;
    }

    // If mirrored direction also carries an explicit artworkRef pointing to a DIFFERENT source blob
    // than its mirror source, flag ambiguity so mirrored output always traces cleanly to source.
    if (
      entry.artworkRef &&
      entry.artworkRef.sourceBlobSha256 !== sourceEntry.artworkRef.sourceBlobSha256
    ) {
      issues.push({
        code: 'ERR_MIRROR_OVERWRITES_SOURCE',
        directionId,
        message: `Mirrored direction "${directionId}" carries an artworkRef that differs from source "${srcId}".`,
      });
    }
  }

  return {
    valid: issues.length === 0,
    issues,
  };
}

/**
 * Resolves the effective artwork and mirror transform for rendering/inspection
 * without ever auto-mirroring missing directions or mutating source entries.
 */
export function resolveDirectionalArtworkForDisplay(
  spriteSet: Pick<DirectionalSpriteSet, 'directions'>,
  directionId: string,
): EffectiveMirrorResolution {
  const entry = spriteSet.directions[directionId];
  if (!entry) {
    return {
      targetDirectionId: directionId,
      isMirrored: false,
      axis: null,
      resolvedArtworkRef: null,
      sourceDirectionId: null,
      sourceEntry: null,
    };
  }

  if (entry.mirrorConfig.isMirrored && entry.mirrorConfig.sourceDirectionId) {
    const sourceEntry = spriteSet.directions[entry.mirrorConfig.sourceDirectionId] ?? null;
    if (sourceEntry && !sourceEntry.mirrorConfig.isMirrored && sourceEntry.artworkRef) {
      return {
        targetDirectionId: directionId,
        isMirrored: true,
        axis: entry.mirrorConfig.axis,
        resolvedArtworkRef: sourceEntry.artworkRef,
        sourceDirectionId: entry.mirrorConfig.sourceDirectionId,
        sourceEntry,
      };
    }
  }

  return {
    targetDirectionId: directionId,
    isMirrored: false,
    axis: null,
    resolvedArtworkRef: entry.artworkRef,
    sourceDirectionId: null,
    sourceEntry: entry,
  };
}
