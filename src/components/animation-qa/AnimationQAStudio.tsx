import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Compass,
  History,
  Play,
  Save,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  XCircle,
} from 'lucide-react';
import {
  ANIMATION_QA_RULE_CATALOG,
  ANIMATION_QA_VALIDATOR_VERSION,
  type AnimationQAConfig,
  type AnimationQADomain,
  type AnimationQAOverallResult,
  type AnimationQARecord,
  type AnimationQARuleDefinition,
  createDefaultAnimationQAConfig,
} from '../../animation-qa/index.ts';
import type { AnimationAssetRecord } from '../../animation-studio/index.ts';
import { sortSchemeDirections } from '../../directional-sprite/index.ts';

export interface AnimationQAStudioProps {
  libraryRefreshSignal?: number;
}

const DOMAIN_LABELS: Record<AnimationQADomain, string> = {
  frame_integrity: 'Frame Integrity',
  timing_playback: 'Timing & Playback',
  directional_consistency: 'Directional Consistency',
  alignment: 'Alignment & Anchors',
  revision_provenance: 'Revision & Provenance',
};

function renderSeverityBadge(severity: AnimationQAOverallResult, compact = false) {
  const base = compact
    ? 'inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-semibold'
    : 'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold';

  switch (severity) {
    case 'PASS':
      return (
        <span className={`${base} bg-emerald-500/15 text-emerald-300 border border-emerald-500/30`}>
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          <span>PASS</span>
        </span>
      );
    case 'WARN':
      return (
        <span className={`${base} bg-amber-500/15 text-amber-300 border border-amber-500/30`}>
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>WARN</span>
        </span>
      );
    case 'MANUAL_REVIEW_REQUIRED':
      return (
        <span className={`${base} bg-sky-500/15 text-sky-300 border border-sky-500/30`}>
          <ClipboardCheck className="h-3.5 w-3.5 shrink-0" />
          <span>MANUAL REVIEW REQUIRED</span>
        </span>
      );
    case 'FAIL':
      return (
        <span className={`${base} bg-rose-500/15 text-rose-300 border border-rose-500/30`}>
          <XCircle className="h-3.5 w-3.5 shrink-0" />
          <span>FAIL</span>
        </span>
      );
  }
}

