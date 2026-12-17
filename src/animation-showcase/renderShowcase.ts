import type { AnimationStudioFrame } from '../animation-studio/index.ts';
import { type Point2D, drawCanvasBackdrop } from '../directional-sprite/index.ts';
import type { PixelBuffer } from '../pixel-editor/types.ts';
import type { ShowcaseAlignmentMetadata } from './inspector.ts';
import type { ShowcaseBackgroundMode, ShowcaseVisualOptions } from './types.ts';

export interface ShowcaseOverlayAnchorPlan {
  anchorId: string;
  name: string;
  kind: string;
  spriteLocal: Point2D;
  canvasPoint: Point2D;
  visible: boolean;
  isDirectionOverride: boolean;
}

export interface ShowcaseRenderPlan {
  viewportWidth: number;
  viewportHeight: number;
  effectiveZoom: number;
  frameWidth: number | null;
  frameHeight: number | null;
  refWidth: number;
  refHeight: number;
  originX: number;
  originY: number;
  flipX: boolean;
  flipY: boolean;
  pivotCanvasPoint: Point2D | null;
  baselineCanvasY: number | null;
  groundContactCanvasPoint: Point2D | null;
  anchors: ShowcaseOverlayAnchorPlan[];
}

/**
 * Pure deterministic layout and overlay projection for Showcase Canvas 2D rendering.
 * Never infers missing pivot, baseline, or anchors from image dimensions.
 */
export function computeShowcaseRenderPlan(params: {
  frame: AnimationStudioFrame | null;
  alignmentMeta: ShowcaseAlignmentMetadata;
  visual: ShowcaseVisualOptions;
  viewport?: { width: number; height: number };
}): ShowcaseRenderPlan {
  const { frame, alignmentMeta, visual, viewport } = params;
  const effectiveZoom = visual.nativeResolutionMode
    ? 1
    : Math.max(1, Math.min(16, Math.round(visual.zoom)));

  const frameWidth = frame
    ? (frame.sourceRef.sourceRegion?.width ?? frame.sourceRef.naturalDimensions.width)
    : null;
  const frameHeight = frame
    ? (frame.sourceRef.sourceRegion?.height ?? frame.sourceRef.naturalDimensions.height)
    : null;

  const refWidth =
    alignmentMeta.referenceFrameDimensions?.width ?? frameWidth ?? 64;
  const refHeight =
    alignmentMeta.referenceFrameDimensions?.height ?? frameHeight ?? 64;

  const viewportWidth = viewport?.width ?? Math.max(64, Math.round(refWidth * effectiveZoom));
  const viewportHeight = viewport?.height ?? Math.max(64, Math.round(refHeight * effectiveZoom));

  const originX = Math.round((viewportWidth - refWidth * effectiveZoom) / 2);
  const originY = Math.round((viewportHeight - refHeight * effectiveZoom) / 2);

  const inheritedFlipX =
    frame?.sourceRef.refKind === 'directional_sprite' ? frame.sourceRef.inheritedFlipX : false;
  const inheritedFlipY =
    frame?.sourceRef.refKind === 'directional_sprite' ? frame.sourceRef.inheritedFlipY : false;

  const flipX = frame ? inheritedFlipX !== frame.flipX : false;
  const flipY = frame ? inheritedFlipY !== frame.flipY : false;

  const alignment = alignmentMeta.alignment;
  const dx = alignment?.alignmentDelta.dx ?? 0;
  const dy = alignment?.alignmentDelta.dy ?? 0;

  const toCanvas = (pt: Point2D): Point2D => ({
    x: originX + (pt.x + dx) * effectiveZoom,
    y: originY + (pt.y + dy) * effectiveZoom,
  });

  const pivotCanvasPoint = alignment?.pivot ? toCanvas(alignment.pivot) : null;
  const baselineCanvasY =
    alignment && alignment.groundContactY !== null
      ? originY + (alignment.groundContactY + dy) * effectiveZoom
      : null;

  const groundContactCanvasPoint =
    alignment && alignment.groundContactY !== null && baselineCanvasY !== null
      ? {
          x:
            alignment.groundContactX !== null
              ? originX + (alignment.groundContactX + dx) * effectiveZoom
              : pivotCanvasPoint
                ? pivotCanvasPoint.x
                : originX + (refWidth / 2) * effectiveZoom,
          y: baselineCanvasY,
        }
      : null;

  const anchors: ShowcaseOverlayAnchorPlan[] = alignmentMeta.anchors.map((anchor) => ({
    anchorId: anchor.anchorId,
    name: anchor.name,
    kind: anchor.kind,
    spriteLocal: anchor.spriteLocalPosition,
    canvasPoint: toCanvas(anchor.spriteLocalPosition),
    visible: anchor.visible,
    isDirectionOverride: anchor.isDirectionOverride,
  }));

  return {
    viewportWidth,
    viewportHeight,
    effectiveZoom,
    frameWidth,
    frameHeight,
    refWidth,
    refHeight,
    originX,
    originY,
    flipX,
    flipY,
    pivotCanvasPoint,
    baselineCanvasY,
    groundContactCanvasPoint,
    anchors,
  };
}

