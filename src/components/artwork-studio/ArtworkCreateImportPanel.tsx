import { useEffect, useRef, useState } from 'react';
import { Brush, CopyPlus, Plus, Upload, X } from 'lucide-react';
import {
  type ArtworkCatalogItem,
  type ArtworkCategory,
  normalizeSlug,
} from '../../artwork-studio/index.ts';
import type { AlphaProfile, AssetKind } from '../../contracts/common.ts';
import {
  type AlphaInspectionSummary,
  decodePngBlobToPixelBuffer,
  inspectPixelBufferAlpha,
  uint8ArrayToBase64,
} from '../../pixel-editor/index.ts';
import { CHECKERBOARD_STYLE } from './types.ts';

export type CreateImportTab = 'import_png' | 'blank_canvas' | 'from_library';

export interface ArtworkCreateImportPanelProps {
  initialTab: CreateImportTab;
  categories: ArtworkCategory[];
  catalogItems: ArtworkCatalogItem[];
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onImportPngSaveDirect: (input: {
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
  }) => Promise<boolean>;
  onOpenBufferInEditor: (input: {
    displayName: string;
    slug: string;
    assetKind: AssetKind;
    logicalCategory: string;
    tags: string[];
    description: string;
    sourceAttribution: string;
    alphaProfile: AlphaProfile;
    width: number;
    height: number;
    initialPixels?: Uint8ClampedArray;
    sourceFileOriginalName?: string;
    sourceAssetRef?: { assetId: string; versionId: string };
  }) => void;
  onCreateStandaloneFromLibrary: (input: {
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
  }) => Promise<boolean>;
  onOpenLibraryAssetInEditor: (assetId: string) => Promise<void>;
}

const DIMENSION_PRESETS = [
  { label: '16×16', w: 16, h: 16 },
  { label: '24×24', w: 24, h: 24 },
  { label: '32×32', w: 32, h: 32 },
  { label: '48×48', w: 48, h: 48 },
  { label: '64×64', w: 64, h: 64 },
  { label: '96×73', w: 96, h: 73 },
  { label: '128×128', w: 128, h: 128 },
] as const;

