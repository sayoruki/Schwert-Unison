import {
  type AnimationAssetRecord,
  type AnimationStudioFrame,
  type PlaybackSchedule,
  type PlaybackSample,
  buildPlaybackSchedule,
  samplePlaybackAtElapsedMs,
} from '../animation-studio/index.ts';
import {
  type DirectionalSpriteSet,
  resolveDirectionalArtworkForDisplay,
  resolveEffectiveAlignment,
} from '../directional-sprite/index.ts';
import {
  type MapDefinitionsLookup,
  type MapDepthTestActor,
  type MapRenderCommand,
  type MapRevision,
  type WorldPointEvaluation,
  buildMapRenderCommands,
  evaluateWorldPointCollisionAndElevation,
} from '../environment-studio/index.ts';
import {
  type RenderBand,
  type SpatialCollisionShape,
  type SpatialSortKey,
  computeOverlapFadeOpacity,
  computeSpatialSortKey,
  resolveElevationAtWorldPoint,
} from '../spatial/index.ts';
import type {
  PlaygroundCameraConfig,
  PlaygroundCollisionConfig,
  PlaygroundMovementState,
} from './types.ts';

export interface PlaygroundInputVector {
  dx: number;
  dy: number;
}

/**
 * Resolves a human-facing direction token ONLY if that direction actually exists
 * in the character's available direction list; otherwise leaves current direction unchanged.
 * Never fabricates missing directions.
 */
export function resolveDirectionFromMovementVector(params: {
  dx: number;
  dy: number;
  availableDirections: readonly string[];
  currentDirectionId: string;
}): string {
  const { dx, dy, availableDirections, currentDirectionId } = params;
  if (dx === 0 && dy === 0) return currentDirectionId;

  const candidates: string[] = [];
  if (dx < 0 && dy < 0) candidates.push('NW', 'W', 'N');
  else if (dx > 0 && dy < 0) candidates.push('NE', 'E', 'N');
  else if (dx < 0 && dy > 0) candidates.push('SW', 'W', 'S');
  else if (dx > 0 && dy > 0) candidates.push('SE', 'E', 'S');
  else if (dx < 0) candidates.push('W', 'SIDE_L');
  else if (dx > 0) candidates.push('E', 'SIDE_R');
  else if (dy < 0) candidates.push('N', 'BACK');
  else if (dy > 0) candidates.push('S', 'FRONT');

  for (const cand of candidates) {
    if (availableDirections.includes(cand)) {
      return cand;
    }
  }
  return currentDirectionId;
}

function getFootprintSamplePoints(
  worldX: number,
  worldY: number,
  footprint: SpatialCollisionShape,
): Array<{ x: number; y: number }> {
  if (footprint.shape === 'none') {
    return [{ x: worldX, y: worldY }];
  }
  if (footprint.shape === 'rect') {
    const left = worldX + footprint.offsetX;
    const right = left + footprint.width;
    const top = worldY + footprint.offsetY;
    const bottom = top + footprint.height;
    const midX = (left + right) / 2;
    const midY = (top + bottom) / 2;
    return [
      { x: worldX, y: worldY },
      { x: left, y: top },
      { x: right, y: top },
      { x: left, y: bottom },
      { x: right, y: bottom },
      { x: midX, y: midY },
    ];
  }
  const cx = worldX + footprint.offsetX;
  const cy = worldY + footprint.offsetY;
  const r = footprint.radius;
  return [
    { x: worldX, y: worldY },
    { x: cx, y: cy },
    { x: cx - r, y: cy },
    { x: cx + r, y: cy },
    { x: cx, y: cy - r },
    { x: cx, y: cy + r },
  ];
}

