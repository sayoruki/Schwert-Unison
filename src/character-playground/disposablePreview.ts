import type { PixelBuffer } from '../pixel-editor/index.ts';
import type { ResolvedPlaygroundVisualFrame } from './simulation.ts';
import type { CharacterCapabilityReport } from './types.ts';

export const DISPOSABLE_PREVIEW_DIRECTIONS = [
  'S',
  'SE',
  'E',
  'NE',
  'N',
  'NW',
  'W',
  'SW',
] as const;

export type DisposablePreviewDirectionId = (typeof DISPOSABLE_PREVIEW_DIRECTIONS)[number];

/**
 * Explicit session-level anchor used ONLY during disposable 64×64 Caelia QA preview.
 * Does NOT modify PlaygroundCollisionConfigSchema global 32×48 defaults.
 */
export const DISPOSABLE_CAELIA_64_GROUND_ANCHOR = {
  groundAnchorX: 32,
  groundAnchorY: 57.5,
} as const;

export const IN_MEMORY_BLOB_KEY_PREFIX = 'inmem:';

export const CAELIA_64_QA_DISPLAY_NAME = 'Caelia — 64×64 QA Candidate';
export const CAELIA_64_QA_BADGE_LABEL = 'DISPOSABLE QA — NOT IN LIBRARY';
export const CAELIA_64_QA_FRAME_DIMENSIONS = {
  width: 64,
  height: 64,
} as const;

export const CAELIA_64_QA_PROTECTED_SOURCE_SHA256 =
  'dc0e7b1ab2ccc8680385c6044c42bdc670a2e53a7824f0af7e1e7824379577a8';

export const CAELIA_64_QA_EXPECTED_SHA256: Record<DisposablePreviewDirectionId, string> = {
  S: '7b228e9bba8dc16de0c286a1cbc7c6f739260868ac16b5a5be472130d57ee50f',
  SE: '4fb977b037166f4045500bfb16521634e06d73fe00792f2202a6a702ba8ed050',
  E: '108950bb13c555ed7737d1cc4f4203ccde233e840e24f1cbde0d28e54d76bdc3',
  NE: '54384f05b759b316bc0b7a6f905ed81847abd065397dc412ad260b6334740dca',
  N: '602974be0f15ea11998bfc5beed399b3e0d704ad92d500c6faff1a94ba728dd1',
  NW: '49383e714e3f7cfbdf41cd8d75a73fafe9e4df685fecb3d23957b5203ad64556',
  W: '725e22c64b3e5de6f2a9d45a807a39893d6cb7660412e4b5d02e7aaa1d87664c',
  SW: '54143665b38e86cfba01cbe78e6b8dba9255548156a7427155f7810ad9c89aee',
};

export interface DisposableDirectionalPreviewSlot {
  directionId: DisposablePreviewDirectionId;
  fileName: string;
  sha256: string;
  byteLength: number;
  width: number;
  height: number;
  bufferKey: string;
  buffer: PixelBuffer;
}

export interface DisposableDirectionalPreview {
  previewId: string;
  label: string;
  groundAnchor: {
    groundAnchorX: number;
    groundAnchorY: number;
  };
  slots: Partial<Record<DisposablePreviewDirectionId, DisposableDirectionalPreviewSlot>>;
  createdAtIso: string;
}

const DIRECTION_FILE_PATTERN = /^(S|SE|E|NE|N|NW|W|SW)(?:_64|_128)?\.png$/i;

export function parseDirectionLabelFromFilename(
  fileName: string,
): DisposablePreviewDirectionId | null {
  const base = fileName.trim().split(/[\\/]/).pop() ?? '';
  const match = DIRECTION_FILE_PATTERN.exec(base);
  if (!match) return null;
  const upper = match[1].toUpperCase();
  return (DISPOSABLE_PREVIEW_DIRECTIONS as readonly string[]).includes(upper)
    ? (upper as DisposablePreviewDirectionId)
    : null;
}

export function isInMemoryPreviewBlobKey(key: string): boolean {
  return key.startsWith(IN_MEMORY_BLOB_KEY_PREFIX);
}

export function buildInMemoryPreviewBufferKey(
  previewId: string,
  directionId: DisposablePreviewDirectionId,
): string {
  return `${IN_MEMORY_BLOB_KEY_PREFIX}${previewId}:${directionId}`;
}

export function buildDisposableBuffersMap(
  preview: DisposableDirectionalPreview,
): Record<string, PixelBuffer> {
  const map: Record<string, PixelBuffer> = {};
  for (const dir of DISPOSABLE_PREVIEW_DIRECTIONS) {
    const slot = preview.slots[dir];
    if (slot) {
      map[slot.bufferKey] = slot.buffer;
    }
  }
  return map;
}

