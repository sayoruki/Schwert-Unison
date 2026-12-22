import { useRef, useState } from 'react';
import { FlaskConical, Trash2, Upload } from 'lucide-react';
import {
  CAELIA_64_QA_BADGE_LABEL,
  CAELIA_64_QA_DISPLAY_NAME,
  DISPOSABLE_CAELIA_64_GROUND_ANCHOR,
  DISPOSABLE_PREVIEW_DIRECTIONS,
  type DisposableDirectionalPreview,
  type DisposablePreviewDirectionId,
  createDisposablePreviewFromBuffers,
  isCaelia64QaPreviewVerified,
  parseDirectionLabelFromFilename,
  validateCaelia64QaEntries,
} from '../../character-playground/disposablePreview.ts';
import { decodePngBlobToPixelBuffer } from '../../pixel-editor/index.ts';

export interface DisposablePreviewPanelProps {
  activePreview: DisposableDirectionalPreview | null;
  onLoadPreview: (preview: DisposableDirectionalPreview) => void;
  onDiscardPreview: () => void;
}

async function computeSha256Hex(bytes: ArrayBuffer): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle?.digest) {
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(hash))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return 'sha256-unavailable';
}

export function DisposablePreviewPanel({
  activePreview,
  onLoadPreview,
  onDiscardPreview,
}: DisposablePreviewPanelProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleFilesSelected = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setError(null);
    setLoading(true);
    try {
      const entries: Array<{
        directionId: DisposablePreviewDirectionId;
        fileName: string;
        sha256: string;
        byteLength: number;
        buffer: Awaited<ReturnType<typeof decodePngBlobToPixelBuffer>>;
      }> = [];
      const seen = new Set<DisposablePreviewDirectionId>();
      const rejected: string[] = [];

      for (const file of Array.from(files)) {
        const dir = parseDirectionLabelFromFilename(file.name);
        if (!dir) {
          rejected.push(`${file.name} (unrecognized direction label)`);
          continue;
        }
        if (seen.has(dir)) {
          rejected.push(`${file.name} (duplicate slot ${dir})`);
          continue;
        }
        const bytes = await file.arrayBuffer();
        const sha256 = await computeSha256Hex(bytes);
        const buffer = await decodePngBlobToPixelBuffer(new Blob([bytes], { type: 'image/png' }));
        seen.add(dir);
        entries.push({
          directionId: dir,
          fileName: file.name,
          sha256,
          byteLength: bytes.byteLength,
          buffer,
        });
      }

      if (entries.length === 0) {
        setError(
          rejected.length > 0
            ? `No valid direction PNGs loaded: ${rejected.join(', ')}`
            : 'No valid PNG files selected.',
        );
        return;
      }

      const qaValidation = validateCaelia64QaEntries(entries);
      if (!qaValidation.ok && qaValidation.mismatches.length > 0) {
        setError(
          `QA verification rejected candidate PNGs (zero substitution applied): ${qaValidation.mismatches.join('; ')}`,
        );
        return;
      }

      if (rejected.length > 0) {
        setError(`Skipped: ${rejected.join(', ')}`);
      }

      const preview = createDisposablePreviewFromBuffers({
        previewId: `caelia-qa-${Date.now().toString(36)}`,
        label: qaValidation.ok
          ? CAELIA_64_QA_DISPLAY_NAME
          : `In-Memory QA Preview (${entries.length}/8 dirs)`,
        groundAnchor: { ...DISPOSABLE_CAELIA_64_GROUND_ANCHOR },
        entries,
      });
      onLoadPreview(preview);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to decode PNG files in memory.');
    } finally {
      setLoading(false);
      if (inputRef.current) {
        inputRef.current.value = '';
      }
    }
  };

  return (
    <section className="rounded-xl border border-amber-500/35 bg-[#0d121c] p-3.5 space-y-2.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-amber-300 font-semibold uppercase tracking-wider text-[11px]">
          <FlaskConical className="h-3.5 w-3.5 shrink-0" />
          <span>In-Memory QA Preview</span>
        </div>
        <span className="font-mono text-[10px] text-amber-200/80">Ephemeral</span>
      </div>

      <p className="text-[11px] leading-snug text-slate-400">
        Loads local directional PNGs (e.g. <span className="font-mono text-slate-300">S_64.png</span>–
        <span className="font-mono text-slate-300">SW_64.png</span>) strictly in memory. Never writes
        to SQLite Library or LocalFsBlobStore.
      </p>

      <input
        ref={inputRef}
        type="file"
        accept="image/png"
        multiple
        className="hidden"
        aria-label="Load local directional QA PNG files"
        onChange={(e) => void handleFilesSelected(e.target.files)}
      />

      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={loading}
          onClick={() => inputRef.current?.click()}
          className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-950/30 px-2.5 py-1.5 text-[11px] font-medium text-amber-200 hover:bg-amber-900/40 disabled:opacity-50"
        >
          <Upload className="h-3.5 w-3.5 shrink-0" />
          <span>{loading ? 'Decoding...' : activePreview ? 'Replace PNGs' : 'Load 8-Dir PNGs'}</span>
        </button>

        {activePreview && (
          <button
            type="button"
            onClick={onDiscardPreview}
            className="inline-flex items-center justify-center gap-1 rounded-lg border border-rose-500/40 bg-rose-950/30 px-2.5 py-1.5 text-[11px] font-medium text-rose-200 hover:bg-rose-900/40"
          >
            <Trash2 className="h-3.5 w-3.5 shrink-0" />
            <span>Discard</span>
          </button>
        )}
      </div>

      {error && (
        <div role="alert" className="rounded border border-rose-500/40 bg-rose-950/30 p-2 text-[11px] text-rose-200">
          {error}
        </div>
      )}

      {activePreview && (
        <div className="space-y-1.5 rounded-lg border border-slate-800 bg-slate-950/70 p-2">
          {isCaelia64QaPreviewVerified(activePreview) && (
            <div className="text-[10px] font-semibold uppercase tracking-wider text-amber-300">
              {CAELIA_64_QA_BADGE_LABEL} · 8/8 SHA-256 verified
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-1 text-[11px]">
            <span className="font-medium text-slate-200">{activePreview.label}</span>
            <span className="font-mono text-[10px] text-slate-400">
              Anchor ({activePreview.groundAnchor.groundAnchorX}, {activePreview.groundAnchor.groundAnchorY})
            </span>
          </div>
          <div className="grid grid-cols-4 gap-1">
            {DISPOSABLE_PREVIEW_DIRECTIONS.map((dir) => {
              const slot = activePreview.slots[dir];
              return (
                <div
                  key={dir}
                  className={`rounded border px-1.5 py-1 text-center font-mono text-[10px] ${
                    slot
                      ? 'border-emerald-500/40 bg-emerald-950/25 text-emerald-200'
                      : 'border-slate-800 bg-slate-900/50 text-slate-500'
                  }`}
                  title={
                    slot
                      ? `${slot.fileName} (${slot.width}×${slot.height}, sha256:${slot.sha256.slice(0, 12)})`
                      : `${dir}: empty`
                  }
                >
                  <div>{dir}</div>
                  <div className="text-[9px] text-slate-400">
                    {slot ? `${slot.width}×${slot.height}` : '—'}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