export function AnimationQAStudio({ libraryRefreshSignal = 0 }: AnimationQAStudioProps) {
  const [animations, setAnimations] = useState<AnimationAssetRecord[]>([]);
  const [ruleCatalog, setRuleCatalog] = useState<AnimationQARuleDefinition[]>(
    ANIMATION_QA_RULE_CATALOG,
  );
  const [config, setConfig] = useState<AnimationQAConfig>(createDefaultAnimationQAConfig);
  const [records, setRecords] = useState<AnimationQARecord[]>([]);

  const [selectedAnimationId, setSelectedAnimationId] = useState<string>('');
  const [selectedRevisionId, setSelectedRevisionId] = useState<string>('');
  const [scopeDirectionId, setScopeDirectionId] = useState<string>('ALL');

  const [activeRecord, setActiveRecord] = useState<AnimationQARecord | null>(null);
  const [severityFilter, setSeverityFilter] = useState<'ALL' | AnimationQAOverallResult>('ALL');
  const [domainFilter, setDomainFilter] = useState<'ALL' | AnimationQADomain>('ALL');

  const [showConfigDrawer, setShowConfigDrawer] = useState(false);
  const [showRuleCatalog, setShowRuleCatalog] = useState(false);

  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [animRes, rulesRes, recRes] = await Promise.all([
        fetch('/api/animations'),
        fetch('/api/animation-qa/rules'),
        fetch('/api/animation-qa/records'),
      ]);
      const animJson = await animRes.json();
      const rulesJson = await rulesRes.json();
      const recJson = await recRes.json();

      if (!animRes.ok || !animJson.ok) {
        setError(animJson?.error?.message ?? 'Unable to load animations for QA.');
        return;
      }

      const list = (animJson.animations ?? []) as AnimationAssetRecord[];
      setAnimations(list);

      if (rulesRes.ok && rulesJson.ok) {
        if (Array.isArray(rulesJson.rules)) {
          setRuleCatalog(rulesJson.rules as AnimationQARuleDefinition[]);
        }
        if (rulesJson.config) {
          setConfig(rulesJson.config as AnimationQAConfig);
        }
      }

      const loadedRecords =
        recRes.ok && recJson.ok && Array.isArray(recJson.records)
          ? (recJson.records as AnimationQARecord[])
          : [];
      setRecords(loadedRecords);

      if (list.length > 0) {
        setSelectedAnimationId((prev) => {
          const valid = prev && list.some((a) => a.animationId === prev);
          return valid ? prev : list[0].animationId;
        });
      }

      setActiveRecord((prev) => {
        if (prev && loadedRecords.some((r) => r.validationId === prev.validationId)) {
          return prev;
        }
        return loadedRecords[0] ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Animation QA workspace.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace, libraryRefreshSignal]);

  const selectedAnimation = useMemo(
    () => animations.find((a) => a.animationId === selectedAnimationId) ?? null,
    [animations, selectedAnimationId],
  );

  // Sync revision selection when animation changes
  useEffect(() => {
    if (!selectedAnimation) {
      setSelectedRevisionId('');
      return;
    }
    const hasCurrent = selectedAnimation.revisions.some((r) => r.revisionId === selectedRevisionId);
    if (!hasCurrent) {
      const preferred =
        selectedAnimation.revisions.find(
          (r) => r.revisionId === selectedAnimation.currentRevisionId,
        ) ?? selectedAnimation.revisions[selectedAnimation.revisions.length - 1];
      setSelectedRevisionId(preferred?.revisionId ?? '');
      setScopeDirectionId('ALL');
    }
  }, [selectedAnimation, selectedRevisionId]);

  const selectedRevision = useMemo(() => {
    if (!selectedAnimation) return null;
    return (
      selectedAnimation.revisions.find((r) => r.revisionId === selectedRevisionId) ??
      selectedAnimation.revisions.find((r) => r.revisionId === selectedAnimation.currentRevisionId) ??
      selectedAnimation.revisions[selectedAnimation.revisions.length - 1] ??
      null
    );
  }, [selectedAnimation, selectedRevisionId]);

  const directionSlots = useMemo(() => {
    if (!selectedRevision) return [];
    return sortSchemeDirections(selectedRevision.directionScheme.directions);
  }, [selectedRevision]);

  useEffect(() => {
    if (
      scopeDirectionId !== 'ALL' &&
      !directionSlots.some((s) => s.directionId === scopeDirectionId)
    ) {
      setScopeDirectionId('ALL');
    }
  }, [directionSlots, scopeDirectionId]);

  const activeCategoryKey = useMemo(() => {
    if (!selectedAnimation) return 'custom';
    return selectedAnimation.customCategoryId ?? selectedAnimation.category;
  }, [selectedAnimation]);

  const activeCategoryBounds = useMemo(() => {
    return (
      config.categoryCycleBounds[activeCategoryKey] ??
      config.categoryCycleBounds[selectedAnimation?.category ?? 'custom'] ??
      config.categoryCycleBounds.custom ?? { minMs: 60, maxMs: 15_000 }
    );
  }, [config.categoryCycleBounds, activeCategoryKey, selectedAnimation]);

  const handleUpdateCategoryBound = (field: 'minMs' | 'maxMs', rawValue: string) => {
    const val = Number(rawValue);
    if (!Number.isFinite(val) || val < 0) return;
    setConfig((prev) => ({
      ...prev,
      categoryCycleBounds: {
        ...prev.categoryCycleBounds,
        [activeCategoryKey]: {
          minMs: field === 'minMs' ? val : activeCategoryBounds.minMs,
          maxMs: field === 'maxMs' ? Math.max(1, val) : activeCategoryBounds.maxMs,
        },
      },
    }));
  };

  const handleSaveConfig = async () => {
    setSavingConfig(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/animation-qa/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        setError(json?.error?.message ?? 'Unable to save QA configuration.');
        return;
      }
      setConfig(json.config as AnimationQAConfig);
      setNotice('Animation QA threshold policy saved to Library settings.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save QA configuration.');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleRunValidation = async () => {
    if (!selectedAnimation || !selectedRevision) return;
    setRunning(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/animation-qa/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          animationId: selectedAnimation.animationId,
          revisionId: selectedRevision.revisionId,
          directionId: scopeDirectionId === 'ALL' ? null : scopeDirectionId,
          config,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        setError(json?.error?.message ?? 'Animation QA run failed.');
        return;
      }
      const created = json.record as AnimationQARecord;
      setActiveRecord(created);
      setSeverityFilter('ALL');
      setDomainFilter('ALL');

      // Refresh complete history list across animations
      const allRecRes = await fetch('/api/animation-qa/records');
      const allRecJson = await allRecRes.json();
      if (allRecRes.ok && allRecJson.ok && Array.isArray(allRecJson.records)) {
        setRecords(allRecJson.records as AnimationQARecord[]);
      } else if (Array.isArray(json.history)) {
        setRecords(json.history as AnimationQARecord[]);
      }

      setNotice(
        `Validation "${created.validationId}" completed on ${created.animationTitle} (Rev ${created.revisionNumber}): ${created.overallResult}. Editorial & runtime approvals left untouched.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to execute Animation QA validation.');
    } finally {
      setRunning(false);
    }
  };

  const filteredFindings = useMemo(() => {
    if (!activeRecord) return [];
    return activeRecord.ruleResults.filter((item) => {
      if (severityFilter !== 'ALL' && item.severity !== severityFilter) return false;
      if (domainFilter !== 'ALL' && item.domain !== domainFilter) return false;
      return true;
    });
  }, [activeRecord, severityFilter, domainFilter]);

  const recordsForSelectedAnimation = useMemo(() => {
    if (!selectedAnimation) return records;
    return records.filter((r) => r.animationId === selectedAnimation.animationId);
  }, [records, selectedAnimation]);

  const displayedHistory =
    recordsForSelectedAnimation.length > 0 ? recordsForSelectedAnimation : records;

  return (
    <div className="space-y-6">
      {/* Studio Header Banner */}
      <section className="rounded-xl border border-slate-800/90 bg-[#121826] p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2.5">
              <ShieldCheck className="h-5 w-5 text-emerald-400" />
              <h1 className="text-lg font-semibold text-white">Animation QA</h1>
              <span className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] font-mono text-slate-300">
                {ANIMATION_QA_VALIDATOR_VERSION}
              </span>
            </div>
            <p className="max-w-3xl text-xs sm:text-sm text-slate-400">
              Technical validation workspace for immutable animation revisions. Animation Studio authors and edits sequences; Showcase Studio presents and compares playback; Animation QA runs deterministic read-only technical checks without modifying assets or automatically granting editorial or runtime approval.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowRuleCatalog((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900/80 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors"
            >
              <BookOpen className="h-3.5 w-3.5 text-indigo-300" />
              <span>{showRuleCatalog ? 'Hide Rule Catalog' : `Rule Catalog (${ruleCatalog.length})`}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowConfigDrawer((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900/80 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors"
            >
              <SlidersHorizontal className="h-3.5 w-3.5 text-sky-300" />
              <span>{showConfigDrawer ? 'Hide Thresholds' : 'QA Thresholds'}</span>
            </button>
          </div>
        </div>

        {/* Target Selection Bar */}
        <div className="mt-5 grid grid-cols-1 gap-3 border-t border-slate-800/80 pt-4 md:grid-cols-12 md:items-end">
          <div className="md:col-span-4 space-y-1">
            <label htmlFor="qa-animation-select" className="block text-xs font-medium text-slate-300">
              Animation Asset
            </label>
            <select
              id="qa-animation-select"
              value={selectedAnimationId}
              onChange={(e) => setSelectedAnimationId(e.target.value)}
              disabled={loading || animations.length === 0}
              className="w-full rounded-lg border border-slate-700 bg-[#0b101b] px-3 py-2 text-sm text-slate-100 focus:border-indigo-400 focus:outline-none"
            >
              {animations.length === 0 ? (
                <option value="">No animations in Library</option>
              ) : (
                animations.map((anim) => (
                  <option key={anim.animationId} value={anim.animationId}>
                    {anim.title} ({anim.customCategoryLabel ?? anim.category} · {anim.revisions.length} rev)
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="md:col-span-3 space-y-1">
            <label htmlFor="qa-revision-select" className="block text-xs font-medium text-slate-300">
              Immutable Revision
            </label>
            <select
              id="qa-revision-select"
              value={selectedRevision?.revisionId ?? ''}
              onChange={(e) => setSelectedRevisionId(e.target.value)}
              disabled={!selectedAnimation}
              className="w-full rounded-lg border border-slate-700 bg-[#0b101b] px-3 py-2 text-sm text-slate-100 focus:border-indigo-400 focus:outline-none"
            >
              {selectedAnimation?.revisions.map((rev) => (
                <option key={rev.revisionId} value={rev.revisionId}>
                  Rev {rev.revisionNumber}
                  {rev.revisionId === selectedAnimation.currentRevisionId ? ' (Current)' : ' (Historical)'}
                  {' — '}
                  {rev.summary || 'No summary'}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-3 space-y-1">
            <label htmlFor="qa-scope-select" className="block text-xs font-medium text-slate-300">
              Validation Scope
            </label>
            <select
              id="qa-scope-select"
              value={scopeDirectionId}
              onChange={(e) => setScopeDirectionId(e.target.value)}
              disabled={!selectedRevision}
              className="w-full rounded-lg border border-slate-700 bg-[#0b101b] px-3 py-2 text-sm text-slate-100 focus:border-indigo-400 focus:outline-none"
            >
              <option value="ALL">
                All Declared Directions ({directionSlots.length})
              </option>
              {directionSlots.map((slot) => (
                <option key={slot.directionId} value={slot.directionId}>
                  Single Direction: {slot.directionId} ({slot.label})
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-2">
            <button
              type="button"
              onClick={() => void handleRunValidation()}
              disabled={running || !selectedAnimation || !selectedRevision}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50 transition-colors"
            >
              <Play className="h-4 w-4" />
              <span>{running ? 'Validating...' : 'Run Validation'}</span>
            </button>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="mt-4 rounded-lg border border-rose-500/40 bg-rose-950/50 px-3.5 py-2.5 text-xs text-rose-200"
          >
            {error}
          </div>
        )}

        {notice && (
          <div className="mt-4 rounded-lg border border-emerald-500/40 bg-emerald-950/40 px-3.5 py-2.5 text-xs text-emerald-200">
            {notice}
          </div>
        )}
      </section>

      {/* Configurable QA Thresholds Panel */}
      {showConfigDrawer && (
        <section className="rounded-xl border border-slate-800 bg-[#121826] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-white">Configurable Animation QA Thresholds & Policies</h2>
              <p className="text-xs text-slate-400">
                Adjust FPS limits, frame duration bounds, cycle timing tolerances, and alignment checks. Changes are saved to SQLite Library settings.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleSaveConfig()}
              disabled={savingConfig}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              <span>{savingConfig ? 'Saving...' : 'Save Threshold Config'}</span>
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
            <label className="space-y-1 text-xs">
              <span className="text-slate-400">Min FPS</span>
              <input
                type="number"
                min={1}
                max={240}
                value={config.minFps}
                onChange={(e) => setConfig((c) => ({ ...c, minFps: Number(e.target.value) || 1 }))}
                className="w-full rounded border border-slate-700 bg-[#0b101b] px-2.5 py-1.5 text-slate-100"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-slate-400">Max FPS</span>
              <input
                type="number"
                min={1}
                max={240}
                value={config.maxFps}
                onChange={(e) => setConfig((c) => ({ ...c, maxFps: Number(e.target.value) || 60 }))}
                className="w-full rounded border border-slate-700 bg-[#0b101b] px-2.5 py-1.5 text-slate-100"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-slate-400">Min Frame (ms)</span>
              <input
                type="number"
                min={1}
                value={config.minFrameDurationMs}
                onChange={(e) =>
                  setConfig((c) => ({ ...c, minFrameDurationMs: Number(e.target.value) || 16 }))
                }
                className="w-full rounded border border-slate-700 bg-[#0b101b] px-2.5 py-1.5 text-slate-100"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-slate-400">Max Frame (ms)</span>
              <input
                type="number"
                min={1}
                value={config.maxFrameDurationMs}
                onChange={(e) =>
                  setConfig((c) => ({ ...c, maxFrameDurationMs: Number(e.target.value) || 5000 }))
                }
                className="w-full rounded border border-slate-700 bg-[#0b101b] px-2.5 py-1.5 text-slate-100"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-slate-400">Max Offset (px)</span>
              <input
                type="number"
                min={0}
                value={config.maxAcceptableOffsetPx}
                onChange={(e) =>
                  setConfig((c) => ({
                    ...c,
                    maxAcceptableOffsetPx: Math.max(0, Number(e.target.value) || 0),
                  }))
                }
                className="w-full rounded border border-slate-700 bg-[#0b101b] px-2.5 py-1.5 text-slate-100"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-slate-400">Max Baseline Drift (px)</span>
              <input
                type="number"
                min={0}
                value={config.maxBaselineDeviationPx}
                onChange={(e) =>
                  setConfig((c) => ({
                    ...c,
                    maxBaselineDeviationPx: Math.max(0, Number(e.target.value) || 0),
                  }))
                }
                className="w-full rounded border border-slate-700 bg-[#0b101b] px-2.5 py-1.5 text-slate-100"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-slate-400">Max Pivot Jump (px)</span>
              <input
                type="number"
                min={0}
                value={config.maxPivotStepJumpPx}
                onChange={(e) =>
                  setConfig((c) => ({
                    ...c,
                    maxPivotStepJumpPx: Math.max(0, Number(e.target.value) || 0),
                  }))
                }
                className="w-full rounded border border-slate-700 bg-[#0b101b] px-2.5 py-1.5 text-slate-100"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-slate-400">Cycle Min ({activeCategoryKey} ms)</span>
              <input
                type="number"
                min={0}
                value={activeCategoryBounds.minMs}
                onChange={(e) => handleUpdateCategoryBound('minMs', e.target.value)}
                className="w-full rounded border border-slate-700 bg-[#0b101b] px-2.5 py-1.5 text-slate-100"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="text-slate-400">Cycle Max ({activeCategoryKey} ms)</span>
              <input
                type="number"
                min={1}
                value={activeCategoryBounds.maxMs}
                onChange={(e) => handleUpdateCategoryBound('maxMs', e.target.value)}
                className="w-full rounded border border-slate-700 bg-[#0b101b] px-2.5 py-1.5 text-slate-100"
              />
            </label>
          </div>

          <div className="flex flex-wrap gap-5 pt-1 text-xs text-slate-300">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={config.requireAllDeclaredDirections}
                onChange={(e) =>
                  setConfig((c) => ({ ...c, requireAllDeclaredDirections: e.target.checked }))
                }
                className="rounded border-slate-600 bg-slate-900 text-indigo-500"
              />
              <span>Require all declared directions populated (MANUAL_REVIEW_REQUIRED if empty)</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={config.warnOnMissingAlignmentMetadata}
                onChange={(e) =>
                  setConfig((c) => ({ ...c, warnOnMissingAlignmentMetadata: e.target.checked }))
                }
                className="rounded border-slate-600 bg-slate-900 text-indigo-500"
              />
              <span>Warn when optional pivot / baseline / anchor metadata is unset</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={config.verifyBlobBytesIntegrity}
                onChange={(e) =>
                  setConfig((c) => ({ ...c, verifyBlobBytesIntegrity: e.target.checked }))
                }
                className="rounded border-slate-600 bg-slate-900 text-indigo-500"
              />
              <span>Decode PNG bytes & inspect cropped frame alpha</span>
            </label>
          </div>
        </section>
      )}

      {/* Rule Catalog Reference */}
      {showRuleCatalog && (
        <section className="rounded-xl border border-slate-800 bg-[#121826] p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">
              Animation QA Rule Catalog ({ruleCatalog.length} deterministic rules)
            </h2>
            <span className="text-xs text-slate-400">Validator {ANIMATION_QA_VALIDATOR_VERSION}</span>
          </div>
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3">
            {ruleCatalog.map((rule) => (
              <div
                key={rule.ruleId}
                className="rounded-lg border border-slate-800 bg-[#0b101b] p-3 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-semibold text-indigo-300">
                    {rule.ruleId}
                  </span>
                  {renderSeverityBadge(rule.defaultSeverity, true)}
                </div>
                <div className="text-xs font-medium text-slate-100">{rule.title}</div>
                <div className="text-[11px] text-slate-400">{rule.description}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Active Validation Report */}
      {activeRecord ? (
        <section className="rounded-xl border border-slate-800 bg-[#121826] p-5 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-800 pb-4">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-3">
                <h2 className="text-base font-semibold text-white">
                  {activeRecord.animationTitle} — Rev {activeRecord.revisionNumber}
                </h2>
                {renderSeverityBadge(activeRecord.overallResult)}
                <span className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-300">
                  {activeRecord.scopeMode === 'single_direction'
                    ? `Direction: ${activeRecord.validatedDirectionId}`
                    : 'Scope: All Directions'}
                </span>
              </div>
              <p className="text-xs text-slate-400">{activeRecord.summary}</p>
              <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-400">
                <span>Validation ID: <code className="text-slate-300">{activeRecord.validationId}</code></span>
                <span>Ran: {new Date(activeRecord.validatedAt).toLocaleString()}</span>
                <span className="inline-flex items-center gap-1 text-slate-300">
                  <ShieldAlert className="h-3.5 w-3.5 text-amber-300" />
                  Editorial &amp; Runtime Approvals untouched (manual governance required)
                </span>
              </div>
            </div>

            {/* Domain & Coverage Metrics */}
            <div className="grid grid-cols-4 gap-2 text-center">
              <div className="rounded-lg border border-rose-500/25 bg-rose-950/20 px-3 py-2">
                <div className="text-lg font-bold text-rose-300">{activeRecord.counts.fail}</div>
                <div className="text-[10px] uppercase tracking-wider text-rose-200/80">Fail</div>
              </div>
              <div className="rounded-lg border border-sky-500/25 bg-sky-950/20 px-3 py-2">
                <div className="text-lg font-bold text-sky-300">
                  {activeRecord.counts.manualReviewRequired}
                </div>
                <div className="text-[10px] uppercase tracking-wider text-sky-200/80">Review</div>
              </div>
              <div className="rounded-lg border border-amber-500/25 bg-amber-950/20 px-3 py-2">
                <div className="text-lg font-bold text-amber-300">{activeRecord.counts.warn}</div>
                <div className="text-[10px] uppercase tracking-wider text-amber-200/80">Warn</div>
              </div>
              <div className="rounded-lg border border-emerald-500/25 bg-emerald-950/20 px-3 py-2">
                <div className="text-lg font-bold text-emerald-300">{activeRecord.counts.pass}</div>
                <div className="text-[10px] uppercase tracking-wider text-emerald-200/80">Pass</div>
              </div>
            </div>
          </div>

          {/* Directional Coverage Summary */}
          <div className="grid grid-cols-1 gap-3 rounded-lg border border-slate-800/90 bg-[#0b101b] p-3.5 sm:grid-cols-4 text-xs">
            <div className="flex items-center gap-2">
              <Compass className="h-4 w-4 text-indigo-400 shrink-0" />
              <div>
                <div className="text-slate-400">Scheme &amp; Coverage</div>
                <div className="font-medium text-slate-100">
                  {activeRecord.coverageSummary.schemeKind} · {activeRecord.coverageSummary.populatedDirections}/
                  {activeRecord.coverageSummary.totalDirections} populated
                </div>
              </div>
            </div>
            <div>
              <div className="text-slate-400">Frames Evaluated</div>
              <div className="font-medium text-slate-100">
                {activeRecord.coverageSummary.totalFramesChecked} frame(s)
                {activeRecord.coverageSummary.variableFrameCountsDetected
                  ? ' (variable per-direction counts allowed)'
                  : ''}
              </div>
            </div>
            <div>
              <div className="text-slate-400">Empty Directions</div>
              <div className="font-medium text-slate-200">
                {activeRecord.coverageSummary.emptyDirections.length > 0
                  ? activeRecord.coverageSummary.emptyDirections.join(', ')
                  : 'None'}
              </div>
            </div>
            <div>
              <div className="text-slate-400">Missing Directions</div>
              <div className="font-medium text-slate-200">
                {activeRecord.coverageSummary.missingDirections.length > 0
                  ? activeRecord.coverageSummary.missingDirections.join(', ')
                  : 'None'}
              </div>
            </div>
          </div>

          {/* Filters */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(['ALL', 'FAIL', 'MANUAL_REVIEW_REQUIRED', 'WARN', 'PASS'] as const).map((sev) => (
                <button
                  key={sev}
                  type="button"
                  onClick={() => setSeverityFilter(sev)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    severityFilter === sev
                      ? 'bg-indigo-600 text-white'
                      : 'border border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  {sev === 'ALL' ? `All (${activeRecord.ruleResults.length})` : sev.replaceAll('_', ' ')}
                </button>
              ))}
            </div>

            <select
              aria-label="Filter by QA domain"
              value={domainFilter}
              onChange={(e) => setDomainFilter(e.target.value as 'ALL' | AnimationQADomain)}
              className="rounded-md border border-slate-700 bg-[#0b101b] px-2.5 py-1 text-xs text-slate-200"
            >
              <option value="ALL">All Domains</option>
              {(Object.keys(DOMAIN_LABELS) as AnimationQADomain[]).map((dom) => (
                <option key={dom} value={dom}>
                  {DOMAIN_LABELS[dom]}
                </option>
              ))}
            </select>
          </div>

          {/* Findings Table */}
          <div className="overflow-x-auto rounded-lg border border-slate-800">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#0b101b] text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="px-3 py-2.5 font-medium">Rule</th>
                  <th className="px-3 py-2.5 font-medium">Domain</th>
                  <th className="px-3 py-2.5 font-medium">Result</th>
                  <th className="px-3 py-2.5 font-medium">Target</th>
                  <th className="px-3 py-2.5 font-medium">Finding &amp; Remediation</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {filteredFindings.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-6 text-center text-slate-400">
                      No QA findings match the current filter.
                    </td>
                  </tr>
                ) : (
                  filteredFindings.map((item, idx) => (
                    <tr key={`${item.ruleId}-${idx}`} className="hover:bg-slate-900/40 align-top">
                      <td className="px-3 py-2.5 font-mono text-indigo-300 whitespace-nowrap">
                        {item.ruleId}
                      </td>
                      <td className="px-3 py-2.5 text-slate-300 whitespace-nowrap">
                        {DOMAIN_LABELS[item.domain]}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        {renderSeverityBadge(item.severity, true)}
                      </td>
                      <td className="px-3 py-2.5 text-slate-300 whitespace-nowrap">
                        <div>
                          {item.directionId ? `Dir: ${item.directionId}` : 'Revision-wide'}
                          {item.frameIndex !== null ? ` · Frame #${item.frameIndex + 1}` : ''}
                        </div>
                        {item.sourceRefSummary && (
                          <div className="mt-0.5 max-w-[210px] truncate font-mono text-[10px] text-slate-400" title={item.sourceRefSummary}>
                            {item.sourceRefSummary}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 space-y-1">
                        <div className="font-medium text-slate-100">{item.message}</div>
                        <div className="text-[11px] text-slate-400">{item.explanation}</div>
                        {item.suggestedRemediation && (
                          <div className="text-[11px] text-sky-300/90">
                            Remediation: {item.suggestedRemediation}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      ) : (
        <section className="rounded-xl border border-dashed border-slate-800 bg-[#121826]/60 p-8 text-center">
          <ShieldCheck className="mx-auto h-8 w-8 text-slate-500" />
          <h2 className="mt-2 text-sm font-semibold text-slate-200">
            No Animation QA validation report loaded yet
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Select an animation and immutable revision above, then click Run Validation to inspect frame integrity, timing, directional consistency, alignment, and provenance.
          </p>
        </section>
      )}

      {/* Historical QA Records */}
      <section className="rounded-xl border border-slate-800 bg-[#121826] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-indigo-400" />
            <h2 className="text-sm font-semibold text-white">
              Persisted Animation QA History ({displayedHistory.length})
            </h2>
          </div>
          <span className="text-xs text-slate-400">
            Append-only validation audit log (included in encrypted .rpgsave backups)
          </span>
        </div>

        {displayedHistory.length === 0 ? (
          <p className="text-xs text-slate-400">
            No persisted Animation QA runs recorded yet.
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-slate-800">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#0b101b] text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="px-3 py-2 font-medium">Timestamp</th>
                  <th className="px-3 py-2 font-medium">Animation</th>
                  <th className="px-3 py-2 font-medium">Revision</th>
                  <th className="px-3 py-2 font-medium">Scope</th>
                  <th className="px-3 py-2 font-medium">Result</th>
                  <th className="px-3 py-2 font-medium">Counts</th>
                  <th className="px-3 py-2 font-medium text-right">Inspect</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {displayedHistory.map((rec) => {
                  const isCurrent = activeRecord?.validationId === rec.validationId;
                  return (
                    <tr
                      key={rec.validationId}
                      className={isCurrent ? 'bg-indigo-950/25' : 'hover:bg-slate-900/40'}
                    >
                      <td className="px-3 py-2 whitespace-nowrap text-slate-300">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3 w-3 text-slate-500" />
                          {new Date(rec.validatedAt).toLocaleString()}
                        </span>
                      </td>
                      <td className="px-3 py-2 font-medium text-slate-100">
                        {rec.animationTitle}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap text-slate-300">
                        Rev {rec.revisionNumber}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap text-slate-300">
                        {rec.scopeMode === 'single_direction'
                          ? rec.validatedDirectionId
                          : 'All Directions'}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        {renderSeverityBadge(rec.overallResult, true)}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap text-slate-400">
                        {rec.counts.fail}F / {rec.counts.manualReviewRequired}R / {rec.counts.warn}W / {rec.counts.pass}P
                      </td>
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => setActiveRecord(rec)}
                          className={`rounded px-2.5 py-1 text-xs font-medium ${
                            isCurrent
                              ? 'bg-indigo-600 text-white'
                              : 'border border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800'
                          }`}
                        >
                          {isCurrent ? 'Loaded' : 'Load'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
