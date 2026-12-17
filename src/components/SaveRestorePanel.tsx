import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Brush,
  CheckCircle2,
  Download,
  FolderArchive,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import type { AlphaProfile, AssetKind } from '../contracts/common.ts';
import { decodePngBlobToPixelBuffer, uint8ArrayToBase64 } from '../pixel-editor/index.ts';
import type { PixelEditorAssetContext, PixelEditorSavePayload } from '../pixel-editor/index.ts';
import { PixelEditor } from './PixelEditor.tsx';

interface StorageConfigView {
  executionMode: 'local' | 'preview_ephemeral';
  storageBackend: string;
  isCloudRunEnvironment: boolean;
  durableAcrossDeployments: boolean;
  ephemeralWarning: string | null;
}

interface SummaryStatsView {
  assetCount: number;
  versionCount: number;
  blobRefCount: number;
  deploymentPackageCount: number;
  settingCount: number;
  schemaVersion: number;
}

interface ConsistencyView {
  healthy: boolean;
  totalReferencedBlobs: number;
  totalStoredBlobs: number;
  missingBlobs: string[];
  corruptedBlobs: Array<{ sha256: string; actualSha256?: string }>;
  orphanedBlobs: Array<{ sha256: string; role: string; byteLength: number }>;
  unindexedDbBlobs: string[];
}

interface LibrarySummaryResponse {
  ok: true;
  storageConfig: StorageConfigView;
  summary: SummaryStatsView;
  consistency: ConsistencyView;
}

interface InspectSummaryView {
  formatVersion: number;
  appId: string;
  createdAt: string;
  schemaVersion: number;
  minCompatibleSchemaVersion: number;
  compatible: boolean;
  compatibilityNotes: string[];
  counts: {
    assetCount: number;
    versionCount: number;
    blobCount: number;
    deploymentPackageCount: number;
    settingCount: number;
  };
  activeLibraryCounts: SummaryStatsView | null;
  replacesExistingData: boolean;
  restorationMode: 'full_replace';
}

interface ApiErrorPayload {
  ok: false;
  error?: {
    code?: string;
    message?: string;
  };
}

interface AssetSummaryItem {
  assetId: string;
  slug: string;
  assetKind: string;
  logicalCategory: string;
  currentPreferredVersionId: string | null;
  tags: string[];
  updatedAt: string;
}

interface AssetVersionSummary {
  versionId: string;
  semver: string;
  alphaProfile?: AlphaProfile;
  versionRelationships: {
    versionClass: string;
    derivationOperation: string;
    parentVersionId?: string | null;
    supersededByVersionId: string | null;
    sourceBlobSha256: string;
    sourceFileOriginalName?: string;
  };
  metrics?: {
    originalSourceDimensions: {
      width: number;
      height: number;
    };
  };
  records: {
    technicalValidation: { status: string };
    editorialApproval: { status: string };
    runtimeCompatibility: Record<string, { status: string }>;
    assetExportVerifications: Record<string, { status: string }>;
  };
}

interface AssetDetailsView {
  asset: AssetSummaryItem & { createdAt: string };
  preferredVersion: AssetVersionSummary | null;
  latestVersion: AssetVersionSummary | null;
  versions: AssetVersionSummary[];
}

interface ActivePixelEditorSession {
  sessionId: string;
  width: number;
  height: number;
  initialPixels?: Uint8ClampedArray;
  sourceAlphaProfile: AlphaProfile;
  context: PixelEditorAssetContext;
}

async function readApiPayloadSafely<T>(response: Response): Promise<T | ApiErrorPayload> {
  const text = await response.text();
  if (!text) {
    return {
      ok: false,
      error: {
        code: response.status === 413 ? 'PAYLOAD_TOO_LARGE' : undefined,
        message:
          response.status === 413
            ? 'Uploaded archive exceeds the maximum allowed upload size limit.'
            : `HTTP ${response.status} (${response.statusText || 'Error'})`,
      },
    };
  }
  try {
    return JSON.parse(text) as T | ApiErrorPayload;
  } catch {
    return {
      ok: false,
      error: {
        code: response.status === 413 ? 'PAYLOAD_TOO_LARGE' : undefined,
        message:
          response.status === 413
            ? 'Uploaded archive exceeds the maximum allowed upload size limit.'
            : text.slice(0, 200),
      },
    };
  }
}

function parseContentDispositionFilename(header: string | null): string {
  if (!header) {
    return 'rpg-gen2-library-backup.rpgsave';
  }
  const match = /filename="([^"]+)"/.exec(header);
  return match?.[1] ?? 'rpg-gen2-library-backup.rpgsave';
}

export interface SaveRestorePanelProps {
  embedded?: boolean;
  refreshSignal?: number;
  sectionFocus?: 'overview' | 'backup';
  onLibraryRestored?: () => void;
}

