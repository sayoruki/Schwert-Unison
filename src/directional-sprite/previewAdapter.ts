import type { CanvasBackgroundMode, PixelBuffer } from '../pixel-editor/types.ts';
import {
  type EffectiveDirectionalAlignment,
  type Point2D,
  type ResolvedDirectionalAnchor,
  getDirectionalFrameDimensions,
  resolveAnchorForDirection,
  resolveEffectiveAlignment,
} from './coordinates.ts';
import { resolveDirectionalArtworkForDisplay } from './mirroring.ts';
import type { DirectionalArtworkRef, DirectionalSpriteSet } from './types.ts';

/**
 * Reusable Canvas 2D Preview Adapter Foundation for M4 Stage 1.
 *
 * Architectural boundary:
 * - Zero dependency on SQLite, blob storage, or Library governance.
 * - Zero dependency on Phaser or PixiJS.
 * - Consumes an immutable DirectionalSpriteSet + decoded PixelBuffer/ImageBitmap map
 *   and produces deterministic nearest-neighbor Canvas 2D rendering + inspectable overlay geometry.
 */

export interface DirectionalPreviewViewState {
  directionId: string;
  zoom: number;
  panX: number;
  panY: number;
  backgroundMode: CanvasBackgroundMode;
  showPixelGrid: boolean;
  showPivotOverlay: boolean;
  showBaselineOverlay: boolean;
  showAnchorsOverlay: boolean;
  showAlignmentGuide: boolean;
  nativeResolutionMode: boolean;
}

export interface PreviewOverlayAnchor {
  anchorId: string;
  name: string;
  kind: string;
  spriteLocal: Point2D;
  canvasPoint: Point2D;
  assemblyReference: Point2D;
  visible: boolean;
  isDirectionOverride: boolean;
}

export interface DirectionalPreviewRenderPlan {
  directionId: string;
  canvasWidth: number;
  canvasHeight: number;
  effectiveZoom: number;
  panOffset: Point2D;
  frameDimensions: { width: number; height: number } | null;
  sourceArtworkRef: DirectionalArtworkRef | null;
  sourceRegion: { x: number; y: number; width: number; height: number } | null;
  visible: boolean;
  available: boolean;
  isMirrored: boolean;
  mirrorAxis: 'horizontal' | 'vertical' | null;
  mirrorSourceDirectionId: string | null;
  flipX: boolean;
  flipY: boolean;
  scaleX: number;
  scaleY: number;
  rotationDeg: number;
  drawOriginSpriteLocal: Point2D;
  alignment: EffectiveDirectionalAlignment;
  pivotCanvasPoint: Point2D | null;
  baselineCanvasY: number | null;
  groundContactCanvasPoint: Point2D | null;
  anchors: PreviewOverlayAnchor[];
}

export const PREVIEW_ZOOM_LEVELS = [1, 2, 4, 6, 8, 12, 16] as const;

export function createDefaultPreviewViewState(
  directionId: string,
): DirectionalPreviewViewState {
  return {
    directionId,
    zoom: 4,
    panX: 0,
    panY: 0,
    backgroundMode: 'checkerboard',
    showPixelGrid: true,
    showPivotOverlay: true,
    showBaselineOverlay: true,
    showAnchorsOverlay: true,
    showAlignmentGuide: true,
    nativeResolutionMode: false,
  };
}

/**
 * Computes a deterministic render plan & coordinate projection from DirectionalSpriteSet
 * into Canvas 2D display pixels, without touching DOM APIs.
 */
