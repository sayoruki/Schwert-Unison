import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, History, Layers, Plus, Save, ShieldCheck, Trash2 } from 'lucide-react';
import {
  type EnvironmentValidationIssue,
  type TerrainSurfaceClassification,
  type TerrainTileCategory,
  type TerrainTileDefinition,
  type TerrainTileSetRecord,
  type TerrainTileSetRevision,
} from '../../environment-studio/index.ts';
import type { PixelBuffer } from '../../pixel-editor/index.ts';
import { DEFAULT_LOGICAL_TILE_SIZE } from '../../spatial/index.ts';
import type { ArtworkCatalogItem, AssetVersionDetail } from '../artwork-studio/types.ts';
import { EnvironmentPreviewCanvas } from './EnvironmentPreviewCanvas.tsx';
import { LibraryAssetVersionPicker } from './LibraryAssetVersionPicker.tsx';

export interface TerrainValidationResponse {
  valid: boolean;
  errors: EnvironmentValidationIssue[];
  warnings: EnvironmentValidationIssue[];
}

export interface TerrainSetsPanelProps {
  terrainSets: TerrainTileSetRecord[];
  catalogItems: ArtworkCatalogItem[];
  versionsByAssetId: Record<string, AssetVersionDetail[]>;
  buffersBySha: Record<string, PixelBuffer | undefined>;
  onEnsureVersionsLoaded: (assetId: string) => Promise<AssetVersionDetail[]>;
  onEnsureBlobsLoaded: (shas: string[]) => Promise<void>;
  onReloadList: (preferId?: string | null) => Promise<void>;
}

const TERRAIN_CATEGORIES: TerrainTileCategory[] = [
  'grass',
  'dirt',
  'stone',
  'cobblestone',
  'water',
  'waterfall',
  'cliff',
  'custom',
];

const SURFACE_CLASSIFICATIONS: TerrainSurfaceClassification[] = [
  'walkable',
  'blocked',
  'water',
  'bridge_deck',
  'slow_surface',
  'custom',
];

interface TerrainDraft {
  title: string;
  slug: string;
  description: string;
  tileWidth: number;
  tileHeight: number;
  sourceAssetId: string;
  sourceVersionId: string;
  previewRevision: TerrainTileSetRevision;
  tiles: TerrainTileDefinition[];
  notes: string;
}

