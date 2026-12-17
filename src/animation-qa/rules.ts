import type { AnimationQARuleDefinition } from './types.ts';

export const ANIMATION_QA_RULE_CATALOG: AnimationQARuleDefinition[] = [
  // 1. Frame Integrity
  {
    ruleId: 'AQ-FRM-001',
    domain: 'frame_integrity',
    title: 'Frame Source Asset & Version Integrity',
    description:
      'Checks that every frame references an existing Universal RPG Asset Library asset and immutable version.',
    defaultSeverity: 'FAIL',
    blocking: true,
  },
  {
    ruleId: 'AQ-FRM-002',
    domain: 'frame_integrity',
    title: 'Blob Existence & SHA-256 Digest Verification',
    description:
      'Verifies that referenced immutable PNG blobs exist in local storage, match expected SHA-256 digests, and pass byte integrity checks.',
    defaultSeverity: 'FAIL',
    blocking: true,
  },
  {
    ruleId: 'AQ-FRM-003',
    domain: 'frame_integrity',
    title: 'Source Region Bounds Check',
    description:
      'Validates that optional sourceRegion crops have positive dimensions and lie strictly within the natural image dimensions.',
    defaultSeverity: 'FAIL',
    blocking: true,
  },
  {
    ruleId: 'AQ-FRM-004',
    domain: 'frame_integrity',
    title: 'Frame Sequence Ordering & Transform Numerics',
    description:
      'Validates contiguous sequence order indices and finite numeric frame offsets and boolean flip flags.',
    defaultSeverity: 'FAIL',
    blocking: true,
  },
  {
    ruleId: 'AQ-FRM-005',
    domain: 'frame_integrity',
    title: 'PNG Dimensions & Transparency Inspection',
    description:
      'Verifies decoded PNG header dimensions match stored naturalDimensions and inspects cropped frame transparency metadata.',
    defaultSeverity: 'WARN',
    blocking: false,
  },

  // 2. Timing & Playback
  {
    ruleId: 'AQ-TIM-001',
    domain: 'timing_playback',
    title: 'Frame Duration Validity',
    description:
      'Rejects zero, negative, or non-finite frame duration overrides.',
    defaultSeverity: 'FAIL',
    blocking: true,
  },
  {
    ruleId: 'AQ-TIM-002',
    domain: 'timing_playback',
    title: 'FPS & Speed Scale Configuration',
    description:
      'Validates finite positive FPS and speedScale values against configured min/max QA thresholds.',
    defaultSeverity: 'FAIL',
    blocking: true,
  },
  {
    ruleId: 'AQ-TIM-003',
    domain: 'timing_playback',
    title: 'Loop Mode & Playback Order Validity',
    description:
      'Ensures loopMode (loop/once/ping_pong) and playbackOrder (forward/reverse) are valid and supported.',
    defaultSeverity: 'FAIL',
    blocking: true,
  },
  {
    ruleId: 'AQ-TIM-004',
    domain: 'timing_playback',
    title: 'Ping-Pong & Reverse Sequence Structure',
    description:
      'Checks whether ping_pong or reverse playback operates on sufficient frames to express directional return motion.',
    defaultSeverity: 'WARN',
    blocking: false,
  },
  {
    ruleId: 'AQ-TIM-005',
    domain: 'timing_playback',
    title: 'Category Cycle Duration Bounds',
    description:
      'Flags unusually short or long cycle durations relative to configurable category cycle bounds for human review.',
    defaultSeverity: 'MANUAL_REVIEW_REQUIRED',
    blocking: false,
  },
  {
    ruleId: 'AQ-TIM-006',
    domain: 'timing_playback',
    title: 'Per-Frame Duration Extremes',
    description:
      'Flags individual frame durations outside configured minFrameDurationMs/maxFrameDurationMs bounds.',
    defaultSeverity: 'WARN',
    blocking: false,
  },

  // 3. Directional Consistency
  {
    ruleId: 'AQ-DIR-001',
    domain: 'directional_consistency',
    title: 'Direction Scheme & Identifier Consistency',
    description:
      'Validates the configured 2_dir/4_dir/8_dir/none/custom direction scheme, unique IDs, sort ordering, and undeclared sequence keys.',
    defaultSeverity: 'FAIL',
    blocking: true,
  },
  {
    ruleId: 'AQ-DIR-002',
    domain: 'directional_consistency',
    title: 'Directional Sequence Coverage',
    description:
      'Reports missing or empty directional sequences separately from correctness while explicitly allowing variable frame counts across directions.',
    defaultSeverity: 'WARN',
    blocking: false,
  },
  {
    ruleId: 'AQ-DIR-003',
    domain: 'directional_consistency',
    title: 'Directional Sprite Mirroring & Reference Integrity',
    description:
      'Verifies linked DirectionalSpriteSet existence, direction availability, mirroring policy compliance, and flip inheritance consistency.',
    defaultSeverity: 'FAIL',
    blocking: true,
  },
  {
    ruleId: 'AQ-DIR-004',
    domain: 'directional_consistency',
    title: 'Directional Sprite Revision Currency',
    description:
      'Advises when a frame references an older DirectionalSpriteSet revision than the current revision.',
    defaultSeverity: 'WARN',
    blocking: false,
  },

  // 4. Alignment & Anchors
  {
    ruleId: 'AQ-ALN-001',
    domain: 'alignment',
    title: 'Alignment Metadata Numeric Validity',
    description:
      'Checks pivot, baseline, alignment offsets, scale, rotation, and anchor coordinates for invalid numeric values.',
    defaultSeverity: 'FAIL',
    blocking: true,
  },
  {
    ruleId: 'AQ-ALN-002',
    domain: 'alignment',
    title: 'Optional Alignment Metadata Presence',
    description:
      'Advises when pivot, baseline, or anchors are unset without ever inferring values from image dimensions.',
    defaultSeverity: 'WARN',
    blocking: false,
  },
  {
    ruleId: 'AQ-ALN-003',
    domain: 'alignment',
    title: 'Cross-Direction Baseline & Pivot Continuity',
    description:
      'Detects unexpected ground-contact baseline drift or pivot alignment jumps across directions exceeding configured thresholds.',
    defaultSeverity: 'MANUAL_REVIEW_REQUIRED',
    blocking: false,
  },
  {
    ruleId: 'AQ-ALN-004',
    domain: 'alignment',
    title: 'Frame Offsets & Directional Transform Review',
    description:
      'Flags extreme frame offsets exceeding maxAcceptableOffsetPx or non-identity scale/rotation transforms for inspection.',
    defaultSeverity: 'MANUAL_REVIEW_REQUIRED',
    blocking: false,
  },
  {
    ruleId: 'AQ-ALN-005',
    domain: 'alignment',
    title: 'Named Anchor Consistency',
    description:
      'Inspects named anchors across validated directions for hidden overrides or out-of-frame anchor coordinates.',
    defaultSeverity: 'WARN',
    blocking: false,
  },

  // 5. Revision & Provenance
  {
    ruleId: 'AQ-PRV-001',
    domain: 'revision_provenance',
    title: 'Immutable Revision Chain Integrity',
    description:
      'Validates unique revision IDs, contiguous revision numbering, and valid parentRevisionId links across historical revisions.',
    defaultSeverity: 'FAIL',
    blocking: true,
  },
  {
    ruleId: 'AQ-PRV-002',
    domain: 'revision_provenance',
    title: 'Frame Provenance & SHA-256 Traceability',
    description:
      'Verifies rootOriginalVersionId, sourceBlobSha256, and referencedSources entries match every frame in the revision.',
    defaultSeverity: 'FAIL',
    blocking: true,
  },
  {
    ruleId: 'AQ-PRV-003',
    domain: 'revision_provenance',
    title: 'Top-Level Provenance Completeness',
    description:
      'Checks author attribution and source sprite/asset provenance metadata on the animation record.',
    defaultSeverity: 'WARN',
    blocking: false,
  },
];

export function getRuleDefinition(ruleId: string): AnimationQARuleDefinition {
  const found = ANIMATION_QA_RULE_CATALOG.find((r) => r.ruleId === ruleId);
  if (!found) {
    return {
      ruleId,
      domain: 'frame_integrity',
      title: ruleId,
      description: 'Custom or extension QA rule.',
      defaultSeverity: 'WARN',
      blocking: false,
    };
  }
  return found;
}