export function computePreviewRenderPlan(
  spriteSet: DirectionalSpriteSet,
  view: DirectionalPreviewViewState,
  viewport?: { width: number; height: number },
): DirectionalPreviewRenderPlan {
  const effectiveZoom = view.nativeResolutionMode
    ? 1
    : Math.max(1, Math.min(32, view.zoom));

  const displayInfo = resolveDirectionalArtworkForDisplay(spriteSet, view.directionId);
  const entry = spriteSet.directions[view.directionId];
  const frameDims = getDirectionalFrameDimensions(displayInfo.resolvedArtworkRef);

  const refW =
    spriteSet.coordinateSystem.referenceFrameDimensions?.width ??
    frameDims?.width ??
    64;
  const refH =
    spriteSet.coordinateSystem.referenceFrameDimensions?.height ??
    frameDims?.height ??
    64;

  const canvasWidth = viewport?.width ?? Math.max(64, Math.round(refW * effectiveZoom));
  const canvasHeight = viewport?.height ?? Math.max(64, Math.round(refH * effectiveZoom));

  const transform = entry?.transform ?? {
    offsetX: 0,
    offsetY: 0,
    scaleX: 1,
    scaleY: 1,
    rotationDeg: 0,
    flipX: false,
    flipY: false,
  };

  const alignment = resolveEffectiveAlignment(spriteSet, view.directionId);

  const flipX =
    displayInfo.isMirrored && displayInfo.axis === 'horizontal'
      ? !transform.flipX
      : transform.flipX;
  const flipY =
    displayInfo.isMirrored && displayInfo.axis === 'vertical'
      ? !transform.flipY
      : transform.flipY;

  const baseCenterOffsetX = Math.round((canvasWidth - refW * effectiveZoom) / 2);
  const baseCenterOffsetY = Math.round((canvasHeight - refH * effectiveZoom) / 2);
  const originScreenX = baseCenterOffsetX + view.panX;
  const originScreenY = baseCenterOffsetY + view.panY;

  const toCanvas = (pt: Point2D): Point2D => ({
    x: originScreenX + (pt.x + alignment.alignmentDelta.dx) * effectiveZoom,
    y: originScreenY + (pt.y + alignment.alignmentDelta.dy) * effectiveZoom,
  });

  const pivotCanvasPoint = alignment.pivot ? toCanvas(alignment.pivot) : null;
  const baselineCanvasY =
    alignment.groundContactY !== null
      ? originScreenY + (alignment.groundContactY + alignment.alignmentDelta.dy) * effectiveZoom
      : null;
  const groundContactCanvasPoint =
    alignment.groundContactY !== null
      ? {
          x:
            alignment.groundContactX !== null
              ? originScreenX +
                (alignment.groundContactX + alignment.alignmentDelta.dx) * effectiveZoom
              : pivotCanvasPoint
                ? pivotCanvasPoint.x
                : originScreenX + (refW / 2) * effectiveZoom,
          y: baselineCanvasY!,
        }
      : null;

  const anchors: PreviewOverlayAnchor[] = spriteSet.anchors.map((anchor) => {
    const resolved: ResolvedDirectionalAnchor = resolveAnchorForDirection(
      spriteSet,
      anchor,
      view.directionId,
    );
    return {
      anchorId: resolved.anchorId,
      name: resolved.name,
      kind: resolved.kind,
      spriteLocal: resolved.spriteLocalPosition,
      canvasPoint: toCanvas(resolved.spriteLocalPosition),
      assemblyReference: resolved.assemblyReferencePosition,
      visible: resolved.visible,
      isDirectionOverride: resolved.isDirectionOverride,
    };
  });

  return {
    directionId: view.directionId,
    canvasWidth,
    canvasHeight,
    effectiveZoom,
    panOffset: { x: view.panX, y: view.panY },
    frameDimensions: frameDims,
    sourceArtworkRef: displayInfo.resolvedArtworkRef,
    sourceRegion: displayInfo.resolvedArtworkRef?.sourceRegion ?? null,
    visible: entry ? entry.visible : true,
    available: entry ? entry.available : false,
    isMirrored: displayInfo.isMirrored,
    mirrorAxis: displayInfo.axis,
    mirrorSourceDirectionId: displayInfo.sourceDirectionId,
    flipX,
    flipY,
    scaleX: transform.scaleX,
    scaleY: transform.scaleY,
    rotationDeg: transform.rotationDeg,
    drawOriginSpriteLocal: {
      x: transform.offsetX,
      y: transform.offsetY,
    },
    alignment,
    pivotCanvasPoint,
    baselineCanvasY,
    groundContactCanvasPoint,
    anchors,
  };
}

export function drawCanvasBackdrop(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  mode: CanvasBackgroundMode,
  zoom: number,
): void {
  if (mode === 'dark') {
    ctx.fillStyle = '#090d16';
    ctx.fillRect(0, 0, width, height);
    return;
  }
  if (mode === 'mid_gray') {
    ctx.fillStyle = '#475569';
    ctx.fillRect(0, 0, width, height);
    return;
  }
  if (mode === 'light') {
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(0, 0, width, height);
    return;
  }

  const cell = Math.max(6, Math.min(16, Math.round(zoom * 2)));
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#334155';
  for (let y = 0; y < height; y += cell) {
    for (let x = 0; x < width; x += cell) {
      if (((Math.floor(x / cell) + Math.floor(y / cell)) & 1) === 0) {
        ctx.fillRect(x, y, cell, cell);
      }
    }
  }
}

/**
 * Renders a DirectionalSpriteSet frame + overlays onto a HTML5 Canvas 2D context
 * using strict nearest-neighbor scaling (`imageSmoothingEnabled = false`).
 */
