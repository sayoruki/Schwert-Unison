import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Brush, CheckCircle2, CopyPlus, Layers } from 'lucide-react';
import {
  type ArtworkBrowserFilter,
  type ArtworkCatalogItem,
  type ArtworkCategory,
  filterAndSortArtworkCatalog,
  formatCategoryDisplayLabel,
} from '../../artwork-studio/index.ts';
import type { AlphaProfile, AssetKind } from '../../contracts/common.ts';
import {
  type PixelEditorAssetContext,
  type PixelEditorSavePayload,
  decodePngBlobToPixelBuffer,
  uint8ArrayToBase64,
} from '../../pixel-editor/index.ts';
import { PixelEditor } from '../PixelEditor.tsx';
import { ArtworkBrowser } from './ArtworkBrowser.tsx';
import { ArtworkCreateImportPanel, type CreateImportTab } from './ArtworkCreateImportPanel.tsx';
import { ArtworkInspector } from './ArtworkInspector.tsx';
import { ArtworkMetadataPanel } from './ArtworkMetadataPanel.tsx';
import { ArtworkVersionHistory } from './ArtworkVersionHistory.tsx';
import type {
  ArtworkDetailsPayload,
  AssetVersionDetail,
  CatalogResponsePayload,
  ProvenanceReportPayload,
} from './types.ts';

interface ApiErrorPayload {
  ok: false;
  error?: { code?: string; message?: string };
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

interface PendingCreateMetadata {
  displayName: string;
  description: string;
  sourceAttribution: string;
  tags: string[];
}

interface ActiveEditorSession {
  sessionId: string;
  width: number;
  height: number;
  initialPixels?: Uint8ClampedArray;
  sourceAlphaProfile: AlphaProfile;
  context: PixelEditorAssetContext;
  pendingCreateMeta?: PendingCreateMetadata;
}

export interface ArtworkStudioProps {
  createPanelTrigger?: { tab: CreateImportTab; nonce: number } | null;
  libraryRefreshSignal?: number;
  onLibraryMutated?: () => void;
  onOpenAssetInLayerStudio?: (assetId: string, versionId: string) => void;
}

export function ArtworkStudio({
  createPanelTrigger,
  libraryRefreshSignal = 0,
  onLibraryMutated,
  onOpenAssetInLayerStudio,
}: ArtworkStudioProps) {
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [catalogItems, setCatalogItems] = useState<ArtworkCatalogItem[]>([]);
  const [categories, setCategories] = useState<ArtworkCategory[]>([]);
  const [availableTags, setAvailableTags] = useState<string[]>([]);

  const [filter, setFilter] = useState<ArtworkBrowserFilter>({
    search: '',
    category: 'all',
    tag: 'all',
    originFilter: 'all',
    sort: 'updated_desc',
  });

  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [selectedDetails, setSelectedDetails] = useState<ArtworkDetailsPayload | null>(null);
  const [inspectedVersionId, setInspectedVersionId] = useState<string | null>(null);
  const [provenance, setProvenance] = useState<ProvenanceReportPayload | null>(null);
  const [provenanceLoading, setProvenanceLoading] = useState(false);

  const [metaSaving, setMetaSaving] = useState(false);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [metaSuccess, setMetaSuccess] = useState<string | null>(null);

  const [createTabOpen, setCreateTabOpen] = useState<CreateImportTab | null>(null);
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [editorSession, setEditorSession] = useState<ActiveEditorSession | null>(null);
  const [editorDirty, setEditorDirty] = useState(false);
  const [editorSaving, setEditorSaving] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [studioNotice, setStudioNotice] = useState<string | null>(null);

  const [pendingSwitchAction, setPendingSwitchAction] = useState<{
    label: string;
    run: () => void;
  } | null>(null);

  const loadCatalog = useCallback(async (preferredSelectId?: string | null) => {
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      const res = await fetch('/api/library/artwork/catalog');
      const payload = await readJsonSafely<CatalogResponsePayload>(res);
      if (!res.ok || !payload.ok) {
        setCatalogError(
          !payload.ok && payload.error?.message
            ? payload.error.message
            : 'Unable to load Artwork Studio catalog.',
        );
        return;
      }
      setCatalogItems(payload.items);
      setCategories(payload.categories);
      setAvailableTags(payload.availableTags);

      setSelectedAssetId((prev) => {
        if (preferredSelectId && payload.items.some((i) => i.asset.assetId === preferredSelectId)) {
          return preferredSelectId;
        }
        if (prev && payload.items.some((i) => i.asset.assetId === prev)) {
          return prev;
        }
        return payload.items[0]?.asset.assetId ?? null;
      });
    } catch (err) {
      setCatalogError(err instanceof Error ? err.message : 'Network error loading catalog.');
    } finally {
      setCatalogLoading(false);
    }
  }, []);

