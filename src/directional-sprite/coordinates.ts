import type {
  DirectionalAnchor,
  DirectionalArtworkRef,
  DirectionalFrameTransform,
  DirectionalSpriteEntry,
  DirectionalSpriteSet,
} from './types.ts';

/**
 * M4 Stage 1 Coordinate System Semantics:
 *
 * 1. Source-Image Coordinates (`source_image`):
 *    Pixel space of the immutable referenced PNG (`0 <= x < naturalWidth`,
 *    `0 <= y < naturalHeight`, Y downward).
 *
 * 2. Directional Frame Coordinates (`directional_frame`):
 *    Pixel space of a direction's active frame slice:
 *    - Equal to `source_image` when `sourceRegion` is null.
 *    - Equal to `(sx - sourceRegion.x, sy - sourceRegion.y)` when `sourceRegion` is set.
 *    - Dimensions are `(frameWidth, frameHeight)`. Never inferred as global sprite size.
 *
 * 3. Sprite-Local Coordinates (`sprite_local`):
 *    Coordinates in the sprite set's explicit local frame after applying:
 *    - Mirroring (if `isMirrored` on horizontal/vertical axis around frame bounds)
 *    - Directional frame transform (`scaleX`, `scaleY`, `rotationDeg`, `flipX`, `flipY`, `offsetX`, `offsetY`)
 *    - Note: Pivot and baseline are stored explicitly and are NEVER inferred from image dimensions.
 *
 * 4. Assembly / Reference Coordinates (`assembly_reference`):
 *    Coordinates relative to the effective pivot (origin `(0, 0)` at the sprite's
 *    pivot when configured, or top-left `(0, 0)` when pivot is unset), plus any
 *    direction-specific alignment override (`dx`, `dy`). Ground contact baseline
 *    is tracked separately via `groundContactY` (and optional `groundContactX`).
 */

export type CoordinateSpaceName =
  | 'source_image'
  | 'directional_frame'
  | 'sprite_local'
  | 'assembly_reference';

export interface Point2D {
  x: number;
  y: number;
}

export interface EffectiveDirectionalAlignment {
  directionId: string;
  pivot: Point2D | null;
  pivotSource: 'direction_override' | 'sprite_base' | 'unset';
  groundContactY: number | null;
  groundContactX: number | null;
  baselineSource: 'direction_override' | 'sprite_base' | 'unset';
  alignmentDelta: { dx: number; dy: number };
}

export function getDirectionalFrameDimensions(
  artworkRef: Pick<DirectionalArtworkRef, 'naturalDimensions' | 'sourceRegion'> | null,
): { width: number; height: number } | null {
  if (!artworkRef) return null;
  if (artworkRef.sourceRegion) {
    return {
      width: artworkRef.sourceRegion.width,
      height: artworkRef.sourceRegion.height,
    };
  }
  return {
    width: artworkRef.naturalDimensions.width,
    height: artworkRef.naturalDimensions.height,
  };
}

/**
 * Converts a point in immutable source-image coordinates into directional-frame
 * coordinates using the entry's optional sourceRegion.
 */
export function sourceImageToDirectionalFrame(
  point: Point2D,
  sourceRegion: { x: number; y: number; width: number; height: number } | null,
): Point2D {
  if (!sourceRegion) {
    return { x: point.x, y: point.y };
  }
  return {
    x: point.x - sourceRegion.x,
    y: point.y - sourceRegion.y,
  };
}

/**
 * Converts a directional-frame coordinate back to source-image coordinates.
 */
export function directionalFrameToSourceImage(
  point: Point2D,
  sourceRegion: { x: number; y: number; width: number; height: number } | null,
): Point2D {
  if (!sourceRegion) {
    return { x: point.x, y: point.y };
  }
  return {
    x: point.x + sourceRegion.x,
    y: point.y + sourceRegion.y,
  };
}

/**
 * Converts a point in directional-frame coordinates into sprite-local coordinates,
 * applying optional mirroring and explicit per-direction transform around the frame center.
 */
