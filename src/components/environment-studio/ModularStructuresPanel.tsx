import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  History,
  Plus,
  Save,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type {
  EnvironmentValidationIssue,
  ModularStructureCategory,
  ModularStructureDefRecord,
  ModularStructurePart,
  ModularStructurePartRole,
  ModularStructureRevision,
  StructureEntranceSocket,
} from '../../environment-studio/index.ts';
import type { PixelBuffer } from '../../pixel-editor/index.ts';
import type { RenderBand } from '../../spatial/index.ts';
import type { ArtworkCatalogItem, AssetVersionDetail } from '../artwork-studio/types.ts';
import { EnvironmentPreviewCanvas } from './EnvironmentPreviewCanvas.tsx';
import { LibraryAssetVersionPicker } from './LibraryAssetVersionPicker.tsx';

export interface ModularStructuresPanelProps {
  structures: ModularStructureDefRecord[];
  catalogItems: ArtworkCatalogItem[];
  versionsByAssetId: Record<string, AssetVersionDetail[]>;
  buffersBySha: Record<string, PixelBuffer | undefined>;
  onEnsureVersionsLoaded: (assetId: string) => Promise<AssetVersionDetail[]>;
  onEnsureBlobsLoaded: (shas: string[]) => Promise<void>;
  onReloadList: (preferId?: string | null) => Promise<void>;
}

const STRUCTURE_CATEGORIES: ModularStructureCategory[] = [
  'house',
  'shop',
  'inn',
  'bridge',
  'gate',
  'stairs',
  'custom',
];

const PART_ROLES: ModularStructurePartRole[] = [
  'foundation',
  'wall',
  'door',
  'window',
  'roof',
  'deck',
  'railing',
  'stairs',
  'decoration',
  'custom',
];

const RENDER_BANDS: RenderBand[] = [
  'ground_base',
  'ground_overlay',
  'y_sorted_actors',
  'overhead_canopy',
  'foreground_fx',
];

function defaultRenderBandForRole(role: ModularStructurePartRole): RenderBand {
  if (role === 'foundation' || role === 'deck') return 'ground_overlay';
  if (role === 'roof') return 'overhead_canopy';
  return 'y_sorted_actors';
}

interface StructureDraft {
  title: string;
  slug: string;
  category: ModularStructureCategory;
  description: string;
  footprintWidth: number;
  footprintHeight: number;
  elevationTier: number;
  elevationPx: number;
  parts: ModularStructurePart[];
  entranceSockets: StructureEntranceSocket[];
  notes: string;
}