  const loadAssetDetails = useCallback(async (assetId: string, keepVersionId?: string | null) => {
    setDetailsLoading(true);
    setDetailsError(null);
    setProvenanceLoading(true);
    setMetaError(null);
    setMetaSuccess(null);

    try {
      const [detailRes, provRes] = await Promise.all([
        fetch(`/api/library/assets/${encodeURIComponent(assetId)}`),
        fetch(`/api/library/assets/${encodeURIComponent(assetId)}/provenance`),
      ]);
      const detailPayload = await readJsonSafely<{ ok: true } & ArtworkDetailsPayload>(detailRes);
      if (!detailRes.ok || !detailPayload.ok) {
        setDetailsError(
          !detailPayload.ok && detailPayload.error?.message
            ? detailPayload.error.message
            : `Unable to load asset "${assetId}".`,
        );
        setSelectedDetails(null);
        return;
      }

      setSelectedDetails(detailPayload);
      const nextInspected =
        (keepVersionId &&
          detailPayload.versions.some((v) => v.versionId === keepVersionId) &&
          keepVersionId) ||
        detailPayload.preferredVersion?.versionId ||
        detailPayload.latestVersion?.versionId ||
        null;
      setInspectedVersionId(nextInspected);

      const provPayload = await readJsonSafely<{ ok: true; provenance: ProvenanceReportPayload }>(
        provRes,
      );
      if (provRes.ok && provPayload.ok) {
        setProvenance(provPayload.provenance);
      } else {
        setProvenance(null);
      }
    } catch (err) {
      setDetailsError(err instanceof Error ? err.message : 'Network error loading asset details.');
    } finally {
      setDetailsLoading(false);
      setProvenanceLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog, libraryRefreshSignal]);

  useEffect(() => {
    if (selectedAssetId) {
      void loadAssetDetails(selectedAssetId);
    } else {
      setSelectedDetails(null);
      setProvenance(null);
    }
  }, [selectedAssetId, loadAssetDetails]);

  useEffect(() => {
    if (createPanelTrigger) {
      setCreateError(null);
      setCreateTabOpen(createPanelTrigger.tab);
    }
  }, [createPanelTrigger]);

  const filteredItems = useMemo(
    () => filterAndSortArtworkCatalog(catalogItems, filter),
    [catalogItems, filter],
  );

  const guardUnsavedEditor = (label: string, action: () => void) => {
    if (editorSession && editorDirty) {
      setPendingSwitchAction({ label, run: action });
      return;
    }
    action();
  };

  const launchEditorForAssetVersion = async (
    asset: ArtworkDetailsPayload['asset'],
    version: AssetVersionDetail,
    displayName?: string,
  ) => {
    setEditorError(null);
    setStudioNotice(null);
    try {
      const res = await fetch(
        `/api/library/blobs/${encodeURIComponent(version.versionRelationships.sourceBlobSha256)}`,
      );
      if (!res.ok) {
        setEditorError('Unable to load PNG artwork blob for Pixel Editor.');
        return;
      }
      const blob = await res.blob();
      const decoded = await decodePngBlobToPixelBuffer(blob);
      setCreateTabOpen(null);
      setEditorDirty(false);
      setPendingSwitchAction(null);
      setEditorSession({
        sessionId: crypto.randomUUID(),
        width: decoded.width,
        height: decoded.height,
        initialPixels: decoded.data,
        sourceAlphaProfile: version.alphaProfile,
        context: {
          mode: 'existing_version',
          assetId: asset.assetId,
          slug: displayName ? `${displayName} (${asset.slug})` : asset.slug,
          versionId: version.versionId,
          semver: version.semver,
          assetKind: asset.assetKind,
          logicalCategory: asset.logicalCategory,
          sourceFileOriginalName: version.versionRelationships.sourceFileOriginalName,
        },
      });
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : 'Unable to decode PNG artwork.');
    }
  };