export function evaluateCharacterFootprint(params: {
  revision: MapRevision;
  lookup: MapDefinitionsLookup;
  worldX: number;
  worldY: number;
  collision: PlaygroundCollisionConfig;
}): {
  walkable: boolean;
  primaryEval: WorldPointEvaluation;
  blockedBySource: string | null;
  blockedMode: WorldPointEvaluation['mode'] | null;
  elevationTier: number;
  elevationPx: number;
  onRampId: string | null;
  activeElevationRegionId: string | null;
} {
  const { revision, lookup, worldX, worldY, collision } = params;
  const elev = resolveElevationAtWorldPoint(
    worldX,
    worldY,
    revision.elevationData.regions,
    revision.elevationData.ramps,
    0,
  );

  const primaryEval = evaluateWorldPointCollisionAndElevation(
    revision,
    worldX,
    worldY,
    lookup,
    { actorElevationTier: elev.elevationTier },
  );

  const samplePoints = getFootprintSamplePoints(worldX, worldY, collision.footprint);
  let blockedEval: WorldPointEvaluation | null = null;
  for (const pt of samplePoints) {
    const ev = evaluateWorldPointCollisionAndElevation(revision, pt.x, pt.y, lookup, {
      actorElevationTier: elev.elevationTier,
    });
    if (!ev.walkable) {
      blockedEval = ev;
      break;
    }
  }

  return {
    walkable: blockedEval === null,
    primaryEval,
    blockedBySource: blockedEval?.source ?? null,
    blockedMode: blockedEval?.mode ?? null,
    elevationTier: primaryEval.elevationTier,
    elevationPx: primaryEval.elevationPx,
    onRampId: elev.onRamp?.rampId ?? null,
    activeElevationRegionId: elev.activeRegion?.regionId ?? null,
  };
}

export interface MovementStepResult {
  movement: PlaygroundMovementState;
  blocked: boolean;
  blockedReason: string | null;
  elevationChanged: boolean;
  directionChanged: boolean;
  evaluation: ReturnType<typeof evaluateCharacterFootprint>;
}

/**
 * Deterministic Playground movement step with axis-separated sliding,
 * map-boundary clamping, ramp/elevation updates, and optional collision-disabled diagnostic bypass.
 */
export function stepCharacterMovement(params: {
  revision: MapRevision;
  lookup: MapDefinitionsLookup;
  movement: PlaygroundMovementState;
  collision: PlaygroundCollisionConfig;
  inputVector: PlaygroundInputVector;
  deltaSeconds: number;
  availableDirections: readonly string[];
}): MovementStepResult {
  const {
    revision,
    lookup,
    movement,
    collision,
    inputVector,
    deltaSeconds,
    availableDirections,
  } = params;

  const worldWidth = revision.gridConfig.columns * revision.gridConfig.tileWidth;
  const worldHeight = revision.gridConfig.rows * revision.gridConfig.tileHeight;

  const clampX = (x: number) => Math.max(0, Math.min(worldWidth - 1, x));
  const clampY = (y: number) => Math.max(0, Math.min(worldHeight - 1, y));

  const mag = Math.hypot(inputVector.dx, inputVector.dy);
  if (!movement.testingEnabled || movement.paused || mag <= 0 || deltaSeconds <= 0) {
    const evalNow = evaluateCharacterFootprint({
      revision,
      lookup,
      worldX: movement.worldX,
      worldY: movement.worldY,
      collision,
    });
    return {
      movement: {
        ...movement,
        isMoving: false,
        elevationTier: evalNow.elevationTier,
        elevationPx: evalNow.elevationPx,
      },
      blocked: false,
      blockedReason: null,
      elevationChanged: evalNow.elevationTier !== movement.elevationTier,
      directionChanged: false,
      evaluation: evalNow,
    };
  }

  const nx = inputVector.dx / mag;
  const ny = inputVector.dy / mag;
  const stepDist = movement.speedPxPerSec * Math.min(0.1, deltaSeconds);
  const nextFacing = resolveDirectionFromMovementVector({
    dx: inputVector.dx,
    dy: inputVector.dy,
    availableDirections,
    currentDirectionId: movement.facingDirectionId,
  });
  const directionChanged = nextFacing !== movement.facingDirectionId;

  const targetX = clampX(movement.worldX + nx * stepDist);
  const targetY = clampY(movement.worldY + ny * stepDist);

  if (!collision.collisionEnabled) {
    const evalFree = evaluateCharacterFootprint({
      revision,
      lookup,
      worldX: targetX,
      worldY: targetY,
      collision,
    });
    return {
      movement: {
        ...movement,
        worldX: targetX,
        worldY: targetY,
        elevationTier: evalFree.elevationTier,
        elevationPx: evalFree.elevationPx,
        facingDirectionId: nextFacing,
        isMoving: true,
      },
      blocked: false,
      blockedReason: null,
      elevationChanged: evalFree.elevationTier !== movement.elevationTier,
      directionChanged,
      evaluation: evalFree,
    };
  }

  let resolvedX = movement.worldX;
  let resolvedY = movement.worldY;
  let blocked = false;
  let blockedReason: string | null = null;

  // Test combined first; if blocked, try axis-separated sliding
  const combinedEval = evaluateCharacterFootprint({
    revision,
    lookup,
    worldX: targetX,
    worldY: targetY,
    collision,
  });

  if (combinedEval.walkable) {
    resolvedX = targetX;
    resolvedY = targetY;
  } else {
    blocked = true;
    blockedReason = `${combinedEval.blockedMode ?? 'blocked'} (${combinedEval.blockedBySource ?? 'obstacle'})`;

    const tryX = evaluateCharacterFootprint({
      revision,
      lookup,
      worldX: targetX,
      worldY: movement.worldY,
      collision,
    });
    if (tryX.walkable) {
      resolvedX = targetX;
    }

    const tryY = evaluateCharacterFootprint({
      revision,
      lookup,
      worldX: resolvedX,
      worldY: targetY,
      collision,
    });
    if (tryY.walkable) {
      resolvedY = targetY;
    }
  }

  const finalEval = evaluateCharacterFootprint({
    revision,
    lookup,
    worldX: resolvedX,
    worldY: resolvedY,
    collision,
  });

  return {
    movement: {
      ...movement,
      worldX: resolvedX,
      worldY: resolvedY,
      elevationTier: finalEval.elevationTier,
      elevationPx: finalEval.elevationPx,
      facingDirectionId: nextFacing,
      isMoving: true,
    },
    blocked,
    blockedReason,
    elevationChanged: finalEval.elevationTier !== movement.elevationTier,
    directionChanged,
    evaluation: finalEval,
  };
}

