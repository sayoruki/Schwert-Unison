import { useState } from 'react';
import {
  AlertTriangle,
  Camera,
  ChevronLeft,
  ChevronRight,
  Footprints,
  Pause,
  Play,
  Shield,
  Sliders,
  Terminal,
} from 'lucide-react';
import type {
  CharacterCapabilityReport,
  PlaygroundAnimationTestState,
  PlaygroundCameraConfig,
  PlaygroundCollisionConfig,
  PlaygroundDebugConfig,
  PlaygroundDepthDebugSummary,
  PlaygroundEventLogEntry,
  PlaygroundMapPin,
  PlaygroundMovementState,
  ResolvedPlaygroundVisualFrame,
} from '../../character-playground/index.ts';
import type { PlaygroundCatalogMapOption } from '../../character-playground/serverPlayground.ts';

type InspectorTab = 'controls' | 'animation_camera' | 'debug_log';

export interface PlaygroundControlsPanelsProps {
  maps: PlaygroundCatalogMapOption[];
  mapPin: PlaygroundMapPin;
  onSelectMapRevision: (opt: PlaygroundCatalogMapOption, revisionId: string) => void;
  capability: CharacterCapabilityReport | null;
  movement: PlaygroundMovementState;
  collision: PlaygroundCollisionConfig;
  camera: PlaygroundCameraConfig;
  animationState: PlaygroundAnimationTestState;
  debug: PlaygroundDebugConfig;
  visualFrame: ResolvedPlaygroundVisualFrame | null;
  pointEvalSummary: {
    walkable: boolean;
    mode: string;
    source: string;
    onRampId: string | null;
    activeElevationRegionId: string | null;
  };
  depthDebug: PlaygroundDepthDebugSummary | null;
  eventLog: PlaygroundEventLogEntry[];
  onMovementChange: (patch: Partial<PlaygroundMovementState>) => void;
  onCollisionChange: (patch: Partial<PlaygroundCollisionConfig>) => void;
  onCameraChange: (patch: Partial<PlaygroundCameraConfig>) => void;
  onResetCamera: () => void;
  onAnimationChange: (patch: Partial<PlaygroundAnimationTestState>) => void;
  onStepAnimationFrame: (delta: number) => void;
  onSelectDirection: (dirId: string) => void;
  onDebugChange: (patch: Partial<PlaygroundDebugConfig>) => void;
  onClearEventLog: () => void;
  compactOverlay?: boolean;
}

