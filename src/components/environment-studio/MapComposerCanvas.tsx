import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Compass,
  Eye,
  Grid3x3,
  Layers,
  Minus,
  Plus,
  RotateCcw,
} from 'lucide-react';
import {
  type MapDefinitionsLookup,
  type MapDepthTestActor,
  type MapRevision,
  buildMapRenderCommands,
  evaluateWorldPointCollisionAndElevation,
} from '../../environment-studio/index.ts';
import type { PixelBuffer } from '../../pixel-editor/index.ts';

export type MapComposerTool =
  | 'select'
  | 'paint_terrain'
  | 'erase_terrain'
  | 'rect_fill'
  | 'place_object'
  | 'place_structure'
  | 'paint_collision'
  | 'depth_preview'
  | 'pan';

export interface MapComposerCanvasProps {
  revision: MapRevision;
  lookup: MapDefinitionsLookup;
  buffersBySha: Record<string, PixelBuffer | undefined>;
  activeTool: MapComposerTool;
  selectedInstanceId: string | null;
  depthPreviewEnabled: boolean;
  testActor: MapDepthTestActor;
  onMoveTestActor: (worldX: number, worldY: number) => void;
  onPaintCell: (col: number, row: number) => void;
  onEraseCell: (col: number, row: number) => void;
  onRectFill: (startCol: number, startRow: number, endCol: number, endRow: number) => void;
  onPlaceAt: (worldX: number, worldY: number) => void;
  onSelectInstanceAt: (worldX: number, worldY: number) => void;
  onMoveSelectedInstance: (worldX: number, worldY: number) => void;
  onPaintCollisionCell: (col: number, row: number) => void;
}

const VIEW_W = 840;
const VIEW_H = 560;
const ZOOM_STEPS = [0.5, 1, 1.5, 2, 3, 4] as const;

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

function getPlaceholderTerrainColor(tileId: string, layerKind: string): string {
  const id = tileId.toLowerCase();
  if (layerKind === 'water' || id.includes('water') || id.includes('waterfall')) {
    return id.includes('waterfall') ? '#38bdf8' : '#0284c7';
  }
  if (layerKind === 'path_overlay' || id.includes('path') || id.includes('cobble')) {
    return '#b08968';
  }
  if (layerKind === 'raised_ground' || id.includes('raised') || id.includes('bank')) {
    return '#4d7c0f';
  }
  if (layerKind === 'terrain_transitions' || id.includes('edge')) {
    return '#65a30d';
  }
  if (id.includes('tuft') || id.includes('flower')) {
    return '#84cc16';
  }
  return '#3f7d20';
}