  const handleOpenLibraryAssetById = async (assetId: string) => {
    const res = await fetch(`/api/library/assets/${encodeURIComponent(assetId)}`);
    const payload = await readJsonSafely<{ ok: true } & ArtworkDetailsPayload>(res);
    if (!res.ok || !payload.ok) {
      setCreateError(
        !payload.ok && payload.error?.message ? payload.error.message : 'Unable to load source asset.',
      );
      return;
    }
    const ver = payload.preferredVersion ?? payload.latestVersion;
    if (!ver) {
      setCreateError('Selected asset has no editable version.');
      return;
    }
    setSelectedAssetId(payload.asset.assetId);
    await launchEditorForAssetVersion(
      payload.asset,
      ver,
      payload.descriptiveMetadata?.displayName,
    );
  };

  const handleCreateCustomCategory = async (input: {
    label: string;
    defaultAssetKind: ArtworkCategory['defaultAssetKind'];
    description: string;
  }): Promise<boolean> => {
    try {
      const res = await fetch('/api/library/artwork/categories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const payload = await readJsonSafely<{
        ok: true;
        category: ArtworkCategory;
        categories: ArtworkCategory[];
      }>(res);
      if (!res.ok || !payload.ok) {
        setCatalogError(
          !payload.ok && payload.error?.message
            ? payload.error.message
            : 'Unable to save custom category.',
        );
        return false;
      }
      setCategories(payload.categories);
      setStudioNotice(`Added custom category "${payload.category.label}".`);
      return true;
    } catch (err) {
      setCatalogError(err instanceof Error ? err.message : 'Unable to save custom category.');
      return false;
    }
  };