export function PlaygroundControlsPanels({
  maps,
  mapPin,
  onSelectMapRevision,
  capability,
  movement,
  collision,
  camera,
  animationState,
  debug,
  visualFrame,
  pointEvalSummary,
  depthDebug,
  eventLog,
  onMovementChange,
  onCollisionChange,
  onCameraChange,
  onResetCamera,
  onAnimationChange,
  onStepAnimationFrame,
  onSelectDirection,
  onDebugChange,
  onClearEventLog,
  compactOverlay = false,
}: PlaygroundControlsPanelsProps) {
  const [tab, setTab] = useState<InspectorTab>('controls');

  const activeMapOption =
    maps.find((m) => m.mapId === mapPin.mapId && m.source === mapPin.source) ?? maps[0];

  const availableDirections = capability?.availableDirections ?? [];
  const availableCategories = Array.from(
    new Set((capability?.availableAnimations ?? []).map((a) => a.category)),
  );

  return (
    <aside
      className={`rounded-xl border border-slate-800 bg-[#0d121c] flex flex-col overflow-hidden text-xs ${
        compactOverlay ? 'h-full shadow-2xl border-slate-700/90 bg-[#0d121c]/95 backdrop-blur-md' : ''
      }`}
    >
      {/* Sub-navigation */}
      <div
        role="tablist"
        aria-label="Playground Inspector Sections"
        className="grid grid-cols-3 border-b border-slate-800 bg-slate-950/60 p-1 gap-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'controls'}
          onClick={() => setTab('controls')}
          className={`flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 font-medium ${
            tab === 'controls' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
          }`}
        >
          <Footprints className="h-3.5 w-3.5" />
          <span>Move &amp; Hitbox</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'animation_camera'}
          onClick={() => setTab('animation_camera')}
          className={`flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 font-medium ${
            tab === 'animation_camera'
              ? 'bg-indigo-600 text-white'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          <Camera className="h-3.5 w-3.5" />
          <span>Anim &amp; Cam</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'debug_log'}
          onClick={() => setTab('debug_log')}
          className={`flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 font-medium ${
            tab === 'debug_log' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
          }`}
        >
          <Terminal className="h-3.5 w-3.5" />
          <span>Debug &amp; Log</span>
        </button>
      </div>

      <div
        className={`p-3.5 space-y-4 overflow-y-auto ${
          compactOverlay ? 'flex-1 min-h-0' : 'max-h-[680px]'
        }`}
      >
        {tab === 'controls' && (
          <>
            {/* Read-Only Environment Map Pin */}
            <div className="space-y-2 border-b border-slate-800 pb-3">
              <div className="flex items-center justify-between">
                <h3 className="font-semibold uppercase tracking-wider text-[11px] text-slate-300">
                  Playground Environment (Read-Only)
                </h3>
                <span className="font-mono text-[10px] text-slate-400">
                  rev {mapPin.revisionNumber}
                </span>
              </div>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Map Project</span>
                <select
                  aria-label="Playground map project"
                  value={`${mapPin.source}::${mapPin.mapId}`}
                  onChange={(e) => {
                    const [src, id] = e.target.value.split('::');
                    const found = maps.find((m) => m.source === src && m.mapId === id);
                    if (found) {
                      onSelectMapRevision(found, found.currentRevisionId);
                    }
                  }}
                  className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                >
                  {maps.map((m) => (
                    <option key={`${m.source}::${m.mapId}`} value={`${m.source}::${m.mapId}`}>
                      {m.title}
                    </option>
                  ))}
                </select>
              </label>

              {activeMapOption && (
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Exact Immutable Revision</span>
                  <select
                    aria-label="Exact pinned map revision"
                    value={mapPin.revisionId}
                    onChange={(e) => onSelectMapRevision(activeMapOption, e.target.value)}
                    className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px] text-slate-100"
                  >
                    {activeMapOption.revisions.map((r) => (
                      <option key={r.revisionId} value={r.revisionId}>
                        rev {r.revisionNumber} · {r.operation} ({r.revisionId.slice(0, 12)})
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>

            {/* Movement Controls */}
            <div className="space-y-2.5 border-b border-slate-800 pb-3">
              <div className="flex items-center justify-between">
                <h3 className="font-semibold uppercase tracking-wider text-[11px] text-slate-300">
                  Movement Configuration
                </h3>
                <span className="font-mono tabular-nums text-[11px] text-indigo-300">
                  {movement.speedPxPerSec} px/s
                </span>
              </div>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Movement Speed</span>
                <input
                  type="range"
                  aria-label="Movement speed px per sec"
                  min={20}
                  max={400}
                  step={10}
                  value={movement.speedPxPerSec}
                  onChange={(e) =>
                    onMovementChange({ speedPxPerSec: Number(e.target.value) })
                  }
                  className="w-full accent-indigo-500"
                />
              </label>

              {availableDirections.length > 0 && (
                <div className="space-y-1">
                  <span className="text-[11px] text-slate-400">
                    Facing Direction (Authored Only)
                  </span>
                  <div className="flex flex-wrap gap-1">
                    {availableDirections.map((dir) => (
                      <button
                        key={dir}
                        type="button"
                        onClick={() => onSelectDirection(dir)}
                        className={`rounded px-2 py-1 font-mono text-[11px] ${
                          movement.facingDirectionId === dir
                            ? 'bg-indigo-600 text-white'
                            : 'border border-slate-700 bg-slate-900 text-slate-300 hover:text-white'
                        }`}
                      >
                        {dir}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Collision & Explicit Anchor Configuration */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="font-semibold uppercase tracking-wider text-[11px] text-slate-300 inline-flex items-center gap-1">
                  <Shield className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Collision &amp; Ground Anchor</span>
                </h3>
                <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer">
                  <input
                    type="checkbox"
                    aria-label="Enable collision enforcement"
                    checked={collision.collisionEnabled}
                    onChange={(e) =>
                      onCollisionChange({ collisionEnabled: e.target.checked })
                    }
                    className="accent-emerald-500"
                  />
                  <span className="text-slate-200">Collision On</span>
                </label>
              </div>

              {!collision.collisionEnabled && (
                <div className="rounded-lg border border-amber-500/40 bg-amber-950/30 px-2.5 py-1.5 text-[11px] text-amber-200 flex items-start gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <span>
                    Collision enforcement is disabled (diagnostic pass-through mode active).
                  </span>
                </div>
              )}

              {/* Live Surface Evaluation */}
              <div
                className={`rounded-lg border px-2.5 py-2 text-[11px] font-mono ${
                  pointEvalSummary.walkable
                    ? 'border-emerald-500/30 bg-emerald-950/20 text-emerald-200'
                    : 'border-rose-500/40 bg-rose-950/25 text-rose-200'
                }`}
              >
                <div>
                  Surface: {pointEvalSummary.mode} ({pointEvalSummary.walkable ? 'walkable' : 'blocked'})
                </div>
                <div className="text-[10px] opacity-85 truncate">
                  Source: {pointEvalSummary.source}
                </div>
                {pointEvalSummary.onRampId && (
                  <div className="text-[10px] text-amber-300">
                    Ramp: {pointEvalSummary.onRampId}
                  </div>
                )}
              </div>

              {/* Explicit Anchor + Scale + Footprint */}
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-0.5">
                  <span className="text-[10px] text-slate-400">Ground Anchor X</span>
                  <input
                    type="number"
                    value={collision.groundAnchorX}
                    onChange={(e) =>
                      onCollisionChange({ groundAnchorX: Number(e.target.value) || 0 })
                    }
                    className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100"
                  />
                </label>
                <label className="space-y-0.5">
                  <span className="text-[10px] text-slate-400">Ground Anchor Y</span>
                  <input
                    type="number"
                    value={collision.groundAnchorY}
                    onChange={(e) =>
                      onCollisionChange({ groundAnchorY: Number(e.target.value) || 0 })
                    }
                    className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100"
                  />
                </label>
                <label className="space-y-0.5">
                  <span className="text-[10px] text-slate-400">Sprite Scale</span>
                  <input
                    type="number"
                    min={0.25}
                    max={8}
                    step={0.25}
                    value={collision.spriteScale}
                    onChange={(e) =>
                      onCollisionChange({
                        spriteScale: Math.max(0.25, Math.min(8, Number(e.target.value) || 1)),
                      })
                    }
                    className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100"
                  />
                </label>
                <label className="space-y-0.5">
                  <span className="text-[10px] text-slate-400">Footprint Shape</span>
                  <select
                    value={collision.footprint.shape}
                    onChange={(e) => {
                      const nextShape = e.target.value;
                      if (nextShape === 'none') {
                        onCollisionChange({ footprint: { shape: 'none' } });
                      } else if (nextShape === 'circle') {
                        onCollisionChange({
                          footprint: { shape: 'circle', offsetX: 0, offsetY: -4, radius: 8 },
                        });
                      } else {
                        onCollisionChange({
                          footprint: {
                            shape: 'rect',
                            offsetX: -8,
                            offsetY: -6,
                            width: 16,
                            height: 8,
                          },
                        });
                      }
                    }}
                    className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                  >
                    <option value="rect">Rectangle</option>
                    <option value="circle">Circle</option>
                    <option value="none">Point Only</option>
                  </select>
                </label>
              </div>

              {collision.footprint.shape === 'rect' && (
                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-0.5">
                    <span className="text-[10px] text-slate-400">Footprint Width</span>
                    <input
                      type="number"
                      min={2}
                      max={128}
                      value={collision.footprint.width}
                      onChange={(e) =>
                        onCollisionChange({
                          footprint: {
                            ...collision.footprint,
                            shape: 'rect',
                            offsetX:
                              collision.footprint.shape === 'rect'
                                ? -Math.round((Number(e.target.value) || 16) / 2)
                                : -8,
                            offsetY:
                              collision.footprint.shape === 'rect'
                                ? collision.footprint.offsetY
                                : -6,
                            height:
                              collision.footprint.shape === 'rect'
                                ? collision.footprint.height
                                : 8,
                            width: Math.max(2, Number(e.target.value) || 16),
                          },
                        })
                      }
                      className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100"
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span className="text-[10px] text-slate-400">Footprint Height</span>
                    <input
                      type="number"
                      min={2}
                      max={128}
                      value={collision.footprint.height}
                      onChange={(e) =>
                        onCollisionChange({
                          footprint: {
                            ...collision.footprint,
                            shape: 'rect',
                            offsetX:
                              collision.footprint.shape === 'rect'
                                ? collision.footprint.offsetX
                                : -8,
                            offsetY:
                              collision.footprint.shape === 'rect'
                                ? collision.footprint.offsetY
                                : -6,
                            width:
                              collision.footprint.shape === 'rect'
                                ? collision.footprint.width
                                : 16,
                            height: Math.max(2, Number(e.target.value) || 8),
                          },
                        })
                      }
                      className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100"
                    />
                  </label>
                </div>
              )}
            </div>
          </>
        )}

        {tab === 'animation_camera' && (
          <>
            {/* M4 Animation Playback Tester */}
            <div className="space-y-2.5 border-b border-slate-800 pb-3">
              <div className="flex items-center justify-between">
                <h3 className="font-semibold uppercase tracking-wider text-[11px] text-slate-300">
                  M4 Animation Playback Test
                </h3>
                {visualFrame?.animationRevisionNumber && (
                  <span className="font-mono text-[10px] text-indigo-300">
                    rev {visualFrame.animationRevisionNumber}
                  </span>
                )}
              </div>

              {!capability?.supportsAnimationPlayback ? (
                <div className="rounded-lg border border-amber-500/30 bg-amber-950/25 p-2.5 text-[11px] text-amber-200">
                  Animation playback unavailable: this asset has no Animation Studio records. Static
                  movement preserves the whole sprite without synthesizing frames.
                </div>
              ) : (
                <div className="space-y-2.5">
                  <label className="block space-y-1">
                    <span className="text-[11px] text-slate-400">Authored Animation Category</span>
                    <select
                      aria-label="Animation playback category"
                      value={animationState.selectedCategory}
                      onChange={(e) =>
                        onAnimationChange({
                          selectedCategory: e.target.value,
                          manualFrameIndex: 0,
                        })
                      }
                      className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                    >
                      {availableCategories.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>
                  </label>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        onAnimationChange({ isPlaying: !animationState.isPlaying })
                      }
                      className={`flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 font-medium ${
                        animationState.isPlaying
                          ? 'bg-amber-600 text-white'
                          : 'bg-indigo-600 text-white hover:bg-indigo-500'
                      }`}
                    >
                      {animationState.isPlaying ? (
                        <>
                          <Pause className="h-3.5 w-3.5" />
                          <span>Pause Anim</span>
                        </>
                      ) : (
                        <>
                          <Play className="h-3.5 w-3.5" />
                          <span>Play Anim</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      aria-label="Previous animation frame"
                      onClick={() => onStepAnimationFrame(-1)}
                      className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-200 hover:bg-slate-800"
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      aria-label="Next animation frame"
                      onClick={() => onStepAnimationFrame(1)}
                      className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-200 hover:bg-slate-800"
                    >
                      <ChevronRight className="h-4 w-4" />
                    </button>
                  </div>

                  <label className="block space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-slate-400">Playback Speed</span>
                      <span className="font-mono text-slate-200">{animationState.speedScale}×</span>
                    </div>
                    <input
                      type="range"
                      min={0.25}
                      max={3}
                      step={0.25}
                      value={animationState.speedScale}
                      onChange={(e) =>
                        onAnimationChange({ speedScale: Number(e.target.value) })
                      }
                      className="w-full accent-indigo-500"
                    />
                  </label>

                  {visualFrame && (
                    <div className="rounded border border-slate-800 bg-slate-950/60 p-2 font-mono text-[11px] text-slate-300 space-y-0.5">
                      <div>
                        Anim: {visualFrame.animationTitle ?? '—'} ({visualFrame.animationCategory ?? '—'})
                      </div>
                      <div>
                        Frame:{' '}
                        {visualFrame.frameIndex !== null && visualFrame.frameCount !== null
                          ? `${visualFrame.frameIndex + 1} / ${visualFrame.frameCount}`
                          : '—'}{' '}
                        · Duration: {visualFrame.frameDurationMs ?? '—'} ms
                      </div>
                      {visualFrame.notice && (
                        <div className="text-amber-300 pt-1 font-sans">{visualFrame.notice}</div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Camera Controls */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="font-semibold uppercase tracking-wider text-[11px] text-slate-300">
                  Playground Camera System
                </h3>
                <button
                  type="button"
                  onClick={onResetCamera}
                  className="text-[11px] text-indigo-300 hover:text-indigo-200"
                >
                  Reset
                </button>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => onCameraChange({ mode: 'follow' })}
                  className={`rounded-lg py-1.5 font-medium ${
                    camera.mode === 'follow'
                      ? 'bg-indigo-600 text-white'
                      : 'border border-slate-700 bg-slate-900 text-slate-300'
                  }`}
                >
                  Follow Character
                </button>
                <button
                  type="button"
                  onClick={() => onCameraChange({ mode: 'free' })}
                  className={`rounded-lg py-1.5 font-medium ${
                    camera.mode === 'free'
                      ? 'bg-indigo-600 text-white'
                      : 'border border-slate-700 bg-slate-900 text-slate-300'
                  }`}
                >
                  Free Pan
                </button>
              </div>

              <label className="flex items-center justify-between text-[11px] text-slate-300 cursor-pointer">
                <span>Smooth Camera Follow</span>
                <input
                  type="checkbox"
                  checked={camera.smoothFollow}
                  onChange={(e) => onCameraChange({ smoothFollow: e.target.checked })}
                  className="accent-indigo-500"
                />
              </label>
              <label className="flex items-center justify-between text-[11px] text-slate-300 cursor-pointer">
                <span>Clamp Camera to Map Bounds</span>
                <input
                  type="checkbox"
                  checked={camera.clampToMapBounds}
                  onChange={(e) => onCameraChange({ clampToMapBounds: e.target.checked })}
                  className="accent-indigo-500"
                />
              </label>
            </div>
          </>
        )}

        {tab === 'debug_log' && (
          <>
            {/* Debug Overlays */}
            <div className="space-y-2 border-b border-slate-800 pb-3">
              <h3 className="font-semibold uppercase tracking-wider text-[11px] text-slate-300 inline-flex items-center gap-1">
                <Sliders className="h-3.5 w-3.5 text-indigo-400" />
                <span>Debug Overlays</span>
              </h3>

              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-200">
                  <input
                    type="checkbox"
                    checked={debug.showDebugOverlay}
                    onChange={(e) => onDebugChange({ showDebugOverlay: e.target.checked })}
                    className="accent-indigo-500"
                  />
                  <span>Overlay HUD</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-200">
                  <input
                    type="checkbox"
                    checked={debug.showCharacterAnchorAndBounds}
                    onChange={(e) =>
                      onDebugChange({ showCharacterAnchorAndBounds: e.target.checked })
                    }
                    className="accent-indigo-500"
                  />
                  <span>Anchor &amp; Bounds</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-200">
                  <input
                    type="checkbox"
                    checked={debug.showCollisionBoxes}
                    onChange={(e) => onDebugChange({ showCollisionBoxes: e.target.checked })}
                    className="accent-indigo-500"
                  />
                  <span>Collision Boxes</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-200">
                  <input
                    type="checkbox"
                    checked={debug.showElevationOverlay}
                    onChange={(e) => onDebugChange({ showElevationOverlay: e.target.checked })}
                    className="accent-indigo-500"
                  />
                  <span>Elevation Zones</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-200">
                  <input
                    type="checkbox"
                    checked={debug.showTileGrid}
                    onChange={(e) => onDebugChange({ showTileGrid: e.target.checked })}
                    className="accent-indigo-500"
                  />
                  <span>Tile Grid</span>
                </label>
              </div>
            </div>

            {/* Depth & Occlusion Inspector */}
            {depthDebug && (
              <div className="space-y-1 rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 font-mono text-[10px] text-slate-300">
                <div className="text-[11px] font-sans font-semibold text-slate-200">
                  Depth &amp; Occlusion Readout
                </div>
                <div>
                  Band: {depthDebug.renderBand} · Index #{depthDebug.characterCommandIndex} /{' '}
                  {depthDebug.totalCommands}
                </div>
                <div>
                  Ground Y: {Math.round(depthDebug.worldGroundY)} · Offset Y:{' '}
                  {depthDebug.depthOffsetY} · Tier: {depthDebug.sortKey.elevationTier}
                </div>
                <div>
                  In front of: {depthDebug.occludingEntityIds.join(', ') || 'none'}
                </div>
                <div>
                  Behind: {depthDebug.occludedByEntityIds.join(', ') || 'none'}
                </div>
                <div>
                  Faded canopies/roofs: {depthDebug.fadedCanopyOrRoofIds.join(', ') || 'none'}
                </div>
              </div>
            )}

            {/* Playground Session Event Log */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="font-semibold uppercase tracking-wider text-[11px] text-slate-300">
                  Playground Event Log
                </h3>
                <button
                  type="button"
                  onClick={onClearEventLog}
                  className="text-[11px] text-slate-400 hover:text-slate-200"
                >
                  Clear
                </button>
              </div>

              <div className="max-h-56 overflow-y-auto space-y-1 pr-0.5">
                {eventLog.length === 0 ? (
                  <p className="text-[11px] text-slate-500">No session events logged yet.</p>
                ) : (
                  eventLog.map((ev) => (
                    <div
                      key={ev.eventId}
                      className="rounded border border-slate-800 bg-slate-900/60 px-2 py-1.5 text-[11px]"
                    >
                      <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-indigo-300">
                        <span>{ev.kind}</span>
                        <span className="text-slate-500">
                          {new Date(ev.timestamp).toLocaleTimeString()}
                        </span>
                      </div>
                      <p className="mt-0.5 text-slate-200 leading-snug">{ev.message}</p>
                    </div>
                  ))
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
