import { CheckCircle2, ClipboardCheck, ShieldAlert } from 'lucide-react';
import {
  DEFAULT_LAYER_QA_CONFIG,
  type LayerProjectRecord,
  type LayerQAConfig,
  type LayerQAStatus,
  type StrayPixelHandlingMode,
} from '../../layer-studio/index.ts';

export interface LayerQAPanelProps {
  project: LayerProjectRecord;
  busy: boolean;
  onRunQA: () => void;
  onChangeEditorialStatus: (status: 'PENDING' | 'APPROVED' | 'REJECTED') => void;
  onUpdateQAConfig?: (qaConfig: LayerQAConfig) => void;
}

function qaStatusLabelClass(status: LayerQAStatus): string {
  switch (status) {
    case 'PASS':
      return 'text-emerald-300';
    case 'WARN':
      return 'text-amber-300';
    case 'MANUAL_REVIEW_REQUIRED':
      return 'text-indigo-300';
    case 'FAIL':
    default:
      return 'text-rose-300';
  }
}

export function LayerQAPanel({
  project,
  busy,
  onRunQA,
  onChangeEditorialStatus,
  onUpdateQAConfig,
}: LayerQAPanelProps) {
  const report = project.qaReport;
  const activeConfig: LayerQAConfig = {
    ...DEFAULT_LAYER_QA_CONFIG,
    ...(project.qaConfig ?? {}),
  };

  return (
    <section className="rounded-xl border border-slate-800 bg-[#111723] p-4 space-y-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
        <div>
          <div className="flex items-center gap-2">
            <ClipboardCheck className="h-4 w-4 text-indigo-400" />
            <h3 className="text-sm font-semibold text-white">Layer QA & Editorial Separation</h3>
          </div>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Technical QA checks dimensions, alpha profile, stray/isolated pixels, blob SHA-256,
            Z-order collisions, provenance, reconstruction regions, and intentional declarations.
          </p>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={onRunQA}
          className="rounded-lg bg-indigo-600 px-3 py-1.5 font-medium text-white hover:bg-indigo-500 disabled:opacity-50 whitespace-nowrap"
        >
          Run Layer QA
        </button>
      </div>

      {/* Configurable Stray-Pixel QA Policy */}
      {onUpdateQAConfig && (
        <div className="rounded-lg border border-slate-800 bg-[#0d121c] p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-slate-200">Stray-Pixel QA Policy & Allowances</span>
            <span className="text-[11px] text-slate-400">
              Undeclared isolated pixels stay visible as WARN / MANUAL_REVIEW_REQUIRED unless declared or allowed.
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <label className="space-y-1">
              <span className="text-slate-400">Stray-Pixel Mode</span>
              <select
                aria-label="Stray-pixel QA mode"
                value={activeConfig.strayPixelMode}
                onChange={(e) =>
                  onUpdateQAConfig({
                    ...activeConfig,
                    strayPixelMode: e.target.value as StrayPixelHandlingMode,
                  })
                }
                className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
              >
                <option value="standard">standard (pattern-aware + strict scatter)</option>
                <option value="strict">strict (require explicit declarations)</option>
                <option value="allow_pattern_only">allow_pattern_only</option>
                <option value="ignore_stray">ignore_stray (explicit allowance)</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-slate-400">Max Allowed Undeclared Isolated Px</span>
              <input
                type="number"
                min={0}
                value={activeConfig.maxAllowedIsolatedPixels}
                onChange={(e) =>
                  onUpdateQAConfig({
                    ...activeConfig,
                    maxAllowedIsolatedPixels: Math.max(0, Number.parseInt(e.target.value, 10) || 0),
                  })
                }
                className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-400">Allowance Reason</span>
              <input
                type="text"
                value={activeConfig.allowanceReason}
                onChange={(e) =>
                  onUpdateQAConfig({
                    ...activeConfig,
                    allowanceReason: e.target.value,
                  })
                }
                placeholder="Optional note when allowing isolated px"
                className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-white"
              />
            </label>
          </div>
        </div>
      )}

      {/* Editorial Status — explicitly kept separate from Technical QA */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 bg-[#0d121c] px-3 py-2.5">
        <div>
          <p className="font-medium text-slate-200">Editorial Review Status (Independent)</p>
          <p className="text-[11px] text-slate-400">
            Passing technical QA never grants editorial approval automatically.
          </p>
        </div>
        <select
          aria-label="Working project editorial status"
          value={project.editorialStatus}
          onChange={(e) =>
            onChangeEditorialStatus(e.target.value as 'PENDING' | 'APPROVED' | 'REJECTED')
          }
          className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-100"
        >
          <option value="PENDING">PENDING</option>
          <option value="APPROVED">APPROVED</option>
          <option value="REJECTED">REJECTED</option>
        </select>
      </div>

      {report ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#0d121c] px-3 py-2.5">
            <div className="flex items-center gap-2">
              {report.overallStatus === 'PASS' ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              ) : (
                <ShieldAlert className="h-4 w-4 text-amber-400" />
              )}
              <span className={`font-semibold font-mono ${qaStatusLabelClass(report.overallStatus)}`}>
                {report.overallStatus}
              </span>
            </div>
            <span className="font-mono tabular-nums text-[11px] text-slate-400">
              {report.summary.layerCount} layers · {report.summary.passCount} pass ·{' '}
              {report.summary.warnCount} warn · {report.summary.manualReviewCount} review ·{' '}
              {report.summary.failCount} fail
            </span>
          </div>

          <div className="space-y-1.5 max-h-56 overflow-y-auto">
            {report.findings.map((finding, idx) => (
              <div
                key={`${finding.code}-${idx}`}
                className="rounded border border-slate-800 bg-[#0d121c] px-3 py-2 text-[11px]"
              >
                <div className="flex items-center justify-between gap-2 font-mono">
                  <span
                    className={
                      finding.severity === 'FAIL'
                        ? 'text-rose-300'
                        : finding.severity === 'WARN'
                          ? 'text-amber-300'
                          : finding.severity === 'MANUAL_REVIEW_REQUIRED'
                            ? 'text-indigo-300'
                            : 'text-emerald-300'
                    }
                  >
                    {finding.severity} · {finding.code}
                  </span>
                  <span className="text-slate-500">
                    {finding.layerId ? `layer:${finding.layerId}` : ''}
                    {finding.directionKey ? ` dir:${finding.directionKey}` : ''}
                  </span>
                </div>
                <p className="text-slate-300 mt-1">{finding.message}</p>
              </div>
            ))}
          </div>

          <p className="text-[11px] text-slate-400">{report.technicalOnlyNote}</p>
        </div>
      ) : (
        <p className="text-slate-400">
          Layer QA has not been run since the latest changes. Click "Run Layer QA" to validate.
        </p>
      )}
    </section>
  );
}
