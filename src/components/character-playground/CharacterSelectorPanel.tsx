import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  FlaskConical,
  Search,
  ShieldAlert,
} from 'lucide-react';
import {
  CAELIA_64_QA_BADGE_LABEL,
  CAELIA_64_QA_DISPLAY_NAME,
  CAELIA_64_QA_FRAME_DIMENSIONS,
  DISPOSABLE_PREVIEW_DIRECTIONS,
  PLAYGROUND_COMPATIBLE_ASSET_KINDS,
  type DisposableDirectionalPreview,
  type PlaygroundCharacterPin,
  isCaelia64QaPreviewVerified,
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
  qaModeActive?: boolean;
  onToggleQaMode?: (enabled: boolean) => void;
  qaCandidatePreview?: DisposableDirectionalPreview | null;
  isQaCandidateSelected?: boolean;
  onSelectQaCandidate?: () => void;
  onReturnToLibrarySelection?: () => void;
}

export function CharacterSelectorPanel({
  characters,
  selectedPin,
  onSelectCharacterVersion,
  qaModeActive = false,
  onToggleQaMode,
  qaCandidatePreview = null,
  isQaCandidateSelected = false,
  onSelectQaCandidate,
  onReturnToLibrarySelection,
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

  const qaPreviewVerified = qaCandidatePreview
    ? isCaelia64QaPreviewVerified(qaCandidatePreview)
    : false;
  const qaLoadedDirCount = qaCandidatePreview
    ? DISPOSABLE_PREVIEW_DIRECTIONS.filter((dir) => Boolean(qaCandidatePreview.slots[dir])).length
    : 0;

  return (
    <section className="rounded-xl border border-slate-800 bg-[#0d121c] p-3.5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
          Character Selector
        </h2>
        <div className="flex items-center gap-2">
          <span className="font-mono tabular-nums text-[11px] text-slate-400">
            {characters.filter((c) => c.compatible).length} compatible
          </span>
          {onToggleQaMode && (
            <button
              type="button"
              aria-pressed={qaModeActive}
              onClick={() => onToggleQaMode(!qaModeActive)}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-medium transition-colors whitespace-nowrap ${
                qaModeActive
                  ? 'border-amber-400/70 bg-amber-950/50 text-amber-200'
                  : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200 hover:border-slate-600'
              }`}
            >
              <FlaskConical className="h-3 w-3 shrink-0" />
              <span>QA Mode</span>
            </button>
          )}
        </div>
      </div>

      {/* Temporary QA-Only Character Selector Entry (strictly hidden unless QA Mode is active) */}
      {qaModeActive && (
        <div
          data-qa-selector-entry="caelia-64"
          className={`rounded-lg border p-2.5 space-y-2 text-xs ${
            isQaCandidateSelected && qaPreviewVerified
              ? 'border-amber-400/80 bg-amber-950/35'
              : 'border-amber-500/40 bg-amber-950/15'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-amber-300">
              <FlaskConical className="h-3 w-3 shrink-0" />
              {CAELIA_64_QA_BADGE_LABEL}
            </span>
            <span className="font-mono tabular-nums text-[10px] text-amber-200/90">
              {CAELIA_64_QA_FRAME_DIMENSIONS.width}×{CAELIA_64_QA_FRAME_DIMENSIONS.height} px
            </span>
          </div>

          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="font-medium text-slate-100 leading-snug">
                {CAELIA_64_QA_DISPLAY_NAME}
              </div>
              <p className="mt-0.5 font-mono text-[10px] text-slate-400">
                {qaPreviewVerified
                  ? `8/8 verified SHA-256 · static 8-dir`
                  : `${qaLoadedDirCount}/8 loaded · awaiting verified 64×64 PNGs`}
              </p>
            </div>

            {qaPreviewVerified && onSelectQaCandidate && (
              <button
                type="button"
                onClick={onSelectQaCandidate}
                className={`shrink-0 rounded-md px-2 py-1 text-[11px] font-medium whitespace-nowrap ${
                  isQaCandidateSelected
                    ? 'bg-amber-500 text-slate-950'
                    : 'border border-amber-500/50 bg-amber-900/40 text-amber-100 hover:bg-amber-800/50'
                }`}
              >
                {isQaCandidateSelected ? 'Selected' : 'Select QA'}
              </button>
            )}
          </div>

          <div className="grid grid-cols-4 gap-1">
            {DISPOSABLE_PREVIEW_DIRECTIONS.map((dir) => {
              const slot = qaCandidatePreview?.slots[dir];
              return (
                <div
                  key={dir}
                  className={`rounded border px-1 py-0.5 text-center font-mono text-[10px] ${
                    slot
                      ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-200'
                      : 'border-slate-800 bg-slate-950/60 text-slate-500'
                  }`}
                >
                  {dir} {slot ? `${slot.width}×${slot.height}` : '—'}
                </div>
              );
            })}
          </div>

          {!qaPreviewVerified && (
            <p className="text-[11px] leading-snug text-amber-200/85">
              Load <span className="font-mono text-amber-100">S_64.png</span>–
              <span className="font-mono text-amber-100">SW_64.png</span> in{' '}
              <span className="font-medium">In-Memory QA Preview</span> below to verify SHA-256
              and inspect Caelia in memory.
            </p>
          )}

          {isQaCandidateSelected && onReturnToLibrarySelection && (
            <button
              type="button"
              onClick={onReturnToLibrarySelection}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-800"
            >
              <ArrowLeft className="h-3 w-3 shrink-0" />
              <span>Return to Library Selection</span>
            </button>
          )}
        </div>
      )}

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
