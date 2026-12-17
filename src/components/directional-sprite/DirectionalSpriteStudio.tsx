import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Compass,
  FolderPlus,
  Plus,
  Save,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type { ArtworkCatalogItem } from '../../artwork-studio/index.ts';
import type { DirectionScheme } from '../../contracts/common.ts';
import {
  type DirectionCoverageReport,
  type DirectionSchemeConfig,
  type DirectionalAnchor,
  type DirectionalAnchorKind,
  type DirectionalArtworkRef,
  type DirectionalSlotDefinition,
  type DirectionalSpriteEntry,
  type DirectionalSpriteSet,
  type DirectionalSubjectKind,
  type MirroringPolicyMode,
  createPresetDirectionScheme,
  evaluateDirectionCoverage,
  evaluateMirroringEligibility,
  normalizeDirectionId,
  sortSchemeDirections,
} from '../../directional-sprite/index.ts';
import { type PixelBuffer, decodePngBlobToPixelBuffer } from '../../pixel-editor/index.ts';
import type { CatalogResponsePayload } from '../artwork-studio/types.ts';
import { DirectionalPreviewCanvas } from './DirectionalPreviewCanvas.tsx';

interface ApiErrorPayload {
  ok: false;
  error?: { code?: string; message?: string };
}

interface DirectionalValidationResponse {
  valid: boolean;
  schemeValidation: {
    valid: boolean;
    duplicateDirectionIds: string[];
    errors: string[];
  };
  coverage: DirectionCoverageReport;
  mirroring: {
    valid: boolean;
    issues: Array<{ code: string; directionId: string; message: string }>;
  };
  missingAssetRefs: Array<{
    directionId: string;
    assetId: string;
    versionId: string;
    reason: string;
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

export interface DirectionalSpriteStudioProps {
  libraryRefreshSignal?: number;
}

export function DirectionalSpriteStudio({
  libraryRefreshSignal = 0,
}: DirectionalSpriteStudioProps) {
  const [spriteSets, setSpriteSets] = useState<DirectionalSpriteSet[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [draft, setDraft] = useState<DirectionalSpriteSet | null>(null);
  const [dirty, setDirty] = useState(false);
  const [validation, setValidation] = useState<DirectionalValidationResponse | null>(null);
  const [activeDirectionId, setActiveDirectionId] = useState<string>('S');

  const [catalogItems, setCatalogItems] = useState<ArtworkCatalogItem[]>([]);
  const [buffersBySha, setBuffersBySha] = useState<Record<string, PixelBuffer>>({});

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // New Sprite Set form state
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newSubjectKind, setNewSubjectKind] = useState<DirectionalSubjectKind>('character');
  const [newSchemeKind, setNewSchemeKind] = useState<DirectionScheme>('4_dir');
  const [newInitialAssetId, setNewInitialAssetId] = useState('');

  // Custom direction slot addition
  const [customDirId, setCustomDirId] = useState('');
  const [customDirLabel, setCustomDirLabel] = useState('');
  const [customDirOpposite, setCustomDirOpposite] = useState('');

  // Assign artwork form state
  const [assignAssetId, setAssignAssetId] = useState('');
  const [assignRegionEnabled, setAssignRegionEnabled] = useState(false);
  const [assignRx, setAssignRx] = useState('0');
  const [assignRy, setAssignRy] = useState('0');
  const [assignRw, setAssignRw] = useState('32');
  const [assignRh, setAssignRh] = useState('32');

  // Anchor addition state
  const [anchorName, setAnchorName] = useState('');
  const [anchorKind, setAnchorKind] = useState<DirectionalAnchorKind>('hand');
  const [anchorX, setAnchorX] = useState('0');
  const [anchorY, setAnchorY] = useState('0');

  // Mirroring & exception inputs
  const [mirrorSourceInput, setMirrorSourceInput] = useState('');
  const [mirrorAxisInput, setMirrorAxisInput] = useState<'horizontal' | 'vertical'>('horizontal');
  const [mirrorReasonInput, setMirrorReasonInput] = useState('');
  const [exDirInput, setExDirInput] = useState('S');
  const [exRuleInput, setExRuleInput] = useState<'force_prohibit' | 'force_permit'>('force_prohibit');
  const [exReasonInput, setExReasonInput] = useState('');

  // Save revision note
  const [revisionNote, setRevisionNote] = useState('');

  const loadWorkspace = useCallback(async (preferId?: string | null) => {
    setLoading(true);
    setError(null);
    try {
      const [setsRes, catRes] = await Promise.all([
        fetch('/api/directional-sprites'),
        fetch('/api/library/artwork/catalog'),
      ]);
      const setsPayload = await readJsonSafely<{ ok: true; spriteSets: DirectionalSpriteSet[] }>(
        setsRes,
      );
      const catPayload = await readJsonSafely<CatalogResponsePayload>(catRes);

      if (!setsRes.ok || !setsPayload.ok) {
        setError(
          !setsPayload.ok && setsPayload.error?.message
            ? setsPayload.error.message
            : 'Unable to load directional sprite sets.',
        );
      } else {
        setSpriteSets(setsPayload.spriteSets);
        const chosenId =
          (preferId && setsPayload.spriteSets.some((s) => s.spriteSetId === preferId)
            ? preferId
            : null) ??
          (activeId && setsPayload.spriteSets.some((s) => s.spriteSetId === activeId)
            ? activeId
            : null) ??
          setsPayload.spriteSets[0]?.spriteSetId ??
          null;
        setActiveId(chosenId);
        const found = setsPayload.spriteSets.find((s) => s.spriteSetId === chosenId) ?? null;
        setDraft(found);
        setDirty(false);
        if (found) {
          const ordered = sortSchemeDirections(found.directionScheme.directions);
          setActiveDirectionId((prev) =>
            ordered.some((d) => d.directionId === prev)
              ? prev
              : ordered[0]?.directionId ?? 'NONE',
          );
        }
      }

      if (catRes.ok && catPayload.ok) {
        setCatalogItems(catPayload.items);
        if (catPayload.items[0]?.asset.assetId) {
          setAssignAssetId((prev) => prev || catPayload.items[0].asset.assetId);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error loading Directional Sprite Studio.');
    } finally {
      setLoading(false);
    }
  }, [activeId]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace, libraryRefreshSignal]);

  // Decode referenced PNG blobs into buffersBySha for Canvas 2D preview
  useEffect(() => {
    if (!draft) return;
    const neededShas = Array.from(
      new Set(
        Object.values(draft.directions)
          .map((e) => e.artworkRef?.sourceBlobSha256)
          .filter((sha): sha is string => Boolean(sha) && !buffersBySha[sha!]),
      ),
    );
    if (neededShas.length === 0) return;

    let cancelled = false;
    (async () => {
      const loaded: Record<string, PixelBuffer> = {};
      for (const sha of neededShas) {
        try {
          const res = await fetch(`/api/library/blobs/${encodeURIComponent(sha)}`);
          if (!res.ok) continue;
          const blob = await res.blob();
          loaded[sha] = await decodePngBlobToPixelBuffer(blob);
        } catch {
          // Preview skips broken blobs; validation panel surfaces errors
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
        ? evaluateDirectionCoverage(draft.directionScheme, draft.directions)
        : null,
    [draft],
  );

  const activeEntry: DirectionalSpriteEntry | null = useMemo(() => {
    if (!draft) return null;
    return draft.directions[activeDirectionId] ?? null;
  }, [draft, activeDirectionId]);

  const activeMirrorDecision = useMemo(() => {
    if (!draft || !activeDirectionId) return null;
    return evaluateMirroringEligibility(draft, activeDirectionId);
  }, [draft, activeDirectionId]);

  useEffect(() => {
    if (!activeEntry) return;
    if (activeEntry.mirrorConfig.sourceDirectionId) {
      setMirrorSourceInput(activeEntry.mirrorConfig.sourceDirectionId);
      setMirrorAxisInput(activeEntry.mirrorConfig.axis);
      setMirrorReasonInput(activeEntry.mirrorConfig.reason);
    } else if (activeMirrorDecision?.preferredSourceDirectionId) {
      setMirrorSourceInput(activeMirrorDecision.preferredSourceDirectionId);
      setMirrorAxisInput(activeMirrorDecision.preferredAxis);
      setMirrorReasonInput('');
    }
  }, [activeDirectionId, activeEntry?.mirrorConfig.sourceDirectionId]);

  useEffect(() => {
    if (orderedSlots.length === 0) return;
    if (!orderedSlots.some((s) => s.directionId === exDirInput)) {
      setExDirInput(orderedSlots[0].directionId);
    }
  }, [orderedSlots, exDirInput]);

  const updateDraft = (updater: (prev: DirectionalSpriteSet) => DirectionalSpriteSet) => {
    setDraft((prev) => (prev ? updater(prev) : prev));
    setDirty(true);
    setNotice(null);
  };

  const handleSelectSet = (spriteSetId: string) => {
    const found = spriteSets.find((s) => s.spriteSetId === spriteSetId) ?? null;
    setActiveId(spriteSetId);
    setDraft(found);
    setDirty(false);
    setValidation(null);
    setError(null);
    setNotice(null);
    if (found) {
      const ordered = sortSchemeDirections(found.directionScheme.directions);
      setActiveDirectionId(ordered[0]?.directionId ?? 'NONE');
    }
  };

  const handleCreateSet = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/directional-sprites', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: newTitle.trim(),
          subjectKind: newSubjectKind,
          schemeKind: newSchemeKind,
          initialSourceAssetId: newInitialAssetId || undefined,
        }),
      });
      const payload = await readJsonSafely<{
        ok: true;
        spriteSet: DirectionalSpriteSet;
        validation: DirectionalValidationResponse;
      }>(res);
      if (!res.ok || !payload.ok) {
        setError(
          !payload.ok && payload.error?.message
            ? payload.error.message
            : 'Unable to create directional sprite set.',
        );
        return;
      }
      setSpriteSets((prev) => [payload.spriteSet, ...prev]);
      setActiveId(payload.spriteSet.spriteSetId);
      setDraft(payload.spriteSet);
      setDirty(false);
      setValidation(payload.validation);
      const ordered = sortSchemeDirections(payload.spriteSet.directionScheme.directions);
      setActiveDirectionId(ordered[0]?.directionId ?? 'NONE');
      setShowCreateForm(false);
      setNewTitle('');
      setNotice(`Created directional sprite set "${payload.spriteSet.title}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error creating sprite set.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveRevision = async (
    overrideDraft?: DirectionalSpriteSet,
    operation: 'update' | 'assign_artwork' | 'configure_mirror' | 'update_alignment' = 'update',
    summaryOverride?: string,
  ) => {
    const target = overrideDraft ?? draft;
    if (!target) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/directional-sprites/${encodeURIComponent(target.spriteSetId)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: target.title,
            subjectKind: target.subjectKind,
            logicalCategory: target.logicalCategory,
            directionScheme: target.directionScheme,
            coordinateSystem: target.coordinateSystem,
            pivot: target.pivot,
            baseline: target.baseline,
            anchors: target.anchors,
            mirroringPolicy: target.mirroringPolicy,
            directions: target.directions,
            notes: target.notes,
            operation,
            revisionSummary: summaryOverride || revisionNote.trim() || undefined,
          }),
        },
      );
      const payload = await readJsonSafely<{
        ok: true;
        spriteSet: DirectionalSpriteSet;
        validation: DirectionalValidationResponse;
      }>(res);
      if (!res.ok || !payload.ok) {
        setError(
          !payload.ok && payload.error?.message
            ? payload.error.message
            : 'Unable to save directional sprite set revision.',
        );
        return;
      }
      setSpriteSets((prev) =>
        prev.map((s) => (s.spriteSetId === payload.spriteSet.spriteSetId ? payload.spriteSet : s)),
      );
      setDraft(payload.spriteSet);
      setDirty(false);
      setValidation(payload.validation);
      setRevisionNote('');
      setNotice(
        `Saved revision ${payload.spriteSet.currentRevision} of "${payload.spriteSet.title}".`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error saving directional sprite set.');
    } finally {
      setBusy(false);
    }
  };

  const handleValidateSet = async () => {
    if (!draft) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/directional-sprites/${encodeURIComponent(draft.spriteSetId)}/validate`,
        { method: 'POST' },
      );
      const payload = await readJsonSafely<{
        ok: true;
        spriteSet: DirectionalSpriteSet;
        validation: DirectionalValidationResponse;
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
          ? 'Directional sprite set validation passed.'
          : 'Directional sprite set validation reported issues.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error running validation.');
    } finally {
      setBusy(false);
    }
  };

  const handleAssignArtworkToDirection = async () => {
    if (!draft || !assignAssetId) return;
    setBusy(true);
    setError(null);
    try {
      const sourceRegion = assignRegionEnabled
        ? {
            x: Math.max(0, Number.parseInt(assignRx, 10) || 0),
            y: Math.max(0, Number.parseInt(assignRy, 10) || 0),
            width: Math.max(1, Number.parseInt(assignRw, 10) || 1),
            height: Math.max(1, Number.parseInt(assignRh, 10) || 1),
          }
        : null;

      const res = await fetch('/api/directional-sprites/resolve-artwork-ref', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assetId: assignAssetId,
          sourceRegion,
        }),
      });
      const payload = await readJsonSafely<{ ok: true; artworkRef: DirectionalArtworkRef }>(res);
      if (!res.ok || !payload.ok) {
        setError(
          !payload.ok && payload.error?.message
            ? payload.error.message
            : 'Unable to resolve Library artwork reference.',
        );
        return;
      }

      const nextDraft: DirectionalSpriteSet = {
        ...draft,
        directions: {
          ...draft.directions,
          [activeDirectionId]: {
            ...(draft.directions[activeDirectionId] ?? {
              directionId: activeDirectionId,
              orderIndex: 0,
              visible: true,
              available: true,
              artworkRef: null,
              transform: {
                offsetX: 0,
                offsetY: 0,
                scaleX: 1,
                scaleY: 1,
                rotationDeg: 0,
                flipX: false,
                flipY: false,
              },
              alignmentOverride: null,
              mirrorConfig: {
                isMirrored: false,
                sourceDirectionId: null,
                axis: 'horizontal',
                reason: '',
              },
              notes: '',
            }),
            artworkRef: payload.artworkRef,
            mirrorConfig: {
              isMirrored: false,
              sourceDirectionId: null,
              axis: 'horizontal',
              reason: '',
            },
          },
        },
      };
      setDraft(nextDraft);
      setDirty(true);
      setNotice(`Assigned "${payload.artworkRef.assetSlug ?? payload.artworkRef.assetId}" to ${activeDirectionId}. Save revision to persist.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error resolving artwork reference.');
    } finally {
      setBusy(false);
    }
  };

  const applySchemeChange = (nextScheme: DirectionSchemeConfig) => {
    if (!draft) return;
    const sorted = sortSchemeDirections(nextScheme.directions);
    const nextDirs: Record<string, DirectionalSpriteEntry> = {};
    sorted.forEach((slot, idx) => {
      const existing = draft.directions[slot.directionId];
      nextDirs[slot.directionId] = existing
        ? { ...existing, orderIndex: idx }
        : {
            directionId: slot.directionId,
            orderIndex: idx,
            visible: true,
            available: true,
            artworkRef: null,
            transform: {
              offsetX: 0,
              offsetY: 0,
              scaleX: 1,
              scaleY: 1,
              rotationDeg: 0,
              flipX: false,
              flipY: false,
            },
            alignmentOverride: null,
            mirrorConfig: {
              isMirrored: false,
              sourceDirectionId: null,
              axis: 'horizontal',
              reason: '',
            },
            notes: '',
          };
    });
    updateDraft((prev) => ({
      ...prev,
      directionScheme: { ...nextScheme, directions: sorted },
      directions: nextDirs,
    }));
    if (!sorted.some((d) => d.directionId === activeDirectionId)) {
      setActiveDirectionId(sorted[0]?.directionId ?? 'NONE');
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800 pb-5">
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-slate-400">
            Universal RPG Asset Library · M4 Stage 1 Directional Sprite Foundation
          </p>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-white text-balance">
            Directional Sprite Studio
          </h1>
          <p className="text-sm text-slate-300 max-w-2xl">
            Configure 2-, 4-, 8-, or custom-direction sprite sets, map immutable Library artwork,
            define explicit pivot, ground-baseline, and anchor coordinates, and enforce explicit mirroring rules.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowCreateForm((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-500 whitespace-nowrap"
        >
          <FolderPlus className="h-3.5 w-3.5" />
          <span>New Directional Sprite Set</span>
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

      {/* Create Form */}
      {showCreateForm && (
        <form
          onSubmit={(e) => void handleCreateSet(e)}
          className="rounded-xl border border-slate-800 bg-[#111723] p-5 space-y-4 text-xs"
        >
          <div className="flex items-center justify-between border-b border-slate-800 pb-3">
            <h2 className="text-sm font-semibold text-white">Create Directional Sprite Set</h2>
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              className="text-slate-400 hover:text-white"
            >
              Close
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <label className="space-y-1">
              <span className="text-slate-400">Title</span>
              <input
                type="text"
                required
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="e.g. Town Guard Walk Base"
                className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-400">Subject Kind</span>
              <select
                aria-label="New sprite subject kind"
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
              <span className="text-slate-400">Direction Scheme</span>
              <select
                aria-label="New sprite direction scheme"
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
              <span className="text-slate-400">Initial Source Artwork (Optional)</span>
              <select
                aria-label="Initial source Library asset"
                value={newInitialAssetId}
                onChange={(e) => setNewInitialAssetId(e.target.value)}
                className="w-full rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
              >
                <option value="">None (assign manually)</option>
                {catalogItems.map((item) => (
                  <option key={item.asset.assetId} value={item.asset.assetId}>
                    {item.metadata.displayName} ({item.asset.slug})
                  </option>
                ))}
              </select>
            </label>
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
              Create Sprite Set
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="rounded-xl border border-slate-800 bg-[#111723] p-8 text-xs text-slate-400">
          Loading Directional Sprite Studio...
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[300px_minmax(0,1fr)] gap-6 items-start">
          {/* Left Rail: Sprite Set Selector */}
          <aside className="rounded-xl border border-slate-800 bg-[#111723] p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
              <h2 className="font-semibold text-white">Directional Sprite Sets</h2>
              <span className="font-mono text-slate-400">{spriteSets.length}</span>
            </div>
            {spriteSets.length === 0 ? (
              <p className="text-slate-400 py-2">
                No directional sprite sets yet. Create one to begin mapping Library artwork to directions.
              </p>
            ) : (
              <div className="space-y-1.5">
                {spriteSets.map((set) => {
                  const cov = evaluateDirectionCoverage(set.directionScheme, set.directions);
                  const selected = set.spriteSetId === draft?.spriteSetId;
                  return (
                    <button
                      key={set.spriteSetId}
                      type="button"
                      onClick={() => handleSelectSet(set.spriteSetId)}
                      className={`w-full text-left rounded-lg border px-3 py-2.5 transition-colors ${
                        selected
                          ? 'border-indigo-500 bg-indigo-950/35 text-white'
                          : 'border-slate-800 bg-[#0d121c] text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="font-medium truncate">{set.title}</div>
                      <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                        {set.directionScheme.schemeKind} · rev {set.currentRevision} ·{' '}
                        {cov.assignedCount}/{cov.totalDeclared} mapped
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </aside>

          {/* Main Workspace */}
          {draft ? (
            <div className="min-w-0 space-y-6">
              {/* Top Save & Coverage Strip */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-[#111723] p-4 text-xs">
                <div>
                  <h2 className="text-sm font-semibold text-white">
                    {draft.title}{' '}
                    <span className="font-mono text-slate-400 font-normal">
                      (rev {draft.currentRevision}{dirty ? ' · unsaved edits' : ''})
                    </span>
                  </h2>
                  {liveCoverage && (
                    <p className="text-[11px] font-mono text-slate-400 mt-0.5">
                      Scheme: {draft.directionScheme.schemeKind} · Mapped:{' '}
                      {liveCoverage.assignedCount}/{liveCoverage.totalDeclared} · Explicit:{' '}
                      {liveCoverage.explicitArtworkCount} · Mirrored: {liveCoverage.mirroredCount} ·
                      Missing:{' '}
                      {liveCoverage.missingDirections.length > 0
                        ? liveCoverage.missingDirections.join(', ')
                        : 'None'}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={revisionNote}
                    onChange={(e) => setRevisionNote(e.target.value)}
                    placeholder="Optional revision note"
                    className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white w-48"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleValidateSet()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>Validate</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSaveRevision()}
                    className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3.5 py-1.5 font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>Save Sprite Set Revision</span>
                  </button>
                </div>
              </div>

              {validation && !validation.valid && (
                <div
                  role="alert"
                  className="rounded-xl border border-amber-500/40 bg-amber-950/25 p-3 text-xs text-amber-200 space-y-1"
                >
                  <div className="font-semibold">Validation Findings</div>
                  {validation.schemeValidation.errors.map((err, i) => (
                    <div key={`sch-${i}`}>• {err}</div>
                  ))}
                  {validation.mirroring.issues.map((iss, i) => (
                    <div key={`mir-${i}`}>• {iss.code}: {iss.message}</div>
                  ))}
                  {validation.missingAssetRefs.map((ref, i) => (
                    <div key={`ref-${i}`}>• {ref.directionId}: {ref.reason}</div>
                  ))}
                </div>
              )}

              {/* Canvas 2D Preview Adapter */}
              <DirectionalPreviewCanvas
                spriteSet={draft}
                activeDirectionId={activeDirectionId}
                buffersBySha={buffersBySha}
                onSelectDirection={setActiveDirectionId}
              />

              {/* Direction Scheme & Ordering */}
              <section className="rounded-xl border border-slate-800 bg-[#111723] p-4 space-y-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
                  <div className="flex items-center gap-2">
                    <Compass className="h-4 w-4 text-indigo-400" />
                    <h3 className="text-sm font-semibold text-white">
                      Direction Scheme & Ordering
                    </h3>
                  </div>
                  <select
                    aria-label="Change active direction scheme"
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

                {/* Ordered slots table */}
                <div className="space-y-1.5">
                  {orderedSlots.map((slot, idx) => {
                    const entry = draft.directions[slot.directionId];
                    const selected = slot.directionId === activeDirectionId;
                    return (
                      <div
                        key={slot.directionId}
                        className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 ${
                          selected
                            ? 'border-indigo-500/70 bg-indigo-950/25'
                            : 'border-slate-800 bg-[#0d121c]'
                        }`}
                      >
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => setActiveDirectionId(slot.directionId)}
                            className="font-mono font-semibold text-white hover:text-indigo-300"
                          >
                            {slot.directionId}
                          </button>
                          <span className="text-slate-300">{slot.label}</span>
                          <span className="font-mono text-[11px] text-slate-400">
                            {entry?.mirrorConfig.isMirrored
                              ? `Mirrored from ${entry.mirrorConfig.sourceDirectionId}`
                              : entry?.artworkRef
                                ? `${entry.artworkRef.assetSlug ?? entry.artworkRef.assetId} (${entry.artworkRef.naturalDimensions.width}×${entry.artworkRef.naturalDimensions.height})`
                                : 'Missing artwork'}
                          </span>
                        </div>

                        <div className="flex items-center gap-2">
                          <label className="inline-flex items-center gap-1 text-[11px] text-slate-300">
                            <input
                              type="checkbox"
                              checked={entry?.visible ?? true}
                              onChange={(e) =>
                                updateDraft((prev) => ({
                                  ...prev,
                                  directions: {
                                    ...prev.directions,
                                    [slot.directionId]: {
                                      ...prev.directions[slot.directionId],
                                      visible: e.target.checked,
                                    },
                                  },
                                }))
                              }
                            />
                            <span>Visible</span>
                          </label>
                          <label className="inline-flex items-center gap-1 text-[11px] text-slate-300">
                            <input
                              type="checkbox"
                              checked={entry?.available ?? true}
                              onChange={(e) =>
                                updateDraft((prev) => ({
                                  ...prev,
                                  directions: {
                                    ...prev.directions,
                                    [slot.directionId]: {
                                      ...prev.directions[slot.directionId],
                                      available: e.target.checked,
                                    },
                                  },
                                }))
                              }
                            />
                            <span>Available</span>
                          </label>
                          <button
                            type="button"
                            aria-label={`Move ${slot.directionId} up`}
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
                            aria-label={`Move ${slot.directionId} down`}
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
                              aria-label={`Remove ${slot.directionId}`}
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
                <div className="grid grid-cols-1 sm:grid-cols-[120px_1fr_130px_auto] gap-2 items-center pt-1">
                  <input
                    type="text"
                    value={customDirId}
                    onChange={(e) => setCustomDirId(e.target.value)}
                    placeholder="Dir ID (e.g. NE_ALT)"
                    className="rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
                  />
                  <input
                    type="text"
                    value={customDirLabel}
                    onChange={(e) => setCustomDirLabel(e.target.value)}
                    placeholder="Direction label"
                    className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-white"
                  />
                  <input
                    type="text"
                    value={customDirOpposite}
                    onChange={(e) => setCustomDirOpposite(e.target.value)}
                    placeholder="Opposite ID (opt)"
                    className="rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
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
                      const opp = normalizeDirectionId(customDirOpposite);
                      const validOpp =
                        opp && opp !== normId && orderedSlots.some((s) => s.directionId === opp)
                          ? opp
                          : null;
                      const newSlot: DirectionalSlotDefinition = {
                        directionId: normId,
                        label: customDirLabel.trim() || normId,
                        sortOrder: orderedSlots.length,
                        oppositeDirectionId: validOpp,
                        defaultMirrorEligible: Boolean(validOpp),
                        angleDeg: null,
                      };
                      applySchemeChange({
                        ...draft.directionScheme,
                        schemeKind: 'custom',
                        directions: [...orderedSlots, newSlot],
                      });
                      setCustomDirId('');
                      setCustomDirLabel('');
                      setCustomDirOpposite('');
                    }}
                    className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-200 hover:bg-slate-800 disabled:opacity-45"
                  >
                    <Plus className="h-3 w-3" />
                    <span>Add Direction</span>
                  </button>
                </div>
              </section>

              {/* Active Direction Frame Assignment & Transforms */}
              {activeEntry && (
                <section className="rounded-xl border border-slate-800 bg-[#111723] p-4 space-y-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                    <h3 className="text-sm font-semibold text-white">
                      Direction Frame: {activeDirectionId}
                    </h3>
                    <span className="font-mono text-[11px] text-slate-400">
                      {activeEntry.artworkRef
                        ? `Asset ${activeEntry.artworkRef.assetId} · Version ${activeEntry.artworkRef.versionId}`
                        : 'No Library artwork referenced'}
                    </span>
                  </div>

                  {/* Assign Library Asset */}
                  <div className="rounded-lg border border-slate-800 bg-[#0d121c] p-3 space-y-2.5">
                    <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-2 items-center">
                      <select
                        aria-label="Library artwork to assign"
                        value={assignAssetId}
                        onChange={(e) => setAssignAssetId(e.target.value)}
                        className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
                      >
                        {catalogItems.length === 0 && <option value="">No Library assets available</option>}
                        {catalogItems.map((item) => (
                          <option key={item.asset.assetId} value={item.asset.assetId}>
                            {item.metadata.displayName} ({item.asset.slug}) ·{' '}
                            {item.preferredVersion?.dimensions.width ?? '?'}×
                            {item.preferredVersion?.dimensions.height ?? '?'}
                          </option>
                        ))}
                      </select>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busy || !assignAssetId}
                          onClick={() => void handleAssignArtworkToDirection()}
                          className="rounded bg-indigo-600 px-3 py-1.5 font-medium text-white hover:bg-indigo-500 disabled:opacity-45"
                        >
                          Assign Artwork to {activeDirectionId}
                        </button>
                        {activeEntry.artworkRef && (
                          <button
                            type="button"
                            onClick={() =>
                              updateDraft((prev) => ({
                                ...prev,
                                directions: {
                                  ...prev.directions,
                                  [activeDirectionId]: {
                                    ...prev.directions[activeDirectionId],
                                    artworkRef: null,
                                  },
                                },
                              }))
                            }
                            className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-300 hover:text-rose-300"
                          >
                            Clear Ref
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300">
                        <input
                          type="checkbox"
                          checked={assignRegionEnabled}
                          onChange={(e) => setAssignRegionEnabled(e.target.checked)}
                        />
                        <span>Crop source sub-region (directional_frame)</span>
                      </label>
                      {assignRegionEnabled && (
                        <div className="flex flex-wrap items-center gap-2 font-mono">
                          <input
                            type="number"
                            value={assignRx}
                            onChange={(e) => setAssignRx(e.target.value)}
                            placeholder="X"
                            className="w-16 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-white"
                          />
                          <input
                            type="number"
                            value={assignRy}
                            onChange={(e) => setAssignRy(e.target.value)}
                            placeholder="Y"
                            className="w-16 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-white"
                          />
                          <input
                            type="number"
                            value={assignRw}
                            onChange={(e) => setAssignRw(e.target.value)}
                            placeholder="W"
                            className="w-16 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-white"
                          />
                          <input
                            type="number"
                            value={assignRh}
                            onChange={(e) => setAssignRh(e.target.value)}
                            placeholder="H"
                            className="w-16 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-white"
                          />
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Per-direction transforms & alignment override */}
                  <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5">
                    <label className="space-y-1">
                      <span className="text-slate-400">Offset X</span>
                      <input
                        type="number"
                        value={activeEntry.transform.offsetX}
                        onChange={(e) =>
                          updateDraft((prev) => ({
                            ...prev,
                            directions: {
                              ...prev.directions,
                              [activeDirectionId]: {
                                ...prev.directions[activeDirectionId],
                                transform: {
                                  ...prev.directions[activeDirectionId].transform,
                                  offsetX: Number.parseFloat(e.target.value) || 0,
                                },
                              },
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
                        value={activeEntry.transform.offsetY}
                        onChange={(e) =>
                          updateDraft((prev) => ({
                            ...prev,
                            directions: {
                              ...prev.directions,
                              [activeDirectionId]: {
                                ...prev.directions[activeDirectionId],
                                transform: {
                                  ...prev.directions[activeDirectionId].transform,
                                  offsetY: Number.parseFloat(e.target.value) || 0,
                                },
                              },
                            },
                          }))
                        }
                        className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-slate-400">Scale X</span>
                      <input
                        type="number"
                        step="0.25"
                        min="0.1"
                        value={activeEntry.transform.scaleX}
                        onChange={(e) =>
                          updateDraft((prev) => ({
                            ...prev,
                            directions: {
                              ...prev.directions,
                              [activeDirectionId]: {
                                ...prev.directions[activeDirectionId],
                                transform: {
                                  ...prev.directions[activeDirectionId].transform,
                                  scaleX: Math.max(0.1, Number.parseFloat(e.target.value) || 1),
                                },
                              },
                            },
                          }))
                        }
                        className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-slate-400">Scale Y</span>
                      <input
                        type="number"
                        step="0.25"
                        min="0.1"
                        value={activeEntry.transform.scaleY}
                        onChange={(e) =>
                          updateDraft((prev) => ({
                            ...prev,
                            directions: {
                              ...prev.directions,
                              [activeDirectionId]: {
                                ...prev.directions[activeDirectionId],
                                transform: {
                                  ...prev.directions[activeDirectionId].transform,
                                  scaleY: Math.max(0.1, Number.parseFloat(e.target.value) || 1),
                                },
                              },
                            },
                          }))
                        }
                        className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-slate-400">Align Override dX</span>
                      <input
                        type="number"
                        value={activeEntry.alignmentOverride?.dx ?? 0}
                        onChange={(e) => {
                          const dx = Number.parseFloat(e.target.value) || 0;
                          updateDraft((prev) => {
                            const cur = prev.directions[activeDirectionId].alignmentOverride;
                            return {
                              ...prev,
                              directions: {
                                ...prev.directions,
                                [activeDirectionId]: {
                                  ...prev.directions[activeDirectionId],
                                  alignmentOverride: {
                                    dx,
                                    dy: cur?.dy ?? 0,
                                    pivotX: cur?.pivotX ?? null,
                                    pivotY: cur?.pivotY ?? null,
                                    groundContactY: cur?.groundContactY ?? null,
                                    groundContactX: cur?.groundContactX ?? null,
                                    note: cur?.note ?? '',
                                  },
                                },
                              },
                            };
                          });
                        }}
                        className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-slate-400">Align Override dY</span>
                      <input
                        type="number"
                        value={activeEntry.alignmentOverride?.dy ?? 0}
                        onChange={(e) => {
                          const dy = Number.parseFloat(e.target.value) || 0;
                          updateDraft((prev) => {
                            const cur = prev.directions[activeDirectionId].alignmentOverride;
                            return {
                              ...prev,
                              directions: {
                                ...prev.directions,
                                [activeDirectionId]: {
                                  ...prev.directions[activeDirectionId],
                                  alignmentOverride: {
                                    dx: cur?.dx ?? 0,
                                    dy,
                                    pivotX: cur?.pivotX ?? null,
                                    pivotY: cur?.pivotY ?? null,
                                    groundContactY: cur?.groundContactY ?? null,
                                    groundContactX: cur?.groundContactX ?? null,
                                    note: cur?.note ?? '',
                                  },
                                },
                              },
                            };
                          });
                        }}
                        className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
                      />
                    </label>
                  </div>
                </section>
              )}

              {/* Pivot, Baseline & Named Anchors */}
              <section className="rounded-xl border border-slate-800 bg-[#111723] p-4 space-y-4 text-xs">
                <div className="border-b border-slate-800 pb-2.5">
                  <h3 className="text-sm font-semibold text-white">
                    Pivot, Ground Baseline & Named Anchors
                  </h3>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Coordinates remain explicit and nullable; missing pivots or baselines are never inferred from image dimensions.
                  </p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Pivot */}
                  <div className="rounded-lg border border-slate-800 bg-[#0d121c] p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-slate-200">Sprite Pivot (sprite_local)</span>
                      {draft.pivot ? (
                        <button
                          type="button"
                          onClick={() => updateDraft((p) => ({ ...p, pivot: null }))}
                          className="text-[11px] text-slate-400 hover:text-rose-300"
                        >
                          Clear Pivot
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => updateDraft((p) => ({ ...p, pivot: { x: 0, y: 0 } }))}
                          className="text-[11px] text-indigo-300 hover:text-indigo-200"
                        >
                          Initialize Pivot
                        </button>
                      )}
                    </div>
                    {draft.pivot ? (
                      <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-1">
                          <span className="text-slate-400">Pivot X</span>
                          <input
                            type="number"
                            aria-label="Sprite Pivot X"
                            value={draft.pivot.x}
                            onChange={(e) =>
                              updateDraft((p) => ({
                                ...p,
                                pivot: {
                                  x: Number.parseFloat(e.target.value) || 0,
                                  y: p.pivot?.y ?? 0,
                                },
                              }))
                            }
                            className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-slate-400">Pivot Y</span>
                          <input
                            type="number"
                            aria-label="Sprite Pivot Y"
                            value={draft.pivot.y}
                            onChange={(e) =>
                              updateDraft((p) => ({
                                ...p,
                                pivot: {
                                  x: p.pivot?.x ?? 0,
                                  y: Number.parseFloat(e.target.value) || 0,
                                },
                              }))
                            }
                            className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
                          />
                        </label>
                      </div>
                    ) : (
                      <p className="text-[11px] text-slate-500">Pivot unset.</p>
                    )}
                  </div>

                  {/* Ground Baseline */}
                  <div className="rounded-lg border border-slate-800 bg-[#0d121c] p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-slate-200">Ground Contact Baseline</span>
                      {draft.baseline ? (
                        <button
                          type="button"
                          onClick={() => updateDraft((p) => ({ ...p, baseline: null }))}
                          className="text-[11px] text-slate-400 hover:text-rose-300"
                        >
                          Clear Baseline
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            updateDraft((p) => ({
                              ...p,
                              baseline: { groundContactY: 0, groundContactX: null, note: '' },
                            }))
                          }
                          className="text-[11px] text-indigo-300 hover:text-indigo-200"
                        >
                          Initialize Baseline
                        </button>
                      )}
                    </div>
                    {draft.baseline ? (
                      <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-1">
                          <span className="text-slate-400">Ground Contact Y</span>
                          <input
                            type="number"
                            aria-label="Ground Contact Y"
                            value={draft.baseline.groundContactY}
                            onChange={(e) =>
                              updateDraft((p) => ({
                                ...p,
                                baseline: {
                                  ...(p.baseline ?? { groundContactX: null, note: '' }),
                                  groundContactY: Number.parseFloat(e.target.value) || 0,
                                },
                              }))
                            }
                            className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-slate-400">Ground Contact X (opt)</span>
                          <input
                            type="number"
                            aria-label="Ground Contact X"
                            value={draft.baseline.groundContactX ?? ''}
                            onChange={(e) =>
                              updateDraft((p) => ({
                                ...p,
                                baseline: {
                                  ...(p.baseline ?? { groundContactY: 0, note: '' }),
                                  groundContactX:
                                    e.target.value.trim() === ''
                                      ? null
                                      : Number.parseFloat(e.target.value) || 0,
                                },
                              }))
                            }
                            placeholder="Optional"
                            className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
                          />
                        </label>
                      </div>
                    ) : (
                      <p className="text-[11px] text-slate-500">Baseline unset.</p>
                    )}
                  </div>
                </div>

                {/* Named Anchors */}
                <div className="rounded-lg border border-slate-800 bg-[#0d121c] p-3 space-y-2.5">
                  <span className="block font-medium text-slate-200">
                    Named Anchors ({draft.anchors.length})
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-[1fr_120px_80px_80px_auto] gap-2 items-center">
                    <input
                      type="text"
                      value={anchorName}
                      onChange={(e) => setAnchorName(e.target.value)}
                      placeholder="Anchor name (e.g. weapon_grip)"
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-white"
                    />
                    <select
                      aria-label="Anchor kind"
                      value={anchorKind}
                      onChange={(e) => setAnchorKind(e.target.value as DirectionalAnchorKind)}
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
                    >
                      <option value="hand">hand</option>
                      <option value="weapon">weapon</option>
                      <option value="head">head</option>
                      <option value="torso">torso</option>
                      <option value="mount">mount</option>
                      <option value="vfx">vfx</option>
                      <option value="ground">ground</option>
                      <option value="custom">custom</option>
                    </select>
                    <input
                      type="number"
                      aria-label="Anchor X"
                      value={anchorX}
                      onChange={(e) => setAnchorX(e.target.value)}
                      placeholder="X"
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
                    />
                    <input
                      type="number"
                      aria-label="Anchor Y"
                      value={anchorY}
                      onChange={(e) => setAnchorY(e.target.value)}
                      placeholder="Y"
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
                    />
                    <button
                      type="button"
                      disabled={!anchorName.trim()}
                      onClick={() => {
                        const newAnchor: DirectionalAnchor = {
                          anchorId: `anc-${crypto.randomUUID().slice(0, 8)}`,
                          name: anchorName.trim(),
                          kind: anchorKind,
                          x: Number.parseFloat(anchorX) || 0,
                          y: Number.parseFloat(anchorY) || 0,
                          visible: true,
                          directionOverrides: {},
                        };
                        updateDraft((p) => ({ ...p, anchors: [...p.anchors, newAnchor] }));
                        setAnchorName('');
                      }}
                      className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-200 hover:bg-slate-800 disabled:opacity-45"
                    >
                      <Plus className="h-3 w-3" />
                      <span>Add Anchor</span>
                    </button>
                  </div>

                  {draft.anchors.map((anc) => (
                    <div
                      key={anc.anchorId}
                      className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-800 bg-slate-900/70 px-2.5 py-1.5 text-[11px]"
                    >
                      <span className="text-slate-200 font-mono">
                        <strong>{anc.name}</strong> ({anc.kind}) · base {anc.x},{anc.y}
                        {anc.directionOverrides[activeDirectionId]
                          ? ` · ${activeDirectionId} override ${anc.directionOverrides[activeDirectionId].x},${anc.directionOverrides[activeDirectionId].y}`
                          : ''}
                      </span>
                      <button
                        type="button"
                        aria-label={`Delete anchor ${anc.name}`}
                        onClick={() =>
                          updateDraft((p) => ({
                            ...p,
                            anchors: p.anchors.filter((a) => a.anchorId !== anc.anchorId),
                          }))
                        }
                        className="text-slate-400 hover:text-rose-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </section>

              {/* Mirroring Policy & Exceptions */}
              <section className="rounded-xl border border-slate-800 bg-[#111723] p-4 space-y-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
                  <div>
                    <h3 className="text-sm font-semibold text-white">
                      Mirroring Policy & Exceptions
                    </h3>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Missing opposite directions are never automatically mirrored. Mirroring requires explicit configuration and references immutable source artwork.
                    </p>
                  </div>
                  <select
                    aria-label="Global mirroring policy mode"
                    value={draft.mirroringPolicy.policyMode}
                    onChange={(e) =>
                      updateDraft((p) => ({
                        ...p,
                        mirroringPolicy: {
                          ...p.mirroringPolicy,
                          policyMode: e.target.value as MirroringPolicyMode,
                        },
                      }))
                    }
                    className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
                  >
                    <option value="per_direction_override">per_direction_override</option>
                    <option value="permitted">permitted</option>
                    <option value="prohibited">prohibited</option>
                  </select>
                </div>

                {/* Configure mirror for active direction */}
                {activeEntry && (
                  <div className="rounded-lg border border-slate-800 bg-[#0d121c] p-3 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-slate-200">
                        Direction "{activeDirectionId}" Mirror Assignment
                      </span>
                      <span className="text-[11px] font-mono text-slate-400">
                        Eligibility: {activeMirrorDecision?.permitted ? 'Permitted' : 'Disallowed'} (
                        {activeMirrorDecision?.reasonCode})
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-[140px_120px_1fr_auto] gap-2 items-center">
                      <select
                        aria-label="Mirror source direction"
                        value={mirrorSourceInput}
                        onChange={(e) => setMirrorSourceInput(e.target.value)}
                        className="rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-slate-100"
                      >
                        <option value="">Source dir...</option>
                        {orderedSlots
                          .filter((s) => s.directionId !== activeDirectionId)
                          .map((s) => (
                            <option key={s.directionId} value={s.directionId}>
                              {s.directionId}
                            </option>
                          ))}
                      </select>
                      <select
                        aria-label="Mirror axis"
                        value={mirrorAxisInput}
                        onChange={(e) =>
                          setMirrorAxisInput(e.target.value as 'horizontal' | 'vertical')
                        }
                        className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
                      >
                        <option value="horizontal">horizontal</option>
                        <option value="vertical">vertical</option>
                      </select>
                      <input
                        type="text"
                        value={mirrorReasonInput}
                        onChange={(e) => setMirrorReasonInput(e.target.value)}
                        placeholder="Explicit mirror justification"
                        className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-white"
                      />
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={!mirrorSourceInput}
                          onClick={() => {
                            if (!mirrorSourceInput) return;
                            updateDraft((prev) => ({
                              ...prev,
                              directions: {
                                ...prev.directions,
                                [activeDirectionId]: {
                                  ...prev.directions[activeDirectionId],
                                  artworkRef: null,
                                  mirrorConfig: {
                                    isMirrored: true,
                                    sourceDirectionId: mirrorSourceInput,
                                    axis: mirrorAxisInput,
                                    reason:
                                      mirrorReasonInput.trim() ||
                                      `Explicit mirror of ${mirrorSourceInput}`,
                                  },
                                },
                              },
                            }));
                          }}
                          className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-200 hover:bg-slate-800 disabled:opacity-45"
                        >
                          Set Mirror
                        </button>
                        {activeEntry.mirrorConfig.isMirrored && (
                          <button
                            type="button"
                            onClick={() =>
                              updateDraft((prev) => ({
                                ...prev,
                                directions: {
                                  ...prev.directions,
                                  [activeDirectionId]: {
                                    ...prev.directions[activeDirectionId],
                                    mirrorConfig: {
                                      isMirrored: false,
                                      sourceDirectionId: null,
                                      axis: 'horizontal',
                                      reason: '',
                                    },
                                  },
                                },
                              }))
                            }
                            className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-300 hover:text-rose-300"
                          >
                            Disable Mirror
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* Mirroring Exceptions */}
                <div className="rounded-lg border border-slate-800 bg-[#0d121c] p-3 space-y-2">
                  <span className="block font-medium text-slate-200">
                    Direction-Specific Exceptions ({draft.mirroringPolicy.exceptions.length})
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-[120px_140px_1fr_auto] gap-2 items-center">
                    <select
                      aria-label="Exception direction"
                      value={exDirInput}
                      onChange={(e) => setExDirInput(e.target.value)}
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-slate-100"
                    >
                      {orderedSlots.map((s) => (
                        <option key={s.directionId} value={s.directionId}>
                          {s.directionId}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="Exception rule"
                      value={exRuleInput}
                      onChange={(e) =>
                        setExRuleInput(e.target.value as 'force_prohibit' | 'force_permit')
                      }
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
                    >
                      <option value="force_prohibit">force_prohibit</option>
                      <option value="force_permit">force_permit</option>
                    </select>
                    <input
                      type="text"
                      value={exReasonInput}
                      onChange={(e) => setExReasonInput(e.target.value)}
                      placeholder="Exception reason (e.g. Asymmetrical shield arm)"
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-white"
                    />
                    <button
                      type="button"
                      disabled={!exReasonInput.trim()}
                      onClick={() => {
                        const reason = exReasonInput.trim();
                        if (!reason) return;
                        updateDraft((p) => ({
                          ...p,
                          mirroringPolicy: {
                            ...p.mirroringPolicy,
                            exceptions: [
                              ...p.mirroringPolicy.exceptions.filter(
                                (ex) => ex.directionId !== exDirInput,
                              ),
                              {
                                exceptionId: `ex-${crypto.randomUUID().slice(0, 8)}`,
                                directionId: exDirInput,
                                rule: exRuleInput,
                                reason,
                              },
                            ],
                          },
                        }));
                        setExReasonInput('');
                      }}
                      className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-200 hover:bg-slate-800 disabled:opacity-45"
                    >
                      Add Exception
                    </button>
                  </div>

                  {draft.mirroringPolicy.exceptions.map((ex) => (
                    <div
                      key={ex.exceptionId}
                      className="flex items-center justify-between gap-2 rounded border border-slate-800 bg-slate-900/70 px-2.5 py-1.5 text-[11px]"
                    >
                      <span className="font-mono text-slate-200">
                        <strong>{ex.directionId}</strong> · {ex.rule} · {ex.reason}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          updateDraft((p) => ({
                            ...p,
                            mirroringPolicy: {
                              ...p.mirroringPolicy,
                              exceptions: p.mirroringPolicy.exceptions.filter(
                                (e) => e.exceptionId !== ex.exceptionId,
                              ),
                            },
                          }))
                        }
                        className="text-slate-400 hover:text-rose-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </section>

              {/* Revision & Provenance History */}
              <section className="rounded-xl border border-slate-800 bg-[#111723] p-4 space-y-2.5 text-xs">
                <h3 className="text-sm font-semibold text-white">
                  Provenance & Revision History ({draft.history.length})
                </h3>
                <div className="space-y-1.5 max-h-48 overflow-y-auto">
                  {[...draft.history].reverse().map((rev) => (
                    <div
                      key={rev.revision}
                      className="rounded border border-slate-800 bg-[#0d121c] px-3 py-2 text-[11px] flex flex-wrap items-center justify-between gap-2"
                    >
                      <span className="text-slate-200">
                        <strong className="font-mono">rev {rev.revision}</strong> · {rev.operation} ·{' '}
                        {rev.summary}
                      </span>
                      <span className="font-mono text-slate-400">
                        {rev.referencedAssetVersions.length} asset ref(s) · {rev.recordedAt.slice(0, 19)}Z
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          ) : (
            <div className="rounded-xl border border-slate-800 bg-[#111723] p-10 text-center space-y-4">
              <div className="space-y-1.5 max-w-md mx-auto">
                <h2 className="text-base font-semibold text-white">
                  Create Your First Directional Sprite Set
                </h2>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Group existing Library artwork into 2-, 4-, 8-, or custom-direction sprite sets with explicit pivot, baseline, anchor, and mirroring metadata.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateForm(true)}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500"
              >
                New Directional Sprite Set
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
