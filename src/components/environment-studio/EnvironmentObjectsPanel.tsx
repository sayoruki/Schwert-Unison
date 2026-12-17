import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Box, CheckCircle2, History, Plus, Save, ShieldCheck } from 'lucide-react';
import type {
  EnvironmentObjectCategory,
  EnvironmentObjectDefRecord,
  EnvironmentObjectOrientation,
  EnvironmentObjectRevision,
  EnvironmentValidationIssue,
} from '../../environment-studio/index.ts';
import type { PixelBuffer } from '../../pixel-editor/index.ts';
import type {
  RenderBand,
  SpatialCollisionShape,
} from '../../spatial/index.ts';
import type { ArtworkCatalogItem, AssetVersionDetail } from '../artwork-studio/types.ts';
import { EnvironmentPreviewCanvas } from './EnvironmentPreviewCanvas.tsx';
import { LibraryAssetVersionPicker } from './LibraryAssetVersionPicker.tsx';

export interface EnvironmentObjectsPanelProps {
  objects: EnvironmentObjectDefRecord[];
  catalogItems: ArtworkCatalogItem[];
  versionsByAssetId: Record<string, AssetVersionDetail[]>;
  buffersBySha: Record<string, PixelBuffer | undefined>;
  onEnsureVersionsLoaded: (assetId: string) => Promise<AssetVersionDetail[]>;
  onEnsureBlobsLoaded: (shas: string[]) => Promise<void>;
  onReloadList: (preferId?: string | null) => Promise<void>;
}

const OBJECT_CATEGORIES: EnvironmentObjectCategory[] = [
  'tree',
  'bush',
  'rock',
  'flower',
  'fence',
  'lamp',
  'signpost',
  'barrel',
  'custom_prop',
];

const ORIENTATIONS: EnvironmentObjectOrientation[] = [
  'none',
  'S',
  'SW',
  'W',
  'NW',
  'N',
  'NE',
  'E',
  'SE',
  'custom',
];

const RENDER_BANDS: RenderBand[] = [
  'ground_base',
  'ground_overlay',
  'y_sorted_actors',
  'overhead_canopy',
  'foreground_fx',
];

interface ObjectDraft {
  title: string;
  slug: string;
  category: EnvironmentObjectCategory;
  description: string;
  sourceAssetId: string;
  sourceVersionId: string;
  groundAnchorX: number;
  groundAnchorY: number;
  visualHeight: number;
  defaultScale: number;
  orientation: EnvironmentObjectOrientation;
  renderBand: RenderBand;
  elevationTier: number;
  elevationPx: number;
  collisionShape: SpatialCollisionShape;
  fadeOnActorOverlap: boolean;
  fadedOpacity: number;
  notes: string;
}

