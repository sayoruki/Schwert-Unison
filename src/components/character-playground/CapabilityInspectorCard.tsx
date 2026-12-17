import { AlertCircle, Check, Info, X } from 'lucide-react';
import type { CharacterCapabilityReport } from '../../character-playground/index.ts';

export interface CapabilityInspectorCardProps {
  report: CharacterCapabilityReport | null;
}

export function CapabilityInspectorCard({ report }: CapabilityInspectorCardProps) {
  if (!report) {
    return (
      <section className="rounded-xl border border-slate-800 bg-[#0d121c] p-3.5 space-y-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
          Character Capability Inspector
        </h2>
        <p className="text-xs text-slate-400">
          Select a Library character version to inspect whether it is a Static Sprite (Level 1),
          Frame-by-Frame Animated (Level 2), Directional (Level 3), or Complete Animated (Level 4).
        </p>
      </section>
    );
  }

  return (
    <section className="rounded-xl border border-slate-800 bg-[#0d121c] p-3.5 space-y-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
          Capability Inspector
        </h2>
        <span className="font-mono text-[10px] text-slate-400">v{report.pinnedSemver}</span>
      </div>

      {/* Capability Level Header */}
      <div
        className={`rounded-lg border px-2.5 py-2 ${
          report.capabilityLevel === 'level_4_complete_animated'
            ? 'border-emerald-500/40 bg-emerald-950/25 text-emerald-200'
            : report.capabilityLevel === 'level_1_static_sprite'
              ? 'border-amber-500/40 bg-amber-950/25 text-amber-200'
              : 'border-indigo-500/40 bg-indigo-950/25 text-indigo-200'
        }`}
      >
        <div className="font-semibold">{report.capabilityLabel}</div>
        <p className="mt-0.5 text-[11px] opacity-90">
          {report.isStaticOnly
            ? 'Static single sprite only: movement, collision, camera & depth sorting supported; no walk/idle animation exists.'
            : report.capabilityLevel === 'level_4_complete_animated'
              ? 'Supports directional switching and real M4 frame-by-frame animation playback.'
              : report.capabilityLevel === 'level_3_directional'
                ? 'Supports directional sprite views; no frame-by-frame walk animations attached.'
                : 'Supports authored frame-by-frame animations without directional sprite coverage.'}
        </p>
      </div>

      {/* Capability Matrix */}
      <div className="grid grid-cols-2 gap-1.5 text-[11px]">
        <div className="rounded border border-slate-800 bg-slate-900/60 px-2 py-1.5 flex items-center justify-between">
          <span className="text-slate-400">Directions</span>
          <span className="font-mono tabular-nums text-slate-100">
            {report.availableDirections.length > 0 ? report.availableDirections.join(', ') : 'Single'}
          </span>
        </div>
        <div className="rounded border border-slate-800 bg-slate-900/60 px-2 py-1.5 flex items-center justify-between">
          <span className="text-slate-400">Animations</span>
          <span className="font-mono tabular-nums text-slate-100">
            {report.availableAnimations.length}
          </span>
        </div>
        <div className="rounded border border-slate-800 bg-slate-900/60 px-2 py-1.5 flex items-center justify-between">
          <span className="text-slate-400">Dimensions</span>
          <span className="font-mono tabular-nums text-slate-100">
            {report.sourceDimensions.width}×{report.sourceDimensions.height}px
          </span>
        </div>
        <div className="rounded border border-slate-800 bg-slate-900/60 px-2 py-1.5 flex items-center justify-between">
          <span className="text-slate-400">Animation Engine</span>
          <span className="inline-flex items-center gap-1 font-medium text-slate-100">
            {report.supportsAnimationPlayback ? (
              <>
                <Check className="h-3 w-3 text-emerald-400" /> Active
              </>
            ) : (
              <>
                <X className="h-3 w-3 text-slate-500" /> None
              </>
            )}
          </span>
        </div>
      </div>

      {/* Missing Directions / Animations Explicit Breakdown */}
      {(report.missingDirections.length > 0 || report.missingExpectedAnimations.length > 0) && (
        <div className="space-y-1.5 rounded-lg border border-slate-800 bg-slate-950/60 p-2 text-[11px]">
          {report.missingDirections.length > 0 && (
            <div className="text-amber-300">
              <span className="font-medium">Missing directions:</span>{' '}
              <span className="font-mono">{report.missingDirections.join(', ')}</span>
            </div>
          )}
          {report.missingExpectedAnimations.length > 0 && (
            <div className="text-slate-400">
              <span className="font-medium text-slate-300">Missing animation records:</span>{' '}
              <span className="font-mono">{report.missingExpectedAnimations.join(', ')}</span>
            </div>
          )}
        </div>
      )}

      {/* Available Animations Frame Details */}
      {report.availableAnimations.length > 0 && (
        <div className="space-y-1">
          <div className="text-[11px] font-medium text-slate-400">
            Authored Animation Records
          </div>
          <div className="space-y-1 max-h-32 overflow-y-auto">
            {report.availableAnimations.map((anim) => (
              <div
                key={anim.animationId}
                className="rounded border border-slate-800 bg-slate-900/50 px-2 py-1.5 text-[11px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-slate-100 truncate">{anim.title}</span>
                  <span className="font-mono text-[10px] text-indigo-300 shrink-0">
                    {anim.category} · rev {anim.currentRevisionNumber}
                  </span>
                </div>
                <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                  {anim.totalFrameCount} frames · {anim.defaultFps} FPS · {anim.loopMode}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Warnings */}
      {report.warnings.length > 0 && (
        <div className="space-y-1">
          {report.warnings.map((w, i) => (
            <div
              key={`${i}-${w.slice(0, 16)}`}
              className="flex items-start gap-1.5 rounded border border-slate-800 bg-slate-950/70 px-2 py-1.5 text-[11px] text-slate-300"
            >
              {report.isStaticOnly ? (
                <Info className="h-3.5 w-3.5 shrink-0 text-amber-400 mt-0.5" />
              ) : (
                <AlertCircle className="h-3.5 w-3.5 shrink-0 text-indigo-400 mt-0.5" />
              )}
              <span>{w}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
