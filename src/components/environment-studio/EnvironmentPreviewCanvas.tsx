import { useEffect, useMemo, useRef, useState } from 'react';
import { Eye, Grid3x3, Minus, Plus, RotateCcw } from 'lucide-react';
import type {
  EnvironmentObjectRevision,
  ModularStructureRevision,
  TerrainTileSetRevision,
} from '../../environment-studio/index.ts';
import type { PixelBuffer } from '../../pixel-editor/index.ts';
import {
  computeOverlapFadeOpacity,
  sortSpatialRenderables,
} from '../../spatial/index.ts';

function bufferToOffscreenCanvas(buf: PixelBuffer): HTMLCanvasElement {
  const off = document.createElement('canvas');
  off.width = buf.width;
  off.height = buf.height;
  const ctx = off.getContext('2d');
  if (ctx) {
    const imgData = new ImageData(new Uint8ClampedArray(buf.data), buf.width, buf.height);
    ctx.putImageData(imgData, 0, 0);
  }
  return off;
}

function drawCheckerboard(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  mode: 'checkerboard' | 'dark' | 'light',
) {
  if (mode === 'dark') {
    ctx.fillStyle = '#0a0e17';
    ctx.fillRect(0, 0, width, height);
    return;
  }
  if (mode === 'light') {
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(0, 0, width, height);
    return;
  }
  const size = 12;
  ctx.fillStyle = '#182234';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#24324a';
  for (let y = 0; y < height; y += size) {
    for (let x = 0; x < width; x += size) {
      if (((x / size + y / size) | 0) % 2 === 0) {
        ctx.fillRect(x, y, size, size);
      }
    }
  }
}

export interface TerrainSheetPreviewProps {
  mode: 'terrain_sheet';
  revision: TerrainTileSetRevision;
  selectedTileId: string | null;
  buffersBySha: Record<string, PixelBuffer | undefined>;
  onSelectRegionClick?: (x: number, y: number) => void;
}

export interface ObjectDefPreviewProps {
  mode: 'object_def';
  revision: EnvironmentObjectRevision;
  buffersBySha: Record<string, PixelBuffer | undefined>;
}

export interface StructureAssemblyPreviewProps {
  mode: 'structure_assembly';
  revision: ModularStructureRevision;
  selectedPartId: string | null;
  buffersBySha: Record<string, PixelBuffer | undefined>;
}

export type EnvironmentPreviewCanvasProps =
  | TerrainSheetPreviewProps
  | ObjectDefPreviewProps
  | StructureAssemblyPreviewProps;

const VIEW_W = 540;
const VIEW_H = 340;
const ZOOM_STEPS = [1, 2, 3, 4, 6, 8] as const;