export function EnvironmentObjectsPanel({
  objects,
  catalogItems,
  versionsByAssetId,
  buffersBySha,
  onEnsureVersionsLoaded,
  onEnsureBlobsLoaded,
  onReloadList,
}: EnvironmentObjectsPanelProps) {
  const [selectedId, setSelectedId] = useState<string | null>(objects[0]?.objectDefId ?? null);
  const [inspectRevisionId, setInspectRevisionId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ObjectDraft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [validation, setValidation] = useState<{
    valid: boolean;
    errors: EnvironmentValidationIssue[];
    warnings: EnvironmentValidationIssue[];
  } | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [createTitle, setCreateTitle] = useState('');
  const [createSlug, setCreateSlug] = useState('');
  const [createCat, setCreateCat] = useState<EnvironmentObjectCategory>('tree');
  const [createAssetId, setCreateAssetId] = useState(catalogItems[0]?.asset.assetId ?? '');
  const [createVersionId, setCreateVersionId] = useState(
    catalogItems[0]?.preferredVersion?.versionId ?? '',
  );

  const [revisionSummary, setRevisionSummary] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const activeObj = useMemo(
    () => objects.find((o) => o.objectDefId === selectedId) ?? objects[0] ?? null,
    [objects, selectedId],
  );

  const inspectedRevision = useMemo(() => {
    if (!activeObj) return null;
    return (
      (inspectRevisionId
        ? activeObj.revisions.find((r) => r.revisionId === inspectRevisionId)
        : undefined) ??
      activeObj.revisions.find((r) => r.revisionId === activeObj.currentRevisionId) ??
      activeObj.revisions[activeObj.revisions.length - 1]
    );
  }, [activeObj, inspectRevisionId]);

  const isViewingHistorical = Boolean(
    activeObj && inspectedRevision && inspectedRevision.revisionId !== activeObj.currentRevisionId,
  );

  const syncDraft = useCallback((record: EnvironmentObjectDefRecord, rev: EnvironmentObjectRevision) => {
    setDraft({
      title: record.title,
      slug: record.slug,
      category: record.category,
      description: record.description,
      sourceAssetId: rev.sourceAsset.assetId,
      sourceVersionId: rev.sourceAsset.versionId,
      groundAnchorX: rev.groundAnchor.x,
      groundAnchorY: rev.groundAnchor.y,
      visualHeight: rev.visualHeight,
      defaultScale: rev.defaultScale,
      orientation: rev.orientation,
      renderBand: rev.renderBand,
      elevationTier: rev.elevation.elevationTier,
      elevationPx: rev.elevation.elevationPx,
      collisionShape: rev.collisionShape,
      fadeOnActorOverlap: rev.overlapBehavior.fadeOnActorOverlap,
      fadedOpacity: rev.overlapBehavior.fadedOpacity,
      notes: rev.notes,
    });
    setDirty(false);
  }, []);

  useEffect(() => {
    if (!activeObj) {
      setDraft(null);
      return;
    }
    const cur =
      activeObj.revisions.find((r) => r.revisionId === activeObj.currentRevisionId) ??
      activeObj.revisions[activeObj.revisions.length - 1];
    setInspectRevisionId(cur.revisionId);
    syncDraft(activeObj, cur);
    setValidation(null);
  }, [activeObj?.objectDefId, activeObj?.currentRevisionId]);

  useEffect(() => {
    if (!activeObj) return;
    void onEnsureBlobsLoaded(activeObj.revisions.map((r) => r.sourceAsset.sourceBlobSha256));
  }, [activeObj, onEnsureBlobsLoaded]);

  useEffect(() => {
    if (!createAssetId && catalogItems[0]) {
      setCreateAssetId(catalogItems[0].asset.assetId);
      setCreateVersionId(catalogItems[0].preferredVersion?.versionId ?? '');
    }
  }, [catalogItems, createAssetId]);

  const previewRevision: EnvironmentObjectRevision | null = useMemo(() => {
    if (!draft || !inspectedRevision) return null;
    if (isViewingHistorical) return inspectedRevision;
    return {
      ...inspectedRevision,
      groundAnchor: {
        ...inspectedRevision.groundAnchor,
        x: draft.groundAnchorX,
        y: draft.groundAnchorY,
      },
      visualHeight: draft.visualHeight,
      defaultScale: draft.defaultScale,
      orientation: draft.orientation,
      renderBand: draft.renderBand,
      elevation: {
        ...inspectedRevision.elevation,
        elevationTier: draft.elevationTier,
        elevationPx: draft.elevationPx,
      },
      collisionShape: draft.collisionShape,
      overlapBehavior: {
        ...inspectedRevision.overlapBehavior,
        fadeOnActorOverlap: draft.fadeOnActorOverlap,
        fadedOpacity: draft.fadedOpacity,
      },
    };
  }, [draft, inspectedRevision, isViewingHistorical]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!createTitle.trim() || !createAssetId) {
      setError('Object title and Library source asset are required.');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/environment/objects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: createTitle.trim(),
          slug: createSlug.trim() || undefined,
          category: createCat,
          sourceAssetId: createAssetId,
          sourceVersionId: createVersionId || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data?.error?.message ?? 'Unable to create environment object definition.');
        return;
      }
      setShowCreate(false);
      setCreateTitle('');
      setCreateSlug('');
      setSelectedId(data.objectDef.objectDefId);
      setValidation(data.validation);
      setNotice(`Created environment object "${data.objectDef.title}" (rev 1).`);
      await onReloadList(data.objectDef.objectDefId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error creating environment object.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveRevision = async () => {
    if (!activeObj || !draft || !inspectedRevision) return;
    setError(null);
    setNotice(null);
    if (!revisionSummary.trim()) {
      setError('Enter a non-empty revision summary before saving an immutable revision.');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(
        `/api/environment/objects/${encodeURIComponent(activeObj.objectDefId)}/revisions`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: draft.title.trim(),
            slug: draft.slug.trim(),
            category: draft.category,
            description: draft.description,
            parentRevisionId: inspectedRevision.revisionId,
            operation: isViewingHistorical ? 'branch_from_revision' : 'update',
            summary: revisionSummary.trim(),
            sourceAsset: {
              assetId: draft.sourceAssetId,
              versionId: draft.sourceVersionId || undefined,
            },
            groundAnchor: {
              x: draft.groundAnchorX,
              y: draft.groundAnchorY,
              normalizedX: null,
              normalizedY: null,
              note: '',
            },
            visualHeight: Math.max(1, draft.visualHeight),
            defaultScale: Math.max(0.05, draft.defaultScale),
            orientation: draft.orientation,
            renderBand: draft.renderBand,
            elevation: {
              elevationTier: draft.elevationTier,
              elevationPx: draft.elevationPx,
              walkableSurfaceElevationPx: null,
              blocksUnderneath: false,
            },
            collisionShape: draft.collisionShape,
            overlapBehavior: {
              fadeOnActorOverlap: draft.fadeOnActorOverlap,
              fadedOpacity: draft.fadedOpacity,
              overlapZoneRect: null,
            },
            notes: draft.notes,
          }),
        },
      );
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data?.error?.message ?? 'Unable to save object revision.');
        return;
      }
      setRevisionSummary('');
      setDirty(false);
      setValidation(data.validation);
      setNotice(`Saved immutable revision Rev ${data.revision.revisionNumber}.`);
      await onReloadList(activeObj.objectDefId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error saving object revision.');
    } finally {
      setBusy(false);
    }
  };

  const handleValidate = async () => {
    if (!activeObj || !inspectedRevision) return;
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(
        `/api/environment/objects/${encodeURIComponent(activeObj.objectDefId)}/validate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ revisionId: inspectedRevision.revisionId }),
        },
      );
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data?.error?.message ?? 'Validation request failed.');
        return;
      }
      setValidation(data.validation);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error validating environment object.');
    } finally {
      setBusy(false);
    }
  };

  const setCollisionKind = (kind: 'none' | 'rect' | 'circle') => {
    if (!draft) return;
    if (kind === 'none') {
      setDraft({ ...draft, collisionShape: { shape: 'none' } });
    } else if (kind === 'rect') {
      setDraft({
        ...draft,
        collisionShape: { shape: 'rect', offsetX: -10, offsetY: -10, width: 20, height: 14 },
      });
    } else {
      setDraft({
        ...draft,
        collisionShape: { shape: 'circle', offsetX: 0, offsetY: -4, radius: 10 },
      });
    }
    setDirty(true);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-white">Environment Object Definitions</h2>
          <p className="text-xs text-slate-400">
            Define reusable props and flora (oak trees, rocks, fences, lamps) with trunk/base
            collision footprints separate from visual canopy height.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowCreate((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-500 whitespace-nowrap shrink-0"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>New Environment Object</span>
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-4 py-2.5 text-xs text-rose-200"
        >
          {error}
        </div>
      )}
      {notice && (
        <div
          role="status"
          className="rounded-lg border border-emerald-500/40 bg-emerald-950/30 px-4 py-2.5 text-xs text-emerald-200"
        >
          {notice}
        </div>
      )}

      {showCreate && (
        <form
          onSubmit={(e) => void handleCreate(e)}
          className="rounded-xl border border-slate-800 bg-[#111723] p-5 space-y-4"
        >
          <h3 className="text-sm font-semibold text-white">Create Environment Object</h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label htmlFor="eobj-create-title" className="block text-xs text-slate-300 mb-1">
                Title
              </label>
              <input
                id="eobj-create-title"
                type="text"
                value={createTitle}
                onChange={(e) => setCreateTitle(e.target.value)}
                placeholder="Oak Tree"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              />
            </div>
            <div>
              <label htmlFor="eobj-create-slug" className="block text-xs text-slate-300 mb-1">
                Unique Slug (optional)
              </label>
              <input
                id="eobj-create-slug"
                type="text"
                value={createSlug}
                onChange={(e) => setCreateSlug(e.target.value)}
                placeholder="oak-tree"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-mono text-white"
              />
            </div>
            <div>
              <label htmlFor="eobj-create-cat" className="block text-xs text-slate-300 mb-1">
                Category
              </label>
              <select
                id="eobj-create-cat"
                value={createCat}
                onChange={(e) => setCreateCat(e.target.value as EnvironmentObjectCategory)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              >
                {OBJECT_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <LibraryAssetVersionPicker
            idPrefix="eobj-create"
            catalogItems={catalogItems}
            selectedAssetId={createAssetId}
            selectedVersionId={createVersionId}
            versionsByAssetId={versionsByAssetId}
            onEnsureVersionsLoaded={onEnsureVersionsLoaded}
            onChange={(assetId, versionId) => {
              setCreateAssetId(assetId);
              setCreateVersionId(versionId);
            }}
          />

          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              Create Object
            </button>
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-xs font-medium text-slate-300 hover:text-white"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <aside className="lg:col-span-3 rounded-xl border border-slate-800 bg-[#111723] p-4 space-y-3">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span className="font-medium text-slate-200">Registered Objects</span>
            <span className="font-mono tabular-nums">{objects.length}</span>
          </div>

          {objects.length === 0 ? (
            <p className="text-xs text-slate-400 py-4">
              No environment objects registered yet.
            </p>
          ) : (
            <ul className="space-y-1.5">
              {objects.map((item) => {
                const active = activeObj?.objectDefId === item.objectDefId;
                const cur =
                  item.revisions.find((r) => r.revisionId === item.currentRevisionId) ??
                  item.revisions[item.revisions.length - 1];
                return (
                  <li key={item.objectDefId}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedId(item.objectDefId);
                        setInspectRevisionId(null);
                      }}
                      className={`w-full text-left rounded-lg border px-3 py-2.5 transition-colors ${
                        active
                          ? 'border-indigo-500/60 bg-indigo-950/30 text-white'
                          : 'border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="text-xs font-semibold truncate">{item.title}</div>
                      <div className="mt-1 flex items-center gap-1.5 text-[11px] font-mono tabular-nums text-slate-400">
                        <span>{item.category}</span>
                        <span>·</span>
                        <span>Rev {item.currentRevision}</span>
                        <span>·</span>
                        <span>{cur.collisionShape.shape}</span>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>

        <div className="lg:col-span-9 space-y-5">
          {!activeObj || !draft || !inspectedRevision || !previewRevision ? (
            <div className="rounded-xl border border-slate-800 bg-[#111723] p-8 text-center text-xs text-slate-400">
              Select or create an Environment Object Definition to configure ground anchors,
              collision footprints, elevation, and immutable revisions.
            </div>
          ) : (
            <div className="rounded-xl border border-slate-800 bg-[#111723] p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-800 pb-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Box className="h-4 w-4 text-indigo-400" />
                    <h3 className="text-base font-semibold text-white">{activeObj.title}</h3>
                    {dirty && (
                      <span className="text-[11px] font-medium text-amber-300">
                        · Unsaved changes
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] font-mono tabular-nums text-slate-400">
                    {activeObj.objectDefId} · slug: {activeObj.slug} · Rev{' '}
                    {inspectedRevision.revisionNumber}/{activeObj.revisions.length} ·{' '}
                    {inspectedRevision.sourceAsset.sourceBlobSha256.slice(0, 10)}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1.5 text-xs">
                    <History className="h-3.5 w-3.5 text-slate-400" />
                    <select
                      aria-label="Inspect Object Revision"
                      value={inspectedRevision.revisionId}
                      onChange={(e) => {
                        const target = activeObj.revisions.find(
                          (r) => r.revisionId === e.target.value,
                        );
                        setInspectRevisionId(e.target.value);
                        if (target) syncDraft(activeObj, target);
                        setValidation(null);
                      }}
                      className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs font-mono text-white"
                    >
                      {activeObj.revisions.map((rev) => (
                        <option key={rev.revisionId} value={rev.revisionId}>
                          Rev {rev.revisionNumber}
                          {rev.revisionId === activeObj.currentRevisionId ? ' (Current)' : ''} ·{' '}
                          {rev.collisionShape.shape}
                        </option>
                      ))}
                    </select>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleValidate()}
                    disabled={busy}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
                  >
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                    <span>Validate</span>
                  </button>
                </div>
              </div>

              {isViewingHistorical && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-200">
                  <span>
                    Inspecting immutable historical Rev {inspectedRevision.revisionNumber} —{' '}
                    {inspectedRevision.summary}.
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const cur = activeObj.revisions.find(
                        (r) => r.revisionId === activeObj.currentRevisionId,
                      );
                      if (cur) {
                        setInspectRevisionId(cur.revisionId);
                        syncDraft(activeObj, cur);
                      }
                    }}
                    className="rounded-md border border-amber-400/40 bg-amber-900/40 px-2.5 py-1 font-medium text-amber-100"
                  >
                    Return to Current Rev {activeObj.currentRevision}
                  </button>
                </div>
              )}

              {validation && (
                <div
                  className={`rounded-lg border px-3.5 py-2.5 text-xs space-y-1 ${
                    validation.valid
                      ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-200'
                      : 'border-rose-500/40 bg-rose-950/30 text-rose-200'
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-semibold">
                    {validation.valid ? (
                      <CheckCircle2 className="h-4 w-4" />
                    ) : (
                      <AlertTriangle className="h-4 w-4" />
                    )}
                    <span>
                      {validation.valid
                        ? 'Object definition passed spatial, SHA-256, and Library version validation.'
                        : `Validation found ${validation.errors.length} error(s).`}
                    </span>
                  </div>
                  {validation.errors.map((issue, idx) => (
                    <div key={idx} className="font-mono text-[11px]">
                      [{issue.code}] {issue.message}
                    </div>
                  ))}
                  {validation.warnings.map((issue, idx) => (
                    <div key={`w-${idx}`} className="font-mono text-[11px] text-amber-300">
                      [WARN:{issue.code}] {issue.message}
                    </div>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
                <div className="xl:col-span-6 space-y-3">
                  <EnvironmentPreviewCanvas
                    mode="object_def"
                    revision={previewRevision}
                    buffersBySha={buffersBySha}
                  />
                  <p className="text-[11px] text-slate-400">
                    Green crosshair = GroundAnchor · Red shape = physical Collision Footprint · Sky
                    gauge = Visual Height.
                  </p>
                </div>

                <div className="xl:col-span-6 space-y-4">
                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
                    <h4 className="text-xs font-semibold text-white">Identity & Library Source</h4>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label htmlFor="eobj-edit-title" className="block text-[11px] text-slate-400 mb-1">
                          Title
                        </label>
                        <input
                          id="eobj-edit-title"
                          type="text"
                          value={draft.title}
                          onChange={(e) => {
                            setDraft({ ...draft, title: e.target.value });
                            setDirty(true);
                          }}
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
                        />
                      </div>
                      <div>
                        <label htmlFor="eobj-edit-cat" className="block text-[11px] text-slate-400 mb-1">
                          Category
                        </label>
                        <select
                          id="eobj-edit-cat"
                          value={draft.category}
                          onChange={(e) => {
                            setDraft({
                              ...draft,
                              category: e.target.value as EnvironmentObjectCategory,
                            });
                            setDirty(true);
                          }}
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
                        >
                          {OBJECT_CATEGORIES.map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <LibraryAssetVersionPicker
                      idPrefix="eobj-edit"
                      label="Pinned Library Asset"
                      catalogItems={catalogItems}
                      selectedAssetId={draft.sourceAssetId}
                      selectedVersionId={draft.sourceVersionId}
                      versionsByAssetId={versionsByAssetId}
                      onEnsureVersionsLoaded={onEnsureVersionsLoaded}
                      onChange={(assetId, versionId) => {
                        setDraft({ ...draft, sourceAssetId: assetId, sourceVersionId: versionId });
                        setDirty(true);
                      }}
                    />
                  </div>

                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
                    <h4 className="text-xs font-semibold text-white">
                      Ground Anchor, Height & Render Band
                    </h4>
                    <div className="grid grid-cols-4 gap-2">
                      <div>
                        <label htmlFor="eobj-gx" className="block text-[11px] text-slate-400 mb-1">
                          Anchor X
                        </label>
                        <input
                          id="eobj-gx"
                          type="number"
                          value={draft.groundAnchorX}
                          onChange={(e) => {
                            setDraft({ ...draft, groundAnchorX: Number(e.target.value) || 0 });
                            setDirty(true);
                          }}
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs font-mono text-white"
                        />
                      </div>
                      <div>
                        <label htmlFor="eobj-gy" className="block text-[11px] text-slate-400 mb-1">
                          Anchor Y
                        </label>
                        <input
                          id="eobj-gy"
                          type="number"
                          value={draft.groundAnchorY}
                          onChange={(e) => {
                            setDraft({ ...draft, groundAnchorY: Number(e.target.value) || 0 });
                            setDirty(true);
                          }}
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs font-mono text-white"
                        />
                      </div>
                      <div>
                        <label htmlFor="eobj-vh" className="block text-[11px] text-slate-400 mb-1">
                          Visual H
                        </label>
                        <input
                          id="eobj-vh"
                          type="number"
                          min={1}
                          value={draft.visualHeight}
                          onChange={(e) => {
                            setDraft({
                              ...draft,
                              visualHeight: Math.max(1, Number(e.target.value) || 32),
                            });
                            setDirty(true);
                          }}
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs font-mono text-white"
                        />
                      </div>
                      <div>
                        <label htmlFor="eobj-scale" className="block text-[11px] text-slate-400 mb-1">
                          Scale
                        </label>
                        <input
                          id="eobj-scale"
                          type="number"
                          step="0.25"
                          min={0.1}
                          value={draft.defaultScale}
                          onChange={(e) => {
                            setDraft({
                              ...draft,
                              defaultScale: Math.max(0.1, Number(e.target.value) || 1),
                            });
                            setDirty(true);
                          }}
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs font-mono text-white"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label htmlFor="eobj-band" className="block text-[11px] text-slate-400 mb-1">
                          Render Band
                        </label>
                        <select
                          id="eobj-band"
                          value={draft.renderBand}
                          onChange={(e) => {
                            setDraft({ ...draft, renderBand: e.target.value as RenderBand });
                            setDirty(true);
                          }}
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white"
                        >
                          {RENDER_BANDS.map((b) => (
                            <option key={b} value={b}>
                              {b}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label htmlFor="eobj-orient" className="block text-[11px] text-slate-400 mb-1">
                          Orientation
                        </label>
                        <select
                          id="eobj-orient"
                          value={draft.orientation}
                          onChange={(e) => {
                            setDraft({
                              ...draft,
                              orientation: e.target.value as EnvironmentObjectOrientation,
                            });
                            setDirty(true);
                          }}
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white"
                        >
                          {ORIENTATIONS.map((o) => (
                            <option key={o} value={o}>
                              {o}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label htmlFor="eobj-tier" className="block text-[11px] text-slate-400 mb-1">
                          Elev Tier
                        </label>
                        <input
                          id="eobj-tier"
                          type="number"
                          value={draft.elevationTier}
                          onChange={(e) => {
                            const tier = Math.trunc(Number(e.target.value) || 0);
                            setDraft({
                              ...draft,
                              elevationTier: tier,
                              elevationPx: tier * 16,
                            });
                            setDirty(true);
                          }}
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs font-mono text-white"
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-4 pt-1">
                      <label className="inline-flex items-center gap-2 text-xs text-slate-300">
                        <input
                          type="checkbox"
                          checked={draft.fadeOnActorOverlap}
                          onChange={(e) => {
                            setDraft({ ...draft, fadeOnActorOverlap: e.target.checked });
                            setDirty(true);
                          }}
                          className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-950"
                        />
                        <span>Fade canopy on actor overlap</span>
                      </label>

                      {draft.fadeOnActorOverlap && (
                        <div className="flex items-center gap-1.5 text-xs">
                          <label htmlFor="eobj-opacity" className="text-slate-400">
                            Opacity
                          </label>
                          <input
                            id="eobj-opacity"
                            type="number"
                            step="0.05"
                            min={0.05}
                            max={1}
                            value={draft.fadedOpacity}
                            onChange={(e) => {
                              setDraft({
                                ...draft,
                                fadedOpacity: Math.min(1, Math.max(0.05, Number(e.target.value) || 0.35)),
                              });
                              setDirty(true);
                            }}
                            className="w-16 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs font-mono text-white"
                          />
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Collision Shape */}
                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <h4 className="text-xs font-semibold text-white">Collision Footprint</h4>
                      <select
                        aria-label="Collision shape kind"
                        value={draft.collisionShape.shape}
                        onChange={(e) =>
                          setCollisionKind(e.target.value as 'none' | 'rect' | 'circle')
                        }
                        className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-white"
                      >
                        <option value="none">None (Walk-through)</option>
                        <option value="rect">Rectangle (Trunk / Base)</option>
                        <option value="circle">Circle (Trunk / Post)</option>
                      </select>
                    </div>

                    {draft.collisionShape.shape === 'rect' && (
                      <div className="grid grid-cols-4 gap-2">
                        <div>
                          <label htmlFor="eobj-col-ox" className="block text-[11px] text-slate-400 mb-1">
                            Offset X
                          </label>
                          <input
                            id="eobj-col-ox"
                            type="number"
                            value={draft.collisionShape.offsetX}
                            onChange={(e) => {
                              if (draft.collisionShape.shape !== 'rect') return;
                              setDraft({
                                ...draft,
                                collisionShape: {
                                  ...draft.collisionShape,
                                  offsetX: Number(e.target.value) || 0,
                                },
                              });
                              setDirty(true);
                            }}
                            className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs font-mono text-white"
                          />
                        </div>
                        <div>
                          <label htmlFor="eobj-col-oy" className="block text-[11px] text-slate-400 mb-1">
                            Offset Y
                          </label>
                          <input
                            id="eobj-col-oy"
                            type="number"
                            value={draft.collisionShape.offsetY}
                            onChange={(e) => {
                              if (draft.collisionShape.shape !== 'rect') return;
                              setDraft({
                                ...draft,
                                collisionShape: {
                                  ...draft.collisionShape,
                                  offsetY: Number(e.target.value) || 0,
                                },
                              });
                              setDirty(true);
                            }}
                            className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs font-mono text-white"
                          />
                        </div>
                        <div>
                          <label htmlFor="eobj-col-w" className="block text-[11px] text-slate-400 mb-1">
                            Width
                          </label>
                          <input
                            id="eobj-col-w"
                            type="number"
                            min={1}
                            value={draft.collisionShape.width}
                            onChange={(e) => {
                              if (draft.collisionShape.shape !== 'rect') return;
                              setDraft({
                                ...draft,
                                collisionShape: {
                                  ...draft.collisionShape,
                                  width: Math.max(1, Number(e.target.value) || 1),
                                },
                              });
                              setDirty(true);
                            }}
                            className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs font-mono text-white"
                          />
                        </div>
                        <div>
                          <label htmlFor="eobj-col-h" className="block text-[11px] text-slate-400 mb-1">
                            Height
                          </label>
                          <input
                            id="eobj-col-h"
                            type="number"
                            min={1}
                            value={draft.collisionShape.height}
                            onChange={(e) => {
                              if (draft.collisionShape.shape !== 'rect') return;
                              setDraft({
                                ...draft,
                                collisionShape: {
                                  ...draft.collisionShape,
                                  height: Math.max(1, Number(e.target.value) || 1),
                                },
                              });
                              setDirty(true);
                            }}
                            className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs font-mono text-white"
                          />
                        </div>
                      </div>
                    )}

                    {draft.collisionShape.shape === 'circle' && (
                      <div className="grid grid-cols-3 gap-2">
                        <div>
                          <label htmlFor="eobj-col-cx" className="block text-[11px] text-slate-400 mb-1">
                            Offset X
                          </label>
                          <input
                            id="eobj-col-cx"
                            type="number"
                            value={draft.collisionShape.offsetX}
                            onChange={(e) => {
                              if (draft.collisionShape.shape !== 'circle') return;
                              setDraft({
                                ...draft,
                                collisionShape: {
                                  ...draft.collisionShape,
                                  offsetX: Number(e.target.value) || 0,
                                },
                              });
                              setDirty(true);
                            }}
                            className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs font-mono text-white"
                          />
                        </div>
                        <div>
                          <label htmlFor="eobj-col-cy" className="block text-[11px] text-slate-400 mb-1">
                            Offset Y
                          </label>
                          <input
                            id="eobj-col-cy"
                            type="number"
                            value={draft.collisionShape.offsetY}
                            onChange={(e) => {
                              if (draft.collisionShape.shape !== 'circle') return;
                              setDraft({
                                ...draft,
                                collisionShape: {
                                  ...draft.collisionShape,
                                  offsetY: Number(e.target.value) || 0,
                                },
                              });
                              setDirty(true);
                            }}
                            className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs font-mono text-white"
                          />
                        </div>
                        <div>
                          <label htmlFor="eobj-col-r" className="block text-[11px] text-slate-400 mb-1">
                            Radius
                          </label>
                          <input
                            id="eobj-col-r"
                            type="number"
                            min={1}
                            value={draft.collisionShape.radius}
                            onChange={(e) => {
                              if (draft.collisionShape.shape !== 'circle') return;
                              setDraft({
                                ...draft,
                                collisionShape: {
                                  ...draft.collisionShape,
                                  radius: Math.max(1, Number(e.target.value) || 1),
                                },
                              });
                              setDirty(true);
                            }}
                            className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs font-mono text-white"
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Save Revision */}
                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2.5">
                    <label htmlFor="eobj-rev-summary" className="block text-xs font-semibold text-white">
                      Save Immutable Revision
                    </label>
                    <input
                      id="eobj-rev-summary"
                      type="text"
                      value={revisionSummary}
                      onChange={(e) => setRevisionSummary(e.target.value)}
                      placeholder="Describe changes in this revision..."
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500"
                    />
                    <button
                      type="button"
                      onClick={() => void handleSaveRevision()}
                      disabled={busy}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                    >
                      <Save className="h-3.5 w-3.5" />
                      <span>
                        {isViewingHistorical
                          ? `Branch Rev ${activeObj.currentRevision + 1} from Rev ${inspectedRevision.revisionNumber}`
                          : `Save Immutable Rev ${activeObj.currentRevision + 1}`}
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