export interface PlaygroundCameraTransform {
  centerX: number;
  centerY: number;
  zoom: number;
  panX: number;
  panY: number;
  viewportWorldRect: { x: number; y: number; width: number; height: number };
}

/**
 * Computes Playground camera center + screen pan, supporting Follow, Free pan,
 * zoom, optional smooth lerp, and map-bounded clamping.
 */
export function computePlaygroundCameraTransform(params: {
  camera: PlaygroundCameraConfig;
  previousCenter?: { x: number; y: number } | null;
  characterWorldX: number;
  characterWorldY: number;
  characterElevationPx: number;
  mapWidthPx: number;
  mapHeightPx: number;
  viewportWidth: number;
  viewportHeight: number;
  deltaSeconds?: number;
}): PlaygroundCameraTransform {
  const {
    camera,
    previousCenter,
    characterWorldX,
    characterWorldY,
    characterElevationPx,
    mapWidthPx,
    mapHeightPx,
    viewportWidth,
    viewportHeight,
    deltaSeconds = 0.016,
  } = params;

  const zoom = Math.max(0.5, Math.min(4, camera.zoom));
  const targetX =
    camera.mode === 'follow' ? characterWorldX : camera.freeCenterX;
  const targetY =
    camera.mode === 'follow' ? characterWorldY - characterElevationPx : camera.freeCenterY;

  let centerX = targetX;
  let centerY = targetY;

  if (camera.mode === 'follow' && camera.smoothFollow && previousCenter) {
    const t = Math.min(1, deltaSeconds * 10);
    centerX = previousCenter.x + (targetX - previousCenter.x) * t;
    centerY = previousCenter.y + (targetY - previousCenter.y) * t;
  }

  const halfViewWorldW = viewportWidth / (2 * zoom);
  const halfViewWorldH = viewportHeight / (2 * zoom);

  if (camera.clampToMapBounds) {
    if (mapWidthPx <= halfViewWorldW * 2) {
      centerX = mapWidthPx / 2;
    } else {
      centerX = Math.max(halfViewWorldW, Math.min(mapWidthPx - halfViewWorldW, centerX));
    }
    if (mapHeightPx <= halfViewWorldH * 2) {
      centerY = mapHeightPx / 2;
    } else {
      centerY = Math.max(halfViewWorldH, Math.min(mapHeightPx - halfViewWorldH, centerY));
    }
  }

  const panX = Math.round(viewportWidth / 2 - centerX * zoom);
  const panY = Math.round(viewportHeight / 2 - centerY * zoom);

  return {
    centerX,
    centerY,
    zoom,
    panX,
    panY,
    viewportWorldRect: {
      x: -panX / zoom,
      y: -panY / zoom,
      width: viewportWidth / zoom,
      height: viewportHeight / zoom,
    },
  };
}

