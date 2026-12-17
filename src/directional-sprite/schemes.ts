import { z } from 'zod';
import {
  type DirectionScheme,
  DirectionSchemeSchema,
  NonEmptyIdSchema,
} from '../contracts/common.ts';

/**
 * Configurable Direction Scheme System for M4 Stage 1.
 * Direction names, identifiers, ordering, and opposite-direction metadata are
 * explicit data rather than hardcoded 8-direction assumptions.
 */

export const DirectionalSlotDefinitionSchema = z.object({
  directionId: NonEmptyIdSchema.max(32),
  label: z.string().trim().min(1).max(64),
  sortOrder: z.number().int().nonnegative(),
  oppositeDirectionId: NonEmptyIdSchema.max(32).nullable().default(null),
  defaultMirrorEligible: z.boolean().default(false),
  angleDeg: z.number().finite().min(0).lt(360).nullable().default(null),
});

export const DirectionSchemeConfigSchema = z.object({
  schemeId: NonEmptyIdSchema,
  schemeKind: DirectionSchemeSchema,
  label: z.string().trim().min(1).max(120),
  directions: z.array(DirectionalSlotDefinitionSchema).min(1),
});

export type DirectionalSlotDefinition = z.infer<typeof DirectionalSlotDefinitionSchema>;
export type DirectionSchemeConfig = z.infer<typeof DirectionSchemeConfigSchema>;

export interface BuiltInDirectionSchemePreset {
  schemeKind: DirectionScheme;
  label: string;
  description: string;
  createConfig: () => DirectionSchemeConfig;
}

export const BUILT_IN_DIRECTION_SCHEME_PRESETS: Record<
  DirectionScheme,
  BuiltInDirectionSchemePreset
> = {
  none: {
    schemeKind: 'none',
    label: 'Single / Directionless (1)',
    description: 'Static or omnidirectional sprite with a single NONE slot.',
    createConfig: () => ({
      schemeId: 'scheme-none',
      schemeKind: 'none',
      label: 'Single / Directionless',
      directions: [
        {
          directionId: 'NONE',
          label: 'Default',
          sortOrder: 0,
          oppositeDirectionId: null,
          defaultMirrorEligible: false,
          angleDeg: null,
        },
      ],
    }),
  },
  '2_dir': {
    schemeKind: '2_dir',
    label: '2-Direction (Left / Right)',
    description: 'Horizontal two-direction scheme (E / W) for side-facing or symmetric sprites.',
    createConfig: () => ({
      schemeId: 'scheme-2-dir',
      schemeKind: '2_dir',
      label: '2-Direction (W / E)',
      directions: [
        {
          directionId: 'E',
          label: 'East (Right)',
          sortOrder: 0,
          oppositeDirectionId: 'W',
          defaultMirrorEligible: true,
          angleDeg: 0,
        },
        {
          directionId: 'W',
          label: 'West (Left)',
          sortOrder: 1,
          oppositeDirectionId: 'E',
          defaultMirrorEligible: true,
          angleDeg: 180,
        },
      ],
    }),
  },
  '4_dir': {
    schemeKind: '4_dir',
    label: '4-Direction (Cardinal)',
    description: 'Classic 4-way top-down directional set (S, W, N, E) with explicit ordering.',
    createConfig: () => ({
      schemeId: 'scheme-4-dir',
      schemeKind: '4_dir',
      label: '4-Direction (S, W, N, E)',
      directions: [
        {
          directionId: 'S',
          label: 'South (Down)',
          sortOrder: 0,
          oppositeDirectionId: 'N',
          defaultMirrorEligible: false,
          angleDeg: 90,
        },
        {
          directionId: 'W',
          label: 'West (Left)',
          sortOrder: 1,
          oppositeDirectionId: 'E',
          defaultMirrorEligible: true,
          angleDeg: 180,
        },
        {
          directionId: 'N',
          label: 'North (Up)',
          sortOrder: 2,
          oppositeDirectionId: 'S',
          defaultMirrorEligible: false,
          angleDeg: 270,
        },
        {
          directionId: 'E',
          label: 'East (Right)',
          sortOrder: 3,
          oppositeDirectionId: 'W',
          defaultMirrorEligible: true,
          angleDeg: 0,
        },
      ],
    }),
  },
  '8_dir': {
    schemeKind: '8_dir',
    label: '8-Direction (Octagonal)',
    description: 'Full 8-direction scheme (S, SW, W, NW, N, NE, E, SE) with explicit ordering.',
    createConfig: () => ({
      schemeId: 'scheme-8-dir',
      schemeKind: '8_dir',
      label: '8-Direction (S, SW, W, NW, N, NE, E, SE)',
      directions: [
        {
          directionId: 'S',
          label: 'South',
          sortOrder: 0,
          oppositeDirectionId: 'N',
          defaultMirrorEligible: false,
          angleDeg: 90,
        },
        {
          directionId: 'SW',
          label: 'South-West',
          sortOrder: 1,
          oppositeDirectionId: 'SE',
          defaultMirrorEligible: true,
          angleDeg: 135,
        },
        {
          directionId: 'W',
          label: 'West',
          sortOrder: 2,
          oppositeDirectionId: 'E',
          defaultMirrorEligible: true,
          angleDeg: 180,
        },
        {
          directionId: 'NW',
          label: 'North-West',
          sortOrder: 3,
          oppositeDirectionId: 'NE',
          defaultMirrorEligible: true,
          angleDeg: 225,
        },
        {
          directionId: 'N',
          label: 'North',
          sortOrder: 4,
          oppositeDirectionId: 'S',
          defaultMirrorEligible: false,
          angleDeg: 270,
        },
        {
          directionId: 'NE',
          label: 'North-East',
          sortOrder: 5,
          oppositeDirectionId: 'NW',
          defaultMirrorEligible: true,
          angleDeg: 315,
        },
        {
          directionId: 'E',
          label: 'East',
          sortOrder: 6,
          oppositeDirectionId: 'W',
          defaultMirrorEligible: true,
          angleDeg: 0,
        },
        {
          directionId: 'SE',
          label: 'South-East',
          sortOrder: 7,
          oppositeDirectionId: 'SW',
          defaultMirrorEligible: true,
          angleDeg: 45,
        },
      ],
    }),
  },
  custom: {
    schemeKind: 'custom',
    label: 'Custom Direction Set',
    description: 'User-defined direction identifiers, labels, and ordering for nonstandard sprites.',
    createConfig: () => ({
      schemeId: 'scheme-custom',
      schemeKind: 'custom',
      label: 'Custom Direction Set',
      directions: [
        {
          directionId: 'FRONT',
          label: 'Front',
          sortOrder: 0,
          oppositeDirectionId: 'BACK',
          defaultMirrorEligible: false,
          angleDeg: null,
        },
        {
          directionId: 'SIDE_R',
          label: 'Side Right',
          sortOrder: 1,
          oppositeDirectionId: 'SIDE_L',
          defaultMirrorEligible: true,
          angleDeg: null,
        },
        {
          directionId: 'BACK',
          label: 'Back',
          sortOrder: 2,
          oppositeDirectionId: 'FRONT',
          defaultMirrorEligible: false,
          angleDeg: null,
        },
      ],
    }),
  },
};

