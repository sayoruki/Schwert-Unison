import { useCallback, useEffect, useState } from 'react';
import { Box, Building2, Layers, Map as MapIcon, RefreshCw } from 'lucide-react';
import type {
  EnvironmentMapProject,
  EnvironmentObjectDefRecord,
  ModularStructureDefRecord,
  TerrainTileSetRecord,
} from '../../environment-studio/index.ts';
import { type PixelBuffer, decodePngBlobToPixelBuffer } from '../../pixel-editor/index.ts';
import type {
  ArtworkCatalogItem,
  AssetVersionDetail,
  CatalogResponsePayload,
} from '../artwork-studio/types.ts';
import { EnvironmentObjectsPanel } from './EnvironmentObjectsPanel.tsx';
import { MapComposerPanel } from './MapComposerPanel.tsx';
import { ModularStructuresPanel } from './ModularStructuresPanel.tsx';
import { TerrainSetsPanel } from './TerrainSetsPanel.tsx';

export interface EnvironmentStudioProps {
  libraryRefreshSignal?: number;
}

type EnvironmentSubTab =
  | 'terrain_sets'
  | 'environment_objects'
  | 'modular_structures'
  | 'map_composer';

export function EnvironmentStudio({ libraryRefreshSignal = 0 }: EnvironmentStudioProps) {
  const [activeTab, setActiveTab] = useState<EnvironmentSubTab>('terrain_sets');
  const [terrainSets, setTerrainSets] = useState<TerrainTileSetRecord[]>([]);
  const [objects, setObjects] = useState<EnvironmentObjectDefRecord[]>([]);
  const [structures, setStructures] = useState<ModularStructureDefRecord[]>([]);
  const [maps, setMaps] = useState<EnvironmentMapProject[]>([]);
  const [catalogItems, setCatalogItems] = useState<ArtworkCatalogItem[]>([]);
  const [versionsByAssetId, setVersionsByAssetId] = useState<Record<string, AssetVersionDetail[]>>(
    {},
  );
  const [buffersBySha, setBuffersBySha] = useState<Record<string, PixelBuffer | undefined>>({});

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [tRes, oRes, sRes, mRes, cRes] = await Promise.all([
        fetch('/api/environment/terrain-sets'),
        fetch('/api/environment/objects'),
        fetch('/api/environment/structures'),
        fetch('/api/environment/maps'),
        fetch('/api/library/artwork/catalog'),
      ]);
      const [tJson, oJson, sJson, mJson, cJson] = await Promise.all([
        tRes.json(),
        oRes.json(),
        sRes.json(),
        mRes.json(),
        cRes.json() as Promise<CatalogResponsePayload | { ok: false; error?: { message?: string } }>,
      ]);

      if (tRes.ok && tJson.ok) setTerrainSets(tJson.terrainSets);
      if (oRes.ok && oJson.ok) setObjects(oJson.objects);
      if (sRes.ok && sJson.ok) setStructures(sJson.structures);
      if (mRes.ok && mJson.ok) setMaps(mJson.maps);
      if (cRes.ok && cJson.ok) setCatalogItems(cJson.items);
      if (!tRes.ok || !oRes.ok || !sRes.ok || !mRes.ok) {
        setError('Some Environment Studio lists could not be loaded cleanly.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error loading Environment Studio.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll, libraryRefreshSignal]);

  const ensureVersionsLoaded = useCallback(
    async (assetId: string): Promise<AssetVersionDetail[]> => {
      if (!assetId) return [];
      const cached = versionsByAssetId[assetId];
      if (cached) return cached;
      try {
        const res = await fetch(`/api/library/assets/${encodeURIComponent(assetId)}`);
        const json = await res.json();
        if (res.ok && json.ok && Array.isArray(json.versions)) {
          const versions = json.versions as AssetVersionDetail[];
          setVersionsByAssetId((prev) => ({ ...prev, [assetId]: versions }));
          return versions;
        }
      } catch {
        // Ignore transient version load failure; UI falls back gracefully
      }
      return [];
    },
    [versionsByAssetId],
  );

  const ensureBlobsLoaded = useCallback(
    async (shas: string[]): Promise<void> => {
      const missing = Array.from(new Set(shas)).filter(
        (sha) => sha && !buffersBySha[sha],
      );
      if (missing.length === 0) return;

      const loaded: Record<string, PixelBuffer> = {};
      for (const sha of missing) {
        try {
          const res = await fetch(`/api/library/blobs/${encodeURIComponent(sha)}`);
          if (!res.ok) continue;
          const blob = await res.blob();
          loaded[sha] = await decodePngBlobToPixelBuffer(blob);
        } catch {
          // Validation surfaces broken/missing blobs explicitly
        }
      }
      if (Object.keys(loaded).length > 0) {
        setBuffersBySha((prev) => ({ ...prev, ...loaded }));
      }
    },
    [buffersBySha],
  );

  return (
    <div className="space-y-6">
      {/* Workspace Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
        <div className="space-y-1">
          <p className="text-xs font-medium text-slate-400">
            Shared Spatial Foundation · Environment Asset Management &amp; 2.5D Map Composer
          </p>
          <h1 className="text-2xl font-semibold tracking-tight text-white">
            Environment Studio
          </h1>
          <p className="text-xs text-slate-300 max-w-2xl">
            Manage Terrain Tile Sets, Environment Objects, non-flattened Modular Structures, and
            editable 2.5D Maps with immutable revisions and exact Library asset version pinning.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadAll()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh Assets</span>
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

      {/* Sub-navigation Tabs */}
      <div
        role="tablist"
        aria-label="Environment Studio asset sections"
        className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-slate-800 bg-[#0d121c] p-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'terrain_sets'}
          onClick={() => setActiveTab('terrain_sets')}
          className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
            activeTab === 'terrain_sets'
              ? 'bg-indigo-600 text-white'
              : 'text-slate-300 hover:text-white'
          }`}
        >
          <Layers className="h-3.5 w-3.5" />
          <span>Terrain Sets</span>
          <span className="font-mono tabular-nums opacity-80">({terrainSets.length})</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'environment_objects'}
          onClick={() => setActiveTab('environment_objects')}
          className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
            activeTab === 'environment_objects'
              ? 'bg-indigo-600 text-white'
              : 'text-slate-300 hover:text-white'
          }`}
        >
          <Box className="h-3.5 w-3.5" />
          <span>Environment Objects</span>
          <span className="font-mono tabular-nums opacity-80">({objects.length})</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'modular_structures'}
          onClick={() => setActiveTab('modular_structures')}
          className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
            activeTab === 'modular_structures'
              ? 'bg-indigo-600 text-white'
              : 'text-slate-300 hover:text-white'
          }`}
        >
          <Building2 className="h-3.5 w-3.5" />
          <span>Modular Structures</span>
          <span className="font-mono tabular-nums opacity-80">({structures.length})</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'map_composer'}
          onClick={() => setActiveTab('map_composer')}
          className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
            activeTab === 'map_composer'
              ? 'bg-indigo-600 text-white'
              : 'text-slate-300 hover:text-white'
          }`}
        >
          <MapIcon className="h-3.5 w-3.5" />
          <span>Map Composer</span>
          <span className="font-mono tabular-nums opacity-80">({maps.length})</span>
        </button>
      </div>

      {/* Sub-Panels */}
      {activeTab === 'terrain_sets' && (
        <TerrainSetsPanel
          terrainSets={terrainSets}
          catalogItems={catalogItems}
          versionsByAssetId={versionsByAssetId}
          buffersBySha={buffersBySha}
          onEnsureVersionsLoaded={ensureVersionsLoaded}
          onEnsureBlobsLoaded={ensureBlobsLoaded}
          onReloadList={async () => {
            await loadAll();
          }}
        />
      )}

      {activeTab === 'environment_objects' && (
        <EnvironmentObjectsPanel
          objects={objects}
          catalogItems={catalogItems}
          versionsByAssetId={versionsByAssetId}
          buffersBySha={buffersBySha}
          onEnsureVersionsLoaded={ensureVersionsLoaded}
          onEnsureBlobsLoaded={ensureBlobsLoaded}
          onReloadList={async () => {
            await loadAll();
          }}
        />
      )}

      {activeTab === 'modular_structures' && (
        <ModularStructuresPanel
          structures={structures}
          catalogItems={catalogItems}
          versionsByAssetId={versionsByAssetId}
          buffersBySha={buffersBySha}
          onEnsureVersionsLoaded={ensureVersionsLoaded}
          onEnsureBlobsLoaded={ensureBlobsLoaded}
          onReloadList={async () => {
            await loadAll();
          }}
        />
      )}

      {activeTab === 'map_composer' && (
        <MapComposerPanel
          maps={maps}
          terrainSets={terrainSets}
          objects={objects}
          structures={structures}
          buffersBySha={buffersBySha}
          onEnsureBlobsLoaded={ensureBlobsLoaded}
          onReloadAll={async () => {
            await loadAll();
          }}
        />
      )}
    </div>
  );
}
