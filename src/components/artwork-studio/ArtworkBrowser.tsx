import { useState } from 'react';
import { FolderPlus, Image as ImageIcon, Plus, Search, Upload } from 'lucide-react';
import {
  type ArtworkBrowserFilter,
  type ArtworkCatalogItem,
  type ArtworkCategory,
  type ArtworkSortField,
  formatCategoryDisplayLabel,
} from '../../artwork-studio/index.ts';
import { CHECKERBOARD_STYLE, formatShortTimestamp } from './types.ts';

export interface ArtworkBrowserProps {
  items: ArtworkCatalogItem[];
  totalCount: number;
  categories: ArtworkCategory[];
  availableTags: string[];
  filter: ArtworkBrowserFilter;
  selectedAssetId: string | null;
  loading: boolean;
  onFilterChange: (next: ArtworkBrowserFilter) => void;
  onSelectAsset: (assetId: string) => void;
  onOpenCreateTab: (tab: 'import_png' | 'blank_canvas' | 'from_library') => void;
  onCreateCustomCategory: (input: {
    label: string;
    defaultAssetKind: ArtworkCategory['defaultAssetKind'];
    description: string;
  }) => Promise<boolean>;
}

function ArtworkThumbnail({ sha256, alt }: { sha256?: string; alt: string }) {
  const [failed, setFailed] = useState(false);

  if (!sha256 || failed) {
    return (
      <div
        className="flex h-14 w-14 shrink-0 items-center justify-center rounded-md border border-slate-700 bg-slate-900 text-slate-500"
        aria-label={alt}
      >
        <ImageIcon className="h-5 w-5" />
      </div>
    );
  }

  return (
    <div
      className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-md border border-slate-700"
      style={CHECKERBOARD_STYLE}
    >
      <img
        src={`/api/library/blobs/${encodeURIComponent(sha256)}`}
        alt={alt}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        style={{ imageRendering: 'pixelated' }}
        className="max-h-full max-w-full object-contain"
      />
    </div>
  );
}