export function createPresetDirectionScheme(schemeKind: DirectionScheme): DirectionSchemeConfig {
  return BUILT_IN_DIRECTION_SCHEME_PRESETS[schemeKind].createConfig();
}

export function sortSchemeDirections(
  directions: readonly DirectionalSlotDefinition[],
): DirectionalSlotDefinition[] {
  return [...directions].sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.directionId.localeCompare(b.directionId);
  });
}

export function normalizeDirectionId(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
}

export interface DirectionSchemeValidationResult {
  valid: boolean;
  duplicateDirectionIds: string[];
  emptyDirectionIds: boolean;
  invalidOppositeRefs: Array<{ directionId: string; oppositeDirectionId: string }>;
  orderedDirectionIds: string[];
  errors: string[];
}

export function validateDirectionScheme(
  scheme: DirectionSchemeConfig,
): DirectionSchemeValidationResult {
  const seen = new Set<string>();
  const duplicateDirectionIds: string[] = [];
  let emptyDirectionIds = false;
  const allIds = new Set<string>();

  for (const slot of scheme.directions) {
    const id = slot.directionId.trim();
    if (!id) {
      emptyDirectionIds = true;
      continue;
    }
    if (seen.has(id)) {
      if (!duplicateDirectionIds.includes(id)) {
        duplicateDirectionIds.push(id);
      }
    } else {
      seen.add(id);
      allIds.add(id);
    }
  }

  const invalidOppositeRefs: Array<{ directionId: string; oppositeDirectionId: string }> = [];
  for (const slot of scheme.directions) {
    if (slot.oppositeDirectionId) {
      if (slot.oppositeDirectionId === slot.directionId || !allIds.has(slot.oppositeDirectionId)) {
        invalidOppositeRefs.push({
          directionId: slot.directionId,
          oppositeDirectionId: slot.oppositeDirectionId,
        });
      }
    }
  }

  const errors: string[] = [];
  if (scheme.directions.length === 0) {
    errors.push('Direction scheme must declare at least one direction slot.');
  }
  if (emptyDirectionIds) {
    errors.push('Direction identifiers cannot be empty.');
  }
  if (duplicateDirectionIds.length > 0) {
    errors.push(`Duplicate direction identifiers: ${duplicateDirectionIds.join(', ')}`);
  }
  if (invalidOppositeRefs.length > 0) {
    errors.push(
      `Invalid oppositeDirectionId references: ${invalidOppositeRefs
        .map((r) => `${r.directionId}->${r.oppositeDirectionId}`)
        .join(', ')}`,
    );
  }

  const orderedDirectionIds = sortSchemeDirections(scheme.directions).map((d) => d.directionId);
  return {
    valid: errors.length === 0,
    duplicateDirectionIds,
    emptyDirectionIds,
    invalidOppositeRefs,
    orderedDirectionIds,
    errors,
  };
}