export function TerrainSetsPanel({
  terrainSets,
  catalogItems,
  versionsByAssetId,
  buffersBySha,
  onEnsureVersionsLoaded,
  onEnsureBlobsLoaded,
  onReloadList,
}: TerrainSetsPanelProps) {
  const [selectedId, setSelectedId] = useState<string | null>(
    terrainSets[0]?.terrainSetId ?? null,
  );
  const [inspectRevisionId, setInspectRevisionId] = useState<string | null>(null);
  const [draft, setDraft] = useState<TerrainDraft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [selectedTileId, setSelectedTileId] = useState<string | null>(null);
  const [validation, setValidation] = useState<TerrainValidationResponse | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [createTitle, setCreateTitle] = useState('');
  const [createSlug, setCreateSlug] = useState('');
  const [createTileW, setCreateTileW] = useState(String(DEFAULT_LOGICAL_TILE_SIZE.width));
  const [createTileH, setCreateTileH] = useState(String(DEFAULT_LOGICAL_TILE_SIZE.height));
  const [createAssetId, setCreateAssetId] = useState(catalogItems[0]?.asset.assetId ?? '');
  const [createVersionId, setCreateVersionId] = useState(
    catalogItems[0]?.preferredVersion?.versionId ?? '',
  );

  // Add / quick-tile fields
  const [newTileId, setNewTileId] = useState('grass_01');
  const [newTileLabel, setNewTileLabel] = useState('Meadow Grass');
  const [newTileCat, setNewTileCat] = useState<TerrainTileCategory>('grass');
  const [newTileSurface, setNewTileSurface] =
    useState<TerrainSurfaceClassification>('walkable');
  const [newTileWalkable, setNewTileWalkable] = useState(true);
  const [newTileX, setNewTileX] = useState('0');
  const [newTileY, setNewTileY] = useState('0');
  const [newTileW, setNewTileW] = useState(String(DEFAULT_LOGICAL_TILE_SIZE.width));
  const [newTileH, setNewTileH] = useState(String(DEFAULT_LOGICAL_TILE_SIZE.height));
  const [newTileElevTier, setNewTileElevTier] = useState('0');

  const [revisionSummary, setRevisionSummary] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const activeSet = useMemo(
    () => terrainSets.find((s) => s.terrainSetId === selectedId) ?? terrainSets[0] ?? null,
    [terrainSets, selectedId],
  );

  const inspectedRevision = useMemo(() => {
    if (!activeSet) return null;
    return (
      (inspectRevisionId
        ? activeSet.revisions.find((r) => r.revisionId === inspectRevisionId)
        : undefined) ??
      activeSet.revisions.find((r) => r.revisionId === activeSet.currentRevisionId) ??
      activeSet.revisions[activeSet.revisions.length - 1]
    );
  }, [activeSet, inspectRevisionId]);

  const isViewingHistorical = Boolean(
    activeSet && inspectedRevision && inspectedRevision.revisionId !== activeSet.currentRevisionId,
  );

  const syncDraftFromRevision = useCallback(
    (record: TerrainTileSetRecord, rev: TerrainTileSetRevision) => {
      setDraft({
        title: record.title,
        slug: record.slug,
        description: record.description,
        tileWidth: rev.tileWidth,
        tileHeight: rev.tileHeight,
        sourceAssetId: rev.sourceAsset.assetId,
        sourceVersionId: rev.sourceAsset.versionId,
        previewRevision: rev,
        tiles: rev.tiles,
        notes: rev.notes,
      });
      setSelectedTileId(rev.tiles[0]?.tileId ?? null);
      setDirty(false);
    },
    [],
  );

  useEffect(() => {
    if (!activeSet) {
      setDraft(null);
      return;
    }
    const currentRev =
      activeSet.revisions.find((r) => r.revisionId === activeSet.currentRevisionId) ??
      activeSet.revisions[activeSet.revisions.length - 1];
    setInspectRevisionId(currentRev.revisionId);
    syncDraftFromRevision(activeSet, currentRev);
    setValidation(null);
  }, [activeSet?.terrainSetId, activeSet?.currentRevisionId]);

  useEffect(() => {
    if (!activeSet) return;
    const shas = activeSet.revisions.map((r) => r.sourceAsset.sourceBlobSha256);
    void onEnsureBlobsLoaded(shas);
  }, [activeSet, onEnsureBlobsLoaded]);

  useEffect(() => {
    if (!createAssetId && catalogItems[0]) {
      setCreateAssetId(catalogItems[0].asset.assetId);
      setCreateVersionId(catalogItems[0].preferredVersion?.versionId ?? '');
    }
  }, [catalogItems, createAssetId]);

  const previewRevision: TerrainTileSetRevision | null = useMemo(() => {
    if (!draft || !inspectedRevision) return null;
    if (isViewingHistorical) return inspectedRevision;
    return {
      ...inspectedRevision,
      tileWidth: draft.tileWidth,
      tileHeight: draft.tileHeight,
      tiles: draft.tiles,
      notes: draft.notes,
    };
  }, [draft, inspectedRevision, isViewingHistorical]);

  const selectedTile = useMemo(() => {
    const source = isViewingHistorical ? inspectedRevision?.tiles : draft?.tiles;
    return source?.find((t) => t.tileId === selectedTileId) ?? null;
  }, [isViewingHistorical, inspectedRevision, draft, selectedTileId]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!createTitle.trim()) {
      setError('Terrain set title is required.');
      return;
    }
    if (!createAssetId) {
      setError('Select a Library asset for the terrain set.');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/environment/terrain-sets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: createTitle.trim(),
          slug: createSlug.trim() || undefined,
          tileWidth: Math.max(1, Number(createTileW) || DEFAULT_LOGICAL_TILE_SIZE.width),
          tileHeight: Math.max(1, Number(createTileH) || DEFAULT_LOGICAL_TILE_SIZE.height),
          sourceAssetId: createAssetId,
          sourceVersionId: createVersionId || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data?.error?.message ?? 'Unable to create terrain tile set.');
        return;
      }
      setShowCreate(false);
      setCreateTitle('');
      setCreateSlug('');
      setSelectedId(data.terrainSet.terrainSetId);
      setValidation(data.validation);
      setNotice(`Created terrain tile set "${data.terrainSet.title}" (rev 1).`);
      await onReloadList(data.terrainSet.terrainSetId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error creating terrain set.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddTile = () => {
    if (!draft || isViewingHistorical) return;
    setError(null);
    const id = newTileId.trim();
    if (!id) {
      setError('Tile ID cannot be empty.');
      return;
    }
    if (draft.tiles.some((t) => t.tileId === id)) {
      setError(`Duplicate tileId "${id}" is not allowed within a terrain set.`);
      return;
    }
    const w = Math.max(1, Number(newTileW) || draft.tileWidth);
    const h = Math.max(1, Number(newTileH) || draft.tileHeight);
    const x = Math.max(0, Number(newTileX) || 0);
    const y = Math.max(0, Number(newTileY) || 0);
    const tier = Math.trunc(Number(newTileElevTier) || 0);

    const tile: TerrainTileDefinition = {
      tileId: id,
      label: newTileLabel.trim() || id,
      category: newTileCat,
      customCategoryLabel: null,
      surfaceClassification: newTileSurface,
      customSurfaceLabel: null,
      walkable: newTileWalkable,
      movementCost: newTileSurface === 'slow_surface' ? 1.5 : 1,
      sourceRegion: { x, y, width: w, height: h },
      elevation: {
        elevationTier: tier,
        elevationPx: tier * 16,
        walkableSurfaceElevationPx: newTileSurface === 'bridge_deck' ? tier * 16 : null,
        blocksUnderneath: false,
      },
      renderBand: 'ground_base',
      notes: '',
    };

    setDraft({ ...draft, tiles: [...draft.tiles, tile] });
    setSelectedTileId(id);
    setDirty(true);
    setNewTileId(`tile_${draft.tiles.length + 2}`);
  };

  const handleUpdateSelectedTile = (patch: Partial<TerrainTileDefinition>) => {
    if (!draft || !selectedTileId || isViewingHistorical) return;
    setDraft({
      ...draft,
      tiles: draft.tiles.map((t) => (t.tileId === selectedTileId ? { ...t, ...patch } : t)),
    });
    setDirty(true);
  };

  const handleDeleteTile = (tileId: string) => {
    if (!draft || isViewingHistorical) return;
    const nextTiles = draft.tiles.filter((t) => t.tileId !== tileId);
    setDraft({ ...draft, tiles: nextTiles });
    if (selectedTileId === tileId) {
      setSelectedTileId(nextTiles[0]?.tileId ?? null);
    }
    setDirty(true);
  };

  const handleSaveRevision = async () => {
    if (!activeSet || !draft) return;
    setError(null);
    setNotice(null);
    if (!revisionSummary.trim()) {
      setError('Enter a non-empty revision summary before saving an immutable revision.');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(
        `/api/environment/terrain-sets/${encodeURIComponent(activeSet.terrainSetId)}/revisions`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: draft.title.trim(),
            slug: draft.slug.trim(),
            description: draft.description,
            parentRevisionId: inspectedRevision?.revisionId ?? activeSet.currentRevisionId,
            operation: isViewingHistorical ? 'branch_from_revision' : 'update',
            summary: revisionSummary.trim(),
            tileWidth: draft.tileWidth,
            tileHeight: draft.tileHeight,
            sourceAsset: {
              assetId: draft.sourceAssetId,
              versionId: draft.sourceVersionId || undefined,
            },
            tiles: draft.tiles,
            notes: draft.notes,
          }),
        },
      );
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data?.error?.message ?? 'Unable to save immutable terrain set revision.');
        return;
      }
      setRevisionSummary('');
      setDirty(false);
      setValidation(data.validation);
      setNotice(
        `Saved immutable revision Rev ${data.revision.revisionNumber} (${data.revision.revisionId}).`,
      );
      await onReloadList(activeSet.terrainSetId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error saving terrain revision.');
    } finally {
      setBusy(false);
    }
  };

  const handleValidate = async () => {
    if (!activeSet || !inspectedRevision) return;
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(
        `/api/environment/terrain-sets/${encodeURIComponent(activeSet.terrainSetId)}/validate`,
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
      setError(err instanceof Error ? err.message : 'Network error validating terrain set.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-white">Terrain Tile Sets</h2>
          <p className="text-xs text-slate-400">
            Register Library terrain sheets, configure logical tile dimensions (default 32×32 px),
            map non-destructive tile source regions, and track immutable revisions.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowCreate((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-500 whitespace-nowrap shrink-0"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>New Terrain Set</span>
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
          <h3 className="text-sm font-semibold text-white">Create Terrain Tile Set</h3>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div>
              <label htmlFor="tset-create-title" className="block text-xs text-slate-300 mb-1">
                Title
              </label>
              <input
                id="tset-create-title"
                type="text"
                value={createTitle}
                onChange={(e) => setCreateTitle(e.target.value)}
                placeholder="Riverside Meadow Tiles"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="tset-create-slug" className="block text-xs text-slate-300 mb-1">
                Unique Slug (optional)
              </label>
              <input
                id="tset-create-slug"
                type="text"
                value={createSlug}
                onChange={(e) => setCreateSlug(e.target.value)}
                placeholder="riverside-meadow-tiles"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-mono text-white focus:border-indigo-400 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="tset-create-w" className="block text-xs text-slate-300 mb-1">
                Tile Width (px)
              </label>
              <input
                id="tset-create-w"
                type="number"
                min={1}
                max={1024}
                value={createTileW}
                onChange={(e) => setCreateTileW(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-mono text-white focus:border-indigo-400 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="tset-create-h" className="block text-xs text-slate-300 mb-1">
                Tile Height (px)
              </label>
              <input
                id="tset-create-h"
                type="number"
                min={1}
                max={1024}
                value={createTileH}
                onChange={(e) => setCreateTileH(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-mono text-white focus:border-indigo-400 focus:outline-none"
              />
            </div>
          </div>

          <LibraryAssetVersionPicker
            idPrefix="tset-create"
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
              Create Terrain Set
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
        {/* Sidebar List */}
        <aside className="lg:col-span-3 rounded-xl border border-slate-800 bg-[#111723] p-4 space-y-3">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span className="font-medium text-slate-200">Registered Terrain Sets</span>
            <span className="font-mono tabular-nums">{terrainSets.length}</span>
          </div>

          {terrainSets.length === 0 ? (
            <p className="text-xs text-slate-400 py-4">
              No terrain sets registered yet. Create one from a Library PNG sheet.
            </p>
          ) : (
            <ul className="space-y-1.5">
              {terrainSets.map((item) => {
                const active = activeSet?.terrainSetId === item.terrainSetId;
                const curRev =
                  item.revisions.find((r) => r.revisionId === item.currentRevisionId) ??
                  item.revisions[item.revisions.length - 1];
                return (
                  <li key={item.terrainSetId}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedId(item.terrainSetId);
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
                        <span>Rev {item.currentRevision}</span>
                        <span>·</span>
                        <span>
                          {curRev.tileWidth}×{curRev.tileHeight}
                        </span>
                        <span>·</span>
                        <span>{curRev.tiles.length} tiles</span>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>

        {/* Main Workspace */}
        <div className="lg:col-span-9 space-y-5">
          {!activeSet || !draft || !inspectedRevision || !previewRevision ? (
            <div className="rounded-xl border border-slate-800 bg-[#111723] p-8 text-center text-xs text-slate-400">
              Select or create a Terrain Tile Set to inspect source sheets, configure tile
              dimensions, define tile regions, and save immutable revisions.
            </div>
          ) : (
            <>
              {/* Header + Revision Bar */}
              <div className="rounded-xl border border-slate-800 bg-[#111723] p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-800 pb-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <Layers className="h-4 w-4 text-indigo-400" />
                      <h3 className="text-base font-semibold text-white">{activeSet.title}</h3>
                      {dirty && (
                        <span className="text-[11px] font-medium text-amber-300">
                          · Unsaved changes
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] font-mono tabular-nums text-slate-400">
                      {activeSet.terrainSetId} · slug: {activeSet.slug} · Rev{' '}
                      {inspectedRevision.revisionNumber}/{activeSet.revisions.length} · asset{' '}
                      {inspectedRevision.sourceAsset.assetSlug ??
                        inspectedRevision.sourceAsset.assetId}{' '}
                      (v{inspectedRevision.sourceAsset.versionSemver ?? '?'} ·{' '}
                      {inspectedRevision.sourceAsset.sourceBlobSha256.slice(0, 10)})
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center gap-1.5 text-xs">
                      <History className="h-3.5 w-3.5 text-slate-400" />
                      <select
                        aria-label="Inspect Terrain Set Revision"
                        value={inspectedRevision.revisionId}
                        onChange={(e) => {
                          const target = activeSet.revisions.find(
                            (r) => r.revisionId === e.target.value,
                          );
                          setInspectRevisionId(e.target.value);
                          if (target) syncDraftFromRevision(activeSet, target);
                          setValidation(null);
                        }}
                        className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs font-mono text-white"
                      >
                        {activeSet.revisions.map((rev) => (
                          <option key={rev.revisionId} value={rev.revisionId}>
                            Rev {rev.revisionNumber}
                            {rev.revisionId === activeSet.currentRevisionId ? ' (Current)' : ''} ·{' '}
                            {rev.tiles.length} tiles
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
                      {inspectedRevision.summary}. Saving will branch a new forward revision without
                      modifying history.
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const cur = activeSet.revisions.find(
                          (r) => r.revisionId === activeSet.currentRevisionId,
                        );
                        if (cur) {
                          setInspectRevisionId(cur.revisionId);
                          syncDraftFromRevision(activeSet, cur);
                        }
                      }}
                      className="rounded-md border border-amber-400/40 bg-amber-900/40 px-2.5 py-1 font-medium text-amber-100 hover:bg-amber-900/70"
                    >
                      Return to Current Rev {activeSet.currentRevision}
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
                          ? 'Terrain tile set passed Library, SHA-256, and spatial validation.'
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
                  {/* Left: Canvas Preview */}
                  <div className="xl:col-span-7 space-y-3">
                    <EnvironmentPreviewCanvas
                      mode="terrain_sheet"
                      revision={previewRevision}
                      selectedTileId={selectedTileId}
                      buffersBySha={buffersBySha}
                      onSelectRegionClick={(imgX, imgY) => {
                        const tw = previewRevision.tileWidth;
                        const th = previewRevision.tileHeight;
                        const snapX = Math.floor(imgX / tw) * tw;
                        const snapY = Math.floor(imgY / th) * th;
                        setNewTileX(String(snapX));
                        setNewTileY(String(snapY));
                        setNewTileW(String(tw));
                        setNewTileH(String(th));
                      }}
                    />
                    <p className="text-[11px] text-slate-400">
                      Click any cell on the source sheet to snap tile region coordinates (X, Y) to
                      the logical {previewRevision.tileWidth}×{previewRevision.tileHeight} grid.
                    </p>

                    {/* Tile List */}
                    <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-2">
                      <div className="flex items-center justify-between text-xs text-slate-300">
                        <span className="font-semibold">Defined Tiles ({previewRevision.tiles.length})</span>
                        <span className="text-[11px] text-slate-400">
                          Green = walkable · Red = blocked · Amber = selected
                        </span>
                      </div>

                      {previewRevision.tiles.length === 0 ? (
                        <p className="text-xs text-slate-400 py-2">
                          No tiles defined yet. Use the tile form on the right to map regions.
                        </p>
                      ) : (
                        <div className="max-h-56 overflow-y-auto divide-y divide-slate-800/80">
                          {previewRevision.tiles.map((tile) => (
                            <div
                              key={tile.tileId}
                              className={`flex items-center justify-between gap-2 py-2 px-2 rounded cursor-pointer text-xs ${
                                selectedTileId === tile.tileId
                                  ? 'bg-indigo-950/40 text-white'
                                  : 'text-slate-300 hover:bg-slate-900/60'
                              }`}
                              onClick={() => setSelectedTileId(tile.tileId)}
                            >
                              <div className="min-w-0">
                                <div className="font-medium truncate">
                                  {tile.label}{' '}
                                  <span className="font-mono text-[11px] text-slate-400">
                                    ({tile.tileId})
                                  </span>
                                </div>
                                <div className="font-mono tabular-nums text-[11px] text-slate-400">
                                  {tile.category} · {tile.surfaceClassification} ·{' '}
                                  {tile.walkable ? 'walkable' : 'blocked'} ·{' '}
                                  {tile.sourceRegion.x},{tile.sourceRegion.y}{' '}
                                  {tile.sourceRegion.width}×{tile.sourceRegion.height} · tier{' '}
                                  {tile.elevation.elevationTier}
                                </div>
                              </div>
                              {!isViewingHistorical && (
                                <button
                                  type="button"
                                  aria-label={`Remove tile ${tile.tileId}`}
                                  onClick={(ev) => {
                                    ev.stopPropagation();
                                    handleDeleteTile(tile.tileId);
                                  }}
                                  className="p-1 text-slate-400 hover:text-rose-400"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Right: Controls */}
                  <div className="xl:col-span-5 space-y-4">
                    <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
                      <h4 className="text-xs font-semibold text-white">
                        Set Configuration & Source Asset
                      </h4>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label htmlFor="tset-edit-title" className="block text-[11px] text-slate-400 mb-1">
                            Title
                          </label>
                          <input
                            id="tset-edit-title"
                            type="text"
                            value={draft.title}
                            onChange={(e) => {
                              setDraft({ ...draft, title: e.target.value });
                              setDirty(true);
                            }}
                            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
                          />
                        </div>
                        <div className="grid grid-cols-2 gap-1.5">
                          <div>
                            <label htmlFor="tset-edit-tw" className="block text-[11px] text-slate-400 mb-1">
                              Tile W
                            </label>
                            <input
                              id="tset-edit-tw"
                              type="number"
                              min={1}
                              value={draft.tileWidth}
                              onChange={(e) => {
                                setDraft({
                                  ...draft,
                                  tileWidth: Math.max(1, Number(e.target.value) || 32),
                                });
                                setDirty(true);
                              }}
                              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs font-mono text-white"
                            />
                          </div>
                          <div>
                            <label htmlFor="tset-edit-th" className="block text-[11px] text-slate-400 mb-1">
                              Tile H
                            </label>
                            <input
                              id="tset-edit-th"
                              type="number"
                              min={1}
                              value={draft.tileHeight}
                              onChange={(e) => {
                                setDraft({
                                  ...draft,
                                  tileHeight: Math.max(1, Number(e.target.value) || 32),
                                });
                                setDirty(true);
                              }}
                              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs font-mono text-white"
                            />
                          </div>
                        </div>
                      </div>

                      <LibraryAssetVersionPicker
                        idPrefix="tset-edit"
                        label="Pinned Library Terrain Sheet"
                        catalogItems={catalogItems}
                        selectedAssetId={draft.sourceAssetId}
                        selectedVersionId={draft.sourceVersionId}
                        versionsByAssetId={versionsByAssetId}
                        onEnsureVersionsLoaded={onEnsureVersionsLoaded}
                        onChange={(assetId, versionId) => {
                          setDraft({
                            ...draft,
                            sourceAssetId: assetId,
                            sourceVersionId: versionId,
                          });
                          setDirty(true);
                        }}
                      />
                    </div>

                    {/* Add Tile Form */}
                    {!isViewingHistorical && (
                      <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
                        <h4 className="text-xs font-semibold text-white">Define Tile Region</h4>
                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label htmlFor="tile-new-id" className="block text-[11px] text-slate-400 mb-1">
                              Tile ID
                            </label>
                            <input
                              id="tile-new-id"
                              type="text"
                              value={newTileId}
                              onChange={(e) => setNewTileId(e.target.value)}
                              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs font-mono text-white"
                            />
                          </div>
                          <div>
                            <label htmlFor="tile-new-label" className="block text-[11px] text-slate-400 mb-1">
                              Label
                            </label>
                            <input
                              id="tile-new-label"
                              type="text"
                              value={newTileLabel}
                              onChange={(e) => setNewTileLabel(e.target.value)}
                              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label htmlFor="tile-new-cat" className="block text-[11px] text-slate-400 mb-1">
                              Category
                            </label>
                            <select
                              id="tile-new-cat"
                              value={newTileCat}
                              onChange={(e) => setNewTileCat(e.target.value as TerrainTileCategory)}
                              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
                            >
                              {TERRAIN_CATEGORIES.map((c) => (
                                <option key={c} value={c}>
                                  {c}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label htmlFor="tile-new-surface" className="block text-[11px] text-slate-400 mb-1">
                              Surface
                            </label>
                            <select
                              id="tile-new-surface"
                              value={newTileSurface}
                              onChange={(e) => {
                                const val = e.target.value as TerrainSurfaceClassification;
                                setNewTileSurface(val);
                                if (val === 'blocked' || val === 'water') {
                                  setNewTileWalkable(false);
                                } else {
                                  setNewTileWalkable(true);
                                }
                              }}
                              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
                            >
                              {SURFACE_CLASSIFICATIONS.map((s) => (
                                <option key={s} value={s}>
                                  {s}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>

                        <div className="grid grid-cols-4 gap-1.5">
                          <div>
                            <label htmlFor="tile-new-x" className="block text-[11px] text-slate-400 mb-1">
                              X
                            </label>
                            <input
                              id="tile-new-x"
                              type="number"
                              min={0}
                              value={newTileX}
                              onChange={(e) => setNewTileX(e.target.value)}
                              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs font-mono text-white"
                            />
                          </div>
                          <div>
                            <label htmlFor="tile-new-y" className="block text-[11px] text-slate-400 mb-1">
                              Y
                            </label>
                            <input
                              id="tile-new-y"
                              type="number"
                              min={0}
                              value={newTileY}
                              onChange={(e) => setNewTileY(e.target.value)}
                              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs font-mono text-white"
                            />
                          </div>
                          <div>
                            <label htmlFor="tile-new-w" className="block text-[11px] text-slate-400 mb-1">
                              W
                            </label>
                            <input
                              id="tile-new-w"
                              type="number"
                              min={1}
                              value={newTileW}
                              onChange={(e) => setNewTileW(e.target.value)}
                              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs font-mono text-white"
                            />
                          </div>
                          <div>
                            <label htmlFor="tile-new-h" className="block text-[11px] text-slate-400 mb-1">
                              H
                            </label>
                            <input
                              id="tile-new-h"
                              type="number"
                              min={1}
                              value={newTileH}
                              onChange={(e) => setNewTileH(e.target.value)}
                              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs font-mono text-white"
                            />
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <label className="inline-flex items-center gap-2 text-xs text-slate-300">
                            <input
                              type="checkbox"
                              checked={newTileWalkable}
                              onChange={(e) => setNewTileWalkable(e.target.checked)}
                              className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-950"
                            />
                            <span>Walkable</span>
                          </label>

                          <div className="flex items-center gap-1.5">
                            <label htmlFor="tile-new-tier" className="text-[11px] text-slate-400">
                              Elev Tier
                            </label>
                            <input
                              id="tile-new-tier"
                              type="number"
                              value={newTileElevTier}
                              onChange={(e) => setNewTileElevTier(e.target.value)}
                              className="w-16 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs font-mono text-white"
                            />
                          </div>

                          <button
                            type="button"
                            onClick={handleAddTile}
                            className="inline-flex items-center gap-1 rounded-lg border border-indigo-500/50 bg-indigo-600/20 px-3 py-1.5 text-xs font-medium text-indigo-200 hover:bg-indigo-600/40"
                          >
                            <Plus className="h-3.5 w-3.5" />
                            <span>Add Tile</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Selected Tile Editor */}
                    {selectedTile && !isViewingHistorical && (
                      <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2.5">
                        <h4 className="text-xs font-semibold text-white">
                          Selected Tile: <span className="font-mono">{selectedTile.tileId}</span>
                        </h4>
                        <div className="grid grid-cols-2 gap-2">
                          <select
                            aria-label="Selected tile category"
                            value={selectedTile.category}
                            onChange={(e) =>
                              handleUpdateSelectedTile({
                                category: e.target.value as TerrainTileCategory,
                              })
                            }
                            className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
                          >
                            {TERRAIN_CATEGORIES.map((c) => (
                              <option key={c} value={c}>
                                {c}
                              </option>
                            ))}
                          </select>
                          <select
                            aria-label="Selected tile surface"
                            value={selectedTile.surfaceClassification}
                            onChange={(e) =>
                              handleUpdateSelectedTile({
                                surfaceClassification: e.target
                                  .value as TerrainSurfaceClassification,
                              })
                            }
                            className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
                          >
                            {SURFACE_CLASSIFICATIONS.map((s) => (
                              <option key={s} value={s}>
                                {s}
                              </option>
                            ))}
                          </select>
                        </div>
                        <label className="inline-flex items-center gap-2 text-xs text-slate-300">
                          <input
                            type="checkbox"
                            checked={selectedTile.walkable}
                            onChange={(e) =>
                              handleUpdateSelectedTile({ walkable: e.target.checked })
                            }
                            className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-950"
                          />
                          <span>Tile is walkable</span>
                        </label>
                      </div>
                    )}

                    {/* Save Immutable Revision */}
                    <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2.5">
                      <label htmlFor="tset-rev-summary" className="block text-xs font-semibold text-white">
                        Save Immutable Revision
                      </label>
                      <input
                        id="tset-rev-summary"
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
                            ? `Branch Rev ${activeSet.currentRevision + 1} from Rev ${inspectedRevision.revisionNumber}`
                            : `Save Immutable Rev ${activeSet.currentRevision + 1}`}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
