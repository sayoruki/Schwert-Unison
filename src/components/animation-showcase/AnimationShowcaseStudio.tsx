import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Columns2,
  Crosshair,
  Eye,
  Film,
  GitCompare,
  Grid3x3,
  Layers,
  Link2,
  Link2Off,
  Maximize2,
  Pause,
  Play,
  Plus,
  Repeat,
  RotateCcw,
  Save,
  Trash2,
} from 'lucide-react';
import {
  buildShowcasePlaybackSnapshot,
  compareAnimationRevisions,
  createDefaultShowcasePreferences,
  resolveAnimationRevisionForShowcase,
  resolveShowcaseDirectionSlots,
  resolveShowcaseFrameAlignment,
  stepShowcaseFrame,
  type ShowcaseBackgroundMode,
  type ShowcaseComparisonSlot,
  type ShowcasePlaybackSnapshot,
  type ShowcasePreferences,
  type ShowcasePresentationMode,
} from '../../animation-showcase/index.ts';
import type {
  AnimationAssetRecord,
  AnimationLoopMode,
} from '../../animation-studio/index.ts';
import {
  sortSchemeDirections,
  type DirectionalSpriteSet,
} from '../../directional-sprite/index.ts';
import { type PixelBuffer, decodePngBlobToPixelBuffer } from '../../pixel-editor/index.ts';
import { ShowcaseStageCanvas } from './ShowcaseStageCanvas.tsx';

export interface AnimationShowcaseStudioProps {
  libraryRefreshSignal?: number;
}

interface SlotPlaybackClock {
  isPlaying: boolean;
  elapsedMs: number;
  manualFrameIndex: number;
}

const SPEED_OPTIONS = [0.25, 0.5, 1, 1.5, 2, 4] as const;
const ZOOM_OPTIONS = [1, 2, 4, 6, 8, 12] as const;