export function getDisposablePreviewAvailableDirections(
  preview: DisposableDirectionalPreview,
): DisposablePreviewDirectionId[] {
  return DISPOSABLE_PREVIEW_DIRECTIONS.filter((dir) => Boolean(preview.slots[dir]));
}

export function getDisposablePreviewMissingDirections(
  preview: DisposableDirectionalPreview,
): DisposablePreviewDirectionId[] {
  return DISPOSABLE_PREVIEW_DIRECTIONS.filter((dir) => !preview.slots[dir]);
}

/**
 * Produces an honest CharacterCapabilityReport for an in-memory QA preview.
 * Never claims genuine frame-by-frame animation support for static directional images.
 */
export function buildDisposablePreviewCapabilityReport(
  preview: DisposableDirectionalPreview,
): CharacterCapabilityReport {
  const availableDirections = getDisposablePreviewAvailableDirections(preview);
  const missingDirections = getDisposablePreviewMissingDirections(preview);
  const firstSlot = availableDirections.length > 0 ? preview.slots[availableDirections[0]] : undefined;
  const warnings: string[] = [
    'Session-only in-memory QA preview: NOT stored in SQLite Library or LocalFsBlobStore and discarded on cleanup/reload.',
    'Static directional images provide facing only — no genuine frame-by-frame walking or idle animation is synthesized.',
  ];
  if (missingDirections.length > 0) {
    warnings.push(
      `Missing directional preview slots: ${missingDirections.join(', ')}. Missing directions are never synthesized or mirrored.`,
    );
  }

  return {
    compatible: availableDirections.length > 0,
    incompatibilityReason:
      availableDirections.length > 0 ? null : 'No directional PNG files loaded in preview.',
    capabilityLevel:
      availableDirections.length >= 2 ? 'level_3_directional' : 'level_1_static_sprite',
    capabilityLabel:
      availableDirections.length >= 2
        ? 'Level 3 — Directional Character (In-Memory QA Preview)'
        : 'Level 1 — Static Sprite (In-Memory QA Preview)',
    isStaticOnly: availableDirections.length < 2,
    supportsMovementTesting: availableDirections.length > 0,
    supportsAnimationPlayback: false,
    supportsDirectionalSwitching: availableDirections.length > 1,
    pinnedAssetId: `qa-preview:${preview.previewId}`,
    pinnedVersionId: 'in-memory-ephemeral',
    pinnedSemver: '0.0.0-qa',
    sourceDimensions: {
      width: firstSlot?.width ?? 64,
      height: firstSlot?.height ?? 64,
    },
    availableDirections,
    missingDirections,
    availableAnimations: [],
    missingExpectedAnimations: ['idle', 'walk', 'run', 'attack'],
    linkedSpriteSetIds: [],
    warnings,
  };
}

/**
 * Resolves the exact in-memory directional frame for the active facing direction.
 * Never rotates, mirrors, resamples, or synthesizes walk cycles.
 */
export function resolveDisposablePreviewVisualFrame(params: {
  preview: DisposableDirectionalPreview;
  facingDirectionId: string;
  isMoving: boolean;
}): ResolvedPlaygroundVisualFrame | null {
  const { preview, facingDirectionId, isMoving } = params;
  const requestedSlot = (DISPOSABLE_PREVIEW_DIRECTIONS as readonly string[]).includes(
    facingDirectionId,
  )
    ? preview.slots[facingDirectionId as DisposablePreviewDirectionId]
    : undefined;

  if (!requestedSlot) {
    return null;
  }

  return {
    mode: 'directional_sprite',
    sourceBlobSha256: requestedSlot.bufferKey,
    sourceRegion: null,
    naturalDimensions: {
      width: requestedSlot.width,
      height: requestedSlot.height,
    },
    flipX: false,
    flipY: false,
    offsetX: 0,
    offsetY: 0,
    activeDirectionId: requestedSlot.directionId,
    animationTitle: null,
    animationCategory: null,
    animationRevisionNumber: null,
    frameIndex: null,
    frameCount: null,
    frameDurationMs: null,
    schedule: null,
    sample: null,
    notice: isMoving
      ? 'QA in-memory preview: translating static directional frame without synthesizing walk frames.'
      : 'QA in-memory preview (ephemeral): not persisted to Library or LocalFsBlobStore.',
  };
}

