import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Search, ShieldAlert } from 'lucide-react';
import {
  PLAYGROUND_COMPATIBLE_ASSET_KINDS,
  type PlaygroundCharacterPin,
} from '../../character-playground/index.ts';
import type { PlaygroundCatalogCharacterEntry } from '../../character-playground/serverPlayground.ts';

export interface CharacterSelectorPanelProps {
  characters: PlaygroundCatalogCharacterEntry[];
  selectedPin: PlaygroundCharacterPin | null;
  onSelectCharacterVersion: (params: {
    entry: PlaygroundCatalogCharacterEntry;
    versionId: string;
    directionalSpriteSetId: string | null;
    animationId: string | null;
  }) => void;
}

export function CharacterSelectorPanel({
  characters,
  selectedPin,
  onSelectCharacterVersion,
}: CharacterSelectorPanelProps) {
  const [search, setSearch] = useState('');
  const [kindFilter, setKindFilter] = useState<string>('all');
  const [showIncompatible, setShowIncompatible] = useState(true);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return characters.filter((c) => {
      if (!showIncompatible && !c.compatible) return false;
      if (kindFilter !== 'all' && c.asset.assetKind !== kindFilter) return false;
      if (!q) return true;
      return (
        c.displayName.toLowerCase().includes(q) ||
        c.asset.slug.toLowerCase().includes(q) ||
        c.asset.assetKind.toLowerCase().includes(q) ||
        c.asset.assetId.toLowerCase().includes(q)
      );
    });
  }, [characters, search, kindFilter, showIncompatible]);

  const selectedEntry = useMemo(
    () =>
      selectedPin
        ? characters.find((c) => c.asset.assetId === selectedPin.assetId) ?? null
        : null,
    [characters, selectedPin],
  );

  return (
    <section className="rounded-xl border border-slate-800 bg-[#0d121c] p-3.5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
          Character Selector
        </h2>
        <span className="font-mono tabular-nums text-[11px] text-slate-400">
          {characters.filter((c) => c.compatible).length} compatible
        </span>
      </div>

      {/* Search & Filter */}
      <div className="space-y-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search Library assets..."
            aria-label="Search Playground characters"
            className="w-full rounded-lg border border-slate-700 bg-slate-900 pl-8 pr-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
          />
        </div>

        <div className="flex items-center gap-2">
          <select
            aria-label="Filter asset kind"
            value={kindFilter}
            onChange={(e) => setKindFilter(e.target.value)}
            className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
          >
            <option value="all">All Library Kinds</option>
            {PLAYGROUND_COMPATIBLE_ASSET_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {kind}
              </option>
            ))}
            <option value="terrain_tile">terrain_tile (incompatible)</option>
            <option value="prop">prop (incompatible)</option>
            <option value="equipment">equipment (incompatible)</option>
            <option value="ui_icon">ui_icon (incompatible)</option>
          </select>

          <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-400 cursor-pointer whitespace-nowrap">
            <input
              type="checkbox"
              checked={showIncompatible}
              onChange={(e) => setShowIncompatible(e.target.checked)}
              className="rounded border-slate-700 bg-slate-900 accent-indigo-500"
            />
            <span>Incompatible</span>
          </label>
        </div>
      </div>

      {/* Asset List */}
      <div className="max-h-56 overflow-y-auto space-y-1.5 pr-0.5">
        {filtered.length === 0 ? (
          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs text-slate-400">
            No matching Library assets found. Import or create a character/NPC/monster in Artwork
            Studio first.
          </div>
        ) : (
          filtered.map((entry) => {
            const isSelected = selectedPin?.assetId === entry.asset.assetId;
            const latestVer = entry.versions[entry.versions.length - 1];
            const preferredId =
              entry.asset.currentPreferredVersionId ?? latestVer?.versionId ?? '';

            return (
              <div
                key={entry.asset.assetId}
                className={`rounded-lg border p-2.5 text-xs transition-colors ${
                  isSelected
                    ? 'border-indigo-500/80 bg-indigo-950/30'
                    : entry.compatible
                      ? 'border-slate-800 bg-slate-900/60 hover:border-slate-700'
                      : 'border-slate-800/70 bg-slate-950/60 opacity-85'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-medium text-slate-100">
                        {entry.displayName}
                      </span>
                    </div>
                    <p className="mt-0.5 font-mono text-[10px] text-slate-400 truncate">
                      {entry.asset.assetKind} · {entry.versions.length} ver
                    </p>
                  </div>

                  {entry.compatible ? (
                    <button
                      type="button"
                      onClick={() =>
                        onSelectCharacterVersion({
                          entry,
                          versionId: isSelected ? selectedPin.versionId : preferredId,
                          directionalSpriteSetId:
                            entry.linkedSpriteSets[0]?.spriteSetId ?? null,
                          animationId: entry.linkedAnimations[0]?.animationId ?? null,
                        })
                      }
                      className={`shrink-0 rounded-md px-2 py-1 text-[11px] font-medium ${
                        isSelected
                          ? 'bg-indigo-600 text-white'
                          : 'border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
                      }`}
                    >
                      {isSelected ? 'Pinned' : 'Test'}
                    </button>
                  ) : (
                    <span className="shrink-0 inline-flex items-center gap-1 rounded bg-rose-950/60 border border-rose-500/30 px-1.5 py-0.5 text-[10px] text-rose-300">
                      <ShieldAlert className="h-3 w-3" />
                      Incompatible
                    </span>
                  )}
                </div>

                {!entry.compatible && entry.incompatibilityReason && (
                  <p className="mt-1.5 text-[11px] leading-snug text-rose-300/90">
                    {entry.incompatibilityReason}
                  </p>
                )}

                {entry.compatible && entry.defaultVersionCapability && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10px] text-slate-400">
                    <span className="text-slate-300">
                      {entry.defaultVersionCapability.capabilityLabel}
                    </span>
                    <span>
                      {entry.defaultVersionCapability.sourceDimensions.width}×
                      {entry.defaultVersionCapability.sourceDimensions.height}px
                    </span>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Exact Immutable Version & Provenance Pinning */}
      {selectedPin && selectedEntry && (
        <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5 space-y-2 text-xs">
          <div className="flex items-center gap-1.5 text-emerald-300 font-medium">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">Pinned: {selectedPin.displayName}</span>
          </div>

          <label className="block space-y-1">
            <span className="text-[11px] text-slate-400">Exact Immutable Version</span>
            <select
              aria-label="Exact pinned character version"
              value={selectedPin.versionId}
              onChange={(e) =>
                onSelectCharacterVersion({
                  entry: selectedEntry,
                  versionId: e.target.value,
                  directionalSpriteSetId: selectedPin.selectedDirectionalSpriteSetId,
                  animationId: selectedPin.selectedAnimationId,
                })
              }
              className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px] text-slate-100"
            >
              {selectedEntry.versions.map((ver) => (
                <option key={ver.versionId} value={ver.versionId}>
                  v{ver.semver} · {ver.versionRelationships.versionClass} ({ver.versionId.slice(0, 12)})
                </option>
              ))}
            </select>
          </label>

          {selectedEntry.linkedSpriteSets.length > 0 && (
            <label className="block space-y-1">
              <span className="text-[11px] text-slate-400">Linked Directional Sprite Set</span>
              <select
                aria-label="Linked directional sprite set"
                value={selectedPin.selectedDirectionalSpriteSetId ?? ''}
                onChange={(e) =>
                  onSelectCharacterVersion({
                    entry: selectedEntry,
                    versionId: selectedPin.versionId,
                    directionalSpriteSetId: e.target.value || null,
                    animationId: selectedPin.selectedAnimationId,
                  })
                }
                className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-100"
              >
                <option value="">None (use version bitmap)</option>
                {selectedEntry.linkedSpriteSets.map((set) => (
                  <option key={set.spriteSetId} value={set.spriteSetId}>
                    {set.title} ({set.directionScheme.schemeKind}, rev {set.currentRevision})
                  </option>
                ))}
              </select>
            </label>
          )}

          <div className="grid grid-cols-2 gap-1.5 font-mono tabular-nums text-[10px] text-slate-400 pt-1 border-t border-slate-800/80">
            <span>Kind: {selectedPin.assetKind}</span>
            <span>
              Size: {selectedPin.naturalDimensions.width}×{selectedPin.naturalDimensions.height}
            </span>
            <span className="col-span-2 truncate">
              SHA: {selectedPin.sourceBlobSha256.slice(0, 18)}...
            </span>
          </div>
        </div>
      )}

      {!selectedPin && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-950/20 p-2.5 text-[11px] text-amber-200 flex items-start gap-2">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
          <span>Select a compatible character asset above to load it onto the stage.</span>
        </div>
      )}
    </section>
  );
}
