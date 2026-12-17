import {
  type AnimationAssetRecord,
  type AnimationRevision,
  type AnimationStudioFrame,
  resolveEffectiveAnimationFrameDurationMs,
} from '../animation-studio/index.ts';
import type { AssetVersion, UniversalAsset } from '../contracts/asset.ts';
import {
  type DirectionalSpriteSet,
  evaluateDirectionCoverage,
  resolveAnchorForDirection,
  resolveDirectionalArtworkForDisplay,
  resolveEffectiveAlignment,
  sortSchemeDirections,
  validateDirectionScheme,
  validateSpriteSetMirroring,
} from '../directional-sprite/index.ts';
import {
  ANIMATION_QA_VALIDATOR_VERSION,
  type AnimationQAConfig,
  type AnimationQACoverageSummary,
  type AnimationQADomain,
  type AnimationQAOverallResult,
  type AnimationQARecord,
  type AnimationQARuleResult,
  createDefaultAnimationQAConfig,
} from './types.ts';

export interface DecodedFrameRegionAlphaStats {
  totalPixels: number;
  opaquePixels: number;
  semiTransparentPixels: number;
  transparentPixels: number;
}

export interface BlobIntegritySnapshot {
  exists: boolean;
  valid: boolean;
  actualSha256?: string;
}

export interface DecodedPngSnapshot {
  decodeOk: boolean;
  decodeError?: string;
  width?: number;
  height?: number;
  hasAlphaChannel?: boolean;
  regionAlphaByKey?: Record<string, DecodedFrameRegionAlphaStats>;
}

export interface AnimationQAInputSnapshot {
  animation: AnimationAssetRecord;
  revision: AnimationRevision;
  scopeMode: 'all_directions' | 'single_direction';
  validatedDirectionId: string | null;
  config?: Partial<AnimationQAConfig>;
  assetsById: Record<string, UniversalAsset | null | undefined>;
  versionsByKey: Record<string, AssetVersion | null | undefined>;
  blobIntegrityBySha: Record<string, BlobIntegritySnapshot | undefined>;
  decodedPngBySha: Record<string, DecodedPngSnapshot | undefined>;
  spriteSetsById: Record<string, DirectionalSpriteSet | null | undefined>;
  validationId: string;
  validatedAt: string;
}

export function makeAssetVersionLookupKey(assetId: string, versionId: string): string {
  return `${assetId}::${versionId}`;
}

export function makeRegionAlphaLookupKey(
  rect: { x: number; y: number; width: number; height: number } | null | undefined,
): string {
  if (!rect) return 'FULL';
  return `${rect.x},${rect.y},${rect.width},${rect.height}`;
}

function summarizeSourceRef(frame: AnimationStudioFrame): string {
  const ref = frame.sourceRef;
  if (ref.refKind === 'directional_sprite') {
    return `sprite:${ref.spriteSetId}@rev${ref.spriteRevision}:${ref.directionId} -> ${ref.assetId}@${ref.versionId}`;
  }
  return `asset:${ref.assetId}@${ref.versionId}`;
}

function resolveFullConfig(partial?: Partial<AnimationQAConfig>): AnimationQAConfig {
  const defaults = createDefaultAnimationQAConfig();
  if (!partial) return defaults;
  return {
    ...defaults,
    ...partial,
    categoryCycleBounds: {
      ...defaults.categoryCycleBounds,
      ...(partial.categoryCycleBounds ?? {}),
    },
  };
}

/**
 * Pure deterministic Animation QA evaluator.
 * Never mutates input animation records, revisions, directional sprite sets, or artwork blobs.
 * Never infers missing pivot, baseline, or anchors from image dimensions.
 */