export function ModularStructuresPanel({
  structures,
  catalogItems,
  versionsByAssetId,
  buffersBySha,
  onEnsureVersionsLoaded,
  onEnsureBlobsLoaded,
  onReloadList,
}: ModularStructuresPanelProps) {
  const [selectedId, setSelectedId] = useState<string | null>(
    structures[0]?.structureDefId ?? null,
  );
  const [inspectRevisionId, setInspectRevisionId] = useState<string | null>(null);
  const [draft, setDraft] = useState<StructureDraft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [selectedPartId, setSelectedPartId] = useState<string | null>(null);
  const [validation, setValidation] = useState<{
    valid: boolean;
    errors: EnvironmentValidationIssue[];
    warnings: EnvironmentValidationIssue[];
  } | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [createTitle, setCreateTitle] = useState('');
  const [createSlug, setCreateSlug] = useState('');
  const [createCat, setCreateCat] = useState<ModularStructureCategory>('house');
  const [createFootW, setCreateFootW] = useState('96');
  const [createFootH, setCreateFootH] = useState('96');

  // Add part form
  const [newPartId, setNewPartId] = useState('foundation_01');
  const [newPartLabel, setNewPartLabel] = useState('Stone Foundation');
  const [newPartRole, setNewPartRole] = useState<ModularStructurePartRole>('foundation');
  const [newPartAssetId, setNewPartAssetId] = useState(catalogItems[0]?.asset.assetId ?? '');
  const [newPartVersionId, setNewPartVersionId] = useState(
    catalogItems[0]?.preferredVersion?.versionId ?? '',
  );

  // Add socket form
  const [newSockId, setNewSockId] = useState('front_door');
  const [newSockLabel, setNewSockLabel] = useState('Front Entrance');
  const [newSockX, setNewSockX] = useState('32');
  const [newSockY, setNewSockY] = useState('80');

  const [revisionSummary, setRevisionSummary] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const activeStructure = useMemo(
    () => structures.find((s) => s.structureDefId === selectedId) ?? structures[0] ?? null,
    [structures, selectedId],
  );

  const inspectedRevision = useMemo(() => {
    if (!activeStructure) return null;
    return (
      (inspectRevisionId
        ? activeStructure.revisions.find((r) => r.revisionId === inspectRevisionId)
        : undefined) ??
      activeStructure.revisions.find((r) => r.revisionId === activeStructure.currentRevisionId) ??
      activeStructure.revisions[activeStructure.revisions.length - 1]
    );
  }, [activeStructure, inspectRevisionId]);

  const isViewingHistorical = Boolean(
    activeStructure &&
      inspectedRevision &&
      inspectedRevision.revisionId !== activeStructure.currentRevisionId,
  );

  const syncDraft = useCallback(
    (record: ModularStructureDefRecord, rev: ModularStructureRevision) => {
      setDraft({
        title: record.title,
        slug: record.slug,
        category: record.category,
        description: record.description,
        footprintWidth: rev.footprintWidth,
        footprintHeight: rev.footprintHeight,
        elevationTier: rev.elevation.elevationTier,
        elevationPx: rev.elevation.elevationPx,
        parts: rev.parts,
        entranceSockets: rev.entranceSockets,
        notes: rev.notes,
      });
      setSelectedPartId(rev.parts[0]?.partId ?? null);
      setDirty(false);
    },
    [],
  );

  useEffect(() => {
    if (!activeStructure) {
      setDraft(null);
      return;
    }
    const cur =
      activeStructure.revisions.find((r) => r.revisionId === activeStructure.currentRevisionId) ??
      activeStructure.revisions[activeStructure.revisions.length - 1];
    setInspectRevisionId(cur.revisionId);
    syncDraft(activeStructure, cur);
    setValidation(null);
  }, [activeStructure?.structureDefId, activeStructure?.currentRevisionId]);

  useEffect(() => {
    const shas = new Set<string>();
    for (const p of draft?.parts ?? []) {
      shas.add(p.sourceAsset.sourceBlobSha256);
    }
    for (const p of inspectedRevision?.parts ?? []) {
      shas.add(p.sourceAsset.sourceBlobSha256);
    }
    if (shas.size > 0) {
      void onEnsureBlobsLoaded(Array.from(shas));
    }
  }, [draft?.parts, inspectedRevision, onEnsureBlobsLoaded]);

  useEffect(() => {
    if (!newPartAssetId && catalogItems[0]) {
      setNewPartAssetId(catalogItems[0].asset.assetId);
      setNewPartVersionId(catalogItems[0].preferredVersion?.versionId ?? '');
    }
  }, [catalogItems, newPartAssetId]);

  const previewRevision: ModularStructureRevision | null = useMemo(() => {
    if (!draft || !inspectedRevision) return null;
    if (isViewingHistorical) return inspectedRevision;
    return {
      ...inspectedRevision,
      footprintWidth: draft.footprintWidth,
      footprintHeight: draft.footprintHeight,
      elevation: {
        ...inspectedRevision.elevation,
        elevationTier: draft.elevationTier,
        elevationPx: draft.elevationPx,
      },
      parts: draft.parts,
      entranceSockets: draft.entranceSockets,
      notes: draft.notes,
    };
  }, [draft, inspectedRevision, isViewingHistorical]);

  const selectedPart = useMemo(() => {
    const list = isViewingHistorical ? inspectedRevision?.parts : draft?.parts;
    return list?.find((p) => p.partId === selectedPartId) ?? null;
  }, [isViewingHistorical, inspectedRevision, draft, selectedPartId]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!createTitle.trim()) {
      setError('Structure title is required.');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/environment/structures', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: createTitle.trim(),
          slug: createSlug.trim() || undefined,
          category: createCat,
          footprintWidth: Math.max(16, Number(createFootW) || 96),
          footprintHeight: Math.max(16, Number(createFootH) || 96),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data?.error?.message ?? 'Unable to create modular structure definition.');
        return;
      }
      setShowCreate(false);
      setCreateTitle('');
      setCreateSlug('');
      setSelectedId(data.structureDef.structureDefId);
      setValidation(data.validation);
      setNotice(`Created modular structure "${data.structureDef.title}" (rev 1).`);
      await onReloadList(data.structureDef.structureDefId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error creating modular structure.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddPart = async () => {
    if (!draft || isViewingHistorical) return;
    setError(null);
    const id = newPartId.trim();
    if (!id) {
      setError('Part ID cannot be empty.');
      return;
    }
    if (draft.parts.some((p) => p.partId === id)) {
      setError(`Duplicate partId "${id}" within structure.`);
      return;
    }
    if (!newPartAssetId) {
      setError('Select a Library asset for the new structure part.');
      return;
    }

    setBusy(true);
    try {
      const res = await fetch('/api/environment/resolve-asset-ref', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assetId: newPartAssetId,
          versionId: newPartVersionId || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data?.error?.message ?? 'Unable to resolve Library asset for structure part.');
        return;
      }

      const ref = data.assetRef;
      const now = new Date().toISOString();
      const part: ModularStructurePart = {
        partId: id,
        label: newPartLabel.trim() || id,
        role: newPartRole,
        customRoleLabel: null,
        sourceAsset: ref,
        localX: 0,
        localY: 0,
        localDepthOffset: newPartRole === 'foundation' ? -16 : 0,
        renderBand: defaultRenderBandForRole(newPartRole),
        elevationTierOffset: 0,
        collisionOverride: null,
        overlapBehavior:
          newPartRole === 'roof'
            ? { fadeOnActorOverlap: true, fadedOpacity: 0.35, overlapZoneRect: null }
            : null,
        visibleByDefault: true,
        provenance: {
          authorId: 'studio-local-user',
          recordedAt: now,
          assetId: ref.assetId,
          versionId: ref.versionId,
          sourceBlobSha256: ref.sourceBlobSha256,
          notes: '',
        },
        notes: '',
      };

      setDraft({ ...draft, parts: [...draft.parts, part] });
      setSelectedPartId(id);
      setDirty(true);
      await onEnsureBlobsLoaded([ref.sourceBlobSha256]);
      setNewPartId(`part_${draft.parts.length + 2}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error resolving part asset.');
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateSelectedPart = (patch: Partial<ModularStructurePart>) => {
    if (!draft || !selectedPartId || isViewingHistorical) return;
    setDraft({
      ...draft,
      parts: draft.parts.map((p) => (p.partId === selectedPartId ? { ...p, ...patch } : p)),
    });
    setDirty(true);
  };

  const handleDeletePart = (partId: string) => {
    if (!draft || isViewingHistorical) return;
    const next = draft.parts.filter((p) => p.partId !== partId);
    setDraft({ ...draft, parts: next });
    if (selectedPartId === partId) {
      setSelectedPartId(next[0]?.partId ?? null);
    }
    setDirty(true);
  };

  const handleAddSocket = () => {
    if (!draft || isViewingHistorical) return;
    const id = newSockId.trim();
    if (!id) {
      setError('Entrance socket ID cannot be empty.');
      return;
    }
    if (draft.entranceSockets.some((s) => s.socketId === id)) {
      setError(`Duplicate socketId "${id}" within structure.`);
      return;
    }
    const socket: StructureEntranceSocket = {
      socketId: id,
      label: newSockLabel.trim() || id,
      localX: Number(newSockX) || 0,
      localY: Number(newSockY) || 0,
      facingDirection: 'S',
      width: 32,
      height: 24,
      notes: '',
    };
    setDraft({ ...draft, entranceSockets: [...draft.entranceSockets, socket] });
    setDirty(true);
    setNewSockId(`socket_${draft.entranceSockets.length + 2}`);
  };

  const handleSaveRevision = async () => {
    if (!activeStructure || !draft || !inspectedRevision) return;
    setError(null);
    setNotice(null);
    if (!revisionSummary.trim()) {
      setError('Enter a non-empty revision summary before saving an immutable revision.');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(
        `/api/environment/structures/${encodeURIComponent(activeStructure.structureDefId)}/revisions`,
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
            footprintWidth: draft.footprintWidth,
            footprintHeight: draft.footprintHeight,
            elevation: {
              elevationTier: draft.elevationTier,
              elevationPx: draft.elevationPx,
              walkableSurfaceElevationPx: null,
              blocksUnderneath: false,
            },
            parts: draft.parts,
            entranceSockets: draft.entranceSockets,
            notes: draft.notes,
          }),
        },
      );
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data?.error?.message ?? 'Unable to save structure revision.');
        return;
      }
      setRevisionSummary('');
      setDirty(false);
      setValidation(data.validation);
      setNotice(`Saved immutable revision Rev ${data.revision.revisionNumber}.`);
      await onReloadList(activeStructure.structureDefId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error saving structure revision.');
    } finally {
      setBusy(false);
    }
  };

  const handleValidate = async () => {
    if (!activeStructure || !inspectedRevision) return;
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(
        `/api/environment/structures/${encodeURIComponent(activeStructure.structureDefId)}/validate`,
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
      setError(err instanceof Error ? err.message : 'Network error validating structure.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-white">Modular Structure Definitions</h2>
          <p className="text-xs text-slate-400">
            Assemble non-flattened houses, shops, bridges, and gates from independently referenced
            Library parts with per-part depth offsets, collision overrides, and roof-fade rules.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowCreate((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-500 whitespace-nowrap shrink-0"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>New Modular Structure</span>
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
          <h3 className="text-sm font-semibold text-white">Create Modular Structure</h3>
          <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
            <div>
              <label htmlFor="mstr-create-title" className="block text-xs text-slate-300 mb-1">
                Title
              </label>
              <input
                id="mstr-create-title"
                type="text"
                value={createTitle}
                onChange={(e) => setCreateTitle(e.target.value)}
                placeholder="Riverside Cottage"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              />
            </div>
            <div>
              <label htmlFor="mstr-create-slug" className="block text-xs text-slate-300 mb-1">
                Unique Slug (optional)
              </label>
              <input
                id="mstr-create-slug"
                type="text"
                value={createSlug}
                onChange={(e) => setCreateSlug(e.target.value)}
                placeholder="riverside-cottage"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-mono text-white"
              />
            </div>
            <div>
              <label htmlFor="mstr-create-cat" className="block text-xs text-slate-300 mb-1">
                Category
              </label>
              <select
                id="mstr-create-cat"
                value={createCat}
                onChange={(e) => setCreateCat(e.target.value as ModularStructureCategory)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
              >
                {STRUCTURE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="mstr-create-fw" className="block text-xs text-slate-300 mb-1">
                Footprint W
              </label>
              <input
                id="mstr-create-fw"
                type="number"
                min={16}
                value={createFootW}
                onChange={(e) => setCreateFootW(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-mono text-white"
              />
            </div>
            <div>
              <label htmlFor="mstr-create-fh" className="block text-xs text-slate-300 mb-1">
                Footprint H
              </label>
              <input
                id="mstr-create-fh"
                type="number"
                min={16}
                value={createFootH}
                onChange={(e) => setCreateFootH(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-mono text-white"
              />
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              Create Structure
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
            <span className="font-medium text-slate-200">Registered Structures</span>
            <span className="font-mono tabular-nums">{structures.length}</span>
          </div>

          {structures.length === 0 ? (
            <p className="text-xs text-slate-400 py-4">
              No modular structures defined yet. Create a house, shop, or bridge to compose
              independent parts.
            </p>
          ) : (
            <ul className="space-y-1.5">
              {structures.map((item) => {
                const active = activeStructure?.structureDefId === item.structureDefId;
                const cur =
                  item.revisions.find((r) => r.revisionId === item.currentRevisionId) ??
                  item.revisions[item.revisions.length - 1];
                return (
                  <li key={item.structureDefId}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedId(item.structureDefId);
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
                        <span>{cur.parts.length} parts</span>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>

        <div className="lg:col-span-9 space-y-5">
          {!activeStructure || !draft || !inspectedRevision || !previewRevision ? (
            <div className="rounded-xl border border-slate-800 bg-[#111723] p-8 text-center text-xs text-slate-400">
              Select or create a Modular Structure Definition to compose non-flattened foundation,
              wall, door, window, roof, deck, and railing parts.
            </div>
          ) : (
            <div className="rounded-xl border border-slate-800 bg-[#111723] p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-800 pb-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Building2 className="h-4 w-4 text-indigo-400" />
                    <h3 className="text-base font-semibold text-white">{activeStructure.title}</h3>
                    {dirty && (
                      <span className="text-[11px] font-medium text-amber-300">
                        · Unsaved changes
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] font-mono tabular-nums text-slate-400">
                    {activeStructure.structureDefId} · slug: {activeStructure.slug} · Rev{' '}
                    {inspectedRevision.revisionNumber}/{activeStructure.revisions.length} ·{' '}
                    {inspectedRevision.parts.length} parts ·{' '}
                    {inspectedRevision.entranceSockets.length} entrance sockets
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1.5 text-xs">
                    <History className="h-3.5 w-3.5 text-slate-400" />
                    <select
                      aria-label="Inspect Structure Revision"
                      value={inspectedRevision.revisionId}
                      onChange={(e) => {
                        const target = activeStructure.revisions.find(
                          (r) => r.revisionId === e.target.value,
                        );
                        setInspectRevisionId(e.target.value);
                        if (target) syncDraft(activeStructure, target);
                        setValidation(null);
                      }}
                      className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs font-mono text-white"
                    >
                      {activeStructure.revisions.map((rev) => (
                        <option key={rev.revisionId} value={rev.revisionId}>
                          Rev {rev.revisionNumber}
                          {rev.revisionId === activeStructure.currentRevisionId
                            ? ' (Current)'
                            : ''}{' '}
                          · {rev.parts.length} parts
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
                      const cur = activeStructure.revisions.find(
                        (r) => r.revisionId === activeStructure.currentRevisionId,
                      );
                      if (cur) {
                        setInspectRevisionId(cur.revisionId);
                        syncDraft(activeStructure, cur);
                      }
                    }}
                    className="rounded-md border border-amber-400/40 bg-amber-900/40 px-2.5 py-1 font-medium text-amber-100"
                  >
                    Return to Current Rev {activeStructure.currentRevision}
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
                        ? 'Modular structure passed part provenance, SHA-256, and spatial checks.'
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
                    mode="structure_assembly"
                    revision={previewRevision}
                    selectedPartId={selectedPartId}
                    buffersBySha={buffersBySha}
                  />

                  {/* Parts List */}
                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-2">
                    <div className="flex items-center justify-between text-xs text-slate-300">
                      <span className="font-semibold">
                        Independent Parts ({previewRevision.parts.length})
                      </span>
                      <span className="text-[11px] text-slate-400">
                        Sorted deterministically via src/spatial
                      </span>
                    </div>

                    {previewRevision.parts.length === 0 ? (
                      <p className="text-xs text-slate-400 py-2">
                        No parts added yet. Add separate foundation, wall, door, roof, deck, or
                        railing parts.
                      </p>
                    ) : (
                      <div className="max-h-56 overflow-y-auto divide-y divide-slate-800/80">
                        {previewRevision.parts.map((part) => (
                          <div
                            key={part.partId}
                            onClick={() => setSelectedPartId(part.partId)}
                            className={`flex items-center justify-between gap-2 py-2 px-2 rounded cursor-pointer text-xs ${
                              selectedPartId === part.partId
                                ? 'bg-indigo-950/40 text-white'
                                : 'text-slate-300 hover:bg-slate-900/60'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="font-medium truncate">
                                {part.label}{' '}
                                <span className="font-mono text-[11px] text-slate-400">
                                  ({part.role} · {part.partId})
                                </span>
                              </div>
                              <div className="font-mono tabular-nums text-[11px] text-slate-400">
                                pos ({part.localX},{part.localY}) · depth {part.localDepthOffset} ·{' '}
                                {part.renderBand} · asset{' '}
                                {part.sourceAsset.assetSlug ?? part.sourceAsset.assetId}
                              </div>
                            </div>
                            {!isViewingHistorical && (
                              <button
                                type="button"
                                aria-label={`Remove part ${part.partId}`}
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  handleDeletePart(part.partId);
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

                <div className="xl:col-span-6 space-y-4">
                  {/* Add Part */}
                  {!isViewingHistorical && (
                    <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
                      <h4 className="text-xs font-semibold text-white">Add Modular Part</h4>
                      <div className="grid grid-cols-3 gap-2">
                        <div>
                          <label htmlFor="mstr-part-id" className="block text-[11px] text-slate-400 mb-1">
                            Part ID
                          </label>
                          <input
                            id="mstr-part-id"
                            type="text"
                            value={newPartId}
                            onChange={(e) => setNewPartId(e.target.value)}
                            className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs font-mono text-white"
                          />
                        </div>
                        <div>
                          <label htmlFor="mstr-part-label" className="block text-[11px] text-slate-400 mb-1">
                            Label
                          </label>
                          <input
                            id="mstr-part-label"
                            type="text"
                            value={newPartLabel}
                            onChange={(e) => setNewPartLabel(e.target.value)}
                            className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white"
                          />
                        </div>
                        <div>
                          <label htmlFor="mstr-part-role" className="block text-[11px] text-slate-400 mb-1">
                            Role
                          </label>
                          <select
                            id="mstr-part-role"
                            value={newPartRole}
                            onChange={(e) =>
                              setNewPartRole(e.target.value as ModularStructurePartRole)
                            }
                            className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white"
                          >
                            {PART_ROLES.map((r) => (
                              <option key={r} value={r}>
                                {r}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <LibraryAssetVersionPicker
                        idPrefix="mstr-part"
                        label="Part Library Asset & Version"
                        catalogItems={catalogItems}
                        selectedAssetId={newPartAssetId}
                        selectedVersionId={newPartVersionId}
                        versionsByAssetId={versionsByAssetId}
                        onEnsureVersionsLoaded={onEnsureVersionsLoaded}
                        onChange={(assetId, versionId) => {
                          setNewPartAssetId(assetId);
                          setNewPartVersionId(versionId);
                        }}
                      />

                      <button
                        type="button"
                        onClick={() => void handleAddPart()}
                        disabled={busy}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/50 bg-indigo-600/20 px-3 py-1.5 text-xs font-medium text-indigo-200 hover:bg-indigo-600/40"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>Add Part to Structure</span>
                      </button>
                    </div>
                  )}

                  {/* Selected Part Inspector */}
                  {selectedPart && !isViewingHistorical && (
                    <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
                      <h4 className="text-xs font-semibold text-white">
                        Edit Part: <span className="font-mono">{selectedPart.partId}</span>
                      </h4>

                      <div className="grid grid-cols-4 gap-2">
                        <div>
                          <label htmlFor="part-lx" className="block text-[11px] text-slate-400 mb-1">
                            Local X
                          </label>
                          <input
                            id="part-lx"
                            type="number"
                            value={selectedPart.localX}
                            onChange={(e) =>
                              handleUpdateSelectedPart({ localX: Number(e.target.value) || 0 })
                            }
                            className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs font-mono text-white"
                          />
                        </div>
                        <div>
                          <label htmlFor="part-ly" className="block text-[11px] text-slate-400 mb-1">
                            Local Y
                          </label>
                          <input
                            id="part-ly"
                            type="number"
                            value={selectedPart.localY}
                            onChange={(e) =>
                              handleUpdateSelectedPart({ localY: Number(e.target.value) || 0 })
                            }
                            className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs font-mono text-white"
                          />
                        </div>
                        <div>
                          <label htmlFor="part-depth" className="block text-[11px] text-slate-400 mb-1">
                            Depth Off
                          </label>
                          <input
                            id="part-depth"
                            type="number"
                            value={selectedPart.localDepthOffset}
                            onChange={(e) =>
                              handleUpdateSelectedPart({
                                localDepthOffset: Number(e.target.value) || 0,
                              })
                            }
                            className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs font-mono text-white"
                          />
                        </div>
                        <div>
                          <label htmlFor="part-tier" className="block text-[11px] text-slate-400 mb-1">
                            Tier Off
                          </label>
                          <input
                            id="part-tier"
                            type="number"
                            value={selectedPart.elevationTierOffset}
                            onChange={(e) =>
                              handleUpdateSelectedPart({
                                elevationTierOffset: Math.trunc(Number(e.target.value) || 0),
                              })
                            }
                            className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs font-mono text-white"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label htmlFor="part-band" className="block text-[11px] text-slate-400 mb-1">
                            Render Band
                          </label>
                          <select
                            id="part-band"
                            value={selectedPart.renderBand}
                            onChange={(e) =>
                              handleUpdateSelectedPart({
                                renderBand: e.target.value as RenderBand,
                              })
                            }
                            className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white"
                          >
                            {RENDER_BANDS.map((b) => (
                              <option key={b} value={b}>
                                {b}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label htmlFor="part-col" className="block text-[11px] text-slate-400 mb-1">
                            Collision Override
                          </label>
                          <select
                            id="part-col"
                            value={selectedPart.collisionOverride?.shape ?? 'inherit'}
                            onChange={(e) => {
                              const mode = e.target.value;
                              if (mode === 'inherit') {
                                handleUpdateSelectedPart({ collisionOverride: null });
                              } else if (mode === 'none') {
                                handleUpdateSelectedPart({ collisionOverride: { shape: 'none' } });
                              } else if (mode === 'rect') {
                                handleUpdateSelectedPart({
                                  collisionOverride: {
                                    shape: 'rect',
                                    offsetX: 0,
                                    offsetY: 0,
                                    width: 32,
                                    height: 16,
                                  },
                                });
                              } else {
                                handleUpdateSelectedPart({
                                  collisionOverride: {
                                    shape: 'circle',
                                    offsetX: 16,
                                    offsetY: 16,
                                    radius: 12,
                                  },
                                });
                              }
                            }}
                            className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white"
                          >
                            <option value="inherit">None / Default</option>
                            <option value="none">Explicit None</option>
                            <option value="rect">Rect Override</option>
                            <option value="circle">Circle Override</option>
                          </select>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-4">
                        <label className="inline-flex items-center gap-2 text-xs text-slate-300">
                          <input
                            type="checkbox"
                            checked={Boolean(selectedPart.overlapBehavior?.fadeOnActorOverlap)}
                            onChange={(e) =>
                              handleUpdateSelectedPart({
                                overlapBehavior: e.target.checked
                                  ? {
                                      fadeOnActorOverlap: true,
                                      fadedOpacity: 0.35,
                                      overlapZoneRect: null,
                                    }
                                  : {
                                      fadeOnActorOverlap: false,
                                      fadedOpacity: 1,
                                      overlapZoneRect: null,
                                    },
                              })
                            }
                            className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-950"
                          />
                          <span>Fade roof/part on actor overlap</span>
                        </label>
                      </div>
                    </div>
                  )}

                  {/* Entrance Sockets */}
                  {!isViewingHistorical && (
                    <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <h4 className="text-xs font-semibold text-white">
                          Entrance Sockets ({draft.entranceSockets.length})
                        </h4>
                        <span className="text-[11px] text-slate-400">Metadata only</span>
                      </div>
                      <div className="grid grid-cols-4 gap-1.5">
                        <input
                          aria-label="Entrance socket ID"
                          type="text"
                          value={newSockId}
                          onChange={(e) => setNewSockId(e.target.value)}
                          placeholder="front_door"
                          className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs font-mono text-white"
                        />
                        <input
                          aria-label="Entrance socket label"
                          type="text"
                          value={newSockLabel}
                          onChange={(e) => setNewSockLabel(e.target.value)}
                          placeholder="Door"
                          className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-white"
                        />
                        <input
                          aria-label="Entrance socket X"
                          type="number"
                          value={newSockX}
                          onChange={(e) => setNewSockX(e.target.value)}
                          className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs font-mono text-white"
                        />
                        <input
                          aria-label="Entrance socket Y"
                          type="number"
                          value={newSockY}
                          onChange={(e) => setNewSockY(e.target.value)}
                          className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs font-mono text-white"
                        />
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={handleAddSocket}
                          className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-800"
                        >
                          <Plus className="h-3 w-3" />
                          <span>Add Entrance Socket</span>
                        </button>
                        {draft.entranceSockets.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setDraft({
                                ...draft,
                                entranceSockets: draft.entranceSockets.slice(0, -1),
                              });
                              setDirty(true);
                            }}
                            className="text-[11px] text-rose-300 hover:text-rose-200"
                          >
                            Remove Last
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Save Immutable Revision */}
                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2.5">
                    <label htmlFor="mstr-rev-summary" className="block text-xs font-semibold text-white">
                      Save Immutable Revision
                    </label>
                    <input
                      id="mstr-rev-summary"
                      type="text"
                      value={revisionSummary}
                      onChange={(e) => setRevisionSummary(e.target.value)}
                      placeholder="Describe structural/part changes..."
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
                          ? `Branch Rev ${activeStructure.currentRevision + 1} from Rev ${inspectedRevision.revisionNumber}`
                          : `Save Immutable Rev ${activeStructure.currentRevision + 1}`}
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