export function createDisposablePreviewFromBuffers(params: {
  previewId: string;
  label: string;
  groundAnchor?: { groundAnchorX: number; groundAnchorY: number };
  entries: Array<{
    directionId: DisposablePreviewDirectionId;
    fileName: string;
    sha256: string;
    byteLength: number;
    buffer: PixelBuffer;
  }>;
}): DisposableDirectionalPreview {
  const slots: Partial<Record<DisposablePreviewDirectionId, DisposableDirectionalPreviewSlot>> = {};
  for (const entry of params.entries) {
    slots[entry.directionId] = {
      directionId: entry.directionId,
      fileName: entry.fileName,
      sha256: entry.sha256,
      byteLength: entry.byteLength,
      width: entry.buffer.width,
      height: entry.buffer.height,
      bufferKey: buildInMemoryPreviewBufferKey(params.previewId, entry.directionId),
      buffer: entry.buffer,
    };
  }
  return {
    previewId: params.previewId,
    label: params.label,
    groundAnchor: params.groundAnchor ?? { ...DISPOSABLE_CAELIA_64_GROUND_ANCHOR },
    slots,
    createdAtIso: new Date().toISOString(),
  };
}

export interface Caelia64QaValidationEntry {
  directionId: DisposablePreviewDirectionId;
  fileName: string;
  sha256: string;
  byteLength: number;
  buffer: PixelBuffer;
}

export interface Caelia64QaValidationResult {
  ok: boolean;
  validEntries: Caelia64QaValidationEntry[];
  mismatches: string[];
  missingDirections: DisposablePreviewDirectionId[];
}

/**
 * Validates loaded directional PNG buffers against the accepted Caelia 64×64 QA hashes
 * and exact 64×64 dimensions. Never substitutes, mirrors, resizes, or synthesizes missing slots.
 */
export function validateCaelia64QaEntries(
  entries: Caelia64QaValidationEntry[],
): Caelia64QaValidationResult {
  const validEntries: Caelia64QaValidationEntry[] = [];
  const mismatches: string[] = [];
  const seenValid = new Set<DisposablePreviewDirectionId>();

  for (const entry of entries) {
    const expectedSha = CAELIA_64_QA_EXPECTED_SHA256[entry.directionId];
    if (
      entry.buffer.width !== CAELIA_64_QA_FRAME_DIMENSIONS.width ||
      entry.buffer.height !== CAELIA_64_QA_FRAME_DIMENSIONS.height
    ) {
      mismatches.push(
        `${entry.fileName} (${entry.directionId}): expected 64×64 px, got ${entry.buffer.width}×${entry.buffer.height} px`,
      );
      continue;
    }
    if (entry.sha256.toLowerCase() !== expectedSha) {
      mismatches.push(
        `${entry.fileName} (${entry.directionId}): SHA-256 mismatch (got ${entry.sha256.slice(0, 12)}…, expected ${expectedSha.slice(0, 12)}…)`,
      );
      continue;
    }
    if (seenValid.has(entry.directionId)) {
      mismatches.push(`${entry.fileName} (${entry.directionId}): duplicate direction slot`);
      continue;
    }
    seenValid.add(entry.directionId);
    validEntries.push(entry);
  }

  const missingDirections = DISPOSABLE_PREVIEW_DIRECTIONS.filter((dir) => !seenValid.has(dir));
  return {
    ok: mismatches.length === 0 && missingDirections.length === 0 && validEntries.length === 8,
    validEntries,
    mismatches,
    missingDirections,
  };
}

/**
 * Checks whether an in-memory disposable preview contains all 8 verified 64×64 Caelia QA slots.
 */
export function isCaelia64QaPreviewVerified(preview: DisposableDirectionalPreview): boolean {
  for (const dir of DISPOSABLE_PREVIEW_DIRECTIONS) {
    const slot = preview.slots[dir];
    if (!slot) return false;
    if (
      slot.width !== CAELIA_64_QA_FRAME_DIMENSIONS.width ||
      slot.height !== CAELIA_64_QA_FRAME_DIMENSIONS.height
    ) {
      return false;
    }
    if (slot.sha256.toLowerCase() !== CAELIA_64_QA_EXPECTED_SHA256[dir]) {
      return false;
    }
  }
  return true;
}

/**
 * Session-persistence boundary guard: prevents Save Session from ever serializing
 * or persisting while an ephemeral QA preview or QA selection is active.
 */
export function canSavePlaygroundSessionWithQaState(params: {
  qaModeActive: boolean;
  isQaCandidateSelected: boolean;
  disposablePreview: DisposableDirectionalPreview | null;
}): { allowed: boolean; reason: string | null } {
  if (params.isQaCandidateSelected || params.disposablePreview !== null) {
    return {
      allowed: false,
      reason:
        'Cannot save session while an ephemeral in-memory QA preview is active. Discard the QA preview first.',
    };
  }
  return { allowed: true, reason: null };
}

