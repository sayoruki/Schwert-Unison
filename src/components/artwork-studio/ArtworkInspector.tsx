import { useEffect, useState } from 'react';
import { Check, Copy, Layers, Maximize2, Minus, Plus } from 'lucide-react';
import {
  decodePngBlobToPixelBuffer,
  inspectPixelBufferAlpha,
} from '../../pixel-editor/index.ts';
import type { AlphaInspectionSummary, CanvasBackgroundMode } from '../../pixel-editor/index.ts';
import { type AssetVersionDetail, CHECKERBOARD_STYLE, formatShortTimestamp } from './types.ts';

export interface ArtworkInspectorProps {
  assetSlug: string;
  assetKind: string;
  logicalCategoryLabel: string;
  version: AssetVersionDetail;
  blobRole: string | null;
  isPreferred: boolean;
  onEditVersion: (version: AssetVersionDetail) => void;
  onOpenInLayerStudio?: (version: AssetVersionDetail) => void;
}

const INSPECT_ZOOMS = [1, 2, 4, 6, 8, 12, 16] as const;

export function ArtworkInspector({
  assetSlug,
  assetKind,
  logicalCategoryLabel,
  version,
  blobRole,
  isPreferred,
  onEditVersion,
  onOpenInLayerStudio,
}: ArtworkInspectorProps) {
  const [zoomMode, setZoomMode] = useState<'fit' | number>('fit');
  const [backdrop, setBackdrop] = useState<CanvasBackgroundMode>('checkerboard');
  const [crispRendering, setCrispRendering] = useState(true);
  const [copiedSha, setCopiedSha] = useState(false);

  const [alphaSummary, setAlphaSummary] = useState<AlphaInspectionSummary | null>(null);
  const [byteLength, setByteLength] = useState<number | null>(null);
  const [decodeError, setDecodeError] = useState<string | null>(null);
  const [imageFailed, setImageFailed] = useState(false);

  const sha256 = version.versionRelationships.sourceBlobSha256;
  const dims = version.metrics.originalSourceDimensions;
  const blobUrl = `/api/library/blobs/${encodeURIComponent(sha256)}`;
  const isOriginal = version.versionRelationships.versionClass === 'ORIGINAL';

  useEffect(() => {
    let cancelled = false;
    setAlphaSummary(null);
    setByteLength(null);
    setDecodeError(null);
    setImageFailed(false);

    (async () => {
      try {
        const res = await fetch(blobUrl);
        if (!res.ok) {
          if (!cancelled) setDecodeError(`Unable to fetch PNG blob (${res.status}).`);
          return;
        }
        const blob = await res.blob();
        if (!cancelled) setByteLength(blob.size);
        const decoded = await decodePngBlobToPixelBuffer(blob);
        const summary = inspectPixelBufferAlpha(decoded, version.alphaProfile);
        if (!cancelled) {
          setAlphaSummary(summary);
        }
      } catch (err) {
        if (!cancelled) {
          setDecodeError(
            err instanceof Error ? err.message : 'Unable to decode PNG transparency channels.',
          );
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [blobUrl, version.alphaProfile]);

  const handleCopySha = async () => {
    try {
      await navigator.clipboard.writeText(sha256);
      setCopiedSha(true);
      setTimeout(() => setCopiedSha(false), 1800);
    } catch {
      // Ignore clipboard API failure
    }
  };

  const backdropStyle =
    backdrop === 'checkerboard'
      ? CHECKERBOARD_STYLE
      : backdrop === 'dark'
        ? { backgroundColor: '#090d16' }
        : backdrop === 'mid_gray'
          ? { backgroundColor: '#475569' }
          : { backgroundColor: '#e2e8f0' };

  const numericZoom = typeof zoomMode === 'number' ? zoomMode : 1;

  return (
    <section className="rounded-xl border border-slate-800 bg-[#111723] overflow-hidden">
      {/* Toolbar Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 bg-[#0d121c] px-5 py-3.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="text-sm font-semibold text-white">
              Inspecting v{version.semver} ({isOriginal ? 'Original Source' : 'Derived Version'})
            </h3>
            {isPreferred && (
              <span className="text-xs font-medium text-indigo-300">· Current Preferred</span>
            )}
          </div>
          <p className="text-xs text-slate-400 mt-0.5 truncate">
            {assetSlug} · {logicalCategoryLabel} · {assetKind} ·{' '}
            <span className="font-mono">{dims.width}×{dims.height} px</span> · Read-only inspection
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center rounded-lg border border-slate-700 bg-slate-900 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setZoomMode('fit')}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors whitespace-nowrap ${
                zoomMode === 'fit'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              Fit
            </button>
            <button
              type="button"
              aria-label="Zoom out"
              onClick={() =>
                setZoomMode((prev) => {
                  const cur = prev === 'fit' ? 2 : prev;
                  const idx = INSPECT_ZOOMS.findIndex((z) => z >= cur);
                  const nextIdx = Math.max(0, (idx === -1 ? 0 : idx) - 1);
                  return INSPECT_ZOOMS[nextIdx];
                })
              }
              className="p-1 text-slate-300 hover:text-white"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <span className="px-1.5 font-mono tabular-nums text-white min-w-[3.2rem] text-center">
              {zoomMode === 'fit' ? 'Fit' : `${zoomMode}×`}
            </span>
            <button
              type="button"
              aria-label="Zoom in"
              onClick={() =>
                setZoomMode((prev) => {
                  const cur = prev === 'fit' ? 1 : prev;
                  const idx = INSPECT_ZOOMS.findIndex((z) => z > cur);
                  return idx === -1 ? INSPECT_ZOOMS[INSPECT_ZOOMS.length - 1] : INSPECT_ZOOMS[idx];
                })
              }
              className="p-1 text-slate-300 hover:text-white"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          <select
            aria-label="Inspection backdrop"
            value={backdrop}
            onChange={(e) => setBackdrop(e.target.value as CanvasBackgroundMode)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-400 focus:outline-none"
          >
            <option value="checkerboard">Checkerboard</option>
            <option value="dark">Dark</option>
            <option value="mid_gray">Mid Gray</option>
            <option value="light">Light</option>
          </select>

          <button
            type="button"
            onClick={() => setCrispRendering((v) => !v)}
            className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap ${
              crispRendering
                ? 'border-indigo-500/60 bg-indigo-950/40 text-indigo-200'
                : 'border-slate-700 bg-slate-900 text-slate-300'
            }`}
          >
            {crispRendering ? 'Nearest (Pixel Crisp)' : 'Smooth Scaling'}
          </button>

          {onOpenInLayerStudio && (
            <button
              type="button"
              onClick={() => onOpenInLayerStudio(version)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-800 whitespace-nowrap"
            >
              <Layers className="h-3.5 w-3.5" />
              <span>Separate in Layer Studio</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => onEditVersion(version)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 whitespace-nowrap"
          >
            <Maximize2 className="h-3.5 w-3.5" />
            <span>Open in Pixel Editor</span>
          </button>
        </div>
      </div>

      {/* Inspection Split: Main Preview + Native 1:1 & Telemetry */}
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_310px]">
        <div
          className="flex min-h-[340px] max-h-[520px] items-center justify-center overflow-auto p-6"
          style={backdropStyle}
        >
          {imageFailed ? (
            <div className="rounded-lg border border-rose-500/40 bg-rose-950/60 px-4 py-3 text-xs text-rose-200">
              Unable to display PNG artwork from blob storage.
            </div>
          ) : zoomMode === 'fit' ? (
            <img
              src={blobUrl}
              alt={`${assetSlug} v${version.semver}`}
              referrerPolicy="no-referrer"
              onError={() => setImageFailed(true)}
              style={{ imageRendering: crispRendering ? 'pixelated' : 'auto' }}
              className="max-h-[440px] max-w-full object-contain"
            />
          ) : (
            <img
              src={blobUrl}
              alt={`${assetSlug} v${version.semver}`}
              referrerPolicy="no-referrer"
              onError={() => setImageFailed(true)}
              style={{
                imageRendering: crispRendering ? 'pixelated' : 'auto',
                width: `${dims.width * numericZoom}px`,
                height: `${dims.height * numericZoom}px`,
              }}
              className="shrink-0 max-w-none"
            />
          )}
        </div>

        <div className="border-t xl:border-t-0 xl:border-l border-slate-800 bg-[#0d121c] p-4 space-y-4 text-xs">
          {/* 1:1 Native Preview */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-200">1:1 Native Preview</span>
              <span className="font-mono tabular-nums text-slate-400">
                {dims.width}×{dims.height}
              </span>
            </div>
            <div
              className="flex min-h-[96px] max-h-[160px] items-center justify-center overflow-auto rounded-lg border border-slate-800 p-3"
              style={backdropStyle}
            >
              {!imageFailed && (
                <img
                  src={blobUrl}
                  alt={`${assetSlug} native 1:1`}
                  referrerPolicy="no-referrer"
                  onError={() => setImageFailed(true)}
                  style={{
                    imageRendering: 'pixelated',
                    width: `${dims.width}px`,
                    height: `${dims.height}px`,
                  }}
                  className="shrink-0 max-w-none"
                />
              )}
            </div>
          </div>

          {/* Pixel & Alpha Inspection */}
          <div className="space-y-2 border-t border-slate-800 pt-3">
            <p className="font-semibold text-slate-200">Alpha & Pixel Breakdown</p>
            {decodeError ? (
              <p className="text-rose-300">{decodeError}</p>
            ) : (
              <dl className="grid grid-cols-2 gap-y-1.5 gap-x-2">
                <dt className="text-slate-400">Alpha Profile</dt>
                <dd className="text-right font-mono text-indigo-300">{version.alphaProfile}</dd>
                <dt className="text-slate-400">Opaque Pixels</dt>
                <dd className="text-right font-mono tabular-nums text-white">
                  {alphaSummary ? alphaSummary.opaquePixels : '...'}
                </dd>
                <dt className="text-slate-400">Semi-Transparent</dt>
                <dd className="text-right font-mono tabular-nums text-white">
                  {alphaSummary ? alphaSummary.semiTransparentPixels : '...'}
                </dd>
                <dt className="text-slate-400">Transparent</dt>
                <dd className="text-right font-mono tabular-nums text-white">
                  {alphaSummary ? alphaSummary.transparentPixels : '...'}
                </dd>
              </dl>
            )}
          </div>

          {/* Integrity & Governance */}
          <div className="space-y-2 border-t border-slate-800 pt-3">
            <p className="font-semibold text-slate-200">Integrity & Governance</p>
            <dl className="grid grid-cols-2 gap-y-1.5 gap-x-2">
              <dt className="text-slate-400">Blob Role</dt>
              <dd className="text-right font-mono text-white">{blobRole ?? 'UNKNOWN'}</dd>
              <dt className="text-slate-400">Version Class</dt>
              <dd className="text-right font-mono text-white">
                {version.versionRelationships.versionClass}
              </dd>
              <dt className="text-slate-400">Operation</dt>
              <dd className="text-right font-mono text-white">
                {version.versionRelationships.derivationOperation}
              </dd>
              <dt className="text-slate-400">Tech Validation</dt>
              <dd className="text-right font-mono text-white">
                {version.records.technicalValidation.status}
              </dd>
              <dt className="text-slate-400">Editorial Review</dt>
              <dd className="text-right font-mono text-white">
                {version.records.editorialApproval.status}
              </dd>
              <dt className="text-slate-400">Blob Size</dt>
              <dd className="text-right font-mono tabular-nums text-white">
                {byteLength !== null ? `${byteLength.toLocaleString()} B` : '...'}
              </dd>
              <dt className="text-slate-400">Author</dt>
              <dd className="text-right font-mono text-slate-200 truncate">
                {version.versionRelationships.authorId}
              </dd>
              <dt className="text-slate-400">Created</dt>
              <dd className="text-right text-slate-200">
                {formatShortTimestamp(version.versionRelationships.createdAt)}
              </dd>
            </dl>

            <div className="pt-1 space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-slate-400">SHA-256 Digest</span>
                <button
                  type="button"
                  onClick={() => void handleCopySha()}
                  className="inline-flex items-center gap-1 text-[11px] text-indigo-300 hover:text-indigo-200"
                >
                  {copiedSha ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  <span>{copiedSha ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
              <p className="break-all rounded border border-slate-800 bg-slate-950 px-2 py-1.5 font-mono text-[11px] text-slate-300">
                {sha256}
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
