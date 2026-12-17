import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  Compass,
  Copy,
  Film,
  FolderPlus,
  Plus,
  Save,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  type AnimationAssetRecord,
  type AnimationFrameSourceRef,
  type AnimationLoopMode,
  type AnimationPlaybackConfig,
  type AnimationRevision,
  type AnimationStudioCategory,
  type AnimationStudioFrame,
  BUILT_IN_ANIMATION_CATEGORIES,
  type BuiltInAnimationCategoryInfo,
  type CustomAnimationCategory,
  type DirectionalAnimationSequence,
  addFrameToSequence,
  computeSequenceTotalDurationMs,
  duplicateFrameInSequence,
  evaluateDirectionalAnimationCoverage,
  removeFrameFromSequence,
  reorderFrameInSequence,
  resolveEffectiveAnimationFrameDurationMs,
  syncSequencesToDirectionScheme,
  updateFrameInSequence,
} from '../../animation-studio/index.ts';
import type { ArtworkCatalogItem } from '../../artwork-studio/index.ts';
import type { DirectionScheme } from '../../contracts/common.ts';
import {
  type DirectionSchemeConfig,
  type DirectionalSlotDefinition,
  type DirectionalSpriteSet,
  type DirectionalSubjectKind,
  createPresetDirectionScheme,
  normalizeDirectionId,
  sortSchemeDirections,
} from '../../directional-sprite/index.ts';
import { type PixelBuffer, decodePngBlobToPixelBuffer } from '../../pixel-editor/index.ts';
import type { CatalogResponsePayload } from '../artwork-studio/types.ts';
import { AnimationPlaybackCanvas } from './AnimationPlaybackCanvas.tsx';

interface ApiErrorPayload {
  ok: false;
  error?: { code?: string; message?: string };
}

interface AnimationValidationResponse {
  valid: boolean;
  coverage: ReturnType<typeof evaluateDirectionalAnimationCoverage>;
  referenceErrors: Array<{
    code: string;
    directionId: string | null;
    frameId: string | null;
    message: string;
  }>;
  warnings: Array<{
    code: string;
    directionId: string | null;
    frameId: string | null;
    message: string;
  }>;
}

async function readJsonSafely<T>(res: Response): Promise<T | ApiErrorPayload> {
  const text = await res.text();
  if (!text) {
    return {
      ok: false,
      error: { message: `HTTP ${res.status} (${res.statusText || 'Error'})` },
    };
  }
  try {
    return JSON.parse(text) as T | ApiErrorPayload;
  } catch {
    return {
      ok: false,
      error: { message: text.slice(0, 200) },
    };
  }
}

interface DraftRevisionState {
  title: string;
  subjectKind: DirectionalSubjectKind;
  category: AnimationStudioCategory;
  customCategoryId: string | null;
  customCategoryLabel: string | null;
  loadedRevisionId: string;
  loadedRevisionNumber: number;
  directionScheme: DirectionSchemeConfig;
  linkedSpriteSetId: string | null;
  linkedSpriteRevision: number | null;
  playbackConfig: AnimationPlaybackConfig;
  sequences: Record<string, DirectionalAnimationSequence>;
  notes: string;
}

function buildDraftFromRevision(
  anim: AnimationAssetRecord,
  rev: AnimationRevision,
): DraftRevisionState {
  return {
    title: anim.title,
    subjectKind: anim.subjectKind,
    category: anim.category,
    customCategoryId: anim.customCategoryId,
    customCategoryLabel: anim.customCategoryLabel,
    loadedRevisionId: rev.revisionId,
    loadedRevisionNumber: rev.revisionNumber,
    directionScheme: rev.directionScheme,
    linkedSpriteSetId: rev.linkedSpriteSetId,
    linkedSpriteRevision: rev.linkedSpriteRevision,
    playbackConfig: rev.playbackConfig,
    sequences: rev.sequences,
    notes: rev.notes,
  };
}

export interface AnimationStudioProps {
  libraryRefreshSignal?: number;
}