export function EnvironmentPreviewCanvas(props: EnvironmentPreviewCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [zoom, setZoom] = useState<number>(2);
  const [bgMode, setBgMode] = useState<'checkerboard' | 'dark' | 'light'>('checkerboard');
  const [showGrid, setShowGrid] = useState(true);
  const [showOverlays, setShowOverlays] = useState(true);
  const [simulateActorOverlap, setSimulateActorOverlap] = useState(false);

  const offscreenCache = useMemo(() => {
    const map = new Map<string, HTMLCanvasElement>();
    for (const [sha, buf] of Object.entries(props.buffersBySha)) {
      if (buf) {
        map.set(sha, bufferToOffscreenCanvas(buf));
      }
    }
    return map;
  }, [props.buffersBySha]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (canvas.width !== VIEW_W || canvas.height !== VIEW_H) {
      canvas.width = VIEW_W;
      canvas.height = VIEW_H;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.imageSmoothingEnabled = false;
    drawCheckerboard(ctx, VIEW_W, VIEW_H, bgMode);

    if (props.mode === 'terrain_sheet') {
      const { revision, selectedTileId } = props;
      const src = offscreenCache.get(revision.sourceAsset.sourceBlobSha256);
      const natW = revision.sourceAsset.naturalDimensions.width;
      const natH = revision.sourceAsset.naturalDimensions.height;
      const drawW = natW * zoom;
      const drawH = natH * zoom;
      const originX = Math.round((VIEW_W - drawW) / 2);
      const originY = Math.round((VIEW_H - drawH) / 2);

      if (src) {
        ctx.drawImage(src, originX, originY, drawW, drawH);
      } else {
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(originX, originY, drawW, drawH);
        ctx.strokeStyle = '#475569';
        ctx.strokeRect(originX, originY, drawW, drawH);
      }

      if (showGrid && revision.tileWidth > 0 && revision.tileHeight > 0) {
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
        ctx.lineWidth = 1;
        for (let gx = 0; gx <= natW; gx += revision.tileWidth) {
          const px = originX + gx * zoom + 0.5;
          ctx.beginPath();
          ctx.moveTo(px, originY);
          ctx.lineTo(px, originY + drawH);
          ctx.stroke();
        }
        for (let gy = 0; gy <= natH; gy += revision.tileHeight) {
          const py = originY + gy * zoom + 0.5;
          ctx.beginPath();
          ctx.moveTo(originX, py);
          ctx.lineTo(originX + drawW, py);
          ctx.stroke();
        }
      }

      if (showOverlays) {
        for (const tile of revision.tiles) {
          const rx = originX + tile.sourceRegion.x * zoom;
          const ry = originY + tile.sourceRegion.y * zoom;
          const rw = tile.sourceRegion.width * zoom;
          const rh = tile.sourceRegion.height * zoom;
          const isSelected = tile.tileId === selectedTileId;
          ctx.strokeStyle = isSelected
            ? '#f59e0b'
            : tile.walkable
              ? 'rgba(52, 211, 153, 0.85)'
              : 'rgba(244, 63, 94, 0.85)';
          ctx.lineWidth = isSelected ? 2 : 1;
          ctx.strokeRect(rx + 0.5, ry + 0.5, Math.max(1, rw - 1), Math.max(1, rh - 1));
        }
      }
      return;
    }

    if (props.mode === 'object_def') {
      const { revision } = props;
      const src = offscreenCache.get(revision.sourceAsset.sourceBlobSha256);
      const reg = revision.sourceAsset.sourceRegion ?? {
        x: 0,
        y: 0,
        width: revision.sourceAsset.naturalDimensions.width,
        height: revision.sourceAsset.naturalDimensions.height,
      };
      const effScale = zoom * revision.defaultScale;
      const drawW = reg.width * effScale;
      const drawH = reg.height * effScale;
      const elevShift = revision.elevation.elevationPx * zoom;
      const anchorScreenX = Math.round(VIEW_W / 2);
      const anchorScreenY = Math.round(VIEW_H * 0.72);
      const topLeftX = Math.round(anchorScreenX - revision.groundAnchor.x * effScale);
      const topLeftY = Math.round(anchorScreenY - revision.groundAnchor.y * effScale - elevShift);

      if (showGrid) {
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.18)';
        ctx.lineWidth = 1;
        const step = 16 * zoom;
        for (let gx = anchorScreenX % step; gx < VIEW_W; gx += step) {
          ctx.beginPath();
          ctx.moveTo(gx + 0.5, 0);
          ctx.lineTo(gx + 0.5, VIEW_H);
          ctx.stroke();
        }
        for (let gy = anchorScreenY % step; gy < VIEW_H; gy += step) {
          ctx.beginPath();
          ctx.moveTo(0, gy + 0.5);
          ctx.lineTo(VIEW_W, gy + 0.5);
          ctx.stroke();
        }
      }

      if (src) {
        ctx.drawImage(
          src,
          reg.x,
          reg.y,
          reg.width,
          reg.height,
          topLeftX,
          topLeftY,
          drawW,
          drawH,
        );
      } else {
        ctx.strokeStyle = '#64748b';
        ctx.strokeRect(topLeftX, topLeftY, drawW, drawH);
      }

      if (showOverlays) {
        // Overlap fade zone
        if (revision.overlapBehavior.fadeOnActorOverlap && revision.overlapBehavior.overlapZoneRect) {
          const z = revision.overlapBehavior.overlapZoneRect;
          ctx.save();
          ctx.strokeStyle = 'rgba(168, 85, 247, 0.9)';
          ctx.setLineDash([4, 3]);
          ctx.strokeRect(
            anchorScreenX + z.offsetX * zoom,
            anchorScreenY + z.offsetY * zoom,
            z.width * zoom,
            z.height * zoom,
          );
          ctx.restore();
        }

        // Collision footprint around ground anchor
        if (revision.collisionShape.shape === 'rect') {
          const c = revision.collisionShape;
          ctx.fillStyle = 'rgba(244, 63, 94, 0.25)';
          ctx.strokeStyle = '#fb7185';
          ctx.lineWidth = 1.5;
          ctx.fillRect(
            anchorScreenX + c.offsetX * zoom,
            anchorScreenY + c.offsetY * zoom,
            c.width * zoom,
            c.height * zoom,
          );
          ctx.strokeRect(
            anchorScreenX + c.offsetX * zoom,
            anchorScreenY + c.offsetY * zoom,
            c.width * zoom,
            c.height * zoom,
          );
        } else if (revision.collisionShape.shape === 'circle') {
          const c = revision.collisionShape;
          ctx.fillStyle = 'rgba(244, 63, 94, 0.25)';
          ctx.strokeStyle = '#fb7185';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(
            anchorScreenX + c.offsetX * zoom,
            anchorScreenY + c.offsetY * zoom,
            c.radius * zoom,
            0,
            Math.PI * 2,
          );
          ctx.fill();
          ctx.stroke();
        }

        // Visual height gauge on right side
        const gaugeX = topLeftX + drawW + 10;
        const visHeightPx = revision.visualHeight * zoom;
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(gaugeX, anchorScreenY);
        ctx.lineTo(gaugeX, anchorScreenY - visHeightPx);
        ctx.stroke();

        // Ground Anchor crosshair
        ctx.strokeStyle = '#22c55e';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(anchorScreenX - 8, anchorScreenY);
        ctx.lineTo(anchorScreenX + 8, anchorScreenY);
        ctx.moveTo(anchorScreenX, anchorScreenY - 8);
        ctx.lineTo(anchorScreenX, anchorScreenY + 8);
        ctx.stroke();
      }
      return;
    }

    // Modular Structure Assembly preview using shared src/spatial deterministic sorting
    const { revision, selectedPartId } = props;
    const originX = Math.round(VIEW_W / 2 - (revision.footprintWidth * zoom) / 2);
    const originY = Math.round(VIEW_H * 0.65 - (revision.footprintHeight * zoom) / 2);

    if (showGrid) {
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
      ctx.lineWidth = 1;
      const step = 16 * zoom;
      for (let gx = originX % step; gx < VIEW_W; gx += step) {
        ctx.beginPath();
        ctx.moveTo(gx + 0.5, 0);
        ctx.lineTo(gx + 0.5, VIEW_H);
        ctx.stroke();
      }
      for (let gy = originY % step; gy < VIEW_H; gy += step) {
        ctx.beginPath();
        ctx.moveTo(0, gy + 0.5);
        ctx.lineTo(VIEW_W, gy + 0.5);
        ctx.stroke();
      }
    }

    // Footprint bounds
    if (showOverlays) {
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
      ctx.setLineDash([4, 4]);
      ctx.strokeRect(
        originX,
        originY,
        revision.footprintWidth * zoom,
        revision.footprintHeight * zoom,
      );
      ctx.setLineDash([]);
    }

    const sortedParts = sortSpatialRenderables(
      revision.parts.filter((p) => p.visibleByDefault),
      (part) => ({
        stableId: part.partId,
        renderBand: part.renderBand,
        elevationTier: revision.elevation.elevationTier + part.elevationTierOffset,
        worldGroundX: part.localX,
        worldGroundY: part.localY,
        depthOffsetY: part.localDepthOffset,
        depthBias: 0,
        tieBreaker: 0,
      }),
    );

    const simulatedActorPoint = {
      x: revision.footprintWidth / 2,
      y: revision.footprintHeight * 0.35,
    };

    for (const part of sortedParts) {
      const src = offscreenCache.get(part.sourceAsset.sourceBlobSha256);
      const reg = part.sourceAsset.sourceRegion ?? {
        x: 0,
        y: 0,
        width: part.sourceAsset.naturalDimensions.width,
        height: part.sourceAsset.naturalDimensions.height,
      };
      const px = Math.round(originX + part.localX * zoom);
      const py = Math.round(originY + part.localY * zoom - revision.elevation.elevationPx * zoom);
      const pw = reg.width * zoom;
      const ph = reg.height * zoom;

      let alpha = 1;
      if (simulateActorOverlap) {
        const behavior = part.overlapBehavior ?? revision.defaultOverlapBehavior;
        const fade = computeOverlapFadeOpacity({
          behavior,
          entityGroundOrigin: { x: part.localX, y: part.localY },
          actorGroundPoint: simulatedActorPoint,
          actorElevationTier: revision.elevation.elevationTier,
          entityElevationTier: revision.elevation.elevationTier + part.elevationTierOffset,
          defaultBounds: { offsetX: 0, offsetY: 0, width: reg.width, height: reg.height },
        });
        alpha = fade.opacity;
      }

      ctx.save();
      ctx.globalAlpha = alpha;
      if (src) {
        ctx.drawImage(src, reg.x, reg.y, reg.width, reg.height, px, py, pw, ph);
      } else {
        ctx.fillStyle = 'rgba(99, 102, 241, 0.25)';
        ctx.fillRect(px, py, pw, ph);
        ctx.strokeStyle = '#818cf8';
        ctx.strokeRect(px, py, pw, ph);
      }
      ctx.restore();

      if (showOverlays) {
        if (part.partId === selectedPartId) {
          ctx.strokeStyle = '#f59e0b';
          ctx.lineWidth = 2;
          ctx.strokeRect(px + 0.5, py + 0.5, Math.max(1, pw - 1), Math.max(1, ph - 1));
        }

        if (part.collisionOverride?.shape === 'rect') {
          const c = part.collisionOverride;
          ctx.fillStyle = 'rgba(244, 63, 94, 0.22)';
          ctx.strokeStyle = '#fb7185';
          ctx.lineWidth = 1;
          ctx.fillRect(px + c.offsetX * zoom, py + c.offsetY * zoom, c.width * zoom, c.height * zoom);
          ctx.strokeRect(px + c.offsetX * zoom, py + c.offsetY * zoom, c.width * zoom, c.height * zoom);
        } else if (part.collisionOverride?.shape === 'circle') {
          const c = part.collisionOverride;
          ctx.fillStyle = 'rgba(244, 63, 94, 0.22)';
          ctx.strokeStyle = '#fb7185';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(px + c.offsetX * zoom, py + c.offsetY * zoom, c.radius * zoom, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
    }

    if (showOverlays) {
      for (const sock of revision.entranceSockets) {
        const sx = originX + sock.localX * zoom;
        const sy = originY + sock.localY * zoom;
        ctx.fillStyle = 'rgba(16, 185, 129, 0.24)';
        ctx.strokeStyle = '#34d399';
        ctx.lineWidth = 1.5;
        ctx.fillRect(sx, sy, sock.width * zoom, sock.height * zoom);
        ctx.strokeRect(sx, sy, sock.width * zoom, sock.height * zoom);
      }

      const gx = originX + revision.groundAnchor.x * zoom;
      const gy = originY + revision.groundAnchor.y * zoom;
      ctx.strokeStyle = '#22c55e';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(gx - 7, gy);
      ctx.lineTo(gx + 7, gy);
      ctx.moveTo(gx, gy - 7);
      ctx.lineTo(gx, gy + 7);
      ctx.stroke();
    }
  }, [props, zoom, bgMode, showGrid, showOverlays, simulateActorOverlap, offscreenCache]);

  const handleCanvasClick = (event: React.MouseEvent<HTMLCanvasElement>) => {
    if (props.mode !== 'terrain_sheet' || !props.onSelectRegionClick) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const scaleX = VIEW_W / rect.width;
    const scaleY = VIEW_H / rect.height;
    const cx = (event.clientX - rect.left) * scaleX;
    const cy = (event.clientY - rect.top) * scaleY;
    const natW = props.revision.sourceAsset.naturalDimensions.width;
    const natH = props.revision.sourceAsset.naturalDimensions.height;
    const originX = Math.round((VIEW_W - natW * zoom) / 2);
    const originY = Math.round((VIEW_H - natH * zoom) / 2);
    const imgX = Math.floor((cx - originX) / zoom);
    const imgY = Math.floor((cy - originY) / zoom);
    if (imgX >= 0 && imgY >= 0 && imgX < natW && imgY < natH) {
      props.onSelectRegionClick(imgX, imgY);
    }
  };

  return (
    <div className="rounded-xl border border-slate-800 bg-[#0d121c] overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-3.5 py-2.5 text-xs">
        <div className="flex items-center gap-1.5">
          <div className="flex items-center rounded-lg border border-slate-700 bg-slate-900 p-0.5">
            <button
              type="button"
              aria-label="Zoom out"
              onClick={() =>
                setZoom((z) => {
                  const idx = ZOOM_STEPS.findIndex((s) => s >= z);
                  return ZOOM_STEPS[Math.max(0, (idx === -1 ? 0 : idx) - 1)];
                })
              }
              className="p-1 text-slate-300 hover:text-white"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <span className="px-2 font-mono tabular-nums text-white">{zoom}×</span>
            <button
              type="button"
              aria-label="Zoom in"
              onClick={() =>
                setZoom((z) => {
                  const idx = ZOOM_STEPS.findIndex((s) => s > z);
                  return idx === -1 ? ZOOM_STEPS[ZOOM_STEPS.length - 1] : ZOOM_STEPS[idx];
                })
              }
              className="p-1 text-slate-300 hover:text-white"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setZoom(2)}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-slate-300 hover:text-white"
          >
            <RotateCcw className="h-3 w-3" />
            <span>Reset</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowGrid((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium ${
              showGrid
                ? 'bg-indigo-600/80 text-white'
                : 'border border-slate-700 bg-slate-900 text-slate-300'
            }`}
          >
            <Grid3x3 className="h-3.5 w-3.5" />
            <span>Grid</span>
          </button>

          <button
            type="button"
            onClick={() => setShowOverlays((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium ${
              showOverlays
                ? 'bg-emerald-600/80 text-white'
                : 'border border-slate-700 bg-slate-900 text-slate-300'
            }`}
          >
            <Eye className="h-3.5 w-3.5" />
            <span>Overlays</span>
          </button>

          {props.mode === 'structure_assembly' && (
            <button
              type="button"
              onClick={() => setSimulateActorOverlap((v) => !v)}
              className={`rounded-md px-2.5 py-1 font-medium ${
                simulateActorOverlap
                  ? 'bg-violet-600 text-white'
                  : 'border border-slate-700 bg-slate-900 text-slate-300'
              }`}
            >
              Roof Fade Test
            </button>
          )}

          <select
            aria-label="Preview background"
            value={bgMode}
            onChange={(e) => setBgMode(e.target.value as 'checkerboard' | 'dark' | 'light')}
            className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-200 focus:outline-none"
          >
            <option value="checkerboard">Checker</option>
            <option value="dark">Dark</option>
            <option value="light">Light</option>
          </select>
        </div>
      </div>

      <div className="flex items-center justify-center bg-[#090d14] p-2">
        <canvas
          ref={canvasRef}
          width={VIEW_W}
          height={VIEW_H}
          onClick={handleCanvasClick}
          style={{ imageRendering: 'pixelated' }}
          className={`max-w-full h-auto rounded border border-slate-800 ${
            props.mode === 'terrain_sheet' ? 'cursor-crosshair' : ''
          }`}
        />
      </div>
    </div>
  );
}
