import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Compass,
  Focus,
  Grid3x3,
  Layers,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCcw,
} from 'lucide-react';
import {
  type PlaygroundDepthDebugSummary,
  type ResolvedPlaygroundVisualFrame,
  buildPlaygroundRenderState,
  computePlaygroundCameraTransform,
} from '../../character-playground/index.ts';
import type {
  PlaygroundCameraConfig,
  PlaygroundCollisionConfig,
  PlaygroundDebugConfig,
  PlaygroundMovementState,
} from '../../character-playground/index.ts';
import type { MapDefinitionsLookup, MapRevision } from '../../environment-studio/index.ts';
import type { PixelBuffer } from '../../pixel-editor/index.ts';

export interface PlaygroundCanvasProps {
  mapRevision: MapRevision;
  definitionsLookup: MapDefinitionsLookup;
  buffersBySha: Record<string, PixelBuffer | undefined>;
  characterLabel: string | null;
  visualFrame: ResolvedPlaygroundVisualFrame | null;
  movement: PlaygroundMovementState;
  collision: PlaygroundCollisionConfig;
  camera: PlaygroundCameraConfig;
  debug: PlaygroundDebugConfig;
  onFreePanCamera: (centerX: number, centerY: number) => void;
  onZoomChange: (zoom: number) => void;
  onCameraModeChange: (mode: PlaygroundCameraConfig['mode']) => void;
  onResetCamera: () => void;
  onToggleTesting: () => void;
  onTogglePause: () => void;
  onResetToSpawn: () => void;
  onKeyVectorChange: (dx: number, dy: number) => void;
  onStepNudge: (dx: number, dy: number) => void;
  onDepthDebugChange?: (summary: PlaygroundDepthDebugSummary) => void;
}

const VIEW_W = 800;
const VIEW_H = 540;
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