export function evaluateAnimationQA(snapshot: AnimationQAInputSnapshot): AnimationQARecord {
  const config = resolveFullConfig(snapshot.config);
  const { animation, revision, scopeMode, validatedDirectionId } = snapshot;
  const results: AnimationQARuleResult[] = [];

  const pushFinding = (finding: Omit<AnimationQARuleResult, 'manualReviewRequired' | 'blocking'> & {
    blocking?: boolean;
    manualReviewRequired?: boolean;
  }) => {
    results.push({
      ...finding,
      blocking: finding.blocking ?? finding.severity === 'FAIL',
      manualReviewRequired:
        finding.manualReviewRequired ?? finding.severity === 'MANUAL_REVIEW_REQUIRED',
    });
  };

  // Determine directions to evaluate based on scope
  const schemeValidation = validateDirectionScheme(revision.directionScheme);
  const orderedSlots = sortSchemeDirections(revision.directionScheme.directions);
  const declaredDirIds = new Set(orderedSlots.map((s) => s.directionId));
  const rawCoverage = evaluateDirectionCoverage(revision.directionScheme, {});

  // Build directional coverage summary cleanly using animation sequences
  const emptyDirections: string[] = [];
  const missingDirections: string[] = [];
  const populatedCounts: number[] = [];

  const targetDirections =
    scopeMode === 'single_direction' && validatedDirectionId
      ? orderedSlots.filter((s) => s.directionId === validatedDirectionId)
      : orderedSlots;

  if (scopeMode === 'single_direction') {
    if (!validatedDirectionId || !declaredDirIds.has(validatedDirectionId)) {
      pushFinding({
        ruleId: 'AQ-DIR-001',
        domain: 'directional_consistency',
        severity: 'FAIL',
        directionId: validatedDirectionId,
        frameIndex: null,
        frameId: null,
        sourceRefSummary: null,
        message: `Requested validation direction "${validatedDirectionId ?? ''}" is not declared in scheme "${revision.directionScheme.schemeKind}".`,
        explanation:
          'Single-direction QA scope must target a direction ID declared in the revision directionScheme.',
        suggestedRemediation: `Select one of: ${orderedSlots.map((s) => s.directionId).join(', ')}.`,
      });
    }
  }

  // -------------------------------------------------------------------------
  // 1. Directional Consistency (Scheme & Coverage — distinct from correctness)
  // -------------------------------------------------------------------------
  if (!schemeValidation.valid) {
    for (const err of schemeValidation.errors) {
      pushFinding({
        ruleId: 'AQ-DIR-001',
        domain: 'directional_consistency',
        severity: 'FAIL',
        directionId: null,
        frameIndex: null,
        frameId: null,
        sourceRefSummary: null,
        message: err,
        explanation:
          'The revision directionScheme contains structural errors (missing directions, duplicate IDs, or invalid sortOrder).',
        suggestedRemediation: 'Fix the direction scheme configuration in Animation Studio and save a new revision.',
      });
    }
  }

  if (scopeMode === 'all_directions') {
    for (const key of Object.keys(revision.sequences)) {
      const seq = revision.sequences[key];
      if (!declaredDirIds.has(key)) {
        pushFinding({
          ruleId: 'AQ-DIR-001',
          domain: 'directional_consistency',
          severity: 'FAIL',
          directionId: key,
          frameIndex: null,
          frameId: null,
          sourceRefSummary: null,
          message: `Sequence key "${key}" is not declared in directionScheme "${revision.directionScheme.schemeKind}".`,
          explanation:
            'Undeclared directional sequences cause mismatch between scheme ordering and stored animation data.',
          suggestedRemediation: 'Sync sequences to the active direction scheme and save a new revision.',
        });
      } else if (seq && seq.directionId !== key) {
        pushFinding({
          ruleId: 'AQ-DIR-001',
          domain: 'directional_consistency',
          severity: 'FAIL',
          directionId: key,
          frameIndex: null,
          frameId: null,
          sourceRefSummary: null,
          message: `Sequence object under key "${key}" has mismatched directionId "${seq.directionId}".`,
          explanation: 'Each directional sequence key must match its internal directionId.',
          suggestedRemediation: 'Repair directionId alignment in Animation Studio.',
        });
      }
    }
  }

  let totalFramesChecked = 0;

  for (const slot of targetDirections) {
    const seq = revision.sequences[slot.directionId];
    if (!seq) {
      missingDirections.push(slot.directionId);
      pushFinding({
        ruleId: 'AQ-DIR-002',
        domain: 'directional_consistency',
        severity: config.requireAllDeclaredDirections ? 'MANUAL_REVIEW_REQUIRED' : 'WARN',
        directionId: slot.directionId,
        frameIndex: null,
        frameId: null,
        sourceRefSummary: null,
        message: `Direction "${slot.directionId}" (${slot.label}) has no sequence entry in revision ${revision.revisionNumber}.`,
        explanation:
          'Missing directional sequences leave this angle unpopulated during directional playback.',
        suggestedRemediation:
          'Add frames for this direction in Animation Studio or update requireAllDeclaredDirections policy if intentional.',
      });
      continue;
    }

    if (seq.frames.length === 0) {
      emptyDirections.push(slot.directionId);
      pushFinding({
        ruleId: 'AQ-DIR-002',
        domain: 'directional_consistency',
        severity: config.requireAllDeclaredDirections ? 'MANUAL_REVIEW_REQUIRED' : 'WARN',
        directionId: slot.directionId,
        frameIndex: null,
        frameId: null,
        sourceRefSummary: null,
        message: `Direction "${slot.directionId}" (${slot.label}) has 0 frames.`,
        explanation:
          'Coverage is tracked separately from correctness; empty directions produce no visual playback for that facing.',
        suggestedRemediation: 'Assign at least one frame to this direction if required for this animation.',
      });
      continue;
    }

    populatedCounts.push(seq.frames.length);
    totalFramesChecked += seq.frames.length;
  }

  // -------------------------------------------------------------------------
  // 2. Timing & Playback Configuration Validation
  // -------------------------------------------------------------------------
  const pb = revision.playbackConfig;
  const validLoopModes = new Set(['loop', 'once', 'ping_pong']);
  const validOrders = new Set(['forward', 'reverse']);

  if (!validLoopModes.has(pb.loopMode)) {
    pushFinding({
      ruleId: 'AQ-TIM-003',
      domain: 'timing_playback',
      severity: 'FAIL',
      directionId: null,
      frameIndex: null,
      frameId: null,
      sourceRefSummary: null,
      message: `Unsupported loopMode "${String(pb.loopMode)}".`,
      explanation: 'Playback engine supports loop, once, and ping_pong modes only.',
      suggestedRemediation: 'Select loop, once, or ping_pong in Animation Studio.',
    });
  }
  if (!validOrders.has(pb.playbackOrder)) {
    pushFinding({
      ruleId: 'AQ-TIM-003',
      domain: 'timing_playback',
      severity: 'FAIL',
      directionId: null,
      frameIndex: null,
      frameId: null,
      sourceRefSummary: null,
      message: `Unsupported playbackOrder "${String(pb.playbackOrder)}".`,
      explanation: 'Playback order must be either forward or reverse.',
      suggestedRemediation: 'Set playbackOrder to forward or reverse.',
    });
  }
  if (
    typeof pb.defaultFps !== 'number' ||
    !Number.isFinite(pb.defaultFps) ||
    pb.defaultFps <= 0 ||
    pb.defaultFps < config.minFps ||
    pb.defaultFps > config.maxFps
  ) {
    pushFinding({
      ruleId: 'AQ-TIM-002',
      domain: 'timing_playback',
      severity: 'FAIL',
      directionId: null,
      frameIndex: null,
      frameId: null,
      sourceRefSummary: null,
      message: `Invalid defaultFps (${String(pb.defaultFps)}); expected finite value within [${config.minFps}, ${config.maxFps}].`,
      explanation: 'Playback FPS must be finite, positive, and within configured QA FPS bounds.',
      suggestedRemediation: `Adjust defaultFps to between ${config.minFps} and ${config.maxFps}.`,
    });
  }
  if (
    typeof pb.defaultSpeedScale !== 'number' ||
    !Number.isFinite(pb.defaultSpeedScale) ||
    pb.defaultSpeedScale <= 0 ||
    pb.defaultSpeedScale < config.minSpeedScale ||
    pb.defaultSpeedScale > config.maxSpeedScale
  ) {
    pushFinding({
      ruleId: 'AQ-TIM-002',
      domain: 'timing_playback',
      severity: 'FAIL',
      directionId: null,
      frameIndex: null,
      frameId: null,
      sourceRefSummary: null,
      message: `Invalid defaultSpeedScale (${String(pb.defaultSpeedScale)}); expected [${config.minSpeedScale}, ${config.maxSpeedScale}].`,
      explanation: 'Playback speedScale must be positive and within configured bounds.',
      suggestedRemediation: 'Reset speedScale to 1.0 or another supported multiplier.',
    });
  }

  // Category cycle duration bounds (configurable; never automatic FAIL)
  const categoryKey = animation.customCategoryId ?? animation.category;
  const cycleBounds =
    config.categoryCycleBounds[categoryKey] ??
    config.categoryCycleBounds[animation.category] ??
    config.categoryCycleBounds.custom ?? { minMs: 60, maxMs: 15_000 };

  // -------------------------------------------------------------------------
  // 3. Per-Direction & Per-Frame Integrity, Timing, Mirroring & Alignment
  // -------------------------------------------------------------------------
  const spriteSetsReferenced = new Map<string, DirectionalSpriteSet>();
  if (revision.linkedSpriteSetId) {
    const linkedSet = snapshot.spriteSetsById[revision.linkedSpriteSetId];
    if (linkedSet) {
      spriteSetsReferenced.set(linkedSet.spriteSetId, linkedSet);
    } else {
      pushFinding({
        ruleId: 'AQ-DIR-003',
        domain: 'directional_consistency',
        severity: 'FAIL',
        directionId: null,
        frameIndex: null,
        frameId: null,
        sourceRefSummary: `spriteSet:${revision.linkedSpriteSetId}`,
        message: `Revision links to missing DirectionalSpriteSet "${revision.linkedSpriteSetId}".`,
        explanation:
          'Linked directional sprite metadata cannot be resolved from the Library settings repository.',
        suggestedRemediation:
          'Restore the missing DirectionalSpriteSet or re-link the animation in Animation Studio.',
      });
    }
  }

  for (const slot of targetDirections) {
    const seq = revision.sequences[slot.directionId];
    if (!seq || seq.frames.length === 0) continue;

    const seqLoopMode = seq.loopModeOverride ?? pb.loopMode;
    if (seq.loopModeOverride !== null && !validLoopModes.has(seq.loopModeOverride)) {
      pushFinding({
        ruleId: 'AQ-TIM-003',
        domain: 'timing_playback',
        severity: 'FAIL',
        directionId: slot.directionId,
        frameIndex: null,
        frameId: null,
        sourceRefSummary: null,
        message: `Direction "${slot.directionId}" overrides loopMode with unsupported value "${String(seq.loopModeOverride)}".`,
        explanation: 'Per-direction loopModeOverride must be loop, once, or ping_pong.',
        suggestedRemediation: 'Clear or fix the per-direction loopModeOverride.',
      });
    }

    if (
      seq.fpsOverride !== null &&
      (typeof seq.fpsOverride !== 'number' ||
        !Number.isFinite(seq.fpsOverride) ||
        seq.fpsOverride <= 0 ||
        seq.fpsOverride < config.minFps ||
        seq.fpsOverride > config.maxFps)
    ) {
      pushFinding({
        ruleId: 'AQ-TIM-002',
        domain: 'timing_playback',
        severity: 'FAIL',
        directionId: slot.directionId,
        frameIndex: null,
        frameId: null,
        sourceRefSummary: null,
        message: `Direction "${slot.directionId}" has invalid fpsOverride (${String(seq.fpsOverride)}).`,
        explanation: `Per-direction FPS must be within [${config.minFps}, ${config.maxFps}].`,
        suggestedRemediation: 'Adjust fpsOverride to a valid positive FPS.',
      });
    }

    if (
      seq.speedScaleOverride !== null &&
      (typeof seq.speedScaleOverride !== 'number' ||
        !Number.isFinite(seq.speedScaleOverride) ||
        seq.speedScaleOverride <= 0 ||
        seq.speedScaleOverride < config.minSpeedScale ||
        seq.speedScaleOverride > config.maxSpeedScale)
    ) {
      pushFinding({
        ruleId: 'AQ-TIM-002',
        domain: 'timing_playback',
        severity: 'FAIL',
        directionId: slot.directionId,
        frameIndex: null,
        frameId: null,
        sourceRefSummary: null,
        message: `Direction "${slot.directionId}" has invalid speedScaleOverride (${String(seq.speedScaleOverride)}).`,
        explanation: `Speed scale must be within [${config.minSpeedScale}, ${config.maxSpeedScale}].`,
        suggestedRemediation: 'Adjust speedScaleOverride to a positive value within range.',
      });
    }

    if (seqLoopMode === 'ping_pong' && seq.frames.length < 3) {
      pushFinding({
        ruleId: 'AQ-TIM-004',
        domain: 'timing_playback',
        severity: 'WARN',
        directionId: slot.directionId,
        frameIndex: null,
        frameId: null,
        sourceRefSummary: null,
        message: `Direction "${slot.directionId}" uses ping_pong playback with only ${seq.frames.length} frame(s).`,
        explanation:
          'Ping-pong playback produces distinct back-and-forth intermediate steps only when 3 or more frames exist.',
        suggestedRemediation: 'Add intermediate frames or switch loop mode to loop/once.',
      });
    } else if (pb.playbackOrder === 'reverse' && seq.frames.length === 1) {
      pushFinding({
        ruleId: 'AQ-TIM-004',
        domain: 'timing_playback',
        severity: 'WARN',
        directionId: slot.directionId,
        frameIndex: null,
        frameId: null,
        sourceRefSummary: null,
        message: `Direction "${slot.directionId}" uses reverse playback on a 1-frame sequence.`,
        explanation: 'Reverse order has no visible difference on single-frame sequences.',
        suggestedRemediation: 'Add frames or use forward playback order.',
      });
    }

    let sequenceDurationMs = 0;

    for (let idx = 0; idx < seq.frames.length; idx += 1) {
      const frame = seq.frames[idx];
      const refSummary = summarizeSourceRef(frame);

      // Sequence orderIndex & transform numerics
      if (frame.orderIndex !== idx) {
        pushFinding({
          ruleId: 'AQ-FRM-004',
          domain: 'frame_integrity',
          severity: 'FAIL',
          directionId: slot.directionId,
          frameIndex: idx,
          frameId: frame.frameId,
          sourceRefSummary: refSummary,
          message: `Frame #${idx + 1} (${slot.directionId}) has non-contiguous orderIndex ${frame.orderIndex} (expected ${idx}).`,
          explanation: 'Frame order indices must form a contiguous 0..N-1 sequence.',
          suggestedRemediation: 'Re-save the sequence in Animation Studio to normalize frame indices.',
        });
      }

      if (
        typeof frame.offsetX !== 'number' ||
        !Number.isFinite(frame.offsetX) ||
        typeof frame.offsetY !== 'number' ||
        !Number.isFinite(frame.offsetY) ||
        typeof frame.flipX !== 'boolean' ||
        typeof frame.flipY !== 'boolean'
      ) {
        pushFinding({
          ruleId: 'AQ-FRM-004',
          domain: 'frame_integrity',
          severity: 'FAIL',
          directionId: slot.directionId,
          frameIndex: idx,
          frameId: frame.frameId,
          sourceRefSummary: refSummary,
          message: `Frame #${idx + 1} (${slot.directionId}) contains invalid offset or flip values.`,
          explanation: 'Frame offsets must be finite numbers and flipX/flipY must be booleans.',
          suggestedRemediation: 'Fix frame offset/flip fields in Animation Studio.',
        });
      } else {
        const offsetDist = Math.hypot(frame.offsetX, frame.offsetY);
        if (offsetDist > config.maxAcceptableOffsetPx) {
          pushFinding({
            ruleId: 'AQ-ALN-004',
            domain: 'alignment',
            severity: 'MANUAL_REVIEW_REQUIRED',
            directionId: slot.directionId,
            frameIndex: idx,
            frameId: frame.frameId,
            sourceRefSummary: refSummary,
            message: `Frame #${idx + 1} (${slot.directionId}) offset (${frame.offsetX}, ${frame.offsetY}) exceeds ${config.maxAcceptableOffsetPx}px.`,
            explanation:
              'Large per-frame pixel offsets may displace the sprite unexpectedly relative to its pivot and ground baseline.',
            suggestedRemediation: 'Inspect frame alignment in Animation Showcase Studio.',
          });
        }
      }

      // Per-frame duration validation
      if (frame.durationMs !== null) {
        if (typeof frame.durationMs !== 'number' || !Number.isFinite(frame.durationMs) || frame.durationMs <= 0) {
          pushFinding({
            ruleId: 'AQ-TIM-001',
            domain: 'timing_playback',
            severity: 'FAIL',
            directionId: slot.directionId,
            frameIndex: idx,
            frameId: frame.frameId,
            sourceRefSummary: refSummary,
            message: `Frame #${idx + 1} (${slot.directionId}) has invalid durationMs (${String(frame.durationMs)}).`,
            explanation: 'Explicit frame durations must be finite and strictly greater than 0ms.',
            suggestedRemediation: 'Set a positive millisecond duration or clear to inherit sequence FPS.',
          });
        } else {
          if (
            frame.durationMs < config.minFrameDurationMs ||
            frame.durationMs > config.maxFrameDurationMs
          ) {
            pushFinding({
              ruleId: 'AQ-TIM-006',
              domain: 'timing_playback',
              severity: 'WARN',
              directionId: slot.directionId,
              frameIndex: idx,
              frameId: frame.frameId,
              sourceRefSummary: refSummary,
              message: `Frame #${idx + 1} (${slot.directionId}) duration ${frame.durationMs}ms lies outside [${config.minFrameDurationMs}ms, ${config.maxFrameDurationMs}ms].`,
              explanation:
                'Frame duration is technically valid (> 0ms) but unusually short or long compared to configured thresholds.',
              suggestedRemediation: 'Verify frame hold timing in Showcase Studio.',
            });
          }
          sequenceDurationMs += frame.durationMs;
        }
      } else if (Number.isFinite(seq.fpsOverride ?? pb.defaultFps) && (seq.fpsOverride ?? pb.defaultFps) > 0) {
        sequenceDurationMs += resolveEffectiveAnimationFrameDurationMs(frame, seq, pb);
      }

      // Source asset, version, blob integrity & PNG decode checks
      const ref = frame.sourceRef;
      const asset = snapshot.assetsById[ref.assetId];
      if (!asset) {
        pushFinding({
          ruleId: 'AQ-FRM-001',
          domain: 'frame_integrity',
          severity: 'FAIL',
          directionId: slot.directionId,
          frameIndex: idx,
          frameId: frame.frameId,
          sourceRefSummary: refSummary,
          message: `Frame #${idx + 1} (${slot.directionId}) references missing Library asset "${ref.assetId}".`,
          explanation: 'Source asset record could not be found in the SQLite Library repository.',
          suggestedRemediation: 'Replace the broken frame reference in Animation Studio.',
        });
        continue;
      }

      const ver = snapshot.versionsByKey[makeAssetVersionLookupKey(ref.assetId, ref.versionId)];
      if (!ver) {
        pushFinding({
          ruleId: 'AQ-FRM-001',
          domain: 'frame_integrity',
          severity: 'FAIL',
          directionId: slot.directionId,
          frameIndex: idx,
          frameId: frame.frameId,
          sourceRefSummary: refSummary,
          message: `Frame #${idx + 1} (${slot.directionId}) references missing immutable version "${ref.versionId}" on asset "${ref.assetId}".`,
          explanation: 'Referenced immutable AssetVersion does not exist.',
          suggestedRemediation: 'Re-select an existing immutable asset version in Animation Studio.',
        });
        continue;
      }

      if (ref.rootOriginalVersionId !== ver.versionRelationships.rootOriginalVersionId) {
        pushFinding({
          ruleId: 'AQ-PRV-002',
          domain: 'revision_provenance',
          severity: 'FAIL',
          directionId: slot.directionId,
          frameIndex: idx,
          frameId: frame.frameId,
          sourceRefSummary: refSummary,
          message: `Frame #${idx + 1} (${slot.directionId}) rootOriginalVersionId "${ref.rootOriginalVersionId}" mismatches version provenance "${ver.versionRelationships.rootOriginalVersionId}".`,
          explanation: 'Frame provenance lineage must match the immutable AssetVersion record.',
          suggestedRemediation: 'Re-resolve the frame reference in Animation Studio.',
        });
      }

      if (ref.sourceBlobSha256 !== ver.versionRelationships.sourceBlobSha256) {
        pushFinding({
          ruleId: 'AQ-FRM-002',
          domain: 'frame_integrity',
          severity: 'FAIL',
          directionId: slot.directionId,
          frameIndex: idx,
          frameId: frame.frameId,
          sourceRefSummary: refSummary,
          message: `Frame #${idx + 1} (${slot.directionId}) blob SHA-256 mismatch against immutable version "${ref.versionId}".`,
          explanation: 'Frame sourceBlobSha256 does not match the digest stored on the immutable version.',
          suggestedRemediation: 'Re-bind the frame to the canonical version.',
        });
      } else {
        const blobCheck = snapshot.blobIntegrityBySha[ref.sourceBlobSha256];
        if (!blobCheck || !blobCheck.exists) {
          pushFinding({
            ruleId: 'AQ-FRM-002',
            domain: 'frame_integrity',
            severity: 'FAIL',
            directionId: slot.directionId,
            frameIndex: idx,
            frameId: frame.frameId,
            sourceRefSummary: refSummary,
            message: `Frame #${idx + 1} (${slot.directionId}) source blob "${ref.sourceBlobSha256}" is missing from blob storage.`,
            explanation: 'Content-addressed PNG blob file could not be found on disk.',
            suggestedRemediation: 'Restore missing blobs from an encrypted .rpgsave backup.',
          });
        } else if (!blobCheck.valid) {
          pushFinding({
            ruleId: 'AQ-FRM-002',
            domain: 'frame_integrity',
            severity: 'FAIL',
            directionId: slot.directionId,
            frameIndex: idx,
            frameId: frame.frameId,
            sourceRefSummary: refSummary,
            message: `Frame #${idx + 1} (${slot.directionId}) source blob "${ref.sourceBlobSha256}" failed SHA-256 integrity verification (actual: ${blobCheck.actualSha256 ?? 'unknown'}).`,
            explanation: 'Stored blob bytes are corrupted or tampered compared to their SHA-256 address.',
            suggestedRemediation: 'Restore intact blobs from an encrypted .rpgsave archive.',
          });
        }
      }

      // Dimension & sourceRegion checks against version metrics & decoded PNG
      const versionDims = ver.metrics.originalSourceDimensions;
      const decodedPng = snapshot.decodedPngBySha[ref.sourceBlobSha256];
      if (config.verifyBlobBytesIntegrity && decodedPng) {
        if (!decodedPng.decodeOk) {
          pushFinding({
            ruleId: 'AQ-FRM-005',
            domain: 'frame_integrity',
            severity: 'FAIL',
            directionId: slot.directionId,
            frameIndex: idx,
            frameId: frame.frameId,
            sourceRefSummary: refSummary,
            message: `Frame #${idx + 1} (${slot.directionId}) PNG failed decode: ${decodedPng.decodeError ?? 'corrupt PNG stream'}.`,
            explanation: 'Stored bytes are not a valid decodable 8-bit PNG image.',
            suggestedRemediation: 'Replace corrupted asset version or restore from backup.',
          });
        } else if (
          decodedPng.width !== versionDims.width ||
          decodedPng.height !== versionDims.height
        ) {
          pushFinding({
            ruleId: 'AQ-FRM-005',
            domain: 'frame_integrity',
            severity: 'FAIL',
            directionId: slot.directionId,
            frameIndex: idx,
            frameId: frame.frameId,
            sourceRefSummary: refSummary,
            message: `Frame #${idx + 1} (${slot.directionId}) decoded PNG dimensions (${decodedPng.width}x${decodedPng.height}) mismatch version metadata (${versionDims.width}x${versionDims.height}).`,
            explanation: 'PNG image dimensions do not match immutable version metadata.',
            suggestedRemediation: 'Inspect asset integrity in Artwork Studio.',
          });
        }
      }

      if (
        ref.naturalDimensions.width !== versionDims.width ||
        ref.naturalDimensions.height !== versionDims.height
      ) {
        pushFinding({
          ruleId: 'AQ-FRM-005',
          domain: 'frame_integrity',
          severity: 'FAIL',
          directionId: slot.directionId,
          frameIndex: idx,
          frameId: frame.frameId,
          sourceRefSummary: refSummary,
          message: `Frame #${idx + 1} (${slot.directionId}) naturalDimensions (${ref.naturalDimensions.width}x${ref.naturalDimensions.height}) mismatch version dimensions (${versionDims.width}x${versionDims.height}).`,
          explanation: 'Stored frame dimension metadata does not match the referenced Library version.',
          suggestedRemediation: 'Re-resolve the frame reference in Animation Studio.',
        });
      }

      if (ref.sourceRegion) {
        const r = ref.sourceRegion;
        if (
          !Number.isInteger(r.x) ||
          !Number.isInteger(r.y) ||
          !Number.isInteger(r.width) ||
          !Number.isInteger(r.height) ||
          r.x < 0 ||
          r.y < 0 ||
          r.width <= 0 ||
          r.height <= 0 ||
          r.x + r.width > versionDims.width ||
          r.y + r.height > versionDims.height
        ) {
          pushFinding({
            ruleId: 'AQ-FRM-003',
            domain: 'frame_integrity',
            severity: 'FAIL',
            directionId: slot.directionId,
            frameIndex: idx,
            frameId: frame.frameId,
            sourceRefSummary: refSummary,
            message: `Frame #${idx + 1} (${slot.directionId}) sourceRegion (${r.x},${r.y} ${r.width}x${r.height}) is out of bounds for ${versionDims.width}x${versionDims.height}.`,
            explanation: 'Cropped source region must have positive integer size inside source image bounds.',
            suggestedRemediation: 'Update the frame sourceRegion coordinates in Animation Studio.',
          });
        } else if (decodedPng?.decodeOk && decodedPng.regionAlphaByKey) {
          const stats = decodedPng.regionAlphaByKey[makeRegionAlphaLookupKey(r)];
          if (stats && stats.opaquePixels === 0 && stats.semiTransparentPixels === 0) {
            pushFinding({
              ruleId: 'AQ-FRM-005',
              domain: 'frame_integrity',
              severity: 'WARN',
              directionId: slot.directionId,
              frameIndex: idx,
              frameId: frame.frameId,
              sourceRefSummary: refSummary,
              message: `Frame #${idx + 1} (${slot.directionId}) sourceRegion contains 0 visible pixels (100% transparent).`,
              explanation:
                'The cropped region decodes cleanly but has zero non-transparent pixels, which may indicate a mis-aligned crop box.',
              suggestedRemediation: 'Verify the crop rectangle in Animation Showcase Studio.',
            });
          }
        }
      } else if (decodedPng?.decodeOk && decodedPng.regionAlphaByKey) {
        const stats = decodedPng.regionAlphaByKey['FULL'];
        if (stats && stats.opaquePixels === 0 && stats.semiTransparentPixels === 0) {
          pushFinding({
            ruleId: 'AQ-FRM-005',
            domain: 'frame_integrity',
            severity: 'WARN',
            directionId: slot.directionId,
            frameIndex: idx,
            frameId: frame.frameId,
            sourceRefSummary: refSummary,
            message: `Frame #${idx + 1} (${slot.directionId}) source image has 0 visible pixels (fully transparent).`,
            explanation: 'Full PNG image contains only alpha=0 pixels.',
            suggestedRemediation: 'Inspect source artwork in Artwork Studio.',
          });
        }
      }

      // Directional sprite reference & mirror consistency
      if (ref.refKind === 'directional_sprite') {
        const spriteSet = snapshot.spriteSetsById[ref.spriteSetId];
        if (!spriteSet) {
          pushFinding({
            ruleId: 'AQ-DIR-003',
            domain: 'directional_consistency',
            severity: 'FAIL',
            directionId: slot.directionId,
            frameIndex: idx,
            frameId: frame.frameId,
            sourceRefSummary: refSummary,
            message: `Frame #${idx + 1} (${slot.directionId}) references missing DirectionalSpriteSet "${ref.spriteSetId}".`,
            explanation: 'Referenced M4 Stage 1 DirectionalSpriteSet no longer exists in Library settings.',
            suggestedRemediation: 'Restore the DirectionalSpriteSet or re-assign frames.',
          });
        } else {
          spriteSetsReferenced.set(spriteSet.spriteSetId, spriteSet);
          const entry = spriteSet.directions[ref.directionId];
          if (!entry) {
            pushFinding({
              ruleId: 'AQ-DIR-003',
              domain: 'directional_consistency',
              severity: 'FAIL',
              directionId: slot.directionId,
              frameIndex: idx,
              frameId: frame.frameId,
              sourceRefSummary: refSummary,
              message: `DirectionalSpriteSet "${spriteSet.title}" does not declare direction "${ref.directionId}".`,
              explanation: 'Frame references a direction slot missing from the DirectionalSpriteSet.',
              suggestedRemediation: 'Update the frame direction reference or sprite set scheme.',
            });
          } else {
            if (!entry.available) {
              pushFinding({
                ruleId: 'AQ-DIR-003',
                domain: 'directional_consistency',
                severity: 'FAIL',
                directionId: slot.directionId,
                frameIndex: idx,
                frameId: frame.frameId,
                sourceRefSummary: refSummary,
                message: `DirectionalSpriteSet "${spriteSet.title}" marks direction "${ref.directionId}" as unavailable.`,
                explanation: 'Unavailable directional sprite entries cannot back animation frames.',
                suggestedRemediation: 'Mark direction available in Directional Sprites or swap frame source.',
              });
            }
            const display = resolveDirectionalArtworkForDisplay(spriteSet, ref.directionId);
            if (!display.resolvedArtworkRef) {
              pushFinding({
                ruleId: 'AQ-DIR-003',
                domain: 'directional_consistency',
                severity: 'FAIL',
                directionId: slot.directionId,
                frameIndex: idx,
                frameId: frame.frameId,
                sourceRefSummary: refSummary,
                message: `DirectionalSpriteSet "${spriteSet.title}" has no resolved artwork for direction "${ref.directionId}".`,
                explanation:
                  'Neither direct artwork nor a valid mirrored source direction is present.',
                suggestedRemediation: 'Assign artwork or configure valid mirroring in Directional Sprites.',
              });
            } else {
              const expectedFlipX =
                display.isMirrored && display.axis === 'horizontal'
                  ? !entry.transform.flipX
                  : entry.transform.flipX;
              const expectedFlipY =
                display.isMirrored && display.axis === 'vertical'
                  ? !entry.transform.flipY
                  : entry.transform.flipY;
              if (ref.inheritedFlipX !== expectedFlipX || ref.inheritedFlipY !== expectedFlipY) {
                pushFinding({
                  ruleId: 'AQ-DIR-003',
                  domain: 'directional_consistency',
                  severity: 'FAIL',
                  directionId: slot.directionId,
                  frameIndex: idx,
                  frameId: frame.frameId,
                  sourceRefSummary: refSummary,
                  message: `Frame #${idx + 1} (${slot.directionId}) inherited flip (${String(ref.inheritedFlipX)},${String(ref.inheritedFlipY)}) mismatches DirectionalSpriteSet "${spriteSet.title}" (${String(expectedFlipX)},${String(expectedFlipY)}).`,
                  explanation: 'Mirrored/transform flip inheritance is out of sync with the referenced sprite set.',
                  suggestedRemediation: 'Re-resolve the directional sprite frame reference.',
                });
              }
            }
          }

          if (ref.spriteRevision < spriteSet.currentRevision) {
            pushFinding({
              ruleId: 'AQ-DIR-004',
              domain: 'directional_consistency',
              severity: 'WARN',
              directionId: slot.directionId,
              frameIndex: idx,
              frameId: frame.frameId,
              sourceRefSummary: refSummary,
              message: `Frame #${idx + 1} (${slot.directionId}) references DirectionalSpriteSet rev ${ref.spriteRevision}, while current revision is rev ${spriteSet.currentRevision}.`,
              explanation:
                'Immutable frame references older sprite revision intentionally; review if newer directional sprite updates should be adopted.',
              suggestedRemediation: 'Update frame link in Animation Studio if newer sprite revision is desired.',
            });
          }
        }
      }
    }

    // Check cycle duration against configurable category bounds (never automatic FAIL)
    if (sequenceDurationMs < cycleBounds.minMs || sequenceDurationMs > cycleBounds.maxMs) {
      pushFinding({
        ruleId: 'AQ-TIM-005',
        domain: 'timing_playback',
        severity: 'MANUAL_REVIEW_REQUIRED',
        directionId: slot.directionId,
        frameIndex: null,
        frameId: null,
        sourceRefSummary: null,
        message: `Direction "${slot.directionId}" cycle duration (${sequenceDurationMs}ms) is outside configured "${animation.customCategoryLabel ?? animation.category}" bounds [${cycleBounds.minMs}ms, ${cycleBounds.maxMs}ms].`,
        explanation:
          'Cycle timing may be intentional for this animation style, so it is flagged for human review rather than automatic failure.',
        suggestedRemediation:
          'Verify timing in Showcase Studio or adjust category cycle bounds in Animation QA config.',
      });
    }
  }

  // -------------------------------------------------------------------------
  // 4. Mirroring Policy & Alignment Validation across Linked Sprite Sets
  // -------------------------------------------------------------------------
  if (spriteSetsReferenced.size === 0) {
    if (config.warnOnMissingAlignmentMetadata) {
      pushFinding({
        ruleId: 'AQ-ALN-002',
        domain: 'alignment',
        severity: 'WARN',
        directionId: null,
        frameIndex: null,
        frameId: null,
        sourceRefSummary: null,
        message: 'Animation has no linked DirectionalSpriteSet alignment metadata (pivot, baseline, anchors unset).',
        explanation:
          'Optional alignment metadata is not attached; missing pivot/baseline/anchors are never inferred from image dimensions.',
        suggestedRemediation:
          'Link a DirectionalSpriteSet with pivot/baseline metadata if ground-contact alignment is required.',
      });
    }
  } else {
    for (const spriteSet of spriteSetsReferenced.values()) {
      const mirrorReport = validateSpriteSetMirroring(spriteSet);
      for (const issue of mirrorReport.issues) {
        if (
          scopeMode === 'single_direction' &&
          validatedDirectionId &&
          issue.directionId !== validatedDirectionId
        ) {
          continue;
        }
        pushFinding({
          ruleId: 'AQ-DIR-003',
          domain: 'directional_consistency',
          severity: 'FAIL',
          directionId: issue.directionId,
          frameIndex: null,
          frameId: null,
          sourceRefSummary: `spriteSet:${spriteSet.spriteSetId}`,
          message: issue.message,
          explanation: `Mirroring validation failure (${issue.code}) on linked DirectionalSpriteSet "${spriteSet.title}".`,
          suggestedRemediation: 'Fix mirroring policy or source direction assignment in Directional Sprites.',
        });
      }

      // Numeric validity of base pivot/baseline/anchors
      if (
        spriteSet.pivot &&
        (!Number.isFinite(spriteSet.pivot.x) || !Number.isFinite(spriteSet.pivot.y))
      ) {
        pushFinding({
          ruleId: 'AQ-ALN-001',
          domain: 'alignment',
          severity: 'FAIL',
          directionId: null,
          frameIndex: null,
          frameId: null,
          sourceRefSummary: `spriteSet:${spriteSet.spriteSetId}`,
          message: `DirectionalSpriteSet "${spriteSet.title}" has non-finite pivot coordinates.`,
          explanation: 'Pivot X and Y must be finite numeric values.',
          suggestedRemediation: 'Correct pivot coordinates in Directional Sprites.',
        });
      }
      if (
        spriteSet.baseline &&
        (!Number.isFinite(spriteSet.baseline.groundContactY) ||
          (spriteSet.baseline.groundContactX !== null &&
            !Number.isFinite(spriteSet.baseline.groundContactX)))
      ) {
        pushFinding({
          ruleId: 'AQ-ALN-001',
          domain: 'alignment',
          severity: 'FAIL',
          directionId: null,
          frameIndex: null,
          frameId: null,
          sourceRefSummary: `spriteSet:${spriteSet.spriteSetId}`,
          message: `DirectionalSpriteSet "${spriteSet.title}" has non-finite baseline coordinates.`,
          explanation: 'Baseline groundContactY and optional groundContactX must be finite numbers.',
          suggestedRemediation: 'Correct baseline metadata in Directional Sprites.',
        });
      }

      if (config.warnOnMissingAlignmentMetadata) {
        const missingFields: string[] = [];
        if (!spriteSet.pivot) missingFields.push('pivot');
        if (!spriteSet.baseline) missingFields.push('baseline');
        if (spriteSet.anchors.length === 0) missingFields.push('anchors');
        if (missingFields.length > 0) {
          pushFinding({
            ruleId: 'AQ-ALN-002',
            domain: 'alignment',
            severity: 'WARN',
            directionId: null,
            frameIndex: null,
            frameId: null,
            sourceRefSummary: `spriteSet:${spriteSet.spriteSetId}`,
            message: `DirectionalSpriteSet "${spriteSet.title}" omits optional alignment fields: ${missingFields.join(', ')}.`,
            explanation:
              'Missing alignment fields are reported as advisory warnings and are never inferred from image dimensions.',
            suggestedRemediation: `Configure ${missingFields.join(', ')} in Directional Sprites if needed.`,
          });
        }
      }

      // Evaluate directional alignment consistency across validated directions
      const groundYValues: Array<{ directionId: string; y: number }> = [];
      const pivotValues: Array<{ directionId: string; x: number; y: number }> = [];
      const refDims = spriteSet.coordinateSystem.referenceFrameDimensions;

      for (const slot of targetDirections) {
        const entry = spriteSet.directions[slot.directionId];
        if (entry) {
          const t = entry.transform;
          if (
            !Number.isFinite(t.offsetX) ||
            !Number.isFinite(t.offsetY) ||
            !Number.isFinite(t.scaleX) ||
            t.scaleX <= 0 ||
            !Number.isFinite(t.scaleY) ||
            t.scaleY <= 0 ||
            !Number.isFinite(t.rotationDeg)
          ) {
            pushFinding({
              ruleId: 'AQ-ALN-001',
              domain: 'alignment',
              severity: 'FAIL',
              directionId: slot.directionId,
              frameIndex: null,
              frameId: null,
              sourceRefSummary: `spriteSet:${spriteSet.spriteSetId}`,
              message: `Direction "${slot.directionId}" on "${spriteSet.title}" has invalid numeric transform values.`,
              explanation: 'Transform scale must be positive and all transform fields must be finite.',
              suggestedRemediation: 'Reset or correct directional transform values.',
            });
          } else if (t.scaleX !== 1 || t.scaleY !== 1 || t.rotationDeg !== 0) {
            pushFinding({
              ruleId: 'AQ-ALN-004',
              domain: 'alignment',
              severity: 'MANUAL_REVIEW_REQUIRED',
              directionId: slot.directionId,
              frameIndex: null,
              frameId: null,
              sourceRefSummary: `spriteSet:${spriteSet.spriteSetId}`,
              message: `Direction "${slot.directionId}" applies non-identity scale (${t.scaleX}, ${t.scaleY}) or rotation (${t.rotationDeg}deg).`,
              explanation:
                'Scaling or rotating pixel-art sprites can introduce resampling artifacts that require visual inspection.',
              suggestedRemediation: 'Inspect rendered frames in Showcase Studio.',
            });
          }

          if (entry.alignmentOverride) {
            const ov = entry.alignmentOverride;
            if (!Number.isFinite(ov.dx) || !Number.isFinite(ov.dy)) {
              pushFinding({
                ruleId: 'AQ-ALN-001',
                domain: 'alignment',
                severity: 'FAIL',
                directionId: slot.directionId,
                frameIndex: null,
                frameId: null,
                sourceRefSummary: `spriteSet:${spriteSet.spriteSetId}`,
                message: `Direction "${slot.directionId}" alignmentOverride has non-finite dx/dy.`,
                explanation: 'Alignment override offsets must be finite numbers.',
                suggestedRemediation: 'Fix alignmentOverride in Directional Sprites.',
              });
            }
          }
        }

        const effective = resolveEffectiveAlignment(spriteSet, slot.directionId);
        if (effective.groundContactY !== null && Number.isFinite(effective.groundContactY)) {
          groundYValues.push({
            directionId: slot.directionId,
            y: effective.groundContactY + effective.alignmentDelta.dy,
          });
        }
        if (effective.pivot && Number.isFinite(effective.pivot.x) && Number.isFinite(effective.pivot.y)) {
          pivotValues.push({
            directionId: slot.directionId,
            x: effective.pivot.x + effective.alignmentDelta.dx,
            y: effective.pivot.y + effective.alignmentDelta.dy,
          });
        }

        for (const anchor of spriteSet.anchors) {
          const resolvedAnchor = resolveAnchorForDirection(spriteSet, anchor, slot.directionId);
          if (
            !Number.isFinite(resolvedAnchor.spriteLocalPosition.x) ||
            !Number.isFinite(resolvedAnchor.spriteLocalPosition.y)
          ) {
            pushFinding({
              ruleId: 'AQ-ALN-001',
              domain: 'alignment',
              severity: 'FAIL',
              directionId: slot.directionId,
              frameIndex: null,
              frameId: null,
              sourceRefSummary: `anchor:${anchor.name}`,
              message: `Anchor "${anchor.name}" (${slot.directionId}) has non-finite coordinates.`,
              explanation: 'Anchor coordinates must be finite numeric values.',
              suggestedRemediation: 'Correct anchor coordinates in Directional Sprites.',
            });
          } else if (
            refDims &&
            (resolvedAnchor.spriteLocalPosition.x < -config.maxAcceptableOffsetPx ||
              resolvedAnchor.spriteLocalPosition.y < -config.maxAcceptableOffsetPx ||
              resolvedAnchor.spriteLocalPosition.x > refDims.width + config.maxAcceptableOffsetPx ||
              resolvedAnchor.spriteLocalPosition.y > refDims.height + config.maxAcceptableOffsetPx)
          ) {
            pushFinding({
              ruleId: 'AQ-ALN-005',
              domain: 'alignment',
              severity: 'MANUAL_REVIEW_REQUIRED',
              directionId: slot.directionId,
              frameIndex: null,
              frameId: null,
              sourceRefSummary: `anchor:${anchor.name}`,
              message: `Anchor "${anchor.name}" (${slot.directionId}) at (${resolvedAnchor.spriteLocalPosition.x}, ${resolvedAnchor.spriteLocalPosition.y}) lies far outside reference frame (${refDims.width}x${refDims.height}).`,
              explanation: 'Anchor position falls outside expected frame tolerance.',
              suggestedRemediation: 'Inspect anchor placement in Showcase Studio.',
            });
          } else if (!resolvedAnchor.visible && resolvedAnchor.isDirectionOverride) {
            pushFinding({
              ruleId: 'AQ-ALN-005',
              domain: 'alignment',
              severity: 'WARN',
              directionId: slot.directionId,
              frameIndex: null,
              frameId: null,
              sourceRefSummary: `anchor:${anchor.name}`,
              message: `Anchor "${anchor.name}" is explicitly hidden in direction "${slot.directionId}".`,
              explanation: 'Directional anchor override hides this attachment point for this facing.',
              suggestedRemediation: 'Confirm hidden state is intended for attached equipment/VFX.',
            });
          }
        }
      }

      if (groundYValues.length >= 2) {
        const minY = Math.min(...groundYValues.map((g) => g.y));
        const maxY = Math.max(...groundYValues.map((g) => g.y));
        if (maxY - minY > config.maxBaselineDeviationPx) {
          pushFinding({
            ruleId: 'AQ-ALN-003',
            domain: 'alignment',
            severity: 'MANUAL_REVIEW_REQUIRED',
            directionId: null,
            frameIndex: null,
            frameId: null,
            sourceRefSummary: `spriteSet:${spriteSet.spriteSetId}`,
            message: `Effective ground-contact baseline varies by ${(maxY - minY).toFixed(1)}px across directions (threshold: ${config.maxBaselineDeviationPx}px).`,
            explanation:
              'Ground contact baseline differs substantially between directions, which may cause vertical foot popping on rotation.',
            suggestedRemediation: 'Inspect baseline overrides across directions in Showcase Studio.',
          });
        }
      }

      if (pivotValues.length >= 2) {
        for (let i = 1; i < pivotValues.length; i += 1) {
          const a = pivotValues[i - 1];
          const b = pivotValues[i];
          const dist = Math.hypot(b.x - a.x, b.y - a.y);
          if (dist > config.maxPivotStepJumpPx) {
            pushFinding({
              ruleId: 'AQ-ALN-003',
              domain: 'alignment',
              severity: 'MANUAL_REVIEW_REQUIRED',
              directionId: b.directionId,
              frameIndex: null,
              frameId: null,
              sourceRefSummary: `spriteSet:${spriteSet.spriteSetId}`,
              message: `Effective pivot jumps ${dist.toFixed(1)}px between "${a.directionId}" and "${b.directionId}" (threshold: ${config.maxPivotStepJumpPx}px).`,
              explanation: 'Large directional pivot offset discontinuities can shift sprite anchoring.',
              suggestedRemediation: 'Review directional alignment overrides.',
            });
          }
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // 5. Revision History & Provenance Chain Validation
  // -------------------------------------------------------------------------
  const seenRevIds = new Set<string>();
  const expectedRevisionCount = animation.revisions.length;
  for (let i = 0; i < expectedRevisionCount; i += 1) {
    const revItem = animation.revisions[i];
    if (seenRevIds.has(revItem.revisionId)) {
      pushFinding({
        ruleId: 'AQ-PRV-001',
        domain: 'revision_provenance',
        severity: 'FAIL',
        directionId: null,
        frameIndex: null,
        frameId: null,
        sourceRefSummary: revItem.revisionId,
        message: `Duplicate revisionId "${revItem.revisionId}" detected in animation revision history.`,
        explanation: 'Every immutable animation revision must have a unique identifier.',
        suggestedRemediation: 'Audit animation record integrity before exporting.',
      });
    }
    seenRevIds.add(revItem.revisionId);

    if (revItem.revisionNumber !== i + 1) {
      pushFinding({
        ruleId: 'AQ-PRV-001',
        domain: 'revision_provenance',
        severity: 'FAIL',
        directionId: null,
        frameIndex: null,
        frameId: null,
        sourceRefSummary: revItem.revisionId,
        message: `Revision "${revItem.revisionId}" has non-sequential revisionNumber ${revItem.revisionNumber} (expected ${i + 1}).`,
        explanation: 'Immutable revision numbers must increase contiguously from 1.',
        suggestedRemediation: 'Audit revision history storage.',
      });
    }

    if (i > 0 && revItem.parentRevisionId && !seenRevIds.has(revItem.parentRevisionId)) {
      pushFinding({
        ruleId: 'AQ-PRV-001',
        domain: 'revision_provenance',
        severity: 'FAIL',
        directionId: null,
        frameIndex: null,
        frameId: null,
        sourceRefSummary: revItem.revisionId,
        message: `Revision ${revItem.revisionNumber} references unknown or future parentRevisionId "${revItem.parentRevisionId}".`,
        explanation: 'Parent revision lineage must reference an earlier immutable revision in the same animation.',
        suggestedRemediation: 'Inspect revision lineage.',
      });
    }
  }

  // Check referencedSources table consistency on validated revision
  const expectedRefCount = Object.values(revision.sequences).reduce(
    (sum, s) => sum + s.frames.length,
    0,
  );
  if (revision.referencedSources.length !== expectedRefCount) {
    pushFinding({
      ruleId: 'AQ-PRV-002',
      domain: 'revision_provenance',
      severity: 'WARN',
      directionId: null,
      frameIndex: null,
      frameId: null,
      sourceRefSummary: revision.revisionId,
      message: `Revision referencedSources summary count (${revision.referencedSources.length}) differs from sequence frame count (${expectedRefCount}).`,
      explanation: 'Summary reference list is out of sync with frame sequences.',
      suggestedRemediation: 'Save a new revision to refresh referencedSources metadata.',
    });
  }

  if (!animation.provenance.authorId || animation.provenance.authorId.trim().length === 0) {
    pushFinding({
      ruleId: 'AQ-PRV-003',
      domain: 'revision_provenance',
      severity: 'WARN',
      directionId: null,
      frameIndex: null,
      frameId: null,
      sourceRefSummary: animation.animationId,
      message: 'Animation provenance record is missing an authorId.',
      explanation: 'Provenance attribution helps track authorship across milestones.',
      suggestedRemediation: 'Ensure authorId is populated when saving new revisions.',
    });
  }

  // Emit explicit PASS domain summaries for every domain without findings
  const domains: AnimationQADomain[] = [
    'frame_integrity',
    'timing_playback',
    'directional_consistency',
    'alignment',
    'revision_provenance',
  ];
  const domainPassRules: Record<AnimationQADomain, { ruleId: string; message: string }> = {
    frame_integrity: {
      ruleId: 'AQ-FRM-001',
      message: 'All checked frame references, source regions, and blob integrity checks passed.',
    },
    timing_playback: {
      ruleId: 'AQ-TIM-002',
      message: 'All checked frame durations, FPS, loop settings, and cycle bounds passed.',
    },
    directional_consistency: {
      ruleId: 'AQ-DIR-001',
      message: 'Direction scheme, sequence coverage, and mirroring checks passed.',
    },
    alignment: {
      ruleId: 'AQ-ALN-001',
      message: 'Available directional alignment, baseline, pivot, and anchor checks passed.',
    },
    revision_provenance: {
      ruleId: 'AQ-PRV-001',
      message: 'Immutable revision numbering, parent lineage, and provenance checks passed.',
    },
  };

  for (const domain of domains) {
    const hasNonPass = results.some((r) => r.domain === domain && r.severity !== 'PASS');
    if (!hasNonPass) {
      results.push({
        ruleId: domainPassRules[domain].ruleId,
        domain,
        severity: 'PASS',
        blocking: false,
        directionId: scopeMode === 'single_direction' ? validatedDirectionId : null,
        frameIndex: null,
        frameId: null,
        sourceRefSummary: null,
        message: domainPassRules[domain].message,
        explanation: 'All deterministic rules in this domain completed without warnings or failures.',
        suggestedRemediation: '',
        manualReviewRequired: false,
      });
    }
  }

  const counts = {
    pass: results.filter((r) => r.severity === 'PASS').length,
    warn: results.filter((r) => r.severity === 'WARN').length,
    manualReviewRequired: results.filter((r) => r.severity === 'MANUAL_REVIEW_REQUIRED').length,
    fail: results.filter((r) => r.severity === 'FAIL').length,
  };

  let overallResult: AnimationQAOverallResult = 'PASS';
  if (counts.fail > 0) {
    overallResult = 'FAIL';
  } else if (counts.manualReviewRequired > 0) {
    overallResult = 'MANUAL_REVIEW_REQUIRED';
  } else if (counts.warn > 0) {
    overallResult = 'WARN';
  }

  const variableFrameCountsDetected = new Set(populatedCounts).size > 1;
  const coverageSummary: AnimationQACoverageSummary = {
    schemeKind: revision.directionScheme.schemeKind,
    totalDirections: targetDirections.length,
    populatedDirections: populatedCounts.length,
    emptyDirections,
    missingDirections,
    variableFrameCountsDetected,
    totalFramesChecked,
  };

  // Preserve unused rawCoverage reference intentionally unused warning free:
  void rawCoverage;

  const summary = `QA ${overallResult} (${ANIMATION_QA_VALIDATOR_VERSION}): ${counts.fail} fail, ${counts.manualReviewRequired} manual review, ${counts.warn} warn across ${totalFramesChecked} frame(s).`;

  return {
    validationId: snapshot.validationId,
    animationId: animation.animationId,
    animationTitle: animation.title,
    revisionId: revision.revisionId,
    revisionNumber: revision.revisionNumber,
    scopeMode,
    validatedDirectionId: scopeMode === 'single_direction' ? validatedDirectionId : null,
    validatorVersion: ANIMATION_QA_VALIDATOR_VERSION,
    validatedAt: snapshot.validatedAt,
    overallResult,
    editorialApprovalModified: false,
    runtimeCompatibilityModified: false,
    configUsed: config,
    coverageSummary,
    counts,
    ruleResults: results,
    summary,
  };
}