export function directionalFrameToSpriteLocal(params: {
  point: Point2D;
  frameDimensions: { width: number; height: number };
  transform: Pick<
    DirectionalFrameTransform,
    'offsetX' | 'offsetY' | 'scaleX' | 'scaleY' | 'rotationDeg' | 'flipX' | 'flipY'
  >;
  mirrorAxis?: 'horizontal' | 'vertical' | null;
}): Point2D {
  const { point, frameDimensions, transform, mirrorAxis = null } = params;
  const effectiveFlipX =
    mirrorAxis === 'horizontal' ? !transform.flipX : transform.flipX;
  const effectiveFlipY =
    mirrorAxis === 'vertical' ? !transform.flipY : transform.flipY;

  const fx = effectiveFlipX ? frameDimensions.width - point.x : point.x;
  const fy = effectiveFlipY ? frameDimensions.height - point.y : point.y;

  const cx = frameDimensions.width / 2;
  const cy = frameDimensions.height / 2;

  const sx = (fx - cx) * transform.scaleX;
  const sy = (fy - cy) * transform.scaleY;

  const rad = (transform.rotationDeg * Math.PI) / 180;
  const rx = rad === 0 ? sx : sx * Math.cos(rad) - sy * Math.sin(rad);
  const ry = rad === 0 ? sy : sx * Math.sin(rad) + sy * Math.cos(rad);

  return {
    x: cx + rx + transform.offsetX,
    y: cy + ry + transform.offsetY,
  };
}

/**
 * Resolves effective pivot, baseline/ground-contact, and alignment offset for a direction.
 * Never infers missing pivot or baseline values from image dimensions.
 */
export function resolveEffectiveAlignment(
  spriteSet: Pick<DirectionalSpriteSet, 'pivot' | 'baseline' | 'directions'>,
  directionId: string,
): EffectiveDirectionalAlignment {
  const entry: DirectionalSpriteEntry | undefined = spriteSet.directions[directionId];
  const ov = entry?.alignmentOverride ?? null;

  let pivot: Point2D | null = null;
  let pivotSource: EffectiveDirectionalAlignment['pivotSource'] = 'unset';

  if (ov && ov.pivotX !== null && ov.pivotY !== null) {
    pivot = { x: ov.pivotX, y: ov.pivotY };
    pivotSource = 'direction_override';
  } else if (spriteSet.pivot) {
    pivot = { x: spriteSet.pivot.x, y: spriteSet.pivot.y };
    pivotSource = 'sprite_base';
  }

  let groundContactY: number | null = null;
  let groundContactX: number | null = null;
  let baselineSource: EffectiveDirectionalAlignment['baselineSource'] = 'unset';

  if (ov && ov.groundContactY !== null) {
    groundContactY = ov.groundContactY;
    groundContactX = ov.groundContactX ?? spriteSet.baseline?.groundContactX ?? null;
    baselineSource = 'direction_override';
  } else if (spriteSet.baseline) {
    groundContactY = spriteSet.baseline.groundContactY;
    groundContactX = spriteSet.baseline.groundContactX;
    baselineSource = 'sprite_base';
  }

  return {
    directionId,
    pivot,
    pivotSource,
    groundContactY,
    groundContactX,
    baselineSource,
    alignmentDelta: {
      dx: ov?.dx ?? 0,
      dy: ov?.dy ?? 0,
    },
  };
}

/**
 * Projects a sprite-local point into assembly/reference coordinates relative to the
 * effective pivot (when defined) and directional alignment delta.
 */
export function spriteLocalToAssemblyReference(
  point: Point2D,
  alignment: EffectiveDirectionalAlignment,
): Point2D {
  const originX = alignment.pivot ? alignment.pivot.x : 0;
  const originY = alignment.pivot ? alignment.pivot.y : 0;
  return {
    x: point.x - originX + alignment.alignmentDelta.dx,
    y: point.y - originY + alignment.alignmentDelta.dy,
  };
}

export interface ResolvedDirectionalAnchor {
  anchorId: string;
  name: string;
  kind: DirectionalAnchor['kind'];
  spriteLocalPosition: Point2D;
  assemblyReferencePosition: Point2D;
  visible: boolean;
  isDirectionOverride: boolean;
}

/**
 * Resolves a named anchor for a specific direction, honoring direction-specific overrides
 * while keeping base coordinates intact.
 */
export function resolveAnchorForDirection(
  spriteSet: Pick<DirectionalSpriteSet, 'pivot' | 'baseline' | 'directions'>,
  anchor: DirectionalAnchor,
  directionId: string,
): ResolvedDirectionalAnchor {
  const override = anchor.directionOverrides[directionId];
  const localPos = override
    ? { x: override.x, y: override.y }
    : { x: anchor.x, y: anchor.y };
  const visible = override ? override.visible : anchor.visible;
  const alignment = resolveEffectiveAlignment(spriteSet, directionId);

  return {
    anchorId: anchor.anchorId,
    name: anchor.name,
    kind: anchor.kind,
    spriteLocalPosition: localPos,
    assemblyReferencePosition: spriteLocalToAssemblyReference(localPos, alignment),
    visible,
    isDirectionOverride: Boolean(override),
  };
}
