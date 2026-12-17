import { useEffect, useState } from 'react';
import type { ArtworkCatalogItem, AssetVersionDetail } from '../artwork-studio/types.ts';

export interface LibraryAssetVersionPickerProps {
  idPrefix: string;
  label?: string;
  catalogItems: ArtworkCatalogItem[];
  selectedAssetId: string;
  selectedVersionId: string;
  versionsByAssetId: Record<string, AssetVersionDetail[]>;
  onEnsureVersionsLoaded: (assetId: string) => Promise<AssetVersionDetail[]>;
  onChange: (assetId: string, versionId: string) => void;
  disabled?: boolean;
}

export function LibraryAssetVersionPicker({
  idPrefix,
  label = 'Library Source Asset & Immutable Version',
  catalogItems,
  selectedAssetId,
  selectedVersionId,
  versionsByAssetId,
  onEnsureVersionsLoaded,
  onChange,
  disabled = false,
}: LibraryAssetVersionPickerProps) {
  const [loadingVersions, setLoadingVersions] = useState(false);

  const versions = selectedAssetId ? versionsByAssetId[selectedAssetId] ?? [] : [];

  useEffect(() => {
    if (!selectedAssetId) return;
    if (versionsByAssetId[selectedAssetId]) return;
    let cancelled = false;
    setLoadingVersions(true);
    void onEnsureVersionsLoaded(selectedAssetId).finally(() => {
      if (!cancelled) setLoadingVersions(false);
    });
    return () => {
      cancelled = true;
    };
  }, [selectedAssetId, versionsByAssetId, onEnsureVersionsLoaded]);

  const handleAssetSelect = async (nextAssetId: string) => {
    if (!nextAssetId) {
      onChange('', '');
      return;
    }
    setLoadingVersions(true);
    try {
      const loaded = versionsByAssetId[nextAssetId] ?? (await onEnsureVersionsLoaded(nextAssetId));
      const catalogItem = catalogItems.find((i) => i.asset.assetId === nextAssetId);
      const preferred = catalogItem?.asset.currentPreferredVersionId;
      const defaultVersionId =
        (preferred && loaded.some((v) => v.versionId === preferred) ? preferred : null) ??
        loaded[loaded.length - 1]?.versionId ??
        catalogItem?.preferredVersion?.versionId ??
        '';
      onChange(nextAssetId, defaultVersionId);
    } finally {
      setLoadingVersions(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={`${idPrefix}-asset`} className="block text-xs font-medium text-slate-300">
          {label}
        </label>
        {loadingVersions && (
          <span className="text-[11px] text-slate-400">Loading versions...</span>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <select
          id={`${idPrefix}-asset`}
          value={selectedAssetId}
          disabled={disabled}
          onChange={(e) => void handleAssetSelect(e.target.value)}
          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white focus:border-indigo-400 focus:outline-none disabled:opacity-50"
        >
          <option value="">Select Library asset...</option>
          {catalogItems.map((item) => {
            const dims = item.preferredVersion?.dimensions;
            return (
              <option key={item.asset.assetId} value={item.asset.assetId}>
                {item.metadata.displayName} ({item.asset.logicalCategory}
                {dims ? `, ${dims.width}×${dims.height}` : ''})
              </option>
            );
          })}
        </select>

        <select
          id={`${idPrefix}-version`}
          aria-label={`${label} Version`}
          value={selectedVersionId}
          disabled={disabled || !selectedAssetId || versions.length === 0}
          onChange={(e) => onChange(selectedAssetId, e.target.value)}
          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-mono text-white focus:border-indigo-400 focus:outline-none disabled:opacity-50"
        >
          {versions.length === 0 ? (
            <option value="">
              {selectedAssetId ? 'No versions available' : 'Select asset first'}
            </option>
          ) : (
            versions.map((ver) => (
              <option key={ver.versionId} value={ver.versionId}>
                v{ver.semver} · {ver.versionRelationships.versionClass} (
                {ver.metrics.originalSourceDimensions.width}×
                {ver.metrics.originalSourceDimensions.height}) ·{' '}
                {ver.versionRelationships.sourceBlobSha256.slice(0, 8)}
              </option>
            ))
          )}
        </select>
      </div>
    </div>
  );
}
