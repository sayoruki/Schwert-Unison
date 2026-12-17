import {
  type OverlapFadeBehavior,
  RENDER_BAND_ORDER,
  type RenderBand,
  type SpatialSortInput,
  type SpatialSortKey,
} from './types.ts';

export function getRenderBandRank(band: RenderBand): number {
  return RENDER_BAND_ORDER[band];
}

/**
 * Computes a deterministic 2.5D sort key from ground position, elevation tier,
 * render band, depth anchor offset, and bias.
 *
 * Ordering guarantees:
 * 1. Render band (`ground_base` < `ground_overlay` < `y_sorted_actors` < `overhead_canopy` < `foreground_fx`)
 * 2. Elevation tier (lower tier renders beneath upper tier — e.g. river water < bridge deck/actor)
 * 3. Effective ground depth Y (`worldGroundY + depthOffsetY`)
 * 4. Sub-layer depth bias (e.g. foundation < wall < door/window < railing within same ground line)
 * 5. Explicit integer tieBreaker
 * 6. Ground X coordinate
 * 7. Stable lexical ID (eliminates equal-Y flicker)
 */
export function computeSpatialSortKey(input: SpatialSortInput): SpatialSortKey {
  const renderBand = input.renderBand ?? 'y_sorted_actors';
  return {
    stableId: input.stableId,
    renderBandRank: getRenderBandRank(renderBand),
    elevationTier: input.elevationTier ?? 0,
    effectiveDepthY: input.worldGroundY + (input.depthOffsetY ?? 0),
    depthBias: input.depthBias ?? 0,
    tieBreaker: input.tieBreaker ?? 0,
    worldGroundX: input.worldGroundX,
  };
}

export function compareSpatialSortKeys(a: SpatialSortKey, b: SpatialSortKey): number {
  if (a.renderBandRank !== b.renderBandRank) {
    return a.renderBandRank - b.renderBandRank;
  }
  if (a.elevationTier !== b.elevationTier) {
    return a.elevationTier - b.elevationTier;
  }
  if (a.effectiveDepthY !== b.effectiveDepthY) {
    return a.effectiveDepthY - b.effectiveDepthY;
  }
  if (a.depthBias !== b.depthBias) {
    return a.depthBias - b.depthBias;
  }
  if (a.tieBreaker !== b.tieBreaker) {
    return a.tieBreaker - b.tieBreaker;
  }
  if (a.worldGroundX !== b.worldGroundX) {
    return a.worldGroundX - b.worldGroundX;
  }
  if (a.stableId === b.stableId) return 0;
  return a.stableId < b.stableId ? -1 : 1;
}

export function sortSpatialRenderables<T>(
  items: readonly T[],
  getSortInput: (item: T) => SpatialSortInput,
): T[] {
  return items
    .map((item) => ({
      item,
      key: computeSpatialSortKey(getSortInput(item)),
    }))
    .sort((a, b) => compareSpatialSortKeys(a.key, b.key))
    .map((entry) => entry.item);
}

/**
 * Evaluates whether an actor occupying `actorGroundPoint` triggers roof/canopy overlap fade
 * for an entity placed at `entityGroundOrigin`.
 */
export function computeOverlapFadeOpacity(params: {
  behavior: OverlapFadeBehavior;
  entityGroundOrigin: { x: number; y: number };
  actorGroundPoint: { x: number; y: number };
  actorElevationTier?: number;
  entityElevationTier?: number;
  defaultBounds?: { offsetX: number; offsetY: number; width: number; height: number } | null;
}): { faded: boolean; opacity: number } {
  if (!params.behavior.fadeOnActorOverlap) {
    return { faded: false, opacity: 1 };
  }
  const actorTier = params.actorElevationTier ?? 0;
  const entityTier = params.entityElevationTier ?? 0;
  if (actorTier > entityTier) {
    return { faded: false, opacity: 1 };
  }

  const zone = params.behavior.overlapZoneRect ?? params.defaultBounds ?? null;
  if (!zone) {
    return { faded: false, opacity: 1 };
  }

  const relX = params.actorGroundPoint.x - params.entityGroundOrigin.x;
  const relY = params.actorGroundPoint.y - params.entityGroundOrigin.y;
  const inside =
    relX >= zone.offsetX &&
    relX <= zone.offsetX + zone.width &&
    relY >= zone.offsetY &&
    relY <= zone.offsetY + zone.height;

  return inside
    ? { faded: true, opacity: params.behavior.fadedOpacity }
    : { faded: false, opacity: 1 };
}