export interface ResolvedPlaygroundVisualFrame {
  mode: 'static_sprite' | 'directional_sprite' | 'animation_frame';
  sourceBlobSha256: string;
  sourceRegion: { x: number; y: number; width: number; height: number } | null;
  naturalDimensions: { width: number; height: number };
  flipX: boolean;
  flipY: boolean;
  offsetX: number;
  offsetY: number;
  activeDirectionId: string;
  animationTitle: string | null;
  animationCategory: string | null;
  animationRevisionNumber: number | null;
  frameIndex: number | null;
  frameCount: number | null;
  frameDurationMs: number | null;
  schedule: PlaybackSchedule | null;
  sample: PlaybackSample | null;
  notice: string | null;
}

/**
 * Resolves the exact visual frame to render for the Playground character.
 * Strict non-fabrication guarantee:
 * - If playing a category (e.g., walk) without a matching AnimationAssetRecord, NEVER falls back to idle frames as walk frames.
 * - Static sprites always render their single pinned asset blob cleanly without pose synthesis.
 */
export function resolvePlaygroundCharacterFrame(params: {
  staticSource: {
    sourceBlobSha256: string;
    naturalDimensions: { width: number; height: number };
  };
  directionalSpriteSet: DirectionalSpriteSet | null;
  animations: readonly AnimationAssetRecord[];
  selectedAnimationId: string | null;
  selectedAnimationRevisionId: string | null;
  selectedCategory: string;
  facingDirectionId: string;
  isMoving: boolean;
  isPlaying: boolean;
  elapsedMs: number;
  manualFrameIndex: number;
  speedScale: number;
}): ResolvedPlaygroundVisualFrame {
  const {
    staticSource,
    directionalSpriteSet,
    animations,
    selectedAnimationId,
    selectedAnimationRevisionId,
    selectedCategory,
    facingDirectionId,
    isMoving,
    isPlaying,
    elapsedMs,
    manualFrameIndex,
    speedScale,
  } = params;

  const targetCategory = isMoving ? 'walk' : selectedCategory;

  const matchedAnimation =
    (selectedAnimationId && !isMoving
      ? animations.find((a) => a.animationId === selectedAnimationId)
      : undefined) ??
    animations.find(
      (a) =>
        a.category.toLowerCase() === targetCategory.toLowerCase() ||
        a.customCategoryLabel?.toLowerCase() === targetCategory.toLowerCase(),
    ) ??
    (isMoving
      ? animations.find((a) => a.category.toLowerCase() === 'run')
      : undefined) ??
    null;

  if (matchedAnimation) {
    const rev =
      (selectedAnimationRevisionId && matchedAnimation.animationId === selectedAnimationId
        ? matchedAnimation.revisions.find((r) => r.revisionId === selectedAnimationRevisionId)
        : undefined) ??
      matchedAnimation.revisions.find(
        (r) => r.revisionId === matchedAnimation.currentRevisionId,
      ) ??
      matchedAnimation.revisions[matchedAnimation.revisions.length - 1];

    if (rev) {
      const seq =
        rev.sequences[facingDirectionId] ??
        (rev.sequences.NONE && facingDirectionId === 'NONE' ? rev.sequences.NONE : undefined);

      if (seq && seq.frames.length > 0) {
        const effectiveConfig = {
          ...rev.playbackConfig,
          defaultSpeedScale: speedScale,
        };
        const schedule = buildPlaybackSchedule(seq, effectiveConfig, speedScale);
        const sample = samplePlaybackAtElapsedMs(schedule, elapsedMs);
        const shouldAnimate = isPlaying || isMoving;
        const clampedManual = Math.max(0, Math.min(seq.frames.length - 1, manualFrameIndex));
        const frameIdx = shouldAnimate ? sample.frameIndex : clampedManual;
        const frame: AnimationStudioFrame = seq.frames[frameIdx];
        const step = shouldAnimate
          ? schedule.steps[sample.stepIndex]
          : schedule.steps.find((s) => s.frameIndex === frameIdx);

        const inheritedFlipX =
          frame.sourceRef.refKind === 'directional_sprite' ? frame.sourceRef.inheritedFlipX : false;
        const inheritedFlipY =
          frame.sourceRef.refKind === 'directional_sprite' ? frame.sourceRef.inheritedFlipY : false;

        return {
          mode: 'animation_frame',
          sourceBlobSha256: frame.sourceRef.sourceBlobSha256,
          sourceRegion: frame.sourceRef.sourceRegion ?? null,
          naturalDimensions: frame.sourceRef.naturalDimensions,
          flipX: inheritedFlipX !== frame.flipX,
          flipY: inheritedFlipY !== frame.flipY,
          offsetX: frame.offsetX,
          offsetY: frame.offsetY,
          activeDirectionId: facingDirectionId,
          animationTitle: matchedAnimation.title,
          animationCategory: matchedAnimation.category,
          animationRevisionNumber: rev.revisionNumber,
          frameIndex: frameIdx,
          frameCount: seq.frames.length,
          frameDurationMs: step?.baseDurationMs ?? null,
          schedule,
          sample,
          notice: null,
        };
      }
    }
  }

  // If directional sprite set has explicit artwork for the current direction, render that without synthesizing missing ones
  if (directionalSpriteSet) {
    const display = resolveDirectionalArtworkForDisplay(directionalSpriteSet, facingDirectionId);
    if (display.resolvedArtworkRef) {
      const entry = directionalSpriteSet.directions[facingDirectionId];
      const align = resolveEffectiveAlignment(directionalSpriteSet, facingDirectionId);
      const flipX =
        display.isMirrored && display.axis === 'horizontal'
          ? !(entry?.transform.flipX ?? false)
          : (entry?.transform.flipX ?? false);
      const flipY =
        display.isMirrored && display.axis === 'vertical'
          ? !(entry?.transform.flipY ?? false)
          : (entry?.transform.flipY ?? false);

      return {
        mode: 'directional_sprite',
        sourceBlobSha256: display.resolvedArtworkRef.sourceBlobSha256,
        sourceRegion: display.resolvedArtworkRef.sourceRegion ?? null,
        naturalDimensions: display.resolvedArtworkRef.naturalDimensions,
        flipX,
        flipY,
        offsetX: (entry?.transform.offsetX ?? 0) + align.alignmentDelta.dx,
        offsetY: (entry?.transform.offsetY ?? 0) + align.alignmentDelta.dy,
        activeDirectionId: facingDirectionId,
        animationTitle: null,
        animationCategory: null,
        animationRevisionNumber: null,
        frameIndex: null,
        frameCount: null,
        frameDurationMs: null,
        schedule: null,
        sample: null,
        notice: isMoving
          ? 'No walk/run animation record exists for this direction; translating directional sprite without synthesizing walk frames.'
          : null,
      };
    }
  }

  return {
    mode: 'static_sprite',
    sourceBlobSha256: staticSource.sourceBlobSha256,
    sourceRegion: null,
    naturalDimensions: staticSource.naturalDimensions,
    flipX: false,
    flipY: false,
    offsetX: 0,
    offsetY: 0,
    activeDirectionId: facingDirectionId,
    animationTitle: null,
    animationCategory: null,
    animationRevisionNumber: null,
    frameIndex: null,
    frameCount: null,
    frameDurationMs: null,
    schedule: null,
    sample: null,
    notice:
      animations.length === 0
        ? 'Static sprite mode: translates complete image cleanly without fabricated animations.'
        : isMoving
          ? 'No walk/run Animation Studio record for active direction; moving without substituting idle frames.'
          : 'Selected animation or direction has no authored frames.',
  };
}

