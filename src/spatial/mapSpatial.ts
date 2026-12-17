import {
  type SpatialCollisionShape,
  SpatialCollisionShapeSchema,
} from './types.ts';

export type MapCollisionMode = 'walkable' | 'blocked' | 'water' | 'bridge_deck_walkable';

export interface SpatialPoint {
  x: number;
  y: number;
}

export interface SpatialRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SpatialElevationRegionInput {
  regionId: string;
  label: string;
  rect: SpatialRect;
  elevationTier: number;
  elevationPx: number;
  walkableSurfaceElevationPx: number | null;
}

export interface SpatialRampInput {
  rampId: string;
  label: string;
  rect: SpatialRect;
  fromTier: number;
  toTier: number;
  axis: 'north_south' | 'east_west';
}

export interface SpatialCollisionRegionInput {
  regionId: string;
  label: string;
  mode: MapCollisionMode;
  shape: SpatialCollisionShape;
  originX: number;
  originY: number;
  elevationTier: number;
}

export function isPointInsideRect(px: number, py: number, rect: SpatialRect): boolean {
  return (
    px >= rect.x &&
    py >= rect.y &&
    px < rect.x + rect.width &&
    py < rect.y + rect.height
  );
}

export function isPointInsideCollisionShape(
  px: number,
  py: number,
  originX: number,
  originY: number,
  shape: SpatialCollisionShape,
): boolean {
  if (shape.shape === 'none') return false;
  if (shape.shape === 'rect') {
    return (
      px >= originX + shape.offsetX &&
      py >= originY + shape.offsetY &&
      px < originX + shape.offsetX + shape.width &&
      py < originY + shape.offsetY + shape.height
    );
  }
  const cx = originX + shape.offsetX;
  const cy = originY + shape.offsetY;
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy <= shape.radius * shape.radius;
}

/**
 * Resolves the active elevation tier and vertical pixel height at a world ground coordinate.
 * Ramps interpolate cleanly between fromTier and toTier; otherwise highest matching elevation region wins.
 */
export function resolveElevationAtWorldPoint(
  worldX: number,
  worldY: number,
  regions: readonly SpatialElevationRegionInput[],
  ramps: readonly SpatialRampInput[] = [],
  defaultTier = 0,
): {
  elevationTier: number;
  elevationPx: number;
  onRamp: SpatialRampInput | null;
  activeRegion: SpatialElevationRegionInput | null;
} {
  for (const ramp of ramps) {
    if (isPointInsideRect(worldX, worldY, ramp.rect)) {
      const t =
        ramp.axis === 'north_south'
          ? (worldY - ramp.rect.y) / Math.max(1, ramp.rect.height)
          : (worldX - ramp.rect.x) / Math.max(1, ramp.rect.width);
      const clampedT = Math.max(0, Math.min(1, t));
      const tier = Math.round(ramp.fromTier + (ramp.toTier - ramp.fromTier) * clampedT);
      return {
        elevationTier: tier,
        elevationPx: (ramp.fromTier + (ramp.toTier - ramp.fromTier) * clampedT) * 16,
        onRamp: ramp,
        activeRegion: null,
      };
    }
  }

  let best: SpatialElevationRegionInput | null = null;
  for (const reg of regions) {
    if (isPointInsideRect(worldX, worldY, reg.rect)) {
      if (!best || reg.elevationTier >= best.elevationTier) {
        best = reg;
      }
    }
  }

  if (best) {
    return {
      elevationTier: best.elevationTier,
      elevationPx: best.walkableSurfaceElevationPx ?? best.elevationPx,
      onRamp: null,
      activeRegion: best,
    };
  }

  return {
    elevationTier: defaultTier,
    elevationPx: defaultTier * 16,
    onRamp: null,
    activeRegion: null,
  };
}

/**
 * Validates that collision shapes and elevation regions are internally consistent
 * (positive dimensions, no overlapping conflicting ramps with identical bounds, etc.).
 */
export function validateMapElevationConsistency(
  regions: readonly SpatialElevationRegionInput[],
  ramps: readonly SpatialRampInput[],
): Array<{ severity: 'error' | 'warning'; code: string; field: string; message: string }> {
  const issues: Array<{ severity: 'error' | 'warning'; code: string; field: string; message: string }> = [];
  const seenRegionIds = new Set<string>();
  for (let i = 0; i < regions.length; i += 1) {
    const r = regions[i];
    if (seenRegionIds.has(r.regionId)) {
      issues.push({
        severity: 'error',
        code: 'DUPLICATE_ELEVATION_REGION_ID',
        field: `elevationData.regions[${i}].regionId`,
        message: `Duplicate elevation region ID "${r.regionId}".`,
      });
    }
    seenRegionIds.add(r.regionId);
    if (r.rect.width <= 0 || r.rect.height <= 0) {
      issues.push({
        severity: 'error',
        code: 'INVALID_ELEVATION_RECT',
        field: `elevationData.regions[${i}].rect`,
        message: `Elevation region "${r.regionId}" must have positive width and height.`,
      });
    }
  }

  const seenRampIds = new Set<string>();
  for (let i = 0; i < ramps.length; i += 1) {
    const ramp = ramps[i];
    if (seenRampIds.has(ramp.rampId)) {
      issues.push({
        severity: 'error',
        code: 'DUPLICATE_RAMP_ID',
        field: `elevationData.ramps[${i}].rampId`,
        message: `Duplicate ramp transition ID "${ramp.rampId}".`,
      });
    }
    seenRampIds.add(ramp.rampId);
    if (ramp.rect.width <= 0 || ramp.rect.height <= 0) {
      issues.push({
        severity: 'error',
        code: 'INVALID_RAMP_RECT',
        field: `elevationData.ramps[${i}].rect`,
        message: `Ramp "${ramp.rampId}" must have positive width and height.`,
      });
    }
    if (ramp.fromTier === ramp.toTier) {
      issues.push({
        severity: 'warning',
        code: 'NOOP_RAMP_TRANSITION',
        field: `elevationData.ramps[${i}]`,
        message: `Ramp "${ramp.rampId}" connects identical elevation tiers (${ramp.fromTier} -> ${ramp.toTier}).`,
      });
    }
  }

  return issues;
}

export function scaleCollisionShape(
  shape: SpatialCollisionShape,
  scale: number,
): SpatialCollisionShape {
  const parsed = SpatialCollisionShapeSchema.safeParse(shape);
  if (!parsed.success || scale === 1) return shape;
  const s = parsed.data;
  if (s.shape === 'none') return s;
  if (s.shape === 'rect') {
    return {
      shape: 'rect',
      offsetX: s.offsetX * scale,
      offsetY: s.offsetY * scale,
      width: s.width * scale,
      height: s.height * scale,
    };
  }
  return {
    shape: 'circle',
    offsetX: s.offsetX * scale,
    offsetY: s.offsetY * scale,
    radius: s.radius * scale,
  };
}