  const handleImportPngSaveDirect = async (input: {
    displayName: string;
    slug: string;
    assetKind: AssetKind;
    logicalCategory: string;
    tags: string[];
    description: string;
    sourceAttribution: string;
    notes?: string;
    alphaProfile: AlphaProfile;
    sourceFileOriginalName: string;
    pngBytes: Uint8Array;
  }): Promise<boolean> => {
    setCreateBusy(true);
    setCreateError(null);
    setStudioNotice(null);
    try {
      const res = await fetch('/api/library/assets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: input.slug,
          assetKind: input.assetKind,
          logicalCategory: input.logicalCategory,
          pngBase64: uint8ArrayToBase64(input.pngBytes),
          alphaProfile: input.alphaProfile,
          sourceFileOriginalName: input.sourceFileOriginalName,
          tags: input.tags,
          notes: input.notes,
          displayName: input.displayName,
          description: input.description,
          sourceAttribution: input.sourceAttribution,
        }),
      });
      const payload = await readJsonSafely<{
        ok: true;
        asset: { assetId: string; slug: string };
        version: { semver: string };
      }>(res);
      if (!res.ok || !payload.ok) {
        setCreateError(
          !payload.ok && payload.error?.message ? payload.error.message : 'Failed to import PNG.',
        );
        return false;
      }

      setCreateTabOpen(null);
      setStudioNotice(
        `Imported "${input.displayName}" (${payload.asset.slug}) as immutable ORIGINAL v${payload.version.semver}.`,
      );
      await loadCatalog(payload.asset.assetId);
      await loadAssetDetails(payload.asset.assetId);
      onLibraryMutated?.();
      return true;
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Network error importing PNG.');
      return false;
    } finally {
      setCreateBusy(false);
    }
  };

  const handleCreateStandaloneFromLibrary = async (input: {
    sourceAssetId: string;
    sourceVersionId: string;
    displayName: string;
    slug: string;
    assetKind: AssetKind;
    logicalCategory: string;
    tags: string[];
    description: string;
    sourceAttribution: string;
    alphaProfile: AlphaProfile;
    notes?: string;
  }): Promise<boolean> => {
    setCreateBusy(true);
    setCreateError(null);
    setStudioNotice(null);
    try {
      const res = await fetch('/api/library/assets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: input.slug,
          assetKind: input.assetKind,
          logicalCategory: input.logicalCategory,
          alphaProfile: input.alphaProfile,
          tags: input.tags,
          notes: input.notes ?? `Branched from ${input.sourceAssetId}:${input.sourceVersionId}`,
          displayName: input.displayName,
          description: input.description,
          sourceAttribution: input.sourceAttribution,
          sourceAssetRef: {
            assetId: input.sourceAssetId,
            versionId: input.sourceVersionId,
          },
        }),
      });
      const payload = await readJsonSafely<{
        ok: true;
        asset: { assetId: string; slug: string };
        version: { semver: string };
      }>(res);
      if (!res.ok || !payload.ok) {
        setCreateError(
          !payload.ok && payload.error?.message
            ? payload.error.message
            : 'Unable to create standalone asset from Library source.',
        );
        return false;
      }

      setCreateTabOpen(null);
      setStudioNotice(
        `Created standalone artwork "${input.displayName}" (${payload.asset.slug}) referencing source ${input.sourceAssetId}.`,
      );
      await loadCatalog(payload.asset.assetId);
      await loadAssetDetails(payload.asset.assetId);
      onLibraryMutated?.();
      return true;
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Network error creating asset.');
      return false;
    } finally {
      setCreateBusy(false);
    }
  };

  const handleSaveMetadata = async (updates: {
    displayName: string;
    slug: string;
    assetKind: AssetKind;
    logicalCategory: string;
    tags: string[];
    description: string;
    sourceAttribution: string;
    customMetadata: Record<string, string>;
  }): Promise<boolean> => {
    if (!selectedDetails) return false;
    setMetaSaving(true);
    setMetaError(null);
    setMetaSuccess(null);
    try {
      const res = await fetch(
        `/api/library/assets/${encodeURIComponent(selectedDetails.asset.assetId)}/metadata`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(updates),
        },
      );
      const payload = await readJsonSafely<{
        ok: true;
        asset: ArtworkDetailsPayload['asset'];
      }>(res);
      if (!res.ok || !payload.ok) {
        setMetaError(
          !payload.ok && payload.error?.message ? payload.error.message : 'Failed to save metadata.',
        );
        return false;
      }
      setMetaSuccess('Metadata updated cleanly without altering immutable version history.');
      await loadCatalog(selectedDetails.asset.assetId);
      await loadAssetDetails(selectedDetails.asset.assetId, inspectedVersionId);
      onLibraryMutated?.();
      return true;
    } catch (err) {
      setMetaError(err instanceof Error ? err.message : 'Network error updating metadata.');
      return false;
    } finally {
      setMetaSaving(false);
    }
  };

  const handleSaveFromEditor = async (payload: PixelEditorSavePayload): Promise<boolean> => {
    if (!editorSession) return false;
    setEditorSaving(true);
    setEditorError(null);
    setStudioNotice(null);

    try {
      const pngBase64 = uint8ArrayToBase64(payload.pngBytes);

      if (
        editorSession.context.mode === 'existing_version' &&
        editorSession.context.assetId &&
        editorSession.context.versionId
      ) {
        const res = await fetch(
          `/api/library/assets/${encodeURIComponent(editorSession.context.assetId)}/versions/pixel-edit`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              parentVersionId: editorSession.context.versionId,
              pngBase64,
              alphaProfile: payload.effectiveAlphaProfile,
              notes: payload.notes,
              setAsPreferred: true,
            }),
          },
        );
        const result = await readJsonSafely<{
          ok: true;
          asset: { assetId: string; slug: string };
          version: AssetVersionDetail;
        }>(res);
        if (!res.ok || !result.ok) {
          setEditorError(
            !result.ok && result.error?.message
              ? result.error.message
              : 'Failed to save derived artwork version.',
          );
          return false;
        }

        setEditorSession((prev) =>
          prev
            ? {
                ...prev,
                sourceAlphaProfile: result.version.alphaProfile ?? payload.effectiveAlphaProfile,
                context: {
                  ...prev.context,
                  versionId: result.version.versionId,
                  semver: result.version.semver,
                },
              }
            : null,
        );
        setEditorDirty(false);
        setStudioNotice(
          `Saved immutable derived version v${result.version.semver} (${result.version.versionId}) using CANONICAL_ARTWORK. Original source remains preserved.`,
        );
        await loadCatalog(result.asset.assetId);
        await loadAssetDetails(result.asset.assetId, result.version.versionId);
        onLibraryMutated?.();
        return true;
      }

      const res = await fetch('/api/library/assets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: editorSession.context.slug ?? 'custom-artwork',
          assetKind: (editorSession.context.assetKind as AssetKind | undefined) ?? 'prop',
          logicalCategory: editorSession.context.logicalCategory ?? 'props_and_objects',
          pngBase64,
          alphaProfile: payload.effectiveAlphaProfile,
          sourceFileOriginalName: editorSession.context.sourceFileOriginalName,
          tags: editorSession.pendingCreateMeta?.tags ?? [],
          displayName: editorSession.pendingCreateMeta?.displayName,
          description: editorSession.pendingCreateMeta?.description,
          sourceAttribution: editorSession.pendingCreateMeta?.sourceAttribution,
          notes: payload.notes,
        }),
      });
      const result = await readJsonSafely<{
        ok: true;
        asset: { assetId: string; slug: string; assetKind: AssetKind; logicalCategory: string };
        version: AssetVersionDetail;
      }>(res);
      if (!res.ok || !result.ok) {
        setEditorError(
          !result.ok && result.error?.message
            ? result.error.message
            : 'Failed to save new artwork to Library.',
        );
        return false;
      }

      setEditorSession((prev) =>
        prev
          ? {
              ...prev,
              sourceAlphaProfile: result.version.alphaProfile ?? payload.effectiveAlphaProfile,
              pendingCreateMeta: undefined,
              context: {
                mode: 'existing_version',
                assetId: result.asset.assetId,
                slug: result.asset.slug,
                versionId: result.version.versionId,
                semver: result.version.semver,
                assetKind: result.asset.assetKind,
                logicalCategory: result.asset.logicalCategory,
                sourceFileOriginalName: result.version.versionRelationships.sourceFileOriginalName,
              },
            }
          : null,
      );
      setEditorDirty(false);
      setSelectedAssetId(result.asset.assetId);
      setStudioNotice(
        `Created new Library artwork "${result.asset.slug}" at v${result.version.semver} (ORIGINAL). Subsequent saves create derived CANONICAL_ARTWORK versions.`,
      );
      await loadCatalog(result.asset.assetId);
      await loadAssetDetails(result.asset.assetId, result.version.versionId);
      onLibraryMutated?.();
      return true;
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : 'Network error saving artwork.');
      return false;
    } finally {
      setEditorSaving(false);
    }
  };

  const inspectedVersion: AssetVersionDetail | null = useMemo(() => {
    if (!selectedDetails) return null;
    if (inspectedVersionId) {
      const found = selectedDetails.versions.find((v) => v.versionId === inspectedVersionId);
      if (found) return found;
    }
    return selectedDetails.preferredVersion ?? selectedDetails.latestVersion ?? null;
  }, [selectedDetails, inspectedVersionId]);

  const inspectedBlobRole = inspectedVersion
    ? selectedDetails?.versionBlobRoles?.[inspectedVersion.versionRelationships.sourceBlobSha256] ??
      null
    : null;

  return (
    <div className="space-y-6">
      {/* Studio Overview Strip */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800 pb-5">
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-slate-400">
            Universal RPG Asset Library · Non-Destructive 2D Artwork Authoring
          </p>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-white text-balance">
            Artwork Studio
          </h1>
          <p className="text-sm text-slate-300 max-w-2xl">
            Import transparent PNGs, organize universal RPG artwork categories, inspect pixel and
            alpha integrity, and edit artwork via the Shared Pixel Editor without modifying original
            sources.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <button
            type="button"
            onClick={() =>
              guardUnsavedEditor('open Library derivation panel', () => {
                setEditorSession(null);
                setEditorDirty(false);
                setCreateError(null);
                setCreateTabOpen('from_library');
              })
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 font-medium text-slate-100 hover:bg-slate-800 whitespace-nowrap"
          >
            <CopyPlus className="h-3.5 w-3.5" />
            <span>Derive From Library</span>
          </button>
        </div>
      </div>

      {catalogError && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-rose-500/40 bg-rose-950/30 px-4 py-3 text-xs text-rose-200"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-rose-400" />
          <span>{catalogError}</span>
        </div>
      )}

      {studioNotice && (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-xl border border-emerald-500/40 bg-emerald-950/30 px-4 py-3 text-xs text-emerald-200"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-400" />
          <span>{studioNotice}</span>
        </div>
      )}

      {pendingSwitchAction && (
        <div
          role="alertdialog"
          aria-label="Unsaved pixel editor changes confirmation"
          className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-amber-500/50 bg-amber-950/35 px-5 py-3.5 text-xs text-amber-100"
        >
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0" />
            <span>
              You have unsaved Pixel Editor changes. Discard them to{' '}
              <strong>{pendingSwitchAction.label}</strong>?
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setPendingSwitchAction(null)}
              className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 font-medium text-white hover:bg-slate-800 whitespace-nowrap"
            >
              Keep Editing
            </button>
            <button
              type="button"
              onClick={() => {
                const action = pendingSwitchAction.run;
                setPendingSwitchAction(null);
                setEditorDirty(false);
                action();
              }}
              className="rounded-md bg-amber-600 px-3 py-1.5 font-medium text-white hover:bg-amber-500 whitespace-nowrap"
            >
              Discard & Continue
            </button>
          </div>
        </div>
      )}

      {/* Main Split Workspace: Left Browser + Right Studio Surface */}
      <div className="grid grid-cols-1 lg:grid-cols-[330px_minmax(0,1fr)] gap-6 items-start">
        <ArtworkBrowser
          items={filteredItems}
          totalCount={catalogItems.length}
          categories={categories}
          availableTags={availableTags}
          filter={filter}
          selectedAssetId={selectedAssetId}
          loading={catalogLoading}
          onFilterChange={setFilter}
          onSelectAsset={(assetId) =>
            guardUnsavedEditor('switch to another asset', () => {
              setEditorSession(null);
              setEditorDirty(false);
              setCreateTabOpen(null);
              setSelectedAssetId(assetId);
            })
          }
          onOpenCreateTab={(tab) =>
            guardUnsavedEditor('create or import artwork', () => {
              setEditorSession(null);
              setEditorDirty(false);
              setCreateError(null);
              setCreateTabOpen(tab);
            })
          }
          onCreateCustomCategory={handleCreateCustomCategory}
        />

        <div className="min-w-0 space-y-6">
          {createTabOpen && (
            <ArtworkCreateImportPanel
              initialTab={createTabOpen}
              categories={categories}
              catalogItems={catalogItems}
              busy={createBusy}
              error={createError}
              onClose={() => setCreateTabOpen(null)}
              onImportPngSaveDirect={handleImportPngSaveDirect}
              onOpenBufferInEditor={(input) => {
                setCreateTabOpen(null);
                setEditorDirty(false);
                setEditorError(null);
                setEditorSession({
                  sessionId: crypto.randomUUID(),
                  width: input.width,
                  height: input.height,
                  initialPixels: input.initialPixels,
                  sourceAlphaProfile: input.alphaProfile,
                  pendingCreateMeta: {
                    displayName: input.displayName,
                    description: input.description,
                    sourceAttribution: input.sourceAttribution,
                    tags: input.tags,
                  },
                  context: {
                    mode: 'new_asset',
                    slug: input.slug,
                    assetKind: input.assetKind,
                    logicalCategory: input.logicalCategory,
                    sourceFileOriginalName: input.sourceFileOriginalName,
                  },
                });
              }}
              onCreateStandaloneFromLibrary={handleCreateStandaloneFromLibrary}
              onOpenLibraryAssetInEditor={handleOpenLibraryAssetById}
            />
          )}

          {editorSession ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-500/30 bg-[#0e1525] px-4 py-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-2 text-slate-200">
                  <Brush className="h-3.5 w-3.5 text-indigo-400" />
                  <span>
                    {editorSession.context.mode === 'existing_version'
                      ? `Editing "${editorSession.context.slug}" · Seeded from v${editorSession.context.semver}`
                      : `Creating new artwork "${editorSession.pendingCreateMeta?.displayName ?? editorSession.context.slug}"`}
                  </span>
                  <span className="text-slate-400">
                    · Original sources stay immutable; derived edits save under CANONICAL_ARTWORK.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    guardUnsavedEditor('return to Artwork Inspection', () => {
                      setEditorSession(null);
                      setEditorDirty(false);
                      setEditorError(null);
                    })
                  }
                  className="text-xs font-medium text-indigo-300 hover:text-indigo-200 underline underline-offset-4 whitespace-nowrap"
                >
                  Back to Inspection
                </button>
              </div>

              <PixelEditor
                key={editorSession.sessionId}
                initialWidth={editorSession.width}
                initialHeight={editorSession.height}
                initialPixels={editorSession.initialPixels}
                sourceAlphaProfile={editorSession.sourceAlphaProfile}
                assetContext={editorSession.context}
                isSaving={editorSaving}
                saveError={editorError}
                onDirtyChange={setEditorDirty}
                onSave={handleSaveFromEditor}
                onCancel={() =>
                  guardUnsavedEditor('close the Pixel Editor', () => {
                    setEditorSession(null);
                    setEditorDirty(false);
                    setEditorError(null);
                  })
                }
              />
            </div>
          ) : detailsLoading ? (
            <div className="rounded-xl border border-slate-800 bg-[#111723] p-8 space-y-4 animate-pulse">
              <div className="h-5 w-48 rounded bg-slate-800" />
              <div className="h-64 w-full rounded bg-slate-800/70" />
            </div>
          ) : detailsError ? (
            <div
              role="alert"
              className="rounded-xl border border-rose-500/40 bg-rose-950/30 p-5 text-xs text-rose-200"
            >
              {detailsError}
            </div>
          ) : selectedDetails && inspectedVersion ? (
            <div className="space-y-6">
              <ArtworkInspector
                assetSlug={selectedDetails.descriptiveMetadata?.displayName ?? selectedDetails.asset.slug}
                assetKind={selectedDetails.asset.assetKind}
                logicalCategoryLabel={formatCategoryDisplayLabel(
                  selectedDetails.asset.logicalCategory,
                  categories,
                )}
                version={inspectedVersion}
                blobRole={inspectedBlobRole}
                isPreferred={
                  selectedDetails.asset.currentPreferredVersionId === inspectedVersion.versionId
                }
                onEditVersion={(ver) =>
                  void launchEditorForAssetVersion(
                    selectedDetails.asset,
                    ver,
                    selectedDetails.descriptiveMetadata?.displayName,
                  )
                }
                onOpenInLayerStudio={
                  onOpenAssetInLayerStudio
                    ? (ver) => onOpenAssetInLayerStudio(selectedDetails.asset.assetId, ver.versionId)
                    : undefined
                }
              />

              <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 items-start">
                <ArtworkMetadataPanel
                  details={selectedDetails}
                  categories={categories}
                  saving={metaSaving}
                  error={metaError}
                  successMessage={metaSuccess}
                  onSaveMetadata={handleSaveMetadata}
                />

                <ArtworkVersionHistory
                  details={selectedDetails}
                  provenance={provenance}
                  provenanceLoading={provenanceLoading}
                  inspectedVersionId={inspectedVersion.versionId}
                  onInspectVersion={(ver) => setInspectedVersionId(ver.versionId)}
                  onEditVersion={(ver) =>
                    void launchEditorForAssetVersion(
                      selectedDetails.asset,
                      ver,
                      selectedDetails.descriptiveMetadata?.displayName,
                    )
                  }
                />
              </div>
            </div>
          ) : (
            !createTabOpen && (
              <div className="rounded-xl border border-slate-800 bg-[#111723] p-10 text-center space-y-4">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-slate-700 bg-slate-900 text-indigo-400">
                  <Layers className="h-6 w-6" />
                </div>
                <div className="space-y-1.5 max-w-md mx-auto">
                  <h2 className="text-base font-semibold text-white">
                    Select or Create RPG Artwork
                  </h2>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Import a transparent PNG, start a blank pixel canvas at any custom dimensions,
                    or browse persisted Library artwork on the left.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setCreateError(null);
                      setCreateTabOpen('import_png');
                    }}
                    className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 whitespace-nowrap"
                  >
                    Import Transparent PNG
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCreateError(null);
                      setCreateTabOpen('blank_canvas');
                    }}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-xs font-medium text-slate-100 hover:bg-slate-800 whitespace-nowrap"
                  >
                    Create Blank Canvas
                  </button>
                </div>
              </div>
            )
          )}
        </div>
      </div>
    </div>
  );
}