export interface PlaygroundDepthDebugSummary {
  characterCommandIndex: number;
  totalCommands: number;
  renderBand: RenderBand;
  worldGroundY: number;
  depthOffsetY: number;
  sortKey: SpatialSortKey;
  occludingEntityIds: string[];
  occludedByEntityIds: string[];
  fadedCanopyOrRoofIds: string[];
}

export function buildPlaygroundRenderState(params: {
  revision: MapRevision;
  lookup: MapDefinitionsLookup;
  viewport: { x: number; y: number; width: number; height: number } | null;
  movement: PlaygroundMovementState;
  collision: PlaygroundCollisionConfig;
  visualDimensions: { width: number; height: number };
  actorLabel: string;
}): {
  commands: MapRenderCommand[];
  depthDebug: PlaygroundDepthDebugSummary;
} {
  const { revision, lookup, viewport, movement, collision, visualDimensions, actorLabel } = params;
  const drawW = Math.max(1, Math.round(visualDimensions.width * collision.spriteScale));
  const drawH = Math.max(1, Math.round(visualDimensions.height * collision.spriteScale));

  const actor: MapDepthTestActor = {
    actorId: 'playground_character',
    label: actorLabel,
    worldX: movement.worldX,
    worldY: movement.worldY,
    elevationTier: movement.elevationTier,
    width: drawW,
    height: drawH,
  };

  // Reuses Stage B deterministic 2.5D sort & canopy/roof overlap fade logic
  const commands = buildMapRenderCommands({
    revision,
    lookup,
    viewport,
    testActors: [actor],
  });

  const actorIndex = commands.findIndex((c) => c.kind === 'test_actor');
  const actorCmd = actorIndex >= 0 ? commands[actorIndex] : null;
  const charRect = {
    x: movement.worldX - collision.groundAnchorX * collision.spriteScale,
    y:
      movement.worldY -
      collision.groundAnchorY * collision.spriteScale -
      movement.elevationPx,
    width: drawW,
    height: drawH,
  };

  const occludingEntityIds: string[] = [];
  const occludedByEntityIds: string[] = [];
  const fadedCanopyOrRoofIds: string[] = [];

  for (let i = 0; i < commands.length; i += 1) {
    const cmd = commands[i];
    if (cmd.kind === 'test_actor' || cmd.kind === 'terrain_cell') continue;
    if (cmd.faded) {
      fadedCanopyOrRoofIds.push(cmd.stableId);
    }
    const overlaps =
      charRect.x < cmd.drawX + cmd.drawWidth &&
      charRect.x + charRect.width > cmd.drawX &&
      charRect.y < cmd.drawY + cmd.drawHeight &&
      charRect.y + charRect.height > cmd.drawY;
    if (!overlaps) continue;
    if (i < actorIndex) {
      occludingEntityIds.push(cmd.stableId);
    } else if (actorIndex >= 0 && i > actorIndex) {
      occludedByEntityIds.push(cmd.stableId);
    }
  }

  const renderBand: RenderBand = actorCmd?.renderBand ?? 'y_sorted_actors';
  return {
    commands,
    depthDebug: {
      characterCommandIndex: actorIndex,
      totalCommands: commands.length,
      renderBand,
      worldGroundY: movement.worldY,
      depthOffsetY: collision.depthOffsetY,
      sortKey: computeSpatialSortKey({
        stableId: actorCmd?.stableId ?? 'actor:playground_character',
        renderBand,
        elevationTier: movement.elevationTier,
        worldGroundX: movement.worldX,
        worldGroundY: movement.worldY,
        depthOffsetY: collision.depthOffsetY,
        depthBias: 0,
        tieBreaker: 0,
      }),
      occludingEntityIds,
      occludedByEntityIds,
      fadedCanopyOrRoofIds,
    },
  };
}

export { computeOverlapFadeOpacity };