export function MapComposerCanvas({
  revision,
  lookup,
  buffersBySha,
  activeTool,
  selectedInstanceId,
  depthPreviewEnabled,
  testActor,
  onMoveTestActor,
  onPaintCell,
  onEraseCell,
  onRectFill,
  onPlaceAt,
  onSelectInstanceAt,
  onMoveSelectedInstance,
  onPaintCollisionCell,
}: MapComposerCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 16, y: 16 });
  const [showGrid, setShowGrid] = useState(true);
  const [showCollisionOverlay, setShowCollisionOverlay] = useState(false);
  const [showElevationOverlay, setShowElevationOverlay] = useState(false);
  const [showAnchorGuides, setShowAnchorGuides] = useState(true);

  const [cursorWorld, setCursorWorld] = useState<{ x: number; y: number; col: number; row: number } | null>(
    null,
  );
  const [dragState, setDragState] = useState<
    | null
    | { kind: 'pan'; startMouseX: number; startMouseY: number; startPanX: number; startPanY: number }
    | { kind: 'paint' | 'erase' | 'collision' | 'move_actor' | 'move_instance' }
    | { kind: 'rect'; startCol: number; startRow: number; curCol: number; curRow: number }
  >(null);

  const offscreenCache = useMemo(() => {
    const map = new Map<string, HTMLCanvasElement>();
    for (const [sha, buf] of Object.entries(buffersBySha)) {
      if (buf) {
        map.set(sha, bufferToOffscreenCanvas(buf));
      }
    }
    return map;
  }, [buffersBySha]);

  const screenToWorld = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { worldX: 0, worldY: 0, col: 0, row: 0 };
    const rect = canvas.getBoundingClientRect();
    const sx = ((clientX - rect.left) * VIEW_W) / rect.width;
    const sy = ((clientY - rect.top) * VIEW_H) / rect.height;
    const worldX = Math.round((sx - pan.x) / zoom);
    const worldY = Math.round((sy - pan.y) / zoom);
    const col = Math.floor(worldX / revision.gridConfig.tileWidth);
    const row = Math.floor(worldY / revision.gridConfig.tileHeight);
    return { worldX, worldY, col, row };
  };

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
    ctx.fillStyle = '#070b12';
    ctx.fillRect(0, 0, VIEW_W, VIEW_H);

    const worldWidth = revision.gridConfig.columns * revision.gridConfig.tileWidth;
    const worldHeight = revision.gridConfig.rows * revision.gridConfig.tileHeight;

    // Map canvas background frame
    ctx.fillStyle = '#132018';
    ctx.fillRect(
      Math.round(pan.x),
      Math.round(pan.y),
      Math.round(worldWidth * zoom),
      Math.round(worldHeight * zoom),
    );

    // Viewport culling bounds in world pixels
    const viewportWorld = {
      x: -pan.x / zoom,
      y: -pan.y / zoom,
      width: VIEW_W / zoom,
      height: VIEW_H / zoom,
    };

    const commands = buildMapRenderCommands({
      revision,
      lookup,
      viewport: viewportWorld,
      testActors: depthPreviewEnabled ? [testActor] : [],
    });

    for (const cmd of commands) {
      const sx = Math.round(pan.x + cmd.drawX * zoom);
      const sy = Math.round(pan.y + cmd.drawY * zoom);
      const sw = Math.max(1, Math.round(cmd.drawWidth * zoom));
      const sh = Math.max(1, Math.round(cmd.drawHeight * zoom));

      ctx.save();
      ctx.globalAlpha = cmd.opacity;

      if (cmd.kind === 'terrain_cell') {
        const src = cmd.sourceBlobSha256 ? offscreenCache.get(cmd.sourceBlobSha256) : undefined;
        if (src && cmd.sourceRegion) {
          ctx.drawImage(
            src,
            cmd.sourceRegion.x,
            cmd.sourceRegion.y,
            cmd.sourceRegion.width,
            cmd.sourceRegion.height,
            sx,
            sy,
            sw,
            sh,
          );
        } else {
          ctx.fillStyle = getPlaceholderTerrainColor(cmd.tileId, cmd.layerKind);
          ctx.fillRect(sx, sy, sw, sh);
          if (cmd.transitionRole === 'grass_to_path') {
            ctx.fillStyle = 'rgba(245, 158, 11, 0.16)';
            ctx.fillRect(sx + 2, sy + 2, Math.max(1, sw - 4), Math.max(1, sh - 4));
          } else if (cmd.transitionRole === 'grass_to_waterbank') {
            ctx.fillStyle = 'rgba(56, 189, 248, 0.25)';
            ctx.fillRect(sx, sy, sw, sh);
          } else if (cmd.tileId.includes('waterfall')) {
            ctx.fillStyle = 'rgba(224, 242, 254, 0.45)';
            ctx.fillRect(sx + Math.round(sw * 0.2), sy, Math.round(sw * 0.6), sh);
          }
        }
      } else if (cmd.kind === 'object_sprite' || cmd.kind === 'structure_part_sprite') {
        const src = offscreenCache.get(cmd.sourceBlobSha256);
        if (src) {
          ctx.drawImage(
            src,
            cmd.sourceRegion.x,
            cmd.sourceRegion.y,
            cmd.sourceRegion.width,
            cmd.sourceRegion.height,
            sx,
            sy,
            sw,
            sh,
          );
        } else {
          ctx.fillStyle = 'rgba(99, 102, 241, 0.35)';
          ctx.fillRect(sx, sy, sw, sh);
          ctx.strokeStyle = '#818cf8';
          ctx.strokeRect(sx + 0.5, sy + 0.5, Math.max(1, sw - 1), Math.max(1, sh - 1));
        }
      } else if (cmd.kind === 'object_placeholder') {
        if (cmd.category === 'tree') {
          // Trunk + leafy canopy silhouette
          const trunkW = Math.max(4, Math.round(sw * 0.22));
          const trunkH = Math.max(6, Math.round(sh * 0.3));
          ctx.fillStyle = '#78350f';
          ctx.fillRect(sx + Math.round((sw - trunkW) / 2), sy + sh - trunkH, trunkW, trunkH);
          ctx.fillStyle = cmd.colorHint;
          ctx.fillRect(sx + 4, sy + 2, Math.max(6, sw - 8), Math.max(8, sh - trunkH));
          ctx.strokeStyle = '#dcfce7';
          ctx.lineWidth = 1;
          ctx.strokeRect(sx + 4.5, sy + 2.5, Math.max(5, sw - 9), Math.max(7, sh - trunkH - 1));
        } else if (cmd.category === 'flower') {
          ctx.fillStyle = 'rgba(244, 114, 182, 0.85)';
          const dot = Math.max(3, Math.round(4 * zoom));
          ctx.fillRect(sx + Math.round(sw * 0.25), sy + Math.round(sh * 0.3), dot, dot);
          ctx.fillRect(sx + Math.round(sw * 0.6), sy + Math.round(sh * 0.55), dot, dot);
          ctx.fillStyle = '#facc15';
          ctx.fillRect(sx + Math.round(sw * 0.45), sy + Math.round(sh * 0.25), dot, dot);
        } else {
          ctx.fillStyle = cmd.colorHint;
          ctx.fillRect(sx + 2, sy + 2, Math.max(2, sw - 4), Math.max(2, sh - 4));
          ctx.strokeStyle = 'rgba(255,255,255,0.45)';
          ctx.strokeRect(sx + 2.5, sy + 2.5, Math.max(1, sw - 5), Math.max(1, sh - 5));
        }
      } else if (cmd.kind === 'structure_part_placeholder') {
        ctx.fillStyle = cmd.colorHint;
        ctx.fillRect(sx, sy, sw, sh);
        ctx.strokeStyle =
          cmd.role === 'railing'
            ? '#fef3c7'
            : cmd.role === 'roof'
              ? '#fed7aa'
              : 'rgba(255,255,255,0.4)';
        ctx.lineWidth = 1;
        ctx.strokeRect(sx + 0.5, sy + 0.5, Math.max(1, sw - 1), Math.max(1, sh - 1));
      } else if (cmd.kind === 'test_actor') {
        ctx.fillStyle = '#38bdf8';
        ctx.fillRect(sx, sy, sw, sh);
        ctx.strokeStyle = '#f8fafc';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(sx + 0.5, sy + 0.5, Math.max(1, sw - 1), Math.max(1, sh - 1));
        // Ground marker
        const gx = Math.round(pan.x + cmd.worldGroundX * zoom);
        const gy = Math.round(pan.y + cmd.worldGroundY * zoom);
        ctx.fillStyle = '#fde047';
        ctx.fillRect(gx - 2, gy - 2, 5, 5);
      }

      ctx.restore();
    }

    // Selected object or structure highlight + ground anchor guide
    if (showAnchorGuides && selectedInstanceId) {
      const selObj = revision.placedObjects.find((o) => o.instanceId === selectedInstanceId);
      const selStr = revision.placedStructures.find((s) => s.instanceId === selectedInstanceId);
      if (selObj) {
        const ax = Math.round(pan.x + selObj.worldX * zoom);
        const ay = Math.round(pan.y + selObj.worldY * zoom);
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(ax - 8, ay);
        ctx.lineTo(ax + 8, ay);
        ctx.moveTo(ax, ay - 8);
        ctx.lineTo(ax, ay + 8);
        ctx.stroke();
      }
      if (selStr) {
        const defRev = selStr.structureRevisionId
          ? lookup.structuresByRevisionId[selStr.structureRevisionId]
          : undefined;
        const fw = (defRev?.footprintWidth ?? selStr.blueprintFallback?.footprintWidth ?? 64) * selStr.scale;
        const fh = (defRev?.footprintHeight ?? selStr.blueprintFallback?.footprintHeight ?? 64) * selStr.scale;
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = 2;
        ctx.strokeRect(
          Math.round(pan.x + selStr.worldX * zoom) + 0.5,
          Math.round(pan.y + selStr.worldY * zoom) + 0.5,
          Math.round(fw * zoom),
          Math.round(fh * zoom),
        );
      }
    }

    // Grid overlay
    if (showGrid) {
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
      ctx.lineWidth = 1;
      for (let c = 0; c <= revision.gridConfig.columns; c += 1) {
        const x = Math.round(pan.x + c * revision.gridConfig.tileWidth * zoom) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, Math.round(pan.y));
        ctx.lineTo(x, Math.round(pan.y + worldHeight * zoom));
        ctx.stroke();
      }
      for (let r = 0; r <= revision.gridConfig.rows; r += 1) {
        const y = Math.round(pan.y + r * revision.gridConfig.tileHeight * zoom) + 0.5;
        ctx.beginPath();
        ctx.moveTo(Math.round(pan.x), y);
        ctx.lineTo(Math.round(pan.x + worldWidth * zoom), y);
        ctx.stroke();
      }
    }

    // Elevation overlay
    if (showElevationOverlay) {
      for (const reg of revision.elevationData.regions) {
        const rx = Math.round(pan.x + reg.rect.x * zoom);
        const ry = Math.round(pan.y + reg.rect.y * zoom);
        const rw = Math.round(reg.rect.width * zoom);
        const rh = Math.round(reg.rect.height * zoom);
        ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.5;
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeRect(rx + 0.5, ry + 0.5, rw, rh);
      }
      for (const ramp of revision.elevationData.ramps) {
        const rx = Math.round(pan.x + ramp.rect.x * zoom);
        const ry = Math.round(pan.y + ramp.rect.y * zoom);
        const rw = Math.round(ramp.rect.width * zoom);
        const rh = Math.round(ramp.rect.height * zoom);
        ctx.fillStyle = 'rgba(250, 204, 21, 0.2)';
        ctx.strokeStyle = '#facc15';
        ctx.lineWidth = 1.5;
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeRect(rx + 0.5, ry + 0.5, rw, rh);
      }
    }

    // Collision overlay
    if (showCollisionOverlay) {
      for (const ov of revision.collisionData.cellOverrides) {
        const rx = Math.round(pan.x + ov.col * revision.gridConfig.tileWidth * zoom);
        const ry = Math.round(pan.y + ov.row * revision.gridConfig.tileHeight * zoom);
        const rw = Math.round(revision.gridConfig.tileWidth * zoom);
        const rh = Math.round(revision.gridConfig.tileHeight * zoom);
        ctx.fillStyle =
          ov.mode === 'bridge_deck_walkable' || ov.mode === 'walkable'
            ? 'rgba(16, 185, 129, 0.35)'
            : ov.mode === 'water'
              ? 'rgba(56, 189, 248, 0.35)'
              : 'rgba(244, 63, 94, 0.35)';
        ctx.fillRect(rx, ry, rw, rh);
      }

      for (const obj of revision.placedObjects) {
        if (!obj.visible) continue;
        const defRev = obj.objectRevisionId ? lookup.objectsByRevisionId[obj.objectRevisionId] : undefined;
        const shape = defRev ? defRev.collisionShape : obj.blueprintFallback?.collisionShape;
        if (!shape || shape.shape === 'none') continue;
        ctx.fillStyle = 'rgba(244, 63, 94, 0.32)';
        ctx.strokeStyle = '#fb7185';
        ctx.lineWidth = 1.5;
        if (shape.shape === 'rect') {
          ctx.fillRect(
            Math.round(pan.x + (obj.worldX + shape.offsetX * obj.scale) * zoom),
            Math.round(pan.y + (obj.worldY + shape.offsetY * obj.scale) * zoom),
            Math.round(shape.width * obj.scale * zoom),
            Math.round(shape.height * obj.scale * zoom),
          );
        } else {
          ctx.beginPath();
          ctx.arc(
            Math.round(pan.x + (obj.worldX + shape.offsetX * obj.scale) * zoom),
            Math.round(pan.y + (obj.worldY + shape.offsetY * obj.scale) * zoom),
            Math.max(2, shape.radius * obj.scale * zoom),
            0,
            Math.PI * 2,
          );
          ctx.fill();
          ctx.stroke();
        }
      }
    }

    // Active rect-fill drag preview
    if (dragState?.kind === 'rect') {
      const minC = Math.min(dragState.startCol, dragState.curCol);
      const maxC = Math.max(dragState.startCol, dragState.curCol);
      const minR = Math.min(dragState.startRow, dragState.curRow);
      const maxR = Math.max(dragState.startRow, dragState.curRow);
      ctx.fillStyle = 'rgba(99, 102, 241, 0.25)';
      ctx.strokeStyle = '#818cf8';
      ctx.lineWidth = 2;
      const rx = Math.round(pan.x + minC * revision.gridConfig.tileWidth * zoom);
      const ry = Math.round(pan.y + minR * revision.gridConfig.tileHeight * zoom);
      const rw = Math.round((maxC - minC + 1) * revision.gridConfig.tileWidth * zoom);
      const rh = Math.round((maxR - minR + 1) * revision.gridConfig.tileHeight * zoom);
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeRect(rx + 0.5, ry + 0.5, rw, rh);
    }

    // Spawn point markers
    for (const sp of revision.spawnPoints) {
      const sx = Math.round(pan.x + sp.worldX * zoom);
      const sy = Math.round(pan.y + sp.worldY * zoom);
      ctx.strokeStyle = '#34d399';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(sx, sy, 6, 0, Math.PI * 2);
      ctx.stroke();
    }
  }, [
    revision,
    lookup,
    offscreenCache,
    zoom,
    pan,
    showGrid,
    showCollisionOverlay,
    showElevationOverlay,
    showAnchorGuides,
    selectedInstanceId,
    depthPreviewEnabled,
    testActor,
    dragState,
  ]);

  const handleMouseDown = (event: React.MouseEvent<HTMLCanvasElement>) => {
    const pos = screenToWorld(event.clientX, event.clientY);
    setCursorWorld({ x: pos.worldX, y: pos.worldY, col: pos.col, row: pos.row });

    if (event.button === 1 || event.button === 2 || activeTool === 'pan') {
      setDragState({
        kind: 'pan',
        startMouseX: event.clientX,
        startMouseY: event.clientY,
        startPanX: pan.x,
        startPanY: pan.y,
      });
      return;
    }

    if (activeTool === 'paint_terrain') {
      onPaintCell(pos.col, pos.row);
      setDragState({ kind: 'paint' });
    } else if (activeTool === 'erase_terrain') {
      onEraseCell(pos.col, pos.row);
      setDragState({ kind: 'erase' });
    } else if (activeTool === 'rect_fill') {
      setDragState({
        kind: 'rect',
        startCol: pos.col,
        startRow: pos.row,
        curCol: pos.col,
        curRow: pos.row,
      });
    } else if (activeTool === 'paint_collision') {
      onPaintCollisionCell(pos.col, pos.row);
      setDragState({ kind: 'collision' });
    } else if (activeTool === 'place_object' || activeTool === 'place_structure') {
      onPlaceAt(pos.worldX, pos.worldY);
    } else if (activeTool === 'depth_preview') {
      onMoveTestActor(pos.worldX, pos.worldY);
      setDragState({ kind: 'move_actor' });
    } else if (activeTool === 'select') {
      onSelectInstanceAt(pos.worldX, pos.worldY);
      if (selectedInstanceId) {
        setDragState({ kind: 'move_instance' });
      }
    }
  };

  const handleMouseMove = (event: React.MouseEvent<HTMLCanvasElement>) => {
    const pos = screenToWorld(event.clientX, event.clientY);
    setCursorWorld({ x: pos.worldX, y: pos.worldY, col: pos.col, row: pos.row });

    if (!dragState) return;
    if (dragState.kind === 'pan') {
      setPan({
        x: Math.round(dragState.startPanX + (event.clientX - dragState.startMouseX)),
        y: Math.round(dragState.startPanY + (event.clientY - dragState.startMouseY)),
      });
    } else if (dragState.kind === 'paint') {
      onPaintCell(pos.col, pos.row);
    } else if (dragState.kind === 'erase') {
      onEraseCell(pos.col, pos.row);
    } else if (dragState.kind === 'collision') {
      onPaintCollisionCell(pos.col, pos.row);
    } else if (dragState.kind === 'rect') {
      setDragState({ ...dragState, curCol: pos.col, curRow: pos.row });
    } else if (dragState.kind === 'move_actor') {
      onMoveTestActor(pos.worldX, pos.worldY);
    } else if (dragState.kind === 'move_instance' && selectedInstanceId) {
      onMoveSelectedInstance(pos.worldX, pos.worldY);
    }
  };

  const handleMouseUp = () => {
    if (dragState?.kind === 'rect') {
      onRectFill(dragState.startCol, dragState.startRow, dragState.curCol, dragState.curRow);
    }
    setDragState(null);
  };

  const actorEval = useMemo(
    () =>
      evaluateWorldPointCollisionAndElevation(revision, testActor.worldX, testActor.worldY, lookup, {
        actorElevationTier: testActor.elevationTier,
      }),
    [revision, testActor.worldX, testActor.worldY, testActor.elevationTier, lookup],
  );

  return (
    <div className="rounded-xl border border-slate-800 bg-[#0d121c] overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-3.5 py-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center rounded-lg border border-slate-700 bg-slate-900 p-0.5">
            <button
              type="button"
              aria-label="Zoom out map"
              onClick={() =>
                setZoom((z) => {
                  const idx = ZOOM_STEPS.findIndex((s) => s >= z);
                  return ZOOM_STEPS[Math.max(0, (idx === -1 ? 1 : idx) - 1)];
                })
              }
              className="p-1 text-slate-300 hover:text-white"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <span className="px-2 font-mono tabular-nums text-white">{zoom}×</span>
            <button
              type="button"
              aria-label="Zoom in map"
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
            onClick={() => {
              setZoom(1);
              setPan({ x: 16, y: 16 });
            }}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-slate-300 hover:text-white"
          >
            <RotateCcw className="h-3 w-3" />
            <span>Reset View</span>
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
            onClick={() => setShowCollisionOverlay((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium ${
              showCollisionOverlay
                ? 'bg-rose-600/80 text-white'
                : 'border border-slate-700 bg-slate-900 text-slate-300'
            }`}
          >
            <Eye className="h-3.5 w-3.5" />
            <span>Collision</span>
          </button>

          <button
            type="button"
            onClick={() => setShowElevationOverlay((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium ${
              showElevationOverlay
                ? 'bg-sky-600/80 text-white'
                : 'border border-slate-700 bg-slate-900 text-slate-300'
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            <span>Elevation</span>
          </button>

          <button
            type="button"
            onClick={() => setShowAnchorGuides((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium ${
              showAnchorGuides
                ? 'bg-amber-600/80 text-white'
                : 'border border-slate-700 bg-slate-900 text-slate-300'
            }`}
          >
            <Compass className="h-3.5 w-3.5" />
            <span>Anchors</span>
          </button>
        </div>
      </div>

      <div className="bg-[#070b12] p-2">
        <canvas
          ref={canvasRef}
          width={VIEW_W}
          height={VIEW_H}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={handleMouseUp}
          onContextMenu={(e) => e.preventDefault()}
          style={{ imageRendering: 'pixelated' }}
          className={`w-full h-auto rounded border border-slate-800 ${
            activeTool === 'pan' ? 'cursor-grab' : 'cursor-crosshair'
          }`}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 px-3.5 py-2 text-[11px] text-slate-300 font-mono tabular-nums">
        <span>
          Grid: {revision.gridConfig.columns}×{revision.gridConfig.rows} ({revision.gridConfig.tileWidth}×
          {revision.gridConfig.tileHeight}px)
        </span>
        <span>
          {cursorWorld
            ? `Cursor: (${cursorWorld.x}, ${cursorWorld.y}) · Tile (${cursorWorld.col}, ${cursorWorld.row})`
            : 'Cursor: —'}
        </span>
        {depthPreviewEnabled && (
          <span className={actorEval.walkable ? 'text-emerald-300' : 'text-rose-300'}>
            Depth Actor ({testActor.worldX}, {testActor.worldY}) · Tier {actorEval.elevationTier} ·{' '}
            {actorEval.mode} ({actorEval.walkable ? 'walkable' : 'blocked'})
          </span>
        )}
      </div>
    </div>
  );
}