export function SaveRestorePanel({
  embedded = false,
  refreshSignal,
  sectionFocus = 'overview',
  onLibraryRestored,
}: SaveRestorePanelProps = {}) {
  const [loadingSummary, setLoadingSummary] = useState(true);
  const [summaryData, setSummaryData] = useState<LibrarySummaryResponse | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);

  const [exportPassword, setExportPassword] = useState('');
  const [exportConfirmPassword, setExportConfirmPassword] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState<{ kind: 'success' | 'error'; text: string } | null>(
    null,
  );

  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restorePassword, setRestorePassword] = useState('');
  const [inspecting, setInspecting] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [inspectSummary, setInspectSummary] = useState<InspectSummaryView | null>(null);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [restoreStatus, setRestoreStatus] = useState<{ kind: 'success' | 'error'; text: string } | null>(
    null,
  );

  const [assetSearchSlug, setAssetSearchSlug] = useState('');
  const [assetsLoading, setAssetsLoading] = useState(false);
  const [assetsError, setAssetsError] = useState<string | null>(null);
  const [assetsList, setAssetsList] = useState<AssetSummaryItem[]>([]);
  const [selectedAssetLoading, setSelectedAssetLoading] = useState(false);
  const [selectedAssetError, setSelectedAssetError] = useState<string | null>(null);
  const [selectedAsset, setSelectedAsset] = useState<AssetDetailsView | null>(null);

  const [newCanvasSlug, setNewCanvasSlug] = useState('custom-sprite');
  const [newCanvasKind, setNewCanvasKind] = useState<AssetKind>('prop');
  const [newCanvasCategory, setNewCanvasCategory] = useState('general');
  const [newCanvasWidth, setNewCanvasWidth] = useState(32);
  const [newCanvasHeight, setNewCanvasHeight] = useState(32);
  const [newCanvasAlphaProfile, setNewCanvasAlphaProfile] = useState<AlphaProfile>('binary_pixel_art');
  const [editorLoading, setEditorLoading] = useState(false);
  const [editorSaving, setEditorSaving] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [editorNotice, setEditorNotice] = useState<string | null>(null);
  const [editorSession, setEditorSession] = useState<ActivePixelEditorSession | null>(null);

  const loadAssets = useCallback(async (slugFilter = '') => {
    setAssetsLoading(true);
    setAssetsError(null);
    try {
      const params = new URLSearchParams({ limit: '25' });
      const trimmed = slugFilter.trim();
      if (trimmed.length > 0) {
        params.set('slugContains', trimmed);
      }
      const response = await fetch(`/api/library/assets?${params.toString()}`);
      const payload = await readApiPayloadSafely<{ ok: true; assets: AssetSummaryItem[] }>(response);
      if (!response.ok || !payload.ok) {
        setAssetsError(
          !payload.ok && payload.error?.message ? payload.error.message : 'Unable to retrieve library assets.',
        );
        setAssetsList([]);
        return;
      }
      setAssetsList(payload.assets);
    } catch (err) {
      setAssetsError(err instanceof Error ? err.message : 'Network error retrieving assets.');
      setAssetsList([]);
    } finally {
      setAssetsLoading(false);
    }
  }, []);

  const inspectAssetDetails = useCallback(async (assetId: string) => {
    setSelectedAssetLoading(true);
    setSelectedAssetError(null);
    try {
      const response = await fetch(`/api/library/assets/${encodeURIComponent(assetId)}`);
      const payload = await readApiPayloadSafely<{ ok: true } & AssetDetailsView>(response);
      if (!response.ok || !payload.ok) {
        setSelectedAssetError(
          !payload.ok && payload.error?.message
            ? payload.error.message
            : `Unable to load asset "${assetId}".`,
        );
        setSelectedAsset(null);
        return;
      }
      setSelectedAsset({
        asset: payload.asset,
        preferredVersion: payload.preferredVersion,
        latestVersion: payload.latestVersion,
        versions: payload.versions,
      });
    } catch (err) {
      setSelectedAssetError(err instanceof Error ? err.message : 'Network error loading asset details.');
      setSelectedAsset(null);
    } finally {
      setSelectedAssetLoading(false);
    }
  }, []);

  const loadSummary = useCallback(async () => {
    setLoadingSummary(true);
    setSummaryError(null);
    try {
      const response = await fetch('/api/library/summary');
      const data = await readApiPayloadSafely<LibrarySummaryResponse>(response);
      if (!response.ok || !data.ok) {
        const msg =
          !data.ok && data.error?.message
            ? `${data.error.code ? `${data.error.code}: ` : ''}${data.error.message}`
            : 'Unable to load local library summary';
        setSummaryError(msg);
        setSummaryData(null);
        return;
      }
      setSummaryData(data);
      void loadAssets(assetSearchSlug);
    } catch (err) {
      setSummaryError(err instanceof Error ? err.message : 'Network error loading library summary');
      setSummaryData(null);
    } finally {
      setLoadingSummary(false);
    }
  }, [assetSearchSlug, loadAssets]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary, refreshSignal]);

  const handleExport = async (event: React.FormEvent) => {
    event.preventDefault();
    setExportStatus(null);

    if (exportPassword.trim().length === 0) {
      setExportStatus({ kind: 'error', text: 'Enter a non-empty encryption password.' });
      return;
    }
    if (exportPassword !== exportConfirmPassword) {
      setExportStatus({ kind: 'error', text: 'Password confirmation does not match.' });
      return;
    }

    setExporting(true);
    try {
      const response = await fetch('/api/library/save/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: exportPassword }),
      });

      if (!response.ok) {
        const errBody = (await response.json()) as ApiErrorPayload;
        setExportStatus({
          kind: 'error',
          text: errBody.error?.message ?? 'Failed to export encrypted archive.',
        });
        return;
      }

      const blob = await response.blob();
      const filename = parseContentDispositionFilename(response.headers.get('Content-Disposition'));
      const objectUrl = URL.createObjectURL(blob);
      try {
        const link = document.createElement('a');
        link.href = objectUrl;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
      } finally {
        URL.revokeObjectURL(objectUrl);
      }

      const assetsHeader = response.headers.get('X-Rpg-Save-Asset-Count') ?? '0';
      const versionsHeader = response.headers.get('X-Rpg-Save-Version-Count') ?? '0';
      const blobsHeader = response.headers.get('X-Rpg-Save-Blob-Count') ?? '0';

      setExportPassword('');
      setExportConfirmPassword('');
      setExportStatus({
        kind: 'success',
        text: `Downloaded ${filename} (${assetsHeader} assets, ${versionsHeader} versions, ${blobsHeader} blobs verified).`,
      });
    } catch (err) {
      setExportStatus({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unexpected error exporting save archive.',
      });
    } finally {
      setExporting(false);
    }
  };

  const handleInspect = async () => {
    setRestoreStatus(null);
    setInspectSummary(null);
    setConfirmReplace(false);

    if (!restoreFile) {
      setRestoreStatus({ kind: 'error', text: 'Select a .rpgsave archive file first.' });
      return;
    }
    if (restorePassword.trim().length === 0) {
      setRestoreStatus({ kind: 'error', text: 'Enter the decryption password for the archive.' });
      return;
    }

    setInspecting(true);
    try {
      const formData = new FormData();
      formData.append('password', restorePassword);
      formData.append('archive', restoreFile, restoreFile.name || 'backup.rpgsave');
      const response = await fetch('/api/library/save/inspect-upload', {
        method: 'POST',
        body: formData,
      });
      const payload = await readApiPayloadSafely<{ ok: true; summary: InspectSummaryView }>(response);

      if (!response.ok || !payload.ok) {
        const fallback =
          response.status === 413
            ? 'Uploaded archive exceeds the maximum allowed upload size limit.'
            : 'Archive inspection failed.';
        setRestoreStatus({
          kind: 'error',
          text: !payload.ok && payload.error?.message ? payload.error.message : fallback,
        });
        return;
      }

      setInspectSummary(payload.summary);
      setRestoreStatus({
        kind: 'success',
        text: 'Archive decrypted and verified cleanly in isolated staging. Review details below before confirming restore.',
      });
    } catch (err) {
      setRestoreStatus({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unexpected error inspecting archive.',
      });
    } finally {
      setInspecting(false);
    }
  };

  const handleConfirmRestore = async () => {
    if (!restoreFile || !inspectSummary || !confirmReplace) {
      return;
    }
    setRestoring(true);
    setRestoreStatus(null);
    try {
      const formData = new FormData();
      formData.append('password', restorePassword);
      formData.append('confirmReplace', 'true');
      formData.append('archive', restoreFile, restoreFile.name || 'backup.rpgsave');
      const response = await fetch('/api/library/save/restore-upload', {
        method: 'POST',
        body: formData,
      });
      const payload = await readApiPayloadSafely<{
        ok: true;
        restore: {
          restoredCounts: InspectSummaryView['counts'];
          checkpointId: string;
          restoredAt: string;
        };
      }>(response);

      if (!response.ok || !payload.ok) {
        const fallback =
          response.status === 413
            ? 'Uploaded archive exceeds the maximum allowed upload size limit.'
            : 'Archive restoration failed.';
        setRestoreStatus({
          kind: 'error',
          text: !payload.ok && payload.error?.message ? payload.error.message : fallback,
        });
        return;
      }

      setInspectSummary(null);
      setConfirmReplace(false);
      setRestorePassword('');
      setRestoreFile(null);
      setSelectedAsset(null);
      setRestoreStatus({
        kind: 'success',
        text: `Library restored (${payload.restore.restoredCounts.assetCount} assets, ${payload.restore.restoredCounts.versionCount} versions, ${payload.restore.restoredCounts.blobCount} blobs). Pre-restore checkpoint saved as ${payload.restore.checkpointId}.`,
      });
      await loadSummary();
      onLibraryRestored?.();
    } catch (err) {
      setRestoreStatus({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unexpected error during restoration.',
      });
    } finally {
      setRestoring(false);
    }
  };

  const openAssetVersionInEditor = async (
    asset: AssetSummaryItem,
    version: AssetVersionSummary,
  ) => {
    setEditorLoading(true);
    setEditorError(null);
    setEditorNotice(null);
    try {
      const response = await fetch(
        `/api/library/blobs/${encodeURIComponent(version.versionRelationships.sourceBlobSha256)}`,
      );
      if (!response.ok) {
        const errPayload = await readApiPayloadSafely<ApiErrorPayload>(response);
        setEditorError(
          !errPayload.ok && errPayload.error?.message
            ? errPayload.error.message
            : 'Unable to load PNG artwork blob for editing.',
        );
        return;
      }
      const blob = await response.blob();
      const decoded = await decodePngBlobToPixelBuffer(blob);
      setEditorSession({
        sessionId: crypto.randomUUID(),
        width: decoded.width,
        height: decoded.height,
        initialPixels: decoded.data,
        sourceAlphaProfile: version.alphaProfile ?? 'binary_pixel_art',
        context: {
          mode: 'existing_version',
          assetId: asset.assetId,
          slug: asset.slug,
          versionId: version.versionId,
          semver: version.semver,
          assetKind: asset.assetKind,
          logicalCategory: asset.logicalCategory,
          sourceFileOriginalName: version.versionRelationships.sourceFileOriginalName,
        },
      });
      document.getElementById('pixel-editor')?.scrollIntoView({ behavior: 'smooth' });
    } catch (err) {
      setEditorError(
        err instanceof Error ? err.message : 'Failed to decode PNG artwork for Pixel Editor.',
      );
    } finally {
      setEditorLoading(false);
    }
  };

  const handleCreateBlankCanvas = (event: React.FormEvent) => {
    event.preventDefault();
    setEditorError(null);
    setEditorNotice(null);
    const w = Math.max(1, Math.min(2048, Math.floor(newCanvasWidth)));
    const h = Math.max(1, Math.min(2048, Math.floor(newCanvasHeight)));
    const slug = newCanvasSlug.trim() || 'custom-sprite';
    const logicalCategory = newCanvasCategory.trim() || 'general';
    setEditorSession({
      sessionId: crypto.randomUUID(),
      width: w,
      height: h,
      sourceAlphaProfile: newCanvasAlphaProfile,
      context: {
        mode: 'new_asset',
        slug,
        assetKind: newCanvasKind,
        logicalCategory,
        sourceFileOriginalName: `${slug}.png`,
      },
    });
  };

  const handleLoadLocalPngFile = async (file: File | null) => {
    if (!file) return;
    setEditorLoading(true);
    setEditorError(null);
    setEditorNotice(null);
    try {
      const decoded = await decodePngBlobToPixelBuffer(file);
      const baseSlug =
        file.name.replace(/\.png$/i, '').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-|-$/g, '') ||
        newCanvasSlug.trim() ||
        'imported-png';
      setNewCanvasSlug(baseSlug);
      setNewCanvasWidth(decoded.width);
      setNewCanvasHeight(decoded.height);
      setEditorSession({
        sessionId: crypto.randomUUID(),
        width: decoded.width,
        height: decoded.height,
        initialPixels: decoded.data,
        sourceAlphaProfile: newCanvasAlphaProfile,
        context: {
          mode: 'new_asset',
          slug: baseSlug,
          assetKind: newCanvasKind,
          logicalCategory: newCanvasCategory.trim() || 'general',
          sourceFileOriginalName: file.name,
        },
      });
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : 'Selected file is not a valid PNG image.');
    } finally {
      setEditorLoading(false);
    }
  };

  const handleSaveFromEditor = async (payload: PixelEditorSavePayload): Promise<boolean> => {
    if (!editorSession) return false;
    setEditorSaving(true);
    setEditorError(null);
    setEditorNotice(null);

    try {
      const pngBase64 = uint8ArrayToBase64(payload.pngBytes);

      if (editorSession.context.mode === 'existing_version' && editorSession.context.assetId && editorSession.context.versionId) {
        const response = await fetch(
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
        const result = await readApiPayloadSafely<{
          ok: true;
          asset: AssetSummaryItem;
          version: AssetVersionSummary;
        }>(response);
        if (!response.ok || !result.ok) {
          setEditorError(
            !result.ok && result.error?.message
              ? result.error.message
              : 'Failed to save derived pixel-edit version.',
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
        setEditorNotice(
          `Saved immutable derived version ${result.version.semver} (${result.version.versionId}) for "${result.asset.slug}". Original source remains unchanged.`,
        );
        await loadSummary();
        await inspectAssetDetails(result.asset.assetId);
        return true;
      }

      const response = await fetch('/api/library/assets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: editorSession.context.slug ?? 'custom-sprite',
          assetKind: (editorSession.context.assetKind as AssetKind | undefined) ?? 'prop',
          logicalCategory: editorSession.context.logicalCategory ?? 'general',
          pngBase64,
          alphaProfile: payload.effectiveAlphaProfile,
          sourceFileOriginalName: editorSession.context.sourceFileOriginalName,
          notes: payload.notes,
        }),
      });
      const result = await readApiPayloadSafely<{
        ok: true;
        asset: AssetSummaryItem;
        version: AssetVersionSummary;
      }>(response);
      if (!response.ok || !result.ok) {
        setEditorError(
          !result.ok && result.error?.message
            ? result.error.message
            : 'Failed to save new PNG asset to Library.',
        );
        return false;
      }

      setEditorSession((prev) =>
        prev
          ? {
              ...prev,
              sourceAlphaProfile: result.version.alphaProfile ?? payload.effectiveAlphaProfile,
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
      setEditorNotice(
        `Created new Library asset "${result.asset.slug}" (${result.asset.assetId}) at v${result.version.semver}. Further saves will create derived pixel-edit versions.`,
      );
      await loadSummary();
      await inspectAssetDetails(result.asset.assetId);
      return true;
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : 'Network error saving pixel edit.');
      return false;
    } finally {
      setEditorSaving(false);
    }
  };

  const overviewSection = (
    <section id="overview" className="space-y-6">
          <div className="space-y-2">
            <p className="text-xs font-medium text-slate-400">
              Universal RPG Asset Library · Local-First Storage & Encrypted Save/Restore
            </p>
            <h1 className="text-3xl font-semibold tracking-tight text-white text-balance max-w-2xl">
              Library Persistence & Save Archive Control
            </h1>
            <p className="text-sm leading-relaxed text-slate-300 max-w-2xl">
              Manage local SQLite metadata, content-addressed artwork blobs, and password-encrypted
              portable <code className="font-mono text-indigo-300">.rpgsave</code> backups.
            </p>
          </div>

          {summaryData?.storageConfig.ephemeralWarning && (
            <div
              role="status"
              className="flex items-start gap-3 rounded-xl border border-amber-500/40 bg-amber-950/30 px-5 py-4 text-sm text-amber-100"
            >
              <AlertTriangle className="h-5 w-5 text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-medium text-amber-200">
                  Ephemeral Preview Storage Active
                </p>
                <p className="text-amber-100/90 leading-relaxed">
                  {summaryData.storageConfig.ephemeralWarning}
                </p>
              </div>
            </div>
          )}

          {summaryError && (
            <div
              role="alert"
              className="flex items-start gap-3 rounded-xl border border-rose-500/40 bg-rose-950/30 px-5 py-4 text-sm text-rose-100"
            >
              <AlertTriangle className="h-5 w-5 text-rose-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-medium text-rose-200">Storage Unavailable</p>
                <p className="text-rose-100/90">{summaryError}</p>
              </div>
            </div>
          )}

          <div className="rounded-xl border border-slate-800 bg-[#111723] p-6">
            <div className="flex flex-wrap items-center justify-between gap-4 pb-5 border-b border-slate-800">
              <div>
                <h2 className="text-base font-semibold text-white">Active Library Inventory</h2>
                <p className="text-xs text-slate-400 mt-1">
                  {summaryData
                    ? `${summaryData.storageConfig.storageBackend} · ${
                        summaryData.storageConfig.durableAcrossDeployments
                          ? 'Durable local disk'
                          : 'Ephemeral preview container'
                      } · Schema v${summaryData.summary.schemaVersion}`
                    : 'Inspecting local repository and blob store'}
                </p>
              </div>

              {summaryData && (
                <div className="flex items-center gap-2 text-xs font-medium">
                  {summaryData.consistency.healthy ? (
                    <span className="inline-flex items-center gap-1.5 text-emerald-400">
                      <CheckCircle2 className="h-4 w-4" />
                      Consistency Verified
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-amber-400">
                      <AlertTriangle className="h-4 w-4" />
                      Consistency Attention Needed
                    </span>
                  )}
                </div>
              )}
            </div>

            {loadingSummary ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-6 pt-5">
                {Array.from({ length: 5 }).map((_, idx) => (
                  <div key={idx} className="space-y-2 animate-pulse">
                    <div className="h-3 w-20 rounded bg-slate-800" />
                    <div className="h-7 w-12 rounded bg-slate-800" />
                  </div>
                ))}
              </div>
            ) : summaryData ? (
              <div className="space-y-5 pt-5">
                <dl className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-6">
                  <div>
                    <dt className="text-xs text-slate-400">Assets</dt>
                    <dd className="mt-1 text-2xl font-semibold font-mono tabular-nums text-white">
                      {summaryData.summary.assetCount}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-400">Immutable Versions</dt>
                    <dd className="mt-1 text-2xl font-semibold font-mono tabular-nums text-white">
                      {summaryData.summary.versionCount}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-400">Stored Blobs</dt>
                    <dd className="mt-1 text-2xl font-semibold font-mono tabular-nums text-white">
                      {summaryData.consistency.totalStoredBlobs}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-400">Deployment Packages</dt>
                    <dd className="mt-1 text-2xl font-semibold font-mono tabular-nums text-white">
                      {summaryData.summary.deploymentPackageCount}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-400">Library Settings</dt>
                    <dd className="mt-1 text-2xl font-semibold font-mono tabular-nums text-white">
                      {summaryData.summary.settingCount}
                    </dd>
                  </div>
                </dl>

                {summaryData.summary.assetCount === 0 && (
                  <p className="text-xs text-slate-400 pt-2 border-t border-slate-800/80">
                    The local Library database is initialized and empty. Export a baseline backup or
                    restore an existing <code className="font-mono text-slate-200">.rpgsave</code>{' '}
                    archive below.
                  </p>
                )}
              </div>
            ) : null}
          </div>
        </section>
  );

  const backupSection = (
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-8 items-start">
          <div id="export-save" className="rounded-xl border border-slate-800 bg-[#111723] p-6 space-y-6">
            <div className="space-y-1.5 border-b border-slate-800 pb-4">
              <div className="flex items-center gap-2 text-white">
                <FolderArchive className="h-4 w-4 text-indigo-400" />
                <h2 className="text-lg font-semibold">Export Encrypted Save</h2>
              </div>
              <p className="text-sm text-slate-300">
                Package the active SQLite snapshot, settings, and SHA-256 verified artwork blobs into
                an authenticated <code className="font-mono text-indigo-300">.rpgsave</code> archive.
              </p>
            </div>

            <form onSubmit={handleExport} className="space-y-4">
              <div className="space-y-1.5">
                <label htmlFor="export-password" className="block text-xs font-medium text-slate-300">
                  Encryption Password
                </label>
                <input
                  id="export-password"
                  type="password"
                  value={exportPassword}
                  onChange={(e) => setExportPassword(e.target.value)}
                  placeholder="Enter a strong backup password"
                  autoComplete="new-password"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="export-password-confirm"
                  className="block text-xs font-medium text-slate-300"
                >
                  Confirm Password
                </label>
                <input
                  id="export-password-confirm"
                  type="password"
                  value={exportConfirmPassword}
                  onChange={(e) => setExportConfirmPassword(e.target.value)}
                  placeholder="Re-enter backup password"
                  autoComplete="new-password"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={exporting || Boolean(summaryError)}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-indigo-300"
              >
                <Download className="h-4 w-4" />
                <span>{exporting ? 'Encrypting & Packaging...' : 'Download .rpgsave Archive'}</span>
              </button>
            </form>

            {exportStatus && (
              <div
                role={exportStatus.kind === 'error' ? 'alert' : 'status'}
                className={`rounded-lg border px-4 py-3 text-xs leading-relaxed ${
                  exportStatus.kind === 'error'
                    ? 'border-rose-500/40 bg-rose-950/30 text-rose-200'
                    : 'border-emerald-500/40 bg-emerald-950/30 text-emerald-200'
                }`}
              >
                {exportStatus.text}
              </div>
            )}
          </div>

          <div id="restore-save" className="rounded-xl border border-slate-800 bg-[#111723] p-6 space-y-6">
            <div className="space-y-1.5 border-b border-slate-800 pb-4">
              <div className="flex items-center gap-2 text-white">
                <ShieldCheck className="h-4 w-4 text-indigo-400" />
                <h2 className="text-lg font-semibold">Inspect & Restore Save</h2>
              </div>
              <p className="text-sm text-slate-300">
                Decrypt and verify archive integrity in isolated staging before checkpointing and
                replacing the active Library database.
              </p>
            </div>

            <div className="space-y-4">
              <div className="space-y-1.5">
                <label htmlFor="restore-file" className="block text-xs font-medium text-slate-300">
                  Save Archive File (.rpgsave)
                </label>
                <input
                  id="restore-file"
                  type="file"
                  accept=".rpgsave,application/octet-stream"
                  onChange={(e) => {
                    const file = e.target.files?.[0] ?? null;
                    setRestoreFile(file);
                    setInspectSummary(null);
                    setConfirmReplace(false);
                    setRestoreStatus(null);
                  }}
                  className="block w-full text-xs text-slate-300 file:mr-4 file:rounded-lg file:border file:border-slate-700 file:bg-slate-900 file:px-4 file:py-2 file:text-xs file:font-medium file:text-slate-100 hover:file:bg-slate-800"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="restore-password" className="block text-xs font-medium text-slate-300">
                  Decryption Password
                </label>
                <input
                  id="restore-password"
                  type="password"
                  value={restorePassword}
                  onChange={(e) => {
                    setRestorePassword(e.target.value);
                    setInspectSummary(null);
                    setConfirmReplace(false);
                  }}
                  placeholder="Enter archive password"
                  autoComplete="current-password"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
                />
              </div>

              <button
                type="button"
                onClick={() => void handleInspect()}
                disabled={inspecting || restoring || Boolean(summaryError)}
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-indigo-300"
              >
                <Upload className="h-4 w-4" />
                <span>{inspecting ? 'Decrypting & Verifying...' : 'Inspect & Verify Archive'}</span>
              </button>
            </div>

            {inspectSummary && (
              <div className="space-y-4 border-t border-slate-800 pt-5">
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold text-white">Verified Archive Summary</h3>
                  <p className="text-xs text-slate-400 font-mono">
                    Created {new Date(inspectSummary.createdAt).toLocaleString()} · Format v
                    {inspectSummary.formatVersion} · Schema v{inspectSummary.schemaVersion}
                  </p>
                </div>

                <dl className="grid grid-cols-3 gap-4 text-xs">
                  <div>
                    <dt className="text-slate-400">Assets</dt>
                    <dd className="mt-0.5 text-base font-semibold font-mono tabular-nums text-white">
                      {inspectSummary.counts.assetCount}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-400">Versions</dt>
                    <dd className="mt-0.5 text-base font-semibold font-mono tabular-nums text-white">
                      {inspectSummary.counts.versionCount}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-400">Blobs</dt>
                    <dd className="mt-0.5 text-base font-semibold font-mono tabular-nums text-white">
                      {inspectSummary.counts.blobCount}
                    </dd>
                  </div>
                </dl>

                <ul className="space-y-1 text-xs text-slate-300">
                  {inspectSummary.compatibilityNotes.map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>

                <label className="flex items-start gap-2.5 text-xs text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={confirmReplace}
                    onChange={(e) => setConfirmReplace(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-950 text-indigo-500"
                  />
                  <span>
                    Replace the active Library database with this verified archive after saving a
                    recoverable pre-restore checkpoint.
                  </span>
                </label>

                <button
                  type="button"
                  onClick={() => void handleConfirmRestore()}
                  disabled={!confirmReplace || restoring}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-emerald-300"
                >
                  <ShieldCheck className="h-4 w-4" />
                  <span>{restoring ? 'Restoring Library...' : 'Confirm & Restore Library'}</span>
                </button>
              </div>
            )}

            {restoreStatus && (
              <div
                role={restoreStatus.kind === 'error' ? 'alert' : 'status'}
                className={`rounded-lg border px-4 py-3 text-xs leading-relaxed ${
                  restoreStatus.kind === 'error'
                    ? 'border-rose-500/40 bg-rose-950/30 text-rose-200'
                    : 'border-emerald-500/40 bg-emerald-950/30 text-emerald-200'
                }`}
              >
                {restoreStatus.text}
              </div>
            )}
          </div>
        </section>
  );

  if (embedded) {
    return (
      <div className="space-y-8">
        <div className="flex flex-wrap items-center justify-end gap-3">
          <button
            type="button"
            onClick={() => void loadSummary()}
            disabled={loadingSummary}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-100 hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingSummary ? 'animate-spin' : ''}`} />
            <span>Refresh Inventory</span>
          </button>
        </div>

        {sectionFocus === 'backup' ? (
          <>
            {backupSection}
            {overviewSection}
          </>
        ) : (
          <>
            {overviewSection}
            {backupSection}
          </>
        )}
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0b0f17] text-slate-100">
      <header className="border-b border-slate-800/90 bg-[#0d121c]">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-8 px-6 py-4">
          <a
            href="#overview"
            className="text-base font-semibold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            RPG Development Generation 2
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-300">
            <a
              href="#overview"
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Library Status
            </a>
            <a
              href="#assets"
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Assets
            </a>
            <a
              href="#pixel-editor"
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Pixel Editor
            </a>
            <a
              href="#export-save"
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Export Save
            </a>
            <a
              href="#restore-save"
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Restore Save
            </a>
          </nav>

          <button
            type="button"
            onClick={() => void loadSummary()}
            disabled={loadingSummary}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-xs font-medium text-slate-100 hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-indigo-400"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingSummary ? 'animate-spin' : ''}`} />
            <span>Refresh Library</span>
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-6 py-10 space-y-10">
        {overviewSection}
        {backupSection}

        <section id="assets" className="rounded-xl border border-slate-800 bg-[#111723] p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
            <div>
              <h2 className="text-base font-semibold text-white">Library Asset Retrieval</h2>
              <p className="text-xs text-slate-400 mt-1">
                Query persisted assets and inspect immutable version provenance and governance statuses.
              </p>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void loadAssets(assetSearchSlug);
              }}
              className="flex items-center gap-2"
            >
              <input
                type="search"
                aria-label="Filter assets by slug"
                value={assetSearchSlug}
                onChange={(e) => setAssetSearchSlug(e.target.value)}
                placeholder="Filter slug..."
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
              />
              <button
                type="submit"
                disabled={assetsLoading || Boolean(summaryError)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-800 disabled:opacity-50"
              >
                <Search className="h-3.5 w-3.5" />
                <span>Search</span>
              </button>
            </form>
          </div>

          {assetsError && (
            <div
              role="alert"
              className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-4 py-3 text-xs text-rose-200"
            >
              {assetsError}
            </div>
          )}

          {assetsLoading ? (
            <p className="text-xs text-slate-400">Loading persisted library assets...</p>
          ) : assetsList.length === 0 ? (
            <p className="text-xs text-slate-400">
              No matching assets stored in the active Library database.
            </p>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
              <ul className="divide-y divide-slate-800 rounded-lg border border-slate-800 bg-slate-950/50">
                {assetsList.map((item) => (
                  <li key={item.assetId} className="flex items-center justify-between gap-4 px-4 py-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-white truncate">{item.slug}</p>
                      <p className="text-xs text-slate-400 font-mono truncate">
                        {item.assetKind} · {item.logicalCategory} · {item.assetId}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void inspectAssetDetails(item.assetId)}
                      className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 shrink-0"
                    >
                      Inspect
                    </button>
                  </li>
                ))}
              </ul>

              <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-4 space-y-3">
                {selectedAssetLoading ? (
                  <p className="text-xs text-slate-400">Loading asset version records...</p>
                ) : selectedAssetError ? (
                  <p role="alert" className="text-xs text-rose-300">
                    {selectedAssetError}
                  </p>
                ) : selectedAsset ? (
                  <div className="space-y-3 text-xs">
                    <div>
                      <h3 className="text-sm font-semibold text-white">{selectedAsset.asset.slug}</h3>
                      <p className="text-slate-400 font-mono">
                        ID: {selectedAsset.asset.assetId} · Preferred:{' '}
                        {selectedAsset.asset.currentPreferredVersionId ?? 'none'}
                      </p>
                    </div>
                    <p className="text-slate-300">
                      Immutable Versions:{' '}
                      <span className="font-mono text-white">{selectedAsset.versions.length}</span>
                    </p>
                    {selectedAsset.preferredVersion && (
                      <div className="space-y-2 border-t border-slate-800 pt-2.5 text-slate-300">
                        <p>
                          Technical Validation:{' '}
                          <span className="font-mono text-white">
                            {selectedAsset.preferredVersion.records.technicalValidation.status}
                          </span>
                        </p>
                        <p>
                          Editorial Approval:{' '}
                          <span className="font-mono text-white">
                            {selectedAsset.preferredVersion.records.editorialApproval.status}
                          </span>
                        </p>
                        <p>
                          Compatibility Targets:{' '}
                          <span className="font-mono text-white">
                            {Object.keys(selectedAsset.preferredVersion.records.runtimeCompatibility).length}
                          </span>
                        </p>
                        <p>
                          Export Verifications:{' '}
                          <span className="font-mono text-white">
                            {Object.keys(selectedAsset.preferredVersion.records.assetExportVerifications).length}
                          </span>
                        </p>
                        <div className="pt-2">
                          <button
                            type="button"
                            disabled={editorLoading}
                            onClick={() =>
                              void openAssetVersionInEditor(
                                selectedAsset.asset,
                                selectedAsset.preferredVersion!,
                              )
                            }
                            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50 whitespace-nowrap"
                          >
                            <Brush className="h-3.5 w-3.5" />
                            <span>
                              {editorLoading ? 'Loading PNG...' : 'Edit Preferred Version in Pixel Editor'}
                            </span>
                          </button>
                        </div>
                      </div>
                    )}
                    {selectedAsset.versions.length > 0 && (
                      <div className="space-y-1.5 border-t border-slate-800 pt-2.5">
                        <p className="text-[11px] font-medium text-slate-400">Version History</p>
                        <ul className="space-y-1 max-h-40 overflow-auto">
                          {selectedAsset.versions.map((ver) => (
                            <li
                              key={ver.versionId}
                              className="flex items-center justify-between gap-2 rounded border border-slate-800/80 bg-slate-900/50 px-2.5 py-1.5"
                            >
                              <div className="min-w-0 font-mono text-[11px] text-slate-300 truncate">
                                v{ver.semver} · {ver.versionRelationships.versionClass} ·{' '}
                                {ver.versionRelationships.derivationOperation}
                              </div>
                              <button
                                type="button"
                                disabled={editorLoading}
                                onClick={() => void openAssetVersionInEditor(selectedAsset.asset, ver)}
                                className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-200 hover:bg-slate-800 shrink-0"
                              >
                                Edit
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-slate-400">
                    Select an asset from the list to inspect its immutable versions and governance records.
                  </p>
                )}
              </div>
            </div>
          )}
        </section>

        <section id="pixel-editor" className="space-y-5">
          <div className="rounded-xl border border-slate-800 bg-[#111723] p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
              <div>
                <h2 className="text-base font-semibold text-white">Shared Pixel Editor</h2>
                <p className="text-xs text-slate-400 mt-1">
                  Open an existing Library PNG above or start from arbitrary blank/local PNG dimensions.
                  Edits always save as new immutable derived versions.
                </p>
              </div>
              <label className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-100 hover:bg-slate-800 cursor-pointer whitespace-nowrap">
                <Upload className="h-3.5 w-3.5" />
                <span>Load Local PNG</span>
                <input
                  type="file"
                  accept="image/png"
                  onChange={(e) => {
                    const file = e.target.files?.[0] ?? null;
                    void handleLoadLocalPngFile(file);
                    e.target.value = '';
                  }}
                  className="sr-only"
                />
              </label>
            </div>

            <form
              onSubmit={handleCreateBlankCanvas}
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end"
            >
              <div className="space-y-1">
                <label htmlFor="new-canvas-slug" className="block text-xs text-slate-300">
                  Asset Slug
                </label>
                <input
                  id="new-canvas-slug"
                  type="text"
                  value={newCanvasSlug}
                  onChange={(e) => setNewCanvasSlug(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white focus:border-indigo-400 focus:outline-none"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="new-canvas-kind" className="block text-xs text-slate-300">
                  Asset Kind
                </label>
                <select
                  id="new-canvas-kind"
                  value={newCanvasKind}
                  onChange={(e) => setNewCanvasKind(e.target.value as AssetKind)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white focus:border-indigo-400 focus:outline-none"
                >
                  <option value="prop">prop</option>
                  <option value="character_body">character_body</option>
                  <option value="character_part">character_part</option>
                  <option value="monster">monster</option>
                  <option value="npc">npc</option>
                  <option value="equipment">equipment</option>
                  <option value="terrain_tile">terrain_tile</option>
                  <option value="vfx">vfx</option>
                  <option value="ui_icon">ui_icon</option>
                </select>
              </div>

              <div className="space-y-1">
                <label htmlFor="new-canvas-alpha" className="block text-xs text-slate-300">
                  Alpha Profile
                </label>
                <select
                  id="new-canvas-alpha"
                  value={newCanvasAlphaProfile}
                  onChange={(e) => setNewCanvasAlphaProfile(e.target.value as AlphaProfile)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white focus:border-indigo-400 focus:outline-none"
                >
                  <option value="binary_pixel_art">binary_pixel_art</option>
                  <option value="antialiased_rgba">antialiased_rgba</option>
                  <option value="additive_vfx">additive_vfx</option>
                </select>
              </div>

              <div className="space-y-1">
                <label htmlFor="new-canvas-width" className="block text-xs text-slate-300">
                  Width (px)
                </label>
                <input
                  id="new-canvas-width"
                  type="number"
                  min={1}
                  max={2048}
                  value={newCanvasWidth}
                  onChange={(e) => setNewCanvasWidth(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-mono text-white focus:border-indigo-400 focus:outline-none"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="new-canvas-height" className="block text-xs text-slate-300">
                  Height (px)
                </label>
                <input
                  id="new-canvas-height"
                  type="number"
                  min={1}
                  max={2048}
                  value={newCanvasHeight}
                  onChange={(e) => setNewCanvasHeight(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-mono text-white focus:border-indigo-400 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Open Blank Canvas</span>
              </button>
            </form>

            {editorNotice && (
              <div
                role="status"
                className="rounded-lg border border-emerald-500/40 bg-emerald-950/30 px-4 py-2.5 text-xs text-emerald-200"
              >
                {editorNotice}
              </div>
            )}

            {!editorSession && editorError && (
              <div
                role="alert"
                className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-4 py-2.5 text-xs text-rose-200"
              >
                {editorError}
              </div>
            )}
          </div>

          {editorSession && (
            <PixelEditor
              key={editorSession.sessionId}
              initialWidth={editorSession.width}
              initialHeight={editorSession.height}
              initialPixels={editorSession.initialPixels}
              sourceAlphaProfile={editorSession.sourceAlphaProfile}
              assetContext={editorSession.context}
              isSaving={editorSaving}
              saveError={editorError}
              onSave={handleSaveFromEditor}
              onCancel={() => {
                setEditorSession(null);
                setEditorError(null);
              }}
            />
          )}
        </section>
      </main>
    </div>
  );
}