export function ArtworkCreateImportPanel({
  initialTab,
  categories,
  catalogItems,
  busy,
  error,
  onClose,
  onImportPngSaveDirect,
  onOpenBufferInEditor,
  onCreateStandaloneFromLibrary,
  onOpenLibraryAssetInEditor,
}: ArtworkCreateImportPanelProps) {
  const [tab, setTab] = useState<CreateImportTab>(initialTab);
  const [displayName, setDisplayName] = useState('New RPG Artwork');
  const [slug, setSlug] = useState('new-rpg-artwork');
  const [slugTouched, setSlugTouched] = useState(false);
  const [logicalCategory, setLogicalCategory] = useState(
    categories[0]?.id ?? 'props_and_objects',
  );
  const [assetKind, setAssetKind] = useState<AssetKind>(
    categories[0]?.defaultAssetKind ?? 'prop',
  );
  const [tagsText, setTagsText] = useState('');
  const [description, setDescription] = useState('');
  const [sourceAttribution, setSourceAttribution] = useState('');
  const [notes, setNotes] = useState('');
  const [alphaProfile, setAlphaProfile] = useState<AlphaProfile>('binary_pixel_art');

  // Blank canvas dimensions
  const [blankWidth, setBlankWidth] = useState(32);
  const [blankHeight, setBlankHeight] = useState(32);

  // Local PNG import state
  const [localError, setLocalError] = useState<string | null>(null);
  const [importedFile, setImportedFile] = useState<{
    fileName: string;
    rawBytes: Uint8Array;
    previewUrl: string;
    width: number;
    height: number;
    pixels: Uint8ClampedArray;
    alphaSummary: AlphaInspectionSummary;
  } | null>(null);

  // Derive from library state
  const [sourceAssetId, setSourceAssetId] = useState<string>(catalogItems[0]?.asset.assetId ?? '');

  const previewUrlRef = useRef<string | null>(null);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (!sourceAssetId && catalogItems.length > 0) {
      setSourceAssetId(catalogItems[0].asset.assetId);
    }
  }, [catalogItems, sourceAssetId]);

  useEffect(() => {
    return () => {
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
      }
    };
  }, []);

  const handleCategoryChange = (nextCatId: string) => {
    setLogicalCategory(nextCatId);
    const match = categories.find((c) => c.id === nextCatId);
    if (match) {
      setAssetKind(match.defaultAssetKind);
    }
  };

  const handleNameChange = (value: string) => {
    setDisplayName(value);
    if (!slugTouched) {
      const normalized = normalizeSlug(value);
      if (normalized) {
        setSlug(normalized);
      }
    }
  };

  const parseTags = (): string[] =>
    Array.from(
      new Set(
        tagsText
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
      ),
    );

  const handlePickPngFile = async (file: File | null) => {
    if (!file) return;
    setLocalError(null);
    try {
      const arrayBuf = await file.arrayBuffer();
      const rawBytes = new Uint8Array(arrayBuf);
      const decoded = await decodePngBlobToPixelBuffer(file);
      const alphaSummary = inspectPixelBufferAlpha(decoded, 'antialiased_rgba');

      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
      }
      const previewUrl = URL.createObjectURL(file);
      previewUrlRef.current = previewUrl;

      const cleanBase = file.name.replace(/\.png$/i, '');
      setDisplayName(cleanBase);
      setSlug(normalizeSlug(cleanBase) || `imported-artwork-${Date.now()}`);
      setSlugTouched(false);
      setAlphaProfile(alphaSummary.effectiveAlphaProfile);

      setImportedFile({
        fileName: file.name,
        rawBytes,
        previewUrl,
        width: decoded.width,
        height: decoded.height,
        pixels: decoded.data,
        alphaSummary,
      });
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : 'Selected file is not a valid transparent PNG image.',
      );
      setImportedFile(null);
    }
  };

  const selectedLibraryItem =
    catalogItems.find((i) => i.asset.assetId === sourceAssetId) ?? null;

  return (
    <section className="rounded-xl border border-slate-700 bg-[#111723] overflow-hidden">
      {/* Header & Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 bg-[#0d121c] px-5 py-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold text-white mr-2">Create or Import Artwork</h2>
          <div className="flex items-center gap-1 rounded-lg bg-slate-900 p-1">
            <button
              type="button"
              onClick={() => setTab('import_png')}
              className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                tab === 'import_png'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              Import PNG
            </button>
            <button
              type="button"
              onClick={() => setTab('blank_canvas')}
              className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                tab === 'blank_canvas'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              Blank Canvas
            </button>
            <button
              type="button"
              onClick={() => setTab('from_library')}
              className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                tab === 'from_library'
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              From Library Asset
            </button>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
          <span>Close</span>
        </button>
      </div>

      {(error || localError) && (
        <div
          role="alert"
          className="border-b border-rose-500/40 bg-rose-950/30 px-5 py-2.5 text-xs text-rose-200"
        >
          {error ?? localError}
        </div>
      )}

      <div className="p-5 space-y-5 text-xs">
        {tab === 'import_png' && (
          <div className="grid grid-cols-1 lg:grid-cols-[260px_minmax(0,1fr)] gap-5 items-start">
            <div className="space-y-3">
              <label className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-slate-700 bg-slate-950/60 p-5 text-center cursor-pointer hover:border-indigo-400 transition-colors">
                <Upload className="h-5 w-5 text-indigo-400" />
                <span className="font-medium text-white">Choose Transparent PNG</span>
                <span className="text-[11px] text-slate-400">
                  Original dimensions and alpha channels are preserved verbatim.
                </span>
                <input
                  type="file"
                  accept="image/png"
                  onChange={(e) => {
                    const file = e.target.files?.[0] ?? null;
                    void handlePickPngFile(file);
                    e.target.value = '';
                  }}
                  className="sr-only"
                />
              </label>

              {importedFile && (
                <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 space-y-2.5">
                  <div
                    className="flex h-36 items-center justify-center overflow-hidden rounded-md border border-slate-800 p-2"
                    style={CHECKERBOARD_STYLE}
                  >
                    <img
                      src={importedFile.previewUrl}
                      alt={importedFile.fileName}
                      style={{ imageRendering: 'pixelated' }}
                      className="max-h-full max-w-full object-contain"
                    />
                  </div>
                  <dl className="grid grid-cols-2 gap-1 text-[11px]">
                    <dt className="text-slate-400">Dimensions</dt>
                    <dd className="text-right font-mono tabular-nums text-white">
                      {importedFile.width}×{importedFile.height} px
                    </dd>
                    <dt className="text-slate-400">Opaque / Semi / Clear</dt>
                    <dd className="text-right font-mono tabular-nums text-slate-200">
                      {importedFile.alphaSummary.opaquePixels} /{' '}
                      {importedFile.alphaSummary.semiTransparentPixels} /{' '}
                      {importedFile.alphaSummary.transparentPixels}
                    </dd>
                    <dt className="text-slate-400">Detected Alpha</dt>
                    <dd className="text-right font-mono text-indigo-300">
                      {importedFile.alphaSummary.effectiveAlphaProfile}
                    </dd>
                  </dl>
                </div>
              )}
            </div>

            <div className="space-y-4">
              <MetadataInputs
                displayName={displayName}
                slug={slug}
                logicalCategory={logicalCategory}
                assetKind={assetKind}
                alphaProfile={alphaProfile}
                tagsText={tagsText}
                description={description}
                sourceAttribution={sourceAttribution}
                notes={notes}
                categories={categories}
                onDisplayNameChange={handleNameChange}
                onSlugChange={(v) => {
                  setSlugTouched(true);
                  setSlug(v);
                }}
                onCategoryChange={handleCategoryChange}
                onKindChange={setAssetKind}
                onAlphaProfileChange={setAlphaProfile}
                onTagsChange={setTagsText}
                onDescriptionChange={setDescription}
                onAttributionChange={setSourceAttribution}
                onNotesChange={setNotes}
              />

              <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={!importedFile || busy}
                  onClick={() => {
                    if (!importedFile) return;
                    onOpenBufferInEditor({
                      displayName: displayName.trim() || slug.trim(),
                      slug: slug.trim() || 'imported-png',
                      assetKind,
                      logicalCategory,
                      tags: parseTags(),
                      description: description.trim(),
                      sourceAttribution: sourceAttribution.trim(),
                      alphaProfile,
                      width: importedFile.width,
                      height: importedFile.height,
                      initialPixels: importedFile.pixels,
                      sourceFileOriginalName: importedFile.fileName,
                    });
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-100 hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                >
                  <Brush className="h-3.5 w-3.5" />
                  <span>Open in Pixel Editor Before Saving</span>
                </button>
                <button
                  type="button"
                  disabled={!importedFile || !slug.trim() || busy}
                  onClick={() => {
                    if (!importedFile) return;
                    void onImportPngSaveDirect({
                      displayName: displayName.trim() || slug.trim(),
                      slug: slug.trim(),
                      assetKind,
                      logicalCategory,
                      tags: parseTags(),
                      description: description.trim(),
                      sourceAttribution: sourceAttribution.trim(),
                      notes: notes.trim() || undefined,
                      alphaProfile,
                      sourceFileOriginalName: importedFile.fileName,
                      pngBytes: importedFile.rawBytes,
                    });
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50 whitespace-nowrap"
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>{busy ? 'Importing...' : 'Import & Save Original to Library'}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {tab === 'blank_canvas' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[140px_140px_1fr] gap-3.5 items-end">
              <div className="space-y-1">
                <label htmlFor="studio-blank-w" className="block font-medium text-slate-300">
                  Width (px)
                </label>
                <input
                  id="studio-blank-w"
                  type="number"
                  min={1}
                  max={2048}
                  value={blankWidth}
                  onChange={(e) => setBlankWidth(Number(e.target.value))}
                  className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-mono text-white focus:border-indigo-400 focus:outline-none"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="studio-blank-h" className="block font-medium text-slate-300">
                  Height (px)
                </label>
                <input
                  id="studio-blank-h"
                  type="number"
                  min={1}
                  max={2048}
                  value={blankHeight}
                  onChange={(e) => setBlankHeight(Number(e.target.value))}
                  className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-mono text-white focus:border-indigo-400 focus:outline-none"
                />
              </div>
              <div className="space-y-1">
                <span className="block font-medium text-slate-300">
                  Optional Dimension Helpers (Any Custom Size Supported)
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {DIMENSION_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => {
                        setBlankWidth(preset.w);
                        setBlankHeight(preset.h);
                      }}
                      className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] font-mono text-slate-200 hover:bg-slate-800"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <MetadataInputs
              displayName={displayName}
              slug={slug}
              logicalCategory={logicalCategory}
              assetKind={assetKind}
              alphaProfile={alphaProfile}
              tagsText={tagsText}
              description={description}
              sourceAttribution={sourceAttribution}
              notes={notes}
              categories={categories}
              onDisplayNameChange={handleNameChange}
              onSlugChange={(v) => {
                setSlugTouched(true);
                setSlug(v);
              }}
              onCategoryChange={handleCategoryChange}
              onKindChange={setAssetKind}
              onAlphaProfileChange={setAlphaProfile}
              onTagsChange={setTagsText}
              onDescriptionChange={setDescription}
              onAttributionChange={setSourceAttribution}
              onNotesChange={setNotes}
            />

            <div className="flex justify-end pt-2">
              <button
                type="button"
                disabled={!slug.trim() || busy}
                onClick={() => {
                  const w = Math.max(1, Math.min(2048, Math.floor(blankWidth || 32)));
                  const h = Math.max(1, Math.min(2048, Math.floor(blankHeight || 32)));
                  onOpenBufferInEditor({
                    displayName: displayName.trim() || slug.trim(),
                    slug: slug.trim(),
                    assetKind,
                    logicalCategory,
                    tags: parseTags(),
                    description: description.trim(),
                    sourceAttribution: sourceAttribution.trim(),
                    alphaProfile,
                    width: w,
                    height: h,
                    sourceFileOriginalName: `${slug.trim()}.png`,
                  });
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50 whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Create Blank Canvas in Pixel Editor</span>
              </button>
            </div>
          </div>
        )}

        {tab === 'from_library' && (
          <div className="space-y-4">
            {catalogItems.length === 0 ? (
              <p className="text-slate-400">
                No Library artwork available yet. Import a PNG or create a blank artwork first.
              </p>
            ) : (
              <>
                <div className="space-y-1">
                  <label htmlFor="studio-source-asset" className="block font-medium text-slate-300">
                    Select Existing Library Artwork
                  </label>
                  <select
                    id="studio-source-asset"
                    value={sourceAssetId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setSourceAssetId(nextId);
                      const picked = catalogItems.find((i) => i.asset.assetId === nextId);
                      if (picked) {
                        setDisplayName(`${picked.metadata.displayName} Copy`);
                        setSlug(normalizeSlug(`${picked.asset.slug}-derived`) || `${picked.asset.slug}-derived`);
                        setSlugTouched(false);
                        setLogicalCategory(picked.asset.logicalCategory);
                        setAssetKind(picked.asset.assetKind);
                        setAlphaProfile(picked.preferredVersion?.alphaProfile ?? 'binary_pixel_art');
                        setSourceAttribution(
                          `Derived from ${picked.metadata.displayName} (${picked.asset.assetId})`,
                        );
                      }
                    }}
                    className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none"
                  >
                    {catalogItems.map((item) => (
                      <option key={item.asset.assetId} value={item.asset.assetId}>
                        {item.metadata.displayName} ({item.asset.slug} · v
                        {item.preferredVersion?.semver ?? '0.0.0'} ·{' '}
                        {item.preferredVersion?.dimensions.width ?? '?'}×
                        {item.preferredVersion?.dimensions.height ?? '?'})
                      </option>
                    ))}
                  </select>
                </div>

                {selectedLibraryItem?.preferredVersion && (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/60 p-3.5">
                    <div className="space-y-0.5">
                      <p className="font-medium text-white">
                        Option A: Derive New Immutable Version on &ldquo;
                        {selectedLibraryItem.metadata.displayName}&rdquo;
                      </p>
                      <p className="text-[11px] text-slate-400">
                        Opens the preferred version in the Shared Pixel Editor and saves a connected
                        derived version (`CANONICAL_ARTWORK`).
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void onOpenLibraryAssetInEditor(selectedLibraryItem.asset.assetId)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap"
                    >
                      <Brush className="h-3.5 w-3.5" />
                      <span>Edit & Derive Version</span>
                    </button>
                  </div>
                )}

                <div className="space-y-3 border-t border-slate-800 pt-3">
                  <p className="font-medium text-white">
                    Option B: Create New Standalone Library Asset Seeded From Selected Artwork
                  </p>
                  <MetadataInputs
                    displayName={displayName}
                    slug={slug}
                    logicalCategory={logicalCategory}
                    assetKind={assetKind}
                    alphaProfile={alphaProfile}
                    tagsText={tagsText}
                    description={description}
                    sourceAttribution={sourceAttribution}
                    notes={notes}
                    categories={categories}
                    onDisplayNameChange={handleNameChange}
                    onSlugChange={(v) => {
                      setSlugTouched(true);
                      setSlug(v);
                    }}
                    onCategoryChange={handleCategoryChange}
                    onKindChange={setAssetKind}
                    onAlphaProfileChange={setAlphaProfile}
                    onTagsChange={setTagsText}
                    onDescriptionChange={setDescription}
                    onAttributionChange={setSourceAttribution}
                    onNotesChange={setNotes}
                  />
                  <div className="flex justify-end pt-1">
                    <button
                      type="button"
                      disabled={
                        busy || !selectedLibraryItem?.preferredVersion || !slug.trim()
                      }
                      onClick={() => {
                        if (!selectedLibraryItem?.preferredVersion) return;
                        void onCreateStandaloneFromLibrary({
                          sourceAssetId: selectedLibraryItem.asset.assetId,
                          sourceVersionId: selectedLibraryItem.preferredVersion.versionId,
                          displayName: displayName.trim() || slug.trim(),
                          slug: slug.trim(),
                          assetKind,
                          logicalCategory,
                          tags: parseTags(),
                          description: description.trim(),
                          sourceAttribution: sourceAttribution.trim(),
                          alphaProfile,
                          notes: notes.trim() || undefined,
                        });
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50 whitespace-nowrap"
                    >
                      <CopyPlus className="h-3.5 w-3.5" />
                      <span>{busy ? 'Creating...' : 'Create Standalone Asset'}</span>
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

interface MetadataInputsProps {
  displayName: string;
  slug: string;
  logicalCategory: string;
  assetKind: AssetKind;
  alphaProfile: AlphaProfile;
  tagsText: string;
  description: string;
  sourceAttribution: string;
  notes: string;
  categories: ArtworkCategory[];
  onDisplayNameChange: (v: string) => void;
  onSlugChange: (v: string) => void;
  onCategoryChange: (v: string) => void;
  onKindChange: (v: AssetKind) => void;
  onAlphaProfileChange: (v: AlphaProfile) => void;
  onTagsChange: (v: string) => void;
  onDescriptionChange: (v: string) => void;
  onAttributionChange: (v: string) => void;
  onNotesChange: (v: string) => void;
}

function MetadataInputs({
  displayName,
  slug,
  logicalCategory,
  assetKind,
  alphaProfile,
  tagsText,
  description,
  sourceAttribution,
  notes,
  categories,
  onDisplayNameChange,
  onSlugChange,
  onCategoryChange,
  onKindChange,
  onAlphaProfileChange,
  onTagsChange,
  onDescriptionChange,
  onAttributionChange,
  onNotesChange,
}: MetadataInputsProps) {
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        <div className="space-y-1">
          <label className="block font-medium text-slate-300">Asset Name</label>
          <input
            type="text"
            value={displayName}
            onChange={(e) => onDisplayNameChange(e.target.value)}
            className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white focus:border-indigo-400 focus:outline-none"
          />
        </div>
        <div className="space-y-1">
          <label className="block font-medium text-slate-300">Library Slug</label>
          <input
            type="text"
            value={slug}
            onChange={(e) => onSlugChange(e.target.value)}
            className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-mono text-white focus:border-indigo-400 focus:outline-none"
          />
        </div>
        <div className="space-y-1">
          <label className="block font-medium text-slate-300">Logical Category</label>
          <select
            value={logicalCategory}
            onChange={(e) => onCategoryChange(e.target.value)}
            className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white focus:border-indigo-400 focus:outline-none"
          >
            {categories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.label}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <label className="block font-medium text-slate-300">Asset Kind</label>
          <select
            value={assetKind}
            onChange={(e) => onKindChange(e.target.value as AssetKind)}
            className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white focus:border-indigo-400 focus:outline-none"
          >
            <option value="character_body">character_body</option>
            <option value="character_part">character_part</option>
            <option value="npc">npc</option>
            <option value="monster">monster</option>
            <option value="equipment">equipment</option>
            <option value="prop">prop</option>
            <option value="terrain_tile">terrain_tile</option>
            <option value="ui_icon">ui_icon</option>
            <option value="vfx">vfx</option>
          </select>
        </div>
        <div className="space-y-1">
          <label className="block font-medium text-slate-300">Alpha Profile</label>
          <select
            value={alphaProfile}
            onChange={(e) => onAlphaProfileChange(e.target.value as AlphaProfile)}
            className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white focus:border-indigo-400 focus:outline-none"
          >
            <option value="binary_pixel_art">binary_pixel_art</option>
            <option value="antialiased_rgba">antialiased_rgba</option>
            <option value="additive_vfx">additive_vfx</option>
          </select>
        </div>
        <div className="space-y-1">
          <label className="block font-medium text-slate-300">Tags (comma-separated)</label>
          <input
            type="text"
            value={tagsText}
            onChange={(e) => onTagsChange(e.target.value)}
            placeholder="iron, weapon, starter"
            className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1">
          <label className="block font-medium text-slate-300">Description</label>
          <input
            type="text"
            value={description}
            onChange={(e) => onDescriptionChange(e.target.value)}
            placeholder="Optional description of artwork purpose"
            className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
          />
        </div>
        <div className="space-y-1">
          <label className="block font-medium text-slate-300">Source Attribution</label>
          <input
            type="text"
            value={sourceAttribution}
            onChange={(e) => onAttributionChange(e.target.value)}
            placeholder="Artist, license, or provenance reference"
            className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
          />
        </div>
      </div>

      <div className="space-y-1">
        <label className="block font-medium text-slate-300">Initial Version Notes</label>
        <input
          type="text"
          value={notes}
          onChange={(e) => onNotesChange(e.target.value)}
          placeholder="Optional provenance note for v0.1.0"
          className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
        />
      </div>
    </div>
  );
}

// Keep unused uint8ArrayToBase64 import check happy if needed by parent
void uint8ArrayToBase64;