export function AnimationStudio({ libraryRefreshSignal = 0 }: AnimationStudioProps) {
  const [animations, setAnimations] = useState<AnimationAssetRecord[]>([]);
  const [activeAnimationId, setActiveAnimationId] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftRevisionState | null>(null);
  const [dirty, setDirty] = useState(false);
  const [validation, setValidation] = useState<AnimationValidationResponse | null>(null);

  const [builtInCategories, setBuiltInCategories] = useState<BuiltInAnimationCategoryInfo[]>(
    BUILT_IN_ANIMATION_CATEGORIES,
  );
  const [customCategories, setCustomCategories] = useState<CustomAnimationCategory[]>([]);
  const [categoryFilter, setCategoryFilter] = useState<string>('all');

  const [catalogItems, setCatalogItems] = useState<ArtworkCatalogItem[]>([]);
  const [spriteSets, setSpriteSets] = useState<DirectionalSpriteSet[]>([]);
  const [buffersBySha, setBuffersBySha] = useState<Record<string, PixelBuffer>>({});

  const [activeDirectionId, setActiveDirectionId] = useState<string>('S');
  const [selectedFrameIndex, setSelectedFrameIndex] = useState<number>(0);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // New Animation form state
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newSubjectKind, setNewSubjectKind] = useState<DirectionalSubjectKind>('character');
  const [newCategoryValue, setNewCategoryValue] = useState('idle');
  const [newSchemeKind, setNewSchemeKind] = useState<DirectionScheme>('4_dir');
  const [newLinkedSpriteSetId, setNewLinkedSpriteSetId] = useState('');
  const [newSeedFromSprite, setNewSeedFromSprite] = useState(true);
  const [newDefaultFps, setNewDefaultFps] = useState('8');

  // Custom category creator
  const [newCustomCatLabel, setNewCustomCatLabel] = useState('');

  // Add frame controls
  const [frameSourceMode, setFrameSourceMode] = useState<'library_asset' | 'directional_sprite'>(
    'library_asset',
  );
  const [frameAssetId, setFrameAssetId] = useState('');
  const [frameRegionEnabled, setFrameRegionEnabled] = useState(false);
  const [frameRx, setFrameRx] = useState('0');
  const [frameRy, setFrameRy] = useState('0');
  const [frameRw, setFrameRw] = useState('32');
  const [frameRh, setFrameRh] = useState('32');
  const [frameSpriteSetId, setFrameSpriteSetId] = useState('');
  const [frameSpriteDirId, setFrameSpriteDirId] = useState('S');
  const [frameDurationInput, setFrameDurationInput] = useState('');

  // Custom direction slot addition
  const [customDirId, setCustomDirId] = useState('');
  const [customDirLabel, setCustomDirLabel] = useState('');

  // Revision summary note
  const [revisionSummary, setRevisionSummary] = useState('');

  const loadWorkspace = useCallback(
    async (preferAnimationId?: string | null) => {
      setLoading(true);
      setError(null);
      try {
        const [animRes, catTypesRes, artCatRes, spriteRes] = await Promise.all([
          fetch('/api/animations'),
          fetch('/api/animations/categories'),
          fetch('/api/library/artwork/catalog'),
          fetch('/api/directional-sprites'),
        ]);

        const animPayload = await readJsonSafely<{ ok: true; animations: AnimationAssetRecord[] }>(
          animRes,
        );
        const catTypesPayload = await readJsonSafely<{
          ok: true;
          builtInCategories: BuiltInAnimationCategoryInfo[];
          customCategories: CustomAnimationCategory[];
        }>(catTypesRes);
        const artCatPayload = await readJsonSafely<CatalogResponsePayload>(artCatRes);
        const spritePayload = await readJsonSafely<{ ok: true; spriteSets: DirectionalSpriteSet[] }>(
          spriteRes,
        );

        if (catTypesRes.ok && catTypesPayload.ok) {
          setBuiltInCategories(catTypesPayload.builtInCategories);
          setCustomCategories(catTypesPayload.customCategories);
        }

        if (artCatRes.ok && artCatPayload.ok) {
          setCatalogItems(artCatPayload.items);
          if (artCatPayload.items[0]?.asset.assetId) {
            setFrameAssetId((prev) => prev || artCatPayload.items[0].asset.assetId);
          }
        }

        if (spriteRes.ok && spritePayload.ok) {
          setSpriteSets(spritePayload.spriteSets);
          if (spritePayload.spriteSets[0]?.spriteSetId) {
            setFrameSpriteSetId((prev) => prev || spritePayload.spriteSets[0].spriteSetId);
          }
        }

        if (!animRes.ok || !animPayload.ok) {
          setError(
            !animPayload.ok && animPayload.error?.message
              ? animPayload.error.message
              : 'Unable to load Animation Studio workspace.',
          );
        } else {
          setAnimations(animPayload.animations);
          const chosenId =
            (preferAnimationId &&
            animPayload.animations.some((a) => a.animationId === preferAnimationId)
              ? preferAnimationId
              : null) ??
            (activeAnimationId &&
            animPayload.animations.some((a) => a.animationId === activeAnimationId)
              ? activeAnimationId
              : null) ??
            animPayload.animations[0]?.animationId ??
            null;

          setActiveAnimationId(chosenId);
          const found = animPayload.animations.find((a) => a.animationId === chosenId) ?? null;
          if (found) {
            const latestRev =
              found.revisions.find((r) => r.revisionId === found.currentRevisionId) ??
              found.revisions[found.revisions.length - 1];
            setDraft(buildDraftFromRevision(found, latestRev));
            setDirty(false);
            const ordered = sortSchemeDirections(latestRev.directionScheme.directions);
            setActiveDirectionId((prev) =>
              ordered.some((d) => d.directionId === prev)
                ? prev
                : ordered[0]?.directionId ?? 'NONE',
            );
            setSelectedFrameIndex(0);
          } else {
            setDraft(null);
            setDirty(false);
          }
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Network error loading Animation Studio.');
      } finally {
        setLoading(false);
      }
    },
    [activeAnimationId],
  );

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace, libraryRefreshSignal]);

  const activeAnimationRecord = useMemo(
    () => animations.find((a) => a.animationId === activeAnimationId) ?? null,
    [animations, activeAnimationId],
  );

  // Keep sprite direction dropdown synced with selected frameSpriteSetId
  const selectedFrameSpriteSet = useMemo(
    () => spriteSets.find((s) => s.spriteSetId === frameSpriteSetId) ?? null,
    [spriteSets, frameSpriteSetId],
  );

  useEffect(() => {
    if (!selectedFrameSpriteSet) return;
    const dirs = sortSchemeDirections(selectedFrameSpriteSet.directionScheme.directions);
    if (dirs.length > 0 && !dirs.some((d) => d.directionId === frameSpriteDirId)) {
      setFrameSpriteDirId(dirs[0].directionId);
    }
  }, [selectedFrameSpriteSet, frameSpriteDirId]);

  // Decode referenced PNG blobs into buffersBySha for Canvas 2D playback preview
  useEffect(() => {
    if (!draft) return;
    const shas = new Set<string>();
    for (const seq of Object.values(draft.sequences)) {
      for (const frame of seq.frames) {
        if (frame.sourceRef.sourceBlobSha256 && !buffersBySha[frame.sourceRef.sourceBlobSha256]) {
          shas.add(frame.sourceRef.sourceBlobSha256);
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
          // Validation surfaces missing/corrupt blobs cleanly
        }
      }
      if (!cancelled && Object.keys(loaded).length > 0) {
        setBuffersBySha((prev) => ({ ...prev, ...loaded }));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [draft, buffersBySha]);

  const orderedSlots = useMemo(
    () => (draft ? sortSchemeDirections(draft.directionScheme.directions) : []),
    [draft],
  );

  const liveCoverage = useMemo(
    () =>
      draft
        ? evaluateDirectionalAnimationCoverage({
            directionScheme: draft.directionScheme,
            playbackConfig: draft.playbackConfig,
            sequences: draft.sequences,
          })
        : null,
    [draft],
  );

  const activeSequence: DirectionalAnimationSequence | null = useMemo(() => {
    if (!draft) return null;
    return draft.sequences[activeDirectionId] ?? null;
  }, [draft, activeDirectionId]);

  const selectedFrame: AnimationStudioFrame | null = useMemo(() => {
    if (!activeSequence || activeSequence.frames.length === 0) return null;
    const clamped = Math.max(0, Math.min(activeSequence.frames.length - 1, selectedFrameIndex));
    return activeSequence.frames[clamped] ?? null;
  }, [activeSequence, selectedFrameIndex]);

  const filteredAnimations = useMemo(() => {
    if (categoryFilter === 'all') return animations;
    if (categoryFilter.startsWith('custom:')) {
      const customId = categoryFilter.slice('custom:'.length);
      return animations.filter((a) => a.customCategoryId === customId);
    }
    return animations.filter((a) => a.category === categoryFilter && !a.customCategoryId);
  }, [animations, categoryFilter]);

  const updateDraft = (updater: (prev: DraftRevisionState) => DraftRevisionState) => {
    setDraft((prev) => (prev ? updater(prev) : prev));
    setDirty(true);
    setNotice(null);
  };

  const handleSelectAnimation = (animationId: string) => {
    const found = animations.find((a) => a.animationId === animationId);
    if (!found) return;
    const latest =
      found.revisions.find((r) => r.revisionId === found.currentRevisionId) ??
      found.revisions[found.revisions.length - 1];
    setActiveAnimationId(animationId);
    setDraft(buildDraftFromRevision(found, latest));
    setDirty(false);
    setValidation(null);
    setError(null);
    setNotice(null);
    const ordered = sortSchemeDirections(latest.directionScheme.directions);
    setActiveDirectionId(ordered[0]?.directionId ?? 'NONE');
    setSelectedFrameIndex(0);
  };

  const handleLoadHistoricalRevision = (revisionId: string) => {
    if (!activeAnimationRecord) return;
    const rev = activeAnimationRecord.revisions.find((r) => r.revisionId === revisionId);
    if (!rev) return;
    setDraft(buildDraftFromRevision(activeAnimationRecord, rev));
    setDirty(false);
    setValidation(null);
    const ordered = sortSchemeDirections(rev.directionScheme.directions);
    if (!ordered.some((d) => d.directionId === activeDirectionId)) {
      setActiveDirectionId(ordered[0]?.directionId ?? 'NONE');
    }
    setSelectedFrameIndex(0);
    setNotice(
      `Loaded immutable revision ${rev.revisionNumber}. Saving edits creates a new forward revision without altering rev ${rev.revisionNumber}.`,
    );
  };

  const handleCreateCustomCategory = async () => {
    if (!newCustomCatLabel.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/animations/categories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: newCustomCatLabel.trim() }),
      });
      const payload = await readJsonSafely<{
        ok: true;
        category: CustomAnimationCategory;
        customCategories: CustomAnimationCategory[];
      }>(res);
      if (!res.ok || !payload.ok) {
        setError(
          !payload.ok && payload.error?.message
            ? payload.error.message
            : 'Unable to save custom animation category.',
        );
        return;
      }
      setCustomCategories(payload.customCategories);
      setNewCategoryValue(`custom:${payload.category.categoryId}`);
      setNewCustomCatLabel('');
      setNotice(`Added custom animation category "${payload.category.label}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error creating custom category.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateAnimation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);

    let category: AnimationStudioCategory = 'idle';
    let customCategoryId: string | null = null;
    let customCategoryLabel: string | null = null;

    if (newCategoryValue.startsWith('custom:')) {
      const cid = newCategoryValue.slice('custom:'.length);
      const foundCustom = customCategories.find((c) => c.categoryId === cid);
      category = 'custom';
      customCategoryId = cid;
      customCategoryLabel = foundCustom?.label ?? cid;
    } else {
      category = newCategoryValue as AnimationStudioCategory;
    }

    try {
      const res = await fetch('/api/animations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: newTitle.trim(),
          subjectKind: newSubjectKind,
          category,
          customCategoryId,
          customCategoryLabel,
          schemeKind: newSchemeKind,
          linkedSpriteSetId: newLinkedSpriteSetId || null,
          seedFramesFromLinkedSprite: Boolean(newLinkedSpriteSetId && newSeedFromSprite),
          playbackConfig: {
            defaultFps: Math.max(0.1, Number.parseFloat(newDefaultFps) || 8),
            loopMode: 'loop',
            playbackOrder: 'forward',
            defaultSpeedScale: 1,
          },
        }),
      });
      const payload = await readJsonSafely<{
        ok: true;
        animation: AnimationAssetRecord;
        validation: AnimationValidationResponse;
      }>(res);
      if (!res.ok || !payload.ok) {
        setError(
          !payload.ok && payload.error?.message
            ? payload.error.message
            : 'Unable to create animation.',
        );
        return;
      }
      const created = payload.animation;
      const rev1 = created.revisions[0];
      setAnimations((prev) => [created, ...prev]);
      setActiveAnimationId(created.animationId);
      setDraft(buildDraftFromRevision(created, rev1));
      setDirty(false);
      setValidation(payload.validation);
      const ordered = sortSchemeDirections(rev1.directionScheme.directions);
      setActiveDirectionId(ordered[0]?.directionId ?? 'NONE');
      setSelectedFrameIndex(0);
      setShowCreateForm(false);
      setNewTitle('');
      setNotice(`Created animation "${created.title}" (rev 1).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error creating animation.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveNewRevision = async () => {
    if (!activeAnimationRecord || !draft) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/animations/${encodeURIComponent(activeAnimationRecord.animationId)}/revisions`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: draft.title,
            subjectKind: draft.subjectKind,
            category: draft.category,
            customCategoryId: draft.customCategoryId,
            customCategoryLabel: draft.customCategoryLabel,
            parentRevisionId: draft.loadedRevisionId,
            operation:
              draft.loadedRevisionId !== activeAnimationRecord.currentRevisionId
                ? 'branch_from_revision'
                : 'edit_frames',
            summary: revisionSummary.trim() || undefined,
            directionScheme: draft.directionScheme,
            linkedSpriteSetId: draft.linkedSpriteSetId,
            linkedSpriteRevision: draft.linkedSpriteRevision,
            playbackConfig: draft.playbackConfig,
            sequences: draft.sequences,
            notes: draft.notes,
          }),
        },
      );
      const payload = await readJsonSafely<{
        ok: true;
        animation: AnimationAssetRecord;
        validation: AnimationValidationResponse;
      }>(res);
      if (!res.ok || !payload.ok) {
        setError(
          !payload.ok && payload.error?.message
            ? payload.error.message
            : 'Unable to save new immutable animation revision.',
        );
        return;
      }

      const updated = payload.animation;
      const latest =
        updated.revisions.find((r) => r.revisionId === updated.currentRevisionId) ??
        updated.revisions[updated.revisions.length - 1];
      setAnimations((prev) =>
        prev.map((a) => (a.animationId === updated.animationId ? updated : a)),
      );
      setDraft(buildDraftFromRevision(updated, latest));
      setDirty(false);
      setValidation(payload.validation);
      setRevisionSummary('');
      setNotice(
        `Saved immutable revision ${updated.currentRevision} of "${updated.title}" (historical revisions preserved).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error saving animation revision.');
    } finally {
      setBusy(false);
    }
  };

  const handleValidateActive = async () => {
    if (!activeAnimationRecord) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/animations/${encodeURIComponent(activeAnimationRecord.animationId)}/validate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            revisionId: draft?.loadedRevisionId ?? activeAnimationRecord.currentRevisionId,
          }),
        },
      );
      const payload = await readJsonSafely<{
        ok: true;
        validation: AnimationValidationResponse;
      }>(res);
      if (!res.ok || !payload.ok) {
        setError(
          !payload.ok && payload.error?.message ? payload.error.message : 'Validation failed.',
        );
        return;
      }
      setValidation(payload.validation);
      setNotice(
        payload.validation.valid
          ? 'All animation references and direction schemes passed validation.'
          : 'Animation validation reported reference or scheme issues.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error running validation.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddFrameToActiveDirection = async () => {
    if (!draft || !activeSequence) return;
    setBusy(true);
    setError(null);
    try {
      const lookupPayload =
        frameSourceMode === 'library_asset'
          ? {
              refKind: 'library_asset' as const,
              assetId: frameAssetId,
              sourceRegion: frameRegionEnabled
                ? {
                    x: Math.max(0, Number.parseInt(frameRx, 10) || 0),
                    y: Math.max(0, Number.parseInt(frameRy, 10) || 0),
                    width: Math.max(1, Number.parseInt(frameRw, 10) || 1),
                    height: Math.max(1, Number.parseInt(frameRh, 10) || 1),
                  }
                : null,
            }
          : {
              refKind: 'directional_sprite' as const,
              spriteSetId: frameSpriteSetId,
              directionId: frameSpriteDirId,
            };

      const res = await fetch('/api/animations/resolve-frame-ref', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(lookupPayload),
      });
      const payload = await readJsonSafely<{ ok: true; sourceRef: AnimationFrameSourceRef }>(res);
      if (!res.ok || !payload.ok) {
        setError(
          !payload.ok && payload.error?.message
            ? payload.error.message
            : 'Unable to resolve frame source reference.',
        );
        return;
      }

      const parsedDur =
        frameDurationInput.trim() !== '' && Number.parseFloat(frameDurationInput) > 0
          ? Number.parseFloat(frameDurationInput)
          : null;

      const updatedSeq = addFrameToSequence(activeSequence, {
        sourceRef: payload.sourceRef,
        durationMs: parsedDur,
      });

      updateDraft((prev) => ({
        ...prev,
        sequences: {
          ...prev.sequences,
          [activeDirectionId]: updatedSeq,
        },
      }));
      setSelectedFrameIndex(updatedSeq.frames.length - 1);
      setNotice(`Added frame #${updatedSeq.frames.length} to ${activeDirectionId}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error resolving frame source.');
    } finally {
      setBusy(false);
    }
  };

  const applySchemeChange = (nextScheme: DirectionSchemeConfig) => {
    if (!draft) return;
    const sorted = sortSchemeDirections(nextScheme.directions);
    const cleanScheme: DirectionSchemeConfig = { ...nextScheme, directions: sorted };
    const nextSeqs = syncSequencesToDirectionScheme(cleanScheme, draft.sequences);
    updateDraft((prev) => ({
      ...prev,
      directionScheme: cleanScheme,
      sequences: nextSeqs,
    }));
    if (!sorted.some((d) => d.directionId === activeDirectionId)) {
      setActiveDirectionId(sorted[0]?.directionId ?? 'NONE');
      setSelectedFrameIndex(0);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800 pb-5">
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-slate-400">
            Universal RPG Asset Library · M4 Stage 2 Animation Studio Foundation
          </p>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-white text-balance">
            Animation Studio
          </h1>
          <p className="text-sm text-slate-300 max-w-2xl">
            Author directional frame timelines referencing immutable Library artwork and M4 Stage 1
            directional sprite sets, configure per-frame durations, FPS, and looping, and save
            immutable animation revisions.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowCreateForm((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-500 whitespace-nowrap"
        >
          <FolderPlus className="h-3.5 w-3.5" />
          <span>New Animation</span>
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-rose-500/40 bg-rose-950/30 px-4 py-3 text-xs text-rose-200"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-xl border border-emerald-500/40 bg-emerald-950/30 px-4 py-3 text-xs text-emerald-200"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-400" />
          <span>{notice}</span>
        </div>
      )}

      {/* Create Animation Form */}
      {showCreateForm && (
        <form
          onSubmit={(e) => void handleCreateAnimation(e)}
          className="rounded-xl border border-slate-800 bg-[#111723] p-5 space-y-4 text-xs"
        >
          <div className="flex items-center justify-between border-b border-slate-800 pb-3">
            <h2 className="text-sm font-semibold text-white">Create Animation Asset</h2>
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              className="text-slate-400 hover:text-white"
            >
              Close
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-6 gap-3">
            <label className="space-y-1 md:col-span-2">
              <span className="text-slate-400">Title</span>
              <input
                type="text"
                required
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="e.g. Guard Walk Cycle"
                className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white"
              />
            </label>

            <label className="space-y-1">
              <span className="text-slate-400">Subject Kind</span>
              <select
                aria-label="New animation subject kind"
                value={newSubjectKind}
                onChange={(e) => setNewSubjectKind(e.target.value as DirectionalSubjectKind)}
                className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
              >
                <option value="character">character</option>
                <option value="monster">monster</option>
                <option value="npc">npc</option>
                <option value="prop">prop</option>
                <option value="equipment">equipment</option>
                <option value="vfx">vfx</option>
                <option value="custom">custom</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-slate-400">Category</span>
              <select
                aria-label="New animation category"
                value={newCategoryValue}
                onChange={(e) => setNewCategoryValue(e.target.value)}
                className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
              >
                {builtInCategories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label} ({c.group})
                  </option>
                ))}
                {customCategories.map((c) => (
                  <option key={c.categoryId} value={`custom:${c.categoryId}`}>
                    {c.label} (Custom)
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-slate-400">Direction Scheme</span>
              <select
                aria-label="New animation direction scheme"
                value={newSchemeKind}
                onChange={(e) => setNewSchemeKind(e.target.value as DirectionScheme)}
                className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
              >
                <option value="2_dir">2-Direction (E / W)</option>
                <option value="4_dir">4-Direction (S / W / N / E)</option>
                <option value="8_dir">8-Direction (S..SE)</option>
                <option value="none">Single / Directionless (NONE)</option>
                <option value="custom">Custom Direction Set</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-slate-400">Default FPS</span>
              <input
                type="number"
                step="0.5"
                min="0.5"
                max="120"
                aria-label="New animation default FPS"
                value={newDefaultFps}
                onChange={(e) => setNewDefaultFps(e.target.value)}
                className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-white"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1 border-t border-slate-800/80">
            <div className="space-y-2">
              <label className="block space-y-1">
                <span className="text-slate-400">Link M4 Stage 1 Directional Sprite Set (Optional)</span>
                <select
                  aria-label="Link directional sprite set"
                  value={newLinkedSpriteSetId}
                  onChange={(e) => setNewLinkedSpriteSetId(e.target.value)}
                  className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
                >
                  <option value="">None (build timeline manually)</option>
                  {spriteSets.map((s) => (
                    <option key={s.spriteSetId} value={s.spriteSetId}>
                      {s.title} ({s.directionScheme.schemeKind}, rev {s.currentRevision})
                    </option>
                  ))}
                </select>
              </label>
              {newLinkedSpriteSetId && (
                <label className="inline-flex items-center gap-2 text-slate-300">
                  <input
                    type="checkbox"
                    checked={newSeedFromSprite}
                    onChange={(e) => setNewSeedFromSprite(e.target.checked)}
                  />
                  <span>Seed initial directional frames from linked sprite set</span>
                </label>
              )}
            </div>

            <div className="space-y-1">
              <span className="text-slate-400 block">Add Custom Category</span>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={newCustomCatLabel}
                  onChange={(e) => setNewCustomCatLabel(e.target.value)}
                  placeholder="e.g. Parry Counter"
                  className="flex-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white"
                />
                <button
                  type="button"
                  disabled={busy || !newCustomCatLabel.trim()}
                  onClick={() => void handleCreateCustomCategory()}
                  className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-slate-200 hover:bg-slate-800 disabled:opacity-45"
                >
                  Add Category
                </button>
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-slate-300"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy || !newTitle.trim()}
              className="rounded-md bg-indigo-600 px-4 py-1.5 font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              Create Animation
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="rounded-xl border border-slate-800 bg-[#111723] p-8 text-xs text-slate-400">
          Loading Animation Studio...
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[300px_minmax(0,1fr)] gap-6 items-start">
          {/* Left Rail: Animations List & Category Filter */}
          <aside className="rounded-xl border border-slate-800 bg-[#111723] p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
              <div className="flex items-center gap-1.5">
                <Film className="h-3.5 w-3.5 text-indigo-400" />
                <h2 className="font-semibold text-white">Animations</h2>
              </div>
              <span className="font-mono text-slate-400">{filteredAnimations.length}</span>
            </div>

            <select
              aria-label="Filter animations by category"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-200"
            >
              <option value="all">All Categories ({animations.length})</option>
              {builtInCategories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
              {customCategories.map((c) => (
                <option key={c.categoryId} value={`custom:${c.categoryId}`}>
                  {c.label} (Custom)
                </option>
              ))}
            </select>

            {filteredAnimations.length === 0 ? (
              <p className="text-slate-400 py-2">
                No animations match this filter. Create an animation to start sequencing Library
                artwork or directional sprites.
              </p>
            ) : (
              <div className="space-y-1.5">
                {filteredAnimations.map((anim) => {
                  const selected = anim.animationId === activeAnimationId;
                  const latest =
                    anim.revisions.find((r) => r.revisionId === anim.currentRevisionId) ??
                    anim.revisions[anim.revisions.length - 1];
                  const cov = evaluateDirectionalAnimationCoverage(latest);
                  return (
                    <button
                      key={anim.animationId}
                      type="button"
                      onClick={() => handleSelectAnimation(anim.animationId)}
                      className={`w-full text-left rounded-lg border px-3 py-2.5 transition-colors ${
                        selected
                          ? 'border-indigo-500 bg-indigo-950/35 text-white'
                          : 'border-slate-800 bg-[#0d121c] text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="font-medium truncate">{anim.title}</div>
                      <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                        {anim.customCategoryLabel ?? anim.category} · rev {anim.currentRevision} ·{' '}
                        {cov.populatedDirections}/{cov.totalDirections} dirs ({cov.totalFramesAcrossDirections}f)
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </aside>

          {/* Main Editor */}
          {activeAnimationRecord && draft ? (
            <div className="min-w-0 space-y-6">
              {/* Top Revision, Provenance & Save Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-[#111723] p-4 text-xs">
                <div>
                  <h2 className="text-sm font-semibold text-white">
                    {draft.title}{' '}
                    <span className="font-mono text-slate-400 font-normal">
                      (viewing rev {draft.loadedRevisionNumber} of {activeAnimationRecord.currentRevision}
                      {dirty ? ' · unsaved edits' : ''})
                    </span>
                  </h2>
                  {liveCoverage && (
                    <p className="text-[11px] font-mono text-slate-400 mt-0.5">
                      Category: {draft.customCategoryLabel ?? draft.category} · Scheme:{' '}
                      {draft.directionScheme.schemeKind} · Populated:{' '}
                      {liveCoverage.populatedDirections}/{liveCoverage.totalDirections} · Total
                      Frames: {liveCoverage.totalFramesAcrossDirections} · Empty:{' '}
                      {liveCoverage.emptyDirections.length > 0
                        ? liveCoverage.emptyDirections.join(', ')
                        : 'None'}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Load animation revision"
                    value={draft.loadedRevisionId}
                    onChange={(e) => handleLoadHistoricalRevision(e.target.value)}
                    className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-slate-100"
                  >
                    {[...activeAnimationRecord.revisions].reverse().map((r) => (
                      <option key={r.revisionId} value={r.revisionId}>
                        rev {r.revisionNumber} ({r.operation})
                      </option>
                    ))}
                  </select>

                  <input
                    type="text"
                    value={revisionSummary}
                    onChange={(e) => setRevisionSummary(e.target.value)}
                    placeholder="Revision summary note"
                    className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white w-44"
                  />

                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleValidateActive()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>Validate</span>
                  </button>

                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSaveNewRevision()}
                    className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3.5 py-1.5 font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>Save New Immutable Revision</span>
                  </button>
                </div>
              </div>

              {validation && (!validation.valid || validation.warnings.length > 0) && (
                <div
                  role="alert"
                  className={`rounded-xl border p-3 text-xs space-y-1 ${
                    validation.valid
                      ? 'border-amber-500/40 bg-amber-950/20 text-amber-200'
                      : 'border-rose-500/40 bg-rose-950/25 text-rose-200'
                  }`}
                >
                  <div className="font-semibold">
                    {validation.valid ? 'Coverage Warnings' : 'Validation Errors'}
                  </div>
                  {validation.referenceErrors.map((err, i) => (
                    <div key={`err-${i}`}>• {err.code}: {err.message}</div>
                  ))}
                  {validation.warnings.map((w, i) => (
                    <div key={`warn-${i}`}>• {w.code}: {w.message}</div>
                  ))}
                </div>
              )}

              {/* Basic Editor Playback Preview */}
              <AnimationPlaybackCanvas
                directionScheme={draft.directionScheme}
                playbackConfig={draft.playbackConfig}
                sequences={draft.sequences}
                activeDirectionId={activeDirectionId}
                selectedFrameIndex={selectedFrameIndex}
                buffersBySha={buffersBySha}
                onSelectDirection={(dirId) => {
                  setActiveDirectionId(dirId);
                  setSelectedFrameIndex(0);
                }}
                onSelectFrameIndex={setSelectedFrameIndex}
                onChangePlaybackConfig={(nextCfg) =>
                  updateDraft((p) => ({ ...p, playbackConfig: nextCfg }))
                }
              />

              {/* Ordered Frame Timeline Editor */}
              {activeSequence && (
                <section className="rounded-xl border border-slate-800 bg-[#111723] p-4 space-y-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
                    <div>
                      <h3 className="text-sm font-semibold text-white">
                        Frame Timeline · Direction "{activeDirectionId}"
                      </h3>
                      <p className="text-[11px] font-mono text-slate-400 mt-0.5">
                        {activeSequence.frames.length} frame(s) · Total duration{' '}
                        {computeSequenceTotalDurationMs(activeSequence, draft.playbackConfig)}ms ·
                        Dir FPS override: {activeSequence.fpsOverride ?? `inherit (${draft.playbackConfig.defaultFps})`}
                      </p>
                    </div>

                    {/* Global & Direction Timing Controls */}
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="inline-flex items-center gap-1.5 text-slate-300">
                        <span>Base FPS</span>
                        <input
                          type="number"
                          step="0.5"
                          min="0.5"
                          max="120"
                          aria-label="Animation default FPS"
                          value={draft.playbackConfig.defaultFps}
                          onChange={(e) =>
                            updateDraft((p) => ({
                              ...p,
                              playbackConfig: {
                                ...p.playbackConfig,
                                defaultFps: Math.max(0.5, Number.parseFloat(e.target.value) || 8),
                              },
                            }))
                          }
                          className="w-16 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
                        />
                      </label>
                      <label className="inline-flex items-center gap-1.5 text-slate-300">
                        <span>{activeDirectionId} FPS</span>
                        <input
                          type="number"
                          step="0.5"
                          min="0.5"
                          max="120"
                          placeholder="Inherit"
                          aria-label="Direction FPS override"
                          value={activeSequence.fpsOverride ?? ''}
                          onChange={(e) => {
                            const val = e.target.value.trim();
                            updateDraft((p) => ({
                              ...p,
                              sequences: {
                                ...p.sequences,
                                [activeDirectionId]: {
                                  ...p.sequences[activeDirectionId],
                                  fpsOverride:
                                    val === '' ? null : Math.max(0.5, Number.parseFloat(val) || 8),
                                },
                              },
                            }));
                          }}
                          className="w-20 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
                        />
                      </label>
                      <select
                        aria-label="Direction loop mode override"
                        value={activeSequence.loopModeOverride ?? ''}
                        onChange={(e) =>
                          updateDraft((p) => ({
                            ...p,
                            sequences: {
                              ...p.sequences,
                              [activeDirectionId]: {
                                ...p.sequences[activeDirectionId],
                                loopModeOverride:
                                  e.target.value === ''
                                    ? null
                                    : (e.target.value as AnimationLoopMode),
                              },
                            },
                          }))
                        }
                        className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
                      >
                        <option value="">Loop: Inherit ({draft.playbackConfig.loopMode})</option>
                        <option value="loop">Loop</option>
                        <option value="once">Play Once</option>
                        <option value="ping_pong">Ping-Pong</option>
                      </select>
                    </div>
                  </div>

                  {/* Add Frame Picker (Library Asset OR Directional Sprite Set) */}
                  <div className="rounded-lg border border-slate-800 bg-[#0d121c] p-3 space-y-2.5">
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="font-medium text-slate-200">Add Frame Source:</span>
                      <button
                        type="button"
                        onClick={() => setFrameSourceMode('library_asset')}
                        className={`rounded px-2.5 py-1 ${
                          frameSourceMode === 'library_asset'
                            ? 'bg-indigo-600 text-white'
                            : 'border border-slate-700 bg-slate-900 text-slate-300'
                        }`}
                      >
                        Library Artwork
                      </button>
                      <button
                        type="button"
                        onClick={() => setFrameSourceMode('directional_sprite')}
                        className={`rounded px-2.5 py-1 ${
                          frameSourceMode === 'directional_sprite'
                            ? 'bg-indigo-600 text-white'
                            : 'border border-slate-700 bg-slate-900 text-slate-300'
                        }`}
                      >
                        Directional Sprite Set
                      </button>
                    </div>

                    {frameSourceMode === 'library_asset' ? (
                      <div className="space-y-2">
                        <div className="grid grid-cols-1 sm:grid-cols-[1fr_130px_auto] gap-2 items-center">
                          <select
                            aria-label="Library artwork frame source"
                            value={frameAssetId}
                            onChange={(e) => setFrameAssetId(e.target.value)}
                            className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
                          >
                            {catalogItems.length === 0 && (
                              <option value="">No Library assets available</option>
                            )}
                            {catalogItems.map((item) => (
                              <option key={item.asset.assetId} value={item.asset.assetId}>
                                {item.metadata.displayName} ({item.asset.slug}) ·{' '}
                                {item.preferredVersion?.dimensions.width ?? '?'}×
                                {item.preferredVersion?.dimensions.height ?? '?'}
                              </option>
                            ))}
                          </select>
                          <input
                            type="number"
                            min="1"
                            placeholder="Duration ms (opt)"
                            aria-label="New frame duration ms"
                            value={frameDurationInput}
                            onChange={(e) => setFrameDurationInput(e.target.value)}
                            className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-white"
                          />
                          <button
                            type="button"
                            disabled={busy || !frameAssetId}
                            onClick={() => void handleAddFrameToActiveDirection()}
                            className="inline-flex items-center gap-1 rounded bg-indigo-600 px-3 py-1.5 font-medium text-white hover:bg-indigo-500 disabled:opacity-45"
                          >
                            <Plus className="h-3.5 w-3.5" />
                            <span>Add Frame</span>
                          </button>
                        </div>

                        <div className="flex flex-wrap items-center gap-3">
                          <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300">
                            <input
                              type="checkbox"
                              checked={frameRegionEnabled}
                              onChange={(e) => setFrameRegionEnabled(e.target.checked)}
                            />
                            <span>Crop source region (X, Y, W, H)</span>
                          </label>
                          {frameRegionEnabled && (
                            <div className="flex flex-wrap items-center gap-2 font-mono">
                              <input
                                type="number"
                                value={frameRx}
                                onChange={(e) => setFrameRx(e.target.value)}
                                placeholder="X"
                                className="w-16 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-white"
                              />
                              <input
                                type="number"
                                value={frameRy}
                                onChange={(e) => setFrameRy(e.target.value)}
                                placeholder="Y"
                                className="w-16 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-white"
                              />
                              <input
                                type="number"
                                value={frameRw}
                                onChange={(e) => setFrameRw(e.target.value)}
                                placeholder="W"
                                className="w-16 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-white"
                              />
                              <input
                                type="number"
                                value={frameRh}
                                onChange={(e) => setFrameRh(e.target.value)}
                                placeholder="H"
                                className="w-16 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-white"
                              />
                            </div>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-[1fr_130px_130px_auto] gap-2 items-center">
                        <select
                          aria-label="Directional sprite set source"
                          value={frameSpriteSetId}
                          onChange={(e) => setFrameSpriteSetId(e.target.value)}
                          className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
                        >
                          {spriteSets.length === 0 && (
                            <option value="">No directional sprite sets available</option>
                          )}
                          {spriteSets.map((s) => (
                            <option key={s.spriteSetId} value={s.spriteSetId}>
                              {s.title} ({s.directionScheme.schemeKind}, rev {s.currentRevision})
                            </option>
                          ))}
                        </select>
                        <select
                          aria-label="Directional sprite frame direction"
                          value={frameSpriteDirId}
                          onChange={(e) => setFrameSpriteDirId(e.target.value)}
                          className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-slate-100"
                        >
                          {selectedFrameSpriteSet ? (
                            sortSchemeDirections(selectedFrameSpriteSet.directionScheme.directions).map(
                              (slot) => (
                                <option key={slot.directionId} value={slot.directionId}>
                                  {slot.directionId}
                                </option>
                              ),
                            )
                          ) : (
                            <option value="">Dir</option>
                          )}
                        </select>
                        <input
                          type="number"
                          min="1"
                          placeholder="Duration ms (opt)"
                          value={frameDurationInput}
                          onChange={(e) => setFrameDurationInput(e.target.value)}
                          className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-white"
                        />
                        <button
                          type="button"
                          disabled={busy || !frameSpriteSetId || !frameSpriteDirId}
                          onClick={() => void handleAddFrameToActiveDirection()}
                          className="inline-flex items-center gap-1 rounded bg-indigo-600 px-3 py-1.5 font-medium text-white hover:bg-indigo-500 disabled:opacity-45"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          <span>Add Frame</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Frame Sequence Strip */}
                  {activeSequence.frames.length === 0 ? (
                    <p className="text-slate-400 py-2">
                      No frames in direction "{activeDirectionId}" yet. Add a Library artwork or
                      directional sprite frame above.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {activeSequence.frames.map((frame, idx) => {
                        const effMs = resolveEffectiveAnimationFrameDurationMs(
                          frame,
                          activeSequence,
                          draft.playbackConfig,
                        );
                        const isSelected = idx === selectedFrameIndex;
                        const label =
                          frame.sourceRef.refKind === 'directional_sprite'
                            ? `${frame.sourceRef.spriteTitle ?? frame.sourceRef.spriteSetId} [${frame.sourceRef.directionId}]`
                            : `${frame.sourceRef.assetSlug ?? frame.sourceRef.assetId}`;
                        return (
                          <div
                            key={frame.frameId}
                            className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 ${
                              isSelected
                                ? 'border-indigo-500 bg-indigo-950/30 text-white'
                                : 'border-slate-800 bg-[#0d121c] text-slate-300'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => setSelectedFrameIndex(idx)}
                              className="flex flex-wrap items-center gap-2.5 text-left"
                            >
                              <span className="font-mono font-semibold text-indigo-300">
                                #{idx + 1}
                              </span>
                              <span className="font-medium">{label}</span>
                              <span className="font-mono text-[11px] text-slate-400">
                                {frame.durationMs !== null
                                  ? `${frame.durationMs}ms (explicit)`
                                  : `${effMs}ms (FPS)`}
                              </span>
                            </button>

                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                aria-label={`Move frame ${idx + 1} left`}
                                disabled={idx === 0}
                                onClick={() => {
                                  updateDraft((p) => ({
                                    ...p,
                                    sequences: {
                                      ...p.sequences,
                                      [activeDirectionId]: reorderFrameInSequence(
                                        p.sequences[activeDirectionId],
                                        idx,
                                        idx - 1,
                                      ),
                                    },
                                  }));
                                  setSelectedFrameIndex(idx - 1);
                                }}
                                className="p-1 text-slate-400 hover:text-white disabled:opacity-35"
                              >
                                <ArrowLeft className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label={`Move frame ${idx + 1} right`}
                                disabled={idx === activeSequence.frames.length - 1}
                                onClick={() => {
                                  updateDraft((p) => ({
                                    ...p,
                                    sequences: {
                                      ...p.sequences,
                                      [activeDirectionId]: reorderFrameInSequence(
                                        p.sequences[activeDirectionId],
                                        idx,
                                        idx + 1,
                                      ),
                                    },
                                  }));
                                  setSelectedFrameIndex(idx + 1);
                                }}
                                className="p-1 text-slate-400 hover:text-white disabled:opacity-35"
                              >
                                <ArrowRight className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label={`Duplicate frame ${idx + 1}`}
                                onClick={() => {
                                  updateDraft((p) => ({
                                    ...p,
                                    sequences: {
                                      ...p.sequences,
                                      [activeDirectionId]: duplicateFrameInSequence(
                                        p.sequences[activeDirectionId],
                                        frame.frameId,
                                      ),
                                    },
                                  }));
                                  setSelectedFrameIndex(idx + 1);
                                }}
                                className="p-1 text-slate-400 hover:text-indigo-300"
                              >
                                <Copy className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label={`Remove frame ${idx + 1}`}
                                onClick={() => {
                                  updateDraft((p) => ({
                                    ...p,
                                    sequences: {
                                      ...p.sequences,
                                      [activeDirectionId]: removeFrameFromSequence(
                                        p.sequences[activeDirectionId],
                                        frame.frameId,
                                      ),
                                    },
                                  }));
                                  setSelectedFrameIndex((cur) => Math.max(0, cur - 1));
                                }}
                                className="p-1 text-slate-400 hover:text-rose-300"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Selected Frame Inspector */}
                  {selectedFrame && (
                    <div className="rounded-lg border border-slate-800 bg-[#0d121c] p-3 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-white">
                          Selected Frame #{selectedFrame.orderIndex + 1} Properties
                        </span>
                        <span className="font-mono text-[11px] text-slate-400">
                          Asset {selectedFrame.sourceRef.assetId} · Ver{' '}
                          {selectedFrame.sourceRef.versionId}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                        <label className="space-y-1">
                          <span className="text-slate-400">Duration ms (blank=FPS)</span>
                          <input
                            type="number"
                            min="1"
                            aria-label="Selected frame duration ms"
                            value={selectedFrame.durationMs ?? ''}
                            onChange={(e) => {
                              const raw = e.target.value.trim();
                              const val =
                                raw === '' ? null : Math.max(1, Number.parseFloat(raw) || 1);
                              updateDraft((p) => ({
                                ...p,
                                sequences: {
                                  ...p.sequences,
                                  [activeDirectionId]: updateFrameInSequence(
                                    p.sequences[activeDirectionId],
                                    selectedFrame.frameId,
                                    { durationMs: val },
                                  ),
                                },
                              }));
                            }}
                            placeholder="Inherit FPS"
                            className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-slate-400">Offset X</span>
                          <input
                            type="number"
                            value={selectedFrame.offsetX}
                            onChange={(e) =>
                              updateDraft((p) => ({
                                ...p,
                                sequences: {
                                  ...p.sequences,
                                  [activeDirectionId]: updateFrameInSequence(
                                    p.sequences[activeDirectionId],
                                    selectedFrame.frameId,
                                    { offsetX: Number.parseFloat(e.target.value) || 0 },
                                  ),
                                },
                              }))
                            }
                            className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-slate-400">Offset Y</span>
                          <input
                            type="number"
                            value={selectedFrame.offsetY}
                            onChange={(e) =>
                              updateDraft((p) => ({
                                ...p,
                                sequences: {
                                  ...p.sequences,
                                  [activeDirectionId]: updateFrameInSequence(
                                    p.sequences[activeDirectionId],
                                    selectedFrame.frameId,
                                    { offsetY: Number.parseFloat(e.target.value) || 0 },
                                  ),
                                },
                              }))
                            }
                            className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
                          />
                        </label>
                        <label className="flex items-center gap-1.5 pt-5 text-slate-300">
                          <input
                            type="checkbox"
                            checked={selectedFrame.flipX}
                            onChange={(e) =>
                              updateDraft((p) => ({
                                ...p,
                                sequences: {
                                  ...p.sequences,
                                  [activeDirectionId]: updateFrameInSequence(
                                    p.sequences[activeDirectionId],
                                    selectedFrame.frameId,
                                    { flipX: e.target.checked },
                                  ),
                                },
                              }))
                            }
                          />
                          <span>Flip X</span>
                        </label>
                        <label className="flex items-center gap-1.5 pt-5 text-slate-300">
                          <input
                            type="checkbox"
                            checked={selectedFrame.flipY}
                            onChange={(e) =>
                              updateDraft((p) => ({
                                ...p,
                                sequences: {
                                  ...p.sequences,
                                  [activeDirectionId]: updateFrameInSequence(
                                    p.sequences[activeDirectionId],
                                    selectedFrame.frameId,
                                    { flipY: e.target.checked },
                                  ),
                                },
                              }))
                            }
                          />
                          <span>Flip Y</span>
                        </label>
                      </div>
                    </div>
                  )}
                </section>
              )}

              {/* Direction Scheme & Custom Direction Configuration */}
              <section className="rounded-xl border border-slate-800 bg-[#111723] p-4 space-y-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
                  <div className="flex items-center gap-2">
                    <Compass className="h-4 w-4 text-indigo-400" />
                    <h3 className="text-sm font-semibold text-white">
                      Direction Scheme & Coverage
                    </h3>
                  </div>
                  <select
                    aria-label="Change animation direction scheme"
                    value={draft.directionScheme.schemeKind}
                    onChange={(e) =>
                      applySchemeChange(
                        createPresetDirectionScheme(e.target.value as DirectionScheme),
                      )
                    }
                    className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
                  >
                    <option value="2_dir">2-Direction (E, W)</option>
                    <option value="4_dir">4-Direction (S, W, N, E)</option>
                    <option value="8_dir">8-Direction (S..SE)</option>
                    <option value="none">Single / Directionless (NONE)</option>
                    <option value="custom">Custom Direction Set</option>
                  </select>
                </div>

                <div className="space-y-1.5">
                  {orderedSlots.map((slot, idx) => {
                    const seq = draft.sequences[slot.directionId];
                    const count = seq?.frames.length ?? 0;
                    return (
                      <div
                        key={slot.directionId}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#0d121c] px-3 py-2"
                      >
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => {
                              setActiveDirectionId(slot.directionId);
                              setSelectedFrameIndex(0);
                            }}
                            className="font-mono font-semibold text-white hover:text-indigo-300"
                          >
                            {slot.directionId}
                          </button>
                          <span className="text-slate-300">{slot.label}</span>
                          <span className="font-mono text-[11px] text-slate-400">
                            {count} frame(s) ·{' '}
                            {seq
                              ? `${computeSequenceTotalDurationMs(seq, draft.playbackConfig)}ms`
                              : '0ms'}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            aria-label={`Move direction ${slot.directionId} up`}
                            disabled={idx === 0}
                            onClick={() => {
                              const swapped = [...orderedSlots];
                              const tmp = swapped[idx - 1];
                              swapped[idx - 1] = swapped[idx];
                              swapped[idx] = tmp;
                              applySchemeChange({
                                ...draft.directionScheme,
                                directions: swapped.map((s, i) => ({ ...s, sortOrder: i })),
                              });
                            }}
                            className="p-1 text-slate-400 hover:text-white disabled:opacity-35"
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Move direction ${slot.directionId} down`}
                            disabled={idx === orderedSlots.length - 1}
                            onClick={() => {
                              const swapped = [...orderedSlots];
                              const tmp = swapped[idx + 1];
                              swapped[idx + 1] = swapped[idx];
                              swapped[idx] = tmp;
                              applySchemeChange({
                                ...draft.directionScheme,
                                directions: swapped.map((s, i) => ({ ...s, sortOrder: i })),
                              });
                            }}
                            className="p-1 text-slate-400 hover:text-white disabled:opacity-35"
                          >
                            <ArrowDown className="h-3.5 w-3.5" />
                          </button>
                          {orderedSlots.length > 1 && (
                            <button
                              type="button"
                              aria-label={`Remove direction ${slot.directionId}`}
                              onClick={() => {
                                const filtered = orderedSlots
                                  .filter((s) => s.directionId !== slot.directionId)
                                  .map((s, i) => ({
                                    ...s,
                                    sortOrder: i,
                                    oppositeDirectionId:
                                      s.oppositeDirectionId === slot.directionId
                                        ? null
                                        : s.oppositeDirectionId,
                                  }));
                                applySchemeChange({
                                  ...draft.directionScheme,
                                  schemeKind: 'custom',
                                  directions: filtered,
                                });
                              }}
                              className="p-1 text-slate-400 hover:text-rose-300"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Add custom direction slot */}
                <div className="grid grid-cols-1 sm:grid-cols-[140px_1fr_auto] gap-2 items-center pt-1">
                  <input
                    type="text"
                    value={customDirId}
                    onChange={(e) => setCustomDirId(e.target.value)}
                    placeholder="Custom ID (e.g. DIAG)"
                    className="rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
                  />
                  <input
                    type="text"
                    value={customDirLabel}
                    onChange={(e) => setCustomDirLabel(e.target.value)}
                    placeholder="Direction label"
                    className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-white"
                  />
                  <button
                    type="button"
                    disabled={!normalizeDirectionId(customDirId)}
                    onClick={() => {
                      const normId = normalizeDirectionId(customDirId);
                      if (!normId) return;
                      if (orderedSlots.some((s) => s.directionId === normId)) {
                        setError(`Duplicate direction ID "${normId}" is not permitted.`);
                        return;
                      }
                      const slot: DirectionalSlotDefinition = {
                        directionId: normId,
                        label: customDirLabel.trim() || normId,
                        sortOrder: orderedSlots.length,
                        oppositeDirectionId: null,
                        defaultMirrorEligible: false,
                        angleDeg: null,
                      };
                      applySchemeChange({
                        ...draft.directionScheme,
                        schemeKind: 'custom',
                        directions: [...orderedSlots, slot],
                      });
                      setCustomDirId('');
                      setCustomDirLabel('');
                    }}
                    className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-200 hover:bg-slate-800 disabled:opacity-45"
                  >
                    <Plus className="h-3 w-3" />
                    <span>Add Direction</span>
                  </button>
                </div>
              </section>

              {/* Immutable Revision History & Provenance */}
              <section className="rounded-xl border border-slate-800 bg-[#111723] p-4 space-y-2.5 text-xs">
                <h3 className="text-sm font-semibold text-white">
                  Immutable Animation Revisions & Provenance ({activeAnimationRecord.revisions.length})
                </h3>
                <div className="space-y-1.5 max-h-56 overflow-y-auto">
                  {[...activeAnimationRecord.revisions].reverse().map((rev) => {
                    const isLoaded = rev.revisionId === draft.loadedRevisionId;
                    return (
                      <div
                        key={rev.revisionId}
                        className={`rounded border px-3 py-2 text-[11px] flex flex-wrap items-center justify-between gap-2 ${
                          isLoaded
                            ? 'border-indigo-500/60 bg-indigo-950/25 text-white'
                            : 'border-slate-800 bg-[#0d121c] text-slate-300'
                        }`}
                      >
                        <span>
                          <strong className="font-mono">rev {rev.revisionNumber}</strong> ·{' '}
                          {rev.operation} · {rev.summary}
                        </span>
                        <div className="flex items-center gap-3 font-mono text-slate-400">
                          <span>{rev.referencedSources.length} ref(s)</span>
                          <span>{rev.recordedAt.slice(0, 19)}Z</span>
                          {!isLoaded && (
                            <button
                              type="button"
                              onClick={() => handleLoadHistoricalRevision(rev.revisionId)}
                              className="text-indigo-300 hover:text-indigo-200 underline"
                            >
                              Load rev {rev.revisionNumber}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            </div>
          ) : (
            <div className="rounded-xl border border-slate-800 bg-[#111723] p-10 text-center space-y-4">
              <div className="space-y-1.5 max-w-md mx-auto">
                <h2 className="text-base font-semibold text-white">
                  Create Your First Animation Asset
                </h2>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Sequence immutable Library artwork or M4 Stage 1 directional sprites into
                  per-direction timelines with custom frame timings, FPS, and playback preview.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateForm(true)}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500"
              >
                New Animation
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