export function drawShowcaseBackdrop(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  mode: ShowcaseBackgroundMode,
  solidColorHex: string,
  zoom: number,
): void {
  if (mode === 'transparent') {
    ctx.clearRect(0, 0, width, height);
    return;
  }
  if (mode === 'solid_dark') {
    drawCanvasBackdrop(ctx, width, height, 'dark', zoom);
    return;
  }
  if (mode === 'solid_mid_gray') {
    drawCanvasBackdrop(ctx, width, height, 'mid_gray', zoom);
    return;
  }
  if (mode === 'solid_light') {
    drawCanvasBackdrop(ctx, width, height, 'light', zoom);
    return;
  }
  if (mode === 'solid_custom') {
    ctx.fillStyle = solidColorHex;
    ctx.fillRect(0, 0, width, height);
    return;
  }
  drawCanvasBackdrop(ctx, width, height, 'checkerboard', zoom);
}

/**
 * Renders a Showcase frame and metadata-driven inspection overlays to Canvas 2D
 * using strict nearest-neighbor scaling (`imageSmoothingEnabled = false`).
 */
export function renderShowcaseFrameToCanvas2d(params: {
  ctx: CanvasRenderingContext2D;
  frame: AnimationStudioFrame | null;
  alignmentMeta: ShowcaseAlignmentMetadata;
  visual: ShowcaseVisualOptions;
  buffersBySha: Record<string, PixelBuffer | undefined>;
  viewport: { width: number; height: number };
}): ShowcaseRenderPlan {
  const { ctx, frame, alignmentMeta, visual, buffersBySha, viewport } = params;
  const plan = computeShowcaseRenderPlan({ frame, alignmentMeta, visual, viewport });
  const z = plan.effectiveZoom;

  ctx.save();
  ctx.imageSmoothingEnabled = false;
  drawShowcaseBackdrop(
    ctx,
    plan.viewportWidth,
    plan.viewportHeight,
    visual.backgroundMode,
    visual.solidColorHex,
    z,
  );

  // Pixel grid (shown when enabled and zoom >= 4x so sub-pixel lines never clutter 1:1 native view)
  if (visual.showPixelGrid && z >= 4) {
    ctx.strokeStyle =
      visual.backgroundMode === 'solid_light'
        ? 'rgba(15, 23, 42, 0.14)'
        : 'rgba(148, 163, 184, 0.18)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= plan.refWidth; x += 1) {
      const px = plan.originX + x * z + 0.5;
      ctx.moveTo(px, plan.originY);
      ctx.lineTo(px, plan.originY + plan.refHeight * z);
    }
    for (let y = 0; y <= plan.refHeight; y += 1) {
      const py = plan.originY + y * z + 0.5;
      ctx.moveTo(plan.originX, py);
      ctx.lineTo(plan.originX + plan.refWidth * z, py);
    }
    ctx.stroke();
  }

  // Frame bounds outline
  if (frame && plan.frameWidth !== null && plan.frameHeight !== null) {
    ctx.save();
    ctx.strokeStyle = 'rgba(129, 140, 248, 0.4)';
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1;
    ctx.strokeRect(
      plan.originX + 0.5,
      plan.originY + 0.5,
      plan.frameWidth * z,
      plan.frameHeight * z,
    );
    ctx.restore();

    const buf = buffersBySha[frame.sourceRef.sourceBlobSha256];
    if (buf) {
      const offscreen = document.createElement('canvas');
      offscreen.width = buf.width;
      offscreen.height = buf.height;
      const offCtx = offscreen.getContext('2d');
      if (offCtx) {
        const imgData = offCtx.createImageData(buf.width, buf.height);
        imgData.data.set(buf.data);
        offCtx.putImageData(imgData, 0, 0);

        const sx = frame.sourceRef.sourceRegion?.x ?? 0;
        const sy = frame.sourceRef.sourceRegion?.y ?? 0;
        const sw = plan.frameWidth;
        const sh = plan.frameHeight;
        const alignDx = alignmentMeta.alignment?.alignmentDelta.dx ?? 0;
        const alignDy = alignmentMeta.alignment?.alignmentDelta.dy ?? 0;

        const cx = plan.originX + (frame.offsetX + alignDx + sw / 2) * z;
        const cy = plan.originY + (frame.offsetY + alignDy + sh / 2) * z;

        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.translate(cx, cy);
        ctx.scale(plan.flipX ? -1 : 1, plan.flipY ? -1 : 1);
        ctx.drawImage(
          offscreen,
          sx,
          sy,
          sw,
          sh,
          (-sw / 2) * z,
          (-sh / 2) * z,
          sw * z,
          sh * z,
        );
        ctx.restore();
      }
    }
  }

  // Baseline / ground-contact overlay ONLY when explicitly defined in DirectionalSpriteSet
  if (visual.showBaselineOverlay && plan.baselineCanvasY !== null) {
    ctx.save();
    ctx.strokeStyle = 'rgba(16, 185, 129, 0.9)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(0, plan.baselineCanvasY + 0.5);
    ctx.lineTo(plan.viewportWidth, plan.baselineCanvasY + 0.5);
    ctx.stroke();

    if (plan.groundContactCanvasPoint) {
      ctx.setLineDash([]);
      ctx.fillStyle = '#10b981';
      ctx.beginPath();
      ctx.arc(
        plan.groundContactCanvasPoint.x,
        plan.groundContactCanvasPoint.y,
        4,
        0,
        Math.PI * 2,
      );
      ctx.fill();
    }
    ctx.restore();
  }

  // Pivot overlay ONLY when explicitly defined in DirectionalSpriteSet
  if (visual.showPivotOverlay && plan.pivotCanvasPoint) {
    const px = plan.pivotCanvasPoint.x;
    const py = plan.pivotCanvasPoint.y;
    ctx.save();
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(px - 8, py + 0.5);
    ctx.lineTo(px + 8, py + 0.5);
    ctx.moveTo(px + 0.5, py - 8);
    ctx.lineTo(px + 0.5, py + 8);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(px + 0.5, py + 0.5, 4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Named anchor overlays ONLY when explicitly defined in DirectionalSpriteSet
  if (visual.showAnchorsOverlay) {
    for (const anchor of plan.anchors) {
      if (!anchor.visible) continue;
      const ax = anchor.canvasPoint.x;
      const ay = anchor.canvasPoint.y;
      ctx.save();
      ctx.fillStyle = anchor.isDirectionOverride ? '#38bdf8' : '#e879f9';
      ctx.strokeStyle = '#090d16';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(ax, ay, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = visual.backgroundMode === 'solid_light' ? '#0f172a' : '#f8fafc';
      ctx.fillText(anchor.name, ax + 7, ay + 4);
      ctx.restore();
    }
  }

  ctx.restore();
  return plan;
}