export function renderDirectionalPreviewToCanvas2d(params: {
  ctx: CanvasRenderingContext2D;
  spriteSet: DirectionalSpriteSet;
  view: DirectionalPreviewViewState;
  buffersBySha: Record<string, PixelBuffer | undefined>;
  viewport?: { width: number; height: number };
}): DirectionalPreviewRenderPlan {
  const { ctx, spriteSet, view, buffersBySha, viewport } = params;
  const plan = computePreviewRenderPlan(spriteSet, view, viewport);
  const z = plan.effectiveZoom;

  ctx.save();
  ctx.imageSmoothingEnabled = false;
  drawCanvasBackdrop(ctx, plan.canvasWidth, plan.canvasHeight, view.backgroundMode, z);

  const refW =
    spriteSet.coordinateSystem.referenceFrameDimensions?.width ??
    plan.frameDimensions?.width ??
    64;
  const refH =
    spriteSet.coordinateSystem.referenceFrameDimensions?.height ??
    plan.frameDimensions?.height ??
    64;
  const originX = Math.round((plan.canvasWidth - refW * z) / 2) + view.panX;
  const originY = Math.round((plan.canvasHeight - refH * z) / 2) + view.panY;

  // Draw optional pixel grid across the local frame space when zoomed >= 4x
  if (view.showPixelGrid && z >= 4) {
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= refW; x += 1) {
      const px = originX + x * z + 0.5;
      ctx.moveTo(px, originY);
      ctx.lineTo(px, originY + refH * z);
    }
    for (let y = 0; y <= refH; y += 1) {
      const py = originY + y * z + 0.5;
      ctx.moveTo(originX, py);
      ctx.lineTo(originX + refW * z, py);
    }
    ctx.stroke();
  }

  // Draw local sprite frame bounds outline
  ctx.save();
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
  ctx.setLineDash([4, 3]);
  ctx.lineWidth = 1;
  ctx.strokeRect(originX + 0.5, originY + 0.5, refW * z, refH * z);
  ctx.restore();

  // Draw directional artwork (if visible, available, and buffer loaded)
  const buf = plan.sourceArtworkRef
    ? buffersBySha[plan.sourceArtworkRef.sourceBlobSha256]
    : undefined;

  if (buf && plan.frameDimensions && plan.visible && plan.available) {
    const offscreen = document.createElement('canvas');
    offscreen.width = buf.width;
    offscreen.height = buf.height;
    const offCtx = offscreen.getContext('2d');
    if (offCtx) {
      const imgData = offCtx.createImageData(buf.width, buf.height);
      imgData.data.set(buf.data);
      offCtx.putImageData(imgData, 0, 0);

      const sx = plan.sourceRegion?.x ?? 0;
      const sy = plan.sourceRegion?.y ?? 0;
      const sw = plan.frameDimensions.width;
      const sh = plan.frameDimensions.height;

      const cx =
        originX +
        (plan.drawOriginSpriteLocal.x + plan.alignment.alignmentDelta.dx + sw / 2) * z;
      const cy =
        originY +
        (plan.drawOriginSpriteLocal.y + plan.alignment.alignmentDelta.dy + sh / 2) * z;

      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.translate(cx, cy);
      if (plan.rotationDeg !== 0) {
        ctx.rotate((plan.rotationDeg * Math.PI) / 180);
      }
      ctx.scale(
        (plan.flipX ? -1 : 1) * plan.scaleX,
        (plan.flipY ? -1 : 1) * plan.scaleY,
      );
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

  // Baseline / ground-contact overlay
  if (view.showBaselineOverlay && plan.baselineCanvasY !== null) {
    ctx.save();
    ctx.strokeStyle = 'rgba(16, 185, 129, 0.9)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(0, plan.baselineCanvasY + 0.5);
    ctx.lineTo(plan.canvasWidth, plan.baselineCanvasY + 0.5);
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

  // Pivot crosshair overlay
  if (view.showPivotOverlay && plan.pivotCanvasPoint) {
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

  // Alignment offset indicator when directional delta != (0,0)
  if (
    view.showAlignmentGuide &&
    (plan.alignment.alignmentDelta.dx !== 0 || plan.alignment.alignmentDelta.dy !== 0)
  ) {
    const baseOriginX = originX;
    const baseOriginY = originY;
    const shiftedX = originX + plan.alignment.alignmentDelta.dx * z;
    const shiftedY = originY + plan.alignment.alignmentDelta.dy * z;
    ctx.save();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(baseOriginX, baseOriginY);
    ctx.lineTo(shiftedX, shiftedY);
    ctx.stroke();
    ctx.restore();
  }

  // Named anchors overlay
  if (view.showAnchorsOverlay) {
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
      ctx.fillStyle = '#f8fafc';
      ctx.fillText(anchor.name, ax + 7, ay + 4);
      ctx.restore();
    }
  }

  ctx.restore();
  return plan;
}