export interface DirectionEntryLike {
  directionId: string;
  visible: boolean;
  available: boolean;
  artworkRef: unknown | null;
  mirrorConfig?: {
    isMirrored: boolean;
    sourceDirectionId: string | null;
  };
}

export interface DirectionMappingSlotReport {
  directionId: string;
  label: string;
  sortOrder: number;
  status: 'assigned' | 'mirrored' | 'missing' | 'hidden' | 'unavailable';
  hasArtworkRef: boolean;
  isMirrored: boolean;
  mirrorSourceDirectionId: string | null;
  visible: boolean;
  available: boolean;
}

export interface DirectionCoverageReport {
  schemeKind: DirectionScheme;
  totalDeclared: number;
  assignedCount: number;
  explicitArtworkCount: number;
  mirroredCount: number;
  missingDirections: string[];
  hiddenDirections: string[];
  unavailableDirections: string[];
  duplicateEntryDirections: string[];
  undeclaredEntryDirections: string[];
  coverageRatio: number;
  complete: boolean;
  slots: DirectionMappingSlotReport[];
}

/**
 * Evaluates direction-to-frame mapping, missing directions, duplicate entries,
 * and coverage across any configurable direction scheme.
 */
export function evaluateDirectionCoverage(
  scheme: DirectionSchemeConfig,
  entries: Record<string, DirectionEntryLike> | readonly DirectionEntryLike[],
): DirectionCoverageReport {
  const orderedSlots = sortSchemeDirections(scheme.directions);
  const declaredSet = new Set(orderedSlots.map((s) => s.directionId));

  const entryMap = new Map<string, DirectionEntryLike>();
  const duplicateEntryDirections: string[] = [];
  const undeclaredEntryDirections: string[] = [];

  const entryList: DirectionEntryLike[] = Array.isArray(entries)
    ? entries
    : Object.entries(entries).map(([key, value]) => ({
        ...value,
        directionId: value.directionId || key,
      }));

  for (const entry of entryList) {
    if (entryMap.has(entry.directionId)) {
      if (!duplicateEntryDirections.includes(entry.directionId)) {
        duplicateEntryDirections.push(entry.directionId);
      }
    } else {
      entryMap.set(entry.directionId, entry);
    }
    if (!declaredSet.has(entry.directionId) && !undeclaredEntryDirections.includes(entry.directionId)) {
      undeclaredEntryDirections.push(entry.directionId);
    }
  }

  const missingDirections: string[] = [];
  const hiddenDirections: string[] = [];
  const unavailableDirections: string[] = [];
  const slots: DirectionMappingSlotReport[] = [];

  let assignedCount = 0;
  let explicitArtworkCount = 0;
  let mirroredCount = 0;

  for (const slot of orderedSlots) {
    const entry = entryMap.get(slot.directionId);
    const visible = entry ? entry.visible : true;
    const available = entry ? entry.available : false;
    const hasArtworkRef = Boolean(entry?.artworkRef);
    const isMirrored = Boolean(entry?.mirrorConfig?.isMirrored && entry.mirrorConfig.sourceDirectionId);
    const mirrorSourceDirectionId = entry?.mirrorConfig?.sourceDirectionId ?? null;

    let status: DirectionMappingSlotReport['status'] = 'missing';
    if (!entry || (!hasArtworkRef && !isMirrored)) {
      status = 'missing';
      missingDirections.push(slot.directionId);
    } else if (!available) {
      status = 'unavailable';
      unavailableDirections.push(slot.directionId);
    } else if (!visible) {
      status = 'hidden';
      hiddenDirections.push(slot.directionId);
      assignedCount += 1;
      if (isMirrored) mirroredCount += 1;
      else explicitArtworkCount += 1;
    } else if (isMirrored) {
      status = 'mirrored';
      assignedCount += 1;
      mirroredCount += 1;
    } else {
      status = 'assigned';
      assignedCount += 1;
      explicitArtworkCount += 1;
    }

    slots.push({
      directionId: slot.directionId,
      label: slot.label,
      sortOrder: slot.sortOrder,
      status,
      hasArtworkRef,
      isMirrored,
      mirrorSourceDirectionId,
      visible,
      available,
    });
  }

  const totalDeclared = orderedSlots.length;
  const coverageRatio = totalDeclared > 0 ? assignedCount / totalDeclared : 0;

  return {
    schemeKind: scheme.schemeKind,
    totalDeclared,
    assignedCount,
    explicitArtworkCount,
    mirroredCount,
    missingDirections,
    hiddenDirections,
    unavailableDirections,
    duplicateEntryDirections,
    undeclaredEntryDirections,
    coverageRatio,
    complete:
      totalDeclared > 0 &&
      missingDirections.length === 0 &&
      unavailableDirections.length === 0 &&
      duplicateEntryDirections.length === 0,
    slots,
  };
}