export function PlaygroundCanvas({
  mapRevision,
  definitionsLookup,
  buffersBySha,
  characterLabel,
  visualFrame,
  movement,
  collision,
  camera,
  debug,
  onFreePanCamera,
  onZoomChange,
  onCameraModeChange,
  onResetCamera,
  onToggleTesting,
  onTogglePause,
  onResetToSpawn,
  onKeyVectorChange,
  onStepNudge,
  onDepthDebugChange,
}: PlaygroundCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const pressedKeysRef = useRef<Set<string>>(new Set());
  const cameraCenterRef = useRef<{ x: number; y: number } | null>(null);
  const onDepthDebugChangeRef = useRef(onDepthDebugChange);
  onDepthDebugChangeRef.current = onDepthDebugChange;
  const lastDepthDebugSigRef = useRef<string>('');
  const [stageFocused, setStageFocused] = useState(false);
  const [panDrag, setPanDrag] = useState<{
    startMouseX: number;
    startMouseY: number;
    startCenterX: number;
    startCenterY: number;
  } | null>(null);

  const offscreenCache = useMemo(() => {
    const map = new Map<string, HTMLCanvasElement>();
    for (const [sha, buf] of Object.entries(buffersBySha)) {
      if (buf) {
        map.set(sha, bufferToOffscreenCanvas(buf));
      }
    }
    return map;
  }, [buffersBySha]);

  const mapWidthPx = mapRevision.gridConfig.columns * mapRevision.gridConfig.tileWidth;
  const mapHeightPx = mapRevision.gridConfig.rows * mapRevision.gridConfig.tileHeight;

  const cameraTransform = useMemo(
    () =>
      computePlaygroundCameraTransform({
        camera,
        previousCenter: cameraCenterRef.current,
        characterWorldX: movement.worldX,
        characterWorldY: movement.worldY,
        characterElevationPx: movement.elevationPx,
        mapWidthPx,
        mapHeightPx,
        viewportWidth: VIEW_W,
        viewportHeight: VIEW_H,
        deltaSeconds: 0.05,
      }),
    [
      camera,
      movement.worldX,
      movement.worldY,
      movement.elevationPx,
      mapWidthPx,
      mapHeightPx,
    ],
  );

  useEffect(() => {
    cameraCenterRef.current = { x: cameraTransform.centerX, y: cameraTransform.centerY };
  }, [cameraTransform.centerX, cameraTransform.centerY]);

  const renderDimensions = useMemo(() => {
    if (!visualFrame) return { width: 32, height: 48 };
    return {
      width: visualFrame.sourceRegion?.width ?? visualFrame.naturalDimensions.width,
      height: visualFrame.sourceRegion?.height ?? visualFrame.naturalDimensions.height,
    };
  }, [visualFrame]);

  const renderState = useMemo(
    () =>
      buildPlaygroundRenderState({
        revision: mapRevision,
        lookup: definitionsLookup,
        viewport: cameraTransform.viewportWorldRect,
        movement,
        collision,
        visualDimensions: renderDimensions,
        actorLabel: characterLabel ?? 'No Character',
      }),
    [
      mapRevision,
      definitionsLookup,
      cameraTransform.viewportWorldRect,
      movement,
      collision,
      renderDimensions,
      characterLabel,
    ],
  );

  useEffect(() => {
    const sig = JSON.stringify(renderState.depthDebug);
    if (sig !== lastDepthDebugSigRef.current) {
      lastDepthDebugSigRef.current = sig;
      onDepthDebugChangeRef.current?.(renderState.depthDebug);
    }
  }, [renderState.depthDebug]);

  // Keyboard WASD + Arrow keys handling when Playground stage is focused
  const recomputeVectorFromKeys = () => {
    const keys = pressedKeysRef.current;
    let dx = 0;
    let dy = 0;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) dx -= 1;
    if (keys.has('KeyD') || keys.has('ArrowRight')) dx += 1;
    if (keys.has('KeyW') || keys.has('ArrowUp')) dy -= 1;
    if (keys.has('KeyS') || keys.has('ArrowDown')) dy += 1;
    onKeyVectorChange(dx, dy);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (
      event.code === 'KeyW' ||
      event.code === 'KeyA' ||
      event.code === 'KeyS' ||
      event.code === 'KeyD' ||
      event.code === 'ArrowUp' ||
      event.code === 'ArrowDown' ||
      event.code === 'ArrowLeft' ||
      event.code === 'ArrowRight'
    ) {
      event.preventDefault();
      if (!pressedKeysRef.current.has(event.code)) {
        pressedKeysRef.current.add(event.code);
        recomputeVectorFromKeys();
      }
    }
  };

  const handleKeyUp = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (pressedKeysRef.current.has(event.code)) {
      pressedKeysRef.current.delete(event.code);
      recomputeVectorFromKeys();
    }
  };

  const handleBlur = () => {
    setStageFocused(false);
    if (pressedKeysRef.current.size > 0) {
      pressedKeysRef.current.clear();
      onKeyVectorChange(0, 0);
    }
  };

  // Canvas 2D nearest-neighbor rendering
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (canvas.width !== VIEW_W || canvas.height !== VIEW_H) {
      canvas.width = VIEW_W;
      canvas.height = VIEW_H;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const z = cameraTransform.zoom;
    const panX = cameraTransform.panX;
    const panY = cameraTransform.panY;

    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#070b12';
    ctx.fillRect(0, 0, VIEW_W, VIEW_H);

    // Map base backdrop
    ctx.fillStyle = '#132018';
    ctx.fillRect(panX, panY, Math.round(mapWidthPx * z), Math.round(mapHeightPx * z));

    for (const cmd of renderState.commands) {
      const sx = Math.round(panX + cmd.drawX * z);
      const sy = Math.round(panY + cmd.drawY * z);
      const sw = Math.max(1, Math.round(cmd.drawWidth * z));
      const sh = Math.max(1, Math.round(cmd.drawHeight * z));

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
          const dot = Math.max(3, Math.round(4 * z));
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
        const spriteBufCanvas = visualFrame
          ? offscreenCache.get(visualFrame.sourceBlobSha256)
          : undefined;
        const charScale = collision.spriteScale * z;
        const drawW = Math.max(1, Math.round(renderDimensions.width * charScale));
        const drawH = Math.max(1, Math.round(renderDimensions.height * charScale));
        const charScreenLeft = Math.round(
          panX +
            (movement.worldX -
              collision.groundAnchorX * collision.spriteScale +
              (visualFrame?.offsetX ?? 0) * collision.spriteScale) *
              z,
        );
        const charScreenTop = Math.round(
          panY +
            (movement.worldY -
              collision.groundAnchorY * collision.spriteScale -
              movement.elevationPx +
              (visualFrame?.offsetY ?? 0) * collision.spriteScale) *
              z,
        );

        // Ground shadow indicator
        const anchorScreenX = Math.round(panX + movement.worldX * z);
        const anchorScreenY = Math.round(panY + (movement.worldY - movement.elevationPx) * z);
        ctx.fillStyle = 'rgba(2, 6, 23, 0.45)';
        ctx.beginPath();
        ctx.ellipse(
          anchorScreenX,
          anchorScreenY,
          Math.max(6, Math.round(10 * z)),
          Math.max(3, Math.round(4 * z)),
          0,
          0,
          Math.PI * 2,
        );
        ctx.fill();

        if (spriteBufCanvas && visualFrame) {
          const srcX = visualFrame.sourceRegion?.x ?? 0;
          const srcY = visualFrame.sourceRegion?.y ?? 0;
          const srcW = visualFrame.sourceRegion?.width ?? visualFrame.naturalDimensions.width;
          const srcH = visualFrame.sourceRegion?.height ?? visualFrame.naturalDimensions.height;

          ctx.save();
          ctx.imageSmoothingEnabled = false;
          ctx.translate(charScreenLeft + drawW / 2, charScreenTop + drawH / 2);
          ctx.scale(visualFrame.flipX ? -1 : 1, visualFrame.flipY ? -1 : 1);
          ctx.drawImage(
            spriteBufCanvas,
            srcX,
            srcY,
            srcW,
            srcH,
            -drawW / 2,
            -drawH / 2,
            drawW,
            drawH,
          );
          ctx.restore();
        } else {
          // Unselected / loading fallback guide
          ctx.fillStyle = 'rgba(56, 189, 248, 0.35)';
          ctx.fillRect(charScreenLeft, charScreenTop, drawW, drawH);
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(charScreenLeft + 0.5, charScreenTop + 0.5, drawW, drawH);
        }

        if (debug.showDebugOverlay && debug.showCharacterAnchorAndBounds) {
          // Visual bounds outline
          ctx.strokeStyle = 'rgba(250, 204, 21, 0.8)';
          ctx.setLineDash([4, 3]);
          ctx.lineWidth = 1;
          ctx.strokeRect(charScreenLeft + 0.5, charScreenTop + 0.5, drawW, drawH);
          ctx.setLineDash([]);

          // Ground anchor crosshair
          ctx.strokeStyle = '#10b981';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(anchorScreenX - 6, anchorScreenY + 0.5);
          ctx.lineTo(anchorScreenX + 6, anchorScreenY + 0.5);
          ctx.moveTo(anchorScreenX + 0.5, anchorScreenY - 6);
          ctx.lineTo(anchorScreenX + 0.5, anchorScreenY + 6);
          ctx.stroke();
        }
      }

      ctx.restore();
    }

    // Tile grid overlay
    if (debug.showDebugOverlay && debug.showTileGrid) {
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
      ctx.lineWidth = 1;
      for (let c = 0; c <= mapRevision.gridConfig.columns; c += 1) {
        const x = Math.round(panX + c * mapRevision.gridConfig.tileWidth * z) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, panY);
        ctx.lineTo(x, Math.round(panY + mapHeightPx * z));
        ctx.stroke();
      }
      for (let r = 0; r <= mapRevision.gridConfig.rows; r += 1) {
        const y = Math.round(panY + r * mapRevision.gridConfig.tileHeight * z) + 0.5;
        ctx.beginPath();
        ctx.moveTo(panX, y);
        ctx.lineTo(Math.round(panX + mapWidthPx * z), y);
        ctx.stroke();
      }
    }

    // Elevation overlay
    if (debug.showDebugOverlay && debug.showElevationOverlay) {
      for (const reg of mapRevision.elevationData.regions) {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.5;
        const rx = Math.round(panX + reg.rect.x * z);
        const ry = Math.round(panY + reg.rect.y * z);
        const rw = Math.round(reg.rect.width * z);
        const rh = Math.round(reg.rect.height * z);
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeRect(rx + 0.5, ry + 0.5, rw, rh);
      }
      for (const ramp of mapRevision.elevationData.ramps) {
        ctx.fillStyle = 'rgba(250, 204, 21, 0.18)';
        ctx.strokeStyle = '#facc15';
        ctx.lineWidth = 1.5;
        const rx = Math.round(panX + ramp.rect.x * z);
        const ry = Math.round(panY + ramp.rect.y * z);
        const rw = Math.round(ramp.rect.width * z);
        const rh = Math.round(ramp.rect.height * z);
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeRect(rx + 0.5, ry + 0.5, rw, rh);
      }
    }

    // Collision footprint + map obstacle overlay
    if (debug.showDebugOverlay && debug.showCollisionBoxes) {
      for (const ov of mapRevision.collisionData.cellOverrides) {
        const rx = Math.round(panX + ov.col * mapRevision.gridConfig.tileWidth * z);
        const ry = Math.round(panY + ov.row * mapRevision.gridConfig.tileHeight * z);
        const rw = Math.round(mapRevision.gridConfig.tileWidth * z);
        const rh = Math.round(mapRevision.gridConfig.tileHeight * z);
        ctx.fillStyle =
          ov.mode === 'bridge_deck_walkable' || ov.mode === 'walkable'
            ? 'rgba(16, 185, 129, 0.24)'
            : 'rgba(244, 63, 94, 0.24)';
        ctx.fillRect(rx, ry, rw, rh);
      }

      // Character explicit collision footprint box/circle
      if (collision.footprint.shape === 'rect') {
        const fx = Math.round(panX + (movement.worldX + collision.footprint.offsetX) * z);
        const fy = Math.round(
          panY + (movement.worldY - movement.elevationPx + collision.footprint.offsetY) * z,
        );
        const fw = Math.round(collision.footprint.width * z);
        const fh = Math.round(collision.footprint.height * z);
        ctx.fillStyle = collision.collisionEnabled
          ? 'rgba(16, 185, 129, 0.25)'
          : 'rgba(245, 158, 11, 0.25)';
        ctx.strokeStyle = collision.collisionEnabled ? '#34d399' : '#f59e0b';
        ctx.lineWidth = 1.5;
        ctx.fillRect(fx, fy, fw, fh);
        ctx.strokeRect(fx + 0.5, fy + 0.5, fw, fh);
      } else if (collision.footprint.shape === 'circle') {
        const fx = Math.round(panX + (movement.worldX + collision.footprint.offsetX) * z);
        const fy = Math.round(
          panY + (movement.worldY - movement.elevationPx + collision.footprint.offsetY) * z,
        );
        ctx.fillStyle = collision.collisionEnabled
          ? 'rgba(16, 185, 129, 0.25)'
          : 'rgba(245, 158, 11, 0.25)';
        ctx.strokeStyle = collision.collisionEnabled ? '#34d399' : '#f59e0b';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(fx, fy, Math.max(3, collision.footprint.radius * z), 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
  }, [
    cameraTransform,
    mapRevision,
    mapWidthPx,
    mapHeightPx,
    renderState.commands,
    offscreenCache,
    visualFrame,
    collision,
    movement,
    renderDimensions,
    debug,
  ]);

  const handleMouseDown = (event: React.MouseEvent<HTMLCanvasElement>) => {
    stageContainerRef.current?.focus();
    if (camera.mode === 'free' || event.button === 1 || event.button === 2) {
      setPanDrag({
        startMouseX: event.clientX,
        startMouseY: event.clientY,
        startCenterX: cameraTransform.centerX,
        startCenterY: cameraTransform.centerY,
      });
    }
  };

  const handleMouseMove = (event: React.MouseEvent<HTMLCanvasElement>) => {
    if (!panDrag) return;
    const dxWorld = (event.clientX - panDrag.startMouseX) / cameraTransform.zoom;
    const dyWorld = (event.clientY - panDrag.startMouseY) / cameraTransform.zoom;
    if (camera.mode !== 'free') {
      onCameraModeChange('free');
    }
    onFreePanCamera(
      Math.round(panDrag.startCenterX - dxWorld),
      Math.round(panDrag.startCenterY - dyWorld),
    );
  };

  const handleMouseUp = () => {
    setPanDrag(null);
  };

  return (
    <div
      ref={stageContainerRef}
      tabIndex={0}
      aria-label="Character Playground Interactive Stage"
      onFocus={() => setStageFocused(true)}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      className={`rounded-xl border bg-[#0d121c] outline-none transition-colors ${
        stageFocused ? 'border-indigo-500/80' : 'border-slate-800'
      }`}
    >
      {/* Top Stage Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-3.5 py-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleTesting}
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium whitespace-nowrap ${
              movement.testingEnabled
                ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                : 'border border-slate-700 bg-slate-900 text-slate-300 hover:text-white'
            }`}
          >
            {movement.testingEnabled ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
            <span>{movement.testingEnabled ? 'Testing Active' : 'Testing Stopped'}</span>
          </button>

          <button
            type="button"
            onClick={onTogglePause}
            className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 font-medium whitespace-nowrap ${
              movement.paused
                ? 'border-amber-500/50 bg-amber-950/40 text-amber-200'
                : 'border-slate-700 bg-slate-900 text-slate-300 hover:text-white'
            }`}
          >
            <span>{movement.paused ? 'Resume' : 'Pause'}</span>
          </button>

          <button
            type="button"
            onClick={onResetToSpawn}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-200 hover:bg-slate-800 whitespace-nowrap"
          >
            <RotateCcw className="h-3 w-3" />
            <span>Reset Spawn</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() =>
              onCameraModeChange(camera.mode === 'follow' ? 'free' : 'follow')
            }
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium whitespace-nowrap ${
              camera.mode === 'follow'
                ? 'bg-indigo-600/80 text-white'
                : 'border border-slate-700 bg-slate-900 text-slate-200'
            }`}
          >
            <Focus className="h-3.5 w-3.5" />
            <span>{camera.mode === 'follow' ? 'Camera: Follow' : 'Camera: Free Pan'}</span>
          </button>

          <div className="flex items-center rounded-lg border border-slate-700 bg-slate-900 p-0.5">
            <button
              type="button"
              aria-label="Zoom out playground camera"
              onClick={() => {
                const idx = ZOOM_STEPS.findIndex((s) => s >= camera.zoom);
                onZoomChange(ZOOM_STEPS[Math.max(0, (idx === -1 ? 1 : idx) - 1)]);
              }}
              className="p-1 text-slate-300 hover:text-white"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <span className="px-2 font-mono tabular-nums text-white">{camera.zoom}×</span>
            <button
              type="button"
              aria-label="Zoom in playground camera"
              onClick={() => {
                const idx = ZOOM_STEPS.findIndex((s) => s > camera.zoom);
                onZoomChange(
                  idx === -1 ? ZOOM_STEPS[ZOOM_STEPS.length - 1] : ZOOM_STEPS[idx],
                );
              }}
              className="p-1 text-slate-300 hover:text-white"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={onResetCamera}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-slate-300 hover:text-white whitespace-nowrap"
          >
            <Compass className="h-3 w-3" />
            <span>Reset Camera</span>
          </button>
        </div>
      </div>

      {/* Interactive Canvas */}
      <div className="relative bg-[#070b12] p-2">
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
            camera.mode === 'free' ? 'cursor-grab' : 'cursor-crosshair'
          }`}
        />

        {!stageFocused && (
          <div className="pointer-events-none absolute bottom-4 left-4 rounded-md border border-slate-700/80 bg-slate-950/85 px-2.5 py-1 text-[11px] text-slate-300">
            Click stage &amp; use <span className="font-mono text-white">WASD</span> / Arrow keys
            to move · {camera.mode === 'free' ? 'Drag to pan camera' : 'Follow camera locked'}
          </div>
        )}
      </div>

      {/* Bottom Stage Telemetry + Accessible On-Screen Step Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 px-3.5 py-2 text-[11px] text-slate-300">
        <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums">
          <span>
            Pos: ({Math.round(movement.worldX)}, {Math.round(movement.worldY)})
          </span>
          <span>
            Tile: ({Math.floor(movement.worldX / mapRevision.gridConfig.tileWidth)},{' '}
            {Math.floor(movement.worldY / mapRevision.gridConfig.tileHeight)})
          </span>
          <span>Tier: {movement.elevationTier}</span>
          <span>Dir: {movement.facingDirectionId}</span>
        </div>

        <div className="flex items-center gap-1">
          <span className="text-slate-400 mr-1">Nudge:</span>
          <button
            type="button"
            aria-label="Move Left"
            onClick={() => onStepNudge(-1, 0)}
            className="rounded border border-slate-700 bg-slate-900 p-1 text-slate-200 hover:bg-slate-800"
          >
            <ArrowLeft className="h-3 w-3" />
          </button>
          <button
            type="button"
            aria-label="Move Up"
            onClick={() => onStepNudge(0, -1)}
            className="rounded border border-slate-700 bg-slate-900 p-1 text-slate-200 hover:bg-slate-800"
          >
            <ArrowUp className="h-3 w-3" />
          </button>
          <button
            type="button"
            aria-label="Move Down"
            onClick={() => onStepNudge(0, 1)}
            className="rounded border border-slate-700 bg-slate-900 p-1 text-slate-200 hover:bg-slate-800"
          >
            <ArrowDown className="h-3 w-3" />
          </button>
          <button
            type="button"
            aria-label="Move Right"
            onClick={() => onStepNudge(1, 0)}
            className="rounded border border-slate-700 bg-slate-900 p-1 text-slate-200 hover:bg-slate-800"
          >
            <ArrowRight className="h-3 w-3" />
          </button>
        </div>

        <div className="flex items-center gap-2 text-slate-400">
          <span className="inline-flex items-center gap-1">
            <Grid3x3 className="h-3 w-3" /> {mapRevision.gridConfig.columns}×
            {mapRevision.gridConfig.rows}
          </span>
          <span className="inline-flex items-center gap-1">
            <Layers className="h-3 w-3" /> Sort #{renderState.depthDebug.characterCommandIndex}
          </span>
        </div>
      </div>
    </div>
  );
}