export function AnimationShowcaseStudio({
  libraryRefreshSignal = 0,
}: AnimationShowcaseStudioProps) {
  const [animations, setAnimations] = useState<AnimationAssetRecord[]>([]);
  const [spriteSets, setSpriteSets] = useState<DirectionalSpriteSet[]>([]);
  const [buffersBySha, setBuffersBySha] = useState<Record<string, PixelBuffer>>({});
  const [preferences, setPreferences] = useState<ShowcasePreferences>(
    createDefaultShowcasePreferences,
  );
  const [prefsLoaded, setPrefsLoaded] = useState(false);

  const [loading, setLoading] = useState(true);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Master synchronized clock
  const [masterPlaying, setMasterPlaying] = useState(false);
  const [masterElapsedMs, setMasterElapsedMs] = useState(0);
  const [masterFrameIndex, setMasterFrameIndex] = useState(0);

  // Independent per-slot clocks when synchronizedPlayback === false
  const [slotClocks, setSlotClocks] = useState<Record<string, SlotPlaybackClock>>({});

  // Directional grid active focus direction (when paused & stepping)
  const [gridAnimId, setGridAnimId] = useState<string | null>(null);
  const [gridRevisionId, setGridRevisionId] = useState<string | null>(null);
  const [gridSelectedDirId, setGridSelectedDirId] = useState<string | null>(null);

  const rafRef = useRef<number | null>(null);
  const lastTickRef = useRef<number | null>(null);

  const spriteSetsById = useMemo(() => {
    const map: Record<string, DirectionalSpriteSet> = {};
    for (const s of spriteSets) {
      map[s.spriteSetId] = s;
    }
    return map;
  }, [spriteSets]);

  const loadShowcaseWorkspace = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [animRes, spriteRes, prefsRes] = await Promise.all([
        fetch('/api/animations'),
        fetch('/api/directional-sprites'),
        fetch('/api/animation-showcase/preferences'),
      ]);

      const animJson = await animRes.json();
      const spriteJson = await spriteRes.json();
      const prefsJson = await prefsRes.json();

      if (!animRes.ok || !animJson.ok) {
        setError(animJson?.error?.message ?? 'Unable to load animations from Library.');
      } else {
        const list = (animJson.animations ?? []) as AnimationAssetRecord[];
        setAnimations(list);

        if (spriteRes.ok && spriteJson.ok) {
          setSpriteSets((spriteJson.spriteSets ?? []) as DirectionalSpriteSet[]);
        }

        const loadedPrefs: ShowcasePreferences =
          prefsRes.ok && prefsJson.ok && prefsJson.preferences
            ? prefsJson.preferences
            : createDefaultShowcasePreferences();

        // Hydrate empty initial selections non-destructively from existing Library animations
        const firstAnim = list[0] ?? null;
        const secondAnim = list[1] ?? firstAnim;
        const hydratedSlots = loadedPrefs.slots.map((slot, idx) => {
          const fallbackAnim = idx === 0 ? firstAnim : secondAnim;
          const matchedAnim =
            (slot.animationId ? list.find((a) => a.animationId === slot.animationId) : null) ??
            fallbackAnim;
          if (!matchedAnim) return slot;

          const matchedRev =
            (slot.revisionId
              ? matchedAnim.revisions.find((r) => r.revisionId === slot.revisionId)
              : null) ??
            matchedAnim.revisions.find((r) => r.revisionId === matchedAnim.currentRevisionId) ??
            matchedAnim.revisions[matchedAnim.revisions.length - 1];
          const dirs = matchedRev
            ? sortSchemeDirections(matchedRev.directionScheme.directions)
            : [];
          const validDir =
            slot.directionId && dirs.some((d) => d.directionId === slot.directionId)
              ? slot.directionId
              : (dirs[0]?.directionId ?? null);

          return {
            ...slot,
            animationId: matchedAnim.animationId,
            revisionId: matchedRev?.revisionId ?? null,
            directionId: validDir,
          };
        });

        const revCompareAnim =
          (loadedPrefs.revisionCompareAnimationId
            ? list.find((a) => a.animationId === loadedPrefs.revisionCompareAnimationId)
            : null) ?? firstAnim;
        const revList = revCompareAnim?.revisions ?? [];
        const leftRev =
          (loadedPrefs.revisionCompareLeftId
            ? revList.find((r) => r.revisionId === loadedPrefs.revisionCompareLeftId)
            : null) ??
          revList[0] ??
          null;
        const rightRev =
          (loadedPrefs.revisionCompareRightId
            ? revList.find((r) => r.revisionId === loadedPrefs.revisionCompareRightId)
            : null) ??
          revList[revList.length - 1] ??
          null;
        const revDirs = rightRev ? sortSchemeDirections(rightRev.directionScheme.directions) : [];
        const revDir =
          loadedPrefs.revisionCompareDirectionId &&
          revDirs.some((d) => d.directionId === loadedPrefs.revisionCompareDirectionId)
            ? loadedPrefs.revisionCompareDirectionId
            : (revDirs[0]?.directionId ?? null);

        setPreferences({
          ...loadedPrefs,
          slots: hydratedSlots,
          revisionCompareAnimationId: revCompareAnim?.animationId ?? null,
          revisionCompareLeftId: leftRev?.revisionId ?? null,
          revisionCompareRightId: rightRev?.revisionId ?? null,
          revisionCompareDirectionId: revDir,
        });
        setPrefsLoaded(true);

        if (firstAnim) {
          setGridAnimId((prev) =>
            prev && list.some((a) => a.animationId === prev) ? prev : firstAnim.animationId,
          );
          const firstRev =
            firstAnim.revisions.find((r) => r.revisionId === firstAnim.currentRevisionId) ??
            firstAnim.revisions[0];
          setGridRevisionId((prev) => prev ?? firstRev?.revisionId ?? null);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Showcase Studio.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadShowcaseWorkspace();
  }, [loadShowcaseWorkspace, libraryRefreshSignal]);

  // Decode all PNG blobs referenced across active animations cleanly
  useEffect(() => {
    const shas = new Set<string>();
    for (const anim of animations) {
      for (const rev of anim.revisions) {
        for (const seq of Object.values(rev.sequences)) {
          for (const frame of seq.frames) {
            if (frame.sourceRef.sourceBlobSha256 && !buffersBySha[frame.sourceRef.sourceBlobSha256]) {
              shas.add(frame.sourceRef.sourceBlobSha256);
            }
          }
        }
      }
    }
    if (shas.size === 0) return;
    let cancelled = false;
    (async () => {
      const loaded: Record<string, PixelBuffer> = {};
      for (const sha of shas) {
        try {
          const res = await fetch(`/api/library/blobs/${encodeURIComponent(sha)}`);
          if (!res.ok) continue;
          const blob = await res.blob();
          loaded[sha] = await decodePngBlobToPixelBuffer(blob);
        } catch {
          // Leave missing blob gracefully handled on stage
        }
      }
      if (!cancelled && Object.keys(loaded).length > 0) {
        setBuffersBySha((prev) => ({ ...prev, ...loaded }));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [animations, buffersBySha]);

  const anyIndependentPlaying = useMemo(
    () =>
      !preferences.synchronizedPlayback &&
      preferences.mode === 'side_by_side' &&
      Object.values(slotClocks).some((c) => c.isPlaying),
    [preferences.synchronizedPlayback, preferences.mode, slotClocks],
  );

  // Shared RAF playback loop
  useEffect(() => {
    const shouldTick = masterPlaying || anyIndependentPlaying;
    if (!shouldTick) {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      lastTickRef.current = null;
      return;
    }

    const tick = (now: number) => {
      if (lastTickRef.current === null) {
        lastTickRef.current = now;
      }
      const delta = Math.max(0, Math.min(100, now - lastTickRef.current));
      lastTickRef.current = now;

      if (masterPlaying) {
        setMasterElapsedMs((prev) => prev + delta);
      }
      if (anyIndependentPlaying) {
        setSlotClocks((prev) => {
          let changed = false;
          const next: Record<string, SlotPlaybackClock> = {};
          for (const [id, clk] of Object.entries(prev)) {
            if (clk.isPlaying) {
              changed = true;
              next[id] = { ...clk, elapsedMs: clk.elapsedMs + delta };
            } else {
              next[id] = clk;
            }
          }
          return changed ? next : prev;
        });
      }
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      lastTickRef.current = null;
    };
  }, [masterPlaying, anyIndependentPlaying]);

  const persistPreferences = useCallback(async (nextPrefs: ShowcasePreferences, quiet = false) => {
    setSavingPrefs(true);
    try {
      const res = await fetch('/api/animation-showcase/preferences', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(nextPrefs),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        if (!quiet) {
          setError(data?.error?.message ?? 'Unable to save showcase presentation settings.');
        }
      } else {
        setPreferences(data.preferences);
        if (!quiet) {
          setNotice('Saved Animation Showcase presentation settings (source animations untouched).');
        }
      }
    } catch (err) {
      if (!quiet) {
        setError(err instanceof Error ? err.message : 'Unable to save showcase settings.');
      }
    } finally {
      setSavingPrefs(false);
    }
  }, []);

  const updatePrefs = (updater: (prev: ShowcasePreferences) => ShowcasePreferences) => {
    setPreferences((prev) => {
      const next = updater(prev);
      return next;
    });
    setNotice(null);
  };

  // Primary slot resolution (for Single Playback mode)
  const primarySlot = preferences.slots[0] ?? createDefaultShowcasePreferences().slots[0];
  const primaryResolved = useMemo(
    () =>
      resolveAnimationRevisionForShowcase(
        animations,
        primarySlot.animationId,
        primarySlot.revisionId,
      ),
    [animations, primarySlot.animationId, primarySlot.revisionId],
  );

  const primaryDirectionSlots = useMemo(
    () => (primaryResolved ? resolveShowcaseDirectionSlots(primaryResolved.revision) : []),
    [primaryResolved],
  );

  const primaryEffectiveDir = useMemo(() => {
    if (!primaryResolved) return 'NONE';
    if (
      primarySlot.directionId &&
      primaryDirectionSlots.some((d) => d.directionId === primarySlot.directionId)
    ) {
      return primarySlot.directionId;
    }
    return primaryDirectionSlots[0]?.directionId ?? 'NONE';
  }, [primaryResolved, primarySlot.directionId, primaryDirectionSlots]);

  const primarySnapshot: ShowcasePlaybackSnapshot | null = useMemo(() => {
    if (!primaryResolved) return null;
    return buildShowcasePlaybackSnapshot({
      revision: primaryResolved.revision,
      directionId: primaryEffectiveDir,
      isPlaying: masterPlaying,
      elapsedMs: masterElapsedMs,
      manualFrameIndex: masterFrameIndex,
      speedOverride: preferences.globalSpeedScale,
      loopModeOverride: preferences.globalLoopMode,
    });
  }, [
    primaryResolved,
    primaryEffectiveDir,
    masterPlaying,
    masterElapsedMs,
    masterFrameIndex,
    preferences.globalSpeedScale,
    preferences.globalLoopMode,
  ]);

  const primaryAlignment = useMemo(
    () =>
      resolveShowcaseFrameAlignment({
        frame: primarySnapshot?.activeFrame ?? null,
        revision: primaryResolved?.revision ?? null,
        directionId: primaryEffectiveDir,
        spriteSetsById,
      }),
    [primarySnapshot, primaryResolved, primaryEffectiveDir, spriteSetsById],
  );

  // Auto-stop master clock in Single Playback when `once` completes
  useEffect(() => {
    if (
      preferences.mode === 'single' &&
      masterPlaying &&
      primarySnapshot &&
      primarySnapshot.schedule.loopMode === 'once' &&
      primarySnapshot.sample.completedOnce
    ) {
      setMasterPlaying(false);
    }
  }, [preferences.mode, masterPlaying, primarySnapshot]);

  // Directional Grid resolution
  const gridResolved = useMemo(
    () => resolveAnimationRevisionForShowcase(animations, gridAnimId, gridRevisionId),
    [animations, gridAnimId, gridRevisionId],
  );
  const gridDirectionSlots = useMemo(
    () => (gridResolved ? resolveShowcaseDirectionSlots(gridResolved.revision) : []),
    [gridResolved],
  );

  // Revision Comparison resolution
  const revCompareAnim = useMemo(
    () => animations.find((a) => a.animationId === preferences.revisionCompareAnimationId) ?? null,
    [animations, preferences.revisionCompareAnimationId],
  );
  const revCompareLeft = useMemo(() => {
    if (!revCompareAnim) return null;
    return (
      revCompareAnim.revisions.find((r) => r.revisionId === preferences.revisionCompareLeftId) ??
      revCompareAnim.revisions[0] ??
      null
    );
  }, [revCompareAnim, preferences.revisionCompareLeftId]);
  const revCompareRight = useMemo(() => {
    if (!revCompareAnim) return null;
    return (
      revCompareAnim.revisions.find((r) => r.revisionId === preferences.revisionCompareRightId) ??
      revCompareAnim.revisions[revCompareAnim.revisions.length - 1] ??
      null
    );
  }, [revCompareAnim, preferences.revisionCompareRightId]);
  const revCompareDirs = useMemo(() => {
    const leftDirs = revCompareLeft
      ? sortSchemeDirections(revCompareLeft.directionScheme.directions).map((d) => d.directionId)
      : [];
    const rightDirs = revCompareRight
      ? sortSchemeDirections(revCompareRight.directionScheme.directions).map((d) => d.directionId)
      : [];
    return Array.from(new Set([...leftDirs, ...rightDirs]));
  }, [revCompareLeft, revCompareRight]);
  const revCompareActiveDir = useMemo(() => {
    if (
      preferences.revisionCompareDirectionId &&
      revCompareDirs.includes(preferences.revisionCompareDirectionId)
    ) {
      return preferences.revisionCompareDirectionId;
    }
    return revCompareDirs[0] ?? 'NONE';
  }, [preferences.revisionCompareDirectionId, revCompareDirs]);

  const revDiff = useMemo(
    () =>
      revCompareLeft && revCompareRight
        ? compareAnimationRevisions(revCompareLeft, revCompareRight)
        : null,
    [revCompareLeft, revCompareRight],
  );

  const handleMasterPlayToggle = () => {
    if (!masterPlaying) {
      if (
        preferences.mode === 'single' &&
        primarySnapshot &&
        primarySnapshot.schedule.loopMode === 'once' &&
        primarySnapshot.sample.completedOnce
      ) {
        setMasterElapsedMs(0);
      }
    }
    setMasterPlaying((v) => !v);
  };

  const handleMasterRestart = () => {
    setMasterElapsedMs(0);
    setMasterFrameIndex(0);
    lastTickRef.current = null;
    setSlotClocks((prev) => {
      const next: Record<string, SlotPlaybackClock> = {};
      for (const [id, clk] of Object.entries(prev)) {
        next[id] = { ...clk, elapsedMs: 0, manualFrameIndex: 0 };
      }
      return next;
    });
  };

  const handleMasterStep = (delta: number) => {
    setMasterPlaying(false);
    if (preferences.mode === 'single' && primarySnapshot) {
      const stepped = stepShowcaseFrame({ snapshot: primarySnapshot, delta });
      setMasterFrameIndex(stepped.nextFrameIndex);
      setMasterElapsedMs(stepped.nextElapsedMs);
      return;
    }
    setMasterFrameIndex((prev) => Math.max(0, prev + delta));
  };

  const updateSlot = (slotId: string, patch: Partial<ShowcaseComparisonSlot>) => {
    updatePrefs((prev) => ({
      ...prev,
      slots: prev.slots.map((s) => (s.slotId === slotId ? { ...s, ...patch } : s)),
    }));
  };

  const handleAddComparisonSlot = () => {
    if (preferences.slots.length >= 4) return;
    const first = animations[0];
    const firstRev = first
      ? (first.revisions.find((r) => r.revisionId === first.currentRevisionId) ?? first.revisions[0])
      : null;
    const firstDir = firstRev
      ? sortSchemeDirections(firstRev.directionScheme.directions)[0]?.directionId ?? null
      : null;
    const nextIdx = preferences.slots.length + 1;
    const letter = String.fromCharCode(64 + nextIdx);
    updatePrefs((prev) => ({
      ...prev,
      slots: [
        ...prev.slots,
        {
          slotId: `slot-${Date.now().toString(36)}-${nextIdx}`,
          label: `Compare ${letter}`,
          animationId: first?.animationId ?? null,
          revisionId: firstRev?.revisionId ?? null,
          directionId: firstDir,
          speedOverride: null,
          loopModeOverride: null,
          playbackOrderOverride: null,
        },
      ],
    }));
  };

  const handleRemoveComparisonSlot = (slotId: string) => {
    if (preferences.slots.length <= 2) return;
    updatePrefs((prev) => ({
      ...prev,
      slots: prev.slots.filter((s) => s.slotId !== slotId),
    }));
  };

  const handleSlotAnimationChange = (slotId: string, animationId: string) => {
    const anim = animations.find((a) => a.animationId === animationId);
    if (!anim) return;
    const latest =
      anim.revisions.find((r) => r.revisionId === anim.currentRevisionId) ??
      anim.revisions[anim.revisions.length - 1];
    const firstDir = latest
      ? sortSchemeDirections(latest.directionScheme.directions)[0]?.directionId ?? null
      : null;
    updateSlot(slotId, {
      animationId,
      revisionId: latest?.revisionId ?? null,
      directionId: firstDir,
    });
  };

  const handleSlotRevisionChange = (slotId: string, animation: AnimationAssetRecord, revisionId: string) => {
    const rev = animation.revisions.find((r) => r.revisionId === revisionId);
    if (!rev) return;
    const dirs = sortSchemeDirections(rev.directionScheme.directions);
    const currentSlot = preferences.slots.find((s) => s.slotId === slotId);
    const nextDir =
      currentSlot?.directionId && dirs.some((d) => d.directionId === currentSlot.directionId)
        ? currentSlot.directionId
        : (dirs[0]?.directionId ?? null);
    updateSlot(slotId, {
      revisionId,
      directionId: nextDir,
    });
  };

  const effectiveLoopSelectValue = preferences.globalLoopMode ?? 'default';

  return (
    <div className="space-y-6">
      {/* Studio Header & Architecture Distinction */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-800 pb-5">
        <div className="space-y-1.5 max-w-3xl">
          <h1 className="text-2xl font-semibold tracking-tight text-white">
            Animation Showcase Studio
          </h1>
          <p className="text-sm text-slate-400">
            Present, inspect, and compare immutable animations and historical revisions side-by-side.
            Read-only presentation — source animations, directional sprite sets, and historical revisions are never modified.
          </p>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span>Animation Studio: Author &amp; Edit</span>
            <span aria-hidden="true">·</span>
            <span className="text-indigo-300 font-medium">Showcase Studio: Present &amp; Compare</span>
            <span aria-hidden="true">·</span>
            <span>Animation QA: Future Validation Stage</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!prefsLoaded || savingPrefs}
            onClick={() => void persistPreferences(preferences)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-100 hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Save className="h-3.5 w-3.5" />
            <span>{savingPrefs ? 'Saving View…' : 'Save View Settings'}</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-4 py-3 text-sm text-rose-200">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-950/30 px-4 py-3 text-sm text-emerald-200">
          {notice}
        </div>
      )}

      {/* Mode Switcher + Global Transport + Visual Inspection Controls */}
      <div className="rounded-xl border border-slate-800 bg-[#111723] divide-y divide-slate-800">
        {/* Row 1: Presentation Mode Tabs + Global Playback Transport */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex flex-wrap items-center gap-1 rounded-lg bg-[#0b0f17] p-1 border border-slate-800">
            {(
              [
                { id: 'single', label: 'Single Playback', icon: Eye },
                { id: 'side_by_side', label: 'Side-by-Side', icon: Columns2 },
                { id: 'directional_grid', label: 'Directional Grid', icon: Grid3x3 },
                { id: 'revision_compare', label: 'Revision Compare', icon: GitCompare },
              ] as Array<{ id: ShowcasePresentationMode; label: string; icon: typeof Eye }>
            ).map((tab) => {
              const Icon = tab.icon;
              const active = preferences.mode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() =>
                    updatePrefs((prev) => ({
                      ...prev,
                      mode: tab.id,
                    }))
                  }
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/70'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              disabled={animations.length === 0}
              onClick={handleMasterPlayToggle}
              className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3.5 py-1.5 font-medium text-white hover:bg-indigo-500 disabled:opacity-45 whitespace-nowrap shrink-0"
            >
              {masterPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              <span>{masterPlaying ? 'Pause' : 'Play'}</span>
            </button>

            <button
              type="button"
              disabled={animations.length === 0}
              onClick={handleMasterRestart}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-200 hover:bg-slate-800 disabled:opacity-45 whitespace-nowrap shrink-0"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Restart</span>
            </button>

            <div className="flex items-center rounded-md border border-slate-700 bg-slate-900">
              <button
                type="button"
                aria-label="Showcase previous frame"
                disabled={animations.length === 0}
                onClick={() => handleMasterStep(-1)}
                className="p-1.5 text-slate-300 hover:text-white disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <span className="px-2 font-mono text-[11px] tabular-nums text-slate-300">
                Step
              </span>
              <button
                type="button"
                aria-label="Showcase next frame"
                disabled={animations.length === 0}
                onClick={() => handleMasterStep(1)}
                className="p-1.5 text-slate-300 hover:text-white disabled:opacity-40"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>

            <label className="inline-flex items-center gap-1.5 text-slate-400">
              <Repeat className="h-3.5 w-3.5" />
              <select
                aria-label="Showcase loop mode"
                value={effectiveLoopSelectValue}
                onChange={(e) => {
                  const val = e.target.value;
                  updatePrefs((prev) => ({
                    ...prev,
                    globalLoopMode: val === 'default' ? null : (val as AnimationLoopMode),
                  }));
                }}
                className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-100"
              >
                <option value="default">Source Loop Default</option>
                <option value="loop">Loop</option>
                <option value="once">Play Once</option>
                <option value="ping_pong">Ping-Pong</option>
              </select>
            </label>

            <label className="inline-flex items-center gap-1.5 text-slate-400">
              <span>Speed</span>
              <select
                aria-label="Showcase global playback speed"
                value={preferences.globalSpeedScale}
                onChange={(e) =>
                  updatePrefs((prev) => ({
                    ...prev,
                    globalSpeedScale: Number.parseFloat(e.target.value) || 1,
                  }))
                }
                className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono tabular-nums text-slate-100"
              >
                {SPEED_OPTIONS.map((s) => (
                  <option key={s} value={s}>
                    {s}×
                  </option>
                ))}
              </select>
            </label>

            {preferences.mode !== 'single' && (
              <button
                type="button"
                onClick={() =>
                  updatePrefs((prev) => ({
                    ...prev,
                    synchronizedPlayback: !prev.synchronizedPlayback,
                  }))
                }
                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 font-medium whitespace-nowrap shrink-0 ${
                  preferences.synchronizedPlayback
                    ? 'border-indigo-500/60 bg-indigo-950/40 text-indigo-200'
                    : 'border-slate-700 bg-slate-900 text-slate-300'
                }`}
              >
                {preferences.synchronizedPlayback ? (
                  <Link2 className="h-3.5 w-3.5" />
                ) : (
                  <Link2Off className="h-3.5 w-3.5" />
                )}
                <span>{preferences.synchronizedPlayback ? 'Sync On' : 'Sync Off'}</span>
              </button>
            )}
          </div>
        </div>

        {/* Row 2: Visual Inspection Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-[#0d121c] px-4 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-slate-400">
              <span>Backdrop</span>
              <select
                aria-label="Showcase background mode"
                value={preferences.visual.backgroundMode}
                onChange={(e) =>
                  updatePrefs((prev) => ({
                    ...prev,
                    visual: {
                      ...prev.visual,
                      backgroundMode: e.target.value as ShowcaseBackgroundMode,
                    },
                  }))
                }
                className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
              >
                <option value="checkerboard">Checkerboard</option>
                <option value="transparent">Transparent</option>
                <option value="solid_dark">Solid Dark</option>
                <option value="solid_mid_gray">Solid Mid Gray</option>
                <option value="solid_light">Solid Light</option>
                <option value="solid_custom">Solid Custom</option>
              </select>
            </label>

            {preferences.visual.backgroundMode === 'solid_custom' && (
              <input
                type="color"
                aria-label="Custom solid backdrop color"
                value={preferences.visual.solidColorHex}
                onChange={(e) =>
                  updatePrefs((prev) => ({
                    ...prev,
                    visual: { ...prev.visual, solidColorHex: e.target.value },
                  }))
                }
                className="h-7 w-9 cursor-pointer rounded border border-slate-700 bg-slate-900 p-0.5"
              />
            )}

            <button
              type="button"
              onClick={() =>
                updatePrefs((prev) => ({
                  ...prev,
                  visual: {
                    ...prev.visual,
                    nativeResolutionMode: !prev.visual.nativeResolutionMode,
                  },
                }))
              }
              className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 font-mono whitespace-nowrap shrink-0 ${
                preferences.visual.nativeResolutionMode
                  ? 'border-indigo-500/60 bg-indigo-950/40 text-indigo-200'
                  : 'border-slate-700 bg-slate-900 text-slate-300'
              }`}
            >
              <Maximize2 className="h-3.5 w-3.5" />
              <span>1:1 Native</span>
            </button>

            <select
              aria-label="Showcase zoom level"
              disabled={preferences.visual.nativeResolutionMode}
              value={preferences.visual.zoom}
              onChange={(e) =>
                updatePrefs((prev) => ({
                  ...prev,
                  visual: {
                    ...prev.visual,
                    zoom: Number.parseInt(e.target.value, 10) || 4,
                  },
                }))
              }
              className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 font-mono tabular-nums text-slate-100 disabled:opacity-45"
            >
              {ZOOM_OPTIONS.map((z) => (
                <option key={z} value={z}>
                  {z}×
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() =>
                updatePrefs((prev) => ({
                  ...prev,
                  visual: { ...prev.visual, showPixelGrid: !prev.visual.showPixelGrid },
                }))
              }
              className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 whitespace-nowrap shrink-0 ${
                preferences.visual.showPixelGrid
                  ? 'border-indigo-500/60 bg-indigo-950/40 text-indigo-200'
                  : 'border-slate-700 bg-slate-900 text-slate-300'
              }`}
            >
              <Grid3x3 className="h-3.5 w-3.5" />
              <span>Pixel Grid</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] text-slate-500">Metadata Overlays</span>
            <button
              type="button"
              onClick={() =>
                updatePrefs((prev) => ({
                  ...prev,
                  visual: {
                    ...prev.visual,
                    showBaselineOverlay: !prev.visual.showBaselineOverlay,
                  },
                }))
              }
              className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 whitespace-nowrap shrink-0 ${
                preferences.visual.showBaselineOverlay
                  ? 'border-emerald-500/60 bg-emerald-950/40 text-emerald-200'
                  : 'border-slate-700 bg-slate-900 text-slate-300'
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              <span>Baseline</span>
            </button>

            <button
              type="button"
              onClick={() =>
                updatePrefs((prev) => ({
                  ...prev,
                  visual: {
                    ...prev.visual,
                    showPivotOverlay: !prev.visual.showPivotOverlay,
                  },
                }))
              }
              className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 whitespace-nowrap shrink-0 ${
                preferences.visual.showPivotOverlay
                  ? 'border-amber-500/60 bg-amber-950/40 text-amber-200'
                  : 'border-slate-700 bg-slate-900 text-slate-300'
              }`}
            >
              <Crosshair className="h-3.5 w-3.5" />
              <span>Pivot</span>
            </button>

            <button
              type="button"
              onClick={() =>
                updatePrefs((prev) => ({
                  ...prev,
                  visual: {
                    ...prev.visual,
                    showAnchorsOverlay: !prev.visual.showAnchorsOverlay,
                  },
                }))
              }
              className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 whitespace-nowrap shrink-0 ${
                preferences.visual.showAnchorsOverlay
                  ? 'border-fuchsia-500/60 bg-fuchsia-950/40 text-fuchsia-200'
                  : 'border-slate-700 bg-slate-900 text-slate-300'
              }`}
            >
              <span>Anchors</span>
            </button>
          </div>
        </div>
      </div>

      {/* Loading / Empty States */}
      {loading && (
        <div className="rounded-xl border border-slate-800 bg-[#111723] p-8 text-center text-sm text-slate-400">
          Loading animations and directional sprite references from Library…
        </div>
      )}

      {!loading && animations.length === 0 && (
        <div className="rounded-xl border border-slate-800 bg-[#111723] p-8 text-center space-y-2">
          <Film className="mx-auto h-7 w-7 text-slate-500" />
          <div className="text-sm font-medium text-slate-200">No animations found in Library</div>
          <p className="text-xs text-slate-400">
            Create an animation in Animation Studio first, then open Showcase Studio to inspect and compare it.
          </p>
        </div>
      )}

      {/* MODE 1: SINGLE PLAYBACK */}
      {!loading && animations.length > 0 && preferences.mode === 'single' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-8 space-y-4">
            {/* Animation, Revision & Direction Selector */}
            <div className="rounded-xl border border-slate-800 bg-[#111723] p-4 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <label className="space-y-1">
                  <span className="text-slate-400">Animation Asset</span>
                  <select
                    aria-label="Showcase primary animation"
                    value={primarySlot.animationId ?? ''}
                    onChange={(e) => handleSlotAnimationChange(primarySlot.slotId, e.target.value)}
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-2 text-slate-100"
                  >
                    {animations.map((a) => (
                      <option key={a.animationId} value={a.animationId}>
                        {a.title} ({a.customCategoryLabel ?? a.category} · rev {a.currentRevision})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-slate-400">Immutable Revision</span>
                  <select
                    aria-label="Showcase primary revision"
                    value={primaryResolved?.revision.revisionId ?? ''}
                    onChange={(e) => {
                      if (!primaryResolved) return;
                      handleSlotRevisionChange(
                        primarySlot.slotId,
                        primaryResolved.animation,
                        e.target.value,
                      );
                    }}
                    className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-2 font-mono text-slate-100"
                  >
                    {(primaryResolved?.animation.revisions ?? []).map((rev) => (
                      <option key={rev.revisionId} value={rev.revisionId}>
                        rev {rev.revisionNumber} — {rev.summary.slice(0, 48)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {primaryDirectionSlots.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1 text-xs">
                  <span className="text-slate-500 mr-1">
                    Scheme Directions ({primaryResolved?.revision.directionScheme.schemeKind}):
                  </span>
                  {primaryDirectionSlots.map((slot) => {
                    const active = slot.directionId === primaryEffectiveDir;
                    return (
                      <button
                        key={slot.directionId}
                        type="button"
                        onClick={() => {
                          setMasterElapsedMs(0);
                          setMasterFrameIndex(0);
                          updateSlot(primarySlot.slotId, { directionId: slot.directionId });
                        }}
                        className={`rounded-md border px-2.5 py-1 font-mono tabular-nums transition-colors ${
                          active
                            ? 'border-indigo-500 bg-indigo-600/25 text-white'
                            : 'border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700'
                        }`}
                      >
                        {slot.directionId}{' '}
                        <span className={slot.frameCount === 0 ? 'text-amber-400' : 'text-slate-400'}>
                          ({slot.frameCount})
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {primaryResolved && (
              <ShowcaseStageCanvas
                title={primaryResolved.animation.title}
                subtitle={`rev ${primaryResolved.revision.revisionNumber}${
                  primaryResolved.isCurrentRevision ? ' (current)' : ' (historical)'
                } · ${primaryResolved.animation.customCategoryLabel ?? primaryResolved.animation.category} · ${primaryResolved.revision.directionScheme.schemeKind}`}
                revision={primaryResolved.revision}
                directionId={primaryEffectiveDir}
                directionStatus={
                  primaryDirectionSlots.find((d) => d.directionId === primaryEffectiveDir)?.status
                }
                snapshot={primarySnapshot}
                visual={preferences.visual}
                spriteSetsById={spriteSetsById}
                buffersBySha={buffersBySha}
                viewportWidth={560}
                viewportHeight={360}
              />
            )}
          </div>

          {/* Right Column: Read-Only Timing & Metadata Inspector */}
          <aside className="lg:col-span-4 rounded-xl border border-slate-800 bg-[#111723] p-4 space-y-4 text-xs">
            <div>
              <h2 className="text-sm font-semibold text-white">Inspection Details</h2>
              <p className="text-slate-400 mt-0.5">
                Read-only frame timing and directional alignment metadata.
              </p>
            </div>

            {primaryResolved && (
              <div className="space-y-2 border-t border-slate-800 pt-3 font-mono tabular-nums">
                <div className="flex justify-between text-slate-400">
                  <span>Revision</span>
                  <span className="text-slate-100">
                    rev {primaryResolved.revision.revisionNumber} /{' '}
                    {primaryResolved.animation.revisions.length}
                  </span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>Base FPS</span>
                  <span className="text-slate-100">{primarySnapshot?.effectiveFps ?? '—'}</span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>Loop Mode</span>
                  <span className="text-slate-100">
                    {primarySnapshot?.effectivePlaybackConfig.loopMode ?? '—'}
                  </span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>Cycle Duration</span>
                  <span className="text-slate-100">
                    {primarySnapshot?.schedule.totalCycleDurationMs ?? 0}ms
                  </span>
                </div>
              </div>
            )}

            <div className="space-y-2 border-t border-slate-800 pt-3">
              <div className="font-medium text-slate-200">Directional Alignment Metadata</div>
              {primaryAlignment.hasDirectionalSpriteMetadata ? (
                <div className="space-y-1.5 font-mono tabular-nums text-[11px]">
                  <div className="text-slate-400">
                    Sprite Set:{' '}
                    <span className="text-slate-100">
                      {primaryAlignment.spriteSetTitle} (rev {primaryAlignment.spriteRevision})
                    </span>
                  </div>
                  <div className="text-slate-400">
                    Pivot:{' '}
                    <span className="text-amber-300">
                      {primaryAlignment.alignment?.pivot
                        ? `(${primaryAlignment.alignment.pivot.x}, ${primaryAlignment.alignment.pivot.y}) [${primaryAlignment.alignment.pivotSource}]`
                        : 'Unset (never inferred)'}
                    </span>
                  </div>
                  <div className="text-slate-400">
                    Baseline:{' '}
                    <span className="text-emerald-300">
                      {primaryAlignment.alignment?.groundContactY !== null &&
                      primaryAlignment.alignment?.groundContactY !== undefined
                        ? `y=${primaryAlignment.alignment.groundContactY}${
                            primaryAlignment.alignment.groundContactX !== null
                              ? `, x=${primaryAlignment.alignment.groundContactX}`
                              : ''
                          }`
                        : 'Unset (never inferred)'}
                    </span>
                  </div>
                  <div className="text-slate-400">
                    Named Anchors:{' '}
                    <span className="text-fuchsia-300">
                      {primaryAlignment.anchors.length > 0
                        ? primaryAlignment.anchors
                            .map((a) => `${a.name}(${a.spriteLocalPosition.x},${a.spriteLocalPosition.y})`)
                            .join(', ')
                        : 'None declared'}
                    </span>
                  </div>
                  {primaryAlignment.missingReason && (
                    <div className="text-slate-500 pt-1">{primaryAlignment.missingReason}</div>
                  )}
                </div>
              ) : (
                <div className="rounded-lg border border-slate-800 bg-[#0b0f17] p-2.5 text-slate-400">
                  {primaryAlignment.missingReason}
                  <div className="text-[11px] text-slate-500 mt-1">
                    Showcase never guesses pivot, baseline, or anchors from image dimensions.
                  </div>
                </div>
              )}
            </div>

            {primarySnapshot?.sequence && primarySnapshot.sequence.frames.length > 0 && (
              <div className="space-y-2 border-t border-slate-800 pt-3">
                <div className="font-medium text-slate-200">
                  Frame Breakdown ({primaryEffectiveDir})
                </div>
                <div className="max-h-56 overflow-y-auto divide-y divide-slate-800/80 rounded-lg border border-slate-800 bg-[#0b0f17]">
                  {primarySnapshot.sequence.frames.map((frame, idx) => {
                    const step = primarySnapshot.schedule.steps.find((s) => s.frameIndex === idx);
                    const isActive = idx === primarySnapshot.displayFrameIndex;
                    return (
                      <button
                        key={frame.frameId}
                        type="button"
                        onClick={() => {
                          setMasterPlaying(false);
                          setMasterFrameIndex(idx);
                          if (step) setMasterElapsedMs(step.startMs);
                        }}
                        className={`flex w-full items-center justify-between px-3 py-2 text-left font-mono text-[11px] tabular-nums transition-colors ${
                          isActive
                            ? 'bg-indigo-600/20 text-white'
                            : 'text-slate-400 hover:bg-slate-800/50 hover:text-slate-200'
                        }`}
                      >
                        <span>
                          #{idx + 1} · {frame.sourceRef.refKind === 'directional_sprite' ? `dir:${frame.sourceRef.directionId}` : 'asset'}
                        </span>
                        <span>
                          {step ? `${step.baseDurationMs}ms` : '—'}
                          {frame.durationMs ? ' (custom)' : ''}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </aside>
        </div>
      )}

      {/* MODE 2: SIDE-BY-SIDE COMPARISON */}
      {!loading && animations.length > 0 && preferences.mode === 'side_by_side' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-slate-400">
              Compare 2 to 4 animations, historical revisions, directions, speeds, or loop settings.{' '}
              {preferences.synchronizedPlayback
                ? 'Synchronized master clock drives all slots together.'
                : 'Independent clocks enabled — control each slot separately.'}
            </div>
            {preferences.slots.length < 4 && (
              <button
                type="button"
                onClick={handleAddComparisonSlot}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-800"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add Comparison Slot</span>
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {preferences.slots.map((slot) => {
              const resolved = resolveAnimationRevisionForShowcase(
                animations,
                slot.animationId,
                slot.revisionId,
              );
              const dirSlots = resolved ? resolveShowcaseDirectionSlots(resolved.revision) : [];
              const effDir =
                slot.directionId && dirSlots.some((d) => d.directionId === slot.directionId)
                  ? slot.directionId
                  : (dirSlots[0]?.directionId ?? 'NONE');

              const indClock = slotClocks[slot.slotId] ?? {
                isPlaying: false,
                elapsedMs: 0,
                manualFrameIndex: 0,
              };

              const isSlotPlaying = preferences.synchronizedPlayback
                ? masterPlaying
                : indClock.isPlaying;
              const slotElapsed = preferences.synchronizedPlayback
                ? masterElapsedMs
                : indClock.elapsedMs;
              const slotManualIdx = preferences.synchronizedPlayback
                ? masterFrameIndex
                : indClock.manualFrameIndex;

              const snapshot = resolved
                ? buildShowcasePlaybackSnapshot({
                    revision: resolved.revision,
                    directionId: effDir,
                    isPlaying: isSlotPlaying,
                    elapsedMs: slotElapsed,
                    manualFrameIndex: slotManualIdx,
                    speedOverride: slot.speedOverride ?? preferences.globalSpeedScale,
                    loopModeOverride: slot.loopModeOverride ?? preferences.globalLoopMode,
                  })
                : null;

              return (
                <div
                  key={slot.slotId}
                  className="rounded-xl border border-slate-800 bg-[#111723] p-4 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-indigo-300">{slot.label}</span>
                    {preferences.slots.length > 2 && (
                      <button
                        type="button"
                        onClick={() => handleRemoveComparisonSlot(slot.slotId)}
                        className="inline-flex items-center gap-1 rounded border border-slate-800 px-2 py-1 text-[11px] text-slate-400 hover:text-rose-300"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>Remove</span>
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                    <label className="space-y-1 col-span-2 sm:col-span-1">
                      <span className="text-slate-500">Animation</span>
                      <select
                        aria-label={`${slot.label} animation`}
                        value={slot.animationId ?? ''}
                        onChange={(e) => handleSlotAnimationChange(slot.slotId, e.target.value)}
                        className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-100"
                      >
                        {animations.map((a) => (
                          <option key={a.animationId} value={a.animationId}>
                            {a.title}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="space-y-1">
                      <span className="text-slate-500">Revision</span>
                      <select
                        aria-label={`${slot.label} revision`}
                        value={resolved?.revision.revisionId ?? ''}
                        onChange={(e) => {
                          if (!resolved) return;
                          handleSlotRevisionChange(slot.slotId, resolved.animation, e.target.value);
                        }}
                        className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-slate-100"
                      >
                        {(resolved?.animation.revisions ?? []).map((rev) => (
                          <option key={rev.revisionId} value={rev.revisionId}>
                            rev {rev.revisionNumber}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="space-y-1">
                      <span className="text-slate-500">Direction</span>
                      <select
                        aria-label={`${slot.label} direction`}
                        value={effDir}
                        onChange={(e) => updateSlot(slot.slotId, { directionId: e.target.value })}
                        className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-slate-100"
                      >
                        {dirSlots.map((d) => (
                          <option key={d.directionId} value={d.directionId}>
                            {d.directionId} ({d.frameCount})
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="space-y-1">
                      <span className="text-slate-500">Slot Speed</span>
                      <select
                        aria-label={`${slot.label} speed override`}
                        value={slot.speedOverride ?? 'global'}
                        onChange={(e) =>
                          updateSlot(slot.slotId, {
                            speedOverride:
                              e.target.value === 'global'
                                ? null
                                : Number.parseFloat(e.target.value),
                          })
                        }
                        className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-slate-100"
                      >
                        <option value="global">Global ({preferences.globalSpeedScale}×)</option>
                        {SPEED_OPTIONS.map((s) => (
                          <option key={s} value={s}>
                            {s}×
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="space-y-1">
                      <span className="text-slate-500">Slot Loop</span>
                      <select
                        aria-label={`${slot.label} loop override`}
                        value={slot.loopModeOverride ?? 'global'}
                        onChange={(e) =>
                          updateSlot(slot.slotId, {
                            loopModeOverride:
                              e.target.value === 'global'
                                ? null
                                : (e.target.value as AnimationLoopMode),
                          })
                        }
                        className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-100"
                      >
                        <option value="global">Global / Source</option>
                        <option value="loop">Loop</option>
                        <option value="once">Once</option>
                        <option value="ping_pong">Ping-Pong</option>
                      </select>
                    </label>
                  </div>

                  {!preferences.synchronizedPlayback && snapshot && (
                    <div className="flex flex-wrap items-center gap-2 text-xs border-t border-slate-800 pt-2">
                      <button
                        type="button"
                        onClick={() =>
                          setSlotClocks((prev) => ({
                            ...prev,
                            [slot.slotId]: { ...indClock, isPlaying: !indClock.isPlaying },
                          }))
                        }
                        className="inline-flex items-center gap-1 rounded bg-indigo-600 px-2.5 py-1 text-white"
                      >
                        {indClock.isPlaying ? (
                          <Pause className="h-3 w-3" />
                        ) : (
                          <Play className="h-3 w-3" />
                        )}
                        <span>{indClock.isPlaying ? 'Pause' : 'Play'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setSlotClocks((prev) => ({
                            ...prev,
                            [slot.slotId]: {
                              isPlaying: indClock.isPlaying,
                              elapsedMs: 0,
                              manualFrameIndex: 0,
                            },
                          }))
                        }
                        className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200"
                      >
                        Restart
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const stepped = stepShowcaseFrame({ snapshot, delta: -1 });
                          setSlotClocks((prev) => ({
                            ...prev,
                            [slot.slotId]: {
                              isPlaying: false,
                              elapsedMs: stepped.nextElapsedMs,
                              manualFrameIndex: stepped.nextFrameIndex,
                            },
                          }));
                        }}
                        className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200"
                      >
                        Prev
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const stepped = stepShowcaseFrame({ snapshot, delta: 1 });
                          setSlotClocks((prev) => ({
                            ...prev,
                            [slot.slotId]: {
                              isPlaying: false,
                              elapsedMs: stepped.nextElapsedMs,
                              manualFrameIndex: stepped.nextFrameIndex,
                            },
                          }));
                        }}
                        className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200"
                      >
                        Next
                      </button>
                    </div>
                  )}

                  {resolved && (
                    <ShowcaseStageCanvas
                      title={resolved.animation.title}
                      subtitle={`rev ${resolved.revision.revisionNumber} · ${resolved.animation.customCategoryLabel ?? resolved.animation.category} · ${dirSlots.find((d) => d.directionId === effDir)?.frameCount ?? 0} frames`}
                      revision={resolved.revision}
                      directionId={effDir}
                      directionStatus={dirSlots.find((d) => d.directionId === effDir)?.status}
                      snapshot={snapshot}
                      visual={preferences.visual}
                      spriteSetsById={spriteSetsById}
                      buffersBySha={buffersBySha}
                      viewportWidth={460}
                      viewportHeight={270}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* MODE 3: DIRECTIONAL COMPARISON GRID */}
      {!loading && animations.length > 0 && preferences.mode === 'directional_grid' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-800 bg-[#111723] p-4 flex flex-wrap items-center justify-between gap-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs flex-1 max-w-2xl">
              <label className="space-y-1">
                <span className="text-slate-400">Animation</span>
                <select
                  aria-label="Directional grid animation"
                  value={gridResolved?.animation.animationId ?? ''}
                  onChange={(e) => {
                    const nextAnim = animations.find((a) => a.animationId === e.target.value);
                    if (!nextAnim) return;
                    const latest =
                      nextAnim.revisions.find((r) => r.revisionId === nextAnim.currentRevisionId) ??
                      nextAnim.revisions[0];
                    setGridAnimId(nextAnim.animationId);
                    setGridRevisionId(latest?.revisionId ?? null);
                    setGridSelectedDirId(null);
                  }}
                  className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-2 text-slate-100"
                >
                  {animations.map((a) => (
                    <option key={a.animationId} value={a.animationId}>
                      {a.title} ({a.customCategoryLabel ?? a.category})
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-slate-400">Immutable Revision</span>
                <select
                  aria-label="Directional grid revision"
                  value={gridResolved?.revision.revisionId ?? ''}
                  onChange={(e) => setGridRevisionId(e.target.value)}
                  className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-2 font-mono text-slate-100"
                >
                  {(gridResolved?.animation.revisions ?? []).map((rev) => (
                    <option key={rev.revisionId} value={rev.revisionId}>
                      rev {rev.revisionNumber} — {rev.directionScheme.schemeKind} (
                      {rev.directionScheme.directions.length} dirs)
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {gridResolved && (
              <div className="text-xs font-mono tabular-nums text-slate-400">
                Scheme: <span className="text-slate-100">{gridResolved.revision.directionScheme.schemeKind}</span> ·
                Declared Directions:{' '}
                <span className="text-slate-100">{gridDirectionSlots.length}</span>
              </div>
            )}
          </div>

          {gridResolved && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {gridDirectionSlots.map((slot) => {
                const snapshot = buildShowcasePlaybackSnapshot({
                  revision: gridResolved.revision,
                  directionId: slot.directionId,
                  isPlaying: masterPlaying,
                  elapsedMs: masterElapsedMs,
                  manualFrameIndex: masterFrameIndex,
                  speedOverride: preferences.globalSpeedScale,
                  loopModeOverride: preferences.globalLoopMode,
                });
                const isSelected = gridSelectedDirId === slot.directionId;

                return (
                  <div
                    key={slot.directionId}
                    onClick={() => setGridSelectedDirId(slot.directionId)}
                    className={`cursor-pointer rounded-xl transition-colors ${
                      isSelected ? 'ring-1 ring-indigo-500' : ''
                    }`}
                  >
                    <ShowcaseStageCanvas
                      title={`${slot.label} (${slot.directionId})`}
                      subtitle={
                        slot.status === 'populated'
                          ? `${slot.frameCount} frames · ${slot.effectiveFps} FPS · ${slot.totalCycleDurationMs}ms cycle`
                          : slot.status === 'empty'
                            ? 'Empty (0 frames)'
                            : 'Missing sequence'
                      }
                      revision={gridResolved.revision}
                      directionId={slot.directionId}
                      directionStatus={slot.status}
                      snapshot={snapshot}
                      visual={preferences.visual}
                      spriteSetsById={spriteSetsById}
                      buffersBySha={buffersBySha}
                      viewportWidth={280}
                      viewportHeight={210}
                      compact
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* MODE 4: REVISION COMPARISON */}
      {!loading && animations.length > 0 && preferences.mode === 'revision_compare' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-800 bg-[#111723] p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <label className="space-y-1">
              <span className="text-slate-400">Animation Asset</span>
              <select
                aria-label="Revision comparison animation"
                value={revCompareAnim?.animationId ?? ''}
                onChange={(e) => {
                  const nextAnim = animations.find((a) => a.animationId === e.target.value);
                  if (!nextAnim) return;
                  const revs = nextAnim.revisions;
                  const l = revs[0];
                  const r = revs[revs.length - 1];
                  const firstDir = r
                    ? sortSchemeDirections(r.directionScheme.directions)[0]?.directionId ?? null
                    : null;
                  updatePrefs((prev) => ({
                    ...prev,
                    revisionCompareAnimationId: nextAnim.animationId,
                    revisionCompareLeftId: l?.revisionId ?? null,
                    revisionCompareRightId: r?.revisionId ?? null,
                    revisionCompareDirectionId: firstDir,
                  }));
                }}
                className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-2 text-slate-100"
              >
                {animations.map((a) => (
                  <option key={a.animationId} value={a.animationId}>
                    {a.title} ({a.revisions.length} revs)
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-slate-400">Left Revision (Baseline)</span>
              <select
                aria-label="Left comparison revision"
                value={revCompareLeft?.revisionId ?? ''}
                onChange={(e) =>
                  updatePrefs((prev) => ({
                    ...prev,
                    revisionCompareLeftId: e.target.value,
                  }))
                }
                className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-2 font-mono text-slate-100"
              >
                {(revCompareAnim?.revisions ?? []).map((rev) => (
                  <option key={rev.revisionId} value={rev.revisionId}>
                    rev {rev.revisionNumber} — {rev.operation}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-slate-400">Right Revision (Target)</span>
              <select
                aria-label="Right comparison revision"
                value={revCompareRight?.revisionId ?? ''}
                onChange={(e) =>
                  updatePrefs((prev) => ({
                    ...prev,
                    revisionCompareRightId: e.target.value,
                  }))
                }
                className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-2 font-mono text-slate-100"
              >
                {(revCompareAnim?.revisions ?? []).map((rev) => (
                  <option key={rev.revisionId} value={rev.revisionId}>
                    rev {rev.revisionNumber} — {rev.operation}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-slate-400">Direction</span>
              <select
                aria-label="Revision comparison direction"
                value={revCompareActiveDir}
                onChange={(e) =>
                  updatePrefs((prev) => ({
                    ...prev,
                    revisionCompareDirectionId: e.target.value,
                  }))
                }
                className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-2 font-mono text-slate-100"
              >
                {revCompareDirs.map((dir) => (
                  <option key={dir} value={dir}>
                    {dir}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {revCompareAnim && revCompareLeft && revCompareRight && (
            <>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                {[
                  { label: 'Left Revision', rev: revCompareLeft },
                  { label: 'Right Revision', rev: revCompareRight },
                ].map(({ label, rev }) => {
                  const snapshot = buildShowcasePlaybackSnapshot({
                    revision: rev,
                    directionId: revCompareActiveDir,
                    isPlaying: masterPlaying,
                    elapsedMs: masterElapsedMs,
                    manualFrameIndex: masterFrameIndex,
                    speedOverride: preferences.globalSpeedScale,
                    loopModeOverride: preferences.globalLoopMode,
                  });
                  const dirSlot = resolveShowcaseDirectionSlots(rev).find(
                    (d) => d.directionId === revCompareActiveDir,
                  );

                  return (
                    <ShowcaseStageCanvas
                      key={`${label}-${rev.revisionId}`}
                      title={`${revCompareAnim.title} — rev ${rev.revisionNumber}`}
                      subtitle={`${label} · ${rev.summary}`}
                      revision={rev}
                      directionId={revCompareActiveDir}
                      directionStatus={dirSlot?.status ?? 'missing_sequence'}
                      snapshot={snapshot}
                      visual={preferences.visual}
                      spriteSetsById={spriteSetsById}
                      buffersBySha={buffersBySha}
                      viewportWidth={460}
                      viewportHeight={280}
                    />
                  );
                })}
              </div>

              {revDiff && (
                <div className="rounded-xl border border-slate-800 bg-[#111723] p-4 space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-white">
                      Revision Difference Summary (rev {revDiff.leftRevisionNumber} vs rev{' '}
                      {revDiff.rightRevisionNumber})
                    </h3>
                    <div className="font-mono tabular-nums text-slate-400">
                      FPS changed: {revDiff.fpsChanged ? 'Yes' : 'No'} · Loop changed:{' '}
                      {revDiff.loopModeChanged ? 'Yes' : 'No'} · Scheme changed:{' '}
                      {revDiff.schemeKindChanged ? 'Yes' : 'No'}
                    </div>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left font-mono text-[11px] tabular-nums border-collapse">
                      <thead>
                        <tr className="border-b border-slate-800 text-slate-400">
                          <th className="py-1.5 pr-4">Direction</th>
                          <th className="py-1.5 pr-4">rev {revDiff.leftRevisionNumber} Frames</th>
                          <th className="py-1.5 pr-4">rev {revDiff.leftRevisionNumber} Cycle</th>
                          <th className="py-1.5 pr-4">rev {revDiff.rightRevisionNumber} Frames</th>
                          <th className="py-1.5 pr-4">rev {revDiff.rightRevisionNumber} Cycle</th>
                          <th className="py-1.5">Delta</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {revDiff.directionDeltas.map((row) => (
                          <tr key={row.directionId} className="text-slate-200">
                            <td className="py-1.5 pr-4 font-semibold">{row.directionId}</td>
                            <td className="py-1.5 pr-4">{row.leftFrameCount ?? 'missing'}</td>
                            <td className="py-1.5 pr-4">
                              {row.leftDurationMs !== null ? `${row.leftDurationMs}ms` : '—'}
                            </td>
                            <td className="py-1.5 pr-4">{row.rightFrameCount ?? 'missing'}</td>
                            <td className="py-1.5 pr-4">
                              {row.rightDurationMs !== null ? `${row.rightDurationMs}ms` : '—'}
                            </td>
                            <td
                              className={`py-1.5 ${
                                row.changed ? 'text-amber-300' : 'text-slate-500'
                              }`}
                            >
                              {row.changed ? 'Modified' : 'Unchanged'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