export function ArtworkBrowser({
  items,
  totalCount,
  categories,
  availableTags,
  filter,
  selectedAssetId,
  loading,
  onFilterChange,
  onSelectAsset,
  onOpenCreateTab,
  onCreateCustomCategory,
}: ArtworkBrowserProps) {
  const [showCategoryCreator, setShowCategoryCreator] = useState(false);
  const [customLabel, setCustomLabel] = useState('');
  const [customDefaultKind, setCustomDefaultKind] =
    useState<ArtworkCategory['defaultAssetKind']>('prop');
  const [customDesc, setCustomDesc] = useState('');
  const [savingCategory, setSavingCategory] = useState(false);

  const handleSubmitCategory = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!customLabel.trim()) return;
    setSavingCategory(true);
    const ok = await onCreateCustomCategory({
      label: customLabel.trim(),
      defaultAssetKind: customDefaultKind,
      description: customDesc.trim(),
    });
    setSavingCategory(false);
    if (ok) {
      setCustomLabel('');
      setCustomDesc('');
      setShowCategoryCreator(false);
    }
  };

  return (
    <aside className="flex flex-col rounded-xl border border-slate-800 bg-[#111723] overflow-hidden">
      {/* Studio Action Header */}
      <div className="border-b border-slate-800 bg-[#0d121c] p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-white">Artwork Library</h2>
            <p className="text-xs text-slate-400 font-mono tabular-nums mt-0.5">
              {items.length} of {totalCount} assets
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowCategoryCreator((prev) => !prev)}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            <FolderPlus className="h-3.5 w-3.5" />
            <span>Categories</span>
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => onOpenCreateTab('import_png')}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-500 transition-colors whitespace-nowrap"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>Import PNG</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenCreateTab('blank_canvas')}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-100 hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Blank Canvas</span>
          </button>
        </div>

        {showCategoryCreator && (
          <form
            onSubmit={(e) => void handleSubmitCategory(e)}
            className="space-y-2.5 border-t border-slate-800 pt-3 text-xs"
          >
            <p className="font-medium text-slate-200">Add Custom Logical Category</p>
            <input
              type="text"
              aria-label="Custom category name"
              value={customLabel}
              onChange={(e) => setCustomLabel(e.target.value)}
              placeholder="e.g. Portraits, Mounts, Banners"
              className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                aria-label="Default asset kind for custom category"
                value={customDefaultKind}
                onChange={(e) =>
                  setCustomDefaultKind(e.target.value as ArtworkCategory['defaultAssetKind'])
                }
                className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-white focus:border-indigo-400 focus:outline-none"
              >
                <option value="prop">prop</option>
                <option value="character_body">character_body</option>
                <option value="character_part">character_part</option>
                <option value="npc">npc</option>
                <option value="monster">monster</option>
                <option value="equipment">equipment</option>
                <option value="terrain_tile">terrain_tile</option>
                <option value="ui_icon">ui_icon</option>
                <option value="vfx">vfx</option>
              </select>
              <button
                type="submit"
                disabled={savingCategory || !customLabel.trim()}
                className="rounded-md bg-indigo-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50 whitespace-nowrap"
              >
                {savingCategory ? 'Saving...' : 'Save Category'}
              </button>
            </div>
            <input
              type="text"
              aria-label="Custom category description"
              value={customDesc}
              onChange={(e) => setCustomDesc(e.target.value)}
              placeholder="Optional description"
              className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
            />
          </form>
        )}
      </div>

      {/* Search, Filter & Sort Controls */}
      <div className="border-b border-slate-800 p-3.5 space-y-2.5 bg-[#0e1420]">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
          <input
            type="search"
            aria-label="Search artwork by name, slug, description, or tag"
            value={filter.search}
            onChange={(e) => onFilterChange({ ...filter, search: e.target.value })}
            placeholder="Search name, slug, tag, attribution..."
            className="w-full rounded-md border border-slate-700 bg-slate-950 pl-8 pr-2.5 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-indigo-400 focus:outline-none"
          />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <select
            aria-label="Filter by logical category"
            value={filter.category}
            onChange={(e) => onFilterChange({ ...filter, category: e.target.value })}
            className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-100 focus:border-indigo-400 focus:outline-none"
          >
            <option value="all">All categories</option>
            {categories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.label}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by tag"
            value={filter.tag}
            onChange={(e) => onFilterChange({ ...filter, tag: e.target.value })}
            className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-100 focus:border-indigo-400 focus:outline-none"
          >
            <option value="all">All tags</option>
            {availableTags.map((tag) => (
              <option key={tag} value={tag}>
                #{tag}
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <select
            aria-label="Filter by origin or derived history"
            value={filter.originFilter}
            onChange={(e) =>
              onFilterChange({
                ...filter,
                originFilter: e.target.value as ArtworkBrowserFilter['originFilter'],
              })
            }
            className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-100 focus:border-indigo-400 focus:outline-none"
          >
            <option value="all">All origins</option>
            <option value="original_only">Original only</option>
            <option value="has_derived">Has derived versions</option>
          </select>

          <select
            aria-label="Sort artwork"
            value={filter.sort}
            onChange={(e) =>
              onFilterChange({
                ...filter,
                sort: e.target.value as ArtworkSortField,
              })
            }
            className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-100 focus:border-indigo-400 focus:outline-none"
          >
            <option value="updated_desc">Updated (newest)</option>
            <option value="updated_asc">Updated (oldest)</option>
            <option value="name_asc">Name (A–Z)</option>
            <option value="name_desc">Name (Z–A)</option>
            <option value="dimensions_desc">Dimensions (largest)</option>
            <option value="versions_desc">Versions (most)</option>
          </select>
        </div>
      </div>

      {/* Artwork Item List */}
      <div className="flex-1 overflow-y-auto max-h-[680px] divide-y divide-slate-800/80">
        {loading ? (
          <div className="p-4 space-y-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="flex items-center gap-3 animate-pulse">
                <div className="h-14 w-14 rounded-md bg-slate-800 shrink-0" />
                <div className="flex-1 space-y-2">
                  <div className="h-3.5 w-32 rounded bg-slate-800" />
                  <div className="h-3 w-48 rounded bg-slate-800" />
                </div>
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="p-6 text-center space-y-3">
            <p className="text-xs text-slate-400 leading-relaxed">
              {totalCount === 0
                ? 'No artwork stored in the Library yet. Import a transparent PNG or create a blank canvas to begin.'
                : 'No Library artwork matches the active search, category, or tag filters.'}
            </p>
            {totalCount === 0 ? (
              <button
                type="button"
                onClick={() => onOpenCreateTab('import_png')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-500 whitespace-nowrap"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>Import First Artwork</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() =>
                  onFilterChange({
                    search: '',
                    category: 'all',
                    tag: 'all',
                    originFilter: 'all',
                    sort: filter.sort,
                  })
                }
                className="text-xs font-medium text-indigo-300 hover:text-indigo-200 underline underline-offset-4"
              >
                Clear filters
              </button>
            )}
          </div>
        ) : (
          items.map((item) => {
            const isSelected = item.asset.assetId === selectedAssetId;
            const pref = item.preferredVersion;
            const categoryLabel = formatCategoryDisplayLabel(item.asset.logicalCategory, categories);

            return (
              <button
                key={item.asset.assetId}
                type="button"
                onClick={() => onSelectAsset(item.asset.assetId)}
                className={`w-full text-left p-3.5 flex items-start gap-3 transition-colors focus-visible:outline-2 focus-visible:outline-indigo-400 ${
                  isSelected ? 'bg-indigo-950/35' : 'hover:bg-slate-900/60'
                }`}
              >
                <ArtworkThumbnail
                  sha256={pref?.sourceBlobSha256}
                  alt={item.metadata.displayName}
                />

                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-sm font-medium text-white truncate">
                      {item.metadata.displayName}
                    </span>
                    {pref && (
                      <span className="text-[11px] font-mono tabular-nums text-slate-400 shrink-0">
                        {pref.dimensions.width}×{pref.dimensions.height}
                      </span>
                    )}
                  </div>

                  <p className="text-xs text-slate-400 truncate">
                    {categoryLabel}
                    <span aria-hidden="true"> · </span>
                    <span className="font-mono">
                      v{pref?.semver ?? '0.0.0'}{' '}
                      {item.isPreferredDerived ? 'Derived' : 'Original'}
                    </span>
                    {item.versionCount > 1 && (
                      <>
                        <span aria-hidden="true"> · </span>
                        <span className="font-mono tabular-nums">
                          {item.versionCount} versions
                        </span>
                      </>
                    )}
                  </p>

                  {item.metadata.description && (
                    <p className="text-xs text-slate-400/90 truncate">
                      {item.metadata.description}
                    </p>
                  )}

                  <p className="text-[11px] text-slate-500 font-mono truncate">
                    {pref?.alphaProfile ?? 'binary_pixel_art'}
                    <span aria-hidden="true"> · </span>
                    Tech: {pref?.technicalValidationStatus ?? 'PENDING'}
                    <span aria-hidden="true"> · </span>
                    Ed: {pref?.editorialApprovalStatus ?? 'PENDING'}
                  </p>

                  <p className="text-[11px] text-slate-500 truncate">
                    {item.asset.tags.length > 0 ? item.asset.tags.join(', ') : 'No tags'}
                    <span aria-hidden="true"> · </span>
                    {formatShortTimestamp(item.asset.updatedAt)}
                  </p>
                </div>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
}
